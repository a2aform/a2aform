
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import worker from "./index.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const AGENT = "a2a_at_local_linxia_relocation";

function seeded(): SqliteD1Database {
  const db = new SqliteD1Database(":memory:");
  applyMigrations(db, resolve(ROOT, "migrations/d1"));
  // Read the committed seed only. Regenerating it here rewrote the shared file while other
  // test files in the same parallel suite were reading it.
  db.raw.exec(readFileSync(resolve(ROOT, "scripts/local/seed-local.sql"), "utf8"));
  return db;
}

type Session = { cookie: string; csrf: string };

async function call(db: SqliteD1Database, method: string, url: string, opts: { host?: string; session?: Session; bearer?: string; body?: unknown; appEnv?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.host) headers.host = opts.host;
  if (opts.session) {
    headers.cookie = opts.session.cookie;
    if (method !== "GET") {
      headers["x-csrf-token"] = opts.session.csrf;
      headers.origin = new URL(url).protocol + "//" + (opts.host ?? new URL(url).host);
    }
  }
  if (opts.bearer) headers.authorization = "Bearer " + opts.bearer;
  if (method !== "GET") headers["idempotency-key"] = "p1-" + Math.random().toString(36).slice(2) + Date.now();
  let body: string | undefined;
  if (opts.body !== undefined) { body = JSON.stringify(opts.body); headers["content-type"] = "application/json"; }
  const env = { CORE_SHA: "test", APP_ENV: opts.appEnv ?? "local", DB: db as unknown as WorkerEnv["DB"] } as WorkerEnv;
  const res = await worker.fetch(new Request(url, { method, headers, body }) as never, env, ctx);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers };
}

async function login(db: SqliteD1Database, principalId: string, tenantId: string, host?: string): Promise<Session & { status: number }> {
  const env = { CORE_SHA: "test", APP_ENV: "local", DB: db as unknown as WorkerEnv["DB"] } as WorkerEnv;
  const res = await worker.fetch(new Request("http://127.0.0.1:8787/auth/local-login", { method: "POST", headers: { "content-type": "application/json", ...(host ? { host } : {}) }, body: JSON.stringify({ principalId, tenantId }) }) as never, env, ctx);
  const json = (await res.json()) as { csrfToken?: string };
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0] ?? "").filter((c) => c.startsWith("a2aform_local_session=")).join("; ");
  return { status: res.status, cookie, csrf: json.csrfToken ?? "" };
}

const CUSTOM = "forms.customer-p1.example";

async function bindAndActivate(db: SqliteD1Database, admin: Session, hostname: string) {
  const r = await call(db, "POST", "http://127.0.0.1:8787/api/v1/admin/domains", { session: admin, body: { hostname } });
  assert.equal(r.status, 201, r.text);
  const token = r.json.verificationRecord.value as string;
  const dns = await call(db, "POST", "http://127.0.0.1:8787/local/test/dns", { body: { name: "_a2aform-verify." + hostname, records: [token], hostname, httpsReady: true } });
  assert.equal(dns.status, 200, dns.text);
  const v = await call(db, "POST", "http://127.0.0.1:8787/api/v1/admin/domains/" + hostname + "/verify", { session: admin });
  assert.equal(v.status, 200, v.text);
  return token;
}

describe("P1 follow-up on the local worker: AF-053 rebind/unbind and AF-032 Host ports", () => {
  it("AF-053: same-tenant re-request of an ACTIVE domain is idempotent; other tenants cannot claim it", async () => {
    const db = seeded();
    const admin = await login(db, "r_hr1", "t_qingyu");
    const adminB = await login(db, "r_other", "t_other");
    await bindAndActivate(db, admin, CUSTOM);
    for (const spelling of [CUSTOM, CUSTOM.toUpperCase()]) {
      const again = await call(db, "POST", "http://127.0.0.1:8787/api/v1/admin/domains", { session: admin, body: { hostname: spelling } });
      assert.equal(again.status, 200, again.text);
      assert.equal(again.json.state, "ACTIVE");
      const m = await call(db, "GET", "http://127.0.0.1:8787/api/v1/forms/relocation/manifest", { host: CUSTOM });
      assert.equal(m.status, 200, m.text);
    }
    const claim = await call(db, "POST", "http://127.0.0.1:8787/api/v1/admin/domains", { session: adminB, host: "other.localhost", body: { hostname: CUSTOM } });
    assert.equal(claim.status, 409, claim.text);
    const state = await call(db, "GET", "http://127.0.0.1:8787/api/v1/admin/domains/" + CUSTOM, { session: admin });
    assert.equal(state.json.state, "ACTIVE");
  });

  it("AF-053: admin unbind stops serving the host for old sessions and agent tokens; rejoin needs a new TXT token", async () => {
    const db = seeded();
    const admin = await login(db, "r_hr1", "t_qingyu");
    const applicant = await login(db, "u_linxia", "t_qingyu");
    const adminB = await login(db, "r_other", "t_other");
    const oldToken = await bindAndActivate(db, admin, CUSTOM);
    const created = await call(db, "POST", "http://127.0.0.1:8787/api/v1/forms/relocation/cases", { session: applicant, body: { formVersion: 3 } });
    assert.equal(created.status, 201, created.text);
    const caseId = created.json.caseId as string;
    const onCustom = async () => ({
      session: (await call(db, "GET", "http://127.0.0.1:8787/api/v1/cases/" + caseId, { host: CUSTOM, session: applicant })).status,
      agent: (await call(db, "GET", "http://127.0.0.1:8787/api/v1/cases/" + caseId, { host: CUSTOM, bearer: AGENT })).status,
      manifest: (await call(db, "GET", "http://127.0.0.1:8787/api/v1/forms/relocation/manifest", { host: CUSTOM })).status,
    });
    assert.deepEqual(await onCustom(), { session: 200, agent: 200, manifest: 200 });

    // RBAC: applicants, other organizations and agent tokens cannot unbind.
    assert.equal((await call(db, "DELETE", "http://127.0.0.1:8787/api/v1/admin/domains/" + CUSTOM, { session: applicant })).status, 403);
    assert.equal((await call(db, "DELETE", "http://127.0.0.1:8787/api/v1/admin/domains/" + CUSTOM, { host: "other.localhost", session: adminB })).status, 404);
    assert.equal((await call(db, "DELETE", "http://127.0.0.1:8787/api/v1/admin/domains/" + CUSTOM, { bearer: AGENT })).status, 403);
    assert.equal((await call(db, "DELETE", "http://127.0.0.1:8787/api/v1/admin/domains/" + CUSTOM)).status, 401);
    assert.deepEqual(await onCustom(), { session: 200, agent: 200, manifest: 200 });

    const del = await call(db, "DELETE", "http://127.0.0.1:8787/api/v1/admin/domains/" + CUSTOM.toUpperCase(), { session: admin });
    assert.equal(del.status, 200, del.text);
    assert.equal(del.json.state, "DISABLED");
    const after = await onCustom();
    assert.notEqual(after.session, 200);
    assert.notEqual(after.agent, 200);
    assert.notEqual(after.manifest, 200);
    assert.equal((await call(db, "GET", "http://127.0.0.1:8787/api/v1/cases/" + caseId, { session: applicant })).status, 200, "original host still serves");

    const audit = db.raw.prepare("SELECT actor_id, resource_kind, resource_id, action, detail_json FROM config_audit_events WHERE action = 'DOMAIN_UNBOUND'").all() as any[];
    assert.equal(audit.length, 1);
    assert.equal(audit[0].actor_id, "r_hr1");
    assert.equal(audit[0].resource_id, CUSTOM);
    assert.ok(!String(audit[0].detail_json).includes(oldToken), "audit must not contain the verification token");

    const repeat = await call(db, "DELETE", "http://127.0.0.1:8787/api/v1/admin/domains/" + CUSTOM, { session: admin });
    assert.equal(repeat.status, 200);
    assert.equal(repeat.json.state, "DISABLED");

    // Old TXT record alone cannot reactivate.
    await call(db, "POST", "http://127.0.0.1:8787/local/test/dns", { body: { name: "_a2aform-verify." + CUSTOM, records: [oldToken] } });
    const stale = await call(db, "POST", "http://127.0.0.1:8787/api/v1/admin/domains/" + CUSTOM + "/verify", { session: admin });
    assert.equal(stale.status, 409, stale.text);

    const rejoin = await call(db, "POST", "http://127.0.0.1:8787/api/v1/admin/domains", { session: admin, body: { hostname: CUSTOM } });
    assert.equal(rejoin.status, 201, rejoin.text);
    const newToken = rejoin.json.verificationRecord.value as string;
    assert.notEqual(newToken, oldToken);
    const oldVerify = await call(db, "POST", "http://127.0.0.1:8787/api/v1/admin/domains/" + CUSTOM + "/verify", { session: admin });
    assert.equal(oldVerify.status, 409);
    assert.equal(oldVerify.json.reason, "TXT_RECORD_MISMATCH");
    assert.notEqual((await onCustom()).session, 200);
    await call(db, "POST", "http://127.0.0.1:8787/local/test/dns", { body: { name: "_a2aform-verify." + CUSTOM, records: [newToken] } });
    const newVerify = await call(db, "POST", "http://127.0.0.1:8787/api/v1/admin/domains/" + CUSTOM + "/verify", { session: admin });
    assert.equal(newVerify.status, 200, newVerify.text);
    assert.deepEqual(await onCustom(), { session: 200, agent: 200, manifest: 200 });
  });

  it("AF-032: intranet host names and IPs with a non-default port resolve to their organization", async () => {
    const db = seeded();
    db.raw.exec("INSERT INTO tenant_hosts (hostname, tenant_id, state, verified_at, verification_token, https_enabled) VALUES ('forms.intranet.test', 't_qingyu', 'ACTIVE', 1766390400, 'local-verified', 1), ('10.77.0.1', 't_qingyu', 'ACTIVE', 1766390400, 'local-verified', 1);");
    for (const host of ["forms.intranet.test", "forms.intranet.test:8796", "10.77.0.1:8796", "127.0.0.1:8796"]) {
      const m = await call(db, "GET", "http://127.0.0.1:8796/api/v1/forms/relocation/manifest", { host });
      assert.equal(m.status, 200, host + " manifest: " + m.text);
      const l = await call(db, "GET", "http://127.0.0.1:8796/auth/login?returnTo=/f/relocation", { host });
      assert.notEqual(l.json?.code, "UNKNOWN_HOST", host + " login: " + l.text);
    }
    const unknown = await call(db, "GET", "http://127.0.0.1:8796/api/v1/forms/relocation/manifest", { host: "unknown.intranet.test:8796" });
    assert.notEqual(unknown.status, 200);
  });
});
