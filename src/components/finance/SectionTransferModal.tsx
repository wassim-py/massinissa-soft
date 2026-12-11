"use client";

import React, { useState, useEffect } from "react";
import {
  X,
  ArrowRightLeft,
  CheckCircle2,
  Loader2,
  AlertTriangle,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import {
  executeSectionTransferAction,
  getSectionTransferPoolAction,
} from "@/lib/financeActions";
import { FINANCE_SECTIONS, getFinanceSectionMeta } from "@/lib/financeConstants";
import { getAlgiersTodayDateString } from "@/lib/algiersDate";
import { toast } from "react-toastify";
import { useRouter } from "next/navigation";
import { useLocale } from "next-intl";

interface SectionTransferModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultFromSection?: string;
  defaultToSection?: string;
  defaultBranchId?: string;
  branches?: Array<{ id: number; name: string }>;
  locale?: string;
  onTransferSuccess?: () => void;
}

interface SourcePoolState {
  sectionId: string;
  grossCollected: number;
  outcomesDeducted: number;
  photocopyCarveOut: number;
  transfersOut: number;
  transfersIn: number;
  available: number;
}

export default function SectionTransferModal({
  isOpen,
  onClose,
  defaultFromSection = "PHOTOCOPY_DEDUCTIONS",
  defaultToSection = "CAISSE_NOIRE",
  defaultBranchId = "",
  branches = [],
  locale: propLocale,
  onTransferSuccess,
}: SectionTransferModalProps) {
  const router = useRouter();
  const currentLocale = useLocale();
  const locale = propLocale || currentLocale || "fr";
  const isAr = locale === "ar";

  const [fromSection, setFromSection] = useState(defaultFromSection);
  const [toSection, setToSection] = useState(
    defaultFromSection === defaultToSection
      ? defaultFromSection === "CAISSE_NOIRE"
        ? "GENERAL_TREASURY"
        : "CAISSE_NOIRE"
      : defaultToSection
  );
  const [amount, setAmount] = useState<string>("");
  const [date, setDate] = useState<string>(() => getAlgiersTodayDateString());
  const [reason, setReason] = useState<string>("");
  const [branchId, setBranchId] = useState<string>(defaultBranchId);
  const [overrideExceeded, setOverrideExceeded] = useState(false);

  const [isLoadingPool, setIsLoadingPool] = useState(false);
  const [sourcePool, setSourcePool] = useState<SourcePoolState | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Sync defaults when modal opens
  useEffect(() => {
    if (!isOpen) return;
    setFromSection(defaultFromSection);
    setToSection(
      defaultFromSection === defaultToSection
        ? defaultFromSection === "CAISSE_NOIRE"
          ? "GENERAL_TREASURY"
          : "CAISSE_NOIRE"
        : defaultToSection
    );
    setBranchId(defaultBranchId);
    setDate(getAlgiersTodayDateString());
    setOverrideExceeded(false);
  }, [isOpen, defaultFromSection, defaultToSection, defaultBranchId]);

  // Fetch All-Time Cumulative available balance for whichever source section is selected
  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setIsLoadingPool(true);
    setOverrideExceeded(false);

    getSectionTransferPoolAction(
      fromSection,
      branchId ? Number(branchId) : "all"
    )
      .then((res) => {
        if (!active) return;
        setIsLoadingPool(false);
        if (res.success) {
          setSourcePool({
            sectionId: res.sectionId,
            grossCollected: res.grossCollected,
            outcomesDeducted: res.outcomesDeducted,
            photocopyCarveOut: res.details?.photocopyCarveOut || 0,
            transfersOut: res.transfersOut,
            transfersIn: res.transfersIn,
            available: res.available,
          });
        } else {
          setSourcePool(null);
        }
      })
      .catch(() => {
        if (!active) return;
        setIsLoadingPool(false);
        setSourcePool(null);
      });

    return () => {
      active = false;
    };
  }, [isOpen, fromSection, branchId]);

  if (!isOpen) return null;

  const formatDZD = (num: number) =>
    isAr
      ? `${Math.round(num).toLocaleString("ar-DZ")} دج`
      : `${Math.round(num).toLocaleString("fr-DZ")} DZD`;

  const numAmount = Number(amount || 0);
  const isOverBalance =
    !isLoadingPool && sourcePool !== null && numAmount > 0 && numAmount > sourcePool.available;

  const handleFillMaxAvailable = () => {
    if (sourcePool && sourcePool.available > 0) {
      setAmount(String(Math.round(sourcePool.available * 100) / 100));
      setOverrideExceeded(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (isNaN(numAmount) || numAmount <= 0) {
      toast.error(
        isAr
          ? "يرجى إدخال مبلغ صحيح أكبر من 0."
          : "Veuillez saisir un montant valide supérieur à 0."
      );
      return;
    }

    if (fromSection === toSection) {
      toast.error(
        isAr
          ? "لا يمكن التحويل من نفس القسم إلى نفسه."
          : "La section source et destination ne peuvent pas être identiques."
      );
      return;
    }

    if (isOverBalance && !overrideExceeded) {
      toast.warning(
        isAr
          ? "يرجى تأكيد خيار التجاوز لإتمام التحويل بمبلغ يفوق الرصيد المتاح."
          : "Veuillez cocher la confirmation pour transférer un montant supérieur au solde disponible."
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await executeSectionTransferAction({
        fromSection,
        toSection,
        amount: numAmount,
        date,
        reason: reason.trim() || undefined,
        branchId: branchId ? Number(branchId) : null,
      });

      if (res.success) {
        toast.success(res.message);
        router.refresh();
        if (onTransferSuccess) onTransferSuccess();
        onClose();
      } else {
        toast.error(res.message || "Erreur lors du transfert.");
      }
    } catch {
      toast.error(isAr ? "حدث خطأ غير متوقع." : "Une erreur inattendue est survenue.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const fromMeta = getFinanceSectionMeta(fromSection, locale);
  const toMeta = getFinanceSectionMeta(toSection, locale);

  return (
    <div className="fixed inset-0 z-[55] flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
      <div className="relative w-full max-w-xl bg-white rounded-2xl shadow-2xl border border-gray-200 overflow-hidden flex flex-col max-h-[90vh] animate-in fade-in-50 zoom-in-95 duration-200">
        {/* Header */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between border-b border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-primary/20 border border-primary/30 flex items-center justify-center text-primary">
              <ArrowRightLeft className="w-5 h-5 text-emerald-400" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                {isAr ? "تحويل الأموال بين الأقسام المالية" : "Transfert de Fonds Inter-Sections"}
                <Badge variant="primary" size="sm">
                  Direction
                </Badge>
              </h2>
              <p className="text-xs text-slate-300 mt-0.5">
                {isAr
                  ? "يتم خصم المبلغ من القسم المصدر وإضافته تلقائياً إلى القسم الوجهة"
                  : "Le montant est déduit de la section source et crédité à la section destination"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-4">
          {/* Visual Source -> Destination Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
            {/* From Section */}
            <div className="p-3.5 bg-amber-50/70 border border-amber-200 rounded-xl">
              <label className="text-[11px] font-bold text-amber-900 uppercase tracking-wider block mb-1">
                {isAr ? "من القسم (المصدر) :" : "Section Source :"}
              </label>
              <select
                value={fromSection}
                onChange={(e) => {
                  const next = e.target.value;
                  setFromSection(next);
                  if (next === toSection) {
                    setToSection(next === "CAISSE_NOIRE" ? "GENERAL_TREASURY" : "CAISSE_NOIRE");
                  }
                }}
                className="w-full bg-white border border-amber-300 rounded-lg p-2 text-xs font-bold text-gray-900 focus:ring-2 focus:ring-amber-500 focus:outline-hidden"
              >
                {FINANCE_SECTIONS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {isAr ? s.labelAr : s.labelFr}
                  </option>
                ))}
              </select>
            </div>

            {/* To Section */}
            <div className="p-3.5 bg-emerald-50/70 border border-emerald-200 rounded-xl">
              <label className="text-[11px] font-bold text-emerald-900 uppercase tracking-wider block mb-1">
                {isAr ? "إلى القسم (الوجهة) :" : "Section Destination :"}
              </label>
              <select
                value={toSection}
                onChange={(e) => setToSection(e.target.value)}
                className="w-full bg-white border border-emerald-300 rounded-lg p-2 text-xs font-bold text-gray-900 focus:ring-2 focus:ring-emerald-500 focus:outline-hidden"
              >
                {FINANCE_SECTIONS.map((s) => (
                  <option key={s.id} value={s.id} disabled={s.id === fromSection}>
                    {isAr ? s.labelAr : s.labelFr}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Live All-Time Cumulative Pool for Selected Source Section */}
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl text-xs space-y-1.5">
            <div className="flex items-center justify-between text-slate-900 font-semibold">
              <span>
                {isAr
                  ? `الرصيد المتراكم المتوفر في [${fromMeta.shortLabel}]:`
                  : `Solde cumulé disponible [${fromMeta.shortLabel}] :`}
              </span>
              {isLoadingPool ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />
              ) : (
                <span
                  className={`font-mono font-bold text-sm ${
                    (sourcePool?.available || 0) <= 0 ? "text-danger" : "text-emerald-700"
                  }`}
                  dir="ltr"
                >
                  {formatDZD(sourcePool?.available || 0)}
                </span>
              )}
            </div>

            {!isLoadingPool && sourcePool && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 pt-1 border-t border-slate-200/80">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono">
                  <span>
                    {fromSection === "CAISSE_NOIRE"
                      ? isAr
                        ? "إيداعات:"
                        : "Dépôts :"
                      : isAr
                        ? "محصّل:"
                        : "Collecté :"}{" "}
                    <strong>{formatDZD(sourcePool.grossCollected)}</strong>
                  </span>
                  {sourcePool.outcomesDeducted > 0 && (
                    <span className="text-danger">
                      {isAr ? "مصاريف:" : "Sorties :"} -{formatDZD(sourcePool.outcomesDeducted)}
                    </span>
                  )}
                  {sourcePool.photocopyCarveOut > 0 && (
                    <span className="text-amber-700">
                      {isAr ? "تصوير معزول:" : "Photocopies :"} -{formatDZD(sourcePool.photocopyCarveOut)}
                    </span>
                  )}
                  {sourcePool.transfersOut > 0 && (
                    <span className="text-amber-800">
                      {isAr ? "حُوّل سابقاً:" : "Transféré :"} -{formatDZD(sourcePool.transfersOut)}
                    </span>
                  )}
                  {sourcePool.transfersIn > 0 && (
                    <span className="text-emerald-700">
                      {isAr ? "وارد:" : "Reçu :"} +{formatDZD(sourcePool.transfersIn)}
                    </span>
                  )}
                </div>

                {sourcePool.available > 0 && (
                  <button
                    type="button"
                    onClick={handleFillMaxAvailable}
                    className="underline hover:no-underline font-bold cursor-pointer text-primary shrink-0"
                  >
                    {isAr ? "تحويل الكل" : "Transférer tout"}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Amount and Date */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold text-gray-700 block mb-1">
                {isAr ? "المبلغ المراد تحويله (دج) *" : "Montant à transférer (DZD) *"}
              </label>
              <input
                type="number"
                min="1"
                step="any"
                required
                value={amount}
                onChange={(e) => {
                  setAmount(e.target.value);
                  setOverrideExceeded(false);
                }}
                placeholder="Ex : 45000"
                className={`w-full bg-white border rounded-lg p-2.5 text-sm font-mono font-bold text-gray-900 focus:ring-2 focus:outline-hidden ${
                  isOverBalance
                    ? "border-amber-400 focus:ring-amber-400/30"
                    : "border-gray-300 focus:ring-primary"
                }`}
              />
            </div>

            <div>
              <label className="text-xs font-bold text-gray-700 block mb-1">
                {isAr ? "تاريخ التحويل *" : "Date du transfert *"}
              </label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full bg-white border border-gray-300 rounded-lg p-2.5 text-xs font-mono font-medium text-gray-900 focus:ring-2 focus:ring-primary focus:outline-hidden"
              />
            </div>
          </div>

          {/* Over-balance Warning with Explicit Override Checkbox */}
          {isOverBalance && sourcePool && (
            <div className="p-3.5 bg-amber-50 border border-amber-300 rounded-xl text-xs text-amber-950 space-y-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">
                    {isAr
                      ? "تنبيه: المبلغ يتجاوز الرصيد المتوفر!"
                      : "Attention : montant supérieur au solde disponible !"}
                  </p>
                  <p className="text-[11px] text-amber-900 mt-0.5">
                    {isAr
                      ? `الرصيد المتراكم المتوفر في [${fromMeta.shortLabel}] هو ${formatDZD(sourcePool.available)} بينما المبلغ المدخل هو ${formatDZD(numAmount)}.`
                      : `Le solde cumulé disponible de [${fromMeta.shortLabel}] est de ${formatDZD(sourcePool.available)}, inférieur aux ${formatDZD(numAmount)} saisis.`}
                  </p>
                </div>
              </div>
              <label className="flex items-center gap-2 pt-1.5 border-t border-amber-200 font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={overrideExceeded}
                  onChange={(e) => setOverrideExceeded(e.target.checked)}
                  className="h-4 w-4 rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                />
                <span>
                  {isAr
                    ? "أؤكد رغبتي في تنفيذ التحويل رغم تجاوز الرصيد المتوفر"
                    : "Je confirme vouloir exécuter ce transfert malgré le dépassement du solde"}
                </span>
              </label>
            </div>
          )}

          {/* Optional Branch attribution */}
          {branches.length > 0 && (
            <div>
              <label className="text-xs font-bold text-gray-700 block mb-1">
                {isAr ? "الفرع المعني (اختياري) :" : "Branche concernée (Optionnel) :"}
              </label>
              <select
                value={branchId}
                onChange={(e) => setBranchId(e.target.value)}
                className="w-full bg-white border border-gray-300 rounded-lg p-2 text-xs font-medium focus:ring-2 focus:ring-primary focus:outline-hidden"
              >
                <option value="">{isAr ? "عام / جميع الفروع" : "Général / Toutes branches"}</option>
                {branches.map((b) => (
                  <option key={b.id} value={String(b.id)}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Reason / Notes */}
          <div>
            <label className="text-xs font-bold text-gray-700 block mb-1">
              {isAr ? "السبب / ملاحظات التحويل :" : "Motif / Remarque du transfert :"}
            </label>
            <textarea
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={
                isAr
                  ? "مثال: تحويل حقوق التسجيل أو اقتطاعات التصوير إلى الصندوق الأسود"
                  : "Ex : Transfert des frais d'inscription ou déductions photocopies vers la Caisse Noire"
              }
              className="w-full bg-white border border-gray-300 rounded-lg p-2.5 text-xs text-gray-900 focus:ring-2 focus:ring-primary focus:outline-hidden"
            />
          </div>

          {/* Live Double-Entry Impact Summary */}
          {numAmount > 0 && (
            <div className="p-3 bg-emerald-50/70 border border-emerald-200 rounded-xl text-xs text-emerald-950 space-y-1">
              <div className="flex items-center gap-1.5 font-bold">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>{isAr ? "الأثر الفوري على أرصدة الأقسام:" : "Impact immédiat sur les soldes :"}</span>
              </div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-[11px] font-mono pt-1">
                <span className="text-rose-700 font-bold">
                  {fromMeta.shortLabel} : -{formatDZD(numAmount)}
                </span>
                <span className="text-emerald-700 font-bold">
                  {toMeta.shortLabel} : +{formatDZD(numAmount)}
                </span>
              </div>
              {(toSection === "CAISSE_NOIRE" || fromSection === "CAISSE_NOIRE") && (
                <p className="text-[11px] text-emerald-800 pt-0.5">
                  {toSection === "CAISSE_NOIRE"
                    ? isAr
                      ? "سيتم إنشاء عملية إيداع تلقائية متزامنة في سجل الصندوق الأسود."
                      : "Un dépôt automatique synchronisé sera créé dans le journal de la Caisse Noire."
                    : isAr
                      ? "سيتم إنشاء عملية سحب تلقائية متزامنة في سجل الصندوق الأسود."
                      : "Un retrait automatique synchronisé sera créé dans le journal de la Caisse Noire."}
                </p>
              )}
            </div>
          )}

          {/* Footer Actions */}
          <div className="pt-3 border-t border-gray-200 flex items-center justify-between gap-3">
            <Button variant="outline" size="sm" type="button" onClick={onClose} className="cursor-pointer">
              {isAr ? "إلغاء" : "Annuler"}
            </Button>

            <Button
              variant="primary"
              size="md"
              type="submit"
              disabled={
                isSubmitting ||
                !amount ||
                numAmount <= 0 ||
                fromSection === toSection ||
                (isOverBalance && !overrideExceeded)
              }
              isLoading={isSubmitting}
              leftIcon={<ArrowRightLeft className="w-4 h-4" />}
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
            >
              {isAr ? "تأكيد وتنفيذ التحويل" : "Confirmer le Transfert"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
