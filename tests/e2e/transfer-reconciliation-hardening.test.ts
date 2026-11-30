import * as fs from "fs";
import * as path from "path";
import { describe, test, expect, runner } from "./helpers/runner";
import {
  computeStudentCreditAndSessions,
  resolveCurrentTransferInStartMs,
  computeMaxAllowedSameTeacherHeld,
  rewriteSameTeacherHeldNote,
} from "@/lib/studentBilling";

if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/massinissa_test";
}

export async function runTransferReconciliationHardeningTests() {
  const { computeTeacherPayrollFromData } = await import("@/lib/payroll");

  await describe("Transfer Reconciliation Hardening: cycleRemainingFee, Incremental Transfers & SAME_TEACHER_HELD", async () => {
    test("TRH-01: Same-price transfer of non-4-multiple sessions (e.g. 5s or 3s) does NOT create phantom cycleRemainingFee", () => {
      // Mirrors #872 دنش محمد وسيم: 5 same-price sessions transferred into 2500 DA group, 0 vouchers, 2 PRESENT + 1 SAME_TEACHER_HELD
      const lessons = [
        { id: 1, startsAt: new Date("2026-11-21T12:30:00Z"), isFree: false, isTeacherAbsent: false },
        { id: 2, startsAt: new Date("2026-11-28T12:30:00Z"), isFree: false, isTeacherAbsent: false },
      ];
      const metrics = computeStudentCreditAndSessions({
        pricePerCycle: 2500,
        payerStatus: "NORMAL",
        tuitionVouchers: [],
        transfersIn: [
          {
            transferredSessions: 5,
            amount: 3125,
            transferredAt: new Date("2026-11-21T12:58:12Z"),
            notes: "[SAME_TEACHER_HELD:1]",
            fromEnrollment: { class: { id: 174, pricePerCycle: 2500 } },
          },
        ],
        attendances: [
          { lessonId: 1, status: "PRESENT" },
          { lessonId: 2, status: "PRESENT" },
        ],
        lessons,
        enrolledAt: new Date("2026-11-21T12:58:11Z"),
        enrollmentStatus: "ACTIVE",
      });

      expect(metrics.transferredIn).toBe(5);
      expect(metrics.attendedSessions).toBe(3); // 2 PRESENT + 1 SAME_TEACHER_HELD
      expect(metrics.netSessions).toBe(2);
      expect(metrics.status).toBe("PAID");
      expect(metrics.cycleRemainingFee).toBe(0);
    });

    test("TRH-02: Same-price transfer + partial voucher computes exact voucher remainder (800 DA + 1s transfer -> 1700 DA remaining, not 1075 DA)", () => {
      // Mirrors #857 حميمص هبة الرحمان: 1 same-price session transferred + 800 DA partial voucher on 2500 DA group
      const lessons = [
        { id: 10, startsAt: new Date("2026-11-27T06:30:00Z"), isFree: false, isTeacherAbsent: false },
      ];
      const beforeCompletion = computeStudentCreditAndSessions({
        pricePerCycle: 2500,
        payerStatus: "NORMAL",
        tuitionVouchers: [
          {
            id: 8905,
            amount: 800,
            paymentType: "TUITION_4SESSION",
            issuedAt: new Date("2026-11-27T06:47:06Z"),
            effectiveSessionPrice: 625,
            appliedPayerStatus: "NORMAL",
          },
        ],
        transfersIn: [
          {
            transferredSessions: 1,
            amount: 625,
            transferredAt: new Date("2026-11-27T06:48:04Z"),
            notes: "[SAME_TEACHER_HELD:2]",
            fromEnrollment: { class: { id: 17, pricePerCycle: 2500 } },
          },
        ],
        attendances: [{ lessonId: 10, status: "PRESENT" }],
        lessons,
        enrolledAt: new Date("2026-11-27T06:48:03Z"),
        enrollmentStatus: "ACTIVE",
      });

      expect(beforeCompletion.purchasedSessions).toBe(1);
      expect(beforeCompletion.transferredIn).toBe(1);
      expect(beforeCompletion.attendedSessions).toBe(3);
      expect(beforeCompletion.netSessions).toBe(-1);
      expect(beforeCompletion.cycleRemainingFee).toBe(1700);
      expect(beforeCompletion.slotSchedule.unconvertedPartialCashDzd).toBe(175);

      // Once student pays the remaining 1700 DA (800 + 1700 = 2500 DA), cycleRemainingFee becomes 0 and netSessions becomes +2
      const afterCompletion = computeStudentCreditAndSessions({
        pricePerCycle: 2500,
        payerStatus: "NORMAL",
        tuitionVouchers: [
          {
            id: 8905,
            amount: 800,
            paymentType: "TUITION_4SESSION",
            issuedAt: new Date("2026-11-27T06:47:06Z"),
            effectiveSessionPrice: 625,
            appliedPayerStatus: "NORMAL",
          },
          {
            id: 9999,
            amount: 1700,
            paymentType: "TUITION_4SESSION",
            issuedAt: new Date("2026-11-29T10:00:00Z"),
            effectiveSessionPrice: 625,
            appliedPayerStatus: "NORMAL",
          },
        ],
        transfersIn: [
          {
            transferredSessions: 1,
            amount: 625,
            transferredAt: new Date("2026-11-27T06:48:04Z"),
            notes: "[SAME_TEACHER_HELD:2]",
            fromEnrollment: { class: { id: 17, pricePerCycle: 2500 } },
          },
        ],
        attendances: [{ lessonId: 10, status: "PRESENT" }],
        lessons,
        enrolledAt: new Date("2026-11-27T06:48:03Z"),
        enrollmentStatus: "ACTIVE",
      });

      expect(afterCompletion.purchasedSessions).toBe(4);
      expect(afterCompletion.netSessions).toBe(2);
      expect(afterCompletion.cycleRemainingFee).toBe(0);
    });

    test("TRH-03: Cross-price transfer still preserves partial-cycle completion remainder (2000 DA -> 2500 DA class = 500 DA remaining)", () => {
      const metrics = computeStudentCreditAndSessions({
        pricePerCycle: 2500,
        payerStatus: "NORMAL",
        tuitionVouchers: [],
        transfersIn: [
          {
            transferredSessions: 4,
            amount: 2000,
            transferredAt: new Date("2026-11-20T10:00:00Z"),
            notes: "[PRICE_DIFF_VIREMENT]",
            fromEnrollment: { class: { id: 19, pricePerCycle: 2000 } },
          },
        ],
        attendances: [],
        lessons: [],
        enrolledAt: new Date("2026-11-20T10:00:00Z"),
        enrollmentStatus: "ACTIVE",
      });

      expect(metrics.transferredIn).toBe(3); // floor(2000 / 625) = 3 + 125 DA unconverted
      expect(metrics.cycleRemainingFee).toBe(500); // 2500 - 2000
    });

    test("TRH-04: resolveCurrentTransferInStartMs anchors on stint start for incremental transfers and on return for A->B->A", () => {
      // Incremental transfer (no prior transfer-out): Friday + Saturday follow-up -> anchors on Friday
      const fri = new Date("2026-11-27T06:43:30Z").getTime();
      const sat = new Date("2026-11-28T14:13:35Z").getTime();
      expect(
        resolveCurrentTransferInStartMs(
          [{ transferredAt: new Date(fri) }, { transferredAt: new Date(sat) }],
          []
        )
      ).toBe(fri);

      // Round-trip A -> B -> A with follow-up top-up: Out Oct 15, In Nov 20, Top-up Nov 22 -> anchors on Nov 20
      const oct15 = new Date("2026-10-15T10:00:00Z").getTime();
      const nov20 = new Date("2026-11-20T10:00:00Z").getTime();
      const nov22 = new Date("2026-11-22T10:00:00Z").getTime();
      expect(
        resolveCurrentTransferInStartMs(
          [{ transferredAt: new Date(nov20) }, { transferredAt: new Date(nov22) }],
          [{ transferredAt: new Date(oct15) }]
        )
      ).toBe(nov20);
    });

    test("TRH-05: Incremental transfer on Day 2 with [SAME_TEACHER_HELD:1] still resolves via Day 1 presence in billing AND payroll", async () => {
      // Student transfers in on Nov 27 (2s), attends Nov 27 (PRESENT), then gets follow-up transfer on Nov 28 (1s, [SAME_TEACHER_HELD:1])
      const lessonFri = {
        id: 1146,
        classId: 18,
        branchId: 4,
        startsAt: new Date("2026-11-27T06:30:00Z"),
        isFree: false,
        isExtra: false,
        isCatchUp: false,
        isTeacherAbsent: false,
      };
      const transfersIn = [
        {
          id: 320,
          transferredSessions: 2,
          amount: 1250,
          transferredAt: new Date("2026-11-27T06:43:30Z"),
          notes: null,
          fromEnrollment: { class: { id: 174, pricePerCycle: 2500 } },
        },
        {
          id: 346,
          transferredSessions: 1,
          amount: 625,
          transferredAt: new Date("2026-11-28T14:13:35Z"),
          notes: "[SAME_TEACHER_HELD:1]",
          fromEnrollment: { class: { id: 174, pricePerCycle: 2500 } },
        },
      ];

      const metrics = computeStudentCreditAndSessions({
        pricePerCycle: 2500,
        payerStatus: "NORMAL",
        tuitionVouchers: [],
        transfersIn,
        attendances: [{ lessonId: 1146, status: "PRESENT" }],
        lessons: [lessonFri],
        enrolledAt: new Date("2026-11-27T06:43:29Z"),
        enrollmentStatus: "ACTIVE",
      });

      // Nov 27 presence must resolve the SAME_TEACHER_HELD carried by the Nov 28 follow-up transfer!
      expect(metrics.openEndedHeldSessions).toBe(0);
      expect(metrics.netSessions).toBe(1); // 3 transferred - (1 PRESENT + 1 resolved held)
      expect(metrics.netRefundableSessions).toBe(1); // NOT 2 (held was resolved!)
      expect(metrics.cycleRemainingFee).toBe(0);

      // Verify payroll ALSO resolves Condition D (+500 DA at 80% of 625 DA) in November!
      const studentId = "stu_inc_transfer";
      const teacher = {
        id: "tch_nadhir",
        name: "بوعبدالله نذير",
        TeacherPayRate: [{ percentageOfSessionFee: 80, effectiveFrom: new Date("2026-01-01T00:00:00Z") }],
        TeacherBranch: [{ branchId: 4, payRate: null, Branch: { id: 4, name: "Local4" } }],
        teacherClassRates: [],
      };
      const classInfo = {
        id: 18,
        name: "نذير 3ثانوي الجمعة",
        branchId: 4,
        pricePerCycle: 2500,
        isFormation: false,
        enrollments: [
          {
            id: 3354,
            studentId,
            classId: 18,
            status: "ACTIVE",
            payerStatus: "NORMAL",
            enrolledAt: new Date("2026-11-27T06:43:29Z"),
            creditResetOffset: 0,
            transfersTo: transfersIn,
            transfersFrom: [],
            payerHistory: [],
            student: { id: studentId, family: null },
          },
        ],
      };
      const periodLesson = {
        ...lessonFri,
        branch: { name: "Local4" },
        class: classInfo,
        attendances: [{ studentId, lessonId: 1146, status: "PRESENT", isRevisionVisitor: false }],
        vouchers: [],
      };
      const classHistoryMap = new Map<number, any>([
        [
          18,
          {
            lessons: [lessonFri],
            attendances: [{ lessonId: 1146, studentId, status: "PRESENT", isRevisionVisitor: false }],
            catchUps: [],
            classInfo,
            vouchers: [],
          },
        ],
      ]);
      const payroll = await computeTeacherPayrollFromData({
        startDate: new Date("2026-11-01T00:00:00Z"),
        endDate: new Date("2026-11-30T23:59:59Z"),
        groupFilter: "all",
        teacher,
        lessons: [periodLesson],
        teacherClasses: [{ id: 18, isFormation: false }],
        salaryAdvancesList: [],
        photocopyChargesList: [],
        catchUpVisitors: [],
        catchUpsForMissedLessons: [],
        bookVouchers: [],
        formationClasses: [],
        prefetchedFormationData: [[], []],
        classHistoryMap,
        lessonByIdMap: new Map([[1146, periodLesson]]),
      });

      // 500 DA for Nov 27 PRESENT + 500 DA for Condition D [SAME_TEACHER_HELD:1] = 1000 DA!
      expect(payroll!.grossAmount).toBeCloseTo(1000, 0.01);
    });

    test("TRH-06: computeMaxAllowedSameTeacherHeld & rewriteSameTeacherHeldNote prevent stale double-charges across all cases", () => {
      // #872 BEFORE DB fix (after deleting #924: 16 paid, 4 tOut, 11P + 1A -> netRef=1, held=1 -> maxAllowed=0!)
      expect(computeMaxAllowedSameTeacherHeld({ openEndedHeldSessions: 1, netRefundableSessions: 1 })).toBe(0);
      // #872 AFTER DB fix (16 paid, 5 tOut, 11P + 1A -> netRef=0, held=1 -> maxAllowed=1)
      expect(computeMaxAllowedSameTeacherHeld({ openEndedHeldSessions: 1, netRefundableSessions: 0 })).toBe(1);
      // #872 if final absence 10/11 is later deleted (held=0, netRef=0 -> maxAllowed=0)
      expect(computeMaxAllowedSameTeacherHeld({ openEndedHeldSessions: 0, netRefundableSessions: 0 })).toBe(0);
      // #857 reconciled (12 paid, 1 tOut, 11P + 2A -> netRef=0, held=2 -> maxAllowed=2)
      expect(computeMaxAllowedSameTeacherHeld({ openEndedHeldSessions: 2, netRefundableSessions: 0 })).toBe(2);
      // #857 if 1 of the 2 absences is deleted (held=1, netRef=0 -> maxAllowed=1)
      expect(computeMaxAllowedSameTeacherHeld({ openEndedHeldSessions: 1, netRefundableSessions: 0 })).toBe(1);

      // Note rewriter strips cleanly at 0 while preserving manual notes
      const noteWithManual =
        "طلب ولي الأمر [تحويل يشمل 2 حصة غياب مفتوح قابلة للاسترجاع / Transfert incluant 2 absence(s) ouverte(s)] [SAME_TEACHER_HELD:2]";
      expect(rewriteSameTeacherHeldNote(noteWithManual, 1)).toBe(
        "طلب ولي الأمر [تحويل يشمل 1 حصة غياب مفتوح قابلة للاسترجاع / Transfert incluant 1 absence(s) ouverte(s)] [SAME_TEACHER_HELD:1]"
      );
      expect(rewriteSameTeacherHeldNote(noteWithManual, 0)).toBe("طلب ولي الأمر");
      expect(
        rewriteSameTeacherHeldNote(
          "[تحويل يشمل 1 حصة غياب مفتوح قابلة للاسترجاع / Transfert incluant 1 absence(s) ouverte(s)] [SAME_TEACHER_HELD:1]",
          0
        )
      ).toBe(null);
    });

    test("TRH-07: Source-code invariants in actions.ts (auto-save respects ATTENDANCE_DELETED, held-tag sync wired, same-teacher closure)", () => {
      const actionsSrc = fs.readFileSync(path.resolve(process.cwd(), "src/lib/actions.ts"), "utf8");
      expect(actionsSrc.includes("syncOutgoingSameTeacherHeldTagsTx")).toBe(true);
      expect(actionsSrc.includes("explicitlyDeletedLogs")).toBe(true);
      expect(actionsSrc.includes("al.action = 'ATTENDANCE_DELETED'")).toBe(true);
      expect(actionsSrc.includes("isSameTeacher && !isTargetAlreadyEnrolled && finalTransferredSessions >= unheldRemaining")).toBe(true);
      expect(actionsSrc.includes("unpaidHeldDeficit")).toBe(true);
    });
  });

  await runner.runQueuedTests();
}

if (process.argv[1]?.endsWith("transfer-reconciliation-hardening.test.ts")) {
  runTransferReconciliationHardeningTests().then(() => {
    const ok = runner.printSummaryReport();
    process.exit(ok ? 0 : 1);
  });
}
