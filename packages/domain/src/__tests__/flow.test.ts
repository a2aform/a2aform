import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { CaseFlow, DomainError, type Actor } from "../index.ts";

const WEB: Actor = { subject: "lin", channel: "web" };
const AI: Actor = { subject: "lin", channel: "agent" };
const OTHER: Actor = { subject: "other", channel: "web" };
const HR: Actor = { subject: "hr", channel: "reviewer" };
const SPECIALIST: Actor = { subject: "hr-02", channel: "specialist" };
const C1 = "cf_23";
const C2 = "cf_24";
const FIRST = "submit-relocation-01";
const SECOND = "submit-relocation-02";
const EXAMPLE: Readonly<Record<string, string>> = {
  renterName: "林夏",
  address: "青屿市松月路 18 号 302 室",
  leaseNo: "ZL-2846",
  leaseStart: "2026-06-01",
  leaseEnd: "2027-05-31",
  leasePages: "at_11",
  signedProof: "at_12",
};

describe("FlowTests (18 reference tests ported from reference/test_flow.py)", () => {
  let seconds = 0;
  let idSeq = 23;
  let f: CaseFlow;

  beforeEach(() => {
    seconds = 0;
    idSeq = 23;
    f = new CaseFlow({
      caseId: "QY-0628-017",
      applicant: WEB.subject,
      now: () => seconds,
      newConfirmationId: () => `cf_${idSeq++}`,
    });
    assert.deepEqual([f.state, f.version], ["DRAFT", 1]);
  });

  function rejected(code: string, fn: () => unknown) {
    const before = [f.state, f.version, f.expiresAt] as const;
    assert.throws(fn, (err: unknown) => {
      assert.ok(err instanceof DomainError);
      assert.equal(err.code, code);
      return true;
    });
    assert.deepEqual([f.state, f.version, f.expiresAt], before);
  }

  function ready() {
    assert.equal(f.edit(AI, 1, EXAMPLE), 2);
    assert.deepEqual(f.precheck(AI, 2), {});
    assert.equal(f.prepare(AI, 2), 3);
    assert.deepEqual([f.state, f.expiresAt], ["AWAITING_CONFIRMATION", 600]);
    assert.equal(f.confirmationId, C1);
  }

  function escalate() {
    const { signedProof: _omit, ...withoutProof } = EXAMPLE;
    f.edit(AI, 1, withoutProof);
    const reason = "alternativeUnavailable" as const;
    rejected("FIELD_NOT_ALLOWED", () => f.manualReview(AI, 2, reason));
    assert.equal(f.manualReview(WEB, 2, reason), 3);
    assert.deepEqual(f.precheck(WEB, 3), { signedProof: "MANUAL_REVIEW_REQUESTED" });
    f.prepare(WEB, 3);
    f.confirm(WEB, 4, FIRST, C1);
    assert.equal(f.needsSpecialist, false);
    f.requestInfo(HR, 5, ["signedProof"]);
    assert.equal(f.correction?.state, "OPEN");
    assert.equal(f.remindersEnabled, true);
    assert.deepEqual(f.precheck(AI, 6), { signedProof: "MISSING" });
    f.manualReview(WEB, 6, reason);
    assert.deepEqual(f.precheck(AI, 7), { signedProof: "MANUAL_REVIEW_REQUESTED" });
    f.prepare(AI, 7);
    f.confirm(WEB, 8, SECOND, C2);
    assert.equal(f.needsSpecialist, true);
    assert.equal(f.remindersEnabled, false);
    assert.equal(f.correction?.state, "ESCALATED");
    assert.deepEqual([f.state, f.version], ["SUBMITTED", 9]);
  }

  it("1. test_precheck", () => {
    assert.equal(Object.keys(f.precheck(WEB, 1)).length, 7);
    f.edit(AI, 1, { ...EXAMPLE, signedProof: "at_old" });
    assert.deepEqual(f.precheck(AI, 2), { signedProof: "LEASE_NO_MISMATCH" });
    assert.equal(f.version, 2);
    rejected("PRECHECK_REQUIRED", () => f.prepare(AI, 2));
    rejected("VERSION_CONFLICT", () => f.edit(WEB, 1, { address: "新地址" }));
  });

  it("2. test_partial_signature", () => {
    f.edit(AI, 1, { ...EXAMPLE, signedProof: "at_partial" });
    assert.deepEqual(f.precheck(AI, 2), { signedProof: "SIGNATURES_INCOMPLETE" });
    rejected("EXCEPTION_NOT_ALLOWED", () => f.manualReview(WEB, 2, "alternativeUnavailable"));
    rejected("PRECHECK_REQUIRED", () => f.prepare(AI, 2));
  });

  it("3. test_manual_review", () => {
    escalate();
    rejected("CORRECTION_ESCALATED", () => f.requestInfo(HR, 9, ["signedProof"]));
    rejected("CORRECTION_ESCALATED", () => f.requestInfo(HR, 9, ["address"]));
    rejected("CORRECTION_ESCALATED", () => f.accept(HR, 9));
    assert.equal(f.confirm(WEB, 8, SECOND, C2).version, 9);
    assert.equal(f.correction?.state, "ESCALATED");
    assert.equal(f.remindersEnabled, false);
  });

  it("4. test_specialist_closes_correction_before_review", () => {
    escalate();
    const outcome = "已由专员核对替代材料";
    for (const actor of [WEB, AI, HR]) {
      rejected("FORBIDDEN", () => f.resolveCorrection(actor, 9, outcome));
    }
    rejected("INVALID_VALUE", () => f.resolveCorrection(SPECIALIST, 9, "  "));
    assert.equal(f.resolveCorrection(SPECIALIST, 9, outcome), 10);
    assert.deepEqual([f.state, f.correction?.state], ["SUBMITTED", "CLOSED"]);
    assert.deepEqual([f.correction?.specialist, f.correction?.resolution], ["hr-02", outcome]);
    assert.equal(f.needsSpecialist || f.remindersEnabled, false);
    rejected("INVALID_STATE", () => f.resolveCorrection(SPECIALIST, 10, outcome));
    assert.equal(f.accept(HR, 10), 11);
    assert.equal(f.state, "ACCEPTED");
  });

  it("5. test_withdraw_during_escalation", () => {
    escalate();
    f.withdraw(WEB, 9);
    assert.deepEqual([f.state, f.correction?.state], ["WITHDRAWN", "CLOSED"]);
    assert.equal(f.needsSpecialist || f.remindersEnabled, false);
    rejected("INVALID_STATE", () => f.resolveCorrection(SPECIALIST, 10, "已核对"));
  });

  it("6. test_unknown_signatures_allow_review", () => {
    f.edit(AI, 1, { ...EXAMPLE, signedProof: "at_blurry" });
    assert.deepEqual(f.precheck(AI, 2), { signedProof: "REVIEW_REQUIRED" });
    f.prepare(AI, 2);
    f.confirm(WEB, 3, FIRST, C1);
    assert.equal(f.state, "SUBMITTED");
    assert.equal(f.needsSpecialist, false);
    f.requestInfo(HR, 4, ["signedProof"]);
    assert.deepEqual(f.precheck(WEB, 5), { signedProof: "REPLACEMENT_REQUIRED" });
    rejected("PRECHECK_REQUIRED", () => f.prepare(WEB, 5));
  });

  it("7. test_unknown_signatures_do_not_hide_blockers", () => {
    f.edit(AI, 1, { ...EXAMPLE, signedProof: "at_blurry", leaseEnd: "2025-01-01" });
    assert.deepEqual(f.precheck(AI, 2), {
      signedProof: "REVIEW_REQUIRED",
      leaseEnd: "INVALID_RANGE",
    });
    rejected("PRECHECK_REQUIRED", () => f.prepare(WEB, 2));
    f.edit(WEB, 2, { leaseEnd: EXAMPLE.leaseEnd!, leaseNo: "ZL-1730" });
    assert.equal(f.precheck(WEB, 3).signedProof, "LEASE_NO_MISMATCH");
    rejected("PRECHECK_REQUIRED", () => f.prepare(AI, 3));
  });

  it("8. test_cancel_manual_review", () => {
    const { signedProof: _omit, ...withoutProof } = EXAMPLE;
    f.edit(AI, 1, withoutProof);
    f.manualReview(WEB, 2, "alternativeUnavailable");
    f.precheck(WEB, 3);
    f.prepare(WEB, 3);
    rejected("FIELD_NOT_ALLOWED", () => f.manualReview(AI, 4, null));
    assert.equal(f.manualReview(WEB, 4, null), 5);
    rejected("CONFIRMATION_INVALIDATED", () => f.confirm(WEB, 4, FIRST, C1));
    assert.deepEqual(f.precheck(WEB, 5), { signedProof: "MISSING" });
    f.manualReview(WEB, 5, "alternativeUnavailable");
    f.edit(WEB, 6, { signedProof: "at_12" });
    assert.deepEqual(f.precheck(WEB, 7), {});
  });

  it("9. test_precheck_requires_editable", () => {
    ready();
    rejected("INVALID_STATE", () => f.precheck(WEB, 3));
    f.confirm(WEB, 3, FIRST, C1);
    rejected("INVALID_STATE", () => f.precheck(AI, 4));
  });

  it("10. test_approval_invalidated", () => {
    ready();
    assert.equal(f.edit(AI, 3, { signedProof: "at_13" }), 4);
    assert.deepEqual([f.state, f.expiresAt], ["DRAFT", null]);
    rejected("CONFIRMATION_INVALIDATED", () => f.confirm(WEB, 3, FIRST, C1));
    rejected("INVALID_STATE", () => f.confirm(WEB, 4, FIRST, C1));
    rejected("PRECHECK_REQUIRED", () => f.prepare(WEB, 4));
    f.precheck(WEB, 4);
    f.prepare(WEB, 4);
    f.edit(WEB, 5, { address: "青屿市松月路 18 号 303 室" });
    assert.deepEqual([f.version, f.state], [6, "DRAFT"]);
  });

  it("11. test_expiry", () => {
    ready();
    seconds = 600;
    assert.throws(() => f.confirm(WEB, 3, FIRST, C1), (err: unknown) => {
      assert.ok(err instanceof DomainError);
      assert.equal(err.code, "CONFIRMATION_EXPIRED");
      return true;
    });
    assert.deepEqual([f.state, f.version, f.expiresAt], ["DRAFT", 4, null]);
    rejected("CONFIRMATION_EXPIRED", () => f.confirm(WEB, 3, FIRST, C1));
    rejected("PRECHECK_REQUIRED", () => f.prepare(WEB, 4));
    f.precheck(WEB, 4);
    assert.equal(f.prepare(WEB, 4), 5);
    seconds = 1199;
    assert.equal(f.confirm(WEB, 5, SECOND, C2).version, 6);
  });

  it("12. test_correction_expiry", () => {
    ready();
    f.confirm(WEB, 3, FIRST, C1);
    f.requestInfo(HR, 4, ["signedProof"]);
    f.edit(AI, 5, { signedProof: "at_13" });
    f.precheck(AI, 6);
    f.prepare(AI, 6);
    seconds = 601;
    f.tick();
    assert.deepEqual([f.state, f.version, f.expiresAt], ["NEEDS_INFO", 8, null]);
    rejected("CONFIRMATION_EXPIRED", () => f.confirm(WEB, 7, SECOND, C2));
    rejected("FIELD_NOT_ALLOWED", () => f.edit(AI, 8, { address: "X" }));
    rejected("PRECHECK_REQUIRED", () => f.prepare(AI, 8));
    assert.deepEqual(f.precheck(AI, 8), {});
    assert.equal(f.prepare(AI, 8), 9);
  });

  it("13. test_identity_and_retry", () => {
    ready();
    rejected("FORBIDDEN", () => f.precheck(OTHER, 3));
    rejected("FORBIDDEN", () => f.edit(OTHER, 3, { address: "新地址" }));
    rejected("FORBIDDEN", () => f.confirm(AI, 3, FIRST, C1));
    const receipt = f.confirm(WEB, 3, FIRST, C1);
    assert.deepEqual([f.state, f.version], ["SUBMITTED", 4]);
    rejected("FORBIDDEN", () => f.accept(WEB, 4));
    for (const actor of [AI, OTHER, HR]) {
      rejected("FORBIDDEN", () => f.confirm(actor, 3, FIRST, C1));
    }
    assert.equal(f.accept(HR, 4), 5);
    seconds = 700;
    assert.deepEqual(f.confirm(WEB, 3, FIRST, C1), receipt);
    assert.deepEqual([f.state, f.version], ["ACCEPTED", 5]);
    rejected("INVALID_STATE", () => f.withdraw(WEB, 5));
  });

  it("14. test_key_reuse_across_confirmation_paths", () => {
    ready();
    const original = f.confirm(WEB, 3, FIRST, C1);
    f.requestInfo(HR, 4, ["signedProof"]);
    f.edit(WEB, 5, { signedProof: "at_13" });
    f.precheck(WEB, 6);
    f.prepare(AI, 6);
    assert.equal(f.confirmationId, C2);
    const updated = f.confirm(WEB, 7, FIRST, C2);
    assert.deepEqual([original.version, updated.version], [4, 8]);
    assert.deepEqual(f.confirm(WEB, 3, FIRST, C1), original);
    assert.deepEqual(f.confirm(WEB, 7, FIRST, C2), updated);
    assert.deepEqual([f.state, f.version], ["SUBMITTED", 8]);
    assert.equal(f.correction?.state, "CLOSED");
    assert.equal(f.remindersEnabled, false);
  });

  it("15. test_conflict_requires_same_confirmation_and_key", () => {
    ready();
    const original = f.confirm(WEB, 3, FIRST, C1);
    rejected("IDEMPOTENCY_CONFLICT", () => f.confirm(WEB, 4, FIRST, C1));
    rejected("CONFIRMATION_INVALIDATED", () => f.confirm(WEB, 3, SECOND, C1));
    assert.deepEqual(f.confirm(WEB, 3, FIRST, C1), original);
    seconds = 86_400;
    rejected("CONFIRMATION_INVALIDATED", () => f.confirm(WEB, 3, FIRST, C1));
  });

  it("16. test_old_path_cannot_approve_new_version", () => {
    ready();
    f.edit(WEB, 3, { signedProof: "at_13" });
    f.precheck(WEB, 4);
    f.prepare(AI, 4);
    rejected("CONFIRMATION_INVALIDATED", () => f.confirm(WEB, 5, FIRST, C1));
    assert.equal(f.confirm(WEB, 5, FIRST, C2).version, 6);
  });

  it("17. test_resubmit", () => {
    ready();
    const original = f.confirm(WEB, 3, FIRST, C1);
    assert.equal(f.requestInfo(HR, 4, ["signedProof"]), 5);
    assert.equal(f.state, "NEEDS_INFO");
    rejected("PRECHECK_REQUIRED", () => f.prepare(WEB, 5));
    rejected("FIELD_NOT_ALLOWED", () =>
      f.edit(AI, 5, { signedProof: "at_13", address: "X" }),
    );
    assert.equal(f.edit(AI, 5, { signedProof: "at_13" }), 6);
    assert.deepEqual(f.precheck(WEB, 6), {});
    assert.equal(f.prepare(AI, 6), 7);
    rejected("FIELD_NOT_ALLOWED", () => f.edit(WEB, 7, { address: "X" }));
    const next = f.confirm(WEB, 7, SECOND, C2);
    assert.deepEqual([next.caseId, next.version], [original.caseId, 8]);
    assert.deepEqual(f.confirm(WEB, 3, FIRST, C1), original);
    assert.equal(f.accept(HR, 8), 9);
  });

  it("18. test_withdrawal", () => {
    ready();
    rejected("FORBIDDEN", () => f.withdraw(AI, 3));
    assert.equal(f.withdraw(WEB, 3), 4);
    assert.equal(f.state, "WITHDRAWN");
    rejected("INVALID_STATE", () => f.edit(WEB, 4, { address: "新地址" }));
  });
});
