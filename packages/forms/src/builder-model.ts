// A2A Form · G05 · Visual Form Builder model (31 composable field types aligned with
// @a2aform/contracts EXTENDED_FIELD_TYPES), sections/multi-step pages, undo/redo history stack,
// stable key preservation, official intake config, and lossless FormDraft bridge.
import {
  DEFAULT_LOCALE,
  LOCALES,
  MAX_ATTACHMENT_BYTES,
  MEDIA_TYPES,
  pickText,
  type Channels,
  type FieldDefinition,
  type FieldOption,
  type FieldType,
  type FormDraft,
  type Locale,
  type LocalizedText,
  type RuleDefinition,
} from "./model.ts";
import { relocationTemplate } from "./templates.ts";

export const BUILDER_FIELD_TYPES = [
  "text",
  "textarea",
  "number",
  "integer",
  "decimal",
  "money",
  "percentage",
  "date",
  "time",
  "dateRange",
  "boolean",
  "radio",
  "multiselect",
  "select",
  "country",
  "personName",
  "address",
  "email",
  "phone",
  "identifier",
  "identityDocument",
  "attachment",
  "file",
  "image",
  "declaration",
  "composite",
  "group",
  "step",
  "dynamic",
  "calculated",
  "readonly",
] as const;
export type BuilderFieldType = (typeof BUILDER_FIELD_TYPES)[number];

export type BuilderPaletteCategory =
  | "basic"
  | "contact_identity"
  | "choices"
  | "files_declarations"
  | "structure_advanced";

export interface BuilderWidgetMeta {
  type: BuilderFieldType;
  category: BuilderPaletteCategory;
  legacyType: FieldType;
  supportsOptions: boolean;
  supportsAttachments: boolean;
  supportsChildren: boolean;
  defaultSensitive?: BuilderSensitivityLevel;
  defaultAiAssistAllowed: boolean;
  labels: Record<Locale, string>;
}

export const BUILDER_SENSITIVITY_LEVELS = [
  "none",
  "identity",
  "tax",
  "asset",
  "medical",
  "bank",
  "address",
  "family",
  "id_image",
  "signature",
] as const;
export type BuilderSensitivityLevel = (typeof BUILDER_SENSITIVITY_LEVELS)[number];

const L = (zh: string, en: string, ja: string, es: string): Record<Locale, string> => ({
  "zh-CN": zh,
  en,
  ja,
  es,
});

export const BUILDER_WIDGET_PALETTE: readonly BuilderWidgetMeta[] = [
  { type: "text", category: "basic", legacyType: "text", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: true, labels: L("单行文本", "Text", "テキスト", "Texto") },
  { type: "textarea", category: "basic", legacyType: "textarea", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: true, labels: L("多行文本", "Multiline text", "複数行テキスト", "Texto multilínea") },
  { type: "number", category: "basic", legacyType: "number", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: true, labels: L("数字", "Number", "数値", "Número") },
  { type: "integer", category: "basic", legacyType: "number", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: true, labels: L("整数", "Integer", "整数", "Entero") },
  { type: "decimal", category: "basic", legacyType: "number", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: true, labels: L("小数", "Decimal", "小数", "Decimal") },
  { type: "money", category: "basic", legacyType: "number", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultSensitive: "asset", defaultAiAssistAllowed: true, labels: L("金额", "Money", "金額", "Importe") },
  { type: "percentage", category: "basic", legacyType: "number", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: true, labels: L("百分比", "Percentage", "割合 (%)", "Porcentaje") },
  { type: "date", category: "basic", legacyType: "date", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: true, labels: L("日期", "Date", "日付", "Fecha") },
  { type: "time", category: "basic", legacyType: "text", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: true, labels: L("时间", "Time", "時刻", "Hora") },
  { type: "dateRange", category: "basic", legacyType: "text", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: true, labels: L("日期范围", "Date range", "期間", "Rango de fechas") },
  { type: "personName", category: "contact_identity", legacyType: "text", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultSensitive: "identity", defaultAiAssistAllowed: true, labels: L("姓名", "Full name", "氏名", "Nombre completo") },
  { type: "address", category: "contact_identity", legacyType: "textarea", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultSensitive: "address", defaultAiAssistAllowed: true, labels: L("地址", "Address", "住所", "Dirección") },
  { type: "country", category: "contact_identity", legacyType: "select", supportsOptions: true, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: true, labels: L("国家/地区", "Country / Region", "国・地域", "País / Región") },
  { type: "phone", category: "contact_identity", legacyType: "text", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultSensitive: "identity", defaultAiAssistAllowed: true, labels: L("电话", "Phone", "電話番号", "Teléfono") },
  { type: "email", category: "contact_identity", legacyType: "text", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultSensitive: "identity", defaultAiAssistAllowed: true, labels: L("邮箱", "Email", "メールアドレス", "Correo electrónico") },
  { type: "identifier", category: "contact_identity", legacyType: "text", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultSensitive: "identity", defaultAiAssistAllowed: true, labels: L("编号", "Identifier", "識別番号", "Identificador") },
  { type: "identityDocument", category: "contact_identity", legacyType: "text", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultSensitive: "identity", defaultAiAssistAllowed: false, labels: L("身份信息", "Identity document", "本人確認情報", "Documento de identidad") },
  { type: "radio", category: "choices", legacyType: "select", supportsOptions: true, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: true, labels: L("单选", "Radio", "ラジオボタン", "Opción única") },
  { type: "multiselect", category: "choices", legacyType: "select", supportsOptions: true, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: true, labels: L("复选", "Multi-select", "複数選択", "Selección múltiple") },
  { type: "select", category: "choices", legacyType: "select", supportsOptions: true, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: true, labels: L("下拉选择", "Dropdown", "ドロップダウン", "Lista desplegable") },
  { type: "boolean", category: "choices", legacyType: "boolean", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: true, labels: L("是/否开关", "Yes / No", "はい / いいえ", "Sí / No") },
  { type: "file", category: "files_declarations", legacyType: "attachment", supportsOptions: false, supportsAttachments: true, supportsChildren: false, defaultAiAssistAllowed: false, labels: L("文件上传", "File upload", "ファイル", "Archivo") },
  { type: "attachment", category: "files_declarations", legacyType: "attachment", supportsOptions: false, supportsAttachments: true, supportsChildren: false, defaultAiAssistAllowed: false, labels: L("证明附件", "Attachment", "添付資料", "Adjunto") },
  { type: "image", category: "files_declarations", legacyType: "attachment", supportsOptions: false, supportsAttachments: true, supportsChildren: false, defaultSensitive: "id_image", defaultAiAssistAllowed: false, labels: L("图片上传", "Image upload", "画像", "Imagen") },
  { type: "declaration", category: "files_declarations", legacyType: "boolean", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultSensitive: "signature", defaultAiAssistAllowed: false, labels: L("声明确认", "Declaration", "宣誓・同意", "Declaración") },
  { type: "group", category: "structure_advanced", legacyType: "group", supportsOptions: false, supportsAttachments: false, supportsChildren: true, defaultAiAssistAllowed: true, labels: L("重复字段组", "Repeated group", "繰り返しグループ", "Grupo repetible") },
  { type: "composite", category: "structure_advanced", legacyType: "text", supportsOptions: false, supportsAttachments: false, supportsChildren: true, defaultAiAssistAllowed: true, labels: L("分节组合", "Section / Composite", "セクション複合", "Sección compuesta") },
  { type: "step", category: "structure_advanced", legacyType: "text", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: false, labels: L("多步骤分页", "Step / Page break", "ステップ区切り", "Paso / Página") },
  { type: "calculated", category: "structure_advanced", legacyType: "number", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: false, labels: L("计算字段", "Calculated field", "計算項目", "Campo calculado") },
  { type: "readonly", category: "structure_advanced", legacyType: "text", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: false, labels: L("只读说明", "Read-only field", "読み取り専用", "Solo lectura") },
  { type: "dynamic", category: "structure_advanced", legacyType: "text", supportsOptions: false, supportsAttachments: false, supportsChildren: false, defaultAiAssistAllowed: true, labels: L("动态字段", "Dynamic field", "動的項目", "Campo dinámico") },
];

export const WIDGET_META_MAP: ReadonlyMap<BuilderFieldType, BuilderWidgetMeta> = new Map(
  BUILDER_WIDGET_PALETTE.map((m) => [m.type, m]),
);

export const DECLARATIVE_OPS = [
  "required",
  "requiredIf",
  "visibleIf",
  "enabledIf",
  "min",
  "max",
  "minLength",
  "maxLength",
  "pattern",
  "enum",
  "equals",
  "notEquals",
  "contains",
  "before",
  "after",
  "dateRange",
  "sum",
  "compare",
  "allOf",
  "anyOf",
  "not",
  "fileRequired",
  "fileType",
  "fileSize",
  "groupMinItems",
  "groupMaxItems",
] as const;
export type BuilderRuleOp = (typeof DECLARATIVE_OPS)[number];

export interface BuilderConditionNode {
  op: BuilderRuleOp;
  fieldPath?: string;
  compareToFieldPath?: string;
  compareOp?: "eq" | "neq" | "lt" | "lte" | "gt" | "gte";
  value?: unknown;
  values?: unknown[];
  pattern?: string;
  min?: number;
  max?: number;
  children?: BuilderConditionNode[];
}

export interface BuilderVisibilityRule {
  ruleId: string;
  targetPath: string;
  condition: BuilderConditionNode;
}

export interface BuilderRequirementRule {
  ruleId: string;
  targetPath: string;
  condition: BuilderConditionNode;
}

export type BuilderValidationSeverity = "ERROR" | "WARNING" | "INFO" | "NEEDS_CONFIRMATION" | "NEEDS_ATTACHMENT";

export interface BuilderValidationRule {
  ruleId: string;
  errorCode: string;
  targetPath: string;
  sectionId?: string;
  severity?: BuilderValidationSeverity;
  condition: BuilderConditionNode;
  messageKey: string;
  localizedMessage?: LocalizedText;
  suggestedActionKey?: string;
}

export interface BuilderAttachmentRequirement {
  requirementId: string;
  fieldPath: string;
  label: LocalizedText;
  acceptedMediaTypes: string[];
  maxBytes: number;
  required: boolean;
  requiredWhen?: BuilderConditionNode;
}

export interface BuilderFieldOption {
  value: string;
  label: LocalizedText;
  disabled?: boolean;
}

export interface BuilderFieldSpec {
  /** Immutable stable identifier. Changing display labels MUST NEVER rewrite key. */
  key: string;
  type: BuilderFieldType;
  label: LocalizedText;
  help?: LocalizedText;
  placeholder?: LocalizedText;
  defaultValue?: unknown;
  required: boolean;
  readOnly?: boolean;
  webOnly: boolean;
  pasteAllowed?: boolean;
  aiAssistAllowed: boolean;
  sensitivity: BuilderSensitivityLevel;
  sectionId?: string;
  options?: BuilderFieldOption[];
  acceptedMediaTypes?: string[];
  maxBytes?: number;
  currencyCode?: string;
  precision?: number;
  minItems?: number;
  maxItems?: number;
  children?: BuilderFieldSpec[];
  visibleWhen?: { key: string; equals: string | number | boolean };
  calculationExpr?: {
    op: "sum" | "count" | "concat";
    sourcePaths: string[];
  };
  translationPendingReview?: Partial<Record<Locale, boolean>>;
}

export interface BuilderSectionSpec {
  sectionId: string;
  stepIndex: number;
  title: LocalizedText;
  description?: LocalizedText;
  fieldKeys: string[];
}

export type TemplateReusePolicy =
  | "index_only"
  | "practice_only"
  | "blank_redistributable"
  | "may_instantiate_after_review";

export interface BuilderTemplateLicense {
  spdxId?: string;
  attribution?: string;
  reusePolicy: TemplateReusePolicy;
  indexAllowed: boolean;
  redistributeOriginalAllowed: boolean;
  templateReuseAllowed: boolean;
  derivativeAllowed: boolean;
  translationAllowed: boolean;
  /** Default false; never auto-granted by copy/review. */
  officialIntakeAuthorized: boolean;
}

export type BuilderLifecycleStatus =
  | "DRAFT"
  | "TRIAL"
  | "PENDING_REVIEW"
  | "PUBLISHED"
  | "SUSPENDED"
  | "REVOKED"
  | "ARCHIVED";

export type BuilderVisibilityScope =
  | "private"
  | "members"
  | "organization"
  | "unlisted_link"
  | "public";

export interface BuilderForkMeta {
  localTemplateId: string;
  upstreamTemplateId: string;
  upstreamVersion: string;
  sourceId?: string;
  license: BuilderTemplateLicense;
  attribution?: string;
  lastSyncedAt: string;
  localRevision: number;
  forkStatus: "clean" | "modified" | "diverged";
  localCustomizedKeys?: string[];
}

export interface OfficialIntakePublishConfig {
  recipientOrg: LocalizedText;
  intakeNotice: LocalizedText;
  eligibleAudience: LocalizedText;
  opensAt?: string;
  closesAt?: string;
  authRequirement: "anonymous" | "authenticated" | "organization";
  allowAnonymous: boolean;
  materialChecklist: LocalizedText[];
  allowCorrections: boolean;
  confirmationNotice: LocalizedText;
  privacyNotice: LocalizedText;
  retentionDays: number;
  notificationChannels: ("in_app" | "email")[];
  defaultReviewerId: string | null;
  specialistId: string | null;
  supportedLocales: Locale[];
  channels: Channels;
}

export interface BuilderDocument {
  schemaVersion: string;
  templateId: string;
  slug: string;
  version: string;
  title: LocalizedText;
  description: LocalizedText;
  recipient: LocalizedText;
  purpose: LocalizedText;
  submissionPrompt?: LocalizedText;
  privacyNotice?: LocalizedText;
  simulationGuide?: LocalizedText;
  jurisdiction: string;
  category: string;
  applicableYear?: number;
  sourceLocale: Locale;
  defaultLocale: Locale;
  supportedLocales: Locale[];
  visibility: BuilderVisibilityScope;
  lifecycleStatus: BuilderLifecycleStatus;
  publicAffairsPracticeOnly?: boolean;
  license: BuilderTemplateLicense;
  forkMeta?: BuilderForkMeta;
  sections: BuilderSectionSpec[];
  fields: BuilderFieldSpec[];
  visibilityRules: BuilderVisibilityRule[];
  requirementRules: BuilderRequirementRule[];
  validationRules: BuilderValidationRule[];
  attachmentRequirements: BuilderAttachmentRequirement[];
  legacyRules?: RuleDefinition[];
  allowManualReview?: boolean;
  manualReviewFieldKey?: string;
  allowedApplicants?: string[];
  intakeConfig?: OfficialIntakePublishConfig;
  translationPendingReview?: Record<string, Partial<Record<Locale, boolean>>>;
}

export interface BuilderHistoryState<T = BuilderDocument> {
  past: T[];
  present: T;
  future: T[];
  maxDepth: number;
  dirty: boolean;
  lastAutosavedAt: string | null;
}

export function createBuilderHistory<T>(initial: T, maxDepth = 100): BuilderHistoryState<T> {
  return {
    past: [],
    present: structuredClone(initial),
    future: [],
    maxDepth,
    dirty: false,
    lastAutosavedAt: null,
  };
}

export function pushBuilderHistory<T>(state: BuilderHistoryState<T>, next: T): BuilderHistoryState<T> {
  const past = [...state.past, structuredClone(state.present)];
  if (past.length > state.maxDepth) past.shift();
  return {
    ...state,
    past,
    present: structuredClone(next),
    future: [],
    dirty: true,
  };
}

export function undoBuilderHistory<T>(state: BuilderHistoryState<T>): BuilderHistoryState<T> {
  if (state.past.length === 0) return state;
  const previous = state.past[state.past.length - 1]!;
  return {
    ...state,
    past: state.past.slice(0, -1),
    present: structuredClone(previous),
    future: [structuredClone(state.present), ...state.future],
    dirty: true,
  };
}

export function redoBuilderHistory<T>(state: BuilderHistoryState<T>): BuilderHistoryState<T> {
  if (state.future.length === 0) return state;
  const next = state.future[0]!;
  return {
    ...state,
    past: [...state.past, structuredClone(state.present)],
    present: structuredClone(next),
    future: state.future.slice(1),
    dirty: true,
  };
}

export function markBuilderSaved<T>(state: BuilderHistoryState<T>, savedAtIso: string): BuilderHistoryState<T> {
  return {
    ...state,
    dirty: false,
    lastAutosavedAt: savedAtIso,
  };
}

export function canUndoBuilder<T>(state: BuilderHistoryState<T>): boolean {
  return state.past.length > 0;
}

export function canRedoBuilder<T>(state: BuilderHistoryState<T>): boolean {
  return state.future.length > 0;
}

/** Generate a valid, unique field key (`^[a-z][a-zA-Z0-9_]{0,63}$`). */
export function generateStableFieldKey(type: BuilderFieldType, existingKeys: Iterable<string>, preferred?: string): string {
  const used = new Set(existingKeys);
  const rawBase = (preferred ?? type)
    .replace(/[^a-zA-Z0-9_]+/g, "_")
    .replace(/^[^a-zA-Z]+/, "")
    .slice(0, 48);
  const base = rawBase ? rawBase[0]!.toLowerCase() + rawBase.slice(1) : "field";
  if (!used.has(base)) return base;
  let i = 2;
  while (used.has(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}

export function createBuilderField(
  type: BuilderFieldType,
  existingKeys: Iterable<string>,
  opts: { key?: string; label?: LocalizedText; sectionId?: string; required?: boolean } = {},
): BuilderFieldSpec {
  const meta = WIDGET_META_MAP.get(type) ?? WIDGET_META_MAP.get("text")!;
  const key = opts.key && /^[a-z][a-zA-Z0-9_]{0,63}$/.test(opts.key) && !new Set(existingKeys).has(opts.key)
    ? opts.key
    : generateStableFieldKey(type, existingKeys, opts.key);
  const field: BuilderFieldSpec = {
    key,
    type,
    label: opts.label ? { ...opts.label } : { ...meta.labels },
    required: opts.required ?? false,
    readOnly: type === "readonly" || type === "calculated",
    webOnly: type === "identityDocument" || type === "declaration",
    pasteAllowed: !meta.supportsAttachments && type !== "group" && type !== "declaration" && type !== "identityDocument",
    aiAssistAllowed: meta.defaultAiAssistAllowed,
    sensitivity: meta.defaultSensitive ?? "none",
    sectionId: opts.sectionId,
  };
  if (meta.supportsAttachments) {
    field.maxBytes = MAX_ATTACHMENT_BYTES;
    field.acceptedMediaTypes = type === "image" ? ["image/jpeg", "image/png"] : [...MEDIA_TYPES];
    field.pasteAllowed = false;
  }
  if (meta.supportsOptions) {
    field.options = type === "country"
      ? [
          { value: "CN", label: L("中国", "China", "中国", "China") },
          { value: "US", label: L("美国", "United States", "アメリカ合衆国", "Estados Unidos") },
          { value: "JP", label: L("日本", "Japan", "日本", "Japón") },
          { value: "ES", label: L("西班牙", "Spain", "スペイン", "España") },
        ]
      : [
          { value: "option_1", label: L("选项一", "Option 1", "選択肢1", "Opción 1") },
          { value: "option_2", label: L("选项二", "Option 2", "選択肢2", "Opción 2") },
        ];
  }
  if (type === "money") {
    field.currencyCode = "CNY";
    field.precision = 2;
  }
  if (type === "group") {
    field.minItems = 0;
    field.maxItems = 10;
    field.children = [
      {
        key: "itemName",
        type: "text",
        label: L("条目名称", "Item name", "項目名", "Nombre del elemento"),
        required: true,
        webOnly: false,
        aiAssistAllowed: true,
        sensitivity: "none",
      },
    ];
  }
  if (type === "calculated") {
    field.calculationExpr = { op: "sum", sourcePaths: [] };
  }
  return field;
}

/**
 * Updates a field's display label for a given locale.
 * Invariant: NEVER alters the internal stable `key`.
 */
export function updateFieldDisplayLabel(
  doc: BuilderDocument,
  fieldKey: string,
  locale: Locale,
  newLabel: string,
): BuilderDocument {
  const next = structuredClone(doc);
  const target = next.fields.find((f) => f.key === fieldKey);
  if (!target) return next;
  if (newLabel === "") delete target.label[locale];
  else target.label[locale] = newLabel;
  return next;
}

export function reorderBuilderFields(doc: BuilderDocument, fromIndex: number, toIndex: number): BuilderDocument {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= doc.fields.length || toIndex >= doc.fields.length) {
    return doc;
  }
  const next = structuredClone(doc);
  const [moved] = next.fields.splice(fromIndex, 1);
  next.fields.splice(toIndex, 0, moved!);
  for (const sec of next.sections) {
    const allowed = new Set(sec.fieldKeys);
    sec.fieldKeys = next.fields.filter((f) => allowed.has(f.key)).map((f) => f.key);
  }
  return next;
}

export function duplicateBuilderField(doc: BuilderDocument, fieldKey: string): BuilderDocument {
  const idx = doc.fields.findIndex((f) => f.key === fieldKey);
  if (idx < 0) return doc;
  const next = structuredClone(doc);
  const orig = next.fields[idx]!;
  const copy = structuredClone(orig);
  copy.key = generateStableFieldKey(orig.type, next.fields.map((f) => f.key), `${orig.key}_copy`);
  for (const l of LOCALES) {
    if (copy.label[l]) copy.label[l] = `${copy.label[l]} (2)`;
  }
  next.fields.splice(idx + 1, 0, copy);
  const sec = next.sections.find((s) => s.sectionId === copy.sectionId) ?? next.sections[0];
  if (sec) sec.fieldKeys.push(copy.key);
  return next;
}

export function deleteBuilderField(doc: BuilderDocument, fieldKey: string): BuilderDocument {
  const next = structuredClone(doc);
  next.fields = next.fields.filter((f) => f.key !== fieldKey);
  for (const sec of next.sections) {
    sec.fieldKeys = sec.fieldKeys.filter((k) => k !== fieldKey);
  }
  next.visibilityRules = next.visibilityRules.filter((r) => r.targetPath !== fieldKey);
  next.requirementRules = next.requirementRules.filter((r) => r.targetPath !== fieldKey);
  next.validationRules = next.validationRules.filter((r) => r.targetPath !== fieldKey);
  next.attachmentRequirements = next.attachmentRequirements.filter((a) => a.fieldPath !== fieldKey);
  return next;
}

export function defaultOpenLicense(attribution = "A2A Form Community"): BuilderTemplateLicense {
  return {
    spdxId: "Apache-2.0",
    attribution,
    reusePolicy: "blank_redistributable",
    indexAllowed: true,
    redistributeOriginalAllowed: true,
    templateReuseAllowed: true,
    derivativeAllowed: true,
    translationAllowed: true,
    officialIntakeAuthorized: false,
  };
}

export function blankBuilderDoc(slug = "new-form", templateId = `tpl_${slug}`): BuilderDocument {
  return {
    schemaVersion: "1.0.0",
    templateId,
    slug,
    version: "1.0.0",
    title: {},
    description: {},
    recipient: {},
    purpose: {},
    submissionPrompt: L("请核对填写内容后再确认提交。", "Please verify all entries before submitting.", "送信前にすべての入力内容を確認してください。", "Verifica todos los datos antes de enviar."),
    privacyNotice: L("本表单仅用于申报办理，资料按机构保留期限受控保存。", "Used solely for intake processing under the organization retention policy.", "本フォームは手続き受付のみに使用され、規定の保存期間に従って管理されます。", "Se utiliza únicamente para la tramitación según la política de retención."),
    simulationGuide: L("试填模式使用虚构资料演练，不会产生正式申请或外部发送。", "Trial mode uses synthetic data with zero formal submissions or outbound traffic.", "試用モードは架空データで動作し、正式申請や外部送信は一切行われません。", "El modo de prueba usa datos ficticios sin solicitudes formales ni envíos externos."),
    jurisdiction: "GLOBAL",
    category: "general",
    applicableYear: 2026,
    sourceLocale: DEFAULT_LOCALE,
    defaultLocale: DEFAULT_LOCALE,
    supportedLocales: [...LOCALES],
    visibility: "private",
    lifecycleStatus: "DRAFT",
    license: defaultOpenLicense("Template Author"),
    sections: [
      {
        sectionId: "sec_main",
        stepIndex: 0,
        title: L("基本信息", "Basic information", "基本情報", "Información básica"),
        fieldKeys: [],
      },
    ],
    fields: [],
    visibilityRules: [],
    requirementRules: [],
    validationRules: [],
    attachmentRequirements: [],
  };
}

/**
 * Production-grade Employee Onboarding template ("新员工入职") used across the builder,
 * fork/customization flow (TH-007, EX-07), and the 15-step cross-organization lifecycle.
 */
export function onboardingBuilderTemplate(slug = "employee-onboarding", templateId = "tpl_onboarding_base"): BuilderDocument {
  const doc = blankBuilderDoc(slug, templateId);
  doc.title = L("新员工入职信息表", "Employee Onboarding Form", "新入社員入社手続きフォーム", "Formulario de incorporación de empleados");
  doc.description = L("收集入职基本信息、办公设备领取方式、企业合作证照及家属信息。", "Collects onboarding details, equipment pickup/shipping preference, company credentials, and family members.", "入社基本情報、機器の受取方法、法人書類および家族情報を収集します。", "Recopila datos de incorporación, entrega de equipo, documentos empresariales y familiares.");
  doc.recipient = L("青屿科技人事行政部", "Qingyu Tech HR & Admin", "青嶼科技 人事総務部", "RR. HH. y Administración de Qingyu Tech");
  doc.purpose = L("用于办理新员工入职建档与设备发放", "Process employee onboarding registration and equipment issuance", "新入社員の入社登録および機器支給手続きのため", "Tramitar el alta de nuevos empleados y la entrega de equipos");
  doc.category = "hr";
  doc.jurisdiction = "GLOBAL";
  doc.visibility = "public";
  doc.lifecycleStatus = "PUBLISHED";
  doc.license = defaultOpenLicense("A2A Form HR Authors");
  doc.sections = [
    {
      sectionId: "sec_identity",
      stepIndex: 0,
      title: L("第一步：基本与岗位信息", "Step 1: Basic & Role Info", "ステップ1：基本・配属情報", "Paso 1: Datos básicos y puesto"),
      fieldKeys: ["fullName", "workEmail", "startDate", "companyType", "businessLicense"],
    },
    {
      sectionId: "sec_equipment",
      stepIndex: 1,
      title: L("第二步：设备领取与家属信息", "Step 2: Equipment & Family", "ステップ2：機器受取と家族情報", "Paso 2: Equipo y familiares"),
      fieldKeys: ["deliveryMode", "shippingAddress", "hasFamilyMembers", "familyMembers"],
    },
  ];
  doc.fields = [
    {
      key: "fullName",
      type: "personName",
      label: L("员工姓名", "Employee full name", "従業員氏名", "Nombre completo del empleado"),
      help: L("请填写与证件一致的姓名", "Enter full legal name", "本人確認書類と一致する氏名を入力", "Introduce el nombre legal completo"),
      required: true,
      webOnly: false,
      aiAssistAllowed: true,
      sensitivity: "identity",
      sectionId: "sec_identity",
    },
    {
      key: "workEmail",
      type: "email",
      label: L("联系邮箱", "Contact email", "連絡用メール", "Correo de contacto"),
      required: true,
      webOnly: false,
      aiAssistAllowed: true,
      sensitivity: "identity",
      sectionId: "sec_identity",
    },
    {
      key: "startDate",
      type: "date",
      label: L("入职日期", "Start date", "入社日", "Fecha de inicio"),
      required: true,
      webOnly: false,
      aiAssistAllowed: true,
      sensitivity: "none",
      sectionId: "sec_identity",
    },
    {
      key: "companyType",
      type: "radio",
      label: L("签约主体类型", "Entity type", "契約主体区分", "Tipo de entidad"),
      required: true,
      webOnly: false,
      aiAssistAllowed: true,
      sensitivity: "none",
      sectionId: "sec_identity",
      options: [
        { value: "individual", label: L("个人直签", "Individual", "個人契約", "Individual") },
        { value: "enterprise", label: L("企业外包/法人", "Enterprise", "法人・企業", "Empresa") },
      ],
    },
    {
      key: "businessLicense",
      type: "file",
      label: L("营业执照扫描件", "Business license scan", "営業許可証の写し", "Licencia comercial"),
      help: L("公司类型为企业时必须上传", "Required when entity type is Enterprise", "法人区分の場合は必須です", "Obligatorio si el tipo de entidad es Empresa"),
      required: false,
      webOnly: false,
      aiAssistAllowed: false,
      sensitivity: "identity",
      sectionId: "sec_identity",
      acceptedMediaTypes: ["application/pdf", "image/jpeg", "image/png"],
      maxBytes: MAX_ATTACHMENT_BYTES,
    },
    {
      key: "deliveryMode",
      type: "radio",
      label: L("设备领取方式", "Equipment delivery mode", "機器の受取方法", "Modo de entrega de equipo"),
      required: true,
      webOnly: false,
      aiAssistAllowed: true,
      sensitivity: "none",
      sectionId: "sec_equipment",
      options: [
        { value: "shipping", label: L("快递邮寄", "Courier shipping", "郵送受取", "Envío por mensajería") },
        { value: "onsite_pickup", label: L("现场领取", "On-site pickup", "現地受取", "Recogida presencial") },
      ],
    },
    {
      key: "shippingAddress",
      type: "address",
      label: L("邮寄收货地址", "Shipping address", "配送先住所", "Dirección de envío"),
      help: L("选择现场领取时自动隐藏且无需填写", "Hidden and not required for on-site pickup", "現地受取の場合は非表示かつ不要", "Oculto y no obligatorio en recogida presencial"),
      required: true,
      webOnly: false,
      aiAssistAllowed: true,
      sensitivity: "address",
      sectionId: "sec_equipment",
      visibleWhen: { key: "deliveryMode", equals: "shipping" },
    },
    {
      key: "hasFamilyMembers",
      type: "boolean",
      label: L("是否申报随行/紧急联系家属", "Include family members", "家族メンバーを登録する", "Incluir familiares"),
      required: false,
      webOnly: false,
      aiAssistAllowed: true,
      sensitivity: "family",
      sectionId: "sec_equipment",
    },
    {
      key: "familyMembers",
      type: "group",
      label: L("家庭成员清单", "Family members", "家族メンバー一覧", "Miembros de la familia"),
      help: L("选择有家属时显示，可添加多位成员", "Shown when you have family members to register", "家族ありを選択した場合に表示されます", "Se muestra cuando hay familiares para registrar"),
      required: false,
      webOnly: false,
      aiAssistAllowed: true,
      sensitivity: "family",
      sectionId: "sec_equipment",
      minItems: 1,
      maxItems: 10,
      visibleWhen: { key: "hasFamilyMembers", equals: true },
      children: [
        {
          key: "memberName",
          type: "personName",
          label: L("成员姓名", "Member name", "氏名", "Nombre"),
          required: true,
          webOnly: false,
          aiAssistAllowed: true,
          sensitivity: "family",
        },
        {
          key: "relationship",
          type: "select",
          label: L("关系", "Relationship", "続柄", "Parentesco"),
          required: true,
          webOnly: false,
          aiAssistAllowed: true,
          sensitivity: "family",
          options: [
            { value: "spouse", label: L("配偶", "Spouse", "配偶者", "Cónyuge") },
            { value: "child", label: L("子女", "Child", "子", "Hijo/a") },
            { value: "parent", label: L("父母", "Parent", "親", "Padre/Madre") },
          ],
        },
      ],
    },
  ];
  doc.visibilityRules = [
    {
      ruleId: "vis_shipping_address",
      targetPath: "shippingAddress",
      condition: {
        op: "not",
        children: [{ op: "equals", fieldPath: "deliveryMode", value: "onsite_pickup" }],
      },
    },
    {
      ruleId: "vis_family_members",
      targetPath: "familyMembers",
      condition: { op: "equals", fieldPath: "hasFamilyMembers", value: true },
    },
  ];
  doc.requirementRules = [
    {
      ruleId: "req_business_license",
      targetPath: "businessLicense",
      condition: { op: "equals", fieldPath: "companyType", value: "enterprise" },
    },
  ];
  doc.attachmentRequirements = [
    {
      requirementId: "att_business_license",
      fieldPath: "businessLicense",
      label: L("营业执照扫描件", "Business license scan", "営業許可証の写し", "Licencia comercial"),
      acceptedMediaTypes: ["application/pdf", "image/jpeg", "image/png"],
      maxBytes: MAX_ATTACHMENT_BYTES,
      required: false,
      requiredWhen: { op: "equals", fieldPath: "companyType", value: "enterprise" },
    },
  ];
  return doc;
}

/** Public-affairs practice-only template (DS-160 style) that MUST NEVER publish as official intake. */
export function practiceOnlyPublicTemplate(slug = "us-ds160-practice"): BuilderDocument {
  const doc = blankBuilderDoc(slug, `tpl_${slug}`);
  doc.title = L("美国 DS-160 填报演练（仅练习）", "DS-160 Visa Practice (Simulation Only)", "DS-160 記入練習（練習専用）", "Práctica DS-160 (Solo simulación)");
  doc.description = L("仅用于行前资料准备与试填练习，非官方受理入口。", "For preparation practice only; not an official intake portal.", "事前準備の練習専用であり、公式申請窓口ではありません。", "Solo para práctica de preparación; no es un portal oficial.");
  doc.recipient = L("仅演练参考（请前往官方原站提交）", "Practice reference only (submit on official portal)", "練習用参照のみ（公式サイトで申請）", "Solo referencia de práctica (enviar en portal oficial)");
  doc.purpose = L("行前资料梳理与模拟核对", "Pre-application document preparation", "事前資料確認と模擬チェック", "Preparación previa de documentos");
  doc.jurisdiction = "US";
  doc.category = "visa";
  doc.publicAffairsPracticeOnly = true;
  doc.visibility = "public";
  doc.lifecycleStatus = "PUBLISHED";
  doc.license = {
    reusePolicy: "practice_only",
    indexAllowed: true,
    redistributeOriginalAllowed: false,
    templateReuseAllowed: false,
    derivativeAllowed: false,
    translationAllowed: true,
    officialIntakeAuthorized: false,
  };
  doc.fields = [
    createBuilderField("personName", [], { key: "travelerName", label: L("出行人姓名", "Traveler name", "渡航者氏名", "Nombre del viajero"), required: true, sectionId: "sec_main" }),
    createBuilderField("date", ["travelerName"], { key: "departureDate", label: L("计划出发日期", "Planned departure date", "出発予定日", "Fecha de salida prevista"), required: true, sectionId: "sec_main" }),
  ];
  doc.sections[0]!.fieldKeys = ["travelerName", "departureDate"];
  return doc;
}

export function mapBuilderTypeToLegacyType(type: BuilderFieldType): FieldType {
  return WIDGET_META_MAP.get(type)?.legacyType ?? "text";
}

/** Converts a BuilderDocument into the FormDefinitionSpec shape frozen in @a2aform/contracts. */
export function builderDocToFormDefinitionSpec(doc: BuilderDocument) {
  const mapField = (f: BuilderFieldSpec): Record<string, unknown> => ({
    key: f.key,
    type: f.type,
    label: { ...f.label },
    ...(f.help ? { help: { ...f.help } } : {}),
    ...(f.placeholder ? { placeholder: { ...f.placeholder } } : {}),
    required: f.required,
    ...(f.readOnly ? { readOnly: true } : {}),
    ...(f.webOnly ? { webOnly: true } : {}),
    aiAssistAllowed: f.aiAssistAllowed,
    sensitivity: f.sensitivity,
    ...(f.sectionId ? { sectionId: f.sectionId } : {}),
    ...(f.options ? { options: f.options.map((o) => ({ value: o.value, label: { ...o.label }, ...(o.disabled ? { disabled: true } : {}) })) } : {}),
    ...(f.currencyCode ? { currencyCode: f.currencyCode } : {}),
    ...(f.precision !== undefined ? { precision: f.precision } : {}),
    ...(f.minItems !== undefined ? { minItems: f.minItems } : {}),
    ...(f.maxItems !== undefined ? { maxItems: f.maxItems } : {}),
    ...(f.children ? { children: f.children.map(mapField) } : {}),
    ...(f.calculationExpr ? { calculationExpr: { ...f.calculationExpr, sourcePaths: [...f.calculationExpr.sourcePaths] } } : {}),
  });
  return {
    schemaVersion: doc.schemaVersion,
    slug: doc.slug,
    title: { ...doc.title },
    description: { ...doc.description },
    jurisdiction: doc.jurisdiction,
    category: doc.category,
    ...(doc.applicableYear !== undefined ? { applicableYear: doc.applicableYear } : {}),
    sourceLocale: doc.sourceLocale,
    supportedLocales: [...doc.supportedLocales],
    defaultLocale: doc.defaultLocale,
    sections: doc.sections.map((s) => ({
      sectionId: s.sectionId,
      stepIndex: s.stepIndex,
      title: { ...s.title },
      ...(s.description ? { description: { ...s.description } } : {}),
      fieldKeys: [...s.fieldKeys],
    })),
    fields: doc.fields.map(mapField),
    visibilityRules: structuredClone(doc.visibilityRules),
    requirementRules: structuredClone(doc.requirementRules),
    validationRules: structuredClone(doc.validationRules),
    attachmentRequirements: structuredClone(doc.attachmentRequirements),
  };
}

/** Converts a BuilderDocument to a legacy-compatible FormDraft for AdminFormEditor & PublishingService. */
export function builderDocToFormDraft(doc: BuilderDocument): FormDraft {
  const fields: FieldDefinition[] = doc.fields
    .filter((f) => f.type !== "step")
    .map((f) => {
      const legacyType = mapBuilderTypeToLegacyType(f.type);
      const out: FieldDefinition = {
        key: f.key,
        type: legacyType,
        required: f.required,
        webOnly: f.webOnly,
        pasteAllowed: legacyType === "attachment" || legacyType === "group" || f.webOnly ? false : Boolean(f.pasteAllowed),
        label: { ...f.label },
      };
      if (f.help && Object.keys(f.help).length) out.help = { ...f.help };
      if (f.visibleWhen) out.visibleWhen = { ...f.visibleWhen };
      if (legacyType === "attachment") {
        out.acceptedMediaTypes = [...(f.acceptedMediaTypes ?? MEDIA_TYPES)];
        out.maxBytes = f.maxBytes ?? MAX_ATTACHMENT_BYTES;
      }
      if (legacyType === "select") {
        out.options = (f.options ?? [{ value: "default", label: L("默认", "Default", "既定", "Predeterminado") }]).map(
          (o): FieldOption => ({ value: o.value, label: { ...o.label } }),
        );
      }
      if (legacyType === "group") {
        out.minItems = f.minItems;
        out.maxItems = f.maxItems;
        out.fields = (f.children ?? []).map((c) => {
          const ct = mapBuilderTypeToLegacyType(c.type);
          const child: FieldDefinition = {
            key: c.key,
            type: ct === "group" ? "text" : ct,
            required: c.required,
            webOnly: c.webOnly,
            label: { ...c.label },
          };
          if (c.help && Object.keys(c.help).length) child.help = { ...c.help };
          if (child.type === "attachment") {
            child.acceptedMediaTypes = [...(c.acceptedMediaTypes ?? MEDIA_TYPES)];
            child.maxBytes = c.maxBytes ?? MAX_ATTACHMENT_BYTES;
            child.pasteAllowed = false;
          }
          if (child.type === "select") {
            child.options = (c.options ?? []).map((o) => ({ value: o.value, label: { ...o.label } }));
          }
          return child;
        });
      }
      return out;
    });

  const rules: RuleDefinition[] = [...(doc.legacyRules ?? [])];
  for (const reqRule of doc.requirementRules) {
    if (
      reqRule.condition.op === "equals" &&
      reqRule.condition.fieldPath &&
      (typeof reqRule.condition.value === "string" ||
        typeof reqRule.condition.value === "number" ||
        typeof reqRule.condition.value === "boolean")
    ) {
      rules.push({
        op: "requiredWhen",
        keys: [reqRule.targetPath],
        code: "CONDITIONALLY_REQUIRED",
        when: { key: reqRule.condition.fieldPath, equals: reqRule.condition.value },
      });
    }
  }

  return {
    slug: doc.slug,
    template: doc.templateId,
    visibility: doc.visibility === "public" || doc.visibility === "unlisted_link" ? "public" : "private",
    auth: doc.intakeConfig?.allowAnonymous ? "anonymous" : "organization",
    defaultLanguage: doc.defaultLocale,
    languages: [...doc.supportedLocales],
    title: { ...doc.title },
    recipient: { ...(doc.intakeConfig?.recipientOrg ?? doc.recipient) },
    purpose: { ...doc.purpose },
    retentionDays: doc.intakeConfig?.retentionDays ?? 180,
    allowManualReview: Boolean(doc.allowManualReview),
    ...(doc.manualReviewFieldKey ? { manualReviewFieldKey: doc.manualReviewFieldKey } : {}),
    capabilities: doc.intakeConfig?.channels ?? { web: true, mcp: true, a2a: true },
    allowedApplicants: [...(doc.allowedApplicants ?? [])],
    reviewGroup: {
      defaultReviewerId: doc.intakeConfig?.defaultReviewerId ?? null,
      specialistId: doc.intakeConfig?.specialistId ?? null,
    },
    fields,
    rules,
  };
}

/** Converts an existing FormDraft (including relocationTemplate) into a BuilderDocument. */
export function formDraftToBuilderDoc(draft: FormDraft, templateId?: string): BuilderDocument {
  const fields: BuilderFieldSpec[] = draft.fields.map((f) => ({
    key: f.key,
    type: f.type,
    label: { ...f.label },
    ...(f.help ? { help: { ...f.help } } : {}),
    required: f.required,
    webOnly: f.webOnly,
    pasteAllowed: f.pasteAllowed,
    aiAssistAllowed: !f.webOnly && f.type !== "attachment",
    sensitivity: f.key.toLowerCase().includes("address") ? "address" : "none",
    sectionId: "sec_main",
    ...(f.visibleWhen ? { visibleWhen: { ...f.visibleWhen } } : {}),
    ...(f.options ? { options: f.options.map((o) => ({ value: o.value, label: { ...o.label } })) } : {}),
    ...(f.acceptedMediaTypes ? { acceptedMediaTypes: [...f.acceptedMediaTypes] } : {}),
    ...(f.maxBytes !== undefined ? { maxBytes: f.maxBytes } : {}),
    ...(f.minItems !== undefined ? { minItems: f.minItems } : {}),
    ...(f.maxItems !== undefined ? { maxItems: f.maxItems } : {}),
    ...(f.fields
      ? {
          children: f.fields.map((c) => ({
            key: c.key,
            type: c.type,
            label: { ...c.label },
            ...(c.help ? { help: { ...c.help } } : {}),
            required: c.required,
            webOnly: c.webOnly,
            aiAssistAllowed: !c.webOnly && c.type !== "attachment",
            sensitivity: "none",
            ...(c.options ? { options: c.options.map((o) => ({ value: o.value, label: { ...o.label } })) } : {}),
            ...(c.acceptedMediaTypes ? { acceptedMediaTypes: [...c.acceptedMediaTypes] } : {}),
            ...(c.maxBytes !== undefined ? { maxBytes: c.maxBytes } : {}),
          })),
        }
      : {}),
  }));

  const visibilityRules: BuilderVisibilityRule[] = fields
    .filter((f) => f.visibleWhen)
    .map((f, idx) => ({
      ruleId: `vis_${idx + 1}_${f.key}`,
      targetPath: f.key,
      condition: { op: "equals", fieldPath: f.visibleWhen!.key, value: f.visibleWhen!.equals },
    }));

  const requirementRules: BuilderRequirementRule[] = (draft.rules ?? [])
    .filter((r) => r.op === "requiredWhen" && r.when && r.keys[0])
    .map((r, idx) => ({
      ruleId: `req_${idx + 1}_${r.keys[0]}`,
      targetPath: r.keys[0]!,
      condition: { op: "equals", fieldPath: r.when!.key, value: r.when!.equals },
    }));

  const attachmentRequirements: BuilderAttachmentRequirement[] = fields
    .filter((f) => f.type === "attachment" || f.type === "file" || f.type === "image")
    .map((f, idx) => ({
      requirementId: `att_${idx + 1}_${f.key}`,
      fieldPath: f.key,
      label: { ...f.label },
      acceptedMediaTypes: [...(f.acceptedMediaTypes ?? MEDIA_TYPES)],
      maxBytes: f.maxBytes ?? MAX_ATTACHMENT_BYTES,
      required: f.required,
    }));

  return {
    schemaVersion: "1.0.0",
    templateId: templateId ?? `tpl_${draft.slug}`,
    slug: draft.slug,
    version: "1.0.0",
    title: { ...draft.title },
    description: { ...draft.purpose },
    recipient: { ...draft.recipient },
    purpose: { ...draft.purpose },
    jurisdiction: "GLOBAL",
    category: draft.template === "relocation" ? "hr" : "general",
    applicableYear: 2026,
    sourceLocale: draft.defaultLanguage,
    defaultLocale: draft.defaultLanguage,
    supportedLocales: [...draft.languages],
    visibility: draft.visibility === "public" ? "organization" : "private",
    lifecycleStatus: "DRAFT",
    license: defaultOpenLicense("Organization Author"),
    sections: [
      {
        sectionId: "sec_main",
        stepIndex: 0,
        title: L("表单内容", "Form fields", "フォーム項目", "Campos del formulario"),
        fieldKeys: fields.map((f) => f.key),
      },
    ],
    fields,
    visibilityRules,
    requirementRules,
    validationRules: [],
    attachmentRequirements,
    legacyRules: structuredClone(draft.rules ?? []),
    allowManualReview: draft.allowManualReview,
    manualReviewFieldKey: draft.manualReviewFieldKey,
    allowedApplicants: [...draft.allowedApplicants],
    intakeConfig: {
      recipientOrg: { ...draft.recipient },
      intakeNotice: { ...draft.purpose },
      eligibleAudience: L("本机构成员", "Organization members", "組織メンバー", "Miembros de la organización"),
      authRequirement: draft.auth === "anonymous" ? "anonymous" : "organization",
      allowAnonymous: draft.auth === "anonymous",
      materialChecklist: attachmentRequirements.map((a) => ({ ...a.label })),
      allowCorrections: true,
      confirmationNotice: L("请核对全部内容后由本人确认提交。", "Verify all details and confirm submission personally.", "内容を確認の上、ご本人にて送信を確定してください。", "Verifica los datos y confirma el envío personalmente."),
      privacyNotice: L("提交资料仅用于本次申请审核。", "Submitted data is used solely for reviewing this application.", "提出資料は本申請の確認のみに使用されます。", "Los datos enviados se usan solo para revisar esta solicitud."),
      retentionDays: draft.retentionDays ?? 180,
      notificationChannels: ["in_app"],
      defaultReviewerId: draft.reviewGroup.defaultReviewerId,
      specialistId: draft.reviewGroup.specialistId,
      supportedLocales: [...draft.languages],
      channels: { ...draft.capabilities },
    },
  };
}

export function relocationBuilderTemplate(): BuilderDocument {
  return formDraftToBuilderDoc(relocationTemplate(), "tpl_relocation_base");
}

export function pickBuilderLabel(text: LocalizedText | undefined, locale: Locale, fallback: Locale = DEFAULT_LOCALE): string {
  return pickText(text, locale, fallback);
}
