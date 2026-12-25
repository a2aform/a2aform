/**
 * Complete deterministic simulation definitions & dual-agent runner for all 13
 * required scenarios (TH-002..TH-005), strictly isolated with zero formal side effects.
 */
import {
  AppError,
  SIMULATION_SCENARIO_IDS,
  type FormDefinitionSpec,
  type Locale,
  type SimulationMode,
  type SimulationResult,
  type SimulationScenario,
  type SimulationScenarioId,
  type SimulationSession,
  type UnifiedValidationIssue,
} from "../../../packages/contracts/src/index.ts";
import { evaluateFormDefinition } from "./rules-engine.ts";

export interface ExtendedSimulationScenario extends SimulationScenario {
  readonly partialFixPayload: Record<string, unknown>;
  readonly expectedRemainingErrorCodesAfterPartialFix: readonly string[];
  readonly disclosureScopeNote?: string;
}

function makeDef(
  slug: string,
  title: Record<Locale, string>,
  jurisdiction: string,
  category: string,
  fields: FormDefinitionSpec["fields"],
  validationRules: FormDefinitionSpec["validationRules"] = [],
  visibilityRules: FormDefinitionSpec["visibilityRules"] = [],
): FormDefinitionSpec {
  return {
    schemaVersion: "1.0.0",
    slug,
    title,
    jurisdiction,
    category,
    applicableYear: 2026,
    sourceLocale: "zh-CN",
    supportedLocales: ["zh-CN", "en", "ja", "es"],
    defaultLocale: "zh-CN",
    sections: [{ sectionId: "main", title, fieldKeys: fields.map((f) => f.key) }],
    fields,
    visibilityRules,
    requirementRules: [],
    validationRules,
    attachmentRequirements: [],
  };
}

export const ALL_13_SIMULATION_SCENARIOS: readonly ExtendedSimulationScenario[] = [
  {
    scenarioId: "us-ds160",
    boundaryKind: "simulation_practice",
    title: { "zh-CN": "美国 DS-160 填报演练", en: "DS-160 Practice", ja: "DS-160 記入練習", es: "Práctica DS-160" },
    jurisdiction: "US",
    category: "visa",
    publicAffairsPracticeOnly: true,
    officialDisclaimer: {
      "zh-CN": "非美国国务院官方入口，仅限虚构数据练习，请前往原站正式提交。",
      en: "Unofficial practice only; submit directly on the official U.S. Department of State website.",
      ja: "非公式の練習専用です。公式サイトで申請してください。",
      es: "Solo práctica no oficial; envíe la solicitud en el sitio oficial.",
    },
    sourceUrl: "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/forms/ds-160-online-nonimmigrant-visa-application.html",
    definition: makeDef(
      "us-ds160",
      { "zh-CN": "美国 DS-160 填报演练", en: "DS-160 Practice", ja: "DS-160 記入練習", es: "Práctica DS-160" },
      "US",
      "visa",
      [
        { key: "itineraryDate", type: "date", label: { "zh-CN": "行程出发日", en: "Itinerary Departure", ja: "出発日", es: "Fecha de salida" }, required: true },
        { key: "calendarDate", type: "date", label: { "zh-CN": "日程表日期", en: "Schedule Date", ja: "予定日", es: "Fecha del calendario" }, required: true },
        { key: "usContactName", type: "personName", label: { "zh-CN": "在美联系人", en: "U.S. Contact", ja: "米国連絡先", es: "Contacto en EE. UU." }, required: true },
      ],
      [
        {
          ruleId: "ds160-date-match",
          errorCode: "DATE_CONFLICT",
          targetPath: "itineraryDate",
          condition: { op: "compare", fieldPath: "itineraryDate", compareToFieldPath: "calendarDate", compareOp: "eq" },
          messageKey: "sim.ds160.dateConflict",
        },
      ],
    ),
    syntheticMaterials: [
      { materialId: "mat-ds160-1", label: { "zh-CN": "虚构行程单", en: "Synthetic Itinerary" }, summary: { "zh-CN": "2026-06-12 vs 2026-06-21" }, fieldsPatch: { itineraryDate: "2026-06-12", calendarDate: "2026-06-21" } },
    ],
    typicalErrorPayload: { itineraryDate: "2026-06-12", calendarDate: "2026-06-21", usContactName: "" },
    expectedErrorCodes: ["MISSING_REQUIRED_FIELD", "DATE_CONFLICT"],
    partialFixPayload: { itineraryDate: "2026-06-12", calendarDate: "2026-06-21", usContactName: "Alex Rivera (Synthetic)" },
    expectedRemainingErrorCodesAfterPartialFix: ["DATE_CONFLICT"],
    correctedPayload: { itineraryDate: "2026-06-21", calendarDate: "2026-06-21", usContactName: "Alex Rivera (Synthetic)" },
    completionCriteria: ["itineraryDate equals calendarDate", "usContactName present", "zero formal side effects"],
  },
  {
    scenarioId: "us-1040",
    boundaryKind: "simulation_practice",
    title: { "zh-CN": "Form 1040 材料整理", en: "Form 1040 Checklist", ja: "Form 1040 整理", es: "Lista Form 1040" },
    jurisdiction: "US",
    category: "tax",
    publicAffairsPracticeOnly: true,
    officialDisclaimer: {
      "zh-CN": "非美国国税局官方申报入口，不估算税额，仅做资料核对练习。",
      en: "Unofficial IRS Form 1040 preparation practice only.",
    },
    sourceUrl: "https://www.irs.gov/forms-pubs/about-form-1040",
    definition: makeDef(
      "us-1040",
      { "zh-CN": "Form 1040 材料整理", en: "Form 1040 Checklist", ja: "Form 1040 整理", es: "Lista Form 1040" },
      "US",
      "tax",
      [
        { key: "taxYear", type: "integer", label: { "zh-CN": "申报年度", en: "Tax Year", ja: "申告年度", es: "Año fiscal" }, required: true },
        { key: "w2Year", type: "integer", label: { "zh-CN": "工资单年度", en: "W-2 Year", ja: "給与明細年度", es: "Año del W-2" }, required: true },
        { key: "filingStatus", type: "select", label: { "zh-CN": "申报身份", en: "Filing Status", ja: "申告区分", es: "Estado civil fiscal" }, required: true },
      ],
      [
        {
          ruleId: "1040-year-match",
          errorCode: "TAX_YEAR_MISMATCH",
          targetPath: "w2Year",
          condition: { op: "compare", fieldPath: "w2Year", compareToFieldPath: "taxYear", compareOp: "eq" },
          messageKey: "sim.1040.yearMismatch",
        },
      ],
    ),
    syntheticMaterials: [
      { materialId: "mat-1040-1", label: { "zh-CN": "虚构 W-2 工资单", en: "Synthetic W-2" }, summary: { "zh-CN": "2024 vs 2025" }, fieldsPatch: { taxYear: 2025, w2Year: 2024 } },
    ],
    typicalErrorPayload: { taxYear: 2025, w2Year: 2024, filingStatus: "" },
    expectedErrorCodes: ["MISSING_REQUIRED_FIELD", "TAX_YEAR_MISMATCH"],
    partialFixPayload: { taxYear: 2025, w2Year: 2024, filingStatus: "single" },
    expectedRemainingErrorCodesAfterPartialFix: ["TAX_YEAR_MISMATCH"],
    correctedPayload: { taxYear: 2025, w2Year: 2025, filingStatus: "single" },
    completionCriteria: ["w2Year equals taxYear", "filingStatus set"],
  },
  {
    scenarioId: "cn-civil-loan",
    boundaryKind: "simulation_practice",
    title: { "zh-CN": "民事起诉状 · 民间借贷", en: "Civil Complaint Practice (Private Loan)", ja: "民事訴状練習", es: "Práctica de demanda civil" },
    jurisdiction: "CN",
    category: "court",
    publicAffairsPracticeOnly: true,
    officialDisclaimer: {
      "zh-CN": "非法院立案系统，不替代法律意见，仅用于整理借款事实与证据清单。",
      en: "Unofficial court checklist practice only; not legal advice.",
    },
    sourceUrl: "https://zxfw.court.gov.cn/zxfw-statics/qsz/mjjdjf.pdf",
    definition: makeDef(
      "cn-civil-loan",
      { "zh-CN": "民事起诉状 · 民间借贷", en: "Civil Complaint Practice", ja: "民事訴状練習", es: "Práctica demanda civil" },
      "CN",
      "court",
      [
        { key: "plaintiffName", type: "personName", label: { "zh-CN": "原告姓名", en: "Plaintiff", ja: "原告", es: "Demandante" }, required: true },
        { key: "claimedTransfers", type: "integer", label: { "zh-CN": "主张转账笔数", en: "Claimed Transfers", ja: "主張送金件数", es: "Transferencias reclamadas" }, required: true },
        { key: "evidencedTransfers", type: "integer", label: { "zh-CN": "已核对证据笔数", en: "Evidenced Transfers", ja: "証拠確認件数", es: "Transferencias con prueba" }, required: true },
      ],
      [
        {
          ruleId: "loan-evidence-count",
          errorCode: "EVIDENCE_COUNT_MISMATCH",
          targetPath: "evidencedTransfers",
          condition: { op: "compare", fieldPath: "evidencedTransfers", compareToFieldPath: "claimedTransfers", compareOp: "eq" },
          messageKey: "sim.loan.evidenceMismatch",
        },
      ],
    ),
    syntheticMaterials: [
      { materialId: "mat-loan-1", label: { "zh-CN": "虚构转账清单", en: "Synthetic Transfer Log" }, summary: { "zh-CN": "2 claimed, 1 evidenced" }, fieldsPatch: { claimedTransfers: 2, evidencedTransfers: 1 } },
    ],
    typicalErrorPayload: { plaintiffName: "", claimedTransfers: 2, evidencedTransfers: 1 },
    expectedErrorCodes: ["MISSING_REQUIRED_FIELD", "EVIDENCE_COUNT_MISMATCH"],
    partialFixPayload: { plaintiffName: "林夏（虚构）", claimedTransfers: 2, evidencedTransfers: 1 },
    expectedRemainingErrorCodesAfterPartialFix: ["EVIDENCE_COUNT_MISMATCH"],
    correctedPayload: { plaintiffName: "林夏（虚构）", claimedTransfers: 2, evidencedTransfers: 2 },
    completionCriteria: ["evidencedTransfers equals claimedTransfers", "plaintiffName provided"],
  },
  {
    scenarioId: "onboarding",
    boundaryKind: "simulation_practice",
    title: { "zh-CN": "新员工入职", en: "Employee Onboarding", ja: "入社手続き", es: "Incorporación de personal" },
    jurisdiction: "GLOBAL",
    category: "hr",
    publicAffairsPracticeOnly: false,
    definition: makeDef(
      "onboarding",
      { "zh-CN": "新员工入职", en: "Employee Onboarding", ja: "入社手続き", es: "Incorporación de personal" },
      "GLOBAL",
      "hr",
      [
        { key: "startDate", type: "date", label: { "zh-CN": "入职日期", en: "Start Date", ja: "入社日", es: "Fecha de inicio" }, required: true },
        { key: "workMode", type: "select", label: { "zh-CN": "办公方式", en: "Work Mode", ja: "勤務形態", es: "Modalidad" }, required: true },
        { key: "pickupMethod", type: "select", label: { "zh-CN": "设备领取方式", en: "Device Pickup", ja: "機器受取方法", es: "Entrega de equipo" }, required: true },
        { key: "shippingAddress", type: "address", label: { "zh-CN": "收货地址", en: "Shipping Address", ja: "配送先住所", es: "Dirección de envío" }, required: true },
      ],
      [],
      [
        {
          ruleId: "show-shipping-for-mail",
          targetPath: "shippingAddress",
          condition: { op: "equals", fieldPath: "pickupMethod", value: "mail" },
        },
      ],
    ),
    syntheticMaterials: [
      { materialId: "mat-onboard-1", label: { "zh-CN": "虚构录用通知", en: "Synthetic Offer" }, summary: { "zh-CN": "remote work, missing pickupMethod" }, fieldsPatch: { startDate: "2026-07-01", workMode: "remote" } },
    ],
    typicalErrorPayload: { startDate: "", workMode: "remote", pickupMethod: "" },
    expectedErrorCodes: ["MISSING_REQUIRED_FIELD"],
    partialFixPayload: { startDate: "2026-07-01", workMode: "remote", pickupMethod: "" },
    expectedRemainingErrorCodesAfterPartialFix: ["MISSING_REQUIRED_FIELD"],
    correctedPayload: { startDate: "2026-07-01", workMode: "remote", pickupMethod: "onsite" },
    completionCriteria: ["pickupMethod chosen onsite", "shippingAddress hidden and excluded"],
  },
  {
    scenarioId: "supplier",
    boundaryKind: "simulation_practice",
    title: { "zh-CN": "供应商准入", en: "Supplier Onboarding", ja: "取引先登録", es: "Registro de proveedores" },
    jurisdiction: "GLOBAL",
    category: "procurement",
    publicAffairsPracticeOnly: false,
    definition: makeDef(
      "supplier",
      { "zh-CN": "供应商准入", en: "Supplier Onboarding", ja: "取引先登録", es: "Registro de proveedores" },
      "GLOBAL",
      "procurement",
      [
        { key: "companyName", type: "text", label: { "zh-CN": "企业名称", en: "Company Name", ja: "企業名", es: "Empresa" }, required: true },
        { key: "contactName", type: "personName", label: { "zh-CN": "业务联系人", en: "Contact", ja: "担当者", es: "Contacto" }, required: true },
        { key: "licenseHolderName", type: "text", label: { "zh-CN": "资质主体名称", en: "License Holder", ja: "資格名義", es: "Titular de licencia" }, required: true },
      ],
      [
        {
          ruleId: "supplier-entity-match",
          errorCode: "ENTITY_MISMATCH",
          targetPath: "licenseHolderName",
          condition: { op: "compare", fieldPath: "licenseHolderName", compareToFieldPath: "companyName", compareOp: "eq" },
          messageKey: "sim.supplier.entityMismatch",
        },
      ],
    ),
    syntheticMaterials: [
      { materialId: "mat-sup-1", label: { "zh-CN": "虚构营业执照", en: "Synthetic License" }, summary: { "zh-CN": "蓝禾科技 vs 白桦贸易" }, fieldsPatch: { companyName: "蓝禾科技", licenseHolderName: "白桦贸易" } },
    ],
    typicalErrorPayload: { companyName: "蓝禾科技", contactName: "", licenseHolderName: "白桦贸易" },
    expectedErrorCodes: ["MISSING_REQUIRED_FIELD", "ENTITY_MISMATCH"],
    partialFixPayload: { companyName: "蓝禾科技", contactName: "周晴（虚构）", licenseHolderName: "白桦贸易" },
    expectedRemainingErrorCodesAfterPartialFix: ["ENTITY_MISMATCH"],
    correctedPayload: { companyName: "蓝禾科技", contactName: "周晴（虚构）", licenseHolderName: "蓝禾科技" },
    completionCriteria: ["licenseHolderName matches companyName"],
  },
  {
    scenarioId: "relocation",
    boundaryKind: "simulation_practice",
    title: { "zh-CN": "安家补贴申请", en: "Relocation Allowance", ja: "転居手当", es: "Ayuda por traslado" },
    jurisdiction: "GLOBAL",
    category: "hr",
    publicAffairsPracticeOnly: false,
    definition: makeDef(
      "relocation",
      { "zh-CN": "安家补贴申请", en: "Relocation Allowance", ja: "転居手当", es: "Ayuda por traslado" },
      "GLOBAL",
      "hr",
      [
        { key: "leaseNo", type: "identifier", label: { "zh-CN": "租约编号", en: "Lease No", ja: "契約番号", es: "N.º de contrato" }, required: true },
        { key: "proofLeaseNo", type: "identifier", label: { "zh-CN": "签署证明合同号", en: "Proof Lease No", ja: "署名証明番号", es: "N.º de prueba" }, required: true },
        { key: "address", type: "address", label: { "zh-CN": "租房地址", en: "Address", ja: "住所", es: "Dirección" }, required: true },
      ],
      [
        {
          ruleId: "reloc-lease-match",
          errorCode: "LEASE_NO_MISMATCH",
          targetPath: "proofLeaseNo",
          condition: { op: "compare", fieldPath: "proofLeaseNo", compareToFieldPath: "leaseNo", compareOp: "eq" },
          messageKey: "issue.LEASE_NO_MISMATCH",
        },
      ],
    ),
    syntheticMaterials: [
      { materialId: "mat-reloc-1", label: { "zh-CN": "虚构租约与证明", en: "Synthetic Lease" }, summary: { "zh-CN": "ZL-2846 vs ZL-1730" }, fieldsPatch: { leaseNo: "ZL-2846", proofLeaseNo: "ZL-1730" } },
    ],
    typicalErrorPayload: { leaseNo: "ZL-2846", proofLeaseNo: "ZL-1730", address: "" },
    expectedErrorCodes: ["MISSING_REQUIRED_FIELD", "LEASE_NO_MISMATCH"],
    partialFixPayload: { leaseNo: "ZL-2846", proofLeaseNo: "ZL-1730", address: "青屿市松月路18号302室" },
    expectedRemainingErrorCodesAfterPartialFix: ["LEASE_NO_MISMATCH"],
    correctedPayload: { leaseNo: "ZL-2846", proofLeaseNo: "ZL-2846", address: "青屿市松月路18号302室" },
    completionCriteria: ["proofLeaseNo matches leaseNo"],
  },
  {
    scenarioId: "event",
    boundaryKind: "simulation_practice",
    title: { "zh-CN": "活动报名", en: "Event Registration", ja: "イベント参加登録", es: "Inscripción a eventos" },
    jurisdiction: "GLOBAL",
    category: "community",
    publicAffairsPracticeOnly: false,
    definition: makeDef(
      "event",
      { "zh-CN": "活动报名", en: "Event Registration", ja: "イベント参加登録", es: "Inscripción a eventos" },
      "GLOBAL",
      "community",
      [
        { key: "sessionSlot", type: "select", label: { "zh-CN": "场次", en: "Session", ja: "回", es: "Sesión" }, required: true },
        { key: "attendanceMode", type: "select", label: { "zh-CN": "参加方式", en: "Attendance", ja: "参加形式", es: "Asistencia" }, required: true },
        { key: "guestCount", type: "integer", label: { "zh-CN": "随行人数", en: "Guest Count", ja: "同伴人数", es: "Acompañantes" }, required: true },
      ],
      [],
      [
        { ruleId: "show-guests-offline", targetPath: "guestCount", condition: { op: "equals", fieldPath: "attendanceMode", value: "in_person" } },
      ],
    ),
    syntheticMaterials: [
      { materialId: "mat-evt-1", label: { "zh-CN": "虚构报名信息", en: "Synthetic Registration" }, summary: { "zh-CN": "in_person missing guestCount" }, fieldsPatch: { attendanceMode: "in_person" } },
    ],
    typicalErrorPayload: { sessionSlot: "", attendanceMode: "in_person", guestCount: null },
    expectedErrorCodes: ["MISSING_REQUIRED_FIELD"],
    partialFixPayload: { sessionSlot: "saturday-am", attendanceMode: "in_person", guestCount: null },
    expectedRemainingErrorCodesAfterPartialFix: ["MISSING_REQUIRED_FIELD"],
    correctedPayload: { sessionSlot: "saturday-am", attendanceMode: "in_person", guestCount: 1 },
    completionCriteria: ["in_person session preserved with guestCount=1"],
  },
  {
    scenarioId: "travel-expense",
    boundaryKind: "simulation_practice",
    title: { "zh-CN": "差旅报销", en: "Travel Expenses", ja: "出張費精算", es: "Gastos de viaje" },
    jurisdiction: "GLOBAL",
    category: "finance",
    publicAffairsPracticeOnly: false,
    definition: makeDef(
      "travel-expense",
      { "zh-CN": "差旅报销", en: "Travel Expenses", ja: "出張費精算", es: "Gastos de viaje" },
      "GLOBAL",
      "finance",
      [
        { key: "tripTitle", type: "text", label: { "zh-CN": "行程说明", en: "Trip Title", ja: "出張名", es: "Viaje" }, required: true },
        { key: "invoiceA", type: "identifier", label: { "zh-CN": "明细一票据号", en: "Invoice A", ja: "領収書A", es: "Factura A" }, required: true },
        { key: "invoiceB", type: "identifier", label: { "zh-CN": "明细二票据号", en: "Invoice B", ja: "領収書B", es: "Factura B" }, required: true },
      ],
      [
        {
          ruleId: "no-duplicate-invoice",
          errorCode: "DUPLICATE_INVOICE",
          targetPath: "invoiceB",
          condition: { op: "compare", fieldPath: "invoiceB", compareToFieldPath: "invoiceA", compareOp: "neq" },
          messageKey: "sim.travel.duplicateInvoice",
        },
      ],
    ),
    syntheticMaterials: [
      { materialId: "mat-trv-1", label: { "zh-CN": "虚构差旅票据", en: "Synthetic Invoices" }, summary: { "zh-CN": "INV-9001 duplicated" }, fieldsPatch: { invoiceA: "INV-9001", invoiceB: "INV-9001" } },
    ],
    typicalErrorPayload: { tripTitle: "", invoiceA: "INV-9001", invoiceB: "INV-9001" },
    expectedErrorCodes: ["MISSING_REQUIRED_FIELD", "DUPLICATE_INVOICE"],
    partialFixPayload: { tripTitle: "杭州技术交流（虚构）", invoiceA: "INV-9001", invoiceB: "INV-9001" },
    expectedRemainingErrorCodesAfterPartialFix: ["DUPLICATE_INVOICE"],
    correctedPayload: { tripTitle: "杭州技术交流（虚构）", invoiceA: "INV-9001", invoiceB: "INV-9002" },
    completionCriteria: ["invoiceB distinct from invoiceA"],
  },
  {
    scenarioId: "leave",
    boundaryKind: "simulation_practice",
    title: { "zh-CN": "请假申请", en: "Leave Request", ja: "休暇申請", es: "Solicitud de permiso" },
    jurisdiction: "GLOBAL",
    category: "hr",
    publicAffairsPracticeOnly: false,
    definition: makeDef(
      "leave",
      { "zh-CN": "请假申请", en: "Leave Request", ja: "休暇申請", es: "Solicitud de permiso" },
      "GLOBAL",
      "hr",
      [
        { key: "leaveType", type: "select", label: { "zh-CN": "请假类型", en: "Leave Type", ja: "休暇種別", es: "Tipo" }, required: true },
        { key: "startDate", type: "date", label: { "zh-CN": "开始日期", en: "Start Date", ja: "開始日", es: "Inicio" }, required: true },
        { key: "endDate", type: "date", label: { "zh-CN": "结束日期", en: "End Date", ja: "終了日", es: "Fin" }, required: true },
      ],
      [
        {
          ruleId: "leave-date-order",
          errorCode: "INVALID_RANGE",
          targetPath: "endDate",
          condition: { op: "dateRange", fieldPath: "startDate", compareToFieldPath: "endDate" },
          messageKey: "issue.INVALID_RANGE",
        },
      ],
    ),
    syntheticMaterials: [
      { materialId: "mat-leave-1", label: { "zh-CN": "虚构请假安排", en: "Synthetic Leave" }, summary: { "zh-CN": "2026-07-08 to 2026-07-06" }, fieldsPatch: { startDate: "2026-07-08", endDate: "2026-07-06" } },
    ],
    typicalErrorPayload: { leaveType: "", startDate: "2026-07-08", endDate: "2026-07-06" },
    expectedErrorCodes: ["MISSING_REQUIRED_FIELD", "INVALID_RANGE"],
    partialFixPayload: { leaveType: "annual", startDate: "2026-07-08", endDate: "2026-07-06" },
    expectedRemainingErrorCodesAfterPartialFix: ["INVALID_RANGE"],
    correctedPayload: { leaveType: "annual", startDate: "2026-07-06", endDate: "2026-07-08" },
    completionCriteria: ["startDate <= endDate"],
  },
  {
    scenarioId: "device",
    boundaryKind: "simulation_practice",
    title: { "zh-CN": "设备领用", en: "Equipment Request", ja: "備品申請", es: "Solicitud de equipo" },
    jurisdiction: "GLOBAL",
    category: "hr",
    publicAffairsPracticeOnly: false,
    definition: makeDef(
      "device",
      { "zh-CN": "设备领用", en: "Equipment Request", ja: "備品申請", es: "Solicitud de equipo" },
      "GLOBAL",
      "hr",
      [
        { key: "deviceModel", type: "text", label: { "zh-CN": "设备名称", en: "Device", ja: "機器名", es: "Equipo" }, required: true },
        { key: "usageKind", type: "select", label: { "zh-CN": "领用方式", en: "Usage Kind", ja: "利用区分", es: "Uso" }, required: true },
        { key: "returnDate", type: "date", label: { "zh-CN": "归还安排", en: "Return Date", ja: "返却予定日", es: "Fecha de devolución" }, required: true },
      ],
      [],
      [
        { ruleId: "return-required-temp", targetPath: "returnDate", condition: { op: "equals", fieldPath: "usageKind", value: "temporary_loan" } },
      ],
    ),
    syntheticMaterials: [
      { materialId: "mat-dev-1", label: { "zh-CN": "虚构借用单", en: "Synthetic Loan" }, summary: { "zh-CN": "temporary_loan without returnDate" }, fieldsPatch: { usageKind: "temporary_loan" } },
    ],
    typicalErrorPayload: { deviceModel: "", usageKind: "temporary_loan", returnDate: "" },
    expectedErrorCodes: ["MISSING_REQUIRED_FIELD"],
    partialFixPayload: { deviceModel: "Test Laptop 14", usageKind: "temporary_loan", returnDate: "" },
    expectedRemainingErrorCodesAfterPartialFix: ["MISSING_REQUIRED_FIELD"],
    correctedPayload: { deviceModel: "Test Laptop 14", usageKind: "temporary_loan", returnDate: "2026-08-15" },
    completionCriteria: ["temporary_loan retained with returnDate"],
  },
  {
    scenarioId: "club",
    boundaryKind: "simulation_practice",
    title: { "zh-CN": "学生社团招新", en: "Student Club Sign-up", ja: "サークル入会", es: "Inscripción a club" },
    jurisdiction: "GLOBAL",
    category: "education",
    publicAffairsPracticeOnly: false,
    definition: makeDef(
      "club",
      { "zh-CN": "学生社团招新", en: "Student Club Sign-up", ja: "サークル入会", es: "Inscripción a club" },
      "GLOBAL",
      "education",
      [
        { key: "interestTeam", type: "select", label: { "zh-CN": "意向小组", en: "Interest Group", ja: "希望班", es: "Grupo" }, required: true },
        { key: "availableSlot", type: "select", label: { "zh-CN": "可用时间", en: "Available Slot", ja: "空き時間", es: "Disponibilidad" }, required: true },
        { key: "interviewSlot", type: "select", label: { "zh-CN": "面试时段", en: "Interview Slot", ja: "面接枠", es: "Entrevista" }, required: true },
      ],
      [
        {
          ruleId: "club-slot-match",
          errorCode: "SCHEDULE_CONFLICT",
          targetPath: "interviewSlot",
          condition: { op: "compare", fieldPath: "interviewSlot", compareToFieldPath: "availableSlot", compareOp: "eq" },
          messageKey: "sim.club.scheduleConflict",
        },
      ],
    ),
    syntheticMaterials: [
      { materialId: "mat-club-1", label: { "zh-CN": "虚构课表", en: "Synthetic Schedule" }, summary: { "zh-CN": "fri-pm vs mon-am" }, fieldsPatch: { availableSlot: "fri-pm", interviewSlot: "mon-am" } },
    ],
    typicalErrorPayload: { interestTeam: "", availableSlot: "fri-pm", interviewSlot: "mon-am" },
    expectedErrorCodes: ["MISSING_REQUIRED_FIELD", "SCHEDULE_CONFLICT"],
    partialFixPayload: { interestTeam: "robotics", availableSlot: "fri-pm", interviewSlot: "mon-am" },
    expectedRemainingErrorCodesAfterPartialFix: ["SCHEDULE_CONFLICT"],
    correctedPayload: { interestTeam: "robotics", availableSlot: "fri-pm", interviewSlot: "fri-pm" },
    completionCriteria: ["interviewSlot aligns with availableSlot"],
  },
  {
    scenarioId: "volunteer",
    boundaryKind: "simulation_practice",
    title: { "zh-CN": "志愿者登记", en: "Volunteer Registration", ja: "ボランティア登録", es: "Registro de voluntariado" },
    jurisdiction: "GLOBAL",
    category: "community",
    publicAffairsPracticeOnly: false,
    definition: makeDef(
      "volunteer",
      { "zh-CN": "志愿者登记", en: "Volunteer Registration", ja: "ボランティア登録", es: "Registro de voluntariado" },
      "GLOBAL",
      "community",
      [
        { key: "serviceTrack", type: "select", label: { "zh-CN": "服务方向", en: "Service Track", ja: "活動分野", es: "Área" }, required: true },
        { key: "serviceSlot", type: "select", label: { "zh-CN": "服务时段", en: "Service Slot", ja: "活動枠", es: "Turno" }, required: true },
        { key: "trainingSlot", type: "select", label: { "zh-CN": "培训时段", en: "Training Slot", ja: "研修枠", es: "Capacitación" }, required: true },
      ],
      [
        {
          ruleId: "vol-no-overlap",
          errorCode: "SLOT_OVERLAP",
          targetPath: "trainingSlot",
          condition: { op: "compare", fieldPath: "trainingSlot", compareToFieldPath: "serviceSlot", compareOp: "neq" },
          messageKey: "sim.volunteer.slotOverlap",
        },
      ],
    ),
    syntheticMaterials: [
      { materialId: "mat-vol-1", label: { "zh-CN": "虚构排班", en: "Synthetic Shifts" }, summary: { "zh-CN": "sat-am overlaps sat-am" }, fieldsPatch: { serviceSlot: "sat-am", trainingSlot: "sat-am" } },
    ],
    typicalErrorPayload: { serviceTrack: "", serviceSlot: "sat-am", trainingSlot: "sat-am" },
    expectedErrorCodes: ["MISSING_REQUIRED_FIELD", "SLOT_OVERLAP"],
    partialFixPayload: { serviceTrack: "library-guide", serviceSlot: "sat-am", trainingSlot: "sat-am" },
    expectedRemainingErrorCodesAfterPartialFix: ["SLOT_OVERLAP"],
    correctedPayload: { serviceTrack: "library-guide", serviceSlot: "sat-am", trainingSlot: "sun-pm" },
    completionCriteria: ["trainingSlot does not overlap serviceSlot"],
  },
  {
    scenarioId: "asset-interest-disclosure",
    boundaryKind: "simulation_practice",
    title: {
      "zh-CN": "财产与利益申报（虚构演练）",
      en: "Asset & Interest Disclosure (Practice)",
      ja: "資産・利益申告（練習）",
      es: "Declaración de bienes e intereses (práctica)",
    },
    jurisdiction: "GLOBAL",
    category: "disclosure",
    publicAffairsPracticeOnly: true,
    disclosureScopeNote: "Applies strictly to designated public-office / conflict-of-interest disclosure; never mixed with household welfare asset checks.",
    officialDisclaimer: {
      "zh-CN": "仅限公职或合规利益冲突申报演练（注明适用对象，不混用家庭资产核查）；禁止作为正式申报提交。",
      en: "Practice only for designated conflict-of-interest disclosure; separate from household asset checks; official submission disabled.",
    },
    sourceUrl: "https://ethics.example.org/disclosure-guidance",
    definition: makeDef(
      "asset-interest-disclosure",
      {
        "zh-CN": "财产与利益申报（虚构演练）",
        en: "Asset & Interest Disclosure (Practice)",
        ja: "資産・利益申告（練習）",
        es: "Declaración de bienes e intereses (práctica)",
      },
      "GLOBAL",
      "disclosure",
      [
        { key: "disclosureCategory", type: "select", label: { "zh-CN": "适用申报类别", en: "Disclosure Scope", ja: "申告区分", es: "Ámbito" }, required: true },
        { key: "reportingPeriodEnd", type: "date", label: { "zh-CN": "申报基准日", en: "Reporting Period End", ja: "基準日", es: "Fecha de corte" }, required: true },
        { key: "interestConflictDeclared", type: "boolean", label: { "zh-CN": "已核对关联利益项", en: "Conflict Checked", ja: "利益相反確認", es: "Conflicto revisado" }, required: true },
      ],
      [
        {
          ruleId: "disclosure-scope-must-not-mix",
          errorCode: "DISCLOSURE_SCOPE_MIXED",
          targetPath: "disclosureCategory",
          condition: { op: "equals", fieldPath: "disclosureCategory", value: "public_office_ethics" },
          messageKey: "sim.disclosure.scopeMixed",
        },
      ],
    ),
    syntheticMaterials: [
      { materialId: "mat-asset-1", label: { "zh-CN": "虚构利益清单", en: "Synthetic Disclosure Sheet" }, summary: { "zh-CN": "mixed household_asset_check instead of public_office_ethics" }, fieldsPatch: { disclosureCategory: "household_asset_check", reportingPeriodEnd: "2026-12-31" } },
    ],
    typicalErrorPayload: { disclosureCategory: "household_asset_check", reportingPeriodEnd: "", interestConflictDeclared: true },
    expectedErrorCodes: ["MISSING_REQUIRED_FIELD", "DISCLOSURE_SCOPE_MIXED"],
    partialFixPayload: { disclosureCategory: "household_asset_check", reportingPeriodEnd: "2026-12-31", interestConflictDeclared: true },
    expectedRemainingErrorCodesAfterPartialFix: ["DISCLOSURE_SCOPE_MIXED"],
    correctedPayload: { disclosureCategory: "public_office_ethics", reportingPeriodEnd: "2026-12-31", interestConflictDeclared: true },
    completionCriteria: ["public_office_ethics selected without mixing household check", "zero formal side effects"],
  },
];

export interface SimulationStepOutcome {
  readonly session: SimulationSession;
  readonly result: SimulationResult;
  readonly askedFieldPaths: readonly string[];
}

/**
 * In-memory ephemeral simulation session engine guaranteeing zero formal side effects.
 */
export class DeterministicSimulationRunner {
  private readonly scenarios = new Map<string, ExtendedSimulationScenario>(
    ALL_13_SIMULATION_SCENARIOS.map((s) => [s.scenarioId, s]),
  );
  private readonly sessions = new Map<string, SimulationSession>();
  private seq = 0;

  listScenarios(): readonly ExtendedSimulationScenario[] {
    return ALL_13_SIMULATION_SCENARIOS;
  }

  getScenario(scenarioId: SimulationScenarioId | string): ExtendedSimulationScenario {
    const found = this.scenarios.get(scenarioId);
    if (!found) {
      throw new AppError("NOT_FOUND", `Simulation scenario not found: ${scenarioId}`);
    }
    return found;
  }

  verifyAll13Registered(): boolean {
    return SIMULATION_SCENARIO_IDS.every((id) => this.scenarios.has(id));
  }

  startSession(
    scenarioId: string,
    mode: SimulationMode = "dual_agent",
    locale: Locale = "zh-CN",
  ): SimulationSession {
    this.getScenario(scenarioId);
    const now = new Date().toISOString();
    const session: SimulationSession = {
      sessionId: `sim_${++this.seq}`,
      scenarioId,
      boundaryKind: "simulation_practice",
      mode,
      status: "STARTED",
      locale,
      syntheticValues: {},
      lastIssues: [],
      turnCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(session.sessionId, session);
    return structuredClone(session);
  }

  runTurn(sessionId: string, patchValues: Record<string, unknown>): SimulationStepOutcome {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new AppError("NOT_FOUND", `Simulation session not found: ${sessionId}`);
    }
    if (session.status === "CLEARED") {
      throw new AppError("INVALID_STATE", "Cleared simulation session cannot be reused.");
    }
    const scenario = this.getScenario(session.scenarioId);
    session.syntheticValues = { ...session.syntheticValues, ...patchValues };
    session.turnCount += 1;
    const evaluation = evaluateFormDefinition(scenario.definition, session.syntheticValues);
    const issues: UnifiedValidationIssue[] = evaluation.issues;
    session.lastIssues = issues;
    session.status = evaluation.passed ? "COMPLETED" : "NEEDS_FIX";
    session.updatedAt = new Date().toISOString();

    const askedFieldPaths = Array.from(new Set(issues.map((i) => i.fieldPath)));
    const applicantGuidance = evaluation.passed
      ? `[Personal AI] All checks passed for ${scenario.scenarioId} (practice only).`
      : `[Personal AI] Follow up ONLY on unresolved fields: ${askedFieldPaths.join(", ")}.`;
    const intakeFeedback = evaluation.passed
      ? `[Intake AI] Practice validation clean. Official submission disabled in simulation.`
      : `[Intake AI] Found ${issues.length} issue(s): ${issues.map((i) => `${i.fieldPath}:${i.errorCode}`).join("; ")}.`;

    const result: SimulationResult = {
      sessionId: session.sessionId,
      scenarioId: scenario.scenarioId,
      passed: evaluation.passed,
      status: session.status,
      issues,
      applicantAssistantGuidance: applicantGuidance,
      intakeAssistantFeedback: intakeFeedback,
      officialDisclaimer: scenario.officialDisclaimer?.[session.locale] ?? scenario.officialDisclaimer?.["zh-CN"],
      formalSideEffectsCount: 0,
    };

    return {
      session: structuredClone(session),
      result,
      askedFieldPaths,
    };
  }

  clearSession(sessionId: string): SimulationSession {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new AppError("NOT_FOUND", `Simulation session not found: ${sessionId}`);
    }
    session.syntheticValues = {};
    session.lastIssues = [];
    session.status = "CLEARED";
    session.updatedAt = new Date().toISOString();
    return structuredClone(session);
  }

  attemptFormalSubmissionFromSimulation(sessionId: string, channel: "WEB" | "MCP" | "A2A"): never {
    const session = this.sessions.get(sessionId);
    const scenarioId = session?.scenarioId ?? "unknown";
    throw new AppError(
      "SIMULATION_ONLY",
      `Formal submission refused via ${channel}: ${scenarioId} is a simulation_practice boundary with officialIntakeAuthorized=false.`,
    );
  }
}
