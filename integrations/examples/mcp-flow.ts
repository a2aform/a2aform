// Runnable Node 24 example: MCP Streamable HTTP flow from receiving a form URL to requesting browser confirmation.
// Run: node integrations/examples/mcp-flow.ts
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  MockA2AFormService,
  handleMcp,
  type AgentWorkerDeps,
} from "../../apps/worker/src/agents/index.ts";
import { A2AFormMcpServer } from "../../packages/adapters/mcp/src/server.ts";
import { McpStreamableHttpClient } from "../../packages/adapters/mcp/src/client.ts";

const ORIGIN = "https://forms.example.org";
const FORM_URL = `${ORIGIN}/f/relocation`;

const service = new MockA2AFormService();
service.registerGrant({
  token: "demo_mcp_token_linxia",
  grantId: "grant_demo_mcp",
  tenantId: "tenant_qingyu",
  principalId: "user_linxia",
  clientId: "example-mcp-client",
  scopes: ["form.read", "case.read", "case.write", "attachment.write", "case.check", "confirmation.request"],
  allowedFormSlugs: ["relocation"],
  revoked: false,
});

const deps: AgentWorkerDeps = {
  domains: service,
  auth: service,
  cases: service,
  mcpServer: new A2AFormMcpServer({ domains: service, auth: service, cases: service }),
};

const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.from(c));
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === "string") headers.set(k, v);
  }
  const webReq = new Request(`http://127.0.0.1${req.url ?? "/"}`, {
    method: req.method,
    headers,
    body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
  });
  const webRes = await handleMcp(webReq, deps);
  res.statusCode = webRes.status;
  webRes.headers.forEach((v, k) => res.setHeader(k, v));
  res.end(Buffer.from(await webRes.arrayBuffer()));
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const { port } = server.address() as AddressInfo;

try {
  const client = new McpStreamableHttpClient({
    endpointUrl: `http://127.0.0.1:${port}/mcp`,
    accessToken: "demo_mcp_token_linxia",
    tenantOriginHeader: ORIGIN,
    locale: "zh-CN",
  });

  await client.initialize();
  const tools = await client.listTools();
  console.log("Tools exposed:", tools.body.result?.tools.map((t) => t.name));

  const form = await client.callTool<{ manifest: { formVersion: number; title: string } }>("get_form", {
    formUrl: FORM_URL,
    locale: "zh-CN",
  });
  const formVersion = form.body.result!.structuredContent.manifest.formVersion;

  const created = await client.callTool<{ case: { caseId: string; version: number } }>("create_case", {
    formUrl: FORM_URL,
    formVersion,
  });
  const caseId = created.body.result!.structuredContent.case.caseId;
  let version = created.body.result!.structuredContent.case.version;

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
  version = patched.body.result!.structuredContent.case.version;

  const pdfBase64 = Buffer.from("%PDF-1.4 synthetic-demo").toString("base64");
  const u1 = await client.callTool<{ case: { version: number } }>("upload_attachment", {
    caseId,
    version,
    key: "leasePages",
    fileName: "lease-ZL-2846.pdf",
    mediaType: "application/pdf",
    contentBase64: pdfBase64,
  });
  version = u1.body.result!.structuredContent.case.version;

  const u2 = await client.callTool<{ case: { version: number } }>("upload_attachment", {
    caseId,
    version,
    key: "signedProof",
    fileName: "proof-ZL-2846.pdf",
    mediaType: "application/pdf",
    contentBase64: pdfBase64,
  });
  version = u2.body.result!.structuredContent.case.version;

  const precheck = await client.callTool<{ precheck: { precheckId: string; passed: boolean } }>("precheck_case", {
    caseId,
    version,
    locale: "zh-CN",
  });
  const confirmation = await client.callTool<{ confirmation: { confirmationUrl: string; status: string } }>(
    "request_confirmation",
    {
      caseId,
      version,
      precheckId: precheck.body.result!.structuredContent.precheck.precheckId,
    },
  );

  console.log("Ready for applicant browser confirmation:", confirmation.body.result?.structuredContent.confirmation);
} finally {
  server.close();
}
