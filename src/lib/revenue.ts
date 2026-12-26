import prisma from "./prisma";
import { startOfWeek, endOfWeek } from "date-fns";
import { normalizeDateToStartOfDay, LedgerVoucherCategory } from "./ledger";
import { formatVoucherDisplay } from "./voucherUtils";
import {
  getAlgiersDayBounds,
  getAlgiersTodayDateString,
  getAlgiersDateInfo,
  formatAlgiersDate,
} from "./algiersDate";

export interface RevenueSummary {
  grossRevenue: number;
  tuition: number;
  inscription: number;
  book: number;
  atelierFormation: number;
  refunds: number; // Always positive magnitude, shown separately
  missing: number; // Confirmed cash box deficit, deducted from net ("manque")
  surplus: number; // Confirmed cash box surplus, added to net ("excédent")
  netRevenue: number; // grossRevenue - refunds - missing + surplus
}

export interface BranchComparisonItem extends RevenueSummary {
  branchId: number;
  branchName: string;
}

export interface TimelineBucket extends RevenueSummary {
  key: string;
  label: string;
  dateStart: string;
  dateEnd: string;
  branchName?: string;
}

export interface RevenueDashboardVoucher {
  id: number;
  number: number;
  studentId: string;
  studentName: string;
  studentPhone: string | null;
  classId: number | null;
  className: string;
  branchId: number;
  branchName: string;
  issuingBranchName: string;
  targetBranchName?: string;
  paymentType: string;
  amount: number;
  issuedAt: string;
  issuedBy: string;
  isVoided: boolean;
  isPartial: boolean;
  status: string | null;
  levelName?: string | null;
  series?: {
    id: number;
    scope: string;
    prefix?: string | null;
    level?: { id: number; name: string } | null;
    issuingBranch?: { id: number; name: string } | null;
    targetBranch?: { id: number; name: string } | null;
  } | null;
  class?: {
    id: number;
    name: string;
    isFormation?: boolean | null;
    level?: { id: number; name: string } | null;
    branch?: { id: number; name: string } | null;
  } | null;
  voucherDisplay?: string;
}

export interface RevenueDashboardData {
  periodMode: "daily" | "weekly" | "monthly";
  dateFrom: string;
  dateTo: string;
  selectedBranchId: number | "all";
  branches: Array<{ id: number; name: string }>;
  summary: RevenueSummary;
  branchComparison: BranchComparisonItem[];
  timeline: TimelineBucket[];
  vouchers: RevenueDashboardVoucher[];
  recentLedgerEntries: Array<{
    id: number;
    date: Date;
    branchName: string;
    type: string;
    amount: number;
  }>;
  discrepancies: Array<{
    id: number;
    type: "MISSING" | "SURPLUS";
    branchId: number;
    branchName: string;
    date: string;
    amount: number;
    reason: string | null;
    declaredBy: string;
    status: string;
    confirmedBy: string | null;
    confirmedAt: string | null;
    createdAt: string;
  }>;
}

/**
 * Computes deterministic timeline bucket metadata anchored strictly to Africa/Algiers (UTC+1).
 */
function getAlgiersTimelineBucket(
  d: Date,
  periodMode: "daily" | "weekly" | "monthly"
): { bucketKey: string; dateStartStr: string; dateEndStr: string } {
  const info = getAlgiersDateInfo(d);
  if (periodMode === "daily") {
    return {
      bucketKey: info.dateStr,
      dateStartStr: info.dateStr,
      dateEndStr: info.dateStr,
    };
  }
  if (periodMode === "weekly") {
    const algiersMidnightUtc = new Date(Date.UTC(info.year, info.month - 1, info.day, 0, 0, 0));
    const dayOfWeek = (algiersMidnightUtc.getUTCDay() + 1) % 7; // Algeria week starts Saturday
    const startUtc = new Date(algiersMidnightUtc.getTime() - dayOfWeek * 86400000);
    const endUtc = new Date(startUtc.getTime() + 6 * 86400000);
    const startStr = startUtc.toISOString().split("T")[0];
    const endStr = endUtc.toISOString().split("T")[0];
    return {
      bucketKey: startStr,
      dateStartStr: startStr,
      dateEndStr: endStr,
    };
  }
  // monthly
  const ymKey = `${String(info.year).padStart(4, "0")}-${String(info.month).padStart(2, "0")}`;
  const lastDay = new Date(Date.UTC(info.year, info.month, 0)).getUTCDate();
  return {
    bucketKey: ymKey,
    dateStartStr: `${ymKey}-01`,
    dateEndStr: `${ymKey}-${String(lastDay).padStart(2, "0")}`,
  };
}

/**
 * Formats a period key into an Arabic / international readable label.
 * Anchored strictly to Africa/Algiers timezone.
 */
function formatBucketLabel(date: Date, mode: "daily" | "weekly" | "monthly"): string {
  try {
    if (mode === "daily") {
      return formatAlgiersDate(date, "ar-DZ", {
        day: "numeric",
        month: "long",
        year: "numeric",
      });
    }
    if (mode === "weekly") {
      const info = getAlgiersDateInfo(date);
      const algiersMidnightUtc = new Date(Date.UTC(info.year, info.month - 1, info.day, 0, 0, 0));
      const dayOfWeek = (algiersMidnightUtc.getUTCDay() + 1) % 7; // Algeria week starts Saturday
      const startUtc = new Date(algiersMidnightUtc.getTime() - dayOfWeek * 86400000);
      const endUtc = new Date(startUtc.getTime() + 6 * 86400000);
      return `${formatAlgiersDate(startUtc, "ar-DZ", { day: "numeric", month: "short" })} - ${formatAlgiersDate(endUtc, "ar-DZ", { day: "numeric", month: "short", year: "numeric" })}`;
    }
    if (mode === "monthly") {
      return formatAlgiersDate(date, "ar-DZ", {
        month: "long",
        year: "numeric",
      });
    }
  } catch {
    // fallback
  }
  return getAlgiersDateInfo(date).dateStr;
}

/**
 * Fetches and aggregates all daily revenue data built strictly on DailyLedger.
 */
export async function getDailyRevenueDashboardData(options?: {
  branchId?: number | "all";
  dateFrom?: string;
  dateTo?: string;
  periodMode?: "daily" | "weekly" | "monthly";
}): Promise<RevenueDashboardData> {
  const periodMode = options?.periodMode || "daily";
  const branchFilter = options?.branchId ?? "all";

  // Compute default date range if missing (default: current month in Africa/Algiers)
  const algiersToday = getAlgiersDateInfo();
  const defaultDateTo = getAlgiersTodayDateString();
  const defaultDateFrom = `${algiersToday.year}-${String(algiersToday.month).padStart(2, "0")}-01`;

  let dateFromStr: string = options?.dateFrom || "";
  let dateToStr: string = options?.dateTo || "";

  if (!dateFromStr && !dateToStr) {
    dateFromStr = defaultDateFrom;
    dateToStr = defaultDateTo;
  } else if (!dateFromStr && dateToStr) {
    dateFromStr = dateToStr;
  } else if (dateFromStr && !dateToStr) {
    dateToStr = dateFromStr;
  }

  if (dateFromStr > dateToStr) {
    const temp = dateFromStr;
    dateFromStr = dateToStr;
    dateToStr = temp;
  }

  // Algiers business day window in UTC:
  // startDate is previous day 23:00:00.000Z (start of dateFromStr in Algiers)
  // endDate is current day 22:59:59.999Z (end of dateToStr in Algiers)
  const startDate = getAlgiersDayBounds(dateFromStr).startUtc;
  const endDate = getAlgiersDayBounds(dateToStr).endUtc;

  // Fetch cached branches + query DailyLedger ONCE (derive target branch slice in memory)
  const targetBranchId = branchFilter !== "all" ? Number(branchFilter) : undefined;

  const [branches, comparisonRows, allMissingRows, allSurplusRows, voucherRows] = await Promise.all([
    import("./cachedReferenceData").then((m) => m.getCachedBranches()),
    prisma.dailyLedger.findMany({
      where: {
        date: {
          gte: startDate,
          lte: endDate,
        },
        type: { not: "PAYROLL_OUT" },
      },
      include: {
        Branch: { select: { id: true, name: true } },
      },
      orderBy: { date: "asc" },
    }),
    prisma.missingMoney.findMany({
      where: {
        date: {
          gte: startDate,
          lte: endDate,
        },
      },
      include: {
        branch: { select: { id: true, name: true } },
      },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    }),
    prisma.surplusMoney.findMany({
      where: {
        date: {
          gte: startDate,
          lte: endDate,
        },
      },
      include: {
        branch: { select: { id: true, name: true } },
      },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    }),
    prisma.voucher.findMany({
      where: {
        issuedAt: {
          gte: startDate,
          lte: endDate,
        },
        isVoided: false,
        isRefund: false,
        amount: { gt: 0 },
        ...(targetBranchId ? { issuingBranchId: targetBranchId } : {}),
      },
      include: {
        student: { select: { id: true, name: true, phone: true } },
        class: {
          select: {
            id: true,
            name: true,
            isFormation: true,
            level: { select: { id: true, name: true } },
            branch: { select: { id: true, name: true } },
          },
        },
        series: {
          select: {
            id: true,
            scope: true,
            level: { select: { id: true, name: true } },
            issuingBranch: { select: { id: true, name: true } },
            targetBranch: { select: { id: true, name: true } },
          },
        },
        workshop: { select: { id: true, title: true } },
      },
      orderBy: { issuedAt: "desc" },
    }),
  ]);

  const ledgerRows = targetBranchId
    ? comparisonRows.filter((r) => r.branchId === targetBranchId)
    : comparisonRows;

  const confirmedMissingRows = allMissingRows.filter((m) => m.status === "CONFIRMED");
  const confirmedSurplusRows = allSurplusRows.filter((s) => s.status === "CONFIRMED");

  // Calculate Overall Summary
  const summary: RevenueSummary = {
    grossRevenue: 0,
    tuition: 0,
    inscription: 0,
    book: 0,
    atelierFormation: 0,
    refunds: 0,
    missing: 0,
    surplus: 0,
    netRevenue: 0,
  };

  for (const row of ledgerRows) {
    const amount = Number(row.amount);
    const type = row.type as LedgerVoucherCategory;

    if (type === "REFUND") {
      summary.refunds += Math.abs(amount);
    } else if (type === "TUITION" || (type as string) === "EXTRA_SESSION" || (type as string) === "REVISION_SESSION") {
      summary.tuition += amount;
      summary.grossRevenue += amount;
    } else if (type === "INSCRIPTION") {
      summary.inscription += amount;
      summary.grossRevenue += amount;
    } else if (type === "BOOK") {
      summary.book += amount;
      summary.grossRevenue += amount;
    } else if (type === "ATELIER_FORMATION") {
      summary.atelierFormation += amount;
      summary.grossRevenue += amount;
    }
  }

  for (const m of confirmedMissingRows) {
    if (!targetBranchId || m.branchId === targetBranchId) {
      summary.missing += Number(m.amount);
    }
  }
  for (const s of confirmedSurplusRows) {
    if (!targetBranchId || s.branchId === targetBranchId) {
      summary.surplus += Number(s.amount);
    }
  }
  summary.netRevenue = summary.grossRevenue - summary.refunds - summary.missing + summary.surplus;

  // Calculate Branch Comparison (for all branches)
  const branchCompMap = new Map<number, BranchComparisonItem>();
  for (const b of branches) {
    branchCompMap.set(b.id, {
      branchId: b.id,
      branchName: b.name,
      grossRevenue: 0,
      tuition: 0,
      inscription: 0,
      book: 0,
      atelierFormation: 0,
      refunds: 0,
      missing: 0,
      surplus: 0,
      netRevenue: 0,
    });
  }

  for (const row of comparisonRows) {
    const item = branchCompMap.get(row.branchId);
    if (!item) continue;
    const amount = Number(row.amount);
    const type = row.type as LedgerVoucherCategory;

    if (type === "REFUND") {
      item.refunds += Math.abs(amount);
    } else if (type === "TUITION" || (type as string) === "EXTRA_SESSION" || (type as string) === "REVISION_SESSION") {
      item.tuition += amount;
      item.grossRevenue += amount;
    } else if (type === "INSCRIPTION") {
      item.inscription += amount;
      item.grossRevenue += amount;
    } else if (type === "BOOK") {
      item.book += amount;
      item.grossRevenue += amount;
    } else if (type === "ATELIER_FORMATION") {
      item.atelierFormation += amount;
      item.grossRevenue += amount;
    }
    item.netRevenue = item.grossRevenue - item.refunds - item.missing + item.surplus;
  }

  for (const m of confirmedMissingRows) {
    const item = branchCompMap.get(m.branchId);
    if (item) {
      item.missing += Number(m.amount);
      item.netRevenue = item.grossRevenue - item.refunds - item.missing + item.surplus;
    }
  }

  for (const s of confirmedSurplusRows) {
    const item = branchCompMap.get(s.branchId);
    if (item) {
      item.surplus += Number(s.amount);
      item.netRevenue = item.grossRevenue - item.refunds - item.missing + item.surplus;
    }
  }

  const branchComparison = Array.from(branchCompMap.values());

  // Aggregate Timeline (Daily, Weekly, Monthly)
  const timelineMap = new Map<string, TimelineBucket>();

  for (const row of ledgerRows) {
    const d = new Date(row.date);
    const { bucketKey, dateStartStr, dateEndStr } = getAlgiersTimelineBucket(d, periodMode);

    let bucket = timelineMap.get(bucketKey);
    if (!bucket) {
      bucket = {
        key: bucketKey,
        label: formatBucketLabel(d, periodMode),
        dateStart: dateStartStr,
        dateEnd: dateEndStr,
        grossRevenue: 0,
        tuition: 0,
        inscription: 0,
        book: 0,
        atelierFormation: 0,
        refunds: 0,
        missing: 0,
        surplus: 0,
        netRevenue: 0,
      };
      timelineMap.set(bucketKey, bucket);
    }

    const amount = Number(row.amount);
    const type = row.type as LedgerVoucherCategory;

    if (type === "REFUND") {
      bucket.refunds += Math.abs(amount);
    } else {
      bucket.grossRevenue += amount;
      if (type === "TUITION" || (type as string) === "EXTRA_SESSION" || (type as string) === "REVISION_SESSION") bucket.tuition += amount;
      else if (type === "INSCRIPTION") bucket.inscription += amount;
      else if (type === "BOOK") bucket.book += amount;
      else if (type === "ATELIER_FORMATION") bucket.atelierFormation += amount;
    }
    bucket.netRevenue = bucket.grossRevenue - bucket.refunds - bucket.missing + bucket.surplus;
  }

  for (const m of confirmedMissingRows) {
    if (targetBranchId && m.branchId !== targetBranchId) continue;
    const d = new Date(m.date);
    const { bucketKey, dateStartStr, dateEndStr } = getAlgiersTimelineBucket(d, periodMode);

    let bucket = timelineMap.get(bucketKey);
    if (!bucket) {
      bucket = {
        key: bucketKey,
        label: formatBucketLabel(d, periodMode),
        dateStart: dateStartStr,
        dateEnd: dateEndStr,
        grossRevenue: 0,
        tuition: 0,
        inscription: 0,
        book: 0,
        atelierFormation: 0,
        refunds: 0,
        missing: 0,
        surplus: 0,
        netRevenue: 0,
      };
      timelineMap.set(bucketKey, bucket);
    }

    const amount = Number(m.amount);
    bucket.missing += amount;
    bucket.netRevenue = bucket.grossRevenue - bucket.refunds - bucket.missing + bucket.surplus;
  }

  for (const s of confirmedSurplusRows) {
    if (targetBranchId && s.branchId !== targetBranchId) continue;
    const d = new Date(s.date);
    const { bucketKey, dateStartStr, dateEndStr } = getAlgiersTimelineBucket(d, periodMode);

    let bucket = timelineMap.get(bucketKey);
    if (!bucket) {
      bucket = {
        key: bucketKey,
        label: formatBucketLabel(d, periodMode),
        dateStart: dateStartStr,
        dateEnd: dateEndStr,
        grossRevenue: 0,
        tuition: 0,
        inscription: 0,
        book: 0,
        atelierFormation: 0,
        refunds: 0,
        missing: 0,
        surplus: 0,
        netRevenue: 0,
      };
      timelineMap.set(bucketKey, bucket);
    }

    const amount = Number(s.amount);
    bucket.surplus += amount;
    bucket.netRevenue = bucket.grossRevenue - bucket.refunds - bucket.missing + bucket.surplus;
  }

  // Sort timeline by date descending for tabular view
  const timeline = Array.from(timelineMap.values()).sort((a, b) => b.key.localeCompare(a.key));

  const branchNameMap = new Map(branches.map((b) => [b.id, b.name]));

  // Format detailed vouchers for audit trail and day-level inspection
  const formattedVouchers: RevenueDashboardVoucher[] = voucherRows.map((v) => {
    const bName = branchNameMap.get(v.issuingBranchId) || `Branche #${v.issuingBranchId}`;
    const lvlName = v.class?.level?.name || v.series?.level?.name || null;
    return {
      id: v.id,
      number: v.number,
      studentId: v.studentId,
      studentName: v.student?.name || "—",
      studentPhone: v.student?.phone || null,
      classId: v.classId,
      className: v.class?.name || v.workshop?.title || "—",
      branchId: v.issuingBranchId,
      branchName: bName,
      issuingBranchName: bName,
      targetBranchName: branchNameMap.get(v.targetBranchId) || `Branche #${v.targetBranchId}`,
      paymentType: v.paymentType,
      amount: Number(v.amount),
      issuedAt: v.issuedAt.toISOString(),
      issuedBy: v.issuedBy,
      isVoided: v.isVoided,
      isPartial: v.isPartial,
      status: v.status,
      levelName: lvlName,
      series: v.series as any,
      class: v.class as any,
      voucherDisplay: formatVoucherDisplay(v as any, {
        branchName: bName,
        levelName: lvlName || undefined,
      }),
    };
  });

  // Recent ledger entries for transparency
  const recentLedgerEntries = ledgerRows
    .slice(-30)
    .reverse()
    .map((r) => ({
      id: r.id,
      date: r.date,
      branchName: r.Branch.name,
      type: r.type,
      amount: Number(r.amount),
    }));

  const discrepancies = [
    ...allMissingRows
      .filter((m) => !targetBranchId || m.branchId === targetBranchId)
      .map((m) => ({
        id: m.id,
        type: "MISSING" as const,
        branchId: m.branchId,
        branchName: m.branch?.name || branchNameMap.get(m.branchId) || `Branche #${m.branchId}`,
        date: m.date.toISOString(),
        amount: Number(m.amount),
        reason: m.reason,
        declaredBy: m.declaredBy,
        status: m.status,
        confirmedBy: m.confirmedBy,
        confirmedAt: m.confirmedAt ? m.confirmedAt.toISOString() : null,
        createdAt: m.createdAt.toISOString(),
      })),
    ...allSurplusRows
      .filter((s) => !targetBranchId || s.branchId === targetBranchId)
      .map((s) => ({
        id: s.id,
        type: "SURPLUS" as const,
        branchId: s.branchId,
        branchName: s.branch?.name || branchNameMap.get(s.branchId) || `Branche #${s.branchId}`,
        date: s.date.toISOString(),
        amount: Number(s.amount),
        reason: s.reason,
        declaredBy: s.declaredBy,
        status: s.status,
        confirmedBy: s.confirmedBy,
        confirmedAt: s.confirmedAt ? s.confirmedAt.toISOString() : null,
        createdAt: s.createdAt.toISOString(),
      })),
  ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime() || new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return {
    periodMode,
    dateFrom: dateFromStr,
    dateTo: dateToStr,
    selectedBranchId: branchFilter,
    branches,
    summary,
    branchComparison,
    timeline,
    vouchers: formattedVouchers,
    recentLedgerEntries,
    discrepancies,
  };
}

export interface DailyBranchLedgerData {
  branch: {
    id: number;
    name: string;
    address: string;
  };
  date: Date;
  dateStr: string;
  summary: {
    tuition: number;
    inscription: number;
    book: number;
    atelierFormation: number;
    grossRevenue: number;
    refunds: number;
    confirmedMissing: number;
    pendingMissing: number;
    confirmedSurplus: number;
    pendingSurplus: number;
    netCash: number; // grossRevenue - refunds - confirmedMissing + confirmedSurplus
  };
  missingMoneyList: Array<{
    id: number;
    amount: number;
    reason: string | null;
    declaredBy: string;
    status: string;
    confirmedBy: string | null;
    confirmedAt: Date | null;
    createdAt: Date;
  }>;
  surplusMoneyList: Array<{
    id: number;
    amount: number;
    reason: string | null;
    declaredBy: string;
    status: string;
    confirmedBy: string | null;
    confirmedAt: Date | null;
    createdAt: Date;
  }>;
  todayVouchers: Array<{
    id: number;
    number: number;
    studentId?: string | null;
    studentName: string;
    className: string;
    targetBranchId?: number;
    targetBranchName?: string | null;
    paymentType: string;
    amount: number;
    issuedAt: Date;
    issuedBy: string;
    isPartial: boolean;
    isRefund?: boolean;
    status?: string | null;
    workshopId?: number | null;
    voucherDisplay?: string;
  }>;
  todayTransfers: Array<{
    id: number;
    studentId?: string | null;
    studentName: string;
    fromClassName: string;
    fromBranchName: string;
    toClassName: string;
    toBranchName: string;
    transferredSessions: number;
    amount: number;
    transferredBy: string;
    transferredAt: Date;
    direction: "IN" | "OUT" | "INTERNAL";
    notes: string | null;
  }>;
  transfersInTotal: number;
  transfersOutTotal: number;
  todayCrossPayments: Array<{
    id: number;
    voucherDisplay: string;
    number: number;
    studentId?: string | null;
    studentName: string;
    className: string;
    issuingBranchId: number;
    issuingBranchName: string;
    targetBranchId: number;
    targetBranchName: string;
    paymentType: string;
    amount: number;
    issuedAt: Date;
    issuedBy: string;
    direction: "IN" | "OUT";
    cashImpact: number;
    isRefund?: boolean;
  }>;
  crossPaymentsInTotal: number;
  crossPaymentsOutTotal: number;
}

/**
 * Fetches money at a specific branch for a specific day, broken down by fee types.
 * Reads from the exact same DailyLedger and Voucher tables as the revenue dashboard.
 */
export async function getDailyBranchLedgerData(
  branchId: number,
  targetDate?: Date | string
): Promise<DailyBranchLedgerData | null> {
  const branch = await prisma.branch.findUnique({
    where: { id: branchId },
    select: { id: true, name: true, address: true },
  });

  if (!branch) return null;

  const dayBounds = getAlgiersDayBounds(targetDate || new Date());
  const startOfDay = dayBounds.startUtc;
  const endOfDay = dayBounds.endUtc;

  // Reads from the same ledger data as §1.1's revenue dashboard, just filtered to one day and one branch
  const [ledgerRows, missingRecords, surplusRecords, allDayVouchers, todayTransfers, allBranchesList] = await Promise.all([
    prisma.dailyLedger.findMany({
      where: {
        branchId,
        date: { gte: startOfDay, lte: endOfDay },
        type: { not: "PAYROLL_OUT" },
      },
    }),
    prisma.missingMoney.findMany({
      where: {
        branchId,
        date: { gte: startOfDay, lte: endOfDay },
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.surplusMoney.findMany({
      where: {
        branchId,
        date: { gte: startOfDay, lte: endOfDay },
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.voucher.findMany({
      where: {
        issuedAt: { gte: startOfDay, lte: endOfDay },
        amount: { gt: 0 },
        AND: [
          {
            // Include active payment vouchers, active refund vouchers (isRefund: true),
            // and same-day full-refunded originals (status: "REFUNDED") so the daily
            // voucher log reconciles 1:1 with DailyLedger Gross Collected and Refunds Today.
            OR: [
              { isVoided: false },
              { status: "REFUNDED", isRefund: false },
            ],
          },
          {
            OR: [
              { issuingBranchId: branchId },
              { targetBranchId: branchId },
              { class: { branchId } },
              { workshop: { branchId } },
            ],
          },
        ],
      },
      include: {
        student: { select: { id: true, name: true } },
        class: {
          select: {
            id: true,
            name: true,
            isFormation: true,
            level: { select: { id: true, name: true } },
            branch: { select: { id: true, name: true } },
          },
        },
        series: {
          select: {
            id: true,
            scope: true,
            level: { select: { id: true, name: true } },
            issuingBranch: { select: { id: true, name: true } },
            targetBranch: { select: { id: true, name: true } },
          },
        },
        workshop: { select: { id: true, title: true, Branch: { select: { id: true, name: true } } } },
      },
      orderBy: { issuedAt: "desc" },
    }),
    prisma.enrollmentTransfer.findMany({
      where: {
        transferredAt: { gte: startOfDay, lte: endOfDay },
        OR: [
          { fromEnrollment: { class: { branchId } } },
          { toEnrollment: { class: { branchId } } },
        ],
      },
      include: {
        fromEnrollment: {
          include: {
            student: { select: { id: true, name: true } },
            class: { include: { branch: { select: { id: true, name: true } } } },
          },
        },
        toEnrollment: {
          include: {
            student: { select: { id: true, name: true } },
            class: { include: { branch: { select: { id: true, name: true } } } },
          },
        },
      },
      orderBy: { transferredAt: "desc" },
    }),
    prisma.branch.findMany({
      select: { id: true, name: true },
      orderBy: { id: "asc" },
    }),
  ]);

  const branchMap = new Map<number, string>(allBranchesList.map((b) => [b.id, b.name]));
  const todayVouchers = allDayVouchers.filter((v) => v.issuingBranchId === branchId);
  const crossVouchers = allDayVouchers.filter((v) => {
    const targetBId = v.targetBranchId || v.class?.branch?.id || v.workshop?.Branch?.id || v.issuingBranchId;
    const isCross =
      v.issuingBranchId !== targetBId ||
      (v.class?.branch?.id && v.class.branch.id !== v.issuingBranchId) ||
      (v.workshop?.Branch?.id && v.workshop.Branch.id !== v.issuingBranchId);
    if (!isCross) return false;
    return (
      v.issuingBranchId === branchId ||
      targetBId === branchId ||
      v.class?.branch?.id === branchId ||
      v.workshop?.Branch?.id === branchId
    );
  });

  const summary = {
    tuition: 0,
    inscription: 0,
    book: 0,
    atelierFormation: 0,
    grossRevenue: 0,
    refunds: 0,
    confirmedMissing: 0,
    pendingMissing: 0,
    confirmedSurplus: 0,
    pendingSurplus: 0,
    netCash: 0,
  };

  for (const row of ledgerRows) {
    const amount = Number(row.amount);
    const type = row.type as LedgerVoucherCategory;
    if (type === "REFUND") {
      summary.refunds += Math.abs(amount);
    } else if (type === "TUITION" || (type as string) === "EXTRA_SESSION" || (type as string) === "REVISION_SESSION") {
      summary.tuition += amount;
      summary.grossRevenue += amount;
    } else if (type === "INSCRIPTION") {
      summary.inscription += amount;
      summary.grossRevenue += amount;
    } else if (type === "BOOK") {
      summary.book += amount;
      summary.grossRevenue += amount;
    } else if (type === "ATELIER_FORMATION") {
      summary.atelierFormation += amount;
      summary.grossRevenue += amount;
    }
  }

  for (const m of missingRecords) {
    const amt = Number(m.amount);
    if (m.status === "CONFIRMED") {
      summary.confirmedMissing += amt;
    } else if (m.status === "PENDING") {
      summary.pendingMissing += amt;
    }
  }

  for (const s of surplusRecords) {
    const amt = Number(s.amount);
    if (s.status === "CONFIRMED") {
      summary.confirmedSurplus += amt;
    } else if (s.status === "PENDING") {
      summary.pendingSurplus += amt;
    }
  }

  summary.netCash = summary.grossRevenue - summary.refunds - summary.confirmedMissing + summary.confirmedSurplus;

  return {
    branch,
    date: dayBounds.normalizedUtcMidnight,
    dateStr: dayBounds.dateStr,
    summary,
    missingMoneyList: missingRecords.map((m) => ({
      id: m.id,
      amount: Number(m.amount),
      reason: m.reason,
      declaredBy: m.declaredBy,
      status: m.status,
      confirmedBy: m.confirmedBy,
      confirmedAt: m.confirmedAt,
      createdAt: m.createdAt,
    })),
    surplusMoneyList: surplusRecords.map((s) => ({
      id: s.id,
      amount: Number(s.amount),
      reason: s.reason,
      declaredBy: s.declaredBy,
      status: s.status,
      confirmedBy: s.confirmedBy,
      confirmedAt: s.confirmedAt,
      createdAt: s.createdAt,
    })),
    todayVouchers: todayVouchers.map((v) => {
      const lvlName = v.class?.level?.name || v.series?.level?.name || null;
      return {
        id: v.id,
        number: v.number,
        studentId: v.student?.id || v.studentId || null,
        studentName: v.student?.name || "—",
        className: v.class?.name || v.workshop?.title || "—",
        targetBranchId: v.targetBranchId,
        targetBranchName: v.class?.branch?.name || v.workshop?.Branch?.name || null,
        paymentType: v.paymentType,
        amount: Number(v.amount),
        issuedAt: v.issuedAt,
        issuedBy: v.issuedBy,
        isPartial: v.isPartial,
        isRefund: v.isRefund,
        status: v.status,
        workshopId: v.workshopId,
        series: v.series,
        class: v.class,
        voucherDisplay: formatVoucherDisplay(v as any, {
          branchName: branch.name,
          levelName: lvlName || undefined,
          isWorkshop: Boolean(v.workshopId || v.paymentType === "WORKSHOP"),
        }),
      };
    }),
    todayTransfers: (() => {
      let inTotal = 0;
      let outTotal = 0;
      return (todayTransfers || []).map((t) => {
        const fromBId = t.fromEnrollment.class.branch.id;
        const toBId = t.toEnrollment.class.branch.id;
        let direction: "IN" | "OUT" | "INTERNAL" = "INTERNAL";
        const amt = Number(t.amount || 0);

        if (fromBId === branchId && toBId !== branchId) {
          direction = "OUT";
        } else if (toBId === branchId && fromBId !== branchId) {
          direction = "IN";
        }

        return {
          id: t.id,
          studentId: t.fromEnrollment?.student?.id || t.toEnrollment?.student?.id || null,
          studentName: t.fromEnrollment.student.name || t.toEnrollment.student.name || "—",
          fromClassName: t.fromEnrollment.class.name,
          fromBranchName: t.fromEnrollment.class.branch.name,
          toClassName: t.toEnrollment.class.name,
          toBranchName: t.toEnrollment.class.branch.name,
          transferredSessions: t.transferredSessions,
          amount: amt,
          transferredBy: t.transferredBy,
          transferredAt: t.transferredAt,
          direction,
          notes: t.notes,
        };
      });
    })(),
    transfersInTotal: (todayTransfers || [])
      .filter((t) => t.toEnrollment.class.branch.id === branchId && t.fromEnrollment.class.branch.id !== branchId)
      .reduce((sum, t) => sum + Number(t.amount || 0), 0),
    transfersOutTotal: (todayTransfers || [])
      .filter((t) => t.fromEnrollment.class.branch.id === branchId && t.toEnrollment.class.branch.id !== branchId)
      .reduce((sum, t) => sum + Number(t.amount || 0), 0),
    todayCrossPayments: crossVouchers.map((v) => {
      const targetBId = v.targetBranchId || v.class?.branch?.id || v.workshop?.Branch?.id || v.issuingBranchId;
      const issuingBId = v.issuingBranchId;
      const issuingBranchName = branchMap.get(issuingBId) || v.series?.issuingBranch?.name || `Branche #${issuingBId}`;
      const targetBranchName = branchMap.get(targetBId) || v.class?.branch?.name || v.workshop?.Branch?.name || v.series?.targetBranch?.name || `Branche #${targetBId}`;
      const direction: "IN" | "OUT" = targetBId === branchId && issuingBId !== branchId ? "IN" : "OUT";
      const amt = Number(v.amount);
      const lvlName = v.class?.level?.name || v.series?.level?.name || null;

      return {
        id: v.id,
        voucherDisplay: formatVoucherDisplay(v as any, {
          branchName: issuingBranchName,
          levelName: lvlName || undefined,
          isWorkshop: Boolean(v.workshopId || v.paymentType === "WORKSHOP"),
        }),
        number: v.number,
        studentId: v.student?.id || v.studentId || null,
        studentName: v.student?.name || "—",
        className: v.class?.name || v.workshop?.title || "—",
        issuingBranchId: issuingBId,
        issuingBranchName,
        targetBranchId: targetBId,
        targetBranchName,
        paymentType: v.paymentType,
        amount: amt,
        issuedAt: v.issuedAt,
        issuedBy: v.issuedBy,
        direction,
        cashImpact: direction === "IN" ? 0 : amt,
        isRefund: v.isRefund,
      };
    }),
    crossPaymentsInTotal: crossVouchers
      .filter((v) => {
        const targetBId = v.targetBranchId || v.class?.branch?.id || v.workshop?.Branch?.id;
        return (targetBId === branchId || v.class?.branch?.id === branchId || v.workshop?.Branch?.id === branchId) && v.issuingBranchId !== branchId;
      })
      .reduce((sum, v) => sum + (v.isRefund ? -Number(v.amount || 0) : Number(v.amount || 0)), 0),
    crossPaymentsOutTotal: crossVouchers
      .filter((v) => {
        const targetBId = v.targetBranchId || v.class?.branch?.id || v.workshop?.Branch?.id;
        return v.issuingBranchId === branchId && targetBId !== branchId && targetBId !== undefined;
      })
      .reduce((sum, v) => sum + (v.isRefund ? -Number(v.amount || 0) : Number(v.amount || 0)), 0),
  };
}

