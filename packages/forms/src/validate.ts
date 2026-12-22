// A2A Form · G05 · 表单草案结构校验：重复键、循环条件、不存在的引用、类型与附件限制。
import {
  EVIDENCE_KINDS,
  FIELD_TYPES,
  LOCALES,
  MAX_ATTACHMENT_BYTES,
  MEDIA_TYPES,
  RULE_OPS,
  isLocale,
  type FieldDefinition,
  type FormDraft,
  type RuleDefinition,
} from "./model.ts";

export interface DefinitionIssue {
  code: string;
  severity: "error" | "warning";
  path: string;
  key?: string;
  locale?: string;
  detail?: string;
}

export const FIELD_KEY = /^[a-z][a-zA-Z0-9_]{0,63}$/;
export const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;

const RULE_KEY_TYPES: Record<string, { count: number; types: string[][] }> = {
  dateOrder: { count: 2, types: [["date"], ["date"]] },
  allowedEvidence: { count: 1, types: [["attachment"]] },
  matchingDocumentNumber: { count: 3, types: [["text"], ["attachment"], ["attachment"]] },
  allPartiesSigned: { count: 1, types: [["attachment"]] },
};

function issue(code: string, path: string, extra: Partial<DefinitionIssue> = {}): DefinitionIssue {
  return { code, severity: "error", path, ...extra };
}

function constantMatchesType(field: FieldDefinition, value: unknown): boolean {
  switch (field.type) {
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number";
    case "select":
      return typeof value === "string" && (field.options ?? []).some((o) => o.value === value);
    case "text":
    case "date":
      return typeof value === "string";
    default:
      return false;
  }
}

export function validateDefinition(draft: FormDraft): DefinitionIssue[] {
  const issues: DefinitionIssue[] = [];
  if (!draft || typeof draft !== "object") return [issue("DEFINITION_INVALID", "")];
  if (typeof draft.slug !== "string" || !SLUG.test(draft.slug)) issues.push(issue("SLUG_INVALID", "slug"));
  if (!isLocale(draft.defaultLanguage)) issues.push(issue("DEFAULT_LANGUAGE_INVALID", "defaultLanguage"));
  if (!Array.isArray(draft.languages) || draft.languages.length === 0 || draft.languages.some((l) => !isLocale(l)))
    issues.push(issue("LANGUAGES_INVALID", "languages"));
  else if (!draft.languages.includes(draft.defaultLanguage))
    issues.push(issue("DEFAULT_LANGUAGE_NOT_ENABLED", "defaultLanguage"));
  if (draft.visibility !== "public" && draft.visibility !== "private") issues.push(issue("VISIBILITY_INVALID", "visibility"));
  if (!draft.capabilities || draft.capabilities.web !== true) issues.push(issue("WEB_CHANNEL_REQUIRED", "capabilities.web"));

  const fields = Array.isArray(draft.fields) ? draft.fields : [];
  if (fields.length === 0) issues.push(issue("NO_FIELDS", "fields"));
  const byKey = new Map<string, FieldDefinition>();
  fields.forEach((f, i) => {
    const path = "fields[" + i + "]";
    if (!f || typeof f.key !== "string" || !FIELD_KEY.test(f.key)) {
      issues.push(issue("FIELD_KEY_INVALID", path + ".key", { key: f?.key }));
      return;
    }
    if (byKey.has(f.key)) issues.push(issue("FIELD_KEY_DUPLICATE", path + ".key", { key: f.key }));
    else byKey.set(f.key, f);
    if (!FIELD_TYPES.includes(f.type)) issues.push(issue("FIELD_TYPE_INVALID", path + ".type", { key: f.key }));
    if (typeof f.required !== "boolean") issues.push(issue("FIELD_REQUIRED_INVALID", path + ".required", { key: f.key }));
    if (typeof f.webOnly !== "boolean") issues.push(issue("FIELD_WEBONLY_INVALID", path + ".webOnly", { key: f.key }));
    if (f.type === "attachment") {
      const mt = f.acceptedMediaTypes;
      if (!Array.isArray(mt) || mt.length === 0 || new Set(mt).size !== mt.length || mt.some((t) => !(MEDIA_TYPES as readonly string[]).includes(t)))
        issues.push(issue("ATTACHMENT_MEDIA_TYPES_INVALID", path + ".acceptedMediaTypes", { key: f.key }));
      if (!Number.isInteger(f.maxBytes) || (f.maxBytes as number) < 1 || (f.maxBytes as number) > MAX_ATTACHMENT_BYTES)
        issues.push(issue("ATTACHMENT_MAX_BYTES_INVALID", path + ".maxBytes", { key: f.key }));
      if (f.pasteAllowed) issues.push(issue("PASTE_NOT_ALLOWED", path + ".pasteAllowed", { key: f.key }));
    } else {
      if (f.acceptedMediaTypes !== undefined) issues.push(issue("NON_ATTACHMENT_MEDIA_TYPES", path + ".acceptedMediaTypes", { key: f.key }));
      if (f.maxBytes !== undefined) issues.push(issue("NON_ATTACHMENT_MAX_BYTES", path + ".maxBytes", { key: f.key }));
    }
    if (f.webOnly && f.pasteAllowed) issues.push(issue("PASTE_NOT_ALLOWED", path + ".pasteAllowed", { key: f.key }));
    if (f.type === "select") {
      const opts = f.options ?? [];
      if (opts.length === 0 || new Set(opts.map((o) => o.value)).size !== opts.length)
        issues.push(issue("SELECT_OPTIONS_INVALID", path + ".options", { key: f.key }));
    } else if (f.options !== undefined) {
      issues.push(issue("NON_SELECT_OPTIONS", path + ".options", { key: f.key }));
    }
  });

  // visibleWhen：引用存在、非自身、非附件、类型一致；依赖图无环；不向代理暴露仅网页字段的条件。
  fields.forEach((f, i) => {
    const vw = f?.visibleWhen;
    if (!vw) return;
    const path = "fields[" + i + "].visibleWhen";
    if (typeof vw.key !== "string" || !["string", "number", "boolean"].includes(typeof vw.equals)) {
      issues.push(issue("VISIBLE_WHEN_INVALID", path, { key: f.key }));
      return;
    }
    const target = byKey.get(vw.key);
    if (!target) {
      issues.push(issue("VISIBLE_WHEN_UNKNOWN_KEY", path, { key: f.key, detail: vw.key }));
      return;
    }
    if (vw.key === f.key) {
      issues.push(issue("VISIBLE_WHEN_CYCLE", path, { key: f.key }));
      return;
    }
    if (target.type === "attachment") issues.push(issue("VISIBLE_WHEN_ATTACHMENT", path, { key: f.key, detail: vw.key }));
    else if (!constantMatchesType(target, vw.equals)) issues.push(issue("VISIBLE_WHEN_TYPE_MISMATCH", path, { key: f.key, detail: vw.key }));
    if (target.webOnly && !f.webOnly) issues.push(issue("VISIBLE_WHEN_WEB_ONLY_LEAK", path, { key: f.key, detail: vw.key }));
  });
  // 环检测（沿 visibleWhen 依赖向上走）
  for (const f of fields) {
    if (!f?.visibleWhen || !byKey.has(f.key)) continue;
    const seen = new Set<string>([f.key]);
    let cur: FieldDefinition | undefined = byKey.get(f.visibleWhen.key);
    while (cur) {
      if (seen.has(cur.key)) {
        if (cur.key !== f.key || f.visibleWhen.key !== f.key) issues.push(issue("VISIBLE_WHEN_CYCLE", "fields." + f.key + ".visibleWhen", { key: f.key }));
        break;
      }
      seen.add(cur.key);
      cur = cur.visibleWhen ? byKey.get(cur.visibleWhen.key) : undefined;
    }
  }

  const rules = Array.isArray(draft.rules) ? draft.rules : [];
  rules.forEach((r: RuleDefinition, i) => {
    const path = "rules[" + i + "]";
    if (!r || !RULE_OPS.includes(r.op)) {
      issues.push(issue("RULE_OP_INVALID", path + ".op"));
      return;
    }
    const spec = RULE_KEY_TYPES[r.op]!;
    if (!Array.isArray(r.keys) || r.keys.length !== spec.count || new Set(r.keys).size !== r.keys.length) {
      issues.push(issue("RULE_KEYS_INVALID", path + ".keys"));
      return;
    }
    r.keys.forEach((k, j) => {
      const target = byKey.get(k);
      if (!target) issues.push(issue("RULE_UNKNOWN_KEY", path + ".keys[" + j + "]", { detail: k }));
      else if (!spec.types[j]!.includes(target.type)) issues.push(issue("RULE_KEY_TYPE_MISMATCH", path + ".keys[" + j + "]", { key: k }));
    });
    if (typeof r.code !== "string" || !/^[A-Z][A-Z0-9_]{1,63}$/.test(r.code)) issues.push(issue("RULE_CODE_INVALID", path + ".code"));
    if (r.op === "allowedEvidence") {
      const acc = r.accepts ?? [];
      if (acc.length === 0 || new Set(acc).size !== acc.length || acc.some((a) => !(EVIDENCE_KINDS as readonly string[]).includes(a)))
        issues.push(issue("RULE_ACCEPTS_INVALID", path + ".accepts"));
    } else if (r.accepts !== undefined) {
      issues.push(issue("RULE_ACCEPTS_UNEXPECTED", path + ".accepts"));
    }
  });
  void LOCALES;
  return dedupe(issues);
}

function dedupe(list: DefinitionIssue[]): DefinitionIssue[] {
  const seen = new Set<string>();
  return list.filter((x) => {
    const k = x.code + "|" + x.path + "|" + (x.key ?? "");
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** 字段在给定答案下是否显示；被隐藏的字段不必填，也不进入快照或代理响应。 */
export function isFieldVisible(draft: Pick<FormDraft, "fields">, key: string, answers: Record<string, unknown>, depth = 0): boolean {
  const f = draft.fields.find((x) => x.key === key);
  if (!f || !f.visibleWhen || depth > draft.fields.length) return Boolean(f);
  if (!isFieldVisible(draft, f.visibleWhen.key, answers, depth + 1)) return false;
  return answers[f.visibleWhen.key] === f.visibleWhen.equals;
}
