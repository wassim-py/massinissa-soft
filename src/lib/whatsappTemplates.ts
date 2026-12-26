/**
 * WhatsApp Template Registry, Metadata & Dynamic Variable Formatter
 *
 * Message template bodies are stored and managed dynamically in PostgreSQL
 * (`WhatsAppMessageTemplate`) via Configuration -> WhatsApp. No message
 * template bodies are hardcoded in source code.
 */

export type WhatsAppTriggerKey =
  | "ABSENCE"
  | "ABSENCE_CORRECTION"
  | "CREDIT_ZERO_PRE_LESSON_24H"
  | "CREDIT_ZERO_INSTANT"
  | "SPECIAL_LESSON_NEW"
  | "SPECIAL_LESSON_UPDATE"
  | "SPECIAL_LESSON_CANCELLED"
  | "TEACHER_ABSENT"
  | "TEACHER_ABSENT_RESTORED";

export interface WhatsAppTemplateRecord {
  id: string;
  triggerType: WhatsAppTriggerKey;
  locale: string;
  name: string;
  body: string;
  isActive: boolean;
  createdAt?: string | Date;
  updatedAt?: string | Date;
}

export interface WhatsAppTriggerMeta {
  triggerType: WhatsAppTriggerKey;
  labelAr: string;
  labelFr: string;
  descriptionAr: string;
  descriptionFr: string;
  variables: Array<keyof TemplateVariables>;
}

export const WHATSAPP_TRIGGER_CATALOG: WhatsAppTriggerMeta[] = [
  {
    triggerType: "ABSENCE",
    labelAr: "تسجيل غياب التلميذ",
    labelFr: "Absence élève",
    descriptionAr: "يُرسل عند تسجيل غياب التلميذ عن الحصة",
    descriptionFr: "Envoyé lorsqu'un élève est marqué absent à une séance",
    variables: [
      "student_name",
      "class_name",
      "teacher_name",
      "date",
      "start_time",
      "end_time",
      "branch_name",
      "global_number",
    ],
  },
  {
    triggerType: "CREDIT_ZERO_PRE_LESSON_24H",
    labelAr: "تذكير قبل الحصة بـ 24 ساعة",
    labelFr: "Rappel 24h avant la séance",
    descriptionAr: "تذكير قبل 24 ساعة من الحصة القادمة للتلاميذ ذوي الرصيد 0",
    descriptionFr: "Rappel 24h avant le cours pour les élèves à solde 0",
    variables: [
      "student_name",
      "class_name",
      "teacher_name",
      "date",
      "start_time",
      "end_time",
      "branch_name",
      "global_number",
      "remaining_credits",
    ],
  },
  {
    triggerType: "CREDIT_ZERO_INSTANT",
    labelAr: "نفاد رصيد الحصص",
    labelFr: "Épuisement du solde de séances",
    descriptionAr: "يُرسل عند وصول رصيد التلميذ إلى 0 حصة",
    descriptionFr: "Envoyé lorsque le solde de séances atteint 0",
    variables: [
      "student_name",
      "class_name",
      "remaining_credits",
      "branch_name",
      "global_number",
    ],
  },
  {
    triggerType: "SPECIAL_LESSON_NEW",
    labelAr: "إضافة حصص خاصة جديدة",
    labelFr: "Nouvelle séance spéciale",
    descriptionAr: "يُرسل عند برمجة حصة إضافية أو استدراكية جديدة",
    descriptionFr: "Envoyé lors de la programmation d'une séance supplémentaire ou de rattrapage",
    variables: [
      "student_name",
      "class_name",
      "teacher_name",
      "date",
      "start_time",
      "end_time",
      "classroom_name",
      "branch_name",
      "lesson_type",
      "global_number",
    ],
  },
  {
    triggerType: "SPECIAL_LESSON_UPDATE",
    labelAr: "تعديل مواعيد الحصص",
    labelFr: "Modification d'horaire de séance",
    descriptionAr: "يُرسل عند تعديل تاريخ أو توقيت حصة خاصة مبرمجة",
    descriptionFr: "Envoyé lors du report ou changement d'horaire d'une séance spéciale",
    variables: [
      "student_name",
      "class_name",
      "teacher_name",
      "old_date",
      "old_start_time",
      "old_end_time",
      "new_date",
      "new_start_time",
      "new_end_time",
      "classroom_name",
      "branch_name",
    ],
  },
  {
    triggerType: "SPECIAL_LESSON_CANCELLED",
    labelAr: "إلغاء الحصص",
    labelFr: "Annulation de séance",
    descriptionAr: "يُرسل عند إلغاء حصة خاصة بعد إعلام الأولياء بها",
    descriptionFr: "Envoyé lorsqu'une séance spéciale déjà annoncée est annulée",
    variables: [
      "student_name",
      "class_name",
      "teacher_name",
      "date",
      "start_time",
      "end_time",
      "lesson_type",
    ],
  },
  {
    triggerType: "TEACHER_ABSENT",
    labelAr: "غياب الأستاذ عن الحصة",
    labelFr: "Absence de l'enseignant",
    descriptionAr: "يُرسل عند تسجيل غياب الأستاذ عن الحصة المبرمجة",
    descriptionFr: "Envoyé lorsqu'une séance est annulée pour absence de l'enseignant",
    variables: [
      "student_name",
      "class_name",
      "teacher_name",
      "date",
      "start_time",
      "end_time",
      "classroom_name",
      "branch_name",
      "global_number",
    ],
  },
  {
    triggerType: "ABSENCE_CORRECTION",
    labelAr: "تصحيح تسجيل الحضور",
    labelFr: "Rectification d'absence (présence confirmée)",
    descriptionAr: "يُرسل إذا تم تصحيح غياب التلميذ إلى حاضر بعد إرسال إشعار الغياب",
    descriptionFr: "Envoyé si l'élève est corrigé présent après l'envoi de l'avis d'absence",
    variables: ["student_name", "class_name"],
  },
  {
    triggerType: "TEACHER_ABSENT_RESTORED",
    labelAr: "تأكيد حضور الأستاذ والإبقاء على الحصة",
    labelFr: "Maintien de séance (enseignant présent)",
    descriptionAr: "يُرسل إذا تم التراجع عن غياب الأستاذ بعد إشعار الأولياء",
    descriptionFr: "Envoyé si la présence de l'enseignant est rétablie après l'avis d'annulation",
    variables: [
      "student_name",
      "class_name",
      "teacher_name",
      "date",
      "start_time",
      "end_time",
      "classroom_name",
      "branch_name",
      "global_number",
    ],
  },
];

export const WHATSAPP_TRIGGER_MAP: Record<WhatsAppTriggerKey, WhatsAppTriggerMeta> =
  WHATSAPP_TRIGGER_CATALOG.reduce(
    (acc, meta) => {
      acc[meta.triggerType] = meta;
      return acc;
    },
    {} as Record<WhatsAppTriggerKey, WhatsAppTriggerMeta>
  );

export interface TemplateVariables {
  student_name?: string;
  global_number?: number | string;
  class_name?: string;
  teacher_name?: string;
  date?: string;
  start_time?: string;
  end_time?: string;
  classroom_name?: string;
  branch_name?: string;
  lesson_type?: string;
  old_date?: string;
  old_start_time?: string;
  old_end_time?: string;
  new_date?: string;
  new_start_time?: string;
  new_end_time?: string;
  remaining_credits?: number | string;
}

const ARABIC_PLACEHOLDER_ALIASES: Record<string, keyof TemplateVariables | "time_range" | "old_time_range" | "new_time_range"> = {
  "اسم التلميذ": "student_name",
  "المادة": "class_name",
  "اسم المادة": "class_name",
  "اسم الأستاذ": "teacher_name",
  "تاريخ الحصة": "date",
  "توقيت الحصة": "time_range",
  "التاريخ القديم": "old_date",
  "التوقيت القديم": "old_time_range",
  "التاريخ الجديد": "new_date",
  "التوقيت الجديد": "new_time_range",
  "الرصيد المتبقي": "remaining_credits",
};

function formatTimeRange(start?: string, end?: string, locale: string = "ar"): string {
  const s = (start ?? "").trim();
  const e = (end ?? "").trim();
  if (s && e) {
    return locale === "fr" ? `de ${s} à ${e}` : `من ${s} إلى ${e}`;
  }
  return s || e;
}

/**
 * Replaces placeholders in the format {variable_name} (and Arabic aliases) with actual context values.
 */
export function formatWhatsAppMessage(
  template: string,
  variables: TemplateVariables,
  locale: string = "ar"
): string {
  let result = template;

  // Gracefully collapse start/end time range patterns when an end time is not provided
  if (!variables.end_time) {
    result = result.replace(/من\s*\{start_time\}\s*إلى\s*\{end_time\}/g, "{start_time}");
    result = result.replace(/de\s*\{start_time\}\s*à\s*\{end_time\}/g, "{start_time}");
  }
  if (!variables.old_end_time) {
    result = result.replace(/من\s*\{old_start_time\}\s*إلى\s*\{old_end_time\}/g, "{old_start_time}");
    result = result.replace(/de\s*\{old_start_time\}\s*à\s*\{old_end_time\}/g, "{old_start_time}");
  }
  if (!variables.new_end_time) {
    result = result.replace(/من\s*\{new_start_time\}\s*إلى\s*\{new_end_time\}/g, "{new_start_time}");
    result = result.replace(/de\s*\{new_start_time\}\s*à\s*\{new_end_time\}/g, "{new_start_time}");
  }

  for (const [key, val] of Object.entries(variables)) {
    const regex = new RegExp(`\\{${key}\\}`, "g");
    result = result.replace(regex, String(val ?? ""));
  }

  // Also resolve Arabic placeholder aliases if entered directly in the Configuration UI
  const aliasValues: Record<string, string> = {
    "اسم التلميذ": String(variables.student_name ?? ""),
    "المادة": String(variables.class_name ?? ""),
    "اسم المادة": String(variables.class_name ?? ""),
    "اسم الأستاذ": String(variables.teacher_name ?? ""),
    "تاريخ الحصة": String(variables.date ?? ""),
    "توقيت الحصة": formatTimeRange(variables.start_time, variables.end_time, locale),
    "التاريخ القديم": String(variables.old_date ?? ""),
    "التوقيت القديم": formatTimeRange(variables.old_start_time, variables.old_end_time, locale),
    "التاريخ الجديد": String(variables.new_date ?? ""),
    "التوقيت الجديد": formatTimeRange(variables.new_start_time, variables.new_end_time, locale),
    "الرصيد المتبقي": String(variables.remaining_credits ?? ""),
  };

  for (const [alias, val] of Object.entries(aliasValues)) {
    if (result.includes(`{${alias}}`)) {
      result = result.split(`{${alias}}`).join(val);
    }
  }

  return result.trim();
}

/**
 * Returns any {placeholder} tokens inside a template body that are not supported for the given trigger.
 */
export function findUnknownVariables(template: string, triggerType: WhatsAppTriggerKey): string[] {
  const allowed = new Set<string>(WHATSAPP_TRIGGER_MAP[triggerType]?.variables || []);
  const unknown = new Set<string>();
  const matches = template.matchAll(/\{([^{}]+)\}/g);

  for (const m of matches) {
    const token = m[1].trim();
    if (!token) continue;
    if (allowed.has(token)) continue;
    const aliasTarget = ARABIC_PLACEHOLDER_ALIASES[token];
    if (aliasTarget) {
      if (
        (aliasTarget === "time_range" && allowed.has("start_time")) ||
        (aliasTarget === "old_time_range" && allowed.has("old_start_time")) ||
        (aliasTarget === "new_time_range" && allowed.has("new_start_time")) ||
        allowed.has(aliasTarget)
      ) {
        continue;
      }
    }
    unknown.add(token);
  }

  return Array.from(unknown);
}
