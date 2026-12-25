// Shared agent-layer types and ports for G06 (aligned with contracts/openapi.yaml,
// packages/contracts/src/catalog.ts, and docs/engineering/integration.md).
// Downstream wiring: G02 supplies VerifiedDomainRegistry + OAuthDelegationHook;
// G03 supplies AgentCaseService + AgentCatalogService; G01 supplies AgentSimulationService.

import type {
  CatalogAllowedAction,
  CatalogEntryKind,
  CatalogResourceItem,
  CatalogSearchQuery,
  CatalogSearchResponse,
  FormDefinitionSpec,
  LocalizedText,
  SensitiveFieldCategory,
  SimulationMode,
  SimulationResult,
  SimulationScenario,
  SimulationSession,
  TemplateLicense,
  UnifiedValidationIssue,
} from "../../../../packages/contracts/src/catalog.ts";

export const A2A_FORM_EXTENSION_NAMESPACE = "a2a-form" as const;
export const A2A_FORM_EXTENSION_VERSION = "1.0" as const;
export const A2A_FORM_EXTENSION_URI = "https://a2aform.org/extensions/a2a-form/v1" as const;

export interface A2AFormExtensionMeta {
  namespace: typeof A2A_FORM_EXTENSION_NAMESPACE;
  version: typeof A2A_FORM_EXTENSION_VERSION;
}

export const DISCOVERY_RESOURCE_TYPES = [
  "public_index",
  "guide",
  "template_detail",
  "downloadable_template",
  "simulation",
  "official_form",
  "existing_case",
  "correction_request",
] as const;
export type DiscoveryResourceType = (typeof DISCOVERY_RESOURCE_TYPES)[number];

export type AgentExecutionMode = "deterministic-simulator" | "live-llm";

export type Locale = "zh-CN" | "en" | "ja" | "es";

export const SUPPORTED_LOCALES: readonly Locale[] = ["zh-CN", "en", "ja", "es"] as const;

export type CaseStatus =
  | "DRAFT"
  | "AWAITING_CONFIRMATION"
  | "SUBMITTED"
  | "NEEDS_INFO"
  | "ACCEPTED"
  | "WITHDRAWN";

export type OAuthScope =
  | "form.read"
  | "case.read"
  | "case.write"
  | "attachment.write"
  | "case.check"
  | "confirmation.request";

export type AgentChannel = "mcp" | "a2a";

export type FieldType = "text" | "date" | "number" | "boolean" | "select" | "textarea" | "attachment" | "group";

export interface FieldOption {
  value: string;
  label: string;
}

export interface VisibleWhen {
  key: string;
  equals: string | number | boolean;
}

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  webOnly: boolean;
  help?: string;
  placeholder?: string;
  visibleWhen?: VisibleWhen;
  acceptedMediaTypes?: ("application/pdf" | "image/jpeg" | "image/png")[];
  maxBytes?: number;
  pasteAllowed?: boolean;
  aiAssistAllowed?: boolean;
  sensitivity?: SensitiveFieldCategory;
  options?: FieldOption[];
  minItems?: number;
  maxItems?: number;
  fields?: FieldDef[];
}

export interface FormRule {
  op: "dateOrder" | "allowedEvidence" | "matchingDocumentNumber" | "allPartiesSigned";
  keys: string[];
  code: string;
  accepts?: ("signedPage" | "electronicCompletion")[];
}

export interface Capabilities {
  web: boolean;
  mcp: boolean;
  a2a: boolean;
}

export interface Manifest {
  slug: string;
  formVersion: number;
  title: string;
  recipient: string;
  purpose: string;
  languages: Locale[];
  defaultLanguage: Locale;
  auth: string;
  allowManualReview?: boolean;
  capabilities: Capabilities;
  fields: FieldDef[];
  rules?: FormRule[];
}

export interface AttachmentRef {
  key: string;
  attachmentId: string;
  fileName: string;
}

export interface Receipt {
  receiptId: string;
  version: number;
  submittedAt: string;
}

export interface Correction {
  correctionId: string;
  keys: string[];
  reason: string;
}

export interface Confirmation {
  caseId: string;
  version: number;
  status: "AWAITING_CONFIRMATION";
  confirmationUrl: string;
  expiresAt: string;
}

export interface PrecheckIssue {
  key?: string;
  code: string;
  severity: "BLOCKING" | "WARNING";
  message: string;
  suggestion: string;
}

export interface PrecheckResult {
  precheckId: string;
  version: number;
  passed: boolean;
  issues: PrecheckIssue[];
}

export interface CaseSummary {
  caseId: string;
  formVersion: number;
  version: number;
  status: CaseStatus;
  updatedAt: string;
}

export type ScalarFieldValue = string | number | boolean | null;
/** One item of a repeated group answer: child key -> scalar value. */
export type GroupItemValue = Record<string, ScalarFieldValue>;
/** Repeated group answers are arrays of items (slice 1+). */
export type FieldValue = ScalarFieldValue | GroupItemValue[];

export interface CaseRecord extends CaseSummary {
  fields: Record<string, FieldValue>;
  attachments: AttachmentRef[];
  receipts: Receipt[];
  correction?: Correction;
  confirmation?: Confirmation;
  manifest?: Manifest;
}

export interface ApiErrorBody {
  code: string;
  message: string;
  requestId: string;
  key?: string;
}

export class AgentError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string;
  readonly key?: string;

  constructor(
    status: number,
    code: string,
    message: string,
    requestId = "req_agent",
    key?: string,
  ) {
    super(message);
    this.name = "AgentError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.key = key;
  }

  toBody(): ApiErrorBody {
    const body: ApiErrorBody = {
      code: this.code,
      message: this.message,
      requestId: this.requestId,
    };
    if (this.key) body.key = this.key;
    return body;
  }
}

export interface VerifiedTenantOrigin {
  tenantId: string;
  origin: string; // e.g. "https://forms.example.org"
  displayName: string;
  authConfigured: boolean;
  authorizationServer: string;
  mcpEnabled: boolean;
  a2aEnabled: boolean;
}

/**
 * Port to be supplied by G02 (Verified Domain Table / self-hosted instance config).
 */
export interface VerifiedDomainRegistry {
  resolveOrigin(origin: string): VerifiedTenantOrigin | null;
  /**
   * Optional: true when formOrigin is a verified ACTIVE domain of the tenant that serves
   * requestOrigin (the origin the MCP/A2A request actually arrived on). Used to accept
   * formUrl values on another verified domain of the same tenant. When absent, only the
   * request's own origin is accepted for formUrl.
   */
  isFormOriginBoundToRequestTenant?(
    formOrigin: string,
    requestOrigin: string,
    requestTenantId: string,
  ): boolean | Promise<boolean>;
}

export interface AgentPrincipalContext {
  tenantId: string;
  origin: string;
  principalId: string | null; // null only for anonymous public manifest discovery
  channel: AgentChannel | "web";
  clientId: string | null;
  grantId: string | null;
  scopes: readonly OAuthScope[];
  allowedFormSlugs: readonly string[]; // empty => none; "*" => all authorized forms in tenant
  allowedFieldKeys?: readonly string[]; // optional field-level grant restriction
  allowedCaseIds?: readonly string[]; // optional case-level grant binding
  audience?: string;
  resource?: string;
  expiresAt?: string;
  locale: Locale;
  requestId: string;
}

export interface AuthRequirement {
  channel: AgentChannel;
  requiredScopes: readonly OAuthScope[];
  formSlug?: string;
  caseId?: string;
  allowAnonymous?: boolean;
}

/**
 * Port to be supplied by G02 (OAuth delegated authorization & revocation check).
 */
export interface OAuthDelegationHook {
  resolveAgentPrincipal(
    request: Request,
    tenant: VerifiedTenantOrigin,
    requirement: AuthRequirement,
  ): Promise<AgentPrincipalContext>;
}

export interface AttachmentUploadPayload {
  fileName: string;
  mediaType: string;
  bytes: Uint8Array;
  /** Optional mock metadata for deterministic local testing only. */
  testMetadata?: {
    documentNumber?: string;
    evidenceType?: "signedPage" | "electronicCompletion" | "other";
    allPartiesSigned?: boolean;
    extractedText?: string;
  };
}

/**
 * Port to be supplied by G03 (Case application service).
 * Intentionally omits approveAndSubmit, requestCorrection, acceptCase, withdrawCase,
 * and manualReviewReason so agents can never bypass applicant browser confirmation.
 */
export interface AgentCaseService {
  getManifest(
    ctx: AgentPrincipalContext,
    slug: string,
    locale: Locale,
  ): Promise<{ manifest: Manifest; locale: Locale; isPrivate: boolean }>;

  listMyCases(
    ctx: AgentPrincipalContext,
    slug: string,
    cursor?: string,
  ): Promise<{ items: CaseSummary[]; nextCursor?: string }>;

  getCase(
    ctx: AgentPrincipalContext,
    caseId: string,
    locale: Locale,
  ): Promise<{ record: CaseRecord; locale: Locale }>;

  createCase(
    ctx: AgentPrincipalContext,
    slug: string,
    formVersion: number,
    idempotencyKey: string,
  ): Promise<CaseRecord>;

  patchCase(
    ctx: AgentPrincipalContext,
    caseId: string,
    version: number,
    fields: Record<string, FieldValue>,
    idempotencyKey: string,
  ): Promise<CaseRecord>;

  uploadAttachment(
    ctx: AgentPrincipalContext,
    caseId: string,
    version: number,
    key: string,
    file: AttachmentUploadPayload,
    idempotencyKey: string,
  ): Promise<CaseRecord>;

  precheckCase(
    ctx: AgentPrincipalContext,
    caseId: string,
    version: number,
    locale: Locale,
    idempotencyKey: string,
  ): Promise<{ precheck: PrecheckResult; locale: Locale }>;

  requestConfirmation(
    ctx: AgentPrincipalContext,
    caseId: string,
    version: number,
    precheckId: string,
    idempotencyKey: string,
  ): Promise<Confirmation>;
}

/**
 * Read-only Catalog port for global form search & template inspection (wired by G03/G00-B).
 */
export interface AgentCatalogService {
  searchCatalog(query?: CatalogSearchQuery, locale?: Locale): Promise<CatalogSearchResponse>;
  getCatalogItem(id: string): Promise<CatalogResourceItem | null>;
  getTemplateDefinition(id: string): Promise<FormDefinitionSpec | null>;
}

/**
 * Isolated practice simulation port (wired by G01/G00-B).
 * Strictly zero formal side effects — never creates cases, receipts, uploads, or notifications.
 */
export interface AgentSimulationService {
  listScenarios(): Promise<readonly SimulationScenario[]>;
  getScenario(scenarioId: string): Promise<SimulationScenario | null>;
  startSimulation(params: {
    scenarioId: string;
    mode?: SimulationMode;
    locale?: Locale;
    loadTypicalErrors?: boolean;
  }): Promise<{
    session: SimulationSession;
    scenario: SimulationScenario;
    initialResult: SimulationResult;
    executionMode: AgentExecutionMode;
    formalSideEffectsCount: 0;
  }>;
  validateSimulation(params: {
    sessionId: string;
    valuesPatch?: Record<string, unknown>;
    locale?: Locale;
  }): Promise<{
    session: SimulationSession;
    result: SimulationResult;
    unresolvedPaths: string[];
    preservedValidFields: string[];
    executionMode: AgentExecutionMode;
    formalSideEffectsCount: 0;
  }>;
  finishSimulation(params: {
    sessionId: string;
    clearAnswers?: boolean;
    locale?: Locale;
  }): Promise<{
    session: SimulationSession;
    result: SimulationResult;
    cleared: boolean;
    officialSubmissionCreated: false;
    formalSideEffectsCount: 0;
    sourceUrl?: string;
    executionMode: AgentExecutionMode;
  }>;
  getSimulationSession(sessionId: string): Promise<SimulationSession | null>;
}

export interface UntrustedContentWarning {
  code: "UNTRUSTED_INSTRUCTION_STRIPPED";
  fieldPath: string;
  categories: string[];
}

export interface WebFallbackGuide {
  mode: "web_fallback";
  formUrl: string;
  reason: string;
  message: string;
  pasteAllowedFields: { key: string; label: string; type: FieldType }[];
  copyablePrompt?: string;
}

export interface LinkDiscoveryDocument {
  extension: A2AFormExtensionMeta;
  resourceType: DiscoveryResourceType;
  canonicalUrl: string;
  origin: string;
  slug?: string;
  resourceId?: string;
  title: string;
  description?: string;
  recipient?: string;
  publisher?: string;
  officialAffiliation: boolean;
  sourceUrl?: string;
  license?: TemplateLicense;
  entryKind?: CatalogEntryKind;
  allowedActions: string[];
  forbiddenActions: string[];
  protocols: {
    mcp: {
      enabled: boolean;
      endpoint: string;
      protocolVersions: readonly string[];
    };
    a2a: {
      enabled: boolean;
      endpoint: string;
      agentCardUrl: string;
      protocolVersion: "1.0.1";
    };
    oauthProtectedResource: string;
  };
  authRequired: boolean;
  authHint?: string;
  resumableCases?: CaseSummary[];
  activeCorrection?: {
    caseId: string;
    version: number;
    correctionId: string;
    allowedFieldPaths: string[];
    reason: string;
  };
  webFallback: WebFallbackGuide;
  untrustedDataNotice: string;
  securityWarnings: UntrustedContentWarning[];
  sideEffectsPerformed: 0;
}

export interface FieldExplanation {
  extension: A2AFormExtensionMeta;
  fieldPath: string;
  key: string;
  groupKey?: string;
  itemIndex?: number;
  childKey?: string;
  label: string;
  type: string;
  required: boolean;
  webOnly: boolean;
  pasteAllowed: boolean;
  help?: string;
  options?: FieldOption[];
  acceptedMediaTypes?: string[];
  maxBytes?: number;
  rules: { op: string; code: string; summary: string }[];
  guidance: string;
  untrustedDataNotice: string;
  securityWarnings: UntrustedContentWarning[];
}

export interface FormRequirementsSummary {
  extension: A2AFormExtensionMeta;
  canonicalUrl: string;
  resourceType: DiscoveryResourceType;
  title: string;
  formVersion?: number;
  recipient?: string;
  purpose?: string;
  authRequirement: string;
  requiredFields: {
    key: string;
    label: string;
    type: string;
    webOnly: boolean;
    conditional: boolean;
    minItems?: number;
    maxItems?: number;
  }[];
  requiredDocuments: {
    key: string;
    label: string;
    required: boolean;
    webOnly: boolean;
    acceptedMediaTypes: string[];
    maxBytes: number;
    allowedEvidenceKinds?: string[];
  }[];
  webOnlyNotice?: string;
  capabilities: Capabilities;
  untrustedDataNotice: string;
  securityWarnings: UntrustedContentWarning[];
}

export interface SupportedActionsSummary {
  extension: A2AFormExtensionMeta;
  canonicalUrl: string;
  resourceType: DiscoveryResourceType;
  allowedActions: string[];
  catalogAllowedActions?: CatalogAllowedAction[];
  forbiddenActions: string[];
  canCreateOfficialDraft: boolean;
  canSimulate: boolean;
  canDownloadBlank: boolean;
  canSubmitDirectlyViaAgent: false;
  canAutoContributeViaAgent: false;
  browserConfirmationRequiredForSubmission: true;
  reasons: string[];
}

export interface IntakeReviewReport {
  extension: A2AFormExtensionMeta;
  executionMode: AgentExecutionMode;
  boundaryKind: "formal_application" | "simulation_practice";
  passed: boolean;
  issues: UnifiedValidationIssue[];
  unresolvedPaths: string[];
  preservedValidFields: string[];
  nextStep:
    | "fix_issues"
    | "request_browser_confirmation"
    | "complete_simulation"
    | "open_web_for_webonly";
  intakeMessage: string;
  formalSideEffectsCount?: 0;
}

export function negotiateLocale(acceptLanguage: string | null | undefined, fallback: Locale = "zh-CN"): Locale {
  if (!acceptLanguage) return fallback;
  const parts = acceptLanguage
    .split(",")
    .map((item) => item.split(";")[0]?.trim().toLowerCase() ?? "")
    .filter(Boolean);
  for (const tag of parts) {
    if (tag === "zh-cn" || tag.startsWith("zh")) return "zh-CN";
    if (tag === "en" || tag.startsWith("en-")) return "en";
    if (tag === "ja" || tag.startsWith("ja-")) return "ja";
    if (tag === "es" || tag.startsWith("es-")) return "es";
  }
  return fallback;
}

export function pickLocalizedText(text: string | LocalizedText | undefined, locale: Locale, fallback = ""): string {
  if (!text) return fallback;
  if (typeof text === "string") return text;
  return (
    text[locale] ??
    text["zh-CN"] ??
    text.en ??
    Object.values(text).find((v): v is string => typeof v === "string" && v.length > 0) ??
    fallback
  );
}

export function buildCopyablePrompt(
  resourceUrl: string,
  resourceType: DiscoveryResourceType,
  locale: Locale,
  title?: string,
): string {
  const label = title ? ` (${title})` : "";
  if (resourceType === "simulation") {
    const prompts: Record<Locale, string> = {
      "zh-CN": `请帮我以模拟演练模式练习 ${resourceUrl}${label}。仅使用虚构测试资料，只指出缺项和冲突并等我核实，不要尝试任何真实提交或上传正式材料。`,
      en: `Please help me practice ${resourceUrl}${label} in simulation mode using fictional data only. Point out only missing or conflicting items for my verification and never attempt an official submission.`,
      ja: `${resourceUrl}${label} をシミュレーション練習モードで手伝ってください。架空のテストデータのみを使用し、不足や矛盾点だけを確認用として示し、正式提出は行わないでください。`,
      es: `Ayúdame a practicar ${resourceUrl}${label} en modo de simulación usando solo datos ficticios. Señala únicamente los campos faltantes o en conflicto y nunca intentes un envío oficial.`,
    };
    return prompts[locale];
  }
  if (resourceType === "correction_request") {
    const prompts: Record<Locale, string> = {
      "zh-CN": `请帮我继续办理 ${resourceUrl}${label} 的待补件申请。先查询退回清单并解释每一项错误，保留我已通过的资料，只修改被退回的项目，然后生成本人确认链接交给我审核提交。`,
      en: `Please help me resume my pending correction at ${resourceUrl}${label}. Check the returned paths, explain each issue, keep all valid data untouched, update only the requested items, and give me a browser confirmation URL.`,
      ja: `${resourceUrl}${label} の差し戻し補完を再開してください。差し戻し項目と理由を確認し、正常な項目は保持したまま対象項目のみを更新し、本人確認URLを提示してください。`,
      es: `Ayúdame a continuar la subsanación pendiente en ${resourceUrl}${label}. Revisa los campos devueltos, explica cada error, conserva los datos válidos, actualiza solo lo solicitado y genera el enlace de confirmación en el navegador.`,
    };
    return prompts[locale];
  }
  const prompts: Record<Locale, string> = {
    "zh-CN": `请帮我办理 ${resourceUrl}${label}。先查看我是否已有待补件或草稿，只使用我选择的材料。预检后告诉我还缺什么，最后给我本人确认链接由我在浏览器亲自确认提交。`,
    en: `Please help me with ${resourceUrl}${label}. First check whether I already have a pending correction or draft, use only files I select, run precheck to list what is missing, and hand me the browser confirmation URL so I can review and submit myself.`,
    ja: `${resourceUrl}${label} の手続きを手伝ってください。まず差し戻しや下書きの有無を確認し、私が選んだファイルのみを使用し、事前チェック後に不足項目を伝え、最後は本人確認URLを案内してください。`,
    es: `Ayúdame con ${resourceUrl}${label}. Primero comprueba si ya tengo una subsanación pendiente o un borrador, usa solo los archivos que yo elija, ejecuta la verificación previa y dame el enlace de confirmación en el navegador para enviar personalmente.`,
  };
  return prompts[locale];
}

export function buildWebFallback(
  formUrl: string,
  reason: string,
  locale: Locale,
  manifest?: Manifest,
  resourceType: DiscoveryResourceType = "official_form",
): WebFallbackGuide {
  const messages: Record<Locale, string> = {
    "zh-CN": "当前通道不可用或需要本人网页操作，请打开原始表单网页继续办理。",
    en: "This channel is unavailable or requires browser action. Open the original form link in your browser to continue.",
    ja: "このチャネルは利用できないか、本人によるブラウザ操作が必要です。元のフォームURLをブラウザで開いて続行してください。",
    es: "Este canal no está disponible o requiere acción en el navegador. Abre el enlace original del formulario para continuar.",
  };

  // Never include attachments, webOnly fields, repeated groups, tokens, or identities in paste-allowed fallback.
  const pasteAllowedFields = (manifest?.fields ?? [])
    .filter((f) => f.pasteAllowed === true && !f.webOnly && f.type !== "attachment" && f.type !== "group")
    .map((f) => ({ key: f.key, label: f.label, type: f.type }));

  return {
    mode: "web_fallback",
    formUrl,
    reason,
    message: messages[locale],
    pasteAllowedFields,
    copyablePrompt: buildCopyablePrompt(formUrl, resourceType, locale, manifest?.title),
  };
}
