// A2A Form · G05 · 表单模板。安家补贴模板取自 fixtures/manifest.*.json（四语），全部为虚构示例。
import type { FormDraft, Locale } from "./model.ts";

const relocationText = {
  title: { "zh-CN": "安家补贴申请", en: "Relocation allowance application", ja: "転居手当の申請", es: "Solicitud de ayuda por traslado" },
  recipient: { "zh-CN": "青屿科技人事部", en: "Human Resources, Qingyu Technology", ja: "青屿科技 人事部", es: "Recursos Humanos de Qingyu Technology" },
  purpose: { "zh-CN": "审核本次安家补贴申请", en: "Review this application for a relocation allowance.", ja: "今回の転居手当の申請内容を審査します。", es: "Evaluar esta solicitud de ayuda por traslado." },
} as const;

const fieldText: Record<string, { label: Record<Locale, string>; help: Record<Locale, string> }> = {
  renterName: {
    label: { "zh-CN": "承租人姓名", en: "Tenant’s full name", ja: "賃借人の氏名", es: "Nombre completo del arrendatario" },
    help: { "zh-CN": "请按租约上的原文填写姓名。", en: "Enter the name exactly as it appears on the lease.", ja: "契約書に記載された氏名をそのまま入力してください。", es: "Escribe el nombre tal como aparece en el contrato." },
  },
  address: {
    label: { "zh-CN": "租赁地址", en: "Rental address", ja: "賃貸物件の住所", es: "Dirección de la vivienda alquilada" },
    help: { "zh-CN": "请保留租约中的完整地址。", en: "Keep the full address as written in the lease.", ja: "契約書の住所を省略せずに入力してください。", es: "Escribe la dirección completa tal como figura en el contrato." },
  },
  leaseStart: {
    label: { "zh-CN": "起租日", en: "Lease start date", ja: "契約開始日", es: "Fecha de inicio del contrato" },
    help: { "zh-CN": "起租日不得晚于到期日。", en: "The start date must be on or before the end date.", ja: "契約終了日以前の日付を入力してください。", es: "La fecha de inicio no puede ser posterior a la fecha de fin." },
  },
  leaseEnd: {
    label: { "zh-CN": "到期日", en: "Lease end date", ja: "契約終了日", es: "Fecha de fin del contrato" },
    help: { "zh-CN": "到期日不得早于起租日。", en: "The end date must be on or after the start date.", ja: "契約開始日以降の日付を入力してください。", es: "La fecha de fin no puede ser anterior a la fecha de inicio." },
  },
  leaseNo: {
    label: { "zh-CN": "合同编号", en: "Lease number", ja: "契約番号", es: "Número de contrato" },
    help: { "zh-CN": "请填写租约上的合同编号。", en: "Enter the number shown on the lease.", ja: "契約書に記載された契約番号を入力してください。", es: "Indica el número que aparece en el contrato de alquiler." },
  },
  leasePages: {
    label: { "zh-CN": "租约前两页", en: "First two pages of the lease", ja: "賃貸借契約書の最初の2ページ", es: "Dos primeras páginas del contrato" },
    help: { "zh-CN": "请将租约前两页合并为一份文件。", en: "Combine the first two pages of the lease into one file.", ja: "最初の2ページを1つのファイルにまとめてください。", es: "Adjunta las dos primeras páginas del contrato en un solo archivo." },
  },
  signedProof: {
    label: { "zh-CN": "签署证明", en: "Proof of signing", ja: "署名の証明書", es: "Comprobante de firma" },
    help: { "zh-CN": "请提交双方签字页，或合同编号一致且双方均已签署的电子签署完成证明。", en: "Provide the page signed by both parties or an electronic signing certificate with the same lease number confirming that both parties have signed.", ja: "双方の署名があるページ、または契約番号が一致し、双方が署名を済ませたことを示す電子署名完了証明書を提出してください。", es: "Adjunta la página firmada por ambas partes o un certificado de firma electrónica con el mismo número de contrato que confirme que ambas partes han firmado." },
  },
};

const FILE = { maxBytes: 10485760, acceptedMediaTypes: ["application/pdf", "image/jpeg", "image/png"] };

export function relocationTemplate(): FormDraft {
  const f = (key: string, type: "text" | "date" | "attachment", pasteAllowed: boolean) => ({
    key,
    type,
    required: true,
    webOnly: false,
    pasteAllowed,
    label: { ...fieldText[key]!.label },
    help: { ...fieldText[key]!.help },
    ...(type === "attachment" ? { ...FILE, acceptedMediaTypes: [...FILE.acceptedMediaTypes] } : {}),
  });
  return {
    slug: "relocation",
    template: "relocation",
    visibility: "public",
    auth: "organization",
    defaultLanguage: "zh-CN",
    languages: ["zh-CN", "en", "ja", "es"],
    title: { ...relocationText.title },
    recipient: { ...relocationText.recipient },
    purpose: { ...relocationText.purpose },
    allowManualReview: true,
    capabilities: { web: true, mcp: true, a2a: true },
    allowedApplicants: [],
    reviewGroup: { defaultReviewerId: null, specialistId: null },
    fields: [
      f("renterName", "text", false),
      f("address", "text", false),
      f("leaseStart", "date", true),
      f("leaseEnd", "date", true),
      f("leaseNo", "text", false),
      f("leasePages", "attachment", false),
      f("signedProof", "attachment", false),
    ],
    rules: [
      { op: "dateOrder", keys: ["leaseStart", "leaseEnd"], code: "INVALID_RANGE" },
      { op: "allowedEvidence", keys: ["signedProof"], accepts: ["signedPage", "electronicCompletion"], code: "EVIDENCE_NOT_ACCEPTED" },
      { op: "matchingDocumentNumber", keys: ["leaseNo", "leasePages", "signedProof"], code: "LEASE_NO_MISMATCH" },
      { op: "allPartiesSigned", keys: ["signedProof"], code: "SIGNATURES_INCOMPLETE" },
    ],
  };
}

export function blankTemplate(slug = "new-form"): FormDraft {
  return {
    slug,
    template: "blank",
    visibility: "private",
    auth: "organization",
    defaultLanguage: "zh-CN",
    languages: ["zh-CN", "en", "ja", "es"],
    title: {},
    recipient: {},
    purpose: {},
    allowManualReview: false,
    capabilities: { web: true, mcp: false, a2a: false },
    allowedApplicants: [],
    reviewGroup: { defaultReviewerId: null, specialistId: null },
    fields: [],
    rules: [],
  };
}

export const TEMPLATES = ["relocation", "blank"] as const;
