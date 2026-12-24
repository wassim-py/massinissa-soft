"use client";

import React, { useState, useEffect, useTransition, useCallback, useMemo } from "react";
import { useLocale } from "next-intl";
import { toast } from "react-toastify";
import {
  Send,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Search,
  RefreshCw,
  UserX,
  Edit2,
  Trash2,
  MessageSquare,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Users,
  X,
  ShieldCheck,
  PauseCircle,
} from "lucide-react";
import {
  getBranchWhatsAppQueueAction,
  sendSingleWhatsAppNotificationAction,
  sendAllPendingBranchAction,
  cancelQueuedBranchAction,
  dismissWhatsAppNotificationAction,
  updatePendingNotificationMessageAction,
} from "@/lib/whatsappActions";
import WhatsAppPairingPanel from "./WhatsAppPairingPanel";

interface ClassOption {
  id: number;
  name: string;
  branchId: number;
  teacherName: string | null;
}

interface Props {
  initialBranchId?: number;
  branches: Array<{ id: number; name: string }>;
  classes?: ClassOption[];
  initialDate: string; // "YYYY-MM-DD" in Africa/Algiers
  isOwner: boolean;
  userBranchIds: number[];
  currentMode?: "OFF" | "MANUAL" | "AUTO";
  canLinkWhatsApp?: boolean;
}

function shiftDateString(dateStr: string, deltaDays: number): string {
  const parts = dateStr.split("-").map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return dateStr;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + deltaDays));
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatAlgiersTime(dateVal: string | Date, includeDate: boolean): string {
  try {
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) return "";
    if (includeDate) {
      return d.toLocaleString("fr-DZ", {
        timeZone: "Africa/Algiers",
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    }
    return d.toLocaleTimeString("fr-DZ", {
      timeZone: "Africa/Algiers",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export default function WhatsAppQueueClient({
  initialBranchId,
  branches,
  classes = [],
  initialDate,
  isOwner,
  userBranchIds,
  currentMode = "OFF",
  canLinkWhatsApp = false,
}: Props) {
  const locale = useLocale();
  const isAr = locale === "ar";
  const [isPending, startTransition] = useTransition();

  const defaultBranch =
    initialBranchId || (userBranchIds.length > 0 ? userBranchIds[0] : branches[0]?.id || 1);

  const [selectedBranchId, setSelectedBranchId] = useState<number>(defaultBranch);
  const [todayDate, setTodayDate] = useState<string>(initialDate);
  const [selectedDate, setSelectedDate] = useState<string>(initialDate);
  const [classFilter, setClassFilter] = useState<string>("ALL");
  const [triggerFilter, setTriggerFilter] = useState<string>("ALL");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);
  const [queuedCount, setQueuedCount] = useState(0);
  const [antiBanStats, setAntiBanStats] = useState<{
    sentLastHour: number;
    hourlyCap: number;
    sentToday: number;
    dailyCap: number;
    maxPerClick: number;
  } | null>(null);
  const [totalPages, setTotalPages] = useState(1);

  // Edit message modal state
  const [editingItem, setEditingItem] = useState<any>(null);
  const [editText, setEditText] = useState("");

  // Groups available for the currently selected branch
  const branchClasses = useMemo(
    () => classes.filter((c) => c.branchId === selectedBranchId),
    [classes, selectedBranchId]
  );

  // Debounce search input (350ms) so typing student/teacher/group names filters smoothly
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchTerm.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  const loadQueue = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await getBranchWhatsAppQueueAction({
          branchId: selectedBranchId,
          date: selectedDate,
          classId: classFilter === "ALL" ? "ALL" : Number(classFilter),
          triggerType: triggerFilter as any,
          status: statusFilter,
          search: debouncedSearch,
          page,
          pageSize: 15,
        });

        if (res.success) {
          setItems(res.items || []);
          setTotal(res.total || 0);
          setPendingCount(res.pendingCount || 0);
          setQueuedCount(res.queuedCount || 0);
          if (res.antiBanStats) setAntiBanStats(res.antiBanStats);
          setTotalPages(res.totalPages || 1);
          if (res.todayDate) setTodayDate(res.todayDate);
        }
      } catch (err) {
        console.error(err);
        if (!silent) {
          toast.error(isAr ? "فشل تحميل قائمة الانتظار" : "Erreur de chargement de la file d'attente");
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [selectedBranchId, selectedDate, classFilter, triggerFilter, statusFilter, debouncedSearch, page, isAr]
  );

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  // Auto-poll silently while queued/sending items are dispatching via wa-bridge
  useEffect(() => {
    const hasInFlight =
      queuedCount > 0 || items.some((i) => i.status === "QUEUED" || i.status === "SENDING");
    if (!hasInFlight) return;
    const timer = setInterval(() => {
      loadQueue(true);
    }, 4500);
    return () => clearInterval(timer);
  }, [items, queuedCount, loadQueue]);

  const isViewingPastDate = selectedDate !== "ALL" && selectedDate < todayDate;
  const isViewingToday = selectedDate === todayDate;
  const isSearchPending = searchTerm.trim() !== debouncedSearch;
  const hasActiveFilters =
    classFilter !== "ALL" ||
    triggerFilter !== "ALL" ||
    statusFilter !== "ALL" ||
    Boolean(debouncedSearch);
  const maxPerClick = antiBanStats?.maxPerClick || 15;
  const batchSendCount = Math.min(pendingCount, maxPerClick);

  const getTriggerFilterLabel = (type: string) => {
    switch (type) {
      case "ABSENCE":
        return isAr ? "الغيابات" : "Absences";
      case "CREDIT_ZERO_PRE_LESSON_24H":
        return isAr ? "تنبيه 24h قبل الحصة (-1)" : "Alerte 24h (-1)";
      case "CREDIT_ZERO_INSTANT":
        return isAr ? "نفاد الرصيد (0)" : "Solde à 0";
      case "SPECIAL_LESSON_NEW":
        return isAr ? "حصص خاصة جديدة" : "Séances Spéciales";
      case "SPECIAL_LESSON_UPDATE":
        return isAr ? "تعديلات المواعيد" : "Modifications";
      case "SPECIAL_LESSON_CANCELLED":
        return isAr ? "الحصص الملغاة" : "Annulations";
      case "TEACHER_ABSENT":
        return isAr ? "غياب الأستاذ" : "Enseignant absent";
      case "TEACHER_ABSENT_RESTORED":
        return isAr ? "تأكيد حضور الأستاذ" : "Séance maintenue (Prof)";
      default:
        return type;
    }
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setDebouncedSearch(searchTerm.trim());
    setPage(1);
  };

  const handleSendSingle = (notificationId: string) => {
    startTransition(async () => {
      const res = await sendSingleWhatsAppNotificationAction(notificationId);
      if (res.success) {
        toast.success(res.message);
        loadQueue();
      } else if (res.revoked) {
        toast.info(res.message);
        loadQueue();
      } else {
        toast.error(res.message);
      }
    });
  };

  const handleSendAllPending = () => {
    if (pendingCount === 0 || isViewingPastDate || isSearchPending) return;
    const selectedGroupName =
      classFilter !== "ALL"
        ? branchClasses.find((c) => String(c.id) === classFilter)?.name
        : null;

    const filterParts: string[] = [];
    if (selectedGroupName) {
      filterParts.push(isAr ? `الفوج: ${selectedGroupName}` : `Groupe : ${selectedGroupName}`);
    }
    if (triggerFilter !== "ALL") {
      filterParts.push(
        isAr
          ? `النوع: ${getTriggerFilterLabel(triggerFilter)}`
          : `Type : ${getTriggerFilterLabel(triggerFilter)}`
      );
    }
    if (debouncedSearch) {
      filterParts.push(isAr ? `البحث: «${debouncedSearch}»` : `Recherche : « ${debouncedSearch} »`);
    }

    const scopeLine =
      filterParts.length > 0
        ? `\n${isAr ? "الفلاتر المطبّقة:" : "Filtres appliqués :"} ${filterParts.join(" • ")}`
        : "";

    const capWarning =
      pendingCount > maxPerClick
        ? isAr
          ? `\n\n🛡️ حماية ضد الحظر: سيتم إرسال دفعة أولى من ${batchSendCount} رسالة فقط الآن (بفاصل 20–40 ثانية، بحد أقصى ${antiBanStats?.hourlyCap || 20}/ساعة) وإبقاء ${pendingCount - batchSendCount} معلقة للدفعة القادمة.`
          : `\n\n🛡️ Protection Anti-Ban : seul un premier lot de ${batchSendCount} messages sera mis en file maintenant (espacés de 20 à 40s, max ${antiBanStats?.hourlyCap || 20}/h). Les ${pendingCount - batchSendCount} restants resteront en attente.`
        : isAr
        ? `\n\n🛡️ الإرسال مؤمّن بفاصل 20–40 ثانية بين كل رسالة.`
        : `\n\n🛡️ Envoi sécurisé avec délai de 20 à 40 secondes entre chaque message.`;

    const confirmText = isAr
      ? `هل تؤكد إرسال (${batchSendCount}) من أصل (${pendingCount}) رسالة مطابقة للفلاتر الحالية فقط؟${scopeLine}${capWarning}`
      : `Confirmez-vous l'envoi de ${batchSendCount} notification(s) (sur ${pendingCount} correspondant aux filtres actifs uniquement) ?${scopeLine}${capWarning}`;

    if (!confirm(confirmText)) return;

    startTransition(async () => {
      const res = await sendAllPendingBranchAction(selectedBranchId, {
        date: selectedDate === "ALL" ? todayDate : selectedDate,
        classId: classFilter === "ALL" ? "ALL" : Number(classFilter),
        triggerType: triggerFilter as any,
        status: statusFilter,
        search: debouncedSearch,
      });
      if (res.success) {
        toast.success(res.message);
        loadQueue();
      } else {
        toast.error(res.message);
      }
    });
  };

  const handleCancelQueued = () => {
    if (queuedCount === 0) return;
    const msg = isAr
      ? `هل تريد إيقاف إرسال (${queuedCount}) رسالة موجودة في قائمة الانتظار وإعادتها إلى حالة «بانتظار الإرسال»؟`
      : `Mettre en pause les ${queuedCount} message(s) en file d'envoi et les remettre en attente ?`;
    if (!confirm(msg)) return;

    startTransition(async () => {
      const res = await cancelQueuedBranchAction(selectedBranchId);
      if (res.success) {
        toast.info(res.message);
        loadQueue();
      } else {
        toast.error(res.message);
      }
    });
  };

  const handleDismiss = (notificationId: string) => {
    startTransition(async () => {
      const res = await dismissWhatsAppNotificationAction(notificationId);
      if (res.success) {
        toast.info(res.message);
        loadQueue();
      } else {
        toast.error(res.message);
      }
    });
  };

  const handleSaveEdit = () => {
    if (!editingItem) return;
    startTransition(async () => {
      const res = await updatePendingNotificationMessageAction(editingItem.id, editText);
      if (res.success) {
        toast.success(res.message);
        setEditingItem(null);
        loadQueue();
      } else {
        toast.error(res.message);
      }
    });
  };

  const getTriggerBadge = (type: string, revision: number = 1) => {
    switch (type) {
      case "ABSENCE":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-red-100 text-red-800">
            {isAr ? "غياب عن الحصة" : "Absence"}
          </span>
        );
      case "ABSENCE_CORRECTION":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800">
            {isAr ? "تصحيح حضور" : "Rectification"}
          </span>
        );
      case "CREDIT_ZERO_INSTANT":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800">
            {isAr ? "نفاد الرصيد (0)" : "Solde 0"}
          </span>
        );
      case "CREDIT_ZERO_PRE_LESSON_24H":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-orange-100 text-orange-900">
            ⚠️ {isAr ? "تنبيه 24h (رصيد -1)" : "Avertissement 24h (-1)"}
          </span>
        );
      case "SPECIAL_LESSON_NEW":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-purple-100 text-purple-800">
            {isAr ? "حصة خاصة جديدة" : "Séance Spéciale"}
          </span>
        );
      case "SPECIAL_LESSON_UPDATE":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-blue-100 text-blue-900 border border-blue-300">
            🔄 {isAr ? `تعديل مؤكد (تعديل ${revision})` : `Révision ${revision}`}
          </span>
        );
      case "SPECIAL_LESSON_CANCELLED":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-gray-200 text-gray-800">
            ❌ {isAr ? "إلغاء حصة" : "Séance Annulée"}
          </span>
        );
      case "TEACHER_ABSENT":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-900 border border-rose-200">
            🚫 {isAr ? "غياب الأستاذ" : "Prof. absent"}
          </span>
        );
      case "TEACHER_ABSENT_RESTORED":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-900 border border-emerald-200">
            ✅ {isAr ? "الإبقاء على الحصة (حضور الأستاذ)" : "Séance maintenue"}
          </span>
        );
      default:
        return <span className="text-xs text-gray-500">{type}</span>;
    }
  };

  const getStatusBadge = (item: any) => {
    if (item.status === "PENDING_MANUAL" && item.isOutdated) {
      return (
        <span
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-gray-100 text-gray-500 border border-gray-200"
          title={item.outdatedReason || ""}
        >
          <Clock className="w-3 h-3" />
          {isAr ? "منتهي الصلاحية" : "Expiré"}
        </span>
      );
    }

    switch (item.status) {
      case "PENDING_MANUAL":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
            <Clock className="w-3 h-3" />
            {isAr ? "بانتظار الإرسال" : "En attente"}
          </span>
        );
      case "QUEUED":
      case "SENDING":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
            <RefreshCw className="w-3 h-3 animate-spin" />
            {isAr ? "قيد الإرسال..." : "En cours d'envoi..."}
          </span>
        );
      case "SENT":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-emerald-50 text-emerald-700">
            <CheckCircle2 className="w-3 h-3" />
            {isAr ? "تم الإرسال" : "Envoyé"}
          </span>
        );
      case "FAILED_ERROR":
        return (
          <span
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200"
            title={item.errorMessage || ""}
          >
            <AlertTriangle className="w-3 h-3" />
            {isAr ? "فشل الإرسال" : "Échec d'envoi"}
          </span>
        );
      case "REVOKED_PAYMENT":
        return (
          <span
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-teal-50 text-teal-800 border border-teal-200"
            title="Paiement réglé au guichet"
          >
            <CheckCircle2 className="w-3 h-3 text-teal-600" />
            {isAr ? "مُلغى (تم الدفع)" : "Réglé au guichet"}
          </span>
        );
      case "REVOKED_CORRECTED":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-gray-100 text-gray-700">
            {isAr ? "مُلغى (حضر التلميذ)" : "Corrigé présent"}
          </span>
        );
      case "FAILED_NO_WHATSAPP":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
            <UserX className="w-3 h-3" />
            {isAr ? "لا يوجد واتساب" : "Sans WhatsApp"}
          </span>
        );
      case "DISMISSED":
        return (
          <span
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-gray-100 text-gray-500"
            title={item.errorMessage || ""}
          >
            {item.errorMessage?.includes("Expiré")
              ? isAr
                ? "منتهي الصلاحية"
                : "Expiré"
              : isAr
              ? "تم التجاهل"
              : "Ignoré"}
          </span>
        );
      default:
        return <span className="text-xs text-gray-500">{item.status}</span>;
    }
  };

  return (
    <div className="space-y-5 max-w-7xl mx-auto pb-12">
      {/* HEADER SECTION */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 border-b border-gray-200 pb-5">
        <div>
          <div className="flex items-center gap-2">
            <div className="p-2.5 rounded-xl bg-blue-50 text-blue-600">
              <MessageSquare className="w-6 h-6" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-bold text-gray-900">
                  {isAr ? "صندوق إرسال رسائل واتساب (WhatsApp Outbox)" : "Boîte d'envoi WhatsApp"}
                </h1>
                <span
                  className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                    currentMode === "MANUAL"
                      ? "bg-blue-100 text-blue-800"
                      : currentMode === "AUTO"
                      ? "bg-emerald-100 text-emerald-800"
                      : "bg-gray-200 text-gray-700"
                  }`}
                >
                  {currentMode === "MANUAL"
                    ? isAr
                      ? "الوضع: يدوي (MANUAL)"
                      : "Mode : Manuel"
                    : currentMode === "AUTO"
                    ? isAr
                      ? "الوضع: تلقائي (AUTO)"
                      : "Mode : Automatique"
                    : isAr
                    ? "الوضع: معطل (OFF)"
                    : "Mode : Désactivé (OFF)"}
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* BRANCH SELECTOR */}
          {isOwner ? (
            <select
              value={selectedBranchId}
              onChange={(e) => {
                setSelectedBranchId(Number(e.target.value));
                setClassFilter("ALL");
                setPage(1);
              }}
              className="text-xs font-bold border border-gray-300 rounded-lg p-2.5 bg-white text-gray-800"
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="px-3 py-1.5 bg-gray-100 text-gray-700 rounded-lg text-xs font-bold">
              {branches.find((b) => b.id === selectedBranchId)?.name || "Siège"}
            </span>
          )}

          {/* EMERGENCY QUEUE PAUSE BUTTON */}
          {queuedCount > 0 && (
            <button
              type="button"
              onClick={handleCancelQueued}
              disabled={isPending}
              className="px-4 py-2.5 bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 rounded-xl text-xs font-bold transition flex items-center gap-1.5"
              title={
                isAr
                  ? "إيقاف فوري للرسائل التي لم تُرسل بعد"
                  : "Mettre immédiatement en pause la file d'envoi"
              }
            >
              <PauseCircle className="w-4 h-4" />
              <span>
                {isAr ? `إيقاف الملف (${queuedCount})` : `Pause file (${queuedCount})`}
              </span>
            </button>
          )}

          {/* BULK SEND BUTTON (Scoped strictly to ALL active filters + 15/click Anti-Ban cap) */}
          <button
            onClick={handleSendAllPending}
            disabled={isPending || loading || isSearchPending || pendingCount === 0 || isViewingPastDate}
            className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition shadow-sm disabled:bg-gray-200 disabled:text-gray-400 disabled:cursor-not-allowed flex items-center gap-2"
            title={
              isViewingPastDate
                ? isAr
                  ? "لا يمكن إرسال رسائل يوم سابق"
                  : "Envoi bloqué pour les journées passées"
                : hasActiveFilters
                ? isAr
                  ? "يرسل فقط الحالات المطابقة للفلاتر الحالية (بحد أقصى 15 رسالة/دفعة)"
                  : "Envoie uniquement les cas correspondant aux filtres actifs (max 15/lot)"
                : isAr
                ? "يرسل رسائل اليوم المعلقة فقط (بحد أقصى 15 رسالة/دفعة)"
                : "Envoie les messages du jour uniquement (max 15/lot)"
            }
          >
            <Send className="w-4 h-4" />
            <span>
              {hasActiveFilters
                ? isAr
                  ? pendingCount > maxPerClick
                    ? `إرسال ${batchSendCount} من ${pendingCount} (المصفّاة)`
                    : `إرسال الحالات المصفّاة (${pendingCount})`
                  : pendingCount > maxPerClick
                  ? `Envoyer ${batchSendCount}/${pendingCount} (filtre)`
                  : `Envoyer la sélection (${pendingCount})`
                : isAr
                ? pendingCount > maxPerClick
                  ? `إرسال ${batchSendCount} من ${pendingCount} (اليوم)`
                  : `إرسال رسائل اليوم (${pendingCount})`
                : pendingCount > maxPerClick
                ? `Envoyer ${batchSendCount}/${pendingCount} (jour)`
                : `Tout envoyer aujourd'hui (${pendingCount})`}
            </span>
          </button>
        </div>
      </div>

      {/* ANTI-BAN LIVE QUOTA BAR */}
      {antiBanStats && (
        <div
          className={`px-3.5 py-2.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
            antiBanStats.sentLastHour >= antiBanStats.hourlyCap ||
            antiBanStats.sentToday >= antiBanStats.dailyCap
              ? "bg-rose-50 border-rose-200 text-rose-900"
              : antiBanStats.sentLastHour >= antiBanStats.hourlyCap - 4 ||
                antiBanStats.sentToday >= antiBanStats.dailyCap - 15
              ? "bg-amber-50 border-amber-200 text-amber-900"
              : "bg-emerald-50/70 border-emerald-200 text-emerald-900"
          }`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span className="font-bold">
              {isAr ? "الحماية ضد حظر واتساب:" : "Protection Anti-Ban :"}
            </span>
            <span className="font-mono font-bold px-2 py-0.5 rounded bg-white/80 border border-current/15">
              {isAr
                ? `${antiBanStats.sentLastHour}/${antiBanStats.hourlyCap} هذه الساعة`
                : `${antiBanStats.sentLastHour}/${antiBanStats.hourlyCap} cette heure`}
            </span>
            <span className="font-mono font-bold px-2 py-0.5 rounded bg-white/80 border border-current/15">
              {isAr
                ? `${antiBanStats.sentToday}/${antiBanStats.dailyCap} اليوم (كل الفروع)`
                : `${antiBanStats.sentToday}/${antiBanStats.dailyCap} aujourd'hui (global)`}
            </span>
          </div>
          <span className="text-[11px] opacity-85">
            {antiBanStats.sentLastHour >= antiBanStats.hourlyCap ||
            antiBanStats.sentToday >= antiBanStats.dailyCap
              ? isAr
                ? "تم بلوغ الحد الآمن مؤقتاً — سيستأنف الجسر الإرسال تلقائياً بعد التبريد"
                : "Quota sécurisé atteint — reprise automatique après refroidissement"
              : isAr
              ? `فاصل 20–40 ثانية • حد أقصى ${antiBanStats.maxPerClick} رسالة لكل نقرة • الإرسال يشمل الحالات المصفّاة فقط`
              : `Délai 20–40s • Max ${antiBanStats.maxPerClick}/clic • Envoi limité aux filtres actifs`}
          </span>
        </div>
      )}

      {/* WHATSAPP DEVICE PAIRING PANEL (OWNER & ANNEX BRANCH ADMIN ONLY) */}
      {canLinkWhatsApp && <WhatsAppPairingPanel compactWhenConnected />}

      {/* DAY-BY-DAY DATE NAVIGATOR */}
      <div className="bg-white p-3.5 rounded-xl border border-gray-200 shadow-sm flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs font-bold text-gray-700 me-1">
            <Calendar className="w-4 h-4 text-blue-600" />
            <span>{isAr ? "تصفية حسب اليوم:" : "Jour :"}</span>
          </div>

          <div className="inline-flex items-center rounded-lg border border-gray-300 bg-gray-50 overflow-hidden">
            <button
              type="button"
              onClick={() => {
                const base = selectedDate === "ALL" ? todayDate : selectedDate;
                setSelectedDate(shiftDateString(base, -1));
                setPage(1);
              }}
              className="p-2 hover:bg-gray-200 text-gray-700 transition"
              title={isAr ? "اليوم السابق" : "Jour précédent"}
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <input
              type="date"
              value={selectedDate === "ALL" ? "" : selectedDate}
              max={shiftDateString(todayDate, 1)}
              onChange={(e) => {
                setSelectedDate(e.target.value || todayDate);
                setPage(1);
              }}
              className="bg-white px-2.5 py-1.5 text-xs font-mono font-bold text-gray-800 border-x border-gray-200 focus:outline-none"
            />
            <button
              type="button"
              disabled={selectedDate === "ALL" || selectedDate >= todayDate}
              onClick={() => {
                if (selectedDate !== "ALL" && selectedDate < todayDate) {
                  setSelectedDate(shiftDateString(selectedDate, 1));
                  setPage(1);
                }
              }}
              className="p-2 hover:bg-gray-200 text-gray-700 transition disabled:opacity-35 disabled:cursor-not-allowed"
              title={isAr ? "اليوم التالي" : "Jour suivant"}
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setSelectedDate(todayDate);
              setPage(1);
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
              isViewingToday
                ? "bg-blue-600 text-white shadow-xs"
                : "bg-gray-100 hover:bg-gray-200 text-gray-700"
            }`}
          >
            {isAr ? "اليوم" : "Aujourd'hui"}
          </button>

          <button
            type="button"
            onClick={() => {
              setSelectedDate("ALL");
              setPage(1);
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
              selectedDate === "ALL"
                ? "bg-gray-800 text-white shadow-xs"
                : "bg-gray-100 hover:bg-gray-200 text-gray-600"
            }`}
          >
            {isAr ? "كل الأيام (الأرشيف)" : "Tout l'historique"}
          </button>
        </div>

        {/* SEARCH BAR (Student, Teacher, Group, Matricule, Phone) */}
        <form onSubmit={handleSearchSubmit} className="flex items-center gap-2 flex-1 lg:max-w-md">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder={
                isAr
                  ? "بحث بالتلميذ، الأستاذ، الفوج، رقم القيد أو الهاتف..."
                  : "Élève, enseignant, groupe, matricule ou tél..."
              }
              className="pl-9 pr-8 py-2 border border-gray-300 rounded-lg text-xs w-full focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => {
                  setSearchTerm("");
                  setDebouncedSearch("");
                  setPage(1);
                }}
                className="absolute right-2.5 top-2.5 text-gray-400 hover:text-gray-700"
                title={isAr ? "مسح" : "Effacer"}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => loadQueue()}
            className="p-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg transition"
            title={isAr ? "تحديث" : "Actualiser"}
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </form>
      </div>

      {/* SECONDARY FILTERS: BY GROUP + BY TRIGGER + BY STATUS */}
      <div className="bg-white p-3.5 rounded-xl border border-gray-200 shadow-sm flex flex-wrap items-center gap-2.5">
        {/* BY GROUP FILTER */}
        <div className="flex items-center gap-1.5 flex-1 min-w-[210px] max-w-sm">
          <Users className="w-4 h-4 text-gray-400 shrink-0" />
          <select
            value={classFilter}
            onChange={(e) => {
              setClassFilter(e.target.value);
              setPage(1);
            }}
            className="text-xs font-semibold border border-gray-300 rounded-lg p-2 bg-gray-50 text-gray-800 w-full"
          >
            <option value="ALL">
              {isAr
                ? `جميع الأفواج (${branchClasses.length})`
                : `Tous les groupes (${branchClasses.length})`}
            </option>
            {branchClasses.map((cls) => (
              <option key={cls.id} value={String(cls.id)}>
                {cls.name}
                {cls.teacherName ? ` — ${cls.teacherName}` : ""}
              </option>
            ))}
          </select>
        </div>

        {/* TRIGGER FILTER */}
        <select
          value={triggerFilter}
          onChange={(e) => {
            setTriggerFilter(e.target.value);
            setPage(1);
          }}
          className="text-xs font-medium border border-gray-300 rounded-lg p-2 bg-gray-50 text-gray-700"
        >
          <option value="ALL">{isAr ? "جميع أنواع التنبيهات" : "Tous les déclencheurs"}</option>
          <option value="ABSENCE">{isAr ? "الغيابات" : "Absences"}</option>
          <option value="CREDIT_ZERO_PRE_LESSON_24H">
            {isAr ? "تنبيه 24h قبل الحصة (-1)" : "Alerte 24h (-1)"}
          </option>
          <option value="CREDIT_ZERO_INSTANT">{isAr ? "نفاد الرصيد (0)" : "Solde à 0"}</option>
          <option value="SPECIAL_LESSON_NEW">{isAr ? "حصص خاصة جديدة" : "Séances Spéciales"}</option>
          <option value="SPECIAL_LESSON_UPDATE">{isAr ? "تعديلات المواعيد" : "Modifications"}</option>
          <option value="SPECIAL_LESSON_CANCELLED">{isAr ? "الحصص الملغاة" : "Annulations"}</option>
          <option value="TEACHER_ABSENT">{isAr ? "غياب الأستاذ" : "Enseignant absent"}</option>
          <option value="TEACHER_ABSENT_RESTORED">
            {isAr ? "تأكيد حضور الأستاذ" : "Séance maintenue (Prof)"}
          </option>
        </select>

        {/* STATUS FILTER */}
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          className="text-xs font-medium border border-gray-300 rounded-lg p-2 bg-gray-50 text-gray-700"
        >
          <option value="ALL">{isAr ? "جميع الحالات" : "Tous les statuts"}</option>
          <option value="PENDING_MANUAL">{isAr ? "معلق بانتظار الإرسال" : "En attente"}</option>
          <option value="QUEUED">{isAr ? "قيد الإرسال الآن" : "En cours d'envoi"}</option>
          <option value="SENT">{isAr ? "تم الإرسال بنجاح" : "Envoyés"}</option>
          <option value="REVOKED_PAYMENT">{isAr ? "مُلغى (تم دفع الاشتراك)" : "Régularisé guichet"}</option>
          <option value="FAILED_NO_WHATSAPP">{isAr ? "أرقام بدون واتساب" : "Sans WhatsApp"}</option>
          <option value="DISMISSED">{isAr ? "منتهي الصلاحية / متجاهل" : "Expiré / Ignoré"}</option>
        </select>

        {(classFilter !== "ALL" || triggerFilter !== "ALL" || statusFilter !== "ALL" || searchTerm) && (
          <button
            type="button"
            onClick={() => {
              setClassFilter("ALL");
              setTriggerFilter("ALL");
              setStatusFilter("ALL");
              setSearchTerm("");
              setDebouncedSearch("");
              setPage(1);
            }}
            className="text-xs font-bold text-blue-600 hover:underline px-2"
          >
            {isAr ? "إعادة ضبط الفلاتر" : "Réinitialiser"}
          </button>
        )}
      </div>

      {/* PAST-DAY READ-ONLY SAFETY BANNER */}
      {isViewingPastDate && (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
            <span>
              {isAr
                ? `أنت تتصفح أرشيف يوم سابق (${selectedDate}). التنبيهات القديمة محمية تلقائياً ضد الإرسال لتفادي إرسال رسائل متأخرة للأولياء.`
                : `Archive du ${selectedDate} : les alertes des jours passés sont bloquées à l'envoi pour éviter d'envoyer des messages obsolètes aux parents.`}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setSelectedDate(todayDate);
              setPage(1);
            }}
            className="px-3 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-bold shrink-0"
          >
            {isAr ? "العودة لليوم" : "Retour à aujourd'hui"}
          </button>
        </div>
      )}

      {/* QUEUE TABLE */}
      <div className="bg-white border border-gray-200 rounded-2xl shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-gray-400">
            <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-blue-600" />
            <span className="text-xs">{isAr ? "جارٍ التحميل..." : "Chargement de la file..."}</span>
          </div>
        ) : items.length === 0 ? (
          <div className="p-16 text-center text-gray-400">
            <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto mb-3" />
            <h4 className="text-sm font-bold text-gray-800">
              {isAr ? "لا توجد رسائل مطابقة" : "Aucune notification trouvée"}
            </h4>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-gray-50 text-gray-500 font-bold border-b border-gray-200 uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="p-3.5">{isAr ? "التلميذ، الفوج والأستاذ" : "Élève, Groupe & Prof"}</th>
                  <th className="p-3.5">{isAr ? "نوع التنبيه والوقت" : "Déclencheur & Heure"}</th>
                  <th className="p-3.5">{isAr ? "المستلم والهدف" : "Destinataire"}</th>
                  <th className="p-3.5">{isAr ? "معاينة الرسالة" : "Aperçu du message"}</th>
                  <th className="p-3.5">{isAr ? "الحالة" : "Statut"}</th>
                  <th className="p-3.5 text-right">{isAr ? "الإجراءات" : "Actions"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {items.map((item) => {
                  const teacherName = item.lesson?.teacher?.name || item.class?.teacher?.name || null;
                  const canSendItem =
                    (item.status === "PENDING_MANUAL" || item.status === "FAILED_ERROR") &&
                    !item.isOutdated;

                  return (
                    <tr key={item.id} className="hover:bg-gray-50/70 transition">
                      {/* Student + Group + Teacher Info */}
                      <td className="p-3.5">
                        <div className="font-bold text-gray-900 text-sm">{item.student?.name}</div>
                        <div className="text-[11px] text-gray-500 font-mono">
                          Mat: {item.student?.globalNumber} •{" "}
                          <span className="font-sans font-semibold text-gray-700">
                            {item.class?.name || "Classe"}
                          </span>
                        </div>
                        {teacherName && (
                          <div className="text-[10px] text-gray-400 mt-0.5">
                            {isAr ? `الأستاذ: ${teacherName}` : `Prof : ${teacherName}`}
                          </div>
                        )}
                      </td>

                      {/* Trigger + Time */}
                      <td className="p-3.5">
                        <div>{getTriggerBadge(item.triggerType, item.revisionNumber)}</div>
                        {(item.triggerType === "CREDIT_ZERO_INSTANT" ||
                          item.triggerType === "CREDIT_ZERO_PRE_LESSON_24H") &&
                          typeof item.liveNetSessions === "number" && (
                            <div className="mt-1">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold font-mono ${
                                  item.liveNetSessions > 0
                                    ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                    : "bg-rose-50 text-rose-700 border border-rose-200"
                                }`}
                              >
                                {isAr
                                  ? `الرصيد الحالي: ${item.liveNetSessions} حصة`
                                  : `Solde actuel : ${item.liveNetSessions} séance(s)`}
                              </span>
                            </div>
                          )}
                        <div className="text-[10px] text-gray-400 font-mono mt-1">
                          {formatAlgiersTime(item.createdAt, selectedDate === "ALL")}
                        </div>
                      </td>

                      {/* Recipient */}
                      <td className="p-3.5">
                        {item.recipientPhone ? (
                          <div>
                            <span className="font-mono font-bold text-gray-800 block" dir="ltr">
                              +{item.recipientPhone}
                            </span>
                            <span className="text-[10px] text-gray-400">
                              {item.recipientType === "STUDENT_PRIMARY"
                                ? isAr
                                  ? "📱 هاتف التلميذ"
                                  : "📱 Élève"
                                : isAr
                                ? "👨‍👩‍👦 ولي الأمر"
                                : "👨‍👩‍👦 Parent"}
                            </span>
                          </div>
                        ) : (
                          <span className="text-[11px] text-rose-600 font-bold flex items-center gap-1">
                            <UserX className="w-3.5 h-3.5" />
                            {isAr ? "لا يوجد رقم مسجل" : "Aucun numéro"}
                          </span>
                        )}
                      </td>

                      {/* Message Preview */}
                      <td className="p-3.5 max-w-xs">
                        <p className="line-clamp-2 text-gray-600 text-[11px] leading-relaxed">
                          {item.messageContent}
                        </p>
                      </td>

                      {/* Status */}
                      <td className="p-3.5">{getStatusBadge(item)}</td>

                      {/* Actions */}
                      <td className="p-3.5 text-right space-x-1 whitespace-nowrap">
                        {canSendItem && (
                          <>
                            <button
                              onClick={() => handleSendSingle(item.id)}
                              disabled={isPending || !item.recipientPhone}
                              className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-[11px] font-bold transition shadow-xs disabled:bg-gray-200 disabled:text-gray-400 inline-flex items-center gap-1"
                              title={isAr ? "إرسال الآن" : "Envoyer"}
                            >
                              <Send className="w-3 h-3" />
                              <span>
                                {item.status === "FAILED_ERROR"
                                  ? isAr
                                    ? "إعادة"
                                    : "Réessayer"
                                  : isAr
                                  ? "إرسال"
                                  : "Envoyer"}
                              </span>
                            </button>

                            <button
                              onClick={() => {
                                setEditingItem(item);
                                setEditText(item.messageContent);
                              }}
                              className="p-1.5 text-gray-500 hover:text-gray-800 hover:bg-gray-100 rounded-md transition"
                              title={isAr ? "تعديل النص" : "Modifier"}
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>

                            <button
                              onClick={() => handleDismiss(item.id)}
                              className="p-1.5 text-gray-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition"
                              title={isAr ? "تجاهل" : "Ignorer"}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* PAGINATION */}
        {totalPages > 1 && (
          <div className="p-3 bg-gray-50 border-t border-gray-100 flex items-center justify-between text-xs text-gray-500">
            <span>
              {isAr
                ? `صفحة ${page} من ${totalPages} (إجمالي ${total} رسالة)`
                : `Page ${page} sur ${totalPages} (${total} notifications)`}
            </span>
            <div className="flex items-center gap-1">
              <button
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="px-2.5 py-1 border border-gray-200 rounded bg-white disabled:opacity-40"
              >
                {isAr ? "السابق" : "Précédent"}
              </button>
              <button
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="px-2.5 py-1 border border-gray-200 rounded bg-white disabled:opacity-40"
              >
                {isAr ? "التالي" : "Suivant"}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* EDIT MESSAGE MODAL */}
      {editingItem && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-xl space-y-4">
            <h3 className="font-bold text-gray-900 text-base">
              {isAr ? "تعديل نص الرسالة قبل الإرسال" : "Modifier le texte avant l'envoi"}
            </h3>
            <p className="text-xs text-gray-500">
              {isAr
                ? `المستلم: ${editingItem.student?.name} (${editingItem.recipientPhone})`
                : `Destinataire : ${editingItem.student?.name}`}
            </p>
            <textarea
              rows={6}
              value={editText}
              onChange={(e) => setEditText(e.target.value)}
              className="w-full border border-gray-300 rounded-xl p-3 text-xs text-gray-800 leading-relaxed font-mono focus:ring-2 focus:ring-blue-500 focus:outline-none"
            />
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                onClick={() => setEditingItem(null)}
                className="px-4 py-2 border border-gray-200 text-gray-600 rounded-xl text-xs font-bold hover:bg-gray-50"
              >
                {isAr ? "إلغاء" : "Annuler"}
              </button>
              <button
                onClick={handleSaveEdit}
                disabled={isPending}
                className="px-5 py-2 bg-blue-600 text-white rounded-xl text-xs font-bold hover:bg-blue-700"
              >
                {isAr ? "حفظ التعديل" : "Enregistrer"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
