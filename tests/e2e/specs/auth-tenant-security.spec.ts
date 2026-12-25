import { createHash, randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { Api, confirmationIdFrom } from "../support/api";
import { csrfHeadersFor, storageStateFor } from "../support/auth";
import { notRun, requireTarget } from "../support/fixtures";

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

  test("AF-052 日志不记录附件路径、确认链接、会话或令牌", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const logPath = process.env.A2AFORM_WORKER_LOG;
    if (!logPath) notRun(testInfo, "A2AFORM_WORKER_LOG not set: worker log capture unavailable for this target");
    const { readFileSync, statSync } = await import("node:fs");
    const startOffset = statSync(logPath!).size;
    const appCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    const agentCtx = await playwright.request.newContext();
    const secrets: string[] = [];
    try {
      const app = new Api(appCtx, origin);
      const state = JSON.parse(readFileSync(storageStateFor(testInfo, "applicantA"), "utf8"));
      for (const c of state.cookies ?? []) if (c.value) secrets.push(c.value);
      secrets.push("a2a_at_local_linxia_relocation");

      // Login state in use, draft, attachment upload, precheck, confirmation link, error recovery
      const fv = (await app.manifest("relocation")).body.formVersion;
      const c = (await app.createCase("relocation", fv)).body;
      let v = (await app.patchCase(c.caseId, { version: c.version, fields: VALID_FIELDS })).body.version;
      const up = await app.call("POST", "/api/v1/cases/" + c.caseId + "/attachments", {
        multipart: { version: String(v), key: "leasePages", file: { name: "lease-pages-r4log.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nContract No: ZL-2846\n%%EOF") } },
      });
      expect(up.status).toBe(200);
      v = up.body.version ?? v;
      const up2 = await app.call("POST", "/api/v1/cases/" + c.caseId + "/attachments", {
        multipart: { version: String(v), key: "signedProof", file: { name: "signed-proof-r4log.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nContract No: ZL-2846 signed\n%%EOF") } },
      });
      expect(up2.status).toBe(200);
      v = up2.body.version ?? v;
      const bad = await app.call("POST", "/api/v1/cases/" + c.caseId + "/attachments", {
        multipart: { version: String(v), key: "leasePages", file: { name: "bad-r4log.txt", mimeType: "text/plain", buffer: Buffer.from("not a pdf") } },
      });
      expect(bad.status).toBeGreaterThanOrEqual(400);
      const pc = await app.precheck(c.caseId, v);
      expect(pc.body.passed ?? true, "precheck passes so a confirmation link is issued: " + JSON.stringify(pc.body)).toBe(true);
      const conf = await app.requestConfirmation(c.caseId, pc.body.version ?? v, pc.body.precheckId);
      expect(conf.status, JSON.stringify(conf.body)).toBeLessThan(300);
      const confId = confirmationIdFrom(conf.body.confirmationUrl);
      secrets.push(confId, c.caseId);
      const page = await appCtx.get(origin + "/confirm/" + confId);
      expect(page.status(), "confirmation page opens for the applicant").toBeLessThan(400);
      const att = await app.call("GET", "/api/v1/cases/" + c.caseId + "/attachments/leasePages");
      secrets.push("lease-pages-r4log.pdf", "bad-r4log.txt");
      // Agent call with bearer token, including an error
      const agentErr = await agentCtx.post(origin + "/mcp", { headers: { Authorization: "Bearer a2a_at_local_linxia_relocation", "Content-Type": "application/json" }, data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_case", arguments: { caseId: "c_doesnotexist" } } } });
      expect(agentErr.status()).toBeLessThan(500);
      void att;
      // Worker stdout reaches the captured log asynchronously; wait until this test's confirmation page request is logged.
      let log = "";
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 500));
        log = readFileSync(logPath!).subarray(startOffset).toString("utf8");
        if (log.includes("/confirm/:confirmationId")) break;
      }
      const appLines = log.split("\n").filter((l) => l.includes('"event":"http.request"'));
      expect(appLines.length, "application request log lines were captured").toBeGreaterThan(0);
      expect(appLines.some((l) => l.includes("/confirm/:confirmationId")), "confirmation page logged as route template").toBe(true);
      expect(appLines.some((l) => l.includes("/api/v1/cases/:caseId")), "case routes logged as route template").toBe(true);
      const forbidden: [string, RegExp | string][] = [
        ["confirmation URL", "/confirm/" + confId],
        ["confirmation id", confId],
        ["attachment object path", "tenants/t_qingyu/cases/"],
        ["attachment file name", "lease-pages-r4log.pdf"],
        ["rejected upload file name", "bad-r4log.txt"],
        ["bearer token prefix", "a2a_at_"],
        ["authorization header", /authorization/i],
        ["cookie header", /cookie/i],
      ];
      for (const secret of secrets) forbidden.push(["secret value", secret]);
      const findings = forbidden.filter(([, needle]) => (typeof needle === "string" ? log.includes(needle) : needle.test(log))).map(([label]) => label);
      expect(findings, "worker log must not contain sensitive values; captured lines: " + log.split("\n").length).toEqual([]);

      if (process.env.A2AFORM_LOCAL_D1_SQLITE) {
        const { DatabaseSync } = await import("node:sqlite");
        const db = new DatabaseSync(process.env.A2AFORM_LOCAL_D1_SQLITE, { readOnly: true });
        db.exec("PRAGMA busy_timeout = 15000");
        const audit = JSON.stringify([
          db.prepare("SELECT * FROM audit_events WHERE case_id = ?1").all(c.caseId),
          db.prepare("SELECT * FROM config_audit_events ORDER BY rowid DESC LIMIT 200").all(),
        ]);
        db.close();
        const auditFindings = ["/confirm/", "lease-pages-r4log.pdf", "tenants/t_qingyu/cases/", "a2a_at_"].filter((n) => audit.includes(n));
        for (const secret of secrets.filter((x) => x !== c.caseId && x !== confId)) if (audit.includes(secret)) auditFindings.push("secret value");
        expect(auditFindings, "audit records must not contain confirmation URLs, attachment paths or credentials").toEqual([]);
      }
    } finally {
      await appCtx.dispose();
      await agentCtx.dispose();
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

  test("R4 anonymous sessions are limited to forms that allow anonymous use", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const relocCtx = await playwright.request.newContext();
    const surveyCtx = await playwright.request.newContext();
    const legacyCtx = await playwright.request.newContext();
    try {
      const reloc = new Api(relocCtx, origin);
      const survey = new Api(surveyCtx, origin);
      const relocationVersion = (await reloc.manifest("relocation")).body.formVersion;

      // Organization-login form: no anonymous session is issued
      const denied = await relocCtx.post(origin + "/auth/anonymous", { headers: { Origin: origin }, data: { formSlug: "relocation" } });
      expect(denied.status()).toBe(403);
      expect((await denied.json()).code).toBe("ANONYMOUS_NOT_ALLOWED");
      const deniedCookies = (await relocCtx.storageState()).cookies.filter((c) => /a2aform/.test(c.name) && c.value);
      expect(deniedCookies).toHaveLength(0);
      const missing = await relocCtx.post(origin + "/auth/anonymous", { headers: { Origin: origin }, data: { formSlug: "no-such-form-r4" } });
      expect(missing.status()).toBe(404);

      // Anonymous-capable form still works
      const ok = await survey.call("POST", "/auth/anonymous", { body: { formSlug: "anon-survey" } });
      expect(ok.status).toBe(201);
      const surveyCase = await survey.createCase("anon-survey", 1);
      expect(surveyCase.status).toBe(201);
      expect((await survey.getCase(surveyCase.body.caseId)).status).toBe(200);

      // The anonymous survey session cannot create, list or write relocation cases
      const crossCreate = await survey.createCase("relocation", relocationVersion);
      expect(crossCreate.status).toBe(403);
      expect(crossCreate.body.code).toBe("ANONYMOUS_SESSION_SCOPE_MISMATCH");
      const crossList = await survey.listMyCases("relocation");
      expect(crossList.status).toBe(403);
      expect((await survey.call("GET", "/api/v1/staff/inbox")).status).toBe(403);

      // A relocation-scoped anonymous session issued before this fix (seeded locally) cannot read or write relocation cases
      if (process.env.A2AFORM_LOCAL_D1_SQLITE) {
        const { DatabaseSync } = await import("node:sqlite");
        const db = new DatabaseSync(process.env.A2AFORM_LOCAL_D1_SQLITE);
        db.exec("PRAGMA busy_timeout = 15000"); // other Playwright projects write the same local D1 concurrently
        const sid = "r4legacy" + randomBytes(18).toString("base64url");
        const pid = "anon_r4legacy" + randomBytes(6).toString("hex");
        const now = Date.now();
        db.prepare("INSERT INTO principals (tenant_id, principal_id, kind) VALUES ('t_qingyu', ?1, 'ANONYMOUS')").run(pid);
        db.prepare(
          "INSERT INTO sessions (tenant_id, session_id, principal_id, csrf_token_hash, auth_level, created_at, expires_at, kind, anonymous_form_slug) VALUES ('t_qingyu', ?1, ?2, ?3, 'anonymous', ?4, ?5, 'ANONYMOUS', 'relocation')",
        ).run(sid, pid, "r4legacycsrf", now, now + 3600_000);
        const legacyCaseId = "c_r4legacy" + randomBytes(4).toString("hex");
        const formId = (db.prepare("SELECT form_id FROM forms WHERE tenant_id = 't_qingyu' AND slug = 'relocation'").get() as { form_id: string }).form_id;
        const template = db.prepare("SELECT * FROM cases WHERE tenant_id = 't_qingyu' AND status = 'DRAFT' AND form_id = ?1 ORDER BY rowid DESC LIMIT 1").get(formId) as Record<string, unknown>;
        const cols = Object.keys(template);
        const row: Record<string, unknown> = { ...template, case_id: legacyCaseId, applicant_id: pid, form_id: formId, status: "DRAFT", last_command_id: "r4legacy-" + randomBytes(8).toString("hex") };
        db.prepare("INSERT INTO cases (" + cols.join(",") + ") VALUES (" + cols.map((_, k) => "?" + (k + 1)).join(",") + ")").run(...cols.map((c) => row[c] as never));
        db.close();

        const cookie = { Cookie: "a2aform_local_session=" + sid + "; __Host-a2aform=" + sid };
        const legacyCreate = await legacyCtx.post(origin + "/api/v1/forms/relocation/cases", {
          headers: { ...cookie, Origin: origin, "Idempotency-Key": "r4-legacy-" + randomBytes(6).toString("hex") },
          data: { formVersion: relocationVersion },
        });
        expect(legacyCreate.status()).toBe(403);
        expect((await legacyCreate.json()).code).toBe("ANONYMOUS_NOT_ALLOWED");
        const legacyRead = await legacyCtx.get(origin + "/api/v1/cases/" + legacyCaseId, { headers: cookie });
        expect(legacyRead.status()).toBe(403);
        const legacyPatch = await legacyCtx.patch(origin + "/api/v1/cases/" + legacyCaseId, {
          headers: { ...cookie, Origin: origin, "Idempotency-Key": "r4-legacy-" + randomBytes(6).toString("hex") },
          data: { version: 1, fields: { renterName: "x" } },
        });
        expect(legacyPatch.status()).toBe(403);
        const legacyList = await legacyCtx.get(origin + "/api/v1/forms/relocation/cases", { headers: cookie });
        expect(legacyList.status()).toBe(403);
        testInfo.annotations.push({ type: "legacy-anonymous-relocation-session", description: "seeded in local D1 and denied on create/read/patch/list" });
      } else {
        testInfo.annotations.push({ type: "legacy-anonymous-relocation-session", description: "not seeded: A2AFORM_LOCAL_D1_SQLITE not set (issuance for relocation is denied, so no new such session can exist)" });
      }
    } finally {
      await relocCtx.dispose();
      await surveyCtx.dispose();
      await legacyCtx.dispose();
    }
  });
});
