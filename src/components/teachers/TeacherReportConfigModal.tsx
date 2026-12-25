"use client";

import React, { useState, useEffect, useMemo } from "react";
import {
  X,
  Printer,
  BookOpen,
  GraduationCap,
  Calendar,
  FileText,
  AlertCircle,
  Layers,
  Banknote,
  Copy,
  Calculator,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import {
  getTeacherSelectiveReportDataAction,
  TeacherSelectiveReportData,
} from "@/lib/financeActions";
import type {
  OwnerTeacherConsolidationPrintData,
} from "@/components/printable/OwnerTeacherConsolidationReport";
import { toast } from "react-toastify";
import { useLocale } from "next-intl";
import { buildPrintableReportHtml } from "@/lib/printReportHtml";
import { formatUtcPeriodDate } from "@/lib/algiersDate";

interface TeacherReportConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  teacherId: string;
  teacherName: string;
  teacherPhone?: string | null;
  startDate: string;
  endDate: string;
  locale?: string;
  payslipId?: number;
}

function getReportHtml(
  printContent: string,
  teacherName: string,
  isAr: boolean,
  locale: string,
  origin: string
) {
  return buildPrintableReportHtml({
    title: `Rapport Consolidé Propriétaire - ${teacherName}`,
    toolbarTitle: `Rapport Consolidé Propriétaire — ${teacherName}`,
    contentHtml: printContent,
    isAr,
    locale,
    origin,
    includeToolbar: true,
    includeDownloadButton: true,
    downloadFilename: `rapport-enseignant-${teacherName.replace(/[^0-9A-Za-z_-]/g, "_")}.html`,
    autoPrint: true,
  });
}

export default function TeacherReportConfigModal({
  isOpen,
  onClose,
  teacherId,
  teacherName,
  startDate,
  endDate,
  locale: propLocale,
  payslipId,
}: TeacherReportConfigModalProps) {
  const currentLocale = useLocale();
  const locale = propLocale || currentLocale || "fr";
  const isAr = locale === "ar";

  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reportData, setReportData] = useState<TeacherSelectiveReportData | null>(null);

  // Selective check boxes
  const [includeRegularLessons, setIncludeRegularLessons] = useState(true);
  const [includeFormationCourses, setIncludeFormationCourses] = useState(true);
  const [includeBooks, setIncludeBooks] = useState(true);
  const [includeAdvances, setIncludeAdvances] = useState(true);
  const [includePhotocopy, setIncludePhotocopy] = useState(true);

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  // Load teacher selective data
  useEffect(() => {
    if (!isOpen) return;
    let isCancelled = false;
    setIsLoading(true);
    setErrorMessage(null);

    getTeacherSelectiveReportDataAction(teacherId, startDate, endDate)
      .then((res) => {
        if (isCancelled) return;
        setIsLoading(false);
        if (res.success && res.data) {
          const d = res.data;
          setReportData(d);
          const hasRegular =
            d.regularLessons.groups.length > 0 || d.regularLessons.totalTeacherCut > 0;
          const hasFormation =
            d.formationCourses.groups.length > 0 || d.formationCourses.totalTeacherCut > 0;
          const hasBooks =
            d.booksFinance.totalCopiesSold > 0 || d.booksFinance.totalBooksFees > 0;

          setIncludeRegularLessons(hasRegular || (!hasFormation && !hasBooks));
          setIncludeFormationCourses(hasFormation);
          setIncludeBooks(hasBooks);
          setIncludeAdvances(d.salaryAdvances.total > 0);
          setIncludePhotocopy(d.photocopyDeductions.total > 0);
        } else {
          const msg =
            res.message ||
            (isAr
              ? "تعذر تحميل بيانات تقرير الأستاذ."
              : "Erreur lors du chargement des données de l'enseignant.");
          setErrorMessage(msg);
          toast.error(msg);
        }
      })
      .catch((err) => {
        if (isCancelled) return;
        setIsLoading(false);
        const msg =
          err?.message ||
          (isAr
            ? "حدث خطأ غير متوقع أثناء تحميل البيانات."
            : "Erreur inattendue lors du chargement des données.");
        setErrorMessage(msg);
        toast.error(msg);
      });

    return () => {
      isCancelled = true;
    };
  }, [isOpen, teacherId, startDate, endDate, isAr]);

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
        hasBooks: false,
        hasAdvances: false,
        hasPhotocopy: false,
      };
    }
    return {
      hasRegular:
        reportData.regularLessons.groups.length > 0 ||
        reportData.regularLessons.totalTeacherCut > 0,
      hasFormation:
        reportData.formationCourses.groups.length > 0 ||
        reportData.formationCourses.totalTeacherCut > 0,
      hasBooks:
        reportData.booksFinance.totalCopiesSold > 0 ||
        reportData.booksFinance.totalBooksFees > 0,
      hasAdvances: reportData.salaryAdvances.total > 0,
      hasPhotocopy: reportData.photocopyDeductions.total > 0,
    };
  }, [reportData]);

  // Calculated numbers based on selected checkboxes
  const calculations = useMemo(() => {
    if (!reportData) {
      return {
        regularCut: 0,
        regularSchoolCut: 0,
        formationCut: 0,
        formationSchoolCut: 0,
        booksCut: 0,
        totalGross: 0,
        advancesDeducted: 0,
        photocopyDeducted: 0,
        totalDeductions: 0,
        netPayout: 0,
        schoolRevenue: 0,
      };
    }

    const regularCut = includeRegularLessons ? reportData.regularLessons.totalTeacherCut : 0;
    const regularSchoolCut = includeRegularLessons ? reportData.regularLessons.totalSchoolCut : 0;

    const formationCut = includeFormationCourses ? reportData.formationCourses.totalTeacherCut : 0;
    const formationSchoolCut = includeFormationCourses ? reportData.formationCourses.totalSchoolCut : 0;

    const booksCut = includeBooks ? reportData.booksFinance.totalBooksFees : 0;

    const totalGross = regularCut + formationCut + booksCut;

    const advancesDeducted = includeAdvances ? reportData.salaryAdvances.total : 0;
    const photocopyDeducted = includePhotocopy ? reportData.photocopyDeductions.total : 0;
    const totalDeductions = advancesDeducted + photocopyDeducted;

    const netPayout = Math.max(0, totalGross - totalDeductions);
    const schoolRevenue = regularSchoolCut + formationSchoolCut + photocopyDeducted;

    return {
      regularCut,
      regularSchoolCut,
      formationCut,
      formationSchoolCut,
      booksCut,
      totalGross,
      advancesDeducted,
      photocopyDeducted,
      totalDeductions,
      netPayout,
      schoolRevenue,
    };
  }, [
    reportData,
    includeRegularLessons,
    includeFormationCourses,
    includeBooks,
    includeAdvances,
    includePhotocopy,
  ]);

  const selectionSummaryLabel = useMemo(() => {
    const parts: string[] = [];
    if (includeRegularLessons) parts.push(isAr ? "الدروس" : "Cours");
    if (includeFormationCourses) parts.push(isAr ? "التكوينات" : "Formations");
    if (includeBooks) parts.push(isAr ? "الكتب" : "Livres");
    if (parts.length === 0) return isAr ? "لم يتم تحديد أي بند" : "Aucune rubrique";
    if (availability.hasBooks && !includeBooks) {
      return `${parts.join(" + ")} (${isAr ? "بدون الكتب" : "sans livres"})`;
    }
    return parts.join(" + ");
  }, [includeRegularLessons, includeFormationCourses, includeBooks, availability.hasBooks, isAr]);

  const applyPresetAll = () => {
    setIncludeRegularLessons(availability.hasRegular || (!availability.hasFormation && !availability.hasBooks));
    setIncludeFormationCourses(availability.hasFormation);
    setIncludeBooks(availability.hasBooks);
    setIncludeAdvances(availability.hasAdvances);
    setIncludePhotocopy(availability.hasPhotocopy);
  };

  const applyPresetWithoutBooks = () => {
    setIncludeRegularLessons(availability.hasRegular || !availability.hasFormation);
    setIncludeFormationCourses(availability.hasFormation);
    setIncludeBooks(false);
    setIncludeAdvances(availability.hasAdvances);
    setIncludePhotocopy(availability.hasPhotocopy);
  };

  const applyPresetBooksOnly = () => {
    setIncludeRegularLessons(false);
    setIncludeFormationCourses(false);
    setIncludeBooks(true);
    setIncludeAdvances(false);
    setIncludePhotocopy(false);
  };

  const nothingSelected = !includeRegularLessons && !includeFormationCourses && !includeBooks;

  if (!isOpen) return null;

  const handlePrintReport = async () => {
    if (!reportData || nothingSelected) return;

    let targetWindow: Window | null = null;
    try {
      targetWindow = window.open("", "_blank", "width=950,height=850");
    } catch {
      targetWindow = null;
    }

    const printData: OwnerTeacherConsolidationPrintData = {
      id: payslipId,
      periodStart: startDate,
      periodEnd: endDate,
      status: "CALCULATED",
      teacher: {
        id: reportData.teacher.id,
        name: reportData.teacher.name,
        phone: reportData.teacher.phone,
      },
      includeRegularLessons,
      includeFormationCourses,
      includeBooks,
      // Regular groups
      groups: reportData.regularLessons.groups.map((g) => ({
        teacherName: reportData.teacher.name,
        groupName: g.className,
        branchName: g.branchName,
        payableLessons: g.payableLessonsCount,
        teacherCut: g.teacherAmount,
        schoolCut: g.schoolAmount,
        totalTuition: g.tuitionGross,
      })),
      totalPayableLessons: reportData.regularLessons.totalLessonsCount,
      totalTeacherCut: reportData.regularLessons.totalTeacherCut,
      totalSchoolCut: reportData.regularLessons.totalSchoolCut,
      // Formation groups
      formationGroups: reportData.formationCourses.groups.map((g) => ({
        teacherName: reportData.teacher.name,
        groupName: g.className,
        branchName: g.branchName,
        payableLessons: g.payableLessonsCount,
        teacherCut: g.teacherAmount,
        schoolCut: g.schoolAmount,
        totalTuition: g.tuitionGross,
      })),
      totalFormationLessons: reportData.formationCourses.totalLessonsCount,
      totalFormationTeacherCut: reportData.formationCourses.totalTeacherCut,
      totalFormationSchoolCut: reportData.formationCourses.totalSchoolCut,
      // Books
      books: reportData.booksFinance.books,
      totalBooksCopies: reportData.booksFinance.totalCopiesSold,
      totalBooksFees: reportData.booksFinance.totalBooksFees,
      // Deductions
      bonus: 0,
      salaryAdvances: calculations.advancesDeducted,
      salaryAdvanceDetails: includeAdvances ? reportData.salaryAdvances.details : [],
      photocopyDeductions: calculations.photocopyDeducted,
      netTeacherPayout: calculations.netPayout,
      netSchoolRevenue: calculations.schoolRevenue,
      generatedAt: new Date(),
    };

    const [{ default: ReactDOMServer }, { OwnerTeacherConsolidationReport }] = await Promise.all([
      import("react-dom/server"),
      import("@/components/printable/OwnerTeacherConsolidationReport"),
    ]);

    const printContent = ReactDOMServer.renderToString(
      <OwnerTeacherConsolidationReport data={printData} locale={locale} />
    );

    const origin = typeof window !== "undefined" ? window.location.origin : "";
    const html = getReportHtml(printContent, reportData.teacher.name, isAr, locale, origin);

    if (targetWindow && !targetWindow.closed) {
      try {
        targetWindow.document.open();
        targetWindow.document.write(html);
        targetWindow.document.close();
        targetWindow.focus();
      } catch (e) {
        console.error("Window print error:", e);
      }
    } else {
      // Fallback when popup is blocked: download generated HTML report
      const blob = new Blob([html], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `rapport-enseignant-${reportData.teacher.name.replace(/[^0-9A-Za-z_-]/g, "_")}.html`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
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
              <FileText className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-bold text-gray-900 tracking-tight">
                  {isAr ? "خيارات تقرير المالك للأستاذ" : "Options du Rapport Propriétaire"}
                </h2>
                <Badge variant="primary" size="sm">
                  {teacherName}
                </Badge>
              </div>
              <p className="text-xs text-muted mt-0.5">
                {isAr
                  ? "حدد العناصر المالية المراد تضمينها في تقرير المالك والراتب المطبوع"
                  : "Sélectionnez les rubriques financières à inclure dans le rapport imprimé"}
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
                {errorMessage ||
                  (isAr ? "تعذر تحميل البيانات" : "Impossible de charger les données.")}
              </p>
            </div>
          ) : (
            <>
              {/* Period banner & quick presets */}
              <div className="bg-surface-subtle/70 border border-border/80 rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-gray-700">
                <div className="flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-primary shrink-0" />
                  <span className="font-semibold text-gray-800">
                    {isAr ? "الفترة:" : "Période :"} {formatPeriodLabel(startDate)} —{" "}
                    {formatPeriodLabel(endDate)}
                  </span>
                </div>

                {(availability.hasBooks || availability.hasFormation) && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={applyPresetAll}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-surface border border-border text-gray-700 hover:bg-surface-muted transition-colors cursor-pointer"
                    >
                      {isAr ? "تضمين الكل" : "Tout inclure"}
                    </button>
                    {availability.hasBooks && (
                      <button
                        type="button"
                        onClick={applyPresetWithoutBooks}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                          !includeBooks && (includeRegularLessons || includeFormationCourses)
                            ? "bg-primary text-white border-primary shadow-2xs"
                            : "bg-primary-light/70 border-primary-soft text-primary-hover hover:bg-primary-soft/60"
                        }`}
                      >
                        {isAr ? "بدون الكتب" : "Sans livres"}
                      </button>
                    )}
                    {availability.hasBooks && (availability.hasRegular || availability.hasFormation) && (
                      <button
                        type="button"
                        onClick={applyPresetBooksOnly}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                          includeBooks && !includeRegularLessons && !includeFormationCourses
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

              {/* Financial Streams */}
              <div className="space-y-2.5">
                <p className="text-xs font-bold text-gray-800">
                  {isAr ? "العناصر المالية القابلة للتضمين" : "Rubriques financières à inclure"}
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
                        +{formatDZD(reportData.regularLessons.totalTeacherCut)}
                      </span>
                    </div>
                    <p className="text-xs text-muted mt-0.5">
                      {availability.hasRegular
                        ? isAr
                          ? `${reportData.regularLessons.totalLessonsCount} حصة مستحقة عبر ${reportData.regularLessons.groups.length} أفواج (حصة المدرسة: ${formatDZD(reportData.regularLessons.totalSchoolCut)})`
                          : `${reportData.regularLessons.totalLessonsCount} séances payables sur ${reportData.regularLessons.groups.length} groupe(s) (Part école : ${formatDZD(reportData.regularLessons.totalSchoolCut)})`
                        : isAr
                        ? "لا توجد دروس عادية مسجلة في هذه الفترة"
                        : "Aucune séance régulière enregistrée sur cette période"}
                    </p>
                  </div>
                </label>

                {/* Formation Courses & Dawarat */}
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
                        <span>
                          {isAr
                            ? "دورات التكوين والورشات (Formations / Dawarat)"
                            : "Formations & Ateliers (Dawarat)"}
                        </span>
                      </span>
                      <span
                        dir="ltr"
                        className="text-xs font-mono font-bold text-primary-hover tabular-nums whitespace-nowrap"
                      >
                        +{formatDZD(reportData.formationCourses.totalTeacherCut)}
                      </span>
                    </div>
                    <p className="text-xs text-muted mt-0.5">
                      {availability.hasFormation
                        ? isAr
                          ? `${reportData.formationCourses.totalLessonsCount} حصة/مشاركة عبر ${reportData.formationCourses.groups.length} أفواج (حصة المدرسة: ${formatDZD(reportData.formationCourses.totalSchoolCut)})`
                          : `${reportData.formationCourses.totalLessonsCount} participation(s) sur ${reportData.formationCourses.groups.length} groupe(s) (Part école : ${formatDZD(reportData.formationCourses.totalSchoolCut)})`
                        : isAr
                        ? "لا توجد دورات تكوين مسجلة لهذا الأستاذ في هذه الفترة"
                        : "Aucune formation ou atelier sur cette période"}
                    </p>
                  </div>
                </label>

                {/* Books Section */}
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
                        +{formatDZD(reportData.booksFinance.totalBooksFees)}
                      </span>
                    </div>
                    <p className="text-xs text-muted mt-0.5">
                      {availability.hasBooks
                        ? isAr
                          ? `تم بيع/توزيع ${reportData.booksFinance.totalCopiesSold} نسخة لكتيبات هذا الأستاذ خلال الفترة`
                          : `${reportData.booksFinance.totalCopiesSold} exemplaire(s) encaissé(s) pour cet enseignant sur la période`
                        : isAr
                        ? "لا توجد مبيعات كتب مسجلة لهذا الأستاذ في هذه الفترة"
                        : "Aucune vente ou distribution de livre sur cette période"}
                    </p>
                  </div>
                </label>
              </div>

              {/* Deductions */}
              <div className="space-y-2.5 pt-4 border-t border-border/80">
                <p className="text-xs font-bold text-gray-800">
                  {isAr ? "الاقتطاعات والتسويات" : "Déductions & Ajustements"}
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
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
                      </span>
                      <span dir="ltr" className="font-mono font-bold tabular-nums whitespace-nowrap">
                        -{formatDZD(reportData.salaryAdvances.total)}
                      </span>
                    </div>
                  </label>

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
                      </span>
                      <span dir="ltr" className="font-mono font-bold tabular-nums whitespace-nowrap">
                        -{formatDZD(reportData.photocopyDeductions.total)}
                      </span>
                    </div>
                  </label>
                </div>
              </div>

              {/* Live Calculation Summary Card (Light overall UI aesthetic) */}
              <div className="bg-surface-muted/60 border border-border rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-border/80 flex-wrap">
                  <span className="flex items-center gap-1.5 text-xs font-bold text-gray-900">
                    <Calculator className="w-4 h-4 text-primary shrink-0" />
                    <span>
                      {isAr ? "ملخص المستحقات ومردود المدرسة" : "Aperçu du versement & rendement école"}
                    </span>
                  </span>
                  <Badge variant="primary" size="sm">
                    {selectionSummaryLabel}
                  </Badge>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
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
                      {formatDZD(calculations.regularCut)}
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
                      {formatDZD(calculations.formationCut)}
                    </p>
                  </div>
                  <div className="p-2.5 rounded-xl bg-surface border border-border/80 shadow-2xs min-w-0 overflow-hidden">
                    <p className="text-[11px] font-medium text-muted leading-snug">
                      {isAr ? "الكتب والكتيبات" : "Livres & Manuels"}
                    </p>
                    <p
                      dir="ltr"
                      className={`text-xs sm:text-sm font-mono font-bold tabular-nums mt-1 whitespace-nowrap ${
                        includeBooks ? "text-secondary-hover" : "text-muted-light line-through"
                      }`}
                    >
                      {formatDZD(calculations.booksCut)}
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
                      {isAr ? "صافي الراتب المستحق للصرف" : "Net Réel à Verser à l'Enseignant"}
                    </span>
                    <span
                      dir="ltr"
                      className="text-xl font-black font-mono text-success-text tabular-nums mt-1 whitespace-nowrap"
                    >
                      {formatDZD(calculations.netPayout)}
                    </span>
                  </div>
                  <div className="p-3.5 rounded-xl bg-primary-light/70 border border-primary-soft flex flex-col justify-between min-w-0">
                    <span className="text-xs font-bold text-primary-hover">
                      {isAr ? "مردود المؤسسة (حصة المدرسة)" : "Rendement École (Part École)"}
                    </span>
                    <span
                      dir="ltr"
                      className="text-lg font-black font-mono text-primary-hover tabular-nums mt-1 whitespace-nowrap"
                    >
                      {formatDZD(calculations.schoolRevenue)}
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
              onClick={handlePrintReport}
              disabled={isLoading || !reportData || nothingSelected}
              leftIcon={<Printer className="w-4 h-4" />}
              className="font-semibold"
            >
              {isAr ? "استخراج وطباعة التقرير" : "Générer & Imprimer le Rapport"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
