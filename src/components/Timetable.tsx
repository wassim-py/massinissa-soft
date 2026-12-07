"use client";

import { Lesson, Class, Teacher, Classroom } from "@prisma/client";
import React, { useState, useEffect, useMemo, startTransition } from "react";
import dynamic from "next/dynamic";
import Image from "next/image";
import LessonDetailModal from "./LessonDetailModal";
import Link from "next/link";
import { useTranslations, useLocale } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { getFormRelatedDataAction } from "@/lib/formRelatedDataAction";
import {
  computeFreeIntervalsForAbsentLesson,
  type TimeInterval,
} from "@/lib/lessonConflicts";
import { Clock, User, School, Building2, ClipboardList, UserX, DoorOpen } from "lucide-react";

const LessonForm = dynamic(() => import("./forms/LessonForm"));

export type Day = "SATURDAY" | "SUNDAY" | "MONDAY" | "TUESDAY" | "WEDNESDAY" | "THURSDAY" | "FRIDAY";

export type TimetableLesson = {
  id: number;
  name: string;
  day: Day;
  startTime: Date | string;
  endTime: Date | string;
  startsAt: Date | string;
  endsAt: Date | string;
  instanceDate?: string;
  classId?: number;
  teacherId?: string;
  classroomId?: number | null;
  branchId: number;
  branchName?: string;
  isExtra?: boolean;
  isCatchUp?: boolean;
  isFree?: boolean;
  isFormation?: boolean;
  isWorkshop?: boolean;
  isTeacherAbsent?: boolean;
  workshopId?: number;
  workshopSessionId?: number;
  extraFee?: number | null;
  subject?: { id?: number; name: string } | null;
  class?: { id?: number; name: string } | null;
  teacher?: { id?: string; name: string; surname?: string } | null;
  classroom?: { id?: number; name: string } | null;
  forChildren?: string[];
  level?: { id?: number; name?: string } | null;
};

const daysOfWeek: Day[] = [
  "SATURDAY", "SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY",
];

const DEFAULT_TIME_SLOTS = [
  "08:00", "09:00", "10:00", "11:00", "12:00", 
  "13:00", "14:00", "15:00", "16:00", "17:00",
  "18:00", "19:00", "20:00"
];

const ALGIERS_HOUR_FMT = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  hour12: false,
  timeZone: "Africa/Algiers",
});

const ALGIERS_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Algiers",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const ALGIERS_WEEKDAY_FMT = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  timeZone: "Africa/Algiers",
});

const ALGIERS_TIME_FMT = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: "Africa/Algiers",
});

const getLessonHourInAlgiers = (startsAt: Date | string): string => {
  try {
    const d = new Date(startsAt);
    if (isNaN(d.getTime())) return "08";
    return ALGIERS_HOUR_FMT.format(d);
  } catch {
    return "08";
  }
};

const getAlgiersDateString = (date: Date | string): string => {
  try {
    const d = new Date(date);
    if (isNaN(d.getTime())) return "";
    return ALGIERS_DATE_FMT.format(d);
  } catch {
    return "";
  }
};

const getTodayInAlgiers = (): Day => {
  try {
    const dayStr = ALGIERS_WEEKDAY_FMT.format(new Date()).toUpperCase() as Day;
    return daysOfWeek.includes(dayStr) ? dayStr : "SATURDAY";
  } catch {
    return "SATURDAY";
  }
};

const formatLessonTimeInAlgiers = (date: Date | string): string => {
  try {
    const d = new Date(date);
    if (isNaN(d.getTime())) return "--:--";
    return ALGIERS_TIME_FMT.format(d);
  } catch {
    return "--:--";
  }
};

const Timetable = ({
  lessons = [],
  actions = {},
  relatedDataForForms,
  userRole,
  isCurrentWeek = true,
  currentWeekRange,
  dayDates,
  userBranchIds,
  isOwner,
  currentUserId,
  classroomOccupancyLessons,
}: {
  lessons: TimetableLesson[];
  actions: { [key: number]: React.JSX.Element };
  relatedDataForForms: any;
  userRole: string;
  isCurrentWeek?: boolean;
  currentWeekRange?: { start: Date; end: Date; offset: number };
  dayDates?: Record<string, string>;
  userBranchIds?: number[];
  isOwner?: boolean;
  currentUserId?: string;
  classroomOccupancyLessons?: Array<{
    id: number;
    classroomId?: number | null;
    startsAt: Date | string;
    endsAt: Date | string;
    instanceDate?: string;
    isTeacherAbsent?: boolean | null;
  }>;
}) => {
  const t = useTranslations("lessons");
  const tCommon = useTranslations("common");
  const tModals = useTranslations("modals");
  const locale = useLocale();
  const router = useRouter();
  const [absenceOverrides, setAbsenceOverrides] = useState<Record<string, boolean>>({});
  const [selectedLessonActionId, setSelectedLessonActionId] = useState<number | null>(null);
  const [emptyRoomDraft, setEmptyRoomDraft] = useState<any | null>(null);
  const [quickScheduleRelatedData, setQuickScheduleRelatedData] = useState<any | null>(null);
  const [quickScheduleLoading, setQuickScheduleLoading] = useState(false);

  useEffect(() => {
    setAbsenceOverrides({});
  }, [lessons]);

  const getDayDateStr = (day: Day): string => {
    if (dayDates && dayDates[day]) {
      return dayDates[day];
    }
    if (currentWeekRange?.start) {
      const idx = daysOfWeek.indexOf(day);
      if (idx >= 0) {
        const d = new Date(currentWeekRange.start);
        d.setDate(d.getDate() + idx);
        return getAlgiersDateString(d);
      }
    }
    return "";
  };

  const formatDayDateBadge = (dateStr: string): string => {
    if (!dateStr) return "";
    try {
      const d = new Date(`${dateStr}T12:00:00+01:00`);
      if (isNaN(d.getTime())) return dateStr;
      return d.toLocaleDateString(locale === "ar" ? "ar-DZ" : "fr-FR", {
        day: "2-digit",
        month: "short",
        timeZone: "Africa/Algiers",
      });
    } catch {
      return dateStr;
    }
  };

  const enrichedLessons = useMemo(() => {
    const raw = Array.isArray(lessons) ? lessons : [];
    return raw.map((l) => {
      const lessonDay = l.day && daysOfWeek.includes(l.day) ? l.day : undefined;
      const resolvedDate = l.instanceDate || (lessonDay ? getDayDateStr(lessonDay) : "") || getAlgiersDateString(l.startsAt);
      const overrideKey = `${l.id}_${resolvedDate}`;
      return {
        ...l,
        instanceDate: resolvedDate,
        isTeacherAbsent:
          absenceOverrides[overrideKey] !== undefined
            ? absenceOverrides[overrideKey]
            : Boolean(l.isTeacherAbsent),
      };
    });
  }, [lessons, absenceOverrides, dayDates, currentWeekRange]);

  const handleLessonUpdated = (
    lessonId: number,
    isTeacherAbsent: boolean,
    dateStr?: string,
    originalLessonId?: number
  ) => {
    const resolvedDate = dateStr || selectedLesson?.instanceDate || "";
    setAbsenceOverrides((prev) => {
      const next = { ...prev, [`${lessonId}_${resolvedDate}`]: isTeacherAbsent };
      if (originalLessonId && originalLessonId !== lessonId) {
        next[`${originalLessonId}_${resolvedDate}`] = isTeacherAbsent;
      }
      if (selectedLessonActionId && selectedLessonActionId !== lessonId) {
        next[`${selectedLessonActionId}_${resolvedDate}`] = isTeacherAbsent;
      }
      return next;
    });
    setSelectedLesson((prev) =>
      prev && (prev.id === lessonId || prev.id === originalLessonId || prev.instanceDate === dateStr)
        ? { ...prev, id: lessonId, isTeacherAbsent }
        : prev
    );
    startTransition(() => {
      router.refresh();
    });
  };

  const occupancyLessons = useMemo(() => {
    const map = new Map<
      string,
      {
        id: number;
        classroomId?: number | null;
        startsAt: Date | string;
        endsAt: Date | string;
        instanceDate?: string;
        isTeacherAbsent?: boolean | null;
      }
    >();
    if (Array.isArray(classroomOccupancyLessons)) {
      for (const item of classroomOccupancyLessons) {
        const dStr = item.instanceDate || getAlgiersDateString(item.startsAt);
        map.set(`${item.id}_${dStr}`, { ...item, instanceDate: dStr });
      }
    }
    for (const item of enrichedLessons) {
      const dStr = item.instanceDate || getAlgiersDateString(item.startsAt);
      map.set(`${item.id}_${dStr}`, {
        id: item.id,
        classroomId: item.classroomId ?? item.classroom?.id ?? null,
        startsAt: item.startsAt,
        endsAt: item.endsAt,
        instanceDate: dStr,
        isTeacherAbsent: item.isTeacherAbsent,
      });
    }
    return Array.from(map.values());
  }, [classroomOccupancyLessons, enrichedLessons]);

  const getFreeIntervalsForLesson = (
    lesson: TimetableLesson,
    assumeAbsent = false
  ): TimeInterval[] => {
    const classroomId = lesson.classroomId ?? lesson.classroom?.id ?? null;
    if (!classroomId) return [];
    return computeFreeIntervalsForAbsentLesson({
      absentLesson: {
        id: lesson.id,
        classroomId,
        startsAt: lesson.startsAt,
        endsAt: lesson.endsAt,
        instanceDate: lesson.instanceDate,
        isTeacherAbsent: assumeAbsent ? true : lesson.isTeacherAbsent,
      },
      otherLessons: occupancyLessons,
    });
  };

  const getDayTranslation = (day: Day) => {
    const keyMap: Record<Day, string> = {
      SATURDAY: "days.saturday",
      SUNDAY: "days.sunday",
      MONDAY: "days.monday",
      TUESDAY: "days.tuesday",
      WEDNESDAY: "days.wednesday",
      THURSDAY: "days.thursday",
      FRIDAY: "days.friday",
    };
    return t(keyMap[day] as any);
  };

  const today = getTodayInAlgiers();

  const timeSlots = useMemo(() => {
    const slotSet = new Set(DEFAULT_TIME_SLOTS);
    enrichedLessons.forEach((lesson) => {
      const hourStr = getLessonHourInAlgiers(lesson.startsAt);
      if (hourStr) {
        slotSet.add(`${hourStr}:00`);
      }
    });
    return Array.from(slotSet).sort((a, b) => a.localeCompare(b));
  }, [enrichedLessons]);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedLesson, setSelectedLesson] = useState<TimetableLesson | null>(null);
  const [selectedDay, setSelectedDay] = useState<Day>(
    daysOfWeek.includes(today) ? today : "SATURDAY"
  );
  const [mobileMode, setMobileMode] = useState<"day" | "week">("day");

  const getTakeAttendanceHref = (lesson: TimetableLesson): string => {
    if (lesson.isWorkshop) {
      const wsId = lesson.workshopSessionId || Math.abs(lesson.id);
      return `/list/workshops/${lesson.workshopId}?session=${wsId}`;
    }
    const lessonDay = getLessonDay(lesson);
    const dateStr =
      lesson.instanceDate ||
      getDayDateStr(lessonDay) ||
      (isLessonToday(lesson)
        ? getAlgiersDateString(new Date())
        : getAlgiersDateString(lesson.startsAt));
    return dateStr
      ? `/list/attendance/take/${lesson.id}?date=${encodeURIComponent(dateStr)}`
      : `/list/attendance/take/${lesson.id}`;
  };

  const isLessonToday = (lesson: TimetableLesson): boolean => {
    const nowDateStr = getAlgiersDateString(new Date());
    const lessonDateStr = lesson.instanceDate || getAlgiersDateString(lesson.startsAt);

    if (nowDateStr && lessonDateStr) {
      return nowDateStr === lessonDateStr;
    }

    if (!isCurrentWeek) return false;

    const isOneOff = Boolean(
      lesson.isExtra ||
      lesson.isCatchUp ||
      lesson.isFree ||
      lesson.isWorkshop
    );

    if (!isOneOff) {
      const todayDayName = getTodayInAlgiers();
      if (getLessonDay(lesson) === todayDayName) {
        return true;
      }
    }

    return false;
  };

  const canUserTakeAttendance = (lesson: TimetableLesson): boolean => {
    if (isOwner) return true;
    if (userRole === "teacher") {
      return Boolean(currentUserId && lesson.teacherId === currentUserId);
    }
    const lessonBranchId = lesson.branchId || (lesson.classroom as any)?.branchId;
    if (!lessonBranchId) return false;
    if (userBranchIds && userBranchIds.length > 0) {
      return userBranchIds.includes(lessonBranchId);
    }
    return false;
  };

  const handleCloseModal = () => {
    setIsModalOpen(false);
    setSelectedLesson(null);
    setSelectedLessonActionId(null);
  };

  const handleLessonClick = (lesson: TimetableLesson) => {
    setSelectedLesson(lesson);
    setSelectedLessonActionId(lesson.id);
    setIsModalOpen(true);
  };

  const handleScheduleInEmptyRoom = (lesson: TimetableLesson, freeInterval: TimeInterval) => {
    const lessonDay = getLessonDay(lesson);
    const dateStr =
      lesson.instanceDate ||
      getDayDateStr(lessonDay) ||
      getAlgiersDateString(lesson.startsAt);
    const roomId = lesson.classroom?.id || lesson.classroomId;
    const roomBranchId = (lesson.classroom as any)?.branchId || lesson.branchId;

    const draft = {
      classroomId: roomId,
      branchId: roomBranchId,
      day: lessonDay,
      date: dateStr,
      startTime: new Date(freeInterval.startMs),
      endTime: new Date(freeInterval.endMs),
      startsAt: new Date(freeInterval.startMs),
      endsAt: new Date(freeInterval.endMs),
      isExtra: true,
      isCatchUp: false,
      isFree: false,
      fromAbsentClassroom: {
        roomName: lesson.classroom?.name || "",
        dateStr,
        timeRange: `${freeInterval.startTime} - ${freeInterval.endTime}`,
      },
    };

    handleCloseModal();
    setEmptyRoomDraft(draft);

    const hasFullRelatedData = Boolean(
      Array.isArray(relatedDataForForms?.branches) &&
        relatedDataForForms.branches.length > 0 &&
        Array.isArray(relatedDataForForms?.classes) &&
        relatedDataForForms.classes.length > 0 &&
        Array.isArray(relatedDataForForms?.classrooms) &&
        relatedDataForForms.classrooms.length > 0
    );

    if (hasFullRelatedData) {
      setQuickScheduleRelatedData(relatedDataForForms);
      setQuickScheduleLoading(false);
    } else {
      setQuickScheduleRelatedData(null);
      setQuickScheduleLoading(true);
      getFormRelatedDataAction({ table: "lesson", type: "create" })
        .then((res) => {
          setQuickScheduleRelatedData(res.relatedData || {});
        })
        .catch(() => {
          setQuickScheduleRelatedData(relatedDataForForms || {});
        })
        .finally(() => {
          setQuickScheduleLoading(false);
        });
    }
  };

  useEffect(() => {
    if (selectedLesson && !enrichedLessons.find(l => l.id === selectedLesson.id || (l.classId === selectedLesson.classId && l.instanceDate === selectedLesson.instanceDate))) {
      handleCloseModal();
    }
  }, [enrichedLessons, selectedLesson]);

  const getLessonDay = (lesson: TimetableLesson): Day => {
    if (lesson.day && daysOfWeek.includes(lesson.day)) {
      return lesson.day;
    }
    try {
      const dayName = new Intl.DateTimeFormat("en-US", {
        weekday: "long",
        timeZone: "Africa/Algiers",
      }).format(new Date(lesson.startsAt)).toUpperCase() as Day;
      return daysOfWeek.includes(dayName) ? dayName : "SATURDAY";
    } catch {
      return "SATURDAY";
    }
  };

  const findLessonsForSlot = (day: Day, time: string): TimetableLesson[] => {
    return enrichedLessons.filter((lesson) => {
      const lessonHour = getLessonHourInAlgiers(lesson.startsAt);
      const lessonTime = `${lessonHour}:00`;
      return getLessonDay(lesson) === day && lessonTime === time;
    });
  };

  const getLessonCardStyle = (lesson: TimetableLesson, isClickable: boolean) => {
    if (lesson.isTeacherAbsent) {
      return `bg-rose-50/90 border-2 border-rose-500 text-rose-950 p-2 rounded-md text-xs flex flex-col justify-between w-full shadow-xs ${
        isClickable ? 'hover:bg-rose-100 hover:border-rose-600 transition-all cursor-pointer' : 'cursor-default'
      }`;
    }
    if (lesson.isWorkshop) {
      return `bg-rose-50 border-2 border-rose-500 text-rose-950 p-2 rounded-md text-xs flex flex-col justify-between w-full shadow-xs ${
        isClickable ? 'hover:bg-rose-100 hover:border-rose-600 transition-all cursor-pointer' : 'cursor-default'
      }`;
    }
    if (lesson.isFormation) {
      return `bg-teal-50 border-2 border-teal-500 text-teal-950 p-2 rounded-md text-xs flex flex-col justify-between w-full shadow-xs ${
        isClickable ? 'hover:bg-teal-100 hover:border-teal-600 transition-all cursor-pointer' : 'cursor-default'
      }`;
    }
    if (lesson.isFree) {
      return `bg-emerald-50 border-2 border-emerald-500 text-emerald-950 p-2 rounded-md text-xs flex flex-col justify-between w-full shadow-xs ${
        isClickable ? 'hover:bg-emerald-100 hover:border-emerald-600 transition-all cursor-pointer' : 'cursor-default'
      }`;
    }
    if (lesson.isExtra) {
      return `bg-purple-50 border-2 border-purple-500 text-purple-950 p-2 rounded-md text-xs flex flex-col justify-between w-full shadow-xs ${
        isClickable ? 'hover:bg-purple-100 hover:border-purple-600 transition-all cursor-pointer' : 'cursor-default'
      }`;
    }
    if (lesson.isCatchUp) {
      return `bg-amber-50 border-2 border-amber-500 text-amber-950 p-2 rounded-md text-xs flex flex-col justify-between w-full shadow-xs ${
        isClickable ? 'hover:bg-amber-100 hover:border-amber-600 transition-all cursor-pointer' : 'cursor-default'
      }`;
    }
    return `bg-blue-50 border border-blue-300 text-blue-950 p-2 rounded-md text-xs flex flex-col justify-between w-full shadow-xs ${
      isClickable ? 'hover:bg-blue-100 hover:border-blue-400 transition-all cursor-pointer' : 'cursor-default'
    }`;
  };

  return (
    <div className="bg-white p-3 sm:p-4 rounded-xl shadow-sm border border-gray-100 max-w-full overflow-hidden">
      {/* Legend */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4 p-2.5 bg-gray-50 rounded-lg border border-gray-200 text-xs">
        <span className="font-semibold text-gray-700">{t("legendTitle")}</span>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded bg-blue-100 border border-blue-400 inline-block"></span>
            <span className="text-blue-950 font-medium">{t("legend.regular")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded bg-purple-100 border-2 border-purple-500 inline-block"></span>
            <span className="text-purple-950 font-medium">{t("legend.extra")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded bg-amber-100 border-2 border-amber-500 inline-block"></span>
            <span className="text-amber-950 font-medium">{t("legend.catchUp")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded bg-emerald-100 border-2 border-emerald-500 inline-block"></span>
            <span className="text-emerald-950 font-medium">{t("legend.free")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded bg-teal-100 border-2 border-teal-500 inline-block"></span>
            <span className="text-teal-950 font-medium">{t("legend.formation")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded bg-rose-100 border-2 border-rose-500 inline-block"></span>
            <span className="text-rose-950 font-medium">{t("legend.workshop")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded bg-rose-200 border-2 border-rose-600 inline-block"></span>
            <span className="text-rose-950 font-medium">{t("legend.teacherAbsent")}</span>
          </div>
        </div>
      </div>

      {/* Mobile Controls & Day Selector */}
      <div className="md:hidden mb-4 space-y-3">
        {/* Toggle Day Agenda vs Full Week Grid */}
        <div className="flex items-center justify-between gap-2 border-b border-gray-100 pb-2">
          <span className="text-xs font-semibold text-gray-700">{t("displayMode")}</span>
          <div className="flex items-center gap-1 bg-gray-100 p-1 rounded-lg">
            <button
              type="button"
              onClick={() => setMobileMode("day")}
              className={`px-3 py-1 rounded text-xs font-semibold transition-colors ${
                mobileMode === "day"
                  ? "bg-blue-600 text-white shadow-xs"
                  : "text-gray-600 hover:text-gray-900"
              }`}
            >
              {t("viewByDay")}
            </button>
            <button
              type="button"
              onClick={() => setMobileMode("week")}
              className={`px-3 py-1 rounded text-xs font-semibold transition-colors ${
                mobileMode === "week"
                  ? "bg-blue-600 text-white shadow-xs"
                  : "text-gray-600 hover:text-gray-900"
              }`}
            >
              {t("viewByWeek")}
            </button>
          </div>
        </div>

        {/* Day Tabs */}
        {mobileMode === "day" && (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {daysOfWeek.map((day) => {
              const count = enrichedLessons.filter((l) => getLessonDay(l) === day).length;
              const isSelected = selectedDay === day;
              const isCurrent = isCurrentWeek && day === today;
              const dayDateBadge = formatDayDateBadge(getDayDateStr(day));
              return (
                <button
                  key={day}
                  type="button"
                  onClick={() => setSelectedDay(day)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-bold shrink-0 transition-all flex flex-col items-center min-w-[65px] ${
                    isSelected
                      ? "bg-blue-600 text-white shadow-sm ring-2 ring-blue-600 ring-offset-1"
                      : isCurrent
                      ? "bg-blue-50 text-blue-800 border border-blue-200"
                      : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                  }`}
                >
                  <span>{getDayTranslation(day)}</span>
                  {dayDateBadge && (
                    <span
                      className={`text-[10px] font-medium ${
                        isSelected ? "text-blue-100" : "text-gray-600"
                      }`}
                    >
                      {dayDateBadge}
                    </span>
                  )}
                  <span
                    className={`text-[10px] mt-0.5 ${
                      isSelected ? "text-blue-100" : "text-gray-500"
                    }`}
                  >
                    {t("lessonsCount", { count })}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Selected Day Agenda Cards */}
        {mobileMode === "day" && (
          <div className="space-y-2.5 pt-1">
            {(() => {
              const dayLessons = enrichedLessons
                .filter((l) => getLessonDay(l) === selectedDay)
                .sort(
                  (a, b) =>
                    new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime()
                );

              if (dayLessons.length === 0) {
                return (
                  <div className="text-center py-8 bg-gray-50 rounded-xl border border-gray-200 text-gray-500 text-xs">
                    {t("noLessonsDay", { day: getDayTranslation(selectedDay) })}
                  </div>
                );
              }

              return dayLessons.map((lesson) => {
                const formattedStart = formatLessonTimeInAlgiers(lesson.startsAt);
                const formattedEnd = formatLessonTimeInAlgiers(lesson.endsAt);
                const isClickable = userRole === "admin" || userRole === "owner" || userRole === "teacher";
                const clickHandler = isClickable ? () => handleLessonClick(lesson) : undefined;

                return (
                  <div
                    key={`${lesson.id}_${lesson.instanceDate || ""}`}
                    onClick={clickHandler}
                    className={`p-3 rounded-xl border space-y-2 transition-all ${
                      lesson.isTeacherAbsent
                        ? "bg-rose-50/90 border-2 border-rose-500 text-rose-950 shadow-xs"
                        : lesson.isWorkshop
                        ? "bg-rose-50/60 border-rose-300 text-rose-950"
                        : lesson.isFormation
                        ? "bg-teal-50/60 border-teal-300 text-teal-950"
                        : lesson.isFree
                        ? "bg-emerald-50/60 border-emerald-300 text-emerald-950"
                        : lesson.isExtra
                        ? "bg-purple-50/60 border-purple-300 text-purple-950"
                        : lesson.isCatchUp
                        ? "bg-amber-50/60 border-amber-300 text-amber-950"
                        : "bg-blue-50/50 border-blue-200 text-blue-950"
                    } ${isClickable ? "cursor-pointer hover:shadow-xs active:scale-[0.99]" : ""}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h4 className="font-bold text-sm text-gray-900">
                          {lesson.subject?.name || lesson.class?.name || lesson.name}
                        </h4>
                        <p className="text-xs text-gray-600 mt-0.5">
                          {t("group")}:{" "}
                          <span className="font-semibold text-gray-800">
                            {lesson.class?.name || lesson.name}
                          </span>
                        </p>
                      </div>
                      {/* Lesson type badge */}
                      <div className="flex flex-wrap items-center gap-1 justify-end">
                        {lesson.isTeacherAbsent && (
                          <span className="bg-rose-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full shadow-xs flex items-center gap-1">
                            <UserX className="w-3 h-3" />
                            <span>{t("teacherAbsentBadge")}</span>
                          </span>
                        )}
                        {lesson.isTeacherAbsent && (lesson.classroom?.id || lesson.classroomId) && (
                          getFreeIntervalsForLesson(lesson).length > 0 ? (
                            <span className="bg-emerald-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full shadow-xs flex items-center gap-1">
                              <DoorOpen className="w-3 h-3" />
                              <span>{t("classroomFreeBadge")}</span>
                            </span>
                          ) : (
                            <span className="bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-bold px-2 py-0.5 rounded-full">
                              {t("classroomRebookedBadge")}
                            </span>
                          )
                        )}
                        {lesson.isWorkshop && (
                          <span className="bg-rose-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full shadow-xs">
                            {t("workshopBadge")}
                          </span>
                        )}
                        {lesson.isFormation && (
                          <span className="bg-teal-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full shadow-xs">
                            {t("formationBadge")}
                          </span>
                        )}
                        {lesson.isFree && (
                          <span className="bg-emerald-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full shadow-xs">
                            {t("freeBadge")}
                          </span>
                        )}
                        {lesson.isExtra && (
                          <span className="bg-purple-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full shadow-xs">
                            {t("extraBadge")}
                          </span>
                        )}
                        {lesson.isCatchUp && (
                          <span className="bg-amber-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full shadow-xs">
                            {t("catchUpBadge")}
                          </span>
                        )}
                        {!lesson.isTeacherAbsent && !lesson.isWorkshop && !lesson.isFormation && !lesson.isFree && !lesson.isExtra && !lesson.isCatchUp && (
                          <span className="bg-blue-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full shadow-xs">
                            {t("regularBadge")}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between text-xs text-gray-600 pt-1.5 border-t border-gray-200/60 font-medium gap-2">
                      <span className="flex items-center gap-1">
                        <Clock className="w-3 h-3 text-muted shrink-0" />
                        <span>{formattedStart} - {formattedEnd}</span>
                      </span>
                      <span className="flex items-center gap-1">
                        <User className="w-3 h-3 text-muted shrink-0" />
                        <span>{lesson.teacher?.surname ? `${lesson.teacher.surname} ${lesson.teacher.name}` : (lesson.teacher?.name || t("unspecified"))}</span>
                      </span>
                      <span className="flex items-center gap-1">
                        <School className="w-3 h-3 text-muted shrink-0" />
                        <span>{lesson.classroom?.name || t("noClassroom")}</span>
                      </span>
                      <span className="text-gray-700 font-semibold bg-gray-100 px-1.5 py-0.5 rounded text-[11px] inline-flex items-center gap-1">
                        <Building2 className="w-3 h-3 text-muted shrink-0" />
                        <span>{lesson.branchName || t("unspecified")}</span>
                      </span>
                    </div>

                    {/* Take Attendance button ONLY on today's lesson cards where user has branch permission */}
                    {isLessonToday(lesson) && canUserTakeAttendance(lesson) && (
                      <div className="pt-1.5">
                        <Link
                          href={getTakeAttendanceHref(lesson)}
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center justify-center gap-1.5 w-full bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-bold text-xs py-1.5 px-3 rounded-lg shadow-xs transition-colors"
                        >
                          <ClipboardList className="w-3.5 h-3.5" />
                          <span>{t("takeAttendance")}</span>
                        </Link>
                      </div>
                    )}

                    {isClickable && (
                      <div className="text-right pt-0.5">
                        <span className="text-[11px] text-blue-600 font-semibold">
                          {t("clickToEdit")}
                        </span>
                      </div>
                    )}
                  </div>
                );
              });
            })()}
          </div>
        )}
      </div>

      {/* Full Week Grid (reversed structure: days in first column, hours in first line) */}
      <div
        className={`overflow-x-auto pb-2 ${
          mobileMode === "day" ? "hidden md:block" : "block"
        }`}
      >
        <div style={{ minWidth: `${140 + timeSlots.length * 170}px` }}>
          {/* Header Row: Days Header in 1st cell, Time Slots in subsequent cells */}
          <div
            className="grid gap-0 border-t border-l border-gray-200 text-center font-bold text-sm bg-gray-50"
            style={{
              gridTemplateColumns: `minmax(120px, 140px) repeat(${timeSlots.length}, minmax(170px, 1fr))`,
            }}
          >
            <div className="p-2.5 border-b border-r border-gray-200 sticky start-0 z-20 bg-gray-100 font-bold text-xs text-gray-700 flex items-center justify-center uppercase tracking-wider shadow-xs">
              {t("dayLabel")}
            </div>
            {timeSlots.map((time) => (
              <div
                key={time}
                className="p-2.5 border-b border-r border-gray-200 font-bold text-xs text-gray-700 flex items-center justify-center bg-gray-50"
              >
                {time}
              </div>
            ))}
          </div>

          {/* Rows: One row per Day */}
          {daysOfWeek.map((day, idx) => {
            const isToday = isCurrentWeek && day === today;
            const dayDateBadge = formatDayDateBadge(getDayDateStr(day));
            const rowBgClass = idx % 2 === 0 ? "bg-white" : "bg-gray-50/40";
            return (
              <div
                key={day}
                className="grid gap-0 text-start"
                style={{
                  gridTemplateColumns: `minmax(120px, 140px) repeat(${timeSlots.length}, minmax(170px, 1fr))`,
                }}
              >
                {/* 1st Column: Day Label */}
                <div
                  className={`p-3 border-b border-l border-r border-gray-200 font-bold text-xs flex flex-col items-center justify-center sticky start-0 z-10 shadow-xs ${
                    isToday
                      ? "bg-blue-100 text-blue-900 ring-1 ring-blue-300"
                      : "bg-gray-50 text-gray-800"
                  }`}
                >
                  <span className="font-bold text-xs sm:text-sm text-center">
                    {getDayTranslation(day)}
                  </span>
                  {dayDateBadge && (
                    <span className="text-[11px] font-medium text-gray-600 mt-0.5">
                      {dayDateBadge}
                    </span>
                  )}
                  {isToday && (
                    <span className="text-[10px] font-bold text-blue-700 bg-blue-200/80 px-1.5 py-0.5 rounded-full mt-1">
                      {locale === "ar" ? "اليوم" : "Aujourd'hui"}
                    </span>
                  )}
                </div>

                {/* Hour slots for this day */}
                {timeSlots.map((time) => {
                  const lessonsInSlot = findLessonsForSlot(day, time);
                  return (
                    <div
                      key={`${day}-${time}`}
                      className={`p-1.5 border-b border-r border-gray-200 min-h-[110px] flex flex-col gap-1.5 relative ${rowBgClass}`}
                    >
                      {lessonsInSlot.map((lesson) => {
                        const formattedEndTime = formatLessonTimeInAlgiers(lesson.endsAt);
                        const formattedStartTime = formatLessonTimeInAlgiers(lesson.startsAt);

                        const isClickable = userRole === "admin" || userRole === "owner" || userRole === "teacher";
                        const clickHandler = isClickable ? () => handleLessonClick(lesson) : undefined;
                        const cardClassName = getLessonCardStyle(lesson, isClickable);

                        return (
                          <div
                            key={`${lesson.id}_${lesson.instanceDate || ""}`}
                            onClick={clickHandler}
                            className={cardClassName}
                          >
                            <div>
                              <div className="flex flex-wrap items-center gap-1 mb-1.5">
                                {lesson.isTeacherAbsent && (
                                  <span className="bg-rose-600 text-white font-bold text-[10px] px-1.5 py-0.5 rounded shadow-xs flex items-center gap-1">
                                    <UserX className="w-3 h-3" />
                                    <span>{t("teacherAbsentBadge")}</span>
                                  </span>
                                )}
                                {lesson.isTeacherAbsent && (lesson.classroom?.id || lesson.classroomId) && (
                                  getFreeIntervalsForLesson(lesson).length > 0 ? (
                                    <span className="bg-emerald-600 text-white font-bold text-[10px] px-1.5 py-0.5 rounded shadow-xs flex items-center gap-1">
                                      <DoorOpen className="w-3 h-3" />
                                      <span>{t("classroomFreeBadge")}</span>
                                    </span>
                                  ) : (
                                    <span className="bg-amber-100 text-amber-800 border border-amber-300 font-bold text-[10px] px-1.5 py-0.5 rounded">
                                      {t("classroomRebookedBadge")}
                                    </span>
                                  )
                                )}
                                {lesson.isWorkshop && (
                                  <span className="bg-rose-600 text-white font-bold text-[10px] px-1.5 py-0.5 rounded shadow-xs">
                                    {t("workshopBadge")}
                                  </span>
                                )}
                                {lesson.isFormation && (
                                  <span className="bg-teal-600 text-white font-bold text-[10px] px-1.5 py-0.5 rounded shadow-xs">
                                    {t("formationBadge")}
                                  </span>
                                )}
                                {lesson.isFree && (
                                  <span className="bg-emerald-600 text-white font-bold text-[10px] px-1.5 py-0.5 rounded shadow-xs">
                                    {t("freeBadge")}
                                  </span>
                                )}
                                {lesson.isExtra && (
                                  <span className="bg-purple-600 text-white font-bold text-[10px] px-1.5 py-0.5 rounded shadow-xs">
                                    {t("extraBadge")}
                                  </span>
                                )}
                                {lesson.isCatchUp && (
                                  <span className="bg-amber-600 text-white font-bold text-[10px] px-1.5 py-0.5 rounded shadow-xs">
                                    {t("catchUpBadge")}
                                  </span>
                                )}
                                {!lesson.isTeacherAbsent &&
                                  !lesson.isWorkshop &&
                                  !lesson.isFormation &&
                                  !lesson.isFree &&
                                  !lesson.isExtra &&
                                  !lesson.isCatchUp && (
                                    <span className="bg-blue-600 text-white font-medium text-[10px] px-1.5 py-0.5 rounded shadow-xs">
                                      {t("regularBadge")}
                                    </span>
                                  )}
                              </div>
                              <h4 className="font-bold text-xs">{lesson.class?.name || lesson.name}</h4>
                              {(userRole === "admin" ||
                                userRole === "owner" ||
                                userRole === "student" ||
                                userRole === "parent") && (
                                <p className="text-gray-600 italic text-[11px] mt-0.5">
                                  {lesson.teacher?.surname
                                    ? `${lesson.teacher.surname} ${lesson.teacher.name}`
                                    : lesson.teacher?.name}
                                </p>
                              )}
                              <div className="flex flex-col mt-2 gap-0.5">
                                <span className="font-semibold text-gray-800 text-[11px]">
                                  {lesson.classroom?.name || t("noClassroomAssigned")}
                                </span>
                                <span className="text-[10px] text-gray-700 font-medium bg-white/80 border border-gray-200/80 px-1 py-0.5 rounded inline-flex items-center gap-1 w-fit">
                                  <Building2 className="w-3 h-3 text-muted shrink-0" />
                                  <span>{lesson.branchName || t("unspecified")}</span>
                                </span>
                                <span className="text-[11px] text-gray-500 pt-0.5">
                                  {formattedStartTime} - {formattedEndTime}
                                </span>
                              </div>
                            </div>

                            {/* Take Attendance button ONLY on lesson cards for lessons happening TODAY where user has branch permission */}
                            {isLessonToday(lesson) && canUserTakeAttendance(lesson) && (
                              <div className="mt-2 pt-1 border-t border-gray-200/60">
                                <Link
                                  href={getTakeAttendanceHref(lesson)}
                                  onClick={(e) => e.stopPropagation()}
                                  className="inline-flex items-center justify-center gap-1 w-full bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-bold text-[10px] py-1 px-1.5 rounded shadow-xs transition-colors text-center"
                                >
                                  <ClipboardList className="w-3 h-3" />
                                  <span>{t("takeAttendance")}</span>
                                </Link>
                              </div>
                            )}

                            {userRole === "parent" && lesson.forChildren && (
                              <div className="mt-auto pt-1">
                                <p className="text-center text-xs font-semibold bg-green-200 text-green-800 rounded-full px-2 py-1">
                                  {t("forChildren", { names: lesson.forChildren.join(", ") })}
                                </p>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      {isModalOpen && selectedLesson && (
        <LessonDetailModal
          lesson={selectedLesson as any}
          onClose={handleCloseModal}
          actions={
            actions[selectedLesson.id] ??
            (selectedLessonActionId != null ? actions[selectedLessonActionId] : undefined)
          }
          relatedData={relatedDataForForms}
          isToday={isLessonToday(selectedLesson)}
          canManage={userRole === "admin" || userRole === "owner"}
          canTakeAttendance={canUserTakeAttendance(selectedLesson)}
          onLessonUpdated={handleLessonUpdated}
          freeIntervals={getFreeIntervalsForLesson(selectedLesson, true)}
          onScheduleInEmptyRoom={
            userRole === "admin" || userRole === "owner"
              ? (l, iv) => handleScheduleInEmptyRoom(l as TimetableLesson, iv)
              : undefined
          }
        />
      )}

      {emptyRoomDraft && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          dir={locale === "ar" ? "rtl" : "ltr"}
        >
          <div className="bg-surface p-6 rounded-xl border border-border shadow-xl relative w-[90%] md:w-[70%] lg:w-[60%] xl:w-[50%] 2xl:w-[40%] max-h-[90vh] overflow-y-auto">
            <button
              type="button"
              className="absolute top-4 end-4 cursor-pointer p-1.5 rounded-lg text-muted hover:text-gray-900 hover:bg-surface-subtle transition-colors"
              onClick={() => setEmptyRoomDraft(null)}
            >
              <Image src="/close.png" alt={tModals("close")} width={14} height={14} />
            </button>
            {quickScheduleLoading || !quickScheduleRelatedData ? (
              <div className="p-8 flex flex-col items-center justify-center gap-3 text-sm text-muted">
                <div className="w-7 h-7 rounded-full border-2 border-primary/30 border-t-primary animate-spin" />
                <span>{tCommon("loading")}</span>
              </div>
            ) : (
              <div className="p-2">
                <LessonForm
                  type="create"
                  data={emptyRoomDraft}
                  relatedData={quickScheduleRelatedData}
                  setOpen={(val) => {
                    const nextOpen =
                      typeof val === "function" ? val(Boolean(emptyRoomDraft)) : val;
                    if (!nextOpen) {
                      setEmptyRoomDraft(null);
                    }
                  }}
                />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default Timetable;
