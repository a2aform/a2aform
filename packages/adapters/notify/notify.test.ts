import { test } from "node:test";
import assert from "node:assert/strict";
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
