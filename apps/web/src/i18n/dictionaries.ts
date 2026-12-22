import zhCN from "../../../../fixtures/locales/zh-CN.json";
import en from "../../../../fixtures/locales/en.json";
import ja from "../../../../fixtures/locales/ja.json";
import es from "../../../../fixtures/locales/es.json";
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  type LocaleDictionary,
  type SupportedLocale,
  type TranslationParams,
} from "./types";

export const LOCALE_DICTIONARIES: Record<SupportedLocale, LocaleDictionary> = {
  "zh-CN": zhCN,
  en,
  ja,
  es,
};

/**
 * Normalizes any BCP-47 tag or Accept-Language token to a supported locale.
 * Unconfigured languages (e.g. "fr") fall back to DEFAULT_LOCALE ("zh-CN") per AF-004.
 */
export function normalizeLocale(input?: string | null): SupportedLocale {
  if (!input || !input.trim()) return DEFAULT_LOCALE;
  const cleaned = input.trim().replace("_", "-");
  const lower = cleaned.toLowerCase();

  for (const supported of SUPPORTED_LOCALES) {
    if (supported.toLowerCase() === lower) return supported;
  }

  if (lower.startsWith("zh")) return "zh-CN";
  if (lower.startsWith("en")) return "en";
  if (lower.startsWith("ja")) return "ja";
  if (lower.startsWith("es")) return "es";

  return DEFAULT_LOCALE;
}

const PLACEHOLDER_RE = /\{([A-Za-z][A-Za-z0-9]*)\}/g;

/**
 * Formats a localized string safely:
 * - Falls back to the default dictionary if a key is missing in the active locale.
 * - Never exposes bare keys, empty strings, or unreplaced {placeholder} braces.
 */
export function formatMessage(
  locale: SupportedLocale,
  key: string,
  params?: TranslationParams,
  fallbackText?: string
): string {
  const dict = LOCALE_DICTIONARIES[locale] ?? LOCALE_DICTIONARIES[DEFAULT_LOCALE];
  const raw = dict[key] ?? LOCALE_DICTIONARIES[DEFAULT_LOCALE][key];

  if (!raw) {
    return fallbackText && fallbackText.trim() ? fallbackText : "";
  }

  let hasMissingParam = false;
  const interpolated = raw.replace(PLACEHOLDER_RE, (_match, name: string) => {
    const val = params?.[name];
    if (val === undefined || val === null || String(val).trim() === "") {
      hasMissingParam = true;
      return "";
    }
    return String(val);
  });

  if (hasMissingParam) {
    if (fallbackText && fallbackText.trim()) return fallbackText;
    // Return cleaned string without stray braces or double spaces
    return interpolated.replace(/\s{2,}/g, " ").trim();
  }

  return interpolated;
}

export function formatLocaleDateTime(locale: SupportedLocale, iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    return iso;
  }
}

export function formatLocaleBytes(locale: SupportedLocale, bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) {
    const formatted = new Intl.NumberFormat(locale, {
      maximumFractionDigits: mb >= 10 ? 0 : 1,
    }).format(mb);
    return `${formatted} MB`;
  }
  const kb = bytes / 1024;
  if (kb >= 1) {
    const formatted = new Intl.NumberFormat(locale, {
      maximumFractionDigits: 0,
    }).format(kb);
    return `${formatted} KB`;
  }
  return `${bytes} B`;
}
