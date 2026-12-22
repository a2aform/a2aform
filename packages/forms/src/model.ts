// A2A Form · G05 · 表单定义模型。字段与规则名称对齐 contracts/openapi.yaml 的 Field / FormRule / Manifest。

export const LOCALES = ["zh-CN", "en", "ja", "es"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "zh-CN";

export type FieldType = "text" | "date" | "number" | "boolean" | "select" | "attachment";
export const FIELD_TYPES: readonly FieldType[] = ["text", "date", "number", "boolean", "select", "attachment"];
export const MEDIA_TYPES = ["application/pdf", "image/jpeg", "image/png"] as const;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const EVIDENCE_KINDS = ["signedPage", "electronicCompletion"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export type LocalizedText = Partial<Record<Locale, string>>;

export interface FieldOption {
  value: string;
  label: LocalizedText;
}

export interface FieldDefinition {
  key: string;
  type: FieldType;
  required: boolean;
  webOnly: boolean;
  pasteAllowed?: boolean;
  label: LocalizedText;
  help?: LocalizedText;
  visibleWhen?: { key: string; equals: string | number | boolean };
  acceptedMediaTypes?: string[];
  maxBytes?: number;
  options?: FieldOption[];
}

export type RuleOp = "dateOrder" | "allowedEvidence" | "matchingDocumentNumber" | "allPartiesSigned";
export const RULE_OPS: readonly RuleOp[] = ["dateOrder", "allowedEvidence", "matchingDocumentNumber", "allPartiesSigned"];

export interface RuleDefinition {
  op: RuleOp;
  keys: string[];
  code: string;
  accepts?: EvidenceKind[];
}

export interface Channels {
  web: boolean;
  mcp: boolean;
  a2a: boolean;
}

/** 机构编辑中的草案。已发布版本由它冻结生成，发布后不可改写。 */
export interface FormDraft {
  slug: string;
  template: "relocation" | "blank" | string;
  visibility: "public" | "private";
  auth: "organization" | "anonymous";
  defaultLanguage: Locale;
  languages: Locale[];
  title: LocalizedText;
  recipient: LocalizedText;
  purpose: LocalizedText;
  contact?: LocalizedText;
  retention?: LocalizedText;
  retentionDays?: number;
  allowManualReview: boolean;
  capabilities: Channels;
  /** 私有表允许办理的登录主体；空数组表示本机构全部已登录成员。 */
  allowedApplicants: string[];
  reviewGroup: { defaultReviewerId: string | null; specialistId: string | null };
  fields: FieldDefinition[];
  rules: RuleDefinition[];
}

export interface ManifestField {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  webOnly: boolean;
  help?: string;
  pasteAllowed: boolean;
  visibleWhen?: { key: string; equals: string | number | boolean };
  acceptedMediaTypes?: string[];
  maxBytes?: number;
  options?: { value: string; label: string }[];
}

/** 与 fixtures/manifest.<locale>.json 结构一致的机器可读定义。 */
export interface Manifest {
  slug: string;
  formVersion: number;
  title: string;
  recipient: string;
  purpose: string;
  languages: Locale[];
  defaultLanguage: Locale;
  auth: string;
  allowManualReview: boolean;
  capabilities: Channels;
  fields: ManifestField[];
  rules: RuleDefinition[];
}

export interface PublishedVersion {
  tenantId: string;
  slug: string;
  formVersion: number;
  draftRevision: number;
  definition: FormDraft;
  publishedAt: string;
  publishedBy: string;
}

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** 按 Accept-Language 权重选择语言；无匹配回退 defaultLanguage（AF-004）。 */
export function negotiateLocale(header: string | null | undefined, enabled: readonly Locale[], fallback: Locale): Locale {
  if (!header) return fallback;
  const candidates = header
    .split(",")
    .map((part) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const weight = q ? Number(q.slice(2)) : 1;
      return { tag: (tag ?? "").trim(), weight: Number.isFinite(weight) ? weight : 0 };
    })
    .filter((c) => c.tag && c.weight > 0)
    .sort((a, b) => b.weight - a.weight);
  for (const { tag } of candidates) {
    if (tag === "*") return fallback;
    const exact = enabled.find((l) => l.toLowerCase() === tag.toLowerCase());
    if (exact) return exact;
    const base = tag.toLowerCase().split("-")[0];
    const loose = enabled.find((l) => l.toLowerCase().split("-")[0] === base);
    if (loose) return loose;
  }
  return fallback;
}

/** 取译文；缺失时回退表单默认语言。 */
export function pickText(text: LocalizedText | undefined, locale: Locale, fallback: Locale): string {
  if (!text) return "";
  return text[locale] ?? text[fallback] ?? "";
}
