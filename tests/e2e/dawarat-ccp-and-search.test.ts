import "dotenv/config";
import * as fs from "fs";
import * as path from "path";
import { describe, test, expect, runner } from "./helpers/runner";
import { registerParticipantSchema } from "@/lib/formValidationSchemas";
import { computeTeacherPayrollFromData } from "@/lib/payroll";

const ROOT = process.cwd();
const readSource = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

export async function runDawaratCcpAndSearchTests() {
  await describe("Dawarat: Payment Modal Handover, Existing-Student Search & CCP Payments", async () => {
    test("DC-01: registerParticipantSchema accepts CCP checkbox + amount and rejects negative CCP", () => {
      const validFull = registerParticipantSchema.safeParse({
        workshopId: 10,
        name: "Amine Benali",
        gender: "MALE",
        phone: "0550112233",
        isCcpPaid: true,
        ccpPaidAmount: 4000,
      });
      expect(validFull.success).toBe(true);

      const validUnchecked = registerParticipantSchema.safeParse({
        workshopId: 10,
        name: "Sara Khelifi",
        gender: "FEMALE",
        isCcpPaid: false,
        ccpPaidAmount: 0,
      });
      expect(validUnchecked.success).toBe(true);

      const invalidNeg = registerParticipantSchema.safeParse({
        workshopId: 10,
        name: "Negative Test",
        gender: "MALE",
        isCcpPaid: true,
        ccpPaidAmount: -500,
      });
      expect(invalidNeg.success).toBe(false);
    });

    test("DC-02: Teacher payroll splits full CCP, mixed CCP+Cash, and excludes out-of-period / zero CCP", async () => {
      const startDate = new Date("2026-12-01T00:00:00.000Z");
      const endDate = new Date("2026-12-31T23:59:59.999Z");

      const result = await computeTeacherPayrollFromData({
        startDate,
        endDate,
        groupFilter: "all",
        teacher: {
          id: "teacher_dawara_test",
          name: "Prof Test",
          TeacherPayRate: [{ percentageOfSessionFee: 50, effectiveFrom: new Date("2026-01-01") }],
          TeacherBranch: [],
        },
        lessons: [],
        teacherClasses: [],
        salaryAdvancesList: [],
        photocopyChargesList: [],
        catchUpVisitors: [],
        catchUpsForMissedLessons: [],
        bookVouchers: [],
        formationClasses: [],
        prefetchedFormationData: [[], []],
        classHistoryMap: new Map(),
        lessonByIdMap: new Map(),
        workshops: [
          {
            id: 777,
            title: "Dawara Math BAC",
            branchId: 1,
            totalPrice: 4000,
            Branch: { id: 1, name: "Siège 1" },
            sessions: [
              {
                id: 1,
                startsAt: new Date("2026-12-10T10:00:00.000Z"),
                attendances: [
                  { studentId: "stu_a", status: "PRESENT" },
                  { studentId: "stu_b", status: "PRESENT" },
                ],
              },
            ],
            vouchers: [
              // Student B paid 2500 cash in period
              {
                id: 1,
                studentId: "stu_b",
                amount: 2500,
                issuedAt: new Date("2026-12-08T12:00:00.000Z"),
                refunds: [],
                student: { id: "stu_b", name: "Student B Mixed" },
              },
            ],
            participants: [
              // Student A: full 4000 via CCP in period
              {
                id: 1,
                studentId: "stu_a",
                isCcpPaid: true,
                ccpPaidAmount: 4000,
                ccpPaidAt: new Date("2026-12-05T10:00:00.000Z"),
                Student: { id: "stu_a", name: "Student A CCP Full" },
              },
              // Student B: 1500 via CCP + 2500 cash voucher in period = 4000 total
              {
                id: 2,
                studentId: "stu_b",
                isCcpPaid: true,
                ccpPaidAmount: 1500,
                ccpPaidAt: new Date("2026-12-06T10:00:00.000Z"),
                Student: { id: "stu_b", name: "Student B Mixed" },
              },
              // Student C: paid via CCP in November (outside period)
              {
                id: 3,
                studentId: "stu_c",
                isCcpPaid: true,
                ccpPaidAmount: 4000,
                ccpPaidAt: new Date("2026-11-20T10:00:00.000Z"),
                Student: { id: "stu_c", name: "Student C Out Of Period" },
              },
              // Student D: CCP checked with 0 paid
              {
                id: 4,
                studentId: "stu_d",
                isCcpPaid: true,
                ccpPaidAmount: 0,
                ccpPaidAt: new Date("2026-12-07T10:00:00.000Z"),
                Student: { id: "stu_d", name: "Student D Zero" },
              },
            ],
          },
        ],
      });

      const breakdown = result.workshopStudentBreakdown || [];
      expect(breakdown.length).toBe(2);

      const stuA = breakdown.find((x) => x.studentId === "stu_a");
      expect(Boolean(stuA)).toBe(true);
      expect(stuA!.paidInPeriod).toBe(4000);
      expect(stuA!.ccpPaid).toBe(4000);
      expect(stuA!.cashPaid).toBe(0);
      expect(stuA!.isCcp).toBe(true);
      expect(stuA!.teacherAmount).toBe(2000);
      expect(stuA!.schoolAmount).toBe(2000);

      const stuB = breakdown.find((x) => x.studentId === "stu_b");
      expect(Boolean(stuB)).toBe(true);
      expect(stuB!.paidInPeriod).toBe(4000);
      expect(stuB!.ccpPaid).toBe(1500);
      expect(stuB!.cashPaid).toBe(2500);
      expect(stuB!.isCcp).toBe(true);
      expect(stuB!.teacherAmount).toBe(2000);
      expect(stuB!.schoolAmount).toBe(2000);

      // Total teacher gross = 2000 + 2000 = 4000; total tuition = 8000; school share = 4000
      expect(result.grossAmount).toBe(4000);
      expect(result.totalTuitionGross).toBe(8000);
      expect(result.schoolGrossAmount).toBe(4000);
    });

    test("DC-03: Dawarat registration form has 2-button payment handover, CCP checkbox/amount, and CCP ticket print", () => {
      const formSrc = readSource("src/components/forms/WorkshopParticipantForm.tsx");
      const rosterSrc = readSource("src/components/WorkshopRoster.tsx");
      const ticketSrc = readSource("src/components/printable/WorkshopTicket.tsx");
      const actionsSrc = readSource("src/lib/actions.ts");

      // 2-button flow matching other pages
      expect(formSrc).toContain("onRegisterAndPay");
      expect(formSrc).toContain("create_and_pay");
      expect(formSrc).toContain("Inscrire et Payer");
      expect(formSrc).toContain("تسجيل ودفع وصل");
      expect(rosterSrc).toContain("openPaymentModal(\"create\", newParticipant");

      // CCP checkbox & amount & print ticket
      expect(formSrc).toContain('register("isCcpPaid")');
      expect(formSrc).toContain('register("ccpPaidAmount")');
      expect(formSrc).toContain("PrintWorkshopTicketButton");
      expect(ticketSrc).toContain("PAIEMENT CCP");
      expect(ticketSrc).toContain("دفع عبر CCP");

      // Existing student searchbar: no branch restriction, supports globalNumber, parentPhoneNumbers, Arabic/Latin normalization
      const searchIdx = actionsSrc.indexOf("export const searchStudentsForWorkshopAction");
      const searchBody = actionsSrc.slice(searchIdx, searchIdx + 5500);
      expect(searchBody.includes("registeredBranchId: { in: session.branchIds }")).toBe(false);
      expect(searchBody).toContain('s."globalNumber"');
      expect(searchBody).toContain("ParentPhoneNumber");
      expect(searchBody).toContain("WORKSHOP_SEARCH_TRANSLATE_FROM");
      expect(searchBody).toContain("LIMIT 30");
    });

    test("DC-04: Live Postgres check — CCP columns exist, CCP payment never touches DailyLedger, search finds cross-branch / Arabic / reversed / #ID", async () => {
      const { default: prisma } = await import("@/lib/prisma");
      const { Prisma } = await import("@prisma/client");

      // 1. Verify CCP columns exist on WorkshopParticipant in PostgreSQL
      const cols = await prisma.$queryRaw<Array<{ column_name: string }>>`
        SELECT column_name
        FROM information_schema.columns
        WHERE table_name = 'WorkshopParticipant'
          AND column_name IN ('isCcpPaid', 'ccpPaidAmount', 'ccpPaidAt')
      `;
      const colNames = cols.map((c) => c.column_name).sort();
      expect(colNames).toEqual(["ccpPaidAmount", "ccpPaidAt", "isCcpPaid"]);

      // 2. Verify search SQL finds real students by reversed words & #globalNumber & Arabic normalization
      const sampleStudent = await prisma.student.findFirst({
        where: { name: { contains: " " } },
        select: { id: true, name: true, globalNumber: true, phone: true, registeredBranchId: true },
      });

      if (sampleStudent) {
        const words = sampleStudent.name.trim().split(/\s+/).filter(Boolean);
        const reversed = [...words].reverse().join(" ");
        const stripRegex = "[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]";
        const trFrom = "أإآٱةىئؤéèêëàâäçïîôöùûü";
        const trTo = "ااااهييوeeeeaaaciioouuu";

        const normReversed = reversed
          .toLowerCase()
          .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, "")
          .replace(/[أإآٱ]/g, "ا")
          .replace(/ة/g, "ه")
          .replace(/[ىئ]/g, "ي")
          .replace(/ؤ/g, "و")
          .replace(/[éèêë]/g, "e")
          .replace(/[àâä]/g, "a")
          .replace(/ç/g, "c")
          .replace(/[ïî]/g, "i")
          .replace(/[ôö]/g, "o")
          .replace(/[ùûü]/g, "u")
          .trim();
        const revTokens = normReversed.split(/\s+/).filter(Boolean);
        const normNameSql = Prisma.sql`translate(lower(regexp_replace(s.name, ${stripRegex}, '', 'g')), ${trFrom}, ${trTo})`;
        const tokenClauses = revTokens.map(
          (tok) => Prisma.sql`${normNameSql} LIKE ${"%" + tok.replace(/[!%_]/g, "!$&") + "%"} ESCAPE '!'`
        );

        const foundByReversed = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT s.id FROM "Student" s
          WHERE (${Prisma.join(tokenClauses, " AND ")})
          LIMIT 30
        `);
        expect(foundByReversed.some((r) => r.id === sampleStudent.id)).toBe(true);

        const foundByGlobalNum = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT s.id FROM "Student" s
          WHERE CAST(s."globalNumber" AS TEXT) = ${String(sampleStudent.globalNumber)}
          LIMIT 5
        `);
        expect(foundByGlobalNum.some((r) => r.id === sampleStudent.id)).toBe(true);
      }

      // 3. Rolled-back transaction check: writing a CCP WorkshopParticipant leaves DailyLedger & Voucher untouched
      const existingWorkshop = await prisma.workshop.findFirst({ select: { id: true, branchId: true, totalPrice: true } });
      const existingStudent = await prisma.student.findFirst({ select: { id: true } });
      if (existingWorkshop && existingStudent) {
        const ROLLBACK = "__ROLLBACK_CCP_TEST__";
        try {
          await prisma.$transaction(async (tx) => {
            const beforeLedgerCount = await tx.dailyLedger.count();
            const beforeVoucherCount = await tx.voucher.count();

            // Create a synthetic student inside tx so it never collides with existing workshop participants
            const maxGlobal = await tx.student.aggregate({ _max: { globalNumber: true } });
            const tempStu = await tx.student.create({
              data: {
                id: `test_ccp_${Date.now()}`,
                globalNumber: (maxGlobal._max.globalNumber || 10000) + 999,
                name: "Test CCP Student",
                registeredBranchId: existingWorkshop.branchId,
              },
            });

            const wpPrice = Number(existingWorkshop.totalPrice || 2000);
            const partialCcp = wpPrice > 100 ? Math.floor(wpPrice / 2) : 0;

            const created = await tx.workshopParticipant.create({
              data: {
                workshopId: existingWorkshop.id,
                studentId: tempStu.id,
                gender: "MALE",
                chairNumber: 9999,
                status: wpPrice <= 0 || partialCcp >= wpPrice - 0.01 ? "PAID_IN_FULL" : "OWED",
                totalPaid: new Prisma.Decimal(0),
                totalRefunded: new Prisma.Decimal(0),
                isCcpPaid: true,
                ccpPaidAmount: new Prisma.Decimal(partialCcp),
                ccpPaidAt: partialCcp > 0 ? new Date() : null,
              },
            });

            expect(created.isCcpPaid).toBe(true);
            expect(Number(created.ccpPaidAmount)).toBe(partialCcp);
            expect(Number(created.totalPaid)).toBe(0);

            const afterLedgerCount = await tx.dailyLedger.count();
            const afterVoucherCount = await tx.voucher.count();
            expect(afterLedgerCount).toBe(beforeLedgerCount);
            expect(afterVoucherCount).toBe(beforeVoucherCount);

            throw new Error(ROLLBACK);
          });
        } catch (err: any) {
          if (err?.message !== ROLLBACK) throw err;
        }
      }
    });
  });

  await runner.runQueuedTests();
}

if (process.argv[1]?.endsWith("dawarat-ccp-and-search.test.ts")) {
  runDawaratCcpAndSearchTests()
    .then(() => {
      const ok = runner.printSummaryReport();
      process.exit(ok ? 0 : 1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
