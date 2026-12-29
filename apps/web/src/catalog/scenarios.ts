import type {
  FormDefinitionSpec,
  LocalizedText,
  SimulationResult,
  SimulationScenario,
  SimulationScenarioId,
  SimulationSession,
  UnifiedValidationIssue,
} from "@a2aform/contracts";
import { SIM_SCENARIO_ORDER } from "./scenario-ids";
import { resolveLocalizedText, type SupportedLocale } from "../i18n";
import { evaluateFormDefinition } from "../applicant/declarative-rules";

const L = (zh: string, en: string, ja: string, es: string): LocalizedText => ({
  "zh-CN": zh,
  en,
  ja,
  es,
});

const PUBLIC_DISCLAIMER = (authority: LocalizedText): LocalizedText => ({
  "zh-CN": `非官方填报演练：本页面与${authority["zh-CN"]}无任何隶属或授权关系，仅用于整理个人材料与检查常见冲突。绝不提供正式提交按钮，正式办理请前往官方原站。`,
  en: `Unofficial preparation practice: Not affiliated with or authorized by ${authority.en}. For organizing materials and checking conflicts only. Formal submission is disabled; file on the official website.`,
  ja: `非公式の準備演習：${authority.ja}とは無関係であり、資料整理と不整合確認のみを目的とします。正式提出は不可のため、公式サイトで手続きしてください。`,
  es: `Práctica no oficial: sin afiliación ni autorización de ${authority.es}. Solo para preparar documentos y detectar conflictos. El envío formal está deshabilitado; presenta el trámite en el sitio oficial.`,
});

function baseDef(
  slug: SimulationScenarioId,
  title: LocalizedText,
  jurisdiction: string,
  category: string,
  sourceLocale: string,
  sections: FormDefinitionSpec["sections"],
  fields: FormDefinitionSpec["fields"],
  rules: {
    visibilityRules?: FormDefinitionSpec["visibilityRules"];
    requirementRules?: FormDefinitionSpec["requirementRules"];
    validationRules?: FormDefinitionSpec["validationRules"];
  } = {},
): FormDefinitionSpec {
  return {
    schemaVersion: "1.0.0",
    slug,
    title,
    jurisdiction,
    category,
    applicableYear: 2026,
    sourceLocale,
    supportedLocales: ["zh-CN", "en", "ja", "es"],
    defaultLocale: "zh-CN",
    sections,
    fields,
    visibilityRules: rules.visibilityRules ?? [],
    requirementRules: rules.requirementRules ?? [],
    validationRules: rules.validationRules ?? [],
    attachmentRequirements: [],
  };
}

/**
 * All 13 interactive simulation scenarios unified on a single declarative
 * FormDefinitionSpec + ValidationRuleSpec engine (TH-002, TH-003, TH-004, TH-005).
 */
export const SIMULATION_SCENARIOS: Record<SimulationScenarioId, SimulationScenario> = {
  "us-ds160": {
    scenarioId: "us-ds160",
    boundaryKind: "simulation_practice",
    title: L(
      "美国 DS-160 填报演练",
      "US DS-160 Nonimmigrant Visa Practice",
      "米国 DS-160 記入練習",
      "Práctica del Formulario DS-160 (EE. UU.)",
    ),
    jurisdiction: "US",
    category: "visa",
    publicAffairsPracticeOnly: true,
    officialDisclaimer: PUBLIC_DISCLAIMER(
      L("美国国务院", "the U.S. Department of State", "米国国務省", "el Departamento de Estado de EE. UU."),
    ),
    sourceUrl:
      "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/forms/ds-160-online-nonimmigrant-visa-application.html",
    definition: baseDef(
      "us-ds160",
      L("美国 DS-160 填报演练", "DS-160 Visa Practice", "DS-160 記入練習", "Práctica DS-160"),
      "US",
      "visa",
      "en",
      [
        {
          sectionId: "travel",
          stepIndex: 0,
          title: L("行程计划核对", "Travel Itinerary Check", "渡航予定の確認", "Verificación del itinerario"),
          fieldKeys: ["applicantName", "itineraryDepartureDate", "scheduleDepartureDate"],
        },
        {
          sectionId: "contact",
          stepIndex: 1,
          title: L("在美联系人与经历", "U.S. Contact & History", "米国連絡先と職歴", "Contacto en EE. UU. e historial"),
          fieldKeys: ["usContactName", "employmentSummary"],
        },
      ],
      [
        {
          key: "applicantName",
          type: "personName",
          label: L("申请人拼音姓名（虚构示例）", "Applicant Full Name (Synthetic)", "申請者氏名（架空）", "Nombre completo (sintético)"),
          required: true,
          sectionId: "travel",
        },
        {
          key: "itineraryDepartureDate",
          type: "date",
          label: L("行程单出发日期", "Itinerary Departure Date", "旅程表の出発日", "Fecha de salida en itinerario"),
          required: true,
          sectionId: "travel",
        },
        {
          key: "scheduleDepartureDate",
          type: "date",
          label: L("日程表出发日期", "Calendar Departure Date", "予定表の出発日", "Fecha de salida en agenda"),
          help: L("两份资料的出发日必须本人核实一致，不可凭经验猜测。", "Both dates must match after personal verification; never guess.", "両方の出発日は本人確認の上で一致させてください。", "Ambas fechas deben coincidir tras verificación personal."),
          required: true,
          sectionId: "travel",
        },
        {
          key: "usContactName",
          type: "text",
          label: L("在美联系人 / 酒店名称", "U.S. Contact / Hotel", "米国連絡先・宿泊先", "Contacto u hotel en EE. UU."),
          required: true,
          sectionId: "contact",
        },
        {
          key: "employmentSummary",
          type: "textarea",
          label: L("工作经历时间线", "Employment Timeline", "職歴タイムライン", "Historial laboral"),
          required: true,
          sectionId: "contact",
        },
      ],
      {
        validationRules: [
          {
            ruleId: "ds160-date-match",
            errorCode: "DATE_CONFLICT",
            targetPath: "scheduleDepartureDate",
            sectionId: "travel",
            severity: "ERROR",
            condition: {
              op: "compare",
              fieldPath: "scheduleDepartureDate",
              compareToFieldPath: "itineraryDepartureDate",
              compareOp: "eq",
            },
            messageKey: "issue.DATE_CONFLICT",
          },
        ],
      },
    ),
    syntheticMaterials: [
      {
        materialId: "ds160-mat-1",
        label: L("虚构行程与在美联系人卡", "Synthetic Itinerary & Contact Card", "架空の旅程・連絡先カード", "Tarjeta sintética de itinerario"),
        summary: L("含虚构申请人林夏、出发日 2026-06-12、日程冲突日 2026-06-21。", "Synthetic traveler Alex Lin with itinerary 2026-06-12 vs schedule 2026-06-21.", "架空の渡航者・出発日 2026-06-12 と予定表 2026-06-21 を含む。", "Viajero sintético con salida 2026-06-12 frente a agenda 2026-06-21."),
        fieldsPatch: {
          applicantName: "LIN XIA (SYNTHETIC)",
          itineraryDepartureDate: "2026-06-12",
          scheduleDepartureDate: "2026-06-21",
          usContactName: "Harbor Conference Hotel (Synthetic), Seattle, WA",
          employmentSummary: "2022-03 – Present: Product Designer, Qingyu Tech (Synthetic)",
        },
      },
    ],
    typicalErrorPayload: {
      applicantName: "LIN XIA (SYNTHETIC)",
      itineraryDepartureDate: "2026-06-12",
      scheduleDepartureDate: "2026-06-21",
      usContactName: "Harbor Conference Hotel (Synthetic), Seattle, WA",
      employmentSummary: "2022-03 – Present: Product Designer, Qingyu Tech (Synthetic)",
    },
    expectedErrorCodes: ["DATE_CONFLICT"],
    correctedPayload: {
      applicantName: "LIN XIA (SYNTHETIC)",
      itineraryDepartureDate: "2026-06-12",
      scheduleDepartureDate: "2026-06-12",
      usContactName: "Harbor Conference Hotel (Synthetic), Seattle, WA",
      employmentSummary: "2022-03 – Present: Product Designer, Qingyu Tech (Synthetic)",
    },
    completionCriteria: ["DATE_CONFLICT resolved without altering contact or employment fields"],
  },

  "us-1040": {
    scenarioId: "us-1040",
    boundaryKind: "simulation_practice",
    title: L(
      "美国 Form 1040 个税材料整理",
      "US Form 1040 Tax Document Checklist",
      "米国 Form 1040 確定申告資料整理",
      "Organización de documentos Form 1040 (EE. UU.)",
    ),
    jurisdiction: "US",
    category: "tax",
    publicAffairsPracticeOnly: true,
    officialDisclaimer: PUBLIC_DISCLAIMER(
      L("美国国税局 (IRS)", "the Internal Revenue Service (IRS)", "米国内国歳入庁 (IRS)", "el IRS de Estados Unidos"),
    ),
    sourceUrl: "https://www.irs.gov/forms-pubs/about-form-1040",
    definition: baseDef(
      "us-1040",
      L("Form 1040 材料整理", "Form 1040 Checklist", "Form 1040 資料整理", "Lista Form 1040"),
      "US",
      "tax",
      "en",
      [
        {
          sectionId: "tax-year",
          stepIndex: 0,
          title: L("申报年度与收入凭证", "Tax Year & Income Docs", "申告年度と収入資料", "Año fiscal y comprobantes"),
          fieldKeys: ["taxpayerName", "filingYear", "incomeDocYear", "pendingNotes"],
        },
      ],
      [
        {
          key: "taxpayerName",
          type: "personName",
          label: L("纳税人姓名（虚构示例）", "Taxpayer Name (Synthetic)", "納税者氏名（架空）", "Contribuyente (sintético)"),
          required: true,
          sectionId: "tax-year",
        },
        {
          key: "filingYear",
          type: "select",
          label: L("目标申报年度", "Target Filing Year", "申告対象年度", "Año fiscal objetivo"),
          required: true,
          sectionId: "tax-year",
          options: [
            { value: "2025", label: "2025" },
            { value: "2024", label: "2024" },
          ],
        },
        {
          key: "incomeDocYear",
          type: "select",
          label: L("已整理工资单 / W-2 年度", "Income Document / W-2 Year", "収入資料・W-2 の年度", "Año del comprobante W-2"),
          required: true,
          sectionId: "tax-year",
          options: [
            { value: "2025", label: "2025" },
            { value: "2024", label: "2024" },
          ],
        },
        {
          key: "pendingNotes",
          type: "textarea",
          label: L("待补与核对清单（不估算税额）", "Pending Verification Notes (No Tax Estimation)", "要確認リスト（税額推計なし）", "Notas pendientes (sin estimar impuestos)"),
          required: true,
          sectionId: "tax-year",
        },
      ],
      {
        validationRules: [
          {
            ruleId: "1040-year-match",
            errorCode: "TAX_YEAR_MISMATCH",
            targetPath: "incomeDocYear",
            sectionId: "tax-year",
            severity: "ERROR",
            condition: {
              op: "compare",
              fieldPath: "incomeDocYear",
              compareToFieldPath: "filingYear",
              compareOp: "eq",
            },
            messageKey: "issue.TAX_YEAR_MISMATCH",
          },
        ],
      },
    ),
    syntheticMaterials: [
      {
        materialId: "1040-mat-1",
        label: L("虚构 2025 报税清单与 2024 工资单", "Synthetic 2025 Checklist & 2024 Paystub", "架空2025申告と2024給与明細", "Lista 2025 y nómina 2024 sintéticas"),
        summary: L("申报目标 2025 年，但误放入 2024 年示例工资单。", "Target year 2025 with mismatched 2024 paystub.", "2025年対象に2024年明細が混在。", "Objetivo 2025 con comprobante 2024."),
        fieldsPatch: {
          taxpayerName: "Alex Rivera (Synthetic)",
          filingYear: "2025",
          incomeDocYear: "2024",
          pendingNotes: "2024 W-2 archived separately; awaiting 2025 W-2 statement.",
        },
      },
    ],
    typicalErrorPayload: {
      taxpayerName: "Alex Rivera (Synthetic)",
      filingYear: "2025",
      incomeDocYear: "2024",
      pendingNotes: "2024 W-2 archived separately; awaiting 2025 W-2 statement.",
    },
    expectedErrorCodes: ["TAX_YEAR_MISMATCH"],
    correctedPayload: {
      taxpayerName: "Alex Rivera (Synthetic)",
      filingYear: "2025",
      incomeDocYear: "2025",
      pendingNotes: "2024 W-2 moved to prior-year folder; 2025 W-2 verified and ready.",
    },
    completionCriteria: ["TAX_YEAR_MISMATCH resolved with years separated cleanly"],
  },

  "cn-civil-loan": {
    scenarioId: "cn-civil-loan",
    boundaryKind: "simulation_practice",
    title: L(
      "民事起诉状 · 民间借贷材料整理",
      "Civil Complaint Prep: Private Lending (CN)",
      "民事訴状準備（個人間貸借・中国）",
      "Preparación de demanda civil: préstamo privado (CN)",
    ),
    jurisdiction: "CN",
    category: "court",
    publicAffairsPracticeOnly: true,
    officialDisclaimer: PUBLIC_DISCLAIMER(
      L("人民法院", "the People's Court", "人民法院", "el Tribunal Popular"),
    ),
    sourceUrl: "https://zxfw.court.gov.cn/zxfw-statics/qsz/mjjdjf.pdf",
    definition: baseDef(
      "cn-civil-loan",
      L("民事起诉状 · 民间借贷", "Civil Complaint: Private Lending", "民事訴状（個人間貸借）", "Demanda civil por préstamo"),
      "CN",
      "court",
      "zh-CN",
      [
        {
          sectionId: "facts",
          stepIndex: 0,
          title: L("当事人与借款证据核对", "Parties & Transfer Evidence", "当事者と証拠の照合", "Partes y pruebas de transferencia"),
          fieldKeys: ["plaintiffName", "claimedTransferCount", "documentedTransferCount", "pendingEvidenceNote"],
        },
      ],
      [
        {
          key: "plaintiffName",
          type: "personName",
          label: L("原告姓名（虚构示例）", "Plaintiff Name (Synthetic)", "原告氏名（架空）", "Demandante (sintético)"),
          required: true,
          sectionId: "facts",
        },
        {
          key: "claimedTransferCount",
          type: "integer",
          label: L("所述转账笔数", "Claimed Number of Transfers", "主張する送金件数", "Número de transferencias reclamadas"),
          required: true,
          sectionId: "facts",
        },
        {
          key: "documentedTransferCount",
          type: "integer",
          label: L("已有银行凭证对应笔数", "Transfers with Verified Receipts", "証拠資料がある件数", "Transferencias con comprobante"),
          required: true,
          sectionId: "facts",
        },
        {
          key: "pendingEvidenceNote",
          type: "textarea",
          label: L("证据目录与待核对记录（不判断案件结果）", "Evidence Index & Pending Items", "証拠目録と要確認事項", "Índice de pruebas y pendientes"),
          required: true,
          sectionId: "facts",
        },
      ],
      {
        validationRules: [
          {
            ruleId: "loan-evidence-count",
            errorCode: "MISSING_EVIDENCE_MATCH",
            targetPath: "documentedTransferCount",
            sectionId: "facts",
            severity: "ERROR",
            condition: {
              op: "compare",
              fieldPath: "documentedTransferCount",
              compareToFieldPath: "claimedTransferCount",
              compareOp: "gte",
            },
            messageKey: "issue.MISSING_EVIDENCE_MATCH",
          },
        ],
      },
    ),
    syntheticMaterials: [
      {
        materialId: "loan-mat-1",
        label: L("虚构两笔借款记录（缺第二笔回单）", "Synthetic 2 Transfers (2nd Receipt Missing)", "架空2件送金（2件目控え不足）", "2 transferencias sintéticas (falta 2.º recibo)"),
        summary: L("两次转账仅整理了 1 笔凭证，第二笔待补银行流水。", "2 transfers claimed, only 1 receipt documented.", "2件主張に対し証拠は1件のみ。", "2 transferencias declaradas, 1 comprobante."),
        fieldsPatch: {
          plaintiffName: "陈明（虚构示例）",
          claimedTransferCount: 2,
          documentedTransferCount: 1,
          pendingEvidenceNote: "Transfer #1 bank slip ready; Transfer #2 pending bank statement verification.",
        },
      },
    ],
    typicalErrorPayload: {
      plaintiffName: "陈明（虚构示例）",
      claimedTransferCount: 2,
      documentedTransferCount: 1,
      pendingEvidenceNote: "Transfer #1 bank slip ready; Transfer #2 pending bank statement verification.",
    },
    expectedErrorCodes: ["MISSING_EVIDENCE_MATCH"],
    correctedPayload: {
      plaintiffName: "陈明（虚构示例）",
      claimedTransferCount: 2,
      documentedTransferCount: 2,
      pendingEvidenceNote: "Transfer #1 & Transfer #2 separate bank slips indexed; no duplicated records.",
    },
    completionCriteria: ["MISSING_EVIDENCE_MATCH resolved without fabricating records"],
  },

  onboarding: {
    scenarioId: "onboarding",
    boundaryKind: "simulation_practice",
    title: L("新员工入职", "Employee Onboarding", "入社手続き", "Incorporación de personal"),
    jurisdiction: "GLOBAL",
    category: "hr",
    publicAffairsPracticeOnly: false,
    definition: baseDef(
      "onboarding",
      L("新员工入职", "Employee Onboarding", "入社手続き", "Incorporación de personal"),
      "GLOBAL",
      "hr",
      "zh-CN",
      [
        {
          sectionId: "profile",
          stepIndex: 0,
          title: L("入职安排与设备领取", "Start Date & Equipment", "入社日と端末受取", "Fecha de inicio y equipo"),
          fieldKeys: ["employeeName", "startDate", "workMode", "pickupMethod", "shippingAddress"],
        },
      ],
      [
        {
          key: "employeeName",
          type: "personName",
          label: L("员工姓名", "Employee Name", "氏名", "Nombre del empleado"),
          required: true,
          sectionId: "profile",
        },
        {
          key: "startDate",
          type: "date",
          label: L("入职日期", "Start Date", "入社日", "Fecha de ingreso"),
          required: true,
          sectionId: "profile",
        },
        {
          key: "workMode",
          type: "select",
          label: L("办公方式", "Work Mode", "勤務形態", "Modalidad de trabajo"),
          required: true,
          sectionId: "profile",
          options: [
            { value: "remote", label: L("远程办公", "Remote", "リモート勤務", "Remoto") },
            { value: "onsite", label: L("现场办公", "Onsite", "出社勤務", "Presencial") },
          ],
        },
        {
          key: "pickupMethod",
          type: "select",
          label: L("设备领取方式", "Equipment Pickup Method", "端末の受取方法", "Método de entrega del equipo"),
          help: L("选择现场领用将自动隐藏并跳过收货地址。", "Choosing onsite pickup automatically hides and skips the shipping address.", "現地受取を選ぶと送付先住所は非表示になります。", "Al elegir recogida presencial se oculta y omite la dirección."),
          required: false,
          sectionId: "profile",
          options: [
            { value: "onsite", label: L("现场领用", "Onsite Pickup", "現地受取", "Recogida presencial") },
            { value: "courier", label: L("快递寄送", "Courier Delivery", "郵送受取", "Envío por mensajería") },
          ],
        },
        {
          key: "shippingAddress",
          type: "address",
          label: L("设备寄送地址", "Equipment Shipping Address", "端末送付先住所", "Dirección de envío del equipo"),
          required: true,
          sectionId: "profile",
        },
      ],
      {
        visibilityRules: [
          {
            ruleId: "onboarding-ship-vis",
            targetPath: "shippingAddress",
            condition: { op: "equals", fieldPath: "pickupMethod", value: "courier" },
          },
        ],
        validationRules: [
          {
            ruleId: "onboarding-pickup-req",
            errorCode: "PICKUP_METHOD_MISSING",
            targetPath: "pickupMethod",
            sectionId: "profile",
            severity: "ERROR",
            condition: { op: "required", fieldPath: "pickupMethod" },
            messageKey: "issue.PICKUP_METHOD_MISSING",
          },
        ],
      },
    ),
    syntheticMaterials: [
      {
        materialId: "onb-mat-1",
        label: L("远程入职示例（未选设备领取方式）", "Remote Hire Sample (Pickup Missing)", "リモート入社サンプル（受取未選択）", "Alta remota (falta entrega)"),
        summary: L("已填姓名与入职日，选择了远程办公但未说明如何领取电脑。", "Name, date, and remote mode filled; equipment pickup empty.", "氏名・入社日・リモート勤務済み、端末受取のみ未入力。", "Nombre, fecha y remoto completos; falta entrega."),
        fieldsPatch: {
          employeeName: "周屿（虚构示例）",
          startDate: "2026-07-01",
          workMode: "remote",
          pickupMethod: "",
        },
      },
    ],
    typicalErrorPayload: {
      employeeName: "周屿（虚构示例）",
      startDate: "2026-07-01",
      workMode: "remote",
      pickupMethod: "",
    },
    expectedErrorCodes: ["PICKUP_METHOD_MISSING"],
    correctedPayload: {
      employeeName: "周屿（虚构示例）",
      startDate: "2026-07-01",
      workMode: "remote",
      pickupMethod: "onsite",
    },
    completionCriteria: ["PICKUP_METHOD_MISSING resolved; shippingAddress stays hidden and excluded"],
  },

  supplier: {
    scenarioId: "supplier",
    boundaryKind: "simulation_practice",
    title: L("供应商准入", "Supplier Onboarding", "取引先登録", "Registro de proveedores"),
    jurisdiction: "GLOBAL",
    category: "procurement",
    publicAffairsPracticeOnly: false,
    definition: baseDef(
      "supplier",
      L("供应商准入", "Supplier Onboarding", "取引先登録", "Registro de proveedores"),
      "GLOBAL",
      "procurement",
      "zh-CN",
      [
        {
          sectionId: "entity",
          stepIndex: 0,
          title: L("企业资质与联系人", "Company Qualification & Contact", "企業情報と資格書類", "Empresa y acreditación"),
          fieldKeys: ["companyName", "contactName", "qualificationDocEntity"],
        },
      ],
      [
        {
          key: "companyName",
          type: "text",
          label: L("申请企业名称", "Applying Company Name", "申請企業名", "Nombre de la empresa"),
          required: true,
          sectionId: "entity",
        },
        {
          key: "contactName",
          type: "personName",
          label: L("业务联系人", "Business Contact", "担当者名", "Contacto comercial"),
          required: true,
          sectionId: "entity",
        },
        {
          key: "qualificationDocEntity",
          type: "text",
          label: L("资质材料抬头企业名", "Entity Name on Qualification Doc", "資格書類に記載の企業名", "Entidad en el documento de acreditación"),
          required: true,
          sectionId: "entity",
        },
      ],
      {
        validationRules: [
          {
            ruleId: "supplier-entity-match",
            errorCode: "ENTITY_DOC_MISMATCH",
            targetPath: "qualificationDocEntity",
            sectionId: "entity",
            severity: "ERROR",
            condition: {
              op: "compare",
              fieldPath: "qualificationDocEntity",
              compareToFieldPath: "companyName",
              compareOp: "eq",
            },
            messageKey: "issue.ENTITY_DOC_MISMATCH",
          },
        ],
      },
    ),
    syntheticMaterials: [
      {
        materialId: "sup-mat-1",
        label: L("蓝禾科技申请 + 错传白桦贸易资质", "Bluegrain Tech + Whitebirch Doc", "藍禾科技申請＋白樺貿易書類", "Bluegrain Tech + documento equivocado"),
        summary: L("申请名为蓝禾科技，示例资质属于白桦贸易。", "Applying as Bluegrain Tech with Whitebirch Trading certificate.", "申請名と資格書類の企業名が不一致。", "Nombre distinto en la acreditación."),
        fieldsPatch: {
          companyName: "蓝禾科技",
          contactName: "韩舒（虚构示例）",
          qualificationDocEntity: "白桦贸易",
        },
      },
    ],
    typicalErrorPayload: {
      companyName: "蓝禾科技",
      contactName: "韩舒（虚构示例）",
      qualificationDocEntity: "白桦贸易",
    },
    expectedErrorCodes: ["ENTITY_DOC_MISMATCH"],
    correctedPayload: {
      companyName: "蓝禾科技",
      contactName: "韩舒（虚构示例）",
      qualificationDocEntity: "蓝禾科技",
    },
    completionCriteria: ["ENTITY_DOC_MISMATCH resolved while preserving contact details"],
  },

  relocation: {
    scenarioId: "relocation",
    boundaryKind: "simulation_practice",
    title: L("安家补贴申请演练", "Relocation Allowance Practice", "転居手当の記入練習", "Práctica de ayuda por traslado"),
    jurisdiction: "GLOBAL",
    category: "hr",
    publicAffairsPracticeOnly: false,
    definition: baseDef(
      "relocation",
      L("安家补贴申请演练", "Relocation Practice", "転居手当演習", "Práctica de traslado"),
      "GLOBAL",
      "hr",
      "zh-CN",
      [
        {
          sectionId: "lease",
          stepIndex: 0,
          title: L("租约与签署证明核对", "Lease & Signed Proof Check", "賃貸契約と署名証明の確認", "Verificación de contrato y comprobante"),
          fieldKeys: ["renterName", "leaseNo", "signedProofNo", "leaseStart", "leaseEnd"],
        },
      ],
      [
        {
          key: "renterName",
          type: "personName",
          label: L("承租人姓名", "Renter Name", "契約者氏名", "Nombre del arrendatario"),
          required: true,
          sectionId: "lease",
        },
        {
          key: "leaseNo",
          type: "identifier",
          label: L("租约合同编号", "Lease Contract Number", "賃貸契約番号", "Número de contrato"),
          required: true,
          sectionId: "lease",
        },
        {
          key: "signedProofNo",
          type: "identifier",
          label: L("签署证明识别编号", "Contract Number on Signed Proof", "署名証明書の契約番号", "Número en el comprobante firmado"),
          required: true,
          sectionId: "lease",
        },
        {
          key: "leaseStart",
          type: "date",
          label: L("起租日", "Lease Start Date", "契約開始日", "Inicio del contrato"),
          required: true,
          sectionId: "lease",
        },
        {
          key: "leaseEnd",
          type: "date",
          label: L("到期日", "Lease End Date", "契約終了日", "Fin del contrato"),
          required: true,
          sectionId: "lease",
        },
      ],
      {
        validationRules: [
          {
            ruleId: "reloc-lease-match",
            errorCode: "LEASE_NO_MISMATCH",
            targetPath: "signedProofNo",
            sectionId: "lease",
            severity: "ERROR",
            condition: {
              op: "compare",
              fieldPath: "signedProofNo",
              compareToFieldPath: "leaseNo",
              compareOp: "eq",
            },
            messageKey: "issue.LEASE_NO_MISMATCH",
          },
        ],
      },
    ),
    syntheticMaterials: [
      {
        materialId: "reloc-mat-1",
        label: L("租约 ZL-2846 + 错配证明 ZL-1730", "Lease ZL-2846 + Mismatched Proof ZL-1730", "契約 ZL-2846 ＋ 不一致証明 ZL-1730", "Contrato ZL-2846 + comprobante ZL-1730"),
        summary: L("演示仅替换签署证明即可通过，保留租期和姓名。", "Replace only the signed proof while keeping lease dates intact.", "署名証明書のみ差し替え、他項目を保持する演習。", "Reemplaza solo el comprobante conservando fechas y nombre."),
        fieldsPatch: {
          renterName: "林夏",
          leaseNo: "ZL-2846",
          signedProofNo: "ZL-1730",
          leaseStart: "2026-06-01",
          leaseEnd: "2027-05-31",
        },
      },
    ],
    typicalErrorPayload: {
      renterName: "林夏",
      leaseNo: "ZL-2846",
      signedProofNo: "ZL-1730",
      leaseStart: "2026-06-01",
      leaseEnd: "2027-05-31",
    },
    expectedErrorCodes: ["LEASE_NO_MISMATCH"],
    correctedPayload: {
      renterName: "林夏",
      leaseNo: "ZL-2846",
      signedProofNo: "ZL-2846",
      leaseStart: "2026-06-01",
      leaseEnd: "2027-05-31",
    },
    completionCriteria: ["LEASE_NO_MISMATCH resolved while preserving lease dates and renter name"],
  },

  event: {
    scenarioId: "event",
    boundaryKind: "simulation_practice",
    title: L("活动报名", "Event Registration", "イベント参加登録", "Inscripción a eventos"),
    jurisdiction: "GLOBAL",
    category: "community",
    publicAffairsPracticeOnly: false,
    definition: baseDef(
      "event",
      L("活动报名", "Event Registration", "イベント参加登録", "Inscripción a eventos"),
      "GLOBAL",
      "community",
      "zh-CN",
      [
        {
          sectionId: "reg",
          stepIndex: 0,
          title: L("场次与随行信息", "Session & Guests", "参加回と同伴者", "Sesión y acompañantes"),
          fieldKeys: ["attendeeName", "sessionSlot", "attendanceMode", "companionCount"],
        },
      ],
      [
        {
          key: "attendeeName",
          type: "personName",
          label: L("报名人姓名", "Attendee Name", "参加者氏名", "Nombre del asistente"),
          required: true,
          sectionId: "reg",
        },
        {
          key: "sessionSlot",
          type: "select",
          label: L("活动场次", "Session", "参加回", "Sesión"),
          required: true,
          sectionId: "reg",
          options: [
            { value: "sat-am", label: L("周六上午场", "Saturday Morning", "土曜午前", "Sábado por la mañana") },
            { value: "sun-pm", label: L("周日下午场", "Sunday Afternoon", "日曜午後", "Domingo por la tarde") },
          ],
        },
        {
          key: "attendanceMode",
          type: "radio",
          label: L("参加方式", "Attendance Mode", "参加形式", "Modalidad"),
          required: true,
          sectionId: "reg",
          options: [
            { value: "in_person", label: L("线下到场", "In Person", "会場参加", "Presencial") },
            { value: "online", label: L("线上直播", "Online", "オンライン", "En línea") },
          ],
        },
        {
          key: "companionCount",
          type: "integer",
          label: L("随行人数", "Number of Companions", "同伴人数", "Número de acompañantes"),
          required: false,
          sectionId: "reg",
        },
      ],
      {
        visibilityRules: [
          {
            ruleId: "ev-comp-vis",
            targetPath: "companionCount",
            condition: { op: "equals", fieldPath: "attendanceMode", value: "in_person" },
          },
        ],
        validationRules: [
          {
            ruleId: "ev-comp-req",
            errorCode: "COMPANION_COUNT_REQUIRED",
            targetPath: "companionCount",
            sectionId: "reg",
            severity: "ERROR",
            condition: { op: "required", fieldPath: "companionCount" },
            messageKey: "issue.COMPANION_COUNT_REQUIRED",
          },
        ],
      },
    ),
    syntheticMaterials: [
      {
        materialId: "ev-mat-1",
        label: L("线下场次示例（缺随行人数）", "In-Person Sample (Companions Empty)", "会場参加サンプル（同伴未入力）", "Muestra presencial (faltan acompañantes)"),
        summary: L("已选周六上午线下场，仅缺随行人数。", "Saturday morning in-person selected; companion count missing.", "土曜午前・会場参加選択済み、同伴人数のみ不足。", "Sesión presencial elegida; faltan acompañantes."),
        fieldsPatch: {
          attendeeName: "佐藤花子（虚构）",
          sessionSlot: "sat-am",
          attendanceMode: "in_person",
          companionCount: "",
        },
      },
    ],
    typicalErrorPayload: {
      attendeeName: "佐藤花子（虚构）",
      sessionSlot: "sat-am",
      attendanceMode: "in_person",
      companionCount: "",
    },
    expectedErrorCodes: ["COMPANION_COUNT_REQUIRED"],
    correctedPayload: {
      attendeeName: "佐藤花子（虚构）",
      sessionSlot: "sat-am",
      attendanceMode: "in_person",
      companionCount: 1,
    },
    completionCriteria: ["COMPANION_COUNT_REQUIRED resolved while keeping in-person session"],
  },

  "travel-expense": {
    scenarioId: "travel-expense",
    boundaryKind: "simulation_practice",
    title: L("差旅报销", "Travel Expenses", "出張費精算", "Gastos de viaje"),
    jurisdiction: "GLOBAL",
    category: "finance",
    publicAffairsPracticeOnly: false,
    definition: baseDef(
      "travel-expense",
      L("差旅报销", "Travel Expenses", "出張費精算", "Gastos de viaje"),
      "GLOBAL",
      "finance",
      "zh-CN",
      [
        {
          sectionId: "trip",
          stepIndex: 0,
          title: L("行程与报销票据明细", "Trip & Receipt Line Items", "出張日と領収書明細", "Viaje y detalle de recibos"),
          fieldKeys: ["travelerName", "tripDate", "expenses", "totalAmount"],
        },
      ],
      [
        {
          key: "travelerName",
          type: "personName",
          label: L("报销人", "Traveler", "申請者", "Solicitante"),
          required: true,
          sectionId: "trip",
        },
        {
          key: "tripDate",
          type: "date",
          label: L("出差日期", "Trip Date", "出張日", "Fecha del viaje"),
          required: true,
          sectionId: "trip",
        },
        {
          key: "expenses",
          type: "group",
          label: L("报销明细与票据编号", "Expense Line Items & Receipts", "精算明細と領収書番号", "Detalle de gastos y recibos"),
          required: true,
          minItems: 1,
          maxItems: 10,
          sectionId: "trip",
          children: [
            {
              key: "category",
              type: "text",
              label: L("费用项目", "Expense Item", "費目", "Concepto"),
              required: true,
            },
            {
              key: "receiptNo",
              type: "identifier",
              label: L("票据编号", "Receipt Number", "領収書番号", "Número de recibo"),
              required: true,
            },
            {
              key: "amount",
              type: "money",
              label: L("金额", "Amount", "金額", "Importe"),
              required: true,
            },
          ],
        },
        {
          key: "totalAmount",
          type: "calculated",
          label: L("报销合计金额", "Total Amount", "合計金額", "Total calculado"),
          required: false,
          sectionId: "trip",
          calculationExpr: { op: "sum", sourcePaths: ["expenses"] },
        },
      ],
      {
        validationRules: [
          {
            ruleId: "travel-dup-receipt",
            errorCode: "DUPLICATE_RECEIPT_NO",
            targetPath: "expenses",
            sectionId: "trip",
            severity: "ERROR",
            condition: { op: "groupMinItems", fieldPath: "expenses", min: 1 },
            messageKey: "issue.DUPLICATE_RECEIPT_NO",
          },
        ],
      },
    ),
    syntheticMaterials: [
      {
        materialId: "exp-mat-1",
        label: L("两笔明细重复票据 INV-8821", "2 Lines Sharing Receipt INV-8821", "重複領収書 INV-8821 サンプル", "2 líneas con recibo duplicado INV-8821"),
        summary: L("高铁与住宿误填了同一张票据号 INV-8821。", "Train and hotel both reference receipt INV-8821.", "交通費と宿泊費に同一番号 INV-8821 が入力。", "Tren y hotel repiten el recibo INV-8821."),
        fieldsPatch: {
          travelerName: "Elena Morales (Synthetic)",
          tripDate: "2026-06-18",
          expenses: [
            { category: "Rail ticket", receiptNo: "INV-8821", amount: "120" },
            { category: "Hotel stay", receiptNo: "INV-8821", amount: "260" },
          ],
        },
      },
    ],
    typicalErrorPayload: {
      travelerName: "Elena Morales (Synthetic)",
      tripDate: "2026-06-18",
      expenses: [
        { category: "Rail ticket", receiptNo: "INV-8821", amount: "120" },
        { category: "Hotel stay", receiptNo: "INV-8821", amount: "260" },
      ],
    },
    expectedErrorCodes: ["DUPLICATE_RECEIPT_NO"],
    correctedPayload: {
      travelerName: "Elena Morales (Synthetic)",
      tripDate: "2026-06-18",
      expenses: [
        { category: "Rail ticket", receiptNo: "INV-8821", amount: "120" },
        { category: "Hotel stay", receiptNo: "INV-8822", amount: "260" },
      ],
    },
    completionCriteria: ["DUPLICATE_RECEIPT_NO resolved with distinct receipt numbers"],
  },

  leave: {
    scenarioId: "leave",
    boundaryKind: "simulation_practice",
    title: L("请假申请", "Leave Request", "休暇申請", "Solicitud de permiso"),
    jurisdiction: "GLOBAL",
    category: "hr",
    publicAffairsPracticeOnly: false,
    definition: baseDef(
      "leave",
      L("请假申请", "Leave Request", "休暇申請", "Solicitud de permiso"),
      "GLOBAL",
      "hr",
      "zh-CN",
      [
        {
          sectionId: "dates",
          stepIndex: 0,
          title: L("请假类型与日期", "Leave Type & Dates", "休暇種別と日程", "Tipo y fechas de permiso"),
          fieldKeys: ["leaveType", "startDate", "endDate", "handoverPerson"],
        },
      ],
      [
        {
          key: "leaveType",
          type: "select",
          label: L("请假类型", "Leave Type", "休暇区分", "Tipo de permiso"),
          required: true,
          sectionId: "dates",
          options: [
            { value: "annual", label: L("年假", "Annual Leave", "年次有給休暇", "Vacaciones anuales") },
            { value: "sick", label: L("病假", "Sick Leave", "病気休暇", "Licencia médica") },
          ],
        },
        {
          key: "startDate",
          type: "date",
          label: L("开始日期", "Start Date", "開始日", "Fecha de inicio"),
          required: true,
          sectionId: "dates",
        },
        {
          key: "endDate",
          type: "date",
          label: L("结束日期", "End Date", "終了日", "Fecha de fin"),
          required: true,
          sectionId: "dates",
        },
        {
          key: "handoverPerson",
          type: "personName",
          label: L("工作交接人", "Handover Contact", "引き継ぎ担当者", "Persona de respaldo"),
          required: true,
          sectionId: "dates",
        },
      ],
      {
        validationRules: [
          {
            ruleId: "leave-date-order",
            errorCode: "INVALID_DATE_ORDER",
            targetPath: "endDate",
            sectionId: "dates",
            severity: "ERROR",
            condition: {
              op: "dateRange",
              fieldPath: "startDate",
              compareToFieldPath: "endDate",
            },
            messageKey: "issue.INVALID_RANGE",
          },
        ],
      },
    ),
    syntheticMaterials: [
      {
        materialId: "leave-mat-1",
        label: L("日期倒置示例（7/8 至 7/6）", "Inverted Dates Sample (Jul 8 to Jul 6)", "日付逆転サンプル（7/8〜7/6）", "Fechas invertidas (8 jul a 6 jul)"),
        summary: L("示例中的结束日期早于开始日期，请核对结束日。", "The end date precedes the start. Check the end date.", "終了日が開始日より前です。終了日を確認してください。", "La fecha final es anterior a la inicial. Revisa la fecha final."),
        fieldsPatch: {
          leaveType: "annual",
          startDate: "2026-07-08",
          endDate: "2026-07-06",
          handoverPerson: "林夏（虚构）",
        },
      },
    ],
    typicalErrorPayload: {
      leaveType: "annual",
      startDate: "2026-07-08",
      endDate: "2026-07-06",
      handoverPerson: "林夏（虚构）",
    },
    expectedErrorCodes: ["INVALID_DATE_ORDER"],
    correctedPayload: {
      leaveType: "annual",
      startDate: "2026-07-08",
      endDate: "2026-07-09",
      handoverPerson: "林夏（虚构）",
    },
    completionCriteria: ["INVALID_DATE_ORDER resolved"],
  },

  device: {
    scenarioId: "device",
    boundaryKind: "simulation_practice",
    title: L("设备领用", "Equipment Request", "備品申請", "Solicitud de equipo"),
    jurisdiction: "GLOBAL",
    category: "hr",
    publicAffairsPracticeOnly: false,
    definition: baseDef(
      "device",
      L("设备领用", "Equipment Request", "備品申請", "Solicitud de equipo"),
      "GLOBAL",
      "hr",
      "zh-CN",
      [
        {
          sectionId: "equip",
          stepIndex: 0,
          title: L("设备型号与归还安排", "Device & Return Plan", "備品と返却予定", "Equipo y devolución"),
          fieldKeys: ["deviceModel", "usageType", "returnDate"],
        },
      ],
      [
        {
          key: "deviceModel",
          type: "text",
          label: L("设备型号", "Device Model", "備品・型番", "Modelo de equipo"),
          required: true,
          sectionId: "equip",
        },
        {
          key: "usageType",
          type: "radio",
          label: L("领用方式", "Usage Type", "利用区分", "Tipo de uso"),
          required: true,
          sectionId: "equip",
          options: [
            { value: "temporary_loan", label: L("临时借用", "Temporary Loan", "一時貸出", "Préstamo temporal") },
            { value: "assigned", label: L("长期配发", "Permanent Assignment", "常時貸与", "Asignación permanente") },
          ],
        },
        {
          key: "returnDate",
          type: "date",
          label: L("预计归还日期", "Expected Return Date", "返却予定日", "Fecha de devolución prevista"),
          required: false,
          sectionId: "equip",
        },
      ],
      {
        visibilityRules: [
          {
            ruleId: "dev-return-vis",
            targetPath: "returnDate",
            condition: { op: "equals", fieldPath: "usageType", value: "temporary_loan" },
          },
        ],
        validationRules: [
          {
            ruleId: "dev-return-req",
            errorCode: "RETURN_PLAN_REQUIRED",
            targetPath: "returnDate",
            sectionId: "equip",
            severity: "ERROR",
            condition: { op: "required", fieldPath: "returnDate" },
            messageKey: "issue.RETURN_PLAN_REQUIRED",
          },
        ],
      },
    ),
    syntheticMaterials: [
      {
        materialId: "dev-mat-1",
        label: L("临时借用测试机（缺归还日）", "Temp Loan Device (No Return Date)", "一時貸出サンプル（返却日なし）", "Préstamo temporal sin fecha de devolución"),
        summary: L("选择了临时借用但尚未填写归还日期。", "Temporary loan selected without return date.", "一時貸出だが返却予定日が空。", "Préstamo temporal sin fecha de devolución."),
        fieldsPatch: {
          deviceModel: "Test Laptop Pro 14 (Synthetic)",
          usageType: "temporary_loan",
          returnDate: "",
        },
      },
    ],
    typicalErrorPayload: {
      deviceModel: "Test Laptop Pro 14 (Synthetic)",
      usageType: "temporary_loan",
      returnDate: "",
    },
    expectedErrorCodes: ["RETURN_PLAN_REQUIRED"],
    correctedPayload: {
      deviceModel: "Test Laptop Pro 14 (Synthetic)",
      usageType: "temporary_loan",
      returnDate: "2026-07-20",
    },
    completionCriteria: ["RETURN_PLAN_REQUIRED resolved while preserving temporary_loan"],
  },

  club: {
    scenarioId: "club",
    boundaryKind: "simulation_practice",
    title: L("学生社团招新", "Student Club Sign-up", "サークル入会", "Inscripción a club estudiantil"),
    jurisdiction: "GLOBAL",
    category: "education",
    publicAffairsPracticeOnly: false,
    definition: baseDef(
      "club",
      L("学生社团招新", "Student Club Sign-up", "サークル入会", "Inscripción a club"),
      "GLOBAL",
      "education",
      "zh-CN",
      [
        {
          sectionId: "club-info",
          stepIndex: 0,
          title: L("意向小组与面试时段", "Team & Interview Slot", "希望班と面談枠", "Grupo y entrevista"),
          fieldKeys: ["studentName", "teamChoice", "availableSlot", "interviewSlot"],
        },
      ],
      [
        {
          key: "studentName",
          type: "personName",
          label: L("学生姓名", "Student Name", "学生氏名", "Nombre del estudiante"),
          required: true,
          sectionId: "club-info",
        },
        {
          key: "teamChoice",
          type: "select",
          label: L("意向小组", "Preferred Team", "希望グループ", "Grupo preferido"),
          required: true,
          sectionId: "club-info",
          options: [
            { value: "design", label: L("视觉设计组", "Design Team", "デザイン班", "Equipo de diseño") },
            { value: "robotics", label: L("机器人工程组", "Robotics Team", "ロボティクス班", "Equipo de robótica") },
          ],
        },
        {
          key: "availableSlot",
          type: "select",
          label: L("可用时间段", "Available Time Slot", "参加可能時間帯", "Horario disponible"),
          required: true,
          sectionId: "club-info",
          options: [
            { value: "fri_pm", label: L("周五下午", "Friday Afternoon", "金曜午後", "Viernes por la tarde") },
            { value: "mon_am", label: L("周一上午", "Monday Morning", "月曜午前", "Lunes por la mañana") },
          ],
        },
        {
          key: "interviewSlot",
          type: "select",
          label: L("预约面试场次", "Booked Interview Slot", "予約面談枠", "Horario de entrevista"),
          required: true,
          sectionId: "club-info",
          options: [
            { value: "fri_pm", label: L("周五下午场", "Friday Afternoon", "金曜午後枠", "Viernes por la tarde") },
            { value: "mon_am", label: L("周一上午场", "Monday Morning", "月曜午前枠", "Lunes por la mañana") },
          ],
        },
      ],
      {
        validationRules: [
          {
            ruleId: "club-slot-match",
            errorCode: "SLOT_CONFLICT",
            targetPath: "interviewSlot",
            sectionId: "club-info",
            severity: "ERROR",
            condition: {
              op: "compare",
              fieldPath: "interviewSlot",
              compareToFieldPath: "availableSlot",
              compareOp: "eq",
            },
            messageKey: "issue.SLOT_CONFLICT",
          },
        ],
      },
    ),
    syntheticMaterials: [
      {
        materialId: "club-mat-1",
        label: L("周五下午可用却选了周一上午面试", "Friday PM Available vs Monday AM Slot", "金曜午後希望に月曜午前枠を選択", "Disponible viernes tarde vs entrevista lunes mañana"),
        summary: L("调整面试场次至周五下午，保留意向小组。", "Switch interview slot to Friday PM.", "面談枠のみ金曜午後へ調整。", "Cambiar entrevista al viernes por la tarde."),
        fieldsPatch: {
          studentName: "许诺（虚构示例）",
          teamChoice: "robotics",
          availableSlot: "fri_pm",
          interviewSlot: "mon_am",
        },
      },
    ],
    typicalErrorPayload: {
      studentName: "许诺（虚构示例）",
      teamChoice: "robotics",
      availableSlot: "fri_pm",
      interviewSlot: "mon_am",
    },
    expectedErrorCodes: ["SLOT_CONFLICT"],
    correctedPayload: {
      studentName: "许诺（虚构示例）",
      teamChoice: "robotics",
      availableSlot: "fri_pm",
      interviewSlot: "fri_pm",
    },
    completionCriteria: ["SLOT_CONFLICT resolved"],
  },

  volunteer: {
    scenarioId: "volunteer",
    boundaryKind: "simulation_practice",
    title: L("志愿者登记", "Volunteer Registration", "ボランティア登録", "Registro de voluntariado"),
    jurisdiction: "GLOBAL",
    category: "community",
    publicAffairsPracticeOnly: false,
    definition: baseDef(
      "volunteer",
      L("志愿者登记", "Volunteer Registration", "ボランティア登録", "Registro de voluntariado"),
      "GLOBAL",
      "community",
      "zh-CN",
      [
        {
          sectionId: "vol-schedule",
          stepIndex: 0,
          title: L("服务方向与培训排期", "Service Area & Training", "活動分野と研修日程", "Área de servicio y formación"),
          fieldKeys: ["volunteerName", "serviceTrack", "serviceShift", "trainingShift"],
        },
      ],
      [
        {
          key: "volunteerName",
          type: "personName",
          label: L("志愿者姓名", "Volunteer Name", "ボランティア氏名", "Nombre del voluntario"),
          required: true,
          sectionId: "vol-schedule",
        },
        {
          key: "serviceTrack",
          type: "select",
          label: L("服务方向", "Service Track", "活動分野", "Área de servicio"),
          required: true,
          sectionId: "vol-schedule",
          options: [
            { value: "guidance", label: L("社区导览", "Community Guidance", "地域案内", "Guía comunitaria") },
            { value: "library", label: L("图书整理", "Library Support", "図書整理", "Apoyo en biblioteca") },
          ],
        },
        {
          key: "serviceShift",
          type: "select",
          label: L("服务时段", "Service Shift", "活動時間帯", "Turno de servicio"),
          required: true,
          sectionId: "vol-schedule",
          options: [
            { value: "sat_am", label: L("周六上午", "Saturday AM", "土曜午前", "Sábado mañana") },
            { value: "sun_am", label: L("周日上午", "Sunday AM", "日曜午前", "Domingo mañana") },
          ],
        },
        {
          key: "trainingShift",
          type: "select",
          label: L("岗前培训时段", "Training Session", "事前研修枠", "Sesión de capacitación"),
          required: true,
          sectionId: "vol-schedule",
          options: [
            { value: "sat_am", label: L("周六上午场", "Saturday AM", "土曜午前枠", "Sábado mañana") },
            { value: "wed_pm", label: L("周三晚间场", "Wednesday Evening", "水曜夜間枠", "Miércoles tarde") },
          ],
        },
      ],
      {
        validationRules: [
          {
            ruleId: "vol-no-overlap",
            errorCode: "SLOT_CONFLICT",
            targetPath: "trainingShift",
            sectionId: "vol-schedule",
            severity: "ERROR",
            condition: {
              op: "compare",
              fieldPath: "trainingShift",
              compareToFieldPath: "serviceShift",
              compareOp: "neq",
            },
            messageKey: "issue.SLOT_CONFLICT",
          },
        ],
      },
    ),
    syntheticMaterials: [
      {
        materialId: "vol-mat-1",
        label: L("服务与培训均选周六上午（时段重叠）", "Service & Training Both Sat AM", "活動と研修が土曜午前で重複", "Servicio y formación superpuestos"),
        summary: L("改选周三晚间培训，服务方向保持不变。", "Move training to Wednesday evening.", "研修枠を水曜夜間へ変更。", "Cambiar capacitación al miércoles por la tarde."),
        fieldsPatch: {
          volunteerName: "张宁（虚构）",
          serviceTrack: "library",
          serviceShift: "sat_am",
          trainingShift: "sat_am",
        },
      },
    ],
    typicalErrorPayload: {
      volunteerName: "张宁（虚构）",
      serviceTrack: "library",
      serviceShift: "sat_am",
      trainingShift: "sat_am",
    },
    expectedErrorCodes: ["SLOT_CONFLICT"],
    correctedPayload: {
      volunteerName: "张宁（虚构）",
      serviceTrack: "library",
      serviceShift: "sat_am",
      trainingShift: "wed_pm",
    },
    completionCriteria: ["SLOT_CONFLICT resolved while preserving serviceTrack"],
  },

  "asset-interest-disclosure": {
    scenarioId: "asset-interest-disclosure",
    boundaryKind: "simulation_practice",
    title: L(
      "财产与利益申报演练（公职 / 合规披露）",
      "Asset & Interest Disclosure Practice (Public / Compliance)",
      "資産・利益相反申告演習（公職・コンプライアンス）",
      "Práctica de declaración patrimonial e intereses",
    ),
    jurisdiction: "GLOBAL",
    category: "disclosure",
    publicAffairsPracticeOnly: true,
    officialDisclaimer: PUBLIC_DISCLAIMER(
      L("纪检监察或合规披露主管机构", "any ethics, oversight, or compliance authority", "倫理・監督・コンプライアンス機関", "cualquier organismo de ética o cumplimiento"),
    ),
    sourceUrl: "https://www.oge.gov/web/oge.nsf/Public+Financial+Disclosure",
    definition: baseDef(
      "asset-interest-disclosure",
      L(
        "财产与利益申报演练",
        "Asset & Interest Disclosure Practice",
        "資産・利益相反申告演習",
        "Declaración patrimonial e intereses",
      ),
      "GLOBAL",
      "disclosure",
      "zh-CN",
      [
        {
          sectionId: "scope",
          stepIndex: 0,
          title: L("适用对象与利益冲突核对", "Scope & Conflict Check", "対象区分と利害関係の確認", "Ámbito y conflictos de interés"),
          fieldKeys: ["declarantName", "disclosureScope", "hasRelatedPartyInterest", "interestDetail", "accuracyDeclaration"],
        },
      ],
      [
        {
          key: "declarantName",
          type: "personName",
          label: L("申报人姓名（虚构示例）", "Declarant Name (Synthetic)", "申告者氏名（架空）", "Declarante (sintético)"),
          required: true,
          sectionId: "scope",
        },
        {
          key: "disclosureScope",
          type: "select",
          label: L("适用申报类型（严格区分公职合规披露与家庭普查）", "Disclosure Scope (Distinct from Household Asset Audit)", "申告区分（公職開示と家計調査を厳密分離）", "Ámbito de declaración (distinto a censo familiar)"),
          required: true,
          sectionId: "scope",
          options: [
            {
              value: "public_official_ethics",
              label: L("公职人员年度财产与利益冲突披露", "Public Official Financial & Ethics Disclosure", "公職者の資産・利益相反開示", "Declaración ética de funcionario público"),
            },
            {
              value: "corporate_conflict_compliance",
              label: L("企业高管 / 采购岗关联利益申报", "Corporate Procurement Conflict Disclosure", "企業幹部・調達担当の利害関係申告", "Declaración corporativa de conflictos"),
            },
          ],
        },
        {
          key: "hasRelatedPartyInterest",
          type: "radio",
          label: L("是否存在关联方持股或利益冲突", "Any Related-Party Holding or Interest?", "利害関係者の持分・利益相反の有無", "¿Existe interés o participación vinculada?"),
          required: true,
          sectionId: "scope",
          options: [
            { value: "yes", label: L("存在（需补充详情）", "Yes (Details Required)", "あり（詳細記入必須）", "Sí (requiere detalle)") },
            { value: "no", label: L("不存在", "None", "なし", "No") },
          ],
        },
        {
          key: "interestDetail",
          type: "textarea",
          label: L("关联方资产与利益关系详情", "Related-Party Asset & Interest Details", "利害関係・保有資産の詳細", "Detalle del interés y activos vinculados"),
          required: false,
          sectionId: "scope",
        },
        {
          key: "accuracyDeclaration",
          type: "declaration",
          label: L("确认本演练仅使用虚构材料，不构成正式法定申报", "Confirm synthetic practice only (not a legal filing)", "架空データによる演習であり法定申告ではないことを確認", "Confirmar que es solo práctica sintética y no una presentación legal"),
          required: true,
          sectionId: "scope",
        },
      ],
      {
        visibilityRules: [
          {
            ruleId: "disc-detail-vis",
            targetPath: "interestDetail",
            condition: { op: "equals", fieldPath: "hasRelatedPartyInterest", value: "yes" },
          },
        ],
        validationRules: [
          {
            ruleId: "disc-detail-req",
            errorCode: "DISCLOSURE_DETAIL_REQUIRED",
            targetPath: "interestDetail",
            sectionId: "scope",
            severity: "ERROR",
            condition: { op: "required", fieldPath: "interestDetail" },
            messageKey: "issue.DISCLOSURE_DETAIL_REQUIRED",
          },
        ],
      },
    ),
    syntheticMaterials: [
      {
        materialId: "disc-mat-1",
        label: L("虚构合规披露（勾选有关联利益但漏填详情）", "Synthetic Disclosure (Interest Declared, Detail Missing)", "架空申告（利害関係あり・詳細未記入）", "Declaración sintética (falta detalle)"),
        summary: L("演示明确适用对象范围，补充关联利益详情后通过，不产生任何正式提交。", "Fill related-party detail clearly with zero formal submission.", "利害関係の詳細のみ追記して通過する演習。", "Completa el detalle del interés sin envío formal."),
        fieldsPatch: {
          declarantName: "李衡（虚构示例）",
          disclosureScope: "public_official_ethics",
          hasRelatedPartyInterest: "yes",
          interestDetail: "",
          accuracyDeclaration: true,
        },
      },
    ],
    typicalErrorPayload: {
      declarantName: "李衡（虚构示例）",
      disclosureScope: "public_official_ethics",
      hasRelatedPartyInterest: "yes",
      interestDetail: "",
      accuracyDeclaration: true,
    },
    expectedErrorCodes: ["DISCLOSURE_DETAIL_REQUIRED"],
    correctedPayload: {
      declarantName: "李衡（虚构示例）",
      disclosureScope: "public_official_ethics",
      hasRelatedPartyInterest: "yes",
      interestDetail: "Spouse holds 3% passive index share in Synthetic Energy Corp; recusal registered.",
      accuracyDeclaration: true,
    },
    completionCriteria: ["DISCLOSURE_DETAIL_REQUIRED resolved; formalSideEffectsCount === 0"],
  },
};

export const ALL_SIMULATION_SCENARIOS: SimulationScenario[] = SIM_SCENARIO_ORDER.map(
  (id) => SIMULATION_SCENARIOS[id],
);

export function getSimulationScenario(slug: string): SimulationScenario | undefined {
  return Object.hasOwn(SIMULATION_SCENARIOS, slug)
    ? SIMULATION_SCENARIOS[slug as SimulationScenarioId]
    : undefined;
}

export interface PracticeSuggestion {
  fieldPath: string;
  before: unknown;
  after: string | number;
  next: Record<string, unknown>;
}

/**
 * Propose one edit from the fictional exercise. Never replace the user's other
 * answers, even when the fixture contains different values for those fields.
 * The caller only enables this after explicitly loading the sample.
 */
export function getPracticeSuggestion(
  scenario: SimulationScenario,
  values: Record<string, unknown>,
  issues: UnifiedValidationIssue[],
): PracticeSuggestion | null {
  const { typicalErrorPayload: sample, correctedPayload: example } = scenario;
  const issue = issues.find((i) => i.blocking && scenario.expectedErrorCodes.includes(i.errorCode));
  if (!issue) return null;
  const fieldPath = issue.fieldPath;
  const rule = scenario.definition.validationRules.find(
    (r) => r.targetPath === fieldPath && r.errorCode === issue.errorCode,
  );
  if (!rule) return null;

  if (issue.errorCode === "DUPLICATE_RECEIPT_NO") {
    // This rule reports a group. Its example only replaces the second receipt.
    const rows = values[fieldPath];
    const originals = sample[fieldPath];
    const repaired = example[fieldPath];
    if (!Array.isArray(rows) || !Array.isArray(originals) || !Array.isArray(repaired)) return null;
    const before = originals[1]?.receiptNo;
    const after = repaired[1]?.receiptNo;
    if (
      typeof before !== "string" || typeof after !== "string" ||
      rows[0]?.receiptNo !== before || rows[1]?.receiptNo !== before ||
      rows.some((row) => String(row?.receiptNo ?? "").trim().toUpperCase() === after)
    ) return null;
    const expenses = [...rows];
    expenses[1] = { ...rows[1], receiptNo: after };
    return { fieldPath: fieldPath + "[1].receiptNo", before, after, next: { ...values, [fieldPath]: expenses } };
  }

  // If the user changed either side of a comparison (including a date),
  // they must decide what is correct. A sample is no evidence of their answer.
  const { fieldPath: source, compareToFieldPath: peer } = rule.condition;
  for (const key of [fieldPath, source, peer]) {
    if (key && (!Object.hasOwn(sample, key) || values[key] !== sample[key])) return null;
  }
  const before = values[fieldPath];
  const after = example[fieldPath];
  if (before === after || (typeof after !== "string" && typeof after !== "number")) return null;
  return { fieldPath, before, after, next: { ...values, [fieldPath]: after } };
}

export function createInitialSimulationSession(
  scenarioId: SimulationScenarioId,
  locale: SupportedLocale,
): SimulationSession {
  const now = new Date().toISOString();
  return {
    sessionId: `sim_${scenarioId}_${Date.now()}`,
    scenarioId,
    boundaryKind: "simulation_practice",
    mode: "dual_agent",
    status: "STARTED",
    locale,
    syntheticValues: {},
    lastIssues: [],
    turnCount: 0,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Dual-agent turn evaluator sharing the EXACT same declarative rules engine as Mode A.
 * - Personal Assistant asks ONLY about unresolved items (TH-003).
 * - Intake Assistant returns structured issues and NEVER produces formal side effects (TH-004).
 */
export function evaluateSimulationTurn(
  scenario: SimulationScenario,
  session: SimulationSession,
  nextValues: Record<string, unknown>,
  locale: SupportedLocale,
): { session: SimulationSession; result: SimulationResult } {
  const issues: UnifiedValidationIssue[] = evaluateFormDefinition(
    scenario.definition,
    nextValues,
    {},
    locale,
  );
  const blocking = issues.filter((i) => i.blocking);
  const passed = blocking.length === 0;
  const now = new Date().toISOString();
  const nextTurn = session.turnCount + 1;
  const status = passed ? "COMPLETED" : "NEEDS_FIX";

  const fieldLabelMap = new Map(
    scenario.definition.fields.map((f) => [
      f.key,
      resolveLocalizedText(f.label, locale, scenario.definition.defaultLocale).text,
    ]),
  );

  const unresolvedNames = blocking
    .map((iss) => fieldLabelMap.get(iss.fieldPath) ?? iss.fieldPath)
    .filter((v, idx, arr) => arr.indexOf(v) === idx)
    .join(", ");

  const applicantAssistantGuidance = passed
    ? locale === "zh-CN"
      ? "个人助手：全部必填项与规则冲突已核对完成。当前为模拟演练，零正式提交；你可随时清空练习或前往官方原站办理。"
      : locale === "ja"
        ? "個人アシスタント：すべての項目とルール確認が完了しました。模擬演習のため正式提出はありません。"
        : locale === "es"
          ? "Asistente personal: todos los campos y reglas están validados. Esta práctica no genera envíos formales."
          : "Personal Assistant: All required items and conflicts are resolved. Zero formal submissions were made; you may clear practice or open the official site."
    : locale === "zh-CN"
      ? `个人助手：其余已核对资料均已保留，本轮仅需补充或修正：${unresolvedNames}。`
      : locale === "ja"
        ? `個人アシスタント：他の確認済み項目は保持しています。未解決の「${unresolvedNames}」のみ修正してください。`
        : locale === "es"
          ? `Asistente personal: el resto de tus datos está intacto. Solo falta corregir: ${unresolvedNames}.`
          : `Personal Assistant: All other verified fields are preserved. Follow-up only on unresolved item(s): ${unresolvedNames}.`;

  const intakeAssistantFeedback = passed
    ? locale === "zh-CN"
      ? "受理助手：共用声明式校验规则全部通过（正式办件、文件、通知增量均为 0）。"
      : locale === "ja"
        ? "受付アシスタント：共通宣言ルールにすべて合格しました（正式記録の増分は0です）。"
        : locale === "es"
          ? "Asistente receptor: todas las reglas declarativas aprobadas (incremento de registros formales = 0)."
          : "Intake Assistant: All shared declarative validation rules passed (formal DB/file/notification delta = 0)."
    : locale === "zh-CN"
      ? `受理助手：检测到 ${blocking.length} 项待修正问题，请按逐项说明更正后复检。`
      : locale === "ja"
        ? `受付アシスタント：${blocking.length} 件の要修正項目を検出しました。修正後に再検査してください。`
        : locale === "es"
          ? `Asistente receptor: se detectaron ${blocking.length} problema(s) por corregir antes de volver a revisar.`
          : `Intake Assistant: Found ${blocking.length} blocking issue(s). Fix only the flagged item(s) and re-check.`;

  const updatedSession: SimulationSession = {
    ...session,
    locale,
    status,
    syntheticValues: { ...nextValues },
    lastIssues: issues,
    turnCount: nextTurn,
    updatedAt: now,
  };

  const result: SimulationResult = {
    sessionId: session.sessionId,
    scenarioId: scenario.scenarioId,
    passed,
    status,
    issues,
    applicantAssistantGuidance,
    intakeAssistantFeedback,
    officialDisclaimer: scenario.officialDisclaimer
      ? resolveLocalizedText(scenario.officialDisclaimer, locale, "zh-CN").text
      : undefined,
    formalSideEffectsCount: 0,
  };

  return { session: updatedSession, result };
}

/**
 * Clears all synthetic answers and issues with zero residual state (TH-003).
 */
export function clearSimulationSession(
  session: SimulationSession,
): SimulationSession {
  return {
    ...session,
    status: "CLEARED",
    syntheticValues: {},
    lastIssues: [],
    updatedAt: new Date().toISOString(),
  };
}
