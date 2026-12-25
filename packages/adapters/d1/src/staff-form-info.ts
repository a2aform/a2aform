import { isRelocationFormSlug } from "../../../forms/src/relocation-identity.ts";
// Round 17 staff console i18n: describe the case's own (locked) form definition so the
// reviewer console can show localized field labels, attachment labels and option labels.
// Read-only: builds a copy for the response and never modifies the stored definition.

export type StaffLocale = "zh-CN" | "en" | "ja" | "es";
const LANGS: readonly StaffLocale[] = ["zh-CN", "en", "ja", "es"];

export interface StaffFormFieldInfo {
  key: string;
  type: string;
  label: Partial<Record<StaffLocale, string>>;
  options?: Array<{ value: string; label: Partial<Record<StaffLocale, string>> }>;
  /** Repeated groups (slice 2): child fields of a group, with localized labels and options. */
  fields?: StaffFormFieldInfo[];
}

export interface StaffFormInfo {
  slug: string;
  title: Partial<Record<StaffLocale, string>>;
  defaultLanguage: string;
  /** True for the built-in relocation allowance forms, identified by slug (round 20). */
  relocation: boolean;
  fields: StaffFormFieldInfo[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/**
 * Seeded relocation variants (for example relocation-webonly) store only the Chinese text and no
 * locales map. Their built-in relocation texts are mapped to the relocation translations for display.
 */
const SEEDED_RELOCATION_TEXT: Record<string, Record<StaffLocale, string>> = {
  "安家补贴申请": { "zh-CN": "安家补贴申请", en: "Relocation allowance application", ja: "転居手当の申請", es: "Solicitud de ayuda por traslado" },
  "承租人姓名": { "zh-CN": "承租人姓名", en: "Tenant’s full name", ja: "賃借人の氏名", es: "Nombre completo del arrendatario" },
  "租赁地址": { "zh-CN": "租赁地址", en: "Rental address", ja: "賃貸物件の住所", es: "Dirección de la vivienda alquilada" },
  "起租日": { "zh-CN": "起租日", en: "Lease start date", ja: "契約開始日", es: "Fecha de inicio del contrato" },
  "到期日": { "zh-CN": "到期日", en: "Lease end date", ja: "契約終了日", es: "Fecha de fin del contrato" },
  "合同编号": { "zh-CN": "合同编号", en: "Lease number", ja: "契約番号", es: "Número de contrato" },
  "租约前两页": { "zh-CN": "租约前两页", en: "First two pages of the lease", ja: "賃貸借契約書の最初の2ページ", es: "Dos primeras páginas del contrato" },
  "签署证明": { "zh-CN": "签署证明", en: "Proof of signing", ja: "署名の証明書", es: "Comprobante de firma" },
  "身份核验码（仅网页）": { "zh-CN": "身份核验码（仅网页）", en: "Identity verification code (web only)", ja: "本人確認コード（ウェブのみ）", es: "Código de verificación de identidad (solo web)" },
  "官网直传辅助证明（仅网页）": { "zh-CN": "官网直传辅助证明（仅网页）", en: "Supporting proof uploaded on the website (web only)", ja: "公式サイトで直接アップロードする補助証明（ウェブのみ）", es: "Comprobante auxiliar subido en el sitio web (solo web)" },
};

function seededMap(text: string, relocation: boolean, hasLocales: boolean): Partial<Record<StaffLocale, string>> | null {
  if (!relocation || hasLocales) return null;
  const m = SEEDED_RELOCATION_TEXT[text];
  return m ? { ...m } : null;
}

function textMap(value: unknown, def: Obj, localeSource: (l: StaffLocale) => unknown, relocation: boolean, hasLocales: boolean): Partial<Record<StaffLocale, string>> {
  const out: Partial<Record<StaffLocale, string>> = {};
  if (isObj(value)) {
    for (const l of LANGS) if (typeof value[l] === "string" && value[l]) out[l] = value[l] as string;
    return out;
  }
  if (typeof value !== "string" || !value) return out;
  const mapped = seededMap(value, relocation, hasLocales);
  if (mapped) return mapped;
  const dl = typeof def.defaultLanguage === "string" && (LANGS as readonly string[]).includes(def.defaultLanguage) ? (def.defaultLanguage as StaffLocale) : "zh-CN";
  out[dl] = value;
  if (hasLocales) {
    for (const l of LANGS) {
      const v = localeSource(l);
      if (typeof v === "string" && v) out[l] = v;
    }
  }
  return out;
}

export function staffFormInfo(definition: unknown, slug: string): StaffFormInfo {
  const def = isObj(definition) ? definition : {};
  const locales = isObj(def.locales) ? def.locales : null;
  const hasLocales = Boolean(locales && Object.keys(locales).length > 0);
  const relocation = isRelocationFormSlug(slug);
  const localeDef = (l: StaffLocale): Obj | null => (locales && isObj(locales[l]) ? (locales[l] as Obj) : null);
  const localeField = (l: StaffLocale, key: string): Obj | null => {
    const ld = localeDef(l);
    const fields = ld && Array.isArray(ld.fields) ? (ld.fields as unknown[]) : [];
    const f = fields.find((x) => isObj(x) && x.key === key);
    return isObj(f) ? f : null;
  };
  const fieldInfo = (f: Obj): StaffFormFieldInfo => {
    const key = f.key as string;
    const info: StaffFormFieldInfo = {
      key,
      type: typeof f.type === "string" ? f.type : "text",
      label: textMap(f.label, def, (l) => localeField(l, key)?.label, relocation, hasLocales),
    };
    if (Array.isArray(f.options)) {
      info.options = [];
      for (const o of f.options as unknown[]) {
        if (!isObj(o)) continue;
        const value = String(o.value ?? "");
        info.options.push({
          value,
          label: textMap(
            o.label,
            def,
            (l) => {
              const lf = localeField(l, key);
              const opts = lf && Array.isArray(lf.options) ? (lf.options as unknown[]) : [];
              const lo = opts.find((x) => isObj(x) && String(x.value ?? "") === value);
              return isObj(lo) ? lo.label : undefined;
            },
            relocation,
            hasLocales,
          ),
        });
      }
    }
    return info;
  };
  const fields: StaffFormFieldInfo[] = [];
  for (const f of Array.isArray(def.fields) ? (def.fields as unknown[]) : []) {
    if (!isObj(f) || typeof f.key !== "string") continue;
    const info = fieldInfo(f);
    // Repeated groups (slice 2): describe child fields so reviewers see localized child labels.
    if (f.type === "group" && Array.isArray(f.fields)) {
      info.fields = (f.fields as unknown[]).filter((c): c is Obj => isObj(c) && typeof c.key === "string").map(fieldInfo);
    }
    fields.push(info);
  }
  return {
    slug,
    title: textMap(def.title, def, (l) => localeDef(l)?.title, relocation, hasLocales),
    defaultLanguage: typeof def.defaultLanguage === "string" ? def.defaultLanguage : "zh-CN",
    relocation,
    fields,
  };
}

/** Localized titles for the admin form list, extending adminListTitle for seeded relocation variants without locales. */
export function seededRelocationTitle(draft: unknown, slug: string): Record<StaffLocale, string> | null {
  const d = isObj(draft) ? draft : {};
  if (typeof d.title !== "string") return null;
  const hasLocales = isObj(d.locales) && Object.keys(d.locales).length > 0;
  if (hasLocales || !isRelocationFormSlug(slug)) return null;
  const m = SEEDED_RELOCATION_TEXT[d.title];
  return m && d.title === "安家补贴申请" ? { ...m } : null;
}
