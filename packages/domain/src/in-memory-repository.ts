import { DomainError, type AttachmentMetadata, type CaseState, type DomainEvent, type FormDefinition, type SnapshotIntent } from "./types.ts";
import type {
  AttachmentCatalogPort,
  CaseCommitBundle,
  CaseRepositoryPort,
  Clock,
  CreateCaseIdempotencyRecord,
  FormRegistryPort,
  IdGenerator,
} from "./ports.ts";

export class ManualClock implements Clock {
  private currentSeconds: number;

  constructor(initialSeconds = 0) {
    this.currentSeconds = initialSeconds;
  }

  now(): number {
    return this.currentSeconds;
  }

  set(seconds: number): void {
    this.currentSeconds = seconds;
  }

  advance(deltaSeconds: number): number {
    this.currentSeconds += deltaSeconds;
    return this.currentSeconds;
  }
}

export class SequenceIdGenerator implements IdGenerator {
  private caseSeq = 1;
  private confirmationSeq = 23;
  private receiptSeq = 1;
  private precheckSeq = 1;
  private correctionSeq = 1;

  constructor(options?: {
    caseStart?: number;
    confirmationStart?: number;
    receiptStart?: number;
    precheckStart?: number;
    correctionStart?: number;
  }) {
    if (options?.caseStart !== undefined) this.caseSeq = options.caseStart;
    if (options?.confirmationStart !== undefined) this.confirmationSeq = options.confirmationStart;
    if (options?.receiptStart !== undefined) this.receiptSeq = options.receiptStart;
    if (options?.precheckStart !== undefined) this.precheckSeq = options.precheckStart;
    if (options?.correctionStart !== undefined) this.correctionSeq = options.correctionStart;
  }

  nextCaseId(): string {
    return `c_${String(this.caseSeq++).padStart(3, "0")}`;
  }

  nextConfirmationId(): string {
    return `cf_${this.confirmationSeq++}`;
  }

  nextReceiptId(): string {
    return `rc_${String(this.receiptSeq++).padStart(3, "0")}`;
  }

  nextPrecheckId(): string {
    return `pc_${String(this.precheckSeq++).padStart(3, "0")}`;
  }

  nextCorrectionId(): string {
    return `cor_${String(this.correctionSeq++).padStart(3, "0")}`;
  }
}

export class InMemoryFormRegistry implements FormRegistryPort {
  private readonly forms = new Map<string, Map<number, FormDefinition>>();

  publish(tenantId: string, form: FormDefinition): void {
    const key = `${tenantId}::${form.slug}`;
    let versions = this.forms.get(key);
    if (!versions) {
      versions = new Map();
      this.forms.set(key, versions);
    }
    versions.set(form.formVersion, form);
  }

  async getVersion(
    tenantId: string,
    slug: string,
    formVersion: number,
  ): Promise<FormDefinition | null> {
    return this.forms.get(`${tenantId}::${slug}`)?.get(formVersion) ?? null;
  }

  async getLatestPublished(
    tenantId: string,
    slug: string,
  ): Promise<FormDefinition | null> {
    const versions = this.forms.get(`${tenantId}::${slug}`);
    if (!versions || versions.size === 0) return null;
    let latest: FormDefinition | null = null;
    for (const form of versions.values()) {
      if (!latest || form.formVersion > latest.formVersion) {
        latest = form;
      }
    }
    return latest;
  }
}

export class InMemoryAttachmentCatalog implements AttachmentCatalogPort {
  private readonly globalItems = new Map<string, AttachmentMetadata>();
  private readonly scopedItems = new Map<string, AttachmentMetadata>();

  registerGlobal(items: readonly AttachmentMetadata[]): void {
    for (const item of items) {
      this.globalItems.set(`${item.fieldKey}::${item.attachmentId}`, item);
    }
  }

  registerForCase(tenantId: string, caseId: string, item: AttachmentMetadata): void {
    this.scopedItems.set(`${tenantId}::${caseId}::${item.fieldKey}::${item.attachmentId}`, item);
  }

  async getMetadata(
    tenantId: string,
    caseId: string,
    fieldKey: string,
    attachmentId: string,
  ): Promise<AttachmentMetadata | undefined> {
    return (
      this.scopedItems.get(`${tenantId}::${caseId}::${fieldKey}::${attachmentId}`) ??
      this.globalItems.get(`${fieldKey}::${attachmentId}`)
    );
  }

  async listCaseAttachments(
    tenantId: string,
    caseId: string,
  ): Promise<readonly AttachmentMetadata[]> {
    const prefix = `${tenantId}::${caseId}::`;
    const result: AttachmentMetadata[] = [];
    for (const [k, v] of this.scopedItems.entries()) {
      if (k.startsWith(prefix)) result.push(v);
    }
    for (const v of this.globalItems.values()) {
      result.push(v);
    }
    return result;
  }
}

export class InMemoryCaseRepository implements CaseRepositoryPort {
  private readonly cases = new Map<string, CaseState>();
  private readonly createIdempotency = new Map<string, CreateCaseIdempotencyRecord>();
  readonly snapshots: SnapshotIntent[] = [];
  readonly events: DomainEvent[] = [];

  private caseKey(tenantId: string, caseId: string): string {
    return `${tenantId}::${caseId}`;
  }

  async load(tenantId: string, caseId: string): Promise<CaseState | null> {
    return this.cases.get(this.caseKey(tenantId, caseId)) ?? null;
  }

  async listByApplicant(
    tenantId: string,
    formSlug: string,
    applicant: string,
  ): Promise<readonly CaseState[]> {
    const out: CaseState[] = [];
    for (const c of this.cases.values()) {
      if (c.tenantId === tenantId && c.formSlug === formSlug && c.applicant === applicant) {
        out.push(c);
      }
    }
    return out;
  }

  async insertCase(
    state: CaseState,
    idempotency?: CreateCaseIdempotencyRecord,
  ): Promise<void> {
    const key = this.caseKey(state.tenantId, state.caseId);
    if (this.cases.has(key)) {
      throw new DomainError("VERSION_CONFLICT");
    }
    this.cases.set(key, state);
    if (idempotency) {
      this.createIdempotency.set(idempotency.scopeKey, idempotency);
    }
  }

  async commitTransition(bundle: CaseCommitBundle): Promise<void> {
    const key = this.caseKey(bundle.nextState.tenantId, bundle.nextState.caseId);
    const existing = this.cases.get(key);
    if (!existing) {
      throw new DomainError("NOT_FOUND");
    }
    if (existing.version !== bundle.expectedVersion) {
      throw new DomainError("VERSION_CONFLICT");
    }
    this.cases.set(key, bundle.nextState);
    if (bundle.snapshotIntent) {
      this.snapshots.push(bundle.snapshotIntent);
    }
    if (bundle.events.length > 0) {
      this.events.push(...bundle.events);
    }
  }

  async findCreateIdempotency(
    scopeKey: string,
    now: number,
  ): Promise<CreateCaseIdempotencyRecord | null> {
    const rec = this.createIdempotency.get(scopeKey);
    if (!rec || now >= rec.expiresAt) return null;
    return rec;
  }

  countCases(): number {
    return this.cases.size;
  }
}
