"use client";

import React, { useState, useEffect, useRef, useTransition } from "react";
import { toast } from "react-toastify";
import { useTranslations, useLocale } from "next-intl";
import {
  searchStudentsForWorkshopAction,
  registerParticipant,
} from "@/lib/actions";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import PrintWorkshopTicketButton from "../PrintWorkshopTicketButton";
import { formatDZD } from "@/lib/algiersDate";
import {
  Search,
  X,
  UserCheck,
  CreditCard,
  Landmark,
  Loader2,
  CheckCircle2,
} from "lucide-react";

interface CandidateStudent {
  id: string;
  name: string;
  phone: string | null;
  parentPhone?: string | null;
  sex: string;
  globalNumber?: number | null;
  registeredBranch?: { name: string } | null;
  isAlreadyInWorkshop?: boolean;
}

interface EnrollExistingWorkshopParticipantTabProps {
  workshopId: number;
  workshopTitle: string;
  workshopPrice: number;
  workshopBranchName?: string;
  onSuccess?: (participant?: any) => void;
  onEnrollAndPay?: (participant: any) => void;
  onClose?: () => void;
}

export default function EnrollExistingWorkshopParticipantTab({
  workshopId,
  workshopTitle,
  workshopPrice,
  workshopBranchName,
  onSuccess,
  onEnrollAndPay,
  onClose,
}: EnrollExistingWorkshopParticipantTabProps) {
  const t = useTranslations("workshops");
  const locale = useLocale();
  const isAr = locale === "ar";

  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [isSearching, setIsSearching] = useState(false);
  const [candidates, setCandidates] = useState<CandidateStudent[]>([]);
  const [enrollingStudentId, setEnrollingStudentId] = useState<string | null>(null);
  const [ccpExpandedStudentId, setCcpExpandedStudentId] = useState<string | null>(null);
  const [ccpAmountInput, setCcpAmountInput] = useState<string>(
    workshopPrice > 0 ? String(workshopPrice) : "0"
  );
  const [ccpSuccessParticipant, setCcpSuccessParticipant] = useState<any>(null);
  const [, startTransition] = useTransition();
  const searchRequestIdRef = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query);
    }, 220);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const trimmed = debouncedQuery.trim();
    if (!trimmed) {
      setCandidates([]);
      setIsSearching(false);
      return;
    }

    const requestId = ++searchRequestIdRef.current;
    setIsSearching(true);

    searchStudentsForWorkshopAction(trimmed, workshopId)
      .then((res) => {
        if (searchRequestIdRef.current === requestId) {
          setCandidates(res as CandidateStudent[]);
        }
      })
      .catch((err) => {
        if (searchRequestIdRef.current === requestId) {
          console.error("Workshop student search error:", err);
          setCandidates([]);
        }
      })
      .finally(() => {
        if (searchRequestIdRef.current === requestId) {
          setIsSearching(false);
        }
      });
  }, [debouncedQuery, workshopId]);

  const handleEnroll = (
    student: CandidateStudent,
    options: { andPay?: boolean; isCcpPaid?: boolean; ccpPaidAmount?: number } = {}
  ) => {
    const isCcp = Boolean(options.isCcpPaid);
    const ccpAmt = isCcp ? Math.max(0, Number(options.ccpPaidAmount || 0) || 0) : 0;

    if (isCcp && ccpAmt > workshopPrice + 0.01) {
      toast.error(
        isAr
          ? `مبلغ CCP (${formatDZD(ccpAmt, "ar")}) يتجاوز سعر الدورة (${formatDZD(workshopPrice, "ar")}).`
          : `Le montant CCP (${formatDZD(ccpAmt, "fr")}) dépasse le tarif de l'atelier (${formatDZD(workshopPrice, "fr")}).`
      );
      return;
    }

    setEnrollingStudentId(student.id);

    startTransition(async () => {
      try {
        const res: any = await registerParticipant(
          { success: false, error: false, message: "" },
          {
            workshopId,
            studentId: student.id,
            name: student.name,
            phone: student.phone || student.parentPhone || "",
            gender: student.sex === "FEMALE" ? "FEMALE" : "MALE",
            isCcpPaid: isCcp,
            ccpPaidAmount: ccpAmt,
          }
        );

        if (res?.success) {
          toast.success(res.message);
          const createdParticipant = res.participant;

          if (options.andPay && createdParticipant && onEnrollAndPay) {
            onEnrollAndPay(createdParticipant);
            return;
          }

          if (isCcp && ccpAmt > 0 && createdParticipant) {
            setCcpSuccessParticipant(createdParticipant);
            onSuccess?.(createdParticipant);
            return;
          }

          onSuccess?.(createdParticipant);
          onClose?.();
        } else {
          toast.error(
            res?.message ||
              (isAr ? "فشل في تسجيل التلميذ." : "Erreur lors de l'inscription.")
          );
        }
      } catch (err: any) {
        toast.error(
          err?.message ||
            (isAr ? "فشل في تسجيل التلميذ." : "Erreur lors de l'inscription.")
        );
      } finally {
        setEnrollingStudentId(null);
      }
    });
  };

  if (ccpSuccessParticipant) {
    const ccpAmount = Number(ccpSuccessParticipant.ccpPaidAmount || 0);
    const remainingAfterCcp = Math.max(
      0,
      Math.round((workshopPrice - ccpAmount) * 100) / 100
    );
    const pName =
      ccpSuccessParticipant.Student?.name ||
      ccpSuccessParticipant.name ||
      `${t("student")} #${ccpSuccessParticipant.id}`;
    const pPhone =
      ccpSuccessParticipant.Student?.phone || ccpSuccessParticipant.phone || null;

    return (
      <div className="flex flex-col gap-4 p-2 font-sans">
        <div className="flex items-center gap-3 text-emerald-700 bg-emerald-50 p-4 rounded-xl border border-emerald-200">
          <div className="w-10 h-10 rounded-full bg-emerald-100 flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-6 h-6 text-emerald-600" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-bold text-sm text-gray-900">
                {isAr ? "تم تسجيل التلميذ بنجاح" : "Participant inscrit avec succès"}
              </h3>
              <Badge variant="secondary" size="sm" className="bg-indigo-100 text-indigo-800 border-indigo-200">
                CCP
              </Badge>
            </div>
            <p className="text-xs text-emerald-900 mt-0.5">
              {pName}
              {ccpSuccessParticipant.chairNumber ? ` • #${ccpSuccessParticipant.chairNumber}` : ""}
              {workshopTitle ? ` • ${workshopTitle}` : ""}
            </p>
          </div>
        </div>

        <div className="p-3.5 bg-surface-subtle rounded-xl border border-border space-y-1.5 text-xs">
          <div className="flex justify-between">
            <span className="text-muted">
              {isAr ? "سعر الدورة:" : "Prix de l'atelier :"}
            </span>
            <span className="font-bold font-mono text-gray-900">
              {formatDZD(workshopPrice, locale)}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">
              {isAr ? "المدفوع عبر CCP:" : "Montant payé via CCP :"}
            </span>
            <span className="font-bold font-mono text-indigo-700">
              {formatDZD(ccpAmount, locale)}
            </span>
          </div>
          <div className="flex justify-between pt-1 border-t border-border/70">
            <span className="text-muted">
              {isAr ? "المتبقي:" : "Reste à payer :"}
            </span>
            <span
              className={`font-bold font-mono ${
                remainingAfterCcp > 0 ? "text-amber-700" : "text-emerald-700"
              }`}
            >
              {remainingAfterCcp > 0
                ? formatDZD(remainingAfterCcp, locale)
                : isAr
                ? "0 دج (خالص بالكامل)"
                : "0 DZD (Soldé)"}
            </span>
          </div>
        </div>

        <div className="flex flex-col gap-2.5 pt-1">
          <div className="flex items-center gap-3">
            <Button
              type="button"
              variant="outline"
              size="md"
              onClick={() => onClose?.()}
              className="flex-1"
            >
              {isAr ? "إغلاق" : "Fermer"}
            </Button>
            <PrintWorkshopTicketButton
              variant="button"
              className="flex-1 h-10"
              payment={{
                id: `ccp-${ccpSuccessParticipant.id}`,
                voucherDisplay: "CCP",
                isCcp: true,
                amount: ccpAmount,
                date: ccpSuccessParticipant.ccpPaidAt || new Date(),
                isVoided: false,
                isPartial: remainingAfterCcp > 0,
                isRefund: false,
                status: "ACTIVE",
                remainingBalance: remainingAfterCcp,
                paymentType: "WORKSHOP",
                participant: {
                  name: pName,
                  phone: pPhone,
                  chairNumber: ccpSuccessParticipant.chairNumber,
                  gender: ccpSuccessParticipant.gender,
                },
                workshop: {
                  title: workshopTitle,
                  totalPrice: workshopPrice,
                  branchName: workshopBranchName,
                },
              }}
              amountOwedByParticipant={remainingAfterCcp}
            />
          </div>

          {remainingAfterCcp > 0 && onEnrollAndPay && (
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={() => onEnrollAndPay(ccpSuccessParticipant)}
              className="w-full bg-emerald-600 hover:bg-emerald-700 border-emerald-600"
              leftIcon={<CreditCard className="w-4 h-4" />}
            >
              {isAr
                ? `تسديد المتبقي نقداً (${formatDZD(remainingAfterCcp, "ar")})`
                : `Régler le reste en espèces (${formatDZD(remainingAfterCcp, "fr")})`}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 font-sans p-2">
      <div className="flex flex-col gap-1">
        <h2 className="text-section-title font-bold text-gray-900">
          {isAr
            ? `تسجيل تلميذ مسجل مسبقاً في ${workshopTitle}`
            : `Inscrire un élève existant dans ${workshopTitle}`}
        </h2>
        <p className="text-xs text-muted">
          {workshopTitle} •{" "}
          <span className="font-mono font-semibold text-primary">
            {formatDZD(workshopPrice, locale)}
          </span>
        </p>
      </div>

      {/* Search Input Bar */}
      <div className="relative flex items-center w-full">
        <Search className="w-4 h-4 text-muted absolute start-3 pointer-events-none" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={
            isAr
              ? "ابحث بالاسم، اللقب، رقم المعرف (#123) أو الهاتف..."
              : "Rechercher par nom, prénom, N° ID (#123) ou téléphone..."
          }
          className="w-full ps-9 pe-9 py-2.5 text-sm bg-surface rounded-xl border border-border focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all text-gray-900 placeholder:text-muted"
          autoFocus
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery("")}
            className="absolute end-2.5 p-1 rounded-lg text-muted hover:text-gray-700 hover:bg-surface-subtle transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Search Results */}
      <div className="flex flex-col gap-2.5 max-h-[50vh] overflow-y-auto pe-1">
        {isSearching && (
          <div className="p-6 text-center text-muted flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span className="text-xs">
              {isAr ? "جاري البحث..." : "Recherche en cours..."}
            </span>
          </div>
        )}

        {!isSearching && debouncedQuery.trim() && candidates.length === 0 && (
          <div className="p-6 text-center bg-surface-subtle/50 rounded-xl border border-dashed border-border text-muted">
            <p className="text-xs font-medium">
              {isAr
                ? `لم يتم العثور على أي تلميذ يطابق "${debouncedQuery}".`
                : `Aucun élève trouvé correspondant à "${debouncedQuery}".`}
            </p>
          </div>
        )}

        {!isSearching &&
          candidates.map((student) => {
            const isCurrentEnrolling = enrollingStudentId === student.id;
            const isCcpOpen = ccpExpandedStudentId === student.id;
            const isGirl = student.sex === "FEMALE";

            return (
              <div
                key={student.id}
                className="p-3.5 rounded-xl border border-border bg-surface hover:border-gray-300 transition-all flex flex-col gap-3 shadow-2xs"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start sm:items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-xs shrink-0 select-none border border-primary/20">
                      <span className="font-mono">#{student.globalNumber ?? "—"}</span>
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-gray-900 text-sm truncate">
                          {student.name}
                        </span>
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                            isGirl
                              ? "bg-pink-100 text-pink-700 border-pink-300"
                              : "bg-blue-100 text-blue-700 border-blue-300"
                          }`}
                        >
                          {isGirl ? t("girl") : t("boy")}
                        </span>
                        {student.registeredBranch?.name && (
                          <Badge variant="neutral" size="sm">
                            {student.registeredBranch.name}
                          </Badge>
                        )}
                        {student.isAlreadyInWorkshop && (
                          <Badge variant="primary" size="sm" withDot>
                            {isAr ? "مسجل بهذه الدورة" : "Déjà dans cet atelier"}
                          </Badge>
                        )}
                      </div>
                      {(student.phone || student.parentPhone) && (
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted mt-1">
                          <span className="font-mono text-[11px] text-gray-600" dir="ltr">
                            {student.phone || student.parentPhone}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Actions */}
                  <div className="flex items-center gap-1.5 flex-wrap shrink-0 self-end sm:self-center">
                    {student.isAlreadyInWorkshop ? (
                      <span className="text-xs text-muted font-medium px-2.5 py-1 bg-surface-subtle rounded-lg">
                        {isAr ? "مسجل بالفعل" : "Déjà inscrit"}
                      </span>
                    ) : (
                      <>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isCurrentEnrolling}
                          onClick={() => {
                            if (isCcpOpen) {
                              setCcpExpandedStudentId(null);
                            } else {
                              setCcpExpandedStudentId(student.id);
                              setCcpAmountInput(
                                workshopPrice > 0 ? String(workshopPrice) : "0"
                              );
                            }
                          }}
                          className={`border-indigo-200 text-indigo-700 hover:bg-indigo-50 ${
                            isCcpOpen ? "bg-indigo-50" : ""
                          }`}
                          leftIcon={<Landmark className="w-3.5 h-3.5" />}
                        >
                          CCP
                        </Button>

                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isCurrentEnrolling}
                          isLoading={isCurrentEnrolling}
                          onClick={() => handleEnroll(student, { andPay: false })}
                          leftIcon={<UserCheck className="w-3.5 h-3.5" />}
                        >
                          {isAr ? "تسجيل فقط" : "Inscrire"}
                        </Button>

                        {workshopPrice > 0 && onEnrollAndPay && (
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            disabled={isCurrentEnrolling}
                            isLoading={isCurrentEnrolling}
                            onClick={() => handleEnroll(student, { andPay: true })}
                            className="bg-emerald-600 hover:bg-emerald-700 border-emerald-600"
                            leftIcon={<CreditCard className="w-3.5 h-3.5" />}
                          >
                            {isAr ? "تسجيل ودفع" : "Inscrire & Payer"}
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {/* Inline CCP input when CCP button toggled */}
                {isCcpOpen && !student.isAlreadyInWorkshop && (
                  <div className="pt-2.5 border-t border-indigo-200/70 bg-indigo-50/50 rounded-lg p-3 flex flex-col sm:flex-row sm:items-end gap-2.5">
                    <div className="flex-1 space-y-1">
                      <label className="text-[11px] font-bold text-indigo-950 block">
                        {isAr
                          ? "المبلغ المدفوع عبر CCP (دج — غير مضاف للصندوق اليومي)"
                          : "Montant payé via CCP (DZD — hors journal de caisse)"}
                      </label>
                      <input
                        type="number"
                        min="0"
                        max={workshopPrice > 0 ? workshopPrice : undefined}
                        step="any"
                        value={ccpAmountInput}
                        onChange={(e) => setCcpAmountInput(e.target.value)}
                        className="ring-[1.5px] ring-indigo-300 focus:ring-indigo-500 px-2.5 py-1.5 rounded-lg text-xs font-mono font-bold w-full bg-white outline-none"
                      />
                    </div>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={isCurrentEnrolling}
                      isLoading={isCurrentEnrolling}
                      onClick={() =>
                        handleEnroll(student, {
                          isCcpPaid: true,
                          ccpPaidAmount: Number(ccpAmountInput || 0),
                        })
                      }
                      className="bg-indigo-600 hover:bg-indigo-700 border-indigo-600 shrink-0"
                    >
                      {isAr ? "تسجيل مع CCP" : "Inscrire (CCP)"}
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
      </div>
    </div>
  );
}
