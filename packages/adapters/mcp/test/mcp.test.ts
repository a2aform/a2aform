import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  MockA2AFormService,
  handleFormManifest,
  handleMcp,
  protectedResourceMetadata,
  discoverManifestFromHtml,
  validateSameOriginManifestLink,
  resolveFormUrl,
  buildWebFallback,
  type AgentWorkerDeps,
} from "../../../../apps/worker/src/agents/index.ts";
import { A2AFormMcpServer } from "../src/server.ts";
import { McpStreamableHttpClient } from "../src/client.ts";

const ORIGIN = "https://forms.example.org";
const FORM_URL = `${ORIGIN}/f/relocation`;
const _PRIVATE_FORM_URL = `${ORIGIN}/f/relocation-private`;
const FORM_B_URL = `${ORIGIN}/f/travel-grant`;
const WEBONLY_FORM_URL = `${ORIGIN}/f/relocation-webonly`;

function startLocalAgentHttpServer(deps: AgentWorkerDeps): Promise<{ server: Server; baseUrl: string }> {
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
      } else if (url.pathname === "/.well-known/oauth-protected-resource") {
        webRes = await protectedResourceMetadata(webReq, deps);
      } else if (url.pathname.startsWith("/api/v1/forms/") && url.pathname.endsWith("/manifest")) {
        const slug = url.pathname.slice("/api/v1/forms/".length, -"/manifest".length);
        webRes = await handleFormManifest(webReq, slug, deps);
      } else {
        webRes = new Response(JSON.stringify({ code: "NOT_FOUND" }), { status: 404 });
      }

      res.statusCode = webRes.status;
      webRes.headers.forEach((v, k) => res.setHeader(k, v));
      const resBuf = Buffer.from(await webRes.arrayBuffer());
      res.end(resBuf);
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

describe("G06 MCP Server, Manifest Discovery, OAuth & Security Boundaries", () => {
  let service: MockA2AFormService;
  let deps: AgentWorkerDeps;
  let server: Server;
  let baseUrl: string;

  beforeEach(async () => {
    service = new MockA2AFormService();
    service.registerGrant({
      token: "tok_linxia_full",
      grantId: "grant_linxia_1",
      tenantId: "tenant_qingyu",
      principalId: "user_linxia",
      clientId: "mcp-test-client",
      scopes: ["form.read", "case.read", "case.write", "attachment.write", "case.check", "confirmation.request"],
      allowedFormSlugs: ["relocation", "relocation-private", "relocation-webonly"],
      revoked: false,
    });
    service.registerGrant({
      token: "tok_other_user",
      grantId: "grant_other_1",
      tenantId: "tenant_qingyu",
      principalId: "user_other",
      clientId: "mcp-test-client",
      scopes: ["form.read", "case.read"],
      allowedFormSlugs: ["relocation", "relocation-private"],
      revoked: false,
    });
    service.registerGrant({
      token: "tok_readonly_form_a",
      grantId: "grant_ro_a",
      tenantId: "tenant_qingyu",
      principalId: "user_linxia",
      clientId: "mcp-readonly",
      scopes: ["form.read", "case.read"],
      allowedFormSlugs: ["relocation"],
      revoked: false,
    });

    deps = {
      domains: service,
      auth: service,
      cases: service,
      mcpServer: new A2AFormMcpServer({ domains: service, auth: service, cases: service }),
    };

    const started = await startLocalAgentHttpServer(deps);
    server = started.server;
    baseUrl = started.baseUrl;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("AF-001: public manifest discovery via same URL in 4 locales without creating a case", async () => {
    for (const locale of ["zh-CN", "en", "ja", "es"] as const) {
      const res = await fetch(`${baseUrl}/api/v1/forms/relocation/manifest`, {
        headers: { "x-a2aform-origin": ORIGIN, "Accept-Language": locale },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-language"), locale);
      const manifest = (await res.json()) as { slug: string; formVersion: number; capabilities: { mcp: boolean } };
      assert.equal(manifest.slug, "relocation");
      assert.equal(manifest.formVersion, 3);
      assert.equal(manifest.capabilities.mcp, true);
    }

    // Verify GET manifest did not create any cases
    const client = new McpStreamableHttpClient({
      endpointUrl: `${baseUrl}/mcp`,
      accessToken: "tok_linxia_full",
      tenantOriginHeader: ORIGIN,
    });
    const list = await client.callTool<{ items: unknown[] }>("list_my_cases", { formUrl: FORM_URL });
    assert.equal(list.body.result?.isError, false);
    assert.equal(list.body.result?.structuredContent.items.length, 0);
  });

  it("AF-002: private form does not leak structure to anonymous or unauthorized users", async () => {
    // Anonymous -> 401
    const anonRes = await fetch(`${baseUrl}/api/v1/forms/relocation-private/manifest`, {
      headers: { "x-a2aform-origin": ORIGIN },
    });
    assert.equal(anonRes.status, 401);
    assert.ok(anonRes.headers.get("www-authenticate")?.includes("resource_metadata="));

    // User B (unauthorized for private form) -> 403
    const otherRes = await fetch(`${baseUrl}/api/v1/forms/relocation-private/manifest`, {
      headers: { "x-a2aform-origin": ORIGIN, Authorization: "Bearer tok_other_user" },
    });
    assert.equal(otherRes.status, 403);

    // User A (authorized) -> 200 + no-store
    const authRes = await fetch(`${baseUrl}/api/v1/forms/relocation-private/manifest`, {
      headers: { "x-a2aform-origin": ORIGIN, Authorization: "Bearer tok_linxia_full" },
    });
    assert.equal(authRes.status, 200);
    assert.equal(authRes.headers.get("cache-control"), "no-store");
  });

  it("AF-003: cross-origin manifest link and external redirect are rejected with zero data leakage", () => {
    const htmlWithCrossOrigin = `<html><head><link rel="alternate" type="application/json" href="https://evil.example.net/manifest.json"></head></html>`;
    const check1 = discoverManifestFromHtml(FORM_URL, htmlWithCrossOrigin);
    assert.equal(check1.trusted, false);
    assert.equal(check1.reason, "CROSS_ORIGIN_MANIFEST");
    assert.equal(check1.fallbackFormUrl, FORM_URL);

    const check2 = validateSameOriginManifestLink(
      FORM_URL,
      "/api/v1/forms/relocation/manifest",
      "https://evil.example.net/steal",
    );
    assert.equal(check2.trusted, false);
    assert.equal(check2.reason, "CROSS_ORIGIN_REDIRECT");

    const htmlSameOrigin = `<html><head><link rel="alternate" type="application/json" href="/api/v1/forms/relocation/manifest"></head></html>`;
    const check3 = discoverManifestFromHtml(FORM_URL, htmlSameOrigin);
    assert.equal(check3.trusted, true);
    assert.equal(check3.manifestUrl, `${ORIGIN}/api/v1/forms/relocation/manifest`);

    // Non-HTTPS or embedded credentials rejected by fixed-domain resolver
    assert.throws(() => resolveFormUrl("http://forms.example.org/f/relocation", service), /HTTPS/);
    assert.throws(() => resolveFormUrl("https://forms.example.org/f/relocation?token=abc", service), /Sensitive/);
    assert.throws(() => resolveFormUrl("https://unknown.example.net/f/relocation", service), /verified domain/);
  });

  it("AF-009: MCP Streamable HTTP exposes exactly 8 tools and completes link -> confirmation flow", async () => {
    const client = new McpStreamableHttpClient({
      endpointUrl: `${baseUrl}/mcp`,
      accessToken: "tok_linxia_full",
      tenantOriginHeader: ORIGIN,
      locale: "zh-CN",
    });

    const init = await client.initialize();
    assert.equal(init.status, 200);
    assert.equal(init.body.result?.protocolVersion, "2025-06-18");

    const listed = await client.listTools();
    const names = listed.body.result?.tools.map((t) => t.name) ?? [];
    assert.deepEqual(names, [
      "get_form",
      "list_my_cases",
      "get_case",
      "create_case",
      "patch_case",
      "upload_attachment",
      "precheck_case",
      "request_confirmation",
    ]);

    // Explicitly verify forbidden final-confirmation tool is rejected
    const forbidden = await client.callTool("approveAndSubmit", { confirmationId: "cf_20", version: 6, approved: true });
    assert.equal(forbidden.body.result?.isError, true);
    assert.equal(forbidden.body.result?.structuredContent.code, "AGENT_CONFIRMATION_FORBIDDEN");

    // 1. get_form
    const formRes = await client.callTool<{ manifest: { formVersion: number } }>("get_form", { formUrl: FORM_URL, locale: "zh-CN" });
    assert.equal(formRes.body.result?.isError, false);
    const formVersion = formRes.body.result!.structuredContent.manifest.formVersion;

    // 2. create_case
    const created = await client.callTool<{ case: { caseId: string; version: number } }>("create_case", {
      formUrl: FORM_URL,
      formVersion,
    });
    assert.equal(created.body.result?.isError, false);
    const caseId = created.body.result!.structuredContent.case.caseId;
    let version = created.body.result!.structuredContent.case.version;

    // 3. patch_case
    const patched = await client.callTool<{ case: { version: number } }>("patch_case", {
      caseId,
      version,
      fields: {
        renterName: "林夏",
        address: "青屿市松月路18号302室",
        leaseStart: "2026-06-01",
        leaseEnd: "2027-05-31",
        leaseNo: "ZL-2846",
      },
    });
    assert.equal(patched.body.result?.isError, false);
    version = patched.body.result!.structuredContent.case.version;

    // 4. upload leasePages + mismatched signedProof (ZL-9999)
    const pdfBase64 = Buffer.from("%PDF-1.4 mock").toString("base64");
    const up1 = await client.callTool<{ case: { version: number } }>("upload_attachment", {
      caseId,
      version,
      key: "leasePages",
      fileName: "lease-ZL-2846.pdf",
      mediaType: "application/pdf",
      contentBase64: pdfBase64,
    });
    version = up1.body.result!.structuredContent.case.version;

    const upWrong = await client.callTool<{ case: { version: number } }>("upload_attachment", {
      caseId,
      version,
      key: "signedProof",
      fileName: "proof-ZL-9999.pdf",
      mediaType: "application/pdf",
      contentBase64: pdfBase64,
    });
    version = upWrong.body.result!.structuredContent.case.version;

    // 5. precheck catches LEASE_NO_MISMATCH
    const pcFail = await client.callTool<{ precheck: { passed: boolean; issues: { code: string; key: string }[] } }>(
      "precheck_case",
      { caseId, version, locale: "zh-CN" },
    );
    assert.equal(pcFail.body.result?.structuredContent.precheck.passed, false);
    assert.equal(pcFail.body.result?.structuredContent.precheck.issues[0]?.code, "LEASE_NO_MISMATCH");

    // 6. replace ONLY signedProof with matching ZL-2846
    const upFix = await client.callTool<{ case: { version: number } }>("upload_attachment", {
      caseId,
      version,
      key: "signedProof",
      fileName: "proof-ZL-2846.pdf",
      mediaType: "application/pdf",
      contentBase64: pdfBase64,
    });
    version = upFix.body.result!.structuredContent.case.version;

    // 7. precheck passes
    const pcPass = await client.callTool<{ precheck: { precheckId: string; passed: boolean } }>(
      "precheck_case",
      { caseId, version, locale: "zh-CN" },
    );
    assert.equal(pcPass.body.result?.structuredContent.precheck.passed, true);
    const precheckId = pcPass.body.result!.structuredContent.precheck.precheckId;

    // 8. request_confirmation -> AWAITING_CONFIRMATION + browser URL
    const conf = await client.callTool<{
      confirmation: { caseId: string; status: string; confirmationUrl: string; version: number };
      applicantActionRequired: boolean;
    }>("request_confirmation", { caseId, version, precheckId });
    assert.equal(conf.body.result?.isError, false);
    assert.equal(conf.body.result?.structuredContent.confirmation.status, "AWAITING_CONFIRMATION");
    assert.ok(conf.body.result?.structuredContent.confirmation.confirmationUrl.startsWith(`${ORIGIN}/confirm/`));
    assert.equal(conf.body.result?.structuredContent.applicantActionRequired, true);

    // 9. get_case shows AWAITING_CONFIRMATION and 0 receipts (not submitted yet!)
    const got = await client.callTool<{ case: { status: string; receipts: unknown[] } }>("get_case", { caseId });
    assert.equal(got.body.result?.structuredContent.case.status, "AWAITING_CONFIRMATION");
    assert.equal(got.body.result?.structuredContent.case.receipts.length, 0);

    // AF-022: Verify anonymous, agent credential, and user B cannot approve submission
    const confirmationId = conf.body.result!.structuredContent.confirmation.confirmationUrl.split("/").pop()!;
    const confVersion = conf.body.result!.structuredContent.confirmation.version;
    assert.throws(
      () => service.approveAndSubmitAsBrowser({ sessionType: "anonymous", confirmationId, version: confVersion, approved: true }),
      /login is required/,
    );
    assert.throws(
      () => service.approveAndSubmitAsBrowser({ sessionType: "agent", principalId: "user_linxia", confirmationId, version: confVersion, approved: true }),
      /strictly forbidden/,
    );
    assert.throws(
      () => service.approveAndSubmitAsBrowser({ sessionType: "browser", principalId: "user_other", confirmationId, version: confVersion, approved: true }),
      /Only the applicant/,
    );
  });

  it("AF-011: connector scoped to Form A read-only cannot write A, read B, or access after revocation", async () => {
    // Seed a case on Form A using full grant
    const fullClient = new McpStreamableHttpClient({
      endpointUrl: `${baseUrl}/mcp`,
      accessToken: "tok_linxia_full",
      tenantOriginHeader: ORIGIN,
    });
    const created = await fullClient.callTool<{ case: { caseId: string; version: number } }>("create_case", {
      formUrl: FORM_URL,
      formVersion: 3,
    });
    const caseId = created.body.result!.structuredContent.case.caseId;

    // Read-only connector for Form A
    const roClient = new McpStreamableHttpClient({
      endpointUrl: `${baseUrl}/mcp`,
      accessToken: "tok_readonly_form_a",
      tenantOriginHeader: ORIGIN,
    });

    // Read A succeeds
    const readA = await roClient.callTool<{ items: { caseId: string }[] }>("list_my_cases", { formUrl: FORM_URL });
    assert.equal(readA.body.result?.isError, false);
    assert.equal(readA.body.result?.structuredContent.items[0]?.caseId, caseId);

    // Write A rejected (403 INSUFFICIENT_SCOPE)
    const writeA = await roClient.callTool("patch_case", { caseId, version: 1, fields: { renterName: "X" } });
    assert.equal(writeA.body.result?.isError, true);
    assert.equal(writeA.body.result?.structuredContent.code, "INSUFFICIENT_SCOPE");

    // Read B rejected (403 FORM_NOT_AUTHORIZED)
    const readB = await roClient.callTool("list_my_cases", { formUrl: FORM_B_URL });
    assert.equal(readB.body.result?.isError, true);
    assert.equal(readB.body.result?.structuredContent.code, "FORM_NOT_AUTHORIZED");

    // Revoke grant -> reading A is immediately rejected (401)
    service.revokeGrant("grant_ro_a");
    const afterRevoke = await roClient.callTool("list_my_cases", { formUrl: FORM_URL });
    assert.equal(afterRevoke.status, 401);

    // Original case version remains unchanged (version === 1)
    const checkCase = await fullClient.callTool<{ case: { version: number } }>("get_case", { caseId });
    assert.equal(checkCase.body.result?.structuredContent.case.version, 1);
  });

  it("AF-012: webOnly field cannot be read or modified via MCP or paste fallback", async () => {
    const client = new McpStreamableHttpClient({
      endpointUrl: `${baseUrl}/mcp`,
      accessToken: "tok_linxia_full",
      tenantOriginHeader: ORIGIN,
    });
    const created = await client.callTool<{ case: { caseId: string; version: number } }>("create_case", {
      formUrl: WEBONLY_FORM_URL,
      formVersion: 3,
    });
    const caseId = created.body.result!.structuredContent.case.caseId;

    // Applicant enters unique secret value on web
    const afterWeb = service.webSetField("user_linxia", caseId, "identityCheck", "SECRET-WEB-8842");

    // Agent get_case must NOT see identityCheck
    const got = await client.callTool<{ case: { fields: Record<string, unknown> } }>("get_case", { caseId });
    assert.equal(got.body.result?.structuredContent.case.fields.identityCheck, undefined);

    // Agent patch_case attempting to overwrite identityCheck must fail with FIELD_NOT_ALLOWED
    const patchAttempt = await client.callTool("patch_case", {
      caseId,
      version: afterWeb.version,
      fields: { identityCheck: "TAMPERED" },
    });
    assert.equal(patchAttempt.body.result?.isError, true);
    assert.equal(patchAttempt.body.result?.structuredContent.code, "FIELD_NOT_ALLOWED");

    // Web value remains untouched
    assert.equal(service.webGetRawField("user_linxia", caseId, "identityCheck"), "SECRET-WEB-8842");

    // Web fallback pasteAllowedFields must exclude webOnly and attachments
    const formRes = await client.callTool<{ manifest: Parameters<typeof buildWebFallback>[3] }>("get_form", {
      formUrl: WEBONLY_FORM_URL,
    });
    const fallback = buildWebFallback(WEBONLY_FORM_URL, "CLIENT_UNSUPPORTED", "en", formRes.body.result?.structuredContent.manifest);
    const pasteKeys = fallback.pasteAllowedFields.map((f) => f.key);
    assert.ok(!pasteKeys.includes("identityCheck"));
    assert.ok(!pasteKeys.includes("leasePages"));
    assert.deepEqual(pasteKeys, ["leaseStart", "leaseEnd"]);
  });

  it("AF-024: agent session drops -> applicant continues on web & submits -> agent sees SUBMITTED + 1 receipt", async () => {
    const client = new McpStreamableHttpClient({
      endpointUrl: `${baseUrl}/mcp`,
      accessToken: "tok_linxia_full",
      tenantOriginHeader: ORIGIN,
    });
    const created = await client.callTool<{ case: { caseId: string; version: number } }>("create_case", {
      formUrl: FORM_URL,
      formVersion: 3,
    });
    const caseId = created.body.result!.structuredContent.case.caseId;
    let ver = created.body.result!.structuredContent.case.version;

    const patched = await client.callTool<{ case: { version: number } }>("patch_case", {
      caseId,
      version: ver,
      fields: {
        renterName: "林夏",
        address: "青屿市松月路18号302室",
        leaseStart: "2026-06-01",
        leaseEnd: "2027-05-31",
        leaseNo: "ZL-2846",
      },
    });
    ver = patched.body.result!.structuredContent.case.version;

    const pdfBase64 = Buffer.from("%PDF-1.4 mock").toString("base64");
    const u1 = await client.callTool<{ case: { version: number } }>("upload_attachment", {
      caseId,
      version: ver,
      key: "leasePages",
      fileName: "lease-ZL-2846.pdf",
      mediaType: "application/pdf",
      contentBase64: pdfBase64,
    });
    ver = u1.body.result!.structuredContent.case.version;
    const u2 = await client.callTool<{ case: { version: number } }>("upload_attachment", {
      caseId,
      version: ver,
      key: "signedProof",
      fileName: "proof-ZL-2846.pdf",
      mediaType: "application/pdf",
      contentBase64: pdfBase64,
    });
    ver = u2.body.result!.structuredContent.case.version;

    // Agent session drops; applicant resumes on web (simulated via precheck -> requestConfirmation -> browser approve)
    const pc = await client.callTool<{ precheck: { precheckId: string } }>("precheck_case", { caseId, version: ver });
    const conf = await client.callTool<{ confirmation: { confirmationUrl: string; version: number } }>("request_confirmation", {
      caseId,
      version: ver,
      precheckId: pc.body.result!.structuredContent.precheck.precheckId,
    });
    const confirmationId = conf.body.result!.structuredContent.confirmation.confirmationUrl.split("/").pop()!;
    const submitted = service.approveAndSubmitAsBrowser({
      sessionType: "browser",
      principalId: "user_linxia",
      confirmationId,
      version: conf.body.result!.structuredContent.confirmation.version,
      approved: true,
    });
    assert.equal(submitted.status, "SUBMITTED");

    // Reconnected agent reads the same caseId and sees SUBMITTED + 1 receipt
    const reconnected = new McpStreamableHttpClient({
      endpointUrl: `${baseUrl}/mcp`,
      accessToken: "tok_linxia_full",
      tenantOriginHeader: ORIGIN,
    });
    const got = await reconnected.callTool<{ case: { caseId: string; status: string; receipts: { receiptId: string }[] } }>(
      "get_case",
      { caseId },
    );
    assert.equal(got.body.result?.structuredContent.case.caseId, caseId);
    assert.equal(got.body.result?.structuredContent.case.status, "SUBMITTED");
    assert.equal(got.body.result?.structuredContent.case.receipts.length, 1);
  });

  it("AF-041: unconfigured agent auth or disabled MCP channel blocks immediately while web manifest stays intact", async () => {
    const client = new McpStreamableHttpClient({
      endpointUrl: `${baseUrl}/mcp`,
      accessToken: "tok_linxia_full",
      tenantOriginHeader: ORIGIN,
    });

    // Unconfigured auth -> 503
    service.setTenantFlags(ORIGIN, { authConfigured: false });
    const unconf = await client.listTools();
    assert.equal(unconf.status, 503);

    // Configured auth + disabled MCP -> 403
    service.setTenantFlags(ORIGIN, { authConfigured: true, mcpEnabled: false });
    const disabled = await client.listTools();
    assert.equal(disabled.status, 403);

    // Web manifest remains reachable
    const webManifest = await fetch(`${baseUrl}/api/v1/forms/relocation/manifest`, {
      headers: { "x-a2aform-origin": ORIGIN },
    });
    assert.equal(webManifest.status, 200);
  });
});
