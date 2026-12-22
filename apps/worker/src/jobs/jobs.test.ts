import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { MemoryOutboxStore, MemoryQueue } from "./memory-outbox.ts";
import { SqlOutboxStore, nodeSqliteExecutor } from "./sqlite-outbox.ts";
import { MemoryJournal, type OutboxStore, type RecipientDirectory, type NotificationValidity } from "./outbox-ports.ts";
import { dispatchDueOutbox } from "./dispatch.ts";
import { consumeNotification, handleNotifyBatch, type QueueMessageLike } from "./consumer.ts";
import { reconcileExpiredSending } from "./reconcile.ts";
import { handleDeadLetterBatch, replayDeadEvent } from "./dlq.ts";
import { runScheduledJobs } from "./scheduled.ts";
import { StubMailProvider, DisabledMailProvider, HttpMailProvider } from "../../../../packages/adapters/notify/mail.ts";
import { renderNotification, resolveLocale, LOCALES, NOTIFICATION_KINDS } from "../../../../packages/adapters/notify/templates.ts";
import { MemoryObjectStore, MemoryUploadMetadata } from "../../../../packages/adapters/files/memory.ts";

const recipients: RecipientDirectory = {
  async resolve(row) {
    if (row.audience === "nobody") return null;
    return { email: "linxia@example.invalid", locale: row.audience === "ja-user" ? "ja" : "zh-CN", organizationName: "青屿科技人事部", entryLink: "https://forms.example.org/f/relocation" };
  },
};

function sqliteStore() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=OFF");
  const sql = readFileSync(new URL("../../../../design/d1/001-proposed.sql", import.meta.url), "utf8");
  const start = sql.indexOf("CREATE TABLE outbox");
  const end = sql.indexOf("CREATE INDEX outbox_lease");
  db.exec(sql.slice(start, sql.indexOf(";", end) + 1));
  return { db, store: new SqlOutboxStore(nodeSqliteExecutor(db as never)) };
}

function harness(store?: OutboxStore) {
  let t = 10_000;
  const now = () => t;
  const outbox = store ?? new MemoryOutboxStore(now);
  const queue = new MemoryQueue();
  const mail = new StubMailProvider();
  const journal = new MemoryJournal();
  const validity = { relevant: true, async isStillRelevant() { return this.relevant; } } as NotificationValidity & { relevant: boolean };
  const deps = { outbox, queue, mail, journal, recipients, validity, now };
  return { outbox, queue, mail, journal, validity, now, deps, advance: (s: number) => (t += s) };
}

function insert(store: OutboxStore, row: { tenantId: string; eventId: string; caseId?: string; version?: number; kind?: string; audience?: string }) {
  const r = { caseId: "c1", version: 7, kind: "CASE_SUBMITTED", audience: "applicant", ...row };
  if (store instanceof MemoryOutboxStore) return store.insert(r);
  const s = sqliteStore.dbs.get(store)!;
  try {
    s.prepare("INSERT INTO outbox (tenant_id,event_id,case_id,version,kind,audience,next_attempt_at) VALUES (?,?,?,?,?,?,0)").run(r.tenantId, r.eventId, r.caseId, r.version, r.kind, r.audience);
    return true;
  } catch {
    return false;
  }
}
sqliteStore.dbs = new Map<OutboxStore, DatabaseSync>();

for (const kind of ["memory", "sqlite"] as const) {
  const make = () => {
    if (kind === "memory") return harness();
    const { db, store } = sqliteStore();
    sqliteStore.dbs.set(store, db);
    return harness(store);
  };

  test(`[${kind}] outbox dedupe: same tenant/case/version/kind/audience inserted twice creates one event`, async () => {
    const h = make();
    assert.equal(insert(h.outbox, { tenantId: "tA", eventId: "e1" }), true);
    assert.equal(insert(h.outbox, { tenantId: "tA", eventId: "e2" }), false);
    assert.equal(insert(h.outbox, { tenantId: "tB", eventId: "e2" }), true); // 不同租户互不影响
  });

  test(`[${kind}] AF-046: duplicate queue delivery sends one email; SENT acknowledged without resend`, async () => {
    const h = make();
    insert(h.outbox, { tenantId: "tA", eventId: "e1" });
    await dispatchDueOutbox(h.deps);
    const [m] = h.queue.drain();
    assert.deepEqual(m, { tenantId: "tA", eventId: "e1" });
    assert.equal((await consumeNotification(h.deps, m)).result, "SENT");
    assert.equal((await consumeNotification(h.deps, m, 2)).result, "ALREADY_DONE");
    assert.equal((await consumeNotification(h.deps, m, 3)).result, "ALREADY_DONE");
    assert.equal(h.mail!.countSent("e1"), 1);
    assert.equal((await h.outbox.get("tA", "e1"))?.state, "SENT");
  });

  test(`[${kind}] consumer before producer write-back: stale QUEUED does not overwrite SENDING/SENT`, async () => {
    const h = make();
    insert(h.outbox, { tenantId: "tA", eventId: "e1" });
    const leased = await h.outbox.leaseDue(h.now(), "p_1", 300, 10);
    assert.equal(leased.length, 1);
    // 消费者先领取
    assert.equal((await consumeNotification(h.deps, { tenantId: "tA", eventId: "e1" })).result, "SENT");
    assert.equal(await h.outbox.markQueued("tA", "e1", "p_1"), false);
    assert.equal((await h.outbox.get("tA", "e1"))?.state, "SENT");
  });

  test(`[${kind}] AF-031: definite mail failure does not affect case; retry later succeeds and sends once`, async () => {
    const h = make();
    insert(h.outbox, { tenantId: "tA", eventId: "e1" });
    h.mail!.plan({ outcome: "FAILED", retryable: true, reason: "HTTP_503" });
    await dispatchDueOutbox(h.deps);
    let r = await consumeNotification(h.deps, h.queue.drain()[0]);
    assert.equal(r.result, "RETRY_SCHEDULED");
    let row = (await h.outbox.get("tA", "e1"))!;
    assert.equal(row.state, "PENDING");
    assert.equal(row.attemptCount, 1);
    assert.equal(h.mail!.countSent("e1"), 0);
    // 未到期不领取
    assert.equal((await dispatchDueOutbox(h.deps)).leased, 0);
    h.advance(r.retryAfterSeconds! + 1);
    await dispatchDueOutbox(h.deps);
    r = await consumeNotification(h.deps, h.queue.drain()[0]);
    assert.equal(r.result, "SENT");
    row = (await h.outbox.get("tA", "e1"))!;
    assert.equal(row.state, "SENT");
    assert.equal(h.mail!.countSent("e1"), 1);
    const mail = h.mail!.sent[0];
    assert.ok(!/ZL-|租约|attachment|token|approve/i.test(mail!.subject + mail!.text));
    assert.match(mail!.text, /https:\/\/forms\.example\.org\/f\/relocation/);
  });

  test(`[${kind}] AF-046: unknown delivery is held, not auto-resent; reconcile decides`, async () => {
    const h = make();
    insert(h.outbox, { tenantId: "tA", eventId: "e1" });
    h.mail!.plan({ outcome: "UNKNOWN", reason: "TIMEOUT" });
    await dispatchDueOutbox(h.deps);
    assert.equal((await consumeNotification(h.deps, h.queue.drain()[0])).result, "UNKNOWN_HELD");
    assert.equal((await h.outbox.get("tA", "e1"))?.state, "SENDING");
    assert.equal(await h.journal.lastOutcome("tA", "e1"), "UNKNOWN");
    // Cron 不会重新投递 SENDING
    h.advance(60);
    assert.equal((await dispatchDueOutbox(h.deps)).leased, 0);
    // 重复消息到达：不并发发送
    assert.equal((await consumeNotification(h.deps, { tenantId: "tA", eventId: "e1" }, 2)).result, "BUSY");
    assert.equal(h.mail!.attempts.length, 1);
    // 租约到期对账：供应商仍不明 → 继续等待
    h.advance(300);
    h.mail!.lookupScript.push("UNKNOWN");
    let rec = await reconcileExpiredSending(h.deps);
    assert.equal(rec.stillUnknown, 1);
    assert.equal((await h.outbox.get("tA", "e1"))?.state, "SENDING");
    // 再次对账：确认已送达 → SENT，不重发
    h.advance(300);
    h.mail!.lookupScript.push("DELIVERED");
    rec = await reconcileExpiredSending(h.deps);
    assert.equal(rec.sent, 1);
    assert.equal((await h.outbox.get("tA", "e1"))?.state, "SENT");
    assert.equal(h.mail!.attempts.length, 1);
  });

  test(`[${kind}] unknown delivery reconciled as not delivered is retried`, async () => {
    const h = make();
    insert(h.outbox, { tenantId: "tA", eventId: "e1" });
    h.mail!.plan({ outcome: "UNKNOWN", reason: "NETWORK" });
    await dispatchDueOutbox(h.deps);
    await consumeNotification(h.deps, h.queue.drain()[0]);
    h.advance(301);
    h.mail!.lookupScript.push("NOT_DELIVERED");
    const rec = await reconcileExpiredSending(h.deps);
    assert.equal(rec.retried, 1);
    h.advance(61);
    await dispatchDueOutbox(h.deps);
    assert.equal((await consumeNotification(h.deps, h.queue.drain()[0])).result, "SENT");
    assert.equal(h.mail!.countSent("e1"), 1);
  });

  test(`[${kind}] AF-046: persistent rejection exhausts retries -> DEAD; manual replay with original event id`, async () => {
    const h = make();
    insert(h.outbox, { tenantId: "tA", eventId: "e1" });
    for (let i = 0; i < 6; i++) {
      h.mail!.plan({ outcome: "FAILED", retryable: true, reason: "HTTP_500" });
      h.advance(4000);
      await dispatchDueOutbox(h.deps);
      for (const m of h.queue.drain()) await consumeNotification(h.deps, m);
      if ((await h.outbox.get("tA", "e1"))?.state === "DEAD") break;
    }
    assert.equal((await h.outbox.get("tA", "e1"))?.state, "DEAD");
    assert.equal(h.mail!.attempts.length, 5);
    // 死信对原单无影响：事件保持可见 DEAD，不再自动投递
    h.advance(100000);
    assert.equal((await dispatchDueOutbox(h.deps)).leased, 0);
    assert.equal(await replayDeadEvent(h.deps, { tenantId: "tA", eventId: "e1", operatorId: "" }), "OPERATOR_REQUIRED");
    h.mail!.lookupScript.push("UNKNOWN");
    assert.equal(await replayDeadEvent(h.deps, { tenantId: "tA", eventId: "e1", operatorId: "ops1" }), "UNKNOWN_HELD");
    assert.equal((await h.outbox.get("tA", "e1"))?.state, "DEAD");
    assert.equal(await replayDeadEvent(h.deps, { tenantId: "tA", eventId: "e1", operatorId: "ops1" }), "REQUEUED");
    assert.equal(await replayDeadEvent(h.deps, { tenantId: "tA", eventId: "e1", operatorId: "ops1" }), "NOT_DEAD");
    await dispatchDueOutbox(h.deps);
    const m = h.queue.drain()[0];
    assert.equal(m!.eventId, "e1");
    assert.equal((await consumeNotification(h.deps, m)).result, "SENT");
    assert.equal(h.mail!.countSent("e1"), 1);
    assert.ok(h.journal.entries.some((e) => e.outcome === "REPLAYED" && e.operatorId === "ops1"));
  });

  test(`[${kind}] non-retryable failure goes DEAD immediately; missing recipient goes DEAD`, async () => {
    const h = make();
    insert(h.outbox, { tenantId: "tA", eventId: "e1" });
    h.mail!.plan({ outcome: "FAILED", retryable: false, reason: "HTTP_422" });
    await dispatchDueOutbox(h.deps);
    assert.equal((await consumeNotification(h.deps, h.queue.drain()[0])).result, "DEAD");
    insert(h.outbox, { tenantId: "tA", eventId: "e2", audience: "nobody" });
    await dispatchDueOutbox(h.deps);
    assert.equal((await consumeNotification(h.deps, h.queue.drain()[0])).result, "DEAD");
  });

  test(`[${kind}] reminder suppressed when correction closed, withdrawn or escalated`, async () => {
    const h = make();
    insert(h.outbox, { tenantId: "tA", eventId: "e1", kind: "CORRECTION_REMINDER", version: 8 });
    h.validity.relevant = false;
    await dispatchDueOutbox(h.deps);
    assert.equal((await consumeNotification(h.deps, h.queue.drain()[0])).result, "SUPPRESSED");
    assert.equal(h.mail!.attempts.length, 0);
    assert.equal((await h.outbox.get("tA", "e1"))?.state, "SENT");
  });

  test(`[${kind}] tenant isolation: message with wrong tenant cannot reach another tenant's event`, async () => {
    const h = make();
    insert(h.outbox, { tenantId: "tA", eventId: "e1" });
    await dispatchDueOutbox(h.deps);
    assert.equal((await consumeNotification(h.deps, { tenantId: "tB", eventId: "e1" })).result, "NOT_FOUND");
    assert.equal((await consumeNotification(h.deps, { tenantId: "tA", eventId: "e1' OR 1=1 --" })).result, "INVALID_MESSAGE");
    assert.equal((await consumeNotification(h.deps, "junk")).result, "INVALID_MESSAGE");
    assert.equal(h.mail!.attempts.length, 0);
  });

  test(`[${kind}] producer lease expiry and queue send failure are recovered by Cron`, async () => {
    const h = make();
    insert(h.outbox, { tenantId: "tA", eventId: "e1" });
    h.queue.failNext = true;
    const d = await dispatchDueOutbox(h.deps);
    assert.equal(d.failed, 1);
    assert.equal((await h.outbox.get("tA", "e1"))?.state, "PENDING");
    // 生产者领取后崩溃
    await h.outbox.leaseDue(h.now() + 100, "p_crash", 300, 10);
    assert.equal((await h.outbox.get("tA", "e1"))?.state, "LEASED");
    h.advance(1000);
    assert.equal(await h.outbox.reclaimExpiredProducerLeases(h.now()), 1);
    assert.equal((await h.outbox.get("tA", "e1"))?.state, "PENDING");
  });
}

test("queue batch handler: BUSY retried, others acked; DLQ handler marks visible DEAD without resending", async () => {
  const h = harness();
  insert(h.outbox, { tenantId: "tA", eventId: "e1" });
  insert(h.outbox, { tenantId: "tA", eventId: "e2", audience: "reviewer", kind: "REVIEW_ASSIGNED" });
  await dispatchDueOutbox(h.deps);
  await h.outbox.claimForSending("tA", "e2", "s_other", h.now() + 100);
  const log: string[] = [];
  const mk = (body: unknown): QueueMessageLike => ({ body, attempts: 1, ack: () => log.push("ack:" + JSON.stringify(body)), retry: (o) => log.push("retry:" + JSON.stringify(body) + ":" + o?.delaySeconds) });
  const results = await handleNotifyBatch(h.deps, { queue: "notify", messages: h.queue.drain().map(mk) });
  assert.deepEqual(results, ["SENT", "BUSY"]);
  assert.equal(log.filter((l) => l.startsWith("ack")).length, 1);
  assert.equal(log.filter((l) => l.startsWith("retry")).length, 1);
  const dl: string[] = [];
  const seen = await handleDeadLetterBatch(h.deps, { queue: "notify-dlq", messages: [{ body: { tenantId: "tA", eventId: "e2" }, attempts: 4, ack: () => dl.push("ack"), retry: () => dl.push("retry") }] });
  assert.deepEqual(dl, ["ack"]);
  assert.equal(seen[0]!.state, "SENDING"); // 发送中的事件不被死信覆盖，交给对账
  await h.outbox.releaseForRetry("tA", "e2", "s_other", 0);
  await handleDeadLetterBatch(h.deps, { queue: "notify-dlq", messages: [{ body: { tenantId: "tA", eventId: "e2" }, attempts: 4, ack: () => {}, retry: () => {} }] });
  assert.equal((await h.outbox.get("tA", "e2"))?.state, "DEAD");
  assert.equal(h.mail!.countSent("e2"), 0);
});

test("AF-031: mail service disabled -> events stay pending/retry, no exception escapes, scheduled job continues", async () => {
  const h = harness();
  insert(h.outbox, { tenantId: "tA", eventId: "e1" });
  const objects = new MemoryObjectStore(h.now);
  const metadata = new MemoryUploadMetadata();
  const rep = await runScheduledJobs({ ...h.deps, mail: new DisabledMailProvider(), objects, metadata });
  assert.deepEqual(rep.errors, []);
  assert.equal(rep.dispatched?.queued, 1);
  const r = await consumeNotification({ ...h.deps, mail: new DisabledMailProvider() }, h.queue.drain()[0]);
  assert.equal(r.result, "RETRY_SCHEDULED");
  assert.equal((await h.outbox.get("tA", "e1"))?.state, "PENDING");
});

test("HTTP mail adapter classifies outcomes: 2xx SENT, 4xx permanent, 5xx/429 retryable, timeout UNKNOWN", async () => {
  const mk = (status: number) => new HttpMailProvider({ endpoint: "https://mail!.example.invalid/send", token: "x", from: "no-reply@example.invalid", fetchImpl: (async () => new Response(JSON.stringify({ id: "m1" }), { status })) as typeof fetch });
  const mail = { eventId: "e1", to: "a@example.invalid", subject: "s", text: "t" };
  assert.equal((await mk(200).send(mail)).outcome, "SENT");
  assert.deepEqual(await mk(422).send(mail), { outcome: "FAILED", retryable: false, reason: "HTTP_422" });
  assert.deepEqual(await mk(503).send(mail), { outcome: "FAILED", retryable: true, reason: "HTTP_503" });
  assert.deepEqual(await mk(429).send(mail), { outcome: "FAILED", retryable: true, reason: "HTTP_429" });
  const timeout = new HttpMailProvider({ endpoint: "https://mail!.example.invalid/send", token: "x", from: "f", fetchImpl: (async () => { const e = new Error("aborted"); e.name = "AbortError"; throw e; }) as typeof fetch });
  assert.deepEqual(await timeout.send(mail), { outcome: "UNKNOWN", reason: "TIMEOUT" });
  assert.equal(await mk(200).lookup("e1"), "UNKNOWN"); // 无查询接口时不猜测
});

test("email templates exist in zh-CN/en/ja/es for every kind, no unresolved placeholders, no sensitive content", () => {
  for (const l of LOCALES) {
    for (const k of NOTIFICATION_KINDS) {
      const m = renderNotification(k, l, { organizationName: "青屿科技人事部", entryLink: "https://forms.example.org/f/relocation" });
      assert.equal(m!.locale, l);
      assert.ok(m!.subject.includes("青屿科技人事部"), `${l}/${k} subject`);
      assert.ok(!/\{|\}/.test(m!.subject + m!.text), `${l}/${k} placeholder`);
      assert.ok(!/ZL-|林夏|receipt_|approve|token/i.test(m!.text));
    }
  }
  const subjects = LOCALES.map((l) => renderNotification("NEEDS_INFO", l, { organizationName: "Org", entryLink: "https://forms.example.org/" }).subject);
  assert.equal(new Set(subjects).size, 4);
});

test("locale resolution: exact, base language, fallback", () => {
  assert.equal(resolveLocale("ja"), "ja");
  assert.equal(resolveLocale("es-MX"), "es");
  assert.equal(resolveLocale("en-GB"), "en");
  assert.equal(resolveLocale("zh-TW"), "zh-CN");
  assert.equal(resolveLocale("fr", "en"), "en");
  assert.equal(resolveLocale("fr", null), "zh-CN");
  assert.throws(() => renderNotification("NEEDS_INFO", "en", { organizationName: "Org", entryLink: "https://forms.example.org/?token=abc" }));
  assert.throws(() => renderNotification("NEEDS_INFO", "en", { organizationName: "Org", entryLink: "http://forms.example.org/" }));
  assert.ok(!renderNotification("NEEDS_INFO", "en", { organizationName: "Evil\r\nBcc: x@y", entryLink: "https://forms.example.org/" }).subject.includes("\n"));
});
