// A2A Form · G05 · 经办与发布所需的外部端口。
// G02 提供 StaffPrincipal（服务端核验后的身份），G03 提供持久化实现；G05 只依赖这些接口。
import type { Channels, FormDraft, PublishedVersion } from "../../../../packages/forms/src/model.ts";

export type StaffRole = "EDITOR" | "REVIEWER" | "ASSIGNER" | "ADMIN";

/** 只能由服务端会话解析产生，不接受请求体或查询参数自报。 */
export interface StaffPrincipal {
  tenantId: string;
  principalId: string;
  channel: "web" | "agent";
  /** 写请求须通过同源与 CSRF 校验，由 G02 判定后填入。 */
  csrfValid: boolean;
  disabled?: boolean;
}

export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  next(prefix: string): string;
}

export type CaseStatus = "DRAFT" | "AWAITING_CONFIRMATION" | "SUBMITTED" | "NEEDS_INFO" | "ACCEPTED" | "WITHDRAWN";

export interface SnapshotAttachment {
  key: string;
  attachmentId: string;
  fileName: string;
  mediaType: string;
  scanStatus: "READY" | "QUARANTINED" | "EXPIRED";
}

export interface PrecheckFinding {
  key: string;
  code: string;
  severity: "blocking" | "warning";
}

/** 一轮正式提交的不可变快照，同时是一份回执。 */
export interface SubmissionSnapshot {
  receiptId: string;
  version: number;
  submittedAt: string;
  formVersion: number;
  fields: Record<string, string | number | boolean>;
  attachments: SnapshotAttachment[];
  findings: PrecheckFinding[];
  manualReviewReason?: "alternativeUnavailable";
}

export interface CorrectionRecord {
  correctionId: string;
  sourceVersion: number;
  keys: string[];
  reason: string;
  reviewerId: string;
  state: "OPEN" | "ESCALATED" | "CLOSED";
  createdAt: string;
  specialistId?: string;
  escalatedAt?: string;
  closedAt?: string;
  closureKind?: "RESUBMITTED" | "SPECIALIST_RESOLVED" | "WITHDRAWN";
  resolutionNote?: string;
  round: number;
}

export interface AssignmentRecord {
  reviewerId: string;
  assignedVersion: number;
  assignedAt: string;
}

export interface HistoryEvent {
  at: string;
  actorId: string;
  action: string;
  fromReviewerId?: string;
  toReviewerId?: string;
  reason?: string;
  version: number;
}

/** 案件的经办侧记录。working* 是申请人尚未提交的工作副本，经办投影永不读取其内容。 */
export interface StaffCaseRecord {
  tenantId: string;
  caseId: string;
  formId: string;
  slug: string;
  applicantId: string;
  formVersion: number;
  status: CaseStatus;
  version: number;
  updatedAt: string;
  submissions: SubmissionSnapshot[];
  assignment?: AssignmentRecord;
  corrections: CorrectionRecord[];
  history: HistoryEvent[];
  workingFields?: Record<string, unknown>;
  workingAttachments?: SnapshotAttachment[];
}

export interface FormRecord {
  tenantId: string;
  formId: string;
  slug: string;
  draft: FormDraft;
  draftRevision: number;
  versions: PublishedVersion[];
  acceptingNew: boolean;
  channels: Channels;
  roles: { principalId: string; role: "EDITOR" | "REVIEWER" }[];
  assignerIds: string[];
  specialistIds: string[];
}

export interface IdempotencyRecord {
  fingerprint: string;
  status: number;
  body: unknown;
  expiresAt: number;
}

export interface AuditEntry {
  tenantId: string;
  actorId: string;
  action: string;
  target: string;
  at: string;
  requestId: string;
}

/** G03 实现。所有写入方法必须在一个原子批次内完成条件更新，条件不满足返回 false 且不产生部分写入。 */
export interface StaffStore {
  getFormBySlug(tenantId: string, slug: string): Promise<FormRecord | null>;
  listForms(tenantId: string): Promise<FormRecord[]>;
  insertForm(form: FormRecord): Promise<boolean>;
  /** 仅当 draftRevision 等于 expected 时写入并加一。 */
  saveDraft(tenantId: string, slug: string, expectedRevision: number, draft: FormDraft): Promise<boolean>;
  /** 追加不可变版本；expectedLatest 不匹配时返回 false。 */
  appendVersion(tenantId: string, slug: string, expectedLatest: number, version: PublishedVersion, channels: Channels): Promise<boolean>;
  setRuntime(tenantId: string, slug: string, patch: { acceptingNew?: boolean; channels?: Partial<Channels> }): Promise<boolean>;

  listCases(tenantId: string): Promise<StaffCaseRecord[]>;
  getCase(tenantId: string, caseId: string): Promise<StaffCaseRecord | null>;
  /** 仅当案件 version 等于 expectedVersion 且当前分配仍为 expectedAssignee 时替换记录。 */
  replaceCase(record: StaffCaseRecord, expectedVersion: number, expectedAssignee: string | undefined): Promise<boolean>;

  getIdempotency(scope: string): Promise<IdempotencyRecord | null>;
  putIdempotency(scope: string, record: IdempotencyRecord): Promise<void>;
  appendAudit(entry: AuditEntry): Promise<void>;
  /** 事务性 outbox：通知由 G07 消费，消息只含租户与事件索引。 */
  enqueueOutbox(event: { tenantId: string; kind: string; caseId?: string; slug?: string }): Promise<void>;
  counters(): Promise<{ cases: number; outbox: number; audit: number }>;
}

/** G07 实现：按提交快照引用流式读取私有原件，不暴露 R2 地址。 */
export interface SubmissionFileReader {
  read(tenantId: string, caseId: string, receiptId: string, key: string, attachmentId: string): Promise<{ bytes: Uint8Array; mediaType: string; fileName: string } | null>;
}
