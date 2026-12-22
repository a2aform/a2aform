import enDict from "../../../fixtures/locales/en.json" with { type: "json" };
import esDict from "../../../fixtures/locales/es.json" with { type: "json" };
import jaDict from "../../../fixtures/locales/ja.json" with { type: "json" };
import zhCnDict from "../../../fixtures/locales/zh-CN.json" with { type: "json" };
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  type Locale,
} from "./types.ts";

export type LocaleDictionary = Record<string, string>;

const DICTIONARIES: Record<Locale, LocaleDictionary> = {
  "zh-CN": zhCnDict,
  en: enDict,
  ja: jaDict,
  es: esDict,
};

export function isSupportedLocale(value: string): value is Locale {
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

export function getDictionary(locale: Locale): LocaleDictionary {
  return DICTIONARIES[locale] ?? DICTIONARIES[DEFAULT_LOCALE];
}

export function getAllDictionaries(): Record<Locale, LocaleDictionary> {
  return DICTIONARIES;
}

interface ParsedLang {
  tag: string;
  q: number;
  index: number;
}

/**
 * BCP 47 Accept-Language negotiation matching OpenAPI and docs/product/i18n.md.
 */
export function negotiateLocale(
  acceptLanguage: string | null | undefined,
  available: readonly Locale[] = SUPPORTED_LOCALES,
  fallback: Locale = DEFAULT_LOCALE,
): Locale {
  const effectiveFallback = available.includes(fallback)
    ? fallback
    : (available[0] ?? DEFAULT_LOCALE);

  if (!acceptLanguage || !acceptLanguage.trim()) {
    return effectiveFallback;
  }

  const parsed: ParsedLang[] = acceptLanguage
    .split(",")
    .map((part, index) => {
      const [rawTag, ...params] = part.trim().split(";");
      const tag = (rawTag ?? "").trim().toLowerCase();
      let q = 1;
      for (const param of params) {
        const [k, v] = param.trim().split("=");
        if (k === "q" && v !== undefined) {
          const num = Number(v);
          if (!Number.isNaN(num) && num >= 0 && num <= 1) {
            q = num;
          }
        }
      }
      return { tag, q, index };
    })
    .filter((entry) => entry.tag.length > 0 && entry.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);

  const normalizedAvailable = available.map((loc) => ({
    loc,
    lower: loc.toLowerCase(),
    primary: loc.toLowerCase().split("-")[0] ?? "",
  }));

  for (const candidate of parsed) {
    if (candidate.tag === "*") {
      return effectiveFallback;
    }
    const exact = normalizedAvailable.find((a) => a.lower === candidate.tag);
    if (exact) return exact.loc;

    const candidatePrimary = candidate.tag.split("-")[0] ?? "";
    const prefixMatch = normalizedAvailable.find(
      (a) => a.primary === candidatePrimary,
    );
    if (prefixMatch) return prefixMatch.loc;
  }

  return effectiveFallback;
}

/**
 * Translates a dictionary key with safe placeholder substitution.
 * Never returns raw unreplaced "{var}" tokens; falls back to default dictionary or safe message.
 */
export function translate(
  locale: Locale,
  key: string,
  vars: Record<string, string | number> = {},
): string {
  const dict = getDictionary(locale);
  const template = dict[key] ?? DICTIONARIES[DEFAULT_LOCALE][key];
  if (!template) {
    return "";
  }

  let missingVar = false;
  const rendered = template.replace(/\{([a-zA-Z_]\w*)\}/g, (_match, name: string) => {
    const val = vars[name];
    if (val === undefined || val === null) {
      missingVar = true;
      return "";
    }
    return String(val);
  });

  if (missingVar) {
    return template.replace(/\{[a-zA-Z_]\w*\}/g, "").replace(/\s{2,}/g, " ").trim();
  }
  return rendered;
}
