import { test } from "node:test";
import assert from "node:assert/strict";
import { blankTemplate, relocationTemplate } from "./templates.ts";
import { validateDefinition } from "./validate.ts";
import { checkSafePattern, safePatternTest } from "./safe-pattern.ts";
import { SAMPLE_FORMS } from "./samples.ts";
import { resolveManualReviewFieldKey, isSigningEvidenceField } from "./runtime.ts";
import type { FormDraft, RuleDefinition } from "./model.ts";

function blankWith(rules: RuleDefinition[]): FormDraft {
  const d = blankTemplate("generic-test");
  d.fields = [
    { key: "email", type: "text", required: false, webOnly: false, label: { en: "Email" } },
    { key: "count", type: "number", required: false, webOnly: false, label: { en: "Count" } },
    { key: "kind", type: "select", required: false, webOnly: false, label: { en: "Kind" }, options: [{ value: "a", label: { en: "A" } }] },
    { key: "doc", type: "attachment", required: false, webOnly: false, label: { en: "Doc" }, maxBytes: 1000, acceptedMediaTypes: ["application/pdf"] },
  ];
  d.rules = rules;
  return d;
}
const codes = (d: FormDraft) => validateDefinition(d).map((i) => i.code);

test("generic rules: valid definitions for every generic op pass validation", () => {
  const d = blankWith([
    { op: "required", keys: ["email"], code: "MISSING" },
    { op: "format", keys: ["email"], format: "email", code: "INVALID_EMAIL" },
    { op: "length", keys: ["email"], minLength: 3, maxLength: 80, code: "INVALID_LENGTH" },
    { op: "numericRange", keys: ["count"], min: 1, max: 9, code: "OUT_OF_RANGE" },
    { op: "pattern", keys: ["email"], pattern: "[a-z]+@[a-z]+", code: "PATTERN_MISMATCH" },
    { op: "compare", keys: ["count", "count2"], compare: "lte", code: "FIELD_MISMATCH" },
  ]);
  d.fields.push({ key: "count2", type: "number", required: false, webOnly: false, label: { en: "Count 2" } });
  d.rules.push(
    { op: "requiredWhen", keys: ["email"], when: { key: "kind", equals: "a" }, code: "CONDITIONALLY_REQUIRED" },
    { op: "attachmentMatchesField", keys: ["email", "doc"], code: "ATTACHMENT_CONTENT_MISMATCH" },
  );
  assert.deepEqual(codes(d), []);
});

test("generic rules: invalid parameters and key types are rejected", () => {
  assert.ok(codes(blankWith([{ op: "format", keys: ["email"], code: "X_FORMAT" }])).includes("RULE_FORMAT_INVALID"));
  assert.ok(codes(blankWith([{ op: "format", keys: ["count"], format: "email", code: "X_FORMAT" }])).includes("RULE_KEY_TYPE_MISMATCH"));
  assert.ok(codes(blankWith([{ op: "length", keys: ["email"], code: "X_LEN" }])).includes("RULE_LENGTH_INVALID"));
  assert.ok(codes(blankWith([{ op: "length", keys: ["email"], minLength: 9, maxLength: 2, code: "X_LEN" }])).includes("RULE_LENGTH_INVALID"));
  assert.ok(codes(blankWith([{ op: "numericRange", keys: ["count"], min: 5, max: 1, code: "X_RANGE" }])).includes("RULE_RANGE_INVALID"));
  assert.ok(codes(blankWith([{ op: "compare", keys: ["count", "email"], compare: "lt", code: "X_CMP" }])).includes("RULE_KEY_TYPE_MISMATCH"));
  assert.ok(codes(blankWith([{ op: "requiredWhen", keys: ["email"], code: "X_REQ" }])).includes("RULE_WHEN_INVALID"));
  assert.ok(codes(blankWith([{ op: "attachmentMatchesField", keys: ["email", "count"], code: "X_ATT" }])).includes("RULE_KEY_TYPE_MISMATCH"));
  assert.ok(codes(blankWith([{ op: "attachmentMatchesField", keys: ["doc"], code: "X_ATT" }])).includes("RULE_KEYS_INVALID"));
  assert.ok(codes(blankWith([{ op: "required", keys: ["nope"], code: "X_REQ" }])).includes("RULE_UNKNOWN_KEY"));
  assert.ok(codes(blankWith([{ op: "dateOrder", keys: ["email", "count"], code: "X_OLD", pattern: "a" } as RuleDefinition])).includes("RULE_PARAM_UNEXPECTED"));
});

test("safe pattern: accepts bounded patterns and rejects ReDoS-prone or unbounded ones", () => {
  for (const ok of ["[0-9A-HJ-NPQRTUWXY]{18}", "FP-[0-9]{4,8}", "[A-Z]{2}-\\d{3,8}", "[a-z]+"]) {
    assert.equal(checkSafePattern(ok).ok, true, ok);
  }
  for (const bad of ["(?:ab|cd)+", "(a+)+", "(a*)*", "(a|aa)+", "(?:\\d+)*", "a**", "(a)\\1", "(?=a)b", "a{1,999}", "", "(ab"]) {
    assert.equal(checkSafePattern(bad).ok, false, bad);
  }
  assert.equal(checkSafePattern("a".repeat(121)).ok, false);
  assert.equal(safePatternTest("FP-[0-9]{4,8}", "FP-1234"), true);
  assert.equal(safePatternTest("FP-[0-9]{4,8}", "xFP-1234"), false);
  assert.equal(safePatternTest("(a+)+", "aaaa"), false);
});

test("generic rules: unsafe patterns are rejected at definition time", () => {
  assert.ok(codes(blankWith([{ op: "pattern", keys: ["email"], pattern: "(a+)+$", code: "X_PAT" }])).includes("RULE_PATTERN_UNSAFE"));
});

test("sample forms: three structurally different fictional forms validate", () => {
  for (const make of Object.values(SAMPLE_FORMS)) assert.deepEqual(codes(make()), []);
});

test("manual review field: relocation keeps signedProof; definitions can choose another attachment", () => {
  assert.equal(resolveManualReviewFieldKey(relocationTemplate()), "signedProof");
  assert.equal(resolveManualReviewFieldKey(SAMPLE_FORMS["expense-claim"]()), "invoiceFile");
  assert.equal(resolveManualReviewFieldKey({ fields: [{ key: "scan", type: "attachment" }], rules: [] }), "scan");
  assert.equal(isSigningEvidenceField(relocationTemplate(), "signedProof"), true);
  assert.equal(isSigningEvidenceField(relocationTemplate(), "leasePages"), false);
  assert.equal(isSigningEvidenceField({ fields: [], rules: [{ op: "allPartiesSigned", keys: ["seal"] }] }, "seal"), true);
});
