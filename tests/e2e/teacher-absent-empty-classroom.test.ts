import { describe, test, expect } from "./helpers/runner";
import { readSourceFile } from "./helpers/moduleLoader";
import { buildAlgiersTimestamp, getLessonSlotKey } from "../../src/lib/lessonRecurrence";
import {
  evaluateClassroomConflict,
  computeFreeIntervalsForAbsentLesson,
  type ClassroomLessonCandidate,
} from "../../src/lib/lessonConflicts";

export async function runTeacherAbsentEmptyClassroomTests() {
  await describe("Teacher Absent -> Empty Classroom Scheduling & Protection", async () => {
    test("T1: Recurring lesson with past non-absent rows frees the classroom on the absent date", () => {
      // Class 1 meets Mondays 14:00-16:00 in Classroom 3.
      // Past week (Nov 30) has isTeacherAbsent = false; current week (Dec 7) has isTeacherAbsent = true.
      const existing: ClassroomLessonCandidate[] = [
        {
          id: 100,
          classId: 1,
          className: "1AS Math",
          classroomId: 3,
          startsAt: buildAlgiersTimestamp("2026-11-30", "14:00"),
          endsAt: buildAlgiersTimestamp("2026-11-30", "16:00"),
          isExtra: false,
          isCatchUp: false,
          isFree: false,
          isSingleOccurrence: false,
          isTeacherAbsent: false,
          recurrenceStartAt: null,
          recurrenceEndAt: null,
        },
        {
          id: 101,
          classId: 1,
          className: "1AS Math",
          classroomId: 3,
          startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
          endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
          isExtra: false,
          isCatchUp: false,
          isFree: false,
          isSingleOccurrence: false,
          isTeacherAbsent: true,
          recurrenceStartAt: null,
          recurrenceEndAt: null,
        },
      ];

      // Scheduling an Extra/Catch-up/Free lesson on Dec 7 14:00-16:00 in Classroom 3 MUST succeed!
      const resSameSlot = evaluateClassroomConflict({
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
        endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
        isOneOff: true,
        existingLessons: existing,
      });
      expect(resSameSlot.hasConflict).toBe(false);

      // Scheduling a shorter sub-slot (14:00-15:00) on Dec 7 MUST succeed!
      const resSubSlot = evaluateClassroomConflict({
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
        endsAt: buildAlgiersTimestamp("2026-12-07", "15:00"),
        isOneOff: true,
        existingLessons: existing,
      });
      expect(resSubSlot.hasConflict).toBe(false);
    });

    test("T2: Single-row recurring lesson marked absent on Dec 7 still protects NEXT week (Dec 14) and permanent recurring slots", () => {
      // Only ONE row exists in DB for Class 1, and it is marked absent on Dec 7.
      const existing: ClassroomLessonCandidate[] = [
        {
          id: 201,
          classId: 1,
          className: "1AS Math",
          classroomId: 3,
          startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
          endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
          isExtra: false,
          isCatchUp: false,
          isFree: false,
          isSingleOccurrence: false,
          isTeacherAbsent: true,
          recurrenceStartAt: null,
          recurrenceEndAt: null,
        },
      ];

      // 1. One-off on Dec 7 -> ALLOWED (room is empty on Dec 7)
      const dec7OneOff = evaluateClassroomConflict({
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
        endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
        isOneOff: true,
        existingLessons: existing,
      });
      expect(dec7OneOff.hasConflict).toBe(false);

      // 2. One-off on NEXT Monday Dec 14 -> BLOCKED (teacher is NOT absent on Dec 14!)
      const dec14OneOff = evaluateClassroomConflict({
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-12-14", "14:00"),
        endsAt: buildAlgiersTimestamp("2026-12-14", "16:00"),
        isOneOff: true,
        existingLessons: existing,
      });
      expect(dec14OneOff.hasConflict).toBe(true);
      expect(dec14OneOff.reason).toBe("OCCUPIED");

      // 3. Permanent recurring normal lesson on Mondays 14:00-16:00 -> BLOCKED with OCCUPIED_OTHER_WEEKS hint!
      const recurringNormal = evaluateClassroomConflict({
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
        endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
        isOneOff: false,
        existingLessons: existing,
      });
      expect(recurringNormal.hasConflict).toBe(true);
      expect(recurringNormal.reason).toBe("OCCUPIED_OTHER_WEEKS");
      expect(recurringNormal.absentDateStr).toBe("2026-12-07");
    });

    test("T3: Multiple non-overlapping lessons can be scheduled in the emptied classroom, while overlapping second bookings are blocked", () => {
      const existingAfterFirstBooking: ClassroomLessonCandidate[] = [
        // Original recurring lesson marked absent on Dec 7 (14:00-16:00)
        {
          id: 300,
          classId: 1,
          className: "1AS Math",
          classroomId: 3,
          startsAt: buildAlgiersTimestamp("2026-11-30", "14:00"),
          endsAt: buildAlgiersTimestamp("2026-11-30", "16:00"),
          isExtra: false,
          isCatchUp: false,
          isFree: false,
          isSingleOccurrence: false,
          isTeacherAbsent: false,
        },
        {
          id: 301,
          classId: 1,
          className: "1AS Math",
          classroomId: 3,
          startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
          endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
          isExtra: false,
          isCatchUp: false,
          isFree: false,
          isSingleOccurrence: false,
          isTeacherAbsent: true,
        },
        // First replacement Extra lesson booked 14:00-15:00
        {
          id: 302,
          classId: 2,
          className: "2AS Physique",
          classroomId: 3,
          startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
          endsAt: buildAlgiersTimestamp("2026-12-07", "15:00"),
          isExtra: true,
          isCatchUp: false,
          isFree: false,
          isSingleOccurrence: false,
          isTeacherAbsent: false,
        },
      ];

      // Second back-to-back lesson 15:00-16:00 -> ALLOWED!
      const secondHalf = evaluateClassroomConflict({
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-12-07", "15:00"),
        endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
        isOneOff: true,
        existingLessons: existingAfterFirstBooking,
      });
      expect(secondHalf.hasConflict).toBe(false);

      // Overlapping lesson 14:30-15:30 -> BLOCKED by Lesson 302!
      const overlapping = evaluateClassroomConflict({
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-12-07", "14:30"),
        endsAt: buildAlgiersTimestamp("2026-12-07", "15:30"),
        isOneOff: true,
        existingLessons: existingAfterFirstBooking,
      });
      expect(overlapping.hasConflict).toBe(true);
      expect(overlapping.conflictingLesson?.id).toBe(302);
    });

    test("T4: Partial overlap with a neighbouring NON-absent lesson is still blocked", () => {
      const existing: ClassroomLessonCandidate[] = [
        // 14:00-16:00 absent
        {
          id: 401,
          classId: 1,
          classroomId: 3,
          startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
          endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
          isTeacherAbsent: true,
        },
        // 16:00-18:00 present
        {
          id: 402,
          classId: 4,
          className: "3AS Science",
          classroomId: 3,
          startsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
          endsAt: buildAlgiersTimestamp("2026-12-07", "18:00"),
          isTeacherAbsent: false,
        },
      ];

      // 15:00-16:30 overlaps 16:00-18:00 -> BLOCKED
      const res = evaluateClassroomConflict({
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-12-07", "15:00"),
        endsAt: buildAlgiersTimestamp("2026-12-07", "16:30"),
        isOneOff: true,
        existingLessons: existing,
      });
      expect(res.hasConflict).toBe(true);
      expect(res.conflictingLesson?.id).toBe(402);
    });

    test("T5: One-off special lesson marked absent frees the room for BOTH one-off AND recurring normal lessons", () => {
      const existing: ClassroomLessonCandidate[] = [
        {
          id: 501,
          classId: 1,
          classroomId: 3,
          startsAt: buildAlgiersTimestamp("2026-12-08", "10:00"),
          endsAt: buildAlgiersTimestamp("2026-12-08", "12:00"),
          isExtra: true,
          isCatchUp: false,
          isFree: false,
          isTeacherAbsent: true,
        },
      ];

      const oneOff = evaluateClassroomConflict({
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-12-08", "10:00"),
        endsAt: buildAlgiersTimestamp("2026-12-08", "12:00"),
        isOneOff: true,
        existingLessons: existing,
      });
      expect(oneOff.hasConflict).toBe(false);

      const recurring = evaluateClassroomConflict({
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-12-08", "10:00"),
        endsAt: buildAlgiersTimestamp("2026-12-08", "12:00"),
        isOneOff: false,
        existingLessons: existing,
      });
      expect(recurring.hasConflict).toBe(false);
    });

    test("T6: Unmarking teacher absence detects rebooked classroom and allows restore once cleared", () => {
      const siblingIds = [600, 601];
      const baseLessons: ClassroomLessonCandidate[] = [
        {
          id: 600,
          classId: 1,
          classroomId: 3,
          startsAt: buildAlgiersTimestamp("2026-11-30", "14:00"),
          endsAt: buildAlgiersTimestamp("2026-11-30", "16:00"),
          isTeacherAbsent: false,
        },
        {
          id: 601,
          classId: 1,
          classroomId: 3,
          startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
          endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
          isTeacherAbsent: true,
        },
      ];
      const replacementLesson: ClassroomLessonCandidate = {
        id: 602,
        classId: 2,
        className: "2AS Physique",
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
        endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
        isExtra: true,
        isTeacherAbsent: false,
      };

      // While replacement lesson is active -> restoring presence MUST conflict!
      const restoreWhileBooked = evaluateClassroomConflict({
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
        endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
        isOneOff: true,
        excludedIds: siblingIds,
        existingLessons: [...baseLessons, replacementLesson],
      });
      expect(restoreWhileBooked.hasConflict).toBe(true);
      expect(restoreWhileBooked.conflictingLesson?.id).toBe(602);

      // Once replacement lesson is deleted (or itself marked absent) -> restoring presence MUST succeed!
      const restoreWhenReplacementAbsent = evaluateClassroomConflict({
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
        endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
        isOneOff: true,
        excludedIds: siblingIds,
        existingLessons: [...baseLessons, { ...replacementLesson, isTeacherAbsent: true }],
      });
      expect(restoreWhenReplacementAbsent.hasConflict).toBe(false);

      const restoreWhenCleared = evaluateClassroomConflict({
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
        endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
        isOneOff: true,
        excludedIds: siblingIds,
        existingLessons: baseLessons,
      });
      expect(restoreWhenCleared.hasConflict).toBe(false);
    });

    test("T7: Retired recurring lesson marked absent today does not block new recurring lessons", () => {
      const retiredAbsent: ClassroomLessonCandidate[] = [
        {
          id: 701,
          classId: 1,
          classroomId: 3,
          startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
          endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
          isTeacherAbsent: true,
          recurrenceStartAt: null,
          recurrenceEndAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
        },
      ];

      const res = evaluateClassroomConflict({
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
        endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
        isOneOff: false,
        existingLessons: retiredAbsent,
      });
      expect(res.hasConflict).toBe(false);
    });

    test("T8: Single-occurrence override moving a class to another classroom frees the original classroom on that date", () => {
      const recurring: ClassroomLessonCandidate = {
        id: 801,
        classId: 9,
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-11-30", "10:00"),
        endsAt: buildAlgiersTimestamp("2026-11-30", "12:00"),
        isTeacherAbsent: false,
      };
      const overrideToOtherRoom: ClassroomLessonCandidate = {
        id: 802,
        classId: 9,
        classroomId: 5,
        startsAt: buildAlgiersTimestamp("2026-12-07", "10:00"),
        endsAt: buildAlgiersTimestamp("2026-12-07", "12:00"),
        isSingleOccurrence: true,
        overridesDate: "2026-12-07",
        overridesSlotKey: getLessonSlotKey(recurring),
        isTeacherAbsent: false,
      };

      const res = evaluateClassroomConflict({
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-12-07", "10:00"),
        endsAt: buildAlgiersTimestamp("2026-12-07", "12:00"),
        isOneOff: true,
        existingLessons: [recurring, overrideToOtherRoom],
      });
      expect(res.hasConflict).toBe(false);
    });

    test("T9: computeFreeIntervalsForAbsentLesson accurately tracks full, partial, and fully-rebooked windows", () => {
      const absentLesson = {
        id: 901,
        classroomId: 3,
        startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
        endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
        instanceDate: "2026-12-07",
        isTeacherAbsent: true,
      };

      // 1. Completely empty -> single interval 14:00 - 16:00
      const fullFree = computeFreeIntervalsForAbsentLesson({
        absentLesson,
        otherLessons: [absentLesson],
      });
      expect(fullFree.length).toBe(1);
      expect(fullFree[0].startTime).toBe("14:00");
      expect(fullFree[0].endTime).toBe("16:00");

      // 2. First hour booked (14:00 - 15:00) -> remaining free interval 15:00 - 16:00
      const partialFree = computeFreeIntervalsForAbsentLesson({
        absentLesson,
        otherLessons: [
          absentLesson,
          {
            id: 902,
            classroomId: 3,
            startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
            endsAt: buildAlgiersTimestamp("2026-12-07", "15:00"),
            instanceDate: "2026-12-07",
            isTeacherAbsent: false,
          },
        ],
      });
      expect(partialFree.length).toBe(1);
      expect(partialFree[0].startTime).toBe("15:00");
      expect(partialFree[0].endTime).toBe("16:00");

      // 3. Both halves booked -> 0 free intervals (fully rebooked)
      const fullyRebooked = computeFreeIntervalsForAbsentLesson({
        absentLesson,
        otherLessons: [
          absentLesson,
          {
            id: 902,
            classroomId: 3,
            startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
            endsAt: buildAlgiersTimestamp("2026-12-07", "15:00"),
            instanceDate: "2026-12-07",
            isTeacherAbsent: false,
          },
          {
            id: 903,
            classroomId: 3,
            startsAt: buildAlgiersTimestamp("2026-12-07", "15:00"),
            endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
            instanceDate: "2026-12-07",
            isTeacherAbsent: false,
          },
        ],
      });
      expect(fullyRebooked.length).toBe(0);

      // 4. Another lesson on a DIFFERENT date or DIFFERENT classroom does NOT consume this slot
      const differentDayOrRoom = computeFreeIntervalsForAbsentLesson({
        absentLesson,
        otherLessons: [
          absentLesson,
          {
            id: 904,
            classroomId: 3,
            startsAt: buildAlgiersTimestamp("2026-12-14", "14:00"),
            endsAt: buildAlgiersTimestamp("2026-12-14", "16:00"),
            instanceDate: "2026-12-14",
            isTeacherAbsent: false,
          },
          {
            id: 905,
            classroomId: 4,
            startsAt: buildAlgiersTimestamp("2026-12-07", "14:00"),
            endsAt: buildAlgiersTimestamp("2026-12-07", "16:00"),
            instanceDate: "2026-12-07",
            isTeacherAbsent: false,
          },
        ],
      });
      expect(differentDayOrRoom.length).toBe(1);
      expect(differentDayOrRoom[0].startTime).toBe("14:00");
      expect(differentDayOrRoom[0].endTime).toBe("16:00");
    });

    test("T10: Server actions, Timetable, LessonDetailModal, and LessonForm are properly wired", () => {
      const actions = readSourceFile("src/lib/actions.ts");
      const timetable = readSourceFile("src/components/Timetable.tsx");
      const detailModal = readSourceFile("src/components/LessonDetailModal.tsx");
      const lessonForm = readSourceFile("src/components/forms/LessonForm.tsx");
      const lessonsPage = readSourceFile("src/app/[locale]/(dashboard)/list/lessons/page.tsx");

      expect(actions.includes("findClassroomConflictInDb")).toBe(true);
      expect(actions.includes("evaluateClassroomConflict")).toBe(true);
      expect(actions.includes("OCCUPIED_OTHER_WEEKS")).toBe(true);
      expect(actions.includes("restoreConflict")).toBe(true);

      expect(timetable.includes("computeFreeIntervalsForAbsentLesson")).toBe(true);
      expect(timetable.includes("handleScheduleInEmptyRoom")).toBe(true);
      expect(timetable.includes("classroomFreeBadge")).toBe(true);
      expect(timetable.includes("router.refresh()")).toBe(true);

      expect(detailModal.includes("scheduleInEmptyRoom")).toBe(true);
      expect(detailModal.includes("classroomFreeTitle")).toBe(true);

      expect(lessonForm.includes("fromAbsentClassroom")).toBe(true);
      expect(lessonForm.includes("prefilledEmptyRoomBanner")).toBe(true);

      expect(lessonsPage.includes("classroomOccupancyLessons")).toBe(true);
    });
  });
}

if (process.argv[1]?.endsWith("teacher-absent-empty-classroom.test.ts")) {
  runTeacherAbsentEmptyClassroomTests().then(async () => {
    const { runner } = require("./helpers/runner");
    await runner.runQueuedTests();
    const ok = runner.printSummaryReport();
    process.exit(ok ? 0 : 1);
  });
}
