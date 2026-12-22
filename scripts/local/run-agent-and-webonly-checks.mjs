#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { chromium } from "../../tests/node_modules/@playwright/test/index.mjs";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8787";
const EVIDENCE_DIR = "/workspace/a2aform-project/evidence";
const TOKEN = "a2a_at_local_linxia_relocation";

const makePdf = (text) =>
  Buffer.from(
    `%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n2 0 obj << /Length ${text.length + 12} >> stream\nBT (${text}) Tj ET\nendstream endobj\n%%EOF\n`,
  ).toString("base64");

const LEASE_PDF_B64 = makePdf("Lease Contract Lease No: ZL-2846 Renter: Lin Xia Address: Pudong Shanghai 2026-06-01 to 2027-05-31");
const SIG_PDF_B64 = makePdf("Signature Proof Contract No: ZL-2846 Signed by Lin Xia");
const SIG_CLEAR_PDF_B64 = makePdf("Clear Signature Proof Contract No: ZL-2846 Signed by Lin Xia HighRes");

async function mcpCall(method, params, id) {
  const res = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  return { status: res.status, json: await res.json() };
}

async function a2aCall(method, params, id) {
  const res = await fetch(`${BASE}/a2a`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "A2A-Version": "1.0",
      authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  return { status: res.status, json: await res.json() };
}

function assertOk(label, res) {
  if (res.status !== 200 || res.json?.error || res.json?.result?.isError) {
    throw new Error(`${label} failed (HTTP ${res.status}): ${JSON.stringify(res.json)}`);
  }
}

async function confirmInBrowser(browser, confirmationUrl, screenshotName, expectedReceipts = 1) {
  const ctx = await browser.newContext({
    baseURL: BASE,
    storageState: "/tmp/a2aform-e2e-auth/applicantA.json",
  });
  const page = await ctx.newPage();
  await page.goto(confirmationUrl, { waitUntil: "networkidle" });
  await page.getByTestId("confirm-submit").waitFor({ state: "visible", timeout: 10000 });
  await page.getByTestId("confirm-submit").click();
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="receipt-list"] li').length >= n, expectedReceipts, { timeout: 10000 });
  const receipts = await page.getByTestId("receipt-list").locator("li").evaluateAll((els) =>
    els.map((el) => el.getAttribute("data-receipt-id")),
  );
  const status = await page.getByTestId("case-status").getAttribute("data-status");
  if (screenshotName) {
    await page.screenshot({ path: path.join(EVIDENCE_DIR, screenshotName), fullPage: true });
  }
  await ctx.close();
  return { receipts, status };
}

async function main() {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const browser = await chromium.launch();
  const report = { mcp: {}, a2a: {} };

  try {
    // =========================================================================
    // 1. MCP FULL FLOW + BROWSER CONFIRMATION + CORRECTION RESUME ON SAME CASE
    // =========================================================================
    const init = await mcpCall("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "round2-mcp-verifier", version: "1.0.0" },
    }, 1);
    assertOk("mcp.initialize", init);

    const tools = await mcpCall("tools/list", {}, 2);
    assertOk("mcp.tools/list", tools);
    const toolNames = (tools.json.result.tools ?? []).map((t) => t.name);
    report.mcp.tools = toolNames;
    report.mcp.hasForbiddenSubmitTool = toolNames.some((n) =>
      ["confirm_submission", "submit_case", "approve_case", "review_case"].includes(n),
    );

    const created = await mcpCall("tools/call", {
      name: "create_case",
      arguments: { formUrl: `${BASE}/f/relocation`, formVersion: 3, intentId: `mcp-create-${Date.now()}` },
    }, 3);
    assertOk("mcp.create_case", created);
    let c = created.json.result.structuredContent.case;
    const mcpCaseId = c.caseId;
    report.mcp.caseId = mcpCaseId;

    const patched = await mcpCall("tools/call", {
      name: "patch_case",
      arguments: {
        caseId: mcpCaseId,
        version: c.version,
        intentId: `mcp-patch-${Date.now()}`,
        fields: {
          renterName: "Lin Xia",
          address: "Pudong, Shanghai",
          leaseStart: "2026-06-01",
          leaseEnd: "2027-05-31",
          leaseNo: "ZL-2846",
        },
      },
    }, 4);
    assertOk("mcp.patch_case", patched);
    c = patched.json.result.structuredContent.case;

    const up1 = await mcpCall("tools/call", {
      name: "upload_attachment",
      arguments: {
        caseId: mcpCaseId,
        version: c.version,
        key: "leasePages",
        fileName: "lease-ZL-2846.pdf",
        mediaType: "application/pdf",
        contentBase64: LEASE_PDF_B64,
        intentId: `mcp-up1-${Date.now()}`,
      },
    }, 5);
    assertOk("mcp.upload_attachment(leasePages)", up1);
    c = up1.json.result.structuredContent.case;

    const up2 = await mcpCall("tools/call", {
      name: "upload_attachment",
      arguments: {
        caseId: mcpCaseId,
        version: c.version,
        key: "signedProof",
        fileName: "signed-proof-ZL-2846.pdf",
        mediaType: "application/pdf",
        contentBase64: SIG_PDF_B64,
        intentId: `mcp-up2-${Date.now()}`,
      },
    }, 6);
    assertOk("mcp.upload_attachment(signedProof)", up2);
    c = up2.json.result.structuredContent.case;

    const pre1 = await mcpCall("tools/call", {
      name: "precheck_case",
      arguments: { caseId: mcpCaseId, version: c.version, intentId: `mcp-pre1-${Date.now()}` },
    }, 7);
    assertOk("mcp.precheck_case(round1)", pre1);
    const precheck1 = pre1.json.result.structuredContent.precheck;
    report.mcp.round1Precheck = { precheckId: precheck1.precheckId, status: precheck1.status };

    const st1 = await mcpCall("tools/call", { name: "get_case", arguments: { caseId: mcpCaseId } }, 8);
    assertOk("mcp.get_case(round1)", st1);
    c = st1.json.result.structuredContent.case;

    const reqConf1 = await mcpCall("tools/call", {
      name: "request_confirmation",
      arguments: {
        caseId: mcpCaseId,
        version: c.version,
        precheckId: precheck1.precheckId,
        intentId: `mcp-conf1-${Date.now()}`,
      },
    }, 9);
    assertOk("mcp.request_confirmation(round1)", reqConf1);
    const conf1 = reqConf1.json.result.structuredContent.confirmation;
    report.mcp.round1ConfirmationUrl = conf1.confirmationUrl;

    // Final confirmation ONLY in browser
    const browserRound1 = await confirmInBrowser(browser, conf1.confirmationUrl, "09-mcp-browser-confirmed-receipt.png");
    report.mcp.round1ReceiptId = browserRound1.receipts[0];
    report.mcp.round1Status = browserRound1.status;

    // Reviewer requests correction in Staff Console
    const rctx = await browser.newContext({ baseURL: BASE, storageState: "/tmp/a2aform-e2e-auth/reviewerA1.json" });
    const rpage = await rctx.newPage();
    await rpage.goto(`/staff/cases/${mcpCaseId}`, { waitUntil: "networkidle" });
    await rpage.getByTestId("staff-correction-key-signedProof").check();
    await rpage.getByTestId("staff-correction-reason").fill("MCP round: 签署页清晰度不足，请补传清晰版");
    await rpage.getByTestId("staff-request-correction").click();
    await rpage.waitForFunction(
      () => document.querySelector('[data-testid="staff-case-status"]')?.getAttribute("data-status") === "NEEDS_INFO",
      { timeout: 10000 },
    );
    report.mcp.afterStaffCorrectionStatus = "NEEDS_INFO";

    // MCP resumes the SAME case via list_my_cases -> replaces ONLY signedProof -> precheck -> request_confirmation
    const listed = await mcpCall("tools/call", {
      name: "list_my_cases",
      arguments: { formUrl: `${BASE}/f/relocation` },
    }, 10);
    assertOk("mcp.list_my_cases", listed);
    const resumedItem = (listed.json.result.structuredContent.items ?? []).find((it) => it.caseId === mcpCaseId);
    report.mcp.resumedFromList = { found: Boolean(resumedItem), status: resumedItem?.status };

    const stNeeds = await mcpCall("tools/call", { name: "get_case", arguments: { caseId: mcpCaseId } }, 11);
    assertOk("mcp.get_case(needs_info)", stNeeds);
    c = stNeeds.json.result.structuredContent.case;

    const upClear = await mcpCall("tools/call", {
      name: "upload_attachment",
      arguments: {
        caseId: mcpCaseId,
        version: c.version,
        key: "signedProof",
        fileName: "signed-proof-clear-ZL-2846.pdf",
        mediaType: "application/pdf",
        contentBase64: SIG_CLEAR_PDF_B64,
        intentId: `mcp-up-clear-${Date.now()}`,
      },
    }, 12);
    assertOk("mcp.upload_attachment(signedProof clear)", upClear);
    c = upClear.json.result.structuredContent.case;

    const pre2 = await mcpCall("tools/call", {
      name: "precheck_case",
      arguments: { caseId: mcpCaseId, version: c.version, intentId: `mcp-pre2-${Date.now()}` },
    }, 13);
    assertOk("mcp.precheck_case(round2)", pre2);
    const precheck2 = pre2.json.result.structuredContent.precheck;

    const stPre2 = await mcpCall("tools/call", { name: "get_case", arguments: { caseId: mcpCaseId } }, 14);
    assertOk("mcp.get_case(round2)", stPre2);
    c = stPre2.json.result.structuredContent.case;

    const reqConf2 = await mcpCall("tools/call", {
      name: "request_confirmation",
      arguments: {
        caseId: mcpCaseId,
        version: c.version,
        precheckId: precheck2.precheckId,
        intentId: `mcp-conf2-${Date.now()}`,
      },
    }, 15);
    assertOk("mcp.request_confirmation(round2)", reqConf2);
    const conf2 = reqConf2.json.result.structuredContent.confirmation;

    // Second confirmation ONLY in browser
    const browserRound2 = await confirmInBrowser(browser, conf2.confirmationUrl, "10-mcp-correction-two-receipts.png", 2);
    report.mcp.round2Receipts = browserRound2.receipts;
    report.mcp.distinctTwoReceipts =
      browserRound2.receipts.length === 2 && browserRound2.receipts[0] !== browserRound2.receipts[1];

    // Reviewer accepts -> ACCEPTED
    await rpage.reload({ waitUntil: "networkidle" });
    await rpage.getByTestId("staff-accept").click();
    await rpage.waitForFunction(
      () => document.querySelector('[data-testid="staff-case-status"]')?.getAttribute("data-status") === "ACCEPTED",
      { timeout: 10000 },
    );
    report.mcp.finalStatus = "ACCEPTED";
    await rctx.close();

    // =========================================================================
    // 2. INDEPENDENT A2A v1.0.1 CLIENT FLOW (profile: "a2a-form/0.1") + D1 TASK
    // =========================================================================
    const cardRes = await fetch(`${BASE}/.well-known/agent-card.json`);
    const card = await cardRes.json();
    report.a2a.cardStatus = cardRes.status;
    report.a2a.cardProtocolVersion = card.protocolVersion;

    const sendA2A = async (data, id, taskId, contextId) => {
      const msg = {
        messageId: `a2a-msg-${id}-${Date.now()}`,
        role: "user",
        ...(taskId ? { taskId } : {}),
        ...(contextId ? { contextId } : {}),
        parts: [{ kind: "data", data: { profile: "a2a-form/0.1", ...data } }],
      };
      const res = await a2aCall("message/send", { message: msg }, id);
      assertOk(`a2a.${data.action}`, res);
      return res.json.result.task ?? res.json.result;
    };

    const t1 = await sendA2A({ action: "create_case", formUrl: `${BASE}/f/relocation`, formVersion: 3 }, 20);
    const taskId = t1.id;
    const contextId = t1.contextId;
    const d1 = t1.status.message.parts.find((p) => p.kind === "data").data;
    const a2aCaseId = d1.case?.caseId ?? d1.caseId ?? t1.metadata?.caseId;
    report.a2a.taskId = taskId;
    report.a2a.caseId = a2aCaseId;
    report.a2a.createTaskState = t1.status.state;

    const t2 = await sendA2A({
      action: "patch_case",
      caseId: a2aCaseId,
      version: d1.case?.version ?? d1.version ?? 1,
      fields: {
        renterName: "Lin Xia",
        address: "Xuhui, Shanghai",
        leaseStart: "2026-07-01",
        leaseEnd: "2027-06-30",
        leaseNo: "ZL-2846",
      },
    }, 21, taskId, contextId);
    const d2 = t2.status.message.parts.find((p) => p.kind === "data").data;

    const t3 = await sendA2A({
      action: "upload_attachment",
      caseId: a2aCaseId,
      version: d2.case?.version ?? d2.version,
      attachment: {
        key: "leasePages",
        fileName: "a2a-lease-ZL-2846.pdf",
        mediaType: "application/pdf",
        contentBase64: LEASE_PDF_B64,
      },
    }, 22, taskId, contextId);
    const d3 = t3.status.message.parts.find((p) => p.kind === "data").data;

    const t4 = await sendA2A({
      action: "upload_attachment",
      caseId: a2aCaseId,
      version: d3.case?.version ?? d3.version,
      attachment: {
        key: "signedProof",
        fileName: "a2a-signed-ZL-2846.pdf",
        mediaType: "application/pdf",
        contentBase64: SIG_PDF_B64,
      },
    }, 23, taskId, contextId);
    const d4 = t4.status.message.parts.find((p) => p.kind === "data").data;

    const t5 = await sendA2A({
      action: "precheck_case",
      caseId: a2aCaseId,
      version: d4.case?.version ?? d4.version,
    }, 24, taskId, contextId);
    const d5 = t5.status.message.parts.find((p) => p.kind === "data").data;
    report.a2a.precheckStatus = d5.precheck?.status;

    const t6 = await sendA2A({
      action: "request_confirmation",
      caseId: a2aCaseId,
      version: d5.case?.version ?? d5.version ?? d4.case?.version ?? d4.version,
      precheckId: d5.precheck?.precheckId ?? d5.precheckId,
    }, 25, taskId, contextId);
    const d6 = t6.status.message.parts.find((p) => p.kind === "data").data;
    report.a2a.requestConfirmationState = t6.status.state;
    report.a2a.confirmationUrl = d6.confirmationUrl ?? d6.confirmation?.confirmationUrl;

    // Fetch persisted task from D1 via tasks/get
    const fetchedTask = await a2aCall("tasks/get", { id: taskId }, 26);
    assertOk("a2a.tasks/get", fetchedTask);
    report.a2a.tasksGetState = (fetchedTask.json.result.task ?? fetchedTask.json.result).status.state;

    // Final confirmation ONLY in browser
    const a2aConfUrl = d6.confirmationUrl ?? d6.confirmation?.confirmationUrl;
    const a2aBrowser = await confirmInBrowser(browser, a2aConfUrl, "11-a2a-browser-confirmed-receipt.png");
    report.a2a.browserConfirmedReceiptId = a2aBrowser.receipts[0];
    report.a2a.browserConfirmedStatus = a2aBrowser.status;
  } finally {
    await browser.close();
  }

  fs.writeFileSync(path.join(EVIDENCE_DIR, "round2-agent-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
