import { getAlgiersDateInfo } from "./algiersDate";
import {
  addDaysToDateStr,
  getRecurringSeriesKey,
  isRecurringNormalLesson,
} from "./lessonRecurrence";
import {
  getAlgiersWeekBounds,
  projectLessonTimeToDateStr,
  resolveRecurringLessonsForWeek,
} from "./utils";

export interface LessonConflictCandidate {
  id: number;
  classId: number;
  className?: string | null;
  teacherId?: string | null;
  classroomId: number | null;
  startsAt: Date | string;
  endsAt: Date | string;
  isExtra?: boolean | null;
  isCatchUp?: boolean | null;
  isFree?: boolean | null;
  isWorkshop?: boolean | null;
  isTeacherAbsent?: boolean | null;
  recurrenceStartAt?: Date | string | null;
  recurrenceEndAt?: Date | string | null;
  isSingleOccurrence?: boolean | null;
  overridesDate?: string | null;
  overridesSlotKey?: string | null;
}

export type ClassroomLessonCandidate = LessonConflictCandidate;

export interface ResourceConflictResult {
  hasConflict: boolean;
  reason: "OCCUPIED" | "OCCUPIED_OTHER_WEEKS" | null;
  conflictingLesson?: LessonConflictCandidate & { instanceDate?: string };
  absentDateStr?: string;
}

export type ClassroomConflictResult = ResourceConflictResult;
export type TeacherConflictResult = ResourceConflictResult;

export interface TimeInterval {
  startMs: number;
  endMs: number;
  startTime: string;
  endTime: string;
}

function timeStrToMinutes(timeStr: string): number {
  const [h, m] = (timeStr || "00:00").split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

function formatMinutesAlgiers(ms: number): string {
  return getAlgiersDateInfo(new Date(ms)).timeStr;
}

/**
 * Shared date-aware conflict evaluator for a schedulable resource (classroom or teacher).
 *
 * Key guarantees:
 * 1. When a teacher is marked absent (`isTeacherAbsent = true`) on a lesson for a specific date:
 *    - Both the classroom AND the teacher are freed on that date, so date-specific lessons
 *      (Extra, Catch-up, Free, single-occurrence edits) CAN be scheduled on that classroom
 *      and/or with that teacher even when sibling rows from other weeks have `isTeacherAbsent = false`.
 *    - For a recurring normal lesson marked absent on date D, other weeks (e.g. D + 7 days)
 *      remain protected (`isTeacherAbsent = false` when projected), so scheduling on other weeks
 *      or scheduling a permanent weekly recurring lesson is properly flagged.
 * 2. When a one-off lesson (Extra / Catch-up / Free / Single-Occurrence) has `isTeacherAbsent = true`,
 *    both its classroom and teacher slots are completely free and do not conflict with either
 *    one-off or recurring lessons.
 * 3. Single-occurrence past overrides (`isSingleOccurrence = true` with `overridesDate` & `overridesSlotKey`)
 *    suppress the original recurring slot on `overridesDate` cleanly via `resolveRecurringLessonsForWeek`.
 */
function evaluateResourceConflict(params: {
  matchesResource: (lesson: LessonConflictCandidate) => boolean;
  startsAt: Date;
  endsAt: Date;
  isOneOff: boolean;
  excludedIds?: number[];
  existingLessons: LessonConflictCandidate[];
}): ResourceConflictResult {
  const { matchesResource, startsAt, endsAt, isOneOff, existingLessons } = params;

  const targetStartMs = startsAt.getTime();
  const targetEndMs = endsAt.getTime();
  if (isNaN(targetStartMs) || isNaN(targetEndMs) || targetEndMs <= targetStartMs) {
    return { hasConflict: false, reason: null };
  }

  const excludedSet = new Set<number>(
    (params.excludedIds || []).map(Number).filter((id) => !isNaN(id))
  );
  const candidates = existingLessons.filter((l) => !excludedSet.has(Number(l.id)));

  const targetStartInfo = getAlgiersDateInfo(startsAt);
  const targetEndInfo = getAlgiersDateInfo(endsAt);
  const targetDateStr = targetStartInfo.dateStr;
  const targetWeekBounds = getAlgiersWeekBounds(0, startsAt);

  // Resolve exact effective lessons occurring during the target week (respecting
  // date-specific rows with isTeacherAbsent, recurrence bounds, and single-occurrence overrides)
  const resolvedTargetWeek = resolveRecurringLessonsForWeek(
    candidates,
    targetWeekBounds
  );

  // Step 1: Check if any active (non-absent) resolved lesson overlaps [startsAt, endsAt] on this resource
  const activeConflictOnDate = resolvedTargetWeek.find((l) => {
    if (!matchesResource(l)) return false;
    if (l.isTeacherAbsent) return false;
    const lStartMs = new Date(l.startsAt).getTime();
    const lEndMs = new Date(l.endsAt).getTime();
    return lStartMs < targetEndMs && lEndMs > targetStartMs;
  });

  if (activeConflictOnDate) {
    return {
      hasConflict: true,
      reason: "OCCUPIED",
      conflictingLesson: activeConflictOnDate,
    };
  }

  // For date-specific one-off lessons (Extra / Catch-up / Free / Single-Occurrence / unmarking absence),
  // absence on targetDateStr frees the resource completely for this exact date!
  if (isOneOff) {
    return { hasConflict: false, reason: null };
  }

  // Step 2 (Normal recurring weekly lesson):
  // Even if the resource is free on `targetDateStr` (e.g. teacher absent on this single date),
  // check whether an active recurring normal series still occupies this resource on future weeks.
  // Group by series key and inspect each series' latest template row (matching resolveRecurringLessonsForWeek)
  // so legacy reassigned rows without recurrence bounds never cause stale false conflicts.
  const targetStartMin = timeStrToMinutes(targetStartInfo.timeStr);
  const targetEndMin = timeStrToMinutes(targetEndInfo.timeStr);
  const nextWeekDateStr = addDaysToDateStr(targetDateStr, 7);

  const recurringSeriesLatest = new Map<string, LessonConflictCandidate>();
  for (const l of candidates) {
    if (!isRecurringNormalLesson(l)) continue;
    const key = getRecurringSeriesKey(l);
    const existing = recurringSeriesLatest.get(key);
    if (!existing) {
      recurringSeriesLatest.set(key, l);
    } else {
      const tDiff = new Date(l.startsAt).getTime() - new Date(existing.startsAt).getTime();
      if (tDiff > 0 || (tDiff === 0 && (Number(l.id) || 0) > (Number(existing.id) || 0))) {
        recurringSeriesLatest.set(key, l);
      }
    }
  }

  let recurringFutureConflict: LessonConflictCandidate | undefined;
  for (const l of recurringSeriesLatest.values()) {
    if (!matchesResource(l)) continue;

    const lStartInfo = getAlgiersDateInfo(l.startsAt);
    const lEndInfo = getAlgiersDateInfo(l.endsAt);
    if (lStartInfo.weekday !== targetStartInfo.weekday) continue;

    const lStartMin = timeStrToMinutes(lStartInfo.timeStr);
    const lEndMin = timeStrToMinutes(lEndInfo.timeStr);
    if (!(lStartMin < targetEndMin && lEndMin > targetStartMin)) continue;

    // If the existing series has no recurrenceEndAt, it repeats indefinitely on future weeks.
    if (l.recurrenceEndAt == null) {
      recurringFutureConflict = l;
      break;
    }

    // Otherwise check whether the series is still active on nextWeekDateStr (targetDateStr + 7d).
    const reMs = new Date(l.recurrenceEndAt).getTime();
    if (isNaN(reMs)) {
      recurringFutureConflict = l;
      break;
    }
    const nextProj = projectLessonTimeToDateStr(l.startsAt, l.endsAt, nextWeekDateStr);
    if (reMs >= nextProj.endsAt.getTime()) {
      recurringFutureConflict = l;
      break;
    }
  }

  if (recurringFutureConflict) {
    const absentOnTargetDate = resolvedTargetWeek.some((l) => {
      if (!matchesResource(l)) return false;
      if (!l.isTeacherAbsent) return false;
      const lStartMs = new Date(l.startsAt).getTime();
      const lEndMs = new Date(l.endsAt).getTime();
      return lStartMs < targetEndMs && lEndMs > targetStartMs;
    });

    return {
      hasConflict: true,
      reason: absentOnTargetDate ? "OCCUPIED_OTHER_WEEKS" : "OCCUPIED",
      conflictingLesson: recurringFutureConflict,
      absentDateStr: absentOnTargetDate ? targetDateStr : undefined,
    };
  }

  return { hasConflict: false, reason: null };
}

/**
 * Evaluates whether scheduling or restoring a lesson in `classroomId` spanning `[startsAt, endsAt]`
 * conflicts with any active (non-absent) lesson in that classroom.
 */
export function evaluateClassroomConflict(params: {
  classroomId: number;
  startsAt: Date;
  endsAt: Date;
  isOneOff: boolean;
  excludedIds?: number[];
  existingLessons: LessonConflictCandidate[];
}): ClassroomConflictResult {
  const targetRoomId = Number(params.classroomId);
  if (!targetRoomId || isNaN(targetRoomId)) {
    return { hasConflict: false, reason: null };
  }
  return evaluateResourceConflict({
    matchesResource: (l) => Number(l.classroomId) === targetRoomId,
    startsAt: params.startsAt,
    endsAt: params.endsAt,
    isOneOff: params.isOneOff,
    excludedIds: params.excludedIds,
    existingLessons: params.existingLessons,
  });
}

/**
 * Evaluates whether scheduling or restoring a lesson for `teacherId` spanning `[startsAt, endsAt]`
 * conflicts with any active (non-absent) lesson assigned to that teacher.
 */
export function evaluateTeacherConflict(params: {
  teacherId: string;
  startsAt: Date;
  endsAt: Date;
  isOneOff: boolean;
  excludedIds?: number[];
  existingLessons: LessonConflictCandidate[];
}): TeacherConflictResult {
  const targetTeacherId = String(params.teacherId || "").trim();
  if (!targetTeacherId) {
    return { hasConflict: false, reason: null };
  }
  return evaluateResourceConflict({
    matchesResource: (l) => String(l.teacherId || "").trim() === targetTeacherId,
    startsAt: params.startsAt,
    endsAt: params.endsAt,
    isOneOff: params.isOneOff,
    excludedIds: params.excludedIds,
    existingLessons: params.existingLessons,
  });
}

/**
 * Computes the remaining free time intervals inside an absent lesson's `[startsAt, endsAt]` window
 * after subtracting any active (non-absent) lessons currently occupying the same classroom on that date.
 */
export function computeFreeIntervalsForAbsentLesson(params: {
  absentLesson: {
    id: number;
    classroomId?: number | null;
    startsAt: Date | string;
    endsAt: Date | string;
    instanceDate?: string;
    isTeacherAbsent?: boolean | null;
  };
  otherLessons: Array<{
    id: number;
    classroomId?: number | null;
    startsAt: Date | string;
    endsAt: Date | string;
    instanceDate?: string;
    isTeacherAbsent?: boolean | null;
  }>;
}): TimeInterval[] {
  const { absentLesson, otherLessons } = params;
  if (!absentLesson.isTeacherAbsent || !absentLesson.classroomId) {
    return [];
  }

  const roomId = Number(absentLesson.classroomId);
  const startMs = new Date(absentLesson.startsAt).getTime();
  const endMs = new Date(absentLesson.endsAt).getTime();
  if (isNaN(startMs) || isNaN(endMs) || endMs <= startMs) {
    return [];
  }

  const absentDateStr =
    absentLesson.instanceDate || getAlgiersDateInfo(absentLesson.startsAt).dateStr;

  let free: Array<[number, number]> = [[startMs, endMs]];

  for (const other of otherLessons) {
    if (other.isTeacherAbsent) continue;
    if (!other.classroomId || Number(other.classroomId) !== roomId) continue;

    const otherDateStr =
      other.instanceDate || getAlgiersDateInfo(other.startsAt).dateStr;
    if (otherDateStr !== absentDateStr) continue;
    if (other.id === absentLesson.id && otherDateStr === absentDateStr) continue;

    const oStart = new Date(other.startsAt).getTime();
    const oEnd = new Date(other.endsAt).getTime();
    if (isNaN(oStart) || isNaN(oEnd) || oEnd <= oStart) continue;

    const nextFree: Array<[number, number]> = [];
    for (const [a, b] of free) {
      if (oEnd <= a || oStart >= b) {
        nextFree.push([a, b]);
      } else {
        if (oStart > a) nextFree.push([a, oStart]);
        if (oEnd < b) nextFree.push([oEnd, b]);
      }
    }
    free = nextFree;
    if (free.length === 0) break;
  }

  return free
    .filter(([a, b]) => b - a >= 5 * 60 * 1000) // Ignore negligible slivers < 5 min
    .sort((a, b) => a[0] - b[0])
    .map(([a, b]) => ({
      startMs: a,
      endMs: b,
      startTime: formatMinutesAlgiers(a),
      endTime: formatMinutesAlgiers(b),
    }));
}
