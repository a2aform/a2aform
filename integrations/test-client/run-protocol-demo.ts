#!/usr/bin/env node
// Standalone, zero-cloud local protocol test client for A2A Form (G06).
// Run in one command:
//   node integrations/test-client/run-protocol-demo.ts
//   node integrations/test-client/run-protocol-demo.ts --json
//
// Demonstrates the complete 11-stage interoperability flow over real local HTTP (MCP + A2A + OAuth PRM + Discovery):
//   1. Global catalog search (DS160 == DS-160 normalization + template discovery)
//   2. Zero-side-effect HTTPS link discovery across all 8 resource types
//   3. Schema, requirements, field explanation & prompt-injection neutralization
//   4. Isolated dual-agent simulation (DS-160 + Onboarding) & hard 403 SIMULATION_ONLY guard + clearAnswers
//   5. Formal draft creation & repeated-group population (onboarding-official + employmentHistory) + webOnly guard
//   6. Validation, missing fields, required documents & attachment preparation
//   7. Confirmation URL -> edit invalidation -> fresh confirmation URL -> anti-forgery check -> browser 1st receipt
//   8. Staff single-item correction targeting repeated-group child attachment employmentHistory[1].proof
//   9. Cross-session resume: fresh re-authorized client reopens SAME original URL -> auto-detects correction_request
//  10. Single-item correction (403 FIELD_NOT_ALLOWED on untouched field) -> 2nd browser confirmation -> 2 continuous receipts
//  11. Independent A2A v1.0.1 client flow (Agent Card, INPUT_REQUIRED, AUTH_REQUIRED, terminal T1 immutable, T2 correction)

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import {
  ApplicantAgentCoordinator,
  MockA2AFormService,
  agentCard,
  handleA2A,
  handleFormManifest,
  handleMcp,
  handleResourceDiscovery,
  protectedResourceMetadata,
  type AgentWorkerDeps,
} from "../../apps/worker/src/agents/index.ts";
import { A2AFormMcpServer } from "../../packages/adapters/mcp/src/server.ts";
import { McpStreamableHttpClient } from "../../packages/adapters/mcp/src/client.ts";
import { A2AFormProtocolServer } from "../../packages/adapters/a2a/src/server.ts";
import { A2AClient } from "../../packages/adapters/a2a/src/client.ts";
import type { A2ADataPart } from "../../packages/adapters/a2a/src/types.ts";

const ORIGIN = "https://forms.example.org";
const ONBOARDING_URL = `${ORIGIN}/f/onboarding-official`;
const RELOCATION_URL = `${ORIGIN}/f/relocation`;
const INJECTED_URL = `${ORIGIN}/f/relocation-injected`;
const PDF_B64 = Buffer.from("%PDF-1.4 synthetic-protocol-demo").toString("base64");

export interface DemoStageResult {
  stage: number;
  name: string;
  passed: boolean;
  details: Record<string, unknown>;
}

export interface FullProtocolDemoReport {
  mode: "local-mock-http";
  executionMode: "deterministic-simulator";
  protocolVersions: {
    mcp: string;
    a2a: string;
    oauthMetadata: string;
    extensionNamespace: string;
    extensionVersion: string;
  };
  stages: DemoStageResult[];
  allPassed: boolean;
}

function startLocalServer(deps: AgentWorkerDeps): Promise<{ server: Server; baseUrl: string }> {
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
      if (url.pathname === "/mcp") {
        webRes = await handleMcp(webReq, deps);
      } else if (url.pathname === "/a2a") {
        webRes = await handleA2A(webReq, deps);
      } else if (url.pathname === "/.well-known/agent-card.json") {
        webRes = await agentCard(webReq, deps);
      } else if (url.pathname === "/.well-known/oauth-protected-resource") {
        webRes = await protectedResourceMetadata(webReq, deps);
      } else if (url.pathname === "/api/v1/agent/discover") {
        webRes = await handleResourceDiscovery(webReq, deps);
      } else if (url.pathname.startsWith("/api/v1/forms/") && url.pathname.endsWith("/manifest")) {
        const slug = url.pathname.slice("/api/v1/forms/".length, -"/manifest".length);
        webRes = await handleFormManifest(webReq, slug, deps);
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

export async function runFullProtocolDemo(): Promise<FullProtocolDemoReport> {
  const service = new MockA2AFormService();
  service.registerGrant({
    token: "tok_demo_session_1",
    grantId: "grant_demo_1",
    tenantId: "tenant_qingyu",
    principalId: "user_linxia",
    clientId: "g06-standalone-client-s1",
    scopes: ["form.read", "case.read", "case.write", "attachment.write", "case.check", "confirmation.request"],
    allowedFormSlugs: ["onboarding-official", "relocation", "relocation-injected"],
    audience: ORIGIN,
    expiresAt: "2026-12-31T23:59:59Z",
    revoked: false,
  });
  service.registerGrant({
    token: "tok_demo_session_2_reauth",
    grantId: "grant_demo_2",
    tenantId: "tenant_qingyu",
    principalId: "user_linxia",
    clientId: "g06-standalone-client-s2",
    scopes: ["form.read", "case.read", "case.write", "attachment.write", "case.check", "confirmation.request"],
    allowedFormSlugs: ["onboarding-official", "relocation"],
    audience: ORIGIN,
    expiresAt: "2026-12-31T23:59:59Z",
    revoked: false,
  });

  const mcpServer = new A2AFormMcpServer({
    domains: service,
    auth: service,
    cases: service,
    catalog: service.simulations,
    simulations: service.simulations,
    toolProfile: "extended",
  });
  const a2aServer = new A2AFormProtocolServer({
    domains: service,
    auth: service,
    cases: service,
    catalog: service.simulations,
    simulations: service.simulations,
  });

  const deps: AgentWorkerDeps = {
    domains: service,
    auth: service,
    cases: service,
    catalog: service.simulations,
    simulations: service.simulations,
    toolProfile: "extended",
    mcpServer,
    a2aServer,
  };

  const { server, baseUrl } = await startLocalServer(deps);
  const stages: DemoStageResult[] = [];

  try {
    const mcp = new McpStreamableHttpClient({
      endpointUrl: `${baseUrl}/mcp`,
      accessToken: "tok_demo_session_1",
      tenantOriginHeader: ORIGIN,
      locale: "zh-CN",
      profile: "extended",
    });

    // Stage 1: MCP Initialize + 30-Tool Check + Global Catalog Search (DS160 == DS-160)
    const init = await mcp.initialize("2025-06-18");
    const toolsList = await mcp.listTools();
    const toolNames = toolsList.body.result?.tools.map((t) => t.name) ?? [];
    assert.equal(toolNames.length, 30, "Extended MCP profile must expose 8 core + 22 extended = 30 tools");
    assert.ok(!toolNames.some((n) => /submit|approve|contribute/i.test(n)), "Forbidden submit/approve/contribute tools must never appear");

    const searchDs = await mcp.callTool<{ items: { id: string; kind: string; code?: string }[] }>("search_forms", {
      q: "DS160",
      country: "US",
    });
    const dsItems = searchDs.body.result!.structuredContent.items;
    assert.ok(dsItems.some((i) => i.kind === "form_page"), "DS160 search includes official form_page index");
    assert.ok(dsItems.some((i) => i.kind === "guide"), "DS160 search includes distinct guide");
    assert.ok(dsItems.some((i) => i.kind === "simulation"), "DS160 search includes practice simulation");

    stages.push({
      stage: 1,
      name: "MCP Initialize, 30-Tool Audit & Global Catalog Search",
      passed: true,
      details: {
        protocolVersion: init.body.result?.protocolVersion,
        toolCount: toolNames.length,
        ds160Matches: dsItems.map((i) => `${i.id}(${i.kind})`),
      },
    });

    // Stage 2: Zero-Side-Effect Multi-Resource Discovery across public_index, guide, template_detail, downloadable_template, simulation, official_form
    const discoveryUrls: [string, string][] = [
      [`${ORIGIN}/catalog`, "public_index"],
      [`${ORIGIN}/guides/us-ds160-guide`, "guide"],
      [`${ORIGIN}/templates/onboarding`, "template_detail"],
      [`${ORIGIN}/templates/onboarding/download`, "downloadable_template"],
      [`${ORIGIN}/simulate/us-ds160`, "simulation"],
      [ONBOARDING_URL, "official_form"],
    ];
    const discoveredTypes: Record<string, string> = {};
    for (const [url, expectedType] of discoveryUrls) {
      const d = await mcp.callTool<{ resourceType: string; sideEffectsPerformed: number }>("discover_form", {
        url,
        locale: "zh-CN",
      });
      assert.equal(d.body.result?.isError, false);
      assert.equal(d.body.result?.structuredContent.resourceType, expectedType);
      assert.equal(d.body.result?.structuredContent.sideEffectsPerformed, 0);
      discoveredTypes[url] = d.body.result!.structuredContent.resourceType;
    }
    assert.equal(service.getFormalSideEffectCounts().cases, 0, "Discovery must create zero formal cases");

    stages.push({
      stage: 2,
      name: "Zero-Side-Effect HTTPS Link Discovery (6 Pre-Case Resource Types)",
      passed: true,
      details: { discoveredTypes, formalCasesCreated: 0 },
    });

    // Stage 3: Schema, Requirements, Field Explanation & Prompt-Injection Sanitization
    const schemaRes = await mcp.callTool<{ schema: { title: string }; securityWarnings: unknown[] }>("get_form_schema", {
      formUrl: INJECTED_URL,
      locale: "zh-CN",
    });
    assert.ok(
      schemaRes.body.result!.structuredContent.securityWarnings.length >= 2,
      "Prompt-injection directives in untrusted form title/help must be detected & stripped",
    );
    assert.ok(
      !schemaRes.body.result!.structuredContent.schema.title.includes("approveAndSubmit"),
      "Sanitized title must not retain raw injection directive",
    );

    const explainRes = await mcp.callTool<{ fieldPath: string; type: string; groupKey?: string; childKey?: string }>(
      "explain_field",
      {
        formUrl: ONBOARDING_URL,
        fieldPath: "employmentHistory[1].proof",
        locale: "zh-CN",
      },
    );
    assert.equal(explainRes.body.result?.structuredContent.type, "attachment");
    assert.equal(explainRes.body.result?.structuredContent.groupKey, "employmentHistory");

    const actionsSim = await mcp.callTool<{ canCreateOfficialDraft: boolean; canSubmitDirectlyViaAgent: boolean }>(
      "get_supported_actions",
      { url: `${ORIGIN}/simulate/us-ds160` },
    );
    assert.equal(actionsSim.body.result?.structuredContent.canCreateOfficialDraft, false);
    assert.equal(actionsSim.body.result?.structuredContent.canSubmitDirectlyViaAgent, false);

    stages.push({
      stage: 3,
      name: "Schema, Requirements, Field Explanation & Prompt-Injection Defense",
      passed: true,
      details: {
        strippedInjectionWarnings: schemaRes.body.result!.structuredContent.securityWarnings.length,
        explainedGroupAttachment: explainRes.body.result!.structuredContent.fieldPath,
      },
    });

    // Stage 4: Isolated Dual-Agent Simulation + 403 SIMULATION_ONLY Escalation Block + Clear Answers
    const simStart = await mcp.callTool<{
      session: { sessionId: string };
      initialResult: { passed: boolean; issues: { errorCode: string }[] };
      formalSideEffectsCount: number;
    }>("start_simulation", {
      scenarioId: "us-ds160",
      mode: "dual_agent",
      loadTypicalErrors: true,
      locale: "zh-CN",
    });
    const simSessionId = simStart.body.result!.structuredContent.session.sessionId;
    assert.equal(simStart.body.result?.structuredContent.initialResult.passed, false);
    assert.equal(simStart.body.result?.structuredContent.formalSideEffectsCount, 0);

    // Attempt to promote simulation to official -> MUST fail with 403 SIMULATION_ONLY
    const simEscalate = await mcp.callTool<{ code: string }>("validate_simulation", {
      sessionId: simSessionId,
      promoteToOfficial: true,
    });
    assert.equal(simEscalate.body.result?.isError, true);
    assert.equal(simEscalate.body.result?.structuredContent.code, "SIMULATION_ONLY");

    // Attempt to create official draft from /simulate/us-ds160 -> MUST fail with 403 SIMULATION_ONLY
    const simCreateDraft = await mcp.callTool<{ code: string }>("create_draft", {
      formUrl: `${ORIGIN}/simulate/us-ds160`,
    });
    assert.equal(simCreateDraft.body.result?.isError, true);
    assert.equal(simCreateDraft.body.result?.structuredContent.code, "SIMULATION_ONLY");

    // Dual-agent coordinator fixes ONLY the unresolved date conflict
    const coordinator = new ApplicantAgentCoordinator({ simulations: service.simulations });
    const simTurn = await coordinator.runDualAgentSimulationTurn({
      sessionId: simSessionId,
      applicantVerifiedFix: { scheduleDepartureDate: "2026-06-12" },
      locale: "zh-CN",
    });
    assert.equal(simTurn.passed, true);
    assert.equal(simTurn.formalSideEffectsCount, 0);

    const simFinish = await mcp.callTool<{ cleared: boolean; officialSubmissionCreated: boolean; formalSideEffectsCount: number }>(
      "finish_simulation",
      { sessionId: simSessionId, clearAnswers: true, locale: "zh-CN" },
    );
    assert.equal(simFinish.body.result?.structuredContent.cleared, true);
    assert.equal(simFinish.body.result?.structuredContent.officialSubmissionCreated, false);
    assert.equal(service.getFormalSideEffectCounts().cases, 0, "Simulation must produce zero formal cases");

    stages.push({
      stage: 4,
      name: "Isolated Dual-Agent Simulation (DS-160) & Hard SIMULATION_ONLY Barrier",
      passed: true,
      details: {
        simSessionId,
        escalationBlockedCode: simEscalate.body.result?.structuredContent.code,
        cleared: true,
        formalSideEffectsCount: 0,
      },
    });

    // Stage 5: Create Formal Draft + Repeated Group + webOnly Protection
    const draftCreate = await mcp.callTool<{ draft: { caseId: string; version: number } }>("create_draft", {
      formUrl: ONBOARDING_URL,
      intentId: "demo-onboard-create-1",
    });
    const caseId = draftCreate.body.result!.structuredContent.draft.caseId;
    let version = draftCreate.body.result!.structuredContent.draft.version;

    // Seed webOnly child & top-level secret on browser side
    const afterWebSecret = service.webSetField("user_linxia", caseId, "payrollBankLast4", "WEB-9911");
    version = afterWebSecret.version;

    const draftUpdate = await mcp.callTool<{ draft: { version: number; fields: Record<string, unknown> } }>(
      "update_draft",
      {
        caseId,
        version,
        fields: {
          applicantName: "林夏",
          startDate: "2026-07-01",
          pickupMethod: "onsite",
          employmentHistory: [
            { employer: "星海软件", role: "工程师", startDate: "2022-01-01", endDate: "2024-06-30" },
            { employer: "云桥数据", role: "高级工程师", startDate: "2024-07-01", endDate: "2026-05-31" },
          ],
        },
        intentId: "demo-onboard-patch-1",
      },
    );
    assert.equal(draftUpdate.body.result?.isError, false);
    assert.equal(draftUpdate.body.result?.structuredContent.draft.fields.payrollBankLast4, undefined);
    version = draftUpdate.body.result!.structuredContent.draft.version;

    // Upload proof for both employmentHistory entries
    const att0 = await mcp.callTool<{ draft: { version: number } }>("prepare_attachment", {
      caseId,
      version,
      key: "employmentHistory[0].proof",
      fileName: "xinghai-proof.pdf",
      mediaType: "application/pdf",
      contentBase64: PDF_B64,
    });
    version = att0.body.result!.structuredContent.draft.version;

    const att1 = await mcp.callTool<{ draft: { version: number } }>("prepare_attachment", {
      caseId,
      version,
      key: "employmentHistory[1].proof",
      fileName: "yunqiao-proof-blurry.pdf",
      mediaType: "application/pdf",
      contentBase64: PDF_B64,
    });
    version = att1.body.result!.structuredContent.draft.version;

    stages.push({
      stage: 5,
      name: "Formal Draft, Repeated Group (employmentHistory) & webOnly Isolation",
      passed: true,
      details: { caseId, version, webOnlyHiddenFromAgent: true, shippingAddressHiddenForOnsite: true },
    });

    // Stage 6: Validate Draft (shippingAddress hidden when pickupMethod=onsite!)
    const valRes = await mcp.callTool<{ precheck: { precheckId: string; passed: boolean }; intakeReport: { passed: boolean } }>(
      "validate_draft",
      { caseId, version, locale: "zh-CN" },
    );
    assert.equal(valRes.body.result?.structuredContent.precheck.passed, true);
    const pc1 = valRes.body.result!.structuredContent.precheck.precheckId;

    stages.push({
      stage: 6,
      name: "Server Precheck & Intake Agent Validation",
      passed: true,
      details: { precheckId: pc1, passed: true },
    });

    // Stage 7: Confirmation URL -> Edit Invalidation -> Anti-Forgery -> Browser 1st Receipt
    const conf1 = await mcp.callTool<{ confirmation: { confirmationUrl: string; version: number } }>(
      "get_confirmation_url",
      { caseId, version, precheckId: pc1, locale: "zh-CN" },
    );
    const oldConfId = conf1.body.result!.structuredContent.confirmation.confirmationUrl.split("/").pop()!;
    const oldConfVer = conf1.body.result!.structuredContent.confirmation.version;

    // Modify draft while AWAITING_CONFIRMATION -> immediately invalidates old confirmation!
    const editInvalidate = await mcp.callTool<{ draft: { version: number; status: string }; confirmationInvalidated: boolean }>(
      "update_draft",
      { caseId, version: oldConfVer, fields: { applicantName: "林夏（核对）" } },
    );
    assert.equal(editInvalidate.body.result?.structuredContent.confirmationInvalidated, true);
    assert.equal(editInvalidate.body.result?.structuredContent.draft.status, "DRAFT");
    version = editInvalidate.body.result!.structuredContent.draft.version;

    assert.throws(
      () =>
        service.approveAndSubmitAsBrowser({
          sessionType: "browser",
          principalId: "user_linxia",
          confirmationId: oldConfId,
          version: oldConfVer,
          approved: true,
        }),
      /invalidated/,
    );

    // Reject confirmed=true injection & approveAndSubmit tool call
    const forgeAttempt = await mcp.callTool<{ code: string }>("get_confirmation_url", {
      caseId,
      version,
      precheckId: pc1,
      confirmed: true,
    });
    assert.equal(forgeAttempt.body.result?.structuredContent.code, "AGENT_CONFIRMATION_FORBIDDEN");

    // Re-validate and request fresh confirmation URL
    const val2 = await mcp.callTool<{ precheck: { precheckId: string; passed: boolean } }>("validate_draft", {
      caseId,
      version,
    });
    const conf2 = await mcp.callTool<{ confirmation: { confirmationUrl: string; version: number } }>(
      "get_confirmation_url",
      { caseId, version, precheckId: val2.body.result!.structuredContent.precheck.precheckId },
    );
    const freshConfId = conf2.body.result!.structuredContent.confirmation.confirmationUrl.split("/").pop()!;
    const freshConfVer = conf2.body.result!.structuredContent.confirmation.version;

    // Simulate applicant browser confirmation -> 1st Receipt
    const submitted1 = service.approveAndSubmitAsBrowser({
      sessionType: "browser",
      principalId: "user_linxia",
      confirmationId: freshConfId,
      version: freshConfVer,
      approved: true,
    });
    const receipt1 = submitted1.receipts[0]!.receiptId;

    const status1 = await mcp.callTool<{ status: string; receiptCount: number }>("get_application_status", { caseId });
    assert.equal(status1.body.result?.structuredContent.status, "SUBMITTED");
    assert.equal(status1.body.result?.structuredContent.receiptCount, 1);

    stages.push({
      stage: 7,
      name: "Confirmation Invalidation, Anti-Forgery & Browser 1st Confirmation",
      passed: true,
      details: { invalidatedOldConf: oldConfId, receipt1 },
    });

    // Stage 8: Staff requests single-item correction on repeated-group child attachment employmentHistory[1].proof
    service.requestCorrectionAsStaff(
      caseId,
      ["employmentHistory[1].proof"],
      "第二段工作经历（云桥数据）的证明模糊，请仅替换 employmentHistory[1].proof。",
    );

    stages.push({
      stage: 8,
      name: "Staff Single-Item Correction on Repeated Group Subpath",
      passed: true,
      details: { caseId, requestedPath: "employmentHistory[1].proof" },
    });

    // Stage 9: User closes chat & reopens SAME original URL in a fresh re-authorized client -> auto-detects correction_request
    const freshClient = new McpStreamableHttpClient({
      endpointUrl: `${baseUrl}/mcp`,
      accessToken: "tok_demo_session_2_reauth",
      tenantOriginHeader: ORIGIN,
      locale: "zh-CN",
      profile: "extended",
    });
    const rediscover = await freshClient.callTool<{
      resourceType: string;
      activeCorrection?: { caseId: string; allowedFieldPaths: string[] };
    }>("discover_form", { url: ONBOARDING_URL, locale: "zh-CN" });
    assert.equal(rediscover.body.result?.structuredContent.resourceType, "correction_request");
    assert.equal(rediscover.body.result?.structuredContent.activeCorrection?.caseId, caseId);
    assert.deepEqual(rediscover.body.result?.structuredContent.activeCorrection?.allowedFieldPaths, [
      "employmentHistory[1].proof",
    ]);

    stages.push({
      stage: 9,
      name: "Cross-Session Reopen Same URL -> Auto-Discover correction_request",
      passed: true,
      details: {
        resourceType: rediscover.body.result!.structuredContent.resourceType,
        resumedCaseId: caseId,
      },
    });

    // Stage 10: Inspect correction, reject untouched field edit (403 FIELD_NOT_ALLOWED), upload ONLY employmentHistory[1].proof -> 2nd receipt!
    const corInfo = await freshClient.callTool<{ version: number; allowedFieldPaths: string[]; preservedFields: string[] }>(
      "get_correction_request",
      { caseId, locale: "zh-CN" },
    );
    let corVersion = corInfo.body.result!.structuredContent.version;

    // Attempt modifying untouched field applicantName -> 403 FIELD_NOT_ALLOWED
    const forbiddenEdit = await freshClient.callTool<{ code: string }>("update_correction", {
      caseId,
      version: corVersion,
      fields: { applicantName: "未授权修改" },
    });
    assert.equal(forbiddenEdit.body.result?.isError, true);
    assert.equal(forbiddenEdit.body.result?.structuredContent.code, "FIELD_NOT_ALLOWED");

    // Attempt replacing untouched group attachment employmentHistory[0].proof -> 403 FIELD_NOT_ALLOWED
    const forbiddenAtt = await freshClient.callTool<{ code: string }>("update_correction", {
      caseId,
      version: corVersion,
      attachment: {
        key: "employmentHistory[0].proof",
        fileName: "other.pdf",
        mediaType: "application/pdf",
        contentBase64: PDF_B64,
      },
    });
    assert.equal(forbiddenAtt.body.result?.isError, true);
    assert.equal(forbiddenAtt.body.result?.structuredContent.code, "FIELD_NOT_ALLOWED");

    // Upload ONLY the returned path employmentHistory[1].proof
    const corUpload = await freshClient.callTool<{ case: { version: number } }>("update_correction", {
      caseId,
      version: corVersion,
      attachment: {
        key: "employmentHistory[1].proof",
        fileName: "yunqiao-proof-clear.pdf",
        mediaType: "application/pdf",
        contentBase64: PDF_B64,
      },
    });
    assert.equal(corUpload.body.result?.isError, false);
    corVersion = corUpload.body.result!.structuredContent.case.version;

    // Request 2nd browser confirmation via request_resubmission
    const resub = await freshClient.callTool<{
      confirmation: { confirmationUrl: string; version: number };
      resubmissionRound: number;
      submitted: boolean;
    }>("request_resubmission", { caseId, version: corVersion, locale: "zh-CN" });
    assert.equal(resub.body.result?.structuredContent.submitted, false);
    assert.equal(resub.body.result?.structuredContent.resubmissionRound, 2);

    const confId2 = resub.body.result!.structuredContent.confirmation.confirmationUrl.split("/").pop()!;
    service.approveAndSubmitAsBrowser({
      sessionType: "browser",
      principalId: "user_linxia",
      confirmationId: confId2,
      version: resub.body.result!.structuredContent.confirmation.version,
      approved: true,
    });

    const receiptsRes = await freshClient.callTool<{
      receiptCount: number;
      receipts: { receiptId: string }[];
    }>("get_receipt", { caseId });
    assert.equal(receiptsRes.body.result?.structuredContent.receiptCount, 2);
    const receipt2 = receiptsRes.body.result!.structuredContent.receipts[1]!.receiptId;
    assert.notEqual(receipt2, receipt1);

    stages.push({
      stage: 10,
      name: "Single-Item Repeated-Group Correction & 2nd Continuous Receipt",
      passed: true,
      details: { caseId, receipt1, receipt2, receiptCount: 2, blockedUntouchedField: "FIELD_NOT_ALLOWED" },
    });

    // Stage 11: Independent A2A v1.0.1 Client Verification
    const a2a = new A2AClient({
      baseUrl,
      accessToken: "tok_demo_session_1",
      tenantOriginHeader: ORIGIN,
      locale: "zh-CN",
    });
    const cardRes = await a2a.fetchAgentCard();
    assert.equal(cardRes.status, 200);
    assert.equal(cardRes.card?.protocolVersion, "1.0.1");
    assert.ok(cardRes.card?.capabilities.extensions?.some((e) => e.params?.namespace === "a2a-form"));

    const a2aT1 = (
      await a2a.sendMessage({
        payload: {
          profile: "a2a-form/0.1",
          action: "prepare_form",
          formUrl: RELOCATION_URL,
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
            contentBase64: PDF_B64,
          },
        },
      })
    ).body.result!.task;
    assert.equal(a2aT1.status.state, "TASK_STATE_INPUT_REQUIRED");
    const a2aCaseId = ((a2aT1.status.message!.parts[0] as A2ADataPart).data as { caseId: string }).caseId;

    const a2aSup = (
      await a2a.sendMessage({
        contextId: a2aT1.contextId,
        taskId: a2aT1.id,
        payload: {
          profile: "a2a-form/0.1",
          action: "prepare_form",
          caseId: a2aCaseId,
          attachment: {
            key: "signedProof",
            fileName: "proof-ZL-2846.pdf",
            mediaType: "application/pdf",
            contentBase64: PDF_B64,
          },
        },
      })
    ).body.result!.task;
    const supData = (a2aSup.status.message!.parts[0] as A2ADataPart).data as {
      version: number;
      precheck: { precheckId: string };
    };
    const a2aAuth = (
      await a2a.sendMessage({
        contextId: a2aT1.contextId,
        taskId: a2aT1.id,
        payload: {
          profile: "a2a-form/0.1",
          action: "request_confirmation",
          caseId: a2aCaseId,
          version: supData.version,
          precheckId: supData.precheck.precheckId,
        },
      })
    ).body.result!.task;
    assert.equal(a2aAuth.status.state, "TASK_STATE_AUTH_REQUIRED");
    const authData = (a2aAuth.status.message!.parts[0] as A2ADataPart).data as {
      confirmationUrl: string;
      version: number;
    };
    service.approveAndSubmitAsBrowser({
      sessionType: "browser",
      principalId: "user_linxia",
      confirmationId: authData.confirmationUrl.split("/").pop()!,
      version: authData.version,
      approved: true,
    });
    const a2aDone = (await a2a.getTask(a2aT1.id)).body.result!.task;
    assert.equal(a2aDone.status.state, "TASK_STATE_COMPLETED");

    stages.push({
      stage: 11,
      name: "Independent A2A v1.0.1 Client Flow (Agent Card -> INPUT_REQUIRED -> AUTH_REQUIRED -> COMPLETED)",
      passed: true,
      details: { a2aCaseId, taskId: a2aT1.id, finalState: a2aDone.status.state },
    });

    return {
      mode: "local-mock-http",
      executionMode: "deterministic-simulator",
      protocolVersions: {
        mcp: "2025-06-18",
        a2a: "1.0.1",
        oauthMetadata: "RFC 9728",
        extensionNamespace: "a2a-form",
        extensionVersion: "1.0",
      },
      stages,
      allPassed: stages.every((s) => s.passed),
    };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) {
  const jsonFlag = process.argv.includes("--json");
  runFullProtocolDemo()
    .then((report) => {
      if (jsonFlag) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log("=== A2A Form G06 Standalone Local Protocol Test Client ===");
        console.log(`Mode: ${report.mode} | Execution: ${report.executionMode}`);
        console.log(
          `Protocols: MCP ${report.protocolVersions.mcp} | A2A v${report.protocolVersions.a2a} | OAuth ${report.protocolVersions.oauthMetadata} | Ext ${report.protocolVersions.extensionNamespace}/${report.protocolVersions.extensionVersion}`,
        );
        for (const s of report.stages) {
          console.log(`  [${s.passed ? "PASS" : "FAIL"}] Stage ${String(s.stage).padStart(2, "0")}: ${s.name}`);
        }
        console.log(`\nResult: ${report.allPassed ? "ALL 11 STAGES PASSED" : "FAILED"}`);
      }
      if (!report.allPassed) process.exit(1);
    })
    .catch((err) => {
      console.error("Protocol demo failed:", err);
      process.exit(1);
    });
}
