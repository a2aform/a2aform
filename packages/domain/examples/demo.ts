/**
 * Runnable end-to-end demonstration of @a2aform/domain (G01):
 * 1. Universal 31-type field & 26-operator rule engine with hidden-field stripping (TH-007).
 * 2. Cycle detection publish gate (TH-006).
 * 3. Deterministic Dual-Agent Simulation Engine across all 13 scenarios with zero side effects (TH-002..TH-005).
 * 4. Version diffing & local fork upgrade preview (EX-07 / TH-010).
 *
 * Run with:
 *   node packages/domain/examples/demo.ts
 */

import {
  BUILTIN_SIMULATION_SCENARIOS,
  SimulationEngine,
  analyzeFormDefinition,
  cloneTemplateToLocalFork,
  createImmutableTemplateVersion,
  diffTemplateVersions,
  evaluateForm,
  getSimulationScenario,
  previewLocalForkUpgrade,
  updateLocalForkDefinition,
  type TemplateLicense,
} from "../src/index.ts";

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

console.log("=== 1. Dual-Agent Simulation Demo (Onboarding + Asset Disclosure) ===");
const engine = new SimulationEngine({ nowIso: () => "2026-12-25T05:00:00.000Z" });

const s1 = engine.startSession({ scenarioId: "onboarding", mode: "dual_agent", locale: "zh-CN" });
engine.updateSyntheticValues(s1.sessionId, {
  employeeName: "林夏",
  startDate: "2026-07-01",
  workMode: "remote",
  workEmail: "lin.xia@example.org",
  contactPhone: "+86 138 0013 8000",
  familyMembers: [{ memberName: "林远", relationship: "parent" }],
});
const turn1 = engine.checkSession(s1.sessionId);
console.log("Turn 1 status:", turn1.status, "unresolved:", turn1.unresolvedFieldPaths);
console.log("  Personal Assistant:", turn1.applicantAssistantGuidance);

engine.updateSyntheticValues(s1.sessionId, {
  equipmentPickup: "onsite_pickup",
  // Even if stale address exists, hidden field is stripped completely from output!
  shippingAddress: { country: "CN", city: "青屿市", line1: "旧地址1号", postalCode: "266000" },
});
const turn2 = engine.checkSession(s1.sessionId);
console.log(
  "Turn 2 status:",
  turn2.status,
  "shippingAddress stripped:",
  !("shippingAddress" in turn2.sanitizedSyntheticOutput),
  "formalSideEffectsCount:",
  turn2.formalSideEffectsCount,
);
engine.clearSession(s1.sessionId);

console.log(`\n=== 2. Smoke-Checking All ${BUILTIN_SIMULATION_SCENARIOS.length} Built-In Scenarios ===`);
for (const scenario of BUILTIN_SIMULATION_SCENARIOS) {
  const errEval = evaluateForm(scenario.definition, scenario.typicalErrorPayload, { locale: "en" });
  const okEval = evaluateForm(scenario.definition, scenario.correctedPayload, { locale: "en" });
  if (errEval.passed || !okEval.passed) {
    throw new Error(`Unexpected scenario evaluation result for ${scenario.scenarioId}`);
  }
  console.log(
    `  [OK] ${scenario.scenarioId.padEnd(26)} errors=[${errEval.issues.map((i) => i.errorCode).join(", ")}] -> fixed=PASS`,
  );
}

console.log("\n=== 3. Cyclic Visibility Detection (TH-006) ===");
const cyclicCheck = analyzeFormDefinition({
  schemaVersion: "1.0.0",
  slug: "cycle-demo",
  title: "Cycle Demo",
  jurisdiction: "GLOBAL",
  category: "demo",
  sourceLocale: "en",
  supportedLocales: ["en"],
  defaultLocale: "en",
  sections: [{ sectionId: "s1", title: "S1", fieldKeys: ["a", "b"] }],
  fields: [
    { key: "a", type: "text", label: "Field A", required: false },
    { key: "b", type: "text", label: "Field B", required: false },
  ],
  visibilityRules: [
    { ruleId: "r1", targetPath: "a", condition: { op: "equals", fieldPath: "b", value: "1" } },
    { ruleId: "r2", targetPath: "b", condition: { op: "equals", fieldPath: "a", value: "1" } },
  ],
  requirementRules: [],
  validationRules: [],
  attachmentRequirements: [],
});
console.log("Valid:", cyclicCheck.valid, "Detected cycles:", cyclicCheck.cycles);

console.log("\n=== 4. Local Fork Isolation & Version Diff Preview (EX-07) ===");
const v1Def = structuredClone(getSimulationScenario("onboarding")!.definition);
const v1 = createImmutableTemplateVersion({
  templateId: "tpl_onboarding",
  version: "1.0.0",
  versionNumber: 1,
  definition: v1Def,
  license: OPEN_LICENSE,
  publishedAt: "2026-12-25T00:00:00.000Z",
});
const fork = cloneTemplateToLocalFork(v1, {
  localTemplateId: "tpl_org_a_onboarding",
  authorId: "admin_org_a",
  ownerTenantId: "org_a",
  nowIso: "2026-12-25T01:00:00.000Z",
});
const forkDef = structuredClone(fork.definition);
forkDef.fields.push({
  key: "officeFloor",
  type: "text",
  label: { "zh-CN": "楼层", en: "Floor", ja: "フロア", es: "Piso" },
  required: false,
});
const editedFork = updateLocalForkDefinition(fork, forkDef, "2026-12-25T01:10:00.000Z");

const v2Def = structuredClone(v1Def);
v2Def.fields.push({
  key: "costCenter",
  type: "identifier",
  label: { "zh-CN": "成本中心", en: "Cost Center", ja: "コストセンター", es: "Centro de costos" },
  required: true,
});
const v2 = createImmutableTemplateVersion({
  templateId: "tpl_onboarding",
  version: "2.0.0",
  versionNumber: 2,
  definition: v2Def,
  license: OPEN_LICENSE,
  publishedAt: "2026-12-25T02:00:00.000Z",
});
const diff = diffTemplateVersions(v1, v2);
const preview = previewLocalForkUpgrade(editedFork, v1, v2);
console.log("v1 -> v2 breaking:", diff.breaking, "changes:", diff.changes.map((c) => `${c.kind}:${c.path}`));
console.log("Local fork customized:", preview.hasLocalCustomizations, "Side effects:", engine.getSideEffectAudit());
