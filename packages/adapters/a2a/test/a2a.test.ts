import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  MockA2AFormService,
  agentCard,
  handleA2A,
  type AgentWorkerDeps,
} from "../../../../apps/worker/src/agents/index.ts";
import { A2AFormProtocolServer } from "../src/server.ts";
import { A2AClient } from "../src/client.ts";
import type { A2ADataPart } from "../src/types.ts";

const ORIGIN = "https://forms.example.org";
const FORM_URL = `${ORIGIN}/f/relocation`;
const WEBONLY_FORM_URL = `${ORIGIN}/f/relocation-webonly`;

function startLocalA2AServer(deps: AgentWorkerDeps): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;

      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") headers.set(k, v);
        else if (Array.isArray(v)) headers.set(k, v.join(", "));
      }

      const webReq = new Request(url.toString(), {
        method: req.method,
        headers,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
      });

      let webRes: Response;
      if (url.pathname === "/.well-known/agent-card.json") {
        webRes = await agentCard(webReq, deps);
      } else if (url.pathname === "/a2a") {
        webRes = await handleA2A(webReq, deps);
      } else {
        webRes = new Response(JSON.stringify({ code: "NOT_FOUND" }), { status: 404 });
      }

      res.statusCode = webRes.status;
      webRes.headers.forEach((v, k) => res.setHeader(k, v));
      res.end(Buffer.from(await webRes.arrayBuffer()));
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

describe("G06 A2A v1.0.1 Agent Card, Task Lifecycle & Correction Semantics", () => {
  let service: MockA2AFormService;
  let deps: AgentWorkerDeps;
  let server: Server;
  let baseUrl: string;
  let client: A2AClient;

  beforeEach(async () => {
    service = new MockA2AFormService();
    service.registerGrant({
      token: "tok_a2a_linxia",
      grantId: "grant_a2a_1",
      tenantId: "tenant_qingyu",
      principalId: "user_linxia",
      clientId: "independent-a2a-client",
      scopes: ["form.read", "case.read", "case.write", "attachment.write", "case.check", "confirmation.request"],
      allowedFormSlugs: ["relocation", "relocation-webonly"],
      revoked: false,
    });

    deps = {
      domains: service,
      auth: service,
      cases: service,
      a2aServer: new A2AFormProtocolServer({ domains: service, auth: service, cases: service }),
    };

    const started = await startLocalA2AServer(deps);
    server = started.server;
    baseUrl = started.baseUrl;
    client = new A2AClient({
      baseUrl,
      accessToken: "tok_a2a_linxia",
      tenantOriginHeader: ORIGIN,
      locale: "zh-CN",
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("Agent Card publishes only generic skills form.prepare and form.status without private form enumeration", async () => {
    const res = await client.fetchAgentCard();
    assert.equal(res.status, 200);
    assert.equal(res.card?.protocolVersion, "1.0.1");
    assert.deepEqual(
      res.card?.skills.map((s) => s.id),
      ["form.prepare", "form.status"],
    );
    const serialized = JSON.stringify(res.card);
    assert.ok(!serialized.includes("relocation-private"));
    assert.ok(!serialized.includes("relocation"));
  });

  it("AF-010 + AF-039: INPUT_REQUIRED -> same-task supplement -> AUTH_REQUIRED -> T1 COMPLETED -> immutable T1 -> correction T2 with 2nd receipt", async () => {
    const pdfBase64 = Buffer.from("%PDF-1.4 mock").toString("base64");

    // Step 1 (AF-010): prepare_form with fields + leasePages, missing signedProof
    const step1 = await client.sendMessage({
      payload: {
        profile: "a2a-form/0.1",
        action: "prepare_form",
        formUrl: FORM_URL,
        locale: "zh-CN",
        fields: {
          renterName: "林夏",
          address: "青屿市松月路18号302室",
          leaseStart: "2026-06-01",
          leaseEnd: "2027-05-31",
          leaseNo: "ZL-2846",
        },
        attachment: {
          key: "leasePages",
          fileName: "lease-ZL-2846.pdf",
          mediaType: "application/pdf",
          contentBase64: pdfBase64,
        },
      },
    });
    assert.equal(step1.status, 200);
    const t1 = step1.body.result!.task;
    assert.equal(t1.status.state, "TASK_STATE_INPUT_REQUIRED");
    const data1 = (t1.status.message!.parts[0] as A2ADataPart).data as {
      caseId: string;
      precheck: { passed: boolean; issues: { key: string; code: string }[] };
    };
    assert.equal(data1.precheck.passed, false);
    assert.equal(data1.precheck.issues[0]?.key, "signedProof");
    const caseId = data1.caseId;
    const contextId = t1.contextId;

    // Step 2: Supplement signedProof in the SAME task T1
    const step2 = await client.sendMessage({
      contextId,
      taskId: t1.id,
      payload: {
        profile: "a2a-form/0.1",
        action: "prepare_form",
        formUrl: FORM_URL,
        caseId,
        locale: "zh-CN",
        attachment: {
          key: "signedProof",
          fileName: "proof-ZL-2846.pdf",
          mediaType: "application/pdf",
          contentBase64: pdfBase64,
        },
      },
    });
    assert.equal(step2.status, 200);
    assert.equal(step2.body.result!.task.id, t1.id);
    const data2 = (step2.body.result!.task.status.message!.parts[0] as A2ADataPart).data as {
      version: number;
      precheck: { passed: boolean; precheckId: string };
    };
    assert.equal(data2.precheck.passed, true);

    // Step 3: Request confirmation -> TASK_STATE_AUTH_REQUIRED (no auto-submit)
    const step3 = await client.sendMessage({
      contextId,
      taskId: t1.id,
      payload: {
        profile: "a2a-form/0.1",
        action: "request_confirmation",
        caseId,
        version: data2.version,
        precheckId: data2.precheck.precheckId,
      },
    });
    assert.equal(step3.status, 200);
    assert.equal(step3.body.result!.task.status.state, "TASK_STATE_AUTH_REQUIRED");
    const authData1 = (step3.body.result!.task.status.message!.parts[0] as A2ADataPart).data as {
      confirmationUrl: string;
      version: number;
    };

    // Applicant confirms in browser
    const confId1 = authData1.confirmationUrl.split("/").pop()!;
    service.approveAndSubmitAsBrowser({
      sessionType: "browser",
      principalId: "user_linxia",
      confirmationId: confId1,
      version: authData1.version,
      approved: true,
    });

    // Polling tasks/get reconciles T1 -> TASK_STATE_COMPLETED with 1st receipt
    const poll1 = await client.getTask(t1.id);
    assert.equal(poll1.body.result!.task.status.state, "TASK_STATE_COMPLETED");
    const done1 = (poll1.body.result!.task.status.message!.parts[0] as A2ADataPart).data as {
      caseId: string;
      receiptId: string;
      status: string;
    };
    assert.equal(done1.caseId, caseId);
    assert.equal(done1.status, "SUBMITTED");
    const receipt1 = done1.receiptId;
    assert.ok(receipt1);

    // --- AF-039: Staff requests correction on signedProof after T1 is terminal ---
    service.requestCorrectionAsStaff(caseId, ["signedProof"], "证明末页模糊，请仅替换清晰的签署证明。");

    // Attempting to revive terminal task T1 MUST be rejected!
    const reviveAttempt = await client.sendMessage({
      contextId,
      taskId: t1.id,
      payload: {
        profile: "a2a-form/0.1",
        action: "prepare_form",
        caseId,
        attachment: {
          key: "signedProof",
          fileName: "proof-ZL-2846-clear.pdf",
          mediaType: "application/pdf",
          contentBase64: pdfBase64,
        },
      },
    });
    assert.equal(reviveAttempt.status, 409);
    assert.equal(reviveAttempt.body.error?.data?.code, "TASK_TERMINAL_IMMUTABLE");

    // Start NEW task T2 on SAME contextId + caseId, omitting old taskId
    const t2Start = await client.sendMessage({
      contextId,
      payload: {
        profile: "a2a-form/0.1",
        action: "prepare_form",
        caseId,
        locale: "zh-CN",
        attachment: {
          key: "signedProof",
          fileName: "proof-ZL-2846-clear.pdf",
          mediaType: "application/pdf",
          contentBase64: pdfBase64,
        },
      },
    });
    assert.equal(t2Start.status, 200);
    const t2 = t2Start.body.result!.task;
    assert.notEqual(t2.id, t1.id);
    assert.equal(t2.contextId, contextId);
    const t2Data = (t2.status.message!.parts[0] as A2ADataPart).data as {
      version: number;
      precheck: { passed: boolean; precheckId: string };
    };
    assert.equal(t2Data.precheck.passed, true);

    // Request confirmation on T2
    const t2Confirm = await client.sendMessage({
      contextId,
      taskId: t2.id,
      payload: {
        profile: "a2a-form/0.1",
        action: "request_confirmation",
        caseId,
        version: t2Data.version,
        precheckId: t2Data.precheck.precheckId,
      },
    });
    assert.equal(t2Confirm.body.result!.task.status.state, "TASK_STATE_AUTH_REQUIRED");
    const authData2 = (t2Confirm.body.result!.task.status.message!.parts[0] as A2ADataPart).data as {
      confirmationUrl: string;
      version: number;
    };

    // Applicant confirms 2nd submission in browser
    const confId2 = authData2.confirmationUrl.split("/").pop()!;
    service.approveAndSubmitAsBrowser({
      sessionType: "browser",
      principalId: "user_linxia",
      confirmationId: confId2,
      version: authData2.version,
      approved: true,
    });

    // Poll T2 -> COMPLETED with 2nd independent receiptId on SAME caseId
    const poll2 = await client.getTask(t2.id);
    assert.equal(poll2.body.result!.task.status.state, "TASK_STATE_COMPLETED");
    const done2 = (poll2.body.result!.task.status.message!.parts[0] as A2ADataPart).data as {
      caseId: string;
      receiptId: string;
      status: string;
    };
    assert.equal(done2.caseId, caseId);
    assert.notEqual(done2.receiptId, receipt1);

    // Verify T1 remained permanently COMPLETED and case has 2 receipts, 0 duplicate cases
    const pollT1Again = await client.getTask(t1.id);
    assert.equal(pollT1Again.body.result!.task.status.state, "TASK_STATE_COMPLETED");

    const statusQuery = await client.sendMessage({
      payload: { profile: "a2a-form/0.1", action: "get_case", caseId },
    });
    const statusData = (statusQuery.body.result!.task.status.message!.parts[0] as A2ADataPart).data as {
      readOnly: boolean;
      submitted: boolean;
      case: { caseId: string; receipts: { receiptId: string }[] };
    };
    assert.equal(statusData.readOnly, true);
    assert.equal(statusData.submitted, false);
    assert.equal(statusData.case.receipts.length, 2);
  });

  it("Security: rejects credentials in messages, rejects approveAndSubmit, enforces webOnly & channel toggle, cancel does not withdraw case", async () => {
    // Reject credentials in message payload
    const credAttempt = await client.sendMessage({
      payload: { profile: "a2a-form/0.1", action: "get_form", formUrl: FORM_URL, access_token: "leaked" },
    });
    assert.equal(credAttempt.status, 400);
    assert.equal(credAttempt.body.error?.data?.code, "CREDENTIALS_IN_MESSAGE_FORBIDDEN");

    // Reject approveAndSubmit via A2A
    const approveAttempt = await client.sendMessage({
      payload: { profile: "a2a-form/0.1", action: "approveAndSubmit", caseId: "c_017" },
    });
    assert.equal(approveAttempt.status, 403);
    assert.equal(approveAttempt.body.error?.data?.code, "AGENT_CONFIRMATION_FORBIDDEN");

    // AF-012: webOnly field rejected in A2A
    const webOnlyAttempt = await client.sendMessage({
      payload: {
        profile: "a2a-form/0.1",
        action: "prepare_form",
        formUrl: WEBONLY_FORM_URL,
        fields: { identityCheck: "NOPE" },
      },
    });
    assert.equal(webOnlyAttempt.status, 403);
    assert.equal(webOnlyAttempt.body.error?.data?.code, "FIELD_NOT_ALLOWED");

    // Cancel task stops only agent execution; underlying case still exists
    const draftTaskRes = await client.sendMessage({
      payload: {
        profile: "a2a-form/0.1",
        action: "prepare_form",
        formUrl: FORM_URL,
        fields: { renterName: "林夏" },
      },
    });
    const draftTask = draftTaskRes.body.result!.task;
    const caseId = ((draftTask.status.message!.parts[0] as A2ADataPart).data as { caseId: string }).caseId;

    const canceled = await client.cancelTask(draftTask.id);
    assert.equal(canceled.body.result!.task.status.state, "TASK_STATE_CANCELED");

    const stillThere = await client.sendMessage({
      payload: { profile: "a2a-form/0.1", action: "get_case", caseId },
    });
    assert.equal(stillThere.status, 200);
    assert.equal(((stillThere.body.result!.task.status.message!.parts[0] as A2ADataPart).data as { case: { status: string } }).case.status, "DRAFT");

    // AF-041: Disabling A2A immediately blocks Agent Card and /a2a
    service.setTenantFlags(ORIGIN, { a2aEnabled: false });
    const cardDisabled = await client.fetchAgentCard();
    assert.equal(cardDisabled.status, 404);
    const rpcDisabled = await client.getTask(draftTask.id);
    assert.equal(rpcDisabled.status, 403);
  });
});
