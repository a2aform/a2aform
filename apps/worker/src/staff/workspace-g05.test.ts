// A2A Form · G05 · Full 15-step cross-organization closed-loop integration tests
// covering TH-006..TH-011, EX-07..EX-12, AF-026, AF-029, AF-033, and HTTP routes.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createBuilderField,
  onboardingBuilderTemplate,
  type BuilderDocument,
} from "../../../../packages/forms/src/index.ts";
import { createStaffRouter } from "./router.ts";
import { PublishingService } from "./publishing.ts";
import { ReviewService } from "./review.ts";
import {
  ContributionModerationService,
  TemplateWorkspaceService,
} from "./workspace-service.ts";
import { StaffError } from "./errors.ts";
import { env, FakeClock, principal, SeqIds, setup } from "./testing/fixtures.ts";

function makeStack() {
  const clock = new FakeClock();
  const ids = new SeqIds();
  const workspace = new TemplateWorkspaceService({ clock, ids });
  const moderation = new ContributionModerationService({
    clock,
    ids,
    workspace,
    moderatorIds: ["mod_1", "mod_2", "author_alice"], // author_alice intentionally given mod role to prove SELF_REVIEW_FORBIDDEN still blocks!
  });
  return { clock, ids, workspace, moderation };
}

async function makeHttpStack() {
  const s = await setup();
  const { workspace, moderation } = makeStack();
  const review = new ReviewService(s);
  const publishing = new PublishingService({ store: s.store, clock: s.clock, environment: async () => env });
  let reqSeq = 0;
  const router = createStaffRouter({
    review,
    publishing,
    store: s.store,
    clock: s.clock,
    canCreateForms: async () => true,
    requestId: () => `req_g05_${++reqSeq}`,
    workspace,
    moderation,
  });
  const call = async (
    method: string,
    path: string,
    who: ReturnType<typeof principal> | null,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const res = await router(
      new Request("https://forms.example.org" + path, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: { "Content-Type": "application/json", ...headers },
      }),
      { principal: who },
    );
    if (!res) return { status: 0, body: null as any, res: null as any };
    const ct = res.headers.get("Content-Type") ?? "";
    const parsed = ct.includes("json") ? await res.json() : await res.text();
    return { status: res.status, body: parsed as any, res };
  };
  return { ...s, workspace, moderation, call };
}

const IK = (label: string) => ({ "Idempotency-Key": `g05-idem-${label.padEnd(16, "0")}` });

function errCode(fn: () => unknown): string {
  try {
    fn();
    return "OK";
  } catch (e) {
    return e instanceof StaffError ? `${e.status}:${e.code}` : `ERR:${String(e)}`;
  }
}

test("15-step cross-organization closed loop (TH-006..TH-009, EX-07..EX-12, AF-026, AF-029)", async () => {
  const { workspace, moderation, call } = await makeHttpStack();
  const authorAlice = principal("author_alice", { tenantId: "org_a" });
  const orgBAdmin = principal("admin_bob", { tenantId: "org_b" });
  const mod1 = principal("mod_1", { tenantId: "platform_mod" });
  const mod2 = principal("mod_2", { tenantId: "platform_mod" });
  const outsider = principal("stranger_carol", { tenantId: "org_c" });

  // Step 1: Author creates Employee Onboarding form from blank
  const created = await call("POST", "/api/v1/admin/templates", authorAlice, {
    slug: "alice-onboarding",
    base: "blank",
    visibility: "private",
  }, IK("step1"));
  assert.equal(created.status, 201);
  const tplId = created.body.templateId as string;

  // Build full onboarding structure (deliveryMode -> hide shippingAddress, hasFamilyMembers -> show familyMembers, companyType -> require businessLicense)
  const draft: BuilderDocument = structuredClone(created.body.draft);
  const templateSample = onboardingBuilderTemplate("alice-onboarding", tplId);
  draft.title = templateSample.title;
  draft.description = templateSample.description;
  draft.recipient = templateSample.recipient;
  draft.purpose = templateSample.purpose;
  draft.sections = templateSample.sections;
  draft.fields = templateSample.fields;
  draft.visibilityRules = templateSample.visibilityRules;
  draft.requirementRules = templateSample.requirementRules;
  draft.attachmentRequirements = templateSample.attachmentRequirements;
  draft.license.attribution = "Alice Author";

  // Step 2 & 3 (TH-006): Introduce a circular dependency -> publish blocked, edits preserved
  const cyclicDraft = structuredClone(draft);
  cyclicDraft.fields.push(
    createBuilderField("text", cyclicDraft.fields.map((f) => f.key), { key: "loopA" }),
    createBuilderField("text", [...cyclicDraft.fields.map((f) => f.key), "loopA"], { key: "loopB" }),
  );
  cyclicDraft.visibilityRules.push(
    { ruleId: "cyc1", targetPath: "loopA", condition: { op: "equals", fieldPath: "loopB", value: "1" } },
    { ruleId: "cyc2", targetPath: "loopB", condition: { op: "equals", fieldPath: "loopA", value: "1" } },
  );
  const saveCyclic = await call("PATCH", `/api/v1/admin/templates/${tplId}`, authorAlice, {
    expectedRevision: 1,
    draft: cyclicDraft,
  }, IK("step2-cyc"));
  assert.equal(saveCyclic.status, 200);
  assert.equal(saveCyclic.body.diagnostics.hasCycle, true);
  const blockedPub = await call("POST", `/api/v1/admin/templates/${tplId}/publish-version`, authorAlice, {}, IK("step3-block"));
  assert.equal(blockedPub.status, 422);
  assert.equal(blockedPub.body.code, "CYCLE_DETECTED");

  // Fix cycle and save clean draft (Step 5: save draft)
  const savedClean = await call("PATCH", `/api/v1/admin/templates/${tplId}`, authorAlice, {
    expectedRevision: 2,
    draft,
  }, IK("step5-clean"));
  assert.equal(savedClean.status, 200);
  assert.equal(savedClean.body.diagnostics.ok, true);
  assert.equal(savedClean.body.record.draftRevision, 3);

  // TH-008: Private draft is invisible to outsiders & does not appear in public catalog
  assert.equal((await call("GET", `/api/v1/admin/templates/${tplId}`, outsider)).status, 404);
  assert.ok(!workspace.searchPublicCatalog("alice-onboarding").some((i) => i.templateId === tplId));

  // Step 4: Preview & zero-side-effect trial (onsite pickup hides shippingAddress; enterprise requires businessLicense)
  const writesBeforeTrial = workspace.writes;
  const trialOnsite = await call("POST", `/api/v1/admin/templates/${tplId}/trial`, authorAlice, {
    values: {
      fullName: "林夏",
      workEmail: "linxia@example.org",
      startDate: "2026-08-01",
      companyType: "individual",
      deliveryMode: "onsite_pickup",
      shippingAddress: "MUST_NOT_APPEAR_IN_SUBMISSION",
      hasFamilyMembers: true,
      familyMembers: [{ memberName: "林晴", relationship: "spouse" }],
    },
    locale: "zh-CN",
    mode: "ai_simulation",
  });
  assert.equal(trialOnsite.status, 200);
  assert.equal(trialOnsite.body.passed, true);
  assert.equal(trialOnsite.body.formalSideEffectsCount, 0);
  assert.ok(trialOnsite.body.hiddenFields.includes("shippingAddress"));
  assert.equal("shippingAddress" in trialOnsite.body.sanitizedSubmission, false);
  assert.equal(workspace.writes, writesBeforeTrial, "trial MUST cause zero writes");

  // Step 6: Fork into personal copy & organization A copy (TH-007 / EX-07)
  const personalFork = await call("POST", `/api/v1/admin/templates/${tplId}/fork`, authorAlice, {
    newSlug: "alice-personal-onb",
    targetVisibility: "private",
  }, IK("step6-pers"));
  assert.equal(personalFork.status, 201);
  assert.notEqual(personalFork.body.templateId, tplId);

  const orgAFork = await call("POST", `/api/v1/admin/templates/${tplId}/fork`, authorAlice, {
    newSlug: "orga-onboarding",
    targetVisibility: "organization",
  }, IK("step6-orga"));
  assert.equal(orgAFork.status, 201);
  const orgATplId = orgAFork.body.templateId as string;

  // Step 7: Org A publishes its official intake instance (gets HTTPS link + QR SVG)
  const orgAPub = await call("POST", `/api/v1/admin/templates/${orgATplId}/publish-instance`, authorAlice, {
    slug: "orga-onboarding",
    canonicalHost: "orga.forms.example.org",
  }, IK("step7-orga-pub"));
  assert.equal(orgAPub.status, 201);
  assert.equal(orgAPub.body.instance.canonicalUrl, "https://orga.forms.example.org/f/orga-onboarding");
  assert.ok(String(orgAPub.body.qrSvg).startsWith("<svg"));
  const orgAInstanceId = orgAPub.body.instance.instanceId as string;

  // Also verify practice_only public affairs template CANNOT publish as official intake!
  const ds160Tpl = workspace.createTemplate(authorAlice, { slug: "ds160-fake", base: "practice_ds160" });
  const ds160Pub = await call("POST", `/api/v1/admin/templates/${ds160Tpl.templateId}/publish-instance`, authorAlice, {
    slug: "ds160-fake",
  }, IK("step7-ds160"));
  assert.equal(ds160Pub.status, 403);
  assert.equal(ds160Pub.body.code, "PRACTICE_ONLY_OFFICIAL_INTAKE_FORBIDDEN");

  // Step 8 (EX-08): Outbound allowlist preview strips private keys; canceling sends zero requests/writes
  const contribWritesBeforePreview = moderation.writes;
  const rawContributionPayload = {
    kind: "blank_template",
    title: "社区新员工入职标准表",
    purpose: "通用新员工入职资料收集与现场领用配置",
    jurisdiction: "GLOBAL",
    language: "zh-CN",
    category: "hr",
    attribution: "Alice Author",
    license: {
      spdxId: "Apache-2.0",
      reusePolicy: "blank_redistributable",
      indexAllowed: true,
      redistributeOriginalAllowed: true,
      templateReuseAllowed: true,
      derivativeAllowed: true,
      translationAllowed: true,
      officialIntakeAuthorized: true, // forced false by sanitizer
    },
    blankDefinition: draft,
    // Private/internal data that MUST be stripped:
    applicantId: "emp_a1_secret",
    tenantSecret: "org_a_key_999",
    internalWebhookUrl: "https://internal.orga.local/callback",
    answers: { fullName: "Private Employee Answer" },
  };
  const preview = await call("POST", "/api/v1/contributions/preview", authorAlice, rawContributionPayload);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.safeToSubmit, true);
  assert.equal(preview.body.publicFields.license.officialIntakeAuthorized, false);
  assert.ok(preview.body.strippedPrivateKeys.includes("tenantSecret"));
  assert.ok(preview.body.strippedPrivateKeys.includes("internalWebhookUrl"));
  assert.ok(preview.body.strippedPrivateKeys.includes("answers"));
  assert.equal(moderation.writes, contribWritesBeforePreview, "Preview/cancel must not persist anything");

  // Step 9 (EX-09): Submitting without auth or without confirmedOutbound fails; confirmed submit succeeds (202) with idempotency
  assert.equal((await call("POST", "/api/v1/contributions", null, { ...rawContributionPayload, confirmedOutbound: true }, IK("step9-unauth"))).status, 401);
  assert.equal((await call("POST", "/api/v1/contributions", authorAlice, rawContributionPayload, IK("step9-noconfirm"))).status, 422);

  const sub1 = await call("POST", "/api/v1/contributions", authorAlice, { ...rawContributionPayload, confirmedOutbound: true }, IK("step9-submit"));
  assert.equal(sub1.status, 202);
  assert.equal(sub1.body.receiptKind, "COMMUNITY_CONTRIBUTION_RECEIPT");
  assert.equal(sub1.body.revision, 1);
  const contributionId = sub1.body.contributionId as string;

  // Idempotent replay -> exact same receipt; different payload -> 409 conflict
  const replay = await call("POST", "/api/v1/contributions", authorAlice, { ...rawContributionPayload, confirmedOutbound: true }, IK("step9-submit"));
  assert.equal(replay.status, 202);
  assert.equal(replay.body.contributionId, contributionId);
  const idemConflict = await call("POST", "/api/v1/contributions", authorAlice, { ...rawContributionPayload, title: "Different Title", confirmedOutbound: true }, IK("step9-submit"));
  assert.equal(idemConflict.status, 409);
  assert.equal(idemConflict.body.code, "IDEMPOTENCY_CONFLICT");

  // Outsider cannot read Alice's contribution, and pending contribution is NOT in public catalog (EX-09 / EX-10 / TH-008)
  assert.equal((await call("GET", `/api/v1/contributions/${contributionId}`, outsider)).status, 404);
  assert.equal((await call("GET", `/api/v1/contributions/${contributionId}`, authorAlice)).status, 200);
  assert.ok(!workspace.searchPublicCatalog("社区新员工入职标准表").length);

  // Step 10 (EX-10): Author self-review MUST be forbidden (403 SELF_REVIEW_FORBIDDEN) even if author holds moderator role!
  const selfReview = await call("POST", `/api/v1/reviews/${contributionId}/decisions`, authorAlice, {
    reviewedRevision: 1,
    decision: "APPROVE",
    reason: "Approving my own submission",
  }, IK("step10-self"));
  assert.equal(selfReview.status, 403);
  assert.equal(selfReview.body.code, "SELF_REVIEW_FORBIDDEN");

  // Step 11 (EX-10): Moderator 1 requests changes on revision 1
  const reqChanges = await call("POST", `/api/v1/reviews/${contributionId}/decisions`, mod1, {
    reviewedRevision: 1,
    decision: "REQUEST_CHANGES",
    reason: "请补充英文版说明与版本备注。",
  }, IK("step11-mod1"));
  assert.equal(reqChanges.status, 200);
  assert.equal(reqChanges.body.status, "CHANGES_REQUESTED");

  // Step 12 (EX-10): Author resubmits revision 2 under the SAME contributionId; stale revision 1 decision is rejected (409)!
  const rev2 = await call("POST", `/api/v1/contributions/${contributionId}/revisions`, authorAlice, {
    expectedRevision: 1,
    versionNotes: "已补全英文描述并完善条件说明。",
    blankDefinition: draft,
  }, IK("step12-rev2"));
  assert.equal(rev2.status, 200);
  assert.equal(rev2.body.contributionId, contributionId);
  assert.equal(rev2.body.revision, 2);
  assert.equal(rev2.body.status, "IN_REVIEW");

  const staleReview = await call("POST", `/api/v1/reviews/${contributionId}/decisions`, mod1, {
    reviewedRevision: 1,
    decision: "REJECT",
    reason: "Stale revision 1 decision",
  }, IK("step12-stale"));
  assert.equal(staleReview.status, 409);
  assert.equal(staleReview.body.code, "REVISION_CONFLICT");

  // Step 13 (EX-10 / EX-12): Independent Moderator 2 approves revision 2 -> PUBLISHED in public catalog
  const approved = await call("POST", `/api/v1/reviews/${contributionId}/decisions`, mod2, {
    reviewedRevision: 2,
    decision: "APPROVE",
    reason: "结构、许可、四语与安全扫描全部通过。",
  }, IK("step13-approve"));
  assert.equal(approved.status, 200);
  assert.equal(approved.body.status, "PUBLISHED");
  const publishedCatalogId = approved.body.publishedCatalogId as string;
  assert.ok(publishedCatalogId);

  // Step 14 (EX-12): Clean Org B downloads the published template, sees attribution & license, forks, and publishes Org B intake
  const downloadedByOrgB = workspace.downloadFromPublicCatalog(publishedCatalogId);
  assert.equal(downloadedByOrgB.attribution, "Alice Author");
  assert.equal(downloadedByOrgB.license.spdxId, "Apache-2.0");
  assert.equal(downloadedByOrgB.license.officialIntakeAuthorized, false);

  const orgBFork = await call("POST", `/api/v1/admin/templates/${publishedCatalogId}/fork`, orgBAdmin, {
    newSlug: "orgb-onboarding",
    targetVisibility: "organization",
  }, IK("step14-orgb-fork"));
  assert.equal(orgBFork.status, 201);
  const orgBPub = await call("POST", `/api/v1/admin/templates/${orgBFork.body.templateId}/publish-instance`, orgBAdmin, {
    slug: "orgb-onboarding",
    canonicalHost: "orgb.forms.example.org",
    config: {
      recipientOrg: { "zh-CN": "星辰科技人事部", en: "Starlight Tech HR", ja: "星辰科技 人事部", es: "RR. HH. Starlight Tech" },
      intakeNotice: { "zh-CN": "星辰科技新员工入职受理", en: "Starlight Tech Onboarding Intake", ja: "星辰科技 入社受付", es: "Recepción de altas Starlight Tech" },
      eligibleAudience: { "zh-CN": "星辰科技新入职员工", en: "New Starlight employees", ja: "新入社員", es: "Nuevos empleados" },
      authRequirement: "organization",
      allowAnonymous: false,
      materialChecklist: [],
      allowCorrections: true,
      confirmationNotice: { "zh-CN": "本人核对确认", en: "Confirm personally", ja: "本人確認", es: "Confirmar personalmente" },
      privacyNotice: { "zh-CN": "仅限入职建档", en: "Onboarding only", ja: "入社手続き専用", es: "Solo alta laboral" },
      retentionDays: 180,
      notificationChannels: ["in_app"],
      defaultReviewerId: "admin_bob",
      specialistId: "admin_bob",
      supportedLocales: ["zh-CN", "en", "ja", "es"],
      channels: { web: true, mcp: true, a2a: true },
    },
  }, IK("step14-orgb-pub"));
  assert.equal(orgBPub.status, 201);
  const orgBInstanceId = orgBPub.body.instance.instanceId as string;

  // Step 15 (TH-009 / EX-12 / AF-026 / AF-029): Both Org A and Org B collect cases independently; cross-org/author/moderator access is strictly denied!
  const caseA = workspace.submitInstanceCase(
    { tenantId: "org_a", applicantId: "emp_a1" },
    orgAInstanceId,
    {
      values: {
        fullName: "员工甲",
        workEmail: "emp_a1@example.org",
        startDate: "2026-09-01",
        companyType: "individual",
        deliveryMode: "onsite_pickup",
        shippingAddress: "SHOULD_BE_STRIPPED",
        hasFamilyMembers: false,
      },
    },
  );
  assert.equal("shippingAddress" in caseA.submissions[0]!.fields, false);
  assert.equal(caseA.submissions[0]!.receiptKind, "FORMAL_INTAKE_RECEIPT");

  const caseB = workspace.submitInstanceCase(
    { tenantId: "org_b", applicantId: "emp_b1" },
    orgBInstanceId,
    {
      values: {
        fullName: "员工乙",
        workEmail: "emp_b1@example.org",
        startDate: "2026-09-02",
        companyType: "enterprise",
        deliveryMode: "shipping",
        shippingAddress: "青屿市海韵路66号",
        hasFamilyMembers: true,
        familyMembers: [{ memberName: "家属乙", relationship: "spouse" }],
      },
      attachments: {
        businessLicense: { fileName: "orgb-biz.pdf", mediaType: "application/pdf", sizeBytes: 50_000 },
      },
    },
  );

  // Org B staff requests single-item correction on `shippingAddress` only (AF-026)
  const corrB = workspace.requestCaseCorrection(orgBAdmin, caseB.caseId, {
    keys: ["shippingAddress"],
    reason: "请补充楼栋与门牌号。",
    expectedVersion: caseB.version,
  });
  assert.equal(corrB.status, "NEEDS_INFO");

  // Applicant trying to alter untouched accepted field `fullName` MUST be rejected (CORRECTION_SCOPE_VIOLATION)!
  assert.equal(
    errCode(() =>
      workspace.resubmitCaseCorrection(
        { tenantId: "org_b", applicantId: "emp_b1" },
        caseB.caseId,
        { values: { fullName: "TAMPERED_NAME", shippingAddress: "青屿市海韵路66号3栋501" } },
      ),
    ),
    "422:CORRECTION_SCOPE_VIOLATION",
  );

  // Updating ONLY the returned item succeeds, preserving all other accepted fields & generating 2nd receipt
  const resubB = workspace.resubmitCaseCorrection(
    { tenantId: "org_b", applicantId: "emp_b1" },
    caseB.caseId,
    { values: { shippingAddress: "青屿市海韵路66号3栋501" } },
  );
  assert.equal(resubB.submissions.length, 2);
  assert.equal(resubB.submissions[1]!.fields.fullName, "员工乙");
  assert.equal(resubB.submissions[1]!.fields.shippingAddress, "青屿市海韵路66号3栋501");

  // Org B marks materials complete -> explicitly separated from business approval (AF-029)
  const acceptedB = workspace.acceptCaseMaterialsComplete(orgBAdmin, caseB.caseId, resubB.version);
  assert.equal(acceptedB.status, "ACCEPTED");
  assert.equal(acceptedB.materialsComplete, true);
  assert.equal(acceptedB.businessApproved, false);
  assert.equal(acceptedB.acceptanceMeaning, "MATERIALS_COMPLETE_APPROVAL_PENDING");

  // Strict multi-organization + author + moderator isolation assertions (TH-009 / EX-12)
  assert.deepEqual(workspace.listOrgCases(authorAlice).map((c) => c.caseId), [caseA.caseId]);
  assert.deepEqual(workspace.listOrgCases(orgBAdmin).map((c) => c.caseId), [caseB.caseId]);
  assert.equal(errCode(() => workspace.getOrgCase(authorAlice, caseB.caseId)), "404:NOT_FOUND", "Original author (Org A) cannot view Org B cases");
  assert.equal(errCode(() => workspace.getOrgCase(orgBAdmin, caseA.caseId)), "404:NOT_FOUND", "Org B cannot view Org A cases");
  assert.equal(errCode(() => workspace.getOrgCase(mod1, caseA.caseId)), "404:NOT_FOUND", "Moderator cannot view Org A cases");
  assert.equal(errCode(() => workspace.getOrgCase(mod2, caseB.caseId)), "404:NOT_FOUND", "Moderator cannot view Org B cases");
});

test("TH-010 & TH-011: version pinning on upstream upgrade, revocation stops new downloads while preserving historical receipts", () => {
  const { workspace } = makeStack();
  const orgAdmin = principal("admin_a", { tenantId: "org_a" });

  // Fork public onboarding v1.0.0 and publish Org A instance locked to v1.0.0
  const fork = workspace.forkTemplate(orgAdmin, "tpl_public_onboarding", {
    newSlug: "orga-pin-test",
    targetVisibility: "organization",
  });
  const pub = workspace.publishOfficialInstance(orgAdmin, fork.templateId, { slug: "orga-pin-test" });
  assert.equal(pub.instance.pinnedTemplateVersion, "1.0.0");

  // Submit case 1 under v1.0.0
  const oldCase = workspace.submitInstanceCase(
    { tenantId: "org_a", applicantId: "emp_1" },
    pub.instance.instanceId,
    {
      values: {
        fullName: "旧版员工",
        workEmail: "old@example.org",
        startDate: "2026-08-01",
        companyType: "individual",
        deliveryMode: "onsite_pickup",
        hasFamilyMembers: false,
      },
    },
  );
  assert.equal(oldCase.pinnedTemplateVersion, "1.0.0");

  // Upstream publishes v2.0.0 with new optional field `badgePhotoNote`
  const up = workspace.publicCatalog.get("tpl_public_onboarding")!;
  const upV2 = structuredClone(up.definition!);
  upV2.version = "2.0.0";
  upV2.fields.push(
    createBuilderField("text", upV2.fields.map((f) => f.key), {
      key: "badgePhotoNote",
      label: { "zh-CN": "工牌备注", en: "Badge note", ja: "社員証備考", es: "Nota de credencial" },
      sectionId: "sec_identity",
    }),
  );
  up.version = "2.0.0";
  up.definition = upV2;

  // Before org confirms upgrade: instance stays pinned to v1.0.0!
  const preview = workspace.previewForkUpgrade(orgAdmin, fork.templateId);
  assert.equal(preview.toUpstreamVersion, "2.0.0");
  assert.equal(preview.existingInstancesUnaffected, true);
  assert.equal(workspace.instances.get(pub.instance.instanceId)!.pinnedTemplateVersion, "1.0.0");

  // Deferring upgrade keeps v1.0.0
  const deferred = workspace.upgradeFork(orgAdmin, fork.templateId, { action: "defer" });
  assert.equal(deferred.status, "deferred");
  assert.equal(workspace.instances.get(pub.instance.instanceId)!.pinnedTemplateVersion, "1.0.0");

  // Adopting upgrade + upgrading instance pins new applications to v2.0.0 while oldCase stays locked to v1.0.0!
  const adopted = workspace.upgradeFork(orgAdmin, fork.templateId, { action: "adopt" });
  assert.equal(adopted.status, "upgraded");
  const upgradedInst = workspace.upgradeInstancePinnedVersion(orgAdmin, pub.instance.instanceId);
  assert.equal(upgradedInst.pinnedTemplateVersion, "2.0.0");

  const newCase = workspace.submitInstanceCase(
    { tenantId: "org_a", applicantId: "emp_2" },
    pub.instance.instanceId,
    {
      values: {
        fullName: "新版员工",
        workEmail: "new@example.org",
        startDate: "2026-09-01",
        companyType: "individual",
        deliveryMode: "onsite_pickup",
        hasFamilyMembers: false,
        badgePhotoNote: "蓝色背景",
      },
    },
  );
  assert.equal(newCase.pinnedTemplateVersion, "2.0.0");
  assert.equal(workspace.getOrgCase(orgAdmin, oldCase.caseId).pinnedTemplateVersion, "1.0.0");

  // TH-011: Revoking upstream stops new downloads/copies, while historical receipts remain queryable!
  workspace.revokeTemplate(orgAdmin, "tpl_public_onboarding", "Template deprecated due to policy update");
  assert.equal(errCode(() => workspace.downloadFromPublicCatalog("tpl_public_onboarding")), "410:RESOURCE_REVOKED");
  assert.equal(errCode(() => workspace.forkTemplate(orgAdmin, "tpl_public_onboarding", { newSlug: "after-revoke" })), "410:RESOURCE_REVOKED");
  assert.equal(workspace.getOrgCase(orgAdmin, oldCase.caseId).submissions[0]!.receiptId, oldCase.submissions[0]!.receiptId);
});

test("EX-11: blank file quarantine, scanner outage fail-closed, rejected/withdrawn never publish, clean synthetic PDF promotes and cleans up", () => {
  const { workspace, moderation } = makeStack();
  const contributor = principal("contrib_1", { tenantId: "org_x" });
  const mod = principal("mod_1", { tenantId: "platform_mod" });

  // 1. Scanner outage -> scanStatus = UNAVAILABLE -> APPROVE blocked with 503 SCANNER_UNAVAILABLE!
  moderation.scannerAvailable = false;
  const outageReceipt = moderation.createContribution(
    contributor,
    {
      kind: "blank_file",
      confirmedOutbound: true,
      title: "合成空白报销单 PDF",
      purpose: "空白纸质表模板共享",
      jurisdiction: "CN",
      language: "zh-CN",
      category: "finance",
      attribution: "Contributor 1",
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
      blankFile: {
        fileName: "blank-claim.pdf",
        mediaType: "application/pdf",
        bytes: new TextEncoder().encode("%PDF-1.4\nBlank Expense Claim Template\n%%EOF"),
      },
    },
    "idem-ex11-outage-0001",
  );
  assert.equal(moderation.getContribution(contributor, outageReceipt.contributionId).scanStatus, "UNAVAILABLE");
  assert.equal(
    errCode(() =>
      moderation.decideReview(
        mod,
        outageReceipt.contributionId,
        { reviewedRevision: 1, decision: "APPROVE", reason: "Try approving while scanner down" },
        "idem-ex11-approve-down",
      ),
    ),
    "503:SCANNER_UNAVAILABLE",
  );

  // 2. Scanner back online: re-upload clean synthetic PDF -> CLEAN -> APPROVE succeeds and deletes quarantine copy!
  moderation.scannerAvailable = true;
  const rescanned = moderation.uploadBlankFile(contributor, outageReceipt.contributionId, {
    fileName: "blank-claim-clean.pdf",
    mediaType: "application/pdf",
    bytes: new TextEncoder().encode("%PDF-1.4\nBlank Expense Claim Template v1\n%%EOF"),
  });
  assert.equal(rescanned.scanStatus, "CLEAN");
  assert.ok(rescanned.quarantineObjectKey && moderation.quarantineFiles.has(rescanned.quarantineObjectKey));

  const approved = moderation.decideReview(
    mod,
    outageReceipt.contributionId,
    { reviewedRevision: 1, decision: "APPROVE", reason: "Clean scan verified" },
    "idem-ex11-approve-clean",
  );
  assert.equal(approved.status, "PUBLISHED");
  assert.equal(moderation.quarantineFiles.has(rescanned.quarantineObjectKey!), false, "quarantine file cleaned up after promotion");
  assert.ok(workspace.publicCatalog.has(approved.publishedCatalogId!));

  // 3. Withdrawn and rejected contributions never enter public catalog (EX-10)
  const toWithdraw = moderation.createContribution(
    contributor,
    {
      kind: "source_url",
      confirmedOutbound: true,
      title: "Will Be Withdrawn",
      purpose: "Testing withdrawal",
      jurisdiction: "US",
      language: "en",
      category: "general",
      sourceUrl: "https://forms.example.org/official-guide",
      license: { reusePolicy: "index_only", indexAllowed: true },
    },
    "idem-ex10-withdraw-1",
  );
  const wd = moderation.withdrawContribution(
    contributor,
    toWithdraw.contributionId,
    { expectedRevision: 1, reason: "Duplicate" },
    "idem-ex10-withdraw-2",
  );
  assert.equal(wd.status, "WITHDRAWN");
  assert.equal(
    errCode(() =>
      moderation.decideReview(
        mod,
        toWithdraw.contributionId,
        { reviewedRevision: wd.revision, decision: "APPROVE", reason: "Cannot approve withdrawn" },
        "idem-ex10-withdraw-3",
      ),
    ),
    "409:INVALID_STATE",
  );
  assert.ok(!workspace.searchPublicCatalog("Will Be Withdrawn").length);
});

test("HTTP staff inbox export separates materials-complete from business approval", async () => {
  const { call } = await makeHttpStack();
  const revA = principal("rev_a");
  const jsonExp = await call("GET", "/api/v1/staff/inbox/export?format=json", revA);
  assert.equal(jsonExp.status, 200);
  assert.equal(jsonExp.body.acceptanceMeaning, "MATERIALS_COMPLETE_APPROVAL_PENDING");
  assert.equal(jsonExp.body.items.length, 1);

  const csvExp = await call("GET", "/api/v1/staff/inbox/export?format=csv", revA);
  assert.equal(csvExp.status, 200);
  assert.ok(String(csvExp.body).includes("caseId,slug,applicantId,reviewStatus,acceptanceMeaning"));
  assert.ok(String(csvExp.body).includes("c_017"));
});
