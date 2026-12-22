import { createInitialCaseState, decide } from "./decide.ts";
import { createLookupFromList } from "./forms/relocation.ts";
import type {
  AttachmentCatalogPort,
  CaseRepositoryPort,
  Clock,
  CreateCaseIdempotencyRecord,
  FormRegistryPort,
  IdGenerator,
} from "./ports.ts";
import {
  DomainError,
  requireDomain,
  type Actor,
  type CaseState,
  type DecisionResult,
  type DomainCommand,
  type ManualReviewReason,
} from "./types.ts";

export interface DomainCaseServiceDeps {
  readonly repository: CaseRepositoryPort;
  readonly forms: FormRegistryPort;
  readonly attachments: AttachmentCatalogPort;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly confirmationTtlSeconds?: number;
  readonly idempotencyTtlSeconds?: number;
}

export interface CreateCaseRequest {
  readonly actor: Actor;
  readonly formSlug: string;
  readonly formVersion: number;
  readonly idempotencyKey?: string;
  readonly initialFields?: Readonly<Record<string, string>>;
}

export interface CreateCaseResponse {
  readonly caseState: CaseState;
  readonly idempotentReplay: boolean;
}

export type ServiceCommandInput =
  | { readonly type: "edit"; readonly expectedVersion: number; readonly patch: Readonly<Record<string, string>> }
  | { readonly type: "manualReview"; readonly expectedVersion: number; readonly reason: ManualReviewReason }
  | { readonly type: "precheck"; readonly expectedVersion: number }
  | { readonly type: "prepare"; readonly expectedVersion: number }
  | { readonly type: "confirm"; readonly expectedVersion: number; readonly idempotencyKey: string; readonly confirmationId: string }
  | { readonly type: "requestInfo"; readonly expectedVersion: number; readonly targets: readonly string[]; readonly reason?: string }
  | { readonly type: "resolveCorrection"; readonly expectedVersion: number; readonly resolution: string }
  | { readonly type: "accept"; readonly expectedVersion: number }
  | { readonly type: "withdraw"; readonly expectedVersion: number };

function canonicalPayloadHash(input: {
  formSlug: string;
  formVersion: number;
  initialFields?: Readonly<Record<string, string>>;
}): string {
  const sortedFields = input.initialFields
    ? Object.keys(input.initialFields)
        .sort()
        .map((k) => [k, input.initialFields![k]])
    : [];
  return JSON.stringify({
    formSlug: input.formSlug,
    formVersion: input.formVersion,
    initialFields: sortedFields,
  });
}

/**
 * Application-facing domain service that bridges G01 pure decisions with
 * G03's CaseRepositoryPort, FormRegistryPort, and G07's AttachmentCatalogPort.
 */
export class DomainCaseService {
  private readonly deps: DomainCaseServiceDeps;

  constructor(deps: DomainCaseServiceDeps) {
    this.deps = deps;
  }

  /**
   * Creates a new DRAFT case locked to the latest published formVersion.
   * Enforces:
   * - AF-015: 24h idempotent creation + IDEMPOTENCY_CONFLICT on different payload
   * - AF-033: FORM_VERSION_CONFLICT when requested formVersion != latest published version
   */
  async createCase(req: CreateCaseRequest): Promise<CreateCaseResponse> {
    const tenantId = req.actor.tenantId ?? "default";
    requireDomain(
      (req.actor.channel === "web" || req.actor.channel === "agent") &&
        req.actor.subject.length > 0,
      "FORBIDDEN",
    );

    const now = this.deps.clock.now();
    const idempotencyTtl = this.deps.idempotencyTtlSeconds ?? 86_400;
    let idempotencyRecord: CreateCaseIdempotencyRecord | undefined;

    if (req.idempotencyKey !== undefined) {
      requireDomain(
        typeof req.idempotencyKey === "string" &&
          req.idempotencyKey.length >= 16 &&
          req.idempotencyKey.length <= 128,
        "INVALID_KEY",
      );
      const scopeKey = `${tenantId}::${req.actor.subject}::createCase::${req.idempotencyKey}`;
      const payloadHash = canonicalPayloadHash({
        formSlug: req.formSlug,
        formVersion: req.formVersion,
        initialFields: req.initialFields,
      });
      const existing = await this.deps.repository.findCreateIdempotency(scopeKey, now);
      if (existing) {
        requireDomain(existing.payloadHash === payloadHash, "IDEMPOTENCY_CONFLICT");
        const existingCase = await this.deps.repository.load(tenantId, existing.caseId);
        requireDomain(existingCase !== null, "NOT_FOUND");
        return { caseState: existingCase, idempotentReplay: true };
      }
      const caseId = this.deps.ids.nextCaseId();
      idempotencyRecord = {
        scopeKey,
        payloadHash,
        caseId,
        initialVersion: 1,
        expiresAt: now + idempotencyTtl,
      };
    }

    const latestForm = await this.deps.forms.getLatestPublished(tenantId, req.formSlug);
    requireDomain(latestForm !== null, "NOT_FOUND");
    requireDomain(
      req.formVersion === latestForm.formVersion,
      "FORM_VERSION_CONFLICT",
    );

    const caseId = idempotencyRecord ? idempotencyRecord.caseId : this.deps.ids.nextCaseId();
    const initialState = createInitialCaseState({
      caseId,
      tenantId,
      formSlug: latestForm.slug,
      formVersion: latestForm.formVersion,
      applicant: req.actor.subject,
      now,
      initialData: req.initialFields,
    });

    await this.deps.repository.insertCase(initialState, idempotencyRecord);
    return { caseState: initialState, idempotentReplay: false };
  }

  /**
   * Executes a domain command against an existing case using its LOCKED formVersion.
   */
  async execute(
    actor: Actor,
    caseId: string,
    input: ServiceCommandInput,
  ): Promise<DecisionResult> {
    const tenantId = actor.tenantId ?? "default";
    const state = await this.deps.repository.load(tenantId, caseId);
    requireDomain(state !== null, "NOT_FOUND");

    // Always load the case's locked form version (AF-033)
    const lockedForm = await this.deps.forms.getVersion(
      tenantId,
      state.formSlug,
      state.formVersion,
    );
    requireDomain(lockedForm !== null, "NOT_FOUND");

    const attachmentList = await this.deps.attachments.listCaseAttachments(tenantId, caseId);
    const lookupAttachment = createLookupFromList(attachmentList);

    const command = this.buildCommand(actor, input);
    const now = this.deps.clock.now();

    try {
      const result = decide(
        state,
        command,
        {
          form: lockedForm,
          lookupAttachment,
          confirmationTtlSeconds: this.deps.confirmationTtlSeconds,
          idempotencyTtlSeconds: this.deps.idempotencyTtlSeconds,
        },
        now,
      );

      if (result.changed) {
        await this.deps.repository.commitTransition({
          expectedVersion: state.version,
          nextState: result.nextState,
          snapshotIntent: result.snapshotIntent,
          receipt: result.receipt,
          events: result.events,
        });
      }
      return result;
    } catch (err) {
      if (err instanceof DomainError && err.expiredState) {
        await this.deps.repository.commitTransition({
          expectedVersion: state.version,
          nextState: err.expiredState,
          events: [],
        });
      }
      throw err;
    }
  }

  private buildCommand(actor: Actor, input: ServiceCommandInput): DomainCommand {
    switch (input.type) {
      case "edit":
        return { type: "edit", actor, expectedVersion: input.expectedVersion, patch: input.patch };
      case "manualReview":
        return {
          type: "manualReview",
          actor,
          expectedVersion: input.expectedVersion,
          reason: input.reason,
        };
      case "precheck":
        return {
          type: "precheck",
          actor,
          expectedVersion: input.expectedVersion,
          precheckId: this.deps.ids.nextPrecheckId(),
        };
      case "prepare":
        return {
          type: "prepare",
          actor,
          expectedVersion: input.expectedVersion,
          confirmationId: () => this.deps.ids.nextConfirmationId(),
        };
      case "confirm":
        return {
          type: "confirm",
          actor,
          expectedVersion: input.expectedVersion,
          idempotencyKey: input.idempotencyKey,
          confirmationId: input.confirmationId,
          receiptId: () => this.deps.ids.nextReceiptId(),
        };
      case "requestInfo":
        return {
          type: "requestInfo",
          actor,
          expectedVersion: input.expectedVersion,
          targets: input.targets,
          correctionId: this.deps.ids.nextCorrectionId(),
          reason: input.reason,
        };
      case "resolveCorrection":
        return {
          type: "resolveCorrection",
          actor,
          expectedVersion: input.expectedVersion,
          resolution: input.resolution,
        };
      case "accept":
        return { type: "accept", actor, expectedVersion: input.expectedVersion };
      case "withdraw":
        return { type: "withdraw", actor, expectedVersion: input.expectedVersion };
    }
  }
}
