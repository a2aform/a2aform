import type {
  AttachmentMetadata,
  CaseState,
  DomainEvent,
  FormDefinition,
  Receipt,
  SnapshotIntent,
} from "./types.ts";

/**
 * Controllable clock port (seconds since epoch or monotonic seconds).
 */
export interface Clock {
  now(): number;
}

/**
 * Deterministic / pluggable ID generator port.
 */
export interface IdGenerator {
  nextCaseId(): string;
  nextConfirmationId(): string;
  nextReceiptId(): string;
  nextPrecheckId(): string;
  nextCorrectionId(): string;
}

/**
 * Form definition & version registry port (implemented by G03/G05).
 */
export interface FormRegistryPort {
  getVersion(tenantId: string, slug: string, formVersion: number): Promise<FormDefinition | null>;
  getLatestPublished(tenantId: string, slug: string): Promise<FormDefinition | null>;
}

/**
 * Attachment metadata catalog port (implemented by G07/G03).
 */
export interface AttachmentCatalogPort {
  getMetadata(
    tenantId: string,
    caseId: string,
    fieldKey: string,
    attachmentId: string,
  ): Promise<AttachmentMetadata | undefined>;
  listCaseAttachments(
    tenantId: string,
    caseId: string,
  ): Promise<readonly AttachmentMetadata[]>;
}

/**
 * Idempotency record for createCase (24h retention, AF-015).
 */
export interface CreateCaseIdempotencyRecord {
  readonly scopeKey: string;
  readonly payloadHash: string;
  readonly caseId: string;
  readonly initialVersion: number;
  readonly expiresAt: number;
}

/**
 * Atomic commit bundle passed from G01 domain service to G03 persistence layer.
 */
export interface CaseCommitBundle {
  readonly expectedVersion: number;
  readonly nextState: CaseState;
  readonly snapshotIntent?: SnapshotIntent;
  readonly receipt?: Receipt;
  readonly events: readonly DomainEvent[];
}

/**
 * Persistence port implemented by G03 (Cloudflare D1) and mocked in memory for G01 tests.
 */
export interface CaseRepositoryPort {
  load(tenantId: string, caseId: string): Promise<CaseState | null>;
  listByApplicant(
    tenantId: string,
    formSlug: string,
    applicant: string,
  ): Promise<readonly CaseState[]>;
  insertCase(
    state: CaseState,
    idempotency?: CreateCaseIdempotencyRecord,
  ): Promise<void>;
  /**
   * Atomically persist nextState (checking expectedVersion), optional snapshotIntent,
   * receipt, and outbox events in a single transaction/D1 batch.
   */
  commitTransition(bundle: CaseCommitBundle): Promise<void>;
  findCreateIdempotency(
    scopeKey: string,
    now: number,
  ): Promise<CreateCaseIdempotencyRecord | null>;
}
