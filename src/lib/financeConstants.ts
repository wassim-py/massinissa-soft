export const FINANCE_SECTIONS = [
  { id: "PHOTOCOPY_DEDUCTIONS", labelFr: "Déductions Photocopies Enseignants", labelAr: "اقتطاعات تصوير الأساتذة" },
  { id: "FORMATION_INCOMES", labelFr: "Revenus Formations & Dawarat", labelAr: "مداخيل الدورات والتكوينات" },
  { id: "INSCRIPTION_FEES", labelFr: "Frais d'Inscription", labelAr: "حقوق التسجيل" },
  { id: "FORMATION_BOOKS", labelFr: "Livres & Manuels Scolaires", labelAr: "الكتب والكتيبات المدرسية" },
  { id: "CAISSE_NOIRE", labelFr: "Caisse Noire", labelAr: "الصندوق الأسود / صندوق الطوارئ" },
  { id: "GENERAL_TREASURY", labelFr: "Trésorerie Générale / Caisse Principale", labelAr: "الخزينة العامة / الصندوق الرئيسي" },
] as const;

export type FinanceSectionId = (typeof FINANCE_SECTIONS)[number]["id"];

export function getFinanceSectionMeta(sectionId: string, locale: string = "fr") {
  const isAr = locale === "ar";
  const found = FINANCE_SECTIONS.find((s) => s.id === sectionId);
  const label = found ? (isAr ? found.labelAr : found.labelFr) : sectionId;
  switch (sectionId) {
    case "PHOTOCOPY_DEDUCTIONS":
      return {
        id: sectionId,
        label,
        shortLabel: isAr ? "اقتطاعات التصوير" : "Déductions Photocopies",
        badgeVariant: "warning" as const,
        accentClass: "border-amber-200 bg-amber-50/50 text-amber-900",
      };
    case "FORMATION_INCOMES":
      return {
        id: sectionId,
        label,
        shortLabel: isAr ? "مداخيل الدورات" : "Formations & Dawarat",
        badgeVariant: "danger" as const,
        accentClass: "border-rose-200 bg-rose-50/50 text-rose-900",
      };
    case "INSCRIPTION_FEES":
      return {
        id: sectionId,
        label,
        shortLabel: isAr ? "حقوق التسجيل" : "Frais d'Inscription",
        badgeVariant: "success" as const,
        accentClass: "border-emerald-200 bg-emerald-50/50 text-emerald-900",
      };
    case "FORMATION_BOOKS":
      return {
        id: sectionId,
        label,
        shortLabel: isAr ? "الكتب والكتيبات" : "Livres & Manuels",
        badgeVariant: "primary" as const,
        accentClass: "border-indigo-200 bg-indigo-50/50 text-indigo-900",
      };
    case "CAISSE_NOIRE":
      return {
        id: sectionId,
        label,
        shortLabel: isAr ? "الصندوق الأسود" : "Caisse Noire",
        badgeVariant: "secondary" as const,
        accentClass: "border-slate-300 bg-slate-100/70 text-slate-900",
      };
    case "GENERAL_TREASURY":
      return {
        id: sectionId,
        label,
        shortLabel: isAr ? "الخزينة العامة" : "Trésorerie Générale",
        badgeVariant: "primary" as const,
        accentClass: "border-sky-200 bg-sky-50/50 text-sky-900",
      };
    default:
      return {
        id: sectionId,
        label,
        shortLabel: label,
        badgeVariant: "neutral" as const,
        accentClass: "border-border bg-surface-subtle text-gray-800",
      };
  }
}

export const OUTCOME_FUNDING_SOURCES = [
  "SCHOOL_MONTH_BENEFICE",
  "INSCRIPTION_FEES",
  "CAISSE_NOIRE",
] as const;

export type OutcomeFundingSource = (typeof OUTCOME_FUNDING_SOURCES)[number];

export function normalizeOutcomeFundingSource(value?: string | null): OutcomeFundingSource {
  if (
    value === "INSCRIPTION_FEES" ||
    value === "CAISSE_NOIRE" ||
    value === "SCHOOL_MONTH_BENEFICE"
  ) {
    return value;
  }
  return "SCHOOL_MONTH_BENEFICE";
}

export function getOutcomeFundingSourceMeta(source?: string | null, locale: string = "fr") {
  const normalized = normalizeOutcomeFundingSource(source);
  const isAr = locale === "ar";
  switch (normalized) {
    case "INSCRIPTION_FEES":
      return {
        value: normalized,
        label: isAr ? "رسوم التسجيل" : "Frais d'inscription",
        shortLabel: isAr ? "التسجيل" : "Inscription",
        badgeVariant: "success" as const,
        pillClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
      };
    case "CAISSE_NOIRE":
      return {
        value: normalized,
        label: isAr ? "الصندوق الأسود (Caisse Noire)" : "Caisse Noire",
        shortLabel: isAr ? "الصندوق الأسود" : "Caisse Noire",
        badgeVariant: "secondary" as const,
        pillClass: "bg-amber-50 text-amber-800 border-amber-200",
      };
    case "SCHOOL_MONTH_BENEFICE":
    default:
      return {
        value: "SCHOOL_MONTH_BENEFICE" as const,
        label: isAr ? "أرباح الشهر للمدرسة" : "Bénéfice mensuel de l'école",
        shortLabel: isAr ? "أرباح الشهر" : "Bénéfice du mois",
        badgeVariant: "primary" as const,
        pillClass: "bg-blue-50 text-blue-700 border-blue-200",
      };
  }
}
