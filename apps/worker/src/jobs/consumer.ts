// 队列消费者：验证消息，独占 SENDING，发送前重查有效性，按结果分类处理。
// 至少一次投递：已 SENT 直接确认；处理中的重复投递延后重试；不承诺恰好一次。
import type { MailProvider } from "../../../../packages/adapters/notify/mail.ts";
import type { InAppNotificationStore } from "../../../../packages/adapters/notify/inbox.ts";
import { renderNotification, resolveLocale, NOTIFICATION_KINDS, type NotificationKind } from "../../../../packages/adapters/notify/templates.ts";
import type { Clock, DeliveryJournal, NotificationValidity, NotifyMessage, OutboxStore, RecipientDirectory } from "./outbox-ports.ts";
import { newLeaseId } from "./outbox-ports.ts";

export interface QueueMessageLike<T = unknown> {
  readonly body: T;
  readonly attempts: number;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}
export interface MessageBatchLike<T = unknown> {
  readonly queue: string;
  readonly messages: readonly QueueMessageLike<T>[];
}

export interface ConsumerOptions {
  sendLeaseSeconds: number;
  reconcileDelaySeconds: number;
  maxAttempts: number;
  backoffBaseSeconds: number;
  backoffMaxSeconds: number;
}
export const DEFAULT_CONSUMER_OPTIONS: ConsumerOptions = {
  sendLeaseSeconds: 120,
  reconcileDelaySeconds: 300,
  maxAttempts: 5,
  backoffBaseSeconds: 30,
  backoffMaxSeconds: 3600,
};

export interface ConsumerDeps {
  outbox: OutboxStore;
  mail: MailProvider;
  recipients: RecipientDirectory;
  validity: NotificationValidity;
  journal: DeliveryJournal;
  now: Clock;
  /** 可选站内通知存储：未配置邮件服务或邮件失败时，用户仍可在站内追踪通知。 */
  inApp?: InAppNotificationStore;
}

export type ConsumeResult =
  | "SENT"
  | "ALREADY_DONE"
  | "BUSY"
  | "RETRY_SCHEDULED"
  | "UNKNOWN_HELD"
  | "DEAD"
  | "SUPPRESSED"
  | "INVALID_MESSAGE"
  | "NOT_FOUND";

export function backoffSeconds(attempt: number, o: ConsumerOptions): number {
  return Math.min(o.backoffMaxSeconds, o.backoffBaseSeconds * 2 ** Math.max(0, attempt - 1));
}

function parseMessage(body: unknown): NotifyMessage | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (typeof b.tenantId !== "string" || typeof b.eventId !== "string") return null;
  if (!/^[A-Za-z0-9_\-:.]{1,128}$/.test(b.tenantId) || !/^[A-Za-z0-9_\-:.]{1,128}$/.test(b.eventId)) return null;
  return { tenantId: b.tenantId, eventId: b.eventId };
}

export async function consumeNotification(deps: ConsumerDeps, body: unknown, attempts = 1, o: ConsumerOptions = DEFAULT_CONSUMER_OPTIONS): Promise<{ result: ConsumeResult; retryAfterSeconds?: number }> {
  const msg = parseMessage(body);
  if (!msg) return { result: "INVALID_MESSAGE" };
  const { tenantId, eventId } = msg;
  const row = await deps.outbox.get(tenantId, eventId);
  if (!row) return { result: "NOT_FOUND" };
  if (row.state === "SENT" || row.state === "DEAD") return { result: "ALREADY_DONE" };
  const now = deps.now();
  if (row.state === "SENDING") {
    // 处理中的重复投递，或不明结果等待对账：不并发发送，延后重试；过期租约由 Cron 对账。
    return { result: "BUSY", retryAfterSeconds: 30 };
  }
  if (row.state === "PENDING") return { result: "BUSY", retryAfterSeconds: 30 };

  const lease = `s_${newLeaseId()}`;
  if (!(await deps.outbox.claimForSending(tenantId, eventId, lease, now + o.sendLeaseSeconds))) {
    return { result: "BUSY", retryAfterSeconds: 30 };
  }
  const claimed = (await deps.outbox.get(tenantId, eventId)) ?? row;

  if (!(await deps.validity.isStillRelevant(claimed))) {
    await deps.outbox.finishObsolete(tenantId, eventId, lease);
    await deps.journal.record({ tenantId, eventId, outcome: "SUPPRESSED", detail: "NO_LONGER_RELEVANT", at: now });
    return { result: "SUPPRESSED" };
  }
  // Legacy/audit-named outbox kinds map onto the notification templates.
  const templateKind = notificationKindFor(claimed.kind, claimed.audience);
  const rcpt = await deps.recipients.resolve(claimed);
  if (!rcpt || !templateKind) {
    // 没有可用收件人或未知类型：确定无法投递，标记 DEAD 供运营查看，不影响原单。
    await deps.outbox.markDead(tenantId, eventId, lease);
    await deps.journal.record({ tenantId, eventId, outcome: "DEAD", detail: rcpt ? "UNKNOWN_KIND" : "NO_RECIPIENT", at: now });
    return { result: "DEAD" };
  }

  let rendered;
  try {
    rendered = renderNotification(templateKind!, resolveLocale(rcpt.locale, rcpt.defaultLocale), { organizationName: rcpt.organizationName, entryLink: rcpt.entryLink });
  } catch {
    await deps.outbox.markDead(tenantId, eventId, lease);
    await deps.journal.record({ tenantId, eventId, outcome: "DEAD", detail: "TEMPLATE_CONFIG_INVALID", at: now });
    return { result: "DEAD" };
  }

  // 无论邮件服务是否配置或成功，先按 (tenantId, eventId) 幂等写入站内通知，保证站内独立可查（EX-13 / AF-031）。
  if (deps.inApp) {
    await deps.inApp.upsertByEvent({
      tenantId,
      recipientId: rcpt.recipientId ?? claimed.audience,
      eventId,
      kind: templateKind,
      locale: rendered.locale,
      title: rendered.subject,
      body: rendered.text,
      entryLink: rcpt.entryLink,
      resourceId: claimed.caseId,
      emailStatus: "PENDING",
      createdAt: now,
    });
  }

  let res;
  try {
    res = await deps.mail.send({ eventId, to: rcpt.email, subject: rendered.subject, text: rendered.text });
  } catch {
    res = { outcome: "UNKNOWN" as const, reason: "PROVIDER_THREW" };
  }

  if (res.outcome === "SENT") {
    await deps.outbox.finishSent(tenantId, eventId, lease);
    await deps.inApp?.updateEmailStatus(tenantId, eventId, "SENT");
    await deps.journal.record({ tenantId, eventId, outcome: "SENT", at: now });
    return { result: "SENT" };
  }
  if (res.outcome === "UNKNOWN") {
    // 投递不明：暂停自动重发，保持 SENDING，等待按事件编号对账。
    await deps.outbox.holdUnknown(tenantId, eventId, lease, now + o.reconcileDelaySeconds);
    await deps.inApp?.updateEmailStatus(tenantId, eventId, "UNKNOWN");
    await deps.journal.record({ tenantId, eventId, outcome: "UNKNOWN", detail: res.reason, at: now });
    return { result: "UNKNOWN_HELD" };
  }
  // 明确失败：确定未送达。
  const exhausted = !res.retryable || claimed.attemptCount >= o.maxAttempts || attempts >= o.maxAttempts;
  if (exhausted) {
    await deps.outbox.markDead(tenantId, eventId, lease);
    await deps.inApp?.updateEmailStatus(tenantId, eventId, res.reason === "MAIL_NOT_CONFIGURED" ? "DISABLED" : "DEAD");
    await deps.journal.record({ tenantId, eventId, outcome: "DEAD", detail: res.reason, at: now });
    return { result: "DEAD" };
  }
  const delay = backoffSeconds(claimed.attemptCount, o);
  await deps.outbox.releaseForRetry(tenantId, eventId, lease, now + delay);
  await deps.inApp?.updateEmailStatus(tenantId, eventId, res.reason === "MAIL_NOT_CONFIGURED" ? "DISABLED" : "FAILED");
  await deps.journal.record({ tenantId, eventId, outcome: "FAILED", detail: res.reason, at: now });
  return { result: "RETRY_SCHEDULED", retryAfterSeconds: delay };
}

/** Worker queue() 入口的通知队列部分。逐条确认或重试，单条异常不影响其他消息。 */
export async function handleNotifyBatch(deps: ConsumerDeps, batch: MessageBatchLike, o: ConsumerOptions = DEFAULT_CONSUMER_OPTIONS) {
  const results: ConsumeResult[] = [];
  for (const m of batch.messages) {
    let r: { result: ConsumeResult; retryAfterSeconds?: number };
    try {
      r = await consumeNotification(deps, m.body, m.attempts, o);
    } catch {
      r = { result: "BUSY", retryAfterSeconds: 60 };
    }
    results.push(r.result);
    if (r.result === "BUSY") m.retry({ delaySeconds: r.retryAfterSeconds ?? 30 });
    else m.ack(); // 重试由 outbox 状态与 Cron 驱动，避免队列与 outbox 双重重试
  }
  return results;
}

/** Maps stored outbox kinds (including legacy names) to a notification template; null = unknown kind. */
export function notificationKindFor(kind: string, audience: string): NotificationKind | null {
  if ((NOTIFICATION_KINDS as readonly string[]).includes(kind)) return kind as NotificationKind;
  if (kind === "CORRECTION_REQUESTED") return "NEEDS_INFO";
  if (kind === "CASE_RESUBMITTED") return audience.toUpperCase() === "APPLICANT" ? "CASE_SUBMITTED" : "REVIEW_ASSIGNED";
  if (kind === "CORRECTION_ESCALATED") return audience.toUpperCase() === "APPLICANT" ? "NEEDS_INFO" : "REVIEW_ASSIGNED";
  return null;
}
