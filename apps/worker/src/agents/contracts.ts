// Shared agent-layer types and ports for G06 (aligned with contracts/openapi.yaml & docs/engineering/integration.md).
// Downstream wiring: G02 supplies VerifiedDomainRegistry + OAuthDelegationHook; G03 supplies AgentCaseService.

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
  visibleWhen?: VisibleWhen;
  acceptedMediaTypes?: ("application/pdf" | "image/jpeg" | "image/png")[];
  maxBytes?: number;
  pasteAllowed?: boolean;
  options?: FieldOption[];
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
  locale: Locale;
  requestId: string;
}

export interface AuthRequirement {
  channel: AgentChannel;
  requiredScopes: readonly OAuthScope[];
  formSlug?: string;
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

export interface WebFallbackGuide {
  mode: "web_fallback";
  formUrl: string;
  reason: string;
  message: string;
  pasteAllowedFields: { key: string; label: string; type: FieldType }[];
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

export function buildWebFallback(
  formUrl: string,
  reason: string,
  locale: Locale,
  manifest?: Manifest,
): WebFallbackGuide {
  const messages: Record<Locale, string> = {
    "zh-CN": "当前通道不可用或需要本人网页操作，请打开原始表单网页继续办理。",
    en: "This channel is unavailable or requires browser action. Open the original form link in your browser to continue.",
    ja: "このチャネルは利用できないか、本人によるブラウザ操作が必要です。元のフォームURLをブラウザで開いて続行してください。",
    es: "Este canal no está disponible o requiere acción en el navegador. Abre el enlace original del formulario para continuar.",
  };

  // Never include attachments, webOnly fields, tokens, or identities in paste-allowed fallback.
  const pasteAllowedFields = (manifest?.fields ?? [])
    .filter((f) => f.pasteAllowed === true && !f.webOnly && f.type !== "attachment")
    .map((f) => ({ key: f.key, label: f.label, type: f.type }));

  return {
    mode: "web_fallback",
    formUrl,
    reason,
    message: messages[locale],
    pasteAllowedFields,
  };
}
