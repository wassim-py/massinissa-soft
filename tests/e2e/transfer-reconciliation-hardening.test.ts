import * as fs from "fs";
import * as path from "path";
import { describe, test, expect, runner } from "./helpers/runner";
import {
  computeStudentCreditAndSessions,
  resolveCurrentTransferInStartMs,
  resolveSameTeacherHeldPresenceAnchorMs,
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

    test("TRH-08: Source enrollment excludes absorbedHeldSessions from attendedSessions so source + destination cards never double-count", () => {
      const srcLessons = [
        { id: 1, startsAt: new Date("2026-11-07T12:30:00Z"), isFree: false, isTeacherAbsent: false },
        { id: 2, startsAt: new Date("2026-11-14T12:30:00Z"), isFree: false, isTeacherAbsent: false },
        { id: 3, startsAt: new Date("2026-11-21T12:30:00Z"), isFree: false, isTeacherAbsent: false },
        { id: 4, startsAt: new Date("2026-11-28T12:30:00Z"), isFree: false, isTeacherAbsent: false },
      ];
      const srcMetrics = computeStudentCreditAndSessions({
        pricePerCycle: 2500,
        payerStatus: "NORMAL",
        tuitionVouchers: [
          { id: 1, amount: 2500, paymentType: "TUITION_4SESSION", issuedAt: new Date("2026-10-01T10:00:00Z"), effectiveSessionPrice: 625, appliedPayerStatus: "NORMAL" },
          { id: 2, amount: 2500, paymentType: "TUITION_4SESSION", issuedAt: new Date("2026-12-04T06:40:00Z"), effectiveSessionPrice: 625, appliedPayerStatus: "NORMAL" },
        ],
        transfersOut: [
          {
            transferredSessions: 6,
            amount: 3750,
            transferredAt: new Date("2026-12-04T06:41:00Z"),
            notes: "[SAME_TEACHER_HELD:2]",
          },
        ],
        attendances: [
          { lessonId: 1, status: "PRESENT" },
          { lessonId: 2, status: "PRESENT" },
          { lessonId: 3, status: "ABSENT" },
          { lessonId: 4, status: "ABSENT" },
        ],
        lessons: srcLessons,
        enrolledAt: new Date("2026-10-01T10:00:00Z"),
        enrollmentStatus: "TRANSFERRED",
      });

      // 8 paid - 6 transferredOut - 2 settled = 0; absorbedHeldSessions = 2 must NOT inflate attendedSessions to 4
      expect(srcMetrics.purchasedSessions).toBe(8);
      expect(srcMetrics.transferredOut).toBe(6);
      expect(srcMetrics.absorbedHeldSessions).toBe(2);
      expect(srcMetrics.attendedSessions).toBe(2);
      expect(srcMetrics.netSessions).toBe(0);

      const destLessons = [
        { id: 10, startsAt: new Date("2026-12-04T06:30:00Z"), isFree: false, isTeacherAbsent: false },
        { id: 11, startsAt: new Date("2026-12-11T06:30:00Z"), isFree: false, isTeacherAbsent: false },
        { id: 12, startsAt: new Date("2026-12-18T06:30:00Z"), isFree: false, isTeacherAbsent: false },
      ];
      const destMetrics = computeStudentCreditAndSessions({
        pricePerCycle: 2500,
        payerStatus: "NORMAL",
        tuitionVouchers: [],
        transfersIn: [
          {
            transferredSessions: 6,
            amount: 3750,
            transferredAt: new Date("2026-12-04T06:41:00Z"),
            notes: "[SAME_TEACHER_HELD:2]",
            fromEnrollment: { class: { id: 17, pricePerCycle: 2500 } },
          },
        ],
        attendances: [
          { lessonId: 10, status: "PRESENT" },
          { lessonId: 11, status: "PRESENT" },
          { lessonId: 12, status: "PRESENT" },
        ],
        lessons: destLessons,
        enrolledAt: new Date("2026-12-04T06:40:56Z"),
        enrollmentStatus: "ACTIVE",
      });

      expect(destMetrics.sameTeacherHeldSessions).toBe(2);
      expect(destMetrics.attendedSessions).toBe(5); // 3 PRESENT + 2 carried-over held
      expect(destMetrics.netSessions).toBe(1); // 6 - 5
      // Source (2) + Dest (5) = 7 total sessions (2 src PRESENT + 2 carried held + 3 dest PRESENT), zero double-count
      expect(srcMetrics.attendedSessions + destMetrics.attendedSessions).toBe(7);
    });

    test("TRH-09: Recreated same-teacher transfer >2h after attended lessons still resolves SAME_TEACHER_HELD in billing & payroll, while A->B->A stays strict", async () => {
      // Enrolled Dec 04, attended Dec 04, Dec 11, Dec 18 06:30Z; admin cancels & recreates transfer at Dec 18 11:00Z (>4h after lesson!)
      const recreatedTransfer = {
        id: 396,
        transferredSessions: 4,
        amount: 2500,
        transferredAt: new Date("2026-12-18T11:00:00Z"),
        notes: "[SAME_TEACHER_HELD:2]",
        fromEnrollment: { class: { id: 17, pricePerCycle: 2500 } },
      };
      const enrolledDec4 = new Date("2026-12-04T06:40:56Z");

      // Anchor must fall back to enrolledAt - 2h when no prior transfer-out exists
      const anchor = resolveSameTeacherHeldPresenceAnchorMs({
        transfersIn: [recreatedTransfer],
        transfersOut: [],
        enrolledAt: enrolledDec4,
      });
      expect(anchor).toBe(enrolledDec4.getTime() - 2 * 60 * 60 * 1000);

      // Round-trip A -> B -> A must STILL anchor on the return transfer, NOT the ancient enrolledAt
      const roundTripAnchor = resolveSameTeacherHeldPresenceAnchorMs({
        transfersIn: [recreatedTransfer],
        transfersOut: [{ transferredAt: new Date("2026-11-15T10:00:00Z") }],
        enrolledAt: new Date("2026-10-01T10:00:00Z"),
      });
      expect(roundTripAnchor).toBe(recreatedTransfer.transferredAt.getTime() - 2 * 60 * 60 * 1000);

      const decLessons = [
        { id: 1276, classId: 18, branchId: 4, startsAt: new Date("2026-12-04T06:30:00Z"), isFree: false, isExtra: false, isCatchUp: false, isTeacherAbsent: false },
        { id: 1508, classId: 18, branchId: 4, startsAt: new Date("2026-12-11T06:30:00Z"), isFree: false, isExtra: false, isCatchUp: false, isTeacherAbsent: false },
        { id: 1939, classId: 18, branchId: 4, startsAt: new Date("2026-12-18T06:30:00Z"), isFree: false, isExtra: false, isCatchUp: false, isTeacherAbsent: false },
      ];
      const metrics = computeStudentCreditAndSessions({
        pricePerCycle: 2500,
        payerStatus: "NORMAL",
        tuitionVouchers: [],
        transfersIn: [recreatedTransfer],
        attendances: decLessons.map((l) => ({ lessonId: l.id, status: "PRESENT" })),
        lessons: decLessons,
        enrolledAt: enrolledDec4,
        enrollmentStatus: "ACTIVE",
      });

      expect(metrics.openEndedHeldSessions).toBe(0);
      expect(metrics.sameTeacherHeldSessions).toBe(2);
      expect(metrics.attendedSessions).toBe(5);
      expect(metrics.netSessions).toBe(-1);
      expect(metrics.netRefundableSessions).toBe(-1);

      // Verify payroll Condition D STILL resolves the 2 carried-over held slots + 2 covered PRESENT slots = 4 paid slots (2000 DA at 80% of 625)
      const studentId = "stu_recreated_transfer";
      const teacher = {
        id: "tch_nadhir",
        name: "بوعبدالله نذير",
        TeacherPayRate: [{ percentageOfSessionFee: 80, effectiveFrom: new Date("2026-01-01T00:00:00Z") }],
        TeacherBranch: [{ branchId: 4, payRate: null, Branch: { id: 4, name: "Local4" } }],
        teacherClassRates: [],
      };
      const classInfo = {
        id: 18,
        name: "نذير رياضيات bac ف1",
        branchId: 4,
        pricePerCycle: 2500,
        isFormation: false,
        enrollments: [
          {
            id: 3534,
            studentId,
            classId: 18,
            status: "ACTIVE",
            payerStatus: "NORMAL",
            enrolledAt: enrolledDec4,
            creditResetOffset: 0,
            transfersTo: [recreatedTransfer],
            transfersFrom: [],
            payerHistory: [],
            student: { id: studentId, family: null },
          },
        ],
      };
      const periodLessons = decLessons.map((l) => ({
        ...l,
        branch: { name: "Local4" },
        class: classInfo,
        attendances: [{ studentId, lessonId: l.id, status: "PRESENT", isRevisionVisitor: false }],
        vouchers: [],
      }));
      const classHistoryMap = new Map<number, any>([
        [
          18,
          {
            lessons: decLessons,
            attendances: decLessons.map((l) => ({ lessonId: l.id, studentId, status: "PRESENT", isRevisionVisitor: false })),
            catchUps: [],
            classInfo,
            vouchers: [],
          },
        ],
      ]);
      const payroll = await computeTeacherPayrollFromData({
        startDate: new Date("2026-12-01T00:00:00Z"),
        endDate: new Date("2026-12-31T23:59:59Z"),
        groupFilter: "all",
        teacher,
        lessons: periodLessons,
        teacherClasses: [{ id: 18, isFormation: false }],
        salaryAdvancesList: [],
        photocopyChargesList: [],
        catchUpVisitors: [],
        catchUpsForMissedLessons: [],
        bookVouchers: [],
        formationClasses: [],
        prefetchedFormationData: [[], []],
        classHistoryMap,
        lessonByIdMap: new Map(periodLessons.map((pl) => [pl.id, pl])),
      });

      // 4 paid slots transferred in (2 Condition D held + 2 Dec PRESENT; 3rd Dec PRESENT is unpaid slot #5): 4 * 500 DA = 2000 DA
      expect(payroll!.grossAmount).toBeCloseTo(2000, 0.01);
    });

    test("TRH-10: Pre-enrollment auto-save guard and same-teacher transfer UI messaging invariants", () => {
      const actionsSrc = fs.readFileSync(path.resolve(process.cwd(), "src/lib/actions.ts"), "utf8");
      expect(actionsSrc.includes('AND e."enrolledAt" <= l."endsAt"')).toBe(true);
      expect(actionsSrc.includes("new Date(e.enrolledAt).getTime() <= lessonEndsAtMs")).toBe(true);

      const spdSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/StudentPaymentDetails.tsx"), "utf8");
      expect(spdSrc.includes("sameTeacherHeldSessions")).toBe(true);
      expect(spdSrc.includes("isSameTeacherTarget")).toBe(true);

      const pgSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/PaymentGrid.tsx"), "utf8");
      expect(pgSrc.includes("sameTeacherHeldSessions")).toBe(true);
      expect(pgSrc.includes("isSameTeacherTarget")).toBe(true);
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
