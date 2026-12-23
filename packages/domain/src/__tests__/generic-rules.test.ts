import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluatePrecheck, checkFormat } from "../rules.ts";
import type { AttachmentLookup, CaseState, FormDefinition } from "../types.ts";

const FORM: FormDefinition = {
  slug: "generic",
  formVersion: 1,
  auth: "organization",
  allowManualReview: false,
  fields: [
    { key: "email", type: "text", required: false },
    { key: "phone", type: "text", required: false },
    { key: "idNo", type: "text", required: false },
    { key: "note", type: "text", required: false },
    { key: "amount", type: "number", required: false },
    { key: "limit", type: "number", required: false },
    { key: "code", type: "text", required: false },
    { key: "kind", type: "select", required: false, options: ["agent", "maker"] },
    { key: "authNo", type: "text", required: false },
    { key: "refNo", type: "text", required: false },
    { key: "scan", type: "attachment", required: false },
    { key: "mustFill", type: "text", required: false },
  ],
  rules: [
    { op: "required", keys: ["mustFill"], code: "MISSING" },
    { op: "format", keys: ["email"], format: "email", code: "INVALID_EMAIL" },
    { op: "format", keys: ["phone"], format: "phone", code: "INVALID_PHONE" },
    { op: "format", keys: ["idNo"], format: "idNumber", code: "INVALID_ID_NUMBER" },
    { op: "length", keys: ["note"], minLength: 3, maxLength: 6, code: "INVALID_LENGTH" },
    { op: "numericRange", keys: ["amount"], min: 1, max: 100, code: "OUT_OF_RANGE" },
    { op: "pattern", keys: ["code"], pattern: "FP-[0-9]{4}", code: "PATTERN_MISMATCH" },
    { op: "compare", keys: ["amount", "limit"], compare: "lte", code: "FIELD_MISMATCH" },
    { op: "requiredWhen", keys: ["authNo"], requiredWhen: { key: "kind", equals: "agent" }, code: "CONDITIONALLY_REQUIRED" },
    { op: "attachmentMatchesField", keys: ["refNo", "scan"], code: "ATTACHMENT_CONTENT_MISMATCH" },
  ],
};

function state(data: Record<string, string>): CaseState {
  return {
    caseId: "c", tenantId: "t", formSlug: "generic", formVersion: 1, applicant: "a", version: 1, status: "DRAFT",
    data, originals: {}, hasOriginals: false, checkedVersion: null, manualReviewReason: null, correction: null,
    confirmationId: null, expiresAt: null, expiredConfirmationIds: [], receipts: [], confirmIdempotency: {}, createdAt: 0, updatedAt: 0,
  };
}

const lookup = (docNo: string | null): AttachmentLookup => (key, id) =>
  key === "scan" && id === "att1" ? { attachmentId: id, fieldKey: key, documentNumber: docNo, scanStatus: "CLEAN" } : undefined;

const issuesOf = (data: Record<string, string>, docNo: string | null = null) => evaluatePrecheck(state(data), FORM, lookup(docNo)).issueMap;

describe("generic definition-driven rules", () => {
  it("valid values produce no issues", () => {
    assert.deepEqual(issuesOf({ mustFill: "x", email: "a.b@example.com", phone: "+86 10 5555 0100", idNo: "E1234567", note: "abcd", amount: "50", limit: "60", code: "FP-1234", kind: "maker", refNo: "BL-100", scan: "att1" }, "BL-100"), {});
  });
  it("required rule flags empty visible field", () => {
    assert.equal(issuesOf({}).mustFill, "MISSING");
  });
  it("format rules check email, phone and id number", () => {
    assert.equal(issuesOf({ email: "not-an-email" }).email, "INVALID_EMAIL");
    assert.equal(issuesOf({ phone: "12ab" }).phone, "INVALID_PHONE");
    assert.equal(issuesOf({ idNo: "!!" }).idNo, "INVALID_ID_NUMBER");
    assert.equal(checkFormat("idNumber", "11010519491231002X"), true);
    assert.equal(checkFormat("idNumber", "110105194912310021"), false);
  });
  it("length, numeric range and pattern rules", () => {
    assert.equal(issuesOf({ note: "ab" }).note, "INVALID_LENGTH");
    assert.equal(issuesOf({ note: "abcdefg" }).note, "INVALID_LENGTH");
    assert.equal(issuesOf({ amount: "0" }).amount, "OUT_OF_RANGE");
    assert.equal(issuesOf({ amount: "101", limit: "200" }).amount, "OUT_OF_RANGE");
    assert.equal(issuesOf({ amount: "abc" }).amount, "OUT_OF_RANGE");
    assert.equal(issuesOf({ code: "FP-12" }).code, "PATTERN_MISMATCH");
  });
  it("cross-field comparison and conditional required", () => {
    assert.equal(issuesOf({ amount: "50", limit: "40" }).amount, "FIELD_MISMATCH");
    assert.equal(issuesOf({ kind: "agent" }).authNo, "CONDITIONALLY_REQUIRED");
    assert.equal(issuesOf({ kind: "maker" }).authNo, undefined);
  });
  it("attachment content must match the referenced field", () => {
    assert.equal(issuesOf({ refNo: "BL-100", scan: "att1" }, "BL-999").scan, "ATTACHMENT_CONTENT_MISMATCH");
    assert.equal(issuesOf({ refNo: "bl-100", scan: "att1" }, "BL-100").scan, undefined);
    assert.equal(issuesOf({ refNo: "BL-100", scan: "att1" }, null).scan, undefined);
  });
});
