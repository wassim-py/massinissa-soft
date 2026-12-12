"use client";

import React, { useState, useEffect, useCallback } from "react";
import { useLocale } from "next-intl";
import { toast } from "react-toastify";
import {
  QrCode,
  Smartphone,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Power,
  Info,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import {
  getWhatsAppStatusAction,
  disconnectWhatsAppSessionAction,
  requestWhatsAppPairingCodeAction,
  resetWhatsAppQrAction,
} from "@/lib/whatsappActions";

interface WhatsAppPairingPanelProps {
  compactWhenConnected?: boolean;
}

export default function WhatsAppPairingPanel({
  compactWhenConnected = true,
}: WhatsAppPairingPanelProps) {
  const locale = useLocale();
  const isAr = locale === "ar";

  const [loading, setLoading] = useState(true);
  const [liveStatus, setLiveStatus] = useState<any>(null);
  const [pairingMethod, setPairingMethod] = useState<"qr" | "phone">("qr");
  const [phoneInput, setPhoneInput] = useState("");
  const [requestingCode, setRequestingCode] = useState(false);
  const [resettingQr, setResettingQr] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await getWhatsAppStatusAction();
      setLiveStatus(res.liveStatus);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  useEffect(() => {
    const intervalMs = liveStatus?.isConnected ? 12000 : 2000;
    const timer = setInterval(fetchStatus, intervalMs);
    return () => clearInterval(timer);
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
      toast.error(isAr ? "حدث خطأ أثناء توليد الكود" : "Erreur lors de la génération du code");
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
      toast.error(isAr ? "فشل تحديث الرمز" : "Erreur de réinitialisation");
    } finally {
      setResettingQr(false);
    }
  };

  const handleDisconnect = async () => {
    if (
      !confirm(
        isAr
          ? "هل أنت متأكد من إلغاء ربط هاتف المدرسة بواتساب؟"
          : "Confirmez-vous la déconnexion du téléphone WhatsApp ?"
      )
    ) {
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
      toast.error(isAr ? "خطأ في قطع الاتصال" : "Erreur de déconnexion");
    } finally {
      setDisconnecting(false);
    }
  };

  const isConnected = Boolean(liveStatus?.isConnected);

  if (loading) {
    return (
      <div className="bg-white border border-gray-200 rounded-2xl p-5 shadow-sm animate-pulse">
        <div className="h-5 w-56 bg-gray-200 rounded" />
      </div>
    );
  }

  return (
    <div className="bg-white border border-gray-200 rounded-2xl p-5 shadow-sm">
      {/* HEADER BAR */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div
            className={`p-2.5 rounded-xl ${
              isConnected ? "bg-emerald-50 text-emerald-600" : "bg-amber-50 text-amber-600"
            }`}
          >
            <Smartphone className="w-5 h-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-gray-900">
                {isAr ? "ربط هاتف المدرسة بواتساب" : "Liaison du numéro WhatsApp"}
              </h3>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                  isConnected ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    isConnected ? "bg-emerald-500 animate-pulse" : "bg-amber-500"
                  }`}
                />
                {isConnected
                  ? isAr
                    ? `متصل (+${liveStatus.phone || "213..."})`
                    : `Connecté (+${liveStatus.phone || "213..."})`
                  : isAr
                  ? "غير متصل — امسح رمز QR للربط"
                  : "Non connecté — Scannez le QR Code"}
              </span>
            </div>
            <p className="text-[11px] text-gray-500 mt-0.5">
              {isConnected
                ? isAr
                  ? `الحساب: ${liveStatus.name || "Massinissa School"} • الجسر نشط`
                  : `Profil : ${liveStatus.name || "Massinissa School"} • Passerelle active`
                : isAr
                ? "صلاحية الربط مفعّلة لحساب فرع ANNEX والمالك"
                : "Accès liaison WhatsApp autorisé (Propriétaire & Siège ANNEX)"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={fetchStatus}
            className="p-2 border border-gray-200 hover:bg-gray-50 rounded-lg text-gray-600 transition"
            title={isAr ? "تحديث الحالة" : "Actualiser"}
          >
            <RefreshCw className="w-4 h-4" />
          </button>

          {isConnected && (
            <>
              {compactWhenConnected && (
                <button
                  type="button"
                  onClick={() => setExpanded((v) => !v)}
                  className="px-3 py-1.5 border border-gray-200 hover:bg-gray-50 text-gray-700 rounded-lg text-xs font-bold transition flex items-center gap-1"
                >
                  {expanded ? (
                    <>
                      <ChevronUp className="w-3.5 h-3.5" />
                      {isAr ? "إخفاء التفاصيل" : "Réduire"}
                    </>
                  ) : (
                    <>
                      <ChevronDown className="w-3.5 h-3.5" />
                      {isAr ? "التفاصيل" : "Détails"}
                    </>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={handleDisconnect}
                disabled={disconnecting}
                className="px-3 py-1.5 bg-red-50 hover:bg-red-100 text-red-600 rounded-lg text-xs font-bold transition flex items-center gap-1.5 disabled:opacity-50"
              >
                <Power className="w-3.5 h-3.5" />
                {disconnecting
                  ? isAr
                    ? "جارٍ الإلغاء..."
                    : "Déconnexion..."
                  : isAr
                  ? "إلغاء الربط"
                  : "Déconnecter"}
              </button>
            </>
          )}
        </div>
      </div>

      {/* CONNECTED DETAILS */}
      {isConnected && (!compactWhenConnected || expanded) && (
        <div className="mt-4 pt-4 border-t border-gray-100 grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="bg-gray-50 p-3 rounded-xl border border-gray-100">
            <span className="text-[11px] text-gray-400 font-medium block">
              {isAr ? "رقم الهاتف المتصل" : "Numéro connecté"}
            </span>
            <span className="text-sm font-bold font-mono text-gray-800 mt-0.5 block" dir="ltr">
              +{liveStatus.phone || "213..."}
            </span>
          </div>
          <div className="bg-gray-50 p-3 rounded-xl border border-gray-100">
            <span className="text-[11px] text-gray-400 font-medium block">
              {isAr ? "اسم الحساب" : "Nom du profil"}
            </span>
            <span className="text-sm font-bold text-gray-800 mt-0.5 block">
              {liveStatus.name || "Massinissa School"}
            </span>
          </div>
          <div className="bg-gray-50 p-3 rounded-xl border border-gray-100">
            <span className="text-[11px] text-gray-400 font-medium block">
              {isAr ? "حالة الجسر" : "Statut du pont"}
            </span>
            <span className="text-sm font-bold text-emerald-600 mt-0.5 flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4" />
              {isAr ? "متصل وجاهز للإرسال" : "En ligne & prêt"}
            </span>
          </div>
        </div>
      )}

      {/* DISCONNECTED PAIRING VIEW */}
      {!isConnected && (
        <div className="mt-5 pt-5 border-t border-gray-100 space-y-5">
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
                  <div className="relative w-52 h-52 flex items-center justify-center">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={liveStatus.qr}
                      alt="WhatsApp QR Code"
                      className="w-52 h-52 rounded-lg object-contain"
                    />
                  </div>
                ) : (
                  <div className="w-52 h-52 flex flex-col items-center justify-center text-gray-400 bg-gray-50 rounded-lg">
                    <QrCode className="w-10 h-10 animate-pulse mb-2 text-gray-300" />
                    <span className="text-xs text-center px-3">
                      {liveStatus?.bridgeOnline
                        ? isAr
                          ? "جارٍ توليد رمز QR من خادم واتساب..."
                          : "Génération du QR Code en cours..."
                        : isAr
                        ? "جسر واتساب غير مشغّل على الحاسوب الرئيسي."
                        : "Pont WhatsApp hors ligne sur le PC principal."}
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
                <h4 className="font-bold text-gray-900 text-sm">
                  {isAr ? "خطوات ربط هاتف المؤسسة:" : "Instructions de liaison :"}
                </h4>
                <ol className="list-decimal list-inside space-y-1.5 text-xs text-gray-700">
                  <li>
                    {isAr
                      ? "افتح تطبيق واتساب على هاتف المدرسة."
                      : "Ouvrez WhatsApp sur le smartphone de l'école."}
                  </li>
                  <li>
                    {isAr
                      ? "انتقل إلى الإعدادات > الأجهزة المرتبطة > ربط جهاز."
                      : "Allez dans Réglages > Appareils connectés > Connecter un appareil."}
                  </li>
                  <li>
                    {isAr
                      ? "امسح رمز QR المعروض على الشاشة."
                      : "Pointez la caméra du téléphone vers le QR Code affiché."}
                  </li>
                </ol>
                <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                  <p>
                    {isAr
                      ? "على iPhone: إذا ظهر خطأ الاتصال، استخدم خيار «الربط برقم الهاتف (كود 8 أحرف)» أعلاه."
                      : "Sur iPhone : en cas d'erreur de connexion, utilisez l'onglet « Code par numéro » ci-dessus."}
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-col md:flex-row items-center justify-center gap-8">
              <div className="bg-gray-50 p-4 border border-gray-200 rounded-2xl w-full max-w-sm space-y-3">
                <form onSubmit={handleRequestPairingCode} className="space-y-2.5">
                  <label className="block text-xs font-bold text-gray-700">
                    {isAr
                      ? "رقم هاتف واتساب المدرسة (مثال: 0555123456):"
                      : "Numéro WhatsApp de l'école (ex: 0555123456) :"}
                  </label>
                  <input
                    type="tel"
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    placeholder="0555 12 34 56"
                    dir="ltr"
                    className="w-full px-3 py-2 border border-gray-300 rounded-xl text-sm font-mono bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={requestingCode || !phoneInput.trim()}
                    className="w-full py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition disabled:opacity-50"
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
                  <div className="p-3.5 bg-white border-2 border-emerald-500 rounded-xl text-center space-y-1">
                    <span className="text-[11px] font-bold text-emerald-700 uppercase block">
                      {isAr ? "أدخل هذا الكود في الهاتف:" : "Entrez ce code sur le téléphone :"}
                    </span>
                    <div
                      className="text-2xl font-black tracking-[0.2em] text-gray-900 font-mono py-1 select-all"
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

              <div className="max-w-md space-y-2.5 text-sm text-gray-600">
                <h4 className="font-bold text-gray-900 text-sm">
                  {isAr ? "كيفية إدخال الكود على الهاتف:" : "Comment saisir le code sur iPhone :"}
                </h4>
                <ol className="list-decimal list-inside space-y-1.5 text-xs text-gray-700">
                  <li>
                    {isAr
                      ? "أدخل رقم هاتف المدرسة أعلاه واضغط «توليد كود الربط»."
                      : "Saisissez le numéro WhatsApp de l'école et cliquez sur « Générer le code »."}
                  </li>
                  <li>
                    {isAr
                      ? "على الهاتف: واتساب ← الإعدادات ← الأجهزة المرتبطة ← ربط جهاز."
                      : "Sur le téléphone : WhatsApp > Réglages > Appareils connectés > Connecter un appareil."}
                  </li>
                  <li>
                    {isAr
                      ? "اضغط «الربط برقم الهاتف بدلاً من ذلك» وأدخل الكود الظاهر."
                      : "Appuyez sur « Associer avec le numéro de téléphone » et tapez le code affiché."}
                  </li>
                </ol>
                <div className="p-2.5 bg-blue-50 border border-blue-100 rounded-xl text-xs text-blue-800 flex items-start gap-2">
                  <Info className="w-4 h-4 shrink-0 mt-0.5" />
                  <p>
                    {isAr
                      ? "بمجرد الربط تبقى الجلسة محفوظة تلقائياً حتى بعد إعادة تشغيل الحاسوب."
                      : "Une fois lié, la session reste enregistrée automatiquement."}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
