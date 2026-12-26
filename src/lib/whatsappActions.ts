"use server";

import prisma from "@/lib/prisma";
import { getAuthSession } from "@/lib/auth";
import { revalidatePath } from "next/cache";
import {
  getOrCreateWhatsAppConfig,
  listWhatsAppTemplates,
  evaluateStudentWhatsAppCredit,
  evaluateStudentsWhatsAppCreditBatch,
  whatsappCreditKey,
  buildStudentPhoneCandidates,
  normalizeAlgerianPhone,
  canSessionLinkWhatsApp,
  getOutdatedNotificationReason,
  isStudentActiveForWhatsApp,
  filterActiveStudentNotifications,
  PhoneCandidate,
  WhatsAppCreditEvaluation,
} from "./whatsappUtils";
import { getAlgiersDayBounds, getAlgiersTodayDateString } from "./algiersDate";
import { Prisma, WhatsAppMode, WhatsAppTriggerType } from "@prisma/client";

const DIRECT_BRIDGE_URL = process.env.WHATSAPP_BRIDGE_URL?.trim() || "";
const BRIDGE_API_KEY = process.env.WHATSAPP_BRIDGE_SECRET || "massinissa_secret_key_2026";
const STATE_SETTING_KEY = "WHATSAPP_BRIDGE_STATE";
const CMD_SETTING_KEY = "WHATSAPP_BRIDGE_CMD";

async function readSyncedBridgeState(): Promise<{
  isConnected: boolean;
  phone: string | null;
  name: string | null;
  qr: string | null;
  pairingCode: string | null;
  pairingPhone: string | null;
  lastDisconnectCode: number | null;
  bridgeOnline: boolean;
}> {
  try {
    const row = await prisma.setting.findUnique({ where: { id: STATE_SETTING_KEY } });
    if (!row?.value) {
      return {
        isConnected: false,
        phone: null,
        name: null,
        qr: null,
        pairingCode: null,
        pairingPhone: null,
        lastDisconnectCode: null,
        bridgeOnline: false,
      };
    }
    const parsed = JSON.parse(row.value);
    const updatedAtMs = parsed.updatedAt ? new Date(parsed.updatedAt).getTime() : 0;
    const isFresh = Date.now() - updatedAtMs < 90 * 1000;
    return {
      isConnected: Boolean(parsed.isConnected) && isFresh,
      phone: parsed.phone || null,
      name: parsed.name || null,
      qr: isFresh && !parsed.isConnected ? parsed.qr || null : null,
      pairingCode: isFresh && !parsed.isConnected ? parsed.pairingCode || null : null,
      pairingPhone: isFresh && !parsed.isConnected ? parsed.pairingPhone || null : null,
      lastDisconnectCode: isFresh && parsed.lastDisconnectCode ? Number(parsed.lastDisconnectCode) : null,
      bridgeOnline: isFresh,
    };
  } catch {
    return {
      isConnected: false,
      phone: null,
      name: null,
      qr: null,
      pairingCode: null,
      pairingPhone: null,
      lastDisconnectCode: null,
      bridgeOnline: false,
    };
  }
}

/**
 * Retrieves the global WhatsApp configuration and live bridge status.
 * Supports both Cloud-Sync mode (Vercel + standalone wa-bridge) and Direct mode (local/OCI).
 */
export async function getWhatsAppStatusAction() {
  const session = await getAuthSession();
  const [config, templates, syncedState] = await Promise.all([
    getOrCreateWhatsAppConfig(),
    listWhatsAppTemplates(),
    readSyncedBridgeState(),
  ]);

  let liveStatus = { ...syncedState };

  if (DIRECT_BRIDGE_URL) {
    try {
      const res = await fetch(`${DIRECT_BRIDGE_URL}/api/session/status`, {
        headers: { "x-api-key": BRIDGE_API_KEY },
        cache: "no-store",
        signal: AbortSignal.timeout(6000),
      });

      if (res.ok) {
        const data = await res.json();
        liveStatus = {
          ...liveStatus,
          isConnected: Boolean(data.isConnected),
          phone: data.phone || config.connectedPhone,
          name: data.name || config.connectedName,
          qr: data.qr || null,
          bridgeOnline: true,
        };

        if (data.isConnected !== config.isConnected) {
          await prisma.whatsAppConfig.update({
            where: { id: "GLOBAL" },
            data: {
              isConnected: Boolean(data.isConnected),
              connectedPhone: data.phone || null,
              connectedName: data.name || null,
            },
          });
        }
      }
    } catch {
      // Fallback to syncedState from Cloud-Sync
    }
  }

  const canLink = await canSessionLinkWhatsApp(session);

  return {
    isOwner: session.isOwner,
    canLinkWhatsApp: canLink,
    config,
    templates,
    liveStatus: canLink ? liveStatus : { ...liveStatus, qr: null, pairingCode: null },
  };
}

/**
 * Requests an 8-character WhatsApp pairing code for the school phone number
 * (bypasses iOS camera QR expiration/handshake issues).
 * Permitted for OWNER and ANNEX branch admin account.
 */
export async function requestWhatsAppPairingCodeAction(rawPhone: string) {
  const session = await getAuthSession();
  const canLink = await canSessionLinkWhatsApp(session);
  if (!canLink) {
    return {
      success: false,
      message:
        "Action réservée au propriétaire et à la branche ANNEX / هذا الإجراء متاح للمالك وفرع ANNEX فقط.",
    };
  }

  const normPhone = normalizeAlgerianPhone(rawPhone);
  if (!normPhone) {
    return {
      success: false,
      message:
        "Numéro de téléphone invalide. Exemple : 0555 12 34 56 ou 213555123456 / رقم الهاتف غير صالح.",
    };
  }

  const state = await readSyncedBridgeState();
  if (!state.bridgeOnline) {
    return {
      success: false,
      message:
        "Le pont WhatsApp est hors ligne sur le PC principal / جسر واتساب غير متصل على الحاسوب الرئيسي.",
    };
  }

  await prisma.setting.upsert({
    where: { id: CMD_SETTING_KEY },
    update: { value: `PAIR_CODE:${normPhone}` },
    create: { id: CMD_SETTING_KEY, value: `PAIR_CODE:${normPhone}` },
  });

  return {
    success: true,
    phone: normPhone,
    message:
      "Demande envoyée au pont... Le code à 8 caractères va apparaître dans quelques secondes / تم إرسال الطلب، سيظهر الرمز بعد ثوانٍ.",
  };
}

/**
 * Resets the unpaired WhatsApp session on the bridge to force a clean fresh QR code.
 * Permitted for OWNER and ANNEX branch admin account.
 */
export async function resetWhatsAppQrAction() {
  const session = await getAuthSession();
  const canLink = await canSessionLinkWhatsApp(session);
  if (!canLink) {
    return {
      success: false,
      message: "Action réservée au propriétaire et à la branche ANNEX",
    };
  }

  await prisma.setting.upsert({
    where: { id: CMD_SETTING_KEY },
    update: { value: "RESET_SESSION" },
    create: { id: CMD_SETTING_KEY, value: "RESET_SESSION" },
  });

  return {
    success: true,
    message: "Réinitialisation en cours... Un nouveau QR Code propre arrive dans ~4 secondes.",
  };
}

/**
 * Updates WhatsApp operational configuration, modes, trigger toggles, and anti-ban settings.
 * Message templates are managed dynamically via `saveWhatsAppTemplateAction` / `setActiveWhatsAppTemplateAction`.
 * STRICTLY OWNER-ONLY.
 */
export async function updateWhatsAppConfigAction(data: {
  mode: WhatsAppMode;
  enableAbsenceTrigger: boolean;
  enableCreditZeroTrigger: boolean;
  enablePreLesson24hTrigger: boolean;
  enableSpecialLessonTrigger: boolean;
  enableTeacherAbsentTrigger?: boolean;
  minIntervalSeconds?: number;
  maxIntervalSeconds?: number;
  quietHoursEnabled?: boolean;
  quietHoursStart?: string;
  quietHoursEnd?: string;
}) {
  const session = await getAuthSession();
  if (!session.isOwner) {
    return {
      success: false,
      message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط.",
    };
  }

  try {
    const updated = await prisma.whatsAppConfig.upsert({
      where: { id: "GLOBAL" },
      update: {
        mode: data.mode,
        enableAbsenceTrigger: data.enableAbsenceTrigger,
        enableCreditZeroTrigger: data.enableCreditZeroTrigger,
        enablePreLesson24hTrigger: data.enablePreLesson24hTrigger,
        enableSpecialLessonTrigger: data.enableSpecialLessonTrigger,
        ...(data.enableTeacherAbsentTrigger !== undefined
          ? { enableTeacherAbsentTrigger: data.enableTeacherAbsentTrigger }
          : {}),
        minIntervalSeconds: Math.max(20, Number(data.minIntervalSeconds ?? 20)),
        maxIntervalSeconds: Math.max(
          Math.max(20, Number(data.minIntervalSeconds ?? 20)) + 15,
          Number(data.maxIntervalSeconds ?? 40)
        ),
        quietHoursEnabled: data.quietHoursEnabled ?? true,
        quietHoursStart: data.quietHoursStart ?? "22:00",
        quietHoursEnd: data.quietHoursEnd ?? "08:00",
      },
      create: {
        id: "GLOBAL",
        mode: data.mode,
        enableAbsenceTrigger: data.enableAbsenceTrigger,
        enableCreditZeroTrigger: data.enableCreditZeroTrigger,
        enablePreLesson24hTrigger: data.enablePreLesson24hTrigger,
        enableSpecialLessonTrigger: data.enableSpecialLessonTrigger,
        enableTeacherAbsentTrigger: data.enableTeacherAbsentTrigger ?? true,
      },
    });

    revalidatePath("/admin/configuration");
    revalidatePath("/list/whatsapp-queue");

    return {
      success: true,
      config: updated,
      message: "Configuration WhatsApp mise à jour avec succès / تم تحديث الإعدادات بنجاح.",
    };
  } catch (err: any) {
    console.error("updateWhatsAppConfigAction error:", err);
    return { success: false, message: err?.message || "Erreur de mise à jour" };
  }
}

/**
 * Creates or updates a dynamic WhatsApp message template stored in PostgreSQL.
 * If `isActive` is true (or this is the first template for its trigger), it becomes the active template for that trigger.
 * STRICTLY OWNER-ONLY.
 */
export async function saveWhatsAppTemplateAction(data: {
  id?: string;
  triggerType: WhatsAppTriggerType;
  locale: string;
  name: string;
  body: string;
  isActive?: boolean;
}) {
  const session = await getAuthSession();
  if (!session.isOwner) {
    return {
      success: false,
      message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط.",
    };
  }

  const validTriggers = Object.values(WhatsAppTriggerType);
  if (!validTriggers.includes(data.triggerType)) {
    return { success: false, message: "Type de déclencheur invalide / نوع التنبيه غير صالح." };
  }

  const locale = data.locale === "fr" ? "fr" : "ar";
  const name = String(data.name || "").trim();
  const body = String(data.body || "").trim();

  if (!name) {
    return { success: false, message: "Le nom du modèle est requis / اسم القالب مطلوب." };
  }
  if (!body) {
    return { success: false, message: "Le contenu du message est requis / نص القالب مطلوب." };
  }

  try {
    const saved = await prisma.$transaction(async (tx) => {
      let makeActive = Boolean(data.isActive);
      if (!data.id && !makeActive) {
        const existingActive = await tx.whatsAppMessageTemplate.findFirst({
          where: { triggerType: data.triggerType, isActive: true },
          select: { id: true },
        });
        if (!existingActive) {
          makeActive = true;
        }
      }

      if (makeActive) {
        await tx.whatsAppMessageTemplate.updateMany({
          where: {
            triggerType: data.triggerType,
            ...(data.id ? { id: { not: data.id } } : {}),
          },
          data: { isActive: false },
        });
      }

      if (data.id) {
        return tx.whatsAppMessageTemplate.update({
          where: { id: data.id },
          data: {
            triggerType: data.triggerType,
            locale,
            name,
            body,
            isActive: makeActive,
          },
        });
      }

      return tx.whatsAppMessageTemplate.create({
        data: {
          triggerType: data.triggerType,
          locale,
          name,
          body,
          isActive: makeActive,
        },
      });
    });

    const templates = await listWhatsAppTemplates();
    revalidatePath("/admin/configuration");
    revalidatePath("/list/whatsapp-queue");

    return {
      success: true,
      template: saved,
      templates,
      message: "Modèle WhatsApp enregistré avec succès / تم حفظ قالب الرسالة بنجاح.",
    };
  } catch (err: any) {
    console.error("saveWhatsAppTemplateAction error:", err);
    return { success: false, message: err?.message || "Erreur lors de l'enregistrement du modèle" };
  }
}

/**
 * Sets a specific database template as the active template for its trigger type.
 * STRICTLY OWNER-ONLY.
 */
export async function setActiveWhatsAppTemplateAction(templateId: string) {
  const session = await getAuthSession();
  if (!session.isOwner) {
    return {
      success: false,
      message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط.",
    };
  }

  try {
    const target = await prisma.whatsAppMessageTemplate.findUnique({
      where: { id: templateId },
    });
    if (!target) {
      return { success: false, message: "Modèle introuvable / القالب غير موجود." };
    }

    await prisma.$transaction([
      prisma.whatsAppMessageTemplate.updateMany({
        where: { triggerType: target.triggerType, id: { not: templateId } },
        data: { isActive: false },
      }),
      prisma.whatsAppMessageTemplate.update({
        where: { id: templateId },
        data: { isActive: true },
      }),
    ]);

    const templates = await listWhatsAppTemplates();
    revalidatePath("/admin/configuration");

    return {
      success: true,
      templates,
      message: "Modèle activé pour ce déclencheur / تم تفعيل القالب بنجاح.",
    };
  } catch (err: any) {
    console.error("setActiveWhatsAppTemplateAction error:", err);
    return { success: false, message: err?.message || "Erreur lors de l'activation" };
  }
}

/**
 * Deletes a configured WhatsApp message template from PostgreSQL.
 * STRICTLY OWNER-ONLY.
 */
export async function deleteWhatsAppTemplateAction(templateId: string) {
  const session = await getAuthSession();
  if (!session.isOwner) {
    return {
      success: false,
      message: "Action réservée au propriétaire / هذا الإجراء متاح للمالك فقط.",
    };
  }

  try {
    await prisma.whatsAppMessageTemplate.delete({
      where: { id: templateId },
    });

    const templates = await listWhatsAppTemplates();
    revalidatePath("/admin/configuration");

    return {
      success: true,
      templates,
      message: "Modèle supprimé / تم حذف القالب بنجاح.",
    };
  } catch (err: any) {
    console.error("deleteWhatsAppTemplateAction error:", err);
    return { success: false, message: err?.message || "Erreur lors de la suppression" };
  }
}

/**
 * Disconnects the linked WhatsApp mobile device.
 * Permitted for OWNER and ANNEX branch admin account.
 */
export async function disconnectWhatsAppSessionAction() {
  const session = await getAuthSession();
  const canLink = await canSessionLinkWhatsApp(session);
  if (!canLink) {
    return {
      success: false,
      message: "Action réservée au propriétaire et à la branche ANNEX",
    };
  }

  try {
    // Queue remote DISCONNECT command for standalone wa-bridge (executed within ~4s)
    await Promise.all([
      prisma.setting.upsert({
        where: { id: CMD_SETTING_KEY },
        update: { value: "DISCONNECT" },
        create: { id: CMD_SETTING_KEY, value: "DISCONNECT" },
      }),
      prisma.setting
        .upsert({
          where: { id: STATE_SETTING_KEY },
          update: {
            value: JSON.stringify({
              isConnected: false,
              phone: null,
              name: null,
              qr: null,
              updatedAt: new Date().toISOString(),
            }),
          },
          create: {
            id: STATE_SETTING_KEY,
            value: JSON.stringify({
              isConnected: false,
              phone: null,
              name: null,
              qr: null,
              updatedAt: new Date().toISOString(),
            }),
          },
        })
        .catch(() => {}),
      prisma.whatsAppConfig.update({
        where: { id: "GLOBAL" },
        data: {
          isConnected: false,
          connectedPhone: null,
          connectedName: null,
          lastDisconnectedAt: new Date(),
        },
      }),
    ]);

    if (DIRECT_BRIDGE_URL) {
      await fetch(`${DIRECT_BRIDGE_URL}/api/session/disconnect`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": BRIDGE_API_KEY,
        },
        signal: AbortSignal.timeout(5000),
      }).catch(() => {});
    }

    revalidatePath("/admin/configuration");
    return {
      success: true,
      message:
        "Session WhatsApp déconnectée. Un nouveau QR Code va s'afficher dans quelques secondes.",
    };
  } catch (err: any) {
    return { success: false, message: err?.message || "Erreur lors de la déconnexion" };
  }
}

const ANTIBAN_HOURLY_CAP = Number(process.env.WHATSAPP_HOURLY_CAP || 20);
const ANTIBAN_DAILY_CAP = Number(process.env.WHATSAPP_DAILY_CAP || 100);
const BULK_SEND_MAX_PER_CLICK = 15;

function buildWhatsAppSearchOrClause(
  search?: string
): Prisma.WhatsAppNotificationWhereInput[] | undefined {
  if (!search?.trim()) return undefined;
  const term = search.trim();
  const numericTerm = /^\d+$/.test(term) ? Number(term) : null;
  return [
    { student: { name: { contains: term, mode: "insensitive" } } },
    { student: { phone: { contains: term } } },
    ...(numericTerm !== null ? [{ student: { globalNumber: numericTerm } }] : []),
    { recipientPhone: { contains: term } },
    { class: { name: { contains: term, mode: "insensitive" } } },
    { class: { teacher: { name: { contains: term, mode: "insensitive" } } } },
    { lesson: { teacher: { name: { contains: term, mode: "insensitive" } } } },
    { messageContent: { contains: term, mode: "insensitive" } },
  ];
}

/**
 * Fetches the branch-scoped WhatsApp outbox queue.
 * Defaults to TODAY (Africa/Algiers) day-by-day view so outdated cases are isolated,
 * with by-group filtering and search across students, teachers, groups, matricules, and phones.
 * `pendingCount` reflects ONLY the sendable cases matching ALL active filters.
 */
export async function getBranchWhatsAppQueueAction(params: {
  branchId?: number;
  date?: string; // "YYYY-MM-DD" (Africa/Algiers) or "ALL"
  classId?: number | "ALL";
  triggerType?: WhatsAppTriggerType | "ALL";
  status?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}) {
  const session = await getAuthSession();
  if (!session.userId && !session.rawRole) {
    return { success: false, items: [], total: 0, message: "Non autorisé" };
  }

  const page = Math.max(1, params.page || 1);
  const pageSize = Math.min(50, params.pageSize || 20);
  const skip = (page - 1) * pageSize;

  let branchFilter: any = {};
  if (params.branchId && params.branchId > 0) {
    if (!session.isOwner && !session.branchIds.includes(params.branchId)) {
      return { success: false, items: [], total: 0, message: "Accès refusé pour ce siège" };
    }
    branchFilter = { branchId: params.branchId };
  } else if (!session.isOwner) {
    branchFilter = { branchId: { in: session.branchIds } };
  }

  const todayStr = getAlgiersTodayDateString();
  const effectiveDate = params.date === undefined ? todayStr : params.date;
  let dateFilter: any = {};
  if (effectiveDate && effectiveDate !== "ALL" && /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) {
    const { startUtc, endUtc } = getAlgiersDayBounds(effectiveDate);
    dateFilter = { createdAt: { gte: startUtc, lte: endUtc } };
  }

  const classFilter: any =
    params.classId && params.classId !== "ALL" && Number(params.classId) > 0
      ? { classId: Number(params.classId) }
      : {};

  const triggerFilter: any =
    params.triggerType && params.triggerType !== "ALL" ? { triggerType: params.triggerType } : {};

  const searchOr = buildWhatsAppSearchOrClause(params.search);

  const activeStudentPreFilter = {
    student: {
      enrollments: {
        some: {
          status: "ACTIVE",
          class: { isCompleted: false, isPaused: false },
        },
      },
    },
  };

  const where: any = {
    ...branchFilter,
    ...dateFilter,
    ...classFilter,
    ...triggerFilter,
    ...activeStudentPreFilter,
    ...(searchOr ? { OR: searchOr } : {}),
  };

  if (params.status && params.status !== "ALL") {
    where.status = params.status;
  }

  const todayBounds = getAlgiersDayBounds(todayStr);
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const statusAllowsManualSend =
    !params.status || params.status === "ALL" || params.status === "PENDING_MANUAL";

  // Fetch matching candidate stubs first so suspended/inactive enrollments for the specific
  // notification's class are excluded BEFORE pagination (guaranteeing exact totals & full pages).
  const [candidateStubs, sendablePendingRows, rawQueuedCount, sentLastHour, sentToday] =
    await Promise.all([
      prisma.whatsAppNotification.findMany({
        where,
        select: {
          id: true,
          studentId: true,
          classId: true,
          triggerType: true,
          status: true,
          createdAt: true,
          lesson: { select: { startsAt: true, endsAt: true } },
        },
        orderBy: [{ createdAt: "desc" }],
      }),
      statusAllowsManualSend
        ? prisma.whatsAppNotification.findMany({
            where: {
              ...branchFilter,
              ...classFilter,
              ...triggerFilter,
              ...activeStudentPreFilter,
              ...(searchOr ? { OR: searchOr } : {}),
              ...(effectiveDate === "ALL"
                ? { createdAt: { gte: todayBounds.startUtc, lte: todayBounds.endUtc } }
                : dateFilter),
              status: "PENDING_MANUAL",
              recipientPhone: { not: null },
            },
            select: {
              id: true,
              studentId: true,
              classId: true,
              triggerType: true,
              status: true,
              createdAt: true,
              lesson: { select: { startsAt: true, endsAt: true } },
            },
          })
        : Promise.resolve([]),
      prisma.whatsAppNotification.count({
        where: { ...branchFilter, status: "QUEUED" },
      }),
      prisma.whatsAppNotification.count({
        where: { status: "SENT", sentAt: { gte: oneHourAgo } },
      }),
      prisma.whatsAppNotification.count({
        where: { status: "SENT", sentAt: { gte: todayBounds.startUtc } },
      }),
    ]);

  let [activeStubs, activePendingRows] = await Promise.all([
    filterActiveStudentNotifications(candidateStubs),
    filterActiveStudentNotifications(sendablePendingRows),
  ]);

  // Live Batched Credit Reconciliation:
  // Re-verify all active non-outdated PENDING_MANUAL / QUEUED credit-zero alerts in this view
  // so paying students or exempt/formation enrollments are immediately revoked before display.
  const isCreditTrigger = (t: string) =>
    t === "CREDIT_ZERO_INSTANT" || t === "CREDIT_ZERO_PRE_LESSON_24H";

  const creditCandidatesById = new Map<
    string,
    { id: string; studentId: string; classId: number | null; status: string }
  >();
  for (const row of [...activeStubs, ...activePendingRows]) {
    if (
      isCreditTrigger(row.triggerType) &&
      (row.status === "PENDING_MANUAL" || row.status === "QUEUED") &&
      !getOutdatedNotificationReason(row)
    ) {
      creditCandidatesById.set(row.id, {
        id: row.id,
        studentId: row.studentId,
        classId: row.classId,
        status: row.status,
      });
    }
  }

  let creditEvalMap = new Map<string, WhatsAppCreditEvaluation>();
  let queuedCount = rawQueuedCount;

  if (creditCandidatesById.size > 0) {
    const pairs = Array.from(creditCandidatesById.values())
      .filter((r): r is { id: string; studentId: string; classId: number; status: string } =>
        Boolean(r.classId && r.classId > 0)
      )
      .map((r) => ({ studentId: r.studentId, classId: r.classId }));

    creditEvalMap = await evaluateStudentsWhatsAppCreditBatch(pairs);

    const revokePaymentIds: string[] = [];
    const dismissExemptIds: string[] = [];
    let revokedQueuedCount = 0;

    for (const row of creditCandidatesById.values()) {
      if (!row.classId || row.classId <= 0) {
        dismissExemptIds.push(row.id);
        if (row.status === "QUEUED") revokedQueuedCount++;
        continue;
      }
      const ev = creditEvalMap.get(whatsappCreditKey(row.studentId, row.classId));
      if (!ev || ev.status === "ERROR" || ev.status === "ZERO_OR_NEGATIVE") continue;
      if (ev.status === "HAS_CREDIT") {
        revokePaymentIds.push(row.id);
      } else {
        dismissExemptIds.push(row.id);
      }
      if (row.status === "QUEUED") revokedQueuedCount++;
    }

    if (revokePaymentIds.length > 0 || dismissExemptIds.length > 0) {
      await Promise.all([
        revokePaymentIds.length > 0
          ? prisma.whatsAppNotification.updateMany({
              where: {
                id: { in: revokePaymentIds },
                status: { in: ["PENDING_MANUAL", "QUEUED"] },
              },
              data: {
                status: "REVOKED_PAYMENT",
                errorMessage: "Paiement régularisé avant l'envoi / تم تسوية الاشتراك قبل الإرسال",
              },
            })
          : Promise.resolve(),
        dismissExemptIds.length > 0
          ? prisma.whatsAppNotification.updateMany({
              where: {
                id: { in: dismissExemptIds },
                status: { in: ["PENDING_MANUAL", "QUEUED"] },
              },
              data: {
                status: "DISMISSED",
                errorMessage:
                  "Élève exonéré, inactif ou en formation / التلميذ معفى أو غير نشط أو في دورة تكوينية",
              },
            })
          : Promise.resolve(),
      ]);

      const invalidatedIdSet = new Set([...revokePaymentIds, ...dismissExemptIds]);
      activePendingRows = activePendingRows.filter((row) => !invalidatedIdSet.has(row.id));
      if (params.status === "PENDING_MANUAL" || params.status === "QUEUED") {
        activeStubs = activeStubs.filter((row) => !invalidatedIdSet.has(row.id));
      }
      queuedCount = Math.max(0, queuedCount - revokedQueuedCount);
    }
  }

  const total = activeStubs.length;
  const pageIds = activeStubs.slice(skip, skip + pageSize).map((s) => s.id);

  const rawItems =
    pageIds.length > 0
      ? await prisma.whatsAppNotification.findMany({
          where: { id: { in: pageIds } },
          include: {
            student: { select: { id: true, name: true, globalNumber: true, phone: true } },
            class: {
              select: {
                id: true,
                name: true,
                teacher: { select: { id: true, name: true } },
              },
            },
            branch: { select: { id: true, name: true } },
            lesson: {
              select: {
                id: true,
                startsAt: true,
                endsAt: true,
                isTeacherAbsent: true,
                teacher: { select: { id: true, name: true } },
              },
            },
          },
          orderBy: [{ createdAt: "desc" }],
        })
      : [];

  // Enrich any credit-zero rows visible on the current page with their live remaining sessions count
  const missingPageCreditPairs: Array<{ studentId: string; classId: number }> = [];
  for (const item of rawItems) {
    if (isCreditTrigger(item.triggerType) && item.classId && item.classId > 0) {
      const key = whatsappCreditKey(item.studentId, item.classId);
      if (!creditEvalMap.has(key)) {
        missingPageCreditPairs.push({ studentId: item.studentId, classId: item.classId });
      }
    }
  }
  if (missingPageCreditPairs.length > 0) {
    const pageEvalMap = await evaluateStudentsWhatsAppCreditBatch(missingPageCreditPairs);
    for (const [k, v] of pageEvalMap.entries()) {
      creditEvalMap.set(k, v);
    }
  }

  const items = rawItems.map((item) => {
    const outdatedReason = getOutdatedNotificationReason(item);
    const creditEval =
      isCreditTrigger(item.triggerType) && item.classId && item.classId > 0
        ? creditEvalMap.get(whatsappCreditKey(item.studentId, item.classId))
        : undefined;
    return {
      ...item,
      isOutdated: Boolean(outdatedReason),
      outdatedReason,
      liveNetSessions: creditEval?.netSessions ?? null,
      liveCreditStatus: creditEval?.status ?? null,
    };
  });

  const pendingCount = activePendingRows.filter((row) => !getOutdatedNotificationReason(row)).length;

  return {
    success: true,
    items,
    total,
    pendingCount,
    queuedCount,
    antiBanStats: {
      sentLastHour,
      hourlyCap: ANTIBAN_HOURLY_CAP,
      sentToday,
      dailyCap: ANTIBAN_DAILY_CAP,
      maxPerClick: BULK_SEND_MAX_PER_CLICK,
    },
    todayDate: todayStr,
    page,
    totalPages: Math.ceil(total / pageSize),
  };
}

/**
 * Dispatches a single staged notification with Outdated-Case & JIT conflict protections.
 * Works via Direct Bridge if configured, or queues for instant Cloud-Sync pickup by `wa-bridge`.
 */
export async function sendSingleWhatsAppNotificationAction(notificationId: string) {
  const session = await getAuthSession();
  const notification = await prisma.whatsAppNotification.findUnique({
    where: { id: notificationId },
    include: {
      student: true,
      class: true,
      lesson: { select: { startsAt: true, endsAt: true, isTeacherAbsent: true } },
    },
  });

  if (!notification) {
    return { success: false, message: "Notification introuvable" };
  }

  if (!session.isOwner && !session.branchIds.includes(notification.branchId)) {
    return { success: false, message: "Accès non autorisé pour ce siège" };
  }

  if (!notification.recipientPhone) {
    return { success: false, message: "Aucun numéro WhatsApp associé" };
  }

  // Conflict Protection 0A: Suspended / Inactive Student Guard
  const isActiveStudent = await isStudentActiveForWhatsApp(
    notification.studentId,
    notification.classId
  );
  if (!isActiveStudent) {
    await prisma.whatsAppNotification.update({
      where: { id: notificationId },
      data: {
        status: "DISMISSED",
        errorMessage: "Élève suspendu ou inactif / التلميذ موقوف أو غير نشط",
      },
    });
    revalidatePath("/list/whatsapp-queue");
    return {
      success: false,
      revoked: true,
      message: "Envoi bloqué : l'élève est suspendu ou inactif dans ce groupe.",
    };
  }

  // Conflict Protection 0B: Outdated Case Guard (never send alerts for past days/lessons)
  const outdatedReason = getOutdatedNotificationReason(notification);
  if (outdatedReason) {
    await prisma.whatsAppNotification.update({
      where: { id: notificationId },
      data: {
        status: "DISMISSED",
        errorMessage: outdatedReason,
      },
    });
    revalidatePath("/list/whatsapp-queue");
    return {
      success: false,
      revoked: true,
      message: `Envoi bloqué (${outdatedReason})`,
    };
  }

  // Conflict Protection 0C: Live Teacher-Absence Status Guard
  if (
    notification.triggerType === "TEACHER_ABSENT" &&
    notification.lesson &&
    !notification.lesson.isTeacherAbsent
  ) {
    await prisma.whatsAppNotification.update({
      where: { id: notificationId },
      data: {
        status: "REVOKED_CORRECTED",
        errorMessage: "Présence de l'enseignant rétablie / تم إلغاء غياب الأستاذ",
      },
    });
    revalidatePath("/list/whatsapp-queue");
    return {
      success: false,
      revoked: true,
      message: "Notification annulée : la présence de l'enseignant a déjà été rétablie.",
    };
  }
  if (
    (notification.triggerType === "ABSENCE" ||
      notification.triggerType === "CREDIT_ZERO_PRE_LESSON_24H") &&
    notification.lesson?.isTeacherAbsent
  ) {
    await prisma.whatsAppNotification.update({
      where: { id: notificationId },
      data: {
        status: "DISMISSED",
        errorMessage: "Séance annulée (absence de l'enseignant) / تم إلغاء الحصة بسبب غياب الأستاذ",
      },
    });
    revalidatePath("/list/whatsapp-queue");
    return {
      success: false,
      revoked: true,
      message: "Envoi bloqué : cette séance est marquée « Enseignant absent ».",
    };
  }

  // Conflict Protection 1: JIT Payment check for credit alerts
  if (
    notification.triggerType === "CREDIT_ZERO_INSTANT" ||
    notification.triggerType === "CREDIT_ZERO_PRE_LESSON_24H"
  ) {
    const creditEval = await evaluateStudentWhatsAppCredit(
      notification.studentId,
      notification.classId
    );
    if (creditEval.status === "ERROR") {
      return {
        success: false,
        message:
          "Vérification du solde temporairement indisponible. Réessayez dans un instant / تعذر التحقق من رصيد الحصص مؤقتاً.",
      };
    }
    if (creditEval.status === "HAS_CREDIT") {
      await prisma.whatsAppNotification.update({
        where: { id: notificationId },
        data: {
          status: "REVOKED_PAYMENT",
          errorMessage: "Paiement régularisé avant l'envoi / تم تسوية الاشتراك قبل الإرسال",
        },
      });
      revalidatePath("/list/whatsapp-queue");
      return {
        success: false,
        revoked: true,
        message: `Notification annulée : l'élève dispose de ${creditEval.netSessions} séance(s) payée(s) / تم الإلغاء: التلميذ يملك ${creditEval.netSessions} حصة متبقية.`,
      };
    }
    if (creditEval.status !== "ZERO_OR_NEGATIVE") {
      await prisma.whatsAppNotification.update({
        where: { id: notificationId },
        data: {
          status: "DISMISSED",
          errorMessage:
            "Élève exonéré, inactif ou en formation / التلميذ معفى أو غير نشط أو في دورة تكوينية",
        },
      });
      revalidatePath("/list/whatsapp-queue");
      return {
        success: false,
        revoked: true,
        message:
          "Notification annulée : cet élève est exonéré, inactif ou inscrit en formation.",
      };
    }
  }

  // Path A: Direct Bridge configured (local dev / co-located OCI)
  if (DIRECT_BRIDGE_URL) {
    try {
      const ctx = (notification.contextData || {}) as { candidates?: PhoneCandidate[] };
      const candidates =
        Array.isArray(ctx.candidates) && ctx.candidates.length > 0
          ? ctx.candidates
          : (await buildStudentPhoneCandidates(notification.studentId)).candidates;

      const res = await fetch(`${DIRECT_BRIDGE_URL}/api/send-message`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": BRIDGE_API_KEY,
        },
        body: JSON.stringify({
          to: notification.recipientPhone,
          text: notification.messageContent,
          notificationId: notification.id,
          candidates,
        }),
        signal: AbortSignal.timeout(8000),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        await prisma.whatsAppNotification.update({
          where: { id: notificationId },
          data: {
            status: "SENT",
            sentAt: new Date(),
            approvedBy: session.userId || "BRANCH_ADMIN",
            approvedAt: new Date(),
            ...(data.recipientPhone ? { recipientPhone: data.recipientPhone } : {}),
            ...(data.recipientType ? { recipientType: data.recipientType } : {}),
            ...(data.checkedNumbers ? { checkedNumbers: data.checkedNumbers } : {}),
          },
        });
        revalidatePath("/list/whatsapp-queue");
        return {
          success: true,
          message: "Message WhatsApp envoyé avec succès / تم إرسال الرسالة بنجاح.",
        };
      }

      if (res.ok && data.noWhatsApp) {
        await prisma.whatsAppNotification.update({
          where: { id: notificationId },
          data: {
            status: "FAILED_NO_WHATSAPP",
            recipientPhone: null,
            errorMessage: "Aucun numéro WhatsApp actif",
            ...(data.checkedNumbers ? { checkedNumbers: data.checkedNumbers } : {}),
          },
        });
        revalidatePath("/list/whatsapp-queue");
        return {
          success: false,
          message: "Aucun des numéros enregistrés n'utilise WhatsApp.",
        };
      }
    } catch {
      // Fall through to Cloud-Sync queue if standalone wa-bridge is online
    }
  }

  // Path B: Cloud-Sync Queue (Vercel + standalone wa-bridge on Host PC)
  const bridgeState = await readSyncedBridgeState();
  if (!bridgeState.bridgeOnline) {
    return {
      success: false,
      message:
        "Le pont WhatsApp est hors ligne sur le PC principal. Vérifiez qu'il est démarré / جسر واتساب غير متصل على الحاسوب الرئيسي.",
    };
  }
  if (!bridgeState.isConnected) {
    return {
      success: false,
      message:
        "Aucun téléphone WhatsApp connecté. Le propriétaire doit scanner le QR Code / هاتف المؤسسة غير مرتبط بواتساب.",
    };
  }

  await prisma.whatsAppNotification.update({
    where: { id: notificationId },
    data: {
      status: "QUEUED",
      approvedBy: session.userId || "BRANCH_ADMIN",
      approvedAt: new Date(),
      errorMessage: null,
    },
  });

  revalidatePath("/list/whatsapp-queue");
  return {
    success: true,
    queued: true,
    message:
      "Message mis en file d'envoi (expédition sous quelques secondes) / تم وضع الرسالة قيد الإرسال الفوري.",
  };
}

/**
 * Bulk dispatches ONLY the non-outdated PENDING_MANUAL notifications matching ALL active UI filters
 * (branch, day, group, trigger type, status, search query).
 * Capped at BULK_SEND_MAX_PER_CLICK (15) per click for Anti-Ban safety.
 */
export async function sendAllPendingBranchAction(
  branchId: number,
  options?: {
    date?: string;
    classId?: number | "ALL";
    triggerType?: WhatsAppTriggerType | "ALL";
    status?: string;
    search?: string;
  }
) {
  const session = await getAuthSession();
  if (!session.isOwner && !session.branchIds.includes(branchId)) {
    return { success: false, message: "Accès non autorisé pour ce siège" };
  }

  if (options?.status && options.status !== "ALL" && options.status !== "PENDING_MANUAL") {
    return {
      success: false,
      message:
        "Le filtre de statut actuel n'affiche aucune notification en attente d'envoi / الفلتر الحالي لا يحتوي على رسائل معلقة.",
    };
  }

  const todayStr = getAlgiersTodayDateString();
  const requestedDate = options?.date && options.date !== "ALL" ? options.date : todayStr;
  if (/^\d{4}-\d{2}-\d{2}$/.test(requestedDate) && requestedDate < todayStr) {
    return {
      success: false,
      message:
        "Envoi groupé bloqué : impossible d'envoyer des notifications d'une journée passée / لا يمكن إرسال تنبيهات يوم سابق.",
    };
  }

  const bridgeState = await readSyncedBridgeState();
  if (!DIRECT_BRIDGE_URL) {
    if (!bridgeState.bridgeOnline) {
      return {
        success: false,
        message:
          "Le pont WhatsApp est hors ligne sur le PC principal / جسر واتساب غير متصل على الحاسوب الرئيسي.",
      };
    }
    if (!bridgeState.isConnected) {
      return {
        success: false,
        message:
          "Téléphone WhatsApp non connecté. Scannez d'abord le QR Code / يرجى مسح رمز QR أولاً.",
      };
    }
  }

  const { startUtc, endUtc } = getAlgiersDayBounds(requestedDate);
  const classFilter =
    options?.classId && options.classId !== "ALL" && Number(options.classId) > 0
      ? { classId: Number(options.classId) }
      : {};
  const triggerFilter =
    options?.triggerType && options.triggerType !== "ALL"
      ? { triggerType: options.triggerType }
      : {};
  const searchOr = buildWhatsAppSearchOrClause(options?.search);

  const pending = await prisma.whatsAppNotification.findMany({
    where: {
      branchId,
      ...classFilter,
      ...triggerFilter,
      ...(searchOr ? { OR: searchOr } : {}),
      createdAt: { gte: startUtc, lte: endUtc },
      status: "PENDING_MANUAL",
      recipientPhone: { not: null },
      student: {
        enrollments: {
          some: {
            status: "ACTIVE",
            class: { isCompleted: false, isPaused: false },
          },
        },
      },
    },
    include: {
      lesson: { select: { startsAt: true, endsAt: true, isTeacherAbsent: true } },
    },
    orderBy: { createdAt: "asc" },
    take: 100,
  });

  if (pending.length === 0) {
    return {
      success: true,
      count: 0,
      message: "Aucune notification en attente pour les filtres sélectionnés.",
    };
  }

  // Pre-evaluate all credit-zero notifications in one canonical batched DB pass
  const creditCheckPairs = pending
    .filter(
      (n): n is typeof n & { classId: number } =>
        (n.triggerType === "CREDIT_ZERO_INSTANT" ||
          n.triggerType === "CREDIT_ZERO_PRE_LESSON_24H") &&
        Boolean(n.classId && n.classId > 0)
    )
    .map((n) => ({ studentId: n.studentId, classId: n.classId }));

  const batchCreditMap =
    creditCheckPairs.length > 0
      ? await evaluateStudentsWhatsAppCreditBatch(creditCheckPairs)
      : new Map<string, WhatsAppCreditEvaluation>();

  let queuedCount = 0;
  let revokedCount = 0;
  let expiredCount = 0;
  let deferredCount = 0;

  for (const notif of pending) {
    const isActiveStudent = await isStudentActiveForWhatsApp(notif.studentId, notif.classId);
    if (!isActiveStudent) {
      await prisma.whatsAppNotification.update({
        where: { id: notif.id },
        data: {
          status: "DISMISSED",
          errorMessage: "Élève suspendu ou inactif / التلميذ موقوف أو غير نشط",
        },
      });
      expiredCount++;
      continue;
    }

    const outdatedReason = getOutdatedNotificationReason(notif);
    if (outdatedReason) {
      await prisma.whatsAppNotification.update({
        where: { id: notif.id },
        data: {
          status: "DISMISSED",
          errorMessage: outdatedReason,
        },
      });
      expiredCount++;
      continue;
    }

    if (notif.triggerType === "TEACHER_ABSENT" && notif.lesson && !notif.lesson.isTeacherAbsent) {
      await prisma.whatsAppNotification.update({
        where: { id: notif.id },
        data: {
          status: "REVOKED_CORRECTED",
          errorMessage: "Présence de l'enseignant rétablie / تم إلغاء غياب الأستاذ",
        },
      });
      expiredCount++;
      continue;
    }

    if (
      (notif.triggerType === "ABSENCE" || notif.triggerType === "CREDIT_ZERO_PRE_LESSON_24H") &&
      notif.lesson?.isTeacherAbsent
    ) {
      await prisma.whatsAppNotification.update({
        where: { id: notif.id },
        data: {
          status: "DISMISSED",
          errorMessage:
            "Séance annulée (absence de l'enseignant) / تم إلغاء الحصة بسبب غياب الأستاذ",
        },
      });
      expiredCount++;
      continue;
    }

    if (
      notif.triggerType === "CREDIT_ZERO_INSTANT" ||
      notif.triggerType === "CREDIT_ZERO_PRE_LESSON_24H"
    ) {
      const creditEval =
        notif.classId && notif.classId > 0
          ? batchCreditMap.get(whatsappCreditKey(notif.studentId, notif.classId))
          : { status: "INACTIVE" as const, isZeroOrNegative: false, netSessions: null };

      if (!creditEval || creditEval.status === "ERROR") {
        // Fail safe: never queue or revoke on transient DB error
        deferredCount++;
        continue;
      }
      if (creditEval.status === "HAS_CREDIT") {
        await prisma.whatsAppNotification.update({
          where: { id: notif.id },
          data: {
            status: "REVOKED_PAYMENT",
            errorMessage: "Paiement régularisé avant l'envoi / تم تسوية الاشتراك قبل الإرسال",
          },
        });
        revokedCount++;
        continue;
      }
      if (creditEval.status !== "ZERO_OR_NEGATIVE") {
        await prisma.whatsAppNotification.update({
          where: { id: notif.id },
          data: {
            status: "DISMISSED",
            errorMessage:
              "Élève exonéré, inactif ou en formation / التلميذ معفى أو غير نشط أو في دورة تكوينية",
          },
        });
        expiredCount++;
        continue;
      }
    }

    // Anti-Ban batch cap: queue at most 15 messages per click
    if (queuedCount >= BULK_SEND_MAX_PER_CLICK) {
      deferredCount++;
      continue;
    }

    await prisma.whatsAppNotification.update({
      where: { id: notif.id },
      data: {
        status: "QUEUED",
        approvedBy: session.userId || "BRANCH_ADMIN",
        approvedAt: new Date(),
        errorMessage: null,
      },
    });
    queuedCount++;
  }

  revalidatePath("/list/whatsapp-queue");
  const expiredSuffix = expiredCount > 0 ? `, ${expiredCount} expiré(s) ignoré(s)` : "";
  const deferredSuffix =
    deferredCount > 0
      ? ` (${deferredCount} autre(s) laissé(s) en attente par sécurité Anti-Ban — max ${BULK_SEND_MAX_PER_CLICK}/lot)`
      : "";
  return {
    success: true,
    sentCount: queuedCount,
    revokedCount,
    expiredCount,
    deferredCount,
    failedCount: 0,
    message: `Envoi sécurisé lancé : ${queuedCount} message(s) en file (espacés de 20 à 40s, max ${ANTIBAN_HOURLY_CAP}/h), ${revokedCount} déjà payé(s)${expiredSuffix}.${deferredSuffix}`,
  };
}

/**
 * Emergency brake: moves currently QUEUED notifications for a branch back to PENDING_MANUAL
 * so they are paused and not sent until re-approved.
 */
export async function cancelQueuedBranchAction(branchId: number) {
  const session = await getAuthSession();
  if (!session.isOwner && !session.branchIds.includes(branchId)) {
    return { success: false, message: "Accès non autorisé pour ce siège" };
  }

  const res = await prisma.whatsAppNotification.updateMany({
    where: { branchId, status: "QUEUED" },
    data: {
      status: "PENDING_MANUAL",
      approvedBy: null,
      approvedAt: null,
    },
  });

  revalidatePath("/list/whatsapp-queue");
  return {
    success: true,
    count: res.count,
    message:
      res.count > 0
        ? `${res.count} message(s) en file mis en pause (remis en attente).`
        : "Aucun message en file d'envoi.",
  };
}

/**
 * Dismisses/cancels a pending notification.
 */
export async function dismissWhatsAppNotificationAction(notificationId: string) {
  const session = await getAuthSession();
  const notification = await prisma.whatsAppNotification.findUnique({
    where: { id: notificationId },
  });

  if (!notification) return { success: false, message: "Notification introuvable" };
  if (!session.isOwner && !session.branchIds.includes(notification.branchId)) {
    return { success: false, message: "Non autorisé" };
  }

  await prisma.whatsAppNotification.update({
    where: { id: notificationId },
    data: { status: "DISMISSED" },
  });

  revalidatePath("/list/whatsapp-queue");
  return { success: true, message: "Notification ignorée." };
}

/**
 * Updates a pending notification message draft before sending.
 */
export async function updatePendingNotificationMessageAction(
  notificationId: string,
  messageContent: string
) {
  const session = await getAuthSession();
  const notification = await prisma.whatsAppNotification.findUnique({
    where: { id: notificationId },
  });

  if (!notification) return { success: false, message: "Notification introuvable" };
  if (!session.isOwner && !session.branchIds.includes(notification.branchId)) {
    return { success: false, message: "Non autorisé" };
  }

  await prisma.whatsAppNotification.update({
    where: { id: notificationId },
    data: { messageContent },
  });

  revalidatePath("/list/whatsapp-queue");
  return { success: true, message: "Message mis à jour." };
}
