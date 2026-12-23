"use client";

import { useState, useMemo, useEffect } from "react";
import { Student } from "@prisma/client";
import Image from "next/image";
import { Link } from "@/i18n/navigation";
import { useRouter } from "next/navigation";
import { LessonInstance, AttendanceCellDetail } from "@/app/[locale]/(dashboard)/list/attendance/class/[id]/page";
import { useTranslations, useLocale } from "next-intl";
import { useSearchParams } from "next/navigation";
import { Search, X, Check, FileText, RotateCcw, Loader2, Users, UserCheck, UserPlus, Clock } from "lucide-react";
import { markSingleAttendanceAction, deleteSingleAttendanceAction, enrollStudentInClassAction } from "@/lib/actions";
import { formatSuspensionDebtToastMessage } from "@/lib/studentBilling";
import { notifyAttendanceChanged } from "@/lib/attendanceEvents";
import { toast } from "react-toastify";
import { Badge } from "@/components/ui/Badge";
import { FilterTabs } from "@/components/ui/FilterTabs";
import { formatDZD } from "@/lib/algiersDate";

export type StudentBalanceInfo = {
    isFormation: boolean;
    netSessions?: number;
    status?: "PAID" | "EXPIRING" | "UNPAID" | "SIBLING_WAIVED" | "NON_PAYER";
    isSchoolFeesOnly?: boolean;
    isDiscounted?: boolean;
    discountLabel?: string | null;
    payerStatus?: string;
    hasPayerSibling?: boolean;
    levelPrice?: number;
    totalPaidFormation?: number;
    levelRemainingBalance?: number;
    isLevelPaid?: boolean;
    isLevelPartiallyPaid?: boolean;
};

function BalanceBadge({ balance, locale }: { balance: StudentBalanceInfo; locale: string }) {
    if (balance.isFormation) {
        if (balance.isLevelPaid) {
            return (
                <Badge
                    variant="success"
                    size="sm"
                    withDot
                    className="text-[10px] py-0 px-1.5 h-4.5 font-semibold leading-none shadow-2xs"
                    title={locale === "ar" ? "المستوى خالص بالكامل" : "Niveau payé en totalité"}
                >
                    {locale === "ar" ? "خالص بالكامل" : "Payé"}
                </Badge>
            );
        }
        if (balance.isLevelPartiallyPaid) {
            const rem = balance.levelRemainingBalance ?? 0;
            return (
                <Badge
                    variant="warning"
                    size="sm"
                    withDot
                    className="text-[10px] py-0 px-1.5 h-4.5 font-semibold leading-none shadow-2xs"
                    title={locale === "ar" ? `الرصيد المتبقي: ${rem.toLocaleString("ar-DZ")} دج` : `Solde restant : ${rem.toLocaleString("fr-DZ")} DZD`}
                >
                    {locale === "ar"
                        ? `متبقي ${rem.toLocaleString("ar-DZ")} دج`
                        : `Reste ${rem.toLocaleString("fr-DZ")} DZD`}
                </Badge>
            );
        }
        const price = balance.levelPrice ?? 0;
        return (
            <Badge
                variant="danger"
                size="sm"
                withDot
                className="text-[10px] py-0 px-1.5 h-4.5 font-semibold leading-none shadow-2xs"
                title={locale === "ar" ? `المستوى غير مدفوع: ${price.toLocaleString("ar-DZ")} دج` : `Niveau non payé : ${price.toLocaleString("fr-DZ")} DZD`}
            >
                {price > 0
                    ? (locale === "ar"
                        ? `غير مدفوع (${price.toLocaleString("ar-DZ")} دج)`
                        : `Non payé (${price.toLocaleString("fr-DZ")} DZD)`)
                    : (locale === "ar" ? "غير مدفوع" : "Non payé")}
            </Badge>
        );
    }

    // Regular support class
    if (balance.status === "NON_PAYER") {
        return (
            <Badge
                variant="success"
                size="sm"
                withDot
                className="text-[10px] py-0 px-1.5 h-4.5 font-semibold leading-none shadow-2xs"
                title={locale === "ar" ? "معفى من رسوم الحصص" : "Exonéré des frais de cours"}
            >
                {locale === "ar" ? "معفى" : "Exonéré"}
            </Badge>
        );
    }

    if (balance.status === "SIBLING_WAIVED") {
        return (
            <Badge
                variant="secondary"
                size="sm"
                withDot
                className="text-[10px] py-0 px-1.5 h-4.5 font-semibold leading-none shadow-2xs"
                title={locale === "ar" ? "إعفاء إخوة (أخ دافع)" : "Exonéré fratrie (Fratrie)"}
            >
                {locale === "ar" ? "إعفاء إخوة" : "Remise fratrie"}
            </Badge>
        );
    }

    if (balance.isSchoolFeesOnly || balance.payerStatus === "SCHOOL_FEES_ONLY") {
        const net = balance.netSessions ?? 0;
        if (net >= 2) {
            return (
                <Badge
                    variant="success"
                    size="sm"
                    withDot
                    className="text-[10px] py-0 px-1.5 h-4.5 font-semibold leading-none shadow-2xs"
                    title={locale === "ar" ? `الرصيد المتبقي: ${net} حصص (حصة المدرسة)` : `Solde restant : ${net} séances (Part école)`}
                >
                    {locale === "ar" ? `${net} حصص (حصة المدرسة)` : `${net} séa. (Part école)`}
                </Badge>
            );
        }
        if (net === 1) {
            return (
                <Badge
                    variant="warning"
                    size="sm"
                    withDot
                    className="text-[10px] py-0 px-1.5 h-4.5 font-semibold leading-none shadow-2xs"
                    title={locale === "ar" ? "حصة واحدة متبقية (حصة المدرسة)" : "1 séance restante (Part école)"}
                >
                    {locale === "ar" ? "1 حصة (حصة المدرسة)" : "1 séa. (Part école)"}
                </Badge>
            );
        }
        return (
            <Badge
                variant="danger"
                size="sm"
                withDot
                className="text-[10px] py-0 px-1.5 h-4.5 font-semibold leading-none shadow-2xs"
                title={locale === "ar" ? (net < 0 ? `الرصيد: ${net} حصة (حصة المدرسة)` : "غير مدفوع (حصة المدرسة)") : (net < 0 ? `Solde : ${net} séance(s) (Part école)` : "Non payé (Part école)")}
            >
                {locale === "ar"
                    ? (net < 0 ? `${net} حصة (حصة المدرسة)` : "غير مدفوع (حصة المدرسة)")
                    : (net < 0 ? `${net} séa. (Part école)` : "Non payé (Part école)")}
            </Badge>
        );
    }

    const net = balance.netSessions ?? 0;
    if (net >= 2) {
        return (
            <Badge
                variant="success"
                size="sm"
                withDot
                className="text-[10px] py-0 px-1.5 h-4.5 font-semibold leading-none shadow-2xs"
                title={locale === "ar" ? `الرصيد المتبقي: ${net} حصص${balance.hasPayerSibling ? " (أخ دافع)" : ""}` : `Solde restant : ${net} séances${balance.hasPayerSibling ? " (Fratrie)" : ""}`}
            >
                {locale === "ar" ? `${net} حصص` : `${net} séances`}
            </Badge>
        );
    }

    if (net === 1) {
        return (
            <Badge
                variant="warning"
                size="sm"
                withDot
                className="text-[10px] py-0 px-1.5 h-4.5 font-semibold leading-none shadow-2xs"
                title={locale === "ar" ? "حصة واحدة متبقية (يتطلب التجديد)" : "1 séance restante (renouvellement requis)"}
            >
                {locale === "ar" ? "1 حصة متبقية" : "1 séance restante"}
            </Badge>
        );
    }

    return (
        <Badge
            variant="danger"
            size="sm"
            withDot
            className="text-[10px] py-0 px-1.5 h-4.5 font-semibold leading-none shadow-2xs"
            title={balance.hasPayerSibling ? (locale === "ar" ? "غير مدفوع (تابع للأخ)" : "Non payé (Fratrie)") : locale === "ar" ? `الرصيد المتبقي: ${net} حصة` : `Solde restant : ${net} séance`}
        >
            {balance.hasPayerSibling
                ? (locale === "ar" ? "غير مدفوع (أخ)" : "Non payé (Fratrie)")
                : net < 0
                ? (locale === "ar" ? `${net} حصة (دين)` : `${net} séances (dette)`)
                : (locale === "ar" ? "0 حصة" : "0 séance")}
        </Badge>
    );
}

type AttendanceGridProps = {
    students: (Student & {
        globalNumber?: number;
        phone?: string | null;
        balance?: StudentBalanceInfo;
        isTransferred?: boolean;
        isRevisionVisitorOnly?: boolean;
        revisionPaidTotal?: number;
        hasPriorRevisionInGroup?: boolean;
        priorRevisionCount?: number;
        earliestRevisionAt?: string | null;
        latestRevisionAt?: string | null;
        revisionGapLessonsCount?: number;
        revisionGapLessonIds?: number[];
        status?: string;
        transferredAt?: string | null;
        enrolledAt?: string | null;
        transferredInAt?: string | null;
    })[];
    lessonInstances: LessonInstance[];
    attendanceMap: Map<string, Map<string, AttendanceCellDetail | boolean>>;
    classId?: number;
    className?: string;
    canEnroll?: boolean;
};

const AttendanceGrid = ({
    students,
    lessonInstances,
    attendanceMap,
    classId,
    className,
    canEnroll = false,
}: AttendanceGridProps) => {
    const t = useTranslations("attendance");
    const locale = useLocale();
    const router = useRouter();

    const searchParams = useSearchParams();
    const initialSearch = searchParams?.get("search") || "";
    const initialTab = searchParams?.get("tab") === "revision" ? "revision" : "group";
    const [searchQuery, setSearchQuery] = useState(initialSearch);
    const [activeTab, setActiveTab] = useState<"group" | "revision">(initialTab);

    // Optimistic attendance map
    const [localAttendanceMap, setLocalAttendanceMap] = useState<Map<string, Map<string, AttendanceCellDetail | boolean>>>(attendanceMap);

    useEffect(() => {
        setLocalAttendanceMap(attendanceMap);
    }, [attendanceMap]);

    // Quick attendance popup state
    const [activePopup, setActivePopup] = useState<{
        studentId: string;
        studentName: string;
        lessonId: number;
        lessonKey: string;
        lessonName: string;
        date: string;
        currentStatus?: "PRESENT" | "ABSENT" | "NOT_DEFINED";
        currentJustification?: string;
        position: { top: number; left: number; isAbove: boolean };
    } | null>(null);

    const [justificationInput, setJustificationInput] = useState<string>("");
    const [showJustificationField, setShowJustificationField] = useState<boolean>(false);
    const [isSaving, setIsSaving] = useState<boolean>(false);

    // Close popup on Escape
    useEffect(() => {
        if (!activePopup) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                setActivePopup(null);
                setShowJustificationField(false);
            }
        };
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [activePopup]);

    const handleCircleClick = (
        e: React.MouseEvent<HTMLElement>,
        student: Student,
        instance: LessonInstance,
        currentDetail?: AttendanceCellDetail
    ) => {
        e.stopPropagation();
        if (currentDetail?.isRevisionVisitor) {
            toast.info(
                locale === "ar"
                    ? "حضور زائر المراجعة مرتبط بوصل مالي. لإلغائه أو تعديله، يرجى استخدام صفحة تسجيل الحضور الخاصة بالحصة."
                    : "La présence d'un visiteur révision est liée à un reçu. Pour l'annuler, utilisez la page de prise de présence."
            );
            return;
        }
        const rect = e.currentTarget.getBoundingClientRect();

        const popupWidth = 180;
        let left = rect.left + rect.width / 2 - popupWidth / 2;
        if (left < 10) left = 10;
        if (left + popupWidth > window.innerWidth - 10) {
            left = window.innerWidth - popupWidth - 10;
        }

        const isAbove = rect.top > 120;
        const top = isAbove ? rect.top - 8 : rect.bottom + 8;

        const currentStatus = currentDetail?.status;
        const currentJustification = currentDetail?.justification || "";

        setActivePopup({
            studentId: student.id,
            studentName: student.name,
            lessonId: instance.lessonId,
            lessonKey: instance.key,
            lessonName: instance.lessonName,
            date: instance.date,
            currentStatus,
            currentJustification,
            position: { top, left, isAbove },
        });

        const defaultNote = locale === "ar" ? "غياب مبرر" : "Absence justifiée";
        setJustificationInput(currentJustification || defaultNote);
        setShowJustificationField(currentStatus === "NOT_DEFINED");
    };

    const showSuspensionAlerts = (alerts?: Array<{ studentName: string; className: string; blocked: boolean; debtBreakdown: any }>) => {
        if (!alerts || alerts.length === 0) return;
        const lang = (locale === "ar" ? "ar" : "fr") as "ar" | "fr";
        for (const alert of alerts) {
            if (!alert?.debtBreakdown) continue;
            const msg = formatSuspensionDebtToastMessage(alert.debtBreakdown, {
                locale: lang,
                className: alert.className || className,
                studentName: alert.studentName,
                blocked: alert.blocked,
            });
            if (alert.blocked) {
                toast.warning(msg, { autoClose: 10000, style: { whiteSpace: "pre-line" } });
            } else {
                toast.info(msg, { autoClose: 9000, style: { whiteSpace: "pre-line" } });
            }
        }
    };

    const handleSelectStatus = async (status: "PRESENT" | "ABSENT" | "RESET") => {
        if (!activePopup) return;
        const { studentId, lessonKey, lessonId } = activePopup;
        const prevMap = localAttendanceMap;

        if (status === "RESET") {
            setLocalAttendanceMap((prev) => {
                const newMap = new Map(prev);
                const studentRecs = new Map(newMap.get(studentId) || []);
                studentRecs.delete(lessonKey);
                newMap.set(studentId, studentRecs);
                return newMap;
            });
            setActivePopup(null);
            setShowJustificationField(false);

            try {
                const res = await deleteSingleAttendanceAction({
                    lessonId,
                    studentId,
                });
                if (!res.success) {
                    setLocalAttendanceMap(prevMap);
                    if ((res as any).blockedByDebt && (res as any).suspensionAlerts?.length) {
                        showSuspensionAlerts((res as any).suspensionAlerts);
                    } else {
                        toast.error(res.message);
                    }
                } else {
                    toast.success(res.message);
                    showSuspensionAlerts((res as any).suspensionAlerts);
                    notifyAttendanceChanged({ lessonId, source: "attendance-grid" });
                    router.refresh();
                }
            } catch (err: any) {
                setLocalAttendanceMap(prevMap);
                toast.error(err?.message || "Erreur");
            }
        } else {
            setLocalAttendanceMap((prev) => {
                const newMap = new Map(prev);
                const studentRecs = new Map(newMap.get(studentId) || []);
                studentRecs.set(lessonKey, { status });
                newMap.set(studentId, studentRecs);
                return newMap;
            });
            setActivePopup(null);
            setShowJustificationField(false);

            try {
                const res = await markSingleAttendanceAction({
                    lessonId,
                    studentId,
                    status,
                });
                if (!res.success) {
                    setLocalAttendanceMap(prevMap);
                    if ((res as any).blockedByDebt && (res as any).suspensionAlerts?.length) {
                        showSuspensionAlerts((res as any).suspensionAlerts);
                    } else {
                        toast.error(res.message);
                    }
                } else {
                    toast.success(res.message);
                    showSuspensionAlerts((res as any).suspensionAlerts);
                    notifyAttendanceChanged({ lessonId, source: "attendance-grid" });
                    router.refresh();
                }
            } catch (err: any) {
                setLocalAttendanceMap(prevMap);
                toast.error(err?.message || "Erreur");
            }
        }
    };

    const handleSelectJustified = async () => {
        if (!activePopup) return;

        const defaultNote = locale === "ar" ? "غياب مبرر" : "Absence justifiée";
        const justificationToUse = justificationInput.trim() || defaultNote;
        setJustificationInput(justificationToUse);
        setShowJustificationField(true);

        if (activePopup.currentStatus !== "NOT_DEFINED") {
            const prevMap = localAttendanceMap;
            setLocalAttendanceMap((prev) => {
                const newMap = new Map(prev);
                const studentRecs = new Map(newMap.get(activePopup.studentId) || []);
                studentRecs.set(activePopup.lessonKey, {
                    status: "NOT_DEFINED",
                    justification: justificationToUse,
                });
                newMap.set(activePopup.studentId, studentRecs);
                return newMap;
            });

            setActivePopup((prev) =>
                prev
                    ? {
                          ...prev,
                          currentStatus: "NOT_DEFINED",
                          currentJustification: justificationToUse,
                      }
                    : null
            );

            setIsSaving(true);
            try {
                const res = await markSingleAttendanceAction({
                    lessonId: activePopup.lessonId,
                    studentId: activePopup.studentId,
                    status: "NOT_DEFINED",
                    justification: justificationToUse,
                });
                if (!res.success) {
                    setLocalAttendanceMap(prevMap);
                    toast.error(res.message);
                } else {
                    toast.success(res.message);
                    showSuspensionAlerts((res as any).suspensionAlerts);
                    notifyAttendanceChanged({ lessonId: activePopup.lessonId, source: "attendance-grid" });
                    router.refresh();
                }
            } catch (err: any) {
                setLocalAttendanceMap(prevMap);
                toast.error(err?.message || "Erreur");
            } finally {
                setIsSaving(false);
            }
        }
    };

    const handleSaveCustomJustification = async () => {
        if (!activePopup || !justificationInput.trim()) return;

        const prevMap = localAttendanceMap;
        const newJustification = justificationInput.trim();

        setLocalAttendanceMap((prev) => {
            const newMap = new Map(prev);
            const studentRecs = new Map(newMap.get(activePopup.studentId) || []);
            studentRecs.set(activePopup.lessonKey, {
                status: "NOT_DEFINED",
                justification: newJustification,
            });
            newMap.set(activePopup.studentId, studentRecs);
            return newMap;
        });

        setIsSaving(true);
        try {
            const res = await markSingleAttendanceAction({
                lessonId: activePopup.lessonId,
                studentId: activePopup.studentId,
                status: "NOT_DEFINED",
                justification: newJustification,
            });
            if (!res.success) {
                setLocalAttendanceMap(prevMap);
                toast.error(res.message);
            } else {
                toast.success(res.message);
                showSuspensionAlerts((res as any).suspensionAlerts);
                notifyAttendanceChanged({ lessonId: activePopup.lessonId, source: "attendance-grid" });
                router.refresh();
                setActivePopup(null);
                setShowJustificationField(false);
            }
        } catch (err: any) {
            setLocalAttendanceMap(prevMap);
            toast.error(err?.message || "Erreur");
        } finally {
            setIsSaving(false);
        }
    };

    const [selectedJustification, setSelectedJustification] = useState<{
        studentId: string;
        studentName: string;
        lessonName: string;
        date: string;
        justification: string;
    } | null>(null);

    const [enrollVisitorModal, setEnrollVisitorModal] = useState<{
        studentId: string;
        studentName: string;
        globalNumber?: number;
        revisionPaidTotal?: number;
        earliestRevisionDateStr?: string;
        gapCount: number;
    } | null>(null);
    const [isEnrollingVisitor, setIsEnrollingVisitor] = useState(false);

    const handleOpenEnrollVisitor = (student: AttendanceGridProps["students"][number]) => {
        const recs = localAttendanceMap.get(student.id);
        const revMsList: number[] = [];
        const revKeys = new Set<string>();
        if (recs) {
            for (const inst of lessonInstances) {
                const r = recs.get(inst.key);
                if (r && typeof r !== "boolean" && r.isRevisionVisitor) {
                    revKeys.add(inst.key);
                    const ms = new Date(inst.startsAt || `${inst.date}T12:00:00Z`).getTime();
                    if (!isNaN(ms)) revMsList.push(ms);
                }
            }
        }
        revMsList.sort((a, b) => a - b);
        const earliestMs = revMsList.length > 0 ? revMsList[0] : null;
        const nowThreshold = Date.now() - 2 * 60 * 60 * 1000;
        const gapCount =
            earliestMs !== null
                ? lessonInstances.filter((inst) => {
                      if (inst.isFree || revKeys.has(inst.key)) return false;
                      const ms = new Date(inst.startsAt || `${inst.date}T12:00:00Z`).getTime();
                      return !isNaN(ms) && ms > earliestMs && ms < nowThreshold;
                  }).length
                : 0;

        setEnrollVisitorModal({
            studentId: student.id,
            studentName: student.name,
            globalNumber: student.globalNumber,
            revisionPaidTotal: student.revisionPaidTotal,
            earliestRevisionDateStr: earliestMs !== null ? new Date(earliestMs).toISOString() : undefined,
            gapCount,
        });
    };

    const handleConfirmEnrollVisitor = async () => {
        if (!enrollVisitorModal || !classId) return;
        setIsEnrollingVisitor(true);
        try {
            const res = await enrollStudentInClassAction({
                studentId: enrollVisitorModal.studentId,
                classId,
            });
            if (res.success) {
                toast.success(res.message);
                if (
                    res.debtBreakdown &&
                    res.debtBreakdown.paidContinuedAbsenceLessons?.length > 0
                ) {
                    toast.info(
                        formatSuspensionDebtToastMessage(res.debtBreakdown, {
                            locale: locale === "ar" ? "ar" : "fr",
                            className: res.className || className,
                            studentName: enrollVisitorModal.studentName,
                            blocked: false,
                        }),
                        { autoClose: 9000, style: { whiteSpace: "pre-line" } }
                    );
                }
                setEnrollVisitorModal(null);
                setActiveTab("group");
                router.refresh();
            } else if (res.blockedByDebt && res.debtBreakdown) {
                toast.warning(
                    formatSuspensionDebtToastMessage(res.debtBreakdown, {
                        locale: locale === "ar" ? "ar" : "fr",
                        className: res.className || className,
                        studentName: enrollVisitorModal.studentName,
                        blocked: true,
                    }),
                    { autoClose: 10000, style: { whiteSpace: "pre-line" } }
                );
            } else {
                toast.error(res.message);
            }
        } catch (err: any) {
            toast.error(err?.message || "Erreur lors de l'inscription");
        } finally {
            setIsEnrollingVisitor(false);
        }
    };

    const activeGroupStudents = useMemo(
        () =>
            students.filter(
                (student) =>
                    !student.isTransferred &&
                    !student.isRevisionVisitorOnly &&
                    student.status !== "SUSPENDED"
            ),
        [students]
    );

    const enrolledStudents = useMemo(
        () => students.filter((student) => !student.isRevisionVisitorOnly),
        [students]
    );

    const revisionVisitorStudents = useMemo(
        () =>
            students.filter((student) => {
                if (student.isRevisionVisitorOnly) return true;
                const recs = localAttendanceMap.get(student.id);
                if (!recs) return false;
                for (const rec of recs.values()) {
                    if (typeof rec !== "boolean" && rec.isRevisionVisitor) return true;
                }
                return false;
            }),
        [students, localAttendanceMap]
    );

    const matchesStudentSearch = (
        student: AttendanceGridProps["students"][number],
        q: string
    ): boolean => {
        const nameMatch = student.name?.toLowerCase().includes(q);
        const numMatch =
            student.globalNumber !== undefined && student.globalNumber !== null
                ? String(student.globalNumber).includes(q)
                : false;
        const phoneMatch = student.phone ? student.phone.includes(q) : false;
        const idMatch = student.id ? student.id.toLowerCase().includes(q) : false;
        return Boolean(nameMatch || numMatch || phoneMatch || idMatch);
    };

    const filteredStudents = useMemo(() => {
        const q = searchQuery.toLowerCase().trim();
        const hasSearch = Boolean(q);
        if (activeTab === "revision") {
            return hasSearch
                ? revisionVisitorStudents.filter((s) => matchesStudentSearch(s, q))
                : revisionVisitorStudents;
        }
        if (!hasSearch) {
            return activeGroupStudents;
        }
        return enrolledStudents.filter((s) => matchesStudentSearch(s, q));
    }, [activeTab, searchQuery, activeGroupStudents, enrolledStudents, revisionVisitorStudents]);

    const matchingOtherTabCount = useMemo(() => {
        const q = searchQuery.toLowerCase().trim();
        if (!q) return 0;
        const otherPool = activeTab === "group" ? revisionVisitorStudents : enrolledStudents;
        return otherPool.filter((s) => matchesStudentSearch(s, q)).length;
    }, [activeTab, searchQuery, enrolledStudents, revisionVisitorStudents]);

    const formatDayName = (dateString: string) => {
        const date = new Date(`${dateString}T12:00:00Z`);
        return date.toLocaleDateString(locale === "ar" ? "ar-DZ" : "fr-DZ", {
            weekday: "long",
            timeZone: "Africa/Algiers",
        });
    };

    const formatDateHeader = (dateString: string) => {
        const date = new Date(`${dateString}T12:00:00Z`);
        return date.toLocaleDateString(locale === "ar" ? "ar-DZ" : "fr-DZ", {
            month: "short",
            day: "numeric",
            timeZone: "Africa/Algiers",
        });
    };

    const formatCatchUpDate = (dateVal: string | Date) => {
        const d = new Date(dateVal);
        return d.toLocaleDateString(locale === "ar" ? "ar-DZ" : "fr-DZ", {
            year: "numeric",
            month: "short",
            day: "numeric",
            timeZone: "Africa/Algiers",
        });
    };

    const presentStatsByLessonKey = useMemo(() => {
        const stats = new Map<
            string,
            {
                total: number;
                groupTotal: number;
                active: number;
                revisionVisitors: number;
                otherEnrolled: number;
                hasRevisionRecord: boolean;
            }
        >();

        for (const instance of lessonInstances) {
            stats.set(instance.key, {
                total: 0,
                groupTotal: 0,
                active: 0,
                revisionVisitors: 0,
                otherEnrolled: 0,
                hasRevisionRecord: false,
            });
        }

        const seenStudentIds = new Set<string>();
        for (const student of students) {
            if (seenStudentIds.has(student.id)) continue;
            seenStudentIds.add(student.id);

            const studentRecords = localAttendanceMap.get(student.id);
            if (!studentRecords) continue;

            const isActiveGroupStudent =
                !student.isTransferred &&
                !student.isRevisionVisitorOnly &&
                student.status !== "SUSPENDED";

            for (const instance of lessonInstances) {
                const rawRecord = studentRecords.get(instance.key);
                if (!rawRecord) continue;

                const entry = stats.get(instance.key);
                if (!entry) continue;

                const isRevisionRec = typeof rawRecord !== "boolean" && Boolean(rawRecord.isRevisionVisitor);
                if (isRevisionRec) {
                    entry.hasRevisionRecord = true;
                }

                const isPresent =
                    typeof rawRecord === "boolean"
                        ? rawRecord
                        : !rawRecord.isTeacherAbsent && rawRecord.status === "PRESENT";

                if (!isPresent) continue;

                entry.total += 1;
                if (isRevisionRec) {
                    entry.revisionVisitors += 1;
                } else if (isActiveGroupStudent) {
                    entry.active += 1;
                    entry.groupTotal += 1;
                } else {
                    entry.otherEnrolled += 1;
                    entry.groupTotal += 1;
                }
            }
        }

        return stats;
    }, [lessonInstances, students, localAttendanceMap]);

    const displayedLessonInstances = useMemo(() => {
        const reversed = [...lessonInstances].reverse();
        if (activeTab !== "revision") {
            return reversed.filter((inst) => !inst.isPrepaidOnlyFutureColumn);
        }
        return reversed.filter((inst) => {
            const st = presentStatsByLessonKey.get(inst.key);
            return Boolean(st && (st.hasRevisionRecord || st.revisionVisitors > 0));
        });
    }, [lessonInstances, activeTab, presentStatsByLessonKey]);

    const formatGroupPresentBadgeTitle = (stats: {
        groupTotal: number;
        active: number;
        otherEnrolled: number;
    }) => {
        const base =
            locale === "ar"
                ? `${stats.groupTotal} تلميذ حاضر من الفوج`
                : `${stats.groupTotal} élève(s) du groupe présent(s)`;

        if (stats.otherEnrolled === 0) {
            return base;
        }

        const parts: string[] = [];
        if (stats.active > 0) {
            parts.push(locale === "ar" ? `${stats.active} نشط` : `${stats.active} actif(s)`);
        }
        if (stats.otherEnrolled > 0) {
            parts.push(
                locale === "ar"
                    ? `${stats.otherEnrolled} محول/معلق`
                    : `${stats.otherEnrolled} transféré(s)/suspendu(s)`
            );
        }

        return `${base} (${parts.join(" + ")})`;
    };

    const formatRevisionPresentBadgeTitle = (count: number) =>
        locale === "ar"
            ? `${count} زائر مراجعة حاضر`
            : `${count} visiteur(s) révision présent(s)`;

    return (
        <div className="w-full bg-surface rounded-xl border border-border shadow-xs font-sans">
            {/* Top Toolbar: Filter Tabs, Search Bar, Counter, and Legend */}
            <div className="p-3 sm:p-4 bg-surface-muted/90 border-b border-border">
                {/* Filter Tabs, Search Bar & Counter */}
                <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-wrap">
                        <FilterTabs
                            tabs={[
                                {
                                    id: "group",
                                    label: t("tabGroupStudents"),
                                    icon: <Users className="w-3.5 h-3.5" />,
                                    count: activeGroupStudents.length,
                                },
                                {
                                    id: "revision",
                                    label: t("tabRevisionVisitors"),
                                    icon: <UserCheck className="w-3.5 h-3.5" />,
                                    count: revisionVisitorStudents.length,
                                },
                            ]}
                            activeTab={activeTab}
                            onTabChange={(tabId) => setActiveTab(tabId as "group" | "revision")}
                            size="sm"
                        />

                        <div className="relative w-full sm:w-72 md:w-80 max-w-md">
                            <Search className="w-4 h-4 absolute start-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                placeholder={t.has("searchStudentPlaceholder") ? t("searchStudentPlaceholder") : (locale === "ar" ? "البحث باسم التلميذ أو رقمه..." : "Rechercher par nom ou identifiant...")}
                                className="w-full ps-9 pe-8 py-1.5 text-xs sm:text-sm bg-surface border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary text-gray-900 placeholder:text-muted transition-all shadow-2xs"
                            />
                            {searchQuery && (
                                <button
                                    type="button"
                                    onClick={() => setSearchQuery("")}
                                    className="absolute end-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-gray-700 p-0.5 rounded-md hover:bg-surface-subtle transition-colors cursor-pointer"
                                    title={locale === "ar" ? "مسح" : "Effacer"}
                                >
                                    <X className="w-3.5 h-3.5" />
                                </button>
                            )}
                        </div>
                    </div>

                    <div className="flex items-center gap-2 text-xs font-medium text-muted shrink-0 flex-wrap">
                        {searchQuery.trim() && matchingOtherTabCount > 0 && (
                            <button
                                type="button"
                                onClick={() => setActiveTab(activeTab === "group" ? "revision" : "group")}
                                className="px-2.5 py-1 rounded-md border border-teal-300 bg-teal-50 text-teal-900 hover:bg-teal-100 font-semibold transition-colors cursor-pointer shadow-2xs"
                            >
                                {activeTab === "group"
                                    ? locale === "ar"
                                        ? `عرض ${matchingOtherTabCount} في زوار المراجعة ←`
                                        : `Voir ${matchingOtherTabCount} dans Visiteurs révision →`
                                    : locale === "ar"
                                    ? `عرض ${matchingOtherTabCount} في تلاميذ الفوج ←`
                                    : `Voir ${matchingOtherTabCount} dans Élèves du groupe →`}
                            </button>
                        )}
                        <span className="px-2.5 py-1 bg-surface rounded-md border border-border text-gray-700 font-semibold shadow-2xs">
                            {activeTab === "revision"
                                ? searchQuery.trim()
                                    ? t("revisionVisitorsFoundCount", { count: filteredStudents.length })
                                    : t("totalRevisionVisitors", { count: revisionVisitorStudents.length })
                                : searchQuery.trim()
                                ? t("studentsFoundCount", { count: filteredStudents.length })
                                : t("totalGroupStudents", { count: activeGroupStudents.length })}
                        </span>
                    </div>
                </div>

                {/* Legend */}
                <div className="flex items-center gap-3.5 flex-wrap text-form-helper text-gray-700 font-medium pt-3 mt-3 border-t border-border/60 text-xs">
                    <div className="flex items-center gap-1.5">
                        <span className="w-3 h-3 rounded-full bg-success inline-block shadow-2xs"></span>
                        <span>{t("legendPresent")}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                        <span className="w-3 h-3 rounded-full bg-danger inline-block shadow-2xs"></span>
                        <span>{t("legendAbsent")}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                        <span className="w-3 h-3 rounded-full bg-amber-500 inline-block shadow-2xs"></span>
                        <span>{t("legendJustified")}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                        <span className="w-3 h-3 rounded-full bg-slate-200 border border-slate-400 inline-block shadow-2xs"></span>
                        <span>{locale === "ar" ? "غياب قبل البدء" : "Pré-début"}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                        <span className="w-3 h-3 rounded-full bg-slate-100 border border-dashed border-slate-400 inline-block shadow-2xs"></span>
                        <span>{locale === "ar" ? "قبل التحويل" : "Avant transfert"}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                        <span className="w-3 h-3 rounded-full bg-blue-600 inline-block shadow-2xs"></span>
                        <span>{t("legendCaughtUp")}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                        <span className="w-3 h-3 rounded-full bg-indigo-600 ring-1 ring-indigo-300 inline-block shadow-2xs"></span>
                        <span>{locale === "ar" ? "استدراك زائر" : "Rattrapage visiteur"}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                        <span className="w-3 h-3 rounded-full bg-teal-500 ring-2 ring-teal-200 inline-block shadow-2xs"></span>
                        <span>{locale === "ar" ? "زائر مراجعة" : "Visiteur révision"}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                        <span className="w-3.5 h-3.5 rounded-full bg-teal-50 border border-dashed border-teal-500 text-teal-700 inline-flex items-center justify-center text-[9px] font-mono font-bold leading-none shadow-2xs">—</span>
                        <span>{t("legendRevisionGap")}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                        <span className="w-3 h-3 rounded-full bg-rose-500 inline-block shadow-2xs"></span>
                        <span>{locale === "ar" ? "أستاذ غائب" : "Prof absent"}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                        <span className="w-3 h-3 rounded-sm bg-amber-500 inline-block shadow-2xs"></span>
                        <span>{locale === "ar" ? "حصة مجانية" : "Séance gratuite"}</span>
                    </div>
                </div>
            </div>

            {/* Sticky Table Scroll Container */}
            <div className="w-full overflow-auto max-h-[calc(100vh-220px)] min-h-[350px] relative">
                <table className="min-w-full border-separate border-spacing-0">
                    {/* Table Header: Sticky Lessons Line */}
                    <thead className="sticky top-0 z-20 bg-surface-muted">
                        <tr>
                            {/* Student Column Header: Sticky top and start */}
                            <th className="p-2.5 sm:p-3 text-table-header font-semibold text-start text-muted border-b-2 border-e border-border w-44 sm:w-64 min-w-[150px] sm:min-w-[220px] sticky top-0 start-0 ltr:left-0 rtl:right-0 bg-surface-muted z-30 shadow-[2px_2px_4px_-2px_rgba(0,0,0,0.06)] rtl:shadow-[-2px_2px_4px_-2px_rgba(0,0,0,0.06)]">
                                <div className="flex items-center gap-2">
                                    <span className="text-[11px] font-mono text-muted w-5 text-center">#</span>
                                    <span>{t("studentCol")}</span>
                                </div>
                            </th>

                            {/* Lesson Instances Headers: Sticky top */}
                            {displayedLessonInstances.map((instance) => {
                                const isFree = Boolean(instance.isFree);
                                const isExtra = Boolean(instance.isExtra);
                                const isCatchUp = Boolean(instance.isCatchUp);
                                const presentStats = presentStatsByLessonKey.get(instance.key) || {
                                    total: 0,
                                    groupTotal: 0,
                                    active: 0,
                                    revisionVisitors: 0,
                                    otherEnrolled: 0,
                                    hasRevisionRecord: false,
                                };
                                const isRevisionTab = activeTab === "revision";
                                const displayedPresentCount = isRevisionTab
                                    ? presentStats.revisionVisitors
                                    : presentStats.groupTotal;
                                const presentBadgeTitle = isRevisionTab
                                    ? formatRevisionPresentBadgeTitle(presentStats.revisionVisitors)
                                    : formatGroupPresentBadgeTitle(presentStats);

                                return (
                                    <th
                                        key={instance.key}
                                        className={`p-2.5 sm:p-3 text-table-header font-semibold text-center min-w-[85px] sm:min-w-[120px] sticky top-0 z-20 shadow-[0_2px_4px_-2px_rgba(0,0,0,0.06)] border-b-2 ${
                                            isFree
                                                ? "bg-amber-100/90 text-amber-950 border-amber-400"
                                                : "bg-surface-muted text-muted border-border"
                                        }`}
                                    >
                                        <Link
                                            href={`/list/attendance/take/${instance.lessonId}?date=${encodeURIComponent(instance.date)}`}
                                            className="flex flex-col items-center group/col hover:text-primary transition-colors gap-1"
                                            title={
                                                locale === "ar"
                                                    ? `تعديل حضور حصة ${formatDateHeader(instance.date)}`
                                                    : `Modifier la présence du ${formatDateHeader(instance.date)}`
                                            }
                                        >
                                            {/* Present Students Badge above the lesson */}
                                            <Badge
                                                variant={displayedPresentCount > 0 ? "success" : "neutral"}
                                                size="sm"
                                                withDot
                                                className={`text-[10px] px-1.5 py-0.5 font-bold leading-none gap-1 shadow-sm ${
                                                    isRevisionTab && displayedPresentCount > 0
                                                        ? "bg-teal-100 text-teal-900 border-teal-300"
                                                        : ""
                                                }`}
                                                title={presentBadgeTitle}
                                                aria-label={presentBadgeTitle}
                                            >
                                                <span className="tabular-nums">{displayedPresentCount}</span>
                                                <span>
                                                    {isRevisionTab
                                                        ? locale === "ar"
                                                            ? "زائر"
                                                            : "vis."
                                                        : locale === "ar"
                                                        ? "حاضر"
                                                        : "prés."}
                                                </span>
                                            </Badge>

                                            <span className={`font-bold group-hover/col:text-primary group-hover/col:underline ${isFree ? "text-amber-950" : "text-gray-800"}`}>
                                                {instance.lessonName}
                                            </span>
                                            <span className={`text-[11px] font-semibold capitalize group-hover/col:text-primary/90 ${isFree ? "text-amber-900" : "text-gray-700"}`}>
                                                {formatDayName(instance.date)}
                                            </span>
                                            <span className={`font-normal text-form-helper group-hover/col:text-primary/80 ${isFree ? "text-amber-900/80" : "text-muted"}`}>
                                                {formatDateHeader(instance.date)}
                                            </span>

                                            {/* Lesson Type Badge under date */}
                                            {isFree ? (
                                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-500 text-white shadow-2xs">
                                                    {locale === "ar" ? "مجانية" : "Gratuit"}
                                                </span>
                                            ) : isExtra ? (
                                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-purple-600 text-white shadow-2xs">
                                                    {locale === "ar" ? "إضافية" : "Extra"}
                                                </span>
                                            ) : isCatchUp ? (
                                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-600 text-white shadow-2xs">
                                                    {locale === "ar" ? "استدراكية" : "Rattrapage"}
                                                </span>
                                            ) : (
                                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-200 text-slate-700 shadow-2xs">
                                                    {locale === "ar" ? "عادية" : "Normale"}
                                                </span>
                                            )}
                                        </Link>
                                    </th>
                                );
                            })}
                        </tr>
                    </thead>

                    {/* Table Body */}
                    <tbody>
                        {filteredStudents.length === 0 ? (
                            <tr>
                                <td
                                    colSpan={Math.max(1, displayedLessonInstances.length + 1)}
                                    className="p-10 text-center text-muted text-sm border-b border-border bg-surface"
                                >
                                    <div className="flex flex-col items-center justify-center gap-2">
                                        <Search className="w-8 h-8 text-muted/40" />
                                        <p className="font-medium text-gray-700">
                                            {searchQuery.trim()
                                                ? (locale === "ar"
                                                    ? "لم يتم العثور على أي تلميذ يطابق هذا البحث"
                                                    : "Aucun élève ne correspond à votre recherche")
                                                : activeTab === "revision"
                                                ? t("noRevisionVisitors")
                                                : t("noStudents")}
                                        </p>
                                        {searchQuery.trim() && (
                                            <div className="flex items-center gap-3 flex-wrap justify-center">
                                                <button
                                                    type="button"
                                                    onClick={() => setSearchQuery("")}
                                                    className="text-xs text-primary hover:underline font-semibold cursor-pointer"
                                                >
                                                    {locale === "ar" ? "مسح البحث" : "Effacer la recherche"}
                                                </button>
                                                {matchingOtherTabCount > 0 && (
                                                    <button
                                                        type="button"
                                                        onClick={() => setActiveTab(activeTab === "group" ? "revision" : "group")}
                                                        className="text-xs text-teal-700 hover:underline font-semibold cursor-pointer"
                                                    >
                                                        {activeTab === "group"
                                                            ? locale === "ar"
                                                                ? `عرض ${matchingOtherTabCount} في زوار المراجعة`
                                                                : `Voir ${matchingOtherTabCount} dans Visiteurs révision`
                                                            : locale === "ar"
                                                            ? `عرض ${matchingOtherTabCount} في تلاميذ الفوج`
                                                            : `Voir ${matchingOtherTabCount} dans Élèves du groupe`}
                                                    </button>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                </td>
                            </tr>
                        ) : (
                            filteredStudents.map((student, studentIndex) => {
                                const isTransferred = Boolean(student.isTransferred);
                                const isSuspended = student.status === "SUSPENDED";
                                const isRevisionRow = activeTab === "revision" || Boolean(student.isRevisionVisitorOnly);
                                const rowBg = isSuspended
                                    ? "bg-rose-50/80 dark:bg-rose-950/20"
                                    : isTransferred
                                    ? "bg-pink-50/80 dark:bg-pink-950/20"
                                    : isRevisionRow
                                    ? studentIndex % 2 === 0
                                        ? "bg-surface"
                                        : "bg-teal-50/35"
                                    : studentIndex % 2 === 0
                                    ? "bg-surface"
                                    : "bg-surface-muted";
                                const rowHover = isSuspended
                                    ? "hover:bg-rose-100/70 dark:hover:bg-rose-950/40"
                                    : isTransferred
                                    ? "hover:bg-pink-100/70 dark:hover:bg-pink-950/40"
                                    : isRevisionRow
                                    ? "hover:bg-teal-50/70"
                                    : "hover:bg-surface-subtle";
                                return (
                                    <tr
                                        key={`${student.id}-${studentIndex}`}
                                        className={`group ${rowBg} ${rowHover} transition-colors`}
                                    >
                                        {/* Sticky Student Column Cell */}
                                        <td className={`p-2 sm:p-3 text-table-body font-medium text-gray-900 border-b border-e border-border sticky start-0 ltr:left-0 rtl:right-0 z-10 w-44 sm:w-64 min-w-[150px] sm:min-w-[220px] ${rowBg} group-hover:${rowHover} transition-colors shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)] rtl:shadow-[-2px_0_4px_-2px_rgba(0,0,0,0.06)]`}>
                                            <Link
                                                href={`/list/students/${student.id}`}
                                                className="flex items-center gap-2 sm:gap-2.5 min-w-0"
                                            >
                                                <span className="text-[11px] font-mono font-semibold text-muted w-5 shrink-0 text-center">
                                                    {studentIndex + 1}
                                                </span>
                                                <Image
                                                    src="/noAvatar.png"
                                                    alt={student.name}
                                                    width={28}
                                                    height={28}
                                                    className="rounded-full object-cover shrink-0 border border-border group-hover:border-primary transition-colors"
                                                />
                                                <div className="flex flex-col min-w-0 items-start gap-0.5">
                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                        <span className="truncate max-w-[110px] sm:max-w-[160px] group-hover:underline group-hover:text-primary transition-colors">
                                                            {student.name}
                                                        </span>
                                                        {!isRevisionRow && student.status === "SUSPENDED" && (
                                                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-300 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800 shadow-2xs">
                                                                {locale === "ar" ? "معلّق" : "Suspendu"}
                                                            </span>
                                                        )}
                                                        {!isRevisionRow && isTransferred && (
                                                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-pink-100 text-pink-700 border border-pink-300 dark:bg-pink-950/60 dark:text-pink-300 dark:border-pink-800 shadow-2xs">
                                                                {locale === "ar" ? "محول" : "Transféré"}
                                                            </span>
                                                        )}
                                                        {isRevisionRow && (
                                                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-teal-100 text-teal-900 border border-teal-300 dark:bg-teal-950/60 dark:text-teal-300 dark:border-teal-800 shadow-2xs">
                                                                {locale === "ar" ? "زائر مراجعة" : "Visiteur révision"}
                                                            </span>
                                                        )}
                                                        {isRevisionRow && !student.isRevisionVisitorOnly && (
                                                            <span
                                                                className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-900 border border-emerald-300 shadow-2xs"
                                                                title={
                                                                    student.enrolledAt
                                                                        ? locale === "ar"
                                                                            ? `سُجّل رسمياً في الفوج بتاريخ ${formatCatchUpDate(student.enrolledAt)} (الفاصل قبل التسجيل غير محتسب)`
                                                                            : `Inscrit officiellement le ${formatCatchUpDate(student.enrolledAt)} (écart non facturé)`
                                                                        : undefined
                                                                }
                                                            >
                                                                {locale === "ar" ? "سُجّل في الفوج ✓" : "Inscrit ✓"}
                                                            </span>
                                                        )}
                                                        {!isRevisionRow && student.hasPriorRevisionInGroup && (
                                                            <span
                                                                className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-teal-50 text-teal-900 border border-teal-300 shadow-2xs"
                                                                title={
                                                                    locale === "ar"
                                                                        ? `حضر ${student.priorRevisionCount || 1} حصة مراجعة سابقة${student.enrolledAt ? ` قبل تسجيله الرسمي يوم ${formatCatchUpDate(student.enrolledAt)}` : ""}${student.revisionGapLessonsCount ? ` — ${student.revisionGapLessonsCount} حصة فاصلة غير محتسبة` : ""}`
                                                                        : `A suivi ${student.priorRevisionCount || 1} révision(s)${student.enrolledAt ? ` avant son inscription le ${formatCatchUpDate(student.enrolledAt)}` : ""}${student.revisionGapLessonsCount ? ` — ${student.revisionGapLessonsCount} séance(s) d'écart non facturée(s)` : ""}`
                                                                }
                                                            >
                                                                {locale === "ar" ? "مراجعة سابقة" : "Ex-révision"}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                        {student.globalNumber ? (
                                                            <span className="text-[10px] text-muted font-mono leading-none">
                                                                #{student.globalNumber}
                                                            </span>
                                                        ) : null}
                                                        {isRevisionRow && (student.revisionPaidTotal || 0) > 0 && (
                                                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold font-mono bg-emerald-100 text-emerald-900 border border-emerald-300 shadow-2xs leading-none">
                                                                {formatDZD(student.revisionPaidTotal!, locale)}
                                                            </span>
                                                        )}
                                                        {isRevisionRow && student.isRevisionVisitorOnly && canEnroll && classId && (
                                                            <button
                                                                type="button"
                                                                onClick={(e) => {
                                                                    e.preventDefault();
                                                                    e.stopPropagation();
                                                                    handleOpenEnrollVisitor(student);
                                                                }}
                                                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-blue-600 hover:bg-blue-700 text-white shadow-2xs transition-colors cursor-pointer leading-tight"
                                                                title={
                                                                    locale === "ar"
                                                                        ? "تسجيل هذا الزائر رسمياً في الفوج (دون احتساب الحصص الفاصلة)"
                                                                        : "Inscrire officiellement ce visiteur dans le groupe (sans facturer l'écart)"
                                                                }
                                                            >
                                                                <UserPlus className="w-2.5 h-2.5" />
                                                                <span>{locale === "ar" ? "تسجيل في الفوج" : "Inscrire"}</span>
                                                            </button>
                                                        )}
                                                        {!isRevisionRow && student.balance && (
                                                            <BalanceBadge balance={student.balance} locale={locale} />
                                                        )}
                                                        {!isRevisionRow && (student.balance?.isSchoolFeesOnly || (student as any).payerStatus === "SCHOOL_FEES_ONLY") && (
                                                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-sky-100 text-sky-900 border border-sky-300 shadow-2xs leading-none">
                                                                {locale === "ar" ? "حصة المدرسة" : "Part école"}
                                                            </span>
                                                        )}
                                                        {!isRevisionRow && (student.balance?.isDiscounted || (student as any).payerStatus === "DISCOUNTED") && (
                                                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-violet-100 text-violet-900 border border-violet-300 shadow-2xs leading-none">
                                                                {locale === "ar"
                                                                    ? `مخفّض${student.balance?.discountLabel ? ` (${student.balance.discountLabel})` : ""}`
                                                                    : `Remise${student.balance?.discountLabel ? ` (${student.balance.discountLabel})` : ""}`}
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                            </Link>
                                        </td>

                                        {/* Lesson Attendance Cells */}
                                        {displayedLessonInstances.map((instance) => {
                                            const isFree = Boolean(instance.isFree);
                                            const cellBg = isFree ? "bg-amber-50/70" : isTransferred ? "bg-pink-50/30" : "";
                                            const studentRecords = localAttendanceMap.get(student.id);
                                            const rawRecord = studentRecords
                                                ? studentRecords.get(instance.key)
                                                : undefined;

                                            const isActiveCell =
                                                activePopup?.studentId === student.id &&
                                                activePopup?.lessonKey === instance.key;

                                            // Lessons strictly after the transfer date for a transferred student without records
                                            const isAfterTransfer = Boolean(
                                                isTransferred &&
                                                student.transferredAt &&
                                                new Date(instance.startsAt || `${instance.date}T23:59:59.999Z`).getTime() > new Date(student.transferredAt).getTime() &&
                                                !rawRecord
                                            );

                                            // Lessons before transfer-in date for transferred-in student without records
                                            const isBeforeTransferIn = Boolean(
                                                student.transferredInAt &&
                                                new Date(instance.startsAt || `${instance.date}T00:00:00.000Z`).getTime() < new Date(student.transferredInAt).getTime() - 2 * 60 * 60 * 1000 &&
                                                !rawRecord
                                            );

                                            if (isAfterTransfer) {
                                                return (
                                                    <td
                                                        key={`${student.id}-${instance.key}-${studentIndex}`}
                                                        className={`p-3 text-center border-b border-border ${cellBg}`}
                                                    >
                                                        <button
                                                            type="button"
                                                            onClick={(e) => handleCircleClick(e, student, instance)}
                                                            className={`w-5 h-5 mx-auto flex items-center justify-center text-muted/50 hover:text-primary font-mono text-xs rounded hover:bg-surface-subtle transition-all cursor-pointer ${
                                                                isActiveCell ? "ring-2 ring-primary ring-offset-2 scale-125" : ""
                                                            }`}
                                                            title={locale === "ar" ? "محوّل بعد الحصة" : "Transféré après cette séance"}
                                                        >
                                                            —
                                                        </button>
                                                    </td>
                                                );
                                            }

                                            if (isBeforeTransferIn) {
                                                return (
                                                    <td
                                                        key={`${student.id}-${instance.key}-${studentIndex}`}
                                                        className={`p-3 text-center border-b border-border ${cellBg}`}
                                                    >
                                                        <button
                                                            type="button"
                                                            onClick={(e) => handleCircleClick(e, student, instance)}
                                                            className={`w-5 h-5 mx-auto rounded-full bg-slate-100 border border-dashed border-slate-400 hover:scale-125 hover:border-primary focus:outline-none transition-all cursor-pointer block shadow-2xs ${
                                                                isActiveCell ? "ring-2 ring-primary ring-offset-2 scale-125" : ""
                                                            }`}
                                                            title={locale === "ar" ? "قبل التحويل" : "Avant transfert"}
                                                        />
                                                    </td>
                                                );
                                            }

                                            // Post-revision pre-enrollment gap (unbilled lessons between revision attendance and official enrollment)
                                            const instanceStartMs = new Date(
                                                instance.startsAt || `${instance.date}T12:00:00Z`
                                            ).getTime();
                                            const studentEarliestRevMs = student.earliestRevisionAt
                                                ? new Date(student.earliestRevisionAt).getTime()
                                                : null;
                                            const studentEnrolledThresholdMs = student.enrolledAt
                                                ? new Date(student.enrolledAt).getTime() - 2 * 60 * 60 * 1000
                                                : null;

                                            const isUnrecordedRevisionGap = Boolean(
                                                !isRevisionRow &&
                                                !isFree &&
                                                !rawRecord &&
                                                (student.revisionGapLessonIds?.includes(instance.lessonId) ||
                                                    (studentEarliestRevMs !== null &&
                                                        studentEnrolledThresholdMs !== null &&
                                                        instanceStartMs > studentEarliestRevMs &&
                                                        instanceStartMs < studentEnrolledThresholdMs))
                                            );

                                            const isUnrecordedBeforePriorRevision = Boolean(
                                                !isRevisionRow &&
                                                !isFree &&
                                                !rawRecord &&
                                                studentEarliestRevMs !== null &&
                                                studentEnrolledThresholdMs !== null &&
                                                studentEarliestRevMs < studentEnrolledThresholdMs &&
                                                instanceStartMs < studentEarliestRevMs
                                            );

                                            if (isUnrecordedRevisionGap) {
                                                const gapTitle =
                                                    locale === "ar"
                                                        ? `فترة ما بين حصة المراجعة والتسجيل الرسمي${student.enrolledAt ? ` (${formatCatchUpDate(student.enrolledAt)})` : ""} — غير محتسبة في الرصيد`
                                                        : `Période entre la séance de révision et l'inscription officielle${student.enrolledAt ? ` (${formatCatchUpDate(student.enrolledAt)})` : ""} — non décomptée du solde`;
                                                return (
                                                    <td
                                                        key={`${student.id}-${instance.key}-${studentIndex}`}
                                                        className={`p-3 text-center border-b border-border ${cellBg}`}
                                                    >
                                                        <div className="relative group/revgap inline-flex items-center justify-center">
                                                            <button
                                                                type="button"
                                                                onClick={(e) => handleCircleClick(e, student, instance)}
                                                                className={`w-5 h-5 mx-auto rounded-full bg-teal-50/90 hover:bg-teal-100 border border-dashed border-teal-500 text-teal-800 font-mono text-[10px] font-bold flex items-center justify-center transition-all hover:scale-125 cursor-pointer shadow-2xs focus:outline-none ${
                                                                    isActiveCell ? "ring-2 ring-primary ring-offset-2 scale-125" : ""
                                                                }`}
                                                                title={gapTitle}
                                                            >
                                                                —
                                                            </button>
                                                            <div className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover/revgap:flex flex-col items-center z-40 min-w-[200px] max-w-xs transition-all">
                                                                <div className="bg-gray-900 text-white text-xs rounded-lg py-2 px-3 shadow-xl text-center font-normal">
                                                                    <div className="font-bold text-teal-300 mb-0.5">
                                                                        {locale === "ar"
                                                                            ? "فاصل قبل التسجيل (غير محتسب)"
                                                                            : "Écart avant inscription (0 déduit)"}
                                                                    </div>
                                                                    <div className="text-[11px] text-gray-200 leading-snug">
                                                                        {gapTitle}
                                                                    </div>
                                                                </div>
                                                                <div className="w-2 h-2 bg-gray-900 rotate-45 -mt-1" />
                                                            </div>
                                                        </div>
                                                    </td>
                                                );
                                            }

                                            if (isUnrecordedBeforePriorRevision) {
                                                return (
                                                    <td
                                                        key={`${student.id}-${instance.key}-${studentIndex}`}
                                                        className={`p-3 text-center border-b border-border ${cellBg}`}
                                                    >
                                                        <button
                                                            type="button"
                                                            onClick={(e) => handleCircleClick(e, student, instance)}
                                                            className={`w-5 h-5 mx-auto rounded-full bg-slate-50 border border-dashed border-slate-300 text-slate-400 font-mono text-[10px] flex items-center justify-center hover:scale-125 hover:border-primary focus:outline-none transition-all cursor-pointer shadow-2xs ${
                                                                isActiveCell ? "ring-2 ring-primary ring-offset-2 scale-125" : ""
                                                            }`}
                                                            title={
                                                                locale === "ar"
                                                                    ? "قبل انضمام التلميذ للفوج (غير محتسبة)"
                                                                    : "Avant l'inscription de l'élève dans ce groupe (non facturée)"
                                                            }
                                                        >
                                                            —
                                                        </button>
                                                    </td>
                                                );
                                            }

                                            if (
                                                (student.isRevisionVisitorOnly && !rawRecord) ||
                                                (activeTab === "revision" &&
                                                    (!rawRecord || typeof rawRecord === "boolean" || !rawRecord.isRevisionVisitor))
                                            ) {
                                                return (
                                                    <td
                                                        key={`${student.id}-${instance.key}-${studentIndex}`}
                                                        className={`p-3 text-center border-b border-border ${cellBg}`}
                                                    >
                                                        <span className="w-5 h-5 mx-auto flex items-center justify-center text-muted/40 font-mono text-xs select-none">
                                                            —
                                                        </span>
                                                    </td>
                                                );
                                            }

                                            if (!rawRecord) {
                                                // No attendance record recorded for this lesson
                                                return (
                                                    <td
                                                        key={`${student.id}-${instance.key}-${studentIndex}`}
                                                        className={`p-3 text-center border-b border-border ${cellBg}`}
                                                    >
                                                        <button
                                                            type="button"
                                                            onClick={(e) => handleCircleClick(e, student, instance)}
                                                            className={`w-5 h-5 mx-auto rounded-full bg-surface-subtle border ${
                                                                isFree ? "border-amber-300" : "border-border"
                                                            } hover:scale-125 hover:border-primary focus:outline-none transition-all cursor-pointer block shadow-2xs ${
                                                                isActiveCell ? "ring-2 ring-primary ring-offset-2 scale-125" : ""
                                                            }`}
                                                            title={locale === "ar" ? "تسجيل الحضور" : "Enregistrer la présence"}
                                                        />
                                                    </td>
                                                );
                                            }

                                            const record: AttendanceCellDetail =
                                                typeof rawRecord === "boolean"
                                                    ? { status: rawRecord ? "PRESENT" : "ABSENT" }
                                                    : rawRecord;

                                            if (record.isTeacherAbsent) {
                                                // Rose circle: teacher absent session, credit preserved
                                                return (
                                                    <td
                                                        key={`${student.id}-${instance.key}-${studentIndex}`}
                                                        className={`p-3 text-center border-b border-border ${cellBg}`}
                                                    >
                                                        <button
                                                            type="button"
                                                            onClick={(e) => handleCircleClick(e, student, instance, record)}
                                                            className={`w-5 h-5 mx-auto rounded-full bg-rose-500 ring-2 ring-rose-200 shadow-2xs hover:scale-125 focus:outline-none transition-all cursor-pointer block ${
                                                                isActiveCell ? "ring-2 ring-primary ring-offset-2 scale-125" : ""
                                                            }`}
                                                            title={locale === "ar" ? "أستاذ غائب" : "Professeur absent"}
                                                        />
                                                    </td>
                                                );
                                            }

                                            if (record.visitorCatchUp) {
                                                const vTooltipText =
                                                    locale === "ar"
                                                        ? `حضور استدراكي كزائر (قبل التحويل) لتعويض حصة من فوج ${record.visitorCatchUp.homeGroupName}${
                                                              record.visitorCatchUp.missedLessonDate
                                                                  ? ` بتاريخ ${formatCatchUpDate(record.visitorCatchUp.missedLessonDate)}`
                                                                  : ""
                                                          }`
                                                        : `Présence en rattrapage visiteur (avant transfert) pour une séance du groupe ${record.visitorCatchUp.homeGroupName}${
                                                              record.visitorCatchUp.missedLessonDate
                                                                  ? ` du ${formatCatchUpDate(record.visitorCatchUp.missedLessonDate)}`
                                                                  : ""
                                                          }`;

                                                return (
                                                    <td
                                                        key={`${student.id}-${instance.key}-${studentIndex}`}
                                                        className={`p-3 text-center border-b border-border ${cellBg}`}
                                                    >
                                                        <div className="relative group/visitorcu inline-flex items-center justify-center">
                                                            <button
                                                                type="button"
                                                                onClick={(e) => handleCircleClick(e, student, instance, record)}
                                                                className={`w-5 h-5 rounded-full bg-indigo-600 hover:bg-indigo-700 ring-2 ring-indigo-300 ring-offset-1 transition-all hover:scale-125 cursor-pointer shadow-xs focus:outline-none block ${
                                                                    isActiveCell ? "ring-2 ring-primary ring-offset-2 scale-125" : ""
                                                                }`}
                                                                title={vTooltipText}
                                                            />
                                                            <div className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover/visitorcu:flex flex-col items-center z-40 min-w-[190px] max-w-xs transition-all">
                                                                <div className="bg-gray-900 text-white text-xs rounded-lg py-2 px-3 shadow-xl text-center font-normal">
                                                                    <div className="font-bold text-indigo-300 mb-0.5 flex items-center justify-center gap-1.5">
                                                                        <span>
                                                                            {locale === "ar" ? "استدراك (قبل التحويل)" : "Rattrapage (avant transfert)"}
                                                                        </span>
                                                                    </div>
                                                                    <div className="text-[11px] text-gray-200 leading-snug">
                                                                        {vTooltipText}
                                                                    </div>
                                                                </div>
                                                                <div className="w-2 h-2 bg-gray-900 rotate-45 -mt-1" />
                                                            </div>
                                                        </div>
                                                    </td>
                                                );
                                            }

                                            if (record.catchUp) {
                                                // Blue circle: missed lesson but caught up in another group
                                                const tooltipText = t("caughtUpTooltip", {
                                                    group: record.catchUp.catchUpGroupName,
                                                    date: formatCatchUpDate(record.catchUp.catchUpDate),
                                                });

                                                return (
                                                    <td
                                                        key={`${student.id}-${instance.key}-${studentIndex}`}
                                                        className={`p-3 text-center border-b border-border ${cellBg}`}
                                                    >
                                                        <div className="relative group/catchup inline-flex items-center justify-center">
                                                            <button
                                                                type="button"
                                                                onClick={(e) => handleCircleClick(e, student, instance, record)}
                                                                className={`w-5 h-5 rounded-full bg-blue-600 hover:bg-blue-700 ring-2 ring-blue-300 ring-offset-1 transition-all hover:scale-125 cursor-pointer shadow-xs focus:outline-none block ${
                                                                    isActiveCell ? "ring-2 ring-primary ring-offset-2 scale-125" : ""
                                                                }`}
                                                                title={tooltipText}
                                                            />
                                                            {/* Interactive Hover Tooltip */}
                                                            <div className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover/catchup:flex flex-col items-center z-40 min-w-[180px] max-w-xs transition-all">
                                                                <div className="bg-gray-900 text-white text-xs rounded-lg py-2 px-3 shadow-xl text-center font-normal">
                                                                    <div className="font-bold text-blue-300 mb-0.5 flex items-center justify-center gap-1.5">
                                                                        <svg className="w-3.5 h-3.5 text-blue-300 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                                                                        </svg>
                                                                        <span>{t("legendCaughtUp")}</span>
                                                                    </div>
                                                                    <div className="text-[11px] text-gray-200 leading-snug">
                                                                        {tooltipText}
                                                                    </div>
                                                                </div>
                                                                <div className="w-2 h-2 bg-gray-900 rotate-45 -mt-1" />
                                                            </div>
                                                        </div>
                                                    </td>
                                                );
                                            }

                                            if (record.isRevisionVisitor && record.isPrepaidRevision) {
                                                // Amber/teal dashed clock circle: Pre-paid future revision visitor awaiting check-in
                                                const paidSuffix =
                                                    record.revisionAmountPaid && record.revisionAmountPaid > 0
                                                        ? ` — ${formatDZD(record.revisionAmountPaid, locale)}`
                                                        : "";
                                                const bonSuffix = record.revisionVoucherNumber
                                                    ? ` (BON #${record.revisionVoucherNumber})`
                                                    : "";
                                                const prepaidTooltip =
                                                    (locale === "ar"
                                                        ? "مراجعة مدفوعة مسبقاً (بانتظار تأكيد الحضور)"
                                                        : "Révision prépayée (en attente de pointage)") +
                                                    paidSuffix +
                                                    bonSuffix;
                                                return (
                                                    <td
                                                        key={`${student.id}-${instance.key}-${studentIndex}`}
                                                        className={`p-3 text-center border-b border-border ${cellBg}`}
                                                    >
                                                        <div className="relative group/revprepaid inline-flex items-center justify-center">
                                                            <Link
                                                                href={`/list/attendance/take/${instance.lessonId}`}
                                                                className="w-5 h-5 mx-auto rounded-full bg-amber-100 hover:bg-amber-200 text-amber-800 border-2 border-dashed border-amber-500 flex items-center justify-center transition-all hover:scale-125 shadow-2xs"
                                                                title={prepaidTooltip}
                                                            >
                                                                <Clock className="w-2.5 h-2.5 stroke-[2.5]" />
                                                            </Link>
                                                            <div className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover/revprepaid:flex flex-col items-center z-40 min-w-[200px] max-w-xs transition-all">
                                                                <div className="bg-gray-900 text-white text-xs rounded-lg py-2 px-3 shadow-xl text-center font-normal">
                                                                    <div className="font-bold text-amber-300 mb-0.5 flex items-center justify-center gap-1.5">
                                                                        <Clock className="w-3 h-3 text-amber-300" />
                                                                        <span>
                                                                            {locale === "ar" ? "مدفوع مسبقاً" : "Prépayé"}
                                                                        </span>
                                                                    </div>
                                                                    <div className="text-[11px] text-gray-200 leading-snug">
                                                                        {prepaidTooltip}
                                                                    </div>
                                                                </div>
                                                                <div className="w-2 h-2 bg-gray-900 rotate-45 -mt-1" />
                                                            </div>
                                                        </div>
                                                    </td>
                                                );
                                            }

                                            if (record.isRevisionVisitor) {
                                                // Blue-green (teal) circle: Present as revision visitor (one-time guest)
                                                const paidSuffix =
                                                    record.revisionAmountPaid && record.revisionAmountPaid > 0
                                                        ? ` — ${formatDZD(record.revisionAmountPaid, locale)}`
                                                        : "";
                                                const revTooltip =
                                                    (locale === "ar"
                                                        ? "حاضر كزائر مراجعة (ضيف حصة واحدة)"
                                                        : "Présent en tant que visiteur révision (invité 1 séance)") +
                                                    paidSuffix;
                                                return (
                                                    <td
                                                        key={`${student.id}-${instance.key}-${studentIndex}`}
                                                        className={`p-3 text-center border-b border-border ${cellBg}`}
                                                    >
                                                        <div className="relative group/revvisitor inline-flex items-center justify-center">
                                                            <button
                                                                type="button"
                                                                onClick={(e) => handleCircleClick(e, student, instance, record)}
                                                                className={`w-5 h-5 mx-auto rounded-full bg-teal-500 hover:bg-teal-600 ring-2 ring-teal-200 ring-offset-1 transition-all hover:scale-125 cursor-pointer shadow-xs focus:outline-none block ${
                                                                    isActiveCell ? "ring-2 ring-primary ring-offset-2 scale-125" : ""
                                                                }`}
                                                                title={revTooltip}
                                                            />
                                                            <div className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover/revvisitor:flex flex-col items-center z-40 min-w-[190px] max-w-xs transition-all">
                                                                <div className="bg-gray-900 text-white text-xs rounded-lg py-2 px-3 shadow-xl text-center font-normal">
                                                                    <div className="font-bold text-teal-300 mb-0.5 flex items-center justify-center gap-1.5">
                                                                        <span>
                                                                            {locale === "ar" ? "زائر مراجعة" : "Visiteur révision"}
                                                                        </span>
                                                                    </div>
                                                                    <div className="text-[11px] text-gray-200 leading-snug">
                                                                        {revTooltip}
                                                                    </div>
                                                                </div>
                                                                <div className="w-2 h-2 bg-gray-900 rotate-45 -mt-1" />
                                                            </div>
                                                        </div>
                                                    </td>
                                                );
                                            }

                                            if (record.status === "PRESENT") {
                                                // Green circle: Present
                                                return (
                                                    <td
                                                        key={`${student.id}-${instance.key}-${studentIndex}`}
                                                        className={`p-3 text-center border-b border-border ${cellBg}`}
                                                    >
                                                        <button
                                                            type="button"
                                                            onClick={(e) => handleCircleClick(e, student, instance, record)}
                                                            className={`w-5 h-5 mx-auto rounded-full bg-success shadow-2xs hover:scale-125 hover:ring-2 hover:ring-emerald-300 focus:outline-none transition-all cursor-pointer block ${
                                                                isActiveCell ? "ring-2 ring-primary ring-offset-2 scale-125" : ""
                                                            }`}
                                                            title={t("legendPresent")}
                                                        />
                                                    </td>
                                                );
                                            }

                                            if (record.status === "NOT_DEFINED") {
                                                // Orange circle: NOT_DEFINED
                                                return (
                                                    <td
                                                        key={`${student.id}-${instance.key}-${studentIndex}`}
                                                        className={`p-3 text-center border-b border-border ${cellBg}`}
                                                    >
                                                        <button
                                                            type="button"
                                                            onClick={(e) => handleCircleClick(e, student, instance, record)}
                                                            className={`w-5 h-5 mx-auto rounded-full bg-amber-500 hover:bg-amber-600 focus:outline-none ring-2 ring-amber-300 ring-offset-1 transition-all hover:scale-125 cursor-pointer shadow-xs block ${
                                                                isActiveCell ? "ring-2 ring-primary ring-offset-2 scale-125" : ""
                                                            }`}
                                                            title={`${t("legendJustified")}: ${record.justification || t("noJustificationRecorded")}`}
                                                        />
                                                    </td>
                                                );
                                            }

                                            // Status is ABSENT
                                            if (record.isRevisionGap) {
                                                const gapTitle =
                                                    locale === "ar"
                                                        ? `فترة ما بين حصة المراجعة والتسجيل الرسمي${student.enrolledAt ? ` (${formatCatchUpDate(student.enrolledAt)})` : ""} — غير محتسبة في الرصيد`
                                                        : `Période entre la séance de révision et l'inscription officielle${student.enrolledAt ? ` (${formatCatchUpDate(student.enrolledAt)})` : ""} — non décomptée du solde`;
                                                return (
                                                    <td
                                                        key={`${student.id}-${instance.key}-${studentIndex}`}
                                                        className={`p-3 text-center border-b border-border ${cellBg}`}
                                                    >
                                                        <div className="relative group/revgap inline-flex items-center justify-center">
                                                            <button
                                                                type="button"
                                                                onClick={(e) => handleCircleClick(e, student, instance, record)}
                                                                className={`w-5 h-5 mx-auto rounded-full bg-teal-50/90 hover:bg-teal-100 border border-dashed border-teal-500 text-teal-800 font-mono text-[10px] font-bold flex items-center justify-center transition-all hover:scale-125 cursor-pointer shadow-2xs focus:outline-none ${
                                                                    isActiveCell ? "ring-2 ring-primary ring-offset-2 scale-125" : ""
                                                                }`}
                                                                title={gapTitle}
                                                            >
                                                                —
                                                            </button>
                                                            <div className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover/revgap:flex flex-col items-center z-40 min-w-[200px] max-w-xs transition-all">
                                                                <div className="bg-gray-900 text-white text-xs rounded-lg py-2 px-3 shadow-xl text-center font-normal">
                                                                    <div className="font-bold text-teal-300 mb-0.5">
                                                                        {locale === "ar"
                                                                            ? "فاصل قبل التسجيل (غير محتسب)"
                                                                            : "Écart avant inscription (0 déduit)"}
                                                                    </div>
                                                                    <div className="text-[11px] text-gray-200 leading-snug">
                                                                        {gapTitle}
                                                                    </div>
                                                                </div>
                                                                <div className="w-2 h-2 bg-gray-900 rotate-45 -mt-1" />
                                                            </div>
                                                        </div>
                                                    </td>
                                                );
                                            }

                                            if (record.isPreStart) {
                                                // Neutral grayed circle: pre-start absence (Rule 10)
                                                return (
                                                    <td
                                                        key={`${student.id}-${instance.key}-${studentIndex}`}
                                                        className={`p-3 text-center border-b border-border ${cellBg}`}
                                                    >
                                                        <button
                                                            type="button"
                                                            onClick={(e) => handleCircleClick(e, student, instance, record)}
                                                            className={`w-5 h-5 mx-auto rounded-full bg-slate-200 border-2 border-slate-400/80 shadow-2xs hover:scale-125 focus:outline-none transition-all cursor-pointer block ${
                                                                isActiveCell ? "ring-2 ring-primary ring-offset-2 scale-125" : ""
                                                            }`}
                                                            title={locale === "ar" ? "غياب قبل أول حضور" : "Absence pré-début"}
                                                        />
                                                    </td>
                                                );
                                            }

                                            // Red circle: absent, no catch-up recorded
                                            return (
                                                <td
                                                    key={`${student.id}-${instance.key}-${studentIndex}`}
                                                    className={`p-3 text-center border-b border-border ${cellBg}`}
                                                >
                                                    <button
                                                        type="button"
                                                        onClick={(e) => handleCircleClick(e, student, instance, record)}
                                                        className={`w-5 h-5 mx-auto rounded-full bg-danger shadow-2xs hover:scale-125 hover:ring-2 hover:ring-rose-300 focus:outline-none transition-all cursor-pointer block ${
                                                            isActiveCell ? "ring-2 ring-primary ring-offset-2 scale-125" : ""
                                                        }`}
                                                        title={t("legendAbsent")}
                                                    />
                                                </td>
                                            );
                                        })}
                                    </tr>
                                );
                            })
                        )}
                    </tbody>
                </table>
            </div>

            {/* Quick Attendance Popup Container */}
            {activePopup && (
                <>
                    {/* Backdrop to dismiss when clicking outside */}
                    <div
                        className="fixed inset-0 z-40 bg-black/5"
                        onClick={() => {
                            setActivePopup(null);
                            setShowJustificationField(false);
                        }}
                    />

                    {/* Compact Container showing only attendance circles */}
                    <div
                        id="quick-attendance-popup"
                        style={{
                            top: `${activePopup.position.top}px`,
                            left: `${activePopup.position.left}px`,
                        }}
                        className={`fixed z-50 bg-white border border-border/90 shadow-2xl rounded-2xl p-2 flex flex-col gap-1.5 min-w-[170px] animate-in fade-in zoom-in-95 duration-100 ${
                            activePopup.position.isAbove ? "-translate-y-full" : ""
                        }`}
                        onClick={(e) => e.stopPropagation()}
                    >
                        {/* Attendance Circles Row */}
                        <div className="flex items-center justify-center gap-2.5 px-1 py-0.5">
                            {/* Present Circle (Green) */}
                            <button
                                type="button"
                                disabled={isSaving}
                                onClick={() => handleSelectStatus("PRESENT")}
                                className={`w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-success hover:bg-success/90 flex items-center justify-center text-white shadow-xs transition-transform hover:scale-115 active:scale-95 cursor-pointer disabled:opacity-50 ${
                                    activePopup.currentStatus === "PRESENT"
                                        ? "ring-2 ring-success ring-offset-2 ring-offset-white"
                                        : ""
                                }`}
                                title={locale === "ar" ? "حاضر" : "Présent"}
                            >
                                <Check className="w-4 h-4 stroke-[2.5]" />
                            </button>

                            {/* Absent Circle (Red) */}
                            <button
                                type="button"
                                disabled={isSaving}
                                onClick={() => handleSelectStatus("ABSENT")}
                                className={`w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-danger hover:bg-danger/90 flex items-center justify-center text-white shadow-xs transition-transform hover:scale-115 active:scale-95 cursor-pointer disabled:opacity-50 ${
                                    activePopup.currentStatus === "ABSENT"
                                        ? "ring-2 ring-danger ring-offset-2 ring-offset-white"
                                        : ""
                                }`}
                                title={locale === "ar" ? "غائب" : "Absent"}
                            >
                                <X className="w-4 h-4 stroke-[2.5]" />
                            </button>

                            {/* Justified Circle (Amber) */}
                            <button
                                type="button"
                                disabled={isSaving}
                                onClick={() => handleSelectJustified()}
                                className={`w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-amber-500 hover:bg-amber-600 flex items-center justify-center text-white shadow-xs transition-transform hover:scale-115 active:scale-95 cursor-pointer disabled:opacity-50 ${
                                    activePopup.currentStatus === "NOT_DEFINED"
                                        ? "ring-2 ring-amber-500 ring-offset-2 ring-offset-white"
                                        : ""
                                }`}
                                title={locale === "ar" ? "مبرر" : "Justifié"}
                            >
                                <FileText className="w-3.5 h-3.5" />
                            </button>

                            {/* Clear / Reset Circle (Dashed Empty) */}
                            <button
                                type="button"
                                disabled={isSaving}
                                onClick={() => handleSelectStatus("RESET")}
                                className={`w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-surface-subtle hover:bg-gray-200 border-2 border-dashed border-gray-400 hover:border-gray-600 flex items-center justify-center text-gray-600 shadow-xs transition-transform hover:scale-115 active:scale-95 cursor-pointer disabled:opacity-50 ${
                                    !activePopup.currentStatus
                                        ? "ring-2 ring-gray-400 ring-offset-2 ring-offset-white"
                                        : ""
                                }`}
                                title={locale === "ar" ? "إلغاء التحديد" : "Réinitialiser"}
                            >
                                <RotateCcw className="w-3.5 h-3.5" />
                            </button>
                        </div>

                        {/* Optional Justification Note Field when Amber is active */}
                        {showJustificationField && (
                            <form
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    handleSaveCustomJustification();
                                }}
                                className="flex items-center gap-1.5 pt-1.5 border-t border-border animate-in fade-in duration-150"
                            >
                                <input
                                    type="text"
                                    value={justificationInput}
                                    onChange={(e) => setJustificationInput(e.target.value)}
                                    placeholder={locale === "ar" ? "سبب التبرير..." : "Motif..."}
                                    className="text-xs px-2 py-1 bg-surface border border-border rounded-md text-gray-800 placeholder:text-muted focus:outline-none focus:ring-1 focus:ring-amber-500 flex-1 min-w-0"
                                    autoFocus
                                />
                                <button
                                    type="submit"
                                    disabled={isSaving || !justificationInput.trim()}
                                    className="px-2 py-1 bg-amber-500 hover:bg-amber-600 text-white rounded-md text-xs font-bold transition-colors cursor-pointer shadow-2xs disabled:opacity-50"
                                    title={locale === "ar" ? "حفظ التبرير" : "Enregistrer"}
                                >
                                    {isSaving ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                        <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                                    )}
                                </button>
                            </form>
                        )}
                    </div>
                </>
            )}

            {/* Justification Modal Dialog */}
            {selectedJustification && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 font-sans backdrop-blur-xs animate-in fade-in duration-150"
                    onClick={() => setSelectedJustification(null)}
                >
                    <div
                        className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 border border-gray-100 animate-in zoom-in-95 duration-150"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="flex items-center justify-between pb-4 mb-4 border-b border-gray-100">
                            <div className="flex items-center gap-2.5">
                                <span className="w-9 h-9 rounded-full bg-amber-100 text-amber-800 flex items-center justify-center">
                                    <svg className="w-5 h-5 text-amber-800" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                    </svg>
                                </span>
                                <div>
                                    <h3 className="font-bold text-base text-gray-900">
                                        {t("justifiedAbsenceTitle")}
                                    </h3>
                                    <p className="text-xs text-gray-500">
                                        <Link
                                            href={`/list/students/${selectedJustification.studentId}`}
                                            className="hover:text-primary hover:underline transition-colors font-semibold text-gray-700"
                                        >
                                            {selectedJustification.studentName}
                                        </Link>{" "}
                                        • {selectedJustification.date}
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setSelectedJustification(null)}
                                className="text-gray-400 hover:text-gray-600 p-1.5 rounded-lg hover:bg-gray-100 transition-colors"
                            >
                                <Image src="/close.png" alt="close" width={14} height={14} />
                            </button>
                        </div>

                        <div className="space-y-3 mb-6">
                            <div className="text-xs text-gray-600">
                                <span>{t("lesson")} : </span>
                                <span className="text-gray-900 font-bold">{selectedJustification.lessonName}</span>
                            </div>
                            <div className="p-3.5 bg-amber-50/70 border border-amber-200 rounded-xl text-amber-950 text-sm leading-relaxed">
                                <span className="font-bold text-amber-900 block text-xs mb-1">
                                    {t("justificationLabel")}
                                </span>
                                <p className="font-medium whitespace-pre-wrap">
                                    {selectedJustification.justification}
                                </p>
                            </div>
                        </div>

                        <div className="flex justify-end">
                            <button
                                type="button"
                                onClick={() => setSelectedJustification(null)}
                                className="px-5 py-2 text-xs font-bold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors cursor-pointer"
                            >
                                {t("closeDialog")}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Enroll Former Revision Visitor Confirmation Modal */}
            {enrollVisitorModal && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 font-sans backdrop-blur-xs animate-in fade-in duration-150"
                    onClick={() => !isEnrollingVisitor && setEnrollVisitorModal(null)}
                >
                    <div
                        className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 border border-gray-100 animate-in zoom-in-95 duration-150"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="flex items-center justify-between pb-4 mb-4 border-b border-gray-100">
                            <div className="flex items-center gap-2.5">
                                <span className="w-9 h-9 rounded-full bg-teal-100 text-teal-800 flex items-center justify-center">
                                    <UserPlus className="w-4 h-4" />
                                </span>
                                <div>
                                    <h3 className="font-bold text-base text-gray-900">
                                        {locale === "ar"
                                            ? "تسجيل زائر المراجعة رسمياً في الفوج"
                                            : "Inscrire le visiteur de révision dans le groupe"}
                                    </h3>
                                    <p className="text-xs text-gray-500">
                                        {enrollVisitorModal.studentName}
                                        {enrollVisitorModal.globalNumber
                                            ? ` (#${enrollVisitorModal.globalNumber})`
                                            : ""}
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                disabled={isEnrollingVisitor}
                                onClick={() => setEnrollVisitorModal(null)}
                                className="text-gray-400 hover:text-gray-600 p-1.5 rounded-lg hover:bg-gray-100 transition-colors cursor-pointer"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>

                        <div className="space-y-3 mb-6">
                            <div className="p-3.5 bg-teal-50/80 border border-teal-200 rounded-xl text-teal-950 text-xs leading-relaxed space-y-1.5">
                                <div className="font-bold text-teal-900 flex items-center gap-1.5">
                                    <Check className="w-4 h-4 text-teal-700 shrink-0 stroke-[2.5]" />
                                    <span>
                                        {locale === "ar"
                                            ? "الفاصل قبل التسجيل غير محتسب تلقائياً"
                                            : "Écart avant inscription non facturé"}
                                    </span>
                                </div>
                                <p>
                                    {locale === "ar"
                                        ? `سيتم تسجيل التلميذ رسمياً في الفوج${className ? ` "${className}"` : ""} ابتداءً من اليوم.${
                                              enrollVisitorModal.gapCount > 0
                                                  ? ` الحصص الفاصلة بين حصة المراجعة واليوم (${enrollVisitorModal.gapCount} حصة) لن تُحتسب ولن تُخصم من رصيده.`
                                                  : " لن يتم احتساب أي حصص سابقة قبل تاريخ التسجيل."
                                          }`
                                        : `L'élève sera inscrit officiellement${className ? ` dans "${className}"` : ""} à compter d'aujourd'hui.${
                                              enrollVisitorModal.gapCount > 0
                                                  ? ` Les ${enrollVisitorModal.gapCount} séance(s) entre sa révision et aujourd'hui ne seront pas décomptées de son solde.`
                                                  : " Aucune séance antérieure à l'inscription ne sera facturée."
                                          }`}
                                </p>
                            </div>
                        </div>

                        <div className="flex items-center justify-end gap-2">
                            <button
                                type="button"
                                disabled={isEnrollingVisitor}
                                onClick={() => setEnrollVisitorModal(null)}
                                className="px-4 py-2 text-xs font-bold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                            >
                                {locale === "ar" ? "إلغاء" : "Annuler"}
                            </button>
                            <button
                                type="button"
                                disabled={isEnrollingVisitor}
                                onClick={handleConfirmEnrollVisitor}
                                className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors cursor-pointer shadow-xs disabled:opacity-50"
                            >
                                {isEnrollingVisitor ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                    <UserPlus className="w-3.5 h-3.5" />
                                )}
                                <span>
                                    {locale === "ar" ? "تأكيد التسجيل في الفوج" : "Confirmer l'inscription"}
                                </span>
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default AttendanceGrid;
