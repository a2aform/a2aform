// 内存 outbox 替身，语义与 sqlite-outbox.ts 的条件更新一致。
import type { OutboxRow, OutboxState, OutboxStore, QueueProducer } from "./outbox-ports.ts";

export class MemoryOutboxStore implements OutboxStore {
  rows = new Map<string, OutboxRow>();
  queuedAt = new Map<string, number>();
  now: () => number;
  constructor(now: () => number = () => 0) {
    this.now = now;
  }
  private k(t: string, e: string) {
    return `${t}|${e}`;
  }
  /** 模拟业务事务写入唯一事件；重复业务事件按去重键忽略。 */
  insert(row: Pick<OutboxRow, "tenantId" | "eventId" | "caseId" | "version" | "kind" | "audience"> & Partial<OutboxRow>): boolean {
    for (const r of this.rows.values()) {
      if (r.tenantId === row.tenantId && r.caseId === row.caseId && r.version === row.version && r.kind === row.kind && r.audience === row.audience) return false;
    }
    this.rows.set(this.k(row.tenantId, row.eventId), {
      state: "PENDING", attemptCount: 0, nextAttemptAt: 0, leaseId: null, leaseUntil: null, ...row,
    });
    return true;
  }
  state(t: string, e: string) {
    return this.rows.get(this.k(t, e))?.state;
  }
  async get(t: string, e: string) {
    const r = this.rows.get(this.k(t, e));
    return r ? { ...r } : null;
  }
  async leaseDue(now: number, leaseId: string, leaseSeconds: number, limit: number) {
    const due = [...this.rows.values()].filter((r) => r.state === "PENDING" && r.nextAttemptAt <= now).sort((a, b) => a.nextAttemptAt - b.nextAttemptAt).slice(0, limit);
    for (const r of due) Object.assign(r, { state: "LEASED", leaseId, leaseUntil: now + leaseSeconds });
    return due.map((r) => ({ ...r }));
  }
  async markQueued(t: string, e: string, lease: string) {
    const r = this.rows.get(this.k(t, e));
    if (!r || r.state !== "LEASED" || r.leaseId !== lease) return false;
    Object.assign(r, { state: "QUEUED", leaseId: null, leaseUntil: null });
    this.queuedAt.set(this.k(t, e), this.now());
    return true;
  }
  async releaseProducerLease(t: string, e: string, lease: string, next: number) {
    const r = this.rows.get(this.k(t, e));
    if (!r || r.state !== "LEASED" || r.leaseId !== lease) return false;
    Object.assign(r, { state: "PENDING", leaseId: null, leaseUntil: null, nextAttemptAt: next });
    return true;
  }
  async reclaimExpiredProducerLeases(now: number) {
    let n = 0;
    for (const r of this.rows.values()) if (r.state === "LEASED" && (r.leaseUntil ?? 0) <= now) {
      Object.assign(r, { state: "PENDING", leaseId: null, leaseUntil: null });
      n++;
    }
    return n;
  }
  async requeueStaleQueued(before: number, _now: number) {
    let n = 0;
    for (const [k, r] of this.rows) if (r.state === "QUEUED" && (this.queuedAt.get(k) ?? 0) <= before) {
      r.state = "PENDING";
      n++;
    }
    return n;
  }
  async claimForSending(t: string, e: string, lease: string, until: number) {
    const r = this.rows.get(this.k(t, e));
    if (!r || (r.state !== "LEASED" && r.state !== "QUEUED")) return false;
    Object.assign(r, { state: "SENDING", leaseId: lease, leaseUntil: until, attemptCount: r.attemptCount + 1 });
    return true;
  }
  private end(t: string, e: string, lease: string, patch: Partial<OutboxRow>) {
    const r = this.rows.get(this.k(t, e));
    if (!r || r.state !== "SENDING" || r.leaseId !== lease) return false;
    Object.assign(r, patch);
    return true;
  }
  async finishSent(t: string, e: string, l: string) {
    return this.end(t, e, l, { state: "SENT", leaseId: null, leaseUntil: null });
  }
  async finishObsolete(t: string, e: string, l: string) {
    return this.end(t, e, l, { state: "SENT", leaseId: null, leaseUntil: null });
  }
  async releaseForRetry(t: string, e: string, l: string, next: number) {
    return this.end(t, e, l, { state: "PENDING", leaseId: null, leaseUntil: null, nextAttemptAt: next });
  }
  async markDead(t: string, e: string, l: string | null) {
    const r = this.rows.get(this.k(t, e));
    if (!r || r.state === "SENT") return false;
    if (l !== null && (r.state !== "SENDING" || r.leaseId !== l)) return false;
    Object.assign(r, { state: "DEAD", leaseId: null, leaseUntil: null });
    return true;
  }
  async holdUnknown(t: string, e: string, l: string, at: number) {
    return this.end(t, e, l, { leaseUntil: at });
  }
  async listExpiredSending(now: number, limit: number) {
    return [...this.rows.values()].filter((r) => r.state === "SENDING" && (r.leaseUntil ?? 0) <= now).slice(0, limit).map((r) => ({ ...r }));
  }
  private expiredSending(t: string, e: string, now: number) {
    const r = this.rows.get(this.k(t, e));
    return r && r.state === "SENDING" && (r.leaseUntil ?? 0) <= now ? r : null;
  }
  async reconcileToSent(t: string, e: string, now: number) {
    const r = this.expiredSending(t, e, now);
    if (!r) return false;
    Object.assign(r, { state: "SENT", leaseId: null, leaseUntil: null });
    return true;
  }
  async reconcileToPending(t: string, e: string, now: number, next: number) {
    const r = this.expiredSending(t, e, now);
    if (!r) return false;
    Object.assign(r, { state: "PENDING", leaseId: null, leaseUntil: null, nextAttemptAt: next });
    return true;
  }
  async reconcileHold(t: string, e: string, now: number, at: number) {
    const r = this.expiredSending(t, e, now);
    if (!r) return false;
    r.leaseUntil = at;
    return true;
  }
  async replayDead(t: string, e: string, now: number) {
    const r = this.rows.get(this.k(t, e));
    if (!r || r.state !== "DEAD") return false;
    Object.assign(r, { state: "PENDING", nextAttemptAt: now });
    return true;
  }
  async resolveDeadAsSent(t: string, e: string) {
    const r = this.rows.get(this.k(t, e));
    if (!r || r.state !== "DEAD") return false;
    r.state = "SENT";
    return true;
  }
  async counts() {
    const c = { PENDING: 0, LEASED: 0, QUEUED: 0, SENDING: 0, SENT: 0, DEAD: 0 } as Record<OutboxState, number>;
    for (const r of this.rows.values()) c[r.state]++;
    return c;
  }
}

export class MemoryQueue implements QueueProducer {
  messages: { tenantId: string; eventId: string }[] = [];
  failNext = false;
  async send(m: { tenantId: string; eventId: string }) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("QUEUE_UNAVAILABLE");
    }
    this.messages.push({ ...m });
  }
  drain() {
    return this.messages.splice(0);
  }
}
