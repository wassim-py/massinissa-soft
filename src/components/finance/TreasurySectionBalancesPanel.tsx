"use client";

import React, { useState } from "react";
import {
  ArrowRightLeft,
  ChevronDown,
  ChevronUp,
  Wallet,
  Landmark,
  GraduationCap,
  Layers,
  BookOpen,
  Copy,
  ArrowDownLeft,
  ArrowUpRight,
} from "lucide-react";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import type { SectionBalanceSummary } from "@/lib/financeTreasury";
import { getFinanceSectionMeta, type FinanceSectionId } from "@/lib/financeConstants";
import SectionTransferModal from "./SectionTransferModal";

interface TreasurySectionBalancesPanelProps {
  sections: SectionBalanceSummary[];
  branches: Array<{ id: number; name: string }>;
  selectedBranchId: number | "all";
  dateFrom: string;
  dateTo: string;
  totalTransferredBetweenSections: number;
  locale?: string;
}

export default function TreasurySectionBalancesPanel({
  sections,
  branches,
  selectedBranchId,
  dateFrom,
  dateTo,
  totalTransferredBetweenSections,
  locale = "fr",
}: TreasurySectionBalancesPanelProps) {
  const isAr = locale === "ar";
  const numLocale = isAr ? "ar-DZ" : "fr-DZ";
  const currency = isAr ? "دج" : "DZD";

  const [isExpanded, setIsExpanded] = useState(true);
  const [transferModalSection, setTransferModalSection] = useState<FinanceSectionId | null>(null);

  const formatDZD = (n: number) => `${Math.round(n).toLocaleString(numLocale)} ${currency}`;

  const getSectionIcon = (id: FinanceSectionId) => {
    switch (id) {
      case "GENERAL_TREASURY":
        return <Landmark className="w-4 h-4 text-sky-700" />;
      case "INSCRIPTION_FEES":
        return <GraduationCap className="w-4 h-4 text-emerald-700" />;
      case "FORMATION_INCOMES":
        return <Layers className="w-4 h-4 text-rose-700" />;
      case "FORMATION_BOOKS":
        return <BookOpen className="w-4 h-4 text-indigo-700" />;
      case "PHOTOCOPY_DEDUCTIONS":
        return <Copy className="w-4 h-4 text-amber-700" />;
      case "CAISSE_NOIRE":
      default:
        return <Wallet className="w-4 h-4 text-slate-800" />;
    }
  };

  const periodLabel = dateFrom === dateTo ? dateFrom : `${dateFrom} → ${dateTo}`;

  return (
    <Card className="border-border/80 shadow-xs bg-surface overflow-hidden">
      {/* Header Bar */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => setIsExpanded((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setIsExpanded((v) => !v);
          }
        }}
        className="px-5 py-3.5 bg-surface-subtle/60 border-b border-border/70 flex flex-wrap items-center justify-between gap-3 cursor-pointer hover:bg-surface-subtle transition-colors"
      >
        <div className="flex items-center gap-2.5 flex-wrap">
          <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
            <Landmark className="w-4 h-4" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-bold text-gray-900">
                {isAr
                  ? "أرصدة الأقسام والخزينة (بعد التحويلات والاقتطاعات)"
                  : "Trésorerie & Soldes par Section (après transferts & sorties)"}
              </h2>
              <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full bg-white border border-border text-slate-700">
                {periodLabel}
              </span>
              {totalTransferredBetweenSections > 0 && (
                <Badge variant="warning" size="sm">
                  {isAr ? "تحويلات الفترة:" : "Transferts période :"}{" "}
                  {formatDZD(totalTransferredBetweenSections)}
                </Badge>
              )}
            </div>
            <p className="text-[11px] text-muted mt-0.5">
              {isAr
                ? "يعرض الصافي المتبقي في كل قسم بعد خصم التحويلات الصادرة والمصاريف الممولة منه"
                : "Solde net disponible de chaque section après déduction des transferts sortants et dépenses imputées"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setTransferModalSection("INSCRIPTION_FEES");
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-50 hover:bg-amber-100 text-amber-950 border border-amber-200 transition-colors cursor-pointer"
          >
            <ArrowRightLeft className="w-3.5 h-3.5 text-amber-700" />
            <span>{isAr ? "تحويل أموال" : "Transférer"}</span>
          </button>
          <span className="p-1.5 rounded-lg text-muted hover:text-gray-900">
            {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </span>
        </div>
      </div>

      {/* 6 Section Balance Cards */}
      {isExpanded && (
        <div className="p-4 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {sections.map((sec) => {
            const meta = getFinanceSectionMeta(sec.id, locale);
            const hasAdjustments =
              sec.outcomesDeducted > 0 ||
              sec.transfersOut > 0 ||
              sec.transfersIn > 0 ||
              (sec.details?.photocopyCarveOut || 0) > 0 ||
              (sec.details?.openingBalance || 0) !== 0;

            return (
              <div
                key={sec.id}
                className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 transition-all bg-white hover:shadow-xs ${
                  sec.netBalance < 0 ? "border-danger-soft bg-danger-light/10" : "border-border/80"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <div
                      className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${meta.accentClass}`}
                    >
                      {getSectionIcon(sec.id)}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-gray-900 truncate" title={meta.label}>
                        {meta.shortLabel}
                      </p>
                      <p className="text-[10px] text-muted">
                        {sec.id === "CAISSE_NOIRE"
                          ? isAr
                            ? `الرصيد التراكمي إلى ${dateTo}`
                            : `Solde cumulé au ${dateTo}`
                          : sec.id === "FORMATION_BOOKS"
                            ? isAr
                              ? "كتب التكوين فقط (صافي المدرسة)"
                              : "Livres Formation (part école)"
                            : sec.id === "PHOTOCOPY_DEDUCTIONS"
                              ? isAr
                                ? "المقتطع فعلياً من الرواتب"
                                : "Récupéré sur paies confirmées"
                              : isAr
                                ? "الصافي المتبقي"
                                : "Solde net disponible"}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setTransferModalSection(sec.id)}
                    title={
                      isAr
                        ? `تحويل من ${meta.shortLabel}`
                        : `Transférer depuis ${meta.shortLabel}`
                    }
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-semibold bg-surface-subtle hover:bg-amber-50 text-slate-700 hover:text-amber-900 border border-border hover:border-amber-300 transition-colors cursor-pointer shrink-0"
                  >
                    <ArrowRightLeft className="w-3 h-3" />
                    <span>{isAr ? "تحويل" : "Transférer"}</span>
                  </button>
                </div>

                {/* Net Balance */}
                <div
                  dir="ltr"
                  className={`text-lg font-black font-mono tabular-nums leading-tight ${
                    sec.netBalance < 0
                      ? "text-danger"
                      : sec.netBalance > 0
                        ? "text-gray-900"
                        : "text-muted"
                  }`}
                >
                  {formatDZD(sec.netBalance)}
                </div>

                {/* Detailed Breakdown Lines */}
                <div className="pt-2 border-t border-border/60 space-y-1 text-[11px]">
                  {sec.id === "CAISSE_NOIRE" &&
                    sec.details?.openingBalance !== undefined &&
                    sec.details.openingBalance !== 0 && (
                      <div className="flex items-center justify-between text-slate-600">
                        <span>
                          {isAr ? `الرصيد المرحل (قبل ${dateFrom}):` : `Report antérieur (< ${dateFrom}) :`}
                        </span>
                        <span className="font-mono font-semibold text-slate-800" dir="ltr">
                          {formatDZD(sec.details.openingBalance)}
                        </span>
                      </div>
                    )}

                  <div className="flex items-center justify-between text-muted">
                    <span>
                      {sec.id === "CAISSE_NOIRE"
                        ? isAr
                          ? "إيداعات يدوية (الفترة):"
                          : "Dépôts manuels (période) :"
                        : sec.id === "FORMATION_BOOKS"
                          ? isAr
                            ? "مبيعات كتب التكوين:"
                            : "Livres Formation (période) :"
                          : sec.id === "PHOTOCOPY_DEDUCTIONS"
                            ? isAr
                              ? "المقتطع من الرواتب:"
                              : "Récupéré sur paie :"
                            : isAr
                              ? "المحصل في الفترة:"
                              : "Collecté (période) :"}
                    </span>
                    <span className="font-mono font-semibold text-gray-800" dir="ltr">
                      {formatDZD(sec.grossCollected)}
                    </span>
                  </div>

                  {sec.id === "GENERAL_TREASURY" &&
                    (sec.details?.photocopyCarveOut || 0) > 0 && (
                      <div className="flex items-center justify-between text-amber-800">
                        <span>
                          {isAr ? "اقتطاعات تصوير معزولة:" : "Photocopies isolées (paie) :"}
                        </span>
                        <span className="font-mono font-semibold" dir="ltr">
                          - {formatDZD(sec.details!.photocopyCarveOut!)}
                        </span>
                      </div>
                    )}

                  {sec.id === "FORMATION_BOOKS" &&
                    (sec.details?.regularBooks || 0) > 0 && (
                      <div className="flex items-center justify-between text-[10px] text-slate-600 bg-slate-50 px-1.5 py-0.5 rounded border border-slate-200/70">
                        <span>
                          {isAr ? "كتب الأساتذة (100% للأستاذ):" : "Manuels ens. (100% prof, hors part école) :"}
                        </span>
                        <strong className="font-mono" dir="ltr">
                          {formatDZD(sec.details!.regularBooks!)}
                        </strong>
                      </div>
                    )}

                  {sec.id === "PHOTOCOPY_DEDUCTIONS" &&
                    (sec.details?.pendingPhotocopyCharges || 0) > 0 &&
                    Math.abs((sec.details?.pendingPhotocopyCharges || 0) - sec.grossCollected) > 0.5 && (
                      <div className="flex items-center justify-between text-[10px] text-amber-800 bg-amber-50/60 px-1.5 py-0.5 rounded border border-amber-200/70">
                        <span>
                          {isAr ? "فواتير تصوير مسجلة (قيد التسوية):" : "Charges saisies période (à recouvrer) :"}
                        </span>
                        <strong className="font-mono" dir="ltr">
                          {formatDZD(sec.details!.pendingPhotocopyCharges!)}
                        </strong>
                      </div>
                    )}

                  {sec.outcomesDeducted > 0 && (
                    <div className="flex items-center justify-between text-danger">
                      <span>
                        {sec.id === "CAISSE_NOIRE"
                          ? isAr
                            ? "سحوبات ومصاريف:"
                            : "Retraits & dépenses :"
                          : isAr
                            ? "مصاريف مخصومة:"
                            : "Dépenses imputées :"}
                      </span>
                      <span className="font-mono font-bold" dir="ltr">
                        - {formatDZD(sec.outcomesDeducted)}
                      </span>
                    </div>
                  )}

                  {sec.transfersOut > 0 && (
                    <div className="flex items-center justify-between text-amber-800">
                      <span className="inline-flex items-center gap-1">
                        <ArrowUpRight className="w-3 h-3" />
                        {isAr ? "تحويلات صادرة:" : "Transféré (sortie) :"}
                      </span>
                      <span className="font-mono font-bold" dir="ltr">
                        - {formatDZD(sec.transfersOut)}
                      </span>
                    </div>
                  )}

                  {sec.transfersIn > 0 && (
                    <div className="flex items-center justify-between text-emerald-700">
                      <span className="inline-flex items-center gap-1">
                        <ArrowDownLeft className="w-3 h-3" />
                        {isAr ? "تحويلات واردة:" : "Reçu (transfert) :"}
                      </span>
                      <span className="font-mono font-bold" dir="ltr">
                        + {formatDZD(sec.transfersIn)}
                      </span>
                    </div>
                  )}

                  {!hasAdjustments && (
                    <div className="text-[10px] text-muted/80 italic">
                      {isAr ? "لا توجد تحويلات أو خصومات في هذه الفترة" : "Aucun transfert ni déduction sur cette période"}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pre-filled Section Transfer Modal */}
      {transferModalSection && (
        <SectionTransferModal
          isOpen={true}
          onClose={() => setTransferModalSection(null)}
          defaultFromSection={transferModalSection}
          defaultToSection={transferModalSection === "CAISSE_NOIRE" ? "GENERAL_TREASURY" : "CAISSE_NOIRE"}
          defaultBranchId={selectedBranchId === "all" ? "" : String(selectedBranchId)}
          branches={branches}
          locale={locale}
        />
      )}
    </Card>
  );
}
