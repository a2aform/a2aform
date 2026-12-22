// 对账：超时的 SENDING 租约（发送中崩溃或投递不明）先按事件编号查供应商结果。
// 已送达 → SENT；确认未送达 → PENDING 重试（超过上限 → DEAD）；仍不明 → 继续等待，不自动重发。
import type { MailProvider } from "../../../../packages/adapters/notify/mail.ts";
import type { Clock, DeliveryJournal, OutboxStore } from "./outbox-ports.ts";

export async function reconcileExpiredSending(
  deps: { outbox: OutboxStore; mail: MailProvider; journal: DeliveryJournal; now: Clock },
  opts: { limit: number; reconcileDelaySeconds: number; maxAttempts: number; retryDelaySeconds: number } = { limit: 50, reconcileDelaySeconds: 300, maxAttempts: 5, retryDelaySeconds: 60 },
) {
  const now = deps.now();
  const report = { checked: 0, sent: 0, retried: 0, dead: 0, stillUnknown: 0 };
  for (const row of await deps.outbox.listExpiredSending(now, opts.limit)) {
    report.checked++;
    let status;
    try {
      status = await deps.mail.lookup(row.eventId);
    } catch {
      status = "UNKNOWN";
    }
    if (status === "DELIVERED") {
      if (await deps.outbox.reconcileToSent(row.tenantId, row.eventId, now)) {
        report.sent++;
        await deps.journal.record({ tenantId: row.tenantId, eventId: row.eventId, outcome: "RECONCILED", detail: "DELIVERED", at: now });
      }
    } else if (status === "NOT_DELIVERED") {
      if (row.attemptCount >= opts.maxAttempts) {
        if (await deps.outbox.markDead(row.tenantId, row.eventId, null)) {
          report.dead++;
          await deps.journal.record({ tenantId: row.tenantId, eventId: row.eventId, outcome: "DEAD", detail: "NOT_DELIVERED_EXHAUSTED", at: now });
        }
      } else if (await deps.outbox.reconcileToPending(row.tenantId, row.eventId, now, now + opts.retryDelaySeconds)) {
        report.retried++;
        await deps.journal.record({ tenantId: row.tenantId, eventId: row.eventId, outcome: "RECONCILED", detail: "NOT_DELIVERED", at: now });
      }
    } else {
      await deps.outbox.reconcileHold(row.tenantId, row.eventId, now, now + opts.reconcileDelaySeconds);
      report.stillUnknown++;
    }
  }
  return report;
}
