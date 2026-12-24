import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import {
  getOrCreateWhatsAppConfig,
  isWithinQuietHours,
  evaluateStudentWhatsAppCredit,
  buildStudentPhoneCandidates,
  getOutdatedNotificationReason,
  isStudentActiveForWhatsApp,
  PhoneCandidate,
} from "@/lib/whatsappUtils";
import { getAlgiersDayBounds } from "@/lib/algiersDate";
import { WhatsAppNotificationStatus, WhatsAppRecipientType } from "@prisma/client";

const BRIDGE_API_KEY = process.env.WHATSAPP_BRIDGE_SECRET || "massinissa_secret_key_2026";
const STATE_SETTING_KEY = "WHATSAPP_BRIDGE_STATE";
const CMD_SETTING_KEY = "WHATSAPP_BRIDGE_CMD";

// Hard Anti-Ban safety ceilings across the entire school WhatsApp account
const ANTIBAN_HOURLY_CAP = Number(process.env.WHATSAPP_HOURLY_CAP || 20);
const ANTIBAN_DAILY_CAP = Number(process.env.WHATSAPP_DAILY_CAP || 100);
const ANTIBAN_BATCH_COOLDOWN_COUNT = 10;
const ANTIBAN_BATCH_COOLDOWN_MS = 3 * 60 * 1000; // 3-minute breather after every 10 sends

function isAuthorized(req: NextRequest): boolean {
  const key = req.headers.get("x-api-key") || "";
  return Boolean(key && key === BRIDGE_API_KEY);
}

export async function POST(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const action = body?.action;

    // ---------------------------------------------------------------
    // 1. SYNC STATUS + PULL QUEUED JOBS (Outbound Poll from wa-bridge)
    // ---------------------------------------------------------------
    if (action === "sync-status") {
      const isConnected = Boolean(body.isConnected);
      const phone = body.phone ? String(body.phone) : null;
      const name = body.name ? String(body.name) : null;
      const qr = !isConnected && body.qr ? String(body.qr) : null;
      const pairingCode = !isConnected && body.pairingCode ? String(body.pairingCode) : null;
      const pairingPhone = !isConnected && body.pairingPhone ? String(body.pairingPhone) : null;
      const lastDisconnectCode = body.lastDisconnectCode ? Number(body.lastDisconnectCode) : null;
      const pullJobs = Boolean(body.pullJobs);

      const [config, cmdSetting] = await Promise.all([
        getOrCreateWhatsAppConfig(),
        prisma.setting.findUnique({ where: { id: CMD_SETTING_KEY } }),
      ]);

      // Persist live heartbeat + QR + 8-digit pairing code in Setting
      const statePayload = JSON.stringify({
        isConnected,
        phone,
        name,
        qr,
        pairingCode,
        pairingPhone,
        lastDisconnectCode,
        updatedAt: new Date().toISOString(),
      });

      await prisma.setting.upsert({
        where: { id: STATE_SETTING_KEY },
        update: { value: statePayload },
        create: { id: STATE_SETTING_KEY, value: statePayload },
      });

      if (
        config.isConnected !== isConnected ||
        (isConnected && phone && config.connectedPhone !== phone)
      ) {
        await prisma.whatsAppConfig.update({
          where: { id: "GLOBAL" },
          data: {
            isConnected,
            connectedPhone: isConnected ? phone : null,
            connectedName: isConnected ? name : null,
            ...(isConnected
              ? { lastConnectedAt: new Date() }
              : { lastDisconnectedAt: new Date() }),
          },
        });
      }

      // Deliver pending remote command (e.g., DISCONNECT requested by Owner)
      if (cmdSetting?.value) {
        await prisma.setting.delete({ where: { id: CMD_SETTING_KEY } }).catch(() => {});
        return NextResponse.json({
          success: true,
          command: cmdSetting.value,
          jobs: [],
        });
      }

      if (!isConnected || !pullJobs || config.mode === "OFF") {
        return NextResponse.json({ success: true, command: null, jobs: [] });
      }

      // Recover stale SENDING notifications (>5 minutes old) if host PC rebooted mid-send
      const fiveMinsAgo = new Date(Date.now() - 5 * 60 * 1000);
      await Promise.all([
        prisma.whatsAppNotification.updateMany({
          where: { status: "SENDING", updatedAt: { lt: fiveMinsAgo }, attemptCount: { lt: 3 } },
          data: { status: "QUEUED" },
        }),
        prisma.whatsAppNotification.updateMany({
          where: { status: "SENDING", updatedAt: { lt: fiveMinsAgo }, attemptCount: { gte: 3 } },
          data: { status: "FAILED_ERROR", errorMessage: "Délai d'expédition dépassé" },
        }),
      ]);

      // Server-side Anti-Ban Velocity Shield (global across all 4 branches)
      const now = new Date();
      const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
      const twelveMinsAgo = new Date(now.getTime() - 12 * 60 * 1000);
      const { startUtc: startOfTodayAlgiers } = getAlgiersDayBounds(now);

      const safeMinDelaySec = Math.max(20, config.minIntervalSeconds || 20);
      const safeMaxDelaySec = Math.max(safeMinDelaySec + 15, config.maxIntervalSeconds || 40);

      const [sentLastHour, sentToday, recentSends] = await Promise.all([
        prisma.whatsAppNotification.count({
          where: { status: "SENT", sentAt: { gte: oneHourAgo } },
        }),
        prisma.whatsAppNotification.count({
          where: { status: "SENT", sentAt: { gte: startOfTodayAlgiers } },
        }),
        prisma.whatsAppNotification.findMany({
          where: { status: "SENT", sentAt: { gte: twelveMinsAgo } },
          select: { sentAt: true },
          orderBy: { sentAt: "desc" },
          take: ANTIBAN_BATCH_COOLDOWN_COUNT,
        }),
      ]);

      if (sentLastHour >= ANTIBAN_HOURLY_CAP || sentToday >= ANTIBAN_DAILY_CAP) {
        return NextResponse.json({
          success: true,
          command: null,
          jobs: [],
          rateLimited: sentToday >= ANTIBAN_DAILY_CAP ? "DAILY_CAP" : "HOURLY_CAP",
        });
      }

      const lastSentAt = recentSends[0]?.sentAt;
      if (lastSentAt) {
        const elapsedMs = now.getTime() - lastSentAt.getTime();
        if (elapsedMs < safeMinDelaySec * 1000) {
          return NextResponse.json({ success: true, command: null, jobs: [], rateLimited: "SPACING" });
        }
        // Mandatory 3-minute cooldown break after 10 messages within 12 minutes
        if (
          recentSends.length >= ANTIBAN_BATCH_COOLDOWN_COUNT &&
          elapsedMs < ANTIBAN_BATCH_COOLDOWN_MS
        ) {
          return NextResponse.json({
            success: true,
            command: null,
            jobs: [],
            rateLimited: "BATCH_COOLDOWN",
          });
        }
      }

      // During Quiet Hours, hold automatic jobs until morning, but still send manual admin clicks
      const inQuietHours = isWithinQuietHours(config);
      const candidatesQueue = await prisma.whatsAppNotification.findMany({
        where: {
          status: "QUEUED",
          ...(inQuietHours ? { approvedBy: { not: null } } : {}),
        },
        include: {
          lesson: { select: { startsAt: true, endsAt: true, isTeacherAbsent: true } },
        },
        orderBy: { createdAt: "asc" },
        take: 15,
      });

      const jobs: Array<{
        id: string;
        text: string;
        recipientPhone: string | null;
        recipientType: string | null;
        recipientName: string | null;
        candidates: Array<PhoneCandidate & { preVerified?: boolean }>;
        minIntervalSeconds: number;
        maxIntervalSeconds: number;
      }> = [];

      const fourteenDaysAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);

      for (const notif of candidatesQueue) {
        // Inactive / Suspended Student Guard: Never send to suspended/transferred/unenrolled students
        const isActive = await isStudentActiveForWhatsApp(notif.studentId, notif.classId);
        if (!isActive) {
          await prisma.whatsAppNotification.update({
            where: { id: notif.id },
            data: {
              status: "DISMISSED",
              errorMessage: "Élève suspendu ou inactif / التلميذ موقوف أو غير نشط",
            },
          });
          continue;
        }

        // Outdated Case Guard: Never dispatch expired/past-day notifications automatically
        const outdatedReason = getOutdatedNotificationReason(notif);
        if (outdatedReason) {
          await prisma.whatsAppNotification.update({
            where: { id: notif.id },
            data: {
              status: "DISMISSED",
              errorMessage: outdatedReason,
            },
          });
          continue;
        }

        // Teacher-Absence JIT Guard: keep cancellation/presence notices consistent right before send
        if (
          notif.triggerType === "TEACHER_ABSENT" &&
          notif.lesson &&
          !notif.lesson.isTeacherAbsent
        ) {
          await prisma.whatsAppNotification.update({
            where: { id: notif.id },
            data: {
              status: "REVOKED_CORRECTED",
              errorMessage: "Présence de l'enseignant rétablie / تم إلغاء غياب الأستاذ",
            },
          });
          continue;
        }
        if (
          (notif.triggerType === "ABSENCE" ||
            notif.triggerType === "CREDIT_ZERO_PRE_LESSON_24H") &&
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
          continue;
        }

        // Claim only 1 job per poll so server enforces exact Anti-Ban pacing globally
        if (jobs.length >= 1) break;

        // Conflict Protection: Live JIT payment check right before handing to bridge
        if (
          notif.triggerType === "CREDIT_ZERO_INSTANT" ||
          notif.triggerType === "CREDIT_ZERO_PRE_LESSON_24H"
        ) {
          const creditEval = await evaluateStudentWhatsAppCredit(notif.studentId, notif.classId);
          if (creditEval.status === "ERROR") {
            // Fail safe: skip this poll cycle rather than sending a false payment reminder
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
            continue;
          }
        }

        const ctx = (notif.contextData || {}) as { candidates?: PhoneCandidate[] };
        let phoneCandidates: PhoneCandidate[] = Array.isArray(ctx.candidates)
          ? ctx.candidates
          : [];

        if (phoneCandidates.length === 0) {
          const built = await buildStudentPhoneCandidates(notif.studentId);
          phoneCandidates = built.candidates;
        }

        // Enrich candidates with 14-day WhatsAppNumberCache to eliminate redundant usync lookups
        const cachedRows =
          phoneCandidates.length > 0
            ? await prisma.whatsAppNumberCache.findMany({
                where: {
                  phone: { in: phoneCandidates.map((c) => c.phone) },
                  lastCheckedAt: { gte: fourteenDaysAgo },
                },
              })
            : [];
        const cacheMap = new Map(cachedRows.map((r) => [r.phone, r.hasWhatsApp]));

        const enrichedCandidates: Array<PhoneCandidate & { preVerified?: boolean }> = [];
        for (const c of phoneCandidates) {
          if (cacheMap.get(c.phone) === false) continue; // skip already-known non-WA numbers
          enrichedCandidates.push({
            ...c,
            preVerified: cacheMap.get(c.phone) === true,
          });
        }

        // If all candidate numbers are already cached as non-WhatsApp (or no phone exists),
        // resolve immediately server-side with ZERO WhatsApp socket/usync traffic!
        if (enrichedCandidates.length === 0) {
          await prisma.whatsAppNotification.update({
            where: { id: notif.id },
            data: {
              status: "FAILED_NO_WHATSAPP",
              errorMessage: "Aucun numéro enregistré sur WhatsApp (cache 14j)",
            },
          });
          continue;
        }

        // Atomic lock so concurrent polls never claim the same notification
        const claimed = await prisma.whatsAppNotification.updateMany({
          where: { id: notif.id, status: "QUEUED" },
          data: { status: "SENDING", attemptCount: { increment: 1 } },
        });
        if (claimed.count === 0) continue;

        jobs.push({
          id: notif.id,
          text: notif.messageContent,
          recipientPhone: notif.recipientPhone,
          recipientType: notif.recipientType,
          recipientName: notif.recipientName,
          candidates: enrichedCandidates,
          minIntervalSeconds: safeMinDelaySec,
          maxIntervalSeconds: safeMaxDelaySec,
        });
      }

      return NextResponse.json({
        success: true,
        command: null,
        jobs,
      });
    }

    // ---------------------------------------------------------------
    // 2. REPORT SEND RESULT + CACHE VERIFIED WHATSAPP NUMBERS
    // ---------------------------------------------------------------
    if (action === "report-result") {
      const notificationId = String(body.notificationId || "");
      const status = body.status as WhatsAppNotificationStatus;
      const checkedNumbers = Array.isArray(body.checkedNumbers) ? body.checkedNumbers : [];

      // Cache every checked phone number's WhatsApp availability for 14 days
      for (const entry of checkedNumbers) {
        if (!entry?.phone) continue;
        const phone = String(entry.phone);
        const hasWhatsApp = Boolean(entry.hasWhatsApp);
        await prisma.whatsAppNumberCache
          .upsert({
            where: { phone },
            update: {
              hasWhatsApp,
              jid: hasWhatsApp ? `${phone}@s.whatsapp.net` : null,
              lastCheckedAt: new Date(),
            },
            create: {
              phone,
              hasWhatsApp,
              jid: hasWhatsApp ? `${phone}@s.whatsapp.net` : null,
              lastCheckedAt: new Date(),
            },
          })
          .catch(() => {});
      }

      if (notificationId && status) {
        const validRecipientTypes = ["STUDENT_PRIMARY", "PARENT_PHONE", "FAMILY_PAYER"];
        const recType = validRecipientTypes.includes(body.recipientType)
          ? (body.recipientType as WhatsAppRecipientType)
          : undefined;

        await prisma.whatsAppNotification.update({
          where: { id: notificationId },
          data: {
            status,
            ...(status === "SENT" ? { sentAt: new Date(), errorMessage: null } : {}),
            ...(status === "FAILED_NO_WHATSAPP" ? { recipientPhone: null } : {}),
            ...(body.recipientPhone ? { recipientPhone: String(body.recipientPhone) } : {}),
            ...(recType ? { recipientType: recType } : {}),
            ...(body.recipientName ? { recipientName: String(body.recipientName) } : {}),
            ...(checkedNumbers.length > 0 ? { checkedNumbers } : {}),
            ...(body.errorMessage ? { errorMessage: String(body.errorMessage) } : {}),
          },
        });
      }

      return NextResponse.json({ success: true });
    }

    // ---------------------------------------------------------------
    // 3. INCOMING PARENT REPLY -> ATTENDANCE JUSTIFICATION SYNC
    // ---------------------------------------------------------------
    if (action === "incoming-reply") {
      const fromPhone = String(body.fromPhone || "").replace(/\D/g, "");
      const text = String(body.text || "").trim().slice(0, 300);

      if (fromPhone.length >= 8 && text) {
        const recentNotif = await prisma.whatsAppNotification.findFirst({
          where: {
            recipientPhone: { contains: fromPhone.slice(-9) },
            triggerType: "ABSENCE",
            status: "SENT",
            createdAt: { gte: new Date(Date.now() - 48 * 60 * 60 * 1000) },
          },
          orderBy: { createdAt: "desc" },
        });

        if (recentNotif?.lessonId) {
          const att = await prisma.attendance.findUnique({
            where: {
              studentId_lessonId: {
                studentId: recentNotif.studentId,
                lessonId: recentNotif.lessonId,
              },
            },
          });

          if (att && att.status === "ABSENT" && !att.justification) {
            await prisma.attendance.update({
              where: { id: att.id },
              data: {
                justification: `[WhatsApp]: ${text}`,
              },
            });
          }
        }
      }

      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err: any) {
    console.error("[API /api/whatsapp/bridge] Error:", err);
    return NextResponse.json({ error: err?.message || "Internal error" }, { status: 500 });
  }
}
