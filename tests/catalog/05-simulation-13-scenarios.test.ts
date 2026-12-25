/**
 * G08 13-Scenario AI Simulation & Zero Side-Effects Test Suite
 * Covers: TH-002, TH-003, TH-004, TH-005.
 * Verifies every single one of the 13 frozen scenarios (including asset-interest-disclosure)
 * produces expected errors, targeted dual-agent follow-up, clean clear(), and strictly ZERO
 * delta across formal cases, formal receipts, real uploads, and notification queues.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SIMULATION_SCENARIO_IDS } from "../../packages/contracts/src/index.ts";
import {
  ALL_13_SIMULATION_SCENARIOS,
  createThreeInstanceTopology,
} from "./harness/index.ts";

describe("TH-002..TH-005: All 13 AI simulation scenarios, dual-agent follow-up, public-affairs guard & zero side effects", () => {
  it("registers all 13 frozen scenarios including asset-interest-disclosure", async () => {
    const { catalog } = await createThreeInstanceTopology({ syntheticCatalogCount: 50 });
    assert.equal(catalog.simulation.verifyAll13Registered(), true);
    assert.equal(ALL_13_SIMULATION_SCENARIOS.length, 13);
    assert.deepEqual(
      ALL_13_SIMULATION_SCENARIOS.map((s) => s.scenarioId),
      [...SIMULATION_SCENARIO_IDS],
    );
  });

  for (const scenario of ALL_13_SIMULATION_SCENARIOS) {
    it(`TH-002/003/004 [${scenario.scenarioId}]: triggers errors, asks only unresolved items, completes, clears, and causes ZERO formal side effects`, async () => {
      const { catalog, selfHostedA } = await createThreeInstanceTopology({ syntheticCatalogCount: 50 });

      // Snapshot formal counters BEFORE simulation
      const beforeA = selfHostedA.getSideEffectCounters();
      const beforeCatalogOutbox = catalog.outbox.size;
      const beforeCatalogQuarantine = catalog.quarantineFiles.size;

      // Step 1: Start dual-agent practice session
      const session = selfHostedA.simulation.startSession(scenario.scenarioId, "dual_agent", "zh-CN");
      assert.equal(session.boundaryKind, "simulation_practice");

      // Step 2: Run with typicalErrorPayload -> must fail with ALL expected error codes
      const turn1 = selfHostedA.simulation.runTurn(session.sessionId, scenario.typicalErrorPayload);
      assert.equal(turn1.result.passed, false);
      assert.equal(turn1.result.status, "NEEDS_FIX");
      assert.equal(turn1.result.formalSideEffectsCount, 0);
      const turn1Codes = new Set(turn1.result.issues.map((i) => i.errorCode));
      for (const expectedCode of scenario.expectedErrorCodes) {
        assert.ok(
          turn1Codes.has(expectedCode),
          `${scenario.scenarioId} turn 1 expected error code ${expectedCode}, got ${Array.from(turn1Codes).join(",")}`,
        );
      }

      // Step 3 (TH-003): Dual-agent partial fix -> asks ONLY unresolved fields, does NOT re-ask resolved ones
      const turn2 = selfHostedA.simulation.runTurn(session.sessionId, scenario.partialFixPayload);
      assert.equal(turn2.result.passed, false);
      assert.equal(turn2.result.formalSideEffectsCount, 0);
      assert.ok(turn2.askedFieldPaths.length <= turn1.askedFieldPaths.length);
      const turn2Codes = new Set(turn2.result.issues.map((i) => i.errorCode));
      for (const expectedRem of scenario.expectedRemainingErrorCodesAfterPartialFix) {
        assert.ok(turn2Codes.has(expectedRem), `${scenario.scenarioId} turn 2 missing remaining code ${expectedRem}`);
      }
      assert.ok(turn2.result.applicantAssistantGuidance?.includes("Follow up ONLY on unresolved fields"));

      // Step 4: Corrected payload completes practice
      const turn3 = selfHostedA.simulation.runTurn(session.sessionId, scenario.correctedPayload);
      assert.equal(turn3.result.passed, true);
      assert.equal(turn3.result.status, "COMPLETED");
      assert.equal(turn3.result.issues.length, 0);
      assert.equal(turn3.result.formalSideEffectsCount, 0);

      // Step 5 (TH-003): Clear session leaves zero persisted synthetic answers
      const cleared = selfHostedA.simulation.clearSession(session.sessionId);
      assert.equal(cleared.status, "CLEARED");
      assert.deepEqual(cleared.syntheticValues, {});
      assert.deepEqual(cleared.lastIssues, []);

      // Step 6 (TH-004): Strict ZERO delta across ALL formal stores on server & self-hosted node!
      const afterA = selfHostedA.getSideEffectCounters();
      assert.equal(afterA.formalCases - beforeA.formalCases, 0, `${scenario.scenarioId} formal cases delta must be 0`);
      assert.equal(afterA.formalReceipts - beforeA.formalReceipts, 0, `${scenario.scenarioId} formal receipts delta must be 0`);
      assert.equal(afterA.realUploads - beforeA.realUploads, 0, `${scenario.scenarioId} real uploads delta must be 0`);
      assert.equal(afterA.notificationQueue - beforeA.notificationQueue, 0, `${scenario.scenarioId} notification queue delta must be 0`);
      assert.equal(catalog.outbox.size - beforeCatalogOutbox, 0);
      assert.equal(catalog.quarantineFiles.size - beforeCatalogQuarantine, 0);
    });
  }

  it("TH-005: all 4 public-affairs scenarios (visa, tax, court, asset-interest-disclosure) and clones refuse formal submission across Web, MCP, and A2A", async () => {
    const { selfHostedA, roles } = await createThreeInstanceTopology({ syntheticCatalogCount: 50 });
    const publicAffairsIds = ["us-ds160", "us-1040", "cn-civil-loan", "asset-interest-disclosure"] as const;

    for (const id of publicAffairsIds) {
      const scenario = selfHostedA.simulation.getScenario(id);
      assert.equal(scenario.publicAffairsPracticeOnly, true, `${id} must be publicAffairsPracticeOnly=true`);
      assert.ok(scenario.officialDisclaimer?.["zh-CN"], `${id} must include official disclaimer`);

      const session = selfHostedA.simulation.startSession(id, "dual_agent", "zh-CN");
      selfHostedA.simulation.runTurn(session.sessionId, scenario.correctedPayload);

      // Web, MCP, and A2A ALL reject formal submission from simulation
      for (const ch of ["WEB", "MCP", "A2A"] as const) {
        assert.throws(
          () => selfHostedA.simulation.attemptFormalSubmissionFromSimulation(session.sessionId, ch),
          (err: unknown) => (err as { code?: string; status?: number }).code === "SIMULATION_ONLY" && (err as { status?: number }).status === 403,
        );
      }

      // Cloning/publishing a public-affairs practice template as an official org intake instance is ALSO refused!
      assert.throws(
        () =>
          selfHostedA.publishOrganizationInstance(roles.orgAAdmin, {
            slug: `official-${id}`,
            templateId: id,
            definition: scenario.definition,
            pinnedVersion: "1.0.0",
            recipientName: "Attempted Unofficial Org",
            publicAffairsPracticeOnly: true,
          }),
        (err: unknown) => (err as { code?: string; status?: number }).code === "SIMULATION_ONLY" && (err as { status?: number }).status === 403,
      );
    }

    // Verify asset-interest-disclosure explicitly distinguishes public-office disclosure from household asset checks
    const assetScenario = selfHostedA.simulation.getScenario("asset-interest-disclosure");
    assert.ok(assetScenario.disclosureScopeNote?.includes("public-office"));
    assert.ok(assetScenario.disclosureScopeNote?.includes("household"));
  });
});
