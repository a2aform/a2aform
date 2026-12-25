// A2A Form · G05 · Comprehensive tests for Visual Form Builder model, declarative rule engine,
// cycle/conflict detection (TH-006), hidden-field stripping (TH-007 / EX-07), 4-language audit,
// license/fork/version-diff guards (TH-010 / TH-011), and outbound allowlist sanitizer (EX-08 / EX-11).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyUpstreamUpgradePreservingLocal,
  auditBuilderTranslations,
  blankBuilderDoc,
  BUILDER_FIELD_TYPES,
  BUILDER_WIDGET_PALETTE,
  builderDocToFormDraft,
  canRedoBuilder,
  canUndoBuilder,
  checkTemplateActionAllowed,
  createBuilderField,
  createBuilderHistory,
  deleteBuilderField,
  detectRuleCyclesAndConflicts,
  diffBuilderVersions,
  duplicateBuilderField,
  forkTemplateLocally,
  onboardingBuilderTemplate,
  practiceOnlyPublicTemplate,
  previewUpstreamUpgrade,
  pushBuilderHistory,
  redoBuilderHistory,
  reorderBuilderFields,
  runZeroSideEffectTrial,
  sanitizeContributionOutbound,
  undoBuilderHistory,
  updateFieldDisplayLabel,
  validateDefinition,
  validateOfficialIntakePublish,
} from "./index.ts";

test("widget palette provides 24+ (31) composable field types and preserves stable key when editing display labels", () => {
  assert.ok(BUILDER_FIELD_TYPES.length >= 24);
  assert.equal(BUILDER_WIDGET_PALETTE.length, BUILDER_FIELD_TYPES.length);

  let doc = blankBuilderDoc("onboarding-custom");
  const f1 = createBuilderField("personName", [], { key: "employeeName" });
  const f2 = createBuilderField("money", ["employeeName"], { key: "relocationBudget" });
  const f3 = createBuilderField("identityDocument", ["employeeName", "relocationBudget"], { key: "nationalId" });
  doc.fields.push(f1, f2, f3);
  doc.sections[0]!.fieldKeys.push(f1.key, f2.key, f3.key);

  assert.equal(f3.sensitivity, "identity");
  assert.equal(f3.aiAssistAllowed, false);

  // Changing display labels across all 4 languages MUST NEVER change internal stable key
  doc = updateFieldDisplayLabel(doc, "employeeName", "zh-CN", "新员工法定全名");
  doc = updateFieldDisplayLabel(doc, "employeeName", "en", "Employee Legal Full Name");
  doc = updateFieldDisplayLabel(doc, "employeeName", "ja", "新入社員の正式氏名");
  doc = updateFieldDisplayLabel(doc, "employeeName", "es", "Nombre legal del empleado");
  assert.equal(doc.fields[0]!.key, "employeeName");
  assert.equal(doc.fields[0]!.label["zh-CN"], "新员工法定全名");

  // Reorder, duplicate, delete + Undo / Redo history stack
  let history = createBuilderHistory(doc);
  assert.equal(canUndoBuilder(history), false);
  const reordered = reorderBuilderFields(history.present, 0, 2);
  assert.deepEqual(reordered.fields.map((f) => f.key), ["relocationBudget", "nationalId", "employeeName"]);
  history = pushBuilderHistory(history, reordered);

  const duped = duplicateBuilderField(history.present, "employeeName");
  assert.equal(duped.fields.length, 4);
  assert.equal(duped.fields[3]!.key, "employeeName_copy");
  history = pushBuilderHistory(history, duped);

  const deleted = deleteBuilderField(history.present, "employeeName_copy");
  assert.equal(deleted.fields.length, 3);
  history = pushBuilderHistory(history, deleted);
  assert.equal(canUndoBuilder(history), true);

  history = undoBuilderHistory(history);
  assert.equal(history.present.fields.length, 4);
  assert.equal(canRedoBuilder(history), true);

  history = redoBuilderHistory(history);
  assert.equal(history.present.fields.length, 3);

  // Bridge to FormDraft remains valid
  const legacyDraft = builderDocToFormDraft(onboardingBuilderTemplate());
  assert.deepEqual(validateDefinition(legacyDraft), []);
});

test("TH-006: cycle detection blocks publishing, pinpoints exact cycle chain in 4 locales, and preserves edits", () => {
  const doc = blankBuilderDoc("cycle-test");
  doc.title = { "zh-CN": "测试表", en: "Test Form", ja: "テスト", es: "Prueba" };
  doc.recipient = { "zh-CN": "人事部", en: "HR", ja: "人事部", es: "RRHH" };
  doc.purpose = { "zh-CN": "测试", en: "Test", ja: "テスト", es: "Prueba" };
  const fA = createBuilderField("text", [], { key: "fieldA" });
  const fB = createBuilderField("text", ["fieldA"], { key: "fieldB" });
  const fC = createBuilderField("text", ["fieldA", "fieldB"], { key: "fieldC" });
  const unrelated = createBuilderField("email", ["fieldA", "fieldB", "fieldC"], { key: "contactEmail" });
  doc.fields.push(fA, fB, fC, unrelated);
  doc.visibilityRules.push(
    { ruleId: "r1", targetPath: "fieldA", condition: { op: "equals", fieldPath: "fieldB", value: "yes" } },
    { ruleId: "r2", targetPath: "fieldB", condition: { op: "equals", fieldPath: "fieldC", value: "yes" } },
    { ruleId: "r3", targetPath: "fieldC", condition: { op: "equals", fieldPath: "fieldA", value: "yes" } },
  );

  const snapshotBefore = JSON.stringify(doc);
  const diag = detectRuleCyclesAndConflicts(doc);
  assert.equal(diag.ok, false);
  assert.equal(diag.hasCycle, true);
  assert.equal(diag.cycles.length, 1);
  const cyc = diag.issues.find((i) => i.code === "RULE_CYCLE_DETECTED")!;
  assert.ok(cyc);
  assert.deepEqual(new Set(cyc.fieldPaths), new Set(["fieldA", "fieldB", "fieldC"]));
  for (const loc of ["zh-CN", "en", "ja", "es"] as const) {
    assert.ok(cyc.message[loc].includes("→"), loc);
    assert.ok(cyc.repairHint[loc].length > 10, loc);
  }
  // Publish check MUST block while preserving user edits intact
  const pubCheck = validateOfficialIntakePublish(doc);
  assert.equal(pubCheck.ok, false);
  assert.ok(pubCheck.errors.some((e) => e.code === "RULE_CYCLE_DETECTED"));
  assert.equal(JSON.stringify(doc), snapshotBefore);
  assert.ok(doc.fields.some((f) => f.key === "contactEmail"));

  // Contradiction detection (AND(fieldA == "x", fieldA == "y"))
  const conflictDoc = blankBuilderDoc("conflict-test");
  conflictDoc.fields.push(createBuilderField("text", [], { key: "status" }), createBuilderField("text", ["status"], { key: "note" }));
  conflictDoc.visibilityRules.push({
    ruleId: "r_conflict",
    targetPath: "note",
    condition: {
      op: "allOf",
      children: [
        { op: "equals", fieldPath: "status", value: "open" },
        { op: "equals", fieldPath: "status", value: "closed" },
      ],
    },
  });
  const conflictDiag = detectRuleCyclesAndConflicts(conflictDoc);
  assert.equal(conflictDiag.ok, false);
  assert.ok(conflictDiag.issues.some((i) => i.code === "RULE_CONTRADICTION"));
});

test("TH-007 & EX-07: onsite pickup hides shippingAddress, omits it from submission, supports enterprise conditional required & family group", () => {
  const doc = onboardingBuilderTemplate();

  // Case 1: onsite_pickup + individual -> shippingAddress is hidden, NOT required, and STRIPPED from submission even if stale value existed!
  const onsiteTrial = runZeroSideEffectTrial(
    doc,
    {
      fullName: "林夏",
      workEmail: "linxia@example.org",
      startDate: "2026-07-01",
      companyType: "individual",
      deliveryMode: "onsite_pickup",
      shippingAddress: "STALE-HOME-ADDRESS-MUST-BE-STRIPPED",
      hasFamilyMembers: false,
    },
    {},
    "zh-CN",
    "ai_simulation",
  );
  assert.equal(onsiteTrial.passed, true);
  assert.equal(onsiteTrial.formalSideEffectsCount, 0);
  assert.ok(onsiteTrial.hiddenFields.includes("shippingAddress"));
  assert.ok(!onsiteTrial.requiredFields.includes("shippingAddress"));
  assert.equal("shippingAddress" in onsiteTrial.sanitizedSubmission, false);
  assert.ok(onsiteTrial.hiddenFields.includes("familyMembers"));

  // Case 2: enterprise + hasFamilyMembers=true -> businessLicense becomes conditionally required and familyMembers group becomes visible!
  const enterpriseMissing = runZeroSideEffectTrial(
    doc,
    {
      fullName: "林夏",
      workEmail: "linxia@example.org",
      startDate: "2026-07-01",
      companyType: "enterprise",
      deliveryMode: "shipping",
      shippingAddress: "青屿市松月路18号",
      hasFamilyMembers: true,
      familyMembers: [],
    },
    {},
    "zh-CN",
    "ai_simulation",
  );
  assert.equal(enterpriseMissing.passed, false);
  assert.equal(enterpriseMissing.formalSideEffectsCount, 0);
  assert.ok(enterpriseMissing.requiredFields.includes("businessLicense"));
  assert.ok(enterpriseMissing.visibleFields.includes("familyMembers"));
  assert.ok(enterpriseMissing.issues.some((i) => i.fieldPath === "businessLicense" && i.errorCode === "MISSING_ATTACHMENT"));
  assert.ok(enterpriseMissing.issues.some((i) => i.fieldPath === "familyMembers" && i.errorCode === "TOO_FEW_ITEMS"));

  // Supplying the missing attachment & family member resolves all issues with zero side effects
  const enterpriseValid = runZeroSideEffectTrial(
    doc,
    {
      fullName: "林夏",
      workEmail: "linxia@example.org",
      startDate: "2026-07-01",
      companyType: "enterprise",
      deliveryMode: "shipping",
      shippingAddress: "青屿市松月路18号",
      hasFamilyMembers: true,
      familyMembers: [{ memberName: "林晴", relationship: "spouse" }],
    },
    {
      businessLicense: { fileName: "biz-license.pdf", mediaType: "application/pdf", sizeBytes: 42_000 },
    },
    "en",
    "ai_simulation",
  );
  assert.equal(enterpriseValid.passed, true);
  assert.equal(enterpriseValid.formalSideEffectsCount, 0);
  assert.equal(enterpriseValid.sanitizedSubmission.shippingAddress, "青屿市松月路18号");
});

test("TH-012: four-language audit tracks translated, missing critical, fallback, and pending review slots", () => {
  const doc = onboardingBuilderTemplate();
  delete doc.title.ja; // critical missing in Japanese
  delete doc.fields[0]!.help!.es; // optional fallback in Spanish
  doc.fields[1]!.translationPendingReview = { en: true }; // pending review in English

  const matrix = auditBuilderTranslations(doc);
  assert.equal(matrix.allPublishable, false);
  assert.deepEqual(matrix.blockedLocales, ["ja"]);
  assert.ok(matrix.publishableLocales.includes("zh-CN"));
  assert.ok(matrix.publishableLocales.includes("en"));
  assert.ok(matrix.publishableLocales.includes("es"));

  const ja = matrix.locales.find((l) => l.locale === "ja")!;
  assert.equal(ja.publishable, false);
  assert.ok(ja.missingCriticalPaths.includes("title"));

  const es = matrix.locales.find((l) => l.locale === "es")!;
  assert.equal(es.publishable, true);
  assert.ok(es.fallbackPaths.includes("fields.fullName.help"));

  const en = matrix.locales.find((l) => l.locale === "en")!;
  assert.ok(en.pendingReviewPaths.includes("fields.workEmail.label"));
});

test("TH-007 / TH-010 / TH-011 / EX-07: practice_only blocked from official intake; fork + upstream upgrade preserves local edits", () => {
  // Public affairs practice_only template MUST NEVER be published as an official intake portal even if tampered!
  const ds160 = practiceOnlyPublicTemplate();
  ds160.license.officialIntakeAuthorized = true; // malicious client tamper attempt
  const tamperedCheck = checkTemplateActionAllowed(ds160, "publish_official_intake");
  assert.equal(tamperedCheck.allowed, false);
  assert.equal(tamperedCheck.code, "PRACTICE_ONLY_OFFICIAL_INTAKE_FORBIDDEN");
  assert.equal(validateOfficialIntakePublish(ds160).ok, false);

  // Fork employee onboarding template locally (v1.0.0)
  const upstreamV1 = onboardingBuilderTemplate("employee-onboarding", "tpl_upstream_onb");
  const localFork = forkTemplateLocally(upstreamV1, {
    newTemplateId: "tpl_orgA_onb",
    newSlug: "orga-onboarding",
    targetVisibility: "organization",
    nowIso: "2026-07-01T00:00:00Z",
  });
  assert.notEqual(localFork.templateId, upstreamV1.templateId);
  assert.equal(localFork.forkMeta?.upstreamTemplateId, "tpl_upstream_onb");
  assert.equal(localFork.license.officialIntakeAuthorized, false);

  // Customize local fork: default deliveryMode to onsite_pickup and customize shippingAddress label
  const localAddr = localFork.fields.find((f) => f.key === "shippingAddress")!;
  localAddr.label["zh-CN"] = "仅特殊快递使用的收货地址";
  localAddr.required = false;

  // Upstream v1 remains completely unchanged
  assert.equal(upstreamV1.fields.find((f) => f.key === "shippingAddress")!.label["zh-CN"], "邮寄收货地址");
  assert.equal(upstreamV1.fields.find((f) => f.key === "shippingAddress")!.required, true);

  // Upstream publishes v2.0.0 with a new optional field `tshirtSize` and updates `shippingAddress`
  const upstreamV2 = structuredClone(upstreamV1);
  upstreamV2.version = "2.0.0";
  upstreamV2.fields.push(
    createBuilderField("select", upstreamV2.fields.map((f) => f.key), {
      key: "tshirtSize",
      label: { "zh-CN": "文化衫尺码", en: "T-shirt size", ja: "Tシャツサイズ", es: "Talla de camiseta" },
      sectionId: "sec_equipment",
    }),
  );
  upstreamV2.fields.find((f) => f.key === "shippingAddress")!.label["zh-CN"] = "上游新版寄送地址";

  const diff = diffBuilderVersions(upstreamV1, upstreamV2);
  assert.ok(diff.changes.some((c) => c.kind === "FIELD_ADDED" && c.path === "fields.tshirtSize"));

  const preview = previewUpstreamUpgrade(localFork, upstreamV1, upstreamV2);
  assert.equal(preview.existingInstancesUnaffected, true);
  assert.ok(preview.localCustomizationsPreserved.includes("fields.shippingAddress"));

  // Adopting upgrade adopts `tshirtSize` while PRESERVING local customization on `shippingAddress`
  const { upgraded, adoptedChanges, preservedLocalPaths } = applyUpstreamUpgradePreservingLocal(
    localFork,
    upstreamV1,
    upstreamV2,
    "2026-07-02T00:00:00Z",
  );
  assert.ok(adoptedChanges.some((c) => c.includes("tshirtSize")));
  assert.ok(preservedLocalPaths.includes("fields.shippingAddress"));
  assert.ok(upgraded.fields.some((f) => f.key === "tshirtSize"));
  assert.equal(upgraded.fields.find((f) => f.key === "shippingAddress")!.label["zh-CN"], "仅特殊快递使用的收货地址");

  // TH-011: Revoked template blocks new copies/downloads; expired source blocks source view
  const revoked = structuredClone(upstreamV2);
  revoked.lifecycleStatus = "REVOKED";
  assert.equal(checkTemplateActionAllowed(revoked, "clone_local").code, "RESOURCE_REVOKED");
  assert.equal(checkTemplateActionAllowed(revoked, "download_blank").code, "RESOURCE_REVOKED");
  assert.equal(checkTemplateActionAllowed(upstreamV2, "view_source", { isSourceExpired: true }).code, "SOURCE_EXPIRED");
});

test("EX-08 & EX-11: sanitizeContributionOutbound enforces strict allowlist, strips private keys, and blocks PII/secrets/SSRF/executables", () => {
  const doc = onboardingBuilderTemplate();
  doc.allowedApplicants = ["emp_secret_1"];
  doc.fields[0]!.defaultValue = "Filled-Secret-Answer";

  const preview = sanitizeContributionOutbound({
    kind: "blank_template",
    title: "新员工入职标准模板",
    purpose: "公开共享空白入职表单结构",
    jurisdiction: "GLOBAL",
    language: "zh-CN",
    category: "hr",
    attribution: "A2A Form Community Contributor",
    license: {
      spdxId: "Apache-2.0",
      reusePolicy: "blank_redistributable",
      indexAllowed: true,
      redistributeOriginalAllowed: true,
      templateReuseAllowed: true,
      derivativeAllowed: true,
      translationAllowed: true,
      officialIntakeAuthorized: true, // MUST be forced back to false!
    },
    blankDefinition: doc,
    // Private/internal fields that MUST be stripped automatically:
    applicantId: "u_private_001",
    caseId: "c_999",
    answers: { fullName: "Real Employee" },
    tenantId: "t_secret_corp",
    tenantSecret: "super-secret-value",
    accessToken: "tok_1234567890",
    internalWebhookUrl: "https://internal.corp.local/hook",
    reviewGroup: { defaultReviewerId: "hr_internal" },
    employeeData: [{ name: "hidden" }],
  });

  assert.equal(preview.safeToSubmit, true);
  assert.equal(preview.containsPersonalData, false);
  assert.equal(preview.publicFields.license.officialIntakeAuthorized, false);
  const serialized = JSON.stringify(preview.publicFields) + JSON.stringify(preview.blankDefinition);
  assert.ok(!serialized.includes("u_private_001"));
  assert.ok(!serialized.includes("super-secret-value"));
  assert.ok(!serialized.includes("internal.corp.local"));
  assert.ok(!serialized.includes("Filled-Secret-Answer"));
  assert.ok(!serialized.includes("emp_secret_1"));
  assert.ok(preview.strippedPrivateKeys.includes("tenantSecret"));
  assert.ok(preview.strippedPrivateKeys.includes("internalWebhookUrl"));
  assert.ok(preview.strippedPrivateKeys.includes("answers"));
  assert.ok(preview.strippedPrivateKeys.includes("blankDefinition.fields[0].defaultValue"));

  // Unsafe internal source URL is blocked (EX-11)
  const internalUrlCheck = sanitizeContributionOutbound({
    kind: "source_url",
    title: "Internal HR Portal",
    purpose: "Test internal host block",
    jurisdiction: "CN",
    language: "zh-CN",
    category: "hr",
    sourceUrl: "https://127.0.0.1/admin/forms",
    license: { reusePolicy: "index_only", indexAllowed: true },
  });
  assert.equal(internalUrlCheck.safeToSubmit, false);
  assert.ok(internalUrlCheck.safetyFindings.some((f) => f.code === "INTERNAL_HOST_FORBIDDEN"));

  // Executable or PDF-with-JS file is blocked (EX-11)
  const maliciousPdf = sanitizeContributionOutbound({
    kind: "blank_file",
    title: "Malicious Blank PDF",
    purpose: "Test macro/JS rejection",
    jurisdiction: "US",
    language: "en",
    category: "general",
    license: { spdxId: "Apache-2.0", reusePolicy: "blank_redistributable", redistributeOriginalAllowed: true },
    blankFile: {
      fileName: "form.pdf",
      mediaType: "application/pdf",
      bytes: new TextEncoder().encode("%PDF-1.4\n1 0 obj << /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >>\n%%EOF"),
    },
  });
  assert.equal(maliciousPdf.safeToSubmit, false);
  assert.ok(maliciousPdf.safetyFindings.some((f) => f.code === "EXECUTABLE_OR_MACRO_FILE"));

  // Blank file containing personal data (SSN / real email) is blocked (EX-11)
  const piiPdf = sanitizeContributionOutbound({
    kind: "blank_file",
    title: "Filled Form Accident",
    purpose: "Test PII rejection",
    jurisdiction: "US",
    language: "en",
    category: "tax",
    license: { spdxId: "Apache-2.0", reusePolicy: "blank_redistributable", redistributeOriginalAllowed: true },
    blankFile: {
      fileName: "filled.pdf",
      mediaType: "application/pdf",
      bytes: new TextEncoder().encode("%PDF-1.4 Applicant SSN: 123-45-6789 Email: alice@realcorp.net"),
    },
  });
  assert.equal(piiPdf.safeToSubmit, false);
  assert.ok(piiPdf.safetyFindings.some((f) => f.code === "PII_DETECTED"));
});
