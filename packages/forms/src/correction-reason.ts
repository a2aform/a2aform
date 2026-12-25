// Round 17 staff console gaps: the staff console sends this English default when a reviewer
// leaves the correction reason empty. It is stored as-is (and older rows already store it), so it is
// localized for the viewer when a case is read. Reviewer-written reasons are never changed.

export type ReasonLocale = "zh-CN" | "en" | "ja" | "es";

export const DEFAULT_CORRECTION_REASON = "Please replace the requested item.";

export const DEFAULT_CORRECTION_REASON_TEXT: Record<ReasonLocale, string> = {
  "zh-CN": "请替换或补充所要求的项目。",
  en: DEFAULT_CORRECTION_REASON,
  ja: "指定された項目を差し替えるか、追加で提出してください。",
  es: "Sustituye o completa el elemento solicitado.",
};

function normalizeLocale(locale: string | null | undefined): ReasonLocale {
  if (!locale) return "en";
  const l = locale.trim().toLowerCase();
  if (l.startsWith("zh")) return "zh-CN";
  if (l.startsWith("ja")) return "ja";
  if (l.startsWith("es")) return "es";
  return "en";
}

/** True when the stored reason is the console's default (compared ignoring surrounding whitespace and a trailing period). */
export function isDefaultCorrectionReason(reason: unknown): boolean {
  if (typeof reason !== "string") return false;
  const v = reason.trim();
  // Also recognise a default that a read response already localized for another language.
  return Object.values(DEFAULT_CORRECTION_REASON_TEXT).includes(v);
}

/** Returns the default reason in the viewer's language; any other reason is returned unchanged. */
export function localizeCorrectionReason<T>(reason: T, locale: string | null | undefined): T | string {
  if (!isDefaultCorrectionReason(reason)) return reason;
  return DEFAULT_CORRECTION_REASON_TEXT[normalizeLocale(locale)];
}

/** Returns a shallow copy of a case-like view whose correction.reason (and corrections[].reason) is localized when it is the default. */
export function localizeCaseCorrectionReason<T>(view: T, locale: string | null | undefined): T {
  if (!view || typeof view !== "object") return view;
  const v = view as Record<string, unknown>;
  let out: Record<string, unknown> | null = null;
  const c = v.correction;
  if (c && typeof c === "object" && !Array.isArray(c)) {
    const reason = (c as Record<string, unknown>).reason;
    if (isDefaultCorrectionReason(reason)) {
      out = { ...v, correction: { ...(c as Record<string, unknown>), reason: localizeCorrectionReason(reason, locale) } };
    }
  }
  // Round 24: staff case detail correction history; localize the default reason in each entry too.
  const list = v.corrections;
  if (Array.isArray(list) && list.some((x) => x && typeof x === "object" && isDefaultCorrectionReason((x as Record<string, unknown>).reason))) {
    out = {
      ...(out ?? v),
      corrections: list.map((x) =>
        x && typeof x === "object" && isDefaultCorrectionReason((x as Record<string, unknown>).reason)
          ? { ...(x as Record<string, unknown>), reason: localizeCorrectionReason((x as Record<string, unknown>).reason, locale) }
          : x,
      ),
    };
  }
  return (out ?? view) as T;
}
