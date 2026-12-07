import prisma from "./prisma";
import { Prisma } from "@prisma/client";
import {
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
    manualDeposits?: number;
    manualWithdrawals?: number;
    linkedOutcomeWithdrawals?: number;
  };
}

export interface FinanceOutcomesBreakdown {
  dailyExpenses: number;
  staffAdvances: number;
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
    totalDeposited: number;
    totalWithdrawn: number;
    netBalance: number;
  };
  totalTransferredBetweenSections: number;
  transferredToCaisseNoire: number;
  transferredFromCaisseNoire: number;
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
 * reflecting:
 * - Raw collected inflows (vouchers minus refunds, photocopy charges, discrepancies)
 * - Funding-source outcome deductions (INSCRIPTION_FEES -> Inscription section,
 *   SCHOOL_MONTH_BENEFICE -> General Treasury, CAISSE_NOIRE -> Caisse Noire only)
 * - Section-to-section money transfers (deducted from source, credited to destination)
 * - Payment-date (`paidAt`) filtering for confirmed teacher payslips & paid staff payrolls
 * - Strictly period-only Caisse Noire totals when dateFrom/dateTo are provided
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

  // Build confirmed teacher payslip payment-date filter:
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
    refunds,
    missingConfirmed,
    surplusConfirmed,
    photocopyCharges,
    dailyExpenses,
    staffAdvances,
    staffPayrolls,
    teacherAdvances,
    confirmedPayslips,
    sectionTransfers,
    caisseNoireTxs,
    teacherBranches,
  ] = await Promise.all([
    prisma.voucher.findMany({
      where: {
        isVoided: false,
        isRefund: false,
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
    prisma.refund.findMany({
      where: {
        ...(dateBounds ? { refundedAt: dateBounds } : {}),
        ...(targetBranchId ? { voucher: { issuingBranchId: targetBranchId } } : {}),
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
    prisma.staffAdvance.findMany({
      where: {
        ...(dateBounds ? { date: dateBounds } : {}),
        ...(targetBranchId ? { staffMember: { branchId: targetBranchId } } : {}),
      },
      select: {
        amount: true,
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
  let booksRefunds = 0;
  let tuitionRefunds = 0;

  for (const r of refunds) {
    const amt = Number(r.amount || 0);
    if (amt <= 0) continue;
    const v = r.voucher;
    const isFormation = Boolean(v?.class?.isFormation);
    const isWorkshop = v?.workshopId != null;

    if (v?.paymentType === "INSCRIPTION") {
      inscriptionRefunds += amt;
    } else if (v?.paymentType === "BOOK") {
      booksRefunds += amt;
    } else if (isFormation || isWorkshop || v?.paymentType === "WORKSHOP" || v?.paymentType === "FORMATION") {
      formationRefunds += amt;
    } else {
      tuitionRefunds += amt;
    }
  }

  const confirmedMissingSum = missingConfirmed.reduce((s, m) => s + Number(m.amount || 0), 0);
  const confirmedSurplusSum = surplusConfirmed.reduce((s, x) => s + Number(x.amount || 0), 0);

  const inscriptionCollected = Math.max(0, inscriptionGross - inscriptionRefunds);
  const formationCollected = Math.max(0, formationGross - formationRefunds);
  const booksCollected = Math.max(0, formationBooksGross + regularBooksGross - booksRefunds);
  const generalTreasuryCollected = tuitionGross - tuitionRefunds - confirmedMissingSum + confirmedSurplusSum;
  const photocopyCollected = photocopyCharges.reduce((s, c) => s + Number(c.costAmount || 0), 0);

  // 2. Outcomes grouped by funding source
  const bySource: Record<OutcomeFundingSource, number> = {
    SCHOOL_MONTH_BENEFICE: 0,
    INSCRIPTION_FEES: 0,
    CAISSE_NOIRE: 0,
  };

  let opDailyExpenses = 0;
  let opStaffAdvances = 0;
  let opStaffPayrollsNet = 0;
  let opTeacherAdvances = 0;
  let opTeacherPayrollsNet = 0;

  const linkedOutcomeCnTxIds = new Set<number>();

  for (const e of dailyExpenses) {
    const amt = Number(e.amount || 0);
    const src = normalizeOutcomeFundingSource(e.fundingSource);
    bySource[src] += amt;
    if (src !== "CAISSE_NOIRE") opDailyExpenses += amt;
    if (e.caisseNoireTxId) linkedOutcomeCnTxIds.add(e.caisseNoireTxId);
  }

  for (const a of staffAdvances) {
    const amt = Number(a.amount || 0);
    const src = normalizeOutcomeFundingSource(a.fundingSource);
    bySource[src] += amt;
    if (src !== "CAISSE_NOIRE") opStaffAdvances += amt;
    if (a.caisseNoireTxId) linkedOutcomeCnTxIds.add(a.caisseNoireTxId);
  }

  for (const p of staffPayrolls) {
    const net = Math.max(0, Number(p.amount || 0) - Number(p.advance || 0) + Number(p.bonus || 0));
    const src = normalizeOutcomeFundingSource(p.fundingSource);
    bySource[src] += net;
    if (src !== "CAISSE_NOIRE") opStaffPayrollsNet += net;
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
    let effectiveAmt = fullNet;
    if (targetBranchId) {
      const allLinesTotal = slip.PayslipBranchLine.reduce((acc, bl) => acc + Number(bl.amount || 0), 0);
      const branchLineTotal = slip.PayslipBranchLine
        .filter((bl) => bl.branchId === targetBranchId)
        .reduce((acc, bl) => acc + Number(bl.amount || 0), 0);
      effectiveAmt = allLinesTotal > 0 ? fullNet * (branchLineTotal / allLinesTotal) : 0;
    }
    if (effectiveAmt <= 0) continue;
    const src = normalizeOutcomeFundingSource(slip.fundingSource);
    bySource[src] += effectiveAmt;
    if (src !== "CAISSE_NOIRE") opTeacherPayrollsNet += effectiveAmt;
    if (slip.caisseNoireTxId) linkedOutcomeCnTxIds.add(slip.caisseNoireTxId);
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

  // 4. Caisse Noire strictly from CaisseNoireTransaction in scope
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
  const cnNetBalance = round2(cnTotalDeposited - cnTotalWithdrawn);

  // 5. Assemble the 6 SectionBalanceSummary objects
  const metaMap = new Map(FINANCE_SECTIONS.map((s) => [s.id, s]));

  const buildSection = (
    id: FinanceSectionId,
    grossCollected: number,
    outcomesDeducted: number,
    transfersOut: number,
    transfersIn: number,
    details?: SectionBalanceSummary["details"]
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
      netBalance: round2(g - o - out + inn),
      details,
    };
  };

  const sections: Record<FinanceSectionId, SectionBalanceSummary> = {
    GENERAL_TREASURY: buildSection(
      "GENERAL_TREASURY",
      generalTreasuryCollected,
      bySource.SCHOOL_MONTH_BENEFICE,
      transfersOutMap["GENERAL_TREASURY"] || 0,
      transfersInMap["GENERAL_TREASURY"] || 0,
      { refundsDeducted: round2(tuitionRefunds) }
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
      booksCollected,
      0,
      transfersOutMap["FORMATION_BOOKS"] || 0,
      transfersInMap["FORMATION_BOOKS"] || 0,
      {
        formationBooks: round2(formationBooksGross),
        regularBooks: round2(regularBooksGross),
        refundsDeducted: round2(booksRefunds),
      }
    ),
    PHOTOCOPY_DEDUCTIONS: buildSection(
      "PHOTOCOPY_DEDUCTIONS",
      photocopyCollected,
      0,
      transfersOutMap["PHOTOCOPY_DEDUCTIONS"] || 0,
      transfersInMap["PHOTOCOPY_DEDUCTIONS"] || 0
    ),
    CAISSE_NOIRE: buildSection(
      "CAISSE_NOIRE",
      cnManualDeposits,
      cnOutcomeWithdrawals + cnManualWithdrawals,
      cnTransferWithdrawals,
      cnTransferDeposits,
      {
        manualDeposits: round2(cnManualDeposits),
        manualWithdrawals: round2(cnManualWithdrawals),
        linkedOutcomeWithdrawals: round2(cnOutcomeWithdrawals),
      }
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
      totalDeposited: round2(cnTotalDeposited),
      totalWithdrawn: round2(cnTotalWithdrawn),
      netBalance: cnNetBalance,
    },
    totalTransferredBetweenSections: round2(totalTransferredBetweenSections),
    transferredToCaisseNoire: round2(transferredToCaisseNoire),
    transferredFromCaisseNoire: round2(transferredFromCaisseNoire),
  };
}
