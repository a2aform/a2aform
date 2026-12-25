// A2A Form · 管理后台 SPA 表单编辑器：草案模型、旧格式转换、示例模板与请求辅助。
import {
  expenseClaimSample,
  governmentServiceSample,
  supplierOnboardingSample,
} from "../../../../../packages/forms/src/samples.ts";
import {
  LOCALES,
  type FieldDefinition,
  type FieldType,
  type FormDraft,
  type Locale,
  type LocalizedText,
  type RuleDefinition,
} from "../../../../../packages/forms/src/model.ts";

export { LOCALES };
export type { FieldDefinition, FieldType, FormDraft, Locale, LocalizedText, RuleDefinition };

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
export const MEDIA_TYPES = ["application/pdf", "image/jpeg", "image/png"] as const;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export const TEMPLATE_IDS = ["blank", "relocation", "supplier-onboarding", "gov-service", "expense-claim"] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

const SAMPLE_MAKERS: Record<string, (slug: string) => FormDraft> = {
  "supplier-onboarding": supplierOnboardingSample,
  "gov-service": governmentServiceSample,
  "expense-claim": expenseClaimSample,
};

export function sampleFor(template: TemplateId, slug: string): FormDraft | null {
  const make = SAMPLE_MAKERS[template];
  return make ? make(slug) : null;
}

type Raw = Record<string, unknown>;

function isLocalizedObject(v: unknown): v is LocalizedText {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/**
 * 早期种子数据把草案保存为 manifest 格式：标题等为字符串，四语内容放在 locales 中。
 * 这里转换为可编辑的 FormDraft（四语对象），不改动已发布版本。
 */
export function normalizeDraft(input: unknown, slug: string): { draft: FormDraft; legacy: boolean } {
  const raw = (input && typeof input === "object" ? structuredClone(input) : {}) as Raw;
  const locales = raw.locales && typeof raw.locales === "object" ? (raw.locales as Record<string, Raw>) : null;
  const legacy = Boolean(locales) || typeof raw.title === "string";
  const languages = (Array.isArray(raw.languages) ? raw.languages : [...LOCALES]).filter((l): l is Locale =>
    (LOCALES as readonly unknown[]).includes(l),
  );
  const defaultLanguage = (LOCALES as readonly unknown[]).includes(raw.defaultLanguage) ? (raw.defaultLanguage as Locale) : "zh-CN";

  const text = (key: string, base: unknown): LocalizedText => {
    if (isLocalizedObject(base)) return { ...(base as LocalizedText) };
    const out: LocalizedText = {};
    if (locales) {
      for (const l of LOCALES) {
        const v = locales[l]?.[key];
        if (typeof v === "string" && v.trim()) out[l] = v;
      }
    }
    if (typeof base === "string" && base.trim() && !out[defaultLanguage]) out[defaultLanguage] = base;
    return out;
  };

  // Repeated groups leftover: in legacy locales-map drafts, child texts live under the group's
  // entry in locales[l].fields[..].fields, not at the top level.
  const localeEntry = (l: Locale, f: Raw, parentKey?: string): Raw | undefined => {
    const top = ((locales?.[l]?.fields as Raw[] | undefined) ?? []);
    if (parentKey === undefined) return top.find((x) => x.key === f.key);
    const parent = top.find((x) => x.key === parentKey);
    const kids = parent && Array.isArray(parent.fields) ? (parent.fields as Raw[]) : [];
    return kids.find((x) => x.key === f.key) ?? top.find((x) => x.key === f.key);
  };

  const fieldText = (f: Raw, key: "label" | "help", parentKey?: string): LocalizedText | undefined => {
    const base = f[key];
    if (isLocalizedObject(base)) return { ...(base as LocalizedText) };
    const out: LocalizedText = {};
    if (locales) {
      for (const l of LOCALES) {
        const lf = localeEntry(l, f, parentKey);
        const v = lf?.[key];
        if (typeof v === "string" && v.trim()) out[l] = v;
      }
    }
    if (typeof base === "string" && base.trim() && !out[defaultLanguage]) out[defaultLanguage] = base;
    return key === "help" && Object.keys(out).length === 0 ? undefined : out;
  };

  const rawFields = Array.isArray(raw.fields) ? (raw.fields as Raw[]) : [];
  const normalizeField = (f: Raw, parentKey?: string): FieldDefinition => {
    const out: FieldDefinition = {
      ...(f as unknown as FieldDefinition),
      key: String(f.key ?? ""),
      type: (f.type as FieldType) ?? "text",
      required: Boolean(f.required),
      webOnly: Boolean(f.webOnly),
      label: fieldText(f, "label", parentKey) ?? {},
    };
    const help = fieldText(f, "help", parentKey);
    if (help) out.help = help;
    else delete out.help;
    if (Array.isArray(f.options)) {
      out.options = (f.options as Raw[]).map((o) => {
        const label: LocalizedText = {};
        if (isLocalizedObject(o.label)) Object.assign(label, o.label);
        else {
          if (locales) {
            for (const l of LOCALES) {
              const lf = localeEntry(l, f, parentKey);
              const lo = ((lf?.options as Raw[] | undefined) ?? []).find((x) => x.value === o.value);
              if (typeof lo?.label === "string") label[l] = lo.label;
            }
          }
          if (typeof o.label === "string" && !label[defaultLanguage]) label[defaultLanguage] = o.label;
        }
        return { value: String(o.value ?? ""), label };
      });
    }
    // Repeated groups (slice 2): normalize child fields the same way so their four-language
    // labels, help and option labels are editable. Other fields are left as before.
    if (out.type === "group" && Array.isArray(f.fields)) {
      const kids = f.fields as Raw[];
      out.fields = kids.map((c) => normalizeField(c, out.key));
    }
    return out;
  };
  const fields: FieldDefinition[] = rawFields.map((f) => normalizeField(f));

  const rg = raw.reviewGroup as Raw | undefined;
  const draft: FormDraft = {
    ...(raw as unknown as FormDraft),
    slug,
    template: typeof raw.template === "string" ? raw.template : "blank",
    visibility: raw.visibility === "private" ? "private" : "public",
    auth: raw.auth === "anonymous" ? "anonymous" : "organization",
    defaultLanguage,
    languages: languages.length ? languages : [...LOCALES],
    title: text("title", raw.title),
    recipient: text("recipient", raw.recipient),
    purpose: text("purpose", raw.purpose),
    allowManualReview: Boolean(raw.allowManualReview),
    capabilities: (raw.capabilities as FormDraft["capabilities"]) ?? { web: true, mcp: false, a2a: false },
    allowedApplicants: Array.isArray(raw.allowedApplicants) ? (raw.allowedApplicants as string[]) : [],
    reviewGroup: {
      defaultReviewerId: typeof rg?.defaultReviewerId === "string" && rg.defaultReviewerId ? rg.defaultReviewerId : null,
      specialistId: typeof rg?.specialistId === "string" && rg.specialistId ? rg.specialistId : null,
    },
    fields,
    rules: Array.isArray(raw.rules) ? (raw.rules as RuleDefinition[]) : [],
  };
  if (raw.contact !== undefined) draft.contact = text("contact", raw.contact);
  delete (draft as unknown as Raw).locales;
  delete (draft as unknown as Raw).formVersion;
  return { draft, legacy };
}

export function newField(type: FieldType, key = ""): FieldDefinition {
  const f: FieldDefinition = { key, type, required: false, webOnly: false, pasteAllowed: type !== "attachment", label: {} };
  if (type === "attachment") {
    f.maxBytes = MAX_ATTACHMENT_BYTES;
    f.acceptedMediaTypes = [...MEDIA_TYPES];
  }
  if (type === "select") f.options = [];
  if (type === "group") {
    // Slice 1: groups cannot be pasted to AI and start with one text child field.
    f.pasteAllowed = false;
    f.fields = [newGroupChild("text")];
  }
  return f;
}

/** A new child field of a repeated group (slice 2). */
export function newGroupChild(type: FieldType, key = ""): FieldDefinition {
  const c: FieldDefinition = { key, type, required: false, webOnly: false, label: {} };
  if (type === "select") c.options = [];
  if (type === "attachment") {
    c.maxBytes = MAX_ATTACHMENT_BYTES;
    c.acceptedMediaTypes = [...MEDIA_TYPES];
    c.pasteAllowed = false;
  }
  return c;
}

export const GROUP_CHILD_TYPES: FieldType[] = ["text", "textarea", "number", "date", "boolean", "select", "attachment"];
export const MAX_GROUP_ITEMS = 50;

export interface GroupEditorIssue {
  code: string;
  /** Child index, when the issue belongs to a child field. */
  child?: number;
}

const GROUP_CHILD_KEY = /^[a-z][A-Za-z0-9_]{0,63}$/;

/**
 * Slice 2: client-side checks for a repeated group in the editor, mirroring the server-side
 * definition validation (packages/forms/src/validate.ts) so editors see problems before saving.
 * The server remains authoritative; this never blocks saving.
 */
export function groupEditorIssues(f: FieldDefinition, allFields: FieldDefinition[] = []): GroupEditorIssue[] {
  if (f.type !== "group") return [];
  const out: GroupEditorIssue[] = [];
  if (f.key && allFields.filter((x) => x.key === f.key).length > 1) out.push({ code: "FIELD_KEY_DUPLICATE" });
  if (f.minItems !== undefined && (!Number.isInteger(f.minItems) || f.minItems < 0 || f.minItems > MAX_GROUP_ITEMS || (f.required && f.minItems === 0)))
    out.push({ code: "GROUP_MIN_ITEMS_INVALID" });
  const effMin = f.minItems ?? (f.required ? 1 : 0);
  if (f.maxItems !== undefined) {
    if (!Number.isInteger(f.maxItems) || f.maxItems < 1 || f.maxItems > MAX_GROUP_ITEMS || effMin > f.maxItems) out.push({ code: "GROUP_MAX_ITEMS_INVALID" });
  }
  const children = Array.isArray(f.fields) ? f.fields : [];
  if (children.length === 0) out.push({ code: "GROUP_FIELDS_EMPTY" });
  children.forEach((c, j) => {
    if (!c.key || !GROUP_CHILD_KEY.test(c.key)) out.push({ code: "FIELD_KEY_INVALID", child: j });
    else if (children.filter((x) => x.key === c.key).length > 1) out.push({ code: "FIELD_KEY_DUPLICATE", child: j });
    if (c.type === "group") out.push({ code: "GROUP_NESTED_NOT_SUPPORTED", child: j });
    else if (!GROUP_CHILD_TYPES.includes(c.type)) out.push({ code: "GROUP_CHILD_TYPE_INVALID", child: j });
    if (c.type === "attachment") {
      const mt = c.acceptedMediaTypes;
      if (!Array.isArray(mt) || mt.length === 0 || new Set(mt).size !== mt.length || mt.some((t) => !(MEDIA_TYPES as readonly string[]).includes(t))) {
        out.push({ code: "ATTACHMENT_MEDIA_TYPES_INVALID", child: j });
      }
      if (!Number.isInteger(c.maxBytes) || (c.maxBytes as number) < 1 || (c.maxBytes as number) > MAX_ATTACHMENT_BYTES) {
        out.push({ code: "ATTACHMENT_MAX_BYTES_INVALID", child: j });
      }
    }
    if (c.type === "select") {
      const opts = c.options ?? [];
      if (opts.length === 0 || new Set(opts.map((o) => o.value)).size !== opts.length) out.push({ code: "SELECT_OPTIONS_INVALID", child: j });
    }
  });
  return out;
}

/** 切换字段类型时清理只属于其他类型的属性，避免保存后校验失败。 */
export function changeFieldType(f: FieldDefinition, type: FieldType): FieldDefinition {
  const out: FieldDefinition = { ...f, type };
  if (type !== "attachment") {
    delete out.maxBytes;
    delete out.acceptedMediaTypes;
  } else {
    out.maxBytes = out.maxBytes ?? MAX_ATTACHMENT_BYTES;
    out.acceptedMediaTypes = out.acceptedMediaTypes ?? [...MEDIA_TYPES];
    out.pasteAllowed = false;
  }
  if (type !== "select") delete out.options;
  else out.options = out.options ?? [];
  if (type !== "group") {
    delete out.fields;
    delete out.minItems;
    delete out.maxItems;
  } else {
    out.pasteAllowed = false;
    if (!Array.isArray(out.fields) || out.fields.length === 0) out.fields = [newGroupChild("text")];
  }
  return out;
}

/** Switch a group child field's type, keeping only properties valid for the new type. */
export function changeGroupChildType(c: FieldDefinition, type: FieldType): FieldDefinition {
  const out: FieldDefinition = { ...c, type };
  if (type !== "select") delete out.options;
  else out.options = out.options ?? [];
  if (type !== "attachment") {
    delete out.maxBytes;
    delete out.acceptedMediaTypes;
  } else {
    out.maxBytes = out.maxBytes ?? MAX_ATTACHMENT_BYTES;
    out.acceptedMediaTypes = out.acceptedMediaTypes ?? [...MEDIA_TYPES];
    out.pasteAllowed = false;
  }
  return out;
}

export const DEFAULT_RULE_CODES: Record<string, string> = {
  required: "REQUIRED",
  format: "INVALID_FORMAT",
  length: "INVALID_LENGTH",
  numericRange: "OUT_OF_RANGE",
  pattern: "PATTERN_MISMATCH",
  compare: "FIELD_MISMATCH",
  requiredWhen: "REQUIRED_WHEN",
  attachmentMatchesField: "ATTACHMENT_CONTENT_MISMATCH",
};

export function newRule(op: RuleDefinition["op"]): RuleDefinition {
  const r: RuleDefinition = { op, keys: [], code: DEFAULT_RULE_CODES[op] ?? "INVALID" };
  if (op === "format") r.format = "email";
  if (op === "compare") r.compare = "eq";
  return r;
}

export function parseConstant(raw: string, target: FieldDefinition | undefined): string | number | boolean {
  if (target?.type === "boolean") return raw === "true";
  if (target?.type === "number" && raw.trim() !== "" && Number.isFinite(Number(raw))) return Number(raw);
  return raw;
}

export interface ApiFailure {
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export function idemKey(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().replace(/-/g, "")
      : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  return (prefix + "-" + Date.now() + "-" + rand).slice(0, 128);
}

export async function adminRequest<T>(
  method: string,
  path: string,
  opts: { body?: unknown; csrf?: string; locale?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (opts.locale) headers["Accept-Language"] = opts.locale;
  const write = method !== "GET";
  if (write) {
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = idemKey("admin-ui");
    if (opts.csrf) headers["X-CSRF-Token"] = opts.csrf;
  }
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers,
      body: write ? JSON.stringify(opts.body ?? {}) : undefined,
    });
  } catch {
    throw { status: 0, code: "NETWORK", message: "" } satisfies ApiFailure;
  }
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const d = (data ?? {}) as { code?: string; message?: string; details?: Record<string, unknown> };
    throw { status: res.status, code: d.code ?? "HTTP_" + res.status, message: d.message ?? "", details: d.details } satisfies ApiFailure;
  }
  return data as T;
}

export function isFailure(e: unknown): e is ApiFailure {
  return Boolean(e) && typeof e === "object" && "status" in (e as object) && "code" in (e as object);
}
