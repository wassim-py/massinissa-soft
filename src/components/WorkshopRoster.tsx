"use client";

import { Workshop, WorkshopParticipant } from "@prisma/client";
import { useState, useMemo, Fragment } from "react";
import { Link } from "@/i18n/navigation";
import Image from "next/image";
import WorkshopParticipantForm from "./forms/WorkshopParticipantForm";
import DeleteButton from "./DeleteButton";
import WorkshopPaymentForm from "./forms/WorkshopPaymentForm";
import PrintWorkshopTicketButton from "./PrintWorkshopTicketButton";
import RefundForm from "./forms/RefundForm";
import { formatVoucherDisplay } from "@/lib/voucherUtils";
import { formatAlgiersDate } from "@/lib/algiersDate";
import { matchesWorkshopParticipantSearch } from "@/lib/workshopSearch";
import { useTranslations, useLocale } from "next-intl";
import { usePermission } from "@/hooks/usePermission";
import { Badge } from "@/components/ui/Badge";
import { CreditCard, PlusCircle, Search, X } from "lucide-react";

type FullParticipant = Omit<WorkshopParticipant, "totalPaid" | "totalRefunded" | "ccpPaidAmount" | "ccpPaidAt"> & {
  totalPaid: number | any;
  totalRefunded: number | any;
  isCcpPaid?: boolean;
  ccpPaidAmount?: number | any;
  ccpPaidAt?: Date | string | null;
  Student?: {
    name: string;
    phone: string | null;
    globalNumber?: number | null;
    parentPhoneNumbers?: { phone: string }[];
  } | null;
  globalNumber?: number | null;
  parentPhones?: string[];
  name?: string;
  phone?: string;
  gender?: string;
  chairNumber?: number | null;
  payments?: {
    id: number;
    number?: number;
    amount: number;
    date: Date | string;
    isVoided?: boolean;
    isPartial?: boolean;
    isRefund?: boolean;
    status?: string | null;
    refundForVoucherId?: number | null;
    remainingBalance?: number;
    isFallback?: boolean;
    series?: any;
    issuingBranchId?: number | null;
    targetBranchId?: number | null;
    paymentType?: string;
    refunds?: { id: number; amount: number }[];
  }[];
};

type PaymentModalData = {
  type: "create" | "update";
  participant: FullParticipant | null;
  payment?: any;
  amountOwedByParticipant?: number;
  allowParticipantSwitch?: boolean;
};

const WorkshopRoster = ({
  workshop,
  participants,
  canManageBranch = true,
  canRecordPayment = true,
}: {
  workshop: Workshop & { price?: number };
  participants: FullParticipant[];
  canManageBranch?: boolean;
  canRecordPayment?: boolean;
}) => {
  const t = useTranslations("workshops");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const { can, isLoaded } = usePermission();
  const canEditRoster = (canRecordPayment || !isLoaded || can("update", "workshops")) && canManageBranch;
  const canAddOrPay = canRecordPayment || !isLoaded || can("create", "workshops");

  const workshopPrice = Number((workshop as any).totalPrice ?? (workshop as any).price ?? 0);

  const [isParticipantModalOpen, setIsParticipantModalOpen] = useState(false);
  const [participantModalData, setParticipantModalData] = useState<{
    type: "create" | "update";
    participant?: FullParticipant;
  } | null>(null);

  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [paymentModalData, setPaymentModalData] = useState<PaymentModalData | null>(null);
  const [visibleHistory, setVisibleHistory] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  const toggleHistory = (participantId: number) => {
    setVisibleHistory((prev) => (prev === participantId ? null : participantId));
  };

  const openParticipantModal = (type: "create" | "update", participant?: FullParticipant) => {
    setParticipantModalData({ type, participant });
    setIsParticipantModalOpen(true);
  };

  const getParticipantBalance = (participant: FullParticipant) => {
    const totalPaid = Number(participant.totalPaid || 0);
    const totalRefunded = Number(participant.totalRefunded || 0);
    const cashNetPaid = Math.max(0, totalPaid - totalRefunded);
    const ccpPaid = participant.isCcpPaid ? Math.max(0, Number(participant.ccpPaidAmount || 0)) : 0;
    const netPaid = cashNetPaid + ccpPaid;
    const isRefundedStatus =
      participant.status === "REFUNDED" || (totalRefunded > 0 && netPaid <= 0);
    const isPaidInFull =
      !isRefundedStatus && (workshopPrice <= 0 ? true : netPaid >= workshopPrice - 0.01);
    const amountOwed = isPaidInFull
      ? 0
      : Math.max(0, Math.round((workshopPrice - netPaid) * 100) / 100);
    return {
      totalPaid,
      cashNetPaid,
      ccpPaid,
      totalRefunded,
      netPaid,
      isRefundedStatus,
      isPaidInFull,
      amountOwed,
    };
  };

  const openPaymentModal = (
    type: "create" | "update",
    participant: FullParticipant | null,
    payment?: any,
    allowParticipantSwitch = false
  ) => {
    const amountOwed = participant ? getParticipantBalance(participant).amountOwed : 0;
    setPaymentModalData({
      type,
      participant,
      payment,
      amountOwedByParticipant: amountOwed,
      allowParticipantSwitch,
    });
    setIsPaymentModalOpen(true);
  };

  // Fallback calculation starting past highest assigned chairNumber per gender (§7.14)
  // Sort by chair number: Boy #1 then Girl #1, Boy #2 then Girl #2...
  const sortedParticipants = useMemo(() => {
    let boyCounter = 0;
    let girlCounter = 0;
    for (const p of participants) {
      if (p.chairNumber) {
        if (p.gender === "FEMALE" && p.chairNumber > girlCounter) {
          girlCounter = p.chairNumber;
        } else if (p.gender !== "FEMALE" && p.chairNumber > boyCounter) {
          boyCounter = p.chairNumber;
        }
      }
    }

    const processed: FullParticipant[] = [];
    for (const p of participants) {
      const isGirl = p.gender === "FEMALE";
      let num = p.chairNumber;
      if (!num) {
        if (isGirl) {
          girlCounter += 1;
          num = girlCounter;
        } else {
          boyCounter += 1;
          num = boyCounter;
        }
      }
      processed.push({
        ...p,
        chairNumber: num,
      });
    }

    return processed.sort((a, b) => {
      const chairA = a.chairNumber ?? 0;
      const chairB = b.chairNumber ?? 0;
      if (chairA !== chairB) {
        return chairA - chairB;
      }
      const weightA = a.gender === "MALE" ? 0 : 1;
      const weightB = b.gender === "MALE" ? 0 : 1;
      return weightA - weightB;
    });
  }, [participants]);

  const filteredParticipants = useMemo(() => {
    if (!searchQuery.trim()) return sortedParticipants;
    return sortedParticipants.filter((p) =>
      matchesWorkshopParticipantSearch(p, searchQuery)
    );
  }, [sortedParticipants, searchQuery]);

  const participantsOwingBalance = sortedParticipants.filter((p) => {
    const { isPaidInFull, isRefundedStatus, amountOwed } = getParticipantBalance(p);
    return !isPaidInFull && !isRefundedStatus && amountOwed > 0;
  });

  return (
    <>
      <div className="bg-white p-6 rounded-lg shadow-sm border font-sans">
        <div className="flex items-center justify-between flex-wrap gap-3 mb-4">
          <h2 className="text-xl font-bold text-gray-800">
            {t("participantsTitle", { count: sortedParticipants.length })}
          </h2>
          {canAddOrPay && (
            <div className="flex items-center gap-2 flex-wrap">
              {participantsOwingBalance.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    openPaymentModal("create", participantsOwingBalance[0], undefined, true)
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold bg-primary text-white rounded-lg hover:bg-primary/90 shadow-xs transition-colors cursor-pointer"
                >
                  <PlusCircle className="w-3.5 h-3.5" />
                  <span>
                    {locale === "ar"
                      ? `إضافة دفعة (${participantsOwingBalance.length})`
                      : `Ajouter un paiement (${participantsOwingBalance.length})`}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => openParticipantModal("create")}
                className="w-8 h-8 flex items-center justify-center rounded-full bg-wsmYellow hover:opacity-90 transition-opacity cursor-pointer"
                title={t("addParticipant")}
              >
                <Image src="/create.png" alt="Add Participant" width={16} height={16} />
              </button>
            </div>
          )}
        </div>

        {/* SEARCH REGISTERED STUDENTS BAR */}
        <div className="mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 absolute start-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("searchParticipantsPlaceholder")}
              aria-label={t("searchParticipantsPlaceholder")}
              className="w-full ps-9 pe-8 py-2 text-sm bg-gray-50/70 border border-gray-300 rounded-lg focus:bg-white focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 text-gray-900 placeholder:text-gray-400 transition-all"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute end-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 p-1 rounded-md hover:bg-gray-100 transition-colors cursor-pointer"
                title={tCommon("clearSearch")}
                aria-label={tCommon("clearSearch")}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {searchQuery.trim() && (
            <Badge variant="primary" size="sm" className="self-start sm:self-center shrink-0">
              {t("filteredParticipantsCount", {
                shown: filteredParticipants.length,
                total: sortedParticipants.length,
              })}
            </Badge>
          )}
        </div>

        {/* WORKSHOP STUDENT LIST TABLE (§7.14) */}
        <div className="overflow-x-auto rounded-lg border border-gray-200">
          <table className="min-w-full divide-y divide-gray-200 text-start">
            <thead className="bg-gray-50 text-gray-600 text-xs font-semibold">
              <tr>
                <th scope="col" className="p-3 text-start whitespace-nowrap">
                  {t("chairNumber")}
                </th>
                <th scope="col" className="p-3 text-start whitespace-nowrap">
                  {t("student")}
                </th>
                <th scope="col" className="p-3 text-start whitespace-nowrap">
                  {t("paymentStatus")}
                </th>
                <th scope="col" className="p-3 text-end whitespace-nowrap">
                  {t("actions")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 bg-white text-sm">
              {filteredParticipants.map((participant) => {
                const { cashNetPaid, ccpPaid, netPaid, isRefundedStatus, isPaidInFull, amountOwed } =
                  getParticipantBalance(participant);
                const hasCcpPayment = Boolean(participant.isCcpPaid && ccpPaid > 0);
                const participantName = participant.Student?.name || participant.name || `${t("student")} #${participant.id}`;
                const participantPhone = participant.Student?.phone || participant.phone || null;
                const isGirl = participant.gender === "FEMALE";
                const isHistoryVisible = visibleHistory === participant.id;

                return (
                  <Fragment key={participant.id}>
                    <tr className="hover:bg-gray-50/80 transition-colors">
                      {/* Auto-assigned Chair Number Column (§7.14) */}
                      <td className="p-3 whitespace-nowrap">
                        {isGirl ? (
                          <span className="inline-flex items-center justify-center font-bold px-3 py-1 rounded-full text-xs bg-pink-100 text-pink-700 border border-pink-300">
                            #{participant.chairNumber}
                          </span>
                        ) : (
                          <span className="inline-flex items-center justify-center font-bold px-3 py-1 rounded-full text-xs bg-blue-100 text-blue-700 border border-blue-300">
                            #{participant.chairNumber}
                          </span>
                        )}
                      </td>

                      {/* Student Info Column */}
                      <td className="p-3 whitespace-nowrap">
                        <div className="flex items-center gap-3">
                          <Image
                            src="/avatar.png"
                            alt="avatar"
                            width={32}
                            height={32}
                            className="rounded-full flex-shrink-0"
                          />
                          <div>
                            {participant.studentId ? (
                              <Link
                                href={`/list/students/${participant.studentId}`}
                                className="font-semibold text-gray-900 hover:text-primary hover:underline transition-colors block"
                              >
                                {participantName}
                              </Link>
                            ) : (
                              <p className="font-semibold text-gray-900">{participantName}</p>
                            )}
                            <div className="flex items-center gap-1.5 text-xs text-gray-500">
                              {(participant.globalNumber ?? participant.Student?.globalNumber) != null && (
                                <span className="font-mono text-[11px] font-semibold text-gray-500">
                                  #{participant.globalNumber ?? participant.Student?.globalNumber}
                                </span>
                              )}
                              {participantPhone && participantPhone !== "-" && (
                                <>
                                  {(participant.globalNumber ?? participant.Student?.globalNumber) != null && (
                                    <span>•</span>
                                  )}
                                  <span dir="ltr">{participantPhone}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Payment Status Column */}
                      <td className="p-3 whitespace-nowrap">
                        {isRefundedStatus ? (
                          <Badge variant="danger" size="sm">
                            {locale === "ar" ? "مسترجع" : "Remboursé"}
                          </Badge>
                        ) : isPaidInFull ? (
                          <div className="flex flex-col items-start gap-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <Badge variant="success" size="sm">
                                {t("paidInFull")}
                              </Badge>
                              {hasCcpPayment && (
                                <Badge
                                  variant="secondary"
                                  size="sm"
                                  className="bg-indigo-100 text-indigo-800 border-indigo-200 font-bold"
                                >
                                  {cashNetPaid > 0
                                    ? locale === "ar"
                                      ? "CCP + نقدي"
                                      : "CCP + Espèces"
                                    : "CCP"}
                                </Badge>
                              )}
                            </div>
                            {hasCcpPayment && cashNetPaid > 0 && (
                              <span className="text-[11px] text-gray-500 font-medium">
                                {locale === "ar"
                                  ? `CCP: ${ccpPaid.toLocaleString("ar-DZ")} دج • نقدي: ${cashNetPaid.toLocaleString("ar-DZ")} دج`
                                  : `CCP : ${ccpPaid.toLocaleString("fr-DZ")} DZD • Espèces : ${cashNetPaid.toLocaleString("fr-DZ")} DZD`}
                              </span>
                            )}
                          </div>
                        ) : netPaid > 0 ? (
                          <div className="flex flex-col items-start gap-0.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <Badge variant="warning" size="sm">
                                {locale === "ar"
                                  ? `دفع جزئي — المتبقي: ${amountOwed.toLocaleString("ar-DZ")} دج`
                                  : `Partiel — Reste : ${amountOwed.toLocaleString("fr-DZ")} DZD`}
                              </Badge>
                              {hasCcpPayment && (
                                <Badge
                                  variant="secondary"
                                  size="sm"
                                  className="bg-indigo-100 text-indigo-800 border-indigo-200 font-bold"
                                >
                                  CCP
                                </Badge>
                              )}
                            </div>
                            <span className="text-[11px] text-gray-500 font-medium">
                              {locale === "ar"
                                ? `مدفوع: ${netPaid.toLocaleString("ar-DZ")} / ${workshopPrice.toLocaleString("ar-DZ")} دج${hasCcpPayment ? ` (CCP: ${ccpPaid.toLocaleString("ar-DZ")} دج)` : ""}`
                                : `Payé : ${netPaid.toLocaleString("fr-DZ")} / ${workshopPrice.toLocaleString("fr-DZ")} DZD${hasCcpPayment ? ` (CCP : ${ccpPaid.toLocaleString("fr-DZ")} DZD)` : ""}`}
                            </span>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <Badge variant="danger" size="sm">
                              {locale === "ar"
                                ? `غير مدفوع — المتبقي: ${amountOwed.toLocaleString("ar-DZ")} دج`
                                : `Non payé — Reste : ${amountOwed.toLocaleString("fr-DZ")} DZD`}
                            </Badge>
                            {participant.isCcpPaid && (
                              <Badge
                                variant="secondary"
                                size="sm"
                                className="bg-indigo-50 text-indigo-700 border-indigo-200"
                              >
                                CCP (0)
                              </Badge>
                            )}
                          </div>
                        )}
                      </td>

                      {/* Actions Column */}
                      <td className="p-3 text-end whitespace-nowrap">
                        <div className="flex items-center justify-end gap-2">
                          {canAddOrPay && !isPaidInFull && !isRefundedStatus && (
                            <button
                              type="button"
                              onClick={() => openPaymentModal("create", participant)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-primary text-white rounded-full hover:bg-primary/90 shadow-2xs transition-colors cursor-pointer"
                            >
                              <CreditCard className="w-3.5 h-3.5" />
                              <span>
                                {netPaid > 0
                                  ? locale === "ar"
                                    ? "تسديد المتبقي"
                                    : "Régler le reste"
                                  : t("recordPayment")}
                              </span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => toggleHistory(participant.id)}
                            className="px-3 py-1 text-xs font-semibold bg-gray-200 text-gray-800 rounded-full hover:bg-gray-300 cursor-pointer"
                          >
                            {isHistoryVisible ? t("hideHistory") : t("showHistory")}
                          </button>
                          {canEditRoster && (
                            <>
                              <button
                                onClick={() => openParticipantModal("update", participant)}
                                className="w-7 h-7 flex items-center justify-center rounded-full bg-wsmSky hover:opacity-80"
                                title={t("participantFormUpdate")}
                              >
                                <Image src="/update.png" alt="Update" width={14} height={14} />
                              </button>
                              <DeleteButton
                                table="workshopParticipant"
                                id={participant.id}
                                data={{ workshopId: workshop.id }}
                              />
                            </>
                          )}
                        </div>
                      </td>
                    </tr>

                    {/* Expandable History Row: Rendered directly under the corresponding student */}
                    {isHistoryVisible && (
                      <tr key={`history-${participant.id}`} className="bg-gray-50 border-t">
                        <td colSpan={4} className="p-4">
                          <div className="text-sm space-y-3 bg-white p-4 rounded-lg border">
                            <div className="flex justify-between items-center py-1 flex-wrap gap-2">
                              <div className="flex items-center gap-3 flex-wrap">
                                <span className="font-semibold text-gray-700">{t("totalPaid")}</span>
                                <span className="font-bold text-green-700">
                                  {netPaid.toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ")} / {workshopPrice.toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ")} DZD
                                </span>
                                {hasCcpPayment && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-100 text-indigo-800 border border-indigo-200">
                                    CCP: {ccpPaid.toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ")} DZD
                                  </span>
                                )}
                                {Number(participant.totalRefunded || 0) > 0 && (
                                  <span className="text-xs font-semibold text-red-600">
                                    ({locale === "ar" ? "مسترجع:" : "Remboursé :"}{" "}
                                    {Number(participant.totalRefunded).toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ")} DZD)
                                  </span>
                                )}
                              </div>
                              {canAddOrPay && !isPaidInFull && !isRefundedStatus && (
                                <button
                                  type="button"
                                  onClick={() => openPaymentModal("create", participant)}
                                  className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-bold bg-primary text-white rounded-full hover:bg-primary/90 shadow-2xs transition-colors cursor-pointer"
                                >
                                  <CreditCard className="w-3.5 h-3.5" />
                                  <span>
                                    {netPaid > 0
                                      ? locale === "ar"
                                        ? "تسديد المتبقي"
                                        : "Régler le reste"
                                      : t("recordPayment")}
                                  </span>
                                </button>
                              )}
                            </div>

                            {(participant.payments && participant.payments.length > 0) || hasCcpPayment ? (
                              <div className="overflow-x-auto mt-2">
                                <table className="min-w-full text-xs border-collapse">
                                  <thead>
                                    <tr className="bg-gray-100 text-gray-600 border-b">
                                      <th className="p-2 text-start">{t("voucherNumber")}</th>
                                      <th className="p-2 text-start">{t("paidAmountLabel")}</th>
                                      <th className="p-2 text-start">{t("date")}</th>
                                      <th className="p-2 text-center">{t("print")}</th>
                                      <th className="p-2 text-center">{t("refund")}</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y">
                                    {hasCcpPayment && (
                                      <tr key={`ccp-${participant.id}`} className="bg-indigo-50/40 hover:bg-indigo-50/70">
                                        <td className="p-2 font-bold text-indigo-800">
                                          <div className="flex items-center gap-1.5 flex-wrap">
                                            <Badge
                                              variant="secondary"
                                              size="sm"
                                              className="bg-indigo-100 text-indigo-800 border-indigo-300 font-bold"
                                            >
                                              CCP
                                            </Badge>
                                            <span className="text-[11px] font-medium text-indigo-900">
                                              {locale === "ar" ? "خارج الصندوق اليومي" : "Hors caisse"}
                                            </span>
                                          </div>
                                        </td>
                                        <td className="p-2 font-mono font-bold text-indigo-900">
                                          {ccpPaid.toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ")} DZD
                                        </td>
                                        <td className="p-2 text-gray-500">
                                          {participant.ccpPaidAt
                                            ? formatAlgiersDate(participant.ccpPaidAt, locale) || "—"
                                            : "—"}
                                        </td>
                                        <td className="p-2 text-center">
                                          <div className="inline-flex justify-center">
                                            <PrintWorkshopTicketButton
                                              payment={{
                                                id: `ccp-${participant.id}`,
                                                voucherDisplay: "CCP",
                                                isCcp: true,
                                                amount: ccpPaid,
                                                date: participant.ccpPaidAt || new Date(),
                                                isVoided: false,
                                                isPartial: amountOwed > 0,
                                                isRefund: false,
                                                status: "ACTIVE",
                                                remainingBalance: amountOwed,
                                                paymentType: "WORKSHOP",
                                                participant: {
                                                  name: participantName,
                                                  phone: participantPhone,
                                                  chairNumber: participant.chairNumber,
                                                  gender: participant.gender,
                                                },
                                                workshop: {
                                                  title: workshop.title,
                                                  totalPrice: workshopPrice,
                                                  branchName: (workshop as any).branch?.name,
                                                },
                                              }}
                                              amountOwedByParticipant={amountOwed}
                                            />
                                          </div>
                                        </td>
                                        <td className="p-2 text-center">
                                          <span className="text-gray-400">—</span>
                                        </td>
                                      </tr>
                                    )}
                                    {(participant.payments || []).map((p, idx) => {
                                      const voucherDisplay = formatVoucherDisplay(
                                        {
                                          number: p.number || p.id,
                                          issuedAt: p.date,
                                          paymentType: p.paymentType || "WORKSHOP",
                                          isRefund: p.isRefund,
                                          refundForVoucherId: p.refundForVoucherId,
                                          issuingBranchId: p.issuingBranchId,
                                          targetBranchId: p.targetBranchId,
                                          series: p.series,
                                        },
                                        {
                                          branchName: (workshop as any).branch?.name,
                                          isWorkshop: true,
                                        }
                                      );
                                      const isRefundVoucher = Boolean(p.isRefund || p.status === "REFUND");
                                      const isVoidedOnly = Boolean(p.isVoided && p.status !== "REFUNDED");
                                      const isFullyRefundedVoucher = Boolean(p.status === "REFUNDED");
                                      const isPartiallyRefundedVoucher = Boolean(p.status === "PARTIALLY_REFUNDED");

                                      return (
                                        <tr
                                          key={`${p.isFallback ? "fb" : "v"}-${p.id}-${idx}`}
                                          className={`hover:bg-gray-50 ${isVoidedOnly || isFullyRefundedVoucher ? "opacity-60" : ""}`}
                                        >
                                          <td className="p-2 font-mono font-bold text-blue-600">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                              <span className={isVoidedOnly || isFullyRefundedVoucher ? "line-through" : ""}>
                                                {voucherDisplay}
                                              </span>
                                              {isVoidedOnly && (
                                                <Badge variant="danger" size="sm">
                                                  VOIDED
                                                </Badge>
                                              )}
                                              {isRefundVoucher && (
                                                <Badge variant="danger" size="sm">
                                                  REFUND
                                                </Badge>
                                              )}
                                              {isFullyRefundedVoucher && (
                                                <Badge variant="danger" size="sm">
                                                  REFUNDED
                                                </Badge>
                                              )}
                                              {isPartiallyRefundedVoucher && (
                                                <Badge variant="warning" size="sm">
                                                  PARTIAL REFUND
                                                </Badge>
                                              )}
                                            </div>
                                          </td>
                                          <td className={`p-2 font-medium ${isRefundVoucher ? "text-red-600 font-bold" : ""} ${isVoidedOnly || isFullyRefundedVoucher ? "line-through" : ""}`}>
                                            {isRefundVoucher ? "-" : ""}
                                            {Number(p.amount).toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ")} DZD
                                          </td>
                                          <td className="p-2 text-gray-500">
                                            {formatAlgiersDate(p.date, locale) || "—"}
                                          </td>
                                          <td className="p-2 text-center">
                                            <PrintWorkshopTicketButton
                                              payment={{
                                                id: p.number || p.id,
                                                number: p.number || p.id,
                                                voucherDisplay,
                                                amount: p.amount,
                                                date: p.date,
                                                isVoided: p.isVoided,
                                                isPartial: p.isPartial,
                                                isRefund: p.isRefund,
                                                status: p.status,
                                                refundForVoucherId: p.refundForVoucherId,
                                                remainingBalance: p.remainingBalance,
                                                refunds: p.refunds,
                                                paymentType: p.paymentType || "WORKSHOP",
                                                participant: {
                                                  name: participantName,
                                                  phone: participantPhone,
                                                  chairNumber: participant.chairNumber,
                                                  gender: participant.gender,
                                                },
                                                workshop: {
                                                  title: workshop.title,
                                                  totalPrice: workshopPrice,
                                                  branchName: (workshop as any).branch?.name,
                                                },
                                              }}
                                              amountOwedByParticipant={amountOwed}
                                            />
                                          </td>
                                          <td className="p-2 text-center">
                                            {canManageBranch && !p.isFallback && !isRefundVoucher && !isVoidedOnly && !isFullyRefundedVoucher ? (
                                              <RefundForm
                                                payment={{
                                                  id: p.id,
                                                  voucherId: p.id,
                                                  amount: p.amount,
                                                  refunds: p.refunds || [],
                                                  paymentType: "WORKSHOP",
                                                }}
                                              />
                                            ) : (
                                              <span className="text-gray-400">—</span>
                                            )}
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            ) : (
                              <p className="text-xs text-gray-400 py-1">{t("noVouchers")}</p>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}

              {sortedParticipants.length === 0 ? (
                <tr>
                  <td colSpan={4} className="text-sm text-gray-500 text-center py-6">
                    {t("noParticipantsAdded")}
                  </td>
                </tr>
              ) : filteredParticipants.length === 0 ? (
                <tr>
                  <td colSpan={4} className="text-sm text-gray-500 text-center py-8">
                    <div className="flex flex-col items-center gap-2">
                      <p>
                        {t("noParticipantsMatchingSearch", {
                          query: searchQuery.trim(),
                        })}
                      </p>
                      <button
                        type="button"
                        onClick={() => setSearchQuery("")}
                        className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                      >
                        {tCommon("clearSearch")}
                      </button>
                    </div>
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add/Update Participant Modal */}
      {isParticipantModalOpen && participantModalData && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setIsParticipantModalOpen(false)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl relative w-full max-w-lg max-h-[92vh] overflow-y-auto border border-border"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setIsParticipantModalOpen(false)}
              className="absolute top-4 end-4 text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100 z-10 cursor-pointer"
            >
              <Image src="/close.png" alt="close" width={14} height={14} />
            </button>
            <WorkshopParticipantForm
              type={participantModalData.type}
              workshopId={workshop.id}
              workshopTitle={workshop.title}
              workshopPrice={workshopPrice}
              workshopBranchName={(workshop as any).branch?.name}
              data={participantModalData.participant}
              setOpen={setIsParticipantModalOpen}
              onRegisterAndPay={(newParticipant) => {
                setIsParticipantModalOpen(false);
                openPaymentModal("create", newParticipant as FullParticipant, undefined, false);
              }}
            />
          </div>
        </div>
      )}

      {/* Add/Update Payment Modal */}
      {isPaymentModalOpen && paymentModalData && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setIsPaymentModalOpen(false)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl relative w-full max-w-md max-h-[92vh] overflow-y-auto border border-border"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setIsPaymentModalOpen(false)}
              className="absolute top-4 end-4 text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100 z-10 cursor-pointer"
            >
              <Image src="/close.png" alt="close" width={14} height={14} />
            </button>

            {paymentModalData.type === "create" &&
              paymentModalData.allowParticipantSwitch &&
              participantsOwingBalance.length > 0 && (
                <div className="px-5 pt-5 pb-0 space-y-1.5">
                  <label className="block text-xs font-bold text-gray-700">
                    {locale === "ar" ? "اختر التلميذ (المشاركين غير المسددين بالكامل)" : "Sélectionner l'élève (solde restant)"}
                  </label>
                  <select
                    value={paymentModalData.participant?.id ?? ""}
                    onChange={(e) => {
                      const chosen = participantsOwingBalance.find(
                        (p) => p.id === Number(e.target.value)
                      );
                      if (chosen) {
                        setPaymentModalData({
                          ...paymentModalData,
                          participant: chosen,
                          amountOwedByParticipant: getParticipantBalance(chosen).amountOwed,
                        });
                      }
                    }}
                    className="ring-[1.5px] ring-gray-300 p-2 rounded-lg text-sm w-full bg-white font-medium"
                  >
                    {participantsOwingBalance.map((p) => {
                      const bal = getParticipantBalance(p);
                      const pName = p.Student?.name || p.name || `${t("student")} #${p.id}`;
                      return (
                        <option key={p.id} value={p.id}>
                          #{p.chairNumber} {pName} —{" "}
                          {locale === "ar"
                            ? `متبقي ${bal.amountOwed.toLocaleString("ar-DZ")} دج (مدفوع ${bal.netPaid.toLocaleString("ar-DZ")} دج)`
                            : `Reste ${bal.amountOwed.toLocaleString("fr-DZ")} DZD (payé ${bal.netPaid.toLocaleString("fr-DZ")} DZD)`}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}

            {paymentModalData.participant && (
              <WorkshopPaymentForm
                key={`${paymentModalData.type}-${paymentModalData.participant.id}-${paymentModalData.payment?.id ?? "new"}`}
                type={paymentModalData.type}
                participant={paymentModalData.participant}
                workshop={{ ...workshop, totalPrice: workshopPrice }}
                data={paymentModalData.payment}
                setOpen={setIsPaymentModalOpen}
                amountOwedByParticipant={paymentModalData.amountOwedByParticipant}
              />
            )}
          </div>
        </div>
      )}
    </>
  );
};

export default WorkshopRoster;
