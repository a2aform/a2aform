import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SimulationScenario, SimulationScenarioId } from "@a2aform/contracts";
import { I18nProvider, SUPPORTED_LOCALES } from "../../i18n";
import { CatalogClient } from "../client";
import { DualAgentSimulatePage } from "../DualAgentSimulatePage";
import {
  ALL_SIMULATION_SCENARIOS,
  SIMULATION_SCENARIOS,
  createInitialSimulationSession,
  evaluateSimulationTurn,
  getPracticeSuggestion,
  getSimulationScenario,
} from "../scenarios";

const visa = SIMULATION_SCENARIOS["us-ds160"];

function check(scenario: SimulationScenario, values: Record<string, unknown>) {
  const session = createInitialSimulationSession(scenario.scenarioId as SimulationScenarioId, "en");
  return evaluateSimulationTurn(scenario, session, values, "en").result;
}

describe("TH-002 / TH-003 · reviewing a practice change", () => {
  it("preserves the user's unrelated edits after a DS-160 date mismatch", () => {
    const current = { ...visa.typicalErrorPayload, applicantName: "TEST USER", employmentSummary: "TEST JOB", usContactName: "TEST HOTEL" };
    const result = check(visa, current);
    expect(result.issues.map((issue) => issue.fieldPath)).toEqual(["scheduleDepartureDate"]);
    const proposed = getPracticeSuggestion(visa, current, result.issues)!;
    expect(proposed.next).toEqual({ ...current, scheduleDepartureDate: "2026-06-12" });
    expect(current).toEqual({ ...visa.typicalErrorPayload, applicantName: "TEST USER", employmentSummary: "TEST JOB", usContactName: "TEST HOTEL" });
  });

  it("never supplies a canned date when facts or validation have changed", () => {
    const current = visa.typicalErrorPayload;
    const issues = check(visa, current).issues;
    for (const change of [{ itineraryDepartureDate: "2027-03-01" }, { scheduleDepartureDate: "2028-04-11" }]) {
      expect(getPracticeSuggestion(visa, { ...current, ...change }, issues)).toBeNull();
    }
    expect(getPracticeSuggestion(visa, current, [])).toBeNull();
    expect(getPracticeSuggestion(visa, {}, check(visa, {}).issues)).toBeNull();
  });

  it("touches one receipt number without reverting edited amounts, rows or the original input", () => {
    const scenario = SIMULATION_SCENARIOS["travel-expense"];
    const expenses = [
      { category: "TRAIN", receiptNo: "INV-8821", amount: "22" },
      { category: "HOTEL", receiptNo: "INV-8821", amount: "512" },
      { category: "CAR", receiptNo: "INV-3456", amount: "117" },
    ];
    const current = { ...scenario.typicalErrorPayload, expenses };
    const proposal = getPracticeSuggestion(scenario, current, check(scenario, current).issues)!;
    expect(proposal.next.expenses).toEqual([expenses[0], { ...expenses[1], receiptNo: "INV-8822" }, expenses[2]]);
    expect(expenses[1]?.receiptNo).toBe("INV-8821");
    expect(check(scenario, proposal.next).passed).toBe(true);
  });

  it.each(ALL_SIMULATION_SCENARIOS)("can resolve the $scenarioId example using only the flagged field", (scenario) => {
    for (const material of scenario.syntheticMaterials) {
      const values = material.fieldsPatch;
      const { issues } = check(scenario, values);
      const proposal = getPracticeSuggestion(scenario, values, issues);
      expect(proposal).not.toBeNull();
      const changed = Object.keys(proposal!.next).filter((key) => values[key] !== proposal!.next[key]);
      expect(changed).toHaveLength(1);
      expect(issues.some((issue) => issue.blocking && issue.fieldPath === changed[0])).toBe(true);
      expect(check(scenario, proposal!.next).passed).toBe(true);
    }
  });

  it("does not invent a practice for unknown or inherited keys", () => {
    for (const slug of ["unknown", "toString", "__proto__"]) {
      expect(getSimulationScenario(slug)).toBeUndefined();
    }
    for (const locale of SUPPORTED_LOCALES) {
      const html = renderToStaticMarkup(React.createElement(I18nProvider, {
        initialLocale: locale,
        children: React.createElement(DualAgentSimulatePage, { slug: "unknown", client: new CatalogClient({ persist: false }) }),
      }));
      expect(html).toContain("practice-unavailable");
      expect(html).not.toContain("DS-160");
    }
  });
});
