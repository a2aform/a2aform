// A2A Form · G05 · 表单定义模型。字段与规则名称对齐 contracts/openapi.yaml 的 Field / FormRule / Manifest。

export const LOCALES = ["zh-CN", "en", "ja", "es"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "zh-CN";

export type FieldType = "text" | "date" | "number" | "boolean" | "select" | "textarea" | "attachment" | "group";
export const FIELD_TYPES: readonly FieldType[] = ["text", "date", "number", "boolean", "select", "textarea", "attachment", "group"];
export type GroupChildFieldType = "text" | "date" | "number" | "boolean" | "select" | "textarea" | "attachment";
export const GROUP_CHILD_FIELD_TYPES: readonly GroupChildFieldType[] = ["text", "date", "number", "boolean", "select", "textarea", "attachment"];
export const MAX_GROUP_ITEMS = 50;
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
  minItems?: number;
  maxItems?: number;
  fields?: FieldDefinition[];
}

export type LegacyRuleOp = "dateOrder" | "allowedEvidence" | "matchingDocumentNumber" | "allPartiesSigned";
/** 通用规则：由机构在表单定义中配置，预检按定义执行，不依赖固定字段名。 */
export type GenericRuleOp = "required" | "format" | "length" | "numericRange" | "pattern" | "compare" | "requiredWhen" | "attachmentMatchesField";
export type RuleOp = LegacyRuleOp | GenericRuleOp;
export const LEGACY_RULE_OPS: readonly LegacyRuleOp[] = ["dateOrder", "allowedEvidence", "matchingDocumentNumber", "allPartiesSigned"];
export const GENERIC_RULE_OPS: readonly GenericRuleOp[] = ["required", "format", "length", "numericRange", "pattern", "compare", "requiredWhen", "attachmentMatchesField"];
export const RULE_OPS: readonly RuleOp[] = [...LEGACY_RULE_OPS, ...GENERIC_RULE_OPS];
export const VALUE_FORMATS = ["email", "phone", "idNumber"] as const;
export type ValueFormat = (typeof VALUE_FORMATS)[number];
export const COMPARE_OPS = ["eq", "neq", "lt", "lte", "gt", "gte"] as const;
export type CompareOp = (typeof COMPARE_OPS)[number];
export const MAX_PATTERN_LENGTH = 120;
export const MAX_PATTERN_INPUT = 256;

export interface RuleDefinition {
  op: RuleOp;
  keys: string[];
  code: string;
  accepts?: EvidenceKind[];
  /** format 规则：email / phone / idNumber。 */
  format?: ValueFormat;
  /** length 规则：字符数下限与上限（含）。 */
  minLength?: number;
  maxLength?: number;
  /** numericRange 规则：数值下限与上限（含）。 */
  min?: number;
  max?: number;
  /** pattern 规则：受限安全正则（整体匹配）。 */
  pattern?: string;
  /** compare 规则：keys[0] 与 keys[1] 的比较关系。 */
  compare?: CompareOp;
  /** requiredWhen 规则：条件成立时 keys[0] 必填。 */
  when?: { key: string; equals: string | number | boolean };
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
  /** 允许人工复核例外（申请人无法提供该附件）的附件字段；未设置时按定义推断。 */
  manualReviewFieldKey?: string;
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
  minItems?: number;
  maxItems?: number;
  fields?: ManifestField[];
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
