
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import worker from "./index.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const CUSTOM = "forms.customer-r16.example";

function seeded(): SqliteD1Database {
  const db = new SqliteD1Database(":memory:");
  applyMigrations(db, resolve(ROOT, "migrations/d1"));
  db.raw.exec(readFileSync(resolve(ROOT, "scripts/local/seed-local.sql"), "utf8"));
  db.raw.exec("INSERT OR REPLACE INTO tenant_hosts (hostname, tenant_id, state, verified_at, verification_token, https_enabled) VALUES ('platform.a2aform.example', 't_qingyu', 'ACTIVE', 1766390400, 'local-verified', 1);");
  return db;
}

type Session = { cookie: string; csrf: string };

async function call(
  db: SqliteD1Database,
  method: string,
  url: string,
  opts: { host?: string; session?: Session; body?: unknown; env?: Partial<WorkerEnv>; cookie?: string } = {},
) {
  const headers: Record<string, string> = {};
  if (opts.host) headers.host = opts.host;
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.session) {
    headers.cookie = opts.session.cookie;
    if (method !== "GET") {
      headers["x-csrf-token"] = opts.session.csrf;
      headers.origin = new URL(url).protocol + "//" + (opts.host ?? new URL(url).host);
    }
  }
  if (method !== "GET") headers["idempotency-key"] = "r16-" + Math.random().toString(36).slice(2) + Date.now();
  let body: string | undefined;
  if (opts.body !== undefined) { body = JSON.stringify(opts.body); headers["content-type"] = "application/json"; }
  const env = { CORE_SHA: "test", APP_ENV: "local", DB: db as unknown as WorkerEnv["DB"], ...(opts.env ?? {}) } as WorkerEnv;
  const res = await worker.fetch(new Request(url, { method, headers, body, redirect: "manual" }) as never, env, ctx);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers, cookies: res.headers.getSetCookie() };
}

async function login(db: SqliteD1Database, principalId: string, tenantId: string): Promise<Session> {
  const res = await call(db, "POST", "http://127.0.0.1:8787/auth/local-login", { body: { principalId, tenantId } });
  assert.equal(res.status, 200, res.text);
  const cookie = res.cookies.map((c) => c.split(";")[0] ?? "").filter((c) => c.startsWith("a2aform_local_session=") || c.startsWith("__Host-a2aform=")).join("; ");
  return { cookie, csrf: res.json.csrfToken ?? "" };
}

/** Temporarily replaces global fetch (used by the DoH resolver and HTTPS probe) and records calls. */
async function withFetch<T>(handler: (url: URL, init?: RequestInit) => Response | Promise<Response>, fn: (calls: string[]) => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    calls.push(url.toString());
    return handler(url, init);
  }) as typeof fetch;
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = original;
  }
}

const dnsJson = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/dns-json" } });

describe("AF-053 real DNS TXT and certificate verification outside local development", () => {
  const staging = { APP_ENV: "staging", CUSTOM_DOMAIN_DNS_RESOLVER: "cloudflare" } as Partial<WorkerEnv>;
  const ORIGIN = "https://platform.a2aform.example";

  async function pending(db: SqliteD1Database, admin: Session) {
    const r = await call(db, "POST", ORIGIN + "/api/v1/admin/domains", { session: admin, body: { hostname: CUSTOM }, env: staging });
    assert.equal(r.status, 201, r.text);
    return r.json.verificationRecord.value as string;
  }

  it("verifies through DNS-over-HTTPS and an HTTPS probe, and activates only when both succeed", async () => {
    const db = seeded();
    const admin = await login(db, "r_hr1", "t_qingyu");
    const token = await pending(db, admin);
    let txt: unknown = { Status: 3 };
    let probe: () => Response | Promise<Response> = () => new Response("ok", { status: 200 });
    await withFetch((url) => {
      if (url.hostname === "cloudflare-dns.com") {
        assert.equal(url.searchParams.get("name"), "_a2aform-verify." + CUSTOM);
        return dnsJson(txt);
      }
      if (url.hostname === CUSTOM) return probe();
      throw new Error("unexpected fetch " + url);
    }, async (calls) => {
      const verify = () => call(db, "POST", ORIGIN + "/api/v1/admin/domains/" + CUSTOM + "/verify", { session: admin, env: staging });
      let v = await verify();
      assert.equal(v.status, 409, v.text);
      assert.equal(v.json.reason, "TXT_RECORD_MISSING");
      txt = { Status: 0, Answer: [{ name: "_a2aform-verify." + CUSTOM + ".", type: 16, data: '"a2aform-verify=wrong"' }] };
      v = await verify();
      assert.equal(v.json.reason, "TXT_RECORD_MISMATCH");
      txt = { Status: 0, Answer: [{ name: "_a2aform-verify." + CUSTOM + ".", type: 16, data: '"' + token + '"' }] };
      probe = () => Promise.reject(new TypeError("certificate has expired"));
      v = await verify();
      assert.equal(v.status, 409, v.text);
      assert.equal(v.json.reason, "HTTPS_NOT_READY");
      assert.equal((await call(db, "GET", ORIGIN + "/api/v1/forms/relocation/manifest", { host: CUSTOM, env: staging })).status !== 200, true);
      probe = () => new Response(null, { status: 308 });
      v = await verify();
      assert.equal(v.status, 200, v.text);
      assert.equal(v.json.state, "ACTIVE");
      assert.ok(calls.some((c) => c.startsWith("https://" + CUSTOM + "/")));
    });
    const m = await call(db, "GET", ORIGIN + "/api/v1/forms/relocation/manifest", { host: CUSTOM, env: staging });
    assert.equal(m.status, 200, m.text);
  });

  it("fails closed when DNS-over-HTTPS fails, and stays unconfigured without a resolver", async () => {
    const db = seeded();
    const admin = await login(db, "r_hr1", "t_qingyu");
    await pending(db, admin);
    await withFetch(() => dnsJson({ Status: 2 }), async () => {
      const v = await call(db, "POST", ORIGIN + "/api/v1/admin/domains/" + CUSTOM + "/verify", { session: admin, env: staging });
      assert.equal(v.status, 503, v.text);
      assert.equal(v.json.code, "SERVICE_UNAVAILABLE");
    });
    const v = await call(db, "POST", ORIGIN + "/api/v1/admin/domains/" + CUSTOM + "/verify", { session: admin, env: { APP_ENV: "staging" } });
    assert.equal(v.status, 503, v.text);
    assert.equal(v.json.code, "SERVICE_UNCONFIGURED");
    const row = db.raw.prepare("SELECT state FROM tenant_hosts WHERE hostname = ?").get(CUSTOM) as { state: string };
    assert.equal(row.state, "PENDING");
  });

  it("local development ignores the real resolver configuration and keeps simulated DNS", async () => {
    const db = seeded();
    const admin = await login(db, "r_hr1", "t_qingyu");
    const r = await call(db, "POST", "http://127.0.0.1:8787/api/v1/admin/domains", { session: admin, body: { hostname: CUSTOM }, env: { CUSTOM_DOMAIN_DNS_RESOLVER: "cloudflare" } });
    const token = r.json.verificationRecord.value as string;
    await call(db, "POST", "http://127.0.0.1:8787/local/test/dns", { body: { name: "_a2aform-verify." + CUSTOM, records: [token], hostname: CUSTOM, httpsReady: true } });
    await withFetch(() => { throw new Error("no network in local mode"); }, async (calls) => {
      const v = await call(db, "POST", "http://127.0.0.1:8787/api/v1/admin/domains/" + CUSTOM + "/verify", { session: admin, env: { CUSTOM_DOMAIN_DNS_RESOLVER: "cloudflare" } });
      assert.equal(v.status, 200, v.text);
      assert.equal(calls.length, 0);
    });
  });

  it("with Cloudflare for SaaS, registers the custom hostname and uses its certificate status", async () => {
    const db = seeded();
    const admin = await login(db, "r_hr1", "t_qingyu");
    const zone = "0123456789abcdef0123456789abcdef";
    const env = { APP_ENV: "staging", CUSTOM_DOMAIN_DNS_RESOLVER: "google", CUSTOM_DOMAIN_HTTPS_CHECK: "cloudflare-saas", CF_SAAS_ZONE_ID: zone, CF_SAAS_API_TOKEN: "unit-test-token" } as Partial<WorkerEnv>;
    let sslStatus = "pending_validation";
    let created = 0;
    let deleted = 0;
    let token = "";
    await withFetch((url, init) => {
      if (url.hostname === "dns.google") return dnsJson({ Status: 0, Answer: [{ name: "_a2aform-verify." + CUSTOM + ".", type: 16, data: '"' + token + '"' }] });
      if (url.hostname === "api.cloudflare.com") {
        assert.equal((init?.headers as Record<string, string>).authorization, "Bearer unit-test-token");
        const method = init?.method ?? "GET";
        if (method === "POST") { created++; return new Response(JSON.stringify({ success: true, result: { id: "c".repeat(32), hostname: CUSTOM, status: "pending", ssl: { status: "initializing" } } }), { status: 201 }); }
        if (method === "DELETE") { deleted++; return new Response(JSON.stringify({ success: true, result: {} }), { status: 200 }); }
        return new Response(JSON.stringify({ success: true, result: created ? [{ id: "c".repeat(32), hostname: CUSTOM, status: "active", ssl: { status: sslStatus } }] : [] }), { status: 200 });
      }
      throw new Error("unexpected fetch " + url);
    }, async () => {
      const r = await call(db, "POST", ORIGIN + "/api/v1/admin/domains", { session: admin, body: { hostname: CUSTOM }, env });
      assert.equal(r.status, 201, r.text);
      token = r.json.verificationRecord.value;
      assert.equal(created, 1);
      let v = await call(db, "POST", ORIGIN + "/api/v1/admin/domains/" + CUSTOM + "/verify", { session: admin, env });
      assert.equal(v.status, 409, v.text);
      assert.equal(v.json.reason, "HTTPS_NOT_READY");
      sslStatus = "active";
      v = await call(db, "POST", ORIGIN + "/api/v1/admin/domains/" + CUSTOM + "/verify", { session: admin, env });
      assert.equal(v.status, 200, v.text);
      const d = await call(db, "DELETE", ORIGIN + "/api/v1/admin/domains/" + CUSTOM, { session: admin, env });
      assert.equal(d.status, 200, d.text);
      assert.equal(d.json.state, "DISABLED");
      assert.equal(deleted, 1);
    });
  });
});

// ---------------------------------------------------------------------------
// OIDC login on a customer domain, driven through a loopback OIDC provider
// ---------------------------------------------------------------------------

async function startIdp() {
  const kp = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const pub = await crypto.subtle.exportKey("jwk", kp.publicKey);
  const b64u = (b: Uint8Array | string) => Buffer.from(b).toString("base64url");
  const codes = new Map<string, { nonce: string; challenge: string; redirectUri: string; clientId: string }>();
  const tokenRedirects: string[] = [];
  let issuer = "";
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", issuer);
    const send = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (url.pathname === "/.well-known/openid-configuration") return send(200, { issuer, jwks_uri: issuer + "/jwks" });
    if (url.pathname === "/jwks") return send(200, { keys: [{ kty: "RSA", n: pub.n, e: pub.e, kid: "k1", use: "sig", alg: "RS256" }] });
    if (url.pathname === "/token" && req.method === "POST") {
      let b = "";
      for await (const c of req) b += c;
      const f = new URLSearchParams(b);
      const entry = codes.get(f.get("code") ?? "");
      codes.delete(f.get("code") ?? "");
      tokenRedirects.push(f.get("redirect_uri") ?? "");
      const pkce = entry && b64u(createHash("sha256").update(f.get("code_verifier") ?? "").digest()) === entry.challenge;
      if (!entry || !pkce || f.get("redirect_uri") !== entry.redirectUri) return send(400, { error: "invalid_grant" });
      const now = Math.floor(Date.now() / 1000);
      const h = b64u(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" }));
      const p = b64u(JSON.stringify({ iss: issuer, sub: "u_linxia", aud: entry.clientId, nonce: entry.nonce, iat: now, exp: now + 300 }));
      const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", kp.privateKey, new TextEncoder().encode(h + "." + p));
      return send(200, { access_token: "x", token_type: "Bearer", id_token: h + "." + p + "." + b64u(new Uint8Array(sig)) });
    }
    send(404, {});
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  issuer = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  return {
    issuer,
    codes,
    tokenRedirects,
    close: () => new Promise<void>((r) => server.close(() => r())),
    /** Simulates the provider redirecting back to the redirect_uri with a code. */
    authorize(location: string) {
      const q = new URL(location).searchParams;
      const code = "code_" + Math.random().toString(36).slice(2);
      codes.set(code, { nonce: q.get("nonce") ?? "", challenge: q.get("code_challenge") ?? "", redirectUri: q.get("redirect_uri") ?? "", clientId: q.get("client_id") ?? "" });
      const back = new URL(q.get("redirect_uri") ?? "");
      back.searchParams.set("code", code);
      back.searchParams.set("state", q.get("state") ?? "");
      return back;
    },
  };
}

describe("AF-053 OIDC login on a verified customer domain", () => {
  it("logs in on the ACTIVE custom host with host-bound __Host- cookies and rejects unverified hosts", async () => {
    const db = seeded();
    const idp = await startIdp();
    try {
      db.raw.exec(
        "INSERT OR REPLACE INTO oidc_providers (tenant_id, issuer, client_id, authorization_endpoint, token_endpoint, redirect_uri, enabled) VALUES " +
          "('t_qingyu', '" + idp.issuer + "', 'a2aform-r16', '" + idp.issuer + "/authorize', '" + idp.issuer + "/token', 'http://localhost:8787/auth/callback', 1);",
      );
      const admin = await login(db, "r_hr1", "t_qingyu");
      const reqBind = await call(db, "POST", "http://127.0.0.1:8787/api/v1/admin/domains", { session: admin, body: { hostname: CUSTOM } });
      const token = reqBind.json.verificationRecord.value as string;

      // Unverified (PENDING) host: login is rejected.
      let l = await call(db, "GET", "http://127.0.0.1:8787/auth/login?returnTo=/me/cases", { host: CUSTOM });
      assert.notEqual(l.status, 302, l.text);
      assert.equal(l.cookies.length, 0);

      await call(db, "POST", "http://127.0.0.1:8787/local/test/dns", { body: { name: "_a2aform-verify." + CUSTOM, records: [token], hostname: CUSTOM, httpsReady: true } });
      assert.equal((await call(db, "POST", "http://127.0.0.1:8787/api/v1/admin/domains/" + CUSTOM + "/verify", { session: admin })).status, 200);

      // Original host keeps the configured redirect URI.
      const orig = await call(db, "GET", "http://localhost:8787/auth/login?returnTo=/me/cases");
      assert.equal(orig.status, 302, orig.text);
      assert.equal(new URL(orig.headers.get("location")!).searchParams.get("redirect_uri"), "http://localhost:8787/auth/callback");

      // Custom host: redirect URI points back to the custom host; state cookie is __Host-.
      l = await call(db, "GET", "http://127.0.0.1:8787/auth/login?returnTo=/me/cases", { host: CUSTOM });
      assert.equal(l.status, 302, l.text);
      assert.equal(new URL(l.headers.get("location")!).searchParams.get("redirect_uri"), "http://" + CUSTOM + "/auth/callback");
      const stateCookie = l.cookies.find((c) => c.startsWith("__Host-a2aform-oidc="));
      assert.ok(stateCookie, l.cookies.join(" | "));
      assert.match(stateCookie!, /Path=\//);
      assert.match(stateCookie!, /Secure/);
      assert.doesNotMatch(stateCookie!, /Domain=/i);
      const statePair = stateCookie!.split(";")[0]!;

      const back = idp.authorize(l.headers.get("location")!);
      assert.equal(back.host, CUSTOM);
      const cb = await call(db, "GET", "http://127.0.0.1:8787" + back.pathname + back.search, { host: CUSTOM, cookie: statePair });
      assert.equal(cb.status, 302, cb.text);
      assert.equal(cb.headers.get("location"), "/me/cases");
      assert.equal(idp.tokenRedirects.at(-1), "http://" + CUSTOM + "/auth/callback");
      const sessionCookie = cb.cookies.find((c) => c.startsWith("__Host-a2aform="));
      assert.ok(sessionCookie, cb.cookies.join(" | "));
      assert.match(sessionCookie!, /Path=\//);
      assert.match(sessionCookie!, /Secure/);
      assert.match(sessionCookie!, /HttpOnly/);
      assert.doesNotMatch(sessionCookie!, /Domain=/i);
      const session = { cookie: sessionCookie!.split(";")[0]!, csrf: "" };
      const me = await call(db, "GET", "http://127.0.0.1:8787/auth/session", { host: CUSTOM, session });
      assert.equal((await call(db, "GET", "http://127.0.0.1:8787/api/v1/forms/relocation/cases", { host: CUSTOM, session })).status, 200);
      assert.equal(me.status, 200, me.text);
      assert.equal(me.json.authenticated, true);
      assert.ok(me.json.principalId, me.text);

      // Callback without the state cookie is rejected.
      const l2 = await call(db, "GET", "http://127.0.0.1:8787/auth/login?returnTo=/me/cases", { host: CUSTOM });
      const back2 = idp.authorize(l2.headers.get("location")!);
      const noCookie = await call(db, "GET", "http://127.0.0.1:8787" + back2.pathname + back2.search, { host: CUSTOM });
      assert.equal(noCookie.status, 400, noCookie.text);

      // After unbinding, login and callback on the custom host are rejected and the old session stops working there.
      assert.equal((await call(db, "DELETE", "http://127.0.0.1:8787/api/v1/admin/domains/" + CUSTOM, { session: admin })).status, 200);
      const after = await call(db, "GET", "http://127.0.0.1:8787/auth/login?returnTo=/me/cases", { host: CUSTOM });
      assert.notEqual(after.status, 302, after.text);
      assert.equal(after.cookies.length, 0);
      const cbAfter = await call(db, "GET", "http://127.0.0.1:8787" + back2.pathname + back2.search, { host: CUSTOM, cookie: l2.cookies[0]!.split(";")[0]! });
      assert.notEqual(cbAfter.status, 302, cbAfter.text);
      const meAfter = await call(db, "GET", "http://127.0.0.1:8787/api/v1/forms/relocation/cases", { host: CUSTOM, session });
      assert.equal(meAfter.status, 401, meAfter.text);
      const origAfter = await call(db, "GET", "http://127.0.0.1:8787/api/v1/forms/relocation/cases", { session });
      assert.equal(origAfter.status, 200, "session still valid on the original host: " + origAfter.text);
    } finally {
      await idp.close();
    }
  });
});

describe("AF-053 /auth/session only answers on a verified host of the session organization", () => {
  it("hides session metadata and CSRF token on unverified, unbound and other-organization hosts", async () => {
    const db = seeded();
    const admin = await login(db, "r_hr1", "t_qingyu");
    const applicant = await login(db, "u_linxia", "t_qingyu");
    const req0 = await call(db, "POST", "http://127.0.0.1:8787/api/v1/admin/domains", { session: admin, body: { hostname: CUSTOM } });
    const token = req0.json.verificationRecord.value as string;
    const probe = (host?: string) => call(db, "GET", "http://127.0.0.1:8787/auth/session", { host, session: applicant });
    const hidden = (r: { status: number; json: any }) => {
      assert.equal(r.status, 200);
      assert.equal(r.json.authenticated, false, JSON.stringify(r.json));
      assert.equal(r.json.csrfToken, undefined);
    };
    hidden(await probe(CUSTOM)); // PENDING
    hidden(await probe("unknown-r16.example"));
    hidden(await probe("other.localhost")); // another organization's ACTIVE host
    assert.equal((await probe()).json.authenticated, true);
    await call(db, "POST", "http://127.0.0.1:8787/local/test/dns", { body: { name: "_a2aform-verify." + CUSTOM, records: [token], hostname: CUSTOM, httpsReady: true } });
    assert.equal((await call(db, "POST", "http://127.0.0.1:8787/api/v1/admin/domains/" + CUSTOM + "/verify", { session: admin })).status, 200);
    const ok = await probe(CUSTOM);
    assert.equal(ok.json.authenticated, true, ok.text);
    assert.ok(ok.json.csrfToken);
    assert.equal((await call(db, "DELETE", "http://127.0.0.1:8787/api/v1/admin/domains/" + CUSTOM, { session: admin })).status, 200);
    hidden(await probe(CUSTOM)); // unbound
    assert.equal((await probe()).json.authenticated, true, "original host unaffected");
  });
});
