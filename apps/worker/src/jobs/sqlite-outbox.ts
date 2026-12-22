// 基于 SQL 的 outbox 存储，使用与 D1 相同语义的条件 UPDATE。
// 通过最小执行器接口适配：测试用 node:sqlite，Worker 中可由 G03 的 D1 封装实现。
import type { OutboxRow, OutboxState, OutboxStore } from "./outbox-ports.ts";

export interface SqlExecutor {
  /** 执行并返回受影响行数。 */
  run(sql: string, params: (string | number | null)[]): Promise<number>;
  all<T = Record<string, unknown>>(sql: string, params: (string | number | null)[]): Promise<T[]>;
}

type Db = {
  tenant_id: string; event_id: string; case_id: string; version: number; kind: string; audience: string;
  state: OutboxState; attempt_count: number; next_attempt_at: number; lease_id: string | null; lease_until: number | null;
};
const map = (d: Db): OutboxRow => ({
  tenantId: d.tenant_id, eventId: d.event_id, caseId: d.case_id, version: d.version, kind: d.kind, audience: d.audience,
  state: d.state, attemptCount: d.attempt_count, nextAttemptAt: d.next_attempt_at, leaseId: d.lease_id, leaseUntil: d.lease_until,
});

export class SqlOutboxStore implements OutboxStore {
  private db: SqlExecutor;
  constructor(db: SqlExecutor) {
    this.db = db;
  }
  async get(t: string, e: string) {
    const r = await this.db.all<Db>("SELECT * FROM outbox WHERE tenant_id=?1 AND event_id=?2", [t, e]);
    return r[0] ? map(r[0]) : null;
  }
  async leaseDue(now: number, leaseId: string, leaseSeconds: number, limit: number) {
    // 先选出候选，再逐条条件更新；只有更新成功的行才算领取。全局扫描只取最小标识，随后按租户处理。
    const cand = await this.db.all<{ tenant_id: string; event_id: string }>(
      "SELECT tenant_id, event_id FROM outbox WHERE state='PENDING' AND next_attempt_at<=?1 ORDER BY next_attempt_at LIMIT ?2", [now, limit]);
    const out: OutboxRow[] = [];
    for (const c of cand) {
      const n = await this.db.run(
        "UPDATE outbox SET state='LEASED', lease_id=?3, lease_until=?4 WHERE tenant_id=?1 AND event_id=?2 AND state='PENDING'",
        [c.tenant_id, c.event_id, leaseId, now + leaseSeconds]);
      if (n === 1) {
        const row = await this.get(c.tenant_id, c.event_id);
        if (row) out.push(row);
      }
    }
    return out;
  }
  markQueued(t: string, e: string, lease: string) {
    return this.db.run("UPDATE outbox SET state='QUEUED', lease_id=NULL, lease_until=NULL WHERE tenant_id=?1 AND event_id=?2 AND state='LEASED' AND lease_id=?3", [t, e, lease]).then((n) => n === 1);
  }
  releaseProducerLease(t: string, e: string, lease: string, next: number) {
    return this.db.run("UPDATE outbox SET state='PENDING', lease_id=NULL, lease_until=NULL, next_attempt_at=?4 WHERE tenant_id=?1 AND event_id=?2 AND state='LEASED' AND lease_id=?3", [t, e, lease, next]).then((n) => n === 1);
  }
  reclaimExpiredProducerLeases(now: number) {
    return this.db.run("UPDATE outbox SET state='PENDING', lease_id=NULL, lease_until=NULL WHERE state='LEASED' AND lease_until<=?1", [now]);
  }
  async requeueStaleQueued(_before: number, _now: number) {
    // 候选表没有 queued_at 列。重复入队对消费者是安全的（SENT 直接确认，SENDING 延后重试）。
    // 这里不自动重投 QUEUED，避免无界重复；由 DLQ/运营排查长期 QUEUED。
    return 0;
  }
  claimForSending(t: string, e: string, lease: string, until: number) {
    return this.db.run(
      "UPDATE outbox SET state='SENDING', lease_id=?3, lease_until=?4, attempt_count=attempt_count+1 WHERE tenant_id=?1 AND event_id=?2 AND state IN ('LEASED','QUEUED')",
      [t, e, lease, until]).then((n) => n === 1);
  }
  private end(t: string, e: string, lease: string, set: string, extra: (string | number | null)[] = []) {
    return this.db.run(`UPDATE outbox SET ${set} WHERE tenant_id=?1 AND event_id=?2 AND state='SENDING' AND lease_id=?3`, [t, e, lease, ...extra]).then((n) => n === 1);
  }
  finishSent(t: string, e: string, l: string) {
    return this.end(t, e, l, "state='SENT', lease_id=NULL, lease_until=NULL");
  }
  finishObsolete(t: string, e: string, l: string) {
    return this.finishSent(t, e, l);
  }
  releaseForRetry(t: string, e: string, l: string, next: number) {
    return this.end(t, e, l, "state='PENDING', lease_id=NULL, lease_until=NULL, next_attempt_at=?4", [next]);
  }
  markDead(t: string, e: string, l: string | null) {
    if (l === null) return this.db.run("UPDATE outbox SET state='DEAD', lease_id=NULL, lease_until=NULL WHERE tenant_id=?1 AND event_id=?2 AND state<>'SENT'", [t, e]).then((n) => n === 1);
    return this.end(t, e, l, "state='DEAD', lease_id=NULL, lease_until=NULL");
  }
  holdUnknown(t: string, e: string, l: string, at: number) {
    return this.end(t, e, l, "lease_until=?4", [at]);
  }
  async listExpiredSending(now: number, limit: number) {
    return (await this.db.all<Db>("SELECT * FROM outbox WHERE state='SENDING' AND lease_until<=?1 ORDER BY lease_until LIMIT ?2", [now, limit])).map(map);
  }
  private expired(t: string, e: string, now: number, set: string, extra: (string | number | null)[] = []) {
    return this.db.run(`UPDATE outbox SET ${set} WHERE tenant_id=?1 AND event_id=?2 AND state='SENDING' AND lease_until<=?3`, [t, e, now, ...extra]).then((n) => n === 1);
  }
  reconcileToSent(t: string, e: string, now: number) {
    return this.expired(t, e, now, "state='SENT', lease_id=NULL, lease_until=NULL");
  }
  reconcileToPending(t: string, e: string, now: number, next: number) {
    return this.expired(t, e, now, "state='PENDING', lease_id=NULL, lease_until=NULL, next_attempt_at=?4", [next]);
  }
  reconcileHold(t: string, e: string, now: number, at: number) {
    return this.expired(t, e, now, "lease_until=?4", [at]);
  }
  replayDead(t: string, e: string, now: number) {
    return this.db.run("UPDATE outbox SET state='PENDING', next_attempt_at=?3 WHERE tenant_id=?1 AND event_id=?2 AND state='DEAD'", [t, e, now]).then((n) => n === 1);
  }
  resolveDeadAsSent(t: string, e: string) {
    return this.db.run("UPDATE outbox SET state='SENT' WHERE tenant_id=?1 AND event_id=?2 AND state='DEAD'", [t, e]).then((n) => n === 1);
  }
  async counts() {
    const c = { PENDING: 0, LEASED: 0, QUEUED: 0, SENDING: 0, SENT: 0, DEAD: 0 } as Record<OutboxState, number>;
    for (const r of await this.db.all<{ state: OutboxState; n: number }>("SELECT state, COUNT(*) AS n FROM outbox GROUP BY state", [])) c[r.state] = Number(r.n);
    return c;
  }
}

/** node:sqlite 执行器（仅测试/本地）。 */
export function nodeSqliteExecutor(db: { prepare(sql: string): { run(...p: unknown[]): { changes: number | bigint }; all(...p: unknown[]): unknown[] } }): SqlExecutor {
  return {
    async run(sql, params) {
      return Number(db.prepare(sql).run(...params).changes);
    },
    async all<T>(sql: string, params: (string | number | null)[]) {
      return db.prepare(sql).all(...params) as T[];
    },
  };
}
