import nextDynamic from "next/dynamic";
import BackButton from "@/components/BackButton";
import prisma from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { getAuthSession, getActiveBranchId } from "@/lib/auth";
import { getDailyRevenueDashboardData } from "@/lib/revenue";
import { getOwnerPayrollOverview } from "@/lib/payroll";
import { getFinanceTreasurySummary } from "@/lib/financeTreasury";
import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import {
  TrendingUp,
  TrendingDown,
  Receipt,
  GraduationCap,
  Users,
  Wallet,
  Coins,
  ArrowRightLeft,
} from "lucide-react";

const DailyRevenueDashboard = nextDynamic(() => import("@/components/revenue/DailyRevenueDashboard"), {
  loading: () => <div className="p-8 text-center text-muted animate-pulse">Chargement du tableau de bord...</div>,
});

const PayrollClientTabs = nextDynamic(() => import("../payroll/PayrollClientTabs"), {
  loading: () => <div className="p-8 text-center text-muted animate-pulse">Chargement de la paie...</div>,
});

const DailyExpensesSection = nextDynamic(() => import("@/components/finance/DailyExpensesSection"), {
  loading: () => <div className="p-8 text-center text-muted animate-pulse">Chargement des dépenses...</div>,
});

const CaisseNoireSection = nextDynamic(() => import("@/components/finance/CaisseNoireSection"), {
  loading: () => <div className="p-8 text-center text-muted animate-pulse">Chargement de la Caisse Noire...</div>,
});

const StaffPayrollSection = nextDynamic(() => import("@/components/finance/StaffPayrollSection"), {
  loading: () => <div className="p-8 text-center text-muted animate-pulse">Chargement du personnel...</div>,
});

const TransferredMoneySection = nextDynamic(() => import("@/components/finance/TransferredMoneySection"), {
  loading: () => <div className="p-8 text-center text-muted animate-pulse">Chargement des transferts...</div>,
});

import { getTranslations, getLocale } from "next-intl/server";
import { getCaisseNoireSummary } from "@/lib/financeActions";
import GlobalFinanceTopActions from "@/components/finance/GlobalFinanceTopActions";
import TreasurySectionBalancesPanel from "@/components/finance/TreasurySectionBalancesPanel";
import RevenueFilterBar from "@/components/revenue/RevenueFilterBar";
import {
  getAlgiersDateInfo,
  getAlgiersDayBounds,
  getAlgiersTodayDateString,
} from "@/lib/algiersDate";
import { getPaymentTypeLabel } from "@/lib/voucherUtils";
import { normalizeOutcomeFundingSource, getOutcomeFundingSourceMeta } from "@/lib/financeConstants";

export const dynamic = "force-dynamic";
export const revalidate = 0;

interface PageProps {
  searchParams: Promise<{
    section?: "revenue" | "expenses" | "caisseNoire" | "payroll" | "staff" | "transfers";
    tab?: "runs" | "deductions" | "rates" | "overview" | "payslips" | "photocopy" | "advances";
    subTab?: "STUDENTS" | "SECTIONS";
    dateFrom?: string;
    dateTo?: string;
    branchId?: string;
    periodMode?: "daily" | "weekly" | "monthly";
    runId?: string;
    page?: string;
  }>;
}

export default async function FinancePage(props: PageProps) {
  const searchParams = await props.searchParams;
  const session = await getAuthSession();
  const t = await getTranslations("finance");
  const locale = await getLocale();
  const isAr = locale === "ar";
  const numLocale = isAr ? "ar-DZ" : "fr-DZ";

  // Strict Phase 3 owner-only protection
  if (!session.can("view", "finance") || !session.isOwner) {
    return (
      <Card className="p-8 text-center max-w-md mx-auto my-8 border-danger-soft">
        <div className="flex flex-col items-center gap-3">
          <Badge variant="danger" size="md" withDot>
            {t("unauthorizedTitle")}
          </Badge>
          <p className="text-table-body text-muted">
            {t("unauthorizedDesc")}
          </p>
        </div>
      </Card>
    );
  }

  const activeBranchId = await getActiveBranchId();

  // Branch Selection logic
  let selectedBranchParam: number | "all" = "all";
  if (searchParams.branchId) {
    selectedBranchParam = searchParams.branchId === "all" ? "all" : Number(searchParams.branchId);
  } else if (!session.isOwner) {
    selectedBranchParam = activeBranchId;
  }
  const targetBranchId = selectedBranchParam !== "all" ? Number(selectedBranchParam) : undefined;

  // Active Section: revenue | expenses | caisseNoire | payroll | staff | transfers
  let activeSection: "revenue" | "expenses" | "caisseNoire" | "payroll" | "staff" | "transfers" = "revenue";
  if (
    searchParams.section === "payroll" ||
    searchParams.section === "revenue" ||
    searchParams.section === "expenses" ||
    searchParams.section === "caisseNoire" ||
    searchParams.section === "staff" ||
    searchParams.section === "transfers"
  ) {
    activeSection = searchParams.section;
  } else if (
    searchParams.tab === "runs" ||
    searchParams.tab === "deductions" ||
    searchParams.tab === "rates" ||
    searchParams.tab === "overview" ||
    searchParams.tab === "payslips" ||
    searchParams.tab === "photocopy" ||
    searchParams.tab === "advances"
  ) {
    activeSection = "payroll";
  }

  // Normalized currentTab for Payroll
  let currentTab = searchParams.tab || (activeSection === "payroll" ? "runs" : "revenue");
  if (currentTab === "overview" || currentTab === "payslips") currentTab = "runs";
  if (currentTab === "photocopy" || currentTab === "advances") currentTab = "deductions";

  // Resolve authoritative Africa/Algiers period range up front so EVERY query on the page uses identical bounds
  const algiersToday = getAlgiersDateInfo();
  const defaultDateTo = getAlgiersTodayDateString();
  const defaultDateFrom = `${algiersToday.year}-${String(algiersToday.month).padStart(2, "0")}-01`;

  let periodDateFromStr = searchParams.dateFrom || (searchParams as any).date || "";
  let periodDateToStr = searchParams.dateTo || (searchParams as any).date || "";

  if (!periodDateFromStr && !periodDateToStr) {
    periodDateFromStr = defaultDateFrom;
    periodDateToStr = defaultDateTo;
  } else if (!periodDateFromStr && periodDateToStr) {
    periodDateFromStr = periodDateToStr;
  } else if (periodDateFromStr && !periodDateToStr) {
    periodDateToStr = periodDateFromStr;
  }

  if (periodDateFromStr > periodDateToStr) {
    const tmp = periodDateFromStr;
    periodDateFromStr = periodDateToStr;
    periodDateToStr = tmp;
  }

  const periodStartUtc = getAlgiersDayBounds(periodDateFromStr).startUtc;
  const periodEndUtc = getAlgiersDayBounds(periodDateToStr).endUtc;
  const periodRangeLabel =
    periodDateFromStr === periodDateToStr
      ? periodDateFromStr
      : `${periodDateFromStr} → ${periodDateToStr}`;

  const [fromYearNum, fromMonthNum] = periodDateFromStr.split("-").map(Number);
  const [toYearNum, toMonthNum] = periodDateToStr.split("-").map(Number);

  // Build Pending StaffPayroll month/year filter overlapping [fromYear/fromMonth .. toYear/toMonth]
  const staffPendingMonthFilter: Prisma.StaffPayrollWhereInput =
    fromYearNum === toYearNum
      ? {
          status: "PENDING",
          year: fromYearNum,
          month: { gte: fromMonthNum, lte: toMonthNum },
        }
      : {
          status: "PENDING",
          OR: [
            { year: fromYearNum, month: { gte: fromMonthNum } },
            { year: { gt: fromYearNum, lt: toYearNum } },
            { year: toYearNum, month: { lte: toMonthNum } },
          ],
        };

  // Fetch Core Data (Revenue + Unified Treasury + Active Section data) in ONE parallel batch
  const [
    allBranchesData,
    dashboardData,
    treasurySummary,
    rawDailyExpenses,
    caisseNoireData,
    rawStaffMembers,
    rawStaffPayrolls,
    rawStaffAdvances,
    rawSectionTransfers,
  ] = await Promise.all([
    import("@/lib/cachedReferenceData").then((m) => m.getCachedBranches()),
    getDailyRevenueDashboardData({
      branchId: selectedBranchParam,
      dateFrom: periodDateFromStr,
      dateTo: periodDateToStr,
      periodMode: searchParams.periodMode || "daily",
    }),
    getFinanceTreasurySummary({
      dateFrom: periodDateFromStr,
      dateTo: periodDateToStr,
      branchId: selectedBranchParam,
    }),
    activeSection === "expenses"
      ? prisma.dailyExpense.findMany({
          where: {
            date: { gte: periodStartUtc, lte: periodEndUtc },
            ...(targetBranchId ? { branchId: targetBranchId } : {}),
          },
          include: { branch: { select: { id: true, name: true } } },
          orderBy: [{ date: "desc" }, { id: "desc" }],
        })
      : Promise.resolve([]),
    activeSection === "caisseNoire"
      ? getCaisseNoireSummary({
          dateFrom: periodDateFromStr,
          dateTo: periodDateToStr,
        })
      : Promise.resolve(null),
    activeSection === "staff"
      ? prisma.staffMember.findMany({
          where: targetBranchId ? { branchId: targetBranchId } : undefined,
          include: { branch: { select: { id: true, name: true } } },
          orderBy: { name: "asc" },
        })
      : Promise.resolve([]),
    activeSection === "staff"
      ? prisma.staffPayroll.findMany({
          where: {
            AND: [
              ...(targetBranchId ? [{ staffMember: { branchId: targetBranchId } }] : []),
              {
                OR: [
                  { status: "PAID", paidAt: { gte: periodStartUtc, lte: periodEndUtc } },
                  staffPendingMonthFilter,
                ],
              },
            ],
          },
          include: {
            staffMember: {
              select: {
                name: true,
                roleTitle: true,
                phone: true,
                branchId: true,
                branch: { select: { name: true } },
              },
            },
          },
          orderBy: [{ paidAt: "desc" }, { year: "desc" }, { month: "desc" }],
        })
      : Promise.resolve([]),
    activeSection === "staff"
      ? prisma.staffAdvance.findMany({
          where: {
            date: { gte: periodStartUtc, lte: periodEndUtc },
            ...(targetBranchId ? { staffMember: { branchId: targetBranchId } } : {}),
          },
          include: {
            staffMember: {
              select: {
                name: true,
                roleTitle: true,
                branchId: true,
              },
            },
          },
          orderBy: [{ date: "desc" }, { id: "desc" }],
        })
      : Promise.resolve([]),
    activeSection === "transfers"
      ? prisma.sectionTransfer.findMany({
          where: {
            date: { gte: periodStartUtc, lte: periodEndUtc },
            ...(targetBranchId ? { branchId: targetBranchId } : {}),
          },
          orderBy: [{ date: "desc" }, { id: "desc" }],
        })
      : Promise.resolve([]),
  ]);

  const formattedExpenses = rawDailyExpenses.map((e) => ({
    id: e.id,
    branchId: e.branchId,
    branchName: e.branch?.name,
    amount: Number(e.amount),
    description: e.description,
    category: e.category,
    fundingSource: normalizeOutcomeFundingSource((e as any).fundingSource),
    date: e.date,
    recordedBy: e.recordedBy,
  }));

  const formattedStaff = rawStaffMembers.map((s) => ({
    id: s.id,
    name: s.name,
    roleTitle: s.roleTitle,
    phone: s.phone,
    branchId: s.branchId,
    branchName: s.branch?.name,
    baseSalary: Number(s.baseSalary),
    isActive: s.isActive,
  }));

  const formattedStaffPayrolls = rawStaffPayrolls.map((p) => ({
    id: p.id,
    staffMemberId: p.staffMemberId,
    staffName: p.staffMember.name,
    roleTitle: p.staffMember.roleTitle,
    phone: p.staffMember.phone,
    branchId: p.staffMember.branchId,
    branchName: p.staffMember.branch?.name,
    month: p.month,
    year: p.year,
    amount: Number(p.amount),
    advance: Number((p as any).advance || 0),
    bonus: Number((p as any).bonus || 0),
    status: p.status,
    fundingSource: normalizeOutcomeFundingSource((p as any).fundingSource),
    paidAt: p.paidAt,
    notes: p.notes,
  }));

  const formattedStaffAdvances = rawStaffAdvances.map((a) => ({
    id: a.id,
    staffMemberId: a.staffMemberId,
    staffName: a.staffMember.name,
    roleTitle: a.staffMember.roleTitle,
    amount: Number(a.amount),
    date: a.date.toISOString(),
    month: a.month,
    year: a.year,
    fundingSource: normalizeOutcomeFundingSource((a as any).fundingSource),
    notes: a.notes,
    recordedBy: a.recordedBy,
  }));

  const formattedSectionTransfers = rawSectionTransfers.map((st) => ({
    id: st.id,
    fromSection: st.fromSection,
    toSection: st.toSection,
    amount: Number(st.amount),
    date: st.date.toISOString(),
    reason: st.reason,
    recordedBy: st.recordedBy,
    branchId: st.branchId,
    caisseNoireTxId: st.caisseNoireTxId,
    createdAt: st.createdAt.toISOString(),
  }));

  // Section 2: Payroll data (strictly date-range & branch filtered)
  let overviewData: any = {
    totalRevenue: 0,
    totalGrossPayroll: 0,
    totalAdvances: 0,
    totalPhotocopyDeductions: 0,
    totalNetPayroll: 0,
    operatingMargin: 0,
    branchBreakdown: [],
  };
  let payrollRuns: any[] = [];
  let payslips: any[] = [];
  let teachers: any[] = [];
  let photocopyCharges: any[] = [];
  let salaryAdvances: any[] = [];
  let allSalaryAdvances: any[] = [];
  let branches: any[] = [];
  let financialReport: any = null;
  const teacherMap = new Map<string, string>();

  if (activeSection === "payroll") {
    if (currentTab === "runs") {
      // Confirmed/Paid slips filtered by payment date (paidAt), with periodEnd fallback for legacy null paidAt;
      // Draft slips included when their PayrollRun period overlaps the selected date range.
      const payslipWhere: Prisma.PayslipWhereInput = {
        personType: "TEACHER",
        ...(targetBranchId
          ? { PayslipBranchLine: { some: { branchId: targetBranchId } } }
          : {}),
        OR: [
          {
            PayrollRun: { status: { in: ["PAID", "VALIDATED", "CONFIRMED"] } },
            paidAt: { gte: periodStartUtc, lte: periodEndUtc },
          },
          {
            paidAt: null,
            PayrollRun: {
              status: { in: ["PAID", "VALIDATED", "CONFIRMED"] },
              periodEnd: { gte: periodStartUtc, lte: periodEndUtc },
            },
          },
          {
            PayrollRun: {
              status: "DRAFT",
              periodEnd: { gte: periodStartUtc },
              periodStart: { lte: periodEndUtc },
            },
          },
        ],
      };

      const [rawOverview, rawPayslips, teacherList] = await Promise.all([
        getOwnerPayrollOverview(periodStartUtc, periodEndUtc),
        prisma.payslip.findMany({
          where: payslipWhere,
          orderBy: [{ paidAt: "desc" }, { id: "desc" }],
          include: {
            PayrollRun: { select: { periodStart: true, periodEnd: true, status: true } },
            PayslipBranchLine: {
              include: { Branch: { select: { id: true, name: true } } },
            },
          },
        }),
        prisma.teacher.findMany({ select: { id: true, name: true } }),
      ]);

      const advanceRangeStart = rawPayslips.reduce(
        (min, p) => (p.PayrollRun.periodStart < min ? p.PayrollRun.periodStart : min),
        periodStartUtc
      );
      const advanceRangeEnd = rawPayslips.reduce(
        (max, p) => (p.PayrollRun.periodEnd > max ? p.PayrollRun.periodEnd : max),
        periodEndUtc
      );
      const rawAdvances =
        rawPayslips.length > 0
          ? await prisma.salaryAdvance.findMany({
              where: {
                personId: { in: Array.from(new Set(rawPayslips.map((p) => p.personId))) },
                date: {
                  gte: advanceRangeStart,
                  lte: advanceRangeEnd,
                },
              },
              orderBy: { date: "asc" },
            })
          : [];

      overviewData = rawOverview;
      payrollRuns = [];
      payslips = rawPayslips;
      allSalaryAdvances = rawAdvances;
      financialReport = null;
      teacherList.forEach((tItem) => teacherMap.set(tItem.id, tItem.name));
    } else if (currentTab === "deductions") {
      const [rawPhotocopy, rawAdvances, teacherList, branchTeacherLinks] = await Promise.all([
        prisma.photocopyCharge.findMany({
          where: {
            date: { gte: periodStartUtc, lte: periodEndUtc },
            ...(targetBranchId ? { branchId: targetBranchId } : {}),
          },
          orderBy: [{ date: "desc" }, { id: "desc" }],
          include: {
            Branch: { select: { id: true, name: true } },
            Teacher: { select: { id: true, name: true } },
          },
        }),
        prisma.salaryAdvance.findMany({
          where: {
            date: { gte: periodStartUtc, lte: periodEndUtc },
          },
          orderBy: [{ date: "desc" }, { id: "desc" }],
        }),
        prisma.teacher.findMany({
          select: { id: true, name: true, photocopyRatePerPage: true },
          orderBy: { name: "asc" },
        }),
        targetBranchId
          ? prisma.teacherBranch.findMany({
              where: { branchId: targetBranchId },
              select: { teacherId: true },
            })
          : Promise.resolve([]),
      ]);

      const branchTeacherIds = targetBranchId
        ? new Set(branchTeacherLinks.map((tb) => tb.teacherId))
        : null;

      photocopyCharges = rawPhotocopy;
      salaryAdvances = branchTeacherIds
        ? rawAdvances.filter((a) => branchTeacherIds.has(a.personId))
        : rawAdvances;
      teachers = teacherList;
      branches = allBranchesData;
      teacherList.forEach((tItem) => teacherMap.set(tItem.id, tItem.name));
    } else if (currentTab === "rates") {
      const teacherList = await prisma.teacher.findMany({
        where: targetBranchId
          ? { TeacherBranch: { some: { branchId: targetBranchId } } }
          : undefined,
        include: {
          TeacherBranch: {
            include: { Branch: { select: { id: true, name: true } } },
          },
          TeacherPayRate: {
            orderBy: { effectiveFrom: "desc" },
            take: 1,
          },
        },
        orderBy: { name: "asc" },
      });

      teachers = teacherList;
      branches = allBranchesData;
    }
  }

  // Section 6: Student & Cross-Branch Transfers (strictly date-range & branch filtered)
  let formattedTransfers: any[] = [];
  if (activeSection === "transfers") {
    const branchMap = new Map(allBranchesData.map((b) => [b.id, b.name]));

    const [rawTransfers, crossBranchVoucherIdRows] = await Promise.all([
      prisma.enrollmentTransfer.findMany({
        where: {
          transferredAt: { gte: periodStartUtc, lte: periodEndUtc },
          ...(targetBranchId
            ? {
                OR: [
                  { fromEnrollment: { class: { branchId: targetBranchId } } },
                  { toEnrollment: { class: { branchId: targetBranchId } } },
                ],
              }
            : {}),
        },
        include: {
          fromEnrollment: {
            include: {
              student: { select: { id: true, name: true, phone: true } },
              class: { include: { branch: { select: { id: true, name: true } } } },
            },
          },
          toEnrollment: {
            include: {
              student: { select: { id: true, name: true, phone: true } },
              class: { include: { branch: { select: { id: true, name: true } } } },
            },
          },
        },
        orderBy: { transferredAt: "desc" },
      }),
      targetBranchId
        ? prisma.$queryRaw<Array<{ id: number }>>`
            SELECT id
            FROM "Voucher"
            WHERE "isVoided" = false
              AND "isRefund" = false
              AND amount > 0
              AND "issuingBranchId" <> "targetBranchId"
              AND "issuedAt" >= ${periodStartUtc}
              AND "issuedAt" <= ${periodEndUtc}
              AND ("issuingBranchId" = ${targetBranchId} OR "targetBranchId" = ${targetBranchId})
            ORDER BY "issuedAt" DESC
          `
        : prisma.$queryRaw<Array<{ id: number }>>`
            SELECT id
            FROM "Voucher"
            WHERE "isVoided" = false
              AND "isRefund" = false
              AND amount > 0
              AND "issuingBranchId" <> "targetBranchId"
              AND "issuedAt" >= ${periodStartUtc}
              AND "issuedAt" <= ${periodEndUtc}
            ORDER BY "issuedAt" DESC
          `,
    ]);

    const crossBranchIds = crossBranchVoucherIdRows.map((r) => r.id);
    const crossBranchVouchers =
      crossBranchIds.length > 0
        ? await prisma.voucher.findMany({
            where: { id: { in: crossBranchIds } },
            include: {
              student: { select: { id: true, name: true, phone: true } },
              class: { include: { branch: { select: { id: true, name: true } } } },
              workshop: { include: { Branch: { select: { id: true, name: true } } } },
            },
            orderBy: { issuedAt: "desc" },
          })
        : [];

    const formattedEnrollmentTransfers = rawTransfers.map((tr) => ({
      id: `tr-${tr.id}`,
      studentId: tr.fromEnrollment?.student?.id || tr.toEnrollment?.student?.id || "",
      studentName: tr.fromEnrollment?.student?.name || tr.toEnrollment?.student?.name || "—",
      studentPhone: tr.fromEnrollment?.student?.phone || tr.toEnrollment?.student?.phone || null,
      fromClassId: tr.fromEnrollment?.class?.id || 0,
      fromClassName: tr.fromEnrollment?.class?.name || "—",
      fromBranchId: tr.fromEnrollment?.class?.branch?.id || 0,
      fromBranchName: tr.fromEnrollment?.class?.branch?.name || "—",
      toClassId: tr.toEnrollment?.class?.id || 0,
      toClassName: tr.toEnrollment?.class?.name || "—",
      toBranchId: tr.toEnrollment?.class?.branch?.id || 0,
      toBranchName: tr.toEnrollment?.class?.branch?.name || "—",
      isCrossBranch: (tr.fromEnrollment?.class?.branch?.id || 0) !== (tr.toEnrollment?.class?.branch?.id || 0),
      transferredSessions: tr.transferredSessions,
      amount: Number(tr.amount || 0),
      notes: tr.notes,
      transferredBy: tr.transferredBy,
      transferredAt: tr.transferredAt,
    }));

    const formattedCrossBranchVouchers = crossBranchVouchers.map((v) => {
      const fromBranchName = branchMap.get(v.issuingBranchId) || `Branche #${v.issuingBranchId}`;
      const toBranchName = branchMap.get(v.targetBranchId) || `Branche #${v.targetBranchId}`;
      const groupName = v.class?.name || v.workshop?.title || "—";
      const paymentTypeLabel = getPaymentTypeLabel(v.paymentType, locale);
      const noteLabel =
        isAr
          ? `وصل #${v.number} (${paymentTypeLabel}) - دفعة بين الفروع`
          : `Reçu #${v.number} (${paymentTypeLabel}) - Paiement inter-branches`;

      return {
        id: `v-${v.id}`,
        studentId: v.studentId,
        studentName: v.student?.name || "—",
        studentPhone: v.student?.phone || null,
        fromClassId: v.classId || 0,
        fromClassName: groupName,
        fromBranchId: v.issuingBranchId,
        fromBranchName,
        toClassId: v.classId || 0,
        toClassName: groupName,
        toBranchId: v.targetBranchId,
        toBranchName,
        isCrossBranch: true,
        transferredSessions: v.paymentType === "REVISION_SESSION" ? 1 : v.paymentType.startsWith("TUITION") ? 4 : 0,
        amount: Number(v.amount || 0),
        notes: noteLabel,
        transferredBy: v.issuedBy,
        transferredAt: v.issuedAt,
      };
    });

    formattedTransfers = [...formattedEnrollmentTransfers, ...formattedCrossBranchVouchers].sort((a, b) => {
      return new Date(b.transferredAt).getTime() - new Date(a.transferredAt).getTime();
    });
  }

  // Authoritative Top KPIs (strictly date-range & branch-based, per owner accounting rules)
  const netRevenueSum = Number(dashboardData?.summary?.netRevenue || 0);
  const grossRevenueSum = Number(dashboardData?.summary?.grossRevenue || 0);
  const refundsSum = Number(dashboardData?.summary?.refunds || 0);
  const missingSum = Number(dashboardData?.summary?.missing || 0);
  const surplusSum = Number(dashboardData?.summary?.surplus || 0);
  const hasRevenueAdjustments = refundsSum > 0 || missingSum > 0 || surplusSum > 0;

  // Operating school cashout (SCHOOL_MONTH_BENEFICE + INSCRIPTION_FEES; CAISSE_NOIRE tracked separately)
  const totalOperatingCashout = treasurySummary.outcomes.totalOperatingCashout;
  const totalCaisseNoireOutcomes = treasurySummary.outcomes.totalCaisseNoireOutcomes;
  const expensesBySource = treasurySummary.outcomes.bySource;
  const operatingProfitBeforeTransfers = netRevenueSum - totalOperatingCashout;
  const netTransferredToCaisseNoire = treasurySummary.netTransferredToCaisseNoire;
  const netProfitSum = operatingProfitBeforeTransfers - netTransferredToCaisseNoire;

  const cnEndingBalance = treasurySummary.caisseNoire.endingBalance;
  const cnOpeningBalance = treasurySummary.caisseNoire.openingBalance;
  const cnPeriodDeposited = treasurySummary.caisseNoire.totalDeposited;
  const cnPeriodWithdrawn = treasurySummary.caisseNoire.totalWithdrawn;
  const cnPeriodNet = treasurySummary.caisseNoire.periodNet;

  const buildSectionHref = (section: string, extra?: Record<string, string>) => {
    const qs = new URLSearchParams();
    qs.set("section", section);
    if (searchParams.branchId) qs.set("branchId", searchParams.branchId);
    if (searchParams.dateFrom) qs.set("dateFrom", searchParams.dateFrom);
    if (searchParams.dateTo) qs.set("dateTo", searchParams.dateTo);
    if (searchParams.periodMode) qs.set("periodMode", searchParams.periodMode);
    if (extra) {
      Object.entries(extra).forEach(([k, v]) => qs.set(k, v));
    }
    return `/list/finance?${qs.toString()}`;
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Top Header Card */}
      <Card className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 p-5 border-border/80 shadow-xs bg-surface">
        <div className="flex items-center gap-3">
          <BackButton />
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-page-title text-gray-900">
                {t("financeTitle")}
              </h1>
              <Badge variant="danger" size="sm" withDot>
                {t("ownerOnlyBadge")}
              </Badge>
            </div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full lg:w-auto">
          {/* Action buttons: Global Report & Transfer Money */}
          <GlobalFinanceTopActions
            branches={allBranchesData}
            initialBranchId={String(selectedBranchParam)}
            initialDateFrom={periodDateFromStr}
            initialDateTo={periodDateToStr}
            locale={locale}
          />

          {/* Primary Section Switcher */}
          <div className="flex items-center bg-surface-muted border border-border p-1 rounded-xl shadow-xs text-xs font-semibold overflow-x-auto scrollbar-none w-full sm:w-auto">
            <Link
              href={buildSectionHref("revenue")}
              className={`flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-lg transition-all shrink-0 cursor-pointer ${
                activeSection === "revenue"
                  ? "bg-primary text-white shadow-xs"
                  : "text-muted hover:text-gray-900 hover:bg-surface"
              }`}
            >
              <TrendingUp className="w-4 h-4 shrink-0" />
              <span>{t("revenueTab")}</span>
            </Link>
            <Link
              href={buildSectionHref("expenses")}
              className={`flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-lg transition-all shrink-0 cursor-pointer ${
                activeSection === "expenses"
                  ? "bg-primary text-white shadow-xs"
                  : "text-muted hover:text-gray-900 hover:bg-surface"
              }`}
            >
              <Receipt className="w-4 h-4 shrink-0" />
              <span>{t("expensesTab")}</span>
            </Link>
            <Link
              href={buildSectionHref("payroll", { tab: "runs" })}
              className={`flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-lg transition-all shrink-0 cursor-pointer ${
                activeSection === "payroll"
                  ? "bg-primary text-white shadow-xs"
                  : "text-muted hover:text-gray-900 hover:bg-surface"
              }`}
            >
              <GraduationCap className="w-4 h-4 shrink-0" />
              <span>{t("payrollTab")}</span>
            </Link>
            <Link
              href={buildSectionHref("staff")}
              className={`flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-lg transition-all shrink-0 cursor-pointer ${
                activeSection === "staff"
                  ? "bg-primary text-white shadow-xs"
                  : "text-muted hover:text-gray-900 hover:bg-surface"
              }`}
            >
              <Users className="w-4 h-4 shrink-0" />
              <span>{t("staffPayrollTab")}</span>
            </Link>
            <Link
              href={buildSectionHref("caisseNoire")}
              className={`flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-lg transition-all shrink-0 cursor-pointer ${
                activeSection === "caisseNoire"
                  ? "bg-primary text-white shadow-xs"
                  : "text-muted hover:text-gray-900 hover:bg-surface"
              }`}
            >
              <Wallet className="w-4 h-4 shrink-0" />
              <span>{t("caisseNoireTab")}</span>
            </Link>
            <Link
              href={buildSectionHref("transfers")}
              className={`flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-lg transition-all shrink-0 cursor-pointer ${
                activeSection === "transfers"
                  ? "bg-primary text-white shadow-xs"
                  : "text-muted hover:text-gray-900 hover:bg-surface"
              }`}
            >
              <ArrowRightLeft className="w-4 h-4 shrink-0" />
              <span>{t("transfersTab")}</span>
            </Link>
          </div>
        </div>
      </Card>

      {/* Unified Page-Level Date Range & Branch Filter Bar (applies to ALL 6 sections & KPIs) */}
      <RevenueFilterBar
        branches={allBranchesData}
        selectedBranchId={selectedBranchParam}
        periodMode={dashboardData.periodMode}
        dateFrom={periodDateFromStr}
        dateTo={periodDateToStr}
        showExportButton={activeSection === "revenue"}
      />

      {/* Top 4 KPI Cards (Strictly Date-Range & Branch Synchronized) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {/* Card 1: Revenu Net */}
        <Card className="p-3.5 sm:p-5 border-border/80 shadow-xs bg-surface flex flex-col justify-between min-w-0 overflow-hidden">
          <div className="flex items-start sm:items-center justify-between gap-1.5 sm:gap-2">
            <div className="flex flex-col min-w-0">
              <span className="text-[11px] sm:text-xs font-semibold text-muted uppercase tracking-wide sm:tracking-wider leading-snug">
                {t("netRevenueCardTitle")}
              </span>
              <span className="hidden sm:block text-[10px] font-mono text-muted">{periodRangeLabel}</span>
            </div>
            <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg sm:rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center shrink-0">
              <TrendingUp className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
          </div>
          <div className="mt-3 sm:mt-4 min-w-0">
            <div
              dir="ltr"
              className="inline-flex flex-wrap items-baseline gap-x-1 sm:gap-x-1.5 leading-tight max-w-full font-bold font-mono text-gray-900 tabular-nums"
            >
              <span className="text-base sm:text-xl xl:text-2xl whitespace-nowrap">
                {Math.round(netRevenueSum).toLocaleString(numLocale)}
              </span>
              <span className="text-[10px] sm:text-xs font-normal text-muted whitespace-nowrap">{t("currency")}</span>
            </div>
            {hasRevenueAdjustments && (
              <div className="hidden sm:flex flex-wrap gap-1.5 mt-2 text-[10px] font-mono">
                <span className="px-1.5 py-0.5 rounded border bg-slate-50 text-slate-700 border-slate-200">
                  {isAr ? "خام:" : "Brut:"} {Math.round(grossRevenueSum).toLocaleString(numLocale)}
                </span>
                {refundsSum > 0 && (
                  <span className="px-1.5 py-0.5 rounded border bg-rose-50 text-rose-700 border-rose-200">
                    {isAr ? "استرجاع:" : "Remb:"} -{Math.round(refundsSum).toLocaleString(numLocale)}
                  </span>
                )}
                {missingSum > 0 && (
                  <span className="px-1.5 py-0.5 rounded border bg-rose-50 text-rose-700 border-rose-200">
                    {isAr ? "عجز:" : "Manque:"} -{Math.round(missingSum).toLocaleString(numLocale)}
                  </span>
                )}
                {surplusSum > 0 && (
                  <span className="px-1.5 py-0.5 rounded border bg-emerald-50 text-emerald-700 border-emerald-200">
                    {isAr ? "فائض:" : "Surplus:"} +{Math.round(surplusSum).toLocaleString(numLocale)}
                  </span>
                )}
              </div>
            )}
          </div>
        </Card>

        {/* Card 2: Dépenses Totales (École — Operating Cashouts) */}
        <Card className="p-3.5 sm:p-5 border-border/80 shadow-xs bg-surface flex flex-col justify-between min-w-0 overflow-hidden">
          <div className="flex items-start sm:items-center justify-between gap-1.5 sm:gap-2">
            <div className="flex flex-col min-w-0">
              <span className="text-[11px] sm:text-xs font-semibold text-muted uppercase tracking-wide sm:tracking-wider leading-snug">
                {t("totalExpensesLabel")}
              </span>
              <span className="hidden sm:block text-[10px] font-mono text-muted">{periodRangeLabel}</span>
            </div>
            <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg sm:rounded-xl bg-danger-light/50 text-danger flex items-center justify-center shrink-0">
              <TrendingDown className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
          </div>
          <div className="mt-3 sm:mt-4 min-w-0">
            <div
              dir="ltr"
              className="inline-flex flex-wrap items-baseline gap-x-1 sm:gap-x-1.5 leading-tight max-w-full font-bold font-mono text-danger tabular-nums"
            >
              <span className="text-base sm:text-xl xl:text-2xl whitespace-nowrap">
                - {Math.round(totalOperatingCashout).toLocaleString(numLocale)}
              </span>
              <span className="text-[10px] sm:text-xs font-normal text-danger-soft whitespace-nowrap">{t("currency")}</span>
            </div>
            {(totalOperatingCashout > 0 || totalCaisseNoireOutcomes > 0) && (
              <div className="hidden sm:flex flex-wrap gap-1.5 mt-2">
                {(["SCHOOL_MONTH_BENEFICE", "INSCRIPTION_FEES"] as const)
                  .filter((k) => expensesBySource[k] > 0)
                  .map((k) => {
                    const meta = getOutcomeFundingSourceMeta(k, locale);
                    return (
                      <span
                        key={k}
                        className={`text-[10px] font-medium px-1.5 py-0.5 rounded border ${meta.pillClass}`}
                      >
                        {meta.shortLabel}: {Math.round(expensesBySource[k]).toLocaleString(numLocale)}
                      </span>
                    );
                  })}
                {totalCaisseNoireOutcomes > 0 && (
                  <span
                    className="text-[10px] font-medium px-1.5 py-0.5 rounded border bg-amber-50 text-amber-800 border-amber-200"
                    title={
                      isAr
                        ? "مخصومة من الصندوق الأسود ولا تخصم من أرباح المدرسة"
                        : "Déduite de la Caisse Noire uniquement (hors bénéfice école)"
                    }
                  >
                    {isAr ? "الصندوق الأسود (منفصل):" : "Caisse Noire (séparé) :"}{" "}
                    {Math.round(totalCaisseNoireOutcomes).toLocaleString(numLocale)}
                  </span>
                )}
              </div>
            )}
          </div>
        </Card>

        {/* Card 3: Bénéfice Net / Reste en Caisse École (after transfers to Caisse Noire) */}
        <Card className="p-3.5 sm:p-5 border-border/80 shadow-xs bg-surface flex flex-col justify-between min-w-0 overflow-hidden">
          <div className="flex items-start sm:items-center justify-between gap-1.5 sm:gap-2">
            <div className="flex flex-col min-w-0">
              <span className="text-[11px] sm:text-xs font-semibold text-muted uppercase tracking-wide sm:tracking-wider leading-snug">
                {t("netProfit")}
              </span>
              <span className="hidden sm:block text-[10px] font-mono text-muted">{periodRangeLabel}</span>
            </div>
            <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg sm:rounded-xl bg-success-light/50 text-success flex items-center justify-center shrink-0">
              <Coins className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
          </div>
          <div className="mt-3 sm:mt-4 min-w-0">
            <div
              dir="ltr"
              className={`inline-flex flex-wrap items-baseline gap-x-1 sm:gap-x-1.5 leading-tight max-w-full font-bold font-mono tabular-nums ${netProfitSum >= 0 ? "text-success-text" : "text-danger"}`}
            >
              <span className="text-base sm:text-xl xl:text-2xl whitespace-nowrap">
                {Math.round(netProfitSum).toLocaleString(numLocale)}
              </span>
              <span className="text-[10px] sm:text-xs font-normal text-muted whitespace-nowrap">{t("currency")}</span>
            </div>
            {(treasurySummary.transferredToCaisseNoire > 0 || treasurySummary.transferredFromCaisseNoire > 0) && (
              <>
                <p className="hidden sm:block text-form-helper text-muted mt-1">
                  {isAr
                    ? "المتبقي في خزينة المدرسة بعد التحويلات"
                    : "Reste en caisse école (après transferts CN)"}
                </p>
                <div className="hidden sm:flex flex-wrap gap-1.5 mt-2 text-[10px] font-mono">
                  <span className="px-1.5 py-0.5 rounded border bg-slate-50 text-slate-700 border-slate-200">
                    {isAr ? "قبل التحويل:" : "Avant transfert:"}{" "}
                    {Math.round(operatingProfitBeforeTransfers).toLocaleString(numLocale)}
                  </span>
                  {treasurySummary.transferredToCaisseNoire > 0 && (
                    <span className="px-1.5 py-0.5 rounded border bg-amber-50 text-amber-800 border-amber-200">
                      {isAr ? "→ الصندوق الأسود:" : "→ Caisse Noire:"} -
                      {Math.round(treasurySummary.transferredToCaisseNoire).toLocaleString(numLocale)}
                    </span>
                  )}
                  {treasurySummary.transferredFromCaisseNoire > 0 && (
                    <span className="px-1.5 py-0.5 rounded border bg-emerald-50 text-emerald-700 border-emerald-200">
                      {isAr ? "← الصندوق الأسود:" : "← Caisse Noire:"} +
                      {Math.round(treasurySummary.transferredFromCaisseNoire).toLocaleString(numLocale)}
                    </span>
                  )}
                </div>
              </>
            )}
          </div>
        </Card>

        {/* Card 4: Caisse Noire (Cumulative Running Balance as of dateTo + Period Movement Pills) */}
        <Card className="p-3.5 sm:p-5 border-border/80 shadow-xs bg-surface flex flex-col justify-between min-w-0 overflow-hidden">
          <div className="flex items-start sm:items-center justify-between gap-1.5 sm:gap-2">
            <div className="flex flex-col min-w-0">
              <span className="text-[11px] sm:text-xs font-semibold text-muted uppercase tracking-wide sm:tracking-wider leading-snug">
                {t("caisseNoireBalance")}
              </span>
              <span className="hidden sm:block text-[10px] font-mono text-muted">
                {isAr ? `إلى غاية ${periodDateToStr}` : `Au ${periodDateToStr}`}
              </span>
            </div>
            <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg sm:rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center shrink-0">
              <Wallet className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
          </div>
          <div className="mt-3 sm:mt-4 min-w-0">
            <div
              dir="ltr"
              className={`inline-flex flex-wrap items-baseline gap-x-1 sm:gap-x-1.5 leading-tight max-w-full font-bold font-mono tabular-nums ${
                cnEndingBalance < 0 ? "text-danger" : "text-gray-900"
              }`}
            >
              <span className="text-base sm:text-xl xl:text-2xl whitespace-nowrap">
                {Math.round(cnEndingBalance).toLocaleString(numLocale)}
              </span>
              <span className="text-[10px] sm:text-xs font-normal text-muted whitespace-nowrap">{t("currency")}</span>
            </div>
            <p className="hidden sm:block text-form-helper text-muted mt-1">
              {isAr
                ? `الرصيد التراكمي الفعلي (صافي الفترة: ${cnPeriodNet >= 0 ? "+" : ""}${Math.round(cnPeriodNet).toLocaleString(numLocale)})`
                : `Solde cumulé réel (période : ${cnPeriodNet >= 0 ? "+" : ""}${Math.round(cnPeriodNet).toLocaleString(numLocale)})`}
            </p>
            {(cnOpeningBalance !== 0 || cnPeriodDeposited > 0 || cnPeriodWithdrawn > 0) && (
              <div className="hidden sm:flex flex-wrap gap-1.5 mt-2 text-[10px] font-mono">
                {cnOpeningBalance !== 0 && (
                  <span className="px-1.5 py-0.5 rounded border bg-slate-50 text-slate-700 border-slate-200">
                    {isAr ? "مرحل:" : "Report:"} {Math.round(cnOpeningBalance).toLocaleString(numLocale)}
                  </span>
                )}
                {cnPeriodDeposited > 0 && (
                  <span className="px-1.5 py-0.5 rounded border bg-emerald-50 text-emerald-700 border-emerald-200">
                    +{Math.round(cnPeriodDeposited).toLocaleString(numLocale)}
                  </span>
                )}
                {cnPeriodWithdrawn > 0 && (
                  <span className="px-1.5 py-0.5 rounded border bg-rose-50 text-rose-700 border-rose-200">
                    -{Math.round(cnPeriodWithdrawn).toLocaleString(numLocale)}
                  </span>
                )}
              </div>
            )}
          </div>
        </Card>
      </div>

      {/* Dedicated Treasury & Section Balances Panel (reflects all transfers & funding-source deductions) */}
      <TreasurySectionBalancesPanel
        sections={treasurySummary.sectionList}
        branches={allBranchesData}
        selectedBranchId={selectedBranchParam}
        dateFrom={periodDateFromStr}
        dateTo={periodDateToStr}
        totalTransferredBetweenSections={treasurySummary.totalTransferredBetweenSections}
        locale={locale}
      />

      {/* SECTION 1: REVENUE DASHBOARD (Raw collected sales, filter bar mounted above) */}
      {activeSection === "revenue" && dashboardData && (
        <DailyRevenueDashboard data={dashboardData} hideFilterBar />
      )}

      {/* SECTION 2: CONSOLIDATED PAYROLL (Strictly date-range & branch filtered) */}
      {activeSection === "payroll" && (
        <div className="space-y-6">
          {/* Payroll Sub-tab Navigation: Runs, Deductions, Rates */}
          <div className="flex flex-wrap items-center bg-surface p-1 rounded-xl gap-1 text-xs font-semibold border border-border shadow-xs w-fit">
            <Link
              href={buildSectionHref("payroll", { tab: "runs" })}
              className={`px-4 py-2 rounded-lg transition-all ${
                currentTab === "runs"
                  ? "bg-primary text-white shadow-xs"
                  : "text-muted hover:text-gray-900 hover:bg-surface-muted"
              }`}
            >
              {t("runsAndPayslipsTab")}
            </Link>
            <Link
              href={buildSectionHref("payroll", { tab: "deductions" })}
              className={`px-4 py-2 rounded-lg transition-all ${
                currentTab === "deductions"
                  ? "bg-primary text-white shadow-xs"
                  : "text-muted hover:text-gray-900 hover:bg-surface-muted"
              }`}
            >
              {t("advancesAndDeductions")}
            </Link>
            <Link
              href={buildSectionHref("payroll", { tab: "rates" })}
              className={`px-4 py-2 rounded-lg transition-all ${
                currentTab === "rates"
                  ? "bg-primary text-white shadow-xs"
                  : "text-muted hover:text-gray-900 hover:bg-surface-muted"
              }`}
            >
              {t("teacherPayRates")}
            </Link>
          </div>

          {/* Client Interactive Tab Views */}
          <PayrollClientTabs
            currentTab={currentTab}
            activeDateFrom={periodDateFromStr}
            activeDateTo={periodDateToStr}
            selectedBranchId={selectedBranchParam}
            overviewData={overviewData}
            financialReport={
              financialReport
                ? {
                    ...financialReport,
                    periodStart:
                      financialReport.periodStart instanceof Date
                        ? financialReport.periodStart.toISOString()
                        : String(financialReport.periodStart),
                    periodEnd:
                      financialReport.periodEnd instanceof Date
                        ? financialReport.periodEnd.toISOString()
                        : String(financialReport.periodEnd),
                  }
                : null
            }
            payrollRuns={payrollRuns.map((r) => {
              const teacherSlips = r.Payslip.filter((p: any) => (p.personType || "TEACHER") === "TEACHER");
              const schoolSlips = r.Payslip.filter((p: any) => p.personType === "SCHOOL_SHARE");
              const realNetSlip = r.Payslip.find((p: any) => p.personType === "REAL_NET");
              return {
                id: r.id,
                periodStart: r.periodStart.toISOString(),
                periodEnd: r.periodEnd.toISOString(),
                status: r.status,
                totalGross: teacherSlips.reduce((s: number, p: any) => s + Number(p.grossAmount), 0),
                totalAdvances: teacherSlips.reduce((s: number, p: any) => s + Number(p.advances), 0),
                totalPhotocopy: teacherSlips.reduce((s: number, p: any) => s + Number(p.photocopyDeductions), 0),
                totalNet: teacherSlips.reduce((s: number, p: any) => s + Number(p.netAmount), 0),
                payslipsCount: teacherSlips.length,
                schoolShareNet: schoolSlips.length > 0 ? schoolSlips.reduce((s: number, p: any) => s + Number(p.netAmount), 0) : null,
                realNet: realNetSlip ? Number(realNetSlip.netAmount) : null,
              };
            })}
            payslips={payslips.map((p) => ({
              id: p.id,
              payrollRunId: p.payrollRunId,
              personId: p.personId,
              teacherName: teacherMap.get(p.personId) || p.personId,
              periodStart: p.PayrollRun.periodStart.toISOString(),
              periodEnd: p.PayrollRun.periodEnd.toISOString(),
              paidAt: p.paidAt ? p.paidAt.toISOString() : null,
              status: p.PayrollRun.status,
              sessionsCount: p.sessionsCount || 0,
              grossAmount: Number(p.grossAmount),
              bonus: Number((p as any).bonus || 0),
              advances: Number(p.advances),
              advanceDetails: allSalaryAdvances
                .filter(
                  (a) =>
                    a.personId === p.personId &&
                    a.date >= p.PayrollRun.periodStart &&
                    a.date <= p.PayrollRun.periodEnd
                )
                .map((a) => ({
                  id: a.id,
                  amount: Number(a.amount),
                  date: a.date.toISOString(),
                  remarque: a.remarque || null,
                })),
              photocopyDeductions: Number(p.photocopyDeductions),
              netAmount: Number(p.netAmount),
              fundingSource: normalizeOutcomeFundingSource((p as any).fundingSource),
              branchLines: p.PayslipBranchLine.map((bl: any) => ({
                branchId: bl.branchId,
                branchName: bl.Branch.name,
                sessionsCount: bl.sessionsCount,
                amount: Number(bl.amount),
              })),
            }))}
            photocopyCharges={photocopyCharges.map((c) => ({
              id: c.id,
              teacherId: c.teacherId,
              teacherName: c.Teacher.name,
              branchId: c.branchId,
              branchName: c.Branch.name,
              pages: c.pages,
              costAmount: Number(c.costAmount),
              date: c.date.toISOString(),
              recordedBy: c.recordedBy,
            }))}
            salaryAdvances={salaryAdvances.map((a) => ({
              id: a.id,
              personId: a.personId,
              teacherName: teacherMap.get(a.personId) || a.personId,
              amount: Number(a.amount),
              date: a.date.toISOString(),
              fundingSource: normalizeOutcomeFundingSource((a as any).fundingSource),
              remarque: a.remarque || null,
            }))}
            teachers={teachers.map((tItem: any) => ({
              id: tItem.id,
              name: tItem.name,
              photocopyRatePerPage: tItem.photocopyRatePerPage != null ? Number(tItem.photocopyRatePerPage) : 3.5,
              currentRate: tItem.TeacherPayRate && tItem.TeacherPayRate[0]
                ? {
                    ratePerSession: tItem.TeacherPayRate[0].ratePerSession
                      ? Number(tItem.TeacherPayRate[0].ratePerSession)
                      : null,
                    fixedMonthly: tItem.TeacherPayRate[0].fixedMonthly
                      ? Number(tItem.TeacherPayRate[0].fixedMonthly)
                      : null,
                    effectiveFrom: tItem.TeacherPayRate[0].effectiveFrom.toISOString(),
                  }
                : null,
              branchOverrides: (tItem.TeacherBranch || []).map((tb: any) => ({
                branchId: tb.branchId,
                branchName: tb.Branch.name,
                payRate: tb.payRate ? Number(tb.payRate) : null,
              })),
            }))}
            branches={branches.length > 0 ? branches : allBranchesData}
          />
        </div>
      )}

      {/* SECTION 3: DAILY EXPENSES (Strictly date-range & branch filtered) */}
      {activeSection === "expenses" && (
        <DailyExpensesSection
          expenses={formattedExpenses}
          branches={allBranchesData}
          selectedBranchId={selectedBranchParam}
          dateFrom={periodDateFromStr}
          dateTo={periodDateToStr}
          locale={locale}
        />
      )}

      {/* SECTION 4: CAISSE NOIRE (Cumulative balance as of dateTo + period movements) */}
      {activeSection === "caisseNoire" && caisseNoireData && (
        <CaisseNoireSection
          balance={caisseNoireData.balance}
          openingBalance={caisseNoireData.openingBalance}
          periodNet={caisseNoireData.periodNet}
          totalDeposited={caisseNoireData.totalDeposited}
          totalWithdrawn={caisseNoireData.totalWithdrawn}
          transactions={caisseNoireData.recentTransactions}
          dateFrom={periodDateFromStr}
          dateTo={periodDateToStr}
          locale={locale}
        />
      )}

      {/* SECTION 5: STAFF PAYROLL (Strictly date-range & branch filtered) */}
      {activeSection === "staff" && (
        <StaffPayrollSection
          staffMembers={formattedStaff}
          payrollLogs={formattedStaffPayrolls}
          staffAdvances={formattedStaffAdvances}
          branches={allBranchesData}
          selectedBranchId={selectedBranchParam}
          dateFrom={periodDateFromStr}
          dateTo={periodDateToStr}
          locale={locale}
        />
      )}

      {/* SECTION 6: TRANSFERRED MONEY (Strictly date-range & branch filtered) */}
      {activeSection === "transfers" && (
        <TransferredMoneySection
          transfers={formattedTransfers}
          sectionTransfers={formattedSectionTransfers}
          branches={allBranchesData}
          selectedBranchId={selectedBranchParam}
          dateFrom={periodDateFromStr}
          dateTo={periodDateToStr}
          initialSubTab={searchParams.subTab === "SECTIONS" ? "SECTIONS" : "STUDENTS"}
          locale={locale}
        />
      )}
    </div>
  );
}
