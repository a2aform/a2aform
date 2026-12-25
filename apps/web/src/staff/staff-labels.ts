// Round 17: localized labels and values for the staff/reviewer console.
// The reviewer case API returns a label catalog ("form") built from the case's locked form
// definition. Labels fall back to the form's default language, then to the field key.

export type StaffLocale = "zh-CN" | "en" | "ja" | "es";

export type LocalizedText = Partial<Record<StaffLocale, string>>;

export interface StaffFormFieldInfo {
  key: string;
  type: string;
  label: LocalizedText;
  options?: Array<{ value: string; label: LocalizedText }>;
  /** Repeated groups (slice 2): child fields of a group. */
  fields?: StaffFormFieldInfo[];
}

export interface StaffFormInfo {
  slug: string;
  title: LocalizedText;
  defaultLanguage: string;
  relocation: boolean;
  fields: StaffFormFieldInfo[];
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export function pickLocalized(text: LocalizedText | undefined, locale: string, defaultLanguage = "zh-CN"): string {
  if (!text) return "";
  const order = [locale, defaultLanguage, "zh-CN", "en", "ja", "es"];
  for (const l of order) {
    const v = text[l as StaffLocale];
    if (typeof v === "string" && v.trim()) return v;
  }
  return "";
}

export function staffFieldInfo(form: StaffFormInfo | null | undefined, key: string): StaffFormFieldInfo | undefined {
  return form?.fields.find((f) => f.key === key);
}

/** Localized field or attachment label of the case's form; the key only when no label exists. */
export function staffFieldLabel(form: StaffFormInfo | null | undefined, key: string, locale: string): string {
  const m = /^([^[]+)\[(\d+)\](?:\.(.+))?$/.exec(key);
  if (m) {
    const g = staffFieldInfo(form, m[1]!);
    const dl = form?.defaultLanguage;
    const gLabel = pickLocalized(g?.label, locale, dl) || m[1]!;
    const idx = Number(m[2]!) + 1;
    if (!m[3]) return `${gLabel} #${idx}`;
    const c = g?.fields?.find((x) => x.key === m[3]);
    const cLabel = pickLocalized(c?.label, locale, dl) || m[3]!;
    return `${gLabel} #${idx} · ${cLabel}`;
  }
  const f = staffFieldInfo(form, key);
  return pickLocalized(f?.label, locale, form?.defaultLanguage) || key;
}

/**
 * Round 24: a correction target as the reviewer picked it: a plain field, a whole repeated group,
 * one item (groupKey[index]) or one child of one item (groupKey[index].childKey), localized.
 */
export function staffCorrectionTargetLabel(
  form: StaffFormInfo | null | undefined,
  key: string,
  locale: string,
  t: Translate,
): string {
  const m = /^([^[]+)\[(\d+)\](?:\.(.+))?$/.exec(key);
  if (m) {
    const g = staffFieldInfo(form, m[1]!);
    const gLabel = pickLocalized(g?.label, locale, form?.defaultLanguage) || m[1]!;
    const item = t("staffConsole.groupItem", { index: Number(m[2]!) + 1 });
    if (!m[3]) return gLabel + " · " + item;
    const c = g?.fields?.find((x) => x.key === m[3]);
    const cLabel = pickLocalized(c?.label, locale, form?.defaultLanguage) || m[3]!;
    return gLabel + " · " + item + " · " + cLabel;
  }
  const label = staffFieldLabel(form, key, locale);
  const f = staffFieldInfo(form, key);
  return f?.type === "group" ? label + " (" + t("staffConsole.correctionWholeGroup") + ")" : label;
}

export function staffFormTitle(form: StaffFormInfo | null | undefined, locale: string, fallback: string): string {
  return pickLocalized(form?.title, locale, form?.defaultLanguage) || fallback;
}

/** Field value in the UI language: option labels for selects, yes/no for booleans, "none" when empty. */
export function staffFieldValue(form: StaffFormInfo | null | undefined, key: string, value: unknown, locale: string, t: Translate): string {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) return t("common.none");
  const f = staffFieldInfo(form, key);
  if (typeof value === "boolean" || f?.type === "boolean" || value === "true" || value === "false") {
    if (typeof value === "boolean" || value === "true" || value === "false") {
      return t(value === true || value === "true" ? "common.yes" : "common.no");
    }
  }
  if (Array.isArray(value)) {
    return value.map((v) => staffFieldValue(form, key, v, locale, t)).join(", ");
  }
  if (f?.options && f.options.length > 0) {
    const opt = f.options.find((o) => o.value === String(value));
    const label = pickLocalized(opt?.label, locale, form?.defaultLanguage);
    if (label) return label;
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Case status label for staff. ACCEPTED on non-relocation forms uses the generic wording. */
export function staffStatusLabel(status: string, form: StaffFormInfo | null | undefined, t: Translate, hasKey: (key: string) => boolean): string {
  if (!status) return "";
  if (status === "ACCEPTED" && form && !form.relocation && hasKey("status.ACCEPTED.generic")) return t("status.ACCEPTED.generic");
  const key = "status." + status;
  return hasKey(key) ? t(key) : status;
}

export function staffCorrectionStateLabel(state: string, t: Translate, hasKey: (key: string) => boolean): string {
  const key = "staffConsole.correctionState." + state;
  return hasKey(key) ? t(key) : state;
}

/** Locale-aware date and time; the original string when it is not a valid date. */
export function staffDateTime(iso: string | undefined, locale: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(d);
  } catch {
    return iso;
  }
}

/** Keep an explicit ?lang= on in-app staff navigation so reloads keep the chosen language. */
export function withLangQuery(to: string, search: string): string {
  try {
    const lang = new URLSearchParams(search).get("lang");
    if (!lang) return to;
    const [path, query = ""] = to.split("?");
    const q = new URLSearchParams(query);
    if (!q.has("lang")) q.set("lang", lang);
    const s = q.toString();
    return s ? path + "?" + s : path!;
  } catch {
    return to;
  }
}

/** Repeated groups (slice 2): one child value of one item, formatted with the child's own type. */
export interface StaffGroupChildRow {
  key: string;
  label: string;
  value: string;
  multiline: boolean;
}

export interface StaffGroupItemRow {
  index: number;
  children: StaffGroupChildRow[];
}

function childValue(child: StaffFormFieldInfo | undefined, value: unknown, locale: string, defaultLanguage: string, t: Translate): string {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) return t("common.none");
  if (typeof value === "boolean" || value === "true" || value === "false") {
    if (child?.type === "boolean" || typeof value === "boolean") return t(value === true || value === "true" ? "common.yes" : "common.no");
  }
  if (child?.options && child.options.length > 0) {
    const opt = child.options.find((o) => o.value === String(value));
    const label = pickLocalized(opt?.label, locale, defaultLanguage);
    if (label) return label;
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/**
 * Repeated groups (slice 2): split a stored group answer (array of item objects) into items with
 * localized child labels and values. Children are listed in definition order, followed by any
 * stored child keys the definition does not describe. Returns null when the value is not an array,
 * so callers can fall back to the plain value rendering.
 */
export function staffGroupItems(
  form: StaffFormInfo | null | undefined,
  key: string,
  value: unknown,
  locale: string,
  t: Translate,
  attachments?: ReadonlyArray<{ key: string; fileName: string }>,
): StaffGroupItemRow[] | null {
  if (!Array.isArray(value)) return null;
  const group = staffFieldInfo(form, key);
  const children = group?.fields ?? [];
  const dl = form?.defaultLanguage ?? "zh-CN";
  const attMap = new Map((attachments ?? []).map((a) => [a.key, a.fileName]));
  return value.map((item, index) => {
    const obj = item && typeof item === "object" && !Array.isArray(item) ? (item as Record<string, unknown>) : {};
    const known = new Set(children.map((c) => c.key));
    const keys = [...children.map((c) => c.key), ...Object.keys(obj).filter((k) => !known.has(k))];
    return {
      index,
      children: keys.map((ck) => {
        const child = children.find((c) => c.key === ck);
        const attName = child?.type === "attachment" ? attMap.get(`${key}[${index}].${ck}`) : undefined;
        return {
          key: ck,
          label: pickLocalized(child?.label, locale, dl) || ck,
          value: child?.type === "attachment" ? (attName ?? t("common.none")) : childValue(child, obj[ck], locale, dl, t),
          multiline: child?.type === "textarea",
        };
      }),
    };
  });
}
