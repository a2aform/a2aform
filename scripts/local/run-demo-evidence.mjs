#!/usr/bin/env node
/**
 * Drives the full Section 八 demo flow (browser + staff console), plus MCP Streamable HTTP
 * and A2A v1.0.1 flows up to request_confirmation, against a live local Worker.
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

  // ---------------- PART B: MCP Streamable HTTP up to request_confirmation ----------------
  async function mcpCall(id, method, params = {}) {
    const res = await fetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${agentToken}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    const text = await res.text();
    let body = text;
    try { body = JSON.parse(text); } catch { /* ignore */ }
    return { status: res.status, body };
  }

  const initRes = await mcpCall(1, "initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "local-demo-mcp", version: "0.1.0" },
  });
  const toolsRes = await mcpCall(2, "tools/list", {});
  const toolNames = (toolsRes.body?.result?.tools ?? []).map((t) => t.name);
  report.mcpDemo.initializeStatus = initRes.status;
  report.mcpDemo.tools = toolNames;
  report.mcpDemo.hasApproveOrSubmitTool = toolNames.some((n) => /approve|submit/i.test(n));

  const mcpCreate = await mcpCall(3, "tools/call", {
    name: "create_case",
    arguments: { formUrl: `${origin}/f/relocation`, formVersion: 3, intentId: `mcp-create-${Date.now()}` },
  });
  const mcpCreateData = mcpCreate.body?.result?.structuredContent ?? JSON.parse(mcpCreate.body?.result?.content?.[0]?.text || "{}");
  report.mcpDemo.createStatus = mcpCreate.status;
  report.mcpDemo.caseId = mcpCreateData.caseId ?? null;

  if (mcpCreateData.caseId) {
    const cid = mcpCreateData.caseId;
    const mcpPatch = await mcpCall(4, "tools/call", {
      name: "patch_case",
      arguments: { formUrl: `${origin}/f/relocation`, caseId: cid, version: 1, fields, intentId: `mcp-patch-${Date.now()}` },
    });
    const mcpLease = await mcpCall(5, "tools/call", {
      name: "upload_attachment",
      arguments: {
        formUrl: `${origin}/f/relocation`,
        caseId: cid,
        version: 2,
        key: "leasePages",
        fileName: "lease-ZL-2846.pdf",
        mediaType: "application/pdf",
        contentBase64: syntheticPdf("lease-ZL-2846.pdf").toString("base64"),
        intentId: `mcp-att1-${Date.now()}`,
      },
    });
    const mcpProof = await mcpCall(6, "tools/call", {
      name: "upload_attachment",
      arguments: {
        formUrl: `${origin}/f/relocation`,
        caseId: cid,
        version: 3,
        key: "signedProof",
        fileName: "proof-ZL-2846.pdf",
        mediaType: "application/pdf",
        contentBase64: syntheticPdf("proof-ZL-2846.pdf").toString("base64"),
        intentId: `mcp-att2-${Date.now()}`,
      },
    });
    const mcpPc = await mcpCall(7, "tools/call", {
      name: "precheck_case",
      arguments: { formUrl: `${origin}/f/relocation`, caseId: cid, version: 4 },
    });
    const pcData = mcpPc.body?.result?.structuredContent ?? JSON.parse(mcpPc.body?.result?.content?.[0]?.text || "{}");
    const mcpConf = await mcpCall(8, "tools/call", {
      name: "request_confirmation",
      arguments: { formUrl: `${origin}/f/relocation`, caseId: cid, version: 4, precheckId: pcData.precheckId, intentId: `mcp-conf-${Date.now()}` },
    });
    const confData = mcpConf.body?.result?.structuredContent ?? JSON.parse(mcpConf.body?.result?.content?.[0]?.text || "{}");
    report.mcpDemo.patchStatus = mcpPatch.status;
    report.mcpDemo.leaseStatus = mcpLease.status;
    report.mcpDemo.proofStatus = mcpProof.status;
    report.mcpDemo.precheckPassed = Boolean(pcData.passed);
    report.mcpDemo.confirmationUrl = confData.confirmationUrl ?? null;

    // Verify agent cannot approve via REST either
    const cfId = /\/confirm\/([^/?#]+)/.exec(confData.confirmationUrl || "")?.[1];
    if (cfId) {
      const agentApprove = await fetch(`${origin}/api/v1/confirmations/${cfId}/approve`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${agentToken}`,
          "Idempotency-Key": `agent-deny-${Date.now()}-abcdef`,
        },
        body: JSON.stringify({ version: 5, approved: true }),
      });
      report.mcpDemo.agentApproveDeniedStatus = agentApprove.status;

      // Browser applicant opens confirmationUrl and approves!
      const bctx = await browser.newContext({ baseURL: origin, storageState: path.join(authDir, "applicantA.json") });
      const bp = await bctx.newPage();
      await bp.goto(`/confirm/${cfId}`);
      await bp.getByTestId("confirm-submit").click();
      await bp.getByTestId("receipt-list").locator("li").first().waitFor();
      report.mcpDemo.browserConfirmedReceipt = await bp.getByTestId("receipt-list").locator("li").first().getAttribute("data-receipt-id");
      await bctx.close();
    }
  }

  // ---------------- PART C: A2A v1.0.1 discovery + task persistence ----------------
  const cardRes = await fetch(`${origin}/.well-known/agent-card.json`);
  const card = await cardRes.json();
  report.a2aDemo.agentCardStatus = cardRes.status;
  report.a2aDemo.agentCardName = card.name;
  report.a2aDemo.protocolVersion = card.protocolVersion;

  const a2aRes = await fetch(`${origin}/a2a`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${agentToken}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "message/send",
      params: {
        message: {
          messageId: `msg-${Date.now()}`,
          role: "user",
          parts: [{ type: "data", data: { action: "list_my_cases", formUrl: `${origin}/f/relocation` } }],
        },
      },
    }),
  });
  const a2aBody = await a2aRes.json().catch(() => ({}));
  report.a2aDemo.messageSendStatus = a2aRes.status;
  report.a2aDemo.taskId = a2aBody?.result?.id ?? null;
  report.a2aDemo.taskState = a2aBody?.result?.status?.state ?? null;

  writeFileSync(path.join(evidenceDir, "round2-demo-report.json"), JSON.stringify(report, null, 2));
  console.log("=== ROUND 2 DEMO REPORT ===");
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
