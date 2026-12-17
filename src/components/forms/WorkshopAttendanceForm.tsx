"use client";

import { WorkshopParticipant, WorkshopAttendance } from "@prisma/client";
import { useState, useEffect, useMemo, startTransition } from "react";
import { useFormStatus } from "react-dom";
import { useActionState } from "react";
import { saveWorkshopAttendance } from "@/lib/actions";
import { matchesWorkshopParticipantSearch } from "@/lib/workshopSearch";
import { formatAlgiersTime } from "@/lib/algiersDate";
import { toast } from "react-toastify";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { useTranslations, useLocale } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { Search, X } from "lucide-react";

const SubmitButton = ({ disabled }: { disabled?: boolean }) => {
  const { pending } = useFormStatus();
  const t = useTranslations("workshops");
  return (
    <Button
      type="submit"
      variant="primary"
      size="lg"
      disabled={pending || disabled}
      className="w-full"
    >
      {pending ? t("saving") : t("saveAttendance")}
    </Button>
  );
};

type AttendanceStatus = "PRESENT" | "ABSENT";

type ParticipantWithStudent = WorkshopParticipant & {
  Student?: {
    name: string;
    phone?: string | null;
    globalNumber?: number | null;
    parentPhoneNumbers?: { phone: string }[];
  } | null;
  name?: string;
  phone?: string | null;
  globalNumber?: number | null;
  parentPhones?: string[];
  gender?: string;
  chairNumber?: number | null;
};

type WorkshopSessionInfo = {
  startsAt?: Date | string;
  endsAt?: Date | string;
  sessionNumber?: number;
};

const WorkshopAttendanceForm = ({
  sessionId,
  participants,
  existingRecords,
  setOpen,
  sessionInfo,
}: {
  sessionId: number;
  participants: ParticipantWithStudent[];
  existingRecords: WorkshopAttendance[];
  setOpen: (isOpen: boolean) => void;
  sessionInfo?: WorkshopSessionInfo;
}) => {
  const t = useTranslations("workshops");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();
  const [searchQuery, setSearchQuery] = useState("");

  const activeParticipants = useMemo(() => {
    const filtered = (participants || []).filter((p) => {
      const isRefunded =
        p.status === "REFUNDED" ||
        (Number(p.totalRefunded || 0) >= Number(p.totalPaid || 0) && Number(p.totalRefunded || 0) > 0);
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

    const withChairs: ParticipantWithStudent[] = [];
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
      withChairs.push({
        ...p,
        chairNumber: num,
      });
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
    if (!searchQuery.trim()) return activeParticipants;
    return activeParticipants.filter((p) =>
      matchesWorkshopParticipantSearch(p, searchQuery)
    );
  }, [activeParticipants, searchQuery]);

  const [attendance, setAttendance] = useState<Record<string, AttendanceStatus>>(() => {
    const initialState: Record<string, AttendanceStatus> = {};
    activeParticipants.forEach((participant) => {
      const record = existingRecords.find((r) => r.studentId === participant.studentId);
      initialState[participant.id] = record?.status === "PRESENT" ? "PRESENT" : "ABSENT";
    });
    return initialState;
  });

  const handleStatusChange = (participantId: number, status: AttendanceStatus) => {
    setAttendance((prev) => ({ ...prev, [participantId]: status }));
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

  const saveAttendanceWithId = saveWorkshopAttendance.bind(null, sessionId);
  const [state, formAction] = useActionState(saveAttendanceWithId, {
    success: false,
    error: false,
    message: "",
  });

  useEffect(() => {
    if (state?.success) {
      toast.success(state.message);
      setOpen(false);
      startTransition(() => {
        router.refresh();
      });
    }
    if (state?.error && state.message) {
      toast.error(state.message);
    }
  }, [state, setOpen, router]);

  const dateLocale = locale === "ar" ? "ar-DZ" : "fr-DZ";

  return (
    <form action={formAction} className="p-5 font-sans flex flex-col max-h-[85vh]">
      {/* Header */}
      <div className="pe-8 mb-3">
        <div className="flex items-center gap-2 flex-wrap">
          <h2 className="text-section-title font-bold text-gray-900">
            {t("attendanceRosterTitle")}
          </h2>
          {sessionInfo?.sessionNumber != null && (
            <Badge variant="primary" size="sm">
              {locale === "ar"
                ? `الحصة ${sessionInfo.sessionNumber}`
                : `Séance ${sessionInfo.sessionNumber}`}
            </Badge>
          )}
        </div>
        {sessionInfo?.startsAt && (
          <p className="text-xs text-gray-500 mt-1">
            {new Date(sessionInfo.startsAt).toLocaleDateString(dateLocale, {
              weekday: "long",
              day: "numeric",
              month: "short",
              timeZone: "Africa/Algiers",
            })}
            {sessionInfo.endsAt && (
              <>
                {" • "}
                <span className="font-mono" dir="ltr">
                  {formatAlgiersTime(sessionInfo.startsAt, locale)} -{" "}
                  {formatAlgiersTime(sessionInfo.endsAt, locale)}
                </span>
              </>
            )}
          </p>
        )}

        {activeParticipants.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap mt-2.5">
            <Badge variant="success" size="sm">
              {t("presentCount", { count: presentCount })}
            </Badge>
            <Badge variant="danger" size="sm">
              {t("absentCount", { count: absentCount })}
            </Badge>
          </div>
        )}
      </div>

      {/* Always submit attendance for ALL active participants even while a search filter is active */}
      {activeParticipants.map((participant) => (
        <input
          key={`hidden-attendance-${participant.id}`}
          type="hidden"
          name={`attendance[${participant.id}]`}
          value={attendance[participant.id] ?? "ABSENT"}
        />
      ))}

      {activeParticipants.length > 0 ? (
        <>
          {/* Live Search Bar */}
          <div className="mb-3 space-y-1.5">
            <div className="relative">
              <Search className="w-4 h-4 absolute start-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                  }
                }}
                placeholder={t("searchParticipantsPlaceholder")}
                aria-label={t("searchParticipantsPlaceholder")}
                className="w-full ps-9 pe-8 py-2 text-sm bg-gray-50 border border-gray-300 rounded-lg focus:bg-white focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 text-gray-900 placeholder:text-gray-400 transition-all"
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
              <div className="flex items-center justify-between text-xs text-gray-500 px-0.5">
                <span>
                  {t("filteredParticipantsCount", {
                    shown: filteredParticipants.length,
                    total: activeParticipants.length,
                  })}
                </span>
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="font-semibold text-primary hover:underline cursor-pointer"
                >
                  {tCommon("clearSearch")}
                </button>
              </div>
            )}
          </div>

          {/* Scrollable Participant List */}
          <div className="space-y-2.5 overflow-y-auto flex-1 min-h-[160px] max-h-[50vh] pe-1">
            {filteredParticipants.length > 0 ? (
              filteredParticipants.map((participant) => {
                const currentStatus = attendance[participant.id] ?? "ABSENT";
                const displayName =
                  participant.Student?.name || participant.name || `${t("student")} #${participant.id}`;
                const displayPhone = participant.Student?.phone || participant.phone || null;
                const displayGlobalNumber =
                  participant.globalNumber ?? participant.Student?.globalNumber ?? null;
                const isGirl = participant.gender === "FEMALE";

                return (
                  <div
                    key={participant.id}
                    className="flex items-center justify-between gap-2 p-3 border rounded-lg bg-gray-50 hover:bg-gray-100/70 transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {participant.chairNumber && (
                        <span
                          className={`inline-flex items-center justify-center font-bold px-2 py-0.5 rounded-full text-xs shrink-0 ${
                            isGirl
                              ? "bg-pink-100 text-pink-700 border border-pink-300"
                              : "bg-blue-100 text-blue-700 border border-blue-300"
                          }`}
                        >
                          #{participant.chairNumber}
                        </span>
                      )}
                      <div className="min-w-0">
                        <p className="font-semibold text-gray-800 text-sm truncate">{displayName}</p>
                        {(displayGlobalNumber != null || (displayPhone && displayPhone !== "-")) && (
                          <p className="text-[11px] text-gray-500 flex items-center gap-1.5">
                            {displayGlobalNumber != null && (
                              <span className="font-mono font-semibold">#{displayGlobalNumber}</span>
                            )}
                            {displayGlobalNumber != null && displayPhone && displayPhone !== "-" && (
                              <span>•</span>
                            )}
                            {displayPhone && displayPhone !== "-" && (
                              <span className="font-mono" dir="ltr">
                                {displayPhone}
                              </span>
                            )}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleStatusChange(participant.id, "PRESENT")}
                        className={`px-3.5 py-1 text-xs sm:text-sm font-semibold rounded-full transition-colors cursor-pointer ${
                          currentStatus === "PRESENT"
                            ? "bg-green-600 text-white shadow-sm"
                            : "bg-gray-200 text-gray-700 hover:bg-green-100"
                        }`}
                      >
                        {t("present")}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleStatusChange(participant.id, "ABSENT")}
                        className={`px-3.5 py-1 text-xs sm:text-sm font-semibold rounded-full transition-colors cursor-pointer ${
                          currentStatus === "ABSENT"
                            ? "bg-red-600 text-white shadow-sm"
                            : "bg-gray-200 text-gray-700 hover:bg-red-100"
                        }`}
                      >
                        {t("absent")}
                      </button>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="text-center py-8 px-4 rounded-lg border border-dashed border-gray-300 bg-gray-50/70">
                <p className="text-sm text-gray-500">
                  {t("noParticipantsMatchingSearch", { query: searchQuery.trim() })}
                </p>
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="mt-2 text-xs font-semibold text-primary hover:underline cursor-pointer"
                >
                  {tCommon("clearSearch")}
                </button>
              </div>
            )}
          </div>
        </>
      ) : (
        <p className="text-sm text-gray-500 text-center py-8">{t("noParticipantsAdded")}</p>
      )}

      <div className="mt-5 pt-3 border-t border-gray-200 flex justify-end">
        <SubmitButton disabled={activeParticipants.length === 0} />
      </div>
    </form>
  );
};

export default WorkshopAttendanceForm;
