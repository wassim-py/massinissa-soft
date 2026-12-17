import prisma from "@/lib/prisma";
import { auth } from "@/lib/auth";
import { Prisma } from "@prisma/client";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Sparkles } from "lucide-react";
import { getTranslations, getLocale } from "next-intl/server";
import { getAlgiersDateInfo, resolveRecurringLessonsForDate } from "@/lib/utils";
import { ACTIVE_CLASS_WHERE, isClassInactive, isLessonVisibleForClassStatus } from "@/lib/classStatus";

const TodaysSchedule = async ({ studentId }: { studentId?: string }) => {
  const { userId } = await auth();
  const t = await getTranslations("dashboard");
  const locale = await getLocale();

  const targetUserId = studentId || userId;

  if (!targetUserId) {
    return (
      <Card className="p-5 text-center">
        <p className="text-gray-500 text-sm">{t("userNotIdentified")}</p>
      </Card>
    );
  }

  const now = new Date();
  const todayInfo = getAlgiersDateInfo(now);
  const startOfDay = new Date(
    Date.UTC(todayInfo.year, todayInfo.month - 1, todayInfo.day, -1, 0, 0, 0)
  );
  const endOfDay = new Date(
    Date.UTC(todayInfo.year, todayInfo.month - 1, todayInfo.day, 22, 59, 59, 999)
  );

  const userCondition: Prisma.LessonWhereInput = studentId
    ? {
        class: {
          enrollments: {
            some: {
              studentId: studentId,
            },
          },
        },
      }
    : { teacherId: targetUserId };

  const [candidateLessons, todaysWorkshopSessions] = await Promise.all([
    prisma.lesson.findMany({
      where: {
        ...userCondition,
        OR: [
          {
            startsAt: {
              gte: startOfDay,
              lte: endOfDay,
            },
          },
          {
            isExtra: false,
            isCatchUp: false,
            isFree: false,
            isSingleOccurrence: false,
            class: ACTIVE_CLASS_WHERE,
          },
          {
            isSingleOccurrence: true,
            overridesDate: todayInfo.dateStr,
          },
        ],
      },
      include: {
        class: true,
        classroom: true,
        teacher: true,
      },
      orderBy: {
        startsAt: "asc",
      },
    }),
    prisma.workshopSession.findMany({
      where: {
        OR: [
          {
            startsAt: {
              gte: startOfDay,
              lte: endOfDay,
            },
          },
          {
            AND: [
              { startsAt: { lt: startOfDay } },
              { endsAt: { gt: startOfDay } },
            ],
          },
        ],
        workshop: studentId
          ? {
              participants: {
                some: {
                  studentId,
                  status: { notIn: ["SUSPENDED", "REFUNDED", "INACTIVE"] },
                },
              },
            }
          : {
              teacherId: targetUserId,
            },
      },
      include: {
        workshop: {
          include: {
            teacher: true,
            Branch: true,
          },
        },
      },
      orderBy: {
        startsAt: "asc",
      },
    }),
  ]);

  const todaysLessons = resolveRecurringLessonsForDate(
    candidateLessons.filter((l) => !isClassInactive(l.class)),
    now
  ).filter((l) => isLessonVisibleForClassStatus(l.endsAt, l.class));

  type ScheduleEntry = {
    key: string;
    startsAt: Date;
    endsAt: Date;
    title: string;
    roomOrBranch: string;
    teacherName: string;
    isWorkshop: boolean;
  };

  const scheduleEntries: ScheduleEntry[] = [
    ...todaysLessons.map((lesson) => ({
      key: `lesson-${lesson.id}`,
      startsAt: new Date(lesson.startsAt),
      endsAt: new Date(lesson.endsAt),
      title: lesson.class.name,
      roomOrBranch: lesson.classroom?.name || t("withoutRoom"),
      teacherName: lesson.teacher.name,
      isWorkshop: false,
    })),
    ...todaysWorkshopSessions.map((ws) => ({
      key: `ws-${ws.id}`,
      startsAt: new Date(ws.startsAt),
      endsAt: new Date(ws.endsAt),
      title: ws.workshop.title,
      roomOrBranch: ws.workshop.Branch?.name || t("withoutRoom"),
      teacherName: ws.workshop.teacher?.name || ws.workshop.guestTeacher || "—",
      isWorkshop: true,
    })),
  ].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());

  return (
    <Card className="p-6 h-full font-sans">
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-section-title font-bold text-gray-900">
          {t("todaysScheduleTitle")}
        </h1>
        <Badge variant="neutral" size="sm">
          {now.toLocaleDateString(locale === "ar" ? "ar-DZ" : "fr-DZ", {
            weekday: "long",
            day: "numeric",
            month: "short",
            timeZone: "Africa/Algiers",
          })}
        </Badge>
      </div>
      <div className="space-y-3">
        {scheduleEntries.length > 0 ? (
          scheduleEntries.map((entry) => {
            const startTime = entry.startsAt.toLocaleTimeString(
              "en-GB",
              { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Algiers" }
            );
            const endTime = entry.endsAt.toLocaleTimeString(
              "en-GB",
              { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Algiers" }
            );

            return (
              <div
                key={entry.key}
                className={`flex items-center gap-4 p-3 rounded-xl border ${
                  entry.isWorkshop
                    ? "bg-rose-50/40 border-rose-200/80"
                    : "bg-surface-subtle border-border"
                }`}
              >
                <div className="w-20 text-center">
                  <p className="font-bold text-gray-900 text-sm">{startTime}</p>
                  <p className="text-xs text-gray-500">{t("toTime", { time: endTime })}</p>
                </div>
                <div className="w-px bg-border self-stretch"></div>
                <div className="flex-grow">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-bold text-gray-900 text-sm">{entry.title}</p>
                    {entry.isWorkshop && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] leading-4 font-bold rounded-full bg-rose-100 text-rose-800 border border-rose-300">
                        <Sparkles className="w-3 h-3 shrink-0" />
                        <span>{t("workshopBadge")}</span>
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-4 text-xs text-gray-600 mt-1">
                    <span>
                      <strong className="text-gray-500">
                        {entry.isWorkshop
                          ? locale === "ar"
                            ? "الفرع"
                            : "Siège"
                          : t("room")}
                        :
                      </strong>{" "}
                      {entry.roomOrBranch}
                    </span>
                    {studentId && (
                      <>
                        <span>|</span>
                        <span>
                          <strong className="text-gray-500">{t("teacher")}:</strong>{" "}
                          {entry.teacherName}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        ) : (
          <div className="text-center py-10">
            <p className="text-gray-500 text-sm">{t("noLessonsToday")}</p>
          </div>
        )}
      </div>
    </Card>
  );
};

export default TodaysSchedule;
