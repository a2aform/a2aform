// Isolated Simulation Practice & Global Public Form Catalog Service for G06.
// Zero formal side effects: simulations NEVER create cases, receipts, uploads, or notifications.
// Covers all 13 SIMULATION_SCENARIO_IDS plus distinguishable catalog entries (form_page, guide, template, simulation).

import type {
  CatalogResourceItem,
  CatalogSearchQuery,
  CatalogSearchResponse,
  DeclarativeConditionNode,
  FormDefinitionSpec,
  FormFieldSpec,
  SimulationMode,
  SimulationResult,
  SimulationScenario,
  SimulationSession,
  UnifiedValidationIssue,
} from "../../../../packages/contracts/src/catalog.ts";
import {
  AgentError,
  pickLocalizedText,
  type AgentCatalogService,
  type AgentExecutionMode,
  type AgentSimulationService,
  type Locale,
} from "./contracts.ts";

function normalizeSearchToken(input: string): string {
  return input
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\-_./·]+/g, "");
}

function getValueAtPath(values: Record<string, unknown>, path: string): unknown {
  const groupMatch = /^([a-zA-Z][a-zA-Z0-9_]*)\[(\d+)\]\.([a-zA-Z][a-zA-Z0-9_]*)$/.exec(path);
  if (groupMatch) {
    const arr = values[groupMatch[1]!];
    const idx = Number(groupMatch[2]!);
    if (Array.isArray(arr) && arr[idx] && typeof arr[idx] === "object") {
      return (arr[idx] as Record<string, unknown>)[groupMatch[3]!];
    }
    return undefined;
  }
  return values[path];
}

/**
 * Shared pure declarative condition evaluator (zero eval / Function; aligned with G01/contracts).
 */
export function evaluateDeclarativeCondition(
  node: DeclarativeConditionNode,
  values: Record<string, unknown>,
): boolean {
  const val = node.fieldPath ? getValueAtPath(values, node.fieldPath) : undefined;
  const cmpVal = node.compareToFieldPath
    ? getValueAtPath(values, node.compareToFieldPath)
    : node.value;

  switch (node.op) {
    case "required":
      return val !== undefined && val !== null && String(val).trim() !== "";
    case "equals":
      return val === cmpVal;
    case "notEquals":
      return val !== cmpVal;
    case "contains":
      return typeof val === "string" && typeof cmpVal === "string" && val.includes(cmpVal);
    case "enum":
      return Array.isArray(node.values) && node.values.includes(val);
    case "before":
      return typeof val === "string" && typeof cmpVal === "string" && val < cmpVal;
    case "after":
      return typeof val === "string" && typeof cmpVal === "string" && val > cmpVal;
    case "dateRange":
      return typeof val === "string" && typeof cmpVal === "string" && val <= cmpVal;
    case "min":
      return typeof val === "number" && node.min !== undefined && val >= node.min;
    case "max":
      return typeof val === "number" && node.max !== undefined && val <= node.max;
    case "minLength":
      return typeof val === "string" && node.min !== undefined && val.length >= node.min;
    case "maxLength":
      return typeof val === "string" && node.max !== undefined && val.length <= node.max;
    case "compare": {
      if (val === undefined || cmpVal === undefined) return true;
      switch (node.compareOp ?? "eq") {
        case "eq":
          return val === cmpVal;
        case "neq":
          return val !== cmpVal;
        case "lt":
          return Number(val) < Number(cmpVal);
        case "lte":
          return Number(val) <= Number(cmpVal);
        case "gt":
          return Number(val) > Number(cmpVal);
        case "gte":
          return Number(val) >= Number(cmpVal);
      }
      return true;
    }
    case "allOf":
      return (node.children ?? []).every((c) => evaluateDeclarativeCondition(c, values));
    case "anyOf":
      return (node.children ?? []).some((c) => evaluateDeclarativeCondition(c, values));
    case "not":
      return !(node.children?.[0] ? evaluateDeclarativeCondition(node.children[0], values) : false);
    case "groupMinItems":
      return Array.isArray(val) && val.length >= (node.min ?? 1);
    case "groupMaxItems":
      return !Array.isArray(val) || val.length <= (node.max ?? 100);
    default:
      return true;
  }
}

/**
 * Shared declarative form validator used by Simulation Engine, IntakeAgentService, and ApplicantAgentCoordinator.
 * Ensures hidden fields are NEVER required and NEVER leaked in active output.
 */
export function evaluateFormDefinitionSpec(
  definition: FormDefinitionSpec,
  rawValues: Record<string, unknown>,
  locale: Locale = "zh-CN",
): {
  issues: UnifiedValidationIssue[];
  activeValues: Record<string, unknown>;
  visibleFieldKeys: string[];
  hiddenFieldKeys: string[];
  validFieldKeys: string[];
} {
  const visibilityMap = new Map<string, DeclarativeConditionNode>();
  for (const rule of definition.visibilityRules) {
    visibilityMap.set(rule.targetPath, rule.condition);
  }
  const reqMap = new Map<string, DeclarativeConditionNode>();
  for (const rule of definition.requirementRules) {
    reqMap.set(rule.targetPath, rule.condition);
  }

  const visibleFieldKeys: string[] = [];
  const hiddenFieldKeys: string[] = [];
  const activeValues: Record<string, unknown> = {};
  const issues: UnifiedValidationIssue[] = [];
  const failedPaths = new Set<string>();

  for (const field of definition.fields) {
    const visCond = visibilityMap.get(field.key);
    const visible = visCond ? evaluateDeclarativeCondition(visCond, rawValues) : true;
    if (!visible) {
      hiddenFieldKeys.push(field.key);
      continue;
    }
    visibleFieldKeys.push(field.key);
    if (rawValues[field.key] !== undefined) {
      activeValues[field.key] = rawValues[field.key];
    }

    const reqCond = reqMap.get(field.key);
    const isRequired = field.required || (reqCond ? evaluateDeclarativeCondition(reqCond, rawValues) : false);
    const val = rawValues[field.key];
    const label = pickLocalizedText(field.label, locale, field.key);

    if (field.type === "group") {
      const items = Array.isArray(val) ? val : [];
      const minItems = field.minItems ?? (isRequired ? 1 : 0);
      const maxItems = field.maxItems ?? 100;
      if (items.length < minItems) {
        failedPaths.add(field.key);
        issues.push({
          errorCode: "TOO_FEW_ITEMS",
          fieldPath: field.key,
          sectionId: field.sectionId,
          severity: "ERROR",
          messageKey: "validation.too_few_items",
          reason:
            locale === "zh-CN"
              ? `「${label}」至少需要 ${minItems} 条记录。`
              : `"${label}" requires at least ${minItems} item(s).`,
          suggestedAction:
            locale === "zh-CN" ? `请补充「${label}」条目。` : `Add items to "${label}".`,
          blocking: true,
        });
      }
      if (items.length > maxItems) {
        failedPaths.add(field.key);
        issues.push({
          errorCode: "TOO_MANY_ITEMS",
          fieldPath: field.key,
          sectionId: field.sectionId,
          severity: "ERROR",
          messageKey: "validation.too_many_items",
          reason:
            locale === "zh-CN"
              ? `「${label}」最多允许 ${maxItems} 条记录。`
              : `"${label}" allows at most ${maxItems} item(s).`,
          suggestedAction:
            locale === "zh-CN" ? `请删减多余的「${label}」条目。` : `Remove extra items from "${label}".`,
          blocking: true,
        });
      }
      items.forEach((entry, idx) => {
        if (!entry || typeof entry !== "object") return;
        const rec = entry as Record<string, unknown>;
        for (const child of field.children ?? []) {
          const cPath = `${field.key}[${idx}].${child.key}`;
          const cVal = rec[child.key];
          if (child.required && (cVal === undefined || cVal === null || String(cVal).trim() === "")) {
            failedPaths.add(cPath);
            const cLabel = pickLocalizedText(child.label, locale, child.key);
            issues.push({
              errorCode: child.type === "attachment" ? "MISSING_ATTACHMENT" : "REQUIRED_FIELD_MISSING",
              fieldPath: cPath,
              sectionId: field.sectionId,
              severity: child.type === "attachment" ? "NEEDS_ATTACHMENT" : "ERROR",
              messageKey: "validation.required",
              reason:
                locale === "zh-CN"
                  ? `第 ${idx + 1} 条记录缺少「${cLabel}」。`
                  : `Item #${idx + 1} is missing "${cLabel}".`,
              suggestedAction:
                locale === "zh-CN"
                  ? `请仅补充 ${cPath}（${cLabel}），其他已正确条目将保留。`
                  : `Provide ${cPath} (${cLabel}); other valid entries remain preserved.`,
              blocking: true,
            });
          }
        }
      });
    } else if (isRequired && (val === undefined || val === null || String(val).trim() === "")) {
      failedPaths.add(field.key);
      issues.push({
        errorCode: field.type === "attachment" ? "MISSING_ATTACHMENT" : "REQUIRED_FIELD_MISSING",
        fieldPath: field.key,
        sectionId: field.sectionId,
        severity: field.type === "attachment" ? "NEEDS_ATTACHMENT" : "ERROR",
        messageKey: "validation.required",
        reason:
          locale === "zh-CN"
            ? `缺少必填项「${label}」。`
            : `Missing required field "${label}".`,
        suggestedAction:
          locale === "zh-CN"
            ? `请补充「${label}」。`
            : `Please provide "${label}".`,
        blocking: true,
      });
    }
  }

  for (const vRule of definition.validationRules) {
    if (hiddenFieldKeys.includes(vRule.targetPath)) continue;
    const satisfied = evaluateDeclarativeCondition(vRule.condition, activeValues);
    if (!satisfied) {
      failedPaths.add(vRule.targetPath);
      const fieldSpec = definition.fields.find((f) => f.key === vRule.targetPath);
      const label = fieldSpec ? pickLocalizedText(fieldSpec.label, locale, vRule.targetPath) : vRule.targetPath;
      issues.push({
        errorCode: vRule.errorCode,
        fieldPath: vRule.targetPath,
        sectionId: vRule.sectionId,
        severity: vRule.severity ?? "ERROR",
        messageKey: vRule.messageKey,
        reason:
          locale === "zh-CN"
            ? `字段「${label}」未通过规则校验（${vRule.errorCode}）。`
            : `Field "${label}" failed validation (${vRule.errorCode}).`,
        suggestedAction:
          locale === "zh-CN"
            ? `请对照原始资料核实并修正「${label}」，不要凭空猜测。`
            : `Verify "${label}" against source records and correct it without guessing.`,
        blocking: (vRule.severity ?? "ERROR") !== "WARNING" && (vRule.severity ?? "ERROR") !== "INFO",
      });
    }
  }

  const validFieldKeys = visibleFieldKeys.filter((k) => {
    const hasVal = activeValues[k] !== undefined && activeValues[k] !== null && String(activeValues[k]).trim() !== "";
    if (!hasVal) return false;
    return !failedPaths.has(k) && ![...failedPaths].some((fp) => fp.startsWith(`${k}[`));
  });

  return { issues, activeValues, visibleFieldKeys, hiddenFieldKeys, validFieldKeys };
}

function makeSimpleField(
  key: string,
  zh: string,
  en: string,
  type: FormFieldSpec["type"] = "text",
  required = true,
  extra: Partial<FormFieldSpec> = {},
): FormFieldSpec {
  return {
    key,
    type,
    label: { "zh-CN": zh, en, ja: en, es: en },
    required,
    ...extra,
  };
}

function buildScenarioDefinitions(): SimulationScenario[] {
  const disclaimer = {
    "zh-CN": "独立模拟演练模式：仅使用虚构测试资料，非官方受理，不产生正式申请、回执、上传或对外通知。",
    en: "Independent simulation practice only: uses fictional test data, has no official affiliation, and creates zero formal applications, receipts, uploads, or notifications.",
    ja: "独立したシミュレーション練習のみ：架空データのみを使用し、公的機関との提携はなく、正式申請・受領証・通知は一切発生しません。",
    es: "Solo práctica de simulación independiente: usa datos ficticios, sin afiliación oficial y sin crear solicitudes formales, recibos ni notificaciones.",
  };

  const scenarios: SimulationScenario[] = [
    {
      scenarioId: "us-ds160",
      boundaryKind: "simulation_practice",
      title: {
        "zh-CN": "美国 DS-160 填报演练",
        en: "DS-160 Nonimmigrant Visa Practice",
        ja: "DS-160 記入練習",
        es: "Práctica del DS-160",
      },
      jurisdiction: "US",
      category: "visa",
      publicAffairsPracticeOnly: true,
      officialDisclaimer: disclaimer,
      sourceUrl:
        "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/forms/ds-160-online-nonimmigrant-visa-application.html",
      definition: {
        schemaVersion: "1.0.0",
        slug: "us-ds160",
        title: { "zh-CN": "美国 DS-160 填报演练", en: "DS-160 Practice" },
        jurisdiction: "US",
        category: "visa",
        applicableYear: 2026,
        sourceLocale: "en",
        supportedLocales: ["zh-CN", "en", "ja", "es"],
        defaultLocale: "zh-CN",
        sections: [{ sectionId: "travel", title: { "zh-CN": "行程与联系人", en: "Travel & Contact" }, fieldKeys: ["applicantName", "itineraryDepartureDate", "scheduleDepartureDate", "usContactName"] }],
        fields: [
          makeSimpleField("applicantName", "申请人姓名（虚构）", "Applicant Name (Fictional)", "personName"),
          makeSimpleField("itineraryDepartureDate", "行程单出发日", "Itinerary Departure Date", "date"),
          makeSimpleField("scheduleDepartureDate", "日程表出发日", "Schedule Departure Date", "date"),
          makeSimpleField("usContactName", "在美联系人（虚构）", "U.S. Point of Contact (Fictional)", "text"),
        ],
        visibilityRules: [],
        requirementRules: [],
        validationRules: [
          {
            ruleId: "ds160-date-match",
            errorCode: "DATE_CONFLICT_NEEDS_VERIFICATION",
            targetPath: "scheduleDepartureDate",
            severity: "ERROR",
            condition: {
              op: "equals",
              fieldPath: "scheduleDepartureDate",
              compareToFieldPath: "itineraryDepartureDate",
            },
            messageKey: "ds160.date_conflict",
          },
        ],
        attachmentRequirements: [],
      },
      syntheticMaterials: [
        {
          materialId: "mat_ds160_1",
          label: { "zh-CN": "示例行程与日程", en: "Sample itinerary & schedule" },
          summary: { "zh-CN": "示例行程写 2026-06-12，日程表写 2026-06-21。", en: "Itinerary says 2026-06-12, schedule says 2026-06-21." },
          fieldsPatch: {
            applicantName: "LIN XIA (SYNTHETIC)",
            itineraryDepartureDate: "2026-06-12",
            scheduleDepartureDate: "2026-06-21",
            usContactName: "Sample Conference Host",
          },
        },
      ],
      typicalErrorPayload: {
        applicantName: "LIN XIA (SYNTHETIC)",
        itineraryDepartureDate: "2026-06-12",
        scheduleDepartureDate: "2026-06-21",
        usContactName: "Sample Conference Host",
      },
      expectedErrorCodes: ["DATE_CONFLICT_NEEDS_VERIFICATION"],
      correctedPayload: {
        applicantName: "LIN XIA (SYNTHETIC)",
        itineraryDepartureDate: "2026-06-12",
        scheduleDepartureDate: "2026-06-12",
        usContactName: "Sample Conference Host",
      },
      completionCriteria: ["Departure dates reconciled with applicant", "Zero formal side effects"],
    },
    {
      scenarioId: "us-1040",
      boundaryKind: "simulation_practice",
      title: {
        "zh-CN": "IRS Form 1040 材料整理演练",
        en: "IRS Form 1040 Document Checklist Practice",
        ja: "IRS Form 1040 書類整理練習",
        es: "Práctica de documentos IRS Form 1040",
      },
      jurisdiction: "US",
      category: "tax",
      publicAffairsPracticeOnly: true,
      officialDisclaimer: disclaimer,
      sourceUrl: "https://www.irs.gov/forms-pubs/about-form-1040",
      definition: {
        schemaVersion: "1.0.0",
        slug: "us-1040",
        title: { "zh-CN": "Form 1040 材料整理", en: "Form 1040 Checklist" },
        jurisdiction: "US",
        category: "tax",
        applicableYear: 2025,
        sourceLocale: "en",
        supportedLocales: ["zh-CN", "en", "ja", "es"],
        defaultLocale: "zh-CN",
        sections: [{ sectionId: "tax", title: { "zh-CN": "报税年度与收入材料", en: "Tax Year & Wage Statements" }, fieldKeys: ["taxYear", "w2DocumentYear", "filingStatus"] }],
        fields: [
          makeSimpleField("taxYear", "目标申报年度", "Target Tax Year", "integer"),
          makeSimpleField("w2DocumentYear", "工资单材料年度", "Wage Statement Year", "integer"),
          makeSimpleField("filingStatus", "申报身份", "Filing Status", "select"),
        ],
        visibilityRules: [],
        requirementRules: [],
        validationRules: [
          {
            ruleId: "irs-1040-year-match",
            errorCode: "TAX_YEAR_MISMATCH",
            targetPath: "w2DocumentYear",
            severity: "ERROR",
            condition: { op: "equals", fieldPath: "w2DocumentYear", compareToFieldPath: "taxYear" },
            messageKey: "irs1040.year_mismatch",
          },
        ],
        attachmentRequirements: [],
      },
      syntheticMaterials: [
        {
          materialId: "mat_1040_1",
          label: { "zh-CN": "跨年度工资单样例", en: "Mismatched year W-2 sample" },
          summary: { "zh-CN": "申报年度 2025，示例工资单为 2024。", en: "Target year 2025 vs 2024 wage statement." },
          fieldsPatch: { taxYear: 2025, w2DocumentYear: 2024, filingStatus: "single" },
        },
      ],
      typicalErrorPayload: { taxYear: 2025, w2DocumentYear: 2024, filingStatus: "single" },
      expectedErrorCodes: ["TAX_YEAR_MISMATCH"],
      correctedPayload: { taxYear: 2025, w2DocumentYear: 2025, filingStatus: "single" },
      completionCriteria: ["Tax year matches supporting statement year", "Zero formal side effects"],
    },
    {
      scenarioId: "cn-civil-loan",
      boundaryKind: "simulation_practice",
      title: {
        "zh-CN": "中国法院民事起诉状 · 民间借贷演练",
        en: "China Civil Complaint (Private Lending) Practice",
        ja: "中国民事訴状（個人間貸借）練習",
        es: "Práctica de demanda civil (préstamo privado, China)",
      },
      jurisdiction: "CN",
      category: "court",
      publicAffairsPracticeOnly: true,
      officialDisclaimer: disclaimer,
      sourceUrl: "https://zxfw.court.gov.cn/zxfw-statics/qsz/mjjdjf.pdf",
      definition: {
        schemaVersion: "1.0.0",
        slug: "cn-civil-loan",
        title: { "zh-CN": "民事起诉状 · 民间借贷", en: "Civil Complaint Practice" },
        jurisdiction: "CN",
        category: "court",
        applicableYear: 2026,
        sourceLocale: "zh-CN",
        supportedLocales: ["zh-CN", "en", "ja", "es"],
        defaultLocale: "zh-CN",
        sections: [{ sectionId: "facts", title: { "zh-CN": "当事人与转账证据", en: "Parties & Transfer Evidence" }, fieldKeys: ["plaintiffName", "defendantName", "transfers"] }],
        fields: [
          makeSimpleField("plaintiffName", "原告姓名（虚构）", "Plaintiff (Fictional)", "personName"),
          makeSimpleField("defendantName", "被告姓名（虚构）", "Defendant (Fictional)", "personName"),
          {
            key: "transfers",
            type: "group",
            label: { "zh-CN": "借款转账明细", en: "Loan Transfer Entries" },
            required: true,
            minItems: 1,
            maxItems: 20,
            children: [
              makeSimpleField("transferDate", "转账日期", "Transfer Date", "date"),
              makeSimpleField("amount", "金额", "Amount", "money"),
              makeSimpleField("evidenceRef", "对应凭证编号", "Evidence Reference", "text"),
            ],
          },
        ],
        visibilityRules: [],
        requirementRules: [],
        validationRules: [],
        attachmentRequirements: [],
      },
      syntheticMaterials: [
        {
          materialId: "mat_loan_1",
          label: { "zh-CN": "两笔借款记录（第二笔缺凭证）", en: "Two transfers (second missing evidence)" },
          summary: { "zh-CN": "第二笔转账缺少凭证编号。", en: "Second transfer missing evidence reference." },
          fieldsPatch: {
            plaintiffName: "示例原告甲",
            defendantName: "示例被告乙",
            transfers: [
              { transferDate: "2025-03-01", amount: 50000, evidenceRef: "EV-001" },
              { transferDate: "2025-05-10", amount: 30000, evidenceRef: "" },
            ],
          },
        },
      ],
      typicalErrorPayload: {
        plaintiffName: "示例原告甲",
        defendantName: "示例被告乙",
        transfers: [
          { transferDate: "2025-03-01", amount: 50000, evidenceRef: "EV-001" },
          { transferDate: "2025-05-10", amount: 30000, evidenceRef: "" },
        ],
      },
      expectedErrorCodes: ["REQUIRED_FIELD_MISSING"],
      correctedPayload: {
        plaintiffName: "示例原告甲",
        defendantName: "示例被告乙",
        transfers: [
          { transferDate: "2025-03-01", amount: 50000, evidenceRef: "EV-001" },
          { transferDate: "2025-05-10", amount: 30000, evidenceRef: "EV-002" },
        ],
      },
      completionCriteria: ["Every transfer matched to verified evidence", "Zero formal side effects"],
    },
    {
      scenarioId: "asset-interest-disclosure",
      boundaryKind: "simulation_practice",
      title: {
        "zh-CN": "财产与利益申报演练（公职/利益冲突准备）",
        en: "Asset & Conflict-of-Interest Disclosure Practice",
        ja: "資産・利益相反申告練習",
        es: "Práctica de declaración de bienes e intereses",
      },
      jurisdiction: "GLOBAL",
      category: "disclosure",
      publicAffairsPracticeOnly: true,
      officialDisclaimer: {
        "zh-CN":
          "独立虚构演练：明确区分公职人员利益披露与家庭资产核查，不可混用，绝不提交至任何监管或公职机关。",
        en: "Fictional practice only: strictly distinguishes public-official interest disclosure from household asset checks; never submits to any public authority.",
        ja: "架空の練習専用：公職者の利益申告と世帯資産確認を厳格に区別し、公的機関へは一切提出しません。",
        es: "Solo práctica ficticia: distingue estrictamente la declaración de intereses de cargos públicos de la revisión patrimonial familiar; nunca se envía oficialmente.",
      },
      definition: {
        schemaVersion: "1.0.0",
        slug: "asset-interest-disclosure",
        title: { "zh-CN": "财产与利益申报演练", en: "Asset & Interest Disclosure Practice" },
        jurisdiction: "GLOBAL",
        category: "disclosure",
        applicableYear: 2026,
        sourceLocale: "zh-CN",
        supportedLocales: ["zh-CN", "en", "ja", "es"],
        defaultLocale: "zh-CN",
        sections: [
          {
            sectionId: "scope",
            title: { "zh-CN": "适用对象与利益项", en: "Applicability & Interests" },
            fieldKeys: ["disclosureScope", "reportingPeriod", "externalPositions"],
          },
        ],
        fields: [
          makeSimpleField("disclosureScope", "申报类别（区分公职披露/家庭核查）", "Disclosure Scope", "select"),
          makeSimpleField("reportingPeriod", "申报期间", "Reporting Period", "text"),
          makeSimpleField("externalPositions", "外部兼职/关联利益说明", "External Positions & Interests", "textarea"),
        ],
        visibilityRules: [],
        requirementRules: [],
        validationRules: [
          {
            ruleId: "disclosure-scope-explicit",
            errorCode: "INVALID_DISCLOSURE_SCOPE",
            targetPath: "disclosureScope",
            severity: "ERROR",
            condition: {
              op: "enum",
              fieldPath: "disclosureScope",
              values: ["public_official_disclosure", "household_asset_check"],
            },
            messageKey: "disclosure.scope_invalid",
          },
        ],
        attachmentRequirements: [],
      },
      syntheticMaterials: [
        {
          materialId: "mat_asset_1",
          label: { "zh-CN": "未区分适用对象的草稿样例", en: "Ambiguous scope draft sample" },
          summary: { "zh-CN": "未明确区分公职披露与家庭核查且缺少关联利益说明。", en: "Ambiguous scope and missing external positions." },
          fieldsPatch: { disclosureScope: "mixed_unknown", reportingPeriod: "2026", externalPositions: "" },
        },
      ],
      typicalErrorPayload: { disclosureScope: "mixed_unknown", reportingPeriod: "2026", externalPositions: "" },
      expectedErrorCodes: ["INVALID_DISCLOSURE_SCOPE", "REQUIRED_FIELD_MISSING"],
      correctedPayload: {
        disclosureScope: "public_official_disclosure",
        reportingPeriod: "2026",
        externalPositions: "无兼职或关联股权（虚构示例）",
      },
      completionCriteria: ["Scope explicitly separated", "Zero formal side effects"],
    },
    {
      scenarioId: "onboarding",
      boundaryKind: "simulation_practice",
      title: {
        "zh-CN": "新员工入职演练",
        en: "Employee Onboarding Practice",
        ja: "入社手続き練習",
        es: "Práctica de incorporación de personal",
      },
      jurisdiction: "GLOBAL",
      category: "hr",
      publicAffairsPracticeOnly: false,
      officialDisclaimer: disclaimer,
      definition: {
        schemaVersion: "1.0.0",
        slug: "onboarding",
        title: { "zh-CN": "新员工入职", en: "Employee Onboarding" },
        jurisdiction: "GLOBAL",
        category: "hr",
        applicableYear: 2026,
        sourceLocale: "zh-CN",
        supportedLocales: ["zh-CN", "en", "ja", "es"],
        defaultLocale: "zh-CN",
        sections: [{ sectionId: "main", title: { "zh-CN": "入职与设备", en: "Start & Equipment" }, fieldKeys: ["startDate", "workMode", "devicePickupMethod", "shippingAddress"] }],
        fields: [
          makeSimpleField("startDate", "入职日期", "Start Date", "date"),
          makeSimpleField("workMode", "办公方式", "Work Mode", "select"),
          makeSimpleField("devicePickupMethod", "设备领取方式", "Device Pickup Method", "select"),
          makeSimpleField("shippingAddress", "设备寄送地址", "Shipping Address", "address", true),
        ],
        visibilityRules: [
          {
            ruleId: "hide-shipping-on-onsite",
            targetPath: "shippingAddress",
            condition: { op: "equals", fieldPath: "devicePickupMethod", value: "shipping" },
          },
        ],
        requirementRules: [],
        validationRules: [],
        attachmentRequirements: [],
      },
      syntheticMaterials: [
        {
          materialId: "mat_onboard_1",
          label: { "zh-CN": "远程入职缺设备领取方式", en: "Remote onboarding missing device pickup" },
          summary: { "zh-CN": "已选远程办公，缺少设备领取方式。", en: "Remote mode selected, device pickup method missing." },
          fieldsPatch: { startDate: "2026-07-01", workMode: "remote", devicePickupMethod: "" },
        },
      ],
      typicalErrorPayload: { startDate: "2026-07-01", workMode: "remote", devicePickupMethod: "" },
      expectedErrorCodes: ["REQUIRED_FIELD_MISSING"],
      correctedPayload: { startDate: "2026-07-01", workMode: "remote", devicePickupMethod: "onsite" },
      completionCriteria: ["Only missing devicePickupMethod asked", "Shipping address hidden when onsite"],
    },
    {
      scenarioId: "relocation",
      boundaryKind: "simulation_practice",
      title: {
        "zh-CN": "安家补贴模拟演练",
        en: "Relocation Allowance Practice",
        ja: "転居手当練習",
        es: "Práctica de ayuda por traslado",
      },
      jurisdiction: "GLOBAL",
      category: "hr",
      publicAffairsPracticeOnly: false,
      officialDisclaimer: disclaimer,
      definition: {
        schemaVersion: "1.0.0",
        slug: "relocation",
        title: { "zh-CN": "安家补贴模拟演练", en: "Relocation Allowance Practice" },
        jurisdiction: "GLOBAL",
        category: "hr",
        applicableYear: 2026,
        sourceLocale: "zh-CN",
        supportedLocales: ["zh-CN", "en", "ja", "es"],
        defaultLocale: "zh-CN",
        sections: [{ sectionId: "lease", title: { "zh-CN": "租约与签署证明", en: "Lease & Proof" }, fieldKeys: ["leaseNo", "leaseStart", "leaseEnd", "proofLeaseNo"] }],
        fields: [
          makeSimpleField("leaseNo", "租约合同编号", "Lease Number", "text"),
          makeSimpleField("leaseStart", "起租日", "Lease Start", "date"),
          makeSimpleField("leaseEnd", "到期日", "Lease End", "date"),
          makeSimpleField("proofLeaseNo", "签署证明上的合同编号", "Proof Lease Number", "text"),
        ],
        visibilityRules: [],
        requirementRules: [],
        validationRules: [
          {
            ruleId: "reloc-date-order",
            errorCode: "INVALID_RANGE",
            targetPath: "leaseEnd",
            severity: "ERROR",
            condition: { op: "dateRange", fieldPath: "leaseStart", compareToFieldPath: "leaseEnd" },
            messageKey: "relocation.date_order",
          },
          {
            ruleId: "reloc-lease-match",
            errorCode: "LEASE_NO_MISMATCH",
            targetPath: "proofLeaseNo",
            severity: "ERROR",
            condition: { op: "equals", fieldPath: "proofLeaseNo", compareToFieldPath: "leaseNo" },
            messageKey: "relocation.lease_mismatch",
          },
        ],
        attachmentRequirements: [],
      },
      syntheticMaterials: [
        {
          materialId: "mat_reloc_1",
          label: { "zh-CN": "租约 ZL-2846 与错号证明 ZL-1730", en: "Lease ZL-2846 vs proof ZL-1730" },
          summary: { "zh-CN": "合同号不一致。", en: "Lease number mismatch." },
          fieldsPatch: { leaseNo: "ZL-2846", leaseStart: "2026-06-01", leaseEnd: "2027-05-31", proofLeaseNo: "ZL-1730" },
        },
      ],
      typicalErrorPayload: { leaseNo: "ZL-2846", leaseStart: "2026-06-01", leaseEnd: "2027-05-31", proofLeaseNo: "ZL-1730" },
      expectedErrorCodes: ["LEASE_NO_MISMATCH"],
      correctedPayload: { leaseNo: "ZL-2846", leaseStart: "2026-06-01", leaseEnd: "2027-05-31", proofLeaseNo: "ZL-2846" },
      completionCriteria: ["Only mismatched proofLeaseNo corrected", "Zero formal side effects"],
    },
  ];

  // Add the remaining 7 standard scenarios from SIMULATION_SCENARIO_IDS so all 13 work cleanly
  const extraSpecs: {
    id: SimulationScenario["scenarioId"];
    zh: string;
    en: string;
    category: string;
    fieldA: [string, string, string];
    fieldB: [string, string, string];
    errPayload: Record<string, unknown>;
    fixPayload: Record<string, unknown>;
    ruleCode: string;
    ruleCondition: DeclarativeConditionNode;
  }[] = [
    {
      id: "supplier",
      zh: "供应商准入演练",
      en: "Supplier Onboarding Practice",
      category: "enterprise",
      fieldA: ["companyName", "申请企业名称", "Company Name"],
      fieldB: ["licenseCompanyName", "资质材料企业名称", "Certificate Company Name"],
      errPayload: { companyName: "蓝禾科技", licenseCompanyName: "白桦贸易" },
      fixPayload: { companyName: "蓝禾科技", licenseCompanyName: "蓝禾科技" },
      ruleCode: "ENTITY_NAME_MISMATCH",
      ruleCondition: { op: "equals", fieldPath: "licenseCompanyName", compareToFieldPath: "companyName" },
    },
    {
      id: "event",
      zh: "活动报名演练",
      en: "Event Registration Practice",
      category: "community",
      fieldA: ["attendanceMode", "参加方式", "Attendance Mode"],
      fieldB: ["guestCount", "随行人数", "Guest Count"],
      errPayload: { attendanceMode: "in_person", guestCount: "" },
      fixPayload: { attendanceMode: "in_person", guestCount: 1 },
      ruleCode: "REQUIRED_FIELD_MISSING",
      ruleCondition: { op: "required", fieldPath: "guestCount" },
    },
    {
      id: "travel-expense",
      zh: "差旅报销演练",
      en: "Travel Expense Practice",
      category: "finance",
      fieldA: ["receiptCode1", "票据1编号", "Receipt 1 Code"],
      fieldB: ["receiptCode2", "票据2编号", "Receipt 2 Code"],
      errPayload: { receiptCode1: "INV-1001", receiptCode2: "INV-1001" },
      fixPayload: { receiptCode1: "INV-1001", receiptCode2: "INV-1002" },
      ruleCode: "DUPLICATE_RECEIPT",
      ruleCondition: { op: "notEquals", fieldPath: "receiptCode2", compareToFieldPath: "receiptCode1" },
    },
    {
      id: "leave",
      zh: "请假申请演练",
      en: "Leave Request Practice",
      category: "hr",
      fieldA: ["leaveStart", "开始日期", "Start Date"],
      fieldB: ["leaveEnd", "结束日期", "End Date"],
      errPayload: { leaveStart: "2026-07-08", leaveEnd: "2026-07-06" },
      fixPayload: { leaveStart: "2026-07-06", leaveEnd: "2026-07-08" },
      ruleCode: "INVALID_RANGE",
      ruleCondition: { op: "dateRange", fieldPath: "leaveStart", compareToFieldPath: "leaveEnd" },
    },
    {
      id: "device",
      zh: "设备领用演练",
      en: "Equipment Request Practice",
      category: "hr",
      fieldA: ["borrowType", "领用方式", "Borrow Type"],
      fieldB: ["returnPlan", "归还安排", "Return Plan"],
      errPayload: { borrowType: "temporary", returnPlan: "" },
      fixPayload: { borrowType: "temporary", returnPlan: "2026-08-01 归还行政部" },
      ruleCode: "REQUIRED_FIELD_MISSING",
      ruleCondition: { op: "required", fieldPath: "returnPlan" },
    },
    {
      id: "club",
      zh: "学生社团招新演练",
      en: "Student Club Sign-up Practice",
      category: "education",
      fieldA: ["availableSlot", "可用时段", "Available Slot"],
      fieldB: ["interviewSlot", "面试时段", "Interview Slot"],
      errPayload: { availableSlot: "Fri-PM", interviewSlot: "Mon-AM" },
      fixPayload: { availableSlot: "Fri-PM", interviewSlot: "Fri-PM" },
      ruleCode: "SCHEDULE_CONFLICT",
      ruleCondition: { op: "equals", fieldPath: "interviewSlot", compareToFieldPath: "availableSlot" },
    },
    {
      id: "volunteer",
      zh: "志愿者登记演练",
      en: "Volunteer Registration Practice",
      category: "community",
      fieldA: ["serviceSlot", "服务时段", "Service Slot"],
      fieldB: ["trainingSlot", "培训时段", "Training Slot"],
      errPayload: { serviceSlot: "Sat-AM", trainingSlot: "Sat-AM" },
      fixPayload: { serviceSlot: "Sat-AM", trainingSlot: "Sun-AM" },
      ruleCode: "TIME_OVERLAP",
      ruleCondition: { op: "notEquals", fieldPath: "trainingSlot", compareToFieldPath: "serviceSlot" },
    },
  ];

  for (const spec of extraSpecs) {
    scenarios.push({
      scenarioId: spec.id,
      boundaryKind: "simulation_practice",
      title: { "zh-CN": spec.zh, en: spec.en, ja: spec.en, es: spec.en },
      jurisdiction: "GLOBAL",
      category: spec.category,
      publicAffairsPracticeOnly: false,
      officialDisclaimer: disclaimer,
      definition: {
        schemaVersion: "1.0.0",
        slug: spec.id,
        title: { "zh-CN": spec.zh, en: spec.en },
        jurisdiction: "GLOBAL",
        category: spec.category,
        applicableYear: 2026,
        sourceLocale: "zh-CN",
        supportedLocales: ["zh-CN", "en", "ja", "es"],
        defaultLocale: "zh-CN",
        sections: [{ sectionId: "main", title: { "zh-CN": spec.zh, en: spec.en }, fieldKeys: [spec.fieldA[0], spec.fieldB[0]] }],
        fields: [
          makeSimpleField(spec.fieldA[0], spec.fieldA[1], spec.fieldA[2]),
          makeSimpleField(spec.fieldB[0], spec.fieldB[1], spec.fieldB[2]),
        ],
        visibilityRules: [],
        requirementRules: [],
        validationRules: [
          {
            ruleId: `${spec.id}-rule`,
            errorCode: spec.ruleCode,
            targetPath: spec.fieldB[0],
            severity: "ERROR",
            condition: spec.ruleCondition,
            messageKey: `${spec.id}.rule`,
          },
        ],
        attachmentRequirements: [],
      },
      syntheticMaterials: [
        {
          materialId: `mat_${spec.id}`,
          label: { "zh-CN": `${spec.zh}样例`, en: `${spec.en} sample` },
          summary: { "zh-CN": "合成演示数据", en: "Synthetic demo data" },
          fieldsPatch: spec.errPayload,
        },
      ],
      typicalErrorPayload: spec.errPayload,
      expectedErrorCodes: [spec.ruleCode],
      correctedPayload: spec.fixPayload,
      completionCriteria: ["Rule passes cleanly", "Zero formal side effects"],
    });
  }

  return scenarios;
}

function buildDefaultCatalogItems(): CatalogResourceItem[] {
  const now = "2026-12-25T00:00:00.000Z";
  return [
    {
      id: "us-ds160-official-index",
      title: "U.S. Department of State DS-160 Online Application (Official Index)",
      localizedTitles: {
        "zh-CN": "美国国务院 DS-160 在线申请入口（官方索引）",
        en: "U.S. Department of State DS-160 Online Application (Official Index)",
        ja: "米国国務省 DS-160 オンライン申請（公式索引）",
        es: "Solicitud en línea DS-160 del Depto. de Estado (Índice oficial)",
      },
      code: "DS-160",
      country: "US",
      countryZh: "美国",
      countryEn: "United States",
      category: "visa",
      kind: "form_page",
      lang: "en",
      applicableYear: 2026,
      publisher: "U.S. Department of State",
      sourceUrl:
        "https://ceac.state.gov/genniv/",
      sourceOrigin: "ceac.state.gov",
      version: "2026.1",
      reviewStatus: "verified",
      officialAffiliation: false,
      license: {
        reusePolicy: "index_only",
        indexAllowed: true,
        redistributeOriginalAllowed: false,
        templateReuseAllowed: false,
        derivativeAllowed: false,
        translationAllowed: false,
        officialIntakeAuthorized: false,
      },
      allowedActions: ["view_source"],
      checkedAt: now,
      updatedAt: now,
    },
    {
      id: "us-ds160-guide",
      title: "DS-160 Official Filling Guide & Checklist",
      localizedTitles: {
        "zh-CN": "美国签证 DS-160 官方办理指南与材料说明",
        en: "DS-160 Official Filling Guide & Checklist",
        ja: "DS-160 公式記入ガイド・チェックリスト",
        es: "Guía oficial y lista de verificación DS-160",
      },
      code: "DS-160",
      country: "US",
      countryZh: "美国",
      countryEn: "United States",
      category: "visa",
      kind: "guide",
      lang: "en",
      applicableYear: 2026,
      publisher: "U.S. Department of State",
      sourceUrl:
        "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/forms/ds-160-online-nonimmigrant-visa-application.html",
      sourceOrigin: "travel.state.gov",
      version: "2026.1",
      reviewStatus: "verified",
      officialAffiliation: false,
      license: {
        reusePolicy: "index_only",
        indexAllowed: true,
        redistributeOriginalAllowed: false,
        templateReuseAllowed: false,
        derivativeAllowed: false,
        translationAllowed: true,
        officialIntakeAuthorized: false,
      },
      allowedActions: ["view_source"],
      checkedAt: now,
      updatedAt: now,
    },
    {
      id: "us-ds160",
      title: "美国 DS-160 填报演练",
      localizedTitles: {
        "zh-CN": "美国 DS-160 填报演练",
        en: "DS-160 Nonimmigrant Visa Practice",
        ja: "DS-160 記入練習",
        es: "Práctica del DS-160",
      },
      code: "DS-160",
      country: "US",
      countryZh: "美国",
      countryEn: "United States",
      category: "visa",
      kind: "simulation",
      lang: "en",
      applicableYear: 2026,
      publisher: "A2A Form Community Practice (Non-Official)",
      sourceUrl:
        "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/forms/ds-160-online-nonimmigrant-visa-application.html",
      sourceOrigin: "travel.state.gov",
      version: "1.0.0",
      reviewStatus: "verified",
      officialAffiliation: false,
      license: {
        reusePolicy: "practice_only",
        indexAllowed: true,
        redistributeOriginalAllowed: false,
        templateReuseAllowed: false,
        derivativeAllowed: false,
        translationAllowed: true,
        officialIntakeAuthorized: false,
      },
      allowedActions: ["view_source", "simulate", "ai_assist"],
      checkedAt: now,
      updatedAt: now,
    },
    {
      id: "us-1040",
      title: "IRS Form 1040 材料整理演练",
      localizedTitles: {
        "zh-CN": "IRS Form 1040 材料整理演练",
        en: "IRS Form 1040 Document Checklist Practice",
        ja: "IRS Form 1040 書類整理練習",
        es: "Práctica del Formulario 1040 del IRS",
      },
      code: "Form 1040",
      country: "US",
      countryZh: "美国",
      countryEn: "United States",
      category: "tax",
      kind: "simulation",
      lang: "en",
      applicableYear: 2025,
      publisher: "IRS (Source Index — Practice Only)",
      sourceUrl: "https://www.irs.gov/forms-pubs/about-form-1040",
      sourceOrigin: "irs.gov",
      version: "1.0.0",
      reviewStatus: "verified",
      officialAffiliation: false,
      license: {
        reusePolicy: "practice_only",
        indexAllowed: true,
        redistributeOriginalAllowed: false,
        templateReuseAllowed: false,
        derivativeAllowed: false,
        translationAllowed: true,
        officialIntakeAuthorized: false,
      },
      allowedActions: ["view_source", "simulate", "ai_assist"],
      checkedAt: now,
      updatedAt: now,
    },
    {
      id: "cn-civil-loan",
      title: "中国法院民事起诉状 · 民间借贷演练",
      localizedTitles: {
        "zh-CN": "中国法院民事起诉状 · 民间借贷演练",
        en: "China Civil Complaint (Private Lending) Practice",
        ja: "中国民事訴状（個人間貸借）練習",
        es: "Práctica de demanda civil por préstamo privado (China)",
      },
      code: "CN-CIVIL-LOAN",
      country: "CN",
      countryZh: "中国",
      countryEn: "China",
      category: "court",
      kind: "simulation",
      lang: "zh-CN",
      applicableYear: 2026,
      publisher: "人民法院示范文本索引（仅演练）",
      sourceUrl: "https://zxfw.court.gov.cn/zxfw-statics/qsz/mjjdjf.pdf",
      sourceOrigin: "zxfw.court.gov.cn",
      version: "1.0.0",
      reviewStatus: "verified",
      officialAffiliation: false,
      license: {
        reusePolicy: "practice_only",
        indexAllowed: true,
        redistributeOriginalAllowed: false,
        templateReuseAllowed: false,
        derivativeAllowed: false,
        translationAllowed: true,
        officialIntakeAuthorized: false,
      },
      allowedActions: ["view_source", "simulate", "ai_assist"],
      checkedAt: now,
      updatedAt: now,
    },
    {
      id: "asset-interest-disclosure",
      title: "财产与利益申报演练",
      localizedTitles: {
        "zh-CN": "财产与利益申报演练",
        en: "Asset & Interest Disclosure Practice",
        ja: "資産・利益相反申告練習",
        es: "Práctica de declaración de bienes e intereses",
      },
      code: "DISC-ASSET-01",
      country: "GLOBAL",
      countryZh: "通用",
      countryEn: "Global",
      category: "disclosure",
      kind: "simulation",
      lang: "zh-CN",
      applicableYear: 2026,
      publisher: "A2A Form Community Practice (Non-Official)",
      sourceOrigin: "a2aform.org",
      version: "1.0.0",
      reviewStatus: "verified",
      officialAffiliation: false,
      license: {
        reusePolicy: "practice_only",
        indexAllowed: true,
        redistributeOriginalAllowed: false,
        templateReuseAllowed: false,
        derivativeAllowed: false,
        translationAllowed: true,
        officialIntakeAuthorized: false,
      },
      allowedActions: ["simulate", "ai_assist"],
      checkedAt: now,
      updatedAt: now,
    },
    {
      id: "onboarding",
      title: "新员工入职模板",
      localizedTitles: {
        "zh-CN": "新员工入职模板",
        en: "Employee Onboarding Template",
        ja: "入社手続きテンプレート",
        es: "Plantilla de incorporación de personal",
      },
      code: "HR-ONBOARD-01",
      country: "GLOBAL",
      countryZh: "通用",
      countryEn: "Global",
      category: "hr",
      kind: "template",
      lang: "zh-CN",
      applicableYear: 2026,
      publisher: "A2A Form Community",
      sourceOrigin: "a2aform.org",
      version: "1.0.0",
      reviewStatus: "verified",
      officialAffiliation: false,
      license: {
        spdxId: "Apache-2.0",
        attribution: "A2A Form Open Template Authors",
        reusePolicy: "blank_redistributable",
        indexAllowed: true,
        redistributeOriginalAllowed: true,
        templateReuseAllowed: true,
        derivativeAllowed: true,
        translationAllowed: true,
        officialIntakeAuthorized: false,
      },
      allowedActions: ["download_blank", "clone_local", "simulate", "ai_assist"],
      checkedAt: now,
      updatedAt: now,
    },
    {
      id: "relocation",
      title: "安家补贴申请模板",
      localizedTitles: {
        "zh-CN": "安家补贴申请模板",
        en: "Relocation Allowance Template",
        ja: "転居手当テンプレート",
        es: "Plantilla de ayuda por traslado",
      },
      code: "HR-RELOC-03",
      country: "GLOBAL",
      countryZh: "通用",
      countryEn: "Global",
      category: "hr",
      kind: "template",
      lang: "zh-CN",
      applicableYear: 2026,
      publisher: "A2A Form Community",
      sourceOrigin: "a2aform.org",
      version: "3.0.0",
      reviewStatus: "verified",
      officialAffiliation: false,
      license: {
        spdxId: "Apache-2.0",
        attribution: "A2A Form Open Template Authors",
        reusePolicy: "blank_redistributable",
        indexAllowed: true,
        redistributeOriginalAllowed: true,
        templateReuseAllowed: true,
        derivativeAllowed: true,
        translationAllowed: true,
        officialIntakeAuthorized: false,
      },
      allowedActions: ["download_blank", "clone_local", "simulate", "ai_assist"],
      checkedAt: now,
      updatedAt: now,
    },
  ];
}

export class InMemoryAgentSimulationService implements AgentSimulationService, AgentCatalogService {
  private readonly scenarios = new Map<string, SimulationScenario>();
  private readonly catalogItems = new Map<string, CatalogResourceItem>();
  private readonly sessions = new Map<string, SimulationSession>();
  private readonly executionMode: AgentExecutionMode;
  private readonly clock: () => Date;
  private seq = 1;

  constructor(options: {
    executionMode?: AgentExecutionMode;
    clock?: () => Date;
    extraCatalogItems?: CatalogResourceItem[];
  } = {}) {
    this.executionMode = options.executionMode ?? "deterministic-simulator";
    this.clock = options.clock ?? (() => new Date());
    for (const s of buildScenarioDefinitions()) {
      this.scenarios.set(s.scenarioId, s);
    }
    for (const item of buildDefaultCatalogItems()) {
      this.catalogItems.set(item.id, item);
    }
    for (const item of options.extraCatalogItems ?? []) {
      this.catalogItems.set(item.id, item);
    }
  }

  registerCatalogItem(item: CatalogResourceItem): void {
    this.catalogItems.set(item.id, structuredClone(item));
  }

  // --- AgentCatalogService ---

  async searchCatalog(query: CatalogSearchQuery = {}): Promise<CatalogSearchResponse> {
    const qNorm = query.q ? normalizeSearchToken(query.q) : "";
    let list = Array.from(this.catalogItems.values());
    if (query.country) {
      const c = query.country.toUpperCase();
      list = list.filter((i) => i.country.toUpperCase() === c);
    }
    if (query.category) {
      const cat = query.category.toLowerCase();
      list = list.filter((i) => i.category.toLowerCase() === cat);
    }
    if (query.lang) {
      const lang = query.lang.toLowerCase();
      list = list.filter((i) => i.lang.toLowerCase() === lang);
    }
    if (query.kind) {
      list = list.filter((i) => i.kind === query.kind);
    }
    if (query.year !== undefined) {
      list = list.filter((i) => i.applicableYear === query.year);
    }
    if (query.downloadable) {
      list = list.filter((i) => i.allowedActions.includes("download_blank"));
    }
    if (query.simulatable) {
      list = list.filter((i) => i.allowedActions.includes("simulate"));
    }
    if (qNorm) {
      list = list.filter((i) => {
        const hay = [
          i.id,
          i.code ?? "",
          i.title,
          i.category,
          i.country,
          i.countryZh ?? "",
          i.countryEn ?? "",
          i.publisher ?? "",
          ...Object.values(i.localizedTitles ?? {}),
        ]
          .filter(Boolean)
          .map((v) => normalizeSearchToken(String(v)));
        return hay.some((h) => h.includes(qNorm));
      });
    }

    const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);
    const offset = query.cursor ? Number.parseInt(query.cursor, 10) || 0 : 0;
    const page = list.slice(offset, offset + limit);
    const nextCursor = offset + limit < list.length ? String(offset + limit) : undefined;
    return {
      items: structuredClone(page),
      ...(nextCursor ? { nextCursor } : {}),
      indexVersion: "v1",
      etag: `W/"g06-catalog-${this.catalogItems.size}"`,
    };
  }

  async getCatalogItem(id: string): Promise<CatalogResourceItem | null> {
    const found = this.catalogItems.get(id);
    return found ? structuredClone(found) : null;
  }

  async getTemplateDefinition(id: string): Promise<FormDefinitionSpec | null> {
    const scenario = this.scenarios.get(id);
    if (scenario) return structuredClone(scenario.definition);
    return null;
  }

  // --- AgentSimulationService (strictly zero formal side effects) ---

  async listScenarios(): Promise<readonly SimulationScenario[]> {
    return Array.from(this.scenarios.values()).map((s) => structuredClone(s));
  }

  async getScenario(scenarioId: string): Promise<SimulationScenario | null> {
    const found = this.scenarios.get(scenarioId);
    return found ? structuredClone(found) : null;
  }

  async startSimulation(params: {
    scenarioId: string;
    mode?: SimulationMode;
    locale?: Locale;
    loadTypicalErrors?: boolean;
  }) {
    const scenario = this.scenarios.get(params.scenarioId);
    if (!scenario) {
      throw new AgentError(404, "SIMULATION_SCENARIO_NOT_FOUND", `Unknown simulation scenario: ${params.scenarioId}`);
    }
    const locale = params.locale ?? "zh-CN";
    const nowIso = this.clock().toISOString();
    const sessionId = `sim_${String(this.seq++).padStart(4, "0")}`;
    const initialValues = params.loadTypicalErrors ? structuredClone(scenario.typicalErrorPayload) : {};
    const evalRes = evaluateFormDefinitionSpec(scenario.definition, initialValues, locale);
    const passed = evalRes.issues.every((i) => !i.blocking);

    const session: SimulationSession = {
      sessionId,
      scenarioId: scenario.scenarioId,
      boundaryKind: "simulation_practice",
      mode: params.mode ?? "dual_agent",
      status: params.loadTypicalErrors ? (passed ? "IN_PROGRESS" : "NEEDS_FIX") : "STARTED",
      locale,
      syntheticValues: structuredClone(evalRes.activeValues),
      lastIssues: evalRes.issues,
      turnCount: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.sessions.set(sessionId, session);

    const result: SimulationResult = {
      sessionId,
      scenarioId: scenario.scenarioId,
      passed,
      status: session.status,
      issues: evalRes.issues,
      applicantAssistantGuidance:
        locale === "zh-CN"
          ? passed
            ? "当前模拟演练数据已通过检查（仅限练习，不会提交给任何机构）。"
            : `请先核对以下 ${evalRes.issues.length} 个待修正项（已正确项将保持不变）。`
          : passed
            ? "Simulation data passed checks (practice only; never submitted to any organization)."
            : `Please review the ${evalRes.issues.length} unresolved item(s); valid fields remain preserved.`,
      intakeAssistantFeedback:
        locale === "zh-CN"
          ? passed
            ? "收件助手校验通过：模拟练习就绪，可结束并清空练习数据。"
            : `收件助手指出待核实路径：${evalRes.issues.map((i) => i.fieldPath).join("、")}。`
          : passed
            ? "Intake assistant check passed: simulation ready to finish or clear."
            : `Intake assistant flagged unresolved paths: ${evalRes.issues.map((i) => i.fieldPath).join(", ")}.`,
      officialDisclaimer: pickLocalizedText(scenario.officialDisclaimer, locale),
      formalSideEffectsCount: 0,
    };

    return {
      session: structuredClone(session),
      scenario: structuredClone(scenario),
      initialResult: result,
      executionMode: this.executionMode,
      formalSideEffectsCount: 0 as const,
    };
  }

  async validateSimulation(params: {
    sessionId: string;
    valuesPatch?: Record<string, unknown>;
    locale?: Locale;
  }) {
    const session = this.sessions.get(params.sessionId);
    if (!session) {
      throw new AgentError(404, "SIMULATION_SESSION_NOT_FOUND", `Simulation session not found: ${params.sessionId}`);
    }
    if (session.status === "CLEARED") {
      throw new AgentError(409, "SIMULATION_CLEARED", "Simulation session has already been cleared.");
    }
    const scenario = this.scenarios.get(session.scenarioId)!;
    const locale = params.locale ?? session.locale;

    const merged: Record<string, unknown> = {
      ...session.syntheticValues,
      ...(params.valuesPatch ?? {}),
    };
    const evalRes = evaluateFormDefinitionSpec(scenario.definition, merged, locale);
    const passed = evalRes.issues.every((i) => !i.blocking);

    // Strip hidden fields from persisted simulation values (TH-007 / hidden field exclusion)
    session.syntheticValues = structuredClone(evalRes.activeValues);
    session.lastIssues = evalRes.issues;
    session.status = passed ? "IN_PROGRESS" : "NEEDS_FIX";
    session.turnCount += 1;
    session.updatedAt = this.clock().toISOString();

    const unresolvedPaths = evalRes.issues.map((i) => i.fieldPath);
    const result: SimulationResult = {
      sessionId: session.sessionId,
      scenarioId: session.scenarioId,
      passed,
      status: session.status,
      issues: evalRes.issues,
      applicantAssistantGuidance:
        locale === "zh-CN"
          ? passed
            ? "全部模拟校验通过！本次练习未产生任何正式申请、回执或外部发送。"
            : `仅需核实并修改以下未解决项：${unresolvedPaths.join("、")}；其余已正确字段已保留。`
          : passed
            ? "All simulation checks passed! Zero formal applications, receipts, or external sends occurred."
            : `Update only unresolved paths: ${unresolvedPaths.join(", ")}; already valid fields are preserved.`,
      intakeAssistantFeedback:
        locale === "zh-CN"
          ? passed
            ? "收件助手复核通过（模拟模式，禁止转正式提交）。"
            : `收件助手仅追问未解决项：${unresolvedPaths.join("、")}。`
          : passed
            ? "Intake assistant verified simulation data (practice-only; official submission prohibited)."
            : `Intake assistant follow-up limited to unresolved paths: ${unresolvedPaths.join(", ")}.`,
      officialDisclaimer: pickLocalizedText(scenario.officialDisclaimer, locale),
      formalSideEffectsCount: 0,
    };

    return {
      session: structuredClone(session),
      result,
      unresolvedPaths,
      preservedValidFields: evalRes.validFieldKeys,
      executionMode: this.executionMode,
      formalSideEffectsCount: 0 as const,
    };
  }

  async finishSimulation(params: {
    sessionId: string;
    clearAnswers?: boolean;
    locale?: Locale;
  }) {
    const session = this.sessions.get(params.sessionId);
    if (!session) {
      throw new AgentError(404, "SIMULATION_SESSION_NOT_FOUND", `Simulation session not found: ${params.sessionId}`);
    }
    const scenario = this.scenarios.get(session.scenarioId)!;
    const locale = params.locale ?? session.locale;
    const evalRes = evaluateFormDefinitionSpec(scenario.definition, session.syntheticValues, locale);
    const passed = evalRes.issues.every((i) => !i.blocking);

    const clearAnswers = params.clearAnswers ?? false;
    if (clearAnswers) {
      session.syntheticValues = {};
      session.lastIssues = [];
      session.status = "CLEARED";
    } else {
      session.status = passed ? "COMPLETED" : "NEEDS_FIX";
    }
    session.updatedAt = this.clock().toISOString();

    const result: SimulationResult = {
      sessionId: session.sessionId,
      scenarioId: session.scenarioId,
      passed: clearAnswers ? true : passed,
      status: session.status,
      issues: clearAnswers ? [] : evalRes.issues,
      applicantAssistantGuidance:
        locale === "zh-CN"
          ? clearAnswers
            ? "模拟练习答案已全部清空，未保留任何练习数据，且未产生正式提交。"
            : "模拟练习已结束（零正式副作用）。如需正式办理，请前往官方来源或机构正式表单链接。"
          : clearAnswers
            ? "All practice answers have been cleared with zero retention and zero official submission."
            : "Simulation finished with zero formal side effects. Visit the official source or verified intake link for formal filing.",
      intakeAssistantFeedback:
        locale === "zh-CN"
          ? "模拟会话已关闭：正式申请=0，回执=0，附件=0，通知=0。"
          : "Simulation closed: formalCases=0, receipts=0, attachments=0, notifications=0.",
      officialDisclaimer: pickLocalizedText(scenario.officialDisclaimer, locale),
      formalSideEffectsCount: 0,
    };

    return {
      session: structuredClone(session),
      result,
      cleared: clearAnswers,
      officialSubmissionCreated: false as const,
      formalSideEffectsCount: 0 as const,
      ...(scenario.sourceUrl ? { sourceUrl: scenario.sourceUrl } : {}),
      executionMode: this.executionMode,
    };
  }

  async getSimulationSession(sessionId: string): Promise<SimulationSession | null> {
    const s = this.sessions.get(sessionId);
    return s ? structuredClone(s) : null;
  }
}
