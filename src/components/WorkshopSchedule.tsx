"use client";

import { Workshop, WorkshopParticipant, WorkshopSession, WorkshopAttendance } from "@prisma/client";
import { useState, useEffect, useRef, useMemo, useCallback, startTransition } from "react";
import Image from "next/image";
import WorkshopAttendanceForm from "./forms/WorkshopAttendanceForm";
import { useTranslations, useLocale } from "next-intl";
import { useSearchParams, useRouter } from "next/navigation";
import { Link } from "@/i18n/navigation";
import { CalendarCheck } from "lucide-react";
import { formatAlgiersTime } from "@/lib/algiersDate";

type FullSession = WorkshopSession & {
    attendances: WorkshopAttendance[];
};

const WorkshopSchedule = ({
    workshop,
    sessions,
    participants,
    canTakeAttendance = true,
}: {
    workshop: Workshop;
    sessions: FullSession[];
    participants: WorkshopParticipant[];
    canTakeAttendance?: boolean;
}) => {
    const t = useTranslations("workshops");
    const locale = useLocale();
    const router = useRouter();
    const searchParams = useSearchParams();
    const sessionIdParam = searchParams.get("session");
    const [selectedSessionId, setSelectedSessionId] = useState<number | null>(null);
    const [optimisticOverrides, setOptimisticOverrides] = useState<
        Record<number, Record<string, "PRESENT" | "ABSENT" | null>>
    >({});
    const hasAutoSavedChangesRef = useRef(false);
    const handledSessionParamRef = useRef<string | null>(null);

    const openAttendanceModal = (session: FullSession) => {
        setSelectedSessionId(session.id);
    };

    useEffect(() => {
        if (!canTakeAttendance) return;
        if (sessionIdParam && handledSessionParamRef.current !== sessionIdParam) {
            const match = sessions.find((s) => s.id.toString() === sessionIdParam);
            if (match) {
                handledSessionParamRef.current = sessionIdParam;
                openAttendanceModal(match);
            }
        }
    }, [sessionIdParam, sessions, canTakeAttendance]);

    // Prune only settled optimistic overrides whose server status now matches
    useEffect(() => {
        setOptimisticOverrides((prev) => {
            let changed = false;
            const next: Record<number, Record<string, "PRESENT" | "ABSENT" | null>> = {};
            for (const [sIdStr, studentMap] of Object.entries(prev)) {
                const sId = Number(sIdStr);
                const serverSession = sessions.find((s) => s.id === sId);
                const remaining: Record<string, "PRESENT" | "ABSENT" | null> = {};
                for (const [studentId, overrideStatus] of Object.entries(studentMap)) {
                    const serverStatus =
                        serverSession?.attendances.find((a) => a.studentId === studentId)?.status ?? null;
                    if (serverStatus !== overrideStatus) {
                        remaining[studentId] = overrideStatus;
                    } else {
                        changed = true;
                    }
                }
                if (Object.keys(remaining).length > 0) {
                    next[sId] = remaining;
                } else if (Object.keys(studentMap).length > 0) {
                    changed = true;
                }
            }
            return changed ? next : prev;
        });
    }, [sessions]);

    const mergedSessions = useMemo(() => {
        return sessions.map((session) => {
            const overrides = optimisticOverrides[session.id];
            if (!overrides || Object.keys(overrides).length === 0) return session;

            const byStudent = new Map(session.attendances.map((a) => [a.studentId, a]));
            const nextAttendances = [...session.attendances];
            let syntheticCounter = 1;

            for (const [studentId, overrideStatus] of Object.entries(overrides)) {
                const existing = byStudent.get(studentId);
                if (overrideStatus === null) {
                    if (existing) {
                        const idx = nextAttendances.findIndex((a) => a.studentId === studentId);
                        if (idx !== -1) nextAttendances.splice(idx, 1);
                        byStudent.delete(studentId);
                    }
                } else if (existing) {
                    const idx = nextAttendances.findIndex((a) => a.studentId === studentId);
                    if (idx !== -1) {
                        nextAttendances[idx] = { ...existing, status: overrideStatus };
                    }
                } else {
                    const synthetic: WorkshopAttendance = {
                        id: -(syntheticCounter++),
                        sessionId: session.id,
                        studentId,
                        status: overrideStatus,
                    };
                    nextAttendances.push(synthetic);
                    byStudent.set(studentId, synthetic);
                }
            }

            return { ...session, attendances: nextAttendances };
        });
    }, [sessions, optimisticOverrides]);

    const selectedSession = useMemo(() => {
        if (selectedSessionId === null) return null;
        return mergedSessions.find((s) => s.id === selectedSessionId) ?? null;
    }, [mergedSessions, selectedSessionId]);

    const closeModal = useCallback(() => {
        setSelectedSessionId(null);
        if (hasAutoSavedChangesRef.current) {
            hasAutoSavedChangesRef.current = false;
            startTransition(() => {
                router.refresh();
            });
        }
    }, [router]);

    useEffect(() => {
        if (selectedSessionId === null) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                closeModal();
            }
        };
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [selectedSessionId, closeModal]);

    const dateLocale = locale === "ar" ? "ar-DZ" : "fr-DZ";

    return (
        <>
            <div className="bg-white p-6 rounded-lg shadow-sm border font-sans">
                <div className="flex items-center justify-between mb-4">
                    <div>
                        <h3 className="text-lg font-bold text-gray-800">{t("scheduleTitle")}</h3>
                        {canTakeAttendance && (
                            <Link
                                href={`/list/attendance/workshop/${workshop.id}`}
                                className="text-xs font-bold text-primary hover:underline inline-flex items-center gap-1 mt-0.5"
                            >
                                <CalendarCheck className="w-3 h-3" />
                                <span>{locale === "ar" ? "عرض سجل الحضور الكامل ←" : "Feuille de présence complète →"}</span>
                            </Link>
                        )}
                    </div>
                </div>
                {mergedSessions.length > 0 ? (
                    <ul className="space-y-3">
                        {mergedSessions.map((session) => {
                            const startSource = (session as any).startTime ?? session.startsAt;
                            const endSource = (session as any).endTime ?? session.endsAt;
                            return (
                                <li key={session.id} className="text-sm flex items-center justify-between p-3 bg-gray-50 rounded-md gap-2">
                                    <div>
                                        <p className="font-medium">
                                            {new Date(startSource).toLocaleDateString(dateLocale, {
                                                weekday: "long",
                                                month: "short",
                                                day: "numeric",
                                                timeZone: "Africa/Algiers",
                                            })}
                                        </p>
                                        <p className="text-xs text-gray-500">
                                            {formatAlgiersTime(startSource, locale)} - {formatAlgiersTime(endSource, locale)}
                                        </p>
                                    </div>
                                    {canTakeAttendance && (
                                        <button
                                            onClick={() => openAttendanceModal(session)}
                                            className="px-3 py-1 text-xs font-semibold bg-green-100 text-green-800 rounded-full hover:bg-green-200 shrink-0"
                                        >
                                            {t("takeAttendance")}
                                        </button>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                ) : (
                    <p className="text-sm text-gray-500 text-center py-4">
                        {locale === "ar" ? "لم يتم جدولة أي حصص بعد." : "Aucune séance programmée pour le moment."}
                    </p>
                )}
            </div>

            {/* Attendance Modal */}
            {canTakeAttendance && selectedSession && (
                <div
                    className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4"
                    onClick={closeModal}
                >
                    <div
                        className="bg-white rounded-2xl shadow-xl relative w-full max-w-xl max-h-[90vh] overflow-hidden border border-border"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <button
                            type="button"
                            onClick={closeModal}
                            className="absolute top-4 end-4 text-gray-400 hover:text-gray-600 p-1.5 rounded-lg hover:bg-gray-100 z-10 transition-colors cursor-pointer"
                        >
                            <Image src="/close.png" alt="close" width={14} height={14} />
                        </button>
                        <WorkshopAttendanceForm
                            key={selectedSession.id}
                            sessionId={selectedSession.id}
                            sessionInfo={{
                                startsAt: (selectedSession as any).startTime ?? selectedSession.startsAt,
                                endsAt: (selectedSession as any).endTime ?? selectedSession.endsAt,
                                sessionNumber:
                                    mergedSessions.findIndex((s) => s.id === selectedSession.id) + 1 || undefined,
                            }}
                            participants={participants}
                            existingRecords={selectedSession.attendances}
                            onOptimisticAttendanceChange={(studentId, status) => {
                                hasAutoSavedChangesRef.current = true;
                                setOptimisticOverrides((prev) => ({
                                    ...prev,
                                    [selectedSession.id]: {
                                        ...(prev[selectedSession.id] || {}),
                                        [studentId]: status,
                                    },
                                }));
                            }}
                            setOpen={(open) => {
                                if (!open) {
                                    hasAutoSavedChangesRef.current = false;
                                    setSelectedSessionId(null);
                                    startTransition(() => {
                                        router.refresh();
                                    });
                                }
                            }}
                        />
                    </div>
                </div>
            )}
        </>
    );
};

export default WorkshopSchedule;
