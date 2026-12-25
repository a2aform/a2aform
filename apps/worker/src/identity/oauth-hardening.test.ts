import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import {
  CustomDomainService,
  InMemoryIdentityStore,
  MockOidcTokenVerifier,
  OAuthGrantService,
  OidcAuthService,
  PrincipalResolver,
  SESSION_COOKIE_NAME,
  SessionManager,
} from "../../../../packages/adapters/identity/src/index.ts";
import { handleIdentityRoutes, type IdentityWorkerDeps } from "./index.ts";
import {
  REGISTRATION_LIMITS,
  cleanupRegisteredClients,
  listConsentForms,
  type ConsentFormOption,
  type OAuthBrowserDeps,
  type OAuthDb,
  type RegisteredOAuthClient,
} from "./oauth-browser.ts";

const ORIGIN = "https://alpha.a2aform.test";
const MIGRATIONS = new URL("../../../../migrations/d1/", import.meta.url);

/** Minimal D1-compatible wrapper over node:sqlite. */
function d1(db: DatabaseSync): OAuthDb {
  return {
    prepare(query: string) {
      return {
        bind(...values: unknown[]) {
          const args = values as (string | number | null)[];
          return {
            async first<T>() {
              return (db.prepare(query).get(...args) as T | undefined) ?? null;
            },
            async all<T>() {
              return { results: db.prepare(query).all(...args) as T[] };
            },
            async run() {
              const r = db.prepare(query).run(...args);
              return { meta: { changes: Number(r.changes) } };
            },
          };
        },
      };
    },
  };
}

function migratedDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(f, MIGRATIONS), "utf8"));
  }
  db.exec("INSERT INTO tenants (tenant_id, display_name, enabled) VALUES ('t_alpha', 'Alpha Org', 1)");
  return db;
}

async function setup(browser?: Partial<OAuthBrowserDeps>) {
  const now = Date.UTC(2026, 11, 22, 12, 0, 0);
  const clock = () => now;
  const store = new InMemoryIdentityStore();
  store.seedTenant({ tenantId: "t_alpha", displayName: "Alpha Org", enabled: true, policy: {} });
  store.seedHost({ hostname: "alpha.a2aform.test", tenantId: "t_alpha", state: "ACTIVE", verifiedAt: now - 1000, httpsEnabled: true });
  await store.putPrincipal({ tenantId: "t_alpha", principalId: "u_applicant", kind: "USER", disabledAt: null });
  const domainService = new CustomDomainService({ store, clock });
  const oidcService = new OidcAuthService({ store, verifier: new MockOidcTokenVerifier(), clock });
  const sessionManager = new SessionManager({ store, clock });
  const oauthService = new OAuthGrantService({ store, enabled: true, clock });
  const resolver = new PrincipalResolver({ store, domainService, sessionManager, oauthService });
  const memoryClients = new Map<string, RegisteredOAuthClient>();
  const memoryForms = new Map<string, ConsentFormOption[]>();
  const oauthBrowser: OAuthBrowserDeps = { db: null, memoryClients, memoryForms, memoryLimits: new Map(), ...browser };
  const deps: IdentityWorkerDeps = { store, domainService, oidcService, sessionManager, oauthService, resolver, oauthBrowser };
  const session = await sessionManager.createUserSession("t_alpha", "u_applicant");
  return { deps, session, oauthBrowser, memoryClients };
}

function registerRequest(body: unknown, ip?: string) {
  const headers: Record<string, string> = { host: "alpha.a2aform.test", "content-type": "application/json" };
  if (ip) headers["cf-connecting-ip"] = ip;
  return new Request(ORIGIN + "/oauth/register", { method: "POST", headers, body: JSON.stringify(body) });
}

const LOOPBACK = "http://127.0.0.1:6276/oauth/callback";

describe("Dynamic client registration hardening", () => {
  it("caps redirect_uris count and length and accepts only https or http loopback", async () => {
    const { deps } = await setup();
    const post = (body: unknown) => handleIdentityRoutes(registerRequest(body), deps);
    assert.equal((await post({ redirect_uris: Array.from({ length: 6 }, (_, i) => "https://c.example/cb" + i) }))?.status, 400);
    assert.equal((await post({ redirect_uris: ["https://c.example/" + "a".repeat(600)] }))?.status, 400);
    for (const bad of ["myapp://callback", "com.example.app:/oauth", "http://evil.example/cb", "https://u:p@c.example/cb", "https://c.example/cb#frag", " https://c.example/cb"]) {
      const res = await post({ redirect_uris: [bad] });
      assert.equal(res?.status, 400, bad);
      assert.equal(((await res!.json()) as { error: string }).error, "invalid_redirect_uri", bad);
    }
    assert.equal((await post({ redirect_uris: [LOOPBACK, LOOPBACK] }))?.status, 400);
    for (const good of ["https://client.example/cb", LOOPBACK, "http://localhost:1234/cb", "http://[::1]:5000/cb"]) {
      assert.equal((await post({ redirect_uris: [good] }))?.status, 201, good);
    }
  });

  it("caps client_name length and strips control and bidi characters", async () => {
    const { deps, memoryClients } = await setup();
    const res = await handleIdentityRoutes(
      registerRequest({ redirect_uris: [LOOPBACK], client_name: "Evil\u202E\u0007\n" + "x".repeat(300) }),
      deps,
    );
    assert.equal(res?.status, 201);
    const body = (await res!.json()) as { client_name: string };
    assert.ok(body.client_name.length <= 100);
    for (const ch of ["\u202E", "\x07", "\n"]) assert.ok(!body.client_name.includes(ch), JSON.stringify(ch));
    assert.ok(body.client_name.startsWith("Evilx"));
    assert.equal([...memoryClients.values()][0]!.clientName, body.client_name);
    const bad = await handleIdentityRoutes(registerRequest({ redirect_uris: [LOOPBACK], client_name: 42 }), deps);
    assert.equal(bad?.status, 400);
  });

  it("rate limits registrations per client IP and per organization", async () => {
    let now = Date.UTC(2026, 11, 22, 12, 0, 0);
    const { deps } = await setup({ now: () => now });
    for (let i = 0; i < REGISTRATION_LIMITS.perIp; i++) {
      assert.equal((await handleIdentityRoutes(registerRequest({ redirect_uris: [LOOPBACK] }, "203.0.113.1"), deps))?.status, 201);
    }
    const limited = await handleIdentityRoutes(registerRequest({ redirect_uris: [LOOPBACK] }, "203.0.113.1"), deps);
    assert.equal(limited?.status, 429);
    assert.ok(Number(limited!.headers.get("retry-after")) > 0);
    assert.equal(((await limited!.json()) as { error: string }).error, "temporarily_unavailable");
    // Another IP is still allowed.
    assert.equal((await handleIdentityRoutes(registerRequest({ redirect_uris: [LOOPBACK] }, "203.0.113.2"), deps))?.status, 201);
    // Next window resets the counter.
    now += REGISTRATION_LIMITS.windowMs;
    assert.equal((await handleIdentityRoutes(registerRequest({ redirect_uris: [LOOPBACK] }, "203.0.113.1"), deps))?.status, 201);

    // Organization-wide limit across many IPs.
    const second = await setup({ now: () => now });
    let ok = 0;
    let last = 0;
    for (let i = 0; i < REGISTRATION_LIMITS.perTenant + 1; i++) {
      const res = await handleIdentityRoutes(registerRequest({ redirect_uris: [LOOPBACK] }, "198.51.100." + i), second.deps);
      last = res!.status;
      if (res!.status === 201) ok++;
    }
    assert.equal(ok, REGISTRATION_LIMITS.perTenant);
    assert.equal(last, 429);
  });

  it("uses D1 counters and keeps stored clients bounded (migration 0005)", async () => {
    const sql = migratedDb();
    const { deps } = await setup({ db: d1(sql) });
    for (let i = 0; i < REGISTRATION_LIMITS.perIp; i++) {
      assert.equal((await handleIdentityRoutes(registerRequest({ redirect_uris: [LOOPBACK] }, "203.0.113.9"), deps))?.status, 201);
    }
    assert.equal((await handleIdentityRoutes(registerRequest({ redirect_uris: [LOOPBACK] }, "203.0.113.9"), deps))?.status, 429);
    const stored = sql.prepare("SELECT COUNT(*) AS n, COUNT(registered_ip_hash) AS hashed FROM oauth_clients").get() as { n: number; hashed: number };
    assert.equal(stored.n, REGISTRATION_LIMITS.perIp);
    assert.equal(stored.hashed, REGISTRATION_LIMITS.perIp);
    const hashes = sql.prepare("SELECT DISTINCT registered_ip_hash AS h FROM oauth_clients").all() as { h: string }[];
    assert.ok(!hashes[0]!.h.includes("203.0.113"));

    // Fill to the cap with unused registrations; the next registration evicts the oldest unused ones.
    const cap = REGISTRATION_LIMITS.maxClientsPerTenant;
    const insert = sql.prepare("INSERT INTO oauth_clients (tenant_id, client_id, client_name, redirect_uris_json, created_at) VALUES ('t_alpha', ?, 'c', '[]', ?)");
    for (let i = stored.n; i < cap; i++) insert.run("mcp_client_fill_" + i, 1000 + i);
    assert.equal((await handleIdentityRoutes(registerRequest({ redirect_uris: [LOOPBACK] }, "203.0.113.10"), deps))?.status, 201);
    const after = sql.prepare("SELECT COUNT(*) AS n FROM oauth_clients").get() as { n: number };
    assert.ok(after.n <= cap, String(after.n));
    assert.equal((sql.prepare("SELECT COUNT(*) AS n FROM oauth_clients WHERE client_id = 'mcp_client_fill_20'").get() as { n: number }).n, 0);
  });

  it("expires unused registrations after 7 days and long-idle used ones after 90 days", async () => {
    const sql = migratedDb();
    const day = 24 * 60 * 60 * 1000;
    const now = Date.UTC(2026, 11, 22);
    sql.exec("INSERT INTO forms (tenant_id, form_id, slug, enabled, mcp_enabled, a2a_enabled) VALUES ('t_alpha', 'f1', 'f1', 1, 1, 1)");
    sql.exec("INSERT INTO principals (tenant_id, principal_id) VALUES ('t_alpha', 'u_applicant')");
    const insert = sql.prepare("INSERT INTO oauth_clients (tenant_id, client_id, client_name, redirect_uris_json, created_at, last_used_at) VALUES ('t_alpha', ?, 'c', '[]', ?, ?)");
    insert.run("unused_old", now - 8 * day, null);
    insert.run("unused_recent", now - 2 * day, null);
    insert.run("approved_old", now - 8 * day, now - 8 * day);
    insert.run("approved_idle", now - 200 * day, now - 91 * day);
    insert.run("grant_old_no_touch", now - 8 * day, null);
    sql.exec("INSERT INTO agent_grants (tenant_id, grant_id, client_id, applicant_id, form_id, scope_json, expires_at) VALUES ('t_alpha', 'g1', 'grant_old_no_touch', 'u_applicant', 'f1', '[]', 0)".replace("'f1'", "'f1'"));
    // agent_grants references forms; insert the form if enforced.
    const removed = await cleanupRegisteredClients({ db: d1(sql) }, now).catch((e) => e as Error);
    assert.ok(!(removed instanceof Error), String(removed));
    const ids = (sql.prepare("SELECT client_id FROM oauth_clients ORDER BY client_id").all() as { client_id: string }[]).map((r) => r.client_id);
    assert.deepEqual(ids, ["approved_old", "grant_old_no_touch", "unused_recent"]);

    const mem = new Map<string, RegisteredOAuthClient>();
    mem.set("a", { tenantId: "t_alpha", clientId: "a", clientName: "a", clientUri: null, redirectUris: [], createdAt: now - 8 * day });
    mem.set("b", { tenantId: "t_alpha", clientId: "b", clientName: "b", clientUri: null, redirectUris: [], createdAt: now - 8 * day, lastUsedAt: now - 8 * day });
    await cleanupRegisteredClients({ db: null, memoryClients: mem }, now);
    assert.deepEqual([...mem.keys()], ["b"]);
  });
});

describe("Consent form list", () => {
  function seedForms(sql: DatabaseSync) {
    const form = sql.prepare("INSERT INTO forms (tenant_id, form_id, slug, enabled, mcp_enabled, a2a_enabled) VALUES ('t_alpha', ?, ?, ?, ?, 1)");
    const version = sql.prepare("INSERT INTO form_versions (tenant_id, form_id, form_version, definition_json, published_at) VALUES ('t_alpha', ?, 1, ?, 1)");
    form.run("f_pub", "relocation", 1, 1);
    version.run("f_pub", JSON.stringify({ title: "Public", capabilities: { mcp: true } }));
    form.run("f_unpub", "draft-only", 1, 1);
    form.run("f_web", "web-only", 1, 0);
    version.run("f_web", JSON.stringify({ title: "Web only" }));
    form.run("f_disabled", "disabled", 0, 1);
    version.run("f_disabled", JSON.stringify({ title: "Disabled" }));
    form.run("f_cap", "cap-off", 1, 1);
    version.run("f_cap", JSON.stringify({ title: "Cap off", capabilities: { mcp: false } }));
    form.run("f_priv_other", "private-other", 1, 1);
    version.run("f_priv_other", JSON.stringify({ title: "Private other", visibility: "private", allowedApplicants: ["u_someone"] }));
    form.run("f_priv_mine", "private-mine", 1, 1);
    version.run("f_priv_mine", JSON.stringify({ title: "Private mine", visibility: "private", allowedApplicants: ["u_applicant"] }));
    form.run("f_priv_open", "private-open", 1, 1);
    version.run("f_priv_open", JSON.stringify({ title: "Private signed-in", isPrivate: true }));
  }

  it("lists only published, MCP-enabled forms visible to this applicant", async () => {
    const sql = migratedDb();
    seedForms(sql);
    const deps = { db: d1(sql) };
    const mine = (await listConsentForms(deps, "t_alpha", "u_applicant")).map((f) => f.slug);
    assert.deepEqual(mine, ["private-mine", "private-open", "relocation"]);
    const other = (await listConsentForms(deps, "t_alpha", "u_someone")).map((f) => f.slug);
    assert.deepEqual(other, ["private-open", "private-other", "relocation"]);
  });

  it("renders radios for short lists and a select for long lists, and rejects forms not offered", async () => {
    const forms: ConsentFormOption[] = Array.from({ length: 12 }, (_, i) => ({
      formId: "f_" + i,
      slug: "form-" + i,
      titles: { en: "Form " + i },
      recipient: {},
    }));
    const { deps, session, oauthBrowser } = await setup();
    oauthBrowser.memoryForms!.set("t_alpha", [
      ...forms,
      { formId: "f_hidden", slug: "hidden", titles: {}, recipient: {}, visibility: "private", allowedApplicants: ["u_other"] },
    ]);
    const reg = await handleIdentityRoutes(registerRequest({ redirect_uris: [LOOPBACK] }), deps);
    const { client_id } = (await reg!.json()) as { client_id: string };
    const q = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: LOOPBACK,
      code_challenge: "a".repeat(43),
      code_challenge_method: "S256",
      lang: "en",
    });
    const cookie = SESSION_COOKIE_NAME + "=" + session.sessionId;
    const page = await handleIdentityRoutes(new Request(ORIGIN + "/oauth/authorize?" + q, { headers: { host: "alpha.a2aform.test", cookie } }), deps);
    assert.equal(page?.status, 200);
    const html = await page!.text();
    assert.match(html, /<select name="form_id"/);
    assert.match(html, /12 forms available to authorize/);
    assert.doesNotMatch(html, /f_hidden/);
    for (const lang of ["zh-CN", "ja", "es"]) {
      const p = await handleIdentityRoutes(new Request(ORIGIN + "/oauth/authorize?" + q.toString().replace("lang=en", "lang=" + lang), { headers: { host: "alpha.a2aform.test", cookie } }), deps);
      const h = await p!.text();
      assert.match(h, /<select name="form_id"/);
      assert.doesNotMatch(h, /Choose a form/);
    }

    const post = (formId: string) =>
      handleIdentityRoutes(
        new Request(ORIGIN + "/oauth/authorize", {
          method: "POST",
          headers: { host: "alpha.a2aform.test", cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ ...Object.fromEntries(q), csrf_token: session.csrfToken, decision: "approve", form_id: formId }).toString(),
        }),
        deps,
      );
    assert.equal((await post("f_hidden"))?.status, 400);
    const ok = await post("f_3");
    assert.equal(ok?.status, 303);

    oauthBrowser.memoryForms!.set("t_alpha", forms.slice(0, 3));
    const short = await handleIdentityRoutes(new Request(ORIGIN + "/oauth/authorize?" + q, { headers: { host: "alpha.a2aform.test", cookie } }), deps);
    const shortHtml = await short!.text();
    assert.match(shortHtml, /type="radio" name="form_id"/);
    assert.doesNotMatch(shortHtml, /<select/);
  });
});
