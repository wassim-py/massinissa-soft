"use client";

import { Class, Lesson, Teacher, Classroom } from "@prisma/client";
import { useState, useEffect } from "react";
import Image from "next/image";
import Link from "next/link";
import { useTranslations, useLocale } from "next-intl";
import { ClipboardList, UserX, Lock, DoorOpen, CalendarPlus } from "lucide-react";
import TeacherAbsenceToggle from "./TeacherAbsenceToggle";
import type { TimeInterval } from "@/lib/lessonConflicts";

type TimetableLesson = {
  id: number;
  name?: string;
  class?: { id?: number; name?: string } | null;
  teacher?: { id?: string; name?: string; surname?: string } | null;
  classroom?: { id?: number; name?: string; branchId?: number } | null;
  classroomId?: number | null;
  subject?: { id?: number; name?: string } | null;
  branchId: number;
  branchName?: string;
  startsAt: Date | string;
  endsAt: Date | string;
  instanceDate?: string;
  isExtra?: boolean;
  isCatchUp?: boolean;
  isFree?: boolean;
  isFormation?: boolean;
  isWorkshop?: boolean;
  isTeacherAbsent?: boolean;
  workshopId?: number;
  workshopSessionId?: number;
  classId?: number;
  level?: { id?: number; name?: string } | null;
};

const getAlgiersDateStr = (date: Date | string): string => {
  try {
    const d = new Date(date);
    if (isNaN(d.getTime())) return "";
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Algiers",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  } catch {
    return "";
  }
};

const LessonDetailModal = ({
  lesson,
  onClose,
  actions,
  relatedData,
  isToday = false,
  canManage = true,
  canTakeAttendance = true,
  onLessonUpdated,
  freeIntervals,
  onScheduleInEmptyRoom,
}: {
  lesson: TimetableLesson;
  onClose: () => void;
  actions: React.ReactNode;
  relatedData: any;
  isToday?: boolean;
  canManage?: boolean;
  canTakeAttendance?: boolean;
  onLessonUpdated?: (
    lessonId: number,
    isTeacherAbsent: boolean,
    dateStr?: string,
    originalLessonId?: number
  ) => void;
  freeIntervals?: TimeInterval[];
  onScheduleInEmptyRoom?: (lesson: TimetableLesson, interval: TimeInterval) => void;
}) => {
  const t = useTranslations("lessons");
  const locale = useLocale();

  const [currentLessonId, setCurrentLessonId] = useState<number>(lesson.id);
  const [isTeacherAbsent, setIsTeacherAbsent] = useState<boolean>(Boolean(lesson.isTeacherAbsent));

  useEffect(() => {
    setCurrentLessonId(lesson.id);
    setIsTeacherAbsent(Boolean(lesson.isTeacherAbsent));
  }, [lesson.id, lesson.isTeacherAbsent]);

  const lessonDateStr =
    lesson.instanceDate ||
    (isToday ? getAlgiersDateStr(new Date()) : getAlgiersDateStr(lesson.startsAt));

  const dateToFormat = lessonDateStr
    ? new Date(`${lessonDateStr}T12:00:00+01:00`)
    : new Date(lesson.startsAt);

  const dayName = dateToFormat.toLocaleDateString(
    locale === "ar" ? "ar-DZ" : "fr-FR",
    {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "Africa/Algiers",
    }
  );

  const getTakeAttendanceHref = () => {
    if (lesson.isWorkshop) {
      const wsId = lesson.workshopSessionId || Math.abs(currentLessonId);
      return `/list/workshops/${lesson.workshopId}?session=${wsId}`;
    }
    return lessonDateStr
      ? `/list/attendance/take/${currentLessonId}?date=${encodeURIComponent(lessonDateStr)}`
      : `/list/attendance/take/${currentLessonId}`;
  };

  return (
    <div
      className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center font-sans p-4"
      dir={locale === "ar" ? "rtl" : "ltr"}
    >
      <div className="bg-white p-6 rounded-xl shadow-xl relative w-full max-w-lg mx-auto border border-border">
        <button
          onClick={onClose}
          className={`absolute top-4 ${
            locale === "ar" ? "left-4" : "right-4"
          } text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100 transition-colors`}
        >
          <Image src="/close.png" alt="close" width={16} height={16} />
        </button>

        <div className="border-b pb-3 mb-4 flex items-center justify-between gap-3">
          <h2 className="text-xl font-bold text-gray-900">
            {lesson.class?.name || lesson.name}
          </h2>
          {isTeacherAbsent && (
            <span className="inline-flex items-center gap-1.5 bg-rose-600 text-white text-xs px-2.5 py-1 rounded-full font-bold shadow-xs">
              <UserX className="w-3.5 h-3.5" />
              <span>{locale === "ar" ? "أستاذ غائب" : "Enseignant absent"}</span>
            </span>
          )}
        </div>

        <div className="space-y-3 text-sm">
          {/* Teacher Absence Toggler */}
          {!lesson.isWorkshop && lesson.id > 0 && (
            <TeacherAbsenceToggle
              lessonId={currentLessonId}
              isTeacherAbsent={isTeacherAbsent}
              dateStr={lessonDateStr || undefined}
              canManage={canManage}
              variant="modal"
              onOptimisticChange={setIsTeacherAbsent}
              onSuccess={(resolvedId, nextVal, dateStr) => {
                const prevId = currentLessonId;
                setCurrentLessonId(resolvedId);
                onLessonUpdated?.(resolvedId, nextVal, dateStr, prevId);
              }}
            />
          )}

          {/* Empty Classroom Status & Quick Schedule Action when teacher is absent */}
          {!lesson.isWorkshop && isTeacherAbsent && (lesson.classroom?.id || lesson.classroomId) && (
            (() => {
              const intervals = freeIntervals || [];
              const hasFreeSlot = intervals.length > 0;
              const primaryInterval = intervals[0];
              const freeRangeText = intervals
                .map((iv) => `${iv.startTime} - ${iv.endTime}`)
                .join(", ");
              const roomDisplayName = lesson.classroom?.name || t("room");

              if (hasFreeSlot && primaryInterval) {
                return (
                  <div className="p-3.5 rounded-xl border border-emerald-300 bg-emerald-50/90 text-emerald-950 space-y-2.5 shadow-2xs">
                    <div className="flex items-start gap-2.5">
                      <div className="w-8 h-8 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                        <DoorOpen className="w-4 h-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-bold text-emerald-950">
                            {t("classroomFreeTitle")}
                          </span>
                          <span className="bg-emerald-600 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full">
                            {t("classroomFreeBadge")}
                          </span>
                        </div>
                        <p className="text-[11px] text-emerald-900/90 mt-0.5 leading-snug">
                          {t("classroomFreeDesc", {
                            room: roomDisplayName,
                            time: freeRangeText,
                          })}
                        </p>
                      </div>
                    </div>
                    {canManage && onScheduleInEmptyRoom && (
                      <button
                        type="button"
                        onClick={() => onScheduleInEmptyRoom(lesson, primaryInterval)}
                        className="inline-flex items-center justify-center gap-1.5 w-full bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white text-xs font-bold py-2 px-3 rounded-lg shadow-xs transition-colors cursor-pointer"
                      >
                        <CalendarPlus className="w-4 h-4" />
                        <span>{t("scheduleInEmptyRoom")}</span>
                      </button>
                    )}
                  </div>
                );
              }

              return (
                <div className="p-3 rounded-xl border border-amber-200 bg-amber-50/80 text-amber-950 flex items-center gap-2.5 text-xs">
                  <DoorOpen className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>
                    {t("classroomRebookedDesc", { room: roomDisplayName })}
                  </span>
                </div>
              );
            })()
          )}

          <div className="flex justify-between">
            <span className="font-semibold text-gray-600">{t("teacher")}:</span>
            <span className="text-gray-800 font-medium">
              {(lesson.teacher?.surname ? `${lesson.teacher.surname} ${lesson.teacher.name}` : lesson.teacher?.name) || t("unspecified")}
            </span>
          </div>
          {lesson.level?.name && (
            <div className="flex justify-between">
              <span className="font-semibold text-gray-600">{t("level")}:</span>
              <span className="text-gray-800 font-medium">
                {lesson.level.name}
              </span>
            </div>
          )}
          {lesson.subject?.name && (
            <div className="flex justify-between">
              <span className="font-semibold text-gray-600">{t("subject")}:</span>
              <span className="text-gray-800 font-medium">
                {lesson.subject.name}
              </span>
            </div>
          )}
          <div className="flex justify-between">
            <span className="font-semibold text-gray-600">{t("branch")}:</span>
            <span className="text-gray-800 font-medium">
              {lesson.branchName || t("unspecified")}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="font-semibold text-gray-600">{t("dayLabel")}:</span>
            <span className="text-gray-800 font-medium">
              {dayName}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="font-semibold text-gray-600">{t("timeLabel")}:</span>
            <span className="text-gray-800 font-mono" dir="ltr">
              {new Date(lesson.startsAt).toLocaleTimeString("en-GB", {
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
                timeZone: "Africa/Algiers",
              })}{" "}
              -{" "}
              {new Date(lesson.endsAt).toLocaleTimeString("en-GB", {
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
                timeZone: "Africa/Algiers",
              })}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="font-semibold text-gray-600">{t("room")}:</span>
            <span className="text-gray-800">{lesson.classroom?.name || t("unspecified")}</span>
          </div>
          <div className="flex justify-between items-center">
            <span className="font-semibold text-gray-600">{t("lessonType")}</span>
            <div className="flex flex-wrap gap-1.5">
              {lesson.isWorkshop && (
                <span className="bg-rose-100 text-rose-800 text-xs px-2 py-0.5 rounded-full font-bold border border-rose-300">
                  {t("workshopBadge")}
                </span>
              )}
              {lesson.isFormation && (
                <span className="bg-teal-100 text-teal-800 text-xs px-2 py-0.5 rounded-full font-bold border border-teal-300">
                  {t("formationBadge")}
                </span>
              )}
              {lesson.isFree && (
                <span className="bg-emerald-100 text-emerald-800 text-xs px-2 py-0.5 rounded-full font-bold border border-emerald-300">
                  {t("legend.free")}
                </span>
              )}
              {lesson.isExtra && (
                <span className="bg-purple-100 text-purple-800 text-xs px-2 py-0.5 rounded-full font-bold border border-purple-300">
                  {t("legend.extra")}
                </span>
              )}
              {lesson.isCatchUp && (
                <span className="bg-amber-100 text-amber-800 text-xs px-2 py-0.5 rounded-full font-bold border border-amber-300">
                  {t("legend.catchUp")}
                </span>
              )}
              {!lesson.isWorkshop && !lesson.isFormation && !lesson.isFree && !lesson.isExtra && !lesson.isCatchUp && (
                <span className="bg-blue-100 text-blue-800 text-xs px-2 py-0.5 rounded-full font-medium border border-blue-300">
                  {t("legend.regular")}
                </span>
              )}
            </div>
          </div>
          {lesson.isFree && (
            <div className="p-2.5 bg-emerald-50 text-emerald-900 border border-emerald-200 rounded-md text-xs">
              {t("freeNote")}
            </div>
          )}
        </div>

        <div className="mt-6 pt-4 border-t border-border flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-1">
            {canTakeAttendance ? (
              <Link
                href={getTakeAttendanceHref()}
                className="inline-flex items-center gap-1.5 bg-primary hover:bg-primary-hover text-white text-xs font-bold py-2 px-3.5 rounded-lg shadow-xs transition-colors"
              >
                <ClipboardList className="w-4 h-4" />
                <span>{isToday ? t("takeAttendanceToday") : t("takeAttendance")}</span>
              </Link>
            ) : (
              <div className="inline-flex items-center gap-1.5 text-xs text-muted bg-surface-subtle border border-border/80 px-2.5 py-1.5 rounded-lg font-medium">
                <Lock className="w-3.5 h-3.5 text-muted-dark" />
                <span>
                  {locale === "ar"
                    ? `تسجيل الحضور متاح فقط لـ ${lesson.branchName || "فرع الحصة"}`
                    : `Prise de présence réservée à ${lesson.branchName || "ce siège"}`}
                </span>
              </div>
            )}
            {isTeacherAbsent && (
              <span className="text-[11px] text-rose-600 font-medium">
                {locale === "ar" ? "الأستاذ غائب - رصيد التلاميذ لن يُمس" : "Prof absent - crédits non débités"}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {actions}
          </div>
        </div>
      </div>
    </div>
  );
};

export default LessonDetailModal;
