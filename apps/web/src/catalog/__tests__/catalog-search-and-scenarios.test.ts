import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SIMULATION_SCENARIO_IDS } from "@a2aform/contracts";
import { FixtureApplicantClient } from "../../applicant";
import { I18nProvider, SUPPORTED_LOCALES } from "../../i18n";
import {
  ALL_SIMULATION_SCENARIOS,
  CatalogClient,
  DEFAULT_CATALOG_FILTER,
  DualAgentSimulatePage,
  SYNTHETIC_CATALOG_ITEMS,
  clearSimulationSession,
  createInitialSimulationSession,
  evaluateSimulationTurn,
  normalizeSearchToken,
  searchAndFilterCatalog,
} from "../index";

describe("G04 Catalog Search Normalization, Filtering & 13-Scenario Simulation (TH-001..TH-005, EX-02)", () => {
  it("TH-001 & EX-02: normalizes DS160/DS-160/full-width/intent queries to same topic while keeping form & guide separate", () => {
    expect(normalizeSearchToken("ＤＳ－１６０")).toBe("ds160");
    expect(normalizeSearchToken("DS-160")).toBe("ds160");
    expect(normalizeSearchToken("DS160")).toBe("ds160");

    const queries = ["DS160", "DS-160", "ＤＳ－１６０", "美国签证", "我要办理美国旅游签证"];
    for (const q of queries) {
      const res = searchAndFilterCatalog(
        SYNTHETIC_CATALOG_ITEMS,
        { ...DEFAULT_CATALOG_FILTER, q },
        "zh-CN",
      );
      const ids = res.allMatched.map((i) => i.id);
      expect(ids, `query=${q}`).toContain("us-ds160");
      expect(ids, `query=${q}`).toContain("us-ds160-guide");

      const practice = res.allMatched.find((i) => i.id === "us-ds160")!;
      const guide = res.allMatched.find((i) => i.id === "us-ds160-guide")!;
      // Grouped by topic, NEVER merged into one resource!
      expect(practice.groupKey).toBe("ds-160");
      expect(guide.groupKey).toBe("ds-160");
      expect(practice.kind).toBe("simulation");
      expect(guide.kind).toBe("guide");
      expect(guide.allowedActions).toEqual(["view_source"]);
    }
  });

  it("TH-001 & EX-02: matches 1040, W4/W-4, China court lending, onboarding, and asset disclosure while keeping historical forms out of current recommendations", () => {
    const cases: Array<[string, string]> = [
      ["1040", "us-1040"],
      ["个人所得税 1040", "us-1040"],
      ["W4", "us-w4"],
      ["W-4", "us-w4"],
      ["中国法院", "cn-civil-loan"],
      ["中国法院起诉状", "cn-civil-loan"],
      ["民间借贷", "cn-civil-loan"],
      ["新员工入职", "onboarding"],
      ["员工入职表", "onboarding"],
      ["公司入职", "onboarding"],
      ["财产申报", "asset-interest-disclosure"],
    ];

    for (const [q, expectedId] of cases) {
      const res = searchAndFilterCatalog(
        SYNTHETIC_CATALOG_ITEMS,
        { ...DEFAULT_CATALOG_FILTER, q },
        "zh-CN",
      );
      expect(res.allMatched.map((i) => i.id), `query=${q}`).toContain(expectedId);
    }

    // EX-02: searching "1040" by default MUST NOT recommend historical 2023 version
    const current1040 = searchAndFilterCatalog(
      SYNTHETIC_CATALOG_ITEMS,
      { ...DEFAULT_CATALOG_FILTER, q: "1040" },
      "en",
    );
    expect(current1040.allMatched.map((i) => i.id)).toContain("us-1040");
    expect(current1040.allMatched.map((i) => i.id)).not.toContain("us-1040-2023");

    // Opting in to historical shows 2023 AFTER current 2025 with explicit historical flag
    const withHist = searchAndFilterCatalog(
      SYNTHETIC_CATALOG_ITEMS,
      { ...DEFAULT_CATALOG_FILTER, q: "1040", includeHistorical: true },
      "en",
    );
    expect(withHist.allMatched[0]!.id).toBe("us-1040");
    const histItem = withHist.allMatched.find((i) => i.id === "us-1040-2023");
    expect(histItem?.reviewStatus).toBe("historical");
    expect(histItem?.isDeprecated).toBe(true);
  });

  it("TH-001 & EX-02: region filter strictly isolates jurisdictions and cursor pagination never repeats entries", () => {
    const usOnly = searchAndFilterCatalog(
      SYNTHETIC_CATALOG_ITEMS,
      { ...DEFAULT_CATALOG_FILTER, country: "US" },
      "en",
    );
    expect(usOnly.allMatched.length).toBeGreaterThan(0);
    expect(usOnly.allMatched.every((i) => i.country === "US")).toBe(true);

    const cnOnly = searchAndFilterCatalog(
      SYNTHETIC_CATALOG_ITEMS,
      { ...DEFAULT_CATALOG_FILTER, country: "CN" },
      "zh-CN",
    );
    expect(cnOnly.allMatched.length).toBeGreaterThan(0);
    expect(cnOnly.allMatched.every((i) => i.country === "CN")).toBe(true);

    // Stable pagination across all current entries with pageSize=4
    const seen = new Set<string>();
    let cursor: number | null = 0;
    let pages = 0;
    while (cursor !== null) {
      const page = searchAndFilterCatalog(
        SYNTHETIC_CATALOG_ITEMS,
        { ...DEFAULT_CATALOG_FILTER, pageSize: 4, cursor },
        "en",
      );
      for (const item of page.pageItems) {
        expect(seen.has(item.id)).toBe(false);
        seen.add(item.id);
      }
      cursor = page.nextCursor;
      pages += 1;
    }
    expect(pages).toBeGreaterThanOrEqual(3);
    expect(seen.size).toBeGreaterThanOrEqual(15);
  });

  it("TH-002, TH-003, TH-004: all 13 scenarios trigger expected errors, preserve valid fields, pass on fix, clear with zero residual, and create zero formal side effects", async () => {
    expect(ALL_SIMULATION_SCENARIOS.map((s) => s.scenarioId)).toEqual([...SIMULATION_SCENARIO_IDS]);
    expect(ALL_SIMULATION_SCENARIOS).toHaveLength(13);

    const applicantClient = new FixtureApplicantClient({ initialSignedIn: true, seedTraceDraft: true });
    const catalogClient = new CatalogClient({ persist: false });
    const casesBefore = await applicantClient.listMyCases("relocation", "zh-CN");
    const contribsBefore = catalogClient.getSnapshot().contributions.length;

    for (const sc of ALL_SIMULATION_SCENARIOS) {
      let session = createInitialSimulationSession(sc.scenarioId as typeof SIMULATION_SCENARIO_IDS[number], "zh-CN");

      // Step 1: inject typical error
      const turn1 = evaluateSimulationTurn(sc, session, sc.typicalErrorPayload, "zh-CN");
      session = turn1.session;
      expect(turn1.result.passed, `${sc.scenarioId} should fail on typicalErrorPayload`).toBe(false);
      expect(turn1.result.formalSideEffectsCount).toBe(0);
      for (const expectedCode of sc.expectedErrorCodes) {
        expect(
          turn1.result.issues.map((i) => i.errorCode),
          `${sc.scenarioId} missing expected error ${expectedCode}`,
        ).toContain(expectedCode);
      }
      // Personal assistant guidance asks only about unresolved items (TH-003)
      expect(turn1.result.applicantAssistantGuidance).toBeTruthy();

      // Step 2: fix ONLY flagged item while keeping other fields
      const turn2 = evaluateSimulationTurn(sc, session, sc.correctedPayload, "en");
      session = turn2.session;
      expect(turn2.result.passed, `${sc.scenarioId} should pass on correctedPayload`).toBe(true);
      expect(turn2.result.status).toBe("COMPLETED");
      expect(turn2.result.formalSideEffectsCount).toBe(0);

      // Step 3: clear practice -> zero residual answers or issues (TH-003)
      const cleared = clearSimulationSession(session);
      expect(cleared.status).toBe("CLEARED");
      expect(cleared.syntheticValues).toEqual({});
      expect(cleared.lastIssues).toEqual([]);
    }

    // TH-004: zero formal side effects in cases or contributions
    const casesAfter = await applicantClient.listMyCases("relocation", "zh-CN");
    expect(casesAfter).toEqual(casesBefore);
    expect(catalogClient.getSnapshot().contributions.length).toBe(contribsBefore);
  });

  it("TH-005: public-affairs practice scenarios never offer official intake or formal submit buttons in any locale", () => {
    const publicAffairsIds = ["us-ds160", "us-1040", "cn-civil-loan", "asset-interest-disclosure"] as const;

    for (const id of publicAffairsIds) {
      const item = SYNTHETIC_CATALOG_ITEMS.find((i) => i.id === id)!;
      expect(item.officialAffiliation).toBe(false);
      expect(item.license.officialIntakeAuthorized).toBe(false);
      expect(item.allowedActions).not.toContain("official_intake");

      for (const loc of SUPPORTED_LOCALES) {
        const html = renderToStaticMarkup(
          React.createElement(I18nProvider, {
            initialLocale: loc,
            children: React.createElement(DualAgentSimulatePage, {
              slug: id,
              client: new CatalogClient({ persist: false }),
            }),
          }),
        );
        expect(html).not.toContain("gfr-formal-submit-btn");
        expect(html).toContain("sim-no-formal-submit-note");
        expect(html).toContain("sim-clear-btn");
        expect(html).not.toContain("{");
      }
    }
  });
});
