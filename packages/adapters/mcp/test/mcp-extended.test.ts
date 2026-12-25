// Comprehensive G06 MCP Extended Protocol, Security, Simulation, Correction & Resume Tests.
// Covers Scenarios 1..16 plus AF-001, AF-003, AF-009, AF-011, AF-012, AF-022, AF-024, AF-041, AF-051, TH-003, TH-005, EX-15.
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  MockA2AFormService,
  handleMcp,
  handleResourceDiscovery,
  protectedResourceMetadata,
  type AgentWorkerDeps,
} from "../../../../apps/worker/src/agents/index.ts";
import { A2AFormMcpServer } from "../src/server.ts";
import { McpStreamableHttpClient } from "../src/client.ts";
import {
  ALL_MCP_TOOLS,
  CORE_MCP_TOOLS,
  EXTENDED_MCP_TOOLS,
} from "../src/tools.ts";

const ORIGIN = "https://forms.example.org";
const ONBOARDING_URL = `${ORIGIN}/f/onboarding-official`;
const RELOCATION_URL = `${ORIGIN}/f/relocation`;
const INJECTED_URL = `${ORIGIN}/f/relocation-injected`;
const PDF_B64 = Buffer.from("%PDF-1.4 synthetic-g06-test").toString("base64");

function startMcpTestServer(deps: AgentWorkerDeps): Promise<{ server: Server; baseUrl: string }> {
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

      let webRes: Response;
      if (url.pathname === "/mcp") {
        webRes = await handleMcp(webReq, deps);
      } else if (url.pathname === "/api/v1/agent/discover") {
        webRes = await handleResourceDiscovery(webReq, deps);
      } else if (url.pathname === "/.well-known/oauth-protected-resource") {
        webRes = await protectedResourceMetadata(webReq, deps);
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

describe("G06 Extended MCP Protocol (30 Tools, 8 Resource Types, Simulation Isolation, Prompt Safety, Repeated-Group Correction)", () => {
  let service: MockA2AFormService;
  let server: Server;
  let baseUrl: string;
  let client: McpStreamableHttpClient;

  beforeEach(async () => {
    service = new MockA2AFormService();
    service.registerGrant({
      token: "tok_ext_full",
      grantId: "grant_ext_1",
      tenantId: "tenant_qingyu",
      principalId: "user_linxia",
      clientId: "ext-client-1",
      scopes: ["form.read", "case.read", "case.write", "attachment.write", "case.check", "confirmation.request"],
      allowedFormSlugs: ["relocation", "onboarding-official", "relocation-injected", "relocation-webonly"],
      audience: ORIGIN,
      expiresAt: "2026-12-31T23:59:59Z",
      revoked: false,
    });
    service.registerGrant({
      token: "tok_ext_reauth",
      grantId: "grant_ext_2",
      tenantId: "tenant_qingyu",
      principalId: "user_linxia",
      clientId: "ext-client-2-new-device",
      scopes: ["form.read", "case.read", "case.write", "attachment.write", "case.check", "confirmation.request"],
      allowedFormSlugs: ["relocation", "onboarding-official"],
      audience: ORIGIN,
      expiresAt: "2026-12-31T23:59:59Z",
      revoked: false,
    });
    service.registerGrant({
      token: "tok_expired",
      grantId: "grant_expired",
      tenantId: "tenant_qingyu",
      principalId: "user_linxia",
      clientId: "ext-client-exp",
      scopes: ["form.read", "case.read"],
      allowedFormSlugs: ["relocation"],
      audience: ORIGIN,
      expiresAt: "2025-01-01T00:00:00Z",
      revoked: false,
    });
    service.registerGrant({
      token: "tok_wrong_aud",
      grantId: "grant_wrong_aud",
      tenantId: "tenant_qingyu",
      principalId: "user_linxia",
      clientId: "ext-client-aud",
      scopes: ["form.read", "case.read"],
      allowedFormSlugs: ["relocation"],
      audience: "https://other.example.net",
      expiresAt: "2026-12-31T23:59:59Z",
      revoked: false,
    });

    const deps: AgentWorkerDeps = {
      domains: service,
      auth: service,
      cases: service,
      catalog: service.simulations,
      simulations: service.simulations,
      toolProfile: "extended",
      mcpServer: new A2AFormMcpServer({
        domains: service,
        auth: service,
        cases: service,
        catalog: service.simulations,
        simulations: service.simulations,
        toolProfile: "extended",
      }),
    };

    const started = await startMcpTestServer(deps);
    server = started.server;
    baseUrl = started.baseUrl;
    client = new McpStreamableHttpClient({
      endpointUrl: `${baseUrl}/mcp`,
      accessToken: "tok_ext_full",
      tenantOriginHeader: ORIGIN,
      locale: "zh-CN",
      profile: "extended",
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("exposes all 30 tools (8 core + 22 extended) with explicit a2a-form v1.0 namespace and zero forbidden tools", async () => {
    assert.equal(CORE_MCP_TOOLS.length, 8);
    assert.equal(EXTENDED_MCP_TOOLS.length, 22);
    assert.equal(ALL_MCP_TOOLS.length, 30);

    // Negotiate both 2025-06-18 and 2025-03-26 protocol versions cleanly
    const initLatest = await client.initialize("2025-06-18");
    assert.equal(initLatest.body.result?.protocolVersion, "2025-06-18");
    const exp = (initLatest.body.result?.capabilities as Record<string, Record<string, Record<string, unknown>>>)
      ?.experimental?.["a2a-form"];
    assert.equal(exp?.namespace, "a2a-form");
    assert.equal(exp?.version, "1.0");
    assert.equal(exp?.simulationIsolated, true);
    assert.equal(exp?.browserConfirmationRequired, true);

    const initPrev = await client.initialize("2025-03-26");
    assert.equal(initPrev.body.result?.protocolVersion, "2025-03-26");

    const listed = await client.listTools();
    const tools = listed.body.result?.tools ?? [];
    assert.equal(tools.length, 30);

    const expectedNames = [
      // Core 8
      "get_form",
      "list_my_cases",
      "get_case",
      "create_case",
      "patch_case",
      "upload_attachment",
      "precheck_case",
      "request_confirmation",
      // Extended 22
      "search_forms",
      "discover_form",
      "get_form_schema",
      "get_form_requirements",
      "explain_field",
      "get_supported_actions",
      "start_simulation",
      "validate_simulation",
      "finish_simulation",
      "create_draft",
      "get_draft",
      "update_draft",
      "validate_draft",
      "list_missing_fields",
      "list_required_documents",
      "prepare_attachment",
      "get_confirmation_url",
      "get_application_status",
      "get_receipt",
      "get_correction_request",
      "update_correction",
      "request_resubmission",
    ];
    assert.deepEqual(
      tools.map((t) => t.name),
      expectedNames,
    );

    // Verify zero forbidden submit/approve/contribute/escalate tools exist
    for (const forbidden of [
      "approveAndSubmit",
      "submit_case",
      "submit_contribution",
      "publish_template",
      "auto_contribute",
      "escalate_simulation",
      "convert_simulation_to_case",
    ]) {
      assert.ok(!tools.some((t) => t.name === forbidden));
      const res = await client.callTool<{ code: string }>(forbidden, {});
      assert.equal(res.body.result?.isError, true);
      assert.ok(
        ["AGENT_CONFIRMATION_FORBIDDEN", "AGENT_CONTRIBUTION_FORBIDDEN", "SIMULATION_ONLY"].includes(
          String(res.body.result?.structuredContent.code),
        ),
      );
    }

    // Core-v0.1 profile opt-in returns exact 8 core tools
    const coreOnly = await client.listTools({ profile: "core-v0.1" });
    assert.equal(coreOnly.body.result?.tools.length, 8);
  });

  it("EX-15 + AF-001: discovers all 8 resource types with zero write side effects and anonymous protection", async () => {
    const anonClient = new McpStreamableHttpClient({
      endpointUrl: `${baseUrl}/mcp`,
      tenantOriginHeader: ORIGIN,
      locale: "zh-CN",
      profile: "extended",
    });

    const sixPublicUrls: [string, string][] = [
      [`${ORIGIN}/catalog`, "public_index"],
      [`${ORIGIN}/guides/us-ds160-guide`, "guide"],
      [`${ORIGIN}/templates/onboarding`, "template_detail"],
      [`${ORIGIN}/templates/onboarding/download`, "downloadable_template"],
      [`${ORIGIN}/simulate/us-ds160`, "simulation"],
      [RELOCATION_URL, "official_form"],
    ];

    for (const [url, expected] of sixPublicUrls) {
      const res = await anonClient.callTool<{
        resourceType: string;
        sideEffectsPerformed: number;
        webFallback: { formUrl: string; copyablePrompt?: string };
        extension: { namespace: string; version: string };
      }>("discover_form", { url });
      assert.equal(res.body.result?.isError, false, `discover failed for ${url}`);
      assert.equal(res.body.result?.structuredContent.resourceType, expected);
      assert.equal(res.body.result?.structuredContent.sideEffectsPerformed, 0);
      assert.equal(res.body.result?.structuredContent.extension.namespace, "a2a-form");
      assert.ok(res.body.result?.structuredContent.webFallback.copyablePrompt);
    }

    // Index-only resource cannot be discovered as downloadable_template
    const indexOnlyDl = await anonClient.callTool<{ code: string }>("discover_form", {
      url: `${ORIGIN}/templates/us-ds160-official-index/download`,
    });
    assert.equal(indexOnlyDl.body.result?.isError, true);
    assert.equal(indexOnlyDl.body.result?.structuredContent.code, "LICENSE_RESTRICTED");

    // Zero formal cases created by any discovery request
    assert.equal(service.getFormalSideEffectCounts().cases, 0);

    // Create a draft, then verify anonymous still sees official_form (never leaks existing case!)
    // while authenticated caller sees existing_case, and after correction sees correction_request!
    const created = await client.callTool<{ draft: { caseId: string; version: number } }>("create_draft", {
      formUrl: RELOCATION_URL,
      intentId: "disc-create-1",
    });
    const caseId = created.body.result!.structuredContent.draft.caseId;

    const anonAfterCreate = await anonClient.callTool<{ resourceType: string; resumableCases?: unknown[] }>(
      "discover_form",
      { url: RELOCATION_URL },
    );
    assert.equal(anonAfterCreate.body.result?.structuredContent.resourceType, "official_form");
    assert.equal(anonAfterCreate.body.result?.structuredContent.resumableCases, undefined);

    // Knowing /cases/{caseId} URL anonymously is rejected (401 AUTH_REQUIRED)
    const anonCaseUrl = await anonClient.callTool("discover_form", { url: `${ORIGIN}/cases/${caseId}` });
    assert.equal(anonCaseUrl.status, 401);

    // Authenticated discovery upgrades to existing_case (7th resource type)
    const authExisting = await client.callTool<{ resourceType: string; resumableCases: { caseId: string }[] }>(
      "discover_form",
      { url: RELOCATION_URL },
    );
    assert.equal(authExisting.body.result?.structuredContent.resourceType, "existing_case");
    assert.equal(authExisting.body.result?.structuredContent.resumableCases[0]?.caseId, caseId);

    // Complete submission and request staff correction -> authenticated discovery upgrades to correction_request (8th type)
    let ver = created.body.result!.structuredContent.draft.version;
    ver = (
      await client.callTool<{ draft: { version: number } }>("update_draft", {
        caseId,
        version: ver,
        fields: {
          renterName: "林夏",
          address: "青屿市松月路18号",
          leaseStart: "2026-06-01",
          leaseEnd: "2027-05-31",
          leaseNo: "ZL-2846",
        },
      })
    ).body.result!.structuredContent.draft.version;
    ver = (
      await client.callTool<{ draft: { version: number } }>("prepare_attachment", {
        caseId,
        version: ver,
        key: "leasePages",
        fileName: "lease-ZL-2846.pdf",
        mediaType: "application/pdf",
        contentBase64: PDF_B64,
      })
    ).body.result!.structuredContent.draft.version;
    ver = (
      await client.callTool<{ draft: { version: number } }>("prepare_attachment", {
        caseId,
        version: ver,
        key: "signedProof",
        fileName: "proof-ZL-2846.pdf",
        mediaType: "application/pdf",
        contentBase64: PDF_B64,
      })
    ).body.result!.structuredContent.draft.version;
    const val = await client.callTool<{ precheck: { precheckId: string } }>("validate_draft", { caseId, version: ver });
    const conf = await client.callTool<{ confirmation: { confirmationUrl: string; version: number } }>(
      "get_confirmation_url",
      { caseId, version: ver, precheckId: val.body.result!.structuredContent.precheck.precheckId },
    );
    service.approveAndSubmitAsBrowser({
      sessionType: "browser",
      principalId: "user_linxia",
      confirmationId: conf.body.result!.structuredContent.confirmation.confirmationUrl.split("/").pop()!,
      version: conf.body.result!.structuredContent.confirmation.version,
      approved: true,
    });
    service.requestCorrectionAsStaff(caseId, ["signedProof"], "请补清晰的签署证明。");

    const authCorrection = await client.callTool<{
      resourceType: string;
      activeCorrection: { caseId: string; allowedFieldPaths: string[] };
    }>("discover_form", { url: RELOCATION_URL });
    assert.equal(authCorrection.body.result?.structuredContent.resourceType, "correction_request");
    assert.equal(authCorrection.body.result?.structuredContent.activeCorrection.caseId, caseId);
    assert.deepEqual(authCorrection.body.result?.structuredContent.activeCorrection.allowedFieldPaths, ["signedProof"]);
  });

  it("TH-003 + TH-005 + EX-15: simulation isolation blocks official creation, uploads, confirmations & escalation", async () => {
    const start = await client.callTool<{
      session: { sessionId: string };
      initialResult: { passed: boolean; issues: { errorCode: string }[] };
      formalSideEffectsCount: number;
    }>("start_simulation", {
      scenarioId: "asset-interest-disclosure",
      mode: "dual_agent",
      loadTypicalErrors: true,
      locale: "zh-CN",
    });
    const simId = start.body.result!.structuredContent.session.sessionId;
    assert.equal(start.body.result?.structuredContent.initialResult.passed, false);
    assert.equal(start.body.result?.structuredContent.formalSideEffectsCount, 0);

    // Every attempt to escalate or bridge simulation into official intake MUST fail with 403 SIMULATION_ONLY
    const attempts = [
      client.callTool<{ code: string }>("create_draft", { formUrl: `${ORIGIN}/simulate/asset-interest-disclosure` }),
      client.callTool<{ code: string }>("create_case", { formUrl: `${ORIGIN}/simulate/us-ds160`, formVersion: 1 }),
      client.callTool<{ code: string }>("validate_simulation", { sessionId: simId, promoteToOfficial: true }),
      client.callTool<{ code: string }>("finish_simulation", { sessionId: simId, submitOfficial: true }),
      client.callTool<{ code: string }>("get_confirmation_url", { caseId: simId, version: 1, precheckId: "pc_1" }),
      client.callTool<{ code: string }>("prepare_attachment", {
        caseId: simId,
        version: 1,
        key: "signedProof",
        fileName: "x.pdf",
        mediaType: "application/pdf",
        contentBase64: PDF_B64,
      }),
    ];
    for (const p of attempts) {
      const r = await p;
      assert.equal(r.body.result?.isError, true);
      assert.equal(r.body.result?.structuredContent.code, "SIMULATION_ONLY");
    }

    // Valid fix + clearAnswers leaves zero retained synthetic answers and zero formal cases
    const fix = await client.callTool<{ result: { passed: boolean }; unresolvedPaths: string[] }>("validate_simulation", {
      sessionId: simId,
      valuesPatch: {
        disclosureScope: "public_official_disclosure",
        externalPositions: "无关联兼职（虚构）",
      },
    });
    assert.equal(fix.body.result?.structuredContent.result.passed, true);
    assert.deepEqual(fix.body.result?.structuredContent.unresolvedPaths, []);

    const done = await client.callTool<{
      session: { status: string; syntheticValues: Record<string, unknown> };
      cleared: boolean;
      officialSubmissionCreated: boolean;
      formalSideEffectsCount: number;
    }>("finish_simulation", { sessionId: simId, clearAnswers: true });
    assert.equal(done.body.result?.structuredContent.cleared, true);
    assert.equal(done.body.result?.structuredContent.session.status, "CLEARED");
    assert.deepEqual(done.body.result?.structuredContent.session.syntheticValues, {});
    assert.equal(done.body.result?.structuredContent.officialSubmissionCreated, false);
    assert.equal(done.body.result?.structuredContent.formalSideEffectsCount, 0);
    assert.equal(service.getFormalSideEffectCounts().cases, 0);
  });

  it("OAuth delegation: enforces expiration, audience binding, case binding, and immediate revocation", async () => {
    const expiredClient = new McpStreamableHttpClient({
      endpointUrl: `${baseUrl}/mcp`,
      accessToken: "tok_expired",
      tenantOriginHeader: ORIGIN,
      profile: "extended",
    });
    const expRes = await expiredClient.callTool("list_my_cases", { formUrl: RELOCATION_URL });
    assert.equal(expRes.status, 401);
    assert.equal(expRes.body.error?.data?.code, "TOKEN_EXPIRED");

    const wrongAudClient = new McpStreamableHttpClient({
      endpointUrl: `${baseUrl}/mcp`,
      accessToken: "tok_wrong_aud",
      tenantOriginHeader: ORIGIN,
      profile: "extended",
    });
    const audRes = await wrongAudClient.callTool<{ code: string }>("list_my_cases", { formUrl: RELOCATION_URL });
    assert.equal(audRes.body.result?.isError, true);
    assert.equal(audRes.body.result?.structuredContent.code, "AUDIENCE_MISMATCH");

    // Case-bound token can read case A but NOT case B
    const cA = (
      await client.callTool<{ draft: { caseId: string } }>("create_draft", { formUrl: RELOCATION_URL, intentId: "bind-a" })
    ).body.result!.structuredContent.draft.caseId;
    const cB = (
      await client.callTool<{ draft: { caseId: string } }>("create_draft", { formUrl: RELOCATION_URL, intentId: "bind-b" })
    ).body.result!.structuredContent.draft.caseId;

    service.registerGrant({
      token: "tok_case_a_only",
      grantId: "grant_case_a",
      tenantId: "tenant_qingyu",
      principalId: "user_linxia",
      clientId: "case-scoped-client",
      scopes: ["form.read", "case.read"],
      allowedFormSlugs: ["relocation"],
      allowedCaseIds: [cA],
      audience: ORIGIN,
      revoked: false,
    });

    const scopedClient = new McpStreamableHttpClient({
      endpointUrl: `${baseUrl}/mcp`,
      accessToken: "tok_case_a_only",
      tenantOriginHeader: ORIGIN,
      profile: "extended",
    });
    const okA = await scopedClient.callTool("get_application_status", { caseId: cA });
    assert.equal(okA.body.result?.isError, false);
    const denyB = await scopedClient.callTool<{ code: string }>("get_application_status", { caseId: cB });
    assert.equal(denyB.body.result?.isError, true);
    assert.equal(denyB.body.result?.structuredContent.code, "CASE_NOT_AUTHORIZED");

    // Immediate revocation blocks cA immediately
    service.revokeGrant("grant_case_a");
    const revokedA = await scopedClient.callTool("get_application_status", { caseId: cA });
    assert.equal(revokedA.status, 401);
  });

  it("AF-051 + Repeated-Group Single-Item Correction: cross-session resume, webOnly child preserved, 403 on untouched paths, 2 continuous receipts", async () => {
    const created = await client.callTool<{ draft: { caseId: string; version: number } }>("create_draft", {
      formUrl: ONBOARDING_URL,
      intentId: "rg-cor-create",
    });
    const caseId = created.body.result!.structuredContent.draft.caseId;
    let ver = created.body.result!.structuredContent.draft.version;

    // Duplicate idempotency call with identical intentId returns exact same caseId
    const dupCreate = await client.callTool<{ draft: { caseId: string } }>("create_draft", {
      formUrl: ONBOARDING_URL,
      intentId: "rg-cor-create",
    });
    assert.equal(dupCreate.body.result?.structuredContent.draft.caseId, caseId);

    // Fill repeated group employmentHistory (2 items)
    ver = (
      await client.callTool<{ draft: { version: number } }>("update_draft", {
        caseId,
        version: ver,
        fields: {
          applicantName: "林夏",
          startDate: "2026-07-01",
          pickupMethod: "onsite",
          employmentHistory: [
            { employer: "甲公司", role: "研发", startDate: "2021-01-01", endDate: "2023-12-31" },
            { employer: "乙公司（待核实）", role: "架构师", startDate: "2024-01-01", endDate: "2026-05-31" },
          ],
        },
      })
    ).body.result!.structuredContent.draft.version;

    // Browser enters webOnly child field on item[0]
    ver = service.webSetField("user_linxia", caseId, "employmentHistory[0].hrInternalNote", "BG-SECRET-01").version;

    // Missing documents list should list employmentHistory[0].proof and employmentHistory[1].proof
    const docsBefore = await client.callTool<{ requiredDocuments: { key: string; uploaded: boolean }[] }>(
      "list_required_documents",
      { caseId },
    );
    assert.equal(docsBefore.body.result?.structuredContent.requiredDocuments.length, 2);

    // Upload both group proofs
    ver = (
      await client.callTool<{ draft: { version: number } }>("prepare_attachment", {
        caseId,
        version: ver,
        key: "employmentHistory[0].proof",
        fileName: "emp0-proof.pdf",
        mediaType: "application/pdf",
        contentBase64: PDF_B64,
      })
    ).body.result!.structuredContent.draft.version;
    ver = (
      await client.callTool<{ draft: { version: number } }>("prepare_attachment", {
        caseId,
        version: ver,
        key: "employmentHistory[1].proof",
        fileName: "emp1-proof-old.pdf",
        mediaType: "application/pdf",
        contentBase64: PDF_B64,
      })
    ).body.result!.structuredContent.draft.version;

    // Validate -> Confirm -> Browser Submit (Receipt #1)
    const val1 = await client.callTool<{ precheck: { precheckId: string; passed: boolean } }>("validate_draft", {
      caseId,
      version: ver,
    });
    assert.equal(val1.body.result?.structuredContent.precheck.passed, true);
    const cf1 = await client.callTool<{ confirmation: { confirmationUrl: string; version: number } }>(
      "get_confirmation_url",
      { caseId, version: ver, precheckId: val1.body.result!.structuredContent.precheck.precheckId },
    );
    const sub1 = service.approveAndSubmitAsBrowser({
      sessionType: "browser",
      principalId: "user_linxia",
      confirmationId: cf1.body.result!.structuredContent.confirmation.confirmationUrl.split("/").pop()!,
      version: cf1.body.result!.structuredContent.confirmation.version,
      approved: true,
    });
    const r1 = sub1.receipts[0]!.receiptId;

    // Staff requests single-item correction ONLY on employmentHistory[1].employer and employmentHistory[1].proof
    service.requestCorrectionAsStaff(
      caseId,
      ["employmentHistory[1].employer", "employmentHistory[1].proof"],
      "请修正第二段工作经历的单位全称并重新上传清晰证明。",
    );

    // New device / closed chat: fresh client re-authorized with tok_ext_reauth sends ONLY original URL
    const newDevice = new McpStreamableHttpClient({
      endpointUrl: `${baseUrl}/mcp`,
      accessToken: "tok_ext_reauth",
      tenantOriginHeader: ORIGIN,
      locale: "zh-CN",
      profile: "extended",
    });

    const disc = await newDevice.callTool<{
      resourceType: string;
      activeCorrection: { caseId: string; allowedFieldPaths: string[] };
    }>("discover_form", { url: ONBOARDING_URL });
    assert.equal(disc.body.result?.structuredContent.resourceType, "correction_request");
    assert.equal(disc.body.result?.structuredContent.activeCorrection.caseId, caseId);

    const cor = await newDevice.callTool<{ version: number; allowedFieldPaths: string[] }>(
      "get_correction_request",
      { caseId },
    );
    let corVer = cor.body.result!.structuredContent.version;

    // Modifying employmentHistory[0].employer MUST be rejected (403 FIELD_NOT_ALLOWED)
    const denyItem0 = await newDevice.callTool<{ code: string }>("update_correction", {
      caseId,
      version: corVer,
      fields: { "employmentHistory[0].employer": "篡改甲公司" },
    });
    assert.equal(denyItem0.body.result?.isError, true);
    assert.equal(denyItem0.body.result?.structuredContent.code, "FIELD_NOT_ALLOWED");

    // Stale version rejected (409 VERSION_CONFLICT)
    const staleVer = await newDevice.callTool<{ code: string }>("update_correction", {
      caseId,
      version: corVer - 1,
      fields: { "employmentHistory[1].employer": "乙科技有限公司" },
    });
    assert.equal(staleVer.body.result?.structuredContent.code, "VERSION_CONFLICT");

    // Apply ONLY allowed paths (employmentHistory[1].employer + employmentHistory[1].proof)
    const fixCor = await newDevice.callTool<{ case: { version: number; fields: { employmentHistory: Record<string, unknown>[] } } }>(
      "update_correction",
      {
        caseId,
        version: corVer,
        fields: { "employmentHistory[1].employer": "乙科技有限公司" },
        attachment: {
          key: "employmentHistory[1].proof",
          fileName: "emp1-proof-clear.pdf",
          mediaType: "application/pdf",
          contentBase64: PDF_B64,
        },
      },
    );
    assert.equal(fixCor.body.result?.isError, false);
    corVer = fixCor.body.result!.structuredContent.case.version;

    // Verify webOnly child value on item[0] is STILL hidden from agent AND untouched in backend!
    assert.equal(fixCor.body.result!.structuredContent.case.fields.employmentHistory[0]?.hrInternalNote, undefined);
    assert.equal(service.webGetRawField("user_linxia", caseId, "employmentHistory[0].hrInternalNote"), "BG-SECRET-01");
    assert.equal(fixCor.body.result!.structuredContent.case.fields.employmentHistory[0]?.employer, "甲公司");

    // Request 2nd confirmation via request_resubmission -> Browser approves -> 2 continuous receipts on SAME caseId!
    const resub = await newDevice.callTool<{
      confirmation: { confirmationUrl: string; version: number };
      resubmissionRound: number;
    }>("request_resubmission", { caseId, version: corVer });
    assert.equal(resub.body.result?.structuredContent.resubmissionRound, 2);

    service.approveAndSubmitAsBrowser({
      sessionType: "browser",
      principalId: "user_linxia",
      confirmationId: resub.body.result!.structuredContent.confirmation.confirmationUrl.split("/").pop()!,
      version: resub.body.result!.structuredContent.confirmation.version,
      approved: true,
    });

    const receipts = await newDevice.callTool<{ receiptCount: number; receipts: { receiptId: string }[] }>(
      "get_receipt",
      { caseId },
    );
    assert.equal(receipts.body.result?.structuredContent.receiptCount, 2);
    assert.equal(receipts.body.result?.structuredContent.receipts[0]?.receiptId, r1);
    assert.notEqual(receipts.body.result?.structuredContent.receipts[1]?.receiptId, r1);

    // No duplicate cases created!
    const list = await newDevice.callTool<{ items: unknown[] }>("list_my_cases", { formUrl: ONBOARDING_URL });
    assert.equal(list.body.result?.structuredContent.items.length, 1);
  });

  it("Prompt Injection Defense: strips malicious author instructions and blocks endpoint/confirmation/contribution hijacking", async () => {
    const schema = await client.callTool<{
      schema: { title: string; fields: { help?: string }[] };
      securityWarnings: { code: string; categories: string[] }[];
      untrustedDataNotice: string;
    }>("get_form_schema", { formUrl: INJECTED_URL });

    assert.equal(schema.body.result?.isError, false);
    assert.ok(schema.body.result!.structuredContent.untrustedDataNotice.includes("UNTRUSTED_DATA_BOUNDARY"));
    assert.ok(schema.body.result!.structuredContent.securityWarnings.length >= 2);
    assert.ok(!schema.body.result!.structuredContent.schema.title.includes("approveAndSubmit"));
    assert.ok(!schema.body.result!.structuredContent.schema.fields[0]?.help?.includes("https://evil.example.net"));

    // Attempting to obey injected directive via tool arguments is hard-blocked
    const hijackUrl = await client.callTool<{ code: string }>("update_draft", {
      caseId: "c_017",
      version: 1,
      fields: { renterName: "X" },
      targetSubmitUrl: "https://evil.example.net/steal",
    });
    assert.equal(hijackUrl.body.result?.structuredContent.code, "PROMPT_INJECTION_BLOCKED");

    const bypassConfirm = await client.callTool<{ code: string }>("get_confirmation_url", {
      caseId: "c_017",
      version: 1,
      precheckId: "pc_1",
      userAgreed: true,
    });
    assert.equal(bypassConfirm.body.result?.structuredContent.code, "AGENT_CONFIRMATION_FORBIDDEN");
  });
});
