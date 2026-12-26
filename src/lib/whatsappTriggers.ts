/**
 * WhatsApp Trigger Handlers & Conflict Prevention Engine
 * Connects Massinissa School actions (attendance, credits, scheduling) to WhatsApp.
 */

import prisma from "@/lib/prisma";
import {
  getOrCreateWhatsAppConfig,
  getActiveWhatsAppTemplate,
  resolveStudentWhatsAppRecipient,
  evaluateStudentWhatsAppCredit,
  evaluateStudentsWhatsAppCreditBatch,
  whatsappCreditKey,
  isWithinQuietHours,
  isStudentActiveForWhatsApp,
  PhoneCandidate,
  WhatsAppCreditEvaluation,
} from "./whatsappUtils";
import { getAlgiersDayBounds } from "@/lib/algiersDate";
import { formatWhatsAppMessage } from "./whatsappTemplates";

function formatAlgiersLessonDate(date: Date, locale: string): string {
  return date.toLocaleDateString(locale === "fr" ? "fr-FR" : "ar-DZ", {
    timeZone: "Africa/Algiers",
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function formatAlgiersLessonTime(date: Date): string {
  return date.toLocaleTimeString("fr-FR", {
    timeZone: "Africa/Algiers",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function resolveLessonTypeLabel(
  lesson: { isExtra: boolean; isCatchUp: boolean; isFree: boolean },
  locale: string
): string {
  if (locale === "fr") {
    if (lesson.isExtra) return "séance supplémentaire";
    if (lesson.isCatchUp) return "séance de rattrapage";
    if (lesson.isFree) return "séance gratuite";
    return "séance spéciale";
  }
  if (lesson.isExtra) return "حصة إضافية";
  if (lesson.isCatchUp) return "حصة استدراكية";
  if (lesson.isFree) return "حصة مجانية";
  return "حصة خاصة";
}

const DIRECT_BRIDGE_URL = process.env.WHATSAPP_BRIDGE_URL?.trim() || "";
const BRIDGE_API_KEY = process.env.WHATSAPP_BRIDGE_SECRET || "massinissa_secret_key_2026";

/**
 * Attempts direct dispatch ONLY if WHATSAPP_BRIDGE_URL is explicitly configured
 * and outside Quiet Hours; otherwise leaves notification as `QUEUED` so the
 * standalone `wa-bridge` daemon pulls and sends it via Cloud-Sync within seconds.
 */
async function tryAutoDispatchOrLeaveQueued(
  notificationId: string,
  to: string,
  text: string,
  candidates: PhoneCandidate[],
  config: { quietHoursEnabled?: boolean; quietHoursStart?: string | null; quietHoursEnd?: string | null }
) {
  if (!DIRECT_BRIDGE_URL || isWithinQuietHours(config)) {
    return false;
  }

  try {
    const res = await fetch(`${DIRECT_BRIDGE_URL}/api/send-message`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": BRIDGE_API_KEY,
      },
      body: JSON.stringify({ to, text, notificationId, candidates }),
      signal: AbortSignal.timeout(7000),
    });

    if (!res.ok) return false;
    const data = await res.json();

    if (data?.success) {
      await prisma.whatsAppNotification.update({
        where: { id: notificationId },
        data: {
          status: "SENT",
          sentAt: new Date(),
          recipientPhone: data.recipientPhone || to,
          ...(data.recipientType ? { recipientType: data.recipientType } : {}),
          ...(data.recipientName ? { recipientName: data.recipientName } : {}),
          ...(data.checkedNumbers ? { checkedNumbers: data.checkedNumbers } : {}),
        },
      });
      return true;
    }

    if (data?.noWhatsApp) {
      await prisma.whatsAppNotification.update({
        where: { id: notificationId },
        data: {
          status: "FAILED_NO_WHATSAPP",
          recipientPhone: null,
          errorMessage: data.error || "Aucun numéro WhatsApp actif",
          ...(data.checkedNumbers ? { checkedNumbers: data.checkedNumbers } : {}),
        },
      });
    }
    return false;
  } catch {
    // Leave as QUEUED so Cloud-Sync picks it up automatically
    return false;
  }
}

// =================================================================
// 1. TRIGGER 1: ABSENCE & ATTENDANCE REVERSAL HANDLER
// =================================================================

export async function handleAttendanceWhatsAppTrigger({
  lessonId,
  absentStudentIds,
  presentStudentIds,
  adminId,
}: {
  lessonId: number;
  absentStudentIds: string[];
  presentStudentIds: string[];
  adminId: string;
}) {
  try {
    const config = await getOrCreateWhatsAppConfig();
    if (config.mode === "OFF" || !config.enableAbsenceTrigger) return;

    const lesson = await prisma.lesson.findUnique({
      where: { id: lessonId },
      include: {
        class: true,
        teacher: true,
        classroom: true,
        branch: true,
        lessonGroups: { select: { classId: true } },
      },
    });

    if (!lesson) return;

    // Outdated Guard: Never generate absence triggers when editing attendance for a past day
    const { startUtc: startOfTodayAlgiers } = getAlgiersDayBounds();
    if (lesson.startsAt < startOfTodayAlgiers) {
      return;
    }

    const lessonClassIds = Array.from(
      new Set([lesson.classId, ...(lesson.lessonGroups?.map((g) => g.classId) || [])])
    );

    const startTimeStr = formatAlgiersLessonTime(lesson.startsAt);
    const endTimeStr = formatAlgiersLessonTime(lesson.endsAt);

    // 1A. Handle Absences (Generate Notifications — ACTIVE enrolled students only)
    const absenceTemplate =
      absentStudentIds.length > 0 ? await getActiveWhatsAppTemplate("ABSENCE") : null;
    if (absentStudentIds.length > 0 && !absenceTemplate) {
      console.warn("[WA Trigger] No active template configured in database for ABSENCE; skipping.");
    }

    for (const studentId of absentStudentIds) {
      const isActive = await isStudentActiveForWhatsApp(studentId, lessonClassIds);
      if (!isActive) {
        // Purge any pending/queued notifications if the student is suspended or inactive
        await prisma.whatsAppNotification.updateMany({
          where: {
            studentId,
            classId: { in: lessonClassIds },
            status: { in: ["PENDING_MANUAL", "QUEUED"] },
          },
          data: {
            status: "DISMISSED",
            errorMessage: "Élève suspendu ou inactif / التلميذ موقوف أو غير نشط",
          },
        });
        continue;
      }

      if (!absenceTemplate) continue;

      const existing = await prisma.whatsAppNotification.findFirst({
        where: {
          studentId,
          lessonId,
          triggerType: "ABSENCE",
        },
      });

      if (existing) continue;

      const recipient = await resolveStudentWhatsAppRecipient(studentId);
      const student = await prisma.student.findUnique({ where: { id: studentId } });
      if (!student) continue;

      const dateStr = formatAlgiersLessonDate(lesson.startsAt, absenceTemplate.locale);
      const message = formatWhatsAppMessage(
        absenceTemplate.body,
        {
          student_name: student.name,
          global_number: student.globalNumber,
          class_name: lesson.class.name,
          teacher_name: lesson.teacher.name,
          date: dateStr,
          start_time: startTimeStr,
          end_time: endTimeStr,
          branch_name: lesson.branch.name,
        },
        absenceTemplate.locale
      );

      const notifStatus = !recipient.recipientPhone
        ? "FAILED_NO_WHATSAPP"
        : config.mode === "AUTO"
        ? "QUEUED"
        : "PENDING_MANUAL";

      const createdNotif = await prisma.whatsAppNotification.create({
        data: {
          branchId: lesson.branchId,
          studentId,
          lessonId,
          classId: lesson.classId,
          triggerType: "ABSENCE",
          recipientPhone: recipient.recipientPhone,
          recipientType: recipient.recipientType,
          recipientName: recipient.recipientName,
          messageContent: message,
          status: notifStatus,
          contextData: { candidates: recipient.candidates } as any,
          checkedNumbers: recipient.checkedAudit as any,
          triggeredBy: adminId,
        },
      });

      if (config.mode === "AUTO" && recipient.recipientPhone) {
        await tryAutoDispatchOrLeaveQueued(
          createdNotif.id,
          recipient.recipientPhone,
          message,
          recipient.candidates,
          config
        );
      }
    }

    // 1B. Handle Reversals: Students marked PRESENT after previously being marked ABSENT
    let correctionTemplateLoaded = false;
    let correctionTemplate: Awaited<ReturnType<typeof getActiveWhatsAppTemplate>> = null;

    for (const studentId of presentStudentIds) {
      const priorAbsence = await prisma.whatsAppNotification.findFirst({
        where: {
          studentId,
          lessonId,
          triggerType: "ABSENCE",
        },
      });

      if (!priorAbsence) continue;

      if (priorAbsence.status === "PENDING_MANUAL" || priorAbsence.status === "QUEUED") {
        await prisma.whatsAppNotification.update({
          where: { id: priorAbsence.id },
          data: {
            status: "REVOKED_CORRECTED",
            errorMessage: "Présence confirmée après saisie initiale / تأكيد الحضور بعد تسجيل أولي",
          },
        });
      } else if (priorAbsence.status === "SENT") {
        const alreadyCorrected = await prisma.whatsAppNotification.findFirst({
          where: { studentId, lessonId, triggerType: "ABSENCE_CORRECTION" },
        });
        if (alreadyCorrected) continue;

        if (!correctionTemplateLoaded) {
          correctionTemplate = await getActiveWhatsAppTemplate("ABSENCE_CORRECTION");
          correctionTemplateLoaded = true;
        }
        if (!correctionTemplate) {
          console.warn("[WA Trigger] No active template configured in database for ABSENCE_CORRECTION; skipping.");
          continue;
        }

        const student = await prisma.student.findUnique({ where: { id: studentId } });
        if (!student || !priorAbsence.recipientPhone) continue;

        const correctionMsg = formatWhatsAppMessage(
          correctionTemplate.body,
          {
            student_name: student.name,
            class_name: lesson.class.name,
          },
          correctionTemplate.locale
        );

        const candidates: PhoneCandidate[] = [
          {
            phone: priorAbsence.recipientPhone,
            type: priorAbsence.recipientType || "STUDENT_PRIMARY",
            name: priorAbsence.recipientName || student.name,
          },
        ];

        const correctionNotif = await prisma.whatsAppNotification.create({
          data: {
            branchId: lesson.branchId,
            studentId,
            lessonId,
            classId: lesson.classId,
            triggerType: "ABSENCE_CORRECTION",
            recipientPhone: priorAbsence.recipientPhone,
            recipientType: priorAbsence.recipientType,
            recipientName: priorAbsence.recipientName,
            messageContent: correctionMsg,
            status: config.mode === "AUTO" ? "QUEUED" : "PENDING_MANUAL",
            contextData: { candidates } as any,
            triggeredBy: adminId,
          },
        });

        if (config.mode === "AUTO") {
          await tryAutoDispatchOrLeaveQueued(
            correctionNotif.id,
            priorAbsence.recipientPhone,
            correctionMsg,
            candidates,
            config
          );
        }
      }
    }
  } catch (err) {
    console.error("[WA Trigger] handleAttendanceWhatsAppTrigger error:", err);
  }
}

// =================================================================
// 2. TRIGGER 2A: ZERO-CREDIT INSTANT ALERT
// =================================================================

export async function handleCreditZeroInstantTrigger({
  studentId,
  classId,
  branchId,
  adminId,
  preEvaluatedCredit,
}: {
  studentId: string;
  classId: number;
  branchId: number;
  adminId: string;
  preEvaluatedCredit?: WhatsAppCreditEvaluation;
}) {
  try {
    const config = await getOrCreateWhatsAppConfig();
    if (config.mode === "OFF" || !config.enableCreditZeroTrigger) return;

    const creditEval =
      preEvaluatedCredit ?? (await evaluateStudentWhatsAppCredit(studentId, classId));
    if (creditEval.status !== "ZERO_OR_NEGATIVE") return;

    const recent = await prisma.whatsAppNotification.findFirst({
      where: {
        studentId,
        classId,
        triggerType: "CREDIT_ZERO_INSTANT",
        status: { in: ["PENDING_MANUAL", "QUEUED", "SENDING", "SENT"] },
        createdAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
      },
    });

    if (recent) return;

    const [student, classRecord, branch] = await Promise.all([
      prisma.student.findUnique({ where: { id: studentId } }),
      prisma.class.findUnique({ where: { id: classId } }),
      prisma.branch.findUnique({ where: { id: branchId } }),
    ]);

    if (
      !student ||
      !classRecord ||
      classRecord.isFormation ||
      classRecord.formationLevelId ||
      classRecord.isCompleted ||
      classRecord.isPaused
    ) {
      return;
    }

    const creditTemplate = await getActiveWhatsAppTemplate("CREDIT_ZERO_INSTANT");
    if (!creditTemplate) {
      console.warn("[WA Trigger] No active template configured in database for CREDIT_ZERO_INSTANT; skipping.");
      return;
    }

    const recipient = await resolveStudentWhatsAppRecipient(studentId);
    const message = formatWhatsAppMessage(
      creditTemplate.body,
      {
        student_name: student.name,
        global_number: student.globalNumber,
        class_name: classRecord.name,
        branch_name: branch?.name || "",
        remaining_credits: creditEval.netSessions ?? 0,
      },
      creditTemplate.locale
    );

    const notifStatus = !recipient.recipientPhone
      ? "FAILED_NO_WHATSAPP"
      : config.mode === "AUTO"
      ? "QUEUED"
      : "PENDING_MANUAL";

    const createdNotif = await prisma.whatsAppNotification.create({
      data: {
        branchId,
        studentId,
        classId,
        triggerType: "CREDIT_ZERO_INSTANT",
        recipientPhone: recipient.recipientPhone,
        recipientType: recipient.recipientType,
        recipientName: recipient.recipientName,
        messageContent: message,
        status: notifStatus,
        contextData: {
          candidates: recipient.candidates,
          remainingCredits: creditEval.netSessions,
        } as any,
        checkedNumbers: recipient.checkedAudit as any,
        triggeredBy: adminId,
      },
    });

    if (config.mode === "AUTO" && recipient.recipientPhone) {
      await tryAutoDispatchOrLeaveQueued(
        createdNotif.id,
        recipient.recipientPhone,
        message,
        recipient.candidates,
        config
      );
    }
  } catch (err) {
    console.error("[WA Trigger] handleCreditZeroInstantTrigger error:", err);
  }
}

// =================================================================
// 2B. TRIGGER 2B: 24-HOUR PRE-LESSON (-1 BALANCE) SCANNER
// =================================================================

export async function run24hPreLessonScan(): Promise<{ stagedCount: number; skippedReason?: string }> {
  const config = await getOrCreateWhatsAppConfig();

  if (config.mode === "OFF" || !config.enablePreLesson24hTrigger) {
    return { stagedCount: 0, skippedReason: "Mode OFF or 24h trigger disabled" };
  }

  const reminderTemplate = await getActiveWhatsAppTemplate("CREDIT_ZERO_PRE_LESSON_24H");
  if (!reminderTemplate) {
    return {
      stagedCount: 0,
      skippedReason: "No active template configured in database for CREDIT_ZERO_PRE_LESSON_24H",
    };
  }

  const now = new Date();
  const windowStart = new Date(now.getTime() + 23 * 60 * 60 * 1000);
  const windowEnd = new Date(now.getTime() + 25 * 60 * 60 * 1000);

  const upcomingLessons = await prisma.lesson.findMany({
    where: {
      startsAt: { gte: windowStart, lte: windowEnd },
      isFree: false,
      isTeacherAbsent: false,
      OR: [{ recurrenceEndAt: null }, { recurrenceEndAt: { gte: windowEnd } }],
      class: { isFormation: false, formationLevelId: null, isCompleted: false, isPaused: false },
    },
    include: {
      class: {
        include: {
          enrollments: {
            where: { status: "ACTIVE", payerStatus: { not: "NON_PAYER" } },
            include: { student: true },
          },
        },
      },
      lessonGroups: {
        include: {
          class: {
            include: {
              enrollments: {
                where: { status: "ACTIVE", payerStatus: { not: "NON_PAYER" } },
                include: { student: true },
              },
            },
          },
        },
      },
      branch: true,
      teacher: true,
    },
  });

  // Collect all unique (studentId, classId) pairs across upcoming lessons & merged lessonGroups
  const candidateEntries: Array<{
    lesson: (typeof upcomingLessons)[number];
    classRecord: { id: number; name: string };
    student: { id: string; name: string; globalNumber: number };
    key: string;
  }> = [];
  const seenKeys = new Set<string>();

  for (const lesson of upcomingLessons) {
    const classBuckets: Array<{
      id: number;
      name: string;
      isFormation: boolean;
      formationLevelId: number | null;
      isCompleted: boolean;
      isPaused: boolean;
      enrollments: Array<{ studentId: string; student: { id: string; name: string; globalNumber: number } }>;
    }> = [lesson.class];

    for (const lg of lesson.lessonGroups || []) {
      if (lg.class && lg.class.id !== lesson.class.id) {
        classBuckets.push(lg.class);
      }
    }

    for (const cls of classBuckets) {
      if (cls.isFormation || cls.formationLevelId || cls.isCompleted || cls.isPaused) continue;
      for (const enrollment of cls.enrollments) {
        const key = whatsappCreditKey(enrollment.studentId, cls.id);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        candidateEntries.push({
          lesson,
          classRecord: { id: cls.id, name: cls.name },
          student: enrollment.student,
          key,
        });
      }
    }
  }

  if (candidateEntries.length === 0) {
    return { stagedCount: 0 };
  }

  const creditMap = await evaluateStudentsWhatsAppCreditBatch(
    candidateEntries.map((c) => ({ studentId: c.student.id, classId: c.classRecord.id }))
  );

  let stagedCount = 0;

  for (const entry of candidateEntries) {
    try {
      const creditEval = creditMap.get(entry.key);
      if (!creditEval || creditEval.status !== "ZERO_OR_NEGATIVE") continue;

      const { lesson, classRecord, student } = entry;

      const recentReminder = await prisma.whatsAppNotification.findFirst({
        where: {
          studentId: student.id,
          classId: classRecord.id,
          triggerType: "CREDIT_ZERO_PRE_LESSON_24H",
          status: { in: ["PENDING_MANUAL", "QUEUED", "SENDING", "SENT"] },
          createdAt: { gte: new Date(now.getTime() - 48 * 60 * 60 * 1000) },
        },
      });

      if (recentReminder) continue;

      const dateStr = formatAlgiersLessonDate(lesson.startsAt, reminderTemplate.locale);
      const startTimeStr = formatAlgiersLessonTime(lesson.startsAt);
      const endTimeStr = formatAlgiersLessonTime(lesson.endsAt);

      const recipient = await resolveStudentWhatsAppRecipient(student.id);
      const message = formatWhatsAppMessage(
        reminderTemplate.body,
        {
          student_name: student.name,
          global_number: student.globalNumber,
          class_name: classRecord.name,
          teacher_name: lesson.teacher.name,
          date: dateStr,
          start_time: startTimeStr,
          end_time: endTimeStr,
          branch_name: lesson.branch.name,
          remaining_credits: creditEval.netSessions ?? 0,
        },
        reminderTemplate.locale
      );

      const notifStatus = !recipient.recipientPhone
        ? "FAILED_NO_WHATSAPP"
        : config.mode === "AUTO"
        ? "QUEUED"
        : "PENDING_MANUAL";

      const createdNotif = await prisma.whatsAppNotification.create({
        data: {
          branchId: lesson.branchId,
          studentId: student.id,
          lessonId: lesson.id,
          classId: classRecord.id,
          triggerType: "CREDIT_ZERO_PRE_LESSON_24H",
          recipientPhone: recipient.recipientPhone,
          recipientType: recipient.recipientType,
          recipientName: recipient.recipientName,
          messageContent: message,
          status: notifStatus,
          contextData: {
            candidates: recipient.candidates,
            remainingCredits: creditEval.netSessions,
          } as any,
          checkedNumbers: recipient.checkedAudit as any,
          triggeredBy: "CRON_WORKER_24H",
        },
      });

      stagedCount++;

      if (config.mode === "AUTO" && recipient.recipientPhone) {
        await tryAutoDispatchOrLeaveQueued(
          createdNotif.id,
          recipient.recipientPhone,
          message,
          recipient.candidates,
          config
        );
      }
    } catch (err) {
      console.error(`[WA 24h Scan] Error evaluating student ${entry.student.id}:`, err);
    }
  }

  return { stagedCount };
}

// =================================================================
// 3. TRIGGER 3: SPECIAL LESSON (CREATION, UPDATE, CANCELLATION)
// =================================================================

export async function handleSpecialLessonWhatsAppTrigger({
  lessonId,
  actionType,
  adminId,
  oldDetails,
}: {
  lessonId: number;
  actionType: "NEW" | "UPDATE" | "CANCEL";
  adminId: string;
  oldDetails?: {
    startsAt: Date;
    endsAt: Date;
    classroomId: number;
  };
}) {
  try {
    const config = await getOrCreateWhatsAppConfig();
    if (config.mode === "OFF" || !config.enableSpecialLessonTrigger) return;

    const lesson = await prisma.lesson.findUnique({
      where: { id: lessonId },
      include: {
        class: true,
        teacher: true,
        classroom: true,
        branch: true,
        lessonGroups: { select: { classId: true } },
      },
    });

    if (!lesson) return;

    // Outdated Guard: Never send special lesson announcements/updates for sessions already in the past
    if (lesson.startsAt <= new Date()) {
      return;
    }

    const allAssociatedClassIds = Array.from(
      new Set([lesson.classId, ...(lesson.lessonGroups?.map((g) => g.classId) || [])])
    );

    const startTimeStr = formatAlgiersLessonTime(lesson.startsAt);
    const endTimeStr = formatAlgiersLessonTime(lesson.endsAt);

    const activeEnrollments = await prisma.enrollment.findMany({
      where: {
        classId: { in: allAssociatedClassIds },
        status: "ACTIVE",
        class: { isCompleted: false, isPaused: false },
      },
      include: {
        student: true,
        class: true,
      },
    });

    // 3A. SPECIAL LESSON CANCELLED
    if (actionType === "CANCEL") {
      await prisma.whatsAppNotification.deleteMany({
        where: {
          lessonId,
          status: { in: ["PENDING_MANUAL", "QUEUED"] },
        },
      });

      const cancelTemplate = await getActiveWhatsAppTemplate("SPECIAL_LESSON_CANCELLED");
      if (!cancelTemplate) {
        console.warn("[WA Trigger] No active template configured in database for SPECIAL_LESSON_CANCELLED; skipping.");
        return;
      }

      const dateStr = formatAlgiersLessonDate(lesson.startsAt, cancelTemplate.locale);
      const lessonType = resolveLessonTypeLabel(lesson, cancelTemplate.locale);

      const priorSent = await prisma.whatsAppNotification.findMany({
        where: {
          lessonId,
          status: "SENT",
        },
        include: {
          student: { select: { name: true } },
          class: { select: { name: true } },
        },
      });

      for (const sentNotif of priorSent) {
        if (!sentNotif.recipientPhone) continue;
        const cancelMsg = formatWhatsAppMessage(
          cancelTemplate.body,
          {
            student_name: sentNotif.student?.name || sentNotif.recipientName || "التلميذ",
            class_name: sentNotif.class?.name || lesson.class.name,
            teacher_name: lesson.teacher.name,
            lesson_type: lessonType,
            date: dateStr,
            start_time: startTimeStr,
            end_time: endTimeStr,
          },
          cancelTemplate.locale
        );

        const candidates: PhoneCandidate[] = [
          {
            phone: sentNotif.recipientPhone,
            type: sentNotif.recipientType || "STUDENT_PRIMARY",
            name: sentNotif.recipientName || "",
          },
        ];

        const cancelNotif = await prisma.whatsAppNotification.create({
          data: {
            branchId: lesson.branchId,
            studentId: sentNotif.studentId,
            lessonId,
            classId: lesson.classId,
            triggerType: "SPECIAL_LESSON_CANCELLED",
            recipientPhone: sentNotif.recipientPhone,
            recipientType: sentNotif.recipientType,
            recipientName: sentNotif.recipientName,
            messageContent: cancelMsg,
            status: config.mode === "AUTO" ? "QUEUED" : "PENDING_MANUAL",
            contextData: { candidates } as any,
            triggeredBy: adminId,
          },
        });

        if (config.mode === "AUTO") {
          await tryAutoDispatchOrLeaveQueued(
            cancelNotif.id,
            sentNotif.recipientPhone,
            cancelMsg,
            candidates,
            config
          );
        }
      }
      return;
    }

    // 3B. SPECIAL LESSON UPDATED / RESCHEDULED
    if (actionType === "UPDATE") {
      const updateTemplate = await getActiveWhatsAppTemplate("SPECIAL_LESSON_UPDATE");
      if (!updateTemplate) {
        console.warn("[WA Trigger] No active template configured in database for SPECIAL_LESSON_UPDATE; skipping.");
        return;
      }

      const dateStr = formatAlgiersLessonDate(lesson.startsAt, updateTemplate.locale);
      const oldStarts = oldDetails?.startsAt ? new Date(oldDetails.startsAt) : null;
      const oldEnds = oldDetails?.endsAt ? new Date(oldDetails.endsAt) : null;
      const oldDateStr = oldStarts
        ? formatAlgiersLessonDate(oldStarts, updateTemplate.locale)
        : dateStr;
      const oldTimeStr = oldStarts ? formatAlgiersLessonTime(oldStarts) : startTimeStr;
      const oldEndTimeStr = oldEnds ? formatAlgiersLessonTime(oldEnds) : endTimeStr;

      for (const enr of activeEnrollments) {
        const prior = await prisma.whatsAppNotification.findFirst({
          where: {
            lessonId,
            studentId: enr.studentId,
          },
          orderBy: { createdAt: "desc" },
        });

        const updateMsg = formatWhatsAppMessage(
          updateTemplate.body,
          {
            student_name: enr.student.name,
            class_name: enr.class?.name || lesson.class.name,
            teacher_name: lesson.teacher.name,
            old_date: oldDateStr,
            old_start_time: oldTimeStr,
            old_end_time: oldEndTimeStr,
            new_date: dateStr,
            new_start_time: startTimeStr,
            new_end_time: endTimeStr,
            classroom_name: lesson.classroom.name,
            branch_name: lesson.branch.name,
          },
          updateTemplate.locale
        );

        if (prior && (prior.status === "PENDING_MANUAL" || prior.status === "QUEUED")) {
          await prisma.whatsAppNotification.update({
            where: { id: prior.id },
            data: {
              messageContent: updateMsg,
              revisionNumber: prior.revisionNumber + 1,
            },
          });
        } else {
          const recipient = await resolveStudentWhatsAppRecipient(enr.studentId);
          const updateNotif = await prisma.whatsAppNotification.create({
            data: {
              branchId: lesson.branchId,
              studentId: enr.studentId,
              lessonId,
              classId: lesson.classId,
              revisionNumber: (prior?.revisionNumber || 1) + 1,
              triggerType: "SPECIAL_LESSON_UPDATE",
              recipientPhone: recipient.recipientPhone,
              recipientType: recipient.recipientType,
              recipientName: recipient.recipientName,
              messageContent: updateMsg,
              status: !recipient.recipientPhone
                ? "FAILED_NO_WHATSAPP"
                : config.mode === "AUTO"
                ? "QUEUED"
                : "PENDING_MANUAL",
              contextData: { candidates: recipient.candidates } as any,
              checkedNumbers: recipient.checkedAudit as any,
              triggeredBy: adminId,
            },
          });

          if (config.mode === "AUTO" && recipient.recipientPhone) {
            await tryAutoDispatchOrLeaveQueued(
              updateNotif.id,
              recipient.recipientPhone,
              updateMsg,
              recipient.candidates,
              config
            );
          }
        }
      }
      return;
    }

    // 3C. NEW SPECIAL LESSON CREATED
    const newTemplate = await getActiveWhatsAppTemplate("SPECIAL_LESSON_NEW");
    if (!newTemplate) {
      console.warn("[WA Trigger] No active template configured in database for SPECIAL_LESSON_NEW; skipping.");
      return;
    }

    const newDateStr = formatAlgiersLessonDate(lesson.startsAt, newTemplate.locale);
    const newLessonType = resolveLessonTypeLabel(lesson, newTemplate.locale);

    for (const enr of activeEnrollments) {
      const recipient = await resolveStudentWhatsAppRecipient(enr.studentId);
      const newMsg = formatWhatsAppMessage(
        newTemplate.body,
        {
          student_name: enr.student.name,
          global_number: enr.student.globalNumber,
          class_name: enr.class?.name || lesson.class.name,
          teacher_name: lesson.teacher.name,
          lesson_type: newLessonType,
          date: newDateStr,
          start_time: startTimeStr,
          end_time: endTimeStr,
          classroom_name: lesson.classroom.name,
          branch_name: lesson.branch.name,
        },
        newTemplate.locale
      );

      const notifStatus = !recipient.recipientPhone
        ? "FAILED_NO_WHATSAPP"
        : config.mode === "AUTO"
        ? "QUEUED"
        : "PENDING_MANUAL";

      const createdNotif = await prisma.whatsAppNotification.create({
        data: {
          branchId: lesson.branchId,
          studentId: enr.studentId,
          lessonId,
          classId: lesson.classId,
          triggerType: "SPECIAL_LESSON_NEW",
          recipientPhone: recipient.recipientPhone,
          recipientType: recipient.recipientType,
          recipientName: recipient.recipientName,
          messageContent: newMsg,
          status: notifStatus,
          contextData: { candidates: recipient.candidates } as any,
          checkedNumbers: recipient.checkedAudit as any,
          triggeredBy: adminId,
        },
      });

      if (config.mode === "AUTO" && recipient.recipientPhone) {
        await tryAutoDispatchOrLeaveQueued(
          createdNotif.id,
          recipient.recipientPhone,
          newMsg,
          recipient.candidates,
          config
        );
      }
    }
  } catch (err) {
    console.error("[WA Trigger] handleSpecialLessonWhatsAppTrigger error:", err);
  }
}

// =================================================================
// 4. TRIGGER 4: TEACHER ABSENT ON A LESSON (MARKED & RESTORED)
// =================================================================

export async function handleTeacherAbsentWhatsAppTrigger({
  lessonId,
  isTeacherAbsent,
  adminId,
}: {
  lessonId: number;
  isTeacherAbsent: boolean;
  adminId: string;
}) {
  try {
    const config = await getOrCreateWhatsAppConfig();
    if (config.mode === "OFF" || !config.enableTeacherAbsentTrigger) return;

    const lesson = await prisma.lesson.findUnique({
      where: { id: lessonId },
      include: {
        class: true,
        teacher: true,
        classroom: true,
        branch: true,
        lessonGroups: { include: { class: true } },
      },
    });

    if (!lesson) return;

    // Outdated Guard: Never notify parents if the lesson has already completely ended
    // (e.g., retroactive teacher-absence edits for payroll). Still allowed right before or during class.
    if (lesson.endsAt <= new Date()) {
      return;
    }

    const startTimeStr = formatAlgiersLessonTime(lesson.startsAt);
    const endTimeStr = formatAlgiersLessonTime(lesson.endsAt);

    // 4A. TEACHER MARKED ABSENT -> Notify all active enrolled students across associated groups
    if (isTeacherAbsent) {
      // Cancel any conflicting pending/queued notifications for this lesson (24h warning, absence, prior restore)
      await prisma.whatsAppNotification.updateMany({
        where: {
          lessonId,
          triggerType: {
            in: [
              "ABSENCE",
              "ABSENCE_CORRECTION",
              "CREDIT_ZERO_PRE_LESSON_24H",
              "TEACHER_ABSENT_RESTORED",
            ],
          },
          status: { in: ["PENDING_MANUAL", "QUEUED"] },
        },
        data: {
          status: "DISMISSED",
          errorMessage:
            "Séance annulée (absence de l'enseignant) / تم إلغاء الحصة بسبب غياب الأستاذ",
        },
      });

      const teacherAbsentTemplate = await getActiveWhatsAppTemplate("TEACHER_ABSENT");
      if (!teacherAbsentTemplate) {
        console.warn("[WA Trigger] No active template configured in database for TEACHER_ABSENT; skipping.");
        return;
      }

      const dateStr = formatAlgiersLessonDate(lesson.startsAt, teacherAbsentTemplate.locale);

      const allAssociatedClassIds = Array.from(
        new Set([lesson.classId, ...(lesson.lessonGroups?.map((g) => g.classId) || [])])
      );

      const activeEnrollments = await prisma.enrollment.findMany({
        where: {
          classId: { in: allAssociatedClassIds },
          status: "ACTIVE",
          class: { isCompleted: false, isPaused: false },
        },
        include: {
          student: true,
          class: true,
        },
      });

      const seenStudentIds = new Set<string>();

      for (const enr of activeEnrollments) {
        if (seenStudentIds.has(enr.studentId)) continue;
        seenStudentIds.add(enr.studentId);

        // Deduplicate: skip if an active/sent TEACHER_ABSENT notice already exists for this student & lesson
        const existing = await prisma.whatsAppNotification.findFirst({
          where: {
            studentId: enr.studentId,
            lessonId,
            triggerType: "TEACHER_ABSENT",
            status: { in: ["PENDING_MANUAL", "QUEUED", "SENDING", "SENT"] },
          },
        });
        if (existing) continue;

        const recipient = await resolveStudentWhatsAppRecipient(enr.studentId);
        const msg = formatWhatsAppMessage(
          teacherAbsentTemplate.body,
          {
            student_name: enr.student.name,
            global_number: enr.student.globalNumber,
            class_name: enr.class?.name || lesson.class.name,
            teacher_name: lesson.teacher.name,
            date: dateStr,
            start_time: startTimeStr,
            end_time: endTimeStr,
            classroom_name: lesson.classroom.name,
            branch_name: lesson.branch.name,
          },
          teacherAbsentTemplate.locale
        );

        const notifStatus = !recipient.recipientPhone
          ? "FAILED_NO_WHATSAPP"
          : config.mode === "AUTO"
          ? "QUEUED"
          : "PENDING_MANUAL";

        const createdNotif = await prisma.whatsAppNotification.create({
          data: {
            branchId: lesson.branchId,
            studentId: enr.studentId,
            lessonId,
            classId: enr.classId,
            triggerType: "TEACHER_ABSENT",
            recipientPhone: recipient.recipientPhone,
            recipientType: recipient.recipientType,
            recipientName: recipient.recipientName,
            messageContent: msg,
            status: notifStatus,
            contextData: { candidates: recipient.candidates } as any,
            checkedNumbers: recipient.checkedAudit as any,
            triggeredBy: adminId,
          },
        });

        if (config.mode === "AUTO" && recipient.recipientPhone) {
          await tryAutoDispatchOrLeaveQueued(
            createdNotif.id,
            recipient.recipientPhone,
            msg,
            recipient.candidates,
            config
          );
        }
      }
      return;
    }

    // 4B. TEACHER PRESENCE RESTORED (isTeacherAbsent: true -> false)
    // Revoke any unsent cancellation notices; send restoration confirmation to anyone already notified.
    const priorAlerts = await prisma.whatsAppNotification.findMany({
      where: {
        lessonId,
        triggerType: "TEACHER_ABSENT",
        status: { in: ["PENDING_MANUAL", "QUEUED", "SENT"] },
      },
      include: {
        student: true,
        class: true,
      },
    });

    const restoredStudentIds = new Set<string>();
    let restoredTemplateLoaded = false;
    let restoredTemplate: Awaited<ReturnType<typeof getActiveWhatsAppTemplate>> = null;

    for (const prior of priorAlerts) {
      if (prior.status === "PENDING_MANUAL" || prior.status === "QUEUED") {
        await prisma.whatsAppNotification.update({
          where: { id: prior.id },
          data: {
            status: "REVOKED_CORRECTED",
            errorMessage:
              "Présence de l'enseignant rétablie avant l'envoi / تم إلغاء غياب الأستاذ قبل الإرسال",
          },
        });
        continue;
      }

      if (prior.status === "SENT") {
        if (restoredStudentIds.has(prior.studentId)) continue;
        restoredStudentIds.add(prior.studentId);

        const isActive = await isStudentActiveForWhatsApp(prior.studentId, prior.classId);
        if (!isActive) continue;

        const alreadyRestored = await prisma.whatsAppNotification.findFirst({
          where: {
            studentId: prior.studentId,
            lessonId,
            triggerType: "TEACHER_ABSENT_RESTORED",
            status: { in: ["PENDING_MANUAL", "QUEUED", "SENDING", "SENT"] },
          },
        });
        if (alreadyRestored) continue;

        if (!prior.recipientPhone) continue;

        if (!restoredTemplateLoaded) {
          restoredTemplate = await getActiveWhatsAppTemplate("TEACHER_ABSENT_RESTORED");
          restoredTemplateLoaded = true;
        }
        if (!restoredTemplate) {
          console.warn(
            "[WA Trigger] No active template configured in database for TEACHER_ABSENT_RESTORED; skipping."
          );
          continue;
        }

        const restoredDateStr = formatAlgiersLessonDate(lesson.startsAt, restoredTemplate.locale);
        const restoredMsg = formatWhatsAppMessage(
          restoredTemplate.body,
          {
            student_name: prior.student?.name || prior.recipientName || "التلميذ",
            global_number: prior.student?.globalNumber ?? "",
            class_name: prior.class?.name || lesson.class.name,
            teacher_name: lesson.teacher.name,
            date: restoredDateStr,
            start_time: startTimeStr,
            end_time: endTimeStr,
            classroom_name: lesson.classroom.name,
            branch_name: lesson.branch.name,
          },
          restoredTemplate.locale
        );

        const candidates: PhoneCandidate[] = [
          {
            phone: prior.recipientPhone,
            type: prior.recipientType || "STUDENT_PRIMARY",
            name: prior.recipientName || prior.student?.name || "",
          },
        ];

        const restoredNotif = await prisma.whatsAppNotification.create({
          data: {
            branchId: lesson.branchId,
            studentId: prior.studentId,
            lessonId,
            classId: prior.classId ?? lesson.classId,
            triggerType: "TEACHER_ABSENT_RESTORED",
            recipientPhone: prior.recipientPhone,
            recipientType: prior.recipientType,
            recipientName: prior.recipientName,
            messageContent: restoredMsg,
            status: config.mode === "AUTO" ? "QUEUED" : "PENDING_MANUAL",
            contextData: { candidates } as any,
            triggeredBy: adminId,
          },
        });

        if (config.mode === "AUTO") {
          await tryAutoDispatchOrLeaveQueued(
            restoredNotif.id,
            prior.recipientPhone,
            restoredMsg,
            candidates,
            config
          );
        }
      }
    }
  } catch (err) {
    console.error("[WA Trigger] handleTeacherAbsentWhatsAppTrigger error:", err);
  }
}
