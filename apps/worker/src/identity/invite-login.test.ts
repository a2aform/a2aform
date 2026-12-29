import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { WorkerEnv } from "@a2aform/contracts";
import { D1IdentityStore } from "../../../../packages/adapters/d1/src/d1-identity-store.ts";
import { SqliteD1Database, applyMigrations } from "../../../../packages/adapters/d1/src/sqlite-d1.ts";
import { CustomDomainService, SessionManager, parseSessionCookie } from "../../../../packages/adapters/identity/src/index.ts";
import { handleInviteLogin } from "./invite-login.ts";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const origin = "https://forms.example.org";
const returnTo = "/oauth/authorize?state=abc&scope=form.read%20case.read";

function setup(t: TestContext) {
  const db = new SqliteD1Database();
  t.after(() => db.close());
  applyMigrations(db, join(root, "migrations/d1"));
  db.raw.exec(`
    INSERT INTO tenants(tenant_id, display_name) VALUES ('a','A'), ('b','B');
    INSERT INTO tenant_hosts(hostname,tenant_id,state,verified_at) VALUES
      ('forms.example.org','a','ACTIVE',1), ('other.example.org','b','ACTIVE',1);
    INSERT INTO principals(tenant_id,principal_id) VALUES ('a','member'),('b','member');
  `);
  const store = new D1IdentityStore(db);
  const deps = { domainService: new CustomDomainService({ store }), sessionManager: new SessionManager({ store }) };
  const env = { DB: db as unknown as WorkerEnv["DB"], APP_ENV: "production", INVITE_LOGIN: "true" };
  function handle(path: string, init: RequestInit = {}, base = origin) {
    return handleInviteLogin(new Request(base + path, init), env, deps);
  }
  async function open(base = origin, session = "") {
    const res = await handle("/auth/login?lang=en&returnTo=" + encodeURIComponent(returnTo), {}, base);
    assert.equal(res?.status, 200);
    const cookie = res.headers.get("set-cookie")!.split(";")[0]! + (session ? "; __Host-a2aform=" + session : "");
    const csrf = (await res.text()).match(/name="csrf" value="([^"]+)"/)?.[1];
    assert.ok(csrf);
    return (code: string, extra: Record<string, string> = {}, headers: Record<string, string> = {}) =>
      handle("/auth/invite", {
        method: "POST",
        headers: { cookie, origin: base, ...headers },
        body: new URLSearchParams({ code, returnTo, csrf, ...extra }),
      }, base);
  }
  function issue() {
    const code = randomBytes(32).toString("base64url");
    const hash = createHash("sha256").update(code).digest("hex");
    const now = Date.now();
    db.raw.prepare("INSERT INTO login_invites (tenant_id,principal_id,code_hash,issued_at,expires_at) VALUES ('a','member',?,?,?)")
      .run(hash, now - 60000, now + 60000);
    return code;
  }
  return { db, env, deps, handle, open, issue };
}

describe("Optional one-time member login", () => {
  it("leaves OIDC and unrelated paths untouched by default", async (t) => {
    const { handle, env } = setup(t);
    assert.equal(await handle("/auth/callback"), null);
    for (const mode of ["", "1", "false", "TRUE"]) {
      env.INVITE_LOGIN = mode;
      assert.equal(await handle("/auth/login"), null);
      assert.equal(await handle("/auth/invite", { method: "POST" }), null);
    }
  });

  it("serves a private four-language login form only on a verified HTTPS tenant", async (t) => {
    const { handle, db } = setup(t);
    for (const lang of ["zh-CN", "en", "ja", "es"]) {
      const res = await handle("/auth/login?lang=" + lang);
      assert.equal(res?.status, 200);
      const html = await res.text();
      assert.ok(html.includes(`<html lang="${lang}">`));
      assert.match(html, /type="password" name="code"/);
      assert.doesNotMatch(html, /name="(role|tenant|principalId)"/);
      assert.match(res.headers.get("cache-control")!, /no-store/);
      assert.match(res.headers.get("content-security-policy")!, /frame-ancestors 'none'/);
      assert.match(res.headers.get("set-cookie")!, /^__Host-.+; Path=\/; HttpOnly; Secure; SameSite=Strict/);
    }
    assert.equal((await handle("/auth/login?code=ignored"))?.status, 400);
    assert.equal((await handle("/auth/invite"))?.status, 405);
    assert.equal((await handle("/auth/login", {}, "http://forms.example.org"))?.status, 403);
    assert.equal((await handle("/auth/login", { headers: { host: "other.example.org" } }))?.status, 403);
    db.raw.exec("UPDATE tenant_hosts SET state='DISABLED'");
    assert.equal((await handle("/auth/login"))?.status, 403);
  });

  it("consumes once, rotates the prior session and preserves the authorization return path", async (t) => {
    const { db, open, issue, deps } = setup(t);
    const old = await deps.sessionManager.createUserSession("a", "member");
    const start = await open(origin, old.sessionId);
    const code = issue();
    const post = () => start(code);
    const results = await Promise.all([post(), post()]);
    assert.deepEqual(results.map(r => r?.status).sort(), [303, 401]);
    const ok = results.find(r => r?.status === 303)!;
    assert.equal(ok.headers.get("location"), returnTo);
    const cookie = ok.headers.getSetCookie().find(v => v.startsWith("__Host-a2aform="));
    assert.match(cookie!, /; Path=\/; HttpOnly; Secure; SameSite=Lax/);
    assert.equal((await deps.sessionManager.validateSession("a", parseSessionCookie(cookie)))?.principalId, "member");
    assert.equal(await deps.sessionManager.validateSession("b", parseSessionCookie(cookie)), null);
    assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM login_invites WHERE used_at IS NOT NULL").get()?.n, 1);
    assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM sessions").get()?.n, 2);
    assert.equal(await deps.sessionManager.validateSession("a", old.sessionId), null);
  });

  it("rejects cross-site posts, identity overrides, wrong tenant and missing CSRF before consumption", async (t) => {
    const { open, issue } = setup(t);
    const code = issue();
    const post = await open();
    assert.equal((await post(code, {}, { origin: "https://other.example.org" }))?.status, 403);
    assert.equal((await post(code, {}, { origin: "" }))?.status, 403);
    assert.equal((await post(code, {}, { host: "other.example.org" }))?.status, 403);
    assert.equal((await post(code, {}, { cookie: "" }))?.status, 403);
    assert.equal((await post(code, { csrf: "bad" }))?.status, 403);
    assert.equal((await post(code, { role: "REVIEWER" }))?.status, 400);
    const other = await open("https://other.example.org");
    assert.equal((await other(code))?.status, 401);
    assert.equal((await post(code))?.status, 303);
  });

  it("returns one failure for expired, revoked, future, unknown and inactive members", async (t) => {
    const { db, open, issue } = setup(t);
    const code = issue();
    const post = await open();
    const unknown = await post(randomBytes(32).toString("base64url"));
    assert.equal(unknown?.status, 401);
    for (const update of [
      "UPDATE login_invites SET expires_at=issued_at+1",
      "UPDATE login_invites SET expires_at=issued_at+120000, revoked_at=issued_at",
      "UPDATE login_invites SET revoked_at=NULL, issued_at=issued_at+90000",
      "UPDATE login_invites SET issued_at=issued_at-90000; UPDATE principals SET disabled_at=1",
      "UPDATE principals SET disabled_at=NULL, kind='ANONYMOUS'",
      "UPDATE principals SET kind='SYSTEM'",
    ]) {
      db.raw.exec(update);
      const res = await post(code);
      assert.equal(res?.status, 401);
      assert.ok(!(await res.text()).includes(code));
    }
    assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM sessions").get()?.n, 0);
    assert.equal(db.raw.prepare("SELECT used_at FROM login_invites").get()?.used_at, null);
  });

  it("keeps redirects on the same site", async (t) => {
    const { open, issue } = setup(t);
    for (const dest of ["//other.example.org", "/\\other.example.org", "/.//other.example.org", "/\n/other.example.org", "https://other.example.org/", "/%2fother.example.org"]) {
      const post = await open();
      assert.equal((await post(issue(), { returnTo: dest }))?.headers.get("location"), "/");
    }
  });

  it("enforces a tenant and client scoped limit before redeeming any more codes", async (t) => {
    const { db, open, issue } = setup(t);
    const post = await open();
    const code = issue();
    for (let i = 0; i < 10; i++) assert.equal((await post("invalid"))?.status, 401);
    assert.equal((await post(code))?.status, 429);
    db.raw.exec("UPDATE invite_login_limits SET window_start=0");
    assert.equal((await post(code))?.status, 303);
  });

  it("issues private code and digest files once, rejects unknown members and never prints secrets", async (t) => {
    const { db, open } = setup(t);
    const dir = mkdtempSync(join(tmpdir(), "invite-test-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const prefix = join(dir, "member");
    const run = (out = prefix, principal = "member") => spawnSync(process.execPath, [
      join(root, "scripts/release/issue-invite.mjs"), "--tenant", "a", "--principal", principal, "--out", out,
    ], { encoding: "utf8" });
    const cmd = run();
    assert.equal(cmd.status, 0);
    assert.equal(cmd.stdout + cmd.stderr, "");
    for (const ext of [".sql", ".code"]) assert.equal(statSync(prefix + ext).mode & 0o777, 0o600);
    const sql = readFileSync(prefix + ".sql", "utf8");
    const code = readFileSync(prefix + ".code", "utf8");
    assert.equal(code.length, 43);
    assert.ok(!sql.includes(code) && sql.includes(createHash("sha256").update(code).digest("hex")));
    assert.equal(run().status, 1);
    assert.equal(run(prefix + "-bad", "'").status, 1);
    assert.equal(run(prefix + "-unknown", "unknown").status, 0);
    assert.throws(() => db.raw.exec(readFileSync(prefix + "-unknown.sql", "utf8")));
    db.raw.exec(sql);
    const post = await open();
    assert.equal((await post(code))?.status, 303);
  });
});
