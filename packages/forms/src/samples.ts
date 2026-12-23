// A2A Form · 虚构的通用示例表单：供应商准入、政务服务申请、费用报销。仅使用虚构机构与数据。
import type { FieldDefinition, FormDraft, LocalizedText } from "./model.ts";

const FILE = { maxBytes: 10485760, acceptedMediaTypes: ["application/pdf", "image/jpeg", "image/png"] };
const L = (zh: string, en: string, ja: string, es: string): LocalizedText => ({ "zh-CN": zh, en, ja, es });

type Extra = Partial<Omit<FieldDefinition, "key" | "type" | "label">>;

function field(key: string, type: FieldDefinition["type"], label: LocalizedText, extra: Extra = {}): FieldDefinition {
  const f: FieldDefinition = { key, type, required: false, webOnly: false, pasteAllowed: type !== "attachment", label, ...extra };
  if (type === "attachment") {
    f.pasteAllowed = false;
    f.maxBytes = extra.maxBytes ?? FILE.maxBytes;
    f.acceptedMediaTypes = extra.acceptedMediaTypes ?? [...FILE.acceptedMediaTypes];
  }
  return f;
}

function base(slug: string, title: LocalizedText, recipient: LocalizedText, purpose: LocalizedText): FormDraft {
  return {
    slug,
    template: "blank",
    visibility: "public",
    auth: "organization",
    defaultLanguage: "zh-CN",
    languages: ["zh-CN", "en", "ja", "es"],
    title,
    recipient,
    purpose,
    allowManualReview: false,
    capabilities: { web: true, mcp: true, a2a: true },
    allowedApplicants: [],
    reviewGroup: { defaultReviewerId: null, specialistId: null },
    fields: [],
    rules: [],
  };
}

/** 供应商准入：邮箱/电话格式、信用代码正则、数值范围、条件必填、证照编号与附件一致。 */
export function supplierOnboardingSample(slug = "supplier-onboarding"): FormDraft {
  const d = base(
    slug,
    L("供应商准入申请", "Supplier onboarding application", "サプライヤー登録申請", "Solicitud de alta de proveedor"),
    L("青屿科技采购部", "Qingyu Tech Procurement", "青嶼科技購買部", "Compras de Qingyu Tech"),
    L("审核新供应商的准入资料", "Review onboarding documents for new suppliers", "新規サプライヤーの登録資料を審査します", "Revisar la documentación de alta de nuevos proveedores"),
  );
  d.fields = [
    field("companyName", "text", L("公司名称", "Company name", "会社名", "Nombre de la empresa"), { required: true }),
    field("contactEmail", "text", L("联系邮箱", "Contact email", "連絡用メール", "Correo de contacto"), { required: true }),
    field("contactPhone", "text", L("联系电话", "Contact phone", "連絡先電話", "Teléfono de contacto"), { required: true }),
    field("creditCode", "text", L("统一社会信用代码", "Unified social credit code", "統一社会信用コード", "Código de crédito social unificado"), { required: true }),
    field("employeeCount", "number", L("员工人数", "Number of employees", "従業員数", "Número de empleados"), { required: true }),
    field("supplierType", "select", L("供应商类型", "Supplier type", "サプライヤー種別", "Tipo de proveedor"), {
      required: true,
      options: [
        { value: "manufacturer", label: L("生产商", "Manufacturer", "メーカー", "Fabricante") },
        { value: "agent", label: L("代理商", "Agent", "代理店", "Agente") },
      ],
    }),
    field("agentAuthorizationNo", "text", L("代理授权编号", "Agent authorization number", "代理授権番号", "Número de autorización de agente"), {
      visibleWhen: { key: "supplierType", equals: "agent" },
    }),
    field("licenseNo", "text", L("营业执照编号", "Business license number", "営業許可証番号", "Número de licencia comercial"), { required: true }),
    field("businessLicense", "attachment", L("营业执照扫描件", "Business license scan", "営業許可証の写し", "Copia de la licencia comercial"), { required: true }),
  ];
  d.rules = [
    { op: "format", keys: ["contactEmail"], format: "email", code: "INVALID_EMAIL" },
    { op: "format", keys: ["contactPhone"], format: "phone", code: "INVALID_PHONE" },
    { op: "pattern", keys: ["creditCode"], pattern: "[0-9A-HJ-NPQRTUWXY]{18}", code: "PATTERN_MISMATCH" },
    { op: "numericRange", keys: ["employeeCount"], min: 1, max: 100000, code: "OUT_OF_RANGE" },
    { op: "requiredWhen", keys: ["agentAuthorizationNo"], when: { key: "supplierType", equals: "agent" }, code: "CONDITIONALLY_REQUIRED" },
    { op: "attachmentMatchesField", keys: ["licenseNo", "businessLicense"], code: "ATTACHMENT_CONTENT_MISMATCH" },
  ];
  return d;
}

/** 政务服务申请：证件号格式、说明长度、日期先后、跨字段比较、材料编号一致。 */
export function governmentServiceSample(slug = "gov-service"): FormDraft {
  const d = base(
    slug,
    L("居住证明开具申请", "Residence certificate application", "居住証明発行申請", "Solicitud de certificado de residencia"),
    L("青屿市政务服务中心", "Qingyu City Government Service Center", "青嶼市行政サービスセンター", "Centro de servicios administrativos de Qingyu"),
    L("为申请人开具居住证明", "Issue a residence certificate to the applicant", "申請者に居住証明を発行します", "Emitir un certificado de residencia al solicitante"),
  );
  d.fields = [
    field("applicantName", "text", L("申请人姓名", "Applicant name", "申請者氏名", "Nombre del solicitante"), { required: true }),
    field("idNumber", "text", L("证件号码", "ID number", "証明書番号", "Número de identificación"), { required: true }),
    field("residenceAddress", "text", L("居住地址", "Residential address", "居住住所", "Dirección de residencia"), { required: true }),
    field("purposeNote", "text", L("用途说明", "Purpose", "用途の説明", "Motivo"), { required: true }),
    field("residenceFrom", "date", L("居住起始日", "Residence start date", "居住開始日", "Fecha de inicio de residencia"), { required: true }),
    field("applicationDate", "date", L("申请日期", "Application date", "申請日", "Fecha de solicitud"), { required: true }),
    field("householdSize", "number", L("家庭人口", "Household size", "世帯人数", "Miembros del hogar"), { required: true }),
    field("certificateNo", "text", L("居住登记编号", "Residence registration number", "居住登録番号", "Número de registro de residencia"), { required: true }),
    field("residenceProof", "attachment", L("居住登记材料", "Residence registration document", "居住登録書類", "Documento de registro de residencia"), { required: true }),
  ];
  d.rules = [
    { op: "format", keys: ["idNumber"], format: "idNumber", code: "INVALID_ID_NUMBER" },
    { op: "length", keys: ["purposeNote"], minLength: 4, maxLength: 200, code: "INVALID_LENGTH" },
    { op: "dateOrder", keys: ["residenceFrom", "applicationDate"], code: "INVALID_RANGE" },
    { op: "numericRange", keys: ["householdSize"], min: 1, max: 20, code: "OUT_OF_RANGE" },
    { op: "attachmentMatchesField", keys: ["certificateNo", "residenceProof"], code: "ATTACHMENT_CONTENT_MISMATCH" },
  ];
  return d;
}

/** 费用报销：金额范围、发票号正则、两个金额字段比较、发票附件编号一致、人工复核例外字段。 */
export function expenseClaimSample(slug = "expense-claim"): FormDraft {
  const d = base(
    slug,
    L("费用报销申请", "Expense claim", "経費精算申請", "Solicitud de reembolso de gastos"),
    L("青屿科技财务部", "Qingyu Tech Finance", "青嶼科技財務部", "Finanzas de Qingyu Tech"),
    L("审核员工提交的费用报销", "Review expense claims submitted by employees", "従業員が提出した経費精算を審査します", "Revisar los gastos presentados por empleados"),
  );
  d.allowManualReview = true;
  d.manualReviewFieldKey = "invoiceFile";
  d.fields = [
    field("claimTitle", "text", L("报销事由", "Claim title", "精算の件名", "Concepto del gasto"), { required: true }),
    field("invoiceNo", "text", L("发票号码", "Invoice number", "請求書番号", "Número de factura"), { required: true }),
    field("invoiceAmount", "number", L("发票金额", "Invoice amount", "請求金額", "Importe de la factura"), { required: true }),
    field("claimAmount", "number", L("报销金额", "Claimed amount", "精算金額", "Importe solicitado"), { required: true }),
    field("invoiceFile", "attachment", L("发票扫描件", "Invoice scan", "請求書の写し", "Copia de la factura"), { required: true }),
  ];
  d.rules = [
    { op: "pattern", keys: ["invoiceNo"], pattern: "FP-[0-9]{4,8}", code: "PATTERN_MISMATCH" },
    { op: "numericRange", keys: ["invoiceAmount"], min: 0.01, max: 1000000, code: "OUT_OF_RANGE" },
    { op: "compare", keys: ["claimAmount", "invoiceAmount"], compare: "lte", code: "FIELD_MISMATCH" },
    { op: "attachmentMatchesField", keys: ["invoiceNo", "invoiceFile"], code: "ATTACHMENT_CONTENT_MISMATCH" },
  ];
  return d;
}

export const SAMPLE_FORMS = {
  "supplier-onboarding": supplierOnboardingSample,
  "gov-service": governmentServiceSample,
  "expense-claim": expenseClaimSample,
} as const;
