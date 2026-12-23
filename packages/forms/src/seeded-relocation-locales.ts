// Round 17 staff console gaps: seeded relocation variants (for example relocation-webonly) store
// only the Chinese text and no locales map, so applicants saw Chinese in every language. When such a
// definition is read, a locales map is built in memory from the built-in relocation translations
// (fixtures/manifest.*.json). Stored definitions are never modified. Texts that are not built-in
// relocation texts are left as stored.

type L = "zh-CN" | "en" | "ja" | "es";
const LANGS: readonly L[] = ["zh-CN", "en", "ja", "es"];
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);

const TEXT: Record<string, Record<L, string>> = {
  "安家补贴申请": { "zh-CN": "安家补贴申请", en: "Relocation allowance application", ja: "転居手当の申請", es: "Solicitud de ayuda por traslado" },
  "青屿科技人事部": { "zh-CN": "青屿科技人事部", en: "Human Resources, Qingyu Technology", ja: "青屿科技 人事部", es: "Recursos Humanos de Qingyu Technology" },
  "审核本次安家补贴申请": { "zh-CN": "审核本次安家补贴申请", en: "Review this application for a relocation allowance.", ja: "今回の転居手当の申請内容を審査します。", es: "Evaluar esta solicitud de ayuda por traslado." },
  "承租人姓名": { "zh-CN": "承租人姓名", en: "Tenant’s full name", ja: "賃借人の氏名", es: "Nombre completo del arrendatario" },
  "请按租约上的原文填写姓名。": { "zh-CN": "请按租约上的原文填写姓名。", en: "Enter the name exactly as it appears on the lease.", ja: "契約書に記載された氏名をそのまま入力してください。", es: "Escribe el nombre tal como aparece en el contrato." },
  "租赁地址": { "zh-CN": "租赁地址", en: "Rental address", ja: "賃貸物件の住所", es: "Dirección de la vivienda alquilada" },
  "请保留租约中的完整地址。": { "zh-CN": "请保留租约中的完整地址。", en: "Keep the full address as written in the lease.", ja: "契約書の住所を省略せずに入力してください。", es: "Escribe la dirección completa tal como figura en el contrato." },
  "起租日": { "zh-CN": "起租日", en: "Lease start date", ja: "契約開始日", es: "Fecha de inicio del contrato" },
  "起租日不得晚于到期日。": { "zh-CN": "起租日不得晚于到期日。", en: "The start date must be on or before the end date.", ja: "契約終了日以前の日付を入力してください。", es: "La fecha de inicio no puede ser posterior a la fecha de fin." },
  "到期日": { "zh-CN": "到期日", en: "Lease end date", ja: "契約終了日", es: "Fecha de fin del contrato" },
  "到期日不得早于起租日。": { "zh-CN": "到期日不得早于起租日。", en: "The end date must be on or after the start date.", ja: "契約開始日以降の日付を入力してください。", es: "La fecha de fin no puede ser anterior a la fecha de inicio." },
  "合同编号": { "zh-CN": "合同编号", en: "Lease number", ja: "契約番号", es: "Número de contrato" },
  "请填写租约上的合同编号。": { "zh-CN": "请填写租约上的合同编号。", en: "Enter the number shown on the lease.", ja: "契約書に記載された契約番号を入力してください。", es: "Indica el número que aparece en el contrato de alquiler." },
  "租约前两页": { "zh-CN": "租约前两页", en: "First two pages of the lease", ja: "賃貸借契約書の最初の2ページ", es: "Dos primeras páginas del contrato" },
  "请将租约前两页合并为一份文件。": { "zh-CN": "请将租约前两页合并为一份文件。", en: "Combine the first two pages of the lease into one file.", ja: "最初の2ページを1つのファイルにまとめてください。", es: "Adjunta las dos primeras páginas del contrato en un solo archivo." },
  "签署证明": { "zh-CN": "签署证明", en: "Proof of signing", ja: "署名の証明書", es: "Comprobante de firma" },
  "请提交双方签字页，或合同编号一致且双方均已签署的电子签署完成证明。": {
    "zh-CN": "请提交双方签字页，或合同编号一致且双方均已签署的电子签署完成证明。",
    en: "Provide the page signed by both parties or an electronic signing certificate with the same lease number confirming that both parties have signed.",
    ja: "双方の署名があるページ、または契約番号が一致し、双方が署名を済ませたことを示す電子署名完了証明書を提出してください。",
    es: "Adjunta la página firmada por ambas partes o un certificado de firma electrónica con el mismo número de contrato que confirme que ambas partes han firmado.",
  },
  "身份核验码（仅网页）": { "zh-CN": "身份核验码（仅网页）", en: "Identity verification code (web only)", ja: "本人確認コード（ウェブのみ）", es: "Código de verificación de identidad (solo web)" },
  "仅允许本人通过网页填写，不对 AI 助手公开。": { "zh-CN": "仅允许本人通过网页填写，不对 AI 助手公开。", en: "Only the applicant may enter this on the web page; it is not shared with AI assistants.", ja: "本人のみがウェブページで入力できます。AI アシスタントには公開されません。", es: "Solo el solicitante puede introducirlo en la página web; no se comparte con asistentes de IA." },
  "官网直传辅助证明（仅网页）": { "zh-CN": "官网直传辅助证明（仅网页）", en: "Supporting proof uploaded on the website (web only)", ja: "公式サイトで直接アップロードする補助証明（ウェブのみ）", es: "Comprobante auxiliar subido en el sitio web (solo web)" },
  "仅允许本人通过机构网页直传。": { "zh-CN": "仅允许本人通过机构网页直传。", en: "Only the applicant may upload this directly on the organisation's web page.", ja: "本人のみが組織のウェブページから直接アップロードできます。", es: "Solo el solicitante puede subirlo directamente en la página web de la organización." },
};

const RELOCATION_OPS = new Set(["allowedEvidence", "matchingDocumentNumber", "allPartiesSigned"]);

function isRelocationDefinition(def: Obj): boolean {
  const rules = Array.isArray(def.rules) ? def.rules : [];
  return rules.some((r) => isObj(r) && typeof r.op === "string" && RELOCATION_OPS.has(r.op));
}

function tr(value: unknown, lang: L): unknown {
  if (typeof value !== "string") return value;
  const m = TEXT[value];
  return m ? m[lang] : value;
}

function localizedCopy(def: Obj, lang: L): Obj {
  const out = structuredClone(def);
  delete out.locales;
  for (const k of ["title", "recipient", "purpose", "contact", "retention"]) if (k in out) out[k] = tr(out[k], lang);
  if (Array.isArray(out.fields)) {
    for (const f of out.fields as unknown[]) {
      if (!isObj(f)) continue;
      for (const k of ["label", "help", "description"]) if (k in f) f[k] = tr(f[k], lang);
    }
  }
  return out;
}

/**
 * Returns a copy of a seeded relocation-variant definition with a locales map for display, or the
 * input unchanged when it already has locales, is not a relocation definition, or the slug is not a
 * relocation slug. The returned object is a copy; the input is not mutated.
 */
export function withSeededRelocationLocales<T>(definition: T, slug: string): T {
  if (!isObj(definition)) return definition;
  const hasLocales = isObj(definition.locales) && Object.keys(definition.locales).length > 0;
  if (hasLocales || !isRelocationDefinition(definition)) return definition;
  if (!/^relocation(-[a-z0-9-]+)?$/.test(slug)) return definition;
  if (definition.title !== "安家补贴申请") return definition;
  const locales: Record<string, Obj> = {};
  for (const lang of LANGS) locales[lang] = localizedCopy(definition, lang);
  return { ...structuredClone(definition), locales } as T;
}
