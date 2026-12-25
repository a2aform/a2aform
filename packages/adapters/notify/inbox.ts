// 站内通知中心与本地模拟邮件收件箱（EX-13 / AF-031）：
// 1. 未配置邮件服务或邮件发送失败时，站内通知独立落库并可按租户与收件人查询；
// 2. 按 (tenantId, eventId) 严格幂等，队列重复投递绝不产生重复站内通知；
// 3. 测试环境统一使用本地 MockMailInbox，绝不向真实外部地址发信。

import { StubMailProvider, type OutgoingMail } from "./mail.ts";
import type { Locale, NotificationKind } from "./templates.ts";

export type InAppEmailDeliveryStatus = "PENDING" | "SENT" | "FAILED" | "DISABLED" | "DEAD" | "UNKNOWN";

export interface InAppNotification {
  notificationId: string;
  tenantId: string;
  recipientId: string;
  eventId: string;
  kind: NotificationKind;
  locale: Locale;
  title: string;
  body: string;
  entryLink: string;
  resourceId?: string;
  emailStatus: InAppEmailDeliveryStatus;
  createdAt: number;
  readAt: number | null;
}

export interface InAppNotificationStore {
  /** 按 (tenantId, eventId) 幂等写入站内通知；若已存在则返回已有记录不重复创建。 */
  upsertByEvent(input: Omit<InAppNotification, "notificationId" | "readAt">): Promise<{ created: boolean; notification: InAppNotification }>;
  updateEmailStatus(tenantId: string, eventId: string, status: InAppEmailDeliveryStatus): Promise<boolean>;
  listForRecipient(tenantId: string, recipientId: string): Promise<InAppNotification[]>;
  getByEvent(tenantId: string, eventId: string): Promise<InAppNotification | null>;
  markRead(tenantId: string, recipientId: string, notificationId: string, readAt: number): Promise<boolean>;
}

export class MemoryInAppNotificationStore implements InAppNotificationStore {
  private readonly byEvent = new Map<string, InAppNotification>();
  private seq = 0;

  private key(tenantId: string, eventId: string): string {
    return `${tenantId}|${eventId}`;
  }

  async upsertByEvent(
    input: Omit<InAppNotification, "notificationId" | "readAt">,
  ): Promise<{ created: boolean; notification: InAppNotification }> {
    const k = this.key(input.tenantId, input.eventId);
    const existing = this.byEvent.get(k);
    if (existing) {
      return { created: false, notification: { ...existing } };
    }
    this.seq += 1;
    const record: InAppNotification = {
      ...input,
      notificationId: `ntf_${this.seq}`,
      readAt: null,
    };
    this.byEvent.set(k, record);
    return { created: true, notification: { ...record } };
  }

  async updateEmailStatus(tenantId: string, eventId: string, status: InAppEmailDeliveryStatus): Promise<boolean> {
    const existing = this.byEvent.get(this.key(tenantId, eventId));
    if (!existing) return false;
    existing.emailStatus = status;
    return true;
  }

  async listForRecipient(tenantId: string, recipientId: string): Promise<InAppNotification[]> {
    return [...this.byEvent.values()]
      .filter((n) => n.tenantId === tenantId && n.recipientId === recipientId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((n) => ({ ...n }));
  }

  async getByEvent(tenantId: string, eventId: string): Promise<InAppNotification | null> {
    const hit = this.byEvent.get(this.key(tenantId, eventId));
    return hit ? { ...hit } : null;
  }

  async markRead(tenantId: string, recipientId: string, notificationId: string, readAt: number): Promise<boolean> {
    for (const n of this.byEvent.values()) {
      if (n.tenantId === tenantId && n.recipientId === recipientId && n.notificationId === notificationId) {
        n.readAt = readAt;
        return true;
      }
    }
    return false;
  }

  get size(): number {
    return this.byEvent.size;
  }
}

/** 本地测试专用模拟邮件收件箱（基于 StubMailProvider，绝不触网）。 */
export class MockMailInbox extends StubMailProvider {
  messagesFor(email: string): OutgoingMail[] {
    const norm = email.trim().toLowerCase();
    return this.sent.filter((m) => m.to.trim().toLowerCase() === norm).map((m) => ({ ...m }));
  }

  byEventId(eventId: string): OutgoingMail[] {
    return this.sent.filter((m) => m.eventId === eventId).map((m) => ({ ...m }));
  }

  all(): OutgoingMail[] {
    return this.sent.map((m) => ({ ...m }));
  }

  clear(): void {
    this.sent.length = 0;
    this.attempts.length = 0;
    this.clearPlan();
  }
}
