/**
 * scripts/sync-database-payments.js
 * Synchronizes DailyLedger from all active Vouchers and Refunds,
 * and fixes VoucherSeries currentNumber counters.
 */
require('dotenv').config();
const { PrismaClient, Prisma } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

function normalizeDateToStartOfDay(date) {
  const d = new Date(date);
  // Africa/Algiers is strictly UTC+1 (+3,600,000 ms) year-round with no Daylight Saving Time.
  const algiersTime = new Date(d.getTime() + 3600000);
  return new Date(Date.UTC(algiersTime.getUTCFullYear(), algiersTime.getUTCMonth(), algiersTime.getUTCDate(), 0, 0, 0, 0));
}

function resolveLedgerType(paymentType, isFormation = false) {
  if (paymentType === "INSCRIPTION") {
    return "INSCRIPTION";
  }
  if (paymentType === "BOOK") {
    return "BOOK";
  }
  if (isFormation || paymentType === "WORKSHOP" || paymentType === "FORMATION") {
    return "ATELIER_FORMATION";
  }
  switch (paymentType) {
    case "TUITION_4SESSION":
    case "CATCHUP":
    case "EXTRA_SESSION":
    case "REVISION_SESSION":
      return "TUITION";
    default:
      return "TUITION";
  }
}

async function main() {
  console.log('═'.repeat(60));
  console.log('  SYNCHRONIZING DATABASE PAYMENTS & DAILY LEDGER');
  console.log('═'.repeat(60));

  // 1. Fetch all active vouchers, active refund vouchers, and legacy unbacked refunds
  const [vouchers, refundVouchers, legacyRefunds] = await Promise.all([
    prisma.voucher.findMany({
      where: {
        isRefund: false,
        OR: [{ isVoided: false }, { status: "REFUNDED" }],
      },
      include: { class: true },
    }),
    prisma.voucher.findMany({
      where: {
        isRefund: true,
        isVoided: false,
      },
    }),
    prisma.refund.findMany({
      where: {
        voucher: {
          isRefund: false,
          refundVouchers: { none: { isVoided: false } },
        },
      },
      include: { voucher: true },
    }),
  ]);

  console.log(`\nFound ${vouchers.length} active payment vouchers, ${refundVouchers.length} refund vouchers, ${legacyRefunds.length} legacy refunds.`);

  // 2. Aggregate DailyLedger entries
  const ledgerMap = new Map();

  for (const v of vouchers) {
    const amount = Number(v.amount);
    if (amount <= 0) continue;

    const normalizedDate = normalizeDateToStartOfDay(v.issuedAt);
    const dateKey = normalizedDate.toISOString();
    const type = resolveLedgerType(v.paymentType, v.class?.isFormation ?? false);
    const branchId = v.issuingBranchId; // Physical cash in issuing branch drawer
    const mapKey = `${branchId}|${dateKey}|${type}`;

    const current = ledgerMap.get(mapKey);
    if (current) {
      current.amount += amount;
    } else {
      ledgerMap.set(mapKey, { branchId, date: normalizedDate, type, amount });
    }
  }

  for (const rv of refundVouchers) {
    const amount = Number(rv.amount);
    if (amount <= 0) continue;

    const normalizedDate = normalizeDateToStartOfDay(rv.issuedAt);
    const dateKey = normalizedDate.toISOString();
    const type = "REFUND";
    // Physical cash refund out of the disbursing branch drawer (refund voucher's issuingBranchId)
    const branchId = rv.issuingBranchId;
    const mapKey = `${branchId}|${dateKey}|${type}`;

    const current = ledgerMap.get(mapKey);
    if (current) {
      current.amount += amount;
    } else {
      ledgerMap.set(mapKey, { branchId, date: normalizedDate, type, amount });
    }
  }

  for (const r of legacyRefunds) {
    const amount = Number(r.amount);
    if (amount <= 0) continue;

    const normalizedDate = normalizeDateToStartOfDay(r.refundedAt);
    const dateKey = normalizedDate.toISOString();
    const type = "REFUND";
    const branchId = r.voucher.issuingBranchId;
    const mapKey = `${branchId}|${dateKey}|${type}`;

    const current = ledgerMap.get(mapKey);
    if (current) {
      current.amount += amount;
    } else {
      ledgerMap.set(mapKey, { branchId, date: normalizedDate, type, amount });
    }
  }

  const items = Array.from(ledgerMap.values()).map(item => ({
    branchId: item.branchId,
    date: item.date,
    type: item.type,
    amount: new Prisma.Decimal(item.amount),
  }));

  console.log(`Generated ${items.length} DailyLedger entries across all dates and branches.`);

  // 3. Atomically overwrite DailyLedger
  await prisma.$transaction(async (tx) => {
    await tx.dailyLedger.deleteMany({});
    if (items.length > 0) {
      await tx.dailyLedger.createMany({
        data: items,
      });
    }
  });

  console.log('✅ DailyLedger successfully updated in the database!');

  // 4. Update VoucherSeries currentNumber counters
  console.log('\nChecking VoucherSeries currentNumber counters...');
  const allSeries = await prisma.voucherSeries.findMany({
    include: {
      issuingBranch: { select: { name: true } },
      level: { select: { name: true } },
    }
  });

  let fixedSeriesCount = 0;
  for (const s of allSeries) {
    const agg = await prisma.voucher.aggregate({
      where: { seriesId: s.id },
      _max: { number: true },
    });
    const maxNum = agg._max.number ?? 0;
    if (maxNum > s.currentNumber) {
      console.log(`  Updating Series #${s.id} (${s.issuingBranch?.name} - ${s.level?.name || 'GLOBAL'}): ${s.currentNumber} → ${maxNum}`);
      await prisma.voucherSeries.update({
        where: { id: s.id },
        data: { currentNumber: maxNum },
      });
      fixedSeriesCount++;
    }
  }

  console.log(`✅ VoucherSeries counters verified (${fixedSeriesCount} updated).`);

  // 5. Final verification check
  const [ledgerCount, totalGross] = await Promise.all([
    prisma.dailyLedger.count(),
    prisma.dailyLedger.aggregate({
      where: { type: { not: 'REFUND' } },
      _sum: { amount: true },
    }),
  ]);

  console.log(`\n${'═'.repeat(60)}`);
  console.log('SYNC COMPLETE');
  console.log(`  DailyLedger rows: ${ledgerCount}`);
  console.log(`  Total revenue:    ${totalGross._sum.amount?.toString()} DZD`);
  console.log('═'.repeat(60));
}

main()
  .catch((err) => {
    console.error('❌ Sync failed:', err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
