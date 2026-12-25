/**
 * Pure TypeScript domain types for A2A Form.
 * Zero runtime dependencies; designed to be consumed by G02 (auth), G03 (D1/API),
 * G05 (admin/review), G06 (MCP/A2A), and G08 (QA).
 */

export type CaseStatus =
  | "DRAFT"
  | "AWAITING_CONFIRMATION"
  | "SUBMITTED"
  | "NEEDS_INFO"
  | "ACCEPTED"
  | "WITHDRAWN";

export type ActorChannel = "web" | "agent" | "reviewer" | "specialist";

/**
 * Server-verified actor context supplied by G02.
 * Never accept self-reported subject, tenant, or channel from untrusted callers.
 */
export interface Actor {
  readonly subject: string;
  readonly channel: ActorChannel;
  readonly tenantId?: string;
  readonly allowedFields?: ReadonlySet<string> | readonly string[];
  readonly clientId?: string;
  readonly locale?: string;
  readonly requestId?: string;
}

export type ManualReviewReason = "alternativeUnavailable" | null;

export type CorrectionState = "OPEN" | "ESCALATED" | "CLOSED";

export interface Correction {
  readonly correctionId: string;
  readonly keys: readonly string[];
  readonly reason: string;
  readonly state: CorrectionState;
  readonly specialist: string;
  readonly resolution: string;
}

export interface Receipt {
  readonly receiptId: string;
  readonly caseId: string;
  readonly version: number;
  readonly submittedAt: number;
}

export type IssueSeverity = "BLOCKING" | "WARNING";

export type PrecheckIssueCode =
  | "MISSING"
  | "REPLACEMENT_REQUIRED"
  | "MANUAL_REVIEW_REQUESTED"
  | "INVALID_ATTACHMENT"
  | "UNSAFE_ATTACHMENT"
  | "EVIDENCE_NOT_ACCEPTED"
  | "LEASE_NO_MISMATCH"
  | "SIGNATURES_INCOMPLETE"
  | "REVIEW_REQUIRED"
  | "INVALID_DATE"
  | "INVALID_RANGE"
  | "INVALID_VALUE"
  | "TOO_FEW_ITEMS"
  | "TOO_MANY_ITEMS"
  | (string & {});

export interface PrecheckIssue {
  readonly key: string;
  readonly code: PrecheckIssueCode;
  readonly severity: IssueSeverity;
}

export interface PrecheckResult {
  readonly precheckId: string;
  readonly version: number;
  readonly passed: boolean;
  readonly issues: readonly PrecheckIssue[];
  /** Key -> issue code map for 1:1 parity with reference/flow.py */
  readonly issueMap: Readonly<Record<string, PrecheckIssueCode>>;
}

export const WARNING_CODES: ReadonlySet<string> = new Set([
  "MANUAL_REVIEW_REQUESTED",
  "REVIEW_REQUIRED",
]);

export type DomainErrorCode =
  | "INVALID_ID"
  | "BAD_REQUEST"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "SELF_REVIEW_FORBIDDEN"
  | "LICENSE_RESTRICTED"
  | "SIMULATION_ONLY"
  | "BOUNDARY_VIOLATION"
  | "VERSION_CONFLICT"
  | "REVISION_CONFLICT"
  | "FORM_VERSION_CONFLICT"
  | "INVALID_STATE"
  | "FIELD_NOT_ALLOWED"
  | "INVALID_VALUE"
  | "NO_CHANGE"
  | "EXCEPTION_NOT_ALLOWED"
  | "PRECHECK_REQUIRED"
  | "INVALID_CONFIRMATION"
  | "INVALID_KEY"
  | "IDEMPOTENCY_CONFLICT"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_INVALIDATED"
  | "CORRECTION_ESCALATED"
  | "RESOURCE_REVOKED"
  | "SOURCE_EXPIRED"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "VALIDATION_ERROR"
  | "SIGNATURE_INVALID"
  | "DIGEST_MISMATCH"
  | "INCOMPATIBLE_PACKAGE_VERSION"
  | "UNSAFE_OUTBOUND_CONTENT"
  | "CYCLIC_RULE_DEPENDENCY"
  | "INVALID_RULE_DEFINITION"
  | "RULE_EVALUATION_LIMIT_EXCEEDED"
  | "MISSING_TRANSLATIONS"
  | "SCANNER_UNAVAILABLE"
  | "NOT_FOUND";

export const ERROR_HTTP_STATUS: Readonly<Record<DomainErrorCode, number>> = {
  INVALID_ID: 400,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  SELF_REVIEW_FORBIDDEN: 403,
  LICENSE_RESTRICTED: 403,
  SIMULATION_ONLY: 403,
  BOUNDARY_VIOLATION: 403,
  VERSION_CONFLICT: 409,
  REVISION_CONFLICT: 409,
  FORM_VERSION_CONFLICT: 409,
  INVALID_STATE: 409,
  FIELD_NOT_ALLOWED: 403,
  INVALID_VALUE: 400,
  NO_CHANGE: 400,
  EXCEPTION_NOT_ALLOWED: 422,
  PRECHECK_REQUIRED: 409,
  INVALID_CONFIRMATION: 400,
  INVALID_KEY: 400,
  IDEMPOTENCY_CONFLICT: 409,
  CONFIRMATION_EXPIRED: 410,
  CONFIRMATION_INVALIDATED: 409,
  CORRECTION_ESCALATED: 409,
  RESOURCE_REVOKED: 410,
  SOURCE_EXPIRED: 410,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  VALIDATION_ERROR: 422,
  SIGNATURE_INVALID: 422,
  DIGEST_MISMATCH: 422,
  INCOMPATIBLE_PACKAGE_VERSION: 422,
  UNSAFE_OUTBOUND_CONTENT: 422,
  CYCLIC_RULE_DEPENDENCY: 422,
  INVALID_RULE_DEFINITION: 422,
  RULE_EVALUATION_LIMIT_EXCEEDED: 422,
  MISSING_TRANSLATIONS: 422,
  SCANNER_UNAVAILABLE: 503,
  NOT_FOUND: 404,
};

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly httpStatus: number;
  readonly key?: string;
  /**
   * When a command fails after an automatic expiry tick (e.g. CONFIRMATION_EXPIRED),
   * expiredState carries the rolled-back state so repositories/services can persist the tick.
   */
  readonly expiredState?: CaseState;

  constructor(
    code: DomainErrorCode,
    options?: { message?: string; key?: string; expiredState?: CaseState },
  ) {
    super(options?.message ?? code);
    this.name = "DomainError";
    this.code = code;
    this.httpStatus = ERROR_HTTP_STATUS[code];
    this.key = options?.key;
    this.expiredState = options?.expiredState;
  }
}

export function requireDomain(
  condition: unknown,
  code: DomainErrorCode,
  options?: { message?: string; key?: string; expiredState?: CaseState },
): asserts condition {
  if (!condition) {
    throw new DomainError(code, options);
  }
}

// ---------------------------------------------------------------------------
// Declarative Form Definition & Rules
// ---------------------------------------------------------------------------

export type FieldType = "text" | "date" | "select" | "boolean" | "number" | "textarea" | "attachment" | "group";

export interface FieldCondition {
  readonly key: string;
  readonly op: "equals" | "notEquals" | "present" | "in";
  readonly value?: string | number | boolean | readonly string[];
}

export interface FieldDefinition {
  readonly key: string;
  readonly type: FieldType;
  readonly required: boolean;
  readonly webOnly?: boolean;
  readonly options?: readonly string[];
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: string;
  readonly maxBytes?: number;
  readonly acceptedMediaTypes?: readonly string[];
  /** Conditional visibility/applicability rule */
  readonly visibleWhen?: FieldCondition;
  /** Conditional requiredness rule */
  readonly requiredWhen?: FieldCondition;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly fields?: readonly FieldDefinition[];
}

export type RuleDefinition =
  | {
      readonly op: "dateOrder";
      readonly keys: readonly [string, string];
      readonly code: PrecheckIssueCode;
      readonly when?: FieldCondition;
    }
  | {
      readonly op: "allowedEvidence";
      readonly keys: readonly [string];
      readonly accepts: readonly string[];
      readonly code: PrecheckIssueCode;
      readonly when?: FieldCondition;
    }
  | {
      readonly op: "matchingDocumentNumber";
      readonly keys: readonly [string, ...string[]];
      readonly code: PrecheckIssueCode;
      readonly when?: FieldCondition;
    }
  | {
      readonly op: "allPartiesSigned";
      readonly keys: readonly [string];
      readonly code: PrecheckIssueCode;
      readonly when?: FieldCondition;
    }
  | {
      /** 通用规则，参数来自表单定义（packages/forms RuleDefinition）。 */
      readonly op: "required" | "format" | "length" | "numericRange" | "pattern" | "compare" | "requiredWhen" | "attachmentMatchesField";
      readonly keys: readonly string[];
      readonly code: PrecheckIssueCode;
      readonly format?: "email" | "phone" | "idNumber";
      readonly minLength?: number;
      readonly maxLength?: number;
      readonly min?: number;
      readonly max?: number;
      readonly pattern?: string;
      readonly compare?: "eq" | "neq" | "lt" | "lte" | "gt" | "gte";
      readonly requiredWhen?: { readonly key: string; readonly equals: string | number | boolean };
    }
  | {
      readonly op: "requiredIf";
      readonly keys: readonly [string];
      readonly when: FieldCondition;
      readonly code?: PrecheckIssueCode;
    };

export interface FormDefinition {
  readonly slug: string;
  readonly formVersion: number;
  readonly auth: "organization" | "anonymous";
  readonly allowManualReview: boolean;
  readonly manualReviewFieldKey?: string;
  readonly fields: readonly FieldDefinition[];
  readonly rules: readonly RuleDefinition[];
}

// ---------------------------------------------------------------------------
// Attachment Metadata (provided by G07/G03 via catalog port)
// ---------------------------------------------------------------------------

export type AttachmentScanStatus = "CLEAN" | "PENDING" | "REJECTED";

export interface AttachmentMetadata {
  readonly attachmentId: string;
  readonly fieldKey: string;
  readonly fileName?: string;
  readonly documentNumber?: string | null;
  /**
   * For signing proofs:
   * - true: all parties signed
   * - false: incomplete signatures (SIGNATURES_INCOMPLETE)
   * - null: unreadable / cannot determine (REVIEW_REQUIRED warning)
   */
  readonly allPartiesSigned?: boolean | null;
  readonly evidenceType?: string;
  readonly scanStatus?: AttachmentScanStatus;
}

export type AttachmentLookup = (
  fieldKey: string,
  attachmentId: string,
) => AttachmentMetadata | undefined;

// ---------------------------------------------------------------------------
// Case State & Confirmation / Idempotency Records
// ---------------------------------------------------------------------------

export interface ConfirmIdempotencyEntry {
  readonly confirmationId: string;
  readonly idempotencyKey: string;
  readonly expectedVersion: number;
  readonly receipt: Receipt;
  readonly expiresAt: number;
}

export interface CaseState {
  readonly caseId: string;
  readonly tenantId: string;
  readonly formSlug: string;
  readonly formVersion: number;
  readonly applicant: string;
  readonly status: CaseStatus;
  readonly version: number;
  readonly data: Readonly<Record<string, string>>;
  readonly groupData?: Readonly<Record<string, unknown>>;
  /**
   * When in NEEDS_INFO (or AWAITING_CONFIRMATION during a correction round),
   * maps each requested field key to its value at the time correction was requested
   * (undefined if the field was missing).
   */
  readonly originals: Readonly<Record<string, string | undefined>>;
  readonly hasOriginals: boolean;
  readonly checkedVersion: number | null;
  readonly manualReviewReason: ManualReviewReason;
  readonly correction: Correction | null;
  readonly confirmationId: string | null;
  readonly expiresAt: number | null;
  readonly expiredConfirmationIds: readonly string[];
  readonly receipts: readonly Receipt[];
  readonly confirmIdempotency: Readonly<Record<string, ConfirmIdempotencyEntry>>;
  readonly createdAt: number;
  readonly updatedAt: number;
}

// ---------------------------------------------------------------------------
// Commands, Policy, Intents, Events & Decision Result
// ---------------------------------------------------------------------------

export type DomainCommand =
  | {
      readonly type: "edit";
      readonly actor: Actor;
      readonly expectedVersion: number;
      readonly patch: Readonly<Record<string, string>>;
    }
  | {
      readonly type: "manualReview";
      readonly actor: Actor;
      readonly expectedVersion: number;
      readonly reason: ManualReviewReason;
    }
  | {
      readonly type: "precheck";
      readonly actor: Actor;
      readonly expectedVersion: number;
      readonly precheckId?: string;
    }
  | {
      readonly type: "prepare";
      readonly actor: Actor;
      readonly expectedVersion: number;
      readonly confirmationId: string | (() => string);
    }
  | {
      readonly type: "confirm";
      readonly actor: Actor;
      readonly expectedVersion: number;
      readonly idempotencyKey: string;
      readonly confirmationId: string;
      readonly receiptId: string | (() => string);
    }
  | {
      readonly type: "requestInfo";
      readonly actor: Actor;
      readonly expectedVersion: number;
      readonly targets: readonly string[];
      readonly correctionId?: string;
      readonly reason?: string;
    }
  | {
      readonly type: "resolveCorrection";
      readonly actor: Actor;
      readonly expectedVersion: number;
      readonly resolution: string;
    }
  | {
      readonly type: "accept";
      readonly actor: Actor;
      readonly expectedVersion: number;
    }
  | {
      readonly type: "withdraw";
      readonly actor: Actor;
      readonly expectedVersion: number;
    };

export interface DomainPolicy {
  readonly form: FormDefinition;
  readonly lookupAttachment: AttachmentLookup;
  /** Confirmation TTL in seconds (default 600 = 10 minutes) */
  readonly confirmationTtlSeconds?: number;
  /** Idempotency retention TTL in seconds (default 86400 = 24 hours) */
  readonly idempotencyTtlSeconds?: number;
}

export interface SnapshotIntent {
  readonly caseId: string;
  readonly formSlug: string;
  readonly formVersion: number;
  readonly version: number;
  readonly receiptId: string;
  readonly data: Readonly<Record<string, string>>;
  readonly manualReviewReason: ManualReviewReason;
  readonly warnings: readonly PrecheckIssue[];
  readonly submittedAt: number;
}

export type DomainEvent =
  | {
      readonly type: "case.edited";
      readonly caseId: string;
      readonly version: number;
      readonly status: CaseStatus;
      readonly changedKeys: readonly string[];
      readonly invalidatedConfirmationId?: string;
      readonly at: number;
    }
  | {
      readonly type: "case.manual_review_updated";
      readonly caseId: string;
      readonly version: number;
      readonly status: CaseStatus;
      readonly reason: ManualReviewReason;
      readonly invalidatedConfirmationId?: string;
      readonly at: number;
    }
  | {
      readonly type: "case.prechecked";
      readonly caseId: string;
      readonly version: number;
      readonly passed: boolean;
      readonly issues: readonly PrecheckIssue[];
      readonly at: number;
    }
  | {
      readonly type: "case.confirmation_prepared";
      readonly caseId: string;
      readonly version: number;
      readonly confirmationId: string;
      readonly expiresAt: number;
      readonly at: number;
    }
  | {
      readonly type: "case.confirmation_expired";
      readonly caseId: string;
      readonly version: number;
      readonly confirmationId: string;
      readonly restoredStatus: CaseStatus;
      readonly at: number;
    }
  | {
      readonly type: "case.submitted";
      readonly caseId: string;
      readonly version: number;
      readonly receiptId: string;
      readonly escalated: boolean;
      readonly at: number;
    }
  | {
      readonly type: "case.correction_requested";
      readonly caseId: string;
      readonly version: number;
      readonly correctionId: string;
      readonly keys: readonly string[];
      readonly reason: string;
      readonly at: number;
    }
  | {
      readonly type: "case.correction_escalated";
      readonly caseId: string;
      readonly version: number;
      readonly correctionId: string;
      readonly at: number;
    }
  | {
      readonly type: "case.correction_resolved";
      readonly caseId: string;
      readonly version: number;
      readonly correctionId: string;
      readonly specialist: string;
      readonly resolution: string;
      readonly at: number;
    }
  | {
      readonly type: "case.accepted";
      readonly caseId: string;
      readonly version: number;
      readonly at: number;
    }
  | {
      readonly type: "case.withdrawn";
      readonly caseId: string;
      readonly version: number;
      readonly at: number;
    };

export interface DecisionResult {
  readonly nextState: CaseState;
  readonly version: number;
  readonly changed: boolean;
  readonly precheck?: PrecheckResult;
  readonly receipt?: Receipt;
  readonly idempotentReplay?: boolean;
  readonly snapshotIntent?: SnapshotIntent;
  readonly events: readonly DomainEvent[];
}
