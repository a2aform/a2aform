// A2A Form · G05 · 从已发布定义生成机器可读 Manifest（与 fixtures/manifest.<locale>.json 同构）。
import { pickText, type Channels, type FormDraft, type Locale, type Manifest, type ManifestField } from "./model.ts";
import { isFieldVisible } from "./validate.ts";

export interface ManifestOptions {
  /** 代理视角剔除仅网页字段及其条件。 */
  audience?: "web" | "agent";
  /** 运行时通道开关（关闭的助手入口立即不可用）。 */
  channels?: Channels;
}

export function buildManifest(definition: FormDraft, formVersion: number, locale: Locale, opts: ManifestOptions = {}): Manifest {
  const audience = opts.audience ?? "web";
  const dl = definition.defaultLanguage;
  const fields: ManifestField[] = definition.fields
    .filter((f) => audience === "web" || !f.webOnly)
    .map((f) => {
      const out: ManifestField = {
        key: f.key,
        label: pickText(f.label, locale, dl),
        type: f.type,
        required: f.required,
        webOnly: f.webOnly,
        pasteAllowed: f.type === "attachment" || f.type === "group" || f.webOnly ? false : Boolean(f.pasteAllowed),
      };
      const help = pickText(f.help, locale, dl);
      if (help) out.help = help;
      if (f.visibleWhen) out.visibleWhen = { ...f.visibleWhen };
      if (f.type === "attachment") {
        out.maxBytes = f.maxBytes;
        out.acceptedMediaTypes = [...(f.acceptedMediaTypes ?? [])];
      }
      if (f.options) out.options = f.options.map((o) => ({ value: o.value, label: pickText(o.label, locale, dl) }));
      if (f.type === "group") {
        if (f.minItems !== undefined) out.minItems = f.minItems;
        if (f.maxItems !== undefined) out.maxItems = f.maxItems;
        out.fields = (f.fields ?? [])
          .filter((c) => audience === "web" || !c.webOnly)
          .map((c) => {
            const child: ManifestField = {
              key: c.key,
              label: pickText(c.label, locale, dl),
              type: c.type,
              required: c.required,
              webOnly: c.webOnly,
              pasteAllowed: false,
            };
            const cHelp = pickText(c.help, locale, dl);
            if (cHelp) child.help = cHelp;
            if (c.type === "attachment") {
              child.maxBytes = c.maxBytes;
              child.acceptedMediaTypes = [...(c.acceptedMediaTypes ?? [])];
            }
            if (c.options) child.options = c.options.map((o) => ({ value: o.value, label: pickText(o.label, locale, dl) }));
            return child;
          });
      }
      return out;
    });
  const keys = new Set(fields.map((f) => f.key));
  return {
    slug: definition.slug,
    formVersion,
    title: pickText(definition.title, locale, dl),
    recipient: pickText(definition.recipient, locale, dl),
    purpose: pickText(definition.purpose, locale, dl),
    languages: [...definition.languages],
    defaultLanguage: dl,
    auth: definition.auth,
    allowManualReview: definition.allowManualReview,
    capabilities: { ...(opts.channels ?? definition.capabilities) },
    fields,
    rules: definition.rules.filter((r) => r.keys.every((k) => keys.has(k))).map((r) => ({ ...r, keys: [...r.keys], ...(r.accepts ? { accepts: [...r.accepts] } : {}) })),
  };
}

export { isFieldVisible };
