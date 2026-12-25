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

function makeDeps(): { deps: IdentityWorkerDeps; oidcVerifier: MockOidcTokenVerifier; store: InMemoryIdentityStore } {
  const now = Date.UTC(2026, 11, 22, 12, 0, 0);
  const clock = () => now;
  const store = new InMemoryIdentityStore();
  store.seedTenant({
    tenantId: "t_alpha",
    displayName: "Alpha Org",
    enabled: true,
    policy: { allowAnonymousForms: true },
  });
  store.seedHost({
    hostname: "alpha.a2aform.test",
    tenantId: "t_alpha",
    state: "ACTIVE",
    verifiedAt: now - 1000,
    httpsEnabled: true,
  });
  store.seedOidcProvider({
    tenantId: "t_alpha",
    issuer: "https://idp.alpha.test",
    clientId: "client_alpha",
    authorizationEndpoint: "https://idp.alpha.test/authorize",
    tokenEndpoint: "https://idp.alpha.test/token",
    redirectUri: "https://alpha.a2aform.test/auth/callback",
    enabled: true,
  });

  const oidcVerifier = new MockOidcTokenVerifier();
  const domainService = new CustomDomainService({ store, clock });
  const oidcService = new OidcAuthService({ store, verifier: oidcVerifier, clock });
  const sessionManager = new SessionManager({ store, clock });
  const oauthService = new OAuthGrantService({ store, enabled: true, clock });
  const resolver = new PrincipalResolver({
    store,
    domainService,
    sessionManager,
    oauthService,
  });

  return {
    deps: { store, domainService, oidcService, sessionManager, oauthService, resolver },
    oidcVerifier,
    store,
  };
}

/**
 * Browser cookie-prefix rules (RFC 6265bis): a `__Host-` cookie is rejected unless it is
 * Secure, has Path=/ and has no Domain attribute; a `__Secure-` cookie is rejected unless Secure.
 */
function assertHostCookieBrowserSafe(setCookie: string): void {
  const [nameValue, ...attrs] = setCookie.split(";").map((p) => p.trim());
  const name = nameValue!.split("=")[0]!;
  const attr = (n: string) => attrs.find((a) => a.toLowerCase() === n || a.toLowerCase().startsWith(n + "="));
  assert.ok(attr("secure"), `${name}: Secure is required for prefixed cookies: ${setCookie}`);
  if (name.startsWith("__Host-")) {
    assert.equal(attr("path"), "Path=/", `${name}: __Host- cookies must use Path=/ or browsers drop them: ${setCookie}`);
    assert.equal(attr("domain"), undefined, `${name}: __Host- cookies must not set Domain: ${setCookie}`);
  }
}

describe("Worker Identity Routes", () => {
  it("serves zero-leak /healthz and /readyz", async () => {
    const { deps } = makeDeps();
    const h = await handleIdentityRoutes(
      new Request("https://alpha.a2aform.test/healthz"),
      deps,
    );
    assert.equal(h?.status, 200);
    assert.deepEqual(await h?.json(), { status: "ok" });

    const r = await handleIdentityRoutes(
      new Request("https://alpha.a2aform.test/readyz"),
      deps,
    );
    assert.equal(r?.status, 200);
    assert.deepEqual(await r?.json(), { status: "ok", checks: { identity: "ok" } });
  });

  it("completes OIDC PKCE login, /api/v1/me, OAuth authorize/token, and web-only grant revocation", async () => {
    const { deps, oidcVerifier, store } = makeDeps();

    // 1. GET /auth/login
    const loginRes = await handleIdentityRoutes(
      new Request("https://alpha.a2aform.test/auth/login?returnTo=%2Ff%2Frelocation", {
        headers: { host: "alpha.a2aform.test" },
      }),
      deps,
    );
    assert.equal(loginRes?.status, 302);
    const authUrl = new URL(loginRes!.headers.get("location")!);
    const state = authUrl.searchParams.get("state")!;
    const nonce = authUrl.searchParams.get("nonce")!;
    assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");

    oidcVerifier.registerCode("oidc_code_1", {
      iss: "https://idp.alpha.test",
      sub: "emp_01",
      aud: "client_alpha",
      nonce,
      exp: Math.floor(Date.UTC(2026, 11, 22, 12, 10, 0) / 1000),
    });

    // 2. GET /auth/callback
    const cbRes = await handleIdentityRoutes(
      new Request(`https://alpha.a2aform.test/auth/callback?code=oidc_code_1&state=${state}`, {
        headers: {
          host: "alpha.a2aform.test",
          cookie: `__Host-a2aform-oidc=${state}`,
        },
      }),
      deps,
    );
    assert.equal(cbRes?.status, 302);
    assert.equal(cbRes?.headers.get("location"), "/f/relocation");
    const setCookie = cbRes!.headers.get("set-cookie") ?? "";
    const sessionMatch = /__Host-a2aform=([^;]+)/.exec(setCookie);
    assert.ok(sessionMatch, "Should set __Host-a2aform cookie");
    const sessionId = sessionMatch[1]!;

    // 3. GET /api/v1/me
    const meRes = await handleIdentityRoutes(
      new Request("https://alpha.a2aform.test/api/v1/me", {
        headers: {
          host: "alpha.a2aform.test",
          cookie: `${SESSION_COOKIE_NAME}=${sessionId}`,
        },
      }),
      deps,
    );
    const me = (await meRes!.json()) as { authenticated: boolean; csrfToken: string };
    assert.equal(me.authenticated, true);
    assert.ok(me.csrfToken);

    // 4. POST /oauth/authorize (requires CSRF)
    const verifier = generateCodeVerifier();
    const challenge = await computeCodeChallengeS256(verifier);
    const noCsrf = await handleIdentityRoutes(
      new Request("https://alpha.a2aform.test/oauth/authorize", {
        method: "POST",
        headers: {
          host: "alpha.a2aform.test",
          origin: "https://alpha.a2aform.test",
          cookie: `${SESSION_COOKIE_NAME}=${sessionId}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          clientId: "workbuddy",
          formId: "f_reloc",
          formSlug: "relocation",
          scopes: ["form.read", "case.read"],
          codeChallenge: challenge,
          codeChallengeMethod: "S256",
          redirectUri: "https://client.local/cb",
        }),
      }),
      deps,
    );
    assert.equal(noCsrf?.status, 403);

    const authzRes = await handleIdentityRoutes(
      new Request("https://alpha.a2aform.test/oauth/authorize", {
        method: "POST",
        headers: {
          host: "alpha.a2aform.test",
          origin: "https://alpha.a2aform.test",
          cookie: `${SESSION_COOKIE_NAME}=${sessionId}`,
          "x-csrf-token": me.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          clientId: "workbuddy",
          formId: "f_reloc",
          formSlug: "relocation",
          scopes: ["form.read", "case.read"],
          codeChallenge: challenge,
          codeChallengeMethod: "S256",
          redirectUri: "https://client.local/cb",
        }),
      }),
      deps,
    );
    assert.equal(authzRes?.status, 201);
    const { code } = (await authzRes!.json()) as { code: string };

    // 5. POST /oauth/token
    const tokRes = await handleIdentityRoutes(
      new Request("https://alpha.a2aform.test/oauth/token", {
        method: "POST",
        headers: {
          host: "alpha.a2aform.test",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          grantType: "authorization_code",
          code,
          clientId: "workbuddy",
          codeVerifier: verifier,
          redirectUri: "https://client.local/cb",
        }),
      }),
      deps,
    );
    assert.equal(tokRes?.status, 200);
    const tokJson = (await tokRes!.json()) as { grant_id: string; access_token: string };
    assert.ok(tokJson.access_token.startsWith("a2a_at_"));

    // 6. POST /api/v1/me/grants/:id/revoke (localized error for agent attempt in ja)
    const agentRevoke = await handleIdentityRoutes(
      new Request(`https://alpha.a2aform.test/api/v1/me/grants/${tokJson.grant_id}/revoke`, {
        method: "POST",
        headers: {
          host: "alpha.a2aform.test",
          authorization: `Bearer ${tokJson.access_token}`,
          "accept-language": "ja",
        },
      }),
      deps,
    );
    assert.equal(agentRevoke?.status, 403);
    assert.equal(agentRevoke?.headers.get("content-language"), "ja");

    const webRevoke = await handleIdentityRoutes(
      new Request(`https://alpha.a2aform.test/api/v1/me/grants/${tokJson.grant_id}/revoke`, {
        method: "POST",
        headers: {
          host: "alpha.a2aform.test",
          origin: "https://alpha.a2aform.test",
          cookie: `${SESSION_COOKIE_NAME}=${sessionId}`,
          "x-csrf-token": me.csrfToken,
        },
      }),
      deps,
    );
    assert.equal(webRevoke?.status, 200);
    const revokedGrant = await store.getGrant("t_alpha", tokJson.grant_id);
    assert.ok(revokedGrant?.revokedAt != null);
  });

  it("creates isolated anonymous sessions via POST /auth/anonymous", async () => {
    const { deps } = makeDeps();
    const res1 = await handleIdentityRoutes(
      new Request("https://alpha.a2aform.test/auth/anonymous", {
        method: "POST",
        headers: { host: "alpha.a2aform.test", "content-type": "application/json" },
        body: JSON.stringify({ formSlug: "survey" }),
      }),
      deps,
    );
    const res2 = await handleIdentityRoutes(
      new Request("https://alpha.a2aform.test/auth/anonymous", {
        method: "POST",
        headers: { host: "alpha.a2aform.test", "content-type": "application/json" },
        body: JSON.stringify({ formSlug: "survey" }),
      }),
      deps,
    );
    assert.equal(res1?.status, 201);
    assert.equal(res2?.status, 201);
    const b1 = (await res1!.json()) as { principalId: string };
    const b2 = (await res2!.json()) as { principalId: string };
    assert.notEqual(b1.principalId, b2.principalId);
  });

  it("sets and clears the __Host- OIDC state cookie with attributes browsers accept (Path=/, Secure, no Domain)", async () => {
    const { deps, oidcVerifier } = makeDeps();

    const loginRes = await handleIdentityRoutes(
      new Request("https://alpha.a2aform.test/auth/login?returnTo=%2Fme%2Fcases", {
        headers: { host: "alpha.a2aform.test" },
      }),
      deps,
    );
    assert.equal(loginRes?.status, 302);
    const state = new URL(loginRes!.headers.get("location")!).searchParams.get("state")!;
    const nonce = new URL(loginRes!.headers.get("location")!).searchParams.get("nonce")!;
    const loginCookies = loginRes!.headers.getSetCookie();
    const stateSet = loginCookies.find((c) => c.startsWith("__Host-a2aform-oidc="));
    assert.ok(stateSet, "GET /auth/login must set the __Host-a2aform-oidc state cookie");
    assertHostCookieBrowserSafe(stateSet!);
    assert.ok(stateSet!.startsWith(`__Host-a2aform-oidc=${state};`), "state cookie value must be the login state");

    oidcVerifier.registerCode("oidc_code_cookie", {
      iss: "https://idp.alpha.test",
      sub: "emp_01",
      aud: "client_alpha",
      nonce,
      exp: Math.floor(Date.UTC(2026, 11, 22, 12, 10, 0) / 1000),
    });
    const cbRes = await handleIdentityRoutes(
      new Request(`https://alpha.a2aform.test/auth/callback?code=oidc_code_cookie&state=${state}`, {
        headers: { host: "alpha.a2aform.test", cookie: `__Host-a2aform-oidc=${state}` },
      }),
      deps,
    );
    assert.equal(cbRes?.status, 302);
    const cbCookies = cbRes!.headers.getSetCookie();
    const stateClear = cbCookies.find((c) => c.startsWith("__Host-a2aform-oidc="));
    assert.ok(stateClear, "GET /auth/callback must clear the __Host-a2aform-oidc state cookie");
    assertHostCookieBrowserSafe(stateClear!);
    assert.match(stateClear!, /Max-Age=0/);
    for (const c of cbCookies) {
      if (/^__(Host|Secure)-/.test(c)) assertHostCookieBrowserSafe(c);
    }
    for (const c of loginCookies) {
      if (/^__(Host|Secure)-/.test(c)) assertHostCookieBrowserSafe(c);
    }
  });

  it("/auth/login passes a supported UI language to the identity provider as ui_locales", async () => {
    const { deps } = makeDeps();
    const login = async (q: string) => {
      const res = await handleIdentityRoutes(
        new Request("https://alpha.a2aform.test/auth/login?" + q, { headers: { host: "alpha.a2aform.test" } }),
        deps,
      );
      assert.equal(res?.status, 302, q);
      return new URL(res!.headers.get("location")!);
    };
    for (const l of ["zh-CN", "en", "ja", "es"]) {
      assert.equal((await login(`returnTo=%2Fme%2Fcases&lang=${l}`)).searchParams.get("ui_locales"), l);
      assert.equal(
        (await login("returnTo=" + encodeURIComponent(`/f/relocation?lang=${l}`))).searchParams.get("ui_locales"),
        l,
      );
    }
    for (const q of [
      "returnTo=%2Fme%2Fcases",
      "returnTo=%2Fme%2Fcases&lang=fr",
      "returnTo=%2Fme%2Fcases&lang=EN",
      "returnTo=" + encodeURIComponent("//evil.example/?lang=ja"),
    ]) {
      assert.equal((await login(q)).searchParams.has("ui_locales"), false, q);
    }
    const u = await login("returnTo=%2Fme%2Fcases&lang=ja");
    assert.equal(u.origin + u.pathname, "https://idp.alpha.test/authorize");
    assert.equal(u.searchParams.get("response_type"), "code");
    assert.equal(u.searchParams.get("code_challenge_method"), "S256");
    assert.ok(u.searchParams.get("state"));
  });
});
