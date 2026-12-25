import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DomainError,
  applyContributionReviewDecision,
  applyLocalForkUpgradeDecision,
  assertSourceUsable,
  buildContributionOutboundPreview,
  checkOfflineCatalogStaleness,
  cloneTemplateToLocalFork,
  computeContentDigest,
  confirmAndBuildFormalSubmission,
  createContributionRecord,
  createImmutableTemplateVersion,
  deriveCapabilitiesFromLicense,
  evaluateForm,
  evaluateSameLinkBoundary,
  getSimulationScenario,
  instantiateOfficialInstance,
  isContributionPubliclyVisible,
  previewLocalForkUpgrade,
  reviseContributionRecord,
  revokeTemplateVersion,
  updateLocalForkDefinition,
  upgradeOfficialInstanceVersion,
  verifyDistributionPackage,
  type AgentDelegationGrant,
  type DistributionManifest,
  type FormDraftSpec,
  type FormSource,
  type TemplateLicense,
  type TrustedSigningKey,
} from "../index.ts";

const OPEN_LICENSE: TemplateLicense = {
  spdxId: "Apache-2.0",
  attribution: "A2A Form Open Authors",
  reusePolicy: "may_instantiate_after_review",
  indexAllowed: true,
  redistributeOriginalAllowed: true,
  templateReuseAllowed: true,
  derivativeAllowed: true,
  translationAllowed: true,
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

describe("G01 Explicit TH & EX Domain Acceptance Matrix", () => {
  it("TH-007 & EX-07: Org A clones onboarding, switches to onsite pickup (shippingAddress hidden & stripped), upstream upgrade preview/discard/adopt preserves fork & in-flight cases", () => {
    const upstreamDefV1 = structuredClone(getSimulationScenario("onboarding")!.definition);
    const upstreamV1 = createImmutableTemplateVersion({
      templateId: "tpl_global_onboarding",
      version: "1.0.0",
      versionNumber: 1,
      definition: upstreamDefV1,
      license: OPEN_LICENSE,
      publishedAt: "2026-12-25T00:00:00.000Z",
    });

    // Org A clones locally
    const fork0 = cloneTemplateToLocalFork(upstreamV1, {
      localTemplateId: "tpl_org_a_onboarding",
      authorId: "admin_org_a",
      ownerTenantId: "tenant_a",
      nowIso: "2026-12-25T00:10:00.000Z",
    });
    assert.notEqual(fork0.template.templateId, upstreamV1.templateId);
    assert.equal(fork0.template.forkMeta?.upstreamVersion, "1.0.0");

    // Org A customizes local fork: defaults equipmentPickup to onsite_pickup and adds org-specific badge field
    const customDef = structuredClone(fork0.definition);
    customDef.fields.push({
      key: "badgeColor",
      type: "select",
      label: { "zh-CN": "工牌颜色", en: "Badge Color", ja: "バッジ色", es: "Color de credencial" },
      required: false,
      options: [
        { value: "blue", label: { "zh-CN": "蓝", en: "Blue", ja: "青", es: "Azul" } },
      ],
    });
    const fork1 = updateLocalForkDefinition(fork0, customDef, "2026-12-25T00:20:00.000Z");

    // Upstream v1 remains 100% unchanged!
    assert.equal(upstreamV1.definition.fields.some((f) => f.key === "badgeColor"), false);
    assert.equal(fork1.definition.fields.some((f) => f.key === "badgeColor"), true);

    // Evaluate with onsite_pickup even when shippingAddress had stale value: NOT required and NOT emitted!
    const evalOnsite = evaluateForm(fork1.definition, {
      employeeName: "林夏",
      startDate: "2026-07-01",
      workMode: "remote",
      equipmentPickup: "onsite_pickup",
      shippingAddress: { country: "CN", city: "旧市", line1: "旧路99号", postalCode: "100000" },
      workEmail: "lin.xia@example.org",
      contactPhone: "+86 138 0013 8000",
      familyMembers: [{ memberName: "林远", relationship: "parent" }],
      badgeColor: "blue",
    });
    assert.equal(evalOnsite.passed, true);
    assert.equal("shippingAddress" in evalOnsite.sanitizedOutput, false);
    assert.equal(evalOnsite.sanitizedOutput.badgeColor, "blue");

    // Upstream publishes v2.0.0 adding an optional emergencyNote field
    const upstreamDefV2 = structuredClone(upstreamDefV1);
    upstreamDefV2.fields.push({
      key: "emergencyNote",
      type: "textarea",
      label: { "zh-CN": "紧急备注", en: "Emergency Note", ja: "緊急メモ", es: "Nota de emergencia" },
      required: false,
    });
    const upstreamV2 = createImmutableTemplateVersion({
      templateId: "tpl_global_onboarding",
      version: "2.0.0",
      versionNumber: 2,
      definition: upstreamDefV2,
      license: OPEN_LICENSE,
      publishedAt: "2026-12-25T01:00:00.000Z",
    });

    // Upgrade preview does NOT mutate fork1
    const preview = previewLocalForkUpgrade(fork1, upstreamV1, upstreamV2);
    assert.equal(preview.hasLocalCustomizations, true);
    assert.ok(preview.upstreamDiff.changes.some((c) => c.kind === "FIELD_ADDED" && c.path === "emergencyNote"));

    // Discard keeps fork1 untouched
    const discarded = applyLocalForkUpgradeDecision(fork1, upstreamV2, "discard", {
      nowIso: "2026-12-25T01:05:00.000Z",
    });
    assert.equal(discarded.template.forkMeta?.upstreamVersion, "1.0.0");
    assert.equal(discarded.definition.fields.some((f) => f.key === "badgeColor"), true);

    // Adopt without overwrite preserves local customizations and marks forkStatus="diverged"
    const adopted = applyLocalForkUpgradeDecision(fork1, upstreamV2, "adopt", {
      nowIso: "2026-12-25T01:10:00.000Z",
      overwriteLocalDefinition: false,
    });
    assert.equal(adopted.template.forkMeta?.upstreamVersion, "2.0.0");
    assert.equal(adopted.template.forkMeta?.forkStatus, "diverged");
    assert.equal(adopted.definition.fields.some((f) => f.key === "badgeColor"), true);
  });

  it("TH-010: upstream upgrade keeps existing instance on old version; admin-confirmed upgrade applies ONLY to new applications", () => {
    const defV1 = structuredClone(getSimulationScenario("onboarding")!.definition);
    const v1 = createImmutableTemplateVersion({
      templateId: "tpl_hr_onboard",
      version: "1.0.0",
      versionNumber: 1,
      definition: defV1,
      license: OPEN_LICENSE,
      publishedAt: "2026-12-25T00:00:00.000Z",
    });

    const instV1 = instantiateOfficialInstance({
      instanceId: "inst_hr_1",
      tenantId: "tenant_a",
      recipientName: "Acme HR",
      slug: "hr-onboard",
      templateVersion: v1,
      authRequirement: "organization",
    });

    // Historical draft locked to v1.0.0
    const oldDraft: FormDraftSpec = {
      draftId: "dr_old",
      boundaryKind: "formal_application",
      caseId: "case_old_1",
      instanceId: instV1.instanceId,
      applicantId: "emp_old",
      pinnedTemplateVersion: "1.0.0",
      version: 1,
      values: {
        employeeName: "林夏",
        startDate: "2026-07-01",
        workMode: "remote",
        equipmentPickup: "onsite_pickup",
        workEmail: "lin.xia@example.org",
        contactPhone: "+86 138 0013 8000",
        familyMembers: [{ memberName: "林远", relationship: "parent" }],
      },
      updatedAt: "2026-12-25T00:05:00.000Z",
    };

    // Upstream releases breaking v2.0.0 requiring a brand new mandatory field `costCenter`
    const defV2 = structuredClone(defV1);
    defV2.fields.push({
      key: "costCenter",
      type: "identifier",
      label: { "zh-CN": "成本中心", en: "Cost Center", ja: "コストセンター", es: "Centro de costos" },
      required: true,
    });
    const v2 = createImmutableTemplateVersion({
      templateId: "tpl_hr_onboard",
      version: "2.0.0",
      versionNumber: 2,
      definition: defV2,
      license: OPEN_LICENSE,
      publishedAt: "2026-12-25T01:00:00.000Z",
    });

    // Instance stays pinned on v1.0.0 until admin confirms
    assert.equal(instV1.pinnedTemplateVersion, "1.0.0");
    assert.throws(
      () => upgradeOfficialInstanceVersion(instV1, v2, { confirmedByAdmin: false, currentVersion: v1 }),
      (err: unknown) => err instanceof DomainError && err.code === "FORBIDDEN",
    );

    const upgraded = upgradeOfficialInstanceVersion(instV1, v2, {
      confirmedByAdmin: true,
      currentVersion: v1,
    });
    assert.equal(upgraded.instance.pinnedTemplateVersion, "2.0.0");
    assert.equal(upgraded.diff?.breaking, true);
    assert.equal(upgraded.existingApplicationsUnaffected, true);

    // Old draft still passes against its pinned v1.0.0 definition without `costCenter`!
    const oldSubmit = confirmAndBuildFormalSubmission({
      instance: upgraded.instance,
      draft: oldDraft,
      definition: v1.definition,
      actorChannel: "web",
      humanConfirmed: true,
      confirmationId: "cf_old",
      submissionId: "sub_old",
      receiptId: "rc_old",
      nowIso: "2026-12-25T01:05:00.000Z",
    });
    assert.equal(oldSubmit.submission.pinnedTemplateVersion, "1.0.0");
    assert.equal(oldSubmit.receipt.receiptId, "rc_old");

    // New draft under v2.0.0 MUST provide `costCenter`
    const newDraftMissingCostCenter: FormDraftSpec = {
      ...oldDraft,
      draftId: "dr_new",
      caseId: "case_new_2",
      pinnedTemplateVersion: "2.0.0",
    };
    assert.throws(
      () =>
        confirmAndBuildFormalSubmission({
          instance: upgraded.instance,
          draft: newDraftMissingCostCenter,
          definition: v2.definition,
          actorChannel: "web",
          humanConfirmed: true,
          confirmationId: "cf_new",
          submissionId: "sub_new",
          receiptId: "rc_new",
          nowIso: "2026-12-25T01:06:00.000Z",
        }),
      (err: unknown) => err instanceof DomainError && err.code === "VALIDATION_ERROR" && err.key === "costCenter",
    );
  });

  it("TH-011 & EX-14: revocation stops new clones/instantiations while historical receipts & existing forks remain intact; expired source guidance rejected; offline staleness flagged", () => {
    const v1 = createImmutableTemplateVersion({
      templateId: "tpl_rev_test",
      version: "1.0.0",
      versionNumber: 1,
      definition: structuredClone(getSimulationScenario("leave")!.definition),
      license: OPEN_LICENSE,
      publishedAt: "2026-12-25T00:00:00.000Z",
    });

    // Existing fork and historical receipt created before revocation
    const existingFork = cloneTemplateToLocalFork(v1, {
      localTemplateId: "fork_before_revoke",
      authorId: "admin_a",
      nowIso: "2026-12-25T00:05:00.000Z",
    });
    const inst = instantiateOfficialInstance({
      instanceId: "inst_rev",
      tenantId: "tenant_a",
      recipientName: "Org A",
      slug: "leave",
      templateVersion: v1,
      authRequirement: "organization",
    });
    const historical = confirmAndBuildFormalSubmission({
      instance: inst,
      draft: {
        draftId: "dr_hist",
        caseId: "case_hist",
        instanceId: inst.instanceId,
        applicantId: "emp_1",
        pinnedTemplateVersion: "1.0.0",
        version: 1,
        values: {
          employeeName: "María López",
          leaveType: "annual",
          startDate: "2026-07-06",
          endDate: "2026-07-08",
          handoverOwner: "Carlos Ruiz",
        },
        updatedAt: "2026-12-25T00:06:00.000Z",
      },
      definition: v1.definition,
      actorChannel: "web",
      humanConfirmed: true,
      confirmationId: "cf_hist",
      submissionId: "sub_hist",
      receiptId: "rc_hist",
      nowIso: "2026-12-25T00:07:00.000Z",
    });

    // Revoke upstream version
    const { revokedVersion, tombstone } = revokeTemplateVersion(
      v1,
      "Author withdrew template",
      "2026-12-25T02:00:00.000Z",
    );
    assert.equal(tombstone.resourceId, "tpl_rev_test");
    assert.equal(tombstone.freezeNewIntake, true);

    // New clones & instantiations blocked
    assert.throws(
      () =>
        cloneTemplateToLocalFork(revokedVersion, {
          localTemplateId: "fork_after_revoke",
          authorId: "admin_b",
          nowIso: "2026-12-25T02:01:00.000Z",
        }),
      (err: unknown) => err instanceof DomainError && err.code === "RESOURCE_REVOKED" && err.httpStatus === 410,
    );
    assert.throws(
      () =>
        instantiateOfficialInstance({
          instanceId: "inst_after_revoke",
          tenantId: "tenant_b",
          recipientName: "Org B",
          slug: "leave-b",
          templateVersion: revokedVersion,
          authRequirement: "organization",
        }),
      (err: unknown) => err instanceof DomainError && err.code === "RESOURCE_REVOKED",
    );

    // Historical receipt and existing local fork remain intact!
    assert.equal(historical.receipt.receiptId, "rc_hist");
    assert.equal(existingFork.template.templateId, "fork_before_revoke");

    // Expired FormSource rejects guidance use (TH-011)
    const expiredSource: FormSource = {
      sourceId: "src_old_2022",
      boundaryKind: "public_index",
      country: "US",
      title: "Expired 2022 Tax Guide",
      category: "tax",
      kind: "guide",
      lang: "en",
      url: "https://www.irs.gov/pub/2022",
      sourceOrigin: "irs.gov",
      expiresAt: "2025-12-31T00:00:00.000Z",
      reviewStatus: "historical",
    };
    assert.throws(
      () => assertSourceUsable(expiredSource, "2026-12-25T02:00:00.000Z"),
      (err: unknown) => err instanceof DomainError && err.code === "SOURCE_EXPIRED" && err.httpStatus === 410,
    );

    // Offline staleness detection (EX-14)
    const stale = checkOfflineCatalogStaleness("2026-12-20T00:00:00.000Z", "2026-12-25T00:00:00.000Z", 24);
    assert.equal(stale.stale, true);
    assert.equal(stale.hoursSinceLastSync, 120);
  });

  it("EX-06: rejects bad signature, untrusted key rotation, digest mismatch, wrong previousVersion, incompatible version, and oversized/unsafe package; accepts trusted rotated key", () => {
    const payloadObj = { templates: [{ id: "onboarding", version: "1.0.0" }] };
    const goodDigest = computeContentDigest(payloadObj);

    const trustedRoots = ["root-ca-2026"];
    const trustedKeys: TrustedSigningKey[] = [
      { keyId: "key-2026-01", status: "rotated_grace", trustedChainRoot: "root-ca-2026" },
      { keyId: "key-2026-02", status: "active", trustedChainRoot: "root-ca-2026" },
      { keyId: "key-revoked", status: "revoked", trustedChainRoot: "root-ca-2026" },
      { keyId: "key-rogue", status: "active", trustedChainRoot: "rogue-ca" },
    ];

    const baseManifest: DistributionManifest = {
      formatVersion: "a2aform.package.v1",
      packageId: "pkg_delta_2",
      packageKind: "delta_pack",
      packageVersion: "1.1.0",
      catalogVersion: "2",
      schemaVersion: "1.0.0",
      minimumClientVersion: "0.1.0",
      previousVersion: "1.0.0",
      templateCount: 1,
      generatedAt: "2026-12-25T00:00:00.000Z",
      expiresAt: "2026-12-26T00:00:00.000Z",
      publisher: "a2aform-catalog",
      source: "https://catalog.example.org",
      licenses: ["Apache-2.0"],
      contentDigest: goodDigest,
      contentLength: 512,
      signature: "sig-ok-key-2026-02",
      keyId: "key-2026-02",
      revokedItems: [],
    };

    const verifySig = (m: DistributionManifest, k: TrustedSigningKey) => m.signature === `sig-ok-${k.keyId}`;
    const baseOpts = {
      currentClientVersion: "0.2.0",
      supportedMajorSchemaVersion: 1,
      expectedPreviousVersion: "1.0.0",
      trustedKeys,
      trustedRoots,
      verifySignature: verifySig,
      payloadObject: payloadObj,
      nowIso: "2026-12-25T01:00:00.000Z",
    };

    // Valid active key passes
    assert.deepEqual(verifyDistributionPackage(baseManifest, baseOpts), { ok: true });
    // Valid rotated-grace key on trusted chain passes
    assert.deepEqual(
      verifyDistributionPackage({ ...baseManifest, keyId: "key-2026-01", signature: "sig-ok-key-2026-01" }, baseOpts),
      { ok: true },
    );

    // Wrong signature rejected
    assert.throws(
      () => verifyDistributionPackage({ ...baseManifest, signature: "bad-sig" }, baseOpts),
      (err: unknown) => err instanceof DomainError && err.code === "SIGNATURE_INVALID",
    );
    // Rogue chain key rejected
    assert.throws(
      () => verifyDistributionPackage({ ...baseManifest, keyId: "key-rogue", signature: "sig-ok-key-rogue" }, baseOpts),
      (err: unknown) => err instanceof DomainError && err.code === "SIGNATURE_INVALID",
    );
    // Revoked key rejected
    assert.throws(
      () => verifyDistributionPackage({ ...baseManifest, keyId: "key-revoked", signature: "sig-ok-key-revoked" }, baseOpts),
      (err: unknown) => err instanceof DomainError && err.code === "SIGNATURE_INVALID",
    );
    // Digest mismatch rejected
    assert.throws(
      () => verifyDistributionPackage({ ...baseManifest, contentDigest: "sha256:deadbeef" }, baseOpts),
      (err: unknown) => err instanceof DomainError && err.code === "DIGEST_MISMATCH",
    );
    // Wrong previousVersion rejected
    assert.throws(
      () => verifyDistributionPackage({ ...baseManifest, previousVersion: "0.9.0" }, baseOpts),
      (err: unknown) => err instanceof DomainError && err.code === "REVISION_CONFLICT",
    );
    // Incompatible major schemaVersion rejected
    assert.throws(
      () => verifyDistributionPackage({ ...baseManifest, schemaVersion: "2.0.0" }, baseOpts),
      (err: unknown) => err instanceof DomainError && err.code === "INCOMPATIBLE_PACKAGE_VERSION",
    );
    // Client below minimumClientVersion rejected
    assert.throws(
      () => verifyDistributionPackage({ ...baseManifest, minimumClientVersion: "1.0.0" }, baseOpts),
      (err: unknown) => err instanceof DomainError && err.code === "INCOMPATIBLE_PACKAGE_VERSION",
    );
    // Oversized contentLength rejected
    assert.throws(
      () => verifyDistributionPackage({ ...baseManifest, contentLength: 999_999_999 }, baseOpts),
      (err: unknown) => err instanceof DomainError && err.code === "PAYLOAD_TOO_LARGE",
    );
    // Forbidden embedded credentials/script rejected
    const badPayload = { templates: [], tenantSecret: "leaked" };
    assert.throws(
      () =>
        verifyDistributionPackage(
          { ...baseManifest, contentDigest: computeContentDigest(badPayload) },
          { ...baseOpts, payloadObject: badPayload },
        ),
      (err: unknown) => err instanceof DomainError && err.code === "UNSAFE_OUTBOUND_CONTENT",
    );
  });

  it("EX-10: pending invisible, author self-review blocked, changes requested -> rev 2 under same ID, stale rev 1 decision rejected, independent reviewer approves rev 2", () => {
    const preview = buildContributionOutboundPreview(
      {
        kind: "blank_template",
        title: "公司入职现场领用版",
        purpose: "企业新员工入职",
        jurisdiction: "GLOBAL",
        language: "zh-CN",
        category: "hr",
        license: OPEN_LICENSE,
        blankDefinition: structuredClone(getSimulationScenario("onboarding")!.definition),
      },
      "https://catalog.example.org",
    );

    const rev1 = createContributionRecord({
      contributionId: "ctb_ex10",
      contributorId: "author_a",
      preview,
      nowIso: "2026-12-25T00:00:00.000Z",
    });
    assert.equal(isContributionPubliclyVisible(rev1), false);

    // Self-review forbidden
    assert.throws(
      () =>
        applyContributionReviewDecision(rev1, {
          reviewId: "r_self",
          reviewerId: "author_a",
          reviewedRevision: 1,
          decision: "APPROVE",
          reason: "self approve",
          nowIso: "2026-12-25T00:01:00.000Z",
        }),
      (err: unknown) => err instanceof DomainError && err.code === "SELF_REVIEW_FORBIDDEN" && err.httpStatus === 403,
    );

    // Reviewer 1 requests changes
    const { contribution: changesReq } = applyContributionReviewDecision(rev1, {
      reviewId: "r_1",
      reviewerId: "reviewer_1",
      reviewedRevision: 1,
      decision: "REQUEST_CHANGES",
      reason: "Clarify attribution",
      nowIso: "2026-12-25T00:02:00.000Z",
    });
    assert.equal(changesReq.status, "CHANGES_REQUESTED");
    assert.equal(isContributionPubliclyVisible(changesReq), false);

    // Author resubmits under SAME contributionId as revision 2
    const rev2 = reviseContributionRecord(
      changesReq,
      "author_a",
      1,
      { title: "公司入职现场领用版（已补充署名）" },
      "2026-12-25T00:03:00.000Z",
    );
    assert.equal(rev2.contributionId, rev1.contributionId);
    assert.equal(rev2.revision, 2);
    assert.equal(rev2.status, "SUBMITTED");

    // Stale rev 1 decision cannot overwrite rev 2!
    assert.throws(
      () =>
        applyContributionReviewDecision(rev2, {
          reviewId: "r_stale",
          reviewerId: "reviewer_2",
          reviewedRevision: 1,
          decision: "APPROVE",
          reason: "stale approval",
          nowIso: "2026-12-25T00:04:00.000Z",
        }),
      (err: unknown) => err instanceof DomainError && err.code === "REVISION_CONFLICT" && err.httpStatus === 409,
    );

    // Independent reviewer 2 approves rev 2 -> published
    const { contribution: published } = applyContributionReviewDecision(rev2, {
      reviewId: "r_2",
      reviewerId: "reviewer_2",
      reviewedRevision: 2,
      decision: "APPROVE",
      reason: "Clean and verified",
      nowIso: "2026-12-25T00:05:00.000Z",
    });
    assert.equal(published.status, "PUBLISHED");
    assert.equal(isContributionPubliclyVisible(published), true);

    // Rejected contribution never gets published
    const rejSource = createContributionRecord({
      contributionId: "ctb_rej",
      contributorId: "author_x",
      preview,
      nowIso: "2026-12-25T00:00:00.000Z",
    });
    const { contribution: rejected } = applyContributionReviewDecision(rejSource, {
      reviewId: "r_rej",
      reviewerId: "reviewer_1",
      reviewedRevision: 1,
      decision: "REJECT",
      reason: "Invalid license",
      nowIso: "2026-12-25T00:01:00.000Z",
    });
    assert.equal(isContributionPubliclyVisible(rejected), false);
  });

  it("TH-005 & EX-15: same link across Web, MCP, and A2A enforces practice/index boundaries, AI non-signing, and immediate delegation revocation", () => {
    const publicVisaTarget = {
      resourceId: "us-ds160",
      boundaryKind: "simulation_practice" as const,
      license: PRACTICE_ONLY_LICENSE,
      capabilities: deriveCapabilitiesFromLicense("simulation_practice", PRACTICE_ONLY_LICENSE, {
        hasSourceUrl: true,
      }),
    };

    // Public affairs practice resource rejects formal submission across web, mcp, AND a2a!
    for (const channel of ["web", "mcp", "a2a"] as const) {
      const d = evaluateSameLinkBoundary(publicVisaTarget, {
        channel,
        action: "confirm_submit",
        humanConfirmedOnTrustedWeb: true,
        nowIso: "2026-12-25T03:00:00.000Z",
      });
      assert.equal(d.allowed, false);
      assert.equal(d.errorCode, "SIMULATION_ONLY");

      const up = evaluateSameLinkBoundary(publicVisaTarget, {
        channel,
        action: "upgrade_simulation_to_formal",
        nowIso: "2026-12-25T03:00:00.000Z",
      });
      assert.equal(up.allowed, false);
      assert.equal(up.errorCode, "SIMULATION_ONLY");
    }

    // Official instance: web human can confirm; MCP & A2A can prepare_draft with valid grant, NEVER confirm_submit or submit_contribution
    const officialTarget = {
      resourceId: "inst_reloc",
      boundaryKind: "official_instance" as const,
      license: OPEN_LICENSE,
      capabilities: deriveCapabilitiesFromLicense("official_instance", OPEN_LICENSE, {
        instanceAuthorizedByTenant: true,
      }),
    };
    const activeGrant: AgentDelegationGrant = {
      grantId: "g_1",
      subject: "emp_1",
      agent: "a2a:assistant.example.org/helper",
      audience: "https://forms.example.org",
      tenant: "tenant_a",
      resource: "inst_reloc",
      allowedActions: ["draft.write"],
      allowedFields: ["leaseNo"],
      issuedAt: "2026-12-25T02:00:00.000Z",
      expiresAt: "2026-12-25T04:00:00.000Z",
      consentVersion: "1",
    };

    assert.equal(
      evaluateSameLinkBoundary(officialTarget, {
        channel: "mcp",
        action: "prepare_draft",
        delegationGrant: activeGrant,
        nowIso: "2026-12-25T03:00:00.000Z",
      }).allowed,
      true,
    );
    assert.equal(
      evaluateSameLinkBoundary(officialTarget, {
        channel: "mcp",
        action: "confirm_submit",
        delegationGrant: activeGrant,
        humanConfirmedOnTrustedWeb: true,
        nowIso: "2026-12-25T03:00:00.000Z",
      }).allowed,
      false,
    );
    assert.equal(
      evaluateSameLinkBoundary(officialTarget, {
        channel: "a2a",
        action: "submit_contribution",
        delegationGrant: activeGrant,
        humanConfirmedOnTrustedWeb: true,
        nowIso: "2026-12-25T03:00:00.000Z",
      }).allowed,
      false,
    );
    assert.equal(
      evaluateSameLinkBoundary(officialTarget, {
        channel: "web",
        action: "confirm_submit",
        humanConfirmedOnTrustedWeb: true,
        nowIso: "2026-12-25T03:00:00.000Z",
      }).allowed,
      true,
    );

    // Revoking delegation takes effect IMMEDIATELY
    const revokedGrant: AgentDelegationGrant = {
      ...activeGrant,
      revokedAt: "2026-12-25T03:00:01.000Z",
    };
    const afterRevoke = evaluateSameLinkBoundary(officialTarget, {
      channel: "a2a",
      action: "prepare_draft",
      delegationGrant: revokedGrant,
      nowIso: "2026-12-25T03:00:02.000Z",
    });
    assert.equal(afterRevoke.allowed, false);
    assert.equal(afterRevoke.errorCode, "FORBIDDEN");
  });
});
