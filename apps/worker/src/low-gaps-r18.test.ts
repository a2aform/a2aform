// Round 18 low-severity gaps: confirmation preview reports the round of its own submission and
// the link state; MCP/A2A channel-disabled messages are localized. Fictional data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import { channelDisabledMessage } from "./agents/oauth-hooks.ts";
import worker from "./index.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const ORIGIN = "http://127.0.0.1:8787";

function seeded(): SqliteD1Database {
  const db = new SqliteD1Database(":memory:");
  applyMigrations(db, resolve(ROOT, "migrations/d1"));
  db.raw.exec(readFileSync(resolve(ROOT, "scripts/local/seed-local.sql"), "utf8"));
  return db;
}
function envOf(db: SqliteD1Database): WorkerEnv {
  return { CORE_SHA: "test", APP_ENV: "local", APP_ORIGIN: ORIGIN, DB: db as unknown as WorkerEnv["DB"] } as WorkerEnv;
}
interface Session { cookie: string; csrf: string }
async function call(db: SqliteD1Database, method: string, path: string, opts: { session?: Session; body?: unknown; accept?: string } = {}) {
  const headers: Record<string, string> = { accept: opts.accept ?? "application/json" };
  if (opts.session) {
    headers.cookie = opts.session.cookie;
    if (method !== "GET") { headers["x-csrf-token"] = opts.session.csrf; headers.origin = ORIGIN; }
  }
  let body: string | undefined;
  if (opts.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(opts.body); }
  if (["POST", "PATCH", "PUT", "DELETE"].includes(method)) headers["idempotency-key"] = "lg18-" + Math.random().toString(36).slice(2) + "-" + Date.now();
  const res = await worker.fetch(new Request(ORIGIN + path, { method, headers, body }) as never, envOf(db), ctx);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text };
}
async function login(db: SqliteD1Database, principalId: string): Promise<Session> {
  const res = await worker.fetch(new Request(ORIGIN + "/auth/local-login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ principalId, tenantId: "t_qingyu" }) }) as never, envOf(db), ctx);
  assert.equal(res.status, 200);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const json = (await res.json()) as { csrfToken: string };
  return { cookie, csrf: json.csrfToken };
}

async function confirmRound(db: SqliteD1Database, applicant: Session, caseId: string) {
  let view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
  const pre = await call(db, "POST", "/api/v1/cases/" + caseId + "/prechecks", { session: applicant, body: { version: view.json.version } });
  assert.equal(pre.status, 200, pre.text);
  view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
  const conf = await call(db, "POST", "/api/v1/cases/" + caseId + "/confirmations", { session: applicant, body: { version: view.json.version, precheckId: pre.json.precheckId ?? pre.json.id } });
  assert.ok(conf.status === 200 || conf.status === 201, conf.text);
  const confId = conf.json.confirmationId ?? String(conf.json.confirmationUrl ?? "").split("/confirm/")[1];
  const preview = await call(db, "GET", "/confirm/" + confId, { session: applicant });
  assert.equal(preview.status, 200, preview.text);
  const approved = await call(db, "POST", "/api/v1/confirmations/" + confId + "/approve", { session: applicant, body: { version: preview.json.caseView.version, approved: true } });
  assert.ok(approved.status === 200 || approved.status === 201, approved.text);
  return { confId, pending: preview.json };
}

describe("low-severity gaps (round 18)", () => {
  it("confirmation preview reports the round of its own submission before and after it is used", async () => {
    const db = seeded();
    const applicant = await login(db, "u_linxia");
    const reviewer = await login(db, "r_hr1");
    const created = await call(db, "POST", "/api/v1/forms/relocation/cases", { session: applicant, body: { formVersion: 3 } });
    assert.equal(created.status, 201, created.text);
    const caseId = created.json.caseId as string;
    let view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    const patched = await call(db, "PATCH", "/api/v1/cases/" + caseId, { session: applicant, body: { version: view.json.version, fields: { renterName: "林夏", address: "青屿市松月路18号302室", leaseStart: "2026-06-01", leaseEnd: "2027-05-31", leaseNo: "ZL-2846" } } });
    assert.equal(patched.status, 200, patched.text);
    for (const [key, name] of [["leasePages", "lease-ZL-2846.pdf"], ["signedProof", "proof-ZL-2846.pdf"]] as const) {
      view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
      const fd = new FormData();
      fd.set("key", key);
      fd.set("version", String(view.json.version));
      fd.set("file", new Blob([`%PDF-1.4\n% ${name}\n%%EOF\n`], { type: "application/pdf" }), name);
      const up = await worker.fetch(new Request(ORIGIN + "/api/v1/cases/" + caseId + "/attachments", { method: "POST", headers: { cookie: applicant.cookie, "x-csrf-token": applicant.csrf, origin: ORIGIN, "idempotency-key": "lg18-up-" + key + "-" + Date.now() }, body: fd }) as never, envOf(db), ctx);
      assert.ok(up.status === 200 || up.status === 201, await up.text());
    }
    const first = await confirmRound(db, applicant, caseId);
    assert.equal(first.pending.round, 1);
    assert.equal(first.pending.state, "OPEN");
    let reopened = await call(db, "GET", "/confirm/" + first.confId, { session: applicant });
    assert.equal(reopened.json.state, "CONSUMED");
    assert.equal(reopened.json.round, 1, "initial confirmation keeps round 1 after submission");

    const detail = await call(db, "GET", "/api/v1/reviewer/cases/" + caseId, { session: reviewer });
    const corr = await call(db, "POST", "/api/v1/cases/" + caseId + "/corrections", { session: reviewer, body: { version: detail.json.version, keys: ["renterName"], reason: "请核对姓名（虚构测试）。" } });
    assert.equal(corr.status, 201, corr.text);
    view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    const fix = await call(db, "PATCH", "/api/v1/cases/" + caseId, { session: applicant, body: { version: view.json.version, fields: { renterName: "林夏（已核对）" } } });
    assert.equal(fix.status, 200, fix.text);
    const second = await confirmRound(db, applicant, caseId);
    assert.equal(second.pending.round, 2);
    reopened = await call(db, "GET", "/confirm/" + second.confId, { session: applicant });
    assert.equal(reopened.json.state, "CONSUMED");
    assert.equal(reopened.json.round, 2, "correction confirmation keeps round 2 after submission");
    const firstAgain = await call(db, "GET", "/confirm/" + first.confId, { session: applicant });
    assert.equal(firstAgain.json.round, 1, "initial confirmation keeps round 1 after the correction submission");
  });

  it("confirmation round follows submission order when both confirmations are created in the same second", async () => {
    const db = seeded();
    const applicant = await login(db, "u_linxia");
    const reviewer = await login(db, "r_hr1");
    const created = await call(db, "POST", "/api/v1/forms/relocation/cases", { session: applicant, body: { formVersion: 3 } });
    assert.equal(created.status, 201, created.text);
    const caseId = created.json.caseId as string;
    let view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    const patched = await call(db, "PATCH", "/api/v1/cases/" + caseId, { session: applicant, body: { version: view.json.version, fields: { renterName: "林夏", address: "青屿市松月路18号302室", leaseStart: "2026-06-01", leaseEnd: "2027-05-31", leaseNo: "ZL-2846" } } });
    assert.equal(patched.status, 200, patched.text);
    for (const [key, name] of [["leasePages", "lease-ZL-2846.pdf"], ["signedProof", "proof-ZL-2846.pdf"]] as const) {
      view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
      const fd = new FormData();
      fd.set("key", key);
      fd.set("version", String(view.json.version));
      fd.set("file", new Blob([`%PDF-1.4\n% ${name}\n%%EOF\n`], { type: "application/pdf" }), name);
      const up = await worker.fetch(new Request(ORIGIN + "/api/v1/cases/" + caseId + "/attachments", { method: "POST", headers: { cookie: applicant.cookie, "x-csrf-token": applicant.csrf, origin: ORIGIN, "idempotency-key": "lg18-same-sec-up-" + key + "-" + Date.now() }, body: fd }) as never, envOf(db), ctx);
      assert.ok(up.status === 200 || up.status === 201, await up.text());
    }
    const first = await confirmRound(db, applicant, caseId);
    const detail = await call(db, "GET", "/api/v1/reviewer/cases/" + caseId, { session: reviewer });
    const corr = await call(db, "POST", "/api/v1/cases/" + caseId + "/corrections", { session: reviewer, body: { version: detail.json.version, keys: ["renterName"], reason: "请核对姓名（虚构测试）。" } });
    assert.equal(corr.status, 201, corr.text);
    view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    const fix = await call(db, "PATCH", "/api/v1/cases/" + caseId, { session: applicant, body: { version: view.json.version, fields: { renterName: "林夏（已核对）" } } });
    assert.equal(fix.status, 200, fix.text);
    const second = await confirmRound(db, applicant, caseId);

    // Force the worst case: both confirmations in the same second, and the correction
    // confirmation's random id sorting before the initial one.
    const rows = db.raw.prepare("SELECT confirmation_id, awaiting_version, created_at FROM confirmations WHERE case_id = ? ORDER BY awaiting_version").all(caseId) as Array<{ confirmation_id: string; awaiting_version: number; created_at: number }>;
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.confirmation_id, first.confId);
    assert.equal(rows[1]!.confirmation_id, second.confId);
    const sameSecond = Math.min(rows[0]!.created_at, rows[1]!.created_at);
    db.raw.prepare("UPDATE confirmations SET created_at = ?, expires_at = ? + 600 WHERE case_id = ?").run(sameSecond, sameSecond, caseId);
    if (!(second.confId < first.confId)) {
      // Rename ids so the later confirmation sorts first; submissions reference confirmation_id.
      const [lo, hi] = [second.confId, first.confId].sort();
      db.raw.exec("PRAGMA foreign_keys = OFF");
      for (const table of ["confirmations", "submissions"]) {
        db.raw.prepare(`UPDATE ${table} SET confirmation_id = ? WHERE confirmation_id = ?`).run("cf_swap_tmp", hi);
        db.raw.prepare(`UPDATE ${table} SET confirmation_id = ? WHERE confirmation_id = ?`).run(hi, lo);
        db.raw.prepare(`UPDATE ${table} SET confirmation_id = ? WHERE confirmation_id = ?`).run(lo, "cf_swap_tmp");
      }
      db.raw.exec("PRAGMA foreign_keys = ON");
    }
    const after = db.raw.prepare("SELECT confirmation_id, awaiting_version, created_at FROM confirmations WHERE case_id = ? ORDER BY awaiting_version").all(caseId) as Array<{ confirmation_id: string; awaiting_version: number; created_at: number }>;
    assert.equal(after[0]!.created_at, after[1]!.created_at, "both confirmations share created_at");
    assert.ok(after[1]!.confirmation_id < after[0]!.confirmation_id, "correction confirmation id sorts before the initial one");
    const initialId = after[0]!.confirmation_id;
    const correctionId = after[1]!.confirmation_id;

    const initial = await call(db, "GET", "/confirm/" + initialId, { session: applicant });
    assert.equal(initial.status, 200, initial.text);
    assert.equal(initial.json.round, 1, "initial confirmation keeps round 1 when created_at ties");
    const correction = await call(db, "GET", "/confirm/" + correctionId, { session: applicant });
    assert.equal(correction.status, 200, correction.text);
    assert.equal(correction.json.round, 2, "correction confirmation keeps round 2 when created_at ties");
  });

  it("confirming an already-used link returns 409 with a message in the request language", async () => {
    const db = seeded();
    const applicant = await login(db, "u_linxia");
    const created = await call(db, "POST", "/api/v1/forms/relocation/cases", { session: applicant, body: { formVersion: 3 } });
    assert.equal(created.status, 201, created.text);
    const caseId = created.json.caseId as string;
    let view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    const patched = await call(db, "PATCH", "/api/v1/cases/" + caseId, { session: applicant, body: { version: view.json.version, fields: { renterName: "林夏", address: "青屿市松月路18号302室", leaseStart: "2026-06-01", leaseEnd: "2027-05-31", leaseNo: "ZL-2846" } } });
    assert.equal(patched.status, 200, patched.text);
    for (const [key, name] of [["leasePages", "lease-ZL-2846.pdf"], ["signedProof", "proof-ZL-2846.pdf"]] as const) {
      view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
      const fd = new FormData();
      fd.set("key", key);
      fd.set("version", String(view.json.version));
      fd.set("file", new Blob([`%PDF-1.4\n% ${name}\n%%EOF\n`], { type: "application/pdf" }), name);
      const up = await worker.fetch(new Request(ORIGIN + "/api/v1/cases/" + caseId + "/attachments", { method: "POST", headers: { cookie: applicant.cookie, "x-csrf-token": applicant.csrf, origin: ORIGIN, "idempotency-key": "lg18-used-up-" + key + "-" + Date.now() }, body: fd }) as never, envOf(db), ctx);
      assert.ok(up.status === 200 || up.status === 201, await up.text());
    }
    const first = await confirmRound(db, applicant, caseId);
    const currentVersion = (await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant })).json.version as number;
    const approveAgain = async (acceptLanguage: string | null) => {
      const headers: Record<string, string> = { accept: "application/json", cookie: applicant.cookie, "x-csrf-token": applicant.csrf, origin: ORIGIN, "content-type": "application/json", "idempotency-key": "lg18-used-" + Math.random().toString(36).slice(2) };
      if (acceptLanguage !== null) headers["accept-language"] = acceptLanguage;
      const res = await worker.fetch(new Request(ORIGIN + "/api/v1/confirmations/" + first.confId + "/approve", { method: "POST", headers, body: JSON.stringify({ version: currentVersion, approved: true }) }) as never, envOf(db), ctx);
      return { status: res.status, json: (await res.json()) as { code: string; message: string }, contentLanguage: res.headers.get("content-language") };
    };
    const seen = new Set<string>();
    for (const [lang, pattern] of [["zh-CN", /[\u4e00-\u9fff]/], ["en", /^[\x00-\x7f]+$/], ["ja", /[\u3040-\u30ff]/], ["es", /confirmaci/]] as const) {
      const r = await approveAgain(lang);
      assert.equal(r.status, 409, JSON.stringify(r.json));
      assert.equal(r.json.code, "CONFIRMATION_INVALIDATED");
      assert.notEqual(r.json.message, "This confirmation is no longer valid.", lang + ": message is localized");
      assert.match(r.json.message, pattern, lang + ": " + r.json.message);
      seen.add(r.json.message);
    }
    assert.equal(seen.size, 4, "four different localized messages");
    const none = await approveAgain(null);
    assert.equal(none.status, 409);
    assert.match(none.json.message, /[\u4e00-\u9fff]/, "no Accept-Language falls back to zh-CN");
  });

  it("channel-disabled messages exist in zh-CN, en, ja and es", () => {
    for (const channel of ["mcp", "a2a"] as const) {
      const msgs = ["zh-CN", "en", "ja", "es"].map((l) => channelDisabledMessage(channel, l, "form"));
      assert.equal(new Set(msgs).size, 4);
      assert.match(msgs[0]!, /[\u4e00-\u9fff]/);
      assert.match(msgs[2]!, /[\u3040-\u30ff]/);
      assert.equal(channelDisabledMessage(channel, "fr", "form"), msgs[0], "unknown language falls back to zh-CN");
      assert.equal(channelDisabledMessage(channel, null, "form"), msgs[0]);
    }
  });
});
