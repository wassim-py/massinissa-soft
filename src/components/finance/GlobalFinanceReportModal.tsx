"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  X,
  Printer,
  Layers,
  GraduationCap,
  Wallet,
  BookOpen,
  Copy,
  Loader2,
  AlertCircle,
  Sparkles,
  ArrowRightLeft,
  Download,
  ExternalLink,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import {
  getGlobalFinanceReportDataAction,
  GlobalFinanceReportData,
} from "@/lib/financeActions";
import { toast } from "react-toastify";
import { useLocale } from "next-intl";
import { buildPrintableReportHtml } from "@/lib/printReportHtml";

interface GlobalFinanceReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  branches: Array<{ id: number; name: string }>;
  initialBranchId?: string;
  initialDateFrom?: string;
  initialDateTo?: string;
  onOpenTransferModal?: (sourceSection?: string, branchId?: string) => void;
  refreshKey?: number;
  locale?: string;
}

function getReportHtml(
  printContent: string,
  isAr: boolean,
  locale: string,
  origin: string
) {
  return buildPrintableReportHtml({
    title: "Rapport Financier Global Consolidé - Direction",
    toolbarTitle: "Rapport Financier Global Consolidé — Direction Générale",
    contentHtml: printContent,
    isAr,
    locale,
    origin,
    includeToolbar: true,
    includeDownloadButton: true,
    downloadFilename: "rapport-financier-global.html",
    autoPrint: true,
  });
}

export default function GlobalFinanceReportModal({
  isOpen,
  onClose,
  branches,
  initialBranchId = "all",
  initialDateFrom,
  initialDateTo,
  onOpenTransferModal,
  refreshKey = 0,
  locale: propLocale,
}: GlobalFinanceReportModalProps) {
  const currentLocale = useLocale();
  const locale = propLocale || currentLocale || "fr";
  const isAr = locale === "ar";

  // Initial date presets strictly following selected date if provided
  const getInitialDates = () => {
    if (initialDateFrom && initialDateTo) {
      return { start: initialDateFrom, end: initialDateTo };
    }
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    const start = initialDateFrom || new Date(Date.UTC(y, m, 1)).toISOString().split("T")[0];
    const end = initialDateTo || new Date(Date.UTC(y, m + 1, 0)).toISOString().split("T")[0];
    return { start, end };
  };

  const initialDates = getInitialDates();
  const [dateFrom, setDateFrom] = useState(initialDates.start);
  const [dateTo, setDateTo] = useState(initialDates.end);
  const [selectedBranchId, setSelectedBranchId] = useState<string>(initialBranchId);
  const [previewHtml, setPreviewHtml] = useState<{ iframeHtml: string; downloadHtml: string } | null>(null);
  const previewIframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      if (initialDateFrom && initialDateFrom !== dateFrom) {
        setDateFrom(initialDateFrom);
      }
      if (initialDateTo && initialDateTo !== dateTo) {
        setDateTo(initialDateTo);
      }
      if (initialBranchId && initialBranchId !== selectedBranchId) {
        setSelectedBranchId(initialBranchId);
      }
    }
  }, [isOpen, initialDateFrom, initialDateTo, initialBranchId]);

  // The 5 Selective Boxes
  const [includeFormationIncomes, setIncludeFormationIncomes] = useState(true);
  const [includeInscriptionFees, setIncludeInscriptionFees] = useState(true);
  const [includeCaisseNoire, setIncludeCaisseNoire] = useState(true);
  const [includePhotocopyDeductions, setIncludePhotocopyDeductions] = useState(true);
  const [includeFormationBooks, setIncludeFormationBooks] = useState(true);

  // Data state
  const [isLoading, setIsLoading] = useState(true);
  const [reportData, setReportData] = useState<GlobalFinanceReportData | null>(null);

  // Fetch data
  const fetchData = async () => {
    setIsLoading(true);
    try {
      const res = await getGlobalFinanceReportDataAction({
        dateFrom,
        dateTo,
        branchId: selectedBranchId === "all" ? "all" : Number(selectedBranchId),
      });

      if (res.success && res.data) {
        setReportData(res.data);
      } else {
        toast.error(res.message || "Erreur lors du chargement des données.");
      }
    } catch {
      toast.error("Erreur de connexion.");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      fetchData();
    }
  }, [isOpen, dateFrom, dateTo, selectedBranchId, refreshKey]);

  const formatDZD = (num: number) =>
    isAr
      ? `${num.toLocaleString("ar-DZ")} دج`
      : `${num.toLocaleString("fr-DZ")} DZD`;

  const formatSignedDZD = (num: number) => (num > 0 ? `+${formatDZD(num)}` : formatDZD(num));

  // Dynamic live sum of selected categories
  const selectedGrandTotal = useMemo(() => {
    if (!reportData) return 0;
    let sum = 0;
    if (includeFormationIncomes) sum += reportData.formationIncomes.total;
    if (includeInscriptionFees) sum += reportData.inscriptionFees.total;
    if (includePhotocopyDeductions) sum += reportData.photocopyDeductions.totalAmount;
    if (includeFormationBooks) sum += reportData.formationBooks.totalAmount;
    return sum;
  }, [
    reportData,
    includeFormationIncomes,
    includeInscriptionFees,
    includePhotocopyDeductions,
    includeFormationBooks,
  ]);

  if (!isOpen) return null;

  const handlePrint = async () => {
    if (!reportData) return;

    let targetWindow: Window | null = null;
    try {
      targetWindow = window.open("", "_blank", "width=1000,height=900");
    } catch {
      targetWindow = null;
    }

    const selections = {
      includeFormationIncomes,
      includeInscriptionFees,
      includeCaisseNoire,
      includePhotocopyDeductions,
      includeFormationBooks,
    };

    const [{ default: ReactDOMServer }, { GlobalFinanceConsolidatedReport }] = await Promise.all([
      import("react-dom/server"),
      import("@/components/printable/GlobalFinanceConsolidatedReport"),
    ]);

    const printContent = ReactDOMServer.renderToString(
      <GlobalFinanceConsolidatedReport
        data={reportData}
        selections={selections}
        locale={locale}
      />
    );

    const origin = typeof window !== "undefined" ? window.location.origin : "";
    const html = getReportHtml(printContent, isAr, locale, origin);

    if (targetWindow && !targetWindow.closed) {
      try {
        targetWindow.document.open();
        targetWindow.document.write(html);
        targetWindow.document.close();
        targetWindow.focus();
        return;
      } catch (e) {
        console.error("Window print error:", e);
      }
    }

    // Popup-blocker fallback: show in-page preview modal
    setPreviewHtml({
      iframeHtml: buildPrintableReportHtml({
        title: "Rapport Financier Global Consolidé - Direction",
        contentHtml: printContent,
        isAr,
        locale,
        origin,
        includeToolbar: false,
        autoPrint: false,
      }),
      downloadHtml: buildPrintableReportHtml({
        title: "Rapport Financier Global Consolidé - Direction",
        toolbarTitle: "Rapport Financier Global Consolidé — Direction Générale",
        contentHtml: printContent,
        isAr,
        locale,
        origin,
        includeToolbar: true,
        includeDownloadButton: true,
        downloadFilename: `rapport-financier-global-${dateFrom}_${dateTo}.html`,
        autoPrint: false,
      }),
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
      <div className="relative w-full max-w-3xl bg-white rounded-2xl shadow-2xl border border-gray-200 overflow-hidden flex flex-col max-h-[90vh] animate-in fade-in-50 zoom-in-95 duration-200">
        {/* Header */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between border-b border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-primary/20 border border-primary/30 flex items-center justify-center text-primary">
              <Sparkles className="w-5 h-5 text-emerald-400" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                {isAr ? "خيارات التقرير المالي الشامل" : "Options du Rapport Financier Global"}
                <Badge variant="primary" size="sm">
                  Direction
                </Badge>
              </h2>
              <p className="text-xs text-slate-300 mt-0.5">
                {isAr
                  ? "اختر الفروع والتدفقات المالية الخمسة المراد استخراجها في هذا التقرير"
                  : "Sélectionnez les rubriques financières et la période du rapport"}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Filters Bar: Period & Branch */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-4 bg-slate-50 border border-slate-200 rounded-xl text-xs">
            <div>
              <label className="font-semibold text-gray-700 block mb-1">
                {isAr ? "الفرع / المقر:" : "Branche / Établissement :"}
              </label>
              <select
                value={selectedBranchId}
                onChange={(e) => setSelectedBranchId(e.target.value)}
                className="w-full bg-white border border-gray-300 rounded-lg p-2 text-xs font-medium focus:ring-2 focus:ring-primary focus:outline-hidden"
              >
                <option value="all">
                  {isAr ? "جميع الفروع (المقر الموحد)" : "Toutes les branches (Siège consolidé)"}
                </option>
                {branches.map((b) => (
                  <option key={b.id} value={String(b.id)}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="font-semibold text-gray-700 block mb-1">
                {isAr ? "من تاريخ:" : "Du (Date début) :"}
              </label>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full bg-white border border-gray-300 rounded-lg p-2 text-xs font-mono font-medium focus:ring-2 focus:ring-primary focus:outline-hidden"
              >
              </input>
            </div>

            <div>
              <label className="font-semibold text-gray-700 block mb-1">
                {isAr ? "إلى تاريخ:" : "Au (Date fin) :"}
              </label>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="w-full bg-white border border-gray-300 rounded-lg p-2 text-xs font-mono font-medium focus:ring-2 focus:ring-primary focus:outline-hidden"
              >
              </input>
            </div>
          </div>

          {isLoading ? (
            <div className="py-16 text-center space-y-3">
              <Loader2 className="w-8 h-8 animate-spin text-primary mx-auto" />
              <p className="text-sm font-medium text-gray-600">
                {isAr ? "جاري تجميع البيانات المالية..." : "Agrégation des flux financiers..."}
              </p>
            </div>
          ) : !reportData ? (
            <div className="p-6 text-center text-gray-500">
              <AlertCircle className="w-8 h-8 text-rose-500 mx-auto mb-2" />
              <p className="text-sm">{isAr ? "تعذر تحميل البيانات" : "Impossible de charger les données financières."}</p>
            </div>
          ) : (
            <>
              {/* Selective Checkboxes for the 5 Streams */}
              <div className="space-y-3">
                <p className="text-xs font-bold text-gray-700 uppercase tracking-wider flex items-center justify-between">
                  <span>{isAr ? "التدفقات المالية الخمسة (حدد ما تريد تضمينه):" : "Les 5 Rubriques Financières (Cochez pour inclure) :"}</span>
                  <span className="text-primary font-normal normal-case">
                    {isAr ? "معاينة فورية للمبالغ" : "Aperçu en direct"}
                  </span>
                </p>

                {/* 1. Formation Incomes */}
                <label className={`flex items-start gap-3.5 p-3.5 rounded-xl border transition-all cursor-pointer ${
                  includeFormationIncomes
                    ? "bg-rose-50/60 border-rose-300 ring-1 ring-rose-300/40"
                    : "bg-gray-50/60 border-gray-200 hover:bg-gray-50"
                }`}>
                  <input
                    type="checkbox"
                    checked={includeFormationIncomes}
                    onChange={(e) => setIncludeFormationIncomes(e.target.checked)}
                    className="mt-1 h-4 w-4 rounded border-gray-300 text-rose-600 focus:ring-rose-500"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                        <Layers className="w-4 h-4 text-rose-600" />
                        {isAr ? "1. مداخيل التكوينات والورشات (Formation Incomes)" : "1. Revenus des Formations & Dawarat"}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-mono font-bold text-rose-700" dir="ltr">
                          {formatDZD(reportData.formationIncomes.total)}
                        </span>
                        {onOpenTransferModal && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              onOpenTransferModal("FORMATION_INCOMES", selectedBranchId);
                            }}
                            className="text-[10px] bg-rose-600 text-white font-semibold px-2 py-0.5 rounded hover:bg-rose-700 cursor-pointer flex items-center gap-1 shadow-xs"
                          >
                            <ArrowRightLeft className="w-3 h-3" />
                            {isAr ? "تحويل" : "Transférer"}
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="text-xs text-gray-500 mt-0.5">
                      {isAr
                        ? `${reportData.formationIncomes.vouchersCount} وصل قبض | المحصّل: ${formatDZD(reportData.formationIncomes.collected)}`
                        : `${reportData.formationIncomes.vouchersCount} reçus | Collecté : ${formatDZD(reportData.formationIncomes.collected)}`}
                      {reportData.formationIncomes.transfersOut > 0 && (
                        <span className="text-amber-700 font-semibold ms-1.5">
                          | {isAr ? "محوّل:" : "Transféré :"} -{formatDZD(reportData.formationIncomes.transfersOut)}
                        </span>
                      )}
                      {reportData.formationIncomes.transfersIn > 0 && (
                        <span className="text-emerald-700 font-semibold ms-1.5">
                          | {isAr ? "وارد:" : "Reçu :"} +{formatDZD(reportData.formationIncomes.transfersIn)}
                        </span>
                      )}
                    </p>
                  </div>
                </label>

                {/* 2. Inscription Fees */}
                <label className={`flex items-start gap-3.5 p-3.5 rounded-xl border transition-all cursor-pointer ${
                  includeInscriptionFees
                    ? "bg-emerald-50/60 border-emerald-300 ring-1 ring-emerald-300/40"
                    : "bg-gray-50/60 border-gray-200 hover:bg-gray-50"
                }`}>
                  <input
                    type="checkbox"
                    checked={includeInscriptionFees}
                    onChange={(e) => setIncludeInscriptionFees(e.target.checked)}
                    className="mt-1 h-4 w-4 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                        <GraduationCap className="w-4 h-4 text-emerald-600" />
                        {isAr ? "2. حقوق التسجيل وإعادة التسجيل (Inscription Fees)" : "2. Frais d'Inscription & Réinscriptions"}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-mono font-bold text-emerald-700" dir="ltr">
                          {formatDZD(reportData.inscriptionFees.total)}
                        </span>
                        {onOpenTransferModal && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              onOpenTransferModal("INSCRIPTION_FEES", selectedBranchId);
                            }}
                            className="text-[10px] bg-emerald-600 text-white font-semibold px-2 py-0.5 rounded hover:bg-emerald-700 cursor-pointer flex items-center gap-1 shadow-xs"
                          >
                            <ArrowRightLeft className="w-3 h-3" />
                            {isAr ? "تحويل" : "Transférer"}
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="text-xs text-gray-500 mt-0.5">
                      {isAr
                        ? `${reportData.inscriptionFees.vouchersCount} تسجيل | المحصّل: ${formatDZD(reportData.inscriptionFees.collected)}`
                        : `${reportData.inscriptionFees.vouchersCount} inscriptions | Collecté : ${formatDZD(reportData.inscriptionFees.collected)}`}
                      {reportData.inscriptionFees.outcomesDeducted > 0 && (
                        <span className="text-danger font-semibold ms-1.5">
                          | {isAr ? "مصاريف:" : "Dépenses :"} -{formatDZD(reportData.inscriptionFees.outcomesDeducted)}
                        </span>
                      )}
                      {reportData.inscriptionFees.transfersOut > 0 && (
                        <span className="text-amber-700 font-semibold ms-1.5">
                          | {isAr ? "محوّل:" : "Transféré :"} -{formatDZD(reportData.inscriptionFees.transfersOut)}
                        </span>
                      )}
                      {reportData.inscriptionFees.transfersIn > 0 && (
                        <span className="text-emerald-700 font-semibold ms-1.5">
                          | {isAr ? "وارد:" : "Reçu :"} +{formatDZD(reportData.inscriptionFees.transfersIn)}
                        </span>
                      )}
                    </p>
                  </div>
                </label>

                {/* 3. Caisse Noire */}
                <label className={`flex items-start gap-3.5 p-3.5 rounded-xl border transition-all cursor-pointer ${
                  includeCaisseNoire
                    ? "bg-slate-100 border-slate-300 ring-1 ring-slate-300/40"
                    : "bg-gray-50/60 border-gray-200 hover:bg-gray-50"
                }`}>
                  <input
                    type="checkbox"
                    checked={includeCaisseNoire}
                    onChange={(e) => setIncludeCaisseNoire(e.target.checked)}
                    className="mt-1 h-4 w-4 rounded border-gray-300 text-slate-800 focus:ring-slate-700"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                        <Wallet className="w-4 h-4 text-slate-800" />
                        {isAr ? "3. الصندوق الأسود (الرصيد الفعلي وحركة الفترة)" : "3. Caisse Noire (Solde Réel & Mouvements)"}
                      </span>
                      <span className="text-xs font-mono font-bold text-slate-800" dir="ltr">
                        {isAr ? `الرصيد إلى ${dateTo}: ` : `Solde au ${dateTo} : `}
                        {formatDZD(reportData.caisseNoire.endingBalance)}
                      </span>
                    </div>
                    <p className="text-xs text-gray-500 mt-0.5">
                      {reportData.caisseNoire.initialBalance !== 0 && (
                        <span className="font-semibold text-slate-700 me-1.5">
                          {isAr
                            ? `مرحل: ${formatDZD(reportData.caisseNoire.initialBalance)} |`
                            : `Report : ${formatDZD(reportData.caisseNoire.initialBalance)} |`}
                        </span>
                      )}
                      {isAr
                        ? `إيداعات: +${formatDZD(reportData.caisseNoire.totalDeposited)} | سحوبات: -${formatDZD(reportData.caisseNoire.totalWithdrawn)} (${reportData.caisseNoire.transactions.length} عملية)`
                        : `Dépôts : +${formatDZD(reportData.caisseNoire.totalDeposited)} | Retraits : -${formatDZD(reportData.caisseNoire.totalWithdrawn)} (${reportData.caisseNoire.transactions.length} op.)`}
                    </p>
                  </div>
                </label>

                {/* 4. Photocopy Deductions */}
                <label className={`flex items-start gap-3.5 p-3.5 rounded-xl border transition-all cursor-pointer ${
                  includePhotocopyDeductions
                    ? "bg-amber-50/60 border-amber-300 ring-1 ring-amber-300/40"
                    : "bg-gray-50/60 border-gray-200 hover:bg-gray-50"
                }`}>
                  <input
                    type="checkbox"
                    checked={includePhotocopyDeductions}
                    onChange={(e) => setIncludePhotocopyDeductions(e.target.checked)}
                    className="mt-1 h-4 w-4 rounded border-gray-300 text-amber-600 focus:ring-amber-500"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                        <Copy className="w-4 h-4 text-amber-600" />
                        {isAr ? "4. اقتطاعات تصوير المستندات من الأساتذة (Photocopy Deductions)" : "4. Déductions Photocopies Enseignants (Récupérées)"}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-mono font-bold text-amber-800" dir="ltr">
                          {formatDZD(reportData.photocopyDeductions.totalAmount)}
                        </span>
                        {onOpenTransferModal && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              onOpenTransferModal("PHOTOCOPY_DEDUCTIONS", selectedBranchId);
                            }}
                            className="text-[10px] bg-amber-600 text-white font-semibold px-2 py-0.5 rounded hover:bg-amber-700 cursor-pointer flex items-center gap-1 shadow-xs"
                          >
                            <ArrowRightLeft className="w-3 h-3" />
                            {isAr ? "تحويل" : "Transférer"}
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="text-xs text-gray-500 mt-0.5">
                      {isAr
                        ? `${reportData.photocopyDeductions.totalPages} صفحة (${reportData.photocopyDeductions.teachersCount} أستاذ) | المقتطع من الرواتب: ${formatDZD(reportData.photocopyDeductions.collected)}`
                        : `${reportData.photocopyDeductions.totalPages} pages (${reportData.photocopyDeductions.teachersCount} ens.) | Récupéré sur paie : ${formatDZD(reportData.photocopyDeductions.collected)}`}
                      {reportData.photocopyDeductions.chargedAmount > 0 &&
                        Math.abs(reportData.photocopyDeductions.chargedAmount - reportData.photocopyDeductions.collected) > 0.5 && (
                          <span className="text-slate-600 ms-1.5">
                            | {isAr ? "مسجل:" : "Charges saisies :"} {formatDZD(reportData.photocopyDeductions.chargedAmount)}
                          </span>
                        )}
                      {reportData.photocopyDeductions.transfersOut > 0 && (
                        <span className="text-amber-800 font-semibold ms-1.5">
                          | {isAr ? "محوّل:" : "Transféré :"} -{formatDZD(reportData.photocopyDeductions.transfersOut)}
                        </span>
                      )}
                      {reportData.photocopyDeductions.transfersIn > 0 && (
                        <span className="text-emerald-700 font-semibold ms-1.5">
                          | {isAr ? "وارد:" : "Reçu :"} +{formatDZD(reportData.photocopyDeductions.transfersIn)}
                        </span>
                      )}
                    </p>
                  </div>
                </label>

                {/* 5. All Books (Formation + Regular Split) */}
                <label className={`flex items-start gap-3.5 p-3.5 rounded-xl border transition-all cursor-pointer ${
                  includeFormationBooks
                    ? "bg-indigo-50/60 border-indigo-300 ring-1 ring-indigo-300/40"
                    : "bg-gray-50/60 border-gray-200 hover:bg-gray-50"
                }`}>
                  <input
                    type="checkbox"
                    checked={includeFormationBooks}
                    onChange={(e) => setIncludeFormationBooks(e.target.checked)}
                    className="mt-1 h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                        <BookOpen className="w-4 h-4 text-indigo-600" />
                        {isAr ? "5. مبيعات الكتب والكتيبات (تكوين + عادي)" : "5. Ventes de Livres & Manuels (Formation + Réguliers)"}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-mono font-bold text-indigo-700" dir="ltr">
                          {formatDZD(reportData.formationBooks.totalAmount)}
                        </span>
                        {onOpenTransferModal && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              onOpenTransferModal("FORMATION_BOOKS", selectedBranchId);
                            }}
                            className="text-[10px] bg-indigo-600 text-white font-semibold px-2 py-0.5 rounded hover:bg-indigo-700 cursor-pointer flex items-center gap-1 shadow-xs"
                          >
                            <ArrowRightLeft className="w-3 h-3" />
                            {isAr ? "تحويل" : "Transférer"}
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="text-xs text-gray-500 mt-0.5">
                      {isAr
                        ? `كتب التكوين (للمدرسة): ${formatDZD(reportData.formationBooks.formationTotalAmount)} (${reportData.formationBooks.formationTotalCopies}) | كتب الأساتذة (100% للأستاذ): ${formatDZD(reportData.formationBooks.regularTotalAmount)} (${reportData.formationBooks.regularTotalCopies})`
                        : `Formation (part école) : ${formatDZD(reportData.formationBooks.formationTotalAmount)} (${reportData.formationBooks.formationTotalCopies} ex.) | Réguliers (100% prof) : ${formatDZD(reportData.formationBooks.regularTotalAmount)} (${reportData.formationBooks.regularTotalCopies} ex.)`}
                      {reportData.formationBooks.transfersOut > 0 && (
                        <span className="text-amber-700 font-semibold ms-1.5">
                          | {isAr ? "محوّل:" : "Transféré :"} -{formatDZD(reportData.formationBooks.transfersOut)}
                        </span>
                      )}
                      {reportData.formationBooks.transfersIn > 0 && (
                        <span className="text-emerald-700 font-semibold ms-1.5">
                          | {isAr ? "وارد:" : "Reçu :"} +{formatDZD(reportData.formationBooks.transfersIn)}
                        </span>
                      )}
                    </p>
                  </div>
                </label>
              </div>

              {/* Dynamic Grand Total Card */}
              <div className="bg-slate-900 text-white rounded-xl p-4 flex items-center justify-between">
                <div>
                  <p className="text-[11px] text-slate-400 uppercase font-semibold">
                    {isAr ? "إجمالي التدفقات المالية المحددة :" : "Total Consolidé des Flux Sélectionnés :"}
                  </p>
                  <p
                    className={`text-2xl font-black font-mono mt-0.5 ${
                      selectedGrandTotal < 0 ? "text-rose-400" : "text-emerald-400"
                    }`}
                    dir="ltr"
                  >
                    {formatSignedDZD(selectedGrandTotal)}
                  </p>
                </div>
                {includeCaisseNoire && (
                  <div className="text-right">
                    <p className="text-[10px] text-slate-400">
                      {isAr ? `الرصيد الفعلي للصندوق الأسود (إلى ${dateTo}):` : `Solde Réel Caisse Noire (au ${dateTo}) :`}
                    </p>
                    <p
                      className={`text-base font-bold font-mono ${
                        reportData.caisseNoire.endingBalance < 0 ? "text-rose-300" : "text-slate-200"
                      }`}
                      dir="ltr"
                    >
                      {formatDZD(reportData.caisseNoire.endingBalance)}
                    </p>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-4 bg-gray-50 border-t border-gray-200 flex items-center justify-between gap-3">
          <Button variant="outline" size="sm" onClick={onClose} className="cursor-pointer">
            {isAr ? "إلغاء" : "Annuler"}
          </Button>

          <Button
            variant="primary"
            size="md"
            onClick={handlePrint}
            disabled={isLoading || !reportData}
            leftIcon={<Printer className="w-4 h-4" />}
            className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
          >
            {isAr ? "استخراج وطباعة التقرير الشامل" : "Générer & Imprimer le Rapport Global"}
          </Button>
        </div>
      </div>

      {/* Popup-Blocker Fallback Preview Modal */}
      {previewHtml && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs">
          <div className="w-full max-w-5xl h-[90vh] bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col">
            <div className="px-5 py-3 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-sm">
                {isAr ? "معاينة التقرير المالي الشامل" : "Aperçu du Rapport Financier Global"}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const blob = new Blob([previewHtml.downloadHtml], { type: "text/html;charset=utf-8" });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = `rapport-financier-global-${dateFrom}_${dateTo}.html`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{isAr ? "تحميل (.html)" : "Télécharger"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const blob = new Blob([previewHtml.downloadHtml], { type: "text/html;charset=utf-8" });
                    window.open(URL.createObjectURL(blob), "_blank");
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white/15 hover:bg-white/25 text-white cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>{isAr ? "نافذة جديدة" : "Nouvel onglet"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const cw = previewIframeRef.current?.contentWindow;
                    if (cw) {
                      cw.focus();
                      cw.print();
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{isAr ? "طباعة / PDF" : "Imprimer / PDF"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewHtml(null)}
                  className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/15 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <iframe
              ref={previewIframeRef}
              srcDoc={previewHtml.iframeHtml}
              title="Aperçu Rapport Financier Global"
              className="flex-1 w-full bg-white border-0"
            />
          </div>
        </div>
      )}
    </div>
  );
}
