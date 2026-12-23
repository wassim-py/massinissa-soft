import { describe, test, expect, runner } from "./helpers/runner";
import { computeStudentConsumedSessions, isLessonApplicableToEnrollment } from "@/lib/studentBilling";

export async function runSpecialLessonCatchUpTests() {
  await describe("Rattrapage of special lessons (Extra / Catch-Up / Free / multi-group)", async () => {
    test("SLC-01: catch-up of a FREE missed lesson consumes no credit (no-attendance branch)", () => {
      const consumed = computeStudentConsumedSessions({
        lessons: [],
        attendances: [],
        catchUps: [
          { missedLessonId: 10, catchUpLessonId: 20, missedLesson: { isFree: true } } as any,
        ],
      });
      expect(consumed).toBe(0);
    });

    test("SLC-02: catch-up of a FREE missed lesson consumes no credit (history branch)", () => {
      const consumed = computeStudentConsumedSessions({
        lessons: [
          { id: 1, startsAt: "2026-12-01T10:00:00Z" },
          { id: 10, startsAt: "2026-12-05T10:00:00Z", isFree: true },
        ],
        attendances: [
          { lessonId: 1, status: "PRESENT" },
          { lessonId: 10, status: "ABSENT" },
        ],
        catchUps: [{ missedLessonId: 10, catchUpLessonId: 99 } as any],
      });
      expect(consumed).toBe(1);
    });

    test("SLC-03: catch-up of a normal/extra missed lesson still consumes exactly one credit", () => {
      const consumed = computeStudentConsumedSessions({
        lessons: [],
        attendances: [],
        catchUps: [{ missedLessonId: 11, catchUpLessonId: 21, missedLesson: { isFree: false } } as any],
      });
      expect(consumed).toBe(1);
    });

    test("SLC-04: multi-group special lesson applies to a secondary group's active enrollment", () => {
      const applicable = isLessonApplicableToEnrollment(
        {
          id: 50,
          classId: 1,
          startsAt: "2026-12-10T10:00:00Z",
          lessonGroups: [{ classId: 1 }, { classId: 2 }],
        },
        2,
        { status: "ACTIVE", enrolledAt: "2026-10-01T00:00:00Z", student: { enrollments: [{ classId: 2, status: "ACTIVE" }] } }
      );
      expect(applicable).toBe(true);
    });
  });
}

if (require.main === module) {
  (async () => {
    await runSpecialLessonCatchUpTests();
    await runner.runQueuedTests();
    const ok = runner.printSummaryReport();
    process.exit(ok ? 0 : 1);
  })();
}
