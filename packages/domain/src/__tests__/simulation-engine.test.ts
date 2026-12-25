import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BUILTIN_SIMULATION_SCENARIOS,
  DomainError,
  InMemoryCaseRepository,
  SIMULATION_SCENARIO_IDS,
  SimulationEngine,
  assertValidFormDefinition,
  checkTranslationCompleteness,
  hasAllBuiltinSimulationScenarios,
} from "../index.ts";

describe("Simulation Engine — 13 Built-in Scenarios, Dual-Agent Loop & Zero Side Effects", () => {
  it("contains all 13 required scenarios with valid acyclic schemas and complete 4-locale translations", () => {
    assert.equal(BUILTIN_SIMULATION_SCENARIOS.length, 13);
    assert.equal(hasAllBuiltinSimulationScenarios(), true);
    for (const id of SIMULATION_SCENARIO_IDS) {
      const scenario = BUILTIN_SIMULATION_SCENARIOS.find((s) => s.scenarioId === id);
      assert.ok(scenario, `Missing built-in scenario ${id}`);
      assertValidFormDefinition(scenario.definition);
      const i18n = checkTranslationCompleteness(scenario.definition);
      assert.equal(
        i18n.complete,
        true,
        `Scenario ${id} missing translations: ${JSON.stringify(i18n.missingCritical)}`,
      );
    }
  });

  it("TH-002: executes all 13 scenarios end-to-end (trigger expected errors -> fix -> pass -> clear)", () => {
    const engine = new SimulationEngine({ nowIso: () => "2026-12-25T04:00:00.000Z" });

    for (const scenario of BUILTIN_SIMULATION_SCENARIOS) {
      const session = engine.startSession({
        scenarioId: scenario.scenarioId,
        mode: "self_practice",
        locale: "zh-CN",
      });
      assert.equal(session.status, "STARTED");

      const brief = engine.explainRequirements(session.sessionId);
      assert.equal(brief.scenarioId, scenario.scenarioId);
      assert.ok(brief.syntheticMaterials.length >= 1);

      // Step 1: submit typical error payload -> triggers all expected error codes
      engine.updateSyntheticValues(session.sessionId, scenario.typicalErrorPayload);
      const errTurn = engine.checkSession(session.sessionId);
      assert.equal(errTurn.passed, false, `Scenario ${scenario.scenarioId} should fail on typicalErrorPayload`);
      assert.equal(errTurn.status, "NEEDS_FIX");
      assert.equal(errTurn.formalSideEffectsCount, 0);
      const actualCodes = new Set(errTurn.issues.map((i) => i.errorCode));
      for (const expectedCode of scenario.expectedErrorCodes) {
        assert.ok(
          actualCodes.has(expectedCode),
          `Scenario ${scenario.scenarioId} expected errorCode ${expectedCode}, got ${[...actualCodes].join(",")}`,
        );
      }

      // Step 2: apply corrected payload -> passes cleanly
      engine.updateSyntheticValues(session.sessionId, scenario.correctedPayload);
      const passTurn = engine.checkSession(session.sessionId);
      assert.equal(
        passTurn.passed,
        true,
        `Scenario ${scenario.scenarioId} failed after correction: ${JSON.stringify(passTurn.issues)}`,
      );
      assert.equal(passTurn.status, "COMPLETED");
      assert.equal(passTurn.formalSideEffectsCount, 0);

      // Step 3: clear session -> zero residual answers
      const cleared = engine.clearSession(session.sessionId);
      assert.equal(cleared.status, "CLEARED");
      assert.deepEqual(cleared.syntheticValues, {});
      assert.deepEqual(cleared.lastIssues, []);
      assert.equal(cleared.turnCount, 0);
    }
  });

  it("TH-003: dual_agent mode follows up ONLY on unresolved items, preserves valid data, and clears cleanly", () => {
    const engine = new SimulationEngine({ nowIso: () => "2026-12-25T04:10:00.000Z" });
    const session = engine.startSession({
      scenarioId: "onboarding",
      mode: "dual_agent",
      locale: "zh-CN",
    });

    // Partially filled: employeeName, startDate, workMode, workEmail, contactPhone, familyMembers are valid;
    // ONLY equipmentPickup is missing!
    engine.updateSyntheticValues(session.sessionId, {
      employeeName: "林夏",
      startDate: "2026-07-01",
      workMode: "remote",
      workEmail: "lin.xia@example.org",
      contactPhone: "+86 138 0013 8000",
      familyMembers: [{ memberName: "林远", relationship: "parent" }],
    });

    const turn1 = engine.checkSession(session.sessionId);
    assert.equal(turn1.passed, false);
    assert.deepEqual(turn1.unresolvedFieldPaths, ["equipmentPickup"]);
    assert.ok(turn1.preservedValidFields.includes("employeeName"));
    assert.ok(turn1.preservedValidFields.includes("workEmail"));
    assert.ok(turn1.applicantAssistantGuidance?.includes("equipmentPickup"));
    assert.ok(!turn1.applicantAssistantGuidance?.includes("workEmail"));
    assert.equal(turn1.followUpQuestions.length, 1);

    // Fix ONLY equipmentPickup to onsite_pickup -> shippingAddress stays hidden and never enters output
    engine.updateSyntheticValues(session.sessionId, { equipmentPickup: "onsite_pickup" });
    const turn2 = engine.checkSession(session.sessionId);
    assert.equal(turn2.passed, true);
    assert.equal(turn2.status, "COMPLETED");
    assert.equal(turn2.unresolvedFieldPaths.length, 0);
    assert.equal("shippingAddress" in turn2.sanitizedSyntheticOutput, false);
    assert.equal(turn2.sanitizedSyntheticOutput.workEmail, "lin.xia@example.org");

    // Clear leaves zero practice data
    const cleared = engine.clearSession(session.sessionId);
    assert.deepEqual(cleared.syntheticValues, {});
    assert.throws(
      () => engine.checkSession(session.sessionId),
      (err: unknown) => err instanceof DomainError && err.code === "INVALID_STATE",
    );
  });

  it("TH-004 & TH-005: enforces zero formal side effects, rejects formal submission/upgrade & personal credentials", () => {
    const engine = new SimulationEngine({ nowIso: () => "2026-12-25T04:20:00.000Z" });
    const formalRepo = new InMemoryCaseRepository();

    const publicScenarios = ["us-ds160", "us-1040", "cn-civil-loan", "asset-interest-disclosure"] as const;
    for (const id of publicScenarios) {
      const s = engine.startSession({ scenarioId: id, mode: "dual_agent", locale: "en" });
      const scenario = engine.getScenario(id);
      assert.equal(scenario.publicAffairsPracticeOnly, true);
      assert.ok(scenario.officialDisclaimer?.en);

      engine.applySyntheticMaterial(s.sessionId, scenario.syntheticMaterials[0]!.materialId);
      const res = engine.checkSession(s.sessionId);
      assert.equal(res.passed, true);
      assert.ok(res.officialDisclaimer && res.officialDisclaimer.length > 20);
      assert.equal(res.formalSideEffectsCount, 0);

      // Formal submission & upgrade strictly forbidden
      assert.throws(
        () => engine.attemptFormalSubmission(s.sessionId),
        (err: unknown) => err instanceof DomainError && err.code === "SIMULATION_ONLY" && err.httpStatus === 403,
      );
      assert.throws(
        () => engine.attemptUpgradeToFormalApplication(s.sessionId, "inst_prod_1"),
        (err: unknown) => err instanceof DomainError && err.code === "SIMULATION_ONLY" && err.httpStatus === 403,
      );
    }

    // Personal/formal credentials cannot enter simulation session
    const s = engine.startSession({ scenarioId: "onboarding" });
    assert.throws(
      () => engine.updateSyntheticValues(s.sessionId, { applicantId: "real_user_123" }),
      (err: unknown) => err instanceof DomainError && err.code === "UNSAFE_OUTBOUND_CONTENT",
    );
    assert.throws(
      () => engine.updateSyntheticValues(s.sessionId, { employeeName: "Bearer secret_live_token_1234567890" }),
      (err: unknown) => err instanceof DomainError && err.code === "UNSAFE_OUTBOUND_CONTENT",
    );

    assert.deepEqual(engine.getSideEffectAudit(), {
      formalCasesCreated: 0,
      formalReceiptsCreated: 0,
      realAttachmentsUploaded: 0,
      outboundEmailsSent: 0,
      formalNotificationsQueued: 0,
    });
    assert.equal(formalRepo.countCases(), 0);
    assert.equal(formalRepo.snapshots.length, 0);
    assert.equal(formalRepo.events.length, 0);
  });
});
