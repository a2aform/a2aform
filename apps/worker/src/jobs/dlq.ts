// 死信处理：死信消息只登记可见状态，不自动重发。人工重放使用原事件编号，并记录操作人。
import type { MailProvider } from "../../../../packages/adapters/notify/mail.ts";
import type { Clock, DeliveryJournal, OutboxStore } from "./outbox-ports.ts";
import type { MessageBatchLike } from "./consumer.ts";

export async function handleDeadLetterBatch(deps: { outbox: OutboxStore; journal: DeliveryJournal; now: Clock }, batch: MessageBatchLike) {
  const seen: { tenantId: string; eventId: string; state: string | null }[] = [];
  for (const m of batch.messages) {
    const b = m.body as { tenantId?: unknown; eventId?: unknown } | null;
    if (b && typeof b.tenantId === "string" && typeof b.eventId === "string") {
      const row = await deps.outbox.get(b.tenantId, b.eventId);
      if (row && row.state !== "SENT" && row.state !== "DEAD" && row.state !== "SENDING") {
        await deps.outbox.markDead(b.tenantId, b.eventId, null);
      }
      await deps.journal.record({ tenantId: b.tenantId, eventId: b.eventId, outcome: "DEAD", detail: "DLQ", at: deps.now() });
      seen.push({ tenantId: b.tenantId, eventId: b.eventId, state: (await deps.outbox.get(b.tenantId, b.eventId))?.state ?? null });
    }
    m.ack();
  }
  return seen;
}

export type ReplayResult = "REQUEUED" | "ALREADY_DELIVERED" | "NOT_DEAD" | "NOT_FOUND" | "UNKNOWN_HELD" | "OPERATOR_REQUIRED";

/**
 * 运营人员按原事件编号人工重放。先核对供应商结果：已送达则登记 SENT；不明则不重放。
 * 只补发通知，不改变申请、回执或版本。
 */
export async function replayDeadEvent(
  deps: { outbox: OutboxStore; mail: MailProvider; journal: DeliveryJournal; now: Clock },
  input: { tenantId: string; eventId: string; operatorId: string },
): Promise<ReplayResult> {
  if (!input.operatorId) return "OPERATOR_REQUIRED";
  const row = await deps.outbox.get(input.tenantId, input.eventId);
  if (!row) return "NOT_FOUND";
  if (row.state === "SENT") return "ALREADY_DELIVERED";
  if (row.state !== "DEAD") return "NOT_DEAD";
  let status;
  try {
    status = await deps.mail.lookup(input.eventId);
  } catch {
    status = "UNKNOWN";
  }
  if (status === "UNKNOWN") return "UNKNOWN_HELD";
  if (status === "DELIVERED") {
    // 供应商确认已送达：不重发，登记 SENT。
    await deps.outbox.resolveDeadAsSent(input.tenantId, input.eventId);
    await deps.journal.record({ tenantId: input.tenantId, eventId: input.eventId, outcome: "RECONCILED", detail: "DELIVERED_WHILE_DEAD", operatorId: input.operatorId, at: deps.now() });
    return "ALREADY_DELIVERED";
  }
  if (!(await deps.outbox.replayDead(input.tenantId, input.eventId, deps.now()))) return "NOT_DEAD";
  await deps.journal.record({ tenantId: input.tenantId, eventId: input.eventId, outcome: "REPLAYED", operatorId: input.operatorId, at: deps.now() });
  return "REQUEUED";
}
