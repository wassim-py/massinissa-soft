"use client";

import React, { useState, useEffect, useTransition, useRef, useCallback } from "react";
import { useTranslations, useLocale } from "next-intl";
import { toast } from "react-toastify";
import {
  QrCode,
  Smartphone,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Power,
  Clock,
  ShieldCheck,
  MessageSquare,
  Sparkles,
  Plus,
  Trash2,
  Save,
  Check,
} from "lucide-react";
import {
  getWhatsAppStatusAction,
  updateWhatsAppConfigAction,
  disconnectWhatsAppSessionAction,
  requestWhatsAppPairingCodeAction,
  resetWhatsAppQrAction,
  saveWhatsAppTemplateAction,
  setActiveWhatsAppTemplateAction,
  deleteWhatsAppTemplateAction,
} from "@/lib/whatsappActions";
import { WhatsAppMode } from "@prisma/client";
import {
  WHATSAPP_TRIGGER_CATALOG,
  WHATSAPP_TRIGGER_MAP,
  WhatsAppTemplateRecord,
  WhatsAppTriggerKey,
  formatWhatsAppMessage,
  findUnknownVariables,
} from "@/lib/whatsappTemplates";

const PREVIEW_SAMPLE_VARS_BY_LOCALE = {
  ar: {
    student_name: "أمين بن علي",
    global_number: "1042",
    class_name: "4AM رياضيات فوج 1",
    teacher_name: "أ. بلقاسم",
    date: "الأحد 25 أكتوبر 2026",
    start_time: "14:00",
    end_time: "16:00",
    branch_name: "AMPHI",
    classroom_name: "قاعة 3",
    old_date: "السبت 24 أكتوبر 2026",
    old_start_time: "10:00",
    old_end_time: "12:00",
    new_date: "الأحد 25 أكتوبر 2026",
    new_start_time: "14:00",
    new_end_time: "16:00",
    lesson_type: "حصة إضافية",
    remaining_credits: 0,
  },
  fr: {
    student_name: "Amine Benali",
    global_number: "1042",
    class_name: "4AM Maths G1",
    teacher_name: "Pr. Belkacem",
    date: "dimanche 25 octobre 2026",
    start_time: "14:00",
    end_time: "16:00",
    branch_name: "AMPHI",
    classroom_name: "Salle 3",
    old_date: "samedi 24 octobre 2026",
    old_start_time: "10:00",
    old_end_time: "12:00",
    new_date: "dimanche 25 octobre 2026",
    new_start_time: "14:00",
    new_end_time: "16:00",
    lesson_type: "séance supplémentaire",
    remaining_credits: 0,
  },
} as const;

export default function WhatsAppSection() {
  const t = useTranslations("configuration");
  const locale = useLocale();
  const isAr = locale === "ar";
  const [isPending, startTransition] = useTransition();

  const [loading, setLoading] = useState(true);
  const [liveStatus, setLiveStatus] = useState<any>(null);
  const [mode, setMode] = useState<WhatsAppMode>("OFF");

  // Trigger Toggles
  const [enableAbsenceTrigger, setEnableAbsenceTrigger] = useState(true);
  const [enableCreditZeroTrigger, setEnableCreditZeroTrigger] = useState(true);
  const [enablePreLesson24hTrigger, setEnablePreLesson24hTrigger] = useState(true);
  const [enableSpecialLessonTrigger, setEnableSpecialLessonTrigger] = useState(true);
  const [enableTeacherAbsentTrigger, setEnableTeacherAbsentTrigger] = useState(true);

  // Dynamic DB-backed Message Templates
  const [dbTemplates, setDbTemplates] = useState<WhatsAppTemplateRecord[]>([]);
  const [selectedTrigger, setSelectedTrigger] = useState<WhatsAppTriggerKey>("ABSENCE");
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftLocale, setDraftLocale] = useState<"ar" | "fr">("ar");
  const [draftBody, setDraftBody] = useState("");
  const [draftIsActive, setDraftIsActive] = useState(true);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [mutatingTemplateId, setMutatingTemplateId] = useState<string | null>(null);

  // Anti-Ban & Quiet Hours (enforced safe floor >= 20s..40s)
  const [minInterval, setMinInterval] = useState(20);
  const [maxInterval, setMaxInterval] = useState(40);
  const [quietHoursEnabled, setQuietHoursEnabled] = useState(true);
  const [quietHoursStart, setQuietHoursStart] = useState("22:00");
  const [quietHoursEnd, setQuietHoursEnd] = useState("08:00");

  const [disconnecting, setDisconnecting] = useState(false);
  const [pairingMethod, setPairingMethod] = useState<"qr" | "phone">("qr");
  const [phoneInput, setPhoneInput] = useState("");
  const [requestingCode, setRequestingCode] = useState(false);
  const [resettingQr, setResettingQr] = useState(false);
  const templateTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const configLoadedRef = useRef(false);
  const isArRef = useRef(isAr);
  useEffect(() => {
    isArRef.current = isAr;
  }, [isAr]);

  const loadTemplateIntoEditor = (
    tpl: WhatsAppTemplateRecord | null,
    trigger: WhatsAppTriggerKey
  ) => {
    if (tpl) {
      setEditingTemplateId(tpl.id);
      setDraftName(tpl.name);
      setDraftLocale(tpl.locale === "fr" ? "fr" : "ar");
      setDraftBody(tpl.body);
      setDraftIsActive(tpl.isActive);
    } else {
      const meta = WHATSAPP_TRIGGER_MAP[trigger];
      setEditingTemplateId(null);
      setDraftName(isAr ? meta.labelAr : meta.labelFr);
      setDraftLocale(isAr ? "ar" : "fr");
      setDraftBody("");
      setDraftIsActive(true);
    }
  };

  // Fetch status on mount and poll liveStatus without overwriting unsaved form edits
  const fetchStatus = useCallback(async (forceHydrateForm = false) => {
    try {
      const res = await getWhatsAppStatusAction();
      if (res.config && (!configLoadedRef.current || forceHydrateForm)) {
        configLoadedRef.current = true;
        setMode(res.config.mode);
        setEnableAbsenceTrigger(res.config.enableAbsenceTrigger);
        setEnableCreditZeroTrigger(res.config.enableCreditZeroTrigger);
        setEnablePreLesson24hTrigger(res.config.enablePreLesson24hTrigger);
        setEnableSpecialLessonTrigger(res.config.enableSpecialLessonTrigger);
        setEnableTeacherAbsentTrigger(res.config.enableTeacherAbsentTrigger ?? true);
        const safeMin = Math.max(20, Number(res.config.minIntervalSeconds || 20));
        const safeMax = Math.max(safeMin + 15, Number(res.config.maxIntervalSeconds || 40));
        setMinInterval(safeMin);
        setMaxInterval(safeMax);
        setQuietHoursEnabled(res.config.quietHoursEnabled);
        setQuietHoursStart(res.config.quietHoursStart);
        setQuietHoursEnd(res.config.quietHoursEnd);

        const fetchedTemplates: WhatsAppTemplateRecord[] = Array.isArray(res.templates)
          ? (res.templates as WhatsAppTemplateRecord[])
          : [];
        setDbTemplates(fetchedTemplates);

        const initialForTrigger =
          fetchedTemplates.find((t) => t.triggerType === "ABSENCE" && t.isActive) ||
          fetchedTemplates.find((t) => t.triggerType === "ABSENCE") ||
          null;
        if (initialForTrigger) {
          setEditingTemplateId(initialForTrigger.id);
          setDraftName(initialForTrigger.name);
          setDraftLocale(initialForTrigger.locale === "fr" ? "fr" : "ar");
          setDraftBody(initialForTrigger.body);
          setDraftIsActive(initialForTrigger.isActive);
        } else {
          const meta = WHATSAPP_TRIGGER_MAP.ABSENCE;
          setEditingTemplateId(null);
          setDraftName(isArRef.current ? meta.labelAr : meta.labelFr);
          setDraftLocale(isArRef.current ? "ar" : "fr");
          setDraftBody("");
          setDraftIsActive(true);
        }
      }
      setLiveStatus(res.liveStatus);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus(true);
  }, [fetchStatus]);

  // Fast 2s polling while waiting to pair (keeps QR fresh & grabs pairing code instantly), 12s once connected
  useEffect(() => {
    const intervalMs = liveStatus?.isConnected ? 12000 : 2000;
    const interval = setInterval(() => {
      fetchStatus(false);
    }, intervalMs);
    return () => clearInterval(interval);
  }, [liveStatus?.isConnected, fetchStatus]);

  const handleRequestPairingCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!phoneInput.trim()) return;
    setRequestingCode(true);
    try {
      const res = await requestWhatsAppPairingCodeAction(phoneInput);
      if (res.success) {
        toast.info(res.message);
      } else {
        toast.error(res.message);
      }
    } catch {
      toast.error("Erreur lors de la génération du code");
    } finally {
      setRequestingCode(false);
    }
  };

  const handleResetQr = async () => {
    setResettingQr(true);
    try {
      const res = await resetWhatsAppQrAction();
      if (res.success) {
        toast.info(res.message);
      } else {
        toast.error(res.message);
      }
    } catch {
      toast.error("Erreur de réinitialisation");
    } finally {
      setResettingQr(false);
    }
  };

  const handleSave = () => {
    startTransition(async () => {
      const res = await updateWhatsAppConfigAction({
        mode,
        enableAbsenceTrigger,
        enableCreditZeroTrigger,
        enablePreLesson24hTrigger,
        enableSpecialLessonTrigger,
        enableTeacherAbsentTrigger,
        minIntervalSeconds: Number(minInterval),
        maxIntervalSeconds: Number(maxInterval),
        quietHoursEnabled,
        quietHoursStart,
        quietHoursEnd,
      });

      if (res.success) {
        if (res.config) {
          setMinInterval(res.config.minIntervalSeconds);
          setMaxInterval(res.config.maxIntervalSeconds);
        }
        toast.success(res.message);
      } else {
        toast.error(res.message);
      }
    });
  };

  const handleSelectTrigger = (trigger: WhatsAppTriggerKey) => {
    setSelectedTrigger(trigger);
    const matching =
      dbTemplates.find((t) => t.triggerType === trigger && t.isActive) ||
      dbTemplates.find((t) => t.triggerType === trigger) ||
      null;
    loadTemplateIntoEditor(matching, trigger);
  };

  const handleNewTemplate = () => {
    loadTemplateIntoEditor(null, selectedTrigger);
  };

  const handleSaveTemplate = async () => {
    if (!draftName.trim()) {
      toast.error(isAr ? "يرجى إدخال اسم القالب" : "Veuillez saisir un nom pour ce modèle");
      return;
    }
    if (!draftBody.trim()) {
      toast.error(isAr ? "يرجى كتابة نص الرسالة" : "Veuillez saisir le contenu du message");
      return;
    }
    setSavingTemplate(true);
    try {
      const res = await saveWhatsAppTemplateAction({
        id: editingTemplateId || undefined,
        triggerType: selectedTrigger,
        locale: draftLocale,
        name: draftName.trim(),
        body: draftBody.trim(),
        isActive: draftIsActive,
      });
      if (res.success) {
        const updatedList = (res.templates || []) as WhatsAppTemplateRecord[];
        setDbTemplates(updatedList);
        if (res.template) {
          loadTemplateIntoEditor(res.template as WhatsAppTemplateRecord, selectedTrigger);
        }
        toast.success(res.message);
      } else {
        toast.error(res.message);
      }
    } catch {
      toast.error(isAr ? "خطأ أثناء حفظ القالب" : "Erreur lors de l'enregistrement du modèle");
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleActivateTemplate = async (tpl: WhatsAppTemplateRecord) => {
    setMutatingTemplateId(tpl.id);
    try {
      const res = await setActiveWhatsAppTemplateAction(tpl.id);
      if (res.success) {
        const updatedList = (res.templates || []) as WhatsAppTemplateRecord[];
        setDbTemplates(updatedList);
        const refreshed = updatedList.find((t) => t.id === tpl.id) || null;
        if (refreshed && editingTemplateId === tpl.id) {
          setDraftIsActive(true);
        }
        toast.success(res.message);
      } else {
        toast.error(res.message);
      }
    } catch {
      toast.error(isAr ? "فشل تفعيل القالب" : "Échec de l'activation du modèle");
    } finally {
      setMutatingTemplateId(null);
    }
  };

  const handleDeleteTemplate = async (tpl: WhatsAppTemplateRecord) => {
    const confirmMsg = isAr
      ? `هل تريد حذف القالب «${tpl.name}» نهائياً من قاعدة البيانات؟`
      : `Supprimer définitivement le modèle « ${tpl.name} » de la base de données ?`;
    if (!confirm(confirmMsg)) return;

    setMutatingTemplateId(tpl.id);
    try {
      const res = await deleteWhatsAppTemplateAction(tpl.id);
      if (res.success) {
        const updatedList = (res.templates || []) as WhatsAppTemplateRecord[];
        setDbTemplates(updatedList);
        if (editingTemplateId === tpl.id) {
          const next =
            updatedList.find((t) => t.triggerType === selectedTrigger && t.isActive) ||
            updatedList.find((t) => t.triggerType === selectedTrigger) ||
            null;
          loadTemplateIntoEditor(next, selectedTrigger);
        }
        toast.info(res.message);
      } else {
        toast.error(res.message);
      }
    } catch {
      toast.error(isAr ? "فشل حذف القالب" : "Échec de la suppression du modèle");
    } finally {
      setMutatingTemplateId(null);
    }
  };

  const handleDisconnect = async () => {
    if (!confirm(isAr ? "هل أنت متأكد من إلغاء ربط هاتف المدرسة بواتساب؟" : "Confirmez-vous la déconnexion de WhatsApp ?")) {
      return;
    }
    setDisconnecting(true);
    try {
      const res = await disconnectWhatsAppSessionAction();
      if (res.success) {
        toast.success(res.message);
        fetchStatus();
      } else {
        toast.error(res.message);
      }
    } catch {
      toast.error("Erreur de déconnexion");
    } finally {
      setDisconnecting(false);
    }
  };

  const insertVariable = (varName: string) => {
    const token = `{${varName}}`;
    const el = templateTextareaRef.current;
    if (el) {
      const start = el.selectionStart ?? draftBody.length;
      const end = el.selectionEnd ?? draftBody.length;
      const updated = draftBody.slice(0, start) + token + draftBody.slice(end);
      setDraftBody(updated);
      requestAnimationFrame(() => {
        el.focus();
        const cursor = start + token.length;
        el.setSelectionRange(cursor, cursor);
      });
    } else {
      setDraftBody((prev) => `${prev}${prev ? " " : ""}${token}`);
    }
  };

  const selectedTriggerMeta = WHATSAPP_TRIGGER_MAP[selectedTrigger];
  const templatesForSelectedTrigger = dbTemplates.filter((t) => t.triggerType === selectedTrigger);
  const unknownVariables = findUnknownVariables(draftBody, selectedTrigger);
  const previewVars = PREVIEW_SAMPLE_VARS_BY_LOCALE[draftLocale];

  const isConnected = liveStatus?.isConnected;

  if (loading) {
    return (
      <div className="p-8 text-center text-muted animate-pulse">
        <div className="h-8 w-64 bg-gray-200 rounded mx-auto mb-4" />
        <div className="h-40 bg-gray-100 rounded-xl max-w-xl mx-auto" />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-5xl mx-auto pb-12">
      {/* 1. DEVICE CONNECTION STATUS CARD */}
      <div className="bg-white border border-gray-200 rounded-2xl p-6 shadow-sm">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 pb-6 border-b border-gray-100">
          <div className="flex items-center gap-3">
            <div className={`p-3 rounded-xl ${isConnected ? "bg-emerald-50 text-emerald-600" : "bg-amber-50 text-amber-600"}`}>
              <Smartphone className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-bold text-gray-900">
                  {isAr ? "ربط هاتف المدرسة بواتساب" : "Liaison WhatsApp de l'établissement"}
                </h3>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold ${
                    isConnected ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
                  }`}
                >
                  <span className={`w-2 h-2 rounded-full ${isConnected ? "bg-emerald-500 animate-pulse" : "bg-amber-500"}`} />
                  {isConnected
                    ? isAr
                      ? "متصل بالهاتف"
                      : "Connecté"
                    : isAr
                    ? "بانتظار مسح رمز QR"
                    : "En attente du scan QR"}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => fetchStatus(false)}
              className="p-2 border border-gray-200 hover:bg-gray-50 rounded-lg text-gray-600 transition"
              title={isAr ? "تحديث الحالة" : "Actualiser"}
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            {isConnected && (
              <button
                onClick={handleDisconnect}
                disabled={disconnecting}
                className="px-4 py-2 bg-red-50 hover:bg-red-100 text-red-600 rounded-lg text-xs font-bold transition flex items-center gap-1.5"
              >
                <Power className="w-4 h-4" />
                {disconnecting ? (isAr ? "جارٍ الإلغاء..." : "Déconnexion...") : isAr ? "إلغاء ربط الهاتف" : "Déconnecter l'appareil"}
              </button>
            )}
          </div>
        </div>

        {/* CONNECTED VIEW */}
        {isConnected ? (
          <div className="pt-6 grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
              <span className="text-xs text-gray-400 font-medium block">
                {isAr ? "رقم الهاتف المتصل" : "Numéro connecté"}
              </span>
              <span className="text-base font-bold font-mono text-gray-800 mt-1 block" dir="ltr">
                +{liveStatus.phone || "213..."}
              </span>
            </div>
            <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
              <span className="text-xs text-gray-400 font-medium block">
                {isAr ? "اسم الحساب" : "Nom du profil"}
              </span>
              <span className="text-base font-bold text-gray-800 mt-1 block">
                {liveStatus.name || "Massinissa School"}
              </span>
            </div>
            <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
              <span className="text-xs text-gray-400 font-medium block">
                {isAr ? "حالة الخادم (OCI)" : "Passerelle (OCI)"}
              </span>
              <span className="text-base font-bold text-emerald-600 mt-1 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" />
                {isAr ? "نشط ومستمر" : "Opérationnel 24/7"}
              </span>
            </div>
          </div>
        ) : (
          /* DISCONNECTED PAIRING VIEW (QR CODE OR 8-DIGIT PHONE CODE) */
          <div className="pt-6 space-y-5">
            {/* Method Switcher */}
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setPairingMethod("qr")}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 ${
                  pairingMethod === "qr"
                    ? "bg-gray-900 text-white shadow-xs"
                    : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                }`}
              >
                <QrCode className="w-4 h-4" />
                {isAr ? "مسح رمز QR" : "Scanner le QR Code"}
              </button>
              <button
                type="button"
                onClick={() => setPairingMethod("phone")}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 ${
                  pairingMethod === "phone"
                    ? "bg-emerald-600 text-white shadow-xs"
                    : "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                }`}
              >
                <Smartphone className="w-4 h-4" />
                {isAr
                  ? "الربط برقم الهاتف (كود 8 أحرف — مستحسن لـ iPhone)"
                  : "Code par numéro (8 caractères — Recommandé iPhone)"}
              </button>
            </div>

            {pairingMethod === "qr" ? (
              <div className="flex flex-col md:flex-row items-center justify-center gap-8">
                <div className="bg-white p-4 border-2 border-dashed border-gray-300 rounded-2xl flex flex-col items-center">
                  {liveStatus?.qr ? (
                    <div className="relative w-56 h-56 flex items-center justify-center">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={liveStatus.qr}
                        alt="WhatsApp QR Code"
                        className="w-56 h-56 rounded-lg object-contain"
                      />
                    </div>
                  ) : (
                    <div className="w-56 h-56 flex flex-col items-center justify-center text-gray-400 bg-gray-50 rounded-lg">
                      <QrCode className="w-12 h-12 animate-pulse mb-2 text-gray-300" />
                      <span className="text-xs text-center px-4">
                        {liveStatus?.bridgeOnline
                          ? isAr
                            ? "جارٍ توليد رمز QR من خادم واتساب..."
                            : "Génération du QR Code en cours..."
                          : isAr
                          ? "جسر واتساب غير مشغّل على الحاسوب الرئيسي. شغّل INSTALLER_ET_DEMARRER_PONT_WA.bat أولاً."
                          : "Pont WhatsApp hors ligne. Lancez INSTALLER_ET_DEMARRER_PONT_WA.bat sur le PC principal."}
                      </span>
                    </div>
                  )}
                  <div className="mt-3 flex items-center gap-3">
                    <span className="text-[11px] text-gray-400 font-mono">
                      {isAr ? "تحديث فوري كل ثانيتين" : "Sync rapide (2s)"}
                    </span>
                    <button
                      type="button"
                      onClick={handleResetQr}
                      disabled={resettingQr}
                      className="text-[11px] font-bold text-blue-600 hover:underline disabled:opacity-50"
                    >
                      {resettingQr
                        ? isAr
                          ? "جارٍ التحديث..."
                          : "Réinitialisation..."
                        : isAr
                        ? "توليد رمز جديد"
                        : "Nouveau QR"}
                    </button>
                  </div>
                </div>

                <div className="max-w-md space-y-3 text-sm text-gray-600">
                  <h4 className="font-bold text-gray-900 text-base">
                    {isAr ? "خطوات ربط هاتف المؤسسة:" : "Instructions de liaison :"}
                  </h4>
                  <ol className="list-decimal list-inside space-y-2 text-xs text-gray-700">
                    <li>
                      {isAr
                        ? "افتح تطبيق واتساب على هاتف إدارة المدرسة."
                        : "Ouvrez WhatsApp sur le smartphone officiel de l'école."}
                    </li>
                    <li>
                      {isAr
                        ? "انتقل إلى الإعدادات > الأجهزة المرتبطة > ربط جهاز."
                        : "Allez dans Réglages > Appareils connectés > Connecter un appareil."}
                    </li>
                    <li>
                      {isAr
                        ? "وجّه كاميرا الهاتف نحو رمز QR المعروض على الشاشة."
                        : "Pointez la caméra du téléphone vers le QR Code affiché."}
                    </li>
                  </ol>
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                    <p>
                      {isAr
                        ? "إذا ظهر خطأ «تحقق من اتصالك» على iPhone: تأكد أن عدد الأجهزة المرتبطة أقل من 4، أو استخدم خيار «الربط برقم الهاتف (كود 8 أحرف)» أعلاه."
                        : "Si l'iPhone affiche « Vérifiez votre connexion » : vérifiez que vous avez moins de 4 appareils connectés, ou utilisez l'onglet « Code par numéro » ci-dessus."}
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              /* 8-DIGIT PHONE PAIRING CODE VIEW (IDEAL FOR IPHONE) */
              <div className="flex flex-col md:flex-row items-center justify-center gap-8">
                <div className="bg-gray-50 p-5 border border-gray-200 rounded-2xl w-full max-w-sm space-y-4">
                  <form onSubmit={handleRequestPairingCode} className="space-y-3">
                    <label className="block text-xs font-bold text-gray-700">
                      {isAr
                        ? "رقم هاتف واتساب المدرسة (مع الصفر أو 213):"
                        : "Numéro WhatsApp de l'école (ex: 0555123456) :"}
                    </label>
                    <input
                      type="tel"
                      value={phoneInput}
                      onChange={(e) => setPhoneInput(e.target.value)}
                      placeholder="0555 12 34 56"
                      dir="ltr"
                      className="w-full px-3 py-2.5 border border-gray-300 rounded-xl text-sm font-mono bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={requestingCode || !phoneInput.trim()}
                      className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition disabled:opacity-50"
                    >
                      {requestingCode
                        ? isAr
                          ? "جارٍ توليد الكود..."
                          : "Génération du code..."
                        : isAr
                        ? "توليد كود الربط (8 أحرف)"
                        : "Générer le code à 8 caractères"}
                    </button>
                  </form>

                  {liveStatus?.pairingCode && (
                    <div className="p-4 bg-white border-2 border-emerald-500 rounded-xl text-center space-y-1">
                      <span className="text-[11px] font-bold text-emerald-700 uppercase block">
                        {isAr ? "أدخل هذا الكود في هاتفك الآن:" : "Entrez ce code sur votre iPhone :"}
                      </span>
                      <div
                        className="text-3xl font-black tracking-[0.2em] text-gray-900 font-mono py-2 select-all"
                        dir="ltr"
                      >
                        {liveStatus.pairingCode}
                      </div>
                      {liveStatus.pairingPhone && (
                        <span className="text-[11px] text-gray-500 font-mono" dir="ltr">
                          +{liveStatus.pairingPhone}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="max-w-md space-y-3 text-sm text-gray-600">
                  <h4 className="font-bold text-gray-900 text-base">
                    {isAr ? "كيفية إدخال الكود على iPhone:" : "Comment saisir le code sur iPhone :"}
                  </h4>
                  <ol className="list-decimal list-inside space-y-2 text-xs text-gray-700">
                    <li>
                      {isAr
                        ? "أدخل رقم هاتف المدرسة أعلاه واضغط «توليد كود الربط»."
                        : "Saisissez le numéro WhatsApp de l'école ci-contre et cliquez sur « Générer le code »."}
                    </li>
                    <li>
                      {isAr
                        ? "على هاتف iPhone: افتح واتساب ← الإعدادات ← الأجهزة المرتبطة ← ربط جهاز."
                        : "Sur l'iPhone : ouvrez WhatsApp > Réglages > Appareils connectés > Connecter un appareil."}
                    </li>
                    <li>
                      {isAr
                        ? "في أسفل الشاشة اضغط «الربط برقم الهاتف بدلاً من ذلك» وأدخل الكود الظاهر (8 أحرف)."
                        : "En bas de l'écran, appuyez sur « Associer avec le numéro de téléphone » et tapez le code affiché (8 caractères)."}
                    </li>
                  </ol>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 2. THE THREE OPERATIONAL MODES */}
      <div className="bg-white border border-gray-200 rounded-2xl p-6 shadow-sm">
        <h3 className="text-base font-bold text-gray-900 mb-4">
          {isAr ? "وضع تشغيل ميزة واتساب" : "Mode de fonctionnement"}
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* OFF */}
          <label
            onClick={() => setMode("OFF")}
            className={`cursor-pointer border-2 rounded-xl p-4 flex flex-col justify-between transition ${
              mode === "OFF"
                ? "border-gray-800 bg-gray-50 ring-2 ring-gray-800/10"
                : "border-gray-200 hover:border-gray-300"
            }`}
          >
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="font-bold text-sm text-gray-900">
                  {isAr ? "معطل (OFF)" : "Désactivé (OFF)"}
                </span>
                <input
                  type="radio"
                  name="waMode"
                  checked={mode === "OFF"}
                  onChange={() => setMode("OFF")}
                  className="accent-gray-900"
                />
              </div>
              <p className="text-xs text-gray-500 leading-relaxed">
                {isAr
                  ? "إيقاف الميزة بالكامل. لا يتم توليد أي إشعارات أو إرسال أي رسائل."
                  : "Moteur inactif. Aucun message généré ni transmis."}
              </p>
            </div>
            <span className="inline-block mt-3 text-[10px] font-bold text-gray-400 uppercase">
              {isAr ? "آمن ومغلق" : "Mode silencieux"}
            </span>
          </label>

          {/* MANUAL */}
          <label
            onClick={() => setMode("MANUAL")}
            className={`cursor-pointer border-2 rounded-xl p-4 flex flex-col justify-between transition ${
              mode === "MANUAL"
                ? "border-blue-600 bg-blue-50/50 ring-2 ring-blue-600/10"
                : "border-gray-200 hover:border-gray-300"
            }`}
          >
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="font-bold text-sm text-blue-950 flex items-center gap-1.5">
                  <MessageSquare className="w-4 h-4 text-blue-600" />
                  {isAr ? "يدوي (MANUAL)" : "Manuel (MANUAL)"}
                </span>
                <input
                  type="radio"
                  name="waMode"
                  checked={mode === "MANUAL"}
                  onChange={() => setMode("MANUAL")}
                  className="accent-blue-600"
                />
              </div>
              <p className="text-xs text-gray-600 leading-relaxed">
                {isAr
                  ? "توضع التنبيهات في قائمة انتظار الفروع للمراجعة، ويقوم إداريو الفروع بالنقر على زر الإرسال يدوياً."
                  : "Mise en file d'attente par succursale. Les administrateurs valident et envoient les alertes."}
              </p>
            </div>
            <span className="inline-block mt-3 text-[10px] font-bold text-blue-600 uppercase">
              {isAr ? "موصى به للتحكم التام" : "Contrôle humain"}
            </span>
          </label>

          {/* AUTO */}
          <label
            onClick={() => setMode("AUTO")}
            className={`cursor-pointer border-2 rounded-xl p-4 flex flex-col justify-between transition ${
              mode === "AUTO"
                ? "border-emerald-600 bg-emerald-50/50 ring-2 ring-emerald-600/10"
                : "border-gray-200 hover:border-gray-300"
            }`}
          >
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="font-bold text-sm text-emerald-950 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-emerald-600" />
                  {isAr ? "تلقائي بالكامل (AUTO)" : "Automatique (AUTO)"}
                </span>
                <input
                  type="radio"
                  name="waMode"
                  checked={mode === "AUTO"}
                  onChange={() => setMode("AUTO")}
                  className="accent-emerald-600"
                />
              </div>
              <p className="text-xs text-gray-600 leading-relaxed">
                {isAr
                  ? "إرسال التنبيهات مباشرة وتلقائياً فور تسجيل الغياب أو برمجة الحصص الخاصة وفق محددات الأمان ومكافحة الحظر."
                  : "Envoi instantané et autonome dès la survenance des déclencheurs via file d'attente anti-ban."}
              </p>
            </div>
            <span className="inline-block mt-3 text-[10px] font-bold text-emerald-600 uppercase">
              {isAr ? "سرعة وأتمتة كاملة" : "100% Autonome"}
            </span>
          </label>
        </div>
      </div>

      {/* 3. TRIGGER SWITCHES */}
      <div className="bg-white border border-gray-200 rounded-2xl p-6 shadow-sm">
        <h3 className="text-base font-bold text-gray-900 mb-4">
          {isAr ? "محددات التنبيهات التلقائية (Triggers)" : "Déclencheurs d'alertes (Triggers)"}
        </h3>

        <div className="space-y-4">
          <label className="flex items-center justify-between p-3.5 bg-gray-50 rounded-xl hover:bg-gray-100/80 transition cursor-pointer">
            <div>
              <span className="font-bold text-sm text-gray-900 block">
                {isAr ? "1. تنبيه غياب التلميذ عن الحصة" : "1. Alerte absence élève"}
              </span>
              <span className="text-xs text-gray-500">
                {isAr
                  ? "يُرسل عند تسجيل التلميذ كغائب، مع إشعار تصحيحي مطمئن في حال التحاقه متأخراً"
                  : "Déclenché lors de la saisie d'absence, avec avis rectificatif en cas de retard"}
              </span>
            </div>
            <input
              type="checkbox"
              checked={enableAbsenceTrigger}
              onChange={(e) => setEnableAbsenceTrigger(e.target.checked)}
              className="w-5 h-5 accent-blue-600 rounded"
            />
          </label>

          <label className="flex items-center justify-between p-3.5 bg-gray-50 rounded-xl hover:bg-gray-100/80 transition cursor-pointer">
            <div>
              <span className="font-bold text-sm text-gray-900 block">
                {isAr ? "2. تنبيه نفاد الرصيد الفوري (0 حصص)" : "2. Alerte épuisement solde (0 séance)"}
              </span>
              <span className="text-xs text-gray-500">
                {isAr
                  ? "يُرسل فور استهلاك آخر حصة في الاشتراك للتذكير بالتجديد"
                  : "Envoyé immédiatement lorsque le solde d'un élève tombe à 0"}
              </span>
            </div>
            <input
              type="checkbox"
              checked={enableCreditZeroTrigger}
              onChange={(e) => setEnableCreditZeroTrigger(e.target.checked)}
              className="w-5 h-5 accent-blue-600 rounded"
            />
          </label>

          <label className="flex items-center justify-between p-3.5 bg-gray-50 rounded-xl hover:bg-gray-100/80 transition cursor-pointer">
            <div>
              <span className="font-bold text-sm text-gray-900 block">
                {isAr ? "3. تنبيه 24 ساعة قبل الحصة (تحذير الرصيد السالب -1)" : "3. Rappel 24h avant cours (Avertissement solde négatif -1)"}
              </span>
              <span className="text-xs text-gray-500">
                {isAr
                  ? "يُرسل قبل 24 ساعة من موعد الحصة للتلاميذ الذين رصيدهم 0 لتحذيرهم بأن الحضور بدون دفع سيجعل الرصيد -1"
                  : "Déclenché 24h avant le cours pour les soldes à 0 afin d'éviter le passage en solde négatif"}
              </span>
            </div>
            <input
              type="checkbox"
              checked={enablePreLesson24hTrigger}
              onChange={(e) => setEnablePreLesson24hTrigger(e.target.checked)}
              className="w-5 h-5 accent-blue-600 rounded"
            />
          </label>

          <label className="flex items-center justify-between p-3.5 bg-gray-50 rounded-xl hover:bg-gray-100/80 transition cursor-pointer">
            <div>
              <span className="font-bold text-sm text-gray-900 block">
                {isAr ? "4. إعلانات وتأكيدات الحصص الخاصة (إضافية / استدراكية)" : "4. Annonces et confirmations de séances spéciales"}
              </span>
              <span className="text-xs text-gray-500">
                {isAr
                  ? "يُرسل عند برمجة حصة خاصة، وعند تعديل موعدها يرسل تأكيداً رسميّاً لتفادي أي التباس"
                  : "Notifie la programmation et confirme expressément toute modification d'horaire"}
              </span>
            </div>
            <input
              type="checkbox"
              checked={enableSpecialLessonTrigger}
              onChange={(e) => setEnableSpecialLessonTrigger(e.target.checked)}
              className="w-5 h-5 accent-blue-600 rounded"
            />
          </label>

          <label className="flex items-center justify-between p-3.5 bg-gray-50 rounded-xl hover:bg-gray-100/80 transition cursor-pointer">
            <div>
              <span className="font-bold text-sm text-gray-900 block">
                {isAr
                  ? "5. إشعار إلغاء حصة بسبب غياب الأستاذ"
                  : "5. Alerte annulation de séance (Enseignant absent)"}
              </span>
              <span className="text-xs text-gray-500">
                {isAr
                  ? "يُرسل للتلاميذ والأولياء فور تسجيل غياب الأستاذ عن الحصة، مع إشعار تأكيد إذا تم التراجع عن الغياب بعد الإرسال"
                  : "Notifie les élèves/parents dès qu'une séance est marquée « Enseignant absent », avec avis de maintien en cas d'annulation du statut"}
              </span>
            </div>
            <input
              type="checkbox"
              checked={enableTeacherAbsentTrigger}
              onChange={(e) => setEnableTeacherAbsentTrigger(e.target.checked)}
              className="w-5 h-5 accent-blue-600 rounded"
            />
          </label>
        </div>
      </div>

      {/* 4. DYNAMIC DATABASE TEMPLATES MANAGER & LIVE PREVIEW */}
      <div className="bg-white border border-gray-200 rounded-2xl p-6 shadow-sm space-y-5">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-gray-900">
              {isAr ? "إدارة قوالب الرسائل (مخزّنة في قاعدة البيانات)" : "Modèles de messages WhatsApp (base de données)"}
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              {isAr
                ? "يمكنك إنشاء، تعديل، تفعيل أو حذف أي قالب رسالة لكل نوع تنبيه دون تعديل الكود."
                : "Créez, modifiez, activez ou supprimez librement les modèles pour chaque déclencheur."}
            </p>
          </div>

          <button
            type="button"
            onClick={handleNewTemplate}
            className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>{isAr ? "قالب جديد لهذا التنبيه" : "Nouveau modèle"}</span>
          </button>
        </div>

        {/* TRIGGER COVERAGE SELECTOR */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {WHATSAPP_TRIGGER_CATALOG.map((meta) => {
            const activeTpl = dbTemplates.find(
              (t) => t.triggerType === meta.triggerType && t.isActive
            );
            const totalForTrigger = dbTemplates.filter(
              (t) => t.triggerType === meta.triggerType
            ).length;
            const isSelected = selectedTrigger === meta.triggerType;

            return (
              <button
                key={meta.triggerType}
                type="button"
                onClick={() => handleSelectTrigger(meta.triggerType)}
                className={`text-start p-3 rounded-xl border transition flex items-start justify-between gap-2 ${
                  isSelected
                    ? "border-blue-600 bg-blue-50/70 ring-2 ring-blue-600/15"
                    : "border-gray-200 hover:border-gray-300 bg-gray-50/50"
                }`}
              >
                <div className="min-w-0">
                  <div className="text-xs font-bold text-gray-900 truncate">
                    {isAr ? meta.labelAr : meta.labelFr}
                  </div>
                  <div className="text-[11px] text-gray-500 truncate mt-0.5">
                    {activeTpl
                      ? `${activeTpl.name} (${activeTpl.locale.toUpperCase()})`
                      : isAr
                      ? "غير مُعدّ — لن يُرسل إشعار"
                      : "Non configuré — envoi désactivé"}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0 mt-0.5">
                  {totalForTrigger > 1 && (
                    <span className="px-1.5 py-0.5 rounded bg-gray-200/80 text-[10px] font-mono text-gray-700">
                      {totalForTrigger}
                    </span>
                  )}
                  {activeTpl ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-500" />
                  )}
                </div>
              </button>
            );
          })}
        </div>

        {/* SAVED TEMPLATES FOR SELECTED TRIGGER */}
        <div className="border-t border-gray-100 pt-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-gray-700">
              {isAr
                ? `القوالب المحفوظة لـ «${selectedTriggerMeta.labelAr}» (${templatesForSelectedTrigger.length}):`
                : `Modèles enregistrés pour « ${selectedTriggerMeta.labelFr} » (${templatesForSelectedTrigger.length}) :`}
            </span>
          </div>

          {templatesForSelectedTrigger.length === 0 ? (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                {isAr
                  ? "لا يوجد أي قالب محفوظ لهذا التنبيه بعد. اكتب نص الرسالة أدناه ثم اضغط «حفظ القالب»."
                  : "Aucun modèle configuré pour ce déclencheur. Rédigez un modèle ci-dessous puis cliquez sur « Enregistrer »."}
              </span>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {templatesForSelectedTrigger.map((tpl) => {
                const isEditing = editingTemplateId === tpl.id;
                const isMutating = mutatingTemplateId === tpl.id;
                return (
                  <div
                    key={tpl.id}
                    className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-xs transition ${
                      isEditing
                        ? "border-blue-600 bg-blue-50 text-blue-950 shadow-xs"
                        : "border-gray-200 bg-white text-gray-800 hover:border-gray-300"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => loadTemplateIntoEditor(tpl, selectedTrigger)}
                      className="flex items-center gap-2 text-start font-bold"
                    >
                      <span>{tpl.name}</span>
                      <span className="px-1.5 py-0.5 rounded bg-gray-100 text-[10px] font-mono uppercase text-gray-600">
                        {tpl.locale}
                      </span>
                      {tpl.isActive && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                          {isAr ? "مفعّل" : "Actif"}
                        </span>
                      )}
                    </button>

                    {!tpl.isActive && (
                      <button
                        type="button"
                        disabled={isMutating}
                        onClick={() => handleActivateTemplate(tpl)}
                        className="px-2 py-0.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[11px] font-bold transition disabled:opacity-50 flex items-center gap-1"
                        title={isAr ? "تعيين كقالب نشط" : "Définir comme modèle actif"}
                      >
                        <Check className="w-3 h-3" />
                        <span>{isAr ? "تفعيل" : "Activer"}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isMutating}
                      onClick={() => handleDeleteTemplate(tpl)}
                      className="p-1 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 transition disabled:opacity-50"
                      title={isAr ? "حذف القالب" : "Supprimer"}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* TEMPLATE EDITOR FORM + LIVE PREVIEW */}
        <div className="border-t border-gray-100 pt-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-1">
              <label className="block text-[11px] font-bold text-gray-600 mb-1">
                {isAr ? "اسم القالب" : "Nom du modèle"}
              </label>
              <input
                type="text"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder={isAr ? selectedTriggerMeta.labelAr : selectedTriggerMeta.labelFr}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-xs text-gray-800 focus:ring-2 focus:ring-blue-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-gray-600 mb-1">
                {isAr ? "لغة القالب والتواريخ" : "Langue du modèle et des dates"}
              </label>
              <select
                value={draftLocale}
                onChange={(e) => setDraftLocale(e.target.value === "fr" ? "fr" : "ar")}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-xs font-bold bg-gray-50 text-gray-800"
              >
                <option value="ar">العربية (AR)</option>
                <option value="fr">Français (FR)</option>
              </select>
            </div>

            <div className="flex items-end">
              <label className="w-full flex items-center justify-between gap-2 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg cursor-pointer">
                <span className="text-xs font-bold text-gray-800">
                  {isAr ? "القالب النشط لهذا التنبيه" : "Modèle actif pour ce déclencheur"}
                </span>
                <input
                  type="checkbox"
                  checked={draftIsActive}
                  onChange={(e) => setDraftIsActive(e.target.checked)}
                  className="w-4 h-4 accent-emerald-600 rounded"
                />
              </label>
            </div>
          </div>

          {/* DYNAMIC VARIABLE CHIPS (SCOPED TO SELECTED TRIGGER) */}
          <div>
            <span className="text-[11px] text-gray-500 font-bold block mb-1.5">
              {isAr
                ? "الوسوم الديناميكية المتاحة لهذا التنبيه (انقر للإدراج عند المؤشر):"
                : "Variables disponibles pour ce déclencheur (cliquer pour insérer) :"}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {selectedTriggerMeta.variables.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => insertVariable(tag)}
                  className="px-2.5 py-1 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-md text-[11px] font-mono transition"
                >
                  +{`{${tag}}`}
                </button>
              ))}
            </div>
          </div>

          {unknownVariables.length > 0 && (
            <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                {isAr ? "وسوم غير معروفة لهذا التنبيه: " : "Variables non reconnues pour ce déclencheur : "}
                <span className="font-mono font-bold">
                  {unknownVariables.map((v) => `{${v}}`).join(", ")}
                </span>
              </span>
            </div>
          )}

          {/* TEXTAREA & LIVE BUBBLE PREVIEW */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <textarea
              ref={templateTextareaRef}
              rows={13}
              value={draftBody}
              onChange={(e) => setDraftBody(e.target.value)}
              placeholder={
                isAr
                  ? "اكتب نص رسالة واتساب هنا واستخدم الوسوم أعلاه مثل {student_name}..."
                  : "Rédigez le message WhatsApp ici avec les variables ci-dessus..."
              }
              className="w-full border border-gray-300 rounded-xl p-3 text-xs text-gray-800 leading-relaxed font-mono focus:ring-2 focus:ring-blue-500 focus:outline-none"
              dir={draftLocale === "ar" ? "rtl" : "ltr"}
            />

            {/* SIMULATED WHATSAPP CHAT BUBBLE */}
            <div className="bg-[#EFEAE2] p-4 rounded-xl border border-gray-200 flex flex-col justify-end">
              <span className="text-[10px] text-gray-500 uppercase font-bold mb-2">
                {isAr ? "معاينة الرسالة كما تظهر لولي الأمر:" : "Aperçu du message WhatsApp :"}
              </span>
              <div className="bg-[#D9FDD3] text-[#111B21] p-3 rounded-lg rounded-tr-none shadow-sm text-xs leading-relaxed max-w-[95%] self-end">
                <p
                  className="whitespace-pre-wrap font-sans"
                  dir={draftLocale === "ar" ? "rtl" : "ltr"}
                >
                  {draftBody.trim()
                    ? formatWhatsAppMessage(draftBody, previewVars, draftLocale)
                    : isAr
                    ? "اكتب نص القالب لمعاينة الرسالة هنا..."
                    : "Saisissez le modèle pour voir l'aperçu ici..."}
                </p>
                <div className="text-[10px] text-gray-500 text-left mt-1 flex items-center justify-end gap-1">
                  <span>14:02</span>
                  <span className="text-[#53BDEB]">✓✓</span>
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-gray-400">
              {editingTemplateId
                ? isAr
                  ? "تعديل قالب محفوظ في قاعدة البيانات"
                  : "Modification d'un modèle existant"
                : isAr
                ? "إنشاء قالب جديد في قاعدة البيانات"
                : "Création d'un nouveau modèle"}
            </span>
            <button
              type="button"
              onClick={handleSaveTemplate}
              disabled={savingTemplate || !draftName.trim() || !draftBody.trim()}
              className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-xs transition disabled:bg-gray-300 flex items-center gap-2"
            >
              <Save className="w-4 h-4" />
              <span>
                {savingTemplate
                  ? isAr
                    ? "جارٍ الحفظ..."
                    : "Enregistrement..."
                  : editingTemplateId
                  ? isAr
                    ? "حفظ التعديلات على القالب"
                    : "Enregistrer les modifications"
                  : isAr
                  ? "إنشاء وحفظ القالب"
                  : "Créer et enregistrer le modèle"}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* 5. ANTI-BAN & QUIET HOURS */}
      <div className="bg-white border border-gray-200 rounded-2xl p-6 shadow-sm">
        <div className="flex items-center gap-2 mb-4">
          <ShieldCheck className="w-5 h-5 text-emerald-600" />
          <h3 className="text-base font-bold text-gray-900">
            {isAr ? "إعدادات الأمان ومكافحة حظر الرقم (Anti-Ban)" : "Sécurité et protection Anti-Ban"}
          </h3>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
            <span className="text-xs font-bold text-gray-800 block mb-1">
              {isAr ? "الفاصل الزمني العشوائي بين الرسائل" : "Délai aléatoire entre messages"}
            </span>
            <p className="text-[11px] text-gray-500 mb-3">
              {isAr
                ? "الحد الأدنى الإجباري 20 ثانية لمنع الحظر الآلي من واتساب"
                : "Minimum obligatoire de 20s pour éviter la suspension WhatsApp"}
            </p>
            <div className="flex items-center gap-2 text-xs font-mono">
              <input
                type="number"
                min={20}
                max={120}
                value={minInterval}
                onChange={(e) => {
                  const val = Math.max(20, Number(e.target.value) || 20);
                  setMinInterval(val);
                  if (maxInterval < val + 15) setMaxInterval(val + 15);
                }}
                className="w-20 px-2.5 py-1.5 bg-white border border-gray-300 rounded-lg text-xs font-bold text-gray-800"
              />
              <span className="text-gray-400">{isAr ? "إلى" : "à"}</span>
              <input
                type="number"
                min={Math.max(35, minInterval + 15)}
                max={180}
                value={maxInterval}
                onChange={(e) => {
                  const val = Math.max(minInterval + 15, Number(e.target.value) || minInterval + 15);
                  setMaxInterval(val);
                }}
                className="w-20 px-2.5 py-1.5 bg-white border border-gray-300 rounded-lg text-xs font-bold text-gray-800"
              />
              <span className="text-gray-500">{isAr ? "ثانية" : "sec"}</span>
            </div>
          </div>

          <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs font-bold text-gray-800">
                {isAr ? "ساعات الهدوء الليلي" : "Période de silence nocturne"}
              </span>
              <input
                type="checkbox"
                checked={quietHoursEnabled}
                onChange={(e) => setQuietHoursEnabled(e.target.checked)}
                className="w-4 h-4 accent-blue-600 rounded"
              />
            </div>
            <p className="text-[11px] text-gray-500 mb-3">
              {isAr
                ? "تأجيل التنبيهات المبرمجة ليلاً إلى صبيحة اليوم التالي الساعة 08:15"
                : "Reporte les envois nocturnes au lendemain matin à 08h15"}
            </p>
            <div className="flex items-center gap-2 text-xs font-mono">
              <Clock className="w-3.5 h-3.5 text-gray-400" />
              <input
                type="time"
                value={quietHoursStart}
                onChange={(e) => setQuietHoursStart(e.target.value)}
                disabled={!quietHoursEnabled}
                className="px-2 py-1 bg-white border border-gray-300 rounded-lg text-xs font-bold text-gray-800 disabled:opacity-50"
              />
              <span className="text-gray-400">{isAr ? "إلى" : "à"}</span>
              <input
                type="time"
                value={quietHoursEnd}
                onChange={(e) => setQuietHoursEnd(e.target.value)}
                disabled={!quietHoursEnabled}
                className="px-2 py-1 bg-white border border-gray-300 rounded-lg text-xs font-bold text-gray-800 disabled:opacity-50"
              />
            </div>
          </div>
        </div>

        {/* ACTIVE ANTI-BAN SHIELD SUMMARY */}
        <div className="mt-4 p-4 rounded-xl bg-emerald-50/70 border border-emerald-200 text-xs text-emerald-950 space-y-1.5">
          <div className="font-bold flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <span>
              {isAr
                ? "درع الحماية النشط تلقائياً (على الخادم وعلى الجسر):"
                : "Bouclier Anti-Ban actif automatiquement (Serveur + Pont) :"}
            </span>
          </div>
          <ul className="list-disc ps-5 space-y-1 text-[11px] text-emerald-900">
            <li>
              {isAr
                ? "حد سرعة عام عبر الفروع الأربعة: حد أقصى 20 رسالة/ساعة و100 رسالة/يوم."
                : "Plafond global sur les 4 sièges : max 20 messages/heure et 100 messages/jour."}
            </li>
            <li>
              {isAr
                ? "استراحة تبريد إجبارية 3 دقائق بعد كل 10 رسائل، وحد أقصى 15 رسالة لكل نقرة إرسال جماعي."
                : "Pause de refroidissement obligatoire de 3 minutes après chaque lot de 10 messages (max 15 par clic groupé)."}
            </li>
            <li>
              {isAr
                ? "محاكاة كتابة بشرية (جارٍ الكتابة 2.5–5.5 ثانية)، تنويع التحية والمرجع الفريد، وتخزين مؤقت لأرقام واتساب لمدة 14 يوماً."
                : "Simulation de frappe humaine (2,5–5,5s), variation des salutations + référence unique, et cache des numéros WhatsApp pendant 14 jours."}
            </li>
          </ul>
        </div>
      </div>

      {/* SAVE BUTTON */}
      <div className="flex items-center justify-end">
        <button
          onClick={handleSave}
          disabled={isPending}
          className="px-8 py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-bold shadow-sm transition disabled:bg-blue-300 flex items-center gap-2"
        >
          {isPending ? (
            <span>{isAr ? "جارٍ الحفظ..." : "Enregistrement..."}</span>
          ) : (
            <>
              <CheckCircle2 className="w-4 h-4" />
              <span>{isAr ? "حفظ إعدادات واتساب" : "Enregistrer la configuration"}</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}
