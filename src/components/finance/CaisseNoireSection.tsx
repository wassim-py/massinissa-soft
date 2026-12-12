"use client";

import React, { useMemo, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Wallet, Plus, Minus, Loader2, Edit2, Trash2, AlertTriangle, Search, Lock } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import {
  createCaisseNoireTransactionAction,
  updateCaisseNoireTransactionAction,
  deleteCaisseNoireTransactionAction,
  type CaisseNoireTxOrigin,
} from "@/lib/financeActions";
import { toast } from "react-toastify";
import { useRouter } from "next/navigation";
import { useTranslations, useLocale } from "next-intl";
import { getAlgiersTodayDateString, getAlgiersDateInfo, formatAlgiersDate } from "@/lib/algiersDate";

export interface CaisseNoireTxItem {
  id: number;
  type: string;
  amount: number;
  description: string;
  date: string | Date;
  recordedBy: string;
  linkedOrigin?: CaisseNoireTxOrigin;
}

interface CaisseNoireSectionProps {
  balance: number;
  openingBalance?: number;
  periodNet?: number;
  totalDeposited: number;
  totalWithdrawn: number;
  transactions: CaisseNoireTxItem[];
  dateFrom?: string;
  dateTo?: string;
  locale?: string;
}

export default function CaisseNoireSection({
  balance,
  openingBalance = 0,
  periodNet,
  totalDeposited,
  totalWithdrawn,
  transactions,
  dateFrom,
  dateTo,
  locale: propLocale,
}: CaisseNoireSectionProps) {
  const router = useRouter();
  const t = useTranslations("finance");
  const hookLocale = useLocale();
  const locale = propLocale || hookLocale || "fr";
  const isAr = locale === "ar";

  const [modalType, setModalType] = useState<"DEPOSIT" | "WITHDRAWAL" | null>(null);
  const [editingTx, setEditingTx] = useState<CaisseNoireTxItem | null>(null);
  const [txToDelete, setTxToDelete] = useState<CaisseNoireTxItem | null>(null);
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [date, setDate] = useState(() => getAlgiersTodayDateString());
  const [isLoading, setIsLoading] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<"ALL" | "DEPOSIT" | "WITHDRAWAL">("ALL");

  const numLocale = isAr ? "ar-DZ" : "fr-DZ";
  const periodLabel = dateFrom && dateTo ? (dateFrom === dateTo ? dateFrom : `${dateFrom} → ${dateTo}`) : null;
  const resolvedPeriodNet = periodNet ?? totalDeposited - totalWithdrawn;

  const filteredTransactions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return transactions.filter((tx) => {
      if (typeFilter !== "ALL" && tx.type !== typeFilter) return false;
      if (q) {
        const matchDesc = tx.description.toLowerCase().includes(q);
        const matchBy = tx.recordedBy.toLowerCase().includes(q);
        const matchAmt = String(tx.amount).includes(q);
        if (!matchDesc && !matchBy && !matchAmt) return false;
      }
      return true;
    });
  }, [transactions, search, typeFilter]);

  const getOriginBadge = (origin?: CaisseNoireTxOrigin) => {
    if (!origin || origin === "MANUAL") {
      return (
        <Badge variant="neutral" size="sm">
          {isAr ? "يدوي" : "Manuel"}
        </Badge>
      );
    }
    const labels: Record<Exclude<CaisseNoireTxOrigin, "MANUAL">, { fr: string; ar: string }> = {
      TRANSFER: { fr: "Transfert", ar: "تحويل أقسام" },
      EXPENSE: { fr: "Dépense", ar: "نفقة يومية" },
      STAFF_PAYROLL: { fr: "Salaire Pers.", ar: "راتب موظف" },
      STAFF_ADVANCE: { fr: "Avance Pers.", ar: "تسبيق موظف" },
      TEACHER_PAYSLIP: { fr: "Paie Ens.", ar: "راتب أستاذ" },
      TEACHER_ADVANCE: { fr: "Avance Ens.", ar: "تسبيق أستاذ" },
    };
    const l = labels[origin];
    return (
      <Badge variant="warning" size="sm">
        {isAr ? l.ar : l.fr}
      </Badge>
    );
  };

  const handleOpen = (type: "DEPOSIT" | "WITHDRAWAL") => {
    setEditingTx(null);
    setModalType(type);
    setAmount("");
    setDescription("");
    setDate(getAlgiersTodayDateString());
  };

  const handleOpenEdit = (tx: CaisseNoireTxItem) => {
    setEditingTx(tx);
    setModalType(tx.type === "WITHDRAWAL" ? "WITHDRAWAL" : "DEPOSIT");
    setAmount(String(tx.amount));
    setDescription(tx.description);
    setDate(getAlgiersDateInfo(tx.date).dateStr);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modalType || !amount || Number(amount) <= 0 || !description.trim()) {
      toast.error(locale === "ar" ? "يرجى ملء جميع الحقول المطلوبة." : "Veuillez remplir tous les champs obligatoires.");
      return;
    }

    setIsLoading(true);
    try {
      if (editingTx) {
        const res = await updateCaisseNoireTransactionAction(editingTx.id, {
          type: modalType,
          amount: Number(amount),
          description,
          date,
        });

        if (res.success) {
          toast.success(res.message);
          setModalType(null);
          setEditingTx(null);
          router.refresh();
        } else {
          toast.error(res.message);
        }
      } else {
        const res = await createCaisseNoireTransactionAction({
          type: modalType,
          amount: Number(amount),
          description,
          date,
        });

        if (res.success) {
          toast.success(res.message);
          setModalType(null);
          router.refresh();
        } else {
          toast.error(res.message);
        }
      }
    } catch {
      toast.error(locale === "ar" ? "حدث خطأ غير متوقع." : "Une erreur est survenue.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!txToDelete) return;
    setIsDeleting(true);
    try {
      const res = await deleteCaisseNoireTransactionAction(txToDelete.id);
      if (res.success) {
        toast.success(res.message);
        setTxToDelete(null);
        router.refresh();
      } else {
        toast.error(res.message);
      }
    } catch {
      toast.error(locale === "ar" ? "حدث خطأ أثناء الحذف." : "Erreur lors de la suppression.");
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="flex flex-col gap-6 w-full">
      {/* Overview Cards (Cumulative Running Balance as of dateTo + Period Deposits/Withdrawals) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {/* Cumulative Running Balance as of dateTo */}
        <Card className="p-5 border-border/80 shadow-xs bg-surface flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <div>
              <span className="text-xs font-semibold text-muted uppercase tracking-wider block">
                {t("caisseNoireBalance")}
              </span>
              {dateTo && (
                <span className="hidden sm:block text-[10px] font-mono text-muted">
                  {isAr ? `الرصيد الفعلي إلى غاية ${dateTo}` : `Solde cumulé au ${dateTo}`}
                </span>
              )}
            </div>
            <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center shrink-0">
              <Wallet className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-4">
            <span
              className={`text-2xl font-bold font-mono tracking-tight ${
                balance < 0 ? "text-danger" : "text-gray-900"
              }`}
              dir="ltr"
            >
              {balance.toLocaleString(numLocale)}{" "}
              <span className="text-xs font-normal text-muted">{t("currency")}</span>
            </span>
            <p className="text-form-helper text-muted mt-1 sm:hidden">{t("caisseNoireDesc")}</p>
            <div className="hidden sm:flex flex-wrap gap-1.5 mt-2 text-[10px] font-mono">
              {openingBalance !== 0 && (
                <span className="px-1.5 py-0.5 rounded border bg-slate-50 text-slate-700 border-slate-200">
                  {isAr ? "مرحل:" : "Report:"} {openingBalance.toLocaleString(numLocale)} {t("currency")}
                </span>
              )}
              <span
                className={`px-1.5 py-0.5 rounded border ${
                  resolvedPeriodNet < 0
                    ? "bg-rose-50 text-rose-700 border-rose-200"
                    : "bg-emerald-50 text-emerald-700 border-emerald-200"
                }`}
              >
                {isAr ? "صافي الفترة:" : "Net période:"}{" "}
                {resolvedPeriodNet >= 0 ? "+" : ""}
                {resolvedPeriodNet.toLocaleString(numLocale)} {t("currency")}
              </span>
            </div>
          </div>
        </Card>

        {/* Total Injected / Deposited */}
        <Card className="p-5 border-border/80 shadow-xs bg-surface flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <div>
              <span className="text-xs font-semibold text-muted uppercase tracking-wider block">
                {t("totalDeposited")}
              </span>
              {periodLabel && (
                <span className="hidden sm:block text-[10px] font-mono text-muted">{periodLabel}</span>
              )}
            </div>
            <div className="w-9 h-9 rounded-xl bg-success-light/50 text-success flex items-center justify-center shrink-0">
              <ArrowDownLeft className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-4">
            <span className="text-2xl font-bold font-mono text-success-text" dir="ltr">
              + {totalDeposited.toLocaleString(numLocale)}{" "}
              <span className="text-xs font-normal text-muted">{t("currency")}</span>
            </span>
            <p className="text-form-helper text-muted mt-1">{t("fundsInjected")}</p>
          </div>
        </Card>

        {/* Total Spent / Withdrawn */}
        <Card className="p-5 border-border/80 shadow-xs bg-surface flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <div>
              <span className="text-xs font-semibold text-muted uppercase tracking-wider block">
                {t("totalWithdrawn")}
              </span>
              {periodLabel && (
                <span className="hidden sm:block text-[10px] font-mono text-muted">{periodLabel}</span>
              )}
            </div>
            <div className="w-9 h-9 rounded-xl bg-danger-light/50 text-danger flex items-center justify-center shrink-0">
              <ArrowUpRight className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-4">
            <span className="text-2xl font-bold font-mono text-danger" dir="ltr">
              - {totalWithdrawn.toLocaleString(numLocale)}{" "}
              <span className="text-xs font-normal text-muted">{t("currency")}</span>
            </span>
            <p className="text-form-helper text-muted mt-1">{t("personalWithdrawals")}</p>
          </div>
        </Card>
      </div>

      {/* Action Buttons & Search/Type Filter */}
      <Card className="p-4 border-border/80 shadow-xs bg-surface flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <h3 className="text-sm font-bold text-gray-900 flex items-center gap-2 flex-wrap">
            <span>{t("recentTransactions")}</span>
            <span className="text-xs font-normal text-muted">({filteredTransactions.length})</span>
            {periodLabel && (
              <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full bg-surface-subtle border border-border text-slate-700">
                {periodLabel}
              </span>
            )}
          </h3>

          <div className="flex items-center gap-2.5">
            <button
              onClick={() => handleOpen("DEPOSIT")}
              className="flex-1 sm:flex-none flex items-center justify-center gap-2 bg-primary hover:bg-primary-hover text-white px-3.5 py-2 rounded-lg text-xs font-semibold shadow-xs cursor-pointer transition-all active:scale-95"
            >
              <Plus className="w-4 h-4" />
              <span>{t("addDeposit")}</span>
            </button>
            <button
              onClick={() => handleOpen("WITHDRAWAL")}
              className="flex-1 sm:flex-none flex items-center justify-center gap-2 bg-surface hover:bg-surface-muted text-gray-700 border border-border px-3.5 py-2 rounded-lg text-xs font-semibold shadow-xs cursor-pointer transition-all active:scale-95"
            >
              <Minus className="w-4 h-4" />
              <span>{t("addWithdrawal")}</span>
            </button>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 pt-2 border-t border-border/60">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-3.5 h-3.5 text-muted absolute start-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={isAr ? "بحث في الوصف أو المبلغ..." : "Rechercher par description ou montant..."}
              className="w-full ps-8 pe-3 py-1.5 text-xs border border-border rounded-lg bg-surface-subtle focus:bg-surface focus:outline-hidden focus:ring-2 focus:ring-primary/20"
            />
          </div>
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            {(["ALL", "DEPOSIT", "WITHDRAWAL"] as const).map((typeKey) => (
              <button
                key={typeKey}
                type="button"
                onClick={() => setTypeFilter(typeKey)}
                className={`px-3 py-1 rounded-full border transition-colors cursor-pointer ${
                  typeFilter === typeKey
                    ? "bg-primary text-white border-primary"
                    : "bg-white text-slate-600 border-border hover:bg-slate-50"
                }`}
              >
                {typeKey === "ALL"
                  ? isAr
                    ? "الكل"
                    : "Tout"
                  : typeKey === "DEPOSIT"
                    ? t("deposit")
                    : t("withdrawal")}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {/* Transactions List */}
      <Card className="border-border/80 shadow-xs bg-surface overflow-hidden">
        {filteredTransactions.length === 0 ? (
          <div className="p-8 text-center text-muted text-sm">
            {t("noTransactionsYet")}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-surface-muted border-b border-border text-xs font-semibold text-muted uppercase tracking-wider">
                <tr>
                  <th className="py-3 px-4">{t("date")}</th>
                  <th className="py-3 px-4">{t("type")}</th>
                  <th className="py-3 px-4">{isAr ? "المصدر" : "Origine"}</th>
                  <th className="py-3 px-4">{t("description")}</th>
                  <th className="py-3 px-4 text-right">{t("amount")}</th>
                  <th className="py-3 px-4 text-center">{isAr ? "إجراءات" : "Actions"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {filteredTransactions.map((tx) => {
                  const isSynced = Boolean(tx.linkedOrigin && tx.linkedOrigin !== "MANUAL");
                  return (
                    <tr key={tx.id} className="hover:bg-surface-subtle/80 transition-colors">
                      <td className="py-3 px-4 text-muted font-mono text-xs whitespace-nowrap">
                        {formatAlgiersDate(tx.date, numLocale)}
                      </td>
                      <td className="py-3 px-4">
                        {tx.type === "DEPOSIT" ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-success-light text-success border border-success-soft">
                            <ArrowDownLeft className="w-3 h-3" />
                            <span>{t("deposit")}</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-surface-muted text-muted border border-border">
                            <ArrowUpRight className="w-3 h-3" />
                            <span>{t("withdrawal")}</span>
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        {getOriginBadge(tx.linkedOrigin)}
                      </td>
                      <td className="py-3 px-4 font-medium text-gray-900">
                        {tx.description}
                        <span className="block text-2xs text-muted font-normal">
                          {isAr ? `بواسطة: ${tx.recordedBy}` : `Par : ${tx.recordedBy}`}
                        </span>
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono font-bold whitespace-nowrap ${
                          tx.type === "DEPOSIT" ? "text-success-text" : "text-danger"
                        }`}
                        dir="ltr"
                      >
                        {tx.type === "DEPOSIT" ? "+" : "-"} {tx.amount.toLocaleString(numLocale)} {t("currency")}
                      </td>
                      <td className="py-3 px-4 text-center">
                        {isSynced ? (
                          <span
                            className="inline-flex items-center gap-1 text-[11px] text-muted bg-surface-subtle border border-border px-2 py-1 rounded-md"
                            title={
                              isAr
                                ? "عملية مرتبطة تلقائياً — عدّلها أو احذفها من قسمها الأصلي"
                                : "Synchronisé automatiquement — modifiez ou annulez depuis la section d'origine"
                            }
                          >
                            <Lock className="w-3 h-3" />
                            <span>{isAr ? "مرتبط" : "Lié"}</span>
                          </span>
                        ) : (
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleOpenEdit(tx)}
                              title={isAr ? "تعديل المعاملة" : "Modifier l'opération"}
                              className="p-1.5 text-muted hover:text-primary rounded-md hover:bg-surface-muted transition-colors cursor-pointer"
                            >
                              <Edit2 className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setTxToDelete(tx)}
                              title={isAr ? "حذف المعاملة" : "Supprimer l'opération"}
                              className="p-1.5 text-muted hover:text-danger rounded-md hover:bg-danger-light transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Modal Transaction (Create / Edit) */}
      {modalType && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl border border-gray-100 animate-in zoom-in-95 duration-150">
            <h3 className="text-lg font-bold text-gray-900 mb-4 flex items-center gap-2">
              <Wallet className="w-5 h-5 text-slate-800" />
              <span>
                {editingTx
                  ? (locale === "ar" ? "تعديل معاملة الصندوق الأسود" : "Modifier l'opération de Caisse Noire")
                  : (modalType === "DEPOSIT" ? t("addDeposit") : t("addWithdrawal"))}
              </span>
            </h3>

            <form onSubmit={handleSubmit} className="flex flex-col gap-4">
              {/* Type Switcher when editing */}
              {editingTx && (
                <div>
                  <label className="block text-xs font-semibold text-gray-700 mb-1">
                    {t("type")} *
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setModalType("DEPOSIT")}
                      className={`py-2 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                        modalType === "DEPOSIT"
                          ? "bg-emerald-50 border-emerald-500 text-emerald-700 shadow-xs"
                          : "border-gray-200 text-gray-600 hover:bg-gray-50"
                      }`}
                    >
                      {t("deposit")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setModalType("WITHDRAWAL")}
                      className={`py-2 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                        modalType === "WITHDRAWAL"
                          ? "bg-rose-50 border-rose-500 text-rose-700 shadow-xs"
                          : "border-gray-200 text-gray-600 hover:bg-gray-50"
                      }`}
                    >
                      {t("withdrawal")}
                    </button>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  {t("amount")} ({t("currency")}) *
                </label>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="ex: 10000"
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-hidden focus:ring-2 focus:ring-primary/20 focus:border-primary"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  {t("description")} *
                </label>
                <input
                  type="text"
                  required
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={
                    modalType === "DEPOSIT"
                      ? (locale === "ar" ? "مثال: إضافة رصيد احتياطي خاص" : "ex: Injection personnelle pour réserve")
                      : (locale === "ar" ? "مثال: شراء مستلزمات طارئة" : "ex: Achat urgent de matériel")
                  }
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-hidden focus:ring-2 focus:ring-primary/20 focus:border-primary"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  {t("date")}
                </label>
                <input
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-hidden focus:ring-2 focus:ring-primary/20 focus:border-primary"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => {
                    setModalType(null);
                    setEditingTx(null);
                  }}
                  className="px-4 py-2 text-sm text-gray-700 hover:bg-gray-100 rounded-lg font-medium cursor-pointer"
                >
                  {t("cancelBtn")}
                </button>
                <button
                  type="submit"
                  disabled={isLoading}
                  className={`flex items-center gap-2 text-white px-4 py-2 rounded-lg text-sm font-semibold shadow-xs cursor-pointer disabled:opacity-50 ${
                    modalType === "DEPOSIT" ? "bg-emerald-600 hover:bg-emerald-700" : "bg-slate-800 hover:bg-slate-900"
                  }`}
                >
                  {isLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>
                    {editingTx
                      ? (locale === "ar" ? "حفظ التعديلات" : "Enregistrer les modifications")
                      : (modalType === "DEPOSIT" ? t("confirmDeposit") : t("confirmWithdrawal"))}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {txToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-xl border border-gray-100 animate-in zoom-in-95 duration-150 text-center">
            <div className="w-12 h-12 rounded-full bg-danger-light text-danger flex items-center justify-center mx-auto mb-3">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-gray-900 mb-1">
              {locale === "ar" ? "تأكيد حذف المعاملة" : "Confirmer la suppression"}
            </h3>
            <p className="text-xs text-muted mb-4 leading-relaxed">
              {locale === "ar"
                ? `هل أنت متأكد من حذف هذه المعاملة بقيمة ${txToDelete.amount.toLocaleString(numLocale)} دج (${txToDelete.description})؟`
                : `Voulez-vous vraiment supprimer cette opération de ${txToDelete.amount.toLocaleString(numLocale)} ${t("currency")} (${txToDelete.description}) ?`}
            </p>
            <div className="flex items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={() => setTxToDelete(null)}
                className="flex-1 px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-100 rounded-lg border border-border cursor-pointer"
              >
                {t("cancelBtn")}
              </button>
              <button
                type="button"
                onClick={handleDelete}
                disabled={isDeleting}
                className="flex-1 flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-lg shadow-xs cursor-pointer disabled:opacity-50"
              >
                {isDeleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{locale === "ar" ? "تأكيد الحذف" : "Supprimer"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

