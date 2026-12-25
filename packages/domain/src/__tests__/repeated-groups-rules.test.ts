import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluatePrecheck } from "../rules.ts";
import type { AttachmentLookup, CaseState, FormDefinition } from "../types.ts";

const FORM: FormDefinition = {
  slug: "expenses",
  formVersion: 1,
  auth: "organization",
  allowManualReview: false,
  fields: [
    { key: "applicantName", type: "text", required: true },
    {
      key: "expenses",
      type: "group",
      required: true,
      minItems: 1,
      maxItems: 2,
      fields: [
        { key: "title", type: "text", required: true },
        { key: "notes", type: "textarea", required: false },
        { key: "amount", type: "number", required: true },
        { key: "spentOn", type: "date", required: true },
        { key: "reimbursable", type: "boolean", required: false },
        { key: "category", type: "select", required: true, options: ["travel", "meals"] },
      ],
    },
  ],
  rules: [],
};

function makeState(data: Record<string, string>, groupData?: Record<string, unknown>): CaseState {
  return {
    caseId: "c1",
    tenantId: "t1",
    formSlug: "expenses",
    formVersion: 1,
    applicant: "u1",
    version: 1,
    status: "DRAFT",
    data,
    groupData,
    originals: {},
    hasOriginals: false,
    checkedVersion: null,
    manualReviewReason: null,
    correction: null,
    confirmationId: null,
    expiresAt: null,
    expiredConfirmationIds: [],
    receipts: [],
    confirmIdempotency: {},
    createdAt: 0,
    updatedAt: 0,
  };
}

const noAtt: AttachmentLookup = () => undefined;

describe("repeated group precheck validation", () => {
  it("flags TOO_FEW_ITEMS when required group is missing or empty", () => {
    const r1 = evaluatePrecheck(makeState({ applicantName: "Alice" }), FORM, noAtt);
    assert.equal(r1.passed, false);
    assert.equal(r1.issueMap.expenses, "TOO_FEW_ITEMS");

    const r2 = evaluatePrecheck(makeState({ applicantName: "Alice" }, { expenses: [] }), FORM, noAtt);
    assert.equal(r2.issueMap.expenses, "TOO_FEW_ITEMS");
  });

  it("flags TOO_MANY_ITEMS when items exceed maxItems", () => {
    const item = { title: "Train", amount: 50, spentOn: "2026-05-01", category: "travel" };
    const r = evaluatePrecheck(
      makeState({ applicantName: "Alice" }, { expenses: [item, item, item] }),
      FORM,
      noAtt,
    );
    assert.equal(r.passed, false);
    assert.equal(r.issueMap.expenses, "TOO_MANY_ITEMS");
  });

  it("reports per-item child issues with 0-based item index", () => {
    const r = evaluatePrecheck(
      makeState(
        { applicantName: "Alice" },
        {
          expenses: [
            { title: "Flight", amount: "not-a-number", spentOn: "2026-02-30", category: "travel" },
            { title: "", amount: 42, spentOn: "2026-05-02", category: "other", reimbursable: "maybe" },
          ],
        },
      ),
      FORM,
      noAtt,
    );
    assert.equal(r.passed, false);
    assert.equal(r.issueMap["expenses[0].amount"], "INVALID_VALUE");
    assert.equal(r.issueMap["expenses[0].spentOn"], "INVALID_DATE");
    assert.equal(r.issueMap["expenses[1].title"], "MISSING");
    assert.equal(r.issueMap["expenses[1].category"], "INVALID_VALUE");
    assert.equal(r.issueMap["expenses[1].reimbursable"], "INVALID_VALUE");
  });

  it("passes when all items satisfy minItems, maxItems and child field rules", () => {
    const r = evaluatePrecheck(
      makeState(
        { applicantName: "Alice" },
        {
          expenses: [
            {
              title: "Hotel",
              notes: "Line 1\nLine 2",
              amount: 120.5,
              spentOn: "2026-05-01",
              reimbursable: true,
              category: "travel",
            },
          ],
        },
      ),
      FORM,
      noAtt,
    );
    assert.equal(r.passed, true);
    assert.deepEqual(r.issueMap, {});
  });

  it("validates attachment children inside repeated group items (slice 5)", () => {
    const formWithAtt: FormDefinition = {
      ...FORM,
      fields: [
        FORM.fields[0]!,
        {
          ...FORM.fields[1]!,
          fields: [
            ...(FORM.fields[1]!.fields ?? []),
            { key: "receipt", type: "attachment", required: true },
          ],
        },
      ],
    };
    const item = { title: "Hotel", amount: 120, spentOn: "2026-05-01", category: "travel" };
    const rMissing = evaluatePrecheck(
      makeState({ applicantName: "Alice" }, { expenses: [item] }),
      formWithAtt,
      noAtt,
    );
    assert.equal(rMissing.passed, false);
    assert.equal(rMissing.issueMap["expenses[0].receipt"], "MISSING");

    const rUnsafe = evaluatePrecheck(
      makeState({ applicantName: "Alice", "expenses[0].receipt": "att_bad" }, { expenses: [item] }),
      formWithAtt,
      (k, id) =>
        k === "expenses[0].receipt" && id === "att_bad"
          ? { attachmentId: "att_bad", fieldKey: k, fileName: "bad.pdf", scanStatus: "REJECTED" }
          : undefined,
    );
    assert.equal(rUnsafe.passed, false);
    assert.equal(rUnsafe.issueMap["expenses[0].receipt"], "UNSAFE_ATTACHMENT");

    const rPass = evaluatePrecheck(
      makeState({ applicantName: "Alice", "expenses[0].receipt": "att_ok" }, { expenses: [item] }),
      formWithAtt,
      (k, id) =>
        k === "expenses[0].receipt" && id === "att_ok"
          ? { attachmentId: "att_ok", fieldKey: k, fileName: "ok.pdf", scanStatus: "CLEAN" }
          : undefined,
    );
    assert.equal(rPass.passed, true);
    assert.deepEqual(rPass.issueMap, {});
  });
});
