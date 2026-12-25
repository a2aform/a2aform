import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluatePrecheck } from "../rules.ts";
import type { AttachmentLookup, CaseState, FormDefinition } from "../types.ts";

// Textarea fields are validated like text fields: required, length (counting line breaks as
// characters) and pattern. Fictional data only.
const FORM: FormDefinition = {
  slug: "textarea",
  formVersion: 1,
  auth: "organization",
  allowManualReview: false,
  fields: [
    { key: "details", type: "textarea", required: true },
    { key: "legacy", type: "textarea", required: false, maxLength: 12 },
  ],
  rules: [
    { op: "length", keys: ["details"], minLength: 5, maxLength: 40, code: "INVALID_LENGTH" },
    { op: "pattern", keys: ["details"], pattern: "[\\s\\S]*理由[\\s\\S]*", code: "PATTERN_MISMATCH" },
  ],
};

function state(data: Record<string, string>): CaseState {
  return {
    caseId: "c", tenantId: "t", formSlug: "textarea", formVersion: 1, applicant: "a", version: 1, status: "DRAFT",
    data, originals: {}, hasOriginals: false, checkedVersion: null, manualReviewReason: null, correction: null,
    confirmationId: null, expiresAt: null, expiredConfirmationIds: [], receipts: [], confirmIdempotency: {}, createdAt: 0, updatedAt: 0,
  };
}
const noAttachments: AttachmentLookup = () => undefined;
const issuesOf = (data: Record<string, string>) => evaluatePrecheck(state(data), FORM, noAttachments).issueMap;

describe("textarea field validation", () => {
  it("accepts a multi-line value that satisfies the rules", () => {
    assert.deepEqual(issuesOf({ details: "第一行理由\n第二行说明" }), {});
  });
  it("flags a missing required textarea", () => {
    assert.equal(issuesOf({}).details, "MISSING");
  });
  it("applies the length rule to textarea values", () => {
    assert.equal(issuesOf({ details: "理由" }).details, "INVALID_LENGTH");
    assert.equal(issuesOf({ details: "理由" + "很长的说明".repeat(10) }).details, "INVALID_LENGTH");
  });
  it("applies the pattern rule to textarea values", () => {
    assert.equal(issuesOf({ details: "第一行说明\n第二行说明" }).details, "PATTERN_MISMATCH");
  });
  it("applies field-level maxLength to textarea values like text values", () => {
    assert.equal(issuesOf({ details: "第一行理由\n第二行", legacy: "一二三四五六\n七八九十一二三" }).legacy, "INVALID_VALUE");
  });
});
