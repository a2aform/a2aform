import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CustomDomainService,
  InMemoryIdentityStore,
  MockOidcTokenVerifier,
  OAuthGrantService,
  OidcAuthService,
  PrincipalResolver,
  SESSION_COOKIE_NAME,
  SessionManager,
  computeCodeChallengeS256,
  generateCodeVerifier,
} from "../../../../packages/adapters/identity/src/index.ts";
import { handleIdentityRoutes, type IdentityWorkerDeps } from "./index.ts";
import type { ConsentFormOption, RegisteredOAuthClient } from "./oauth-browser.ts";

const ORIGIN = "https://alpha.a2aform.test";

async function setup() {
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
  const memoryForms = new Map<string, ConsentFormOption[]>([
    [
      "t_alpha",
      [
        {
          formId: "f_reloc",
          slug: "relocation",
          titles: { "zh-CN": "安家补贴申请", en: "Relocation allowance application", ja: "転居手当の申請", es: "Solicitud de ayuda por traslado" },
          recipient: { "zh-CN": "人事部" },
        },
      ],
    ],
  ]);
  const deps: IdentityWorkerDeps = {
    store,
    domainService,
    oidcService,
    sessionManager,
    oauthService,
    resolver,
    oauthBrowser: { db: null, memoryClients, memoryForms },
  };
  const session = await sessionManager.createUserSession("t_alpha", "u_applicant");
  return { deps, session };
}

async function register(deps: IdentityWorkerDeps, redirect = "http://127.0.0.1:6276/oauth/callback") {
  const res = await handleIdentityRoutes(
    new Request(`${ORIGIN}/oauth/register`, {
      method: "POST",
      headers: { host: "alpha.a2aform.test", "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [redirect], token_endpoint_auth_method: "none", client_name: "MCP Inspector" }),
    }),
    deps,
  );
  assert.equal(res?.status, 201);
  return (await res!.json()) as { client_id: string };
}

function authorizeUrl(clientId: string, challenge: string, extra: Record<string, string> = {}) {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: "http://127.0.0.1:6276/oauth/callback",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st_123",
    scope: "form.read case.read",
    resource: ORIGIN,
    ...extra,
  });
  return `${ORIGIN}/oauth/authorize?${q.toString()}`;
}

describe("Standard MCP OAuth endpoints", () => {
  it("publishes RFC 8414 / OIDC discovery metadata and path-specific RFC 9728 metadata", async () => {
    const { deps } = await setup();
    for (const p of ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"]) {
      const res = await handleIdentityRoutes(new Request(`${ORIGIN}${p}`, { headers: { host: "alpha.a2aform.test" } }), deps);
      assert.equal(res?.status, 200, p);
      const m = (await res!.json()) as Record<string, unknown>;
      assert.equal(m.issuer, ORIGIN);
      assert.equal(m.authorization_endpoint, `${ORIGIN}/oauth/authorize`);
      assert.equal(m.token_endpoint, `${ORIGIN}/oauth/token`);
      assert.equal(m.registration_endpoint, `${ORIGIN}/oauth/register`);
      assert.deepEqual(m.code_challenge_methods_supported, ["S256"]);
      assert.deepEqual(m.response_types_supported, ["code"]);
    }
    const prm = await handleIdentityRoutes(
      new Request(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`, { headers: { host: "alpha.a2aform.test" } }),
      deps,
    );
    assert.equal(prm?.status, 200);
    const pm = (await prm!.json()) as { resource: string; authorization_servers: string[] };
    assert.equal(pm.resource, `${ORIGIN}/mcp`);
    assert.deepEqual(pm.authorization_servers, [ORIGIN]);
  });

  it("rejects registration with unsafe redirect URIs or confidential-client auth", async () => {
    const { deps } = await setup();
    const bad = await handleIdentityRoutes(
      new Request(`${ORIGIN}/oauth/register`, {
        method: "POST",
        headers: { host: "alpha.a2aform.test", "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: ["javascript:alert(1)"] }),
      }),
      deps,
    );
    assert.equal(bad?.status, 400);
    assert.equal(((await bad!.json()) as { error: string }).error, "invalid_redirect_uri");
    const plainHttp = await handleIdentityRoutes(
      new Request(`${ORIGIN}/oauth/register`, {
        method: "POST",
        headers: { host: "alpha.a2aform.test", "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: ["http://evil.example/cb"] }),
      }),
      deps,
    );
    assert.equal(plainHttp?.status, 400);
    const confidential = await handleIdentityRoutes(
      new Request(`${ORIGIN}/oauth/register`, {
        method: "POST",
        headers: { host: "alpha.a2aform.test", "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: ["https://client.example/cb"], token_endpoint_auth_method: "client_secret_basic" }),
      }),
      deps,
    );
    assert.equal(confidential?.status, 400);
  });

  it("redirects anonymous browsers to OIDC login and returns to the authorization request", async () => {
    const { deps } = await setup();
    const { client_id } = await register(deps);
    const challenge = await computeCodeChallengeS256(generateCodeVerifier());
    const res = await handleIdentityRoutes(new Request(authorizeUrl(client_id, challenge), { headers: { host: "alpha.a2aform.test" } }), deps);
    assert.equal(res?.status, 303);
    const loc = res!.headers.get("location")!;
    assert.ok(loc.startsWith("/auth/login?returnTo="));
    assert.ok(decodeURIComponent(loc).includes("/oauth/authorize?response_type=code"));
  });

  it("never redirects to an unregistered redirect URI or unknown client", async () => {
    const { deps, session } = await setup();
    const { client_id } = await register(deps);
    const challenge = await computeCodeChallengeS256(generateCodeVerifier());
    const cookie = `${SESSION_COOKIE_NAME}=${session.sessionId}`;
    const evil = await handleIdentityRoutes(
      new Request(authorizeUrl(client_id, challenge, { redirect_uri: "https://evil.example/cb" }), { headers: { host: "alpha.a2aform.test", cookie } }),
      deps,
    );
    assert.equal(evil?.status, 400);
    assert.equal(evil!.headers.get("location"), null);
    const unknown = await handleIdentityRoutes(
      new Request(authorizeUrl("mcp_client_unknown", challenge), { headers: { host: "alpha.a2aform.test", cookie } }),
      deps,
    );
    assert.equal(unknown?.status, 400);
    assert.equal(unknown!.headers.get("location"), null);
  });

  it("returns invalid_scope / PKCE errors to the validated redirect URI with state and iss", async () => {
    const { deps, session } = await setup();
    const { client_id } = await register(deps);
    const cookie = `${SESSION_COOKIE_NAME}=${session.sessionId}`;
    const challenge = await computeCodeChallengeS256(generateCodeVerifier());
    const scope = await handleIdentityRoutes(
      new Request(authorizeUrl(client_id, challenge, { scope: "form.read case.submit" }), { headers: { host: "alpha.a2aform.test", cookie } }),
      deps,
    );
    assert.equal(scope?.status, 303);
    const sl = new URL(scope!.headers.get("location")!);
    assert.equal(sl.origin + sl.pathname, "http://127.0.0.1:6276/oauth/callback");
    assert.equal(sl.searchParams.get("error"), "invalid_scope");
    assert.equal(sl.searchParams.get("state"), "st_123");
    assert.equal(sl.searchParams.get("iss"), ORIGIN);
    const pkce = await handleIdentityRoutes(
      new Request(authorizeUrl(client_id, challenge, { code_challenge_method: "plain" }), { headers: { host: "alpha.a2aform.test", cookie } }),
      deps,
    );
    assert.equal(new URL(pkce!.headers.get("location")!).searchParams.get("error"), "invalid_request");
  });

  it("shows the consent page in four languages and completes code + form-encoded token exchange with PKCE", async () => {
    const { deps, session } = await setup();
    const { client_id } = await register(deps);
    const cookie = `${SESSION_COOKIE_NAME}=${session.sessionId}`;
    const verifier = generateCodeVerifier();
    const challenge = await computeCodeChallengeS256(verifier);

    const headings: Record<string, string> = {
      "zh-CN": "是否允许助手访问您的申请？",
      en: "Allow this assistant to access your applications?",
      ja: "このアシスタントに申請へのアクセスを許可しますか？",
      es: "¿Permitir que este asistente acceda a sus solicitudes?",
    };
    for (const [lang, heading] of Object.entries(headings)) {
      const page = await handleIdentityRoutes(
        new Request(authorizeUrl(client_id, challenge, { lang }), { headers: { host: "alpha.a2aform.test", cookie } }),
        deps,
      );
      assert.equal(page?.status, 200, lang);
      assert.match(page!.headers.get("content-type") ?? "", /text\/html/);
      const html = await page!.text();
      assert.ok(html.includes(heading), `${lang} heading`);
      assert.ok(html.includes(`<html lang="${lang}">`), `${lang} html lang`);
      assert.ok(html.includes("MCP Inspector"));
      assert.ok(html.includes('name="form_id" value="f_reloc"'));
    }

    const consentBody = (decision: string, csrf = session.csrfToken) =>
      new URLSearchParams({
        response_type: "code",
        client_id,
        redirect_uri: "http://127.0.0.1:6276/oauth/callback",
        code_challenge: challenge,
        code_challenge_method: "S256",
        state: "st_123",
        scope: "form.read case.read",
        resource: ORIGIN,
        csrf_token: csrf,
        form_id: "f_reloc",
        decision,
      }).toString();

    // Missing/wrong CSRF token is rejected.
    const badCsrf = await handleIdentityRoutes(
      new Request(`${ORIGIN}/oauth/authorize`, {
        method: "POST",
        headers: { host: "alpha.a2aform.test", cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
        body: consentBody("approve", "wrong"),
      }),
      deps,
    );
    assert.equal(badCsrf?.status, 403);
    // Cross-origin consent POST is rejected.
    const crossOrigin = await handleIdentityRoutes(
      new Request(`${ORIGIN}/oauth/authorize`, {
        method: "POST",
        headers: { host: "alpha.a2aform.test", cookie, origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
        body: consentBody("approve"),
      }),
      deps,
    );
    assert.equal(crossOrigin?.status, 403);

    // Deny returns access_denied to the client.
    const deny = await handleIdentityRoutes(
      new Request(`${ORIGIN}/oauth/authorize`, {
        method: "POST",
        headers: { host: "alpha.a2aform.test", cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
        body: consentBody("deny"),
      }),
      deps,
    );
    assert.equal(deny?.status, 303);
    assert.equal(new URL(deny!.headers.get("location")!).searchParams.get("error"), "access_denied");

    const approve = await handleIdentityRoutes(
      new Request(`${ORIGIN}/oauth/authorize`, {
        method: "POST",
        headers: { host: "alpha.a2aform.test", cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
        body: consentBody("approve"),
      }),
      deps,
    );
    assert.equal(approve?.status, 303);
    const loc = new URL(approve!.headers.get("location")!);
    assert.equal(loc.searchParams.get("state"), "st_123");
    assert.equal(loc.searchParams.get("iss"), ORIGIN);
    const code = loc.searchParams.get("code")!;
    assert.ok(code);

    // Wrong verifier fails with OAuth error format.
    const wrong = await handleIdentityRoutes(
      new Request(`${ORIGIN}/oauth/token`, {
        method: "POST",
        headers: { host: "alpha.a2aform.test", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code, client_id, code_verifier: generateCodeVerifier(), redirect_uri: "http://127.0.0.1:6276/oauth/callback" }).toString(),
      }),
      deps,
    );
    assert.equal(wrong?.status, 400);

    // Approve again to get a fresh code (previous one was consumed by the failed exchange).
    const approve2 = await handleIdentityRoutes(
      new Request(`${ORIGIN}/oauth/authorize`, {
        method: "POST",
        headers: { host: "alpha.a2aform.test", cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
        body: consentBody("approve"),
      }),
      deps,
    );
    const code2 = new URL(approve2!.headers.get("location")!).searchParams.get("code")!;
    const tok = await handleIdentityRoutes(
      new Request(`${ORIGIN}/oauth/token`, {
        method: "POST",
        headers: { host: "alpha.a2aform.test", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code: code2, client_id, code_verifier: verifier, redirect_uri: "http://127.0.0.1:6276/oauth/callback", resource: `${ORIGIN}/mcp` }).toString(),
      }),
      deps,
    );
    assert.equal(tok?.status, 200);
    const t = (await tok!.json()) as { access_token: string; token_type: string; scope: string };
    assert.equal(t.token_type, "Bearer");
    assert.equal(t.scope, "form.read case.read");
    const grant = await oauthVerify(deps, t.access_token);
    assert.equal(grant.formSlug, "relocation");
    assert.equal(grant.applicantId, "u_applicant");

    // Replay of the same code fails.
    const replay = await handleIdentityRoutes(
      new Request(`${ORIGIN}/oauth/token`, {
        method: "POST",
        headers: { host: "alpha.a2aform.test", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code: code2, client_id, code_verifier: verifier, redirect_uri: "http://127.0.0.1:6276/oauth/callback" }).toString(),
      }),
      deps,
    );
    assert.equal(replay?.status, 400);
    assert.equal(((await replay!.json()) as { error: string }).error, "invalid_grant");
  });

  it("keeps the legacy JSON POST /oauth/authorize used by the web app", async () => {
    const { deps } = await setup();
    const res = await handleIdentityRoutes(
      new Request(`${ORIGIN}/oauth/authorize`, {
        method: "POST",
        headers: { host: "alpha.a2aform.test", "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
      deps,
    );
    // Unauthenticated JSON request is still handled by the legacy path (401/403 JSON), not the browser flow.
    assert.ok(res && res.status !== 200 && res.status !== 303);
    assert.match(res!.headers.get("content-type") ?? "", /application\/json/);
  });
});

async function oauthVerify(deps: IdentityWorkerDeps, token: string) {
  return deps.oauthService.verifyAccessToken("t_alpha", token);
}
