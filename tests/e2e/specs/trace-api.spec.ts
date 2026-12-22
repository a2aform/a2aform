import { expect, test } from "@playwright/test";
import { FILES, SLUG, requireReachable, requireTarget, trace } from "../support/fixtures";
import { Api, confirmationIdFrom } from "../support/api";
import { storageStateFor } from "../support/auth";

/**
 * Replays the 23-step interaction trace (fixtures/case-trace.json) over HTTP
 * against a running instance, with separate browser sessions for the applicant
 * and the assigned reviewer. Covers AF-018 (wrong-contract proof detected at
 * step 8 while other data is kept), AF-021 (confirmation request only),
 * AF-026, AF-028 and AF-029.
 */
test.describe("23 步交互记录回放（API）", () => {
  test("AF-018 AF-021 AF-026 AF-028 AF-029 trace replay keeps one caseId and two receipts", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const applicantState = storageStateFor(testInfo, "applicantA");
    const reviewerState = storageStateFor(testInfo, "reviewerA1");
    const applicantCtx = await playwright.request.newContext({ storageState: applicantState });
    const reviewerCtx = await playwright.request.newContext({ storageState: reviewerState });
    await requireReachable(testInfo, applicantCtx, origin);
    const applicant = new Api(applicantCtx, origin);
    const reviewer = new Api(reviewerCtx, origin);
    const t = trace();

    const before = await applicant.listMyCases(SLUG);
    expect(before.status).toBe(200);
    const m = await applicant.manifest(SLUG);
    expect(m.status).toBe(200);

    const created = await applicant.createCase(SLUG, m.body.formVersion);
    expect(created.status).toBe(201);
    const caseId: string = created.body.caseId;
    expect(created.body.status).toBe("DRAFT");
    expect(created.body.version).toBe(1);

    const step5 = t.steps.find((s) => s.step === 5)!;
    let r = await applicant.patchCase(caseId, { version: 1, fields: step5.request.body.fields });
    expect(r.status).toBe(200);
    expect(r.body.version).toBe(2);

    r = await applicant.upload(caseId, 2, "leasePages", FILES.leasePages);
    expect(r.status).toBe(200);
    expect(r.body.version).toBe(3);

    // Step 7-8: proof for a different contract ZL-1730.
    r = await applicant.upload(caseId, 3, "signedProof", FILES.wrongProof);
    expect(r.status).toBe(200);
    const wrong = await applicant.precheck(caseId, r.body.version);
    expect(wrong.status).toBe(200);
    expect(wrong.body.passed).toBe(false);
    expect(wrong.body.issues.map((i: any) => i.code)).toContain("LEASE_NO_MISMATCH");
    expect(wrong.body.issues.find((i: any) => i.code === "LEASE_NO_MISMATCH").key).toBe("signedProof");
    let c = await applicant.getCase(caseId);
    expect(c.body.version).toBe(4);
    expect(c.body.fields).toMatchObject(step5.request.body.fields);
    expect(c.body.attachments.find((a: any) => a.key === "leasePages").fileName).toBe(FILES.leasePages);
    expect(c.body.receipts).toEqual([]);

    // Step 9-10: replace only the proof.
    r = await applicant.upload(caseId, 4, "signedProof", FILES.goodProof);
    expect(r.status).toBe(200);
    const ok = await applicant.precheck(caseId, r.body.version);
    expect(ok.body.passed).toBe(true);
    c = await applicant.getCase(caseId);
    expect(c.body.version, "precheck must not change version").toBe(5);

    // Step 11: agent requests confirmation; nothing is submitted.
    const conf1 = await applicant.requestConfirmation(caseId, 5, ok.body.precheckId);
    expect(conf1.status).toBe(201);
    expect(conf1.body.status).toBe("AWAITING_CONFIRMATION");
    c = await applicant.getCase(caseId);
    expect(c.body.status).toBe("AWAITING_CONFIRMATION");
    expect(c.body.receipts).toEqual([]);
    const cf1 = confirmationIdFrom(conf1.body.confirmationUrl);

    // Step 12-13: the applicant opens the page twice (no submit) and approves.
    for (let i = 0; i < 2; i++) {
      const page = await applicantCtx.get(`${origin}/confirm/${cf1}`);
      expect(page.status()).toBe(200);
    }
    c = await applicant.getCase(caseId);
    expect(c.body.receipts, "AF-021 opening confirmation must not submit").toEqual([]);
    const sub1 = await applicant.approve(cf1, c.body.version);
    expect(sub1.status).toBe(200);
    expect(sub1.body.status).toBe("SUBMITTED");
    expect(sub1.body.receipts).toHaveLength(1);
    const receipt1 = sub1.body.receipts[0].receiptId;

    // Step 14: reviewer asks only for signedProof.
    const corr = await reviewer.correction(caseId, sub1.body.version, ["signedProof"], t.steps.find((s) => s.step === 14)!.request.body.reason);
    expect(corr.status).toBe(201);
    expect(corr.body.caseId).toBe(caseId);
    expect(corr.body.status).toBe("NEEDS_INFO");
    expect(corr.body.correction.keys).toEqual(["signedProof"]);

    // Step 17-21: replace proof, precheck, confirm again.
    r = await applicant.upload(caseId, corr.body.version, "signedProof", FILES.clearProof);
    expect(r.status).toBe(200);
    expect(r.body.attachments.find((a: any) => a.key === "leasePages").fileName).toBe(FILES.leasePages);
    const ok2 = await applicant.precheck(caseId, r.body.version);
    expect(ok2.body.passed).toBe(true);
    const conf2 = await applicant.requestConfirmation(caseId, r.body.version, ok2.body.precheckId);
    expect(conf2.status).toBe(201);
    const cf2 = confirmationIdFrom(conf2.body.confirmationUrl);
    expect(cf2).not.toBe(cf1);
    c = await applicant.getCase(caseId);
    const sub2 = await applicant.approve(cf2, c.body.version);
    expect(sub2.status).toBe(200);
    expect(sub2.body.status).toBe("SUBMITTED");
    expect(sub2.body.receipts).toHaveLength(2);
    expect(sub2.body.receipts[0].receiptId).toBe(receipt1);
    expect(sub2.body.receipts[1].receiptId).not.toBe(receipt1);

    // Step 22-23: reviewer marks documents complete.
    const acc = await reviewer.review(caseId, sub2.body.version);
    expect(acc.status).toBe(200);
    expect(acc.body.status).toBe("ACCEPTED");
    const fin = await applicant.getCase(caseId);
    expect(fin.body.caseId).toBe(caseId);
    expect(fin.body.status).toBe("ACCEPTED");
    expect(fin.body.receipts.map((x: any) => x.receiptId)).toEqual(sub2.body.receipts.map((x: any) => x.receiptId));
    expect(fin.body.fields).toMatchObject(step5.request.body.fields);

    const after = await applicant.listMyCases(SLUG);
    const ids = (after.body.items ?? after.body.cases ?? []).map((x: any) => x.caseId);
    expect(ids.filter((x: string) => x === caseId)).toHaveLength(1);

    await applicantCtx.dispose();
    await reviewerCtx.dispose();
  });
});
