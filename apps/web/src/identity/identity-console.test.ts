import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ConfirmationChallengeService,
  buildSanitizedContributionPreview,
  type AuthProviderDescriptor,
  type Delegation,
} from "../../../../packages/adapters/identity/src/index.ts";
import {
  AuthPage,
  ConfirmationSummaryCard,
  G02IdentityMounts,
  GrantsPage,
  OutboundContributionConsentCard,
  WebIdentityConsoleClient,
  buildAuthPageViewModel,
  buildConfirmationSummaryViewModel,
  getIdentityConsoleCopy,
} from "./index.ts";

const SAMPLE_PROVIDERS: AuthProviderDescriptor[] = [
  {
    id: "oidc",
    method: "oidc",
    displayName: "OpenID Connect",
    implementationKind: "real_protocol",
    externalServiceConnected: false,
    requiresCloudAccount: false,
    allowedInProduction: true,
    notes: "OIDC with PKCE S256",
  },
  {
    id: "local-dev",
    method: "local_dev",
    displayName: "Local Dev Test Identity",
    implementationKind: "controlled_test_double",
    externalServiceConnected: false,
    requiresCloudAccount: false,
    allowedInProduction: false,
    notes: "Local loopback only",
  },
];

describe("Web Identity Console, View Models & Mountable React Components", () => {
  it("exports G02IdentityMounts (AuthPage, GrantsPage) and hides local_dev outside local loopback", () => {
    assert.equal(G02IdentityMounts.AuthPage, AuthPage);
    assert.equal(G02IdentityMounts.GrantsPage, GrantsPage);

    // Production host hides local_dev completely
    const prodVm = buildAuthPageViewModel({
      subPath: "login",
      locale: "zh-CN",
      providers: SAMPLE_PROVIDERS,
      appEnv: "production",
      hostname: "forms.example.org",
    });
    assert.equal(prodVm.localDevAllowed, false);
    assert.equal(prodVm.visibleProviders.some((p) => p.method === "local_dev"), false);

    // Local loopback shows local_dev with explicit warning badge
    const localHtml = renderToStaticMarkup(
      createElement(AuthPage, {
        subPath: "login",
        locale: "en",
        providers: SAMPLE_PROVIDERS,
        appEnv: "local",
        hostname: "127.0.0.1",
      }),
    );
    assert.ok(localHtml.includes("Local Dev Test Identity"));
    assert.ok(localHtml.includes("Controlled Test Double"));
    assert.ok(localHtml.includes("local-dev-warning"));

    const prodHtml = renderToStaticMarkup(
      createElement(AuthPage, {
        subPath: "login",
        locale: "en",
        providers: SAMPLE_PROVIDERS,
        appEnv: "production",
        hostname: "forms.example.org",
      }),
    );
    assert.equal(prodHtml.includes("Local Dev Test Identity"), false);
  });

  it("renders GrantsPage with active/revoked delegations, org switcher, and 4-locale non-submission notice", () => {
    const delegations: Delegation[] = [
      {
        grantId: "dlg_1",
        consentId: "cns_1",
        subject: "usr_alice",
        agent: "a2a://assistant.example/agent/helper-1",
        agentSubtype: "personal_ai_agent",
        audience: "https://forms.example.org",
        tenant: "t_alpha",
        resource: "case:c_017",
        allowedActions: ["form.read", "draft.read", "draft.write", "submission.prepare"],
        allowedFields: ["renterName", "leaseStart"],
        issuedAt: "2026-12-25T10:00:00.000Z",
        expiresAt: "2026-12-25T12:00:00.000Z",
        consentVersion: "v1",
        allowsFormalSubmit: false,
        allowsSigning: false,
      },
      {
        grantId: "dlg_2",
        consentId: "cns_2",
        subject: "usr_alice",
        agent: "a2a://assistant.example/agent/old-bot",
        agentSubtype: "enterprise_ai_agent",
        audience: "https://forms.example.org",
        tenant: "t_alpha",
        resource: "case:c_010",
        allowedActions: ["draft.read"],
        allowedFields: ["renterName"],
        issuedAt: "2026-12-25T08:00:00.000Z",
        expiresAt: "2026-12-25T12:00:00.000Z",
        revokedAt: "2026-12-25T09:00:00.000Z",
        consentVersion: "v1",
        allowsFormalSubmit: false,
        allowsSigning: false,
      },
    ];

    for (const locale of ["zh-CN", "en", "ja", "es"] as const) {
      const copy = getIdentityConsoleCopy(locale);
      const html = renderToStaticMarkup(
        createElement(GrantsPage, {
          locale,
          delegations,
          nowMs: Date.UTC(2026, 11, 25, 11, 0, 0),
          organizations: [
            { tenantId: "t_alpha", organizationId: "org_a", displayName: "Alpha Org", roles: ["TENANT_ADMIN"], active: true },
            { tenantId: "t_beta", organizationId: "org_b", displayName: "Beta Org", roles: ["APPLICANT"], active: false },
          ],
        }),
      );
      assert.ok(html.includes(copy.aiNeverSubmitWarning));
      assert.ok(html.includes('data-grant-id="dlg_1"'));
      assert.ok(html.includes('data-testid="revoke-dlg_1"'));
      assert.equal(html.includes('data-testid="revoke-dlg_2"'), false);
      assert.ok(html.includes("Alpha Org"));
      assert.ok(html.includes("Beta Org"));
    }
  });

  it("renders ConfirmationSummaryCard with bound details, disables submit until acknowledged or when invalidated, and escapes HTML", async () => {
    const svc = new ConfirmationChallengeService({ clock: () => Date.UTC(2026, 11, 25, 10, 0, 0) });
    const challenge = await svc.createChallenge({
      snapshot: {
        tenantId: "t_alpha",
        userId: "usr_alice",
        recipientOrganization: "Org A <script>alert(1)</script>",
        formName: "Relocation Allowance",
        templateId: "tpl_reloc",
        templateVersion: "2.1.0",
        applicationId: "case_017",
        applicationVersion: 4,
        fields: { fullName: "Alice Lin", nationalId: "110101199001011234" },
        attachments: [
          {
            key: "signedProof",
            attachmentId: "att_1",
            fileName: "proof.pdf",
            mediaType: "application/pdf",
            sizeBytes: 2048,
            sha256: "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
          },
        ],
        dataPurpose: "Allowance payout",
        importantDeclarations: ["I confirm all entries are accurate."],
        resourceBoundaryKind: "formal_application",
        officialIntakeAuthorized: true,
      },
    });

    const unackedVm = buildConfirmationSummaryViewModel({
      locale: "en",
      challenge,
      acknowledgedDeclarations: false,
      nowMs: Date.UTC(2026, 11, 25, 10, 1, 0),
    });
    assert.equal(unackedVm.canConfirm, false);

    const html = renderToStaticMarkup(
      createElement(ConfirmationSummaryCard, {
        locale: "en",
        challenge,
        initialAcknowledged: true,
        nowMs: Date.UTC(2026, 11, 25, 10, 1, 0),
      }),
    );
    assert.ok(html.includes("tpl_reloc@2.1.0"));
    assert.ok(html.includes("case_017 (v4)"));
    assert.ok(html.includes("proof.pdf"));
    assert.ok(html.includes(challenge.payloadDigest));
    assert.equal(html.includes("<script>alert(1)</script>"), false);
    assert.equal(html.includes("110101199001011234"), false);
  });

  it("EX-08: renders OutboundContributionConsentCard and sends 0 network requests when user cancels", async () => {
    const preview = await buildSanitizedContributionPreview({
      actorChannel: "WEB",
      isTrustedWebSession: true,
      actorRoles: ["TENANT_ADMIN"],
      isOrganizationOwnedTemplate: true,
      targetServiceOrigin: "https://catalog.a2aform.org",
      kind: "blank_template",
      rawPayload: {
        title: "Public Onboarding Template",
        purpose: "Community reuse",
        jurisdiction: "GLOBAL",
        language: "zh-CN",
        category: "hr",
        license: {
          spdxId: "Apache-2.0",
          reusePolicy: "blank_redistributable",
          indexAllowed: true,
          redistributeOriginalAllowed: true,
          templateReuseAllowed: true,
          derivativeAllowed: true,
          translationAllowed: true,
          officialIntakeAuthorized: false,
        },
        sessionCookie: "__Host-a2aform=local_only",
        tenantId: "t_private",
      },
    });

    const html = renderToStaticMarkup(
      createElement(OutboundContributionConsentCard, { locale: "zh-CN", preview }),
    );
    assert.ok(html.includes("https://catalog.a2aform.org"));
    assert.ok(html.includes("sessionCookie"));
    assert.ok(html.includes("tenantId"));
    assert.equal(html.includes("local_only"), false);

    let sent = 0;
    const client = new WebIdentityConsoleClient({
      fetcher: async () => {
        sent += 1;
        return new Response("{}", { status: 202 });
      },
    });
    const canceled = await client.submitOutboundContribution({
      preview,
      userConfirmed: false,
      idempotencyKey: "idem_web_cancel",
    });
    assert.equal(canceled.sent, false);
    assert.equal(canceled.requestsSent, 0);
    assert.equal(sent, 0);
  });
});
