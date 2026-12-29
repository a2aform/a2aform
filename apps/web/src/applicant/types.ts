import type { SupportedLocale } from "../i18n";
import type { UiCaseStatus } from "../ui";

export type FieldType = "text" | "date" | "number" | "boolean" | "select" | "textarea" | "attachment" | "group";

export interface FieldOption {
  value: string;
  label: string;
}

export interface VisibleWhenRule {
  key: string;
  equals: string | number | boolean;
}

export interface Field {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  webOnly: boolean;
  help?: string;
  visibleWhen?: VisibleWhenRule;
  acceptedMediaTypes?: Array<"application/pdf" | "image/jpeg" | "image/png">;
  maxBytes?: number;
  pasteAllowed?: boolean;
  options?: FieldOption[];
  minItems?: number;
  maxItems?: number;
  fields?: Field[];
}

export interface FormRule {
  op: "dateOrder" | "allowedEvidence" | "matchingDocumentNumber" | "allPartiesSigned";
  keys: string[];
  code: string;
  accepts?: Array<"signedPage" | "electronicCompletion">;
}

export interface Manifest {
  slug: string;
  formVersion: number;
  title: string;
  recipient: string;
  purpose: string;
  languages: string[];
  defaultLanguage: string;
  auth: string;
  rules?: FormRule[];
  allowManualReview?: boolean;
  manualReviewFieldKey?: string;
  paused?: boolean;
  visibility?: string;
  isPrivate?: boolean;
  verifiedDomain?: string;
  capabilities: {
    web: boolean;
    mcp: boolean;
    a2a: boolean;
  };
  fields: Field[];
}

export interface ManifestResponse {
  manifest: Manifest;
  contentLanguage: SupportedLocale;
}

export type ScalarFieldValue = string | number | boolean | null;
export type GroupItemValue = Record<string, ScalarFieldValue>;
export type FieldValue = ScalarFieldValue | GroupItemValue[];
export type FieldsMap = Record<string, FieldValue>;
export type ManualReviewReason = "alternativeUnavailable" | null;

export interface Attachment {
  key: string;
  attachmentId: string;
  fileName: string;
  mediaType?: string;
  sizeBytes?: number;
  detectedNumber?: string;
  evidenceKind?: "signedPage" | "electronicCompletion" | "other";
  allPartiesSigned?: boolean;
  previewText?: string;
  rawFile?: File | Blob;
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
  confirmationId: string;
  caseId: string;
  version: number;
  status: "AWAITING_CONFIRMATION";
  confirmationUrl: string;
  expiresAt: string;
  isCorrection?: boolean;
  /** Server state of the confirmation link (OPEN while it can still be confirmed). */
  state?: "OPEN" | "CONSUMED" | "EXPIRED" | "INVALIDATED";
  /** Submission round this confirmation belongs to: 1 = initial, 2+ = correction. */
  round?: number;
  changedAttachments?: Array<{
    key: string;
    oldFileName?: string;
    newFileName: string;
  }>;
}

export interface PrecheckIssue {
  key?: string;
  code: string;
  severity: "BLOCKING" | "WARNING";
  message: string;
  suggestion: string;
}

export interface Precheck {
  precheckId: string;
  version: number;
  passed: boolean;
  issues: PrecheckIssue[];
}

export interface CaseSummary {
  caseId: string;
  formVersion: number;
  version: number;
  status: UiCaseStatus;
  updatedAt: string;
}

export interface Case extends CaseSummary {
  fields: FieldsMap;
  attachments: Attachment[];
  receipts: Receipt[];
  correction?: Correction;
  confirmation?: Confirmation;
  manualReviewReason?: ManualReviewReason;
  manifest?: Manifest;
}

export interface ApplicantSession {
  signedIn: boolean;
  /** ANONYMOUS for isolated anonymous browser sessions (AF-042). */
  kind?: "USER" | "ANONYMOUS";
  userId?: string;
  displayName?: string;
  organization?: string;
  email?: string;
}

export interface AgentGrant {
  grantId: string;
  agentName: string;
  organization: string;
  allowedFields: string[];
  allowedAttachments: string[];
  excludedWebOnly: string[];
  /**
   * OAuth scopes of the grant. Absent when the source does not report scopes (mock client);
   * the UI then keeps the full-grant labels.
   */
  scopes?: string[];
  expiresAt: string;
  revoked: boolean;
}

export interface ApiErrorShape {
  status: number;
  code: string;
  message: string;
  requestId: string;
  key?: string;
  serverCase?: Case;
}

export class ApplicantApiError extends Error implements ApiErrorShape {
  status: number;
  code: string;
  requestId: string;
  key?: string;
  serverCase?: Case;

  constructor(shape: ApiErrorShape) {
    super(shape.message);
    this.name = "ApplicantApiError";
    this.status = shape.status;
    this.code = shape.code;
    this.requestId = shape.requestId;
    this.key = shape.key;
    this.serverCase = shape.serverCase;
  }
}

export interface UploadFileInput {
  name: string;
  size: number;
  type: string;
  previewText?: string;
  detectedNumber?: string;
  evidenceKind?: "signedPage" | "electronicCompletion" | "other";
  allPartiesSigned?: boolean;
  rawFile?: File | Blob;
}

export interface ApplicantClient {
  readonly isFixture: boolean;
  getManifest(slug: string, locale: string, lockedVersion?: number): Promise<ManifestResponse>;
  getSession(): Promise<ApplicantSession>;
  signIn(): Promise<ApplicantSession>;
  signOut(): Promise<ApplicantSession>;
  listMyCases(slug: string, locale: string): Promise<CaseSummary[]>;
  getCase(caseId: string, locale: string): Promise<Case>;
  createCase(
    slug: string,
    formVersion: number,
    idempotencyKey: string,
    locale: string
  ): Promise<Case>;
  patchCase(
    caseId: string,
    version: number,
    patch: { fields?: FieldsMap; manualReviewReason?: ManualReviewReason },
    locale: string
  ): Promise<Case>;
  uploadAttachment(
    caseId: string,
    version: number,
    key: string,
    file: UploadFileInput,
    idempotencyKey: string,
    locale: string
  ): Promise<Case>;
  deleteAttachment?(
    caseId: string,
    version: number,
    key: string,
    idempotencyKey: string,
    locale: string
  ): Promise<Case>;
  precheckCase(caseId: string, locale: string): Promise<Precheck>;
  requestConfirmation(
    caseId: string,
    version: number,
    precheckId: string,
    idempotencyKey: string,
    locale: string
  ): Promise<Confirmation>;
  getConfirmation(
    confirmationId: string,
    locale: string
  ): Promise<{ confirmation: Confirmation; caseData: Case; manifest: Manifest }>;
  approveConfirmation(
    confirmationId: string,
    version: number,
    idempotencyKey: string,
    locale: string
  ): Promise<Case>;
  withdrawCase(
    caseId: string,
    version: number,
    idempotencyKey: string,
    locale: string
  ): Promise<Case>;
  listGrants(): Promise<AgentGrant[]>;
  revokeGrant(grantId: string): Promise<AgentGrant[]>;
  // Optional fixture-only helpers for local demonstration & testing
  simulateRequestCorrection?(
    caseId: string,
    keys: string[],
    reason: string,
    locale: string
  ): Promise<Case>;
  simulateAccept?(caseId: string, locale: string): Promise<Case>;
}
