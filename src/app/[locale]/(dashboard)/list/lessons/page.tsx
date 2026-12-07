import FormContainer from "@/components/FormContainer";
import TableSearch from "@/components/TableSearch";
import Timetable from "@/components/Timetable";
import TimetableFilters from "@/components/TimetableFilters";
import prisma from "@/lib/prisma";
import { Class, Teacher, Classroom, Prisma } from "@prisma/client";
import { Day } from "@/components/Timetable";
import { getAuthRole, getAuthSession, getActiveBranchId } from "@/lib/auth";
import BackButton from "@/components/BackButton";
import { Card, CardContent } from "@/components/ui/Card";
import { getTranslations, getLocale } from "next-intl/server";
import Link from "next/link";
import { getAlgiersWeekBounds, resolveRecurringLessonsForWeek, getAlgiersDateInfo } from "@/lib/utils";
import { ACTIVE_CLASS_WHERE, isLessonVisibleForClassStatus } from "@/lib/classStatus";

type TimetableLesson = {
  id: number;
  name: string;
  day: Day;
  startTime: Date | string;
  endTime: Date | string;
  startsAt: Date | string;
  endsAt: Date | string;
  instanceDate?: string;
  editScope?: "future" | "single";
  isSingleOccurrence?: boolean;
  isRetired?: boolean;
  classId?: number;
  teacherId?: string;
  classroomId?: number | null;
  branchId: number;
  branchName?: string;
  isExtra: boolean;
  isCatchUp: boolean;
  isFree: boolean;
  isFormation: boolean;
  isWorkshop: boolean;
  isTeacherAbsent?: boolean;
  workshopId?: number;
  workshopSessionId?: number;
  extraFee: number | null;
  subject: { id: number; name: string };
  class: Class | { id: number; name: string };
  teacher: Teacher | { id: string; name: string; surname: string };
  classroom: Classroom | { id: number; name: string } | null;
  forChildren?: string[];
  level?: { id: number; name: string } | null;
};

const dayNames: Day[] = [
  "SUNDAY",
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
];

const LessonListPage = async (props: {
  searchParams: Promise<{ [key: string]: string | undefined }>;
}) => {
  const searchParams = await props.searchParams;
  const role = await getAuthRole();
  const session = await getAuthSession();
  const activeBranchId = await getActiveBranchId();
  const canManage = session.isOwnerOrAdmin;
  const t = await getTranslations("lessons");
  const locale = await getLocale();

  const { search, levelId, subjectId, teacherId, classId, branchId, weekOffset } = searchParams;

  // Calculate Saturday-to-Friday week boundaries in Africa/Algiers based on weekOffset
  const offset = weekOffset ? parseInt(weekOffset, 10) : 0;
  const validOffset = isNaN(offset) ? 0 : offset;

  const weekBounds = getAlgiersWeekBounds(validOffset);
  const startOfWeek = weekBounds.startOfWeek;
  const endOfWeek = weekBounds.endOfWeek;

  let selectedBranchId: number | null = null;
  if (branchId && branchId !== "all") {
    const parsed = parseInt(branchId, 10);
    selectedBranchId = isNaN(parsed) ? null : parsed;
  } else if (branchId === "all") {
    selectedBranchId = null;
  } else if (!session.isOwner) {
    selectedBranchId = activeBranchId || null;
  }
  const selectedLevelId = levelId && levelId !== "all" ? parseInt(levelId, 10) : null;
  const selectedSubjectId = subjectId && subjectId !== "all" ? parseInt(subjectId, 10) : null;
  const selectedClassId = classId && classId !== "all" ? parseInt(classId, 10) : null;
  const selectedTeacherId = teacherId && teacherId !== "all" ? teacherId : null;

  let teachers: any[] = [];
  let classes: any[] = [];
  let classrooms: any[] = [];
  let branches: any[] = [];
  let levels: any[] = [];
  let subjects: any[] = [];
  let subjectSettings: any[] = [];

  try {
    const [rawTeachers, rawClasses, rawClassrooms, rawBranches, rawLevels, rawLanguages, rawSubjectSettings] =
      await Promise.all([
        prisma.teacher.findMany({
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        }),
        prisma.class.findMany({
          where: ACTIVE_CLASS_WHERE,
          select: { id: true, name: true, teacherId: true, branchId: true, levelId: true, formationLevelId: true },
          orderBy: { name: "asc" },
        }),
        prisma.classroom.findMany({
          select: { id: true, name: true, branchId: true },
          orderBy: { name: "asc" },
        }),
        prisma.branch.findMany({
          select: { id: true, name: true },
          orderBy: { id: "asc" },
        }),
        prisma.level.findMany({
          select: { id: true, name: true },
          orderBy: { id: "asc" },
        }),
        prisma.language.findMany({
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        }),
        prisma.setting.findMany({
          where: { id: { startsWith: "subject_teachers_" } },
        }),
      ]);

    teachers = Array.isArray(rawTeachers) ? rawTeachers.map((item) => ({ id: item.id, name: item.name, surname: "" })) : [];
    classes = Array.isArray(rawClasses) ? rawClasses : [];
    classrooms = Array.isArray(rawClassrooms) ? rawClassrooms : [];
    branches = Array.isArray(rawBranches) ? rawBranches : [];
    levels = Array.isArray(rawLevels) ? rawLevels : [];
    subjects = Array.isArray(rawLanguages) ? rawLanguages : [];
    subjectSettings = Array.isArray(rawSubjectSettings) ? rawSubjectSettings : [];
  } catch (e) {
    console.error("Error fetching related timetable data:", e);
  }

  const langMap = new Map<number, string>(subjects.map((s) => [s.id, s.name]));
  const teacherToSubjectsMap = new Map<string, Array<{ id: number; name: string }>>();
  let teacherIdsForSelectedSubject: string[] = [];

  for (const s of subjectSettings) {
    const subId = parseInt(s.id.replace("subject_teachers_", ""), 10);
    const subName = langMap.get(subId);
    if (!subName) continue;
    try {
      const list = JSON.parse(s.value);
      if (Array.isArray(list)) {
        for (const tId of list) {
          if (typeof tId === "string") {
            if (!teacherToSubjectsMap.has(tId)) {
              teacherToSubjectsMap.set(tId, []);
            }
            teacherToSubjectsMap.get(tId)!.push({ id: subId, name: subName });

            if (selectedSubjectId === subId) {
              teacherIdsForSelectedSubject.push(tId);
            }
          }
        }
      }
    } catch {}
  }

  let lessons: TimetableLesson[] = [];
  let classroomOccupancyLessons: Array<{
    id: number;
    classroomId: number | null;
    startsAt: Date | string;
    endsAt: Date | string;
    instanceDate: string;
    isTeacherAbsent: boolean;
  }> | undefined;

  try {
    const currentWeekStart = getAlgiersWeekBounds(0).startOfWeek;
    const weekStartDateStr = weekBounds.dayDates.SATURDAY;
    const weekEndDateStr = weekBounds.dayDates.FRIDAY;
    const whereConditions: Prisma.Sql[] = [
      // Fetch normal recurring lessons (regular and formation) active during the requested week
      // (respecting [recurrenceStartAt, recurrenceEndAt] and class pause/completion history),
      // plus dated lessons and single-occurrence overrides affecting this week.
      Prisma.sql`(
        (
          l."isExtra" = false AND l."isCatchUp" = false AND l."isFree" = false
          AND l."isSingleOccurrence" = false
          AND (l."recurrenceStartAt" IS NULL OR l."recurrenceStartAt" <= ${endOfWeek})
          AND (l."recurrenceEndAt" IS NULL OR l."recurrenceEndAt" >= ${startOfWeek})
          AND (
            ((c."isCompleted" = false OR c."isCompleted" IS NULL) AND (c."isPaused" = false OR c."isPaused" IS NULL))
            OR LEAST(COALESCE(c."pausedAt", 'infinity'::timestamp), COALESCE(c."completedAt", 'infinity'::timestamp)) >= ${startOfWeek}
            OR (c."pausedAt" IS NULL AND c."completedAt" IS NULL AND ${startOfWeek} < ${currentWeekStart})
          )
        )
        OR (l."startsAt" >= ${startOfWeek} AND l."startsAt" <= ${endOfWeek})
        OR (
          l."isSingleOccurrence" = true
          AND l."overridesDate" IS NOT NULL
          AND l."overridesDate" >= ${weekStartDateStr}
          AND l."overridesDate" <= ${weekEndDateStr}
        )
      )`,
    ];

    if (search) {
      whereConditions.push(
        Prisma.sql`(c.name ILIKE ${'%' + search + '%'} OR t.name ILIKE ${'%' + search + '%'} OR cr.name ILIKE ${'%' + search + '%'})`
      );
    }
    if (selectedTeacherId) {
      whereConditions.push(Prisma.sql`l."teacherId" = ${selectedTeacherId}`);
    }
    if (selectedClassId) {
      whereConditions.push(
        Prisma.sql`(l."classId" = ${selectedClassId} OR EXISTS (SELECT 1 FROM "LessonGroup" lg WHERE lg."lessonId" = l.id AND lg."classId" = ${selectedClassId}))`
      );
    }
    if (selectedBranchId) {
      whereConditions.push(
        Prisma.sql`(l."branchId" = ${selectedBranchId} OR c."branchId" = ${selectedBranchId} OR cr."branchId" = ${selectedBranchId} OR EXISTS (SELECT 1 FROM "LessonGroup" lg JOIN "Class" c_lg ON c_lg.id = lg."classId" WHERE lg."lessonId" = l.id AND c_lg."branchId" = ${selectedBranchId}))`
      );
    }
    if (selectedLevelId) {
      whereConditions.push(
        Prisma.sql`(c."levelId" = ${selectedLevelId} OR EXISTS (SELECT 1 FROM "LessonGroup" lg JOIN "Class" c_lg ON c_lg.id = lg."classId" WHERE lg."lessonId" = l.id AND c_lg."levelId" = ${selectedLevelId}))`
      );
    }
    if (selectedSubjectId) {
      const subjectOrConditions: Prisma.Sql[] = [];

      if (teacherIdsForSelectedSubject.length > 0) {
        subjectOrConditions.push(
          Prisma.sql`l."teacherId" IN (${Prisma.join(teacherIdsForSelectedSubject)})`
        );
      }

      subjectOrConditions.push(
        Prisma.sql`c."formationLevelId" IN (SELECT fl.id FROM "FormationLevel" fl WHERE fl."languageId" = ${selectedSubjectId})`
      );

      const selectedLangName = langMap.get(selectedSubjectId);
      if (selectedLangName) {
        subjectOrConditions.push(
          Prisma.sql`c.name ILIKE ${'%' + selectedLangName + '%'}`
        );
      }

      if (subjectOrConditions.length > 0) {
        whereConditions.push(
          Prisma.sql`(${Prisma.join(subjectOrConditions, " OR ")})`
        );
      } else {
        whereConditions.push(Prisma.sql`1=0`);
      }
    }

    const whereClause =
      whereConditions.length > 0
        ? Prisma.sql`WHERE ${Prisma.join(whereConditions, " AND ")}`
        : Prisma.empty;

    const rawLessons = await prisma.$queryRaw<any[]>`
      SELECT l.id, l."startsAt", l."endsAt", l."classId", l."teacherId", l."classroomId", l."branchId",
             l."isExtra", l."isCatchUp", l."isFree", l."extraFee", l."isTeacherAbsent",
             l."recurrenceStartAt", l."recurrenceEndAt", l."isSingleOccurrence", l."overridesDate", l."overridesSlotKey",
             c.name as "className", c."branchId" as "classBranchId", c."isFormation", c."isCompleted", c."completedAt", c."isPaused", c."pausedAt", c."levelId", lvl.name as "levelName",
             t.name as "teacherName", cr.name as "classroomName", cr."branchId" as "classroomBranchId", b.name as "branchName",
             fl."languageId" as "formationLanguageId", flLang.name as "formationLanguageName",
             (
               SELECT string_agg(c_grp.name, ' + ' ORDER BY c_grp.id ASC)
               FROM "LessonGroup" lg_all
               JOIN "Class" c_grp ON c_grp.id = lg_all."classId"
               WHERE lg_all."lessonId" = l.id
             ) as "allClassNames",
             (
               SELECT COALESCE(array_agg(lg_sub."classId"), ARRAY[]::integer[])
               FROM "LessonGroup" lg_sub
               WHERE lg_sub."lessonId" = l.id AND lg_sub."classId" != l."classId"
             ) as "additionalClassIds"
      FROM "Lesson" l
      LEFT JOIN "Class" c ON c.id = l."classId"
      LEFT JOIN "Level" lvl ON lvl.id = c."levelId"
      LEFT JOIN "FormationLevel" fl ON fl.id = c."formationLevelId"
      LEFT JOIN "Language" flLang ON flLang.id = fl."languageId"
      LEFT JOIN "Teacher" t ON t.id = l."teacherId"
      LEFT JOIN "Classroom" cr ON cr.id = l."classroomId"
      LEFT JOIN "Branch" b ON b.id = l."branchId"
      ${whereClause}
      ORDER BY l."startsAt" ASC
    `;

    // DISPLAY RULE:
    // Regular and formation lessons display every week as fixed recurring schedule.
    // One-off lessons (extra, catch-up, free) display ONLY for the week they actually occur in.
    // Closed/paused/completed classes hide immediately for all slots ending after their pause/completion date,
    // while past recorded weeks before their pause/completion date remain visible when navigating backward.
    const displayedRawLessons = rawLessons.filter((r) => {
      const isOneOff = Boolean(r.isExtra || r.isCatchUp || r.isFree);
      if (isOneOff) {
        const lessonDate = new Date(r.startsAt);
        return lessonDate >= startOfWeek && lessonDate <= endOfWeek;
      }
      return true;
    });

    const resolvedWeekLessons = resolveRecurringLessonsForWeek(displayedRawLessons, weekBounds).filter((r) =>
      isLessonVisibleForClassStatus(r.endsAt, r, currentWeekStart)
    );

    const nowForStatus = new Date();
    lessons = resolvedWeekLessons.map((r) => {
      const d = new Date(r.startsAt);
      const day = new Intl.DateTimeFormat("en-US", {
        weekday: "long",
        timeZone: "Africa/Algiers",
      }).format(d).toUpperCase() as Day;

      const teacherSubs = r.teacherId ? teacherToSubjectsMap.get(r.teacherId) || [] : [];
      const resolvedSubject = r.formationLanguageName
        ? { id: r.formationLanguageId, name: r.formationLanguageName }
        : teacherSubs.length > 0
        ? teacherSubs[0]
        : { id: r.classId || 1, name: r.className || t("subject") };

      const groupDisplayName = r.allClassNames || r.className || t("group");
      const isRetired = Boolean(
        !r.isExtra &&
          !r.isCatchUp &&
          !r.isFree &&
          !r.isSingleOccurrence &&
          r.recurrenceEndAt &&
          new Date(r.recurrenceEndAt).getTime() <= nowForStatus.getTime()
      );

      return {
        id: r.id,
        name: groupDisplayName,
        day,
        startTime: r.startsAt,
        endTime: r.endsAt,
        startsAt: r.startsAt,
        endsAt: r.endsAt,
        instanceDate: r.instanceDate,
        editScope: validOffset < 0 || Boolean(r.isSingleOccurrence) ? ("single" as const) : ("future" as const),
        isSingleOccurrence: Boolean(r.isSingleOccurrence),
        isRetired,
        classId: r.classId,
        teacherId: r.teacherId,
        classroomId: r.classroomId,
        branchId: r.branchId,
        branchName: r.branchName || "",
        isExtra: Boolean(r.isExtra),
        isCatchUp: Boolean(r.isCatchUp),
        isFree: Boolean(r.isFree),
        isFormation: Boolean(r.isFormation),
        isWorkshop: false,
        isTeacherAbsent: Boolean(r.isTeacherAbsent),
        extraFee: r.extraFee != null ? Number(r.extraFee) : null,
        subject: resolvedSubject,
        class: { id: r.classId, name: groupDisplayName, branchId: r.classBranchId } as any,
        teacher: { id: r.teacherId, name: r.teacherName || t("teacher"), surname: "" } as any,
        classroom: r.classroomId
          ? ({ id: r.classroomId, name: r.classroomName || t("room"), branchId: r.classroomBranchId } as any)
          : null,
        level: r.levelId ? { id: r.levelId, name: r.levelName || "" } : null,
        additionalClassIds: Array.isArray(r.additionalClassIds) ? r.additionalClassIds : [],
        classBranchId: r.classBranchId,
        classroomBranchId: r.classroomBranchId,
      };
    });

    // Centralize Dawarat / Workshop sessions (§7.13)
    if (!selectedClassId && !selectedLevelId) {
      try {
        const wsWhereConditions: Prisma.Sql[] = [
          Prisma.sql`ws."startsAt" >= ${startOfWeek} AND ws."startsAt" <= ${endOfWeek}`,
        ];

        if (selectedBranchId) {
          wsWhereConditions.push(Prisma.sql`w."branchId" = ${selectedBranchId}`);
        }

        if (selectedTeacherId) {
          const selectedTeacherObj = teachers.find((th) => th.id === selectedTeacherId);
          if (selectedTeacherObj) {
            wsWhereConditions.push(
              Prisma.sql`(w."teacherId" = ${selectedTeacherId} OR (w."teacherId" IS NULL AND w."guestTeacher" ILIKE ${'%' + selectedTeacherObj.name + '%'}))`
            );
          } else {
            wsWhereConditions.push(Prisma.sql`1=0`);
          }
        }

        if (selectedSubjectId) {
          const selectedLangName = langMap.get(selectedSubjectId);
          if (selectedLangName) {
            wsWhereConditions.push(
              Prisma.sql`w.title ILIKE ${'%' + selectedLangName + '%'}`
            );
          } else {
            wsWhereConditions.push(Prisma.sql`1=0`);
          }
        }

        if (search) {
          wsWhereConditions.push(
            Prisma.sql`(w.title ILIKE ${'%' + search + '%'} OR w."guestTeacher" ILIKE ${'%' + search + '%'} OR wt.name ILIKE ${'%' + search + '%'})`
          );
        }

        const wsWhereClause =
          wsWhereConditions.length > 0
            ? Prisma.sql`WHERE ${Prisma.join(wsWhereConditions, " AND ")}`
            : Prisma.empty;

        const rawWorkshopSessions = await prisma.$queryRaw<any[]>`
          SELECT ws.id, ws."workshopId", ws."startsAt", ws."endsAt",
                 w.title as "workshopTitle", w."guestTeacher", w."teacherId", w."branchId",
                 wt.name as "teacherName",
                 b.name as "branchName"
          FROM "WorkshopSession" ws
          JOIN "Workshop" w ON w.id = ws."workshopId"
          LEFT JOIN "Teacher" wt ON wt.id = w."teacherId"
          LEFT JOIN "Branch" b ON b.id = w."branchId"
          ${wsWhereClause}
          ORDER BY ws."startsAt" ASC
        `;

        const safeWorkshopSessions = Array.isArray(rawWorkshopSessions) ? rawWorkshopSessions : [];
        const displayedWorkshopSessions = safeWorkshopSessions;

        const workshopLessons: TimetableLesson[] = displayedWorkshopSessions.map((ws) => {
          const d = new Date(ws.startsAt);
          const day = new Intl.DateTimeFormat("en-US", {
            weekday: "long",
            timeZone: "Africa/Algiers",
          }).format(d).toUpperCase() as Day;
          return {
            id: -ws.id, // Negative integer ID to avoid collision with Lesson table IDs
            name: ws.workshopTitle || t("workshopBadge"),
            day,
            startTime: ws.startsAt,
            endTime: ws.endsAt,
            startsAt: ws.startsAt,
            endsAt: ws.endsAt,
            classId: undefined,
            teacherId: ws.teacherId || undefined,
            classroomId: null,
            branchId: ws.branchId,
            branchName: ws.branchName || "",
            isExtra: false,
            isCatchUp: false,
            isFree: false,
            isFormation: false,
            isWorkshop: true,
            workshopId: ws.workshopId,
            workshopSessionId: ws.id,
            extraFee: null,
            subject: { id: 0, name: ws.workshopTitle || t("workshopBadge") },
            class: { id: 0, name: ws.workshopTitle || t("workshopBadge") } as any,
            teacher: { id: ws.teacherId || "", name: ws.teacherName || ws.guestTeacher || t("unspecified"), surname: "" } as any,
            classroom: null,
          };
        });

        lessons = [...lessons, ...workshopLessons].sort(
          (a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime()
        );
      } catch (wsErr) {
        console.error("Error fetching workshop sessions for timetable:", wsErr);
      }
    }

    // When filters narrow the visible lessons and at least one absent lesson is shown,
    // fetch unfiltered occupancy for those absent classrooms so "Salle libre" / "Salle réattribuée"
    // stays 100% accurate even when a replacement lesson belongs to a different teacher/group.
    const hasNarrowingFilter = Boolean(
      search || selectedTeacherId || selectedClassId || selectedLevelId || selectedSubjectId
    );
    const absentClassroomIds = Array.from(
      new Set(
        lessons
          .filter((l) => !l.isWorkshop && l.isTeacherAbsent && l.classroomId)
          .map((l) => Number(l.classroomId))
      )
    );
    if (hasNarrowingFilter && absentClassroomIds.length > 0) {
      try {
        const rawOccupancy = await prisma.$queryRaw<any[]>`
          SELECT l.id, l."classId", l."classroomId", l."startsAt", l."endsAt",
                 l."isExtra", l."isCatchUp", l."isFree", l."isTeacherAbsent",
                 l."recurrenceStartAt", l."recurrenceEndAt", l."isSingleOccurrence",
                 l."overridesDate", l."overridesSlotKey",
                 c."isCompleted", c."completedAt", c."isPaused", c."pausedAt"
          FROM "Lesson" l
          LEFT JOIN "Class" c ON c.id = l."classId"
          WHERE (
            l."classroomId" IN (${Prisma.join(absentClassroomIds)})
            OR (
              l."isSingleOccurrence" = true
              AND l."overridesDate" IS NOT NULL
              AND l."overridesDate" >= ${weekStartDateStr}
              AND l."overridesDate" <= ${weekEndDateStr}
            )
          )
            AND (
              (
                l."isExtra" = false AND l."isCatchUp" = false AND l."isFree" = false
                AND l."isSingleOccurrence" = false
                AND (l."recurrenceStartAt" IS NULL OR l."recurrenceStartAt" <= ${endOfWeek})
                AND (l."recurrenceEndAt" IS NULL OR l."recurrenceEndAt" >= ${startOfWeek})
              )
              OR (l."startsAt" >= ${startOfWeek} AND l."startsAt" <= ${endOfWeek})
              OR (l."isSingleOccurrence" = true AND l."overridesDate" >= ${weekStartDateStr} AND l."overridesDate" <= ${weekEndDateStr})
            )
        `;
        const resolvedOcc = resolveRecurringLessonsForWeek(rawOccupancy, weekBounds).filter((r) =>
          isLessonVisibleForClassStatus(r.endsAt, r, currentWeekStart)
        );
        classroomOccupancyLessons = resolvedOcc.map((r) => ({
          id: r.id,
          classroomId: r.classroomId ?? null,
          startsAt: r.startsAt,
          endsAt: r.endsAt,
          instanceDate: r.instanceDate,
          isTeacherAbsent: Boolean(r.isTeacherAbsent),
        }));
      } catch (occErr) {
        console.warn("Error fetching classroom occupancy for absent lessons:", occErr);
      }
    }
  } catch (err) {
    console.error("Error fetching lessons:", err);
    lessons = [];
  }

  const fallbackBranchId = activeBranchId || session.branchIds[0] || branches[0]?.id || 1;
  const adminOwnBranchId = session.branchIds[0] || activeBranchId || fallbackBranchId;
  const formBranchId = session.isOwner ? (selectedBranchId || fallbackBranchId) : adminOwnBranchId;

  const relatedDataForForms = {
    teachers,
    classes,
    classrooms,
    branches,
    isOwner: session.isOwner,
    userBranchId: formBranchId,
    subjects: classes.map((c) => ({ id: c.id, name: c.name })),
  };

  const lessonActions = lessons.reduce((acc, lesson) => {
    if (canManage) {
      const canEditLesson =
        session.isOwner ||
        session.isOwnerOrAdmin ||
        (session.branchIds.length > 0
          ? session.branchIds.includes(lesson.branchId) ||
            session.branchIds.includes((lesson as any).classBranchId) ||
            session.branchIds.includes((lesson as any).classroomBranchId)
          : lesson.branchId === activeBranchId ||
            (lesson as any).classBranchId === activeBranchId ||
            (lesson as any).classroomBranchId === activeBranchId);

      if (lesson.isWorkshop && lesson.workshopId) {
        acc[lesson.id] = (
          <div className="flex justify-end gap-2">
            <Link
              href={`/list/workshops/${lesson.workshopId}`}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg bg-gray-900 text-white hover:bg-black transition-colors"
            >
              {t("viewWorkshop")}
            </Link>
          </div>
        );
      } else if (lesson.isFormation && lesson.classId) {
        acc[lesson.id] = (
          <div className="flex justify-end gap-2">
            <Link
              href={`/list/formations/${lesson.classId}`}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg bg-gray-900 text-white hover:bg-black transition-colors"
            >
              {t("viewFormation")}
            </Link>
            {canEditLesson && (
              <>
                {lesson.isRetired ? (
                  <span className="inline-flex items-center px-2.5 py-1 text-[11px] font-semibold rounded-lg bg-gray-100 text-gray-600 border border-gray-200">
                    {locale === "ar" ? "متوقفة (السجل محفوظ)" : "Arrêtée (historique conservé)"}
                  </span>
                ) : (
                  <FormContainer table="lesson" type="delete" id={lesson.id} data={lesson} />
                )}
                <FormContainer
                  table="lesson"
                  type="update"
                  data={lesson}
                />
              </>
            )}
          </div>
        );
      } else if (canEditLesson) {
        acc[lesson.id] = (
          <div className="flex justify-end items-center gap-3">
            {lesson.isRetired ? (
              <span className="inline-flex items-center px-2.5 py-1 text-[11px] font-semibold rounded-lg bg-gray-100 text-gray-600 border border-gray-200">
                {locale === "ar" ? "متوقفة (السجل محفوظ)" : "Arrêtée (historique conservé)"}
              </span>
            ) : (
              <FormContainer table="lesson" type="delete" id={lesson.id} data={lesson} />
            )}
            <FormContainer
              table="lesson"
              type="update"
              data={lesson}
            />
          </div>
        );
      }
    }
    return acc;
  }, {} as { [key: number]: React.JSX.Element });

  return (
    <Card className="flex-1 w-full border-border/80 shadow-xs">
      <CardContent className="p-4 sm:p-5 md:p-6">
        <BackButton />
        {/* TOP */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-6 border-b border-border pb-4 mt-2">
          <h1 className="text-page-title text-gray-900">{t("title")}</h1>
          <div className="flex flex-wrap items-center gap-3">
            <TableSearch placeholder={t("searchPlaceholder")} />
            <TimetableFilters
              levels={levels}
              subjects={subjects}
              branches={branches}
              defaultBranchId={session.isOwner ? (selectedBranchId ?? undefined) : (activeBranchId || undefined)}
              currentWeekRange={{
                start: startOfWeek,
                end: endOfWeek,
                offset: validOffset,
              }}
            />
            {canManage && (
              <FormContainer
                table="lesson"
                type="create"
                relatedData={relatedDataForForms}
              />
            )}
          </div>
        </div>

        {/* RENDER THE TIMETABLE */}
        <div className="mt-4">
          <Timetable
            lessons={lessons as any}
            actions={lessonActions}
            relatedDataForForms={relatedDataForForms}
            userRole={canManage ? "admin" : (role || "guest")}
            isCurrentWeek={validOffset === 0}
            currentWeekRange={{
              start: startOfWeek,
              end: endOfWeek,
              offset: validOffset,
            }}
            dayDates={weekBounds.dayDates}
            userBranchIds={session.branchIds}
            isOwner={session.isOwner}
            currentUserId={session.userId || undefined}
            classroomOccupancyLessons={classroomOccupancyLessons}
          />
        </div>
      </CardContent>
    </Card>
  );
};

export default LessonListPage;

