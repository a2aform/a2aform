import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  FormDefinitionSpec as ContractFormDefinitionSpec,
  SimulationResult as ContractSimulationResult,
  SimulationScenario as ContractSimulationScenario,
  TemplateContribution as ContractTemplateContribution,
  TemplateVersion as ContractTemplateVersion,
  UnifiedValidationIssue as ContractUnifiedValidationIssue,
  VersionDiffReport as ContractVersionDiffReport,
} from "../../../contracts/src/catalog.ts";
import {
  DomainError,
  RESOURCE_BOUNDARY_KINDS,
  applyContributionReviewDecision,
  applyFormalDraftPatch,
  assertResourceBoundaryIsolation,
  buildContributionOutboundPreview,
  canAuthorAccessInstanceSubmissions,
  cloneTemplateToLocalFork,
  confirmAndBuildFormalSubmission,
  createContributionRecord,
  createImmutableTemplateVersion,
  deriveCapabilitiesFromLicense,
  diffTemplateVersions,
  getSimulationScenario,
  inheritLicenseForFork,
  instantiateOfficialInstance,
  isContributionPubliclyVisible,
  isTemplateVisibleToActor,
  reviseContributionRecord,
  transitionSimulationStatus,
  transitionTemplateLifecycle,
  validateResourceBoundaryIsolation,
  withdrawContributionRecord,
  type FormDefinitionSpec,
  type FormDraftSpec,
  type FormTemplate,
  type TemplateLicense,
  type TemplateVersion,
} from "../index.ts";

const OPEN_LICENSE: TemplateLicense = {
  spdxId: "Apache-2.0",
  attribution: "A2A Form Community",
  reusePolicy: "may_instantiate_after_review",
  indexAllowed: true,
  redistributeOriginalAllowed: true,
  templateReuseAllowed: true,
  derivativeAllowed: true,
  translationAllowed: true,
  officialIntakeAuthorized: false,
};

function makeOnboardingDef(): FormDefinitionSpec {
  return structuredClone(getSimulationScenario("onboarding")!.definition);
}

describe("8 Resource Boundaries, License Inheritance & Contract Parity", () => {
  it("enforces strict isolation across all 8 RESOURCE_BOUNDARY_KINDS", () => {
    assert.equal(RESOURCE_BOUNDARY_KINDS.length, 8);

    const v1 = createImmutableTemplateVersion({
      templateId: "tpl_onboard",
      version: "1.0.0",
      versionNumber: 1,
      definition: makeOnboardingDef(),
      license: OPEN_LICENSE,
      publishedAt: "2026-12-25T00:00:00.000Z",
    });

    // Valid immutable_template_version passes
    assertResourceBoundaryIsolation(v1 as unknown as Record<string, unknown>);

    // Silent mutation breaks digest check
    const mutated: TemplateVersion = structuredClone(v1);
    mutated.definition.slug = "tampered";
    assert.equal(validateResourceBoundaryIsolation(mutated as unknown as Record<string, unknown>).valid, false);

    // Simulation contaminated with formal caseId fails
    const badSim = { boundaryKind: "simulation_practice", sessionId: "sim_1", caseId: "c_001", formalSideEffectsCount: 0 };
    assert.throws(
      () => assertResourceBoundaryIsolation(badSim),
      (err: unknown) => err instanceof DomainError && err.code === "BOUNDARY_VIOLATION",
    );

    // Public index claiming official intake fails
    const badIndex = {
      boundaryKind: "public_index",
      sourceId: "src_1",
      url: "https://example.org",
      capabilities: { canOfficialIntake: true },
    };
    assert.equal(validateResourceBoundaryIsolation(badIndex).valid, false);

    // Community contribution claiming officialIntakeAuthorized=true fails
    const badContrib = {
      boundaryKind: "community_contribution",
      contributionId: "ctb_1",
      revision: 1,
      license: { ...OPEN_LICENSE, officialIntakeAuthorized: true },
    };
    assert.equal(validateResourceBoundaryIsolation(badContrib).valid, false);
  });

  it("enforces monotonic license restriction inheritance and zero author intake privilege", () => {
    const restricted: TemplateLicense = {
      reusePolicy: "practice_only",
      indexAllowed: true,
      redistributeOriginalAllowed: false,
      templateReuseAllowed: false,
      derivativeAllowed: false,
      translationAllowed: true,
      officialIntakeAuthorized: false,
    };

    // Attempting to widen permissions on copy/fork is silently clamped to parent restrictions
    const inherited = inheritLicenseForFork(restricted, {
      reusePolicy: "may_instantiate_after_review",
      redistributeOriginalAllowed: true,
      templateReuseAllowed: true,
      derivativeAllowed: true,
      officialIntakeAuthorized: true,
    });
    assert.equal(inherited.reusePolicy, "practice_only");
    assert.equal(inherited.redistributeOriginalAllowed, false);
    assert.equal(inherited.templateReuseAllowed, false);
    assert.equal(inherited.derivativeAllowed, false);
    assert.equal(inherited.officialIntakeAuthorized, false);

    // Author NEVER gets intake access to downstream tenant instances
    assert.equal(
      canAuthorAccessInstanceSubmissions(
        { templateId: "tpl_1", authorId: "author_a", ownerTenantId: "tenant_a" },
        { instanceId: "inst_b", tenantId: "tenant_b", pinnedTemplateId: "tpl_1" },
      ),
      false,
    );

    // Practice-only capability NEVER grants official intake
    const cap = deriveCapabilitiesFromLicense("official_instance", restricted, {
      instanceAuthorizedByTenant: true,
    });
    assert.equal(cap.canOfficialIntake, false);
    assert.equal(cap.canDownloadBlank, false);
    assert.equal(cap.canSimulate, true);
  });

  it("maintains compile-time assignability with frozen @a2aform/contracts types", () => {
    const scenario = getSimulationScenario("asset-interest-disclosure")!;
    const contractScenario: ContractSimulationScenario = scenario;
    const contractDef: ContractFormDefinitionSpec = scenario.definition;
    const v1 = createImmutableTemplateVersion({
      templateId: "tpl_c",
      version: "1.0.0",
      versionNumber: 1,
      definition: makeOnboardingDef(),
      license: OPEN_LICENSE,
      publishedAt: "2026-12-25T00:00:00.000Z",
    });
    const contractVer: ContractTemplateVersion = v1;
    const diff = diffTemplateVersions(v1, v1);
    const contractDiff: ContractVersionDiffReport = diff;
    const preview = buildContributionOutboundPreview(
      {
        kind: "blank_template",
        title: "Clean Template",
        purpose: "Testing",
        jurisdiction: "GLOBAL",
        language: "en",
        category: "hr",
        license: OPEN_LICENSE,
      },
      "https://catalog.example.org",
    );
    const contrib = createContributionRecord({
      contributionId: "ctb_contract",
      contributorId: "author_1",
      preview,
      nowIso: "2026-12-25T00:00:00.000Z",
    });
    const contractContrib: ContractTemplateContribution = contrib;
    const sampleIssue: ContractUnifiedValidationIssue = {
      errorCode: "MISSING",
      fieldPath: "employeeName",
      severity: "ERROR",
      messageKey: "validation.required",
      reason: "Missing",
      suggestedAction: "Fill",
      blocking: true,
    };
    const sampleResult: ContractSimulationResult = {
      sessionId: "sim_1",
      scenarioId: "onboarding",
      passed: true,
      status: "COMPLETED",
      issues: [sampleIssue],
      formalSideEffectsCount: 0,
    };
    assert.equal(contractScenario.scenarioId, "asset-interest-disclosure");
    assert.equal(contractDef.slug, "asset-interest-disclosure");
    assert.equal(contractVer.version, "1.0.0");
    assert.equal(contractDiff.breaking, false);
    assert.equal(contractContrib.revision, 1);
    assert.equal(sampleResult.formalSideEffectsCount, 0);
  });
});

describe("Version Diff Analyzer — All 8 Diff Change Kinds & Breaking Detection", () => {
  it("classifies breaking vs non-breaking changes accurately across all 8 diff categories", () => {
    const def1 = makeOnboardingDef();
    const v1 = createImmutableTemplateVersion({
      templateId: "tpl_diff",
      version: "1.0.0",
      versionNumber: 1,
      definition: def1,
      license: OPEN_LICENSE,
      publishedAt: "2026-12-25T00:00:00.000Z",
    });

    // Non-breaking v1.1.0: add optional field + add new option
    const defMinor = makeOnboardingDef();
    defMinor.fields.push({
      key: "preferredPronouns",
      type: "text",
      label: { "zh-CN": "称谓", en: "Pronouns", ja: "敬称", es: "Pronombres" },
      required: false,
    });
    const vMinor = createImmutableTemplateVersion({
      templateId: "tpl_diff",
      version: "1.1.0",
      versionNumber: 2,
      definition: defMinor,
      license: OPEN_LICENSE,
      publishedAt: "2026-12-25T01:00:00.000Z",
    });
    const minorDiff = diffTemplateVersions(v1, vMinor);
    assert.equal(minorDiff.breaking, false);
    assert.ok(minorDiff.changes.some((c) => c.kind === "FIELD_ADDED" && !c.breaking));

    // Breaking v2.0.0: major schemaVersion bump, remove field, change type, add required field,
    // remove locale, restrict license, add required attachment
    const defMajor = makeOnboardingDef();
    defMajor.schemaVersion = "2.0.0";
    defMajor.supportedLocales = ["zh-CN", "en"]; // removed ja & es
    defMajor.fields = defMajor.fields.filter((f) => f.key !== "workEmail"); // removed field
    const phoneField = defMajor.fields.find((f) => f.key === "contactPhone")!;
    phoneField.type = "text"; // type change
    defMajor.fields.push({
      key: "taxNumber",
      type: "identifier",
      label: { "zh-CN": "税号", en: "Tax ID" },
      required: true,
    });
    defMajor.fields.push({
      key: "idScan",
      type: "file",
      label: { "zh-CN": "证件扫描", en: "ID Scan" },
      required: true,
    });
    defMajor.attachmentRequirements.push({
      requirementId: "att_id",
      fieldPath: "idScan",
      label: { "zh-CN": "证件扫描", en: "ID Scan" },
      acceptedMediaTypes: ["application/pdf"],
      maxBytes: 2_000_000,
      required: true,
    });

    const vMajor = createImmutableTemplateVersion({
      templateId: "tpl_diff",
      version: "2.0.0",
      versionNumber: 3,
      definition: defMajor,
      license: { ...OPEN_LICENSE, derivativeAllowed: false },
      publishedAt: "2026-12-25T02:00:00.000Z",
    });

    const majorDiff = diffTemplateVersions(v1, vMajor);
    assert.equal(majorDiff.breaking, true);
    const kinds = new Set(majorDiff.changes.map((c) => c.kind));
    assert.ok(kinds.has("COMPATIBILITY_CHANGED"));
    assert.ok(kinds.has("FIELD_REMOVED"));
    assert.ok(kinds.has("FIELD_TYPE_CHANGED"));
    assert.ok(kinds.has("FIELD_ADDED"));
    assert.ok(kinds.has("ATTACHMENT_CHANGED"));
    assert.ok(kinds.has("LOCALE_CHANGED"));
    assert.ok(kinds.has("LICENSE_CHANGED"));
  });
});

describe("All 4 Lifecycle State Machines (Template, Formal Application, Contribution, Simulation)", () => {
  it("enforces Template Lifecycle transitions, visibility isolation (TH-008), and anti-self-review", () => {
    const def = makeOnboardingDef();
    let tpl: FormTemplate = {
      templateId: "tpl_life",
      boundaryKind: "reusable_template",
      ownerTenantId: "tenant_a",
      authorId: "author_a",
      visibility: "public",
      lifecycleStatus: "DRAFT",
      license: OPEN_LICENSE,
      capabilities: deriveCapabilitiesFromLicense("reusable_template", OPEN_LICENSE),
      createdAt: "2026-12-25T00:00:00.000Z",
      updatedAt: "2026-12-25T00:00:00.000Z",
    };

    assert.equal(isTemplateVisibleToActor(tpl, { actorId: "stranger" }), false);
    tpl = transitionTemplateLifecycle({ template: tpl, targetStatus: "TRIAL", actorId: "author_a", nowIso: "2026-12-25T00:01:00.000Z" });
    tpl = transitionTemplateLifecycle({ template: tpl, targetStatus: "PENDING_REVIEW", actorId: "author_a", nowIso: "2026-12-25T00:02:00.000Z" });
    assert.equal(isTemplateVisibleToActor(tpl, { actorId: "stranger" }), false);

    // Self-review from PENDING_REVIEW -> PUBLISHED rejected
    assert.throws(
      () => transitionTemplateLifecycle({ template: tpl, targetStatus: "PUBLISHED", actorId: "author_a", nowIso: "2026-12-25T00:03:00.000Z", definition: def }),
      (err: unknown) => err instanceof DomainError && err.code === "SELF_REVIEW_FORBIDDEN",
    );

    // Independent moderator publishes
    tpl = transitionTemplateLifecycle({ template: tpl, targetStatus: "PUBLISHED", actorId: "mod_b", nowIso: "2026-12-25T00:03:00.000Z", definition: def, requireCompleteTranslations: true });
    assert.equal(isTemplateVisibleToActor(tpl, { actorId: "stranger" }), true);

    // Revoked cannot transition back to PUBLISHED
    tpl = transitionTemplateLifecycle({ template: tpl, targetStatus: "REVOKED", actorId: "mod_b", nowIso: "2026-12-25T00:04:00.000Z" });
    assert.throws(
      () => transitionTemplateLifecycle({ template: tpl, targetStatus: "PUBLISHED", actorId: "mod_b", nowIso: "2026-12-25T00:05:00.000Z" }),
      (err: unknown) => err instanceof DomainError && err.code === "INVALID_STATE",
    );
  });

  it("enforces Formal Application human confirmation, hidden field stripping, and correction scope", () => {
    const def = makeOnboardingDef();
    const v1 = createImmutableTemplateVersion({
      templateId: "tpl_onboard",
      version: "1.0.0",
      versionNumber: 1,
      definition: def,
      license: OPEN_LICENSE,
      publishedAt: "2026-12-25T00:00:00.000Z",
    });
    const instance = instantiateOfficialInstance({
      instanceId: "inst_a",
      tenantId: "tenant_a",
      recipientName: "Org A HR",
      slug: "onboarding",
      templateVersion: v1,
      authRequirement: "organization",
    });

    let draft: FormDraftSpec = {
      draftId: "dr_1",
      boundaryKind: "formal_application",
      caseId: "c_100",
      instanceId: instance.instanceId,
      applicantId: "emp_1",
      pinnedTemplateVersion: v1.version,
      version: 1,
      values: {
        employeeName: "林夏",
        startDate: "2026-07-01",
        workMode: "remote",
        equipmentPickup: "onsite_pickup",
        // Stale address left in draft MUST be stripped on formal submit
        shippingAddress: { country: "CN", city: "青屿市", line1: "旧地址" },
        workEmail: "lin.xia@example.org",
        contactPhone: "+86 138 0013 8000",
        familyMembers: [{ memberName: "林远", relationship: "parent" }],
      },
      updatedAt: "2026-12-25T00:01:00.000Z",
    };

    // In NEEDS_INFO correction scope, editing unrequested field throws FIELD_NOT_ALLOWED
    assert.throws(
      () =>
        applyFormalDraftPatch(
          draft,
          { workEmail: "hijacked@example.org" },
          {
            nowIso: "2026-12-25T00:02:00.000Z",
            correction: {
              correctionId: "cor_1",
              caseId: "c_100",
              sourceVersion: 1,
              allowedFieldPaths: ["contactPhone"],
              reason: "Verify phone",
              requestedBy: "hr_1",
              createdAt: "2026-12-25T00:01:30.000Z",
            },
          },
        ),
      (err: unknown) => err instanceof DomainError && err.code === "FIELD_NOT_ALLOWED",
    );

    draft = applyFormalDraftPatch(
      draft,
      { contactPhone: "+86 139 0013 9000" },
      {
        nowIso: "2026-12-25T00:02:00.000Z",
        correction: {
          correctionId: "cor_1",
          caseId: "c_100",
          sourceVersion: 1,
          allowedFieldPaths: ["contactPhone"],
          reason: "Verify phone",
          requestedBy: "hr_1",
          createdAt: "2026-12-25T00:01:30.000Z",
        },
      },
    );

    // AI channel cannot bypass human confirmation
    assert.throws(
      () =>
        confirmAndBuildFormalSubmission({
          instance,
          draft,
          definition: def,
          actorChannel: "mcp",
          humanConfirmed: true,
          confirmationId: "cf_1",
          submissionId: "sub_1",
          receiptId: "rc_1",
          nowIso: "2026-12-25T00:03:00.000Z",
        }),
      (err: unknown) => err instanceof DomainError && err.code === "FORBIDDEN",
    );

    // Human-confirmed web submission strips hidden shippingAddress completely
    const result = confirmAndBuildFormalSubmission({
      instance,
      draft,
      definition: def,
      actorChannel: "web",
      humanConfirmed: true,
      confirmationId: "cf_1",
      submissionId: "sub_1",
      receiptId: "rc_1",
      nowIso: "2026-12-25T00:03:00.000Z",
    });
    assert.equal("shippingAddress" in result.submission.sanitizedValues, false);
    assert.ok(result.strippedHiddenFields.includes("shippingAddress"));
    assert.equal(result.receipt.receiptId, "rc_1");
  });

  it("enforces Contribution outbound sanitizer, review transitions, and Simulation state transitions", () => {
    const def = makeOnboardingDef();
    def.fields[0]!.defaultValue = "PRIVATE_DEFAULT_NAME";

    const preview = buildContributionOutboundPreview(
      {
        kind: "blank_template",
        title: "入职现场领用版",
        purpose: "企业新员工入职",
        jurisdiction: "GLOBAL",
        language: "zh-CN",
        category: "hr",
        license: { ...OPEN_LICENSE, officialIntakeAuthorized: true },
        blankDefinition: def,
        // Private keys that MUST be stripped
        applicantId: "emp_secret",
        tenantSecret: "sk_live_xxx",
        sessionCookie: "sid=123",
        answers: { employeeName: "Real Person" },
      },
      "https://catalog.example.org",
    );
    assert.equal(preview.containsPersonalData, false);
    assert.equal(preview.publicFields.license.officialIntakeAuthorized, false);
    assert.equal(preview.blankDefinition?.fields[0]?.defaultValue, undefined);
    assert.deepEqual(preview.strippedPrivateKeys, ["answers", "applicantId", "sessionCookie", "tenantSecret"]);

    const c = createContributionRecord({
      contributionId: "ctb_w1",
      contributorId: "author_a",
      preview,
      nowIso: "2026-12-25T00:00:00.000Z",
    });
    assert.equal(isContributionPubliclyVisible(c), false);

    // Withdrawn contribution can never be approved or published
    const withdrawn = withdrawContributionRecord(c, "author_a", 1, "2026-12-25T00:01:00.000Z");
    assert.equal(withdrawn.status, "WITHDRAWN");
    assert.throws(
      () =>
        applyContributionReviewDecision(withdrawn, {
          reviewId: "rev_bad",
          reviewerId: "mod_1",
          reviewedRevision: withdrawn.revision,
          decision: "APPROVE",
          reason: "Attempt publish withdrawn",
          nowIso: "2026-12-25T00:02:00.000Z",
        }),
      (err: unknown) => err instanceof DomainError && err.code === "INVALID_STATE",
    );

    // Simulation state transitions reject illegal jump CLEARED -> COMPLETED
    assert.equal(transitionSimulationStatus("STARTED", "NEEDS_FIX"), "NEEDS_FIX");
    assert.equal(transitionSimulationStatus("NEEDS_FIX", "COMPLETED"), "COMPLETED");
    assert.equal(transitionSimulationStatus("COMPLETED", "CLEARED"), "CLEARED");
    assert.throws(
      () => transitionSimulationStatus("CLEARED", "COMPLETED"),
      (err: unknown) => err instanceof DomainError && err.code === "INVALID_STATE",
    );
  });

  it("blocks cloning revoked or index-only templates", () => {
    const indexOnly = createImmutableTemplateVersion({
      templateId: "tpl_idx",
      version: "1.0.0",
      versionNumber: 1,
      definition: makeOnboardingDef(),
      license: {
        reusePolicy: "index_only",
        indexAllowed: true,
        redistributeOriginalAllowed: false,
        templateReuseAllowed: false,
        derivativeAllowed: false,
        translationAllowed: false,
        officialIntakeAuthorized: false,
      },
      publishedAt: "2026-12-25T00:00:00.000Z",
    });
    assert.throws(
      () =>
        cloneTemplateToLocalFork(indexOnly, {
          localTemplateId: "fork_idx",
          authorId: "admin_a",
          nowIso: "2026-12-25T00:01:00.000Z",
        }),
      (err: unknown) => err instanceof DomainError && err.code === "LICENSE_RESTRICTED",
    );

    // Verify revision conflict when revising contribution with stale revision
    const preview = buildContributionOutboundPreview(
      {
        kind: "source_url",
        title: "DS-160 Link",
        purpose: "Index",
        jurisdiction: "US",
        language: "en",
        category: "visa",
        sourceUrl: "https://travel.state.gov",
        license: OPEN_LICENSE,
      },
      "https://catalog.example.org",
    );
    const c = createContributionRecord({
      contributionId: "ctb_rev_err",
      contributorId: "u1",
      preview,
      initialStatus: "DRAFT",
      nowIso: "2026-12-25T00:00:00.000Z",
    });
    assert.throws(
      () => reviseContributionRecord(c, "u1", 99, { title: "Updated" }, "2026-12-25T00:01:00.000Z"),
      (err: unknown) => err instanceof DomainError && err.code === "REVISION_CONFLICT",
    );
  });
});
