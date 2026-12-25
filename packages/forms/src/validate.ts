// A2A Form · G05 · 表单草案结构校验：重复键、循环条件、不存在的引用、类型与附件限制。
import {
  EVIDENCE_KINDS,
  FIELD_TYPES,
  GROUP_CHILD_FIELD_TYPES,
  LOCALES,
  MAX_ATTACHMENT_BYTES,
  MAX_GROUP_ITEMS,
  MEDIA_TYPES,
  COMPARE_OPS,
  LEGACY_RULE_OPS,
  RULE_OPS,
  VALUE_FORMATS,
  isLocale,
  type FieldDefinition,
  type FormDraft,
  type RuleDefinition,
} from "./model.ts";
import { checkSafePattern } from "./safe-pattern.ts";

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

/** 单行文本与多行文本（textarea）的值都是字符串，长度、格式、正则规则同样适用。 */
function isTextLike(type: string): boolean {
  return type === "text" || type === "textarea";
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
    case "textarea":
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
    if (f.type === "group") {
      if (f.pasteAllowed) issues.push(issue("PASTE_NOT_ALLOWED", path + ".pasteAllowed", { key: f.key }));
      if (f.minItems !== undefined) {
        if (!Number.isInteger(f.minItems) || f.minItems < 0 || f.minItems > MAX_GROUP_ITEMS || (f.required && f.minItems === 0)) {
          issues.push(issue("GROUP_MIN_ITEMS_INVALID", path + ".minItems", { key: f.key }));
        }
      }
      if (f.maxItems !== undefined) {
        if (!Number.isInteger(f.maxItems) || f.maxItems < 1 || f.maxItems > MAX_GROUP_ITEMS) {
          issues.push(issue("GROUP_MAX_ITEMS_INVALID", path + ".maxItems", { key: f.key }));
        }
      }
      const effMin = f.minItems ?? (f.required ? 1 : 0);
      if (f.maxItems !== undefined && Number.isInteger(f.maxItems) && effMin > f.maxItems) {
        issues.push(issue("GROUP_MAX_ITEMS_INVALID", path + ".maxItems", { key: f.key }));
      }
      const children = Array.isArray(f.fields) ? f.fields : [];
      if (children.length === 0) {
        issues.push(issue("GROUP_FIELDS_EMPTY", path + ".fields", { key: f.key }));
      } else {
        const childByKey = new Set<string>();
        children.forEach((c, j) => {
          const cPath = path + ".fields[" + j + "]";
          if (!c || typeof c.key !== "string" || !FIELD_KEY.test(c.key)) {
            issues.push(issue("FIELD_KEY_INVALID", cPath + ".key", { key: c?.key }));
            return;
          }
          if (childByKey.has(c.key)) issues.push(issue("FIELD_KEY_DUPLICATE", cPath + ".key", { key: c.key }));
          else childByKey.add(c.key);
          if (c.type === "group") {
            issues.push(issue("GROUP_NESTED_NOT_SUPPORTED", cPath + ".type", { key: c.key }));
          } else if (!(GROUP_CHILD_FIELD_TYPES as readonly string[]).includes(c.type)) {
            issues.push(issue("GROUP_CHILD_TYPE_INVALID", cPath + ".type", { key: c.key }));
          }
          if (typeof c.required !== "boolean") issues.push(issue("FIELD_REQUIRED_INVALID", cPath + ".required", { key: c.key }));
          if (typeof c.webOnly !== "boolean") issues.push(issue("FIELD_WEBONLY_INVALID", cPath + ".webOnly", { key: c.key }));
          if (c.type === "attachment") {
            const mt = c.acceptedMediaTypes;
            if (!Array.isArray(mt) || mt.length === 0 || new Set(mt).size !== mt.length || mt.some((t) => !(MEDIA_TYPES as readonly string[]).includes(t))) {
              issues.push(issue("ATTACHMENT_MEDIA_TYPES_INVALID", cPath + ".acceptedMediaTypes", { key: c.key }));
            }
            if (!Number.isInteger(c.maxBytes) || (c.maxBytes as number) < 1 || (c.maxBytes as number) > MAX_ATTACHMENT_BYTES) {
              issues.push(issue("ATTACHMENT_MAX_BYTES_INVALID", cPath + ".maxBytes", { key: c.key }));
            }
            if (c.pasteAllowed) issues.push(issue("PASTE_NOT_ALLOWED", cPath + ".pasteAllowed", { key: c.key }));
          } else {
            if (c.acceptedMediaTypes !== undefined) issues.push(issue("NON_ATTACHMENT_MEDIA_TYPES", cPath + ".acceptedMediaTypes", { key: c.key }));
            if (c.maxBytes !== undefined) issues.push(issue("NON_ATTACHMENT_MAX_BYTES", cPath + ".maxBytes", { key: c.key }));
          }
          if (c.webOnly && c.pasteAllowed) issues.push(issue("PASTE_NOT_ALLOWED", cPath + ".pasteAllowed", { key: c.key }));
          if (c.fields !== undefined || c.minItems !== undefined || c.maxItems !== undefined) {
            issues.push(issue("NON_GROUP_PROPS", cPath, { key: c.key }));
          }
          if (c.visibleWhen !== undefined) {
            issues.push(issue("GROUP_CHILD_VISIBLE_WHEN_UNSUPPORTED", cPath + ".visibleWhen", { key: c.key }));
          }
          if (c.type === "select") {
            const opts = c.options ?? [];
            if (opts.length === 0 || new Set(opts.map((o) => o.value)).size !== opts.length) {
              issues.push(issue("SELECT_OPTIONS_INVALID", cPath + ".options", { key: c.key }));
            }
          } else if (c.options !== undefined) {
            issues.push(issue("NON_SELECT_OPTIONS", cPath + ".options", { key: c.key }));
          }
        });
      }
    } else if (f.fields !== undefined || f.minItems !== undefined || f.maxItems !== undefined) {
      issues.push(issue("NON_GROUP_PROPS", path, { key: f.key }));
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
    else if (target.type === "group") issues.push(issue("VISIBLE_WHEN_GROUP", path, { key: f.key, detail: vw.key }));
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

  if (draft.manualReviewFieldKey !== undefined) {
    const mf = byKey.get(draft.manualReviewFieldKey);
    if (!mf || mf.type !== "attachment") issues.push(issue("MANUAL_REVIEW_FIELD_INVALID", "manualReviewFieldKey", { detail: String(draft.manualReviewFieldKey) }));
  }

  const rules = Array.isArray(draft.rules) ? draft.rules : [];
  rules.forEach((r: RuleDefinition, i) => {
    const path = "rules[" + i + "]";
    if (r && RULE_OPS.includes(r.op) && !(LEGACY_RULE_OPS as readonly string[]).includes(r.op)) {
      validateGenericRule(r, i, byKey, issues);
      return;
    }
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
    for (const prop of GENERIC_ONLY_PROPS) if (r[prop] !== undefined) issues.push(issue("RULE_PARAM_UNEXPECTED", path + "." + prop));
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

const GENERIC_ONLY_PROPS = ["format", "minLength", "maxLength", "min", "max", "pattern", "compare", "when"] as const;

function validateGenericRule(r: RuleDefinition, i: number, byKey: Map<string, FieldDefinition>, issues: DefinitionIssue[]): void {
  const path = "rules[" + i + "]";
  if (typeof r.code !== "string" || !/^[A-Z][A-Z0-9_]{1,63}$/.test(r.code)) issues.push(issue("RULE_CODE_INVALID", path + ".code"));
  if (r.accepts !== undefined) issues.push(issue("RULE_ACCEPTS_UNEXPECTED", path + ".accepts"));
  const keys = Array.isArray(r.keys) ? r.keys : [];
  const expected = r.op === "compare" ? 2 : r.op === "attachmentMatchesField" ? -1 : 1;
  if (expected === -1 ? keys.length < 2 : keys.length !== expected) {
    issues.push(issue("RULE_KEYS_INVALID", path + ".keys"));
    return;
  }
  if (r.op !== "attachmentMatchesField" && new Set(keys).size !== keys.length) issues.push(issue("RULE_KEYS_INVALID", path + ".keys"));
  const targets = keys.map((k, j) => {
    const t = byKey.get(k);
    if (!t) issues.push(issue("RULE_UNKNOWN_KEY", path + ".keys[" + j + "]", { detail: k }));
    return t;
  });
  const allowed: Partial<Record<RuleDefinition["op"], readonly string[]>> = {
    required: [],
    format: ["format"],
    length: ["minLength", "maxLength"],
    numericRange: ["min", "max"],
    pattern: ["pattern"],
    compare: ["compare"],
    requiredWhen: ["when"],
    attachmentMatchesField: [],
  };
  for (const prop of GENERIC_ONLY_PROPS) {
    if (r[prop] !== undefined && !(allowed[r.op] ?? []).includes(prop)) issues.push(issue("RULE_PARAM_UNEXPECTED", path + "." + prop));
  }
  const t0 = targets[0];
  const valueTypes = ["text", "textarea", "number", "date", "select", "boolean"];
  switch (r.op) {
    case "required":
      if (t0 && t0.type === "group") issues.push(issue("RULE_KEY_TYPE_MISMATCH", path + ".keys[0]", { key: t0.key }));
      break;
    case "format":
      if (t0 && !isTextLike(t0.type)) issues.push(issue("RULE_KEY_TYPE_MISMATCH", path + ".keys[0]", { key: t0.key }));
      if (!(VALUE_FORMATS as readonly unknown[]).includes(r.format)) issues.push(issue("RULE_FORMAT_INVALID", path + ".format"));
      break;
    case "length": {
      if (t0 && !isTextLike(t0.type)) issues.push(issue("RULE_KEY_TYPE_MISMATCH", path + ".keys[0]", { key: t0.key }));
      const okLen = (v: unknown) => v === undefined || (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 10000);
      if (!okLen(r.minLength) || !okLen(r.maxLength) || (r.minLength === undefined && r.maxLength === undefined))
        issues.push(issue("RULE_LENGTH_INVALID", path));
      else if (r.minLength !== undefined && r.maxLength !== undefined && r.minLength > r.maxLength)
        issues.push(issue("RULE_LENGTH_INVALID", path));
      break;
    }
    case "numericRange": {
      if (t0 && t0.type !== "number" && !isTextLike(t0.type)) issues.push(issue("RULE_KEY_TYPE_MISMATCH", path + ".keys[0]", { key: t0.key }));
      const okNum = (v: unknown) => v === undefined || (typeof v === "number" && Number.isFinite(v));
      if (!okNum(r.min) || !okNum(r.max) || (r.min === undefined && r.max === undefined)) issues.push(issue("RULE_RANGE_INVALID", path));
      else if (r.min !== undefined && r.max !== undefined && r.min > r.max) issues.push(issue("RULE_RANGE_INVALID", path));
      break;
    }
    case "pattern": {
      if (t0 && !isTextLike(t0.type)) issues.push(issue("RULE_KEY_TYPE_MISMATCH", path + ".keys[0]", { key: t0.key }));
      const c = checkSafePattern(r.pattern);
      if (!c.ok) issues.push(issue("RULE_PATTERN_UNSAFE", path + ".pattern", { detail: c.reason }));
      break;
    }
    case "compare": {
      if (!(COMPARE_OPS as readonly unknown[]).includes(r.compare)) issues.push(issue("RULE_COMPARE_INVALID", path + ".compare"));
      targets.forEach((t, j) => {
        if (t && !valueTypes.includes(t.type)) issues.push(issue("RULE_KEY_TYPE_MISMATCH", path + ".keys[" + j + "]", { key: t.key }));
      });
      const [a, b] = targets;
      if (a && b && a.type !== b.type && !(["text", "textarea", "select"].includes(a.type) && ["text", "textarea", "select"].includes(b.type)))
        issues.push(issue("RULE_KEY_TYPE_MISMATCH", path + ".keys[1]", { key: b.key }));
      if (a && (a.type === "boolean" || a.type === "select") && r.compare && !["eq", "neq"].includes(r.compare))
        issues.push(issue("RULE_COMPARE_INVALID", path + ".compare"));
      break;
    }
    case "requiredWhen": {
      const w = r.when;
      if (!w || typeof w.key !== "string" || !["string", "number", "boolean"].includes(typeof w.equals)) {
        issues.push(issue("RULE_WHEN_INVALID", path + ".when"));
        break;
      }
      const target = byKey.get(w.key);
      if (!target) issues.push(issue("RULE_UNKNOWN_KEY", path + ".when.key", { detail: w.key }));
      else if (target.type === "attachment" || target.type === "group") issues.push(issue("RULE_WHEN_INVALID", path + ".when.key", { detail: w.key }));
      else if (!constantMatchesType(target, w.equals)) issues.push(issue("RULE_WHEN_TYPE_MISMATCH", path + ".when", { detail: w.key }));
      break;
    }
    case "attachmentMatchesField": {
      if (t0 && !["text", "textarea", "number", "select"].includes(t0.type)) issues.push(issue("RULE_KEY_TYPE_MISMATCH", path + ".keys[0]", { key: t0.key }));
      targets.slice(1).forEach((t, j) => {
        if (t && t.type !== "attachment") issues.push(issue("RULE_KEY_TYPE_MISMATCH", path + ".keys[" + (j + 1) + "]", { key: t.key }));
      });
      break;
    }
  }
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
