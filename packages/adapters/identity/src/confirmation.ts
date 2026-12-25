import type { SensitiveFieldCategory } from "../../../contracts/src/catalog.ts";
import {
  IdentityError,
  defaultClock,
  defaultIdGenerator,
  type Channel,
  type Clock,
  type IdGenerator,
} from "./types.ts";
import { constantTimeEqual, sha256Base64Url } from "./pkce-oidc.ts";
import type {
  ConfirmationAttachmentSummaryItem,
  ConfirmationChallenge,
  ConfirmationFieldSummaryItem,
  ResourceBoundaryKind,
} from "./models.ts";
import { classifyFieldSensitivity, maskValueForConfirmationDisplay } from "./redaction.ts";

export interface SubmissionSnapshotForConfirmation {
  tenantId: string;
  userId: string;
  recipientOrganization: string;
  formName: string;
  templateId: string;
  templateVersion: string;
  applicationId: string;
  applicationVersion: number;
  fields: Record<string, unknown>;
  fieldLabels?: Readonly<Record<string, string>>;
  fieldSensitivities?: Readonly<Record<string, SensitiveFieldCategory>>;
  attachments: readonly ConfirmationAttachmentSummaryItem[];
  dataPurpose: string;
  importantDeclarations: readonly string[];
  /** Must be "formal_application"; simulations and index-only resources can never create confirmation challenges. */
  resourceBoundaryKind?: ResourceBoundaryKind;
  officialIntakeAuthorized?: boolean;
}

export interface ConfirmationReceipt {
  challengeId: string;
  receiptId: string;
  applicationId: string;
  applicationVersion: number;
  templateVersion: string;
  payloadDigest: string;
  confirmedBy: string;
  confirmedAt: string;
  idempotencyKey: string;
  replayed: boolean;
}

function canonicalizeValue(val: unknown): unknown {
  if (val === null || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map(canonicalizeValue);
  const obj = val as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    sorted[key] = canonicalizeValue(obj[key]);
  }
  return sorted;
}

function canonicalJson(val: unknown): string {
  return JSON.stringify(canonicalizeValue(val));
}

export async function computeConfirmationDigests(
  snapshot: SubmissionSnapshotForConfirmation,
): Promise<{
  fieldsDigest: string;
  attachmentsDigest: string;
  payloadDigest: string;
  fieldsSummary: ConfirmationFieldSummaryItem[];
  attachmentsSummary: ConfirmationAttachmentSummaryItem[];
}> {
  const fieldsDigest = `sha256:${await sha256Base64Url(canonicalJson(snapshot.fields))}`;

  const sortedAttachments = [...snapshot.attachments]
    .map((att) => ({
      key: att.key,
      attachmentId: att.attachmentId,
      fileName: att.fileName,
      mediaType: att.mediaType,
      sizeBytes: att.sizeBytes,
      sha256: att.sha256,
    }))
    .sort((a, b) => (a.key === b.key ? a.attachmentId.localeCompare(b.attachmentId) : a.key.localeCompare(b.key)));

  const attachmentsDigest = `sha256:${await sha256Base64Url(canonicalJson(sortedAttachments))}`;

  const bindingPayload = {
    tenantId: snapshot.tenantId,
    userId: snapshot.userId,
    recipientOrganization: snapshot.recipientOrganization,
    formName: snapshot.formName,
    templateId: snapshot.templateId,
    templateVersion: snapshot.templateVersion,
    applicationId: snapshot.applicationId,
    applicationVersion: snapshot.applicationVersion,
    fieldsDigest,
    attachmentsDigest,
    dataPurpose: snapshot.dataPurpose,
    importantDeclarations: [...snapshot.importantDeclarations],
  };
  const payloadDigest = `sha256:${await sha256Base64Url(canonicalJson(bindingPayload))}`;

  const fieldsSummary: ConfirmationFieldSummaryItem[] = Object.keys(snapshot.fields)
    .sort()
    .map((key) => {
      const sensitivity = classifyFieldSensitivity(key, snapshot.fieldSensitivities?.[key]);
      return {
        key,
        label: snapshot.fieldLabels?.[key] ?? key,
        displayValue: maskValueForConfirmationDisplay(snapshot.fields[key], sensitivity),
        sensitivity,
      };
    });

  return {
    fieldsDigest,
    attachmentsDigest,
    payloadDigest,
    fieldsSummary,
    attachmentsSummary: sortedAttachments,
  };
}

export interface ConfirmationChallengeStore {
  get(challengeId: string): Promise<ConfirmationChallenge | null>;
  put(challenge: ConfirmationChallenge): Promise<void>;
}

export class InMemoryConfirmationChallengeStore implements ConfirmationChallengeStore {
  readonly challenges = new Map<string, ConfirmationChallenge>();

  async get(challengeId: string): Promise<ConfirmationChallenge | null> {
    const c = this.challenges.get(challengeId);
    return c ? structuredClone(c) : null;
  }

  async put(challenge: ConfirmationChallenge): Promise<void> {
    this.challenges.set(challenge.challengeId, structuredClone(challenge));
  }
}

export interface ConfirmationChallengeServiceOptions {
  store?: ConfirmationChallengeStore;
  clock?: Clock;
  idGenerator?: IdGenerator;
  defaultTtlMs?: number;
}

/**
 * Trusted User Confirmation Challenge engine.
 * - Cryptographically binds recipient org, form name, template version, application version,
 *   field payload digest, attachment digest, data purpose, declarations, userId, and expiry.
 * - Any change to content, attachments, or version immediately invalidates the challenge.
 * - Enforces single-use + idempotent replay on identical Idempotency-Key + atomic mutex on concurrent confirmations.
 * - Hard-rejects AI agent calls and caller-spoofed `confirmed=true` flags.
 */
export class ConfirmationChallengeService {
  readonly store: ConfirmationChallengeStore;
  private readonly clock: Clock;
  private readonly idGenerator: IdGenerator;
  private readonly defaultTtlMs: number;
  /** Per-challenge atomic mutual exclusion preventing concurrent double confirmation races. */
  private readonly activeLocks = new Set<string>();

  constructor(options: ConfirmationChallengeServiceOptions = {}) {
    this.store = options.store ?? new InMemoryConfirmationChallengeStore();
    this.clock = options.clock ?? defaultClock;
    this.idGenerator = options.idGenerator ?? defaultIdGenerator;
    this.defaultTtlMs = options.defaultTtlMs ?? 15 * 60 * 1000;
  }

  async createChallenge(params: {
    snapshot: SubmissionSnapshotForConfirmation;
    ttlMs?: number;
    requestId?: string;
  }): Promise<ConfirmationChallenge> {
    const { snapshot } = params;

    if (snapshot.resourceBoundaryKind && snapshot.resourceBoundaryKind !== "formal_application") {
      throw new IdentityError({
        code: "SIMULATION_ONLY",
        status: 403,
        message: "Confirmation challenges can only be created for formal intake applications.",
        requestId: params.requestId,
      });
    }
    if (snapshot.officialIntakeAuthorized === false) {
      throw new IdentityError({
        code: "OFFICIAL_INTAKE_NOT_AUTHORIZED",
        status: 403,
        message: "This resource is not authorized for official intake submission.",
        requestId: params.requestId,
      });
    }
    if (!snapshot.importantDeclarations.length) {
      throw new IdentityError({
        code: "DECLARATIONS_REQUIRED",
        status: 400,
        message: "Confirmation challenge must include explicit declarations for the user to review.",
        requestId: params.requestId,
      });
    }

    const digests = await computeConfirmationDigests(snapshot);
    const now = this.clock();
    const ttlMs = Math.min(Math.max(30_000, params.ttlMs ?? this.defaultTtlMs), 60 * 60 * 1000);

    const challenge: ConfirmationChallenge = {
      challengeId: this.idGenerator("cf"),
      tenantId: snapshot.tenantId,
      userId: snapshot.userId,
      recipientOrganization: snapshot.recipientOrganization,
      formName: snapshot.formName,
      templateId: snapshot.templateId,
      templateVersion: snapshot.templateVersion,
      applicationId: snapshot.applicationId,
      applicationVersion: snapshot.applicationVersion,
      fieldsSummary: digests.fieldsSummary,
      fieldsDigest: digests.fieldsDigest,
      attachmentsSummary: digests.attachmentsSummary,
      attachmentsDigest: digests.attachmentsDigest,
      dataPurpose: snapshot.dataPurpose,
      importantDeclarations: [...snapshot.importantDeclarations],
      payloadDigest: digests.payloadDigest,
      status: "OPEN",
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
      confirmedAt: null,
      invalidatedAt: null,
      invalidationReason: null,
      consumedIdempotencyKey: null,
      receiptId: null,
    };

    await this.store.put(challenge);
    return challenge;
  }

  async getChallengeForUser(params: {
    challengeId: string;
    tenantId: string;
    actorUserId: string;
    channel: Channel;
    isTrustedWebSession: boolean;
    requestId?: string;
  }): Promise<ConfirmationChallenge> {
    if (params.channel !== "WEB" || !params.isTrustedWebSession) {
      throw new IdentityError({
        code: "WEB_SESSION_REQUIRED",
        status: 403,
        message: "Confirmation summaries can only be viewed in the applicant's trusted web session.",
        requestId: params.requestId,
      });
    }
    const challenge = await this.store.get(params.challengeId);
    if (!challenge) {
      throw new IdentityError({
        code: "NOT_FOUND",
        status: 404,
        message: "Confirmation challenge not found.",
        requestId: params.requestId,
      });
    }
    if (challenge.tenantId !== params.tenantId) {
      throw new IdentityError({
        code: "TENANT_ISOLATION_VIOLATION",
        status: 403,
        message: "Confirmation challenge belongs to another organization.",
        requestId: params.requestId,
      });
    }
    if (challenge.userId !== params.actorUserId) {
      throw new IdentityError({
        code: "FORBIDDEN",
        status: 403,
        message: "Only the owning applicant can inspect this confirmation challenge.",
        requestId: params.requestId,
      });
    }
    return challenge;
  }

  /**
   * Explicitly rejects caller-asserted `confirmed=true` shortcuts that attempt to bypass a real challenge.
   */
  assertNotSpoofedConfirmation(params: {
    bodyConfirmedFlag?: unknown;
    challengeId?: string | null;
    channel: Channel;
    isTrustedWebSession: boolean;
    requestId?: string;
  }): void {
    if (params.channel !== "WEB" || !params.isTrustedWebSession) {
      throw new IdentityError({
        code: "WEB_SESSION_REQUIRED",
        status: 403,
        message: "AI agents and non-web callers can never supply valid user confirmation.",
        requestId: params.requestId,
      });
    }
    if (params.bodyConfirmedFlag === true && !params.challengeId) {
      throw new IdentityError({
        code: "SPOOFED_CONFIRMATION_REJECTED",
        status: 403,
        message: "Caller-supplied confirmed=true is never accepted without a verified server-issued ConfirmationChallenge.",
        requestId: params.requestId,
      });
    }
  }

  /**
   * Atomically verifies and consumes a ConfirmationChallenge against the live submission snapshot.
   */
  async confirmChallenge(params: {
    challengeId: string;
    tenantId: string;
    actorUserId: string;
    channel: Channel;
    isTrustedWebSession: boolean;
    idempotencyKey: string;
    acknowledgedDeclarations: boolean;
    liveSnapshot: SubmissionSnapshotForConfirmation;
    requestId?: string;
  }): Promise<ConfirmationReceipt> {
    // 1. Trusted WEB session only — NEVER AI agent (MCP/A2A) or spoofing caller
    if (params.channel !== "WEB" || !params.isTrustedWebSession) {
      throw new IdentityError({
        code: "WEB_SESSION_REQUIRED",
        status: 403,
        message: "Final confirmation requires the applicant's trusted web session; AI agents cannot confirm.",
        requestId: params.requestId,
      });
    }

    if (!params.idempotencyKey || params.idempotencyKey.trim().length < 4) {
      throw new IdentityError({
        code: "IDEMPOTENCY_KEY_REQUIRED",
        status: 400,
        message: "A valid Idempotency-Key is required to confirm submission.",
        requestId: params.requestId,
      });
    }

    if (params.acknowledgedDeclarations !== true) {
      throw new IdentityError({
        code: "DECLARATIONS_NOT_ACKNOWLEDGED",
        status: 400,
        message: "You must explicitly review and acknowledge the submission declarations.",
        requestId: params.requestId,
      });
    }

    // 2. Atomic per-challenge mutual exclusion against concurrent confirmation races
    if (this.activeLocks.has(params.challengeId)) {
      throw new IdentityError({
        code: "CONFIRMATION_CONCURRENT_CONFLICT",
        status: 409,
        message: "Another confirmation attempt for this challenge is already in progress.",
        requestId: params.requestId,
      });
    }

    this.activeLocks.add(params.challengeId);
    try {
      const challenge = await this.store.get(params.challengeId);
      if (!challenge) {
        throw new IdentityError({
          code: "NOT_FOUND",
          status: 404,
          message: "Confirmation challenge not found.",
          requestId: params.requestId,
        });
      }

      if (challenge.tenantId !== params.tenantId) {
        throw new IdentityError({
          code: "TENANT_ISOLATION_VIOLATION",
          status: 403,
          message: "Confirmation challenge belongs to another organization.",
          requestId: params.requestId,
        });
      }

      if (challenge.userId !== params.actorUserId) {
        throw new IdentityError({
          code: "FORBIDDEN",
          status: 403,
          message: "Only the applicant who owns this application can confirm submission.",
          requestId: params.requestId,
        });
      }

      // Compute current live digest BEFORE returning idempotent result or consuming
      const liveDigests = await computeConfirmationDigests(params.liveSnapshot);
      const digestMatches = constantTimeEqual(liveDigests.payloadDigest, challenge.payloadDigest);

      // Idempotent replay handling for already confirmed challenge
      if (challenge.status === "CONFIRMED") {
        if (
          challenge.consumedIdempotencyKey &&
          constantTimeEqual(challenge.consumedIdempotencyKey, params.idempotencyKey) &&
          digestMatches &&
          challenge.receiptId &&
          challenge.confirmedAt
        ) {
          return {
            challengeId: challenge.challengeId,
            receiptId: challenge.receiptId,
            applicationId: challenge.applicationId,
            applicationVersion: challenge.applicationVersion,
            templateVersion: challenge.templateVersion,
            payloadDigest: challenge.payloadDigest,
            confirmedBy: challenge.userId,
            confirmedAt: challenge.confirmedAt,
            idempotencyKey: params.idempotencyKey,
            replayed: true,
          };
        }
        throw new IdentityError({
          code: "CONFIRMATION_ALREADY_CONSUMED",
          status: 409,
          message: "This confirmation challenge has already been used.",
          requestId: params.requestId,
        });
      }

      if (challenge.status === "REVOKED" || challenge.status === "INVALIDATED") {
        throw new IdentityError({
          code: "CONFIRMATION_INVALIDATED",
          status: 409,
          message: "Confirmation challenge is no longer valid; please request a new confirmation.",
          requestId: params.requestId,
        });
      }

      const now = this.clock();
      if (challenge.status === "EXPIRED" || Date.parse(challenge.expiresAt) <= now) {
        await this.store.put({ ...challenge, status: "EXPIRED" });
        throw new IdentityError({
          code: "CONFIRMATION_EXPIRED",
          status: 410,
          message: "Confirmation challenge has expired; please request a fresh confirmation.",
          requestId: params.requestId,
        });
      }

      // 3. Content / attachment / version drift check: ANY mutation invalidates the old challenge immediately!
      if (!digestMatches) {
        await this.store.put({
          ...challenge,
          status: "INVALIDATED",
          invalidatedAt: new Date(now).toISOString(),
          invalidationReason: "SUBMISSION_CONTENT_CHANGED",
        });
        throw new IdentityError({
          code: "CONFIRMATION_INVALIDATED",
          status: 409,
          message: "Application fields, attachments, or version changed after confirmation was requested; please review and confirm again.",
          requestId: params.requestId,
        });
      }

      // 4. Consume once and persist receipt
      const confirmedAt = new Date(now).toISOString();
      const receiptId = this.idGenerator("rcpt");
      await this.store.put({
        ...challenge,
        status: "CONFIRMED",
        confirmedAt,
        consumedIdempotencyKey: params.idempotencyKey,
        receiptId,
      });

      return {
        challengeId: challenge.challengeId,
        receiptId,
        applicationId: challenge.applicationId,
        applicationVersion: challenge.applicationVersion,
        templateVersion: challenge.templateVersion,
        payloadDigest: challenge.payloadDigest,
        confirmedBy: challenge.userId,
        confirmedAt,
        idempotencyKey: params.idempotencyKey,
        replayed: false,
      };
    } finally {
      this.activeLocks.delete(params.challengeId);
    }
  }

  async revokeChallenge(params: {
    challengeId: string;
    tenantId: string;
    actorUserId: string;
    isTrustedWebSession: boolean;
    reason?: string;
    requestId?: string;
  }): Promise<ConfirmationChallenge> {
    if (!params.isTrustedWebSession) {
      throw new IdentityError({
        code: "WEB_SESSION_REQUIRED",
        status: 403,
        message: "Only a trusted web session can revoke a confirmation challenge.",
        requestId: params.requestId,
      });
    }
    const existing = await this.store.get(params.challengeId);
    if (!existing || existing.tenantId !== params.tenantId || existing.userId !== params.actorUserId) {
      throw new IdentityError({
        code: "NOT_FOUND",
        status: 404,
        message: "Confirmation challenge not found.",
        requestId: params.requestId,
      });
    }
    if (existing.status === "CONFIRMED") {
      throw new IdentityError({
        code: "CONFIRMATION_ALREADY_CONSUMED",
        status: 409,
        message: "Cannot revoke a confirmation challenge that has already been consumed.",
        requestId: params.requestId,
      });
    }
    const updated: ConfirmationChallenge = {
      ...existing,
      status: "REVOKED",
      invalidatedAt: new Date(this.clock()).toISOString(),
      invalidationReason: params.reason ?? "USER_REVOKED",
    };
    await this.store.put(updated);
    return updated;
  }
}
