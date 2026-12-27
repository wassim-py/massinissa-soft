"use client";

import React, {
  useState,
  useEffect,
  useMemo,
  useRef,
  startTransition,
} from "react";
import { useRouter } from "@/i18n/navigation";
import { Link } from "@/i18n/navigation";
import Image from "next/image";
import { useFormStatus } from "react-dom";
import { useActionState } from "react";
import {
  saveWorkshopAttendance,
  markSingleWorkshopAttendanceAction,
} from "@/lib/actions";
import { executeWithRetry } from "@/lib/retryUtils";
import { notifyAttendanceChanged } from "@/lib/attendanceEvents";
import { matchesWorkshopParticipantSearch } from "@/lib/workshopSearch";
import { formatVoucherDisplay } from "@/lib/voucherUtils";
import { formatAlgiersTime } from "@/lib/algiersDate";
import { toast } from "react-toastify";
import { useTranslations, useLocale } from "next-intl";
import { Badge } from "@/components/ui/Badge";
import { FilterTabs } from "@/components/ui/FilterTabs";
import PrintWorkshopTicketButton from "@/components/PrintWorkshopTicketButton";
import WorkshopParticipantForm from "@/components/forms/WorkshopParticipantForm";
import EnrollExistingWorkshopParticipantTab from "@/components/forms/EnrollExistingWorkshopParticipantTab";
import WorkshopPaymentForm from "@/components/forms/WorkshopPaymentForm";
import { Check, X, UserPlus, Loader2 } from "lucide-react";

type AttendanceStatus = "PRESENT" | "ABSENT";

export type WorkshopRosterPayment = {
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
};

export type WorkshopAttendanceParticipant = {
  id: number;
  workshopId: number;
  studentId: string;
  globalNumber?: number | null;
  chairNumber?: number | null;
  gender: string;
  name: string;
  phone?: string | null;
  parentPhones?: string[];
  status: string;
  totalPaid: number;
  totalRefunded: number;
  isCcpPaid: boolean;
  ccpPaidAmount: number;
  ccpPaidAt?: string | null;
  payments: WorkshopRosterPayment[];
};

export type WorkshopAttendanceRecord = {
  id: number;
  sessionId: number;
  studentId: string;
  status: string;
};

export type WorkshopAttendanceHeader = {
  id: number;
  title: string;
  totalPrice: number;
  branchId: number;
  branchName?: string | null;
  teacherName: string;
};

export type WorkshopSessionSummary = {
  id: number;
  startsAt: string | Date;
  endsAt: string | Date;
  sessionNumber: number;
};

const SubmitButton = ({ disabled }: { disabled?: boolean }) => {
  const { pending } = useFormStatus();
  const tAtt = useTranslations("attendance");
  return (
    <button
      type="submit"
      disabled={pending || disabled}
      className="w-full sm:w-auto text-base font-bold bg-blue-600 hover:bg-blue-700 text-white py-3 sm:py-2.5 px-8 rounded-lg transition-colors disabled:bg-blue-300 disabled:cursor-not-allowed shadow-sm cursor-pointer"
    >
      {pending ? tAtt("saving") : tAtt("saveAttendanceAndBooks")}
    </button>
  );
};

export default function WorkshopAttendanceRoster({
  workshop,
  session,
  participants,
  existingRecords,
  initialSearch = "",
  canRegisterParticipant = true,
  canRecordPayment = true,
}: {
  workshop: WorkshopAttendanceHeader;
  session: WorkshopSessionSummary;
  participants: WorkshopAttendanceParticipant[];
  existingRecords: WorkshopAttendanceRecord[];
  initialSearch?: string;
  canRegisterParticipant?: boolean;
  canRecordPayment?: boolean;
}) {
  const router = useRouter();
  const t = useTranslations("workshops");
  const tAtt = useTranslations("attendance");
  const tSearch = useTranslations("search");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const isAr = locale === "ar";
  const dateLocale = isAr ? "ar-DZ" : "fr-DZ";

  const workshopPrice = Number(workshop.totalPrice || 0);

  const [searchTerm, setSearchTerm] = useState(initialSearch || "");
  const [debouncedSearch, setDebouncedSearch] = useState(initialSearch || "");
  const [isRegisterModalOpen, setIsRegisterModalOpen] = useState(false);
  const [activeRegisterTab, setActiveRegisterTab] = useState<
    "create" | "enroll_existing"
  >("create");

  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [selectedParticipantForPayment, setSelectedParticipantForPayment] =
    useState<any>(null);

  useEffect(() => {
    if (!searchTerm.trim()) {
      setDebouncedSearch("");
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedSearch(searchTerm);
    }, 150);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  const activeParticipants = useMemo(() => {
    const filtered = (participants || []).filter((p) => {
      const cashNet = Math.max(0, Number(p.totalPaid || 0) - Number(p.totalRefunded || 0));
      const ccpPaid = p.isCcpPaid ? Math.max(0, Number(p.ccpPaidAmount || 0)) : 0;
      const netPaid = cashNet + ccpPaid;
      const isRefunded =
        p.status === "REFUNDED" || (Number(p.totalRefunded || 0) > 0 && netPaid <= 0);
      const isInactive = p.status === "SUSPENDED" || p.status === "INACTIVE";
      return !isRefunded && !isInactive;
    });

    let boyCounter = 0;
    let girlCounter = 0;
    for (const p of filtered) {
      if (p.chairNumber) {
        if (p.gender === "FEMALE" && p.chairNumber > girlCounter) {
          girlCounter = p.chairNumber;
        } else if (p.gender !== "FEMALE" && p.chairNumber > boyCounter) {
          boyCounter = p.chairNumber;
        }
      }
    }

    const withChairs: WorkshopAttendanceParticipant[] = [];
    for (const p of filtered) {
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
      withChairs.push({ ...p, chairNumber: num });
    }

    return withChairs.sort((a, b) => {
      const chairA = a.chairNumber ?? 0;
      const chairB = b.chairNumber ?? 0;
      if (chairA !== chairB) return chairA - chairB;
      const weightA = a.gender === "MALE" ? 0 : 1;
      const weightB = b.gender === "MALE" ? 0 : 1;
      if (weightA !== weightB) return weightA - weightB;
      return a.id - b.id;
    });
  }, [participants]);

  const filteredParticipants = useMemo(() => {
    if (!debouncedSearch.trim()) return activeParticipants;
    return activeParticipants.filter((p) =>
      matchesWorkshopParticipantSearch(p, debouncedSearch)
    );
  }, [activeParticipants, debouncedSearch]);

  const [attendance, setAttendance] = useState<Record<number, AttendanceStatus>>(
    () => {
      const initialState: Record<number, AttendanceStatus> = {};
      activeParticipants.forEach((participant) => {
        const record = existingRecords.find(
          (r) => r.studentId === participant.studentId
        );
        initialState[participant.id] =
          record?.status === "PRESENT" ? "PRESENT" : "ABSENT";
      });
      return initialState;
    }
  );

  const existingRecordsRef = useRef(existingRecords);
  useEffect(() => {
    existingRecordsRef.current = existingRecords;
  }, [existingRecords]);

  const persistedStatusRef = useRef<Record<number, AttendanceStatus | null>>(
    Object.fromEntries(
      activeParticipants.map((participant) => {
        const record = existingRecords.find(
          (r) => r.studentId === participant.studentId
        );
        return [
          participant.id,
          record?.status === "PRESENT"
            ? "PRESENT"
            : record?.status === "ABSENT"
            ? "ABSENT"
            : null,
        ];
      })
    )
  );
  const requestSeqRef = useRef<Record<number, number>>({});
  const inFlightByParticipantRef = useRef<Record<number, number>>({});
  const [savingCount, setSavingCount] = useState(0);

  // Sync newly registered participants or refreshed server records without overwriting user choices
  useEffect(() => {
    const latestRecords = existingRecordsRef.current;
    setAttendance((prev) => {
      let changed = false;
      const next = { ...prev };
      activeParticipants.forEach((participant) => {
        const record = latestRecords.find(
          (r) => r.studentId === participant.studentId
        );
        if (next[participant.id] === undefined) {
          next[participant.id] =
            record?.status === "PRESENT" ? "PRESENT" : "ABSENT";
          changed = true;
        }
        if (persistedStatusRef.current[participant.id] === undefined) {
          persistedStatusRef.current[participant.id] =
            record?.status === "PRESENT"
              ? "PRESENT"
              : record?.status === "ABSENT"
              ? "ABSENT"
              : null;
        }
      });
      return changed ? next : prev;
    });
  }, [activeParticipants, existingRecords]);

  const handleStatusChange = (
    participant: WorkshopAttendanceParticipant,
    status: AttendanceStatus
  ) => {
    const participantId = participant.id;
    const currentUiStatus = attendance[participantId] ?? "ABSENT";
    const currentPersistedStatus =
      persistedStatusRef.current[participantId] ?? null;

    if (
      currentUiStatus === status &&
      currentPersistedStatus === status &&
      !(inFlightByParticipantRef.current[participantId] > 0)
    ) {
      return;
    }

    const previousUiStatus = currentUiStatus;
    const seq = (requestSeqRef.current[participantId] || 0) + 1;
    requestSeqRef.current[participantId] = seq;

    setAttendance((prev) => ({ ...prev, [participantId]: status }));

    inFlightByParticipantRef.current[participantId] =
      (inFlightByParticipantRef.current[participantId] || 0) + 1;
    setSavingCount((c) => c + 1);

    executeWithRetry(() =>
      markSingleWorkshopAttendanceAction({
        sessionId: session.id,
        participantId,
        status,
      })
    )
      .then((res) => {
        if (!res.success) {
          if (requestSeqRef.current[participantId] === seq) {
            setAttendance((prev) => ({
              ...prev,
              [participantId]: previousUiStatus,
            }));
          }
          toast.error(res.message);
        } else {
          if (requestSeqRef.current[participantId] === seq) {
            persistedStatusRef.current[participantId] = status;
          }
          notifyAttendanceChanged({
            lessonId: -session.id,
            source: "single-workshop-attendance",
          });
        }
      })
      .catch((err: any) => {
        if (requestSeqRef.current[participantId] === seq) {
          setAttendance((prev) => ({
            ...prev,
            [participantId]: previousUiStatus,
          }));
        }
        toast.error(
          err?.message ||
            (isAr
              ? "فشل في حفظ الحضور"
              : "Erreur de mise à jour de présence")
        );
      })
      .finally(() => {
        inFlightByParticipantRef.current[participantId] = Math.max(
          0,
          (inFlightByParticipantRef.current[participantId] || 1) - 1
        );
        setSavingCount((c) => Math.max(0, c - 1));
      });
  };

  const { presentCount, absentCount } = useMemo(() => {
    let present = 0;
    let absent = 0;
    for (const p of activeParticipants) {
      if ((attendance[p.id] ?? "ABSENT") === "PRESENT") {
        present += 1;
      } else {
        absent += 1;
      }
    }
    return { presentCount: present, absentCount: absent };
  }, [activeParticipants, attendance]);

  const saveAttendanceWithId = saveWorkshopAttendance.bind(null, session.id);
  const [state, formAction] = useActionState(saveAttendanceWithId, {
    success: false,
    error: false,
    message: "",
  });

  useEffect(() => {
    if (state?.success) {
      toast.success(state.message);
      notifyAttendanceChanged({
        lessonId: -session.id,
        source: "save-workshop-attendance",
      });
      startTransition(() => {
        router.refresh();
      });
    }
    if (state?.error && state.message) {
      toast.error(state.message);
    }
  }, [state, session.id, router]);

  const getParticipantBalance = (participant: {
    totalPaid?: number | any;
    totalRefunded?: number | any;
    isCcpPaid?: boolean;
    ccpPaidAmount?: number | any;
    status?: string;
  }) => {
    const totalPaid = Number(participant.totalPaid || 0);
    const totalRefunded = Number(participant.totalRefunded || 0);
    const cashNetPaid = Math.max(0, totalPaid - totalRefunded);
    const ccpPaid = participant.isCcpPaid
      ? Math.max(0, Number(participant.ccpPaidAmount || 0))
      : 0;
    const netPaid = cashNetPaid + ccpPaid;
    const isPaidInFull =
      workshopPrice <= 0 ? true : netPaid >= workshopPrice - 0.01;
    const amountOwed = isPaidInFull
      ? 0
      : Math.max(0, Math.round((workshopPrice - netPaid) * 100) / 100);
    return {
      cashNetPaid,
      ccpPaid,
      netPaid,
      isPaidInFull,
      amountOwed,
    };
  };

  const openPaymentModal = (participant: any) => {
    setSelectedParticipantForPayment(participant);
    setIsPaymentModalOpen(true);
  };

  const buildLatestTicketPayment = (
    participant: WorkshopAttendanceParticipant,
    amountOwed: number,
    ccpPaid: number
  ) => {
    const activeCashPayments = (participant.payments || []).filter(
      (p) => !p.isVoided && !p.isRefund && p.status !== "REFUNDED"
    );
    const latestCash =
      activeCashPayments.length > 0
        ? activeCashPayments.reduce((latest, cur) =>
            new Date(cur.date).getTime() > new Date(latest.date).getTime()
              ? cur
              : latest
          )
        : null;

    const hasCcp = Boolean(participant.isCcpPaid && ccpPaid > 0);

    if (latestCash) {
      const voucherDisplay = formatVoucherDisplay(
        {
          number: latestCash.number || latestCash.id,
          issuedAt: latestCash.date,
          paymentType: latestCash.paymentType || "WORKSHOP",
          isRefund: latestCash.isRefund,
          refundForVoucherId: latestCash.refundForVoucherId,
          issuingBranchId: latestCash.issuingBranchId,
          targetBranchId: latestCash.targetBranchId,
          series: latestCash.series,
        },
        {
          branchName: workshop.branchName || undefined,
          isWorkshop: true,
        }
      );
      return {
        id: latestCash.number || latestCash.id,
        number: latestCash.number || latestCash.id,
        voucherDisplay,
        amount: latestCash.amount,
        date: latestCash.date,
        isVoided: latestCash.isVoided,
        isPartial: latestCash.isPartial,
        isRefund: latestCash.isRefund,
        status: latestCash.status,
        refundForVoucherId: latestCash.refundForVoucherId,
        remainingBalance: latestCash.remainingBalance,
        refunds: latestCash.refunds,
        paymentType: latestCash.paymentType || "WORKSHOP",
        participant: {
          name: participant.name,
          phone: participant.phone ?? null,
          chairNumber: participant.chairNumber,
          gender: participant.gender,
        },
        workshop: {
          title: workshop.title,
          totalPrice: workshopPrice,
          branchName: workshop.branchName || undefined,
        },
      };
    }

    if (hasCcp) {
      return {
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
          name: participant.name,
          phone: participant.phone ?? null,
          chairNumber: participant.chairNumber,
          gender: participant.gender,
        },
        workshop: {
          title: workshop.title,
          totalPrice: workshopPrice,
          branchName: workshop.branchName || undefined,
        },
      };
    }

    return null;
  };

  return (
    <>
      {/* Page Header: Title, Badges, and Smart Search Bar (matching AttendanceRoster) */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between border-b border-border pb-4 mb-6 gap-4 mt-2 font-sans">
        <div>
          <h1 className="text-page-title text-gray-900">
            {tAtt("attendanceFor", { group: workshop.title })}
          </h1>
          <div className="flex flex-wrap items-center gap-2 mt-3 text-table-body">
            <Badge variant="warning" size="md">
              {tAtt("workshopBadge")}
            </Badge>
            <Badge variant="primary" size="md">
              {isAr
                ? `الحصة ${session.sessionNumber}`
                : `Séance ${session.sessionNumber}`}
            </Badge>
            <Badge variant="accent" size="md">
              {isAr
                ? `السعر: ${workshopPrice.toLocaleString("ar-DZ")} DZD`
                : `Prix : ${workshopPrice.toLocaleString("fr-DZ")} DZD`}
            </Badge>
            {workshop.branchName && (
              <Badge variant="secondary" size="md">
                {tAtt("branch")}: {workshop.branchName}
              </Badge>
            )}
            <Badge variant="neutral" size="md">
              {tAtt("teacher")}: {workshop.teacherName}
            </Badge>
            <Badge variant="primary" size="md" className="font-semibold">
              {new Date(session.startsAt).toLocaleDateString(dateLocale, {
                weekday: "long",
                year: "numeric",
                month: "long",
                day: "numeric",
                timeZone: "Africa/Algiers",
              })}
              <span className="ms-1.5 font-mono" dir="ltr">
                ({formatAlgiersTime(session.startsAt, locale)} -{" "}
                {formatAlgiersTime(session.endsAt, locale)})
              </span>
            </Badge>
          </div>
        </div>

        {/* Smart Search Bar */}
        <div className="w-full md:w-auto flex items-center gap-2 text-table-body rounded-lg border border-border bg-surface px-3 py-1.5 shadow-xs focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20 transition-all">
          <Image
            src="/search.png"
            alt=""
            width={14}
            height={14}
            className="opacity-60 shrink-0"
          />
          <input
            type="text"
            placeholder={t("searchParticipantsPlaceholder")}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full sm:w-[260px] md:w-[280px] p-0 bg-transparent outline-none text-gray-800 placeholder:text-muted text-table-body"
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm("")}
              className="text-muted hover:text-gray-700 transition-colors p-0.5 rounded-full hover:bg-surface-subtle cursor-pointer"
              title={tSearch("clearSearch")}
              aria-label={tSearch("clearSearch")}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Top action bar: Summary, Present/Absent counts, Payment Legend, and Register Student button */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4 p-3 bg-gray-50 border border-gray-200 rounded-xl font-sans">
        <div className="flex items-center gap-2 text-xs text-gray-600 flex-wrap">
          <span>
            {t("participantsTitle", { count: activeParticipants.length })}
          </span>
          {activeParticipants.length > 0 && (
            <>
              <Badge variant="success" size="sm">
                {t("presentCount", { count: presentCount })}
              </Badge>
              <Badge variant="danger" size="sm">
                {t("absentCount", { count: absentCount })}
              </Badge>
              {savingCount > 0 && (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />
              )}
            </>
          )}
          {debouncedSearch.trim() && (
            <span className="px-2 py-0.5 bg-blue-100 text-blue-800 font-semibold rounded-full text-[11px]">
              {isAr
                ? `${filteredParticipants.length} تم العثور عليهم`
                : `${filteredParticipants.length} trouvé(s)`}
            </span>
          )}

          {/* Payment Status Indicators Legend */}
          <div className="flex items-center gap-1.5 ms-auto sm:ms-2 flex-wrap">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-950 border border-emerald-300 text-[11px] font-semibold">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
              {t("paidInFull")}
            </span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 text-amber-950 border border-amber-300 text-[11px] font-semibold">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500"></span>
              {isAr ? "دفع جزئي" : "Partiel"}
            </span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-100 text-rose-950 border border-rose-300 text-[11px] font-semibold">
              <span className="w-1.5 h-1.5 rounded-full bg-rose-500"></span>
              {isAr ? "غير مدفوع" : "Non payé"}
            </span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-950 border border-indigo-300 text-[11px] font-semibold">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-500"></span>
              CCP
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {canRegisterParticipant && (
            <button
              type="button"
              onClick={() => {
                setActiveRegisterTab("create");
                setIsRegisterModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors shadow-xs cursor-pointer active:scale-95"
            >
              <UserPlus className="w-4 h-4" />
              <span>{tAtt("registerStudentBtn")}</span>
            </button>
          )}
        </div>
      </div>

      {/* Participants Attendance Roster List (matching AttendanceRoster card layout) */}
      <div className="space-y-3 font-sans">
        {filteredParticipants.length === 0 ? (
          <div className="p-8 text-center bg-gray-50/50 rounded-xl border border-dashed border-gray-300 font-sans">
            <p className="text-sm font-medium text-gray-600">
              {searchTerm.trim()
                ? t("noParticipantsMatchingSearch", {
                    query: searchTerm.trim(),
                  })
                : t("noParticipantsAdded")}
            </p>
            {searchTerm.trim() && (
              <button
                type="button"
                onClick={() => setSearchTerm("")}
                className="mt-2 text-xs font-semibold text-blue-600 hover:text-blue-800 underline cursor-pointer"
              >
                {tCommon("clearSearch")}
              </button>
            )}
            {canRegisterParticipant && !searchTerm.trim() && (
              <div className="mt-4">
                <button
                  type="button"
                  onClick={() => {
                    setActiveRegisterTab("create");
                    setIsRegisterModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors shadow-xs cursor-pointer"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>{tAtt("registerStudentBtn")}</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          filteredParticipants.map((participant) => {
            const currentStatus = attendance[participant.id] ?? "ABSENT";
            const isGirl = participant.gender === "FEMALE";
            const { cashNetPaid, ccpPaid, netPaid, isPaidInFull, amountOwed } =
              getParticipantBalance(participant);
            const hasCcpPayment = Boolean(participant.isCcpPaid && ccpPaid > 0);

            const statusBubble = isPaidInFull
              ? { text: t("paidInFull"), color: "bg-green-500" }
              : netPaid > 0
              ? {
                  text: isAr
                    ? `دفع جزئي — المتبقي: ${amountOwed.toLocaleString("ar-DZ")} دج`
                    : `Partiel — Reste : ${amountOwed.toLocaleString("fr-DZ")} DZD`,
                  color: "bg-yellow-500",
                }
              : {
                  text: isAr
                    ? `غير مدفوع — المتبقي: ${amountOwed.toLocaleString("ar-DZ")} دج`
                    : `Non payé — Reste : ${amountOwed.toLocaleString("fr-DZ")} DZD`,
                  color: "bg-red-500",
                };

            const latestTicketPayment = buildLatestTicketPayment(
              participant,
              amountOwed,
              ccpPaid
            );

            return (
              <div
                key={participant.id}
                className={`p-3.5 sm:p-4 rounded-xl border transition-all ${
                  currentStatus === "PRESENT"
                    ? "bg-emerald-50/40 border-emerald-300 shadow-2xs"
                    : "bg-rose-50/40 border-rose-300 shadow-2xs"
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  {/* Left: Student Identity + Chair # + Payment Status */}
                  <div className="flex items-center gap-3 min-w-0">
                    <button
                      type="button"
                      onClick={() =>
                        handleStatusChange(
                          participant,
                          currentStatus === "PRESENT" ? "ABSENT" : "PRESENT"
                        )
                      }
                      title={
                        isAr
                          ? `رقم المعرف: #${participant.globalNumber ?? participant.id} (انقر للتبديل بين حاضر وغائب)`
                          : `N° ID : #${participant.globalNumber ?? participant.id} (Cliquer pour basculer présent/absent)`
                      }
                      className={`w-9 h-9 sm:w-10 sm:h-10 rounded-full flex items-center justify-center font-bold text-xs shrink-0 cursor-pointer select-none transition-all duration-150 active:scale-95 hover:opacity-90 ${
                        currentStatus === "PRESENT"
                          ? "bg-emerald-600 text-white shadow-2xs ring-2 ring-emerald-500/25"
                          : "bg-rose-600 text-white shadow-2xs ring-2 ring-rose-500/25"
                      }`}
                    >
                      <span className="font-mono text-xs font-bold leading-none tracking-tight">
                        #{participant.globalNumber ?? participant.chairNumber ?? participant.id}
                      </span>
                    </button>

                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        {participant.studentId ? (
                          <Link
                            href={`/list/students/${participant.studentId}`}
                            className="font-bold text-gray-900 text-sm hover:text-primary hover:underline transition-colors"
                          >
                            {participant.name}
                          </Link>
                        ) : (
                          <span className="font-bold text-gray-900 text-sm">
                            {participant.name}
                          </span>
                        )}

                        {participant.chairNumber != null && (
                          <span
                            className={`inline-flex items-center justify-center font-bold px-2 py-0.5 rounded-full text-[11px] shrink-0 ${
                              isGirl
                                ? "bg-pink-100 text-pink-700 border border-pink-300"
                                : "bg-blue-100 text-blue-700 border border-blue-300"
                            }`}
                            title={isGirl ? t("girl") : t("boy")}
                          >
                            #{participant.chairNumber}
                          </span>
                        )}

                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${statusBubble.color}`}
                        />

                        {/* Payment Status Badge */}
                        {isPaidInFull ? (
                          <Badge variant="success" size="sm" withDot>
                            {t("paidInFull")}
                          </Badge>
                        ) : netPaid > 0 ? (
                          <Badge variant="warning" size="sm" withDot>
                            {isAr
                              ? `دفع جزئي — المتبقي: ${amountOwed.toLocaleString("ar-DZ")} دج`
                              : `Partiel — Reste : ${amountOwed.toLocaleString("fr-DZ")} DZD`}
                          </Badge>
                        ) : (
                          <Badge variant="danger" size="sm" withDot>
                            {isAr
                              ? `غير مدفوع — المتبقي: ${amountOwed.toLocaleString("ar-DZ")} دج`
                              : `Non payé — Reste : ${amountOwed.toLocaleString("fr-DZ")} DZD`}
                          </Badge>
                        )}

                        {hasCcpPayment && (
                          <Badge
                            variant="secondary"
                            size="sm"
                            className="bg-indigo-100 text-indigo-800 border-indigo-200 font-bold"
                          >
                            {cashNetPaid > 0
                              ? isAr
                                ? "CCP + نقدي"
                                : "CCP + Espèces"
                              : "CCP"}
                          </Badge>
                        )}

                        {participant.phone && participant.phone !== "-" && (
                          <span
                            className="text-[11px] text-gray-400 font-mono"
                            dir="ltr"
                          >
                            {participant.phone}
                          </span>
                        )}
                      </div>

                      {/* Sub-line: Payment Details Summary */}
                      <div className="flex items-center gap-2 text-xs text-gray-500 mt-0.5 flex-wrap">
                        <span
                          className={
                            !isPaidInFull ? "font-semibold text-rose-600" : ""
                          }
                        >
                          {isAr
                            ? `مدفوع: ${netPaid.toLocaleString("ar-DZ")} / ${workshopPrice.toLocaleString("ar-DZ")} دج`
                            : `Payé : ${netPaid.toLocaleString("fr-DZ")} / ${workshopPrice.toLocaleString("fr-DZ")} DZD`}
                        </span>
                        {hasCcpPayment && (
                          <>
                            <span>•</span>
                            <span className="text-indigo-700 font-medium">
                              {isAr
                                ? `CCP: ${ccpPaid.toLocaleString("ar-DZ")} دج${cashNetPaid > 0 ? ` • نقدي: ${cashNetPaid.toLocaleString("ar-DZ")} دج` : ""}`
                                : `CCP : ${ccpPaid.toLocaleString("fr-DZ")} DZD${cashNetPaid > 0 ? ` • Espèces : ${cashNetPaid.toLocaleString("fr-DZ")} DZD` : ""}`}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right: Present/Absent Buttons + Record Payment + Print Ticket */}
                  <div className="flex flex-wrap sm:flex-nowrap items-center justify-end gap-2 shrink-0">
                    <div className="flex items-center gap-1.5 flex-1 sm:flex-initial">
                      {/* Present Button (Emerald) */}
                      <button
                        type="button"
                        onClick={() => handleStatusChange(participant, "PRESENT")}
                        className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg transition-all duration-150 select-none cursor-pointer active:scale-[0.98] ${
                          currentStatus === "PRESENT"
                            ? "bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs ring-2 ring-emerald-500/25 border border-emerald-600"
                            : "bg-emerald-50/70 text-emerald-800 border border-emerald-200/70 hover:bg-emerald-100 hover:border-emerald-300"
                        }`}
                      >
                        <Check
                          className={`w-3.5 h-3.5 stroke-[2.5] ${
                            currentStatus === "PRESENT"
                              ? "text-white"
                              : "text-emerald-700"
                          }`}
                        />
                        <span>{tAtt("present")}</span>
                      </button>

                      {/* Absent Button (Rose) */}
                      <button
                        type="button"
                        onClick={() => handleStatusChange(participant, "ABSENT")}
                        className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg transition-all duration-150 select-none cursor-pointer active:scale-[0.98] ${
                          currentStatus === "ABSENT"
                            ? "bg-rose-600 hover:bg-rose-700 text-white shadow-xs ring-2 ring-rose-500/25 border border-rose-600"
                            : "bg-rose-50/70 text-rose-800 border border-rose-200/70 hover:bg-rose-100 hover:border-rose-300"
                        }`}
                      >
                        <X
                          className={`w-3.5 h-3.5 stroke-[2.5] ${
                            currentStatus === "ABSENT"
                              ? "text-white"
                              : "text-rose-700"
                          }`}
                        />
                        <span>{tAtt("absent")}</span>
                      </button>
                    </div>

                    {/* Payment & Print Ticket Actions */}
                    <div className="flex items-center gap-1.5 shrink-0">
                      {canRecordPayment && !isPaidInFull && (
                        <button
                          type="button"
                          onClick={() => openPaymentModal(participant)}
                          className="px-3 py-1.5 text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200 rounded-lg hover:bg-blue-100 transition-colors cursor-pointer"
                        >
                          {netPaid > 0
                            ? isAr
                              ? "تسديد المتبقي"
                              : "Régler le reste"
                            : tAtt("issueVoucher")}
                        </button>
                      )}

                      {latestTicketPayment && (
                        <PrintWorkshopTicketButton
                          payment={latestTicketPayment}
                          amountOwedByParticipant={amountOwed}
                        />
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Save Form (submits ALL active participants even when search filter is active) */}
      <form
        action={formAction}
        className="mt-6 flex justify-stretch sm:justify-end"
      >
        {activeParticipants.map((participant) => (
          <input
            key={`hidden-attendance-${participant.id}`}
            type="hidden"
            name={`attendance[${participant.id}]`}
            value={attendance[participant.id] ?? "ABSENT"}
          />
        ))}
        <SubmitButton disabled={activeParticipants.length === 0} />
      </form>

      {/* Two-Tab Student Registration Modal (matching AttendanceRoster) */}
      {isRegisterModalOpen && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          onClick={() => setIsRegisterModalOpen(false)}
        >
          <div
            className="bg-surface p-6 rounded-xl border border-border shadow-xl relative w-[90%] md:w-[70%] lg:w-[60%] xl:w-[50%] 2xl:w-[40%] max-h-[90vh] overflow-y-auto space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="absolute top-4 end-4 cursor-pointer p-1.5 rounded-lg text-muted hover:text-gray-900 hover:bg-surface-subtle transition-colors z-10"
              onClick={() => setIsRegisterModalOpen(false)}
            >
              <Image
                src="/close.png"
                alt={tCommon("cancel")}
                width={14}
                height={14}
              />
            </button>

            <div className="pt-1">
              <FilterTabs
                tabs={[
                  {
                    id: "create",
                    label: isAr ? "إنشاء تلميذ جديد" : "Créer un nouvel élève",
                  },
                  {
                    id: "enroll_existing",
                    label: isAr
                      ? "تسجيل تلميذ مسجل مسبقاً"
                      : "Inscrire un élève existant",
                  },
                ]}
                activeTab={activeRegisterTab}
                onTabChange={(tabId) =>
                  setActiveRegisterTab(tabId as "create" | "enroll_existing")
                }
                size="md"
              />
            </div>

            <div className="p-1">
              {activeRegisterTab === "create" ? (
                <WorkshopParticipantForm
                  type="create"
                  workshopId={workshop.id}
                  workshopTitle={workshop.title}
                  workshopPrice={workshopPrice}
                  workshopBranchName={workshop.branchName || undefined}
                  setOpen={setIsRegisterModalOpen}
                  hideExistingSearch
                  onSuccess={() => {
                    setSearchTerm("");
                    notifyAttendanceChanged({
                      lessonId: -session.id,
                      source: "register-workshop-participant",
                    });
                    startTransition(() => {
                      router.refresh();
                    });
                  }}
                  onRegisterAndPay={(newParticipant) => {
                    setSearchTerm("");
                    setIsRegisterModalOpen(false);
                    openPaymentModal(newParticipant);
                    notifyAttendanceChanged({
                      lessonId: -session.id,
                      source: "register-workshop-participant",
                    });
                    startTransition(() => {
                      router.refresh();
                    });
                  }}
                />
              ) : (
                <EnrollExistingWorkshopParticipantTab
                  workshopId={workshop.id}
                  workshopTitle={workshop.title}
                  workshopPrice={workshopPrice}
                  workshopBranchName={workshop.branchName || undefined}
                  onClose={() => setIsRegisterModalOpen(false)}
                  onSuccess={() => {
                    setSearchTerm("");
                    notifyAttendanceChanged({
                      lessonId: -session.id,
                      source: "register-workshop-participant",
                    });
                    startTransition(() => {
                      router.refresh();
                    });
                  }}
                  onEnrollAndPay={(newParticipant) => {
                    setSearchTerm("");
                    setIsRegisterModalOpen(false);
                    openPaymentModal(newParticipant);
                    notifyAttendanceChanged({
                      lessonId: -session.id,
                      source: "register-workshop-participant",
                    });
                    startTransition(() => {
                      router.refresh();
                    });
                  }}
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Workshop Payment Modal */}
      {isPaymentModalOpen && selectedParticipantForPayment && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-xs z-[80] flex items-center justify-center p-4 overflow-y-auto"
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
            <WorkshopPaymentForm
              type="create"
              participant={selectedParticipantForPayment}
              workshop={{
                id: workshop.id,
                title: workshop.title,
                totalPrice: workshopPrice,
                branchId: workshop.branchId,
                branchName: workshop.branchName || undefined,
              }}
              amountOwedByParticipant={
                getParticipantBalance(selectedParticipantForPayment).amountOwed
              }
              setOpen={setIsPaymentModalOpen}
              onSuccess={() => {
                startTransition(() => {
                  router.refresh();
                });
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}
