import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import {
  D1CaseRepository,
  D1DeliveryJournal,
  D1IdentityStore,
  D1UploadMetadataStore,
  d1SqlExecutor,
} from "../../../packages/adapters/d1/src/index.ts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import { CustomDomainService } from "../../../packages/adapters/identity/src/index.ts";
import { MemoryObjectStore } from "../../../packages/adapters/files/memory.ts";
import { sha256Hex } from "../../../packages/adapters/files/inspect.ts";
import { PdfTextLayerExtractor, emptyLedger, reviewCandidate } from "../../../packages/adapters/extract/index.ts";
import { renderNotification } from "../../../packages/adapters/notify/templates.ts";
import { StubMailProvider } from "../../../packages/adapters/notify/mail.ts";
import {
  SqlOutboxStore,
  dispatchDueOutbox,
  handleDeadLetterBatch,
  handleNotifyBatch,
  replayDeadEvent,
  runScheduledJobs,
  type NotificationValidity,
  type RecipientDirectory,
} from "./jobs/index.ts";
import { createDomainPrecheckEvaluator, createIntegratedWorkerHandler } from "./wiring.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../../..");

const VALID_FIELDS = {
  renterName: "林夏",
  address: "上海市静安区示例路 18 号 302 室",
  leaseStart: "2026-06-01",
  leaseEnd: "2027-05-31",
  leaseNo: "ZL-2846",
};

const TEST_RECIPIENTS: RecipientDirectory = {
  async resolve() {
    return {
      email: "linxia@example.invalid",
      locale: "zh-CN",
      organizationName: "青屿科技人事部",
      entryLink: "https://forms.example.org/f/relocation",
    };
  },
};

const ALWAYS_RELEVANT: NotificationValidity = {
  async isStillRelevant() {
    return true;
  },
};

function makePdfBytes(text: string): Uint8Array {
  const safe = text.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
  const stream = `BT /F1 12 Tf 72 720 Td (${safe}) Tj ET`;
  return new TextEncoder().encode(
    `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n` +
      `2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n` +
      `3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n` +
      `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj\n%%EOF\n`,
  );
}

function makeSeededDb(nowSec = 1_766_390_400): SqliteD1Database {
  const db = new SqliteD1Database(":memory:");
  applyMigrations(db, resolve(ROOT, "migrations/d1"));
  const manifestZh = JSON.parse(readFileSync(resolve(ROOT, "fixtures/manifest.zh-CN.json"), "utf8"));

  db.raw.exec(`
    INSERT INTO tenants (tenant_id, display_name, enabled, policy_json) VALUES
      ('t_qingyu', 'Qingyu Tech', 1, '{"allowLocalTestLogin":true}'),
      ('t_other', 'Other Org', 1, '{}');
    INSERT INTO tenant_hosts (hostname, tenant_id, state, verified_at, verification_token, https_enabled) VALUES
      ('localhost', 't_qingyu', 'ACTIVE', ${nowSec}, 'tok-local', 1),
      ('127.0.0.1', 't_qingyu', 'ACTIVE', ${nowSec}, 'tok-local', 1);
    INSERT INTO principals (tenant_id, principal_id, kind) VALUES
      ('t_qingyu', 'u_linxia', 'USER'),
      ('t_qingyu', 'r_hr1', 'USER'),
      ('t_qingyu', 'sp_hr', 'USER'),
      ('t_other', 'r_other', 'USER');
    INSERT INTO forms (tenant_id, form_id, slug, enabled, mcp_enabled, a2a_enabled) VALUES
      ('t_qingyu', 'form_relocation', 'relocation', 1, 1, 1);
    INSERT INTO form_roles (tenant_id, form_id, principal_id, role) VALUES
      ('t_qingyu', 'form_relocation', 'r_hr1', 'REVIEWER'),
      ('t_qingyu', 'form_relocation', 'sp_hr', 'REVIEWER'),
      ('t_qingyu', 'form_relocation', 'sp_hr', 'SPECIALIST');
    INSERT INTO form_routing_policies (tenant_id, form_id, default_reviewer_id, default_specialist_id, reviewer_role, updated_at) VALUES
      ('t_qingyu', 'form_relocation', 'r_hr1', 'sp_hr', 'REVIEWER', ${nowSec});
    INSERT INTO retention_policies (tenant_id, draft_ttl_seconds, quarantine_upload_ttl_seconds, idempotency_ttl_seconds, audit_retention_seconds, updated_at) VALUES
      ('t_qingyu', 7776000, 3600, 86400, 31536000, ${nowSec});
  `);
  db.raw
    .prepare("INSERT INTO form_versions (tenant_id, form_id, form_version, definition_json, published_at) VALUES (?, ?, ?, ?, ?)")
    .run("t_qingyu", "form_relocation", manifestZh.formVersion, JSON.stringify(manifestZh), nowSec);
  return db;
}

describe("Local-Worker P0 Acceptance: AF-023, AF-031, AF-036, AF-037, AF-045, AF-046, AF-047", () => {
  it("AF-023 过期确认不得提交 (10-minute expiry reverts to DRAFT, re-precheck & re-confirm succeeds)", async () => {
    let nowSec = 1_766_390_400;
    const db = makeSeededDb(nowSec);
    const repo = new D1CaseRepository(db, {
      now: () => nowSec,
      precheckEvaluator: createDomainPrecheckEvaluator(),
    });
    const ctx = { tenantId: "t_qingyu", actorId: "u_linxia", channel: "WEB" as const, clientId: "web", requestId: "req_23", origin: "http://127.0.0.1:8787" };

    const c = await repo.createCase(ctx, "relocation", { formVersion: 3 }, "af023-create-00000001");
    let v = (await repo.patchCase(ctx, c.caseId, { version: c.version, fields: VALID_FIELDS }, "af023-patch-000000001")).version;
    v = (await repo.putAttachment(ctx, c.caseId, {
      version: v, key: "leasePages", upload: { attachmentId: "att_l", fieldKey: "leasePages", objectKey: "k/l", filename: "lease.pdf", mediaType: "application/pdf", sizeBytes: 100, state: "READY", sha256: "a".repeat(64), extracted: { documentNumber: "ZL-2846" } },
    }, "af023-up1-00000000001")).version;
    v = (await repo.putAttachment(ctx, c.caseId, {
      version: v, key: "signedProof", upload: { attachmentId: "att_s", fieldKey: "signedProof", objectKey: "k/s", filename: "proof.pdf", mediaType: "application/pdf", sizeBytes: 100, state: "READY", sha256: "b".repeat(64), extracted: { documentNumber: "ZL-2846", evidenceKind: "signedPage", allPartiesSigned: true } },
    }, "af023-up2-00000000001")).version;

    const pc1 = await repo.precheckCase(ctx, c.caseId, { version: v }, "af023-pc1-00000000001");
    const conf1 = await repo.requestConfirmation(ctx, c.caseId, { version: v, precheckId: pc1.precheckId }, "af023-cf1-00000000001");
    const confId1 = conf1.confirmationUrl.split("/confirm/")[1]!;

    // Advance test clock past 10 minutes (+601 seconds)
    nowSec += 601;
    await assert.rejects(
      () => repo.approveConfirmation(ctx, confId1, { version: v + 1, approved: true }, "af023-ap1-00000000001"),
      (err: any) => err.status === 410 && err.code === "CONFIRMATION_EXPIRED",
    );

    const reverted = await repo.getCase(ctx, c.caseId);
    assert.equal(reverted.status, "DRAFT");
    assert.equal(reverted.receipts.length, 0);

    const pc2 = await repo.precheckCase(ctx, c.caseId, { version: reverted.version }, "af023-pc2-00000000001");
    const conf2 = await repo.requestConfirmation(ctx, c.caseId, { version: reverted.version, precheckId: pc2.precheckId }, "af023-cf2-00000000001");
    const confId2 = conf2.confirmationUrl.split("/confirm/")[1]!;
    const sub = await repo.approveConfirmation(ctx, confId2, { version: reverted.version + 1, approved: true }, "af023-ap2-00000000001");
    assert.equal(sub.caseId, c.caseId);
    assert.equal(sub.status, "SUBMITTED");
    assert.equal(sub.receipts.length, 1);
  });

  it("AF-031 邮件通知失败不回滚收件 (mail outage during submit, retry delivers safe localized email)", async () => {
    let nowSec = 1_766_390_400;
    const db = makeSeededDb(nowSec);
    const mail = new StubMailProvider();
    mail.plan({ outcome: "FAILED", retryable: true, reason: "provider_temporarily_disabled" }, { outcome: "SENT" });
    const repo = new D1CaseRepository(db, { now: () => nowSec, precheckEvaluator: createDomainPrecheckEvaluator() });
    const journal = new D1DeliveryJournal(db);
    const outbox = new SqlOutboxStore(d1SqlExecutor(db));
    const ctx = { tenantId: "t_qingyu", actorId: "u_linxia", channel: "WEB" as const, clientId: "web", requestId: "req_31", origin: "https://forms.example.org" };

    // Submit case while mail is down -> submission & receipt succeed and outbox row is written
    const c = await repo.createCase(ctx, "relocation", { formVersion: 3 }, "af031-create-00000001");
    let v = (await repo.patchCase(ctx, c.caseId, { version: c.version, fields: VALID_FIELDS }, "af031-patch-000000001")).version;
    v = (await repo.putAttachment(ctx, c.caseId, { version: v, key: "leasePages", upload: { attachmentId: "att_l31", fieldKey: "leasePages", objectKey: "k/l31", filename: "lease.pdf", mediaType: "application/pdf", sizeBytes: 100, state: "READY", sha256: "c".repeat(64), extracted: { documentNumber: "ZL-2846" } } }, "af031-up1-00000000001")).version;
    v = (await repo.putAttachment(ctx, c.caseId, { version: v, key: "signedProof", upload: { attachmentId: "att_s31", fieldKey: "signedProof", objectKey: "k/s31", filename: "proof.pdf", mediaType: "application/pdf", sizeBytes: 100, state: "READY", sha256: "d".repeat(64), extracted: { documentNumber: "ZL-2846", evidenceKind: "signedPage", allPartiesSigned: true } } }, "af031-up2-00000000001")).version;
    const pc = await repo.precheckCase(ctx, c.caseId, { version: v }, "af031-pc1-00000000001");
    const conf = await repo.requestConfirmation(ctx, c.caseId, { version: v, precheckId: pc.precheckId }, "af031-cf1-00000000001");
    const sub = await repo.approveConfirmation(ctx, conf.confirmationUrl.split("/confirm/")[1]!, { version: v + 1, approved: true }, "af031-ap1-00000000001");
    assert.equal(sub.status, "SUBMITTED");
    assert.equal(sub.receipts.length, 1);

    const outboxRow = db.raw.prepare("SELECT tenant_id, event_id FROM outbox WHERE case_id = ?").get(sub.caseId) as { tenant_id: string; event_id: string };
    assert.ok(outboxRow, "submission must enqueue outbox event");

    const deps = {
      mail,
      journal,
      outbox,
      recipients: TEST_RECIPIENTS,
      validity: ALWAYS_RELEVANT,
      now: () => nowSec,
    };

    await dispatchDueOutbox({ outbox, queue: { async send() {} }, now: () => nowSec });

    // Attempt 1: mail fails -> outbox schedules retry (PENDING), case remains SUBMITTED
    let acked = 0;
    const r1 = await handleNotifyBatch(deps, {
      queue: "a2aform-notify",
      messages: [{ body: { tenantId: outboxRow.tenant_id, eventId: outboxRow.event_id }, attempts: 1, ack() { acked++; }, retry() {} }],
    });
    assert.deepEqual(r1, ["RETRY_SCHEDULED"]);
    assert.equal(mail.sent.length, 0);
    assert.equal((await outbox.get(outboxRow.tenant_id, outboxRow.event_id))?.state, "PENDING");
    assert.equal((await repo.getCase(ctx, sub.caseId)).status, "SUBMITTED");

    // Attempt 2: mail recovers -> scheduled publisher re-dispatches PENDING -> QUEUED, consumer delivers
    nowSec += 600;
    await runScheduledJobs({
      outbox,
      queue: { async send() {} },
      mail,
      journal,
      objects: new MemoryObjectStore(),
      metadata: new D1UploadMetadataStore(db),
      now: () => nowSec,
    });
    const r2 = await handleNotifyBatch(deps, {
      queue: "a2aform-notify",
      messages: [{ body: { tenantId: outboxRow.tenant_id, eventId: outboxRow.event_id }, attempts: 2, ack() { acked++; }, retry() {} }],
    });
    assert.deepEqual(r2, ["SENT"]);
    assert.equal(acked, 2);
    assert.equal(mail.sent.length, 1);
    const bodyText = mail.sent[0]!.subject + " " + mail.sent[0]!.text;
    assert.ok(!bodyText.includes("ZL-2846"), "email must not contain raw lease number");
    assert.ok(!bodyText.includes("静安区示例路"), "email must not contain raw lease address");
    assert.ok(!bodyText.includes("approve"), "email must not contain approval credentials");

    for (const loc of ["zh-CN", "en", "ja", "es"] as const) {
      const rendered = renderNotification("NEEDS_INFO", loc, {
        organizationName: "Qingyu Tech",
        entryLink: `https://forms.example.org/me/cases/${sub.caseId}`,
      });
      assert.ok(!rendered.subject.includes("{") && !rendered.text.includes("{"), `unreplaced var in ${loc}`);
    }
  });

  it("AF-036 人工复核纠正提取错误 (misread ZL-2848 corrected to ZL-2846; original bytes untouched)", async () => {
    const objects = new MemoryObjectStore();
    const rawBytes = makePdfBytes("Lease Contract No: ZL-2848 Renter: Lin Xia 2026-06-01 to 2027-05-31");
    const origHash = await sha256Hex(rawBytes);
    await objects.put("t/t_qingyu/cases/c_36/att_1/lease.pdf", rawBytes, { contentType: "application/pdf", sha256Hex: origHash });

    const extractor = new PdfTextLayerExtractor();
    const ex = await extractor.extract({ attachmentId: "att_1", fieldKey: "leasePages", mediaType: "application/pdf", bytes: rawBytes , sha256Hex: origHash });
    const cand = ex.candidates.find((c) => c.key === "leaseNo");
    assert.ok(cand, "expected extracted leaseNo candidate");
    assert.equal(cand.value, "ZL-2848");

    const ledger = reviewCandidate(emptyLedger(), cand, { kind: "CORRECT", value: "ZL-2846" }, { principalId: "u_linxia", role: "applicant" }, Date.now());
    const prov = ledger.fields.leaseNo;
    assert.ok(prov);
    assert.equal(prov.origin, "HUMAN_CORRECTED");
    assert.equal(prov.extracted?.value, "ZL-2848");
    assert.equal(prov.value, "ZL-2846");
    assert.equal(prov.correctedBy, "u_linxia");

    const stored = await objects.get("t/t_qingyu/cases/c_36/att_1/lease.pdf");
    assert.ok(stored);
    assert.equal(await sha256Hex(stored.bytes), origHash);

    const db = makeSeededDb();
    const repo = new D1CaseRepository(db, { precheckEvaluator: createDomainPrecheckEvaluator() });
    const ctx = { tenantId: "t_qingyu", actorId: "u_linxia", channel: "WEB" as const, clientId: "web", requestId: "req_36", origin: "http://127.0.0.1:8787" };
    const c = await repo.createCase(ctx, "relocation", { formVersion: 3 }, "af036-create-00000001");
    let v = (await repo.patchCase(ctx, c.caseId, { version: c.version, fields: { ...VALID_FIELDS, leaseNo: String(prov.value) } }, "af036-patch-000000001")).version;
    v = (await repo.putAttachment(ctx, c.caseId, { version: v, key: "leasePages", upload: { attachmentId: "att_l36", fieldKey: "leasePages", objectKey: "k/l36", filename: "lease.pdf", mediaType: "application/pdf", sizeBytes: rawBytes.byteLength, state: "READY", sha256: origHash, extracted: { documentNumber: String(prov.value), rawExtractedDocumentNumber: String(prov.extracted?.value), correctedBy: prov.correctedBy } } }, "af036-up1-00000000001")).version;
    v = (await repo.putAttachment(ctx, c.caseId, { version: v, key: "signedProof", upload: { attachmentId: "att_s36", fieldKey: "signedProof", objectKey: "k/s36", filename: "proof.pdf", mediaType: "application/pdf", sizeBytes: 100, state: "READY", sha256: "e".repeat(64), extracted: { documentNumber: "ZL-2846", evidenceKind: "signedPage", allPartiesSigned: true } } }, "af036-up2-00000000001")).version;
    const pc = await repo.precheckCase(ctx, c.caseId, { version: v }, "af036-pc1-00000000001");
    assert.equal(pc.passed, true);
  });

  it("AF-037 受控 Zone 自定义域名验证后绑定机构 (missing/mismatch/valid TXT + tenant isolation)", async () => {
    const db = makeSeededDb();
    const idStore = new D1IdentityStore(db);
    let dnsRecords: string[] = [];
    const domainSvc = new CustomDomainService({
      store: idStore,
      dnsVerifier: { async lookupTxtRecords() { return dnsRecords; }, async checkHttpsReady() { return true; } },
    });

    const pending = await domainSvc.requestDomainBinding("t_qingyu", "forms.example.org");
    assert.equal(pending.state, "PENDING");

    dnsRecords = [];
    const r1 = await domainSvc.verifyDomainBinding("t_qingyu", "forms.example.org");
    assert.equal(r1.verified, false);
    assert.equal(r1.reason, "TXT_RECORD_MISSING");

    dnsRecords = ["a2aform-verify=wrong-token"];
    const r2 = await domainSvc.verifyDomainBinding("t_qingyu", "forms.example.org");
    assert.equal(r2.verified, false);
    assert.equal(r2.reason, "TXT_RECORD_MISMATCH");

    dnsRecords = [(pending as any).expectedTxtValue ?? pending.verificationToken];
    const r3 = await domainSvc.verifyDomainBinding("t_qingyu", "forms.example.org");
    assert.equal(r3.verified, true);
    assert.equal(r3.record.state, "ACTIVE");

    const handler = createIntegratedWorkerHandler({ d1Override: db });
    const env: WorkerEnv = { CORE_SHA: "test-sha", DB: db as unknown as WorkerEnv["DB"] };
    const dummyCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const res = await handler.fetch!(
      new Request("https://forms.example.org/api/v1/forms/relocation/manifest") as any,
      env,
      dummyCtx,
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as { slug: string };
    assert.equal(body.slug, "relocation");

    await assert.rejects(
      () => domainSvc.requestDomainBinding("t_other", "forms.example.org"),
      (err: any) => err.status === 409,
    );
  });

  it("AF-045 确认提交原子性 (concurrent approvals + fault rollback leave zero partial state)", async () => {
    const db = makeSeededDb();
    const repo = new D1CaseRepository(db, { precheckEvaluator: createDomainPrecheckEvaluator() });
    const ctx = { tenantId: "t_qingyu", actorId: "u_linxia", channel: "WEB" as const, clientId: "web", requestId: "req_45", origin: "http://127.0.0.1:8787" };

    const c = await repo.createCase(ctx, "relocation", { formVersion: 3 }, "af045-create-00000001");
    let v = (await repo.patchCase(ctx, c.caseId, { version: c.version, fields: VALID_FIELDS }, "af045-patch-000000001")).version;
    v = (await repo.putAttachment(ctx, c.caseId, { version: v, key: "leasePages", upload: { attachmentId: "att_l45", fieldKey: "leasePages", objectKey: "k/l45", filename: "lease.pdf", mediaType: "application/pdf", sizeBytes: 100, state: "READY", sha256: "f".repeat(64), extracted: { documentNumber: "ZL-2846" } } }, "af045-up1-00000000001")).version;
    v = (await repo.putAttachment(ctx, c.caseId, { version: v, key: "signedProof", upload: { attachmentId: "att_s45", fieldKey: "signedProof", objectKey: "k/s45", filename: "proof.pdf", mediaType: "application/pdf", sizeBytes: 100, state: "READY", sha256: "1".repeat(64), extracted: { documentNumber: "ZL-2846", evidenceKind: "signedPage", allPartiesSigned: true } } }, "af045-up2-00000000001")).version;
    const pc = await repo.precheckCase(ctx, c.caseId, { version: v }, "af045-pc1-00000000001");
    const conf = await repo.requestConfirmation(ctx, c.caseId, { version: v, precheckId: pc.precheckId }, "af045-cf1-00000000001");
    const confId = conf.confirmationUrl.split("/confirm/")[1]!;

    // Simulate outbox write error inside D1 batch -> entire transaction rolls back cleanly
    db.raw.exec(`CREATE TRIGGER fail_outbox_once BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'SIMULATED_OUTBOX_FAIL'); END;`);
    await assert.rejects(() =>
      repo.approveConfirmation(ctx, confId, { version: v + 1, approved: true }, "af045-fail-0000000001"),
    );
    db.raw.exec("DROP TRIGGER fail_outbox_once;");

    const afterFail = await repo.getCase(ctx, c.caseId);
    assert.equal(afterFail.status, "AWAITING_CONFIRMATION");
    assert.equal(afterFail.receipts.length, 0);

    // Two concurrent approvals with DIFFERENT Idempotency-Keys -> exactly 1 succeeds, 1 fails
    const [rA, rB] = await Promise.allSettled([
      repo.approveConfirmation(ctx, confId, { version: v + 1, approved: true }, "af045-race-A-00000001"),
      repo.approveConfirmation(ctx, confId, { version: v + 1, approved: true }, "af045-race-B-00000002"),
    ]);
    assert.equal([rA, rB].filter((r) => r.status === "fulfilled").length, 1);
    assert.equal([rA, rB].filter((r) => r.status === "rejected").length, 1);

    const subCount = db.raw.prepare("SELECT COUNT(*) as n FROM submissions WHERE case_id = ?").get(c.caseId) as { n: number };
    const outboxCount = db.raw.prepare("SELECT COUNT(*) as n FROM outbox WHERE case_id = ?").get(c.caseId) as { n: number };
    assert.equal(subCount.n, 1);
    assert.equal(outboxCount.n, 2); // 1 applicant + 1 reviewer for the single submission
  });

  it("AF-046 队列重复投递和死信 (eventId dedupe, timeout reconciliation, DLQ & manual replay)", async () => {
    let nowSec = 1_766_390_400;
    const db = makeSeededDb(nowSec);
    const mail = new StubMailProvider();
    const journal = new D1DeliveryJournal(db);
    const outbox = new SqlOutboxStore(d1SqlExecutor(db));

    // Seed two real outbox rows (using a real case so FK holds)
    const repo = new D1CaseRepository(db, { now: () => nowSec, precheckEvaluator: createDomainPrecheckEvaluator() });
    const ctx = { tenantId: "t_qingyu", actorId: "u_linxia", channel: "WEB" as const, clientId: "web", requestId: "req_46", origin: "https://forms.example.org" };
    const c = await repo.createCase(ctx, "relocation", { formVersion: 3 }, "af046-create-00000001");
    db.raw
      .prepare("INSERT INTO outbox (tenant_id, event_id, case_id, version, kind, audience, next_attempt_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run("t_qingyu", "evt_dedupe_46", c.caseId, 1, "CASE_SUBMITTED", "applicant", 0);
    db.raw
      .prepare("INSERT INTO outbox (tenant_id, event_id, case_id, version, kind, audience, next_attempt_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run("t_qingyu", "evt_dlq_46", c.caseId, 2, "CASE_SUBMITTED", "applicant", 0);

    const deps = {
      mail,
      journal,
      outbox,
      recipients: TEST_RECIPIENTS,
      validity: ALWAYS_RELEVANT,
      now: () => nowSec,
    };

    await dispatchDueOutbox({ outbox, queue: { async send() {} }, now: () => nowSec });

    // 1. Timeout after provider delivered -> held as SENDING, Cron reconciles via lookup() without double-send
    mail.plan({ outcome: "UNKNOWN", reason: "timeout", deliveredAnyway: true } as any);
    let acked = 0;
    const u1 = await handleNotifyBatch(deps, {
      queue: "a2aform-notify",
      messages: [{ body: { tenantId: "t_qingyu", eventId: "evt_dedupe_46" }, attempts: 1, ack() { acked++; }, retry() {} }],
    });
    assert.deepEqual(u1, ["UNKNOWN_HELD"]);
    assert.equal((await outbox.get("t_qingyu", "evt_dedupe_46"))?.state, "SENDING");

    nowSec += 1200;
    await runScheduledJobs({
      outbox,
      queue: { async send() {} },
      mail,
      journal,
      objects: new MemoryObjectStore(),
      metadata: new D1UploadMetadataStore(db),
      now: () => nowSec,
    });
    assert.ok(mail.lookupCalls >= 1, "Cron reconcile must look up provider status");
    assert.equal((await outbox.get("t_qingyu", "evt_dedupe_46"))?.state, "SENT");
    assert.equal(mail.countSent("evt_dedupe_46"), 0, "reconciled via lookup without sending duplicate");

    // 2. Duplicate delivery of already-reconciled eventId is deduplicated
    const dupRes = await handleNotifyBatch(deps, {
      queue: "a2aform-notify",
      messages: [{ body: { tenantId: "t_qingyu", eventId: "evt_dedupe_46" }, attempts: 2, ack() { acked++; }, retry() {} }],
    });
    assert.deepEqual(dupRes, ["ALREADY_DONE"]);
    assert.equal(acked, 2);

    // 3. Persistent failure -> DLQ records dead-letter; manual replay after recovery delivers
    let dlqAcked = 0;
    await handleDeadLetterBatch(deps, {
      queue: "a2aform-notify",
      messages: [{ body: { tenantId: "t_qingyu", eventId: "evt_dlq_46" }, attempts: 5, ack() { dlqAcked++; }, retry() {} }],
    });
    assert.equal(dlqAcked, 1);
    const dlqRec = await outbox.get("t_qingyu", "evt_dlq_46");
    assert.equal(dlqRec?.state, "DEAD");
    assert.equal(await journal.lastOutcome("t_qingyu", "evt_dlq_46"), "DEAD");

    const queued: any[] = [];
    const replayStatus = await replayDeadEvent(
      { outbox, mail, journal, now: () => nowSec },
      { tenantId: "t_qingyu", eventId: "evt_dlq_46", operatorId: "op_admin" },
    );
    assert.equal(replayStatus, "REQUEUED");
    await dispatchDueOutbox({ outbox, queue: { async send(m) { queued.push(m); } }, now: () => nowSec });
    const replayRes = await handleNotifyBatch(deps, {
      queue: "a2aform-notify",
      messages: [{ body: { tenantId: "t_qingyu", eventId: "evt_dlq_46" }, attempts: 1, ack() { acked++; }, retry() {} }],
    });
    assert.deepEqual(replayRes, ["SENT"]);
    const afterReplay = await outbox.get("t_qingyu", "evt_dlq_46");
    assert.equal(afterReplay?.state, "SENT");
    assert.equal(mail.countSent("evt_dlq_46"), 1);
  });

  it("AF-047 文件隔离和孤儿清理 (orphan R2 object cleaned by scheduled job; referenced receipt files preserved)", async () => {
    const nowSec = 1_766_390_400;
    const db = makeSeededDb(nowSec);
    const objects = new MemoryObjectStore(() => nowSec);
    const metaStore = new D1UploadMetadataStore(db);
    const outbox = new SqlOutboxStore(d1SqlExecutor(db));
    const journal = new D1DeliveryJournal(db);
    const mail = new StubMailProvider();

    const repo = new D1CaseRepository(db, { now: () => nowSec, precheckEvaluator: createDomainPrecheckEvaluator() });
    const ctx = { tenantId: "t_qingyu", actorId: "u_linxia", channel: "WEB" as const, clientId: "web", requestId: "req_47", origin: "http://127.0.0.1:8787" };
    const c = await repo.createCase(ctx, "relocation", { formVersion: 3 }, "af047-create-00000001");
    const v = (await repo.patchCase(ctx, c.caseId, { version: c.version, fields: VALID_FIELDS }, "af047-patch-000000001")).version;

    const refKey = `t/t_qingyu/cases/${c.caseId}/att_ref/proof.pdf`;
    const refBytes = makePdfBytes("Contract No: ZL-2846 Signature Page");
    await objects.put(refKey, refBytes, { contentType: "application/pdf", sha256Hex: await sha256Hex(refBytes) });
    await repo.putAttachment(ctx, c.caseId, { version: v, key: "signedProof", upload: { attachmentId: "att_ref", fieldKey: "signedProof", objectKey: refKey, filename: "proof.pdf", mediaType: "application/pdf", sizeBytes: refBytes.byteLength, state: "READY", sha256: await sha256Hex(refBytes), extracted: { documentNumber: "ZL-2846", evidenceKind: "signedPage", allPartiesSigned: true } } }, "af047-up1-00000000001");

    // Simulate R2 write succeeded then D1 write failed -> unreferenced orphan object in R2
    const orphanKey = `t/t_qingyu/cases/${c.caseId}/att_orphan/dangling.pdf`;
    await objects.put(orphanKey, makePdfBytes("orphan"), { contentType: "application/pdf" });
    assert.equal((await objects.list("t/")).length, 2);

    const sweep = await runScheduledJobs({
      outbox,
      queue: { async send() {} },
      mail,
      journal,
      objects,
      metadata: metaStore,
      now: () => nowSec + 100_000,
    });
    assert.ok(sweep.cleanup, "scheduled cleanup should run without error");
    assert.equal(await objects.get(orphanKey), null, "orphan object must be deleted");
    assert.ok(await objects.get(refKey), "referenced attachment must NEVER be deleted");
  });
});
