#!/usr/bin/env node
/**
 * Drives the full Section 八 demo flow (browser + staff console), plus the full MCP Streamable HTTP
 * and A2A v1.0.1 lifecycles (create, confirm, correction, second receipt, ACCEPTED), against a live
 * local Worker. Exits non-zero if the MCP or A2A demo does not end ACCEPTED with two receipts.
 * Captures screenshots to /workspace/a2aform-project/evidence/.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "../../tests/node_modules/@playwright/test/index.mjs";

const origin = (process.env.A2AFORM_BASE_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
const authDir = process.env.E2E_AUTH_DIR || "/tmp/a2aform-e2e-auth";
const evidenceDir = process.env.EVIDENCE_DIR || "/workspace/a2aform-project/evidence";
const agentToken = "a2a_at_local_linxia_relocation";

mkdirSync(evidenceDir, { recursive: true });

function syntheticPdf(label) {
  const text = `A2A Form synthetic test document: ${label}`;
  const stream = `BT /F1 12 Tf 72 720 Td (${text.replace(/[()\\]/g, "")}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  offsets.forEach((o) => (out += `${String(o).padStart(10, "0")} 00000 n \n`));
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const trace = JSON.parse(readFileSync(path.resolve("fixtures/case-trace.json"), "utf8"));
const fields = trace.steps.find((s) => s.step === 5).request.body.fields;
const report = { origin, browserDemo: {}, mcpDemo: {}, a2aDemo: {}, screenshots: [] };

async function shot(page, name) {
  const full = path.join(evidenceDir, name);
  await page.screenshot({ path: full, fullPage: true });
  report.screenshots.push(full);
  console.log("[screenshot]", full);
}

// ---------------- PART A: Full Section 八 Browser Demo ----------------
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({
    baseURL: origin,
    storageState: path.join(authDir, "applicantA.json"),
    viewport: { width: 1280, height: 900 },
  });
  const page = await ctx.newPage();

  await page.goto("/f/relocation");
  await page.getByTestId("start-case").waitFor();
  await shot(page, "01-entry-relocation.png");

  await page.getByTestId("start-case").click();
  await page.waitForURL(/caseId=/);
  const caseId = new URL(page.url()).searchParams.get("caseId");
  report.browserDemo.caseId = caseId;

  for (const [k, v] of Object.entries(fields)) {
    await page.getByTestId(`field-${k}`).fill(String(v));
  }
  await page.getByTestId("save-draft").click();
  await page.getByTestId("upload-leasePages").setInputFiles({
    name: "lease-ZL-2846.pdf",
    mimeType: "application/pdf",
    buffer: syntheticPdf("lease-ZL-2846.pdf"),
  });
  await page.getByTestId("upload-signedProof").setInputFiles({
    name: "proof-ZL-1730.pdf",
    mimeType: "application/pdf",
    buffer: syntheticPdf("proof-ZL-1730.pdf"),
  });
  await page.getByTestId("precheck").click();
  await page.getByTestId("precheck-issues").locator("[data-code=LEASE_NO_MISMATCH]").waitFor();
  const mismatchText = await page.getByTestId("precheck-issues").innerText();
  report.browserDemo.mismatchDetected = mismatchText.includes("ZL-1730") && mismatchText.includes("ZL-2846");
  await shot(page, "02-mismatch-ZL1730-vs-ZL2846.png");

  // Replace only signedProof
  await page.getByTestId("upload-signedProof").setInputFiles({
    name: "proof-ZL-2846.pdf",
    mimeType: "application/pdf",
    buffer: syntheticPdf("proof-ZL-2846.pdf"),
  });
  await page.getByTestId("precheck").click();
  await page.getByTestId("request-confirmation").waitFor();
  await shot(page, "03-precheck-passed.png");

  await page.getByTestId("request-confirmation").click();
  await page.waitForURL(/\/confirm\//);
  await page.getByTestId("confirm-submit").waitFor();
  await shot(page, "04-confirm-round1.png");

  await page.getByTestId("confirm-submit").click();
  await page.getByTestId("receipt-list").locator("li").first().waitFor();
  const receipt1 = await page.getByTestId("receipt-list").locator("li").first().getAttribute("data-receipt-id");
  report.browserDemo.receipt1 = receipt1;
  await shot(page, "05-receipt1-submitted.png");

  // Reviewer requests clearer proof via /staff
  const rctx = await browser.newContext({
    baseURL: origin,
    storageState: path.join(authDir, "reviewerA1.json"),
    viewport: { width: 1280, height: 900 },
  });
  const rpage = await rctx.newPage();
  await rpage.goto("/staff");
  await rpage.getByTestId(`staff-case-${caseId}`).click();
  await rpage.getByTestId("staff-correction-key-signedProof").check();
  await rpage.getByTestId("staff-correction-reason").fill("签署末页模糊。请仅替换为清晰的签署证明，其他材料已保留。");
  await shot(rpage, "06-staff-request-correction.png");
  await rpage.getByTestId("staff-request-correction").click();
  await rpage.getByRole("status").waitFor();

  // Applicant closes session, returns via original /f/relocation link, resumes same case
  await ctx.close();
  const ctx2 = await browser.newContext({
    baseURL: origin,
    storageState: path.join(authDir, "applicantA.json"),
    viewport: { width: 1280, height: 900 },
  });
  const p2 = await ctx2.newPage();
  await p2.goto("/f/relocation");
  await p2.getByTestId(`resume-case-${caseId}`).click();
  await p2.getByTestId("correction-reason").waitFor();
  await shot(p2, "07-applicant-resume-needs-info.png");

  await p2.getByTestId("upload-signedProof").setInputFiles({
    name: "proof-clear-ZL-2846.pdf",
    mimeType: "application/pdf",
    buffer: syntheticPdf("proof-clear-ZL-2846.pdf"),
  });
  await p2.getByTestId("precheck").click();
  await p2.getByTestId("request-confirmation").click();
  await p2.getByTestId("confirm-submit").click();
  await p2.getByTestId("receipt-list").locator("li").nth(1).waitFor();
  const receipt2 = await p2.getByTestId("receipt-list").locator("li").nth(1).getAttribute("data-receipt-id");
  report.browserDemo.receipt2 = receipt2;

  // Reviewer marks complete -> ACCEPTED
  await rpage.reload();
  await rpage.getByTestId("staff-accept").click();
  await rpage.getByRole("status").waitFor();

  await p2.reload();
  await p2.locator('[data-testid="case-status"][data-status="ACCEPTED"]').waitFor();
  report.browserDemo.finalStatus = "ACCEPTED";
  report.browserDemo.distinctReceipts = Boolean(receipt1 && receipt2 && receipt1 !== receipt2);
  await shot(p2, "08-accepted-two-receipts.png");

  await ctx2.close();
  await rctx.close();

  // ---------------- Shared helpers for the agent (MCP / A2A) demos ----------------
  // Both agent demos drive the same lifecycle as the browser demo:
  //   create -> fill -> upload -> precheck -> request_confirmation -> applicant confirms in browser
  //   -> reviewer requests correction -> agent resumes the SAME case -> replaces signedProof
  //   -> precheck -> request_confirmation -> applicant confirms -> reviewer accepts -> ACCEPTED.
  const LEASE_B64 = syntheticPdf("Lease Contract Lease No: ZL-2846 Renter: Lin Xia").toString("base64");
  const PROOF_B64 = syntheticPdf("Signature Proof Contract No: ZL-2846 Signed by Lin Xia").toString("base64");
  const PROOF_CLEAR_B64 = syntheticPdf("Clear Signature Proof Contract No: ZL-2846 Signed by Lin Xia").toString("base64");

  function receiptsOf(page) {
    return page.getByTestId("receipt-list").locator("li").evaluateAll((els) =>
      els.map((el) => el.getAttribute("data-receipt-id")),
    );
  }

  /** The applicant (never the agent) approves on the confirmation page. Returns receipts and status. */
  async function applicantConfirms(confirmationUrl, expectedReceipts) {
    const bctx = await browser.newContext({ baseURL: origin, storageState: path.join(authDir, "applicantA.json") });
    try {
      const bp = await bctx.newPage();
      await bp.goto(confirmationUrl);
      await bp.getByTestId("confirm-submit").click();
      await bp.getByTestId("receipt-list").locator("li").nth(expectedReceipts - 1).waitFor();
      const receipts = await receiptsOf(bp);
      const status = await bp.getByTestId("case-status").getAttribute("data-status");
      const urlCaseId = new URL(bp.url()).searchParams.get("caseId");
      return { receipts, status, urlCaseId };
    } finally {
      await bctx.close();
    }
  }

  /** Reviewer requests a correction of signedProof only. */
  async function reviewerRequestsCorrection(rpage, caseId) {
    await rpage.goto("/staff");
    await rpage.getByTestId("staff-case-" + caseId).click();
    await rpage.getByTestId("staff-correction-key-signedProof").check();
    await rpage.getByTestId("staff-correction-reason").fill("签署末页模糊。请仅替换为清晰的签署证明，其他材料已保留。");
    await rpage.getByTestId("staff-request-correction").click();
    await rpage.waitForFunction(
      () => document.querySelector('[data-testid="staff-case-status"]')?.getAttribute("data-status") === "NEEDS_INFO",
      undefined,
      { timeout: 10000 },
    );
  }

  /** Reviewer marks the case complete; the applicant page must then show ACCEPTED. */
  async function reviewerAccepts(rpage, caseId) {
    await rpage.reload();
    await rpage.getByTestId("staff-accept").click();
    await rpage.waitForFunction(
      () => document.querySelector('[data-testid="staff-case-status"]')?.getAttribute("data-status") === "ACCEPTED",
      undefined,
      { timeout: 10000 },
    );
    const actx = await browser.newContext({ baseURL: origin, storageState: path.join(authDir, "applicantA.json") });
    try {
      const ap = await actx.newPage();
      await ap.goto("/f/relocation?caseId=" + encodeURIComponent(caseId));
      await ap.locator('[data-testid="case-status"][data-status="ACCEPTED"]').waitFor();
      return { status: "ACCEPTED", receipts: await receiptsOf(ap) };
    } finally {
      await actx.close();
    }
  }

  function summarize(out, caseId, r1, r2, fin) {
    out.caseId = caseId;
    out.receipt1 = r1.receipts[0] ?? null;
    out.receipts = fin.receipts.length ? fin.receipts : r2.receipts;
    out.twoDistinctReceipts =
      out.receipts.length === 2 && Boolean(out.receipts[0]) && out.receipts[0] !== out.receipts[1];
    out.sameCaseAfterCorrection = r2.urlCaseId ? r2.urlCaseId === caseId : null;
    out.finalStatus = fin.status;
    out.ok = Boolean(caseId) && out.twoDistinctReceipts && out.finalStatus === "ACCEPTED";
  }

  // ---------------- PART B: MCP Streamable HTTP full lifecycle ----------------
  try {
    let rpcId = 0;
    async function mcpCall(method, params = {}) {
      rpcId += 1;
      const res = await fetch(origin + "/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: "Bearer " + agentToken,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: rpcId, method, params }),
      });
      const text = await res.text();
      let body = text;
      try { body = JSON.parse(text); } catch { /* SSE or empty */ }
      return { status: res.status, body };
    }
    async function mcpTool(name, args) {
      const res = await mcpCall("tools/call", { name, arguments: args });
      const result = res.body?.result;
      if (res.status !== 200 || res.body?.error || !result || result.isError) {
        throw new Error("MCP " + name + " failed (HTTP " + res.status + "): " + JSON.stringify(res.body));
      }
      return result.structuredContent ?? JSON.parse(result.content?.[0]?.text || "{}");
    }

    const initRes = await mcpCall("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "local-demo-mcp", version: "0.1.0" },
    });
    const toolsRes = await mcpCall("tools/list", {});
    const toolNames = (toolsRes.body?.result?.tools ?? []).map((t) => t.name);
    report.mcpDemo.initializeStatus = initRes.status;
    report.mcpDemo.tools = toolNames;
    report.mcpDemo.hasApproveOrSubmitTool = toolNames.some((n) => /approve|submit/i.test(n));

    const formUrl = origin + "/f/relocation";
    // create_case returns the case nested as structuredContent.case (reading .caseId directly gave null).
    let c = (await mcpTool("create_case", { formUrl, formVersion: 3, intentId: "mcp-create-" + Date.now() })).case;
    const cid = c?.caseId ?? null;
    report.mcpDemo.caseId = cid;
    if (!cid) throw new Error("MCP create_case returned no caseId");

    c = (await mcpTool("patch_case", { formUrl, caseId: cid, version: c.version, fields, intentId: "mcp-patch-" + Date.now() })).case;
    c = (await mcpTool("upload_attachment", { formUrl, caseId: cid, version: c.version, key: "leasePages", fileName: "lease-ZL-2846.pdf", mediaType: "application/pdf", contentBase64: LEASE_B64, intentId: "mcp-att1-" + Date.now() })).case;
    c = (await mcpTool("upload_attachment", { formUrl, caseId: cid, version: c.version, key: "signedProof", fileName: "proof-ZL-2846.pdf", mediaType: "application/pdf", contentBase64: PROOF_B64, intentId: "mcp-att2-" + Date.now() })).case;
    const pc1 = (await mcpTool("precheck_case", { formUrl, caseId: cid, version: c.version })).precheck;
    report.mcpDemo.precheckPassed = pc1?.status ? pc1.status !== "FAILED" : Boolean(pc1?.passed);
    c = (await mcpTool("get_case", { formUrl, caseId: cid })).case;
    const conf1 = (await mcpTool("request_confirmation", { formUrl, caseId: cid, version: c.version, precheckId: pc1.precheckId, intentId: "mcp-conf1-" + Date.now() })).confirmation;
    report.mcpDemo.confirmationUrl = conf1?.confirmationUrl ?? null;

    // Verify the agent cannot approve through REST either.
    const cfId = /\/confirm\/([^/?#]+)/.exec(conf1?.confirmationUrl || "")?.[1];
    if (cfId) {
      const agentApprove = await fetch(origin + "/api/v1/confirmations/" + cfId + "/approve", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + agentToken,
          "Idempotency-Key": "agent-deny-" + Date.now() + "-abcdef",
        },
        body: JSON.stringify({ version: c.version, approved: true }),
      });
      report.mcpDemo.agentApproveDeniedStatus = agentApprove.status;
    }

    const r1 = await applicantConfirms(conf1.confirmationUrl, 1);
    report.mcpDemo.round1Status = r1.status;

    const rctx = await browser.newContext({ baseURL: origin, storageState: path.join(authDir, "reviewerA1.json") });
    const rpage = await rctx.newPage();
    try {
      await reviewerRequestsCorrection(rpage, cid);

      // The agent resumes the SAME case through list_my_cases.
      const listed = await mcpTool("list_my_cases", { formUrl });
      const resumed = (listed.items ?? []).find((it) => it.caseId === cid);
      report.mcpDemo.resumedFromList = { found: Boolean(resumed), status: resumed?.status ?? null };

      c = (await mcpTool("get_case", { formUrl, caseId: cid })).case;
      c = (await mcpTool("upload_attachment", { formUrl, caseId: cid, version: c.version, key: "signedProof", fileName: "proof-clear-ZL-2846.pdf", mediaType: "application/pdf", contentBase64: PROOF_CLEAR_B64, intentId: "mcp-att-clear-" + Date.now() })).case;
      const pc2 = (await mcpTool("precheck_case", { formUrl, caseId: cid, version: c.version })).precheck;
      c = (await mcpTool("get_case", { formUrl, caseId: cid })).case;
      const conf2 = (await mcpTool("request_confirmation", { formUrl, caseId: cid, version: c.version, precheckId: pc2.precheckId, intentId: "mcp-conf2-" + Date.now() })).confirmation;
      const r2 = await applicantConfirms(conf2.confirmationUrl, 2);
      const fin = await reviewerAccepts(rpage, cid);
      summarize(report.mcpDemo, cid, r1, r2, fin);
    } finally {
      await rctx.close();
    }
  } catch (err) {
    report.mcpDemo.error = String(err?.message ?? err);
    report.mcpDemo.ok = false;
  }

  // ---------------- PART C: A2A v1.0.1 full lifecycle ----------------
  try {
    const cardRes = await fetch(origin + "/.well-known/agent-card.json");
    const card = await cardRes.json();
    report.a2aDemo.agentCardStatus = cardRes.status;
    report.a2aDemo.agentCardName = card.name;
    report.a2aDemo.protocolVersion = card.protocolVersion;

    let rpcId = 0;
    async function a2aCall(method, params) {
      rpcId += 1;
      const res = await fetch(origin + "/a2a", {
        method: "POST",
        headers: { "content-type": "application/json", "A2A-Version": "1.0", authorization: "Bearer " + agentToken },
        body: JSON.stringify({ jsonrpc: "2.0", id: rpcId, method, params }),
      });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    }
    let taskId;
    let contextId;
    const taskIds = [];
    // A2A v1.0 data parts use "kind": "data" and the a2a-form/0.1 profile; the old script sent
    // "type": "data" without a profile, which the server rejects with 400 INVALID_A2A_MESSAGE.
    async function sendA2A(data) {
      const message = {
        messageId: "a2a-msg-" + (++rpcId) + "-" + Date.now(),
        role: "user",
        ...(taskId ? { taskId } : {}),
        ...(contextId ? { contextId } : {}),
        parts: [{ kind: "data", data: { profile: "a2a-form/0.1", formUrl: origin + "/f/relocation", ...data } }],
      };
      const res = await a2aCall("message/send", { message });
      if (res.status !== 200 || res.body?.error) {
        throw new Error("A2A " + data.action + " failed (HTTP " + res.status + "): " + JSON.stringify(res.body));
      }
      const task = res.body.result.task ?? res.body.result;
      taskId = task.id ?? taskId;
      if (task.id && !taskIds.includes(task.id)) taskIds.push(task.id);
      contextId = task.contextId ?? contextId;
      const payload = task.status?.message?.parts?.find((p) => p.kind === "data")?.data ?? {};
      return { task, payload, state: task.status?.state ?? null };
    }

    const t1 = await sendA2A({ action: "create_case", formVersion: 3 });
    report.a2aDemo.messageSendStatus = 200;
    report.a2aDemo.taskId = taskId ?? null;
    report.a2aDemo.createTaskState = t1.state;
    let d = t1.payload;
    const cid = d.case?.caseId ?? d.caseId ?? t1.task.metadata?.caseId ?? null;
    report.a2aDemo.caseId = cid;
    if (!cid) throw new Error("A2A create_case returned no caseId: " + JSON.stringify(t1.task));
    const ver = () => d.case?.version ?? d.version;

    d = (await sendA2A({ action: "patch_case", caseId: cid, version: ver(), fields })).payload;
    d = (await sendA2A({ action: "upload_attachment", caseId: cid, version: ver(), attachment: { key: "leasePages", fileName: "a2a-lease-ZL-2846.pdf", mediaType: "application/pdf", contentBase64: LEASE_B64 } })).payload;
    d = (await sendA2A({ action: "upload_attachment", caseId: cid, version: ver(), attachment: { key: "signedProof", fileName: "a2a-proof-ZL-2846.pdf", mediaType: "application/pdf", contentBase64: PROOF_B64 } })).payload;
    d = (await sendA2A({ action: "precheck_case", caseId: cid, version: ver() })).payload;
    const precheckId1 = d.precheck?.precheckId ?? d.precheckId;
    report.a2aDemo.precheckStatus = d.precheck?.passed === undefined ? null : (d.precheck.passed ? "PASSED" : "FAILED");
    const t6 = await sendA2A({ action: "request_confirmation", caseId: cid, version: ver(), precheckId: precheckId1 });
    d = t6.payload;
    report.a2aDemo.requestConfirmationState = t6.state;
    const confUrl1 = d.confirmationUrl ?? d.confirmation?.confirmationUrl;
    report.a2aDemo.confirmationUrl = confUrl1 ?? null;
    const fetched = await a2aCall("tasks/get", { id: taskId });
    report.a2aDemo.tasksGetState = (fetched.body?.result?.task ?? fetched.body?.result)?.status?.state ?? null;

    const r1 = await applicantConfirms(confUrl1, 1);
    report.a2aDemo.round1Status = r1.status;

    const rctx = await browser.newContext({ baseURL: origin, storageState: path.join(authDir, "reviewerA1.json") });
    const rpage = await rctx.newPage();
    try {
      await reviewerRequestsCorrection(rpage, cid);
      // The task that carried request_confirmation is terminal (AUTH_REQUIRED) and cannot be
      // reopened (AF-039). The correction continues on a new task in the same contextId.
      report.a2aDemo.round1TaskId = taskId ?? null;
      taskId = undefined;
      // Read the corrected case on its own task (get_case completes its task), then continue
      // the correction on a fresh task in the same contextId.
      d = (await sendA2A({ action: "get_case", caseId: cid })).payload;
      report.a2aDemo.correctionTaskId = taskId ?? null;
      report.a2aDemo.afterStaffCorrectionStatus = d.case?.status ?? d.caseStatus ?? null;
      taskId = undefined;
      d = (await sendA2A({ action: "upload_attachment", caseId: cid, version: ver(), attachment: { key: "signedProof", fileName: "a2a-proof-clear-ZL-2846.pdf", mediaType: "application/pdf", contentBase64: PROOF_CLEAR_B64 } })).payload;
      d = (await sendA2A({ action: "precheck_case", caseId: cid, version: ver() })).payload;
      const precheckId2 = d.precheck?.precheckId ?? d.precheckId;
      d = (await sendA2A({ action: "request_confirmation", caseId: cid, version: ver(), precheckId: precheckId2 })).payload;
      const confUrl2 = d.confirmationUrl ?? d.confirmation?.confirmationUrl;
      const r2 = await applicantConfirms(confUrl2, 2);
      const fin = await reviewerAccepts(rpage, cid);
      report.a2aDemo.taskIds = taskIds;
      summarize(report.a2aDemo, cid, r1, r2, fin);
    } finally {
      await rctx.close();
    }
  } catch (err) {
    report.a2aDemo.error = String(err?.message ?? err);
    report.a2aDemo.ok = false;
  }

  writeFileSync(path.join(evidenceDir, "round2-demo-report.json"), JSON.stringify(report, null, 2));
  console.log("=== ROUND 2 DEMO REPORT ===");
  console.log(JSON.stringify(report, null, 2));
  if (!report.mcpDemo.ok || !report.a2aDemo.ok) process.exitCode = 1;
} finally {
  await browser.close();
}
