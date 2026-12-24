// A2A Form · G05 · 四语内容检查。关键译文缺失阻止该语言版本发布；非关键说明可保留原文并标明语言。
import { isLocale, type FormDraft, type Locale, type LocalizedText } from "./model.ts";
import type { DefinitionIssue } from "./validate.ts";

export interface TranslationReport {
  locale: Locale;
  missingCritical: string[];
  missingOptional: string[];
  publishable: boolean;
}

function present(text: LocalizedText | undefined, locale: Locale): boolean {
  const v = text?.[locale];
  return typeof v === "string" && v.trim().length > 0;
}

export function checkTranslations(draft: FormDraft): TranslationReport[] {
  const locales = (draft.languages ?? []).filter(isLocale);
  return locales.map((locale) => {
    const missingCritical: string[] = [];
    const missingOptional: string[] = [];
    for (const k of ["title", "recipient", "purpose"] as const) if (!present(draft[k], locale)) missingCritical.push(k);
    for (const f of draft.fields ?? []) {
      if (!present(f.label, locale)) missingCritical.push("fields." + f.key + ".label");
      if (f.help && Object.values(f.help).some((v) => v && v.trim()) && !present(f.help, locale))
        missingCritical.push("fields." + f.key + ".help");
      for (const o of f.options ?? []) if (!present(o.label, locale)) missingCritical.push("fields." + f.key + ".options." + o.value);
      if (f.type === "group") {
        for (const c of f.fields ?? []) {
          if (!present(c.label, locale)) missingCritical.push("fields." + f.key + ".fields." + c.key + ".label");
          if (c.help && Object.values(c.help).some((v) => v && v.trim()) && !present(c.help, locale))
            missingCritical.push("fields." + f.key + ".fields." + c.key + ".help");
          for (const o of c.options ?? [])
            if (!present(o.label, locale)) missingCritical.push("fields." + f.key + ".fields." + c.key + ".options." + o.value);
        }
      }
    }
    if (draft.contact && Object.values(draft.contact).some((v) => v && v.trim()) && !present(draft.contact, locale))
      missingOptional.push("contact");
    if (draft.retention && Object.values(draft.retention).some((v) => v && v.trim()) && !present(draft.retention, locale))
      missingOptional.push("retention");
    return { locale, missingCritical, missingOptional, publishable: missingCritical.length === 0 };
  });
}

export function translationIssues(draft: FormDraft): DefinitionIssue[] {
  const out: DefinitionIssue[] = [];
  for (const r of checkTranslations(draft)) {
    for (const p of r.missingCritical) out.push({ code: "TRANSLATION_MISSING_CRITICAL", severity: "error", path: p, locale: r.locale });
    for (const p of r.missingOptional) out.push({ code: "TRANSLATION_MISSING_OPTIONAL", severity: "warning", path: p, locale: r.locale });
  }
  return out;
}
