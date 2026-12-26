import prisma from "@/lib/prisma";
import {
  computeStudentCreditAndSessions,
  isLessonApplicableToEnrollment,
  parseCreditResetEventsFromAuditLogs,
  resolvePayerCredit,
} from "@/lib/studentBilling";
import { getAlgiersDayBounds } from "@/lib/algiersDate";
import type { WhatsAppTriggerType } from "@prisma/client";

export interface PhoneCandidate {
  phone: string;
  type: "STUDENT_PRIMARY" | "PARENT_PHONE" | "FAMILY_PAYER";
  name: string;
}

/**
 * Normalizes Algerian mobile numbers to WhatsApp JID format (213XXXXXXXXX)
 */
export function normalizeAlgerianPhone(rawInput?: string | null): string | null {
  if (!rawInput) return null;
  let cleaned = rawInput.replace(/[\s\.\-\(\)\+]/g, "").trim();

  if (cleaned.startsWith("00213")) {
    cleaned = cleaned.substring(2);
  }

  if (/^0[567]\d{8}$/.test(cleaned)) {
    cleaned = "213" + cleaned.substring(1);
  }

  if (/^213[567]\d{8}$/.test(cleaned)) {
    return cleaned;
  }

  if (/^\d{8,15}$/.test(cleaned)) {
    return cleaned;
  }

  return null;
}

/**
 * Checks if the logged-in user is authorized to pair/scan QR and manage the WhatsApp phone link.
 * Permitted for:
 *  - OWNER
 *  - ANNEX branch admin account
 */
export async function canSessionLinkWhatsApp(session: {
  isOwner: boolean;
  isBranchAdmin: boolean;
  branchIds: number[];
}): Promise<boolean> {
  if (session.isOwner) return true;
  if (!session.isBranchAdmin || !Array.isArray(session.branchIds) || session.branchIds.length === 0) {
    return false;
  }
  const annexBranch = await prisma.branch.findFirst({
    where: {
      id: { in: session.branchIds },
      name: { equals: "ANNEX", mode: "insensitive" },
    },
    select: { id: true },
  });
  return Boolean(annexBranch);
}

/**
 * Retrieves the global WhatsApp operational configuration, creating it if missing.
 * Message templates are stored dynamically in `WhatsAppMessageTemplate`.
 */
export async function getOrCreateWhatsAppConfig() {
  let config = await prisma.whatsAppConfig.findUnique({
    where: { id: "GLOBAL" },
  });

  if (!config) {
    config = await prisma.whatsAppConfig.create({
      data: {
        id: "GLOBAL",
        mode: "OFF",
        isConnected: false,
      },
    });
  }

  return config;
}

/**
 * Retrieves the currently active database-configured message template for a trigger.
 * Returns null if no active template is configured in `WhatsAppMessageTemplate`.
 */
export async function getActiveWhatsAppTemplate(triggerType: WhatsAppTriggerType): Promise<{
  id: string;
  triggerType: WhatsAppTriggerType;
  locale: string;
  name: string;
  body: string;
} | null> {
  const active = await prisma.whatsAppMessageTemplate.findFirst({
    where: { triggerType, isActive: true },
    orderBy: { updatedAt: "desc" },
    select: {
      id: true,
      triggerType: true,
      locale: true,
      name: true,
      body: true,
    },
  });

  if (!active || !active.body.trim()) {
    return null;
  }

  return active;
}

/**
 * Lists all configured WhatsApp message templates stored in PostgreSQL.
 */
export async function listWhatsAppTemplates() {
  return prisma.whatsAppMessageTemplate.findMany({
    orderBy: [{ triggerType: "asc" }, { isActive: "desc" }, { updatedAt: "desc" }],
  });
}

/**
 * Checks if a student is currently ACTIVE (not SUSPENDED, TRANSFERRED, UNENROLLED, or REFUNDED)
 * for the given class (or across any active non-completed/non-paused class if classId is omitted).
 */
export async function isStudentActiveForWhatsApp(
  studentId: string,
  classIds?: number | number[] | null
): Promise<boolean> {
  const normalizedIds = Array.isArray(classIds)
    ? classIds.filter((id) => Number(id) > 0)
    : classIds && Number(classIds) > 0
    ? [Number(classIds)]
    : [];

  const activeEnrollment = await prisma.enrollment.findFirst({
    where: {
      studentId,
      status: "ACTIVE",
      ...(normalizedIds.length > 0 ? { classId: { in: normalizedIds } } : {}),
      class: {
        isCompleted: false,
        isPaused: false,
      },
    },
    select: { id: true },
  });

  return Boolean(activeEnrollment);
}

/**
 * Given a list of WhatsAppNotification stubs, filters out any belonging to suspended,
 * transferred, unenrolled, refunded, or otherwise inactive students (or completed/paused classes).
 */
export async function filterActiveStudentNotifications<
  T extends { studentId: string; classId: number | null }
>(rows: T[]): Promise<T[]> {
  if (rows.length === 0) return [];

  const uniqueStudentIds = Array.from(new Set(rows.map((r) => r.studentId)));
  const activeEnrollments = await prisma.enrollment.findMany({
    where: {
      studentId: { in: uniqueStudentIds },
      status: "ACTIVE",
      class: {
        isCompleted: false,
        isPaused: false,
      },
    },
    select: { studentId: true, classId: true },
  });

  const activeStudentsSet = new Set<string>();
  const activeStudentClassSet = new Set<string>();
  for (const enr of activeEnrollments) {
    activeStudentsSet.add(enr.studentId);
    activeStudentClassSet.add(`${enr.studentId}:${enr.classId}`);
  }

  return rows.filter((row) => {
    if (row.classId !== null && row.classId !== undefined) {
      return activeStudentClassSet.has(`${row.studentId}:${row.classId}`);
    }
    return activeStudentsSet.has(row.studentId);
  });
}

/**
 * Evaluates whether a WhatsApp notification is outdated and must NOT be sent
 * (neither automatically nor manually) to avoid misleading parents about past days/lessons.
 */
export function getOutdatedNotificationReason(notif: {
  triggerType: string;
  createdAt: Date | string;
  lesson?: { startsAt: Date | string; endsAt?: Date | string | null } | null;
}): string | null {
  const now = new Date();
  const { startUtc: startOfTodayAlgiers } = getAlgiersDayBounds(now);
  const createdAt = notif.createdAt instanceof Date ? notif.createdAt : new Date(notif.createdAt);
  const lessonStart = notif.lesson?.startsAt
    ? notif.lesson.startsAt instanceof Date
      ? notif.lesson.startsAt
      : new Date(notif.lesson.startsAt)
    : null;
  const lessonEnd = notif.lesson?.endsAt
    ? notif.lesson.endsAt instanceof Date
      ? notif.lesson.endsAt
      : new Date(notif.lesson.endsAt)
    : null;

  if (notif.triggerType === "ABSENCE" || notif.triggerType === "ABSENCE_CORRECTION") {
    if (lessonStart && lessonStart < startOfTodayAlgiers) {
      return "Expiré : séance d'une journée passée / منتهي الصلاحية (حصة يوم سابق)";
    }
    if (createdAt < startOfTodayAlgiers) {
      return "Expiré : absence d'une journée précédente / منتهي الصلاحية (غياب يوم سابق)";
    }
    return null;
  }

  if (
    notif.triggerType === "TEACHER_ABSENT" ||
    notif.triggerType === "TEACHER_ABSENT_RESTORED"
  ) {
    const cutoff = lessonEnd || lessonStart;
    if (cutoff && cutoff <= now) {
      return "Expiré : la séance concernée est déjà terminée / منتهي الصلاحية (انتهى موعد الحصة)";
    }
    if (!cutoff && createdAt < startOfTodayAlgiers) {
      return "Expiré : avis d'absence enseignant d'une journée passée / منتهي الصلاحية";
    }
    return null;
  }

  if (
    notif.triggerType === "SPECIAL_LESSON_NEW" ||
    notif.triggerType === "SPECIAL_LESSON_UPDATE" ||
    notif.triggerType === "SPECIAL_LESSON_CANCELLED"
  ) {
    if (lessonStart && lessonStart <= now) {
      return "Expiré : la séance spéciale est déjà passée / منتهي الصلاحية (الحصة الخاصة انتهى موعدها)";
    }
    if (!lessonStart && createdAt < startOfTodayAlgiers) {
      return "Expiré : annonce d'une journée passée / منتهي الصلاحية";
    }
    return null;
  }

  if (notif.triggerType === "CREDIT_ZERO_PRE_LESSON_24H") {
    if (lessonStart && lessonStart <= now) {
      return "Expiré : la séance concernée a déjà commencé / منتهي الصلاحية (الحصة بدأت بالفعل)";
    }
    if (!lessonStart && createdAt < startOfTodayAlgiers) {
      return "Expiré : rappel d'une journée précédente / منتهي الصلاحية";
    }
    return null;
  }

  // CREDIT_ZERO_INSTANT and any other trigger: same Algiers calendar day only
  if (createdAt < startOfTodayAlgiers) {
    return "Expiré : notification d'une journée précédente / منتهي الصلاحية (إشعار يوم سابق)";
  }
  return null;
}

/**
 * Checks whether the current Algiers wall-clock time falls inside Quiet Hours.
 */
export function isWithinQuietHours(config: {
  quietHoursEnabled?: boolean;
  quietHoursStart?: string | null;
  quietHoursEnd?: string | null;
}): boolean {
  if (!config.quietHoursEnabled) return false;
  const startStr = config.quietHoursStart || "22:00";
  const endStr = config.quietHoursEnd || "08:00";

  const [sh, sm] = startStr.split(":").map(Number);
  const [eh, em] = endStr.split(":").map(Number);
  if (isNaN(sh) || isNaN(sm) || isNaN(eh) || isNaN(em)) return false;

  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Algiers",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const nowStr = formatter.format(new Date());
  const [nh, nm] = nowStr.split(":").map(Number);

  const curMins = nh * 60 + nm;
  const startMins = sh * 60 + sm;
  const endMins = eh * 60 + em;

  if (startMins <= endMins) {
    return curMins >= startMins && curMins < endMins;
  }
  // Wraps past midnight (e.g., 22:00 -> 08:00)
  return curMins >= startMins || curMins < endMins;
}

/**
 * Builds the deduplicated waterfall phone list for a student:
 * 1. Student primary phone (student.phone)
 * 2. Parent phone numbers (student.parentPhoneNumbers[])
 * 3. Family payer phone & parents
 */
export async function buildStudentPhoneCandidates(
  studentId: string
): Promise<{ student: any; candidates: PhoneCandidate[] }> {
  const student = await prisma.student.findUnique({
    where: { id: studentId },
    include: {
      parentPhoneNumbers: true,
      family: {
        include: {
          payerStudent: {
            include: { parentPhoneNumbers: true },
          },
        },
      },
    },
  });

  if (!student) {
    return { student: null, candidates: [] };
  }

  const seen = new Set<string>();
  const candidates: PhoneCandidate[] = [];

  const pushCandidate = (
    rawPhone: string | null | undefined,
    type: PhoneCandidate["type"],
    name: string
  ) => {
    const norm = normalizeAlgerianPhone(rawPhone);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      candidates.push({ phone: norm, type, name });
    }
  };

  // 1. Student Global/Primary Phone
  pushCandidate(student.phone, "STUDENT_PRIMARY", student.name);

  // 2. Parent Phone Numbers
  for (const p of student.parentPhoneNumbers) {
    pushCandidate(p.phone, "PARENT_PHONE", `ولي أمر ${student.name}`);
  }

  // 3. Family Payer Fallback
  if (student.family?.payerStudent && student.family.payerStudent.id !== student.id) {
    const payer = student.family.payerStudent;
    pushCandidate(payer.phone, "FAMILY_PAYER", `المسؤول العائلي (${payer.name})`);
    for (const p of payer.parentPhoneNumbers || []) {
      pushCandidate(p.phone, "FAMILY_PAYER", `ولي أمر العائلة (${payer.name})`);
    }
  }

  return { student, candidates };
}

export interface ResolvedRecipient {
  recipientPhone: string | null;
  recipientType: "STUDENT_PRIMARY" | "PARENT_PHONE" | "FAMILY_PAYER" | null;
  recipientName: string | null;
  checkedAudit: Array<{ phone: string; type: string; hasWhatsApp: boolean }>;
  candidates: PhoneCandidate[];
}

/**
 * Sequential waterfall contact resolution:
 * 1. Uses 14-day WhatsAppNumberCache in PostgreSQL first.
 * 2. If WHATSAPP_BRIDGE_URL is explicitly configured (direct mode), verifies uncached numbers via bridge.
 * 3. In Cloud-Sync mode (Vercel + standalone wa-bridge), tentatively selects the highest-priority
 *    non-rejected number and passes the full waterfall `candidates` list so `wa-bridge` verifies
 *    availability live via `sock.onWhatsApp()` at dispatch time.
 */
export async function resolveStudentWhatsAppRecipient(studentId: string): Promise<ResolvedRecipient> {
  const { student, candidates } = await buildStudentPhoneCandidates(studentId);

  if (!student || candidates.length === 0) {
    return {
      recipientPhone: null,
      recipientType: null,
      recipientName: null,
      checkedAudit: [],
      candidates: [],
    };
  }

  const fourteenDaysAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
  const cachedRows = await prisma.whatsAppNumberCache.findMany({
    where: {
      phone: { in: candidates.map((c) => c.phone) },
      lastCheckedAt: { gte: fourteenDaysAgo },
    },
  });
  const cacheMap = new Map(cachedRows.map((r) => [r.phone, r.hasWhatsApp]));

  const directBridgeUrl = process.env.WHATSAPP_BRIDGE_URL?.trim();
  const apiKey = process.env.WHATSAPP_BRIDGE_SECRET || "massinissa_secret_key_2026";
  const checkedAudit: Array<{ phone: string; type: string; hasWhatsApp: boolean }> = [];
  const viableCandidates: PhoneCandidate[] = [];

  for (const cand of candidates) {
    if (cacheMap.has(cand.phone)) {
      const hasWA = Boolean(cacheMap.get(cand.phone));
      checkedAudit.push({ phone: cand.phone, type: cand.type, hasWhatsApp: hasWA });
      if (hasWA) {
        viableCandidates.push(cand);
      }
      continue;
    }

    // If direct bridge URL is explicitly configured, try synchronous verification
    if (directBridgeUrl) {
      try {
        const res = await fetch(`${directBridgeUrl}/api/check-number`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": apiKey,
          },
          body: JSON.stringify({ phone: cand.phone }),
          signal: AbortSignal.timeout(5000),
        });

        if (res.ok) {
          const data = await res.json();
          const hasWA = Boolean(data.exists);
          checkedAudit.push({ phone: cand.phone, type: cand.type, hasWhatsApp: hasWA });
          await prisma.whatsAppNumberCache.upsert({
            where: { phone: cand.phone },
            update: {
              hasWhatsApp: hasWA,
              jid: hasWA ? `${cand.phone}@s.whatsapp.net` : null,
              lastCheckedAt: new Date(),
            },
            create: {
              phone: cand.phone,
              hasWhatsApp: hasWA,
              jid: hasWA ? `${cand.phone}@s.whatsapp.net` : null,
              lastCheckedAt: new Date(),
            },
          });
          if (hasWA) {
            viableCandidates.push(cand);
            // Since verified live, include any remaining unchecked fallbacks just in case
            const idx = candidates.indexOf(cand);
            for (let j = idx + 1; j < candidates.length; j++) {
              if (cacheMap.get(candidates[j].phone) !== false) {
                viableCandidates.push(candidates[j]);
              }
            }
            break;
          }
          continue;
        }
      } catch {
        // Direct bridge temporarily unreachable; keep candidate for async verification on send
      }
    }

    // Uncached in Cloud-Sync mode: keep in waterfall list for live verification by wa-bridge
    viableCandidates.push(cand);
  }

  if (viableCandidates.length === 0) {
    return {
      recipientPhone: null,
      recipientType: null,
      recipientName: null,
      checkedAudit,
      candidates: [],
    };
  }

  const primary = viableCandidates[0];
  return {
    recipientPhone: primary.phone,
    recipientType: primary.type,
    recipientName: primary.name,
    checkedAudit,
    candidates: viableCandidates,
  };
}

export type WhatsAppCreditStatus =
  | "ZERO_OR_NEGATIVE"
  | "HAS_CREDIT"
  | "EXEMPT"
  | "INACTIVE"
  | "ERROR";

export interface WhatsAppCreditEvaluation {
  status: WhatsAppCreditStatus;
  isZeroOrNegative: boolean;
  netSessions: number | null;
  purchasedSessions?: number;
  attendedSessions?: number;
  reason?: string;
}

export function whatsappCreditKey(studentId: string, classId: number): string {
  return `${studentId}:::${classId}`;
}

/**
 * Pure classification helper translating a canonical `computeStudentCreditAndSessions` result
 * into a WhatsApp credit-alert verdict. Guarantees that exempt/formation/free/100%-waived
 * enrollments NEVER trigger false zero-credit messages even though their `netSessions` is 0.
 */
export function classifyWhatsAppCreditResult(
  creditResult: ReturnType<typeof computeStudentCreditAndSessions>,
  options?: { isSiblingWaived100?: boolean; payerRemainingCredit?: number }
): WhatsAppCreditEvaluation {
  if (
    creditResult.isFormation ||
    creditResult.isNonPayer ||
    creditResult.isSiblingWaived ||
    creditResult.isZeroFeeDiscount ||
    creditResult.effectiveLessonPrice <= 0 ||
    creditResult.slotSchedule?.unlimitedFreeClass ||
    options?.isSiblingWaived100
  ) {
    return {
      status: "EXEMPT",
      isZeroOrNegative: false,
      netSessions: options?.isSiblingWaived100
        ? (options.payerRemainingCredit ?? creditResult.netSessions)
        : creditResult.netSessions,
      purchasedSessions: creditResult.purchasedSessions,
      attendedSessions: creditResult.attendedSessions,
      reason: creditResult.isFormation
        ? "FORMATION"
        : creditResult.isNonPayer
        ? "NON_PAYER"
        : creditResult.isZeroFeeDiscount
        ? "ZERO_FEE_DISCOUNT"
        : creditResult.isSiblingWaived || options?.isSiblingWaived100
        ? "SIBLING_WAIVED"
        : "FREE_CLASS",
    };
  }

  const isZeroOrNegative = creditResult.netSessions <= 0;
  return {
    status: isZeroOrNegative ? "ZERO_OR_NEGATIVE" : "HAS_CREDIT",
    isZeroOrNegative,
    netSessions: creditResult.netSessions,
    purchasedSessions: creditResult.purchasedSessions,
    attendedSessions: creditResult.attendedSessions,
  };
}

/**
 * Canonical batched credit evaluator for WhatsApp notifications.
 * Mirrors the exact billing rules used across PaymentGrid, StudentPaymentDetails,
 * AttendanceRoster, and suspension debt analysis:
 * - Queries `TUITION_4SESSION` vouchers (excluding voided/refunded, subtracting partial refunds)
 * - Includes class lessons + merged `lessonGroups`, full `attendances` (preserving revision
 *   visitor timestamps for post-revision gap exemption), `catchUpAttendances`, `transfersTo`,
 *   `transfersFrom`, `creditResetOffset`, `REINSTATE_ENROLLMENT` audit events, `payerHistory`,
 *   owner discounts (`DISCOUNTED`), `SCHOOL_FEES_ONLY` teacher percentages, and sibling discounts
 * - Never fails open on errors (`status: "ERROR"`, `isZeroOrNegative: false`)
 */
export async function evaluateStudentsWhatsAppCreditBatch(
  pairs: Array<{ studentId: string; classId: number }>
): Promise<Map<string, WhatsAppCreditEvaluation>> {
  const results = new Map<string, WhatsAppCreditEvaluation>();
  if (!Array.isArray(pairs) || pairs.length === 0) return results;

  const uniquePairs: Array<{ studentId: string; classId: number; key: string }> = [];
  const seenKeys = new Set<string>();
  for (const p of pairs) {
    const cId = Number(p.classId);
    if (!p.studentId || !Number.isFinite(cId) || cId <= 0) continue;
    const key = whatsappCreditKey(p.studentId, cId);
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      uniquePairs.push({ studentId: p.studentId, classId: cId, key });
    }
  }

  if (uniquePairs.length === 0) return results;

  const uniqueStudentIds = Array.from(new Set(uniquePairs.map((p) => p.studentId)));
  const uniqueClassIds = Array.from(new Set(uniquePairs.map((p) => p.classId)));

  try {
    const enrollments = await prisma.enrollment.findMany({
      where: {
        studentId: { in: uniqueStudentIds },
        classId: { in: uniqueClassIds },
        status: "ACTIVE",
      },
      include: {
        class: {
          include: {
            FormationLevel: true,
            teacherClassRates: true,
            teacher: {
              include: {
                TeacherPayRate: { orderBy: { effectiveFrom: "desc" }, take: 1 },
              },
            },
          },
        },
        student: {
          select: {
            id: true,
            payerStatus: true,
            familyId: true,
            family: {
              select: {
                id: true,
                payerStudentId: true,
                discountPercentage: true,
              },
            },
            enrollments: {
              select: { classId: true, status: true },
            },
          },
        },
        transfersFrom: {
          include: {
            toEnrollment: { select: { id: true, classId: true } },
            fromEnrollment: { select: { status: true } },
          },
        },
        transfersTo: {
          include: {
            fromEnrollment: {
              include: {
                class: { select: { id: true, pricePerCycle: true } },
              },
            },
          },
        },
        payerHistory: { orderBy: { effectiveFrom: "asc" } },
      },
      orderBy: { enrolledAt: "desc" },
    });

    const enrollmentByKey = new Map<string, (typeof enrollments)[number]>();
    for (const enr of enrollments) {
      const key = whatsappCreditKey(enr.studentId, enr.classId);
      if (!enrollmentByKey.has(key)) {
        enrollmentByKey.set(key, enr);
      }
    }

    const activeCandidates: Array<{
      key: string;
      studentId: string;
      classId: number;
      enrollment: (typeof enrollments)[number];
      effectivePayerStatus: string;
    }> = [];
    const payerStudentIdsSet = new Set<string>();

    for (const pair of uniquePairs) {
      const enr = enrollmentByKey.get(pair.key);
      if (!enr || enr.class.isCompleted || enr.class.isPaused) {
        results.set(pair.key, {
          status: "INACTIVE",
          isZeroOrNegative: false,
          netSessions: null,
          reason: !enr ? "NO_ACTIVE_ENROLLMENT" : "CLASS_INACTIVE",
        });
        continue;
      }

      const c = enr.class;
      const isFormation = Boolean(c.isFormation || c.FormationLevel || c.formationLevelId);
      if (isFormation) {
        results.set(pair.key, {
          status: "EXEMPT",
          isZeroOrNegative: false,
          netSessions: null,
          reason: "FORMATION",
        });
        continue;
      }

      if (Number(c.pricePerCycle || 0) <= 0) {
        results.set(pair.key, {
          status: "EXEMPT",
          isZeroOrNegative: false,
          netSessions: null,
          reason: "FREE_CLASS",
        });
        continue;
      }

      const rawEnrStatus = enr.payerStatus === "SUSPENDED" ? "NORMAL" : enr.payerStatus;
      const effectivePayerStatus = rawEnrStatus || enr.student.payerStatus || "NORMAL";
      if (
        effectivePayerStatus === "NON_PAYER" ||
        effectivePayerStatus === "FREE_ALL" ||
        effectivePayerStatus === "FREE_TUITION"
      ) {
        results.set(pair.key, {
          status: "EXEMPT",
          isZeroOrNegative: false,
          netSessions: 0,
          reason: "NON_PAYER",
        });
        continue;
      }

      const payerId = enr.student.family?.payerStudentId;
      if (payerId && payerId !== enr.studentId) {
        payerStudentIdsSet.add(payerId);
      }

      activeCandidates.push({
        key: pair.key,
        studentId: pair.studentId,
        classId: pair.classId,
        enrollment: enr,
        effectivePayerStatus,
      });
    }

    if (activeCandidates.length === 0) return results;

    const evalStudentIds = Array.from(new Set(activeCandidates.map((c) => c.studentId)));
    const evalClassIds = Array.from(new Set(activeCandidates.map((c) => c.classId)));
    const evalEnrollmentIds = activeCandidates.map((c) => c.enrollment.id);
    const uniquePayerStudentIds = Array.from(payerStudentIdsSet);

    const [
      allVouchers,
      allLessons,
      allAttendances,
      allCatchUps,
      allResetAuditLogs,
      payerStudents,
    ] = await Promise.all([
      prisma.voucher.findMany({
        where: {
          studentId: { in: evalStudentIds },
          isVoided: false,
          isRefund: false,
          status: { not: "REFUNDED" },
          paymentType: "TUITION_4SESSION",
          OR: [{ classId: { in: evalClassIds } }, { classId: null }],
        },
        include: { refunds: true },
        orderBy: { issuedAt: "asc" },
      }),
      prisma.lesson.findMany({
        where: {
          isFree: false,
          OR: [
            { classId: { in: evalClassIds } },
            { lessonGroups: { some: { classId: { in: evalClassIds } } } },
          ],
        },
        select: {
          id: true,
          classId: true,
          startsAt: true,
          isFree: true,
          isTeacherAbsent: true,
          lessonGroups: { select: { classId: true } },
        },
        orderBy: { startsAt: "asc" },
      }),
      prisma.attendance.findMany({
        where: {
          studentId: { in: evalStudentIds },
          lesson: {
            isFree: false,
            OR: [
              { classId: { in: evalClassIds } },
              { lessonGroups: { some: { classId: { in: evalClassIds } } } },
            ],
          },
        },
        include: {
          lesson: {
            select: {
              id: true,
              classId: true,
              startsAt: true,
              isFree: true,
              isTeacherAbsent: true,
              lessonGroups: { select: { classId: true } },
            },
          },
        },
      }),
      prisma.catchUpAttendance.findMany({
        where: {
          studentId: { in: evalStudentIds },
          missedLesson: {
            OR: [
              { classId: { in: evalClassIds } },
              { lessonGroups: { some: { classId: { in: evalClassIds } } } },
            ],
          },
        },
        include: {
          missedLesson: {
            select: {
              id: true,
              classId: true,
              startsAt: true,
              isFree: true,
              isTeacherAbsent: true,
              lessonGroups: { select: { classId: true } },
            },
          },
        },
      }),
      prisma.auditLog.findMany({
        where: {
          entityType: "ENROLLMENT",
          action: "REINSTATE_ENROLLMENT",
          entityId: { in: evalEnrollmentIds.map(String) },
        },
        select: { id: true, entityId: true, action: true, oldValue: true, newValue: true, timestamp: true },
        orderBy: [{ timestamp: "asc" }, { id: "asc" }],
      }),
      uniquePayerStudentIds.length > 0
        ? prisma.student.findMany({
            where: { id: { in: uniquePayerStudentIds } },
            include: {
              enrollments: {
                include: {
                  transfersFrom: true,
                  transfersTo: {
                    include: { fromEnrollment: { include: { class: true } } },
                  },
                  payerHistory: { orderBy: { effectiveFrom: "asc" } },
                  class: {
                    include: {
                      FormationLevel: true,
                      teacherClassRates: true,
                      teacher: {
                        include: {
                          TeacherPayRate: { orderBy: { effectiveFrom: "desc" }, take: 1 },
                        },
                      },
                    },
                  },
                },
              },
              vouchers: {
                where: { isVoided: false, isRefund: false },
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
          })
        : Promise.resolve([]),
    ]);

    // Build O(1) lookup indices
    const vouchersByStudent = new Map<string, typeof allVouchers>();
    for (const v of allVouchers) {
      const list = vouchersByStudent.get(v.studentId) || [];
      list.push(v);
      vouchersByStudent.set(v.studentId, list);
    }

    const evalClassIdSet = new Set(evalClassIds);
    const lessonsByClass = new Map<number, typeof allLessons>();
    for (const l of allLessons) {
      const associated = new Set<number>([
        l.classId,
        ...(l.lessonGroups?.map((lg) => lg.classId) || []),
      ]);
      for (const cid of associated) {
        if (!evalClassIdSet.has(cid)) continue;
        const list = lessonsByClass.get(cid) || [];
        list.push(l);
        lessonsByClass.set(cid, list);
      }
    }

    const attsByStudent = new Map<string, typeof allAttendances>();
    for (const a of allAttendances) {
      const list = attsByStudent.get(a.studentId) || [];
      list.push(a);
      attsByStudent.set(a.studentId, list);
    }

    const catchUpsByStudent = new Map<string, typeof allCatchUps>();
    for (const cu of allCatchUps) {
      const list = catchUpsByStudent.get(cu.studentId) || [];
      list.push(cu);
      catchUpsByStudent.set(cu.studentId, list);
    }

    const resetLogsByEnrId = new Map<string, typeof allResetAuditLogs>();
    for (const log of allResetAuditLogs) {
      const list = resetLogsByEnrId.get(log.entityId) || [];
      list.push(log);
      resetLogsByEnrId.set(log.entityId, list);
    }

    const payerStudentMap = new Map(payerStudents.map((p) => [p.id, p]));
    const payerCreditCache = new Map<
      string,
      { isPayerActiveAndPaid: boolean; netSessions: number }
    >();

    for (const cand of activeCandidates) {
      const { key, studentId, classId, enrollment, effectivePayerStatus } = cand;
      const c = enrollment.class;
      const student = enrollment.student;

      const classVouchers = (vouchersByStudent.get(studentId) || []).filter(
        (v) => v.classId === classId || v.classId === null
      );
      const classLessons = lessonsByClass.get(classId) || [];

      const rawAtts = (attsByStudent.get(studentId) || []).filter((att) => {
        if (!att.lesson || att.lesson.isFree) return false;
        return (
          att.lesson.classId === classId ||
          Boolean(att.lesson.lessonGroups?.some((lg) => lg.classId === classId))
        );
      });

      const applicableAtts = rawAtts.filter((att) => {
        if (att.isRevisionVisitor) return true;
        return isLessonApplicableToEnrollment(
          {
            ...att.lesson,
            hasExplicitAttendance: att.status === "PRESENT",
            status: att.status,
          },
          classId,
          { ...enrollment, student } as any
        );
      });

      const applicableCatchUps = (catchUpsByStudent.get(studentId) || []).filter((cu) => {
        if (!cu.missedLesson || cu.recordedBy === "transfer") return false;
        const belongsToClass =
          cu.missedLesson.classId === classId ||
          Boolean(cu.missedLesson.lessonGroups?.some((lg) => lg.classId === classId));
        if (!belongsToClass) return false;
        return isLessonApplicableToEnrollment(cu.missedLesson, classId, {
          ...enrollment,
          student,
        } as any);
      });

      const resetEvents = parseCreditResetEventsFromAuditLogs(
        resetLogsByEnrId.get(String(enrollment.id)) || []
      );

      // Sibling / Family payer resolution (matches PaymentGrid & StudentPaymentDetails)
      const family = student.family;
      const payerId = family?.payerStudentId;
      const payerStudent = payerId && payerId !== studentId ? payerStudentMap.get(payerId) : null;
      let isPayerInClass = false;
      let isPayerActiveAndPaid = false;
      let payerRemainingCredit: number | undefined = undefined;

      if (payerStudent) {
        isPayerInClass = (payerStudent.enrollments || []).some(
          (pe) => pe.classId === classId && (pe.status === "ACTIVE" || !pe.status)
        );
        if (isPayerInClass) {
          const payerCacheKey = `${payerStudent.id}:::${classId}`;
          let cachedPayer = payerCreditCache.get(payerCacheKey);
          if (!cachedPayer) {
            const payerRes = resolvePayerCredit({
              payerStudent,
              classId,
              classPricePerCycle: Number(c.pricePerCycle || 0),
              isFormation: false,
            });
            cachedPayer = {
              isPayerActiveAndPaid: payerRes.isPayerActiveAndPaid,
              netSessions: payerRes.netSessions,
            };
            payerCreditCache.set(payerCacheKey, cachedPayer);
          }
          isPayerActiveAndPaid = cachedPayer.isPayerActiveAndPaid;
          payerRemainingCredit = cachedPayer.netSessions;
        }
      }

      const isDiscounted = effectivePayerStatus === "DISCOUNTED";
      const isSiblingDiscount = !isDiscounted && isPayerInClass;
      const siblingDiscountPct = isSiblingDiscount
        ? Number(family?.discountPercentage ?? 50)
        : 0;
      const isSiblingWaived100 = isSiblingDiscount && siblingDiscountPct >= 100;

      const teacherOverride = (c.teacherClassRates || []).find(
        (tcr) => tcr.teacherId === c.teacherId
      )?.percentage;
      const teacherPercentage =
        teacherOverride != null
          ? Number(teacherOverride)
          : c.teacher?.TeacherPayRate?.[0]?.percentageOfSessionFee != null
          ? Number(c.teacher.TeacherPayRate[0].percentageOfSessionFee)
          : null;

      const creditResult = computeStudentCreditAndSessions({
        pricePerCycle: Number(c.pricePerCycle || 0),
        isFormation: false,
        payerStatus: effectivePayerStatus,
        discountType: enrollment.discountType,
        discountValue: enrollment.discountValue,
        payerHistory: enrollment.payerHistory,
        siblingDiscountPercentage: siblingDiscountPct,
        isSiblingWaived: isSiblingWaived100,
        isPayerSiblingPaid: isPayerActiveAndPaid,
        isPayerActiveAndPaid,
        payerRemainingCredit: isSiblingWaived100 ? payerRemainingCredit : undefined,
        teacherPercentage,
        tuitionVouchers: classVouchers,
        transfersIn: enrollment.transfersTo || [],
        transfersOut: enrollment.transfersFrom || [],
        creditResetOffset: Number(enrollment.creditResetOffset || 0),
        creditResetEvents: resetEvents,
        attendances: applicableAtts,
        lessons: classLessons,
        catchUps: applicableCatchUps,
        enrolledAt: enrollment.enrolledAt,
        enrollmentStatus: enrollment.status,
      });

      results.set(
        key,
        classifyWhatsAppCreditResult(creditResult, {
          isSiblingWaived100,
          payerRemainingCredit,
        })
      );
    }

    return results;
  } catch (err) {
    console.error("evaluateStudentsWhatsAppCreditBatch error:", err);
    for (const pair of uniquePairs) {
      if (!results.has(pair.key)) {
        results.set(pair.key, {
          status: "ERROR",
          isZeroOrNegative: false,
          netSessions: null,
          reason: "EVALUATION_ERROR",
        });
      }
    }
    return results;
  }
}

/**
 * Evaluates a single student's live WhatsApp credit status for a specific class.
 */
export async function evaluateStudentWhatsAppCredit(
  studentId: string,
  classId?: number | null
): Promise<WhatsAppCreditEvaluation> {
  if (!studentId || !classId || Number(classId) <= 0) {
    return {
      status: "INACTIVE",
      isZeroOrNegative: false,
      netSessions: null,
      reason: "MISSING_CLASS_ID",
    };
  }

  const cId = Number(classId);
  const map = await evaluateStudentsWhatsAppCreditBatch([{ studentId, classId: cId }]);
  return (
    map.get(whatsappCreditKey(studentId, cId)) || {
      status: "ERROR",
      isZeroOrNegative: false,
      netSessions: null,
      reason: "NOT_EVALUATED",
    }
  );
}

/**
 * Just-In-Time (JIT) Verification of Student Credit Balance.
 * Returns true ONLY when the student is verified to have 0 or negative remaining paid sessions.
 * Fails SAFE (returns false) on missing classId, inactive/exempt enrollments, or errors.
 */
export async function verifyCreditIsStillZeroJit(
  studentId: string,
  classId?: number | null
): Promise<boolean> {
  const evaluation = await evaluateStudentWhatsAppCredit(studentId, classId);
  return evaluation.status === "ZERO_OR_NEGATIVE";
}

/**
 * Automatically revokes or dismisses any PENDING_MANUAL / QUEUED zero-credit WhatsApp
 * notifications for a student (optionally scoped to one class) once their live credit
 * balance becomes positive or exempt (e.g., after payment, transfer, discount, or reinstatement).
 */
export async function revokeSettledCreditNotificationsForStudent(
  studentId: string,
  classId?: number | null
): Promise<{ revokedCount: number; dismissedCount: number }> {
  try {
    if (!studentId) return { revokedCount: 0, dismissedCount: 0 };

    const pendingCreditNotifs = await prisma.whatsAppNotification.findMany({
      where: {
        studentId,
        ...(classId && Number(classId) > 0 ? { classId: Number(classId) } : {}),
        triggerType: { in: ["CREDIT_ZERO_INSTANT", "CREDIT_ZERO_PRE_LESSON_24H"] },
        status: { in: ["PENDING_MANUAL", "QUEUED"] },
      },
      select: { id: true, studentId: true, classId: true },
    });

    if (pendingCreditNotifs.length === 0) {
      return { revokedCount: 0, dismissedCount: 0 };
    }

    const pairs = pendingCreditNotifs
      .filter((n): n is { id: string; studentId: string; classId: number } => Boolean(n.classId))
      .map((n) => ({ studentId: n.studentId, classId: n.classId }));

    const evalMap = await evaluateStudentsWhatsAppCreditBatch(pairs);

    const revokeIds: string[] = [];
    const dismissIds: string[] = [];

    for (const n of pendingCreditNotifs) {
      if (!n.classId) {
        dismissIds.push(n.id);
        continue;
      }
      const ev = evalMap.get(whatsappCreditKey(n.studentId, n.classId));
      if (!ev || ev.status === "ERROR" || ev.status === "ZERO_OR_NEGATIVE") continue;
      if (ev.status === "HAS_CREDIT") {
        revokeIds.push(n.id);
      } else {
        dismissIds.push(n.id);
      }
    }

    let revokedCount = 0;
    let dismissedCount = 0;

    if (revokeIds.length > 0) {
      const res = await prisma.whatsAppNotification.updateMany({
        where: { id: { in: revokeIds }, status: { in: ["PENDING_MANUAL", "QUEUED"] } },
        data: {
          status: "REVOKED_PAYMENT",
          errorMessage: "Paiement régularisé avant l'envoi / تم تسوية الاشتراك قبل الإرسال",
        },
      });
      revokedCount = res.count;
    }

    if (dismissIds.length > 0) {
      const res = await prisma.whatsAppNotification.updateMany({
        where: { id: { in: dismissIds }, status: { in: ["PENDING_MANUAL", "QUEUED"] } },
        data: {
          status: "DISMISSED",
          errorMessage:
            "Élève exonéré, inactif ou en formation / التلميذ معفى أو غير نشط أو في دورة تكوينية",
        },
      });
      dismissedCount = res.count;
    }

    return { revokedCount, dismissedCount };
  } catch (err) {
    console.error("revokeSettledCreditNotificationsForStudent error:", err);
    return { revokedCount: 0, dismissedCount: 0 };
  }
}
