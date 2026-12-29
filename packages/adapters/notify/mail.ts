// 邮件发送适配。明确失败（确定未送达）与投递不明（结果未知）分开返回。

export interface OutgoingMail {
  /** 稳定事件编号，作为供应商去重键。 */
  eventId: string;
  to: string;
  subject: string;
  text: string;
}

export type SendResult =
  | { outcome: "SENT"; providerMessageId?: string }
  | { outcome: "FAILED"; retryable: boolean; reason: string }
  | { outcome: "UNKNOWN"; reason: string };

export type LookupResult = "DELIVERED" | "NOT_DELIVERED" | "UNKNOWN";

export interface MailProvider {
  readonly name: string;
  send(mail: OutgoingMail): Promise<SendResult>;
  /** 按事件编号核对供应商处的发送结果。 */
  lookup(eventId: string): Promise<LookupResult>;
}

/** 关闭真实发送：只记录到内存。可编排失败、超时不明等场景。 */
export class StubMailProvider implements MailProvider {
  readonly name = "stub";
  sent: OutgoingMail[] = [];
  attempts: string[] = [];
  private script: SendResult[] = [];
  private delivered = new Map<string, string>();
  lookupScript: LookupResult[] = [];
  lookupCalls = 0;

  /** 清空尚未消费的编排结果（本地测试控制用）。 */
  clearPlan() {
    this.script = [];
    this.lookupScript = [];
  }
  /** 依次返回的结果；用完后默认 SENT。 */
  plan(...results: SendResult[]) {
    this.script.push(...results);
  }
  async send(mail: OutgoingMail): Promise<SendResult> {
    this.attempts.push(mail.eventId);
    const r = this.script.shift() ?? { outcome: "SENT" as const };
    if (r.outcome === "SENT") {
      this.sent.push({ ...mail });
      this.delivered.set(mail.eventId, r.providerMessageId ?? `stub-${this.sent.length}`);
    }
    if (r.outcome === "UNKNOWN" && (r as { deliveredAnyway?: boolean }).deliveredAnyway) this.delivered.set(mail.eventId, "stub-late");
    return r;
  }
  async lookup(eventId: string): Promise<LookupResult> {
    this.lookupCalls++;
    const s = this.lookupScript.shift();
    if (s) return s;
    return this.delivered.has(eventId) ? "DELIVERED" : "NOT_DELIVERED";
  }
  countSent(eventId: string) {
    return this.sent.filter((m) => m.eventId === eventId).length;
  }
}

/** 未配置邮件服务：确定未发送（FAILED，可重试），事件留在 outbox 等待配置。不影响收件。 */
export class DisabledMailProvider implements MailProvider {
  readonly name = "disabled";
  async send(): Promise<SendResult> {
    return { outcome: "FAILED", retryable: true, reason: "MAIL_NOT_CONFIGURED" };
  }
  async lookup(): Promise<LookupResult> {
    return "NOT_DELIVERED";
  }
}

/**
 * 通用 HTTP 邮件 API 适配（Postmark、Cloudflare Email 等由实例配置）。默认不启用。
 * 2xx → SENT；4xx（除 408/429）→ 明确失败且不可重试；429/5xx → 明确失败可重试；
 * 超时、连接中断、无法解析 → UNKNOWN。
 */
export class HttpMailProvider implements MailProvider {
  readonly name = "http-mail";
  private o: { endpoint: string; token: string; from: string; lookupEndpoint?: string; timeoutMs?: number; fetchImpl?: typeof fetch };
  constructor(options: { endpoint: string; token: string; from: string; lookupEndpoint?: string; timeoutMs?: number; fetchImpl?: typeof fetch }) {
    this.o = options;
  }
  private async call(url: string, init: RequestInit): Promise<Response> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), this.o.timeoutMs ?? 10000);
    try {
      return await (this.o.fetchImpl ?? fetch)(url, { ...init, signal: ctrl.signal });
    } finally {
      clearTimeout(t);
    }
  }
  async send(mail: OutgoingMail): Promise<SendResult> {
    let res: Response;
    try {
      res = await this.call(this.o.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.o.token}`, "idempotency-key": mail.eventId },
        body: JSON.stringify({ from: this.o.from, to: mail.to, subject: mail.subject, text: mail.text, eventId: mail.eventId }),
      });
    } catch (e) {
      return { outcome: "UNKNOWN", reason: (e as Error)?.name === "AbortError" ? "TIMEOUT" : "NETWORK" };
    }
    if (res.ok) {
      const body = (await res.json().catch(() => ({}))) as { id?: string; messageId?: string };
      return { outcome: "SENT", providerMessageId: body.id ?? body.messageId };
    }
    if (res.status === 408) return { outcome: "UNKNOWN", reason: "HTTP_408" };
    if (res.status === 429 || res.status >= 500) return { outcome: "FAILED", retryable: true, reason: `HTTP_${res.status}` };
    return { outcome: "FAILED", retryable: false, reason: `HTTP_${res.status}` };
  }
  async lookup(eventId: string): Promise<LookupResult> {
    if (!this.o.lookupEndpoint) return "UNKNOWN";
    try {
      const u = new URL(this.o.lookupEndpoint);
      u.searchParams.set("eventId", eventId);
      const res = await this.call(u.toString(), { headers: { authorization: `Bearer ${this.o.token}` } });
      if (!res.ok) return "UNKNOWN";
      const body = (await res.json()) as { status?: string };
      if (body.status === "DELIVERED" || body.status === "SENT") return "DELIVERED";
      if (body.status === "NOT_FOUND" || body.status === "NOT_DELIVERED") return "NOT_DELIVERED";
      return "UNKNOWN";
    } catch {
      return "UNKNOWN";
    }
  }
}

type PlainMail = Pick<OutgoingMail, "to" | "subject" | "text"> & { from: string };

export interface MailProviderEnv {
  EMAIL_PROVIDER?: string;
  EMAIL_FROM?: string;
  /** Native Workers send_email binding. */
  EMAIL?: { send(message: PlainMail): Promise<{ messageId: string }> };
  RESEND_API_KEY?: string;
  /** If present, only these comma-separated mailboxes may receive mail. Empty or invalid lists disable delivery. */
  EMAIL_ALLOWED_RECIPIENTS?: string;
}

function isMailbox(value: string): boolean {
  // A single bare mailbox. Do not allow lists, display names or control characters.
  return typeof value === "string" && value.length <= 254 &&
    /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value);
}

function accepted(id: unknown): SendResult {
  return typeof id === "string" && id.trim()
    ? { outcome: "SENT", providerMessageId: id }
    : { outcome: "UNKNOWN", reason: "MISSING_MESSAGE_ID" };
}

// Treat only documented, definitive rejections as safe to classify. Never persist
// provider exception text, which can contain the recipient or other personal data.
function cloudflareFailure(error: unknown): SendResult {
  const code = (error as { code?: unknown } | null)?.code;
  switch (code) {
    case "E_RATE_LIMIT_EXCEEDED":
    case "E_EMAIL_SENDING_NOT_READY":
      return { outcome: "FAILED", retryable: true, reason: code };
    case "E_VALIDATION_ERROR":
    case "E_SENDER_NOT_VERIFIED":
    case "E_SENDER_DOMAIN_NOT_AVAILABLE":
    case "E_SENDER_DOMAIN_NOT_CONFIGURED":
    case "E_RECIPIENT_NOT_ALLOWED":
    case "E_RECIPIENT_PLAN_RESTRICTED":
    case "E_RECIPIENT_SUPPRESSED":
    case "E_ACCOUNT_SUSPENDED":
    case "E_DAILY_LIMIT_EXCEEDED":
    case "E_CONTENT_TOO_LARGE":
    case "E_DELIVERY_FAILED":
      return { outcome: "FAILED", retryable: false, reason: code };
    default:
      return { outcome: "UNKNOWN", reason: "CLOUDFLARE_SEND_UNCERTAIN" };
  }
}

async function sendResend(message: PlainMail, eventId: string, token: string, send: typeof fetch): Promise<SendResult> {
  try {
    const response = await send("https://api.resend.com/emails", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "idempotency-key": eventId,
      },
      body: JSON.stringify({ ...message, to: [message.to] }),
    });
    if (response.ok) return accepted((await response.json() as { id?: unknown } | null)?.id);
    const status = response.status;
    const reason = `HTTP_${status}`;
    // A timeout, an in-flight request using this key, or a server error may follow acceptance.
    if (status >= 400 && status < 500 && status !== 408 && status !== 409) {
      return { outcome: "FAILED", retryable: status === 429, reason };
    }
    return { outcome: "UNKNOWN", reason };
  } catch {
    return { outcome: "UNKNOWN", reason: "RESEND_SEND_UNCERTAIN" };
  }
}

/**
 * Explicit opt-in only. A failed or ambiguous send never falls back to another provider.
 * The outbox owns deduplication. Neither transport supports lookup by our event ID,
 * so an expired sending lease must stay on hold until independently reconciled.
 */
export function configuredMailProvider(env: MailProviderEnv, fetchImpl: typeof fetch = fetch): MailProvider {
  const from = env.EMAIL_FROM;
  if (!from || !isMailbox(from)) return new DisabledMailProvider();
  const recipients = env.EMAIL_ALLOWED_RECIPIENTS?.split(",").map((s) => s.trim().toLowerCase());
  if (recipients && !recipients.every(isMailbox)) return new DisabledMailProvider();

  const { EMAIL_PROVIDER: name, EMAIL: binding, RESEND_API_KEY: token } = env;
  let deliver: (message: PlainMail, eventId: string) => Promise<SendResult>;
  if (name === "cloudflare" && typeof binding?.send === "function") {
    deliver = async (message) => {
      try {
        return accepted((await binding.send(message))?.messageId);
      } catch (error) {
        return cloudflareFailure(error);
      }
    };
  } else if (name === "resend" && token && !/\s/.test(token)) {
    deliver = (message, eventId) => sendResend(message, eventId, token, fetchImpl);
  } else {
    return new DisabledMailProvider();
  }

  return {
    name,
    async lookup() { return "UNKNOWN"; },
    async send({ eventId, to, subject, text }) {
      if (!isMailbox(to) || /[\r\n]/.test(subject) || !/^[A-Za-z0-9_.:/-]{1,256}$/.test(eventId)) {
        return { outcome: "FAILED", retryable: false, reason: "INVALID_MAIL" };
      }
      if (recipients && !recipients.includes(to.toLowerCase())) {
        return { outcome: "FAILED", retryable: false, reason: "RECIPIENT_NOT_ALLOWED" };
      }
      return deliver({ from, to, subject, text }, eventId);
    },
  };
}
