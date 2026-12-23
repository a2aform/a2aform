
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import worker from "./index.ts";
import { hashPassword, verifyPassword, safeReturnTo } from "./local-accounts.ts";
import { localAccountsEnabled, offlineHttpAllowed } from "./offline-mode.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const HOST = "forms.intranet.test";

// Low iteration count keeps the suite fast; the stored format carries its own iteration count.
const TEST_ITERATIONS = 2000;
const PW = { linxia: "applicant-pass-123", hr1: "reviewer-pass-1234" };

function cliHash(password: string): string {
  return execFileSync(process.execPath, [resolve(ROOT, "scripts/offline/local-accounts.mjs"), "hash"], { input: password, encoding: "utf8" }).trim();
}

async function seeded(): Promise<SqliteD1Database> {
  const db = new SqliteD1Database(":memory:");
  applyMigrations(db, resolve(ROOT, "migrations/d1"));
  db.raw.exec(readFileSync(resolve(ROOT, "scripts/local/seed-local.sql"), "utf8"));
  db.raw.exec("INSERT OR REPLACE INTO tenant_hosts (hostname, tenant_id, state, verified_at, verification_token, https_enabled) VALUES ('" + HOST + "', 't_qingyu', 'ACTIVE', 1766390400, 'offline-intranet', 1), ('10.77.0.1', 't_qingyu', 'ACTIVE', 1766390400, 'offline-intranet', 0)");
  const now = 1766390400;
  for (const [u, p, pw] of [["linxia", "u_linxia", PW.linxia], ["hr1", "r_hr1", PW.hr1]] as const) {
    db.raw.prepare("INSERT INTO local_accounts (tenant_id, username, principal_id, password_hash, created_at, updated_at) VALUES ('t_qingyu', ?, ?, ?, ?, ?)").run(u, p, await hashPassword(pw, TEST_ITERATIONS), now, now);
  }
  return db;
}

type EnvOpts = { appEnv?: string; mode?: string; accounts?: string };
function envOf(db: SqliteD1Database, o: EnvOpts): WorkerEnv {
  return { CORE_SHA: "test", APP_ENV: o.appEnv ?? "selfhosted", DB: db as unknown as WorkerEnv["DB"], ...(o.mode ? { DEPLOYMENT_MODE: o.mode } : {}), ...(o.accounts ? { LOCAL_ACCOUNTS: o.accounts } : {}) } as WorkerEnv;
}
const OFFLINE: EnvOpts = { appEnv: "selfhosted", mode: "offline", accounts: "true" };

async function call(db: SqliteD1Database, o: EnvOpts, method: string, url: string, opts: { host?: string; body?: string; type?: string; headers?: Record<string, string>; cookie?: string } = {}) {
  const headers: Record<string, string> = { host: opts.host ?? HOST + ":8787", ...(opts.headers ?? {}) };
  if (opts.type) headers["content-type"] = opts.type;
  if (opts.cookie) headers.cookie = opts.cookie;
  const res = await worker.fetch(new Request(url, { method, headers, body: opts.body }) as never, envOf(db, o), ctx);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, text, json, headers: res.headers, cookies: res.headers.getSetCookie() };
}

function form(fields: Record<string, string>): string {
  return new URLSearchParams(fields).toString();
}
async function loginForm(db: SqliteD1Database, username: string, password: string, o: EnvOpts = OFFLINE, extra: Record<string, string> = {}, headers: Record<string, string> = {}) {
  return call(db, o, "POST", "http://" + HOST + ":8787/auth/local-account/login", { type: "application/x-www-form-urlencoded", body: form({ username, password, returnTo: "/f/relocation", lang: "zh-CN", ...extra }), headers: { origin: "http://" + HOST + ":8787", ...headers } });
}
const sessionCookie = (cookies: string[]) => cookies.map((c) => c.split(";")[0] ?? "").filter((c) => c.startsWith("a2aform_local_session=") || c.startsWith("__Host-a2aform=")).join("; ");

describe("AF-032 offline mode switches", () => {
  it("honours DEPLOYMENT_MODE and LOCAL_ACCOUNTS only when APP_ENV=selfhosted", () => {
    assert.equal(offlineHttpAllowed({ APP_ENV: "selfhosted", DEPLOYMENT_MODE: "offline" } as never), true);
    assert.equal(offlineHttpAllowed({ APP_ENV: "selfhosted" } as never), false);
    assert.equal(offlineHttpAllowed({ APP_ENV: "staging", DEPLOYMENT_MODE: "offline" } as never), false);
    assert.equal(offlineHttpAllowed({ APP_ENV: "production", DEPLOYMENT_MODE: "offline" } as never), false);
    assert.equal(localAccountsEnabled({ APP_ENV: "selfhosted", LOCAL_ACCOUNTS: "true" } as never), true);
    assert.equal(localAccountsEnabled({ APP_ENV: "selfhosted" } as never), false);
    assert.equal(localAccountsEnabled({ APP_ENV: "selfhosted", LOCAL_ACCOUNTS: "1" } as never), false);
    assert.equal(localAccountsEnabled({ APP_ENV: "staging", LOCAL_ACCOUNTS: "true" } as never), false);
    assert.equal(localAccountsEnabled({ APP_ENV: "production", LOCAL_ACCOUNTS: "true" } as never), false);
    assert.equal(localAccountsEnabled({ APP_ENV: "local", LOCAL_ACCOUNTS: "true" } as never), false);
  });

  it("offline intranet serves plain HTTP on intranet hosts; selfhosted without offline mode and staging still redirect", async () => {
    const db = await seeded();
    const ok = await call(db, OFFLINE, "GET", "http://" + HOST + ":8787/api/v1/forms/relocation/manifest");
    assert.equal(ok.status, 200);
    const ip = await call(db, OFFLINE, "GET", "http://10.77.0.1:8787/api/v1/forms/relocation/manifest", { host: "10.77.0.1:8787" });
    assert.equal(ip.status, 200, ip.text);
    const ipLogin = await call(db, OFFLINE, "GET", "http://10.77.0.1:8787/auth/login", { host: "10.77.0.1:8787" });
    assert.equal(ipLogin.status, 200, ipLogin.text);
    for (const o of [{ appEnv: "selfhosted" }, { appEnv: "selfhosted", accounts: "true" }, { appEnv: "staging", mode: "offline", accounts: "true" }, { appEnv: "production", mode: "offline" }] as EnvOpts[]) {
      const r = await call(db, o, "GET", "http://" + HOST + ":8787/api/v1/forms/relocation/manifest");
      assert.equal(r.status, 308, JSON.stringify(o));
      assert.match(r.headers.get("location") ?? "", /^https:\/\//);
    }
  });

  it("offline mode does not open local test endpoints or the password-less local test login", async () => {
    const db = await seeded();
    for (const host of [HOST + ":8787", "127.0.0.1:8787"]) {
      const dns = await call(db, OFFLINE, "POST", "http://" + host + "/local/test/dns", { host, type: "application/json", body: "{}" });
      assert.equal(dns.status, 404, host);
      const ll = await call(db, OFFLINE, "POST", "http://" + host + "/auth/local-login", { host, type: "application/json", body: JSON.stringify({ principalId: "r_hr1", tenantId: "t_qingyu" }) });
      assert.equal(ll.status, 404, host);
      assert.equal(sessionCookie(ll.cookies), "");
    }
  });
});

describe("AF-032 local accounts", () => {
  it("hashes and verifies passwords; the admin CLI produces hashes the Worker accepts", async () => {
    const h = await hashPassword("a long password 1", TEST_ITERATIONS);
    assert.match(h, /^pbkdf2-sha256\$2000\$/);
    assert.equal(await verifyPassword("a long password 1", h), true);
    assert.equal(await verifyPassword("a long password 2", h), false);
    assert.equal(await verifyPassword("a long password 1", "garbage"), false);
    const cli = cliHash("cli password 123");
    assert.match(cli, /^pbkdf2-sha256\$600000\$/);
    assert.equal(await verifyPassword("cli password 123", cli), true);
    assert.equal(safeReturnTo("//evil.example"), "/");
    assert.equal(safeReturnTo("/\\evil"), "/");
    assert.equal(safeReturnTo("https://evil.example/"), "/");
    assert.equal(safeReturnTo("/auth/login"), "/");
    assert.equal(safeReturnTo("/f/relocation?caseId=c_1"), "/f/relocation?caseId=c_1");
  });

  it("serves the sign-in page in four languages and signs in with the existing session", async () => {
    const db = await seeded();
    const titles: Record<string, string> = { "zh-CN": "登录", en: "Sign in", ja: "サインイン", es: "Iniciar sesión" };
    for (const [lang, title] of Object.entries(titles)) {
      const page = await call(db, OFFLINE, "GET", "http://" + HOST + ":8787/auth/login?returnTo=/f/relocation&lang=" + lang);
      assert.equal(page.status, 200, lang);
      assert.match(page.text, new RegExp('<html lang="' + lang + '"'));
      assert.ok(page.text.includes(title), lang);
      assert.match(page.text, /data-testid="local-login-form"/);
    }
    const login = await loginForm(db, "LinXia", PW.linxia, OFFLINE, {}, {});
    assert.equal(login.status, 303, login.text);
    assert.equal(login.headers.get("location"), "/f/relocation?lang=zh-CN");
    assert.ok(login.cookies.some((c) => c.startsWith("a2aform_local_session=") && !/Secure/.test(c)), login.cookies.join(" | "));
    const cookie = sessionCookie(login.cookies);
    const sess = await call(db, OFFLINE, "GET", "http://" + HOST + ":8787/auth/session", { cookie });
    assert.equal(sess.json.authenticated, true);
    assert.equal(sess.json.principalId, "u_linxia");
    const mine = await call(db, OFFLINE, "GET", "http://" + HOST + ":8787/api/v1/forms/relocation/cases", { cookie });
    assert.equal(mine.status, 200, mine.text);
  });

  it("maps roles from the linked principal", async () => {
    const db = await seeded();
    const hr = await loginForm(db, "hr1", PW.hr1);
    const app = await loginForm(db, "linxia", PW.linxia);
    const hrS = await call(db, OFFLINE, "GET", "http://" + HOST + ":8787/auth/session", { cookie: sessionCookie(hr.cookies) });
    const appS = await call(db, OFFLINE, "GET", "http://" + HOST + ":8787/auth/session", { cookie: sessionCookie(app.cookies) });
    assert.equal(hrS.json.principalId, "r_hr1");
    assert.ok(hrS.json.roles.includes("REVIEWER"), JSON.stringify(hrS.json));
    assert.equal(appS.json.principalId, "u_linxia");
    assert.deepEqual(appS.json.roles, []);
  });

  it("rejects wrong passwords and unknown users with the same message, and locks after repeated failures", async () => {
    const db = await seeded();
    const wrong = await loginForm(db, "linxia", "wrong-password-1");
    const unknown = await loginForm(db, "nobody", "wrong-password-1");
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(wrong.json, null);
    const msg = (s: string) => /data-testid="login-error"[^>]*>([^<]*)</.exec(s)?.[1];
    assert.equal(msg(wrong.text), msg(unknown.text));
    assert.equal(sessionCookie(wrong.cookies), "");
    let last = wrong;
    for (let i = 1; i < 5; i++) last = await loginForm(db, "linxia", "wrong-password-1");
    assert.equal(last.status, 429, last.text);
    assert.match(last.text, /data-error="locked"/);
    // Correct password while locked is still refused and creates no session.
    const locked = await loginForm(db, "linxia", PW.linxia);
    assert.equal(locked.status, 429);
    assert.equal(sessionCookie(locked.cookies), "");
    // Other accounts are not affected.
    assert.equal((await loginForm(db, "hr1", PW.hr1)).status, 303);
    // After the lock expires, the right password works again.
    db.raw.exec("UPDATE local_accounts SET locked_until = 1 WHERE username = 'linxia'");
    assert.equal((await loginForm(db, "linxia", PW.linxia)).status, 303);
  });

  it("disabled accounts and disabled principals cannot sign in", async () => {
    const db = await seeded();
    db.raw.exec("UPDATE local_accounts SET disabled_at = 1 WHERE username = 'linxia'");
    assert.equal((await loginForm(db, "linxia", PW.linxia)).status, 401);
    db.raw.exec("UPDATE principals SET disabled_at = 1 WHERE principal_id = 'r_hr1'");
    assert.equal((await loginForm(db, "hr1", PW.hr1)).status, 401);
  });

  it("rejects cross-site login posts and ignores unsafe return targets", async () => {
    const db = await seeded();
    const cross = await loginForm(db, "linxia", PW.linxia, OFFLINE, {}, { origin: "http://evil.example" });
    assert.equal(cross.status, 403);
    assert.equal(sessionCookie(cross.cookies), "");
    const open = await loginForm(db, "linxia", PW.linxia, OFFLINE, { returnTo: "//evil.example/" });
    assert.equal(open.status, 303);
    assert.equal(open.headers.get("location"), "/?lang=zh-CN");
  });

  it("JSON login returns the session and CSRF token", async () => {
    const db = await seeded();
    const r = await call(db, OFFLINE, "POST", "http://" + HOST + ":8787/auth/local-account/login", { type: "application/json", body: JSON.stringify({ username: "linxia", password: PW.linxia, returnTo: "/me" }) });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.principalId, "u_linxia");
    assert.ok(r.json.csrfToken);
  });

  it("is disabled by default and never enabled on hosted staging or production", async () => {
    const db = await seeded();
    for (const o of [{ appEnv: "selfhosted", mode: "offline" }, { appEnv: "local", accounts: "true" }] as EnvOpts[]) {
      const post = await call(db, o, "POST", "http://" + HOST + ":8787/auth/local-account/login", { type: "application/json", body: JSON.stringify({ username: "linxia", password: PW.linxia }) });
      assert.equal(post.status, 404, JSON.stringify(o) + " " + post.text);
      assert.equal(sessionCookie(post.cookies), "");
    }
    // selfhosted without LOCAL_ACCOUNTS: /auth/login keeps the OIDC behaviour (not configured here -> error, not the local form)
    const oidc = await call(db, { appEnv: "selfhosted", mode: "offline" }, "GET", "http://" + HOST + ":8787/auth/login?returnTo=/f/relocation");
    assert.doesNotMatch(oidc.text, /local-login-form/);
    // staging over HTTPS with the switches set by mistake: still not the local form, endpoint 404
    const st = await call(db, { appEnv: "staging", mode: "offline", accounts: "true" }, "GET", "https://" + HOST + "/auth/login?returnTo=/f/relocation");
    assert.doesNotMatch(st.text, /local-login-form/);
    const stPost = await call(db, { appEnv: "staging", accounts: "true" }, "POST", "https://" + HOST + "/auth/local-account/login", { type: "application/json", body: JSON.stringify({ username: "linxia", password: PW.linxia }) });
    assert.equal(stPost.status, 404, stPost.text);
    // local dev keeps its password-less loopback test login unchanged
    const ll = await call(db, { appEnv: "local" }, "POST", "http://127.0.0.1:8787/auth/local-login", { host: "127.0.0.1:8787", type: "application/json", body: JSON.stringify({ principalId: "u_linxia", tenantId: "t_qingyu" }) });
    assert.equal(ll.status, 200, ll.text);
  });
});
