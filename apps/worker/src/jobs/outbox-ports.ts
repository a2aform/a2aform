// 事务性 outbox 的消费契约。表结构对应 design/d1/001-proposed.sql 的 outbox：
// state ∈ PENDING, LEASED, QUEUED, SENDING, SENT, DEAD；去重键 (tenant_id, case_id, version, kind, audience)。
// 业务写入与 outbox 插入在同一 D1 批次中完成（G03）；本目录只负责之后的投递。

export type OutboxState = "PENDING" | "LEASED" | "QUEUED" | "SENDING" | "SENT" | "DEAD";

export interface OutboxRow {
  tenantId: string;
  eventId: string;
  caseId: string;
  version: number;
  kind: string;
  audience: string;
  state: OutboxState;
  attemptCount: number;
  nextAttemptAt: number;
  leaseId: string | null;
  leaseUntil: number | null;
}

/** 队列中只放最小消息。消费者据此回到 DB 查事件。 */
export interface NotifyMessage {
  tenantId: string;
  eventId: string;
}

export interface OutboxStore {
  get(tenantId: string, eventId: string): Promise<OutboxRow | null>;
  /** Cron：领取到期 PENDING，置 LEASED。返回领取到的行。 */
  leaseDue(now: number, leaseId: string, leaseSeconds: number, limit: number): Promise<OutboxRow[]>;
  /** 生产者投递成功后回写 QUEUED；仅当仍持有同一 producer 租约时成功（消费者可能已先一步领取）。 */
  markQueued(tenantId: string, eventId: string, producerLeaseId: string): Promise<boolean>;
  /** 生产者投递队列失败：释放租约回 PENDING 并推迟。 */
  releaseProducerLease(tenantId: string, eventId: string, producerLeaseId: string, nextAttemptAt: number): Promise<boolean>;
  /** 生产者租约过期（投递前后崩溃）：LEASED 且过期 → PENDING。 */
  reclaimExpiredProducerLeases(now: number): Promise<number>;
  /** QUEUED 太久未被消费（消息丢失）：回到 PENDING 重新投递；消费者去重保证不会重复发送已 SENT 事件。 */
  requeueStaleQueued(queuedBefore: number, now: number): Promise<number>;
  /** 消费者独占：LEASED 或 QUEUED → SENDING，attempt_count+1。 */
  claimForSending(tenantId: string, eventId: string, senderLeaseId: string, leaseUntil: number): Promise<boolean>;
  /** 以下结束操作都要求 lease_id = senderLeaseId 且 state = SENDING。 */
  finishSent(tenantId: string, eventId: string, senderLeaseId: string): Promise<boolean>;
  releaseForRetry(tenantId: string, eventId: string, senderLeaseId: string, nextAttemptAt: number): Promise<boolean>;
  markDead(tenantId: string, eventId: string, senderLeaseId: string | null): Promise<boolean>;
  /** 投递不明：保持 SENDING，把租约延长到下次对账时间，期间不自动重发。 */
  holdUnknown(tenantId: string, eventId: string, senderLeaseId: string, reconcileAt: number): Promise<boolean>;
  /** 发送前提示已失效：结束事件，不再发送。 */
  finishObsolete(tenantId: string, eventId: string, senderLeaseId: string): Promise<boolean>;
  /** SENDING 且租约过期（发送中崩溃或不明结果等待对账）。 */
  listExpiredSending(now: number, limit: number): Promise<OutboxRow[]>;
  /** 对账后：不明 → 已送达。条件：仍为 SENDING 且租约过期。 */
  reconcileToSent(tenantId: string, eventId: string, now: number): Promise<boolean>;
  reconcileToPending(tenantId: string, eventId: string, now: number, nextAttemptAt: number): Promise<boolean>;
  reconcileHold(tenantId: string, eventId: string, now: number, reconcileAt: number): Promise<boolean>;
  /** 人工重放：DEAD → PENDING，保留原事件编号。 */
  replayDead(tenantId: string, eventId: string, now: number): Promise<boolean>;
  /** 死信事件经供应商核对确认已送达：DEAD → SENT，不再重发。 */
  resolveDeadAsSent(tenantId: string, eventId: string): Promise<boolean>;
  counts(): Promise<Record<OutboxState, number>>;
}

export interface QueueProducer {
  send(message: NotifyMessage): Promise<void>;
}

/** 收件人解析。由 G03/G02 提供：按租户策略取收件地址与语言偏好。 */
export interface RecipientDirectory {
  resolve(row: OutboxRow): Promise<{
    email: string;
    recipientId?: string;
    locale?: string | null;
    organizationName: string;
    entryLink: string;
    defaultLocale?: string | null;
  } | null>;
}

/** 发送前重查提醒是否因补件关闭、撤回或转专员而失效。 */
export interface NotificationValidity {
  isStillRelevant(row: OutboxRow): Promise<boolean>;
}

/**
 * G07 侧记录：投递结果分类、抑制原因、死信与人工重放审计。
 * 候选 outbox 表没有 UNKNOWN/对账列，需 G03 决定持久化方式（见交付说明）。
 * 只能存事件编号、类别与时间，不存邮件正文或地址。
 */
export interface DeliveryJournal {
  record(entry: { tenantId: string; eventId: string; outcome: "SENT" | "FAILED" | "UNKNOWN" | "SUPPRESSED" | "DEAD" | "REPLAYED" | "RECONCILED"; detail?: string; operatorId?: string; at: number }): Promise<void>;
  lastOutcome(tenantId: string, eventId: string): Promise<string | null>;
}

export class MemoryJournal implements DeliveryJournal {
  entries: { tenantId: string; eventId: string; outcome: string; detail?: string; operatorId?: string; at: number }[] = [];
  async record(e: { tenantId: string; eventId: string; outcome: "SENT" | "FAILED" | "UNKNOWN" | "SUPPRESSED" | "DEAD" | "REPLAYED" | "RECONCILED"; detail?: string; operatorId?: string; at: number }) {
    this.entries.push({ ...e });
  }
  async lastOutcome(t: string, id: string) {
    const e = [...this.entries].reverse().find((x) => x.tenantId === t && x.eventId === id);
    return e?.outcome ?? null;
  }
}

export type Clock = () => number;
export const newLeaseId = () => {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
};
