/**
 * G08 Visual Builder, Declarative Rules, Lifecycle, Version Pinning & Multi-Org Isolation Suite
 * Covers: TH-006, TH-007, TH-008, TH-009, TH-010, TH-011, EX-07.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { FormDefinitionSpec } from "../../packages/contracts/src/index.ts";
import {
  createThreeInstanceTopology,
  detectRuleCycles,
  makeDefaultOnboardingDefinition,
} from "./harness/index.ts";

describe("TH-006..TH-011 & EX-07: Form designer, cyclic rules, local fork, version pinning & revocation", () => {
  it("TH-006: building from blank with cyclic visibility/requirement rules blocks publish and names cycle fields", async () => {
    const { selfHostedA, roles } = await createThreeInstanceTopology({ syntheticCatalogCount: 200 });
    const cyclicDef: FormDefinitionSpec = {
      schemaVersion: "1.0.0",
      slug: "blank-onboarding-cyclic",
      title: { "zh-CN": "空白入职表", en: "Blank Onboarding", ja: "入社表", es: "Incorporación" },
      jurisdiction: "GLOBAL",
      category: "hr",
      sourceLocale: "zh-CN",
      supportedLocales: ["zh-CN", "en", "ja", "es"],
      defaultLocale: "zh-CN",
      sections: [{ sectionId: "s1", title: { "zh-CN": "主区块", en: "Main", ja: "メイン", es: "Principal" }, fieldKeys: ["fieldA", "fieldB", "fieldC"] }],
      fields: [
        { key: "fieldA", type: "text", label: { "zh-CN": "字段A", en: "Field A", ja: "A", es: "Campo A" }, required: true },
        { key: "fieldB", type: "text", label: { "zh-CN": "字段B", en: "Field B", ja: "B", es: "Campo B" }, required: false },
        { key: "fieldC", type: "text", label: { "zh-CN": "字段C", en: "Field C", ja: "C", es: "Campo C" }, required: false },
      ],
      visibilityRules: [
        { ruleId: "r1", targetPath: "fieldA", condition: { op: "equals", fieldPath: "fieldB", value: "yes" } },
        { ruleId: "r2", targetPath: "fieldB", condition: { op: "equals", fieldPath: "fieldC", value: "yes" } },
      ],
      requirementRules: [
        { ruleId: "r3", targetPath: "fieldC", condition: { op: "equals", fieldPath: "fieldA", value: "yes" } },
      ],
      validationRules: [],
      attachmentRequirements: [],
    };

    const cycle = detectRuleCycles(cyclicDef);
    assert.equal(cycle.hasCycle, true);
    assert.deepEqual(cycle.cycleFields, ["fieldA", "fieldB", "fieldC"]);

    assert.throws(
      () =>
        selfHostedA.publishOrganizationInstance(roles.orgAAdmin, {
          slug: "blank-onboarding-cyclic",
          templateId: "tpl_blank_1",
          definition: cyclicDef,
          pinnedVersion: "1.0.0",
          recipientName: "Qingyu HR",
        }),
      (err: unknown) => {
        const e = err as { code?: string; message?: string };
        return e.code === "VALIDATION_ERROR" && Boolean(e.message?.includes("fieldA")) && Boolean(e.message?.includes("fieldB"));
      },
    );
  });

  it("TH-007 & EX-07: cloning onboarding template to onsite pickup hides shippingAddress, omits it from payload, and preserves upstream", async () => {
    const { catalog, selfHostedA, roles } = await createThreeInstanceTopology({ syntheticCatalogCount: 200 });
    await selfHostedA.downloadSingleTemplateAnonymously(catalog, "onboarding", "1.0.0");

    const originalUpstreamBefore = structuredClone(catalog.templateDefinitions.get("onboarding")?.get("1.0.0"));

    // Clone & customize to on-site pickup default while keeping shippingAddress conditional on mail
    const fork = selfHostedA.cloneInstalledTemplateLocally(roles.orgAAdmin, "onboarding", (def) => ({
      ...def,
      slug: "org-a-onboarding",
      title: {
        "zh-CN": "青屿公司入职（现场领用版）",
        en: "Qingyu Onboarding (On-site Pickup)",
        ja: "青嶼入社（現地受取版）",
        es: "Incorporación Qingyu (Presencial)",
      },
    }));

    assert.equal(fork.meta.upstreamTemplateId, "onboarding");
    assert.equal(fork.meta.upstreamVersion, "1.0.0");
    assert.equal(fork.meta.forkStatus, "modified");
    assert.equal(fork.meta.license.officialIntakeAuthorized, false);

    const inst = selfHostedA.publishOrganizationInstance(roles.orgAAdmin, {
      slug: "org-a-onboarding",
      templateId: fork.localTemplateId,
      definition: fork.definition,
      pinnedVersion: "1.0.0-fork.2",
      recipientName: "Qingyu HR",
    });

    // Submit with pickupMethod="onsite" and stale hidden shippingAddress value -> must NOT be required AND must NOT enter submitted payload!
    const { caseRecord, hiddenFields } = selfHostedA.createAndSubmitFormalCase(roles.orgAEmployee, inst.instanceId, {
      employeeName: "林夏",
      startDate: "2026-07-01",
      workMode: "remote",
      pickupMethod: "onsite",
      shippingAddress: "SHOULD_BE_STRIPPED_HIDDEN_ADDRESS",
    });

    assert.deepEqual(hiddenFields, ["shippingAddress"]);
    assert.equal("shippingAddress" in caseRecord.fields, false, "hidden shippingAddress must NOT enter outbound result");
    assert.equal(caseRecord.fields.pickupMethod, "onsite");

    // Switching to mail requires shippingAddress
    assert.throws(
      () =>
        selfHostedA.createAndSubmitFormalCase(roles.orgAEmployee, inst.instanceId, {
          employeeName: "林夏",
          startDate: "2026-07-01",
          workMode: "remote",
          pickupMethod: "mail",
          shippingAddress: "",
        }),
      (err: unknown) => (err as { code?: string; message?: string }).code === "VALIDATION_ERROR" && Boolean((err as { message?: string }).message?.includes("shippingAddress")),
    );

    // Upstream template remains completely unmodified
    assert.deepEqual(catalog.templateDefinitions.get("onboarding")?.get("1.0.0"), originalUpstreamBefore);
  });

  it("TH-008: private and org-only templates stay invisible to outsiders; pending public contributions stay out of catalog", async () => {
    const { catalog, selfHostedA, roles } = await createThreeInstanceTopology({ syntheticCatalogCount: 200 });
    const def = makeDefaultOnboardingDefinition("private-secret");
    selfHostedA.createPrivateTemplate(roles.orgAAdmin, def, "private");
    selfHostedA.createPrivateTemplate(roles.orgAAdmin, { ...def, slug: "org-internal" }, "organization");

    // Org A admin sees both; Org A employee sees only organization template; Org B admin & anonymous see neither
    assert.equal(selfHostedA.searchLocalTemplates(roles.orgAAdmin).length, 2);
    assert.equal(selfHostedA.searchLocalTemplates(roles.orgAEmployee).length, 1);
    assert.equal(selfHostedA.searchLocalTemplates(roles.orgBAdmin).length, 0);
    assert.equal(selfHostedA.searchLocalTemplates(roles.anonymousVisitor).length, 0);

    // Pending public contribution does NOT enter public catalog search before approval
    const receipt = catalog.submitContribution(
      roles.templateAuthor,
      {
        kind: "blank_template",
        confirmedOutbound: true,
        title: "Pending Unapproved Secret Title ZZZ999",
        purpose: "Testing pending visibility gate",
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
        blankDefinition: def,
      },
      "idem-th008-pending-001",
    );
    assert.equal(receipt.status, "SUBMITTED");
    assert.equal(catalog.searchCatalog({ q: "ZZZ999" }).items.length, 0);
  });

  it("TH-009: two organizations reuse the same template independently with strict cross-org and author isolation", async () => {
    const { catalog, selfHostedA, selfHostedB, roles, orgBIntakeStaff } = await createThreeInstanceTopology({ syntheticCatalogCount: 200 });
    await selfHostedA.downloadSingleTemplateAnonymously(catalog, "onboarding", "1.0.0");
    await selfHostedB.downloadSingleTemplateAnonymously(catalog, "onboarding", "1.0.0");

    const defA = selfHostedA.installedTemplates.get("onboarding")!.version.definition;
    const defB = selfHostedB.installedTemplates.get("onboarding")!.version.definition;
    const instA = selfHostedA.publishOrganizationInstance(roles.orgAAdmin, {
      slug: "onboarding",
      templateId: "onboarding",
      definition: defA,
      pinnedVersion: "1.0.0",
      recipientName: "Org A HR",
    });
    const instB = selfHostedB.publishOrganizationInstance(roles.orgBAdmin, {
      slug: "onboarding",
      templateId: "onboarding",
      definition: defB,
      pinnedVersion: "1.0.0",
      recipientName: "Org B HR",
    });

    const { caseRecord: caseA } = selfHostedA.createAndSubmitFormalCase(roles.orgAEmployee, instA.instanceId, {
      employeeName: "林夏（A公司）",
      startDate: "2026-07-01",
      workMode: "onsite",
      pickupMethod: "onsite",
    });
    const { caseRecord: caseB } = selfHostedB.createAndSubmitFormalCase(roles.orgBEmployee, instB.instanceId, {
      employeeName: "苏文（B公司）",
      startDate: "2026-07-02",
      workMode: "onsite",
      pickupMethod: "onsite",
    });

    // Authorized readers succeed
    assert.equal(selfHostedA.readCase(roles.orgIntakeStaff, caseA.caseId).caseId, caseA.caseId);
    assert.equal(selfHostedB.readCase(orgBIntakeStaff, caseB.caseId).caseId, caseB.caseId);

    // Cross-org, template author, contributor, and catalog reviewer are ALL denied!
    for (const outsider of [roles.orgBAdmin, roles.orgBEmployee, orgBIntakeStaff, roles.templateAuthor, roles.contributor, roles.templateReviewer]) {
      assert.throws(
        () => selfHostedA.readCase(outsider, caseA.caseId),
        (err: unknown) => (err as { code?: string }).code === "FORBIDDEN",
      );
    }
    for (const outsider of [roles.orgAAdmin, roles.orgAEmployee, roles.orgIntakeStaff, roles.templateAuthor, roles.contributor, roles.templateReviewer]) {
      assert.throws(
        () => selfHostedB.readCase(outsider, caseB.caseId),
        (err: unknown) => (err as { code?: string }).code === "FORBIDDEN",
      );
    }
  });

  it("TH-010 & EX-07: upstream v2 upgrade pins existing instances and historical cases to v1; preview/decline preserves fork; accepted upgrade applies only to new cases", async () => {
    const { catalog, selfHostedA, roles } = await createThreeInstanceTopology({ syntheticCatalogCount: 200 });
    await selfHostedA.downloadSingleTemplateAnonymously(catalog, "onboarding", "1.0.0");

    const fork = selfHostedA.cloneInstalledTemplateLocally(roles.orgAAdmin, "onboarding", (def) => ({
      ...def,
      slug: "org-a-onboard",
    }));
    const inst = selfHostedA.publishOrganizationInstance(roles.orgAAdmin, {
      slug: "org-a-onboard",
      templateId: fork.localTemplateId,
      definition: fork.definition,
      pinnedVersion: "1.0.0",
      recipientName: "Org A HR",
    });

    // Historical case created under v1.0.0
    const { caseRecord: oldCase } = selfHostedA.createAndSubmitFormalCase(roles.orgAEmployee, inst.instanceId, {
      employeeName: "林夏",
      startDate: "2026-07-01",
      workMode: "onsite",
      pickupMethod: "onsite",
    });
    assert.equal(oldCase.pinnedTemplateVersion, "1.0.0");

    // Upstream upgrades to v2.0.0 with new required field emergencyContact
    const v2Def = makeDefaultOnboardingDefinition("v2");
    v2Def.fields.push({
      key: "emergencyContact",
      type: "personName",
      label: { "zh-CN": "紧急联系人", en: "Emergency Contact", ja: "緊急連絡先", es: "Contacto de emergencia" },
      required: true,
    });
    catalog.upgradeTemplateVersion("onboarding", "2.0.0", v2Def);

    // Instance stays pinned to v1.0.0 until org admin explicitly previews & accepts
    assert.equal(selfHostedA.publishedInstances.get(inst.instanceId)?.spec.pinnedTemplateVersion, "1.0.0");

    // Preview upgrade diff -> breaking FIELD_ADDED detected; declining leaves fork & instance untouched
    const diff = selfHostedA.previewUpstreamUpgrade(fork.localTemplateId, "2.0.0", v2Def);
    assert.equal(diff.breaking, true);
    assert.ok(diff.changes.some((c) => c.kind === "FIELD_ADDED" && c.path === "fields.emergencyContact"));
    assert.equal(selfHostedA.localForks.get(fork.localTemplateId)?.meta.upstreamVersion, "1.0.0");

    // Admin explicitly upgrades org instance to v2.0.0 -> ONLY new cases require emergencyContact; old case remains pinned at v1.0.0
    selfHostedA.upgradeInstanceVersion(roles.orgAAdmin, inst.instanceId, "2.0.0", v2Def);
    assert.equal(selfHostedA.readCase(roles.orgAEmployee, oldCase.caseId).pinnedTemplateVersion, "1.0.0");

    assert.throws(
      () =>
        selfHostedA.createAndSubmitFormalCase(roles.orgAEmployee, inst.instanceId, {
          employeeName: "新员工",
          startDate: "2026-08-01",
          workMode: "onsite",
          pickupMethod: "onsite",
        }),
      (err: unknown) => Boolean((err as { message?: string }).message?.includes("emergencyContact")),
    );

    const { caseRecord: newCase } = selfHostedA.createAndSubmitFormalCase(roles.orgAEmployee, inst.instanceId, {
      employeeName: "新员工",
      startDate: "2026-08-01",
      workMode: "onsite",
      pickupMethod: "onsite",
      emergencyContact: "紧急联系人（虚构）",
    });
    assert.equal(newCase.pinnedTemplateVersion, "2.0.0");
    assert.equal(selfHostedA.readCase(roles.orgAEmployee, oldCase.caseId).pinnedTemplateVersion, "1.0.0");
  });

  it("TH-011: template revocation blocks new clones/downloads while historical receipts remain readable", async () => {
    const { catalog, selfHostedA, roles } = await createThreeInstanceTopology({ syntheticCatalogCount: 200 });
    await selfHostedA.downloadSingleTemplateAnonymously(catalog, "onboarding", "1.0.0");
    const def = selfHostedA.installedTemplates.get("onboarding")!.version.definition;
    const inst = selfHostedA.publishOrganizationInstance(roles.orgAAdmin, {
      slug: "onboarding",
      templateId: "onboarding",
      definition: def,
      pinnedVersion: "1.0.0",
      recipientName: "Org A HR",
    });
    const { caseRecord } = selfHostedA.createAndSubmitFormalCase(roles.orgAEmployee, inst.instanceId, {
      employeeName: "林夏",
      startDate: "2026-07-01",
      workMode: "onsite",
      pickupMethod: "onsite",
    });

    // Upstream revokes template & SelfHostedA syncs revocation list
    catalog.revokePublishedResource("onboarding", "1.0.0", "Author withdrew outdated template", true);
    const revPkg = await catalog.buildSignedPackage({ packageKind: "revocation_list" });
    await selfHostedA.importSignedPackageAtomically(revPkg);

    // New clones blocked, new formal intake frozen, historical receipt still readable!
    assert.throws(
      () => selfHostedA.cloneInstalledTemplateLocally(roles.orgAAdmin, "onboarding"),
      (err: unknown) => (err as { code?: string }).code === "RESOURCE_REVOKED",
    );
    assert.throws(
      () =>
        selfHostedA.createAndSubmitFormalCase(roles.orgAEmployee, inst.instanceId, {
          employeeName: "后续员工",
          startDate: "2026-09-01",
          workMode: "onsite",
          pickupMethod: "onsite",
        }),
      (err: unknown) => (err as { code?: string }).code === "INVALID_STATE",
    );
    const historical = selfHostedA.readCase(roles.orgAEmployee, caseRecord.caseId);
    assert.equal(historical.receipts.length, 1);
    assert.equal(historical.receipts[0]?.receiptId, caseRecord.receipts[0]?.receiptId);
  });
});
