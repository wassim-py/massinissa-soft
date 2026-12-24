import * as fs from "fs";
import * as path from "path";
import { describe, test, expect, runner } from "./helpers/runner";
import { computeStudentCreditAndSessions } from "@/lib/studentBilling";

// Guard Prisma initialization if DATABASE_URL isn't present in an offline test environment
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/massinissa_test";
}

export async function runWhatsAppCreditCountingTests() {
  const { classifyWhatsAppCreditResult } = await import("@/lib/whatsappUtils");

  const mkLesson = (id: number, dayOffset: number, extra: Record<string, any> = {}) => ({
    id,
    startsAt: new Date(Date.UTC(2026, 9, 1 + dayOffset * 7, 13, 0, 0)),
    isFree: false,
    isTeacherAbsent: false,
    ...extra,
  });

  await describe("WhatsApp Credit Counting & False-Positive Prevention", async () => {
    test("WA-01: Paying student with TUITION_4SESSION voucher and remaining lessons is HAS_CREDIT (never zero)", () => {
      const lessons = [mkLesson(1, 0), mkLesson(2, 1), mkLesson(3, 2)];
      const attendances = [
        { lessonId: 1, status: "PRESENT", lesson: lessons[0] },
        { lessonId: 2, status: "PRESENT", lesson: lessons[1] },
      ];
      const credit = computeStudentCreditAndSessions({
        pricePerCycle: 2000,
        isFormation: false,
        payerStatus: "NORMAL",
        tuitionVouchers: [
          { id: 1, paymentType: "TUITION_4SESSION", amount: 2000, isVoided: false, isRefund: false, refunds: [] },
        ],
        attendances,
        lessons,
      });

      const verdict = classifyWhatsAppCreditResult(credit);
      expect(credit.purchasedSessions).toBe(4);
      expect(credit.attendedSessions).toBe(2);
      expect(credit.netSessions).toBe(2);
      expect(verdict.status).toBe("HAS_CREDIT");
      expect(verdict.isZeroOrNegative).toBe(false);
      expect(verdict.netSessions).toBe(2);
    });

    test("WA-02: Student who consumed all 4 paid sessions hits ZERO_OR_NEGATIVE (0 remaining)", () => {
      const lessons = [mkLesson(1, 0), mkLesson(2, 1), mkLesson(3, 2), mkLesson(4, 3)];
      const attendances = lessons.map((l) => ({ lessonId: l.id, status: "PRESENT", lesson: l }));
      const credit = computeStudentCreditAndSessions({
        pricePerCycle: 2000,
        isFormation: false,
        payerStatus: "NORMAL",
        tuitionVouchers: [
          { id: 1, paymentType: "TUITION_4SESSION", amount: 2000, isVoided: false, isRefund: false, refunds: [] },
        ],
        attendances,
        lessons,
      });

      const verdict = classifyWhatsAppCreditResult(credit);
      expect(credit.netSessions).toBe(0);
      expect(verdict.status).toBe("ZERO_OR_NEGATIVE");
      expect(verdict.isZeroOrNegative).toBe(true);
    });

    test("WA-03: Student with negative balance (-1) hits ZERO_OR_NEGATIVE", () => {
      const lessons = [mkLesson(1, 0), mkLesson(2, 1), mkLesson(3, 2), mkLesson(4, 3), mkLesson(5, 4)];
      const attendances = lessons.map((l) => ({ lessonId: l.id, status: "PRESENT", lesson: l }));
      const credit = computeStudentCreditAndSessions({
        pricePerCycle: 2000,
        isFormation: false,
        payerStatus: "NORMAL",
        tuitionVouchers: [
          { id: 1, paymentType: "TUITION_4SESSION", amount: 2000, isVoided: false, isRefund: false, refunds: [] },
        ],
        attendances,
        lessons,
      });

      const verdict = classifyWhatsAppCreditResult(credit);
      expect(credit.netSessions).toBe(-1);
      expect(verdict.status).toBe("ZERO_OR_NEGATIVE");
      expect(verdict.isZeroOrNegative).toBe(true);
    });

    test("WA-04: Multi-cycle paying student (4 cycles = 16 paid, 15 attended -> 1 remaining) is HAS_CREDIT", () => {
      const lessons = Array.from({ length: 15 }, (_, idx) => mkLesson(idx + 1, idx));
      const attendances = lessons.map((l) => ({ lessonId: l.id, status: "PRESENT", lesson: l }));
      const vouchers = Array.from({ length: 4 }, (_, idx) => ({
        id: idx + 1,
        paymentType: "TUITION_4SESSION",
        amount: 2000,
        isVoided: false,
        isRefund: false,
        refunds: [],
      }));

      const credit = computeStudentCreditAndSessions({
        pricePerCycle: 2000,
        isFormation: false,
        payerStatus: "NORMAL",
        tuitionVouchers: vouchers,
        attendances,
        lessons,
      });

      const verdict = classifyWhatsAppCreditResult(credit);
      expect(credit.purchasedSessions).toBe(16);
      expect(credit.attendedSessions).toBe(15);
      expect(credit.netSessions).toBe(1);
      expect(verdict.status).toBe("HAS_CREDIT");
      expect(verdict.isZeroOrNegative).toBe(false);
    });

    test("WA-05: Partial payment (1000 DA of 2000 DA = 2 sessions) is HAS_CREDIT after 1 lesson and ZERO after 2", () => {
      const l1 = mkLesson(1, 0);
      const l2 = mkLesson(2, 1);
      const voucher = {
        id: 1,
        paymentType: "TUITION_4SESSION",
        amount: 1000,
        isVoided: false,
        isRefund: false,
        refunds: [],
      };

      const afterOne = computeStudentCreditAndSessions({
        pricePerCycle: 2000,
        tuitionVouchers: [voucher],
        attendances: [{ lessonId: 1, status: "PRESENT", lesson: l1 }],
        lessons: [l1, l2],
      });
      expect(classifyWhatsAppCreditResult(afterOne).status).toBe("HAS_CREDIT");
      expect(afterOne.netSessions).toBe(1);

      const afterTwo = computeStudentCreditAndSessions({
        pricePerCycle: 2000,
        tuitionVouchers: [voucher],
        attendances: [
          { lessonId: 1, status: "PRESENT", lesson: l1 },
          { lessonId: 2, status: "PRESENT", lesson: l2 },
        ],
        lessons: [l1, l2],
      });
      expect(classifyWhatsAppCreditResult(afterTwo).status).toBe("ZERO_OR_NEGATIVE");
      expect(afterTwo.netSessions).toBe(0);
    });

    test("WA-06: Transferred sessions IN (0 local vouchers, 3 sessions transferred in, 1 attended) is HAS_CREDIT", () => {
      const l1 = mkLesson(1, 1);
      const credit = computeStudentCreditAndSessions({
        pricePerCycle: 2000,
        tuitionVouchers: [],
        transfersIn: [
          {
            transferredSessions: 3,
            amount: 1500,
            transferredAt: new Date(Date.UTC(2026, 9, 1, 9, 0, 0)),
            fromEnrollment: { class: { id: 99, pricePerCycle: 2000 } },
          },
        ],
        attendances: [{ lessonId: 1, status: "PRESENT", lesson: l1 }],
        lessons: [l1],
      });

      const verdict = classifyWhatsAppCreditResult(credit);
      expect(credit.transferredIn).toBe(3);
      expect(credit.netSessions).toBe(2);
      expect(verdict.status).toBe("HAS_CREDIT");
      expect(verdict.isZeroOrNegative).toBe(false);
    });

    test("WA-07: Formation, NON_PAYER, 100% DISCOUNTED, 100% sibling waived, and free classes are EXEMPT (never zero)", () => {
      // 1. Formation
      const formCredit = computeStudentCreditAndSessions({
        pricePerCycle: 12000,
        isFormation: true,
        payerStatus: "NORMAL",
        tuitionVouchers: [],
      });
      expect(formCredit.netSessions).toBe(0);
      expect(classifyWhatsAppCreditResult(formCredit).status).toBe("EXEMPT");
      expect(classifyWhatsAppCreditResult(formCredit).isZeroOrNegative).toBe(false);

      // 2. NON_PAYER
      const nonPayerCredit = computeStudentCreditAndSessions({
        pricePerCycle: 2000,
        payerStatus: "NON_PAYER",
        tuitionVouchers: [],
      });
      expect(classifyWhatsAppCreditResult(nonPayerCredit).status).toBe("EXEMPT");
      expect(classifyWhatsAppCreditResult(nonPayerCredit).isZeroOrNegative).toBe(false);

      // 3. 100% DISCOUNTED
      const disc100Credit = computeStudentCreditAndSessions({
        pricePerCycle: 2000,
        payerStatus: "DISCOUNTED",
        discountType: "PERCENT",
        discountValue: 100,
        tuitionVouchers: [],
      });
      expect(classifyWhatsAppCreditResult(disc100Credit).status).toBe("EXEMPT");
      expect(classifyWhatsAppCreditResult(disc100Credit).isZeroOrNegative).toBe(false);

      // 4. 100% Sibling Waived (both when payer is paid and when payer has 0 left)
      const sibWaivedPaid = computeStudentCreditAndSessions({
        pricePerCycle: 2000,
        payerStatus: "NORMAL",
        siblingDiscountPercentage: 100,
        isSiblingWaived: true,
        isPayerActiveAndPaid: true,
        tuitionVouchers: [],
      });
      expect(
        classifyWhatsAppCreditResult(sibWaivedPaid, {
          isSiblingWaived100: true,
          payerRemainingCredit: 3,
        }).status
      ).toBe("EXEMPT");

      const sibWaivedUnpaidPayer = computeStudentCreditAndSessions({
        pricePerCycle: 2000,
        payerStatus: "NORMAL",
        siblingDiscountPercentage: 100,
        isSiblingWaived: true,
        isPayerActiveAndPaid: false,
        tuitionVouchers: [],
      });
      expect(
        classifyWhatsAppCreditResult(sibWaivedUnpaidPayer, {
          isSiblingWaived100: true,
          payerRemainingCredit: 0,
        }).status
      ).toBe("EXEMPT");

      // 5. Free class (pricePerCycle = 0)
      const freeClassCredit = computeStudentCreditAndSessions({
        pricePerCycle: 0,
        payerStatus: "NORMAL",
        tuitionVouchers: [],
      });
      expect(classifyWhatsAppCreditResult(freeClassCredit).status).toBe("EXEMPT");
      expect(classifyWhatsAppCreditResult(freeClassCredit).isZeroOrNegative).toBe(false);
    });

    test("WA-08: 50% sibling discount, partial owner DISCOUNTED, and SCHOOL_FEES_ONLY count paid sessions accurately", () => {
      const l1 = mkLesson(1, 0);
      const l2 = mkLesson(2, 1);
      const twoAtts = [
        { lessonId: 1, status: "PRESENT", lesson: l1 },
        { lessonId: 2, status: "PRESENT", lesson: l2 },
      ];

      // 50% sibling discount: pays 1000 DA -> 4 sessions -> 2 remaining after 2 lessons
      const sib50 = computeStudentCreditAndSessions({
        pricePerCycle: 2000,
        payerStatus: "NORMAL",
        siblingDiscountPercentage: 50,
        isSiblingWaived: false,
        isPayerActiveAndPaid: true,
        tuitionVouchers: [
          { id: 1, paymentType: "TUITION_4SESSION", amount: 1000, isVoided: false, isRefund: false, refunds: [] },
        ],
        attendances: twoAtts,
        lessons: [l1, l2],
      });
      expect(sib50.netSessions).toBe(2);
      expect(classifyWhatsAppCreditResult(sib50).status).toBe("HAS_CREDIT");

      // Owner DISCOUNTED -25% (1500 DA = 4 sessions -> 2 remaining after 2 lessons)
      const disc25 = computeStudentCreditAndSessions({
        pricePerCycle: 2000,
        payerStatus: "DISCOUNTED",
        discountType: "PERCENT",
        discountValue: 25,
        tuitionVouchers: [
          { id: 2, paymentType: "TUITION_4SESSION", amount: 1500, isVoided: false, isRefund: false, refunds: [] },
        ],
        attendances: twoAtts,
        lessons: [l1, l2],
      });
      expect(disc25.netSessions).toBe(2);
      expect(classifyWhatsAppCreditResult(disc25).status).toBe("HAS_CREDIT");

      // SCHOOL_FEES_ONLY (teacher 70%, school 30% -> 600 DA = 4 sessions -> 2 remaining after 2 lessons)
      const sfo = computeStudentCreditAndSessions({
        pricePerCycle: 2000,
        payerStatus: "SCHOOL_FEES_ONLY",
        teacherPercentage: 70,
        tuitionVouchers: [
          { id: 3, paymentType: "TUITION_4SESSION", amount: 600, isVoided: false, isRefund: false, refunds: [] },
        ],
        attendances: twoAtts,
        lessons: [l1, l2],
      });
      expect(sfo.netSessions).toBe(2);
      expect(classifyWhatsAppCreditResult(sfo).status).toBe("HAS_CREDIT");
    });

    test("WA-09: Teacher-absent lessons and revision visitor visits do not consume cycle credits", () => {
      const l1 = mkLesson(1, 0);
      const l2 = mkLesson(2, 1, { isTeacherAbsent: true });
      const l3 = mkLesson(3, 2);
      const credit = computeStudentCreditAndSessions({
        pricePerCycle: 2000,
        tuitionVouchers: [
          { id: 1, paymentType: "TUITION_4SESSION", amount: 2000, isVoided: false, isRefund: false, refunds: [] },
        ],
        attendances: [
          { lessonId: 1, status: "PRESENT", isRevisionVisitor: true, lesson: l1 },
          { lessonId: 2, status: "PRESENT", isRevisionVisitor: false, lesson: l2 },
          { lessonId: 3, status: "PRESENT", isRevisionVisitor: false, lesson: l3 },
        ],
        lessons: [l1, l2, l3],
        enrolledAt: new Date(Date.UTC(2026, 9, 10, 9, 0, 0)),
      });

      const verdict = classifyWhatsAppCreditResult(credit);
      expect(credit.attendedSessions).toBe(1);
      expect(credit.netSessions).toBe(3);
      expect(verdict.status).toBe("HAS_CREDIT");
    });

    test("WA-10: Source-code regression checks (no paymentType:'TUITION', fail-safe JIT, proactive revocations)", () => {
      const root = process.cwd();
      const utilsSrc = fs.readFileSync(path.join(root, "src/lib/whatsappUtils.ts"), "utf8");
      const triggersSrc = fs.readFileSync(path.join(root, "src/lib/whatsappTriggers.ts"), "utf8");
      const actionsSrc = fs.readFileSync(path.join(root, "src/lib/whatsappActions.ts"), "utf8");
      const bridgeSrc = fs.readFileSync(
        path.join(root, "src/app/api/whatsapp/bridge/route.ts"),
        "utf8"
      );
      const mainActionsSrc = fs.readFileSync(path.join(root, "src/lib/actions.ts"), "utf8");

      // 1. Never query non-existent paymentType: "TUITION"
      expect(utilsSrc.includes('paymentType: "TUITION"')).toBe(false);
      expect(utilsSrc.includes('paymentType: "TUITION_4SESSION"')).toBe(true);

      // 2. Canonical inputs included in WhatsApp credit batch evaluator
      expect(utilsSrc.includes("isLessonApplicableToEnrollment")).toBe(true);
      expect(utilsSrc.includes("parseCreditResetEventsFromAuditLogs")).toBe(true);
      expect(utilsSrc.includes("resolvePayerCredit")).toBe(true);
      expect(utilsSrc.includes("transfersTo")).toBe(true);
      expect(utilsSrc.includes("transfersFrom")).toBe(true);
      expect(utilsSrc.includes("payerHistory")).toBe(true);

      // 3. Fail-safe behavior on ERROR in dispatchers and bridge
      expect(actionsSrc.includes('creditEval.status === "ERROR"')).toBe(true);
      expect(actionsSrc.includes("evaluateStudentsWhatsAppCreditBatch")).toBe(true);
      expect(bridgeSrc.includes('creditEval.status === "ERROR"')).toBe(true);

      // 4. Triggers exclude revoked/dismissed rows from deduplication & use batched evaluator
      expect(triggersSrc.includes("evaluateStudentsWhatsAppCreditBatch")).toBe(true);
      expect(triggersSrc.includes('status: { in: ["PENDING_MANUAL", "QUEUED", "SENDING", "SENT"] }')).toBe(true);

      // 5. Payment/transfer/status/attendance mutations proactively revoke settled credit notifications
      expect(mainActionsSrc.includes("revokeSettledCreditNotificationsForStudent")).toBe(true);
      expect(mainActionsSrc.includes("isLessonEligibleForInstantCreditZero")).toBe(true);
    });
  });

  await runner.runQueuedTests();
}

if (process.argv[1]?.endsWith("whatsapp-credit-counting.test.ts")) {
  runWhatsAppCreditCountingTests()
    .then(() => {
      const ok = runner.printSummaryReport();
      process.exit(ok ? 0 : 1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
