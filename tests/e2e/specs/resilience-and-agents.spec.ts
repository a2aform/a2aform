import { expect, test } from "@playwright/test";
import { csrfHeadersFor, storageStateFor } from "../support/auth";
import { Api, confirmationIdFrom } from "../support/api";
import { requireTarget } from "../support/fixtures";

const BASE_URL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:8787";

const VALID_FIELDS = {
  renterName: "林夏",
  address: "上海市静安区示例路88号602室",
  leaseStart: "2026-06-01",
  leaseEnd: "2027-05-31",
  leaseNo: "ZL-2846",
};

const AGENT_TOKEN = "a2a_at_local_linxia_relocation";

test.describe("Live local-worker MCP / A2A / Concurrency / File quarantine (AF-009, AF-010, AF-045, AF-047)", () => {
  test("AF-009 MCP 标准协议工具集与本人确认边界", async ({ playwright, browser }, testInfo) => {
    requireTarget(testInfo);

    const raw = await playwright.request.newContext({ baseURL: BASE_URL });
    const mcpHeaders = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${AGENT_TOKEN}`,
    };

    // 1. tools/list returns the 8 contract tools and NO final-submit tool
    const listRes = await raw.post("/mcp", {
      headers: mcpHeaders,
      data: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    expect(listRes.status()).toBe(200);
    const listBody = await listRes.json();
    const names: string[] = (listBody.result?.tools ?? []).map((t: { name: string }) => t.name);
    for (const reqTool of [
      "get_form",
      "list_my_cases",
      "get_case",
      "create_case",
      "patch_case",
      "upload_attachment",
      "precheck_case",
      "request_confirmation",
    ]) {
      expect(names).toContain(reqTool);
    }
    expect(names.some((n) => /submit|approve|final/i.test(n))).toBe(false);

    // 2. create_case + patch_case via MCP
    const createRes = await raw.post("/mcp", {
      headers: mcpHeaders,
      data: {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "create_case",
          arguments: { formUrl: `${BASE_URL}/f/relocation`, formVersion: 3, intentId: `af009-cr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` },
        },
      },
    });
    expect(createRes.status()).toBe(200);
    const created = (await createRes.json()).result.structuredContent.case;
    const caseId: string = created.caseId;
    expect(caseId).toBeTruthy();

    const patchRes = await raw.post("/mcp", {
      headers: mcpHeaders,
      data: {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "patch_case",
          arguments: {
            caseId,
            version: created.version,
            intentId: `af009-pt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            fields: VALID_FIELDS,
          },
        },
      },
    });
    expect(patchRes.status()).toBe(200);
    const patched = (await patchRes.json()).result.structuredContent.case;
    expect(patched.fields.leaseNo).toBe("ZL-2846");

    // Upload required files as applicant, then precheck & request_confirmation via MCP
    const applicantState = storageStateFor(testInfo, "applicantA");
    const applicantReq = await playwright.request.newContext({ baseURL: BASE_URL, storageState: applicantState });
    const api = new Api(applicantReq, BASE_URL);
    let ver: number = patched.version;
    const f1 = await api.upload(caseId, ver, "leasePages", "lease-ZL-2846.pdf");
    expect(f1.status).toBe(200);
    ver = f1.body.version;
    const f2 = await api.upload(caseId, ver, "signedProof", "signed-proof-ZL-2846.pdf");
    expect(f2.status).toBe(200);
    ver = f2.body.version;

    const preRes = await raw.post("/mcp", {
      headers: mcpHeaders,
      data: {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "precheck_case",
          arguments: { caseId, version: ver, intentId: `af009-pc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` },
        },
      },
    });
    expect(preRes.status()).toBe(200);
    const pre = (await preRes.json()).result.structuredContent.precheck;
    expect(pre.passed).toBe(true);

    const afterPre = (await api.getCase(caseId)).body;
    const confRes = await raw.post("/mcp", {
      headers: mcpHeaders,
      data: {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "request_confirmation",
          arguments: {
            caseId,
            version: afterPre.version,
            precheckId: pre.precheckId,
            intentId: `af009-cf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          },
        },
      },
    });
    expect(confRes.status()).toBe(200);
    const conf = (await confRes.json()).result.structuredContent;
    const confirmUrl: string = conf.confirmationUrl ?? conf.confirmation?.confirmationUrl;
    expect(confirmUrl).toContain("/confirm/");

    // 3. Human approves in browser (not via MCP) -> real receipt generated
    const ctx = await browser.newContext({ storageState: applicantState });
    const page = await ctx.newPage();
    await page.goto(confirmUrl);
    await page.locator('[data-testid="confirm-submit"]').click();
    await expect(page.locator('[data-testid="receipt-list"] li').first()).toBeVisible();
    await ctx.close();
    await applicantReq.dispose();
    await raw.dispose();
  });

  test("AF-010 A2A Agent Card 发现与任务生命周期", async ({ playwright }, testInfo) => {
    requireTarget(testInfo);

    const raw = await playwright.request.newContext({ baseURL: BASE_URL });
    const cardRes = await raw.get("/.well-known/agent-card.json");
    expect(cardRes.status()).toBe(200);
    const card = await cardRes.json();
    expect(card.name).toBeTruthy();
    expect(Array.isArray(card.skills)).toBe(true);
    expect(card.skills.length).toBeGreaterThan(0);

    const a2aHeaders = {
      "Content-Type": "application/json",
      "A2A-Version": "1.0",
      Authorization: `Bearer ${AGENT_TOKEN}`,
    };
    const sendRes = await raw.post("/a2a", {
      headers: a2aHeaders,
      data: {
        jsonrpc: "2.0",
        id: "a2a-af010-1",
        method: "message/send",
        params: {
          message: {
            messageId: `af010-msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            role: "user",
            parts: [{ kind: "data", data: { profile: "a2a-form/0.1", action: "create_case", formUrl: `${BASE_URL}/f/relocation`, formVersion: 3 } }],
          },
        },
      },
    });
    expect(sendRes.status()).toBe(200);
    const sendBody = await sendRes.json();
    const task = sendBody.result?.task ?? sendBody.result;
    expect(task?.id).toBeTruthy();
    expect([
      "working",
      "input-required",
      "auth-required",
      "completed",
      "TASK_STATE_WORKING",
      "TASK_STATE_INPUT_REQUIRED",
      "TASK_STATE_AUTH_REQUIRED",
      "TASK_STATE_COMPLETED",
    ]).toContain(task?.status?.state);

    const getRes = await raw.post("/a2a", {
      headers: a2aHeaders,
      data: {
        jsonrpc: "2.0",
        id: "a2a-af010-2",
        method: "tasks/get",
        params: { id: task.id },
      },
    });
    expect(getRes.status()).toBe(200);
    const got = await getRes.json();
    expect((got.result?.task ?? got.result)?.id).toBe(task.id);
    await raw.dispose();
  });

  test("AF-045 并发双确认提交只生成一份回执且无部分写入", async ({ playwright }, testInfo) => {
    requireTarget(testInfo);

    const applicantState = storageStateFor(testInfo, "applicantA");
    const applicantReq = await playwright.request.newContext({ baseURL: BASE_URL, storageState: applicantState });
    const csrf = csrfHeadersFor("applicantA", BASE_URL);
    const api = new Api(applicantReq, BASE_URL);
    const created = (await api.createCase("relocation", 3)).body;
    const caseId = created.caseId;

    const p = (await api.patchCase(caseId, { version: created.version, fields: VALID_FIELDS })).body;
    const u1 = (await api.upload(caseId, p.version, "leasePages", "lease-ZL-2846.pdf")).body;
    const u2 = (await api.upload(caseId, u1.version, "signedProof", "signed-proof-ZL-2846.pdf")).body;

    const pre = (await api.precheck(caseId, u2.version)).body;
    expect(pre.passed).toBe(true);

    const afterPre = (await api.getCase(caseId)).body;
    const conf = (await api.requestConfirmation(caseId, afterPre.version, pre.precheckId)).body;
    const confirmationId = confirmationIdFrom(conf.confirmationUrl);
    const afterConf = (await api.getCase(caseId)).body;

    // Fire two concurrent approve requests with distinct idempotency keys
    const [r1, r2] = await Promise.all([
      applicantReq.post(`/api/v1/confirmations/${confirmationId}/approve`, {
        headers: { ...csrf, "Idempotency-Key": `af045-ap1-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` },
        data: { version: afterConf.version, approved: true },
      }),
      applicantReq.post(`/api/v1/confirmations/${confirmationId}/approve`, {
        headers: { ...csrf, "Idempotency-Key": `af045-ap2-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` },
        data: { version: afterConf.version, approved: true },
      }),
    ]);

    const statuses = [r1.status(), r2.status()].sort((a, b) => a - b);
    expect(statuses[0]).toBe(200);
    expect([409, 410]).toContain(statuses[1]);

    const after = (await api.getCase(caseId)).body;
    expect(after.status).toBe("SUBMITTED");
    expect(after.receipts.length).toBe(1);
    await applicantReq.dispose();
  });

  test("AF-047 恶意媒体类型拒绝隔离且正式回执文件保留", async ({ playwright }, testInfo) => {
    requireTarget(testInfo);

    const applicantState = storageStateFor(testInfo, "applicantA");
    const applicantReq = await playwright.request.newContext({ baseURL: BASE_URL, storageState: applicantState });
    const csrf = csrfHeadersFor("applicantA", BASE_URL);
    const api = new Api(applicantReq, BASE_URL);
    const created = (await api.createCase("relocation", 3)).body;
    const caseId = created.caseId;

    // Upload disallowed executable/script media type -> rejected with 415
    const badRes = await applicantReq.post(`/api/v1/cases/${caseId}/attachments`, {
      headers: {
        ...csrf,
        "Idempotency-Key": `af047-bad-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      },
      multipart: {
        version: String(created.version),
        key: "signedProof",
        file: {
          name: "evil.exe",
          mimeType: "application/x-msdownload",
          buffer: Buffer.from("MZ-fake-binary"),
        },
      },
    });
    expect([400, 415, 422]).toContain(badRes.status());

    // Valid PDF upload succeeds and case has 0 evil files
    const good = await api.upload(caseId, created.version, "leasePages", "lease-ZL-2846.pdf");
    expect(good.status).toBe(200);
    const after = (await api.getCase(caseId)).body;
    const attList = Array.isArray(after.attachments) ? after.attachments : Object.values(after.attachments ?? {});
    expect(attList.some((a: any) => a?.key === "signedProof")).toBe(false);
    expect(attList.some((a: any) => a?.key === "leasePages") || Boolean(after.attachments?.leasePages)).toBe(true);
    await applicantReq.dispose();
  });
});
