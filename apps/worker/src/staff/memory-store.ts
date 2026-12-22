// A2A Form · G05 · 内存测试替身（mock）。模拟 G03 仓储的条件更新语义，供人事操作与发布自检先行联调。
import type { Channels, FormDraft, PublishedVersion } from "../../../../packages/forms/src/model.ts";
import type { AuditEntry, FormRecord, IdempotencyRecord, StaffCaseRecord, StaffStore, SubmissionFileReader } from "./ports.ts";

const clone = <T>(v: T): T => structuredClone(v);

export class MemoryStaffStore implements StaffStore {
  forms = new Map<string, FormRecord>();
  cases = new Map<string, StaffCaseRecord>();
  idem = new Map<string, IdempotencyRecord>();
  audit: AuditEntry[] = [];
  outbox: { tenantId: string; kind: string; caseId?: string; slug?: string }[] = [];
  writes = 0;

  private fk(t: string, slug: string) { return t + "/" + slug; }
  private ck(t: string, c: string) { return t + "/" + c; }

  async getFormBySlug(t: string, slug: string) { const f = this.forms.get(this.fk(t, slug)); return f ? clone(f) : null; }
  async listForms(t: string) { return [...this.forms.values()].filter((f) => f.tenantId === t).map(clone); }
  async insertForm(form: FormRecord) {
    const k = this.fk(form.tenantId, form.slug);
    if (this.forms.has(k)) return false;
    this.forms.set(k, clone(form)); this.writes++; return true;
  }
  async saveDraft(t: string, slug: string, expected: number, draft: FormDraft) {
    const f = this.forms.get(this.fk(t, slug));
    if (!f || f.draftRevision !== expected) return false;
    f.draft = clone(draft); f.draftRevision = expected + 1; this.writes++; return true;
  }
  async appendVersion(t: string, slug: string, expectedLatest: number, version: PublishedVersion, channels: Channels) {
    const f = this.forms.get(this.fk(t, slug));
    if (!f) return false;
    const latest = f.versions.reduce((m, v) => Math.max(m, v.formVersion), 0);
    if (latest !== expectedLatest || version.formVersion !== latest + 1) return false;
    f.versions.push(clone(version)); f.channels = { ...channels }; this.writes++; return true;
  }
  async setRuntime(t: string, slug: string, patch: { acceptingNew?: boolean; channels?: Partial<Channels> }) {
    const f = this.forms.get(this.fk(t, slug));
    if (!f) return false;
    if (patch.acceptingNew !== undefined) f.acceptingNew = patch.acceptingNew;
    if (patch.channels) f.channels = { ...f.channels, ...patch.channels, web: true };
    this.writes++; return true;
  }
  async listCases(t: string) { return [...this.cases.values()].filter((c) => c.tenantId === t).map(clone); }
  async getCase(t: string, caseId: string) { const c = this.cases.get(this.ck(t, caseId)); return c ? clone(c) : null; }
  async replaceCase(record: StaffCaseRecord, expectedVersion: number, expectedAssignee: string | undefined) {
    const cur = this.cases.get(this.ck(record.tenantId, record.caseId));
    if (!cur || cur.version !== expectedVersion || cur.assignment?.reviewerId !== expectedAssignee) return false;
    this.cases.set(this.ck(record.tenantId, record.caseId), clone(record)); this.writes++; return true;
  }
  async getIdempotency(scope: string) { const r = this.idem.get(scope); return r ? clone(r) : null; }
  async putIdempotency(scope: string, record: IdempotencyRecord) { this.idem.set(scope, clone(record)); }
  async appendAudit(entry: AuditEntry) { this.audit.push(clone(entry)); }
  async enqueueOutbox(event: { tenantId: string; kind: string; caseId?: string; slug?: string }) { this.outbox.push(clone(event)); }
  async counters() { return { cases: this.cases.size, outbox: this.outbox.length, audit: this.audit.length }; }

  seedCase(record: StaffCaseRecord) { this.cases.set(this.ck(record.tenantId, record.caseId), clone(record)); }
}

export class MemoryFileReader implements SubmissionFileReader {
  files = new Map<string, { bytes: Uint8Array; mediaType: string; fileName: string }>();
  reads = 0;
  put(tenantId: string, caseId: string, receiptId: string, key: string, attachmentId: string, fileName: string, mediaType = "application/pdf") {
    this.files.set([tenantId, caseId, receiptId, key, attachmentId].join("|"), { bytes: new TextEncoder().encode("%PDF-1.4 synthetic " + fileName), mediaType, fileName });
  }
  async read(tenantId: string, caseId: string, receiptId: string, key: string, attachmentId: string) {
    this.reads++;
    return this.files.get([tenantId, caseId, receiptId, key, attachmentId].join("|")) ?? null;
  }
}
