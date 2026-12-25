import type { StaffFormInfo } from "./staff-form-info.ts";
/**
 * Shared repository port types for G03 (D1 persistence and applicant/review API).
 * Designed to stay lightweight and adaptable when G00/G01/G02 merge shared packages.
 */

export type Channel = "WEB" | "MCP" | "A2A" | "JOB";

export type CaseStatus =
  | "DRAFT"
  | "AWAITING_CONFIRMATION"
  | "SUBMITTED"
  | "NEEDS_INFO"
  | "ACCEPTED"
  | "WITHDRAWN";

export type ManualReviewReason = "alternativeUnavailable" | null;

export type ScalarFieldValue = string | number | boolean | null;
export type GroupItemValue = Record<string, ScalarFieldValue>;
export type FieldValue = ScalarFieldValue | GroupItemValue[];

export type FieldsMap = Record<string, FieldValue>;

export interface TenantContext {
  tenantId: string;
  actorId: string;
  channel: Channel;
  clientId: string;
  requestId: string;
  /** Optional field-level allowlist from an OAuth agent grant. */
  allowedFields?: readonly string[];
  /** Optional OAuth scopes granted to an agent token. */
  scopes?: readonly string[];
  /** Base HTTPS origin used to construct confirmationUrl (e.g. https://forms.example.org). */
  origin?: string;
}

export interface FormFieldDef {
  key: string;
  label: string;
  type: "text" | "date" | "number" | "boolean" | "select" | "textarea" | "attachment" | "group";
  required: boolean;
  webOnly: boolean;
  help?: string;
  pasteAllowed?: boolean;
  acceptedMediaTypes?: string[];
  maxBytes?: number;
  visibleWhen?: { key: string; equals: string | number | boolean };
  options?: Array<{ value: string; label: string }>;
  minItems?: number;
  maxItems?: number;
  fields?: FormFieldDef[];
}

export interface FormRuleDef {
  op:
    | "dateOrder"
    | "allowedEvidence"
    | "matchingDocumentNumber"
    | "allPartiesSigned"
    | "required"
    | "format"
    | "length"
    | "numericRange"
    | "pattern"
    | "compare"
    | "requiredWhen"
    | "attachmentMatchesField";
  keys: string[];
  code: string;
  accepts?: Array<"signedPage" | "electronicCompletion">;
  format?: "email" | "phone" | "idNumber";
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  pattern?: string;
  compare?: "eq" | "neq" | "lt" | "lte" | "gt" | "gte";
  when?: { key: string; equals: string | number | boolean };
}

export interface FormManifest {
  slug: string;
  formVersion: number;
  title: string;
  recipient: string;
  purpose: string;
  languages: string[];
  defaultLanguage: string;
  auth: string;
  allowManualReview?: boolean;
  manualReviewFieldKey?: string;
  capabilities: { web: boolean; mcp: boolean; a2a: boolean };
  rules?: FormRuleDef[];
  fields: FormFieldDef[];
}

export interface AttachmentView {
  key: string;
  attachmentId: string;
  fileName: string;
}

export interface ReceiptView {
  receiptId: string;
  version: number;
  submittedAt: string;
}

export interface CorrectionView {
  correctionId: string;
  keys: string[];
  reason: string;
}

export interface ConfirmationView {
  caseId: string;
  version: number;
  status: "AWAITING_CONFIRMATION";
  confirmationUrl: string;
  expiresAt: string;
}

export interface CaseSummaryView {
  caseId: string;
  formVersion: number;
  version: number;
  status: CaseStatus;
  updatedAt: string;
}

export interface CaseView extends CaseSummaryView {
  fields: FieldsMap;
  attachments: AttachmentView[];
  receipts: ReceiptView[];
  correction?: CorrectionView;
  confirmation?: ConfirmationView;
  manualReviewReason?: ManualReviewReason;
  manifest?: FormManifest;
}

export interface PrecheckIssue {
  key?: string;
  code: string;
  severity: "BLOCKING" | "WARNING";
  message: string;
  suggestion: string;
}

export interface PrecheckView {
  precheckId: string;
  version: number;
  passed: boolean;
  issues: PrecheckIssue[];
}

export interface UploadMetadata {
  attachmentId: string;
  fieldKey: string;
  objectKey: string;
  filename: string;
  mediaType: "application/pdf" | "image/jpeg" | "image/png";
  sizeBytes: number;
  state: "QUARANTINED" | "READY" | "REJECTED" | "PURGE_PENDING";
  sha256?: string | null;
  extracted?: Record<string, unknown>;
}

export interface ReviewerSubmissionSummary {
  tenantId: string;
  reviewerId: string;
  formId: string;
  caseId: string;
  version: number;
  receiptId: string;
  submittedAt: string;
  reviewStatus: CaseStatus;
}

export interface ReviewerSubmissionDetail extends ReviewerSubmissionSummary {
  snapshot: Record<string, unknown>;
  /** Form slug and localized label catalog of the locked form version (reviewer console i18n). */
  slug?: string;
  form?: StaffFormInfo;
  attachments: AttachmentView[];
  /** The currently open (or escalated) correction; unchanged for backward compatibility. */
  correction?: CorrectionView & { state: string; specialistId?: string | null };
  /** Round 24: every correction of the case, open and closed, oldest first. */
  corrections: ReviewerCorrectionHistoryItem[];
}

export interface ReviewerCorrectionHistoryItem extends CorrectionView {
  sourceVersion: number;
  state: string;
  reviewerId: string;
  specialistId?: string | null;
  createdAt: string;
  escalatedAt?: string;
  closedAt?: string;
  closureKind?: string;
  resolutionNote?: string;
}

export interface OutboxRecord {
  tenantId: string;
  eventId: string;
  caseId: string;
  version: number;
  kind: string;
  audience: string;
  state: "PENDING" | "LEASED" | "QUEUED" | "SENDING" | "SENT" | "DEAD";
  attemptCount: number;
  nextAttemptAt: number;
  leaseId: string | null;
  leaseUntil: number | null;
  payload: Record<string, unknown>;
}

export interface PrecheckContext {
  manifest: FormManifest;
  fields: FieldsMap;
  attachments: Record<string, UploadMetadata>;
  manualReviewReason: ManualReviewReason;
  correctionOriginals: Record<string, unknown> | null;
  language?: string;
}

export type PrecheckEvaluator = (ctx: PrecheckContext) => PrecheckIssue[];

export class RepositoryError extends Error {
  readonly code: string;
  readonly status: number;
  readonly key?: string;

  constructor(code: string, status: number, message: string, key?: string) {
    super(message);
    this.name = "RepositoryError";
    this.code = code;
    this.status = status;
    this.key = key;
  }
}
