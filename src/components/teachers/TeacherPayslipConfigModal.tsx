"use client";

import React, { useState, useEffect, useMemo } from "react";
import {
  X,
  Printer,
  BookOpen,
  GraduationCap,
  Calendar,
  AlertCircle,
  Layers,
  Presentation,
  Receipt,
  Eye,
  Banknote,
  Copy,
  Calculator,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import {
  getTeacherSelectivePayslipDataAction,
  TeacherSelectivePayslipData,
} from "@/lib/financeActions";
import type {
  PayslipPrintData,
  PayslipSalaryGrowthPoint,
} from "@/components/printable/PayslipTicket";
import { useLocale } from "next-intl";
import { buildPrintableReportHtml } from "@/lib/printReportHtml";
import { formatUtcPeriodDate } from "@/lib/algiersDate";

export interface TeacherPayslipConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  teacherId: string;
  teacherName: string;
  teacherPhone?: string | null;
  startDate: string;
  endDate: string;
  payslipId?: number;
  initialBonus?: number;
  initialStatus?: string;
  initialScope?: "all" | "normal" | "formation";
  locale?: string;
}

const round2 = (num: number) => Math.round((Number(num || 0) + Number.EPSILON) * 100) / 100;

function printViaIframe(html: string) {
  let iframe = document.getElementById("teacher-payslip-print-iframe") as HTMLIFrameElement | null;
  if (!iframe) {
    iframe = document.createElement("iframe");
    iframe.id = "teacher-payslip-print-iframe";
    iframe.style.position = "fixed";
    iframe.style.right = "100%";
    iframe.style.bottom = "100%";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    document.body.appendChild(iframe);
  }

  const iframeDoc = iframe.contentDocument || iframe.contentWindow?.document;
  if (!iframeDoc || !iframe.contentWindow) return;

  iframeDoc.open();
  iframeDoc.write(html);
  iframeDoc.close();

  iframe.contentWindow.focus();
  setTimeout(() => {
    try {
      iframe?.contentWindow?.print();
    } catch (e) {
      console.error("Iframe print error:", e);
    }
  }, 400);
}

export default function TeacherPayslipConfigModal({
  isOpen,
  onClose,
  teacherId,
  teacherName,
  teacherPhone,
  startDate,
  endDate,
  payslipId,
  initialBonus = 0,
  initialStatus,
  initialScope = "all",
  locale: propLocale,
}: TeacherPayslipConfigModalProps) {
  const currentLocale = useLocale();
  const locale = propLocale || currentLocale || "fr";
  const isAr = locale === "ar";

  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reportData, setReportData] = useState<TeacherSelectivePayslipData | null>(null);

  // Financial calculation & content checkboxes
  const [includeRegularLessons, setIncludeRegularLessons] = useState(true);
  const [includeFormationCourses, setIncludeFormationCourses] = useState(true);
  const [includeDawaratCourses, setIncludeDawaratCourses] = useState(true);
  const [includeBooks, setIncludeBooks] = useState(true);
  const [includeAdvances, setIncludeAdvances] = useState(true);
  const [includePhotocopy, setIncludePhotocopy] = useState(true);
  const [includeBonus, setIncludeBonus] = useState(true);

  // Visual display sections on the printed payslip
  const [showSalaryGrowth, setShowSalaryGrowth] = useState(true);
  const [showGroupBreakdown, setShowGroupBreakdown] = useState(true);
  const [showBranchBreakdown, setShowBranchBreakdown] = useState(true);
  const [showSessionDetails, setShowSessionDetails] = useState(true);
  const [showFreeSessions, setShowFreeSessions] = useState(true);
  const [showTeacherAbsences, setShowTeacherAbsences] = useState(true);

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  // Fetch selective payslip data on open
  useEffect(() => {
    if (!isOpen) return;
    let isCancelled = false;
    setIsLoading(true);
    setErrorMessage(null);

    getTeacherSelectivePayslipDataAction({
      teacherId,
      startDate,
      endDate,
      payslipId,
      initialBonus,
      status: initialStatus,
    })
      .then((res) => {
        if (isCancelled) return;
        setIsLoading(false);
        if (res.success && res.data) {
          const d = res.data;
          setReportData(d);

          const hasRegular =
            d.regularLessons.grossAmount > 0 ||
            d.regularLessons.sessionsCount > 0 ||
            d.regularLessons.groupLines.length > 0 ||
            d.regularLessons.branchLines.length > 0;
          const hasFormation =
            d.formationCourses.grossAmount > 0 ||
            d.formationCourses.sessionsCount > 0 ||
            d.formationCourses.groupLines.length > 0 ||
            d.formationCourses.branchLines.length > 0;
          const hasDawarat =
            d.dawaratCourses.grossAmount > 0 ||
            d.dawaratCourses.sessionsCount > 0 ||
            d.dawaratCourses.groupLines.length > 0 ||
            d.dawaratCourses.branchLines.length > 0;
          const hasBooks = d.booksFinance.totalRevenue > 0 || d.booksFinance.vouchersCount > 0;
          const hasAdvances = d.salaryAdvances.total > 0 || d.salaryAdvances.details.length > 0;
          const hasPhotocopy = d.photocopyDeductions.total > 0 || d.photocopyDeductions.details.length > 0;

          setIncludeRegularLessons(
            initialScope === "formation" ? false : hasRegular || (!hasFormation && !hasDawarat && !hasBooks)
          );
          setIncludeFormationCourses(initialScope === "normal" ? false : hasFormation);
          setIncludeDawaratCourses(initialScope === "normal" ? false : hasDawarat);
          setIncludeBooks(initialScope === "formation" ? false : hasBooks);
          setIncludeAdvances(hasAdvances);
          setIncludePhotocopy(hasPhotocopy);
          setIncludeBonus(d.bonus !== 0);
        } else {
          setErrorMessage(
            res.message ||
              (isAr
                ? "تعذر تحميل بيانات قسيمة الراتب."
                : "Erreur lors du chargement des données du bulletin de paie.")
          );
        }
      })
      .catch((err) => {
        if (isCancelled) return;
        setIsLoading(false);
        setErrorMessage(
          err?.message ||
            (isAr
              ? "حدث خطأ غير متوقع أثناء تحميل البيانات."
              : "Erreur inattendue lors du chargement des données.")
        );
      });

    return () => {
      isCancelled = true;
    };
  }, [isOpen, teacherId, startDate, endDate, payslipId, initialBonus, initialStatus, initialScope, isAr]);

  const formatDZD = (num: number) =>
    isAr
      ? `${Number(num || 0).toLocaleString("ar-DZ")} دج`
      : `${Number(num || 0).toLocaleString("fr-DZ")} DZD`;

  const formatPeriodLabel = (iso: string) =>
    formatUtcPeriodDate(iso, isAr ? "ar-DZ" : "fr-FR", {
      day: "numeric",
      month: "short",
      year: "numeric",
    }) || iso;

  const availability = useMemo(() => {
    if (!reportData) {
      return {
        hasRegular: false,
        hasFormation: false,
        hasDawarat: false,
        hasBooks: false,
        hasAdvances: false,
        hasPhotocopy: false,
        hasBonus: false,
        hasAbsences: false,
      };
    }
    return {
      hasRegular:
        reportData.regularLessons.grossAmount > 0 ||
        reportData.regularLessons.sessionsCount > 0 ||
        reportData.regularLessons.groupLines.length > 0 ||
        reportData.regularLessons.branchLines.length > 0,
      hasFormation:
        reportData.formationCourses.grossAmount > 0 ||
        reportData.formationCourses.sessionsCount > 0 ||
        reportData.formationCourses.groupLines.length > 0 ||
        reportData.formationCourses.branchLines.length > 0,
      hasDawarat:
        reportData.dawaratCourses.grossAmount > 0 ||
        reportData.dawaratCourses.sessionsCount > 0 ||
        reportData.dawaratCourses.groupLines.length > 0 ||
        reportData.dawaratCourses.branchLines.length > 0,
      hasBooks: reportData.booksFinance.totalRevenue > 0 || reportData.booksFinance.vouchersCount > 0,
      hasAdvances: reportData.salaryAdvances.total > 0 || reportData.salaryAdvances.details.length > 0,
      hasPhotocopy:
        reportData.photocopyDeductions.total > 0 || reportData.photocopyDeductions.details.length > 0,
      hasBonus: reportData.bonus !== 0,
      hasAbsences:
        reportData.regularLessons.teacherAbsencesCount > 0 ||
        reportData.formationCourses.teacherAbsencesCount > 0 ||
        reportData.dawaratCourses.teacherAbsencesCount > 0,
    };
  }, [reportData]);

  // Live financial calculation matching the exact PayslipTicket output
  const calculations = useMemo(() => {
    if (!reportData) {
      return {
        regularAmount: 0,
        formationAmount: 0,
        dawaratAmount: 0,
        booksAmount: 0,
        appliedBonus: 0,
        totalGross: 0,
        advancesDeducted: 0,
        photocopyDeducted: 0,
        totalDeductions: 0,
        netPayout: 0,
        sessionsCount: 0,
        paidSessionsCount: 0,
        freeSessionsCount: 0,
        teacherAbsencesCount: 0,
      };
    }

    const regularAmount = includeRegularLessons ? reportData.regularLessons.grossAmount : 0;
    const formationAmount = includeFormationCourses ? reportData.formationCourses.grossAmount : 0;
    const dawaratAmount = includeDawaratCourses ? reportData.dawaratCourses.grossAmount : 0;
    const booksAmount = includeBooks ? reportData.booksFinance.totalRevenue : 0;
    const appliedBonus = includeBonus ? reportData.bonus : 0;

    const hasCourses = includeRegularLessons || includeFormationCourses || includeDawaratCourses;
    const coursesWithBonus = hasCourses
      ? Math.max(0, round2(regularAmount + formationAmount + dawaratAmount + appliedBonus))
      : 0;
    const totalGross = hasCourses
      ? round2(coursesWithBonus + booksAmount)
      : Math.max(0, round2(booksAmount + appliedBonus));

    const advancesDeducted = includeAdvances ? reportData.salaryAdvances.total : 0;
    const photocopyDeducted = includePhotocopy ? reportData.photocopyDeductions.total : 0;
    const totalDeductions = round2(advancesDeducted + photocopyDeducted);

    const netPayout = Math.max(0, round2(totalGross - totalDeductions));

    const sessionsCount =
      (includeRegularLessons ? reportData.regularLessons.sessionsCount : 0) +
      (includeFormationCourses ? reportData.formationCourses.sessionsCount : 0) +
      (includeDawaratCourses ? reportData.dawaratCourses.sessionsCount : 0);
    const paidSessionsCount =
      (includeRegularLessons ? reportData.regularLessons.paidSessionsCount : 0) +
      (includeFormationCourses ? reportData.formationCourses.paidSessionsCount : 0) +
      (includeDawaratCourses ? reportData.dawaratCourses.paidSessionsCount : 0);
    const freeSessionsCount =
      (includeRegularLessons ? reportData.regularLessons.freeSessionsCount : 0) +
      (includeFormationCourses ? reportData.formationCourses.freeSessionsCount : 0) +
      (includeDawaratCourses ? reportData.dawaratCourses.freeSessionsCount : 0);
    const teacherAbsencesCount =
      (includeRegularLessons ? reportData.regularLessons.teacherAbsencesCount : 0) +
      (includeFormationCourses ? reportData.formationCourses.teacherAbsencesCount : 0) +
      (includeDawaratCourses ? reportData.dawaratCourses.teacherAbsencesCount : 0);

    return {
      regularAmount,
      formationAmount,
      dawaratAmount,
      booksAmount,
      appliedBonus,
      totalGross,
      advancesDeducted,
      photocopyDeducted,
      totalDeductions,
      netPayout,
      sessionsCount,
      paidSessionsCount,
      freeSessionsCount,
      teacherAbsencesCount,
    };
  }, [
    reportData,
    includeRegularLessons,
    includeFormationCourses,
    includeDawaratCourses,
    includeBooks,
    includeAdvances,
    includePhotocopy,
    includeBonus,
  ]);

  const selectionSummaryLabel = useMemo(() => {
    const parts: string[] = [];
    if (includeRegularLessons) parts.push(isAr ? "الدروس" : "Cours");
    if (includeFormationCourses) parts.push(isAr ? "التكوينات" : "Formations");
    if (includeDawaratCourses) parts.push(isAr ? "الدورات" : "Dawarat");
    if (includeBooks) parts.push(isAr ? "الكتب" : "Livres");
    if (parts.length === 0) return isAr ? "لم يتم تحديد أي بند" : "Aucune rubrique";
    if (availability.hasBooks && !includeBooks) {
      return `${parts.join(" + ")} (${isAr ? "بدون الكتب" : "sans livres"})`;
    }
    return parts.join(" + ");
  }, [
    includeRegularLessons,
    includeFormationCourses,
    includeDawaratCourses,
    includeBooks,
    availability.hasBooks,
    isAr,
  ]);

  const applyPresetAll = () => {
    setIncludeRegularLessons(
      availability.hasRegular ||
        (!availability.hasFormation && !availability.hasDawarat && !availability.hasBooks)
    );
    setIncludeFormationCourses(availability.hasFormation);
    setIncludeDawaratCourses(availability.hasDawarat);
    setIncludeBooks(availability.hasBooks);
    setIncludeAdvances(availability.hasAdvances);
    setIncludePhotocopy(availability.hasPhotocopy);
    setIncludeBonus(availability.hasBonus);
  };

  const applyPresetWithoutBooks = () => {
    setIncludeRegularLessons(
      availability.hasRegular || (!availability.hasFormation && !availability.hasDawarat)
    );
    setIncludeFormationCourses(availability.hasFormation);
    setIncludeDawaratCourses(availability.hasDawarat);
    setIncludeBooks(false);
    setIncludeAdvances(availability.hasAdvances);
    setIncludePhotocopy(availability.hasPhotocopy);
    setIncludeBonus(availability.hasBonus);
  };

  const applyPresetFormationsOnly = () => {
    setIncludeRegularLessons(false);
    setIncludeFormationCourses(true);
    setIncludeDawaratCourses(false);
    setIncludeBooks(false);
    setIncludeAdvances(availability.hasAdvances);
    setIncludePhotocopy(availability.hasPhotocopy);
    setIncludeBonus(availability.hasBonus);
  };

  const applyPresetDawaratOnly = () => {
    setIncludeRegularLessons(false);
    setIncludeFormationCourses(false);
    setIncludeDawaratCourses(true);
    setIncludeBooks(false);
    setIncludeAdvances(availability.hasAdvances);
    setIncludePhotocopy(availability.hasPhotocopy);
    setIncludeBonus(availability.hasBonus);
  };

  const applyPresetBooksOnly = () => {
    setIncludeRegularLessons(false);
    setIncludeFormationCourses(false);
    setIncludeDawaratCourses(false);
    setIncludeBooks(true);
    setIncludeAdvances(false);
    setIncludePhotocopy(false);
    setIncludeBonus(false);
  };

  const nothingSelected =
    !includeRegularLessons &&
    !includeFormationCourses &&
    !includeDawaratCourses &&
    !includeBooks;

  if (!isOpen) return null;

  const handlePrintPayslip = async () => {
    if (!reportData || nothingSelected) return;

    // Open popup window synchronously inside click gesture to avoid popup blockers
    let targetWindow: Window | null = null;
    try {
      targetWindow = window.open("", "_blank", "width=950,height=850");
    } catch {
      targetWindow = null;
    }

    // Merge branch lines from selected financial streams only
    const branchMap = new Map<
      number,
      {
        branchId: number;
        branchName: string;
        sessionsCount: number;
        freeSessionsCount: number;
        amount: number;
      }
    >();

    const addBranchLine = (b: {
      branchId: number;
      branchName: string;
      sessionsCount: number;
      freeSessionsCount?: number;
      amount: number;
    }) => {
      const existing = branchMap.get(b.branchId) || {
        branchId: b.branchId,
        branchName: b.branchName,
        sessionsCount: 0,
        freeSessionsCount: 0,
        amount: 0,
      };
      existing.sessionsCount += b.sessionsCount;
      existing.freeSessionsCount += b.freeSessionsCount || 0;
      existing.amount = round2(existing.amount + b.amount);
      branchMap.set(b.branchId, existing);
    };

    if (includeRegularLessons) {
      reportData.regularLessons.branchLines.forEach(addBranchLine);
    }
    if (includeFormationCourses) {
      reportData.formationCourses.branchLines.forEach(addBranchLine);
    }
    if (includeDawaratCourses) {
      reportData.dawaratCourses.branchLines.forEach(addBranchLine);
    }
    if (includeBooks) {
      reportData.booksFinance.branchTotals.forEach((bt) => {
        addBranchLine({
          branchId: bt.branchId,
          branchName: bt.branchName,
          sessionsCount: 0,
          freeSessionsCount: 0,
          amount: bt.amount,
        });
      });
    }

    const mergedBranchLines = Array.from(branchMap.values()).filter(
      (b) => b.sessionsCount > 0 || b.amount > 0
    );

    // Merge group lines from selected course scopes
    const mergedGroupLines = [
      ...(includeRegularLessons ? reportData.regularLessons.groupLines : []),
      ...(includeFormationCourses ? reportData.formationCourses.groupLines : []),
      ...(includeDawaratCourses ? reportData.dawaratCourses.groupLines : []),
    ].sort((a, b) => a.className.localeCompare(b.className));

    // Merge sessions from selected course scopes
    const mergedSessions = [
      ...(includeRegularLessons ? reportData.regularLessons.sessions : []),
      ...(includeFormationCourses ? reportData.formationCourses.sessions : []),
      ...(includeDawaratCourses ? reportData.dawaratCourses.sessions : []),
    ].sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());

    // Reconcile the current month bar in the 3-month salary growth chart with selected totals
    let reconciledHistory: PayslipSalaryGrowthPoint[] | undefined = undefined;
    if (showSalaryGrowth && reportData.salaryHistory && reportData.salaryHistory.length > 0) {
      const sMs = new Date(reportData.periodStart).getTime();
      const eMs = new Date(reportData.periodEnd).getTime();
      const isFullMonth = !Number.isNaN(sMs) && !Number.isNaN(eMs) && (eMs - sMs) / 86_400_000 >= 20;

      reconciledHistory = reportData.salaryHistory.map((pt, idx) => {
        if (!isFullMonth || idx !== reportData.salaryHistory.length - 1) return pt;
        const prevGross = idx > 0 ? reportData.salaryHistory[idx - 1].grossAmount : null;
        const delta = prevGross !== null ? round2(calculations.totalGross - prevGross) : null;
        const rate =
          prevGross !== null && prevGross > 0
            ? Math.round(((calculations.totalGross - prevGross) / prevGross) * 1000) / 10
            : null;
        return {
          ...pt,
          sessionsCount: calculations.sessionsCount,
          grossAmount: calculations.totalGross,
          netAmount: calculations.netPayout,
          growthDelta: delta,
          growthRate: rate,
        };
      });
    }

    const printData: PayslipPrintData = {
      id: reportData.payslipId,
      periodStart: reportData.periodStart,
      periodEnd: reportData.periodEnd,
      status: reportData.status,
      teacher: {
        id: reportData.teacher.id,
        name: reportData.teacher.name,
        phone: reportData.teacher.phone ?? teacherPhone ?? null,
      },
      sessionsCount: calculations.sessionsCount,
      paidSessionsCount: calculations.paidSessionsCount,
      freeSessionsCount: calculations.freeSessionsCount,
      teacherAbsencesCount: calculations.teacherAbsencesCount,
      grossAmount: calculations.totalGross,
      bookRevenue: includeBooks ? reportData.booksFinance.totalRevenue : 0,
      bookRevenueDetails: includeBooks ? reportData.booksFinance.details : [],
      advances: calculations.advancesDeducted,
      advanceDetails: includeAdvances ? reportData.salaryAdvances.details : [],
      photocopyDeductions: calculations.photocopyDeducted,
      photocopyDetails: includePhotocopy ? reportData.photocopyDeductions.details : [],
      netAmount: calculations.netPayout,
      branchLines: mergedBranchLines,
      groupLines: mergedGroupLines,
      sessions: mergedSessions,
      retroactiveLessonsCount: includeRegularLessons
        ? reportData.regularLessons.retroactiveLessonsCount
        : 0,
      retroactiveAmount: includeRegularLessons ? reportData.regularLessons.retroactiveAmount : 0,
      revisionLessonsCount: includeRegularLessons
        ? reportData.regularLessons.revisionLessonsCount
        : 0,
      revisionAmount: includeRegularLessons ? reportData.regularLessons.revisionAmount : 0,
      salaryHistory: reconciledHistory,
      displayOptions: {
        includeRegularLessons,
        includeFormationCourses,
        includeDawaratCourses,
        includeBooks,
        includeAdvances,
        includePhotocopy,
        showSalaryGrowth,
        showGroupBreakdown,
        showBranchBreakdown,
        showSessionDetails,
        showFreeSessions,
        showTeacherAbsences,
      },
    };

    const [{ default: ReactDOMServer }, { PayslipTicket }] = await Promise.all([
      import("react-dom/server"),
      import("@/components/printable/PayslipTicket"),
    ]);

    const printContent = ReactDOMServer.renderToString(
      <PayslipTicket data={printData} locale={locale} />
    );

    const origin = typeof window !== "undefined" ? window.location.origin : "";
    const safeName = reportData.teacher.name.replace(/[^0-9A-Za-z_-]/g, "_");
    const isFormationsOnly =
      includeFormationCourses &&
      !includeRegularLessons &&
      !includeDawaratCourses &&
      !includeBooks;
    const isDawaratOnly =
      includeDawaratCourses &&
      !includeRegularLessons &&
      !includeFormationCourses &&
      !includeBooks;
    const filenameSuffix = isFormationsOnly
      ? "-formations-uniquement"
      : isDawaratOnly
      ? "-dawarat-uniquement"
      : !includeBooks && availability.hasBooks
      ? "-sans-livres"
      : "";
    const html = buildPrintableReportHtml({
      title: `${isAr ? "قسيمة راتب" : "Bulletin de paie"} ${
        reportData.payslipId ? `#${reportData.payslipId} ` : ""
      }- ${reportData.teacher.name}`,
      toolbarTitle: `${isAr ? "قسيمة راتب الأستاذ" : "Bulletin de Paie Enseignant"} — ${
        reportData.teacher.name
      }`,
      toolbarBadge: selectionSummaryLabel,
      contentHtml: printContent,
      isAr,
      locale,
      origin,
      includeToolbar: true,
      includeDownloadButton: true,
      downloadFilename: `bulletin-paie-${safeName}${filenameSuffix}.html`,
      autoPrint: true,
      closeAfterPrint: false,
    });

    if (targetWindow && !targetWindow.closed) {
      try {
        targetWindow.document.open();
        targetWindow.document.write(html);
        targetWindow.document.close();
        targetWindow.focus();
        return;
      } catch (e) {
        console.error("Window print error, falling back to iframe:", e);
      }
    }

    printViaIframe(html);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        dir={isAr ? "rtl" : "ltr"}
        className="relative w-full max-w-2xl bg-surface rounded-2xl shadow-2xl border border-border overflow-hidden flex flex-col max-h-[92vh] animate-in zoom-in-95 duration-150 font-sans text-start"
      >
        {/* Header */}
        <div className="px-5 sm:px-6 py-4 bg-surface-muted/60 border-b border-border flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-primary-light border border-primary-soft text-primary flex items-center justify-center shrink-0 shadow-2xs">
              <Receipt className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-bold text-gray-900 tracking-tight">
                  {isAr ? "خيارات قسيمة راتب الأستاذ" : "Options du Bulletin de Paie Enseignant"}
                </h2>
                <Badge variant="primary" size="sm">
                  {teacherName}
                </Badge>
              </div>
              <p className="text-xs text-muted mt-0.5">
                {isAr
                  ? "حدد العناصر التي تريد إظهارها وحسابها في قسيمة الراتب المطبوعة"
                  : "Cochez les éléments à afficher et calculer dans le bulletin imprimé"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-muted hover:text-gray-900 hover:bg-surface-subtle transition-colors cursor-pointer shrink-0"
            aria-label={isAr ? "إغلاق" : "Fermer"}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
          {isLoading ? (
            <div className="space-y-4 animate-pulse py-2" aria-busy="true">
              <div className="h-11 rounded-xl bg-surface-subtle border border-border/60" />
              <div className="space-y-2.5">
                <div className="h-16 rounded-xl bg-surface-subtle border border-border/60" />
                <div className="h-16 rounded-xl bg-surface-subtle border border-border/60" />
                <div className="h-16 rounded-xl bg-surface-subtle border border-border/60" />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="h-12 rounded-xl bg-surface-subtle border border-border/60" />
                <div className="h-12 rounded-xl bg-surface-subtle border border-border/60" />
              </div>
              <div className="h-32 rounded-xl bg-surface-subtle border border-border/60" />
            </div>
          ) : errorMessage || !reportData ? (
            <div className="p-6 text-center rounded-xl border border-danger-soft bg-danger-light/30">
              <AlertCircle className="w-8 h-8 text-danger mx-auto mb-2" />
              <p className="text-sm font-semibold text-danger-text">
                {errorMessage || (isAr ? "تعذر تحميل البيانات" : "Impossible de charger les données.")}
              </p>
            </div>
          ) : (
            <>
              {/* Period banner & quick presets */}
              <div className="bg-surface-subtle/70 border border-border/80 rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-gray-700">
                <div className="flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-primary shrink-0" />
                  <span className="font-semibold text-gray-800">
                    {isAr ? "الفترة:" : "Période :"} {formatPeriodLabel(reportData.periodStart)} —{" "}
                    {formatPeriodLabel(reportData.periodEnd)}
                  </span>
                </div>

                {/* Quick Presets */}
                {(availability.hasBooks || availability.hasFormation || availability.hasDawarat) && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={applyPresetAll}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-surface border border-border text-gray-700 hover:bg-surface-muted transition-colors cursor-pointer"
                    >
                      {isAr ? "تضمين الكل" : "Tout inclure"}
                    </button>
                    {availability.hasFormation &&
                      (availability.hasRegular || availability.hasDawarat || availability.hasBooks) && (
                        <button
                          type="button"
                          onClick={applyPresetFormationsOnly}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                            includeFormationCourses &&
                            !includeRegularLessons &&
                            !includeDawaratCourses &&
                            !includeBooks
                              ? "bg-primary text-white border-primary shadow-2xs"
                              : "bg-primary-light/70 border-primary-soft text-primary-hover hover:bg-primary-soft/60"
                          }`}
                        >
                          {isAr ? "التكوينات فقط" : "Formations uniquement"}
                        </button>
                      )}
                    {availability.hasDawarat &&
                      (availability.hasRegular || availability.hasFormation || availability.hasBooks) && (
                        <button
                          type="button"
                          onClick={applyPresetDawaratOnly}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                            includeDawaratCourses &&
                            !includeRegularLessons &&
                            !includeFormationCourses &&
                            !includeBooks
                              ? "bg-warning text-white border-warning shadow-2xs"
                              : "bg-warning-light/70 border-warning-soft text-warning-text hover:bg-warning-soft/60"
                          }`}
                        >
                          {isAr ? "الدورات فقط" : "Dawarat uniquement"}
                        </button>
                      )}
                    {availability.hasBooks && (
                      <button
                        type="button"
                        onClick={applyPresetWithoutBooks}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                          !includeBooks &&
                          (includeRegularLessons || includeFormationCourses || includeDawaratCourses)
                            ? "bg-primary text-white border-primary shadow-2xs"
                            : "bg-primary-light/70 border-primary-soft text-primary-hover hover:bg-primary-soft/60"
                        }`}
                      >
                        {isAr ? "بدون الكتب" : "Sans livres"}
                      </button>
                    )}
                    {availability.hasBooks &&
                      (availability.hasRegular || availability.hasFormation || availability.hasDawarat) && (
                        <button
                          type="button"
                          onClick={applyPresetBooksOnly}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                            includeBooks &&
                            !includeRegularLessons &&
                            !includeFormationCourses &&
                            !includeDawaratCourses
                              ? "bg-secondary text-white border-secondary shadow-2xs"
                              : "bg-secondary-light border-secondary-soft text-secondary-hover hover:bg-secondary-soft/60"
                          }`}
                        >
                          {isAr ? "الكتب فقط" : "Livres uniquement"}
                        </button>
                      )}
                  </div>
                )}
              </div>

              {/* Financial Calculation Items */}
              <div className="space-y-2.5">
                <p className="text-xs font-bold text-gray-800">
                  {isAr
                    ? "العناصر المالية (الحساب والإظهار)"
                    : "Rubriques financières à inclure & calculer"}
                </p>

                {/* Regular Lessons */}
                <label
                  className={`flex items-start gap-3 p-3.5 rounded-xl border transition-all cursor-pointer ${
                    includeRegularLessons
                      ? "bg-success-light/60 border-success-soft ring-1 ring-success/20"
                      : "bg-surface border-border hover:bg-surface-muted/70"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={includeRegularLessons}
                    onChange={(e) => setIncludeRegularLessons(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-border accent-emerald-600 focus:ring-success cursor-pointer"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                        <GraduationCap className="w-4 h-4 text-success shrink-0" />
                        <span>
                          {isAr ? "مستحقات الدروس العادية" : "Séances de Cours Réguliers"}
                        </span>
                      </span>
                      <span
                        dir="ltr"
                        className="text-xs font-mono font-bold text-success-text tabular-nums whitespace-nowrap"
                      >
                        +{formatDZD(reportData.regularLessons.grossAmount)}
                      </span>
                    </div>
                    <p className="text-xs text-muted mt-0.5">
                      {availability.hasRegular
                        ? isAr
                          ? `${reportData.regularLessons.payableLessonsCount} حصة مستحقة${
                              reportData.regularLessons.revisionLessonsCount > 0
                                ? ` (منها ${reportData.regularLessons.revisionLessonsCount} مراجعة)`
                                : ""
                            } (${reportData.regularLessons.sessionsCount} حصة) عبر ${reportData.regularLessons.groupLines.length} أفواج`
                          : `${reportData.regularLessons.payableLessonsCount} séances payables${
                              reportData.regularLessons.revisionLessonsCount > 0
                                ? ` (dont ${reportData.regularLessons.revisionLessonsCount} révision)`
                                : ""
                            } (${reportData.regularLessons.sessionsCount} séances) sur ${reportData.regularLessons.groupLines.length} groupe(s)`
                        : isAr
                        ? "لا توجد دروس عادية مسجلة في هذه الفترة"
                        : "Aucune séance régulière enregistrée sur cette période"}
                    </p>
                  </div>
                </label>

                {/* Formation Courses (Class.isFormation) */}
                <label
                  className={`flex items-start gap-3 p-3.5 rounded-xl border transition-all ${
                    !availability.hasFormation
                      ? "opacity-55 cursor-not-allowed bg-surface-muted border-border/70"
                      : includeFormationCourses
                      ? "bg-primary-light/70 border-primary-soft ring-1 ring-primary/20 cursor-pointer"
                      : "bg-surface border-border hover:bg-surface-muted/70 cursor-pointer"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={includeFormationCourses}
                    onChange={(e) => setIncludeFormationCourses(e.target.checked)}
                    disabled={!availability.hasFormation}
                    className="mt-0.5 h-4 w-4 rounded border-border accent-sky-600 focus:ring-primary disabled:opacity-40 cursor-pointer"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                        <Layers className="w-4 h-4 text-primary shrink-0" />
                        <span>{isAr ? "التكوينات (Formations)" : "Formations"}</span>
                      </span>
                      <span
                        dir="ltr"
                        className="text-xs font-mono font-bold text-primary-hover tabular-nums whitespace-nowrap"
                      >
                        +{formatDZD(reportData.formationCourses.grossAmount)}
                      </span>
                    </div>
                    <p className="text-xs text-muted mt-0.5">
                      {availability.hasFormation
                        ? isAr
                          ? `${reportData.formationCourses.payableLessonsCount} اشتراك/حصة عبر ${reportData.formationCourses.groupLines.length} أفواج تكوينية`
                          : `${reportData.formationCourses.payableLessonsCount} participation(s) sur ${reportData.formationCourses.groupLines.length} groupe(s) de formation`
                        : isAr
                        ? "لا توجد تكوينات مسجلة في هذه الفترة"
                        : "Aucune formation enregistrée sur cette période"}
                    </p>
                  </div>
                </label>

                {/* Dawarat / Ateliers (Workshops) */}
                <label
                  className={`flex items-start gap-3 p-3.5 rounded-xl border transition-all ${
                    !availability.hasDawarat
                      ? "opacity-55 cursor-not-allowed bg-surface-muted border-border/70"
                      : includeDawaratCourses
                      ? "bg-warning-light/70 border-warning-soft ring-1 ring-warning/20 cursor-pointer"
                      : "bg-surface border-border hover:bg-surface-muted/70 cursor-pointer"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={includeDawaratCourses}
                    onChange={(e) => setIncludeDawaratCourses(e.target.checked)}
                    disabled={!availability.hasDawarat}
                    className="mt-0.5 h-4 w-4 rounded border-border accent-amber-600 focus:ring-warning disabled:opacity-40 cursor-pointer"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                        <Presentation className="w-4 h-4 text-warning-hover shrink-0" />
                        <span>
                          {isAr ? "الدورات والورشات (Dawarat)" : "Dawarat & Ateliers"}
                        </span>
                      </span>
                      <span
                        dir="ltr"
                        className="text-xs font-mono font-bold text-warning-text tabular-nums whitespace-nowrap"
                      >
                        +{formatDZD(reportData.dawaratCourses.grossAmount)}
                      </span>
                    </div>
                    <p className="text-xs text-muted mt-0.5">
                      {availability.hasDawarat
                        ? isAr
                          ? `${reportData.dawaratCourses.payableLessonsCount} مشترك/مشارك عبر ${reportData.dawaratCourses.groupLines.length} دورات (Dawarat)`
                          : `${reportData.dawaratCourses.payableLessonsCount} participant(s) sur ${reportData.dawaratCourses.groupLines.length} atelier(s) (Dawarat)`
                        : isAr
                        ? "لا توجد دورات (Dawarat) مسجلة في هذه الفترة"
                        : "Aucune dawra ou atelier sur cette période"}
                    </p>
                  </div>
                </label>

                {/* Books Fees (100% Teacher) */}
                <label
                  className={`flex items-start gap-3 p-3.5 rounded-xl border transition-all ${
                    !availability.hasBooks
                      ? "opacity-55 cursor-not-allowed bg-surface-muted border-border/70"
                      : includeBooks
                      ? "bg-secondary-light/70 border-secondary-soft ring-1 ring-secondary/20 cursor-pointer"
                      : "bg-surface border-border hover:bg-surface-muted/70 cursor-pointer"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={includeBooks}
                    onChange={(e) => setIncludeBooks(e.target.checked)}
                    disabled={!availability.hasBooks}
                    className="mt-0.5 h-4 w-4 rounded border-border accent-indigo-600 focus:ring-secondary disabled:opacity-40 cursor-pointer"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                        <BookOpen className="w-4 h-4 text-secondary shrink-0" />
                        <span>
                          {isAr
                            ? "مبيعات ورسوم الكتب (100% للأستاذ)"
                            : "Ventes & Frais de Livres (100% Enseignant)"}
                        </span>
                      </span>
                      <span
                        dir="ltr"
                        className="text-xs font-mono font-bold text-secondary-hover tabular-nums whitespace-nowrap"
                      >
                        +{formatDZD(reportData.booksFinance.totalRevenue)}
                      </span>
                    </div>
                    <p className="text-xs text-muted mt-0.5">
                      {availability.hasBooks
                        ? isAr
                          ? `${reportData.booksFinance.vouchersCount} وصل كتب مسدد — أزل التحديد لطباعة القسيمة وحساب الصافي بدون الكتب`
                          : `${reportData.booksFinance.vouchersCount} reçu(s) de livres encaissé(s) — décochez pour exclure les livres du calcul et du bulletin`
                        : isAr
                        ? "لا توجد مبيعات كتب مسجلة لهذا الأستاذ في هذه الفترة"
                        : "Aucune vente de livre enregistrée pour cette période"}
                    </p>
                  </div>
                </label>

                {/* Saved Bonus / Adjustment (only if non-zero) */}
                {availability.hasBonus && (
                  <label
                    className={`flex items-start gap-3 p-3 rounded-xl border transition-all cursor-pointer ${
                      includeBonus
                        ? reportData.bonus > 0
                          ? "bg-success-light/60 border-success-soft"
                          : "bg-danger-light/60 border-danger-soft"
                        : "bg-surface border-border hover:bg-surface-muted/70"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={includeBonus}
                      onChange={(e) => setIncludeBonus(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-border accent-emerald-600 focus:ring-success cursor-pointer"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-gray-900">
                          {reportData.bonus > 0
                            ? isAr
                              ? "تضمين المنحة المحفوظة في الصافي"
                              : "Inclure la prime / bonus enregistré"
                            : isAr
                            ? "تضمين الخصم المحفوظ في الصافي"
                            : "Inclure la déduction enregistrée"}
                        </span>
                        <span
                          dir="ltr"
                          className={`text-xs font-mono font-bold tabular-nums whitespace-nowrap ${
                            reportData.bonus > 0 ? "text-success-text" : "text-danger-text"
                          }`}
                        >
                          {reportData.bonus > 0 ? "+" : "-"}
                          {formatDZD(Math.abs(reportData.bonus))}
                        </span>
                      </div>
                      <p className="text-[11px] text-muted mt-0.5">
                        {isAr
                          ? "يُدمج مباشرة في المبلغ دون إظهار سطر منفصل للأستاذ."
                          : "Intégré directement dans le montant final sans ligne dédiée sur la fiche enseignant."}
                      </p>
                    </div>
                  </label>
                )}
              </div>

              {/* Deductions */}
              <div className="space-y-2.5 pt-4 border-t border-border/80">
                <p className="text-xs font-bold text-gray-800">
                  {isAr ? "الاقتطاعات (الحساب والإظهار)" : "Déductions à appliquer & afficher"}
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {/* Salary Advances */}
                  <label
                    className={`flex items-center gap-2.5 p-3 rounded-xl border text-xs transition-all ${
                      !availability.hasAdvances
                        ? "opacity-55 cursor-not-allowed bg-surface-muted border-border/70 text-muted"
                        : includeAdvances
                        ? "bg-danger-light/60 border-danger-soft text-danger-text cursor-pointer"
                        : "bg-surface border-border text-muted-dark hover:bg-surface-muted cursor-pointer"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={includeAdvances}
                      onChange={(e) => setIncludeAdvances(e.target.checked)}
                      disabled={!availability.hasAdvances}
                      className="h-4 w-4 rounded border-border accent-red-600 focus:ring-danger disabled:opacity-40 cursor-pointer"
                    />
                    <Banknote className="w-3.5 h-3.5 text-danger shrink-0" />
                    <div className="flex-1 flex justify-between items-center gap-2 min-w-0">
                      <span className="font-semibold truncate">
                        {isAr ? "التسبيقات على الراتب" : "Avances sur salaire"}
                        {reportData.salaryAdvances.details.length > 0 && (
                          <span className="opacity-70 ms-1">
                            ({reportData.salaryAdvances.details.length})
                          </span>
                        )}
                      </span>
                      <span dir="ltr" className="font-mono font-bold tabular-nums whitespace-nowrap">
                        -{formatDZD(reportData.salaryAdvances.total)}
                      </span>
                    </div>
                  </label>

                  {/* Photocopy Charges */}
                  <label
                    className={`flex items-center gap-2.5 p-3 rounded-xl border text-xs transition-all ${
                      !availability.hasPhotocopy
                        ? "opacity-55 cursor-not-allowed bg-surface-muted border-border/70 text-muted"
                        : includePhotocopy
                        ? "bg-warning-light/70 border-warning-soft text-warning-text cursor-pointer"
                        : "bg-surface border-border text-muted-dark hover:bg-surface-muted cursor-pointer"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={includePhotocopy}
                      onChange={(e) => setIncludePhotocopy(e.target.checked)}
                      disabled={!availability.hasPhotocopy}
                      className="h-4 w-4 rounded border-border accent-amber-600 focus:ring-warning disabled:opacity-40 cursor-pointer"
                    />
                    <Copy className="w-3.5 h-3.5 text-warning-hover shrink-0" />
                    <div className="flex-1 flex justify-between items-center gap-2 min-w-0">
                      <span className="font-semibold truncate">
                        {isAr ? "تكاليف التصوير" : "Frais de photocopie"}
                        {reportData.photocopyDeductions.pages > 0 && (
                          <span className="opacity-70 ms-1">
                            ({reportData.photocopyDeductions.pages}p)
                          </span>
                        )}
                      </span>
                      <span dir="ltr" className="font-mono font-bold tabular-nums whitespace-nowrap">
                        -{formatDZD(reportData.photocopyDeductions.total)}
                      </span>
                    </div>
                  </label>
                </div>
              </div>

              {/* Printable Visual Sections */}
              <div className="space-y-2.5 pt-4 border-t border-border/80">
                <p className="text-xs font-bold text-gray-800 flex items-center gap-1.5">
                  <Eye className="w-3.5 h-3.5 text-muted" />
                  <span>
                    {isAr
                      ? "الأقسام الظاهرة على القسيمة المطبوعة"
                      : "Sections affichées sur le bulletin"}
                  </span>
                </p>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {[
                    {
                      checked: showSalaryGrowth,
                      onChange: setShowSalaryGrowth,
                      label: isAr ? "مخطط التطور (3 أشهر)" : "Graphique (3 mois)",
                    },
                    {
                      checked: showGroupBreakdown,
                      onChange: setShowGroupBreakdown,
                      label: isAr ? "جدول الأفواج" : "Détail par groupe",
                    },
                    {
                      checked: showBranchBreakdown,
                      onChange: setShowBranchBreakdown,
                      label: isAr ? "جدول الفروع" : "Synthèse branches",
                    },
                    {
                      checked: showSessionDetails,
                      onChange: setShowSessionDetails,
                      label: isAr ? "تفاصيل الحصص" : "Liste des séances",
                    },
                    {
                      checked: showFreeSessions,
                      onChange: setShowFreeSessions,
                      label: isAr ? "الحصص المجانية" : "Séances gratuites",
                    },
                    {
                      checked: showTeacherAbsences,
                      onChange: setShowTeacherAbsences,
                      label: isAr ? "غيابات الأستاذ" : "Absences enseignant",
                      disabled: !availability.hasAbsences,
                    },
                  ].map((item, idx) => (
                    <label
                      key={idx}
                      className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-xs transition-all ${
                        item.disabled
                          ? "opacity-50 cursor-not-allowed bg-surface-muted border-border/70 text-muted-light"
                          : item.checked
                          ? "bg-primary-light/70 border-primary-soft text-primary-hover font-semibold cursor-pointer"
                          : "bg-surface border-border text-muted-dark hover:bg-surface-muted cursor-pointer"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={item.checked && !item.disabled}
                        disabled={item.disabled}
                        onChange={(e) => item.onChange(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-border accent-sky-600 focus:ring-primary cursor-pointer"
                      />
                      <span className="truncate">{item.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Live Calculation Summary Card (Light overall UI aesthetic) */}
              <div className="bg-surface-muted/60 border border-border rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-border/80 flex-wrap">
                  <span className="flex items-center gap-1.5 text-xs font-bold text-gray-900">
                    <Calculator className="w-4 h-4 text-primary shrink-0" />
                    <span>
                      {isAr ? "معاينة الحساب في قسيمة الراتب" : "Aperçu du calcul sur le bulletin"}
                    </span>
                  </span>
                  <Badge variant="primary" size="sm">
                    {selectionSummaryLabel}
                  </Badge>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-center">
                  <div className="p-2.5 rounded-xl bg-surface border border-border/80 shadow-2xs min-w-0 overflow-hidden">
                    <p className="text-[11px] font-medium text-muted leading-snug">
                      {isAr ? "الدروس العادية" : "Cours Réguliers"}
                    </p>
                    <p
                      dir="ltr"
                      className={`text-xs sm:text-sm font-mono font-bold tabular-nums mt-1 whitespace-nowrap ${
                        includeRegularLessons ? "text-success-text" : "text-muted-light line-through"
                      }`}
                    >
                      {formatDZD(calculations.regularAmount)}
                    </p>
                  </div>
                  <div className="p-2.5 rounded-xl bg-surface border border-border/80 shadow-2xs min-w-0 overflow-hidden">
                    <p className="text-[11px] font-medium text-muted leading-snug">
                      {isAr ? "التكوينات" : "Formations"}
                    </p>
                    <p
                      dir="ltr"
                      className={`text-xs sm:text-sm font-mono font-bold tabular-nums mt-1 whitespace-nowrap ${
                        includeFormationCourses ? "text-primary-hover" : "text-muted-light line-through"
                      }`}
                    >
                      {formatDZD(calculations.formationAmount)}
                    </p>
                  </div>
                  <div className="p-2.5 rounded-xl bg-surface border border-border/80 shadow-2xs min-w-0 overflow-hidden col-span-2 sm:col-span-1">
                    <p className="text-[11px] font-medium text-muted leading-snug">
                      {isAr ? "الدورات (Dawarat)" : "Dawarat"}
                    </p>
                    <p
                      dir="ltr"
                      className={`text-xs sm:text-sm font-mono font-bold tabular-nums mt-1 whitespace-nowrap ${
                        includeDawaratCourses ? "text-warning-text" : "text-muted-light line-through"
                      }`}
                    >
                      {formatDZD(calculations.dawaratAmount)}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5 text-center">
                  <div className="p-2.5 rounded-xl bg-surface border border-border/80 shadow-2xs min-w-0 overflow-hidden">
                    <p className="text-[11px] font-medium text-muted leading-snug">
                      {isAr ? "الكتب (100%)" : "Livres (100%)"}
                    </p>
                    <p
                      dir="ltr"
                      className={`text-xs sm:text-sm font-mono font-bold tabular-nums mt-1 whitespace-nowrap ${
                        includeBooks ? "text-secondary-hover" : "text-muted-light line-through"
                      }`}
                    >
                      {formatDZD(calculations.booksAmount)}
                    </p>
                  </div>
                  <div className="p-2.5 rounded-xl bg-surface border border-border/80 shadow-2xs min-w-0 overflow-hidden">
                    <p className="text-[11px] font-medium text-muted leading-snug">
                      {isAr ? "الاقتطاعات" : "Déductions"}
                    </p>
                    <p
                      dir="ltr"
                      className="text-xs sm:text-sm font-mono font-bold text-danger tabular-nums mt-1 whitespace-nowrap"
                    >
                      -{formatDZD(calculations.totalDeductions)}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                  <div className="p-3.5 rounded-xl bg-success-light/70 border-2 border-success-soft flex flex-col justify-between min-w-0">
                    <span className="text-xs font-bold text-success-text">
                      {isAr ? "الصافي للدفع (قسيمة الأستاذ)" : "Net à Payer (Bulletin Enseignant)"}
                    </span>
                    <span
                      dir="ltr"
                      className="text-xl font-black font-mono text-success-text tabular-nums mt-1 whitespace-nowrap"
                    >
                      {formatDZD(calculations.netPayout)}
                    </span>
                  </div>
                  <div className="p-3.5 rounded-xl bg-surface border border-border flex flex-col justify-between min-w-0">
                    <span className="text-xs font-semibold text-muted">
                      {isAr ? "الإجمالي الخام" : "Total Brut"}
                    </span>
                    <span
                      dir="ltr"
                      className="text-lg font-bold font-mono text-gray-900 tabular-nums mt-1 whitespace-nowrap"
                    >
                      {formatDZD(calculations.totalGross)}
                    </span>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-5 sm:px-6 py-4 bg-surface-muted/60 border-t border-border flex items-center justify-between gap-3 shrink-0">
          <Button variant="outline" size="md" onClick={onClose}>
            {isAr ? "إلغاء" : "Annuler"}
          </Button>

          <div className="flex items-center gap-3">
            {nothingSelected && !isLoading && reportData && (
              <span className="text-xs font-semibold text-danger">
                {isAr ? "حدد عنصراً واحداً على الأقل" : "Sélectionnez au moins une rubrique"}
              </span>
            )}
            <Button
              variant="primary"
              size="md"
              onClick={handlePrintPayslip}
              disabled={isLoading || !reportData || nothingSelected}
              leftIcon={<Printer className="w-4 h-4" />}
              className="font-semibold"
            >
              {isAr ? "استخراج وطباعة القسيمة" : "Générer & Imprimer le Bulletin"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
