/**
 * Public A2A Form v0.1 contract types derived from contracts/openapi.yaml,
 * contracts/agent-integration.md, and docs/engineering/integration.md.
 */

export const SUPPORTED_LOCALES = ["zh-CN", "en", "ja", "es"] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "zh-CN";

export const CASE_STATUSES = [
  "DRAFT",
  "AWAITING_CONFIRMATION",
  "SUBMITTED",
  "NEEDS_INFO",
  "ACCEPTED",
  "WITHDRAWN",
] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

export const FIELD_TYPES = [
  "text",
  "date",
  "number",
  "boolean",
  "select",
  "textarea",
  "attachment",
  "group",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const ACCEPTED_MEDIA_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
] as const;
export type AcceptedMediaType = (typeof ACCEPTED_MEDIA_TYPES)[number];

export const MAX_ATTACHMENT_BYTES = 10_485_760;

export type Id = string;
export type Version = number;
export type FieldKey = string;

export interface VisibleWhen {
  key: FieldKey;
  equals: string | number | boolean;
}

export interface FieldOption {
  value: string;
  label: string;
}

export interface BaseField {
  key: FieldKey;
  label: string;
  required: boolean;
  webOnly: boolean;
  help?: string;
  visibleWhen?: VisibleWhen;
  pasteAllowed?: boolean;
  options?: FieldOption[];
  minItems?: number;
  maxItems?: number;
  fields?: Field[];
}

export interface AttachmentField extends BaseField {
  type: "attachment";
  acceptedMediaTypes: AcceptedMediaType[];
  maxBytes: number;
  pasteAllowed?: false;
}

export interface NonAttachmentField extends BaseField {
  type: Exclude<FieldType, "attachment">;
  acceptedMediaTypes?: never;
  maxBytes?: never;
}

export type Field = AttachmentField | NonAttachmentField;

export const FORM_RULE_OPS = [
  "dateOrder",
  "allowedEvidence",
  "matchingDocumentNumber",
  "allPartiesSigned",
  "required",
  "format",
  "length",
  "numericRange",
  "pattern",
  "compare",
  "requiredWhen",
  "attachmentMatchesField",
] as const;
export type FormRuleOp = (typeof FORM_RULE_OPS)[number];

export const EVIDENCE_KINDS = ["signedPage", "electronicCompletion"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export interface FormRule {
  op: FormRuleOp;
  keys: FieldKey[];
  code: string;
  accepts?: EvidenceKind[];
  format?: "email" | "phone" | "idNumber";
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  pattern?: string;
  compare?: "eq" | "neq" | "lt" | "lte" | "gt" | "gte";
  when?: { key: FieldKey; equals: string | number | boolean };
}

export interface FormCapabilities {
  web: boolean;
  mcp: boolean;
  a2a: boolean;
}

export interface Manifest {
  slug: string;
  formVersion: Version;
  title: string;
  recipient: string;
  purpose: string;
  languages: Locale[];
  defaultLanguage: Locale;
  auth: string;
  rules?: FormRule[];
  allowManualReview?: boolean;
  capabilities: FormCapabilities;
  fields: Field[];
}

export type ManualReviewReason = "alternativeUnavailable" | null;
export type FieldValue = string | number | boolean | null;
export type Fields = Record<FieldKey, FieldValue>;

export interface Attachment {
  key: FieldKey;
  attachmentId: Id;
  fileName: string;
}

export interface Receipt {
  receiptId: Id;
  version: Version;
  submittedAt: string;
}

export interface Correction {
  correctionId: Id;
  keys: FieldKey[];
  reason: string;
}

export interface Confirmation {
  caseId: Id;
  version: Version;
  status: "AWAITING_CONFIRMATION";
  confirmationUrl: string;
  expiresAt: string;
}

export interface CaseSummary {
  caseId: Id;
  formVersion: Version;
  version: Version;
  status: CaseStatus;
  updatedAt: string;
}

export interface Case extends CaseSummary {
  fields: Fields;
  attachments: Attachment[];
  receipts: Receipt[];
  correction?: Correction;
  confirmation?: Confirmation;
  manualReviewReason?: ManualReviewReason;
  manifest?: Manifest;
}

export type PrecheckSeverity = "BLOCKING" | "WARNING";

export interface PrecheckIssue {
  key?: FieldKey;
  code: string;
  severity: PrecheckSeverity;
  message: string;
  suggestion: string;
}

export interface Precheck {
  precheckId: Id;
  version: Version;
  passed: boolean;
  issues: PrecheckIssue[];
}

export type StandardErrorCode =
  | "BAD_REQUEST"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "FIELD_NOT_ALLOWED"
  | "SELF_REVIEW_FORBIDDEN"
  | "LICENSE_RESTRICTED"
  | "SIMULATION_ONLY"
  | "NOT_FOUND"
  | "METHOD_NOT_ALLOWED"
  | "VERSION_CONFLICT"
  | "REVISION_CONFLICT"
  | "FORM_VERSION_CONFLICT"
  | "IDEMPOTENCY_CONFLICT"
  | "PRECHECK_REQUIRED"
  | "CONFIRMATION_INVALIDATED"
  | "CONFIRMATION_EXPIRED"
  | "RESOURCE_REVOKED"
  | "CURSOR_EXPIRED"
  | "INVALID_STATE"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "EXCEPTION_NOT_ALLOWED"
  | "VALIDATION_ERROR"
  | "SIGNATURE_INVALID"
  | "DIGEST_MISMATCH"
  | "INCOMPATIBLE_PACKAGE_VERSION"
  | "UNSAFE_OUTBOUND_CONTENT"
  | "RATE_LIMITED"
  | "SERVICE_UNAVAILABLE"
  | "SCANNER_UNAVAILABLE"
  | "NOT_IMPLEMENTED"
  | "INTERNAL_ERROR";

export type ErrorCode = StandardErrorCode | (string & {});

export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
  requestId: Id;
  key?: FieldKey;
}

// --- OpenAPI Operation DTOs ---

export interface ListCasesResponse {
  items: CaseSummary[];
  nextCursor?: string;
}

export interface CreateCaseRequest {
  formVersion: Version;
}

export interface UpdateCaseRequest {
  version: Version;
  fields?: Fields;
  manualReviewReason?: ManualReviewReason;
}

export interface VersionRequest {
  version: Version;
}

export interface RequestConfirmationRequest {
  version: Version;
  precheckId: Id;
}

export interface ApproveConfirmationRequest {
  version: Version;
  approved: true;
}

export interface RequestCorrectionRequest {
  version: Version;
  keys: FieldKey[];
  reason: string;
}

// --- Operational & Extended Route DTOs (docs/engineering/integration.md) ---

export interface HealthzResponse {
  status: "ok";
  coreSha: string;
}

export interface ReadyzResponse {
  status: "ready" | "not_ready";
  checks: {
    db: "ok" | "missing" | "error";
    files: "ok" | "missing";
    assets: "ok" | "missing";
  };
}

export interface StaffInboxItem extends CaseSummary {
  slug: string;
  assignedReviewerId?: Id;
  receiptCount: number;
}

export interface StaffInboxResponse {
  items: StaffInboxItem[];
  nextCursor?: string;
}

export interface StaffAssignRequest {
  reviewerId: Id;
  version: Version;
  reason: string;
}

export interface ResolveExceptionRequest {
  version: Version;
  correctionId: Id;
  note: string;
}
