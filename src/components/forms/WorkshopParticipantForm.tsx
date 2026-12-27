"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { registerParticipantSchema, RegisterParticipantSchema } from "@/lib/formValidationSchemas";
import {
  registerParticipant,
  updateWorkshopParticipant,
  searchStudentsForWorkshopAction,
} from "@/lib/actions";

import {
  Dispatch,
  SetStateAction,
  useEffect,
  useRef,
  useState,
  startTransition,
} from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations, useLocale } from "next-intl";
import { toast } from "react-toastify";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import PrintWorkshopTicketButton from "../PrintWorkshopTicketButton";
import { formatDZD } from "@/lib/algiersDate";
import {
  CheckCircle2,
  CreditCard,
  Landmark,
  Loader2,
  Search,
  UserCheck,
  X,
} from "lucide-react";

type FormSchema = RegisterParticipantSchema & { id?: number };

type StudentSuggestion = {
  id: string;
  name: string;
  phone: string | null;
  parentPhone?: string | null;
  sex: string;
  globalNumber?: number | null;
  registeredBranch?: { name: string } | null;
  isAlreadyInWorkshop?: boolean;
};

const WorkshopParticipantForm = ({
  type,
  workshopId,
  workshopTitle = "",
  workshopPrice = 0,
  workshopBranchName,
  data,
  setOpen,
  onRegisterAndPay,
  hideExistingSearch = false,
  onSuccess,
}: {
  type: "create" | "update";
  workshopId: number;
  workshopTitle?: string;
  workshopPrice?: number;
  workshopBranchName?: string;
  data?: any;
  setOpen: Dispatch<SetStateAction<boolean>>;
  onRegisterAndPay?: (participant: any) => void;
  hideExistingSearch?: boolean;
  onSuccess?: (participant?: any) => void;
}) => {
  const router = useRouter();
  const locale = useLocale();
  const isAr = locale === "ar";
  const t = useTranslations("workshops");
  const tCommon = useTranslations("common");

  const submitModeRef = useRef<"create" | "create_and_pay">("create");
  const searchRequestIdRef = useRef(0);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [activeSubmittingMode, setActiveSubmittingMode] = useState<"create" | "create_and_pay">("create");
  const [searchQuery, setSearchQuery] = useState("");
  const [suggestions, setSuggestions] = useState<StudentSuggestion[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [selectedStudent, setSelectedStudent] = useState<StudentSuggestion | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [ccpSuccessParticipant, setCcpSuccessParticipant] = useState<any>(null);

  const existingCashNetPaid =
    type === "update"
      ? Math.max(0, Number(data?.totalPaid || 0) - Number(data?.totalRefunded || 0))
      : 0;
  const maxAllowedCcp = Math.max(0, Math.round((workshopPrice - existingCashNetPaid) * 100) / 100);

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    formState: { errors },
  } = useForm<FormSchema>({
    resolver: zodResolver(registerParticipantSchema),
    defaultValues: {
      id: data?.id,
      studentId: data?.studentId || undefined,
      name: data?.Student?.name || data?.name || "",
      phone: data?.Student?.phone || data?.phone || "",
      gender: data?.gender || "MALE",
      workshopId: workshopId,
      isCcpPaid: Boolean(data?.isCcpPaid),
      ccpPaidAmount: data?.ccpPaidAmount !== undefined && data?.ccpPaidAmount !== null
        ? Number(data.ccpPaidAmount)
        : 0,
    },
  });

  const watchedIsCcpPaid = Boolean(watch("isCcpPaid"));
  const rawWatchedCcpAmount = watch("ccpPaidAmount");
  const watchedCcpAmount = watchedIsCcpPaid
    ? Math.max(0, Number(rawWatchedCcpAmount || 0) || 0)
    : 0;
  const effectiveTotalPreview = existingCashNetPaid + watchedCcpAmount;
  const remainingPreview = Math.max(
    0,
    Math.round((workshopPrice - effectiveTotalPreview) * 100) / 100
  );
  const canOpenCashPaymentAfterCreate =
    type === "create" && Boolean(onRegisterAndPay) && remainingPreview > 0;

  useEffect(() => {
    if (type !== "create" || selectedStudent || hideExistingSearch) return;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSuggestions([]);
      setHasSearched(false);
      setIsSearching(false);
      return;
    }

    const requestId = ++searchRequestIdRef.current;
    const timer = setTimeout(async () => {
      setIsSearching(true);
      try {
        const res = await searchStudentsForWorkshopAction(trimmed, workshopId);
        if (searchRequestIdRef.current === requestId) {
          setSuggestions(res as StudentSuggestion[]);
          setHasSearched(true);
        }
      } catch {
        if (searchRequestIdRef.current === requestId) {
          setSuggestions([]);
          setHasSearched(true);
        }
      } finally {
        if (searchRequestIdRef.current === requestId) {
          setIsSearching(false);
        }
      }
    }, 220);

    return () => clearTimeout(timer);
  }, [searchQuery, type, selectedStudent, workshopId, hideExistingSearch]);

  const handleSelectExistingStudent = (stu: StudentSuggestion) => {
    if (stu.isAlreadyInWorkshop) return;
    setSelectedStudent(stu);
    setValue("studentId", stu.id);
    setValue("name", stu.name, { shouldValidate: true });
    setValue("phone", stu.phone || stu.parentPhone || "", { shouldValidate: true });
    if (stu.sex === "MALE" || stu.sex === "FEMALE") {
      setValue("gender", stu.sex, { shouldValidate: true });
    }
    setSearchQuery("");
    setSuggestions([]);
    setHasSearched(false);
  };

  const handleClearExistingStudent = () => {
    setSelectedStudent(null);
    setValue("studentId", undefined);
    setValue("name", "");
    setValue("phone", "");
  };

  const onSubmit = async (formData: FormSchema) => {
    const mode = submitModeRef.current;
    const isCcp = Boolean(formData.isCcpPaid);
    const ccpAmt = isCcp ? Math.max(0, Number(formData.ccpPaidAmount || 0) || 0) : 0;

    if (isCcp && ccpAmt > maxAllowedCcp + 0.01) {
      toast.error(
        isAr
          ? `مبلغ CCP (${formatDZD(ccpAmt, "ar")}) يتجاوز الحد الأقصى المسموح (${formatDZD(maxAllowedCcp, "ar")}).`
          : `Le montant CCP (${formatDZD(ccpAmt, "fr")}) dépasse le maximum autorisé (${formatDZD(maxAllowedCcp, "fr")}).`
      );
      return;
    }

    setIsSubmitting(true);
    setActiveSubmittingMode(mode);

    const payload: any = {
      ...formData,
      workshopId,
      isCcpPaid: isCcp,
      ccpPaidAmount: ccpAmt,
      ...(type === "update" && { id: data.id }),
    };

    try {
      const initialState = { success: false, error: false, message: "" };
      const res: any =
        type === "create"
          ? await registerParticipant(initialState, payload)
          : await updateWorkshopParticipant(initialState, payload);

      if (res?.success) {
        toast.success(res.message);
        onSuccess?.(res.participant);
        startTransition(() => {
          router.refresh();
        });

        if (type === "create" && res.participant) {
          const createdParticipant = res.participant;
          const createdCcpPaid = createdParticipant.isCcpPaid
            ? Number(createdParticipant.ccpPaidAmount || 0)
            : 0;
          const remainingAfterRegistration = Math.max(
            0,
            Math.round((workshopPrice - createdCcpPaid) * 100) / 100
          );

          if (mode === "create_and_pay" && onRegisterAndPay && remainingAfterRegistration > 0) {
            onRegisterAndPay(createdParticipant);
            return;
          }

          if (createdParticipant.isCcpPaid && createdCcpPaid > 0) {
            setCcpSuccessParticipant(createdParticipant);
            return;
          }
        }

        setOpen(false);
      } else {
        toast.error(
          res?.message ||
            (isAr ? "حدث خطأ أثناء حفظ البيانات." : "Une erreur est survenue lors de l'enregistrement.")
        );
      }
    } catch (err: any) {
      toast.error(
        err?.message ||
          (isAr ? "حدث خطأ أثناء حفظ البيانات." : "Une erreur est survenue lors de l'enregistrement.")
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  // Post-registration CCP confirmation screen with 1-click Print CCP Ticket
  if (ccpSuccessParticipant) {
    const ccpAmount = Number(ccpSuccessParticipant.ccpPaidAmount || 0);
    const remainingAfterCcp = Math.max(
      0,
      Math.round((workshopPrice - ccpAmount) * 100) / 100
    );
    const pName =
      ccpSuccessParticipant.Student?.name ||
      ccpSuccessParticipant.name ||
      `${t("student")} #${ccpSuccessParticipant.id}`;
    const pPhone =
      ccpSuccessParticipant.Student?.phone || ccpSuccessParticipant.phone || null;

    return (
      <div className="flex flex-col gap-4 p-5 font-sans">
        <div className="flex items-center gap-3 text-emerald-700 bg-emerald-50 p-4 rounded-xl border border-emerald-200">
          <div className="w-10 h-10 rounded-full bg-emerald-100 flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-6 h-6 text-emerald-600" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-bold text-sm text-gray-900">
                {isAr ? "تم تسجيل التلميذ بنجاح" : "Participant inscrit avec succès"}
              </h3>
              <Badge variant="secondary" size="sm" className="bg-indigo-100 text-indigo-800 border-indigo-200">
                CCP
              </Badge>
            </div>
            <p className="text-xs text-emerald-900 mt-0.5">
              {pName}
              {ccpSuccessParticipant.chairNumber ? ` • #${ccpSuccessParticipant.chairNumber}` : ""}
              {workshopTitle ? ` • ${workshopTitle}` : ""}
            </p>
          </div>
        </div>

        <div className="p-3.5 bg-surface-subtle rounded-xl border border-border space-y-1.5 text-xs">
          <div className="flex justify-between">
            <span className="text-muted">
              {isAr ? "سعر الدورة:" : "Prix de l'atelier :"}
            </span>
            <span className="font-bold font-mono text-gray-900">
              {formatDZD(workshopPrice, locale)}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">
              {isAr ? "المدفوع عبر CCP:" : "Montant payé via CCP :"}
            </span>
            <span className="font-bold font-mono text-indigo-700">
              {formatDZD(ccpAmount, locale)}
            </span>
          </div>
          <div className="flex justify-between pt-1 border-t border-border/70">
            <span className="text-muted">
              {isAr ? "المتبقي:" : "Reste à payer :"}
            </span>
            <span
              className={`font-bold font-mono ${
                remainingAfterCcp > 0 ? "text-amber-700" : "text-emerald-700"
              }`}
            >
              {remainingAfterCcp > 0
                ? formatDZD(remainingAfterCcp, locale)
                : isAr
                ? "0 دج (خالص بالكامل)"
                : "0 DZD (Soldé)"}
            </span>
          </div>
          <p className="text-[11px] text-indigo-700 pt-1">
            {isAr
              ? "ملاحظة: مبلغ CCP غير مضاف إلى الصندوق اليومي."
              : "Note : le paiement CCP n'est pas ajouté au journal de caisse."}
          </p>
        </div>

        <div className="flex flex-col gap-2.5 pt-1">
          <div className="flex items-center gap-3">
            <Button
              type="button"
              variant="outline"
              size="md"
              onClick={() => setOpen(false)}
              className="flex-1"
            >
              {isAr ? "إغلاق" : "Fermer"}
            </Button>
            <PrintWorkshopTicketButton
              variant="button"
              className="flex-1 h-10"
              payment={{
                id: `ccp-${ccpSuccessParticipant.id}`,
                voucherDisplay: "CCP",
                isCcp: true,
                amount: ccpAmount,
                date: ccpSuccessParticipant.ccpPaidAt || new Date(),
                isVoided: false,
                isPartial: remainingAfterCcp > 0,
                isRefund: false,
                status: "ACTIVE",
                remainingBalance: remainingAfterCcp,
                paymentType: "WORKSHOP",
                participant: {
                  name: pName,
                  phone: pPhone,
                  chairNumber: ccpSuccessParticipant.chairNumber,
                  gender: ccpSuccessParticipant.gender,
                },
                workshop: {
                  title: workshopTitle,
                  totalPrice: workshopPrice,
                  branchName: workshopBranchName,
                },
              }}
              amountOwedByParticipant={remainingAfterCcp}
            />
          </div>

          {remainingAfterCcp > 0 && onRegisterAndPay && (
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={() => onRegisterAndPay(ccpSuccessParticipant)}
              className="w-full bg-emerald-600 hover:bg-emerald-700 border-emerald-600"
              leftIcon={<CreditCard className="w-4 h-4" />}
            >
              {isAr
                ? `تسديد المتبقي نقداً (${formatDZD(remainingAfterCcp, "ar")})`
                : `Régler le reste en espèces (${formatDZD(remainingAfterCcp, "fr")})`}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <form className="flex flex-col gap-5 p-5 font-sans" onSubmit={handleSubmit(onSubmit)}>
      <div className="flex items-center justify-between gap-2 pe-7 border-b border-border pb-3">
        <div>
          <h1 className="text-section-title font-bold text-gray-900">
            {type === "create" ? t("participantFormCreate") : t("participantFormUpdate")}
          </h1>
          {workshopTitle && (
            <p className="text-xs text-muted mt-0.5">
              {workshopTitle} •{" "}
              <span className="font-mono font-semibold text-primary">
                {formatDZD(workshopPrice, locale)}
              </span>
            </p>
          )}
        </div>
        {type === "update" && Boolean(data?.isCcpPaid) && Number(data?.ccpPaidAmount || 0) > 0 && (
          <PrintWorkshopTicketButton
            payment={{
              id: `ccp-${data.id}`,
              voucherDisplay: "CCP",
              isCcp: true,
              amount: Number(data.ccpPaidAmount),
              date: data.ccpPaidAt || new Date(),
              isVoided: false,
              isPartial: remainingPreview > 0,
              isRefund: false,
              status: "ACTIVE",
              remainingBalance: remainingPreview,
              paymentType: "WORKSHOP",
              participant: {
                name: data?.Student?.name || data?.name || "",
                phone: data?.Student?.phone || data?.phone || null,
                chairNumber: data?.chairNumber,
                gender: data?.gender,
              },
              workshop: {
                title: workshopTitle,
                totalPrice: workshopPrice,
                branchName: workshopBranchName,
              },
            }}
            amountOwedByParticipant={remainingPreview}
          />
        )}
      </div>

      <div className="flex flex-col gap-4">
        {type === "update" && <input type="hidden" {...register("id")} />}
        <input type="hidden" {...register("workshopId")} />
        <input type="hidden" {...register("studentId")} />

        {/* Existing Student Searchbar (all branches, #ID, Arabic/Latin normalized, reversed names, parent phones) */}
        {type === "create" && !hideExistingSearch && (
          <div className="flex flex-col gap-2 bg-blue-50/70 p-3.5 rounded-xl border border-blue-200">
            <label className="text-xs font-bold text-blue-950">
              {isAr ? "ربط بتلميذ مسجل مسبقاً (اختياري)" : "Lier à un élève existant (optionnel)"}
            </label>
            {selectedStudent ? (
              <div className="flex items-center justify-between gap-2 bg-white px-3 py-2 rounded-lg border border-blue-300 text-xs">
                <div className="flex items-center gap-2 flex-wrap min-w-0">
                  {selectedStudent.globalNumber != null && (
                    <span className="font-mono font-bold text-primary bg-primary/10 px-1.5 py-0.5 rounded">
                      #{selectedStudent.globalNumber}
                    </span>
                  )}
                  <span className="font-bold text-gray-900 truncate">{selectedStudent.name}</span>
                  {selectedStudent.registeredBranch?.name && (
                    <Badge variant="neutral" size="sm">
                      {selectedStudent.registeredBranch.name}
                    </Badge>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleClearExistingStudent}
                  className="text-red-600 font-bold hover:underline shrink-0 cursor-pointer"
                >
                  {isAr ? "إلغاء الربط" : "Détacher"}
                </button>
              </div>
            ) : (
              <div className="relative">
                <div className="relative flex items-center">
                  <Search className="w-3.5 h-3.5 text-gray-400 absolute start-2.5 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={
                      isAr
                        ? "ابحث بالاسم، اللقب، رقم المعرف (#123) أو الهاتف..."
                        : "Rechercher par nom, prénom, N° ID (#123) ou téléphone..."
                    }
                    className="ring-[1.5px] ring-gray-300 focus:ring-primary ps-8 pe-8 py-2 rounded-lg text-xs w-full bg-white outline-none"
                  />
                  {isSearching ? (
                    <Loader2 className="w-3.5 h-3.5 text-primary animate-spin absolute end-2.5" />
                  ) : (
                    searchQuery && (
                      <button
                        type="button"
                        onClick={() => {
                          setSearchQuery("");
                          setSuggestions([]);
                          setHasSearched(false);
                        }}
                        className="absolute end-2 p-0.5 text-gray-400 hover:text-gray-700 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )
                  )}
                </div>

                {suggestions.length > 0 && (
                  <ul className="mt-1.5 max-h-48 overflow-y-auto bg-white border border-gray-200 rounded-lg divide-y shadow-sm">
                    {suggestions.map((stu) => (
                      <li key={stu.id}>
                        <button
                          type="button"
                          disabled={Boolean(stu.isAlreadyInWorkshop)}
                          onClick={() => handleSelectExistingStudent(stu)}
                          className={`w-full text-start px-3 py-2 text-xs flex items-center justify-between gap-2 transition-colors ${
                            stu.isAlreadyInWorkshop
                              ? "opacity-60 bg-gray-50 cursor-not-allowed"
                              : "hover:bg-blue-50 cursor-pointer"
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {stu.globalNumber != null && (
                              <span className="font-mono text-[11px] font-bold text-primary shrink-0">
                                #{stu.globalNumber}
                              </span>
                            )}
                            <div className="min-w-0">
                              <p className="font-semibold text-gray-900 truncate">{stu.name}</p>
                              {(stu.phone || stu.parentPhone) && (
                                <p className="text-[11px] font-mono text-gray-500" dir="ltr">
                                  {stu.phone || stu.parentPhone}
                                </p>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {stu.registeredBranch?.name && (
                              <Badge variant="neutral" size="sm">
                                {stu.registeredBranch.name}
                              </Badge>
                            )}
                            {stu.isAlreadyInWorkshop && (
                              <Badge variant="warning" size="sm">
                                {isAr ? "مسجل" : "Inscrit"}
                              </Badge>
                            )}
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                {hasSearched && !isSearching && searchQuery.trim().length > 0 && suggestions.length === 0 && (
                  <p className="mt-1.5 text-[11px] text-blue-900/80 bg-white/80 px-2.5 py-1.5 rounded-md border border-dashed border-blue-200">
                    {isAr
                      ? `لم يتم العثور على تلميذ مطابق لـ "${searchQuery.trim()}" — يمكنك إكمال التسجيل كتلميذ جديد أدناه.`
                      : `Aucun élève trouvé pour "${searchQuery.trim()}" — vous pouvez l'inscrire ci-dessous.`}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* Participant Details */}
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-medium text-gray-600">{t("fullNameLabel")}</label>
          <input
            {...register("name")}
            className="ring-[1.5px] ring-gray-300 p-2 rounded-lg text-sm w-full h-[42px]"
          />
          {errors.name && <p className="text-xs text-red-500">{errors.name.message}</p>}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-gray-600">{t("genderLabel")}</label>
            <select
              {...register("gender")}
              className="ring-[1.5px] ring-gray-300 p-2 rounded-lg text-sm w-full h-[42px] bg-white text-gray-800"
              defaultValue={data?.gender || "MALE"}
            >
              <option value="MALE">{t("male")}</option>
              <option value="FEMALE">{t("female")}</option>
            </select>
            {errors.gender && <p className="text-xs text-red-500">{errors.gender.message}</p>}
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-gray-600">{t("phoneLabel")}</label>
            <input
              {...register("phone")}
              className="ring-[1.5px] ring-gray-300 p-2 rounded-lg text-sm w-full h-[42px]"
            />
            {errors.phone && <p className="text-xs text-red-500">{errors.phone.message}</p>}
          </div>
        </div>

        {/* CCP Payment Option (Checkbox + Amount field, excluded from DailyLedger) */}
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3.5 space-y-3">
          <label className="flex items-start gap-2.5 cursor-pointer select-none">
            {(() => {
              const isCcpField = register("isCcpPaid");
              return (
                <input
                  type="checkbox"
                  {...isCcpField}
                  onChange={(e) => {
                    isCcpField.onChange(e);
                    const checked = e.target.checked;
                    if (!checked) {
                      setValue("ccpPaidAmount", 0, { shouldValidate: true });
                    } else if (!Number(watch("ccpPaidAmount")) && maxAllowedCcp > 0) {
                      setValue("ccpPaidAmount", maxAllowedCcp, { shouldValidate: true });
                    }
                  }}
                  className="mt-0.5 h-4 w-4 rounded border-indigo-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                />
              );
            })()}
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5">
                <Landmark className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                <span className="text-xs font-bold text-indigo-950">
                  {isAr ? "دفع عبر CCP (بريد الجزائر)" : "Payé par CCP"}
                </span>
              </div>
              <p className="text-[11px] text-indigo-800/80 mt-0.5">
                {isAr
                  ? "لا يُضاف هذا المبلغ إلى الصندوق اليومي (Ledger)، وتعتمد حالة دفع التلميذ على قيمته."
                  : "Non ajouté au journal de caisse (Ledger) ; le statut de paiement dépend de ce montant."}
              </p>
            </div>
          </label>

          {watchedIsCcpPaid && (
            <div className="space-y-2 pt-2 border-t border-indigo-200/70">
              {type === "update" && existingCashNetPaid > 0 && (
                <div className="flex items-center justify-between text-[11px] text-indigo-900 bg-white/80 px-2.5 py-1.5 rounded-lg border border-indigo-100">
                  <span>
                    {isAr ? "مدفوع نقداً (وصولات):" : "Déjà payé en espèces :"}
                  </span>
                  <span className="font-mono font-bold text-emerald-700">
                    {formatDZD(existingCashNetPaid, locale)}
                  </span>
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-semibold text-indigo-950">
                  {isAr ? "المبلغ المدفوع عبر CCP (دج)" : "Montant payé via CCP (DZD)"}
                </label>
                {maxAllowedCcp > 0 && watchedCcpAmount !== maxAllowedCcp && (
                  <button
                    type="button"
                    onClick={() =>
                      setValue("ccpPaidAmount", maxAllowedCcp, { shouldValidate: true })
                    }
                    className="text-[11px] font-bold text-indigo-700 hover:underline cursor-pointer"
                  >
                    {isAr
                      ? `المبلغ الكامل (${formatDZD(maxAllowedCcp, "ar")})`
                      : `Montant complet (${formatDZD(maxAllowedCcp, "fr")})`}
                  </button>
                )}
              </div>

              <input
                type="number"
                min="0"
                max={maxAllowedCcp > 0 ? maxAllowedCcp : undefined}
                step="any"
                {...register("ccpPaidAmount")}
                className="ring-[1.5px] ring-indigo-300 focus:ring-indigo-500 p-2 rounded-lg text-sm font-mono font-bold w-full h-[42px] bg-white outline-none"
                placeholder="0"
              />
              {errors.ccpPaidAmount && (
                <p className="text-xs text-red-500">{errors.ccpPaidAmount.message}</p>
              )}

              {/* Live status preview based on CCP field value */}
              <div className="flex items-center justify-between text-[11px] pt-0.5">
                <span className="text-gray-600">
                  {isAr ? "حالة الدفع المتوقعة:" : "Statut résultant :"}
                </span>
                {workshopPrice <= 0 || effectiveTotalPreview >= workshopPrice - 0.01 ? (
                  <Badge variant="success" size="sm">
                    {isAr ? "تم الدفع بالكامل (CCP)" : "Payé en totalité (CCP)"}
                  </Badge>
                ) : effectiveTotalPreview > 0 ? (
                  <Badge variant="warning" size="sm">
                    {isAr
                      ? `دفع جزئي — المتبقي: ${formatDZD(remainingPreview, "ar")}`
                      : `Partiel — Reste : ${formatDZD(remainingPreview, "fr")}`}
                  </Badge>
                ) : (
                  <Badge variant="danger" size="sm">
                    {isAr
                      ? `غير مدفوع — المتبقي: ${formatDZD(remainingPreview, "ar")}`
                      : `Non payé — Reste : ${formatDZD(remainingPreview, "fr")}`}
                  </Badge>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Action Buttons: 2-button flow in Create mode matching other pages */}
      {type === "create" ? (
        <div className="flex flex-col sm:flex-row items-center gap-2.5 pt-1">
          <Button
            type="submit"
            variant={canOpenCashPaymentAfterCreate ? "outline" : "primary"}
            size="lg"
            disabled={isSubmitting}
            isLoading={isSubmitting && activeSubmittingMode === "create"}
            className="w-full sm:flex-1"
            onClick={() => {
              submitModeRef.current = "create";
            }}
            leftIcon={<UserCheck className="w-4 h-4" />}
          >
            {isSubmitting && activeSubmittingMode === "create"
              ? t("submittingCreate")
              : isAr
              ? "تسجيل فقط"
              : "Inscrire"}
          </Button>

          {canOpenCashPaymentAfterCreate && (
            <Button
              type="submit"
              variant="primary"
              size="lg"
              disabled={isSubmitting}
              isLoading={isSubmitting && activeSubmittingMode === "create_and_pay"}
              className="w-full sm:flex-1 bg-emerald-600 hover:bg-emerald-700 border-emerald-600 text-white"
              onClick={() => {
                submitModeRef.current = "create_and_pay";
              }}
              leftIcon={<CreditCard className="w-4 h-4" />}
            >
              {isSubmitting && activeSubmittingMode === "create_and_pay"
                ? t("submittingCreate")
                : isAr
                ? "تسجيل ودفع وصل"
                : "Inscrire et Payer"}
            </Button>
          )}
        </div>
      ) : (
        <Button
          type="submit"
          variant="primary"
          size="lg"
          disabled={isSubmitting}
          isLoading={isSubmitting}
          className="w-full"
          onClick={() => {
            submitModeRef.current = "create";
          }}
        >
          {isSubmitting ? t("submittingUpdate") : tCommon("update")}
        </Button>
      )}
    </form>
  );
};

export default WorkshopParticipantForm;
