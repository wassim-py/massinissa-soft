/**
 * Shared client & server search helper for Dawarat (Workshops) participants.
 * Supports:
 * - Case-insensitive & accent-insensitive Latin text
 * - Arabic diacritic stripping & letter normalization (أ/إ/آ/ٱ -> ا, ة -> ه, ى/ئ -> ي, ؤ -> و)
 * - Multi-word matching in any word order ("benali amine" matches "Amine Benali")
 * - Compact no-space matching for queries >= 3 chars
 * - Chair number (#5 or 5) & student globalNumber (#123 or 123)
 * - Student phone & parent phone numbers (ignoring spaces/dashes, avoiding false matches on single-digit chair searches like "5" against "05...")
 */

export interface SearchableWorkshopParticipant {
  name?: string | null;
  Student?: {
    name?: string | null;
    phone?: string | null;
    globalNumber?: number | null;
    parentPhoneNumbers?: Array<{ phone: string }> | null;
  } | null;
  phone?: string | null;
  parentPhones?: Array<string | null | undefined> | null;
  chairNumber?: number | null;
  globalNumber?: number | null;
}

export function normalizeWorkshopText(str: string): string {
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

export function matchesWorkshopParticipantSearch(
  participant: SearchableWorkshopParticipant,
  rawQuery: string
): boolean {
  const trimmed = rawQuery.trim();
  if (!trimmed) return true;

  const displayName = participant.Student?.name || participant.name || "";
  const normName = normalizeWorkshopText(displayName);
  const compactName = normName.replace(/\s+/g, "");

  const chairStr =
    participant.chairNumber !== null && participant.chairNumber !== undefined
      ? String(participant.chairNumber)
      : "";
  const resolvedGlobalNum = participant.globalNumber ?? participant.Student?.globalNumber;
  const globalNumStr =
    resolvedGlobalNum !== null && resolvedGlobalNum !== undefined
      ? String(resolvedGlobalNum)
      : "";

  const allPhonesRaw: string[] = [];
  if (participant.phone) allPhonesRaw.push(participant.phone);
  if (participant.Student?.phone) allPhonesRaw.push(participant.Student.phone);
  if (participant.parentPhones) {
    for (const p of participant.parentPhones) {
      if (p) allPhonesRaw.push(p);
    }
  }
  if (participant.Student?.parentPhoneNumbers) {
    for (const pp of participant.Student.parentPhoneNumbers) {
      if (pp?.phone) allPhonesRaw.push(pp.phone);
    }
  }
  const normalizedPhones = allPhonesRaw
    .map((p) => p.replace(/[^0-9]/g, ""))
    .filter(Boolean);

  // Explicit "#number" query: exact match for single digit, exact/prefix for 2+ digits
  const hashNumericMatch = /^#\s*([0-9]+)$/.exec(trimmed);
  if (hashNumericMatch) {
    const num = hashNumericMatch[1];
    if (chairStr && (chairStr === num || (num.length >= 2 && chairStr.startsWith(num)))) {
      return true;
    }
    if (globalNumStr && (globalNumStr === num || (num.length >= 2 && globalNumStr.startsWith(num)))) {
      return true;
    }
    return false;
  }

  const cleanNumeric = trimmed.replace(/[^0-9]/g, "");
  const isPurelyNumericLike =
    cleanNumeric.length > 0 && /^[#+\-\s()0-9]+$/.test(trimmed);

  if (isPurelyNumericLike) {
    // Match chair number (exact for single digit, exact or contains for 2+ digits)
    if (chairStr) {
      if (chairStr === cleanNumeric) return true;
      if (cleanNumeric.length >= 2 && chairStr.includes(cleanNumeric)) return true;
    }

    // Match student global number
    if (globalNumStr) {
      if (globalNumStr === cleanNumeric) return true;
      if (cleanNumeric.length >= 2 && globalNumStr.startsWith(cleanNumeric)) return true;
    }

    // Match phone / parent phones:
    // Require 3+ digits OR leading "0" with 2+ digits (e.g. "05", "06", "07")
    // so searching chair "5" does not match every Algerian "05xx..." phone number.
    const shouldMatchPhone =
      cleanNumeric.length >= 3 ||
      (cleanNumeric.startsWith("0") && cleanNumeric.length >= 2);

    if (shouldMatchPhone && normalizedPhones.length > 0) {
      const phoneTail = cleanNumeric.length >= 9 ? cleanNumeric.slice(-8) : "";
      for (const ph of normalizedPhones) {
        if (ph.includes(cleanNumeric)) return true;
        if (phoneTail && ph.includes(phoneTail)) return true;
      }
    }

    // Also allow numeric tokens embedded inside a student's name (if any)
    if (normName && normName.includes(cleanNumeric)) return true;

    return false;
  }

  // Text / mixed search: normalize Arabic & Latin and match all tokens in any order
  const normQuery = normalizeWorkshopText(trimmed);
  const tokens = normQuery.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;

  const allTokensMatch = tokens.every((tok) => {
    if (normName.includes(tok)) return true;

    const tokHashNum = /^#([0-9]+)$/.exec(tok);
    if (tokHashNum) {
      const n = tokHashNum[1];
      return chairStr === n || globalNumStr === n;
    }

    if (/^[0-9]+$/.test(tok)) {
      if (chairStr === tok || globalNumStr === tok) return true;
      if (tok.length >= 3 && normalizedPhones.some((ph) => ph.includes(tok))) {
        return true;
      }
    }

    return false;
  });

  if (allTokensMatch) return true;

  const compactQuery = normQuery.replace(/\s+/g, "");
  if (compactQuery.length >= 3 && compactName.includes(compactQuery)) {
    return true;
  }

  return false;
}
