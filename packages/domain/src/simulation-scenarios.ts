/**
 * Built-in 13 Complete Declarative Simulation Scenarios for A2A Form.
 *
 * Every scenario uses the SAME universal `FormDefinitionSpec` and 26-operator
 * declarative rule engine (zero hard-coded per-form flows). All data is strictly
 * synthetic and zero-side-effect (TH-002, TH-003, TH-004, TH-005).
 */

import {
  SIMULATION_SCENARIO_IDS,
  type LocalizedText,
  type SimulationScenario,
  type SimulationScenarioId,
} from "./catalog-models.ts";

function l(zh: string, en: string, ja: string, es: string): LocalizedText {
  return { "zh-CN": zh, en, ja, es };
}

const ALL_LOCALES = ["zh-CN", "en", "ja", "es"] as const;

const PUBLIC_VISA_DISCLAIMER = l(
  "仅限非官方模拟演练：本演练与美国国务院无关，不提供官方签证审批，也不保证签证结果，且不会向任何政府系统提交数据。",
  "Unofficial practice only: Not affiliated with the U.S. Department of State. Provides no official visa approval, no guarantee of issuance, and submits nothing to any government system.",
  "非公式の記入練習専用：米国国務省とは無関係であり、公式審査やビザ発給を保証せず、政府システムへの送信も行いません。",
  "Solo práctica no oficial: Sin afiliación con el Departamento de Estado de EE. UU. No otorga aprobación oficial, no garantiza la visa y no envía datos a sistemas gubernamentales.",
);

const PUBLIC_TAX_DISCLAIMER = l(
  "仅限非官方报税材料整理演练：本演练与美国国税局（IRS）无关，不构成税务建议或官方报税提交，不产生任何正式税务申报记录。",
  "Unofficial tax document preparation practice only: Not affiliated with the IRS. Does not constitute tax advice or official filing and creates zero tax submissions.",
  "非公式の税務書類整理練習：IRSとは無関係であり、税務助言や公式申告ではなく、正式な申告記録は一切作成しません。",
  "Solo práctica no oficial de organización fiscal: Sin afiliación con el IRS. No constituye asesoramiento ni presentación fiscal oficial.",
);

const PUBLIC_COURT_DISCLAIMER = l(
  "仅限非官方起诉状材料梳理演练：本演练与人民法院无隶属关系，不提供司法裁判或法律结果预测，也不会向法院提交任何正式诉讼文书。",
  "Unofficial court complaint preparation practice only: Not affiliated with any court. Provides no judicial ruling or legal outcome prediction and files nothing with any court.",
  "非公式の訴状準備練習：裁判所とは無関係であり、司法判断や結果予測を行わず、正式な提出も一切行いません。",
  "Solo práctica no oficial de preparación judicial: Sin afiliación con tribunales. No emite fallos ni presenta escritos oficiales.",
);

const PUBLIC_ASSET_DISCLAIMER = l(
  "仅限虚构财产与利益申报演练（适用对象：公职或企业利益冲突披露练习，不混用于家庭资产核查）：本演练非官方核查机构，不产生真实核查结论或正式提交记录。",
  "Synthetic asset & interest disclosure practice only (Scope: public-official or corporate conflict-of-interest disclosure; NOT household asset verification). Unofficial practice with zero formal verification or submission.",
  "架空の資産・利害申告練習専用（対象：公職・企業の利益相反開示練習であり、世帯資産審査とは区別されます）。非公式であり正式審査や提出は行いません。",
  "Solo práctica sintética de declaración patrimonial y de intereses (Ámbito: divulgación de cargos públicos o conflictos corporativos; NO verificación patrimonial familiar). Sin validez ni envío oficial.",
);

export const BUILTIN_SIMULATION_SCENARIOS: readonly SimulationScenario[] = [
  // 1. US DS-160 Visa Practice
  {
    scenarioId: "us-ds160",
    boundaryKind: "simulation_practice",
    title: l("美国 DS-160 填报演练", "US DS-160 Practice", "米国 DS-160 記入練習", "Práctica del DS-160"),
    jurisdiction: "US",
    category: "visa",
    publicAffairsPracticeOnly: true,
    officialDisclaimer: PUBLIC_VISA_DISCLAIMER,
    sourceUrl: "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/forms/ds-160-online-nonimmigrant-visa-application.html",
    definition: {
      schemaVersion: "1.0.0",
      slug: "us-ds160",
      title: l("美国 DS-160 填报演练", "US DS-160 Practice", "米国 DS-160 記入練習", "Práctica del DS-160"),
      jurisdiction: "US",
      category: "visa",
      applicableYear: 2026,
      sourceLocale: "en",
      supportedLocales: [...ALL_LOCALES],
      defaultLocale: "zh-CN",
      sections: [
        {
          sectionId: "travel",
          stepIndex: 1,
          title: l("行程与联系人", "Travel & U.S. Contact", "渡航計画と米国連絡先", "Viaje y contacto en EE. UU."),
          fieldKeys: ["applicantName", "travelDepartureDate", "itineraryDepartureDate", "usContactName", "usContactPhone"],
        },
        {
          sectionId: "history",
          stepIndex: 2,
          title: l("工作经历与材料", "Employment History & Itinerary", "職歴と旅程資料", "Historial laboral e itinerario"),
          fieldKeys: ["employmentHistory", "itineraryFile"],
        },
      ],
      fields: [
        { key: "applicantName", type: "personName", label: l("申请人姓名", "Applicant Full Name", "申請者氏名", "Nombre del solicitante"), required: true, sectionId: "travel" },
        { key: "travelDepartureDate", type: "date", label: l("表单填写的出发日期", "Form Departure Date", "申請書上の出発日", "Fecha de salida en formulario"), required: true, sectionId: "travel" },
        { key: "itineraryDepartureDate", type: "date", label: l("行程表出发日期", "Itinerary Departure Date", "日程表の出発日", "Fecha de salida del itinerario"), required: true, sectionId: "travel" },
        { key: "usContactName", type: "personName", label: l("在美联系人", "U.S. Contact Name", "米国連絡先氏名", "Contacto en EE. UU."), required: true, sectionId: "travel" },
        { key: "usContactPhone", type: "phone", label: l("在美联系电话", "U.S. Contact Phone", "米国連絡先電話", "Teléfono en EE. UU."), required: true, sectionId: "travel" },
        {
          key: "employmentHistory",
          type: "group",
          label: l("工作经历", "Employment History", "職歴", "Historial laboral"),
          required: true,
          minItems: 1,
          maxItems: 10,
          sectionId: "history",
          children: [
            { key: "employer", type: "text", label: l("单位名称", "Employer", "勤務先", "Empleador"), required: true },
            { key: "startDate", type: "date", label: l("开始日期", "Start Date", "開始日", "Fecha de inicio"), required: true },
            { key: "endDate", type: "date", label: l("结束日期", "End Date", "終了日", "Fecha de fin"), required: true },
          ],
        },
        {
          key: "itineraryFile",
          type: "file",
          label: l("示例行程单", "Sample Itinerary", "サンプル日程表", "Itinerario de ejemplo"),
          required: true,
          acceptedMediaTypes: ["application/pdf", "image/png"],
          maxBytes: 5_242_880,
          sectionId: "history",
        },
      ],
      visibilityRules: [],
      requirementRules: [],
      validationRules: [
        {
          ruleId: "ds160_departure_match",
          errorCode: "ITINERARY_DATE_CONFLICT",
          targetPath: "travelDepartureDate",
          sectionId: "travel",
          condition: { op: "equals", fieldPath: "travelDepartureDate", compareToFieldPath: "itineraryDepartureDate" },
          messageKey: "validation.rule_failed",
        },
        {
          ruleId: "ds160_emp_order",
          errorCode: "EMPLOYMENT_DATE_ORDER",
          targetPath: "employmentHistory[*].endDate",
          sectionId: "history",
          condition: { op: "after", fieldPath: "employmentHistory[*].endDate", compareToFieldPath: "employmentHistory[*].startDate" },
          messageKey: "validation.date_range_inverted",
        },
      ],
      attachmentRequirements: [
        {
          requirementId: "att_ds160_itinerary",
          fieldPath: "itineraryFile",
          label: l("示例行程单", "Sample Itinerary", "サンプル日程表", "Itinerario de ejemplo"),
          acceptedMediaTypes: ["application/pdf", "image/png"],
          maxBytes: 5_242_880,
          required: true,
        },
      ],
    },
    syntheticMaterials: [
      {
        materialId: "mat_ds160_schedule",
        label: l("合成行程与工作记录包", "Synthetic Itinerary & Work History", "サンプル旅程・職歴セット", "Paquete sintético de itinerario y empleo"),
        summary: l("包含 2026-06-21 核实后的行程单与示例工作经历。", "Contains verified 2026-06-21 itinerary and sample employment timeline.", "確認済み 2026-06-21 の日程表と職歴サンプルを含みます。", "Incluye itinerario verificado 2026-06-21 e historial laboral sintético."),
        fieldsPatch: {
          applicantName: "Lin Xia",
          travelDepartureDate: "2026-06-21",
          itineraryDepartureDate: "2026-06-21",
          usContactName: "Jordan Rivera",
          usContactPhone: "+1-202-555-0142",
          employmentHistory: [
            { employer: "Harbor Labs", startDate: "2023-03-01", endDate: "2025-12-31" },
          ],
          itineraryFile: { fileId: "sim_ds160_1", fileName: "sample-itinerary.pdf", mediaType: "application/pdf", sizeBytes: 120_000, scanStatus: "CLEAN" },
        },
      },
    ],
    typicalErrorPayload: {
      applicantName: "Lin Xia",
      travelDepartureDate: "2026-06-12",
      itineraryDepartureDate: "2026-06-21",
      usContactName: "Jordan Rivera",
      usContactPhone: "+1-202-555-0142",
      employmentHistory: [
        { employer: "Harbor Labs", startDate: "2023-03-01", endDate: "2025-12-31" },
      ],
      itineraryFile: { fileId: "sim_ds160_1", fileName: "sample-itinerary.pdf", mediaType: "application/pdf", sizeBytes: 120_000, scanStatus: "CLEAN" },
    },
    expectedErrorCodes: ["ITINERARY_DATE_CONFLICT"],
    correctedPayload: {
      applicantName: "Lin Xia",
      travelDepartureDate: "2026-06-21",
      itineraryDepartureDate: "2026-06-21",
      usContactName: "Jordan Rivera",
      usContactPhone: "+1-202-555-0142",
      employmentHistory: [
        { employer: "Harbor Labs", startDate: "2023-03-01", endDate: "2025-12-31" },
      ],
      itineraryFile: { fileId: "sim_ds160_1", fileName: "sample-itinerary.pdf", mediaType: "application/pdf", sizeBytes: 120_000, scanStatus: "CLEAN" },
    },
    completionCriteria: [
      "Departure date matches verified itinerary without guessing",
      "Employment history entries have valid date ordering",
      "Zero formal visa records created",
    ],
  },

  // 2. US IRS 1040 Document Checklist
  {
    scenarioId: "us-1040",
    boundaryKind: "simulation_practice",
    title: l("Form 1040 材料整理", "Form 1040 Document Checklist", "Form 1040 書類の整理", "Documentos para el Formulario 1040"),
    jurisdiction: "US",
    category: "tax",
    publicAffairsPracticeOnly: true,
    officialDisclaimer: PUBLIC_TAX_DISCLAIMER,
    sourceUrl: "https://www.irs.gov/forms-pubs/about-form-1040",
    definition: {
      schemaVersion: "1.0.0",
      slug: "us-1040",
      title: l("Form 1040 材料整理", "Form 1040 Document Checklist", "Form 1040 書類の整理", "Documentos para el Formulario 1040"),
      jurisdiction: "US",
      category: "tax",
      applicableYear: 2025,
      sourceLocale: "en",
      supportedLocales: [...ALL_LOCALES],
      defaultLocale: "zh-CN",
      sections: [
        {
          sectionId: "tax_year",
          stepIndex: 1,
          title: l("年度与收入材料", "Tax Year & Income Documents", "申告年度と所得資料", "Año fiscal y documentos de ingresos"),
          fieldKeys: ["taxpayerName", "filingYear", "wageStatementYear", "incomeItems", "declaredGrossIncome", "checklistConfirmed"],
        },
      ],
      fields: [
        { key: "taxpayerName", type: "personName", label: l("纳税人姓名", "Taxpayer Name", "納税者氏名", "Nombre del contribuyente"), required: true, sectionId: "tax_year" },
        { key: "filingYear", type: "integer", label: l("目标申报年度", "Target Filing Year", "申告対象年度", "Año fiscal objetivo"), required: true, min: 2020, max: 2030, sectionId: "tax_year" },
        { key: "wageStatementYear", type: "integer", label: l("收入资料标注年度", "Wage Statement Year", "給与明細の年度", "Año del comprobante salarial"), required: true, min: 2020, max: 2030, sectionId: "tax_year" },
        {
          key: "incomeItems",
          type: "group",
          label: l("收入明细", "Income Line Items", "所得明細", "Partidas de ingresos"),
          required: true,
          minItems: 1,
          sectionId: "tax_year",
          children: [
            { key: "sourceLabel", type: "text", label: l("来源说明", "Income Source", "所得元", "Fuente de ingreso"), required: true },
            { key: "amount", type: "money", currencyCode: "USD", label: l("金额", "Amount", "金額", "Importe"), required: true },
          ],
        },
        { key: "declaredGrossIncome", type: "money", currencyCode: "USD", label: l("汇总收入金额", "Declared Gross Income", "合計所得額", "Ingreso bruto declarado"), required: true, sectionId: "tax_year" },
        { key: "checklistConfirmed", type: "declaration", label: l("确认仅作材料清单整理", "Confirm Checklist-Only Preparation", "書類整理のみの確認", "Confirmar preparación de lista"), required: true, sectionId: "tax_year" },
      ],
      visibilityRules: [],
      requirementRules: [],
      validationRules: [
        {
          ruleId: "tax_year_consistency",
          errorCode: "TAX_YEAR_MISMATCH",
          targetPath: "wageStatementYear",
          sectionId: "tax_year",
          condition: { op: "equals", fieldPath: "wageStatementYear", compareToFieldPath: "filingYear" },
          messageKey: "validation.rule_failed",
        },
        {
          ruleId: "tax_income_sum",
          errorCode: "INCOME_SUM_MISMATCH",
          targetPath: "declaredGrossIncome",
          sectionId: "tax_year",
          condition: { op: "sum", fieldPath: "incomeItems[*].amount", compareToFieldPath: "declaredGrossIncome", compareOp: "eq" },
          messageKey: "validation.sum_mismatch",
        },
      ],
      attachmentRequirements: [],
    },
    syntheticMaterials: [
      {
        materialId: "mat_1040_2025",
        label: l("2025 合成工资单资料", "2025 Synthetic W-2 Sample", "2025年サンプル給与資料", "Muestra salarial sintética 2025"),
        summary: l("匹配 2025 申报年度的虚构收入记录。", "Synthetic income items matching the 2025 filing year.", "2025年度に一致する架空の所得記録。", "Partidas de ingresos sintéticas del año 2025."),
        fieldsPatch: {
          taxpayerName: "Alex Chen",
          filingYear: 2025,
          wageStatementYear: 2025,
          incomeItems: [
            { sourceLabel: "Synthetic Employer W-2", amount: { amount: "65000.00", currency: "USD" } },
            { sourceLabel: "Synthetic Interest 1099-INT", amount: { amount: "450.25", currency: "USD" } },
          ],
          declaredGrossIncome: { amount: "65450.25", currency: "USD" },
          checklistConfirmed: true,
        },
      },
    ],
    typicalErrorPayload: {
      taxpayerName: "Alex Chen",
      filingYear: 2025,
      wageStatementYear: 2024,
      incomeItems: [
        { sourceLabel: "Synthetic Employer W-2", amount: { amount: "65000.00", currency: "USD" } },
        { sourceLabel: "Synthetic Interest 1099-INT", amount: { amount: "450.25", currency: "USD" } },
      ],
      declaredGrossIncome: { amount: "65450.25", currency: "USD" },
      checklistConfirmed: true,
    },
    expectedErrorCodes: ["TAX_YEAR_MISMATCH"],
    correctedPayload: {
      taxpayerName: "Alex Chen",
      filingYear: 2025,
      wageStatementYear: 2025,
      incomeItems: [
        { sourceLabel: "Synthetic Employer W-2", amount: { amount: "65000.00", currency: "USD" } },
        { sourceLabel: "Synthetic Interest 1099-INT", amount: { amount: "450.25", currency: "USD" } },
      ],
      declaredGrossIncome: { amount: "65450.25", currency: "USD" },
      checklistConfirmed: true,
    },
    completionCriteria: [
      "Separated 2024 and 2025 income documents accurately",
      "Income sum reconciles exactly in USD minor units",
      "No official tax filing performed",
    ],
  },

  // 3. China Civil Loan Complaint Preparation
  {
    scenarioId: "cn-civil-loan",
    boundaryKind: "simulation_practice",
    title: l("民事起诉状 · 民间借贷", "Civil Complaint · Private Lending", "民事訴状準備（個人間貸借）", "Demanda civil · Préstamo privado"),
    jurisdiction: "CN",
    category: "court",
    publicAffairsPracticeOnly: true,
    officialDisclaimer: PUBLIC_COURT_DISCLAIMER,
    sourceUrl: "https://zxfw.court.gov.cn/zxfw-statics/qsz/mjjdjf.pdf",
    definition: {
      schemaVersion: "1.0.0",
      slug: "cn-civil-loan",
      title: l("民事起诉状 · 民间借贷", "Civil Complaint · Private Lending", "民事訴状準備（個人間貸借）", "Demanda civil · Préstamo privado"),
      jurisdiction: "CN",
      category: "court",
      applicableYear: 2026,
      sourceLocale: "zh-CN",
      supportedLocales: [...ALL_LOCALES],
      defaultLocale: "zh-CN",
      sections: [
        {
          sectionId: "facts",
          stepIndex: 1,
          title: l("当事人与借款事实", "Parties & Loan Transfers", "当事者と貸借事実", "Partes y transferencias"),
          fieldKeys: ["plaintiffName", "defendantName", "loanTransfers", "claimedPrincipal", "evidenceCatalog"],
        },
      ],
      fields: [
        { key: "plaintiffName", type: "personName", nameOrder: "eastern", label: l("原告姓名", "Plaintiff Name", "原告氏名", "Demandante"), required: true, sectionId: "facts" },
        { key: "defendantName", type: "personName", nameOrder: "eastern", label: l("被告姓名", "Defendant Name", "被告氏名", "Demandado"), required: true, sectionId: "facts" },
        {
          key: "loanTransfers",
          type: "group",
          label: l("借款转账明细", "Loan Transfers", "送金明細", "Transferencias del préstamo"),
          required: true,
          minItems: 1,
          sectionId: "facts",
          children: [
            { key: "transferDate", type: "date", label: l("转账日期", "Transfer Date", "送金日", "Fecha de transferencia"), required: true },
            { key: "amount", type: "money", currencyCode: "CNY", label: l("转账金额", "Transfer Amount", "送金額", "Importe"), required: true },
            { key: "evidenceRef", type: "identifier", label: l("证据编号", "Evidence Ref", "証拠番号", "Referencia de prueba"), required: true },
            { key: "evidenceVerified", type: "boolean", label: l("是否具备对应凭证", "Has Supporting Record", "対応証憑あり", "Tiene comprobante"), required: true },
          ],
        },
        { key: "claimedPrincipal", type: "money", currencyCode: "CNY", label: l("主张本金合计", "Claimed Principal Total", "請求元本合計", "Capital total reclamado"), required: true, sectionId: "facts" },
        { key: "evidenceCatalog", type: "file", label: l("证据目录文件", "Evidence Catalog", "証拠目録", "Catálogo de pruebas"), required: true, acceptedMediaTypes: ["application/pdf"], maxBytes: 10_485_760, sectionId: "facts" },
      ],
      visibilityRules: [],
      requirementRules: [],
      validationRules: [
        {
          ruleId: "loan_transfer_evidence",
          errorCode: "EVIDENCE_PENDING_VERIFICATION",
          targetPath: "loanTransfers[*].evidenceVerified",
          sectionId: "facts",
          condition: { op: "equals", fieldPath: "loanTransfers[*].evidenceVerified", value: true },
          messageKey: "validation.rule_failed",
        },
        {
          ruleId: "loan_principal_sum",
          errorCode: "PRINCIPAL_SUM_MISMATCH",
          targetPath: "claimedPrincipal",
          sectionId: "facts",
          condition: { op: "sum", fieldPath: "loanTransfers[*].amount", compareToFieldPath: "claimedPrincipal", compareOp: "eq" },
          messageKey: "validation.sum_mismatch",
        },
      ],
      attachmentRequirements: [
        {
          requirementId: "att_loan_catalog",
          fieldPath: "evidenceCatalog",
          label: l("证据目录文件", "Evidence Catalog", "証拠目録", "Catálogo de pruebas"),
          acceptedMediaTypes: ["application/pdf"],
          maxBytes: 10_485_760,
          required: true,
        },
      ],
    },
    syntheticMaterials: [
      {
        materialId: "mat_cn_loan_verified",
        label: l("合成两笔转账凭证", "Synthetic Two-Transfer Records", "架空の2件送金記録", "Registros sintéticos de dos transferencias"),
        summary: l("两笔独立转账各有独立凭证且本金精确一致。", "Two distinct transfers each matched with independent evidence.", "2件の独立した送金にそれぞれの証憑を紐付けたサンプル。", "Dos transferencias distintas con comprobantes independientes."),
        fieldsPatch: {
          plaintiffName: "周晴",
          defendantName: "沈岳",
          loanTransfers: [
            { transferDate: "2025-02-10", amount: { amount: "20000.00", currency: "CNY" }, evidenceRef: "EV-01", evidenceVerified: true },
            { transferDate: "2025-04-15", amount: { amount: "15000.00", currency: "CNY" }, evidenceRef: "EV-02", evidenceVerified: true },
          ],
          claimedPrincipal: { amount: "35000.00", currency: "CNY" },
          evidenceCatalog: { fileId: "sim_loan_pdf", fileName: "evidence-list.pdf", mediaType: "application/pdf", sizeBytes: 85_000, scanStatus: "CLEAN" },
        },
      },
    ],
    typicalErrorPayload: {
      plaintiffName: "周晴",
      defendantName: "沈岳",
      loanTransfers: [
        { transferDate: "2025-02-10", amount: { amount: "20000.00", currency: "CNY" }, evidenceRef: "EV-01", evidenceVerified: true },
        { transferDate: "2025-04-15", amount: { amount: "15000.00", currency: "CNY" }, evidenceRef: "EV-02", evidenceVerified: false },
      ],
      claimedPrincipal: { amount: "35000.00", currency: "CNY" },
      evidenceCatalog: { fileId: "sim_loan_pdf", fileName: "evidence-list.pdf", mediaType: "application/pdf", sizeBytes: 85_000, scanStatus: "CLEAN" },
    },
    expectedErrorCodes: ["EVIDENCE_PENDING_VERIFICATION"],
    correctedPayload: {
      plaintiffName: "周晴",
      defendantName: "沈岳",
      loanTransfers: [
        { transferDate: "2025-02-10", amount: { amount: "20000.00", currency: "CNY" }, evidenceRef: "EV-01", evidenceVerified: true },
        { transferDate: "2025-04-15", amount: { amount: "15000.00", currency: "CNY" }, evidenceRef: "EV-02", evidenceVerified: true },
      ],
      claimedPrincipal: { amount: "35000.00", currency: "CNY" },
      evidenceCatalog: { fileId: "sim_loan_pdf", fileName: "evidence-list.pdf", mediaType: "application/pdf", sizeBytes: 85_000, scanStatus: "CLEAN" },
    },
    completionCriteria: [
      "Every transfer entry has its own verified evidence record",
      "Claimed principal matches exact CNY sum of transfers",
      "No judicial filing or ruling produced",
    ],
  },

  // 4. Employee Onboarding (Remote/Onsite Pickup Hides Shipping Address + Family Members Group)
  {
    scenarioId: "onboarding",
    boundaryKind: "simulation_practice",
    title: l("新员工入职", "Employee Onboarding", "入社手続き", "Incorporación de personal"),
    jurisdiction: "GLOBAL",
    category: "hr",
    publicAffairsPracticeOnly: false,
    definition: {
      schemaVersion: "1.0.0",
      slug: "onboarding",
      title: l("新员工入职", "Employee Onboarding", "入社手続き", "Incorporación de personal"),
      jurisdiction: "GLOBAL",
      category: "hr",
      applicableYear: 2026,
      sourceLocale: "zh-CN",
      supportedLocales: [...ALL_LOCALES],
      defaultLocale: "zh-CN",
      sections: [
        {
          sectionId: "work",
          stepIndex: 1,
          title: l("入职与设备安排", "Start Date & Equipment", "入社日と備品受取", "Fecha de inicio y equipo"),
          fieldKeys: ["employeeName", "startDate", "workMode", "equipmentPickup", "shippingAddress", "workEmail", "contactPhone"],
        },
        {
          sectionId: "family",
          stepIndex: 2,
          title: l("家庭成员与紧急联系", "Family Members", "家族情報", "Familiares"),
          fieldKeys: ["familyMembers"],
        },
      ],
      fields: [
        { key: "employeeName", type: "personName", label: l("员工姓名", "Employee Name", "社員氏名", "Nombre del empleado"), required: true, sectionId: "work" },
        { key: "startDate", type: "date", label: l("入职日期", "Start Date", "入社日", "Fecha de ingreso"), required: true, sectionId: "work" },
        {
          key: "workMode",
          type: "radio",
          label: l("办公方式", "Work Mode", "勤務形態", "Modalidad de trabajo"),
          required: true,
          sectionId: "work",
          options: [
            { value: "onsite", label: l("现场办公", "Onsite", "出社", "Presencial") },
            { value: "remote", label: l("远程办公", "Remote", "リモート", "Remoto") },
          ],
        },
        {
          key: "equipmentPickup",
          type: "radio",
          label: l("设备领取方式", "Equipment Pickup", "PC受取方法", "Entrega de equipo"),
          required: true,
          sectionId: "work",
          options: [
            { value: "onsite_pickup", label: l("现场领取", "Onsite Pickup", "現地受取", "Recogida presencial") },
            { value: "courier_delivery", label: l("快递寄送", "Courier Delivery", "配送", "Envío por mensajería") },
          ],
        },
        { key: "shippingAddress", type: "address", label: l("设备寄送地址", "Shipping Address", "配送先住所", "Dirección de envío"), required: false, sectionId: "work" },
        { key: "workEmail", type: "email", label: l("联系邮箱", "Contact Email", "連絡先メール", "Correo de contacto"), required: true, sectionId: "work" },
        { key: "contactPhone", type: "phone", label: l("联系电话", "Phone", "電話番号", "Teléfono"), required: true, sectionId: "work" },
        {
          key: "familyMembers",
          type: "group",
          label: l("家庭成员", "Family Members", "家族構成", "Miembros de la familia"),
          required: true,
          minItems: 1,
          maxItems: 10,
          sectionId: "family",
          children: [
            { key: "memberName", type: "personName", label: l("成员姓名", "Member Name", "氏名", "Nombre"), required: true },
            {
              key: "relationship",
              type: "select",
              label: l("关系", "Relationship", "続柄", "Parentesco"),
              required: true,
              options: [
                { value: "spouse", label: l("配偶", "Spouse", "配偶者", "Cónyuge") },
                { value: "parent", label: l("父母", "Parent", "親", "Padre/Madre") },
                { value: "child", label: l("子女", "Child", "子", "Hijo/a") },
              ],
            },
          ],
        },
      ],
      visibilityRules: [
        {
          ruleId: "vis_shipping_address",
          targetPath: "shippingAddress",
          condition: { op: "equals", fieldPath: "equipmentPickup", value: "courier_delivery" },
        },
      ],
      requirementRules: [
        {
          ruleId: "req_shipping_address",
          targetPath: "shippingAddress",
          condition: { op: "equals", fieldPath: "equipmentPickup", value: "courier_delivery" },
        },
      ],
      validationRules: [],
      attachmentRequirements: [],
    },
    syntheticMaterials: [
      {
        materialId: "mat_onboarding_onsite",
        label: l("远程入职·现场领用示例", "Remote + Onsite Pickup Sample", "リモート入社・現地受取サンプル", "Ejemplo remoto con recogida presencial"),
        summary: l("选择现场领取设备后自动隐藏邮寄地址并保留全部入职信息。", "Onsite pickup hides shipping address while preserving onboarding data.", "現地受取選択により配送先住所を非表示にします。", "La recogida presencial oculta la dirección de envío."),
        fieldsPatch: {
          employeeName: "林夏",
          startDate: "2026-07-01",
          workMode: "remote",
          equipmentPickup: "onsite_pickup",
          workEmail: "lin.xia@example.org",
          contactPhone: "+86 138 0013 8000",
          familyMembers: [{ memberName: "林远", relationship: "parent" }],
        },
      },
    ],
    typicalErrorPayload: {
      employeeName: "林夏",
      startDate: "2026-07-01",
      workMode: "remote",
      workEmail: "lin.xia@example.org",
      contactPhone: "+86 138 0013 8000",
      familyMembers: [{ memberName: "林远", relationship: "parent" }],
    },
    expectedErrorCodes: ["MISSING"],
    correctedPayload: {
      employeeName: "林夏",
      startDate: "2026-07-01",
      workMode: "remote",
      equipmentPickup: "onsite_pickup",
      workEmail: "lin.xia@example.org",
      contactPhone: "+86 138 0013 8000",
      familyMembers: [{ memberName: "林远", relationship: "parent" }],
    },
    completionCriteria: [
      "Equipment pickup method specified without re-entering valid fields",
      "Hidden shippingAddress is neither required nor emitted in sanitizedOutput",
    ],
  },

  // 5. Supplier Onboarding
  {
    scenarioId: "supplier",
    boundaryKind: "simulation_practice",
    title: l("供应商准入", "Supplier Onboarding", "取引先登録", "Registro de proveedores"),
    jurisdiction: "GLOBAL",
    category: "business",
    publicAffairsPracticeOnly: false,
    definition: {
      schemaVersion: "1.0.0",
      slug: "supplier",
      title: l("供应商准入", "Supplier Onboarding", "取引先登録", "Registro de proveedores"),
      jurisdiction: "GLOBAL",
      category: "business",
      applicableYear: 2026,
      sourceLocale: "zh-CN",
      supportedLocales: [...ALL_LOCALES],
      defaultLocale: "zh-CN",
      sections: [
        {
          sectionId: "entity",
          stepIndex: 1,
          title: l("企业主体与资质", "Company & Qualification", "企業情報と資格書類", "Empresa y calificación"),
          fieldKeys: ["companyName", "businessContact", "contactEmail", "qualificationEntityName", "qualificationFile"],
        },
      ],
      fields: [
        { key: "companyName", type: "text", label: l("申请企业名称", "Company Name", "申請企業名", "Nombre de la empresa"), required: true, sectionId: "entity" },
        { key: "businessContact", type: "personName", label: l("业务联系人", "Business Contact", "担当者氏名", "Contacto comercial"), required: true, sectionId: "entity" },
        { key: "contactEmail", type: "email", label: l("联系人邮箱", "Contact Email", "担当者メール", "Correo de contacto"), required: true, sectionId: "entity" },
        { key: "qualificationEntityName", type: "text", label: l("资质文件主体名称", "Qualification Entity Name", "資格書類の名義企業", "Entidad en el certificado"), required: true, sectionId: "entity" },
        { key: "qualificationFile", type: "file", label: l("企业资质材料", "Qualification Document", "資格証明書類", "Documento de calificación"), required: true, acceptedMediaTypes: ["application/pdf", "image/jpeg", "image/png"], maxBytes: 10_485_760, sectionId: "entity" },
      ],
      visibilityRules: [],
      requirementRules: [],
      validationRules: [
        {
          ruleId: "supplier_entity_match",
          errorCode: "QUALIFICATION_ENTITY_MISMATCH",
          targetPath: "qualificationEntityName",
          sectionId: "entity",
          condition: { op: "equals", fieldPath: "qualificationEntityName", compareToFieldPath: "companyName" },
          messageKey: "validation.rule_failed",
        },
      ],
      attachmentRequirements: [
        {
          requirementId: "att_supplier_qual",
          fieldPath: "qualificationFile",
          label: l("企业资质材料", "Qualification Document", "資格証明書類", "Documento de calificación"),
          acceptedMediaTypes: ["application/pdf", "image/jpeg", "image/png"],
          maxBytes: 10_485_760,
          required: true,
        },
      ],
    },
    syntheticMaterials: [
      {
        materialId: "mat_supplier_blueharvest",
        label: l("蓝禾科技资质样例", "BlueHarvest Tech Sample Qualification", "藍禾科技サンプル資格書類", "Certificado sintético BlueHarvest"),
        summary: l("与申请主体名称一致的合成资质文件。", "Qualification matching applicant company name.", "申請企業名と一致する資格書類。", "Certificado coincidente con la empresa solicitante."),
        fieldsPatch: {
          companyName: "蓝禾科技",
          businessContact: "陈默",
          contactEmail: "chen.mo@example.org",
          qualificationEntityName: "蓝禾科技",
          qualificationFile: { fileId: "sim_sup_1", fileName: "blueharvest-license.pdf", mediaType: "application/pdf", sizeBytes: 140_000, scanStatus: "CLEAN" },
        },
      },
    ],
    typicalErrorPayload: {
      companyName: "蓝禾科技",
      businessContact: "陈默",
      contactEmail: "chen.mo@example.org",
      qualificationEntityName: "白桦贸易",
      qualificationFile: { fileId: "sim_sup_wrong", fileName: "birch-license.pdf", mediaType: "application/pdf", sizeBytes: 140_000, scanStatus: "CLEAN" },
    },
    expectedErrorCodes: ["QUALIFICATION_ENTITY_MISMATCH"],
    correctedPayload: {
      companyName: "蓝禾科技",
      businessContact: "陈默",
      contactEmail: "chen.mo@example.org",
      qualificationEntityName: "蓝禾科技",
      qualificationFile: { fileId: "sim_sup_1", fileName: "blueharvest-license.pdf", mediaType: "application/pdf", sizeBytes: 140_000, scanStatus: "CLEAN" },
    },
    completionCriteria: [
      "Replaced mismatched qualification entity without re-entering contact info",
    ],
  },

  // 6. Relocation Allowance
  {
    scenarioId: "relocation",
    boundaryKind: "simulation_practice",
    title: l("安家补贴申请", "Relocation Allowance", "転居手当", "Ayuda por traslado"),
    jurisdiction: "GLOBAL",
    category: "hr",
    publicAffairsPracticeOnly: false,
    definition: {
      schemaVersion: "1.0.0",
      slug: "relocation",
      title: l("安家补贴申请", "Relocation Allowance", "転居手当", "Ayuda por traslado"),
      jurisdiction: "GLOBAL",
      category: "hr",
      applicableYear: 2026,
      sourceLocale: "zh-CN",
      supportedLocales: [...ALL_LOCALES],
      defaultLocale: "zh-CN",
      sections: [
        {
          sectionId: "lease",
          stepIndex: 1,
          title: l("租约与签署证明", "Lease & Signing Proof", "賃貸契約と署名証明", "Contrato y comprobante de firma"),
          fieldKeys: ["renterName", "residenceAddress", "leaseNo", "leasePeriod", "signedProofDocNo", "signedProofFile"],
        },
      ],
      fields: [
        { key: "renterName", type: "personName", label: l("承租人姓名", "Renter Name", "賃借人氏名", "Nombre del arrendatario"), required: true, sectionId: "lease" },
        { key: "residenceAddress", type: "address", label: l("租住地址", "Residence Address", "居住住所", "Dirección de residencia"), required: true, sectionId: "lease" },
        { key: "leaseNo", type: "identifier", label: l("租约编号", "Lease Number", "契約番号", "Número de contrato"), required: true, sectionId: "lease" },
        { key: "leasePeriod", type: "dateRange", label: l("租约起止日期", "Lease Period", "契約期間", "Periodo del contrato"), required: true, sectionId: "lease" },
        { key: "signedProofDocNo", type: "identifier", label: l("签署证明标注编号", "Signed Proof Lease No.", "署名証明の契約番号", "Número en comprobante"), required: true, sectionId: "lease" },
        { key: "signedProofFile", type: "file", label: l("签署证明文件", "Signed Proof File", "署名証明ファイル", "Archivo de firma"), required: true, acceptedMediaTypes: ["application/pdf", "image/jpeg", "image/png"], maxBytes: 10_485_760, sectionId: "lease" },
      ],
      visibilityRules: [],
      requirementRules: [],
      validationRules: [
        {
          ruleId: "reloc_lease_match",
          errorCode: "LEASE_NO_MISMATCH",
          targetPath: "signedProofDocNo",
          sectionId: "lease",
          condition: { op: "equals", fieldPath: "signedProofDocNo", compareToFieldPath: "leaseNo" },
          messageKey: "validation.rule_failed",
        },
      ],
      attachmentRequirements: [
        {
          requirementId: "att_reloc_proof",
          fieldPath: "signedProofFile",
          label: l("签署证明文件", "Signed Proof File", "署名証明ファイル", "Archivo de firma"),
          acceptedMediaTypes: ["application/pdf", "image/jpeg", "image/png"],
          maxBytes: 10_485_760,
          required: true,
        },
      ],
    },
    syntheticMaterials: [
      {
        materialId: "mat_reloc_zl2846",
        label: l("ZL-2846 签署证明样例", "ZL-2846 Signed Proof Sample", "ZL-2846 署名証明サンプル", "Comprobante ZL-2846"),
        summary: l("编号与租约一致的清晰签署证明。", "Clear signed proof matching lease ZL-2846.", "契約番号 ZL-2846 に一致する署名証明。", "Comprobante claro coincidente con ZL-2846."),
        fieldsPatch: {
          renterName: "林夏",
          residenceAddress: { country: "CN", city: "青屿市", line1: "松月路18号302室", postalCode: "266000" },
          leaseNo: "ZL-2846",
          leasePeriod: { start: "2026-06-01", end: "2027-05-31" },
          signedProofDocNo: "ZL-2846",
          signedProofFile: { fileId: "sim_reloc_ok", fileName: "proof-ZL-2846.pdf", mediaType: "application/pdf", sizeBytes: 98_000, scanStatus: "CLEAN" },
        },
      },
    ],
    typicalErrorPayload: {
      renterName: "林夏",
      residenceAddress: { country: "CN", city: "青屿市", line1: "松月路18号302室", postalCode: "266000" },
      leaseNo: "ZL-2846",
      leasePeriod: { start: "2026-06-01", end: "2027-05-31" },
      signedProofDocNo: "ZL-1730",
      signedProofFile: { fileId: "sim_reloc_old", fileName: "proof-ZL-1730.pdf", mediaType: "application/pdf", sizeBytes: 98_000, scanStatus: "CLEAN" },
    },
    expectedErrorCodes: ["LEASE_NO_MISMATCH"],
    correctedPayload: {
      renterName: "林夏",
      residenceAddress: { country: "CN", city: "青屿市", line1: "松月路18号302室", postalCode: "266000" },
      leaseNo: "ZL-2846",
      leasePeriod: { start: "2026-06-01", end: "2027-05-31" },
      signedProofDocNo: "ZL-2846",
      signedProofFile: { fileId: "sim_reloc_ok", fileName: "proof-ZL-2846.pdf", mediaType: "application/pdf", sizeBytes: 98_000, scanStatus: "CLEAN" },
    },
    completionCriteria: [
      "Lease number and signed proof number match ZL-2846",
      "Lease period and residence address preserved",
    ],
  },

  // 7. Event Registration
  {
    scenarioId: "event",
    boundaryKind: "simulation_practice",
    title: l("活动报名", "Event Registration", "イベント参加登録", "Inscripción a eventos"),
    jurisdiction: "GLOBAL",
    category: "community",
    publicAffairsPracticeOnly: false,
    definition: {
      schemaVersion: "1.0.0",
      slug: "event",
      title: l("活动报名", "Event Registration", "イベント参加登録", "Inscripción a eventos"),
      jurisdiction: "GLOBAL",
      category: "community",
      applicableYear: 2026,
      sourceLocale: "zh-CN",
      supportedLocales: [...ALL_LOCALES],
      defaultLocale: "zh-CN",
      sections: [
        {
          sectionId: "reg",
          stepIndex: 1,
          title: l("场次与到场方式", "Session & Attendance", "セッションと参加方法", "Sesión y asistencia"),
          fieldKeys: ["attendeeName", "sessionCode", "attendanceMode", "companionCount"],
        },
      ],
      fields: [
        { key: "attendeeName", type: "personName", label: l("报名人姓名", "Attendee Name", "参加者氏名", "Nombre del asistente"), required: true, sectionId: "reg" },
        {
          key: "sessionCode",
          type: "select",
          label: l("报名场次", "Session", "参加回", "Sesión"),
          required: true,
          sectionId: "reg",
          options: [
            { value: "AM-01", label: l("上午场 AM-01", "Morning AM-01", "午前の部 AM-01", "Mañana AM-01") },
            { value: "PM-02", label: l("下午场 PM-02", "Afternoon PM-02", "午後の部 PM-02", "Tarde PM-02") },
          ],
        },
        {
          key: "attendanceMode",
          type: "radio",
          label: l("参加方式", "Attendance Mode", "参加方法", "Modalidad"),
          required: true,
          sectionId: "reg",
          options: [
            { value: "in_person", label: l("线下到场", "In Person", "現地参加", "Presencial") },
            { value: "online", label: l("线上观看", "Online", "オンライン", "En línea") },
          ],
        },
        { key: "companionCount", type: "integer", label: l("随行人数", "Companion Count", "同伴人数", "Número de acompañantes"), required: false, min: 0, max: 5, sectionId: "reg" },
      ],
      visibilityRules: [
        {
          ruleId: "vis_companions",
          targetPath: "companionCount",
          condition: { op: "equals", fieldPath: "attendanceMode", value: "in_person" },
        },
      ],
      requirementRules: [
        {
          ruleId: "req_companions",
          targetPath: "companionCount",
          condition: { op: "equals", fieldPath: "attendanceMode", value: "in_person" },
        },
      ],
      validationRules: [],
      attachmentRequirements: [],
    },
    syntheticMaterials: [
      {
        materialId: "mat_event_in_person",
        label: l("线下场次报名样例", "In-Person Registration Sample", "現地参加サンプル", "Ejemplo presencial"),
        summary: l("保留线下场次并补充随行人数为 1。", "Keeps in-person session and sets companion count to 1.", "現地参加を保持し同伴人数を1に設定。", "Mantiene asistencia presencial con 1 acompañante."),
        fieldsPatch: { attendeeName: "Sora Sato", sessionCode: "AM-01", attendanceMode: "in_person", companionCount: 1 },
      },
    ],
    typicalErrorPayload: { attendeeName: "Sora Sato", sessionCode: "AM-01", attendanceMode: "in_person" },
    expectedErrorCodes: ["MISSING"],
    correctedPayload: { attendeeName: "Sora Sato", sessionCode: "AM-01", attendanceMode: "in_person", companionCount: 1 },
    completionCriteria: [
      "Companion count provided for in-person session without switching to online",
    ],
  },

  // 8. Travel Expense Reimbursement
  {
    scenarioId: "travel-expense",
    boundaryKind: "simulation_practice",
    title: l("差旅报销", "Travel Expenses", "出張費精算", "Gastos de viaje"),
    jurisdiction: "GLOBAL",
    category: "finance",
    publicAffairsPracticeOnly: false,
    definition: {
      schemaVersion: "1.0.0",
      slug: "travel-expense",
      title: l("差旅报销", "Travel Expenses", "出張費精算", "Gastos de viaje"),
      jurisdiction: "GLOBAL",
      category: "finance",
      applicableYear: 2026,
      sourceLocale: "zh-CN",
      supportedLocales: [...ALL_LOCALES],
      defaultLocale: "zh-CN",
      sections: [
        {
          sectionId: "expenses",
          stepIndex: 1,
          title: l("行程与票据明细", "Trip & Receipt Items", "出張期間と領収書明細", "Viaje y comprobantes"),
          fieldKeys: ["employeeName", "tripPeriod", "expenseItems", "totalClaimed"],
        },
      ],
      fields: [
        { key: "employeeName", type: "personName", label: l("报销人", "Employee Name", "申請者氏名", "Empleado"), required: true, sectionId: "expenses" },
        { key: "tripPeriod", type: "dateRange", label: l("出差日期", "Trip Dates", "出張期間", "Fechas del viaje"), required: true, sectionId: "expenses" },
        {
          key: "expenseItems",
          type: "group",
          label: l("报销明细", "Expense Line Items", "精算明細", "Partidas de gastos"),
          required: true,
          minItems: 1,
          sectionId: "expenses",
          children: [
            {
              key: "category",
              type: "select",
              label: l("费用类型", "Category", "費目", "Categoría"),
              required: true,
              options: [
                { value: "hotel", label: l("住宿", "Hotel", "宿泊", "Hotel") },
                { value: "rail", label: l("交通", "Rail/Transit", "交通", "Transporte") },
              ],
            },
            { key: "receiptNumber", type: "identifier", label: l("票据编号", "Receipt Number", "領収書番号", "Número de recibo"), required: true },
            { key: "amount", type: "money", currencyCode: "CNY", label: l("金额", "Amount", "金額", "Importe"), required: true },
          ],
        },
        { key: "totalClaimed", type: "money", currencyCode: "CNY", label: l("报销合计金额", "Total Claimed", "申請合計額", "Total reclamado"), required: true, sectionId: "expenses" },
      ],
      visibilityRules: [],
      requirementRules: [],
      validationRules: [
        {
          ruleId: "expense_unique_receipt",
          errorCode: "DUPLICATE_RECEIPT",
          targetPath: "expenseItems[*].receiptNumber",
          sectionId: "expenses",
          condition: {
            op: "notEquals",
            fieldPath: "expenseItems[*].receiptNumber",
            compareToFieldPath: "expenseItems[*].receiptNumber",
          },
          messageKey: "validation.rule_failed",
        },
        {
          ruleId: "expense_total_sum",
          errorCode: "EXPENSE_SUM_MISMATCH",
          targetPath: "totalClaimed",
          sectionId: "expenses",
          condition: {
            op: "sum",
            fieldPath: "expenseItems[*].amount",
            compareToFieldPath: "totalClaimed",
            compareOp: "eq",
          },
          messageKey: "validation.sum_mismatch",
        },
      ],
      attachmentRequirements: [],
    },
    syntheticMaterials: [
      {
        materialId: "mat_travel_distinct",
        label: l("独立票据差旅样例", "Distinct Receipt Travel Sample", "個別領収書サンプル", "Ejemplo con recibos distintos"),
        summary: l("住宿与交通各关联独立票据且合计精确一致。", "Separate receipt numbers for hotel and rail matching exact CNY sum.", "宿泊・交通それぞれ別の領収書番号と正確な合計。", "Recibos distintos para hotel y transporte con suma exacta."),
        fieldsPatch: {
          employeeName: "陆明",
          tripPeriod: { start: "2026-05-10", end: "2026-05-12" },
          expenseItems: [
            { category: "hotel", receiptNumber: "INV-2026-001", amount: { amount: "680.50", currency: "CNY" } },
            { category: "rail", receiptNumber: "INV-2026-002", amount: { amount: "319.50", currency: "CNY" } },
          ],
          totalClaimed: { amount: "1000.00", currency: "CNY" },
        },
      },
    ],
    typicalErrorPayload: {
      employeeName: "陆明",
      tripPeriod: { start: "2026-05-10", end: "2026-05-12" },
      expenseItems: [
        { category: "hotel", receiptNumber: "INV-2026-001", amount: { amount: "680.50", currency: "CNY" } },
        { category: "rail", receiptNumber: "INV-2026-001", amount: { amount: "319.50", currency: "CNY" } },
      ],
      totalClaimed: { amount: "999.00", currency: "CNY" },
    },
    expectedErrorCodes: ["DUPLICATE_RECEIPT", "EXPENSE_SUM_MISMATCH"],
    correctedPayload: {
      employeeName: "陆明",
      tripPeriod: { start: "2026-05-10", end: "2026-05-12" },
      expenseItems: [
        { category: "hotel", receiptNumber: "INV-2026-001", amount: { amount: "680.50", currency: "CNY" } },
        { category: "rail", receiptNumber: "INV-2026-002", amount: { amount: "319.50", currency: "CNY" } },
      ],
      totalClaimed: { amount: "1000.00", currency: "CNY" },
    },
    completionCriteria: [
      "Duplicate receipt reference eliminated",
      "Total claimed amount equals exact sum of line items",
    ],
  },

  // 9. Leave Request
  {
    scenarioId: "leave",
    boundaryKind: "simulation_practice",
    title: l("请假申请", "Leave Request", "休暇申請", "Solicitud de permiso"),
    jurisdiction: "GLOBAL",
    category: "hr",
    publicAffairsPracticeOnly: false,
    definition: {
      schemaVersion: "1.0.0",
      slug: "leave",
      title: l("请假申请", "Leave Request", "休暇申請", "Solicitud de permiso"),
      jurisdiction: "GLOBAL",
      category: "hr",
      applicableYear: 2026,
      sourceLocale: "zh-CN",
      supportedLocales: [...ALL_LOCALES],
      defaultLocale: "zh-CN",
      sections: [
        {
          sectionId: "leave_info",
          stepIndex: 1,
          title: l("假期时间与交接", "Leave Dates & Handover", "休暇期間と引き継ぎ", "Fechas y relevo"),
          fieldKeys: ["employeeName", "leaveType", "startDate", "endDate", "handoverOwner"],
        },
      ],
      fields: [
        { key: "employeeName", type: "personName", label: l("申请人", "Employee", "申請者", "Empleado"), required: true, sectionId: "leave_info" },
        {
          key: "leaveType",
          type: "select",
          label: l("请假类型", "Leave Type", "休暇種別", "Tipo de permiso"),
          required: true,
          sectionId: "leave_info",
          options: [
            { value: "annual", label: l("年假", "Annual Leave", "年次有給", "Vacaciones") },
            { value: "sick", label: l("病假", "Sick Leave", "病気休暇", "Baja médica") },
          ],
        },
        { key: "startDate", type: "date", label: l("开始日期", "Start Date", "開始日", "Fecha de inicio"), required: true, sectionId: "leave_info" },
        { key: "endDate", type: "date", label: l("结束日期", "End Date", "終了日", "Fecha de fin"), required: true, sectionId: "leave_info" },
        { key: "handoverOwner", type: "personName", label: l("工作交接人", "Handover Contact", "引き継ぎ担当", "Persona de relevo"), required: true, sectionId: "leave_info" },
      ],
      visibilityRules: [],
      requirementRules: [],
      validationRules: [
        {
          ruleId: "leave_date_order",
          errorCode: "DATE_ORDER_INVERTED",
          targetPath: "endDate",
          sectionId: "leave_info",
          condition: { op: "compare", fieldPath: "endDate", compareToFieldPath: "startDate", compareOp: "gte" },
          messageKey: "validation.date_range_inverted",
        },
      ],
      attachmentRequirements: [],
    },
    syntheticMaterials: [
      {
        materialId: "mat_leave_valid",
        label: l("7月6日至8日请假样例", "July 6-8 Leave Sample", "7月6日〜8日休暇サンプル", "Permiso del 6 al 8 de julio"),
        summary: l("起止日期顺序正确的请假信息。", "Chronologically ordered leave dates.", "開始日と終了日が正しい休暇情報。", "Fechas de permiso en orden correcto."),
        fieldsPatch: { employeeName: "María López", leaveType: "annual", startDate: "2026-07-06", endDate: "2026-07-08", handoverOwner: "Carlos Ruiz" },
      },
    ],
    typicalErrorPayload: { employeeName: "María López", leaveType: "annual", startDate: "2026-07-08", endDate: "2026-07-06", handoverOwner: "Carlos Ruiz" },
    expectedErrorCodes: ["DATE_ORDER_INVERTED"],
    correctedPayload: { employeeName: "María López", leaveType: "annual", startDate: "2026-07-06", endDate: "2026-07-08", handoverOwner: "Carlos Ruiz" },
    completionCriteria: ["Inverted start/end dates corrected to 2026-07-06..2026-07-08"],
  },

  // 10. Equipment Request
  {
    scenarioId: "device",
    boundaryKind: "simulation_practice",
    title: l("设备领用", "Equipment Request", "備品申請", "Solicitud de equipo"),
    jurisdiction: "GLOBAL",
    category: "it",
    publicAffairsPracticeOnly: false,
    definition: {
      schemaVersion: "1.0.0",
      slug: "device",
      title: l("设备领用", "Equipment Request", "備品申請", "Solicitud de equipo"),
      jurisdiction: "GLOBAL",
      category: "it",
      applicableYear: 2026,
      sourceLocale: "zh-CN",
      supportedLocales: [...ALL_LOCALES],
      defaultLocale: "zh-CN",
      sections: [
        {
          sectionId: "device_sec",
          stepIndex: 1,
          title: l("设备与归还安排", "Device & Return Plan", "機器と返却予定", "Equipo y devolución"),
          fieldKeys: ["requesterName", "deviceModel", "usageMode", "returnDate", "returnPlan"],
        },
      ],
      fields: [
        { key: "requesterName", type: "personName", label: l("领用人", "Requester", "申請者", "Solicitante"), required: true, sectionId: "device_sec" },
        { key: "deviceModel", type: "text", label: l("设备型号", "Device Model", "機種名", "Modelo del equipo"), required: true, sectionId: "device_sec" },
        {
          key: "usageMode",
          type: "radio",
          label: l("领用方式", "Usage Mode", "利用区分", "Tipo de uso"),
          required: true,
          sectionId: "device_sec",
          options: [
            { value: "temporary_loan", label: l("临时借用", "Temporary Loan", "一時貸出", "Préstamo temporal") },
            { value: "permanent_issue", label: l("常规配发", "Standard Issue", "通常支給", "Asignación permanente") },
          ],
        },
        { key: "returnDate", type: "date", label: l("预计归还日期", "Expected Return Date", "返却予定日", "Fecha de devolución"), required: false, sectionId: "device_sec" },
        { key: "returnPlan", type: "textarea", label: l("归还安排说明", "Return Plan", "返却手順メモ", "Plan de devolución"), required: false, sectionId: "device_sec" },
      ],
      visibilityRules: [
        { ruleId: "vis_return_date", targetPath: "returnDate", condition: { op: "equals", fieldPath: "usageMode", value: "temporary_loan" } },
        { ruleId: "vis_return_plan", targetPath: "returnPlan", condition: { op: "equals", fieldPath: "usageMode", value: "temporary_loan" } },
      ],
      requirementRules: [
        { ruleId: "req_return_date", targetPath: "returnDate", condition: { op: "equals", fieldPath: "usageMode", value: "temporary_loan" } },
        { ruleId: "req_return_plan", targetPath: "returnPlan", condition: { op: "equals", fieldPath: "usageMode", value: "temporary_loan" } },
      ],
      validationRules: [],
      attachmentRequirements: [],
    },
    syntheticMaterials: [
      {
        materialId: "mat_device_return",
        label: l("临时借用归还安排样例", "Temporary Loan Return Sample", "一時貸出返却サンプル", "Plan de devolución temporal"),
        summary: l("保留临时借用方式并补齐归还日期与说明。", "Keeps temporary loan and fills return schedule.", "一時貸出を維持し返却予定を補完。", "Mantiene préstamo temporal y completa devolución."),
        fieldsPatch: {
          requesterName: "Kenji Takahashi",
          deviceModel: "TestBook Air 14",
          usageMode: "temporary_loan",
          returnDate: "2026-08-15",
          returnPlan: "Return to IT Desk Building B on Friday afternoon.",
        },
      },
    ],
    typicalErrorPayload: { requesterName: "Kenji Takahashi", deviceModel: "TestBook Air 14", usageMode: "temporary_loan" },
    expectedErrorCodes: ["MISSING"],
    correctedPayload: {
      requesterName: "Kenji Takahashi",
      deviceModel: "TestBook Air 14",
      usageMode: "temporary_loan",
      returnDate: "2026-08-15",
      returnPlan: "Return to IT Desk Building B on Friday afternoon.",
    },
    completionCriteria: ["Return date and plan added for temporary loan without changing usageMode"],
  },

  // 11. Student Club Sign-up
  {
    scenarioId: "club",
    boundaryKind: "simulation_practice",
    title: l("学生社团招新", "Student Club Sign-up", "サークル入会", "Inscripción a club estudiantil"),
    jurisdiction: "GLOBAL",
    category: "education",
    publicAffairsPracticeOnly: false,
    definition: {
      schemaVersion: "1.0.0",
      slug: "club",
      title: l("学生社团招新", "Student Club Sign-up", "サークル入会", "Inscripción a club estudiantil"),
      jurisdiction: "GLOBAL",
      category: "education",
      applicableYear: 2026,
      sourceLocale: "zh-CN",
      supportedLocales: [...ALL_LOCALES],
      defaultLocale: "zh-CN",
      sections: [
        {
          sectionId: "club_sec",
          stepIndex: 1,
          title: l("意向小组与面试时间", "Track & Interview Slot", "希望グループと面接枠", "Grupo y horario de entrevista"),
          fieldKeys: ["studentName", "interestGroup", "availableSlot", "interviewSlot"],
        },
      ],
      fields: [
        { key: "studentName", type: "personName", label: l("学生姓名", "Student Name", "学生氏名", "Nombre del estudiante"), required: true, sectionId: "club_sec" },
        {
          key: "interestGroup",
          type: "select",
          label: l("意向小组", "Interest Group", "希望班", "Grupo de interés"),
          required: true,
          sectionId: "club_sec",
          options: [
            { value: "robotics", label: l("机器人组", "Robotics", "ロボティクス", "Robótica") },
            { value: "design", label: l("视觉设计组", "Design", "デザイン", "Diseño") },
          ],
        },
        {
          key: "availableSlot",
          type: "select",
          label: l("可用时间", "Available Time", "参加可能枠", "Horario disponible"),
          required: true,
          sectionId: "club_sec",
          options: [
            { value: "mon_am", label: l("周一上午", "Monday AM", "月曜午前", "Lunes mañana") },
            { value: "fri_pm", label: l("周五下午", "Friday PM", "金曜午後", "Viernes tarde") },
          ],
        },
        {
          key: "interviewSlot",
          type: "select",
          label: l("预约面试时段", "Interview Slot", "面接希望枠", "Turno de entrevista"),
          required: true,
          sectionId: "club_sec",
          options: [
            { value: "mon_am", label: l("周一上午", "Monday AM", "月曜午前", "Lunes mañana") },
            { value: "fri_pm", label: l("周五下午", "Friday PM", "金曜午後", "Viernes tarde") },
          ],
        },
      ],
      visibilityRules: [],
      requirementRules: [],
      validationRules: [
        {
          ruleId: "club_slot_match",
          errorCode: "INTERVIEW_SLOT_CONFLICT",
          targetPath: "interviewSlot",
          sectionId: "club_sec",
          condition: { op: "equals", fieldPath: "interviewSlot", compareToFieldPath: "availableSlot" },
          messageKey: "validation.rule_failed",
        },
      ],
      attachmentRequirements: [],
    },
    syntheticMaterials: [
      {
        materialId: "mat_club_fri",
        label: l("周五下午场次样例", "Friday PM Slot Sample", "金曜午後枠サンプル", "Turno de viernes tarde"),
        summary: l("面试预约与可用时间一致。", "Interview slot matches available Friday afternoon slot.", "参加可能枠と面接枠が一致。", "La entrevista coincide con la disponibilidad."),
        fieldsPatch: { studentName: "许诺", interestGroup: "robotics", availableSlot: "fri_pm", interviewSlot: "fri_pm" },
      },
    ],
    typicalErrorPayload: { studentName: "许诺", interestGroup: "robotics", availableSlot: "fri_pm", interviewSlot: "mon_am" },
    expectedErrorCodes: ["INTERVIEW_SLOT_CONFLICT"],
    correctedPayload: { studentName: "许诺", interestGroup: "robotics", availableSlot: "fri_pm", interviewSlot: "fri_pm" },
    completionCriteria: ["Interview slot aligned with available Friday afternoon time"],
  },

  // 12. Volunteer Registration
  {
    scenarioId: "volunteer",
    boundaryKind: "simulation_practice",
    title: l("志愿者登记", "Volunteer Registration", "ボランティア登録", "Registro de voluntariado"),
    jurisdiction: "GLOBAL",
    category: "community",
    publicAffairsPracticeOnly: false,
    definition: {
      schemaVersion: "1.0.0",
      slug: "volunteer",
      title: l("志愿者登记", "Volunteer Registration", "ボランティア登録", "Registro de voluntariado"),
      jurisdiction: "GLOBAL",
      category: "community",
      applicableYear: 2026,
      sourceLocale: "zh-CN",
      supportedLocales: [...ALL_LOCALES],
      defaultLocale: "zh-CN",
      sections: [
        {
          sectionId: "vol_sec",
          stepIndex: 1,
          title: l("服务与培训安排", "Service & Training Slots", "活動枠と研修枠", "Turnos de servicio y formación"),
          fieldKeys: ["volunteerName", "serviceTrack", "serviceSlot", "trainingSlot"],
        },
      ],
      fields: [
        { key: "volunteerName", type: "personName", label: l("志愿者姓名", "Volunteer Name", "ボランティア氏名", "Nombre del voluntario"), required: true, sectionId: "vol_sec" },
        {
          key: "serviceTrack",
          type: "select",
          label: l("服务方向", "Service Track", "活動分野", "Área de servicio"),
          required: true,
          sectionId: "vol_sec",
          options: [
            { value: "community", label: l("社区服务", "Community Support", "地域支援", "Apoyo comunitario") },
            { value: "education", label: l("科普教育", "Education Outreach", "教育支援", "Educación") },
          ],
        },
        {
          key: "serviceSlot",
          type: "select",
          label: l("志愿服务时段", "Service Slot", "活動時間帯", "Horario de servicio"),
          required: true,
          sectionId: "vol_sec",
          options: [
            { value: "sat_am", label: l("周六上午", "Saturday AM", "土曜午前", "Sábado mañana") },
            { value: "sat_pm", label: l("周六下午", "Saturday PM", "土曜午後", "Sábado tarde") },
            { value: "sun_am", label: l("周日上午", "Sunday AM", "日曜午前", "Domingo mañana") },
          ],
        },
        {
          key: "trainingSlot",
          type: "select",
          label: l("岗前培训时段", "Training Slot", "研修時間帯", "Horario de formación"),
          required: true,
          sectionId: "vol_sec",
          options: [
            { value: "sat_am", label: l("周六上午", "Saturday AM", "土曜午前", "Sábado mañana") },
            { value: "sat_pm", label: l("周六下午", "Saturday PM", "土曜午後", "Sábado tarde") },
            { value: "sun_am", label: l("周日上午", "Sunday AM", "日曜午前", "Domingo mañana") },
          ],
        },
      ],
      visibilityRules: [],
      requirementRules: [],
      validationRules: [
        {
          ruleId: "vol_slot_no_overlap",
          errorCode: "TRAINING_SCHEDULE_OVERLAP",
          targetPath: "trainingSlot",
          sectionId: "vol_sec",
          condition: { op: "notEquals", fieldPath: "trainingSlot", compareToFieldPath: "serviceSlot" },
          messageKey: "validation.rule_failed",
        },
      ],
      attachmentRequirements: [],
    },
    syntheticMaterials: [
      {
        materialId: "mat_vol_non_overlap",
        label: l("错峰培训时段样例", "Non-Overlapping Training Sample", "重複回避研修サンプル", "Horario sin solapamiento"),
        summary: l("服务时段与培训时段错开且保留原服务方向。", "Training moved to Saturday afternoon while keeping service track.", "活動分野を保ち研修を土曜午後へ調整。", "Formación ajustada sin solapar el servicio."),
        fieldsPatch: { volunteerName: "Elena Vega", serviceTrack: "community", serviceSlot: "sat_am", trainingSlot: "sat_pm" },
      },
    ],
    typicalErrorPayload: { volunteerName: "Elena Vega", serviceTrack: "community", serviceSlot: "sat_am", trainingSlot: "sat_am" },
    expectedErrorCodes: ["TRAINING_SCHEDULE_OVERLAP"],
    correctedPayload: { volunteerName: "Elena Vega", serviceTrack: "community", serviceSlot: "sat_am", trainingSlot: "sat_pm" },
    completionCriteria: ["Service slot and training slot do not overlap"],
  },

  // 13. Asset & Interest Disclosure (New Required Scenario)
  {
    scenarioId: "asset-interest-disclosure",
    boundaryKind: "simulation_practice",
    title: l("财产与利益申报演练", "Asset & Interest Disclosure Practice", "資産・利害申告練習", "Práctica de declaración patrimonial y de intereses"),
    jurisdiction: "GLOBAL",
    category: "asset_disclosure",
    publicAffairsPracticeOnly: true,
    officialDisclaimer: PUBLIC_ASSET_DISCLAIMER,
    definition: {
      schemaVersion: "1.0.0",
      slug: "asset-interest-disclosure",
      title: l("财产与利益申报演练", "Asset & Interest Disclosure Practice", "資産・利害申告練習", "Práctica de declaración patrimonial y de intereses"),
      description: l(
        "适用对象：公职人员披露或企业利益冲突申报练习（不混用于家庭资产核查）。",
        "Scope: Public-official disclosure or corporate conflict-of-interest practice (distinct from household asset verification).",
        "対象：公職開示または企業の利益相反申告練習（世帯資産審査とは区別されます）。",
        "Ámbito: Práctica de divulgación pública o conflicto corporativo (distinta de verificación patrimonial familiar).",
      ),
      jurisdiction: "GLOBAL",
      category: "asset_disclosure",
      applicableYear: 2026,
      sourceLocale: "zh-CN",
      supportedLocales: [...ALL_LOCALES],
      defaultLocale: "zh-CN",
      sections: [
        {
          sectionId: "scope",
          stepIndex: 1,
          title: l("适用对象与声明", "Applicable Scope & Declarant", "適用対象と申告者", "Ámbito y declarante"),
          fieldKeys: ["declarantName", "applicableScope", "reportingYear"],
        },
        {
          sectionId: "assets",
          stepIndex: 2,
          title: l("资产与利益明细合计", "Asset & Interest Items Total", "資産・利害明細と合計", "Detalle y total de activos"),
          fieldKeys: ["assetItems", "declaredTotalValue", "truthfulnessDeclaration"],
        },
      ],
      fields: [
        { key: "declarantName", type: "personName", label: l("申报人姓名", "Declarant Name", "申告者氏名", "Nombre del declarante"), required: true, sectionId: "scope" },
        {
          key: "applicableScope",
          type: "select",
          label: l("适用对象范围", "Applicable Disclosure Scope", "適用対象区分", "Ámbito de declaración"),
          required: true,
          sectionId: "scope",
          options: [
            { value: "public_official_disclosure", label: l("公职人员财产与利益披露（非家庭核查）", "Public Official Disclosure (Not Household Check)", "公職者の資産・利害開示", "Divulgación de cargo público") },
            { value: "corporate_conflict_disclosure", label: l("企业管理层利益冲突申报", "Corporate Conflict-of-Interest Disclosure", "企業役員の利益相反申告", "Declaración corporativa de conflictos") },
          ],
        },
        { key: "reportingYear", type: "integer", label: l("申报年度", "Reporting Year", "申告年度", "Año de declaración"), required: true, min: 2020, max: 2030, sectionId: "scope" },
        {
          key: "assetItems",
          type: "group",
          label: l("资产与利益明细", "Asset & Interest Items", "資産・利害明細", "Partidas patrimoniales"),
          required: true,
          minItems: 1,
          maxItems: 50,
          sectionId: "assets",
          children: [
            {
              key: "assetType",
              type: "select",
              label: l("资产/利益类别", "Asset/Interest Category", "資産・利害区分", "Categoría"),
              required: true,
              options: [
                { value: "securities", label: l("证券/股权", "Securities/Equity", "有価証券", "Valores/Acciones") },
                { value: "real_estate", label: l("不动产", "Real Estate", "不動産", "Inmuebles") },
                { value: "outside_position", label: l("兼职/外部利益", "Outside Position", "兼職・外部利害", "Cargo externo") },
              ],
            },
            {
              key: "holderRelation",
              type: "select",
              label: l("持有主体", "Holder", "保有主体", "Titular"),
              required: true,
              options: [
                { value: "self", label: l("本人", "Self", "本人", "Propio") },
                { value: "related_party", label: l("关联方", "Related Party", "関係者", "Parte relacionada") },
              ],
            },
            { key: "estimatedValue", type: "money", currencyCode: "USD", label: l("申报估值", "Estimated Value", "評価額", "Valor estimado"), required: true },
          ],
        },
        { key: "declaredTotalValue", type: "money", currencyCode: "USD", label: l("资产申报金额合计", "Declared Total Value", "申告合計額", "Valor total declarado"), required: true, sectionId: "assets" },
        { key: "truthfulnessDeclaration", type: "declaration", label: l("真实性与非官方演练声明确认", "Truthfulness & Practice Scope Confirmation", "真実性および練習範囲の確認", "Confirmación de veracidad y ámbito de práctica"), required: true, sectionId: "assets" },
      ],
      visibilityRules: [],
      requirementRules: [],
      validationRules: [
        {
          ruleId: "asset_total_sum_check",
          errorCode: "ASSET_TOTAL_MISMATCH",
          targetPath: "declaredTotalValue",
          sectionId: "assets",
          condition: {
            op: "sum",
            fieldPath: "assetItems[*].estimatedValue",
            compareToFieldPath: "declaredTotalValue",
            compareOp: "eq",
          },
          messageKey: "validation.sum_mismatch",
        },
      ],
      attachmentRequirements: [],
    },
    syntheticMaterials: [
      {
        materialId: "mat_asset_disclosure",
        label: l("合成财产申报明细包", "Synthetic Disclosure Pack", "架空の資産申告サンプル", "Paquete sintético de declaración"),
        summary: l("包含两项虚构资产明细、精确合计金额与声明确认。", "Two synthetic asset items matching exact USD sum and signed declaration.", "2件の架空資産明細と正確な合計・宣誓確認。", "Dos partidas sintéticas con suma exacta en USD y declaración."),
        fieldsPatch: {
          declarantName: "Morgan Lin",
          applicableScope: "public_official_disclosure",
          reportingYear: 2026,
          assetItems: [
            { assetType: "securities", holderRelation: "self", estimatedValue: { amount: "125000.50", currency: "USD" } },
            { assetType: "real_estate", holderRelation: "related_party", estimatedValue: { amount: "374999.50", currency: "USD" } },
          ],
          declaredTotalValue: { amount: "500000.00", currency: "USD" },
          truthfulnessDeclaration: true,
        },
      },
    ],
    typicalErrorPayload: {
      declarantName: "Morgan Lin",
      applicableScope: "public_official_disclosure",
      reportingYear: 2026,
      assetItems: [
        { assetType: "securities", holderRelation: "self", estimatedValue: { amount: "125000.50", currency: "USD" } },
        { assetType: "real_estate", holderRelation: "related_party", estimatedValue: { amount: "374999.50", currency: "USD" } },
      ],
      declaredTotalValue: { amount: "499000.00", currency: "USD" },
      truthfulnessDeclaration: false,
    },
    expectedErrorCodes: ["ASSET_TOTAL_MISMATCH", "DECLARATION_REQUIRED"],
    correctedPayload: {
      declarantName: "Morgan Lin",
      applicableScope: "public_official_disclosure",
      reportingYear: 2026,
      assetItems: [
        { assetType: "securities", holderRelation: "self", estimatedValue: { amount: "125000.50", currency: "USD" } },
        { assetType: "real_estate", holderRelation: "related_party", estimatedValue: { amount: "374999.50", currency: "USD" } },
      ],
      declaredTotalValue: { amount: "500000.00", currency: "USD" },
      truthfulnessDeclaration: true,
    },
    completionCriteria: [
      "Explicit disclosure scope selected (never conflated with household asset check)",
      "Declared total reconciles exactly with sum of asset items in minor units",
      "Truthfulness declaration confirmed with zero formal verification side effects",
    ],
  },
];

const SCENARIO_MAP = new Map<string, SimulationScenario>(
  BUILTIN_SIMULATION_SCENARIOS.map((s) => [s.scenarioId, s]),
);

export function listSimulationScenarios(): readonly SimulationScenario[] {
  return BUILTIN_SIMULATION_SCENARIOS;
}

export function getSimulationScenario(scenarioId: SimulationScenarioId | string): SimulationScenario | undefined {
  return SCENARIO_MAP.get(scenarioId);
}

export function hasAllBuiltinSimulationScenarios(): boolean {
  return SIMULATION_SCENARIO_IDS.every((id) => SCENARIO_MAP.has(id));
}
