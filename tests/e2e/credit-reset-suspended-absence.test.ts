import { describe, test, expect, runner } from "./helpers/runner";
import {
  classifyStudentAttendanceHistory,
  parseCreditResetEventsFromAuditLogs,
} from "@/lib/studentBilling";

if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/massinissa_test";
}

export async function runCreditResetSuspendedAbsenceTests() {
  const { computeTeacherPayrollFromData } = await import("@/lib/payroll");

  await describe("Credit Reset Offset & SUSPENDED_ABSENCE Anchoring in Payroll", async () => {
    test("CRS-01: Reinstated student's later regular interleaved absences remain teacher-payable (with audit events)", async () => {
      // Mirrors Kalkoul BAC student حمادو علاوة:
      // Sep-Oct: 6 PRESENT, 1 interleaved ABSENT (Oct 5), then 5 suspension absences (Oct 19..Nov 2)
      // Nov 7: Reinstated with creditResetOffset = 6 (priorCredit: -6), returns Nov 7..Nov 30 (9 PRESENT)
      // Dec: P (Dec 5), P (Dec 12), A (Dec 14), A (Dec 19), P (Dec 20), P (Dec 21) -> ALL 6 Dec lessons MUST be payable!
      const classId = 31;
      const branchId = 2;
      const studentId = "stu_reinstated_bac";

      const teacher = {
        id: "tch_kalkoul_test",
        name: "Prof Kalkoul",
        TeacherPayRate: [{ percentageOfSessionFee: 80, effectiveFrom: new Date("2026-01-01T00:00:00Z") }],
        TeacherBranch: [{ branchId, payRate: null, Branch: { id: branchId, name: "ANNEX" } }],
        teacherClassRates: [],
      };

      const creditResetEvents = parseCreditResetEventsFromAuditLogs([
        {
          id: 6720,
          action: "REINSTATE_ENROLLMENT",
          oldValue: "status:SUSPENDED,priorCredit:-6",
          newValue: "status:ACTIVE,payerStatus:NORMAL,creditResetOffset:6",
          timestamp: new Date("2026-11-07T13:04:08.454Z"),
        },
      ]);
      expect(creditResetEvents.length).toBe(1);
      expect(creditResetEvents[0].clearedCount).toBe(6);

      const lessonSpecs: Array<[number, string, "PRESENT" | "ABSENT"]> = [
        [1, "2026-09-19T10:00:00Z", "PRESENT"],
        [2, "2026-09-26T10:00:00Z", "PRESENT"],
        [3, "2026-09-28T10:00:00Z", "PRESENT"],
        [4, "2026-10-03T13:00:00Z", "PRESENT"],
        [5, "2026-10-05T10:00:00Z", "ABSENT"],
        [6, "2026-10-10T13:00:00Z", "PRESENT"],
        [7, "2026-10-12T16:30:00Z", "PRESENT"],
        [8, "2026-10-19T16:30:00Z", "ABSENT"],
        [9, "2026-10-24T13:00:00Z", "ABSENT"],
        [10, "2026-10-26T16:30:00Z", "ABSENT"],
        [11, "2026-10-31T13:00:00Z", "ABSENT"],
        [12, "2026-11-02T16:30:00Z", "ABSENT"],
        // Reinstated 2026-11-07
        [13, "2026-11-07T13:00:00Z", "PRESENT"],
        [14, "2026-11-09T16:30:00Z", "PRESENT"],
        [15, "2026-11-14T13:00:00Z", "PRESENT"],
        [16, "2026-11-16T16:30:00Z", "PRESENT"],
        [17, "2026-11-21T13:00:00Z", "PRESENT"],
        [18, "2026-11-23T16:30:00Z", "PRESENT"],
        [19, "2026-11-26T16:30:00Z", "PRESENT"],
        [20, "2026-11-28T13:00:00Z", "PRESENT"],
        [21, "2026-11-30T16:30:00Z", "PRESENT"],
        // December
        [22, "2026-12-05T13:00:00Z", "PRESENT"],
        [23, "2026-12-12T13:00:00Z", "PRESENT"],
        [24, "2026-12-14T16:30:00Z", "ABSENT"],
        [25, "2026-12-19T13:00:00Z", "ABSENT"],
        [26, "2026-12-20T16:30:00Z", "PRESENT"],
        [27, "2026-12-21T16:30:00Z", "PRESENT"],
      ];

      const allLessons = lessonSpecs.map(([id, iso]) => ({
        id,
        classId,
        branchId,
        startsAt: new Date(iso),
        isFree: false,
        isTeacherAbsent: false,
      }));
      const allAtts = lessonSpecs.map(([lessonId, , status]) => ({
        lessonId,
        studentId,
        status,
      }));

      // 1. Direct classification check with creditResetEvents
      const historyWithEvents = classifyStudentAttendanceHistory({
        lessons: allLessons,
        attendances: allAtts,
        referenceDate: new Date("2026-12-31T23:59:59.999Z"),
        creditResetOffset: 6,
        creditResetEvents,
      });
      const byId = new Map(historyWithEvents.map((h) => [h.lessonId, h]));
      // Pre-reinstatement forgiven absences are SUSPENDED_ABSENCE
      for (const id of [5, 8, 9, 10, 11, 12]) {
        expect(byId.get(id)?.classification).toBe("SUSPENDED_ABSENCE");
        expect(byId.get(id)?.isTeacherPayable).toBe(false);
      }
      // Post-reinstatement December absences MUST be INTERLEAVED_ABSENCE and teacher-payable
      expect(byId.get(24)?.classification).toBe("INTERLEAVED_ABSENCE");
      expect(byId.get(24)?.isTeacherPayable).toBe(true);
      expect(byId.get(25)?.classification).toBe("INTERLEAVED_ABSENCE");
      expect(byId.get(25)?.isTeacherPayable).toBe(true);

      // 2. Fallback heuristic check (without creditResetEvents) must also anchor on the 5-day suspension gap, not the 2-day Dec gap
      const historyFallback = classifyStudentAttendanceHistory({
        lessons: allLessons,
        attendances: allAtts,
        referenceDate: new Date("2026-12-31T23:59:59.999Z"),
        creditResetOffset: 6,
      });
      const byIdFallback = new Map(historyFallback.map((h) => [h.lessonId, h]));
      expect(byIdFallback.get(24)?.classification).toBe("INTERLEAVED_ABSENCE");
      expect(byIdFallback.get(25)?.classification).toBe("INTERLEAVED_ABSENCE");
      expect(byIdFallback.get(12)?.classification).toBe("SUSPENDED_ABSENCE");

      // 3. Full payroll check for December 2026
      const classInfo = {
        id: classId,
        name: "قلقول محاسبة Bac",
        branchId,
        pricePerCycle: 2000, // 500/lesson, teacher 80% = 400/lesson
        isFormation: false,
        enrollments: [
          {
            id: 2980,
            studentId,
            classId,
            status: "ACTIVE",
            payerStatus: "NORMAL",
            enrolledAt: new Date("2026-11-07T13:03:43.502Z"),
            creditResetOffset: 6,
            creditResetEvents,
            transfersTo: [],
            transfersFrom: [],
            payerHistory: [],
            student: { id: studentId, family: null },
          },
        ],
      };

      const vouchers = [
        { id: 1, studentId, classId, paymentType: "TUITION_4SESSION", amount: 3000, issuedAt: new Date("2026-09-19T12:00:00Z"), isVoided: false, isRefund: false, appliedPayerStatus: "NORMAL", effectiveSessionPrice: 500, teacherPayWeight: 1, refunds: [] },
        { id: 2, studentId, classId, paymentType: "TUITION_4SESSION", amount: 3000, issuedAt: new Date("2026-11-07T13:04:20Z"), isVoided: false, isRefund: false, appliedPayerStatus: "NORMAL", effectiveSessionPrice: 500, teacherPayWeight: 1, refunds: [] },
        { id: 3, studentId, classId, paymentType: "TUITION_4SESSION", amount: 3000, issuedAt: new Date("2026-11-28T14:02:46Z"), isVoided: false, isRefund: false, appliedPayerStatus: "NORMAL", effectiveSessionPrice: 500, teacherPayWeight: 1, refunds: [] },
        { id: 4, studentId, classId, paymentType: "TUITION_4SESSION", amount: 3000, issuedAt: new Date("2026-12-19T14:34:05Z"), isVoided: false, isRefund: false, appliedPayerStatus: "NORMAL", effectiveSessionPrice: 500, teacherPayWeight: 1, refunds: [] },
      ];

      const decLessons = allLessons
        .filter((l) => l.id >= 22)
        .map((l) => ({
          ...l,
          isExtra: l.id === 26,
          isCatchUp: false,
          branch: { name: "ANNEX" },
          class: classInfo,
          attendances: allAtts.filter((a) => a.lessonId === l.id),
          vouchers: [],
        }));

      const classHistoryMap = new Map<number, any>([
        [
          classId,
          {
            lessons: allLessons,
            attendances: allAtts,
            catchUps: [],
            classInfo,
            vouchers,
          },
        ],
      ]);

      const decPayroll = await computeTeacherPayrollFromData({
        startDate: new Date("2026-12-01T00:00:00Z"),
        endDate: new Date("2026-12-31T23:59:59.999Z"),
        groupFilter: "all",
        teacher,
        lessons: decLessons,
        teacherClasses: [{ id: classId, isFormation: false }],
        salaryAdvancesList: [],
        photocopyChargesList: [],
        catchUpVisitors: [],
        catchUpsForMissedLessons: [],
        bookVouchers: [],
        formationClasses: [],
        prefetchedFormationData: [[], []],
        classHistoryMap,
        lessonByIdMap: new Map(decLessons.map((l) => [l.id, l])),
      });

      expect(decPayroll !== null).toBe(true);
      expect(decPayroll!.groupBreakdown![0].payableLessonsCount).toBe(6);
      expect(decPayroll!.grossAmount).toBeCloseTo(2400, 0.01); // 6 * 400 DA
    });

    test("CRS-02: Unpaid PRESENT debt included in creditResetOffset never leaks onto future post-reinstatement absences", () => {
      // Student had 1 unpaid PRESENT + 2 ABSENT before Nov 20 reinstatement (creditResetOffset = 3, clearedCount = 3).
      // Only 2 explicit ABSENT lessons exist before Nov 20; the leftover 1 debt was an unpaid PRESENT.
      // When student later misses Dec 10 and returns Dec 17, Dec 10 MUST remain INTERLEAVED_ABSENCE (not stolen by leftover 1!).
      const lessons = [
        { id: 1, startsAt: new Date("2026-10-01T10:00:00Z") },
        { id: 2, startsAt: new Date("2026-10-08T10:00:00Z") },
        { id: 3, startsAt: new Date("2026-10-15T10:00:00Z") },
        { id: 4, startsAt: new Date("2026-10-22T10:00:00Z") },
        { id: 5, startsAt: new Date("2026-11-20T10:00:00Z") },
        { id: 6, startsAt: new Date("2026-12-10T10:00:00Z") },
        { id: 7, startsAt: new Date("2026-12-17T10:00:00Z") },
      ];
      const attendances = [
        { lessonId: 1, status: "PRESENT" },
        { lessonId: 2, status: "PRESENT" },
        { lessonId: 3, status: "ABSENT" },
        { lessonId: 4, status: "ABSENT" },
        { lessonId: 5, status: "PRESENT" },
        { lessonId: 6, status: "ABSENT" },
        { lessonId: 7, status: "PRESENT" },
      ];

      const history = classifyStudentAttendanceHistory({
        lessons,
        attendances,
        referenceDate: new Date("2026-12-31T23:59:59Z"),
        creditResetOffset: 3,
        creditResetEvents: [{ resetAt: "2026-11-20T09:00:00Z", clearedCount: 3 }],
      });
      const byId = new Map(history.map((h) => [h.lessonId, h]));

      expect(byId.get(3)?.classification).toBe("SUSPENDED_ABSENCE");
      expect(byId.get(4)?.classification).toBe("SUSPENDED_ABSENCE");
      expect(byId.get(6)?.classification).toBe("INTERLEAVED_ABSENCE");
      expect(byId.get(6)?.isTeacherPayable).toBe(true);
    });

    test("CRS-03: Multiple reinstatements anchor each clearance to its own date and ignore positive-credit logs", () => {
      const events = parseCreditResetEventsFromAuditLogs([
        {
          id: 1,
          action: "REINSTATE_ENROLLMENT",
          oldValue: "status:SUSPENDED,priorCredit:-1",
          newValue: "status:ACTIVE,payerStatus:NORMAL,creditResetOffset:1",
          timestamp: "2026-10-20T10:00:00Z",
        },
        {
          id: 2,
          action: "REINSTATE_ENROLLMENT",
          oldValue: "status:SUSPENDED,priorCredit:2",
          newValue: "status:ACTIVE,payerStatus:NORMAL,creditResetOffset:1",
          timestamp: "2026-11-01T10:00:00Z",
        },
        {
          id: 3,
          action: "REINSTATE_ENROLLMENT",
          oldValue: "status:SUSPENDED,priorCredit:-1",
          newValue: "status:ACTIVE,payerStatus:NORMAL,creditResetOffset:2",
          timestamp: "2026-11-24T10:00:00Z",
        },
      ]);

      expect(events.length).toBe(2);
      expect(events[0].clearedCount).toBe(1);
      expect(events[1].clearedCount).toBe(1);

      const lessons = [
        { id: 1, startsAt: new Date("2026-10-01T10:00:00Z") },
        { id: 2, startsAt: new Date("2026-10-15T10:00:00Z") },
        { id: 3, startsAt: new Date("2026-10-20T14:00:00Z") },
        { id: 4, startsAt: new Date("2026-11-20T10:00:00Z") },
        { id: 5, startsAt: new Date("2026-11-24T14:00:00Z") },
        { id: 6, startsAt: new Date("2026-12-05T10:00:00Z") },
        { id: 7, startsAt: new Date("2026-12-12T10:00:00Z") },
      ];
      const attendances = [
        { lessonId: 1, status: "PRESENT" },
        { lessonId: 2, status: "ABSENT" },
        { lessonId: 3, status: "PRESENT" },
        { lessonId: 4, status: "ABSENT" },
        { lessonId: 5, status: "PRESENT" },
        { lessonId: 6, status: "ABSENT" },
        { lessonId: 7, status: "PRESENT" },
      ];

      const history = classifyStudentAttendanceHistory({
        lessons,
        attendances,
        referenceDate: new Date("2026-12-31T23:59:59Z"),
        creditResetOffset: 2,
        creditResetEvents: events,
      });
      const byId = new Map(history.map((h) => [h.lessonId, h]));

      expect(byId.get(2)?.classification).toBe("SUSPENDED_ABSENCE");
      expect(byId.get(4)?.classification).toBe("SUSPENDED_ABSENCE");
      expect(byId.get(6)?.classification).toBe("INTERLEAVED_ABSENCE");
      expect(byId.get(6)?.isTeacherPayable).toBe(true);
    });

    test("CRS-04: Payment-only reinstatement before next return still marks prior trailing absences as SUSPENDED_ABSENCE", () => {
      const lessons = [
        { id: 1, startsAt: new Date("2026-11-07T10:00:00Z") },
        { id: 2, startsAt: new Date("2026-11-14T10:00:00Z") },
        { id: 3, startsAt: new Date("2026-11-21T10:00:00Z") },
        { id: 4, startsAt: new Date("2026-11-28T10:00:00Z") },
        { id: 5, startsAt: new Date("2026-12-05T10:00:00Z") },
        { id: 6, startsAt: new Date("2026-12-12T10:00:00Z") },
      ];
      const attendances = [
        { lessonId: 1, status: "PRESENT" },
        { lessonId: 2, status: "ABSENT" },
        { lessonId: 3, status: "ABSENT" },
        { lessonId: 4, status: "ABSENT" },
        { lessonId: 5, status: "ABSENT" },
        { lessonId: 6, status: "ABSENT" },
      ];

      // Reinstated via payment on Dec 11 (clearing the 4 absences Nov 14..Dec 5), then absent Dec 12
      const history = classifyStudentAttendanceHistory({
        lessons,
        attendances,
        referenceDate: new Date("2026-12-20T23:59:59Z"),
        creditResetOffset: 4,
        creditResetEvents: [{ resetAt: "2026-12-11T07:09:00Z", clearedCount: 4 }],
      });
      const byId = new Map(history.map((h) => [h.lessonId, h]));

      for (const id of [2, 3, 4, 5]) {
        expect(byId.get(id)?.classification).toBe("SUSPENDED_ABSENCE");
        expect(byId.get(id)?.isHeld).toBe(false);
      }
      // Post-reinstatement absence on Dec 12 remains TRAILING_ABSENCE_HELD
      expect(byId.get(6)?.classification).toBe("TRAILING_ABSENCE_HELD");
      expect(byId.get(6)?.isHeld).toBe(true);
    });
  });

  await runner.runQueuedTests();
}

if (process.argv[1]?.endsWith("credit-reset-suspended-absence.test.ts")) {
  runCreditResetSuspendedAbsenceTests().then(() => {
    const ok = runner.printSummaryReport();
    process.exit(ok ? 0 : 1);
  });
}
