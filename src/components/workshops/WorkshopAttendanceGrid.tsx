"use client";

import { useState, useEffect, useMemo, useRef, useCallback, startTransition } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { Link } from "@/i18n/navigation";
import { useTranslations, useLocale } from "next-intl";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import WorkshopAttendanceForm from "@/components/forms/WorkshopAttendanceForm";
import { matchesWorkshopParticipantSearch } from "@/lib/workshopSearch";
import { ClipboardCheck, CheckCircle2, XCircle, HelpCircle, Search, Users, Check, X } from "lucide-react";

export type WorkshopSessionItem = {
  id: number;
  startsAt: string | Date;
  endsAt: string | Date;
  attendances: Array<{
    id: number;
    sessionId: number;
    studentId: string;
    status: string;
  }>;
};

export type WorkshopParticipantItem = {
  id: number;
  studentId?: string | null;
  globalNumber?: number | null;
  chairNumber?: number | null;
  gender?: string;
  name: string;
  phone?: string | null;
  parentPhones?: string[];
};

export default function WorkshopAttendanceGrid({
  workshop,
  sessions,
  participants,
  canManageAttendance = true,
  initialSessionId = null,
}: {
  workshop: {
    id: number;
    title: string;
    branchId: number;
  };
  sessions: WorkshopSessionItem[];
  participants: WorkshopParticipantItem[];
  canManageAttendance?: boolean;
  initialSessionId?: number | null;
}) {
  const t = useTranslations("workshops");
  const tAtt = useTranslations("attendance");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedSessionIdForModal, setSelectedSessionIdForModal] = useState<number | null>(() => {
    if (!canManageAttendance || !initialSessionId) return null;
    return sessions.some((s) => s.id === initialSessionId) ? initialSessionId : null;
  });
  const [optimisticOverrides, setOptimisticOverrides] = useState<
    Record<number, Record<string, "PRESENT" | "ABSENT" | null>>
  >({});
  const hasAutoSavedChangesRef = useRef(false);
  const handledInitialSessionRef = useRef<number | null>(
    canManageAttendance && initialSessionId ? initialSessionId : null
  );

  useEffect(() => {
    if (!canManageAttendance || !initialSessionId) return;
    if (handledInitialSessionRef.current !== initialSessionId) {
      const match = sessions.find((s) => s.id === initialSessionId);
      if (match) {
        handledInitialSessionRef.current = initialSessionId;
        setSelectedSessionIdForModal(match.id);
      }
    }
  }, [initialSessionId, sessions, canManageAttendance]);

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
          const synthetic = {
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

  const selectedSessionForModal = useMemo(() => {
    if (selectedSessionIdForModal === null) return null;
    return mergedSessions.find((s) => s.id === selectedSessionIdForModal) ?? null;
  }, [mergedSessions, selectedSessionIdForModal]);

  const closeModal = useCallback(() => {
    setSelectedSessionIdForModal(null);
    if (hasAutoSavedChangesRef.current) {
      hasAutoSavedChangesRef.current = false;
      startTransition(() => {
        router.refresh();
      });
    }
  }, [router]);

  useEffect(() => {
    if (selectedSessionIdForModal === null) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeModal();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedSessionIdForModal, closeModal]);

  const dateLocale = locale === "ar" ? "ar-DZ" : "fr-DZ";

  // Quick search filter (Arabic/Latin normalized, multi-word, chair #, #globalNumber, phones)
  const filteredParticipants = useMemo(() => {
    if (!searchQuery.trim()) return participants;
    return participants.filter((p) =>
      matchesWorkshopParticipantSearch(p, searchQuery)
    );
  }, [participants, searchQuery]);

  // Calculate attendance map: studentId -> sessionId -> status
  const attendanceMap = new Map<string, Map<number, string>>();
  for (const session of mergedSessions) {
    for (const att of session.attendances) {
      if (!attendanceMap.has(att.studentId)) {
        attendanceMap.set(att.studentId, new Map());
      }
      attendanceMap.get(att.studentId)!.set(session.id, att.status);
    }
  }

  // Calculate stats
  const totalSessions = mergedSessions.length;
  const totalParticipants = participants.length;

  return (
    <div className="w-full bg-surface rounded-xl border border-border overflow-hidden shadow-xs font-sans">
      {/* Top Bar: Legend & Search */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 p-4 bg-surface-muted/60 border-b border-border">
        {/* Legend */}
        <div className="flex items-center gap-4 flex-wrap text-xs text-gray-700 font-medium">
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-success inline-block shadow-2xs"></span>
            <span>{tAtt("legendPresent")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-danger inline-block shadow-2xs"></span>
            <span>{tAtt("legendAbsent")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-gray-300 inline-block shadow-2xs"></span>
            <span>{tAtt("notRecorded")}</span>
          </div>
        </div>

        {/* Search Input */}
        <div className="flex items-center gap-2 flex-wrap">
          {searchQuery.trim() && (
            <Badge variant="primary" size="sm" className="shrink-0">
              {t("filteredParticipantsCount", {
                shown: filteredParticipants.length,
                total: totalParticipants,
              })}
            </Badge>
          )}
          <div className="relative min-w-[240px] sm:min-w-[300px] flex-1 sm:flex-initial">
            <Search className="w-4 h-4 absolute start-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("searchParticipantsPlaceholder")}
              aria-label={t("searchParticipantsPlaceholder")}
              className="w-full ps-9 pe-8 py-2 text-xs sm:text-sm bg-surface border border-border rounded-lg focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 text-gray-900 placeholder:text-muted transition-all"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute end-2 top-1/2 -translate-y-1/2 text-muted hover:text-gray-700 p-0.5 rounded-md hover:bg-surface-subtle transition-colors cursor-pointer"
                title={tCommon("clearSearch")}
                aria-label={tCommon("clearSearch")}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Main Grid Table */}
      <div className="w-full overflow-auto max-h-[calc(100vh-220px)] min-h-[350px] relative">
        <table className="min-w-full border-separate border-spacing-0">
          <thead className="sticky top-0 z-20 bg-surface-muted">
            <tr>
              {/* Participant Header (sticky top and start) */}
              <th className="p-3 text-start text-xs font-bold text-gray-700 border-b-2 border-e border-border min-w-[200px] sm:min-w-[240px] sticky top-0 start-0 ltr:left-0 rtl:right-0 bg-surface-muted z-30 shadow-[2px_2px_4px_-2px_rgba(0,0,0,0.06)] rtl:shadow-[-2px_2px_4px_-2px_rgba(0,0,0,0.06)]">
                {t("student")}
              </th>

              {/* Sessions Headers (sticky top) */}
              {mergedSessions.map((session, idx) => {
                const sessionDate = new Date(session.startsAt);
                const sessionEndDate = new Date(session.endsAt);

                return (
                  <th
                    key={session.id}
                    className="p-3 text-center border-b-2 border-border min-w-[120px] sm:min-w-[150px] sticky top-0 z-20 bg-surface-muted shadow-[0_2px_4px_-2px_rgba(0,0,0,0.05)]"
                  >
                    <div className="flex flex-col items-center gap-1">
                      <span className="font-bold text-gray-900 text-xs">
                        {locale === "ar" ? `الحصة ${idx + 1}` : `Séance ${idx + 1}`}
                      </span>
                      <span className="text-[11px] text-muted font-normal">
                        {sessionDate.toLocaleDateString(dateLocale, {
                          weekday: "long",
                          month: "short",
                          day: "numeric",
                          timeZone: "Africa/Algiers",
                        })}
                      </span>
                      <span className="text-[10px] text-muted font-mono" dir="ltr">
                        {sessionDate.toLocaleTimeString(dateLocale, { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Algiers" })} -{" "}
                        {sessionEndDate.toLocaleTimeString(dateLocale, { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Algiers" })}
                      </span>

                      {canManageAttendance && (
                        <button
                          type="button"
                          onClick={() => setSelectedSessionIdForModal(session.id)}
                          className="mt-1 text-[10px] font-bold text-primary hover:underline hover:text-primary-dark inline-flex items-center gap-1 cursor-pointer"
                          title={t("takeAttendance")}
                        >
                          <ClipboardCheck className="w-3 h-3" />
                          <span>{t("takeAttendance")}</span>
                        </button>
                      )}
                    </div>
                  </th>
                );
              })}

              {/* Summary Header (sticky top) */}
              <th className="p-3 text-center text-xs font-bold text-gray-700 border-b-2 border-s border-border min-w-[120px] sticky top-0 z-20 bg-surface-muted shadow-[0_2px_4px_-2px_rgba(0,0,0,0.05)]">
                {tAtt("attendanceRate")}
              </th>
            </tr>
          </thead>

          <tbody>
            {filteredParticipants.map((participant, pIndex) => {
              const rowBg = pIndex % 2 === 0 ? "bg-surface" : "bg-surface-muted";
              const isGirl = participant.gender === "FEMALE";
              const studentRecords = participant.studentId ? attendanceMap.get(participant.studentId) : undefined;

              // Calculate attended count for this student
              let attendedCount = 0;
              let recordedCount = 0;

              for (const session of mergedSessions) {
                const status = studentRecords ? studentRecords.get(session.id) : undefined;
                if (status) {
                  recordedCount++;
                  if (status === "PRESENT") attendedCount++;
                }
              }

              const ratePercent = totalSessions > 0 ? Math.round((attendedCount / totalSessions) * 100) : 0;

              return (
                <tr
                  key={participant.id}
                  className={`group ${rowBg} hover:bg-surface-subtle transition-colors`}
                >
                  {/* Sticky Participant Column */}
                  <td className={`p-3 text-start border-b border-e border-border sticky start-0 ltr:left-0 rtl:right-0 z-10 min-w-[200px] sm:min-w-[240px] ${rowBg} group-hover:bg-surface-subtle transition-colors shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)] rtl:shadow-[-2px_0_4px_-2px_rgba(0,0,0,0.06)]`}>
                    <div className="flex items-center gap-2.5">
                      {/* Chair Number Badge */}
                      {participant.chairNumber != null ? (
                        <span
                          className={`inline-flex items-center justify-center font-bold px-2 py-0.5 rounded-full text-xs shrink-0 ${
                            isGirl
                              ? "bg-pink-100 text-pink-700 border border-pink-300"
                              : "bg-blue-100 text-blue-700 border border-blue-300"
                          }`}
                          title={isGirl ? t("girl") : t("boy")}
                        >
                          #{participant.chairNumber}
                        </span>
                      ) : (
                        <span className="w-6 text-center text-xs text-muted">—</span>
                      )}

                      <div className="truncate">
                        {participant.studentId ? (
                          <Link
                            href={`/list/students/${participant.studentId}`}
                            className="font-bold text-gray-900 text-xs sm:text-sm truncate hover:text-primary hover:underline transition-colors block"
                          >
                            {participant.name}
                          </Link>
                        ) : (
                          <p className="font-bold text-gray-900 text-xs sm:text-sm truncate">
                            {participant.name}
                          </p>
                        )}
                        {(participant.globalNumber != null || participant.phone) && (
                          <p className="text-[11px] text-muted font-mono flex items-center gap-1.5">
                            {participant.globalNumber != null && (
                              <span>#{participant.globalNumber}</span>
                            )}
                            {participant.globalNumber != null && participant.phone && (
                              <span>•</span>
                            )}
                            {participant.phone && (
                              <span dir="ltr">{participant.phone}</span>
                            )}
                          </p>
                        )}
                      </div>
                    </div>
                  </td>

                  {/* Sessions Cells */}
                  {mergedSessions.map((session) => {
                    const status = studentRecords ? studentRecords.get(session.id) : undefined;

                    if (status === "PRESENT") {
                      return (
                        <td key={session.id} className="p-3 text-center border-b border-border">
                          <div
                            className="w-5 h-5 mx-auto rounded-full bg-success shadow-2xs flex items-center justify-center text-white"
                            title={tAtt("legendPresent")}
                          >
                            <Check className="w-3 h-3 stroke-[3]" />
                          </div>
                        </td>
                      );
                    }

                    if (status === "ABSENT") {
                      return (
                        <td key={session.id} className="p-3 text-center border-b border-border">
                          <div
                            className="w-5 h-5 mx-auto rounded-full bg-danger shadow-2xs flex items-center justify-center text-white"
                            title={tAtt("legendAbsent")}
                          >
                            <X className="w-3 h-3 stroke-[3]" />
                          </div>
                        </td>
                      );
                    }

                    return (
                      <td key={session.id} className="p-3 text-center border-b border-border">
                        <div
                          className="w-5 h-5 mx-auto rounded-full bg-surface-subtle border border-border"
                          title={tAtt("notRecorded")}
                        />
                      </td>
                    );
                  })}

                  {/* Student Attendance Rate Column */}
                  <td className="p-3 text-center border-b border-s border-border">
                    <div className="flex flex-col items-center gap-0.5">
                      <Badge
                        variant={ratePercent >= 80 ? "success" : ratePercent >= 50 ? "warning" : "danger"}
                        size="sm"
                        className="font-mono font-bold"
                      >
                        {ratePercent}%
                      </Badge>
                      <span className="text-[10px] text-muted">
                        {attendedCount}/{totalSessions} {locale === "ar" ? "حصة" : "séances"}
                      </span>
                    </div>
                  </td>
                </tr>
              );
            })}

            {filteredParticipants.length === 0 && (
              <tr>
                <td
                  colSpan={mergedSessions.length + 2}
                  className="text-center py-12 text-sm text-muted"
                >
                  {searchQuery.trim() ? (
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
                  ) : (
                    t("noParticipantsAdded")
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Attendance Taking Modal */}
      {selectedSessionForModal && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4"
          onClick={closeModal}
        >
          <div
            className="bg-surface rounded-2xl shadow-xl relative w-full max-w-xl max-h-[90vh] overflow-hidden border border-border"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={closeModal}
              className="absolute top-4 end-4 text-muted hover:text-gray-900 p-1.5 rounded-lg hover:bg-surface-subtle z-10 transition-colors cursor-pointer"
            >
              <Image src="/close.png" alt="close" width={14} height={14} />
            </button>
            <WorkshopAttendanceForm
              key={selectedSessionForModal.id}
              sessionId={selectedSessionForModal.id}
              sessionInfo={{
                startsAt: selectedSessionForModal.startsAt,
                endsAt: selectedSessionForModal.endsAt,
                sessionNumber:
                  mergedSessions.findIndex((s) => s.id === selectedSessionForModal.id) + 1 || undefined,
              }}
              participants={participants.map((p) => ({
                id: p.id,
                studentId: p.studentId || "",
                globalNumber: p.globalNumber ?? null,
                gender: p.gender || "MALE",
                chairNumber: p.chairNumber ?? null,
                name: p.name,
                phone: p.phone ?? null,
                parentPhones: p.parentPhones || [],
                workshopId: workshop.id,
                totalPaid: 0 as any,
                totalRefunded: 0 as any,
                isCcpPaid: false,
                ccpPaidAmount: 0 as any,
                ccpPaidAt: null,
                status: "ACTIVE",
              }))}
              existingRecords={selectedSessionForModal.attendances as any}
              onOptimisticAttendanceChange={(studentId, status) => {
                hasAutoSavedChangesRef.current = true;
                setOptimisticOverrides((prev) => ({
                  ...prev,
                  [selectedSessionForModal.id]: {
                    ...(prev[selectedSessionForModal.id] || {}),
                    [studentId]: status,
                  },
                }));
              }}
              setOpen={(open) => {
                if (!open) {
                  hasAutoSavedChangesRef.current = false;
                  setSelectedSessionIdForModal(null);
                  startTransition(() => {
                    router.refresh();
                  });
                }
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
