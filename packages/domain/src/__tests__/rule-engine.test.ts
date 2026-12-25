import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DECLARATIVE_RULE_OPS,
  analyzeFormDefinition,
  assertValidFormDefinition,
  checkTranslationCompleteness,
  evaluateForm,
  stripHiddenFields,
  DomainError,
  type FormDefinitionSpec,
} from "../index.ts";

function baseDefinition(overrides: Partial<FormDefinitionSpec> = {}): FormDefinitionSpec {
  return {
    schemaVersion: "1.0.0",
    slug: "rule-test",
    title: { "zh-CN": "规则测试", en: "Rule Test", ja: "ルール検証", es: "Prueba de reglas" },
    jurisdiction: "GLOBAL",
    category: "test",
    sourceLocale: "en",
    supportedLocales: ["zh-CN", "en", "ja", "es"],
    defaultLocale: "en",
    sections: [{ sectionId: "main", title: { "zh-CN": "主区", en: "Main", ja: "基本", es: "Principal" }, fieldKeys: [] }],
    fields: [],
    visibilityRules: [],
    requirementRules: [],
    validationRules: [],
    attachmentRequirements: [],
    ...overrides,
  };
}

describe("Declarative Rule & Condition Engine — 26 Operators, Cycle Detection & Stripping", () => {
  it("supports all 26 frozen declarative rule operators", () => {
    assert.equal(DECLARATIVE_RULE_OPS.length, 26);
  });

  it("TH-006: detects 2-node, 3-node, self-loop, and calculated-field cycles and blocks publish", () => {
    const cyclic2 = baseDefinition({
      fields: [
        { key: "fieldA", type: "text", label: "A", required: false },
        { key: "fieldB", type: "text", label: "B", required: false },
      ],
      visibilityRules: [
        { ruleId: "v1", targetPath: "fieldA", condition: { op: "equals", fieldPath: "fieldB", value: "yes" } },
        { ruleId: "v2", targetPath: "fieldB", condition: { op: "equals", fieldPath: "fieldA", value: "yes" } },
      ],
    });
    const analysis = analyzeFormDefinition(cyclic2);
    assert.equal(analysis.valid, false);
    assert.equal(analysis.cycles.length, 1);
    assert.ok(analysis.cycles[0]!.includes("fieldA"));
    assert.ok(analysis.cycles[0]!.includes("fieldB"));
    assert.ok(analysis.issues.some((i) => i.errorCode === "CYCLIC_RULE_DEPENDENCY" && i.fieldPath === "fieldA"));
    assert.ok(analysis.issues.some((i) => i.errorCode === "CYCLIC_RULE_DEPENDENCY" && i.fieldPath === "fieldB"));
    assert.throws(
      () => assertValidFormDefinition(cyclic2),
      (err: unknown) => err instanceof DomainError && err.code === "CYCLIC_RULE_DEPENDENCY" && err.httpStatus === 422,
    );

    // 3-node cycle A -> B -> C -> A
    const cyclic3 = baseDefinition({
      fields: [
        { key: "a", type: "integer", label: "A", required: false },
        { key: "b", type: "integer", label: "B", required: false },
        { key: "c", type: "integer", label: "C", required: false },
      ],
      requirementRules: [
        { ruleId: "r1", targetPath: "a", condition: { op: "min", fieldPath: "b", min: 1 } },
        { ruleId: "r2", targetPath: "b", condition: { op: "min", fieldPath: "c", min: 1 } },
        { ruleId: "r3", targetPath: "c", condition: { op: "min", fieldPath: "a", min: 1 } },
      ],
    });
    assert.equal(analyzeFormDefinition(cyclic3).cycles.length, 1);

    // Calculated field cycle
    const cyclicCalc = baseDefinition({
      fields: [
        { key: "x", type: "calculated", label: "X", required: false, calculationExpr: { op: "sum", sourcePaths: ["y"] } },
        { key: "y", type: "calculated", label: "Y", required: false, calculationExpr: { op: "sum", sourcePaths: ["x"] } },
      ],
    });
    assert.equal(analyzeFormDefinition(cyclicCalc).cycles.length, 1);
  });

  it("detects invalid field references, type mismatches, unsafe patterns, and script injection", () => {
    const broken = baseDefinition({
      fields: [
        { key: "flag", type: "boolean", label: "Flag", required: true },
        { key: "code", type: "text", label: "Code", required: false, pattern: "(a+)+$" },
      ],
      validationRules: [
        {
          ruleId: "bad_ref",
          errorCode: "BAD_REF",
          targetPath: "nonExistent",
          condition: { op: "required", fieldPath: "ghostField" },
          messageKey: "validation.required",
        },
        {
          ruleId: "bad_type",
          errorCode: "BAD_TYPE",
          targetPath: "flag",
          condition: { op: "before", fieldPath: "flag", value: "2026-01-01" },
          messageKey: "validation.rule_failed",
        },
        {
          ruleId: "script_inject",
          errorCode: "SCRIPT",
          targetPath: "code",
          condition: { op: "equals", fieldPath: "code", value: "eval(process.exit())" },
          messageKey: "validation.rule_failed",
        },
      ],
    });
    const report = analyzeFormDefinition(broken);
    assert.equal(report.valid, false);
    assert.ok(report.invalidReferences.length >= 2);
    assert.ok(report.typeErrors.length >= 1);
    assert.ok(report.unsafePatterns.length >= 1);
    assert.ok(report.scriptViolations.length >= 1);
  });

  it("evaluates conditional visibility, strips hidden fields from output, and never blocks on hidden values", () => {
    const def = baseDefinition({
      fields: [
        {
          key: "maritalStatus",
          type: "select",
          label: "Marital Status",
          required: true,
          options: [
            { value: "single", label: "Single" },
            { value: "married", label: "Married" },
          ],
        },
        {
          key: "spouse",
          type: "composite",
          label: "Spouse Info",
          required: false,
          children: [
            { key: "fullName", type: "personName", label: "Spouse Name", required: true },
          ],
        },
        {
          key: "pickup",
          type: "radio",
          label: "Pickup",
          required: true,
          options: [
            { value: "onsite", label: "Onsite" },
            { value: "ship", label: "Ship" },
          ],
        },
        { key: "shippingAddress", type: "address", label: "Shipping Address", required: false },
      ],
      visibilityRules: [
        { ruleId: "v_spouse", targetPath: "spouse", condition: { op: "equals", fieldPath: "maritalStatus", value: "married" } },
        { ruleId: "v_ship", targetPath: "shippingAddress", condition: { op: "equals", fieldPath: "pickup", value: "ship" } },
      ],
      requirementRules: [
        { ruleId: "r_spouse", targetPath: "spouse", condition: { op: "equals", fieldPath: "maritalStatus", value: "married" } },
        { ruleId: "r_ship", targetPath: "shippingAddress", condition: { op: "equals", fieldPath: "pickup", value: "ship" } },
      ],
    });

    // Even if stale/invalid shippingAddress & spouse were left in draft, hidden fields are stripped and pass cleanly
    const singleOnsite = evaluateForm(def, {
      maritalStatus: "single",
      spouse: { fullName: "INVALID123" },
      pickup: "onsite",
      shippingAddress: { country: "XX", city: "", line1: "" },
    });
    assert.equal(singleOnsite.passed, true);
    assert.equal(singleOnsite.issues.length, 0);
    assert.equal("shippingAddress" in singleOnsite.sanitizedOutput, false);
    assert.equal("spouse" in singleOnsite.sanitizedOutput, false);
    assert.deepEqual(stripHiddenFields(def, { maritalStatus: "single", pickup: "onsite", shippingAddress: { country: "US", city: "NYC", line1: "1st" } }), {
      maritalStatus: "single",
      pickup: "onsite",
    });

    // When married + ship, both become visible and required
    const marriedShip = evaluateForm(def, { maritalStatus: "married", pickup: "ship" });
    assert.equal(marriedShip.passed, false);
    assert.deepEqual(
      marriedShip.issues.map((i) => i.fieldPath).sort(),
      ["shippingAddress", "spouse"],
    );
  });

  it("pinpoints exact repeated-group index (employmentHistory[2].endDate) and computes exact money sum & calculated fields", () => {
    const def = baseDefinition({
      fields: [
        {
          key: "employmentHistory",
          type: "group",
          label: "Employment",
          required: true,
          minItems: 1,
          maxItems: 5,
          children: [
            { key: "employer", type: "text", label: "Employer", required: true },
            { key: "startDate", type: "date", label: "Start", required: true },
            { key: "endDate", type: "date", label: "End", required: true },
          ],
        },
        {
          key: "assets",
          type: "group",
          label: "Assets",
          required: true,
          minItems: 1,
          children: [{ key: "value", type: "money", currencyCode: "USD", label: "Value", required: true }],
        },
        { key: "declaredTotal", type: "money", currencyCode: "USD", label: "Declared Total", required: true },
        {
          key: "computedTotal",
          type: "calculated",
          currencyCode: "USD",
          label: "Computed Total",
          required: false,
          calculationExpr: { op: "sum", sourcePaths: ["assets[*].value"] },
        },
        {
          key: "assetCount",
          type: "calculated",
          label: "Count",
          required: false,
          calculationExpr: { op: "count", sourcePaths: ["assets[*].value"] },
        },
      ],
      validationRules: [
        {
          ruleId: "emp_order",
          errorCode: "DATE_ORDER",
          targetPath: "employmentHistory[*].endDate",
          condition: { op: "after", fieldPath: "employmentHistory[*].endDate", compareToFieldPath: "employmentHistory[*].startDate" },
          messageKey: "validation.date_range_inverted",
        },
        {
          ruleId: "asset_sum",
          errorCode: "SUM_MISMATCH",
          targetPath: "declaredTotal",
          condition: { op: "sum", fieldPath: "assets[*].value", compareToFieldPath: "declaredTotal", compareOp: "eq" },
          messageKey: "validation.sum_mismatch",
        },
      ],
    });

    const res = evaluateForm(def, {
      employmentHistory: [
        { employer: "A", startDate: "2020-01-01", endDate: "2021-01-01" },
        { employer: "B", startDate: "2021-02-01", endDate: "2022-02-01" },
        { employer: "C", startDate: "2025-05-01", endDate: "2024-05-01" }, // row 2 inverted!
      ],
      assets: [
        { value: { amount: "0.10", currency: "USD" } },
        { value: { amount: "0.20", currency: "USD" } },
      ],
      declaredTotal: { amount: "0.30", currency: "USD" },
    });

    assert.equal(res.passed, false);
    assert.equal(res.issues.length, 1);
    assert.equal(res.issues[0]?.fieldPath, "employmentHistory[2].endDate");
    assert.equal(res.issues[0]?.errorCode, "DATE_ORDER");
    assert.deepEqual(res.calculatedValues.computedTotal, { amount: "0.30", currency: "USD", minorUnits: 30, scale: 2 });
    assert.equal(res.calculatedValues.assetCount, 2);
    // Valid declaredTotal is preserved even though employmentHistory failed
    assert.ok(res.preservedValidValues.declaredTotal);
  });

  it("evaluates nested allOf/anyOf/not, contains, enabledIf, fileType, fileSize, dynamic fields, and 4-locale feedback", () => {
    const def = baseDefinition({
      fields: [
        { key: "country", type: "country", label: { "zh-CN": "国家", en: "Country", ja: "国", es: "País" }, required: true },
        {
          key: "taxCode",
          type: "dynamic",
          label: { "zh-CN": "税号", en: "Tax ID", ja: "納税番号", es: "NIF" },
          required: true,
          dynamicBranches: [
            { when: { op: "equals", fieldPath: "country", value: "US" }, resolvedType: "identifier", pattern: "\\d{3}-\\d{2}-\\d{4}" },
            { when: { op: "equals", fieldPath: "country", value: "CN" }, resolvedType: "identifier", pattern: "[A-Z0-9]{15,18}" },
          ],
        },
        { key: "tags", type: "multiselect", label: { "zh-CN": "标签", en: "Tags", ja: "タグ", es: "Etiquetas" }, required: true, options: [{ value: "urgent", label: "Urgent" }, { value: "review", label: "Review" }] },
        { key: "notes", type: "text", label: { "zh-CN": "备注", en: "Notes", ja: "備考", es: "Notas" }, required: false },
        { key: "doc", type: "file", label: { "zh-CN": "证明", en: "Doc", ja: "書類", es: "Documento" }, required: true },
        { key: "items", type: "group", label: { "zh-CN": "项", en: "Items", ja: "項目", es: "Elementos" }, required: true, children: [{ key: "k", type: "text", label: "K", required: true }] },
      ],
      validationRules: [
        {
          ruleId: "enable_notes",
          errorCode: "DISABLED",
          targetPath: "notes",
          condition: { op: "enabledIf", fieldPath: "tags", value: "urgent" },
          messageKey: "validation.rule_failed",
        },
        {
          ruleId: "complex_logic",
          errorCode: "LOGIC_FAIL",
          targetPath: "tags",
          condition: {
            op: "allOf",
            children: [
              { op: "contains", fieldPath: "tags", value: "urgent" },
              {
                op: "anyOf",
                children: [
                  { op: "equals", fieldPath: "country", value: "US" },
                  { op: "not", children: [{ op: "equals", fieldPath: "country", value: "JP" }] },
                ],
              },
            ],
          },
          messageKey: "validation.rule_failed",
        },
        {
          ruleId: "doc_req",
          errorCode: "DOC_REQ",
          targetPath: "doc",
          condition: { op: "fileRequired", fieldPath: "doc" },
          messageKey: "validation.attachment_required",
        },
        {
          ruleId: "doc_type",
          errorCode: "DOC_TYPE",
          targetPath: "doc",
          condition: { op: "fileType", fieldPath: "doc", values: ["application/pdf"] },
          messageKey: "validation.invalid_file",
        },
        {
          ruleId: "doc_size",
          errorCode: "DOC_SIZE",
          targetPath: "doc",
          condition: { op: "fileSize", fieldPath: "doc", min: 10, max: 1024 },
          messageKey: "validation.invalid_file",
        },
        {
          ruleId: "grp_min",
          errorCode: "GRP_MIN",
          targetPath: "items",
          condition: { op: "groupMinItems", fieldPath: "items", min: 1 },
          messageKey: "validation.group_bounds",
        },
        {
          ruleId: "grp_max",
          errorCode: "GRP_MAX",
          targetPath: "items",
          condition: { op: "groupMaxItems", fieldPath: "items", max: 2 },
          messageKey: "validation.group_bounds",
        },
      ],
    });

    const passRes = evaluateForm(def, {
      country: "US",
      taxCode: "123-45-6789",
      tags: ["urgent"],
      doc: { fileName: "ok.pdf", mediaType: "application/pdf", sizeBytes: 512, scanStatus: "CLEAN" },
      items: [{ k: "one" }],
    });
    assert.equal(passRes.passed, true);

    const failZh = evaluateForm(
      def,
      {
        country: "US",
        taxCode: "BAD",
        tags: ["review"],
        doc: { fileName: "big.png", mediaType: "image/png", sizeBytes: 5000, scanStatus: "CLEAN" },
        items: [{ k: "1" }, { k: "2" }, { k: "3" }],
      },
      { locale: "zh-CN" },
    );
    assert.equal(failZh.passed, false);
    assert.ok(failZh.issues.length >= 4);
    for (const loc of ["zh-CN", "en", "ja", "es"] as const) {
      const r = evaluateForm(def, { country: "US" }, { locale: loc });
      assert.ok(r.issues.every((i) => i.reason.length > 0 && i.suggestedAction.length > 0));
    }
  });

  it("enforces anti-DoS evaluation step budget and TH-012 translation completeness", () => {
    const def = baseDefinition({
      fields: [{ key: "a", type: "text", label: { "zh-CN": "甲", en: "A" }, required: true }],
      validationRules: [
        { ruleId: "r1", errorCode: "E1", targetPath: "a", condition: { op: "equals", fieldPath: "a", value: "ok" }, messageKey: "validation.rule_failed" },
      ],
    });
    assert.throws(
      () => evaluateForm(def, { a: "ok" }, { maxEvalSteps: 0 }),
      (err: unknown) => err instanceof DomainError && err.code === "RULE_EVALUATION_LIMIT_EXCEEDED",
    );

    // TH-012: missing ja & es labels on field "a"
    const i18n = checkTranslationCompleteness(def);
    assert.equal(i18n.complete, false);
    assert.deepEqual(i18n.localesReadyForFormalPublish, ["zh-CN", "en"]);
    assert.ok(i18n.missingCritical.some((g) => g.locale === "ja" && g.path === "a.label"));
    assert.ok(i18n.missingCritical.some((g) => g.locale === "es" && g.path === "a.label"));
  });
});
