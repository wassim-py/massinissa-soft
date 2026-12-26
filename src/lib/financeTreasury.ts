import prisma from "./prisma";
import { Prisma } from "@prisma/client";
import {
  getAlgiersDateInfo,
  getAlgiersDayBounds,
  normalizeDateToAlgiersStartOfDay,
} from "./algiersDate";
import {
  FINANCE_SECTIONS,
  FinanceSectionId,
  normalizeOutcomeFundingSource,
  OutcomeFundingSource,
} from "./financeConstants";

export interface SectionBalanceSummary {
  id: FinanceSectionId;
  labelFr: string;
  labelAr: string;
  grossCollected: number;
  outcomesDeducted: number;
  transfersOut: number;
  transfersIn: number;
  netBalance: number;
  details?: {
    formationBooks?: number;
    regularBooks?: number;
    refundsDeducted?: number;
    photocopyCarveOut?: number;
    pendingPhotocopyCharges?: number;
    openingBalance?: number;
    periodNet?: number;
    manualDeposits?: number;
    manualWithdrawals?: number;
    linkedOutcomeWithdrawals?: number;
  };
}

export interface FinanceOutcomesBreakdown {
  dailyExpenses: number;
  staffAdvances: number;
  unloggedStaffAdvances: number;
  staffPayrollsNet: number;
  teacherAdvances: number;
  teacherPayrollsNet: number;
  totalOperatingCashout: number; // SCHOOL_MONTH_BENEFICE + INSCRIPTION_FEES
  totalCaisseNoireOutcomes: number; // CAISSE_NOIRE only (excluded from school operating profit)
  bySource: Record<OutcomeFundingSource, number>;
}

export interface FinanceTreasurySummary {
  scope: "period" | "all_time";
  dateFrom: string | null;
  dateTo: string | null;
  branchId: number | "all";
  sections: Record<FinanceSectionId, SectionBalanceSummary>;
  sectionList: SectionBalanceSummary[];
  outcomes: FinanceOutcomesBreakdown;
  caisseNoire: {
    openingBalance: number;
    totalDeposited: number;
    totalWithdrawn: number;
    periodNet: number;
    endingBalance: number; // Cumulative balance as of dateTo (openingBalance + periodNet)
    netBalance: number; // Alias of endingBalance for compatibility
  };
  totalTransferredBetweenSections: number;
  transferredToCaisseNoire: number;
  transferredFromCaisseNoire: number;
  netTransferredToCaisseNoire: number;
}

/**
 * Safely parses a date-only ("YYYY-MM-DD") or Date/ISO timestamp for finance mutations.
 * Date-only strings are stored at 00:00:00.000Z (= 01:00 Africa/Algiers), matching DailyLedger
 * and guaranteeing zero off-by-one-day drift across both UTC and Algiers boundaries.
 */
export function parseFinanceActionDate(input?: string | Date | null): Date {
  if (!input) return new Date();
  if (input instanceof Date) {
    return isNaN(input.getTime()) ? new Date() : input;
  }
  const trimmed = String(input).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return normalizeDateToAlgiersStartOfDay(trimmed);
  }
  const parsed = new Date(trimmed);
  return isNaN(parsed.getTime()) ? new Date() : parsed;
}

function round2(n: number): number {
  return Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
}

/**
 * Computes unified balances across all 6 finance sections and actual disbursed outcomes,
 * guaranteeing strict 0.00 DZD cash conservation:
 * - Includes full-refunded vouchers (`status: "REFUNDED"`) in gross so Refund rows subtract once
 *   (matching DailyLedger exactly and preventing double-subtraction).
 * - Regular Teacher Books (100% teacher, paid out via Payslip) fold into GENERAL_TREASURY so they
 *   cancel cleanly against teacher payroll; FORMATION_BOOKS tracks school Formation Books only.
 * - PHOTOCOPY_DEDUCTIONS tracks confirmed recovered deductions (`Payslip.photocopyDeductions`)
 *   and carves them out of GENERAL_TREASURY so they are never double-counted.
 * - Includes unlogged inline `StaffPayroll.advance` amounts when no matching `StaffAdvance` exists.
 * - Computes Caisse Noire running balance as of `dateTo` (`openingBalance + periodDeposits - periodWithdrawals`).
 * - Exact identity: sum(5 school sections) === Card 1 (Net Revenue) - Card 2 (Operating Cashout) - netTransferredToCaisseNoire === Card 3 (School Cash Remaining).
 */
export async function getFinanceTreasurySummary(options?: {
  dateFrom?: string | null;
  dateTo?: string | null;
  branchId?: number | "all" | null;
}): Promise<FinanceTreasurySummary> {
  const hasDateRange = Boolean(options?.dateFrom || options?.dateTo);
  const dateFromStr = options?.dateFrom || options?.dateTo || null;
  const dateToStr = options?.dateTo || options?.dateFrom || null;

  let startUtc: Date | undefined;
  let endUtc: Date | undefined;
  if (hasDateRange && dateFromStr && dateToStr) {
    const orderedFrom = dateFromStr <= dateToStr ? dateFromStr : dateToStr;
    const orderedTo = dateFromStr <= dateToStr ? dateToStr : dateFromStr;
    startUtc = getAlgiersDayBounds(orderedFrom).startUtc;
    endUtc = getAlgiersDayBounds(orderedTo).endUtc;
  }

  const branchFilter: number | "all" =
    options?.branchId && options.branchId !== "all" ? Number(options.branchId) : "all";
  const targetBranchId = branchFilter !== "all" ? branchFilter : undefined;

  const dateBounds =
    startUtc && endUtc ? { gte: startUtc, lte: endUtc } : undefined;

  // Confirmed teacher payslip payment-date filter:
  // Prefer Payslip.paidAt; fall back to PayrollRun.periodEnd only for legacy rows with paidAt = null
  const confirmedPayslipWhere: Prisma.PayslipWhereInput = {
    personType: "TEACHER",
    PayrollRun: {
      status: { in: ["PAID", "VALIDATED", "CONFIRMED"] },
    },
    ...(dateBounds
      ? {
          OR: [
            { paidAt: dateBounds },
            {
              paidAt: null,
              PayrollRun: {
                status: { in: ["PAID", "VALIDATED", "CONFIRMED"] },
                periodEnd: dateBounds,
              },
            },
          ],
        }
      : {}),
  };

  const [
    vouchers,
    refundVouchers,
    legacyRefunds,
    missingConfirmed,
    surplusConfirmed,
    photocopyCharges,
    dailyExpenses,
    allStaffAdvances,
    staffPayrolls,
    teacherAdvances,
    confirmedPayslips,
    sectionTransfers,
    caisseNoireOpeningTxs,
    caisseNoireTxs,
    teacherBranches,
  ] = await Promise.all([
    prisma.voucher.findMany({
      where: {
        isRefund: false,
        amount: { gt: 0 },
        OR: [{ isVoided: false }, { status: "REFUNDED" }],
        ...(dateBounds ? { issuedAt: dateBounds } : {}),
        ...(targetBranchId ? { issuingBranchId: targetBranchId } : {}),
      },
      select: {
        paymentType: true,
        amount: true,
        workshopId: true,
        class: { select: { isFormation: true } },
      },
    }),
    // Refund vouchers carry the true disbursing branch (issuingBranchId) where cash left the box
    prisma.voucher.findMany({
      where: {
        isRefund: true,
        isVoided: false,
        amount: { gt: 0 },
        ...(dateBounds ? { issuedAt: dateBounds } : {}),
        ...(targetBranchId ? { issuingBranchId: targetBranchId } : {}),
      },
      select: {
        paymentType: true,
        amount: true,
        workshopId: true,
        class: { select: { isFormation: true } },
      },
    }),
    // Fallback only for legacy Refund rows not backed by an active refund voucher
    prisma.refund.findMany({
      where: {
        ...(dateBounds ? { refundedAt: dateBounds } : {}),
        voucher: {
          isRefund: false,
          refundVouchers: { none: { isVoided: false } },
          ...(targetBranchId ? { issuingBranchId: targetBranchId } : {}),
        },
      },
      select: {
        amount: true,
        voucher: {
          select: {
            paymentType: true,
            workshopId: true,
            class: { select: { isFormation: true } },
          },
        },
      },
    }),
    prisma.missingMoney.findMany({
      where: {
        status: "CONFIRMED",
        ...(dateBounds ? { date: dateBounds } : {}),
        ...(targetBranchId ? { branchId: targetBranchId } : {}),
      },
      select: { amount: true },
    }),
    prisma.surplusMoney.findMany({
      where: {
        status: "CONFIRMED",
        ...(dateBounds ? { date: dateBounds } : {}),
        ...(targetBranchId ? { branchId: targetBranchId } : {}),
      },
      select: { amount: true },
    }),
    prisma.photocopyCharge.findMany({
      where: {
        ...(dateBounds ? { date: dateBounds } : {}),
        ...(targetBranchId ? { branchId: targetBranchId } : {}),
      },
      select: { costAmount: true },
    }),
    prisma.dailyExpense.findMany({
      where: {
        ...(dateBounds ? { date: dateBounds } : {}),
        ...(targetBranchId ? { branchId: targetBranchId } : {}),
      },
      select: {
        amount: true,
        fundingSource: true,
        caisseNoireTxId: true,
      },
    }),
    // Fetch all staff advances (scoped by branch if set) so we can both sum period advances
    // and detect any unlogged inline StaffPayroll.advance not backed by a StaffAdvance row
    prisma.staffAdvance.findMany({
      where: {
        ...(targetBranchId ? { staffMember: { branchId: targetBranchId } } : {}),
      },
      select: {
        staffMemberId: true,
        amount: true,
        date: true,
        month: true,
        year: true,
        fundingSource: true,
        caisseNoireTxId: true,
      },
    }),
    prisma.staffPayroll.findMany({
      where: {
        status: "PAID",
        ...(dateBounds ? { paidAt: dateBounds } : {}),
        ...(targetBranchId ? { staffMember: { branchId: targetBranchId } } : {}),
      },
      select: {
        staffMemberId: true,
        month: true,
        year: true,
        amount: true,
        advance: true,
        bonus: true,
        fundingSource: true,
        caisseNoireTxId: true,
      },
    }),
    prisma.salaryAdvance.findMany({
      where: {
        ...(dateBounds ? { date: dateBounds } : {}),
      },
      select: {
        personId: true,
        amount: true,
        fundingSource: true,
        caisseNoireTxId: true,
      },
    }),
    prisma.payslip.findMany({
      where: confirmedPayslipWhere,
      select: {
        netAmount: true,
        photocopyDeductions: true,
        fundingSource: true,
        caisseNoireTxId: true,
        PayslipBranchLine: {
          select: {
            branchId: true,
            amount: true,
          },
        },
      },
    }),
    prisma.sectionTransfer.findMany({
      where: {
        ...(dateBounds ? { date: dateBounds } : {}),
        ...(targetBranchId ? { branchId: targetBranchId } : {}),
      },
      select: {
        fromSection: true,
        toSection: true,
        amount: true,
        caisseNoireTxId: true,
      },
    }),
    hasDateRange && startUtc
      ? prisma.caisseNoireTransaction.findMany({
          where: {
            date: { lt: startUtc },
          },
          select: {
            type: true,
            amount: true,
          },
        })
      : Promise.resolve([]),
    prisma.caisseNoireTransaction.findMany({
      where: {
        ...(dateBounds ? { date: dateBounds } : {}),
      },
      select: {
        id: true,
        type: true,
        amount: true,
        sectionTransfers: { select: { id: true } },
      },
    }),
    targetBranchId
      ? prisma.teacherBranch.findMany({
          select: { teacherId: true, branchId: true },
        })
      : Promise.resolve([]),
  ]);

  // Helper: map each teacher to their assigned branch IDs for proportional SalaryAdvance attribution
  const teacherBranchMap = new Map<string, number[]>();
  if (targetBranchId) {
    for (const tb of teacherBranches) {
      const list = teacherBranchMap.get(tb.teacherId) || [];
      if (!list.includes(tb.branchId)) list.push(tb.branchId);
      teacherBranchMap.set(tb.teacherId, list);
    }
  }

  // 1. Classify vouchers into exact mutually-exclusive pockets
  let inscriptionGross = 0;
  let formationGross = 0;
  let formationBooksGross = 0;
  let regularBooksGross = 0;
  let tuitionGross = 0;

  for (const v of vouchers) {
    const amt = Number(v.amount || 0);
    if (amt <= 0) continue;
    const isFormation = Boolean(v.class?.isFormation);
    const isWorkshop = v.workshopId != null;

    if (v.paymentType === "INSCRIPTION") {
      inscriptionGross += amt;
    } else if (v.paymentType === "BOOK") {
      if (isFormation) formationBooksGross += amt;
      else regularBooksGross += amt;
    } else if (isFormation || isWorkshop || v.paymentType === "WORKSHOP" || v.paymentType === "FORMATION") {
      formationGross += amt;
    } else {
      tuitionGross += amt;
    }
  }

  // Subtract refunds from the matching pocket
  let inscriptionRefunds = 0;
  let formationRefunds = 0;
  let formationBooksRefunds = 0;
  let regularBooksRefunds = 0;
  let tuitionRefunds = 0;

  const refundEntries = [
    ...refundVouchers.map((rv) => ({
      amount: Number(rv.amount || 0),
      paymentType: rv.paymentType,
      workshopId: rv.workshopId,
      isFormation: Boolean(rv.class?.isFormation),
    })),
    ...legacyRefunds.map((r) => ({
      amount: Number(r.amount || 0),
      paymentType: r.voucher?.paymentType,
      workshopId: r.voucher?.workshopId,
      isFormation: Boolean(r.voucher?.class?.isFormation),
    })),
  ];

  for (const r of refundEntries) {
    const amt = r.amount;
    if (amt <= 0) continue;
    const isFormation = r.isFormation;
    const isWorkshop = r.workshopId != null;

    if (r.paymentType === "INSCRIPTION") {
      inscriptionRefunds += amt;
    } else if (r.paymentType === "BOOK") {
      if (isFormation) formationBooksRefunds += amt;
      else regularBooksRefunds += amt;
    } else if (isFormation || isWorkshop || r.paymentType === "WORKSHOP" || r.paymentType === "FORMATION") {
      formationRefunds += amt;
    } else {
      tuitionRefunds += amt;
    }
  }

  const confirmedMissingSum = missingConfirmed.reduce((s, m) => s + Number(m.amount || 0), 0);
  const confirmedSurplusSum = surplusConfirmed.reduce((s, x) => s + Number(x.amount || 0), 0);

  // Do NOT clamp with Math.max(0, ...) so cross-day refunds preserve exact 0.00 DZD conservation vs DailyLedger
  const inscriptionCollected = inscriptionGross - inscriptionRefunds;
  const formationCollected = formationGross - formationRefunds;
  const formationBooksCollected = formationBooksGross - formationBooksRefunds;
  const regularBooksNet = regularBooksGross - regularBooksRefunds;
  // Regular teacher books (100% teacher-owned) fold into GENERAL_TREASURY where teacher Payslip.netAmount is deducted
  const generalTreasuryCollected =
    tuitionGross - tuitionRefunds + regularBooksNet - confirmedMissingSum + confirmedSurplusSum;
  const rawPhotocopyChargesSum = photocopyCharges.reduce((s, c) => s + Number(c.costAmount || 0), 0);

  // 2. Outcomes grouped by funding source
  const bySource: Record<OutcomeFundingSource, number> = {
    SCHOOL_MONTH_BENEFICE: 0,
    INSCRIPTION_FEES: 0,
    CAISSE_NOIRE: 0,
  };

  let opDailyExpenses = 0;
  let opStaffAdvances = 0;
  let opUnloggedStaffAdvances = 0;
  let opStaffPayrollsNet = 0;
  let opTeacherAdvances = 0;
  let opTeacherPayrollsNet = 0;
  let recoveredPhotocopy = 0;

  const linkedOutcomeCnTxIds = new Set<number>();

  for (const e of dailyExpenses) {
    const amt = Number(e.amount || 0);
    const src = normalizeOutcomeFundingSource(e.fundingSource);
    bySource[src] += amt;
    if (src !== "CAISSE_NOIRE") opDailyExpenses += amt;
    if (e.caisseNoireTxId) linkedOutcomeCnTxIds.add(e.caisseNoireTxId);
  }

  // Track logged StaffAdvance totals per (staffMemberId, year, month) to detect unlogged inline StaffPayroll advances
  const loggedStaffAdvanceRemaining = new Map<string, number>();
  for (const a of allStaffAdvances) {
    const amt = Number(a.amount || 0);
    const advInfo = getAlgiersDateInfo(a.date);
    const advMonth = a.month ?? advInfo.month;
    const advYear = a.year ?? advInfo.year;
    const key = `${a.staffMemberId}|${advYear}|${advMonth}`;
    loggedStaffAdvanceRemaining.set(key, (loggedStaffAdvanceRemaining.get(key) || 0) + amt);

    const inPeriod = !startUtc || !endUtc || (a.date >= startUtc && a.date <= endUtc);
    if (inPeriod) {
      const src = normalizeOutcomeFundingSource(a.fundingSource);
      bySource[src] += amt;
      if (src !== "CAISSE_NOIRE") opStaffAdvances += amt;
      if (a.caisseNoireTxId) linkedOutcomeCnTxIds.add(a.caisseNoireTxId);
    }
  }

  for (const p of staffPayrolls) {
    const payrollAdv = Number(p.advance || 0);
    const net = Math.max(0, Number(p.amount || 0) - payrollAdv + Number(p.bonus || 0));
    let unloggedAdv = 0;
    if (payrollAdv > 0) {
      const key = `${p.staffMemberId}|${p.year}|${p.month}`;
      const loggedRemaining = loggedStaffAdvanceRemaining.get(key) || 0;
      const consumedLogged = Math.min(payrollAdv, loggedRemaining);
      loggedStaffAdvanceRemaining.set(key, loggedRemaining - consumedLogged);
      unloggedAdv = Math.max(0, payrollAdv - consumedLogged);
    }

    const totalDisbursed = net + unloggedAdv;
    const src = normalizeOutcomeFundingSource(p.fundingSource);
    bySource[src] += totalDisbursed;
    if (src !== "CAISSE_NOIRE") {
      opStaffPayrollsNet += net;
      opUnloggedStaffAdvances += unloggedAdv;
    }
    if (p.caisseNoireTxId) linkedOutcomeCnTxIds.add(p.caisseNoireTxId);
  }

  for (const a of teacherAdvances) {
    const fullAmt = Number(a.amount || 0);
    let effectiveAmt = fullAmt;
    if (targetBranchId) {
      const assignedBranches = teacherBranchMap.get(a.personId) || [];
      if (assignedBranches.length === 0 || !assignedBranches.includes(targetBranchId)) {
        effectiveAmt = 0;
      } else {
        effectiveAmt = fullAmt / assignedBranches.length;
      }
    }
    if (effectiveAmt <= 0) continue;
    const src = normalizeOutcomeFundingSource(a.fundingSource);
    bySource[src] += effectiveAmt;
    if (src !== "CAISSE_NOIRE") opTeacherAdvances += effectiveAmt;
    if (a.caisseNoireTxId) linkedOutcomeCnTxIds.add(a.caisseNoireTxId);
  }

  for (const slip of confirmedPayslips) {
    const fullNet = Number(slip.netAmount || 0);
    const fullPhoto = Number(slip.photocopyDeductions || 0);
    let ratio = 1;
    if (targetBranchId) {
      const allLinesTotal = slip.PayslipBranchLine.reduce((acc, bl) => acc + Number(bl.amount || 0), 0);
      const branchLineTotal = slip.PayslipBranchLine
        .filter((bl) => bl.branchId === targetBranchId)
        .reduce((acc, bl) => acc + Number(bl.amount || 0), 0);
      ratio = allLinesTotal > 0 ? branchLineTotal / allLinesTotal : 0;
    }
    const effectiveNet = fullNet * ratio;
    const effectivePhoto = fullPhoto * ratio;
    const src = normalizeOutcomeFundingSource(slip.fundingSource);

    if (effectiveNet > 0) {
      bySource[src] += effectiveNet;
      if (src !== "CAISSE_NOIRE") opTeacherPayrollsNet += effectiveNet;
      if (slip.caisseNoireTxId) linkedOutcomeCnTxIds.add(slip.caisseNoireTxId);
    }
    // Only carve recovered photocopy deductions out of school General Treasury when the payslip is school-funded
    if (effectivePhoto > 0 && src !== "CAISSE_NOIRE") {
      recoveredPhotocopy += effectivePhoto;
    }
  }

  const totalOperatingCashout = round2(
    bySource.SCHOOL_MONTH_BENEFICE + bySource.INSCRIPTION_FEES
  );
  const totalCaisseNoireOutcomes = round2(bySource.CAISSE_NOIRE);

  // 3. Aggregate SectionTransfers Out/In
  const transfersOutMap: Record<string, number> = {};
  const transfersInMap: Record<string, number> = {};
  const transferCnTxIds = new Set<number>();
  let totalTransferredBetweenSections = 0;
  let transferredToCaisseNoire = 0;
  let transferredFromCaisseNoire = 0;

  for (const st of sectionTransfers) {
    const amt = Number(st.amount || 0);
    if (amt <= 0) continue;
    transfersOutMap[st.fromSection] = (transfersOutMap[st.fromSection] || 0) + amt;
    transfersInMap[st.toSection] = (transfersInMap[st.toSection] || 0) + amt;
    totalTransferredBetweenSections += amt;
    if (st.toSection === "CAISSE_NOIRE") transferredToCaisseNoire += amt;
    if (st.fromSection === "CAISSE_NOIRE") transferredFromCaisseNoire += amt;
    if (st.caisseNoireTxId) transferCnTxIds.add(st.caisseNoireTxId);
  }

  const netTransferredToCaisseNoire = round2(transferredToCaisseNoire - transferredFromCaisseNoire);

  // 4. Caisse Noire: Cumulative Running Balance as of dateTo (openingBalance + periodDeposits - periodWithdrawals)
  let cnOpeningBalance = 0;
  for (const tx of caisseNoireOpeningTxs) {
    const amt = Number(tx.amount || 0);
    cnOpeningBalance += tx.type === "DEPOSIT" ? amt : -amt;
  }

  let cnTotalDeposited = 0;
  let cnTotalWithdrawn = 0;
  let cnManualDeposits = 0;
  let cnTransferDeposits = 0;
  let cnTransferWithdrawals = 0;
  let cnOutcomeWithdrawals = 0;
  let cnManualWithdrawals = 0;

  for (const tx of caisseNoireTxs) {
    const amt = Number(tx.amount || 0);
    const isLinkedTransfer = transferCnTxIds.has(tx.id) || tx.sectionTransfers.length > 0;
    if (tx.type === "DEPOSIT") {
      cnTotalDeposited += amt;
      if (isLinkedTransfer) {
        cnTransferDeposits += amt;
      } else {
        cnManualDeposits += amt;
      }
    } else {
      cnTotalWithdrawn += amt;
      if (isLinkedTransfer) {
        cnTransferWithdrawals += amt;
      } else if (linkedOutcomeCnTxIds.has(tx.id)) {
        cnOutcomeWithdrawals += amt;
      } else {
        cnManualWithdrawals += amt;
      }
    }
  }

  const cnPeriodNet = round2(cnTotalDeposited - cnTotalWithdrawn);
  const cnEndingBalance = round2(cnOpeningBalance + cnPeriodNet);

  // 5. Assemble the 6 SectionBalanceSummary objects
  const metaMap = new Map(FINANCE_SECTIONS.map((s) => [s.id, s]));

  const buildSection = (
    id: FinanceSectionId,
    grossCollected: number,
    outcomesDeducted: number,
    transfersOut: number,
    transfersIn: number,
    details?: SectionBalanceSummary["details"],
    netBalanceOverride?: number
  ): SectionBalanceSummary => {
    const meta = metaMap.get(id)!;
    const g = round2(grossCollected);
    const o = round2(outcomesDeducted);
    const out = round2(transfersOut);
    const inn = round2(transfersIn);
    return {
      id,
      labelFr: meta.labelFr,
      labelAr: meta.labelAr,
      grossCollected: g,
      outcomesDeducted: o,
      transfersOut: out,
      transfersIn: inn,
      netBalance: netBalanceOverride !== undefined ? round2(netBalanceOverride) : round2(g - o - out + inn),
      details,
    };
  };

  const genTOut = transfersOutMap["GENERAL_TREASURY"] || 0;
  const genTIn = transfersInMap["GENERAL_TREASURY"] || 0;
  const genNetBalance = round2(
    generalTreasuryCollected - bySource.SCHOOL_MONTH_BENEFICE - recoveredPhotocopy - genTOut + genTIn
  );

  const sections: Record<FinanceSectionId, SectionBalanceSummary> = {
    GENERAL_TREASURY: buildSection(
      "GENERAL_TREASURY",
      generalTreasuryCollected,
      bySource.SCHOOL_MONTH_BENEFICE,
      genTOut,
      genTIn,
      {
        refundsDeducted: round2(tuitionRefunds + regularBooksRefunds),
        regularBooks: round2(regularBooksNet),
        photocopyCarveOut: round2(recoveredPhotocopy),
      },
      genNetBalance
    ),
    INSCRIPTION_FEES: buildSection(
      "INSCRIPTION_FEES",
      inscriptionCollected,
      bySource.INSCRIPTION_FEES,
      transfersOutMap["INSCRIPTION_FEES"] || 0,
      transfersInMap["INSCRIPTION_FEES"] || 0,
      { refundsDeducted: round2(inscriptionRefunds) }
    ),
    FORMATION_INCOMES: buildSection(
      "FORMATION_INCOMES",
      formationCollected,
      0,
      transfersOutMap["FORMATION_INCOMES"] || 0,
      transfersInMap["FORMATION_INCOMES"] || 0,
      { refundsDeducted: round2(formationRefunds) }
    ),
    FORMATION_BOOKS: buildSection(
      "FORMATION_BOOKS",
      formationBooksCollected,
      0,
      transfersOutMap["FORMATION_BOOKS"] || 0,
      transfersInMap["FORMATION_BOOKS"] || 0,
      {
        formationBooks: round2(formationBooksGross),
        regularBooks: round2(regularBooksGross),
        refundsDeducted: round2(formationBooksRefunds),
      }
    ),
    PHOTOCOPY_DEDUCTIONS: buildSection(
      "PHOTOCOPY_DEDUCTIONS",
      recoveredPhotocopy,
      0,
      transfersOutMap["PHOTOCOPY_DEDUCTIONS"] || 0,
      transfersInMap["PHOTOCOPY_DEDUCTIONS"] || 0,
      {
        pendingPhotocopyCharges: round2(rawPhotocopyChargesSum),
      }
    ),
    CAISSE_NOIRE: buildSection(
      "CAISSE_NOIRE",
      cnManualDeposits,
      cnOutcomeWithdrawals + cnManualWithdrawals,
      cnTransferWithdrawals,
      cnTransferDeposits,
      {
        openingBalance: round2(cnOpeningBalance),
        periodNet: cnPeriodNet,
        manualDeposits: round2(cnManualDeposits),
        manualWithdrawals: round2(cnManualWithdrawals),
        linkedOutcomeWithdrawals: round2(cnOutcomeWithdrawals),
      },
      cnEndingBalance
    ),
  };

  const sectionList: SectionBalanceSummary[] = [
    sections.GENERAL_TREASURY,
    sections.INSCRIPTION_FEES,
    sections.FORMATION_INCOMES,
    sections.FORMATION_BOOKS,
    sections.PHOTOCOPY_DEDUCTIONS,
    sections.CAISSE_NOIRE,
  ];

  return {
    scope: hasDateRange ? "period" : "all_time",
    dateFrom: dateFromStr,
    dateTo: dateToStr,
    branchId: branchFilter,
    sections,
    sectionList,
    outcomes: {
      dailyExpenses: round2(opDailyExpenses),
      staffAdvances: round2(opStaffAdvances),
      unloggedStaffAdvances: round2(opUnloggedStaffAdvances),
      staffPayrollsNet: round2(opStaffPayrollsNet),
      teacherAdvances: round2(opTeacherAdvances),
      teacherPayrollsNet: round2(opTeacherPayrollsNet),
      totalOperatingCashout,
      totalCaisseNoireOutcomes,
      bySource: {
        SCHOOL_MONTH_BENEFICE: round2(bySource.SCHOOL_MONTH_BENEFICE),
        INSCRIPTION_FEES: round2(bySource.INSCRIPTION_FEES),
        CAISSE_NOIRE: round2(bySource.CAISSE_NOIRE),
      },
    },
    caisseNoire: {
      openingBalance: round2(cnOpeningBalance),
      totalDeposited: round2(cnTotalDeposited),
      totalWithdrawn: round2(cnTotalWithdrawn),
      periodNet: cnPeriodNet,
      endingBalance: cnEndingBalance,
      netBalance: cnEndingBalance,
    },
    totalTransferredBetweenSections: round2(totalTransferredBetweenSections),
    transferredToCaisseNoire: round2(transferredToCaisseNoire),
    transferredFromCaisseNoire: round2(transferredFromCaisseNoire),
    netTransferredToCaisseNoire,
  };
}
