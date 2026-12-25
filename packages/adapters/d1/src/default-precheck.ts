import type { PrecheckContext, PrecheckIssue } from "./types.ts";
import { resolveManualReviewFieldKey } from "../../../forms/src/runtime.ts";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === value;
}

function isFieldVisible(
  field: PrecheckContext["manifest"]["fields"][number],
  fields: PrecheckContext["fields"],
): boolean {
  if (!field.visibleWhen) return true;
  return fields[field.visibleWhen.key] === field.visibleWhen.equals;
}

/**
 * Default deterministic precheck evaluator aligned with reference/flow.py and contracts/openapi.yaml.
 * Can be replaced by G01's packages/domain evaluator via D1CaseRepository options.
 */
export function defaultPrecheckEvaluator(ctx: PrecheckContext): PrecheckIssue[] {
  const { manifest, fields, attachments, manualReviewReason, correctionOriginals } = ctx;
  const issues: PrecheckIssue[] = [];
  const manualKey = resolveManualReviewFieldKey(manifest);
  const issueByKey = new Map<string, PrecheckIssue>();

  const pushIssue = (issue: PrecheckIssue) => {
    issues.push(issue);
    if (issue.key && !issueByKey.has(issue.key)) {
      issueByKey.set(issue.key, issue);
    }
  };

  // 1. Replacement required for correction keys that have not changed since source submission
  if (correctionOriginals) {
    for (const [key, oldVal] of Object.entries(correctionOriginals)) {
      const fieldDef = manifest.fields.find((f) => f.key === key);
      if (!fieldDef) continue;
      const currentVal =
        fieldDef.type === "attachment" ? (attachments[key]?.attachmentId ?? null) : (fields[key] ?? null);
      const manualOverride =
        key === manualKey &&
        currentVal === null &&
        manualReviewReason === "alternativeUnavailable" &&
        Boolean(manifest.allowManualReview);
      if (currentVal === oldVal && !manualOverride) {
        pushIssue({
          key,
          code: "REPLACEMENT_REQUIRED",
          severity: "BLOCKING",
          message: `Field "${key}" must be updated for this correction.`,
          suggestion: `Please update or replace "${key}" before resubmitting.`,
        });
      }
    }
  }

  // 2. Required visible fields & attachments
  for (const field of manifest.fields) {
    if (!isFieldVisible(field, fields)) continue;
    if (field.type === "attachment") {
      const att = attachments[field.key];
      if (!att) {
        if (field.key === manualKey && manualReviewReason === "alternativeUnavailable" && manifest.allowManualReview) {
          pushIssue({
            key: field.key,
            code: "MANUAL_REVIEW_REQUESTED",
            severity: "WARNING",
            message: "Signed proof is missing; applicant requested manual review.",
            suggestion: "You may proceed to personal confirmation for manual review.",
          });
        } else if (field.required) {
          pushIssue({
            key: field.key,
            code: "MISSING",
            severity: "BLOCKING",
            message: `Required attachment "${field.key}" is missing.`,
            suggestion: `Please upload "${field.label}".`,
          });
        }
      } else if (att.state !== "READY") {
        pushIssue({
          key: field.key,
          code: "INVALID_ATTACHMENT",
          severity: "BLOCKING",
          message: `Attachment "${field.key}" is not ready.`,
          suggestion: `Please re-upload a valid file for "${field.label}".`,
        });
      }
    } else if (field.type === "group") {
      const val = fields[field.key];
      const minItems = field.minItems ?? (field.required ? 1 : 0);
      if (val === undefined || val === null) {
        if (minItems > 0) {
          pushIssue({
            key: field.key,
            code: "TOO_FEW_ITEMS",
            severity: "BLOCKING",
            message: `Group "${field.key}" requires at least ${minItems} item(s).`,
            suggestion: `Add at least ${minItems} item(s) to "${field.label}".`,
          });
        }
      } else if (!Array.isArray(val)) {
        pushIssue({
          key: field.key,
          code: "INVALID_VALUE",
          severity: "BLOCKING",
          message: `Group "${field.key}" must be a list of items.`,
          suggestion: `Enter valid items for "${field.label}".`,
        });
      } else {
        if (val.length < minItems) {
          pushIssue({
            key: field.key,
            code: "TOO_FEW_ITEMS",
            severity: "BLOCKING",
            message: `Group "${field.key}" requires at least ${minItems} item(s).`,
            suggestion: `Add at least ${minItems} item(s) to "${field.label}".`,
          });
        } else if (field.maxItems !== undefined && val.length > field.maxItems) {
          pushIssue({
            key: field.key,
            code: "TOO_MANY_ITEMS",
            severity: "BLOCKING",
            message: `Group "${field.key}" allows at most ${field.maxItems} item(s).`,
            suggestion: `Remove extra items from "${field.label}".`,
          });
        }
        for (let i = 0; i < val.length; i++) {
          const item = val[i];
          if (!item || typeof item !== "object" || Array.isArray(item)) {
            pushIssue({
              key: `${field.key}[${i}]`,
              code: "INVALID_VALUE",
              severity: "BLOCKING",
              message: `Item #${i + 1} in "${field.label}" is invalid.`,
              suggestion: `Review item #${i + 1} in "${field.label}".`,
            });
            continue;
          }
          for (const child of field.fields ?? []) {
            const itemKey = `${field.key}[${i}].${child.key}`;
            if (child.type === "attachment") {
              const att = attachments[itemKey];
              if (!att) {
                if (child.required) {
                  pushIssue({
                    key: itemKey,
                    code: "MISSING",
                    severity: "BLOCKING",
                    message: `Required attachment "${child.label}" in item #${i + 1} is missing.`,
                    suggestion: `Please upload "${child.label}" for item #${i + 1}.`,
                  });
                }
              } else if (att.state !== "READY") {
                pushIssue({
                  key: itemKey,
                  code: "INVALID_ATTACHMENT",
                  severity: "BLOCKING",
                  message: `Attachment "${child.label}" in item #${i + 1} is not ready.`,
                  suggestion: `Please re-upload a valid file for "${child.label}" in item #${i + 1}.`,
                });
              }
              continue;
            }
            const cVal = item[child.key];
            const cEmpty = cVal === undefined || cVal === null || (typeof cVal === "string" && cVal.trim() === "");
            if (cEmpty) {
              if (child.required) {
                pushIssue({
                  key: itemKey,
                  code: "MISSING",
                  severity: "BLOCKING",
                  message: `Required field "${child.label}" in item #${i + 1} is missing.`,
                  suggestion: `Fill in "${child.label}" for item #${i + 1}.`,
                });
              }
            } else if (child.type === "date" && !isValidIsoDate(cVal)) {
              pushIssue({
                key: itemKey,
                code: "INVALID_DATE",
                severity: "BLOCKING",
                message: `Field "${child.label}" in item #${i + 1} must be a valid YYYY-MM-DD date.`,
                suggestion: `Use YYYY-MM-DD format for "${child.label}" in item #${i + 1}.`,
              });
            } else if (child.type === "number" && (typeof cVal === "boolean" || !Number.isFinite(Number(cVal)))) {
              pushIssue({
                key: itemKey,
                code: "INVALID_VALUE",
                severity: "BLOCKING",
                message: `Field "${child.label}" in item #${i + 1} must be a valid number.`,
                suggestion: `Enter a valid number for "${child.label}" in item #${i + 1}.`,
              });
            } else if (child.type === "select" && child.options && !child.options.some((o) => o.value === cVal)) {
              pushIssue({
                key: itemKey,
                code: "INVALID_VALUE",
                severity: "BLOCKING",
                message: `Field "${child.label}" in item #${i + 1} has an invalid selection.`,
                suggestion: `Choose a valid option for "${child.label}" in item #${i + 1}.`,
              });
            }
          }
        }
      }
    } else {
      const val = fields[field.key];
      const empty = val === undefined || val === null || (typeof val === "string" && val.trim() === "");
      if (empty) {
        if (field.required) {
          pushIssue({
            key: field.key,
            code: "MISSING",
            severity: "BLOCKING",
            message: `Required field "${field.key}" is missing.`,
            suggestion: `Please fill in "${field.label}".`,
          });
        }
      } else if (field.type === "date" && !isValidIsoDate(val)) {
        pushIssue({
          key: field.key,
          code: "INVALID_DATE",
          severity: "BLOCKING",
          message: `Field "${field.key}" must be a valid YYYY-MM-DD date.`,
          suggestion: `Use YYYY-MM-DD format for "${field.label}".`,
        });
      }
    }
  }

  // 3. Cross-field & attachment rules
  for (const rule of manifest.rules ?? []) {
    if (rule.op === "dateOrder" && rule.keys.length === 2) {
      const [startKey, endKey] = rule.keys;
      if (!startKey || !endKey) continue;
      const startVal = fields[startKey];
      const endVal = fields[endKey];
      if (isValidIsoDate(startVal) && isValidIsoDate(endVal) && startVal > endVal) {
        pushIssue({
          key: endKey,
          code: rule.code,
          severity: "BLOCKING",
          message: `Date "${endKey}" cannot be earlier than "${startKey}".`,
          suggestion: `Adjust "${startKey}" or "${endKey}" so the date range is valid.`,
        });
      }
    } else if (rule.op === "allowedEvidence") {
      const accepts = new Set(rule.accepts ?? []);
      for (const key of rule.keys) {
        const att = attachments[key];
        const kind = att?.extracted?.evidenceKind;
        if (att && typeof kind === "string" && accepts.size > 0 && !accepts.has(kind as never)) {
          pushIssue({
            key,
            code: rule.code,
            severity: "BLOCKING",
            message: `Evidence type for "${key}" is not accepted.`,
            suggestion: `Upload an accepted evidence document for "${key}".`,
          });
        }
      }
    } else if (rule.op === "matchingDocumentNumber" && rule.keys.length >= 2) {
      const [numberKey, ...attKeys] = rule.keys;
      if (!numberKey) continue;
      const expectedNo = fields[numberKey];
      if (typeof expectedNo === "string" && expectedNo.trim() !== "") {
        for (const attKey of attKeys) {
          const att = attachments[attKey];
          const docNo = att?.extracted?.documentNo;
          if (att && typeof docNo === "string" && docNo !== expectedNo) {
            pushIssue({
              key: attKey,
              code: rule.code,
              severity: "BLOCKING",
              message: `Document number on "${attKey}" does not match "${numberKey}".`,
              suggestion: `Replace only "${attKey}" with a document matching "${expectedNo}".`,
            });
          }
        }
      }
    } else if (rule.op === "allPartiesSigned") {
      for (const key of rule.keys) {
        const att = attachments[key];
        if (!att) continue;
        const signed = att.extracted?.allPartiesSigned;
        if (signed === false) {
          pushIssue({
            key,
            code: rule.code,
            severity: "BLOCKING",
            message: `Signatures on "${key}" are incomplete.`,
            suggestion: `Upload proof showing all required parties have signed.`,
          });
        } else if (signed === null && !issueByKey.has(key)) {
          pushIssue({
            key,
            code: "REVIEW_REQUIRED",
            severity: "WARNING",
            message: `Signatures on "${key}" could not be automatically verified.`,
            suggestion: `Double-check clarity or proceed to human review.`,
          });
        }
      }
    }
  }

  return issues;
}
