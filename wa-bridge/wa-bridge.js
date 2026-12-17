/**
 * ============================================================================
 * MASSINISSA SCHOOL — STANDALONE ZERO-CODEBASE WHATSAPP BRIDGE (v2.0)
 * ============================================================================
 * - Zero school source code, zero Prisma schema, zero DATABASE_URL on PC!
 * - Outbound HTTPS Cloud-Sync with Vercel (/api/whatsapp/bridge):
 *   -> No Cloudflare Tunnel, no port-forwarding, no static IP needed!
 * - Real-time Waterfall WhatsApp Check (Student Global -> Parent 1 -> Parent 2)
 * - Auto-triggers the 24-Hour Pre-Lesson (-1 Balance) Cloud Cron hourly
 * - Also exposes 127.0.0.1:5001 (protected by x-api-key) for local/OCI mode
 * ============================================================================
 */

import http from "http";
import fs from "fs";
import path from "path";
import readline from "readline";
import { fileURLToPath } from "url";
import pino from "pino";
import QRCode from "qrcode";
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestWaWebVersion,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  Browsers,
} from "@whiskeysockets/baileys";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CONFIG_FILE = path.join(__dirname, "wa_bridge_config.json");
const AUTH_DIR = process.env.WHATSAPP_AUTH_DIR || path.join(__dirname, "wa-session");
const LOG_FILE = path.join(__dirname, "wa-bridge.log");
const DEFAULT_CLOUD_APP_URL = "https://classty-massinissa-school.vercel.app";
const DEFAULT_SECRET = "massinissa_secret_key_2026";
const DEFAULT_PORT = 5001;

// Rolling file logger (keeps last 300 lines inspectable for background VBS service)
const origLog = console.log.bind(console);
const origWarn = console.warn.bind(console);
const origErr = console.error.bind(console);
let logBuffer = [];

function writeLog(level, args) {
  try {
    const text = args
      .map((a) => (typeof a === "string" ? a : a instanceof Error ? a.message : JSON.stringify(a)))
      .join(" ");
    const line = `[${new Date().toISOString()}] [${level}] ${text}`;
    logBuffer.push(line);
    if (logBuffer.length > 300) {
      logBuffer = logBuffer.slice(-250);
      fs.writeFileSync(LOG_FILE, logBuffer.join("\r\n") + "\r\n", "utf8");
    } else {
      fs.appendFileSync(LOG_FILE, line + "\r\n", "utf8");
    }
  } catch {}
}

console.log = (...args) => {
  origLog(...args);
  writeLog("INFO", args);
};
console.warn = (...args) => {
  origWarn(...args);
  writeLog("WARN", args);
};
console.error = (...args) => {
  origErr(...args);
  writeLog("ERROR", args);
};

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")) || {};
    }
  } catch {}
  return {};
}

function saveConfig(partial) {
  const current = loadConfig();
  const next = {
    cloudAppUrl: DEFAULT_CLOUD_APP_URL,
    bridgeSecret: DEFAULT_SECRET,
    port: DEFAULT_PORT,
    ...current,
    ...partial,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), "utf8");
  return next;
}

const savedCfg = loadConfig();
const CLOUD_APP_URL = (
  process.env.CLOUD_APP_URL ||
  savedCfg.cloudAppUrl ||
  DEFAULT_CLOUD_APP_URL
).replace(/\/+$/, "");
const API_KEY =
  process.env.WHATSAPP_BRIDGE_SECRET || savedCfg.bridgeSecret || DEFAULT_SECRET;
const PORT = Number(process.env.WHATSAPP_BRIDGE_PORT || savedCfg.port || DEFAULT_PORT);

// ============================================================================
// CLI COMMANDS (--setup, --stop, --diag)
// ============================================================================

async function runSetupWizard() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((res) => rl.question(q, res));

  origLog("======================================================================");
  origLog("  CONFIGURATION DU PONT WHATSAPP — MASSINISSA SCHOOL");
  origLog("======================================================================");

  const curUrl = savedCfg.cloudAppUrl || DEFAULT_CLOUD_APP_URL;
  const inUrl = (await ask(`1. URL de l'application Cloud [${curUrl}] : `)).trim();
  const finalUrl = (inUrl || curUrl).replace(/\/+$/, "");

  const hasCustomSecret = savedCfg.bridgeSecret && savedCfg.bridgeSecret !== DEFAULT_SECRET;
  const secretPrompt = hasCustomSecret
    ? "2. Cle secrete WHATSAPP_BRIDGE_SECRET [Entree pour conserver l'actuelle] : "
    : `2. Cle secrete WHATSAPP_BRIDGE_SECRET [Entree = par defaut] : `;
  const inSecret = (await ask(secretPrompt)).trim();
  const finalSecret = inSecret || savedCfg.bridgeSecret || DEFAULT_SECRET;

  rl.close();

  saveConfig({
    cloudAppUrl: finalUrl,
    bridgeSecret: finalSecret,
    port: PORT,
  });

  // Register Windows Startup silent launcher (.vbs)
  if (process.platform === "win32" && process.env.APPDATA) {
    try {
      const startupDir = path.join(
        process.env.APPDATA,
        "Microsoft",
        "Windows",
        "Start Menu",
        "Programs",
        "Startup"
      );
      if (fs.existsSync(startupDir)) {
        const vbsPath = path.join(startupDir, "MassinissaWhatsAppBridge.vbs");
        const escapedScript = __filename.replace(/"/g, '""');
        const vbsContent = [
          'Set WshShell = CreateObject("WScript.Shell")',
          `WshShell.CurrentDirectory = "${__dirname.replace(/"/g, '""')}"`,
          `WshShell.Run "node ""${escapedScript}""", 0, False`,
          "",
        ].join("\r\n");
        fs.writeFileSync(vbsPath, vbsContent, "utf8");
        origLog(`[OK] Demarrage automatique Windows active : ${vbsPath}`);
      }
    } catch (e) {
      origWarn("[WARN] Impossible de creer le raccourci Startup Windows :", e.message);
    }
  }

  origLog("[OK] Configuration enregistree dans wa_bridge_config.json");
}

async function runStopCommand() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/internal/shutdown`, {
      method: "POST",
      headers: { "x-api-key": API_KEY },
      signal: AbortSignal.timeout(2500),
    });
    if (res.ok) {
      origLog(`[OK] Ancien service WhatsApp Bridge (port ${PORT}) arrete proprement.`);
      await new Promise((r) => setTimeout(r, 800));
      return;
    }
  } catch {}
  origLog(`[INFO] Aucun service actif detecte sur le port ${PORT}.`);
}

async function runDiagCommand() {
  origLog("----------------------------------------------------------------------");
  origLog("  DIAGNOSTIC DU PONT WHATSAPP — MASSINISSA SCHOOL");
  origLog("----------------------------------------------------------------------");
  origLog(`  Serveur Cloud Cible : ${CLOUD_APP_URL}`);
  origLog(`  Port Local          : http://127.0.0.1:${PORT}`);
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/session/status`, {
      headers: { "x-api-key": API_KEY },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) {
      origLog(`  Etat du Service     : ERREUR HTTP ${res.status} (Verifiez la cle secrete)`);
      return;
    }
    const data = await res.json();
    origLog("  Etat du Service     : EN LIGNE (Actif en arriere-plan)");
    origLog(
      `  Connexion WhatsApp  : ${
        data.isConnected
          ? `CONNECTE (+${data.phone || ""} - ${data.name || ""})`
          : "EN ATTENTE DE SCAN QR (Ouvrez Configuration > WhatsApp sur le site)"
      }`
    );
    origLog(
      `  Synchronisation Web : ${
        data.lastCloudSyncOk
          ? `OK (${data.lastCloudSyncAt})`
          : `En attente / Verifiez URL & Secret (${data.lastCloudError || "initialisation..."})`
      }`
    );
  } catch {
    origLog("  Etat du Service     : HORS LIGNE (Lancez INSTALLER_ET_DEMARRER_PONT_WA.bat)");
  }
  origLog("----------------------------------------------------------------------");
}

const cliArgs = process.argv.slice(2);
if (cliArgs.includes("--setup")) {
  await runSetupWizard();
  process.exit(0);
}
if (cliArgs.includes("--stop")) {
  await runStopCommand();
  process.exit(0);
}
if (cliArgs.includes("--diag")) {
  await runDiagCommand();
  process.exit(0);
}

// ============================================================================
// RUNTIME STATE & CLOUD SYNC ENGINE
// ============================================================================

if (!fs.existsSync(AUTH_DIR)) {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
}

let sock = null;
let currentQrDataUrl = null;
let currentPairingCode = null;
let currentPairingPhone = null;
let pendingPairingPhone = null;
let cachedWaVersion = null;
let isConnected = false;
let connectedPhone = null;
let connectedName = null;
let isSyncing = false;
let pendingImmediateSync = false;
let isProcessingJobs = false;
let lastCloudSyncOk = false;
let lastCloudSyncAt = null;
let lastCloudError = null;
let lastDisconnectCode = null;
let reconnectAttempts = 0;
let lastSocketEventAt = Date.now();
let reconnectTimer = null;

// Prevent any transient Baileys stream error from crashing the silent background daemon
process.on("uncaughtException", (err) => {
  console.error("[WA Bridge] Uncaught exception (recovered):", err?.message || err);
});
process.on("unhandledRejection", (reason) => {
  console.error(
    "[WA Bridge] Unhandled rejection (recovered):",
    reason instanceof Error ? reason.message : reason
  );
});

const sseClients = [];

function broadcastSseEvent(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (let i = sseClients.length - 1; i >= 0; i--) {
    try {
      sseClients[i].write(payload);
    } catch {
      sseClients.splice(i, 1);
    }
  }
}

function cleanPhoneDigits(raw) {
  if (!raw) return null;
  let cleaned = String(raw).replace(/[\s\.\-\(\)\+]/g, "").trim();
  if (cleaned.startsWith("00213")) cleaned = cleaned.substring(2);
  if (/^0[567]\d{8}$/.test(cleaned)) cleaned = "213" + cleaned.substring(1);
  if (/^\d{8,15}$/.test(cleaned)) return cleaned;
  return null;
}

async function postToCloud(endpoint, payload, timeoutMs = 10000) {
  if (!CLOUD_APP_URL) return null;
  const res = await fetch(`${CLOUD_APP_URL}${endpoint}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": API_KEY,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status} ${txt.slice(0, 120)}`);
  }
  return res.json();
}

/**
 * Adds subtle natural greeting variation & unique short reference code so Meta's
 * identical-message hash detector never flags school notifications as spam blasts.
 */
function humanizeMessageText(rawText, notificationId) {
  let text = String(rawText || "").trim();
  if (!text) return text;

  const arGreetings = [
    "السلام عليكم ورحمة الله وبركاته.",
    "السلام عليكم ورحمة الله.",
    "تحية طيبة، السلام عليكم ورحمة الله وبركاته.",
    "السلام عليكم، أهلاً بكم.",
  ];
  const frGreetings = ["Bonjour,", "Bonjour chers parents,", "Madame, Monsieur, bonjour,"];

  const seed = String(notificationId || Date.now())
    .split("")
    .reduce((acc, ch) => acc + ch.charCodeAt(0), 0);

  if (text.startsWith("السلام عليكم ورحمة الله وبركاته.")) {
    const replacement = arGreetings[seed % arGreetings.length];
    text = replacement + text.slice("السلام عليكم ورحمة الله وبركاته.".length);
  } else if (text.startsWith("Bonjour,")) {
    const replacement = frGreetings[seed % frGreetings.length];
    text = replacement + text.slice("Bonjour,".length);
  }

  const refTag = String(notificationId || "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(-4)
    .toUpperCase();
  if (refTag && !text.includes(`#${refTag}`)) {
    text = `${text}\n[Ref #${refTag}]`;
  }
  return text;
}

/**
 * Waterfall Verification + Human-Paced Send on the live Baileys socket:
 * - Skips redundant sock.onWhatsApp() calls for already-cached numbers (cuts usync probes ~90%)
 * - Simulates human typing presence ("composing" -> pause) before sending
 * - Enforces safe 20-40s minimum Anti-Ban spacing between messages
 */
async function processPulledJobs(jobs) {
  if (isProcessingJobs || !Array.isArray(jobs) || jobs.length === 0) return;
  isProcessingJobs = true;

  try {
    for (const job of jobs) {
      if (!sock || !isConnected) break;

      const rawCandidates = Array.isArray(job.candidates) && job.candidates.length > 0
        ? job.candidates
        : job.recipientPhone
        ? [
            {
              phone: job.recipientPhone,
              type: job.recipientType || "STUDENT_PRIMARY",
              name: job.recipientName || "",
            },
          ]
        : [];

      const checkedNumbers = [];
      let winner = null;

      for (let i = 0; i < rawCandidates.length; i++) {
        const cand = rawCandidates[i];
        const norm = cleanPhoneDigits(cand.phone);
        if (!norm) continue;
        const jid = `${norm}@s.whatsapp.net`;

        // Skip redundant WhatsApp usync lookup if already verified in 14-day DB cache
        if (cand.preVerified) {
          winner = {
            phone: norm,
            jid,
            type: cand.type || "STUDENT_PRIMARY",
            name: cand.name || null,
          };
          break;
        }

        // Pace uncached waterfall checks (2.5-4.5s) to prevent contact-scraping flags
        if (i > 0) {
          await new Promise((r) => setTimeout(r, 2500 + Math.floor(Math.random() * 2000)));
        }

        try {
          const [check] = await sock.onWhatsApp(jid);
          const exists = Boolean(check?.exists);
          checkedNumbers.push({
            phone: norm,
            type: cand.type || "PARENT_PHONE",
            hasWhatsApp: exists,
          });
          if (exists) {
            winner = {
              phone: norm,
              jid: check.jid || jid,
              type: cand.type || "STUDENT_PRIMARY",
              name: cand.name || null,
            };
            break; // Waterfall complete on first valid WhatsApp account!
          }
        } catch (checkErr) {
          console.warn(`[WA Bridge] onWhatsApp check failed for ${norm}:`, checkErr.message);
        }
      }

      if (!winner) {
        await postToCloud("/api/whatsapp/bridge", {
          action: "report-result",
          notificationId: job.id,
          status: "FAILED_NO_WHATSAPP",
          checkedNumbers,
          errorMessage: "Aucun numéro enregistré sur WhatsApp",
        }).catch((e) => console.error("[WA Bridge] Report FAILED_NO_WHATSAPP error:", e.message));
        // Brief pause even on failed lookups to avoid rapid usync velocity
        await new Promise((r) => setTimeout(r, 4000 + Math.floor(Math.random() * 3000)));
        continue;
      }

      try {
        const finalText = humanizeMessageText(job.text, job.id);

        // Simulate realistic human typing presence before sending
        await sock.presenceSubscribe(winner.jid).catch(() => {});
        await sock.sendPresenceUpdate("composing", winner.jid).catch(() => {});
        const typingMs = 2500 + Math.floor(Math.random() * 3000);
        await new Promise((r) => setTimeout(r, typingMs));
        await sock.sendPresenceUpdate("paused", winner.jid).catch(() => {});
        await new Promise((r) => setTimeout(r, 400 + Math.floor(Math.random() * 500)));

        const sentMsg = await sock.sendMessage(winner.jid, { text: finalText });
        await postToCloud("/api/whatsapp/bridge", {
          action: "report-result",
          notificationId: job.id,
          status: "SENT",
          messageId: sentMsg?.key?.id || null,
          recipientPhone: winner.phone,
          recipientType: winner.type,
          recipientName: winner.name,
          checkedNumbers,
        });
        console.log(`[WA Bridge] Sent notification ${job.id} -> +${winner.phone} (${winner.type})`);
      } catch (sendErr) {
        console.error(`[WA Bridge] Send failed for ${job.id}:`, sendErr.message);
        await postToCloud("/api/whatsapp/bridge", {
          action: "report-result",
          notificationId: job.id,
          status: "FAILED_ERROR",
          errorMessage: sendErr?.message || "Send failed",
          checkedNumbers,
        }).catch(() => {});
      }

      // Safe Anti-Ban randomized interval between messages (minimum 20s - 40s)
      const minSec = Math.max(20, Number(job.minIntervalSeconds || 20));
      const maxSec = Math.max(minSec + 15, Number(job.maxIntervalSeconds || 40));
      const delayMs = Math.floor((minSec + Math.random() * (maxSec - minSec)) * 1000);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  } finally {
    isProcessingJobs = false;
  }
}

async function performDisconnectAndReset(pairingPhone = null) {
  console.log(
    pairingPhone
      ? `[WA Bridge] Resetting session for phone pairing code (+${pairingPhone})...`
      : "[WA Bridge] Executing disconnect/reset command..."
  );
  try {
    if (sock) {
      sock.ev.removeAllListeners();
      if (isConnected) {
        await sock.logout().catch(() => {});
      } else {
        sock.end(undefined);
      }
    }
  } catch {}
  sock = null;
  isConnected = false;
  connectedPhone = null;
  connectedName = null;
  currentQrDataUrl = null;
  currentPairingCode = null;
  currentPairingPhone = pairingPhone || null;
  pendingPairingPhone = pairingPhone || null;
  try {
    fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    fs.mkdirSync(AUTH_DIR, { recursive: true });
  } catch {}
  broadcastSseEvent("status", { isConnected: false });
  triggerImmediateSync();
  setTimeout(startSocket, 500);
}

function triggerImmediateSync() {
  if (isSyncing) {
    pendingImmediateSync = true;
    return;
  }
  syncWithCloud();
}

async function syncWithCloud() {
  if (isSyncing || !CLOUD_APP_URL) return;
  isSyncing = true;
  try {
    const data = await postToCloud("/api/whatsapp/bridge", {
      action: "sync-status",
      isConnected,
      phone: connectedPhone,
      name: connectedName,
      qr: isConnected ? null : currentQrDataUrl,
      pairingCode: isConnected ? null : currentPairingCode,
      pairingPhone: isConnected ? null : currentPairingPhone,
      lastDisconnectCode: isConnected ? null : lastDisconnectCode,
      pullJobs: isConnected && !isProcessingJobs,
    });

    lastCloudSyncOk = true;
    lastCloudSyncAt = new Date().toLocaleTimeString("fr-FR");
    lastCloudError = null;

    if (data?.command === "DISCONNECT" || data?.command === "RESET_SESSION") {
      await performDisconnectAndReset(null);
      return;
    }

    if (typeof data?.command === "string" && data.command.startsWith("PAIR_CODE:")) {
      const targetPhone = cleanPhoneDigits(data.command.slice("PAIR_CODE:".length));
      if (targetPhone) {
        await performDisconnectAndReset(targetPhone);
        return;
      }
    }

    if (isConnected && !isProcessingJobs && Array.isArray(data?.jobs) && data.jobs.length > 0) {
      processPulledJobs(data.jobs);
    }
  } catch (err) {
    lastCloudSyncOk = false;
    lastCloudError = err?.message || "Unreachable";
  } finally {
    isSyncing = false;
    if (pendingImmediateSync) {
      pendingImmediateSync = false;
      setTimeout(syncWithCloud, 50);
    }
  }
}

async function trigger24hCloudCron() {
  if (!CLOUD_APP_URL) return;
  try {
    const res = await postToCloud("/api/cron/whatsapp-24h", { source: "wa-bridge" }, 25000);
    if (res?.stagedCount > 0) {
      console.log(`[WA Bridge] 24h Pre-Lesson Cron staged ${res.stagedCount} reminder(s).`);
    }
  } catch (err) {
    console.warn("[WA Bridge] 24h Cron ping skipped/failed:", err.message);
  }
}

// ============================================================================
// BAILEYS MULTI-DEVICE SOCKET
// ============================================================================

let isStartingSocket = false;
const silentLogger = pino({ level: "silent" });
let credsWriteChain = Promise.resolve();

/**
 * Restores creds.json from creds.json.bak if a sudden PC power-off left creds.json truncated.
 */
function ensureHealthyCredsFile() {
  const credsPath = path.join(AUTH_DIR, "creds.json");
  const backupPath = path.join(AUTH_DIR, "creds.json.bak");
  try {
    if (fs.existsSync(credsPath)) {
      JSON.parse(fs.readFileSync(credsPath, "utf8"));
      return;
    }
  } catch {
    console.warn("[WA Bridge] creds.json corrompu detecte -> tentative de restauration depuis backup...");
  }
  try {
    if (fs.existsSync(backupPath)) {
      const raw = fs.readFileSync(backupPath, "utf8");
      JSON.parse(raw);
      fs.writeFileSync(credsPath, raw, "utf8");
      console.log("[WA Bridge] creds.json restaure avec succes depuis creds.json.bak !");
    }
  } catch {}
}

function scheduleReconnect(delayMs) {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startSocket();
  }, delayMs);
}

async function resolveWaVersion() {
  if (cachedWaVersion) return cachedWaVersion;
  try {
    const live = await fetchLatestWaWebVersion({});
    if (Array.isArray(live?.version) && live.version.length === 3) {
      cachedWaVersion = live.version;
      console.log(`[WA Bridge] Live WhatsApp Web v${cachedWaVersion.join(".")}`);
      return cachedWaVersion;
    }
  } catch {}
  try {
    const latest = await fetchLatestBaileysVersion();
    if (Array.isArray(latest?.version) && latest.version.length === 3) {
      cachedWaVersion = latest.version;
      console.log(`[WA Bridge] Baileys WhatsApp Web v${cachedWaVersion.join(".")}`);
      return cachedWaVersion;
    }
  } catch {}
  console.warn("[WA Bridge] Using bundled WhatsApp Web version");
  return undefined;
}

async function startSocket() {
  if (isStartingSocket) return;
  isStartingSocket = true;
  lastSocketEventAt = Date.now();

  try {
    if (sock) {
      try {
        sock.ev.removeAllListeners();
        sock.end(undefined);
      } catch {}
      sock = null;
    }

    if (!fs.existsSync(AUTH_DIR)) {
      fs.mkdirSync(AUTH_DIR, { recursive: true });
    }
    ensureHealthyCredsFile();
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const version = await resolveWaVersion();

    // Serialize creds writes on Windows to prevent concurrent EPERM/JSON corruption
    const safeSaveCreds = () => {
      credsWriteChain = credsWriteChain
        .then(async () => {
          await saveCreds();
          const credsPath = path.join(AUTH_DIR, "creds.json");
          const backupPath = path.join(AUTH_DIR, "creds.json.bak");
          if (fs.existsSync(credsPath)) {
            const raw = fs.readFileSync(credsPath, "utf8");
            const parsed = JSON.parse(raw);
            if (parsed?.registered) {
              fs.writeFileSync(backupPath, raw, "utf8");
            }
          }
        })
        .catch((err) => {
          console.warn("[WA Bridge] saveCreds warning:", err?.message || err);
        });
    };

    const currentSock = makeWASocket({
      ...(version ? { version } : {}),
      browser: Browsers.macOS("Chrome"),
      logger: silentLogger,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, silentLogger),
      },
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 60000,
      keepAliveIntervalMs: 20000,
      retryRequestDelayMs: 500,
      generateHighQualityLinkPreview: false,
      syncFullHistory: false,
      markOnlineOnConnect: true,
    });
    sock = currentSock;

    currentSock.ev.on("creds.update", safeSaveCreds);

    let pairingCodeRequested = false;

    currentSock.ev.on("connection.update", async (update) => {
      if (sock !== currentSock) return;
      lastSocketEventAt = Date.now();
      const { connection, lastDisconnect, qr } = update;

      // If Owner requested 8-digit phone pairing code, trigger it as soon as socket is ready
      if (pendingPairingPhone && !pairingCodeRequested && !state.creds.registered && (qr || connection === "connecting")) {
        pairingCodeRequested = true;
        const phoneToPair = pendingPairingPhone;
        setTimeout(async () => {
          try {
            if (sock !== currentSock || isConnected) return;
            const rawCode = await currentSock.requestPairingCode(phoneToPair);
            const formatted =
              rawCode && rawCode.length === 8
                ? `${rawCode.slice(0, 4)}-${rawCode.slice(4)}`
                : rawCode;
            currentPairingCode = formatted;
            currentPairingPhone = phoneToPair;
            pendingPairingPhone = null;
            console.log(`[WA Bridge] Code de jumelage genere pour +${phoneToPair} : ${formatted}`);
            triggerImmediateSync();
          } catch (pairErr) {
            console.error("[WA Bridge] requestPairingCode error:", pairErr?.message || pairErr);
            pendingPairingPhone = null;
          }
        }, 1200);
      }

      if (qr) {
        try {
          currentQrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
          const asciiQr = await QRCode.toString(qr, { type: "terminal", small: true }).catch(
            () => ""
          );
          if (asciiQr) origLog("\n" + asciiQr);
          console.log("[WA Bridge] Nouveau QR Code genere -> Synchronisation immediate avec le Cloud...");
          broadcastSseEvent("qr", { qr: currentQrDataUrl });
          triggerImmediateSync();
        } catch (err) {
          console.error("[WA Bridge] QR generation error:", err.message);
        }
      }

      if (connection === "close") {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        lastDisconnectCode = statusCode || null;
        const isRestartRequired =
          statusCode === DisconnectReason.restartRequired || statusCode === 515;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut || statusCode === 401;
        const isConnectionReplaced =
          statusCode === DisconnectReason.connectionReplaced || statusCode === 440;
        const isProtocolRejectedUnregistered = !state.creds.registered && statusCode === 405;

        isConnected = false;
        connectedPhone = null;
        connectedName = null;
        if (!isRestartRequired) {
          currentQrDataUrl = null;
        }

        console.log(
          `[WA Bridge] Connexion fermee (code: ${statusCode}, restartRequired: ${isRestartRequired}, registered: ${Boolean(state.creds.registered)})`
        );

        // NEVER wipe AUTH_DIR on transient 408/428/503/440 drops!
        // Only clear session on explicit 401 loggedOut or unregistered 405 protocol mismatch.
        if (isLoggedOut || isProtocolRejectedUnregistered) {
          currentPairingCode = null;
          cachedWaVersion = null;
          reconnectAttempts = 0;
          try {
            fs.rmSync(AUTH_DIR, { recursive: true, force: true });
            fs.mkdirSync(AUTH_DIR, { recursive: true });
          } catch {}
        }

        broadcastSseEvent("status", { isConnected: false });
        triggerImmediateSync();

        if (isRestartRequired) {
          reconnectAttempts = 0;
          scheduleReconnect(200);
        } else if (isConnectionReplaced) {
          console.warn(
            "[WA Bridge] Code 440 (connectionReplaced): verifiez qu'une seule instance du pont tourne !"
          );
          scheduleReconnect(15000);
        } else {
          reconnectAttempts = Math.min(reconnectAttempts + 1, 5);
          const backoffMs = Math.min(15000, 1000 * Math.pow(2, reconnectAttempts - 1));
          scheduleReconnect(backoffMs);
        }
      } else if (connection === "open") {
        isConnected = true;
        reconnectAttempts = 0;
        currentQrDataUrl = null;
        currentPairingCode = null;
        currentPairingPhone = null;
        pendingPairingPhone = null;
        lastDisconnectCode = null;
        const userJid = currentSock?.user?.id || "";
        connectedPhone = userJid.split(":")[0] || userJid.split("@")[0] || null;
        connectedName = currentSock?.user?.name || "Massinissa School";

        console.log(`[WA Bridge] Connecte a WhatsApp : +${connectedPhone} (${connectedName})`);
        broadcastSseEvent("status", {
          isConnected: true,
          phone: connectedPhone,
          name: connectedName,
        });
        triggerImmediateSync();
      }
    });

    // Forward parent incoming replies to Cloud App
    currentSock.ev.on("messages.upsert", async (m) => {
      if (sock !== currentSock) return;
      lastSocketEventAt = Date.now();
      if (m.type !== "notify") return;
      for (const msg of m.messages) {
        if (msg.key.fromMe) continue;
        const fromJid = msg.key.remoteJid || "";
        if (!fromJid.endsWith("@s.whatsapp.net")) continue;
        const text =
          msg.message?.conversation || msg.message?.extendedTextMessage?.text || "";
        if (text.trim()) {
          const fromPhone = fromJid.split("@")[0];
          postToCloud("/api/whatsapp/bridge", {
            action: "incoming-reply",
            fromPhone,
            text: text.trim().slice(0, 500),
          }).catch(() => {});
        }
      }
    });
  } catch (err) {
    console.error("[WA Bridge] Socket startup error:", err.message);
    reconnectAttempts = Math.min(reconnectAttempts + 1, 5);
    scheduleReconnect(Math.min(15000, 2000 * reconnectAttempts));
  } finally {
    isStartingSocket = false;
  }
}

// ============================================================================
// LOCAL HTTP SERVER (127.0.0.1:5001) — ALL ROUTES PROTECTED BY x-api-key
// ============================================================================

const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-api-key");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
  const reqKey = req.headers["x-api-key"] || url.searchParams.get("apiKey");

  if (reqKey !== API_KEY) {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Unauthorized" }));
    return;
  }

  const readJsonBody = () =>
    new Promise((resolve, reject) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        try {
          resolve(body ? JSON.parse(body) : {});
        } catch (e) {
          reject(e);
        }
      });
    });

  if (req.method === "POST" && url.pathname === "/internal/shutdown") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ success: true }));
    setTimeout(() => process.exit(0), 150);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/session/status") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        isConnected,
        phone: connectedPhone,
        name: connectedName,
        qr: isConnected ? null : currentQrDataUrl,
        lastCloudSyncOk,
        lastCloudSyncAt,
        lastCloudError,
      })
    );
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/session/qr-stream") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    sseClients.push(res);
    res.write(
      `event: status\ndata: ${JSON.stringify({
        isConnected,
        phone: connectedPhone,
        name: connectedName,
      })}\n\n`
    );
    if (currentQrDataUrl && !isConnected) {
      res.write(`event: qr\ndata: ${JSON.stringify({ qr: currentQrDataUrl })}\n\n`);
    }
    req.on("close", () => {
      const idx = sseClients.indexOf(res);
      if (idx !== -1) sseClients.splice(idx, 1);
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/check-number") {
    try {
      const body = await readJsonBody();
      const norm = cleanPhoneDigits(body.phone);
      if (!norm) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid phone" }));
        return;
      }
      if (!sock || !isConnected) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "WhatsApp not connected" }));
        return;
      }
      const jid = `${norm}@s.whatsapp.net`;
      const [result] = await sock.onWhatsApp(jid);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          exists: Boolean(result?.exists),
          jid: result?.jid || null,
        })
      );
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/send-message") {
    try {
      const body = await readJsonBody();
      const { to, text, candidates } = body;
      if (!text || (!to && !Array.isArray(candidates))) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Destination and text required" }));
        return;
      }
      if (!sock || !isConnected) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "WhatsApp non connecté. Scannez le QR Code." }));
        return;
      }

      const list =
        Array.isArray(candidates) && candidates.length > 0
          ? candidates
          : [{ phone: String(to).split("@")[0], type: "STUDENT_PRIMARY" }];

      const checkedNumbers = [];
      let winner = null;
      for (const c of list) {
        const norm = cleanPhoneDigits(c.phone);
        if (!norm) continue;
        const jid = `${norm}@s.whatsapp.net`;
        const [chk] = await sock.onWhatsApp(jid);
        const exists = Boolean(chk?.exists);
        checkedNumbers.push({ phone: norm, type: c.type || "PARENT_PHONE", hasWhatsApp: exists });
        if (exists) {
          winner = { phone: norm, jid: chk.jid || jid, type: c.type, name: c.name || null };
          break;
        }
      }

      if (!winner) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            success: false,
            noWhatsApp: true,
            checkedNumbers,
            error: "Aucun numéro WhatsApp actif trouvé",
          })
        );
        return;
      }

      const jitterMs = Math.floor(Math.random() * 800) + 400;
      await new Promise((r) => setTimeout(r, jitterMs));
      const sentMsg = await sock.sendMessage(winner.jid, { text });

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          success: true,
          messageId: sentMsg?.key?.id,
          status: "SENT",
          recipientPhone: winner.phone,
          recipientType: winner.type,
          recipientName: winner.name,
          checkedNumbers,
        })
      );
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/session/disconnect") {
    await performDisconnectAndReset();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ success: true }));
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "Not found" }));
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`[WA Bridge] Port ${PORT} deja utilise. Lancez ARRETER_PONT_WA.bat d'abord.`);
    process.exit(1);
  }
  console.error("[WA Bridge] Server error:", err.message);
  process.exit(1);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("==============================================================");
  console.log("  MASSINISSA SCHOOL — STANDALONE WHATSAPP BRIDGE (v2.0)");
  console.log(`  Local API      : http://127.0.0.1:${PORT}`);
  console.log(`  Cloud Sync URL : ${CLOUD_APP_URL}`);
  console.log("  Zero-Codebase  : Active (No DB credentials on this PC)");
  console.log("==============================================================");

  startSocket();

  // Continuous Cloud Sync loop (2s while pairing so QR/code reaches browser instantly, 5s when connected)
  let syncTimer = null;
  const scheduleSync = () => {
    syncTimer = setTimeout(async () => {
      await syncWithCloud();
      scheduleSync();
    }, isConnected ? 5000 : 2000);
  };
  scheduleSync();

  // Stuck-socket watchdog: recovers silently after Windows sleep or silent Wi-Fi drop
  setInterval(() => {
    const staleMs = Date.now() - lastSocketEventAt;
    if (!isConnected && !currentQrDataUrl && !isStartingSocket && staleMs > 45000) {
      console.warn("[WA Bridge] Watchdog: socket bloque >45s -> reconnexion automatique...");
      scheduleReconnect(200);
    }
  }, 15000);

  // Hourly 24h Pre-Lesson Cron trigger (runs 20s after boot, then every 60 min)
  setTimeout(trigger24hCloudCron, 20000);
  setInterval(trigger24hCloudCron, 60 * 60 * 1000);
});
