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

  // 5. Field-level format & value checks
  for (const field of activeFields) {
    const value = data[field.key];
    if (value === undefined) continue;
    if (field.type === "date") {
      if (!isStrictIsoDate(value)) {
        issues[field.key] = "INVALID_DATE";
      }
    } else if (field.type === "select" && field.options && !field.options.includes(value)) {
      issues[field.key] = "INVALID_VALUE";
    } else if (field.type === "text") {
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
    if (!evaluateCondition(rule.when, data)) continue;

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
