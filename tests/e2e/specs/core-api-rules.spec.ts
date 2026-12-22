import { expect, test } from "@playwright/test";
import { Api, confirmationIdFrom, newKey } from "../support/api";
import { csrfHeadersFor, storageStateFor } from "../support/auth";
import { requireTarget, syntheticPdf } from "../support/fixtures";

const VALID_FIELDS = {
  renterName: "林夏",
  address: "上海市静安区示例路 18 号 302 室",
  leaseStart: "2026-06-01",
  leaseEnd: "2027-05-31",
  leaseNo: "ZL-2846",
};

function pdfWithText(text: string): Buffer {
  // Minimal valid PDF with literal text in page stream so extractPdfText & parseDocumentText read it
  const safe = text.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
  const stream = `BT /F1 12 Tf 72 720 Td (${safe}) Tj ET`;
  return Buffer.from(
    `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n` +
      `2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n` +
      `3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n` +
      `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj\n%%EOF\n`,
    "utf8",
  );
}

test.describe("Core API, concurrency, idempotency, rules & state machine", () => {
  test("AF-014 新建、保存与并发编辑", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const ctx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const api = new Api(ctx, origin);
    try {
      const m = await api.manifest("relocation");
      expect(m.status).toBe(200);
      const fv = m.body.formVersion;

      const created = await api.createCase("relocation", fv);
      expect(created.status).toBe(201);
      expect(created.body.status).toBe("DRAFT");
      expect(created.body.version).toBe(1);
      const caseId = created.body.caseId;

      // Tab A patches address at version 1 -> version 2
      const tabA = await api.patchCase(caseId, { version: 1, fields: { address: "上海市徐汇区示例路 99 号" } });
      expect(tabA.status).toBe(200);
      expect(tabA.body.version).toBe(2);

      // Tab B patches leaseStart with stale version 1 -> 409 VERSION_CONFLICT
      const tabB = await api.patchCase(caseId, { version: 1, fields: { leaseStart: "2026-07-01" } });
      expect(tabB.status).toBe(409);
      expect(tabB.body.code).toBe("VERSION_CONFLICT");

      // Re-read and continue editing on same caseId
      const reread = await api.getCase(caseId);
      expect(reread.status).toBe(200);
      expect(reread.body.version).toBe(2);
      expect(reread.body.fields.address).toBe("上海市徐汇区示例路 99 号");

      const retry = await api.patchCase(caseId, { version: 2, fields: { leaseStart: "2026-07-01" } });
      expect(retry.status).toBe(200);
      expect(retry.body.caseId).toBe(caseId);
      expect(retry.body.version).toBe(3);
      expect(retry.body.fields.leaseStart).toBe("2026-07-01");
    } finally {
      await ctx.dispose();
    }
  });

  test("AF-015 重复创建和幂等键冲突", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const ctx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const api = new Api(ctx, origin);
    try {
      const fv = (await api.manifest("relocation")).body.formVersion;
      const key = newKey();

      const first = await api.createCase("relocation", fv, key);
      expect(first.status).toBe(201);
      const second = await api.createCase("relocation", fv, key);
      expect([200, 201]).toContain(second.status);
      expect(second.body.caseId).toBe(first.body.caseId);
      expect(second.body.version).toBe(first.body.version);

      // Same idempotency key with different payload -> 409 IDEMPOTENCY_CONFLICT
      const third = await api.createCase("relocation", fv + 1, key);
      expect(third.status).toBe(409);
      expect(third.body.code).toBe("IDEMPOTENCY_CONFLICT");
    } finally {
      await ctx.dispose();
    }
  });

  test("AF-016 附件上传失败可单独重试", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const ctx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const api = new Api(ctx, origin);
    try {
      const fv = (await api.manifest("relocation")).body.formVersion;
      const c = (await api.createCase("relocation", fv)).body;
      let v = c.version;
      v = (await api.patchCase(c.caseId, { version: v, fields: VALID_FIELDS })).body.version;
      v = (await api.upload(c.caseId, v, "leasePages", "lease-ZL-2846-pages.pdf")).body.version;

      // Oversized file (> 10 MB) -> 413 FILE_TOO_LARGE
      const bigBuf = Buffer.alloc(10 * 1024 * 1024 + 512, 0x20);
      Buffer.from("%PDF-1.4\n").copy(bigBuf, 0);
      const oversize = await api.call("POST", `/api/v1/cases/${c.caseId}/attachments`, {
        multipart: {
          version: String(v),
          key: "signedProof",
          file: { name: "oversize-ZL-2846.pdf", mimeType: "application/pdf", buffer: bigBuf },
        },
      });
      expect(oversize.status).toBe(413);
      expect(oversize.body.code).toBe("FILE_TOO_LARGE");

      // Existing material remains intact and no invalid signedProof attached
      const afterFail = await api.getCase(c.caseId);
      const attList1 = Array.isArray(afterFail.body.attachments) ? afterFail.body.attachments : Object.values(afterFail.body.attachments ?? {});
      expect(attList1.some((a: any) => a.key === "leasePages")).toBe(true);
      expect(attList1.some((a: any) => a.key === "signedProof")).toBe(false);
      expect(afterFail.body.version).toBe(v);

      // Retry with valid signedProof -> succeeds on same caseId
      const ok = await api.upload(c.caseId, v, "signedProof", "signed-ZL-2846.pdf");
      expect(ok.status).toBe(200);
      expect(ok.body.caseId).toBe(c.caseId);
      const attList2 = Array.isArray(ok.body.attachments) ? ok.body.attachments : Object.values(ok.body.attachments ?? {});
      expect(attList2.some((a: any) => a.key === "signedProof")).toBe(true);
    } finally {
      await ctx.dispose();
    }
  });

  test("AF-017 缺少签字页时保留其余内容", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const ctx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const api = new Api(ctx, origin);
    try {
      const fv = (await api.manifest("relocation")).body.formVersion;
      const c = (await api.createCase("relocation", fv)).body;
      let v = (await api.patchCase(c.caseId, { version: c.version, fields: VALID_FIELDS })).body.version;
      v = (await api.upload(c.caseId, v, "leasePages", "lease-ZL-2846-pages.pdf")).body.version;

      const p1 = await api.precheck(c.caseId, v);
      expect(p1.status).toBe(200);
      expect(p1.body.passed).toBe(false);
      expect(p1.body.issues.map((i: any) => i.key)).toEqual(["signedProof"]);

      const p2 = await api.precheck(c.caseId, v);
      expect(p2.status).toBe(200);
      expect(p2.body.passed).toBe(false);
      expect(p2.body.issues.map((i: any) => i.key)).toEqual(["signedProof"]);

      const after = await api.getCase(c.caseId);
      expect(after.body.status).toBe("DRAFT");
      expect(after.body.version).toBe(v);
      expect(after.body.fields.leaseNo).toBe("ZL-2846");
      const attList3 = Array.isArray(after.body.attachments) ? after.body.attachments : Object.values(after.body.attachments ?? {});
      expect(attList3.some((a: any) => a.key === "leasePages")).toBe(true);
    } finally {
      await ctx.dispose();
    }
  });

  test("AF-019 纸质与电子证明任选其一", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const ctx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const api = new Api(ctx, origin);
    try {
      const fv = (await api.manifest("relocation")).body.formVersion;

      // Case 1: Paper signed page
      const c1 = (await api.createCase("relocation", fv)).body;
      let v1 = (await api.patchCase(c1.caseId, { version: c1.version, fields: VALID_FIELDS })).body.version;
      v1 = (await api.upload(c1.caseId, v1, "leasePages", "lease-ZL-2846-pages.pdf")).body.version;
      const paperBuf = pdfWithText("Contract No: ZL-2846 Signature Page Signing status: all parties signed");
      const up1 = await api.call("POST", `/api/v1/cases/${c1.caseId}/attachments`, {
        multipart: { version: String(v1), key: "signedProof", file: { name: "paper-signed-ZL-2846.pdf", mimeType: "application/pdf", buffer: paperBuf } },
      });
      expect(up1.status).toBe(200);
      const pc1 = await api.precheck(c1.caseId, up1.body.version);
      expect(pc1.status).toBe(200);
      expect(pc1.body.passed).toBe(true);
      expect((await api.getCase(c1.caseId)).body.status).toBe("DRAFT");

      // Case 2: Electronic completion certificate
      const c2 = (await api.createCase("relocation", fv)).body;
      let v2 = (await api.patchCase(c2.caseId, { version: c2.version, fields: VALID_FIELDS })).body.version;
      v2 = (await api.upload(c2.caseId, v2, "leasePages", "lease-ZL-2846-pages.pdf")).body.version;
      const esignBuf = pdfWithText("Contract No: ZL-2846 Certificate of Completion Signature status: completed");
      const up2 = await api.call("POST", `/api/v1/cases/${c2.caseId}/attachments`, {
        multipart: { version: String(v2), key: "signedProof", file: { name: "electronic-completion-ZL-2846.pdf", mimeType: "application/pdf", buffer: esignBuf } },
      });
      expect(up2.status).toBe(200);
      const pc2 = await api.precheck(c2.caseId, up2.body.version);
      expect(pc2.status).toBe(200);
      expect(pc2.body.passed).toBe(true);
      expect((await api.getCase(c2.caseId)).body.status).toBe("DRAFT");
    } finally {
      await ctx.dispose();
    }
  });

  test("AF-020 签署情况难判断时可转人工", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const appCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const revCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "reviewerA1") });
    const app = new Api(appCtx, origin);
    const rev = new Api(revCtx, origin);
    try {
      const fv = (await app.manifest("relocation")).body.formVersion;
      const c = (await app.createCase("relocation", fv)).body;
      let v = (await app.patchCase(c.caseId, { version: c.version, fields: VALID_FIELDS })).body.version;
      v = (await app.upload(c.caseId, v, "leasePages", "lease-ZL-2846-pages.pdf")).body.version;

      const unclearBuf = pdfWithText("Contract No: ZL-2846 Signature Page unclear blurred signature");
      const up = await app.call("POST", `/api/v1/cases/${c.caseId}/attachments`, {
        multipart: { version: String(v), key: "signedProof", file: { name: "unclear-signature-ZL-2846.pdf", mimeType: "application/pdf", buffer: unclearBuf } },
      });
      expect(up.status).toBe(200);
      v = up.body.version;

      const pc = await app.precheck(c.caseId, v);
      expect(pc.status).toBe(200);
      expect(pc.body.passed).toBe(true); // warning does not block manual-review submission
      expect(pc.body.issues.some((i: any) => i.code === "REVIEW_REQUIRED" && String(i.severity).toUpperCase() === "WARNING")).toBe(true);

      const conf = await app.requestConfirmation(c.caseId, v, pc.body.precheckId);
      expect(conf.status).toBe(201);
      const approved = await app.approve(confirmationIdFrom(conf.body.confirmationUrl), v + 1);
      expect(approved.status).toBe(200);
      expect(approved.body.status).toBe("SUBMITTED");

      // Reviewer sees REVIEW_REQUIRED warning and needsManualReview flag; not marked ACCEPTED
      const receiptId = approved.body.receipts[0].receiptId;
      const staffView = await rev.call("GET", `/api/v1/staff/cases/${c.caseId}/submissions/${receiptId}`);
      expect(staffView.status).toBe(200);
      expect(staffView.body.status).toBe("SUBMITTED");
      expect(staffView.body.snapshot.findings.some((f: any) => f.code === "REVIEW_REQUIRED")).toBe(true);
    } finally {
      await appCtx.dispose();
      await revCtx.dispose();
    }
  });

  test("AF-025 确认只提交一次", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const appCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const app = new Api(appCtx, origin);
    try {
      const fv = (await app.manifest("relocation")).body.formVersion;
      const c = (await app.createCase("relocation", fv)).body;
      let v = (await app.patchCase(c.caseId, { version: c.version, fields: VALID_FIELDS })).body.version;
      v = (await app.upload(c.caseId, v, "leasePages", "lease-ZL-2846-pages.pdf")).body.version;
      v = (await app.upload(c.caseId, v, "signedProof", "signed-ZL-2846.pdf")).body.version;
      const pc = await app.precheck(c.caseId, v);
      const conf = await app.requestConfirmation(c.caseId, v, pc.body.precheckId);
      const confId = confirmationIdFrom(conf.body.confirmationUrl);

      const idemKey = newKey();
      const first = await app.approve(confId, v + 1, idemKey);
      expect(first.status).toBe(200);
      expect(first.body.status).toBe("SUBMITTED");
      expect(first.body.receipts).toHaveLength(1);

      // Replay identical approve request with same Idempotency-Key (simulating lost response / double click)
      const second = await app.approve(confId, v + 1, idemKey);
      expect(second.status).toBe(200);
      expect(second.body.version).toBe(first.body.version);
      expect(second.body.receipts).toHaveLength(1);
      expect(second.body.receipts[0].receiptId).toBe(first.body.receipts[0].receiptId);
    } finally {
      await appCtx.dispose();
    }
  });

  test("AF-027 补件不能改动未指定字段", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const appCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const revCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "reviewerA1") });
    const app = new Api(appCtx, origin);
    const rev = new Api(revCtx, origin);
    try {
      const fv = (await app.manifest("relocation")).body.formVersion;
      const c = (await app.createCase("relocation", fv)).body;
      let v = (await app.patchCase(c.caseId, { version: c.version, fields: VALID_FIELDS })).body.version;
      v = (await app.upload(c.caseId, v, "leasePages", "lease-ZL-2846-pages.pdf")).body.version;
      v = (await app.upload(c.caseId, v, "signedProof", "signed-ZL-2846.pdf")).body.version;
      const pc = await app.precheck(c.caseId, v);
      const conf = await app.requestConfirmation(c.caseId, v, pc.body.precheckId);
      v = (await app.approve(confirmationIdFrom(conf.body.confirmationUrl), v + 1)).body.version;

      const corr = await rev.correction(c.caseId, v, ["signedProof"], "请补交清晰签署证明");
      expect([200, 201]).toContain(corr.status);
      v = corr.body.version;

      // Attempt to PATCH disallowed field leaseEnd -> 403 FIELD_NOT_ALLOWED
      const badPatch = await app.patchCase(c.caseId, { version: v, fields: { leaseEnd: "2028-05-31" } });
      expect(badPatch.status).toBe(403);
      expect(badPatch.body.code).toBe("FIELD_NOT_ALLOWED");

      // Attempt to replace disallowed attachment leasePages -> 403 FIELD_NOT_ALLOWED
      const badUpload = await app.upload(c.caseId, v, "leasePages", "lease-ZL-2846-replacement.pdf");
      expect(badUpload.status).toBe(403);
      expect(badUpload.body.code).toBe("FIELD_NOT_ALLOWED");

      const after = await app.getCase(c.caseId);
      expect(after.body.version).toBe(v);
      expect(after.body.fields.leaseEnd).toBe("2027-05-31");
    } finally {
      await appCtx.dispose();
      await revCtx.dispose();
    }
  });

  test("AF-030 撤回后旧操作不生效", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const appCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const revCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "reviewerA1") });
    const app = new Api(appCtx, origin);
    const rev = new Api(revCtx, origin);
    try {
      const fv = (await app.manifest("relocation")).body.formVersion;
      const c = (await app.createCase("relocation", fv)).body;
      let v = (await app.patchCase(c.caseId, { version: c.version, fields: VALID_FIELDS })).body.version;
      v = (await app.upload(c.caseId, v, "leasePages", "lease-ZL-2846-pages.pdf")).body.version;
      v = (await app.upload(c.caseId, v, "signedProof", "signed-ZL-2846.pdf")).body.version;
      const pc = await app.precheck(c.caseId, v);
      const conf = await app.requestConfirmation(c.caseId, v, pc.body.precheckId);
      const sub = await app.approve(confirmationIdFrom(conf.body.confirmationUrl), v + 1);
      const submittedVersion = sub.body.version;

      // Applicant withdraws
      const wd = await app.withdraw(c.caseId, submittedVersion);
      expect(wd.status).toBe(200);
      expect(wd.body.status).toBe("WITHDRAWN");

      // Reviewer attempts stale accept -> rejected (409)
      const staleAccept = await rev.review(c.caseId, submittedVersion);
      expect([403, 404, 409]).toContain(staleAccept.status);

      // Applicant still sees original receipt & WITHDRAWN status
      const after = await app.getCase(c.caseId);
      expect(after.body.status).toBe("WITHDRAWN");
      expect(after.body.receipts).toHaveLength(1);

      // Reviewer inbox no longer shows this case as pending
      const inbox = await rev.call("GET", "/api/v1/staff/inbox");
      expect(inbox.status).toBe(200);
      const items = inbox.body.items ?? inbox.body;
      expect(items.some((x: any) => x.caseId === c.caseId)).toBe(false);
    } finally {
      await appCtx.dispose();
      await revCtx.dispose();
    }
  });

  test("AF-038 待确认时修改内容使旧确认失效", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const appCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const revCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "reviewerA1") });
    const app = new Api(appCtx, origin);
    const rev = new Api(revCtx, origin);
    try {
      const fv = (await app.manifest("relocation")).body.formVersion;
      // 1. Initial submission AWAITING_CONFIRMATION -> edit address invalidates confirmation
      const c = (await app.createCase("relocation", fv)).body;
      let v = (await app.patchCase(c.caseId, { version: c.version, fields: VALID_FIELDS })).body.version;
      v = (await app.upload(c.caseId, v, "leasePages", "lease-ZL-2846-pages.pdf")).body.version;
      v = (await app.upload(c.caseId, v, "signedProof", "signed-ZL-2846.pdf")).body.version;
      const oldPc = await app.precheck(c.caseId, v);
      const oldConf = await app.requestConfirmation(c.caseId, v, oldPc.body.precheckId);
      const oldConfId = confirmationIdFrom(oldConf.body.confirmationUrl);
      v = v + 1;

      const edited = await app.patchCase(c.caseId, { version: v, fields: { address: "上海市静安区示例路 88 号 501 室" } });
      expect(edited.status).toBe(200);
      expect(edited.body.status).toBe("DRAFT");
      v = edited.body.version;

      const badApprove = await app.approve(oldConfId, v);
      expect(badApprove.status).toBe(409);
      expect(badApprove.body.code).toBe("CONFIRMATION_INVALIDATED");

      const badReuse = await app.requestConfirmation(c.caseId, v, oldPc.body.precheckId);
      expect(badReuse.status).toBe(409);

      const newPc = await app.precheck(c.caseId, v);
      const newConf = await app.requestConfirmation(c.caseId, v, newPc.body.precheckId);
      const sub1 = await app.approve(confirmationIdFrom(newConf.body.confirmationUrl), v + 1);
      expect(sub1.status).toBe(200);
      expect(sub1.body.receipts).toHaveLength(1);
      v = sub1.body.version;

      // 2. Correction AWAITING_CONFIRMATION -> replacing signedProof reverts to NEEDS_INFO & invalidates old confirmation
      const corr = await rev.correction(c.caseId, v, ["signedProof"], "请补交清晰证明");
      v = corr.body.version;
      v = (await app.upload(c.caseId, v, "signedProof", "signed-ZL-2846-v2.pdf")).body.version;
      const oldPc2 = await app.precheck(c.caseId, v);
      const oldConf2 = await app.requestConfirmation(c.caseId, v, oldPc2.body.precheckId);
      const oldConf2Id = confirmationIdFrom(oldConf2.body.confirmationUrl);
      v = v + 1;

      const replaced = await app.upload(c.caseId, v, "signedProof", "signed-ZL-2846-v3.pdf");
      expect(replaced.status).toBe(200);
      expect(replaced.body.status).toBe("NEEDS_INFO");
      v = replaced.body.version;

      const badApprove2 = await app.approve(oldConf2Id, v);
      expect(badApprove2.status).toBe(409);
      expect(badApprove2.body.code).toBe("CONFIRMATION_INVALIDATED");

      const newPc2 = await app.precheck(c.caseId, v);
      const newConf2 = await app.requestConfirmation(c.caseId, v, newPc2.body.precheckId);
      const sub2 = await app.approve(confirmationIdFrom(newConf2.body.confirmationUrl), v + 1);
      expect(sub2.status).toBe(200);
      expect(sub2.body.receipts).toHaveLength(2);
    } finally {
      await appCtx.dispose();
      await revCtx.dispose();
    }
  });

  test("AF-040 无法取得证明的人工例外", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const appCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const revCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "reviewerA1") });
    const spCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "specialist") });
    const agentCtx = await playwright.request.newContext();
    const app = new Api(appCtx, origin);
    const rev = new Api(revCtx, origin);
    const sp = new Api(spCtx, origin);
    const agent = new Api(agentCtx, origin);
    try {
      const fv = (await app.manifest("relocation")).body.formVersion;
      const c = (await app.createCase("relocation", fv)).body;
      let v = (await app.patchCase(c.caseId, { version: c.version, fields: VALID_FIELDS })).body.version;
      v = (await app.upload(c.caseId, v, "leasePages", "lease-ZL-2846-pages.pdf")).body.version;

      // Agent attempting to set manualReviewReason is rejected
      const agentPatch = await agent.call("PATCH", `/api/v1/cases/${c.caseId}`, {
        headers: { Authorization: "Bearer a2a_at_local_linxia_relocation" },
        body: { version: v, manualReviewReason: "alternativeUnavailable" },
      });
      expect(agentPatch.status).toBe(403);
      expect(agentPatch.body.code).toBe("FIELD_NOT_ALLOWED");

      // Applicant sets manualReviewReason in browser session
      const appPatch = await app.patchCase(c.caseId, { version: v, manualReviewReason: "alternativeUnavailable" });
      expect(appPatch.status).toBe(200);
      v = appPatch.body.version;

      const pc1 = await app.precheck(c.caseId, v);
      expect(pc1.status).toBe(200);
      expect(pc1.body.passed).toBe(true);
      expect(pc1.body.issues.some((i: any) => i.code === "MANUAL_REVIEW_REQUESTED")).toBe(true);

      const conf1 = await app.requestConfirmation(c.caseId, v, pc1.body.precheckId);
      const sub1 = await app.approve(confirmationIdFrom(conf1.body.confirmationUrl), v + 1);
      expect(sub1.status).toBe(200);
      v = sub1.body.version;

      // Reviewer requests signedProof
      const corr = await rev.correction(c.caseId, v, ["signedProof"], "请尝试补充签署证明");
      expect([200, 201]).toContain(corr.status);
      v = corr.body.version;

      // Applicant again indicates alternativeUnavailable and confirms -> escalates to specialist
      const appPatch2 = await app.patchCase(c.caseId, { version: v, manualReviewReason: "alternativeUnavailable" });
      expect(appPatch2.status).toBe(200);
      v = appPatch2.body.version;
      const pc2 = await app.precheck(c.caseId, v);
      expect(pc2.status).toBe(200);
      expect(pc2.body.passed).toBe(true);
      const conf2 = await app.requestConfirmation(c.caseId, v, pc2.body.precheckId);
      const sub2 = await app.approve(confirmationIdFrom(conf2.body.confirmationUrl), v + 1);
      expect(sub2.status).toBe(200);
      v = sub2.body.version;

      // Original reviewer is no longer assigned (403); specialist cannot directly accept or re-request (409 CORRECTION_ESCALATED)
      const revBlocked = await rev.review(c.caseId, v);
      expect([403, 409]).toContain(revBlocked.status);

      const spBlockedAccept = await sp.review(c.caseId, v);
      expect(spBlockedAccept.status).toBe(409);
      expect(spBlockedAccept.body.code).toBe("CORRECTION_ESCALATED");

      const spBlockedCorr = await sp.correction(c.caseId, v, ["signedProof"], "重复催件");
      expect(spBlockedCorr.status).toBe(409);
      expect(spBlockedCorr.body.code).toBe("CORRECTION_ESCALATED");

      // Specialist reads correctionId from submission view and resolves exception
      const spSnap = await sp.call("GET", `/api/v1/staff/cases/${c.caseId}/submissions/${sub2.body.receipts[1].receiptId}`);
      expect(spSnap.status).toBe(200);
      const correctionId = spSnap.body.correction?.correctionId ?? corr.body.correction?.correctionId;
      expect(correctionId).toBeTruthy();

      const resolved = await sp.call("POST", `/api/v1/staff/cases/${c.caseId}/resolve-exception`, {
        headers: csrfHeadersFor("specialist", origin),
        body: { version: v, correctionId, note: "专员核实出租方确认函，允许豁免标准签字页" },
      });
      expect(resolved.status).toBe(200);
      v = resolved.body.version;

      // Case returns to default reviewer who can now accept
      const accepted = await rev.review(c.caseId, v);
      expect(accepted.status).toBe(200);
      expect(accepted.body.status).toBe("ACCEPTED");

      // Verify leaseNo mismatch is NOT exempt even when manualReviewReason is set
      const cBad = (await app.createCase("relocation", fv)).body;
      let vb = (await app.patchCase(cBad.caseId, { version: cBad.version, fields: VALID_FIELDS, manualReviewReason: "alternativeUnavailable" })).body.version;
      vb = (await app.upload(cBad.caseId, vb, "leasePages", "lease-ZL-2846-pages.pdf")).body.version;
      vb = (await app.upload(cBad.caseId, vb, "signedProof", "proof-ZL-1730.pdf")).body.version;
      const pcBad = await app.precheck(cBad.caseId, vb);
      expect(pcBad.status).toBe(200);
      expect(pcBad.body.passed).toBe(false);
      expect(pcBad.body.issues.some((i: any) => i.code === "LEASE_NO_MISMATCH")).toBe(true);
    } finally {
      await appCtx.dispose();
      await revCtx.dispose();
      await spCtx.dispose();
      await agentCtx.dispose();
    }
  });
});
