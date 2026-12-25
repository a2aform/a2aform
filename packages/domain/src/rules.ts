import {
  WARNING_CODES,
  type AttachmentLookup,
  type CaseState,
  type FieldCondition,
  type FieldDefinition,
  type FormDefinition,
  type PrecheckIssue,
  type PrecheckIssueCode,
  type PrecheckResult,
} from "./types.ts";
import { checkSafePattern } from "../../forms/src/safe-pattern.ts";

type RuleDefinition = FormDefinition["rules"][number];

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Strict YYYY-MM-DD calendar date check matching Python's date.fromisoformat(s).isoformat() == s.
 */
export function isStrictIsoDate(value: string): boolean {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/**
 * Evaluates a declarative field/rule condition against current case data.
 */
export function evaluateCondition(
  condition: FieldCondition | undefined,
  data: Readonly<Record<string, string>>,
): boolean {
  if (!condition) return true;
  const raw = data[condition.key];
  switch (condition.op) {
    case "present":
      return typeof raw === "string" && raw.trim().length > 0;
    case "equals":
      return raw === String(condition.value ?? "");
    case "notEquals":
      return raw !== String(condition.value ?? "");
    case "in":
      return (
        typeof raw === "string" &&
        Array.isArray(condition.value) &&
        condition.value.includes(raw)
      );
    default:
      return false;
  }
}

export function getActiveFields(
  form: FormDefinition,
  data: Readonly<Record<string, string>>,
): readonly FieldDefinition[] {
  return form.fields.filter((f) => evaluateCondition(f.visibleWhen, data));
}

export function isFieldRequired(
  field: FieldDefinition,
  data: Readonly<Record<string, string>>,
): boolean {
  if (field.required) return true;
  if (field.requiredWhen) return evaluateCondition(field.requiredWhen, data);
  return false;
}

/**
 * Pure server-side precheck engine.
 * Evaluates replacement requirements, missing required fields, manual review warnings,
 * attachment catalog & safety checks, declarative form rules, and field-level validations.
 * Does NOT mutate state or increment business version.
 */
export function evaluatePrecheck(
  state: CaseState,
  form: FormDefinition,
  lookupAttachment: AttachmentLookup,
  precheckId = "pc_0",
): PrecheckResult {
  const data = state.data;
  const issues: Record<string, PrecheckIssueCode> = {};

  const activeFields = getActiveFields(form, data);
  const fieldByKey = new Map<string, FieldDefinition>();
  for (const field of activeFields) {
    fieldByKey.set(field.key, field);
  }

  // 1. Replacement check for partial correction rounds
  if (state.hasOriginals) {
    for (const [key, oldVal] of Object.entries(state.originals)) {
      if (data[key] === oldVal) {
        issues[key] = "REPLACEMENT_REQUIRED";
      }
    }
  }

  // 2. Required field check (static + conditional requiredWhen)
  for (const field of activeFields) {
    if (field.type === "group") continue;
    if (isFieldRequired(field, data) && !(field.key in data)) {
      issues[field.key] = "MISSING";
    }
  }

  // 3. Manual review exception warning for missing manual-review-eligible field (default: signedProof)
  const manualKey = form.manualReviewFieldKey ?? "signedProof";
  if (
    form.allowManualReview &&
    state.manualReviewReason === "alternativeUnavailable" &&
    !(manualKey in data)
  ) {
    issues[manualKey] = "MANUAL_REVIEW_REQUESTED";
  }

  // 4. Attachment existence & safety scan check
  for (const field of activeFields) {
    if (field.type !== "attachment") continue;
    const attachmentId = data[field.key];
    if (attachmentId === undefined) continue;
    const meta = lookupAttachment(field.key, attachmentId);
    if (!meta) {
      issues[field.key] = "INVALID_ATTACHMENT";
    } else if (meta.scanStatus === "REJECTED") {
      issues[field.key] = "UNSAFE_ATTACHMENT";
    }
  }

  // 5. Field-level format & value checks (including repeated groups)
  for (const field of activeFields) {
    if (field.type === "group") {
      let rawGroup: unknown;
      if (state.groupData && field.key in state.groupData) {
        rawGroup = state.groupData[field.key];
      } else if (field.key in data) {
        try {
          rawGroup = JSON.parse(data[field.key]!);
        } catch {
          rawGroup = data[field.key];
        }
      }
      const minItems = field.minItems ?? (isFieldRequired(field, data) ? 1 : 0);
      if (rawGroup === undefined || rawGroup === null) {
        if (minItems > 0) issues[field.key] = "TOO_FEW_ITEMS";
        continue;
      }
      if (!Array.isArray(rawGroup)) {
        issues[field.key] = "INVALID_VALUE";
        continue;
      }
      if (rawGroup.length < minItems) {
        issues[field.key] = "TOO_FEW_ITEMS";
      } else if (field.maxItems !== undefined && rawGroup.length > field.maxItems) {
        issues[field.key] = "TOO_MANY_ITEMS";
      }
      const children = field.fields ?? [];
      for (let i = 0; i < rawGroup.length; i++) {
        const item = rawGroup[i];
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          issues[`${field.key}[${i}]`] = "INVALID_VALUE";
          continue;
        }
        const rec = item as Record<string, unknown>;
        for (const child of children) {
          const itemKey = `${field.key}[${i}].${child.key}`;
          if (child.type === "attachment") {
            const attId = data[itemKey];
            if (!attId) {
              if (child.required) issues[itemKey] = "MISSING";
            } else {
              const meta = lookupAttachment(itemKey, attId);
              if (!meta || meta.scanStatus === "PENDING") {
                issues[itemKey] = "INVALID_ATTACHMENT";
              } else if (meta.scanStatus === "REJECTED") {
                issues[itemKey] = "UNSAFE_ATTACHMENT";
              }
            }
            continue;
          }
          const rawVal = rec[child.key];
          const isEmpty =
            rawVal === undefined ||
            rawVal === null ||
            (typeof rawVal === "string" && rawVal.trim() === "");
          if (isEmpty) {
            if (child.required) issues[itemKey] = "MISSING";
            continue;
          }
          if (child.type === "date") {
            if (typeof rawVal !== "string" || !isStrictIsoDate(rawVal)) {
              issues[itemKey] = "INVALID_DATE";
            }
          } else if (child.type === "number") {
            const num = typeof rawVal === "number" ? rawVal : Number(rawVal);
            if (typeof rawVal === "boolean" || !Number.isFinite(num)) {
              issues[itemKey] = "INVALID_VALUE";
            }
          } else if (child.type === "boolean") {
            if (typeof rawVal !== "boolean" && rawVal !== "true" && rawVal !== "false") {
              issues[itemKey] = "INVALID_VALUE";
            }
          } else if (child.type === "select") {
            if (typeof rawVal !== "string" || (child.options && !child.options.includes(rawVal))) {
              issues[itemKey] = "INVALID_VALUE";
            }
          } else if (child.type === "text" || child.type === "textarea") {
            if (typeof rawVal !== "string") {
              issues[itemKey] = "INVALID_VALUE";
            }
          }
        }
      }
      continue;
    }
    const value = data[field.key];
    if (value === undefined) continue;
    if (field.type === "date") {
      if (!isStrictIsoDate(value)) {
        issues[field.key] = "INVALID_DATE";
      }
    } else if (field.type === "select" && field.options && !field.options.includes(value)) {
      issues[field.key] = "INVALID_VALUE";
    } else if (field.type === "text" || field.type === "textarea") {
      if (field.minLength !== undefined && value.length < field.minLength) {
        issues[field.key] = "INVALID_VALUE";
      } else if (field.maxLength !== undefined && value.length > field.maxLength) {
        issues[field.key] = "INVALID_VALUE";
      } else if (field.pattern !== undefined && !new RegExp(field.pattern).test(value)) {
        issues[field.key] = "INVALID_VALUE";
      }
    }
  }

  // 6. Declarative form rules
  for (const rule of form.rules) {
    if (isGenericOp(rule.op)) {
      evaluateGenericRule(rule as GenericRule, {
        data,
        issues,
        activeKeys: new Set(activeFields.map((f) => f.key)),
        fieldByKey: new Map(form.fields.map((f) => [f.key, f])),
        visible: (k) => activeFields.some((f) => f.key === k),
        lookupAttachment,
      });
      continue;
    }
    if (!evaluateCondition(("when" in rule ? rule.when : undefined), data)) continue;

    if (rule.op === "requiredIf") {
      const targetKey = rule.keys[0];
      if (!(targetKey in data) && !(targetKey in issues)) {
        issues[targetKey] = rule.code ?? "MISSING";
      }
      continue;
    }

    if (rule.op === "dateOrder") {
      const [startKey, endKey] = rule.keys;
      const startVal = data[startKey];
      const endVal = data[endKey];
      if (
        startVal !== undefined &&
        endVal !== undefined &&
        !(startKey in issues) &&
        !(endKey in issues) &&
        startVal > endVal
      ) {
        issues[endKey] = rule.code;
      }
      continue;
    }

    if (rule.op === "allowedEvidence") {
      const targetKey = rule.keys[0];
      const attachmentId = data[targetKey];
      if (attachmentId === undefined) continue;
      if (issues[targetKey] === "INVALID_ATTACHMENT" || issues[targetKey] === "UNSAFE_ATTACHMENT") {
        continue;
      }
      const meta = lookupAttachment(targetKey, attachmentId);
      if (meta?.evidenceType !== undefined && !rule.accepts.includes(meta.evidenceType)) {
        issues[targetKey] = rule.code;
      }
      continue;
    }

    if (rule.op === "matchingDocumentNumber") {
      const [sourceFieldKey, ...attachmentKeys] = rule.keys;
      const expectedNumber = data[sourceFieldKey];
      if (expectedNumber === undefined) continue;
      for (const attKey of attachmentKeys) {
        const attachmentId = data[attKey];
        if (attachmentId === undefined) continue;
        if (
          issues[attKey] === "INVALID_ATTACHMENT" ||
          issues[attKey] === "UNSAFE_ATTACHMENT" ||
          issues[attKey] === "EVIDENCE_NOT_ACCEPTED"
        ) {
          continue;
        }
        const meta = lookupAttachment(attKey, attachmentId);
        if (meta && meta.documentNumber !== undefined && meta.documentNumber !== expectedNumber) {
          issues[attKey] = rule.code;
        }
      }
      continue;
    }

    if (rule.op === "allPartiesSigned") {
      const targetKey = rule.keys[0];
      const attachmentId = data[targetKey];
      if (attachmentId === undefined) continue;
      // Preserve higher-priority blocking errors (invalid/unsafe/evidence/mismatch)
      const existing = issues[targetKey];
      if (
        existing === "INVALID_ATTACHMENT" ||
        existing === "UNSAFE_ATTACHMENT" ||
        existing === "EVIDENCE_NOT_ACCEPTED" ||
        existing === "LEASE_NO_MISMATCH"
      ) {
        continue;
      }
      const meta = lookupAttachment(targetKey, attachmentId);
      if (!meta) continue;
      if (meta.allPartiesSigned === false) {
        issues[targetKey] = rule.code;
      } else if (meta.allPartiesSigned === null) {
        // Blurry / unreadable proof: do NOT overwrite REPLACEMENT_REQUIRED
        if (!(targetKey in issues)) {
          issues[targetKey] = "REVIEW_REQUIRED";
        }
      }
    }
  }

  const issueList: PrecheckIssue[] = Object.entries(issues).map(([key, code]) => ({
    key,
    code,
    severity: WARNING_CODES.has(code) ? "WARNING" : "BLOCKING",
  }));

  const passed = issueList.every((issue) => issue.severity === "WARNING");

  return {
    precheckId,
    version: state.version,
    passed,
    issues: issueList,
    issueMap: issues,
  };
}


// ---------------------------------------------------------------------------
// Generic, definition-driven rules
// ---------------------------------------------------------------------------

type GenericRule = Extract<RuleDefinition, { op: "required" | "format" | "length" | "numericRange" | "pattern" | "compare" | "requiredWhen" | "attachmentMatchesField" }>;

const GENERIC_OPS: ReadonlySet<string> = new Set(["required", "format", "length", "numericRange", "pattern", "compare", "requiredWhen", "attachmentMatchesField"]);

export function isGenericOp(op: string): boolean {
  return GENERIC_OPS.has(op);
}

const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_\x60{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const PHONE_RE = /^\+?[0-9][0-9 ().-]{4,24}[0-9]$/;
const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CHECK = "10X98765432";

export function isValidEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_RE.test(value);
}

export function isValidPhone(value: string): boolean {
  if (!PHONE_RE.test(value)) return false;
  const digits = value.replace(/\D/g, "").length;
  return digits >= 6 && digits <= 15;
}

/** 18 位居民身份证号（含校验码）或 15 位旧号；也接受 6–20 位字母数字证件号（护照等）。 */
export function isValidIdNumber(value: string): boolean {
  const v = value.normalize("NFKC").trim().toUpperCase();
  if (/^\d{17}[\dX]$/.test(v)) {
    if (!isStrictIsoDate(v.slice(6, 10) + "-" + v.slice(10, 12) + "-" + v.slice(12, 14))) return false;
    let sum = 0;
    for (let i = 0; i < 17; i++) sum += Number(v[i]) * ID_WEIGHTS[i]!;
    return ID_CHECK[sum % 11] === v[17];
  }
  if (/^\d{15}$/.test(v)) return isStrictIsoDate("19" + v.slice(6, 8) + "-" + v.slice(8, 10) + "-" + v.slice(10, 12));
  return /^[A-Z0-9]{6,20}$/.test(v) && /\d/.test(v);
}

export function checkFormat(format: string | undefined, value: string): boolean {
  if (format === "email") return isValidEmail(value);
  if (format === "phone") return isValidPhone(value);
  if (format === "idNumber") return isValidIdNumber(value);
  return true;
}

const NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

function toNumber(value: string): number | null {
  const v = value.normalize("NFKC").trim();
  if (!NUMBER_RE.test(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function isEmpty(value: string | undefined): boolean {
  return value === undefined || value.trim() === "";
}

const BLOCKING_ATTACHMENT_CODES: ReadonlySet<string> = new Set(["INVALID_ATTACHMENT", "UNSAFE_ATTACHMENT", "EVIDENCE_NOT_ACCEPTED"]);

interface GenericCtx {
  data: Readonly<Record<string, string>>;
  issues: Record<string, PrecheckIssueCode>;
  activeKeys: Set<string>;
  fieldByKey: Map<string, FieldDefinition>;
  visible: (key: string) => boolean;
  lookupAttachment: AttachmentLookup;
}

function compareValues(a: string, b: string, typeA: string | undefined, typeB: string | undefined): number | null {
  if (typeA === "date" || typeB === "date" || (isStrictIsoDate(a) && isStrictIsoDate(b))) {
    if (!isStrictIsoDate(a) || !isStrictIsoDate(b)) return null;
    return a === b ? 0 : a < b ? -1 : 1;
  }
  const na = toNumber(a);
  const nb = toNumber(b);
  if (na !== null && nb !== null) return na === nb ? 0 : na < nb ? -1 : 1;
  if (typeA === "number" || typeB === "number") return null;
  const x = a.normalize("NFKC").trim();
  const y = b.normalize("NFKC").trim();
  return x === y ? 0 : x < y ? -1 : 1;
}

function evaluateGenericRule(rule: GenericRule, ctx: GenericCtx): void {
  const { data, issues } = ctx;
  const key = rule.keys[0];
  if (!key) return;
  const setIssue = (k: string, code: PrecheckIssueCode) => {
    if (!(k in issues)) issues[k] = code;
  };

  if (rule.op === "required") {
    if (!ctx.visible(key)) return;
    if (isEmpty(data[key])) setIssue(key, rule.code || "MISSING");
    return;
  }

  if (rule.op === "requiredWhen") {
    if (!ctx.visible(key) || !rule.requiredWhen) return;
    const cond = rule.requiredWhen;
    if (!ctx.visible(cond.key)) return;
    const actual = data[cond.key];
    if (actual === undefined || actual !== String(cond.equals)) return;
    if (isEmpty(data[key])) setIssue(key, rule.code || "MISSING");
    return;
  }

  if (rule.op === "attachmentMatchesField") {
    const expected = data[key];
    if (isEmpty(expected)) return;
    for (const attKey of rule.keys.slice(1)) {
      const id = data[attKey];
      if (id === undefined || !ctx.visible(attKey)) continue;
      if (BLOCKING_ATTACHMENT_CODES.has(issues[attKey] ?? "")) continue;
      const meta = ctx.lookupAttachment(attKey, id);
      const docNo = meta?.documentNumber;
      if (meta && typeof docNo === "string" && docNo.trim() !== "" && normalizeDocNo(docNo) !== normalizeDocNo(expected!)) {
        setIssue(attKey, rule.code);
      }
    }
    return;
  }

  if (!ctx.visible(key)) return;
  const value = data[key];
  if (isEmpty(value)) return;
  const v = value!;

  switch (rule.op) {
    case "format":
      if (!checkFormat(rule.format, v.trim())) setIssue(key, rule.code);
      return;
    case "length": {
      const len = [...v].length;
      if (rule.minLength !== undefined && len < rule.minLength) setIssue(key, rule.code);
      else if (rule.maxLength !== undefined && len > rule.maxLength) setIssue(key, rule.code);
      return;
    }
    case "numericRange": {
      const n = toNumber(v);
      if (n === null) {
        setIssue(key, rule.code);
        return;
      }
      if (rule.min !== undefined && n < rule.min) setIssue(key, rule.code);
      else if (rule.max !== undefined && n > rule.max) setIssue(key, rule.code);
      return;
    }
    case "pattern": {
      if (!rule.pattern || !checkSafePattern(rule.pattern).ok) return;
      if (!safeTest(rule.pattern, v)) setIssue(key, rule.code);
      return;
    }
    case "compare": {
      const other = rule.keys[1];
      if (!other || !ctx.visible(other)) return;
      const b = data[other];
      if (isEmpty(b)) return;
      const ta = ctx.fieldByKey.get(key)?.type;
      const tb = ctx.fieldByKey.get(other)?.type;
      const c = compareValues(v, b!, ta, tb);
      const op = rule.compare ?? "eq";
      let ok: boolean;
      if (c === null) ok = false;
      else if (op === "eq") ok = c === 0;
      else if (op === "neq") ok = c !== 0;
      else if (op === "lt") ok = c < 0;
      else if (op === "lte") ok = c <= 0;
      else if (op === "gt") ok = c > 0;
      else ok = c >= 0;
      if (!ok) setIssue(key, rule.code);
      return;
    }
  }
}

export function normalizeDocNo(v: string): string {
  return v
    .normalize("NFKC")
    .replace(/[‐‑‒–—―]/g, "-")
    .replace(/\s+/g, "")
    .toUpperCase();
}

function safeTest(pattern: string, value: string): boolean {
  if (value.length > 256) return false;
  try {
    return new RegExp("^(?:" + pattern + ")$", "u").test(value);
  } catch {
    return false;
  }
}
