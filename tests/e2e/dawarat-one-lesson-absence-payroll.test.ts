import "dotenv/config";
import * as fs from "fs";
import * as path from "path";
import { describe, test, expect, runner } from "./helpers/runner";
import { computeTeacherPayrollFromData, calculateTeacherPayroll } from "@/lib/payroll";

const ROOT = process.cwd();
const readSource = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makeBasePayrollParams(workshops: any[]) {
  return {
    startDate: new Date("2026-12-01T00:00:00.000Z"),
    endDate: new Date("2026-12-31T23:59:59.999Z"),
    groupFilter: "all" as const,
    teacher: {
      id: "teacher_dawara_absence_test",
      name: "Prof Dawara Test",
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
    prefetchedFormationData: [[], []] as [any[], any[]],
    classHistoryMap: new Map(),
    lessonByIdMap: new Map(),
    workshops,
  };
}

export async function runDawaratOneLessonAbsencePayrollTests() {
  await describe("Dawarat: One-Lesson Dawra Unpaid Absences in Teacher Payroll", async () => {
    test("D1L-01: One-lesson dawra pays ONLY PRESENT students; explicit ABSENT & unrecorded get 0 teacher/school share but stay in breakdown", async () => {
      const result = await computeTeacherPayrollFromData(
        makeBasePayrollParams([
          {
            id: 901,
            title: "Dawara Espagnol BAC",
            branchId: 1,
            totalPrice: 1000,
            Branch: { id: 1, name: "ANNEX" },
            sessions: [
              {
                id: 5001,
                startsAt: new Date("2026-12-21T08:00:00.000Z"),
                attendances: [
                  { studentId: "stu_present_cash", status: "PRESENT" },
                  { studentId: "stu_present_ccp", status: "PRESENT" },
                  { studentId: "stu_absent_cash", status: "ABSENT" },
                  // stu_unrecorded_mixed intentionally has NO attendance row (auto-save no-show)
                ],
              },
            ],
            vouchers: [
              {
                id: 1,
                studentId: "stu_present_cash",
                amount: 1000,
                issuedAt: new Date("2026-12-14T10:00:00.000Z"),
                refunds: [],
                student: { id: "stu_present_cash", name: "Present Cash" },
              },
              {
                id: 2,
                studentId: "stu_absent_cash",
                amount: 1000,
                issuedAt: new Date("2026-12-14T11:00:00.000Z"),
                refunds: [],
                student: { id: "stu_absent_cash", name: "Absent Cash" },
              },
              {
                id: 3,
                studentId: "stu_unrecorded_mixed",
                amount: 600,
                issuedAt: new Date("2026-12-15T10:00:00.000Z"),
                refunds: [],
                student: { id: "stu_unrecorded_mixed", name: "Unrecorded Mixed" },
              },
            ],
            participants: [
              {
                id: 10,
                studentId: "stu_present_ccp",
                isCcpPaid: true,
                ccpPaidAmount: 1000,
                ccpPaidAt: new Date("2026-12-15T09:00:00.000Z"),
                Student: { id: "stu_present_ccp", name: "Present CCP" },
              },
              {
                id: 11,
                studentId: "stu_unrecorded_mixed",
                isCcpPaid: true,
                ccpPaidAmount: 400,
                ccpPaidAt: new Date("2026-12-15T09:30:00.000Z"),
                Student: { id: "stu_unrecorded_mixed", name: "Unrecorded Mixed" },
              },
            ],
          },
        ])
      );

      expect(Boolean(result)).toBe(true);
      const breakdown = result!.workshopStudentBreakdown || [];
      expect(breakdown.length).toBe(4);

      const presentCash = breakdown.find((x) => x.studentId === "stu_present_cash")!;
      expect(presentCash.isOneLessonWorkshop).toBe(true);
      expect(presentCash.attendanceStatus).toBe("PRESENT");
      expect(presentCash.isAbsentUnpaid).toBe(false);
      expect(presentCash.paidInPeriod).toBe(1000);
      expect(presentCash.teacherAmount).toBe(500);
      expect(presentCash.schoolAmount).toBe(500);

      const presentCcp = breakdown.find((x) => x.studentId === "stu_present_ccp")!;
      expect(presentCcp.attendanceStatus).toBe("PRESENT");
      expect(presentCcp.isAbsentUnpaid).toBe(false);
      expect(presentCcp.teacherAmount).toBe(500);
      expect(presentCcp.schoolAmount).toBe(500);

      const absentCash = breakdown.find((x) => x.studentId === "stu_absent_cash")!;
      expect(absentCash.isOneLessonWorkshop).toBe(true);
      expect(absentCash.attendanceStatus).toBe("ABSENT");
      expect(absentCash.isAbsentUnpaid).toBe(true);
      expect(absentCash.paidInPeriod).toBe(1000);
      expect(absentCash.teacherAmount).toBe(0);
      expect(absentCash.schoolAmount).toBe(0);

      const unrecordedMixed = breakdown.find((x) => x.studentId === "stu_unrecorded_mixed")!;
      expect(unrecordedMixed.isOneLessonWorkshop).toBe(true);
      expect(unrecordedMixed.attendanceStatus).toBe("NOT_RECORDED");
      expect(unrecordedMixed.isAbsentUnpaid).toBe(true);
      expect(unrecordedMixed.paidInPeriod).toBe(1000);
      expect(unrecordedMixed.teacherAmount).toBe(0);
      expect(unrecordedMixed.schoolAmount).toBe(0);

      // Totals exclude both absent & unrecorded participants from teacher AND school share
      expect(result!.grossAmount).toBe(1000);
      expect(result!.schoolGrossAmount).toBe(1000);
      expect(result!.totalTuitionGross).toBe(2000);
      expect(result!.totalSessions).toBe(1);

      expect(result!.groupBreakdown?.length).toBe(1);
      expect(result!.groupBreakdown![0].payableLessonsCount).toBe(2);
      expect(result!.groupBreakdown![0].courseSessionsCount).toBe(1);
      expect(result!.groupBreakdown![0].amount).toBe(1000);
      expect(result!.groupBreakdown![0].schoolAmount).toBe(1000);
      expect(result!.groupBreakdown![0].tuitionGross).toBe(2000);

      expect(result!.branchBreakdown.length).toBe(1);
      expect(result!.branchBreakdown[0].amount).toBe(1000);
      expect(result!.branchBreakdown[0].schoolAmount).toBe(1000);
      expect(result!.branchBreakdown[0].tuitionAmount).toBe(2000);
    });

    test("D1L-02: Upcoming one-lesson dawra with 0 attendance pays 0 DZD and does not inflate session count, while listing paid students as unrecorded", async () => {
      const result = await computeTeacherPayrollFromData(
        makeBasePayrollParams([
          {
            id: 902,
            title: "Bac دورة اللغة العربية",
            branchId: 2,
            totalPrice: 1000,
            Branch: { id: 2, name: "AMPHI" },
            sessions: [
              {
                id: 5002,
                startsAt: new Date("2026-12-27T08:00:00.000Z"),
                attendances: [],
              },
            ],
            vouchers: [
              {
                id: 20,
                studentId: "stu_1",
                amount: 1000,
                issuedAt: new Date("2026-12-10T10:00:00.000Z"),
                refunds: [],
                student: { id: "stu_1", name: "Student 1" },
              },
              {
                id: 21,
                studentId: "stu_2",
                amount: 1000,
                issuedAt: new Date("2026-12-12T10:00:00.000Z"),
                refunds: [],
                student: { id: "stu_2", name: "Student 2" },
              },
            ],
            participants: [],
          },
        ])
      );

      expect(result!.grossAmount).toBe(0);
      expect(result!.schoolGrossAmount).toBe(0);
      expect(result!.totalTuitionGross).toBe(0);
      expect(result!.totalSessions).toBe(0);
      expect(result!.groupBreakdown?.length).toBe(0);
      expect(result!.branchBreakdown.length).toBe(0);

      const breakdown = result!.workshopStudentBreakdown || [];
      expect(breakdown.length).toBe(2);
      for (const row of breakdown) {
        expect(row.isOneLessonWorkshop).toBe(true);
        expect(row.attendanceStatus).toBe("NOT_RECORDED");
        expect(row.isAbsentUnpaid).toBe(true);
        expect(row.paidInPeriod).toBe(1000);
        expect(row.teacherAmount).toBe(0);
        expect(row.schoolAmount).toBe(0);
      }
    });

    test("D1L-03: One-lesson dawra where attendance was recorded and ALL paid students were ABSENT pays 0 DZD with 0 payable lessons", async () => {
      const result = await computeTeacherPayrollFromData(
        makeBasePayrollParams([
          {
            id: 903,
            title: "Dawara All Absent",
            branchId: 1,
            totalPrice: 1000,
            Branch: { id: 1, name: "ANNEX" },
            sessions: [
              {
                id: 5003,
                startsAt: new Date("2026-12-18T10:00:00.000Z"),
                attendances: [
                  { studentId: "stu_a", status: "ABSENT" },
                  { studentId: "stu_b", status: "ABSENT" },
                ],
              },
            ],
            vouchers: [
              {
                id: 30,
                studentId: "stu_a",
                amount: 1000,
                issuedAt: new Date("2026-12-15T10:00:00.000Z"),
                refunds: [],
                student: { id: "stu_a", name: "Absent A" },
              },
              {
                id: 31,
                studentId: "stu_b",
                amount: 1000,
                issuedAt: new Date("2026-12-16T10:00:00.000Z"),
                refunds: [],
                student: { id: "stu_b", name: "Absent B" },
              },
            ],
            participants: [],
          },
        ])
      );

      expect(result!.grossAmount).toBe(0);
      expect(result!.schoolGrossAmount).toBe(0);
      expect(result!.totalTuitionGross).toBe(0);
      expect(result!.totalSessions).toBe(1);
      expect(result!.groupBreakdown?.length).toBe(1);
      expect(result!.groupBreakdown![0].courseSessionsCount).toBe(1);
      expect(result!.groupBreakdown![0].payableLessonsCount).toBe(0);
      expect(result!.groupBreakdown![0].amount).toBe(0);
      expect(result!.groupBreakdown![0].schoolAmount).toBe(0);

      expect(result!.workshopStudentBreakdown?.length).toBe(2);
      expect(result!.workshopStudentBreakdown!.every((r) => r.isAbsentUnpaid && r.attendanceStatus === "ABSENT")).toBe(true);
    });

    test("D1L-04: Multi-lesson dawra (>=2 total sessions, even if only 1 session is in period) still pays teacher regardless of absences", async () => {
      const result = await computeTeacherPayrollFromData(
        makeBasePayrollParams([
          {
            id: 904,
            title: "Dawara Multi-Séances",
            branchId: 1,
            totalPrice: 2000,
            Branch: { id: 1, name: "ECOLE" },
            sessions: [
              // Session 1 in November (outside Dec period)
              {
                id: 5004,
                startsAt: new Date("2026-11-28T10:00:00.000Z"),
                attendances: [
                  { studentId: "stu_absent_all", status: "ABSENT" },
                  { studentId: "stu_mixed_att", status: "PRESENT" },
                ],
              },
              // Session 2 in December (only 1 session in period, but workshop has 2 total sessions!)
              {
                id: 5005,
                startsAt: new Date("2026-12-05T10:00:00.000Z"),
                attendances: [
                  { studentId: "stu_absent_all", status: "ABSENT" },
                  { studentId: "stu_mixed_att", status: "ABSENT" },
                ],
              },
            ],
            vouchers: [
              {
                id: 40,
                studentId: "stu_absent_all",
                amount: 2000,
                issuedAt: new Date("2026-12-01T10:00:00.000Z"),
                refunds: [],
                student: { id: "stu_absent_all", name: "Absent All" },
              },
              {
                id: 41,
                studentId: "stu_mixed_att",
                amount: 2000,
                issuedAt: new Date("2026-12-02T10:00:00.000Z"),
                refunds: [],
                student: { id: "stu_mixed_att", name: "Mixed Att" },
              },
              {
                id: 42,
                studentId: "stu_no_att",
                amount: 2000,
                issuedAt: new Date("2026-12-03T10:00:00.000Z"),
                refunds: [],
                student: { id: "stu_no_att", name: "No Att" },
              },
            ],
            participants: [],
          },
        ])
      );

      expect(result!.grossAmount).toBe(3000);
      expect(result!.schoolGrossAmount).toBe(3000);
      expect(result!.totalTuitionGross).toBe(6000);
      expect(result!.totalSessions).toBe(1);
      expect(result!.groupBreakdown![0].payableLessonsCount).toBe(3);
      expect(result!.workshopStudentBreakdown?.length).toBe(3);
      expect(result!.workshopStudentBreakdown!.every((r) => !r.isAbsentUnpaid && r.teacherAmount === 1000 && r.schoolAmount === 1000)).toBe(true);
    });

    test("D1L-05: UI displays absent badges and excludes absent amounts from totals; attendance actions revalidate payroll & finance", () => {
      const uiSrc = readSource("src/components/teachers/TeacherPayrollSection.tsx");
      const actionsSrc = readSource("src/lib/actions.ts");

      expect(uiSrc).toContain("wsb.isAbsentUnpaid");
      expect(uiSrc).toContain("Absent (non pointé)");
      expect(uiSrc).toContain("غائب (لم يُسجّل)");
      expect(uiSrc).toContain("excludedAbsentPaidTotal");
      expect(uiSrc).toContain("recognizedPaidTotal");

      const saveIdx = actionsSrc.indexOf("export const saveWorkshopAttendance");
      const singleIdx = actionsSrc.indexOf("export const markSingleWorkshopAttendanceAction");
      const saveBody = actionsSrc.slice(saveIdx, singleIdx);
      expect(saveBody).toContain('safeRevalidatePath("/list/payroll")');
      expect(saveBody).toContain('safeRevalidatePath("/list/finance")');
      expect(saveBody).toContain("safeRevalidatePath(`/list/teachers/${workshopSession.workshop.teacherId}`)");

      const singleBody = actionsSrc.slice(singleIdx, singleIdx + 5500);
      expect(singleBody).toContain('safeRevalidatePath("/list/payroll")');
      expect(singleBody).toContain('safeRevalidatePath("/list/finance")');
      expect(singleBody).toContain("safeRevalidatePath(`/list/teachers/${workshopSession.workshop.teacherId}`)");
    });

    test("D1L-06: Live Postgres check — real 1-lesson dawra with an absent paid student excludes that student from teacher & school totals", async () => {
      const { default: prisma } = await import("@/lib/prisma");

      const workshops = await prisma.workshop.findMany({
        where: { teacherId: { not: null } },
        include: {
          sessions: { include: { attendances: true } },
          vouchers: {
            where: { paymentType: "WORKSHOP", isVoided: false, isRefund: false, status: { not: "REFUNDED" } },
            include: { refunds: true },
          },
        },
      });

      // Find any real 1-lesson workshop that has at least 1 ABSENT student with a net-positive voucher
      const candidate = workshops.find((w) => {
        if (w.sessions.length !== 1 || !w.teacherId) return false;
        const absentIds = new Set(
          w.sessions[0].attendances.filter((a) => a.status === "ABSENT").map((a) => a.studentId)
        );
        return w.vouchers.some((v) => {
          const refunded = v.refunds.reduce((s, r) => s + Number(r.amount || 0), 0);
          return absentIds.has(v.studentId) && Number(v.amount || 0) - refunded > 0;
        });
      });

      if (!candidate) {
        // No live 1-lesson workshop with an absent paid student in current DB snapshot; unit cases D1L-01..04 still cover it
        return;
      }

      const absentStudentIds = new Set(
        candidate.sessions[0].attendances.filter((a) => a.status === "ABSENT").map((a) => a.studentId)
      );
      const absentVoucher = candidate.vouchers.find((v) => {
        const refunded = v.refunds.reduce((s, r) => s + Number(r.amount || 0), 0);
        return absentStudentIds.has(v.studentId) && Number(v.amount || 0) - refunded > 0;
      })!;

      const vDate = new Date(absentVoucher.issuedAt);
      const startDate = new Date(Date.UTC(vDate.getUTCFullYear(), vDate.getUTCMonth(), 1, 0, 0, 0, 0));
      const endDate = new Date(Date.UTC(vDate.getUTCFullYear(), vDate.getUTCMonth() + 1, 0, 23, 59, 59, 999));

      const calc = await calculateTeacherPayroll(candidate.teacherId!, startDate, endDate, "formation");
      expect(Boolean(calc)).toBe(true);

      const wsRows = (calc!.workshopStudentBreakdown || []).filter((r) => r.workshopId === candidate.id);
      const absentRow = wsRows.find((r) => r.studentId === absentVoucher.studentId);
      expect(Boolean(absentRow)).toBe(true);
      expect(absentRow!.isOneLessonWorkshop).toBe(true);
      expect(absentRow!.attendanceStatus).toBe("ABSENT");
      expect(absentRow!.isAbsentUnpaid).toBe(true);
      expect(absentRow!.teacherAmount).toBe(0);
      expect(absentRow!.schoolAmount).toBe(0);

      const presentRows = wsRows.filter((r) => !r.isAbsentUnpaid);
      const expectedWsTeacher = Math.round(presentRows.reduce((s, r) => s + r.teacherAmount, 0) * 100) / 100;
      const expectedWsSchool = Math.round(presentRows.reduce((s, r) => s + r.schoolAmount, 0) * 100) / 100;

      const wsGroupLine = (calc!.groupBreakdown || []).find(
        (g) => g.className === `${candidate.title} (Dawarat)`
      );
      expect(Boolean(wsGroupLine)).toBe(true);
      expect(wsGroupLine!.payableLessonsCount).toBe(presentRows.length);
      expect(wsGroupLine!.amount).toBe(expectedWsTeacher);
      expect(wsGroupLine!.schoolAmount).toBe(expectedWsSchool);
    });
  });

  await runner.runQueuedTests();
}

if (process.argv[1]?.endsWith("dawarat-one-lesson-absence-payroll.test.ts")) {
  runDawaratOneLessonAbsencePayrollTests()
    .then(() => {
      const ok = runner.printSummaryReport();
      process.exit(ok ? 0 : 1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
