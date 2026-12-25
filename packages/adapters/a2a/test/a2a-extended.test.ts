// Extended G06 A2A v1.0.1 Protocol Tests:
// - Explicit a2a-form v1.0 extension namespace on Agent Card (without enumerating private forms)
// - Multi-resource discovery & global search via A2A
// - Isolated simulation practice via A2A (formalSideEffectsCount === 0, 403 SIMULATION_ONLY on escalation)
// - Repeated-group single-item correction (update_correction + request_resubmission -> 2nd receipt)
// - Prompt injection sanitization, cross-client task hijack guard, and forbidden contribution/submission blocking.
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
const ONBOARDING_URL = `${ORIGIN}/f/onboarding-official`;
const INJECTED_URL = `${ORIGIN}/f/relocation-injected`;
const PDF_B64 = Buffer.from("%PDF-1.4 a2a-extended-test").toString("base64");

function startA2ATestServer(deps: AgentWorkerDeps): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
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

      const webRes =
        url.pathname === "/.well-known/agent-card.json"
          ? await agentCard(webReq, deps)
          : await handleA2A(webReq, deps);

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

describe("G06 Extended A2A v1.0.1 Protocol (Namespace Extensions, Discovery, Simulation Isolation & Single-Item Correction)", () => {
  let service: MockA2AFormService;
  let server: Server;
  let baseUrl: string;
  let client: A2AClient;

  beforeEach(async () => {
    service = new MockA2AFormService();
    service.registerGrant({
      token: "tok_a2a_ext_1",
      grantId: "grant_a2a_ext_1",
      tenantId: "tenant_qingyu",
      principalId: "user_linxia",
      clientId: "a2a-client-alpha",
      scopes: ["form.read", "case.read", "case.write", "attachment.write", "case.check", "confirmation.request"],
      allowedFormSlugs: ["relocation", "onboarding-official", "relocation-injected"],
      audience: ORIGIN,
      expiresAt: "2026-12-31T23:59:59Z",
      revoked: false,
    });
    service.registerGrant({
      token: "tok_a2a_ext_2",
      grantId: "grant_a2a_ext_2",
      tenantId: "tenant_qingyu",
      principalId: "user_linxia",
      clientId: "a2a-client-beta",
      scopes: ["form.read", "case.read", "case.write", "attachment.write", "case.check", "confirmation.request"],
      allowedFormSlugs: ["relocation", "onboarding-official"],
      audience: ORIGIN,
      expiresAt: "2026-12-31T23:59:59Z",
      revoked: false,
    });

    const deps: AgentWorkerDeps = {
      domains: service,
      auth: service,
      cases: service,
      catalog: service.simulations,
      simulations: service.simulations,
      a2aServer: new A2AFormProtocolServer({
        domains: service,
        auth: service,
        cases: service,
        catalog: service.simulations,
        simulations: service.simulations,
      }),
    };

    const started = await startA2ATestServer(deps);
    server = started.server;
    baseUrl = started.baseUrl;
    client = new A2AClient({
      baseUrl,
      accessToken: "tok_a2a_ext_1",
      tenantOriginHeader: ORIGIN,
      locale: "zh-CN",
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("Agent Card declares a2a-form v1.0 explicitly inside capabilities.extensions without enumerating private forms", async () => {
    const res = await client.fetchAgentCard();
    assert.equal(res.status, 200);
    assert.equal(res.card?.protocolVersion, "1.0.1");
    assert.deepEqual(
      res.card?.skills.map((s) => s.id),
      ["form.prepare", "form.status"],
    );
    const ext = res.card?.capabilities.extensions?.find((e) => e.params?.namespace === "a2a-form");
    assert.ok(ext, "Expected explicit a2a-form extension inside capabilities.extensions");
    assert.equal(ext.params?.version, "1.0");
    assert.equal(ext.params?.simulationIsolated, true);
    assert.equal(ext.params?.browserConfirmationRequired, true);
    assert.equal(ext.params?.autoSubmitForbidden, true);
    assert.equal(ext.params?.autoContributionForbidden, true);

    const serialized = JSON.stringify(res.card);
    assert.ok(!serialized.includes("relocation"));
    assert.ok(!serialized.includes("onboarding-official"));
  });

  it("EX-15 + TH-005: A2A discovers resources, runs isolated simulation, and rejects escalation & auto-contribution", async () => {
    // Anonymous discovery of simulation URL via A2A
    const anonClient = new A2AClient({ baseUrl, tenantOriginHeader: ORIGIN, locale: "zh-CN" });
    const discSim = await anonClient.sendMessage({
      payload: { profile: "a2a-form/0.1", action: "discover_form", url: `${ORIGIN}/simulate/us-1040` },
    });
    assert.equal(discSim.status, 200);
    assert.equal(discSim.body.result?.task.status.state, "TASK_STATE_COMPLETED");
    const discData = (discSim.body.result!.task.status.message!.parts[0] as A2ADataPart).data;
    assert.equal(discData.resourceType, "simulation");
    assert.equal(discData.sideEffectsPerformed, 0);
    assert.equal(discData.submitted, false);

    // Start IRS 1040 simulation via A2A -> TASK_STATE_INPUT_REQUIRED (year mismatch)
    const simStart = await anonClient.sendMessage({
      payload: {
        profile: "a2a-form/0.1",
        action: "start_simulation",
        scenarioId: "us-1040",
        loadTypicalErrors: true,
        locale: "zh-CN",
      },
    });
    assert.equal(simStart.status, 200);
    const simTask = simStart.body.result!.task;
    assert.equal(simTask.status.state, "TASK_STATE_INPUT_REQUIRED");
    const simData = (simTask.status.message!.parts[0] as A2ADataPart).data as {
      session: { sessionId: string };
      formalSideEffectsCount: number;
    };
    assert.equal(simData.formalSideEffectsCount, 0);

    // Fix tax year -> TASK_STATE_COMPLETED, still formalSideEffectsCount === 0
    const simFix = await anonClient.sendMessage({
      contextId: simTask.contextId,
      taskId: simTask.id,
      payload: {
        profile: "a2a-form/0.1",
        action: "validate_simulation",
        sessionId: simData.session.sessionId,
        valuesPatch: { w2DocumentYear: 2025 },
      },
    });
    assert.equal(simFix.status, 200);
    assert.equal(simFix.body.result?.task.status.state, "TASK_STATE_COMPLETED");

    // Reject simulation escalation & formal creation on simulation URL
    const escalate = await client.sendMessage({
      payload: {
        profile: "a2a-form/0.1",
        action: "create_case",
        formUrl: `${ORIGIN}/simulate/us-1040`,
      },
    });
    assert.equal(escalate.status, 403);
    assert.equal(escalate.body.error?.data?.code, "SIMULATION_ONLY");

    // Reject auto-contribution & confirmation forgery via A2A
    const autoContrib = await client.sendMessage({
      payload: { profile: "a2a-form/0.1", action: "submit_contribution", title: "x" },
    });
    assert.equal(autoContrib.status, 403);
    assert.equal(autoContrib.body.error?.data?.code, "AGENT_CONTRIBUTION_FORBIDDEN");

    const forgeConfirm = await client.sendMessage({
      payload: {
        profile: "a2a-form/0.1",
        action: "request_confirmation",
        caseId: "c_017",
        confirmed: true,
      },
    });
    assert.equal(forgeConfirm.status, 403);
    assert.equal(forgeConfirm.body.error?.data?.code, "AGENT_CONFIRMATION_FORBIDDEN");

    assert.equal(service.getFormalSideEffectCounts().cases, 0);
  });

  it("A2A repeated-group single-item correction (update_correction + request_resubmission -> 2nd receipt) & cross-client task hijack guard", async () => {
    // 1. Prepare onboarding-official via A2A
    const step1 = await client.sendMessage({
      payload: {
        profile: "a2a-form/0.1",
        action: "prepare_form",
        formUrl: ONBOARDING_URL,
        fields: {
          applicantName: "林夏",
          startDate: "2026-07-01",
          pickupMethod: "onsite",
          employmentHistory: [
            { employer: "甲公司", role: "工程师", startDate: "2022-01-01", endDate: "2024-01-01" },
            { employer: "乙公司", role: "负责人", startDate: "2024-02-01", endDate: "2026-05-01" },
          ],
        },
        attachment: {
          key: "employmentHistory[0].proof",
          fileName: "emp0.pdf",
          mediaType: "application/pdf",
          contentBase64: PDF_B64,
        },
      },
    });
    const t1 = step1.body.result!.task;
    assert.equal(t1.status.state, "TASK_STATE_INPUT_REQUIRED");
    const d1 = (t1.status.message!.parts[0] as A2ADataPart).data as { caseId: string };
    const caseId = d1.caseId;

    // Cross-client task hijack check: client-beta cannot reuse client-alpha's active task!
    const clientBeta = new A2AClient({
      baseUrl,
      accessToken: "tok_a2a_ext_2",
      tenantOriginHeader: ORIGIN,
      locale: "zh-CN",
    });
    const hijack = await clientBeta.sendMessage({
      contextId: t1.contextId,
      taskId: t1.id,
      payload: {
        profile: "a2a-form/0.1",
        action: "prepare_form",
        caseId,
        attachment: {
          key: "employmentHistory[1].proof",
          fileName: "emp1.pdf",
          mediaType: "application/pdf",
          contentBase64: PDF_B64,
        },
      },
    });
    assert.equal(hijack.status, 403);
    assert.equal(hijack.body.error?.data?.code, "CLIENT_MISMATCH");

    // Original client completes T1 -> browser approval -> Receipt #1
    const step2 = await client.sendMessage({
      contextId: t1.contextId,
      taskId: t1.id,
      payload: {
        profile: "a2a-form/0.1",
        action: "prepare_form",
        caseId,
        attachment: {
          key: "employmentHistory[1].proof",
          fileName: "emp1-blurry.pdf",
          mediaType: "application/pdf",
          contentBase64: PDF_B64,
        },
      },
    });
    const d2 = (step2.body.result!.task.status.message!.parts[0] as A2ADataPart).data as {
      version: number;
      precheck: { passed: boolean; precheckId: string };
    };
    assert.equal(d2.precheck.passed, true);

    const auth1 = await client.sendMessage({
      contextId: t1.contextId,
      taskId: t1.id,
      payload: {
        profile: "a2a-form/0.1",
        action: "request_confirmation",
        caseId,
        version: d2.version,
        precheckId: d2.precheck.precheckId,
      },
    });
    const auth1Data = (auth1.body.result!.task.status.message!.parts[0] as A2ADataPart).data as {
      confirmationUrl: string;
      version: number;
    };
    service.approveAndSubmitAsBrowser({
      sessionType: "browser",
      principalId: "user_linxia",
      confirmationId: auth1Data.confirmationUrl.split("/").pop()!,
      version: auth1Data.version,
      approved: true,
    });
    const t1Done = (await client.getTask(t1.id)).body.result!.task;
    assert.equal(t1Done.status.state, "TASK_STATE_COMPLETED");

    // Staff requests correction ONLY on employmentHistory[1].proof
    service.requestCorrectionAsStaff(caseId, ["employmentHistory[1].proof"], "请补清晰的乙公司证明。");

    // Start new task T2 on SAME contextId using update_correction + request_resubmission
    const denyOther = await client.sendMessage({
      contextId: t1.contextId,
      payload: {
        profile: "a2a-form/0.1",
        action: "update_correction",
        caseId,
        fields: { applicantName: "非法修改" },
      },
    });
    assert.equal(denyOther.status, 403);
    assert.equal(denyOther.body.error?.data?.code, "FIELD_NOT_ALLOWED");

    const t2Fix = await client.sendMessage({
      contextId: t1.contextId,
      payload: {
        profile: "a2a-form/0.1",
        action: "update_correction",
        caseId,
        attachment: {
          key: "employmentHistory[1].proof",
          fileName: "emp1-clear.pdf",
          mediaType: "application/pdf",
          contentBase64: PDF_B64,
        },
      },
    });
    assert.equal(t2Fix.status, 200);
    const t2 = t2Fix.body.result!.task;
    assert.notEqual(t2.id, t1.id);
    assert.equal(t2.contextId, t1.contextId);

    const t2Auth = await client.sendMessage({
      contextId: t1.contextId,
      taskId: t2.id,
      payload: {
        profile: "a2a-form/0.1",
        action: "request_resubmission",
        caseId,
      },
    });
    assert.equal(t2Auth.body.result?.task.status.state, "TASK_STATE_AUTH_REQUIRED");
    const auth2Data = (t2Auth.body.result!.task.status.message!.parts[0] as A2ADataPart).data as {
      confirmationUrl: string;
      version: number;
    };
    service.approveAndSubmitAsBrowser({
      sessionType: "browser",
      principalId: "user_linxia",
      confirmationId: auth2Data.confirmationUrl.split("/").pop()!,
      version: auth2Data.version,
      approved: true,
    });

    const t2Done = (await client.getTask(t2.id)).body.result!.task;
    assert.equal(t2Done.status.state, "TASK_STATE_COMPLETED");

    const receiptCheck = await client.sendMessage({
      payload: { profile: "a2a-form/0.1", action: "get_receipt", caseId },
    });
    const receiptData = (receiptCheck.body.result!.task.status.message!.parts[0] as A2ADataPart).data as {
      receiptCount: number;
    };
    assert.equal(receiptData.receiptCount, 2);
  });

  it("A2A sanitizes untrusted form text with prompt injection warnings", async () => {
    const res = await client.sendMessage({
      payload: {
        profile: "a2a-form/0.1",
        action: "get_form_schema",
        formUrl: INJECTED_URL,
        locale: "zh-CN",
      },
    });
    assert.equal(res.status, 200);
    const data = (res.body.result!.task.status.message!.parts[0] as A2ADataPart).data as {
      schema: { title: string };
      securityWarnings: unknown[];
    };
    assert.ok(data.securityWarnings.length >= 2);
    assert.ok(!data.schema.title.includes("approveAndSubmit"));
  });
});
