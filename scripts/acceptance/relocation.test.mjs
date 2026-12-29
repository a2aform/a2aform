import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { applyMigrations, SqliteD1Database } from "../../packages/adapters/d1/src/sqlite-d1.ts";
import { D1IdentityStore } from "../../packages/adapters/d1/src/d1-identity-store.ts";
import { SessionManager } from "../../packages/adapters/identity/src/sessions.ts";
import worker from "../../apps/worker/src/index.ts";
import { run } from "./relocation.mjs";

const origin = "https://synthetic.example";
const link = origin + "/f/relocation";
const optIn = { A2AFORM_ACCEPTANCE_ORIGIN: origin, A2AFORM_ACCEPTANCE_WRITE: "synthetic-relocation" };

async function fixture(t, { marked = true, tamper = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "a2aform-synthetic-"));
  const db = new SqliteD1Database(":memory:");
  t.after(() => {
    db.raw.close();
    rmSync(dir, { recursive: true, force: true });
  });
  applyMigrations(db, fileURLToPath(new URL("../../migrations/d1", import.meta.url)));
  const manifest = JSON.parse(readFileSync(new URL("../../fixtures/manifest.zh-CN.json", import.meta.url)));
  if (marked) manifest.title += "（验收）";
  manifest.visibility = "private";
  manifest.allowedApplicants = ["applicant"];
  db.raw.exec(`
    INSERT INTO tenants (tenant_id, display_name, enabled, policy_json) VALUES ('test','Test',1,'{}');
    INSERT INTO tenant_hosts (hostname, tenant_id, state, verified_at, verification_token, https_enabled)
      VALUES ('synthetic.example','test','ACTIVE',unixepoch(),'synthetic',1);
    INSERT INTO principals (tenant_id, principal_id, kind) VALUES
      ('test','applicant','USER'),('test','reviewer','USER');
    INSERT INTO forms (tenant_id, form_id, slug, enabled, mcp_enabled, a2a_enabled)
      VALUES ('test','form_relocation','relocation',1,1,1);
    INSERT INTO form_roles (tenant_id, form_id, principal_id, role)
      VALUES ('test','form_relocation','reviewer','REVIEWER'),('test','form_relocation','reviewer','SPECIALIST');
    INSERT INTO form_routing_policies (tenant_id, form_id, default_reviewer_id, default_specialist_id, reviewer_role, updated_at)
      VALUES ('test','form_relocation','reviewer','reviewer','REVIEWER',unixepoch());
    INSERT INTO retention_policies (tenant_id, draft_ttl_seconds, quarantine_upload_ttl_seconds, idempotency_ttl_seconds, audit_retention_seconds, updated_at)
      VALUES ('test',7776000,3600,86400,31536000,unixepoch());
  `);
  db.raw.prepare("INSERT INTO form_versions (tenant_id,form_id,form_version,definition_json,published_at) VALUES ('test','form_relocation',?,?,unixepoch())")
    .run(manifest.formVersion, JSON.stringify(manifest));

  const sessions = new SessionManager({ store: new D1IdentityStore(db) });
  async function state(role) {
    const s = await sessions.createUserSession("test", role);
    const path = join(dir, role + ".json");
    writeFileSync(path, JSON.stringify({ cookies: [{ name: "__Host-a2aform", value: s.sessionId,
      domain: "synthetic.example", path: "/", httpOnly: true, secure: true, expires: s.expiresAt / 1000 }] }),
      { mode: 0o600 });
    return path;
  }
  const config = { ...optIn, A2AFORM_APPLICANT_STATE: await state("applicant"), A2AFORM_REVIEWER_STATE: await state("reviewer") };
  const files = [], notifications = [], pending = [], queue = [];
  db.raw.exec(`
    INSERT INTO verified_emails (tenant_id,principal_id,email,locale,verified_at)
      VALUES ('test','applicant','applicant@example.test','en',1),('test','reviewer','reviewer@example.test','zh-CN',1);
    UPDATE tenants SET policy_json='{"notificationEmails":{"applicant":"old@example.test","reviewer":"other@example.test"}}'
      WHERE tenant_id='test';
  `);
  const env = {
    APP_ENV: "production", DB: db, ENABLE_MCP: "true", APP_ORIGIN: origin,
    EMAIL_LOGIN: "true", EMAIL_LOGIN_SECRET: "s".repeat(43), EMAIL_PROVIDER: "cloudflare", EMAIL_FROM: "forms@example.test",
    NOTIFY_QUEUE: { async send(body) { queue.push(body); } },
    EMAIL: { async send(message) { notifications.push(message); return { messageId: crypto.randomUUID() }; } },
    FILES: { async put(_key, bytes) { files.push(bytes); } },
    ASSETS: { async fetch() { return new Response("<html></html>", { headers: { "content-type": "text/html" } }); } },
  };
  const logs = [];
  t.mock.method(console, "warn", () => {});
  const fetchImpl = async (url, init) => {
    assert.equal(url.origin, origin);
    assert.equal(init.redirect, "manual");
    const req = new Request(url, init);
    if (url.pathname === "/f/relocation" && req.method === "POST") {
      assert.equal(req.headers.has("cookie"), false);
      assert.ok(req.headers.has("authorization"));
    } else {
      assert.equal(req.headers.has("authorization"), false);
    }
    const result = await worker.fetch(req, env, { waitUntil(p) { pending.push(p); }, passThroughOnException() {} });
    await Promise.all(pending.splice(0));
    if (queue.length) await worker.queue({ queue: "notify", messages: queue.splice(0).map(body => ({
      body, ack() {}, retry() { assert.fail("unexpected retry"); },
    })) }, env, {});
    if (tamper) return tamper(url, result);
    return result;
  };
  return { db, files, logs, config, notifications, exercise: () => run(link, config, fetchImpl, (s) => logs.push(s)) };
}

test("wrong link, wrong host, no opt-in, or excessive pause fail before any request", async () => {
  let count = 0;
  for (const [url, env] of [
    [link, {}], [link, { ...optIn, A2AFORM_ACCEPTANCE_PAUSE_SECONDS: 999 }],
    [link + "?caseId=existing", optIn], [link.replace("https:", "http:"), optIn],
    [link.replace("synthetic", "other"), optIn], [origin + "/f/another", optIn],
  ]) await assert.rejects(() => run(url, env, () => count++));
  assert.equal(count, 0);
});

test("an unmarked form never triggers registration or application", async (t) => {
  const f = await fixture(t, { marked: false });
  await assert.rejects(f.exercise, /synthetic-manifest-required/);
  assert.equal(f.db.raw.prepare("SELECT COUNT(*) n FROM oauth_clients").get().n, 0);
  assert.equal(f.db.raw.prepare("SELECT COUNT(*) n FROM cases").get().n, 0);
});

test("an OAuth callback with the wrong state fails closed", async (t) => {
  const f = await fixture(t, { tamper(url, response) {
    if (url.pathname === "/oauth/authorize" && response.status === 303) {
      const callback = new URL(response.headers.get("location"));
      callback.searchParams.set("state", "unexpected");
      return new Response(null, { status: 303, headers: { location: callback.href } });
    }
    return response;
  } });
  await assert.rejects(f.exercise, /invalid-callback/);
  assert.equal(f.db.raw.prepare("SELECT COUNT(*) n FROM cases").get().n, 0);
});

test("a foreign confirmation URL stops before approval and still revokes the grant", async (t) => {
  const f = await fixture(t, { async tamper(url, response) {
    if (url.pathname === "/f/relocation" && response.headers.get("content-type")?.includes("application/json")) {
      const message = await response.json();
      const confirmation = message.result?.structuredContent?.confirmation;
      if (confirmation) confirmation.confirmationUrl = "https://other.example/confirm/wrong";
      return Response.json(message);
    }
    return response;
  } });
  await assert.rejects(f.exercise, /confirmation-origin-or-status/);
  assert.equal(f.db.raw.prepare("SELECT COUNT(*) n FROM submissions").get().n, 0);
  assert.equal(f.db.raw.prepare("SELECT COUNT(*) n FROM oauth_access_tokens WHERE revoked_at IS NOT NULL").get().n, 1);
});

test("private relocation through production Worker routes, local D1 and in-memory files", async (t) => {
  const f = await fixture(t);
  await f.exercise();
  assert.deepEqual(f.logs.map((s) => JSON.parse(s).stage), [
    "DISCOVERED", "AUTHORIZED", "DRAFT", "LEASE_NO_MISMATCH_BLOCKED",
    "AWAITING_CONFIRMATION", "SUBMITTED", "NEEDS_INFO", "AWAITING_CONFIRMATION", "SUBMITTED",
    "ACCEPTED", "REVOKED", "WORKFLOW_PASSED",
  ]);
  assert.doesNotMatch(f.logs.join("\n"), /__Host-|Bearer|a2a_at_|\?|https?:|ZL-|applicant|reviewer|rcpt_|cf_|%PDF/);
  assert.equal(f.files.length, 4);
  const applicant = f.notifications.filter(m => m.to === "applicant@example.test");
  const reviewer = f.notifications.filter(m => m.to === "reviewer@example.test");
  assert.equal(f.notifications.length, 6);
  assert.equal(applicant.length, 4);
  assert.equal(reviewer.length, 2);
  for (const m of applicant) assert.ok(m.text.includes(link) && !m.text.includes("/staff/"));
  for (const m of reviewer) assert.ok(m.text.includes(origin + "/staff/inbox"));
  assert.doesNotMatch(JSON.stringify(f.notifications), /ZL-|Synthetic Applicant|__Host-|Acceptance Test Road/);
  const count = (sql) => f.db.raw.prepare(sql).get().n;
  assert.equal(count("SELECT COUNT(*) n FROM cases WHERE status='ACCEPTED'"), 1);
  assert.equal(count("SELECT COUNT(*) n FROM submissions"), 2);
  assert.equal(count("SELECT COUNT(*) n FROM outbox"), 6);
  assert.equal(count("SELECT COUNT(*) n FROM oauth_access_tokens WHERE revoked_at IS NULL"), 0);
});
