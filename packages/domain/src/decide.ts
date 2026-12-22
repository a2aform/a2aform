import { evaluatePrecheck } from "./rules.ts";
import {
  DomainError,
  requireDomain,
  type Actor,
  type CaseState,
  type CaseStatus,
  type Correction,
  type DecisionResult,
  type DomainCommand,
  type DomainEvent,
  type DomainPolicy,
  type Receipt,
  type SnapshotIntent,
} from "./types.ts";

const DEFAULT_CONFIRMATION_TTL = 600;
const DEFAULT_IDEMPOTENCY_TTL = 86_400;

export interface CreateCaseInput {
  readonly caseId: string;
  readonly tenantId?: string;
  readonly formSlug: string;
  readonly formVersion: number;
  readonly applicant: string;
  readonly now: number;
  readonly initialData?: Readonly<Record<string, string>>;
}

export function createInitialCaseState(input: CreateCaseInput): CaseState {
  requireDomain(
    typeof input.caseId === "string" &&
      input.caseId.length > 0 &&
      typeof input.applicant === "string" &&
      input.applicant.length > 0,
    "INVALID_ID",
  );
  return {
    caseId: input.caseId,
    tenantId: input.tenantId ?? "default",
    formSlug: input.formSlug,
    formVersion: input.formVersion,
    applicant: input.applicant,
    status: "DRAFT",
    version: 1,
    data: input.initialData ? { ...input.initialData } : {},
    originals: {},
    hasOriginals: false,
    checkedVersion: null,
    manualReviewReason: null,
    correction: null,
    confirmationId: null,
    expiresAt: null,
    expiredConfirmationIds: [],
    receipts: [],
    confirmIdempotency: {},
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export function needsSpecialist(state: CaseState): boolean {
  return state.correction !== null && state.correction.state === "ESCALATED";
}

export function remindersEnabled(state: CaseState): boolean {
  return (
    state.status === "NEEDS_INFO" &&
    state.correction !== null &&
    state.correction.state === "OPEN"
  );
}

function editableState(state: CaseState): CaseStatus {
  return state.hasOriginals ? "NEEDS_INFO" : "DRAFT";
}

function moveState(
  state: CaseState,
  status: CaseStatus,
  now: number,
  overrides: Partial<CaseState> = {},
): CaseState {
  return {
    ...state,
    ...overrides,
    version: state.version + 1,
    checkedVersion: null,
    confirmationId: overrides.confirmationId ?? null,
    status,
    expiresAt: overrides.expiresAt ?? null,
    updatedAt: now,
  };
}

/**
 * Checks whether an AWAITING_CONFIRMATION deadline has passed and, if so,
 * rolls the case back to DRAFT or NEEDS_INFO exactly once.
 */
export function tickState(
  state: CaseState,
  now: number,
): { readonly state: CaseState; readonly ticked: boolean; readonly events: readonly DomainEvent[] } {
  if (state.expiresAt !== null && now >= state.expiresAt) {
    const expiredId = state.confirmationId;
    const restoredStatus = editableState(state);
    const expiredConfirmationIds =
      expiredId && !state.expiredConfirmationIds.includes(expiredId)
        ? [...state.expiredConfirmationIds, expiredId]
        : state.expiredConfirmationIds;
    const next = moveState(state, restoredStatus, now, {
      expiredConfirmationIds,
    });
    const events: DomainEvent[] = expiredId
      ? [
          {
            type: "case.confirmation_expired",
            caseId: state.caseId,
            version: next.version,
            confirmationId: expiredId,
            restoredStatus,
            at: now,
          },
        ]
      : [];
    return { state: next, ticked: true, events };
  }
  return { state, ticked: false, events: [] };
}

function checkTenant(state: CaseState, actor: Actor): void {
  if (actor.tenantId !== undefined && actor.tenantId !== state.tenantId) {
    throw new DomainError("FORBIDDEN");
  }
}

function checkOwner(state: CaseState, actor: Actor, webOnly = false): void {
  checkTenant(state, actor);
  const allowedChannel = webOnly
    ? actor.channel === "web"
    : actor.channel === "web" || actor.channel === "agent";
  requireDomain(actor.subject === state.applicant && allowedChannel, "FORBIDDEN");
}

function checkVersionAndState(
  state: CaseState,
  expectedVersion: number,
  allowedStates: readonly CaseStatus[],
  expiredState?: CaseState,
): void {
  requireDomain(expectedVersion === state.version, "VERSION_CONFLICT", { expiredState });
  requireDomain(allowedStates.includes(state.status), "INVALID_STATE", { expiredState });
}

function checkReview(
  state: CaseState,
  actor: Actor,
  expectedVersion: number,
  expiredState?: CaseState,
): void {
  checkTenant(state, actor);
  requireDomain(actor.channel === "reviewer" && actor.subject.length > 0, "FORBIDDEN");
  checkVersionAndState(state, expectedVersion, ["SUBMITTED"], expiredState);
  requireDomain(!needsSpecialist(state), "CORRECTION_ESCALATED");
}

function idempotencyScopeKey(confirmationId: string, idempotencyKey: string): string {
  return `${confirmationId}::${idempotencyKey}`;
}

/**
 * Pure domain command decision function: decide(state, command, policy, now).
 *
 * Returns immutable nextState, version, precheck issues, receipt, immutable snapshot intent,
 * and domain events. Never mutates input state or performs I/O.
 */
export function decide(
  state: CaseState,
  command: DomainCommand,
  policy: DomainPolicy,
  now: number,
): DecisionResult {
  const confirmationTtl = policy.confirmationTtlSeconds ?? DEFAULT_CONFIRMATION_TTL;
  const idempotencyTtl = policy.idempotencyTtlSeconds ?? DEFAULT_IDEMPOTENCY_TTL;
  const form = policy.form;
  const allFieldKeys = new Set(form.fields.map((f) => f.key));
  const fieldDefByKey = new Map(form.fields.map((f) => [f.key, f]));
  const manualKey = form.manualReviewFieldKey ?? "signedProof";

  // Confirm has special ordering: verify owner & key format, check idempotency cache FIRST,
  // then run expiry tick.
  if (command.type === "confirm") {
    checkOwner(state, command.actor, true);
    requireDomain(
      typeof command.confirmationId === "string" && command.confirmationId.length > 0,
      "INVALID_CONFIRMATION",
    );
    requireDomain(
      typeof command.idempotencyKey === "string" &&
        command.idempotencyKey.length >= 16 &&
        command.idempotencyKey.length <= 128,
      "INVALID_KEY",
    );

    const scopeKey = idempotencyScopeKey(command.confirmationId, command.idempotencyKey);
    const cached = state.confirmIdempotency[scopeKey];
    if (cached && now < cached.expiresAt) {
      requireDomain(command.expectedVersion === cached.expectedVersion, "IDEMPOTENCY_CONFLICT");
      return {
        nextState: state,
        version: state.version,
        changed: false,
        receipt: cached.receipt,
        idempotentReplay: true,
        events: [],
      };
    }

    const ticked = tickState(state, now);
    const current = ticked.state;
    const expiredState = ticked.ticked ? current : undefined;

    requireDomain(
      !current.expiredConfirmationIds.includes(command.confirmationId),
      "CONFIRMATION_EXPIRED",
      { expiredState },
    );
    requireDomain(
      command.expectedVersion === current.version,
      "CONFIRMATION_INVALIDATED",
      { expiredState },
    );
    requireDomain(current.status === "AWAITING_CONFIRMATION", "INVALID_STATE", {
      expiredState,
    });
    requireDomain(
      command.confirmationId === current.confirmationId,
      "CONFIRMATION_INVALIDATED",
      { expiredState },
    );

    let nextCorrection: Correction | null = current.correction;
    let escalated = false;
    if (current.correction && current.correction.state === "OPEN") {
      const missingAgain =
        current.manualReviewReason !== null &&
        current.correction.keys.includes(manualKey);
      escalated = missingAgain;
      nextCorrection = {
        ...current.correction,
        state: missingAgain ? "ESCALATED" : "CLOSED",
      };
    }

    const nextVersion = current.version + 1;
    const receiptId = typeof command.receiptId === "function" ? command.receiptId() : command.receiptId;
    const receipt: Receipt = {
      receiptId,
      caseId: current.caseId,
      version: nextVersion,
      submittedAt: now,
    };

    const nextIdempotency = {
      ...current.confirmIdempotency,
      [scopeKey]: {
        confirmationId: command.confirmationId,
        idempotencyKey: command.idempotencyKey,
        expectedVersion: command.expectedVersion,
        receipt,
        expiresAt: now + idempotencyTtl,
      },
    };

    const precheckSnapshot = evaluatePrecheck(current, form, policy.lookupAttachment);

    const nextState = moveState(current, "SUBMITTED", now, {
      originals: {},
      hasOriginals: false,
      correction: nextCorrection,
      receipts: [...current.receipts, receipt],
      confirmIdempotency: nextIdempotency,
    });

    const snapshotIntent: SnapshotIntent = {
      caseId: nextState.caseId,
      formSlug: nextState.formSlug,
      formVersion: nextState.formVersion,
      version: nextState.version,
      receiptId: receipt.receiptId,
      data: { ...nextState.data },
      manualReviewReason: nextState.manualReviewReason,
      warnings: precheckSnapshot.issues.filter((i) => i.severity === "WARNING"),
      submittedAt: now,
    };

    const events: DomainEvent[] = [
      ...ticked.events,
      {
        type: "case.submitted",
        caseId: nextState.caseId,
        version: nextState.version,
        receiptId: receipt.receiptId,
        escalated,
        at: now,
      },
    ];
    if (escalated && nextCorrection) {
      events.push({
        type: "case.correction_escalated",
        caseId: nextState.caseId,
        version: nextState.version,
        correctionId: nextCorrection.correctionId,
        at: now,
      });
    }

    return {
      nextState,
      version: nextState.version,
      changed: true,
      receipt,
      snapshotIntent,
      events,
    };
  }

  // All other commands run tick inside their check
  const ticked = tickState(state, now);
  const current = ticked.state;
  const expiredState = ticked.ticked ? current : undefined;

  switch (command.type) {
    case "edit": {
      checkOwner(current, command.actor, false);
      checkVersionAndState(
        current,
        command.expectedVersion,
        ["DRAFT", "NEEDS_INFO", "AWAITING_CONFIRMATION"],
        expiredState,
      );

      const allowedKeys = current.hasOriginals
        ? new Set(Object.keys(current.originals))
        : allFieldKeys;

      const entries = Object.entries(command.patch ?? {});
      requireDomain(
        typeof command.patch === "object" &&
          command.patch !== null &&
          entries.length > 0 &&
          entries.every(([k]) => allowedKeys.has(k)),
        "FIELD_NOT_ALLOWED",
      );

      // Enforce webOnly fields and G02 actor field-level authorization when present
      const actorAllowed = command.actor.allowedFields
        ? new Set(command.actor.allowedFields)
        : null;
      for (const [key] of entries) {
        const def = fieldDefByKey.get(key);
        if (def?.webOnly && command.actor.channel !== "web") {
          throw new DomainError("FIELD_NOT_ALLOWED", { key });
        }
        if (actorAllowed && !actorAllowed.has(key)) {
          throw new DomainError("FIELD_NOT_ALLOWED", { key });
        }
      }

      requireDomain(
        entries.every(([, v]) => typeof v === "string" && v.trim().length > 0),
        "INVALID_VALUE",
      );

      const changedKeys = entries
        .filter(([k, v]) => current.data[k] !== v)
        .map(([k]) => k);
      requireDomain(changedKeys.length > 0, "NO_CHANGE");

      const nextData = { ...current.data, ...command.patch };
      const nextManualReason =
        manualKey in command.patch ? null : current.manualReviewReason;
      const invalidatedConfirmationId = current.confirmationId ?? undefined;

      const nextState = moveState(current, editableState(current), now, {
        data: nextData,
        manualReviewReason: nextManualReason,
      });

      return {
        nextState,
        version: nextState.version,
        changed: true,
        events: [
          ...ticked.events,
          {
            type: "case.edited",
            caseId: nextState.caseId,
            version: nextState.version,
            status: nextState.status,
            changedKeys,
            invalidatedConfirmationId,
            at: now,
          },
        ],
      };
    }

    case "manualReview": {
      checkOwner(current, command.actor, false);
      requireDomain(command.actor.channel === "web", "FIELD_NOT_ALLOWED");
      checkVersionAndState(
        current,
        command.expectedVersion,
        ["DRAFT", "NEEDS_INFO", "AWAITING_CONFIRMATION"],
        expiredState,
      );
      requireDomain(
        command.reason === null || command.reason === "alternativeUnavailable",
        "INVALID_VALUE",
      );
      if (command.reason !== null) {
        const eligible =
          form.allowManualReview &&
          !(manualKey in current.data) &&
          (!current.hasOriginals || manualKey in current.originals);
        requireDomain(eligible, "EXCEPTION_NOT_ALLOWED");
      }
      requireDomain(
        (current.manualReviewReason !== null) !== (command.reason !== null),
        "NO_CHANGE",
      );

      const invalidatedConfirmationId = current.confirmationId ?? undefined;
      const nextState = moveState(current, editableState(current), now, {
        manualReviewReason: command.reason,
      });

      return {
        nextState,
        version: nextState.version,
        changed: true,
        events: [
          ...ticked.events,
          {
            type: "case.manual_review_updated",
            caseId: nextState.caseId,
            version: nextState.version,
            status: nextState.status,
            reason: command.reason,
            invalidatedConfirmationId,
            at: now,
          },
        ],
      };
    }

    case "precheck": {
      checkOwner(current, command.actor, false);
      checkVersionAndState(
        current,
        command.expectedVersion,
        ["DRAFT", "NEEDS_INFO"],
        expiredState,
      );

      const result = evaluatePrecheck(
        current,
        form,
        policy.lookupAttachment,
        command.precheckId ?? `pc_${current.version}`,
      );
      const nextCheckedVersion = result.passed ? current.version : null;
      const nextState: CaseState = {
        ...current,
        checkedVersion: nextCheckedVersion,
      };

      return {
        nextState,
        version: nextState.version,
        changed: ticked.ticked || nextCheckedVersion !== current.checkedVersion,
        precheck: result,
        events: [
          ...ticked.events,
          {
            type: "case.prechecked",
            caseId: nextState.caseId,
            version: nextState.version,
            passed: result.passed,
            issues: result.issues,
            at: now,
          },
        ],
      };
    }

    case "prepare": {
      checkOwner(current, command.actor, false);
      checkVersionAndState(
        current,
        command.expectedVersion,
        ["DRAFT", "NEEDS_INFO"],
        expiredState,
      );
      requireDomain(
        current.checkedVersion === command.expectedVersion,
        "PRECHECK_REQUIRED",
      );
      const confirmationId =
        typeof command.confirmationId === "function"
          ? command.confirmationId()
          : command.confirmationId;
      requireDomain(
        typeof confirmationId === "string" && confirmationId.length > 0,
        "INVALID_CONFIRMATION",
      );

      const expiresAt = now + confirmationTtl;
      const nextState = moveState(current, "AWAITING_CONFIRMATION", now, {
        confirmationId,
        expiresAt,
      });

      return {
        nextState,
        version: nextState.version,
        changed: true,
        events: [
          ...ticked.events,
          {
            type: "case.confirmation_prepared",
            caseId: nextState.caseId,
            version: nextState.version,
            confirmationId,
            expiresAt,
            at: now,
          },
        ],
      };
    }

    case "requestInfo": {
      checkReview(current, command.actor, command.expectedVersion, expiredState);
      const selected = [...new Set(command.targets)];
      requireDomain(
        selected.length > 0 && selected.every((k) => allFieldKeys.has(k)),
        "FIELD_NOT_ALLOWED",
      );

      const originals: Record<string, string | undefined> = {};
      for (const key of selected) {
        originals[key] = current.data[key];
      }

      const correction: Correction = {
        correctionId: command.correctionId ?? `cor_${current.version + 1}`,
        keys: selected,
        reason: command.reason ?? "",
        state: "OPEN",
        specialist: "",
        resolution: "",
      };

      const nextManualReason = selected.includes(manualKey)
        ? null
        : current.manualReviewReason;

      const nextState = moveState(current, "NEEDS_INFO", now, {
        manualReviewReason: nextManualReason,
        correction,
        originals,
        hasOriginals: true,
      });

      return {
        nextState,
        version: nextState.version,
        changed: true,
        events: [
          ...ticked.events,
          {
            type: "case.correction_requested",
            caseId: nextState.caseId,
            version: nextState.version,
            correctionId: correction.correctionId,
            keys: correction.keys,
            reason: correction.reason,
            at: now,
          },
        ],
      };
    }

    case "resolveCorrection": {
      checkTenant(current, command.actor);
      requireDomain(
        command.actor.channel === "specialist" && command.actor.subject.length > 0,
        "FORBIDDEN",
      );
      checkVersionAndState(current, command.expectedVersion, ["SUBMITTED"], expiredState);
      requireDomain(needsSpecialist(current), "INVALID_STATE");
      requireDomain(
        typeof command.resolution === "string" && command.resolution.trim().length > 0,
        "INVALID_VALUE",
      );

      const resolvedText = command.resolution.trim();
      const closedCorrection: Correction = {
        ...current.correction!,
        specialist: command.actor.subject,
        resolution: resolvedText,
        state: "CLOSED",
      };

      const nextState = moveState(current, "SUBMITTED", now, {
        correction: closedCorrection,
      });

      return {
        nextState,
        version: nextState.version,
        changed: true,
        events: [
          ...ticked.events,
          {
            type: "case.correction_resolved",
            caseId: nextState.caseId,
            version: nextState.version,
            correctionId: closedCorrection.correctionId,
            specialist: closedCorrection.specialist,
            resolution: closedCorrection.resolution,
            at: now,
          },
        ],
      };
    }

    case "accept": {
      checkReview(current, command.actor, command.expectedVersion, expiredState);
      const nextState = moveState(current, "ACCEPTED", now);
      return {
        nextState,
        version: nextState.version,
        changed: true,
        events: [
          ...ticked.events,
          {
            type: "case.accepted",
            caseId: nextState.caseId,
            version: nextState.version,
            at: now,
          },
        ],
      };
    }

    case "withdraw": {
      checkOwner(current, command.actor, true);
      checkVersionAndState(
        current,
        command.expectedVersion,
        ["DRAFT", "AWAITING_CONFIRMATION", "SUBMITTED", "NEEDS_INFO"],
        expiredState,
      );
      const closedCorrection = current.correction
        ? { ...current.correction, state: "CLOSED" as const }
        : null;
      const nextState = moveState(current, "WITHDRAWN", now, {
        correction: closedCorrection,
      });
      return {
        nextState,
        version: nextState.version,
        changed: true,
        events: [
          ...ticked.events,
          {
            type: "case.withdrawn",
            caseId: nextState.caseId,
            version: nextState.version,
            at: now,
          },
        ],
      };
    }
  }
}
