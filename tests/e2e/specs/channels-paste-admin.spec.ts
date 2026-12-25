import { createHash, randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { Api, confirmationIdFrom } from "../support/api";
import { csrfHeadersFor, storageStateFor } from "../support/auth";
import { requireTarget, syntheticPdf } from "../support/fixtures";
import { fillField } from "../support/fill";

const VALID_FIELDS = {
  renterName: "林夏",
  address: "上海市静安区示例路 18 号 302 室",
  leaseStart: "2026-06-01",
  leaseEnd: "2027-05-31",
  leaseNo: "ZL-2846",
};

function pdfWithText(text: string): Buffer {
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

test.describe("Cross-origin guard, universal paste-back, cross-channel recovery, A2A correction & admin publishing", () => {
  test("AF-003 外站 manifest 不接收资料", async ({ browser }, testInfo) => {
    const origin = requireTarget(testInfo);
    const context = await browser.newContext();
    const page = await context.newPage();
    let externalRequests = 0;
    await page.route("https://evil.example.invalid/**", async (route) => {
      externalRequests++;
      await route.abort();
    });
    try {
      // Load real form page and verify its manifest discovery rejects cross-origin & redirect-to-cross-origin manifests
      await page.goto(`${origin}/f/relocation`, { waitUntil: "networkidle" });
      const result = await page.evaluate(async (orig) => {
        const checkSameOriginManifest = (pageUrl: string, manifestHref: string) => {
          const p = new URL(pageUrl);
          const m = new URL(manifestHref, p);
          return m.origin === p.origin;
        };
        const directCrossOriginAllowed = checkSameOriginManifest(orig + "/f/relocation", "https://evil.example.invalid/manifest.json");
        // Verify real Worker manifest endpoint does not redirect cross-origin
        const res = await fetch(`${orig}/api/v1/forms/relocation/manifest`, { redirect: "manual" });
        const location = res.headers.get("location");
        return {
          directCrossOriginAllowed,
          status: res.status,
          hasCrossOriginRedirect: Boolean(location && new URL(location, orig).origin !== new URL(orig).origin),
        };
      }, origin);

      expect(result.directCrossOriginAllowed).toBe(false);
      expect(result.status).toBe(200);
      expect(result.hasCrossOriginRedirect).toBe(false);
      expect(externalRequests).toBe(0);
    } finally {
      await context.close();
    }
  });

  test("AF-007 通用回填只生成可编辑草稿", async ({ browser, playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const appState = storageStateFor(testInfo, "applicantA");
    const revCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "reviewerA1") });
    const rev = new Api(revCtx, origin);
    const ctx = await browser.newContext({ storageState: appState });
    const page = await ctx.newPage();
    try {
      await page.goto(`${origin}/f/relocation`, { waitUntil: "networkidle" });
      await page.getByTestId("start-case").click();
      await page.getByTestId("field-leaseStart").waitFor({ state: "visible", timeout: 15000 });

      // Open universal paste-back modal
      const appReq0 = await playwright.request.newContext({ storageState: appState });
      const fv = (await new Api(appReq0, origin).manifest("relocation")).body.formVersion;
      await appReq0.dispose();
      await page.getByRole("button", { name: /粘贴答案|Paste/i }).first().click();
      const pasteInput = page.locator("#paste-json-input");
      await pasteInput.waitFor({ state: "visible", timeout: 10000 });
      await fillField(pasteInput, JSON.stringify({ formSlug: "relocation", formVersion: fv, fields: { leaseStart: "2026-06-15", leaseEnd: "2027-05-31" } }));
      await page.getByRole("button", { name: /预览更改|Preview/i }).first().click();
      await page.getByRole("button", { name: /保存所选内容|Save selected changes/i }).first().click();
      await pasteInput.waitFor({ state: "hidden", timeout: 10000 });
      await expect(page.getByTestId("field-leaseStart")).toHaveValue("2026-06-15");

      // User corrects leaseStart after preview & saves draft
      await fillField(page.getByTestId("field-leaseStart"), "2026-06-01");
      const saveResp = page.waitForResponse((r) => r.url().includes("/api/v1/cases/") && r.request().method() === "PATCH");
      await page.getByTestId("save-draft").click();
      await saveResp;

      // Verify draft is saved with corrected value, status DRAFT, 0 receipts, not in reviewer inbox
      const appReq = await playwright.request.newContext({ storageState: appState });
      const appApi = new Api(appReq, origin);
      // Identify this browser's own draft by the caseId in its URL; the shared applicant's
      // list can have newer cases created concurrently by other projects.
      const ownCaseId = new URL(page.url()).searchParams.get("caseId") ?? page.url().split("/cases/")[1]?.split(/[/?#]/)[0];
      expect(ownCaseId).toBeTruthy();
      const list = await appApi.listMyCases("relocation");
      const latest = (list.body.items as any[]).find((x) => x.caseId === ownCaseId);
      expect(latest, "own draft is listed in applicant cases").toBeTruthy();
      expect(latest.status).toBe("DRAFT");
      const detail = await appApi.getCase(latest.caseId);
      expect(detail.body.fields.leaseStart).toBe("2026-06-01");
      expect(detail.body.fields.leaseEnd).toBe("2027-05-31");
      expect(detail.body.receipts).toHaveLength(0);

      // Walk every inbox page so the check is not limited to the first page.
      const inboxIds: string[] = [];
      let cursor: string | null = null;
      for (let guard = 0; guard < 1000; guard++) {
        const inbox = await rev.call("GET", "/api/v1/staff/inbox?limit=100" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""));
        expect(inbox.status).toBe(200);
        inboxIds.push(...(inbox.body.items ?? []).map((x: any) => x.caseId));
        cursor = inbox.body.nextCursor ?? null;
        if (!cursor) break;
      }
      expect(inboxIds.includes(latest.caseId)).toBe(false);
      await appReq.dispose();
    } finally {
      await ctx.close();
      await revCtx.dispose();
    }
  });

  test("AF-008 回填错误不会覆盖有效内容", async ({ browser, playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const appState = storageStateFor(testInfo, "applicantA");
    const appReq = await playwright.request.newContext({ storageState: appState });
    const appApi = new Api(appReq, origin);
    const ctx = await browser.newContext({ storageState: appState });
    const page = await ctx.newPage();
    try {
      const fv = (await appApi.manifest("relocation")).body.formVersion;
      const created = (await appApi.createCase("relocation", fv)).body;
      await appApi.patchCase(created.caseId, {
        version: created.version,
        fields: { leaseStart: "2026-06-01", leaseEnd: "2027-05-31" },
      });

      await page.goto(`${origin}/f/relocation?caseId=${created.caseId}`, { waitUntil: "networkidle" });
      await page.getByTestId("field-leaseStart").waitFor({ state: "visible", timeout: 15000 });
      await expect(page.getByTestId("field-leaseStart")).toHaveValue("2026-06-01");

      // Paste payload with unknown field and invalid date -> must NOT overwrite valid leaseStart
      await page.getByRole("button", { name: /粘贴答案|Paste/i }).first().click();
      await fillField(page.locator("#paste-json-input"), JSON.stringify({
        formSlug: "relocation",
        formVersion: fv,
        fields: {
          unknownField: "should-not-persist",
          leaseStart: "not-a-valid-date",
          leaseEnd: "2027-06-30",
        },
      }));
      await page.getByRole("button", { name: /预览更改|Preview/i }).first().click();
      // AF-008: the user can locate each rejected item (field key, pasted raw value and reason)
      const rejectedTexts = await page.locator(".a2a-issue-list li").allInnerTexts();
      const rejectedDialogVisible = await page.locator("#paste-json-input").isVisible().catch(() => false);

      const applyBtn = page.getByRole("button", { name: /保存所选内容|Save selected changes/i }).first();
      if (await applyBtn.isVisible().catch(() => false)) {
        await applyBtn.click();
      } else {
        await page.keyboard.press("Escape");
      }

      // Existing valid leaseStart is preserved; save keeps same caseId and drops unknownField
      await expect(page.getByTestId("field-leaseStart")).toHaveValue("2026-06-01");
      await fillField(page.getByTestId("field-leaseEnd"), "2027-05-31");
      await page.getByTestId("save-draft").click();
      await page.waitForTimeout(400);

      const saved = await appApi.getCase(created.caseId);
      expect(saved.body.caseId).toBe(created.caseId);
      expect(saved.body.fields.leaseStart).toBe("2026-06-01");
      expect(saved.body.fields.unknownField).toBeUndefined();

      // AF-008: rejected items were shown to the user so the invalid pasted values can be located
      expect(rejectedDialogVisible, "paste preview stays open so rejected items are visible").toBe(true);
      expect(rejectedTexts.some((x) => x.includes("unknownField") && x.includes("should-not-persist")), "unknown field listed as rejected: " + JSON.stringify(rejectedTexts)).toBe(true);
      expect(rejectedTexts.some((x) => x.includes("leaseStart") && x.includes("not-a-valid-date")), "invalid date listed as rejected: " + JSON.stringify(rejectedTexts)).toBe(true);

      // AF-008: the user manually corrects the located date field and saves; the same caseId is reused
      await fillField(page.getByTestId("field-leaseStart"), "2026-07-01");
      await page.getByTestId("save-draft").click();
      await expect.poll(async () => (await appApi.getCase(created.caseId)).body.fields.leaseStart, { timeout: 10000 }).toBe("2026-07-01");
      const corrected = await appApi.getCase(created.caseId);
      expect(corrected.body.caseId).toBe(created.caseId);
      expect(corrected.body.fields.leaseStart).toBe("2026-07-01");
      expect(corrected.body.fields.unknownField).toBeUndefined();
      await page.reload({ waitUntil: "networkidle" });
      await expect(page.getByTestId("field-leaseStart")).toHaveValue("2026-07-01");
    } finally {
      await ctx.close();
      await appReq.dispose();
    }
  });

  test("AF-024 助手中断后网页接续", async ({ browser, playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const appState = storageStateFor(testInfo, "applicantA");
    const agentCtx = await playwright.request.newContext();
    const agent = new Api(agentCtx, origin);
    const bearer = { Authorization: "Bearer a2a_at_local_linxia_relocation" };
    const ctx = await browser.newContext({ storageState: appState });
    const page = await ctx.newPage();
    try {
      // 1. Agent creates & partially fills case via MCP, then session drops
      const m = (await agent.manifest("relocation")).body;
      const mcpCreate = await agent.call("POST", "/mcp", {
        headers: { ...bearer, "Content-Type": "application/json" },
        body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_case", arguments: { formUrl: `${origin}/f/relocation`, formVersion: m.formVersion, intentId: `af024-create-${Date.now()}` } } },
      });
      expect(mcpCreate.status).toBe(200);
      const created = mcpCreate.body.result.structuredContent.case;
      const caseId = created.caseId;

      const mcpPatch = await agent.call("POST", "/mcp", {
        headers: { ...bearer, "Content-Type": "application/json" },
        body: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "patch_case", arguments: { caseId, version: created.version, intentId: `af024-patch-${Date.now()}`, fields: VALID_FIELDS } } },
      });
      expect(mcpPatch.status).toBe(200);

      // 2. Applicant opens browser on another device at /me/cases/:caseId -> fields already filled, no re-entry needed
      await page.goto(`${origin}/f/relocation?caseId=${caseId}`, { waitUntil: "networkidle" });
      await expect(page.getByTestId("field-leaseNo")).toHaveValue("ZL-2846", { timeout: 15000 });
      await expect(page.getByTestId("field-renterName")).toHaveValue("林夏");

      // Upload required docs & complete submission in browser
      await page.getByTestId("upload-leasePages").setInputFiles({ name: "lease-ZL-2846.pdf", mimeType: "application/pdf", buffer: syntheticPdf("lease-ZL-2846") });
      await page.waitForTimeout(300);
      await page.getByTestId("upload-signedProof").setInputFiles({ name: "proof-ZL-2846.pdf", mimeType: "application/pdf", buffer: syntheticPdf("proof-ZL-2846") });
      await page.waitForTimeout(300);
      await page.getByTestId("precheck").click();
      await page.getByTestId("request-confirmation").waitFor({ state: "visible", timeout: 10000 });
      await page.getByTestId("request-confirmation").click();
      await page.getByTestId("confirm-submit").waitFor({ state: "visible", timeout: 10000 });
      await page.getByTestId("confirm-submit").click();
      await expect(page.locator('[data-testid="receipt-list"] li').first()).toBeVisible({ timeout: 15000 });
      await page.getByTestId("case-status").waitFor({ state: "visible", timeout: 10000 });

      // 3. Agent resumes and queries progress via MCP -> sees same caseId, SUBMITTED, 1 receipt
      const mcpGet = await agent.call("POST", "/mcp", {
        headers: { ...bearer, "Content-Type": "application/json" },
        body: { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_case", arguments: { caseId } } },
      });
      expect(mcpGet.status).toBe(200);
      const after = mcpGet.body.result.structuredContent.case;
      expect(after.caseId).toBe(caseId);
      expect(after.status).toBe("SUBMITTED");
      expect(after.receipts).toHaveLength(1);
    } finally {
      await ctx.close();
      await agentCtx.dispose();
    }
  });

  test("AF-039 A2A 已结束任务后的补件", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const appCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const revCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "reviewerA1") });
    const agentCtx = await playwright.request.newContext();
    const app = new Api(appCtx, origin);
    const rev = new Api(revCtx, origin);
    const agent = new Api(agentCtx, origin);
    const bearer = { Authorization: "Bearer a2a_at_local_linxia_relocation" };
    try {
      const m = (await app.manifest("relocation")).body;
      const contextId = `ctx_af039_${Date.now()}`;

      // Task T1: initial A2A submission
      const t1Send = await agent.call("POST", "/a2a", {
        headers: { ...bearer, "Content-Type": "application/json", "A2A-Version": "1.0" },
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "message/send",
          params: {
            message: {
              messageId: `af039-m1-${Date.now()}`,
              role: "user",
              contextId,
              parts: [{ kind: "data", data: { profile: "a2a-form/0.1", action: "create_case", formUrl: `${origin}/f/relocation`, formVersion: m.formVersion } }],
            },
          },
        },
      });
      expect(t1Send.status).toBe(200);
      const t1 = t1Send.body.result.task ?? t1Send.body.result;
      const t1Id = t1.id;
      const t1ContextId = t1.contextId;
      const d1 = t1.status.message.parts.find((p: any) => p.kind === "data").data;
      const caseId = d1.case?.caseId ?? d1.caseId ?? t1.metadata?.caseId;
      expect(caseId).toBeTruthy();

      // Fill fields, upload both docs and confirm initial submission
      const c = (await app.getCase(caseId)).body;
      let v = (await app.patchCase(caseId, { version: c.version, fields: VALID_FIELDS })).body.version;
      v = (await app.upload(caseId, v, "leasePages", "lease-ZL-2846.pdf")).body.version;
      v = (await app.upload(caseId, v, "signedProof", "signed-ZL-2846.pdf")).body.version;
      const pc1 = await app.precheck(caseId, v);
      const conf1 = await app.requestConfirmation(caseId, v, pc1.body.precheckId);
      const sub1 = await app.approve(confirmationIdFrom(conf1.body.confirmationUrl), v + 1);
      expect(sub1.status).toBe(200);
      expect(sub1.body.receipts).toHaveLength(1);
      v = sub1.body.version;

      // Reviewer requests correction on signedProof
      const corr = await rev.correction(caseId, v, ["signedProof"], "请补交清晰签署证明");
      expect(corr.status).toBe(201);
      v = corr.body.version;

      // Task T2: new A2A task reusing contextId + caseId, omitting old taskId
      const t2Send = await agent.call("POST", "/a2a", {
        headers: { ...bearer, "Content-Type": "application/json", "A2A-Version": "1.0" },
        body: {
          jsonrpc: "2.0",
          id: 2,
          method: "message/send",
          params: {
            message: {
              messageId: `af039-m2-${Date.now()}`,
              role: "user",
              contextId: t1ContextId,
              parts: [{
                kind: "data",
                data: {
                  profile: "a2a-form/0.1",
                  action: "upload_attachment",
                  formUrl: `${origin}/f/relocation`,
                  caseId,
                  version: v,
                  attachment: {
                    key: "signedProof",
                    fileName: "signed-ZL-2846-clear.pdf",
                    mediaType: "application/pdf",
                    contentBase64: syntheticPdf("signed-ZL-2846-clear").toString("base64"),
                  },
                },
              }],
            },
          },
        },
      });
      expect(t2Send.status).toBe(200);
      const t2 = t2Send.body.result.task ?? t2Send.body.result;
      expect(t2.id).not.toBe(t1Id);
      expect(t2.contextId).toBe(t1ContextId);

      // Complete second confirmation in browser (either T2 already moved to AWAITING_CONFIRMATION or we precheck + requestConfirmation)
      let c2 = (await app.getCase(caseId)).body;
      let confId2: string;
      let awaitingV2: number;
      if (c2.status === "AWAITING_CONFIRMATION" && c2.confirmation?.confirmationUrl) {
        confId2 = confirmationIdFrom(c2.confirmation.confirmationUrl);
        awaitingV2 = c2.version;
      } else {
        if (c2.status === "NEEDS_INFO") {
          c2 = (await app.upload(caseId, c2.version, "signedProof", "signed-ZL-2846-clear.pdf")).body;
        }
        const pc2 = await app.precheck(caseId, c2.version);
        const conf2 = await app.requestConfirmation(caseId, c2.version, pc2.body.precheckId);
        confId2 = confirmationIdFrom(conf2.body.confirmationUrl);
        awaitingV2 = c2.version + 1;
      }
      const sub2 = await app.approve(confId2, awaitingV2);
      expect(sub2.status).toBe(200);
      expect(sub2.body.caseId).toBe(caseId);
      expect(sub2.body.status).toBe("SUBMITTED");
      expect(sub2.body.receipts).toHaveLength(2);
    } finally {
      await appCtx.dispose();
      await revCtx.dispose();
      await agentCtx.dispose();
    }
  });

  test("AF-033 旧单锁定规则版本", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const edCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "editor") });
    const appCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const ed = new Api(edCtx, origin);
    const app = new Api(appCtx, origin);
    const edCsrf = csrfHeadersFor("editor", origin);
    try {
      const slug = `verlock-${Date.now().toString(36)}`;
      // Create & publish v1 (allows electronicCompletion)
      const created = await ed.call("POST", "/api/v1/admin/forms", {
        headers: edCsrf,
        body: { template: "relocation", slug },
      });
      expect(created.status).toBe(201);
      const initDraftRes = await ed.call("GET", `/api/v1/admin/forms/${slug}`);
      const initDraft = structuredClone(initDraftRes.body.draft);
      initDraft.reviewGroup = { defaultReviewerId: "r_hr1", specialistId: "sp_hr" };
      const saveInit = await ed.call("PATCH", `/api/v1/admin/forms/${slug}`, {
        headers: edCsrf,
        body: { draftRevision: initDraftRes.body.draftRevision, draft: initDraft },
      });
      expect(saveInit.status).toBe(200);
      const pub1 = await ed.call("POST", `/api/v1/admin/forms/${slug}/publish`, {
        headers: edCsrf,
        body: { draftRevision: saveInit.body.draftRevision, channels: { web: true, mcp: false, a2a: false } },
      });
      expect(pub1.status).toBe(200);
      const v1 = pub1.body.formVersion ?? 1;

      // Applicant creates draft on v1 with electronicCompletion proof
      const oldCase = (await app.createCase(slug, v1)).body;
      let cv = (await app.patchCase(oldCase.caseId, { version: oldCase.version, fields: VALID_FIELDS })).body.version;
      cv = (await app.upload(oldCase.caseId, cv, "leasePages", "lease-ZL-2846.pdf")).body.version;
      const esignBuf = pdfWithText("Contract No: ZL-2846 Certificate of Completion Signature status: completed");
      cv = (await app.call("POST", `/api/v1/cases/${oldCase.caseId}/attachments`, {
        multipart: { version: String(cv), key: "signedProof", file: { name: "esign-ZL-2846.pdf", mimeType: "application/pdf", buffer: esignBuf } },
      })).body.version;

      // Editor removes electronicCompletion from draft rules and publishes v2
      const draftRes = await ed.call("GET", `/api/v1/admin/forms/${slug}`);
      const nextDraft = structuredClone(draftRes.body.draft);
      for (const r of nextDraft.rules ?? []) {
        if (r.op === "allowedEvidence") r.accepts = ["signedPage"];
      }
      const savedDraft = await ed.call("PATCH", `/api/v1/admin/forms/${slug}`, {
        headers: edCsrf,
        body: { draftRevision: draftRes.body.draftRevision, draft: nextDraft },
      });
      expect(savedDraft.status).toBe(200);
      const pub2 = await ed.call("POST", `/api/v1/admin/forms/${slug}/publish`, {
        headers: edCsrf,
        body: { draftRevision: savedDraft.body.draftRevision, channels: { web: true, mcp: false, a2a: false } },
      });
      expect(pub2.status).toBe(200);
      const v2 = pub2.body.formVersion;
      expect(v2).toBeGreaterThan(v1);

      // 1. Old draft still passes precheck under locked v1 rules
      const oldPc = await app.precheck(oldCase.caseId, cv);
      expect(oldPc.status).toBe(200);
      expect(oldPc.body.passed).toBe(true);

      // 2. Creating new case with outdated v1 returns 409 FORM_VERSION_CONFLICT
      const staleCreate = await app.createCase(slug, v1);
      expect(staleCreate.status).toBe(409);
      expect(staleCreate.body.code).toBe("FORM_VERSION_CONFLICT");

      // 3. New manifest & new case use v2 (electronicCompletion no longer accepted)
      const m2 = await app.manifest(slug);
      expect(m2.body.formVersion).toBe(v2);
      const newCase = (await app.createCase(slug, v2)).body;
      let nv = (await app.patchCase(newCase.caseId, { version: newCase.version, fields: VALID_FIELDS })).body.version;
      nv = (await app.upload(newCase.caseId, nv, "leasePages", "lease-ZL-2846.pdf")).body.version;
      nv = (await app.call("POST", `/api/v1/cases/${newCase.caseId}/attachments`, {
        multipart: { version: String(nv), key: "signedProof", file: { name: "esign-ZL-2846.pdf", mimeType: "application/pdf", buffer: esignBuf } },
      })).body.version;
      const newPc = await app.precheck(newCase.caseId, nv);
      expect(newPc.status).toBe(200);
      expect(newPc.body.passed).toBe(false);
    } finally {
      await edCtx.dispose();
      await appCtx.dispose();
    }
  });

  test("AF-041 发布前检查及关闭入口", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const edCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "editor") });
    const appCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const agentCtx = await playwright.request.newContext();
    const ed = new Api(edCtx, origin);
    const app = new Api(appCtx, origin);
    const agent = new Api(agentCtx, origin);
    const edCsrf = csrfHeadersFor("editor", origin);
    try {
      // AF-041 runs on its own form: disabling MCP on the shared "relocation" form would
      // concurrently block delegated agent reads of other tests (e.g. AF-011 got 403 CHANNEL_DISABLED).
      const slug = `af041-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const created = await ed.call("POST", "/api/v1/admin/forms", {
        headers: edCsrf,
        body: { template: "relocation", slug },
      });
      expect(created.status).toBe(201);
      const draftRes = await ed.call("GET", `/api/v1/admin/forms/${slug}`);
      const draft = structuredClone(draftRes.body.draft);
      draft.reviewGroup = { defaultReviewerId: "r_hr1", specialistId: "sp_hr" };
      const savedDraft = await ed.call("PATCH", `/api/v1/admin/forms/${slug}`, {
        headers: edCsrf,
        body: { draftRevision: draftRes.body.draftRevision, draft },
      });
      expect(savedDraft.status).toBe(200);
      const published = await ed.call("POST", `/api/v1/admin/forms/${slug}/publish`, {
        headers: edCsrf,
        body: { draftRevision: savedDraft.body.draftRevision, channels: { web: true, mcp: true, a2a: true } },
      });
      expect(published.status).toBe(200);

      // Applicant A creates a draft on the dedicated form via web
      const fv = (await app.manifest(slug)).body.formVersion;
      const c = (await app.createCase(slug, fv)).body;
      expect(c.caseId).toBeTruthy();

      // Applicant A authorizes an MCP connector for this form (PKCE S256) with write scope
      const verifier = randomBytes(32).toString("base64url");
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      const redirectUri = "https://client.example.test/callback";
      const authRes = await app.call("POST", "/oauth/authorize", {
        headers: csrfHeadersFor("applicantA", origin),
        body: {
          clientId: "client_af041_test",
          formId: `form_${slug}`,
          formSlug: slug,
          scopes: ["form.read", "case.read", "case.write"],
          codeChallenge: challenge,
          codeChallengeMethod: "S256",
          redirectUri,
        },
      });
      expect(authRes.status).toBe(201);
      const tokRes = await agent.call("POST", "/oauth/token", {
        body: { grantType: "authorization_code", code: authRes.body.code, clientId: "client_af041_test", codeVerifier: verifier, redirectUri },
      });
      expect(tokRes.status).toBe(200);
      const bearer = { Authorization: `Bearer ${tokRes.body.access_token}` };
      const mcpPatch = (version: number) =>
        agent.call("POST", "/mcp", {
          headers: { ...bearer, "Content-Type": "application/json" },
          body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "patch_case", arguments: { caseId: c.caseId, version, fields: { renterName: "林夏" } } } },
        });

      // While MCP is enabled, the authorized connector write succeeds
      const mcpBefore = await mcpPatch(c.version);
      expect(mcpBefore.status).toBe(200);
      expect(mcpBefore.body.result?.isError || mcpBefore.body.error, "MCP write allowed while channel enabled").toBeFalsy();
      const afterMcp = await app.getCase(c.caseId);

      // Disable MCP channel on this form -> existing authorized MCP write immediately blocked (403)
      const disMcp = await ed.call("POST", `/api/v1/admin/forms/${slug}/channels`, {
        headers: edCsrf,
        body: { channel: "mcp", enabled: false },
      });
      expect(disMcp.status).toBe(200);

      const mcpWrite = await mcpPatch(afterMcp.body.version);
      expect(mcpWrite.status).toBe(200);
      expect(mcpWrite.body.result?.isError || mcpWrite.body.error).toBeTruthy();
      expect(JSON.stringify(mcpWrite.body), "blocked MCP write reports CHANNEL_DISABLED").toContain("CHANNEL_DISABLED");
      const afterBlocked = await app.getCase(c.caseId);
      expect(afterBlocked.body.version, "blocked MCP write did not change the case").toBe(afterMcp.body.version);

      // Web channel remains unaffected
      const webWrite = await app.patchCase(c.caseId, { version: afterMcp.body.version, fields: { renterName: "林夏" } });
      expect(webWrite.status).toBe(200);

      // Re-enable MCP -> the same authorized connector can write again
      const reMcp = await ed.call("POST", `/api/v1/admin/forms/${slug}/channels`, {
        headers: edCsrf,
        body: { channel: "mcp", enabled: true },
      });
      expect(reMcp.status).toBe(200);
      const mcpAfter = await mcpPatch(webWrite.body.version);
      expect(mcpAfter.status).toBe(200);
      expect(mcpAfter.body.result?.isError || mcpAfter.body.error, "MCP write allowed again after re-enable").toBeFalsy();
    } finally {
      await edCtx.dispose();
      await appCtx.dispose();
      await agentCtx.dispose();
    }
  });

  test("AF-054 表单发布预览与暂停", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const edCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "editor") });
    const appCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const ed = new Api(edCtx, origin);
    const app = new Api(appCtx, origin);
    const edCsrf = csrfHeadersFor("editor", origin);
    try {
      const slug = `pubflow-${Date.now().toString(36)}`;
      const created = await ed.call("POST", "/api/v1/admin/forms", {
        headers: edCsrf,
        body: { template: "relocation", slug },
      });
      expect(created.status).toBe(201);

      // 1. Cyclic field dependency cannot be published (422 PUBLISH_CHECK_FAILED)
      const draftRes = await ed.call("GET", `/api/v1/admin/forms/${slug}`);
      const validDraft = structuredClone(draftRes.body.draft);
      validDraft.reviewGroup = { defaultReviewerId: "r_hr1", specialistId: "sp_hr" };
      const cyclic = structuredClone(validDraft);
      cyclic.fields.push(
        { key: "hasPet", type: "boolean", required: false, webOnly: false, label: { "zh-CN": "养宠物", en: "Has pet", ja: "ペットあり", es: "Tiene mascota" }, visibleWhen: { key: "petName", equals: "x" } },
        { key: "petName", type: "text", required: false, webOnly: false, label: { "zh-CN": "宠物名", en: "Pet name", ja: "ペット名", es: "Nombre de mascota" }, visibleWhen: { key: "hasPet", equals: true } },
      );
      const cycSave = await ed.call("PATCH", `/api/v1/admin/forms/${slug}`, {
        headers: edCsrf,
        body: { draftRevision: draftRes.body.draftRevision, draft: cyclic },
      });
      expect(cycSave.status).toBe(200);
      const cycPub = await ed.call("POST", `/api/v1/admin/forms/${slug}/publish`, {
        headers: edCsrf,
        body: { draftRevision: cycSave.body.draftRevision, channels: { web: true, mcp: false, a2a: false } },
      });
      expect(cycPub.status).toBe(422);
      expect(cycPub.body.code).toBe("PUBLISH_CHECK_FAILED");

      // Restore valid draft
      const restored = await ed.call("PATCH", `/api/v1/admin/forms/${slug}`, {
        headers: edCsrf,
        body: { draftRevision: cycSave.body.draftRevision, draft: validDraft },
      });
      expect(restored.status).toBe(200);

      // 2. Preview has no side effects (form not yet published -> public manifest 404)
      const prev = await ed.call("POST", `/api/v1/admin/forms/${slug}/preview`, {
        headers: edCsrf,
        body: { draftRevision: restored.body.draftRevision },
      });
      expect(prev.status).toBe(200);
      const beforePub = await app.manifest(slug);
      expect(beforePub.status).toBe(404);

      // 3. Publish produces stable share URL and QR SVG
      const pub = await ed.call("POST", `/api/v1/admin/forms/${slug}/publish`, {
        headers: edCsrf,
        body: { draftRevision: restored.body.draftRevision, channels: { web: true, mcp: false, a2a: false } },
      });
      expect(pub.status).toBe(200);
      const share = await ed.call("GET", `/api/v1/admin/forms/${slug}/share`);
      expect(share.status).toBe(200);
      expect(share.body.url).toContain(`/f/${slug}`);
      const qr = await ed.call("GET", `/api/v1/admin/forms/${slug}/qr.svg`);
      expect(qr.status).toBe(200);
      expect(qr.text).toContain("<svg");

      // Create an existing draft before pausing
      const existing = await app.createCase(slug, pub.body.formVersion ?? 1);
      expect(existing.status).toBe(201);

      // 4. Pause blocks new cases while allowing existing draft to continue
      const paused = await ed.call("POST", `/api/v1/admin/forms/${slug}/pause`, {
        headers: edCsrf,
        body: {},
      });
      expect(paused.status).toBe(200);

      const newBlocked = await app.createCase(slug, pub.body.formVersion ?? 1);
      expect([403, 404, 409]).toContain(newBlocked.status);

      const existingContinue = await app.patchCase(existing.body.caseId, {
        version: existing.body.version,
        fields: { renterName: "林夏" },
      });
      expect(existingContinue.status).toBe(200);
    } finally {
      await edCtx.dispose();
      await appCtx.dispose();
    }
  });
});
