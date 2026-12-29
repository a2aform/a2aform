import { test } from "node:test";
import assert from "node:assert/strict";
import { configuredMailProvider, type MailProviderEnv } from "./mail.ts";
import {
  LOCALES,
  NOTIFICATION_KINDS,
  assertNoSensitiveNotificationContent,
  renderNotification,
  resolveLocale,
  type NotificationKind,
} from "./templates.ts";
import { MemoryInAppNotificationStore, MockMailInbox } from "./inbox.ts";

test("all 12 notification kinds (covering all 10 required classes) render cleanly in zh-CN, en, ja, es with zero sensitive content", () => {
  const requiredTen: NotificationKind[] = [
    "CASE_SUBMITTED",
    "NEEDS_INFO",
    "CASE_ACCEPTED",
    "CONTRIBUTION_RECEIVED",
    "CONTRIBUTION_CHANGES_REQUESTED",
    "CONTRIBUTION_APPROVED",
    "CONTRIBUTION_REJECTED",
    "TEMPLATE_PUBLISHED",
    "TEMPLATE_UPDATED",
    "TEMPLATE_REVOKED",
  ];
  for (const kind of requiredTen) {
    assert.ok(NOTIFICATION_KINDS.includes(kind), `Missing required notification kind: ${kind}`);
  }

  for (const kind of NOTIFICATION_KINDS) {
    const subjectsByLocale = new Set<string>();
    for (const locale of LOCALES) {
      const rendered = renderNotification(kind, locale, {
        organizationName: "A2A Form Catalog",
        entryLink: "https://catalog.example.org/workspace",
      });
      assert.equal(rendered.locale, locale);
      assert.ok(rendered.subject.includes("A2A Form Catalog"));
      assert.ok(rendered.text.includes("https://catalog.example.org/workspace"));
      assert.ok(!/\{|\}/.test(rendered.subject + rendered.text), `Unresolved placeholder in ${locale}/${kind}`);
      // Zero sensitive values: no ID numbers, SSNs, raw answers, tokens, or attachments
      assert.ok(!/123-45-6789|1101011990|passport|secret|token=/i.test(rendered.subject + rendered.text));
      assertNoSensitiveNotificationContent(rendered);
      subjectsByLocale.add(rendered.subject);
    }
    assert.equal(subjectsByLocale.size, 4, `All 4 languages must have distinct localized copy for ${kind}`);
  }
});

test("notification renderer blocks unsafe entry links and sensitive content leakage", () => {
  assert.throws(() =>
    renderNotification("TEMPLATE_PUBLISHED", "en", {
      organizationName: "Catalog",
      entryLink: "https://catalog.example.org/item?token=leak",
    }),
  );
  assert.throws(() =>
    renderNotification("TEMPLATE_REVOKED", "zh-CN", {
      organizationName: "Catalog",
      entryLink: "http://catalog.example.org/item",
    }),
  );
  assert.throws(() =>
    assertNoSensitiveNotificationContent({
      locale: "en",
      subject: "Notice",
      text: "Applicant SSN 123-45-6789 submitted",
    }),
  );
  assert.throws(() =>
    assertNoSensitiveNotificationContent({
      locale: "zh-CN",
      subject: "通知",
      text: "身份证号 110101199001011234 已提交",
    }),
  );
  assert.equal(resolveLocale("es-ES"), "es");
  assert.equal(resolveLocale("ja-JP"), "ja");
});

test("in-app notification store is idempotent by (tenantId, eventId) and works independently when email is disabled", async () => {
  const store = new MemoryInAppNotificationStore();
  const first = await store.upsertByEvent({
    tenantId: "t_org_a",
    recipientId: "author_a",
    eventId: "evt_pub_1",
    kind: "TEMPLATE_PUBLISHED",
    locale: "zh-CN",
    title: "新模板版本已发布",
    body: "请登录系统查看。",
    entryLink: "https://catalog.example.org/catalog",
    resourceId: "tpl_onboarding",
    emailStatus: "DISABLED",
    createdAt: 1000,
  });
  assert.equal(first.created, true);

  // Duplicate event delivery does NOT create a second in-app item
  const dup = await store.upsertByEvent({
    tenantId: "t_org_a",
    recipientId: "author_a",
    eventId: "evt_pub_1",
    kind: "TEMPLATE_PUBLISHED",
    locale: "zh-CN",
    title: "新模板版本已发布",
    body: "请登录系统查看。",
    entryLink: "https://catalog.example.org/catalog",
    resourceId: "tpl_onboarding",
    emailStatus: "DISABLED",
    createdAt: 1001,
  });
  assert.equal(dup.created, false);
  assert.equal(store.size, 1);

  const list = await store.listForRecipient("t_org_a", "author_a");
  assert.equal(list.length, 1);
  assert.equal(list[0]!.emailStatus, "DISABLED");
  assert.equal(list[0]!.readAt, null);

  assert.equal(await store.markRead("t_org_a", "author_a", list[0]!.notificationId, 2000), true);
  assert.equal((await store.getByEvent("t_org_a", "evt_pub_1"))?.readAt, 2000);
  // Tenant isolation on in-app listing
  assert.equal((await store.listForRecipient("t_org_b", "author_a")).length, 0);
});

test("MockMailInbox captures local test mail per recipient without external network", async () => {
  const inbox = new MockMailInbox();
  await inbox.send({
    eventId: "evt_1",
    to: "author@example.invalid",
    subject: "Published",
    text: "See https://catalog.example.org/catalog",
  });
  assert.equal(inbox.messagesFor("author@example.invalid").length, 1);
  assert.equal(inbox.byEventId("evt_1").length, 1);
  assert.equal(inbox.all().length, 1);
  inbox.clear();
  assert.equal(inbox.all().length, 0);
});

const from = "notify@example.invalid";
const notification = {
  eventId: "out_test-1",
  to: "applicant+test@example.invalid",
  subject: "请补充材料",
  text: "请登录办理。\nhttps://forms.example.invalid/f/test",
};

test("real mail requires an explicit, complete provider configuration and never falls back to another service", async () => {
  let sent = 0;
  const EMAIL = { async send() { sent++; return { messageId: "unexpected" }; } };
  const defaults = { EMAIL, RESEND_API_KEY: "test-only", EMAIL_FROM: from };
  const configs: MailProviderEnv[] = [
    {}, defaults, { ...defaults, EMAIL_PROVIDER: "unknown" },
    { ...defaults, EMAIL_PROVIDER: "cloudflare", EMAIL: undefined },
    { ...defaults, EMAIL_PROVIDER: "resend", RESEND_API_KEY: " " },
    { ...defaults, EMAIL_PROVIDER: "cloudflare", EMAIL_FROM: from + "\nBcc: other@example.invalid" },
    { ...defaults, EMAIL_PROVIDER: "resend", EMAIL_ALLOWED_RECIPIENTS: "" },
    { ...defaults, EMAIL_PROVIDER: "cloudflare", EMAIL_ALLOWED_RECIPIENTS: "invalid," + notification.to },
  ];
  for (const config of configs) {
    const provider = configuredMailProvider(config, async () => { sent++; return Response.json({ id: "unexpected" }); });
    assert.equal(provider.name, "disabled");
    assert.equal((await provider.send(notification)).outcome, "FAILED");
  }
  assert.equal(sent, 0);
});

test("Cloudflare sends one structured plaintext message only to an allowed single recipient", async () => {
  const calls: unknown[] = [];
  const provider = configuredMailProvider({
    EMAIL_PROVIDER: "cloudflare",
    EMAIL_FROM: from,
    EMAIL_ALLOWED_RECIPIENTS: "reviewer@example.invalid, " + notification.to,
    EMAIL: { async send(message) { calls.push(message); return { messageId: "cf-1" }; } },
  });
  for (const change of [
    { to: "other@example.invalid" }, { to: notification.to + ",other@example.invalid" },
    { subject: "title\nBcc: other@example.invalid" }, { eventId: "bad\nkey" },
  ]) {
    const result = await provider.send({ ...notification, ...change });
    assert.equal(result.outcome, "FAILED");
    assert.equal(result.retryable, false);
  }
  const { subject, text, to } = notification;
  assert.deepEqual(await provider.send(notification), { outcome: "SENT", providerMessageId: "cf-1" });
  assert.deepEqual(calls, [{ from, to, subject, text }]);
  assert.equal(await provider.lookup(notification.eventId), "UNKNOWN");
});

test("Cloudflare errors never include raw provider messages or trigger speculative delivery retries", async () => {
  for (const [code, retry] of [
    ["E_RECIPIENT_NOT_ALLOWED", false], ["E_RATE_LIMIT_EXCEEDED", true],
    ["E_INTERNAL_SERVER_ERROR", null], ["unexpected", null], ["empty-result", null],
  ] as const) {
    const provider = configuredMailProvider({
      EMAIL_PROVIDER: "cloudflare", EMAIL_FROM: from,
      EMAIL: { async send() {
        if (code === "empty-result") return { messageId: "" };
        throw Object.assign(new Error(notification.to), { code });
      } },
    });
    const result = await provider.send(notification);
    assert.equal(result.outcome, retry === null ? "UNKNOWN" : "FAILED");
    if (result.outcome === "FAILED") assert.equal(result.retryable, retry);
    assert.ok(!JSON.stringify(result).includes(notification.to));
  }
});

test("Resend pins the endpoint, never follows redirects and reuses the event idempotency key", async () => {
  const calls: Request[] = [];
  const provider = configuredMailProvider({
    EMAIL_PROVIDER: "resend", EMAIL_FROM: from, RESEND_API_KEY: "test-only",
  }, async (url, init) => {
    calls.push(new Request(url, init));
    return Response.json({ id: "resend-1" });
  });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await provider.send(notification), { outcome: "SENT", providerMessageId: "resend-1" });
  }
  assert.equal(calls.length, 2);
  const { to, subject, text } = notification;
  for (const req of calls) {
    assert.equal(req.method, "POST");
    assert.equal(req.url, "https://api.resend.com/emails");
    assert.equal(req.redirect, "error");
    assert.equal(req.headers.get("authorization"), "Bearer test-only");
    assert.equal(req.headers.get("idempotency-key"), notification.eventId);
    assert.deepEqual(await req.json(), { from, to: [to], subject, text });
  }
  assert.equal(await provider.lookup(notification.eventId), "UNKNOWN");
});

test("Resend retries explicit throttling only; ambiguous responses require reconciliation", async () => {
  for (const [status, retry] of [[429, true], [422, false], [401, false], [0, null], [200, null],
    [204, null], [307, null], [408, null], [409, null], [502, null]] as const) {
    const provider = configuredMailProvider({
      EMAIL_PROVIDER: "resend", EMAIL_FROM: from, RESEND_API_KEY: "test-only",
    }, async () => {
      if (status === 0) throw new Error(notification.to);
      return new Response(status === 204 ? null : notification.to, { status });
    });
    const result = await provider.send(notification);
    assert.ok(!JSON.stringify(result).includes(notification.to));
    assert.equal(result.outcome, retry === null ? "UNKNOWN" : "FAILED");
    if (result.outcome === "FAILED") assert.equal(result.retryable, retry);
  }
});
