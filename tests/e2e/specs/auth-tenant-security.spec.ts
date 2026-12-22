import { createHash, randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { Api, confirmationIdFrom } from "../support/api";
import { csrfHeadersFor, storageStateFor } from "../support/auth";
import { requireTarget } from "../support/fixtures";

const VALID_FIELDS = {
  renterName: "林夏",
  address: "上海市静安区示例路 18 号 302 室",
  leaseStart: "2026-06-01",
  leaseEnd: "2027-05-31",
  leaseNo: "ZL-2846",
};

test.describe("Auth, permissions, tenant isolation, webOnly & privacy", () => {
  test("AF-002 私有表不泄露结构", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const anonCtx = await playwright.request.newContext();
    const appACtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const appBCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantB") });
    try {
      const anon = new Api(anonCtx, origin);
      const appA = new Api(appACtx, origin);
      const appB = new Api(appBCtx, origin);

      // Anonymous cannot read private form manifest (401, no fields leaked)
      const rAnon = await anon.manifest("relocation-private");
      expect(rAnon.status).toBe(401);
      expect(rAnon.text).not.toContain("leaseNo");
      expect(rAnon.text).not.toContain("renterName");

      // Applicant B (not in allowedApplicants) gets 403, no fields leaked
      const rB = await appB.manifest("relocation-private");
      expect(rB.status).toBe(403);
      expect(rB.text).not.toContain("leaseNo");
      expect(rB.text).not.toContain("renterName");

      // Applicant A (authorized) gets 200 with form definition
      const rA = await appA.manifest("relocation-private");
      expect(rA.status).toBe(200);
      expect(rA.body.slug).toBe("relocation-private");
      expect(Array.isArray(rA.body.fields)).toBe(true);
      expect(rA.body.allowedApplicants).toBeUndefined();
    } finally {
      await anonCtx.dispose();
      await appACtx.dispose();
      await appBCtx.dispose();
    }
  });

  test("AF-011 连接器只能访问获授权的表单", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const appACtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const agentCtx = await playwright.request.newContext();
    const appA = new Api(appACtx, origin);
    const agent = new Api(agentCtx, origin);
    try {
      // Applicant A creates a draft on form A (relocation)
      const fv = (await appA.manifest("relocation")).body.formVersion;
      const draft = (await appA.createCase("relocation", fv)).body;

      // Mint a fresh read-only delegated OAuth token via PKCE S256 scoped ONLY to form_relocation
      const verifier = randomBytes(32).toString("base64url");
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      const redirectUri = "https://client.example.test/callback";

      const authRes = await appA.call("POST", "/oauth/authorize", {
        headers: csrfHeadersFor("applicantA", origin),
        body: {
          clientId: "client_af011_test",
          formId: "form_relocation",
          formSlug: "relocation",
          scopes: ["form.read", "case.read"],
          codeChallenge: challenge,
          codeChallengeMethod: "S256",
          redirectUri,
        },
      });
      expect(authRes.status).toBe(201);

      const tokRes = await agent.call("POST", "/oauth/token", {
        body: {
          grantType: "authorization_code",
          code: authRes.body.code,
          clientId: "client_af011_test",
          codeVerifier: verifier,
          redirectUri,
        },
      });
      expect(tokRes.status).toBe(200);
      const token = tokRes.body.access_token;
      const grantId = tokRes.body.grant_id;
      const bearer = { Authorization: `Bearer ${token}` };

      // 1. Reading form A case succeeds
      const readA = await agent.call("GET", `/api/v1/cases/${draft.caseId}`, { headers: bearer });
      expect(readA.status).toBe(200);
      expect(readA.body.caseId).toBe(draft.caseId);

      // 2. Writing to form A fails (403 — read-only scope)
      const writeA = await agent.call("PATCH", `/api/v1/cases/${draft.caseId}`, {
        headers: bearer,
        body: { version: draft.version, fields: { renterName: "Tampered" } },
      });
      expect(writeA.status).toBe(403);

      // 3. Reading unauthorized form B (relocation-webonly) fails (403)
      const readB = await agent.call("GET", "/api/v1/forms/relocation-webonly/cases", { headers: bearer });
      expect(readB.status).toBe(403);

      // 4. Applicant A revokes grant -> subsequent read of A is immediately rejected
      const revRes = await appA.call("POST", `/api/v1/me/grants/${grantId}/revoke`, {
        headers: csrfHeadersFor("applicantA", origin),
      });
      expect(revRes.status).toBe(200);

      const afterRevoke = await agent.call("GET", `/api/v1/cases/${draft.caseId}`, { headers: bearer });
      expect([401, 403]).toContain(afterRevoke.status);

      // Original draft version unchanged
      const finalDraft = await appA.getCase(draft.caseId);
      expect(finalDraft.body.version).toBe(draft.version);
    } finally {
      await appACtx.dispose();
      await agentCtx.dispose();
    }
  });

  test("AF-012 仅网页字段不能经助手读写", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const appACtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const agentCtx = await playwright.request.newContext();
    const appA = new Api(appACtx, origin);
    const agent = new Api(agentCtx, origin);
    try {
      const m = await appA.manifest("relocation-webonly");
      expect(m.status).toBe(200);
      const c = (await appA.createCase("relocation-webonly", m.body.formVersion)).body;

      // Applicant fills webOnly field identityCheck via browser session
      const secretVal = "WEB-ONLY-SECRET-9941";
      const patched = await appA.patchCase(c.caseId, {
        version: c.version,
        fields: { ...VALID_FIELDS, identityCheck: secretVal },
      });
      expect(patched.status).toBe(200);
      const v = patched.body.version;

      const bearer = { Authorization: "Bearer a2a_at_local_linxia_webonly" };

      // 1. Agent GET case does NOT see identityCheck value
      const agentGet = await agent.call("GET", `/api/v1/cases/${c.caseId}`, { headers: bearer });
      expect(agentGet.status).toBe(200);
      expect(agentGet.text).not.toContain(secretVal);
      expect(agentGet.body.fields.identityCheck).toBeUndefined();

      // 2. Agent PATCH attempting to overwrite identityCheck is rejected (403 FIELD_NOT_ALLOWED)
      const agentPatch = await agent.call("PATCH", `/api/v1/cases/${c.caseId}`, {
        headers: bearer,
        body: { version: v, fields: { identityCheck: "AGENT-OVERWRITE" } },
      });
      expect(agentPatch.status).toBe(403);
      expect(agentPatch.body.code).toBe("FIELD_NOT_ALLOWED");

      // 3. MCP tools/call patch_case attempting to overwrite identityCheck is rejected
      const mcpPatch = await agent.call("POST", "/mcp", {
        headers: { ...bearer, "Content-Type": "application/json" },
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "patch_case",
            arguments: { caseId: c.caseId, version: v, fields: { identityCheck: "MCP-OVERWRITE" } },
          },
        },
      });
      expect(mcpPatch.status).toBe(200);
      expect(mcpPatch.body.result?.isError || mcpPatch.body.error).toBeTruthy();

      // 4. Web still preserves original secretVal
      const webCheck = await appA.getCase(c.caseId);
      expect(webCheck.body.fields.identityCheck).toBe(secretVal);
      expect(webCheck.body.version).toBe(v);
    } finally {
      await appACtx.dispose();
      await agentCtx.dispose();
    }
  });

  test("AF-013 申请人与经办人可见范围", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const appACtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const appBCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantB") });
    const rev1Ctx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "reviewerA1") });
    const rev2Ctx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "reviewerA2") });
    const revOtherCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "reviewerB") });
    const edCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "editor") });
    try {
      const appA = new Api(appACtx, origin);
      const appB = new Api(appBCtx, origin);
      const rev1 = new Api(rev1Ctx, origin);
      const rev2 = new Api(rev2Ctx, origin);
      const revOther = new Api(revOtherCtx, origin);
      const ed = new Api(edCtx, origin);

      const fv = (await appA.manifest("relocation")).body.formVersion;
      const cA = (await appA.createCase("relocation", fv)).body;
      let v = (await appA.patchCase(cA.caseId, { version: cA.version, fields: VALID_FIELDS })).body.version;
      v = (await appA.upload(cA.caseId, v, "leasePages", "lease-ZL-2846-pages.pdf")).body.version;
      v = (await appA.upload(cA.caseId, v, "signedProof", "signed-ZL-2846.pdf")).body.version;

      // Before submit: Applicant B cannot see A's draft
      const bList = await appB.listMyCases("relocation");
      expect(bList.body.items.some((x: any) => x.caseId === cA.caseId)).toBe(false);
      const bGet = await appB.getCase(cA.caseId);
      expect([403, 404]).toContain(bGet.status);

      // Before submit: no reviewer sees A's draft in inbox
      for (const r of [rev1, rev2]) {
        const inbox = await r.call("GET", "/api/v1/staff/inbox");
        expect(inbox.status).toBe(200);
        expect((inbox.body.items ?? []).some((x: any) => x.caseId === cA.caseId)).toBe(false);
      }

      // Submit A's case
      const pc = await appA.precheck(cA.caseId, v);
      const conf = await appA.requestConfirmation(cA.caseId, v, pc.body.precheckId);
      const sub = await appA.approve(confirmationIdFrom(conf.body.confirmationUrl), v + 1);
      expect(sub.status).toBe(200);
      v = sub.body.version;
      const receiptId = sub.body.receipts[0].receiptId;

      // After submit: assigned reviewerA1 sees snapshot & file; unassigned reviewerA2 cannot
      const r1Snap = await rev1.call("GET", `/api/v1/staff/cases/${cA.caseId}/submissions/${receiptId}`);
      expect(r1Snap.status).toBe(200);
      const r1File = await rev1.call("GET", `/api/v1/cases/${cA.caseId}/submissions/${receiptId}/files/signedProof`);
      expect(r1File.status).toBe(200);

      const r2SnapBefore = await rev2.call("GET", `/api/v1/staff/cases/${cA.caseId}/submissions/${receiptId}`);
      expect([403, 404]).toContain(r2SnapBefore.status);

      // Other-tenant reviewer cannot access A's snapshot
      const rOtherSnap = await revOther.call("GET", `/api/v1/staff/cases/${cA.caseId}/submissions/${receiptId}`);
      expect([401, 403, 404]).toContain(rOtherSnap.status);

      // Reassign from reviewerA1 to reviewerA2 -> reviewerA1 loses access, reviewerA2 gains access
      const assignRes = await ed.call("POST", `/api/v1/staff/cases/${cA.caseId}/assign`, {
        headers: csrfHeadersFor("editor", origin),
        body: { version: v, reviewerId: "r_hr2", reason: "工作负载均衡转派" },
      });
      expect(assignRes.status).toBe(200);

      const r1FileAfter = await rev1.call("GET", `/api/v1/cases/${cA.caseId}/submissions/${receiptId}/files/signedProof`);
      expect([403, 404]).toContain(r1FileAfter.status);

      const r2FileAfter = await rev2.call("GET", `/api/v1/cases/${cA.caseId}/submissions/${receiptId}/files/signedProof`);
      expect(r2FileAfter.status).toBe(200);
    } finally {
      await appACtx.dispose();
      await appBCtx.dispose();
      await rev1Ctx.dispose();
      await rev2Ctx.dispose();
      await revOtherCtx.dispose();
      await edCtx.dispose();
    }
  });

  test("AF-022 仅本人网页登录可最终确认", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const appACtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const appBCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantB") });
    const anonCtx = await playwright.request.newContext();
    try {
      const appA = new Api(appACtx, origin);
      const appB = new Api(appBCtx, origin);
      const anon = new Api(anonCtx, origin);

      const fv = (await appA.manifest("relocation")).body.formVersion;
      const c = (await appA.createCase("relocation", fv)).body;
      let v = (await appA.patchCase(c.caseId, { version: c.version, fields: VALID_FIELDS })).body.version;
      v = (await appA.upload(c.caseId, v, "leasePages", "lease-ZL-2846-pages.pdf")).body.version;
      v = (await appA.upload(c.caseId, v, "signedProof", "signed-ZL-2846.pdf")).body.version;
      const pc = await appA.precheck(c.caseId, v);
      const conf = await appA.requestConfirmation(c.caseId, v, pc.body.precheckId);
      const confId = confirmationIdFrom(conf.body.confirmationUrl);
      const awaitingV = v + 1;

      // 1. Anonymous approve -> 401
      const anonApprove = await anon.approve(confId, awaitingV);
      expect(anonApprove.status).toBe(401);

      // 2. Agent token approve -> 403
      const agentApprove = await anon.call("POST", `/api/v1/confirmations/${confId}/approve`, {
        headers: { Authorization: "Bearer a2a_at_local_linxia_relocation" },
        body: { version: awaitingV, approved: true },
      });
      expect(agentApprove.status).toBe(403);

      // 3. Applicant B approve -> 403/404
      const bApprove = await appB.approve(confId, awaitingV);
      expect([403, 404]).toContain(bApprove.status);

      // Case remains AWAITING_CONFIRMATION with 0 receipts
      const check = await appA.getCase(c.caseId);
      expect(check.body.status).toBe("AWAITING_CONFIRMATION");
      expect(check.body.receipts).toHaveLength(0);
    } finally {
      await appACtx.dispose();
      await appBCtx.dispose();
      await anonCtx.dispose();
    }
  });

  test("AF-042 低风险匿名会话隔离", async ({ playwright, browser }, testInfo) => {
    const origin = requireTarget(testInfo);
    const ctxA = await playwright.request.newContext();
    const ctxB = await playwright.request.newContext();
    try {
      const a = new Api(ctxA, origin);
      const b = new Api(ctxB, origin);

      // Browser A starts an isolated anonymous session and creates a draft
      const sA = await a.call("POST", "/auth/anonymous", { body: { formSlug: "anon-survey" } });
      expect(sA.status).toBe(201);
      const cA = await a.createCase("anon-survey", 1);
      expect(cA.status).toBe(201);
      await a.patchCase(cA.body.caseId, { version: cA.body.version, fields: { feedback: "Browser A private note" } });

      // Browser B opens the same form URL with its own anonymous session -> cannot see A's draft
      const sB = await b.call("POST", "/auth/anonymous", { body: { formSlug: "anon-survey" } });
      expect(sB.status).toBe(201);
      expect(sB.body.principalId).not.toBe(sA.body.principalId);

      const bList = await b.listMyCases("anon-survey");
      expect(bList.status).toBe(200);
      expect(bList.body.items.some((x: any) => x.caseId === cA.body.caseId)).toBe(false);

      const bGet = await b.getCase(cA.body.caseId);
      expect([403, 404]).toContain(bGet.status);

      // Browser A sees the anonymous-mode notice (cannot recover across devices, link does not carry identity)
      const uiA = await browser.newContext();
      try {
        const started = await uiA.request.post(origin + "/auth/anonymous", {
          headers: { origin },
          data: { formSlug: "anon-survey" },
        });
        expect(started.status()).toBe(201);
        const pageA = await uiA.newPage();
        await pageA.goto(origin + "/f/anon-survey", { waitUntil: "networkidle" });
        const notice = pageA.getByTestId("anonymous-mode-notice");
        await expect(notice).toBeVisible({ timeout: 15000 });
        await expect(notice).toContainText(/无法找回|cannot be recovered|復元できません|no se pueden recuperar/);
        await expect(notice).toContainText(/不会传递|does not share|共有されません|no transfiere/);
      } finally {
        await uiA.close();
      }

      // Browser B opens the copied plain link without A's cookies: no session is inherited
      const uiB = await browser.newContext();
      try {
        const pageB = await uiB.newPage();
        await pageB.goto(origin + "/f/anon-survey", { waitUntil: "networkidle" });
        expect((await uiB.cookies()).some((ck) => /session/.test(ck.name))).toBe(false);
        await expect(pageB.getByTestId("anonymous-mode-notice")).toHaveCount(0);
      } finally {
        await uiB.close();
      }
    } finally {
      await ctxA.dispose();
      await ctxB.dispose();
    }
  });

  test("AF-044 多租户共享存储隔离", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const appACtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const revOtherCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "reviewerB") });
    try {
      const appA = new Api(appACtx, origin);
      const revOther = new Api(revOtherCtx, origin);

      // Submit a case in Tenant A (t_qingyu, slug: relocation)
      const fv = (await appA.manifest("relocation")).body.formVersion;
      const c = (await appA.createCase("relocation", fv)).body;
      let v = (await appA.patchCase(c.caseId, { version: c.version, fields: VALID_FIELDS })).body.version;
      v = (await appA.upload(c.caseId, v, "leasePages", "lease-ZL-2846-pages.pdf")).body.version;
      v = (await appA.upload(c.caseId, v, "signedProof", "signed-ZL-2846.pdf")).body.version;
      const pc = await appA.precheck(c.caseId, v);
      const conf = await appA.requestConfirmation(c.caseId, v, pc.body.precheckId);
      const sub = await appA.approve(confirmationIdFrom(conf.body.confirmationUrl), v + 1);
      expect(sub.status).toBe(200);
      const receiptId = sub.body.receipts[0].receiptId;

      // Query from Tenant B (other.localhost host + fresh reviewerB session on other.localhost) -> 0 records from A
      const otherHeaders = { Host: "other.localhost" };
      const bManifest = await revOther.call("GET", "/api/v1/forms/relocation/manifest", { headers: otherHeaders });
      expect(bManifest.status).toBe(200);
      expect(bManifest.body.recipient).toBe("Other Org HR");

      const bInbox = await revOther.call("GET", "/api/v1/staff/inbox", { headers: otherHeaders });
      expect(bInbox.status).toBe(200);
      expect((bInbox.body.items ?? []).some((x: any) => x.caseId === c.caseId)).toBe(false);

      const bSnap = await revOther.call("GET", `/api/v1/staff/cases/${c.caseId}/submissions/${receiptId}`, { headers: otherHeaders });
      expect([403, 404]).toContain(bSnap.status);

      const bFile = await revOther.call("GET", `/api/v1/cases/${c.caseId}/submissions/${receiptId}/files/signedProof`, { headers: otherHeaders });
      expect([403, 404]).toContain(bFile.status);
    } finally {
      await appACtx.dispose();
      await revOtherCtx.dispose();
    }
  });

  test("AF-052 应用内权限与敏感日志", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const anonCtx = await playwright.request.newContext();
    try {
      const anon = new Api(anonCtx, origin);
      const hz = await anon.call("GET", "/healthz");
      expect(hz.status).toBe(200);
      expect(Object.keys(hz.body).sort()).toEqual(["coreSha", "status"]);
      expect(hz.text).not.toContain("t_qingyu");
      expect(hz.text).not.toContain("u_linxia");

      const rz = await anon.call("GET", "/readyz");
      expect(rz.status).toBe(200);
      expect(rz.body.status).toBe("ready");
      expect(rz.text).not.toContain("t_qingyu");
      expect(rz.text).not.toContain("u_linxia");
      expect(rz.text).not.toContain("a2a_at_");
    } finally {
      await anonCtx.dispose();
    }
  });

  test("AF-055 证据页和授权清单一致", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const appACtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const revCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "reviewerA1") });
    const agentCtx = await playwright.request.newContext();
    try {
      const appA = new Api(appACtx, origin);
      const rev = new Api(revCtx, origin);
      const agent = new Api(agentCtx, origin);
      const bearer = { Authorization: "Bearer a2a_at_local_linxia_webonly" };

      const m = (await appA.manifest("relocation-webonly")).body;
      const c = (await appA.createCase("relocation-webonly", m.formVersion)).body;
      let v = (await appA.patchCase(c.caseId, {
        version: c.version,
        fields: { ...VALID_FIELDS, identityCheck: "ID-CHECK-55" },
      })).body.version;

      // Agent uploads allowed attachment (leasePages), but is blocked from uploading webOnly attachment (directProof)
      const agentUpOk = await agent.call("POST", `/api/v1/cases/${c.caseId}/attachments`, {
        headers: bearer,
        multipart: { version: String(v), key: "leasePages", file: { name: "lease-ZL-2846.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nContract No: ZL-2846\n%%EOF") } },
      });
      expect(agentUpOk.status).toBe(200);
      v = agentUpOk.body.version;

      const agentUpBlocked = await agent.call("POST", `/api/v1/cases/${c.caseId}/attachments`, {
        headers: bearer,
        multipart: { version: String(v), key: "directProof", file: { name: "direct-proof.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nDirect proof\n%%EOF") } },
      });
      expect(agentUpBlocked.status).toBe(403);
      expect(agentUpBlocked.body.code).toBe("FIELD_NOT_ALLOWED");

      // Applicant uploads webOnly directProof and signedProof in browser
      v = (await appA.upload(c.caseId, v, "directProof", "direct-webonly-secret.pdf")).body.version;
      v = (await appA.upload(c.caseId, v, "signedProof", "signed-ZL-2846.pdf")).body.version;

      // Agent response does NOT contain webOnly attachment directProof
      const agentView = await agent.call("GET", `/api/v1/cases/${c.caseId}`, { headers: bearer });
      expect(agentView.status).toBe(200);
      expect(agentView.text).not.toContain("direct-webonly-secret.pdf");

      // Request confirmation -> recipient & purpose match manifest; replacing attachment invalidates confirmation
      const pc = await appA.precheck(c.caseId, v);
      expect(pc.body.passed).toBe(true);
      const conf = await appA.requestConfirmation(c.caseId, v, pc.body.precheckId);
      expect(conf.status).toBe(201);
      const confId = confirmationIdFrom(conf.body.confirmationUrl);
      const confSummary = await appA.call("GET", `/confirm/${confId}`, { headers: { Accept: "application/json" } });
      expect(confSummary.status).toBe(200);
      expect(confSummary.body.recipient).toBe(m.recipient);
      expect(confSummary.body.purpose).toBe(m.purpose);

      // Replacing signedProof requires re-confirmation
      const replaced = await appA.upload(c.caseId, v + 1, "signedProof", "signed-ZL-2846-v2.pdf");
      expect(replaced.status).toBe(200);
      expect(replaced.body.status).toBe("DRAFT");
      const oldApprove = await appA.approve(confId, replaced.body.version);
      expect(oldApprove.status).toBe(409);

      // Re-precheck and confirm -> reviewer snapshot matches
      const pc2 = await appA.precheck(c.caseId, replaced.body.version);
      const conf2 = await appA.requestConfirmation(c.caseId, replaced.body.version, pc2.body.precheckId);
      const sub = await appA.approve(confirmationIdFrom(conf2.body.confirmationUrl), replaced.body.version + 1);
      expect(sub.status).toBe(200);
      const snap = await rev.call("GET", `/api/v1/staff/cases/${c.caseId}/submissions/${sub.body.receipts[0].receiptId}`);
      expect(snap.status).toBe(200);
      expect(snap.body.snapshot.attachments.some((a: any) => a.key === "directProof")).toBe(true);
    } finally {
      await appACtx.dispose();
      await revCtx.dispose();
      await agentCtx.dispose();
    }
  });
});
