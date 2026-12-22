import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CustomDomainService,
  IdentityError,
  InMemoryIdentityStore,
  MockOidcTokenVerifier,
  OAuthGrantService,
  OidcAuthService,
  PrincipalResolver,
  SESSION_COOKIE_NAME,
  SessionManager,
  assertCanAccessCaseAsReviewer,
  assertCanAssignReviewer,
  assertCanManageForm,
  computeCodeChallengeS256,
  generateCodeVerifier,
} from "../src/index.ts";

function setup() {
  let now = Date.UTC(2026, 11, 22, 14, 0, 0);
  const clock = () => now;
  const advance = (ms: number) => {
    now += ms;
  };
  const store = new InMemoryIdentityStore();
  store.seedTenant({ tenantId: "t1", displayName: "Org 1", enabled: true, policy: {} });
  store.seedHost({
    hostname: "org1.a2aform.test",
    tenantId: "t1",
    state: "ACTIVE",
    verifiedAt: now - 1000,
    httpsEnabled: true,
  });
  store.seedOidcProvider({
    tenantId: "t1",
    issuer: "https://idp.org1.test",
    clientId: "cid_1",
    authorizationEndpoint: "https://idp.org1.test/auth",
    tokenEndpoint: "https://idp.org1.test/token",
    redirectUri: "https://org1.a2aform.test/auth/callback",
    enabled: true,
  });
  const oidcVerifier = new MockOidcTokenVerifier();
  const domainService = new CustomDomainService({ store, clock });
  const oidcService = new OidcAuthService({ store, verifier: oidcVerifier, clock });
  const sessionManager = new SessionManager({ store, clock });
  const oauthService = new OAuthGrantService({ store, enabled: true, clock });
  const resolver = new PrincipalResolver({ store, domainService, sessionManager, oauthService });
  return { store, oidcVerifier, domainService, oidcService, sessionManager, oauthService, resolver, clock, advance };
}

describe("G02 Security Edge Cases", () => {
  it("rejects upstream OIDC JWT as agent Bearer token and rejects forbidden agent scopes", async () => {
    const env = setup();
    await env.store.putPrincipal({ tenantId: "t1", principalId: "pr_1", kind: "USER" });

    // Upstream JWT (header.payload.sig) must never be accepted as delegated agent token
    await assert.rejects(
      () => env.oauthService.verifyAccessToken("t1", "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.sig"),
      (err: unknown) => err instanceof IdentityError && err.code === "INVALID_TOKEN" && err.status === 401,
    );

    const verifier = generateCodeVerifier();
    const challenge = await computeCodeChallengeS256(verifier);

    for (const badScope of ["confirmation.approve", "case.submit", "case.withdraw", "grant.revoke", "admin"]) {
      await assert.rejects(
        () =>
          env.oauthService.createAuthorizationCode({
            tenantId: "t1",
            applicantId: "pr_1",
            isTrustedWebSession: true,
            clientId: "agent_x",
            formId: "f1",
            formSlug: "relocation",
            requestedScopes: [badScope],
            codeChallenge: challenge,
            codeChallengeMethod: "S256",
            redirectUri: "https://agent.local/cb",
          }),
        (err: unknown) => err instanceof IdentityError && err.code === "INVALID_SCOPE" && err.status === 400,
      );
    }
  });

  it("enforces PKCE S256 verifier match and one-time auth code consumption", async () => {
    const env = setup();
    await env.store.putPrincipal({ tenantId: "t1", principalId: "pr_1", kind: "USER" });

    const verifier = generateCodeVerifier();
    const challenge = await computeCodeChallengeS256(verifier);
    const { code } = await env.oauthService.createAuthorizationCode({
      tenantId: "t1",
      applicantId: "pr_1",
      isTrustedWebSession: true,
      clientId: "agent_x",
      formId: "f1",
      formSlug: "relocation",
      requestedScopes: ["form.read"],
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
      redirectUri: "https://agent.local/cb",
    });

    // Wrong verifier fails AND consumes code so replay also fails
    await assert.rejects(
      () =>
        env.oauthService.exchangeAuthorizationCode({
          tenantId: "t1",
          code,
          clientId: "agent_x",
          codeVerifier: generateCodeVerifier(),
          redirectUri: "https://agent.local/cb",
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "INVALID_GRANT",
    );

    await assert.rejects(
      () =>
        env.oauthService.exchangeAuthorizationCode({
          tenantId: "t1",
          code,
          clientId: "agent_x",
          codeVerifier: verifier,
          redirectUri: "https://agent.local/cb",
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "INVALID_GRANT",
    );
  });

  it("enforces session rotation, cross-origin CSRF rejection, and disabled principal invalidation", async () => {
    const env = setup();
    await env.store.putPrincipal({ tenantId: "t1", principalId: "pr_1", kind: "USER" });

    const s1 = await env.sessionManager.createUserSession("t1", "pr_1");
    const s2 = await env.sessionManager.createUserSession("t1", "pr_1", s1.sessionId);

    // Old session revoked upon rotation
    assert.equal(await env.sessionManager.validateSession("t1", s1.sessionId), null);
    assert.ok(await env.sessionManager.validateSession("t1", s2.sessionId));

    // Cross-origin write rejected even with valid CSRF token
    await assert.rejects(
      () =>
        env.resolver.resolvePrincipal(
          new Request("https://org1.a2aform.test/api/v1/cases/c1", {
            method: "PATCH",
            headers: {
              host: "org1.a2aform.test",
              origin: "https://evil.example.net",
              cookie: `${SESSION_COOKIE_NAME}=${s2.sessionId}`,
              "x-csrf-token": s2.csrfToken,
            },
          }),
          "updateCase",
        ),
      (err: unknown) => err instanceof IdentityError && err.code === "CSRF_ORIGIN_MISMATCH" && err.status === 403,
    );

    // Disabling principal immediately invalidates session
    await env.store.putPrincipal({ tenantId: "t1", principalId: "pr_1", kind: "USER", disabledAt: env.clock() });
    assert.equal(await env.sessionManager.validateSession("t1", s2.sessionId), null);
  });

  it("enforces RBAC for ADMIN/EDITOR form management, assignment, and SPECIALIST exception resolution", async () => {
    const env = setup();
    for (const id of ["pr_editor", "pr_spec", "pr_plain"]) {
      await env.store.putPrincipal({ tenantId: "t1", principalId: id, kind: "USER" });
    }
    env.store.seedFormRole({ tenantId: "t1", formId: "f1", principalId: "pr_editor", role: "EDITOR" });
    env.store.seedFormRole({ tenantId: "t1", formId: "f1", principalId: "pr_spec", role: "SPECIALIST" });

    const editorSess = await env.sessionManager.createUserSession("t1", "pr_editor");
    const specSess = await env.sessionManager.createUserSession("t1", "pr_spec");
    const plainSess = await env.sessionManager.createUserSession("t1", "pr_plain");

    const mkCtx = (sess: { sessionId: string; csrfToken: string }, action: "adminFormWrite" | "staffAssign" | "specialistResolveException") =>
      env.resolver.resolvePrincipal(
        new Request("https://org1.a2aform.test/api/v1/admin/forms", {
          method: "POST",
          headers: {
            host: "org1.a2aform.test",
            origin: "https://org1.a2aform.test",
            cookie: `${SESSION_COOKIE_NAME}=${sess.sessionId}`,
            "x-csrf-token": sess.csrfToken,
          },
        }),
        action,
        { formId: "f1" },
      );

    const editorCtx = await mkCtx(editorSess, "adminFormWrite");
    const plainCtx = await mkCtx(plainSess, "adminFormWrite");
    assert.doesNotThrow(() => assertCanManageForm(editorCtx, "t1", editorCtx.principal!.roles));
    assert.throws(
      () => assertCanManageForm(plainCtx, "t1", plainCtx.principal!.roles),
      (err: unknown) => err instanceof IdentityError && err.code === "ROLE_REQUIRED",
    );

    const assignCtx = await mkCtx(editorSess, "staffAssign");
    assert.doesNotThrow(() => assertCanAssignReviewer(assignCtx, "t1", assignCtx.principal!.roles));

    const specCtx = await mkCtx(specSess, "specialistResolveException");
    const escalatedCase = {
      tenantId: "t1",
      caseId: "c1",
      formId: "f1",
      formSlug: "relocation",
      applicantId: "pr_plain",
      status: "SUBMITTED",
      hasFormalSubmission: true,
    };
    const specAssign = {
      tenantId: "t1",
      caseId: "c1",
      formId: "f1",
      reviewerId: "pr_spec",
      isSpecialist: true,
    };
    assert.doesNotThrow(() =>
      assertCanAccessCaseAsReviewer(specCtx, escalatedCase, specAssign, specCtx.principal!.roles, true),
    );
    assert.throws(
      () => assertCanAccessCaseAsReviewer(editorCtx, escalatedCase, specAssign, editorCtx.principal!.roles, true),
      (err: unknown) => err instanceof IdentityError && err.code === "ROLE_REQUIRED",
    );
  });
});
