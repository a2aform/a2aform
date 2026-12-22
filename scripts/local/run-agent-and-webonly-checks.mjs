import fs from "node:fs";
import path from "node:path";
import { chromium } from "../../tests/node_modules/@playwright/test/index.mjs";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8787";
const EVIDENCE_DIR = "/workspace/a2aform-project/evidence";
const TOKEN = "a2a_at_local_linxia_relocation";
const FIXTURES = path.resolve(process.cwd(), "fixtures/attachments");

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

async function main() {
  const report = { mcp: {}, a2a: {} };

  // === 1. MCP full flow up to request_confirmation ===
  const init = await mcpCall("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "round2-mcp-verifier", version: "1.0.0" },
  }, 1);
  const tools = await mcpCall("tools/list", {}, 2);
  const toolNames = (tools.json?.result?.tools ?? []).map((t) => t.name);
  report.mcp.initStatus = init.status;
  report.mcp.tools = toolNames;
  report.mcp.hasForbiddenSubmitTool = toolNames.some((n) =>
    ["confirm_submission", "submit_case", "approve_case", "review_case"].includes(n),
  );

  const created = await mcpCall("tools/call", {
    name: "create_case",
    arguments: {
      formUrl: `${BASE}/f/relocation`,
      formVersion: 3,
      intentId: `mcp-intent-${Date.now()}`,
    },
  }, 3);
  const createdData = created.json?.result?.structuredContent?.case ?? created.json?.result?.structuredContent;
  report.mcp.create = { status: created.status, isError: created.json?.result?.isError, caseId: createdData?.caseId, version: createdData?.version };
  if (!createdData?.caseId) {
    throw new Error("MCP create_case failed: " + JSON.stringify(created.json));
  }
  const mcpCaseId = createdData.caseId;

  const patched = await mcpCall("tools/call", {
    name: "patch_case",
    arguments: {
      caseId: mcpCaseId,
      expectedVersion: createdData.version,
      idempotencyKey: `mcp-patch-${Date.now()}`,
      fields: {
        applicantName: "Lin Xia",
        employeeId: "EMP-1024",
        moveInDate: "2026-10-01",
        city: "Shanghai",
        leaseNo: "ZL-2846",
        monthlyRent: 6800,
        bankAccountName: "Lin Xia",
        bankAccountNo: "6222021001123456789",
      },
    },
  }, 4);
  const patchedData = patched.json?.result?.structuredContent?.case ?? patched.json?.result?.structuredContent;
  report.mcp.patch = { status: patched.status, isError: patched.json?.result?.isError, version: patchedData?.version };

  // Upload both valid PDFs via MCP upload_attachment
  const makePdf = (text) => Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n2 0 obj << /Length ${text.length + 12} >> stream\nBT (${text}) Tj ET\nendstream endobj\n%%EOF\n`).toString("base64");
  const leaseB64 = makePdf("Lease Contract Lease No: ZL-2846 Monthly Rent: 6800 City: Shanghai Move In: 2026-10-01");
  const sigB64 = makePdf("Signature Proof Contract No: ZL-2846 Signed by Lin Xia");

  const up1 = await mcpCall("tools/call", {
    name: "upload_attachment",
    arguments: {
      caseId: mcpCaseId,
      slotId: "lease_contract",
      fileName: "lease-valid-ZL2846.pdf",
      mimeType: "application/pdf",
      contentBase64: leaseB64,
      idempotencyKey: `mcp-up1-${Date.now()}`,
    },
  }, 5);
  const up2 = await mcpCall("tools/call", {
    name: "upload_attachment",
    arguments: {
      caseId: mcpCaseId,
      slotId: "signature_proof",
      fileName: "signature-valid-ZL2846.pdf",
      mimeType: "application/pdf",
      contentBase64: sigB64,
      idempotencyKey: `mcp-up2-${Date.now()}`,
    },
  }, 6);
  report.mcp.uploads = {
    leaseOk: !up1.json?.result?.isError,
    sigOk: !up2.json?.result?.isError,
  };

  // Re-fetch case version via get_case_status
  const st = await mcpCall("tools/call", {
    name: "get_case_status",
    arguments: { caseId: mcpCaseId },
  }, 7);
  const currentVersion = st.json?.result?.structuredContent?.case?.version ?? st.json?.result?.structuredContent?.version ?? patchedData?.version;

  const pre = await mcpCall("tools/call", {
    name: "run_precheck",
    arguments: { caseId: mcpCaseId, expectedVersion: currentVersion },
  }, 8);
  const preData = pre.json?.result?.structuredContent?.case ?? pre.json?.result?.structuredContent;
  report.mcp.precheck = {
    status: pre.status,
    isError: pre.json?.result?.isError,
    precheckStatus: preData?.precheckStatus ?? preData?.status,
    version: preData?.version,
  };

  const st2 = await mcpCall("tools/call", {
    name: "get_case_status",
    arguments: { caseId: mcpCaseId },
  }, 9);
  const versionBeforeConfirm = st2.json?.result?.structuredContent?.case?.version ?? st2.json?.result?.structuredContent?.version ?? preData?.version ?? currentVersion;

  const reqConf = await mcpCall("tools/call", {
    name: "request_confirmation",
    arguments: {
      caseId: mcpCaseId,
      expectedVersion: versionBeforeConfirm,
      idempotencyKey: `mcp-confirm-${Date.now()}`,
    },
  }, 10);
  const confData = reqConf.json?.result?.structuredContent?.confirmation ?? reqConf.json?.result?.structuredContent;
  report.mcp.requestConfirmation = {
    status: reqConf.status,
    isError: reqConf.json?.result?.isError,
    confirmationUrl: confData?.confirmationUrl,
    caseStatus: confData?.status,
    raw: reqConf.json?.result?.isError ? reqConf.json : undefined,
  };

  // Confirm the MCP-prepared case ONLY in the real browser!
  if (confData?.confirmationUrl) {
    const browser = await chromium.launch();
    const ctx = await browser.newContext({
      storageState: "/tmp/a2aform-e2e-auth/applicantA.json",
    });
    const page = await ctx.newPage();
    await page.goto(confData.confirmationUrl, { waitUntil: "networkidle" });
    await page.getByTestId("confirm-declaration").check();
    await page.getByTestId("confirm-submit-btn").click();
    await page.getByTestId("receipt-id").waitFor({ state: "visible", timeout: 10000 });
    report.mcp.browserFinalReceiptId = (await page.getByTestId("receipt-id").textContent())?.trim();
    await page.screenshot({ path: path.join(EVIDENCE_DIR, "09-mcp-browser-confirmed-receipt.png"), fullPage: true });
    await browser.close();
  }

  // === 2. A2A full flow up to request_confirmation + D1 a2a_tasks ===
  const cardRes = await fetch(`${BASE}/.well-known/agent-card.json`);
  const card = await cardRes.json();
  report.a2a.cardStatus = cardRes.status;
  report.a2a.cardProtocolVersion = card.protocolVersion;

  const a2aCreate = await a2aCall("message/send", {
    message: {
      messageId: `a2a-msg-1-${Date.now()}`,
      role: "user",
      parts: [{
        kind: "data",
        data: {
          action: "create_case",
          formUrl: `${BASE}/f/relocation`,
          formVersion: 3,
          intentId: `a2a-intent-${Date.now()}`,
        },
      }],
    },
  }, 11);
  const a2aTask = a2aCreate.json?.result;
  const a2aArtData = a2aTask?.artifacts?.[0]?.parts?.[0]?.data;
  const a2aCaseId = a2aArtData?.case?.caseId ?? a2aArtData?.caseId ?? a2aTask?.metadata?.caseId;
  const a2aVersion1 = a2aArtData?.case?.version ?? a2aArtData?.version ?? 1;
  report.a2a.create = {
    status: a2aCreate.status,
    taskId: a2aTask?.id,
    taskState: a2aTask?.status?.state,
    caseId: a2aCaseId,
    error: a2aCreate.json?.error,
  };

  if (a2aTask?.id) {
    const fetchedTask = await a2aCall("tasks/get", { id: a2aTask.id }, 12);
    report.a2a.tasksGet = {
      status: fetchedTask.status,
      id: fetchedTask.json?.result?.id,
      state: fetchedTask.json?.result?.status?.state,
    };
  }

  if (a2aCaseId) {
    const a2aPatch = await a2aCall("message/send", {
      message: {
        messageId: `a2a-msg-2-${Date.now()}`,
        role: "user",
        parts: [{
          kind: "data",
          data: {
            action: "patch_case",
            caseId: a2aCaseId,
            expectedVersion: a2aVersion1,
            idempotencyKey: `a2a-patch-${Date.now()}`,
            fields: {
              applicantName: "Lin Xia",
              employeeId: "EMP-1024",
              moveInDate: "2026-10-01",
              city: "Shanghai",
              leaseNo: "ZL-2846",
              monthlyRent: 6800,
              bankAccountName: "Lin Xia",
              bankAccountNo: "6222021001123456789",
            },
          },
        }],
      },
    }, 13);
    const a2aUp1 = await a2aCall("message/send", {
      message: {
        messageId: `a2a-msg-3-${Date.now()}`,
        role: "user",
        parts: [{
          kind: "data",
          data: {
            action: "upload_attachment",
            caseId: a2aCaseId,
            slotId: "lease_contract",
            fileName: "lease-valid-ZL2846.pdf",
            mimeType: "application/pdf",
            contentBase64: leaseB64,
            idempotencyKey: `a2a-up1-${Date.now()}`,
          },
        }],
      },
    }, 14);
    const a2aUp2 = await a2aCall("message/send", {
      message: {
        messageId: `a2a-msg-4-${Date.now()}`,
        role: "user",
        parts: [{
          kind: "data",
          data: {
            action: "upload_attachment",
            caseId: a2aCaseId,
            slotId: "signature_proof",
            fileName: "signature-valid-ZL2846.pdf",
            mimeType: "application/pdf",
            contentBase64: sigB64,
            idempotencyKey: `a2a-up2-${Date.now()}`,
          },
        }],
      },
    }, 15);
    const a2aStatus = await a2aCall("message/send", {
      message: {
        messageId: `a2a-msg-5-${Date.now()}`,
        role: "user",
        parts: [{ kind: "data", data: { action: "get_case_status", caseId: a2aCaseId } }],
      },
    }, 16);
    const vNow = a2aStatus.json?.result?.artifacts?.[0]?.parts?.[0]?.data?.case?.version ?? a2aStatus.json?.result?.artifacts?.[0]?.parts?.[0]?.data?.version ?? 4;
    const a2aPre = await a2aCall("message/send", {
      message: {
        messageId: `a2a-msg-6-${Date.now()}`,
        role: "user",
        parts: [{ kind: "data", data: { action: "run_precheck", caseId: a2aCaseId, expectedVersion: vNow } }],
      },
    }, 17);
    const vPre = a2aPre.json?.result?.artifacts?.[0]?.parts?.[0]?.data?.case?.version ?? a2aPre.json?.result?.artifacts?.[0]?.parts?.[0]?.data?.version ?? vNow + 1;
    const a2aConf = await a2aCall("message/send", {
      message: {
        messageId: `a2a-msg-7-${Date.now()}`,
        role: "user",
        parts: [{
          kind: "data",
          data: {
            action: "request_confirmation",
            caseId: a2aCaseId,
            expectedVersion: vPre,
            idempotencyKey: `a2a-conf-${Date.now()}`,
          },
        }],
      },
    }, 18);
    const confTask = a2aConf.json?.result;
    report.a2a.requestConfirmation = {
      status: a2aConf.status,
      taskId: confTask?.id,
      taskState: confTask?.status?.state,
      confirmationUrl: confTask?.artifacts?.[0]?.parts?.[0]?.data?.confirmationUrl ?? confTask?.artifacts?.[0]?.parts?.[0]?.data?.confirmation?.confirmationUrl,
      error: a2aConf.json?.error,
    };
  }

  fs.writeFileSync(path.join(EVIDENCE_DIR, "round2-agent-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
