"use client";

import { useState, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations, useLocale } from "next-intl";
import { RevenueSummary } from "@/lib/revenue";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { BookOpen, ExternalLink } from "lucide-react";
import BooksFinanceModal from "@/components/finance/BooksFinanceModal";

interface RevenueSummaryCardsProps {
  summary: RevenueSummary;
  dateFrom?: string;
  dateTo?: string;
  selectedBranchId?: number | "all";
}

export default function RevenueSummaryCards({
  summary,
  dateFrom,
  dateTo,
  selectedBranchId = "all",
}: RevenueSummaryCardsProps) {
  const t = useTranslations("finance");
  const locale = useLocale();
  const searchParams = useSearchParams();

  const [isBooksModalOpen, setIsBooksModalOpen] = useState(false);

  useEffect(() => {
    if (searchParams?.get("view") === "books") {
      setIsBooksModalOpen(true);
    }
  }, [searchParams]);

  const numLocale = locale === "ar" ? "ar-DZ" : "fr-DZ";
  const currencyUnit = locale === "ar" ? "دج" : "DZD";

  const formatDZD = (num: number) =>
    `${Number(num || 0).toLocaleString(numLocale)} ${currencyUnit}`;

  const renderAdaptiveDzd = (amount: number, sign: "+" | "-" | "", colorClass: string) => {
    const numStr = `${sign}${Number(amount || 0).toLocaleString(numLocale)}`;
    const len = numStr.length;
    const sizeClass =
      len >= 13
        ? "text-sm sm:text-lg"
        : len >= 10
        ? "text-base sm:text-xl"
        : "text-base sm:text-2xl";
    return (
      <div className="min-w-0 max-w-full">
        <span
          dir="ltr"
          className={`inline-flex flex-wrap items-baseline gap-x-1 gap-y-0.5 leading-tight max-w-full tabular-nums ${colorClass}`}
        >
          <span className={`${sizeClass} font-bold font-mono whitespace-nowrap`}>{numStr}</span>
          <span className="text-[10px] sm:text-xs font-semibold opacity-80 whitespace-nowrap">{currencyUnit}</span>
        </span>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Top 5 High-Level KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5 gap-3 sm:gap-4">
        {/* Gross Revenue Card */}
        <Card className="border-border/80 shadow-xs p-3.5 sm:p-5 flex flex-col justify-between bg-surface min-w-0 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
            <span className="text-[11px] sm:text-xs font-semibold text-muted leading-snug">{t("grossRevenueCardTitle")}</span>
            <Badge variant="success" size="sm" withDot className="hidden sm:inline-flex shrink-0">
              {t("totalFeesBadge")}
            </Badge>
          </div>
          <div className="mt-3 sm:mt-4 min-w-0">
            {renderAdaptiveDzd(summary.grossRevenue, "+", "text-success-text")}
          </div>
        </Card>

        {/* Refunds Card */}
        <Card className="border-danger-soft/60 shadow-xs p-3.5 sm:p-5 flex flex-col justify-between bg-danger-light/30 min-w-0 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
            <span className="text-[11px] sm:text-xs font-bold text-danger-text leading-snug">{t("refundsCardTitle")}</span>
            <Badge variant="danger" size="sm" withDot className="hidden sm:inline-flex shrink-0">
              {t("refundsSeparateBadge")}
            </Badge>
          </div>
          <div className="mt-3 sm:mt-4 min-w-0">
            {renderAdaptiveDzd(summary.refunds, summary.refunds > 0 ? "-" : "", "text-danger")}
          </div>
        </Card>

        {/* Confirmed Missing (Manque) Card */}
        <Card className={`border-border/80 shadow-xs p-3.5 sm:p-5 flex flex-col justify-between min-w-0 overflow-hidden ${
          summary.missing > 0 ? "bg-danger-light/25 border-danger-soft/80" : "bg-surface"
        }`}>
          <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
            <span className="text-[11px] sm:text-xs font-bold text-danger-text leading-snug">{t("missingCardTitle")}</span>
            <Badge variant="danger" size="sm" withDot className="hidden sm:inline-flex shrink-0">
              {t("missingCardBadge")}
            </Badge>
          </div>
          <div className="mt-3 sm:mt-4 min-w-0">
            {renderAdaptiveDzd(summary.missing, summary.missing > 0 ? "-" : "", "text-danger")}
          </div>
        </Card>

        {/* Confirmed Surplus (Excédent) Card */}
        <Card className={`border-border/80 shadow-xs p-3.5 sm:p-5 flex flex-col justify-between min-w-0 overflow-hidden ${
          summary.surplus > 0 ? "bg-success-light/25 border-success-soft/80" : "bg-surface"
        }`}>
          <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
            <span className="text-[11px] sm:text-xs font-bold text-success-text leading-snug">{t("surplusCardTitle")}</span>
            <Badge variant="success" size="sm" withDot className="hidden sm:inline-flex shrink-0">
              {t("surplusCardBadge")}
            </Badge>
          </div>
          <div className="mt-3 sm:mt-4 min-w-0">
            {renderAdaptiveDzd(summary.surplus, summary.surplus > 0 ? "+" : "", "text-success-text")}
          </div>
        </Card>

        {/* Net Revenue Card */}
        <Card className="border-primary-soft/60 shadow-xs p-3.5 sm:p-5 flex flex-col justify-between bg-primary-light/30 min-w-0 overflow-hidden col-span-2 lg:col-span-2 2xl:col-span-1">
          <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
            <span className="text-[11px] sm:text-xs font-bold text-primary-hover leading-snug">{t("netRevenueCardTitle")}</span>
            <Badge variant="primary" size="sm" withDot className="shrink-0">
              {t("actualCashboxBadge")}
            </Badge>
          </div>
          <div className="mt-3 sm:mt-4 min-w-0">
            {renderAdaptiveDzd(summary.netRevenue, "+", "text-primary")}
          </div>
        </Card>
      </div>

      {/* Breakdown by Voucher Types */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {/* Tuition */}
        <Card className="border-border/80 shadow-xs p-3.5 sm:p-4 bg-surface min-w-0 overflow-hidden">
          <div className="flex items-center justify-between gap-2 text-[11px] sm:text-xs text-muted font-medium">
            <span className="leading-snug">{t("tuitionFee")}</span>
            <span className="w-2 h-2 rounded-full bg-primary shrink-0"></span>
          </div>
          <p className="text-base sm:text-card-title font-bold text-gray-900 mt-2 font-mono break-words leading-tight tabular-nums" dir="ltr">{formatDZD(summary.tuition)}</p>
        </Card>

        {/* Inscription */}
        <Card className="border-border/80 shadow-xs p-3.5 sm:p-4 bg-surface min-w-0 overflow-hidden">
          <div className="flex items-center justify-between gap-2 text-[11px] sm:text-xs text-muted font-medium">
            <span className="leading-snug">{t("inscriptionFeeLabel")}</span>
            <span className="w-2 h-2 rounded-full bg-success shrink-0"></span>
          </div>
          <p className="text-base sm:text-card-title font-bold text-gray-900 mt-2 font-mono break-words leading-tight tabular-nums" dir="ltr">{formatDZD(summary.inscription)}</p>
        </Card>

        {/* Books (Clickable with detailed overview) */}
        <Card
          onClick={() => setIsBooksModalOpen(true)}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setIsBooksModalOpen(true);
            }
          }}
          className="border-border/80 shadow-xs p-3.5 sm:p-4 bg-surface hover:border-primary/60 hover:shadow-md cursor-pointer transition-all duration-200 group relative overflow-hidden min-w-0 focus:outline-hidden focus:ring-2 focus:ring-primary/40"
        >
          <div className="flex items-center justify-between gap-1.5 text-[11px] sm:text-xs text-muted font-medium">
            <div className="flex items-center gap-1.5 group-hover:text-primary transition-colors min-w-0">
              <BookOpen className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-accent group-hover:scale-110 transition-transform shrink-0" />
              <span className="font-semibold text-[11px] sm:text-sm leading-snug truncate">{t("bookFee")}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="hidden sm:inline text-xs font-semibold text-primary opacity-0 group-hover:opacity-100 transition-opacity bg-primary/10 px-2 py-0.5 rounded-md">
                {locale === "ar" ? "اضغط للتفاصيل" : "Cliquer pour détails"}
              </span>
              <span className="w-2 h-2 sm:w-2.5 sm:h-2.5 rounded-full bg-accent"></span>
            </div>
          </div>
          <p className="text-base sm:text-card-title font-bold text-gray-900 mt-2 font-mono break-words leading-tight tabular-nums group-hover:text-primary transition-colors" dir="ltr">
            {formatDZD(summary.book)}
          </p>
          <div className="flex items-center justify-end mt-0.5">
            <ExternalLink className="w-3.5 h-3.5 text-muted group-hover:text-primary transition-colors shrink-0" />
          </div>
        </Card>

        {/* Dawarat / Formations */}
        <Card className="border-border/80 shadow-xs p-3.5 sm:p-4 bg-surface min-w-0 overflow-hidden">
          <div className="flex items-center justify-between gap-2 text-[11px] sm:text-xs text-muted font-medium">
            <span className="leading-snug">{t("dawaratFormationFee")}</span>
            <span className="w-2 h-2 rounded-full bg-rose-500 shrink-0"></span>
          </div>
          <p className="text-base sm:text-card-title font-bold text-gray-900 mt-2 font-mono break-words leading-tight tabular-nums" dir="ltr">{formatDZD(summary.atelierFormation)}</p>
        </Card>
      </div>

      {/* Books Finance Detail Modal */}
      {isBooksModalOpen && (
        <BooksFinanceModal
          isOpen={isBooksModalOpen}
          onClose={() => setIsBooksModalOpen(false)}
          dateFrom={dateFrom}
          dateTo={dateTo}
          initialBranchId={selectedBranchId === "all" ? "all" : String(selectedBranchId)}
          locale={locale}
        />
      )}
    </div>
  );
}
