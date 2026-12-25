import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AuditLogger,
  CustomDomainService,
  IdentityError,
  InMemoryIdentityStore,
  MockDnsTxtVerifier,
  MockOidcTokenVerifier,
  OAuthGrantService,
  OidcAuthService,
  PrincipalResolver,
  SESSION_COOKIE_NAME,
  SessionManager,
  assertAgentWritableFields,
  assertCanAccessCaseAsApplicant,
  assertCanAccessCaseAsReviewer,
  assertCanAccessFormManifest,
  assertCanApproveConfirmation,
  buildCopyToAiFields,
  buildHealthPayload,
  computeCodeChallengeS256,
  enforceTenantIsolation,
  filterCaseForChannel,
  filterManifestForChannel,
  generateCodeVerifier,
  sanitizeLogPayload,
  validateSameOriginManifestUrl,
  type FormAccessPolicy,
  type FormManifestShape,
} from "../src/index.ts";

function setupEnv() {
  let now = Date.UTC(2026, 11, 22, 10, 0, 0);
  const clock = () => now;
  const advance = (ms: number) => {
    now += ms;
  };

  const store = new InMemoryIdentityStore();
  store.seedTenant({
    tenantId: "t_alpha",
    displayName: "Alpha Org",
    enabled: true,
    policy: { allowAnonymousForms: true },
  });
  store.seedTenant({
    tenantId: "t_beta",
    displayName: "Beta Org",
    enabled: true,
    policy: { allowAnonymousForms: false },
  });

  store.seedHost({
    hostname: "alpha.a2aform.test",
    tenantId: "t_alpha",
    state: "ACTIVE",
    verifiedAt: now - 1000,
    httpsEnabled: true,
  });
  store.seedHost({
    hostname: "beta.a2aform.test",
    tenantId: "t_beta",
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
  store.seedOidcProvider({
    tenantId: "t_beta",
    issuer: "https://idp.beta.test",
    clientId: "client_beta",
    authorizationEndpoint: "https://idp.beta.test/authorize",
    tokenEndpoint: "https://idp.beta.test/token",
    redirectUri: "https://beta.a2aform.test/auth/callback",
    enabled: true,
  });

  const dnsVerifier = new MockDnsTxtVerifier();
  const oidcVerifier = new MockOidcTokenVerifier();
  const domainService = new CustomDomainService({ store, dnsVerifier, clock });
  const oidcService = new OidcAuthService({ store, verifier: oidcVerifier, clock });
  const sessionManager = new SessionManager({ store, clock });
  const oauthService = new OAuthGrantService({ store, enabled: true, clock });
  const auditLogger = new AuditLogger({ store, clock });
  const resolver = new PrincipalResolver({
    store,
    domainService,
    sessionManager,
    oauthService,
    auditLogger,
  });

  return {
    store,
    dnsVerifier,
    oidcVerifier,
    domainService,
    oidcService,
    sessionManager,
    oauthService,
    auditLogger,
    resolver,
    clock,
    advance,
  };
}

const RELOCATION_MANIFEST: FormManifestShape = {
  slug: "relocation",
  formVersion: 3,
  fields: [
    { key: "renterName", label: "承租人姓名", type: "text", required: true, webOnly: false, pasteAllowed: false },
    { key: "leaseStart", label: "起租日", type: "date", required: true, webOnly: false, pasteAllowed: true },
    { key: "leaseNo", label: "合同编号", type: "text", required: true, webOnly: false, pasteAllowed: false },
    { key: "identityCheck", label: "身份核验码", type: "text", required: true, webOnly: true, pasteAllowed: false },
    {
      key: "signedProof",
      label: "签署证明",
      type: "attachment",
      required: true,
      webOnly: false,
      pasteAllowed: false,
      maxBytes: 10485760,
      acceptedMediaTypes: ["application/pdf", "image/jpeg", "image/png"],
    },
  ],
};

describe("G02 Fail-Closed Production Defaults & Anti-Spoofing", () => {
  it("denies OIDC, DNS verification, and OAuth when unconfigured by default", async () => {
    const store = new InMemoryIdentityStore();
    store.seedTenant({ tenantId: "t1", displayName: "T1", enabled: true, policy: {} });
    store.seedOidcProvider({
      tenantId: "t1",
      issuer: "https://idp.test",
      clientId: "cid",
      authorizationEndpoint: "https://idp.test/auth",
      tokenEndpoint: "https://idp.test/token",
      redirectUri: "https://t1.test/auth/callback",
      enabled: true,
    });

    const unconfiguredOidc = new OidcAuthService({ store });
    const { state } = await unconfiguredOidc.startLogin({ tenantId: "t1" });
    await assert.rejects(
      () => unconfiguredOidc.handleCallback({ tenantId: "t1", code: "abc", state }),
      (err: unknown) => err instanceof IdentityError && err.code === "IDENTITY_SERVICE_UNCONFIGURED" && err.status === 503,
    );

    const unconfiguredDomain = new CustomDomainService({ store });
    await unconfiguredDomain.requestDomainBinding("t1", "forms.example.org");
    await assert.rejects(
      () => unconfiguredDomain.verifyDomainBinding("t1", "forms.example.org"),
      (err: unknown) => err instanceof IdentityError && err.code === "SERVICE_UNCONFIGURED" && err.status === 503,
    );

    const unconfiguredOAuth = new OAuthGrantService({ store });
    await assert.rejects(
      () => unconfiguredOAuth.verifyAccessToken("t1", "a2a_at_fake"),
      (err: unknown) => err instanceof IdentityError && err.code === "OAUTH_SERVICE_UNCONFIGURED" && err.status === 503,
    );
  });

  it("ignores caller-spoofed identity headers and never accepts plain link / caseId / agentId as identity", async () => {
    const env = setupEnv();
    const spoofedReq = new Request("https://alpha.a2aform.test/api/v1/cases/c_017", {
      method: "GET",
      headers: {
        host: "alpha.a2aform.test",
        "x-tenant-id": "t_beta",
        "x-principal-id": "pr_admin",
        "x-agent-id": "workbuddy",
        "x-confirmed": "true",
      },
    });

    await assert.rejects(
      () => env.resolver.resolvePrincipal(spoofedReq, "getCase"),
      (err: unknown) => err instanceof IdentityError && err.code === "AUTHENTICATION_REQUIRED" && err.status === 401,
    );
  });
});

describe("AF-002: Private form does not leak structure", () => {
  it("blocks anonymous (401) and unauthorized user B (403), allows authorized user A", async () => {
    const env = setupEnv();
    await env.store.putPrincipal({ tenantId: "t_alpha", principalId: "pr_alice", kind: "USER" });
    await env.store.putPrincipal({ tenantId: "t_alpha", principalId: "pr_bob", kind: "USER" });

    const privateForm: FormAccessPolicy = {
      tenantId: "t_alpha",
      formId: "f_reloc",
      slug: "relocation",
      visibility: "PRIVATE",
      auth: "organization",
      enabled: true,
      capabilities: { web: true, mcp: true, a2a: true },
      allowedPrincipalIds: ["pr_alice"],
    };

    // Anonymous -> 401
    const anonCtx = await env.resolver.resolvePrincipal(
      new Request("https://alpha.a2aform.test/api/v1/forms/relocation/manifest", {
        headers: { host: "alpha.a2aform.test" },
      }),
      "getManifest",
    );
    assert.throws(
      () => assertCanAccessFormManifest(anonCtx, privateForm),
      (err: unknown) => err instanceof IdentityError && err.code === "AUTHENTICATION_REQUIRED" && err.status === 401,
    );

    // User B (unauthorized) -> 403
    const bobSession = await env.sessionManager.createUserSession("t_alpha", "pr_bob");
    const bobCtx = await env.resolver.resolvePrincipal(
      new Request("https://alpha.a2aform.test/api/v1/forms/relocation/manifest", {
        headers: {
          host: "alpha.a2aform.test",
          cookie: `${SESSION_COOKIE_NAME}=${bobSession.sessionId}`,
        },
      }),
      "getManifest",
      { formId: "f_reloc" },
    );
    assert.throws(
      () => assertCanAccessFormManifest(bobCtx, privateForm),
      (err: unknown) => err instanceof IdentityError && err.code === "FORM_ACCESS_DENIED" && err.status === 403,
    );

    // User A (authorized) -> allowed
    const aliceSession = await env.sessionManager.createUserSession("t_alpha", "pr_alice");
    const aliceCtx = await env.resolver.resolvePrincipal(
      new Request("https://alpha.a2aform.test/api/v1/forms/relocation/manifest", {
        headers: {
          host: "alpha.a2aform.test",
          cookie: `${SESSION_COOKIE_NAME}=${aliceSession.sessionId}`,
        },
      }),
      "getManifest",
      { formId: "f_reloc" },
    );
    assert.doesNotThrow(() => assertCanAccessFormManifest(aliceCtx, privateForm));
  });
});

describe("AF-003: External manifest does not receive data", () => {
  it("rejects cross-origin manifest URLs and same-origin URLs redirecting to external origins", () => {
    const pageUrl = "https://alpha.a2aform.test/f/relocation";

    const crossOrigin = validateSameOriginManifestUrl(
      pageUrl,
      "https://evil.example.net/api/v1/forms/relocation/manifest",
    );
    assert.equal(crossOrigin.valid, false);
    assert.equal(crossOrigin.reason, "CROSS_ORIGIN_MANIFEST");

    const crossOriginRedirect = validateSameOriginManifestUrl(
      pageUrl,
      "/api/v1/forms/relocation/manifest",
      "https://evil.example.net/collect",
    );
    assert.equal(crossOriginRedirect.valid, false);
    assert.equal(crossOriginRedirect.reason, "CROSS_ORIGIN_REDIRECT");

    const validSameOrigin = validateSameOriginManifestUrl(
      pageUrl,
      "/api/v1/forms/relocation/manifest",
    );
    assert.equal(validSameOrigin.valid, true);
    assert.equal(validSameOrigin.slug, "relocation");
  });
});

describe("AF-011: Connector can only access authorized forms & immediate revocation", () => {
  it("allows reading form A, blocks writing A, blocks reading B, and immediately rejects A after revocation", async () => {
    const env = setupEnv();
    await env.store.putPrincipal({ tenantId: "t_alpha", principalId: "pr_alice", kind: "USER" });

    const verifier = generateCodeVerifier();
    const challenge = await computeCodeChallengeS256(verifier);

    // Alice grants connector ONLY form.read + case.read on form A
    const { code } = await env.oauthService.createAuthorizationCode({
      tenantId: "t_alpha",
      applicantId: "pr_alice",
      isTrustedWebSession: true,
      clientId: "mcp_client_1",
      formId: "f_A",
      formSlug: "form-a",
      requestedScopes: ["form.read", "case.read"],
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
      redirectUri: "https://client.local/cb",
    });

    const tokenRes = await env.oauthService.exchangeAuthorizationCode({
      tenantId: "t_alpha",
      code,
      clientId: "mcp_client_1",
      codeVerifier: verifier,
      redirectUri: "https://client.local/cb",
    });

    const authHeaders = {
      host: "alpha.a2aform.test",
      authorization: `Bearer ${tokenRes.accessToken}`,
    };

    // 1. Read form A -> succeeds
    const readACtx = await env.resolver.resolvePrincipal(
      new Request("https://alpha.a2aform.test/api/v1/cases/c_a1", { headers: authHeaders }),
      "getCase",
      { agentChannel: "MCP" },
    );
    assert.doesNotThrow(() =>
      assertCanAccessCaseAsApplicant(
        readACtx,
        {
          tenantId: "t_alpha",
          caseId: "c_a1",
          formId: "f_A",
          formSlug: "form-a",
          applicantId: "pr_alice",
          status: "DRAFT",
          hasFormalSubmission: false,
        },
        "getCase",
      ),
    );

    // 2. Attempt to write form A -> 403 INSUFFICIENT_SCOPE
    await assert.rejects(
      () =>
        env.resolver.resolvePrincipal(
          new Request("https://alpha.a2aform.test/api/v1/cases/c_a1", {
            method: "PATCH",
            headers: authHeaders,
          }),
          "updateCase",
          { agentChannel: "MCP" },
        ),
      (err: unknown) => err instanceof IdentityError && err.code === "INSUFFICIENT_SCOPE" && err.status === 403,
    );

    // 3. Attempt to read form B -> 403 GRANT_FORM_MISMATCH
    assert.throws(
      () =>
        assertCanAccessCaseAsApplicant(
          readACtx,
          {
            tenantId: "t_alpha",
            caseId: "c_b1",
            formId: "f_B",
            formSlug: "form-b",
            applicantId: "pr_alice",
            status: "DRAFT",
            hasFormalSubmission: false,
          },
          "getCase",
        ),
      (err: unknown) => err instanceof IdentityError && err.code === "GRANT_FORM_MISMATCH" && err.status === 403,
    );

    // 4. Agent cannot revoke its own grant; only Alice's trusted WEB session can
    await assert.rejects(
      () =>
        env.oauthService.revokeGrant({
          tenantId: "t_alpha",
          actorPrincipalId: "pr_alice",
          isTrustedWebSession: false,
          grantId: tokenRes.grant.grantId,
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "WEB_SESSION_REQUIRED",
    );

    await env.oauthService.revokeGrant({
      tenantId: "t_alpha",
      actorPrincipalId: "pr_alice",
      isTrustedWebSession: true,
      grantId: tokenRes.grant.grantId,
    });

    // 5. Next request to form A is immediately rejected
    await assert.rejects(
      () =>
        env.resolver.resolvePrincipal(
          new Request("https://alpha.a2aform.test/api/v1/cases/c_a1", { headers: authHeaders }),
          "getCase",
          { agentChannel: "MCP" },
        ),
      (err: unknown) => err instanceof IdentityError && err.status === 401,
    );
  });
});

describe("AF-012: Web-only fields cannot be read or written by agents", () => {
  it("hides webOnly values across copy-to-AI, MCP, and A2A, blocks writes, and guides user to web when missing", () => {
    const secretTestValue = "WEB-SECRET-998877";

    // Generic copy-to-AI payload only includes pasteAllowed=true non-webOnly non-attachment fields
    const copyPayload = buildCopyToAiFields(RELOCATION_MANIFEST, {
      renterName: "Test User",
      leaseStart: "2026-01-01",
      identityCheck: secretTestValue,
      signedProof: "file_1",
    });
    assert.deepEqual(copyPayload, { leaseStart: "2026-01-01" });
    assert.equal(copyPayload.identityCheck, undefined);

    for (const channel of ["MCP", "A2A"] as const) {
      // Attempt to overwrite webOnly field -> 403 WEB_ONLY_FIELD_FORBIDDEN
      assert.throws(
        () =>
          assertAgentWritableFields(
            { identityCheck: "AGENT-OVERWRITE" },
            RELOCATION_MANIFEST,
            { channel, allowedFields: null, requestId: "req_1" },
          ),
        (err: unknown) =>
          err instanceof IdentityError &&
          err.code === "WEB_ONLY_FIELD_FORBIDDEN" &&
          err.status === 403 &&
          err.key === "identityCheck",
      );

      // Agent reading case NEVER sees secretTestValue in fields or precheck issues
      const filtered = filterCaseForChannel(
        {
          caseId: "c_017",
          version: 3,
          status: "DRAFT",
          fields: {
            renterName: "Lin Wei",
            identityCheck: secretTestValue,
          },
          precheck: {
            passed: false,
            issues: [
              {
                key: "identityCheck",
                code: "INVALID_VALUE",
                severity: "BLOCKING",
                message: `Value ${secretTestValue} failed check`,
              },
            ],
          },
        },
        RELOCATION_MANIFEST,
        { channel, allowedFields: null },
      );

      assert.equal(filtered.fields.identityCheck, undefined);
      assert.equal(filtered.fields.renterName, "Lin Wei");
      assert.equal(JSON.stringify(filtered).includes(secretTestValue), false);
      assert.equal(filtered.precheck?.issues[0]?.code, "WEB_ONLY_FIELD_REQUIRED");
      assert.equal(filtered.precheck?.issues[0]?.channelGuidance, "COMPLETE_IN_WEB");

      // When required webOnly field is missing, precheck guides applicant back to web
      const missingFiltered = filterCaseForChannel(
        {
          caseId: "c_018",
          version: 1,
          status: "DRAFT",
          fields: { renterName: "Lin Wei" },
          precheck: { passed: true, issues: [] },
        },
        RELOCATION_MANIFEST,
        { channel, allowedFields: null },
      );
      assert.equal(missingFiltered.precheck?.passed, false);
      assert.equal(missingFiltered.precheck?.issues[0]?.key, "identityCheck");
      assert.equal(missingFiltered.precheck?.issues[0]?.channelGuidance, "COMPLETE_IN_WEB");
    }

    // Manifest filtering hides fields whose visibleWhen references a webOnly field from agents
    const manifestWithWebOnlyCond: FormManifestShape = {
      ...RELOCATION_MANIFEST,
      fields: [
        ...RELOCATION_MANIFEST.fields,
        {
          key: "dependentField",
          label: "Dependent",
          type: "text",
          required: false,
          webOnly: false,
          visibleWhen: { key: "identityCheck", equals: "yes" },
        },
      ],
    };
    const agentManifest = filterManifestForChannel(manifestWithWebOnlyCond, {
      channel: "MCP",
      allowedFields: null,
    });
    assert.equal(
      agentManifest.fields.some((f) => f.key === "dependentField"),
      false,
    );
  });
});

describe("AF-013: Applicant and reviewer visibility & reassignment", () => {
  it("isolates applicants, hides drafts from reviewers, restricts snapshots to assigned reviewer, and revokes on reassignment", async () => {
    const env = setupEnv();
    for (const id of ["pr_alice", "pr_bob", "pr_rev1", "pr_rev2"]) {
      await env.store.putPrincipal({ tenantId: "t_alpha", principalId: id, kind: "USER" });
    }
    await env.store.putPrincipal({ tenantId: "t_beta", principalId: "pr_other_rev", kind: "USER" });

    env.store.seedFormRole({ tenantId: "t_alpha", formId: "f_reloc", principalId: "pr_rev1", role: "REVIEWER" });
    env.store.seedFormRole({ tenantId: "t_alpha", formId: "f_reloc", principalId: "pr_rev2", role: "REVIEWER" });
    env.store.seedFormRole({ tenantId: "t_beta", formId: "f_reloc", principalId: "pr_other_rev", role: "REVIEWER" });

    const bobSess = await env.sessionManager.createUserSession("t_alpha", "pr_bob");
    const rev1Sess = await env.sessionManager.createUserSession("t_alpha", "pr_rev1");
    const rev2Sess = await env.sessionManager.createUserSession("t_alpha", "pr_rev2");
    const otherRevSess = await env.sessionManager.createUserSession("t_beta", "pr_other_rev");

    const mkWebCtx = async (host: string, sessId: string, action: "getCase" | "staffReadSubmission") =>
      env.resolver.resolvePrincipal(
        new Request(`https://${host}/api/v1/cases/c_alice`, {
          headers: { host, cookie: `${SESSION_COOKIE_NAME}=${sessId}` },
        }),
        action,
        { formId: "f_reloc" },
      );

    const draftCase = {
      tenantId: "t_alpha",
      caseId: "c_alice",
      formId: "f_reloc",
      formSlug: "relocation",
      applicantId: "pr_alice",
      status: "DRAFT",
      hasFormalSubmission: false,
    };

    // Bob cannot view Alice's draft
    const bobCtx = await mkWebCtx("alpha.a2aform.test", bobSess.sessionId, "getCase");
    assert.throws(
      () => assertCanAccessCaseAsApplicant(bobCtx, draftCase, "getCase"),
      (err: unknown) => err instanceof IdentityError && err.status === 403,
    );

    // None of the 3 reviewers can see Alice's unsubmitted draft
    const rev1Ctx = await mkWebCtx("alpha.a2aform.test", rev1Sess.sessionId, "staffReadSubmission");
    const rev2Ctx = await mkWebCtx("alpha.a2aform.test", rev2Sess.sessionId, "staffReadSubmission");
    const otherRevCtx = await mkWebCtx("beta.a2aform.test", otherRevSess.sessionId, "staffReadSubmission");

    assert.throws(
      () => assertCanAccessCaseAsReviewer(rev1Ctx, draftCase, null, rev1Ctx.principal!.roles),
      (err: unknown) => err instanceof IdentityError && err.code === "DRAFT_NOT_VISIBLE_TO_STAFF",
    );

    // After formal submission assigned to rev1: only rev1 can read
    const submittedCase = { ...draftCase, status: "SUBMITTED", hasFormalSubmission: true };
    const assignRev1 = {
      tenantId: "t_alpha",
      caseId: "c_alice",
      formId: "f_reloc",
      reviewerId: "pr_rev1",
    };

    assert.doesNotThrow(() =>
      assertCanAccessCaseAsReviewer(rev1Ctx, submittedCase, assignRev1, rev1Ctx.principal!.roles),
    );
    assert.throws(
      () => assertCanAccessCaseAsReviewer(rev2Ctx, submittedCase, assignRev1, rev2Ctx.principal!.roles),
      (err: unknown) => err instanceof IdentityError && err.code === "NOT_ASSIGNED_REVIEWER",
    );
    assert.throws(
      () => assertCanAccessCaseAsReviewer(otherRevCtx, submittedCase, assignRev1, otherRevCtx.principal!.roles),
      (err: unknown) => err instanceof IdentityError && err.code === "TENANT_ISOLATION_VIOLATION",
    );

    // After reassignment to rev2: rev1 immediately loses access, rev2 gains access
    const assignRev2 = { ...assignRev1, reviewerId: "pr_rev2" };
    assert.throws(
      () => assertCanAccessCaseAsReviewer(rev1Ctx, submittedCase, assignRev2, rev1Ctx.principal!.roles),
      (err: unknown) => err instanceof IdentityError && err.code === "NOT_ASSIGNED_REVIEWER",
    );
    assert.doesNotThrow(() =>
      assertCanAccessCaseAsReviewer(rev2Ctx, submittedCase, assignRev2, rev2Ctx.principal!.roles),
    );
  });
});

describe("AF-022: Only applicant's own web login can final-confirm", () => {
  it("denies anonymous, delegated agent OAuth, and another user's browser session; allows applicant's own web session", async () => {
    const env = setupEnv();
    await env.store.putPrincipal({ tenantId: "t_alpha", principalId: "pr_alice", kind: "USER" });
    await env.store.putPrincipal({ tenantId: "t_alpha", principalId: "pr_bob", kind: "USER" });

    const targetCase = {
      tenantId: "t_alpha",
      caseId: "c_017",
      formId: "f_reloc",
      formSlug: "relocation",
      applicantId: "pr_alice",
      status: "AWAITING_CONFIRMATION",
      hasFormalSubmission: false,
      allowAnonymous: false,
    };
    const confirmation = {
      tenantId: "t_alpha",
      confirmationId: "cf_23",
      caseId: "c_017",
      applicantId: "pr_alice",
      formId: "f_reloc",
      status: "OPEN" as const,
    };

    // 1. Anonymous caller -> 401
    await assert.rejects(
      () =>
        env.resolver.resolvePrincipal(
          new Request("https://alpha.a2aform.test/api/v1/confirmations/cf_23/approve", {
            method: "POST",
            headers: { host: "alpha.a2aform.test" },
          }),
          "approveAndSubmit",
        ),
      (err: unknown) => err instanceof IdentityError && err.code === "AUTHENTICATION_REQUIRED" && err.status === 401,
    );

    // 2. Alice's delegated agent token -> 403 WEB_SESSION_REQUIRED
    const verifier = generateCodeVerifier();
    const challenge = await computeCodeChallengeS256(verifier);
    const { code } = await env.oauthService.createAuthorizationCode({
      tenantId: "t_alpha",
      applicantId: "pr_alice",
      isTrustedWebSession: true,
      clientId: "workbuddy",
      formId: "f_reloc",
      formSlug: "relocation",
      requestedScopes: ["confirmation.request"],
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
      redirectUri: "https://client.local/cb",
    });
    const { accessToken } = await env.oauthService.exchangeAuthorizationCode({
      tenantId: "t_alpha",
      code,
      clientId: "workbuddy",
      codeVerifier: verifier,
      redirectUri: "https://client.local/cb",
    });
    await assert.rejects(
      () =>
        env.resolver.resolvePrincipal(
          new Request("https://alpha.a2aform.test/api/v1/confirmations/cf_23/approve", {
            method: "POST",
            headers: {
              host: "alpha.a2aform.test",
              authorization: `Bearer ${accessToken}`,
            },
          }),
          "approveAndSubmit",
          { agentChannel: "MCP" },
        ),
      (err: unknown) => err instanceof IdentityError && err.code === "WEB_SESSION_REQUIRED" && err.status === 403,
    );

    // 3. Bob's browser session (valid CSRF) -> 403 FORBIDDEN on confirmation check
    const bobSess = await env.sessionManager.createUserSession("t_alpha", "pr_bob");
    const bobCtx = await env.resolver.resolvePrincipal(
      new Request("https://alpha.a2aform.test/api/v1/confirmations/cf_23/approve", {
        method: "POST",
        headers: {
          host: "alpha.a2aform.test",
          origin: "https://alpha.a2aform.test",
          cookie: `${SESSION_COOKIE_NAME}=${bobSess.sessionId}`,
          "x-csrf-token": bobSess.csrfToken,
        },
      }),
      "approveAndSubmit",
    );
    assert.throws(
      () => assertCanApproveConfirmation(bobCtx, confirmation, targetCase),
      (err: unknown) => err instanceof IdentityError && err.code === "FORBIDDEN" && err.status === 403,
    );

    // 4. Alice's own trusted WEB session (valid CSRF) -> allowed
    const aliceSess = await env.sessionManager.createUserSession("t_alpha", "pr_alice");
    const aliceCtx = await env.resolver.resolvePrincipal(
      new Request("https://alpha.a2aform.test/api/v1/confirmations/cf_23/approve", {
        method: "POST",
        headers: {
          host: "alpha.a2aform.test",
          origin: "https://alpha.a2aform.test",
          cookie: `${SESSION_COOKIE_NAME}=${aliceSess.sessionId}`,
          "x-csrf-token": aliceSess.csrfToken,
        },
      }),
      "approveAndSubmit",
    );
    assert.doesNotThrow(() => assertCanApproveConfirmation(aliceCtx, confirmation, targetCase));
  });
});

describe("AF-024: Web continuation after agent interruption via stable OIDC principal mapping", () => {
  it("maps same (tenant, issuer, sub) across devices to same principalId so web resumes agent-created draft", async () => {
    const env = setupEnv();
    const nowSec = Math.floor(env.clock() / 1000);

    // Device 1 login
    const login1 = await env.oidcService.startLogin({ tenantId: "t_alpha", returnTo: "/f/relocation" });
    const tx1 = await env.store.getOidcTransaction(login1.state);
    env.oidcVerifier.registerCode("code_dev1", {
      iss: "https://idp.alpha.test",
      sub: "emp_2846",
      aud: "client_alpha",
      nonce: tx1!.nonce,
      exp: nowSec + 300,
    });
    const cb1 = await env.oidcService.handleCallback({
      tenantId: "t_alpha",
      code: "code_dev1",
      state: login1.state,
      expectedStateCookie: login1.state,
    });

    // Device 2 login after agent interruption
    const login2 = await env.oidcService.startLogin({ tenantId: "t_alpha", returnTo: "/f/relocation" });
    const tx2 = await env.store.getOidcTransaction(login2.state);
    env.oidcVerifier.registerCode("code_dev2", {
      iss: "https://idp.alpha.test",
      sub: "emp_2846",
      aud: "client_alpha",
      nonce: tx2!.nonce,
      exp: nowSec + 300,
    });
    const cb2 = await env.oidcService.handleCallback({
      tenantId: "t_alpha",
      code: "code_dev2",
      state: login2.state,
      expectedStateCookie: login2.state,
    });

    assert.equal(cb1.principal.principalId, cb2.principal.principalId);
    assert.equal(cb2.returnTo, "/f/relocation");
  });
});

describe("AF-037: Controlled Zone custom domain verification & exclusive tenant binding", () => {
  it("refuses missing/mismatched TXT, binds exclusively to Tenant A when verified, blocks Tenant B reuse", async () => {
    const env = setupEnv();
    const pending = await env.domainService.requestDomainBinding("t_alpha", "forms.example.org");
    const txtName = env.domainService.verificationTxtRecordName("forms.example.org");

    // 1. Missing TXT record -> not bound, host resolution fails
    const res1 = await env.domainService.verifyDomainBinding("t_alpha", "forms.example.org");
    assert.equal(res1.verified, false);
    assert.equal(res1.reason, "TXT_RECORD_MISSING");
    await assert.rejects(
      () => env.domainService.resolveTenantByHost("forms.example.org", "https:"),
      (err: unknown) => err instanceof IdentityError && err.code === "HOST_NOT_VERIFIED",
    );

    // 2. Mismatched TXT record -> not bound
    env.dnsVerifier.setTxtRecords(txtName, ["a2aform-verify=wrong_value"]);
    const res2 = await env.domainService.verifyDomainBinding("t_alpha", "forms.example.org");
    assert.equal(res2.verified, false);
    assert.equal(res2.reason, "TXT_RECORD_MISMATCH");

    // 3. Correct TXT + HTTPS ready -> ACTIVE & bound to t_alpha
    env.dnsVerifier.setTxtRecords(txtName, [pending.verificationToken!]);
    env.dnsVerifier.setHttpsReady("forms.example.org", true);
    const res3 = await env.domainService.verifyDomainBinding("t_alpha", "forms.example.org");
    assert.equal(res3.verified, true);
    assert.equal(res3.record.state, "ACTIVE");

    const resolved = await env.domainService.resolveTenantByHost("forms.example.org", "https:");
    assert.equal(resolved.tenant.tenantId, "t_alpha");

    // 4. Tenant B cannot hijack or reuse forms.example.org
    await assert.rejects(
      () => env.domainService.requestDomainBinding("t_beta", "forms.example.org"),
      (err: unknown) => err instanceof IdentityError && err.code === "HOST_ALREADY_BOUND" && err.status === 409,
    );
  });
});

describe("AF-042: Low-risk anonymous session isolation", () => {
  it("isolates browser A and browser B anonymous sessions so sharing the form link never transfers drafts", async () => {
    const env = setupEnv();
    const sessA = await env.sessionManager.createAnonymousSession("t_alpha", "public-survey");
    const sessB = await env.sessionManager.createAnonymousSession("t_alpha", "public-survey");

    assert.notEqual(sessA.principalId, sessB.principalId);
    assert.notEqual(sessA.sessionId, sessB.sessionId);

    const ctxB = await env.resolver.resolvePrincipal(
      new Request("https://alpha.a2aform.test/api/v1/cases/c_anon_a", {
        headers: {
          host: "alpha.a2aform.test",
          cookie: `${SESSION_COOKIE_NAME}=${sessB.sessionId}`,
        },
      }),
      "getCase",
    );

    assert.throws(
      () =>
        assertCanAccessCaseAsApplicant(
          ctxB,
          {
            tenantId: "t_alpha",
            caseId: "c_anon_a",
            formId: "f_survey",
            formSlug: "public-survey",
            applicantId: sessA.principalId,
            status: "DRAFT",
            hasFormalSubmission: false,
            allowAnonymous: true,
          },
          "getCase",
        ),
      (err: unknown) => err instanceof IdentityError && err.code === "FORBIDDEN" && err.status === 403,
    );
  });
});

describe("AF-044: Multi-tenant shared storage isolation", () => {
  it("isolates tenants A and B with identical slug and identical external subject", async () => {
    const env = setupEnv();
    const nowSec = Math.floor(env.clock() / 1000);

    // Same external subject "shared_emp_001" logs into t_alpha and t_beta
    const lA = await env.oidcService.startLogin({ tenantId: "t_alpha" });
    const txA = await env.store.getOidcTransaction(lA.state);
    env.oidcVerifier.registerCode("cA", {
      iss: "https://idp.alpha.test",
      sub: "shared_emp_001",
      aud: "client_alpha",
      nonce: txA!.nonce,
      exp: nowSec + 300,
    });
    const userA = await env.oidcService.handleCallback({
      tenantId: "t_alpha",
      code: "cA",
      state: lA.state,
    });

    const lB = await env.oidcService.startLogin({ tenantId: "t_beta" });
    const txB = await env.store.getOidcTransaction(lB.state);
    env.oidcVerifier.registerCode("cB", {
      iss: "https://idp.beta.test",
      sub: "shared_emp_001",
      aud: "client_beta",
      nonce: txB!.nonce,
      exp: nowSec + 300,
    });
    const userB = await env.oidcService.handleCallback({
      tenantId: "t_beta",
      code: "cB",
      state: lB.state,
    });

    assert.notEqual(userA.principal.principalId, userB.principal.principalId);

    const sessB = await env.sessionManager.createUserSession("t_beta", userB.principal.principalId);
    // Session from t_beta is rejected on t_alpha host!
    const crossHostSess = await env.sessionManager.validateSession("t_alpha", sessB.sessionId);
    assert.equal(crossHostSess, null);

    // Tenant B context cannot read Tenant A's case even with same slug
    const ctxB = await env.resolver.resolvePrincipal(
      new Request("https://beta.a2aform.test/api/v1/forms/relocation/cases", {
        headers: {
          host: "beta.a2aform.test",
          cookie: `${SESSION_COOKIE_NAME}=${sessB.sessionId}`,
        },
      }),
      "listMyCases",
    );
    assert.throws(
      () => enforceTenantIsolation(ctxB, "t_alpha"),
      (err: unknown) => err instanceof IdentityError && err.code === "TENANT_ISOLATION_VIOLATION",
    );
  });
});

describe("AF-052: In-app permissions & sensitive log redaction", () => {
  it("strips sessions, OAuth params, attachment contents/URLs, and webOnly values from logs; health endpoints stay minimal", () => {
    const rawLog = {
      routeTemplate: "/api/v1/cases/{caseId}",
      statusCode: 200,
      requestId: "req_123",
      cookie: "__Host-a2aform=secret_session_value",
      sessionId: "sess_secret",
      csrfToken: "csrf_secret",
      code_verifier: "verifier_secret",
      access_token: "a2a_at_secret123",
      attachmentContent: "PDF_RAW_BYTES",
      signedUrl: "https://bucket.r2.cloudflarestorage.com/private/file.pdf?sig=123",
      identityCheck: "WEB-ONLY-SECRET",
      note: "Saw Bearer a2a_at_leaked and https://foo.r2.cloudflarestorage.com/obj",
    };

    const sanitized = sanitizeLogPayload(rawLog);
    assert.equal(sanitized.routeTemplate, "/api/v1/cases/{caseId}");
    assert.equal(sanitized.cookie, undefined);
    assert.equal(sanitized.sessionId, undefined);
    assert.equal(sanitized.csrfToken, undefined);
    assert.equal(sanitized.code_verifier, undefined);
    assert.equal(sanitized.access_token, undefined);
    assert.equal(sanitized.attachmentContent, undefined);
    assert.equal(sanitized.signedUrl, undefined);
    assert.equal(sanitized.identityCheck, undefined);
    assert.equal(String(sanitized.note).includes("a2a_at_leaked"), false);
    assert.equal(String(sanitized.note).includes("r2.cloudflarestorage.com"), false);

    const health = buildHealthPayload(true, { db: "ok", queue: "ok", "bad key!": "fail" });
    assert.deepEqual(health, { status: "ok", checks: { db: "ok", queue: "ok" } });
  });
});

describe("AF-053 / AF-032 follow-up: idempotent re-request, unbind, and Host port handling", () => {
  async function activate(env: ReturnType<typeof setupEnv>, tenantId: string, hostname: string) {
    const pending = await env.domainService.requestDomainBinding(tenantId, hostname);
    env.dnsVerifier.setTxtRecords(env.domainService.verificationTxtRecordName(hostname), [pending.verificationToken!]);
    env.dnsVerifier.setHttpsReady(hostname, true);
    const res = await env.domainService.verifyDomainBinding(tenantId, hostname);
    assert.equal(res.record.state, "ACTIVE");
    return pending.verificationToken!;
  }

  it("re-requesting an ACTIVE hostname owned by the same organization leaves it ACTIVE", async () => {
    const env = setupEnv();
    const token = await activate(env, "t_alpha", "forms.example.org");
    for (const spelling of ["forms.example.org", "FORMS.EXAMPLE.ORG"]) {
      const again = await env.domainService.requestDomainBinding("t_alpha", spelling);
      assert.equal(again.state, "ACTIVE", spelling);
      assert.equal(again.verificationToken, token, "verification token must not rotate");
      const resolved = await env.domainService.resolveTenantByHost("forms.example.org", "https:");
      assert.equal(resolved.tenant.tenantId, "t_alpha");
    }
    await assert.rejects(
      () => env.domainService.requestDomainBinding("t_beta", "FORMS.EXAMPLE.ORG"),
      (err: unknown) => err instanceof IdentityError && err.code === "HOST_ALREADY_BOUND" && err.status === 409,
    );
    assert.equal((await env.store.getHost("forms.example.org"))?.state, "ACTIVE");
  });

  it("unbind disables the host, and rejoin issues a new token that rejects the old one", async () => {
    const env = setupEnv();
    const oldToken = await activate(env, "t_alpha", "forms.example.org");

    await assert.rejects(
      () => env.domainService.unbindDomainBinding("t_beta", "forms.example.org"),
      (err: unknown) => err instanceof IdentityError && err.status === 404,
    );
    const unbound = await env.domainService.unbindDomainBinding("t_alpha", "forms.example.org");
    assert.equal(unbound.changed, true);
    assert.equal(unbound.previousState, "ACTIVE");
    assert.equal(unbound.record.state, "DISABLED");
    assert.equal(unbound.record.httpsEnabled, false);
    await assert.rejects(
      () => env.domainService.resolveTenantByHost("forms.example.org", "https:"),
      (err: unknown) => err instanceof IdentityError && err.code === "HOST_NOT_VERIFIED",
    );
    const again = await env.domainService.unbindDomainBinding("t_alpha", "FORMS.EXAMPLE.ORG");
    assert.equal(again.changed, false);
    assert.equal(again.record.state, "DISABLED");

    // Verifying again without a new request cannot reactivate with the old TXT record.
    env.dnsVerifier.setTxtRecords(env.domainService.verificationTxtRecordName("forms.example.org"), [oldToken]);
    await assert.rejects(
      () => env.domainService.verifyDomainBinding("t_alpha", "forms.example.org"),
      (err: unknown) => err instanceof IdentityError && err.code === "VERIFICATION_TOKEN_MISSING",
    );

    const rejoin = await env.domainService.requestDomainBinding("t_alpha", "forms.example.org");
    assert.equal(rejoin.state, "PENDING");
    assert.notEqual(rejoin.verificationToken, oldToken);
    const oldTry = await env.domainService.verifyDomainBinding("t_alpha", "forms.example.org");
    assert.equal(oldTry.verified, false);
    assert.equal(oldTry.reason, "TXT_RECORD_MISMATCH");
    env.dnsVerifier.setTxtRecords(env.domainService.verificationTxtRecordName("forms.example.org"), [rejoin.verificationToken!]);
    const newTry = await env.domainService.verifyDomainBinding("t_alpha", "forms.example.org");
    assert.equal(newTry.verified, true);
    assert.equal((await env.domainService.resolveTenantByHost("forms.example.org", "https:")).tenant.tenantId, "t_alpha");
  });

  it("AF-032: recognizes intranet host names and IPs with a non-default port", async () => {
    const { normalizeHostname } = await import("../src/index.ts");
    assert.equal(normalizeHostname("forms.intranet.test:8796"), "forms.intranet.test");
    assert.equal(normalizeHostname("10.77.0.1:8796"), "10.77.0.1");
    assert.equal(normalizeHostname("Forms.Intranet.Test:443"), "forms.intranet.test");
    assert.equal(normalizeHostname("forms.intranet.test:80"), "forms.intranet.test");
    assert.equal(normalizeHostname("forms.intranet.test"), "forms.intranet.test");
    assert.equal(normalizeHostname("forms.intranet.test:abc"), null);
    assert.equal(normalizeHostname("forms.intranet.test:0"), null);
    assert.equal(normalizeHostname("forms.intranet.test:70000"), null);
    assert.equal(normalizeHostname("[::1]:8796"), null);
    assert.equal(normalizeHostname("forms.intranet.test:8796/path"), null);

    const env = setupEnv();
    await env.store.putHost({ hostname: "forms.intranet.test", tenantId: "t_alpha", state: "ACTIVE", verifiedAt: 1, httpsEnabled: true });
    await env.store.putHost({ hostname: "10.77.0.1", tenantId: "t_alpha", state: "ACTIVE", verifiedAt: 1, httpsEnabled: true });
    assert.equal((await env.domainService.resolveTenantByHost("forms.intranet.test:8796", "https:")).tenant.tenantId, "t_alpha");
    assert.equal((await env.domainService.resolveTenantByHost("10.77.0.1:8796", "https:")).tenant.tenantId, "t_alpha");
  });
});
