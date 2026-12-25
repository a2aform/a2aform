import type { LocalizedText } from "@a2aform/contracts";
import { LOCALE_DICTIONARIES } from "./dictionaries";
import {
  DEFAULT_LOCALE,
  LOCALE_NATIVE_NAMES,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "./types";

export interface ResolvedLocalizedText {
  text: string;
  resolvedLocale: SupportedLocale;
  isFallback: boolean;
}

/**
 * Resolves a LocalizedText map or plain string against the active UI locale.
 * Distinguishes between an exact localized value and a fallback value so UI
 * components can explicitly surface fallback/missing-translation notices (TH-012).
 */
export function resolveLocalizedText(
  value: string | LocalizedText | undefined | null,
  locale: SupportedLocale,
  fallbackLocale: SupportedLocale = DEFAULT_LOCALE,
): ResolvedLocalizedText {
  if (typeof value === "string") {
    return { text: value, resolvedLocale: locale, isFallback: false };
  }
  if (!value || typeof value !== "object") {
    return { text: "", resolvedLocale: fallbackLocale, isFallback: true };
  }

  const exact = value[locale];
  if (typeof exact === "string" && exact.trim().length > 0) {
    return { text: exact, resolvedLocale: locale, isFallback: false };
  }

  const fallbackOrder: SupportedLocale[] = [
    fallbackLocale,
    DEFAULT_LOCALE,
    "en",
    "ja",
    "es",
    "zh-CN",
  ];
  for (const candidate of fallbackOrder) {
    const text = value[candidate];
    if (typeof text === "string" && text.trim().length > 0) {
      return {
        text,
        resolvedLocale: candidate,
        isFallback: candidate !== locale,
      };
    }
  }

  const anyEntry = Object.entries(value).find(
    ([, v]) => typeof v === "string" && v.trim().length > 0,
  );
  if (anyEntry && typeof anyEntry[1] === "string") {
    return {
      text: anyEntry[1],
      resolvedLocale: fallbackLocale,
      isFallback: true,
    };
  }

  return { text: "", resolvedLocale: fallbackLocale, isFallback: true };
}

export interface TranslationCompletenessReport {
  complete: boolean;
  presentLocales: SupportedLocale[];
  missingLocales: SupportedLocale[];
  /** Blocks formal release for any enabled locale missing critical strings (TH-012). */
  publishBlockedLocales: SupportedLocale[];
}

/**
 * Checks whether all required locales have non-empty translations for critical fields.
 * Used by both G04 preview/renderer badges and G05 publish validation gates (TH-012).
 */
export function checkTranslationCompleteness(
  items: Array<{
    key: string;
    critical?: boolean;
    value: string | LocalizedText | undefined;
  }>,
  enabledLocales: readonly SupportedLocale[] = SUPPORTED_LOCALES,
): TranslationCompletenessReport {
  const missingSet = new Set<SupportedLocale>();
  const blockedSet = new Set<SupportedLocale>();

  for (const item of items) {
    if (typeof item.value === "string") {
      if (item.value.trim().length === 0) {
        for (const loc of enabledLocales) {
          missingSet.add(loc);
          if (item.critical !== false) blockedSet.add(loc);
        }
      }
      continue;
    }
    for (const loc of enabledLocales) {
      const text = item.value?.[loc];
      if (typeof text !== "string" || text.trim().length === 0) {
        missingSet.add(loc);
        if (item.critical !== false) {
          blockedSet.add(loc);
        }
      }
    }
  }

  const missingLocales = enabledLocales.filter((l) => missingSet.has(l));
  const presentLocales = enabledLocales.filter((l) => !missingSet.has(l));
  const publishBlockedLocales = enabledLocales.filter((l) => blockedSet.has(l));

  return {
    complete: missingLocales.length === 0,
    presentLocales,
    missingLocales,
    publishBlockedLocales,
  };
}

const LANGUAGE_LABELS: Record<SupportedLocale, Record<string, string>> = {
  "zh-CN": {
    "zh-CN": "简体中文",
    zh: "中文",
    en: "英语 (English)",
    ja: "日语 (日本語)",
    es: "西班牙语 (Español)",
    fr: "法语 (Français)",
    de: "德语 (Deutsch)",
  },
  en: {
    "zh-CN": "Simplified Chinese (简体中文)",
    zh: "Chinese",
    en: "English",
    ja: "Japanese (日本語)",
    es: "Spanish (Español)",
    fr: "French",
    de: "German",
  },
  ja: {
    "zh-CN": "簡体字中国語 (简体中文)",
    zh: "中国語",
    en: "英語 (English)",
    ja: "日本語",
    es: "スペイン語 (Español)",
    fr: "フランス語",
    de: "ドイツ語",
  },
  es: {
    "zh-CN": "Chino simplificado (简体中文)",
    zh: "Chino",
    en: "Inglés (English)",
    ja: "Japonés (日本語)",
    es: "Español",
    fr: "Francés",
    de: "Alemán",
  },
};

/**
 * Displays a form's original content language separately from the active UI language.
 */
export function getLanguageDisplayName(
  langCode: string,
  uiLocale: SupportedLocale,
): string {
  const cleaned = langCode.trim();
  const table = LANGUAGE_LABELS[uiLocale] ?? LANGUAGE_LABELS[DEFAULT_LOCALE];
  const exact = table[cleaned] ?? table[cleaned.toLowerCase()];
  if (exact) return exact;
  if (cleaned in LOCALE_NATIVE_NAMES) {
    return LOCALE_NATIVE_NAMES[cleaned as SupportedLocale];
  }
  return cleaned;
}

const PLACEHOLDER_TOKEN_RE = /\{([A-Za-z][A-Za-z0-9]*)\}/g;

function extractPlaceholderSignature(text: string): string {
  const counts = new Map<string, number>();
  for (const match of text.matchAll(PLACEHOLDER_TOKEN_RE)) {
    const name = match[1]!;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}:${v}`)
    .join(",");
}

export interface DictionaryParityResult {
  valid: boolean;
  keyCount: number;
  errors: string[];
}

/**
 * Shared validator for G04 & G05 to verify 100% key and {placeholder} parity
 * across fixtures/locales/{zh-CN,en,ja,es}.json.
 */
export function validateLocaleDictionaries(): DictionaryParityResult {
  const errors: string[] = [];
  const baseDict = LOCALE_DICTIONARIES[DEFAULT_LOCALE];
  const baseKeys = Object.keys(baseDict).sort();

  for (const loc of SUPPORTED_LOCALES) {
    const dict = LOCALE_DICTIONARIES[loc];
    const keys = Object.keys(dict).sort();
    for (const k of baseKeys) {
      if (!(k in dict)) {
        errors.push(`Missing key in ${loc}: ${k}`);
      }
    }
    for (const k of keys) {
      if (!(k in baseDict)) {
        errors.push(`Extra key in ${loc}: ${k}`);
      }
      const val = dict[k];
      if (typeof val !== "string" || val.trim().length === 0) {
        errors.push(`Empty translation in ${loc}: ${k}`);
        continue;
      }
      const stripped = val.replace(PLACEHOLDER_TOKEN_RE, "");
      if (stripped.includes("{") || stripped.includes("}")) {
        errors.push(`Malformed placeholder brace in ${loc}: ${k}`);
      }
      const baseVal = baseDict[k];
      if (baseVal && extractPlaceholderSignature(val) !== extractPlaceholderSignature(baseVal)) {
        errors.push(`Placeholder mismatch in ${loc}: ${k}`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    keyCount: baseKeys.length,
    errors,
  };
}
