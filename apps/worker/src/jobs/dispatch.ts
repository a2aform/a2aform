// Cron 生产者：限量领取到期 outbox 事件，设置租约并投递最小消息 {tenantId,eventId}。
import type { Clock, OutboxStore, QueueProducer } from "./outbox-ports.ts";
import { newLeaseId } from "./outbox-ports.ts";

export interface DispatchOptions {
  batchLimit: number;
  leaseSeconds: number;
  producerLeaseSeconds?: number;
}

export async function dispatchDueOutbox(deps: { outbox: OutboxStore; queue: QueueProducer; now: Clock }, opts: DispatchOptions = { batchLimit: 50, leaseSeconds: 300 }) {
  const now = deps.now();
  const leaseId = `p_${newLeaseId()}`;
  const rows = await deps.outbox.leaseDue(now, leaseId, opts.leaseSeconds, opts.batchLimit);
  let queued = 0;
  let failed = 0;
  for (const r of rows) {
    try {
      await deps.queue.send({ tenantId: r.tenantId, eventId: r.eventId });
    } catch {
      failed++;
      await deps.outbox.releaseProducerLease(r.tenantId, r.eventId, leaseId, now + 60);
      continue;
    }
    // 消费者可能已先领取并进入 SENDING/SENT；此时条件更新不命中，不会覆盖更新的状态。
    if (await deps.outbox.markQueued(r.tenantId, r.eventId, leaseId)) queued++;
  }
  return { leased: rows.length, queued, failed };
}
