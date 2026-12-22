import {
  createInitialCaseState,
  decide,
  needsSpecialist,
  remindersEnabled,
  tickState,
} from "./decide.ts";
import { lookupReferenceAttachment, RELOCATION_FORM_V3 } from "./forms/relocation.ts";
import {
  DomainError,
  type Actor,
  type AttachmentLookup,
  type CaseState,
  type CaseStatus,
  type Correction,
  type DomainCommand,
  type DomainEvent,
  type DomainPolicy,
  type FormDefinition,
  type ManualReviewReason,
  type PrecheckIssueCode,
  type Receipt,
  type SnapshotIntent,
} from "./types.ts";

export interface CaseFlowOptions {
  readonly caseId: string;
  readonly applicant: string;
  readonly tenantId?: string;
  readonly now?: () => number;
  readonly allowManual?: boolean;
  readonly form?: FormDefinition;
  readonly lookupAttachment?: AttachmentLookup;
  readonly newConfirmationId?: () => string;
  readonly newReceiptId?: () => string;
}

/**
 * Ergonomic stateful wrapper over pure decide(), maintaining 1:1 behavioral parity
 * with reference/flow.py while exposing snapshots and domain events.
 */
export class CaseFlow {
  private currentState: CaseState;
  private readonly clock: () => number;
  private readonly policy: DomainPolicy;
  private readonly nextConfirmationId: () => string;
  private readonly nextReceiptId: () => string;
  private receiptCounter = 1;
  readonly events: DomainEvent[] = [];
  readonly snapshots: SnapshotIntent[] = [];

  constructor(options: CaseFlowOptions) {
    this.clock = options.now ?? (() => Math.floor(Date.now() / 1000));
    const baseForm = options.form ?? RELOCATION_FORM_V3;
    const form: FormDefinition =
      options.allowManual === undefined
        ? baseForm
        : { ...baseForm, allowManualReview: options.allowManual };
    this.policy = {
      form,
      lookupAttachment: options.lookupAttachment ?? lookupReferenceAttachment,
    };
    this.nextConfirmationId =
      options.newConfirmationId ?? (() => crypto.randomUUID());
    this.nextReceiptId =
      options.newReceiptId ?? (() => `rc_${String(this.receiptCounter++).padStart(3, "0")}`);

    this.currentState = createInitialCaseState({
      caseId: options.caseId,
      tenantId: options.tenantId,
      formSlug: form.slug,
      formVersion: form.formVersion,
      applicant: options.applicant,
      now: this.clock(),
    });
  }

  get caseId(): string {
    return this.currentState.caseId;
  }

  get applicant(): string {
    return this.currentState.applicant;
  }

  get state(): CaseStatus {
    return this.currentState.status;
  }

  get version(): number {
    return this.currentState.version;
  }

  get expiresAt(): number | null {
    return this.currentState.expiresAt;
  }

  get confirmationId(): string | null {
    return this.currentState.confirmationId;
  }

  get correction(): Correction | null {
    return this.currentState.correction;
  }

  get receipts(): readonly Receipt[] {
    return this.currentState.receipts;
  }

  get data(): Readonly<Record<string, string>> {
    return this.currentState.data;
  }

  get needsSpecialist(): boolean {
    return needsSpecialist(this.currentState);
  }

  get remindersEnabled(): boolean {
    return remindersEnabled(this.currentState);
  }

  get snapshot(): CaseState {
    return this.currentState;
  }

  tick(): void {
    const res = tickState(this.currentState, this.clock());
    if (res.ticked) {
      this.currentState = res.state;
      this.events.push(...res.events);
    }
  }

  private run(command: DomainCommand) {
    try {
      const result = decide(this.currentState, command, this.policy, this.clock());
      this.currentState = result.nextState;
      if (result.snapshotIntent) this.snapshots.push(result.snapshotIntent);
      if (result.events.length > 0) this.events.push(...result.events);
      return result;
    } catch (err) {
      if (err instanceof DomainError && err.expiredState) {
        this.currentState = err.expiredState;
      }
      throw err;
    }
  }

  edit(actor: Actor, expectedVersion: number, patch: Readonly<Record<string, string>>): number {
    return this.run({ type: "edit", actor, expectedVersion, patch }).version;
  }

  manualReview(actor: Actor, expectedVersion: number, reason: ManualReviewReason): number {
    return this.run({ type: "manualReview", actor, expectedVersion, reason }).version;
  }

  precheck(actor: Actor, expectedVersion: number): Readonly<Record<string, PrecheckIssueCode>> {
    const res = this.run({ type: "precheck", actor, expectedVersion });
    return res.precheck!.issueMap;
  }

  prepare(actor: Actor, expectedVersion: number): number {
    return this.run({
      type: "prepare",
      actor,
      expectedVersion,
      confirmationId: () => this.nextConfirmationId(),
    }).version;
  }

  confirm(
    actor: Actor,
    expectedVersion: number,
    idempotencyKey: string,
    confirmationId: string,
  ): Receipt {
    const res = this.run({
      type: "confirm",
      actor,
      expectedVersion,
      idempotencyKey,
      confirmationId,
      receiptId: () => this.nextReceiptId(),
    });
    return res.receipt!;
  }

  requestInfo(
    actor: Actor,
    expectedVersion: number,
    targets: readonly string[],
    reason = "",
  ): number {
    return this.run({ type: "requestInfo", actor, expectedVersion, targets, reason }).version;
  }

  resolveCorrection(actor: Actor, expectedVersion: number, resolution: string): number {
    return this.run({ type: "resolveCorrection", actor, expectedVersion, resolution }).version;
  }

  accept(actor: Actor, expectedVersion: number): number {
    return this.run({ type: "accept", actor, expectedVersion }).version;
  }

  withdraw(actor: Actor, expectedVersion: number): number {
    return this.run({ type: "withdraw", actor, expectedVersion }).version;
  }
}
