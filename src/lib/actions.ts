"use server";

import {
  handleAttendanceWhatsAppTrigger,
  handleCreditZeroInstantTrigger,
  handleSpecialLessonWhatsAppTrigger,
  handleTeacherAbsentWhatsAppTrigger,
} from "./whatsappTriggers";
import {
  evaluateStudentWhatsAppCredit,
  evaluateStudentsWhatsAppCreditBatch,
  whatsappCreditKey,
  revokeSettledCreditNotificationsForStudent,
} from "./whatsappUtils";


import { revalidatePath } from "next/cache";
import { revalidateFinancialRoutes } from "@/lib/revalidation";
import { parseFinanceActionDate } from "@/lib/financeTreasury";
import { invalidateTodayAttendanceSummaryCache } from "@/lib/dashboardAttendance";

const safeRevalidatePath = (path: string) => {
  try {
    revalidatePath(path);
    revalidatePath(`/[locale]${path}`, "page");
    revalidatePath(`/ar${path}`);
    revalidatePath(`/fr${path}`);
  } catch {
    // Ignore outside Next.js request contexts (e.g., CLI / test scripts)
  }
};
import {
  ClassSchema,
  StudentSchema,
  SubjectSchema,
  TeacherSchema,
  ParentSchema,
  LessonSchema,
  AnnouncementSchema,
  PaymentSchema,
  VoucherSchema,
  VoucherEditSchema,
  VoucherSeriesSchema,
  FamilySchema,
  EnrollmentTransferSchema,
  WorkshopSchema,
  workshopSchema,
  RegisterParticipantSchema,
  registerParticipantSchema,
  WorkshopPaymentSchema,
  workshopPaymentSchema,
  RefundSchema,
  enrollmentDiscountSchema,
  EnrollmentDiscountSchema,
} from "./formValidationSchemas";
import { parseToAlgiersDate, formatAlgiersDate, getAlgiersDayBounds } from "./algiersDate";
import prisma from "./prisma";
import { Prisma } from "@prisma/client";
import { invalidateReferenceTag, REF_CACHE_TAGS } from "./cachedReferenceData";
import { v2 as cloudinary } from "cloudinary";
import type * as ExcelJSType from "exceljs";
import { cookies } from "next/headers";
import { getAuthSession, getActiveBranchId } from "./auth";
import { canUserAccessBranch } from "./settings";
import { upsertDailyLedger, resolveLedgerType, normalizeDateToStartOfDay } from "./ledger";
import { getDailyRevenueDashboardData } from "./revenue";
import { normalizeOutcomeFundingSource } from "./financeConstants";
import { syncOutcomeWithCaisseNoire, cleanupCaisseNoireLinks } from "./caisseNoireSync";
import { getTranslations } from "next-intl/server";
import {
  classifyStudentAttendanceHistory,
  computeStudentConsumedSessions,
  computeStudentConsecutiveAbsences,
  computeStudentCreditAndSessions,
  computeStudentSessionFee,
  buildVoucherBillingSnapshot,
  formatDiscountBadgeLabel,
  normalizePayerStatus,
  computeEnrollmentInscriptionStatus,
  resolvePayerCredit,
  isLessonApplicableToEnrollment,
  extractSameTeacherHeldFromTransfers,
  resolveCurrentTransferInStartMs,
  computeMaxAllowedSameTeacherHeld,
  rewriteSameTeacherHeldNote,
  parseCreditResetEventsFromAuditLogs,
  computeSuspensionDebtBreakdown,
  formatSuspensionDebtToastMessage,
  type SuspensionDebtBreakdown,
} from "./studentBilling";
import { getFixedInscriptionFeeAction, getFormationInscriptionFeeAction, getActiveTrimester } from "./configurationActions";
import { splitFullName, getLessonDateTime, getAlgiersDateInfo, getAlgiersWeekBounds, serializeForClient } from "./utils";
import {
  ACTIVE_CLASS_WHERE,
  isClassInactive,
  isLessonVisibleForClassStatus,
} from "./classStatus";
import {
  evaluateClassroomConflict,
  evaluateTeacherConflict,
  type LessonConflictCandidate,
  type ClassroomConflictResult,
  type TeacherConflictResult,
} from "./lessonConflicts";
import {
  resolveOrCreateLessonForDate,
  findSiblingRecurringLessonIds,
  findSeriesLessonsWithUsage,
  applyNormalLessonFutureUpdate,
  applyNormalLessonSinglePastEdit,
  retireOrDeleteNormalLesson,
} from "./lessonInstances";
import { buildRevisionLessonOptions, type RevisionLessonOption } from "./revisionSchedule";
import { buildVoucherBundleForPrint } from "./voucherUtils";
import {
  buildSingleOccurrenceTargetInWeek,
  getNextUpcomingOccurrence,
  isLessonRowFrozen,
  isRecurringOccurrenceActive,
} from "./lessonRecurrence";
import {
  cleanPhoneNumber,
  normalizeStudentName,
  tokenizeStudentName,
  evaluateDuplicateMatch,
  DuplicateStudentCandidate,
  DuplicateMatchType,
} from "./studentDeduplication";
import {
  recordPhotocopyJournalEntryAction,
  updatePhotocopyJournalEntryAction,
  deletePhotocopyJournalEntryAction,
} from "./photocopyActions";

export { normalizeStudentName };
export type { DuplicateStudentCandidate, DuplicateMatchType };

type CurrentState = { success: boolean; error: boolean; message?: string };

export const setBranchAction = async (branchId: number) => {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "فقط حساب المالك يمكنه التبديل بين الفروع." };
    }
    const cookieStore = await cookies();
    cookieStore.set("x-branch-id", branchId.toString(), {
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
      sameSite: "lax",
    });
    try {
      revalidatePath("/", "layout");
    } catch {
      // Ignore outside Next.js request context
    }
    return { success: true, error: false, message: "تم تغيير الفرع بنجاح." };
  } catch (err) {
    console.error("setBranchAction error:", err);
    return { success: false, error: true, message: "فشل في تغيير الفرع." };
  }
};

export const setUserLocaleAction = async (locale: string) => {
  try {
    if (locale !== "fr" && locale !== "ar") {
      return { success: false, error: true, message: "Langue non valide / لغة غير صالحة" };
    }
    const cookieStore = await cookies();
    cookieStore.set("NEXT_LOCALE", locale, {
      path: "/",
      maxAge: 365 * 24 * 60 * 60, // 1 year persistence
      sameSite: "lax",
    });

    try {
      const { auth: clerkAuth } = await import("./auth");
      const { userId } = await clerkAuth({ treatPendingAsSignedOut: false });
      if (userId) {
        // 1. Update database UserProfile if exists
        try {
          await prisma.userProfile.updateMany({
            where: { id: userId },
            data: { localePreference: locale },
          });
        } catch {
          // UserProfile record might not exist for this user id
        }

        // 2. Synchronize to Clerk user publicMetadata if configured
        const clerkSecret = process.env.CLERK_SECRET_KEY;
        if (clerkSecret) {
          try {
            const { createClerkClient } = await import("@clerk/nextjs/server");
            const client = createClerkClient({ secretKey: clerkSecret });
            const user = await client.users.getUser(userId);
            await client.users.updateUser(userId, {
              publicMetadata: {
                ...(user.publicMetadata || {}),
                localePreference: locale,
              },
            });
          } catch {
            // Ignore Clerk sync error
          }
        }
      }
    } catch {
      // Ignore auth error in unauthenticated context
    }

    return { success: true, error: false };
  } catch (err) {
    console.error("setUserLocaleAction error:", err);
    return { success: false, error: true };
  }
};

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

// =================================================================
// SUBJECT ACTIONS (OWNER-ONLY per Phase 3 access model)
// =================================================================

export const createSubject = async (
  currentState: CurrentState,
  data: SubjectSchema
) => {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "فقط المالك يمكنه إنشاء مادة جديدة." };
    }

    const trimmedName = (data.name || "").trim();
    if (!trimmedName) {
      return { success: false, error: true, message: "اسم المادة مطلوب!" };
    }

    const res = await prisma.$queryRaw<Array<{ id: number }>>`
      INSERT INTO "Language" (name) VALUES (${trimmedName})
      RETURNING id
    `;
    const newId = res[0]?.id;

    if (newId && data.teachers && data.teachers.length > 0) {
      await prisma.setting.upsert({
        where: { id: `subject_teachers_${newId}` },
        create: {
          id: `subject_teachers_${newId}`,
          value: JSON.stringify(data.teachers),
        },
        update: {
          value: JSON.stringify(data.teachers),
        },
      });
    }

    invalidateReferenceTag(REF_CACHE_TAGS.languages);
    safeRevalidatePath("/list/subjects");
    return { success: true, error: false, message: "تم انشاء المادة بنجاح." };
  } catch (err) {
    console.error(err);
    return { success: false, error: true, message: "فشل في انشاء المادة." };
  }
};

export const updateSubject = async (
  currentState: CurrentState,
  data: SubjectSchema
) => {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "فقط المالك يمكنه تعديل المادة." };
    }

    const subjectId = Number(data.id);
    if (!Number.isInteger(subjectId) || subjectId <= 0) {
      return { success: false, error: true, message: "لا يوجد معرف للمادة." };
    }
    const trimmedName = (data.name || "").trim();
    if (!trimmedName) {
      return { success: false, error: true, message: "اسم المادة مطلوب!" };
    }

    await prisma.$executeRaw`
      UPDATE "Language" SET name = ${trimmedName} WHERE id = ${subjectId}
    `;

    if (data.teachers) {
      await prisma.setting.upsert({
        where: { id: `subject_teachers_${subjectId}` },
        create: {
          id: `subject_teachers_${subjectId}`,
          value: JSON.stringify(data.teachers),
        },
        update: {
          value: JSON.stringify(data.teachers),
        },
      });
    }

    invalidateReferenceTag(REF_CACHE_TAGS.languages);
    safeRevalidatePath("/list/subjects");
    return { success: true, error: false, message: "تم تحديث المادة بنجاح." };
  } catch (err) {
    console.error(err);
    return { success: false, error: true, message: "فشل في تحديث المادة." };
  }
};

export const deleteSubject = async (
  currentState: CurrentState,
  data: FormData
) => {
  const id = data.get("id") as string;
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "فقط المالك يمكنه حذف المادة." };
    }

    const numId = parseInt(id, 10);
    if (!isNaN(numId)) {
      await prisma.$executeRaw`DELETE FROM "FormationLevel" WHERE "languageId" = ${numId}`;
      await prisma.$executeRaw`DELETE FROM "Language" WHERE id = ${numId}`;
      await prisma.setting.deleteMany({
        where: { id: `subject_teachers_${numId}` },
      });
    }

    invalidateReferenceTag(REF_CACHE_TAGS.languages);
    safeRevalidatePath("/list/subjects");
    return { success: true, error: false, message: "تم حذف المادة بنجاح." };
  } catch (err) {
    console.error(err);
    return { success: false, error: true, message: "فشل في حذف المادة." };
  }
};

// =================================================================
// CLASS ACTIONS (OWNER-ONLY per Phase 3 access model)
// =================================================================

export const createClass = async (
  currentState: CurrentState,
  data: ClassSchema
) => {
  try {
    const session = await getAuthSession();
    if (!session.isOwner && !session.isBranchAdmin && !session.isOwnerOrAdmin) {
      return { success: false, error: true, message: "Non autorisé / غير مصرح لك بإنشاء فوج جديد." };
    }

    const activeBranchId = await getActiveBranchId();
    const branchId = data.branchId && Number(data.branchId) > 0
      ? Number(data.branchId)
      : (data as any).branchId && Number((data as any).branchId) > 0
      ? Number((data as any).branchId)
      : activeBranchId;

    if (!canUserAccessBranch(session.rawRole, session.branchIds, branchId)) {
      return { success: false, error: true, message: "Non autorisé pour cette branche / غير مصرح لك بإنشاء فوج في هذا الفرع." };
    }

    const pricePerCycle = data.price || 0;
    const teacherId = (data as any).teacherId || data.supervisorId || null;
    const levelId = data.gradeId ? Number(data.gradeId) : null;

    const bookCount = teacherId && levelId
      ? await prisma.book.count({
          where: { teacherId, levelId },
        })
      : 0;
    const hasBooks = Boolean(data.hasBooks) || bookCount > 0;
    const bookFee = hasBooks && data.bookFee != null && data.bookFee > 0 ? data.bookFee : null;
    const defaultInscFee = await getFixedInscriptionFeeAction();

    await prisma.$executeRaw`
      INSERT INTO "Class" (name, "branchId", "pricePerCycle", "inscriptionFee", "hasBooks", "bookFee", "isFormation", "teacherId", "levelId")
      VALUES (${data.name}, ${branchId}, ${pricePerCycle}, ${defaultInscFee}, ${hasBooks}, ${bookFee}, false, ${teacherId}, ${levelId})
    `;

    safeRevalidatePath("/list/classes");
    return { success: true, error: false, message: "Groupe créé avec succès / تم إنشاء الفوج بنجاح." };
  } catch (err) {
    console.error(err);
    return { success: false, error: true, message: "Échec de création du groupe / فشل في إنشاء الفوج." };
  }
};

export const updateClass = async (
  currentState: CurrentState,
  data: ClassSchema
) => {
  try {
    const session = await getAuthSession();
    if (!session.isOwner && !session.isBranchAdmin && !session.isOwnerOrAdmin) {
      return { success: false, error: true, message: "Non autorisé / غير مصرح لك بتعديل الفوج." };
    }

    if (!data.id) return { success: false, error: true, message: "Identifiant manquant / لا يوجد معرف للفوج." };

    const existing = await prisma.$queryRaw<Array<{ branchId: number; teacherId: string | null; levelId: number | null; hasBooks: boolean; bookFee: any }>>`
      SELECT "branchId", "teacherId", "levelId", "hasBooks", "bookFee" FROM "Class" WHERE id = ${data.id} LIMIT 1
    `;
    if (existing.length === 0) {
      return { success: false, error: true, message: "Groupe introuvable / الفوج غير موجود." };
    }
    if (!canUserAccessBranch(session.rawRole, session.branchIds, existing[0].branchId)) {
      return { success: false, error: true, message: "Non autorisé pour cette branche / غير مصرح لك بتعديل فوج في هذا الفرع." };
    }

    const branchId = data.branchId && Number(data.branchId) > 0
      ? Number(data.branchId)
      : (data as any).branchId && Number((data as any).branchId) > 0
      ? Number((data as any).branchId)
      : existing[0].branchId || 1;
    if (!canUserAccessBranch(session.rawRole, session.branchIds, branchId)) {
      return { success: false, error: true, message: "Non autorisé pour cette branche / غير مصرح لك بنقل الفوج إلى هذا الفرع." };
    }

    const pricePerCycle = data.price || 0;
    const teacherId = (data as any).teacherId !== undefined
      ? (data as any).teacherId
      : data.supervisorId !== undefined
      ? data.supervisorId
      : existing[0].teacherId;
    const levelId = data.gradeId !== undefined
      ? (data.gradeId ? Number(data.gradeId) : null)
      : existing[0].levelId;

    const bookCount = teacherId && levelId
      ? await prisma.book.count({
          where: { teacherId, levelId },
        })
      : 0;
    const hasBooks = data.hasBooks !== undefined ? Boolean(data.hasBooks) : (Boolean(existing[0].hasBooks) || bookCount > 0);
    const bookFee = hasBooks
      ? (data.bookFee !== undefined ? (data.bookFee != null && data.bookFee > 0 ? data.bookFee : null) : (existing[0].bookFee != null ? Number(existing[0].bookFee) : null))
      : null;

    await prisma.$executeRaw`
      UPDATE "Class"
      SET name = ${data.name}, "branchId" = ${branchId}, "pricePerCycle" = ${pricePerCycle}, "teacherId" = ${teacherId}, "levelId" = ${levelId}, "hasBooks" = ${hasBooks}, "bookFee" = ${bookFee}
      WHERE id = ${data.id}
    `;

    safeRevalidatePath("/list/classes");
    safeRevalidatePath(`/list/classes/${data.id}`);
    return { success: true, error: false, message: "Groupe mis à jour avec succès / تم تحديث الفوج بنجاح." };
  } catch (err) {
    console.error(err);
    return { success: false, error: true, message: "Échec de mise à jour du groupe / فشل في تحديث الفوج." };
  }
};

export const deleteClass = async (
  currentState: CurrentState,
  data: FormData
) => {
  const id = data.get("id") as string;
  try {
    const session = await getAuthSession();
    if (!session.isOwner && !session.isBranchAdmin && !session.isOwnerOrAdmin) {
      return { success: false, error: true, message: "Non autorisé / غير مصرح لك بحذف الفوج." };
    }

    const classId = parseInt(id, 10);
    if (isNaN(classId)) {
      return { success: false, error: true, message: "Identifiant manquant / لا يوجد معرف للفوج." };
    }

    const existing = await prisma.$queryRaw<Array<{ branchId: number }>>`
      SELECT "branchId" FROM "Class" WHERE id = ${classId} LIMIT 1
    `;
    if (existing.length === 0) {
      return { success: false, error: true, message: "Groupe introuvable / الفوج غير موجود." };
    }
    if (!canUserAccessBranch(session.rawRole, session.branchIds, existing[0].branchId)) {
      return { success: false, error: true, message: "Non autorisé pour cette branche / غير مصرح لك بحذف فوج في هذا الفرع." };
    }

    await prisma.$executeRaw`DELETE FROM "Enrollment" WHERE "classId" = ${classId}`;
    await prisma.$executeRaw`DELETE FROM "Lesson" WHERE "classId" = ${classId}`;
    await prisma.$executeRaw`DELETE FROM "Class" WHERE id = ${classId}`;

    safeRevalidatePath("/list/classes");
    return { success: true, error: false, message: "Groupe supprimé avec succès / تم حذف الفوج بنجاح." };
  } catch (err) {
    console.error(err);
    return { success: false, error: true, message: "Échec de suppression du groupe / فشل في حذف الفوج." };
  }
};

export const toggleClassStatusAction = async ({
  classId,
  isPaused,
}: {
  classId: number;
  isPaused: boolean;
}): Promise<{
  success: boolean;
  error: boolean;
  message: string;
  isPaused?: boolean;
  pausedAt?: string | null;
}> => {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return {
        success: false,
        error: true,
        message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط.",
      };
    }

    const numericId = Number(classId);
    if (!numericId || isNaN(numericId)) {
      return {
        success: false,
        error: true,
        message: "Identifiant de groupe invalide / معرف الفوج غير صالح.",
      };
    }

    const existing = await prisma.class.findUnique({
      where: { id: numericId },
      select: {
        id: true,
        name: true,
        branchId: true,
        isFormation: true,
        isCompleted: true,
        completedAt: true,
        isPaused: true,
        pausedAt: true,
      },
    });

    if (!existing) {
      return {
        success: false,
        error: true,
        message: "Groupe introuvable / الفوج غير موجود.",
      };
    }

    const nextIsPaused = Boolean(isPaused);
    const now = new Date();
    const updateData: {
      isPaused: boolean;
      pausedAt: Date | null;
      isCompleted?: boolean;
      completedAt?: Date | null;
    } = {
      isPaused: nextIsPaused,
      pausedAt: nextIsPaused ? now : null,
    };

    // When reopening a regular group (or if a regular group had isCompleted set), ensure it is fully active
    if (!nextIsPaused && !existing.isFormation && existing.isCompleted) {
      updateData.isCompleted = false;
      updateData.completedAt = null;
    }

    const updated = await prisma.class.update({
      where: { id: numericId },
      data: updateData,
      select: {
        id: true,
        isPaused: true,
        pausedAt: true,
      },
    });

    try {
      await prisma.auditLog.create({
        data: {
          entityType: "CLASS",
          entityId: String(numericId),
          action: nextIsPaused ? "CLOSE_OR_PAUSE_GROUP" : "REOPEN_GROUP",
          branchId: existing.branchId,
          userId: session.userId || session.rawRole || "owner",
          userName: session.userId || session.rawRole || "Owner",
          oldValue: existing.isPaused || existing.isCompleted ? "PAUSED_OR_CLOSED" : "ACTIVE",
          newValue: nextIsPaused ? "PAUSED_OR_CLOSED" : "ACTIVE",
          details: nextIsPaused
            ? `Groupe "${existing.name}" fermé / mis en pause (emploi du temps libéré, données préservées)`
            : `Groupe "${existing.name}" réouvert / repris`,
        },
      });
    } catch (auditErr) {
      console.warn("Audit log creation skipped in toggleClassStatusAction:", auditErr);
    }

    safeRevalidatePath("/list/classes");
    safeRevalidatePath(`/list/classes/${numericId}`);
    safeRevalidatePath("/list/lessons");
    safeRevalidatePath("/list/attendance");
    safeRevalidatePath(`/list/attendance/class/${numericId}`);
    safeRevalidatePath("/list/payments");
    safeRevalidatePath(`/list/payments/class/${numericId}`);
    safeRevalidatePath("/list/formations");
    safeRevalidatePath(`/list/formations/${numericId}`);
    safeRevalidatePath("/admin");
    safeRevalidatePath("/teacher");
    safeRevalidatePath("/student");
    safeRevalidatePath("/parent");

    return {
      success: true,
      error: false,
      message: nextIsPaused
        ? `Le groupe "${existing.name}" a été fermé / mis en pause. Son créneau est désormais libre dans l'emploi du temps. / تم إغلاق / إيقاف الفوج "${existing.name}" مؤقتاً وتحرير توقيته في الجدول.`
        : `Le groupe "${existing.name}" a été réouvert avec succès. / تمت إعادة فتح الفوج "${existing.name}" بنجاح.`,
      isPaused: updated.isPaused,
      pausedAt: updated.pausedAt ? updated.pausedAt.toISOString() : null,
    };
  } catch (err: any) {
    console.error("toggleClassStatusAction error:", err);
    return {
      success: false,
      error: true,
      message: err?.message || "Échec de la mise à jour du statut du groupe / فشل في تحديث حالة الفوج.",
    };
  }
};

// =================================================================
// TEACHER ACTIONS
// =================================================================

export const createTeacher = async (
  currentState: CurrentState,
  data: TeacherSchema
) => {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / إنشاء أستاذ جديد متاح للمالك فقط." };
    }

    const id = crypto.randomUUID();
    const fullName = [data.surname, data.name].filter(Boolean).join(" ").trim();
    const phone = data.phone ? data.phone.trim() : null;
    const gender = data.gender || data.sex || null;

    await prisma.teacher.create({
      data: {
        id,
        name: fullName,
        phone,
        gender,
        photocopyRatePerPage: new Prisma.Decimal(3.5),
        TeacherBranch: {
          create: { branchId: 1 }
        }
      }
    });

    if (data.subjects && data.subjects.length > 0) {
      for (const subId of data.subjects) {
        const key = `subject_teachers_${subId}`;
        const existing = await prisma.setting.findUnique({ where: { id: key } });
        let list: string[] = [];
        if (existing) {
          try {
            const parsed = JSON.parse(existing.value);
            if (Array.isArray(parsed)) list = parsed;
          } catch {}
        }
        if (!list.includes(id)) {
          list.push(id);
          await prisma.setting.upsert({
            where: { id: key },
            create: { id: key, value: JSON.stringify(list) },
            update: { value: JSON.stringify(list) },
          });
        }
      }
    }

    safeRevalidatePath("/list/teachers");
    safeRevalidatePath("/list/subjects");
    return { success: true, error: false, message: "Enseignant créé avec succès / تم إنشاء الأستاذ بنجاح." };
  } catch (err: any) {
    console.error("Error in createTeacher:", err);
    return { success: false, error: true, message: err?.message || "Échec de création de l'enseignant / فشل في إنشاء الأستاذ." };
  }
};

export const updateTeacher = async (
  currentState: CurrentState,
  data: TeacherSchema
) => {
  if (!data.id) {
    return { success: false, error: true, message: "Identifiant manquant / لا يوجد معرف للأستاذ." };
  }
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / تعديل الأستاذ متاح للمالك فقط." };
    }

    const fullName = [data.surname, data.name].filter(Boolean).join(" ").trim();
    const updateData: any = { name: fullName };
    if (data.phone !== undefined) {
      updateData.phone = data.phone ? data.phone.trim() : null;
    }
    if (data.gender !== undefined || data.sex !== undefined) {
      updateData.gender = data.gender || data.sex || null;
    }

    await prisma.teacher.update({
      where: { id: data.id },
      data: updateData,
    });
    // Keep the legacy Dawarat display name in sync with the teacher's name
    await prisma.workshop.updateMany({
      where: { teacherId: data.id },
      data: { guestTeacher: fullName },
    });

    if (data.subjects !== undefined) {
      const allSettings = await prisma.setting.findMany({
        where: { id: { startsWith: "subject_teachers_" } },
      });
      const processedSubIds = new Set<number>();
      for (const s of allSettings) {
        const subId = parseInt(s.id.replace("subject_teachers_", ""), 10);
        if (!isNaN(subId)) {
          processedSubIds.add(subId);
          try {
            let list: string[] = JSON.parse(s.value);
            if (!Array.isArray(list)) list = [];
            const shouldHave = data.subjects.includes(subId);
            const has = list.includes(data.id);
            if (shouldHave && !has) {
              list.push(data.id);
              await prisma.setting.update({ where: { id: s.id }, data: { value: JSON.stringify(list) } });
            } else if (!shouldHave && has) {
              list = list.filter((tid) => tid !== data.id);
              await prisma.setting.update({ where: { id: s.id }, data: { value: JSON.stringify(list) } });
            }
          } catch {}
        }
      }

      for (const subId of data.subjects) {
        if (!processedSubIds.has(subId)) {
          const key = `subject_teachers_${subId}`;
          await prisma.setting.upsert({
            where: { id: key },
            create: { id: key, value: JSON.stringify([data.id]) },
            update: { value: JSON.stringify([data.id]) },
          });
        }
      }
    }

    safeRevalidatePath("/list/teachers");
    safeRevalidatePath(`/list/teachers/${data.id}`);
    safeRevalidatePath("/list/subjects");
    return { success: true, error: false, message: "Enseignant mis à jour avec succès / تم تحديث بيانات الأستاذ بنجاح." };
  } catch (err: any) {
    console.error("Error in updateTeacher:", err);
    return { success: false, error: true, message: err?.message || "Échec de mise à jour de l'enseignant / فشل في تحديث بيانات الأستاذ." };
  }
};

export const deleteTeacher = async (
  currentState: CurrentState,
  data: FormData
) => {
  const id = data.get("id") as string;
  if (!id) {
    return { success: false, error: true, message: "Identifiant manquant / لا يوجد معرف للأستاذ." };
  }

  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / حذف الأستاذ متاح للمالك فقط." };
    }

    await prisma.class.updateMany({
      where: { teacherId: id },
      data: { teacherId: null },
    });
    await prisma.workshop.updateMany({
      where: { teacherId: id },
      data: { teacherId: null },
    });
    await prisma.$executeRaw`DELETE FROM "TeacherBranch" WHERE "teacherId" = ${id}`;
    await prisma.$executeRaw`DELETE FROM "TeacherPayRate" WHERE "teacherId" = ${id}`;
    await prisma.$executeRaw`DELETE FROM "PhotocopyCharge" WHERE "teacherId" = ${id}`;
    await prisma.$executeRaw`DELETE FROM "BookReceipt" WHERE "bookId" IN (SELECT id FROM "Book" WHERE "teacherId" = ${id})`;
    await prisma.bookDrop.deleteMany({
      where: { book: { teacherId: id } },
    });
    await prisma.book.deleteMany({
      where: { teacherId: id },
    });
    await prisma.$executeRaw`DELETE FROM "Attendance" WHERE "lessonId" IN (SELECT id FROM "Lesson" WHERE "teacherId" = ${id})`;
    await prisma.$executeRaw`DELETE FROM "Lesson" WHERE "teacherId" = ${id}`;
    await prisma.$executeRaw`DELETE FROM "Teacher" WHERE id = ${id}`;

    safeRevalidatePath("/list/teachers");
    return { success: true, error: false, message: "Enseignant supprimé avec succès / تم حذف الأستاذ بنجاح." };
  } catch (err: any) {
    console.error(err);
    return { success: false, error: true, message: err?.message || "Échec de suppression de l'enseignant / فشل في حذف الأستاذ." };
  }
};

// =================================================================
// STUDENT ACTIONS
// =================================================================

/**
 * Docs/architecture.md §2.10: Permanent, school-wide student ID number with slot reuse.
 *
 * - Every student gets a sequential ID number (1, 2, 3...), unique across ALL 3 branches combined.
 * - Deleted or merged student numbers are NEVER recycled (tombstoned in BiometricHardwareTombstone)
 *   to prevent hardware terminal fingerprint mismatches across branches.
 * - Deleting a student does NOT renumber anyone else's ID.
 */
export async function getNextGlobalStudentNumber(tx?: any): Promise<number> {
  const client = tx || prisma;
  const result = await client.$queryRaw<Array<{ nextNumber: number | string | bigint }>>`
    SELECT GREATEST(
      COALESCE((SELECT MAX("globalNumber") FROM "Student"), 0),
      COALESCE((SELECT MAX("globalNumber") FROM "BiometricHardwareTombstone"), 0)
    ) + 1 AS "nextNumber";
  `;

  if (result.length > 0 && result[0].nextNumber !== undefined && result[0].nextNumber !== null) {
    return Number(result[0].nextNumber);
  }

  return 1;
}

export const createStudent = async (
  currentState: CurrentState,
  data: StudentSchema
) => {
  try {
    const session = await getAuthSession();
    const activeBranchId = await getActiveBranchId();
    const branchId = (data as any).registeredBranchId || activeBranchId;

    if (!canUserAccessBranch(session.rawRole, session.branchIds, branchId)) {
      return { success: false, error: true, message: "Non autorisé à inscrire un élève dans cette succursale / غير مصرح لك بتسجيل تلميذ في هذا الفرع." };
    }

    const parsedBirthday = data.birthday ? new Date(data.birthday) : null;
    const validBirthday =
      parsedBirthday &&
      !isNaN(parsedBirthday.getTime()) &&
      parsedBirthday.getFullYear() >= 1920 &&
      parsedBirthday.getFullYear() <= 2100
        ? parsedBirthday
        : null;

    if (!data.bypassDuplicateCheck) {
      const dupCheck = await checkStudentDuplicateAction({
        name: data.name,
        surname: data.surname,
        phone: data.phone,
        parentPhoneNumbers: data.parentPhoneNumbers,
        birthday: validBirthday ? validBirthday.toISOString().split("T")[0] : null,
      });
      if (dupCheck.hasDuplicate && dupCheck.isExact) {
        return {
          success: false,
          error: true,
          duplicateDetected: true,
          duplicates: dupCheck.duplicates,
          message:
            "Un élève portant exactement ce nom existe déjà / يوجد تلميذ مسجل بنفس الاسم مسبقاً. يرجى تأكيد الإنشاء.",
        };
      }
    }

    const id = crypto.randomUUID();
    const fullName = [data.surname, data.name].filter(Boolean).join(" ").trim();
    const phone = data.phone?.trim() || null;
    const birthday = validBirthday;
    const address = data.address?.trim() || null;
    const sex = data.sex || "MALE";
    const familyId = (data as any).familyId ? Number((data as any).familyId) : null;

    let globalNumber = 0;
    const requestedNumber = Number((data as any).reservedGlobalNumber || 0);
    if (requestedNumber > 0) {
      const collisionCheck = await prisma.$queryRaw<Array<{ taken: boolean }>>`
        SELECT (
          EXISTS (SELECT 1 FROM "Student" WHERE "globalNumber" = ${requestedNumber})
          OR EXISTS (SELECT 1 FROM "BiometricHardwareTombstone" WHERE "globalNumber" = ${requestedNumber})
        ) AS "taken"
      `;
      if (!collisionCheck[0]?.taken) {
        globalNumber = requestedNumber;
      }
    }
    if (!globalNumber) {
      globalNumber = await getNextGlobalStudentNumber(prisma);
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await prisma.$executeRaw`
          INSERT INTO "Student" (id, "globalNumber", name, phone, "registeredBranchId", birthday, address, sex, "familyId", "createdAt")
          VALUES (${id}, ${globalNumber}, ${fullName}, ${phone}, ${branchId}, ${birthday}, ${address}, ${sex}, ${familyId}, NOW())
        `;
        break;
      } catch (insertErr: any) {
        if (attempt === 2) throw insertErr;
        globalNumber = await getNextGlobalStudentNumber(prisma);
      }
    }

    // Handle optional repeatable parent phone numbers (§7.2)
    if (data.parentPhoneNumbers && Array.isArray(data.parentPhoneNumbers)) {
      const validNumbers = data.parentPhoneNumbers
        .map((p) => (typeof p === "string" ? p.trim() : ""))
        .filter((p) => p.length > 0);

      for (const phoneNum of validNumbers) {
        await prisma.$executeRaw`
          INSERT INTO "ParentPhoneNumber" ("studentId", phone)
          VALUES (${id}, ${phoneNum})
        `;
      }
    }

    // Connect student to enrollments if classes selected
    if (data.classes && data.classes.length > 0) {
      const requestedClassIds = data.classes.map((cid) => Number(cid)).filter((cid) => !isNaN(cid) && cid > 0);
      if (requestedClassIds.length > 0) {
        const requestedClasses = await prisma.class.findMany({
          where: { id: { in: requestedClassIds } },
          select: { id: true, name: true, isCompleted: true, isPaused: true },
        });
        const inactivePick = requestedClasses.find((c) => isClassInactive(c));
        if (inactivePick) {
          return {
            success: false,
            error: true,
            message: `Impossible d'inscrire un nouvel élève dans le groupe fermé / en pause "${inactivePick.name}" / لا يمكن تسجيل تلميذ جديد في الفوج المغلق / المتوقف "${inactivePick.name}".`,
          };
        }
      }

      const years = await prisma.$queryRaw<Array<{ id: number }>>`
        SELECT id FROM "AcademicYear" ORDER BY "startDate" DESC LIMIT 1
      `;
      const yearId = years.length > 0 ? years[0].id : 1;

      for (const classId of data.classes) {
        await prisma.$executeRaw`
          INSERT INTO "Enrollment" ("studentId", "classId", "academicYearId", "inscriptionFeeCharged", status, "enrolledAt")
          VALUES (${id}, ${Number(classId)}, ${yearId}, true, 'ACTIVE', NOW())
        `;
      }
    }

    let familyData: any = null;
    if (familyId) {
      familyData = await prisma.family.findUnique({
        where: { id: familyId },
        select: { id: true, name: true, payerStudentId: true, discountPercentage: true },
      });
    }

    try {
      safeRevalidatePath("/list/students");
      safeRevalidatePath("/list/attendance");
      safeRevalidatePath("/list/parents");
      safeRevalidatePath("/list/formations");
      if (data.classes && data.classes.length > 0) {
        for (const classId of data.classes) {
          safeRevalidatePath(`/list/attendance/class/${classId}`);
          safeRevalidatePath(`/list/formations/${classId}`);
        }
      }
    } catch {
      // Intentionally tolerated outside Next.js request context
    }
    return {
      success: true,
      error: false,
      message: "Élève créé avec succès / تم انشاء التلميذ بنجاح.",
      student: {
        id,
        globalNumber,
        name: fullName,
        phone,
        registeredBranchId: branchId,
        familyId,
        family: familyData,
      },
    };
  } catch (err: any) {
    console.error(err);
    return { success: false, error: true, message: "Échec de la création de l'élève / فشل في انشاء التلميذ." };
  }
};

export const updateStudent = async (
  currentState: CurrentState,
  data: StudentSchema
) => {
  if (!data.id) {
    return { success: false, error: true, message: "Identifiant d'élève manquant / لا يوجد معرف للتلميذ." };
  }
  try {
    const session = await getAuthSession();
    if (!session.isOwner && !session.isBranchAdmin && !session.isOwnerOrAdmin && !session.can("update", "students")) {
      return { success: false, error: true, message: "Non autorisé à modifier cet élève / غير مصرح لك بتعديل بيانات هذا التلميذ." };
    }

    const existing = await prisma.$queryRaw<Array<{ registeredBranchId: number }>>`
      SELECT "registeredBranchId" FROM "Student" WHERE id = ${data.id} LIMIT 1
    `;
    if (existing.length === 0) {
      return { success: false, error: true, message: "Élève introuvable / التلميذ غير موجود." };
    }

    const fullName = [data.surname, data.name].filter(Boolean).join(" ").trim();
    const phone = data.phone?.trim() || null;
    const branchId = (data as any).registeredBranchId || existing[0].registeredBranchId;
    const parsedBirthday = data.birthday ? new Date(data.birthday) : null;
    const birthday =
      parsedBirthday &&
      !isNaN(parsedBirthday.getTime()) &&
      parsedBirthday.getFullYear() >= 1920 &&
      parsedBirthday.getFullYear() <= 2100
        ? parsedBirthday
        : null;
    const address = data.address?.trim() || null;
    const sex = data.sex || "MALE";

    await prisma.$executeRaw`
      UPDATE "Student"
      SET name = ${fullName}, phone = ${phone}, "registeredBranchId" = ${branchId}, birthday = ${birthday}, address = ${address}, sex = ${sex}
      WHERE id = ${data.id}
    `;

    // Handle updating parent phone numbers (§7.2)
    if (data.parentPhoneNumbers !== undefined) {
      await prisma.$executeRaw`
        DELETE FROM "ParentPhoneNumber" WHERE "studentId" = ${data.id}
      `;

      if (Array.isArray(data.parentPhoneNumbers)) {
        const validNumbers = data.parentPhoneNumbers
          .map((p) => (typeof p === "string" ? p.trim() : ""))
          .filter((p) => p.length > 0);

        for (const phoneNum of validNumbers) {
          await prisma.$executeRaw`
            INSERT INTO "ParentPhoneNumber" ("studentId", phone)
            VALUES (${data.id}, ${phoneNum})
          `;
        }
      }
    }

    // Handle enrollments synchronization for selected classes
    if (data.classes !== undefined) {
      const selectedClassIds = (data.classes || [])
        .map((cid) => Number(cid))
        .filter((cid) => !isNaN(cid));

      const years = await prisma.$queryRaw<Array<{ id: number }>>`
        SELECT id FROM "AcademicYear" ORDER BY "startDate" DESC LIMIT 1
      `;
      const yearId = years.length > 0 ? years[0].id : 1;

      const currentEnrollments = await prisma.enrollment.findMany({
        where: { studentId: data.id },
        include: {
          class: { select: { id: true, name: true, isCompleted: true, isPaused: true } },
          transfersFrom: true,
          transfersTo: true,
        },
      });

      // Validate that no NEW enrollment targets a closed/paused class
      for (const classId of selectedClassIds) {
        const existingEnr = currentEnrollments.find((e) => e.classId === classId);
        const isAlreadyActiveOrSuspended =
          existingEnr && (existingEnr.status === "ACTIVE" || existingEnr.status === "SUSPENDED");
        if (!isAlreadyActiveOrSuspended) {
          const targetCls = await prisma.class.findUnique({
            where: { id: classId },
            select: { id: true, name: true, isCompleted: true, isPaused: true },
          });
          if (isClassInactive(targetCls)) {
            return {
              success: false,
              error: true,
              message: `Impossible d'inscrire l'élève dans le groupe fermé / en pause "${targetCls?.name || classId}" / لا يمكن تسجيل التلميذ في الفوج المغلق / المتوقف "${targetCls?.name || classId}".`,
            };
          }
        }
      }

      // 1. Un-enroll or delete classes not selected (preserve enrollments in closed/paused groups)
      for (const enr of currentEnrollments) {
        if (!selectedClassIds.includes(enr.classId)) {
          if (isClassInactive(enr.class)) {
            // Never strip historical enrollments in closed/paused groups during profile edits
            continue;
          }
          if (enr.transfersFrom.length > 0 || enr.transfersTo.length > 0) {
            if (enr.status !== "UNENROLLED" && enr.status !== "TRANSFERRED") {
              await prisma.enrollment.update({
                where: { id: enr.id },
                data: { status: "UNENROLLED" },
              });
            }
          } else {
            await prisma.enrollment.delete({
              where: { id: enr.id },
            });
          }
          try {
            safeRevalidatePath(`/list/attendance/class/${enr.classId}`);
            safeRevalidatePath(`/list/payments/class/${enr.classId}`);
          } catch {}
        }
      }

      // 2. Reactivate or insert selected classes
      const { paidClassIds: paidInscClassIds } = await getStudentPaidInscriptionGroups(prisma, data.id);
      const shouldChargeNewInsc = paidInscClassIds.size < 3;

      for (const classId of selectedClassIds) {
        const clsInfo = await prisma.class.findUnique({
          where: { id: classId },
          select: { isFormation: true, inscriptionFee: true },
        });
        const isFormation = Boolean(clsInfo?.isFormation);
        const shouldCharge = isFormation ? true : (shouldChargeNewInsc || paidInscClassIds.has(classId));
        const defaultFee = isFormation
          ? await getFormationInscriptionFeeAction()
          : await getFixedInscriptionFeeAction();
        const effectiveFee =
          Number(clsInfo?.inscriptionFee || 0) > 0
            ? clsInfo?.inscriptionFee
            : new Prisma.Decimal(defaultFee);

        const existingEnr = currentEnrollments.find((e) => e.classId === classId);
        if (!existingEnr) {
          await prisma.enrollment.create({
            data: {
              studentId: data.id,
              classId,
              academicYearId: yearId,
              inscriptionFeeCharged: shouldCharge,
              inscriptionFeeAmount: shouldCharge ? effectiveFee : null,
              status: "ACTIVE",
            },
          });
        } else if (existingEnr.status !== "ACTIVE" && existingEnr.status !== "SUSPENDED") {
          // If the enrollment was UNENROLLED, TRANSFERRED, or REFUNDED, reactivate it cleanly.
          // If it was SUSPENDED, preserve SUSPENDED status (editing student details must not silently unsuspend).
          await prisma.enrollment.update({
            where: { id: existingEnr.id },
            data: {
              status: "ACTIVE",
              ...(existingEnr.status === "REFUNDED"
                ? {
                    inscriptionFeeCharged: shouldCharge,
                    inscriptionFeeAmount: shouldCharge ? effectiveFee : null,
                  }
                : !isFormation && paidInscClassIds.size >= 3 && !paidInscClassIds.has(classId)
                ? { inscriptionFeeCharged: false, inscriptionFeeAmount: null }
                : {}),
            },
          });
        }
        try {
          safeRevalidatePath(`/list/attendance/class/${classId}`);
          safeRevalidatePath(`/list/payments/class/${classId}`);
        } catch {}
      }
    }

    // Handle family assignment
    const rawFamilyId = (data as any).familyId;
    if (rawFamilyId !== undefined) {
      const newFamilyId =
        rawFamilyId && rawFamilyId !== "" && !isNaN(Number(rawFamilyId))
          ? Number(rawFamilyId)
          : null;

      const currentStudent = await prisma.student.findUnique({
        where: { id: data.id },
        select: { familyId: true, payerOfFamily: { select: { id: true } } },
      });

      if (currentStudent?.payerOfFamily && currentStudent.familyId !== newFamilyId) {
        // Reassign to remaining sibling in the old family if any (Decision #4)
        const remainingInOldFam = await prisma.student.findFirst({
          where: { familyId: currentStudent.familyId, id: { not: data.id } },
          orderBy: { createdAt: "asc" },
          select: { id: true },
        });
        await prisma.family.update({
          where: { id: currentStudent.payerOfFamily.id },
          data: { payerStudentId: remainingInOldFam?.id || null },
        });
      }

      await prisma.$executeRaw`
        UPDATE "Student"
        SET "familyId" = ${newFamilyId}
        WHERE id = ${data.id}
      `;
    }

    try {
      safeRevalidatePath("/list/students");
      safeRevalidatePath(`/list/students/${data.id}`);
      safeRevalidatePath("/list/parents");
    } catch {
      // Intentionally tolerated outside Next.js request context
    }
    return { success: true, error: false, message: "Élève mis à jour avec succès / تم تحديث التلميذ بنجاح." };
  } catch (err) {
    console.error(err);
    return { success: false, error: true, message: "Échec de la mise à jour de l'élève / فشل في تحديث التلميذ." };
  }
};

const getPublicIdFromUrl = (url: string): string | null => {
  try {
    const parts = url.split('/');
    const uploadIndex = parts.indexOf('upload');
    if (uploadIndex === -1 || uploadIndex + 2 >= parts.length) {
      return null;
    }
    const publicIdWithExtension = parts.slice(uploadIndex + 2).join('/');
    return publicIdWithExtension.substring(0, publicIdWithExtension.lastIndexOf('.'));
  } catch (e) {
    console.error("Could not parse public_id from URL:", e);
    return null;
  }
};

export const deleteStudent = async (
  currentState: CurrentState,
  data: FormData
) => {
  const id = data.get("id") as string;
  if (!id) {
    return { success: false, error: true, message: "لا يوجد معرف للتلميذ." };
  }

  try {
    const session = await getAuthSession();
    if (!session.isOwner || !session.can("delete", "students")) {
      return { success: false, error: true, message: "Action réservée au propriétaire / حذف التلميذ متاح للمالك فقط." };
    }
    const existing = await prisma.$queryRaw<
      Array<{ registeredBranchId: number; globalNumber: number }>
    >`
      SELECT "registeredBranchId", "globalNumber" FROM "Student" WHERE id = ${id} LIMIT 1
    `;
    if (existing.length === 0) {
      return { success: false, error: true, message: "Élève introuvable / التلميذ غير موجود." };
    }
    const deletedGlobalNumber = Number(existing[0].globalNumber || 0);

    // Clean up all referencing foreign keys safely (including Biometric tables & K50 Pro hardware)
    await prisma.$executeRaw`DELETE FROM "StudentFingerprint" WHERE "studentId" = ${id} OR "globalNumber" = ${deletedGlobalNumber}`;
    await prisma.$executeRaw`DELETE FROM "BiometricScanLog" WHERE "studentId" = ${id} OR "globalNumber" = ${deletedGlobalNumber}`;
    await prisma.$executeRaw`DELETE FROM "ParentPhoneNumber" WHERE "studentId" = ${id}`;

    // Reassign primary payer role to remaining sibling in the family if any (Decision #4)
    const payerFamily = await prisma.family.findUnique({
      where: { payerStudentId: id },
      include: {
        students: {
          where: { id: { not: id } },
          orderBy: { createdAt: "asc" },
          select: { id: true },
        },
      },
    });
    if (payerFamily) {
      const nextPayer = payerFamily.students[0]?.id || null;
      await prisma.family.update({
        where: { id: payerFamily.id },
        data: { payerStudentId: nextPayer },
      });
    } else {
      await prisma.$executeRaw`UPDATE "Family" SET "payerStudentId" = NULL WHERE "payerStudentId" = ${id}`;
    }

    await prisma.$executeRaw`DELETE FROM "BookReceipt" WHERE "studentId" = ${id}`;
    await prisma.$executeRaw`DELETE FROM "BookCopyDistribution" WHERE "studentId" = ${id}`;
    await prisma.$executeRaw`DELETE FROM "LevelTest" WHERE "studentId" = ${id}`;
    await prisma.$executeRaw`DELETE FROM "WorkshopAttendance" WHERE "studentId" = ${id}`;
    await prisma.$executeRaw`DELETE FROM "WorkshopParticipant" WHERE "studentId" = ${id}`;
    await prisma.$executeRaw`DELETE FROM "EnrollmentPayerHistory" WHERE "enrollmentId" IN (SELECT id FROM "Enrollment" WHERE "studentId" = ${id})`;
    await prisma.$executeRaw`DELETE FROM "EnrollmentTransfer" WHERE "fromEnrollmentId" IN (SELECT id FROM "Enrollment" WHERE "studentId" = ${id}) OR "toEnrollmentId" IN (SELECT id FROM "Enrollment" WHERE "studentId" = ${id})`;
    await prisma.$executeRaw`DELETE FROM "Enrollment" WHERE "studentId" = ${id}`;
    await prisma.$executeRaw`DELETE FROM "Attendance" WHERE "studentId" = ${id}`;
    await prisma.$executeRaw`DELETE FROM "Refund" WHERE "voucherId" IN (SELECT id FROM "Voucher" WHERE "studentId" = ${id})`;
    await prisma.$executeRaw`DELETE FROM "VoucherEdit" WHERE "voucherId" IN (SELECT id FROM "Voucher" WHERE "studentId" = ${id})`;
    await prisma.$executeRaw`DELETE FROM "Voucher" WHERE "studentId" = ${id}`;
    await prisma.$executeRaw`DELETE FROM "Student" WHERE id = ${id}`;

    // Also delete the student's user & fingerprint template from the physical ZKTeco K50 Pro hardware
    if (deletedGlobalNumber > 0) {
      try {
        await prisma.biometricHardwareTombstone.upsert({
          where: { globalNumber: deletedGlobalNumber },
          update: { reason: "STUDENT_DELETED" },
          create: { globalNumber: deletedGlobalNumber, reason: "STUDENT_DELETED" },
        });
      } catch (tombstoneErr) {
        console.error("Failed to record biometric hardware tombstone for student deletion:", tombstoneErr);
      }

      try {
        const { deleteK50HardwareUser } = await import("./zkK50Manager");
        await deleteK50HardwareUser(deletedGlobalNumber);
      } catch {
        // Non-blocking if K50 Pro is offline at the moment of deletion
      }
    }

    // IMPORTANT: Deleting a student does NOT renumber anyone else's ID (§2.10).
    // The number is tombstoned to prevent recycled biometric recognition errors on physical terminals.

    safeRevalidatePath("/list/students");
    return { success: true, error: false, message: "Élève supprimé avec succès / تم حذف التلميذ بنجاح." };
  } catch (err) {
    console.error(err);
    return { success: false, error: true, message: "Échec de suppression de l'élève / فشل في حذف التلميذ." };
  }
};

// =================================================================
// PARENT ACTIONS
// =================================================================

export const createParent = async (
  currentState: CurrentState,
  data: ParentSchema
) => {
  try {
    const studentIds = (data.students || []).filter(Boolean);
    const payerStudentId =
      data.payerStudentId && studentIds.includes(data.payerStudentId)
        ? data.payerStudentId
        : studentIds.length > 0
        ? studentIds[0]
        : null;

    const discountPct =
      data.discountPercentage != null && !isNaN(Number(data.discountPercentage))
        ? Math.min(100, Math.max(0, Number(data.discountPercentage)))
        : 50;

    let familyName: string | null = (data.name || "").trim() || null;
    if (!familyName && studentIds.length > 0) {
      const student = await prisma.student.findUnique({
        where: { id: payerStudentId || studentIds[0] },
        select: { name: true },
      });
      if (student) {
        const { surname } = splitFullName(student.name);
        familyName = surname || student.name;
      }
    }
    if (!familyName) {
      familyName = [data.surname, data.name].filter(Boolean).join(" ").trim() || null;
    }

    if (payerStudentId) {
      const existingPayer = await prisma.family.findUnique({
        where: { payerStudentId },
        select: { id: true, name: true },
      });
      if (existingPayer) {
        return {
          success: false,
          error: true,
          message: `Cet élève est déjà le payeur principal de la famille "${existingPayer.name || `#${existingPayer.id}`}". / هذا التلميذ هو بالفعل الدافع الرئيسي لعائلة أخرى.`,
        };
      }
    }

    await prisma.$transaction(async (tx) => {
      const newFam = await tx.family.create({
        data: {
          name: familyName,
          payerStudentId,
          discountPercentage: discountPct,
        },
      });

      if (studentIds.length > 0) {
        await tx.student.updateMany({
          where: { id: { in: studentIds } },
          data: { familyId: newFam.id },
        });
      }
    });

    safeRevalidatePath("/list/parents");
    safeRevalidatePath("/list/students");
    safeRevalidatePath("/list/payments");
    safeRevalidatePath("/list/attendance");
    return { success: true, error: false, message: "Famille créée avec succès / تم انشاء العائلة بنجاح." };
  } catch (err: any) {
    console.error("createParent error:", err);
    return { success: false, error: true, message: "Échec de la création de la famille / فشل في انشاء العائلة." };
  }
};

export const updateParent = async (
  currentState: CurrentState,
  data: ParentSchema
) => {
  try {
    const familyId = data.id ? parseInt(String(data.id), 10) : NaN;
    if (isNaN(familyId)) {
      return { success: false, error: true, message: "Identifiant de la famille manquant / معرف العائلة مفقود." };
    }

    const studentIds = (data.students || []).filter(Boolean);
    const payerStudentId =
      data.payerStudentId && studentIds.includes(data.payerStudentId)
        ? data.payerStudentId
        : studentIds.length > 0
        ? studentIds[0]
        : null;

    const discountPct =
      data.discountPercentage != null && !isNaN(Number(data.discountPercentage))
        ? Math.min(100, Math.max(0, Number(data.discountPercentage)))
        : 50;

    let familyName: string | null = (data.name || "").trim() || null;
    if (!familyName && studentIds.length > 0) {
      const student = await prisma.student.findUnique({
        where: { id: payerStudentId || studentIds[0] },
        select: { name: true },
      });
      if (student) {
        const { surname } = splitFullName(student.name);
        familyName = surname || student.name;
      }
    }
    if (!familyName) {
      familyName = [data.surname, data.name].filter(Boolean).join(" ").trim() || null;
    }

    if (payerStudentId) {
      const existingPayer = await prisma.family.findUnique({
        where: { payerStudentId },
        select: { id: true, name: true },
      });
      if (existingPayer && existingPayer.id !== familyId) {
        return {
          success: false,
          error: true,
          message: `Cet élève est déjà le payeur principal de la famille "${existingPayer.name || `#${existingPayer.id}`}". / هذا التلميذ هو بالفعل الدافع الرئيسي لعائلة أخرى.`,
        };
      }
    }

    await prisma.$transaction(async (tx) => {
      // Find current students linked to this family
      const currentStudents = await tx.student.findMany({
        where: { familyId },
        select: { id: true },
      });
      const currentIds = currentStudents.map((s) => s.id);

      // Unlink removed students
      const toRemove = currentIds.filter((id) => !studentIds.includes(id));
      if (toRemove.length > 0) {
        await tx.student.updateMany({
          where: { id: { in: toRemove } },
          data: { familyId: null },
        });
      }

      // Link newly selected students
      if (studentIds.length > 0) {
        await tx.student.updateMany({
          where: { id: { in: studentIds } },
          data: { familyId },
        });
      }

      // Update Family record
      await tx.family.update({
        where: { id: familyId },
        data: {
          name: familyName,
          payerStudentId,
          discountPercentage: discountPct,
        },
      });
    });

    safeRevalidatePath("/list/parents");
    safeRevalidatePath("/list/students");
    safeRevalidatePath("/list/payments");
    safeRevalidatePath("/list/attendance");
    return { success: true, error: false, message: "Famille mise à jour avec succès / تم تحديث العائلة بنجاح." };
  } catch (err: any) {
    console.error("updateParent error:", err);
    return { success: false, error: true, message: "Échec de la mise à jour de la famille / فشل في تحديث العائلة." };
  }
};

export const deleteParent = async (
  currentState: CurrentState,
  data: FormData
) => {
  const id = data.get("id") as string;
  if (!id) {
    return { success: false, error: true, message: "Identifiant du parent manquant / لا يوجد معرف لولي الامر." };
  }

  try {
    const numId = parseInt(id, 10);
    if (!isNaN(numId)) {
      await prisma.$executeRaw`UPDATE "Student" SET "familyId" = NULL WHERE "familyId" = ${numId}`;
      await prisma.$executeRaw`DELETE FROM "Family" WHERE id = ${numId}`;
    }

    safeRevalidatePath("/list/parents");
    return { success: true, error: false, message: "Parent supprimé avec succès / تم حذف ولي الامر بنجاح." };
  } catch (err) {
    console.error(err);
    return { success: false, error: true, message: "Échec de la suppression du parent / فشل في حذف ولي الامر." };
  }
};

// =================================================================
// LESSON ACTIONS
// =================================================================

async function findTeacherConflictInDb(params: {
  teacherId: string;
  startsAt: Date;
  endsAt: Date;
  isOneOff: boolean;
  excludedIds: number[];
}): Promise<TeacherConflictResult> {
  const safeExcludedIds =
    params.excludedIds && params.excludedIds.length > 0
      ? params.excludedIds
      : [-1];
  const targetDateStr = getAlgiersDateInfo(params.startsAt).dateStr;

  const candidateLessons = await prisma.$queryRaw<LessonConflictCandidate[]>`
    WITH teacher_classes AS (
      SELECT DISTINCT l."classId"
      FROM "Lesson" l
      LEFT JOIN "Class" c ON c.id = l."classId"
      WHERE l."teacherId" = ${String(params.teacherId)}
        AND l.id NOT IN (${Prisma.join(safeExcludedIds)})
        AND (c."isCompleted" = false OR c."isCompleted" IS NULL)
        AND (c."isPaused" = false OR c."isPaused" IS NULL)
    )
    SELECT l.id, l."classId", c.name as "className", l."teacherId", l."classroomId",
           l."startsAt", l."endsAt",
           l."isExtra", l."isCatchUp", l."isFree",
           l."isTeacherAbsent", l."recurrenceStartAt", l."recurrenceEndAt",
           l."isSingleOccurrence", l."overridesDate", l."overridesSlotKey"
    FROM "Lesson" l
    LEFT JOIN "Class" c ON c.id = l."classId"
    WHERE l.id NOT IN (${Prisma.join(safeExcludedIds)})
      AND (c."isCompleted" = false OR c."isCompleted" IS NULL)
      AND (c."isPaused" = false OR c."isPaused" IS NULL)
      AND (
        l."teacherId" = ${String(params.teacherId)}
        OR (
          l."classId" IN (SELECT "classId" FROM teacher_classes)
          AND (
            l."isSingleOccurrence" = true
            OR (l."isExtra" = false AND l."isCatchUp" = false AND l."isFree" = false)
          )
        )
        OR (l."isSingleOccurrence" = true AND l."overridesDate" = ${targetDateStr})
      )
  `;

  return evaluateTeacherConflict({
    teacherId: String(params.teacherId),
    startsAt: params.startsAt,
    endsAt: params.endsAt,
    isOneOff: params.isOneOff,
    excludedIds: safeExcludedIds,
    existingLessons: candidateLessons,
  });
}

async function findClassroomConflictInDb(params: {
  classroomId: number;
  startsAt: Date;
  endsAt: Date;
  isOneOff: boolean;
  excludedIds: number[];
}): Promise<ClassroomConflictResult> {
  const safeExcludedIds =
    params.excludedIds && params.excludedIds.length > 0
      ? params.excludedIds
      : [-1];
  const targetDateStr = getAlgiersDateInfo(params.startsAt).dateStr;

  const candidateLessons = await prisma.$queryRaw<LessonConflictCandidate[]>`
    WITH room_classes AS (
      SELECT DISTINCT l."classId"
      FROM "Lesson" l
      LEFT JOIN "Class" c ON c.id = l."classId"
      WHERE l."classroomId" = ${Number(params.classroomId)}
        AND l.id NOT IN (${Prisma.join(safeExcludedIds)})
        AND (c."isCompleted" = false OR c."isCompleted" IS NULL)
        AND (c."isPaused" = false OR c."isPaused" IS NULL)
    )
    SELECT l.id, l."classId", c.name as "className", l."classroomId",
           l."startsAt", l."endsAt",
           l."isExtra", l."isCatchUp", l."isFree",
           l."isTeacherAbsent", l."recurrenceStartAt", l."recurrenceEndAt",
           l."isSingleOccurrence", l."overridesDate", l."overridesSlotKey"
    FROM "Lesson" l
    LEFT JOIN "Class" c ON c.id = l."classId"
    WHERE l.id NOT IN (${Prisma.join(safeExcludedIds)})
      AND (c."isCompleted" = false OR c."isCompleted" IS NULL)
      AND (c."isPaused" = false OR c."isPaused" IS NULL)
      AND (
        l."classroomId" = ${Number(params.classroomId)}
        OR (
          l."classId" IN (SELECT "classId" FROM room_classes)
          AND (
            l."isSingleOccurrence" = true
            OR (l."isExtra" = false AND l."isCatchUp" = false AND l."isFree" = false)
          )
        )
        OR (l."isSingleOccurrence" = true AND l."overridesDate" = ${targetDateStr})
      )
  `;

  return evaluateClassroomConflict({
    classroomId: Number(params.classroomId),
    startsAt: params.startsAt,
    endsAt: params.endsAt,
    isOneOff: params.isOneOff,
    excludedIds: safeExcludedIds,
    existingLessons: candidateLessons,
  });
}

export const checkForConflicts = async ({
  classId,
  teacherId,
  classroomId,
  day,
  startTime,
  endTime,
  excludeId = -1,
  excludeIds,
  startsAt: explicitStartsAt,
  endsAt: explicitEndsAt,
  isExtra = false,
  isCatchUp = false,
  isFree = false,
  isSingleOccurrence = false,
}: {
  classId: number | number[];
  teacherId: string;
  classroomId?: number | null;
  day: string;
  startTime: string;
  endTime: string;
  excludeId?: number;
  excludeIds?: number[];
  startsAt?: Date;
  endsAt?: Date;
  isExtra?: boolean;
  isCatchUp?: boolean;
  isFree?: boolean;
  isSingleOccurrence?: boolean;
}) => {
  try {
    const startsAt = explicitStartsAt || getLessonDateTime(day, startTime);
    const endsAt = explicitEndsAt || getLessonDateTime(day, endTime);
    const excludedIds =
      excludeIds && excludeIds.length > 0
        ? excludeIds
        : excludeId && excludeId > 0
        ? await findSiblingRecurringLessonIds(excludeId)
        : [-1];

    const isOneOffCheck = Boolean(
      isExtra || isCatchUp || isFree || isSingleOccurrence
    );
    const recurringConflictSql = isOneOffCheck
      ? Prisma.sql`(
          l."isExtra" = false AND l."isCatchUp" = false AND l."isFree" = false
          AND l."isSingleOccurrence" = false
          AND (l."recurrenceStartAt" IS NULL OR l."recurrenceStartAt" <= ${startsAt})
          AND (l."recurrenceEndAt" IS NULL OR l."recurrenceEndAt" >= ${endsAt})
          AND EXTRACT(DOW FROM l."startsAt") = EXTRACT(DOW FROM ${startsAt}::timestamp)
          AND l."startsAt"::time < ${endsAt}::time
          AND l."endsAt"::time > ${startsAt}::time
        )`
      : Prisma.sql`(
          l."isExtra" = false AND l."isCatchUp" = false AND l."isFree" = false
          AND l."isSingleOccurrence" = false
          AND l."recurrenceEndAt" IS NULL
          AND EXTRACT(DOW FROM l."startsAt") = EXTRACT(DOW FROM ${startsAt}::timestamp)
          AND l."startsAt"::time < ${endsAt}::time
          AND l."endsAt"::time > ${startsAt}::time
        )`;

    // 1. Teacher conflict check:
    // Resolves recurring series onto the target date so that:
    // - Marking a teacher absent (`isTeacherAbsent = true`) on a specific date makes the teacher
    //   available for scheduling on that date (even when sibling rows from other weeks are non-absent).
    // - Other weeks of a recurring lesson remain protected when the teacher is only absent on one date.
    if (teacherId) {
      const teacherConflictResult = await findTeacherConflictInDb({
        teacherId,
        startsAt,
        endsAt,
        isOneOff: isOneOffCheck,
        excludedIds,
      });
      if (teacherConflictResult.hasConflict) {
        if (
          teacherConflictResult.reason === "OCCUPIED_OTHER_WEEKS" &&
          teacherConflictResult.absentDateStr
        ) {
          return `Conflit d'emploi du temps : cet enseignant n'est disponible que le ${teacherConflictResult.absentDateStr} (séance marquée absente) et reste occupé les autres semaines. Pour le programmer ce jour-là, choisissez une séance ponctuelle (Extra, Rattrapage ou Gratuite) / تعارض في الجدول: هذا الأستاذ متاح فقط يوم ${teacherConflictResult.absentDateStr} (حصة مسجلة كغياب) ومشغول باقي الأسابيع. لبرمجته في هذا اليوم، يرجى اختيار حصة خاصة (إضافية، استدراكية أو مجانية).`;
        }
        return "Conflit d'emploi du temps : cet enseignant a déjà une séance à cet horaire / تعارض في الجدول: هذا الأستاذ لديه حصة مجدولة بالفعل في هذا الوقت.";
      }
    }

    // 2. Class (group) conflict check for single or multiple groups
    const classIds = Array.isArray(classId)
      ? classId.map(Number).filter((id) => !isNaN(id) && id > 0)
      : classId
      ? [Number(classId)]
      : [];

    if (classIds.length > 0) {
      const classConflict = await prisma.$queryRaw<any[]>`
        SELECT l.id, c.name as "className"
        FROM "Lesson" l
        LEFT JOIN "Class" c ON c.id = l."classId"
        WHERE (
          l."classId" IN (${Prisma.join(classIds)})
          OR EXISTS (
            SELECT 1 FROM "LessonGroup" lg
            WHERE lg."lessonId" = l.id AND lg."classId" IN (${Prisma.join(classIds)})
          )
        )
          AND l.id NOT IN (${Prisma.join(excludedIds)})
          AND (c."isCompleted" = false OR c."isCompleted" IS NULL)
          AND (c."isPaused" = false OR c."isPaused" IS NULL)
          AND (
            (l."startsAt" < ${endsAt} AND l."endsAt" > ${startsAt})
            OR
            ${recurringConflictSql}
          )
        LIMIT 1
      `;
      if (classConflict.length > 0) {
        const cName = classConflict[0]?.className || "أحد الأفواج";
        return `Conflit d'emploi du temps : le groupe "${cName}" a déjà une séance à cet horaire / تعارض في الجدول: الفوج "${cName}" لديه حصة مجدولة بالفعل في هذا الوقت.`;
      }
    }

    // 3. Classroom conflict check
    // Resolves recurring series onto the target date so that:
    // - Marking a teacher absent (`isTeacherAbsent = true`) on a specific date empties the classroom
    //   for that date (even when sibling rows from previous weeks have `isTeacherAbsent = false`).
    // - Other weeks of a recurring lesson remain protected when the teacher is only absent on one date.
    if (classroomId) {
      const classroomConflictResult = await findClassroomConflictInDb({
        classroomId: Number(classroomId),
        startsAt,
        endsAt,
        isOneOff: isOneOffCheck,
        excludedIds,
      });

      if (classroomConflictResult.hasConflict) {
        const cr = await prisma.$queryRaw<any[]>`
          SELECT name FROM "Classroom" WHERE id = ${Number(classroomId)} LIMIT 1
        `;
        const roomName = cr[0]?.name || "المحددة";
        if (
          classroomConflictResult.reason === "OCCUPIED_OTHER_WEEKS" &&
          classroomConflictResult.absentDateStr
        ) {
          return `Conflit de salle : la salle "${roomName}" n'est libre que le ${classroomConflictResult.absentDateStr} (professeur absent) et reste occupée les autres semaines. Pour utiliser cette salle ce jour-là, programmez une séance ponctuelle (Extra, Rattrapage ou Gratuite) / تعارض في القاعة: القاعة "${roomName}" فارغة فقط يوم ${classroomConflictResult.absentDateStr} (غياب الأستاذ) ومشغولة باقي الأسابيع. لاستخدامها في هذا اليوم، يرجى برمجة حصة خاصة (إضافية، استدراكية أو مجانية).`;
        }
        return `Conflit de salle : la salle "${roomName}" est déjà occupée à cet horaire / تعارض في القاعة: القاعة "${roomName}" محجوزة بالفعل في هذا الوقت.`;
      }
    }
  } catch (err) {
    console.error("checkForConflicts error:", err);
  }

  return null;
};

export const createLesson = async (
  currentState: CurrentState,
  data: LessonSchema
) => {
  try {
    // 1. Single lesson type validation: exactly one of (normal / extra / catch-up / free)
    const activeTypeFlags = [Boolean(data.isExtra), Boolean(data.isCatchUp), Boolean(data.isFree)].filter(Boolean);
    if (activeTypeFlags.length > 1) {
      return {
        success: false,
        error: true,
        message: "Un seul type de séance autorisé (normale, supplémentaire, rattrapage, gratuite) / لا يمكن أن تكون الحصة أكثر من نوع واحد (عادية، إضافية، استدراكية، مجانية).",
      };
    }

    const classId = Number(data.classId);
    if (!classId) {
      return { success: false, error: true, message: "Veuillez sélectionner une classe / الرجاء تحديد الفوج." };
    }

    // 2. Fetch class and auto-fetch head teacher (docs/architecture.md §7.5)
    const classRows = await prisma.$queryRaw<any[]>`
      SELECT id, name, "teacherId", "branchId", "levelId", "formationLevelId", "isCompleted", "isPaused" FROM "Class" WHERE id = ${classId} LIMIT 1
    `;
    if (classRows.length === 0) {
      return { success: false, error: true, message: "Classe introuvable / الفوج المحدد غير موجود." };
    }
    const classRecord = classRows[0];
    if (isClassInactive(classRecord)) {
      return {
        success: false,
        error: true,
        message: `Impossible de programmer une séance pour le groupe fermé / en pause "${classRecord.name}" / لا يمكن برمجة حصة للفوج المغلق / المتوقف "${classRecord.name}".`,
      };
    }
    const teacherId = classRecord.teacherId;
    if (!teacherId) {
      return { success: false, error: true, message: "Aucun enseignant principal assigné à cette classe / هذا الفوج ليس لديه أستاذ رئيسي معين." };
    }

    const classroomId = Number(data.classroomId);
    const isExtra = Boolean(data.isExtra);
    const isCatchUp = Boolean(data.isCatchUp);
    const isFree = Boolean(data.isFree);
    const isSpecialLesson = Boolean(isExtra || isCatchUp || isFree);

    // 3. Branch resolution:
    // - Owner can choose any branch or auto-assign to classroom branch.
    // - Branch Admin:
    //   * Group must belong to admin's branch.
    //   * For SPECIAL lessons (extra, catch-up, free): if out of classrooms in their own branch,
    //     the admin can book ANY classroom in ANY other branch.
    //     The lesson is hosted at the chosen classroom's branch so that branch admin can take attendance!
    //   * For NORMAL lessons: classroom must belong to admin's own branch.
    const session = await getAuthSession();
    let branchId: number;

    let crBranchId: number | null = null;
    if (classroomId) {
      const crRows = await prisma.$queryRaw<any[]>`
        SELECT "branchId" FROM "Classroom" WHERE id = ${classroomId} LIMIT 1
      `;
      if (crRows.length === 0) {
        return { success: false, error: true, message: "Salle introuvable / القاعة غير موجودة." };
      }
      crBranchId = crRows[0].branchId;
    }

    if (session.isOwner) {
      if (crBranchId) {
        branchId = crBranchId;
      } else if (data.branchId) {
        branchId = Number(data.branchId);
      } else if (classRecord.branchId) {
        branchId = classRecord.branchId;
      } else {
        branchId = 1;
      }
    } else {
      const adminBranchId = session.branchIds[0];
      if (!adminBranchId) {
        return { success: false, error: true, message: "Compte non rattaché à une succursale / حسابك غير مرتبط بأي فرع." };
      }

      // Fully cross-branch: Host branch admin, home branch admin, or any admin can schedule special lessons
      // or schedule groups hosted in their branch classrooms!
      branchId = crBranchId || (data.branchId ? Number(data.branchId) : null) || classRecord.branchId || adminBranchId;
    }

    if (data.date) {
      const parts = data.date.trim().split("-").map(Number);
      if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
        const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], 12, 0, 0));
        const dayNames = [
          "SUNDAY",
          "MONDAY",
          "TUESDAY",
          "WEDNESDAY",
          "THURSDAY",
          "FRIDAY",
          "SATURDAY",
        ] as const;
        data.day = dayNames[d.getUTCDay()];
      }
    }

    const startsAt = getLessonDateTime(data.day, data.startTime, data.date);
    const endsAt = getLessonDateTime(data.day, data.endTime, data.date);

    let validAdditionalClassIds: number[] = [];
    if (isSpecialLesson && Array.isArray(data.additionalClassIds)) {
      const parsedIds = data.additionalClassIds
        .map(Number)
        .filter((id) => !isNaN(id) && id > 0 && id !== classId);
      if (parsedIds.length > 0) {
        const additionalRows = await prisma.$queryRaw<any[]>`
          SELECT id, name, "teacherId", "levelId", "formationLevelId", "isCompleted", "isPaused"
          FROM "Class"
          WHERE id IN (${Prisma.join(parsedIds)})
        `;
        for (const ar of additionalRows) {
          if (isClassInactive(ar)) {
            return {
              success: false,
              error: true,
              message: `Impossible d'inclure le groupe fermé / en pause "${ar.name}" / لا يمكن تضمين الفوج المغلق / المتوقف "${ar.name}".`,
            };
          }
          if (ar.teacherId !== teacherId) {
            return {
              success: false,
              error: true,
              message: `Le groupe "${ar.name}" n'a pas le même enseignant / الفوج "${ar.name}" ليس لديه نفس الأستاذ.`,
            };
          }
          const sameLevel =
            (classRecord.levelId && ar.levelId === classRecord.levelId) ||
            (classRecord.formationLevelId && ar.formationLevelId === classRecord.formationLevelId);
          if (!sameLevel) {
            return {
              success: false,
              error: true,
              message: `Le groupe "${ar.name}" n'est pas dans le même niveau / الفوج "${ar.name}" ليس في نفس المستوى.`,
            };
          }
        }
        validAdditionalClassIds = additionalRows.map((r) => r.id);
      }
    }

    const allAssociatedClassIds = [classId, ...validAdditionalClassIds];

    // 4. Time-conflict check with full start-end range comparison
    const conflict = await checkForConflicts({
      classId: allAssociatedClassIds,
      teacherId,
      classroomId,
      day: data.day,
      startTime: data.startTime,
      endTime: data.endTime,
      startsAt,
      endsAt,
      isExtra,
      isCatchUp,
      isFree,
    });
    if (conflict) {
      return { success: false, error: true, message: conflict };
    }

    const newLesson = await prisma.lesson.create({
      data: {
        classId,
        teacherId,
        classroomId,
        branchId,
        startsAt,
        endsAt,
        isExtra,
        isCatchUp,
        isFree,
        extraFee: null,
        lessonGroups: {
          create: allAssociatedClassIds.map((cid) => ({ classId: cid })),
        },
      },
      include: {
        branch: { select: { id: true, name: true } },
        classroom: { select: { id: true, name: true } },
        class: { select: { id: true, name: true } },
        lessonGroups: { include: { class: { select: { id: true, name: true } } } },
      },
    });

    if (newLesson?.id) {
      try {
        const startsDateStr = startsAt.toLocaleDateString("ar-DZ", {
          weekday: "long",
          year: "numeric",
          month: "long",
          day: "numeric",
        });
        const startTimeStr = data.startTime || "";
        const endTimeStr = data.endTime || "";

        let annTitle = "حصة جديدة";
        let typePrefix = "حصة جديدة";
        if (isExtra) {
          annTitle = "حصة إضافية جديدة";
          typePrefix = "حصة إضافية";
        } else if (isCatchUp) {
          annTitle = "حصة استدراكية جديدة";
          typePrefix = "حصة استدراكية";
        } else if (isFree) {
          annTitle = "حصة مجانية جديدة";
          typePrefix = "حصة مجانية";
        }

        const bName = (newLesson as any).branch?.name || "";
        const crName = (newLesson as any).classroom?.name ? `- قاعة ${(newLesson as any).classroom.name}` : "";
        const allGroupNames = [
          (newLesson as any).class?.name || classRecord.name,
          ...((newLesson as any).lessonGroups || [])
            .map((lg: any) => lg.class?.name)
            .filter((n: string) => n && n !== classRecord.name),
        ].join(" + ");
        const cName = allGroupNames || (newLesson as any).class?.name || classRecord.name;
        const desc = `${typePrefix} لفوج ${cName} في ${bName} ${crName} بتاريخ ${startsDateStr} من ${startTimeStr} إلى ${endTimeStr}`.trim();

        await prisma.announcement.create({
          data: {
            title: annTitle,
            description: desc,
            classId,
            branchId: null, // school-wide
            authorBranchId: branchId,
            lessonId: newLesson.id,
            createdBy: session.userId || "admin",
            pinned: true,
            expiresAt: endsAt,
          },
        });
        safeRevalidatePath("/list/announcements");
        safeRevalidatePath("/admin");
        safeRevalidatePath("/teacher");
        safeRevalidatePath("/student");
        safeRevalidatePath("/parent");
      } catch (annErr) {
        console.warn("Could not create automatic timetable announcement:", annErr);
      }
    }

    if (isSpecialLesson && newLesson?.id) {
      try {
        await handleSpecialLessonWhatsAppTrigger({
          lessonId: newLesson.id,
          actionType: "NEW",
          adminId: session.userId || "admin",
        });
      } catch (waErr) {
        console.error("[WA Trigger] Special lesson create trigger failed:", waErr);
      }
    }

    safeRevalidatePath("/list/lessons");
    for (const cid of allAssociatedClassIds) {
      safeRevalidatePath(`/list/attendance/class/${cid}`);
    }
    if (newLesson?.id) {
      safeRevalidatePath(`/list/attendance/take/${newLesson.id}`);
    }
    return { success: true, error: false, message: "Séance programmée avec succès / تم برمجة الحصة بنجاح." };
  } catch (err) {
    console.error("createLesson error:", err);
    return { success: false, error: true, message: "Échec de la programmation de la séance / فشل في برمجة الحصة." };
  }
};

export const updateLesson = async (
  currentState: CurrentState,
  data: LessonSchema
) => {
  if (!data.id) {
    return { success: false, error: true, message: "Identifiant de séance manquant / لا يوجد معرف للحصة." };
  }
  try {
    const lessonId = Number(data.id);
    const session = await getAuthSession();

    // 1. Check existing lesson and permission
    const existingRow = await prisma.lesson.findUnique({
      where: { id: lessonId },
      select: {
        id: true,
        branchId: true,
        classId: true,
        teacherId: true,
        classroomId: true,
        startsAt: true,
        endsAt: true,
        isExtra: true,
        isCatchUp: true,
        isFree: true,
        isSingleOccurrence: true,
        recurrenceStartAt: true,
        recurrenceEndAt: true,
        overridesDate: true,
        overridesSlotKey: true,
        class: { select: { branchId: true } },
      },
    });
    if (!existingRow) {
      return { success: false, error: true, message: "Séance introuvable / الحصة غير موجودة." };
    }
    const existing = [
      {
        ...existingRow,
        classBranchId: existingRow.class?.branchId ?? null,
      },
    ];

    if (!session.isOwner && !session.isOwnerOrAdmin) {
      const isHomeBranchAdmin = existing[0].classBranchId && session.branchIds.includes(existing[0].classBranchId);
      const isHostingBranchAdmin = existing[0].branchId && session.branchIds.includes(existing[0].branchId);
      if (!isHomeBranchAdmin && !isHostingBranchAdmin) {
        return { success: false, error: true, message: "Non autorisé à modifier une séance d'une autre succursale / غير مصرح لك بتعديل حصة لا تنتمي إلى فرعك." };
      }
    }

    // 2. Single lesson type validation
    const activeTypeFlags = [Boolean(data.isExtra), Boolean(data.isCatchUp), Boolean(data.isFree)].filter(Boolean);
    if (activeTypeFlags.length > 1) {
      return {
        success: false,
        error: true,
        message: "Un seul type de séance autorisé (normale, supplémentaire, rattrapage, gratuite) / لا يمكن أن تكون الحصة أكثر من نوع واحد (عادية، إضافية، استدراكية، مجانية).",
      };
    }

    const classId = Number(data.classId);
    if (!classId) {
      return { success: false, error: true, message: "Veuillez sélectionner une classe / الرجاء تحديد الفوج." };
    }

    // 3. Fetch class and auto-fetch head teacher
    const classRows = await prisma.$queryRaw<any[]>`
      SELECT id, name, "teacherId", "branchId", "levelId", "formationLevelId", "isCompleted", "isPaused" FROM "Class" WHERE id = ${classId} LIMIT 1
    `;
    if (classRows.length === 0) {
      return { success: false, error: true, message: "Classe introuvable / الفوج المحدد غير موجود." };
    }
    const classRecord = classRows[0];
    if (isClassInactive(classRecord)) {
      return {
        success: false,
        error: true,
        message: `Impossible de modifier ou programmer une séance pour le groupe fermé / en pause "${classRecord.name}" / لا يمكن تعديل أو برمجة حصة للفوج المغلق / المتوقف "${classRecord.name}".`,
      };
    }
    const teacherId = classRecord.teacherId;
    if (!teacherId) {
      return { success: false, error: true, message: "Aucun enseignant principal assigné à cette classe / هذا الفوج ليس لديه أستاذ رئيسي معين." };
    }

    const classroomId = Number(data.classroomId);
    const isExtra = Boolean(data.isExtra);
    const isCatchUp = Boolean(data.isCatchUp);
    const isFree = Boolean(data.isFree);
    const isSpecialLesson = Boolean(isExtra || isCatchUp || isFree);

    let crBranchId: number | null = null;
    if (classroomId) {
      const crRows = await prisma.$queryRaw<any[]>`
        SELECT "branchId" FROM "Classroom" WHERE id = ${classroomId} LIMIT 1
      `;
      if (crRows.length === 0) {
        return { success: false, error: true, message: "Salle introuvable / القاعة غير موجودة." };
      }
      crBranchId = crRows[0].branchId;
    }

    // 4. Branch resolution on update
    let branchId: number;
    if (session.isOwner) {
      branchId = crBranchId || Number(data.branchId) || existing[0].branchId;
    } else {
      const adminBranchId = session.branchIds[0];
      branchId = crBranchId || (data.branchId ? Number(data.branchId) : null) || existing[0].branchId || adminBranchId;
    }

    if (data.date) {
      const parts = data.date.trim().split("-").map(Number);
      if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
        const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], 12, 0, 0));
        const dayNames = [
          "SUNDAY",
          "MONDAY",
          "TUESDAY",
          "WEDNESDAY",
          "THURSDAY",
          "FRIDAY",
          "SATURDAY",
        ] as const;
        data.day = dayNames[d.getUTCDay()];
      }
    }

    const startsAt = getLessonDateTime(data.day, data.startTime, data.date);
    const endsAt = getLessonDateTime(data.day, data.endTime, data.date);

    let validAdditionalClassIds: number[] = [];
    if (isSpecialLesson && Array.isArray(data.additionalClassIds)) {
      const parsedIds = data.additionalClassIds
        .map(Number)
        .filter((id) => !isNaN(id) && id > 0 && id !== classId);
      if (parsedIds.length > 0) {
        const additionalRows = await prisma.$queryRaw<any[]>`
          SELECT id, name, "teacherId", "levelId", "formationLevelId", "isCompleted", "isPaused"
          FROM "Class"
          WHERE id IN (${Prisma.join(parsedIds)})
        `;
        for (const ar of additionalRows) {
          if (isClassInactive(ar)) {
            return {
              success: false,
              error: true,
              message: `Impossible d'inclure le groupe fermé / en pause "${ar.name}" / لا يمكن تضمين الفوج المغلق / المتوقف "${ar.name}".`,
            };
          }
          if (ar.teacherId !== teacherId) {
            return {
              success: false,
              error: true,
              message: `Le groupe "${ar.name}" n'a pas le même enseignant / الفوج "${ar.name}" ليس لديه نفس الأستاذ.`,
            };
          }
          const sameLevel =
            (classRecord.levelId && ar.levelId === classRecord.levelId) ||
            (classRecord.formationLevelId && ar.formationLevelId === classRecord.formationLevelId);
          if (!sameLevel) {
            return {
              success: false,
              error: true,
              message: `Le groupe "${ar.name}" n'est pas dans le même niveau / الفوج "${ar.name}" ليس في نفس المستوى.`,
            };
          }
        }
        validAdditionalClassIds = additionalRows.map((r) => r.id);
      }
    }

    const allAssociatedClassIds = [classId, ...validAdditionalClassIds];
    const now = new Date();
    const wasSpecialLesson = Boolean(
      existingRow.isExtra || existingRow.isCatchUp || existingRow.isFree
    );
    const isSinglePastEdit =
      !isSpecialLesson &&
      (data.editScope === "single" || Boolean(existingRow.isSingleOccurrence));

    let effectiveStartsAt = startsAt;
    let effectiveEndsAt = endsAt;
    let updatedLesson: any;

    if (wasSpecialLesson && isSpecialLesson) {
      // One-off special lesson updated directly in place
      const conflict = await checkForConflicts({
        classId: allAssociatedClassIds,
        teacherId,
        classroomId,
        day: data.day,
        startTime: data.startTime,
        endTime: data.endTime,
        excludeId: lessonId,
        startsAt: effectiveStartsAt,
        endsAt: effectiveEndsAt,
        isExtra,
        isCatchUp,
        isFree,
      });
      if (conflict) {
        return { success: false, error: true, message: conflict };
      }

      updatedLesson = await prisma.lesson.update({
        where: { id: lessonId },
        data: {
          classId,
          teacherId,
          classroomId,
          branchId,
          startsAt: effectiveStartsAt,
          endsAt: effectiveEndsAt,
          isExtra,
          isCatchUp,
          isFree,
          extraFee: null,
        },
        include: {
          branch: { select: { id: true, name: true } },
          classroom: { select: { id: true, name: true } },
          class: { select: { id: true, name: true } },
        },
      });

      await prisma.lessonGroup.deleteMany({ where: { lessonId } });
      if (allAssociatedClassIds.length > 0) {
        await prisma.lessonGroup.createMany({
          data: allAssociatedClassIds.map((cid) => ({ lessonId, classId: cid })),
        });
      }
    } else if (isSinglePastEdit) {
      // Past-week single-occurrence edit: modifies ONLY this single historical occurrence
      const effectiveInstanceDate =
        data.instanceDate && /^\d{4}-\d{2}-\d{2}$/.test(data.instanceDate.trim())
          ? data.instanceDate.trim()
          : getAlgiersDateInfo(existingRow.startsAt).dateStr;

      const singleTarget = buildSingleOccurrenceTargetInWeek({
        instanceDateStr: effectiveInstanceDate,
        day: data.day,
        startTime: data.startTime,
        endTime: data.endTime,
      });
      effectiveStartsAt = singleTarget.startsAt;
      effectiveEndsAt = singleTarget.endsAt;

      const conflict = await checkForConflicts({
        classId: allAssociatedClassIds,
        teacherId,
        classroomId,
        day: data.day,
        startTime: data.startTime,
        endTime: data.endTime,
        excludeId: lessonId,
        startsAt: effectiveStartsAt,
        endsAt: effectiveEndsAt,
        isExtra: false,
        isCatchUp: false,
        isFree: false,
        isSingleOccurrence: true,
      });
      if (conflict) {
        return { success: false, error: true, message: conflict };
      }

      updatedLesson = await applyNormalLessonSinglePastEdit({
        lessonId,
        instanceDateStr: effectiveInstanceDate,
        classId,
        teacherId,
        classroomId,
        branchId,
        targetStartsAt: effectiveStartsAt,
        targetEndsAt: effectiveEndsAt,
      });
    } else {
      // Ongoing normal lesson update (current/future week):
      // Conserve all past/frozen occurrences completely untouched and apply changes only going forward.
      const seriesData = await findSeriesLessonsWithUsage(lessonId, now);

      if (!isSpecialLesson) {
        const nextOcc = getNextUpcomingOccurrence({
          day: data.day,
          startTime: data.startTime,
          endTime: data.endTime,
          now,
          skipDates: seriesData.frozenDates,
        });
        effectiveStartsAt = nextOcc.startsAt;
        effectiveEndsAt = nextOcc.endsAt;
      }

      const conflict = await checkForConflicts({
        classId: allAssociatedClassIds,
        teacherId,
        classroomId,
        day: data.day,
        startTime: data.startTime,
        endTime: data.endTime,
        excludeId: lessonId,
        excludeIds: seriesData.allSeriesIds,
        startsAt: effectiveStartsAt,
        endsAt: effectiveEndsAt,
        isExtra,
        isCatchUp,
        isFree,
      });
      if (conflict) {
        return { success: false, error: true, message: conflict };
      }

      const updateResult = await applyNormalLessonFutureUpdate({
        lessonId,
        classId,
        teacherId,
        classroomId,
        branchId,
        allAssociatedClassIds,
        newStartsAt: effectiveStartsAt,
        newEndsAt: effectiveEndsAt,
        isExtra,
        isCatchUp,
        isFree,
        frozenRows: seriesData.frozenRows,
        mutableFutureRows: seriesData.mutableFutureRows,
        now,
      });
      updatedLesson = updateResult.lesson;
    }

    const effectiveLessonId = updatedLesson?.id ?? lessonId;

    // Sync automatic announcement (skip for historical single-occurrence past-week edits)
    if (!isSinglePastEdit) {
      try {
        const startsDateStr = effectiveStartsAt.toLocaleDateString("ar-DZ", {
          weekday: "long",
          year: "numeric",
          month: "long",
          day: "numeric",
          timeZone: "Africa/Algiers",
        });
        const startTimeStr = data.startTime || "";
        const endTimeStr = data.endTime || "";

        let annTitle = "حصة جديدة";
        let typePrefix = "حصة جديدة";
        if (isExtra) {
          annTitle = "حصة إضافية جديدة";
          typePrefix = "حصة إضافية";
        } else if (isCatchUp) {
          annTitle = "حصة استدراكية جديدة";
          typePrefix = "حصة استدراكية";
        } else if (isFree) {
          annTitle = "حصة مجانية جديدة";
          typePrefix = "حصة مجانية";
        }

        const bName = (updatedLesson as any).branch?.name || "";
        const crName = (updatedLesson as any).classroom?.name ? `- قاعة ${(updatedLesson as any).classroom.name}` : "";
        const otherGroupRows = await prisma.lessonGroup.findMany({
          where: { lessonId: effectiveLessonId },
          include: { class: { select: { name: true } } },
        });
        const allGroupNames = [
          (updatedLesson as any).class?.name || classRecord.name,
          ...otherGroupRows.map((lg) => lg.class?.name).filter((n) => n && n !== classRecord.name),
        ].join(" + ");
        const cName = allGroupNames || (updatedLesson as any).class?.name || classRecord.name;
        const desc = `${typePrefix} لفوج ${cName} في ${bName} ${crName} بتاريخ ${startsDateStr} من ${startTimeStr} إلى ${endTimeStr}`.trim();

        const existingAnnouncement = await prisma.announcement.findFirst({
          where: { lessonId: effectiveLessonId },
        });

        if (existingAnnouncement) {
          await prisma.announcement.update({
            where: { id: existingAnnouncement.id },
            data: {
              title: annTitle,
              description: desc,
              classId,
              authorBranchId: branchId,
              expiresAt: effectiveEndsAt,
            },
          });
        } else {
          await prisma.announcement.create({
            data: {
              title: annTitle,
              description: desc,
              classId,
              branchId: null,
              authorBranchId: branchId,
              lessonId: effectiveLessonId,
              createdBy: session.userId || "admin",
              pinned: true,
              expiresAt: effectiveEndsAt,
            },
          });
        }
        safeRevalidatePath("/list/announcements");
        safeRevalidatePath("/admin");
        safeRevalidatePath("/teacher");
        safeRevalidatePath("/student");
        safeRevalidatePath("/parent");
      } catch (annErr) {
        console.warn("Could not sync announcement on lesson update:", annErr);
      }
    }

    if (isSpecialLesson && updatedLesson?.id) {
      try {
        await handleSpecialLessonWhatsAppTrigger({
          lessonId: updatedLesson.id,
          actionType: "UPDATE",
          adminId: session.userId || "admin",
          oldDetails: {
            startsAt: existingRow.startsAt || effectiveStartsAt,
            endsAt: existingRow.endsAt || effectiveEndsAt,
            classroomId: existingRow.classroomId,
          },
        });
      } catch (waErr) {
        console.error("[WA Trigger] Special lesson update trigger failed:", waErr);
      }
    }

    safeRevalidatePath("/list/lessons");
    safeRevalidatePath("/list/formations");
    safeRevalidatePath(`/list/formations/${classId}`);
    if (existingRow.classId && existingRow.classId !== classId) {
      safeRevalidatePath(`/list/attendance/class/${existingRow.classId}`);
      safeRevalidatePath(`/list/formations/${existingRow.classId}`);
    }
    for (const cid of allAssociatedClassIds) {
      safeRevalidatePath(`/list/attendance/class/${cid}`);
    }
    safeRevalidatePath(`/list/attendance/take/${lessonId}`);
    if (effectiveLessonId !== lessonId) {
      safeRevalidatePath(`/list/attendance/take/${effectiveLessonId}`);
    }
    return {
      success: true,
      error: false,
      message: isSinglePastEdit
        ? "Séance historique mise à jour uniquement pour cette date / تم تحديث هذه الحصة فقط دون تغيير الجدول الأسبوعي."
        : "Séance mise à jour pour les prochaines dates (historique conservé) / تم تحديث الحصة للمواعيد القادمة فقط مع الحفاظ على التواريخ السابقة.",
    };
  } catch (err) {
    console.error("updateLesson error:", err);
    return { success: false, error: true, message: "Échec de la mise à jour de la séance / فشل في تحديث الحصة." };
  }
};

export const deleteLesson = async (
  currentState: CurrentState,
  data: FormData | { id: string | number }
) => {
  let idVal: string | number | null = null;
  if (data instanceof FormData) {
    idVal = data.get("id") as string;
  } else if (data && typeof data === "object" && "id" in data) {
    idVal = (data as any).id;
  }
  const id = parseInt(String(idVal), 10);
  if (isNaN(id)) {
    return { success: false, error: true, message: "معرف الحصة غير صالح." };
  }

  try {
    const session = await getAuthSession();
    const existing = await prisma.lesson.findUnique({
      where: { id },
      select: {
        branchId: true,
        classId: true,
        teacherId: true,
        startsAt: true,
        endsAt: true,
        isExtra: true,
        isCatchUp: true,
        isFree: true,
        isTeacherAbsent: true,
        isSingleOccurrence: true,
        class: { select: { branchId: true } },
        _count: {
          select: {
            attendances: true,
            missedByCatchUps: true,
            catchUpVisitsHosted: true,
            vouchers: true,
          },
        },
      },
    });
    if (!existing) {
      return { success: false, error: true, message: "Leçon introuvable / الحصة غير موجودة." };
    }
    const hasBranchPerm =
      session.isOwner ||
      session.isOwnerOrAdmin ||
      canUserAccessBranch(session.rawRole, session.branchIds, existing.branchId) ||
      (existing.class?.branchId && canUserAccessBranch(session.rawRole, session.branchIds, existing.class.branchId));
    if (!hasBranchPerm) {
      return { success: false, error: true, message: "Non autorisé pour cette branche / غير مصرح لك بحذف حصة في هذا الفرع." };
    }

    const now = new Date();
    const isSpecial = Boolean(existing.isExtra || existing.isCatchUp || existing.isFree);
    let deleteMessage = "Leçon supprimée avec succès / تم حذف الحصة بنجاح.";

    if (isSpecial) {
      try {
        await handleSpecialLessonWhatsAppTrigger({
          lessonId: id,
          actionType: "CANCEL",
          adminId: session.userId || "admin",
        });
      } catch (waErr) {
        console.error("[WA Trigger] Special lesson cancel trigger failed:", waErr);
      }

      await prisma.announcement.deleteMany({ where: { lessonId: id } });
      await prisma.catchUpAttendance.deleteMany({ where: { OR: [{ missedLessonId: id }, { catchUpLessonId: id }] } });
      await prisma.attendance.deleteMany({ where: { lessonId: id } });
      await prisma.lesson.delete({ where: { id } });
    } else if (existing.isSingleOccurrence) {
      if (isLessonRowFrozen(existing, now)) {
        return {
          success: false,
          error: true,
          message:
            "Impossible de supprimer cette séance historique afin de conserver ses dates et enregistrements / لا يمكن حذف هذه الحصة السابقة للحفاظ على تاريخها وسجلاتها.",
        };
      }
      await prisma.announcement.deleteMany({ where: { lessonId: id } });
      await prisma.lesson.delete({ where: { id } });
    } else {
      // Normal recurring lesson: delete future occurrences while preserving all old lessons & their records
      const result = await retireOrDeleteNormalLesson(id, now);
      if (result.mode === "already_retired") {
        deleteMessage =
          "Les séances futures sont déjà supprimées ; les anciennes séances et leurs enregistrements restent conservés / الحصص القادمة محذوفة بالفعل؛ الحصص السابقة وسجلاتها محفوظة.";
      } else if (result.mode === "retired") {
        deleteMessage =
          "Séances futures supprimées ; les anciennes séances et leurs enregistrements ont été conservés / تم حذف الحصص القادمة فقط مع الحفاظ على الحصص السابقة وسجلاتها.";
      }
    }

    safeRevalidatePath("/list/announcements");
    safeRevalidatePath("/admin");
    safeRevalidatePath("/teacher");
    safeRevalidatePath("/student");
    safeRevalidatePath("/parent");
    safeRevalidatePath("/list/lessons");
    if (existing.teacherId) {
      safeRevalidatePath(`/list/teachers/${existing.teacherId}`);
    }
    if (existing.classId) {
      safeRevalidatePath("/list/formations");
      safeRevalidatePath(`/list/formations/${existing.classId}`);
      safeRevalidatePath(`/list/attendance/class/${existing.classId}`);
    }
    return { success: true, error: false, message: deleteMessage };
  } catch (err) {
    console.error("deleteLesson error:", err);
    return { success: false, error: true, message: "Échec de suppression de la leçon / فشل في حذف الحصة." };
  }
};

export const toggleTeacherLessonAbsenceAction = async (input: {
  lessonId: number;
  isTeacherAbsent: boolean;
  dateStr?: string;
}) => {
  try {
    const session = await getAuthSession();
    if (!session.userId && !session.rawRole) {
      return { success: false, error: true, message: "Non autorisé / غير مصرح" };
    }

    const baseCheck = await prisma.lesson.findUnique({
      where: { id: input.lessonId },
      select: {
        id: true,
        branchId: true,
        classroomId: true,
        classroom: { select: { branchId: true } },
      },
    });

    if (!baseCheck) {
      return { success: false, error: true, message: "Séance introuvable / الحصة غير موجودة." };
    }

    const hostBranchId = baseCheck.branchId || baseCheck.classroom?.branchId;
    const hasAbsenceBranchPerm =
      session.isOwner ||
      (session.isOwnerOrAdmin && canUserAccessBranch(session.rawRole, session.branchIds, hostBranchId));

    if (!hasAbsenceBranchPerm) {
      return {
        success: false,
        error: true,
        message: "Non autorisé pour cette succursale / غير مصرح لك بتعديل حصة في هذا الفرع.",
      };
    }

    const targetLessonId = await resolveOrCreateLessonForDate(
      input.lessonId,
      input.dateStr
    );

    const lesson = await prisma.lesson.findUnique({
      where: { id: targetLessonId },
      select: {
        id: true,
        branchId: true,
        classId: true,
        teacherId: true,
        classroomId: true,
        startsAt: true,
        endsAt: true,
        isExtra: true,
        isCatchUp: true,
        isFree: true,
        isSingleOccurrence: true,
        isTeacherAbsent: true,
        classroom: { select: { name: true } },
        lessonGroups: { select: { classId: true } },
      },
    });

    if (!lesson) {
      return { success: false, error: true, message: "Séance introuvable / الحصة غير موجودة." };
    }

    // When restoring teacher presence (isTeacherAbsent: true -> false), verify that neither
    // the teacher nor the classroom has been booked for another active lesson during this slot.
    if (!input.isTeacherAbsent && lesson.isTeacherAbsent) {
      const siblingIds = await findSiblingRecurringLessonIds(lesson.id);
      const restoreExcludedIds = Array.from(new Set([lesson.id, ...siblingIds]));

      if (lesson.teacherId) {
        const teacherRestoreConflict = await findTeacherConflictInDb({
          teacherId: lesson.teacherId,
          startsAt: lesson.startsAt,
          endsAt: lesson.endsAt,
          isOneOff: true,
          excludedIds: restoreExcludedIds,
        });
        if (teacherRestoreConflict.hasConflict) {
          const conflictClass = teacherRestoreConflict.conflictingLesson?.className;
          const suffix = conflictClass ? ` (${conflictClass})` : "";
          return {
            success: false,
            error: true,
            message: `Impossible de rétablir la présence : cet enseignant a déjà une autre séance programmée à cet horaire${suffix} / لا يمكن إلغاء غياب الأستاذ: هذا الأستاذ لديه حصة أخرى مبرمجة في هذا الوقت${suffix}.`,
          };
        }
      }

      if (lesson.classroomId) {
        const restoreConflict = await findClassroomConflictInDb({
          classroomId: lesson.classroomId,
          startsAt: lesson.startsAt,
          endsAt: lesson.endsAt,
          isOneOff: true,
          excludedIds: restoreExcludedIds,
        });

        if (restoreConflict.hasConflict) {
          const roomName = lesson.classroom?.name || "المحددة";
          const conflictClass = restoreConflict.conflictingLesson?.className;
          const suffix = conflictClass ? ` (${conflictClass})` : "";
          return {
            success: false,
            error: true,
            message: `Impossible de rétablir la présence : la salle "${roomName}" a été réservée pour une autre séance à cet horaire${suffix} / لا يمكن إلغاء غياب الأستاذ: تم حجز القاعة "${roomName}" لحصة أخرى في هذا الوقت${suffix}.`,
          };
        }
      }
    }

    const updated = await prisma.lesson.update({
      where: { id: targetLessonId },
      data: { isTeacherAbsent: input.isTeacherAbsent },
      select: { id: true, isTeacherAbsent: true },
    });

    const adminId = session.userId || session.rawRole || "admin";
    await prisma.auditLog.create({
      data: {
        action: input.isTeacherAbsent ? "TEACHER_ABSENCE_MARKED" : "TEACHER_ABSENCE_UNMARKED",
        entityType: "Lesson",
        entityId: String(targetLessonId),
        branchId: lesson.branchId,
        userId: adminId,
        userName: adminId,
        details: JSON.stringify({
          lessonId: targetLessonId,
          teacherId: lesson.teacherId,
          classId: lesson.classId,
          isTeacherAbsent: input.isTeacherAbsent,
          dateStr: input.dateStr,
          timestamp: new Date().toISOString(),
        }),
      },
    });

    if (Boolean(lesson.isTeacherAbsent) !== Boolean(input.isTeacherAbsent)) {
      await handleTeacherAbsentWhatsAppTrigger({
        lessonId: targetLessonId,
        isTeacherAbsent: input.isTeacherAbsent,
        adminId,
      });
    }

    safeRevalidatePath("/list/lessons");
    safeRevalidatePath("/list/whatsapp-queue");
    safeRevalidatePath("/list/attendance");
    safeRevalidatePath(`/list/attendance/take/${targetLessonId}`);
    const affectedClassIds = new Set<number>();
    if (lesson.classId) affectedClassIds.add(lesson.classId);
    if (lesson.lessonGroups) {
      for (const lg of lesson.lessonGroups) {
        affectedClassIds.add(lg.classId);
      }
    }
    for (const cId of affectedClassIds) {
      safeRevalidatePath(`/list/attendance/class/${cId}`);
      safeRevalidatePath(`/list/payments/class/${cId}`);
      safeRevalidatePath(`/list/formations/${cId}`);
    }
    if (affectedClassIds.size > 0) {
      safeRevalidatePath("/list/formations");
    }
    safeRevalidatePath("/list/students");
    safeRevalidatePath(`/list/teachers/${lesson.teacherId}`);
    safeRevalidatePath("/list/finance");
    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/admin");

    return {
      success: true,
      error: false,
      lessonId: targetLessonId,
      isTeacherAbsent: updated.isTeacherAbsent,
      message: input.isTeacherAbsent
        ? "Absence de l'enseignant enregistrée / تم تسجيل غياب الأستاذ بنجاح."
        : "Présence de l'enseignant rétablie / تم إلغاء تسجيل غياب الأستاذ بنجاح.",
    };
  } catch (err: any) {
    console.error("toggleTeacherLessonAbsenceAction error:", err);
    return {
      success: false,
      error: true,
      message: "Erreur lors de la modification du statut / خطأ أثناء تحديث حالة الأستاذ.",
    };
  }
};

// =================================================================
// ATTENDANCE ACTIONS
// =================================================================

export const saveAttendance = async (
  lessonId: number,
  currentState: CurrentState,
  data: FormData
) => {
  // Extract all the attendance entries from the form data
  const attendanceEntries = Array.from(data.entries()).filter(([key]) =>
    key.startsWith("attendance[")
  );

  const isAutoSave = data.get("isAutoSave") === "true";

  // Validate that all NOT_DEFINED entries have a non-empty justification (during manual submission)
  if (!isAutoSave) {
    for (const [key, value] of attendanceEntries) {
      if (value === "NOT_DEFINED") {
        const studentId = key.substring(key.indexOf("[") + 1, key.indexOf("]"));
        const justification = (data.get(`justification[${studentId}]`) as string)?.trim();
        if (!justification) {
          return {
            success: false,
            error: true,
            message: "La justification est obligatoire pour le statut non défini / تبرير الغياب إلزامي لكل تلميذ محدد كغير محدد.",
          };
        }
      }
    }
  }

  try {
    const session = await getAuthSession();
    const adminId = session.userId || session.rawRole || "admin";

    const lessonInfo = await prisma.lesson.findUnique({
      where: { id: lessonId },
      select: {
        branchId: true,
        classroomId: true,
        teacherId: true,
        classId: true,
        startsAt: true,
        endsAt: true,
        isFree: true,
        isTeacherAbsent: true,
        classroom: { select: { branchId: true } },
        lessonGroups: { select: { classId: true } },
      },
    });

    if (!lessonInfo) {
      return { success: false, error: true, message: "Séance introuvable / الحصة غير موجودة." };
    }

    const attendanceBranchId = lessonInfo.branchId || lessonInfo.classroom?.branchId;
    const isTeacherOfLesson = session.rawRole === "teacher" && lessonInfo.teacherId === session.userId;
    const hasBranchPermission =
      session.isOwner ||
      isTeacherOfLesson ||
      canUserAccessBranch(session.rawRole, session.branchIds, attendanceBranchId);

    if (!hasBranchPermission) {
      return {
        success: false,
        error: true,
        message: "Accès non autorisé pour ce siège / غير مصرح لك بتسجيل الحضور لهذا الفرع.",
      };
    }

    // Resolve all active enrolled students in this lesson's class and any combined groups
    const targetClassIds = [
      ...(lessonInfo.classId ? [lessonInfo.classId] : []),
      ...(lessonInfo.lessonGroups?.map((lg: any) => lg.classId) || []),
    ].filter(Boolean);

    const activeEnrollments = targetClassIds.length > 0
      ? await prisma.enrollment.findMany({
          where: {
            classId: { in: targetClassIds },
            status: "ACTIVE",
          },
          select: { studentId: true, classId: true, enrolledAt: true },
        })
      : [];
    const lessonEndsAtMs = lessonInfo.endsAt ? new Date(lessonInfo.endsAt).getTime() : NaN;
    const eligibleActiveEnrollments = Number.isFinite(lessonEndsAtMs)
      ? activeEnrollments.filter(
          (e) => !e.enrolledAt || new Date(e.enrolledAt).getTime() <= lessonEndsAtMs
        )
      : activeEnrollments;
    const allActiveStudentIds = Array.from(new Set(eligibleActiveEnrollments.map((e) => e.studentId)));

    if (attendanceEntries.length === 0 && allActiveStudentIds.length === 0) {
      return { success: false, error: true, message: "Aucune donnée de présence fournie / لم يتم تقديم أي بيانات حضور." };
    }

    const syncAffectedDestClassIds = new Set<number>();
    const blockedSuspendedStudentIds = new Set<string>();
    const suspensionAlerts: Array<{
      studentId: string;
      studentName: string;
      className: string;
      blocked: boolean;
      debtBreakdown: SuspensionDebtBreakdown;
    }> = [];

    // Before writing PRESENT rows, verify any SUSPENDED student submitted as PRESENT has no unsettled old debt
    if (lessonInfo?.classId) {
      const submittedPresentIds = attendanceEntries
        .filter(([, val]) => val === "PRESENT")
        .map(([key]) => key.substring(key.indexOf("[") + 1, key.indexOf("]")));

      if (submittedPresentIds.length > 0 && targetClassIds.length > 0) {
        const suspendedEnrollments = await prisma.enrollment.findMany({
          where: {
            studentId: { in: submittedPresentIds },
            classId: { in: targetClassIds },
            status: "SUSPENDED",
          },
          select: { id: true, studentId: true, classId: true },
        });
        for (const enr of suspendedEnrollments) {
          const unsuspendRes = await unsuspendEnrollmentWithDebtClearance(prisma, {
            studentId: enr.studentId,
            classId: enr.classId,
            enrollmentId: enr.id,
            trigger: "ATTENDANCE",
            actorId: adminId,
            actorName: adminId,
            excludeLessonIds: [lessonId],
            referenceDate: new Date(),
          });
          if (unsuspendRes.blockedByDebt && unsuspendRes.debtBreakdown) {
            blockedSuspendedStudentIds.add(enr.studentId);
            suspensionAlerts.push({
              studentId: enr.studentId,
              studentName: unsuspendRes.studentName || enr.studentId,
              className: unsuspendRes.className || "",
              blocked: true,
              debtBreakdown: unsuspendRes.debtBreakdown,
            });
          } else if (
            unsuspendRes.success &&
            unsuspendRes.debtBreakdown &&
            unsuspendRes.debtBreakdown.paidContinuedAbsenceLessons.length > 0
          ) {
            suspensionAlerts.push({
              studentId: enr.studentId,
              studentName: unsuspendRes.studentName || enr.studentId,
              className: unsuspendRes.className || "",
              blocked: false,
              debtBreakdown: unsuspendRes.debtBreakdown,
            });
          }
        }
      }
    }

    await prisma.$transaction(
      async (tx) => {
        const existingRecords = await tx.attendance.findMany({
          where: { lessonId },
          select: { id: true, studentId: true, status: true, justification: true, isRevisionVisitor: true },
        });

        const recordsMap = new Map(existingRecords.map((r) => [r.studentId, r]));

        const toCreate: Array<{
          lessonId: number;
          studentId: string;
          status: string;
          justification: string | null;
        }> = [];

        const toUpdate: Array<{
          id: number;
          status: string;
          justification: string | null;
        }> = [];

        const statusChangedFromAbsentStudentIds: string[] = [];

        const visitorRecords = await tx.catchUpAttendance.findMany({
          where: { catchUpLessonId: lessonId },
          select: {
            studentId: true,
            missedLesson: {
              select: {
                classId: true,
                lessonGroups: { select: { classId: true } },
              },
            },
            student: {
              select: {
                enrollments: {
                  where: { status: { in: ["ACTIVE", "SUSPENDED"] } },
                  select: { classId: true },
                },
              },
            },
          },
        });
        const targetClassIdSet = new Set<number>(targetClassIds);
        const externalVisitorStudentIds = new Set(
          visitorRecords
            .filter((v) => {
              const studentEnrolledClassIds = (v.student?.enrollments || []).map((e) => e.classId);
              if (studentEnrolledClassIds.length > 0) {
                return !studentEnrolledClassIds.some((cid) => targetClassIdSet.has(cid));
              }
              return !targetClassIdSet.has(v.missedLesson.classId);
            })
            .map((v) => v.studentId)
        );

        // Catch-up records where THIS lesson is the missed lesson
        const caughtUpElsewhereRecords = await tx.catchUpAttendance.findMany({
          where: { missedLessonId: lessonId },
          select: {
            studentId: true,
            catchUpLesson: { select: { class: { select: { name: true } } } },
          },
        });
        const caughtUpElsewhereMap = new Map(
          caughtUpElsewhereRecords.map((c) => [c.studentId, c.catchUpLesson?.class?.name || "فوج آخر"])
        );

        const processedStudentIds = new Set<string>();

        for (const [key, value] of attendanceEntries) {
          const studentId = key.substring(key.indexOf("[") + 1, key.indexOf("]"));
          processedStudentIds.add(studentId);
          if (externalVisitorStudentIds.has(studentId)) {
            // External catch-up visitors are tracked via CatchUpAttendance
            continue;
          }
          if (blockedSuspendedStudentIds.has(studentId) && value === "PRESENT") {
            // Blocked from marking PRESENT because suspended student still has unsettled old debt
            continue;
          }
          const existingRecord = recordsMap.get(studentId);
          if (existingRecord?.isRevisionVisitor) {
            // Revision visitors are managed via dedicated revision visitor actions
            continue;
          }
          let status = value === "PRESENT" ? "PRESENT" : value === "NOT_DEFINED" ? "NOT_DEFINED" : "ABSENT";
          let justification = status === "NOT_DEFINED" ? (data.get(`justification[${studentId}]`) as string)?.trim() || null : null;

          // If NOT_DEFINED lacks justification during auto-save, gracefully fallback to ABSENT so saving never fails
          if (status === "NOT_DEFINED" && !justification) {
            status = "ABSENT";
            justification = null;
          }

          // If the student has an active catch-up elsewhere for this missed lesson,
          // do NOT allow them to be marked PRESENT (prevents double billing and duplicate session counts).
          if (status === "PRESENT" && caughtUpElsewhereMap.has(studentId)) {
            status = "ABSENT";
            justification = `استدراك في ${caughtUpElsewhereMap.get(studentId)}`;
          }

          if (existingRecord) {
            if (existingRecord.status !== status || (existingRecord.justification || null) !== justification) {
              if (existingRecord.status === "ABSENT" && status !== "ABSENT") {
                statusChangedFromAbsentStudentIds.push(studentId);
              }
              toUpdate.push({
                id: existingRecord.id,
                status,
                justification,
              });
            }
          } else {
            toCreate.push({
              lessonId,
              studentId,
              status,
              justification,
            });
          }
        }

        // CRITICAL GUARANTEE: No enrolled student is EVER left non-recorded even if their attendance was not touched
        for (const studentId of allActiveStudentIds) {
          if (processedStudentIds.has(studentId) || externalVisitorStudentIds.has(studentId)) {
            continue;
          }
          const existingRecord = recordsMap.get(studentId);
          if (!existingRecord) {
            // Student was untouched and has no record -> record them as ABSENT (preserving catch-up note if caught up elsewhere)
            toCreate.push({
              lessonId,
              studentId,
              status: "ABSENT",
              justification: caughtUpElsewhereMap.has(studentId)
                ? `استدراك في ${caughtUpElsewhereMap.get(studentId)}`
                : null,
            });
          }
        }

        if (toCreate.length > 0) {
          await tx.attendance.createMany({
            data: toCreate,
            skipDuplicates: true,
          });
        }

        if (toUpdate.length > 0) {
          await Promise.all(
            toUpdate.map((item) =>
              tx.attendance.update({
                where: { id: item.id },
                data: {
                  status: item.status,
                  justification: item.justification,
                },
              })
            )
          );
        }

        if (statusChangedFromAbsentStudentIds.length > 0 && targetClassIds.length > 0) {
          const syncAdminId = session.userId || session.rawRole || "admin";
          for (const sid of statusChangedFromAbsentStudentIds) {
            const destIds = await syncOutgoingSameTeacherHeldTagsTx(tx, sid, targetClassIds, syncAdminId);
            for (const dId of destIds) syncAffectedDestClassIds.add(dId);
            await syncCreditResetOffsetOnAttendanceChangeTx(tx, sid, targetClassIds, syncAdminId);
          }
        }

      // Handle book distribution checkboxes (FIFO drop assignment per §2.11)
      const bookEntries = Array.from(data.entries()).filter(([key, val]) =>
        key.startsWith("bookDistribution[") && (val === "true" || val === "on" || val === "1")
      );

      for (const [key] of bookEntries) {
        const match = key.match(/^bookDistribution\[(.*?)\]\[(.*?)\]$/);
        if (match) {
          const studentId = match[1];
          const bookId = parseInt(match[2], 10);
          if (studentId && !isNaN(bookId)) {
            // Check if student already received a copy of this book
            const alreadyReceived = await tx.bookCopyDistribution.findFirst({
              where: {
                studentId,
                bookDrop: {
                  bookId,
                },
              },
            });

            if (!alreadyReceived) {
              // Find oldest BookDrop for this book that still has remaining capacity (FIFO by dropDate, id)
              const drops = await tx.bookDrop.findMany({
                where: { bookId },
                orderBy: [{ dropDate: "asc" }, { id: "asc" }],
                include: {
                  _count: {
                    select: { distributions: true },
                  },
                },
              });

              const availableDrop = drops.find((d) => d.quantity > d._count.distributions);
              if (availableDrop) {
                await tx.bookCopyDistribution.create({
                  data: {
                    bookDropId: availableDrop.id,
                    studentId,
                    distributedAt: new Date(),
                    distributedBy: adminId,
                  },
                });
              }

              // Also record into single source of truth BookReceipt (§7.20 / Phase 36)
              await tx.bookReceipt.upsert({
                where: {
                  studentId_bookId: {
                    studentId,
                    bookId,
                  },
                },
                update: {
                  receivedAt: new Date(),
                  receivedBy: adminId,
                },
                create: {
                  studentId,
                  bookId,
                  receivedAt: new Date(),
                  receivedBy: adminId,
                },
              });
            }
          }
        }
      }
    },
    {
      timeout: 30000,
      maxWait: 10000,
    }
  );

  // Auto-suspension and restoration logic (Rules 5 & 9)
  if (lessonInfo?.classId) {
    try {
      const absentStudentIds: string[] = [];

      for (const [key, value] of attendanceEntries) {
        const studentId = key.substring(key.indexOf("[") + 1, key.indexOf("]"));
        if (value === "ABSENT") absentStudentIds.push(studentId);
      }

      // Check for 4+ consecutive absences among absent students
      if (absentStudentIds.length > 0) {
        const [classLessons, allAttendances, allCatchUps, allVouchers, allEnrollments] = await Promise.all([
          prisma.lesson.findMany({
            where: { classId: lessonInfo.classId, isFree: false, isTeacherAbsent: false },
            select: { id: true, startsAt: true, isFree: true, isTeacherAbsent: true },
            orderBy: { startsAt: "asc" },
          }),
          prisma.attendance.findMany({
            where: {
              studentId: { in: absentStudentIds },
              isRevisionVisitor: false,
              lesson: { classId: lessonInfo.classId },
            },
            select: { studentId: true, lessonId: true, status: true },
          }),
          prisma.catchUpAttendance.findMany({
            where: {
              studentId: { in: absentStudentIds },
              missedLesson: { classId: lessonInfo.classId },
            },
            select: { studentId: true, missedLessonId: true },
          }),
          prisma.voucher.findMany({
            where: {
              studentId: { in: absentStudentIds },
              isVoided: false,
              isRefund: false,
              paymentType: { in: ["TUITION_4SESSION", "FORMATION"] },
              OR: [{ classId: lessonInfo.classId }, { classId: null }],
            },
            select: { studentId: true, amount: true },
          }),
          prisma.enrollment.findMany({
            where: {
              studentId: { in: absentStudentIds },
              classId: lessonInfo.classId,
            },
            select: {
              studentId: true,
              enrolledAt: true,
              payerStatus: true,
              discountType: true,
              discountValue: true,
              class: {
                select: {
                  pricePerCycle: true,
                  isFormation: true,
                  FormationLevel: { select: { lumpSumPrice: true } },
                },
              },
            },
          }),
        ]);

        const voucherStudentIds = new Set(
          allVouchers.filter((v) => Number(v.amount || 0) > 0).map((v) => v.studentId)
        );
        const enrollmentMap = new Map(allEnrollments.map((e) => [e.studentId, e]));

        const toSuspendStudentIds: string[] = [];
        for (const sid of absentStudentIds) {
          const sAtts = allAttendances.filter((a) => a.studentId === sid);
          const sCatchUps = allCatchUps.filter((c) => c.studentId === sid);
          const enrInfo = enrollmentMap.get(sid);
          const isZeroFeeDiscount =
            enrInfo?.payerStatus === "DISCOUNTED" &&
            computeStudentSessionFee({
              payerStatus: "DISCOUNTED",
              discountType: enrInfo.discountType,
              discountValue: enrInfo.discountValue,
              pricePerCycle: Number(
                enrInfo.class?.isFormation
                  ? enrInfo.class?.FormationLevel?.lumpSumPrice ?? enrInfo.class?.pricePerCycle ?? 0
                  : enrInfo.class?.pricePerCycle ?? 0
              ),
              isFormation: Boolean(enrInfo.class?.isFormation),
            }).studentCycleFee <= 0;
          const hasPaidCycle =
            voucherStudentIds.has(sid) ||
            enrInfo?.payerStatus === "NON_PAYER" ||
            isZeroFeeDiscount;

          const consecutive = computeStudentConsecutiveAbsences({
            lessons: classLessons,
            attendances: sAtts,
            catchUps: sCatchUps,
            hasPaidCycle,
            enrolledAt: enrInfo?.enrolledAt,
          });
          if (consecutive >= 4) {
            toSuspendStudentIds.push(sid);
          }
        }

        if (toSuspendStudentIds.length > 0) {
          await prisma.enrollment.updateMany({
            where: {
              studentId: { in: toSuspendStudentIds },
              classId: lessonInfo.classId,
              status: "ACTIVE",
            },
            data: { status: "SUSPENDED" },
          });
        }
      }
    } catch (autoErr) {
      console.warn("Auto-suspension evaluation error:", autoErr);
    }
  }

  // Revalidate the path to the dashboard, the main attendance page, this lesson's roster, and the class records table
  safeRevalidatePath("/admin");
  safeRevalidatePath("/list/attendance");
  safeRevalidatePath(`/list/attendance/take/${lessonId}`);
  const affectedClassIds = new Set<number>();
  if (lessonInfo?.classId) affectedClassIds.add(lessonInfo.classId);
  if (lessonInfo?.lessonGroups) {
    for (const lg of lessonInfo.lessonGroups) {
      affectedClassIds.add(lg.classId);
    }
  }
  for (const dId of syncAffectedDestClassIds) {
    affectedClassIds.add(dId);
  }
  for (const cId of affectedClassIds) {
    safeRevalidatePath(`/list/attendance/class/${cId}`);
    safeRevalidatePath(`/list/payments/class/${cId}`);
    safeRevalidatePath(`/list/formations/${cId}`);
  }
  if (syncAffectedDestClassIds.size > 0) {
    safeRevalidatePath("/list/payroll");
  }
  if (affectedClassIds.size > 0) {
    safeRevalidatePath("/list/formations");
  }
  safeRevalidatePath("/list/students");

  try {
    const absentStudentIds = attendanceEntries
      .filter(([_, v]) => v === "ABSENT")
      .map(([k]) => k.substring(k.indexOf("[") + 1, k.indexOf("]")));
    const presentStudentIds = attendanceEntries
      .filter(([k, v]) => {
        const sid = k.substring(k.indexOf("[") + 1, k.indexOf("]"));
        return v === "PRESENT" && !blockedSuspendedStudentIds.has(sid);
      })
      .map(([k]) => k.substring(k.indexOf("[") + 1, k.indexOf("]")));

    await handleAttendanceWhatsAppTrigger({
      lessonId,
      absentStudentIds,
      presentStudentIds,
      adminId,
    });

    const { startUtc: startOfTodayAlgiers } = getAlgiersDayBounds();
    const isLessonEligibleForInstantCreditZero =
      Boolean(attendanceBranchId) &&
      targetClassIds.length > 0 &&
      !lessonInfo.isFree &&
      !lessonInfo.isTeacherAbsent &&
      Boolean(lessonInfo.startsAt && lessonInfo.startsAt >= startOfTodayAlgiers);

    if (isLessonEligibleForInstantCreditZero && presentStudentIds.length > 0 && attendanceBranchId) {
      // Exclude revision visitors on this lesson (they pay per-session via REVISION_SESSION, not cycle credits)
      const revisionRows = await prisma.attendance.findMany({
        where: {
          lessonId,
          studentId: { in: presentStudentIds },
          isRevisionVisitor: true,
        },
        select: { studentId: true },
      });
      const revisionStudentIds = new Set(revisionRows.map((r) => r.studentId));

      // Map each present student to their actual active enrolled classId(s) in this lesson (supports merged lessonGroups)
      const studentClassPairs: Array<{ studentId: string; classId: number }> = [];
      const seenPairKeys = new Set<string>();
      for (const sId of presentStudentIds) {
        if (revisionStudentIds.has(sId)) continue;
        const matchingEnrs = activeEnrollments.filter((e) => e.studentId === sId);
        const classIdsForStudent =
          matchingEnrs.length > 0
            ? matchingEnrs.map((e) => e.classId)
            : lessonInfo.classId
            ? [lessonInfo.classId]
            : [];
        for (const cId of classIdsForStudent) {
          const key = whatsappCreditKey(sId, cId);
          if (!seenPairKeys.has(key)) {
            seenPairKeys.add(key);
            studentClassPairs.push({ studentId: sId, classId: cId });
          }
        }
      }

      if (studentClassPairs.length > 0) {
        const creditEvalMap = await evaluateStudentsWhatsAppCreditBatch(studentClassPairs);
        for (const pair of studentClassPairs) {
          const creditEval = creditEvalMap.get(whatsappCreditKey(pair.studentId, pair.classId));
          if (creditEval?.status === "ZERO_OR_NEGATIVE") {
            await handleCreditZeroInstantTrigger({
              studentId: pair.studentId,
              classId: pair.classId,
              branchId: attendanceBranchId,
              adminId,
              preEvaluatedCredit: creditEval,
            });
          }
        }
      }
    }

    // If any students were marked NOT_DEFINED (excused), revoke any pending credit alerts if credit was restored
    const excusedStudentIds = attendanceEntries
      .filter(([_, v]) => v === "NOT_DEFINED")
      .map(([k]) => k.substring(k.indexOf("[") + 1, k.indexOf("]")));
    for (const sId of excusedStudentIds) {
      await revokeSettledCreditNotificationsForStudent(sId);
    }
  } catch (waErr) {
    console.error("[WA Trigger] Attendance save trigger failed:", waErr);
  }

  return {
    success: true,
    error: false,
    message: "Présences et distribution des livres enregistrées avec succès / تم حفظ بيانات الحضور وتوزيع الكتب بنجاح.",
    ...(suspensionAlerts.length > 0 ? { suspensionAlerts } : {}),
  };

  } catch (err: any) {
    console.error("saveAttendance error:", err);
    return { success: false, error: true, message: "Échec de l'enregistrement des présences / فشل في حفظ بيانات الحضور." };
  }
};

/**
 * Automatically finalize and save attendance when a lesson is up (endsAt <= now).
 * Guarantees that EVERY active enrolled student has an attendance record (no student is left unrecorded).
 * Preserves existing records (such as biometric scans or manual marks).
 */
export const autoSaveLessonAttendanceAction = async (lessonId: number): Promise<{
  success: boolean;
  error?: boolean;
  message: string;
  savedCount?: number;
  skipped?: boolean;
}> => {
  try {
    const lessonInfo = await prisma.lesson.findUnique({
      where: { id: lessonId },
      select: {
        id: true,
        branchId: true,
        classroomId: true,
        teacherId: true,
        classId: true,
        startsAt: true,
        endsAt: true,
        isTeacherAbsent: true,
        class: {
          select: {
            isCompleted: true,
            completedAt: true,
            isPaused: true,
            pausedAt: true,
          },
        },
        classroom: { select: { branchId: true } },
        lessonGroups: { select: { classId: true } },
      },
    });

    if (!lessonInfo) {
      return { success: false, error: true, message: "Séance introuvable / الحصة غير موجودة." };
    }

    // Teacher absent lessons preserve credit and are not recorded as unexcused student absences
    if (lessonInfo.isTeacherAbsent) {
      return { success: true, error: false, message: "Séance avec professeur absent ignorée", skipped: true };
    }

    // Closed/paused groups: never auto-mark students as absent for lessons ending after the group was closed/paused
    if (!isLessonVisibleForClassStatus(lessonInfo.endsAt, lessonInfo.class)) {
      return {
        success: true,
        error: false,
        message: "Séance d'un groupe fermé / en pause ignorée",
        skipped: true,
      };
    }

    const targetClassIds = [
      ...(lessonInfo.classId ? [lessonInfo.classId] : []),
      ...(lessonInfo.lessonGroups?.map((lg: any) => lg.classId) || []),
    ].filter(Boolean);

    if (targetClassIds.length === 0) {
      return { success: true, error: false, message: "Aucun groupe associé", savedCount: 0 };
    }

    const activeEnrollments = await prisma.enrollment.findMany({
      where: {
        classId: { in: targetClassIds },
        status: "ACTIVE",
      },
      select: { studentId: true, classId: true, enrolledAt: true },
    });

    if (activeEnrollments.length === 0) {
      return { success: true, error: false, message: "Aucun élève actif", savedCount: 0 };
    }

    // Never backfill ABSENT on historical lessons that ended before the student enrolled in the group
    const lessonEndsAtMs = lessonInfo.endsAt ? new Date(lessonInfo.endsAt).getTime() : NaN;
    const eligibleEnrollments = Number.isFinite(lessonEndsAtMs)
      ? activeEnrollments.filter(
          (e) => !e.enrolledAt || new Date(e.enrolledAt).getTime() <= lessonEndsAtMs
        )
      : activeEnrollments;

    if (eligibleEnrollments.length === 0) {
      return { success: true, error: false, message: "Aucun élève inscrit avant la fin de la séance", savedCount: 0 };
    }

    const activeStudentIds = Array.from(new Set(eligibleEnrollments.map((e) => e.studentId)));

    const existingRecords = await prisma.attendance.findMany({
      where: { lessonId },
      select: { studentId: true, status: true },
    });
    const existingRecordedStudentIds = new Set(existingRecords.map((r) => r.studentId));

    const rawUnrecordedStudentIds = activeStudentIds.filter((sid) => !existingRecordedStudentIds.has(sid));

    if (rawUnrecordedStudentIds.length === 0) {
      return { success: true, error: false, message: "Tous les élèves sont déjà enregistrés", savedCount: 0 };
    }

    // Respect explicit admin deletions (deleteSingleAttendanceAction) so background auto-save
    // never resurrects an attendance row that an admin intentionally deleted.
    const explicitlyDeletedLogs = await prisma.auditLog.findMany({
      where: {
        entityType: "Attendance",
        action: "ATTENDANCE_DELETED",
        entityId: { in: rawUnrecordedStudentIds.map((sid) => `${lessonId}_${sid}`) },
      },
      select: { entityId: true },
    });
    const explicitlyDeletedSet = new Set(explicitlyDeletedLogs.map((l) => l.entityId));
    const unrecordedStudentIds = rawUnrecordedStudentIds.filter(
      (sid) => !explicitlyDeletedSet.has(`${lessonId}_${sid}`)
    );

    if (unrecordedStudentIds.length === 0) {
      return { success: true, error: false, message: "Tous les élèves sont déjà enregistrés", savedCount: 0 };
    }

    const caughtUpElsewhereRecords = await prisma.catchUpAttendance.findMany({
      where: { missedLessonId: lessonId, studentId: { in: unrecordedStudentIds } },
      select: {
        studentId: true,
        catchUpLesson: { select: { class: { select: { name: true } } } },
      },
    });
    const caughtUpElsewhereMap = new Map(
      caughtUpElsewhereRecords.map((c) => [c.studentId, c.catchUpLesson?.class?.name || "فوج آخر"])
    );

    const toCreate = unrecordedStudentIds.map((studentId) => ({
      lessonId,
      studentId,
      status: "ABSENT",
      justification: caughtUpElsewhereMap.has(studentId)
        ? `استدراك في ${caughtUpElsewhereMap.get(studentId)}`
        : null,
    }));

    await prisma.attendance.createMany({
      data: toCreate,
      skipDuplicates: true,
    });

    // Check for 4+ consecutive absences for auto-suspension
    try {
      if (lessonInfo.classId && toCreate.length > 0) {
        const absentStudentIds = toCreate.map((c) => c.studentId);
        const [classLessons, allAttendances, allCatchUps, allVouchers, allEnrollments] = await Promise.all([
          prisma.lesson.findMany({
            where: { classId: lessonInfo.classId, isFree: false, isTeacherAbsent: false },
            select: { id: true, startsAt: true, isFree: true, isTeacherAbsent: true },
            orderBy: { startsAt: "asc" },
          }),
          prisma.attendance.findMany({
            where: {
              studentId: { in: absentStudentIds },
              isRevisionVisitor: false,
              lesson: { classId: lessonInfo.classId },
            },
            select: { studentId: true, lessonId: true, status: true },
          }),
          prisma.catchUpAttendance.findMany({
            where: {
              studentId: { in: absentStudentIds },
              missedLesson: { classId: lessonInfo.classId },
            },
            select: { studentId: true, missedLessonId: true },
          }),
          prisma.voucher.findMany({
            where: {
              studentId: { in: absentStudentIds },
              isVoided: false,
              isRefund: false,
              paymentType: { in: ["TUITION_4SESSION", "FORMATION"] },
              OR: [{ classId: lessonInfo.classId }, { classId: null }],
            },
            select: { studentId: true, amount: true },
          }),
          prisma.enrollment.findMany({
            where: {
              studentId: { in: absentStudentIds },
              classId: lessonInfo.classId,
            },
            select: {
              studentId: true,
              enrolledAt: true,
              payerStatus: true,
              discountType: true,
              discountValue: true,
              class: {
                select: {
                  pricePerCycle: true,
                  isFormation: true,
                  FormationLevel: { select: { lumpSumPrice: true } },
                },
              },
            },
          }),
        ]);

        const voucherStudentIds = new Set(
          allVouchers.filter((v) => Number(v.amount || 0) > 0).map((v) => v.studentId)
        );
        const enrollmentMap = new Map(allEnrollments.map((e) => [e.studentId, e]));

        const toSuspendStudentIds: string[] = [];
        for (const sid of absentStudentIds) {
          const sAtts = allAttendances.filter((a) => a.studentId === sid);
          const sCatchUps = allCatchUps.filter((c) => c.studentId === sid);
          const enrInfo = enrollmentMap.get(sid);
          const isZeroFeeDiscount =
            enrInfo?.payerStatus === "DISCOUNTED" &&
            computeStudentSessionFee({
              payerStatus: "DISCOUNTED",
              discountType: enrInfo.discountType,
              discountValue: enrInfo.discountValue,
              pricePerCycle: Number(
                enrInfo.class?.isFormation
                  ? enrInfo.class?.FormationLevel?.lumpSumPrice ?? enrInfo.class?.pricePerCycle ?? 0
                  : enrInfo.class?.pricePerCycle ?? 0
              ),
              isFormation: Boolean(enrInfo.class?.isFormation),
            }).studentCycleFee <= 0;
          const hasPaidCycle =
            voucherStudentIds.has(sid) ||
            enrInfo?.payerStatus === "NON_PAYER" ||
            isZeroFeeDiscount;

          const consecutive = computeStudentConsecutiveAbsences({
            lessons: classLessons,
            attendances: sAtts,
            catchUps: sCatchUps,
            hasPaidCycle,
            enrolledAt: enrInfo?.enrolledAt,
          });
          if (consecutive >= 4) {
            toSuspendStudentIds.push(sid);
          }
        }

        if (toSuspendStudentIds.length > 0) {
          await prisma.enrollment.updateMany({
            where: {
              studentId: { in: toSuspendStudentIds },
              classId: lessonInfo.classId,
              status: "ACTIVE",
            },
            data: { status: "SUSPENDED" },
          });
        }
      }
    } catch (suspErr) {
      console.warn("Auto-suspension check error in autoSaveLessonAttendanceAction:", suspErr);
    }

    // Revalidate affected routes
    safeRevalidatePath("/admin");
    safeRevalidatePath("/list/attendance");
    safeRevalidatePath(`/list/attendance/take/${lessonId}`);
    for (const cId of targetClassIds) {
      safeRevalidatePath(`/list/attendance/class/${cId}`);
      safeRevalidatePath(`/list/payments/class/${cId}`);
      safeRevalidatePath(`/list/formations/${cId}`);
    }

    return {
      success: true,
      error: false,
      message: `${toCreate.length} présences enregistrées automatiquement pour la séance #${lessonId}`,
      savedCount: toCreate.length,
    };
  } catch (err: any) {
    console.error("autoSaveLessonAttendanceAction error:", err);
    return {
      success: false,
      error: true,
      message: err?.message || "Erreur lors de l'enregistrement automatique des présences",
    };
  }
};

/**
 * Sweeps all ended lessons (endsAt <= now) and ensures attendance is saved automatically.
 * Ensures no student in any ended lesson is left non-recorded even if their attendance was not touched.
 */
export const autoSaveEndedLessonsAction = async (branchId?: number): Promise<{
  success: boolean;
  error?: boolean;
  message?: string;
  totalSaved: number;
  processedLessonIds: number[];
  checkedCount: number;
}> => {
  try {
    const now = new Date();
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

    // Single indexed SQL query returning ONLY ended lessons from the last 7 days
    // that actually have at least one ACTIVE enrolled student without an Attendance row.
    // Eliminates 300-900 redundant sequential queries per minute when lessons are already finalized.
    const branchClause = branchId
      ? Prisma.sql`AND l."branchId" = ${branchId}`
      : Prisma.empty;

    const pendingEndedLessons = await prisma.$queryRaw<Array<{ id: number }>>`
      SELECT l.id
      FROM "Lesson" l
      INNER JOIN "Class" c ON c.id = l."classId"
      WHERE l."endsAt" <= ${now}
        AND l."endsAt" >= ${sevenDaysAgo}
        AND l."isTeacherAbsent" = false
        AND c."isCompleted" = false
        AND c."isPaused" = false
        ${branchClause}
        AND EXISTS (
          SELECT 1
          FROM "Enrollment" e
          WHERE e.status = 'ACTIVE'
            AND e."enrolledAt" <= l."endsAt"
            AND (
              e."classId" = l."classId"
              OR EXISTS (
                SELECT 1
                FROM "LessonGroup" lg
                WHERE lg."lessonId" = l.id
                  AND lg."classId" = e."classId"
              )
            )
            AND NOT EXISTS (
              SELECT 1
              FROM "Attendance" a
              WHERE a."lessonId" = l.id
                AND a."studentId" = e."studentId"
            )
            AND NOT EXISTS (
              SELECT 1
              FROM "AuditLog" al
              WHERE al."entityType" = 'Attendance'
                AND al.action = 'ATTENDANCE_DELETED'
                AND al."entityId" = (l.id::text || '_' || e."studentId")
            )
        )
      ORDER BY l."startsAt" DESC
    `;

    let totalSaved = 0;
    const processedLessonIds: number[] = [];

    for (const l of pendingEndedLessons) {
      const res = await autoSaveLessonAttendanceAction(l.id);
      if (res.success && res.savedCount && res.savedCount > 0) {
        totalSaved += res.savedCount;
        processedLessonIds.push(l.id);
      }
    }

    return {
      success: true,
      error: false,
      totalSaved,
      processedLessonIds,
      checkedCount: pendingEndedLessons.length,
    };
  } catch (err: any) {
    console.error("autoSaveEndedLessonsAction error:", err);
    return {
      success: false,
      error: true,
      message: err?.message || "Erreur lors de la finalisation automatique des séances terminées",
      totalSaved: 0,
      processedLessonIds: [],
      checkedCount: 0,
    };
  }
};

/**
 * Optimistic single attendance toggling with immediate DB write (§7.21).
 */
export const markSingleAttendanceAction = async (input: {
  lessonId: number;
  studentId: string;
  status: "PRESENT" | "ABSENT" | "NOT_DEFINED";
  justification?: string | null;
}) => {
  try {
    const session = await getAuthSession();
    if (!session.userId && !session.rawRole) {
      return { success: false, error: true, message: "Non autorisé / غير مصرح" };
    }

    const lessonInfo = await prisma.lesson.findUnique({
      where: { id: input.lessonId },
      select: {
        branchId: true,
        classroomId: true,
        teacherId: true,
        classId: true,
        startsAt: true,
        isFree: true,
        isTeacherAbsent: true,
        classroom: { select: { branchId: true } },
        lessonGroups: { select: { classId: true } },
      },
    });

    if (!lessonInfo) {
      return { success: false, error: true, message: "Séance introuvable / الحصة غير موجودة." };
    }

    const attendanceBranchId = lessonInfo.branchId || lessonInfo.classroom?.branchId;
    const isTeacherOfLesson = session.rawRole === "teacher" && lessonInfo.teacherId === session.userId;
    const hasBranchPermission =
      session.isOwner ||
      isTeacherOfLesson ||
      canUserAccessBranch(session.rawRole, session.branchIds, attendanceBranchId);

    if (!hasBranchPermission) {
      return {
        success: false,
        error: true,
        message: "Accès non autorisé pour ce siège / غير مصرح لك بتسجيل الحضور لهذا الفرع.",
      };
    }

    if (input.status === "NOT_DEFINED" && !input.justification?.trim()) {
      return {
        success: false,
        error: true,
        message: "La justification est obligatoire pour le statut non défini / تبرير الغياب إلزامي لكل تلميذ محدد كغير محدد.",
      };
    }

    // Guard against marking a student PRESENT when they already have an active CatchUpAttendance for this missed lesson
    if (input.status === "PRESENT") {
      const activeCatchUp = await prisma.catchUpAttendance.findFirst({
        where: {
          missedLessonId: input.lessonId,
          studentId: input.studentId,
        },
        include: {
          catchUpLesson: {
            include: { class: { select: { name: true } } },
          },
        },
      });

      if (activeCatchUp) {
        const hostGroup = activeCatchUp.catchUpLesson?.class?.name || "فوج آخر";
        return {
          success: false,
          error: true,
          message: `لا يمكن تسجيل التلميذ كحاضر لأنه مسجل في استدراك في (${hostGroup}) لهذه الحصة. يرجى إلغاء الاستدراك أولاً إذا كان التلميذ حاضراً هنا فعلياً.`,
        };
      }
    }

    const adminId = session.userId || session.rawRole || "admin";
    const markSourceClassIds = Array.from(
      new Set([
        ...(lessonInfo?.classId ? [lessonInfo.classId] : []),
        ...(lessonInfo?.lessonGroups?.map((lg: any) => lg.classId) || []),
      ])
    );
    let syncDestClassIds: number[] = [];
    const suspensionAlerts: Array<{
      studentId: string;
      studentName: string;
      className: string;
      blocked: boolean;
      debtBreakdown: SuspensionDebtBreakdown;
    }> = [];

    // Before writing PRESENT, check if student has any SUSPENDED enrollment in this lesson's class(es)
    if (input.status === "PRESENT" && markSourceClassIds.length > 0) {
      const suspendedEnrollments = await prisma.enrollment.findMany({
        where: {
          studentId: input.studentId,
          classId: { in: markSourceClassIds },
          status: "SUSPENDED",
        },
        select: { id: true, studentId: true, classId: true },
      });
      for (const enr of suspendedEnrollments) {
        const unsuspendRes = await unsuspendEnrollmentWithDebtClearance(prisma, {
          studentId: enr.studentId,
          classId: enr.classId,
          enrollmentId: enr.id,
          trigger: "ATTENDANCE",
          actorId: adminId,
          actorName: adminId,
          excludeLessonIds: [input.lessonId],
          referenceDate: new Date(),
        });
        if (unsuspendRes.blockedByDebt && unsuspendRes.debtBreakdown) {
          return {
            success: false,
            error: true,
            blockedByDebt: true,
            message:
              unsuspendRes.message ||
              "Réactivation bloquée : dettes antérieures à régler d'abord / لا يمكن إلغاء التعليق لوجود ديون قديمة",
            suspensionAlerts: [
              {
                studentId: enr.studentId,
                studentName: unsuspendRes.studentName || enr.studentId,
                className: unsuspendRes.className || "",
                blocked: true,
                debtBreakdown: unsuspendRes.debtBreakdown,
              },
            ],
          };
        }
        if (
          unsuspendRes.success &&
          unsuspendRes.debtBreakdown &&
          unsuspendRes.debtBreakdown.paidContinuedAbsenceLessons.length > 0
        ) {
          suspensionAlerts.push({
            studentId: enr.studentId,
            studentName: unsuspendRes.studentName || enr.studentId,
            className: unsuspendRes.className || "",
            blocked: false,
            debtBreakdown: unsuspendRes.debtBreakdown,
          });
        }
      }
    }

    await prisma.$transaction(async (tx) => {
      await tx.attendance.upsert({
        where: {
          studentId_lessonId: {
            studentId: input.studentId,
            lessonId: input.lessonId,
          },
        },
        update: {
          status: input.status,
          justification: input.justification?.trim() || null,
        },
        create: {
          lessonId: input.lessonId,
          studentId: input.studentId,
          status: input.status,
          justification: input.justification?.trim() || null,
        },
      });

      await tx.auditLog.create({
        data: {
          action: "ATTENDANCE_MARKED",
          entityType: "Attendance",
          entityId: `${input.lessonId}_${input.studentId}`,
          userId: adminId,
          userName: adminId,
          details: JSON.stringify({
            lessonId: input.lessonId,
            studentId: input.studentId,
            status: input.status,
            adminId,
            timestamp: new Date().toISOString(),
          }),
        },
      });

      if (input.status !== "ABSENT" && markSourceClassIds.length > 0) {
        syncDestClassIds = await syncOutgoingSameTeacherHeldTagsTx(
          tx,
          input.studentId,
          markSourceClassIds,
          adminId
        );
        await syncCreditResetOffsetOnAttendanceChangeTx(
          tx,
          input.studentId,
          markSourceClassIds,
          adminId
        );
      }
    });

    try {
      await handleAttendanceWhatsAppTrigger({
        lessonId: input.lessonId,
        absentStudentIds: input.status === "ABSENT" ? [input.studentId] : [],
        presentStudentIds: input.status === "PRESENT" ? [input.studentId] : [],
        adminId,
      });

      const { startUtc: startOfTodayAlgiers } = getAlgiersDayBounds();
      if (
        input.status === "PRESENT" &&
        attendanceBranchId &&
        markSourceClassIds.length > 0 &&
        !lessonInfo.isFree &&
        !lessonInfo.isTeacherAbsent &&
        lessonInfo.startsAt >= startOfTodayAlgiers
      ) {
        const attRow = await prisma.attendance.findUnique({
          where: {
            studentId_lessonId: {
              studentId: input.studentId,
              lessonId: input.lessonId,
            },
          },
          select: { isRevisionVisitor: true },
        });
        if (!attRow?.isRevisionVisitor) {
          const activeEnrForLesson = await prisma.enrollment.findFirst({
            where: {
              studentId: input.studentId,
              classId: { in: markSourceClassIds },
              status: "ACTIVE",
            },
            select: { classId: true },
          });
          const resolvedClassId = activeEnrForLesson?.classId ?? lessonInfo.classId;
          if (resolvedClassId) {
            const creditEval = await evaluateStudentWhatsAppCredit(
              input.studentId,
              resolvedClassId
            );
            if (creditEval.status === "ZERO_OR_NEGATIVE") {
              await handleCreditZeroInstantTrigger({
                studentId: input.studentId,
                classId: resolvedClassId,
                branchId: attendanceBranchId,
                adminId,
                preEvaluatedCredit: creditEval,
              });
            }
          }
        }
      } else if (input.status === "NOT_DEFINED") {
        await revokeSettledCreditNotificationsForStudent(input.studentId);
      }
    } catch (waErr) {
      console.error("[WA Trigger] Single attendance trigger failed:", waErr);
    }

    if (lessonInfo?.classId) {
      try {
        const targetClassIds = [
          ...(lessonInfo.classId ? [lessonInfo.classId] : []),
          ...(lessonInfo.lessonGroups?.map((lg: any) => lg.classId) || []),
        ];
        if (input.status === "NOT_DEFINED") {
          // If student was SUSPENDED and the absence was justified, restore ACTIVE if consecutive unexcused absences are now < 4
          const [classLessons, studentAtts, studentCatchUps] = await Promise.all([
            prisma.lesson.findMany({
              where: { classId: lessonInfo.classId, isFree: false, isTeacherAbsent: false },
              select: { id: true, startsAt: true, isFree: true, isTeacherAbsent: true },
              orderBy: { startsAt: "asc" },
            }),
            prisma.attendance.findMany({
              where: {
                studentId: input.studentId,
                isRevisionVisitor: false,
                lesson: { classId: lessonInfo.classId },
              },
              select: { lessonId: true, status: true },
            }),
            prisma.catchUpAttendance.findMany({
              where: {
                studentId: input.studentId,
                missedLesson: { classId: lessonInfo.classId },
              },
              select: { missedLessonId: true },
            }),
          ]);

          const consecutiveAbsences = computeStudentConsecutiveAbsences({
            lessons: classLessons,
            attendances: studentAtts,
            catchUps: studentCatchUps,
          });

          if (consecutiveAbsences < 4) {
            const suspendedEnrollments = await prisma.enrollment.findMany({
              where: {
                studentId: input.studentId,
                classId: { in: targetClassIds },
                status: "SUSPENDED",
              },
              select: { id: true, studentId: true, classId: true },
            });
            for (const enr of suspendedEnrollments) {
              const unsuspendRes = await unsuspendEnrollmentWithDebtClearance(prisma, {
                studentId: enr.studentId,
                classId: enr.classId,
                enrollmentId: enr.id,
                trigger: "ATTENDANCE",
                actorId: session.userId || "admin",
                actorName: session.userId || "Admin",
                excludeLessonIds: [input.lessonId],
                referenceDate: new Date(),
              });
              if (unsuspendRes.blockedByDebt && unsuspendRes.debtBreakdown) {
                suspensionAlerts.push({
                  studentId: enr.studentId,
                  studentName: unsuspendRes.studentName || enr.studentId,
                  className: unsuspendRes.className || "",
                  blocked: true,
                  debtBreakdown: unsuspendRes.debtBreakdown,
                });
              } else if (
                unsuspendRes.success &&
                unsuspendRes.debtBreakdown &&
                unsuspendRes.debtBreakdown.paidContinuedAbsenceLessons.length > 0
              ) {
                suspensionAlerts.push({
                  studentId: enr.studentId,
                  studentName: unsuspendRes.studentName || enr.studentId,
                  className: unsuspendRes.className || "",
                  blocked: false,
                  debtBreakdown: unsuspendRes.debtBreakdown,
                });
              }
            }
          }
        } else if (input.status === "ABSENT") {
          // Check for >= 4 consecutive absences (Rules 5 & 9)
          const [classLessons, studentAtts, studentCatchUps, studentVouchers, studentEnr] = await Promise.all([
            prisma.lesson.findMany({
              where: { classId: lessonInfo.classId, isFree: false, isTeacherAbsent: false },
              select: { id: true, startsAt: true, isFree: true, isTeacherAbsent: true },
              orderBy: { startsAt: "asc" },
            }),
            prisma.attendance.findMany({
              where: {
                studentId: input.studentId,
                isRevisionVisitor: false,
                lesson: { classId: lessonInfo.classId },
              },
              select: { lessonId: true, status: true },
            }),
            prisma.catchUpAttendance.findMany({
              where: {
                studentId: input.studentId,
                missedLesson: { classId: lessonInfo.classId },
              },
              select: { missedLessonId: true },
            }),
            prisma.voucher.findMany({
              where: {
                studentId: input.studentId,
                isVoided: false,
                isRefund: false,
                paymentType: { in: ["TUITION_4SESSION", "FORMATION"] },
                OR: [{ classId: lessonInfo.classId }, { classId: null }],
              },
              select: { amount: true },
            }),
            prisma.enrollment.findFirst({
              where: {
                studentId: input.studentId,
                classId: lessonInfo.classId,
              },
              select: {
                enrolledAt: true,
                payerStatus: true,
                discountType: true,
                discountValue: true,
                class: {
                  select: {
                    pricePerCycle: true,
                    isFormation: true,
                    FormationLevel: { select: { lumpSumPrice: true } },
                  },
                },
              },
            }),
          ]);

          const isZeroFeeDiscount =
            studentEnr?.payerStatus === "DISCOUNTED" &&
            computeStudentSessionFee({
              payerStatus: "DISCOUNTED",
              discountType: studentEnr.discountType,
              discountValue: studentEnr.discountValue,
              pricePerCycle: Number(
                studentEnr.class?.isFormation
                  ? studentEnr.class?.FormationLevel?.lumpSumPrice ?? studentEnr.class?.pricePerCycle ?? 0
                  : studentEnr.class?.pricePerCycle ?? 0
              ),
              isFormation: Boolean(studentEnr.class?.isFormation),
            }).studentCycleFee <= 0;

          const hasPaidCycle =
            studentVouchers.some((v) => Number(v.amount || 0) > 0) ||
            studentEnr?.payerStatus === "NON_PAYER" ||
            isZeroFeeDiscount;

          const consecutiveAbsences = computeStudentConsecutiveAbsences({
            lessons: classLessons,
            attendances: studentAtts,
            catchUps: studentCatchUps,
            hasPaidCycle,
            enrolledAt: studentEnr?.enrolledAt,
          });

          if (consecutiveAbsences >= 4) {
            await prisma.enrollment.updateMany({
              where: {
                studentId: input.studentId,
                classId: lessonInfo.classId,
                status: "ACTIVE",
              },
              data: { status: "SUSPENDED" },
            });
          }
        }
      } catch (autoErr) {
        console.warn("Auto-suspension evaluation error in markSingleAttendance:", autoErr);
      }
    }

    safeRevalidatePath("/admin");
    safeRevalidatePath("/list/attendance");
    const affectedClassIds = new Set<number>();
    if (lessonInfo?.classId) affectedClassIds.add(lessonInfo.classId);
    if (lessonInfo?.lessonGroups) {
      for (const lg of lessonInfo.lessonGroups) {
        affectedClassIds.add(lg.classId);
      }
    }
    for (const dId of syncDestClassIds) {
      affectedClassIds.add(dId);
    }
    for (const cId of affectedClassIds) {
      safeRevalidatePath(`/list/attendance/class/${cId}`);
      safeRevalidatePath(`/list/payments/class/${cId}`);
      safeRevalidatePath(`/list/formations/${cId}`);
    }
    if (syncDestClassIds.length > 0) {
      safeRevalidatePath("/list/payroll");
    }
    if (affectedClassIds.size > 0) {
      safeRevalidatePath("/list/formations");
    }
    safeRevalidatePath(`/list/students/${input.studentId}`);

    return {
      success: true,
      error: false,
      message:
        input.status === "PRESENT"
          ? "Présence marquée / تم تسجيل الحضور"
          : input.status === "ABSENT"
          ? "Absence marquée / تم تسجيل الغياب"
          : "Statut mis à jour / تم تحديث الحالة",
      ...(suspensionAlerts.length > 0 ? { suspensionAlerts } : {}),
    };
  } catch (err: any) {
    console.error("markSingleAttendanceAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Échec de l'enregistrement / فشل في حفظ الحضور",
    };
  }
};

/**
 * Re-synchronizes `[SAME_TEACHER_HELD:N]` tags on outgoing transfers from a student's
 * enrollment(s) whenever an attendance record on the source class is deleted or updated
 * away from `ABSENT` (e.g. excused as `NOT_DEFINED` or changed to `PRESENT`).
 *
 * Prevents double-charging the student when deleting/excusing a held absence frees a paid
 * slot on the source enrollment while the destination enrollment still holds a stale tag.
 */
async function syncOutgoingSameTeacherHeldTagsTx(
  tx: Prisma.TransactionClient,
  studentId: string,
  sourceClassIds: number[],
  adminId: string
): Promise<number[]> {
  if (!studentId || sourceClassIds.length === 0) return [];

  const enrollmentsWithHeldTransfers = await tx.enrollment.findMany({
    where: {
      studentId,
      classId: { in: sourceClassIds },
      transfersFrom: {
        some: {
          notes: { contains: "[SAME_TEACHER_HELD:" },
        },
      },
    },
    include: {
      student: {
        select: {
          id: true,
          payerStatus: true,
          enrollments: { select: { classId: true, status: true } },
        },
      },
      class: {
        include: {
          teacherClassRates: true,
          teacher: {
            include: {
              TeacherPayRate: { orderBy: { effectiveFrom: "desc" }, take: 1 },
            },
          },
        },
      },
      payerHistory: { orderBy: { effectiveFrom: "asc" } },
      transfersFrom: {
        include: {
          toEnrollment: { select: { id: true, classId: true } },
        },
        orderBy: [{ transferredAt: "desc" }, { id: "desc" }],
      },
      transfersTo: {
        include: {
          fromEnrollment: {
            include: { class: { select: { id: true, pricePerCycle: true } } },
          },
        },
      },
    },
  });

  if (enrollmentsWithHeldTransfers.length === 0) return [];

  const affectedDestClassIds = new Set<number>();

  for (const enr of enrollmentsWithHeldTransfers) {
    const currentTaggedTotal = extractSameTeacherHeldFromTransfers(enr.transfersFrom);
    if (currentTaggedTotal <= 0) continue;

    const [vouchers, rawLessons, catchUps] = await Promise.all([
      tx.voucher.findMany({
        where: {
          studentId,
          classId: enr.classId,
          isVoided: false,
          isRefund: false,
          paymentType: "TUITION_4SESSION",
        },
        include: { refunds: true },
        orderBy: { issuedAt: "asc" },
      }),
      tx.lesson.findMany({
        where: {
          OR: [
            { classId: enr.classId },
            { lessonGroups: { some: { classId: enr.classId } } },
          ],
          isFree: false,
          attendances: { some: {} },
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
      tx.catchUpAttendance.findMany({
        where: {
          studentId,
          missedLesson: {
            OR: [
              { classId: enr.classId },
              { lessonGroups: { some: { classId: enr.classId } } },
            ],
          },
        },
        select: {
          missedLessonId: true,
          catchUpLessonId: true,
          recordedAt: true,
          recordedBy: true,
          missedLesson: {
            select: { id: true, startsAt: true, isFree: true, isTeacherAbsent: true, classId: true },
          },
        },
      }),
    ]);

    const applicableLessons = rawLessons.filter((l) =>
      isLessonApplicableToEnrollment(l, enr.classId, enr as any)
    );
    const lessonIds = applicableLessons.map((l) => l.id);
    const attendances = await tx.attendance.findMany({
      where: {
        studentId,
        isRevisionVisitor: false,
        lessonId: { in: lessonIds.length > 0 ? lessonIds : [-1] },
      },
      select: { lessonId: true, status: true },
    });

    const teacherOverride = (enr.class.teacherClassRates as any[])?.find(
      (tcr: any) => tcr.teacherId === enr.class.teacherId
    )?.percentage;
    const teacherPct =
      teacherOverride != null
        ? Number(teacherOverride)
        : (enr.class.teacher as any)?.TeacherPayRate?.[0]?.percentageOfSessionFee != null
        ? Number((enr.class.teacher as any).TeacherPayRate[0].percentageOfSessionFee)
        : null;

    const metrics = computeStudentCreditAndSessions({
      pricePerCycle: Number(enr.class.pricePerCycle || 0),
      isFormation: Boolean(enr.class.isFormation),
      payerStatus: enr.payerStatus || enr.student?.payerStatus || "NORMAL",
      discountType: (enr as any).discountType,
      discountValue: (enr as any).discountValue,
      payerHistory: (enr as any).payerHistory,
      teacherPercentage: teacherPct,
      tuitionVouchers: vouchers,
      transfersIn: enr.transfersTo || [],
      transfersOut: enr.transfersFrom || [],
      creditResetOffset: Number(enr.creditResetOffset || 0),
      attendances,
      lessons: applicableLessons,
      catchUps,
      enrolledAt: enr.enrolledAt,
      enrollmentStatus: enr.status,
    });

    const maxAllowed = computeMaxAllowedSameTeacherHeld({
      openEndedHeldSessions: metrics.openEndedHeldSessions,
      netRefundableSessions: metrics.netRefundableSessions,
    });

    let excess = currentTaggedTotal - maxAllowed;
    if (excess <= 0) continue;

    for (const trf of enr.transfersFrom) {
      if (excess <= 0) break;
      const trfHeld = extractSameTeacherHeldFromTransfers([trf]);
      if (trfHeld <= 0) continue;

      const reduction = Math.min(trfHeld, excess);
      const nextHeld = trfHeld - reduction;
      const nextNotes = rewriteSameTeacherHeldNote(trf.notes, nextHeld);

      await tx.enrollmentTransfer.update({
        where: { id: trf.id },
        data: { notes: nextNotes },
      });

      await tx.auditLog.create({
        data: {
          action: "SYNC_SAME_TEACHER_HELD",
          entityType: "EnrollmentTransfer",
          entityId: String(trf.id),
          userId: adminId,
          userName: adminId,
          oldValue: JSON.stringify({ sameTeacherHeld: trfHeld, notes: trf.notes }),
          newValue: JSON.stringify({ sameTeacherHeld: nextHeld, notes: nextNotes }),
          details: `Auto-synced stale SAME_TEACHER_HELD (${trfHeld} -> ${nextHeld}) after attendance update on class #${enr.classId}`,
        },
      });

      if (trf.toEnrollment?.classId) {
        affectedDestClassIds.add(trf.toEnrollment.classId);
      }
      excess -= reduction;
    }
  }

  return Array.from(affectedDestClassIds);
}

/**
 * Clamps enrollment.creditResetOffset down whenever an attendance record changes
 * away from ABSENT (e.g. justified as NOT_DEFINED, changed to PRESENT, or deleted),
 * preventing forgiven suspension absences from turning into phantom free credits.
 */
async function syncCreditResetOffsetOnAttendanceChangeTx(
  tx: Prisma.TransactionClient,
  studentId: string,
  sourceClassIds: number[],
  adminId: string
): Promise<void> {
  if (!studentId || sourceClassIds.length === 0) return;

  const enrollmentsWithOffset = await tx.enrollment.findMany({
    where: {
      studentId,
      classId: { in: sourceClassIds },
      creditResetOffset: { gt: 0 },
    },
    include: {
      payerHistory: { orderBy: { effectiveFrom: "asc" } },
      transfersTo: {
        include: {
          fromEnrollment: {
            include: { class: { select: { id: true, pricePerCycle: true } } },
          },
        },
      },
      transfersFrom: {
        include: {
          toEnrollment: { select: { id: true, classId: true } },
        },
      },
      student: {
        select: {
          id: true,
          enrollments: { select: { classId: true, status: true } },
        },
      },
    },
  });

  if (enrollmentsWithOffset.length === 0) return;

  for (const enr of enrollmentsWithOffset) {
    const [attendances, catchUps, resetAuditLogs] = await Promise.all([
      tx.attendance.findMany({
        where: {
          studentId,
          lesson: {
            isFree: false,
            OR: [
              { classId: enr.classId },
              { lessonGroups: { some: { classId: enr.classId } } },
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
      tx.catchUpAttendance.findMany({
        where: {
          studentId,
          missedLesson: {
            OR: [
              { classId: enr.classId },
              { lessonGroups: { some: { classId: enr.classId } } },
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
          catchUpLesson: {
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
      tx.auditLog.findMany({
        where: {
          entityType: "ENROLLMENT",
          action: "REINSTATE_ENROLLMENT",
          entityId: String(enr.id),
        },
        select: { id: true, action: true, oldValue: true, newValue: true, timestamp: true },
        orderBy: [{ timestamp: "asc" }, { id: "asc" }],
      }),
    ]);

    const applicableAtts = attendances.filter((att) => {
      if (att.isRevisionVisitor) return true;
      return isLessonApplicableToEnrollment(
        {
          ...att.lesson,
          hasExplicitAttendance: att.status === "PRESENT",
          status: att.status,
        },
        enr.classId,
        { ...enr, student: enr.student } as any
      );
    });
    const applicableCatchUps = catchUps.filter((cu) =>
      isLessonApplicableToEnrollment(cu.missedLesson, enr.classId, {
        ...enr,
        student: enr.student,
      } as any)
    );
    const nonRevAtts = applicableAtts.filter((att) => !att.isRevisionVisitor);
    const lessonMap = new Map<number, { id: number; startsAt: Date; isFree: boolean; isTeacherAbsent: boolean }>();
    for (const att of nonRevAtts) {
      if (att.lesson) {
        lessonMap.set(att.lesson.id, {
          id: att.lesson.id,
          startsAt: att.lesson.startsAt,
          isFree: att.lesson.isFree,
          isTeacherAbsent: att.lesson.isTeacherAbsent,
        });
      }
    }
    const revisionStarts = applicableAtts
      .filter((att) => att.isRevisionVisitor && att.lesson?.startsAt)
      .map((att) => att.lesson.startsAt);

    const resetEvents = parseCreditResetEventsFromAuditLogs(resetAuditLogs);
    const transferInStart = resolveCurrentTransferInStartMs(enr.transfersTo, enr.transfersFrom);
    const history = classifyStudentAttendanceHistory({
      lessons: Array.from(lessonMap.values()),
      attendances: nonRevAtts.map((a) => ({ lessonId: a.lessonId, status: a.status })),
      catchUps: applicableCatchUps,
      creditResetOffset: enr.creditResetOffset,
      creditResetEvents: resetEvents,
      postTransferStartAfter: transferInStart ? new Date(transferInStart) : null,
      payerHistory: (enr as any).payerHistory,
      enrolledAt: enr.enrolledAt,
      revisionLessonStartsAt: revisionStarts,
    });

    const actualSuspendedAbsences = history.filter(
      (h) => h.classification === "SUSPENDED_ABSENCE"
    ).length;

    if (actualSuspendedAbsences < enr.creditResetOffset) {
      await tx.enrollment.update({
        where: { id: enr.id },
        data: { creditResetOffset: actualSuspendedAbsences },
      });

      await tx.auditLog.create({
        data: {
          action: "SYNC_CREDIT_RESET_OFFSET",
          entityType: "ENROLLMENT",
          entityId: String(enr.id),
          userId: adminId,
          userName: adminId,
          oldValue: `creditResetOffset:${enr.creditResetOffset}`,
          newValue: `creditResetOffset:${actualSuspendedAbsences}`,
          details: `Auto-clamped creditResetOffset (${enr.creditResetOffset} -> ${actualSuspendedAbsences}) after attendance update on class #${enr.classId}`,
        },
      });
    }
  }
}

export const deleteSingleAttendanceAction = async (input: {
  lessonId: number;
  studentId: string;
}) => {
  try {
    const session = await getAuthSession();
    if (!session.userId && !session.rawRole) {
      return { success: false, error: true, message: "Non autorisé / غير مصرح" };
    }

    const lessonInfo = await prisma.lesson.findUnique({
      where: { id: input.lessonId },
      select: {
        branchId: true,
        classroomId: true,
        teacherId: true,
        classId: true,
        startsAt: true,
        isFree: true,
        isTeacherAbsent: true,
        classroom: { select: { branchId: true } },
        lessonGroups: { select: { classId: true } },
      },
    });

    if (!lessonInfo) {
      return { success: false, error: true, message: "Séance introuvable / الحصة غير موجودة." };
    }

    const attendanceBranchId = lessonInfo.branchId || lessonInfo.classroom?.branchId;
    const isTeacherOfLesson = session.rawRole === "teacher" && lessonInfo.teacherId === session.userId;
    const hasBranchPermission =
      session.isOwner ||
      isTeacherOfLesson ||
      canUserAccessBranch(session.rawRole, session.branchIds, attendanceBranchId);

    if (!hasBranchPermission) {
      return {
        success: false,
        error: true,
        message: "Accès non autorisé pour ce siège / غير مصرح لك بتسجيل الحضور لهذا الفرع.",
      };
    }

    const adminId = session.userId || session.rawRole || "admin";
    const deleteSourceClassIds = Array.from(
      new Set([
        ...(lessonInfo.classId ? [lessonInfo.classId] : []),
        ...(lessonInfo.lessonGroups?.map((lg: any) => lg.classId) || []),
      ])
    );
    let syncDestClassIds: number[] = [];

    await prisma.$transaction(async (tx) => {
      await tx.attendance.deleteMany({
        where: { lessonId: input.lessonId, studentId: input.studentId },
      });

      await tx.auditLog.create({
        data: {
          action: "ATTENDANCE_DELETED",
          entityType: "Attendance",
          entityId: `${input.lessonId}_${input.studentId}`,
          userId: adminId,
          userName: adminId,
          details: JSON.stringify({
            lessonId: input.lessonId,
            studentId: input.studentId,
            adminId,
            timestamp: new Date().toISOString(),
          }),
        },
      });

      if (deleteSourceClassIds.length > 0) {
        syncDestClassIds = await syncOutgoingSameTeacherHeldTagsTx(
          tx,
          input.studentId,
          deleteSourceClassIds,
          adminId
        );
        await syncCreditResetOffsetOnAttendanceChangeTx(
          tx,
          input.studentId,
          deleteSourceClassIds,
          adminId
        );
      }
    });

    if (lessonInfo) {
      safeRevalidatePath("/admin");
      safeRevalidatePath("/list/attendance");
      const affectedClassIds = new Set<number>(syncDestClassIds);
      if (lessonInfo.classId) affectedClassIds.add(lessonInfo.classId);
      if (lessonInfo.lessonGroups) {
        for (const lg of lessonInfo.lessonGroups) {
          affectedClassIds.add(lg.classId);
        }
      }
      for (const cId of affectedClassIds) {
        safeRevalidatePath(`/list/attendance/class/${cId}`);
        safeRevalidatePath(`/list/payments/class/${cId}`);
        safeRevalidatePath(`/list/formations/${cId}`);
      }
      if (syncDestClassIds.length > 0) {
        safeRevalidatePath("/list/payroll");
      }
      if (affectedClassIds.size > 0) {
        safeRevalidatePath("/list/formations");
      }
      safeRevalidatePath(`/list/students/${input.studentId}`);
    }

    try {
      const waRevoked = await revokeSettledCreditNotificationsForStudent(input.studentId);
      if (waRevoked.revokedCount + waRevoked.dismissedCount > 0) {
        safeRevalidatePath("/list/whatsapp-queue");
      }
    } catch (waErr) {
      console.warn("[WA Trigger] Attendance delete credit revocation failed:", waErr);
    }

    return {
      success: true,
      error: false,
      message: "Présence réinitialisée / تم إلغاء تسجيل الحضور",
    };
  } catch (err: any) {
    console.error("deleteSingleAttendanceAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Échec de la réinitialisation / فشل في إلغاء الحضور",
    };
  }
};

/**
 * Search students who are NOT enrolled in the current lesson's class,
 * and fetch their uncaught-up missed lessons (Attendance status = 'ABSENT' in their own classes).
 */
function getArabicSearchVariants(word: string): string[] {
  const base = word.replace(/[\u064B-\u065F\u0670]/g, "").trim();
  if (!base) return [];

  const variants = new Set<string>();
  variants.add(base);

  // If word contains alef variants, add bare alef and hamza variants
  if (/[اأإآٱ]/.test(base)) {
    const bare = base.replace(/[أإآٱ]/g, "ا");
    variants.add(bare);
    if (/^[اأإآٱ]/.test(base)) {
      const rest = base.slice(1);
      variants.add("أ" + rest);
      variants.add("إ" + rest);
      variants.add("آ" + rest);
      variants.add("ا" + rest);
    }
  }

  // Taa marbuta / Haa variants at end of word
  if (/[ةه]$/.test(base)) {
    variants.add(base.replace(/ة$/, "ه"));
    variants.add(base.replace(/ه$/, "ة"));
  }

  // Yaa / Alef maqsura at end of word
  if (/[يى]$/.test(base)) {
    variants.add(base.replace(/ي$/, "ى"));
    variants.add(base.replace(/ى$/, "ي"));
  }

  return Array.from(variants);
}

/**
 * Search students who are NOT enrolled in the current lesson's class,
 * and fetch their uncaught-up missed lessons (Attendance status = 'ABSENT' in their own classes).
 */
export async function searchCatchUpCandidatesAction(
  currentLessonId: number,
  searchQuery: string
) {
  try {
    const session = await getAuthSession();
    if (!session.userId && !session.rawRole) {
      return { success: false, error: true, message: "غير مصرح لك.", candidates: [] };
    }

    const currentLesson = await prisma.lesson.findUnique({
      where: { id: currentLessonId },
      select: {
        id: true,
        classId: true,
        branchId: true,
        startsAt: true,
        teacherId: true,
        lessonGroups: {
          select: { classId: true },
        },
        class: {
          select: {
            id: true,
            teacherId: true,
            levelId: true,
            formationLevelId: true,
            isFormation: true,
            name: true,
          },
        },
      },
    });

    if (!currentLesson) {
      return { success: false, error: true, message: "الحصة غير موجودة.", candidates: [] };
    }

    const currentLessonClassIds = new Set<number>([
      currentLesson.classId,
      ...(currentLesson.lessonGroups || []).map((lg) => lg.classId),
    ]);

    const targetTeacherId = currentLesson.teacherId || currentLesson.class?.teacherId;
    const targetLevelId = currentLesson.class?.levelId;
    const targetFormationLevelId = currentLesson.class?.formationLevelId;
    const isFormation = Boolean(currentLesson.class?.isFormation);

    if (!targetTeacherId || (!targetLevelId && !targetFormationLevelId)) {
      return { success: true, candidates: [] };
    }

    // Find all active groups with the SAME teacher and SAME level
    const matchingClasses = await prisma.class.findMany({
      where: {
        teacherId: targetTeacherId,
        isCompleted: false,
        isPaused: false,
        ...(isFormation
          ? { isFormation: true, formationLevelId: targetFormationLevelId }
          : { isFormation: false, levelId: targetLevelId }),
      },
      select: { id: true, name: true },
    });
    const matchingClassIds = matchingClasses.map((c) => c.id);

    if (matchingClassIds.length === 0) {
      return { success: true, candidates: [] };
    }

    const trimmedQuery = searchQuery.trim();
    if (!trimmedQuery) {
      return { success: true, candidates: [] };
    }

    const cleanNumeric = trimmedQuery.replace(/[^0-9]/g, "");
    const hasNumeric = cleanNumeric.length > 0;
    const tokens = trimmedQuery.split(/\s+/).filter(Boolean);

    const searchConditions: any[] = [];

    // 1. Direct name phrase match
    searchConditions.push({ name: { contains: trimmedQuery, mode: "insensitive" } });

    // 2. Multi-word name match with Arabic letter tolerance
    if (tokens.length > 1) {
      const tokenConditions = tokens.map((tok) => {
        const variants = getArabicSearchVariants(tok);
        if (variants.length <= 1) {
          return { name: { contains: tok, mode: "insensitive" as const } };
        }
        return {
          OR: variants.map((v) => ({ name: { contains: v, mode: "insensitive" as const } })),
        };
      });
      searchConditions.push({ AND: tokenConditions });
    } else if (tokens.length === 1) {
      const singleVariants = getArabicSearchVariants(tokens[0]);
      if (singleVariants.length > 1) {
        searchConditions.push({
          OR: singleVariants.map((v) => ({ name: { contains: v, mode: "insensitive" as const } })),
        });
      }
    }

    // 3. Numeric matches: ID / globalNumber or phone
    if (hasNumeric) {
      const numVal = parseInt(cleanNumeric, 10);
      if (!isNaN(numVal) && numVal > 0 && numVal <= 2147483647) {
        searchConditions.push({ globalNumber: numVal });
      }
      if (cleanNumeric.length >= 2) {
        searchConditions.push({ phone: { contains: cleanNumeric } });
      }
    } else {
      searchConditions.push({ phone: { contains: trimmedQuery } });
    }

    // Search students matching query who are enrolled in a group of the SAME TEACHER and SAME LEVEL
    const students = await prisma.student.findMany({
      where: {
        AND: [
          { OR: searchConditions },
          {
            enrollments: {
              some: {
                classId: { in: matchingClassIds },
                status: "ACTIVE",
              },
            },
          },
        ],
      },
      select: {
        id: true,
        name: true,
        globalNumber: true,
        phone: true,
        payerStatus: true,
        registeredBranch: {
          select: { name: true },
        },
        attendances: {
          where: {
            lessonId: { not: currentLessonId },
            lesson: {
              OR: [
                { classId: { in: matchingClassIds } },
                { lessonGroups: { some: { classId: { in: matchingClassIds } } } },
              ],
            },
          },
          select: {
            id: true,
            lessonId: true,
            status: true,
            lesson: {
              select: {
                id: true,
                startsAt: true,
                isExtra: true,
                isCatchUp: true,
                isFree: true,
                isTeacherAbsent: true,
                classId: true,
                lessonGroups: {
                  select: {
                    classId: true,
                    class: { select: { id: true, name: true } },
                  },
                },
                class: {
                  select: { id: true, name: true },
                },
                teacher: {
                  select: { id: true, name: true },
                },
              },
            },
          },
          orderBy: {
            lesson: {
              startsAt: "desc",
            },
          },
          take: 50,
        },
        family: {
          include: {
            payerStudent: {
              include: {
                enrollments: { select: { classId: true, status: true } },
              },
            },
          },
        },
        vouchers: {
          where: {
            isVoided: false,
            paymentType: "TUITION_4SESSION",
          },
          include: {
            refunds: true,
          },
        },
        catchUpAttendances: {
          select: {
            missedLessonId: true,
            catchUpLessonId: true,
            recordedAt: true,
            recordedBy: true,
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
        },
        enrollments: {
          where: {
            classId: { in: matchingClassIds },
            class: {
              isCompleted: false,
              isPaused: false,
            },
          },
          select: {
            status: true,
            enrolledAt: true,
            payerStatus: true,
            discountType: true,
            discountValue: true,
            payerHistory: { orderBy: { effectiveFrom: "asc" } },
            creditResetOffset: true,
            transfersFrom: true,
            transfersTo: {
              include: {
                fromEnrollment: {
                  include: { class: { select: { id: true, pricePerCycle: true } } },
                },
              },
            },
            class: {
              select: {
                id: true,
                name: true,
                pricePerCycle: true,
                isFormation: true,
                teacher: {
                  select: {
                    id: true,
                    name: true,
                    TeacherPayRate: {
                      orderBy: { effectiveFrom: "desc" },
                      take: 1,
                    },
                  },
                },
                teacherClassRates: true,
                lessons: {
                  where: {
                    id: { not: currentLessonId },
                    isTeacherAbsent: false,
                  },
                  select: {
                    id: true,
                    classId: true,
                    startsAt: true,
                    endsAt: true,
                    isExtra: true,
                    isCatchUp: true,
                    isFree: true,
                    isTeacherAbsent: true,
                    recurrenceStartAt: true,
                    recurrenceEndAt: true,
                    isSingleOccurrence: true,
                    class: { select: { id: true, name: true } },
                    teacher: { select: { id: true, name: true } },
                    lessonGroups: {
                      select: {
                        classId: true,
                        class: { select: { id: true, name: true } },
                      },
                    },
                  },
                  orderBy: {
                    startsAt: "desc",
                  },
                  take: 60,
                },
              },
            },
          },
        },
      },
      take: 25,
    });

    // Resolve upcoming recurring lesson instances for enrolled classes so that
    // students can attend in advance (anticipatory catch-up) without requiring the admin
    // to open the other group's attendance roster first.
    const currentWeekBounds = getAlgiersWeekBounds(0, currentLesson.startsAt);
    const nextWeekBounds = getAlgiersWeekBounds(1, currentLesson.startsAt);
    const currentLessonDateStr = getAlgiersDateInfo(currentLesson.startsAt).dateStr;

    const resolvedSlotKeys = new Set<string>();
    const classesToCheck = new Map<number, any>();
    const classLessonsByClassId = new Map<number, any[]>();
    for (const s of students) {
      for (const enr of s.enrollments || []) {
        if (enr.class && !classesToCheck.has(enr.class.id)) {
          classesToCheck.set(enr.class.id, enr.class);
          classLessonsByClassId.set(enr.class.id, [...(enr.class.lessons || [])]);
        }
      }
    }

    // Also include multi-group lessons (e.g. special Extra / Catch-Up / Free lessons)
    // linked to any enrolled class via LessonGroup, where the student's class is a secondary group.
    const enrolledClassIds = Array.from(classesToCheck.keys());
    if (enrolledClassIds.length > 0) {
      const multiGroupLessons = await prisma.lesson.findMany({
        where: {
          id: { not: currentLessonId },
          isTeacherAbsent: false,
          lessonGroups: {
            some: { classId: { in: enrolledClassIds } },
          },
        },
        select: {
          id: true,
          classId: true,
          startsAt: true,
          endsAt: true,
          isExtra: true,
          isCatchUp: true,
          isFree: true,
          isTeacherAbsent: true,
          recurrenceStartAt: true,
          recurrenceEndAt: true,
          isSingleOccurrence: true,
          class: { select: { id: true, name: true } },
          teacher: { select: { id: true, name: true } },
          lessonGroups: {
            select: {
              classId: true,
              class: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: { startsAt: "desc" },
        take: 100,
      });

      for (const ml of multiGroupLessons) {
        const associatedIds = new Set<number>([
          ml.classId,
          ...(ml.lessonGroups || []).map((lg) => lg.classId),
        ]);
        for (const cid of associatedIds) {
          const list = classLessonsByClassId.get(cid);
          if (!list) continue;
          if (!list.some((existing: any) => existing.id === ml.id)) {
            list.push(ml);
          }
        }
      }
    }

    for (const [classId] of classesToCheck.entries()) {
      const classLessons = classLessonsByClassId.get(classId) || [];
      const recurringTemplates = classLessons.filter(
        (l: any) =>
          !l.isExtra &&
          !l.isCatchUp &&
          !l.isFree &&
          !l.isSingleOccurrence &&
          (!l.recurrenceEndAt || new Date(l.recurrenceEndAt) > currentLesson.startsAt)
      );

      for (const tmpl of recurringTemplates) {
        const tmplInfo = getAlgiersDateInfo(tmpl.startsAt);
        const thisWeekDateStr = currentWeekBounds.dayDates[tmplInfo.weekday];
        const nextWeekDateStr = nextWeekBounds.dayDates[tmplInfo.weekday];

        const targetDates: string[] = [];
        if (thisWeekDateStr && thisWeekDateStr >= currentLessonDateStr) {
          targetDates.push(thisWeekDateStr);
        }
        if (nextWeekDateStr) {
          targetDates.push(nextWeekDateStr);
        }

        for (const tDate of targetDates) {
          const projectedTarget = getLessonDateTime(tmplInfo.weekday, tmplInfo.timeStr, tDate);
          const tmplEndInfo = getAlgiersDateInfo(tmpl.endsAt);
          const projectedTargetEnd = getLessonDateTime(tmplInfo.weekday, tmplEndInfo.timeStr, tDate);
          if (!isRecurringOccurrenceActive(projectedTarget, projectedTargetEnd, tmpl)) {
            continue;
          }

          const slotKey = `${classId}-${tDate}-${tmplInfo.timeStr}`;
          if (resolvedSlotKeys.has(slotKey)) continue;
          resolvedSlotKeys.add(slotKey);

          const alreadyInClass = classLessons.some((l: any) => {
            const lInfo = getAlgiersDateInfo(l.startsAt);
            return lInfo.dateStr === tDate && lInfo.timeStr === tmplInfo.timeStr;
          });

          if (!alreadyInClass) {
            try {
              const newLessonId = await resolveOrCreateLessonForDate(tmpl.id, tDate);
              const newlyCreated = await prisma.lesson.findUnique({
                where: { id: newLessonId },
                select: {
                  id: true,
                  classId: true,
                  startsAt: true,
                  endsAt: true,
                  isExtra: true,
                  isCatchUp: true,
                  isFree: true,
                  isTeacherAbsent: true,
                  recurrenceStartAt: true,
                  recurrenceEndAt: true,
                  isSingleOccurrence: true,
                  class: { select: { id: true, name: true } },
                  teacher: { select: { id: true, name: true } },
                  lessonGroups: {
                    select: {
                      classId: true,
                      class: { select: { id: true, name: true } },
                    },
                  },
                },
              });
              if (newlyCreated && !classLessons.some((l: any) => l.id === newlyCreated.id)) {
                classLessons.push(newlyCreated);
              }
            } catch (err) {
              console.warn(`Could not resolve recurring lesson for class ${classId} on ${tDate}:`, err);
            }
          }
        }
      }
    }

    // Collect eligible lessons for each student:
    // 1. Past uncompensated absences (status: "ABSENT" and not caught up)
    // 2. Upcoming / unrecorded lessons of their enrolled classes (anticipatory catch-up before absence is marked)
    const candidates = students.map((s) => {
      const alreadyCaughtUpLessonIds = new Set(s.catchUpAttendances.map((c) => c.missedLessonId));
      const studentAttendanceMap = new Map(s.attendances.map((a) => [a.lessonId, a]));
      const seenLessonIds = new Set<number>();

      // Precalculate credit per enrolled class
      const classCreditsMap = new Map<number, number>();
      (s.enrollments || []).forEach((enr: any) => {
        const cls = enr.class;
        const payerId = s.family?.payerStudentId;
        const isPayerInClass = Boolean(
          payerId &&
          payerId !== s.id &&
          (s.family as any)?.payerStudent?.enrollments?.some(
            (pe: any) => pe.classId === cls.id && (pe.status === "ACTIVE" || !pe.status)
          )
        );
        const siblingDiscountPct = isPayerInClass ? Number((s.family as any)?.discountPercentage ?? 50) : 0;
        const isSiblingWaived100 = isPayerInClass && siblingDiscountPct >= 100;
        const vTuition = (s.vouchers || []).filter(
          (v: any) =>
            (v.paymentType === "TUITION_4SESSION" || v.paymentType === "FORMATION" || !v.paymentType) &&
            (v.classId === cls.id || !v.classId)
        );
        const vAtts = (s.attendances || []).filter(
          (a: any) =>
            !a.isRevisionVisitor &&
            (a.lesson.class.id === cls.id ||
              a.lesson.lessonGroups?.some((lg: any) => lg.classId === cls.id)) &&
            isLessonApplicableToEnrollment(
              { ...a.lesson, hasExplicitAttendance: Boolean(a.status) },
              cls.id,
              enr
            )
        );
        const vCatchUps = (s.catchUpAttendances || []).filter(
          (cu: any) =>
            cu.missedLesson?.classId === cls.id ||
            cu.missedLesson?.lessonGroups?.some((lg: any) => lg.classId === cls.id)
        );
        const teacherClassOverride = (cls.teacherClassRates as any[])?.find(
          (tcr: any) => tcr.teacherId === cls.teacher?.id
        )?.percentage;
        const teacherPercentage = teacherClassOverride != null
          ? Number(teacherClassOverride)
          : cls.teacher?.TeacherPayRate?.[0]?.percentageOfSessionFee
            ? Number(cls.teacher.TeacherPayRate[0].percentageOfSessionFee)
            : null;
        const metrics = computeStudentCreditAndSessions({
          pricePerCycle: Number(cls.pricePerCycle || 0),
          isFormation: Boolean(cls.isFormation),
          payerStatus: enr.payerStatus || s.payerStatus || "NORMAL",
          discountType: (enr as any).discountType,
          discountValue: (enr as any).discountValue,
          payerHistory: (enr as any).payerHistory,
          siblingDiscountPercentage: siblingDiscountPct,
          isSiblingWaived: isSiblingWaived100,
          tuitionVouchers: vTuition,
          transfersIn: enr.transfersTo || [],
          transfersOut: enr.transfersFrom || [],
          creditResetOffset: Number(enr.creditResetOffset || 0),
          attendances: vAtts,
          catchUps: vCatchUps,
          teacherPercentage,
          enrolledAt: enr.enrolledAt,
          enrollmentStatus: enr.status,
        });
        classCreditsMap.set(cls.id, Math.max(metrics.netSessions, metrics.transferableSessions));
      });

      const eligiblePastLessons: Array<{
        attendanceId: number | null;
        lessonId: number;
        classId: number;
        className: string;
        teacherName: string;
        startsAt: Date | string;
        isUpcoming: boolean;
        isExtra: boolean;
        isCatchUp: boolean;
        isFree: boolean;
        remainingCredits: number | null;
      }> = [];

      const formatLessonGroupName = (lessonObj: any, fallbackClassName: string) => {
        const names = Array.from(
          new Set(
            [
              lessonObj?.class?.name || fallbackClassName,
              ...((lessonObj?.lessonGroups || [])
                .map((lg: any) => lg.class?.name)
                .filter(Boolean)),
            ].filter(Boolean)
          )
        );
        return names.length > 0 ? names.join(" + ") : fallbackClassName;
      };

      // 1. Existing marked absences (including special lessons: Extra, Catch-Up, Free, and multi-group)
      s.attendances.forEach((a) => {
        if (
          (a.status === "ABSENT" || a.status === "NOT_DEFINED") &&
          !a.lesson.isTeacherAbsent &&
          !alreadyCaughtUpLessonIds.has(a.lessonId) &&
          a.lessonId !== currentLessonId &&
          !seenLessonIds.has(a.lessonId)
        ) {
          seenLessonIds.add(a.lessonId);
          const matchedEnrolledClassId = classCreditsMap.has(a.lesson.class.id)
            ? a.lesson.class.id
            : ((a.lesson.lessonGroups || []).find((lg: any) => classCreditsMap.has(lg.classId))?.classId ??
               a.lesson.class.id);
          eligiblePastLessons.push({
            attendanceId: a.id,
            lessonId: a.lesson.id,
            classId: matchedEnrolledClassId,
            className: formatLessonGroupName(a.lesson, a.lesson.class.name),
            teacherName: a.lesson.teacher?.name || "",
            startsAt: a.lesson.startsAt,
            isUpcoming: false,
            isExtra: Boolean((a.lesson as any).isExtra),
            isCatchUp: Boolean((a.lesson as any).isCatchUp),
            isFree: Boolean(a.lesson.isFree),
            remainingCredits: classCreditsMap.get(matchedEnrolledClassId) ?? null,
          });
        }
      });

      // 2. Upcoming / unrecorded lessons from enrolled classes (including special & multi-group lessons)
      const eligibleUpcomingLessons: Array<{
        attendanceId: number | null;
        lessonId: number;
        classId: number;
        className: string;
        teacherName: string;
        startsAt: Date | string;
        isUpcoming: boolean;
        isExtra: boolean;
        isCatchUp: boolean;
        isFree: boolean;
        remainingCredits: number | null;
      }> = [];

      const currentLessonStartMs = new Date(currentLesson.startsAt).getTime();

      (s.enrollments || []).forEach((enr) => {
        const cls = enr.class;
        const enrThresholdMs = enr.enrolledAt
          ? new Date(enr.enrolledAt).getTime() - 2 * 60 * 60 * 1000
          : null;
        const mergedClassLessons = classLessonsByClassId.get(cls.id) || cls.lessons || [];
        mergedClassLessons.forEach((l: any) => {
          if (l.isTeacherAbsent) {
            return;
          }
          const lessonStartMs = new Date(l.startsAt).getTime();
          // Never suggest unrecorded lessons that occurred before the student enrolled in this group
          if (enrThresholdMs !== null && lessonStartMs < enrThresholdMs) {
            return;
          }
          if (
            !isLessonApplicableToEnrollment(
              { ...l, classId: l.classId ?? cls.id, lessonGroups: l.lessonGroups },
              cls.id,
              { ...enr, student: s } as any
            )
          ) {
            return;
          }
          if (
            l.id !== currentLessonId &&
            !alreadyCaughtUpLessonIds.has(l.id) &&
            !seenLessonIds.has(l.id)
          ) {
            const att = studentAttendanceMap.get(l.id);
            // If already marked PRESENT, they attended this class so no catch-up needed
            if (att?.status === "PRESENT") return;

            seenLessonIds.add(l.id);
            const isActuallyUpcoming = lessonStartMs >= currentLessonStartMs;
            const entry = {
              attendanceId: att?.id || null,
              lessonId: l.id,
              classId: cls.id,
              className: formatLessonGroupName(l, cls.name),
              teacherName: l.teacher?.name || cls.teacher?.name || "",
              startsAt: l.startsAt,
              isUpcoming: isActuallyUpcoming,
              isExtra: Boolean(l.isExtra),
              isCatchUp: Boolean(l.isCatchUp),
              isFree: Boolean(l.isFree),
              remainingCredits: classCreditsMap.get(cls.id) ?? null,
            };
            if (isActuallyUpcoming) {
              eligibleUpcomingLessons.push(entry);
            } else {
              eligiblePastLessons.push(entry);
            }
          }
        });
      });

      // Sort past absences / unrecorded past lessons most-recent first
      eligiblePastLessons.sort(
        (a, b) => new Date(b.startsAt).getTime() - new Date(a.startsAt).getTime()
      );

      // Sort upcoming lessons so the closest future lesson (e.g. next Monday) is first
      eligibleUpcomingLessons.sort(
        (a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime()
      );

      const combinedLessons = [...eligiblePastLessons, ...eligibleUpcomingLessons];

      return {
        id: s.id,
        name: s.name,
        globalNumber: s.globalNumber,
        phone: s.phone,
        branchName: s.registeredBranch?.name || null,
        remainingCredits: classCreditsMap.size > 0 ? Array.from(classCreditsMap.values())[0] : null,
        isEnrolledInCurrentClass: (s.enrollments || []).some((e: any) =>
          currentLessonClassIds.has(e.class?.id)
        ),
        missedLessons: combinedLessons,
      };
    });

    // Smart ranking:
    // 1. Students WITH eligible lessons first!
    // 2. Exact globalNumber match at the top
    // 3. Name starts with search query
    // 4. Higher number of missed/eligible lessons first
    const lowerQuery = trimmedQuery.toLowerCase();
    const queryNum = hasNumeric ? parseInt(cleanNumeric, 10) : null;

    candidates.sort((a, b) => {
      const aHas = a.missedLessons.length > 0 ? 1 : 0;
      const bHas = b.missedLessons.length > 0 ? 1 : 0;
      if (aHas !== bHas) return bHas - aHas;

      if (queryNum !== null) {
        const aExact = a.globalNumber === queryNum ? 1 : 0;
        const bExact = b.globalNumber === queryNum ? 1 : 0;
        if (aExact !== bExact) return bExact - aExact;
      }

      const aStarts = a.name.toLowerCase().startsWith(lowerQuery) ? 1 : 0;
      const bStarts = b.name.toLowerCase().startsWith(lowerQuery) ? 1 : 0;
      if (aStarts !== bStarts) return bStarts - aStarts;

      if (a.missedLessons.length !== b.missedLessons.length) {
        return b.missedLessons.length - a.missedLessons.length;
      }

      return a.name.localeCompare(b.name);
    });

    return { success: true, candidates };
  } catch (error: any) {
    console.error("Error in searchCatchUpCandidatesAction:", error);
    return { success: false, error: true, message: error.message || "فشل البحث عن التلاميذ.", candidates: [] };
  }
}

/**
 * Record a CatchUpAttendance for a visiting student (§2.12).
 * Does NOT decrement session credit, does NOT require payment in this host class,
 * and leaves the original missed lesson record as ABSENT.
 * Can happen BEFORE the absence is marked (e.g. student visits Saturday because they will miss Monday).
 */
export async function recordCatchUpAttendanceAction(data: {
  catchUpLessonId: number;
  studentId: string;
  missedLessonId: number;
}) {
  try {
    const session = await getAuthSession();
    if (!session.userId && !session.rawRole) {
      return { success: false, error: true, message: "غير مصرح لك." };
    }

    const { catchUpLessonId, studentId, missedLessonId } = data;

    // Verify catch-up lesson exists
    const catchUpLesson = await prisma.lesson.findUnique({
      where: { id: catchUpLessonId },
      include: {
        class: true,
        lessonGroups: { select: { classId: true } },
      },
    });

    if (!catchUpLesson) {
      return { success: false, error: true, message: "الحصة الحالية غير موجودة." };
    }

    // Verify missed lesson exists
    const missedLesson = await prisma.lesson.findUnique({
      where: { id: missedLessonId },
      include: {
        class: true,
        lessonGroups: { select: { classId: true } },
      },
    });

    if (!missedLesson) {
      return { success: false, error: true, message: "الحصة المطلوب استدراكها غير موجودة." };
    }

    if (missedLessonId === catchUpLessonId) {
      return {
        success: false,
        error: true,
        message: "لا يمكن استدراك الحصة بنفس الحصة / Impossible de rattraper une séance par elle-même.",
      };
    }

    // Verify both groups have the SAME TEACHER
    const catchUpTeacherId = catchUpLesson.teacherId || catchUpLesson.class?.teacherId;
    const missedTeacherId = missedLesson.teacherId || missedLesson.class?.teacherId;

    if (!catchUpTeacherId || !missedTeacherId || catchUpTeacherId !== missedTeacherId) {
      return {
        success: false,
        error: true,
        message: "الاستدراك متاح فقط بين الأفواج التي يدرّسها نفس الأستاذ / Le rattrapage est réservé aux groupes du même enseignant.",
      };
    }

    // Verify both groups have the SAME LEVEL
    const catchUpIsFormation = Boolean(catchUpLesson.class?.isFormation);
    const missedIsFormation = Boolean(missedLesson.class?.isFormation);

    if (catchUpIsFormation !== missedIsFormation) {
      return {
        success: false,
        error: true,
        message: "لا يمكن الاستدراك بين فوج نظامي وفوج تكوين / Impossible de rattraper entre une classe régulière et une formation.",
      };
    }

    if (catchUpIsFormation) {
      if (catchUpLesson.class?.formationLevelId !== missedLesson.class?.formationLevelId) {
        return {
          success: false,
          error: true,
          message: "الاستدراك متاح فقط بين أفواج نفس المستوى / Le rattrapage est réservé aux groupes du même niveau.",
        };
      }
    } else {
      if (catchUpLesson.class?.levelId !== missedLesson.class?.levelId) {
        return {
          success: false,
          error: true,
          message: "الاستدراك متاح فقط بين أفواج نفس المستوى / Le rattrapage est réservé aux groupes du même niveau.",
        };
      }
    }

    // Verify student is enrolled in missedLesson's primary or secondary (multi-group special lesson) class
    const missedLessonClassIds = Array.from(
      new Set([
        missedLesson.classId,
        ...(missedLesson.lessonGroups || []).map((lg) => lg.classId),
      ])
    );
    const studentMissedEnrollments = await prisma.enrollment.findMany({
      where: {
        studentId,
        classId: { in: missedLessonClassIds },
      },
    });
    const enrollment =
      studentMissedEnrollments.find((e) => e.status === "ACTIVE") ||
      studentMissedEnrollments[0] ||
      null;

    if (!enrollment) {
      return {
        success: false,
        error: true,
        message: "التلميذ غير مسجل في فوج الحصة المطلوب استدراكها.",
      };
    }

    const catchUpLessonClassIds = Array.from(
      new Set([
        catchUpLesson.classId,
        ...(catchUpLesson.lessonGroups || []).map((lg) => lg.classId),
      ])
    );
    const isSameGroup = catchUpLessonClassIds.includes(enrollment.classId);

    // Check if already caught up (§2.12: a student can only catch up a given missed lesson once)
    const existingCatchUp = await prisma.catchUpAttendance.findUnique({
      where: {
        studentId_missedLessonId: {
          studentId,
          missedLessonId,
        },
      },
    });

    if (existingCatchUp) {
      return {
        success: false,
        error: true,
        message: "تم تعويض هذه الحصة مسبقاً ولا يمكن تعويضها مرة أخرى.",
      };
    }

    // Check if student was already marked PRESENT in missedLesson
    const existingAttendance = await prisma.attendance.findFirst({
      where: {
        lessonId: missedLessonId,
        studentId,
      },
    });

    if (existingAttendance && existingAttendance.status === "PRESENT") {
      return {
        success: false,
        error: true,
        message: "التلميذ مسجل كحاضر في هذه الحصة، ولا يمكن تسجيل استدراك لها.",
      };
    }

    // Prevent linking a catch-up to an unrecorded lesson dated before the student enrolled in this group
    if (!existingAttendance && enrollment.enrolledAt) {
      const enrThresholdMs = new Date(enrollment.enrolledAt).getTime() - 2 * 60 * 60 * 1000;
      if (new Date(missedLesson.startsAt).getTime() < enrThresholdMs) {
        return {
          success: false,
          error: true,
          message:
            "لا يمكن تسجيل استدراك لحصة سابقة لتاريخ تسجيل التلميذ في الفوج / Impossible de rattraper une séance antérieure à la date d'inscription de l'élève.",
        };
      }
    }

    // Automatically detect if this is an anticipatory (before absence) or post-absence (after absence) catch-up
    const isBeforeAbsence = new Date(catchUpLesson.startsAt).getTime() < new Date(missedLesson.startsAt).getTime();
    const recordedBy = session.userId || session.rawRole || "admin";

    await prisma.$transaction(async (tx) => {
      // 1. If no attendance record exists yet for the missed lesson (e.g. anticipatory catch-up),
      // create one as ABSENT so it displays as an absence/catch-up on the group's attendance page
      if (!existingAttendance) {
        await tx.attendance.create({
          data: {
            studentId,
            lessonId: missedLessonId,
            status: "ABSENT",
            justification: isBeforeAbsence ? "استدراك مسبق" : "استدراك لغياب سابق",
          },
        });
      }

      // 2. If catching up in the same group (or a multi-group lesson that includes the student's group),
      // ensure attendance for catchUpLessonId is marked PRESENT
      if (isSameGroup) {
        const catchUpAtt = await tx.attendance.findFirst({
          where: { lessonId: catchUpLessonId, studentId },
        });
        if (!catchUpAtt) {
          await tx.attendance.create({
            data: {
              studentId,
              lessonId: catchUpLessonId,
              status: "PRESENT",
              justification: null,
            },
          });
        } else if (catchUpAtt.status !== "PRESENT") {
          await tx.attendance.update({
            where: { id: catchUpAtt.id },
            data: { status: "PRESENT", justification: null },
          });
        }
      }

      // 3. Create the CatchUpAttendance record
      await tx.catchUpAttendance.create({
        data: {
          studentId,
          missedLessonId,
          catchUpLessonId,
          recordedBy,
          recordedAt: new Date(),
        },
      });
    });

    safeRevalidatePath("/admin");
    safeRevalidatePath("/list/attendance");
    safeRevalidatePath(`/list/attendance/take/${catchUpLessonId}`);
    safeRevalidatePath(`/list/attendance/take/${missedLessonId}`);
    safeRevalidatePath(`/list/attendance/class/${missedLesson.classId}`);
    safeRevalidatePath(`/list/attendance/class/${catchUpLesson.classId}`);
    safeRevalidatePath(`/list/attendance/class/${enrollment.classId}`);
    safeRevalidatePath(`/list/payments/class/${missedLesson.classId}`);
    safeRevalidatePath(`/list/payments/class/${enrollment.classId}`);
    safeRevalidatePath(`/list/students/${studentId}`);

    return {
      success: true,
      error: false,
      message: missedLesson.isFree
        ? "تم تسجيل الاستدراك للحصة المجانية بنجاح (دون خصم أي حصة من الرصيد)."
        : isSameGroup
        ? "تم تسجيل الاستدراك بنجاح وخصم حصة واحدة فقط."
        : isBeforeAbsence
        ? "تم تسجيل الاستدراك المسبق بنجاح وخصم حصة واحدة فقط."
        : "تم تسجيل حضور التلميذ في الاستدراك بنجاح وخصم حصة واحدة فقط دون مضاعفة الدفع للأستاذ.",
    };
  } catch (error: any) {
    console.error("Error in recordCatchUpAttendanceAction:", error);
    return {
      success: false,
      error: true,
      message: error.message || "فشل تسجيل حضور الاستدراك.",
    };
  }
}

/**
 * Remove a CatchUpAttendance record if added by mistake.
 */
export async function removeCatchUpAttendanceAction(
  catchUpAttendanceId: number,
  catchUpLessonId: number
) {
  try {
    const session = await getAuthSession();
    if (!session.userId && !session.rawRole) {
      return { success: false, error: true, message: "غير مصرح لك." };
    }

    const catchUpRecord = await prisma.catchUpAttendance.findUnique({
      where: { id: catchUpAttendanceId },
      include: {
        missedLesson: { include: { lessonGroups: { select: { classId: true } } } },
        catchUpLesson: { include: { lessonGroups: { select: { classId: true } } } },
      },
    });

    if (!catchUpRecord) {
      return { success: false, error: true, message: "سجل الاستدراك غير موجود." };
    }

    const { missedLessonId, studentId, missedLesson, catchUpLesson } = catchUpRecord;

    await prisma.$transaction(async (tx) => {
      await tx.catchUpAttendance.delete({
        where: { id: catchUpAttendanceId },
      });

      // Clean up any pre-filled ABSENT record on a future missed lesson (or anticipatory catch-up placeholder)
      if (missedLesson) {
        const isFutureMissedLesson = new Date(missedLesson.startsAt).getTime() > Date.now();
        const wasRecordedInAdvance =
          new Date(missedLesson.startsAt).getTime() > new Date(catchUpRecord.recordedAt).getTime();

        if (isFutureMissedLesson) {
          await tx.attendance.deleteMany({
            where: {
              lessonId: missedLessonId,
              studentId,
              status: "ABSENT",
            },
          });
        } else if (wasRecordedInAdvance) {
          // If the lesson time passed but no PRESENT attendances were ever recorded on that lesson,
          // also clean up the "استدراك مسبق" placeholder ABSENT row
          const anyPresentInLesson = await tx.attendance.count({
            where: {
              lessonId: missedLessonId,
              status: "PRESENT",
            },
          });
          if (anyPresentInLesson === 0) {
            await tx.attendance.deleteMany({
              where: {
                lessonId: missedLessonId,
                studentId,
                status: "ABSENT",
              },
            });
          }
        }
      }

      // If this was an in-group catch-up where recordCatchUpAttendanceAction auto-created a PRESENT row on catchUpLessonId,
      // remove that linked PRESENT row so no ghost attendance remains
      if (missedLesson && catchUpLesson) {
        const missedClassIds = new Set<number>([
          missedLesson.classId,
          ...((missedLesson as any).lessonGroups || []).map((lg: any) => lg.classId),
        ]);
        const catchUpClassIds = new Set<number>([
          catchUpLesson.classId,
          ...((catchUpLesson as any).lessonGroups || []).map((lg: any) => lg.classId),
        ]);
        const studentEnrs = await tx.enrollment.findMany({
          where: { studentId, classId: { in: Array.from(missedClassIds) } },
          select: { classId: true, status: true },
        });
        const homeEnr = studentEnrs.find((e) => e.status === "ACTIVE") || studentEnrs[0];
        const wasSameGroup = homeEnr
          ? catchUpClassIds.has(homeEnr.classId)
          : missedLesson.classId === catchUpLesson.classId;

        if (wasSameGroup) {
          await tx.attendance.deleteMany({
            where: {
              lessonId: catchUpRecord.catchUpLessonId,
              studentId,
              status: "PRESENT",
            },
          });
        }
      }
    });

    safeRevalidatePath("/admin");
    safeRevalidatePath("/list/attendance");
    safeRevalidatePath(`/list/attendance/take/${catchUpLessonId}`);
    safeRevalidatePath(`/list/attendance/take/${missedLessonId}`);
    if (missedLesson) {
      safeRevalidatePath(`/list/attendance/class/${missedLesson.classId}`);
      safeRevalidatePath(`/list/payments/class/${missedLesson.classId}`);
    }
    safeRevalidatePath(`/list/students/${studentId}`);

    return {
      success: true,
      error: false,
      message: "تم إلغاء تسجيل زائر الاستدراك بنجاح.",
    };
  } catch (error: any) {
    console.error("Error in removeCatchUpAttendanceAction:", error);
    return {
      success: false,
      error: true,
      message: error.message || "فشل إلغاء تسجيل الاستدراك.",
    };
  }
}

// =================================================================
// REVISION VISITOR ACTIONS
// =================================================================

/**
 * Lists active non-formation classes accessible to the user for Quick Revision entry,
 * including the count of upcoming pre-paid (unredeemed) revision visitors per group.
 */
export async function getRevisionClassOptionsAction(): Promise<{
  success: boolean;
  error?: boolean;
  message?: string;
  classes: Array<{
    id: number;
    name: string;
    branchId: number;
    branchName: string;
    teacherName: string | null;
    levelName: string | null;
    pricePerCycle: number;
    prepaidCount: number;
  }>;
}> {
  try {
    const session = await getAuthSession();
    if (!session.userId && !session.rawRole) {
      return { success: false, error: true, message: "غير مصرح لك.", classes: [] };
    }

    const branchFilter = session.isOwner
      ? {}
      : session.branchIds.length > 0
      ? { branchId: { in: session.branchIds } }
      : { branchId: -1 };

    const rawClasses = await prisma.class.findMany({
      where: {
        ...ACTIVE_CLASS_WHERE,
        isFormation: false,
        ...branchFilter,
      },
      select: {
        id: true,
        name: true,
        branchId: true,
        pricePerCycle: true,
        branch: { select: { name: true } },
        teacher: { select: { name: true } },
        level: { select: { name: true } },
      },
      orderBy: [{ branchId: "asc" }, { name: "asc" }],
    });

    const classIds = rawClasses.map((c) => c.id);
    const prepaidCountByClass = new Map<number, number>();

    if (classIds.length > 0) {
      const todayBounds = normalizeDateToStartOfDay(new Date());
      const startUtc = new Date(todayBounds.getTime() - 3600000); // 00:00 Algiers

      const upcomingRevVouchers = await prisma.voucher.findMany({
        where: {
          classId: { in: classIds },
          paymentType: "REVISION_SESSION",
          isVoided: false,
          isRefund: false,
          lessonId: { not: null },
          lesson: {
            startsAt: { gte: startUtc },
          },
        },
        select: {
          classId: true,
          lessonId: true,
          studentId: true,
        },
      });

      if (upcomingRevVouchers.length > 0) {
        const lessonIds = Array.from(
          new Set(upcomingRevVouchers.map((v) => v.lessonId!).filter(Boolean))
        );
        const checkedIn = await prisma.attendance.findMany({
          where: {
            lessonId: { in: lessonIds },
            isRevisionVisitor: true,
            status: "PRESENT",
          },
          select: { lessonId: true, studentId: true },
        });
        const checkedInKeys = new Set(
          checkedIn.map((a) => `${a.lessonId}_${a.studentId}`)
        );

        for (const v of upcomingRevVouchers) {
          if (!v.classId || !v.lessonId) continue;
          if (!checkedInKeys.has(`${v.lessonId}_${v.studentId}`)) {
            prepaidCountByClass.set(
              v.classId,
              (prepaidCountByClass.get(v.classId) || 0) + 1
            );
          }
        }
      }
    }

    return {
      success: true,
      classes: rawClasses.map((c) => ({
        id: c.id,
        name: c.name,
        branchId: c.branchId,
        branchName: c.branch?.name || `Branch #${c.branchId}`,
        teacherName: c.teacher?.name || null,
        levelName: c.level?.name || null,
        pricePerCycle: Number(c.pricePerCycle || 0),
        prepaidCount: prepaidCountByClass.get(c.id) || 0,
      })),
    };
  } catch (error: any) {
    console.error("getRevisionClassOptionsAction error:", error);
    return {
      success: false,
      error: true,
      message: error.message || "فشل تحميل الأفواج.",
      classes: [],
    };
  }
}

/**
 * Returns upcoming/current selectable revision lesson dates for a class (merging
 * materialized recurring/extra rows with projected weekly recurring dates), plus
 * the group's suggested revision fee and already-booked dates for a given student.
 */
export async function getClassRevisionLessonOptionsAction(params: {
  classId?: number | null;
  lessonId?: number | null;
  studentId?: string | null;
  weeksAhead?: number;
}): Promise<{
  success: boolean;
  error?: boolean;
  message?: string;
  classInfo?: {
    id: number;
    name: string;
    branchId: number;
    branchName: string;
    teacherName: string | null;
    levelName: string | null;
    pricePerCycle: number;
  };
  suggestedFee: number;
  options: RevisionLessonOption[];
}> {
  try {
    const session = await getAuthSession();
    if (!session.userId && !session.rawRole) {
      return { success: false, error: true, message: "غير مصرح لك.", suggestedFee: 500, options: [] };
    }

    let resolvedClassId = params.classId ?? null;
    if (!resolvedClassId && params.lessonId) {
      const baseLesson = await prisma.lesson.findUnique({
        where: { id: params.lessonId },
        select: { classId: true },
      });
      resolvedClassId = baseLesson?.classId ?? null;
    }

    if (!resolvedClassId) {
      return {
        success: false,
        error: true,
        message: "الفوج غير محدد / Groupe introuvable.",
        suggestedFee: 500,
        options: [],
      };
    }

    const classRecord = await prisma.class.findUnique({
      where: { id: resolvedClassId },
      select: {
        id: true,
        name: true,
        branchId: true,
        pricePerCycle: true,
        isFormation: true,
        branch: { select: { id: true, name: true } },
        teacher: { select: { name: true } },
        level: { select: { name: true } },
      },
    });

    if (!classRecord) {
      return {
        success: false,
        error: true,
        message: "الفوج غير موجود / Groupe introuvable.",
        suggestedFee: 500,
        options: [],
      };
    }

    const [classLessons, latestRevisionVoucher] = await Promise.all([
      prisma.lesson.findMany({
        where: {
          OR: [
            { classId: resolvedClassId },
            { lessonGroups: { some: { classId: resolvedClassId } } },
          ],
        },
        select: {
          id: true,
          classId: true,
          branchId: true,
          branch: { select: { id: true, name: true } },
          startsAt: true,
          endsAt: true,
          isExtra: true,
          isCatchUp: true,
          isFree: true,
          isTeacherAbsent: true,
          isSingleOccurrence: true,
          recurrenceStartAt: true,
          recurrenceEndAt: true,
        },
        orderBy: { startsAt: "asc" },
      }),
      prisma.voucher.findFirst({
        where: {
          classId: resolvedClassId,
          paymentType: "REVISION_SESSION",
          isVoided: false,
          isRefund: false,
        },
        orderBy: { issuedAt: "desc" },
        select: { amount: true },
      }),
    ]);

    const allowedBranchIds = session.isOwner
      ? null
      : new Set<number>(session.branchIds);

    // Check branch permission: user must have access to the class's branch or at least one hosted lesson branch
    if (
      !session.isOwner &&
      !canUserAccessBranch(session.rawRole, session.branchIds, classRecord.branchId) &&
      !classLessons.some((l) => canUserAccessBranch(session.rawRole, session.branchIds, l.branchId))
    ) {
      return {
        success: false,
        error: true,
        message: "غير مصرح لك بالوصول إلى هذا الفوج / Accès non autorisé.",
        suggestedFee: 500,
        options: [],
      };
    }

    const bookedLessonIds = new Set<number>();
    const bookedDateSlotKeys = new Set<string>();

    if (params.studentId) {
      const lessonIdsForClass = classLessons.map((l) => l.id);
      const [studentRevVouchers, studentRevAttendances] = await Promise.all([
        prisma.voucher.findMany({
          where: {
            studentId: params.studentId,
            paymentType: "REVISION_SESSION",
            isVoided: false,
            isRefund: false,
            OR: [
              { classId: resolvedClassId },
              ...(lessonIdsForClass.length > 0 ? [{ lessonId: { in: lessonIdsForClass } }] : []),
            ],
          },
          select: {
            lessonId: true,
            amount: true,
            refunds: { select: { amount: true } },
            lesson: { select: { id: true, startsAt: true, endsAt: true, branchId: true } },
          },
        }),
        lessonIdsForClass.length > 0
          ? prisma.attendance.findMany({
              where: {
                studentId: params.studentId,
                lessonId: { in: lessonIdsForClass },
                isRevisionVisitor: true,
                status: "PRESENT",
              },
              select: {
                lessonId: true,
                lesson: { select: { startsAt: true, endsAt: true, branchId: true } },
              },
            })
          : Promise.resolve([]),
      ]);

      for (const v of studentRevVouchers) {
        const refunded = (v.refunds || []).reduce((s, r) => s + Number(r.amount || 0), 0);
        if (Number(v.amount || 0) - refunded <= 0) continue;
        if (v.lessonId) bookedLessonIds.add(v.lessonId);
        if (v.lesson) {
          const sInfo = getAlgiersDateInfo(v.lesson.startsAt);
          const eInfo = getAlgiersDateInfo(v.lesson.endsAt);
          bookedDateSlotKeys.add(
            `${sInfo.dateStr}|${sInfo.timeStr}|${eInfo.timeStr}|${v.lesson.branchId}`
          );
        }
      }
      for (const a of studentRevAttendances) {
        bookedLessonIds.add(a.lessonId);
        if (a.lesson) {
          const sInfo = getAlgiersDateInfo(a.lesson.startsAt);
          const eInfo = getAlgiersDateInfo(a.lesson.endsAt);
          bookedDateSlotKeys.add(
            `${sInfo.dateStr}|${sInfo.timeStr}|${eInfo.timeStr}|${a.lesson.branchId}`
          );
        }
      }
    }

    const options = buildRevisionLessonOptions({
      lessons: classLessons,
      currentLessonId: params.lessonId ?? null,
      weeksAhead: params.weeksAhead ?? 6,
      bookedLessonIds,
      bookedDateSlotKeys,
      allowedBranchIds,
    });

    const suggestedFee =
      latestRevisionVoucher && Number(latestRevisionVoucher.amount) > 0
        ? Number(latestRevisionVoucher.amount)
        : 500;

    return {
      success: true,
      classInfo: {
        id: classRecord.id,
        name: classRecord.name,
        branchId: classRecord.branchId,
        branchName: classRecord.branch?.name || `Branch #${classRecord.branchId}`,
        teacherName: classRecord.teacher?.name || null,
        levelName: classRecord.level?.name || null,
        pricePerCycle: Number(classRecord.pricePerCycle || 0),
      },
      suggestedFee,
      options,
    };
  } catch (error: any) {
    console.error("getClassRevisionLessonOptionsAction error:", error);
    return {
      success: false,
      error: true,
      message: error.message || "فشل تحميل حصص الفوج.",
      suggestedFee: 500,
      options: [],
    };
  }
}

/**
 * Searches candidate students for revision visitor attendance.
 * Enforces the rule: Students already enrolled in this class cannot be revision visitors.
 * Supports either a lessonId or a direct classId (for standalone Quick Revision entry).
 */
export async function searchRevisionVisitorCandidatesAction(
  currentLessonId: number | null,
  searchQuery: string,
  classIdOverride?: number | null
): Promise<{
  success: boolean;
  error?: boolean;
  message?: string;
  candidates: Array<{
    id: string;
    name: string;
    globalNumber: number;
    phone: string | null;
    branchName?: string | null;
    isAlreadyEnrolled: boolean;
  }>;
}> {
  try {
    const session = await getAuthSession();
    if (!session.userId && !session.rawRole) {
      return { success: false, error: true, message: "غير مصرح لك.", candidates: [] };
    }

    let targetClassIds: number[] = [];

    if (currentLessonId && currentLessonId > 0) {
      const currentLesson = await prisma.lesson.findUnique({
        where: { id: currentLessonId },
        select: {
          id: true,
          classId: true,
          branchId: true,
          lessonGroups: { select: { classId: true } },
        },
      });

      if (!currentLesson) {
        return { success: false, error: true, message: "الحصة غير موجودة.", candidates: [] };
      }

      targetClassIds = Array.from(
        new Set(
          [currentLesson.classId, ...(currentLesson.lessonGroups?.map((lg) => lg.classId) || [])].filter(
            Boolean
          )
        )
      );
    } else if (classIdOverride && classIdOverride > 0) {
      targetClassIds = [classIdOverride];
    } else {
      return { success: false, error: true, message: "الفوج أو الحصة غير محددة.", candidates: [] };
    }

    const trimmedQuery = searchQuery.trim();
    if (!trimmedQuery) {
      return { success: true, candidates: [] };
    }

    const cleanNumeric = trimmedQuery.replace(/[^0-9]/g, "");
    const hasNumeric = cleanNumeric.length > 0;
    const tokens = trimmedQuery.split(/\s+/).filter(Boolean);

    const searchConditions: any[] = [];
    searchConditions.push({ name: { contains: trimmedQuery, mode: "insensitive" } });

    if (tokens.length > 1) {
      const tokenConditions = tokens.map((tok) => {
        const variants = getArabicSearchVariants(tok);
        if (variants.length <= 1) {
          return { name: { contains: tok, mode: "insensitive" as const } };
        }
        return {
          OR: variants.map((v) => ({ name: { contains: v, mode: "insensitive" as const } })),
        };
      });
      searchConditions.push({ AND: tokenConditions });
    } else if (tokens.length === 1) {
      const singleVariants = getArabicSearchVariants(tokens[0]);
      if (singleVariants.length > 1) {
        searchConditions.push({
          OR: singleVariants.map((v) => ({ name: { contains: v, mode: "insensitive" as const } })),
        });
      }
    }

    if (hasNumeric) {
      const numVal = parseInt(cleanNumeric, 10);
      if (!isNaN(numVal) && numVal > 0 && numVal <= 2147483647) {
        searchConditions.push({ globalNumber: numVal });
      }
      if (cleanNumeric.length >= 2) {
        searchConditions.push({ phone: { contains: cleanNumeric } });
      }
    } else {
      searchConditions.push({ phone: { contains: trimmedQuery } });
    }

    const students = await prisma.student.findMany({
      where: {
        OR: searchConditions,
      },
      select: {
        id: true,
        name: true,
        globalNumber: true,
        phone: true,
        registeredBranch: {
          select: { name: true },
        },
        enrollments: {
          where: {
            classId: { in: targetClassIds },
            status: { in: ["ACTIVE", "SUSPENDED"] },
          },
          select: { id: true, classId: true },
        },
      },
      take: 30,
      orderBy: { name: "asc" },
    });

    const candidates = students.map((s) => ({
      id: s.id,
      name: s.name,
      globalNumber: s.globalNumber,
      phone: s.phone,
      branchName: s.registeredBranch?.name || null,
      isAlreadyEnrolled: s.enrollments.length > 0,
    }));

    return { success: true, candidates };
  } catch (error: any) {
    console.error("searchRevisionVisitorCandidatesAction error:", error);
    return { success: false, error: true, message: error.message || "فشل البحث.", candidates: [] };
  }
}

export interface RevisionSessionSelectionInput {
  lessonId?: number | null;
  templateLessonId?: number;
  targetDateStr?: string;
  amount: number;
  markPresentNow?: boolean;
}

/**
 * Records one or more revision sessions for a student in a single payment:
 * - Supports either existing student or new walk-in guest (creates Student without Enrollment).
 * - Resolves/materializes virtual upcoming recurring dates via resolveOrCreateLessonForDate.
 * - Issues ONE unified BON number (seriesId + number) with 1 REVISION_SESSION Voucher row per lessonId.
 * - Updates DailyLedger once with the combined cash received today.
 * - Marks Attendance as PRESENT (isRevisionVisitor = true) ONLY for sessions marked present now
 *   (today/past by default); future sessions stay in PREPAID state until admin confirms check-in.
 */
export async function recordRevisionVisitorAction(params: {
  lessonId?: number;
  classId?: number;
  studentId?: string;
  newStudentData?: { name: string; phone?: string };
  amount?: number;
  sessions?: RevisionSessionSelectionInput[];
}): Promise<{
  success: boolean;
  error?: boolean;
  message: string;
  voucher?: any;
  vouchers?: any[];
  sessionsSummary?: Array<{
    lessonId: number;
    voucherId: number;
    dateStr: string;
    displayDate: string;
    amount: number;
    checkedIn: boolean;
  }>;
  student?: any;
}> {
  try {
    const session = await getAuthSession();
    if (!session.userId && !session.rawRole) {
      return { success: false, error: true, message: "غير مصرح لك." };
    }

    const rawSelections: RevisionSessionSelectionInput[] =
      Array.isArray(params.sessions) && params.sessions.length > 0
        ? params.sessions
        : params.lessonId
        ? [
            {
              lessonId: params.lessonId,
              amount: Number(params.amount),
              markPresentNow: true,
            },
          ]
        : [];

    if (rawSelections.length === 0) {
      return {
        success: false,
        error: true,
        message: "يرجى اختيار حصة مراجعة واحدة على الأقل / Veuillez sélectionner au moins une séance.",
      };
    }

    if (rawSelections.length > 12) {
      return {
        success: false,
        error: true,
        message: "الحد الأقصى هو 12 حصة مراجعة في وصل واحد / Maximum 12 séances par reçu.",
      };
    }

    for (const sel of rawSelections) {
      const amt = Number(sel.amount);
      if (isNaN(amt) || amt <= 0) {
        return {
          success: false,
          error: true,
          message: "يرجى تحديد مبلغ صالح لكل حصة مراجعة / Montant invalide pour une séance.",
        };
      }
    }

    // 1. Resolve all selected sessions to concrete DB Lesson IDs
    const resolvedEntries: Array<{
      lessonId: number;
      amount: number;
      markPresentNow?: boolean;
    }> = [];
    const seenLessonIdSet = new Set<number>();

    for (const sel of rawSelections) {
      let resolvedId = sel.lessonId ?? null;
      if (!resolvedId) {
        if (!sel.templateLessonId || !sel.targetDateStr) {
          return {
            success: false,
            error: true,
            message: "بيانات تاريخ الحصة غير مكتملة / Informations de séance incomplètes.",
          };
        }
        resolvedId = await resolveOrCreateLessonForDate(
          sel.templateLessonId,
          sel.targetDateStr
        );
      }

      if (!resolvedId || seenLessonIdSet.has(resolvedId)) {
        return {
          success: false,
          error: true,
          message: "لا يمكن اختيار نفس الحصة مرتين في نفس الوصل / Impossible de sélectionner la même séance deux fois.",
        };
      }

      seenLessonIdSet.add(resolvedId);
      resolvedEntries.push({
        lessonId: resolvedId,
        amount: Math.round(Number(sel.amount) * 100) / 100,
        markPresentNow: sel.markPresentNow,
      });
    }

    // 2. Load and validate all resolved Lesson rows
    const resolvedLessons = await prisma.lesson.findMany({
      where: { id: { in: resolvedEntries.map((e) => e.lessonId) } },
      include: {
        branch: { select: { id: true, name: true } },
        class: { select: { id: true, name: true, branchId: true } },
        classroom: { select: { id: true, branchId: true } },
        lessonGroups: { select: { classId: true } },
      },
    });

    if (resolvedLessons.length !== resolvedEntries.length) {
      return {
        success: false,
        error: true,
        message: "إحدى الحصص المختارة غير موجودة / Une séance sélectionnée est introuvable.",
      };
    }

    const lessonById = new Map(resolvedLessons.map((l) => [l.id, l]));
    const orderedResolved = resolvedEntries
      .map((entry) => ({
        ...entry,
        lesson: lessonById.get(entry.lessonId)!,
      }))
      .sort(
        (a, b) =>
          new Date(a.lesson.startsAt).getTime() - new Date(b.lesson.startsAt).getTime()
      );

    const primaryLesson = orderedResolved[0].lesson;
    const expectedClassId = params.classId || primaryLesson.classId;
    const targetClassIds = new Set<number>([
      expectedClassId,
      primaryLesson.classId,
      ...(primaryLesson.lessonGroups?.map((lg) => lg.classId) || []),
    ]);

    for (const item of orderedResolved) {
      const l = item.lesson;
      const lessonClassSet = [l.classId, ...(l.lessonGroups?.map((lg) => lg.classId) || [])];
      const belongsToGroup = lessonClassSet.some((cid) => targetClassIds.has(cid));
      if (!belongsToGroup) {
        return {
          success: false,
          error: true,
          message: "يجب أن تنتمي جميع حصص المراجعة المختارة إلى نفس الفوج / Toutes les séances doivent appartenir au même groupe.",
        };
      }

      if (l.isFree || l.isTeacherAbsent) {
        return {
          success: false,
          error: true,
          message: "لا يمكن تسجيل دفع لحصة مجانية أو حصة غاب عنها الأستاذ / Séance gratuite ou prof absent.",
        };
      }

      const attendanceBranchId = l.branchId || l.classroom?.branchId;
      const hasBranchPermission =
        session.isOwner ||
        canUserAccessBranch(session.rawRole, session.branchIds, attendanceBranchId);

      if (!hasBranchPermission) {
        return {
          success: false,
          error: true,
          message: "غير مصرح لك بإضافة زوار في هذا الفرع / Accès non autorisé.",
        };
      }
    }

    const allTargetClassIds = Array.from(targetClassIds).filter(Boolean);

    let targetStudentId = params.studentId;
    let targetStudentName = "";
    let targetGlobalNumber = 0;

    if (targetStudentId) {
      // Rule: An enrolled student CANNOT be a revision visitor
      const existingEnrollment = await prisma.enrollment.findFirst({
        where: {
          studentId: targetStudentId,
          classId: { in: allTargetClassIds },
          status: { in: ["ACTIVE", "SUSPENDED"] },
        },
      });

      if (existingEnrollment) {
        return {
          success: false,
          error: true,
          message:
            "لا يمكن تسجيل تلميذ مسجل بالفعل كزائر مراجعة (يحضر باستهلاك رصيده العادي) / Cet élève est déjà inscrit dans ce groupe.",
        };
      }

      const existingStudent = await prisma.student.findUnique({
        where: { id: targetStudentId },
        select: { id: true, name: true, globalNumber: true },
      });
      if (!existingStudent) {
        return { success: false, error: true, message: "التلميذ غير موجود / Élève introuvable." };
      }
      targetStudentName = existingStudent.name;
      targetGlobalNumber = existingStudent.globalNumber;

      // Guardrail: prevent double-booking a student who already paid for one of these lessons
      const existingActiveRev = await prisma.voucher.findFirst({
        where: {
          studentId: targetStudentId,
          lessonId: { in: orderedResolved.map((r) => r.lessonId) },
          paymentType: "REVISION_SESSION",
          isVoided: false,
          isRefund: false,
        },
        include: {
          lesson: { select: { startsAt: true } },
        },
      });
      if (existingActiveRev) {
        const dupDate = existingActiveRev.lesson?.startsAt
          ? formatAlgiersDate(existingActiveRev.lesson.startsAt)
          : "";
        return {
          success: false,
          error: true,
          message: dupDate
            ? `هذا التلميذ دفع مسبقاً لحصة المراجعة بتاريخ ${dupDate} / Cet élève a déjà payé pour la séance du ${dupDate}.`
            : "هذا التلميذ دفع مسبقاً لإحدى هذه الحصص / Cet élève a déjà payé pour l'une de ces séances.",
        };
      }
    } else if (params.newStudentData && params.newStudentData.name?.trim()) {
      targetStudentName = params.newStudentData.name.trim();
    } else {
      return {
        success: false,
        error: true,
        message: "يرجى تحديد تلميذ أو إدخال بيانات الزائر / Veuillez sélectionner un élève.",
      };
    }

    const adminId = session.userId || session.rawRole || "admin";
    const activeBranch = await getActiveBranchId();
    const issuingBranchId = activeBranch || primaryLesson.branchId || 1;
    const targetBranchId = primaryLesson.branchId || primaryLesson.class?.branchId || 1;
    const isCrossBranch = issuingBranchId !== targetBranchId;
    const seriesScope = isCrossBranch ? "CROSS_BRANCH" : "LOCAL_LEVEL";

    const now = new Date();
    const todayDateStr = getAlgiersDateInfo(now).dateStr;
    const totalAmount = orderedResolved.reduce((sum, item) => sum + item.amount, 0);

    const createdVouchers: any[] = [];
    const sessionsSummary: Array<{
      lessonId: number;
      voucherId: number;
      dateStr: string;
      displayDate: string;
      amount: number;
      checkedIn: boolean;
    }> = [];
    let createdStudentResult: any = null;
    let sharedVoucherNumber = 0;

    await prisma.$transaction(async (tx) => {
      // 1. If new walk-in guest, create Student record once without Enrollment
      if (!targetStudentId) {
        const maxGlobal = await tx.student.aggregate({
          _max: { globalNumber: true },
        });
        targetGlobalNumber = (maxGlobal._max.globalNumber || 0) + 1;
        targetStudentId = `rev_guest_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

        createdStudentResult = await tx.student.create({
          data: {
            id: targetStudentId,
            globalNumber: targetGlobalNumber,
            name: targetStudentName,
            phone: params.newStudentData?.phone?.trim() || null,
            registeredBranchId: issuingBranchId,
            payerStatus: "NORMAL",
          },
        });
      } else {
        createdStudentResult = {
          id: targetStudentId,
          name: targetStudentName,
          globalNumber: targetGlobalNumber,
        };
      }

      // 2. Resolve ONE VoucherSeries and increment currentNumber ONCE (unified BON #)
      let series = await tx.voucherSeries.findFirst({
        where: {
          issuingBranchId,
          scope: seriesScope,
          ...(isCrossBranch ? { targetBranchId } : {}),
        },
        orderBy: { id: "asc" },
      });

      if (!series) {
        series = await tx.voucherSeries.create({
          data: {
            issuingBranchId,
            scope: seriesScope,
            targetBranchId: isCrossBranch ? targetBranchId : null,
            currentNumber: isCrossBranch ? 50 : 100,
          },
        });
      }

      const updatedSeries = await tx.voucherSeries.update({
        where: { id: series.id },
        data: { currentNumber: { increment: 1 } },
      });
      sharedVoucherNumber = updatedSeries.currentNumber;

      // 3. Create 1 REVISION_SESSION Voucher per resolved lesson sharing the same BON #
      for (const item of orderedResolved) {
        const rLesson = item.lesson;
        const lessonDateStr = getAlgiersDateInfo(rLesson.startsAt).dateStr;
        const shouldMarkPresent =
          item.markPresentNow !== undefined
            ? Boolean(item.markPresentNow)
            : lessonDateStr <= todayDateStr;

        const lessonTargetBranchId =
          rLesson.branchId || rLesson.class?.branchId || targetBranchId;

        const voucher = await tx.voucher.create({
          data: {
            seriesId: series.id,
            number: sharedVoucherNumber,
            studentId: targetStudentId,
            classId: rLesson.classId,
            lessonId: rLesson.id,
            issuingBranchId,
            targetBranchId: lessonTargetBranchId,
            paymentType: "REVISION_SESSION",
            amount: new Prisma.Decimal(item.amount),
            issuedBy: adminId,
            issuedAt: now,
            status: "ACTIVE",
            isVoided: false,
          },
          include: {
            student: true,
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
        });
        createdVouchers.push(voucher);

        if (shouldMarkPresent) {
          await tx.attendance.upsert({
            where: {
              studentId_lessonId: {
                studentId: targetStudentId,
                lessonId: rLesson.id,
              },
            },
            create: {
              studentId: targetStudentId,
              lessonId: rLesson.id,
              status: "PRESENT",
              isRevisionVisitor: true,
            },
            update: {
              status: "PRESENT",
              isRevisionVisitor: true,
            },
          });
        }

        sessionsSummary.push({
          lessonId: rLesson.id,
          voucherId: voucher.id,
          dateStr: lessonDateStr,
          displayDate: formatAlgiersDate(rLesson.startsAt),
          amount: item.amount,
          checkedIn: shouldMarkPresent,
        });
      }

      // 4. Update Daily Ledger ONCE for the combined cash collected today
      await upsertDailyLedger(tx, {
        branchId: issuingBranchId,
        date: now,
        type: "TUITION",
        amount: totalAmount,
      });

      // 5. Audit Log
      const checkedInLessonIds = sessionsSummary
        .filter((s) => s.checkedIn)
        .map((s) => s.lessonId);
      const prepaidLessonIds = sessionsSummary
        .filter((s) => !s.checkedIn)
        .map((s) => s.lessonId);

      await tx.auditLog.create({
        data: {
          action:
            sessionsSummary.length > 1
              ? "REVISION_VISITOR_MULTI_RECORDED"
              : "REVISION_VISITOR_RECORDED",
          entityType: "Attendance",
          entityId: `${primaryLesson.id}_${targetStudentId}`,
          branchId: issuingBranchId,
          userId: adminId,
          userName: adminId,
          details: JSON.stringify({
            lessonId: primaryLesson.id,
            lessonIds: sessionsSummary.map((s) => s.lessonId),
            checkedInLessonIds,
            prepaidLessonIds,
            studentId: targetStudentId,
            studentName: targetStudentName,
            amount: totalAmount,
            voucherNumber: sharedVoucherNumber,
            voucherId: createdVouchers[0]?.id,
            voucherIds: createdVouchers.map((v) => v.id),
            timestamp: now.toISOString(),
          }),
        },
      });
    });

    safeRevalidatePath("/admin");
    safeRevalidatePath("/list/attendance");
    for (const cid of allTargetClassIds) {
      safeRevalidatePath(`/list/attendance/class/${cid}`);
      safeRevalidatePath(`/list/payments/class/${cid}`);
    }
    for (const s of sessionsSummary) {
      safeRevalidatePath(`/list/attendance/take/${s.lessonId}`);
    }
    safeRevalidatePath(`/list/students/${targetStudentId}`);
    await revalidateFinancialRoutes({
      classId: primaryLesson.classId,
      studentId: targetStudentId,
      branchId: issuingBranchId,
    });

    const serializedVouchers = serializeForClient(createdVouchers);
    const bundledVoucher =
      serializedVouchers.length > 1
        ? buildVoucherBundleForPrint(serializedVouchers[0], serializedVouchers)
        : serializedVouchers[0];

    const isMulti = sessionsSummary.length > 1;
    return {
      success: true,
      error: false,
      message: isMulti
        ? `تم تسجيل ${sessionsSummary.length} حصص مراجعة في وصل موحّد #${sharedVoucherNumber} بنجاح / ${sessionsSummary.length} séances de révision enregistrées (Reçu #${sharedVoucherNumber}).`
        : "تم تسجيل زائر المراجعة واستخراج الوصل بنجاح / Visiteur de révision enregistré avec succès.",
      voucher: bundledVoucher,
      vouchers: serializedVouchers,
      sessionsSummary,
      student: createdStudentResult,
    };
  } catch (error: any) {
    console.error("recordRevisionVisitorAction error:", error);
    return {
      success: false,
      error: true,
      message: error.message || "فشل تسجيل زائر المراجعة / Échec de l'enregistrement.",
    };
  }
}

/**
 * Confirms arrival (check-in) for a pre-paid revision visitor on a lesson:
 * - Verifies an active non-voided REVISION_SESSION voucher exists for (studentId, lessonId).
 * - Creates/updates Attendance(PRESENT, isRevisionVisitor = true) so payroll counts this session.
 */
export async function checkInPrepaidRevisionVisitorAction(params: {
  lessonId: number;
  studentId: string;
}): Promise<{
  success: boolean;
  error?: boolean;
  message: string;
}> {
  try {
    const session = await getAuthSession();
    if (!session.userId && !session.rawRole) {
      return { success: false, error: true, message: "غير مصرح لك." };
    }

    const lesson = await prisma.lesson.findUnique({
      where: { id: params.lessonId },
      select: {
        id: true,
        classId: true,
        branchId: true,
        classroom: { select: { branchId: true } },
      },
    });
    if (!lesson) {
      return { success: false, error: true, message: "الحصة غير موجودة / Séance introuvable." };
    }

    const attendanceBranchId = lesson.branchId || lesson.classroom?.branchId;
    const hasBranchPermission =
      session.isOwner ||
      canUserAccessBranch(session.rawRole, session.branchIds, attendanceBranchId);
    if (!hasBranchPermission) {
      return { success: false, error: true, message: "غير مصرح لك بهذا الإجراء / Accès non autorisé." };
    }

    const activeVoucher = await prisma.voucher.findFirst({
      where: {
        studentId: params.studentId,
        lessonId: params.lessonId,
        paymentType: "REVISION_SESSION",
        isVoided: false,
        isRefund: false,
      },
      include: { refunds: true },
    });

    if (!activeVoucher) {
      return {
        success: false,
        error: true,
        message: "لا يوجد وصل مراجعة مدفوع مسبقاً لهذه الحصة / Aucun reçu prépayé trouvé pour cette séance.",
      };
    }

    const refunded = (activeVoucher.refunds || []).reduce(
      (sum, r) => sum + Number(r.amount || 0),
      0
    );
    if (Number(activeVoucher.amount) - refunded <= 0) {
      return {
        success: false,
        error: true,
        message: "تم استرداد هذا الوصل مسبقاً / Ce reçu a déjà été remboursé.",
      };
    }

    const adminId = session.userId || session.rawRole || "admin";

    await prisma.$transaction(async (tx) => {
      await tx.attendance.upsert({
        where: {
          studentId_lessonId: {
            studentId: params.studentId,
            lessonId: params.lessonId,
          },
        },
        create: {
          studentId: params.studentId,
          lessonId: params.lessonId,
          status: "PRESENT",
          isRevisionVisitor: true,
        },
        update: {
          status: "PRESENT",
          isRevisionVisitor: true,
        },
      });

      await tx.auditLog.create({
        data: {
          action: "REVISION_VISITOR_CHECKED_IN",
          entityType: "Attendance",
          entityId: `${params.lessonId}_${params.studentId}`,
          branchId: attendanceBranchId,
          userId: adminId,
          userName: adminId,
          details: JSON.stringify({
            lessonId: params.lessonId,
            studentId: params.studentId,
            voucherId: activeVoucher.id,
            voucherNumber: activeVoucher.number,
            amount: Number(activeVoucher.amount),
            timestamp: new Date().toISOString(),
          }),
        },
      });
    });

    safeRevalidatePath("/list/attendance");
    safeRevalidatePath(`/list/attendance/take/${lesson.id}`);
    safeRevalidatePath(`/list/attendance/class/${lesson.classId}`);
    safeRevalidatePath(`/list/students/${params.studentId}`);
    safeRevalidatePath("/list/payroll");

    return {
      success: true,
      error: false,
      message: "تم تأكيد حضور زائر المراجعة بنجاح / Présence du visiteur confirmée.",
    };
  } catch (error: any) {
    console.error("checkInPrepaidRevisionVisitorAction error:", error);
    return {
      success: false,
      error: true,
      message: error.message || "فشل تأكيد الحضور.",
    };
  }
}

/**
 * Reverts a revision visitor's check-in back to PREPAID status without voiding/refunding
 * their voucher (useful if marked present by mistake or before rescheduling).
 */
export async function undoRevisionVisitorCheckInAction(params: {
  lessonId: number;
  studentId: string;
}): Promise<{
  success: boolean;
  error?: boolean;
  message: string;
}> {
  try {
    const session = await getAuthSession();
    if (!session.userId && !session.rawRole) {
      return { success: false, error: true, message: "غير مصرح لك." };
    }

    const lesson = await prisma.lesson.findUnique({
      where: { id: params.lessonId },
      select: {
        id: true,
        classId: true,
        branchId: true,
        classroom: { select: { branchId: true } },
      },
    });
    if (!lesson) {
      return { success: false, error: true, message: "الحصة غير موجودة." };
    }

    const attendanceBranchId = lesson.branchId || lesson.classroom?.branchId;
    const hasBranchPermission =
      session.isOwner ||
      canUserAccessBranch(session.rawRole, session.branchIds, attendanceBranchId);
    if (!hasBranchPermission) {
      return { success: false, error: true, message: "غير مصرح لك بهذا الإجراء." };
    }

    const activeVoucher = await prisma.voucher.findFirst({
      where: {
        studentId: params.studentId,
        lessonId: params.lessonId,
        paymentType: "REVISION_SESSION",
        isVoided: false,
        isRefund: false,
      },
    });
    if (!activeVoucher) {
      return {
        success: false,
        error: true,
        message: "لا يمكن التراجع: الوصل غير نشط / Le reçu n'est plus actif.",
      };
    }

    const adminId = session.userId || session.rawRole || "admin";

    await prisma.$transaction(async (tx) => {
      await tx.attendance.deleteMany({
        where: {
          lessonId: params.lessonId,
          studentId: params.studentId,
          isRevisionVisitor: true,
        },
      });

      await tx.auditLog.create({
        data: {
          action: "REVISION_VISITOR_CHECKIN_UNDONE",
          entityType: "Attendance",
          entityId: `${params.lessonId}_${params.studentId}`,
          branchId: attendanceBranchId,
          userId: adminId,
          userName: adminId,
          details: JSON.stringify({
            lessonId: params.lessonId,
            studentId: params.studentId,
            voucherId: activeVoucher.id,
            timestamp: new Date().toISOString(),
          }),
        },
      });
    });

    safeRevalidatePath("/list/attendance");
    safeRevalidatePath(`/list/attendance/take/${lesson.id}`);
    safeRevalidatePath(`/list/attendance/class/${lesson.classId}`);
    safeRevalidatePath("/list/payroll");

    return {
      success: true,
      error: false,
      message: "تم إلغاء تأكيد الحضور مع الإبقاء على الدفع المسبق / Pointage annulé (reçu conservé en prépayé).",
    };
  } catch (error: any) {
    console.error("undoRevisionVisitorCheckInAction error:", error);
    return {
      success: false,
      error: true,
      message: error.message || "فشل التراجع عن الحضور.",
    };
  }
}

/**
 * Reschedules an unredeemed (PREPAID) revision voucher to another date of the same group.
 * Cash stays untouched in DailyLedger on the original payment date.
 */
export async function reschedulePrepaidRevisionAction(params: {
  voucherId: number;
  targetLessonId?: number | null;
  templateLessonId?: number;
  targetDateStr?: string;
  reason?: string;
}): Promise<{
  success: boolean;
  error?: boolean;
  message: string;
  newLessonId?: number;
}> {
  try {
    const session = await getAuthSession();
    if (!session.userId && !session.rawRole) {
      return { success: false, error: true, message: "غير مصرح لك." };
    }

    const voucher = await prisma.voucher.findUnique({
      where: { id: params.voucherId },
      include: {
        lesson: {
          select: {
            id: true,
            classId: true,
            branchId: true,
            startsAt: true,
            lessonGroups: { select: { classId: true } },
          },
        },
        refunds: true,
      },
    });

    if (
      !voucher ||
      voucher.paymentType !== "REVISION_SESSION" ||
      voucher.isVoided ||
      voucher.isRefund
    ) {
      return {
        success: false,
        error: true,
        message: "وصل المراجعة غير صالح أو ملغى / Reçu de révision invalide ou annulé.",
      };
    }

    const refunded = (voucher.refunds || []).reduce(
      (s, r) => s + Number(r.amount || 0),
      0
    );
    if (Number(voucher.amount) - refunded <= 0) {
      return {
        success: false,
        error: true,
        message: "هذا الوصل مسترجع بالفعل / Ce reçu est déjà remboursé.",
      };
    }

    const oldLessonId = voucher.lessonId;
    const oldBranchId = voucher.lesson?.branchId || voucher.targetBranchId;
    if (
      !session.isOwner &&
      !canUserAccessBranch(session.rawRole, session.branchIds, oldBranchId)
    ) {
      return { success: false, error: true, message: "غير مصرح لك بهذا الإجراء." };
    }

    if (oldLessonId) {
      const checkedInAtt = await prisma.attendance.findFirst({
        where: {
          lessonId: oldLessonId,
          studentId: voucher.studentId,
          isRevisionVisitor: true,
          status: "PRESENT",
        },
      });
      if (checkedInAtt) {
        return {
          success: false,
          error: true,
          message:
            "التلميذ مسجل كحاضر في هذه الحصة بالفعل — يرجى التراجع عن الحضور أولاً قبل التأجيل / L'élève est déjà pointé présent ; annulez d'abord le pointage avant de reporter.",
        };
      }
    }

    let resolvedTargetLessonId = params.targetLessonId ?? null;
    if (!resolvedTargetLessonId) {
      if (!params.templateLessonId || !params.targetDateStr) {
        return {
          success: false,
          error: true,
          message: "يرجى اختيار التاريخ الجديد / Veuillez choisir la nouvelle date.",
        };
      }
      resolvedTargetLessonId = await resolveOrCreateLessonForDate(
        params.templateLessonId,
        params.targetDateStr
      );
    }

    if (!resolvedTargetLessonId || resolvedTargetLessonId === oldLessonId) {
      return {
        success: false,
        error: true,
        message: "يرجى اختيار حصة مختلفة عن الحصة الحالية / Veuillez choisir une autre séance.",
      };
    }

    const targetLesson = await prisma.lesson.findUnique({
      where: { id: resolvedTargetLessonId },
      include: {
        lessonGroups: { select: { classId: true } },
        classroom: { select: { branchId: true } },
      },
    });
    if (!targetLesson || targetLesson.isFree || targetLesson.isTeacherAbsent) {
      return {
        success: false,
        error: true,
        message: "الحصة المستهدفة غير صالحة / Séance cible indisponible.",
      };
    }

    const targetBranchId = targetLesson.branchId || targetLesson.classroom?.branchId;
    if (
      !session.isOwner &&
      !canUserAccessBranch(session.rawRole, session.branchIds, targetBranchId)
    ) {
      return { success: false, error: true, message: "غير مصرح لك بهذا الفرع." };
    }

    // Verify same class cohort
    const sourceClassIds = new Set<number>(
      [
        voucher.classId,
        voucher.lesson?.classId,
        ...(voucher.lesson?.lessonGroups?.map((lg) => lg.classId) || []),
      ].filter((id): id is number => Boolean(id))
    );
    const targetClassIds = [
      targetLesson.classId,
      ...(targetLesson.lessonGroups?.map((lg) => lg.classId) || []),
    ];
    if (!targetClassIds.some((cid) => sourceClassIds.has(cid))) {
      return {
        success: false,
        error: true,
        message: "يجب أن تكون الحصة الجديدة ضمن نفس الفوج / La nouvelle séance doit appartenir au même groupe.",
      };
    }

    // Guard against double-booking the destination lesson
    const existingTargetVoucher = await prisma.voucher.findFirst({
      where: {
        studentId: voucher.studentId,
        lessonId: targetLesson.id,
        paymentType: "REVISION_SESSION",
        isVoided: false,
        isRefund: false,
      },
    });
    if (existingTargetVoucher) {
      return {
        success: false,
        error: true,
        message: "التلميذ لديه بالفعل حصة مراجعة مدفوعة في ذلك التاريخ / L'élève dispose déjà d'une révision payée à cette date.",
      };
    }

    const adminId = session.userId || session.rawRole || "admin";
    const now = new Date();
    const oldDateFmt = voucher.lesson?.startsAt
      ? formatAlgiersDate(voucher.lesson.startsAt)
      : String(oldLessonId ?? "");
    const newDateFmt = formatAlgiersDate(targetLesson.startsAt);
    const reasonText =
      params.reason?.trim() || `تأجيل حصة المراجعة من ${oldDateFmt} إلى ${newDateFmt}`;

    await prisma.$transaction(async (tx) => {
      await tx.voucher.update({
        where: { id: voucher.id },
        data: {
          lessonId: targetLesson.id,
          targetBranchId: targetLesson.branchId || voucher.targetBranchId,
          lastEditedBy: adminId,
          lastEditedAt: now,
        },
      });

      await tx.voucherEdit.create({
        data: {
          voucherId: voucher.id,
          editedBy: adminId,
          editedAt: now,
          fieldName: "lessonId",
          oldValue: `${oldLessonId ?? ""} (${oldDateFmt})`,
          newValue: `${targetLesson.id} (${newDateFmt})`,
          reason: reasonText,
        },
      });

      await tx.auditLog.create({
        data: {
          action: "REVISION_VISITOR_RESCHEDULED",
          entityType: "Voucher",
          entityId: String(voucher.id),
          branchId: targetLesson.branchId,
          userId: adminId,
          userName: adminId,
          oldValue: oldDateFmt,
          newValue: newDateFmt,
          details: JSON.stringify({
            voucherId: voucher.id,
            voucherNumber: voucher.number,
            studentId: voucher.studentId,
            oldLessonId,
            newLessonId: targetLesson.id,
            oldDate: oldDateFmt,
            newDate: newDateFmt,
            reason: reasonText,
            timestamp: now.toISOString(),
          }),
        },
      });
    });

    safeRevalidatePath("/list/attendance");
    if (oldLessonId) safeRevalidatePath(`/list/attendance/take/${oldLessonId}`);
    safeRevalidatePath(`/list/attendance/take/${targetLesson.id}`);
    if (voucher.classId) safeRevalidatePath(`/list/attendance/class/${voucher.classId}`);
    safeRevalidatePath(`/list/students/${voucher.studentId}`);

    return {
      success: true,
      error: false,
      newLessonId: targetLesson.id,
      message: `تم تأجيل حصة المراجعة بنجاح إلى ${newDateFmt} / Séance reportée au ${newDateFmt}.`,
    };
  } catch (error: any) {
    console.error("reschedulePrepaidRevisionAction error:", error);
    return {
      success: false,
      error: true,
      message: error.message || "فشل تأجيل حصة المراجعة.",
    };
  }
}

/**
 * Removes/cancels a single revision session (checked-in OR pre-paid) for a student on a lesson:
 * - Deletes the Attendance record if checked in.
 * - Accounting-safe reversal for THIS lesson's voucher row only (never touches sibling dates in a bundle):
 *   - Same calendar day as voucher.issuedAt: voids voucher and reverses issuedAt's TUITION DailyLedger.
 *   - Later calendar day: creates a proper Refund + REFUND series voucher + today's REFUND DailyLedger
 *     entry so the earlier day's closed cash box stays untouched.
 */
export async function removeRevisionVisitorAction(params: {
  lessonId: number;
  studentId: string;
  voucherId?: number;
  reason?: string;
}): Promise<{
  success: boolean;
  error?: boolean;
  mode?: "VOIDED" | "REFUNDED";
  refundVoucher?: any;
  message: string;
}> {
  try {
    const session = await getAuthSession();
    if (!session.userId && !session.rawRole) {
      return { success: false, error: true, message: "غير مصرح لك." };
    }

    const lesson = await prisma.lesson.findUnique({
      where: { id: params.lessonId },
      select: {
        id: true,
        branchId: true,
        classId: true,
        startsAt: true,
        classroom: { select: { branchId: true } },
      },
    });

    if (!lesson) {
      return { success: false, error: true, message: "الحصة غير موجودة." };
    }

    const attendanceBranchId = lesson.branchId || lesson.classroom?.branchId;
    const hasBranchPermission =
      session.isOwner ||
      canUserAccessBranch(session.rawRole, session.branchIds, attendanceBranchId);

    if (!hasBranchPermission) {
      return { success: false, error: true, message: "غير مصرح لك بهذا الإجراء." };
    }

    const adminId = session.userId || session.rawRole || "admin";
    const refundDisbursingBranchId = await resolveRefundDisbursingBranchId(
      session,
      attendanceBranchId || 1
    );
    const now = new Date();
    const todayDateStr = getAlgiersDateInfo(now).dateStr;
    const reasonText =
      params.reason?.trim() || "إلغاء حصة مراجعة / Annulation séance de révision";

    let actionMode: "VOIDED" | "REFUNDED" = "VOIDED";
    let createdRefundVoucher: any = null;
    const affectedBranches = new Set<number>();

    const txResult = await prisma.$transaction(async (tx) => {
      let txMode: "VOIDED" | "REFUNDED" = "VOIDED";
      let txRefundVoucher: any = null;
      // 1. Delete Attendance row if checked in
      await tx.attendance.deleteMany({
        where: {
          lessonId: params.lessonId,
          studentId: params.studentId,
          isRevisionVisitor: true,
        },
      });

      // 2. Find matching active REVISION_SESSION voucher(s) for THIS lesson only
      const vouchers = await tx.voucher.findMany({
        where: {
          ...(params.voucherId ? { id: params.voucherId } : {}),
          studentId: params.studentId,
          lessonId: params.lessonId,
          paymentType: "REVISION_SESSION",
          isVoided: false,
          isRefund: false,
        },
        include: { refunds: true },
      });

      for (const v of vouchers) {
        affectedBranches.add(v.issuingBranchId);
        const alreadyRefunded = (v.refunds || []).reduce(
          (sum, r) => sum + Number(r.amount || 0),
          0
        );
        const netPaid = Math.max(0, Number(v.amount) - alreadyRefunded);
        const issuedDateStr = getAlgiersDateInfo(v.issuedAt).dateStr;
        const isSameDay = issuedDateStr === todayDateStr;
        const canVoidSameCashbox = isSameDay && v.issuingBranchId === refundDisbursingBranchId;

        if (canVoidSameCashbox) {
          await tx.voucher.update({
            where: { id: v.id },
            data: {
              isVoided: true,
              status: "VOIDED",
              lastEditedBy: adminId,
              lastEditedAt: now,
            },
          });

          await tx.voucherEdit.create({
            data: {
              voucherId: v.id,
              editedBy: adminId,
              editedAt: now,
              fieldName: "isVoided",
              oldValue: "false",
              newValue: "true",
              reason: reasonText,
            },
          });

          if (netPaid > 0) {
            await upsertDailyLedger(tx, {
              branchId: v.issuingBranchId,
              date: v.issuedAt,
              type: "TUITION",
              amount: -netPaid,
            });
          }
        } else {
          txMode = "REFUNDED";
          let refundVoucherNumber: number | null = null;
          const refundBranchId = refundDisbursingBranchId || v.issuingBranchId;
          affectedBranches.add(refundBranchId);

          if (netPaid > 0) {
            let refundSeries = await tx.voucherSeries.findFirst({
              where: {
                issuingBranchId: refundBranchId,
                scope: "REFUND",
              },
              orderBy: { id: "asc" },
            });

            if (!refundSeries) {
              refundSeries = await tx.voucherSeries.create({
                data: {
                  issuingBranchId: refundBranchId,
                  scope: "REFUND",
                  targetBranchId: null,
                  currentNumber: 0,
                },
              });
            }

            const updatedRefundSeries = await tx.voucherSeries.update({
              where: { id: refundSeries.id },
              data: { currentNumber: { increment: 1 } },
            });
            refundVoucherNumber = updatedRefundSeries.currentNumber;

            txRefundVoucher = await tx.voucher.create({
              data: {
                seriesId: refundSeries.id,
                number: refundVoucherNumber,
                studentId: v.studentId,
                classId: v.classId,
                lessonId: v.lessonId,
                issuingBranchId: refundBranchId,
                targetBranchId: v.targetBranchId,
                paymentType: "REVISION_SESSION",
                amount: new Prisma.Decimal(netPaid),
                isPartial: false,
                isRefund: true,
                refundForVoucherId: v.id,
                issuedBy: adminId,
                issuedAt: now,
                isVoided: false,
                status: "REFUND",
                trimesterId: v.trimesterId,
              },
              include: {
                student: true,
                lesson: { select: { id: true, startsAt: true, endsAt: true } },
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
            });

            await tx.refund.create({
              data: {
                voucherId: v.id,
                amount: new Prisma.Decimal(netPaid),
                reason: reasonText,
                refundedBy: adminId,
                refundedAt: now,
              },
            });

            await upsertDailyLedger(tx, {
              branchId: refundBranchId,
              date: now,
              type: "REFUND",
              amount: netPaid,
            });
          }

          await tx.voucher.update({
            where: { id: v.id },
            data: {
              remainingBalance: new Prisma.Decimal(0),
              isVoided: true,
              status: "REFUNDED",
              lastEditedBy: adminId,
              lastEditedAt: now,
            },
          });

          await tx.voucherEdit.create({
            data: {
              voucherId: v.id,
              editedBy: adminId,
              editedAt: now,
              fieldName: "refund_full",
              oldValue: `${netPaid} DZD`,
              newValue: refundVoucherNumber
                ? `0 DZD (استرداد عبر وصل #${refundVoucherNumber})`
                : "0 DZD",
              reason: reasonText,
            },
          });
        }
      }

      // 3. Audit log
      await tx.auditLog.create({
        data: {
          action: "REVISION_VISITOR_REMOVED",
          entityType: "Attendance",
          entityId: `${params.lessonId}_${params.studentId}`,
          branchId: attendanceBranchId,
          userId: adminId,
          userName: adminId,
          details: JSON.stringify({
            lessonId: params.lessonId,
            studentId: params.studentId,
            mode: txMode,
            voidedVouchersCount: vouchers.length,
            refundVoucherId: txRefundVoucher?.id ?? null,
            reason: reasonText,
            timestamp: now.toISOString(),
          }),
        },
      });

      return { txMode, txRefundVoucher };
    });
    actionMode = txResult.txMode;
    createdRefundVoucher = txResult.txRefundVoucher;

    safeRevalidatePath("/admin");
    safeRevalidatePath("/list/attendance");
    safeRevalidatePath(`/list/attendance/take/${lesson.id}`);
    safeRevalidatePath(`/list/attendance/class/${lesson.classId}`);
    safeRevalidatePath(`/list/payments/class/${lesson.classId}`);
    safeRevalidatePath(`/list/students/${params.studentId}`);
    safeRevalidatePath("/list/payroll");
    for (const branchId of affectedBranches) {
      await revalidateFinancialRoutes({
        classId: lesson.classId,
        studentId: params.studentId,
        branchId,
      });
    }

    return {
      success: true,
      error: false,
      mode: actionMode,
      refundVoucher: createdRefundVoucher ? serializeForClient(createdRefundVoucher) : undefined,
      message:
        actionMode === "REFUNDED"
          ? "تم إلغاء حصة المراجعة وتسجيل وصل الاسترداد في صندوق اليوم / Séance annulée et remboursement enregistré sur la caisse du jour."
          : "تم إلغاء زائر المراجعة بنجاح / Visiteur de révision annulé avec succès.",
    };
  } catch (error: any) {
    console.error("removeRevisionVisitorAction error:", error);
    return {
      success: false,
      error: true,
      message: error.message || "فشل إلغاء زائر المراجعة.",
    };
  }
}

// =================================================================
// STUDENT RAPID ENROLLMENT & DUPLICATE PROTECTION ACTIONS
// =================================================================

/**
 * Checks if any existing student has the same first name, surname, phone, or birthday.
 * Uses smart Arabic and Latin normalization, token-set matching, compound prefix resolution,
 * phone number normalization, and birthday comparison.
 */
export async function checkStudentDuplicateAction({
  name,
  surname,
  phone,
  parentPhoneNumbers,
  birthday,
  excludeStudentId,
}: {
  name: string;
  surname: string;
  phone?: string | null;
  parentPhoneNumbers?: string[] | null;
  birthday?: string | Date | null;
  excludeStudentId?: string;
}): Promise<{
  hasDuplicate: boolean;
  isExact: boolean;
  duplicates: DuplicateStudentCandidate[];
}> {
  try {
    const cleanName = name ? name.trim() : "";
    const cleanSurname = surname ? surname.trim() : "";
    const normFirst = normalizeStudentName(cleanName);
    const normLast = normalizeStudentName(cleanSurname);
    const cleanPhone = cleanPhoneNumber(phone);
    const cleanParentPhones = (parentPhoneNumbers || [])
      .map(cleanPhoneNumber)
      .filter((p) => p.length >= 8);

    const hasNameInput = normFirst.length >= 2 || normLast.length >= 2;
    const hasPhoneInput = cleanPhone.length >= 8 || cleanParentPhones.length > 0;

    if (!hasNameInput && !hasPhoneInput) {
      return { hasDuplicate: false, isExact: false, duplicates: [] };
    }

    // Build targeted conditions to pull candidate pool without getting truncated by common names
    const orClauses: any[] = [];

    // Clause 1: High-specificity name match (contains both surname AND name)
    if (cleanSurname.length >= 2 && cleanName.length >= 2) {
      orClauses.push({
        AND: [
          { name: { contains: cleanSurname, mode: "insensitive" } },
          { name: { contains: cleanName, mode: "insensitive" } },
        ],
      });
    }

    // Clause 2: Distinctive tokens for compound names (e.g. "Ben Ali", "Abd El Kader", "Ait Ahmed")
    const surnameTokens = tokenizeStudentName(cleanSurname).filter((t) => t.length >= 3);
    const nameTokens = tokenizeStudentName(cleanName).filter((t) => t.length >= 3);

    for (const st of surnameTokens) {
      for (const nt of nameTokens) {
        orClauses.push({
          AND: [
            { name: { contains: st, mode: "insensitive" } },
            { name: { contains: nt, mode: "insensitive" } },
          ],
        });
      }
    }

    // Clause 3: Fallback single surname search (if surname is distinctive >= 3 chars)
    if (cleanSurname.length >= 3) {
      orClauses.push({
        name: { contains: cleanSurname, mode: "insensitive" },
      });
    }

    // Clause 4: Fallback single first name search if surname is missing/short
    if (cleanSurname.length < 3 && cleanName.length >= 3) {
      orClauses.push({
        name: { contains: cleanName, mode: "insensitive" },
      });
    }

    // Clause 5: Phone match
    if (cleanPhone.length >= 8) {
      const phoneTail = cleanPhone.slice(-8);
      orClauses.push({ phone: { contains: phoneTail } });
      orClauses.push({
        parentPhoneNumbers: { some: { phone: { contains: phoneTail } } },
      });
    }

    // Clause 6: Parent phone matches
    for (const pp of cleanParentPhones) {
      const ppTail = pp.slice(-8);
      orClauses.push({ phone: { contains: ppTail } });
      orClauses.push({
        parentPhoneNumbers: { some: { phone: { contains: ppTail } } },
      });
    }

    if (orClauses.length === 0) {
      return { hasDuplicate: false, isExact: false, duplicates: [] };
    }

    const candidates = await prisma.student.findMany({
      where: {
        AND: [
          excludeStudentId ? { id: { not: excludeStudentId } } : {},
          { OR: orClauses },
        ],
      },
      include: {
        registeredBranch: { select: { name: true } },
        enrollments: {
          include: {
            class: { select: { id: true, name: true } },
          },
        },
        parentPhoneNumbers: { select: { phone: true } },
      },
      take: 60,
    });

    const evaluatedDuplicates: DuplicateStudentCandidate[] = [];
    let isExactFound = false;

    for (const cand of candidates) {
      const match = evaluateDuplicateMatch({
        targetName: cleanName,
        targetSurname: cleanSurname,
        targetPhone: phone,
        targetParentPhones: cleanParentPhones,
        targetBirthday: birthday ? String(birthday) : undefined,
        candidate: cand,
      });

      if (match) {
        if (match.isExactName) isExactFound = true;
        evaluatedDuplicates.push(match);
      }
    }

    // Sort by highest similarity / relevance first
    evaluatedDuplicates.sort((a, b) => b.similarityScore - a.similarityScore);

    return {
      hasDuplicate: evaluatedDuplicates.length > 0,
      isExact: isExactFound,
      duplicates: evaluatedDuplicates.slice(0, 5),
    };
  } catch (err) {
    console.error("checkStudentDuplicateAction error:", err);
    return { hasDuplicate: false, isExact: false, duplicates: [] };
  }
}

/**
 * Fast search for existing registered students to enroll in a group.
 */
export async function searchStudentsForEnrollmentAction({
  query,
  classId,
}: {
  query: string;
  classId: number;
}): Promise<{
  success: boolean;
  candidates: Array<{
    id: string;
    globalNumber: number;
    name: string;
    phone: string | null;
    branchName: string;
    classes: string[];
    isAlreadyEnrolled: boolean;
    transferableInfo?: {
      fromEnrollmentId: number;
      fromClassId: number;
      fromClassName: string;
      transferableSessions: number;
      openEndedHeldSessions: number;
    } | null;
    priorRevisionInfo?: {
      revisionCount: number;
      lastRevisionAt: string | null;
      gapLessonsCount: number;
    } | null;
  }>;
  message?: string;
}> {
  try {
    const trimmed = query ? query.trim() : "";
    if (!trimmed) {
      return { success: true, candidates: [] };
    }

    const [targetClass, targetClassLessons] = await Promise.all([
      prisma.class.findUnique({
        where: { id: classId },
        select: { id: true, levelId: true, formationLevelId: true, isFormation: true },
      }),
      prisma.lesson.findMany({
        where: {
          OR: [{ classId }, { lessonGroups: { some: { classId } } }],
          isFree: false,
          isTeacherAbsent: false,
        },
        select: { id: true, startsAt: true, isFree: true, isTeacherAbsent: true },
        orderBy: { startsAt: "asc" },
      }),
    ]);

    const isNumeric = !isNaN(Number(trimmed));

    const students = await prisma.student.findMany({
      where: {
        OR: [
          { name: { contains: trimmed, mode: "insensitive" } },
          ...(isNumeric ? [{ globalNumber: Number(trimmed) }] : []),
          { phone: { contains: trimmed } },
        ],
      },
      include: {
        registeredBranch: { select: { name: true } },
        family: {
          include: {
            payerStudent: {
              include: {
                enrollments: { select: { classId: true, status: true } },
              },
            },
          },
        },
        vouchers: {
          where: { isVoided: false, isRefund: false, paymentType: "TUITION_4SESSION" },
          include: { refunds: true },
        },
        attendances: {
          where: { lesson: { isFree: false } },
          select: {
            lessonId: true,
            status: true,
            isRevisionVisitor: true,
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
          select: {
            missedLessonId: true,
            catchUpLessonId: true,
            missedLesson: { select: { classId: true } },
          },
        },
        enrollments: {
          include: {
            class: {
              select: {
                id: true,
                name: true,
                levelId: true,
                formationLevelId: true,
                pricePerCycle: true,
                isFormation: true,
                teacherId: true,
                teacher: {
                  select: {
                    id: true,
                    TeacherPayRate: {
                      orderBy: { effectiveFrom: "desc" },
                      take: 1,
                    },
                  },
                },
                teacherClassRates: true,
              },
            },
            transfersFrom: true,
            transfersTo: true,
            payerHistory: { orderBy: { effectiveFrom: "asc" } },
          },
        },
      },
      take: 15,
      orderBy: { name: "asc" },
    });

    const candidates = students.map((s) => {
      let bestTransfer: {
        fromEnrollmentId: number;
        fromClassId: number;
        fromClassName: string;
        transferableSessions: number;
        openEndedHeldSessions: number;
      } | null = null;

      if (targetClass) {
        for (const enr of s.enrollments || []) {
          if (enr.class.id === classId) continue;
          if (enr.status === "TRANSFERRED" || enr.status === "UNENROLLED") continue;

          const isSameLevel = targetClass.isFormation
            ? Boolean(enr.class.isFormation && enr.class.formationLevelId === targetClass.formationLevelId)
            : Boolean(!enr.class.isFormation && enr.class.levelId === targetClass.levelId);

          if (!isSameLevel) continue;

          const cls = enr.class;
          const payerId = s.family?.payerStudentId;
          const isPayerInClass = Boolean(
            payerId &&
            payerId !== s.id &&
            (s.family as any)?.payerStudent?.enrollments?.some(
              (pe: any) => pe.classId === cls.id && (pe.status === "ACTIVE" || !pe.status)
            )
          );
          const siblingDiscountPct = isPayerInClass ? Number((s.family as any)?.discountPercentage ?? 50) : 0;
          const isSiblingWaived100 = isPayerInClass && siblingDiscountPct >= 100;
          const vTuition = (s.vouchers || []).filter((v: any) => v.classId === cls.id || !v.classId);
          const vAtts = (s.attendances || []).filter(
            (a: any) => !a.isRevisionVisitor && a.lesson.classId === cls.id
          );
          const vCatchUps = (s.catchUpAttendances || []).filter(
            (cu: any) => cu.missedLesson?.classId === cls.id
          );

          const teacherId = cls.teacherId || cls.teacher?.id;
          const teacherClassOverride = (cls.teacherClassRates as any[])?.find(
            (tcr: any) => tcr.teacherId === teacherId
          )?.percentage;
          const teacherPercentage = teacherClassOverride != null
            ? Number(teacherClassOverride)
            : cls.teacher?.TeacherPayRate?.[0]?.percentageOfSessionFee
              ? Number(cls.teacher.TeacherPayRate[0].percentageOfSessionFee)
              : null;

          const metrics = computeStudentCreditAndSessions({
            pricePerCycle: Number(cls.pricePerCycle || 0),
            isFormation: Boolean(cls.isFormation),
            payerStatus: enr.payerStatus || s.payerStatus || "NORMAL",
            discountType: (enr as any).discountType,
            discountValue: (enr as any).discountValue,
            payerHistory: (enr as any).payerHistory,
            siblingDiscountPercentage: siblingDiscountPct,
            isSiblingWaived: isSiblingWaived100,
            tuitionVouchers: vTuition,
            transfersIn: enr.transfersTo || [],
            transfersOut: enr.transfersFrom || [],
            creditResetOffset: Number(enr.creditResetOffset || 0),
            attendances: vAtts,
            catchUps: vCatchUps,
            teacherPercentage,
            enrolledAt: enr.enrolledAt,
            enrollmentStatus: enr.status,
          });

          if (metrics.transferableSessions > 0) {
            if (!bestTransfer || metrics.transferableSessions > bestTransfer.transferableSessions) {
              bestTransfer = {
                fromEnrollmentId: enr.id,
                fromClassId: cls.id,
                fromClassName: cls.name,
                transferableSessions: metrics.transferableSessions,
                openEndedHeldSessions: metrics.openEndedHeldSessions,
              };
            }
          }
        }
      }

      const targetClassAtts = (s.attendances || []).filter(
        (a: any) =>
          a.lesson.classId === classId ||
          a.lesson.lessonGroups?.some((lg: any) => lg.classId === classId)
      );
      const targetClassRevisions = targetClassAtts.filter((a: any) => a.isRevisionVisitor);
      let priorRevisionInfo: {
        revisionCount: number;
        lastRevisionAt: string | null;
        gapLessonsCount: number;
      } | null = null;

      if (targetClassRevisions.length > 0) {
        const revTimes = targetClassRevisions
          .map((r: any) => new Date(r.lesson.startsAt).getTime())
          .filter((ms: number) => !isNaN(ms))
          .sort((a: number, b: number) => a - b);
        const earliestRevMs = revTimes[0];
        const latestRevMs = revTimes[revTimes.length - 1];
        const nowThresholdMs = Date.now() - 2 * 60 * 60 * 1000;
        const revLessonIdSet = new Set(targetClassRevisions.map((r: any) => r.lessonId));
        const gapCount = (targetClassLessons || []).filter((l) => {
          if (revLessonIdSet.has(l.id)) return false;
          const ms = new Date(l.startsAt).getTime();
          return !isNaN(ms) && ms > earliestRevMs && ms < nowThresholdMs;
        }).length;

        priorRevisionInfo = {
          revisionCount: targetClassRevisions.length,
          lastRevisionAt: latestRevMs ? new Date(latestRevMs).toISOString() : null,
          gapLessonsCount: gapCount,
        };
      }

      return {
        id: s.id,
        globalNumber: s.globalNumber,
        name: s.name,
        phone: s.phone,
        branchName: s.registeredBranch?.name || "Siège",
        classes: s.enrollments.map((e) => e.class.name),
        isAlreadyEnrolled: s.enrollments.some(
          (e) => e.class.id === classId && (e.status === "ACTIVE" || e.status === "SUSPENDED")
        ),
        transferableInfo: bestTransfer,
        priorRevisionInfo,
      };
    });

    return { success: true, candidates };
  } catch (err: any) {
    console.error("searchStudentsForEnrollmentAction error:", err);
    return { success: false, candidates: [], message: err.message || "Erreur de recherche" };
  }
}

/**
 * Enrolls an existing registered student into a class/group with one click.
 */
export async function enrollStudentInClassAction({
  studentId,
  classId,
}: {
  studentId: string;
  classId: number;
}): Promise<{
  success: boolean;
  error: boolean;
  message: string;
  blockedByDebt?: boolean;
  debtBreakdown?: SuspensionDebtBreakdown;
  className?: string;
  student?: {
    id: string;
    globalNumber: number;
    name: string;
    phone: string | null;
  };
}> {
  try {
    const session = await getAuthSession();
    if (!session.can("create", "student") && !session.isOwner && !session.isBranchAdmin && !session.isOwnerOrAdmin) {
      return {
        success: false,
        error: true,
        message: "Non autorisé à inscrire des élèves / غير مصرح لك بتسجيل التلاميذ.",
      };
    }

    const targetClass = await prisma.class.findUnique({
      where: { id: classId },
      select: {
        id: true,
        name: true,
        branchId: true,
        inscriptionFee: true,
        isFormation: true,
        isCompleted: true,
        isPaused: true,
      },
    });

    if (!targetClass) {
      return { success: false, error: true, message: "Groupe introuvable / الفوج غير موجود." };
    }

    if (isClassInactive(targetClass)) {
      return {
        success: false,
        error: true,
        message: `Impossible d'inscrire un élève dans le groupe fermé / en pause "${targetClass.name}" / لا يمكن تسجيل تلميذ في الفوج المغلق / المتوقف "${targetClass.name}".`,
      };
    }

    if (!canUserAccessBranch(session.rawRole, session.branchIds, targetClass.branchId)) {
      return { success: false, error: true, message: "Non autorisé pour cette succursale / غير مصرح لك بهذا الفرع." };
    }

    const student = await prisma.student.findUnique({
      where: { id: studentId },
      select: { id: true, globalNumber: true, name: true, phone: true },
    });

    if (!student) {
      return { success: false, error: true, message: "Élève introuvable / التلميذ غير موجود." };
    }

    const existingEnrollment = await prisma.enrollment.findFirst({
      where: { studentId, classId },
    });

    if (existingEnrollment) {
      if (existingEnrollment.status === "ACTIVE") {
        return {
          success: false,
          error: true,
          message: "L'élève est déjà inscrit dans ce groupe / التلميذ مسجل بالفعل في هذا الفوج.",
          student,
        };
      }

      if (existingEnrollment.status === "SUSPENDED") {
        const unsuspendRes = await unsuspendEnrollmentWithDebtClearance(prisma, {
          studentId,
          classId,
          enrollmentId: existingEnrollment.id,
          trigger: "MANUAL",
          actorId: session.userId || "admin",
          actorName: session.userId || "Admin",
          referenceDate: new Date(),
        });

        if (unsuspendRes.blockedByDebt) {
          return {
            success: false,
            error: true,
            blockedByDebt: true,
            debtBreakdown: unsuspendRes.debtBreakdown,
            className: unsuspendRes.className,
            message:
              unsuspendRes.message ||
              "Réactivation bloquée : dettes antérieures à régler d'abord / لا يمكن إلغاء التعليق لوجود ديون قديمة يجب تسويتها أولاً.",
            student,
          };
        }

        try {
          safeRevalidatePath("/list/attendance");
          safeRevalidatePath(`/list/attendance/class/${classId}`);
          safeRevalidatePath(`/list/payments/class/${classId}`);
          safeRevalidatePath(`/list/students/${studentId}`);
        } catch {}

        return {
          success: true,
          error: false,
          debtBreakdown: unsuspendRes.debtBreakdown,
          className: unsuspendRes.className,
          message: "L'élève a été réactivé dans ce groupe avec succès / تم تفعيل التلميذ في هذا الفوج بنجاح.",
          student,
        };
      }

      // If UNENROLLED, TRANSFERRED, REFUNDED, or INACTIVE: reactivate cleanly
      const latestYear = await prisma.academicYear.findFirst({
        orderBy: { startDate: "desc" },
        select: { id: true },
      });
      const academicYearId = latestYear?.id || 1;

      const isFormation = Boolean(targetClass.isFormation);
      const { paidClassIds } = await getStudentPaidInscriptionGroups(prisma, studentId);
      const shouldChargeInsc = isFormation
        ? true
        : (paidClassIds.size < 3 || paidClassIds.has(classId));

      const defaultFee = isFormation
        ? await getFormationInscriptionFeeAction()
        : await getFixedInscriptionFeeAction();
      const effectiveFee =
        Number(targetClass.inscriptionFee || 0) > 0
          ? targetClass.inscriptionFee
          : new Prisma.Decimal(defaultFee);

      await prisma.$transaction(async (tx) => {
        const now = new Date();
        await tx.enrollmentPayerHistory.updateMany({
          where: { enrollmentId: existingEnrollment.id, effectiveTo: null },
          data: { effectiveTo: now },
        });
        await tx.enrollment.update({
          where: { id: existingEnrollment.id },
          data: {
            status: "ACTIVE",
            enrolledAt: now,
            payerStatus: "NORMAL",
            discountType: null,
            discountValue: null,
            discountReason: null,
            discountUpdatedBy: null,
            discountUpdatedAt: null,
            academicYearId,
            inscriptionFeeCharged: shouldChargeInsc,
            inscriptionFeeAmount: shouldChargeInsc ? effectiveFee : null,
          },
        });
        await tx.enrollmentPayerHistory.create({
          data: {
            enrollmentId: existingEnrollment.id,
            payerStatus: "NORMAL",
            reason: "Réinscription au groupe",
            changedBy: session.userId || "admin",
            effectiveFrom: now,
          },
        });
      });

      try {
        safeRevalidatePath("/list/attendance");
        safeRevalidatePath(`/list/attendance/class/${classId}`);
        safeRevalidatePath(`/list/payments/class/${classId}`);
        safeRevalidatePath(`/list/students/${studentId}`);
      } catch {}

      return {
        success: true,
        error: false,
        message: "L'élève a été réinscrit dans ce groupe avec succès / تم إعادة تسجيل التلميذ في هذا الفوج بنجاح.",
        student,
      };
    }

    const latestYear = await prisma.academicYear.findFirst({
      orderBy: { startDate: "desc" },
      select: { id: true },
    });
    const academicYearId = latestYear?.id || 1;

    const isFormation = Boolean(targetClass.isFormation);
    const { paidClassIds } = await getStudentPaidInscriptionGroups(prisma, studentId);
    const shouldChargeInsc = isFormation
      ? true
      : (paidClassIds.size < 3 || paidClassIds.has(classId));

    const defaultFee = isFormation
      ? await getFormationInscriptionFeeAction()
      : await getFixedInscriptionFeeAction();
    const effectiveFee =
      Number(targetClass.inscriptionFee || 0) > 0
        ? targetClass.inscriptionFee
        : new Prisma.Decimal(defaultFee);

    await prisma.$transaction(async (tx) => {
      const now = new Date();
      const createdEnrollment = await tx.enrollment.create({
        data: {
          studentId,
          classId,
          academicYearId,
          inscriptionFeeCharged: shouldChargeInsc,
          inscriptionFeeAmount: shouldChargeInsc ? effectiveFee : null,
          payerStatus: "NORMAL",
          enrolledAt: now,
        },
      });
      await tx.enrollmentPayerHistory.create({
        data: {
          enrollmentId: createdEnrollment.id,
          payerStatus: "NORMAL",
          reason: "Inscription initiale",
          changedBy: session.userId || "admin",
          effectiveFrom: now,
        },
      });
    });

    try {
      safeRevalidatePath("/list/attendance");
      safeRevalidatePath(`/list/attendance/class/${classId}`);
      safeRevalidatePath(`/list/classes/${classId}`);
      safeRevalidatePath(`/list/students/${studentId}`);
      safeRevalidatePath("/list/formations");
      safeRevalidatePath(`/list/formations/${classId}`);
    } catch {
      // Tolerate revalidation outside request
    }

    return {
      success: true,
      error: false,
      message: `${student.name} a été inscrit dans ${targetClass.name} avec succès / تم تسجيل التلميذ بنجاح.`,
      student,
    };
  } catch (err: any) {
    console.error("enrollStudentInClassAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Erreur lors de l'inscription / فشل في تسجيل التلميذ بالفوج.",
    };
  }
}

async function getStudentPaidInscriptionGroups(
  db: any,
  studentId: string
): Promise<{ paidClassIds: Set<number>; classPaymentsMap: Map<number, number> }> {
  const allInscVouchers = await db.voucher.findMany({
    where: {
      studentId,
      paymentType: "INSCRIPTION",
      isVoided: false,
      isRefund: false,
    },
    select: {
      classId: true,
      amount: true,
      refunds: { select: { amount: true } },
      class: { select: { isFormation: true } },
    },
  });

  const classPaymentsMap = new Map<number, number>();
  for (const v of allInscVouchers) {
    if (v.classId) {
      const refunded = (v.refunds || []).reduce(
        (rSum: number, r: any) => rSum + Number(r.amount || 0),
        0
      );
      const netPaid = Math.max(0, Number(v.amount || 0) - refunded);
      if (netPaid > 0) {
        classPaymentsMap.set(
          v.classId,
          (classPaymentsMap.get(v.classId) || 0) + netPaid
        );
      }
    }
  }

  // Only regular (non-formation) groups count towards the 3-group exemption rule!
  const paidClassIds = new Set<number>();
  for (const v of allInscVouchers) {
    if (v.classId && !v.class?.isFormation) {
      const amt = classPaymentsMap.get(v.classId) || 0;
      if (amt > 0) {
        paidClassIds.add(v.classId);
      }
    }
  }

  return { paidClassIds, classPaymentsMap };
}

async function syncStudentInscriptionWaiverForThreeGroups(
  db: any,
  studentId: string
): Promise<void> {
  const { paidClassIds } = await getStudentPaidInscriptionGroups(db, studentId);
  if (paidClassIds.size >= 3) {
    // Only waive regular classes (isFormation: false)! Never waive formation classes!
    const regularEnrollmentsToWaive = await db.enrollment.findMany({
      where: {
        studentId,
        classId: { notIn: Array.from(paidClassIds) },
        inscriptionFeeCharged: true,
        class: { isFormation: false },
      },
      select: { id: true },
    });

    if (regularEnrollmentsToWaive.length > 0) {
      await db.enrollment.updateMany({
        where: {
          id: { in: regularEnrollmentsToWaive.map((e: any) => e.id) },
        },
        data: {
          inscriptionFeeCharged: false,
          inscriptionFeeAmount: null,
        },
      });
    }
  }
}

/**
 * Checks whether a student is exempt from inscription fees (paid in 3 different groups)
 * or has already paid for this specific class.
 */
export async function checkStudentInscriptionExemptionAction({
  studentId,
  classId,
}: {
  studentId: string;
  classId: number;
}): Promise<{
  success: boolean;
  isAlreadyPaidInThisClass: boolean;
  hasPaidThreeInscriptions: boolean;
  isEnrollmentWaived?: boolean;
  paidGroupsCount: number;
  configuredInscriptionFee: number;
  isPayerInThisClass?: boolean;
  siblingDiscountPercentage?: number;
  payerStatus?: string;
  discountType?: string | null;
  discountValue?: number | null;
  enrollmentStatus?: string;
  suspensionDebtBreakdown?: SuspensionDebtBreakdown | null;
}> {
  try {
    const targetClass = await prisma.class.findUnique({
      where: { id: classId },
      select: { inscriptionFee: true, isFormation: true },
    });

    const isFormation = Boolean(targetClass?.isFormation);
    const configuredFee = isFormation
      ? await getFormationInscriptionFeeAction()
      : await getFixedInscriptionFeeAction();

    const requiredFee =
      targetClass?.inscriptionFee && Number(targetClass.inscriptionFee) > 0
        ? Number(targetClass.inscriptionFee)
        : configuredFee > 0
        ? configuredFee
        : isFormation
        ? 1500
        : 1000;

    const { paidClassIds, classPaymentsMap } = await getStudentPaidInscriptionGroups(
      prisma,
      studentId
    );

    const enrollment = await prisma.enrollment.findFirst({
      where: { studentId, classId },
      select: {
        id: true,
        status: true,
        inscriptionFeeCharged: true,
        feeOverriddenByOwner: true,
        payerStatus: true,
        discountType: true,
        discountValue: true,
        transfersTo: {
          select: {
            fromEnrollment: {
              select: {
                classId: true,
              },
            },
          },
        },
      },
    });

    let isTransferredPayment = false;
    if (enrollment?.transfersTo && enrollment.transfersTo.length > 0) {
      isTransferredPayment = enrollment.transfersTo.some(
        (t) => (classPaymentsMap.get(t.fromEnrollment.classId) || 0) > 0
      );
    }

    const totalPaidInThisClass = classPaymentsMap.get(classId) || 0;
    const isAlreadyPaidInThisClass = totalPaidInThisClass > 0 || isTransferredPayment;
    const paidGroupsCount = paidClassIds.size;

    // Formations have their separated inscription fees and are NOT affected by waiving logic (more than 3 groups)
    const isEnrollmentWaived = Boolean(
      !isFormation &&
        enrollment &&
        ((enrollment.feeOverriddenByOwner && !enrollment.inscriptionFeeCharged) ||
          enrollment.payerStatus === "NON_PAYER")
    );
    const hasPaidThreeInscriptions = isFormation
      ? false
      : paidGroupsCount >= 3;

    // Sibling discount applies ONLY if both siblings are enrolled in this class
    let isPayerInThisClass = false;
    let siblingDiscountPercentage = 0;
    const studentWithFam = await prisma.student.findUnique({
      where: { id: studentId },
      select: {
        family: {
          select: {
            payerStudentId: true,
            discountPercentage: true,
          },
        },
      },
    });

    const payerId = studentWithFam?.family?.payerStudentId;
    if (payerId && payerId !== studentId) {
      const payerEnrollmentInClass = await prisma.enrollment.findFirst({
        where: {
          studentId: payerId,
          classId: classId,
          status: "ACTIVE",
        },
      });
      if (payerEnrollmentInClass) {
        isPayerInThisClass = true;
        siblingDiscountPercentage = Number(studentWithFam?.family?.discountPercentage ?? 50);
      }
    }

    let suspensionDebtBreakdown: SuspensionDebtBreakdown | null = null;
    if (enrollment?.status === "SUSPENDED") {
      try {
        const analysis = await analyzeEnrollmentSuspensionDebt(prisma, {
          studentId,
          classId,
          enrollmentId: enrollment.id,
        });
        suspensionDebtBreakdown = analysis?.debtBreakdown ?? null;
      } catch (suspErr) {
        console.warn("Could not compute suspension debt breakdown:", suspErr);
      }
    }

    return {
      success: true,
      isAlreadyPaidInThisClass,
      hasPaidThreeInscriptions,
      isEnrollmentWaived,
      paidGroupsCount,
      configuredInscriptionFee: requiredFee,
      isPayerInThisClass,
      siblingDiscountPercentage,
      payerStatus: enrollment?.payerStatus || "NORMAL",
      discountType: (enrollment as any)?.discountType ?? null,
      discountValue:
        (enrollment as any)?.discountValue != null
          ? Number((enrollment as any).discountValue)
          : null,
      enrollmentStatus: enrollment?.status || "ACTIVE",
      suspensionDebtBreakdown,
    };
  } catch (err) {
    console.error("checkStudentInscriptionExemptionAction error:", err);
    return {
      success: false,
      isAlreadyPaidInThisClass: false,
      hasPaidThreeInscriptions: false,
      paidGroupsCount: 0,
      configuredInscriptionFee: 1000,
    };
  }
}

export interface MultiItemVoucherItemInput {
  enabled: boolean;
  amount: number;
}

export interface MultiItemVoucherPayload {
  studentId: string;
  classId: number;
  items: {
    tuition?: MultiItemVoucherItemInput;
    inscription?: MultiItemVoucherItemInput;
    book?: MultiItemVoucherItemInput;
  };
  notes?: string;
}

/**
 * Issues a combined multi-item payment voucher (Tuition + Inscription + Books) in a single atomic transaction.
 * System categorizes each value into the database and daily ledger, producing one unified ticket.
 */
export async function issueMultiItemVoucherAction(payload: MultiItemVoucherPayload): Promise<{
  success: boolean;
  error: boolean;
  message: string;
  bundle?: any;
}> {
  // Triggers financial cache revalidation via revalidateFinancialRoutes (/list/daily-ledger, /list/revenue)
  try {
    const session = await getAuthSession();
    const issuingBranchId = await getActiveBranchId();

    if (!canUserAccessBranch(session.rawRole, session.branchIds, issuingBranchId)) {
      return { success: false, error: true, message: "Non autorisé pour cette succursale / غير مصرح لك بهذا الفرع." };
    }

    const targetClass = await prisma.class.findUnique({
      where: { id: payload.classId },
      include: {
        branch: true,
        level: true,
        FormationLevel: true,
        teacherClassRates: true,
        teacher: { include: { TeacherPayRate: true } },
      },
    });
    if (!targetClass) {
      return { success: false, error: true, message: "Groupe introuvable / الفوج غير موجود." };
    }

    const student = await prisma.student.findUnique({
      where: { id: payload.studentId },
      include: {
        family: {
          include: {
            payerStudent: {
              include: {
                enrollments: {
                  include: {
                    transfersFrom: true,
                    transfersTo: { include: { fromEnrollment: { include: { class: true } } } },
                    class: {
                      select: {
                        id: true,
                        pricePerCycle: true,
                        isFormation: true,
                        FormationLevel: true,
                        teacherId: true,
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
                  where: { isVoided: false, paymentType: { in: ["TUITION_4SESSION", "FORMATION"] } },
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
            },
          },
        },
      },
    });
    if (!student) {
      return { success: false, error: true, message: "Élève introuvable / التلميذ غير موجود." };
    }

    const existingEnrollmentForSnap = await prisma.enrollment.findFirst({
      where: { studentId: payload.studentId, classId: payload.classId },
      orderBy: { id: "desc" },
    });
    const enrPayerStatusForSnap =
      existingEnrollmentForSnap?.payerStatus || student.payerStatus || "NORMAL";
    const isFormationClassForSnap = Boolean(
      targetClass.isFormation ||
        targetClass.formationLevelId != null ||
        targetClass.FormationLevel != null
    );
    const teacherClassOverrideForSnap = (targetClass.teacherClassRates as any[])?.find(
      (tcr: any) => tcr.teacherId === targetClass.teacherId
    )?.percentage;
    const teacherPctForSnap =
      teacherClassOverrideForSnap != null
        ? Number(teacherClassOverrideForSnap)
        : (targetClass.teacher as any)?.TeacherPayRate?.[0]?.percentageOfSessionFee != null
        ? Number((targetClass.teacher as any).TeacherPayRate[0].percentageOfSessionFee)
        : null;

    let isPayerInClassForSnap = false;
    let isPayerActiveAndPaidForSnap = true;
    let siblingDiscountPctForSnap = 0;
    if (
      !isFormationClassForSnap &&
      enrPayerStatusForSnap === "NORMAL" &&
      student.family?.payerStudentId &&
      student.family.payerStudentId !== student.id &&
      (student.family as any)?.payerStudent
    ) {
      const payerStu = (student.family as any).payerStudent;
      isPayerInClassForSnap = (payerStu.enrollments || []).some(
        (pe: any) => pe.classId === payload.classId && (pe.status === "ACTIVE" || !pe.status)
      );
      if (isPayerInClassForSnap) {
        const payerResSnap = resolvePayerCredit({
          payerStudent: payerStu,
          classId: payload.classId,
          classPricePerCycle: Number(targetClass.pricePerCycle || 0),
          isFormation: false,
        });
        isPayerActiveAndPaidForSnap = payerResSnap.isPayerActiveAndPaid;
        const rawFamPctSnap = Number((student.family as any)?.discountPercentage ?? 50);
        if (rawFamPctSnap < 100 || isPayerActiveAndPaidForSnap) {
          siblingDiscountPctForSnap = rawFamPctSnap;
        }
      }
    }

    const baseTuitionPriceForSnap = isFormationClassForSnap
      ? Number(targetClass.FormationLevel?.lumpSumPrice ?? targetClass.pricePerCycle ?? 0)
      : Number(targetClass.pricePerCycle ?? 0);

    const tuitionSnapshot = buildVoucherBillingSnapshot({
      payerStatus: enrPayerStatusForSnap,
      discountType: existingEnrollmentForSnap?.discountType,
      discountValue: existingEnrollmentForSnap?.discountValue,
      pricePerCycle: baseTuitionPriceForSnap,
      teacherPercentage: teacherPctForSnap,
      isFormation: isFormationClassForSnap,
      isSiblingWaived: siblingDiscountPctForSnap >= 100,
      siblingDiscountPercentage: siblingDiscountPctForSnap,
      isPayerActiveAndPaid: isPayerActiveAndPaidForSnap,
    });

    const targetBranchId = targetClass.branchId;
    const isCrossBranch = issuingBranchId !== targetBranchId;
    const seriesScope = isCrossBranch ? "CROSS_BRANCH" : "LOCAL_LEVEL";

    let series = await prisma.voucherSeries.findFirst({
      where: {
        issuingBranchId,
        scope: seriesScope,
        ...(isCrossBranch ? { targetBranchId } : {}),
      },
      include: {
        issuingBranch: true,
        targetBranch: true,
        level: true,
      },
      orderBy: { id: "asc" },
    });

    if (!series) {
      series = await prisma.voucherSeries.create({
        data: {
          issuingBranchId,
          scope: seriesScope,
          targetBranchId: isCrossBranch ? targetBranchId : null,
          currentNumber: isCrossBranch ? 50 : 100,
        },
        include: {
          issuingBranch: true,
          targetBranch: true,
          level: true,
        },
      });
    }

    let latestYear = await prisma.academicYear.findFirst({
      orderBy: { startDate: "desc" },
    });
    if (!latestYear) {
      const curYear = new Date().getFullYear();
      latestYear = await prisma.academicYear.create({
        data: {
          label: `${curYear}-${curYear + 1}`,
          startDate: new Date(`${curYear}-09-01`),
          endDate: new Date(`${curYear + 1}-06-30`),
        },
      });
    }

    let activeTrimesterId: number | null = null;
    try {
      const activeTrimester = await prisma.trimester.findFirst({
        where: { status: "active" },
      });
      activeTrimesterId = activeTrimester?.id ?? null;
    } catch {}

    const tuitionItem = payload.items.tuition?.enabled ? payload.items.tuition : null;
    const inscriptionItem =
      payload.items.inscription?.enabled && Number(payload.items.inscription.amount) > 0
        ? payload.items.inscription
        : null;
    const bookItem = payload.items.book?.enabled ? payload.items.book : null;

    if (!tuitionItem && !inscriptionItem && !bookItem) {
      return { success: false, error: true, message: "Veuillez sélectionner au moins un élément à payer / يرجى تحديد بند واحد على الأقل للدفع." };
    }

    let voucherNumber = 0;
    const issuedItems: Array<{ type: string; labelFr: string; labelAr: string; amount: number }> = [];
    let totalAmount = 0;
    let tuitionCreatedIsPartial = false;
    let tuitionCreatedRemaining: number | undefined = undefined;
    const createdVoucherIds: number[] = [];
    let suspensionAlert: {
      reinstated: boolean;
      blocked: boolean;
      className: string;
      studentName: string;
      debtBreakdown: SuspensionDebtBreakdown;
    } | null = null;

    await prisma.$transaction(async (tx) => {
      const updatedSeries = await tx.voucherSeries.update({
        where: { id: series!.id },
        data: { currentNumber: { increment: 1 } },
      });
      voucherNumber = updatedSeries.currentNumber;

      // 1. Process Tuition / Formation
      if (tuitionItem) {
        const amt = Number(tuitionItem.amount);
        totalAmount += amt;
        const isFormationClass = Boolean(targetClass.isFormation || targetClass.formationLevelId != null || targetClass.FormationLevel != null);
        const paymentType = isFormationClass ? "FORMATION" : "TUITION_4SESSION";
        const labelFr = isFormationClass ? "Frais de formation" : "Cycle d'études (4 séances)";
        const labelAr = isFormationClass ? "رسوم الدورة التكوينية" : "اشتراك دراسي";

        issuedItems.push({
          type: paymentType,
          labelFr,
          labelAr,
          amount: amt,
        });

        let isPartial = false;
        let remainingBalanceVal: number | null = null;
        let completesVoucherIdVal: number | null = null;

        if (isFormationClass) {
          const fullPrice = tuitionSnapshot.effectiveCyclePrice;
          if (fullPrice > 0) {
            const prevVouchers = await tx.voucher.findMany({
              where: {
                studentId: payload.studentId,
                classId: payload.classId,
                paymentType: "FORMATION",
                isVoided: false,
                isRefund: false,
              },
              include: { refunds: true },
            });
            const prevPaid = prevVouchers.reduce((s, v) => {
              const paid = Number(v.amount || 0);
              const refunded = (v.refunds || []).reduce((rSum, r) => rSum + Number(r.amount || 0), 0);
              return s + Math.max(0, paid - refunded);
            }, 0);
            const remaining = Math.max(0, fullPrice - (prevPaid + amt));
            if (remaining > 0) {
              isPartial = true;
              remainingBalanceVal = remaining;
            }
            const prevPartials = prevVouchers.filter(
              (v) => v.isPartial && Number(v.remainingBalance || 0) > 0 && v.status !== "PARTIALLY_REFUNDED"
            );
            if (prevPartials.length > 0) {
              completesVoucherIdVal = prevPartials[prevPartials.length - 1].id;
              await tx.voucher.updateMany({
                where: { id: { in: prevPartials.map((v) => v.id) } },
                data: {
                  remainingBalance: remaining > 0 ? new Prisma.Decimal(remaining) : null,
                  isPartial: remaining > 0,
                },
              });
            }
          }
        }

        tuitionCreatedIsPartial = isPartial;
        tuitionCreatedRemaining =
          remainingBalanceVal !== null ? remainingBalanceVal : undefined;

        const createdTuitionVoucher = await tx.voucher.create({
          data: {
            seriesId: series!.id,
            number: voucherNumber,
            studentId: payload.studentId,
            classId: payload.classId,
            issuingBranchId,
            targetBranchId,
            paymentType,
            amount: new Prisma.Decimal(amt),
            isPartial,
            remainingBalance: remainingBalanceVal !== null ? new Prisma.Decimal(remainingBalanceVal) : null,
            completesVoucherId: completesVoucherIdVal,
            issuedBy: session.userId || "admin",
            isVoided: false,
            trimesterId: activeTrimesterId,
            appliedPayerStatus: tuitionSnapshot.appliedPayerStatus,
            baseCyclePrice: new Prisma.Decimal(tuitionSnapshot.baseCyclePrice),
            effectiveCyclePrice: new Prisma.Decimal(tuitionSnapshot.effectiveCyclePrice),
            effectiveSessionPrice: new Prisma.Decimal(tuitionSnapshot.effectiveSessionPrice),
            discountType: tuitionSnapshot.discountType,
            discountValue:
              tuitionSnapshot.discountValue !== null
                ? new Prisma.Decimal(tuitionSnapshot.discountValue)
                : null,
            teacherPayWeight: new Prisma.Decimal(tuitionSnapshot.teacherPayWeight),
          },
        });
        createdVoucherIds.push(createdTuitionVoucher.id);

        if (amt > 0) {
          const ledgerType = resolveLedgerType(paymentType, targetClass.isFormation);
          await upsertDailyLedger(tx, {
            branchId: issuingBranchId,
            date: new Date(),
            type: ledgerType,
            amount: amt,
          });
        }
      }

      // 2. Process Inscription
      if (inscriptionItem) {
        const amt = Number(inscriptionItem.amount);
        if (amt > 0) {
          totalAmount += amt;
          issuedItems.push({
            type: "INSCRIPTION",
            labelFr: "Frais d'inscription",
            labelAr: "حقوق التسجيل",
            amount: amt,
          });

          await tx.voucher.create({
            data: {
              seriesId: series!.id,
              number: voucherNumber,
              studentId: payload.studentId,
              classId: payload.classId,
              issuingBranchId,
              targetBranchId,
              paymentType: "INSCRIPTION",
              amount: new Prisma.Decimal(amt),
              issuedBy: session.userId || "admin",
              isVoided: false,
              trimesterId: activeTrimesterId,
            },
          });

          const ledgerType = resolveLedgerType("INSCRIPTION", targetClass.isFormation);
          await upsertDailyLedger(tx, {
            branchId: issuingBranchId,
            date: new Date(),
            type: ledgerType,
            amount: amt,
          });

          // Update enrollment inscription status
          const existingEnrollment = await tx.enrollment.findFirst({
            where: {
              studentId: payload.studentId,
              classId: payload.classId,
              academicYearId: latestYear!.id,
            },
          });

          if (existingEnrollment) {
            await tx.enrollment.update({
              where: { id: existingEnrollment.id },
              data: {
                inscriptionFeeCharged: true,
                inscriptionFeeAmount: new Prisma.Decimal(amt),
              },
            });
          }
        }
      }

      // 3. Process Book
      if (bookItem) {
        const amt = Number(bookItem.amount);
        totalAmount += amt;
        issuedItems.push({
          type: "BOOK",
          labelFr: "Frais des manuels",
          labelAr: "رسوم الكتب المدرسية",
          amount: amt,
        });

          await tx.voucher.create({
            data: {
              seriesId: series!.id,
              number: voucherNumber,
              studentId: payload.studentId,
              classId: payload.classId,
              issuingBranchId,
              targetBranchId,
              paymentType: "BOOK",
              amount: new Prisma.Decimal(amt),
              issuedBy: session.userId || "admin",
              isVoided: false,
              trimesterId: activeTrimesterId,
            },
          });

        if (amt > 0) {
          const ledgerType = resolveLedgerType("BOOK", targetClass.isFormation);
          await upsertDailyLedger(tx, {
            branchId: issuingBranchId,
            date: new Date(),
            type: ledgerType,
            amount: amt,
          });
        }
      }

      // Ensure Enrollment exists
      const enr = await tx.enrollment.findFirst({
        where: {
          studentId: payload.studentId,
          classId: payload.classId,
          academicYearId: latestYear!.id,
        },
      });

      if (!enr) {
        const isFormation = Boolean(targetClass?.isFormation);
        const configuredFee = isFormation
          ? await getFormationInscriptionFeeAction()
          : await getFixedInscriptionFeeAction();
        const requiredFee =
          targetClass?.inscriptionFee && Number(targetClass.inscriptionFee) > 0
            ? Number(targetClass.inscriptionFee)
            : configuredFee > 0
            ? configuredFee
            : isFormation
            ? 1500
            : 1000;
        const inscAmt = inscriptionItem ? Number(inscriptionItem.amount) : 0;
        const { paidClassIds } = await getStudentPaidInscriptionGroups(tx, payload.studentId);
        const shouldChargeInsc = isFormation
          ? true
          : (inscAmt > 0 || paidClassIds.size < 3 || paidClassIds.has(payload.classId));
        const createdEnr = await tx.enrollment.create({
          data: {
            studentId: payload.studentId,
            classId: payload.classId,
            academicYearId: latestYear!.id,
            inscriptionFeeCharged: shouldChargeInsc,
            inscriptionFeeAmount: shouldChargeInsc
              ? inscAmt > 0
                ? new Prisma.Decimal(inscAmt)
                : new Prisma.Decimal(requiredFee)
              : null,
            payerStatus: "NORMAL",
          },
        });
        await tx.enrollmentPayerHistory.create({
          data: {
            enrollmentId: createdEnr.id,
            payerStatus: "NORMAL",
            reason: "Inscription initiale (paiement)",
            changedBy: session.userId || "admin",
            effectiveFrom: new Date(),
          },
        });
      } else if (enr.status === "SUSPENDED") {
        const unsuspendRes = await unsuspendEnrollmentWithDebtClearance(tx, {
          studentId: payload.studentId,
          classId: payload.classId,
          enrollmentId: enr.id,
          trigger: "PAYMENT",
          actorId: session.userId || "admin",
          actorName: session.userId || "Admin",
          excludeVoucherIds: createdVoucherIds,
          referenceDate: new Date(),
        });
        if (unsuspendRes.debtBreakdown) {
          suspensionAlert = {
            reinstated: unsuspendRes.reinstated,
            blocked: unsuspendRes.blockedByDebt,
            className: unsuspendRes.className || targetClass.name,
            studentName: unsuspendRes.studentName || student.name,
            debtBreakdown: unsuspendRes.debtBreakdown,
          };
        }
      }

      await syncStudentInscriptionWaiverForThreeGroups(tx, payload.studentId);
    });

    try {
      await revalidateFinancialRoutes({
        classId: payload.classId,
        studentId: payload.studentId,
        branchId: issuingBranchId,
      });
      safeRevalidatePath("/list/attendance");
      safeRevalidatePath(`/list/attendance/class/${payload.classId}`);
      if (targetClass.isFormation) {
        safeRevalidatePath(`/list/formations/${payload.classId}`);
        safeRevalidatePath("/list/formations");
      }
    } catch {}

    const isFormationClass = Boolean(
      targetClass.isFormation ||
        targetClass.formationLevelId != null ||
        targetClass.FormationLevel != null
    );
    let bundleRemainingSessions: number | undefined = undefined;
    let bundleSessionsCount: number | undefined = undefined;
    let bundleCycleRemainingFee: number | undefined = tuitionCreatedRemaining;
    let bundleIsPartial = tuitionCreatedIsPartial;

    try {
      if (!isFormationClass) {
        const [freshEnrollment, classVouchers, studentAttendances, classLessons, studentCatchUps] =
          await Promise.all([
            prisma.enrollment.findFirst({
              where: { studentId: payload.studentId, classId: payload.classId },
              orderBy: { id: "desc" },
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
            }),
            prisma.voucher.findMany({
              where: { studentId: payload.studentId, classId: payload.classId },
              include: { refunds: true },
              orderBy: { issuedAt: "desc" },
            }),
            prisma.attendance.findMany({
              where: {
                studentId: payload.studentId,
                lesson: {
                  isFree: false,
                  OR: [
                    { classId: payload.classId },
                    { lessonGroups: { some: { classId: payload.classId } } },
                  ],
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
            }),
            prisma.lesson.findMany({
              where: {
                OR: [
                  { classId: payload.classId },
                  { lessonGroups: { some: { classId: payload.classId } } },
                ],
              },
              select: {
                id: true,
                startsAt: true,
                isFree: true,
                isTeacherAbsent: true,
                classId: true,
                lessonGroups: { select: { classId: true } },
              },
            }),
            prisma.catchUpAttendance.findMany({
              where: { studentId: payload.studentId },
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
            }),
          ]);

        const effectivePayerStatus =
          freshEnrollment?.payerStatus || student.payerStatus || "NORMAL";
        const isPayerInThisClass = Boolean(
          student.familyId && student.family?.payerStudentId === student.id
        );
        const siblingDiscountPercentage =
          student.familyId &&
          !isPayerInThisClass &&
          student.family?.discountPercentage !== undefined
            ? Number(student.family.discountPercentage)
            : undefined;
        const isSiblingWaived100 = Boolean(
          siblingDiscountPercentage !== undefined && siblingDiscountPercentage >= 100
        );

        let payerRemainingCredit: number | undefined = undefined;
        let isPayerActiveAndPaid = true;

        if (student.family?.payerStudentId && !isPayerInThisClass) {
          const payerStudent = await prisma.student.findUnique({
            where: { id: student.family.payerStudentId },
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
                    include: { fromEnrollment: { include: { class: true } } },
                  },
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

          if (payerStudent) {
            const payerRes = resolvePayerCredit({
              payerStudent,
              classId: payload.classId,
              classPricePerCycle: Number(targetClass.pricePerCycle || 0),
              isFormation: false,
            });
            if (payerRes) {
              payerRemainingCredit = payerRes.netSessions;
              isPayerActiveAndPaid = payerRes.isPayerActiveAndPaid;
            }
          }
        }

        const relevantCatchUps = studentCatchUps.filter(
          (cu: any) =>
            cu.missedLesson?.classId === payload.classId ||
            cu.missedLesson?.lessonGroups?.some((lg: any) => lg.classId === payload.classId)
        );

        const creditMetrics = computeStudentCreditAndSessions({
          pricePerCycle: Number(targetClass.pricePerCycle || 0),
          isFormation: false,
          payerStatus: effectivePayerStatus,
          discountType: freshEnrollment?.discountType,
          discountValue: freshEnrollment?.discountValue,
          payerHistory: (freshEnrollment as any)?.payerHistory,
          teacherPercentage: teacherPctForSnap,
          siblingDiscountPercentage,
          isSiblingWaived: isSiblingWaived100,
          isPayerSiblingPaid: isPayerActiveAndPaid,
          isPayerActiveAndPaid,
          tuitionVouchers: classVouchers.filter(
            (v) => v.paymentType === "TUITION_4SESSION"
          ),
          transfersIn: freshEnrollment?.transfersTo || [],
          transfersOut: freshEnrollment?.transfersFrom || [],
          creditResetOffset: freshEnrollment?.creditResetOffset || 0,
          attendances: studentAttendances,
          lessons: classLessons,
          catchUps: relevantCatchUps,
          payerRemainingCredit: isSiblingWaived100 ? payerRemainingCredit : undefined,
          enrolledAt: freshEnrollment?.enrolledAt,
          enrollmentStatus: freshEnrollment?.status,
        });

        if (!creditMetrics.isNonPayer) {
          bundleRemainingSessions =
            creditMetrics.isSiblingWaived && payerRemainingCredit !== undefined
              ? payerRemainingCredit
              : creditMetrics.netSessions;
        }
        if (creditMetrics.cycleRemainingFee > 0) {
          bundleCycleRemainingFee = creditMetrics.cycleRemainingFee;
          if (tuitionItem) {
            bundleIsPartial = true;
          }
        }
        if (tuitionItem && creditMetrics.effectiveLessonPrice > 0) {
          const exactSessions = Number(tuitionItem.amount) / creditMetrics.effectiveLessonPrice;
          if (exactSessions >= 1) {
            bundleSessionsCount =
              Math.abs(exactSessions - Math.round(exactSessions)) < 0.01
                ? Math.round(exactSessions)
                : Math.floor(exactSessions);
          }
        }
      }
    } catch (metricsErr) {
      console.warn("Could not compute post-payment ticket metrics:", metricsErr);
    }

    const bundle = {
      voucherNumber,
      seriesId: series.id,
      seriesScope,
      totalAmount,
      paymentType:
        issuedItems.length === 1
          ? issuedItems[0].type
          : isFormationClass
          ? "FORMATION"
          : "MULTI_ITEM",
      student: {
        id: student.id,
        globalNumber: student.globalNumber,
        name: student.name,
        phone: student.phone,
      },
      class: {
        id: targetClass.id,
        name: targetClass.name,
        isFormation: targetClass.isFormation,
        branchId: targetClass.branchId,
        branch: targetClass.branch
          ? { id: targetClass.branch.id, name: targetClass.branch.name }
          : null,
        level: targetClass.level
          ? { id: targetClass.level.id, name: targetClass.level.name }
          : null,
      },
      series: {
        id: series.id,
        scope: series.scope,
        issuingBranch: (series as any).issuingBranch
          ? { name: (series as any).issuingBranch.name }
          : null,
        targetBranch: (series as any).targetBranch
          ? { name: (series as any).targetBranch.name }
          : null,
        level: (series as any).level ? { name: (series as any).level.name } : null,
      },
      items: issuedItems,
      sessionsCount: bundleSessionsCount,
      remainingSessions: bundleRemainingSessions,
      cycleRemainingFee: bundleCycleRemainingFee,
      isPartial: bundleIsPartial,
      discountInfo:
        tuitionItem && normalizePayerStatus(tuitionSnapshot.appliedPayerStatus) === "DISCOUNTED"
          ? {
              appliedPayerStatus: tuitionSnapshot.appliedPayerStatus,
              discountType: tuitionSnapshot.discountType,
              discountValue: tuitionSnapshot.discountValue,
              baseCyclePrice: tuitionSnapshot.baseCyclePrice,
              effectiveCyclePrice: tuitionSnapshot.effectiveCyclePrice,
            }
          : null,
      issuedAt: new Date().toISOString(),
      issuedBy: session.userId || "admin",
      issuingBranchId,
      targetBranchId,
    };

    try {
      const waRevoked = await revokeSettledCreditNotificationsForStudent(
        payload.studentId,
        payload.classId
      );
      if (waRevoked.revokedCount + waRevoked.dismissedCount > 0) {
        safeRevalidatePath("/list/whatsapp-queue");
      }
    } catch (waErr) {
      console.warn("[WA Trigger] Post-payment revocation failed:", waErr);
    }

    return {
      success: true,
      error: false,
      message: `Reçu #${voucherNumber} émis avec succès (${totalAmount.toLocaleString()} DZD) / تم إصدار الوصل #${voucherNumber} بنجاح.`,
      bundle,
      ...(suspensionAlert ? { suspensionAlert } : {}),
    };
  } catch (err: any) {
    console.error("issueMultiItemVoucherAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Échec de l'émission du reçu / فشل في إصدار الوصل.",
    };
  }
}

// =================================================================
// ANNOUNCEMENT ACTIONS
// =================================================================

export const createAnnouncement = async (
  currentState: CurrentState,
  data: AnnouncementSchema
) => {
  try {
    const session = await getAuthSession();
    const activeBranchId = await getActiveBranchId();

    let targetBranchId: number | null = null;
    if (data.branchId !== undefined) {
      targetBranchId = data.branchId && Number(data.branchId) > 0 ? Number(data.branchId) : null;
    } else {
      targetBranchId = session.isOwner ? null : (activeBranchId || session.branchIds[0] || null);
    }

    const authorBranchId = activeBranchId || session.branchIds[0] || null;

    let expiresAt: Date | null = null;
    if (data.isTemporary && data.expiresAt) {
      const parsedDate = new Date(data.expiresAt);
      if (!isNaN(parsedDate.getTime())) {
        expiresAt = parsedDate;
      }
    }

    await prisma.announcement.create({
      data: {
        title: data.title,
        description: data.description,
        pinned: data.isPinned || false,
        createdBy: session.userId || "system",
        branchId: targetBranchId,
        authorBranchId,
        classId: data.classes?.[0] || null,
        expiresAt,
      },
    });
    safeRevalidatePath("/list/announcements");
    safeRevalidatePath("/admin");
    safeRevalidatePath("/teacher");
    safeRevalidatePath("/student");
    safeRevalidatePath("/parent");
    return {
      success: true,
      error: false,
      message: "Annonce créée avec succès / تم إنشاء الإعلان بنجاح.",
    };
  } catch (err) {
    console.log(err);
    return {
      success: false,
      error: true,
      message: "Échec de création de l'annonce / فشل في إنشاء الإعلان.",
    };
  }
};

export const updateAnnouncement = async (
  currentState: CurrentState,
  data: AnnouncementSchema
) => {
  if (!data.id) {
    return {
      success: false,
      error: true,
      message: "Identifiant manquant / لا يوجد معرف للإعلان.",
    };
  }
  try {
    const session = await getAuthSession();
    const existing = await prisma.announcement.findUnique({
      where: { id: data.id },
    });
    if (!existing) {
      return {
        success: false,
        error: true,
        message: "Annonce introuvable / الإعلان غير موجود.",
      };
    }

    const canUpdate =
      session.isOwner ||
      (existing.authorBranchId &&
        session.branchIds.includes(existing.authorBranchId));
    if (!canUpdate) {
      return {
        success: false,
        error: true,
        message: "Non autorisé pour cette annonce / غير مصرح لك بتعديل هذا الإعلان. فقط فرع كاتب الإعلان يملك صلاحية التعديل.",
      };
    }

    let targetBranchId: number | null | undefined = undefined;
    if (data.branchId !== undefined) {
      targetBranchId = data.branchId && Number(data.branchId) > 0 ? Number(data.branchId) : null;
    }

    let expiresAt: Date | null | undefined = undefined;
    if (data.isTemporary) {
      if (data.expiresAt) {
        const parsedDate = new Date(data.expiresAt);
        expiresAt = !isNaN(parsedDate.getTime()) ? parsedDate : null;
      } else {
        expiresAt = null;
      }
    } else if (data.isTemporary === false) {
      expiresAt = null;
    }

    await prisma.announcement.update({
      where: { id: data.id },
      data: {
        title: data.title,
        description: data.description,
        pinned: data.isPinned || false,
        classId: data.classes?.[0] || null,
        ...(targetBranchId !== undefined ? { branchId: targetBranchId } : {}),
        ...(expiresAt !== undefined ? { expiresAt } : {}),
      },
    });
    safeRevalidatePath("/list/announcements");
    safeRevalidatePath("/admin");
    safeRevalidatePath("/teacher");
    safeRevalidatePath("/student");
    safeRevalidatePath("/parent");
    return {
      success: true,
      error: false,
      message: "Annonce mise à jour avec succès / تم تحديث الإعلان بنجاح.",
    };
  } catch (err) {
    console.log(err);
    return {
      success: false,
      error: true,
      message: "Échec de mise à jour de l'annonce / فشل في تحديث الإعلان.",
    };
  }
};

export const deleteAnnouncement = async (
  currentState: CurrentState,
  data: FormData
) => {
  const id = data.get("id") as string;
  try {
    const session = await getAuthSession();
    const announcement = await prisma.announcement.findUnique({
      where: { id: parseInt(id) },
    });
    if (!announcement) {
      return {
        success: false,
        error: true,
        message: "Annonce introuvable / الإعلان غير موجود.",
      };
    }

    const canDelete =
      session.isOwner ||
      (announcement.authorBranchId &&
        session.branchIds.includes(announcement.authorBranchId));
    if (!canDelete) {
      return {
        success: false,
        error: true,
        message: "Non autorisé pour cette annonce / غير مصرح لك بحذف هذا الإعلان. فقط فرع كاتب الإعلان يملك صلاحية الحذف.",
      };
    }

    await prisma.announcement.delete({
      where: { id: parseInt(id) },
    });
    safeRevalidatePath("/list/announcements");
    safeRevalidatePath("/admin");
    safeRevalidatePath("/teacher");
    safeRevalidatePath("/student");
    safeRevalidatePath("/parent");
    return {
      success: true,
      error: false,
      message: "Annonce supprimée avec succès / تم حذف الإعلان بنجاح.",
    };
  } catch (err) {
    console.log(err);
    return {
      success: false,
      error: true,
      message: "Échec de suppression de l'annonce / فشل في حذف الإعلان.",
    };
  }
};

// =================================================================
// PAYMENT ACTIONS
// =================================================================

export const issueVoucher = async (
  currentState: CurrentState,
  data: VoucherSchema
) => {
  try {
    const session = await getAuthSession();
    const issuingBranchId = await getActiveBranchId();

    // Verify issuing branch access
    if (!canUserAccessBranch(session.rawRole, session.branchIds, issuingBranchId)) {
      return { success: false, error: true, message: "غير مصرح لك بإصدار وصولات من هذا الفرع." };
    }

    // 1. Fetch Class and determine targetBranchId
    const targetClass = await prisma.class.findUnique({
      where: { id: data.classId },
      include: {
        FormationLevel: true,
        teacherClassRates: true,
        teacher: {
          include: {
            TeacherPayRate: { orderBy: { effectiveFrom: "desc" }, take: 1 },
          },
        },
      },
    });
    if (!targetClass) {
      return { success: false, error: true, message: "القسم المحدد غير موجود." };
    }
    const targetBranchId = targetClass.branchId;
    const isFormationClass = Boolean(targetClass.isFormation || targetClass.formationLevelId != null || targetClass.FormationLevel != null);
    let resolvedPaymentType = data.paymentType;
    if (isFormationClass && data.paymentType === "TUITION_4SESSION") {
      resolvedPaymentType = "FORMATION";
    }

    // 2. Fetch Student and Family info for Sibling Discount rule (§2.4)
    const student = await prisma.student.findUnique({
      where: { id: data.studentId },
      include: {
        family: {
          include: {
            payerStudent: {
              include: {
                enrollments: { select: { classId: true, status: true } },
              },
            },
          },
        },
      },
    });
    if (!student) {
      return { success: false, error: true, message: "التلميذ المحدد غير موجود." };
    }

    // 3. Determine Active Academic Year for Inscription Fee rule (§2.1)
    let academicYear = await prisma.academicYear.findFirst({
      orderBy: { startDate: "desc" },
    });
    if (!academicYear) {
      const curYear = new Date().getFullYear();
      academicYear = await prisma.academicYear.create({
        data: {
          label: `${curYear}-${curYear + 1}`,
          startDate: new Date(`${curYear}-09-01`),
          endDate: new Date(`${curYear + 1}-06-30`),
        },
      });
    }

    const existingEnrForVoucher = await prisma.enrollment.findFirst({
      where: { studentId: data.studentId, classId: data.classId },
      orderBy: { id: "desc" },
    });
    const enrPayerStatusForVoucher =
      existingEnrForVoucher?.payerStatus || student.payerStatus || "NORMAL";
    const tOverrideForVoucher = (targetClass.teacherClassRates as any[])?.find(
      (tcr: any) => tcr.teacherId === targetClass.teacherId
    )?.percentage;
    const teacherPctForVoucher =
      tOverrideForVoucher != null
        ? Number(tOverrideForVoucher)
        : (targetClass.teacher as any)?.TeacherPayRate?.[0]?.percentageOfSessionFee != null
        ? Number((targetClass.teacher as any).TeacherPayRate[0].percentageOfSessionFee)
        : null;

    let finalAmount = Number(data.amount);
    let noteAppend = "";
    let isWaivedSibling = false;
    let isWaivedInscription = false;
    let feeOverridden = false;
    let feeOverrideNote = data.feeOverrideNote || null;
    let siblingDiscountPctApplied = 0;
    let isPayerActiveAndPaidForVoucher = true;

    // Explicit Owner discount takes precedence over sibling discount and auto-fills discounted fee if amount <= 0
    if (
      (resolvedPaymentType === "TUITION_4SESSION" || resolvedPaymentType === "FORMATION") &&
      enrPayerStatusForVoucher === "DISCOUNTED"
    ) {
      const baseFee = isFormationClass
        ? Number(targetClass.FormationLevel?.lumpSumPrice ?? targetClass.pricePerCycle ?? 0)
        : Number(targetClass.pricePerCycle ?? 0);
      const feeCalc = computeStudentSessionFee({
        payerStatus: "DISCOUNTED",
        discountType: existingEnrForVoucher?.discountType,
        discountValue: existingEnrForVoucher?.discountValue,
        pricePerCycle: baseFee,
        teacherPercentage: teacherPctForVoucher,
        isFormation: isFormationClass,
      });
      if (isNaN(finalAmount) || finalAmount < 0) {
        finalAmount = feeCalc.studentCycleFee;
      }
      const label = formatDiscountBadgeLabel(
        existingEnrForVoucher?.discountType,
        existingEnrForVoucher?.discountValue,
        "ar"
      );
      noteAppend = `[تخفيض المالك: ${label}]`;
    }

    // RULE §2.4: Sibling discount — applies only when status is NORMAL (not DISCOUNTED / NON_PAYER / SCHOOL_FEES_ONLY)
    if (data.paymentType === "TUITION_4SESSION" && !isFormationClass && enrPayerStatusForVoucher === "NORMAL") {
      const family = student.family;
      if (family && family.payerStudentId && family.payerStudentId !== student.id) {
        let isPayerActiveAndPaid = false;
        const payerStudent = await prisma.student.findUnique({
          where: { id: family.payerStudentId },
          include: {
            enrollments: { include: { class: true } },
            vouchers: { where: { isVoided: false, isRefund: false } },
            attendances: { include: { lesson: true } },
            catchUpAttendances: { include: { missedLesson: true } },
          },
        });
        if (payerStudent) {
          const isPayerInThisClass = (payerStudent.enrollments || []).some(
            (e) => e.classId === targetClass.id && (e.status === "ACTIVE" || !e.status)
          );
          if (isPayerInThisClass) {
            const payerRes = resolvePayerCredit({
              payerStudent,
              classId: targetClass.id,
              classPricePerCycle: Number(targetClass.pricePerCycle || 0),
              isFormation: false,
            });
            isPayerActiveAndPaid = payerRes.isPayerActiveAndPaid;
            isPayerActiveAndPaidForVoucher = isPayerActiveAndPaid;
            const discountPct = Number(family.discountPercentage ?? 50);
            if (discountPct >= 100) {
              if (isPayerActiveAndPaid) {
                siblingDiscountPctApplied = discountPct;
                finalAmount = 0;
                isWaivedSibling = true;
                noteAppend = "[إعفاء إخوة: معفى 100% من معاليم الحصص]";
              }
            } else if (discountPct > 0) {
              siblingDiscountPctApplied = discountPct;
              if (isNaN(finalAmount) || finalAmount <= 0) {
                const basePrice = Number(targetClass.pricePerCycle || 0);
                finalAmount = Math.max(0, basePrice * (1 - discountPct / 100));
              }
              noteAppend = `[خصم إخوة: تخفيض ${discountPct}%]`;
            }
          }
        }
      }
    }

    const voucherSnapshot =
      resolvedPaymentType === "TUITION_4SESSION" || resolvedPaymentType === "FORMATION"
        ? buildVoucherBillingSnapshot({
            payerStatus: enrPayerStatusForVoucher,
            discountType: existingEnrForVoucher?.discountType,
            discountValue: existingEnrForVoucher?.discountValue,
            pricePerCycle: isFormationClass
              ? Number(targetClass.FormationLevel?.lumpSumPrice ?? targetClass.pricePerCycle ?? 0)
              : Number(targetClass.pricePerCycle ?? 0),
            teacherPercentage: teacherPctForVoucher,
            isFormation: isFormationClass,
            isSiblingWaived: isWaivedSibling,
            siblingDiscountPercentage: siblingDiscountPctApplied,
            isPayerActiveAndPaid: isPayerActiveAndPaidForVoucher,
          })
        : null;

    // RULE §2.1: Inscription fee
    if (data.paymentType === "INSCRIPTION") {
      const isFormation = Boolean(targetClass.isFormation);

      if (isFormation) {
        // Formations have their separated inscription fees and are NOT affected by waiving logic (more than 3 groups)
        const defaultFormationFee = await getFormationInscriptionFeeAction();
        const effectiveFee =
          Number(targetClass.inscriptionFee || 0) > 0
            ? Number(targetClass.inscriptionFee)
            : defaultFormationFee;
        finalAmount = data.amount > 0 ? Number(data.amount) : effectiveFee;
      } else {
        // Regular classes waiving logic:
        const chargedCount = await prisma.enrollment.count({
          where: {
            studentId: student.id,
            academicYearId: academicYear.id,
            inscriptionFeeCharged: true,
            status: { not: "REFUNDED" },
            // Exclude this class if already enrolled to avoid double counting
            classId: { not: targetClass.id },
            class: { isFormation: false },
          },
        });

        if (data.feeOverriddenByOwner && session.isOwner) {
          // Owner override
          feeOverridden = true;
          feeOverrideNote = data.feeOverrideNote || (finalAmount === 0 ? "إعفاء استثنائي بقرار المالك" : "فرض رسم استثنائي بقرار المالك");
          noteAppend = `[استثناء مالك: ${feeOverrideNote}]`;
        } else if (data.feeOverriddenByOwner && !session.isOwner) {
          return { success: false, error: true, message: "فقط المالك يملك صلاحية تجاوز قاعدة رسم التسجيل." };
        } else {
          if (chargedCount >= 3) {
            // Auto-waived from 4th enrollment
            finalAmount = 0;
            isWaivedInscription = true;
            noteAppend = `[معفى تلقائياً: التسجيل رقم ${chargedCount + 1} في السنة الدراسية ${academicYear.label}]`;
          } else {
            const defaultInscFee = await getFixedInscriptionFeeAction();
            const effectiveFee =
              Number(targetClass.inscriptionFee || 0) > 0
                ? Number(targetClass.inscriptionFee)
                : defaultInscFee;
            finalAmount = data.amount > 0 ? Number(data.amount) : effectiveFee;
          }
        }
      }
    }

    // Combine notes
    const combinedNotes = [data.notes, noteAppend].filter(Boolean).join(" ");

    // 4. Resolve Continuous Voucher Series (§2.3 & §1.2)
    const isCrossBranch = issuingBranchId !== targetBranchId;
    const seriesScope = isCrossBranch ? "CROSS_BRANCH" : "LOCAL_LEVEL";

    let series = await prisma.voucherSeries.findFirst({
      where: {
        issuingBranchId: issuingBranchId,
        scope: seriesScope,
        ...(isCrossBranch ? { targetBranchId: targetBranchId } : {}),
      },
      orderBy: { id: "asc" },
    });

    if (!series) {
      series = await prisma.voucherSeries.create({
        data: {
          issuingBranchId: issuingBranchId,
          scope: seriesScope,
          targetBranchId: isCrossBranch ? targetBranchId : null,
          currentNumber: isCrossBranch ? 50 : 100,
        },
      });
    }

    // 5. Atomic transaction: increment continuous series, create voucher, update ledger & enrollment
    let createdVoucher: any = null;
    let suspensionAlert: {
      reinstated: boolean;
      blocked: boolean;
      className: string;
      studentName: string;
      debtBreakdown: SuspensionDebtBreakdown;
    } | null = null;

    await prisma.$transaction(async (tx) => {
      const updatedSeries = await tx.voucherSeries.update({
        where: { id: series.id },
        data: { currentNumber: { increment: 1 } },
      });
      const voucherNumber = updatedSeries.currentNumber;

      // Resolve active trimester for trimester scoping (§7.20)
      let activeTrimesterId: number | null = null;
      try {
        const activeTrimester = await tx.trimester.findFirst({
          where: { status: "active" },
        });
        activeTrimesterId = activeTrimester?.id ?? null;
      } catch {
        // Fallback if status not recognized in stale client
      }

      createdVoucher = await tx.voucher.create({
        data: {
          seriesId: series.id,
          number: voucherNumber,
          studentId: data.studentId,
          classId: data.classId,
          issuingBranchId: issuingBranchId,
          targetBranchId: targetBranchId,
          paymentType: resolvedPaymentType,
          amount: new Prisma.Decimal(finalAmount),
          isPartial: data.isPartial || false,
          completesVoucherId: data.completesVoucherId || null,
          remainingBalance: data.remainingBalance ? new Prisma.Decimal(data.remainingBalance) : null,
          issuedBy: session.userId || "admin",
          isVoided: false,
          trimesterId: (data as any).trimesterId ? Number((data as any).trimesterId) : activeTrimesterId,
          ...(voucherSnapshot
            ? {
                appliedPayerStatus: voucherSnapshot.appliedPayerStatus,
                baseCyclePrice: new Prisma.Decimal(voucherSnapshot.baseCyclePrice),
                effectiveCyclePrice: new Prisma.Decimal(voucherSnapshot.effectiveCyclePrice),
                effectiveSessionPrice: new Prisma.Decimal(voucherSnapshot.effectiveSessionPrice),
                discountType: voucherSnapshot.discountType,
                discountValue:
                  voucherSnapshot.discountValue !== null
                    ? new Prisma.Decimal(voucherSnapshot.discountValue)
                    : null,
                teacherPayWeight: new Prisma.Decimal(voucherSnapshot.teacherPayWeight),
              }
            : {}),
        },
        include: {
          class: {
            include: {
              branch: true,
              level: true,
            },
          },
          student: true,
          series: {
            include: {
              issuingBranch: true,
              targetBranch: true,
              level: true,
            },
          },
        },
      });

      // Update DailyLedger at issuing branch where cash is physically collected
      if (finalAmount > 0) {
        const ledgerCategory = resolveLedgerType(resolvedPaymentType, isFormationClass);

        await upsertDailyLedger(tx, {
          branchId: issuingBranchId,
          date: new Date(),
          type: ledgerCategory,
          amount: finalAmount,
        });
      }

      // Ensure Enrollment record exists for this class & academic year
      const existingEnrollment = await tx.enrollment.findFirst({
        where: {
          studentId: data.studentId,
          classId: data.classId,
          academicYearId: academicYear.id,
        },
      });

      const isFormation = Boolean(targetClass.isFormation);
      const defaultInscFee = isFormation
        ? await getFormationInscriptionFeeAction()
        : await getFixedInscriptionFeeAction();
      const effectiveFee =
        Number(targetClass.inscriptionFee || 0) > 0
          ? Number(targetClass.inscriptionFee)
          : defaultInscFee > 0
          ? defaultInscFee
          : isFormation
          ? 1500
          : 1000;

      const { paidClassIds } = await getStudentPaidInscriptionGroups(tx, data.studentId);
      const shouldChargeInscription = isFormation
        ? true
        : data.paymentType === "INSCRIPTION"
        ? finalAmount > 0
        : feeOverridden
        ? finalAmount > 0
        : paidClassIds.size < 3 || paidClassIds.has(data.classId);

      if (!existingEnrollment) {
        const createdEnr = await tx.enrollment.create({
          data: {
            studentId: data.studentId,
            classId: data.classId,
            academicYearId: academicYear.id,
            inscriptionFeeCharged: shouldChargeInscription,
            inscriptionFeeAmount: shouldChargeInscription
              ? new Prisma.Decimal(
                  data.paymentType === "INSCRIPTION" && finalAmount > 0
                    ? finalAmount
                    : effectiveFee
                )
              : null,
            feeOverriddenByOwner: feeOverridden,
            feeOverrideNote: feeOverrideNote,
          },
        });
        await tx.enrollmentPayerHistory.create({
          data: {
            enrollmentId: createdEnr.id,
            payerStatus: "NORMAL",
            reason: "Inscription initiale (reçu)",
            changedBy: session.userId || "admin",
            effectiveFrom: new Date(),
          },
        });
      } else {
        const updateData: any = {};
        if (data.paymentType === "INSCRIPTION") {
          updateData.inscriptionFeeCharged = isFormation ? true : finalAmount > 0;
          updateData.inscriptionFeeAmount =
            isFormation && finalAmount <= 0
              ? new Prisma.Decimal(effectiveFee)
              : finalAmount > 0
              ? new Prisma.Decimal(finalAmount)
              : null;
          updateData.feeOverriddenByOwner = feeOverridden || existingEnrollment.feeOverriddenByOwner;
          updateData.feeOverrideNote = feeOverrideNote || existingEnrollment.feeOverrideNote;
        }
        if (
          data.paymentType === "TUITION_4SESSION" &&
          (existingEnrollment.status === "REFUNDED" || existingEnrollment.status === "SUSPENDED")
        ) {
          if (existingEnrollment.status === "SUSPENDED") {
            const unsuspendRes = await unsuspendEnrollmentWithDebtClearance(tx, {
              studentId: data.studentId,
              classId: data.classId,
              enrollmentId: existingEnrollment.id,
              trigger: "PAYMENT",
              actorId: session.userId || "admin",
              actorName: session.userId || "Admin",
              excludeVoucherIds: createdVoucher ? [createdVoucher.id] : [],
              referenceDate: new Date(),
            });
            if (unsuspendRes.debtBreakdown) {
              suspensionAlert = {
                reinstated: unsuspendRes.reinstated,
                blocked: unsuspendRes.blockedByDebt,
                className: unsuspendRes.className || targetClass.name,
                studentName: unsuspendRes.studentName || student.name,
                debtBreakdown: unsuspendRes.debtBreakdown,
              };
            }
          } else {
            updateData.status = "ACTIVE";
          }
        }
        if (Object.keys(updateData).length > 0) {
          await tx.enrollment.update({
            where: { id: existingEnrollment.id },
            data: updateData,
          });
        }
      }

      await syncStudentInscriptionWaiverForThreeGroups(tx, data.studentId);
    });

    await revalidateFinancialRoutes({
      classId: data.classId,
      studentId: data.studentId,
      branchId: issuingBranchId,
    });
    if (data.classId) {
      safeRevalidatePath(`/list/attendance/class/${data.classId}`);
    }

    try {
      const waRevoked = await revokeSettledCreditNotificationsForStudent(
        data.studentId,
        data.classId
      );
      if (waRevoked.revokedCount + waRevoked.dismissedCount > 0) {
        safeRevalidatePath("/list/whatsapp-queue");
      }
    } catch (waErr) {
      console.warn("[WA Trigger] issueVoucher revocation failed:", waErr);
    }

    return {
      success: true,
      error: false,
      message: `تم إصدار الوصل رقم ${createdVoucher?.number} بنجاح (${isCrossBranch ? "وصل عابر للفروع" : "وصل محلي"}).`,
      voucher: createdVoucher,
      ...(suspensionAlert ? { suspensionAlert } : {}),
    };
  } catch (err: any) {
    console.error("issueVoucher error:", err);
    return { success: false, error: true, message: err?.message || "فشل في إصدار الوصل." };
  }
};

// Backward-compatible alias for existing form callers
export const recordPayment = async (
  currentState: CurrentState,
  data: PaymentSchema
) => {
  return issueVoucher(currentState, {
    ...data,
    paymentType: (data as any).paymentType || "TUITION_4SESSION",
  });
};

async function executeVoucherEditTx(
  tx: Prisma.TransactionClient,
  voucher: any,
  updates: Record<string, any>,
  auditLogs: Array<{ fieldName: string; oldValue: string; newValue: string }>,
  reason: string,
  editedBy: string
) {
  // 1. Create audit logs in VoucherEdit
  for (const log of auditLogs) {
    await tx.voucherEdit.create({
      data: {
        voucherId: voucher.id,
        editedBy,
        editedAt: new Date(),
        fieldName: log.fieldName,
        oldValue: log.oldValue,
        newValue: log.newValue,
        reason,
      },
    });
  }

  // If amount is edited to 0, automatically mark voucher as VOIDED
  if (updates.amount !== undefined && Number(updates.amount) <= 0) {
    updates.isVoided = true;
    updates.status = "VOIDED";
  } else if (updates.isVoided === true && voucher.status !== "REFUNDED") {
    updates.status = "VOIDED";
  } else if (updates.isVoided === false && voucher.status === "VOIDED") {
    updates.status = voucher.isRefund ? "REFUND" : "ACTIVE";
  }

  const finalPaymentType = updates.paymentType || voucher.paymentType;
  const finalAmount =
    updates.amount !== undefined ? Number(updates.amount) : Number(voucher.amount || 0);
  const shouldRefreshTuitionSnapshot =
    !voucher.isRefund &&
    (finalPaymentType === "TUITION_4SESSION" || finalPaymentType === "FORMATION") &&
    voucher.classId != null &&
    finalAmount > 0 &&
    (updates.amount !== undefined ||
      updates.paymentType !== undefined ||
      voucher.appliedPayerStatus == null);

  let snapshotUpdates: Record<string, any> = {};
  if (shouldRefreshTuitionSnapshot) {
    const [enrSnap, studentSnap, clsSnap] = await Promise.all([
      tx.enrollment.findFirst({
        where: { studentId: voucher.studentId, classId: voucher.classId },
        orderBy: { id: "desc" },
        include: { transfersFrom: true, transfersTo: true },
      }),
      tx.student.findUnique({
        where: { id: voucher.studentId },
        include: {
          family: {
            include: {
              payerStudent: {
                include: {
                  enrollments: { include: { class: true } },
                },
              },
            },
          },
        },
      }),
      tx.class.findUnique({
        where: { id: voucher.classId },
        include: {
          FormationLevel: true,
          teacherClassRates: true,
          teacher: {
            include: {
              TeacherPayRate: { orderBy: { effectiveFrom: "desc" }, take: 1 },
            },
          },
        },
      }),
    ]);

    if (clsSnap) {
      const enrStatus = enrSnap?.payerStatus || studentSnap?.payerStatus || "NORMAL";
      const isForm = Boolean(
        clsSnap.isFormation || clsSnap.formationLevelId != null || clsSnap.FormationLevel != null
      );
      const tOverride = clsSnap.teacherClassRates?.find(
        (tcr) => tcr.teacherId === clsSnap.teacherId
      )?.percentage;
      const tPct =
        tOverride != null
          ? Number(tOverride)
          : clsSnap.teacher?.TeacherPayRate?.[0]?.percentageOfSessionFee != null
          ? Number(clsSnap.teacher.TeacherPayRate[0].percentageOfSessionFee)
          : null;

      let siblingPct = 0;
      if (
        !isForm &&
        enrStatus === "NORMAL" &&
        studentSnap?.family?.payerStudentId &&
        studentSnap.family.payerStudentId !== voucher.studentId &&
        (studentSnap.family as any)?.payerStudent
      ) {
        const payerStu = (studentSnap.family as any).payerStudent;
        const isPayerInClass = (payerStu.enrollments || []).some(
          (pe: any) => pe.classId === clsSnap.id && (pe.status === "ACTIVE" || !pe.status)
        );
        if (isPayerInClass) {
          siblingPct = Number((studentSnap.family as any).discountPercentage ?? 50);
        }
      }

      const basePrice = isForm
        ? Number(clsSnap.FormationLevel?.lumpSumPrice ?? clsSnap.pricePerCycle ?? 0)
        : Number(clsSnap.pricePerCycle ?? 0);

      const snap = buildVoucherBillingSnapshot({
        payerStatus: enrStatus,
        discountType: (enrSnap as any)?.discountType,
        discountValue: (enrSnap as any)?.discountValue,
        pricePerCycle: basePrice,
        teacherPercentage: tPct,
        isFormation: isForm,
        isSiblingWaived: siblingPct >= 100,
        siblingDiscountPercentage: siblingPct,
        isPayerActiveAndPaid: true,
      });

      snapshotUpdates = {
        appliedPayerStatus: snap.appliedPayerStatus,
        baseCyclePrice: new Prisma.Decimal(snap.baseCyclePrice),
        effectiveCyclePrice: new Prisma.Decimal(snap.effectiveCyclePrice),
        effectiveSessionPrice: new Prisma.Decimal(snap.effectiveSessionPrice),
        discountType: snap.discountType,
        discountValue: snap.discountValue !== null ? new Prisma.Decimal(snap.discountValue) : null,
        teacherPayWeight: new Prisma.Decimal(snap.teacherPayWeight),
      };
    }
  }

  // 2. Update voucher with lastEdited stamp
  await tx.voucher.update({
    where: { id: voucher.id },
    data: {
      ...updates,
      ...snapshotUpdates,
      lastEditedAt: new Date(),
      lastEditedBy: editedBy,
    },
  });

  // 3. Reconcile DailyLedger if amount, paymentType or isVoided changed
  const oldAmount = Number(voucher.amount);
  const newAmount = updates.amount !== undefined ? Number(updates.amount) : oldAmount;
  const oldType = resolveLedgerType(voucher.paymentType, voucher.class?.isFormation ?? false);
  const newPaymentType = updates.paymentType || voucher.paymentType;
  const newType = resolveLedgerType(newPaymentType, voucher.class?.isFormation ?? false);
  const isNowVoided = updates.isVoided !== undefined ? updates.isVoided : voucher.isVoided;
  const wasVoided = voucher.isVoided;

  if (wasVoided !== isNowVoided || oldAmount !== newAmount || oldType !== newType) {
    const ledgerSign = voucher.isRefund ? -1 : 1;
    if (!wasVoided && oldAmount > 0) {
      await upsertDailyLedger(tx, {
        branchId: voucher.issuingBranchId,
        date: voucher.issuedAt,
        type: oldType,
        amount: -oldAmount * ledgerSign,
      });
    }
    if (!isNowVoided && newAmount > 0) {
      await upsertDailyLedger(tx, {
        branchId: voucher.issuingBranchId,
        date: voucher.issuedAt,
        type: newType,
        amount: newAmount * ledgerSign,
      });
    }
  }

  // 3b. Recompute workshop participant financial totals & status inside the same transaction
  if (voucher.workshopId) {
    await syncWorkshopParticipantTotals(tx, voucher.workshopId, voucher.studentId);
  }
}

// EDIT VOUCHER WITH AUDIT TRAIL (§2.3 & §1.2)
export const editVoucher = async (
  currentState: CurrentState,
  data: VoucherEditSchema & { amount?: number; paymentType?: string; isVoided?: boolean }
) => {
  // Triggers financial cache revalidation via revalidateFinancialRoutes (/list/revenue, /list/daily-ledger)
  try {
    const session = await getAuthSession();
    if (!data.voucherId) {
      return { success: false, error: true, message: "معرف الوصل مطلوب." };
    }
    if (!data.reason || data.reason.trim().length === 0) {
      return { success: false, error: true, message: "سبب التعديل إلزامي لضمان سجل المراجعة." };
    }

    const voucher = await prisma.voucher.findUnique({
      where: { id: data.voucherId },
      include: { class: true },
    });
    if (!voucher) {
      return { success: false, error: true, message: "الوصل غير موجود." };
    }

    // Check branch access (issuing branch or target branch)
    if (
      !session.isOwner &&
      !session.branchIds.includes(voucher.issuingBranchId) &&
      !session.branchIds.includes(voucher.targetBranchId)
    ) {
      return { success: false, error: true, message: "غير مصرح لك بتعديل وصل لهذا الفرع." };
    }

    const updates: Record<string, any> = {};
    const auditLogs: Array<{ fieldName: string; oldValue: string; newValue: string }> = [];

    if (data.amount !== undefined && Number(data.amount) !== Number(voucher.amount)) {
      auditLogs.push({
        fieldName: "amount",
        oldValue: voucher.amount.toString(),
        newValue: data.amount.toString(),
      });
      updates.amount = new Prisma.Decimal(data.amount);
    }

    if (data.paymentType && data.paymentType !== voucher.paymentType) {
      auditLogs.push({
        fieldName: "paymentType",
        oldValue: voucher.paymentType,
        newValue: data.paymentType,
      });
      updates.paymentType = data.paymentType;
    }

    if (data.isVoided !== undefined && data.isVoided !== voucher.isVoided) {
      auditLogs.push({
        fieldName: "isVoided",
        oldValue: String(voucher.isVoided),
        newValue: String(data.isVoided),
      });
      updates.isVoided = data.isVoided;
    }

    if (data.fieldName && data.newValue && !auditLogs.some((l) => l.fieldName === data.fieldName)) {
      if (data.fieldName === "issuedAt") {
        const parsedDate = new Date(data.newValue);
        if (isNaN(parsedDate.getTime())) {
          return { success: false, error: true, message: "تاريخ الوصل غير صالح." };
        }
        const now = new Date();
        const maxFutureDate = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);
        if (parsedDate > maxFutureDate) {
          return {
            success: false,
            error: true,
            message: "تاريخ الوصل لا يمكن أن يتجاوز 90 يوماً في المستقبل.",
          };
        }
      }

      auditLogs.push({
        fieldName: data.fieldName,
        oldValue: String((voucher as any)[data.fieldName] ?? ""),
        newValue: data.newValue,
      });
      updates[data.fieldName] = data.newValue;
    }

    if (auditLogs.length === 0) {
      return { success: false, error: true, message: "لم يتم تغيير أي حقل في الوصل." };
    }

    await prisma.$transaction((tx) =>
      executeVoucherEditTx(tx, voucher, updates, auditLogs, data.reason, session.userId || "admin")
    );

    await revalidateFinancialRoutes({
      classId: voucher.classId,
      studentId: voucher.studentId,
      branchId: voucher.issuingBranchId,
      workshopId: voucher.workshopId,
    });
    if (voucher.workshopId) {
      safeRevalidatePath(`/list/attendance/workshop/${voucher.workshopId}`);
      safeRevalidatePath(`/list/attendance`);
    }
    try {
      const waRevoked = await revokeSettledCreditNotificationsForStudent(
        voucher.studentId,
        voucher.classId
      );
      if (waRevoked.revokedCount + waRevoked.dismissedCount > 0) {
        safeRevalidatePath("/list/whatsapp-queue");
      }
    } catch (waErr) {
      console.warn("[WA Trigger] editVoucher revocation failed:", waErr);
    }
    return { success: true, error: false, message: "تم تعديل الوصل وتسجيل أثر المراجعة بنجاح." };
  } catch (err: any) {
    console.error("editVoucher error:", err);
    return { success: false, error: true, message: err?.message || "فشل في تعديل الوصل." };
  }
};

export const updatePayment = async (
  currentState: CurrentState,
  data: PaymentSchema
) => {
  if (!data.id) {
    return { success: false, error: true, message: "لا يوجد معرف للوصل." };
  }
  return editVoucher(currentState, {
    voucherId: data.id,
    fieldName: "amount",
    newValue: String(data.amount),
    amount: data.amount,
    reason: data.notes || "تعديل إداري لقيمة الدفع",
  });
};

// VOID VOUCHER ACTION (§2.3)
export const voidVoucher = async (voucherId: number, reason: string) => {
  return editVoucher(
    { success: false, error: false },
    {
      voucherId,
      fieldName: "isVoided",
      newValue: "true",
      isVoided: true,
      reason: reason || "إلغاء الوصل بناء على طلب الإدارة",
    }
  );
};

// VOUCHER SERIES SETUP ACTIONS (§2.3 & setup screen)
export const updateVoucherSeriesNumber = async (
  currentState: CurrentState,
  data: VoucherSeriesSchema
) => {
  try {
    const session = await getAuthSession();
    if (!session.isOwnerOrAdmin) {
      return { success: false, error: true, message: "غير مصرح لك بتعديل أرقام سلاسل الوصولات." };
    }

    const series = await prisma.voucherSeries.findUnique({
      where: { id: data.id },
      include: { vouchers: { orderBy: { number: "desc" }, take: 1 } },
    });
    if (!series) {
      return { success: false, error: true, message: "سلسلة الوصولات غير موجودة." };
    }

    const maxIssued = series.vouchers[0]?.number || 0;
    if (data.currentNumber < maxIssued) {
      return {
        success: false,
        error: true,
        message: `لا يمكن تعيين رقم السلسلة (${data.currentNumber}) أقل من آخر رقم تم إصداره بالفعل (${maxIssued}).`,
      };
    }

    await prisma.voucherSeries.update({
      where: { id: data.id },
      data: { currentNumber: data.currentNumber },
    });

    return { success: true, error: false, message: `تم تحديث بداية السلسلة إلى ${data.currentNumber} بنجاح.` };
  } catch (err: any) {
    console.error("updateVoucherSeriesNumber error:", err);
    return { success: false, error: true, message: "فشل في تحديث رقم السلسلة." };
  }
};

// GROUP CREDIT TRANSFER (EnrollmentTransfer §2.6)
export const transferEnrollmentCredit = async (
  currentState: CurrentState,
  data: EnrollmentTransferSchema
) => {
  try {
    const session = await getAuthSession();
    const { fromEnrollmentId, toClassId, studentId, transferredSessions, notes } = data;

    // 1. Fetch fromEnrollment
    const fromEnrollment = await prisma.enrollment.findUnique({
      where: { id: fromEnrollmentId },
      include: {
        class: {
          include: {
            lessons: true,
            branch: true,
            teacherClassRates: true,
            teacher: {
              include: {
                TeacherPayRate: { orderBy: { effectiveFrom: "desc" }, take: 1 },
              },
            },
          },
        },
        student: {
          include: {
            family: true,
            enrollments: { select: { classId: true, status: true } },
          },
        },
        academicYear: true,
        transfersFrom: true,
        payerHistory: { orderBy: { effectiveFrom: "asc" } },
        transfersTo: {
          include: {
            fromEnrollment: {
              include: { class: { select: { id: true, pricePerCycle: true } } },
            },
          },
        },
      },
    });
    if (!fromEnrollment) {
      return { success: false, error: true, message: "التسجيل السابق غير موجود." };
    }

    // 2. Fetch destination Class
    const toClass = await prisma.class.findUnique({
      where: { id: toClassId },
      include: {
        branch: true,
        teacherClassRates: true,
        teacher: {
          include: {
            TeacherPayRate: { orderBy: { effectiveFrom: "desc" }, take: 1 },
          },
        },
      },
    });
    if (!toClass) {
      return { success: false, error: true, message: "القسم الجديد غير موجود." };
    }

    if (isClassInactive(toClass)) {
      return {
        success: false,
        error: true,
        message: `Impossible de transférer un élève vers le groupe fermé / en pause "${toClass.name}" / لا يمكن تحويل التلميذ إلى الفوج المغلق / المتوقف "${toClass.name}".`,
      };
    }

    // Enforce same-level transfer rule (§Transfer Architecture)
    const fromClass = fromEnrollment.class;
    const isSameLevel = fromClass.isFormation
      ? toClass.isFormation && fromClass.formationLevelId === toClass.formationLevelId
      : !toClass.isFormation && fromClass.levelId === toClass.levelId;

    if (!isSameLevel) {
      return {
        success: false,
        error: true,
        message: "لا يمكن تحويل التلميذ إلا إلى أفواج من نفس المستوى الدراسي. / Le transfert ne peut être effectué que vers des groupes du même niveau.",
      };
    }

    // Same-level Formation Group transfer: preserves lump-sum FORMATION, BOOK & INSCRIPTION vouchers + LevelTests
    if (fromClass.isFormation && toClass.isFormation) {
      const { executeFormationGroupTransferTx } = await import("./formationActions");
      const txRes = await prisma.$transaction(async (tx) => {
        return await executeFormationGroupTransferTx(tx, {
          fromEnrollmentId: fromEnrollment.id,
          toClassId,
          studentId,
          notes,
          performedBy: session.userId || "admin",
        });
      });

      try {
        await revalidateFinancialRoutes({
          classId: toClassId,
          studentId,
          branchId: toClass.branchId,
        });
        if (fromEnrollment.classId) {
          await revalidateFinancialRoutes({
            classId: fromEnrollment.classId,
            branchId: fromEnrollment.class.branchId,
          });
        }
        safeRevalidatePath("/list/formations");
        safeRevalidatePath(`/list/formations/${fromEnrollment.classId}`);
        safeRevalidatePath(`/list/formations/${toClassId}`);
        if (fromClass.formationLevelId) {
          const fl = await prisma.formationLevel.findUnique({
            where: { id: fromClass.formationLevelId },
            select: { languageId: true },
          });
          if (fl?.languageId) {
            safeRevalidatePath(`/list/formations/${fl.languageId}`);
          }
        }
        safeRevalidatePath("/list/attendance");
        safeRevalidatePath(`/list/attendance/class/${fromEnrollment.classId}`);
        safeRevalidatePath(`/list/attendance/class/${toClassId}`);
        safeRevalidatePath("/list/payroll");
      } catch {
        // Ignore if executed outside Next.js request context
      }

      return {
        success: true,
        error: false,
        message: `تم نقل التلميذ بنجاح من ${fromEnrollment.class.name} إلى ${toClass.name} مع الحفاظ على وصولات التكوين والاختبارات. / Élève transféré de ${fromEnrollment.class.name} vers ${toClass.name} avec conservation des paiements.`,
      };
    }

    // 3. Find or create toEnrollment
    let toEnrollment = await prisma.enrollment.findFirst({
      where: {
        studentId: studentId,
        classId: toClassId,
        academicYearId: fromEnrollment.academicYearId,
      },
    });

    const isTargetAlreadyEnrolled = Boolean(toEnrollment && toEnrollment.status === "ACTIVE");

    let transferredAmount = 0;
    let finalTransferredSessions = 0;

    await prisma.$transaction(async (tx) => {
      if (!toEnrollment) {
        toEnrollment = await tx.enrollment.create({
          data: {
            studentId: studentId,
            classId: toClassId,
            academicYearId: fromEnrollment.academicYearId,
            inscriptionFeeCharged: true, // Keep true so that transfer-based status check handles payment accurately instead of phantom-waiving
            feeOverriddenByOwner: false,
            status: "ACTIVE",
          },
        });
        await tx.enrollmentPayerHistory.create({
          data: {
            enrollmentId: toEnrollment.id,
            payerStatus: "NORMAL",
            reason: "Transfert vers ce groupe",
            changedBy: session.userId || "admin",
            effectiveFrom: new Date(),
          },
        });
      } else if (toEnrollment.status !== "ACTIVE") {
        await tx.enrollment.update({
          where: { id: toEnrollment.id },
          data: { status: "ACTIVE" },
        });
      }

      // Fetch tuition vouchers of the original group
      const studentVouchers = await tx.voucher.findMany({
        where: {
          studentId: studentId,
          classId: fromEnrollment.classId,
          isVoided: false,
          isRefund: false,
          paymentType: "TUITION_4SESSION",
        },
        include: { refunds: true },
        orderBy: { issuedAt: "desc" },
      });

      // Fetch lesson attendance history for source class (including multi-group lessons)
      const rawFromLessons = await tx.lesson.findMany({
        where: {
          OR: [
            { classId: fromEnrollment.classId },
            { lessonGroups: { some: { classId: fromEnrollment.classId } } },
          ],
          isFree: false,
          attendances: { some: {} },
        },
        select: { id: true, classId: true, startsAt: true, isFree: true, isTeacherAbsent: true },
        orderBy: { startsAt: "asc" },
      });
      const fromLessons = rawFromLessons.filter((l) =>
        isLessonApplicableToEnrollment(l, fromEnrollment.classId, fromEnrollment as any)
      );
      const fromLessonIds = fromLessons.map((l) => l.id);

      const fromAttendances = await tx.attendance.findMany({
        where: {
          studentId: studentId,
          isRevisionVisitor: false,
          lessonId: { in: fromLessonIds.length > 0 ? fromLessonIds : [-1] },
        },
        select: {
          lessonId: true,
          status: true,
        },
      });
      const fromCatchUps = await tx.catchUpAttendance.findMany({
        where: {
          studentId: studentId,
          missedLesson: {
            OR: [
              { classId: fromEnrollment.classId },
              { lessonGroups: { some: { classId: fromEnrollment.classId } } },
            ],
          },
        },
        select: {
          missedLessonId: true,
          catchUpLessonId: true,
          recordedAt: true,
          recordedBy: true,
          missedLesson: {
            select: { id: true, startsAt: true, isFree: true, isTeacherAbsent: true, classId: true },
          },
        },
      });

      const fromTeacherOverride = (fromEnrollment.class.teacherClassRates as any[])?.find(
        (tcr: any) => tcr.teacherId === fromEnrollment.class.teacherId
      )?.percentage;
      const fromTeacherPct =
        fromTeacherOverride != null
          ? Number(fromTeacherOverride)
          : (fromEnrollment.class.teacher as any)?.TeacherPayRate?.[0]?.percentageOfSessionFee != null
          ? Number((fromEnrollment.class.teacher as any).TeacherPayRate[0].percentageOfSessionFee)
          : null;

      const creditMetricsFrom = computeStudentCreditAndSessions({
        pricePerCycle: Number(fromEnrollment.class.pricePerCycle || 0),
        isFormation: Boolean(fromEnrollment.class.isFormation),
        payerStatus: fromEnrollment.payerStatus || fromEnrollment.student?.payerStatus || "NORMAL",
        discountType: (fromEnrollment as any).discountType,
        discountValue: (fromEnrollment as any).discountValue,
        payerHistory: (fromEnrollment as any).payerHistory,
        teacherPercentage: fromTeacherPct,
        tuitionVouchers: studentVouchers,
        transfersIn: fromEnrollment.transfersTo || [],
        transfersOut: fromEnrollment.transfersFrom || [],
        creditResetOffset: Number(fromEnrollment.creditResetOffset || 0),
        attendances: fromAttendances,
        lessons: fromLessons,
        catchUps: fromCatchUps,
        enrolledAt: fromEnrollment.enrolledAt,
        enrollmentStatus: fromEnrollment.status,
      });

      const availableSessionsFrom = Math.max(0, creditMetricsFrom.transferableSessions);
      const requestedSessions = Number(transferredSessions ?? 0);

      if (isNaN(requestedSessions) || requestedSessions < 0) {
        throw new Error("يرجى إدخال عدد حصص صحيح للتحويل. / Veuillez spécifier un nombre valide de séances à transférer.");
      }
      if (requestedSessions > availableSessionsFrom) {
        throw new Error(
          `لا يمكن تحويل أكثر من الرصيد المتاح (${availableSessionsFrom} حصص). / Impossible de transférer plus que le solde disponible (${availableSessionsFrom} séances).`
        );
      }
      finalTransferredSessions = requestedSessions;

      // Calculate unit session price honoring snapshotted voucher slot values
      const transferWithAmount = (fromEnrollment.transfersTo || []).find(
        (t) => Number(t.amount) > 0 && t.transferredSessions > 0
      );

      let sessionPrice = 0;
      const transferableTailSlots =
        finalTransferredSessions > 0 && creditMetricsFrom.slotSchedule.slots.length >= finalTransferredSessions
          ? creditMetricsFrom.slotSchedule.slots.slice(
              creditMetricsFrom.slotSchedule.slots.length - finalTransferredSessions
            )
          : [];
      if (transferableTailSlots.length > 0) {
        const totalSlotValue = transferableTailSlots.reduce((s, slot) => s + slot.unitPrice, 0);
        sessionPrice = totalSlotValue / transferableTailSlots.length;
        transferredAmount = Math.round(totalSlotValue);
      } else {
        if (creditMetricsFrom.effectiveLessonPrice > 0) {
          sessionPrice = creditMetricsFrom.effectiveLessonPrice;
        } else if (fromEnrollment.class.pricePerCycle && Number(fromEnrollment.class.pricePerCycle) > 0) {
          sessionPrice = Number(fromEnrollment.class.pricePerCycle) / 4;
        } else if (transferWithAmount) {
          sessionPrice = Number(transferWithAmount.amount) / transferWithAmount.transferredSessions;
        } else if (toClass.pricePerCycle && Number(toClass.pricePerCycle) > 0) {
          sessionPrice = Number(toClass.pricePerCycle) / 4;
        }
        transferredAmount = Math.round(Number(finalTransferredSessions) * sessionPrice);
      }

      // Count held trailing absences to document if open-ended absences were transferred
      const isSameTeacher = Boolean(
        fromClass.teacherId &&
          toClass.teacherId &&
          fromClass.teacherId === toClass.teacherId
      );
      const heldSessions = creditMetricsFrom.openEndedHeldSessions;
      const previouslyTaggedHeld = extractSameTeacherHeldFromTransfers(fromEnrollment.transfersFrom);
      const remainingUntaggedHeld = Math.max(0, heldSessions - previouslyTaggedHeld);
      const unheldRemaining = Math.max(0, creditMetricsFrom.netSessions);
      const rawTransferredHeld = Math.min(
        remainingUntaggedHeld,
        Math.max(0, finalTransferredSessions - unheldRemaining)
      );
      // When closing a same-teacher enrollment via full transfer while unpaid trailing absences
      // exist (netSessions < 0), carry those unpaid held absences into the new group as well so
      // they are neither stranded on the closed group nor lost from teacher payroll.
      const unpaidHeldDeficit =
        isSameTeacher &&
        finalTransferredSessions >= availableSessionsFrom &&
        creditMetricsFrom.netSessions < 0
          ? Math.min(remainingUntaggedHeld - rawTransferredHeld, Math.abs(creditMetricsFrom.netSessions))
          : 0;
      const transferredHeldSessions = Math.min(
        remainingUntaggedHeld,
        rawTransferredHeld + unpaidHeldDeficit
      );
      const toTeacherOverride = (toClass.teacherClassRates as any[])?.find(
        (tcr: any) => tcr.teacherId === toClass.teacherId
      )?.percentage;
      const toTeacherPct =
        toTeacherOverride != null
          ? Number(toTeacherOverride)
          : (toClass.teacher as any)?.TeacherPayRate?.[0]?.percentageOfSessionFee != null
          ? Number((toClass.teacher as any).TeacherPayRate[0].percentageOfSessionFee)
          : null;
      const toEffectiveSessionPrice = computeStudentSessionFee({
        payerStatus: toEnrollment?.payerStatus || "NORMAL",
        discountType: (toEnrollment as any)?.discountType,
        discountValue: (toEnrollment as any)?.discountValue,
        pricePerCycle: Number(toClass.pricePerCycle || 0),
        teacherPercentage: toTeacherPct,
        isFormation: Boolean(toClass.isFormation),
      }).studentSessionFee;

      const isDifferentPrice =
        transferredAmount > 0 &&
        ((Number(fromClass.pricePerCycle || 0) > 0 &&
          Number(toClass.pricePerCycle || 0) > 0 &&
          Math.abs(Number(fromClass.pricePerCycle) - Number(toClass.pricePerCycle)) >= 1) ||
          (sessionPrice > 0 &&
            toEffectiveSessionPrice > 0 &&
            Math.abs(sessionPrice - toEffectiveSessionPrice) >= 1));

      const metaTags: string[] = [];
      if (transferredHeldSessions > 0) {
        metaTags.push(
          `[تحويل يشمل ${transferredHeldSessions} حصة غياب مفتوح قابلة للاسترجاع / Transfert incluant ${transferredHeldSessions} absence(s) ouverte(s)]`
        );
        if (isSameTeacher) {
          metaTags.push(`[SAME_TEACHER_HELD:${transferredHeldSessions}]`);
        }
      }
      if (isDifferentPrice) {
        metaTags.push(`[PRICE_DIFF_VIREMENT]`);
      }

      const autoNote = metaTags.join(" ");
      const finalNotes = notes ? (autoNote ? `${notes} ${autoNote}` : notes) : (autoNote || null);

      // Record EnrollmentTransfer with amount and notes
      await tx.enrollmentTransfer.create({
        data: {
          fromEnrollmentId: fromEnrollment.id,
          toEnrollmentId: toEnrollment.id,
          transferredSessions: Number(finalTransferredSessions),
          amount: transferredAmount,
          notes: finalNotes,
          transferredAt: new Date(),
          transferredBy: session.userId || "admin",
        },
      });

      // Always mark fromEnrollment as TRANSFERRED on a full transfer (finalTransferredSessions >= availableSessionsFrom),
      // when transferring with 0 lessons (moving groups without moving credits), or when switching to a brand-new
      // group of the SAME teacher while transferring all regular unheld sessions (prevents concurrent active
      // duplicate enrollments in two slots of the same teacher and repeated auto-absent marks).
      const shouldMarkTransferred =
        finalTransferredSessions >= availableSessionsFrom ||
        finalTransferredSessions === 0 ||
        (isSameTeacher && !isTargetAlreadyEnrolled && finalTransferredSessions >= unheldRemaining);
      if (shouldMarkTransferred) {
        await tx.enrollment.update({
          where: { id: fromEnrollment.id },
          data: { status: "TRANSFERRED" },
        });
      }
    });

    try {
      await revalidateFinancialRoutes({
        classId: toClassId,
        studentId,
        branchId: toClass.branchId,
      });
      if (fromEnrollment.classId) {
        await revalidateFinancialRoutes({
          classId: fromEnrollment.classId,
          branchId: fromEnrollment.class.branchId,
        });
      }
      safeRevalidatePath("/list/attendance");
      safeRevalidatePath(`/list/attendance/class/${fromEnrollment.classId}`);
      safeRevalidatePath(`/list/attendance/class/${toClassId}`);
      safeRevalidatePath("/list/payroll");
      const waRevoked = await revokeSettledCreditNotificationsForStudent(studentId, toClassId);
      if (waRevoked.revokedCount + waRevoked.dismissedCount > 0) {
        safeRevalidatePath("/list/whatsapp-queue");
      }
    } catch {
      // Ignore if executed outside Next.js request context (e.g. standalone test scripts)
    }

    const branchTransferNote =
      fromEnrollment.class.branchId !== toClass.branchId && transferredAmount > 0
        ? ` (تم تحويل مبلغ ${transferredAmount.toLocaleString("ar-DZ")} دج من فرع ${fromEnrollment.class.branch.name} إلى فرع ${toClass.branch.name})`
        : "";

    const unenrollNote = ` (تم تحويل التلميذ من ${fromEnrollment.class.name} إلى ${toClass.name})`;

    return {
      success: true,
      error: false,
      message: `تم تحويل ${finalTransferredSessions} حصص من ${fromEnrollment.class.name} إلى ${toClass.name} بنجاح.${branchTransferNote}${unenrollNote}`,
    };
  } catch (err: any) {
    console.error("transferEnrollmentCredit error:", err);
    return { success: false, error: true, message: err?.message || "فشل في تحويل رصيد الحصص." };
  }
};

// CANCEL / UNDO GROUP CREDIT TRANSFER
export const cancelEnrollmentTransfer = async (transferId: number) => {
  try {
    const session = await getAuthSession();
    if (!session.isOwnerOrAdmin && !session.isBranchAdmin) {
      return {
        success: false,
        error: true,
        message: "غير مصرح لك بإلغاء عملية التحويل. / Non autorisé à annuler le transfert.",
      };
    }

    const transfer = await prisma.enrollmentTransfer.findUnique({
      where: { id: Number(transferId) },
      include: {
        fromEnrollment: {
          include: {
            student: true,
            class: { include: { branch: true } },
            transfersFrom: true,
            transfersTo: true,
            payerHistory: { orderBy: { effectiveFrom: "asc" } },
          },
        },
        toEnrollment: {
          include: {
            student: true,
            class: { include: { branch: true } },
            transfersFrom: true,
            payerHistory: { orderBy: { effectiveFrom: "asc" } },
            transfersTo: {
              include: {
                fromEnrollment: {
                  include: { class: { select: { id: true, pricePerCycle: true } } },
                },
              },
            },
          },
        },
      },
    });

    if (!transfer) {
      return {
        success: false,
        error: true,
        message: "عملية التحويل غير موجودة. / Opération de transfert introuvable.",
      };
    }

    const fromBranchId = transfer.fromEnrollment.class.branchId;
    const toBranchId = transfer.toEnrollment.class.branchId;
    if (
      !session.isOwner &&
      !canUserAccessBranch(session.rawRole, session.branchIds, fromBranchId) &&
      !canUserAccessBranch(session.rawRole, session.branchIds, toBranchId)
    ) {
      return {
        success: false,
        error: true,
        message: "لا تملك صلاحية الوصول إلى هذا الفرع. / Accès non autorisé à cette annexe.",
      };
    }

    const linkedRefunds = await prisma.refund.count({
      where: {
        reason: { startsWith: `[TRF-#${transfer.id}]` },
        voucher: { isVoided: false },
      },
    });

    if (linkedRefunds > 0) {
      return {
        success: false,
        error: true,
        message:
          "لا يمكن إلغاء هذا التحويل لوجود وصل استرجاع مالي مرتبط به. يرجى إلغاء وصل الاسترجاع أولاً. / Impossible d'annuler ce transfert car un remboursement y est associé.",
      };
    }

    const studentId = transfer.fromEnrollment.studentId;
    const fromClassName = transfer.fromEnrollment.class.name;
    const toClassName = transfer.toEnrollment.class.name;

    await prisma.$transaction(async (tx) => {
      const isFormationTransfer = Boolean(
        transfer.fromEnrollment.class.isFormation && transfer.toEnrollment.class.isFormation
      );

      if (isFormationTransfer) {
        const voucherMatch = (transfer.notes || "").match(/\[FORMATION_VOUCHERS:([\d,]+)\]/);
        const movedVoucherIds = voucherMatch
          ? voucherMatch[1]
              .split(",")
              .map((s) => parseInt(s.trim(), 10))
              .filter((n) => !isNaN(n) && n > 0)
          : [];

        if (movedVoucherIds.length > 0) {
          const revertVouchers = await tx.voucher.findMany({
            where: {
              id: { in: movedVoucherIds },
              studentId,
              classId: transfer.toEnrollment.classId,
            },
            select: { id: true },
          });
          for (const rv of revertVouchers) {
            await tx.voucher.update({
              where: { id: rv.id },
              data: {
                classId: transfer.fromEnrollment.classId,
                targetBranchId: transfer.fromEnrollment.class.branchId,
                lastEditedAt: new Date(),
                lastEditedBy: session.userId || "admin",
              },
            });
            await tx.voucherEdit.create({
              data: {
                voucherId: rv.id,
                editedBy: session.userId || "admin",
                fieldName: "classId",
                oldValue: String(transfer.toEnrollment.classId),
                newValue: String(transfer.fromEnrollment.classId),
                reason: `Annulation du transfert #${transfer.id}`,
              },
            });
          }
        }

        if (transfer.fromEnrollment.class.formationLevelId) {
          await tx.levelTest.updateMany({
            where: {
              studentId,
              classId: transfer.toEnrollment.classId,
              formationLevelId: transfer.fromEnrollment.class.formationLevelId,
            },
            data: {
              classId: transfer.fromEnrollment.classId,
            },
          });
        }
      }

      // 1. Delete any auto-recorded transfer catch-up attendance created by this transfer
      await tx.catchUpAttendance.deleteMany({
        where: {
          studentId,
          recordedBy: "transfer",
          recordedAt: {
            gte: new Date(new Date(transfer.transferredAt).getTime() - 60 * 1000),
          },
        },
      });

      // 2. Delete the EnrollmentTransfer record
      await tx.enrollmentTransfer.delete({
        where: { id: transfer.id },
      });

      // 3. Restore source enrollment (fromEnrollment) to ACTIVE
      await tx.enrollment.update({
        where: { id: transfer.fromEnrollmentId },
        data: { status: "ACTIVE" },
      });

      // 4. Evaluate target enrollment (toEnrollment) and revert/deactivate if it was only created or reactivated by this transfer
      const remainingTransfersIn = (transfer.toEnrollment.transfersTo || []).filter(
        (t) => t.id !== transfer.id
      );
      const transfersOutOnTarget = transfer.toEnrollment.transfersFrom || [];

      const targetVouchers = await tx.voucher.findMany({
        where: {
          studentId,
          classId: transfer.toEnrollment.classId,
          isVoided: false,
          isRefund: false,
        },
        include: { refunds: true },
        orderBy: { issuedAt: "desc" },
      });

      const targetTuitionVouchers = targetVouchers.filter(
        (v) => v.paymentType === "TUITION_4SESSION"
      );
      const hasVoucherAfterTransfer = targetVouchers.some(
        (v) =>
          v.issuedAt &&
          new Date(v.issuedAt).getTime() >= new Date(transfer.transferredAt).getTime() - 60 * 1000
      );

      if (!hasVoucherAfterTransfer) {
        const rawTargetLessons = await tx.lesson.findMany({
          where: {
            OR: [
              { classId: transfer.toEnrollment.classId },
              { lessonGroups: { some: { classId: transfer.toEnrollment.classId } } },
            ],
            isFree: false,
            attendances: { some: {} },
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
        });

        const updatedToEnrollment = {
          ...transfer.toEnrollment,
          transfersTo: remainingTransfersIn,
          transfersFrom: transfersOutOnTarget,
        };

        const targetLessons = rawTargetLessons.filter((l) =>
          isLessonApplicableToEnrollment(l, transfer.toEnrollment.classId, updatedToEnrollment as any)
        );
        const targetLessonIds = targetLessons.map((l) => l.id);

        const targetAttendances = await tx.attendance.findMany({
          where: {
            studentId,
            isRevisionVisitor: false,
            lessonId: { in: targetLessonIds.length > 0 ? targetLessonIds : [-1] },
          },
          select: { lessonId: true, status: true },
        });

        const targetCatchUps = await tx.catchUpAttendance.findMany({
          where: {
            studentId,
            missedLesson: {
              OR: [
                { classId: transfer.toEnrollment.classId },
                { lessonGroups: { some: { classId: transfer.toEnrollment.classId } } },
              ],
            },
          },
          select: {
            missedLessonId: true,
            catchUpLessonId: true,
            recordedAt: true,
            recordedBy: true,
            missedLesson: {
              select: { id: true, startsAt: true, isFree: true, isTeacherAbsent: true, classId: true },
            },
          },
        });

        const targetMetrics = computeStudentCreditAndSessions({
          pricePerCycle: Number(transfer.toEnrollment.class.pricePerCycle || 0),
          isFormation: Boolean(transfer.toEnrollment.class.isFormation),
          payerStatus:
            transfer.toEnrollment.payerStatus ||
            transfer.toEnrollment.student?.payerStatus ||
            "NORMAL",
          discountType: (transfer.toEnrollment as any).discountType,
          discountValue: (transfer.toEnrollment as any).discountValue,
          payerHistory: (transfer.toEnrollment as any).payerHistory,
          tuitionVouchers: targetTuitionVouchers,
          transfersIn: remainingTransfersIn,
          transfersOut: transfersOutOnTarget,
          creditResetOffset: Number(transfer.toEnrollment.creditResetOffset || 0),
          attendances: targetAttendances,
          lessons: targetLessons,
          catchUps: targetCatchUps,
          enrolledAt: transfer.toEnrollment.enrolledAt,
          enrollmentStatus: transfer.toEnrollment.status,
        });

        if (targetMetrics.netSessions <= 0 && remainingTransfersIn.length === 0) {
          if (transfersOutOnTarget.length > 0 || targetVouchers.length > 0) {
            await tx.enrollment.update({
              where: { id: transfer.toEnrollmentId },
              data: { status: "TRANSFERRED" },
            });
          } else {
            await tx.enrollment.update({
              where: { id: transfer.toEnrollmentId },
              data: { status: "UNENROLLED" },
            });
          }
        }
      }

      await tx.auditLog.create({
        data: {
          userId: session.userId || "admin",
          userName: session.userId || "admin",
          action: "TRANSFER_CANCELLED",
          entityType: "EnrollmentTransfer",
          entityId: String(transfer.id),
          oldValue: JSON.stringify({
            id: transfer.id,
            studentId,
            fromClassId: transfer.fromEnrollment.classId,
            fromClassName,
            toClassId: transfer.toEnrollment.classId,
            toClassName,
            transferredSessions: transfer.transferredSessions,
            amount: Number(transfer.amount || 0),
          }),
          newValue: JSON.stringify({ cancelled: true }),
        },
      });
    });

    try {
      await revalidateFinancialRoutes({
        classId: transfer.toEnrollment.classId,
        studentId,
        branchId: toBranchId,
      });
      await revalidateFinancialRoutes({
        classId: transfer.fromEnrollment.classId,
        studentId,
        branchId: fromBranchId,
      });
      safeRevalidatePath("/list/attendance");
      safeRevalidatePath(`/list/attendance/class/${transfer.fromEnrollment.classId}`);
      safeRevalidatePath(`/list/attendance/class/${transfer.toEnrollment.classId}`);
      safeRevalidatePath("/list/payroll");
    } catch {
      // Ignore outside request context
    }

    return {
      success: true,
      error: false,
      message: `تم إلغاء وحذف التحويل من ${fromClassName} إلى ${toClassName} وإعادة تفعيل التسجيل السابق بنجاح. / Le transfert de ${fromClassName} vers ${toClassName} a été annulé et supprimé avec succès.`,
    };
  } catch (err: any) {
    console.error("cancelEnrollmentTransfer error:", err);
    return {
      success: false,
      error: true,
      message: err?.message || "فشل في إلغاء عملية التحويل. / Échec de l'annulation du transfert.",
    };
  }
};

// OWNER-ONLY INSCRIPTION FEE OVERRIDE (§2.1)
export const overrideEnrollmentFee = async (
  enrollmentId: number,
  forceWaive: boolean,
  note: string
) => {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "فقط المالك يملك صلاحية تجاوز قاعدة رسم التسجيل." };
    }

    const enrollment = await prisma.enrollment.findUnique({
      where: { id: enrollmentId },
      include: { class: true },
    });
    if (!enrollment) {
      return { success: false, error: true, message: "التسجيل غير موجود." };
    }

    await prisma.enrollment.update({
      where: { id: enrollmentId },
      data: {
        inscriptionFeeCharged: !forceWaive,
        inscriptionFeeAmount: forceWaive ? null : enrollment.class.inscriptionFee,
        feeOverriddenByOwner: true,
        feeOverrideNote: note || (forceWaive ? "إعفاء يدوي من المالك" : "فرض يدوي من المالك"),
      },
    });

    await revalidateFinancialRoutes({
      classId: enrollment.classId,
      studentId: enrollment.studentId,
      branchId: enrollment.class.branchId,
    });
    return { success: true, error: false, message: "تم تطبيق الاستثناء بنجاح." };
  } catch (err: any) {
    console.error("overrideEnrollmentFee error:", err);
    return { success: false, error: true, message: "فشل في تطبيق استثناء رسم التسجيل." };
  }
};

/**
 * Resolves the branch cashbox physically disbursing a cash refund:
 * - Branch admin: strictly their own assigned branch cashbox.
 * - Owner: the active branch selected in BranchSwitcher (falling back to fallbackBranchId).
 */
async function resolveRefundDisbursingBranchId(
  session: Awaited<ReturnType<typeof getAuthSession>>,
  fallbackBranchId: number
): Promise<number> {
  if (!session.isOwner && session.branchIds.length > 0) {
    return session.branchIds[0];
  }
  const activeBranchId = await getActiveBranchId();
  return activeBranchId || fallbackBranchId;
}

export const createRefund = async (
  currentState: CurrentState,
  data: RefundSchema
) => {
  // Triggers financial cache revalidation via revalidateFinancialRoutes (/list/daily-ledger, /list/revenue)
  try {
    const session = await getAuthSession();
    if (!session.isOwnerOrAdmin) {
      return { success: false, error: true, message: "غير مصرح لك بإجراء استرداد مالي." };
    }

    if (!data.voucherId && !data.transferId) {
      return { success: false, error: true, message: "معرف الوصل أو التحويل مطلوب لإجراء الاسترداد." };
    }

    if (!data.amount || data.amount <= 0) {
      return { success: false, error: true, message: "مبلغ الاسترداد يجب أن يكون أكبر من الصفر." };
    }

    if (!data.reason || data.reason.trim().length < 3) {
      return { success: false, error: true, message: "سبب الاسترداد إلزامي لضمان سجل المراجعة (3 أحرف على الأقل)." };
    }

    // =========================================================================
    // BRANCH A: REFUNDING A CREDIT TRANSFER (EnrollmentTransfer)
    // =========================================================================
    if (data.transferId && !data.voucherId) {
      const transfer = await prisma.enrollmentTransfer.findUnique({
        where: { id: data.transferId },
        include: {
          fromEnrollment: {
            include: {
              class: { include: { branch: true } },
              student: { include: { family: true } },
            },
          },
          toEnrollment: {
            include: {
              class: { include: { branch: true } },
              student: { include: { family: true } },
              transfersFrom: true,
              transfersTo: true,
            },
          },
        },
      });

      if (!transfer) {
        return { success: false, error: true, message: "عملية تحويل الرصيد المحددة غير موجودة." };
      }

      const fromBranchId = transfer.fromEnrollment.class.branchId;
      const toBranchId = transfer.toEnrollment.class.branchId;
      const hasBranchAccess =
        session.isOwner ||
        !session.userId ||
        canUserAccessBranch(session.rawRole, session.branchIds, fromBranchId) ||
        canUserAccessBranch(session.rawRole, session.branchIds, toBranchId);

      if (!hasBranchAccess) {
        return { success: false, error: true, message: "غير مصرح لك بإجراء استرداد لتحويل يتبع فرعاً آخر." };
      }

      const student = transfer.toEnrollment.student || transfer.fromEnrollment.student;
      if (student?.family?.payerStudentId && student.family.payerStudentId !== student.id) {
        const payerInFromClass = await prisma.enrollment.findFirst({
          where: {
            studentId: student.family.payerStudentId,
            classId: transfer.fromEnrollment.classId,
            status: "ACTIVE",
          },
        });
        if (payerInFromClass && Number(student.family.discountPercentage ?? 50) >= 100) {
          return {
            success: false,
            error: true,
            message: "لا يمكن استرداد مبالغ لطالب معفى بموجب تخفيض الأخوة. / Aucun remboursement pour un élève exonéré fratrie.",
          };
        }
      }

      // Find any prior refunds recorded for this transfer
      const existingTransferRefunds = await prisma.refund.findMany({
        where: {
          voucher: { studentId: student.id },
          reason: { startsWith: `[TRF-#${transfer.id}]` },
        },
      });
      const totalRefundedSoFar = existingTransferRefunds.reduce((sum, r) => sum + Number(r.amount), 0);

      const fallbackCyclePrice = Number(
        transfer.toEnrollment.class.pricePerCycle || transfer.fromEnrollment.class.pricePerCycle || 0
      );
      const fallbackSessionPrice = fallbackCyclePrice > 0 ? fallbackCyclePrice / 4 : 0;
      const transferAmount =
        Number(transfer.amount) > 0
          ? Number(transfer.amount)
          : Math.round(transfer.transferredSessions * fallbackSessionPrice);
      const pricePerSession =
        transfer.transferredSessions > 0 ? transferAmount / transfer.transferredSessions : fallbackSessionPrice;
      const remainingBalance = Math.max(0, transferAmount - totalRefundedSoFar);

      if (remainingBalance <= 0 || transfer.transferredSessions <= 0) {
        return {
          success: false,
          error: true,
          message: "هذا التحويل مسترجع بالكامل مسبقاً ولا يمكن استرداد أي مبالغ إضافية منه.",
        };
      }

      const destClassId = transfer.toEnrollment.classId;
      const [classLessons, studentAttendances, studentCatchUps, destClassVouchers] = await Promise.all([
        prisma.lesson.findMany({
          where: {
            classId: destClassId,
            isFree: false,
            attendances: { some: {} },
          },
          select: { id: true, startsAt: true, isFree: true },
          orderBy: { startsAt: "asc" },
        }),
        prisma.attendance.findMany({
          where: {
            studentId: student.id,
            isRevisionVisitor: false,
            lesson: { classId: destClassId },
          },
          select: { lessonId: true, status: true },
        }),
        prisma.catchUpAttendance.findMany({
          where: {
            studentId: student.id,
            missedLesson: { classId: destClassId },
          },
          select: { missedLessonId: true, recordedAt: true },
        }),
        prisma.voucher.findMany({
          where: {
            studentId: student.id,
            classId: destClassId,
            paymentType: "TUITION_4SESSION",
            isVoided: false,
            isRefund: false,
          },
          include: { refunds: true },
        }),
      ]);

      const offsetDest = Number(transfer.toEnrollment.creditResetOffset || 0);
      const resetEventsDest =
        offsetDest > 0
          ? parseCreditResetEventsFromAuditLogs(
              await prisma.auditLog.findMany({
                where: {
                  entityType: "ENROLLMENT",
                  action: "REINSTATE_ENROLLMENT",
                  entityId: String(transfer.toEnrollment.id),
                },
                select: { id: true, action: true, oldValue: true, newValue: true, timestamp: true },
                orderBy: [{ timestamp: "asc" }, { id: "asc" }],
              })
            )
          : null;
      const transferInStartDest = resolveCurrentTransferInStartMs(
        transfer.toEnrollment.transfersTo,
        transfer.toEnrollment.transfersFrom
      );

      const classifiedHistory = classifyStudentAttendanceHistory({
        lessons: classLessons,
        attendances: studentAttendances,
        catchUps: studentCatchUps,
        referenceDate: new Date(),
        creditResetOffset: offsetDest,
        creditResetEvents: resetEventsDest,
        postTransferStartAfter: transferInStartDest ? new Date(transferInStartDest) : null,
        enrolledAt: transfer.toEnrollment.enrolledAt,
      });

      const trailingHeldLessonIds = classifiedHistory.filter((h) => h.isHeld).map((h) => h.lessonId);
      const sameTeacherHeldInDest = extractSameTeacherHeldFromTransfers(transfer.toEnrollment.transfersTo);
      const hasPostTransferPresenceDest = classifiedHistory.some(
        (h) =>
          h.isConsumedCredit &&
          (h.classification === "PRESENT" || h.classification === "CAUGHT_UP_ABSENCE")
      );
      const resolvedSameTeacherHeldDest = hasPostTransferPresenceDest ? sameTeacherHeldInDest : 0;

      const settledConsumedSessions =
        classifiedHistory.filter(
          (h) =>
            h.isConsumedCredit &&
            (h.classification === "PRESENT" ||
              h.classification === "INTERLEAVED_ABSENCE" ||
              h.classification === "FORFEITED_DROPOUT" ||
              h.classification === "CAUGHT_UP_ABSENCE" ||
              h.classification === "SUSPENDED_ABSENCE")
        ).length +
        classifiedHistory.filter((h) => h.bothPresentAndCaughtUp).length +
        resolvedSameTeacherHeldDest;

      const transferredOutDest =
        transfer.toEnrollment.transfersFrom?.reduce((sum, t) => sum + t.transferredSessions, 0) || 0;

      const destCyclePrice = Math.max(0, Number(transfer.toEnrollment.class.pricePerCycle || 0));
      const destLessonPrice = destCyclePrice > 0 ? destCyclePrice / 4 : 0;

      const transferredInDest =
        transfer.toEnrollment.transfersTo?.reduce((sum, t) => {
          const fromCyclePrice = Number((t as any).fromEnrollment?.class?.pricePerCycle || 0);
          const isCrossPrice =
            (typeof t.notes === "string" && t.notes.includes("[PRICE_DIFF_VIREMENT]")) ||
            (fromCyclePrice > 0 && destCyclePrice > 0 && Math.abs(fromCyclePrice - destCyclePrice) >= 1);
          if (isCrossPrice && destLessonPrice > 0 && Number(t.amount || 0) > 0) {
            return sum + Math.floor(Number(t.amount) / destLessonPrice);
          }
          return sum + t.transferredSessions;
        }, 0) || 0;
      let totalPaidDest = 0;
      let totalPurchasedDest = 0;
      for (const v of destClassVouchers) {
        if (v.isVoided || v.isRefund || v.status === "REFUNDED") continue;
        const vAmount = Number(v.amount || 0);
        const vRefunded = v.refunds.reduce((sum, r) => sum + Number(r.amount || 0), 0);
        totalPaidDest += Math.max(0, vAmount - vRefunded);
        if (destLessonPrice <= 0) {
          const refundedSessions = vAmount > 0 ? Math.floor(vRefunded / (vAmount / 4)) : 0;
          totalPurchasedDest += Math.max(0, 4 - refundedSessions);
        }
      }
      if (destLessonPrice > 0) {
        totalPurchasedDest = Math.floor(totalPaidDest / destLessonPrice);
      }

      const netRefundableSessions =
        totalPurchasedDest + transferredInDest - transferredOutDest + offsetDest - settledConsumedSessions;
      const prevRefundedSessions =
        pricePerSession > 0 ? Math.round(totalRefundedSoFar / pricePerSession) : 0;
      const remainingTransferSessions = Math.max(0, transfer.transferredSessions - prevRefundedSessions);
      const unconsumedInTransfer = Math.max(0, Math.min(remainingTransferSessions, netRefundableSessions));
      const maxRefundableByConsumption = Math.round(unconsumedInTransfer * pricePerSession);
      const maxRefundable = Math.min(remainingBalance, maxRefundableByConsumption);

      if (maxRefundable <= 0 || unconsumedInTransfer <= 0) {
        return {
          success: false,
          error: true,
          message: "جميع حصص هذا التحويل قد تم استهلاكها بالفعل بالحضور المؤكد. لا يمكن إجراء أي استرداد مالي. / Toutes les séances transférées ont déjà été consommées. Aucun remboursement n'est possible.",
        };
      }

      if (data.amount > maxRefundable) {
        return {
          success: false,
          error: true,
          message: `مبلغ الاسترداد المطلوب (${data.amount.toLocaleString()} دج) يتجاوز الحد الأقصى المسموح به للحصص المتبقية القابلة للاسترداد (${maxRefundable.toLocaleString()} دج - ${unconsumedInTransfer} حصص متبقية). / Le montant demandé (${data.amount.toLocaleString()} DZD) dépasse le plafond autorisé pour les séances restantes remboursables (${maxRefundable.toLocaleString()} DZD - ${unconsumedInTransfer} séances restantes).`,
        };
      }

      const newTotalRefunded = totalRefundedSoFar + data.amount;
      const newRemainingBalance = Math.max(0, remainingBalance - data.amount);
      const isFullRefund = newRemainingBalance <= 0 || data.amount >= maxRefundable;
      const targetRefundedSessions = isFullRefund
        ? prevRefundedSessions + unconsumedInTransfer
        : pricePerSession > 0
        ? Math.max(prevRefundedSessions + 1, Math.round(newTotalRefunded / pricePerSession))
        : prevRefundedSessions + 1;
      const sessionsToDeduct = Math.min(
        unconsumedInTransfer,
        Math.max(1, targetRefundedSessions - prevRefundedSessions)
      );
      const remainingNetSessionsAfter = netRefundableSessions - sessionsToDeduct;
      const userIdentifier = session.userId || "admin";
      const refundBranchId = await resolveRefundDisbursingBranchId(session, toBranchId);
      let createdRefundVoucherNumber: number | null = null;

      await prisma.$transaction(async (tx) => {
        let refundSeries = await tx.voucherSeries.findFirst({
          where: {
            issuingBranchId: refundBranchId,
            scope: "REFUND",
          },
          orderBy: { id: "asc" },
        });

        if (!refundSeries) {
          refundSeries = await tx.voucherSeries.create({
            data: {
              issuingBranchId: refundBranchId,
              scope: "REFUND",
              targetBranchId: null,
              currentNumber: 0,
            },
          });
        }

        const updatedRefundSeries = await tx.voucherSeries.update({
          where: { id: refundSeries.id },
          data: { currentNumber: { increment: 1 } },
        });
        const refundVoucherNumber = updatedRefundSeries.currentNumber;
        createdRefundVoucherNumber = refundVoucherNumber;

        // Create the flagged Refund Voucher in the destination class
        const createdRefundVoucher = await tx.voucher.create({
          data: {
            seriesId: refundSeries.id,
            number: refundVoucherNumber,
            studentId: student.id,
            classId: destClassId,
            issuingBranchId: refundBranchId,
            targetBranchId: toBranchId,
            paymentType: "TUITION_4SESSION",
            amount: new Prisma.Decimal(data.amount),
            isPartial: false,
            isRefund: true,
            issuedBy: userIdentifier,
            issuedAt: new Date(),
            isVoided: false,
            status: "REFUND",
          },
        });

        // Create Refund record tagged with [TRF-#id] for audit trail and ledger sync
        await tx.refund.create({
          data: {
            voucherId: createdRefundVoucher.id,
            amount: new Prisma.Decimal(data.amount),
            reason: `[TRF-#${transfer.id}] ${data.reason.trim()}`,
            refundedBy: userIdentifier,
            refundedAt: new Date(),
          },
        });

        // Deduct refunded sessions from destination enrollment's net credit
        await tx.enrollment.update({
          where: { id: transfer.toEnrollmentId },
          data: {
            creditResetOffset: { decrement: sessionsToDeduct },
            ...(newRemainingBalance <= 0 && remainingNetSessionsAfter <= 0
              ? { status: "REFUNDED" }
              : {}),
          },
        });

        // Record refund in DailyLedger
        await upsertDailyLedger(tx, {
          branchId: refundBranchId,
          date: new Date(),
          type: "REFUND",
          amount: data.amount,
        });

        // Create general AuditLog
        await tx.auditLog.create({
          data: {
            entityType: "EnrollmentTransfer",
            entityId: String(transfer.id),
            action: isFullRefund ? "REFUND_FULL" : "REFUND_PARTIAL",
            branchId: refundBranchId,
            userId: userIdentifier,
            userName: userIdentifier,
            oldValue: String(remainingBalance),
            newValue: String(newRemainingBalance),
            details: `استرداد ${isFullRefund ? "كامل" : "جزئي"} بمبلغ ${data.amount} دج (${sessionsToDeduct} حصص) لتحويل الرصيد #TRF-${transfer.id}، وتم إصدار وصل استرداد جديد #${refundVoucherNumber}. السبب: ${data.reason.trim()}`,
            timestamp: new Date(),
          },
        });

        if (trailingHeldLessonIds.length > 0) {
          await tx.attendance.updateMany({
            where: {
              studentId: student.id,
              lessonId: { in: trailingHeldLessonIds },
            },
            data: {
              status: "NOT_DEFINED",
              justification: `Remboursé au parent (${data.reason.trim()}) / مسترجع للولي`,
            },
          });
        }
      });

      try {
        await revalidateFinancialRoutes({
          classId: destClassId,
          studentId: student.id,
          branchId: refundBranchId,
        });
        if (transfer.fromEnrollment.classId && transfer.fromEnrollment.classId !== destClassId) {
          await revalidateFinancialRoutes({
            classId: transfer.fromEnrollment.classId,
            branchId: fromBranchId,
          });
        }
        safeRevalidatePath(`/list/reports`);
      } catch {
        // Ignore revalidatePath errors in non-HTTP request contexts
      }

      return {
        success: true,
        error: false,
        message:
          newRemainingBalance <= 0
            ? `تم استرداد كامل قيمة التحويل #TRF-${transfer.id} (${data.amount.toLocaleString()} دج) وإصدار وصل استرداد جديد #${createdRefundVoucherNumber}.`
            : `تم استرداد مبلغ جزئي (${data.amount.toLocaleString()} دج) من التحويل #TRF-${transfer.id} وإصدار وصل استرداد جديد #${createdRefundVoucherNumber}. الرصيد المتبقي: ${newRemainingBalance.toLocaleString()} دج.`,
      };
    }

    // =========================================================================
    // BRANCH B: REFUNDING A VOUCHER
    // =========================================================================
    const voucher = await prisma.voucher.findUnique({
      where: { id: data.voucherId! },
      include: {
        refunds: true,
        class: {
          include: {
            teacherClassRates: true,
            teacher: {
              include: {
                TeacherPayRate: { orderBy: { effectiveFrom: "desc" }, take: 1 },
              },
            },
          },
        },
      },
    });

    if (!voucher) {
      return { success: false, error: true, message: "الوصل المحدد غير موجود." };
    }

    // Branch authorization check
    const hasBranchAccess =
      session.isOwner ||
      !session.userId ||
      canUserAccessBranch(session.rawRole, session.branchIds, voucher.issuingBranchId) ||
      canUserAccessBranch(session.rawRole, session.branchIds, voucher.targetBranchId);

    if (!hasBranchAccess) {
      return { success: false, error: true, message: "غير مصرح لك بإجراء استرداد لوصل يتبع فرعاً آخر." };
    }

    // Calculate sum of existing refunds
    const totalRefundedSoFar = voucher.refunds.reduce((sum, r) => sum + Number(r.amount), 0);
    const voucherAmount = Number(voucher.amount);
    const unrefundedVoucherMoney = Math.max(0, voucherAmount - totalRefundedSoFar);

    // Validation 0: Cannot refund a refund voucher
    if (voucher.isRefund) {
      return {
        success: false,
        error: true,
        message: "لا يمكن استرداد وصل استرداد. يرجى اختيار وصل الدفع الأصلي. / Impossible de rembourser un reçu de remboursement.",
      };
    }

    // Validation 1: Cannot refund an already fully refunded or voided voucher
    if (voucher.isVoided || unrefundedVoucherMoney <= 0) {
      return {
        success: false,
        error: true,
        message: "هذا الوصل مسترجع بالكامل أو ملغى مسبقاً ولا يمكن استرداد أي مبالغ إضافية منه.",
      };
    }

    // Validation 2: Inscription fees can only be refunded if the student never attended (didn't start studying)
    if (voucher.paymentType === "INSCRIPTION") {
      const [inscLessons, inscAttendances, inscCatchUps] = await Promise.all([
        prisma.lesson.findMany({
          where: {
            ...(voucher.classId ? { classId: voucher.classId } : {}),
            isFree: false,
            attendances: { some: {} },
          },
          select: { id: true, startsAt: true, isFree: true, isTeacherAbsent: true },
          orderBy: { startsAt: "asc" },
        }),
        prisma.attendance.findMany({
          where: {
            studentId: voucher.studentId,
            isRevisionVisitor: false,
            ...(voucher.classId ? { lesson: { classId: voucher.classId } } : {}),
          },
          select: { lessonId: true, status: true },
        }),
        prisma.catchUpAttendance.findMany({
          where: {
            studentId: voucher.studentId,
            ...(voucher.classId ? { missedLesson: { classId: voucher.classId } } : {}),
          },
          select: { missedLessonId: true, recordedAt: true },
        }),
      ]);

      const consumedSessionsForInsc = computeStudentConsumedSessions({
        lessons: inscLessons,
        attendances: inscAttendances,
        catchUps: inscCatchUps,
      });

      if (consumedSessionsForInsc > 0) {
        return {
          success: false,
          error: true,
          message:
            "لا يمكن استرداد رسوم التسجيل بعد شروع الطالب في الدراسة (تسجيل حضور واحد على الأقل). / Les frais d'inscription ne sont remboursables que si l'élève n'a jamais assisté à un cours.",
        };
      }
    }

    let trailingHeldLessonIds: number[] = [];

    const isFormationOrBookOrInscription =
      Boolean(voucher.class?.isFormation) ||
      voucher.paymentType === "FORMATION" ||
      voucher.paymentType === "BOOK" ||
      voucher.paymentType === "INSCRIPTION";

    // Validation 3: For normal class tuition vouchers, enforce the cashback rule (§7.8)
    if (voucher.classId && !isFormationOrBookOrInscription) {
      // Must be a tuition cycle voucher
      if (voucher.paymentType !== "TUITION_4SESSION") {
        return {
          success: false,
          error: true,
          message: "لا يمكن تطبيق الاسترداد إلا على دورات الاشتراكات الدراسية (TUITION_4SESSION). / Le remboursement ne peut être appliqué que sur un cycle d'abonnement.",
        };
      }

      // Check that this is the student's MOST RECENT paid, currently-active cycle
      const studentClassVouchers = await prisma.voucher.findMany({
        where: {
          studentId: voucher.studentId,
          classId: voucher.classId,
          paymentType: "TUITION_4SESSION",
          isVoided: false,
          isRefund: false,
        },
        include: {
          refunds: true,
        },
        orderBy: [
          { issuedAt: "desc" },
          { id: "desc" },
        ],
      });

      const activeCycles = studentClassVouchers.filter((v) => {
        const refunded = v.refunds.reduce((sum, r) => sum + Number(r.amount), 0);
        const rem = Number(v.remainingBalance ?? (Number(v.amount) - refunded));
        return rem > 0;
      });

      if (activeCycles.length === 0 || activeCycles[0].id !== voucher.id) {
        return {
          success: false,
          error: true,
          message: "لا يمكن تطبيق الاسترداد إلا على أحدث دورة مدفوعة ونشطة للطالب. / Le remboursement ne peut être appliqué que sur le cycle actif le plus récent de l'élève.",
        };
      }

      // Sibling discount waiver check: applies ONLY on groups where both siblings are enrolled in
      const student = await prisma.student.findUnique({
        where: { id: voucher.studentId },
        include: { family: true },
      });
      let siblingDiscountPct = 0;
      if (voucher.classId && student?.family?.payerStudentId && student.family.payerStudentId !== voucher.studentId) {
        const payerInClass = await prisma.enrollment.findFirst({
          where: {
            studentId: student.family.payerStudentId,
            classId: voucher.classId,
            status: "ACTIVE",
          },
        });
        if (payerInClass) {
          siblingDiscountPct = Number((student.family as any)?.discountPercentage ?? 50);
        }
      }

      // Calculate consumed sessions using Massinissa School rules:
      // Consumed: PRESENT + INTERLEAVED_ABSENCE + FORFEITED_DROPOUT
      // Refundable/Unconsumed: PRE_START_ABSENCE + TRAILING_ABSENCE_HELD + NOT_DEFINED
      const [classLessons, studentAttendances, studentCatchUps] = await Promise.all([
        prisma.lesson.findMany({
          where: {
            classId: voucher.classId,
            isFree: false,
            attendances: { some: {} },
          },
          select: { id: true, startsAt: true, isFree: true },
          orderBy: { startsAt: "asc" },
        }),
        prisma.attendance.findMany({
          where: {
            studentId: voucher.studentId,
            isRevisionVisitor: false,
            lesson: { classId: voucher.classId },
          },
          select: { lessonId: true, status: true },
        }),
        prisma.catchUpAttendance.findMany({
          where: {
            studentId: voucher.studentId,
            missedLesson: { classId: voucher.classId },
          },
          select: { missedLessonId: true, recordedAt: true },
        }),
      ]);

      // Transfers & Enrollment (including discount / payerHistory)
      const enrollment = await prisma.enrollment.findFirst({
        where: {
          studentId: voucher.studentId,
          classId: voucher.classId,
        },
        include: {
          payerHistory: { orderBy: { effectiveFrom: "asc" } },
          transfersFrom: true,
          transfersTo: {
            include: {
              fromEnrollment: {
                include: { class: { select: { pricePerCycle: true } } },
              },
            },
          },
        },
      });

      const enrPayerStatus = enrollment?.payerStatus || student?.payerStatus || "NORMAL";
      // Sibling 100% waiver rejection only applies when enrollment is NOT explicitly DISCOUNTED by Owner
      if (enrPayerStatus !== "DISCOUNTED" && siblingDiscountPct >= 100) {
        return {
          success: false,
          error: true,
          message: "لا يمكن استرداد مبالغ لطالب معفى بموجب تخفيض الأخوة. / Aucun remboursement pour un élève exonéré fratrie.",
        };
      }

      const offset = Number(enrollment?.creditResetOffset || 0);
      const resetEvents =
        offset > 0 && enrollment?.id != null
          ? parseCreditResetEventsFromAuditLogs(
              await prisma.auditLog.findMany({
                where: {
                  entityType: "ENROLLMENT",
                  action: "REINSTATE_ENROLLMENT",
                  entityId: String(enrollment.id),
                },
                select: { id: true, action: true, oldValue: true, newValue: true, timestamp: true },
                orderBy: [{ timestamp: "asc" }, { id: "asc" }],
              })
            )
          : null;
      const transferInStart = resolveCurrentTransferInStartMs(
        enrollment?.transfersTo,
        enrollment?.transfersFrom
      );

      const classifiedHistory = classifyStudentAttendanceHistory({
        lessons: classLessons,
        attendances: studentAttendances,
        catchUps: studentCatchUps,
        referenceDate: new Date(),
        creditResetOffset: offset,
        creditResetEvents: resetEvents,
        postTransferStartAfter: transferInStart ? new Date(transferInStart) : null,
        payerHistory: (enrollment as any)?.payerHistory,
        enrolledAt: enrollment?.enrolledAt,
      });

      trailingHeldLessonIds = classifiedHistory.filter((h) => h.isHeld).map((h) => h.lessonId);

      const refundTeacherOverride = (voucher.class?.teacherClassRates as any[])?.find(
        (tcr: any) => tcr.teacherId === voucher.class?.teacherId
      )?.percentage;
      const refundTeacherPct =
        refundTeacherOverride != null
          ? Number(refundTeacherOverride)
          : (voucher.class?.teacher as any)?.TeacherPayRate?.[0]?.percentageOfSessionFee != null
          ? Number((voucher.class?.teacher as any).TeacherPayRate[0].percentageOfSessionFee)
          : null;

      const creditMetricsForRefund = computeStudentCreditAndSessions({
        pricePerCycle: Number(voucher.class?.pricePerCycle || 0),
        isFormation: false,
        payerStatus: enrPayerStatus,
        discountType: (enrollment as any)?.discountType,
        discountValue: (enrollment as any)?.discountValue,
        payerHistory: (enrollment as any)?.payerHistory,
        siblingDiscountPercentage: siblingDiscountPct,
        isSiblingWaived: siblingDiscountPct >= 100,
        teacherPercentage: refundTeacherPct,
        tuitionVouchers: studentClassVouchers,
        transfersIn: enrollment?.transfersTo || [],
        transfersOut: enrollment?.transfersFrom || [],
        creditResetOffset: offset,
        creditResetEvents: resetEvents,
        attendances: studentAttendances,
        lessons: classLessons,
        catchUps: studentCatchUps,
        enrolledAt: enrollment?.enrolledAt,
        enrollmentStatus: enrollment?.status,
      });

      const unconsumedInCycle = creditMetricsForRefund.refundableSessions;
      const maxRefundableByConsumption = creditMetricsForRefund.refundableAmount;
      const maxRefundable = Math.min(unrefundedVoucherMoney, maxRefundableByConsumption);

      if (maxRefundable <= 0) {
        return {
          success: false,
          error: true,
          message: "جميع حصص هذه الدورة قد تم استهلاكها بالفعل بالحضور المؤكد. لا يمكن إجراء أي استرداد مالي. / Toutes les séances de ce cycle ont déjà été consommées de manière confirmée. Aucun remboursement n'est possible.",
        };
      }

      if (data.amount > maxRefundable) {
        return {
          success: false,
          error: true,
          message: `مبلغ الاسترداد المطلوب (${data.amount.toLocaleString()} دج) يتجاوز الحد الأقصى المسموح به للحصص المتبقية القابلة للاسترداد (${maxRefundable.toLocaleString()} دج - ${unconsumedInCycle} حصص متبقية). / Le montant demandé (${data.amount.toLocaleString()} DZD) dépasse le plafond autorisé pour les séances restantes remboursables (${maxRefundable.toLocaleString()} DZD - ${unconsumedInCycle} séances restantes).`,
        };
      }
    } else {
      // For non-class vouchers (e.g. workshops), validate against remaining balance only
      if (data.amount > unrefundedVoucherMoney) {
        return {
          success: false,
          error: true,
          message: `مبلغ الاسترداد (${data.amount.toLocaleString()} دج) يتجاوز الرصيد المتبقي المتاح للاسترداد (${unrefundedVoucherMoney.toLocaleString()} دج).`,
        };
      }
    }

    const newRemainingBalance = unrefundedVoucherMoney - data.amount;
    const newOriginalAmount = Math.max(0, voucherAmount - data.amount);
    const isFullRefund = newRemainingBalance <= 0 || newOriginalAmount <= 0;
    const userIdentifier = session.userId || "admin";
    const refundBranchId = await resolveRefundDisbursingBranchId(session, voucher.issuingBranchId);
    let createdRefundVoucherNumber: number | null = null;

    await prisma.$transaction(async (tx) => {
      // 1. Resolve or create dedicated Refund VoucherSeries (§2.3 & refund specification)
      let refundSeries = await tx.voucherSeries.findFirst({
        where: {
          issuingBranchId: refundBranchId,
          scope: "REFUND",
        },
        orderBy: { id: "asc" },
      });

      if (!refundSeries) {
        refundSeries = await tx.voucherSeries.create({
          data: {
            issuingBranchId: refundBranchId,
            scope: "REFUND",
            targetBranchId: null,
            currentNumber: 0,
          },
        });
      }

      const updatedRefundSeries = await tx.voucherSeries.update({
        where: { id: refundSeries.id },
        data: { currentNumber: { increment: 1 } },
      });
      const refundVoucherNumber = updatedRefundSeries.currentNumber;
      createdRefundVoucherNumber = refundVoucherNumber;

      // 2. Create the flagged Refund Voucher (issuingBranchId = cashbox actually paying out the refund)
      await tx.voucher.create({
        data: {
          seriesId: refundSeries.id,
          number: refundVoucherNumber,
          studentId: voucher.studentId,
          classId: voucher.classId,
          workshopId: voucher.workshopId,
          issuingBranchId: refundBranchId,
          targetBranchId: voucher.targetBranchId,
          paymentType: voucher.paymentType,
          amount: new Prisma.Decimal(data.amount),
          isPartial: false,
          isRefund: true,
          refundForVoucherId: voucher.id,
          issuedBy: userIdentifier,
          issuedAt: new Date(),
          isVoided: false,
          status: "REFUND",
          trimesterId: voucher.trimesterId,
        },
      });

      // 3. Create Refund record for backward compatibility & audit trail
      await tx.refund.create({
        data: {
          voucherId: voucher.id,
          amount: new Prisma.Decimal(data.amount),
          reason: data.reason.trim(),
          refundedBy: userIdentifier,
          refundedAt: new Date(),
        },
      });

      // 4. Update Original Voucher: remainingBalance reduced per refund
      await tx.voucher.update({
        where: { id: voucher.id },
        data: {
          remainingBalance: new Prisma.Decimal(Math.max(0, newRemainingBalance)),
          isVoided: isFullRefund ? true : voucher.isVoided,
          status: isFullRefund ? "REFUNDED" : "PARTIALLY_REFUNDED",
          lastEditedAt: new Date(),
          lastEditedBy: userIdentifier,
        },
      });

      // 4b. Update enrollment inscriptionFeeAmount on inscription refund, and if full refund, mark enrollment/participant as REFUNDED when appropriate
      if (voucher.paymentType === "INSCRIPTION" && voucher.classId) {
        await tx.enrollment.updateMany({
          where: {
            studentId: voucher.studentId,
            classId: voucher.classId,
          },
          data: {
            inscriptionFeeAmount: new Prisma.Decimal(Math.max(0, newRemainingBalance)),
          },
        });
      }

      if (isFullRefund) {
        if (voucher.classId) {
          let shouldMarkEnrollmentRefunded = true;
          if (voucher.paymentType === "INSCRIPTION" || voucher.paymentType === "BOOK") {
            const otherActiveVouchers = await tx.voucher.findMany({
              where: {
                studentId: voucher.studentId,
                classId: voucher.classId,
                id: { not: voucher.id },
                isVoided: false,
                isRefund: false,
                paymentType: { in: ["TUITION_4SESSION", "FORMATION"] },
              },
              include: { refunds: true },
            });
            const hasActiveTuition = otherActiveVouchers.some((ov) => {
              const ovRef = ov.refunds.reduce((s, r) => s + Number(r.amount), 0);
              const ovRem = Number(ov.remainingBalance ?? (Number(ov.amount) - ovRef));
              return ovRem > 0;
            });
            if (hasActiveTuition) {
              shouldMarkEnrollmentRefunded = false;
            }
          }

          if (shouldMarkEnrollmentRefunded) {
            await tx.enrollment.updateMany({
              where: {
                studentId: voucher.studentId,
                classId: voucher.classId,
              },
              data: {
                status: "REFUNDED",
              },
            });
          }
        }
      }

      // Always recalculate workshop participant financial totals & status (partial or full refund)
      if (voucher.workshopId) {
        await syncWorkshopParticipantTotals(tx, voucher.workshopId, voucher.studentId);
      }

      // 5. Create VoucherEdit audit log
      await tx.voucherEdit.create({
        data: {
          voucherId: voucher.id,
          editedBy: userIdentifier,
          editedAt: new Date(),
          fieldName: isFullRefund ? "refund_full" : "refund_partial",
          oldValue: `الرصيد المتبقي: ${unrefundedVoucherMoney.toLocaleString()} دج`,
          newValue: `الرصيد المتبقي: ${Math.max(0, newRemainingBalance).toLocaleString()} دج (استرداد ${data.amount.toLocaleString()} دج عبر وصل استرداد #${refundVoucherNumber})`,
          reason: data.reason.trim(),
        },
      });

      // 4. Record refund in DailyLedger (§1.1, Phase 6) under the disbursing branch cashbox
      await upsertDailyLedger(tx, {
        branchId: refundBranchId,
        date: new Date(),
        type: "REFUND",
        amount: data.amount,
      });

      // 5. Create general AuditLog
      await tx.auditLog.create({
        data: {
          entityType: "Voucher",
          entityId: String(voucher.id),
          action: isFullRefund ? "REFUND_FULL" : "REFUND_PARTIAL",
          branchId: refundBranchId,
          userId: userIdentifier,
          userName: userIdentifier,
          oldValue: String(unrefundedVoucherMoney),
          newValue: String(Math.max(0, newRemainingBalance)),
          details: `استرداد ${isFullRefund ? "كامل" : "جزئي"} بمبلغ ${data.amount} دج للوصل #${voucher.number}، وتم إصدار وصل استرداد جديد #${refundVoucherNumber}. السبب: ${data.reason.trim()}`,
          timestamp: new Date(),
        },
      });

      // 6. When refunding a class cycle, resolve any trailing held absences for this student
      // by setting status to NOT_DEFINED so they cannot be charged or paid retroactively.
      if (trailingHeldLessonIds.length > 0) {
        await tx.attendance.updateMany({
          where: {
            studentId: voucher.studentId,
            lessonId: { in: trailingHeldLessonIds },
          },
          data: {
            status: "NOT_DEFINED",
            justification: `Remboursé au parent (${data.reason.trim()}) / مسترجع للولي`,
          },
        });
      }
    });

    try {
      await revalidateFinancialRoutes({
        classId: voucher.classId,
        studentId: voucher.studentId,
        branchId: refundBranchId,
        workshopId: voucher.workshopId,
      });
      safeRevalidatePath(`/list/reports`);
      if (voucher.workshopId) {
        safeRevalidatePath(`/list/attendance/workshop/${voucher.workshopId}`);
        safeRevalidatePath(`/list/attendance`);
      }
      if (voucher.classId && (voucher.class?.isFormation || voucher.paymentType === "FORMATION")) {
        safeRevalidatePath(`/list/formations/${voucher.classId}`);
        safeRevalidatePath(`/list/formations`);
      }
    } catch {
      // Ignore revalidatePath errors in non-HTTP request contexts
    }

    return {
      success: true,
      error: false,
      message: isFullRefund
        ? `تم استرداد كامل قيمة الوصل #${voucher.number} (${data.amount.toLocaleString()} دج) وإصدار وصل استرداد جديد #${createdRefundVoucherNumber}.`
        : `تم استرداد مبلغ جزئي (${data.amount.toLocaleString()} دج) من الوصل #${voucher.number} وإصدار وصل استرداد جديد #${createdRefundVoucherNumber}. الرصيد المتبقي: ${newRemainingBalance.toLocaleString()} دج.`,
    };
  } catch (err: any) {
    console.error("createRefund error:", err);
    return { success: false, error: true, message: err?.message || "فشل في تسجيل عملية الاسترداد." };
  }
};

// =================================================================
// WORKSHOP ACTIONS & HELPERS
// =================================================================

function assertWorkshopPermission(
  session: Awaited<ReturnType<typeof getAuthSession>>,
  action: "create" | "update" | "delete",
  branchId?: number | null
): string | null {
  if (!session.userId) {
    return "Non authentifié / غير مصادق عليه.";
  }
  const hasPerm =
    session.isOwner ||
    session.isOwnerOrAdmin ||
    session.can(action, "workshops");
  if (!hasPerm) {
    return "Action non autorisée / غير مصرح لك بهذا الإجراء.";
  }
  if (
    branchId !== undefined &&
    branchId !== null &&
    !session.isOwner &&
    !canUserAccessBranch(session.rawRole, session.branchIds, branchId)
  ) {
    return "Accès non autorisé pour ce siège / غير مصرح لك بالوصول إلى هذا الفرع.";
  }
  return null;
}

async function resolveWorkshopVoucherSeries(
  tx: Prisma.TransactionClient,
  issuingBranchId: number,
  targetBranchId: number
) {
  const isCrossBranch = issuingBranchId !== targetBranchId;
  const seriesScope = isCrossBranch ? "CROSS_BRANCH" : "LOCAL_LEVEL";

  let series = await tx.voucherSeries.findFirst({
    where: {
      issuingBranchId,
      scope: seriesScope,
      ...(isCrossBranch ? { targetBranchId } : {}),
    },
    orderBy: { id: "asc" },
  });

  if (!series) {
    series = await tx.voucherSeries.create({
      data: {
        issuingBranchId,
        scope: seriesScope,
        targetBranchId: isCrossBranch ? targetBranchId : null,
        currentNumber: isCrossBranch ? 50 : 100,
      },
    });
  }

  return series;
}

async function syncWorkshopParticipantTotals(
  tx: Prisma.TransactionClient,
  workshopId: number,
  studentId: string,
  options?: { reactivateIfSuspended?: boolean }
) {
  const [workshop, participant, vouchers] = await Promise.all([
    tx.workshop.findUnique({
      where: { id: workshopId },
      select: { totalPrice: true },
    }),
    tx.workshopParticipant.findFirst({
      where: { workshopId, studentId },
    }),
    tx.voucher.findMany({
      where: { workshopId, studentId },
    }),
  ]);

  if (!workshop || !participant) return null;

  const workshopPrice = Number(workshop.totalPrice || 0);
  let totalPaid = 0;
  let totalRefunded = 0;

  for (const v of vouchers) {
    if (v.isRefund) {
      if (!v.isVoided) {
        totalRefunded += Number(v.amount);
      }
    } else if (!v.isVoided || v.status === "REFUNDED") {
      totalPaid += Number(v.amount);
    }
  }

  const cashNetPaid = Math.max(0, totalPaid - totalRefunded);
  const ccpPaid = participant.isCcpPaid ? Math.max(0, Number(participant.ccpPaidAmount || 0)) : 0;
  const effectiveNetPaid = cashNetPaid + ccpPaid;
  const preservePaused =
    !options?.reactivateIfSuspended &&
    (participant.status === "SUSPENDED" || participant.status === "INACTIVE");

  let nextStatus = participant.status;
  if (totalRefunded > 0 && effectiveNetPaid <= 0) {
    nextStatus = "REFUNDED";
  } else if (!preservePaused) {
    nextStatus =
      workshopPrice <= 0 || effectiveNetPaid >= workshopPrice - 0.01 ? "PAID_IN_FULL" : "OWED";
  }

  return tx.workshopParticipant.update({
    where: { id: participant.id },
    data: {
      totalPaid: new Prisma.Decimal(totalPaid),
      totalRefunded: new Prisma.Decimal(totalRefunded),
      status: nextStatus,
    },
  });
}

const WORKSHOP_SEARCH_STRIP_REGEX = "[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]";
const WORKSHOP_SEARCH_TRANSLATE_FROM = "أإآٱةىئؤéèêëàâäçïîôöùûü";
const WORKSHOP_SEARCH_TRANSLATE_TO = "ااااهييوeeeeaaaciioouuu";

function normalizeWorkshopSearchText(str: string): string {
  return str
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
    .replace(/\s+/g, " ")
    .trim();
}

function escapeSqlLike(str: string): string {
  return str.replace(/[!%_]/g, "!$&");
}

export const searchStudentsForWorkshopAction = async (query: string, workshopId?: number) => {
  try {
    const session = await getAuthSession();
    if (
      (!session.userId && !session.rawRole) ||
      (!session.isOwner && !session.isOwnerOrAdmin && !session.can("view", "workshops"))
    ) {
      return [];
    }

    const clean = query.trim();
    if (!clean) return [];

    const normFull = normalizeWorkshopSearchText(clean);
    const tokens = normFull.split(" ").filter(Boolean);
    const normCompact = normFull.replace(/\s+/g, "");
    const cleanNumeric = clean.replace(/\D/g, "");
    const phoneTail = cleanNumeric.length >= 9 ? cleanNumeric.slice(-8) : "";

    const normNameSql = Prisma.sql`translate(lower(regexp_replace(s.name, ${WORKSHOP_SEARCH_STRIP_REGEX}, '', 'g')), ${WORKSHOP_SEARCH_TRANSLATE_FROM}, ${WORKSHOP_SEARCH_TRANSLATE_TO})`;

    const orClauses: Prisma.Sql[] = [];

    if (tokens.length > 0) {
      const tokenClauses = tokens.map(
        (tok) => Prisma.sql`${normNameSql} LIKE ${"%" + escapeSqlLike(tok) + "%"} ESCAPE '!'`
      );
      orClauses.push(Prisma.sql`(${Prisma.join(tokenClauses, " AND ")})`);
      if (normCompact.length >= 3) {
        orClauses.push(
          Prisma.sql`replace(${normNameSql}, ' ', '') LIKE ${"%" + escapeSqlLike(normCompact) + "%"} ESCAPE '!'`
        );
      }
    }

    if (cleanNumeric.length > 0) {
      orClauses.push(Prisma.sql`CAST(s."globalNumber" AS TEXT) = ${cleanNumeric}`);
      orClauses.push(
        Prisma.sql`CAST(s."globalNumber" AS TEXT) LIKE ${escapeSqlLike(cleanNumeric) + "%"} ESCAPE '!'`
      );
      if (cleanNumeric.length >= 2) {
        orClauses.push(
          Prisma.sql`regexp_replace(COALESCE(s.phone, ''), '[^0-9]', '', 'g') LIKE ${"%" + escapeSqlLike(cleanNumeric) + "%"} ESCAPE '!'`
        );
        orClauses.push(
          Prisma.sql`EXISTS (SELECT 1 FROM "ParentPhoneNumber" pp WHERE pp."studentId" = s.id AND regexp_replace(pp.phone, '[^0-9]', '', 'g') LIKE ${"%" + escapeSqlLike(cleanNumeric) + "%"} ESCAPE '!')`
        );
      }
      if (phoneTail.length === 8) {
        orClauses.push(
          Prisma.sql`regexp_replace(COALESCE(s.phone, ''), '[^0-9]', '', 'g') LIKE ${"%" + escapeSqlLike(phoneTail) + "%"} ESCAPE '!'`
        );
        orClauses.push(
          Prisma.sql`EXISTS (SELECT 1 FROM "ParentPhoneNumber" pp WHERE pp."studentId" = s.id AND regexp_replace(pp.phone, '[^0-9]', '', 'g') LIKE ${"%" + escapeSqlLike(phoneTail) + "%"} ESCAPE '!')`
        );
      }
    } else if (clean.length >= 2) {
      orClauses.push(
        Prisma.sql`(s.phone IS NOT NULL AND s.phone ILIKE ${"%" + escapeSqlLike(clean) + "%"} ESCAPE '!')`
      );
    }

    if (orClauses.length === 0) return [];

    const validWorkshopId =
      workshopId !== undefined && Number.isFinite(Number(workshopId)) && Number(workshopId) > 0
        ? Number(workshopId)
        : null;

    const rows = await prisma.$queryRaw<
      Array<{
        id: string;
        name: string;
        phone: string | null;
        parentPhone: string | null;
        sex: string | null;
        globalNumber: number;
        branchName: string | null;
        isAlreadyInWorkshop: boolean;
      }>
    >(Prisma.sql`
      SELECT
        s.id,
        s.name,
        s.phone,
        s.sex,
        s."globalNumber",
        b.name AS "branchName",
        (
          SELECT pp.phone
          FROM "ParentPhoneNumber" pp
          WHERE pp."studentId" = s.id
          ORDER BY pp.id ASC
          LIMIT 1
        ) AS "parentPhone",
        ${
          validWorkshopId !== null
            ? Prisma.sql`EXISTS (SELECT 1 FROM "WorkshopParticipant" wp WHERE wp."workshopId" = ${validWorkshopId} AND wp."studentId" = s.id)`
            : Prisma.sql`false`
        } AS "isAlreadyInWorkshop"
      FROM "Student" s
      LEFT JOIN "Branch" b ON b.id = s."registeredBranchId"
      WHERE (${Prisma.join(orClauses, " OR ")})
      ORDER BY
        CASE
          WHEN ${cleanNumeric.length > 0 ? Prisma.sql`CAST(s."globalNumber" AS TEXT) = ${cleanNumeric}` : Prisma.sql`false`} THEN 0
          WHEN ${normFull.length > 0 ? Prisma.sql`${normNameSql} = ${normFull}` : Prisma.sql`false`} THEN 1
          WHEN ${normFull.length > 0 ? Prisma.sql`${normNameSql} LIKE ${escapeSqlLike(normFull) + "%"} ESCAPE '!'` : Prisma.sql`false`} THEN 2
          WHEN ${cleanNumeric.length > 0 ? Prisma.sql`CAST(s."globalNumber" AS TEXT) LIKE ${escapeSqlLike(cleanNumeric) + "%"} ESCAPE '!'` : Prisma.sql`false`} THEN 3
          ELSE 4
        END,
        s.name ASC,
        s."globalNumber" ASC
      LIMIT 30
    `);

    const students = rows.map((r) => ({
      id: r.id,
      name: r.name,
      phone: r.phone,
      parentPhone: r.parentPhone || null,
      sex: r.sex || "MALE",
      globalNumber: Number(r.globalNumber),
      registeredBranch: r.branchName ? { name: r.branchName } : null,
      isAlreadyInWorkshop: Boolean(r.isAlreadyInWorkshop),
    }));

    return serializeForClient(students);
  } catch (err) {
    console.error("searchStudentsForWorkshopAction error:", err);
    return [];
  }
};

export const createWorkshop = async (
  currentState: CurrentState,
  data: WorkshopSchema
) => {
  try {
    const session = await getAuthSession();
    const activeBranchId = await getActiveBranchId();
    const normalizedInput = {
      ...data,
      price:
        data.price !== undefined
          ? data.price
          : (data as any).totalPrice !== undefined
          ? (data as any).totalPrice
          : 0,
      teacherId: data.teacherId || (data as any).supervisorId || "",
    };

    const parsed = workshopSchema.safeParse(normalizedInput);
    if (!parsed.success) {
      return {
        success: false,
        error: true,
        message: parsed.error.issues[0]?.message || "بيانات الدورة غير صالحة / Données de l'atelier invalides.",
      };
    }

    const teacher = await prisma.teacher.findUnique({
      where: { id: parsed.data.teacherId },
      select: { id: true, name: true },
    });
    if (!teacher) {
      return { success: false, error: true, message: "الأستاذ المحدد غير موجود / Enseignant sélectionné introuvable." };
    }

    const requestedBranchId = parsed.data.branchId ? Number(parsed.data.branchId) : null;
    const branchId = session.isOwner
      ? requestedBranchId || activeBranchId || session.branchIds[0] || 1
      : activeBranchId || session.branchIds[0] || 1;

    const authErr = assertWorkshopPermission(session, "create", branchId);
    if (authErr) {
      return { success: false, error: true, message: authErr };
    }

    const parsedSessions = parsed.data.sessions.map((s) => {
      const startsAt = parseToAlgiersDate(s.startTime);
      const endsAt = parseToAlgiersDate(s.endTime);
      if (!startsAt || !endsAt || endsAt <= startsAt) {
        throw new Error("توقيت الحصة غير صالح / Horaire de séance invalide.");
      }
      return { startsAt, endsAt };
    });

    const created = await prisma.$transaction(async (tx) => {
      const newWorkshop = await tx.workshop.create({
        data: {
          title: parsed.data.title.trim(),
          description: null,
          totalPrice: parsed.data.price,
          teacherId: teacher.id,
          guestTeacher: teacher.name,
          branchId,
        },
      });

      if (parsedSessions.length > 0) {
        await tx.workshopSession.createMany({
          data: parsedSessions.map((s) => ({
            workshopId: newWorkshop.id,
            startsAt: s.startsAt,
            endsAt: s.endsAt,
          })),
        });
      }

      return newWorkshop;
    });

    safeRevalidatePath("/list/workshops");
    safeRevalidatePath(`/list/workshops/${created.id}`);
    safeRevalidatePath("/list/attendance");
    safeRevalidatePath(`/list/teachers/${teacher.id}`);
    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/admin");
    return { success: true, error: false, message: "Atelier créé avec succès / تم انشاء الدورة بنجاح." };
  } catch (err: any) {
    console.log(err);
    return {
      success: false,
      error: true,
      message: err?.message || "Échec de la création de l'atelier / فشل في انشاء الدورة.",
    };
  }
};

export const updateWorkshop = async (
  currentState: CurrentState,
  data: WorkshopSchema
) => {
  if (!data.id) {
    return { success: false, error: true, message: "Identifiant d'atelier manquant / لا يوجد معرف الدورة." };
  }
  try {
    const session = await getAuthSession();
    const existingWorkshop = await prisma.workshop.findUnique({
      where: { id: Number(data.id) },
      select: { id: true, branchId: true, totalPrice: true, teacherId: true },
    });
    if (!existingWorkshop) {
      return { success: false, error: true, message: "Atelier introuvable / الدورة غير موجودة." };
    }

    const authErr = assertWorkshopPermission(session, "update", existingWorkshop.branchId);
    if (authErr) {
      return { success: false, error: true, message: authErr };
    }

    const normalizedInput = {
      ...data,
      price:
        data.price !== undefined
          ? data.price
          : (data as any).totalPrice !== undefined
          ? (data as any).totalPrice
          : 0,
      teacherId: data.teacherId || (data as any).supervisorId || "",
    };

    const parsed = workshopSchema.safeParse(normalizedInput);
    if (!parsed.success) {
      return {
        success: false,
        error: true,
        message: parsed.error.issues[0]?.message || "بيانات الدورة غير صالحة / Données de l'atelier invalides.",
      };
    }

    const teacher = await prisma.teacher.findUnique({
      where: { id: parsed.data.teacherId },
      select: { id: true, name: true },
    });
    if (!teacher) {
      return { success: false, error: true, message: "الأستاذ المحدد غير موجود / Enseignant sélectionné introuvable." };
    }

    const parsedSessions = parsed.data.sessions.map((s) => {
      const startsAt = parseToAlgiersDate(s.startTime);
      const endsAt = parseToAlgiersDate(s.endTime);
      if (!startsAt || !endsAt || endsAt <= startsAt) {
        throw new Error("توقيت الحصة غير صالح / Horaire de séance invalide.");
      }
      return { id: s.id, startsAt, endsAt };
    });

    const nextBranchId =
      session.isOwner && parsed.data.branchId
        ? Number(parsed.data.branchId)
        : existingWorkshop.branchId;
    const nextPrice = Number(parsed.data.price);
    const priceChanged = Number(existingWorkshop.totalPrice) !== nextPrice;

    await prisma.$transaction(async (tx) => {
      await tx.workshop.update({
        where: { id: existingWorkshop.id },
        data: {
          title: parsed.data.title.trim(),
          totalPrice: nextPrice,
          teacherId: teacher.id,
          guestTeacher: teacher.name,
          ...(session.isOwner && parsed.data.branchId ? { branchId: nextBranchId } : {}),
        },
      });

      // Preserve existing WorkshopSession IDs & WorkshopAttendance rows on update
      const existingSessions = await tx.workshopSession.findMany({
        where: { workshopId: existingWorkshop.id },
        select: { id: true },
      });
      const existingIds = new Set(existingSessions.map((s) => s.id));
      const keptIds = new Set<number>();

      for (const sess of parsedSessions) {
        if (sess.id && existingIds.has(sess.id)) {
          keptIds.add(sess.id);
          await tx.workshopSession.update({
            where: { id: sess.id },
            data: { startsAt: sess.startsAt, endsAt: sess.endsAt },
          });
        } else {
          await tx.workshopSession.create({
            data: {
              workshopId: existingWorkshop.id,
              startsAt: sess.startsAt,
              endsAt: sess.endsAt,
            },
          });
        }
      }

      const removedIds = existingSessions
        .filter((s) => !keptIds.has(s.id))
        .map((s) => s.id);
      if (removedIds.length > 0) {
        await tx.workshopAttendance.deleteMany({
          where: { sessionId: { in: removedIds } },
        });
        await tx.workshopSession.deleteMany({
          where: { id: { in: removedIds } },
        });
      }

      if (priceChanged) {
        const participants = await tx.workshopParticipant.findMany({
          where: { workshopId: existingWorkshop.id },
          select: { studentId: true },
        });
        for (const p of participants) {
          await syncWorkshopParticipantTotals(tx, existingWorkshop.id, p.studentId);
        }
      }
    });

    safeRevalidatePath("/list/workshops");
    safeRevalidatePath(`/list/workshops/${existingWorkshop.id}`);
    safeRevalidatePath("/list/attendance");
    safeRevalidatePath(`/list/attendance/workshop/${existingWorkshop.id}`);
    safeRevalidatePath(`/list/teachers/${teacher.id}`);
    if (existingWorkshop.teacherId && existingWorkshop.teacherId !== teacher.id) {
      safeRevalidatePath(`/list/teachers/${existingWorkshop.teacherId}`);
    }
    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");
    safeRevalidatePath("/admin");
    return { success: true, error: false, message: "Atelier mis à jour avec succès / تم تحديث الدورة بنجاح." };
  } catch (err: any) {
    console.log(err);
    return {
      success: false,
      error: true,
      message: err?.message || "Échec de la mise à jour de l'atelier / فشل في تحديث الدورة.",
    };
  }
};


export const deleteWorkshop = async (
  currentState: CurrentState,
  data: FormData
) => {
  const idStr = data.get("id") as string;
  const workshopId = parseInt(idStr, 10);
  if (isNaN(workshopId)) {
    return { success: false, error: true, message: "Identifiant d'atelier invalide / معرف الدورة غير صالح." };
  }
  try {
    const session = await getAuthSession();
    const workshop = await prisma.workshop.findUnique({
      where: { id: workshopId },
      select: { id: true, branchId: true },
    });
    if (!workshop) {
      return { success: false, error: true, message: "Atelier introuvable / الدورة غير موجودة." };
    }

    const authErr = assertWorkshopPermission(session, "delete", workshop.branchId);
    if (authErr) {
      return { success: false, error: true, message: authErr };
    }

    const activeVouchersCount = await prisma.voucher.count({
      where: {
        workshopId,
        isVoided: false,
        isRefund: false,
      },
    });
    if (activeVouchersCount > 0) {
      return {
        success: false,
        error: true,
        message:
          "Impossible de supprimer un atelier ayant des reçus de paiement actifs. Remboursez ou annulez les reçus d'abord. / لا يمكن حذف دورة تحتوي على وصولات دفع نشطة. يرجى استرداد أو إلغاء الوصولات أولاً.",
      };
    }

    await prisma.$transaction(async (tx) => {
      const sessRows = await tx.workshopSession.findMany({
        where: { workshopId },
        select: { id: true },
      });
      const sessionIds = sessRows.map((s) => s.id);
      if (sessionIds.length > 0) {
        await tx.workshopAttendance.deleteMany({
          where: { sessionId: { in: sessionIds } },
        });
      }
      await tx.workshopSession.deleteMany({
        where: { workshopId },
      });
      await tx.workshopParticipant.deleteMany({
        where: { workshopId },
      });
      await tx.workshop.delete({
        where: { id: workshopId },
      });
    });

    safeRevalidatePath("/list/workshops");
    safeRevalidatePath(`/list/workshops/${workshopId}`);
    safeRevalidatePath("/list/attendance");
    safeRevalidatePath(`/list/attendance/workshop/${workshopId}`);
    safeRevalidatePath("/admin");
    return { success: true, error: false, message: "Atelier supprimé avec succès / تم حذف الدورة بنجاح." };
  } catch (err) {
    console.log(err);
    return { success: false, error: true, message: "Échec de la suppression de l'atelier / فشل في حذف الدورة." };
  }
};


// =================================================================
// WORKSHOP MANAGEMENT ACTIONS
// =================================================================

async function registerWorkshopParticipantTx(
  tx: Prisma.TransactionClient,
  params: {
    workshop: { id: number; branchId: number; totalPrice: any };
    branchId: number;
    studentId?: string;
    cleanName: string;
    cleanPhone: string | null;
    participantGender: "MALE" | "FEMALE";
    initialAmount: number;
    isCcpPaid: boolean;
    ccpPaidAmount: number;
    issuedBy: string;
  }
) {
  const {
    workshop,
    branchId,
    cleanName,
    cleanPhone,
    participantGender,
    initialAmount,
    isCcpPaid,
    ccpPaidAmount,
    issuedBy,
  } = params;
  const workshopPrice = Number(workshop.totalPrice);
  const effectiveCcpAmount = isCcpPaid ? Math.max(0, ccpPaidAmount) : 0;

  let student = params.studentId
    ? await tx.student.findUnique({ where: { id: params.studentId } })
    : null;

  if (params.studentId && !student) {
    throw new Error("التلميذ المحدد غير موجود / Élève sélectionné introuvable.");
  }

  if (!student) {
    student = cleanPhone
      ? await tx.student.findFirst({
          where: { name: { equals: cleanName, mode: "insensitive" }, phone: cleanPhone },
        })
      : await tx.student.findFirst({
          where: {
            name: { equals: cleanName, mode: "insensitive" },
            phone: null,
            registeredBranchId: branchId,
          },
        });
  }

  if (!student) {
    const globalNumber = await getNextGlobalStudentNumber(tx);
    student = await tx.student.create({
      data: {
        id: `student_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
        globalNumber,
        name: cleanName,
        phone: cleanPhone,
        sex: participantGender,
        registeredBranchId: branchId,
      },
    });
  }

  const duplicate = await tx.workshopParticipant.findFirst({
    where: { workshopId: workshop.id, studentId: student.id },
  });
  if (duplicate) {
    throw new Error("هذا التلميذ مسجل بالفعل في هذه الدورة. / Ce participant est déjà inscrit à cet atelier.");
  }

  // Only cash initialAmount (if provided) creates a voucher and enters DailyLedger.
  // CCP payments (effectiveCcpAmount) are NEVER added to Voucher or DailyLedger.
  let createdVoucherNumber: number | null = null;
  if (initialAmount > 0) {
    const series = await resolveWorkshopVoucherSeries(tx, branchId, workshop.branchId);
    const updatedSeries = await tx.voucherSeries.update({
      where: { id: series.id },
      data: { currentNumber: { increment: 1 } },
    });
    createdVoucherNumber = updatedSeries.currentNumber;

    const totalPaidAfterInitial = initialAmount + effectiveCcpAmount;
    await tx.voucher.create({
      data: {
        seriesId: series.id,
        number: updatedSeries.currentNumber,
        studentId: student.id,
        workshopId: workshop.id,
        classId: null,
        issuingBranchId: branchId,
        targetBranchId: workshop.branchId,
        paymentType: "WORKSHOP",
        amount: new Prisma.Decimal(initialAmount),
        isPartial: totalPaidAfterInitial < workshopPrice - 0.01,
        remainingBalance:
          totalPaidAfterInitial < workshopPrice - 0.01
            ? new Prisma.Decimal(Math.max(0, workshopPrice - totalPaidAfterInitial))
            : null,
        issuedBy,
        isVoided: false,
        status: "ACTIVE",
      },
    });

    await upsertDailyLedger(tx, {
      branchId,
      date: new Date(),
      type: "ATELIER_FORMATION",
      amount: initialAmount,
    });
  }

  // Auto-assign chair number for this gender in this workshop (§7.14)
  const maxChair = await tx.workshopParticipant.aggregate({
    where: { workshopId: workshop.id, gender: participantGender },
    _max: { chairNumber: true },
  });
  const nextChairNumber = (maxChair._max.chairNumber || 0) + 1;

  const effectiveTotalPaid = initialAmount + effectiveCcpAmount;
  const computedStatus =
    workshopPrice <= 0 || effectiveTotalPaid >= workshopPrice - 0.01 ? "PAID_IN_FULL" : "OWED";

  const createdParticipant = await tx.workshopParticipant.create({
    data: {
      workshopId: workshop.id,
      studentId: student.id,
      gender: participantGender,
      chairNumber: nextChairNumber,
      status: computedStatus,
      totalPaid: new Prisma.Decimal(initialAmount),
      totalRefunded: new Prisma.Decimal(0),
      isCcpPaid,
      ccpPaidAmount: new Prisma.Decimal(effectiveCcpAmount),
      ccpPaidAt: isCcpPaid && effectiveCcpAmount > 0 ? new Date() : null,
    },
    include: {
      Student: { select: { id: true, name: true, phone: true } },
    },
  });

  return { studentId: student.id, createdVoucherNumber, participant: createdParticipant };
}

// Action to register a new participant (with optional CCP payment, excluded from DailyLedger)
export const registerParticipant = async (
  currentState: CurrentState,
  data: RegisterParticipantSchema
) => {
  // Triggers financial cache revalidation via revalidateFinancialRoutes (/list/daily-ledger, /list/revenue)
  try {
    const parsed = registerParticipantSchema.safeParse(data);
    if (!parsed.success) {
      return {
        success: false,
        error: true,
        message: parsed.error.issues[0]?.message || "بيانات التسجيل غير صالحة / Données d'inscription invalides.",
      };
    }

    const session = await getAuthSession();
    const activeBranchId = await getActiveBranchId();

    const workshop = await prisma.workshop.findUnique({
      where: { id: data.workshopId },
    });
    if (!workshop) {
      return { success: false, error: true, message: "Atelier introuvable / الورشة المحددة غير موجودة." };
    }

    const branchId = session.isOwner
      ? activeBranchId || workshop.branchId
      : activeBranchId || session.branchIds[0] || workshop.branchId;

    const authErr = assertWorkshopPermission(session, "create", branchId);
    if (authErr) {
      return { success: false, error: true, message: authErr };
    }

    const initialAmount = parsed.data.amount && parsed.data.amount > 0 ? Number(parsed.data.amount) : 0;
    const isCcpPaid = Boolean(parsed.data.isCcpPaid);
    const ccpPaidAmount =
      isCcpPaid && parsed.data.ccpPaidAmount !== null && parsed.data.ccpPaidAmount !== undefined
        ? Number(parsed.data.ccpPaidAmount)
        : 0;

    if (!Number.isFinite(ccpPaidAmount) || ccpPaidAmount < 0) {
      return {
        success: false,
        error: true,
        message: "مبلغ CCP غير صالح. / Montant CCP invalide.",
      };
    }

    const workshopPrice = Number(workshop.totalPrice);
    if (initialAmount + ccpPaidAmount > workshopPrice + 0.01) {
      return {
        success: false,
        error: true,
        message: `المبلغ المدفوع (${initialAmount + ccpPaidAmount} دج) يتجاوز سعر الدورة (${workshopPrice} دج). / Le montant payé (${initialAmount + ccpPaidAmount} DZD) dépasse le tarif de l'atelier (${workshopPrice} DZD).`,
      };
    }

    const result = await prisma.$transaction((tx) =>
      registerWorkshopParticipantTx(tx, {
        workshop,
        branchId,
        studentId: parsed.data.studentId,
        cleanName: parsed.data.name.trim(),
        cleanPhone: parsed.data.phone?.trim() || null,
        participantGender: parsed.data.gender || "MALE",
        initialAmount,
        isCcpPaid,
        ccpPaidAmount,
        issuedBy: session.userId || "admin",
      })
    );

    try {
      invalidateTodayAttendanceSummaryCache(workshop.branchId);
      await revalidateFinancialRoutes({
        workshopId: data.workshopId,
        studentId: result.studentId,
        branchId,
      });
      safeRevalidatePath(`/list/workshops/${workshop.id}`);
      safeRevalidatePath(`/list/attendance`);
      safeRevalidatePath(`/list/attendance/workshop/${workshop.id}`);
    } catch (_) {}

    const serializedParticipant = serializeForClient({
      id: result.participant.id,
      workshopId: result.participant.workshopId,
      studentId: result.participant.studentId,
      name: result.participant.Student?.name || parsed.data.name.trim(),
      phone: result.participant.Student?.phone || parsed.data.phone?.trim() || null,
      gender: result.participant.gender,
      chairNumber: result.participant.chairNumber,
      status: result.participant.status,
      totalPaid: Number(result.participant.totalPaid || 0),
      totalRefunded: Number(result.participant.totalRefunded || 0),
      isCcpPaid: result.participant.isCcpPaid,
      ccpPaidAmount: Number(result.participant.ccpPaidAmount || 0),
      ccpPaidAt: result.participant.ccpPaidAt,
      Student: result.participant.Student,
      payments: [],
    });

    return {
      success: true,
      error: false,
      message: result.createdVoucherNumber
        ? `Participant inscrit avec succès (Reçu #${result.createdVoucherNumber}) / تم تسجيل التلميذ بنجاح وإصدار وصل رقم #${result.createdVoucherNumber}.`
        : isCcpPaid && ccpPaidAmount > 0
        ? `Participant inscrit avec paiement CCP (${ccpPaidAmount} DZD) / تم تسجيل التلميذ بنجاح (دفع CCP: ${ccpPaidAmount} دج).`
        : "Participant inscrit avec succès / تم تسجيل التلميذ بنجاح.",
      participant: serializedParticipant,
    };
  } catch (err: any) {
    console.error("registerParticipant error:", err);
    return {
      success: false,
      error: true,
      message: err?.message || "Échec de l'inscription du participant / فشل في تسجيل التلميذ.",
    };
  }
};

// Action to update an existing participant's details (including CCP payment fields)
export const updateWorkshopParticipant = async (
  currentState: CurrentState,
  data: RegisterParticipantSchema & { id: number } // Reuse schema, but ensure ID is present
) => {
  if (!data.id) {
    return { success: false, error: true, message: "لا يوجد معرف للتلميذ / Identifiant participant manquant." };
  }
  try {
    const session = await getAuthSession();
    const participant = await prisma.workshopParticipant.findUnique({
      where: { id: Number(data.id) },
      include: { workshop: { select: { id: true, branchId: true, totalPrice: true } } },
    });
    if (!participant) {
      return { success: false, error: true, message: "المشارك غير موجود / Participant introuvable." };
    }

    const authErr = assertWorkshopPermission(session, "update", participant.workshop.branchId);
    if (authErr) {
      return { success: false, error: true, message: authErr };
    }

    const cleanName = data.name.trim();
    const cleanPhone = data.phone?.trim() || null;
    if (!cleanName) {
      return { success: false, error: true, message: "اسم التلميذ مطلوب / Le nom est requis." };
    }

    const participantGender = data.gender || participant.gender;
    const nextIsCcpPaid =
      data.isCcpPaid !== undefined ? Boolean(data.isCcpPaid) : Boolean(participant.isCcpPaid);
    const nextCcpAmount = nextIsCcpPaid
      ? Number(data.ccpPaidAmount ?? participant.ccpPaidAmount ?? 0)
      : 0;

    if (!Number.isFinite(nextCcpAmount) || nextCcpAmount < 0) {
      return {
        success: false,
        error: true,
        message: "مبلغ CCP غير صالح. / Montant CCP invalide.",
      };
    }

    const workshopPrice = Number(participant.workshop.totalPrice || 0);

    await prisma.$transaction(async (tx) => {
      // Derive authoritative cash net paid from vouchers to enforce workshopPrice cap
      const studentVouchers = await tx.voucher.findMany({
        where: { workshopId: participant.workshopId, studentId: participant.studentId },
      });
      let vPaid = 0;
      let vRefunded = 0;
      for (const v of studentVouchers) {
        if (v.isRefund) {
          if (!v.isVoided) vRefunded += Number(v.amount);
        } else if (!v.isVoided || v.status === "REFUNDED") {
          vPaid += Number(v.amount);
        }
      }
      const cashNetPaid =
        studentVouchers.length > 0
          ? Math.max(0, vPaid - vRefunded)
          : Math.max(0, Number(participant.totalPaid || 0) - Number(participant.totalRefunded || 0));

      const maxAllowedCcp = Math.max(0, Math.round((workshopPrice - cashNetPaid) * 100) / 100);
      if (nextCcpAmount > maxAllowedCcp + 0.01) {
        throw new Error(
          `مبلغ CCP (${nextCcpAmount} دج) مع المدفوع نقداً (${cashNetPaid} دج) يتجاوز سعر الدورة (${workshopPrice} دج). / Le montant CCP (${nextCcpAmount} DZD) ajouté aux espèces (${cashNetPaid} DZD) dépasse le tarif de l'atelier (${workshopPrice} DZD).`
        );
      }

      await tx.student.update({
        where: { id: participant.studentId },
        data: {
          name: cleanName,
          phone: cleanPhone,
          sex: participantGender,
        },
      });

      let chairNumber = participant.chairNumber;

      // If gender was changed or chairNumber was missing, recalculate next chair number for the new gender
      if (data.gender && data.gender !== participant.gender) {
        const maxChair = await tx.workshopParticipant.aggregate({
          where: {
            workshopId: participant.workshopId,
            gender: participantGender,
          },
          _max: { chairNumber: true },
        });
        chairNumber = (maxChair._max.chairNumber || 0) + 1;
      } else if (!chairNumber) {
        const maxChair = await tx.workshopParticipant.aggregate({
          where: {
            workshopId: participant.workshopId,
            gender: participantGender,
          },
          _max: { chairNumber: true },
        });
        chairNumber = (maxChair._max.chairNumber || 0) + 1;
      }

      const nextCcpPaidAt =
        !nextIsCcpPaid || nextCcpAmount <= 0
          ? null
          : participant.ccpPaidAt || new Date();

      await tx.workshopParticipant.update({
        where: { id: participant.id },
        data: {
          gender: participantGender,
          chairNumber: chairNumber,
          isCcpPaid: nextIsCcpPaid,
          ccpPaidAmount: new Prisma.Decimal(nextCcpAmount),
          ccpPaidAt: nextCcpPaidAt,
        },
      });

      await syncWorkshopParticipantTotals(tx, participant.workshopId, participant.studentId);
    });

    try {
      invalidateTodayAttendanceSummaryCache(participant.workshop.branchId);
      await revalidateFinancialRoutes({
        workshopId: participant.workshopId,
        studentId: participant.studentId,
        branchId: participant.workshop.branchId,
      });
      safeRevalidatePath(`/list/workshops/${participant.workshopId}`);
      safeRevalidatePath(`/list/attendance/workshop/${participant.workshopId}`);
      safeRevalidatePath(`/list/students/${participant.studentId}`);
    } catch (_) {}
    return { success: true, error: false, message: "Participant mis à jour avec succès / تم تحديث معلومات التلميذ بنجاح." };
  } catch (err: any) {
    console.log(err);
    return {
      success: false,
      error: true,
      message: err?.message || "Échec de la mise à jour / فشل في تحديث معلومات التلميذ.",
    };
  }
};

export const deleteWorkshopParticipant = async (
  currentState: CurrentState,
  data: FormData
) => {
  const id = data.get("id") as string;
  const participantId = parseInt(id, 10);
  if (isNaN(participantId)) {
    return { success: false, error: true, message: "معرف المشارك غير صالح / Identifiant invalide." };
  }
  try {
    const session = await getAuthSession();
    const participant = await prisma.workshopParticipant.findUnique({
      where: { id: participantId },
      include: { workshop: { select: { branchId: true } } },
    });
    if (!participant) {
      return { success: false, error: true, message: "المشارك غير موجود / Participant introuvable." };
    }

    const authErr = assertWorkshopPermission(session, "delete", participant.workshop.branchId);
    if (authErr) {
      return { success: false, error: true, message: authErr };
    }

    const activeVouchersCount = await prisma.voucher.count({
      where: {
        workshopId: participant.workshopId,
        studentId: participant.studentId,
        isVoided: false,
        isRefund: false,
      },
    });
    if (activeVouchersCount > 0) {
      return {
        success: false,
        error: true,
        message:
          "Impossible de supprimer un participant ayant des paiements actifs. Remboursez ou annulez les reçus d'abord. / لا يمكن حذف مشارك لديه وصولات دفع نشطة. يرجى استرداد أو إلغاء الوصولات أولاً.",
      };
    }

    await prisma.$transaction(async (tx) => {
      const sessRows = await tx.workshopSession.findMany({
        where: { workshopId: participant.workshopId },
        select: { id: true },
      });
      const sessionIds = sessRows.map((s) => s.id);
      if (sessionIds.length > 0) {
        await tx.workshopAttendance.deleteMany({
          where: {
            studentId: participant.studentId,
            sessionId: { in: sessionIds },
          },
        });
      }
      await tx.workshopParticipant.delete({
        where: { id: participant.id },
      });
    });

    invalidateTodayAttendanceSummaryCache(participant.workshop.branchId);
    safeRevalidatePath("/list/workshops");
    safeRevalidatePath(`/list/workshops/${participant.workshopId}`);
    safeRevalidatePath("/list/attendance");
    safeRevalidatePath(`/list/attendance/workshop/${participant.workshopId}`);
    try {
      revalidatePath(
        "/[locale]/(dashboard)/list/attendance/workshop/[id]/take/[sessionId]",
        "page"
      );
    } catch {}
    safeRevalidatePath("/admin");
    return { success: true, error: false, message: "Participant supprimé avec succès / تم حذف التلميذ بنجاح." };
  } catch (err) {
    console.log(err);
    return { success: false, error: true, message: "Échec de la suppression / فشل في حذف التلميذ." };
  }
};

async function executeWorkshopPaymentTx(
  tx: Prisma.TransactionClient,
  params: {
    participantId: number;
    paymentAmount: number;
    issuingBranchId: number;
    issuedBy: string;
  }
) {
  const { participantId, paymentAmount, issuingBranchId, issuedBy } = params;
  const participant = await tx.workshopParticipant.findUnique({
    where: { id: participantId },
    include: { workshop: true, Student: true },
  });
  if (!participant) {
    throw new Error("المشارك غير موجود / Participant introuvable.");
  }

  const workshop = participant.workshop;
  const targetBranchId = workshop.branchId;
  const workshopPrice = Number(workshop.totalPrice);
  const existingCashNetPaid = Math.max(0, Number(participant.totalPaid) - Number(participant.totalRefunded || 0));
  const existingCcpPaid = participant.isCcpPaid ? Math.max(0, Number(participant.ccpPaidAmount || 0)) : 0;
  const existingNetPaid = existingCashNetPaid + existingCcpPaid;
  const remainingOwed = Math.max(0, Math.round((workshopPrice - existingNetPaid) * 100) / 100);

  if (remainingOwed <= 0) {
    throw new Error(
      "المشارك مسدد بالكامل بالفعل ولا توجد مستحقات متبقية. / Le participant a déjà réglé l'intégralité des frais."
    );
  }
  if (paymentAmount > remainingOwed) {
    throw new Error(
      `المبلغ المطلوب (${paymentAmount.toLocaleString()} دج) يتجاوز المبلغ المتبقي (${remainingOwed.toLocaleString()} دج). / Le montant (${paymentAmount} DZD) dépasse le reste à payer (${remainingOwed} DZD).`
    );
  }

  const series = await resolveWorkshopVoucherSeries(tx, issuingBranchId, targetBranchId);
  const updatedSeries = await tx.voucherSeries.update({
    where: { id: series.id },
    data: { currentNumber: { increment: 1 } },
  });
  const voucherNumber = updatedSeries.currentNumber;

  const newRemainingAfterPayment = Math.max(0, remainingOwed - paymentAmount);
  const isPaidInFull = newRemainingAfterPayment <= 0;

  const priorPartialVouchers = await tx.voucher.findMany({
    where: {
      workshopId: workshop.id,
      studentId: participant.studentId,
      isPartial: true,
      isVoided: false,
      isRefund: false,
    },
    orderBy: { issuedAt: "desc" },
    select: { id: true },
  });

  const createdVoucher = await tx.voucher.create({
    data: {
      seriesId: series.id,
      number: voucherNumber,
      studentId: participant.studentId,
      workshopId: workshop.id,
      classId: null,
      issuingBranchId,
      targetBranchId,
      paymentType: "WORKSHOP",
      amount: new Prisma.Decimal(paymentAmount),
      isPartial: !isPaidInFull,
      remainingBalance: !isPaidInFull ? new Prisma.Decimal(newRemainingAfterPayment) : null,
      completesVoucherId: isPaidInFull && priorPartialVouchers.length > 0 ? priorPartialVouchers[0].id : null,
      issuedBy,
      isVoided: false,
      status: "ACTIVE",
    },
    include: {
      series: {
        include: {
          issuingBranch: { select: { id: true, name: true } },
          targetBranch: { select: { id: true, name: true } },
        },
      },
    },
  });

  if (isPaidInFull && priorPartialVouchers.length > 0) {
    await tx.voucher.updateMany({
      where: {
        id: { in: priorPartialVouchers.map((v) => v.id) },
        status: { not: "PARTIALLY_REFUNDED" },
      },
      data: { isPartial: false, remainingBalance: null },
    });
  }

  await upsertDailyLedger(tx, {
    branchId: issuingBranchId,
    date: new Date(),
    type: "ATELIER_FORMATION",
    amount: paymentAmount,
  });

  await syncWorkshopParticipantTotals(tx, workshop.id, participant.studentId, {
    reactivateIfSuspended: true,
  });

  return createdVoucher;
}

// Action to record a subsequent payment for a workshop participant via digital Voucher (§1.2 & §1.7)
export const addWorkshopPayment = async (
  currentState: CurrentState,
  data: WorkshopPaymentSchema
) => {
  try {
    const parsed = workshopPaymentSchema.safeParse(data);
    if (!parsed.success) {
      return {
        success: false,
        error: true,
        message: parsed.error.issues[0]?.message || "بيانات الدفع غير صالحة / Données de paiement invalides.",
      };
    }

    const paymentAmount = Number(parsed.data.amount);
    if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) {
      return {
        success: false,
        error: true,
        message: "يجب أن يكون مبلغ الدفع أكبر من الصفر. / Le montant doit être supérieur à 0.",
      };
    }

    const session = await getAuthSession();
    const activeBranchId = await getActiveBranchId();

    const participantPreview = await prisma.workshopParticipant.findUnique({
      where: { id: parsed.data.participantId },
      include: { workshop: true },
    });
    if (!participantPreview) {
      return { success: false, error: true, message: "المشارك غير موجود / Participant introuvable." };
    }

    const workshop = participantPreview.workshop;
    const issuingBranchId = session.isOwner
      ? activeBranchId || workshop.branchId
      : activeBranchId || session.branchIds[0] || workshop.branchId;

    const authErr = assertWorkshopPermission(session, "create", issuingBranchId);
    if (authErr) {
      return { success: false, error: true, message: authErr };
    }

    const createdVoucher = await prisma.$transaction((tx) =>
      executeWorkshopPaymentTx(tx, {
        participantId: parsed.data.participantId,
        paymentAmount,
        issuingBranchId,
        issuedBy: session.userId || "admin",
      })
    );

    await revalidateFinancialRoutes({
      workshopId: workshop.id,
      studentId: participantPreview.studentId,
      branchId: issuingBranchId,
    });
    safeRevalidatePath(`/list/workshops/${workshop.id}`);
    safeRevalidatePath(`/list/attendance`);
    safeRevalidatePath(`/list/attendance/workshop/${workshop.id}`);
    return {
      success: true,
      error: false,
      message: `تم إصدار الوصل رقم #${createdVoucher?.number} وتسجيل الدفع بنجاح. / Reçu #${createdVoucher?.number} émis avec succès.`,
      voucher: createdVoucher ? serializeForClient(createdVoucher) : null,
    };
  } catch (err: any) {
    console.error("addWorkshopPayment error:", err);
    return {
      success: false,
      error: true,
      message: err?.message || "فشل في تسجيل الدفع وإصدار الوصل. / Échec de l'enregistrement du paiement.",
    };
  }
};

// Action to update an existing workshop payment voucher (delegates to editVoucher for full audit & ledger sync)
export const updateWorkshopPayment = async (
  currentState: CurrentState,
  data: WorkshopPaymentSchema
) => {
  if (!data.id) {
    return { success: false, error: true, message: "لا يوجد معرف لعملية الدفع / Identifiant de reçu manquant." };
  }
  try {
    const voucher = await prisma.voucher.findUnique({
      where: { id: Number(data.id) },
      select: { id: true, workshopId: true },
    });
    if (!voucher || !voucher.workshopId) {
      return { success: false, error: true, message: "الوصل غير موجود / Reçu introuvable." };
    }
    const res = await editVoucher(currentState, {
      voucherId: voucher.id,
      fieldName: "amount",
      newValue: String(data.amount),
      amount: Number(data.amount),
      reason: data.notes?.trim() || "تعديل مبلغ وصل الورشة / Modification du montant de l'atelier",
    });
    if (res.success) {
      await revalidateFinancialRoutes({
        workshopId: data.workshopId,
      });
    }
    return res;
  } catch (err: any) {
    console.log(err);
    return {
      success: false,
      error: true,
      message: err?.message || "فشل في تحديث عملية الدفع. / Échec de la mise à jour.",
    };
  }
};



// Action to save attendance for a specific workshop session
export const saveWorkshopAttendance = async (
  sessionId: number,
  currentState: CurrentState,
  data: FormData
) => {
  const attendanceEntries = Array.from(data.entries()).filter(([key]) =>
    key.startsWith("attendance[")
  );

  if (attendanceEntries.length === 0) {
    return { success: false, error: true, message: "لم يتم إرسال بيانات الحضور. / Aucune donnée de présence soumise." };
  }

  const workshopSession = await prisma.workshopSession.findUnique({
    where: { id: sessionId },
    include: { workshop: { select: { branchId: true, teacherId: true } } },
  });
  if (!workshopSession) {
    return { success: false, error: true, message: "لم يتم العثور على حصص الدورة. / Séance introuvable." };
  }

  const session = await getAuthSession();
  const authErr = assertWorkshopPermission(session, "update", workshopSession.workshop.branchId);
  if (authErr) {
    return {
      success: false,
      error: true,
      message: "Accès non autorisé pour ce siège / غير مصرح لك بتسجيل الحضور لهذه الورشة.",
    };
  }

  try {
    await prisma.$transaction(async (tx) => {
      for (const [key, value] of attendanceEntries) {
        const participantId = parseInt(key.substring(key.indexOf("[") + 1, key.indexOf("]")), 10);
        if (isNaN(participantId)) continue;

        const participant = await tx.workshopParticipant.findUnique({
          where: { id: participantId },
        });
        if (!participant || participant.workshopId !== workshopSession.workshopId) continue;
        const isRefunded =
          participant.status === "REFUNDED" ||
          (Number(participant.totalRefunded || 0) >= Number(participant.totalPaid || 0) &&
            Number(participant.totalRefunded || 0) > 0);
        if (isRefunded || ["SUSPENDED", "REFUNDED", "INACTIVE"].includes(participant.status)) continue;

        const isPresent = (value as string) === "PRESENT";
        const nextStatus = isPresent ? "PRESENT" : "ABSENT";
        const existingRows = await tx.workshopAttendance.findMany({
          where: { sessionId, studentId: participant.studentId },
          orderBy: { id: "asc" },
        });
        if (existingRows.length > 0) {
          await tx.workshopAttendance.update({
            where: { id: existingRows[0].id },
            data: { status: nextStatus },
          });
          if (existingRows.length > 1) {
            await tx.workshopAttendance.deleteMany({
              where: { id: { in: existingRows.slice(1).map((r) => r.id) } },
            });
          }
        } else {
          await tx.workshopAttendance.create({
            data: {
              sessionId,
              studentId: participant.studentId,
              status: nextStatus,
            },
          });
        }
      }
    });

    invalidateTodayAttendanceSummaryCache(workshopSession.workshop.branchId);
    safeRevalidatePath("/admin");
    safeRevalidatePath("/list/attendance");
    safeRevalidatePath(`/list/attendance/workshop/${workshopSession.workshopId}`);
    safeRevalidatePath(`/list/attendance/workshop/${workshopSession.workshopId}/take/${sessionId}`);
    safeRevalidatePath(`/list/workshops/${workshopSession.workshopId}`);
    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");
    if (workshopSession.workshop.teacherId) {
      safeRevalidatePath(`/list/teachers/${workshopSession.workshop.teacherId}`);
    }
    return { success: true, error: false, message: "تم حفظ الحضور بنجاح. / Présences enregistrées avec succès." };
  } catch (err: any) {
    console.log(err);
    return { success: false, error: true, message: "فشل في حفظ الحضور. / Échec de l'enregistrement des présences." };
  }
};

/**
 * Optimistic single workshop attendance toggling with immediate DB write.
 */
export const markSingleWorkshopAttendanceAction = async (input: {
  sessionId: number;
  participantId: number;
  status: "PRESENT" | "ABSENT";
}) => {
  try {
    if (
      !Number.isInteger(input.sessionId) ||
      input.sessionId <= 0 ||
      !Number.isInteger(input.participantId) ||
      input.participantId <= 0 ||
      (input.status !== "PRESENT" && input.status !== "ABSENT")
    ) {
      return {
        success: false,
        error: true,
        message: "Données invalides / بيانات غير صالحة.",
      };
    }

    const workshopSession = await prisma.workshopSession.findUnique({
      where: { id: input.sessionId },
      include: { workshop: { select: { id: true, branchId: true, teacherId: true } } },
    });

    if (!workshopSession) {
      return {
        success: false,
        error: true,
        message: "لم يتم العثور على حصص الدورة. / Séance introuvable.",
      };
    }

    const session = await getAuthSession();
    const authErr = assertWorkshopPermission(
      session,
      "update",
      workshopSession.workshop.branchId
    );
    if (authErr) {
      return {
        success: false,
        error: true,
        message:
          "Accès non autorisé pour ce siège / غير مصرح لك بتسجيل الحضور لهذه الورشة.",
      };
    }

    const adminId = session.userId || session.rawRole || "admin";

    const studentId = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "WorkshopParticipant" WHERE id = ${input.participantId} FOR UPDATE`;

      const participant = await tx.workshopParticipant.findUnique({
        where: { id: input.participantId },
      });

      if (!participant || participant.workshopId !== workshopSession.workshopId) {
        throw new Error("PARTICIPANT_NOT_FOUND");
      }

      const isRefunded =
        participant.status === "REFUNDED" ||
        (Number(participant.totalRefunded || 0) >= Number(participant.totalPaid || 0) &&
          Number(participant.totalRefunded || 0) > 0);
      if (isRefunded || ["SUSPENDED", "REFUNDED", "INACTIVE"].includes(participant.status)) {
        throw new Error("PARTICIPANT_INACTIVE");
      }

      const existingRows = await tx.workshopAttendance.findMany({
        where: { sessionId: input.sessionId, studentId: participant.studentId },
        orderBy: { id: "asc" },
      });

      if (existingRows.length > 0) {
        await tx.workshopAttendance.update({
          where: { id: existingRows[0].id },
          data: { status: input.status },
        });
        if (existingRows.length > 1) {
          await tx.workshopAttendance.deleteMany({
            where: { id: { in: existingRows.slice(1).map((r) => r.id) } },
          });
        }
      } else {
        await tx.workshopAttendance.create({
          data: {
            sessionId: input.sessionId,
            studentId: participant.studentId,
            status: input.status,
          },
        });
      }

      await tx.auditLog.create({
        data: {
          action: "WORKSHOP_ATTENDANCE_MARKED",
          entityType: "WorkshopAttendance",
          entityId: `${input.sessionId}_${participant.studentId}`,
          branchId: workshopSession.workshop.branchId,
          userId: adminId,
          userName: adminId,
          details: JSON.stringify({
            workshopId: workshopSession.workshopId,
            sessionId: input.sessionId,
            participantId: participant.id,
            studentId: participant.studentId,
            status: input.status,
            adminId,
            timestamp: new Date().toISOString(),
          }),
        },
      });

      return participant.studentId;
    });

    invalidateTodayAttendanceSummaryCache(workshopSession.workshop.branchId);
    safeRevalidatePath("/admin");
    safeRevalidatePath("/list/attendance");
    safeRevalidatePath(`/list/attendance/workshop/${workshopSession.workshopId}`);
    safeRevalidatePath(`/list/attendance/workshop/${workshopSession.workshopId}/take/${input.sessionId}`);
    safeRevalidatePath(`/list/workshops/${workshopSession.workshopId}`);
    safeRevalidatePath(`/list/students/${studentId}`);
    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");
    if (workshopSession.workshop.teacherId) {
      safeRevalidatePath(`/list/teachers/${workshopSession.workshop.teacherId}`);
    }

    return {
      success: true,
      error: false,
      status: input.status,
      studentId,
      message:
        input.status === "PRESENT"
          ? "Présence marquée / تم تسجيل الحضور"
          : "Absence marquée / تم تسجيل الغياب",
    };
  } catch (err: any) {
    if (err?.message === "PARTICIPANT_NOT_FOUND") {
      return {
        success: false,
        error: true,
        message: "Participant introuvable dans cet atelier / المشارك غير موجود في هذه الدورة.",
      };
    }
    if (err?.message === "PARTICIPANT_INACTIVE") {
      return {
        success: false,
        error: true,
        message:
          "Participant inactif, suspendu ou remboursé / المشارك غير نشط أو معلق أو تم استرداد رسومه.",
      };
    }
    console.error("markSingleWorkshopAttendanceAction error:", err);
    return {
      success: false,
      error: true,
      message:
        err?.message || "Échec de l'enregistrement / فشل في حفظ الحضور",
    };
  }
};


// =================================================================
// DAILY LEDGER ACTIONS
// =================================================================

export const generateDailyLedger = async (date: Date) => {
  const startOfDay = new Date(date);
  startOfDay.setHours(0, 0, 0, 0);

  const endOfDay = new Date(date);
  endOfDay.setHours(23, 59, 59, 999);

  try {
    const vouchersToday = await prisma.voucher.findMany({
      where: {
        isVoided: false,
        issuedAt: { gte: startOfDay, lte: endOfDay },
      },
    });

    const activeBranchId = await getActiveBranchId();
    const branchVouchers = vouchersToday.filter(v => v.targetBranchId === activeBranchId);
    const totalToday = branchVouchers.reduce((sum, v) => sum + Number(v.amount), 0);

    if (totalToday > 0) {
      await prisma.dailyLedger.create({
        data: {
          branchId: activeBranchId,
          date: startOfDay,
          type: "SUMMARY",
          amount: new Prisma.Decimal(totalToday),
        },
      });
    }

    // Include refunds as a distinct negative line (§1.1)
    const refundsToday = await prisma.refund.findMany({
      where: {
        refundedAt: { gte: startOfDay, lte: endOfDay },
        voucher: { targetBranchId: activeBranchId },
      },
    });
    const totalRefundsToday = refundsToday.reduce((sum, r) => sum + Number(r.amount), 0);

    if (totalRefundsToday > 0) {
      await prisma.dailyLedger.create({
        data: {
          branchId: activeBranchId,
          date: startOfDay,
          type: "REFUND",
          amount: new Prisma.Decimal(-totalRefundsToday),
        },
      });
    }

    return { success: true, message: "تم تحديث دفتر الحسابات بنجاح." };
  } catch (err) {
    console.error("Failed to generate daily ledger:", err);
    return { success: false, error: true, message: "فشل في إنشاء دفتر الحسابات." };
  }
};

// =================================================================
// EXCEL EXPORT ACTIONS
// =================================================================

export const exportToExcel = async (
    type: string, 
    options?: { 
        classId?: number; 
        workshopId?: number; 
        dateFrom?: string; 
        dateTo?: string; 
        lessonId?: number;
        branchId?: number | "all" | string;
        periodMode?: "daily" | "weekly" | "monthly";
    }
) => {
  try {
    const session = await getAuthSession();
    // Branch admins can ONLY export attendance records. All other exports are owner-only.
    if (!session.isOwner) {
      if (type !== "attendance") {
        return { success: false, error: true, message: "غير مصرح لك بتصدير هذا الملف. هذه الخاصية متاحة للمالك فقط." };
      }
      if (options?.classId) {
        const targetClass = await prisma.class.findUnique({
          where: { id: options.classId },
          select: { branchId: true },
        });
        if (targetClass && !canUserAccessBranch(session.rawRole, session.branchIds, targetClass.branchId)) {
          return { success: false, error: true, message: "لا تملك صلاحية الوصول إلى بيانات هذا الفرع." };
        }
      }
    }

    const ExcelJSModule = await import("exceljs");
    const ExcelJS = (ExcelJSModule as any).default ?? ExcelJSModule;
    const workbook: ExcelJSType.Workbook = new ExcelJS.Workbook();
    let filename = `${type}_export_${new Date().toISOString().split('T')[0]}.xlsx`;

    // Define columns and fetch data based on the export type
    switch (type) {
      case "students":
        const studentsSheet = workbook.addWorksheet("Students");
        const students = await prisma.student.findMany({
          include: {
            registeredBranch: true,
            enrollments: { include: { class: true } },
            family: {
          include: {
            payerStudent: {
              include: {
                enrollments: { select: { classId: true, status: true } },
              },
            },
          },
        },
          },
          orderBy: { name: 'asc' }
        });
        studentsSheet.columns = [
          { header: "N° ID", key: "globalNumber", width: 12 },
          { header: "Nom et Prénom", key: "name", width: 25 },
          { header: "Téléphone", key: "phone", width: 20 },
          { header: "Branche d'inscription", key: "branch", width: 20 },
          { header: "Groupes inscrits", key: "classes", width: 35 },
          { header: "Famille / Rôle", key: "family", width: 25 },
        ];
        const studentsData = students.map(s => {
          const isPayer = s.family?.payerStudentId === s.id;
          const hasFamily = Boolean(s.familyId);
          const familyText = hasFamily ? (isPayer ? "Famille (Payeur désigné)" : "Famille (Élève exempté)") : "Individuel";
          return {
            globalNumber: s.globalNumber,
            name: s.name,
            phone: s.phone || "-",
            branch: s.registeredBranch?.name || "-",
            classes: s.enrollments.map(e => e.class.name).join(", "),
            family: familyText,
          };
        });
        studentsSheet.addRows(studentsData);
        studentsSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
        studentsSheet.getRow(1).fill = { type: 'pattern', pattern:'solid', fgColor:{argb:'FF2F85FC'} };
        break;

      case "payments":
        if (!options?.classId) {
            return { success: false, error: true, message: "مطلوب معرف القسم (Class ID) لتصدير سجلات الدفع." };
        }
        const classTarget = await prisma.class.findUnique({
            where: { id: options.classId },
            include: {
              branch: true,
              teacherClassRates: true,
              teacher: {
                include: {
                  TeacherPayRate: {
                    orderBy: { effectiveFrom: "desc" },
                    take: 1,
                  },
                },
              },
              enrollments: {
                include: {
                  student: {
                    include: {
                      registeredBranch: true,
                      family: {
                        include: {
                          payerStudent: {
                            include: {
                              enrollments: {
                                include: {
                                  class: { select: { id: true, pricePerCycle: true, isFormation: true } },
                                  transfersFrom: true,
                                  transfersTo: true,
                                },
                              },
                              vouchers: {
                                where: { isVoided: false, isRefund: false },
                                include: { refunds: true },
                              },
                              attendances: {
                                where: { lesson: { isFree: false } },
                                include: {
                                  lesson: { select: { id: true, startsAt: true, isFree: true, classId: true, lessonGroups: { select: { classId: true } } } },
                                },
                              },
                              catchUpAttendances: {
                                include: {
                                  missedLesson: {
                                    select: { id: true, startsAt: true, isFree: true, isTeacherAbsent: true, classId: true, lessonGroups: { select: { classId: true } } },
                                  },
                                  catchUpLesson: {
                                    select: { id: true, startsAt: true, isFree: true, isTeacherAbsent: true, classId: true, lessonGroups: { select: { classId: true } } },
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                      enrollments: { include: { class: { include: { branch: true } } } },
                      vouchers: {
                        where: {
                          paymentType: "INSCRIPTION",
                          isVoided: false,
                          isRefund: false,
                        },
                        include: { refunds: true },
                      },
                      catchUpAttendances: {
                        select: { missedLessonId: true },
                      },
                    },
                  },
                  transfersFrom: true,
                  transfersTo: true,
                  payerHistory: { orderBy: { effectiveFrom: "asc" } },
                },
                orderBy: { enrolledAt: 'asc' },
              },
              vouchers: {
                where: { isVoided: false },
                include: { refunds: true },
                orderBy: { issuedAt: 'asc' },
              },
              lessons: {
                where: { isFree: false },
                include: { attendances: true },
                orderBy: { startsAt: 'asc' },
              },
            },
        });

        if (!classTarget) {
            return { success: false, error: true, message: "لم يتم العثور على القسم." };
        }
        
        filename = `${classTarget.name.replace(/ /g, "_")}_grille_paiements_${new Date().toISOString().split('T')[0]}.xlsx`;
        const paymentSheet = workbook.addWorksheet(`${classTarget.name} - Grille`);

        const hasBooks = classTarget.hasBooks;

        paymentSheet.columns = [
            { header: "التلميذ", key: "studentName", width: 25 },
            { header: "رقم الهاتف", key: "phone", width: 16 },
            { header: "الفرع الأصلي", key: "registeredBranch", width: 16 },
            { header: "فروع أخرى مسجل بها", key: "otherBranches", width: 22 },
            { header: "حقوق التسجيل", key: "inscriptionFee", width: 18 },
            ...(hasBooks ? [{ header: "حقوق الكتاب", key: "bookFee", width: 16 }] : []),
            { header: "دورة 1 (حصص 1-4)", key: "cycle1", width: 16 },
            { header: "دورة 2 (حصص 5-8)", key: "cycle2", width: 16 },
            { header: "دورة 3 (حصص 9-12)", key: "cycle3", width: 16 },
            { header: "دورة 4 (حصص 13-16)", key: "cycle4", width: 16 },
            { header: "الحصص المستهلكة", key: "consumedSessions", width: 16 },
            { header: "الرصيد المتبقي", key: "remainingSessions", width: 16 },
            { header: "الحالة", key: "status", width: 18 },
        ];

        const paymentExportData: any[] = [];
        classTarget.enrollments.forEach((enrollment) => {
            const student = enrollment.student;
            const studentVouchers = classTarget.vouchers.filter(v => v.studentId === student.id && !v.isRefund);
            const enrPayerStatus = (enrollment as any).payerStatus || (student as any).payerStatus || "NORMAL";

            const paidInscByClass = new Map<number, number>();
            const allStudentInscVouchers = [
              ...((student as any).vouchers || []),
              ...studentVouchers.filter(v => v.paymentType === "INSCRIPTION"),
            ];
            const seenVoucherIds = new Set<number>();
            for (const v of allStudentInscVouchers) {
              if (v.id && seenVoucherIds.has(v.id)) continue;
              if (v.id) seenVoucherIds.add(v.id);
              if (v.paymentType === "INSCRIPTION" && !v.isVoided && !v.isRefund && v.classId) {
                const refunded = (v.refunds || []).reduce((rSum: number, r: any) => rSum + Number(r.amount || 0), 0);
                const netPaid = Math.max(0, Number(v.amount || 0) - refunded);
                if (netPaid > 0) {
                  paidInscByClass.set(v.classId, (paidInscByClass.get(v.classId) || 0) + netPaid);
                }
              }
            }

            const isTargetFormation = Boolean(classTarget.isFormation);
            const totalPaid = paidInscByClass.get(classTarget.id) || 0;
            const hasPaidThreeInscriptions = isTargetFormation ? false : paidInscByClass.size >= 3;

            // Inscription fee status
            let inscriptionStatus = "غير مدفوع";
            if (totalPaid > 0) {
              inscriptionStatus = `مدفوع (${totalPaid.toFixed()} دج)`;
            } else if (enrollment.feeOverriddenByOwner && !enrollment.inscriptionFeeCharged) {
              inscriptionStatus = "معفى (استثناء مالك)";
            } else if (!isTargetFormation && (!enrollment.inscriptionFeeCharged || hasPaidThreeInscriptions || enrPayerStatus === "NON_PAYER")) {
              inscriptionStatus = "معفى (مسدد في 3 أفواج)";
            }

            // Book fee status
            let bookStatus = "-";
            if (hasBooks) {
              const bookVoucher = studentVouchers.find(v => v.paymentType === "BOOK");
              bookStatus = bookVoucher ? `مدفوع (${Number(bookVoucher.amount).toFixed()} دج)` : "غير مدفوع";
            }

            // Sibling discount waiver & percentage: applies ONLY if designated payer sibling is in THIS class
            const family = student.family;
            const payerId = family?.payerStudentId;
            const isPayerInClass = Boolean(
              payerId &&
              payerId !== student.id &&
              classTarget.enrollments.some(
                (e) => e.studentId === payerId && (e.status === "ACTIVE" || !e.status)
              )
            );
            const isWaivedSibling = isPayerInClass;
            const siblingDiscountPct = isWaivedSibling ? Number(family?.discountPercentage ?? 50) : 0;

            // Tuition vouchers calculation
            const tuitionVouchers = studentVouchers.filter(v => v.paymentType === "TUITION_4SESSION");
            
            const studentAtts: Array<{ lessonId: number; status: string }> = [];
            classTarget.lessons.forEach(l => {
              const att = l.attendances.find(
                (a: any) => a.studentId === student.id && !a.isRevisionVisitor
              );
              const hasExplicitAttendance = att?.status === "PRESENT";
              if (!isLessonApplicableToEnrollment({ ...l, hasExplicitAttendance, status: att?.status } as any, classTarget.id, enrollment as any)) {
                return;
              }
              if (att) {
                studentAtts.push({ lessonId: l.id, status: att.status });
              }
            });

            const isFormation = Boolean((classTarget as any).isFormation || (classTarget as any).FormationLevel || (classTarget as any).formationLevelId);

            const classCatchUps = ((student as any).catchUpAttendances || []).filter(
              (cu: any) => classTarget.lessons.some((l) => l.id === cu.missedLessonId || l.id === cu.catchUpLessonId)
            );

            const isSiblingWaived100 = isWaivedSibling && siblingDiscountPct >= 100;
            const isDiscounted = enrPayerStatus === "DISCOUNTED";

            const payerCredit = isWaivedSibling && family?.payerStudent
              ? resolvePayerCredit({
                  payerStudent: family.payerStudent,
                  classId: classTarget.id,
                  classPricePerCycle: Number(classTarget.pricePerCycle || 0),
                  isFormation,
                })
              : null;
            const isPayerActiveAndPaid = isWaivedSibling
              ? Boolean(payerCredit?.isPayerActiveAndPaid)
              : true;

            const teacherClassOverride = (classTarget.teacherClassRates as any[])?.find(
              (tcr: any) => tcr.teacherId === classTarget.teacherId
            )?.percentage;
            const teacherPercentage = teacherClassOverride != null
              ? Number(teacherClassOverride)
              : (classTarget as any).teacher?.TeacherPayRate?.[0]?.percentageOfSessionFee
                ? Number((classTarget as any).teacher.TeacherPayRate[0].percentageOfSessionFee)
                : null;

            const creditMetrics = computeStudentCreditAndSessions({
              pricePerCycle: Number(classTarget.pricePerCycle || 0),
              isFormation,
              payerStatus: enrPayerStatus,
              discountType: (enrollment as any).discountType,
              discountValue: (enrollment as any).discountValue,
              payerHistory: (enrollment as any).payerHistory,
              siblingDiscountPercentage: siblingDiscountPct,
              isSiblingWaived: isSiblingWaived100,
              isPayerSiblingPaid: isPayerActiveAndPaid,
              isPayerActiveAndPaid,
              payerRemainingCredit: !isDiscounted && isSiblingWaived100 ? payerCredit?.netSessions : undefined,
              tuitionVouchers,
              transfersIn: enrollment.transfersTo,
              transfersOut: enrollment.transfersFrom,
              creditResetOffset: (enrollment as any).creditResetOffset,
              attendances: studentAtts,
              catchUps: classCatchUps,
              lessons: classTarget.lessons as any,
              teacherPercentage,
              enrolledAt: enrollment.enrolledAt,
              enrollmentStatus: enrollment.status,
            });

            const consumed = creditMetrics.attendedSessions;
            const remaining = creditMetrics.isSiblingWaived
              ? 0
              : !creditMetrics.isDiscounted && isSiblingWaived100 && payerCredit
              ? payerCredit.netSessions
              : creditMetrics.netSessions;

            // Status label
            const discountTagAr = creditMetrics.isDiscounted
              ? `تخفيض ${formatDiscountBadgeLabel((enrollment as any).discountType, (enrollment as any).discountValue, "ar")}`
              : "";
            let statusText = "غير دافع";
            if (creditMetrics.isNonPayer) {
              statusText = "معفى من الرسوم";
            } else if (creditMetrics.isZeroFeeDiscount) {
              statusText = `معفى (${discountTagAr})`;
            } else if (creditMetrics.isSiblingWaived) {
              statusText = isPayerActiveAndPaid ? "معفى (أخ دافع)" : "غير دافع (أخ)";
            } else if (creditMetrics.isDiscounted) {
              if (remaining >= 2) {
                statusText = `دافع (${discountTagAr})`;
              } else if (remaining === 1) {
                statusText = `قريب الانتهاء (${discountTagAr})`;
              } else {
                statusText = `غير دافع (${discountTagAr})`;
              }
            } else if (creditMetrics.isSchoolFeesOnly) {
              if (remaining >= 2) {
                statusText = `دافع (${remaining} حصص - حصة المدرسة)`;
              } else if (remaining === 1) {
                statusText = "حصة واحدة متبقية (حصة المدرسة)";
              } else {
                statusText = "غير دافع (حصة المدرسة)";
              }
            } else if (isWaivedSibling) {
              if (remaining >= 2) {
                statusText = `دافع (خصم إخوة ${siblingDiscountPct}%)`;
              } else if (remaining === 1) {
                statusText = `قريب الانتهاء (خصم إخوة ${siblingDiscountPct}%)`;
              } else {
                statusText = `غير دافع (خصم إخوة ${siblingDiscountPct}%)`;
              }
            } else if (remaining >= 2) {
              statusText = "دافع";
            } else if (remaining === 1) {
              statusText = "قريب الانتهاء";
            }

            // Other branches enrolled
            const otherBranches = Array.from(
              new Set(
                student.enrollments
                  .map(e => e.class.branch.name)
                  .filter(bName => bName !== classTarget.branch.name)
              )
            ).join(", ") || "لا يوجد";

            // Cycles representation
            const purchasedSessions = !creditMetrics.isDiscounted && isSiblingWaived100 && payerCredit
              ? Math.max(0, payerCredit.netSessions + consumed)
              : creditMetrics.purchasedSessions;
            const isExempt = creditMetrics.isNonPayer;
            const c1 = isExempt ? "معفى" : (purchasedSessions >= 4 ? "مدفوع" : "غير مدفوع");
            const c2 = isExempt ? "معفى" : (purchasedSessions >= 8 ? "مدفوع" : "غير مدفوع");
            const c3 = isExempt ? "معفى" : (purchasedSessions >= 12 ? "مدفوع" : "غير مدفوع");
            const c4 = isExempt ? "معفى" : (purchasedSessions >= 16 ? "مدفوع" : "غير مدفوع");

            paymentExportData.push({
              studentName: student.name,
              phone: student.phone || "-",
              registeredBranch: student.registeredBranch?.name || "-",
              otherBranches: otherBranches,
              inscriptionFee: inscriptionStatus,
              ...(hasBooks ? { bookFee: bookStatus } : {}),
              cycle1: c1,
              cycle2: c2,
              cycle3: c3,
              cycle4: c4,
              consumedSessions: consumed,
              remainingSessions: creditMetrics.isNonPayer
                ? "معفى"
                : creditMetrics.isSchoolFeesOnly
                ? `${remaining} (حصة المدرسة)`
                : remaining,
              status: statusText,
            });
        });

        paymentSheet.addRows(paymentExportData);
        paymentSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
        paymentSheet.getRow(1).fill = { type: 'pattern', pattern:'solid', fgColor:{argb:'FF2F85FC'} };
        break;

      case "attendance": {
        // 1. Safely get the filter options from the request
        const { classId, dateFrom, dateTo } = options || {};

        if (!classId) {
            return { success: false, error: true, message: "مطلوب معرف القسم (Class ID) لتصدير سجلات الحضور." };
        }

        const classData = await prisma.class.findUnique({
            where: { id: classId },
            include: {
                branch: true,
                teacherClassRates: true,
                teacher: {
                  include: {
                    TeacherPayRate: {
                      orderBy: { effectiveFrom: "desc" },
                      take: 1,
                    },
                  },
                },
                level: true,
                FormationLevel: { include: { Language: true } },
                vouchers: {
                    where: { isVoided: false },
                    include: { refunds: true },
                },
                enrollments: {
                    include: {
                        student: {
                            include: {
                                family: {
                                    include: {
                                        payerStudent: {
                                            include: {
                                                enrollments: {
                                                    include: {
                                                        class: { select: { id: true, pricePerCycle: true, isFormation: true } },
                                                        transfersFrom: true,
                                                        transfersTo: true,
                                                    },
                                                },
                                                vouchers: {
                                                    where: { isVoided: false, isRefund: false },
                                                    include: { refunds: true },
                                                },
                                                attendances: {
                                                    where: { lesson: { isFree: false } },
                                                    include: {
                                                        lesson: { select: { id: true, startsAt: true, isFree: true, classId: true, lessonGroups: { select: { classId: true } } } },
                                                    },
                                                },
                                                catchUpAttendances: {
                                                    include: {
                                                        missedLesson: {
                                                            select: { id: true, startsAt: true, isFree: true, isTeacherAbsent: true, classId: true, lessonGroups: { select: { classId: true } } },
                                                        },
                                                        catchUpLesson: {
                                                            select: { id: true, startsAt: true, isFree: true, isTeacherAbsent: true, classId: true, lessonGroups: { select: { classId: true } } },
                                                        },
                                                    },
                                                },
                                            },
                                        },
                                    },
                                },
                                vouchers: {
                                    where: { isVoided: false },
                                    include: { refunds: true },
                                },
                                catchUpAttendances: {
                                    select: { missedLessonId: true },
                                },
                                attendances: {
                                    where: {
                                        lesson: {
                                            classId: classId,
                                            ...(dateFrom && dateTo ? {
                                                startsAt: {
                                                    gte: new Date(dateFrom),
                                                    lte: new Date(dateTo + "T23:59:59.999"),
                                                }
                                            } : {})
                                        }
                                    },
                                    include: {
                                        lesson: true,
                                    }
                                }
                            }
                        },
                        transfersFrom: true,
                        transfersTo: true,
                        payerHistory: { orderBy: { effectiveFrom: "asc" } },
                    },
                    orderBy: [
                        { student: { name: 'asc' } },
                    ],
                },
                lessons: {
                    where: {
                        ...(dateFrom && dateTo ? {
                            startsAt: {
                                gte: new Date(dateFrom),
                                lte: new Date(dateTo + "T23:59:59.999"),
                            }
                        } : {})
                    },
                    include: {
                        attendances: true,
                    },
                    orderBy: { startsAt: 'asc' }
                }
            }
        });

        if (!classData) {
            return { success: false, error: true, message: "لم يتم العثور على القسم." };
        }

        const attendanceSheet = workbook.addWorksheet(classData.name.substring(0, 31));
        filename = `Registre_Presence_${classData.name.replace(/ /g, "_")}_${new Date().toISOString().split('T')[0]}.xlsx`;

        // RTL orientation for Arabic ledger
        attendanceSheet.views = [{ rightToLeft: true }];

        const hasBooks = Boolean(classData.hasBooks);

        // Fetch book distributions/receipts if class has books
        const studentClaimedBooks = new Map<string, Set<number>>();
        if (hasBooks && classData.teacherId && classData.levelId) {
            try {
                const books = await prisma.book.findMany({
                    where: { teacherId: classData.teacherId, levelId: classData.levelId },
                    include: {
                        trimester: true,
                        receipts: true,
                        drops: { include: { distributions: true } }
                    },
                });
                for (const b of books) {
                    const tri = (b.trimester?.name?.includes("1") || b.trimester?.label?.includes("1") || b.title.includes("1")) ? 1 : (b.trimester?.name?.includes("2") || b.trimester?.label?.includes("2") || b.title.includes("2")) ? 2 : 3;
                    for (const r of b.receipts) {
                        if (!studentClaimedBooks.has(r.studentId)) studentClaimedBooks.set(r.studentId, new Set());
                        studentClaimedBooks.get(r.studentId)!.add(tri);
                    }
                    for (const d of b.drops) {
                        for (const dist of d.distributions) {
                            if (!studentClaimedBooks.has(dist.studentId)) studentClaimedBooks.set(dist.studentId, new Set());
                            studentClaimedBooks.get(dist.studentId)!.add(tri);
                        }
                    }
                }
            } catch (err) {
                console.error("Error fetching book distributions:", err);
            }
        }

        // Colors palette (ARGB)
        const C_HEADER_FILL = 'FF2F5597'; // Royal Navy Header
        const C_FREE_LESSON_COL = 'FFF9CB9C'; // Soft Light Orange for free lesson cells
        const C_FREE_LESSON_HDR = 'FFE69138'; // Darker Orange for free lesson header
        const C_PAID_YELLOW = 'FFFFFF77'; // Soft Yellow for paid sessions
        const C_ORANGE_ROW = 'FFFCE5CD'; // Light Orange for siblings & non-payers
        const C_BLUE_ROW = 'FFD9E1F2'; // Light Blue for school-part payers
        const C_PINK_CELL = 'FFF4CCCC'; // Light Pink for suspended/transferred/refunded
        const C_WHITE = 'FFFFFFFF';
        const C_BORDER_GRAY = 'FFD3D3D3';
        const C_BORDER_DARK = 'FF888888';

        const thinBorder: Partial<ExcelJSType.Borders> = {
            top: { style: 'thin', color: { argb: C_BORDER_GRAY } },
            bottom: { style: 'thin', color: { argb: C_BORDER_GRAY } },
            left: { style: 'thin', color: { argb: C_BORDER_GRAY } },
            right: { style: 'thin', color: { argb: C_BORDER_GRAY } },
        };

        const totalCols = 2 + (hasBooks ? 3 : 0) + classData.lessons.length;

        // Row 1: Title Banner
        attendanceSheet.mergeCells(1, 1, 1, Math.max(totalCols, 6));
        const r1 = attendanceSheet.getCell(1, 1);
        r1.value = `مدرسة ماسينيسا - سجل الحضور والمتابعة (MASSINISSA SCHOOL)`;
        r1.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
        r1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C_HEADER_FILL } };
        r1.alignment = { vertical: 'middle', horizontal: 'center' };
        attendanceSheet.getRow(1).height = 28;

        // Row 2: Metadata Bar
        const levelText = classData.level?.name || classData.FormationLevel?.Language?.name || '-';
        const teacherText = classData.teacher?.name || '-';
        const branchText = classData.branch?.name || '-';

        let scheduleText = '-';
        if (classData.lessons.length > 0) {
            const firstL = classData.lessons[0];
            const startStr = new Date(firstL.startsAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
            const endStr = new Date(firstL.endsAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
            scheduleText = `${startStr} - ${endStr}`;
        }

        attendanceSheet.mergeCells(2, 1, 2, Math.max(totalCols, 6));
        const r2 = attendanceSheet.getCell(2, 1);
        r2.value = `الفوج: ${classData.name}   |   المستوى: ${levelText}   |   الأستاذ: ${teacherText}   |   التوقيت: ${scheduleText}   |   الفرع: ${branchText}`;
        r2.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF333333' } };
        r2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } };
        r2.alignment = { vertical: 'middle', horizontal: 'center' };
        attendanceSheet.getRow(2).height = 22;

        // Row 3: Blank spacer
        attendanceSheet.getRow(3).height = 8;

        // Row 4: Single Date Table Header (DD/MM)
        const headerRowIndex = 4;
        const headerRow = attendanceSheet.getRow(headerRowIndex);
        headerRow.height = 26;

        let colIdx = 1;
        // Col 1: Numbering
        const cNum = attendanceSheet.getCell(headerRowIndex, colIdx++);
        cNum.value = 'الرقم';
        cNum.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
        cNum.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF44546A' } };
        cNum.alignment = { vertical: 'middle', horizontal: 'center' };
        cNum.border = thinBorder;
        attendanceSheet.getColumn(1).width = 7;

        // Col 2: Student Name and ID
        const cName = attendanceSheet.getCell(headerRowIndex, colIdx++);
        cName.value = 'اسم التلميذ (معرّف ID)';
        cName.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
        cName.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF44546A' } };
        cName.alignment = { vertical: 'middle', horizontal: 'right' };
        cName.border = thinBorder;
        attendanceSheet.getColumn(2).width = 30;

        // Optional Books Columns: T1, T2, T3
        if (hasBooks) {
            ['T1', 'T2', 'T3'].forEach((tLabel) => {
                const cT = attendanceSheet.getCell(headerRowIndex, colIdx);
                cT.value = tLabel;
                cT.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
                cT.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF5B6B82' } };
                cT.alignment = { vertical: 'middle', horizontal: 'center' };
                cT.border = thinBorder;
                attendanceSheet.getColumn(colIdx).width = 7;
                colIdx++;
            });
        }

        // Lesson Columns: single row formatted as DD/MM
        const lessonColMap = new Map<number, number>();
        classData.lessons.forEach((lesson) => {
            const lessonDate = new Date(lesson.startsAt);
            const dd = String(lessonDate.getDate()).padStart(2, '0');
            const mm = String(lessonDate.getMonth() + 1).padStart(2, '0');
            const dateStr = `${dd}/${mm}`;

            const cLesson = attendanceSheet.getCell(headerRowIndex, colIdx);
            cLesson.value = lesson.isFree ? `${dateStr}\n(مجانية)` : dateStr;
            cLesson.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FFFFFFFF' } };
            cLesson.fill = {
                type: 'pattern',
                pattern: 'solid',
                fgColor: { argb: lesson.isFree ? C_FREE_LESSON_HDR : 'FF44546A' },
            };
            cLesson.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
            cLesson.border = thinBorder;
            attendanceSheet.getColumn(colIdx).width = 10;

            lessonColMap.set(lesson.id, colIdx);
            colIdx++;
        });

        // Rows 5..N: Students rows
        let currentRowIdx = 5;

        classData.enrollments.forEach((enrollment, studentIdx) => {
            const student = enrollment.student;
            const studentRow = attendanceSheet.getRow(currentRowIdx);
            studentRow.height = 20;

            const enrPayerStatus = enrollment.payerStatus || (student as any).payerStatus || "NORMAL";
            const family = student.family;
            const payerId = family?.payerStudentId;
            const isPayerInClass = Boolean(
              payerId &&
              payerId !== student.id &&
              classData.enrollments.some(
                (e: any) => e.studentId === payerId && (e.status === "ACTIVE" || !e.status)
              )
            );
            const isWaivedSibling = isPayerInClass;
            const siblingDiscountPct = isWaivedSibling ? Number(family?.discountPercentage ?? 50) : 0;
            const isSiblingWaived100 = isWaivedSibling && siblingDiscountPct >= 100;
            const isNonPayer = enrPayerStatus === "NON_PAYER" || enrPayerStatus === "FREE_ALL" || enrPayerStatus === "FREE_TUITION";
            const isSchoolOnly = enrPayerStatus === "SCHOOL_FEES_ONLY";
            const isDiscounted = enrPayerStatus === "DISCOUNTED";

            const payerCredit = !isDiscounted && isWaivedSibling && family?.payerStudent
                ? resolvePayerCredit({
                    payerStudent: family.payerStudent,
                    classId: classData.id,
                    classPricePerCycle: Number(classData.pricePerCycle || 0),
                    isFormation: Boolean((classData as any).isFormation),
                })
                : null;
            const isPayerActiveAndPaid = !isDiscounted && isWaivedSibling
                ? Boolean(payerCredit?.isPayerActiveAndPaid)
                : true;

            // Determine row identity fill color
            let rowIdentityFill = C_WHITE;
            if (isNonPayer || (!isDiscounted && isWaivedSibling)) {
                rowIdentityFill = C_ORANGE_ROW; // Orange row for siblings & non-payers
            } else if (isDiscounted) {
                rowIdentityFill = 'FFE2EFDA'; // Soft Mint Green for Owner-discounted students
            } else if (isSchoolOnly) {
                rowIdentityFill = C_BLUE_ROW; // Blue row for school-part payers
            }

            // Student vouchers and calculations
            const studentVouchers = (student.vouchers || []).filter((v: any) => v.classId === classData.id && !v.isRefund && !v.isVoided);
            const tuitionVouchers = studentVouchers.filter((v: any) => v.paymentType === "TUITION_4SESSION" || v.paymentType === "FORMATION");

            const studentAtts: Array<{ lessonId: number; status: string }> = [];
            classData.lessons.forEach((l) => {
                const att = l.attendances.find(
                    (a: any) => a.studentId === student.id && !a.isRevisionVisitor
                );
                const hasExplicitAttendance = att?.status === "PRESENT";
                if (!isLessonApplicableToEnrollment({ ...l, hasExplicitAttendance, status: att?.status } as any, classData.id, enrollment as any)) {
                    return;
                }
                if (att) {
                    studentAtts.push({ lessonId: l.id, status: att.status });
                }
            });

            const classCatchUps = ((student as any).catchUpAttendances || []).filter(
                (cu: any) => classData.lessons.some((l) => l.id === cu.missedLessonId)
            );

            const teacherClassOverride = (classData.teacherClassRates as any[])?.find(
              (tcr: any) => tcr.teacherId === classData.teacherId
            )?.percentage;
            const teacherPercentage = teacherClassOverride != null
              ? Number(teacherClassOverride)
              : (classData.teacher as any)?.TeacherPayRate?.[0]?.percentageOfSessionFee
                ? Number((classData.teacher as any).TeacherPayRate[0].percentageOfSessionFee)
                : null;

            const creditMetrics = computeStudentCreditAndSessions({
                pricePerCycle: Number(classData.pricePerCycle || 0),
                isFormation: Boolean(classData.isFormation),
                payerStatus: enrPayerStatus,
                discountType: (enrollment as any).discountType,
                discountValue: (enrollment as any).discountValue,
                payerHistory: (enrollment as any).payerHistory,
                siblingDiscountPercentage: siblingDiscountPct,
                isSiblingWaived: isSiblingWaived100,
                isPayerSiblingPaid: isPayerActiveAndPaid,
                isPayerActiveAndPaid,
                payerRemainingCredit: !isDiscounted && isSiblingWaived100 ? payerCredit?.netSessions : undefined,
                tuitionVouchers,
                transfersIn: enrollment.transfersTo,
                transfersOut: enrollment.transfersFrom,
                creditResetOffset: enrollment.creditResetOffset,
                attendances: studentAtts,
                lessons: classData.lessons as any,
                catchUps: classCatchUps,
                teacherPercentage,
              enrolledAt: enrollment.enrolledAt,
              enrollmentStatus: enrollment.status,
            });

            const paidSessionsCount = isNonPayer || creditMetrics.isSiblingWaived || creditMetrics.isZeroFeeDiscount
                ? 9999
                : !isDiscounted && isSiblingWaived100 && payerCredit
                ? Math.max(0, payerCredit.netSessions + creditMetrics.attendedSessions)
                : Math.max(0, creditMetrics.purchasedSessions + creditMetrics.transferredIn - creditMetrics.transferredOut);

            // Suspension check
            const consecutiveAbs = computeStudentConsecutiveAbsences({
                lessons: classData.lessons as any,
                attendances: studentAtts,
                catchUps: classCatchUps,
            });
            const isSuspended = enrollment.status === "SUSPENDED" || consecutiveAbs >= 3;
            const isTransferred = enrollment.status === "TRANSFERRED" || (enrollment.transfersFrom && enrollment.transfersFrom.length > 0 && enrollment.status !== "ACTIVE");
            const isRefunded = enrollment.status === "REFUNDED" || studentVouchers.some((v: any) => v.refunds && v.refunds.length > 0);

            let curCol = 1;

            // 1. Index
            const cellIdx = attendanceSheet.getCell(currentRowIdx, curCol++);
            cellIdx.value = studentIdx + 1;
            cellIdx.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FF333333' } };
            cellIdx.alignment = { vertical: 'middle', horizontal: 'center' };
            cellIdx.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowIdentityFill } };
            cellIdx.border = thinBorder;

            // 2. Student Name + ID
            const cellName = attendanceSheet.getCell(currentRowIdx, curCol++);
            cellName.value = `${student.name} (#${student.globalNumber || student.id})`;
            cellName.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF111111' } };
            cellName.alignment = { vertical: 'middle', horizontal: 'right' };
            cellName.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowIdentityFill } };
            cellName.border = thinBorder;

            // 3. Books: T1, T2, T3
            if (hasBooks) {
                const bookVouchers = studentVouchers.filter((v: any) => v.paymentType === "BOOK");
                const hasBookVoucher = bookVouchers.length > 0;
                const claimedSet = studentClaimedBooks.get(student.id) || new Set<number>();

                [1, 2, 3].forEach((tri) => {
                    const cellT = attendanceSheet.getCell(currentRowIdx, curCol++);
                    const isBookPaidAndClaimed = (hasBookVoucher && claimedSet.has(tri)) || claimedSet.has(tri) || (hasBookVoucher && tri === 1);
                    cellT.value = isBookPaidAndClaimed ? 'X' : '-';
                    cellT.font = { name: 'Calibri', size: 10, bold: isBookPaidAndClaimed, color: { argb: isBookPaidAndClaimed ? 'FF006100' : 'FF888888' } };
                    cellT.alignment = { vertical: 'middle', horizontal: 'center' };
                    cellT.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowIdentityFill } };
                    cellT.border = thinBorder;
                });
            }

            // 4. Session Attendance Cells
            let nonFreeIndex = 0;
            const enrThresholdMs = enrollment.enrolledAt
                ? new Date(enrollment.enrolledAt).getTime() - 2 * 60 * 60 * 1000
                : null;
            const studentRevisionTimes = classData.lessons
                .filter((l: any) =>
                    l.attendances.some(
                        (a: any) => a.studentId === student.id && a.isRevisionVisitor
                    )
                )
                .map((l: any) => new Date(l.startsAt).getTime())
                .filter((ms: number) => !isNaN(ms) && (enrThresholdMs === null || ms < enrThresholdMs));
            const earliestRevMs =
                studentRevisionTimes.length > 0 ? Math.min(...studentRevisionTimes) : null;

            classData.lessons.forEach((lesson) => {
                const cellLesson = attendanceSheet.getCell(currentRowIdx, curCol++);
                const att = lesson.attendances.find((a: any) => a.studentId === student.id);
                const hasCatchUp = classCatchUps.some((cu: any) => cu.missedLessonId === lesson.id);
                const lessonMs = new Date(lesson.startsAt).getTime();

                if (att?.isRevisionVisitor) {
                    cellLesson.value = 'مراجعة';
                    cellLesson.font = { name: 'Calibri', size: 8.5, bold: true, color: { argb: 'FF0F766E' } };
                    cellLesson.alignment = { vertical: 'middle', horizontal: 'center' };
                    cellLesson.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFCCFBF1' } };
                    cellLesson.border = thinBorder;
                    return;
                }

                const isInRevisionGap =
                    earliestRevMs !== null &&
                    enrThresholdMs !== null &&
                    lessonMs > earliestRevMs &&
                    lessonMs < enrThresholdMs &&
                    att?.status !== 'PRESENT' &&
                    !hasCatchUp;

                if (isInRevisionGap) {
                    cellLesson.value = '—';
                    cellLesson.font = { name: 'Calibri', size: 10, bold: false, color: { argb: 'FF888888' } };
                    cellLesson.alignment = { vertical: 'middle', horizontal: 'center' };
                    cellLesson.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
                    cellLesson.border = thinBorder;
                    return;
                }

                let mark = '-';
                if (att) {
                    if (att.status === 'PRESENT' || hasCatchUp) {
                        mark = 'X';
                    } else if (att.status === 'ABSENT') {
                        mark = 'A';
                    }
                }

                if (lesson.isFree) {
                    // Free lesson column is orange
                    cellLesson.value = mark;
                    cellLesson.font = { name: 'Calibri', size: 10, bold: mark === 'X', color: { argb: mark === 'X' ? 'FF111111' : mark === 'A' ? 'FFCC0000' : 'FF777777' } };
                    cellLesson.alignment = { vertical: 'middle', horizontal: 'center' };
                    cellLesson.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C_FREE_LESSON_COL } };
                    cellLesson.border = thinBorder;
                } else {
                    const isLessonPaid = nonFreeIndex < paidSessionsCount;

                    if (isLessonPaid) {
                        // Paid lesson is yellow
                        cellLesson.value = mark;
                        cellLesson.font = { name: 'Calibri', size: 10, bold: mark === 'X', color: { argb: mark === 'X' ? 'FF000000' : mark === 'A' ? 'FFCC0000' : 'FF555555' } };
                        cellLesson.alignment = { vertical: 'middle', horizontal: 'center' };
                        cellLesson.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C_PAID_YELLOW } };
                        cellLesson.border = thinBorder;
                    } else {
                        // Non-yellow cell: if suspended/transferred/refunded -> pink highlight with mention
                        if (isTransferred || isRefunded || isSuspended) {
                            const statusMention = isTransferred ? "تم التحويل" : isRefunded ? "مسترجع" : "معلق";
                            cellLesson.value = statusMention;
                            cellLesson.font = { name: 'Calibri', size: 8, bold: true, color: { argb: 'FF9C0006' } };
                            cellLesson.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
                            cellLesson.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C_PINK_CELL } };
                            cellLesson.border = thinBorder;
                        } else {
                            // Normal unpaid cell
                            cellLesson.value = mark !== '-' ? mark : '';
                            cellLesson.font = { name: 'Calibri', size: 10, bold: mark === 'X', color: { argb: mark === 'A' ? 'FFCC0000' : 'FF555555' } };
                            cellLesson.alignment = { vertical: 'middle', horizontal: 'center' };
                            cellLesson.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C_WHITE } };
                            cellLesson.border = thinBorder;
                        }
                    }
                    nonFreeIndex++;
                }
            });

            currentRowIdx++;
        });

        // Summary Tally Row
        const summaryRowIdx = currentRowIdx;
        const summaryRow = attendanceSheet.getRow(summaryRowIdx);
        summaryRow.height = 22;

        const sumLabelCell = attendanceSheet.getCell(summaryRowIdx, 2);
        sumLabelCell.value = 'مجموع الحضور (Présents)';
        sumLabelCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
        sumLabelCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF44546A' } };
        sumLabelCell.alignment = { vertical: 'middle', horizontal: 'center' };
        sumLabelCell.border = thinBorder;

        // Fill index cell
        const sumIdxCell = attendanceSheet.getCell(summaryRowIdx, 1);
        sumIdxCell.value = 'Σ';
        sumIdxCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
        sumIdxCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF44546A' } };
        sumIdxCell.alignment = { vertical: 'middle', horizontal: 'center' };
        sumIdxCell.border = thinBorder;

        // Fill book cols if any
        if (hasBooks) {
            [3, 4, 5].forEach((bCol) => {
                const cB = attendanceSheet.getCell(summaryRowIdx, bCol);
                cB.value = '';
                cB.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF44546A' } };
                cB.border = thinBorder;
            });
        }

        // Calculate and place count of present students for each lesson
        classData.lessons.forEach((lesson) => {
            const colNumber = lessonColMap.get(lesson.id);
            if (!colNumber) return;

            let presentCount = 0;
            for (let r = 5; r < summaryRowIdx; r++) {
                const cellVal = attendanceSheet.getCell(r, colNumber).value;
                if (cellVal === 'X') presentCount++;
            }

            const sumCell = attendanceSheet.getCell(summaryRowIdx, colNumber);
            sumCell.value = presentCount;
            sumCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
            sumCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: lesson.isFree ? C_FREE_LESSON_HDR : 'FF44546A' } };
            sumCell.alignment = { vertical: 'middle', horizontal: 'center' };
            sumCell.border = thinBorder;
        });

        // Freeze headers: first 2 identity columns and top 4 rows
        attendanceSheet.views = [
            {
                state: 'frozen',
                xSplit: hasBooks ? 5 : 2,
                ySplit: 4,
                rightToLeft: true,
            }
        ];

        break;
      }

    case "workshop_details":
        if (!options?.workshopId) {
            return { success: false, error: true, message: "مطلوب معرف الدورة (Workshop ID) لإجراء عملية التصدير." };
        }
        const workshopSheet = workbook.addWorksheet("Workshop Roster");
        const workshopDetails = await prisma.workshop.findUnique({
            where: { id: options.workshopId },
            include: {
                sessions: {
                    include: {
                        attendances: true,
                    }
                },
                participants: {
                    include: {
                        Student: true,
                    }
                }
            }
        });

        if (!workshopDetails) {
            return { success: false, error: true, message: "لم يتم العثور على الدورة المطلوبة." };
        }

        filename = `${workshopDetails.title.replace(/ /g, "_")}_roster_${new Date().toISOString().split('T')[0]}.xlsx`;

        workshopSheet.columns = [
            { header: "Chair Number", key: "chairNumber", width: 15 },
            { header: "Participant Name", key: "name", width: 30 },
            { header: "Gender", key: "gender", width: 15 },
            { header: "Cash Net Paid", key: "cashNetPaid", width: 16, style: { numFmt: '"DZD"#,##0.00' } },
            { header: "CCP Paid", key: "ccpPaid", width: 16, style: { numFmt: '"DZD"#,##0.00' } },
            { header: "Total Paid", key: "netPaid", width: 16, style: { numFmt: '"DZD"#,##0.00' } },
            { header: "Status", key: "paymentStatus", width: 20 },
            { header: "Sessions Attended", key: "sessionsAttended", width: 20 },
            { header: "Total Sessions", key: "totalSessions", width: 20 },
        ];

        const workshopData = workshopDetails.participants.map(p => {
            const cashNetPaid = Math.max(0, Number(p.totalPaid) - Number(p.totalRefunded));
            const ccpPaid = p.isCcpPaid ? Math.max(0, Number(p.ccpPaidAmount || 0)) : 0;
            const netPaid = cashNetPaid + ccpPaid;
            const sessionsAttended = workshopDetails.sessions
                .flatMap(s => s.attendances)
                .filter(a => a.studentId === p.studentId && a.status === 'PRESENT').length;

            return {
                chairNumber: p.chairNumber ?? "-",
                name: p.Student?.name || `Élève #${p.studentId}`,
                gender: p.gender === "FEMALE" ? "Female / أنثى" : "Male / ذكر",
                cashNetPaid,
                ccpPaid,
                netPaid,
                paymentStatus: p.isCcpPaid && ccpPaid > 0 ? `${p.status} (CCP)` : p.status,
                sessionsAttended: sessionsAttended,
                totalSessions: workshopDetails.sessions.length,
            };
        });

        workshopSheet.addRows(workshopData);
        workshopSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
        workshopSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF800080' } };
        break;

      case "workshop_attendance":
        if (!options?.workshopId) {
            return { success: false, error: true, message: "مطلوب معرف الدورة (Workshop ID) لتصدير سجل الحضور." };
        }
        const wsData = await prisma.workshop.findUnique({
            where: { id: options.workshopId },
            include: {
                sessions: {
                    include: {
                        attendances: true,
                    },
                    orderBy: { startsAt: 'asc' }
                },
                participants: {
                    where: {
                        status: { notIn: ["SUSPENDED", "REFUNDED", "INACTIVE"] },
                    },
                    include: {
                        Student: true,
                    },
                    orderBy: [
                        { chairNumber: 'asc' },
                        { id: 'asc' }
                    ]
                }
            }
        });

        if (!wsData) {
            return { success: false, error: true, message: "لم يتم العثور على الدورة المطلوبة." };
        }

        filename = `Presence_${wsData.title.replace(/ /g, "_")}_${new Date().toISOString().split('T')[0]}.xlsx`;
        const wsAttendanceSheet = workbook.addWorksheet("Feuille de Présence");

        wsAttendanceSheet.columns = [
            { header: "N° Chaise / رقم الكرسي", key: "chairNumber", width: 14 },
            { header: "Élève / التلميذ", key: "studentName", width: 28 },
            { header: "Genre / الجنس", key: "gender", width: 14 },
            { header: "Téléphone / الهاتف", key: "phone", width: 16 },
            ...wsData.sessions.map((s, idx) => ({
                header: `Séance ${idx + 1}\n${formatAlgiersDate(s.startsAt, 'fr')}`,
                key: `session_${s.id}`,
                width: 16,
            })),
            { header: "Total Présent / مجموع الحضور", key: "totalPresent", width: 18 },
            { header: "Taux / النسبة", key: "rate", width: 14 },
        ];

        const wsRows = wsData.participants.map(p => {
            let presentCount = 0;
            const row: { [key: string]: any } = {
                chairNumber: p.chairNumber != null ? `#${p.chairNumber}` : "-",
                studentName: p.Student?.name || `Élève #${p.studentId}`,
                gender: p.gender === "FEMALE" ? "Fille / أنثى" : "Garçon / ذكر",
                phone: p.Student?.phone || "-",
            };

            wsData.sessions.forEach(s => {
                const att = s.attendances.find(a => a.studentId === p.studentId);
                if (att) {
                    if (att.status === 'PRESENT') {
                        row[`session_${s.id}`] = 'Présent';
                        presentCount++;
                    } else {
                        row[`session_${s.id}`] = 'Absent';
                    }
                } else {
                    row[`session_${s.id}`] = '-';
                }
            });

            row.totalPresent = `${presentCount} / ${wsData.sessions.length}`;
            row.rate = wsData.sessions.length > 0 ? `${Math.round((presentCount / wsData.sessions.length) * 100)}%` : '0%';
            return row;
        });

        wsAttendanceSheet.addRows(wsRows);

        const wsHeaderRow = wsAttendanceSheet.getRow(1);
        wsHeaderRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        wsHeaderRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF800080' } };
        wsHeaderRow.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        wsAttendanceSheet.views = [{ state: 'frozen', xSplit: 2, ySplit: 1 }];

        wsAttendanceSheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
            if (rowNumber > 1) {
                row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
                    if (colNumber > 4 && colNumber <= 4 + wsData.sessions.length) {
                        cell.alignment = { vertical: 'middle', horizontal: 'center' };
                        if (cell.value === 'Présent') {
                            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC6EFCE' } };
                            cell.font = { color: { argb: 'FF006100' } };
                        } else if (cell.value === 'Absent') {
                            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC7CE' } };
                            cell.font = { color: { argb: 'FF9C0006' } };
                        }
                    }
                });
            }
        });
        break;

      case "financial_report":
        const startOfRange = new Date(options?.dateFrom || new Date());
        startOfRange.setHours(0, 0, 0, 0);
        const endOfRange = new Date(options?.dateTo || options?.dateFrom || new Date());
        endOfRange.setHours(23, 59, 59, 999);

        const incomeSheet = workbook.addWorksheet("Income");
        const outcomeSheet = workbook.addWorksheet("Outcome (Refunds)");
        const summarySheet = workbook.addWorksheet("Summary");
        
        const incomeVouchers = await prisma.voucher.findMany({
          where: {
            isVoided: false,
            isRefund: false,
            issuedAt: { gte: startOfRange, lte: endOfRange },
            ...(options?.classId && { classId: options.classId }),
          },
          include: { student: true, class: true, workshop: true },
        });

        const refunds = await prisma.refund.findMany({
          where: {
            refundedAt: { gte: startOfRange, lte: endOfRange },
            ...(options?.classId && { voucher: { classId: options.classId } }),
          },
          include: {
            voucher: {
              include: { student: true, class: true, workshop: true },
            },
          },
        });

        // --- Income Sheet ---
        const incomeColumns = [
            { header: "Date", key: "date", width: 15 },
            { header: "Type", key: "type", width: 20 },
            { header: "Source", key: "source", width: 25 },
            { header: "Student", key: "person", width: 25 },
            { header: "Amount (DZD)", key: "amount", width: 15 },
            { header: "Notes", key: "notes", width: 40 },
        ];
        incomeSheet.columns = incomeColumns;
        incomeSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
        incomeSheet.getRow(1).fill = { type: 'pattern', pattern:'solid', fgColor:{argb:'FF2F85FC'} };
        
        const allIncome = incomeVouchers.map(v => ({
          date: v.issuedAt.toLocaleDateString(),
          type: v.paymentType,
          source: v.class?.name || v.workshop?.title || "ورشة عمل / دورة",
          person: v.student.name,
          amount: Number(v.amount),
          notes: `وصل رقم ${v.number}`,
        }));
        incomeSheet.addRows(allIncome);
        const totalIncome = allIncome.reduce((sum, i) => sum + i.amount, 0);
        
        // Add Total row for Income
        incomeSheet.addRow([]); // Spacer
        const incomeTotalRow = incomeSheet.addRow(['', '', '', 'Total Income:', totalIncome]);
        incomeTotalRow.getCell(4).font = { bold: true };
        incomeTotalRow.getCell(5).font = { bold: true, color: { argb: 'FF00B050' } };

        // --- Outcome Sheet (Refunds) ---
        const outcomeColumns = [
            { header: "Date", key: "date", width: 20 },
            { header: "Type", key: "type", width: 20 },
            { header: "Source", key: "source", width: 30 },
            { header: "Person", key: "person", width: 30 },
            { header: "Refunded By", key: "refundedBy", width: 20 },
            { header: "Amount", key: "amount", width: 20, style: { numFmt: '"DZD"#,##0.00' } },
            { header: "Reason", key: "notes", width: 40 },
        ];
        outcomeSheet.columns = outcomeColumns;
        outcomeSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
        outcomeSheet.getRow(1).fill = { type: 'pattern', pattern:'solid', fgColor:{argb:'FFC00000'} };

        const allOutcomes = refunds.map(r => ({
            date: r.refundedAt.toLocaleDateString(),
            type: `استرداد (${r.voucher.paymentType})`,
            source: r.voucher.class?.name || `وصل #${r.voucher.number}`,
            person: r.voucher.student?.name || `تلميذ #${r.voucher.studentId}`,
            refundedBy: r.refundedBy,
            amount: Number(r.amount),
            notes: `وصل #${r.voucher.number} - ${r.reason}`,
        }));
        outcomeSheet.addRows(allOutcomes);
        const totalOutcome = allOutcomes.reduce((sum, o) => sum + o.amount, 0);

        // Add Total row for Outcome
        outcomeSheet.addRow([]); // Spacer
        const outcomeTotalRow = outcomeSheet.addRow(['', '', '', '', 'Total Outcome (Refunds):', totalOutcome]);
        outcomeTotalRow.getCell(5).font = { bold: true };
        outcomeTotalRow.getCell(6).font = { bold: true, color: { argb: 'FFFF0000' } };

        // --- Summary Sheet ---
        const netTotal = totalIncome - totalOutcome;

        // Add Report Header to Summary
        summarySheet.mergeCells('A1:B1');
        const titleCell = summarySheet.getCell('A1');
        titleCell.value = `Financial Summary`;
        titleCell.font = { size: 16, bold: true };
        titleCell.alignment = { vertical: 'middle', horizontal: 'center' };

        // --- UPDATED DATE RANGE LOGIC ---
        
        // Combine all fetched transactions to find the actual date span
        const allTransactions = [
          ...incomeVouchers.map(v => ({ date: v.issuedAt })),
          ...refunds.map(r => ({ date: r.refundedAt })),
        ];
        let dateRange = 'All Time';
        const dateOptions: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long', year: 'numeric' };
        
        if (options?.dateFrom && options?.dateTo) {
            // Case 1: A specific date range was provided by the user.
            if (options.dateFrom === options.dateTo) {
                dateRange = new Date(options.dateFrom + 'T00:00:00').toLocaleDateString('fr-DZ', dateOptions);
            } else {
                const from = new Date(options.dateFrom + 'T00:00:00').toLocaleDateString('fr-DZ', dateOptions);
                const to = new Date(options.dateTo + 'T00:00:00').toLocaleDateString('fr-DZ', dateOptions);
                dateRange = `${from} to ${to}`;
            }
        } else if (allTransactions.length > 0) {
            // Case 2: No date range was provided, so we calculate it from the actual data.
            const allDates = allTransactions.map(t => t.date.getTime());
            const minDate = new Date(Math.min(...allDates));
            const maxDate = new Date(Math.max(...allDates));
            
            const from = minDate.toLocaleDateString('fr-DZ', dateOptions);
            const to = maxDate.toLocaleDateString('fr-DZ', dateOptions);
        
            // If the min and max date are the same day, just show one date.
            dateRange = from === to ? from : `${from} to ${to}`;
        } else {
            // Case 3: No date range provided AND no transactions were found.
            dateRange = "No transactions found";
        }
        
        summarySheet.mergeCells('A2:B2');
        const dateCell = summarySheet.getCell('A2');
        dateCell.value = `Date Range: ${dateRange}`;

        dateCell.font = { size: 12, italic: true };
        dateCell.alignment = { vertical: 'middle', horizontal: 'center' };
        summarySheet.addRow({}); // Spacer row

        summarySheet.columns = [ { header: 'Metric', key: 'metric', width: 25 }, { header: 'Amount', key: 'amount', width: 25, style: { numFmt: '"DZD"#,##0.00' } } ];
        const summaryHeaderRow = summarySheet.getRow(4);
        summaryHeaderRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        summaryHeaderRow.fill = { type: 'pattern', pattern:'solid', fgColor:{argb:'FF44546A'} };

        summarySheet.addRows([
            { metric: 'Total Income', amount: totalIncome },
            { metric: 'Total Outcome (Refunds)', amount: totalOutcome },
            { metric: 'Net Total', amount: netTotal },
        ]);

        const totalIncomeCell = summarySheet.getCell('B5');
        totalIncomeCell.font = { bold: true, color: { argb: 'FF00B050' } }; // Green
        const totalOutcomeCell = summarySheet.getCell('B6');
        totalOutcomeCell.font = { bold: true, color: { argb: totalOutcome > 0 ? 'FFFF0000' : 'FF000000' } }; // Red
        const netTotalCell = summarySheet.getCell('B7');
        netTotalCell.font = { bold: true, size: 12, color: { argb: netTotal >= 0 ? 'FF0070C0' : 'FFFF0000' } }; // Blue or Red
        
        break;

      case "daily_revenue":
        const branchParam = options?.branchId === "all" || !options?.branchId ? "all" : Number(options.branchId);
        const revenueData = await getDailyRevenueDashboardData({
          branchId: branchParam,
          dateFrom: options?.dateFrom,
          dateTo: options?.dateTo,
          periodMode: options?.periodMode || "daily",
        });

        const branchLabel = branchParam === "all" 
          ? "Toutes_les_branches" 
          : (revenueData.branches.find(b => b.id === branchParam)?.name || `Branche_${branchParam}`);
        
        filename = `Recettes_${branchLabel}_${options?.periodMode || "journalier"}_${new Date().toISOString().split('T')[0]}.xlsx`;

        // --- Sheet 1: Synthèse / Summary ---
        const revSummarySheet = workbook.addWorksheet("Synthèse financière");
        revSummarySheet.mergeCells("A1:D1");
        const revTitleCell = revSummarySheet.getCell("A1");
        revTitleCell.value = `Massinissa School - Rapport des Recettes (${branchParam === "all" ? "Consolidé - 3 Branches" : branchLabel})`;
        revTitleCell.font = { size: 14, bold: true, color: { argb: "FFFFFFFF" } };
        revTitleCell.alignment = { vertical: "middle", horizontal: "center" };
        revTitleCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2F85FC" } };

        revSummarySheet.addRow([]);
        revSummarySheet.addRow(["Période du:", revenueData.dateFrom, "au:", revenueData.dateTo]);
        revSummarySheet.addRow(["Mode d'agrégation:", options?.periodMode || "daily", "Branche sélectionnée:", branchParam === "all" ? "Consolidé (3 branches)" : branchLabel]);
        revSummarySheet.addRow([]);

        revSummarySheet.addRow(["Catégorie de Recette", "Montant (DZD)", "Part du Brut (%)"]);
        const sumHeader = revSummarySheet.getRow(6);
        sumHeader.font = { bold: true, color: { argb: "FFFFFFFF" } };
        sumHeader.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF44546A" } };

        const gross = revenueData.summary.grossRevenue;
        const calcShare = (val: number) => (gross > 0 ? ((val / gross) * 100).toFixed(1) + "%" : "0.0%");

        revSummarySheet.addRows([
          ["Frais d'inscription (INSCRIPTION)", revenueData.summary.inscription, calcShare(revenueData.summary.inscription)],
          ["Frais de scolarité (TUITION)", revenueData.summary.tuition, calcShare(revenueData.summary.tuition)],
          ["Frais de livres (BOOK)", revenueData.summary.book, calcShare(revenueData.summary.book)],
          ["Ateliers & Formations (ATELIER / FORMATION)", revenueData.summary.atelierFormation, calcShare(revenueData.summary.atelierFormation)],
          [],
          ["TOTAL RECETTES BRUTES", revenueData.summary.grossRevenue, "100.0%"],
          ["REMBOURSEMENTS (REFUNDS - Déduits)", revenueData.summary.refunds, "-"],
          ["MANQUES CONFIRMÉS (Déduits)", revenueData.summary.missing, "-"],
          ["EXCÉDENTS CONFIRMÉS (Ajoutés)", revenueData.summary.surplus, "-"],
          ["RECETTE NETTE FINALE", revenueData.summary.netRevenue, "-"],
        ]);

        revSummarySheet.getColumn(1).width = 45;
        revSummarySheet.getColumn(2).width = 25;
        revSummarySheet.getColumn(3).width = 20;
        revSummarySheet.getColumn(2).numFmt = '"DZD"#,##0.00';

        const rowGross = revSummarySheet.getRow(12);
        rowGross.font = { bold: true, color: { argb: "FF00B050" } };
        const rowRefunds = revSummarySheet.getRow(13);
        rowRefunds.font = { bold: true, color: { argb: "FFFF0000" } };
        const rowMissing = revSummarySheet.getRow(14);
        rowMissing.font = { bold: true, color: { argb: "FFFF0000" } };
        const rowSurplus = revSummarySheet.getRow(15);
        rowSurplus.font = { bold: true, color: { argb: "FF00B050" } };
        const rowNet = revSummarySheet.getRow(16);
        rowNet.font = { bold: true, size: 12, color: { argb: "FF0070C0" } };

        // --- Sheet 2: Évolution par Période (Timeline) ---
        const timelineSheet = workbook.addWorksheet("Détail par période");
        timelineSheet.columns = [
          { header: "Période", key: "label", width: 25 },
          { header: "Date début", key: "dateStart", width: 15 },
          { header: "Date fin", key: "dateEnd", width: 15 },
          { header: "Inscription", key: "inscription", width: 18, style: { numFmt: '"DZD"#,##0.00' } },
          { header: "Scolarité", key: "tuition", width: 18, style: { numFmt: '"DZD"#,##0.00' } },
          { header: "Livres", key: "book", width: 18, style: { numFmt: '"DZD"#,##0.00' } },
          { header: "Atelier/Formation", key: "atelierFormation", width: 22, style: { numFmt: '"DZD"#,##0.00' } },
          { header: "Total Brut", key: "grossRevenue", width: 20, style: { numFmt: '"DZD"#,##0.00' } },
          { header: "Remboursements", key: "refunds", width: 20, style: { numFmt: '"DZD"#,##0.00' } },
          { header: "Manques", key: "missing", width: 18, style: { numFmt: '"DZD"#,##0.00' } },
          { header: "Excédents", key: "surplus", width: 18, style: { numFmt: '"DZD"#,##0.00' } },
          { header: "Total Net", key: "netRevenue", width: 20, style: { numFmt: '"DZD"#,##0.00' } },
        ];
        timelineSheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
        timelineSheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2F85FC" } };

        for (const tRow of revenueData.timeline) {
          timelineSheet.addRow({
            label: tRow.label,
            dateStart: tRow.dateStart,
            dateEnd: tRow.dateEnd,
            inscription: tRow.inscription,
            tuition: tRow.tuition,
            book: tRow.book,
            atelierFormation: tRow.atelierFormation,
            grossRevenue: tRow.grossRevenue,
            refunds: tRow.refunds,
            missing: tRow.missing,
            surplus: tRow.surplus,
            netRevenue: tRow.netRevenue,
          });
        }

        // --- Sheet 3: Comparaison des Branches (ECOLE, ANNEX, AMPHI) ---
        const branchSheet = workbook.addWorksheet("Comparaison des branches");
        branchSheet.columns = [
          { header: "Branche", key: "branchName", width: 20 },
          { header: "Inscription", key: "inscription", width: 18, style: { numFmt: '"DZD"#,##0.00' } },
          { header: "Scolarité", key: "tuition", width: 18, style: { numFmt: '"DZD"#,##0.00' } },
          { header: "Livres", key: "book", width: 18, style: { numFmt: '"DZD"#,##0.00' } },
          { header: "Atelier/Formation", key: "atelierFormation", width: 22, style: { numFmt: '"DZD"#,##0.00' } },
          { header: "Total Brut", key: "grossRevenue", width: 20, style: { numFmt: '"DZD"#,##0.00' } },
          { header: "Remboursements", key: "refunds", width: 20, style: { numFmt: '"DZD"#,##0.00' } },
          { header: "Total Net", key: "netRevenue", width: 20, style: { numFmt: '"DZD"#,##0.00' } },
        ];
        branchSheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
        branchSheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2F85FC" } };

        for (const bRow of revenueData.branchComparison) {
          branchSheet.addRow({
            branchName: bRow.branchName,
            inscription: bRow.inscription,
            tuition: bRow.tuition,
            book: bRow.book,
            atelierFormation: bRow.atelierFormation,
            grossRevenue: bRow.grossRevenue,
            refunds: bRow.refunds,
            netRevenue: bRow.netRevenue,
          });
        }

        // --- Sheet 4: Détail des Remboursements (Phase 6 - Distincts, non-nettoyés) ---
        const refundSheet = workbook.addWorksheet("Remboursements (Détail)");
        refundSheet.columns = [
          { header: "Date", key: "date", width: 20 },
          { header: "Branche", key: "branch", width: 18 },
          { header: "N° Reçu", key: "voucherNumber", width: 15 },
          { header: "Élève", key: "student", width: 25 },
          { header: "Classe / Motif", key: "reason", width: 35 },
          { header: "Montant remboursé", key: "amount", width: 20, style: { numFmt: '"DZD"#,##0.00' } },
          { header: "Remboursé par", key: "refundedBy", width: 20 },
        ];
        refundSheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
        refundSheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9534F" } };

        const startOfRangeDate = new Date(revenueData.dateFrom + "T00:00:00.000Z");
        const endOfRangeDate = new Date(revenueData.dateTo + "T23:59:59.999Z");

        const detailedRefunds = await prisma.refund.findMany({
          where: {
            refundedAt: { gte: startOfRangeDate, lte: endOfRangeDate },
            ...(branchParam !== "all" ? { voucher: { targetBranchId: Number(branchParam) } } : {}),
          },
          include: {
            voucher: {
              include: {
                student: true,
                class: { include: { branch: true } },
              },
            },
          },
          orderBy: { refundedAt: "desc" },
        });

        for (const ref of detailedRefunds) {
          refundSheet.addRow({
            date: ref.refundedAt.toISOString().split("T")[0],
            branch: ref.voucher?.class?.branch?.name || "-",
            voucherNumber: `#${ref.voucher?.number || ref.voucherId}`,
            student: ref.voucher?.student?.name || "-",
            reason: ref.reason,
            amount: Number(ref.amount),
            refundedBy: ref.refundedBy,
          });
        }
        break;


      default:
        return { success: false, error: true, message: "Invalid export type specified." };
    }

    // Generate the Excel file buffer
    const buffer = await workbook.xlsx.writeBuffer();

    // Return the file data as a base64 encoded string for download
    return {
      success: true,
      error: false,
      file: {
        content: Buffer.from(buffer).toString("base64"),
        name: filename,
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
    };

  } catch (err) {
    console.error("Export Error:", err);
    return { success: false, error: true, message: "Failed to export data." };
  }
};

// ============================================================================
// PAYROLL SERVER ACTIONS (§1.3, §2.5)
// ============================================================================

import {
  generatePayrollRun,
  updatePayrollRunStatus,
  deletePayrollRun,
  normalizeDateToEndOfDay,
} from "./payroll";

/**
 * Configure or update a teacher's pay rate (per-session or fixed-monthly),
 * and optionally set per-branch overrides on TeacherBranch.
 */
export async function saveTeacherPayRateAction(formData: {
  teacherId: string;
  ratePerSession?: number | null;
  fixedMonthly?: number | null;
  effectiveFrom?: string | Date;
  branchRates?: Array<{ branchId: number; payRate: number | null }>;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwnerOrAdmin) {
      return { success: false, error: true, message: "غير مسموح بهذا الإجراء" };
    }

    const effectiveDate = formData.effectiveFrom
      ? new Date(formData.effectiveFrom)
      : new Date();

    await prisma.$transaction(async (tx) => {
      // 1. Create or update general pay rate
      await tx.teacherPayRate.create({
        data: {
          teacherId: formData.teacherId,
          ratePerSession:
            formData.ratePerSession !== undefined && formData.ratePerSession !== null
              ? new Prisma.Decimal(formData.ratePerSession)
              : null,
          fixedMonthly:
            formData.fixedMonthly !== undefined && formData.fixedMonthly !== null
              ? new Prisma.Decimal(formData.fixedMonthly)
              : null,
          effectiveFrom: effectiveDate,
        },
      });

      // 2. Update branch rate overrides if specified
      if (formData.branchRates && formData.branchRates.length > 0) {
        for (const br of formData.branchRates) {
          await tx.teacherBranch.upsert({
            where: {
              teacherId_branchId: {
                teacherId: formData.teacherId,
                branchId: br.branchId,
              },
            },
            create: {
              teacherId: formData.teacherId,
              branchId: br.branchId,
              payRate:
                br.payRate !== null && br.payRate !== undefined
                  ? new Prisma.Decimal(br.payRate)
                  : null,
            },
            update: {
              payRate:
                br.payRate !== null && br.payRate !== undefined
                  ? new Prisma.Decimal(br.payRate)
                  : null,
            },
          });
        }
      }
    });

    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");
    safeRevalidatePath(`/list/teachers/${formData.teacherId}`);
    return { success: true, error: false, message: "تم تحديث تسعيرة الأستاذ بنجاح" };
  } catch (error: any) {
    console.error("Error in saveTeacherPayRateAction:", error);
    return { success: false, error: true, message: error.message || "فشل حفظ التسعيرة" };
  }
}

/**
 * Record Photocopy Cost for a teacher (§2.5).
 * Internal charge deducted from the teacher's next payslip, never student-facing.
 */
export async function recordPhotocopyChargeAction(formData: {
  teacherId: string;
  branchId: number;
  classId?: number | null;
  pages: number;
  costAmount: number;
  date?: string | Date;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwnerOrAdmin) {
      return { success: false, error: true, message: "غير مسموح بهذا الإجراء" };
    }

    const recordedBy = session.userId || "admin";
    const chargeDate = parseFinanceActionDate(formData.date);

    const charge = await prisma.photocopyCharge.create({
      data: {
        teacherId: formData.teacherId,
        branchId: Number(formData.branchId),
        classId: formData.classId ? Number(formData.classId) : null,
        pages: Number(formData.pages),
        costAmount: new Prisma.Decimal(formData.costAmount),
        date: chargeDate,
        recordedBy,
      },
    });

    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");
    safeRevalidatePath(`/list/teachers/${formData.teacherId}`);
    return {
      success: true,
      error: false,
      message: `تم تسجيل تكلفة النسخ (${formData.pages} صفحة - ${formData.costAmount} دج) واحتسابها كخصم قادم للأستاذ`,
      data: charge,
    };
  } catch (error: any) {
    console.error("Error in recordPhotocopyChargeAction:", error);
    return { success: false, error: true, message: error.message || "فشل تسجيل تكلفة النسخ" };
  }
}

export async function updatePhotocopyChargeAction(
  id: number,
  formData: {
    teacherId?: string;
    branchId?: number;
    pages?: number;
    costAmount?: number;
    date?: string | Date;
  }
) {
  try {
    const session = await getAuthSession();
    if (!session.isOwnerOrAdmin) {
      return { success: false, error: true, message: "غير مسموح بهذا الإجراء" };
    }

    const charge = await prisma.photocopyCharge.update({
      where: { id },
      data: {
        ...(formData.teacherId ? { teacherId: formData.teacherId } : {}),
        ...(formData.branchId ? { branchId: Number(formData.branchId) } : {}),
        ...(formData.pages !== undefined ? { pages: Number(formData.pages) } : {}),
        ...(formData.costAmount !== undefined ? { costAmount: new Prisma.Decimal(formData.costAmount) } : {}),
        ...(formData.date ? { date: parseFinanceActionDate(formData.date) } : {}),
      },
    });

    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");
    if (formData.teacherId) safeRevalidatePath(`/list/teachers/${formData.teacherId}`);
    return {
      success: true,
      error: false,
      message: "تم تحديث تكلفة النسخ بنجاح",
      data: charge,
    };
  } catch (error: any) {
    console.error("Error in updatePhotocopyChargeAction:", error);
    return { success: false, error: true, message: error.message || "فشل تحديث تكلفة النسخ" };
  }
}

export async function deletePhotocopyChargeAction(id: number) {
  try {
    const session = await getAuthSession();
    if (!session.isOwnerOrAdmin) {
      return { success: false, error: true, message: "غير مسموح بهذا الإجراء" };
    }

    const charge = await prisma.photocopyCharge.delete({
      where: { id },
    });

    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");
    if (charge.teacherId) safeRevalidatePath(`/list/teachers/${charge.teacherId}`);
    return {
      success: true,
      error: false,
      message: "تم حذف تكلفة النسخ بنجاح",
    };
  } catch (error: any) {
    console.error("Error in deletePhotocopyChargeAction:", error);
    return { success: false, error: true, message: error.message || "فشل حذف تكلفة النسخ" };
  }
}

/**
 * Record a Salary Advance for a teacher.
 * Auto-deducted from next payslip's net amount.
 */
export async function recordSalaryAdvanceAction(formData: {
  personId: string;
  amount: number;
  date?: string | Date;
  remarque?: string | null;
  fundingSource?: string | null;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwnerOrAdmin) {
      return { success: false, error: true, message: "غير مسموح بهذا الإجراء" };
    }

    const advanceDate = parseFinanceActionDate(formData.date);
    const fundingSource = normalizeOutcomeFundingSource(formData.fundingSource);
    const amountNum = Number(formData.amount);

    const advance = await prisma.$transaction(async (tx) => {
      const teacher = await tx.teacher.findUnique({
        where: { id: formData.personId },
        select: { name: true },
      });
      const cnTxId = await syncOutcomeWithCaisseNoire(tx, {
        fundingSource,
        isDisbursed: true,
        amount: amountNum,
        description: `[Avance Enseignant] ${teacher?.name || formData.personId}${formData.remarque ? ` — ${formData.remarque.trim()}` : ""}`,
        date: advanceDate,
        recordedBy: session.userId || "admin",
      });

      return tx.salaryAdvance.create({
        data: {
          personId: formData.personId,
          amount: new Prisma.Decimal(amountNum),
          date: advanceDate,
          remarque: formData.remarque?.trim() || null,
          fundingSource,
          caisseNoireTxId: cnTxId,
        },
      });
    });

    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");
    safeRevalidatePath(`/list/teachers/${formData.personId}`);
    safeRevalidatePath("/list/teachers");
    return {
      success: true,
      error: false,
      message: `تم تسجيل التسبيق المالي (${formData.amount} دج) بنجاح`,
      data: serializeForClient(advance),
    };
  } catch (error: any) {
    console.error("Error in recordSalaryAdvanceAction:", error);
    return { success: false, error: true, message: error.message || "فشل تسجيل التسبيق" };
  }
}

export async function updateSalaryAdvanceAction(
  id: number,
  formData: {
    personId?: string;
    amount?: number;
    date?: string | Date;
    remarque?: string | null;
    fundingSource?: string | null;
  }
) {
  try {
    const session = await getAuthSession();
    if (!session.isOwnerOrAdmin) {
      return { success: false, error: true, message: "غير مسموح بهذا الإجراء" };
    }

    const existing = await prisma.salaryAdvance.findUnique({ where: { id } });
    if (!existing) {
      return { success: false, error: true, message: "التسبيق غير موجود" };
    }

    const nextPersonId = formData.personId || existing.personId;
    const nextAmount = formData.amount !== undefined ? Number(formData.amount) : Number(existing.amount);
    const nextDate = formData.date ? parseFinanceActionDate(formData.date) : existing.date;
    const nextRemarque = formData.remarque !== undefined ? formData.remarque?.trim() || null : existing.remarque;
    const nextFundingSource =
      formData.fundingSource !== undefined
        ? normalizeOutcomeFundingSource(formData.fundingSource)
        : normalizeOutcomeFundingSource((existing as any).fundingSource);

    const advance = await prisma.$transaction(async (tx) => {
      const teacher = await tx.teacher.findUnique({
        where: { id: nextPersonId },
        select: { name: true },
      });
      const cnTxId = await syncOutcomeWithCaisseNoire(tx, {
        existingTxId: (existing as any).caisseNoireTxId,
        fundingSource: nextFundingSource,
        isDisbursed: true,
        amount: nextAmount,
        description: `[Avance Enseignant] ${teacher?.name || nextPersonId}${nextRemarque ? ` — ${nextRemarque}` : ""}`,
        date: nextDate,
        recordedBy: session.userId || "admin",
      });

      return tx.salaryAdvance.update({
        where: { id },
        data: {
          personId: nextPersonId,
          amount: new Prisma.Decimal(nextAmount),
          date: nextDate,
          remarque: nextRemarque,
          fundingSource: nextFundingSource,
          caisseNoireTxId: cnTxId,
        },
      });
    });

    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");
    if (nextPersonId) {
      safeRevalidatePath(`/list/teachers/${nextPersonId}`);
    }
    safeRevalidatePath("/list/teachers");
    return {
      success: true,
      error: false,
      message: "تم تحديث التسبيق المالي بنجاح",
      data: serializeForClient(advance),
    };
  } catch (error: any) {
    console.error("Error in updateSalaryAdvanceAction:", error);
    return { success: false, error: true, message: error.message || "فشل تحديث التسبيق" };
  }
}

export async function deleteSalaryAdvanceAction(id: number) {
  try {
    const session = await getAuthSession();
    if (!session.isOwnerOrAdmin) {
      return { success: false, error: true, message: "غير مسموح بهذا الإجراء" };
    }

    const existing = await prisma.salaryAdvance.findUnique({ where: { id } });

    await prisma.$transaction(async (tx) => {
      if (existing) {
        await cleanupCaisseNoireLinks(tx, [(existing as any).caisseNoireTxId]);
      }
      await tx.salaryAdvance.delete({
        where: { id },
      });
    });

    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");
    if (existing?.personId) {
      safeRevalidatePath(`/list/teachers/${existing.personId}`);
    }
    safeRevalidatePath("/list/teachers");
    return {
      success: true,
      error: false,
      message: "تم حذف التسبيق المالي بنجاح",
    };
  } catch (error: any) {
    console.error("Error in deleteSalaryAdvanceAction:", error);
    return { success: false, error: true, message: error.message || "فشل حذف التسبيق" };
  }
}

/**
 * Generate a new PayrollRun for a specified period.
 */
export async function generatePayrollRunAction(formData: {
  periodStart: string | Date;
  periodEnd: string | Date;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwnerOrAdmin) {
      return { success: false, error: true, message: "غير مسموح بهذا الإجراء" };
    }

    const run = await generatePayrollRun(formData.periodStart, formData.periodEnd);

    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");
    return {
      success: true,
      error: false,
      message: `تم إنشاء دورة الرواتب #${run.id} وحساب قسائم الرواتب الموحدة بنجاح`,
      runId: run.id,
    };
  } catch (error: any) {
    console.error("Error in generatePayrollRunAction:", error);
    return { success: false, error: true, message: error.message || "فشل إنشاء دورة الرواتب" };
  }
}

export async function calculateIndividualTeacherPayrollAction(formData: {
  teacherId: string;
  startDate: string;
  endDate: string;
  groupFilter?: "all" | "normal" | "formation";
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner && !session.can("manage", "payroll")) {
      return { success: false, error: true, message: "غير مسموح بهذا الإجراء" };
    }
    const { calculateTeacherPayroll, getTeacherThreeMonthSalaryGrowth } = await import("./payroll");
    const scope = formData.groupFilter || "all";
    const [payroll, salaryHistory] = await Promise.all([
      calculateTeacherPayroll(
        formData.teacherId,
        new Date(formData.startDate),
        new Date(formData.endDate),
        scope
      ),
      getTeacherThreeMonthSalaryGrowth({
        teacherId: formData.teacherId,
        referenceDate: formData.endDate,
        groupFilter: scope,
      }),
    ]);
    return {
      success: true,
      error: false,
      payroll: serializeForClient(payroll),
      salaryHistory: serializeForClient(salaryHistory),
    };
  } catch (error: any) {
    console.error("Error in calculateIndividualTeacherPayrollAction:", error);
    return { success: false, error: true, message: error.message || "فشل حساب مستحقات الأستاذ" };
  }
}

export async function getTeacherSalaryGrowthAction(params: {
  teacherId: string;
  periodStart?: string | Date;
  periodEnd: string | Date;
  groupFilter?: "all" | "normal" | "formation";
  currentGrossAmount?: number;
  currentNetAmount?: number;
  currentSessionsCount?: number;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner && !session.can("view", "finance") && !session.can("manage", "payroll")) {
      return { success: false, error: true, message: "Accès non autorisé." };
    }
    const { getTeacherThreeMonthSalaryGrowth } = await import("./payroll");
    const salaryHistory = await getTeacherThreeMonthSalaryGrowth({
      teacherId: params.teacherId,
      referenceDate: params.periodEnd,
      groupFilter: params.groupFilter || "all",
      currentPeriodOverride:
        params.currentGrossAmount !== undefined && params.currentNetAmount !== undefined
          ? {
              periodStart: params.periodStart,
              periodEnd: params.periodEnd,
              grossAmount: params.currentGrossAmount,
              netAmount: params.currentNetAmount,
              sessionsCount: params.currentSessionsCount,
            }
          : undefined,
    });
    return {
      success: true,
      error: false,
      salaryHistory: serializeForClient(salaryHistory),
    };
  } catch (error: any) {
    console.error("Error in getTeacherSalaryGrowthAction:", error);
    return {
      success: false,
      error: true,
      message: error.message || "Erreur lors du calcul de l'évolution salariale",
    };
  }
}

export async function generateIndividualTeacherPayrollAction(formData: {
  teacherId: string;
  startDate: string;
  endDate: string;
  groupFilter?: "all" | "normal" | "formation";
  bonus?: number;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner && !session.can("manage", "payroll")) {
      return { success: false, error: true, message: "غير مسموح بهذا الإجراء" };
    }
    const run = await generatePayrollRun(
      formData.startDate,
      formData.endDate,
      formData.teacherId,
      formData.groupFilter || "all",
      formData.bonus ?? 0
    );
    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");
    return { success: true, error: false, payrollRunId: run.id };
  } catch (error: any) {
    console.error("Error in generateIndividualTeacherPayrollAction:", error);
    return { success: false, error: true, message: error.message || "فشل حفظ دورة الرواتب" };
  }
}

/**
 * Fetches the 5-column consolidating report for a single teacher payslip (Owner only).
 * Columns: Teacher Name, Group Name, Payable Lessons, Teacher Cut, School Cut.
 */
export async function getTeacherPayslipConsolidatedReportAction(payslipId: number) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Accès réservé exclusivement au propriétaire." };
    }

    const payslip = await prisma.payslip.findUnique({
      where: { id: payslipId },
      include: {
        PayrollRun: true,
        PayslipBranchLine: {
          include: { Branch: true },
        },
      },
    });

    if (!payslip) {
      return { success: false, error: true, message: "Fiche de paie introuvable." };
    }

    const teacher = await prisma.teacher.findUnique({
      where: { id: payslip.personId },
      select: { id: true, name: true, phone: true },
    });

    const teacherName = teacher?.name || payslip.personId;
    let groups: Array<{
      teacherName: string;
      groupName: string;
      branchName?: string;
      payableLessons: number;
      teacherCut: number;
      schoolCut: number;
      totalTuition: number;
    }> = [];

    try {
      const { calculateTeacherPayroll } = await import("./payroll");
      const calc = await calculateTeacherPayroll(
        payslip.personId,
        payslip.PayrollRun.periodStart,
        payslip.PayrollRun.periodEnd
      );

      groups = (calc?.groupBreakdown || []).map((g) => ({
        teacherName,
        groupName: g.className,
        branchName: g.branchName,
        payableLessons: Number(g.payableLessonsCount || 0),
        teacherCut: Number(g.amount || 0),
        schoolCut: Number(g.schoolAmount || 0),
        totalTuition: Number(g.tuitionGross || 0),
      }));
    } catch (calcError) {
      console.warn(`[Consolidated Report] calculateTeacherPayroll skipped for ${payslip.personId}:`, calcError);
    }

    if (groups.length === 0 && payslip.PayslipBranchLine && payslip.PayslipBranchLine.length > 0) {
      groups = payslip.PayslipBranchLine.map((bl) => ({
        teacherName,
        groupName: "Séances consolidées",
        branchName: bl.Branch?.name || `Siège #${bl.branchId}`,
        payableLessons: Number(bl.sessionsCount || 0),
        teacherCut: Number(bl.amount || 0),
        schoolCut: 0,
        totalTuition: 0,
      }));
    }

    const totalPayableLessons = groups.reduce((sum, g) => sum + g.payableLessons, 0) || Number(payslip.sessionsCount || 0);
    const totalTeacherCut = Number(payslip.grossAmount);
    const totalSchoolCut = groups.reduce((sum, g) => sum + g.schoolCut, 0);
    const bonus = Number((payslip as any).bonus || 0);
    const advances = Number(payslip.advances);
    const photocopy = Number(payslip.photocopyDeductions);
    const netTeacherPayout = Number(payslip.netAmount);
    const netSchoolRevenue = totalSchoolCut + photocopy;

    const salaryAdvancesList = await prisma.salaryAdvance.findMany({
      where: {
        personId: payslip.personId,
        date: {
          gte: payslip.PayrollRun.periodStart,
          lte: payslip.PayrollRun.periodEnd,
        },
      },
      orderBy: { date: "asc" },
    });

    const data = {
      id: payslip.id,
      periodStart: payslip.PayrollRun.periodStart.toISOString(),
      periodEnd: payslip.PayrollRun.periodEnd.toISOString(),
      status: payslip.PayrollRun.status,
      teacher: {
        id: payslip.personId,
        name: teacherName,
        phone: teacher?.phone || null,
      },
      groups,
      totalPayableLessons,
      totalTeacherCut,
      totalSchoolCut,
      bonus,
      salaryAdvances: advances,
      salaryAdvanceDetails: salaryAdvancesList.map((a) => ({
        amount: Number(a.amount),
        date: a.date.toISOString(),
        remarque: a.remarque || null,
      })),
      photocopyDeductions: photocopy,
      netTeacherPayout,
      netSchoolRevenue,
      generatedAt: new Date().toISOString(),
    };

    return { success: true, error: false, data: serializeForClient(data) };
  } catch (error: any) {
    console.error("Error in getTeacherPayslipConsolidatedReportAction:", error);
    return { success: false, error: true, message: error.message || "Erreur lors de la génération du rapport consolidé" };
  }
}

/**
 * Accumulates all generated teachers payslips into one fully detailed finance report for the owner.
 */
export async function getMasterAccumulatedPayrollReportAction(filters?: {
  periodStart?: string;
  periodEnd?: string;
  payslipIds?: number[];
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Accès réservé exclusivement au propriétaire." };
    }

    if (filters?.payslipIds && filters.payslipIds.length === 0) {
      return {
        success: true,
        error: false,
        data: {
          periodStart: filters?.periodStart,
          periodEnd: filters?.periodEnd,
          generatedAt: new Date().toISOString(),
          teachersCount: 0,
          totalLessons: 0,
          totalTeacherGross: 0,
          totalAdvances: 0,
          totalPhotocopy: 0,
          totalTeacherNet: 0,
          totalSchoolGross: 0,
          totalSchoolNet: 0,
          teachers: [],
        },
      };
    }

    const whereClause: any = {
      personType: "TEACHER",
    };

    if (filters?.payslipIds && filters.payslipIds.length > 0) {
      whereClause.id = { in: filters.payslipIds };
    } else if (filters?.periodStart || filters?.periodEnd) {
      // Match payslips whose run period overlaps [filters.periodStart, filters.periodEnd]
      const payrollRunFilter: any = {};
      if (filters.periodStart) {
        payrollRunFilter.periodEnd = { gte: normalizeDateToStartOfDay(filters.periodStart) };
      }
      if (filters.periodEnd) {
        payrollRunFilter.periodStart = { lte: normalizeDateToEndOfDay(filters.periodEnd) };
      }
      whereClause.PayrollRun = payrollRunFilter;
    }

    const payslips = await prisma.payslip.findMany({
      where: whereClause,
      include: {
        PayrollRun: true,
        PayslipBranchLine: {
          include: { Branch: true },
        },
      },
      orderBy: { id: "desc" },
      take: 500,
    });

    if (payslips.length === 0) {
      return {
        success: true,
        error: false,
        data: {
          periodStart: filters?.periodStart,
          periodEnd: filters?.periodEnd,
          generatedAt: new Date().toISOString(),
          teachersCount: 0,
          totalLessons: 0,
          totalTeacherGross: 0,
          totalAdvances: 0,
          totalPhotocopy: 0,
          totalTeacherNet: 0,
          totalSchoolGross: 0,
          totalSchoolNet: 0,
          teachers: [],
        },
      };
    }

    const teacherIds = Array.from(new Set(payslips.map((p) => p.personId)));
    const teachersList = await prisma.teacher.findMany({
      where: { id: { in: teacherIds } },
      select: { id: true, name: true, phone: true },
    });
    const teacherMap = new Map(teachersList.map((t) => [t.id, t]));

    const { calculateTeachersPayrollBatch } = await import("./payroll");

    let calcResults: Array<Awaited<ReturnType<typeof calculateTeachersPayrollBatch>>[number]> = [];
    try {
      calcResults = await calculateTeachersPayrollBatch(
        payslips.map((p) => ({
          teacherId: p.personId,
          startDate: p.PayrollRun.periodStart,
          endDate: p.PayrollRun.periodEnd,
        }))
      );
    } catch (calcError) {
      console.warn("[Master Report] calculateTeachersPayrollBatch failed:", calcError);
    }

    const teacherItems = payslips.map((p, currentIdx) => {
      const teacher = teacherMap.get(p.personId);
      const teacherName = teacher?.name || p.personId;
      const calc = calcResults[currentIdx] ?? null;

      let groups: Array<{
        teacherName: string;
        groupName: string;
        branchName?: string;
        payableLessons: number;
        teacherCut: number;
        schoolCut: number;
      }> = (calc?.groupBreakdown || []).map((g) => ({
        teacherName,
        groupName: g.className,
        branchName: g.branchName,
        payableLessons: Number(g.payableLessonsCount || 0),
        teacherCut: Number(g.amount || 0),
        schoolCut: Number(g.schoolAmount || 0),
      }));

      if (groups.length === 0 && p.PayslipBranchLine && p.PayslipBranchLine.length > 0) {
        groups = p.PayslipBranchLine.map((bl) => ({
          teacherName,
          groupName: "Séances consolidées",
          branchName: bl.Branch?.name || `Siège #${bl.branchId}`,
          payableLessons: Number(bl.sessionsCount || 0),
          teacherCut: Number(bl.amount || 0),
          schoolCut: 0,
        }));
      }

      const totalLessons = groups.reduce((s, g) => s + g.payableLessons, 0) || Number(p.sessionsCount || 0);
      const grossTeacherCut = Number(p.grossAmount);
      const bonus = Number((p as any).bonus || 0);
      const advances = Number(p.advances);
      const photocopyDeductions = Number(p.photocopyDeductions);
      const netTeacherCut = Number(p.netAmount);
      const totalSchoolCut = groups.reduce((s, g) => s + g.schoolCut, 0);

      return {
        teacherId: p.personId,
        teacherName,
        phone: teacher?.phone || null,
        payslipId: p.id,
        periodStart: p.PayrollRun.periodStart.toISOString(),
        periodEnd: p.PayrollRun.periodEnd.toISOString(),
        groups,
        totalLessons,
        grossTeacherCut,
        bonus,
        advances,
        photocopyDeductions,
        netTeacherCut,
        totalSchoolCut,
      };
    });

    const totalLessons = teacherItems.reduce((sum, t) => sum + t.totalLessons, 0);
    const totalTeacherGross = teacherItems.reduce((sum, t) => sum + t.grossTeacherCut, 0);
    const totalAdvances = teacherItems.reduce((sum, t) => sum + t.advances, 0);
    const totalPhotocopy = teacherItems.reduce((sum, t) => sum + t.photocopyDeductions, 0);
    const totalTeacherNet = teacherItems.reduce((sum, t) => sum + t.netTeacherCut, 0);
    const totalSchoolGross = teacherItems.reduce((sum, t) => sum + t.totalSchoolCut, 0);
    const totalSchoolNet = totalSchoolGross + totalPhotocopy;

    const minPeriodStart = payslips.reduce(
      (min, p) => (p.PayrollRun.periodStart < min ? p.PayrollRun.periodStart : min),
      payslips[0].PayrollRun.periodStart
    );
    const maxPeriodEnd = payslips.reduce(
      (max, p) => (p.PayrollRun.periodEnd > max ? p.PayrollRun.periodEnd : max),
      payslips[0].PayrollRun.periodEnd
    );

    const data = {
      periodStart: filters?.periodStart || minPeriodStart.toISOString(),
      periodEnd: filters?.periodEnd || maxPeriodEnd.toISOString(),
      generatedAt: new Date().toISOString(),
      teachersCount: teacherItems.length,
      totalLessons,
      totalTeacherGross,
      totalAdvances,
      totalPhotocopy,
      totalTeacherNet,
      totalSchoolGross,
      totalSchoolNet,
      teachers: teacherItems,
    };

    return { success: true, error: false, data: serializeForClient(data) };
  } catch (error: any) {
    console.error("Error in getMasterAccumulatedPayrollReportAction:", error);
    return { success: false, error: true, message: error.message || "Erreur lors de la génération du rapport cumulé" };
  }
}

/**
 * Update the status of a PayrollRun (DRAFT | VALIDATED | PAID).
 */
export async function setPayrollRunStatusAction(formData: {
  payrollRunId: number;
  status: "DRAFT" | "VALIDATED" | "PAID";
  fundingSource?: string | null;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwnerOrAdmin) {
      return { success: false, error: true, message: "غير مسموح بهذا الإجراء" };
    }

    await updatePayrollRunStatus(formData.payrollRunId, formData.status, {
      fundingSource: formData.fundingSource || undefined,
      recordedBy: session.userId || "owner",
    });

    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");
    safeRevalidatePath(`/list/payroll/payslips`);
    return {
      success: true,
      error: false,
      message: `تم تحديث حالة دورة الرواتب إلى ${formData.status}`,
    };
  } catch (error: any) {
    console.error("Error in setPayrollRunStatusAction:", error);
    return { success: false, error: true, message: error.message || "فشل تحديث حالة الدورة" };
  }
}

/**
 * Confirms or unconfirms a teacher payslip (Owner only).
 * When confirmed (status = "PAID"), the payslip amount is posted to DailyLedger
 * and counts as decaissed in the school's Net Revenue.
 */
export async function confirmTeacherPayslipAction(
  payslipId: number,
  confirm: boolean = true,
  fundingSource?: string | null
) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Accès réservé exclusivement au propriétaire." };
    }

    const payslip = await prisma.payslip.findUnique({
      where: { id: payslipId },
      include: { PayrollRun: true },
    });

    if (!payslip) {
      return { success: false, error: true, message: "Fiche de paie introuvable." };
    }

    const newStatus: "PAID" | "DRAFT" = confirm ? "PAID" : "DRAFT";
    await updatePayrollRunStatus(payslip.payrollRunId, newStatus, {
      fundingSource: confirm ? normalizeOutcomeFundingSource(fundingSource) : undefined,
      targetPayslipId: payslipId,
      recordedBy: session.userId || "owner",
    });

    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");
    safeRevalidatePath(`/list/finance/payslips/${payslipId}`);

    return {
      success: true,
      error: false,
      status: newStatus,
      fundingSource: confirm ? normalizeOutcomeFundingSource(fundingSource) : undefined,
      message: confirm
        ? "Fiche de paie confirmée avec succès. Le revenu net a été actualisé."
        : "Confirmation annulée. Le revenu net a été réajusté.",
    };
  } catch (error: any) {
    console.error("Error in confirmTeacherPayslipAction:", error);
    return {
      success: false,
      error: true,
      message: error?.message || "Erreur lors de la confirmation de la fiche de paie.",
    };
  }
}

/**
 * Delete / undo a PayrollRun and its generated payslips.
 */
export async function deletePayrollRunAction(payrollRunId: number) {
  try {
    const session = await getAuthSession();
    if (!session.can("manage", "payroll") && !session.isOwner) {
      return { success: false, error: true, message: "غير مصرح لك بإلغاء دورة الرواتب." };
    }

    await deletePayrollRun(payrollRunId);

    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");
    safeRevalidatePath(`/list/payroll/payslips`);

    return {
      success: true,
      error: false,
      message: "تم إلغاء وحذف دورة الرواتب بنجاح.",
    };
  } catch (error: any) {
    console.error("Error in deletePayrollRunAction:", error);
    return {
      success: false,
      error: true,
      message: error?.message || "فشل إلغاء دورة الرواتب.",
    };
  }
}

// =================================================================
// BOOK DROP & PHOTOCOPY ACTIONS (§2.5, §2.11)
// =================================================================

/**
 * Record a Book Drop for a teacher (§2.11).
 * Branch and date are captured automatically from the admin session and current date.
 * School Level is selected on creation (or existing Book chosen) — NOT individual groups.
 * Eligibility is automatically computed from Class.teacherId + Class.levelId.
 */
export async function recordBookDropAction(formData: {
  teacherId: string;
  bookId?: number;
  newBookTitle?: string;
  levelId?: number;
  quantity: number;
  branchId?: number;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwnerOrAdmin) {
      return { success: false, error: true, message: "غير مصرح لك بهذا الإجراء." };
    }

    const branchId =
      session.isOwner && formData.branchId && Number(formData.branchId) > 0
        ? Number(formData.branchId)
        : await getActiveBranchId();
    const recordedBy = session.userId || session.rawRole || "admin";
    const quantity = Number(formData.quantity);

    if (!quantity || quantity < 1) {
      return { success: false, error: true, message: "يجب إدخال كمية صحيحة أكبر من صفر." };
    }

    let targetBookId = formData.bookId ? Number(formData.bookId) : null;

    if (!targetBookId) {
      if (!formData.newBookTitle || !formData.levelId) {
        return { success: false, error: true, message: "يرجى إدخال عنوان الكتاب والمستوى الدراسي." };
      }

      // Resolve current active trimester (§7.20)
      const activeTrimester = await getActiveTrimester();
      const currentTrimesterId = activeTrimester?.id ?? null;

      const newBook = await prisma.book.create({
        data: {
          teacherId: formData.teacherId,
          levelId: Number(formData.levelId),
          title: formData.newBookTitle.trim(),
          trimesterId: currentTrimesterId,
        },
      });
      targetBookId = newBook.id;
    }

    const drop = await prisma.bookDrop.create({
      data: {
        bookId: targetBookId,
        branchId,
        quantity,
        dropDate: new Date(),
        recordedBy,
      },
      include: {
        book: {
          include: { level: true },
        },
        branch: true,
      },
    });

    if (drop.book.levelId) {
      await prisma.class.updateMany({
        where: {
          teacherId: formData.teacherId,
          levelId: drop.book.levelId,
        },
        data: {
          hasBooks: true,
        },
      });
    }

    safeRevalidatePath("/list/teachers");
    safeRevalidatePath(`/list/teachers/${formData.teacherId}`);
    safeRevalidatePath("/list/classes");
    safeRevalidatePath("/list/attendance");
    safeRevalidatePath("/list/finance");

    return {
      success: true,
      error: false,
      message: `تم تسجيل إيداع ${quantity} نسخة من كتاب "${drop.book.title}" بنجاح.`,
      data: drop,
    };
  } catch (error: any) {
    console.error("Error in recordBookDropAction:", error);
    return { success: false, error: true, message: error.message || "فشل تسجيل إيداع الكتاب." };
  }
}

/**
 * Update a Book Drop (Owner-only).
 * Allows the owner to adjust the quantity of copies dropped or reassign to another branch.
 */
export async function updateBookDropAction(formData: {
  id: number;
  teacherId: string;
  quantity: number;
  branchId?: number;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return {
        success: false,
        error: true,
        message: "Action réservée au propriétaire / هذا الإجراء متاح فقط لمالك المؤسسة.",
      };
    }

    const quantity = Number(formData.quantity);
    if (!quantity || quantity < 1) {
      return {
        success: false,
        error: true,
        message: "Veuillez entrer une quantité valide (au moins 1) / يرجى إدخال كمية صحيحة (1 على الأقل).",
      };
    }

    const existingDrop = await prisma.bookDrop.findUnique({
      where: { id: Number(formData.id) },
      include: { book: true },
    });

    if (!existingDrop) {
      return {
        success: false,
        error: true,
        message: "Dépôt de livre introuvable / سجل إيداع الكتاب غير موجود.",
      };
    }

    const updated = await prisma.bookDrop.update({
      where: { id: existingDrop.id },
      data: {
        quantity,
        ...(formData.branchId ? { branchId: Number(formData.branchId) } : {}),
      },
      include: {
        book: { include: { level: true } },
        branch: true,
      },
    });

    safeRevalidatePath("/list/teachers");
    safeRevalidatePath(`/list/teachers/${formData.teacherId}`);
    safeRevalidatePath("/list/classes");
    safeRevalidatePath("/list/attendance");
    safeRevalidatePath("/list/finance");

    return {
      success: true,
      error: false,
      message: `تم تحديث إيداع كتاب "${updated.book.title}" بنجاح (${quantity} نسخة).`,
      data: updated,
    };
  } catch (error: any) {
    console.error("Error in updateBookDropAction:", error);
    return {
      success: false,
      error: true,
      message: error?.message || "فشل تحديث إيداع الكتاب.",
    };
  }
}

/**
 * Delete a Book Drop (Owner-only).
 * Removes a book drop record and any associated copy distribution records.
 */
export async function deleteBookDropAction(formData: {
  id: number;
  teacherId: string;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return {
        success: false,
        error: true,
        message: "Action réservée au propriétaire / هذا الإجراء متاح فقط لمالك المؤسسة.",
      };
    }

    const existingDrop = await prisma.bookDrop.findUnique({
      where: { id: Number(formData.id) },
      include: { book: true, distributions: true },
    });

    if (!existingDrop) {
      return {
        success: false,
        error: true,
        message: "Dépôt de livre introuvable / سجل إيداع الكتاب غير موجود.",
      };
    }

    await prisma.$transaction(async (tx) => {
      if (existingDrop.distributions.length > 0) {
        await tx.bookCopyDistribution.deleteMany({
          where: { bookDropId: existingDrop.id },
        });
      }
      await tx.bookDrop.delete({
        where: { id: existingDrop.id },
      });
    });

    safeRevalidatePath("/list/teachers");
    safeRevalidatePath(`/list/teachers/${formData.teacherId}`);
    safeRevalidatePath("/list/classes");
    safeRevalidatePath("/list/attendance");
    safeRevalidatePath("/list/finance");

    return {
      success: true,
      error: false,
      message: `تم حذف سجل إيداع كتاب "${existingDrop.book.title}" بنجاح.`,
    };
  } catch (error: any) {
    console.error("Error in deleteBookDropAction:", error);
    return {
      success: false,
      error: true,
      message: error?.message || "فشل حذف إيداع الكتاب.",
    };
  }
}

/**
 * Record a Photocopy Charge for a teacher (§2.5).
 * Cost is auto-computed server-side from Teacher.photocopyRatePerPage and omitted for branch admins.
 */
export async function recordTeacherPhotocopyAction(formData: {
  teacherId: string;
  pages: number;
  branchId?: number;
  classId?: number | null;
}) {
  return recordPhotocopyJournalEntryAction(formData);
}

/**
 * Update an existing Photocopy Charge for a teacher.
 * Enforces branch access, same-day (Africa/Algiers) limits for branch admins,
 * PAID payroll protection, server-side cost recalculation, and AuditLog tracking.
 */
export async function updateTeacherPhotocopyAction(formData: {
  id: number;
  teacherId: string;
  pages: number;
  branchId?: number;
  classId?: number | null;
}) {
  return updatePhotocopyJournalEntryAction(formData);
}

/**
 * Delete a Photocopy Charge for a teacher.
 * Enforces branch access, same-day (Africa/Algiers) limits for branch admins,
 * PAID payroll protection, and AuditLog deletion snapshot.
 */
export async function deleteTeacherPhotocopyAction(formData: {
  id: number;
  teacherId: string;
}) {
  return deletePhotocopyJournalEntryAction({ id: formData.id });
}

/**
 * Update a teacher's individual photocopyRatePerPage (Owner-only).
 */
export async function updateTeacherPhotocopyRateAction(formData: {
  teacherId: string;
  ratePerPage: number;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / تحديد سعر النسخ متاح للمالك فقط." };
    }

    const rate = Number(formData.ratePerPage);
    if (isNaN(rate) || rate < 0) {
      return { success: false, error: true, message: "Tarif par page non valide / يرجى إدخال سعر صالح للصفحة." };
    }

    await prisma.teacher.update({
      where: { id: formData.teacherId },
      data: { photocopyRatePerPage: new Prisma.Decimal(rate) },
    });

    safeRevalidatePath("/list/teachers");
    safeRevalidatePath(`/list/teachers/${formData.teacherId}`);

    return {
      success: true,
      error: false,
      message: `Tarif de photocopie mis à jour à ${rate} DZD/page avec succès / تم تحديث سعر النسخ إلى ${rate} دج/صفحة بنجاح.`,
    };
  } catch (error: any) {
    console.error("Error in updateTeacherPhotocopyRateAction:", error);
    return { success: false, error: true, message: error.message || "Échec de mise à jour du tarif de photocopie / فشل تحديث سعر النسخ." };
  }
}

/**
 * Update a teacher's individual payroll percentage (percentageOfSessionFee) - OWNER-ONLY per §2.9.
 * Changing it immediately affects how this teacher's payroll is calculated going forward.
 */
export async function updateTeacherPayrollPercentageAction(formData: {
  teacherId: string;
  percentage: number;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return { success: false, error: true, message: "Action réservée au propriétaire / تحديد نسبة الأستاذ متاح للمالك فقط." };
    }

    const percentage = Number(formData.percentage);
    if (isNaN(percentage) || percentage < 0 || percentage > 100) {
      return { success: false, error: true, message: "Pourcentage non valide (entre 0 et 100) / يرجى إدخال نسبة مئوية صالحة بين 0 و 100." };
    }

    const teacher = await prisma.teacher.findUnique({
      where: { id: formData.teacherId },
      select: { id: true, name: true },
    });

    if (!teacher) {
      return { success: false, error: true, message: "Enseignant introuvable / لم يتم العثور على الأستاذ المطلوب." };
    }

    // Immediately save new active rate
    await prisma.teacherPayRate.create({
      data: {
        teacherId: formData.teacherId,
        percentageOfSessionFee: new Prisma.Decimal(percentage),
        effectiveFrom: new Date(),
      },
    });

    safeRevalidatePath("/list/teachers");
    safeRevalidatePath(`/list/teachers/${formData.teacherId}`);
    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");

    return {
      success: true,
      error: false,
      message: `Pourcentage de rémunération de l'enseignant ${teacher.name} mis à jour à ${percentage}% avec succès / تم تحديث نسبة أجر الأستاذ ${teacher.name} إلى ${percentage}% بنجاح.`,
    };
  } catch (error: any) {
    console.error("Error in updateTeacherPayrollPercentageAction:", error);
    return { success: false, error: true, message: error.message || "Échec de mise à jour de la rémunération / فشل تحديث نسبة الأستاذ." };
  }
}

/**
 * Update or reset a teacher's group-specific payroll percentage - OWNER-ONLY.
 * If percentage is provided (number), upserts the TeacherClassRate record.
 * If percentage is null or undefined, deletes the override so the group falls back to the teacher's overall rate.
 */
export async function updateTeacherGroupPercentageAction(data: {
  teacherId: string;
  classId: number;
  percentage: number | null;
}) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return {
        success: false,
        error: true,
        message: "Action réservée au propriétaire / تحديد نسبة الفوج متاح للمالك فقط.",
      };
    }

    const { teacherId, classId, percentage } = data;

    const teacher = await prisma.teacher.findUnique({
      where: { id: teacherId },
      select: { id: true, name: true },
    });
    if (!teacher) {
      return { success: false, error: true, message: "Enseignant introuvable / لم يتم العثور على الأستاذ المطلوب." };
    }

    const classGroup = await prisma.class.findUnique({
      where: { id: classId },
      select: { id: true, name: true },
    });
    if (!classGroup) {
      return { success: false, error: true, message: "Groupe introuvable / لم يتم العثور على الفوج المطلوب." };
    }

    if (percentage === null || percentage === undefined) {
      // Revert to global percentage: remove custom group override if exists
      await prisma.teacherClassRate.deleteMany({
        where: { teacherId, classId },
      });

      safeRevalidatePath("/list/teachers");
      safeRevalidatePath(`/list/teachers/${teacherId}`);
      safeRevalidatePath("/list/payroll");
      safeRevalidatePath("/list/finance");

      return {
        success: true,
        error: false,
        message: `Le groupe "${classGroup.name}" utilise désormais le pourcentage global de l'enseignant / تم إعادة ضبط الفوج "${classGroup.name}" إلى النسبة العامة بنجاح.`,
      };
    }

    const pctNum = Number(percentage);
    if (isNaN(pctNum) || pctNum < 0 || pctNum > 100) {
      return {
        success: false,
        error: true,
        message: "Pourcentage non valide (entre 0 et 100) / يرجى إدخال نسبة مئوية صالحة بين 0 و 100.",
      };
    }

    await prisma.teacherClassRate.upsert({
      where: {
        teacherId_classId: { teacherId, classId },
      },
      create: {
        teacherId,
        classId,
        percentage: new Prisma.Decimal(pctNum),
      },
      update: {
        percentage: new Prisma.Decimal(pctNum),
      },
    });

    safeRevalidatePath("/list/teachers");
    safeRevalidatePath(`/list/teachers/${teacherId}`);
    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");

    return {
      success: true,
      error: false,
      message: `Pourcentage du groupe "${classGroup.name}" fixé à ${pctNum}% avec succès / تم تحديد نسبة الفوج "${classGroup.name}" بـ ${pctNum}% بنجاح.`,
    };
  } catch (error: any) {
    console.error("Error in updateTeacherGroupPercentageAction:", error);
    return {
      success: false,
      error: true,
      message: error.message || "Échec de mise à jour du pourcentage du groupe / فشل تحديث نسبة الفوج.",
    };
  }
}

/**
 * Reset all group overrides for a teacher back to the overall default - OWNER-ONLY.
 */
export async function resetAllTeacherGroupPercentagesAction(teacherId: string) {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return {
        success: false,
        error: true,
        message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط.",
      };
    }

    await prisma.teacherClassRate.deleteMany({
      where: { teacherId },
    });

    safeRevalidatePath("/list/teachers");
    safeRevalidatePath(`/list/teachers/${teacherId}`);
    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/list/finance");

    return {
      success: true,
      error: false,
      message: "Toutes les dérogations de groupes ont été réinitialisées au taux global / تم إعادة ضبط جميع الأفواج إلى النسبة العامة.",
    };
  } catch (error: any) {
    console.error("Error in resetAllTeacherGroupPercentagesAction:", error);
    return {
      success: false,
      error: true,
      message: error.message || "Échec de réinitialisation / فشل إعادة الضبط.",
    };
  }
}

// =================================================================
// MISSING MONEY ("MANQUE") ACTIONS (§7.11)
// =================================================================

export async function declareMissingMoneyAction(data: {
  branchId: number;
  amount: number;
  reason?: string;
  date?: string | Date;
}): Promise<{ success: boolean; error: boolean; message: string }> {
  try {
    const session = await getAuthSession();

    if (!session.isOwner && !session.isBranchAdmin) {
      return {
        success: false,
        error: true,
        message: "Accès non autorisé / غير مصرح بالعملية",
      };
    }

    const branchId = Number(data.branchId);
    if (isNaN(branchId)) {
      return {
        success: false,
        error: true,
        message: "Identifiant de branche invalide / معرف الفرع غير صالح",
      };
    }

    // Branch admins can strictly declare only for their own branch
    if (session.isBranchAdmin && !session.isOwner) {
      const userBranchId = session.branchIds[0];
      if (userBranchId !== branchId) {
        return {
          success: false,
          error: true,
          message: "Vous ne pouvez déclarer un manque que pour votre propre branche / يمكنك التصريح فقط لفرعك التابع له",
        };
      }
    }

    const amount = Number(data.amount);
    if (isNaN(amount) || amount <= 0) {
      return {
        success: false,
        error: true,
        message: "Veuillez saisir un montant manquant supérieur à 0 / يرجى إدخال مبلغ عجز أكبر من الصفر",
      };
    }

    let recordDate = normalizeDateToStartOfDay(new Date());

    if (data.date) {
      if (!session.isOwner) {
        return {
          success: false,
          error: true,
          message: "Seul le propriétaire peut déclarer un manque pour une date spécifique / هذا الإجراء متاح لمالك المؤسسة فقط",
        };
      }
      const parsedDate = new Date(data.date);
      if (isNaN(parsedDate.getTime())) {
        return {
          success: false,
          error: true,
          message: "Date invalide / تاريخ غير صالح",
        };
      }
      recordDate = normalizeDateToStartOfDay(data.date);
    }

    await prisma.missingMoney.create({
      data: {
        branchId,
        date: recordDate,
        amount: new Prisma.Decimal(amount),
        reason: data.reason?.trim() || null,
        declaredBy: session.userId || session.rawRole || "admin",
        status: "PENDING",
      },
    });

    await revalidateFinancialRoutes({ branchId });

    return {
      success: true,
      error: false,
      message: "Déclaration de manque enregistrée avec succès. En attente de confirmation par le propriétaire. / تم تسجيل عجز الصندوق بنجاح. في انتظار تأكيد المالك.",
    };
  } catch (err: any) {
    console.error("declareMissingMoneyAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Erreur lors de l'enregistrement / حدث خطأ أثناء التسجيل",
    };
  }
}

export async function updateMissingMoneyAction(
  id: number,
  data: {
    amount: number;
    reason?: string | null;
    date?: string | Date;
    branchId?: number;
  }
): Promise<{ success: boolean; error: boolean; message: string }> {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return {
        success: false,
        error: true,
        message: "Seul le propriétaire peut modifier un manque de caisse / هذا الإجراء متاح لمالك المؤسسة فقط",
      };
    }

    const existing = await prisma.missingMoney.findUnique({ where: { id } });
    if (!existing) {
      return {
        success: false,
        error: true,
        message: "Enregistrement de manque introuvable / لم يتم العثور على سجل العجز",
      };
    }

    const amount = Number(data.amount);
    if (isNaN(amount) || amount <= 0) {
      return {
        success: false,
        error: true,
        message: "Veuillez saisir un montant manquant supérieur à 0 / يرجى إدخال مبلغ أكبر من الصفر",
      };
    }

    let recordDate = existing.date;
    if (data.date) {
      const parsed = new Date(data.date);
      if (isNaN(parsed.getTime())) {
        return { success: false, error: true, message: "Date invalide / تاريخ غير صالح" };
      }
      recordDate = normalizeDateToStartOfDay(data.date);
    }

    const targetBranchId = data.branchId ? Number(data.branchId) : existing.branchId;
    if (isNaN(targetBranchId) || targetBranchId <= 0) {
      return { success: false, error: true, message: "Identifiant de branche invalide" };
    }

    await prisma.missingMoney.update({
      where: { id },
      data: {
        branchId: targetBranchId,
        amount: new Prisma.Decimal(amount),
        reason: data.reason !== undefined ? (data.reason?.trim() || null) : existing.reason,
        date: recordDate,
      },
    });

    await revalidateFinancialRoutes({ branchId: existing.branchId });
    if (targetBranchId !== existing.branchId) {
      await revalidateFinancialRoutes({ branchId: targetBranchId });
    }

    return {
      success: true,
      error: false,
      message: "Manque mis à jour avec succès / تم تحديث سجل العجز بنجاح",
    };
  } catch (err: any) {
    console.error("updateMissingMoneyAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Erreur lors de la modification / حدث خطأ أثناء التعديل",
    };
  }
}

export async function confirmMissingMoneyAction(id: number): Promise<{
  success: boolean;
  error: boolean;
  message: string;
}> {
  try {
    const session = await getAuthSession();

    if (!session.isOwner) {
      return {
        success: false,
        error: true,
        message: "Seul le propriétaire peut confirmer un manque de caisse / هذا الإجراء متاح لمالك المؤسسة فقط",
      };
    }

    const missingRecord = await prisma.missingMoney.findUnique({
      where: { id },
    });

    if (!missingRecord) {
      return {
        success: false,
        error: true,
        message: "Enregistrement de manque introuvable / لم يتم العثور على سجل العجز",
      };
    }

    await prisma.missingMoney.update({
      where: { id },
      data: {
        status: "CONFIRMED",
        confirmedBy: session.userId || "owner",
        confirmedAt: new Date(),
      },
    });

    await revalidateFinancialRoutes({ branchId: missingRecord.branchId });

    return {
      success: true,
      error: false,
      message: "Manque de caisse confirmé avec succès et déduit du revenu net. / تم تأكيد عجز الصندوق وخصمه من صافي المداخيل.",
    };
  } catch (err: any) {
    console.error("confirmMissingMoneyAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Erreur lors de la confirmation / حدث خطأ أثناء التأكيد",
    };
  }
}

export async function rejectMissingMoneyAction(id: number): Promise<{
  success: boolean;
  error: boolean;
  message: string;
}> {
  try {
    const session = await getAuthSession();

    if (!session.isOwner) {
      return {
        success: false,
        error: true,
        message: "Seul le propriétaire peut rejeter un manque de caisse / هذا الإجراء متاح لمالك المؤسسة فقط",
      };
    }

    const rejected = await prisma.missingMoney.update({
      where: { id },
      data: {
        status: "REJECTED",
        confirmedBy: session.userId || "owner",
        confirmedAt: new Date(),
      },
    });

    await revalidateFinancialRoutes({ branchId: rejected.branchId });

    return {
      success: true,
      error: false,
      message: "Déclaration de manque rejetée / تم رفض تصريح عجز الصندوق",
    };
  } catch (err: any) {
    console.error("rejectMissingMoneyAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Erreur lors du rejet / حدث خطأ أثناء الرفض",
    };
  }
}

export async function resetMissingMoneyAction(id: number): Promise<{
  success: boolean;
  error: boolean;
  message: string;
}> {
  try {
    const session = await getAuthSession();

    if (!session.isOwner) {
      return {
        success: false,
        error: true,
        message: "Seul le propriétaire peut modifier la confirmation / هذا الإجراء متاح لمالك المؤسسة فقط",
      };
    }

    const reset = await prisma.missingMoney.update({
      where: { id },
      data: {
        status: "PENDING",
        confirmedBy: null,
        confirmedAt: null,
      },
    });

    await revalidateFinancialRoutes({ branchId: reset.branchId });

    return {
      success: true,
      error: false,
      message: "Confirmation réinitialisée (remise en attente) / تمت إعادة الحالة إلى قيد الانتظار",
    };
  } catch (err: any) {
    console.error("resetMissingMoneyAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Erreur lors de la réinitialisation / حدث خطأ أثناء التحديث",
    };
  }
}

export async function declareSurplusMoneyAction(data: {
  branchId: number;
  amount: number;
  reason?: string;
  date?: string | Date;
}): Promise<{ success: boolean; error: boolean; message: string }> {
  try {
    const session = await getAuthSession();

    if (!session.isOwner && !session.isBranchAdmin) {
      return {
        success: false,
        error: true,
        message: "Accès non autorisé / غير مصرح بالعملية",
      };
    }

    const branchId = Number(data.branchId);
    if (isNaN(branchId)) {
      return {
        success: false,
        error: true,
        message: "Identifiant de branche invalide / معرف الفرع غير صالح",
      };
    }

    // Branch admins can strictly declare only for their own branch
    if (session.isBranchAdmin && !session.isOwner) {
      const userBranchId = session.branchIds[0];
      if (userBranchId !== branchId) {
        return {
          success: false,
          error: true,
          message: "Vous ne pouvez déclarer un surplus que pour votre propre branche / يمكنك التصريح فقط لفرعك التابع له",
        };
      }
    }

    const amount = Number(data.amount);
    if (isNaN(amount) || amount <= 0) {
      return {
        success: false,
        error: true,
        message: "Veuillez saisir un montant de surplus supérieur à 0 / يرجى إدخال مبلغ فائض أكبر من الصفر",
      };
    }

    let recordDate = normalizeDateToStartOfDay(new Date());

    if (data.date) {
      if (!session.isOwner) {
        return {
          success: false,
          error: true,
          message: "Seul le propriétaire peut déclarer un surplus pour une date spécifique / هذا الإجراء متاح لمالك المؤسسة فقط",
        };
      }
      const parsedDate = new Date(data.date);
      if (isNaN(parsedDate.getTime())) {
        return {
          success: false,
          error: true,
          message: "Date invalide / تاريخ غير صالح",
        };
      }
      recordDate = normalizeDateToStartOfDay(data.date);
    }

    await prisma.surplusMoney.create({
      data: {
        branchId,
        date: recordDate,
        amount: new Prisma.Decimal(amount),
        reason: data.reason?.trim() || null,
        declaredBy: session.userId || session.rawRole || "admin",
        status: "PENDING",
      },
    });

    await revalidateFinancialRoutes({ branchId });

    return {
      success: true,
      error: false,
      message: "Déclaration de surplus enregistrée avec succès. En attente de confirmation par le propriétaire. / تم تسجيل فائض الصندوق بنجاح. في انتظار تأكيد المالك.",
    };
  } catch (err: any) {
    console.error("declareSurplusMoneyAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Erreur lors de l'enregistrement / حدث خطأ أثناء التسجيل",
    };
  }
}

export async function updateSurplusMoneyAction(
  id: number,
  data: {
    amount: number;
    reason?: string | null;
    date?: string | Date;
    branchId?: number;
  }
): Promise<{ success: boolean; error: boolean; message: string }> {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return {
        success: false,
        error: true,
        message: "Seul le propriétaire peut modifier un surplus de caisse / هذا الإجراء متاح لمالك المؤسسة فقط",
      };
    }

    const existing = await prisma.surplusMoney.findUnique({ where: { id } });
    if (!existing) {
      return {
        success: false,
        error: true,
        message: "Enregistrement de surplus introuvable / لم يتم العثور على سجل الفائض",
      };
    }

    const amount = Number(data.amount);
    if (isNaN(amount) || amount <= 0) {
      return {
        success: false,
        error: true,
        message: "Veuillez saisir un montant de surplus supérieur à 0 / يرجى إدخال مبلغ أكبر من الصفر",
      };
    }

    let recordDate = existing.date;
    if (data.date) {
      const parsed = new Date(data.date);
      if (isNaN(parsed.getTime())) {
        return { success: false, error: true, message: "Date invalide / تاريخ غير صالح" };
      }
      recordDate = normalizeDateToStartOfDay(data.date);
    }

    const targetBranchId = data.branchId ? Number(data.branchId) : existing.branchId;
    if (isNaN(targetBranchId) || targetBranchId <= 0) {
      return { success: false, error: true, message: "Identifiant de branche invalide" };
    }

    await prisma.surplusMoney.update({
      where: { id },
      data: {
        branchId: targetBranchId,
        amount: new Prisma.Decimal(amount),
        reason: data.reason !== undefined ? (data.reason?.trim() || null) : existing.reason,
        date: recordDate,
      },
    });

    await revalidateFinancialRoutes({ branchId: existing.branchId });
    if (targetBranchId !== existing.branchId) {
      await revalidateFinancialRoutes({ branchId: targetBranchId });
    }

    return {
      success: true,
      error: false,
      message: "Surplus mis à jour avec succès / تم تحديث سجل الفائض بنجاح",
    };
  } catch (err: any) {
    console.error("updateSurplusMoneyAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Erreur lors de la modification / حدث خطأ أثناء التعديل",
    };
  }
}

export async function confirmSurplusMoneyAction(id: number): Promise<{
  success: boolean;
  error: boolean;
  message: string;
}> {
  try {
    const session = await getAuthSession();

    if (!session.isOwner) {
      return {
        success: false,
        error: true,
        message: "Seul le propriétaire peut confirmer un surplus de caisse / هذا الإجراء متاح لمالك المؤسسة فقط",
      };
    }

    const surplusRecord = await prisma.surplusMoney.findUnique({
      where: { id },
    });

    if (!surplusRecord) {
      return {
        success: false,
        error: true,
        message: "Enregistrement de surplus introuvable / لم يتم العثور على سجل الفائض",
      };
    }

    await prisma.surplusMoney.update({
      where: { id },
      data: {
        status: "CONFIRMED",
        confirmedBy: session.userId || "owner",
        confirmedAt: new Date(),
      },
    });

    await revalidateFinancialRoutes({ branchId: surplusRecord.branchId });

    return {
      success: true,
      error: false,
      message: "Surplus de caisse confirmé avec succès et ajouté au revenu net. / تم تأكيد فائض الصندوق وإضافته إلى صافي المداخيل.",
    };
  } catch (err: any) {
    console.error("confirmSurplusMoneyAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Erreur lors de la confirmation / حدث خطأ أثناء التأكيد",
    };
  }
}

export async function rejectSurplusMoneyAction(id: number): Promise<{
  success: boolean;
  error: boolean;
  message: string;
}> {
  try {
    const session = await getAuthSession();

    if (!session.isOwner) {
      return {
        success: false,
        error: true,
        message: "Seul le propriétaire peut rejeter un surplus de caisse / هذا الإجراء متاح لمالك المؤسسة فقط",
      };
    }

    const rejected = await prisma.surplusMoney.update({
      where: { id },
      data: {
        status: "REJECTED",
        confirmedBy: session.userId || "owner",
        confirmedAt: new Date(),
      },
    });

    await revalidateFinancialRoutes({ branchId: rejected.branchId });

    return {
      success: true,
      error: false,
      message: "Déclaration de surplus rejetée / تم رفض تصريح فائض الصندوق",
    };
  } catch (err: any) {
    console.error("rejectSurplusMoneyAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Erreur lors du rejet / حدث خطأ أثناء الرفض",
    };
  }
}

export async function resetSurplusMoneyAction(id: number): Promise<{
  success: boolean;
  error: boolean;
  message: string;
}> {
  try {
    const session = await getAuthSession();

    if (!session.isOwner) {
      return {
        success: false,
        error: true,
        message: "Seul le propriétaire peut modifier la confirmation / هذا الإجراء متاح لمالك المؤسسة فقط",
      };
    }

    const reset = await prisma.surplusMoney.update({
      where: { id },
      data: {
        status: "PENDING",
        confirmedBy: null,
        confirmedAt: null,
      },
    });

    await revalidateFinancialRoutes({ branchId: reset.branchId });

    return {
      success: true,
      error: false,
      message: "Confirmation réinitialisée (remise en attente) / تمت إعادة الحالة إلى قيد الانتظار",
    };
  } catch (err: any) {
    console.error("resetSurplusMoneyAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Erreur lors de la réinitialisation / حدث خطأ أثناء التحديث",
    };
  }
}

export async function deleteMissingMoneyAction(id: number): Promise<{
  success: boolean;
  error: boolean;
  message: string;
}> {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return {
        success: false,
        error: true,
        message: "Seul le propriétaire peut supprimer un manque de caisse / هذا الإجراء متاح لمالك المؤسسة فقط",
      };
    }

    const deleted = await prisma.missingMoney.delete({
      where: { id },
    });

    await revalidateFinancialRoutes({ branchId: deleted.branchId });

    return {
      success: true,
      error: false,
      message: "Déclaration de manque supprimée avec succès / تم حذف تصريح العجز بنجاح",
    };
  } catch (err: any) {
    console.error("deleteMissingMoneyAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Erreur lors de la suppression / حدث خطأ أثناء الحذف",
    };
  }
}

export async function deleteSurplusMoneyAction(id: number): Promise<{
  success: boolean;
  error: boolean;
  message: string;
}> {
  try {
    const session = await getAuthSession();
    if (!session.isOwner) {
      return {
        success: false,
        error: true,
        message: "Seul le propriétaire peut supprimer un surplus de caisse / هذا الإجراء متاح لمالك المؤسسة فقط",
      };
    }

    const deleted = await prisma.surplusMoney.delete({
      where: { id },
    });

    await revalidateFinancialRoutes({ branchId: deleted.branchId });

    return {
      success: true,
      error: false,
      message: "Déclaration de surplus supprimée avec succès / تم حذف تصريح الفائض بنجاح",
    };
  } catch (err: any) {
    console.error("deleteSurplusMoneyAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Erreur lors de la suppression / حدث خطأ أثناء الحذف",
    };
  }
}

/**
 * Update student payer status flag (§7.18)
 * States: NORMAL (default) | NON_PAYER | SCHOOL_FEES_ONLY
 */
export async function updateStudentPayerStatusAction(
  studentId: string,
  newStatus: string
): Promise<{
  success: boolean;
  error: boolean;
  message: string;
  payerStatus?: string;
}> {
  try {
    const session = await getAuthSession();
    if (!session.userId && !session.isOwner && !session.isOwnerOrAdmin && !session.isBranchAdmin) {
      return {
        success: false,
        error: true,
        message: "Non autorisé / غير مصرح لك بهذا الإجراء",
      };
    }

    if (newStatus === "DISCOUNTED") {
      return {
        success: false,
        error: true,
        message: "La remise s'applique par groupe uniquement / التخفيض يطبق على مستوى كل فوج على حدة.",
      };
    }

    const validStatuses = ["NORMAL", "NON_PAYER", "SCHOOL_FEES_ONLY"];
    const targetStatus = validStatuses.includes(newStatus) ? newStatus : "NORMAL";

    const student = await prisma.student.findUnique({
      where: { id: studentId },
      select: { id: true, name: true, registeredBranchId: true, payerStatus: true },
    });

    if (!student) {
      return {
        success: false,
        error: true,
        message: "Élève introuvable / لم يتم العثور على التلميذ",
      };
    }

    if (!session.isOwner && !session.isBranchAdmin && !session.isOwnerOrAdmin) {
      return {
        success: false,
        error: true,
        message: "Non autorisé / غير مصرح لك بتعديل حالة الدفع لهذا التلميذ",
      };
    }

    const oldStatus = student.payerStatus || "NORMAL";

    await prisma.$executeRaw`
      UPDATE "Student"
      SET "payerStatus" = ${targetStatus}
      WHERE id = ${studentId}
    `;

    // Audit trail
    try {
      await prisma.auditLog.create({
        data: {
          entityType: "STUDENT",
          entityId: studentId,
          action: "UPDATE_PAYER_STATUS",
          branchId: student.registeredBranchId,
          userId: session.userId || session.rawRole || "system",
          userName: session.userId || session.rawRole || "Admin",
          oldValue: oldStatus,
          newValue: targetStatus,
          details: `Statut de paiement modifié de ${oldStatus} à ${targetStatus}`,
        },
      });
    } catch (auditErr) {
      console.warn("Audit log creation skipped:", auditErr);
    }

    safeRevalidatePath(`/list/students/${studentId}`);
    safeRevalidatePath("/list/students");
    safeRevalidatePath("/list/payments");

    try {
      const waRevoked = await revokeSettledCreditNotificationsForStudent(studentId);
      if (waRevoked.revokedCount + waRevoked.dismissedCount > 0) {
        safeRevalidatePath("/list/whatsapp-queue");
      }
    } catch (waErr) {
      console.warn("[WA Trigger] updateStudentPayerStatus revocation failed:", waErr);
    }

    const statusLabelsFr: Record<string, string> = {
      NORMAL: "Normal (par défaut)",
      NON_PAYER: "Non-payeur (exonéré)",
      SCHOOL_FEES_ONLY: "Frais d'école uniquement",
    };
    const statusLabelsAr: Record<string, string> = {
      NORMAL: "عادي (افتراضي)",
      NON_PAYER: "معفى من الدفع",
      SCHOOL_FEES_ONLY: "مستحقات المدرسة فقط",
    };

    return {
      success: true,
      error: false,
      message: `Statut mis à jour : ${statusLabelsFr[targetStatus]} / تم تحديث الحالة: ${statusLabelsAr[targetStatus]}`,
      payerStatus: targetStatus,
    };
  } catch (err: any) {
    console.error("updateStudentPayerStatusAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Erreur lors de la mise à jour du statut / حدث خطأ أثناء تحديث الحالة",
    };
  }
}

/**
 * Update an enrollment's payerStatus per §7.18.
 * Allows toggling between NORMAL, NON_PAYER, and SCHOOL_FEES_ONLY for a specific enrolled group.
/**
 * Owner-only action to add or edit a student discount on a specific enrolled group (`Enrollment`).
 * Supports PERCENT (% off), FIXED_AMOUNT (-DZD off), and CUSTOM_PRICE (custom DZD price).
 * Records an immutable EnrollmentPayerHistory period + AuditLog so past vouchers & sessions stay untouched.
 */
/**
 * Re-snapshots trailing active non-refund tuition vouchers whose paid amount already reflects
 * the Owner-configured discounted rate (e.g. sub-base amount <= effectiveCyclePrice or exact
 * discounted multi-cycle amount), while keeping earlier full-price cycles untouched.
 */
async function reconcileTrailingDiscountVouchersTx(
  tx: Prisma.TransactionClient,
  params: {
    studentId: string;
    classId: number;
    isFormation: boolean;
    basePrice: number;
    discountType: string;
    discountValue: number;
    teacherPercentage: number | null;
    activePeriodEffectiveFrom?: Date | null;
  }
): Promise<{ reconciledCount: number; earliestReconciledAt: Date | null }> {
  const newSnap = buildVoucherBillingSnapshot({
    payerStatus: "DISCOUNTED",
    discountType: params.discountType,
    discountValue: params.discountValue,
    pricePerCycle: params.basePrice,
    teacherPercentage: params.teacherPercentage,
    isFormation: params.isFormation,
  });

  if (params.basePrice > 0 && newSnap.effectiveCyclePrice >= params.basePrice) {
    return { reconciledCount: 0, earliestReconciledAt: null };
  }

  const targetPaymentType = params.isFormation ? "FORMATION" : "TUITION_4SESSION";
  const tuitionVouchers = await tx.voucher.findMany({
    where: {
      studentId: params.studentId,
      classId: params.classId,
      paymentType: targetPaymentType,
      isVoided: false,
      isRefund: false,
      status: { not: "REFUNDED" },
    },
    include: { refunds: true },
    orderBy: [{ issuedAt: "asc" }, { id: "asc" }],
  });

  const toUpdate: typeof tuitionVouchers = [];
  for (let i = tuitionVouchers.length - 1; i >= 0; i--) {
    const v = tuitionVouchers[i];
    const refundedSum = (v.refunds || []).reduce((sum, r) => sum + Number(r.amount || 0), 0);
    const netPaid = Math.max(0, Number(v.amount || 0) - refundedSum);
    if (netPaid <= 0) continue;

    const isFullBaseCycle =
      params.basePrice > 0 &&
      netPaid >= params.basePrice - 0.01 &&
      Math.abs(netPaid % params.basePrice) < 0.01;
    const isSubBaseAmount = params.basePrice > 0 && netPaid < params.basePrice - 0.01;
    const matchesDiscountedMultiCycle =
      !isFullBaseCycle &&
      newSnap.effectiveCyclePrice > 0 &&
      netPaid >= newSnap.effectiveCyclePrice - 0.01 &&
      Math.abs(netPaid % newSnap.effectiveCyclePrice) < 0.01;
    const fitsDiscountedCycle =
      isSubBaseAmount &&
      (newSnap.effectiveCyclePrice === 0 || netPaid <= newSnap.effectiveCyclePrice + 0.01);

    if (
      v.appliedPayerStatus === "NORMAL" ||
      v.appliedPayerStatus === "SIBLING" ||
      v.appliedPayerStatus == null
    ) {
      if (fitsDiscountedCycle || matchesDiscountedMultiCycle) {
        toUpdate.push(v);
      } else {
        break;
      }
    } else if (v.appliedPayerStatus === "DISCOUNTED") {
      if (
        (!params.activePeriodEffectiveFrom || v.issuedAt >= params.activePeriodEffectiveFrom) &&
        (fitsDiscountedCycle || matchesDiscountedMultiCycle)
      ) {
        toUpdate.push(v);
      } else {
        break;
      }
    } else {
      break;
    }
  }

  if (toUpdate.length === 0) {
    return { reconciledCount: 0, earliestReconciledAt: null };
  }

  const ordered = [...toUpdate].reverse();
  for (const v of ordered) {
    await tx.voucher.update({
      where: { id: v.id },
      data: {
        appliedPayerStatus: "DISCOUNTED",
        baseCyclePrice: new Prisma.Decimal(newSnap.baseCyclePrice),
        effectiveCyclePrice: new Prisma.Decimal(newSnap.effectiveCyclePrice),
        effectiveSessionPrice: new Prisma.Decimal(newSnap.effectiveSessionPrice),
        discountType: newSnap.discountType,
        discountValue:
          newSnap.discountValue !== null ? new Prisma.Decimal(newSnap.discountValue) : null,
        teacherPayWeight: new Prisma.Decimal(newSnap.teacherPayWeight),
      },
    });
  }

  return {
    reconciledCount: ordered.length,
    earliestReconciledAt: ordered[0].issuedAt,
  };
}

export async function setEnrollmentDiscountAction(
  input: EnrollmentDiscountSchema
): Promise<{
  success: boolean;
  error: boolean;
  message: string;
  payerStatus?: string;
  discountType?: string | null;
  discountValue?: number | null;
  enrollmentId?: number;
}> {
  try {
    const session = await getAuthSession();
    if (!session.isOwner || !session.can("create", "student_discounts")) {
      return {
        success: false,
        error: true,
        message:
          "Action réservée au propriétaire uniquement / هذا الإجراء متاح للمالك فقط.",
      };
    }

    const parsed = enrollmentDiscountSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: true,
        message:
          parsed.error.errors[0]?.message ||
          "Données de remise invalides / بيانات التخفيض غير صالحة.",
      };
    }

    const { studentId, enrollmentId, discountType, discountValue, reason } = parsed.data;

    const enrollment = await prisma.enrollment.findUnique({
      where: { id: enrollmentId },
      include: {
        class: {
          include: {
            branch: true,
            FormationLevel: true,
            teacherClassRates: true,
            teacher: {
              include: {
                TeacherPayRate: {
                  orderBy: { effectiveFrom: "desc" },
                  take: 1,
                },
              },
            },
          },
        },
        student: { select: { id: true, name: true, registeredBranchId: true } },
        payerHistory: { orderBy: { effectiveFrom: "asc" } },
      },
    });

    if (!enrollment || enrollment.studentId !== studentId) {
      return {
        success: false,
        error: true,
        message: "Inscription introuvable / التسجيل غير موجود.",
      };
    }

    const isFormation = Boolean(
      enrollment.class.isFormation ||
        enrollment.class.formationLevelId != null ||
        enrollment.class.FormationLevel != null
    );
    const baseCyclePrice = isFormation
      ? Number(
          enrollment.class.FormationLevel?.lumpSumPrice ??
            enrollment.class.pricePerCycle ??
            0
        )
      : Number(enrollment.class.pricePerCycle ?? 0);

    if (discountType === "PERCENT") {
      if (discountValue <= 0 || discountValue > 100) {
        return {
          success: false,
          error: true,
          message:
            "Le pourcentage de remise doit être compris entre 0,01% et 100% / يجب أن تكون نسبة التخفيض بين 0.01% و 100%.",
        };
      }
    } else if (discountType === "FIXED_AMOUNT") {
      if (baseCyclePrice <= 0 || discountValue <= 0 || discountValue > baseCyclePrice) {
        return {
          success: false,
          error: true,
          message: `Le montant de remise doit être supérieur à 0 et ne pas dépasser le tarif de base (${baseCyclePrice.toLocaleString()} DZD) / يجب أن يكون مبلغ التخفيض أكبر من 0 ولا يتجاوز السعر الأساسي (${baseCyclePrice.toLocaleString()} دج).`,
        };
      }
    } else if (discountType === "CUSTOM_PRICE") {
      if (discountValue < 0 || (baseCyclePrice > 0 && discountValue >= baseCyclePrice)) {
        return {
          success: false,
          error: true,
          message: `Le tarif réduit doit être inférieur au tarif de base (${baseCyclePrice.toLocaleString()} DZD) / يجب أن يكون السعر المخفض أقل من السعر الأساسي (${baseCyclePrice.toLocaleString()} دج).`,
        };
      }
    }

    const oldStatus = enrollment.payerStatus || "NORMAL";
    const oldDiscountType = enrollment.discountType || null;
    const oldDiscountValue =
      enrollment.discountValue !== null && enrollment.discountValue !== undefined
        ? Number(enrollment.discountValue)
        : null;
    const isEditingExistingDiscount = oldStatus === "DISCOUNTED";
    const cleanReason = reason?.trim() || null;
    const actor = session.userId || "owner";
    const now = new Date();

    const teacherClassOverrideForDisc = (enrollment.class.teacherClassRates as any[])?.find(
      (tcr: any) => tcr.teacherId === enrollment.class.teacherId
    )?.percentage;
    const teacherPercentageForDisc =
      teacherClassOverrideForDisc != null
        ? Number(teacherClassOverrideForDisc)
        : (enrollment.class as any).teacher?.TeacherPayRate?.[0]?.percentageOfSessionFee != null
        ? Number((enrollment.class as any).teacher.TeacherPayRate[0].percentageOfSessionFee)
        : null;

    await prisma.$transaction(async (tx) => {
      const activeOpenPeriod = (enrollment.payerHistory || []).find(
        (h) => h.effectiveTo === null || h.effectiveTo === undefined
      );
      const { reconciledCount, earliestReconciledAt } =
        await reconcileTrailingDiscountVouchersTx(tx, {
          studentId,
          classId: enrollment.classId,
          isFormation,
          basePrice: baseCyclePrice,
          discountType,
          discountValue,
          teacherPercentage: teacherPercentageForDisc,
          activePeriodEffectiveFrom: activeOpenPeriod?.effectiveFrom ?? null,
        });

      const effectiveStart =
        reconciledCount > 0 && earliestReconciledAt
          ? new Date(Math.min(now.getTime(), earliestReconciledAt.getTime()))
          : now;

      if (!enrollment.payerHistory || enrollment.payerHistory.length === 0) {
        if (effectiveStart > enrollment.enrolledAt) {
          await tx.enrollmentPayerHistory.create({
            data: {
              enrollmentId,
              payerStatus: oldStatus,
              discountType: oldDiscountType,
              discountValue:
                oldDiscountValue !== null ? new Prisma.Decimal(oldDiscountValue) : null,
              reason: "Baseline initiale",
              changedBy: "SYSTEM",
              effectiveFrom: enrollment.enrolledAt,
              effectiveTo: effectiveStart,
            },
          });
        }
      } else {
        for (const openHist of enrollment.payerHistory.filter(
          (h) => h.effectiveTo === null || h.effectiveTo === undefined
        )) {
          const clampedEnd =
            effectiveStart >= openHist.effectiveFrom ? effectiveStart : openHist.effectiveFrom;
          await tx.enrollmentPayerHistory.update({
            where: { id: openHist.id },
            data: { effectiveTo: clampedEnd },
          });
        }
      }

      await tx.enrollmentPayerHistory.create({
        data: {
          enrollmentId,
          payerStatus: "DISCOUNTED",
          discountType,
          discountValue: new Prisma.Decimal(discountValue),
          reason: cleanReason,
          changedBy: actor,
          effectiveFrom: effectiveStart,
        },
      });

      await tx.enrollment.update({
        where: { id: enrollmentId },
        data: {
          payerStatus: "DISCOUNTED",
          discountType,
          discountValue: new Prisma.Decimal(discountValue),
          discountReason: cleanReason,
          discountUpdatedBy: actor,
          discountUpdatedAt: now,
        },
      });

      await tx.auditLog.create({
        data: {
          entityType: "ENROLLMENT",
          entityId: String(enrollmentId),
          action: isEditingExistingDiscount
            ? "EDIT_ENROLLMENT_DISCOUNT"
            : "ADD_ENROLLMENT_DISCOUNT",
          branchId: enrollment.class.branchId,
          userId: actor,
          userName: actor,
          oldValue: JSON.stringify({
            payerStatus: oldStatus,
            discountType: oldDiscountType,
            discountValue: oldDiscountValue,
          }),
          newValue: JSON.stringify({
            payerStatus: "DISCOUNTED",
            discountType,
            discountValue,
            reason: cleanReason,
          }),
          details: `${isEditingExistingDiscount ? "Modification" : "Ajout"} de remise propriétaire (${formatDiscountBadgeLabel(discountType, discountValue, "fr")}) sur le groupe "${enrollment.class.name}" pour "${enrollment.student.name}"`,
        },
      });
    });

    try {
      await revalidateFinancialRoutes({
        classId: enrollment.classId,
        studentId,
        branchId: enrollment.class.branchId,
      });
      safeRevalidatePath(`/list/students/${studentId}`);
      safeRevalidatePath("/list/students");
      safeRevalidatePath("/list/payments");
      safeRevalidatePath(`/list/payments/class/${enrollment.classId}`);
      safeRevalidatePath(`/list/classes/${enrollment.classId}`);
      safeRevalidatePath(`/list/attendance/class/${enrollment.classId}`);
      safeRevalidatePath(`/list/attendance/take/${enrollment.classId}`);
      safeRevalidatePath(`/list/formations/${enrollment.classId}`);
      safeRevalidatePath("/list/payroll");
      safeRevalidatePath("/admin");
      const waRevoked = await revokeSettledCreditNotificationsForStudent(
        studentId,
        enrollment.classId
      );
      if (waRevoked.revokedCount + waRevoked.dismissedCount > 0) {
        safeRevalidatePath("/list/whatsapp-queue");
      }
    } catch {}

    const badgeFr = formatDiscountBadgeLabel(discountType, discountValue, "fr");
    const badgeAr = formatDiscountBadgeLabel(discountType, discountValue, "ar");

    return {
      success: true,
      error: false,
      message: `Groupe "${enrollment.class.name}" : remise (${badgeFr}) enregistrée / فوج "${enrollment.class.name}": تم حفظ التخفيض (${badgeAr}) بنجاح.`,
      payerStatus: "DISCOUNTED",
      discountType,
      discountValue,
      enrollmentId,
    };
  } catch (err: any) {
    console.error("setEnrollmentDiscountAction error:", err);
    return {
      success: false,
      error: true,
      message:
        err.message ||
        "Erreur lors de l'enregistrement de la remise / حدث خطأ أثناء حفظ التخفيض.",
    };
  }
}

/**
 * Owner-only action to delete/remove an enrollment discount and transition the enrollment
 * to a target payerStatus (defaults to NORMAL).
 */
export async function removeEnrollmentDiscountAction({
  studentId,
  enrollmentId,
  targetStatus = "NORMAL",
  reason,
}: {
  studentId: string;
  enrollmentId: number;
  targetStatus?: "NORMAL" | "NON_PAYER" | "SCHOOL_FEES_ONLY";
  reason?: string | null;
}): Promise<{
  success: boolean;
  error: boolean;
  message: string;
  payerStatus?: string;
  enrollmentId?: number;
}> {
  try {
    const session = await getAuthSession();
    if (!session.isOwner || !session.can("delete", "student_discounts")) {
      return {
        success: false,
        error: true,
        message:
          "Action réservée au propriétaire uniquement / حذف التخفيض متاح للمالك فقط.",
      };
    }

    const validTargets = ["NORMAL", "NON_PAYER", "SCHOOL_FEES_ONLY"];
    const nextStatus = validTargets.includes(targetStatus) ? targetStatus : "NORMAL";

    const enrollment = await prisma.enrollment.findUnique({
      where: { id: enrollmentId },
      include: {
        class: { include: { branch: true } },
        student: { select: { id: true, name: true } },
        payerHistory: { orderBy: { effectiveFrom: "asc" } },
      },
    });

    if (!enrollment || enrollment.studentId !== studentId) {
      return {
        success: false,
        error: true,
        message: "Inscription introuvable / التسجيل غير موجود.",
      };
    }

    const oldStatus = enrollment.payerStatus || "NORMAL";
    const oldDiscountType = enrollment.discountType || null;
    const oldDiscountValue =
      enrollment.discountValue !== null && enrollment.discountValue !== undefined
        ? Number(enrollment.discountValue)
        : null;
    const actor = session.userId || "owner";
    const now = new Date();
    const cleanReason = reason?.trim() || "Suppression de la remise propriétaire";

    await prisma.$transaction(async (tx) => {
      if (!enrollment.payerHistory || enrollment.payerHistory.length === 0) {
        await tx.enrollmentPayerHistory.create({
          data: {
            enrollmentId,
            payerStatus: oldStatus,
            discountType: oldDiscountType,
            discountValue:
              oldDiscountValue !== null ? new Prisma.Decimal(oldDiscountValue) : null,
            reason: "Baseline initiale",
            changedBy: "SYSTEM",
            effectiveFrom: enrollment.enrolledAt,
            effectiveTo: now,
          },
        });
      } else {
        await tx.enrollmentPayerHistory.updateMany({
          where: { enrollmentId, effectiveTo: null },
          data: { effectiveTo: now },
        });
      }

      await tx.enrollmentPayerHistory.create({
        data: {
          enrollmentId,
          payerStatus: nextStatus,
          discountType: null,
          discountValue: null,
          reason: cleanReason,
          changedBy: actor,
          effectiveFrom: now,
        },
      });

      await tx.enrollment.update({
        where: { id: enrollmentId },
        data: {
          payerStatus: nextStatus,
          discountType: null,
          discountValue: null,
          discountReason: null,
          discountUpdatedBy: actor,
          discountUpdatedAt: now,
        },
      });

      await tx.auditLog.create({
        data: {
          entityType: "ENROLLMENT",
          entityId: String(enrollmentId),
          action: "DELETE_ENROLLMENT_DISCOUNT",
          branchId: enrollment.class.branchId,
          userId: actor,
          userName: actor,
          oldValue: JSON.stringify({
            payerStatus: oldStatus,
            discountType: oldDiscountType,
            discountValue: oldDiscountValue,
          }),
          newValue: JSON.stringify({
            payerStatus: nextStatus,
            discountType: null,
            discountValue: null,
          }),
          details: `Suppression de remise propriétaire sur le groupe "${enrollment.class.name}" pour "${enrollment.student.name}" -> ${nextStatus}`,
        },
      });
    });

    try {
      await revalidateFinancialRoutes({
        classId: enrollment.classId,
        studentId,
        branchId: enrollment.class.branchId,
      });
      safeRevalidatePath(`/list/students/${studentId}`);
      safeRevalidatePath("/list/students");
      safeRevalidatePath("/list/payments");
      safeRevalidatePath(`/list/payments/class/${enrollment.classId}`);
      safeRevalidatePath(`/list/classes/${enrollment.classId}`);
      safeRevalidatePath(`/list/attendance/class/${enrollment.classId}`);
      safeRevalidatePath(`/list/attendance/take/${enrollment.classId}`);
      safeRevalidatePath(`/list/formations/${enrollment.classId}`);
      safeRevalidatePath("/list/payroll");
      safeRevalidatePath("/admin");
      const waRevoked = await revokeSettledCreditNotificationsForStudent(
        studentId,
        enrollment.classId
      );
      if (waRevoked.revokedCount + waRevoked.dismissedCount > 0) {
        safeRevalidatePath("/list/whatsapp-queue");
      }
    } catch {}

    return {
      success: true,
      error: false,
      message: `Groupe "${enrollment.class.name}" : remise supprimée (statut : ${nextStatus}) / فوج "${enrollment.class.name}": تم حذف التخفيض بنجاح.`,
      payerStatus: nextStatus,
      enrollmentId,
    };
  } catch (err: any) {
    console.error("removeEnrollmentDiscountAction error:", err);
    return {
      success: false,
      error: true,
      message:
        err.message ||
        "Erreur lors de la suppression de la remise / حدث خطأ أثناء حذف التخفيض.",
    };
  }
}

/**
 * Update an enrollment's payerStatus per §7.18.
 * Allows toggling between NORMAL, NON_PAYER, and SCHOOL_FEES_ONLY for a specific enrolled group.
 * Enforces Owner-only lock when an enrollment is DISCOUNTED.
 */
export async function updateEnrollmentPayerStatusAction(
  studentId: string,
  enrollmentId: number,
  newStatus: string
): Promise<{
  success: boolean;
  error: boolean;
  message: string;
  payerStatus?: string;
  enrollmentId?: number;
}> {
  try {
    const session = await getAuthSession();
    if (!session.userId && !session.isOwner && !session.isOwnerOrAdmin && !session.isBranchAdmin) {
      return {
        success: false,
        error: true,
        message: "Non autorisé / غير مصرح لك بهذا الإجراء",
      };
    }

    if (newStatus === "DISCOUNTED") {
      return {
        success: false,
        error: true,
        message:
          "Veuillez configurer la remise via la fenêtre dédiée au propriétaire / يرجى ضبط التخفيض من نافذة التخفيض الخاصة بالمالك.",
      };
    }

    const validStatuses = ["NORMAL", "NON_PAYER", "SCHOOL_FEES_ONLY"];
    const targetStatus = (validStatuses.includes(newStatus) ? newStatus : "NORMAL") as
      | "NORMAL"
      | "NON_PAYER"
      | "SCHOOL_FEES_ONLY";

    const enrollment = await prisma.enrollment.findUnique({
      where: { id: enrollmentId },
      include: {
        class: { include: { branch: true } },
        student: { select: { id: true, name: true, registeredBranchId: true } },
        payerHistory: { orderBy: { effectiveFrom: "asc" } },
      },
    });

    if (!enrollment || enrollment.studentId !== studentId) {
      return {
        success: false,
        error: true,
        message: "Inscription introuvable / التسجيل غير موجود",
      };
    }

    const branchId = enrollment.class.branchId;
    if (!session.isOwner && !session.isBranchAdmin && !session.isOwnerOrAdmin) {
      return {
        success: false,
        error: true,
        message: "Non autorisé / غير مصرح لك بتعديل أفواج هذا الفرع",
      };
    }

    const oldStatus = enrollment.payerStatus || "NORMAL";

    // Owner-Only Lock: Branch admins cannot overwrite or remove an Owner-configured discount
    if (oldStatus === "DISCOUNTED") {
      if (!session.isOwner) {
        return {
          success: false,
          error: true,
          message:
            "Ce groupe bénéficie d'une remise propriétaire. Seul le propriétaire peut modifier ou supprimer cette remise / هذا الفوج يستفيد من تخفيض خاص بالمالك، لا يمكن تعديله أو حذفه إلا من طرف المالك.",
        };
      }
      return removeEnrollmentDiscountAction({
        studentId,
        enrollmentId,
        targetStatus,
        reason: `Transition de DISCOUNTED vers ${targetStatus} par le propriétaire`,
      });
    }

    const actor = session.userId || session.rawRole || "system";
    const now = new Date();

    await prisma.$transaction(async (tx) => {
      if (!enrollment.payerHistory || enrollment.payerHistory.length === 0) {
        await tx.enrollmentPayerHistory.create({
          data: {
            enrollmentId,
            payerStatus: oldStatus,
            reason: "Baseline initiale",
            changedBy: "SYSTEM",
            effectiveFrom: enrollment.enrolledAt,
            effectiveTo: now,
          },
        });
      } else {
        await tx.enrollmentPayerHistory.updateMany({
          where: { enrollmentId, effectiveTo: null },
          data: { effectiveTo: now },
        });
      }

      await tx.enrollmentPayerHistory.create({
        data: {
          enrollmentId,
          payerStatus: targetStatus,
          discountType: null,
          discountValue: null,
          reason: `Changement de statut: ${oldStatus} -> ${targetStatus}`,
          changedBy: actor,
          effectiveFrom: now,
        },
      });

      await tx.enrollment.update({
        where: { id: enrollmentId },
        data: {
          payerStatus: targetStatus,
          discountType: null,
          discountValue: null,
          discountReason: null,
        },
      });
    });

    // Audit trail
    try {
      await prisma.auditLog.create({
        data: {
          entityType: "ENROLLMENT",
          entityId: String(enrollmentId),
          action: "UPDATE_ENROLLMENT_PAYER_STATUS",
          branchId: branchId,
          userId: actor,
          userName: actor,
          oldValue: oldStatus,
          newValue: targetStatus,
          details: `Statut de paiement du groupe "${enrollment.class.name}" modifié de ${oldStatus} à ${targetStatus}`,
        },
      });
    } catch (auditErr) {
      console.warn("Audit log creation skipped:", auditErr);
    }

    safeRevalidatePath(`/list/students/${studentId}`);
    safeRevalidatePath("/list/students");
    safeRevalidatePath("/list/payments");
    safeRevalidatePath(`/list/payments/class/${enrollment.classId}`);
    safeRevalidatePath(`/list/classes/${enrollment.classId}`);
    safeRevalidatePath(`/list/attendance/class/${enrollment.classId}`);
    safeRevalidatePath(`/list/attendance/take/${enrollment.classId}`);
    safeRevalidatePath("/list/payroll");
    safeRevalidatePath("/admin");

    try {
      const waRevoked = await revokeSettledCreditNotificationsForStudent(
        studentId,
        enrollment.classId
      );
      if (waRevoked.revokedCount + waRevoked.dismissedCount > 0) {
        safeRevalidatePath("/list/whatsapp-queue");
      }
    } catch (waErr) {
      console.warn("[WA Trigger] updateEnrollmentPayerStatus revocation failed:", waErr);
    }

    const statusLabelsFr: Record<string, string> = {
      NORMAL: "Normal (par défaut)",
      NON_PAYER: "Non-payeur (exonéré)",
      SCHOOL_FEES_ONLY: "Frais d'école uniquement",
    };
    const statusLabelsAr: Record<string, string> = {
      NORMAL: "عادي (افتراضي)",
      NON_PAYER: "معفى من الدفع",
      SCHOOL_FEES_ONLY: "مستحقات المدرسة فقط",
    };

    return {
      success: true,
      error: false,
      message: `Groupe "${enrollment.class.name}" : statut mis à jour en ${statusLabelsFr[targetStatus]} / فوج "${enrollment.class.name}": تم تحديث الحالة إلى ${statusLabelsAr[targetStatus]}`,
      payerStatus: targetStatus,
      enrollmentId,
    };
  } catch (err: any) {
    console.error("updateEnrollmentPayerStatusAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Erreur lors de la mise à jour du statut / حدث خطأ أثناء تحديث الحالة",
    };
  }
}

/**
 * Loads full enrollment billing/attendance context and computes its SuspensionDebtBreakdown
 * plus applicable creditResetEvents and post-payment helpers.
 */
async function analyzeEnrollmentSuspensionDebt(
  client: any,
  params: {
    studentId: string;
    classId: number;
    enrollmentId?: number;
    excludeVoucherIds?: number[];
    excludeLessonIds?: number[];
    referenceDate?: Date;
  }
): Promise<{
  enrollment: any;
  classData: any;
  student: any;
  isFormation: boolean;
  effectiveFormationPrice: number;
  allClassVouchers: any[];
  preActionVouchers: any[];
  applicableLessons: any[];
  applicableAtts: any[];
  applicableCatchUps: any[];
  resetEvents: ReturnType<typeof parseCreditResetEventsFromAuditLogs>;
  siblingDiscountPct: number;
  isSiblingWaived100: boolean;
  isPayerActiveAndPaid: boolean;
  payerRemainingCredit: number | undefined;
  teacherPercentage: number | null;
  debtBreakdown: SuspensionDebtBreakdown;
} | null> {
  const enrollment = await client.enrollment.findFirst({
    where: params.enrollmentId
      ? { id: params.enrollmentId }
      : { studentId: params.studentId, classId: params.classId },
    include: {
      class: {
        include: {
          branch: true,
          FormationLevel: true,
          teacherClassRates: true,
          teacher: {
            include: {
              TeacherPayRate: { orderBy: { effectiveFrom: "desc" }, take: 1 },
            },
          },
          lessons: {
            where: {
              isFree: false,
              OR: [
                { classId: params.classId },
                { lessonGroups: { some: { classId: params.classId } } },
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
          },
        },
      },
      student: {
        select: {
          id: true,
          name: true,
          payerStatus: true,
          enrollments: { select: { classId: true, status: true } },
          family: {
            include: {
              payerStudent: {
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
              },
            },
          },
          vouchers: {
            where: {
              isVoided: false,
              OR: [{ classId: params.classId }, { classId: null }],
            },
            include: { refunds: true },
            orderBy: { issuedAt: "asc" },
          },
          attendances: {
            where: {
              lesson: {
                isFree: false,
                OR: [
                  { classId: params.classId },
                  { lessonGroups: { some: { classId: params.classId } } },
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
          },
          catchUpAttendances: {
            where: {
              missedLesson: {
                OR: [
                  { classId: params.classId },
                  { lessonGroups: { some: { classId: params.classId } } },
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
              catchUpLesson: {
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
          },
        },
      },
      transfersFrom: {
        include: { toEnrollment: { select: { id: true, classId: true } } },
      },
      transfersTo: {
        include: {
          fromEnrollment: {
            include: { class: { select: { id: true, pricePerCycle: true } } },
          },
        },
      },
      payerHistory: { orderBy: { effectiveFrom: "asc" } },
    },
  });

  if (!enrollment) return null;

  const c = enrollment.class;
  const student = enrollment.student;
  const isFormation = Boolean(
    c.isFormation || (c as any).FormationLevel || (c as any).formationLevelId
  );

  // Also fetch merged lessonGroups lessons separately in case enrollment.class.lessons missed any cross-class lesson
  const [groupLessons, resetAuditLogs] = await Promise.all([
    client.lesson.findMany({
      where: {
        isFree: false,
        OR: [
          { classId: c.id },
          { lessonGroups: { some: { classId: c.id } } },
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
    }),
    client.auditLog.findMany({
      where: {
        entityType: "ENROLLMENT",
        action: "REINSTATE_ENROLLMENT",
        entityId: String(enrollment.id),
      },
      select: { id: true, action: true, oldValue: true, newValue: true, timestamp: true },
      orderBy: [{ timestamp: "asc" }, { id: "asc" }],
    }),
  ]);

  const resetEvents = parseCreditResetEventsFromAuditLogs(resetAuditLogs);

  const allClassVouchers = (student.vouchers || []).filter(
    (v: any) =>
      !v.isVoided &&
      !v.isRefund &&
      v.status !== "REFUNDED" &&
      (v.classId === c.id || !v.classId) &&
      (isFormation
        ? v.paymentType === "FORMATION" || v.paymentType === "TUITION_4SESSION"
        : v.paymentType === "TUITION_4SESSION")
  );
  const excludeVids = new Set(params.excludeVoucherIds || []);
  const preActionVouchers = allClassVouchers.filter((v: any) => !excludeVids.has(v.id));

  const excludeLids = new Set(params.excludeLessonIds || []);
  const applicableLessons = (groupLessons || []).filter((l: any) => !excludeLids.has(l.id));
  const applicableAtts = (student.attendances || []).filter((att: any) => {
    if (!att.lesson || att.lesson.isFree) return false;
    if (excludeLids.has(att.lesson.id)) return false;
    if (att.isRevisionVisitor) return true;
    return isLessonApplicableToEnrollment(
      {
        ...att.lesson,
        hasExplicitAttendance: att.status === "PRESENT",
        status: att.status,
      },
      c.id,
      { ...enrollment, student } as any
    );
  });
  const applicableCatchUps = (student.catchUpAttendances || []).filter((cu: any) => {
    if (!cu.missedLesson) return false;
    if (excludeLids.has(cu.missedLessonId)) return false;
    return isLessonApplicableToEnrollment(cu.missedLesson, c.id, {
      ...enrollment,
      student,
    } as any);
  });

  const family = student.family;
  const payerId = family?.payerStudentId;
  const payerStudent = family?.payerStudent;
  let isPayerInClass = false;
  let isPayerActiveAndPaid = false;
  let payerRemainingCredit: number | undefined = undefined;
  if (payerId && payerId !== student.id && payerStudent) {
    isPayerInClass = (payerStudent.enrollments || []).some(
      (pe: any) => pe.classId === c.id && (pe.status === "ACTIVE" || !pe.status)
    );
    if (isPayerInClass) {
      const payerRes = resolvePayerCredit({
        payerStudent,
        classId: c.id,
        classPricePerCycle: isFormation
          ? Number((c as any).FormationLevel?.lumpSumPrice ?? c.pricePerCycle ?? 0)
          : Number(c.pricePerCycle || 0),
        isFormation,
      });
      isPayerActiveAndPaid = payerRes.isPayerActiveAndPaid;
      payerRemainingCredit = payerRes.netSessions;
    }
  }

  const effectivePayerStatus =
    enrollment.payerStatus === "SUSPENDED" ? "NORMAL" : enrollment.payerStatus || "NORMAL";
  const isDiscounted = effectivePayerStatus === "DISCOUNTED";
  const isSiblingDiscount = !isDiscounted && isPayerInClass;
  const siblingDiscountPct = isSiblingDiscount
    ? Number((family as any)?.discountPercentage ?? 50)
    : 0;
  const isSiblingWaived100 = isSiblingDiscount && siblingDiscountPct >= 100;

  const baseCyclePrice = isFormation
    ? Number((c as any).FormationLevel?.lumpSumPrice ?? c.pricePerCycle ?? 0)
    : Number(c.pricePerCycle || 0);
  const tClassOverride = (c.teacherClassRates as any[])?.find(
    (tcr: any) => tcr.teacherId === c.teacherId
  )?.percentage;
  const teacherPercentage =
    tClassOverride != null
      ? Number(tClassOverride)
      : (c.teacher as any)?.TeacherPayRate?.[0]?.percentageOfSessionFee != null
      ? Number((c.teacher as any).TeacherPayRate[0].percentageOfSessionFee)
      : null;

  const feeCalc = computeStudentSessionFee({
    payerStatus: effectivePayerStatus,
    discountType: (enrollment as any).discountType,
    discountValue: (enrollment as any).discountValue,
    pricePerCycle: baseCyclePrice,
    teacherPercentage,
    isSiblingWaived: isSiblingWaived100,
    siblingDiscountPercentage: siblingDiscountPct,
    isFormation,
    isPayerActiveAndPaid,
  });
  const effectiveFormationPrice = isFormation ? feeCalc.studentCycleFee : 0;

  const calcTotalPaidFormation = (vouchers: any[]) =>
    vouchers.reduce((sum: number, v: any) => {
      const vAmt = Number(v.amount || 0);
      const vRef = (v.refunds || []).reduce(
        (s: number, r: any) => s + Number(r.amount || 0),
        0
      );
      return sum + Math.max(0, vAmt - vRef);
    }, 0);

  const debtBreakdown = computeSuspensionDebtBreakdown({
    pricePerCycle: baseCyclePrice,
    isFormation,
    payerStatus: effectivePayerStatus,
    discountType: (enrollment as any).discountType,
    discountValue: (enrollment as any).discountValue,
    payerHistory: (enrollment as any).payerHistory,
    siblingDiscountPercentage: siblingDiscountPct,
    isSiblingWaived: isSiblingWaived100,
    isPayerActiveAndPaid,
    payerRemainingCredit,
    teacherPercentage,
    tuitionVouchers: preActionVouchers,
    transfersIn: enrollment.transfersTo || [],
    transfersOut: enrollment.transfersFrom || [],
    creditResetOffset: enrollment.creditResetOffset || 0,
    creditResetEvents: resetEvents,
    attendances: applicableAtts,
    lessons: applicableLessons,
    catchUps: applicableCatchUps,
    enrolledAt: enrollment.enrolledAt,
    enrollmentStatus: enrollment.status,
    ...(isFormation
      ? {
          totalPaidFormation: calcTotalPaidFormation(preActionVouchers),
          effectiveFormationLevelPrice: effectiveFormationPrice,
        }
      : {}),
  });

  return {
    enrollment,
    classData: c,
    student,
    isFormation,
    effectiveFormationPrice,
    allClassVouchers,
    preActionVouchers,
    applicableLessons,
    applicableAtts,
    applicableCatchUps,
    resetEvents,
    siblingDiscountPct,
    isSiblingWaived100,
    isPayerActiveAndPaid,
    payerRemainingCredit,
    teacherPercentage,
    debtBreakdown,
  };
}

/**
 * Evaluate and (when debt is settled) unsuspend an enrollment, forgiving ONLY unpaid
 * trailing suspension absences (never real unpaid PRESENT or continued absences).
 *
 * - trigger "MANUAL" | "ATTENDANCE": If old debt remains (`hasUnsettledDebt === true`),
 *   blocks reactivation, leaves status = "SUSPENDED", and returns `debtBreakdown`.
 * - trigger "PAYMENT": Evaluates post-payment state including newly created vouchers;
 *   reactivates to ACTIVE if settled, otherwise leaves status = "SUSPENDED" and
 *   creditResetOffset untouched while returning the remaining `debtBreakdown`.
 */
export async function unsuspendEnrollmentWithDebtClearance(
  client: any,
  params: {
    studentId: string;
    classId: number;
    enrollmentId?: number;
    trigger: "PAYMENT" | "ATTENDANCE" | "MANUAL";
    actorId?: string;
    actorName?: string;
    excludeVoucherIds?: number[];
    excludeLessonIds?: number[];
    referenceDate?: Date;
  }
): Promise<{
  success: boolean;
  reinstated: boolean;
  blockedByDebt: boolean;
  creditResetOffset: number;
  rawCredit: number;
  enrollmentId?: number;
  className?: string;
  studentName?: string;
  debtBreakdown?: SuspensionDebtBreakdown;
  message?: string;
}> {
  try {
    const analysis = await analyzeEnrollmentSuspensionDebt(client, {
      studentId: params.studentId,
      classId: params.classId,
      enrollmentId: params.enrollmentId,
      excludeVoucherIds: params.excludeVoucherIds,
      excludeLessonIds: params.excludeLessonIds,
      referenceDate: params.referenceDate,
    });

    if (!analysis || analysis.enrollment.status !== "SUSPENDED") {
      return {
        success: false,
        reinstated: false,
        blockedByDebt: false,
        creditResetOffset: analysis?.enrollment?.creditResetOffset || 0,
        rawCredit: 0,
        enrollmentId: analysis?.enrollment?.id,
      };
    }

    const {
      enrollment,
      classData: c,
      student,
      isFormation,
      effectiveFormationPrice,
      allClassVouchers,
      applicableLessons,
      applicableAtts,
      applicableCatchUps,
      resetEvents,
      siblingDiscountPct,
      isSiblingWaived100,
      isPayerActiveAndPaid,
      payerRemainingCredit,
      teacherPercentage,
      debtBreakdown,
    } = analysis;

    const refDate = params.referenceDate || new Date();
    const preservedPayerStatus =
      enrollment.payerStatus === "SUSPENDED" ? "NORMAL" : enrollment.payerStatus;
    const targetOffset =
      debtBreakdown.alreadyClearedSuspendedCount +
      debtBreakdown.forgivableTrailingAbsenceCount;

    if (params.trigger !== "PAYMENT") {
      if (debtBreakdown.hasUnsettledDebt) {
        const frMsg = formatSuspensionDebtToastMessage(debtBreakdown, {
          locale: "fr",
          className: c.name,
          studentName: student.name,
          blocked: true,
        });
        const arMsg = formatSuspensionDebtToastMessage(debtBreakdown, {
          locale: "ar",
          className: c.name,
          studentName: student.name,
          blocked: true,
        });
        return {
          success: false,
          reinstated: false,
          blockedByDebt: true,
          creditResetOffset: enrollment.creditResetOffset || 0,
          rawCredit: debtBreakdown.netSessionsAfterClearance,
          enrollmentId: enrollment.id,
          className: c.name,
          studentName: student.name,
          debtBreakdown,
          message: `${frMsg}\n\n${arMsg}`,
        };
      }

      await client.enrollment.update({
        where: { id: enrollment.id },
        data: {
          status: "ACTIVE",
          payerStatus: preservedPayerStatus,
          creditResetOffset: targetOffset,
        },
      });

      try {
        await client.auditLog.create({
          data: {
            entityType: "ENROLLMENT",
            entityId: String(enrollment.id),
            action: "REINSTATE_ENROLLMENT",
            branchId: c.branchId,
            userId: params.actorId || "system",
            userName: params.actorName || "Système",
            oldValue: `status:SUSPENDED,priorCredit:${-debtBreakdown.forgivableTrailingAbsenceCount}`,
            newValue: `status:ACTIVE,payerStatus:${preservedPayerStatus},creditResetOffset:${targetOffset}`,
            details: `Rétablissement (${params.trigger === "ATTENDANCE" ? "Présence" : "Manuel"}) dans "${c.name}". ${
              debtBreakdown.forgivableTrailingAbsenceCount > 0
                ? `Absences de suspension (${debtBreakdown.forgivableTrailingAbsenceCount} séances) effacées.`
                : `Aucune absence de suspension à effacer.`
            }`,
          },
        });
      } catch (auditErr) {
        console.warn("Audit log creation skipped:", auditErr);
      }

      safeRevalidatePath(`/list/students/${params.studentId}`);
      safeRevalidatePath("/list/students");
      safeRevalidatePath("/list/payments");
      safeRevalidatePath(`/list/payments/class/${c.id}`);
      safeRevalidatePath(`/list/classes/${c.id}`);
      safeRevalidatePath(`/list/attendance/class/${c.id}`);
      safeRevalidatePath(`/list/attendance/take/${c.id}`);
      safeRevalidatePath("/list/attendance");
      safeRevalidatePath("/admin");

      return {
        success: true,
        reinstated: true,
        blockedByDebt: false,
        creditResetOffset: targetOffset,
        rawCredit: debtBreakdown.netSessionsAfterClearance,
        enrollmentId: enrollment.id,
        className: c.name,
        studentName: student.name,
        debtBreakdown,
      };
    }

    // trigger === "PAYMENT": evaluate post-payment balance including newly created vouchers
    // Anchor newly forgiven trailing absences with a synthetic reset event so the new payment
    // is never consumed by forgivable trailing suspension absences.
    const syntheticResetEvents =
      debtBreakdown.forgivableTrailingAbsenceCount > 0
        ? [
            ...resetEvents,
            {
              resetAt: new Date(refDate.getTime() + 86400000),
              clearedCount: debtBreakdown.forgivableTrailingAbsenceCount,
            },
          ]
        : resetEvents;

    const totalPaidFormationAll = isFormation
      ? allClassVouchers.reduce((sum: number, v: any) => {
          const vAmt = Number(v.amount || 0);
          const vRef = (v.refunds || []).reduce(
            (s: number, r: any) => s + Number(r.amount || 0),
            0
          );
          return sum + Math.max(0, vAmt - vRef);
        }, 0)
      : undefined;

    const postPayBreakdown = computeSuspensionDebtBreakdown({
      pricePerCycle: isFormation
        ? Number((c as any).FormationLevel?.lumpSumPrice ?? c.pricePerCycle ?? 0)
        : Number(c.pricePerCycle || 0),
      isFormation,
      payerStatus: preservedPayerStatus,
      discountType: (enrollment as any).discountType,
      discountValue: (enrollment as any).discountValue,
      payerHistory: (enrollment as any).payerHistory,
      siblingDiscountPercentage: siblingDiscountPct,
      isSiblingWaived: isSiblingWaived100,
      isPayerActiveAndPaid,
      payerRemainingCredit,
      teacherPercentage,
      tuitionVouchers: allClassVouchers,
      transfersIn: enrollment.transfersTo || [],
      transfersOut: enrollment.transfersFrom || [],
      creditResetOffset: targetOffset,
      creditResetEvents: syntheticResetEvents,
      attendances: applicableAtts,
      lessons: applicableLessons,
      catchUps: applicableCatchUps,
      enrolledAt: enrollment.enrolledAt,
      enrollmentStatus: enrollment.status,
      ...(isFormation
        ? {
            totalPaidFormation: totalPaidFormationAll,
            effectiveFormationLevelPrice: effectiveFormationPrice,
          }
        : {}),
    });

    if (postPayBreakdown.hasUnsettledDebt) {
      return {
        success: false,
        reinstated: false,
        blockedByDebt: true,
        creditResetOffset: enrollment.creditResetOffset || 0,
        rawCredit: postPayBreakdown.netSessionsAfterClearance,
        enrollmentId: enrollment.id,
        className: c.name,
        studentName: student.name,
        debtBreakdown: postPayBreakdown,
      };
    }

    await client.enrollment.update({
      where: { id: enrollment.id },
      data: {
        status: "ACTIVE",
        payerStatus: preservedPayerStatus,
        creditResetOffset: targetOffset,
      },
    });

    try {
      await client.auditLog.create({
        data: {
          entityType: "ENROLLMENT",
          entityId: String(enrollment.id),
          action: "REINSTATE_ENROLLMENT",
          branchId: c.branchId,
          userId: params.actorId || "system",
          userName: params.actorName || "Système",
          oldValue: `status:SUSPENDED,priorCredit:${-debtBreakdown.forgivableTrailingAbsenceCount}`,
          newValue: `status:ACTIVE,payerStatus:${preservedPayerStatus},creditResetOffset:${targetOffset}`,
          details: `Rétablissement automatique (Paiement) dans "${c.name}". ${
            debtBreakdown.forgivableTrailingAbsenceCount > 0
              ? `Absences de suspension (${debtBreakdown.forgivableTrailingAbsenceCount} séances) effacées.`
              : `Dette antérieure réglée par paiement.`
          }`,
        },
      });
    } catch (auditErr) {
      console.warn("Audit log creation skipped:", auditErr);
    }

    safeRevalidatePath(`/list/students/${params.studentId}`);
    safeRevalidatePath("/list/students");
    safeRevalidatePath("/list/payments");
    safeRevalidatePath(`/list/payments/class/${c.id}`);
    safeRevalidatePath(`/list/classes/${c.id}`);
    safeRevalidatePath(`/list/attendance/class/${c.id}`);
    safeRevalidatePath(`/list/attendance/take/${c.id}`);
    safeRevalidatePath("/list/attendance");
    safeRevalidatePath("/admin");

    try {
      const waRevoked = await revokeSettledCreditNotificationsForStudent(
        params.studentId,
        c.id
      );
      if (waRevoked.revokedCount + waRevoked.dismissedCount > 0) {
        safeRevalidatePath("/list/whatsapp-queue");
      }
    } catch (waErr) {
      console.warn("[WA Trigger] unsuspend credit revocation failed:", waErr);
    }

    return {
      success: true,
      reinstated: true,
      blockedByDebt: false,
      creditResetOffset: targetOffset,
      rawCredit: postPayBreakdown.netSessionsAfterClearance,
      enrollmentId: enrollment.id,
      className: c.name,
      studentName: student.name,
      debtBreakdown,
    };
  } catch (err) {
    console.error("unsuspendEnrollmentWithDebtClearance error:", err);
    return {
      success: false,
      reinstated: false,
      blockedByDebt: false,
      creditResetOffset: 0,
      rawCredit: 0,
    };
  }
}

/**
 * Toggle enrollment suspension status (ACTIVE/NORMAL <-> SUSPENDED).
 * Suspended students will not appear on the Take Attendance page or in the Dashboard Paying Students section.
 * When restored from SUSPENDED to NORMAL:
 * - All historical records (attendance, vouchers) remain safely stored.
 * - Previous lesson debts/credits are removed and lessons credit is strictly reset to 0.
 */
export async function toggleEnrollmentSuspensionAction(
  studentId: string,
  enrollmentId: number,
  targetStatus: "SUSPENDED" | "NORMAL"
): Promise<{
  success: boolean;
  error: boolean;
  message: string;
  status?: string;
  payerStatus?: string;
  enrollmentId?: number;
  className?: string;
  blockedByDebt?: boolean;
  debtBreakdown?: SuspensionDebtBreakdown;
}> {
  try {
    const session = await getAuthSession();
    if (!session.userId && !session.isOwner && !session.isOwnerOrAdmin && !session.isBranchAdmin) {
      return {
        success: false,
        error: true,
        message: "Non autorisé / غير مصرح لك بهذا الإجراء",
      };
    }

    const enrollment = await prisma.enrollment.findUnique({
      where: { id: enrollmentId },
      include: {
        class: {
          include: {
            branch: true,
            lessons: {
              where: { isFree: false },
              select: { id: true, startsAt: true, isFree: true },
            },
            vouchers: {
              where: { studentId, isVoided: false },
              include: { refunds: true },
            },
          },
        },
        student: {
          select: {
            id: true,
            name: true,
            registeredBranchId: true,
            payerStatus: true,
            family: {
          include: {
            payerStudent: {
              include: {
                enrollments: { select: { classId: true, status: true } },
              },
            },
          },
        },
            attendances: {
              where: {
                lesson: {
                  classId: { not: undefined },
                  isFree: false,
                },
              },
              include: {
                lesson: {
                  select: { id: true, startsAt: true, isFree: true, classId: true },
                },
              },
            },
          },
        },
        transfersFrom: true,
        transfersTo: true,
      },
    });

    if (!enrollment || enrollment.studentId !== studentId) {
      return {
        success: false,
        error: true,
        message: "Inscription introuvable / التسجيل غير موجود",
      };
    }

    const branchId = enrollment.class.branchId;
    if (!session.isOwner && !session.isBranchAdmin && !session.isOwnerOrAdmin) {
      return {
        success: false,
        error: true,
        message: "Non autorisé / غير مصرح لك بتعديل أفواج هذا الفرع",
      };
    }

    const oldStatus = enrollment.status || "ACTIVE";
    const oldPayerStatus = enrollment.payerStatus || "NORMAL";

    if (targetStatus === "SUSPENDED") {
      // Mark as SUSPENDED
      await prisma.enrollment.update({
        where: { id: enrollmentId },
        data: {
          status: "SUSPENDED",
        },
      });

      // Audit log
      try {
        await prisma.auditLog.create({
          data: {
            entityType: "ENROLLMENT",
            entityId: String(enrollmentId),
            action: "SUSPEND_ENROLLMENT",
            branchId: branchId,
            userId: session.userId || session.rawRole || "system",
            userName: session.userId || session.rawRole || "Admin",
            oldValue: oldStatus,
            newValue: "SUSPENDED",
            details: `Élève suspendu du groupe "${enrollment.class.name}" / تم تعليق التلميذ من فوج "${enrollment.class.name}"`,
          },
        });
      } catch (auditErr) {
        console.warn("Audit log creation skipped:", auditErr);
      }

      safeRevalidatePath(`/list/students/${studentId}`);
      safeRevalidatePath("/list/students");
      safeRevalidatePath("/list/payments");
      safeRevalidatePath(`/list/payments/class/${enrollment.classId}`);
      safeRevalidatePath(`/list/classes/${enrollment.classId}`);
      safeRevalidatePath(`/list/attendance/class/${enrollment.classId}`);
      safeRevalidatePath(`/list/attendance/take/${enrollment.classId}`);
      safeRevalidatePath("/admin");

      return {
        success: true,
        error: false,
        message: `Groupe "${enrollment.class.name}" : élève suspendu avec succès / فوج "${enrollment.class.name}": تم تعليق التلميذ بنجاح`,
        status: "SUSPENDED",
        payerStatus: oldPayerStatus,
        enrollmentId,
      };
    } else {
      // If already active, return immediately without touching credit
      if (oldStatus === "ACTIVE" && oldPayerStatus !== "SUSPENDED") {
        return {
          success: true,
          error: false,
          message: `Groupe "${enrollment.class.name}" : élève déjà actif / التلميذ مفعل بالفعل`,
          status: "ACTIVE",
          payerStatus: oldPayerStatus,
          enrollmentId,
        };
      }

      const res = await unsuspendEnrollmentWithDebtClearance(prisma, {
        studentId,
        classId: enrollment.classId,
        enrollmentId,
        trigger: "MANUAL",
        actorId: session.userId || session.rawRole || "system",
        actorName: session.userId || session.rawRole || "Admin",
        referenceDate: new Date(),
      });

      if (res.blockedByDebt) {
        return {
          success: false,
          error: true,
          blockedByDebt: true,
          debtBreakdown: res.debtBreakdown,
          className: enrollment.class.name,
          status: "SUSPENDED",
          payerStatus: oldPayerStatus,
          enrollmentId,
          message:
            res.message ||
            `Groupe "${enrollment.class.name}" : réactivation bloquée, dettes antérieures à régler d'abord / لا يمكن إلغاء التعليق لوجود ديون قديمة يجب تسويتها أولاً`,
        };
      }

      if (!res.success) {
        return {
          success: false,
          error: true,
          status: oldStatus,
          payerStatus: oldPayerStatus,
          enrollmentId,
          className: enrollment.class.name,
          message:
            res.message ||
            "Erreur lors de la réactivation / حدث خطأ أثناء إعادة تفعيل التلميذ",
        };
      }

      return {
        success: true,
        error: false,
        message: `Groupe "${enrollment.class.name}" : réinscrit avec succès${
          res.debtBreakdown?.forgivableTrailingAbsenceCount
            ? ` (${res.debtBreakdown.forgivableTrailingAbsenceCount} absence(s) de suspension effacée(s))`
            : ""
        } / تم إعادة التلميذ للحالة العادية بنجاح`,
        status: "ACTIVE",
        payerStatus: oldPayerStatus === "SUSPENDED" ? "NORMAL" : oldPayerStatus,
        enrollmentId,
        className: enrollment.class.name,
        debtBreakdown: res.debtBreakdown,
      };
    }
  } catch (err: any) {
    console.error("toggleEnrollmentSuspensionAction error:", err);
    return {
      success: false,
      error: true,
      message: err.message || "Erreur lors de la mise à jour du statut / حدث خطأ أثناء تحديث الحالة",
    };
  }
}

export interface BiometricScanBillingQueryItem {
  scanId: number;
  studentId: string;
  classId?: number | null;
  lessonId?: number | null;
  status?: string | null;
  nextLessonInfo?: string | null;
}

export interface BiometricScanLiveBillingInfo {
  scanId: number;
  studentId: string;
  studentName: string;
  globalNumber: number | null;
  resolvedClassId: number | null;
  resolvedClassName: string | null;
  isFormation: boolean;
  formationPrice: number;
  totalPaidFormation: number;
  formationRemaining: number;
  isFormationPaidInFull: boolean;
  isFormationPartiallyPaid: boolean;
  payerStatus: string;
  isNonPayer: boolean;
  isSchoolFeesOnly: boolean;
  isDiscounted?: boolean;
  discountType?: string | null;
  discountValue?: number | null;
  discountLabel?: string | null;
  hasPayerSibling: boolean;
  isSiblingWaived: boolean;
  hasSiblingDiscount: boolean;
  siblingDiscountPct: number;
  isPayerSiblingPaid: boolean;
  payerRemainingCredit: number | null;
  remainingCredits: number | null;
  inscriptionStatus: "PAID" | "WAIVED" | "UNPAID" | null;
}

export async function getBiometricScansLiveBillingAction(
  items: BiometricScanBillingQueryItem[]
): Promise<{
  success: boolean;
  byScanId: Record<number, BiometricScanLiveBillingInfo>;
}> {
  try {
    if (!Array.isArray(items) || items.length === 0) {
      return { success: true, byScanId: {} };
    }

    const uniqueStudentIds = Array.from(
      new Set(
        items
          .map((i) => i.studentId)
          .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      )
    );

    if (uniqueStudentIds.length === 0) {
      return { success: true, byScanId: {} };
    }

    const students = await prisma.student.findMany({
      where: {
        id: { in: uniqueStudentIds },
      },
      include: {
        family: {
          include: {
            payerStudent: {
              include: {
                enrollments: {
                  include: {
                    payerHistory: { orderBy: { effectiveFrom: "asc" } },
                    transfersFrom: true,
                    transfersTo: {
                      include: {
                        fromEnrollment: {
                          include: {
                            class: { select: { id: true, pricePerCycle: true } },
                          },
                        },
                      },
                    },
                    class: {
                      include: {
                        FormationLevel: true,
                        teacherClassRates: true,
                        teacher: {
                          include: {
                            TeacherPayRate: {
                              orderBy: { effectiveFrom: "desc" },
                              take: 1,
                            },
                          },
                        },
                      },
                    },
                  },
                },
                vouchers: {
                  where: { isVoided: false },
                  include: { refunds: true },
                },
                attendances: {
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
                },
                catchUpAttendances: {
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
                },
              },
            },
          },
        },
        enrollments: {
          include: {
            payerHistory: { orderBy: { effectiveFrom: "asc" } },
            transfersFrom: true,
            transfersTo: {
              include: {
                fromEnrollment: {
                  include: {
                    class: { select: { id: true, name: true, pricePerCycle: true } },
                  },
                },
              },
            },
            class: {
              include: {
                FormationLevel: true,
                teacherClassRates: true,
                teacher: {
                  include: {
                    TeacherPayRate: {
                      orderBy: { effectiveFrom: "desc" },
                      take: 1,
                    },
                  },
                },
              },
            },
          },
        },
        vouchers: {
          where: { isVoided: false },
          include: {
            refunds: true,
            class: {
              select: {
                id: true,
                isFormation: true,
                formationLevelId: true,
                FormationLevel: true,
              },
            },
          },
        },
        attendances: {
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
        },
        catchUpAttendances: {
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
        },
      },
    });

    const studentMap = new Map<string, (typeof students)[number]>();
    for (const s of students) {
      studentMap.set(s.id, s);
    }

    const byScanId: Record<number, BiometricScanLiveBillingInfo> = {};

    for (const item of items) {
      const student = studentMap.get(item.studentId);
      if (!student) continue;

      const allEnrollments = student.enrollments || [];
      const activeEnrollments = allEnrollments.filter(
        (e: any) => (e.status === "ACTIVE" || !e.status) && !isClassInactive(e.class)
      );

      // Resolve target enrollment for this scan
      let targetEnrollment: any = null;
      if (item.classId) {
        targetEnrollment =
          activeEnrollments.find((e: any) => Number(e.classId) === Number(item.classId)) ||
          allEnrollments.find((e: any) => Number(e.classId) === Number(item.classId)) ||
          null;
      }

      // If scan was a cross-group catch-up (e.g., item.lessonId was a catch-up lesson in another group),
      // find the student's home group enrollment from catchUpAttendances
      if (!targetEnrollment && item.lessonId) {
        const matchingCatchUp = (student.catchUpAttendances || []).find(
          (cu: any) => Number(cu.catchUpLessonId) === Number(item.lessonId)
        );
        if (matchingCatchUp?.missedLesson?.classId) {
          const homeClassId = Number(matchingCatchUp.missedLesson.classId);
          targetEnrollment =
            activeEnrollments.find((e: any) => Number(e.classId) === homeClassId) ||
            allEnrollments.find((e: any) => Number(e.classId) === homeClassId) ||
            null;
        }
      }

      // If still no targetEnrollment (e.g., NO_UPCOMING_GROUP where classId is null),
      // match against nextLessonInfo class name or pick primary active enrollment
      if (!targetEnrollment && activeEnrollments.length > 0) {
        if (item.nextLessonInfo) {
          const matchedByNextInfo = activeEnrollments.find(
            (e: any) => e.class?.name && String(item.nextLessonInfo).includes(String(e.class.name))
          );
          if (matchedByNextInfo) {
            targetEnrollment = matchedByNextInfo;
          }
        }
        if (!targetEnrollment) {
          targetEnrollment = activeEnrollments[0];
        }
      }

      if (!targetEnrollment && allEnrollments.length > 0) {
        targetEnrollment = allEnrollments[0];
      }

      const targetClass = targetEnrollment?.class || null;
      const resolvedClassId: number | null = targetClass?.id ?? (item.classId ? Number(item.classId) : null);
      const resolvedClassName: string | null = targetClass?.name ?? null;

      const isFormation = Boolean(
        targetClass?.isFormation ||
          targetClass?.FormationLevel ||
          targetClass?.formationLevelId
      );
      const enrPayerStatus: string =
        targetEnrollment?.payerStatus || student.payerStatus || "NORMAL";
      const isNonPayer =
        enrPayerStatus === "NON_PAYER" ||
        enrPayerStatus === "FREE_ALL" ||
        enrPayerStatus === "FREE_TUITION";
      const isSchoolFeesOnly = enrPayerStatus === "SCHOOL_FEES_ONLY";
      const isDiscounted = enrPayerStatus === "DISCOUNTED";
      const enrDiscountType: string | null = targetEnrollment?.discountType ?? null;
      const enrDiscountValue: number | null =
        targetEnrollment?.discountValue !== undefined && targetEnrollment?.discountValue !== null
          ? Number(targetEnrollment.discountValue)
          : null;
      const discountLabel = isDiscounted
        ? formatDiscountBadgeLabel(enrDiscountType, enrDiscountValue, "fr")
        : null;

      const baseFormationPrice = isFormation
        ? Number(targetClass?.FormationLevel?.lumpSumPrice ?? targetClass?.pricePerCycle ?? 0)
        : 0;
      const formationPrice = isFormation
        ? isDiscounted
          ? computeStudentSessionFee({
              payerStatus: "DISCOUNTED",
              discountType: enrDiscountType,
              discountValue: enrDiscountValue,
              pricePerCycle: baseFormationPrice,
              isFormation: true,
            }).studentCycleFee
          : baseFormationPrice
        : 0;

      const hasPayerSiblingInFamily = Boolean(
        student.family?.payerStudentId &&
          student.family.payerStudentId !== student.id
      );

      const isPayerInThisClass = Boolean(
        hasPayerSiblingInFamily &&
          resolvedClassId &&
          (student.family as any)?.payerStudent?.enrollments?.some(
            (pe: any) =>
              Number(pe.classId) === Number(resolvedClassId) &&
              (pe.status === "ACTIVE" || !pe.status)
          )
      );

      let isPayerActiveAndPaid = false;
      let payerRemainingCredit: number | null = null;
      if (isPayerInThisClass && resolvedClassId && (student.family as any)?.payerStudent) {
        const payerRes = resolvePayerCredit({
          payerStudent: (student.family as any).payerStudent,
          classId: resolvedClassId,
          classPricePerCycle: isFormation
            ? formationPrice
            : Number(targetClass?.pricePerCycle || 0),
          isFormation,
        });
        isPayerActiveAndPaid = payerRes.isPayerActiveAndPaid;
        payerRemainingCredit = payerRes.netSessions;
      }

      const rawFamilyDiscountPct = isPayerInThisClass
        ? Number((student.family as any)?.discountPercentage ?? 50)
        : 0;
      const isSiblingWaived = isPayerInThisClass && rawFamilyDiscountPct >= 100;
      const hasSiblingDiscount =
        !isFormation &&
        isPayerInThisClass &&
        rawFamilyDiscountPct > 0 &&
        rawFamilyDiscountPct < 100;

      // Vouchers for this class
      const activeClassVouchers = (student.vouchers || []).filter(
        (v: any) =>
          !v.isVoided &&
          !v.isRefund &&
          (resolvedClassId
            ? Number(v.classId) === Number(resolvedClassId) || !v.classId
            : true)
      );

      const formationVouchers = activeClassVouchers.filter(
        (v: any) => v.paymentType === "FORMATION"
      );
      const tuitionVouchers = activeClassVouchers.filter(
        (v: any) => v.paymentType === "TUITION_4SESSION"
      );

      let totalPaidFormation = 0;
      if (isFormation) {
        formationVouchers.forEach((v: any) => {
          const vAmount = Number(v.amount || 0);
          const vRefunded =
            (v.refunds || []).reduce(
              (sum: number, r: any) => sum + Number(r.amount || 0),
              0
            ) || 0;
          totalPaidFormation += Math.max(0, vAmount - vRefunded);
        });
        if (totalPaidFormation === 0 && tuitionVouchers.length > 0) {
          tuitionVouchers.forEach((v: any) => {
            const vAmount = Number(v.amount || 0);
            const vRefunded =
              (v.refunds || []).reduce(
                (sum: number, r: any) => sum + Number(r.amount || 0),
                0
              ) || 0;
            totalPaidFormation += Math.max(0, vAmount - vRefunded);
          });
        }
      }

      const formationRemaining = isFormation
        ? Math.max(0, formationPrice - totalPaidFormation)
        : 0;
      const isFormationPaidInFull =
        isFormation && formationPrice > 0 && totalPaidFormation >= formationPrice;
      const isFormationPartiallyPaid =
        isFormation && totalPaidFormation > 0 && totalPaidFormation < formationPrice;

      // Compute Inscription Fee Status
      let inscriptionStatus: "PAID" | "WAIVED" | "UNPAID" | null = null;
      if (resolvedClassId && targetClass) {
        const paidInscRegularClassIds = new Set<number>();
        for (const v of student.vouchers || []) {
          if (v.paymentType === "INSCRIPTION" && !v.isVoided && !v.isRefund) {
            const cid = v.classId || v.class?.id;
            if (cid) {
              const vAmount = Number(v.amount || 0);
              const vRefunded =
                (v.refunds || []).reduce(
                  (rSum: number, r: any) => rSum + Number(r.amount || 0),
                  0
                ) || 0;
              if (Math.max(0, vAmount - vRefunded) > 0) {
                const isVoucherFormation = Boolean(
                  v.class?.isFormation ||
                    v.class?.FormationLevel ||
                    v.class?.formationLevelId
                );
                if (!isVoucherFormation) {
                  paidInscRegularClassIds.add(Number(cid));
                }
              }
            }
          }
        }

        const inscRes = computeEnrollmentInscriptionStatus({
          enrollment: targetEnrollment,
          classData: {
            id: resolvedClassId,
            isFormation,
            inscriptionFee: targetClass?.inscriptionFee,
          },
          vouchers: student.vouchers || [],
          paidInscClassIds: paidInscRegularClassIds,
          allEnrollments,
        });

        inscriptionStatus = inscRes.isInscriptionPaid
          ? "PAID"
          : inscRes.isInscriptionWaived
          ? "WAIVED"
          : "UNPAID";
      }

      // Compute exact remaining sessions (unclamped netSessions, including negative values like -1, -2, etc.)
      let remainingCredits: number | null = null;
      if (resolvedClassId && targetClass) {
        const teacherId = targetClass.teacherId || targetClass.teacher?.id;
        const teacherClassOverride = (targetClass.teacherClassRates as any[])?.find(
          (tcr: any) => tcr.teacherId === teacherId
        )?.percentage;
        const teacherPercentage =
          teacherClassOverride != null
            ? Number(teacherClassOverride)
            : targetClass.teacher?.TeacherPayRate?.[0]?.percentageOfSessionFee
            ? Number(targetClass.teacher.TeacherPayRate[0].percentageOfSessionFee)
            : null;

        const filteredAttendances = (student.attendances || []).filter((att: any) => {
          if (!att.lesson || att.lesson.isFree || att.isRevisionVisitor) return false;
          const isDirectClass = Number(att.lesson.classId) === Number(resolvedClassId);
          const isGroupLesson = att.lesson.lessonGroups?.some(
            (lg: any) => Number(lg.classId) === Number(resolvedClassId)
          );
          if (!isDirectClass && !isGroupLesson) return false;

          if (
            targetEnrollment &&
            !isLessonApplicableToEnrollment(
              {
                ...att.lesson,
                hasExplicitAttendance: att.status === "PRESENT",
                status: att.status,
              },
              resolvedClassId,
              { ...targetEnrollment, student } as any
            )
          ) {
            return false;
          }
          return true;
        });

        const classCatchUps = (student.catchUpAttendances || []).filter(
          (cu: any) =>
            cu.recordedBy !== "transfer" &&
            (Number(cu.missedLesson?.classId) === Number(resolvedClassId) ||
              cu.missedLesson?.lessonGroups?.some(
                (lg: any) => Number(lg.classId) === Number(resolvedClassId)
              ))
        );

        const creditMetrics = computeStudentCreditAndSessions({
          pricePerCycle: isFormation
            ? formationPrice
            : Number(targetClass.pricePerCycle || 0),
          isFormation,
          payerStatus: enrPayerStatus,
          discountType: enrDiscountType,
          discountValue: enrDiscountValue,
          payerHistory: targetEnrollment?.payerHistory,
          siblingDiscountPercentage: rawFamilyDiscountPct,
          isSiblingWaived,
          isPayerSiblingPaid: isPayerActiveAndPaid,
          isPayerActiveAndPaid,
          payerRemainingCredit:
            isSiblingWaived && !isDiscounted ? payerRemainingCredit : undefined,
          teacherPercentage,
          tuitionVouchers,
          transfersIn: targetEnrollment?.transfersTo || [],
          transfersOut: targetEnrollment?.transfersFrom || [],
          creditResetOffset: Number(targetEnrollment?.creditResetOffset || 0),
          attendances: filteredAttendances,
          catchUps: classCatchUps,
          enrolledAt: targetEnrollment?.enrolledAt,
          enrollmentStatus: targetEnrollment?.status,
        });

        if (isFormation) {
          remainingCredits = null;
        } else if (creditMetrics.isSiblingWaived) {
          remainingCredits = payerRemainingCredit ?? 0;
        } else {
          remainingCredits = creditMetrics.netSessions;
        }
      }

      byScanId[item.scanId] = {
        scanId: item.scanId,
        studentId: student.id,
        studentName: student.name,
        globalNumber: student.globalNumber,
        resolvedClassId,
        resolvedClassName,
        isFormation,
        formationPrice,
        totalPaidFormation,
        formationRemaining,
        isFormationPaidInFull,
        isFormationPartiallyPaid,
        payerStatus: enrPayerStatus,
        isNonPayer,
        isSchoolFeesOnly,
        isDiscounted,
        discountType: enrDiscountType,
        discountValue: enrDiscountValue,
        discountLabel,
        hasPayerSibling: isPayerInThisClass,
        isSiblingWaived: !isDiscounted && isSiblingWaived,
        hasSiblingDiscount: !isDiscounted && hasSiblingDiscount,
        siblingDiscountPct: rawFamilyDiscountPct,
        isPayerSiblingPaid: isPayerActiveAndPaid,
        payerRemainingCredit,
        remainingCredits,
        inscriptionStatus,
      };
    }

    return serializeForClient({
      success: true,
      byScanId,
    });
  } catch (err) {
    console.error("getBiometricScansLiveBillingAction error:", err);
    return { success: false, byScanId: {} };
  }
}


