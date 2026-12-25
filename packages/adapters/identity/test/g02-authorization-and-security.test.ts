import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  A2AIdProofVerifier,
  AuthProviderRegistry,
  AuthorizationEngine,
  CATALOG_PERMISSIONS,
  ConfirmationChallengeService,
  ContributionTokenService,
  ControlledWebAuthnTestAuthenticator,
  DelegationService,
  EXTENDED_ROLES,
  EnterpriseSsoProviderAdapter,
  IdentityError,
  InMemoryA2AKeyRegistry,
  InMemoryIdentityStore,
  InMemoryMagicLinkTransport,
  InMemoryMultiOrgDirectory,
  InMemorySecurityAuditSink,
  LocalDevIdentityProvider,
  MagicLinkAuthService,
  OrganizationContextSwitcher,
  PasskeyWebAuthnService,
  ROLE_PERMISSION_MATRIX,
  SENSITIVE_FIELD_CATEGORIES,
  SecurityAuditTrail,
  TenantScopedCache,
  assertA2AIdBoundary,
  assertLocalDevIdentityAllowed,
  assertNoSpoofedBodyClaims,
  assertSafeOutboundContributionRequest,
  buildSanitizedContributionPreview,
  buildTenantCacheKey,
  classifyFieldSensitivity,
  detectSpoofedIdentityClaims,
  formatA2AId,
  generateA2AKeyPair,
  parseA2AId,
  redactSensitiveObject,
  redactSensitiveString,
  sendConfirmedOutboundContribution,
  signA2AIdProof,
  type AuthorizationResource,
  type AuthorizationSubject,
  type FormManifestShape,
  type SubmissionSnapshotForConfirmation,
  type TemplateLicense,
} from "../src/index.ts";

const APACHE_PUBLIC_LICENSE: TemplateLicense = {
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

const INDEX_ONLY_LICENSE: TemplateLicense = {
  reusePolicy: "index_only",
  indexAllowed: true,
  redistributeOriginalAllowed: false,
  templateReuseAllowed: false,
  derivativeAllowed: false,
  translationAllowed: false,
  officialIntakeAuthorized: false,
};

const PRACTICE_ONLY_LICENSE: TemplateLicense = {
  reusePolicy: "practice_only",
  indexAllowed: true,
  redistributeOriginalAllowed: false,
  templateReuseAllowed: false,
  derivativeAllowed: false,
  translationAllowed: true,
  officialIntakeAuthorized: false,
};

function makeSnapshot(overrides: Partial<SubmissionSnapshotForConfirmation> = {}): SubmissionSnapshotForConfirmation {
  return {
    tenantId: "t_org_a",
    userId: "usr_alice",
    recipientOrganization: "Org A Human Resources",
    formName: "Employee Relocation Allowance",
    templateId: "tpl_relocation",
    templateVersion: "2.0.0",
    applicationId: "case_001",
    applicationVersion: 3,
    fields: {
      fullName: "Alice Lin",
      leaseStart: "2026-01-15",
      bankAccount: "6222021234567890123",
      nationalId: "110101199001011234",
    },
    fieldLabels: {
      fullName: "Full Name",
      leaseStart: "Lease Start Date",
      bankAccount: "Bank Account",
      nationalId: "National ID",
    },
    attachments: [
      {
        key: "signedProof",
        attachmentId: "att_01",
        fileName: "lease-signed.pdf",
        mediaType: "application/pdf",
        sizeBytes: 4096,
        sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
    ],
    dataPurpose: "Relocation reimbursement verification",
    importantDeclarations: [
      "I confirm all provided details are truthful and accurate.",
      "I authorize Org A HR to process this reimbursement claim.",
    ],
    resourceBoundaryKind: "formal_application",
    officialIntakeAuthorized: true,
    ...overrides,
  };
}

describe("1. Unified Identity Model & Multi-Organization Switching Isolation", () => {
  it("isolates session, roles, permissions, and cache strictly when one user switches Org A <-> Org B", async () => {
    let now = Date.UTC(2026, 11, 25, 10, 0, 0);
    const clock = () => now;
    const directory = new InMemoryMultiOrgDirectory();
    const cache = new TenantScopedCache<string>({ clock });
    const auditSink = new InMemorySecurityAuditSink();
    const auditTrail = new SecurityAuditTrail({ sink: auditSink, clock });

    await directory.putUser({
      kind: "USER",
      userId: "usr_alice",
      displayLabel: "Alice Lin",
      actorSubtypes: ["enterprise_admin", "enterprise_employee", "template_author"],
      externalBindings: [
        { issuer: "https://idp.example.org", subject: "sub_alice", verifiedAt: new Date(now).toISOString() },
      ],
      createdAt: new Date(now).toISOString(),
    });

    await directory.putTenantIdentity({
      kind: "TENANT",
      tenantId: "t_org_a",
      organizationId: "org_a",
      displayName: "Alpha Corp",
      deploymentMode: "saas",
      verifiedHosts: ["alpha.a2aform.test"],
      isolationNamespace: "ns_alpha",
      enabled: true,
      allowAnonymousLowRiskForms: false,
      allowedOidcIssuers: ["https://idp.example.org"],
    });
    await directory.putTenantIdentity({
      kind: "TENANT",
      tenantId: "t_org_b",
      organizationId: "org_b",
      displayName: "Beta Health",
      deploymentMode: "saas",
      verifiedHosts: ["beta.a2aform.test"],
      isolationNamespace: "ns_beta",
      enabled: true,
      allowAnonymousLowRiskForms: false,
      allowedOidcIssuers: ["https://idp.example.org"],
    });

    await directory.putOrganization({
      kind: "ORGANIZATION",
      organizationId: "org_a",
      tenantId: "t_org_a",
      displayName: "Alpha Corp",
      actorSubtype: "intake_organization",
      verifiedDomains: ["alpha.a2aform.test"],
      officialIntakeEnabled: true,
      createdAt: new Date(now).toISOString(),
    });
    await directory.putOrganization({
      kind: "ORGANIZATION",
      organizationId: "org_b",
      tenantId: "t_org_b",
      displayName: "Beta Health",
      actorSubtype: "intake_organization",
      verifiedDomains: ["beta.a2aform.test"],
      officialIntakeEnabled: true,
      createdAt: new Date(now).toISOString(),
    });

    // Alice is TENANT_ADMIN in Org A, but ONLY APPLICANT in Org B
    await directory.putMembership({
      membershipId: "mem_a",
      userId: "usr_alice",
      organizationId: "org_a",
      tenantId: "t_org_a",
      roles: ["TENANT_ADMIN", "FORM_MANAGER"],
      actorSubtypes: ["enterprise_admin"],
      status: "ACTIVE",
      grantedAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    });
    await directory.putMembership({
      membershipId: "mem_b",
      userId: "usr_alice",
      organizationId: "org_b",
      tenantId: "t_org_b",
      roles: ["APPLICANT"],
      actorSubtypes: ["enterprise_employee"],
      status: "ACTIVE",
      grantedAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    });

    const switcher = new OrganizationContextSwitcher({
      directory,
      clock,
      onInvalidateCache: (tenantId, userId) => {
        cache.invalidatePrincipal(tenantId, userId);
      },
      onAudit: (ev) => {
        auditSink.append(ev);
      },
    });

    const sessA = await switcher.createOrganizationSession({
      userId: "usr_alice",
      tenantId: "t_org_a",
      authMethod: "oidc",
    });
    assert.deepEqual(sessA.roles, ["TENANT_ADMIN", "FORM_MANAGER"]);

    // Cache Org A data under Alice's Org A scope
    cache.set(
      { tenantId: "t_org_a", principalId: "usr_alice", namespace: "forms", key: "dashboard" },
      "ORG_A_SECRET_SUMMARY",
    );
    assert.equal(
      cache.get({ tenantId: "t_org_b", principalId: "usr_alice", namespace: "forms", key: "dashboard" }),
      undefined,
    );

    // Org A session CANNOT validate against Org B
    assert.equal(await switcher.validateOrganizationSession(sessA.sessionId, "t_org_b"), null);

    // Switch to Org B: rotates session, revokes Org A session, clears Org A cache, downgrades roles strictly to Org B
    const switched = await switcher.switchActiveOrganization({
      currentSessionId: sessA.sessionId,
      currentTenantId: "t_org_a",
      targetTenantId: "t_org_b",
    });
    assert.notEqual(switched.session.sessionId, sessA.sessionId);
    assert.equal(switched.session.activeTenantId, "t_org_b");
    assert.deepEqual(switched.session.roles, ["APPLICANT"]);
    assert.equal(await switcher.validateOrganizationSession(sessA.sessionId, "t_org_a"), null);
    assert.equal(
      cache.get({ tenantId: "t_org_a", principalId: "usr_alice", namespace: "forms", key: "dashboard" }),
      undefined,
    );

    // Under Org B session, Alice CANNOT manage Org B or Org A
    const engine = new AuthorizationEngine({ clock, auditTrail });
    const orgBManage = engine.evaluate({
      subject: {
        actorId: switched.session.userId,
        actorKind: "USER",
        isAuthenticated: true,
        isTrustedWebSession: true,
        channel: "WEB",
        activeTenantId: switched.session.activeTenantId,
        roles: switched.session.roles,
        membershipStatus: "ACTIVE",
      },
      permission: "organization.manage",
      resource: {
        boundaryKind: "official_instance",
        resourceId: "org_b",
        tenantId: "t_org_b",
      },
    });
    assert.equal(orgBManage.allowed, false);
    assert.equal(orgBManage.code, "PERMISSION_DENIED");

    // Switching to an organization without membership is rejected
    await assert.rejects(
      () =>
        switcher.switchActiveOrganization({
          currentSessionId: switched.session.sessionId,
          currentTenantId: "t_org_b",
          targetTenantId: "t_org_c",
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "MEMBERSHIP_REQUIRED" && err.status === 403,
    );

    // Suspending membership immediately invalidates the active Org B session
    await directory.putMembership({
      membershipId: "mem_b",
      userId: "usr_alice",
      organizationId: "org_b",
      tenantId: "t_org_b",
      roles: ["APPLICANT"],
      actorSubtypes: ["enterprise_employee"],
      status: "SUSPENDED",
      grantedAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    });
    assert.equal(await switcher.validateOrganizationSession(switched.session.sessionId, "t_org_b"), null);

    // Restore membership and verify expiry invalidation
    await directory.putMembership({
      membershipId: "mem_b",
      userId: "usr_alice",
      organizationId: "org_b",
      tenantId: "t_org_b",
      roles: ["APPLICANT"],
      actorSubtypes: ["enterprise_employee"],
      status: "ACTIVE",
      grantedAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    });
    assert.ok(await switcher.validateOrganizationSession(switched.session.sessionId, "t_org_b"));
    now += 9 * 60 * 60 * 1000;
    assert.equal(await switcher.validateOrganizationSession(switched.session.sessionId, "t_org_b"), null);
  });
});

describe("2. A2A ID Spec, DID Interop, Web Crypto Proof & Capability Boundaries", () => {
  it("parses canonical a2a:// and did:web: identifiers, verifies ES256/RS256 proofs, rejects replays, and blocks data access from A2A ID alone", async () => {
    let now = Date.UTC(2026, 11, 25, 11, 0, 0);
    const clock = () => now;
    const nowSec = Math.floor(now / 1000);

    const a2aUri = formatA2AId({
      issuerHost: "selfhosted.clinic.example",
      entityKind: "assistant",
      localId: "intake-helper-01",
    });
    assert.equal(a2aUri, "a2a://selfhosted.clinic.example/assistant/intake-helper-01");

    const parsedUri = parseA2AId(a2aUri);
    assert.equal(parsedUri.isLoginCredential, false);
    assert.equal(parsedUri.grantsUserDataAccess, false);
    assert.equal(parsedUri.didUri, "did:web:selfhosted.clinic.example:assistant:intake-helper-01");

    const parsedDid = parseA2AId(parsedUri.didUri);
    assert.equal(parsedDid.a2aId, parsedUri.a2aId);
    assert.equal(parsedDid.issuerOrigin, "https://selfhosted.clinic.example");

    // Reject malformed / traversal / userinfo / query-spoofing A2A IDs
    for (const bad of [
      "https://evil.example/agent/1",
      "a2a://user:pass@evil.example/agent/1",
      "a2a://evil.example/agent/../admin",
      "a2a://evil.example/unknown_kind/1",
      "a2a://evil.example/agent/1?admin=true",
      "a2a://127.0.0.1/agent/1",
    ]) {
      assert.throws(() => parseA2AId(bad), (err: unknown) => err instanceof IdentityError && err.code === "INVALID_A2A_ID");
    }

    // Standard Web Crypto ES256 & RS256 verification (no custom crypto)
    const esKey = await generateA2AKeyPair("ES256", "es-2026");
    const rsKey = await generateA2AKeyPair("RS256", "rs-2026");
    const registry = new InMemoryA2AKeyRegistry();
    registry.registerDocument({
      a2aId: parsedUri.a2aId,
      keys: [esKey.publicJwk, rsKey.publicJwk],
    });

    const verifier = new A2AIdProofVerifier({ resolver: registry, clock });

    const esProof = await signA2AIdProof(
      {
        alg: "ES256",
        kid: "es-2026",
        a2aId: parsedUri.a2aId,
        audience: "https://forms.example.org",
        nonce: "nonce_unique_0001_es256",
        issuedAt: nowSec,
        expiresAt: nowSec + 120,
      },
      esKey.privateKey,
    );
    const verifiedEs = await verifier.verifyProof({
      proof: esProof,
      expectedAudience: "https://forms.example.org",
    });
    assert.equal(verifiedEs.satisfiedLayer, "identity_proof");
    assert.equal(verifiedEs.isLoginCredential, false);
    assert.equal(verifiedEs.grantsUserDataAccess, false);

    // Replay of same nonce is rejected
    await assert.rejects(
      () => verifier.verifyProof({ proof: esProof, expectedAudience: "https://forms.example.org" }),
      (err: unknown) => err instanceof IdentityError && err.code === "A2A_PROOF_REPLAYED",
    );

    // Wrong audience is rejected
    const rsProof = await signA2AIdProof(
      {
        alg: "RS256",
        kid: "rs-2026",
        a2aId: parsedUri.a2aId,
        audience: "https://other.example.org",
        nonce: "nonce_unique_0002_rs256",
        issuedAt: nowSec,
        expiresAt: nowSec + 120,
      },
      rsKey.privateKey,
    );
    await assert.rejects(
      () => verifier.verifyProof({ proof: rsProof, expectedAudience: "https://forms.example.org" }),
      (err: unknown) => err instanceof IdentityError && err.code === "A2A_PROOF_AUDIENCE_MISMATCH",
    );

    // Valid RS256 proof succeeds on matching audience
    const verifiedRs = await verifier.verifyProof({
      proof: rsProof,
      expectedAudience: "https://other.example.org",
    });
    assert.equal(verifiedRs.alg, "RS256");

    // HARD INVARIANT: Even with verified cryptographic identity_proof, A2A ID alone CANNOT satisfy login, consent, delegation, or official intake!
    for (const requiredLayer of [
      "login_credential",
      "user_consent",
      "agent_delegation",
      "official_intake_authority",
    ] as const) {
      assert.throws(
        () => assertA2AIdBoundary({ presentLayers: ["identifier", "identity_proof"], requiredLayer }),
        (err: unknown) => err instanceof IdentityError && err.code === "A2A_ID_INSUFFICIENT" && err.status === 403,
      );
    }

    // AuthorizationEngine also rejects a2aIdOnly subject from reading user drafts
    const engine = new AuthorizationEngine({ clock });
    const decision = engine.evaluate({
      subject: {
        actorId: parsedUri.a2aId,
        actorKind: "AGENT",
        isAuthenticated: false,
        isTrustedWebSession: false,
        channel: "A2A",
        activeTenantId: "t_org_a",
        roles: ["AGENT"],
        a2aIdOnly: true,
      },
      permission: "draft.read",
      resource: {
        boundaryKind: "formal_application",
        resourceId: "case_001",
        tenantId: "t_org_a",
        applicantId: "usr_alice",
      },
    });
    assert.equal(decision.allowed, false);
    assert.equal(decision.code, "A2A_ID_INSUFFICIENT");

    // Advance time past proof expiry -> rejected
    now += 300_000;
    const expiredProof = await signA2AIdProof(
      {
        alg: "ES256",
        kid: "es-2026",
        a2aId: parsedUri.a2aId,
        audience: "https://forms.example.org",
        nonce: "nonce_unique_0003_expired",
        issuedAt: nowSec,
        expiresAt: nowSec + 60,
      },
      esKey.privateKey,
    );
    await assert.rejects(
      () => verifier.verifyProof({ proof: expiredProof, expectedAudience: "https://forms.example.org" }),
      (err: unknown) => err instanceof IdentityError && err.code === "A2A_PROOF_EXPIRED",
    );
  });
});

describe("3. Login Providers, WebAuthn, Magic Link Test Double & Hard Local-Dev Gate", () => {
  it("hard-blocks local_dev identity in staging/production/selfhosted/non-loopback and allows ONLY APP_ENV=local + loopback", () => {
    const localDev = new LocalDevIdentityProvider();
    localDev.seedAccount({
      tenantId: "t_local",
      username: "dev_alice",
      principalId: "pr_dev_alice",
      roles: ["APPLICANT"],
    });

    // Allowed ONLY on APP_ENV=local + loopback
    const ok = localDev.authenticate({
      appEnv: "local",
      hostname: "127.0.0.1:8787",
      enabled: true,
      tenantId: "t_local",
      username: "dev_alice",
    });
    assert.equal(ok.principalId, "pr_dev_alice");

    // Hard-refused on EVERY non-local or non-loopback combination!
    for (const [appEnv, hostname] of [
      ["production", "127.0.0.1"],
      ["staging", "localhost"],
      ["selfhosted", "localhost"],
      ["preview", "localhost"],
      ["", "localhost"],
      [undefined, "127.0.0.1"],
      ["local", "forms.example.org"],
      ["local", "10.0.0.5"],
    ] as const) {
      assert.throws(
        () =>
          assertLocalDevIdentityAllowed({
            appEnv,
            hostname,
            enabled: true,
          }),
        (err: unknown) =>
          err instanceof IdentityError &&
          err.code === "LOCAL_DEV_IDENTITY_FORBIDDEN" &&
          err.status === 403,
      );
    }

    // Provider inventory hides local-dev in production and labels test doubles honestly
    const registry = new AuthProviderRegistry({ localDev });
    const prodList = registry.listProviderInventory({ appEnv: "production", hostname: "forms.example.org" });
    assert.equal(prodList.some((p) => p.method === "local_dev"), false);
    assert.equal(
      prodList.find((p) => p.method === "magic_link")?.implementationKind,
      "controlled_test_double",
    );
    const localList = registry.listProviderInventory({ appEnv: "local", hostname: "localhost:8787" });
    assert.equal(localList.some((p) => p.method === "local_dev"), true);
  });

  it("verifies Passkey/WebAuthn assertions via Web Crypto and rejects replays, wrong origin, and cloned signCount", async () => {
    const passkey = new PasskeyWebAuthnService();
    const auth = await ControlledWebAuthnTestAuthenticator.create("forms.example.org", "cred_alice_1");
    passkey.registerCredential({
      credentialId: auth.credentialId,
      tenantId: "t_org_a",
      principalId: "usr_alice",
      rpId: "forms.example.org",
      alg: "ES256",
      publicKeyJwk: auth.publicKeyJwk,
      signCount: 1,
      createdAt: "2026-12-25T00:00:00.000Z",
    });

    // 1. Valid WebAuthn assertion (signCount = 2 > 1)
    const ch1 = passkey.createAuthenticationChallenge({
      tenantId: "t_org_a",
      rpId: "forms.example.org",
      expectedOrigin: "https://forms.example.org",
    });
    const assertion1 = await auth.signAssertion({
      challengeId: ch1.challengeId,
      challenge: ch1.challenge,
      origin: "https://forms.example.org",
      overrideSignCount: 2,
    });
    const res1 = await passkey.verifyAssertion({ tenantId: "t_org_a", assertion: assertion1 });
    assert.equal(res1.principalId, "usr_alice");
    assert.equal(res1.signCount, 2);

    // 2. Replay of same challenge is rejected
    await assert.rejects(
      () => passkey.verifyAssertion({ tenantId: "t_org_a", assertion: assertion1 }),
      (err: unknown) => err instanceof IdentityError && err.code === "INVALID_WEBAUTHN_CHALLENGE",
    );

    // 3. Cloned authenticator (non-monotonic signCount <= 2) is rejected
    const ch2 = passkey.createAuthenticationChallenge({
      tenantId: "t_org_a",
      rpId: "forms.example.org",
      expectedOrigin: "https://forms.example.org",
    });
    const clonedAssertion = await auth.signAssertion({
      challengeId: ch2.challengeId,
      challenge: ch2.challenge,
      origin: "https://forms.example.org",
      overrideSignCount: 2,
    });
    await assert.rejects(
      () => passkey.verifyAssertion({ tenantId: "t_org_a", assertion: clonedAssertion }),
      (err: unknown) => err instanceof IdentityError && err.code === "WEBAUTHN_CLONED_AUTHENTICATOR",
    );

    // 4. Wrong origin rejected
    const ch3 = passkey.createAuthenticationChallenge({
      tenantId: "t_org_a",
      rpId: "forms.example.org",
      expectedOrigin: "https://forms.example.org",
    });
    const evilOriginAssertion = await auth.signAssertion({
      challengeId: ch3.challengeId,
      challenge: ch3.challenge,
      origin: "https://evil.example.net",
      overrideSignCount: 5,
    });
    await assert.rejects(
      () => passkey.verifyAssertion({ tenantId: "t_org_a", assertion: evilOriginAssertion }),
      (err: unknown) => err instanceof IdentityError && err.code === "INVALID_WEBAUTHN_ASSERTION",
    );
  });

  it("enforces fail-closed Magic Link default and single-use tenant-bound test double + Enterprise SSO policy", async () => {
    const store = new InMemoryIdentityStore();
    store.seedTenant({
      tenantId: "t_org_a",
      displayName: "Org A",
      enabled: true,
      policy: { allowedOidcIssuers: ["https://sso.orga.example"] },
    });
    store.seedTenant({
      tenantId: "t_org_b",
      displayName: "Org B",
      enabled: true,
      policy: {},
    });

    // Default Magic Link fails closed (no real mail sent)
    const disabledMl = new MagicLinkAuthService({ store });
    await assert.rejects(
      () => disabledMl.requestMagicLink({ tenantId: "t_org_a", email: "alice@orga.example" }),
      (err: unknown) => err instanceof IdentityError && err.code === "MAGIC_LINK_TRANSPORT_UNCONFIGURED" && err.status === 503,
    );

    // Controlled local test double: single-use + tenant bound
    const transport = new InMemoryMagicLinkTransport();
    const ml = new MagicLinkAuthService({ store, transport });
    await ml.requestMagicLink({ tenantId: "t_org_a", email: "alice@orga.example" });
    assert.equal(transport.outbox.length, 1);
    const token = transport.outbox[0]!.token;

    // Cross-tenant verify fails
    await assert.rejects(
      () => ml.verifyMagicLink({ tenantId: "t_org_b", token }),
      (err: unknown) => err instanceof IdentityError && err.code === "INVALID_MAGIC_LINK",
    );
    // Same-tenant verify succeeds once, then replay fails
    const verified = await ml.verifyMagicLink({ tenantId: "t_org_a", token });
    assert.equal(verified.emailNormalized, "alice@orga.example");
    await assert.rejects(
      () => ml.verifyMagicLink({ tenantId: "t_org_a", token }),
      (err: unknown) => err instanceof IdentityError && err.code === "INVALID_MAGIC_LINK",
    );

    // Enterprise SSO enforces MFA AMR, email domain, and never allows tenant SSO to escalate to PLATFORM_MODERATOR
    const now = Date.UTC(2026, 11, 25, 12, 0, 0);
    const sso = new EnterpriseSsoProviderAdapter({ store, clock: () => now });
    sso.configureTenant({
      tenantId: "t_org_a",
      issuer: "https://sso.orga.example",
      clientId: "cid_orga",
      authorizationEndpoint: "https://sso.orga.example/auth",
      tokenEndpoint: "https://sso.orga.example/token",
      redirectUri: "https://orga.example/auth/callback",
      allowedEmailDomains: ["orga.example"],
      requireMfaAmr: true,
      groupRoleMap: { "hr-admins": "TENANT_ADMIN", "sneaky-mod": "PLATFORM_MODERATOR" },
      enabled: true,
    });

    await assert.rejects(
      () =>
        sso.verifySsoAssertion({
          tenantId: "t_org_a",
          expectedNonce: "n1",
          claims: {
            iss: "https://sso.orga.example",
            sub: "u1",
            aud: "cid_orga",
            nonce: "n1",
            exp: Math.floor(now / 1000) + 300,
            email: "alice@orga.example",
            email_verified: true,
            amr: ["pwd"], // Missing MFA
          },
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "MFA_REQUIRED",
    );

    const ssoRes = await sso.verifySsoAssertion({
      tenantId: "t_org_a",
      expectedNonce: "n1",
      claims: {
        iss: "https://sso.orga.example",
        sub: "u1",
        aud: "cid_orga",
        nonce: "n1",
        exp: Math.floor(now / 1000) + 300,
        email: "alice@orga.example",
        email_verified: true,
        amr: ["pwd", "mfa"],
        groups: ["hr-admins", "sneaky-mod"],
      },
    });
    assert.deepEqual(ssoRes.mappedRoles, ["TENANT_ADMIN"]);
  });
});

describe("4. 13-Role RBAC + 25-Permission ABAC Matrix (TH-008, TH-009, EX-03, EX-08, EX-09, EX-10, EX-12, EX-15)", () => {
  it("exports all 13 frozen roles and all 25 frozen permissions in ROLE_PERMISSION_MATRIX", () => {
    assert.equal(EXTENDED_ROLES.length, 13);
    assert.equal(CATALOG_PERMISSIONS.length, 25);
    assert.deepEqual(Object.keys(ROLE_PERMISSION_MATRIX).sort(), [...EXTENDED_ROLES].sort());

    const coveredPermissions = new Set<string>();
    for (const perms of Object.values(ROLE_PERMISSION_MATRIX)) {
      for (const p of perms) coveredPermissions.add(p);
    }
    assert.deepEqual([...coveredPermissions].sort(), [...CATALOG_PERMISSIONS].sort());
  });

  it("EX-03 & TH-008: anonymous downloads licensed public template without cloud account, blocked on index-only / private / team / pending-review", () => {
    const engine = new AuthorizationEngine();
    const anon: AuthorizationSubject = {
      actorId: "anonymous",
      actorKind: "ANONYMOUS",
      isAuthenticated: false,
      isTrustedWebSession: false,
      channel: "WEB",
      roles: ["ANONYMOUS"],
    };

    const publicLicensed: AuthorizationResource = {
      boundaryKind: "immutable_template_version",
      resourceId: "tpl_onboarding@1.0.0",
      visibility: "public",
      lifecycleStatus: "PUBLISHED",
      license: APACHE_PUBLIC_LICENSE,
    };
    assert.equal(engine.evaluate({ subject: anon, permission: "catalog.read", resource: publicLicensed }).allowed, true);
    assert.equal(engine.evaluate({ subject: anon, permission: "catalog.download", resource: publicLicensed }).allowed, true);

    // Index-only entry: catalog.read ALLOWED, catalog.download DENIED (LICENSE_RESTRICTED)
    const indexOnly: AuthorizationResource = {
      boundaryKind: "public_index",
      resourceId: "idx_ds160",
      visibility: "public",
      lifecycleStatus: "PUBLISHED",
      license: INDEX_ONLY_LICENSE,
    };
    assert.equal(engine.evaluate({ subject: anon, permission: "catalog.read", resource: indexOnly }).allowed, true);
    const dlIndex = engine.evaluate({ subject: anon, permission: "catalog.download", resource: indexOnly });
    assert.equal(dlIndex.allowed, false);
    assert.equal(dlIndex.code, "LICENSE_RESTRICTED");

    // Practice-only entry: catalog.download DENIED
    const practiceOnly: AuthorizationResource = {
      boundaryKind: "simulation_practice",
      resourceId: "sim_ds160",
      visibility: "public",
      lifecycleStatus: "PUBLISHED",
      license: PRACTICE_ONLY_LICENSE,
    };
    assert.equal(engine.evaluate({ subject: anon, permission: "catalog.download", resource: practiceOnly }).code, "LICENSE_RESTRICTED");

    // TH-008: Private, team/members, and PENDING_REVIEW templates NEVER leak into public catalog or outsider reads
    for (const hidden of [
      { boundaryKind: "reusable_template" as const, resourceId: "tpl_priv", tenantId: "t_a", ownerId: "usr_a", visibility: "private" as const, lifecycleStatus: "PUBLISHED" as const },
      { boundaryKind: "reusable_template" as const, resourceId: "tpl_team", tenantId: "t_a", visibility: "members" as const, lifecycleStatus: "PUBLISHED" as const },
      { boundaryKind: "reusable_template" as const, resourceId: "tpl_pending", tenantId: "t_a", authorId: "usr_a", visibility: "public" as const, lifecycleStatus: "PENDING_REVIEW" as const },
    ]) {
      assert.equal(engine.evaluate({ subject: anon, permission: "catalog.read", resource: hidden }).allowed, false);
      const outsider: AuthorizationSubject = {
        actorId: "usr_outsider",
        actorKind: "USER",
        isAuthenticated: true,
        isTrustedWebSession: true,
        channel: "WEB",
        activeTenantId: "t_other",
        roles: ["USER", "AUTHOR"],
      };
      assert.equal(engine.evaluate({ subject: outsider, permission: "template.read", resource: hidden }).allowed, false);
    }

    // Revoked / delisted resource -> 410 RESOURCE_REVOKED
    const revokedRes = engine.evaluate({
      subject: anon,
      permission: "catalog.download",
      resource: { ...publicLicensed, lifecycleStatus: "REVOKED" },
    });
    assert.equal(revokedRes.allowed, false);
    assert.equal(revokedRes.code, "RESOURCE_REVOKED");
    assert.equal(revokedRes.status, 410);
  });

  it("TH-009, EX-10, EX-12: enforces author intake isolation, cross-org isolation, zero self-review, stale revision reject, and moderator intake isolation", () => {
    const engine = new AuthorizationEngine();

    // Two organizations (Org A & Org B) instantiate the same community template authored by usr_author
    const orgASubmission: AuthorizationResource = {
      boundaryKind: "formal_application",
      resourceId: "case_a1",
      tenantId: "t_org_a",
      applicantId: "usr_emp_a",
      assignedReviewerId: "usr_staff_a",
      templateAuthorId: "usr_author",
      hasFormalSubmission: true,
      officialIntakeAuthorized: true,
    };

    // 1. Template author CANNOT read Org A's application or attachments (TH-009, EX-12)
    const author: AuthorizationSubject = {
      actorId: "usr_author",
      actorKind: "USER",
      isAuthenticated: true,
      isTrustedWebSession: true,
      channel: "WEB",
      activeTenantId: "t_org_a",
      roles: ["AUTHOR", "CONTRIBUTOR"],
    };
    const authorRead = engine.evaluate({ subject: author, permission: "submission.review", resource: orgASubmission });
    assert.equal(authorRead.allowed, false);
    assert.equal(authorRead.code, "AUTHOR_NO_INTAKE_ACCESS");
    assert.equal(
      engine.evaluate({ subject: author, permission: "attachment.read", resource: orgASubmission }).code,
      "AUTHOR_NO_INTAKE_ACCESS",
    );

    // 2. Org B's intake staff CANNOT read Org A's submission (TH-009, EX-12)
    const orgBStaff: AuthorizationSubject = {
      actorId: "usr_staff_b",
      actorKind: "USER",
      isAuthenticated: true,
      isTrustedWebSession: true,
      channel: "WEB",
      activeTenantId: "t_org_b",
      roles: ["INTAKE_STAFF"],
    };
    const crossOrg = engine.evaluate({ subject: orgBStaff, permission: "submission.review", resource: orgASubmission });
    assert.equal(crossOrg.allowed, false);
    assert.equal(crossOrg.code, "TENANT_ISOLATION_VIOLATION");

    // 3. Assigned Org A intake staff CAN review submitted application, but NOT unsubmitted draft
    const orgAStaff: AuthorizationSubject = {
      actorId: "usr_staff_a",
      actorKind: "USER",
      isAuthenticated: true,
      isTrustedWebSession: true,
      channel: "WEB",
      activeTenantId: "t_org_a",
      roles: ["INTAKE_STAFF"],
    };
    assert.equal(engine.evaluate({ subject: orgAStaff, permission: "submission.review", resource: orgASubmission }).allowed, true);
    assert.equal(
      engine.evaluate({
        subject: orgAStaff,
        permission: "submission.review",
        resource: { ...orgASubmission, hasFormalSubmission: false },
      }).code,
      "DRAFT_NOT_VISIBLE_TO_STAFF",
    );

    // 4. Platform moderator CAN review community contributions, NEVER self-review, NEVER read formal applications (EX-10, EX-12)
    const moderator: AuthorizationSubject = {
      actorId: "usr_mod",
      actorKind: "USER",
      isAuthenticated: true,
      isTrustedWebSession: true,
      channel: "WEB",
      activeTenantId: "t_platform",
      roles: ["PLATFORM_MODERATOR"],
    };
    const modIntake = engine.evaluate({ subject: moderator, permission: "submission.review", resource: orgASubmission });
    assert.equal(modIntake.allowed, false);
    assert.equal(modIntake.code, "MODERATOR_NO_INTAKE_ACCESS");
    assert.equal(
      engine.evaluate({ subject: moderator, permission: "attachment.read", resource: orgASubmission }).code,
      "MODERATOR_NO_INTAKE_ACCESS",
    );

    // Self-review blocked EVEN when contributor also holds PLATFORM_MODERATOR & REVIEWER (EX-10)
    const contribResource: AuthorizationResource = {
      boundaryKind: "community_contribution",
      resourceId: "ctb_100",
      contributorId: "usr_mod",
      revision: 2,
      lifecycleStatus: "SUBMITTED",
      scanStatus: "CLEAN",
    };
    const selfReview = engine.evaluate({
      subject: { ...moderator, roles: ["CONTRIBUTOR", "REVIEWER", "PLATFORM_MODERATOR"] },
      permission: "contribution.review",
      resource: contribResource,
      context: { expectedRevision: 2 },
    });
    assert.equal(selfReview.allowed, false);
    assert.equal(selfReview.code, "SELF_REVIEW_FORBIDDEN");

    // Independent reviewer blocked on stale revision (EX-10), allowed on matching revision
    const independentMod: AuthorizationSubject = { ...moderator, actorId: "usr_mod_2" };
    const staleReview = engine.evaluate({
      subject: independentMod,
      permission: "contribution.review",
      resource: contribResource,
      context: { expectedRevision: 1 },
    });
    assert.equal(staleReview.allowed, false);
    assert.equal(staleReview.code, "REVISION_CONFLICT");

    const validReview = engine.evaluate({
      subject: independentMod,
      permission: "contribution.review",
      resource: contribResource,
      context: { expectedRevision: 2 },
    });
    assert.equal(validReview.allowed, true);

    // EX-09: Contribution update & withdraw strictly restricted to original contributor + matching revision
    const ownerSubject: AuthorizationSubject = {
      actorId: "usr_mod",
      actorKind: "USER",
      isAuthenticated: true,
      isTrustedWebSession: true,
      channel: "WEB",
      roles: ["CONTRIBUTOR"],
    };
    const strangerSubject: AuthorizationSubject = {
      actorId: "usr_stranger",
      actorKind: "USER",
      isAuthenticated: true,
      isTrustedWebSession: true,
      channel: "WEB",
      roles: ["CONTRIBUTOR"],
    };
    assert.equal(
      engine.evaluate({
        subject: ownerSubject,
        permission: "contribution.update",
        resource: { ...contribResource, lifecycleStatus: "CHANGES_REQUESTED" },
        context: { expectedRevision: 2 },
      }).allowed,
      true,
    );
    assert.equal(
      engine.evaluate({
        subject: strangerSubject,
        permission: "contribution.update",
        resource: { ...contribResource, lifecycleStatus: "CHANGES_REQUESTED" },
        context: { expectedRevision: 2 },
      }).code,
      "FORBIDDEN",
    );
    assert.equal(
      engine.evaluate({
        subject: ownerSubject,
        permission: "contribution.withdraw",
        resource: { ...contribResource, lifecycleStatus: "SUBMITTED" },
        context: { expectedRevision: 1 },
      }).code,
      "REVISION_CONFLICT",
    );
    assert.equal(
      engine.evaluate({
        subject: ownerSubject,
        permission: "contribution.withdraw",
        resource: { ...contribResource, lifecycleStatus: "REJECTED" },
        context: { expectedRevision: 2 },
      }).code,
      "INVALID_STATE",
    );
  });
});

describe("5. AI Least-Privilege Delegation & Hard Prohibitions (EX-15)", () => {
  it("enforces field/action/resource/audience/tenant bounds, instant revocation, and default-forbids submit/sign/contribute/profile/simulation-upgrade", async () => {
    let now = Date.UTC(2026, 11, 25, 13, 0, 0);
    const clock = () => now;
    const service = new DelegationService({ clock });

    const manifest: FormManifestShape = {
      slug: "relocation",
      formVersion: 3,
      fields: [
        { key: "renterName", label: "Name", type: "text", required: true, webOnly: false },
        { key: "leaseStart", label: "Start", type: "date", required: true, webOnly: false },
        { key: "identityCheck", label: "ID Check", type: "text", required: true, webOnly: true },
        { key: "signedProof", label: "Proof", type: "attachment", required: true, webOnly: false },
      ],
    };

    // Cannot grant forbidden actions (submit, confirm, contribute, publish)
    for (const forbidden of [
      "submission.submit",
      "submission.confirm",
      "contribution.create",
      "template.publish",
      "template.export",
    ] as const) {
      await assert.rejects(
        () =>
          service.issueDelegation({
            subject: "usr_alice",
            isTrustedWebSession: true,
            agent: "a2a://assistant.example/agent/helper-1",
            audience: "https://alpha.a2aform.test",
            tenant: "t_org_a",
            resource: "case:case_001",
            allowedActions: [forbidden],
            allowedFields: ["renterName"],
            consentVersion: "2026-12-v1",
            manifest,
          }),
        (err: unknown) => err instanceof IdentityError && err.status === 403,
      );
    }

    // Cannot grant wildcard resources or webOnly fields
    await assert.rejects(
      () =>
        service.issueDelegation({
          subject: "usr_alice",
          isTrustedWebSession: true,
          agent: "a2a://assistant.example/agent/helper-1",
          audience: "https://alpha.a2aform.test",
          tenant: "t_org_a",
          resource: "case:*",
          allowedActions: ["draft.read"],
          allowedFields: ["renterName"],
          consentVersion: "2026-12-v1",
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "INVALID_DELEGATION_RESOURCE",
    );

    await assert.rejects(
      () =>
        service.issueDelegation({
          subject: "usr_alice",
          isTrustedWebSession: true,
          agent: "a2a://assistant.example/agent/helper-1",
          audience: "https://alpha.a2aform.test",
          tenant: "t_org_a",
          resource: "case:case_001",
          allowedActions: ["draft.write"],
          allowedFields: ["identityCheck"],
          consentVersion: "2026-12-v1",
          manifest,
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "WEB_ONLY_FIELD_FORBIDDEN",
    );

    // Issue valid least-privilege delegation
    const { delegation } = await service.issueDelegation({
      subject: "usr_alice",
      isTrustedWebSession: true,
      agent: "a2a://assistant.example/agent/helper-1",
      audience: "https://alpha.a2aform.test",
      tenant: "t_org_a",
      resource: "case:case_001",
      allowedActions: ["form.read", "draft.read", "draft.write", "submission.prepare", "submission.status"],
      allowedFields: ["renterName", "leaseStart"],
      consentVersion: "2026-12-v1",
      ttlMs: 30 * 60 * 1000,
      manifest,
    });
    assert.equal(delegation.allowsFormalSubmit, false);
    assert.equal(delegation.allowsSigning, false);

    // Allowed action on allowed field & exact resource succeeds
    const verified = await service.verifyDelegationAccess({
      grantId: delegation.grantId,
      agent: delegation.agent,
      audience: "https://alpha.a2aform.test",
      tenant: "t_org_a",
      resource: "case:case_001",
      action: "draft.write",
      requestedFields: ["renterName"],
      manifest,
    });
    assert.equal(verified.grantId, delegation.grantId);

    // Unauthorized file upload field blocked
    await assert.rejects(
      () =>
        service.verifyDelegationAccess({
          grantId: delegation.grantId,
          agent: delegation.agent,
          audience: "https://alpha.a2aform.test",
          tenant: "t_org_a",
          resource: "case:case_001",
          action: "attachment.upload",
          requestedFields: ["signedProof"],
          manifest,
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "INSUFFICIENT_SCOPE",
    );

    // Other application, wrong tenant, wrong audience, simulation->formal upgrade, full profile read all blocked!
    await assert.rejects(
      () =>
        service.verifyDelegationAccess({
          grantId: delegation.grantId,
          agent: delegation.agent,
          audience: "https://alpha.a2aform.test",
          tenant: "t_org_a",
          resource: "case:case_OTHER",
          action: "draft.read",
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "DELEGATION_RESOURCE_MISMATCH",
    );
    await assert.rejects(
      () =>
        service.verifyDelegationAccess({
          grantId: delegation.grantId,
          agent: delegation.agent,
          audience: "https://beta.a2aform.test",
          tenant: "t_org_a",
          resource: "case:case_001",
          action: "draft.read",
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "DELEGATION_AUDIENCE_MISMATCH",
    );
    await assert.rejects(
      () =>
        service.verifyDelegationAccess({
          grantId: delegation.grantId,
          agent: delegation.agent,
          audience: "https://alpha.a2aform.test",
          tenant: "t_org_b",
          resource: "case:case_001",
          action: "draft.read",
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "TENANT_ISOLATION_VIOLATION",
    );
    await assert.rejects(
      () =>
        service.verifyDelegationAccess({
          grantId: delegation.grantId,
          agent: delegation.agent,
          audience: "https://alpha.a2aform.test",
          tenant: "t_org_a",
          resource: "case:case_001",
          action: "draft.write",
          resourceBoundaryKind: "simulation_practice",
          targetBoundaryKind: "formal_application",
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "SIMULATION_CONVERSION_FORBIDDEN",
    );
    assert.throws(
      () => service.assertAgentOperationAllowed("read_full_user_profile"),
      (err: unknown) => err instanceof IdentityError && err.code === "AGENT_FULL_PROFILE_FORBIDDEN",
    );

    // Immediate revocation takes effect on the very next call
    await service.revokeDelegation({
      tenantId: "t_org_a",
      actorSubject: "usr_alice",
      isTrustedWebSession: true,
      grantId: delegation.grantId,
    });
    await assert.rejects(
      () =>
        service.verifyDelegationAccess({
          grantId: delegation.grantId,
          agent: delegation.agent,
          audience: "https://alpha.a2aform.test",
          tenant: "t_org_a",
          resource: "case:case_001",
          action: "draft.read",
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "GRANT_REVOKED",
    );

    // Expiry check on a fresh delegation
    const { delegation: shortDel } = await service.issueDelegation({
      subject: "usr_alice",
      isTrustedWebSession: true,
      agent: "a2a://assistant.example/agent/helper-1",
      audience: "https://alpha.a2aform.test",
      tenant: "t_org_a",
      resource: "case:case_002",
      allowedActions: ["draft.read"],
      allowedFields: ["renterName"],
      consentVersion: "2026-12-v1",
      ttlMs: 60_000,
    });
    now += 61_000;
    await assert.rejects(
      () =>
        service.verifyDelegationAccess({
          grantId: shortDel.grantId,
          agent: shortDel.agent,
          audience: "https://alpha.a2aform.test",
          tenant: "t_org_a",
          resource: "case:case_002",
          action: "draft.read",
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "GRANT_EXPIRED",
    );
  });
});

describe("6. Trusted User Confirmation Challenge (Digest Binding, Concurrency, Idempotency & Anti-Spoofing)", () => {
  it("invalidates immediately on content/attachment/version change, enforces single-use + idempotency + concurrency mutex, blocks AI & confirmed=true spoofing", async () => {
    let now = Date.UTC(2026, 11, 25, 14, 0, 0);
    const clock = () => now;
    const service = new ConfirmationChallengeService({ clock });

    const snap = makeSnapshot();

    // Simulation practice cannot create a confirmation challenge
    await assert.rejects(
      () =>
        service.createChallenge({
          snapshot: makeSnapshot({ resourceBoundaryKind: "simulation_practice" }),
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "SIMULATION_ONLY",
    );

    // Spoofed confirmed=true without challenge rejected
    assert.throws(
      () =>
        service.assertNotSpoofedConfirmation({
          bodyConfirmedFlag: true,
          challengeId: null,
          channel: "WEB",
          isTrustedWebSession: true,
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "SPOOFED_CONFIRMATION_REJECTED",
    );

    // Challenge 1: field/attachment/version mutation invalidates challenge immediately
    const c1 = await service.createChallenge({ snapshot: snap });
    assert.equal(c1.fieldsSummary.find((f) => f.key === "nationalId")?.sensitivity, "identity");
    assert.ok(!c1.fieldsSummary.find((f) => f.key === "nationalId")?.displayValue.includes("110101199001011234"));

    // AI agent (MCP/A2A) cannot confirm
    await assert.rejects(
      () =>
        service.confirmChallenge({
          challengeId: c1.challengeId,
          tenantId: "t_org_a",
          actorUserId: "usr_alice",
          channel: "MCP",
          isTrustedWebSession: false,
          idempotencyKey: "idem_agent_attempt",
          acknowledgedDeclarations: true,
          liveSnapshot: snap,
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "WEB_SESSION_REQUIRED",
    );

    // Mutate one field after challenge created -> INVALIDATED (409)
    await assert.rejects(
      () =>
        service.confirmChallenge({
          challengeId: c1.challengeId,
          tenantId: "t_org_a",
          actorUserId: "usr_alice",
          channel: "WEB",
          isTrustedWebSession: true,
          idempotencyKey: "idem_tampered_field",
          acknowledgedDeclarations: true,
          liveSnapshot: makeSnapshot({ fields: { ...snap.fields, fullName: "Tampered Name" } }),
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "CONFIRMATION_INVALIDATED" && err.status === 409,
    );

    // Challenge 2: attachment hash mutation invalidates challenge; templateVersion/applicationVersion mutation also invalidates
    const c2 = await service.createChallenge({ snapshot: snap });
    await assert.rejects(
      () =>
        service.confirmChallenge({
          challengeId: c2.challengeId,
          tenantId: "t_org_a",
          actorUserId: "usr_alice",
          channel: "WEB",
          isTrustedWebSession: true,
          idempotencyKey: "idem_tampered_att",
          acknowledgedDeclarations: true,
          liveSnapshot: makeSnapshot({
            attachments: [{ ...snap.attachments[0]!, sha256: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }],
          }),
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "CONFIRMATION_INVALIDATED",
    );

    const c2v = await service.createChallenge({ snapshot: snap });
    await assert.rejects(
      () =>
        service.confirmChallenge({
          challengeId: c2v.challengeId,
          tenantId: "t_org_a",
          actorUserId: "usr_alice",
          channel: "WEB",
          isTrustedWebSession: true,
          idempotencyKey: "idem_tampered_ver",
          acknowledgedDeclarations: true,
          liveSnapshot: makeSnapshot({ applicationVersion: 4 }),
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "CONFIRMATION_INVALIDATED",
    );

    const c2t = await service.createChallenge({ snapshot: snap });
    await assert.rejects(
      () =>
        service.confirmChallenge({
          challengeId: c2t.challengeId,
          tenantId: "t_org_a",
          actorUserId: "usr_alice",
          channel: "WEB",
          isTrustedWebSession: true,
          idempotencyKey: "idem_tampered_tpl_ver",
          acknowledgedDeclarations: true,
          liveSnapshot: makeSnapshot({ templateVersion: "2.0.1" }),
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "CONFIRMATION_INVALIDATED",
    );

    // Challenge 3: concurrent confirmation race -> strictly ONE succeeds, second fails; same key replays idempotently
    const c3 = await service.createChallenge({ snapshot: snap });
    const [r1, r2] = await Promise.allSettled([
      service.confirmChallenge({
        challengeId: c3.challengeId,
        tenantId: "t_org_a",
        actorUserId: "usr_alice",
        channel: "WEB",
        isTrustedWebSession: true,
        idempotencyKey: "idem_key_A",
        acknowledgedDeclarations: true,
        liveSnapshot: snap,
      }),
      service.confirmChallenge({
        challengeId: c3.challengeId,
        tenantId: "t_org_a",
        actorUserId: "usr_alice",
        channel: "WEB",
        isTrustedWebSession: true,
        idempotencyKey: "idem_key_B",
        acknowledgedDeclarations: true,
        liveSnapshot: snap,
      }),
    ]);
    const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
    const rejected = [r1, r2].filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);

    const originalReceipt = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof service.confirmChallenge>>>).value;
    assert.equal(originalReceipt.replayed, false);

    // Idempotent replay with exact winning key returns exact same receiptId
    const replay = await service.confirmChallenge({
      challengeId: c3.challengeId,
      tenantId: "t_org_a",
      actorUserId: "usr_alice",
      channel: "WEB",
      isTrustedWebSession: true,
      idempotencyKey: originalReceipt.idempotencyKey,
      acknowledgedDeclarations: true,
      liveSnapshot: snap,
    });
    assert.equal(replay.receiptId, originalReceipt.receiptId);
    assert.equal(replay.replayed, true);

    // Different key after consumption fails with CONFIRMATION_ALREADY_CONSUMED
    await assert.rejects(
      () =>
        service.confirmChallenge({
          challengeId: c3.challengeId,
          tenantId: "t_org_a",
          actorUserId: "usr_alice",
          channel: "WEB",
          isTrustedWebSession: true,
          idempotencyKey: "idem_key_C",
          acknowledgedDeclarations: true,
          liveSnapshot: snap,
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "CONFIRMATION_ALREADY_CONSUMED",
    );

    // Challenge 4: expiry -> 410 CONFIRMATION_EXPIRED; Challenge 5: revocation -> 409 CONFIRMATION_INVALIDATED
    const c4 = await service.createChallenge({ snapshot: snap, ttlMs: 60_000 });
    const c5 = await service.createChallenge({ snapshot: snap, ttlMs: 300_000 });
    await service.revokeChallenge({
      challengeId: c5.challengeId,
      tenantId: "t_org_a",
      actorUserId: "usr_alice",
      isTrustedWebSession: true,
    });
    await assert.rejects(
      () =>
        service.confirmChallenge({
          challengeId: c5.challengeId,
          tenantId: "t_org_a",
          actorUserId: "usr_alice",
          channel: "WEB",
          isTrustedWebSession: true,
          idempotencyKey: "idem_revoked",
          acknowledgedDeclarations: true,
          liveSnapshot: snap,
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "CONFIRMATION_INVALIDATED",
    );

    now += 61_000;
    await assert.rejects(
      () =>
        service.confirmChallenge({
          challengeId: c4.challengeId,
          tenantId: "t_org_a",
          actorUserId: "usr_alice",
          channel: "WEB",
          isTrustedWebSession: true,
          idempotencyKey: "idem_expired",
          acknowledgedDeclarations: true,
          liveSnapshot: snap,
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "CONFIRMATION_EXPIRED" && err.status === 410,
    );
  });
});

describe("7. Self-Hosted Outbound Contribution Boundary, Anti-Spoofing & Sensitive Log/Audit Redaction", () => {
  it("EX-08 & EX-09: sanitizes outbound preview, sends 0 requests on cancel, mints/verifies/revokes short-lived a2a_ctb_* tokens, blocks local cookies/DB creds", async () => {
    const tokenService = new ContributionTokenService();

    // Non-manager cannot export org-owned template
    await assert.rejects(
      () =>
        buildSanitizedContributionPreview({
          actorChannel: "WEB",
          isTrustedWebSession: true,
          actorRoles: ["APPLICANT"],
          isOrganizationOwnedTemplate: true,
          targetServiceOrigin: "https://catalog.a2aform.org",
          kind: "blank_template",
          rawPayload: {
            title: "Employee Onboarding",
            purpose: "Blank onboarding template",
            jurisdiction: "GLOBAL",
            language: "en",
            category: "hr",
            license: APACHE_PUBLIC_LICENSE,
          },
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "TEMPLATE_EXPORT_FORBIDDEN",
    );

    // Manager builds preview: private/tenant/cookie/defaultValue fields are stripped locally
    const preview = await buildSanitizedContributionPreview({
      actorChannel: "WEB",
      isTrustedWebSession: true,
      actorRoles: ["TENANT_ADMIN"],
      isOrganizationOwnedTemplate: true,
      targetServiceOrigin: "https://catalog.a2aform.org",
      kind: "blank_template",
      rawPayload: {
        title: "Employee Onboarding (On-site Pickup)",
        purpose: "Reusable blank template for employee onboarding",
        jurisdiction: "GLOBAL",
        language: "en",
        category: "hr",
        attribution: "Acme Self-Hosted HR",
        license: { ...APACHE_PUBLIC_LICENSE, officialIntakeAuthorized: true }, // forced back to false!
        tenantId: "t_secret_acme",
        sessionCookie: "__Host-a2aform=secret_session",
        databaseUrl: "postgres://admin:pass@db.internal/prod",
        internalAdminUrl: "https://intranet.acme.local/admin",
        answers: { fullName: "Real Employee" },
        blankDefinition: {
          schemaVersion: "1.0.0",
          slug: "onboarding-onsite",
          title: { en: "Employee Onboarding" },
          jurisdiction: "GLOBAL",
          category: "hr",
          sourceLocale: "en",
          supportedLocales: ["en"],
          defaultLocale: "en",
          sections: [{ sectionId: "main", title: "Main", fieldKeys: ["fullName"] }],
          fields: [
            {
              key: "fullName",
              type: "personName",
              label: "Full Name",
              required: true,
              defaultValue: "LEAKED_DEFAULT_ANSWER",
            },
          ],
          visibilityRules: [],
          requirementRules: [],
          validationRules: [],
          attachmentRequirements: [],
        },
      },
    });
    assert.equal(preview.containsPersonalData, false);
    assert.equal(preview.publicFields.license.officialIntakeAuthorized, false);
    assert.equal(preview.blankDefinition?.fields[0]?.defaultValue, undefined);
    assert.ok(preview.strippedPrivateKeys.includes("tenantId"));
    assert.ok(preview.strippedPrivateKeys.includes("sessionCookie"));
    assert.ok(preview.strippedPrivateKeys.includes("databaseUrl"));
    assert.ok(preview.strippedPrivateKeys.includes("answers"));
    assert.ok(preview.strippedPrivateKeys.includes("blankDefinition.fields.fullName.defaultValue"));

    // Canceling preview sends strictly ZERO network requests
    let fetchCalls = 0;
    const cancelRes = await sendConfirmedOutboundContribution({
      preview,
      userConfirmed: false,
      idempotencyKey: "idem_cancel",
      fetcher: async () => {
        fetchCalls += 1;
        return new Response("{}", { status: 202 });
      },
    });
    assert.equal(cancelRes.sent, false);
    assert.equal(cancelRes.requestsSent, 0);
    assert.equal(fetchCalls, 0);

    // Issue short-lived outbound token and verify outbound request has NO Cookie / local credentials
    const issued = await tokenService.issueOutboundToken({
      contributorId: "usr_acme_admin",
      isTrustedWebSession: true,
      channel: "WEB",
      sourceInstanceOrigin: "https://forms.acme.local",
      targetCatalogOrigin: "https://catalog.a2aform.org",
      scopes: ["contribution.create", "contribution.status"],
      userConfirmedOutbound: true,
      boundPreviewDigest: preview.previewDigest,
    });
    assert.ok(issued.token.startsWith("a2a_ctb_"));

    let capturedInit: RequestInit | undefined;
    const sent = await sendConfirmedOutboundContribution({
      preview,
      userConfirmed: true,
      outboundToken: issued.token,
      idempotencyKey: "idem_send_1",
      fetcher: async (_url, init) => {
        fetchCalls += 1;
        capturedInit = init;
        return new Response(JSON.stringify({ contributionId: "ctb_1", status: "SUBMITTED" }), { status: 202 });
      },
    });
    assert.equal(sent.sent, true);
    assert.equal(sent.requestsSent, 1);
    assert.equal(capturedInit?.credentials, "omit");

    // Verify token works on target origin, rejected on wrong origin, rejected after revocation
    const verified = await tokenService.verifyOutboundToken({
      rawToken: issued.token,
      expectedTargetOrigin: "https://catalog.a2aform.org",
      requiredScope: "contribution.create",
    });
    assert.equal(verified.contributorId, "usr_acme_admin");

    await tokenService.revokeOutboundToken({
      tokenId: issued.record.tokenId,
      actorContributorId: "usr_acme_admin",
      isTrustedWebSession: true,
    });
    await assert.rejects(
      () =>
        tokenService.verifyOutboundToken({
          rawToken: issued.token,
          expectedTargetOrigin: "https://catalog.a2aform.org",
          requiredScope: "contribution.status",
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "CONTRIBUTION_TOKEN_REVOKED",
    );

    // Forwarding local session cookie or embedded PII/token in title is unconditionally rejected
    const badReq = new Request("https://catalog.a2aform.org/api/v1/contributions", {
      method: "POST",
      headers: { cookie: "__Host-a2aform=local_sess_123" },
    });
    assert.throws(
      () => assertSafeOutboundContributionRequest(badReq, { title: "x" }),
      (err: unknown) => err instanceof IdentityError && err.code === "UNSAFE_OUTBOUND_CONTENT" && err.status === 422,
    );
    await assert.rejects(
      () =>
        buildSanitizedContributionPreview({
          actorChannel: "WEB",
          isTrustedWebSession: true,
          actorRoles: ["USER"],
          isOrganizationOwnedTemplate: false,
          targetServiceOrigin: "https://catalog.a2aform.org",
          kind: "source_url",
          rawPayload: {
            title: "Leaked SSN 123-45-6789 Form",
            purpose: "Should be blocked",
            jurisdiction: "US",
            language: "en",
            category: "tax",
            license: APACHE_PUBLIC_LICENSE,
          },
        }),
      (err: unknown) => err instanceof IdentityError && err.code === "UNSAFE_OUTBOUND_CONTENT" && err.status === 422,
    );
  });

  it("AF-044 & AF-052: detects spoofed claims, isolates tenant cache keys, classifies all 10 sensitive categories, and redacts AuditEvents", async () => {
    // 1. Spoofing detection & rejection
    const spoofReq = new Request("https://alpha.a2aform.test/api/v1/cases", {
      method: "POST",
      headers: { "x-user-id": "admin", "x-tenant-id": "t_beta", "x-role": "TENANT_ADMIN" },
    });
    const report = detectSpoofedIdentityClaims(spoofReq, { userId: "admin", confirmed: true, title: "ok" });
    assert.equal(report.hasSpoofedClaims, true);
    assert.deepEqual(report.spoofedHeaders, ["x-user-id", "x-tenant-id", "x-role"]);
    assert.deepEqual(report.spoofedBodyKeys, ["userId", "confirmed"]);
    assert.throws(
      () => assertNoSpoofedBodyClaims({ tenantId: "t_beta", role: "TENANT_ADMIN" }),
      (err: unknown) => err instanceof IdentityError && err.code === "SPOOFED_IDENTITY_CLAIM" && err.status === 403,
    );

    // 2. Tenant-scoped cache key collision prevention
    const keyA = buildTenantCacheKey({ tenantId: "t_a", principalId: "u1", namespace: "forms", key: "relocation" });
    const keyB = buildTenantCacheKey({ tenantId: "t_b", principalId: "u1", namespace: "forms", key: "relocation" });
    assert.notEqual(keyA, keyB);

    // 3. All 10 SENSITIVE_FIELD_CATEGORIES classification
    assert.equal(SENSITIVE_FIELD_CATEGORIES.length, 10);
    assert.equal(classifyFieldSensitivity("nationalIdNumber"), "identity");
    assert.equal(classifyFieldSensitivity("taxpayerId"), "tax");
    assert.equal(classifyFieldSensitivity("netWorthValue"), "asset");
    assert.equal(classifyFieldSensitivity("medicalDiagnosis"), "medical");
    assert.equal(classifyFieldSensitivity("bankAccountNumber"), "bank");
    assert.equal(classifyFieldSensitivity("homeAddress"), "address");
    assert.equal(classifyFieldSensitivity("spouseName"), "family");
    assert.equal(classifyFieldSensitivity("idPhotoFront"), "id_image");
    assert.equal(classifyFieldSensitivity("handwrittenSignature"), "signature");
    assert.equal(classifyFieldSensitivity("preferredLocale"), "none");

    // 4. Redaction of strings, objects, and AuditEvent persistence
    const rawMsg =
      "Authorization: Bearer a2a_at_secret123; __Host-a2aform=sess999; SSN 123-45-6789; ID 110101199001011234; Card 6222 0212 3456 7890 123";
    const redactedStr = redactSensitiveString(rawMsg);
    for (const secret of ["a2a_at_secret123", "sess999", "123-45-6789", "110101199001011234", "6222 0212 3456 7890 123"]) {
      assert.equal(redactedStr.includes(secret), false, `Secret leaked: ${secret}`);
    }

    const sink = new InMemorySecurityAuditSink();
    const trail = new SecurityAuditTrail({ sink });
    await trail.record({
      tenantId: "t_org_a",
      actorId: "usr_alice",
      actorKind: "USER",
      channel: "WEB",
      action: "submission.submit",
      outcome: "ALLOW",
      requestId: "req_1",
      details: {
        cookie: "__Host-a2aform=raw_cookie",
        accessToken: "a2a_at_raw_token",
        fields: { fullName: "Alice", nationalId: "110101199001011234" },
        bankAccount: "6222021234567890123",
        homeAddress: "123 Secret Street",
        attachmentBytes: new Uint8Array([1, 2, 3]),
        summaryNote: "Submitted with token a2a_ctb_leak999",
      },
    });
    assert.equal(sink.events.length, 1);
    const serialized = JSON.stringify(sink.events[0]);
    for (const secret of [
      "raw_cookie",
      "a2a_at_raw_token",
      "110101199001011234",
      "6222021234567890123",
      "123 Secret Street",
      "a2a_ctb_leak999",
    ]) {
      assert.equal(serialized.includes(secret), false, `AuditEvent leaked secret: ${secret}`);
    }
    const cleanObj = redactSensitiveObject({ bankAccount: "6222021234567890123", safeStatus: "ok" });
    assert.equal(cleanObj.bankAccount, "[REDACTED:bank]");
    assert.equal(cleanObj.safeStatus, "ok");
  });
});
