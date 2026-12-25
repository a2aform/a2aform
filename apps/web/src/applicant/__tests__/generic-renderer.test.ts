import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FormDefinitionSpec } from "@a2aform/contracts";
import { I18nProvider, SUPPORTED_LOCALES } from "../../i18n";
import {
  AiAssistPanel,
  GenericFormRenderer,
  buildStructuredAiPrompt,
  evaluateFormDefinition,
  parseAiSuggestionPayload,
  stripHiddenFields,
} from "../index";

const ONBOARDING_DEF: FormDefinitionSpec = {
  schemaVersion: "1.0.0",
  slug: "onboarding",
  title: {
    "zh-CN": "新员工入职",
    en: "Employee Onboarding",
    ja: "入社手続き",
    es: "Incorporación de personal",
  },
  jurisdiction: "GLOBAL",
  category: "hr",
  sourceLocale: "zh-CN",
  supportedLocales: ["zh-CN", "en", "ja", "es"],
  defaultLocale: "zh-CN",
  sections: [
    {
      sectionId: "basic",
      title: { "zh-CN": "基本信息", en: "Basic Info", ja: "基本情報", es: "Datos básicos" },
      fieldKeys: ["employeeName", "workMode", "pickupMethod", "shippingAddress", "bankAccount"],
    },
  ],
  fields: [
    {
      key: "employeeName",
      type: "personName",
      label: { "zh-CN": "员工姓名", en: "Employee Name", ja: "氏名", es: "Nombre" },
      required: true,
    },
    {
      key: "workMode",
      type: "select",
      label: { "zh-CN": "办公方式", en: "Work Mode", ja: "勤務形態", es: "Modalidad" },
      required: true,
      options: [
        { value: "remote", label: { "zh-CN": "远程办公", en: "Remote", ja: "リモート", es: "Remoto" } },
        { value: "onsite", label: { "zh-CN": "现场办公", en: "Onsite", ja: "出社", es: "Presencial" } },
      ],
    },
    {
      key: "pickupMethod",
      type: "select",
      label: { "zh-CN": "设备领取方式", en: "Device Pickup", ja: "端末受取", es: "Recogida" },
      required: true,
      options: [
        { value: "onsite", label: { "zh-CN": "现场领用", en: "Onsite Pickup", ja: "現地受取", es: "Presencial" } },
        { value: "courier", label: { "zh-CN": "快递寄送", en: "Courier", ja: "郵送", es: "Envío" } },
      ],
    },
    {
      key: "shippingAddress",
      type: "address",
      label: { "zh-CN": "寄送地址", en: "Shipping Address", ja: "送付先住所", es: "Dirección de envío" },
      required: true,
    },
    {
      key: "bankAccount",
      type: "identifier",
      label: { "zh-CN": "工资卡号（仅网页）", en: "Bank Account (Web Only)", ja: "口座番号", es: "Cuenta bancaria" },
      required: false,
      webOnly: true,
    },
  ],
  visibilityRules: [
    {
      ruleId: "vis-shipping",
      targetPath: "shippingAddress",
      condition: { op: "equals", fieldPath: "pickupMethod", value: "courier" },
    },
  ],
  requirementRules: [],
  validationRules: [],
  attachmentRequirements: [],
};

describe("GenericFormRenderer & Declarative Rules & Mode B AI Assist", () => {
  it("TH-007 / EX-07: hides shippingAddress when pickupMethod is onsite and strips it from validation & output", () => {
    const values = {
      employeeName: "林夏",
      workMode: "remote",
      pickupMethod: "onsite",
      shippingAddress: "SHOULD-NOT-LEAK-ADDRESS",
    };

    const issues = evaluateFormDefinition(ONBOARDING_DEF, values, {}, "zh-CN");
    expect(issues).toEqual([]);

    const sanitized = stripHiddenFields(ONBOARDING_DEF, values);
    expect(sanitized.employeeName).toBe("林夏");
    expect(sanitized.pickupMethod).toBe("onsite");
    expect("shippingAddress" in sanitized).toBe(false);

    // Switching to courier makes shippingAddress visible and required
    const courierIssues = evaluateFormDefinition(
      ONBOARDING_DEF,
      { ...values, pickupMethod: "courier", shippingAddress: "" },
      {},
      "en",
    );
    expect(courierIssues.some((i) => i.fieldPath === "shippingAddress")).toBe(true);
  });

  it("Mode B AI Assist: preserves provenance labels, blocks webOnly/unknown fields, and never pre-checks overwrites", () => {
    const prompt = buildStructuredAiPrompt(ONBOARDING_DEF, "https://forms.example.org/f/onboarding", "en");
    expect(prompt).not.toContain("bankAccount");
    expect(prompt).toContain("employeeName");

    const parsed = parseAiSuggestionPayload(
      JSON.stringify({
        suggestions: [
          { key: "employeeName", value: "Other Name", provenance: "AI_SUGGESTED" },
          { key: "workMode", value: "remote", provenance: "USER_PROFILE" },
          { key: "pickupMethod", value: "onsite", provenance: "UNCERTAIN" },
          { key: "bankAccount", value: "6222-secret", provenance: "AI_SUGGESTED" },
          { key: "injectedKey", value: "evil", provenance: "AI_SUGGESTED" },
        ],
      }),
      ONBOARDING_DEF,
      { employeeName: "林夏" },
      "zh-CN",
    );

    expect(parsed.valid).toBe(true);
    const nameCand = parsed.candidates.find((c) => c.key === "employeeName");
    expect(nameCand?.isOverwrite).toBe(true);
    expect(nameCand?.selected).toBe(false); // Never auto-overwrite existing value!

    const workCand = parsed.candidates.find((c) => c.key === "workMode");
    expect(workCand?.provenance).toBe("USER_PROFILE");
    expect(workCand?.selected).toBe(true);

    const pickupCand = parsed.candidates.find((c) => c.key === "pickupMethod");
    expect(pickupCand?.provenance).toBe("UNCERTAIN");
    expect(pickupCand?.selected).toBe(false); // Uncertain items require active confirmation!

    const rejMap = new Map(parsed.rejected.map((r) => [r.key, r.reasonKey]));
    expect(rejMap.get("bankAccount")).toBe("paste.reasonWebOnly");
    expect(rejMap.get("injectedKey")).toBe("paste.reasonUnknown");
  });

  it("renders ARIA error links (aria-invalid, aria-describedby, role=alert) and never renders formal submit in practiceOnly mode", () => {
    const issues = evaluateFormDefinition(
      ONBOARDING_DEF,
      { employeeName: "", workMode: "remote", pickupMethod: "onsite" },
      {},
      "en",
    );
    expect(issues).toHaveLength(1);

    const html = renderToStaticMarkup(
      React.createElement(I18nProvider, {
        initialLocale: "en",
        children: React.createElement(GenericFormRenderer, {
          definition: ONBOARDING_DEF,
          values: { employeeName: "", workMode: "remote", pickupMethod: "onsite" },
          issues,
          practiceOnly: true,
          allowFormalSubmit: true, // Even if true, practiceOnly MUST block formal submit!
          onChangeValues: () => {},
        }),
      }),
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain("aria-describedby=");
    expect(html).toContain("All other filled fields and uploaded files remain intact");
    expect(html).not.toContain("gfr-formal-submit-btn");
  });

  it("renders AiAssistPanel and GenericFormRenderer cleanly across all 4 locales", () => {
    for (const loc of SUPPORTED_LOCALES) {
      const html = renderToStaticMarkup(
        React.createElement(I18nProvider, {
          initialLocale: loc,
          children: React.createElement(AiAssistPanel, {
            definition: ONBOARDING_DEF,
            formUrl: "https://forms.example.org/f/onboarding",
            currentValues: { employeeName: "林夏" },
            onApplyPatch: () => {},
          }),
        }),
      );
      expect(html).toContain("ai-copy-link");
      expect(html).toContain("ai-copy-prompt");
      expect(html).not.toContain("{");
    }
  });
});
