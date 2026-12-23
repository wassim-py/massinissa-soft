"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import Link from "next/link";
import { Voucher, VoucherEdit, Refund } from "@prisma/client";
import dynamic from "next/dynamic";

const PaymentForm = dynamic(() => import("./forms/PaymentForm"), { ssr: false });
import PrintTicketButton from "./PrintTicketButton";
import {
  formatVoucherDisplay,
  formatPaymentDate,
  formatPaymentTime,
  formatPaymentDateTime,
  buildVoucherBundleForPrint,
} from "@/lib/voucherUtils";
import { transferEnrollmentCredit, cancelEnrollmentTransfer, createRefund, editVoucher } from "@/lib/actions";
import {
  computeStudentSessionFee,
  computeStudentConsumedSessions,
  computeStudentCreditAndSessions,
  computeSuspensionDebtBreakdown,
  computePostRevisionEnrollmentGapInfo,
  resolvePayerCredit,
  computeEnrollmentInscriptionStatus,
  isLessonApplicableToEnrollment,
  formatDiscountBadgeLabel,
} from "@/lib/studentBilling";
import { toast } from "react-toastify";
import { Card, CardContent } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SearchableGroupSelect } from "@/components/ui/SearchableGroupSelect";
import { AlertTriangle, Building2, Clock, CheckCircle2, AlertCircle, Sparkles, ShieldAlert, Tag, ArrowRightLeft, RotateCcw, ChevronDown, ChevronUp, Users } from "lucide-react";
import { useTranslations, useLocale } from "next-intl";

export type ExtendedTransferItem = {
  id: number;
  fromEnrollmentId: number;
  toEnrollmentId: number;
  transferredSessions: number;
  amount?: any;
  notes?: string | null;
  transferredAt: Date | string;
  transferredBy: string;
  fromClass?: { id: number; name: string; branchId: number; pricePerCycle?: any; branch?: { id: number; name: string } };
  toClass?: { id: number; name: string; branchId: number; pricePerCycle?: any; branch?: { id: number; name: string } };
};

export type ExtendedEnrollmentItem = {
  id: number;
  classId: number;
  enrolledAt: Date | string;
  inscriptionFeeCharged: boolean;
  inscriptionFeeAmount?: number | null;
  feeOverriddenByOwner: boolean;
  feeOverrideNote?: string | null;
  isNonPayer?: boolean;
  status?: string;
  class: {
    id: number;
    name: string;
    branchId: number;
    pricePerCycle?: number | null;
    inscriptionFee: number;
    hasBooks: boolean;
    bookFee?: number | null;
    isFormation?: boolean;
    formationLevelId?: number | null;
    FormationLevel?: {
      id: number;
      name: string;
      levelNumber: number;
      lumpSumPrice: any;
      Language?: { id: number; name: string } | null;
    } | null;
    branch: { id: number; name: string };
    teacherId?: string | null;
    levelId?: number | null;
    level?: { id: number; name: string } | null;
    teacher?: { id: string; name: string; TeacherPayRate?: Array<{ percentageOfSessionFee: any }> } | null;
  };
  transfersFrom?: Array<{
    id: number;
    fromEnrollmentId: number;
    toEnrollmentId: number;
    transferredSessions: number;
    amount?: any;
    notes?: string | null;
    transferredAt: Date | string;
    transferredBy: string;
    toEnrollment?: { class?: { name: string; branch?: { id: number; name: string } } };
  }>;
  transfersTo?: Array<{
    id: number;
    fromEnrollmentId: number;
    toEnrollmentId: number;
    transferredSessions: number;
    amount?: any;
    notes?: string | null;
    transferredAt: Date | string;
    transferredBy: string;
    fromEnrollment?: { class?: { name: string; branch?: { id: number; name: string } } };
  }>;
};

export type ExtendedVoucherItem = Voucher & {
  series?: {
    scope?: string | null;
    id: number;
    level?: { name: string } | null;
    issuingBranch?: { name: string } | null;
    targetBranch?: { name: string } | null;
  } | null;
  class?: {
    id: number;
    name: string;
    branchId: number;
    branch?: { name: string } | null;
    level?: { name: string } | null;
  } | null;
  workshop?: {
    id: number;
    title: string;
    totalPrice?: any;
    branchId: number;
    Branch?: { id: number; name: string } | null;
  } | null;
  lesson?: {
    id: number;
    startsAt: Date | string;
    endsAt?: Date | string;
    isExtra?: boolean;
  } | null;
  issuingBranch?: { name: string } | null;
  targetBranch?: { name: string } | null;
  edits?: VoucherEdit[];
  refunds?: Refund[];
};

export type StudentPaymentRecordData = {
  id: string;
  globalNumber?: number | null;
  name: string;
  phone?: string | null;
  payerStatus?: string;
  registeredBranchId?: number;
  registeredBranch?: { id: number; name: string } | null;
  family?: {
    id: number;
    name?: string | null;
    payerStudentId: string | null;
    discountPercentage?: any;
    students?: Array<{
      id: string;
      name: string;
      sex?: string | null;
      globalNumber?: number;
      registeredBranchId?: number;
      registeredBranch?: { id: number; name: string } | null;
      enrollments?: Array<{
        id: number;
        classId: number;
        status?: string;
        payerStatus?: string;
        class?: { id: number; name: string } | null;
      }>;
    }>;
    payerStudent?: any;
  } | null;
  enrollments: ExtendedEnrollmentItem[];
  vouchers: ExtendedVoucherItem[];
  attendances?: Array<{
    id: number;
    lessonId: number;
    status: string;
    lesson?: {
      id: number;
      isFree: boolean;
      classId: number;
      lessonGroups?: Array<{ classId: number }>;
    } | null;
  }>;
};

interface StudentPaymentDetailsProps {
  student: StudentPaymentRecordData;
  classData?: any;
  isOwner?: boolean;
  activeBranchId?: number;
  availableClassesForTransfer?: Array<{
    id: number;
    name: string;
    teacherId?: string | null;
    levelId?: number | null;
    formationLevelId?: number | null;
    isFormation?: boolean;
    pricePerCycle?: any;
    branch: { id?: number; name: string };
  }>;
  configuredInscriptionFee?: number;
  branches?: Array<{ id: number; name: string }>;
}

export default function StudentPaymentDetails({
  student,
  classData,
  isOwner = true,
  activeBranchId = 1,
  availableClassesForTransfer = [],
  configuredInscriptionFee,
  branches = [],
}: StudentPaymentDetailsProps) {
  const t = useTranslations("studentPaymentDetails");
  const tCommon = useTranslations("common");
  const locale = useLocale();

  const getPaymentTypeLabel = (type: string) => {
    switch (type) {
      case "INSCRIPTION":
        return t("typeInscription");
      case "TUITION_4SESSION":
        return t("typeTuition4Session");
      case "BOOK":
        return t("typeBook");
      case "EXTRA_SESSION":
        return t("typeExtraSession");
      case "CATCHUP":
        return t("typeCatchup");
      case "REVISION_SESSION":
        return t("typeRevisionSession");
      case "WORKSHOP":
        return t("typeWorkshop");
      case "FORMATION":
        return t("typeFormation");
      case "MULTI_ITEM":
        return locale === "ar" ? "دفع مجمّع" : "Paiement combiné";
      default:
        return type;
    }
  };

  // Branch filter tab for Owner: "all" or branchId
  const [selectedBranchTab, setSelectedBranchTab] = useState<number | "all">("all");

  // Modal states
  const [voucherModal, setVoucherModal] = useState<{
    isOpen: boolean;
    type: "create" | "update";
    classData?: any;
    voucher?: ExtendedVoucherItem;
    amountOwed?: number;
    isBookPaid?: boolean;
  }>({ isOpen: false, type: "create" });

  const [transferModal, setTransferModal] = useState<{
    isOpen: boolean;
    enrollment?: ExtendedEnrollmentItem;
    maxSessions: number;
    openEndedHeldSessions?: number;
  }>({ isOpen: false, maxSessions: 0 });

  const [auditModal, setAuditModal] = useState<{
    isOpen: boolean;
    voucher?: ExtendedVoucherItem | null;
    transfer?: ExtendedTransferItem | null;
  }>({ isOpen: false });

  const [historyTab, setHistoryTab] = useState<"all" | "vouchers" | "transfers" | "byGroup">("all");
  const [selectedVoucherGroupId, setSelectedVoucherGroupId] = useState<number | "">("");
  const [isHistoryExpanded, setIsHistoryExpanded] = useState(false);
  const INITIAL_HISTORY_COUNT = 5;

  const [refundModal, setRefundModal] = useState<{
    isOpen: boolean;
    voucher?: ExtendedVoucherItem;
    transfer?: ExtendedTransferItem;
    remainingBalance: number;
    maxRefundable: number;
    unconsumedSessions?: number;
  }>({ isOpen: false, remainingBalance: 0, maxRefundable: 0, unconsumedSessions: 0 });

  const [refundAmount, setRefundAmount] = useState<number | "">("");
  const [refundReason, setRefundReason] = useState<string>("");
  const [isRefundPending, startRefundTransition] = useTransition();

  // Transfer state
  const router = useRouter();
  const [targetClassId, setTargetClassId] = useState<number | "">("");
  const [sessionsToTransfer, setSessionsToTransfer] = useState<number>(1);
  const [transferNotes, setTransferNotes] = useState<string>("");
  const [isTransferPending, startTransferTransition] = useTransition();
  const [cancellingTransferId, setCancellingTransferId] = useState<number | null>(null);

  // Sibling discount check: applies if primary payer is active and has at least one paid cycle
  const hasPayerSibling = Boolean(
    student.family && student.family.payerStudentId && student.family.payerStudentId !== student.id
  );

  const familyDiscountPercentage = Number((student.family as any)?.discountPercentage ?? 50);
  const isSiblingWaived100 = familyDiscountPercentage >= 100;

  // CROSS-BRANCH ENROLLMENT (§1.0):
  // Both OWNER and BRANCH_ADMIN see the SAME complete picture (all branches, all groups).
  // Optional branch tabs allow filtering if desired, but "all" is active by default.
  const allEnrollments = student.enrollments || (classData ? [{ id: 0, classId: classData.id, class: classData, enrolledAt: new Date(), inscriptionFeeCharged: true, feeOverriddenByOwner: false, transfersFrom: [], transfersTo: [] }] : []);

  // Build dynamic branch list from configured branches + any branch referenced on enrollments/vouchers/classes
  const availableBranches = (() => {
    const branchMap = new Map<number, string>();
    for (const b of branches) {
      if (b?.id && b?.name) branchMap.set(Number(b.id), b.name);
    }
    if (student.registeredBranch?.id && student.registeredBranch?.name) {
      branchMap.set(Number(student.registeredBranch.id), student.registeredBranch.name);
    }
    for (const enr of allEnrollments) {
      const bId = enr.class?.branch?.id ?? enr.class?.branchId;
      const bName = enr.class?.branch?.name;
      if (bId && bName && !branchMap.has(Number(bId))) {
        branchMap.set(Number(bId), bName);
      }
    }
    for (const c of availableClassesForTransfer) {
      if (c.branch?.id && c.branch?.name && !branchMap.has(Number(c.branch.id))) {
        branchMap.set(Number(c.branch.id), c.branch.name);
      }
    }
    for (const v of student.vouchers || []) {
      const cId = v.class?.branchId;
      const cName = v.class?.branch?.name;
      if (cId && cName && !branchMap.has(Number(cId))) {
        branchMap.set(Number(cId), cName);
      }
      const issId = v.issuingBranchId;
      const issName = v.series?.issuingBranch?.name || v.issuingBranch?.name;
      if (issId && issName && !branchMap.has(Number(issId))) {
        branchMap.set(Number(issId), issName);
      }
    }
    if (branchMap.size === 0) {
      return [
        { id: 1, name: "ECOLE" },
        { id: 2, name: "ANNEX" },
        { id: 3, name: "AMPHI" },
      ];
    }
    return Array.from(branchMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([id, name]) => ({ id, name }));
  })();

  const branchScopedEnrollments = allEnrollments.filter((enr) => {
    if (selectedBranchTab !== "all") {
      return enr.class.branchId === selectedBranchTab;
    }
    return true;
  });

  const allVouchers = student.vouchers || [];
  const branchScopedVouchers = allVouchers.filter((v) => {
    const vBranchId = v.class?.branchId || v.targetBranchId || v.issuingBranchId;
    if (selectedBranchTab !== "all") {
      return vBranchId === selectedBranchTab;
    }
    return true;
  });

  // Extract all unique transfers across enrollments
  const allTransfersMap = new Map<number, ExtendedTransferItem>();
  allEnrollments.forEach((enr) => {
    (enr.transfersFrom || []).forEach((t: any) => {
      if (!allTransfersMap.has(t.id)) {
        allTransfersMap.set(t.id, {
          ...t,
          fromClass: enr.class,
          toClass: t.toEnrollment?.class,
        });
      }
    });
    (enr.transfersTo || []).forEach((t: any) => {
      if (!allTransfersMap.has(t.id)) {
        allTransfersMap.set(t.id, {
          ...t,
          fromClass: t.fromEnrollment?.class,
          toClass: enr.class,
        });
      }
    });
  });
  const allTransfers = Array.from(allTransfersMap.values()).sort(
    (a, b) => new Date(b.transferredAt).getTime() - new Date(a.transferredAt).getTime()
  );

  const branchScopedTransfers = allTransfers.filter((t) => {
    if (selectedBranchTab === "all") return true;
    return (
      t.fromClass?.branchId === selectedBranchTab ||
      t.toClass?.branchId === selectedBranchTab ||
      (t.fromClass?.branch as any)?.id === selectedBranchTab ||
      (t.toClass?.branch as any)?.id === selectedBranchTab
    );
  });

  type VoucherGroupOption = {
    id: number;
    name: string;
    branchName?: string;
    voucherCount: number;
    isActiveEnrollment: boolean;
    enrollmentStatus?: string;
  };

  const availableVoucherGroups: VoucherGroupOption[] = (() => {
    const groupMap = new Map<number, VoucherGroupOption>();

    for (const enr of branchScopedEnrollments) {
      const cls = enr.class;
      if (!cls?.id) continue;
      const isActive = !enr.status || enr.status === "ACTIVE";
      const existing = groupMap.get(cls.id);
      if (existing) {
        if (isActive) {
          existing.isActiveEnrollment = true;
          existing.enrollmentStatus = "ACTIVE";
        }
      } else {
        groupMap.set(cls.id, {
          id: cls.id,
          name: cls.name,
          branchName: cls.branch?.name,
          voucherCount: 0,
          isActiveEnrollment: isActive,
          enrollmentStatus: enr.status || "ACTIVE",
        });
      }
    }

    for (const v of branchScopedVouchers) {
      const cid = v.classId || v.class?.id;
      if (!cid) continue;
      const existing = groupMap.get(cid);
      if (existing) {
        existing.voucherCount += 1;
      } else {
        groupMap.set(cid, {
          id: cid,
          name: v.class?.name || (locale === "ar" ? `فوج #${cid}` : `Groupe #${cid}`),
          branchName: v.class?.branch?.name || undefined,
          voucherCount: 1,
          isActiveEnrollment: false,
          enrollmentStatus: undefined,
        });
      }
    }

    return Array.from(groupMap.values()).sort((a, b) => {
      if (a.isActiveEnrollment !== b.isActiveEnrollment) {
        return a.isActiveEnrollment ? -1 : 1;
      }
      return (a.name || "").localeCompare(b.name || "");
    });
  })();

  const effectiveVoucherGroupId: number | "" = (() => {
    if (availableVoucherGroups.length === 0) return "";
    if (
      selectedVoucherGroupId !== "" &&
      availableVoucherGroups.some((g) => g.id === Number(selectedVoucherGroupId))
    ) {
      return Number(selectedVoucherGroupId);
    }
    const firstWithVouchers = availableVoucherGroups.find((g) => g.voucherCount > 0);
    return (firstWithVouchers ?? availableVoucherGroups[0]).id;
  })();

  const selectedVoucherGroup =
    availableVoucherGroups.find((g) => g.id === effectiveVoucherGroupId) || null;

  type CombinedPaymentItem =
    | { kind: "voucher"; date: Date | string; voucher: ExtendedVoucherItem }
    | { kind: "transfer"; date: Date | string; transfer: ExtendedTransferItem };

  const combinedItems: CombinedPaymentItem[] = [];
  if (historyTab === "all" || historyTab === "vouchers") {
    branchScopedVouchers.forEach((v) => {
      combinedItems.push({ kind: "voucher", date: v.issuedAt, voucher: v });
    });
  } else if (historyTab === "byGroup" && effectiveVoucherGroupId !== "") {
    branchScopedVouchers.forEach((v) => {
      const vClassId = v.classId || v.class?.id;
      if (vClassId === effectiveVoucherGroupId) {
        combinedItems.push({ kind: "voucher", date: v.issuedAt, voucher: v });
      }
    });
  }
  if (historyTab === "all" || historyTab === "transfers") {
    branchScopedTransfers.forEach((t) => {
      combinedItems.push({ kind: "transfer", date: t.transferredAt, transfer: t });
    });
  }
  combinedItems.sort((a, b) => {
    const diff = new Date(b.date).getTime() - new Date(a.date).getTime();
    if (diff !== 0) return diff;
    const aId = a.kind === "voucher" ? a.voucher.id : a.transfer.id;
    const bId = b.kind === "voucher" ? b.voucher.id : b.transfer.id;
    return bId - aId;
  });

  const displayedHistoryItems = isHistoryExpanded
    ? combinedItems
    : combinedItems.slice(0, INITIAL_HISTORY_COUNT);

  // Calculate paid inscription groups across all classes for the 3-groups exemption rule
  const paidInscByClass = new Map<number, number>();
  const paidInscRegularClassIds = new Set<number>();
  for (const v of allVouchers) {
    if (!v.isVoided && !v.isRefund && v.paymentType === "INSCRIPTION") {
      const cid = v.classId || (v.class && v.class.id);
      if (cid) {
        const vAmount = Number(v.amount || 0);
        const vRefunded =
          (v as any).refunds?.reduce(
            (rSum: number, r: any) => rSum + Number(r.amount || 0),
            0
          ) || 0;
        const netPaid = Math.max(0, vAmount - vRefunded);
        if (netPaid > 0) {
          paidInscByClass.set(cid, (paidInscByClass.get(cid) || 0) + netPaid);
          const isVoucherFormation = Boolean(
            (v.class as any)?.isFormation ||
            (v.class as any)?.FormationLevel ||
            (v.class as any)?.formationLevelId
          );
          if (!isVoucherFormation) {
            paidInscRegularClassIds.add(cid);
          }
        }
      }
    }
  }
  const hasPaidThreeInscriptions = paidInscRegularClassIds.size >= 3;

  // Calculate per-class metrics
  const allClassMetrics = allEnrollments.map((enr) => {
    const c = enr.class;
    const isFormation = Boolean((c as any).isFormation || (c as any).FormationLevel || (c as any).formationLevelId);
    const formationLevel = (c as any).FormationLevel;
    const formationLevelName = formationLevel?.name || c.level?.name || null;
    const formationLanguageName = formationLevel?.Language?.name || null;
    const formationLevelPrice = Number(formationLevel?.lumpSumPrice ?? c.pricePerCycle ?? 0);

    const classVouchers = allVouchers.filter((v) => v.classId === c.id || (v.class && v.class.id === c.id));
    const activeClassVouchers = classVouchers.filter((v) => !v.isVoided && !v.isRefund);

    const inscVouchers = activeClassVouchers.filter((v) => v.paymentType === "INSCRIPTION");
    const requiredInscFee = isFormation
      ? (Number(c?.inscriptionFee || 0) > 0
          ? Number(c?.inscriptionFee)
          : 1500)
      : (configuredInscriptionFee && configuredInscriptionFee > 0
          ? configuredInscriptionFee
          : Number(c?.inscriptionFee || 0) > 0
          ? Number(c?.inscriptionFee)
          : 1000);

    const inscStatusRes = computeEnrollmentInscriptionStatus({
      enrollment: enr,
      classData: c,
      vouchers: allVouchers,
      paidInscClassIds: paidInscRegularClassIds,
      allEnrollments,
    });

    const isInscriptionPaid = inscStatusRes.isInscriptionPaid;
    const isInscriptionTransferred = inscStatusRes.isTransferred;
    const inscFromClassName = inscStatusRes.fromClassName;
    const isOwnerWaived = inscStatusRes.status === "WAIVED_OWNER";
    const isGroupWaived = inscStatusRes.status === "WAIVED_3GROUPS";
    const isNonPayerInscWaived = inscStatusRes.status === "WAIVED_NON_PAYER";
    const isInscriptionWaived = inscStatusRes.isInscriptionWaived;
    const totalInscPaid = inscStatusRes.totalPaid > 0 ? inscStatusRes.totalPaid : (isInscriptionPaid ? requiredInscFee : 0);
    const inscVoucher = inscVouchers.length > 0 ? inscVouchers[0] : null;

    // Books calculation
    const bookVouchers = activeClassVouchers.filter((v) => v.paymentType === "BOOK");
    let totalBookPaid = 0;
    bookVouchers.forEach((v) => {
      const vAmount = Number(v.amount || 0);
      const vRefunded = (v as any).refunds?.reduce((sum: number, r: any) => sum + Number(r.amount || 0), 0) || 0;
      totalBookPaid += Math.max(0, vAmount - vRefunded);
    });
    const bookFee = Number(c.bookFee || 0);
    const hasBooks = Boolean(c.hasBooks);
    const isBookPaid = hasBooks ? (totalBookPaid >= bookFee && bookFee > 0) || bookVouchers.length > 0 : true;
    const bookRemainingBalance = hasBooks && !isBookPaid ? Math.max(0, bookFee - totalBookPaid) : 0;
    const bookVoucher = bookVouchers.length > 0 ? bookVouchers[0] : null;

    // Formation Level payment calculation
    const formationVouchers = activeClassVouchers.filter((v) => v.paymentType === "FORMATION");
    const tuitionVouchers = activeClassVouchers.filter((v) => v.paymentType === "TUITION_4SESSION");

    let totalPaidFormation = 0;
    formationVouchers.forEach((v) => {
      const vAmount = Number(v.amount || 0);
      const vRefunded = (v as any).refunds?.reduce((sum: number, r: any) => sum + Number(r.amount || 0), 0) || 0;
      totalPaidFormation += Math.max(0, vAmount - vRefunded);
    });
    // In case any legacy voucher exists on a formation class:
    if (totalPaidFormation === 0 && isFormation && tuitionVouchers.length > 0) {
      tuitionVouchers.forEach((v) => {
        const vAmount = Number(v.amount || 0);
        const vRefunded = (v as any).refunds?.reduce((sum: number, r: any) => sum + Number(r.amount || 0), 0) || 0;
        totalPaidFormation += Math.max(0, vAmount - vRefunded);
      });
    }

    const enrPayerStatus = (enr as any).payerStatus || student.payerStatus || "NORMAL";
    const enrDiscountType: string | null = (enr as any).discountType ?? null;
    const enrDiscountValue: number | null =
      (enr as any).discountValue !== undefined && (enr as any).discountValue !== null
        ? Number((enr as any).discountValue)
        : null;
    const classCatchUps = ((student as any).catchUpAttendances || []).filter(
      (cu: any) =>
        cu.missedLesson?.classId === c.id ||
        cu.missedLesson?.lessonGroups?.some((lg: any) => lg.classId === c.id) ||
        Boolean((c as any).lessons && (c as any).lessons.some((l: any) => l.id === cu.missedLessonId))
    );

    const teacherId = (c as any).teacherId || c.teacher?.id;
    const teacherClassOverride = (c as any)?.teacherClassRates?.find(
      (tcr: any) => tcr.teacherId === teacherId
    )?.percentage;
    const teacherPercentage = teacherClassOverride != null
      ? Number(teacherClassOverride)
      : (c.teacher as any)?.TeacherPayRate?.[0]?.percentageOfSessionFee
        ? Number((c.teacher as any).TeacherPayRate[0].percentageOfSessionFee)
        : null;

    // Sibling discount applies ONLY if designated payer sibling is actively enrolled in THIS class
    const isPayerInThisClass = Boolean(
      hasPayerSibling &&
      (
        ((student.family as any)?.payerStudent?.enrollments && Array.isArray((student.family as any).payerStudent.enrollments) &&
          (student.family as any).payerStudent.enrollments.some(
            (pe: any) => (pe.classId === c.id || pe.class?.id === c.id) && (pe.status === "ACTIVE" || !pe.status)
          )
        ) ||
        (classData && (classData.id === c.id) && classData.enrollments?.some(
          (pe: any) => (pe.student?.id === student.family?.payerStudentId || pe.studentId === student.family?.payerStudentId) && (pe.status === "ACTIVE" || !pe.status)
        ))
      )
    );

    let enrPayerActiveAndPaid = false;
    let enrPayerRemainingCredit: number | undefined = undefined;
    if (isPayerInThisClass && (student.family as any)?.payerStudent) {
      const payerRes = resolvePayerCredit({
        payerStudent: (student.family as any).payerStudent,
        classId: c.id,
        classPricePerCycle: isFormation ? formationLevelPrice : Number(c.pricePerCycle || 0),
        isFormation,
      });
      enrPayerActiveAndPaid = payerRes.isPayerActiveAndPaid;
      enrPayerRemainingCredit = payerRes.netSessions;
    }

    const enrSiblingDiscountPct = isPayerInThisClass
      ? Number((student.family as any)?.discountPercentage ?? 50)
      : 0;
    const enrIsSiblingWaived100 = isPayerInThisClass && enrSiblingDiscountPct >= 100;
    const enrSiblingDiscount = Boolean(
      isPayerInThisClass && (!enrIsSiblingWaived100 || enrPayerActiveAndPaid)
    );

    const feeCalc = computeStudentSessionFee({
      payerStatus: enrPayerStatus,
      discountType: enrDiscountType,
      discountValue: enrDiscountValue,
      pricePerCycle: isFormation ? formationLevelPrice : Number(c.pricePerCycle || 0),
      teacherPercentage,
      isSiblingWaived: enrIsSiblingWaived100,
      siblingDiscountPercentage: enrSiblingDiscountPct,
      isFormation,
      isPayerActiveAndPaid: enrPayerActiveAndPaid,
    });

    const effectiveFormationLevelPrice = isFormation ? feeCalc.studentCycleFee : formationLevelPrice;
    const isLevelPaidInFull =
      isFormation &&
      (effectiveFormationLevelPrice <= 0 ||
        (totalPaidFormation >= effectiveFormationLevelPrice && effectiveFormationLevelPrice > 0));
    const isLevelPartiallyPaid =
      isFormation && totalPaidFormation > 0 && totalPaidFormation < effectiveFormationLevelPrice;
    const isLevelUnpaid = isFormation && !isLevelPaidInFull && totalPaidFormation <= 0;
    const levelRemainingBalance = isFormation
      ? Math.max(0, effectiveFormationLevelPrice - totalPaidFormation)
      : 0;

    const allStudentAttsInClass = (student.attendances || []).filter((att: any) => {
      if (!att.lesson || att.lesson.isFree) return false;
      const isDirectClass = att.lesson.classId === c.id;
      const isGroupLesson = att.lesson.lessonGroups?.some((lg: any) => lg.classId === c.id);
      return isDirectClass || isGroupLesson;
    });

    const revisionGapInfo = computePostRevisionEnrollmentGapInfo({
      lessons: (c as any).lessons || allStudentAttsInClass.map((a: any) => a.lesson).filter(Boolean),
      attendances: allStudentAttsInClass,
      enrolledAt: enr.enrolledAt,
    });

    const applicableAttsForClass = allStudentAttsInClass.filter((att: any) => {
      if (att.isRevisionVisitor) return true;
      if (!isLessonApplicableToEnrollment({ ...att.lesson, hasExplicitAttendance: att.status === "PRESENT", status: att.status }, c.id, { ...enr, student } as any)) {
        return false;
      }
      return true;
    });

    const creditMetrics = computeStudentCreditAndSessions({
      pricePerCycle: isFormation ? formationLevelPrice : Number(c?.pricePerCycle || 0),
      isFormation,
      payerStatus: enrPayerStatus,
      discountType: enrDiscountType,
      discountValue: enrDiscountValue,
      payerHistory: (enr as any).payerHistory,
      siblingDiscountPercentage: enrSiblingDiscountPct,
      isSiblingWaived: enrIsSiblingWaived100,
      isPayerActiveAndPaid: enrPayerActiveAndPaid,
      payerRemainingCredit: enrIsSiblingWaived100 ? enrPayerRemainingCredit : undefined,
      teacherPercentage,
      tuitionVouchers,
      transfersIn: enr.transfersTo,
      transfersOut: enr.transfersFrom,
      creditResetOffset: (enr as any).creditResetOffset,
      attendances: applicableAttsForClass,
      catchUps: classCatchUps,
      lessons: (c as any).lessons,
      enrolledAt: enr.enrolledAt,
      enrollmentStatus: enr.status,
    });

    const suspensionDebtBreakdown =
      enr.status === "SUSPENDED"
        ? computeSuspensionDebtBreakdown({
            pricePerCycle: isFormation ? formationLevelPrice : Number(c?.pricePerCycle || 0),
            isFormation,
            payerStatus: enrPayerStatus,
            discountType: enrDiscountType,
            discountValue: enrDiscountValue,
            payerHistory: (enr as any).payerHistory,
            siblingDiscountPercentage: enrSiblingDiscountPct,
            isSiblingWaived: enrIsSiblingWaived100,
            isPayerActiveAndPaid: enrPayerActiveAndPaid,
            payerRemainingCredit: enrIsSiblingWaived100 ? enrPayerRemainingCredit : undefined,
            teacherPercentage,
            tuitionVouchers,
            transfersIn: enr.transfersTo,
            transfersOut: enr.transfersFrom,
            creditResetOffset: (enr as any).creditResetOffset,
            attendances: applicableAttsForClass,
            catchUps: classCatchUps,
            lessons: (c as any).lessons,
            enrolledAt: enr.enrolledAt,
            enrollmentStatus: enr.status,
            ...(isFormation
              ? {
                  totalPaidFormation,
                  effectiveFormationLevelPrice: effectiveFormationLevelPrice,
                }
              : {}),
          })
        : null;

    const purchasedSessions = creditMetrics.purchasedSessions;
    const transferredOut = creditMetrics.transferredOut;
    const transferredIn = creditMetrics.transferredIn;
    const attendedSessions = creditMetrics.attendedSessions;
    const netSessions = creditMetrics.netSessions;
    const unconsumedInCycle = creditMetrics.refundableSessions;
    const netRefundableSessions = creditMetrics.netRefundableSessions;
    const refundableAmount = creditMetrics.refundableAmount;
    const effectiveLessonPrice = creditMetrics.effectiveLessonPrice;

    // Identify the student's most recent active cycle for this class (§7.8)
    const activeTuitionVouchersWithBalance = tuitionVouchers.filter((v) => {
      const totalRefunded = (v as any).refunds?.reduce((sum: number, r: any) => sum + Number(r.amount || 0), 0) || 0;
      const rem = Number(v.remainingBalance ?? (Number(v.amount) - totalRefunded));
      return rem > 0;
    });

    const sortedActiveCycles = [...activeTuitionVouchersWithBalance].sort((a, b) => {
      const timeDiff = new Date(b.issuedAt).getTime() - new Date(a.issuedAt).getTime();
      if (timeDiff !== 0) return timeDiff;
      return b.id - a.id;
    });

    const mostRecentActiveCycle = sortedActiveCycles[0] || null;

    let status: "PAID" | "EXPIRING" | "UNPAID" | "SIBLING_WAIVED" | "NON_PAYER" = "UNPAID";
    if (isFormation) {
      if (isSiblingWaived100) {
        status = "SIBLING_WAIVED";
      } else if (enrPayerStatus === "NON_PAYER") {
        status = "NON_PAYER";
      } else if (isLevelPaidInFull) {
        status = "PAID";
      } else if (isLevelPartiallyPaid) {
        status = "EXPIRING";
      } else {
        status = "UNPAID";
      }
    } else {
      status = creditMetrics.status;
    }

    const perVoucherPartialMap: Record<number, boolean> = {};
    if (isFormation && effectiveFormationLevelPrice > 0) {
      const sortedFormAsc = [...formationVouchers].sort((a, b) => {
        const dt = new Date(a.issuedAt).getTime() - new Date(b.issuedAt).getTime();
        return dt !== 0 ? dt : a.id - b.id;
      });
      let cumFormPaid = 0;
      for (const fv of sortedFormAsc) {
        const fvPaid = Number(fv.amount || 0);
        const fvRefunded = ((fv as any).refunds || []).reduce(
          (s: number, r: any) => s + Number(r.amount || 0),
          0
        );
        cumFormPaid += Math.max(0, fvPaid - fvRefunded);
        perVoucherPartialMap[fv.id] =
          Boolean((fv as any).isPartial) ||
          (cumFormPaid > 0 && cumFormPaid < effectiveFormationLevelPrice - 1);
      }
    } else if (!isFormation && creditMetrics.effectiveCycleFee > 0) {
      const cycleFee = creditMetrics.effectiveCycleFee;
      const sortedTuitionAsc = [...tuitionVouchers].sort((a, b) => {
        const dt = new Date(a.issuedAt).getTime() - new Date(b.issuedAt).getTime();
        return dt !== 0 ? dt : a.id - b.id;
      });
      let cumTuitionPaid = 0;
      for (let i = 0; i < sortedTuitionAsc.length; i++) {
        const tv = sortedTuitionAsc[i];
        const tvPaid = Number(tv.amount || 0);
        const tvRefunded = ((tv as any).refunds || []).reduce(
          (s: number, r: any) => s + Number(r.amount || 0),
          0
        );
        const tvNet = Math.max(0, tvPaid - tvRefunded);
        cumTuitionPaid += tvNet;
        const isLast = i === sortedTuitionAsc.length - 1;
        if (Boolean((tv as any).isPartial)) {
          perVoucherPartialMap[tv.id] = true;
        } else if (isLast) {
          perVoucherPartialMap[tv.id] = creditMetrics.cycleRemainingFee > 0;
        } else {
          const mod = cumTuitionPaid % cycleFee;
          perVoucherPartialMap[tv.id] =
            tvNet > 0 && mod >= 1 && Math.abs(mod - cycleFee) >= 1;
        }
      }
    }

    const classCycleRemainingFee = isFormation
      ? levelRemainingBalance > 0
        ? levelRemainingBalance
        : 0
      : creditMetrics.cycleRemainingFee;
    const effectiveRemainingSessions =
      !isFormation && enrPayerStatus !== "NON_PAYER" ? netSessions : undefined;

    return {
      enrollment: enr,
      class: c,
      isFormation,
      formationLevel,
      formationLevelName,
      formationLanguageName,
      formationLevelPrice: effectiveFormationLevelPrice,
      baseFormationLevelPrice: formationLevelPrice,
      totalPaidFormation,
      isLevelPaidInFull,
      isLevelPartiallyPaid,
      isLevelUnpaid,
      levelRemainingBalance,
      hasBooks,
      bookFee,
      isBookPaid,
      bookRemainingBalance,
      totalBookPaid,
      formationVouchers,
      inscVoucher,
      isInscriptionPaid,
      isInscriptionTransferred,
      inscFromClassName,
      isOwnerWaived,
      isGroupWaived,
      isNonPayerInscWaived,
      isInscriptionWaived,
      totalInscPaid,
      requiredInscFee,
      bookVoucher,
      tuitionVouchers,
      purchasedSessions,
      transferredIn,
      transferredOut,
      attendedSessions,
      sameTeacherHeldSessions: creditMetrics.sameTeacherHeldSessions,
      revisionGapInfo,
      suspensionDebtBreakdown,
      netSessions,
      unconsumedInCycle,
      netRefundableSessions,
      transferableSessions: creditMetrics.transferableSessions,
      openEndedHeldSessions: creditMetrics.openEndedHeldSessions,
      partialTransferPaidDzd: creditMetrics.partialTransferPaidDzd || 0,
      partialTransferRemainderDzd: creditMetrics.partialTransferRemainderDzd || 0,
      refundableAmount,
      effectiveLessonPrice,
      effectiveCycleFee: creditMetrics.effectiveCycleFee,
      cycleRemainingFee: classCycleRemainingFee,
      effectiveRemainingSessions,
      perVoucherPartialMap,
      mostRecentActiveCycle,
      status,
      feeCalc,
      hasPayerSibling: !creditMetrics.isDiscounted && isPayerInThisClass,
      isSiblingWaived: creditMetrics.isSiblingWaived,
      isPayerSiblingPaid: creditMetrics.isSiblingWaived ? enrPayerActiveAndPaid : true,
      siblingDiscountPct: enrSiblingDiscountPct,
      isSchoolFeesOnly: creditMetrics.isSchoolFeesOnly,
      isDiscounted: creditMetrics.isDiscounted,
      isZeroFeeDiscount: creditMetrics.isZeroFeeDiscount,
      discountType: enrDiscountType,
      discountValue: enrDiscountValue,
      payerStatus: enrPayerStatus,
    };
  });

  const classMetricsMap = new Map<number, (typeof allClassMetrics)[0]>();
  allClassMetrics.forEach((m) => {
    classMetricsMap.set(m.class.id, m);
  });

  const classMetrics = allClassMetrics.filter((m) =>
    branchScopedEnrollments.some((enr) => enr.id === m.enrollment.id)
  );

  // SORTING RULE (§1.0 / Payment-Renewal Signal):
  // Non-formation groups where the student has ONLY 1 session left appear FIRST!
  // Secondary sort: unpaid/exhausted, then paid, then alphabetical by class name.
  const sortedClassMetrics = [...classMetrics].sort((a, b) => {
    const aIsOne = !a.isFormation && a.netSessions === 1;
    const bIsOne = !b.isFormation && b.netSessions === 1;
    if (aIsOne && !bIsOne) return -1;
    if (!aIsOne && bIsOne) return 1;

    const aIsUnpaid = a.isFormation ? !a.isLevelPaidInFull : a.netSessions <= 0;
    const bIsUnpaid = b.isFormation ? !b.isLevelPaidInFull : b.netSessions <= 0;
    if (aIsUnpaid && !bIsUnpaid) return -1;
    if (!aIsUnpaid && bIsUnpaid) return 1;

    return (a.class.name || "").localeCompare(b.class.name || "");
  });

  // Actions
  const handleOpenTransfer = (
    enr: ExtendedEnrollmentItem,
    availableSessions: number,
    openEndedHeldSessions: number = 0
  ) => {
    const clampedMax = Math.max(0, availableSessions);
    setTransferModal({
      isOpen: true,
      enrollment: enr,
      maxSessions: clampedMax,
      openEndedHeldSessions,
    });
    setSessionsToTransfer(clampedMax);
    setTargetClassId("");
    setTransferNotes("");
  };

  const handleExecuteTransfer = () => {
    if (
      !transferModal.enrollment ||
      !targetClassId ||
      sessionsToTransfer < 0 ||
      sessionsToTransfer > transferModal.maxSessions
    ) {
      toast.error(t("transferSelectError"));
      return;
    }

    startTransferTransition(async () => {
      const res = await transferEnrollmentCredit(
        { success: false, error: false, message: "" },
        {
          fromEnrollmentId: transferModal.enrollment!.id,
          toClassId: Number(targetClassId),
          studentId: student.id,
          transferredSessions: Number(sessionsToTransfer),
          notes: transferNotes,
        }
      );

      if (res.success) {
        toast.success(res.message);
        setTransferModal({ isOpen: false, maxSessions: 0 });
        router.refresh();
      } else {
        toast.error(res.message);
      }
    });
  };

  const handleCancelTransfer = (trf: ExtendedTransferItem) => {
    const fromName = trf.fromClass?.name || (locale === "ar" ? "الفوج المصدر" : "le groupe source");
    const toName = trf.toClass?.name || (locale === "ar" ? "الفوج الهدف" : "le groupe cible");
    const confirmMsg =
      locale === "ar"
        ? `هل أنت متأكد من إلغاء وحذف التحويل (#TRF-${trf.id}) من "${fromName}" إلى "${toName}" وإعادة الرصيد للتسجيل السابق؟`
        : `Êtes-vous sûr de vouloir annuler et supprimer le transfert (#TRF-${trf.id}) de "${fromName}" vers "${toName}" ?`;
    if (!window.confirm(confirmMsg)) return;

    setCancellingTransferId(trf.id);
    startTransferTransition(async () => {
      try {
        const res = await cancelEnrollmentTransfer(trf.id);
        if (res.success) {
          toast.success(res.message);
          setAuditModal({ isOpen: false });
          router.refresh();
        } else {
          toast.error(res.message);
        }
      } finally {
        setCancellingTransferId(null);
      }
    });
  };

  const handleOpenRefund = (
    v: ExtendedVoucherItem,
    maxRefundable: number,
    unconsumedSessions?: number
  ) => {
    const totalRefunded = v.refunds?.reduce((sum, r) => sum + Number(r.amount), 0) || 0;
    const remBal = Number(v.remainingBalance ?? (Number(v.amount) - totalRefunded));
    const effectiveCap = Math.min(remBal, maxRefundable);

    setRefundModal({
      isOpen: true,
      voucher: v,
      transfer: undefined,
      remainingBalance: remBal,
      maxRefundable: effectiveCap,
      unconsumedSessions,
    });
    setRefundAmount(effectiveCap);
    setRefundReason("");
  };

  const handleOpenTransferRefund = (
    trf: ExtendedTransferItem,
    remainingBalance: number,
    maxRefundable: number,
    unconsumedSessions?: number
  ) => {
    const effectiveCap = Math.min(remainingBalance, maxRefundable);

    setRefundModal({
      isOpen: true,
      voucher: undefined,
      transfer: trf,
      remainingBalance,
      maxRefundable: effectiveCap,
      unconsumedSessions,
    });
    setRefundAmount(effectiveCap);
    setRefundReason("");
  };

  const handleExecuteRefund = () => {
    if ((!refundModal.voucher && !refundModal.transfer) || !refundAmount || Number(refundAmount) <= 0) {
      toast.error(t("refundAmountError"));
      return;
    }
    const cap = refundModal.maxRefundable ?? refundModal.remainingBalance;
    if (Number(refundAmount) > cap) {
      toast.error(t("refundExceedsBalance", { balance: cap.toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ") }));
      return;
    }
    if (!refundReason || refundReason.trim().length < 3) {
      toast.error(t("refundReasonError"));
      return;
    }

    startRefundTransition(async () => {
      const res = await createRefund(
        { success: false, error: false },
        {
          voucherId: refundModal.voucher?.id,
          transferId: refundModal.transfer?.id,
          amount: Number(refundAmount),
          reason: refundReason.trim(),
        }
      );

      if (res.success) {
        toast.success(res.message);
        setRefundModal({
          isOpen: false,
          remainingBalance: 0,
          maxRefundable: 0,
          unconsumedSessions: 0,
        });
        setAuditModal({ isOpen: false });
      } else {
        toast.error(res.message);
      }
    });
  };

  return (
    <div className="space-y-6 font-sans">
      {/* SECTION HEADER & OWNER BRANCH FILTER TABS */}
      <Card className="border-border/80 shadow-xs">
        <CardContent className="p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-border pb-4">
            <div>
              <div className="flex items-center gap-2.5">
                <h2 className="text-section-title font-bold text-gray-900">
                  {t("recordTitle")}
                </h2>
                <Badge variant="primary" size="sm">
                  #{student.globalNumber ?? student.id.slice(0, 6)}
                </Badge>
              </div>
            </div>

            {/* Branch Filter Tabs (Available to both Owner & Branch Admin - §1.0) */}
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center bg-surface-muted p-1 rounded-xl border border-border text-xs font-bold">
                <button
                  type="button"
                  onClick={() => setSelectedBranchTab("all")}
                  className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                    selectedBranchTab === "all"
                      ? "bg-primary text-white shadow-xs"
                      : "text-muted hover:text-gray-900"
                  }`}
                >
                  {t("allBranches")} ({allEnrollments.length})
                </button>
                {availableBranches.map((branch) => (
                  <button
                    key={branch.id}
                    type="button"
                    onClick={() => setSelectedBranchTab(branch.id)}
                    className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                      selectedBranchTab === branch.id
                        ? "bg-primary text-white shadow-xs"
                        : "text-muted hover:text-gray-900"
                    }`}
                  >
                    {branch.name}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Sibling waiver/discount banner if applicable */}
          {allClassMetrics.some((m) => m.hasPayerSibling) && (
            <div className="mt-4 p-3 bg-purple-50 border border-purple-200 rounded-xl flex items-center gap-2 text-xs text-purple-900">
              <span className="font-bold">
                {locale === "ar"
                  ? `خصم الإخوة مفعل (${familyDiscountPercentage}%):`
                  : `Remise fratrie active (${familyDiscountPercentage}%) :`}
              </span>
              <span>
                {locale === "ar"
                  ? isSiblingWaived100
                    ? t("siblingWaiverDesc")
                    : `يستفيد هذا التلميذ من تخفيض بنسبة ${familyDiscountPercentage}% على معاليم الحصص الدراسية في الأفواج المشتركة مع أخيه.`
                  : isSiblingWaived100
                  ? t("siblingWaiverDesc")
                  : `Cet élève bénéficie d'une réduction de ${familyDiscountPercentage}% sur les cours dans les groupes partagés avec sa fratrie.`}
              </span>
            </div>
          )}

          {/* Sibling discount suspended notice if payer is unpaid/inactive in shared groups */}
          {allClassMetrics.some((m) => m.hasPayerSibling && !m.isPayerSiblingPaid) && (
            <div className="mt-4 p-3 bg-amber-50 border border-amber-300 rounded-xl flex items-center gap-2 text-xs text-amber-950">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <div>
                <span className="font-bold">
                  {locale === "ar"
                    ? "خصم الإخوة غير مفعل في بعض الأفواج المشتركة:"
                    : "Remise fratrie suspendue dans certains groupes :"}
                </span>{" "}
                <span>
                  {locale === "ar"
                    ? "التلميذ الدافع الرئيسي ليس لديه اشتراك مالي مدفوع في الفوج المشترك. يدفع هذا التلميذ السعر الكامل حتى تجديد اشتراك الدافع."
                    : "L'élève payeur principal n'a aucun abonnement actif payé dans le groupe partagé. Cet élève paie plein tarif tant que le payeur n'a pas renouvelé."}
                </span>
              </div>
            </div>
          )}

          {/* COMPACT SIBLING DISPLAY CARD (Decision #5) */}
          {student.family && student.family.students && student.family.students.length > 1 && (
            <div className="mt-3.5 p-3.5 bg-surface-subtle/80 border border-border/80 rounded-xl">
              <div className="flex items-center justify-between mb-2 pb-1.5 border-b border-border/60">
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-primary shrink-0" />
                  <span className="text-xs font-bold text-gray-900">
                    {student.family.name || t("familyPrefix", { id: student.family.id })}
                  </span>
                  <span className="text-[11px] text-muted">
                    ({student.family.students.length} {locale === "ar" ? "إخوة مسجلين" : "frères/sœurs"})
                  </span>
                </div>
                {student.family.discountPercentage != null && (
                  <Badge variant="warning" size="sm" className="font-mono text-[10px]">
                    {locale === "ar"
                      ? `تخفيض إخوة: ${student.family.discountPercentage}%`
                      : `Remise fratrie : ${student.family.discountPercentage}%`}
                  </Badge>
                )}
              </div>

              {/* Compact badge / pill list of siblings */}
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {student.family.students.map((sib: any) => {
                  const isCurrent = sib.id === student.id;
                  const isPayer = sib.id === student.family?.payerStudentId;
                  const activeGroupsCount = sib.enrollments?.length ?? 0;

                  return (
                    <Link
                      key={sib.id}
                      href={`/list/students/${sib.id}`}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs transition-all ${
                        isCurrent
                          ? "bg-primary-subtle text-primary border-primary/40 font-bold ring-1 ring-primary/30"
                          : "bg-surface text-gray-800 border-border hover:border-primary/50 hover:bg-surface-subtle"
                      }`}
                    >
                      <span className="truncate max-w-[140px]">{sib.name}</span>
                      {isCurrent && (
                        <span className="text-[9px] px-1 py-0.2 rounded bg-primary/20 text-primary uppercase font-bold">
                          {locale === "ar" ? "أنت" : "actuel"}
                        </span>
                      )}
                      {isPayer && (
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 font-semibold">
                          {locale === "ar" ? "الدافع" : "Payeur"}
                        </span>
                      )}
                      <span className="text-[10px] text-muted font-mono">
                        ({activeGroupsCount} {locale === "ar" ? "أفواج" : "gr."})
                      </span>
                    </Link>
                  );
                })}
              </div>
            </div>
          )}

          {/* Cross-Branch Enrollment indicator (§1.0) */}
          {(() => {
            const enrolledBranches = Array.from(
              new Set(allEnrollments.map((e) => e.class?.branch?.name).filter(Boolean))
            );
            if (enrolledBranches.length > 1) {
              return (
                <div className="mt-4 p-3 bg-blue-50/80 border border-blue-200 rounded-xl flex items-center justify-between gap-2 text-xs text-blue-900">
                  <div className="flex items-center gap-2">
                    <Building2 className="w-4 h-4 text-blue-700 shrink-0" />
                    <span className="font-bold">{t("crossBranchTitle")} :</span>
                    <span className="font-semibold">{enrolledBranches.join(locale === "ar" ? " ، " : ", ")}</span>
                  </div>
                  <Badge variant="primary" size="sm">
                    {t("branchesCount", { count: enrolledBranches.length })}
                  </Badge>
                </div>
              );
            }
            return null;
          })()}

          {/* 1 Session Left Payment-Renewal Signal Alert Banner */}
          {(() => {
            const expiringCount = classMetrics.filter((cm) => !cm.isFormation && cm.netSessions === 1).length;
            if (expiringCount > 0) {
              return (
                <div className="mt-4 p-3.5 bg-amber-50/90 border border-amber-300 rounded-xl flex items-center justify-between gap-3 text-xs text-amber-950 shadow-xs">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <div>
                      <span className="font-bold">{t("renewalSignalTitle")}</span>{" "}
                      <span>{t("renewalSignalDesc", { count: expiringCount })}</span>
                    </div>
                  </div>
                  <Badge variant="warning" size="sm" withDot>
                    {t("renewalSignalBadge", { count: expiringCount })}
                  </Badge>
                </div>
              );
            }
            return null;
          })()}

          {/* ENROLLED GROUPS PAYMENT STATUS CARDS */}
          <div className="mt-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-gray-900">
                {t("groupsStatusTitle")} ({sortedClassMetrics.length})
              </h3>
            </div>

            {sortedClassMetrics.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {sortedClassMetrics.map((cm) => {
                  const isSuspended = cm.enrollment.status === "SUSPENDED";
                  const isTransferred = cm.enrollment.status === "TRANSFERRED";
                  const isUnenrolled = cm.enrollment.status === "UNENROLLED";
                  const isInactive = isSuspended || isTransferred || isUnenrolled;
                  const isPaid = !isInactive && cm.status === "PAID";
                  const isExpiring = !isInactive && (cm.status === "EXPIRING" || cm.netSessions === 1);
                  const isUnpaid = !isInactive && cm.status === "UNPAID";
                  const isSibling = !isInactive && cm.status === "SIBLING_WAIVED";

                  if (cm.isFormation) {
                    const isLevelPaid = cm.isLevelPaidInFull;
                    const isLevelPartial = cm.isLevelPartiallyPaid;
                    const isLevelUnpaid = cm.isLevelUnpaid;

                    return (
                      <Card
                        key={cm.class.id}
                        className={`border p-4 transition-all rounded-xl ${
                          isSuspended
                            ? "border-rose-300 bg-rose-50/40"
                            : isTransferred || isUnenrolled
                            ? "border-dashed border-gray-300 bg-gray-50/50 opacity-80"
                            : isLevelPaid
                            ? "border-emerald-300 bg-emerald-50/20 shadow-xs"
                            : isLevelPartial
                            ? "border-amber-400 bg-amber-50/30 ring-1 ring-amber-300 shadow-xs"
                            : "border-red-300 bg-red-50/20"
                        }`}
                      >
                        {/* Formation Header */}
                        <div className="flex items-start justify-between gap-3 border-b border-border/70 pb-3">
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <h4 className="font-bold text-gray-900 text-sm">{cm.class.name}</h4>
                              <Badge variant="primary" size="sm">
                                <Building2 className="w-3 h-3 inline me-1" />
                                {cm.class.branch.name}
                              </Badge>
                              <Badge variant="neutral" size="sm">
                                {cm.formationLanguageName
                                  ? `${cm.formationLanguageName} • ${cm.formationLevelName || t("formationLevel")}`
                                  : cm.formationLevelName || t("typeFormation")}
                              </Badge>
                            </div>
                            {cm.class.teacher && (
                              <p className="text-xs text-muted mt-0.5">
                                {t("teacherLabel")} <span className="text-gray-700">{cm.class.teacher.name}</span>
                              </p>
                            )}
                          </div>

                          {/* Status Badges */}
                          <div className="flex items-center gap-1.5 flex-wrap justify-end">
                            {isSuspended ? (
                              <Badge variant="danger" size="sm" withDot>
                                {locale === "ar" ? "معلّق" : "Suspendu"}
                              </Badge>
                            ) : isLevelPaid ? (
                              <Badge variant="success" size="sm" withDot className="font-bold">
                                {t("formationLevelPaid")}
                              </Badge>
                            ) : isLevelPartial ? (
                              <Badge variant="warning" size="sm" withDot className="font-bold">
                                {t("formationLevelPartial")}
                              </Badge>
                            ) : (
                              <Badge variant="danger" size="sm" withDot className="font-bold">
                                {t("formationLevelUnpaid")}
                              </Badge>
                            )}
                          </div>
                        </div>

                        {/* 3 Metric Columns: Level Fee, Book Fee, Inscription Fee */}
                        <div className="grid grid-cols-3 gap-2 py-3 border-b border-border/70 text-center text-xs">
                          {/* Column 1: Level Payment */}
                          <div className="bg-surface-subtle p-2 rounded-lg border border-border/60">
                            <span className="text-[10px] text-muted block mb-0.5 font-medium">{t("formationLevelFee")}</span>
                            <span className="font-mono font-bold text-sm text-gray-900 block">
                              {cm.formationLevelPrice.toLocaleString()} DZD
                            </span>
                            <span className="text-[10px] block mt-1">
                              {isLevelPaid ? (
                                <span className="text-emerald-700 font-bold">{t("paid")}</span>
                              ) : isLevelPartial ? (
                                <span className="text-amber-800 font-semibold">
                                  {t("remaining")}: <strong className="font-mono text-danger">{cm.levelRemainingBalance.toLocaleString()} DZD</strong>
                                </span>
                              ) : (
                                <span className="text-danger font-bold">{t("unpaid")}</span>
                              )}
                            </span>
                          </div>

                          {/* Column 2: Book Fee */}
                          <div className="bg-surface-subtle p-2 rounded-lg border border-border/60">
                            <span className="text-[10px] text-muted block mb-0.5 font-medium">{t("formationBooksFee")}</span>
                            {cm.hasBooks ? (
                              <>
                                <span className="font-mono font-bold text-sm text-gray-900 block">
                                  {cm.bookFee.toLocaleString()} DZD
                                </span>
                                <span className="text-[10px] block mt-1">
                                  {cm.isBookPaid ? (
                                    <span className="text-emerald-700 font-bold">{t("formationBooksPaid")}</span>
                                  ) : (
                                    <span className="text-danger font-bold">{t("formationBooksUnpaid")}</span>
                                  )}
                                </span>
                              </>
                            ) : (
                              <span className="text-xs text-muted block py-2">{t("formationBooksNotRequired")}</span>
                            )}
                          </div>

                          {/* Column 3: Inscription Fee */}
                          <div className="bg-surface-subtle p-2 rounded-lg border border-border/60">
                            <span className="text-[10px] text-muted block mb-0.5 font-medium">{t("typeInscription")}</span>
                            <span className="font-mono font-bold text-sm text-gray-900 block">
                              {(cm.isInscriptionPaid ? cm.totalInscPaid : cm.requiredInscFee).toLocaleString()} DZD
                            </span>
                            <span className="text-[10px] block mt-1">
                              {cm.isInscriptionPaid ? (
                                <span className="text-emerald-700 font-bold">
                                  {cm.isInscriptionTransferred
                                    ? (locale === "ar" ? `مسدد (محول${cm.inscFromClassName ? ` من ${cm.inscFromClassName}` : ""})` : `Payé (Transféré${cm.inscFromClassName ? ` de ${cm.inscFromClassName}` : ""})`)
                                    : t("inscriptionSettled")}
                                </span>
                              ) : cm.isOwnerWaived ? (
                                <span className="text-amber-700 font-semibold">{t("inscriptionOwnerWaived")}</span>
                              ) : cm.isGroupWaived ? (
                                <span className="text-blue-700 font-semibold">{t("inscriptionGroupWaived")}</span>
                              ) : cm.isNonPayerInscWaived ? (
                                <span className="text-emerald-700 font-semibold">{locale === "ar" ? "معفى (غير دافع)" : "Exonéré (Non-payeur)"}</span>
                              ) : (
                                <span className="text-danger font-bold">{t("inscriptionDue")}</span>
                              )}
                            </span>
                          </div>
                        </div>

                        {/* Summary / Owed Strip */}
                        <div className="mt-2.5 py-2 px-2.5 bg-surface-subtle rounded-lg border border-border/70 flex items-center justify-between gap-2 text-[11px] flex-wrap">
                          {isLevelPaid && (!cm.hasBooks || cm.isBookPaid) && (cm.isInscriptionPaid || cm.isInscriptionWaived) ? (
                            <div className="flex items-center gap-1.5 text-emerald-800 font-semibold w-full">
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                              <span>{t("formationFullySettled")}</span>
                            </div>
                          ) : (
                            <div className="w-full flex items-center justify-between gap-2 flex-wrap">
                              <span className="text-muted font-medium">
                                {t("formationRemainingBalance")}
                              </span>
                              <div className="flex items-center gap-3 font-semibold text-gray-800 text-[11px]">
                                {cm.levelRemainingBalance > 0 && (
                                  <span className="text-danger font-mono font-bold">
                                    {locale === "ar" ? "المستوى:" : "Niveau :"} {cm.levelRemainingBalance.toLocaleString()} DZD
                                  </span>
                                )}
                                {cm.hasBooks && !cm.isBookPaid && (
                                  <span className="text-amber-700 font-mono">
                                    {locale === "ar" ? "الكتب:" : "Livres :"} {cm.bookFee.toLocaleString()} DZD
                                  </span>
                                )}
                                {!cm.isInscriptionPaid && !cm.isInscriptionWaived && (
                                  <span className="text-blue-800 font-mono">
                                    {locale === "ar" ? "التسجيل:" : "Insc :"} {cm.requiredInscFee.toLocaleString()} DZD
                                  </span>
                                )}
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Action Buttons */}
                        <div className="pt-3 flex items-center justify-between gap-2 flex-wrap text-xs">
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() =>
                              setVoucherModal({
                                isOpen: true,
                                type: "create",
                                classData: cm.class,
                                amountOwed: cm.levelRemainingBalance,
                                isBookPaid: cm.isBookPaid,
                              })
                            }
                          >
                            {t("formationPayAction")}
                          </Button>

                          <Link
                            href={`/list/formations/${cm.class.id}`}
                            className="text-xs font-semibold text-primary hover:underline"
                          >
                            {locale === "ar" ? "عرض صفحة الدورة التكوينية" : "Voir la formation"}
                          </Link>
                        </div>
                      </Card>
                    );
                  }

                  return (
                    <Card
                      key={cm.class.id}
                      className={`border p-4 transition-all rounded-xl ${
                        isSuspended
                          ? "border-rose-300 bg-rose-50/40"
                          : isTransferred || isUnenrolled
                          ? "border-dashed border-gray-300 bg-gray-50/50 opacity-80"
                          : isExpiring
                          ? "border-amber-400 bg-amber-50/40 ring-2 ring-amber-300/80 shadow-xs"
                          : isUnpaid
                          ? "border-red-300 bg-red-50/20"
                          : "border-border bg-surface"
                      }`}
                    >
                      {/* At-a-glance payment renewal banner for 1-session-left groups */}
                      {isExpiring && (
                        <div className="mb-3 p-2 bg-amber-100/90 border border-amber-300 rounded-lg flex items-center justify-between text-xs text-amber-950 font-semibold">
                          <span className="flex items-center gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                            {t("expiringNotice")}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setVoucherModal({
                                isOpen: true,
                                type: "create",
                                classData: cm.class,
                              })
                            }
                            className="text-[11px] text-amber-800 hover:text-amber-950 font-bold underline cursor-pointer"
                          >
                            {t("issueRenewalVoucher")}
                          </button>
                        </div>
                      )}

                      <div className="flex items-start justify-between gap-3 border-b border-border/70 pb-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <h4 className="font-bold text-gray-900 text-sm">{cm.class.name}</h4>
                            <Badge variant="primary" size="sm">
                              <Building2 className="w-3 h-3 inline me-1" />
                              {cm.class.branch.name}
                            </Badge>
                            {cm.class.level && (
                              <Badge variant="secondary" size="sm">
                                {cm.class.level.name}
                              </Badge>
                            )}
                          </div>
                          {cm.class.teacher && (
                            <p className="text-xs text-muted mt-0.5">
                              {t("teacherLabel")} <span className="text-gray-700">{cm.class.teacher.name}</span>
                            </p>
                          )}
                        </div>

                        {/* Status Badge */}
                        <div className="flex items-center gap-1.5 flex-wrap justify-end">
                          {(cm.enrollment as any).payerStatus === "NON_PAYER" && (
                            <Badge variant="success" size="sm">
                              <Sparkles className="w-3 h-3 text-success" />
                              <span>{locale === "ar" ? "معفى من الدفع" : "Non-payeur"}</span>
                            </Badge>
                          )}
                          {(cm.enrollment as any).payerStatus === "DISCOUNTED" && (
                            <Badge variant="primary" size="sm" className="bg-violet-100 text-violet-900 border border-violet-300 font-semibold">
                              <Tag className="w-3 h-3 text-violet-700" />
                              <span>
                                {locale === "ar"
                                  ? `تخفيض (${formatDiscountBadgeLabel((cm.enrollment as any).discountType, (cm.enrollment as any).discountValue, "ar")})`
                                  : `Remise (${formatDiscountBadgeLabel((cm.enrollment as any).discountType, (cm.enrollment as any).discountValue, "fr")})`}
                              </span>
                            </Badge>
                          )}
                          {(cm.enrollment as any).payerStatus === "SCHOOL_FEES_ONLY" && (
                            <Badge variant="primary" size="sm" className="bg-sky-100 text-sky-900 border border-sky-300 font-semibold">
                              <ShieldAlert className="w-3 h-3 text-sky-700" />
                              <span>
                                {locale === "ar"
                                  ? `حصة المدرسة (${cm.feeCalc.schoolPercentage}%)`
                                  : `Part école (${cm.feeCalc.schoolPercentage}%)`}
                              </span>
                            </Badge>
                          )}
                          {isSuspended ? (
                            <Badge variant="danger" size="sm" withDot>
                              {locale === "ar" ? "معلّق" : "Suspendu"}
                            </Badge>
                          ) : isTransferred ? (
                            <Badge variant="secondary" size="sm" withDot>
                              {locale === "ar" ? "رصيد منقول (غير مسجل)" : "Transféré (Désinscrit)"}
                            </Badge>
                          ) : isUnenrolled ? (
                            <Badge variant="neutral" size="sm" withDot>
                              {locale === "ar" ? "ملغى التسجيل" : "Désinscrit"}
                            </Badge>
                          ) : cm.status === "NON_PAYER" || (cm.enrollment as any).payerStatus === "NON_PAYER" ? (
                            <Badge variant="success" size="sm" withDot>
                              {locale === "ar" ? "معفى من الرسوم" : "Non-payeur (Exonéré)"}
                            </Badge>
                          ) : cm.status === "SIBLING_WAIVED" ? (
                            <Badge variant="secondary" size="sm" withDot className="font-bold">
                              {locale === "ar" ? "معفى (خصم إخوة 100%)" : "Exonéré (Fratrie 100%)"}
                            </Badge>
                          ) : cm.hasPayerSibling && cm.siblingDiscountPct >= 100 && cm.status === "UNPAID" ? (
                            <Badge variant="danger" size="sm" withDot className="font-bold">
                              {locale === "ar" ? "غير مدفوع (تابع للأخ)" : "Non payé (Fratrie)"}
                            </Badge>
                          ) : (cm.enrollment as any).payerStatus === "SCHOOL_FEES_ONLY" || cm.isSchoolFeesOnly ? (
                            isExpiring ? (
                              <Badge variant="warning" size="sm" withDot className="font-bold">
                                {locale === "ar" ? "حصة واحدة متبقية (حصة المدرسة)" : "1 séance restante (Part école)"}
                              </Badge>
                            ) : isPaid ? (
                              <Badge variant="success" size="sm" withDot>
                                {locale === "ar" ? `مدفوع (${cm.netSessions} حصص - حصة المدرسة)` : `Payé (${cm.netSessions} séa. - Part école)`}
                              </Badge>
                            ) : isUnpaid ? (
                              <Badge variant="danger" size="sm" withDot>
                                {locale === "ar"
                                  ? (cm.netSessions < 0 ? `${cm.netSessions} حصة (دين - حصة المدرسة)` : "غير مدفوع (حصة المدرسة)")
                                  : (cm.netSessions < 0 ? `${cm.netSessions} séa. (dette - Part école)` : "Non payé (Part école)")}
                              </Badge>
                            ) : null
                          ) : isExpiring ? (
                            <Badge variant="warning" size="sm" withDot className="font-bold">
                              {t("expiringWarningBadge")}
                            </Badge>
                          ) : isPaid ? (
                            <Badge variant="success" size="sm" withDot>
                              {t("paidBadge", { count: cm.netSessions })}
                            </Badge>
                          ) : isUnpaid ? (
                            <Badge variant="danger" size="sm" withDot>
                              {t("unpaidBadge", { count: cm.netSessions })}
                            </Badge>
                          ) : isSibling || cm.hasPayerSibling ? (
                            <Badge variant="secondary" size="sm" withDot>
                              {t("siblingBadge")}
                            </Badge>
                          ) : null}
                        </div>
                      </div>

                      {/* Sessions & Fees Metrics */}
                      <div className="grid grid-cols-3 gap-2 py-3 border-b border-border/70 text-center text-xs">
                        <div>
                          <span className="text-[10px] text-muted block">{t("sessionsRemaining")}</span>
                          <span
                            className={`font-mono font-bold text-sm ${
                              (cm.enrollment as any).payerStatus === "NON_PAYER" || cm.isSiblingWaived
                                ? "text-success-text"
                                : cm.netSessions <= 0
                                ? "text-danger"
                                : cm.netSessions === 1
                                ? "text-amber-700 bg-amber-100/80 px-2 py-0.5 rounded border border-amber-300 inline-block"
                                : "text-success-text"
                            }`}
                          >
                            {(cm.enrollment as any).payerStatus === "NON_PAYER"
                              ? (locale === "ar" ? "معفى" : "Exonéré")
                              : cm.isSiblingWaived
                              ? (locale === "ar" ? "معفى (أخ دافع)" : "Exonéré (Fratrie)")
                              : isSuspended && cm.suspensionDebtBreakdown
                              ? cm.suspensionDebtBreakdown.netSessionsAfterClearance
                              : cm.netSessions}
                          </span>
                          {((cm.enrollment as any).payerStatus === "SCHOOL_FEES_ONLY" || cm.isSchoolFeesOnly) && (
                            <span className="block text-[10px] text-sky-800 font-semibold mt-0.5">
                              {locale === "ar" ? "(حصة المدرسة)" : "(Part école)"}
                            </span>
                          )}
                          {cm.transferableSessions > cm.netSessions && (
                            <span
                              className="block text-[10px] text-blue-700 bg-blue-50 border border-blue-200 px-1.5 py-0.5 rounded font-medium mt-1 mx-auto max-w-fit"
                              title={
                                locale === "ar"
                                  ? `${cm.transferableSessions} حصص قابلة للتحويل (تشمل حصص الغياب المفتوح)`
                                  : `${cm.transferableSessions} séances transférables (inclut les absences ouvertes)`
                              }
                            >
                              {cm.transferableSessions} {locale === "ar" ? "قابلة للتحويل" : "transférables"}
                            </span>
                          )}
                          {cm.partialTransferRemainderDzd > 0 && (
                            <span
                              className="block text-[10px] text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded font-medium mt-1 mx-auto max-w-fit"
                              title={
                                locale === "ar"
                                  ? `رصيد محول جزئي (${cm.partialTransferPaidDzd.toLocaleString("ar-DZ")} دج) — المتبقي لإكمال الدورة: ${cm.partialTransferRemainderDzd.toLocaleString("ar-DZ")} دج`
                                  : `Transfert partiel (${cm.partialTransferPaidDzd.toLocaleString("fr-DZ")} DZD) — Reste à payer: ${cm.partialTransferRemainderDzd.toLocaleString("fr-DZ")} DZD`
                              }
                            >
                              {locale === "ar"
                                ? `متبقي ${cm.partialTransferRemainderDzd.toLocaleString("ar-DZ")} دج لإكمال الدورة`
                                : `Reste ${cm.partialTransferRemainderDzd.toLocaleString("fr-DZ")} DZD`}
                            </span>
                          )}
                        </div>
                        <div>
                          <span className="text-[10px] text-muted block">{t("sessionsConsumed")}</span>
                          <span className="font-mono font-semibold text-gray-800 text-sm">
                            {cm.attendedSessions}
                          </span>
                          {cm.sameTeacherHeldSessions > 0 && (
                            <span
                              className="block text-[10px] text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded font-medium mt-1 mx-auto max-w-fit cursor-help"
                              title={
                                locale === "ar"
                                  ? `يشمل ${cm.sameTeacherHeldSessions} حصة غياب مفتوح محولة من الفوج السابق لنفس الأستاذ`
                                  : `Inclut ${cm.sameTeacherHeldSessions} absence(s) ouverte(s) transférée(s) du groupe précédent du même professeur`
                              }
                            >
                              +{cm.sameTeacherHeldSessions} {locale === "ar" ? "غياب محول" : "abs. transf."}
                            </span>
                          )}
                        </div>
                        <div>
                          <span className="text-[10px] text-muted block">{t("inscriptionFeeStatus")}</span>
                          <span className="text-xs font-semibold text-gray-800">
                            {cm.isInscriptionPaid ? (
                              <span className="text-success-text font-bold">
                                {cm.isInscriptionTransferred
                                  ? (locale === "ar" ? `مسدد (محول${cm.inscFromClassName ? ` من ${cm.inscFromClassName}` : ""})` : `Payé (Transféré${cm.inscFromClassName ? ` de ${cm.inscFromClassName}` : ""})`)
                                  : t("inscriptionSettled")}
                              </span>
                            ) : cm.isOwnerWaived ? (
                              <span className="text-amber-700">{t("inscriptionOwnerWaived")}</span>
                            ) : cm.isGroupWaived ? (
                              <span className="text-blue-700">{t("inscriptionGroupWaived")}</span>
                            ) : cm.isNonPayerInscWaived ? (
                              <span className="text-emerald-700">{locale === "ar" ? "معفى (غير دافع)" : "Exonéré (Non-payeur)"}</span>
                            ) : (
                              <span className="text-danger font-bold">{t("inscriptionDue")}</span>
                            )}
                          </span>
                        </div>
                      </div>

                      {/* Post-Revision Official Enrollment Info Banner */}
                      {cm.revisionGapInfo?.hasPriorRevisionInGroup && (
                        <div className="mt-2.5 py-2 px-2.5 bg-teal-50/80 rounded-lg border border-teal-200 flex items-center justify-between gap-2 text-[11px] text-teal-950 font-medium flex-wrap">
                          <span className="flex items-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                            <span>
                              {locale === "ar"
                                ? `حضر سابقاً كزائر مراجعة (${cm.revisionGapInfo.priorRevisionCount} حصة مدفوعة مستقلة)${
                                    cm.revisionGapInfo.enrolledAt
                                      ? ` • مسجل رسمياً منذ ${formatPaymentDate(cm.revisionGapInfo.enrolledAt)}`
                                      : ""
                                  }`
                                : `Ancien visiteur révision (${cm.revisionGapInfo.priorRevisionCount} séance payée séparément)${
                                    cm.revisionGapInfo.enrolledAt
                                      ? ` • Inscrit le ${formatPaymentDate(cm.revisionGapInfo.enrolledAt)}`
                                      : ""
                                  }`}
                            </span>
                          </span>
                          <span className="text-[10px] font-bold text-teal-800 bg-teal-100/90 border border-teal-300 px-2 py-0.5 rounded">
                            {cm.revisionGapInfo.gapLessonsCount > 0
                              ? locale === "ar"
                                ? `${cm.revisionGapInfo.gapLessonsCount} حصة فاصلة غير محتسبة`
                                : `${cm.revisionGapInfo.gapLessonsCount} séance(s) d'écart non facturée(s)`
                              : locale === "ar"
                              ? "الفاصل قبل التسجيل غير محتسب"
                              : "Écart non facturé"}
                          </span>
                        </div>
                      )}

                      {/* Pricing / Owed Information row (§7.18) */}
                      <div className="mt-2.5 py-2 px-2.5 bg-surface-subtle rounded-lg border border-border/70 flex items-center justify-between gap-2 text-[11px] flex-wrap">
                        <span className="text-muted">
                          {locale === "ar" ? "تسعير الحصة لهذا التلميذ:" : "Tarif séance élève :"}
                        </span>
                        <div className="flex items-center gap-1.5 font-semibold text-gray-800">
                          {(cm.enrollment as any).payerStatus === "NON_PAYER" ? (
                            <span className="text-emerald-700 font-bold">
                              0 DZD ({locale === "ar" ? "معفى من رسوم الدروس" : "Exonéré de cours"})
                            </span>
                          ) : cm.isSiblingWaived ? (
                            <span className="text-emerald-700 font-bold">
                              0 DZD ({locale === "ar" ? "معفى (خصم إخوة 100%)" : "Exonéré (Fratrie 100%)"})
                            </span>
                          ) : (cm.enrollment as any).payerStatus === "SCHOOL_FEES_ONLY" ? (
                            <span className="text-amber-800 font-bold">
                              {cm.feeCalc.studentSessionFee.toLocaleString()} DZD / {locale === "ar" ? "حصة" : "séance"}
                              <span className="text-muted font-normal text-[10px] ms-1">
                                ({locale === "ar" ? `حصة المدرسة ${cm.feeCalc.schoolPercentage}%` : `part école ${cm.feeCalc.schoolPercentage}%`})
                              </span>
                            </span>
                          ) : (cm.enrollment as any).payerStatus === "DISCOUNTED" ? (
                            <span className="text-violet-800 font-bold">
                              <span className="line-through text-gray-400 font-normal me-1">
                                {cm.feeCalc.baseSessionFee.toLocaleString()} DZD
                              </span>
                              {cm.feeCalc.studentSessionFee.toLocaleString()} DZD / {locale === "ar" ? "حصة" : "séance"}
                              <span className="text-violet-700 font-semibold text-[10px] ms-1">
                                ({formatDiscountBadgeLabel((cm.enrollment as any).discountType, (cm.enrollment as any).discountValue, locale === "ar" ? "ar" : "fr")})
                              </span>
                            </span>
                          ) : (
                            <span>
                              {cm.feeCalc.studentSessionFee.toLocaleString()} DZD / {locale === "ar" ? "حصة" : "séance"}
                            </span>
                          )}
                        </div>

                        {isSuspended && cm.suspensionDebtBreakdown?.hasUnsettledDebt ? (
                          <div className="w-full pt-1.5 mt-1 border-t border-rose-200 flex flex-col gap-0.5 text-rose-800 font-bold text-[11px]">
                            <div className="flex items-center justify-between">
                              <span>
                                {locale === "ar"
                                  ? `دين قديم مستحق قبل التفعيل (${cm.suspensionDebtBreakdown.debtSessions} حصة):`
                                  : `Dette ancienne à régler (${cm.suspensionDebtBreakdown.debtSessions} séa.) :`}
                              </span>
                              <span className="font-mono">
                                {cm.suspensionDebtBreakdown.debtAmountDzd.toLocaleString()} DZD
                              </span>
                            </div>
                            <div className="text-[10px] font-medium text-rose-700 flex flex-wrap gap-x-2">
                              {cm.suspensionDebtBreakdown.unpaidPresentLessons.length + cm.suspensionDebtBreakdown.unpaidExtraCatchUpCount > 0 && (
                                <span>
                                  {locale === "ar"
                                    ? `• حضور غير مدفوع: ${cm.suspensionDebtBreakdown.unpaidPresentLessons.length + cm.suspensionDebtBreakdown.unpaidExtraCatchUpCount}`
                                    : `• Présentes impayées : ${cm.suspensionDebtBreakdown.unpaidPresentLessons.length + cm.suspensionDebtBreakdown.unpaidExtraCatchUpCount}`}
                                </span>
                              )}
                              {cm.suspensionDebtBreakdown.unpaidContinuedAbsenceLessons.length > 0 && (
                                <span>
                                  {locale === "ar"
                                    ? `• غيابات متتالية غير مدفوعة: ${cm.suspensionDebtBreakdown.unpaidContinuedAbsenceLessons.length}`
                                    : `• Abs. continues impayées : ${cm.suspensionDebtBreakdown.unpaidContinuedAbsenceLessons.length}`}
                                </span>
                              )}
                              {cm.suspensionDebtBreakdown.paidContinuedAbsenceLessons.length > 0 && (
                                <span className="text-amber-800">
                                  {locale === "ar"
                                    ? `• غيابات متتالية مدفوعة: ${cm.suspensionDebtBreakdown.paidContinuedAbsenceLessons.length}`
                                    : `• Abs. continues payées : ${cm.suspensionDebtBreakdown.paidContinuedAbsenceLessons.length}`}
                                </span>
                              )}
                            </div>
                          </div>
                        ) : !isSuspended && cm.netSessions < 0 && (cm.enrollment as any).payerStatus !== "NON_PAYER" && !cm.isSiblingWaived && (
                          <div className="w-full pt-1.5 mt-1 border-t border-border/60 flex items-center justify-between text-danger font-bold text-[11px]">
                            <span>
                              {locale === "ar"
                                ? `المبلغ المستحق (${Math.abs(cm.netSessions)} حصص مستهلكة):`
                                : `Montant dû (${Math.abs(cm.netSessions)} séances consommées) :`}
                            </span>
                            <span className="font-mono">
                              {(Math.abs(cm.netSessions) * cm.feeCalc.studentSessionFee).toLocaleString()} DZD
                            </span>
                          </div>
                        )}
                      </div>

                      {/* Action buttons for this group */}
                      <div className="pt-3 flex items-center justify-between gap-2 flex-wrap text-xs">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <Button
                            size="sm"
                            variant={isExpiring ? "primary" : "primary"}
                            onClick={() =>
                              setVoucherModal({
                                isOpen: true,
                                type: "create",
                                classData: cm.class,
                              })
                            }
                          >
                            {isExpiring ? t("issueVoucherNow") : t("issueVoucher")}
                          </Button>
                          {(!isInactive || (cm.transferableSessions ?? cm.netSessions ?? 0) > 0) && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                handleOpenTransfer(
                                  cm.enrollment,
                                  Math.max(0, cm.transferableSessions ?? cm.netRefundableSessions ?? cm.unconsumedInCycle ?? cm.netSessions),
                                  cm.openEndedHeldSessions || 0
                                )
                              }
                            >
                              {t("transferCredit")}
                            </Button>
                          )}
                        </div>

                        <Link
                          href={`/list/payments/class/${cm.class.id}`}
                          className="text-xs font-semibold text-primary hover:underline"
                        >
                          {t("fullClassGrid")}
                        </Link>
                      </div>
                    </Card>
                  );
                })}
              </div>
            ) : (
              <div className="py-8 text-center text-muted border border-dashed rounded-xl text-xs">
                {t("noEnrollments")}
              </div>
            )}
          </div>

          {/* SCOPED VOUCHERS & TRANSFERS HISTORY TABLE */}
          <div className="mt-8 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-gray-900">
                  {locale === "ar" ? "سجل وصولات الدفع وتحويلات الرصيد" : "Historique des Reçus & Mouvements de Crédit"} ({combinedItems.length})
                </h3>
                <p className="text-xs text-muted">
                  {locale === "ar"
                    ? "يتضمن الوصولات المسددة بالإضافة إلى سجل تحويلات الحصص بين الأفواج الدراسية"
                    : "Comprend les reçus d'encaissement et les transferts de solde de séances entre groupes"}
                </p>
              </div>

              {/* Filter Tabs: All vs Vouchers vs Transfers vs By Group */}
              <div
                className="flex items-center flex-wrap gap-0.5 bg-surface-muted p-1 rounded-xl border border-border text-xs font-semibold self-start sm:self-auto"
                role="tablist"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={historyTab === "all"}
                  onClick={() => {
                    setHistoryTab("all");
                    setIsHistoryExpanded(false);
                  }}
                  className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                    historyTab === "all"
                      ? "bg-primary text-white shadow-xs"
                      : "text-muted hover:text-gray-900"
                  }`}
                >
                  {locale === "ar" ? "الكل" : "Tous"} ({branchScopedVouchers.length + branchScopedTransfers.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={historyTab === "vouchers"}
                  onClick={() => {
                    setHistoryTab("vouchers");
                    setIsHistoryExpanded(false);
                  }}
                  className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                    historyTab === "vouchers"
                      ? "bg-primary text-white shadow-xs"
                      : "text-muted hover:text-gray-900"
                  }`}
                >
                  {locale === "ar" ? "وصولات فقط" : "Reçus"} ({branchScopedVouchers.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={historyTab === "transfers"}
                  onClick={() => {
                    setHistoryTab("transfers");
                    setIsHistoryExpanded(false);
                  }}
                  className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                    historyTab === "transfers"
                      ? "bg-primary text-white shadow-xs"
                      : "text-muted hover:text-gray-900"
                  }`}
                >
                  {locale === "ar" ? "تحويلات فقط" : "Transferts"} ({branchScopedTransfers.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={historyTab === "byGroup"}
                  onClick={() => {
                    setHistoryTab("byGroup");
                    setIsHistoryExpanded(false);
                  }}
                  className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                    historyTab === "byGroup"
                      ? "bg-primary text-white shadow-xs"
                      : "text-muted hover:text-gray-900"
                  }`}
                >
                  {t("tabByGroup")}
                </button>
              </div>
            </div>

            {historyTab === "byGroup" && (
              <div className="p-3 bg-surface-subtle/80 border border-border rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex items-center gap-2 shrink-0">
                  <Users className="w-3.5 h-3.5 text-primary shrink-0" />
                  <span className="text-xs font-bold text-gray-800">
                    {t("filterByGroupLabel")}
                  </span>
                </div>

                {availableVoucherGroups.length > 0 ? (
                  <div className="flex items-center flex-wrap gap-1.5 flex-1 max-h-40 overflow-y-auto">
                    {availableVoucherGroups.map((grp) => {
                      const isSelected = effectiveVoucherGroupId === grp.id;
                      return (
                        <button
                          key={grp.id}
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => {
                            setSelectedVoucherGroupId(grp.id);
                            setIsHistoryExpanded(false);
                          }}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 border ${
                            isSelected
                              ? "bg-primary text-white border-primary shadow-xs"
                              : "bg-surface text-gray-700 border-border hover:text-gray-900 hover:bg-surface-muted"
                          }`}
                        >
                          <span>{grp.name}</span>
                          {selectedBranchTab === "all" && availableBranches.length > 1 && grp.branchName && (
                            <span
                              className={`text-[10px] font-medium ${
                                isSelected ? "text-white/80" : "text-muted"
                              }`}
                            >
                              • {grp.branchName}
                            </span>
                          )}
                          {!grp.isActiveEnrollment && (
                            <span
                              className={`text-[10px] px-1 py-0.5 rounded leading-none ${
                                isSelected
                                  ? "bg-white/20 text-white"
                                  : "bg-gray-100 text-muted"
                              }`}
                            >
                              {grp.enrollmentStatus === "TRANSFERRED"
                                ? t("groupStatusTransferred")
                                : grp.enrollmentStatus === "SUSPENDED"
                                ? t("groupStatusSuspended")
                                : t("groupStatusInactive")}
                            </span>
                          )}
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded-full font-bold leading-none ${
                              isSelected
                                ? "bg-white/25 text-white"
                                : "bg-surface-muted text-muted"
                            }`}
                          >
                            {grp.voucherCount}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <span className="text-xs text-muted italic">
                    {t("noGroupsInScope")}
                  </span>
                )}
              </div>
            )}

            <div className="overflow-x-auto border border-border rounded-xl bg-surface shadow-xs">
              <table className="w-full text-xs">
                <thead className="bg-surface-muted text-muted border-b border-border font-semibold">
                  <tr>
                    <th className="p-3 text-start">{t("colVoucherCode")}</th>
                    <th className="p-3 text-start">{t("colGroup")}</th>
                    <th className="p-3 text-start">{t("colPaymentType")}</th>
                    <th className="p-3 text-start">{t("colPaymentDate")}</th>
                    <th className="p-3 text-end">{t("colAmount")}</th>
                    <th className="p-3 text-center">{t("colStatus")}</th>
                    <th className="p-3 text-end">{t("colActions")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {combinedItems.length > 0 ? (
                    displayedHistoryItems.map((item) => {
                      if (item.kind === "transfer") {
                        const trf = item.transfer;
                        const toClassMetric =
                          (trf.toClass?.id ? classMetricsMap.get(trf.toClass.id) : null) ||
                          allClassMetrics.find((m) => m.enrollment.id === trf.toEnrollmentId) ||
                          null;
                        const trfRefunds = allVouchers
                          .flatMap((v) => v.refunds || [])
                          .filter((r) => r.reason?.startsWith(`[TRF-#${trf.id}]`));
                        const trfTotalRefunded = trfRefunds.reduce((sum, r) => sum + Number(r.amount || 0), 0);
                        const fallbackCyclePrice = Number(
                          trf.toClass?.pricePerCycle ||
                            trf.fromClass?.pricePerCycle ||
                            toClassMetric?.class?.pricePerCycle ||
                            0
                        );
                        const fallbackSessionPrice = fallbackCyclePrice > 0 ? fallbackCyclePrice / 4 : 0;
                        const trfAmount =
                          Number(trf.amount || 0) > 0
                            ? Number(trf.amount)
                            : Math.round(Number(trf.transferredSessions || 0) * fallbackSessionPrice);
                        const trfRemainingBalance = Math.max(0, trfAmount - trfTotalRefunded);

                        const fromCyclePrice = Number(trf.fromClass?.pricePerCycle || 0);
                        const toCyclePrice = Number(trf.toClass?.pricePerCycle || toClassMetric?.class?.pricePerCycle || 0);
                        const destLessonPrice = toCyclePrice > 0 ? toCyclePrice / 4 : 0;
                        const isCrossPrice =
                          (typeof trf.notes === "string" && trf.notes.includes("[PRICE_DIFF_VIREMENT]")) ||
                          (fromCyclePrice > 0 && toCyclePrice > 0 && Math.abs(fromCyclePrice - toCyclePrice) >= 1);
                        const destSessions =
                          isCrossPrice && destLessonPrice > 0 && trfAmount > 0
                            ? Math.floor(trfAmount / destLessonPrice)
                            : Number(trf.transferredSessions || 0);

                        const trfPricePerSession =
                          isCrossPrice && destLessonPrice > 0
                            ? destLessonPrice
                            : trf.transferredSessions > 0
                            ? trfAmount / trf.transferredSessions
                            : fallbackSessionPrice;
                        const prevRefundedSessions =
                          trfPricePerSession > 0 ? Math.round(trfTotalRefunded / trfPricePerSession) : 0;
                        const remainingTransferSessions = Math.max(
                          0,
                          destSessions - prevRefundedSessions
                        );
                        const destNetSessions = toClassMetric ? toClassMetric.netSessions : remainingTransferSessions;
                        const unconsumedTransferSessions = Math.max(
                          0,
                          Math.min(remainingTransferSessions, destNetSessions)
                        );
                        const effectiveCap = Math.round(unconsumedTransferSessions * trfPricePerSession);
                        const maxRefundableTransfer = Math.min(trfRemainingBalance, effectiveCap);
                        const toMetric = toClassMetric || (trf.toClass ? classMetricsMap.get(trf.toClass.id) : null);
                        const canRefundTransfer =
                          !(toMetric?.hasPayerSibling && toMetric?.isSiblingWaived) &&
                          trfRemainingBalance > 0 &&
                          maxRefundableTransfer > 0 &&
                          unconsumedTransferSessions > 0;
                        const isFullyRefundedTransfer = trfRemainingBalance <= 0 && trfTotalRefunded > 0;
                        const isPartiallyRefundedTransfer = trfTotalRefunded > 0 && trfRemainingBalance > 0;

                        return (
                          <tr
                            key={`transfer-${trf.id}`}
                            className={`hover:bg-purple-50/40 transition-colors ${
                              isFullyRefundedTransfer
                                ? "bg-red-50/30 line-through text-muted"
                                : "bg-purple-50/20"
                            }`}
                          >
                            {/* Reference */}
                            <td className="p-3 text-start">
                              <span
                                className="font-mono font-bold text-purple-900 bg-purple-100/90 px-2 py-0.5 rounded-lg border border-purple-300 inline-flex items-center gap-1.5 shadow-2xs"
                                dir="ltr"
                              >
                                <ArrowRightLeft className="w-3.5 h-3.5 text-purple-700 shrink-0" />
                                TRF-#{trf.id}
                              </span>
                            </td>

                            {/* Class Names: Source -> Destination */}
                            <td className="p-3 text-start">
                              <div className="flex items-center gap-1.5 flex-wrap text-xs">
                                <span className="text-gray-800 font-medium">
                                  {trf.fromClass?.name || (locale === "ar" ? "فوج مصدر" : "Groupe source")}
                                </span>
                                <span className="text-purple-600 font-bold px-0.5 inline-block rtl:scale-x-[-1]">➔</span>
                                <span className="text-purple-950 font-bold">
                                  {trf.toClass?.name || (locale === "ar" ? "فوج هدف" : "Groupe cible")}
                                </span>
                              </div>
                            </td>

                            {/* Payment / Movement Type */}
                            <td className="p-3 text-start">
                              <Badge
                                variant="secondary"
                                size="sm"
                                className="bg-purple-100 text-purple-900 border-purple-300 font-semibold"
                              >
                                <ArrowRightLeft className="w-3 h-3 text-purple-600 inline me-1" />
                                {locale === "ar" ? "تحويل رصيد" : "Transfert de crédit"}
                              </Badge>
                            </td>

                            {/* Date */}
                            <td className="p-3 text-muted font-mono text-start whitespace-nowrap" dir="ltr">
                              <div>{formatPaymentDate(trf.transferredAt)}</div>
                              {(() => {
                                const time = formatPaymentTime(trf.transferredAt);
                                return time && time !== "00:00" && time !== "12:00" ? (
                                  <div className="text-[10px] text-muted">{time}</div>
                                ) : null;
                              })()}
                            </td>

                            {/* Sessions & Amount */}
                            <td className="p-3 text-end">
                              <span className="font-mono font-bold text-purple-900 block text-xs">
                                {isCrossPrice ? (
                                  <>
                                    +{destSessions} {locale === "ar" ? "حصص" : "séances"}
                                    <span className="text-[10px] text-muted font-normal block">
                                      ({locale === "ar" ? `من ${trf.transferredSessions} حصص سابقة` : `de ${trf.transferredSessions} séa. source`})
                                    </span>
                                  </>
                                ) : (
                                  `+${trf.transferredSessions} ${locale === "ar" ? "حصص" : "séances"}`
                                )}
                              </span>
                              <span className="text-[10px] text-muted font-mono block">
                                ({trfAmount.toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ")} DZD)
                              </span>
                            </td>

                            {/* Status */}
                            <td className="p-3 text-center">
                              {isFullyRefundedTransfer ? (
                                <Badge variant="danger" size="sm">
                                  {t("statusFullyRefunded")}
                                </Badge>
                              ) : isPartiallyRefundedTransfer ? (
                                <Badge variant="warning" size="sm">
                                  {t("statusPartiallyRefunded")}
                                </Badge>
                              ) : (
                                <Badge variant="success" size="sm" className="bg-emerald-50 text-emerald-800 border-emerald-200">
                                  {locale === "ar" ? "محول بنجاح" : "Transféré"}
                                </Badge>
                              )}
                            </td>

                            {/* Actions: Audit & Refund Buttons */}
                            <td className="p-3 text-end">
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setAuditModal({ isOpen: true, transfer: { ...trf, amount: trfAmount } })}
                                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-purple-100 hover:bg-purple-200 text-purple-900 border border-purple-300 transition-colors inline-flex items-center gap-1 cursor-pointer"
                                  title={locale === "ar" ? "عرض تدقيق التحويل" : "Détails et audit du transfert"}
                                >
                                  <ArrowRightLeft className="w-3 h-3 text-purple-700" />
                                  <span>{t("auditBtn")}</span>
                                </button>
                                {trfRefunds.length === 0 && (
                                  <button
                                    type="button"
                                    disabled={isTransferPending && cancellingTransferId === trf.id}
                                    onClick={() => handleCancelTransfer(trf)}
                                    className="px-2 py-1 rounded-lg text-[11px] font-semibold bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 transition-colors inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                    title={locale === "ar" ? "إلغاء وحذف التحويل وإعادة الرصيد للفوج السابق" : "Annuler et supprimer le transfert"}
                                  >
                                    <RotateCcw className="w-3 h-3 text-amber-700" />
                                    <span>{locale === "ar" ? "إلغاء التحويل" : "Annuler"}</span>
                                  </button>
                                )}
                                {canRefundTransfer && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleOpenTransferRefund(
                                        { ...trf, amount: trfAmount },
                                        trfRemainingBalance,
                                        maxRefundableTransfer,
                                        unconsumedTransferSessions
                                      )
                                    }
                                    className="px-2 py-1 rounded text-[11px] font-semibold bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 transition-colors cursor-pointer"
                                    title={t("refundTooltip")}
                                  >
                                    {t("refundBtn")}
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      }

                      const v = item.voucher;
                      const isRefundVoucher = Boolean(v.isRefund);
                      const totalRefunded = v.refunds?.reduce((sum, r) => sum + Number(r.amount), 0) || 0;
                      const remainingBalance = Number(v.remainingBalance ?? (Number(v.amount) - totalRefunded));
                      const isVoidedOrFullyRefunded = v.isVoided || remainingBalance <= 0;
                      const isPartiallyRefunded = totalRefunded > 0 && remainingBalance > 0;
                      const formattedLabel = formatVoucherDisplay(v);

                      // Refund eligibility and cashback cap calculation (§7.8)
                      const targetClassId = v.classId || v.class?.id;
                      const classMetric = targetClassId ? classMetricsMap.get(targetClassId) : null;

                      let canRefund = false;
                      let maxRefundable = 0;
                      let unconsumedSessions: number | undefined = undefined;

                      if (!isRefundVoucher && v.paymentType === "INSCRIPTION") {
                        const hasNeverAttended = classMetric
                          ? classMetric.attendedSessions === 0
                          : !(student.attendances || []).some(
                              (att: any) =>
                                (!targetClassId || att.lesson?.classId === targetClassId) &&
                                !att.lesson?.isFree &&
                                !att.lesson?.isTeacherAbsent &&
                                att.status === "PRESENT"
                            );
                        maxRefundable = hasNeverAttended ? remainingBalance : 0;
                        unconsumedSessions = undefined;
                        canRefund = !isVoidedOrFullyRefunded && remainingBalance > 0 && hasNeverAttended;
                      } else if (!isRefundVoucher && targetClassId && classMetric) {
                        const isMostRecentCycle = Boolean(
                          classMetric.mostRecentActiveCycle && classMetric.mostRecentActiveCycle.id === v.id
                        );
                        const pricePerSession = Number(v.amount) / 4;
                        const effectiveCap =
                          classMetric.effectiveLessonPrice > 0
                            ? classMetric.refundableAmount
                            : Math.round(classMetric.unconsumedInCycle * pricePerSession);
                        maxRefundable = Math.min(remainingBalance, effectiveCap);
                        unconsumedSessions = classMetric.unconsumedInCycle;
                        canRefund =
                          !isSiblingWaived100 &&
                          v.paymentType === "TUITION_4SESSION" &&
                          isMostRecentCycle &&
                          !isVoidedOrFullyRefunded &&
                          remainingBalance > 0 &&
                          maxRefundable > 0;
                      } else if (!isRefundVoucher && !targetClassId) {
                        // Non-class voucher (e.g. workshop / formation)
                        maxRefundable = remainingBalance;
                        canRefund = !isVoidedOrFullyRefunded && remainingBalance > 0;
                      }

                      return (
                        <tr
                          key={v.id}
                          className={`hover:bg-surface-subtle/80 transition-colors ${
                            isRefundVoucher
                              ? "bg-red-50/40"
                              : isVoidedOrFullyRefunded
                              ? "bg-red-50/30 line-through text-muted"
                              : ""
                          }`}
                        >
                          {/* Formatted Number strictly per specification */}
                          <td className="p-3 font-mono font-bold text-gray-900 text-start" dir="ltr">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span>{formattedLabel}</span>
                              {isRefundVoucher && (
                                <Badge variant="danger" size="sm">
                                  {locale === "ar" ? "استرداد" : "Remboursement"}
                                </Badge>
                              )}
                            </div>
                          </td>

                          {/* Class / Workshop Name */}
                          <td className="p-3 text-gray-800 font-medium text-start">
                            {v.class?.name || v.workshop?.title || (locale === "ar" ? "ورشة عمل / دورة" : "Atelier / Formation")}
                          </td>

                          {/* Payment Type */}
                          <td className="p-3 text-start">
                            <div className="flex flex-col items-start gap-1">
                              <Badge variant={isRefundVoucher ? "danger" : "neutral"} size="sm">
                                {getPaymentTypeLabel(v.paymentType)}
                              </Badge>
                              {v.paymentType === "REVISION_SESSION" && v.lesson?.startsAt && (
                                <span
                                  className="text-[10px] font-mono font-semibold text-teal-800 bg-teal-50 border border-teal-200 px-1.5 py-0.5 rounded"
                                  dir="ltr"
                                >
                                  {locale === "ar" ? "الحصة:" : "Séance :"} {formatPaymentDate(v.lesson.startsAt)}
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Date */}
                          <td className="p-3 text-muted font-mono text-start whitespace-nowrap" dir="ltr">
                            <div>{formatPaymentDate(v.issuedAt)}</div>
                            {(() => {
                              const time = formatPaymentTime(v.issuedAt);
                              return time && time !== "00:00" && time !== "12:00" ? (
                                <div className="text-[10px] text-muted">{time}</div>
                              ) : null;
                            })()}
                          </td>

                          {/* Amount */}
                          <td className={`p-3 font-mono font-bold text-end ${isRefundVoucher ? "text-danger" : "text-gray-900"}`}>
                            {isRefundVoucher ? "-" : ""}{Number(v.amount).toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ")} DZD
                          </td>

                          {/* Status */}
                          <td className="p-3 text-center">
                            {isRefundVoucher ? (
                              <Badge variant="danger" size="sm">
                                {locale === "ar" ? "وصل استرداد" : "Remboursement"}
                              </Badge>
                            ) : v.isVoided ? (
                              <Badge variant="danger" size="sm">
                                {t("statusVoided")}
                              </Badge>
                            ) : isPartiallyRefunded ? (
                              <Badge variant="warning" size="sm">
                                {t("statusPartiallyRefunded")}
                              </Badge>
                            ) : remainingBalance <= 0 && totalRefunded > 0 ? (
                              <Badge variant="danger" size="sm">
                                {t("statusFullyRefunded")}
                              </Badge>
                            ) : (
                              <Badge variant="success" size="sm">
                                {t("statusActive")}
                              </Badge>
                            )}
                          </td>

                          {/* Actions */}
                          <td className="p-3 text-end">
                            <div className="flex items-center justify-end gap-1.5">
                              {/* Edit Voucher button */}
                              {!isRefundVoucher && !v.isVoided && remainingBalance > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setVoucherModal({
                                      isOpen: true,
                                      type: "update",
                                      voucher: v,
                                      classData: v.class,
                                    })
                                  }
                                  className="w-7 h-7 flex items-center justify-center rounded-lg bg-surface-muted hover:bg-surface-subtle border border-border text-gray-700 transition-colors"
                                  title={t("editVoucherTitle")}
                                >
                                  <Image src="/update-black.png" alt="Edit" width={15} height={15} />
                                </button>
                              )}

                              {/* Print Receipt button */}
                              {(() => {
                                const isWorkshopVoucher = Boolean(v.workshopId || v.paymentType === "WORKSHOP");
                                const fallbackBranchName =
                                  v.workshop?.Branch?.name ||
                                  v.series?.issuingBranch?.name ||
                                  v.issuingBranch?.name ||
                                  student.registeredBranch?.name ||
                                  availableBranches.find((b) => b.id === v.issuingBranchId)?.name ||
                                  availableBranches[0]?.name ||
                                  "ECOLE";
                                const bundledForPrint = buildVoucherBundleForPrint(
                                  {
                                    ...v,
                                    student: student as any,
                                    class: (v.class ||
                                      (!isWorkshopVoucher ? classMetrics[0]?.class : null) || {
                                        name: isWorkshopVoucher
                                          ? v.workshop?.title || (locale === "ar" ? "ورشة عمل / دورة" : "Atelier")
                                          : locale === "ar"
                                          ? "فوج دراسي"
                                          : "Groupe",
                                        branch: { name: fallbackBranchName },
                                      }) as any,
                                  } as any,
                                  student.vouchers || []
                                );
                                return (
                                  <PrintTicketButton
                                    voucher={bundledForPrint as any}
                                    remainingSessions={
                                      !isWorkshopVoucher && v.paymentType !== "REVISION_SESSION"
                                        ? classMetric?.effectiveRemainingSessions
                                        : undefined
                                    }
                                    cycleRemainingFee={
                                      !isWorkshopVoucher &&
                                      v.paymentType !== "REVISION_SESSION" &&
                                      classMetric &&
                                      classMetric.cycleRemainingFee > 0
                                        ? classMetric.cycleRemainingFee
                                        : undefined
                                    }
                                    isPartial={
                                      Boolean((v as any).isPartial) ||
                                      (!isWorkshopVoucher && Boolean(classMetric?.perVoucherPartialMap?.[v.id]))
                                    }
                                  />
                                );
                              })()}

                              {/* Audit trail button */}
                              <button
                                type="button"
                                onClick={() => setAuditModal({ isOpen: true, voucher: v })}
                                className="px-2 py-1 rounded text-[11px] font-semibold bg-gray-100 hover:bg-sky-100 text-sky-800 border border-border transition-colors"
                                title={t("auditTooltip")}
                              >
                                {t("auditBtn")}
                              </button>

                              {/* Refund button - only on latest active cycle with unconsumed credit */}
                              {canRefund && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenRefund(v, maxRefundable, unconsumedSessions)}
                                  className="px-2 py-1 rounded text-[11px] font-semibold bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 transition-colors"
                                  title={t("refundTooltip")}
                                >
                                  {t("refundBtn")}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan={7} className="p-8 text-center text-muted">
                        {historyTab === "byGroup" && selectedVoucherGroup
                          ? t("noVouchersForGroup", { group: selectedVoucherGroup.name })
                          : t("noVouchersScope")}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* See more / See less button */}
            {combinedItems.length > INITIAL_HISTORY_COUNT && (
              <div className="pt-1 flex justify-center">
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full sm:w-auto flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-primary hover:bg-primary-soft/30 border-dashed cursor-pointer"
                  onClick={() => setIsHistoryExpanded(!isHistoryExpanded)}
                  leftIcon={
                    isHistoryExpanded ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )
                  }
                >
                  {isHistoryExpanded
                    ? t("seeLess")
                    : t("seeMore", {
                        count: combinedItems.length - INITIAL_HISTORY_COUNT,
                      })}
                </Button>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* MODAL 1: Issue or Edit Voucher */}
      {voucherModal.isOpen && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-xl shadow-xl relative w-full max-w-md max-h-[92vh] overflow-y-auto">
            <button
              onClick={() => setVoucherModal({ isOpen: false, type: "create" })}
              className="absolute top-4 end-4 text-gray-400 hover:text-gray-600 z-10"
            >
              <Image src="/close.png" alt="close" width={16} height={16} />
            </button>
            {(() => {
              const isWorkshopVoucherEdit =
                voucherModal.type === "update" &&
                voucherModal.voucher &&
                Boolean(voucherModal.voucher.workshopId || voucherModal.voucher.paymentType === "WORKSHOP");

              if (isWorkshopVoucherEdit && voucherModal.voucher) {
                const targetVoucher = voucherModal.voucher;
                return (
                  <form
                    className="p-5 flex flex-col gap-4 font-sans"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const fd = new FormData(e.currentTarget);
                      const amountVal = Number(fd.get("amount"));
                      const reasonVal = String(fd.get("reason") || "").trim();
                      if (!Number.isFinite(amountVal) || amountVal < 0) {
                        toast.error(locale === "ar" ? "المبلغ غير صالح." : "Montant invalide.");
                        return;
                      }
                      if (!reasonVal) {
                        toast.error(locale === "ar" ? "سبب التعديل مطلوب." : "Le motif est requis.");
                        return;
                      }
                      const res = await editVoucher(
                        { success: false, error: false },
                        {
                          voucherId: targetVoucher.id,
                          fieldName: "amount",
                          newValue: String(amountVal),
                          amount: amountVal,
                          reason: reasonVal,
                        }
                      );
                      if (res.success) {
                        toast.success(res.message);
                        setVoucherModal({ isOpen: false, type: "create" });
                        router.refresh();
                      } else {
                        toast.error(res.message);
                      }
                    }}
                  >
                    <h3 className="text-base font-bold text-gray-900 border-b pb-2">
                      {t("editVoucherTitle")}
                    </h3>
                    <p className="text-xs text-gray-600">
                      {targetVoucher.workshop?.title || (locale === "ar" ? "ورشة عمل / دورة" : "Atelier")} — #{targetVoucher.number}
                    </p>
                    <div className="flex flex-col gap-1">
                      <label className="text-xs font-semibold text-gray-600">
                        {locale === "ar" ? "المبلغ (دج)" : "Montant (DZD)"}
                      </label>
                      <input
                        name="amount"
                        type="number"
                        min="0"
                        step="any"
                        defaultValue={Number(targetVoucher.amount)}
                        required
                        className="ring-[1.5px] ring-gray-300 p-2 rounded-md text-sm"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <label className="text-xs font-semibold text-gray-600">
                        {locale === "ar" ? "سبب التعديل *" : "Motif de modification *"}
                      </label>
                      <textarea
                        name="reason"
                        rows={2}
                        required
                        className="ring-[1.5px] ring-gray-300 p-2 rounded-md text-sm"
                      />
                    </div>
                    <Button type="submit" variant="primary" size="lg" className="w-full">
                      {locale === "ar" ? "حفظ التعديل" : "Enregistrer"}
                    </Button>
                  </form>
                );
              }

              const modalMetric = voucherModal.classData?.id
                ? classMetricsMap.get(voucherModal.classData.id)
                : classMetrics[0];
              return (
                <PaymentForm
                  student={student as any}
                  classData={voucherModal.classData || classMetrics[0]?.class || { id: 1, name: locale === "ar" ? "فوج" : "Groupe", inscriptionFee: 0, pricePerCycle: 0 }}
                  setOpen={(open) => setVoucherModal({ ...voucherModal, isOpen: open })}
                  type={voucherModal.type}
                  data={voucherModal.voucher}
                  defaultInscriptionFee={configuredInscriptionFee}
                  remainingSessions={modalMetric?.effectiveRemainingSessions}
                  cycleRemainingFee={
                    modalMetric && modalMetric.cycleRemainingFee > 0
                      ? modalMetric.cycleRemainingFee
                      : undefined
                  }
                  amountOwedByStudent={voucherModal.amountOwed}
                  isBookPaid={voucherModal.isBookPaid}
                />
              );
            })()}
          </div>
        </div>
      )}

      {/* MODAL 2: Credit Transfer */}
      {transferModal.isOpen && transferModal.enrollment && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-xl shadow-xl relative w-full max-w-md p-5 font-sans">
            <button
              onClick={() => setTransferModal({ isOpen: false, maxSessions: 0 })}
              className="absolute top-4 end-4 text-gray-400 hover:text-gray-600"
            >
              <Image src="/close.png" alt="close" width={16} height={16} />
            </button>

            <h3 className="text-base font-bold text-gray-900 border-b pb-2">
              {t("modalTransferTitle")}
            </h3>
            <p className="text-xs text-muted mt-2">
              {t("modalTransferDesc", { group: transferModal.enrollment.class.name })}
            </p>

            <div className="mt-4 space-y-3 text-xs">
              <div className="bg-blue-50 p-2.5 rounded border border-blue-200 text-blue-900 flex flex-col gap-1">
                <div>
                  {t("modalTransferAvailable")} <strong>{transferModal.maxSessions} {t("sessionsUnit")}</strong>
                </div>
                {Boolean(transferModal.openEndedHeldSessions && transferModal.openEndedHeldSessions > 0) && (() => {
                  const srcTeacherId =
                    transferModal.enrollment?.class?.teacherId ??
                    transferModal.enrollment?.class?.teacher?.id ??
                    null;
                  const selectedTarget = targetClassId
                    ? availableClassesForTransfer.find((c) => c.id === Number(targetClassId))
                    : null;
                  const isSameTeacherTarget = Boolean(
                    srcTeacherId &&
                      selectedTarget?.teacherId &&
                      srcTeacherId === selectedTarget.teacherId
                  );
                  const isDifferentTeacherTarget = Boolean(
                    selectedTarget && !isSameTeacherTarget
                  );
                  const heldCount = transferModal.openEndedHeldSessions;

                  if (isSameTeacherTarget) {
                    return (
                      <p className="text-[11px] text-amber-900 bg-amber-50 p-1.5 rounded border border-amber-300 font-medium leading-relaxed">
                        {locale === "ar"
                          ? `تنبيه (نفس الأستاذ): يشمل الرصيد المتاح ${heldCount} حصة غياب مفتوح. عند التحويل إلى فوج آخر لنفس الأستاذ، تُنقل هذه الغيابات وتُخصم من الرصيد عند استئناف الحضور.`
                          : `Attention (même professeur) : inclut ${heldCount} absence(s) ouverte(s). En transférant vers un autre groupe du même professeur, ces absences suivent l'élève et sont déduites à la reprise.`}
                      </p>
                    );
                  }
                  if (isDifferentTeacherTarget) {
                    return (
                      <p className="text-[11px] text-blue-800 bg-white/80 p-1.5 rounded border border-blue-100 font-medium leading-relaxed">
                        {locale === "ar"
                          ? `يشمل الرصيد المتاح ${heldCount} حصة غياب في نهاية المسار قابلة للاسترجاع والتحويل لأستاذ آخر دون خصم من رصيد التلميذ.`
                          : `Inclut ${heldCount} séance(s) d'absence ouverte de fin de parcours, transférable(s) vers un autre professeur sans pénalité.`}
                      </p>
                    );
                  }
                  return (
                    <p className="text-[11px] text-blue-800 bg-white/80 p-1.5 rounded border border-blue-100 font-medium leading-relaxed">
                      {locale === "ar"
                        ? `يشمل الرصيد المتاح ${heldCount} حصة غياب في نهاية المسار (تُحوّل دون خصم لأستاذ مختلف، وتُحتسب عند استئناف الحضور إذا كان التحويل لفوج آخر لنفس الأستاذ).`
                        : `Inclut ${heldCount} absence(s) ouverte(s) de fin de parcours (transférées sans pénalité vers un autre professeur, ou déduites à la reprise pour le même professeur).`}
                    </p>
                  );
                })()}
              </div>

              <div>
                <label className="font-semibold block mb-1">{t("modalTransferTargetClass")}</label>
                <SearchableGroupSelect
                  options={availableClassesForTransfer
                    .filter((c) => {
                      if (c.id === transferModal.enrollment?.classId) return false;
                      const fromClass = transferModal.enrollment?.class;
                      if (!fromClass) return true;
                      const isSrcFormation = Boolean(fromClass.isFormation || fromClass.formationLevelId);
                      const isTargetFormation = Boolean(c.isFormation || c.formationLevelId);
                      if (isSrcFormation !== isTargetFormation) return false;
                      if (isSrcFormation) {
                        return (
                          fromClass.formationLevelId != null &&
                          c.formationLevelId != null &&
                          c.formationLevelId === fromClass.formationLevelId
                        );
                      }
                      const fromLevelId = fromClass.level?.id ?? fromClass.levelId;
                      return (
                        fromLevelId != null &&
                        c.levelId != null &&
                        c.levelId === fromLevelId
                      );
                    })
                    .map((c) => ({
                      id: c.id,
                      name: c.name,
                      secondaryLabel: c.branch.name,
                    }))}
                  value={targetClassId}
                  onChange={(val) => setTargetClassId(val ? Number(val) : "")}
                  placeholder={t("modalTransferSelectPlaceholder")}
                  searchPlaceholder={locale === "ar" ? "بحث عن فوج..." : "Rechercher un groupe..."}
                  buttonClassName="text-xs p-2 min-h-[38px]"
                />
              </div>

              <div>
                <label className="font-semibold block mb-1">{t("modalTransferCountLabel")}</label>
                <div className="relative flex items-center">
                  <input
                    type="number"
                    min="0"
                    max={transferModal.maxSessions}
                    value={sessionsToTransfer}
                    onChange={(e) => setSessionsToTransfer(Number(e.target.value))}
                    className="w-full border border-border rounded p-2 text-xs font-mono pe-16"
                  />
                  {transferModal.maxSessions > 0 && (
                    <button
                      type="button"
                      onClick={() => setSessionsToTransfer(transferModal.maxSessions)}
                      className="absolute end-1.5 px-2.5 py-1 text-xs font-bold rounded-md bg-primary text-white hover:bg-primary-dark transition-colors cursor-pointer shadow-2xs"
                      title={locale === "ar" ? "تحديد كامل الرصيد المتاح" : "Définir le maximum disponible"}
                    >
                      MAX
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label className="font-semibold block mb-1">{t("modalTransferNotesLabel")}</label>
                <input
                  type="text"
                  placeholder={t("modalTransferNotesPlaceholder")}
                  value={transferNotes}
                  onChange={(e) => setTransferNotes(e.target.value)}
                  className="w-full border border-border rounded p-2 text-xs"
                />
              </div>

              <div className="pt-3 flex gap-2 justify-end">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={handleExecuteTransfer}
                  disabled={
                    isTransferPending ||
                    !targetClassId ||
                    sessionsToTransfer < 0 ||
                    sessionsToTransfer > transferModal.maxSessions
                  }
                >
                  {isTransferPending ? t("modalTransferSubmitting") : t("modalTransferConfirm")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setTransferModal({ isOpen: false, maxSessions: 0 })}
                >
                  {tCommon("cancel")}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: Audit Trail Modal */}
      {auditModal.isOpen && (auditModal.voucher || auditModal.transfer) && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-xl shadow-xl relative w-full max-w-lg max-h-[92vh] overflow-y-auto p-5 font-sans">
            <button
              onClick={() => setAuditModal({ isOpen: false })}
              className="absolute top-4 end-4 text-gray-400 hover:text-gray-600"
            >
              <Image src="/close.png" alt="close" width={16} height={16} />
            </button>

            {auditModal.transfer ? (
              <div>
                <h3 className="text-base font-bold text-gray-900 border-b pb-2 flex items-center gap-2">
                  <span className="p-1 rounded bg-purple-100 text-purple-700">
                    <ArrowRightLeft className="w-4 h-4" />
                  </span>
                  <span>
                    {locale === "ar"
                      ? `سجل تدقيق تحويل الرصيد #TRF-${auditModal.transfer.id}`
                      : `Journal d'audit du transfert #TRF-${auditModal.transfer.id}`}
                  </span>
                </h3>

                <div className="mt-4 space-y-3 text-xs">
                  <div className="bg-purple-50/60 p-3.5 rounded-xl border border-purple-200/80 space-y-2">
                    <div className="flex justify-between items-center py-1 border-b border-purple-100">
                      <span className="text-muted">{locale === "ar" ? "الفوج المصدر (القديم) :" : "Groupe d'origine :"}</span>
                      <span className="font-bold text-gray-900">
                        {auditModal.transfer.fromClass?.name || (locale === "ar" ? "فوج مصدر" : "Groupe source")}
                        {auditModal.transfer.fromClass?.branch?.name && (
                          <span className="text-[10px] text-muted font-normal ms-1">
                            ({auditModal.transfer.fromClass.branch.name})
                          </span>
                        )}
                      </span>
                    </div>

                    <div className="flex justify-between items-center py-1 border-b border-purple-100">
                      <span className="text-muted">{locale === "ar" ? "الفوج الهدف (الجديد) :" : "Groupe de destination :"}</span>
                      <span className="font-bold text-purple-950">
                        {auditModal.transfer.toClass?.name || (locale === "ar" ? "فوج هدف" : "Groupe cible")}
                        {auditModal.transfer.toClass?.branch?.name && (
                          <span className="text-[10px] text-muted font-normal ms-1">
                            ({auditModal.transfer.toClass.branch.name})
                          </span>
                        )}
                      </span>
                    </div>

                    {(() => {
                      const fromCyclePrice = Number(auditModal.transfer.fromClass?.pricePerCycle || 0);
                      const toCyclePrice = Number(auditModal.transfer.toClass?.pricePerCycle || 0);
                      const destLessonPrice = toCyclePrice > 0 ? toCyclePrice / 4 : 0;
                      const isCrossPrice =
                        (typeof auditModal.transfer.notes === "string" && auditModal.transfer.notes.includes("[PRICE_DIFF_VIREMENT]")) ||
                        (fromCyclePrice > 0 && toCyclePrice > 0 && Math.abs(fromCyclePrice - toCyclePrice) >= 1);
                      const destSessions =
                        isCrossPrice && destLessonPrice > 0 && Number(auditModal.transfer.amount || 0) > 0
                          ? Math.floor(Number(auditModal.transfer.amount) / destLessonPrice)
                          : auditModal.transfer.transferredSessions;

                      return (
                        <div className="flex justify-between items-center py-1 border-b border-purple-100">
                          <span className="text-muted">{locale === "ar" ? "عدد الحصص المنقولة :" : "Séances transférées :"}</span>
                          <div className="text-end font-mono">
                            <span className="font-bold text-sm text-purple-900 block">
                              +{auditModal.transfer.transferredSessions} {locale === "ar" ? "حصص من الفوج السابق" : "séances du groupe source"}
                            </span>
                            {isCrossPrice && (
                              <span className="text-xs font-semibold text-purple-700 block mt-0.5">
                                ➔ +{destSessions} {locale === "ar" ? "حصص معتمدة في الفوج الجديد" : "séances créditées dans le nouveau groupe"}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                    <div className="flex justify-between items-center py-1 border-b border-purple-100">
                      <span className="text-muted">{locale === "ar" ? "القيمة المالية المعادلة :" : "Valeur financière équivalente :"}</span>
                      <span className="font-mono font-bold text-gray-900">
                        {Number(auditModal.transfer.amount || 0).toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ")} DZD
                      </span>
                    </div>

                    <div className="flex justify-between items-center py-1 border-b border-purple-100">
                      <span className="text-muted">{locale === "ar" ? "الموظف المنفذ للتحويل :" : "Effectué par :"}</span>
                      <span className="font-semibold text-gray-800">{auditModal.transfer.transferredBy}</span>
                    </div>

                    <div className="flex justify-between items-center py-1">
                      <span className="text-muted">{locale === "ar" ? "تاريخ ووقت التحويل :" : "Date et heure du transfert :"}</span>
                      <span className="font-mono text-gray-800" dir="ltr">
                        {formatPaymentDateTime(auditModal.transfer.transferredAt)}
                      </span>
                    </div>
                  </div>

                  {/* Notes / Reason */}
                  <div className="bg-surface-subtle p-3 rounded-xl border border-border">
                    <p className="font-bold text-gray-900 mb-1">
                      {locale === "ar" ? "سبب / ملاحظات التحويل :" : "Motif / Remarques du transfert :"}
                    </p>
                    <p className="text-gray-700 italic">
                      {auditModal.transfer.notes ||
                        (locale === "ar" ? "لا توجد ملاحظات مسجلة." : "Aucune remarque spécifiée lors du transfert.")}
                    </p>
                  </div>

                  {/* Refunds trail for this transfer */}
                  {(() => {
                    const trf = auditModal.transfer!;
                    const trfRefunds = allVouchers
                      .flatMap((v) => v.refunds || [])
                      .filter((r) => r.reason?.startsWith(`[TRF-#${trf.id}]`));
                    const toClassMetric =
                      (trf.toClass?.id ? classMetricsMap.get(trf.toClass.id) : null) ||
                      allClassMetrics.find((m) => m.enrollment.id === trf.toEnrollmentId) ||
                      null;
                    const trfTotalRefunded = trfRefunds.reduce((sum, r) => sum + Number(r.amount || 0), 0);
                    const fallbackCyclePrice = Number(
                      trf.toClass?.pricePerCycle ||
                        trf.fromClass?.pricePerCycle ||
                        toClassMetric?.class?.pricePerCycle ||
                        0
                    );
                    const fallbackSessionPrice = fallbackCyclePrice > 0 ? fallbackCyclePrice / 4 : 0;
                    const trfAmount =
                      Number(trf.amount || 0) > 0
                        ? Number(trf.amount)
                        : Math.round(Number(trf.transferredSessions || 0) * fallbackSessionPrice);
                    const trfRemainingBalance = Math.max(0, trfAmount - trfTotalRefunded);
                    const trfPricePerSession =
                      trf.transferredSessions > 0 ? trfAmount / trf.transferredSessions : fallbackSessionPrice;
                    const prevRefundedSessions =
                      trfPricePerSession > 0 ? Math.round(trfTotalRefunded / trfPricePerSession) : 0;
                    const remainingTransferSessions = Math.max(
                      0,
                      Number(trf.transferredSessions || 0) - prevRefundedSessions
                    );
                    const destNetSessions = toClassMetric ? toClassMetric.netSessions : remainingTransferSessions;
                    const unconsumedTransferSessions = Math.max(
                      0,
                      Math.min(remainingTransferSessions, destNetSessions)
                    );
                    const effectiveCap = Math.round(unconsumedTransferSessions * trfPricePerSession);
                    const maxRefundableTransfer = Math.min(trfRemainingBalance, effectiveCap);
                    const canRefundTransfer =
                      !(toClassMetric?.hasPayerSibling && toClassMetric?.isSiblingWaived) &&
                      trfRemainingBalance > 0 &&
                      maxRefundableTransfer > 0 &&
                      unconsumedTransferSessions > 0;

                    return (
                      <>
                        {trfRefunds.length > 0 && (
                          <div className="space-y-2">
                            <p className="font-bold text-red-800">{t("modalAuditRefundsTitle")}</p>
                            {trfRefunds.map((rf) => (
                              <div key={rf.id} className="bg-red-50 p-2.5 rounded border border-red-200">
                                <div className="flex justify-between font-bold text-red-700">
                                  <span>
                                    {t("modalAuditRefundItem", {
                                      amount: Number(rf.amount).toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ"),
                                    })}
                                  </span>
                                  <span className="text-muted text-[10px] font-normal" dir="ltr">
                                    {formatPaymentDateTime(rf.refundedAt)}
                                  </span>
                                </div>
                                <div className="mt-1 text-gray-700">
                                  {t("modalAuditRefundReason", {
                                    reason: rf.reason.replace(/^\[TRF-#\d+\]\s*/, ""),
                                  })}
                                </div>
                                <div className="text-[10px] text-muted mt-0.5">
                                  {t("modalAuditRefundBy", { user: rf.refundedBy })}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                        {canRefundTransfer && (
                          <div className="pt-2 border-t border-border flex items-center justify-between gap-2">
                            <span className="text-xs text-muted">
                              {t("cashbackCapInfo", {
                                count: unconsumedTransferSessions,
                                amount: maxRefundableTransfer.toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ"),
                              })}
                            </span>
                            <Button
                              size="sm"
                              variant="danger"
                              onClick={() =>
                                handleOpenTransferRefund(
                                  { ...trf, amount: trfAmount },
                                  trfRemainingBalance,
                                  maxRefundableTransfer,
                                  unconsumedTransferSessions
                                )
                              }
                            >
                              {t("refundBtn")}
                            </Button>
                          </div>
                        )}
                        {trfRefunds.length === 0 && (
                          <div className="pt-2 border-t border-border flex items-center justify-between gap-2">
                            <span className="text-xs text-muted">
                              {locale === "ar"
                                ? "إلغاء هذا التحويل نهائياً وإعادة الحصص للفوج المصدر"
                                : "Annuler définitivement ce transfert et restaurer le groupe source"}
                            </span>
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={isTransferPending && cancellingTransferId === trf.id}
                              onClick={() => handleCancelTransfer(trf)}
                              className="bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300"
                            >
                              <RotateCcw className="w-3.5 h-3.5 me-1 inline" />
                              {locale === "ar" ? "إلغاء وحذف التحويل" : "Annuler le transfert"}
                            </Button>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
              </div>
            ) : auditModal.voucher ? (
              <div>
                <h3 className="text-base font-bold text-gray-900 border-b pb-2">
                  {t("modalAuditTitle", { voucher: formatVoucherDisplay(auditModal.voucher) })}
                </h3>

                <div className="mt-4 space-y-3 text-xs">
                  <div className="bg-surface-muted p-3 rounded-lg border border-border space-y-1">
                    <div className="flex justify-between">
                      <span className="text-muted">{t("modalAuditAmount")}</span>
                      <span className="font-mono font-bold">{Number(auditModal.voucher.amount).toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ")} DZD</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted">{t("modalAuditIssuedBy")}</span>
                      <span>{auditModal.voucher.issuedBy}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted">{t("modalAuditIssuedAt")}</span>
                      <span className="font-mono" dir="ltr">{formatPaymentDateTime(auditModal.voucher.issuedAt)}</span>
                    </div>
                  </div>

                  {/* Edits trail */}
                  {auditModal.voucher.edits && auditModal.voucher.edits.length > 0 && (
                    <div className="space-y-2">
                      <p className="font-bold text-amber-800">{t("modalAuditEditsTitle")}</p>
                      {auditModal.voucher.edits.map((ed) => (
                        <div key={ed.id} className="bg-amber-50 p-2.5 rounded border border-amber-200">
                          <div>
                            {t("modalAuditFieldChanged", {
                              field: ed.fieldName,
                              oldVal: ed.oldValue,
                              newVal: ed.newValue,
                            })}
                          </div>
                          <div className="text-muted text-[10px] mt-0.5">
                            {t("modalAuditEditedBy", {
                              user: ed.editedBy,
                              date: formatPaymentDateTime(ed.editedAt),
                            })}
                          </div>
                          {ed.reason && <p className="text-gray-600 italic mt-0.5">{t("modalAuditEditReason", { reason: ed.reason })}</p>}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Refunds trail */}
                  {auditModal.voucher.refunds && auditModal.voucher.refunds.length > 0 && (
                    <div className="space-y-2">
                      <p className="font-bold text-red-800">{t("modalAuditRefundsTitle")}</p>
                      {auditModal.voucher.refunds.map((rf) => (
                        <div key={rf.id} className="bg-red-50 p-2.5 rounded border border-red-200">
                          <div className="flex justify-between font-bold text-red-700">
                            <span>{t("modalAuditRefundItem", { amount: Number(rf.amount).toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ") })}</span>
                            <span className="text-muted text-[10px] font-normal" dir="ltr">{formatPaymentDateTime(rf.refundedAt)}</span>
                          </div>
                          <div className="mt-1 text-gray-700">{t("modalAuditRefundReason", { reason: rf.reason })}</div>
                          <div className="text-[10px] text-muted mt-0.5">{t("modalAuditRefundBy", { user: rf.refundedBy })}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* MODAL 4: Refund Modal */}
      {refundModal.isOpen && (refundModal.voucher || refundModal.transfer) && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-xl shadow-xl relative w-full max-w-md p-5 font-sans">
            <button
              onClick={() => setRefundModal({ isOpen: false, remainingBalance: 0, maxRefundable: 0, unconsumedSessions: 0 })}
              className="absolute top-4 end-4 text-gray-400 hover:text-gray-600"
            >
              <Image src="/close.png" alt="close" width={16} height={16} />
            </button>

            <h3 className="text-base font-bold text-gray-900 border-b pb-2 flex items-center gap-2">
              <span className="text-red-600 font-mono" dir="ltr">
                {t("modalRefundTitle", {
                  voucher: refundModal.voucher
                    ? formatVoucherDisplay(refundModal.voucher)
                    : `TRF-#${refundModal.transfer!.id}`,
                })}
              </span>
            </h3>

            <div className="mt-4 space-y-3 text-xs">
              {/* Cashback Cap Banner */}
              <div className="bg-blue-50 border border-blue-200 p-3 rounded-lg space-y-1.5 font-mono">
                <div className="flex justify-between">
                  <span className="text-muted">{t("originalVoucherAmount")}</span>
                  <span className="font-bold text-gray-900">
                    {Number(
                      refundModal.voucher
                        ? refundModal.voucher.amount
                        : refundModal.transfer?.amount ?? refundModal.remainingBalance
                    ).toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ")} DZD
                  </span>
                </div>
                <div className="flex justify-between text-green-700 font-bold">
                  <span>{t("modalRefundAvailable")}</span>
                  <span className="text-sm">
                    {(refundModal.maxRefundable ?? refundModal.remainingBalance).toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ")} DZD
                  </span>
                </div>
                {refundModal.unconsumedSessions !== undefined && (
                  <p className="text-[11px] text-muted border-t border-blue-200/60 pt-1 font-sans">
                    {t("cashbackCapInfo", {
                      count: refundModal.unconsumedSessions,
                      amount: (refundModal.maxRefundable ?? refundModal.remainingBalance).toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ"),
                    })}
                  </p>
                )}
              </div>

              {/* Fast Presets */}
              {(refundModal.maxRefundable ?? 0) > 0 && (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setRefundAmount(refundModal.maxRefundable)}
                    className={`flex-1 py-1.5 px-2 rounded-lg border text-xs font-semibold transition-colors ${
                      Number(refundAmount) === refundModal.maxRefundable
                        ? "bg-red-600 text-white border-red-600 shadow-xs"
                        : "bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100"
                    }`}
                  >
                    100% ({refundModal.maxRefundable.toLocaleString(locale === "ar" ? "ar-DZ" : "fr-DZ")} DZD)
                  </button>
                  <button
                    type="button"
                    onClick={() => setRefundAmount(Math.round(refundModal.maxRefundable / 2))}
                    className="py-1.5 px-3 rounded-lg border border-gray-200 text-xs font-semibold bg-gray-50 text-gray-700 hover:bg-gray-100"
                  >
                    50%
                  </button>
                </div>
              )}

              <div>
                <label className="font-semibold block mb-1">{t("modalRefundAmountLabel")}</label>
                <input
                  type="number"
                  min="1"
                  max={refundModal.maxRefundable ?? refundModal.remainingBalance}
                  value={refundAmount}
                  onChange={(e) => setRefundAmount(e.target.value === "" ? "" : Number(e.target.value))}
                  className="w-full border border-border rounded p-2 font-mono font-bold text-red-600 focus:ring-1 focus:ring-primary outline-none"
                />
              </div>

              <div>
                <label className="font-semibold block mb-1">{t("modalRefundReasonLabel")}</label>
                <textarea
                  rows={2}
                  value={refundReason}
                  onChange={(e) => setRefundReason(e.target.value)}
                  placeholder={t("modalRefundReasonPlaceholder")}
                  className="w-full border border-border rounded p-2 focus:ring-1 focus:ring-primary outline-none"
                />
              </div>

              <div className="pt-3 flex gap-2 justify-end border-t">
                <Button
                  size="sm"
                  variant="danger"
                  onClick={handleExecuteRefund}
                  disabled={
                    isRefundPending ||
                    !refundAmount ||
                    Number(refundAmount) <= 0 ||
                    Number(refundAmount) > (refundModal.maxRefundable ?? refundModal.remainingBalance) ||
                    !refundReason ||
                    refundReason.trim().length < 3
                  }
                >
                  {isRefundPending ? t("modalRefundSubmitting") : t("modalRefundConfirm")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setRefundModal({ isOpen: false, remainingBalance: 0, maxRefundable: 0, unconsumedSessions: 0 })}
                >
                  {tCommon("cancel")}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
