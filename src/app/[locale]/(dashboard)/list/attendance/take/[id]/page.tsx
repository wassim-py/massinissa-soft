import prisma from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { notFound } from "next/navigation";
import { getAuthRole, getAuthSession, getActiveBranchId } from "@/lib/auth";
import { canUserAccessBranch } from "@/lib/settings";
import { serializeForClient } from "@/lib/utils";
import AttendanceRoster from "@/components/forms/AttendanceRoster";
import BackButton from "@/components/BackButton";
import { Card, CardContent } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { getTranslations, getLocale } from "next-intl/server";
import { getActiveTrimester, getFixedInscriptionFeeAction, getFormationInscriptionFeeAction } from "@/lib/configurationActions";
import {
  computeStudentConsumedSessions,
  computeStudentCreditAndSessions,
  resolvePayerCredit,
  computeEnrollmentInscriptionStatus,
  isLessonApplicableToEnrollment,
} from "@/lib/studentBilling";
import { resolveOrCreateLessonForDate } from "@/lib/lessonInstances";
import { autoSaveLessonAttendanceAction } from "@/lib/actions";
import { buildVoucherBundleForPrint } from "@/lib/voucherUtils";
import { getAlgiersDateInfo } from "@/lib/algiersDate";

// This is the Server Component that fetches all the necessary data for taking attendance.
const TakeAttendancePage = async (
  props: { 
      params: Promise<{ id: string }>,
      searchParams: Promise<{ [key: string]: string | undefined }>
  }
) => {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const role = await getAuthRole();
  const session = await getAuthSession();
  const activeBranchId = await getActiveBranchId();
  const [fixedInscriptionFee, formationInscriptionFee] = await Promise.all([
    getFixedInscriptionFeeAction(),
    getFormationInscriptionFeeAction(),
  ]);
  const t = await getTranslations("attendance");
  const locale = await getLocale();

  const rawLessonId = parseInt(params.id, 10);
  if (isNaN(rawLessonId)) {
    notFound();
  }

  const lessonId = await resolveOrCreateLessonForDate(rawLessonId, searchParams.date);

  const searchQuery = searchParams.search;

  const [rawLesson, activeTrimester] = await Promise.all([
    prisma.$queryRaw<any[]>`
      SELECT l.*,
             c.name as "className",
             c."pricePerCycle" as "classPrice",
             c."pricePerCycle",
             c."inscriptionFee",
             c."bookFee",
             c."hasBooks",
             c."isFormation",
             c."formationLevelId",
             c."teacherId" as "classTeacherId",
             c."levelId" as "classLevelId",
             c."branchId" as "classBranchId",
             cr."branchId" as "classroomBranchId",
             t.name as "teacherName"
      FROM "Lesson" l
      LEFT JOIN "Class" c ON c.id = l."classId"
      LEFT JOIN "Classroom" cr ON cr.id = l."classroomId"
      LEFT JOIN "Teacher" t ON t.id = l."teacherId"
      WHERE l.id = ${lessonId}
      LIMIT 1
    `,
    getActiveTrimester(),
  ]);

  if (!rawLesson || rawLesson.length === 0) {
    notFound();
  }

  const l = rawLesson[0];

  // Enforce branch-scoped attendance taking:
  // Must be accessible ONLY to the branch where the group will attend (the host branch of the lesson).
  // Branch A admin cannot take attendance for lessons where the group studies on Branch B.
  const attendanceBranchId = l.branchId || l.classroomBranchId;
  const isTeacherOfLesson =
    session.rawRole === "teacher" &&
    (l.teacherId === session.userId || l.classTeacherId === session.userId);

  const hasBranchAccess =
    session.isOwner ||
    isTeacherOfLesson ||
    canUserAccessBranch(session.rawRole, session.branchIds, attendanceBranchId);

  if (!hasBranchAccess) {
    return (
      <Card className="p-8 text-center max-w-md mx-auto my-8 border-border shadow-xs">
        <div className="flex flex-col items-center gap-3">
          <Badge variant="danger" size="md" withDot>
            {locale === "ar" ? "وصول غير مصرح" : "Accès non autorisé"}
          </Badge>
          <p className="text-table-body text-gray-800 font-medium">
            {locale === "ar"
              ? "لا يمكنك تسجيل الحضور لحصة مبرمجة في فرع آخر."
              : "Vous ne pouvez pas enregistrer les présences pour une séance dispensée dans un autre siège."}
          </p>
          <div className="mt-2">
            <BackButton />
          </div>
        </div>
      </Card>
    );
  }

  // Stage 2: Run all lessonId-scoped queries in ONE parallel batch
  const [
    lessonGroups,
    teacherRates,
    catchUpVisitors,
    caughtUpStudents,
    revAttendancesRaw,
    revVouchersRaw,
  ] = await Promise.all([
    prisma.lessonGroup.findMany({
      where: { lessonId: lessonId },
      include: {
        class: {
          select: {
            id: true,
            name: true,
            pricePerCycle: true,
            inscriptionFee: true,
            bookFee: true,
            hasBooks: true,
            isFormation: true,
            formationLevelId: true,
            levelId: true,
            branchId: true,
          },
        },
      },
    }),
    l.teacherId
      ? prisma.teacherPayRate.findMany({
          where: { teacherId: l.teacherId },
          orderBy: { effectiveFrom: "desc" },
          take: 1,
        })
      : Promise.resolve([]),
    prisma.catchUpAttendance.findMany({
      where: { catchUpLessonId: lessonId },
      include: {
        student: {
          include: {
            family: true,
            vouchers: {
              where: { isVoided: false, paymentType: "TUITION_4SESSION" },
              include: { refunds: true },
            },
            attendances: {
              where: { lesson: { isFree: false } },
              include: {
                lesson: {
                  select: {
                    id: true,
                    startsAt: true,
                    isFree: true,
                    isTeacherAbsent: true,
                    classId: true,
                    lessonGroups: { select: { classId: true } },
                  },
                },
              },
            },
            enrollments: {
              include: {
                transfersFrom: true,
                transfersTo: {
                  include: {
                    fromEnrollment: {
                      include: { class: true },
                    },
                  },
                },
                payerHistory: { orderBy: { effectiveFrom: "asc" } },
              },
            },
            catchUpAttendances: {
              include: {
                missedLesson: {
                  select: {
                    id: true,
                    startsAt: true,
                    isFree: true,
                    isTeacherAbsent: true,
                    classId: true,
                    lessonGroups: { select: { classId: true } },
                  },
                },
              },
            },
          },
        },
        missedLesson: {
          include: {
            class: true,
            teacher: true,
            lessonGroups: {
              include: {
                class: {
                  select: {
                    id: true,
                    name: true,
                    pricePerCycle: true,
                    isFormation: true,
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { recordedAt: "asc" },
    }),
    prisma.catchUpAttendance.findMany({
      where: { missedLessonId: lessonId },
      include: {
        catchUpLesson: {
          include: {
            class: { select: { name: true } },
            teacher: { select: { name: true } },
          },
        },
      },
    }),
    prisma.attendance
      .findMany({
        where: { lessonId, isRevisionVisitor: true },
        include: {
          student: {
            select: {
              id: true,
              name: true,
              globalNumber: true,
              phone: true,
            },
          },
        },
      })
      .catch((revErr) => {
        console.error("Error fetching revision visitor attendances:", revErr);
        return [] as any[];
      }),
    prisma.voucher
      .findMany({
        where: {
          lessonId,
          paymentType: "REVISION_SESSION",
          isVoided: false,
          isRefund: false,
        },
        include: {
          student: {
            select: { id: true, name: true, globalNumber: true, phone: true },
          },
          lesson: {
            select: { id: true, startsAt: true, endsAt: true, isExtra: true },
          },
          refunds: true,
          class: {
            include: {
              branch: { select: { id: true, name: true } },
              level: { select: { id: true, name: true } },
            },
          },
          series: {
            include: {
              issuingBranch: { select: { id: true, name: true } },
              targetBranch: { select: { id: true, name: true } },
              level: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: { issuedAt: "desc" },
      })
      .catch((revErr) => {
        console.error("Error fetching revision visitor vouchers:", revErr);
        return [] as any[];
      }),
  ]);

  const allClassIds = Array.from(
    new Set([l.classId, ...lessonGroups.map((g) => g.classId)].filter(Boolean))
  );

  const classesMap = new Map<number, any>();
  const isLessonClassFormation = Boolean(l.isFormation);
  classesMap.set(l.classId, {
    id: l.classId,
    name: l.className || (locale === "ar" ? "قسم" : "Groupe"),
    price: Number(l.classPrice || 0),
    pricePerCycle: Number(l.pricePerCycle || l.classPrice || 0),
    inscriptionFee: isLessonClassFormation
      ? (l.inscriptionFee != null && Number(l.inscriptionFee) > 0 ? Number(l.inscriptionFee) : formationInscriptionFee)
      : (fixedInscriptionFee > 0 ? fixedInscriptionFee : l.inscriptionFee != null ? Number(l.inscriptionFee) : 1000),
    bookFee: l.bookFee != null ? Number(l.bookFee) : 0,
    hasBooks: Boolean(l.hasBooks),
    isFormation: isLessonClassFormation,
    formationLevelId: l.formationLevelId != null ? Number(l.formationLevelId) : null,
    levelId: l.classLevelId != null ? Number(l.classLevelId) : null,
    branchId: l.classBranchId != null ? Number(l.classBranchId) : (l.branchId != null ? Number(l.branchId) : null),
  });

  for (const lg of lessonGroups) {
    if (lg.class && !classesMap.has(lg.class.id)) {
      const isLgFormation = Boolean(lg.class.isFormation);
      classesMap.set(lg.class.id, {
        id: lg.class.id,
        name: lg.class.name,
        price: Number(lg.class.pricePerCycle || 0),
        pricePerCycle: Number(lg.class.pricePerCycle || 0),
        inscriptionFee: isLgFormation
          ? (lg.class.inscriptionFee != null && Number(lg.class.inscriptionFee) > 0 ? Number(lg.class.inscriptionFee) : formationInscriptionFee)
          : (fixedInscriptionFee > 0 ? fixedInscriptionFee : lg.class.inscriptionFee != null ? Number(lg.class.inscriptionFee) : 1000),
        bookFee: lg.class.bookFee != null ? Number(lg.class.bookFee) : 0,
        hasBooks: Boolean(lg.class.hasBooks),
        isFormation: isLgFormation,
        formationLevelId: lg.class.formationLevelId != null ? Number(lg.class.formationLevelId) : null,
        levelId: lg.class.levelId != null ? Number(lg.class.levelId) : null,
        branchId: lg.class.branchId != null ? Number(lg.class.branchId) : null,
      });
    }
  }

  const combinedGroupNames = Array.from(classesMap.values())
    .map((c) => c.name)
    .join(" + ");

  const teacherId = l.classTeacherId || l.teacherId;
  const levelId = l.classLevelId != null ? Number(l.classLevelId) : null;
  const allLevelIds = Array.from(
    new Set(
      [
        levelId,
        ...lessonGroups.map((g) => (g.class?.levelId != null ? Number(g.class.levelId) : null)),
      ].filter((id): id is number => id !== null)
    )
  );

  const bundlePairs = Array.from(
    new Map(
      revVouchersRaw.map((v: any) => [
        `${v.seriesId}_${v.number}`,
        { seriesId: v.seriesId, number: v.number },
      ])
    ).values()
  );

  // Stage 3: Run all allClassIds-scoped queries + revision bundle lookup + candidate enrollments in ONE parallel batch
  const [classRates, groupBooks, bookVouchers, siblingVouchers, candidateEnrollments] =
    await Promise.all([
      prisma.teacherClassRate.findMany({
        where: { classId: { in: allClassIds } },
      }),
      teacherId && (levelId || allLevelIds.length > 0)
        ? prisma.book.findMany({
            where: {
              teacherId,
              levelId: allLevelIds.length > 0 ? { in: allLevelIds } : levelId!,
              ...(activeTrimester
                ? {
                    OR: [{ trimesterId: activeTrimester.id }, { trimesterId: null }],
                  }
                : {}),
            },
            select: { id: true, title: true },
            orderBy: { createdAt: "asc" },
          })
        : Promise.resolve([] as Array<{ id: number; title: string }>),
      activeTrimester
        ? prisma.voucher.findMany({
            where: {
              trimesterId: activeTrimester.id,
              paymentType: "BOOK",
              isVoided: false,
              OR: [
                { classId: { in: allClassIds } },
                ...(teacherId && (levelId || allLevelIds.length > 0)
                  ? [
                      {
                        class: {
                          teacherId,
                          levelId: allLevelIds.length > 0 ? { in: allLevelIds } : levelId!,
                        },
                      },
                    ]
                  : []),
              ],
            },
            select: { studentId: true },
          })
        : Promise.resolve([] as Array<{ studentId: string }>),
      bundlePairs.length > 0
        ? prisma.voucher
            .findMany({
              where: {
                OR: bundlePairs.map((p: any) => ({
                  seriesId: p.seriesId,
                  number: p.number,
                  paymentType: "REVISION_SESSION",
                  isVoided: false,
                  isRefund: false,
                })),
              },
              include: {
                lesson: { select: { id: true, startsAt: true, endsAt: true, isExtra: true } },
                refunds: true,
              },
              orderBy: { id: "asc" },
            })
            .catch(() => [] as any[])
        : Promise.resolve([] as any[]),
      prisma
        .$queryRaw<any[]>`
          SELECT s.id, s.name, s."globalNumber", s.phone,
                 e.id as "enrollmentId", e."classId" as "enrolledClassId", e.status as "enrollmentStatus", e."enrolledAt"
          FROM "Student" s
          JOIN "Enrollment" e ON e."studentId" = s.id
          WHERE e."classId" IN (${Prisma.join(allClassIds)})
            AND (e.status IS NULL OR e.status IN ('ACTIVE', 'SUSPENDED'))
          ORDER BY s."globalNumber" ASC, s.name ASC, e."enrolledAt" DESC
        `
        .catch((err) => {
          console.error("Error fetching students:", err);
          return [] as any[];
        }),
    ]);

  const lesson = {
    id: l.id,
    name: combinedGroupNames || l.className || (locale === "ar" ? "درس" : "Séance"),
    class: {
      id: l.classId,
      name: combinedGroupNames || l.className || (locale === "ar" ? "قسم" : "Groupe"),
      price: Number(l.classPrice || 0),
      pricePerCycle: Number(l.pricePerCycle || l.classPrice || 0),
      inscriptionFee: isLessonClassFormation
        ? (l.inscriptionFee != null && Number(l.inscriptionFee) > 0 ? Number(l.inscriptionFee) : formationInscriptionFee)
        : (fixedInscriptionFee > 0 ? fixedInscriptionFee : l.inscriptionFee != null ? Number(l.inscriptionFee) : 1000),
      bookFee: l.bookFee != null ? Number(l.bookFee) : 0,
      hasBooks: Boolean(l.hasBooks),
      isFormation: isLessonClassFormation,
      formationLevelId: l.formationLevelId != null ? Number(l.formationLevelId) : null,
      levelId: l.classLevelId != null ? Number(l.classLevelId) : null,
      branchId: l.classBranchId != null ? Number(l.classBranchId) : (l.branchId != null ? Number(l.branchId) : null),
      teacherClassRates: classRates,
    },
    subject: { id: l.classId, name: combinedGroupNames || l.className || (locale === "ar" ? "مادة" : "Matière") },
    teacher: {
      id: l.teacherId,
      name: l.teacherName || (locale === "ar" ? "أستاذ" : "Enseignant"),
      surname: "",
      TeacherPayRate: teacherRates,
    },
    startTime: l.startsAt,
    endTime: l.endsAt,
    isExtra: Boolean(l.isExtra),
    isCatchUp: Boolean(l.isCatchUp),
    isFree: Boolean(l.isFree),
    isTeacherAbsent: Boolean(l.isTeacherAbsent),
    extraFee: l.extraFee != null ? Number(l.extraFee) : null,
    branchId: l.branchId != null ? Number(l.branchId) : null,
  };

  const bookPaidStudentIds = new Set<string>(bookVouchers.map((v) => v.studentId));

  const resolveVisitorHomeClass = (v: any) => {
    const mlClassIds = [
      v.missedLesson.classId,
      ...((v.missedLesson as any).lessonGroups?.map((lg: any) => lg.classId) || []),
    ];
    const enrolledHome =
      v.student?.enrollments?.find(
        (e: any) => mlClassIds.includes(e.classId) && e.status === "ACTIVE"
      ) ||
      v.student?.enrollments?.find((e: any) => mlClassIds.includes(e.classId));
    const homeClassId = enrolledHome?.classId ?? v.missedLesson.classId;
    const homeClassObj =
      homeClassId === v.missedLesson.classId
        ? v.missedLesson.class
        : (v.missedLesson as any).lessonGroups?.find(
            (lg: any) => lg.classId === homeClassId
          )?.class || v.missedLesson.class;
    return { homeClassId, homeClassObj, enrollment: enrolledHome };
  };

  const externalCatchUpVisitors = catchUpVisitors.filter(
    (v) => !allClassIds.includes(resolveVisitorHomeClass(v).homeClassId)
  );

  const inGroupCatchUpAttendees = catchUpVisitors.filter(
    (v) => allClassIds.includes(resolveVisitorHomeClass(v).homeClassId)
  );

  const formattedInGroupCatchUps = inGroupCatchUpAttendees.map((v) => {
    const missedDate = new Date(v.missedLesson.startsAt).toLocaleDateString(
      locale === "ar" ? "ar-DZ" : "fr-DZ",
      { weekday: "short", day: "numeric", month: "numeric" }
    );
    const { homeClassObj } = resolveVisitorHomeClass(v);
    return {
      studentId: v.studentId,
      missedLessonId: v.missedLessonId,
      missedStartsAt: v.missedLesson.startsAt,
      missedClassName: homeClassObj?.name || v.missedLesson.class?.name || "",
      missedDateFormatted: missedDate,
    };
  });

  const formattedCatchUpVisitors = externalCatchUpVisitors.map((v) => {
    const s = v.student;
    const { homeClassId: missedClassId, homeClassObj, enrollment: vEnr } =
      resolveVisitorHomeClass(v);
    const payerId = s.family?.payerStudentId;
    const isPayerInMissedClass = Boolean(
      payerId &&
      payerId !== s.id &&
      (s.family as any)?.payerStudent?.enrollments?.some(
        (pe: any) => (pe.classId === missedClassId || pe.class?.id === missedClassId) && (pe.status === "ACTIVE" || !pe.status)
      )
    );
    const isSiblingDiscount = isPayerInMissedClass;
    const siblingDiscountPct = isSiblingDiscount ? Number((s.family as any)?.discountPercentage ?? 50) : 0;
    const isSiblingWaived100 = siblingDiscountPct >= 100;
    const vPayerStatus = vEnr?.payerStatus || s.payerStatus || "NORMAL";

    const vTuitionVouchers = (s.vouchers || []).filter(
      (voucher: any) => voucher.paymentType === "TUITION_4SESSION" && !voucher.isVoided && !voucher.isRefund && (voucher.classId === missedClassId || !voucher.classId)
    );

    const vAttendances = (s.attendances || []).filter((a: any) => {
      if (!a.lesson) return false;
      const inMissedClass =
        a.lesson.classId === missedClassId ||
        a.lesson.lessonGroups?.some((lg: any) => lg.classId === missedClassId);
      if (!inMissedClass) return false;
      if (a.isRevisionVisitor) return true;
      return isLessonApplicableToEnrollment(
        {
          ...a.lesson,
          hasExplicitAttendance: a.status === "PRESENT",
          status: a.status,
        },
        missedClassId,
        { ...vEnr, student: s } as any
      );
    });

    const vCatchUps = (s.catchUpAttendances || []).filter((cu: any) => {
      if (!cu.missedLesson) return false;
      const inMissedClass =
        cu.missedLesson.classId === missedClassId ||
        cu.missedLesson.lessonGroups?.some((lg: any) => lg.classId === missedClassId);
      if (!inMissedClass) return false;
      return isLessonApplicableToEnrollment(cu.missedLesson, missedClassId, { ...vEnr, student: s } as any);
    });

    const vCredit = computeStudentCreditAndSessions({
      pricePerCycle: Number(homeClassObj?.pricePerCycle ?? v.missedLesson.class.pricePerCycle ?? 0),
      isFormation: Boolean(homeClassObj?.isFormation ?? v.missedLesson.class.isFormation),
      payerStatus: vPayerStatus,
      discountType: (vEnr as any)?.discountType,
      discountValue: (vEnr as any)?.discountValue != null ? Number((vEnr as any).discountValue) : null,
      payerHistory: (vEnr as any)?.payerHistory || [],
      siblingDiscountPercentage: siblingDiscountPct,
      isSiblingWaived: isSiblingWaived100,
      tuitionVouchers: vTuitionVouchers,
      transfersIn: (vEnr?.transfersTo || []),
      transfersOut: (vEnr?.transfersFrom || []),
      creditResetOffset: Number(vEnr?.creditResetOffset || 0),
      attendances: vAttendances,
      catchUps: vCatchUps,
      enrolledAt: vEnr?.enrolledAt,
      enrollmentStatus: vEnr?.status,
    });

    const isScenarioA = new Date(v.missedLesson.startsAt).getTime() < new Date(l.startsAt).getTime();
    const isScenarioB = new Date(v.missedLesson.startsAt).getTime() > new Date(l.startsAt).getTime();

    return {
      id: v.id,
      studentId: v.studentId,
      studentName: v.student.name,
      globalNumber: v.student.globalNumber,
      phone: s.phone || null,
      missedLessonId: v.missedLessonId,
      missedClassId,
      missedClassName: homeClassObj?.name || v.missedLesson.class.name,
      missedTeacherName: v.missedLesson.teacher.name,
      missedStartsAt: v.missedLesson.startsAt,
      recordedAt: v.recordedAt,
      remainingCredits: Math.max(vCredit.netSessions, vCredit.transferableSessions),
      payerStatus: vPayerStatus,
      isScenarioA,
      isScenarioB,
    };
  });

  const formattedCaughtUpAbsentees = caughtUpStudents.map((c) => ({
    studentId: c.studentId,
    catchUpLessonId: c.catchUpLessonId,
    catchUpClassName: c.catchUpLesson?.class?.name || "",
    catchUpTeacherName: c.catchUpLesson?.teacher?.name || "",
    catchUpStartsAt: c.catchUpLesson.startsAt,
  }));

  // Assemble Revision Visitors from Stage 2 & Stage 3 parallel queries
  let revisionVisitors: any[] = [];
  const prepaidRevisionByStudentId = new Map<string, any>();
  try {
    const todayAlgiersStr = getAlgiersDateInfo(new Date()).dateStr;
    const attByStudentId = new Map(revAttendancesRaw.map((a: any) => [a.studentId, a]));
    const voucherByStudentId = new Map<string, any>();
    for (const v of revVouchersRaw) {
      const refunded = (v.refunds || []).reduce((sum: number, r: any) => sum + Number(r.amount || 0), 0);
      if (Number(v.amount) - refunded <= 0) continue;
      if (!voucherByStudentId.has(v.studentId)) {
        voucherByStudentId.set(v.studentId, v);
      }
    }

    const allRevStudentIds = Array.from(
      new Set([...attByStudentId.keys(), ...voucherByStudentId.keys()])
    );

    revisionVisitors = allRevStudentIds.map((sid) => {
      const att = attByStudentId.get(sid) || null;
      const v = voucherByStudentId.get(sid) || null;
      const studentObj = att?.student || v?.student;
      const isCheckedIn = Boolean(att && att.status === "PRESENT");
      const isPrepaidPending = !isCheckedIn && Boolean(v);

      let voucherForPrint = v;
      let bundleSessionCount = 1;
      let bundleSessionIndex = 1;
      if (v) {
        const matchedSiblings = siblingVouchers
          .filter(
            (sv) =>
              sv.seriesId === v.seriesId &&
              sv.number === v.number &&
              sv.studentId === v.studentId
          )
          .sort((a, b) => {
            const aT = a.lesson?.startsAt ? new Date(a.lesson.startsAt).getTime() : a.id;
            const bT = b.lesson?.startsAt ? new Date(b.lesson.startsAt).getTime() : b.id;
            return aT - bT;
          });
        if (matchedSiblings.length > 1) {
          bundleSessionCount = matchedSiblings.length;
          const idx = matchedSiblings.findIndex((sv) => sv.id === v.id);
          bundleSessionIndex = idx >= 0 ? idx + 1 : 1;
          voucherForPrint = buildVoucherBundleForPrint(v, matchedSiblings);
        }
      }

      const issuedDateStr = v?.issuedAt ? getAlgiersDateInfo(v.issuedAt).dateStr : null;
      const entry = {
        id: att?.id ?? -(v?.id ?? 0),
        studentId: sid,
        studentName: studentObj?.name || "",
        globalNumber: studentObj?.globalNumber ?? 0,
        phone: studentObj?.phone || null,
        status: isCheckedIn ? "PRESENT" : "PREPAID",
        isCheckedIn,
        isPrepaidPending,
        amount: v ? Number(v.amount) : 0,
        voucherId: v?.id ?? null,
        voucherNumber: v?.number ?? null,
        issuedAt: v?.issuedAt ?? null,
        isPaidToday: issuedDateStr ? issuedDateStr === todayAlgiersStr : true,
        bundleSessionCount,
        bundleSessionIndex,
        voucher: voucherForPrint,
      };
      if (isPrepaidPending) {
        prepaidRevisionByStudentId.set(sid, entry);
      }
      return entry;
    });

    revisionVisitors.sort((a, b) => {
      if (a.isPrepaidPending && !b.isPrepaidPending) return -1;
      if (!a.isPrepaidPending && b.isPrepaidPending) return 1;
      return a.studentName.localeCompare(b.studentName);
    });
  } catch (revErr) {
    console.error("Error assembling revision visitors:", revErr);
    revisionVisitors = [];
  }

  // Deduplicate candidate enrollments defensively, prioritizing ACTIVE over SUSPENDED
  const sMap = new Map<string, any>();
  for (const row of candidateEnrollments) {
    const existing = sMap.get(row.id);
    if (!existing) {
      sMap.set(row.id, {
        ...row,
        className: classesMap.get(row.enrolledClassId)?.name || "",
      });
    } else if (existing.enrollmentStatus !== "ACTIVE" && row.enrollmentStatus === "ACTIVE") {
      sMap.set(row.id, {
        ...row,
        className: classesMap.get(row.enrolledClassId)?.name || "",
      });
    }
  }
  const rawStudents: any[] = Array.from(sMap.values());

  // If the lesson is up (time has ended), auto-finalize attendance so no student is left non-recorded
  if (l.endsAt && new Date(l.endsAt) <= new Date() && !l.isTeacherAbsent) {
    try {
      await autoSaveLessonAttendanceAction(lessonId);
    } catch (autoErr) {
      console.warn("Auto-save on ended lesson in TakeAttendancePage warning:", autoErr);
    }
  }

  // Stage 4: Fetch existing attendance and student billing details in parallel
  const studentIds = rawStudents.map((s) => s.id);
  const [existingAttendance, studentsWithDetails, bookReceipts] = await Promise.all([
    prisma
      .$queryRaw<any[]>`
        SELECT id, "lessonId", "studentId", status, justification, "isRevisionVisitor"
        FROM "Attendance"
        WHERE "lessonId" = ${lessonId}
      `
      .catch((err) => {
        console.error("Error fetching existing attendance:", err);
        return [] as any[];
      }),
    studentIds.length > 0
      ? prisma.student
          .findMany({
            where: { id: { in: studentIds } },
            include: {
              family: true,
              vouchers: {
                where: {
                  OR: [
                    { classId: { in: allClassIds } },
                    { paymentType: "INSCRIPTION" },
                  ],
                },
                include: {
                  refunds: true,
                  class: {
                    include: {
                      branch: { select: { id: true, name: true } },
                      level: { select: { id: true, name: true } },
                    },
                  },
                  series: {
                    include: {
                      issuingBranch: { select: { id: true, name: true } },
                      targetBranch: { select: { id: true, name: true } },
                      level: { select: { id: true, name: true } },
                    },
                  },
                },
                orderBy: { issuedAt: "desc" },
              },
              enrollments: {
                where: { classId: { in: allClassIds } },
                include: {
                  transfersFrom: true,
                  transfersTo: {
                    include: {
                      fromEnrollment: {
                        include: { class: true },
                      },
                    },
                  },
                  payerHistory: { orderBy: { effectiveFrom: "asc" } },
                  class: { select: { id: true, pricePerCycle: true, isFormation: true } },
                },
              },
              attendances: {
                where: {
                  lesson: {
                    OR: [
                      { classId: { in: allClassIds } },
                      { lessonGroups: { some: { classId: { in: allClassIds } } } },
                    ],
                    isFree: false,
                  },
                },
                include: {
                  lesson: {
                    select: {
                      id: true,
                      startsAt: true,
                      isFree: true,
                      isTeacherAbsent: true,
                      classId: true,
                      lessonGroups: { select: { classId: true } },
                    },
                  },
                },
                orderBy: {
              lesson: {
                startsAt: "asc",
              },
            },
          },
          catchUpAttendances: {
            where: {
              missedLesson: {
                OR: [
                  { classId: { in: allClassIds } },
                  { lessonGroups: { some: { classId: { in: allClassIds } } } },
                ],
              },
            },
            include: {
              missedLesson: {
                select: {
                  id: true,
                  startsAt: true,
                  isFree: true,
                  isTeacherAbsent: true,
                  classId: true,
                  lessonGroups: { select: { classId: true } },
                },
              },
            },
          },
        },
        })
        .catch((err) => {
          console.error("Error fetching students credit details:", err);
          return [] as any[];
        })
      : Promise.resolve([] as any[]),
    groupBooks.length > 0 && studentIds.length > 0 && (prisma as any).bookReceipt?.findMany
      ? prisma.bookReceipt
          .findMany({
            where: {
              studentId: { in: studentIds },
              bookId: { in: groupBooks.map((b) => b.id) },
            },
          })
          .catch((err) => {
            console.warn("Could not query bookReceipts:", err);
            return [] as Array<{ studentId: string; bookId: number }>;
          })
      : Promise.resolve([] as Array<{ studentId: string; bookId: number }>),
  ]);

  const detailsMap = new Map(studentsWithDetails.map((s) => [s.id, s]));

  const studentReceivedMap = new Map<string, Set<number>>();
  for (const r of bookReceipts) {
    if (!studentReceivedMap.has(r.studentId)) {
      studentReceivedMap.set(r.studentId, new Set());
    }
    studentReceivedMap.get(r.studentId)!.add(r.bookId);
  }

  // Collect paying sibling IDs for any sibling-discounted students (Rule 3)
  const payerSiblingIds = Array.from(
    new Set(
      studentsWithDetails
        .map((s) => s.family?.payerStudentId)
        .filter((pid): pid is string => Boolean(pid && !studentIds.includes(pid)))
    )
  );

  let payerSiblingsWithDetails: any[] = [];
  if (payerSiblingIds.length > 0) {
    try {
      payerSiblingsWithDetails = await prisma.student.findMany({
        where: { id: { in: payerSiblingIds } },
        include: {
          family: true,
          vouchers: {
            where: {
              isVoided: false,
              paymentType: { in: ["TUITION_4SESSION", "FORMATION"] },
            },
            include: { refunds: true },
          },
          attendances: {
            where: {
              lesson: { isFree: false },
            },
            include: {
              lesson: {
                select: {
                  id: true,
                  startsAt: true,
                  isFree: true,
                  isTeacherAbsent: true,
                  classId: true,
                  lessonGroups: { select: { classId: true } },
                },
              },
            },
          },
          enrollments: {
            include: {
              transfersFrom: true,
              transfersTo: {
                include: {
                  fromEnrollment: {
                    include: { class: true },
                  },
                },
              },
              payerHistory: { orderBy: { effectiveFrom: "asc" } },
              class: { select: { id: true, pricePerCycle: true, isFormation: true } },
            },
          },
          catchUpAttendances: {
            include: {
              missedLesson: {
                select: {
                  id: true,
                  startsAt: true,
                  isFree: true,
                  isTeacherAbsent: true,
                  classId: true,
                  lessonGroups: { select: { classId: true } },
                },
              },
            },
          },
        },
      });
    } catch (e) {
      console.warn("Could not fetch payer siblings details:", e);
    }
  }

  const allRelevantStudents = [...studentsWithDetails, ...payerSiblingsWithDetails];
  const allRelevantStudentsMap = new Map(allRelevantStudents.map((s) => [s.id, s]));
  const payerRemainingMap = new Map<string, number>();

  for (const s of allRelevantStudents) {
    const sEnrollment = s.enrollments?.[0];
    const studentClassId = sEnrollment?.classId || l.classId;
    const studentClass = classesMap.get(studentClassId) || classesMap.get(l.classId);

    const payerRes = resolvePayerCredit({
      payerStudent: s,
      classId: studentClassId,
      classPricePerCycle: Number(studentClass?.pricePerCycle || 0),
      isFormation: Boolean(studentClass?.isFormation),
    });

    if (payerRes) {
      payerRemainingMap.set(s.id, payerRes.netSessions);
    }
  }

  const studentsWithHistory = rawStudents.map((s) => {
    const details = detailsMap.get(s.id);
    const hasPaidBook = bookPaidStudentIds.has(s.id);
    const receivedSet = studentReceivedMap.get(s.id) || new Set<number>();
    const receivedBookIds = Array.from(receivedSet);
    const outstandingBooks = groupBooks.filter((b) => !receivedSet.has(b.id));

    const bookDetails = groupBooks.map((b) => ({
      id: b.id,
      title: b.title,
      received: receivedSet.has(b.id),
    }));

    const studentClassId = s.enrolledClassId || details?.enrollments?.[0]?.classId || l.classId;
    const studentClass = classesMap.get(studentClassId) || classesMap.get(l.classId);
    const enrollment = details?.enrollments?.find((e: any) => e.classId === studentClassId) || details?.enrollments?.[0];
    const effectivePayerStatus = enrollment?.payerStatus || details?.payerStatus || "NORMAL";

    const paidInscByClass = new Map<number, number>();
    for (const v of details?.vouchers || []) {
      if (v.paymentType === "INSCRIPTION" && !v.isVoided && !v.isRefund && v.classId) {
        const vAmount = Number(v.amount || 0);
        const vRefunded = (v.refunds || []).reduce(
          (rSum: number, r: any) => rSum + Number(r.amount || 0),
          0
        );
        const netPaid = Math.max(0, vAmount - vRefunded);
        if (netPaid > 0) {
          paidInscByClass.set(v.classId, (paidInscByClass.get(v.classId) || 0) + netPaid);
        }
      }
    }

    const isTargetFormation = Boolean(classesMap.get(studentClassId)?.isFormation);
    const paidInscRegularClassIds = new Set<number>();
    paidInscByClass.forEach((amount, cid) => {
      if (amount > 0) paidInscRegularClassIds.add(cid);
    });

    const inscStatusRes = computeEnrollmentInscriptionStatus({
      enrollment,
      classData: { id: studentClassId, isFormation: isTargetFormation },
      vouchers: details?.vouchers || [],
      paidInscClassIds: paidInscRegularClassIds,
    });

    const inscriptionStatus: "PAID" | "WAIVED" | "UNPAID" = inscStatusRes.isInscriptionPaid
      ? "PAID"
      : inscStatusRes.isInscriptionWaived
      ? "WAIVED"
      : "UNPAID";

    const enrollmentStatus = enrollment?.status || "ACTIVE";
    const payerStudentId = details?.family?.payerStudentId;
    const hasPayerSibling = Boolean(payerStudentId && payerStudentId !== s.id);
    const payerObj = hasPayerSibling && payerStudentId ? allRelevantStudentsMap.get(payerStudentId) : null;

    // Both siblings must be actively enrolled in this class
    const isPayerInThisClass = Boolean(
      hasPayerSibling && (
        rawStudents.some((rs) => rs.id === payerStudentId) ||
        payerObj?.enrollments?.some(
          (pe: any) => (pe.classId === studentClassId || pe.classId === l.classId) && (pe.status === "ACTIVE" || !pe.status)
        )
      )
    );

    let isPayerActiveAndPaid = false;
    let payerSessionsRemaining: number | undefined = undefined;
    if (isPayerInThisClass && payerObj) {
      const resolved = resolvePayerCredit({
        payerStudent: payerObj,
        classId: studentClassId,
        classPricePerCycle: Number(studentClass?.pricePerCycle || 0),
        isFormation: Boolean(studentClass?.isFormation),
      });
      if (resolved) {
        isPayerActiveAndPaid = resolved.isPayerActiveAndPaid;
        payerSessionsRemaining = resolved.netSessions;
      }
      if (payerSessionsRemaining === undefined) {
        payerSessionsRemaining = payerRemainingMap.get(payerStudentId!);
      }
    }

    const isSuspendedOrInactive =
      enrollmentStatus === "SUSPENDED" ||
      enrollmentStatus === "INACTIVE" ||
      enrollmentStatus === "UNENROLLED" ||
      enrollmentStatus === "TRANSFERRED";

    const classVouchers = (details?.vouchers || []).filter(
      (v: any) => v.classId === studentClassId || (!v.classId && (v.paymentType === "TUITION_4SESSION" || v.paymentType === "FORMATION"))
    );
    const hasRefundRecord = classVouchers.some(
      (v: any) => v.status === "REFUNDED" || v.isRefund || (v.refunds && v.refunds.length > 0)
    );
    const hasActiveTuitionVoucher = (details?.vouchers || []).some(
      (v: any) =>
        (v.paymentType === "TUITION_4SESSION" || v.paymentType === "FORMATION") &&
        (v.classId === studentClassId || !v.classId) &&
        !v.isVoided &&
        !v.isRefund &&
        v.status !== "REFUNDED" &&
        Number(v.amount || 0) > 0
    );
    const isRefunded = enrollmentStatus === "REFUNDED";

    const allClassAttendancesForStudent = (details?.attendances || []).filter((a: any) => {
      if (!a.lesson) return false;
      const lessonClassIds = [
        a.lesson.classId,
        ...(a.lesson.lessonGroups?.map((lg: any) => lg.classId) || []),
      ];
      return lessonClassIds.includes(studentClassId);
    });
    const priorRevisionAttendances = allClassAttendancesForStudent.filter((a: any) =>
      Boolean(a.isRevisionVisitor)
    );
    const sAttendances = allClassAttendancesForStudent.filter((a: any) => {
      if (a.isRevisionVisitor) return true;
      return isLessonApplicableToEnrollment(
        {
          ...a.lesson,
          hasExplicitAttendance: a.status === "PRESENT",
          status: a.status,
        },
        studentClassId,
        { ...enrollment, student: details } as any
      );
    });
    const sCatchUps = (details?.catchUpAttendances || []).filter((cu: any) => {
      if (!cu.missedLesson) return true;
      const missedLessonClassIds = [
        cu.missedLesson.classId,
        ...(cu.missedLesson.lessonGroups?.map((lg: any) => lg.classId) || []),
      ];
      if (!missedLessonClassIds.includes(studentClassId)) return false;
      return isLessonApplicableToEnrollment(cu.missedLesson, studentClassId, { ...enrollment, student: details } as any);
    });

    return {
      id: s.id,
      globalNumber: s.globalNumber ?? details?.globalNumber,
      name: s.name,
      phone: s.phone ?? details?.phone ?? null,
      surname: "",
      className: studentClass?.name || s.className || "",
      enrolledClassId: studentClassId,
      enrolledAt: enrollment?.enrolledAt,
      pricePerCycle: Number(studentClass?.pricePerCycle || 0),
      isFormation: Boolean(studentClass?.isFormation),
      payerStatus: effectivePayerStatus,
      discountType: enrollment?.discountType || null,
      discountValue: enrollment?.discountValue != null ? Number(enrollment.discountValue) : null,
      discountReason: enrollment?.discountReason || null,
      payerHistory: enrollment?.payerHistory || [],
      enrollments: details?.enrollments || [],
      enrollmentStatus,
      isSuspended: isSuspendedOrInactive,
      isRefunded,
      isPayerActiveAndPaid,
      payerSessionsRemaining,
      vouchers: details?.vouchers || [],
      attendances: sAttendances,
      priorRevisionCount: priorRevisionAttendances.length,
      catchUps: sCatchUps,
      transfersFrom: enrollment?.transfersFrom || [],
      transfersTo: enrollment?.transfersTo || [],
      creditResetOffset: enrollment?.creditResetOffset || 0,
      family: details?.family || null,
      isBookEligible: hasPaidBook,
      hasPaidBook,
      receivedBookIds,
      outstandingBooks,
      bookDetails,
      inscriptionStatus,
    };
  });

  // Exclude refunded students from the attendance taking list (keep suspended so they can be searched and unsuspended)
  const rosterStudents = studentsWithHistory.filter(
    (s: any) => !s.isRefunded
  );

  // Deduplicate: if a student bought a pre-paid revision voucher and later enrolled in the group,
  // avoid rendering a duplicate row in revisionVisitors (still keep already-checked-in revision rows distinct).
  const enrolledRosterIdSet = new Set(rosterStudents.map((s: any) => s.id));
  const filteredRevisionVisitors = revisionVisitors.filter(
    (rv: any) => !enrolledRosterIdSet.has(rv.studentId) || rv.isCheckedIn
  );

  const todaysAttendance = existingAttendance.map((a) => ({
    ...a,
    status: a.status,
    justification: a.justification || null,
    present: a.status === "PRESENT",
    date: l.startsAt,
  }));

  // Fetch grades and classes for rapid student registration to this group
  let studentRelatedData = { grades: [] as any[], classes: [] as any[] };
  const canCreateStudent = session.can("create", "student");

  if (canCreateStudent) {
    try {
      const [levels, classes] = await Promise.all([
        prisma.level.findMany({
          select: { id: true, name: true },
          orderBy: { id: "asc" },
        }),
        prisma.class.findMany({
          where: session.isOwner ? {} : { OR: [{ branchId: l.branchId }, { id: { in: allClassIds } }] },
          select: { id: true, name: true, levelId: true },
          orderBy: { name: "asc" },
        }),
      ]);

      studentRelatedData = {
        grades: levels.map((lvl) => ({ id: lvl.id, level: lvl.name, name: lvl.name })),
        classes: classes.map((c) => ({ id: c.id, name: c.name, levelId: c.levelId })),
      };
    } catch (e) {
      console.error("Error fetching student registration relatedData:", e);
    }
  }

  return (
    <Card className="flex-1 w-full border-border/80 shadow-xs">
      <CardContent className="p-4 sm:p-5 md:p-6">
        <BackButton />
        <AttendanceRoster
          lesson={serializeForClient(lesson) as any}
          students={serializeForClient(rosterStudents) as any}
          existingRecords={serializeForClient(todaysAttendance) as any}
          groupBooks={serializeForClient(groupBooks) as any}
          catchUpVisitors={serializeForClient(formattedCatchUpVisitors) as any}
          revisionVisitors={serializeForClient(filteredRevisionVisitors) as any}
          caughtUpAbsentees={serializeForClient(formattedCaughtUpAbsentees) as any}
          inGroupCatchUps={serializeForClient(formattedInGroupCatchUps) as any}
          initialSearch={searchQuery}
          studentRelatedData={serializeForClient(studentRelatedData) as any}
          canCreateStudent={canCreateStudent}
          canManageTeacherAbsence={session.isOwnerOrAdmin}
          allClasses={serializeForClient(Array.from(classesMap.values())) as any}
        />
      </CardContent>
    </Card>
  );
};

export default TakeAttendancePage;
