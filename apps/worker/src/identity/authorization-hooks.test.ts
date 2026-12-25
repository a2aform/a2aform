import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  A2AIdProofVerifier,
  AuthProviderRegistry,
  AuthorizationEngine,
  ConfirmationChallengeService,
  ContributionTokenService,
  ControlledWebAuthnTestAuthenticator,
  CustomDomainService,
  DelegationService,
  IdentityError,
  InMemoryA2AKeyRegistry,
  InMemoryIdentityStore,
  InMemoryMagicLinkTransport,
  InMemoryMultiOrgDirectory,
  LocalDevIdentityProvider,
  MagicLinkAuthService,
  MockOidcTokenVerifier,
  OAuthGrantService,
  OidcAuthService,
  OrganizationContextSwitcher,
  PasskeyWebAuthnService,
  PrincipalResolver,
  SESSION_COOKIE_NAME,
  SessionManager,
  TenantScopedCache,
  generateA2AKeyPair,
  signA2AIdProof,
  type SubmissionSnapshotForConfirmation,
  type TemplateLicense,
} from "../../../../packages/adapters/identity/src/index.ts";
import {
  createAgentDelegationGuard,
  createCatalogAuthorizationGuard,
  handleExtendedIdentityRoutes,
  type ExtendedIdentityWorkerDeps,
} from "./index.ts";

const PUBLIC_APACHE: TemplateLicense = {
  spdxId: "Apache-2.0",
  attribution: "A2A Form Community",
  reusePolicy: "blank_redistributable",
  indexAllowed: true,
  redistributeOriginalAllowed: true,
  templateReuseAllowed: true,
  derivativeAllowed: true,
  translationAllowed: true,
  officialIntakeAuthorized: false,
};

const INDEX_ONLY: TemplateLicense = {
  reusePolicy: "index_only",
  indexAllowed: true,
  redistributeOriginalAllowed: false,
  templateReuseAllowed: false,
  derivativeAllowed: false,
  translationAllowed: false,
  officialIntakeAuthorized: false,
};

async function makeExtendedDeps(overrides: Partial<ExtendedIdentityWorkerDeps> = {}) {
  const now = Date.UTC(2026, 11, 25, 15, 0, 0);
  const clock = () => now;
  const store = new InMemoryIdentityStore();

  store.seedTenant({ tenantId: "t_alpha", displayName: "Alpha Org", enabled: true, policy: { allowAnonymousForms: true } });
  store.seedTenant({ tenantId: "t_beta", displayName: "Beta Org", enabled: true, policy: { allowAnonymousForms: false } });
  store.seedHost({ hostname: "alpha.a2aform.test", tenantId: "t_alpha", state: "ACTIVE", verifiedAt: now - 1000, httpsEnabled: true });
  store.seedHost({ hostname: "beta.a2aform.test", tenantId: "t_beta", state: "ACTIVE", verifiedAt: now - 1000, httpsEnabled: true });
  store.seedHost({ hostname: "localhost", tenantId: "t_alpha", state: "ACTIVE", verifiedAt: now - 1000, httpsEnabled: true });

  await store.putPrincipal({ tenantId: "t_alpha", principalId: "usr_alice", kind: "USER" });
  await store.putPrincipal({ tenantId: "t_alpha", principalId: "usr_mod", kind: "USER" });

  const domainService = new CustomDomainService({ store, clock, allowInsecureLocalhost: true });
  const oidcService = new OidcAuthService({ store, verifier: new MockOidcTokenVerifier(), clock });
  const sessionManager = new SessionManager({ store, clock });
  const oauthService = new OAuthGrantService({ store, enabled: true, clock });
  const resolver = new PrincipalResolver({ store, domainService, sessionManager, oauthService });

  const directory = new InMemoryMultiOrgDirectory();
  await directory.putUser({
    kind: "USER",
    userId: "usr_alice",
    displayLabel: "Alice",
    actorSubtypes: ["enterprise_admin", "enterprise_employee"],
    externalBindings: [],
    createdAt: new Date(now).toISOString(),
  });
  await directory.putTenantIdentity({
    kind: "TENANT",
    tenantId: "t_alpha",
    organizationId: "org_alpha",
    displayName: "Alpha Org",
    deploymentMode: "saas",
    verifiedHosts: ["alpha.a2aform.test"],
    isolationNamespace: "ns_a",
    enabled: true,
    allowAnonymousLowRiskForms: true,
    allowedOidcIssuers: [],
  });
  await directory.putTenantIdentity({
    kind: "TENANT",
    tenantId: "t_beta",
    organizationId: "org_beta",
    displayName: "Beta Org",
    deploymentMode: "saas",
    verifiedHosts: ["beta.a2aform.test"],
    isolationNamespace: "ns_b",
    enabled: true,
    allowAnonymousLowRiskForms: false,
    allowedOidcIssuers: [],
  });
  await directory.putOrganization({
    kind: "ORGANIZATION",
    organizationId: "org_alpha",
    tenantId: "t_alpha",
    displayName: "Alpha Org",
    actorSubtype: "intake_organization",
    verifiedDomains: ["alpha.a2aform.test"],
    officialIntakeEnabled: true,
    createdAt: new Date(now).toISOString(),
  });
  await directory.putOrganization({
    kind: "ORGANIZATION",
    organizationId: "org_beta",
    tenantId: "t_beta",
    displayName: "Beta Org",
    actorSubtype: "intake_organization",
    verifiedDomains: ["beta.a2aform.test"],
    officialIntakeEnabled: true,
    createdAt: new Date(now).toISOString(),
  });
  await directory.putMembership({
    membershipId: "mem_a",
    userId: "usr_alice",
    organizationId: "org_alpha",
    tenantId: "t_alpha",
    roles: ["TENANT_ADMIN", "APPLICANT"],
    actorSubtypes: ["enterprise_admin"],
    status: "ACTIVE",
    grantedAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  });
  await directory.putMembership({
    membershipId: "mem_b",
    userId: "usr_alice",
    organizationId: "org_beta",
    tenantId: "t_beta",
    roles: ["APPLICANT"],
    actorSubtypes: ["enterprise_employee"],
    status: "ACTIVE",
    grantedAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  });

  const tenantCache = new TenantScopedCache({ clock });
  const orgSwitcher = new OrganizationContextSwitcher({
    directory,
    clock,
    onInvalidateCache: (t, u) => tenantCache.invalidatePrincipal(t, u),
  });
  const delegationService = new DelegationService({ clock });
  const confirmationService = new ConfirmationChallengeService({ clock });
  const contributionTokenService = new ContributionTokenService({ clock });
  const a2aRegistry = new InMemoryA2AKeyRegistry();
  const a2aProofVerifier = new A2AIdProofVerifier({ resolver: a2aRegistry, clock });
  const passkeyService = new PasskeyWebAuthnService({ clock });
  const magicLinkTransport = new InMemoryMagicLinkTransport();
  const magicLinkService = new MagicLinkAuthService({ store, transport: magicLinkTransport, clock });
  const localDevProvider = new LocalDevIdentityProvider();
  localDevProvider.seedAccount({
    tenantId: "t_alpha",
    username: "dev_alice",
    principalId: "usr_alice",
    roles: ["APPLICANT"],
  });
  const providerRegistry = new AuthProviderRegistry({
    oidcService,
    oauthService,
    passkey: passkeyService,
    magicLink: magicLinkService,
    localDev: localDevProvider,
  });

  const deps: ExtendedIdentityWorkerDeps = {
    store,
    domainService,
    oidcService,
    sessionManager,
    oauthService,
    resolver,
    appEnv: "production",
    allowLocalDevLogin: false,
    authEngine: new AuthorizationEngine({ clock }),
    orgSwitcher,
    delegationService,
    confirmationService,
    contributionTokenService,
    a2aProofVerifier,
    passkeyService,
    magicLinkService,
    localDevProvider,
    providerRegistry,
    tenantCache,
    resolveUserRoles: async (_tenant, principalId) =>
      principalId === "usr_mod" ? ["PLATFORM_MODERATOR"] : ["TENANT_ADMIN", "APPLICANT"],
    ...overrides,
  };

  return { deps, a2aRegistry, magicLinkTransport, now };
}

describe("Worker Extended Identity Routes & Authorization Guards", () => {
  it("hard-blocks /auth/local-dev/login in production/staging/non-loopback and allows strictly APP_ENV=local + loopback", async () => {
    // 1. Production + loopback -> 403 LOCAL_DEV_IDENTITY_FORBIDDEN (localized in zh-CN)
    const { deps: prodDeps } = await makeExtendedDeps({ appEnv: "production", allowLocalDevLogin: true });
    const prodRes = await handleExtendedIdentityRoutes(
      new Request("http://localhost:8787/auth/local-dev/login", {
        method: "POST",
        headers: { host: "localhost:8787", "content-type": "application/json", "accept-language": "zh-CN" },
        body: JSON.stringify({ username: "dev_alice" }),
      }),
      prodDeps,
    );
    assert.equal(prodRes?.status, 403);
    const prodBody = (await prodRes!.json()) as { code: string };
    assert.equal(prodBody.code, "LOCAL_DEV_IDENTITY_FORBIDDEN");

    // 2. APP_ENV=local + non-loopback host -> 403 LOCAL_DEV_IDENTITY_FORBIDDEN
    const { deps: localDeps } = await makeExtendedDeps({ appEnv: "local", allowLocalDevLogin: true });
    const nonLoopback = await handleExtendedIdentityRoutes(
      new Request("https://alpha.a2aform.test/auth/local-dev/login", {
        method: "POST",
        headers: { host: "alpha.a2aform.test", "content-type": "application/json" },
        body: JSON.stringify({ username: "dev_alice" }),
      }),
      localDeps,
    );
    assert.equal(nonLoopback?.status, 403);

    // 3. APP_ENV=local + localhost -> 200 OK
    const okRes = await handleExtendedIdentityRoutes(
      new Request("http://localhost:8787/auth/local-dev/login", {
        method: "POST",
        headers: { host: "localhost:8787", "content-type": "application/json" },
        body: JSON.stringify({ username: "dev_alice" }),
      }),
      localDeps,
    );
    assert.equal(okRes?.status, 200);
    const okJson = (await okRes!.json()) as { providerKind: string; principalId: string };
    assert.equal(okJson.providerKind, "controlled_test_double");
    assert.equal(okJson.principalId, "usr_alice");
  });

  it("handles Passkey WebAuthn, Magic Link test double, and multi-org session switching with CSRF + cache invalidation", async () => {
    const { deps, magicLinkTransport } = await makeExtendedDeps();

    // Passkey WebAuthn challenge + verify
    const auth = await ControlledWebAuthnTestAuthenticator.create("alpha.a2aform.test", "cred_1");
    deps.passkeyService!.registerCredential({
      credentialId: auth.credentialId,
      tenantId: "t_alpha",
      principalId: "usr_alice",
      rpId: "alpha.a2aform.test",
      alg: "ES256",
      publicKeyJwk: auth.publicKeyJwk,
      signCount: 0,
      createdAt: "2026-12-25T00:00:00.000Z",
    });

    const chRes = await handleExtendedIdentityRoutes(
      new Request("https://alpha.a2aform.test/auth/passkey/challenge", {
        method: "POST",
        headers: { host: "alpha.a2aform.test" },
      }),
      deps,
    );
    assert.equal(chRes?.status, 201);
    const chJson = (await chRes!.json()) as { challengeId: string; challenge: string };

    const assertion = await auth.signAssertion({
      challengeId: chJson.challengeId,
      challenge: chJson.challenge,
      origin: "https://alpha.a2aform.test",
    });
    const pkRes = await handleExtendedIdentityRoutes(
      new Request("https://alpha.a2aform.test/auth/passkey/verify", {
        method: "POST",
        headers: { host: "alpha.a2aform.test", "content-type": "application/json" },
        body: JSON.stringify(assertion),
      }),
      deps,
    );
    assert.equal(pkRes?.status, 200);

    // Magic link test double
    const mlReq = await handleExtendedIdentityRoutes(
      new Request("https://alpha.a2aform.test/auth/magic-link/request", {
        method: "POST",
        headers: { host: "alpha.a2aform.test", "content-type": "application/json" },
        body: JSON.stringify({ email: "alice@alpha.test" }),
      }),
      deps,
    );
    assert.equal(mlReq?.status, 202);
    const mlVerify = await handleExtendedIdentityRoutes(
      new Request("https://alpha.a2aform.test/auth/magic-link/verify", {
        method: "POST",
        headers: { host: "alpha.a2aform.test", "content-type": "application/json" },
        body: JSON.stringify({ token: magicLinkTransport.outbox[0]!.token }),
      }),
      deps,
    );
    assert.equal(mlVerify?.status, 200);

    // Multi-org switching with CSRF & cache invalidation
    const richSess = await deps.orgSwitcher!.createOrganizationSession({
      userId: "usr_alice",
      tenantId: "t_alpha",
      authMethod: "oidc",
    });
    deps.tenantCache!.set(
      { tenantId: "t_alpha", principalId: "usr_alice", namespace: "cases", key: "list" },
      "ALPHA_CASES",
    );

    const swRes = await handleExtendedIdentityRoutes(
      new Request("https://alpha.a2aform.test/api/v1/me/organizations/switch", {
        method: "POST",
        headers: {
          host: "alpha.a2aform.test",
          origin: "https://alpha.a2aform.test",
          cookie: `${SESSION_COOKIE_NAME}=${richSess.sessionId}`,
          "x-csrf-token": richSess.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({ targetTenantId: "t_beta" }),
      }),
      deps,
    );
    assert.equal(swRes?.status, 200);
    const swJson = (await swRes!.json()) as { activeTenantId: string; roles: string[] };
    assert.equal(swJson.activeTenantId, "t_beta");
    assert.deepEqual(swJson.roles, ["APPLICANT"]);
    assert.equal(
      deps.tenantCache!.get({ tenantId: "t_alpha", principalId: "usr_alice", namespace: "cases", key: "list" }),
      undefined,
    );
  });

  it("enforces catalog authorization guard (EX-03, EX-08, EX-10), confirmation routes, and A2A/agent guard (EX-15)", async () => {
    const { deps, a2aRegistry, now } = await makeExtendedDeps();
    const authorizeCatalog = createCatalogAuthorizationGuard(deps);
    const authorizeAgent = createAgentDelegationGuard(deps);

    // 1. Anonymous catalog download works for licensed public template, denied for index-only (EX-03)
    const anonReq = new Request("https://alpha.a2aform.test/api/v1/catalog/onboarding/versions/1.0.0/download", {
      headers: { host: "alpha.a2aform.test" },
    });
    const okDl = await authorizeCatalog({
      request: anonReq,
      permission: "catalog.download",
      resource: {
        boundaryKind: "immutable_template_version",
        resourceId: "onboarding@1.0.0",
        visibility: "public",
        lifecycleStatus: "PUBLISHED",
        license: PUBLIC_APACHE,
      },
    });
    assert.equal(okDl.decision.allowed, true);
    assert.equal(okDl.subject.actorKind, "ANONYMOUS");

    await assert.rejects(
      () =>
        authorizeCatalog({
          request: anonReq,
          permission: "catalog.download",
          resource: {
            boundaryKind: "public_index",
            resourceId: "us-ds160",
            visibility: "public",
            lifecycleStatus: "PUBLISHED",
            license: INDEX_ONLY,
          },
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "LICENSE_RESTRICTED",
    );

    // 2. Self-hosted outbound contribution preview & token route + verified contribution.create
    const aliceSess = await deps.sessionManager.createUserSession("t_alpha", "usr_alice");
    const previewRes = await handleExtendedIdentityRoutes(
      new Request("https://alpha.a2aform.test/api/v1/contributions/outbound-preview", {
        method: "POST",
        headers: {
          host: "alpha.a2aform.test",
          origin: "https://alpha.a2aform.test",
          cookie: `${SESSION_COOKIE_NAME}=${aliceSess.sessionId}`,
          "x-csrf-token": aliceSess.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          isOrganizationOwnedTemplate: true,
          targetServiceOrigin: "https://alpha.a2aform.test",
          kind: "blank_template",
          rawPayload: {
            title: "Onboarding Template",
            purpose: "Blank template",
            jurisdiction: "GLOBAL",
            language: "en",
            category: "hr",
            license: PUBLIC_APACHE,
            tenantSecret: "SHOULD_BE_STRIPPED",
          },
        }),
      }),
      deps,
    );
    assert.equal(previewRes?.status, 200);
    const previewJson = (await previewRes!.json()) as { previewDigest: string; strippedPrivateKeys: string[] };
    assert.ok(previewJson.strippedPrivateKeys.includes("tenantSecret"));

    const tokRes = await handleExtendedIdentityRoutes(
      new Request("https://alpha.a2aform.test/api/v1/contributions/outbound-tokens", {
        method: "POST",
        headers: {
          host: "alpha.a2aform.test",
          origin: "https://alpha.a2aform.test",
          cookie: `${SESSION_COOKIE_NAME}=${aliceSess.sessionId}`,
          "x-csrf-token": aliceSess.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          targetCatalogOrigin: "https://alpha.a2aform.test",
          scopes: ["contribution.create", "contribution.status"],
          userConfirmedOutbound: true,
          boundPreviewDigest: previewJson.previewDigest,
        }),
      }),
      deps,
    );
    assert.equal(tokRes?.status, 201);
    const tokJson = (await tokRes!.json()) as { token: string; tokenId: string };

    const contribAuth = await authorizeCatalog({
      request: new Request("https://alpha.a2aform.test/api/v1/contributions", {
        method: "POST",
        headers: {
          host: "alpha.a2aform.test",
          authorization: `Bearer ${tokJson.token}`,
        },
      }),
      permission: "contribution.create",
      resource: {
        boundaryKind: "community_contribution",
        resourceId: "ctb_new",
      },
    });
    assert.equal(contribAuth.decision.allowed, true);
    assert.equal(contribAuth.subject.actorId, "usr_alice");

    // 3. Confirmation Challenge HTTP flow: create -> confirm -> replay -> reject spoofed body
    const snap: SubmissionSnapshotForConfirmation = {
      tenantId: "t_alpha",
      userId: "usr_alice",
      recipientOrganization: "Alpha Org",
      formName: "Relocation",
      templateId: "tpl_reloc",
      templateVersion: "1.0.0",
      applicationId: "case_99",
      applicationVersion: 2,
      fields: { leaseStart: "2026-01-01" },
      attachments: [],
      dataPurpose: "Relocation claim",
      importantDeclarations: ["All data is accurate."],
      resourceBoundaryKind: "formal_application",
      officialIntakeAuthorized: true,
    };
    const createCf = await handleExtendedIdentityRoutes(
      new Request("https://alpha.a2aform.test/api/v1/confirmations/challenges", {
        method: "POST",
        headers: {
          host: "alpha.a2aform.test",
          origin: "https://alpha.a2aform.test",
          cookie: `${SESSION_COOKIE_NAME}=${aliceSess.sessionId}`,
          "x-csrf-token": aliceSess.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          recipientOrganization: snap.recipientOrganization,
          formName: snap.formName,
          templateId: snap.templateId,
          templateVersion: snap.templateVersion,
          applicationId: snap.applicationId,
          applicationVersion: snap.applicationVersion,
          fields: snap.fields,
          attachments: snap.attachments,
          dataPurpose: snap.dataPurpose,
          importantDeclarations: snap.importantDeclarations,
          resourceBoundaryKind: snap.resourceBoundaryKind,
          officialIntakeAuthorized: snap.officialIntakeAuthorized,
        }),
      }),
      deps,
    );
    assert.equal(createCf?.status, 201);
    const cf = (await createCf!.json()) as { challengeId: string };

    const confirmRes = await handleExtendedIdentityRoutes(
      new Request(`https://alpha.a2aform.test/api/v1/confirmations/challenges/${cf.challengeId}/confirm`, {
        method: "POST",
        headers: {
          host: "alpha.a2aform.test",
          origin: "https://alpha.a2aform.test",
          cookie: `${SESSION_COOKIE_NAME}=${aliceSess.sessionId}`,
          "x-csrf-token": aliceSess.csrfToken,
          "idempotency-key": "idem_http_confirm_1",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          acknowledgedDeclarations: true,
          liveSnapshot: {
            recipientOrganization: snap.recipientOrganization,
            formName: snap.formName,
            templateId: snap.templateId,
            templateVersion: snap.templateVersion,
            applicationId: snap.applicationId,
            applicationVersion: snap.applicationVersion,
            fields: snap.fields,
            attachments: snap.attachments,
            dataPurpose: snap.dataPurpose,
            importantDeclarations: snap.importantDeclarations,
            resourceBoundaryKind: snap.resourceBoundaryKind,
            officialIntakeAuthorized: snap.officialIntakeAuthorized,
          },
        }),
      }),
      deps,
    );
    assert.equal(confirmRes?.status, 200);

    // Spoofed { confirmed: true } body claim is rejected with 403 SPOOFED_IDENTITY_CLAIM
    const spoofConfirm = await handleExtendedIdentityRoutes(
      new Request(`https://alpha.a2aform.test/api/v1/confirmations/challenges/${cf.challengeId}/confirm`, {
        method: "POST",
        headers: {
          host: "alpha.a2aform.test",
          origin: "https://alpha.a2aform.test",
          cookie: `${SESSION_COOKIE_NAME}=${aliceSess.sessionId}`,
          "x-csrf-token": aliceSess.csrfToken,
          "idempotency-key": "idem_spoof_1",
          "content-type": "application/json",
        },
        body: JSON.stringify({ confirmed: true }),
      }),
      deps,
    );
    assert.equal(spoofConfirm?.status, 403);
    assert.equal(((await spoofConfirm!.json()) as { code: string }).code, "SPOOFED_IDENTITY_CLAIM");

    // 4. A2A ID proof alone is blocked from reading user draft (EX-15)
    const kp = await generateA2AKeyPair("ES256", "k1");
    const a2aId = "a2a://assistant.example/agent/bot-1";
    a2aRegistry.registerDocument({ a2aId, keys: [kp.publicJwk] });
    const proof = await signA2AIdProof(
      {
        alg: "ES256",
        kid: "k1",
        a2aId,
        audience: "https://alpha.a2aform.test",
        nonce: "nonce_worker_test_001",
        issuedAt: Math.floor(now / 1000),
        expiresAt: Math.floor(now / 1000) + 120,
      },
      kp.privateKey,
    );
    await assert.rejects(
      () =>
        authorizeAgent({
          request: new Request("https://alpha.a2aform.test/a2a", {
            method: "POST",
            headers: { host: "alpha.a2aform.test" },
          }),
          agentChannel: "A2A",
          a2aProof: proof,
          permission: "draft.read",
          resource: {
            boundaryKind: "formal_application",
            resourceId: "case_99",
            tenantId: "t_alpha",
            applicantId: "usr_alice",
          },
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "A2A_ID_INSUFFICIENT",
    );
  });
});
