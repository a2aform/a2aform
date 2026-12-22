// Runnable Node 24 example: A2A v1.0.1 discovery, INPUT_REQUIRED supplement, AUTH_REQUIRED, and T2 correction.
// Run: node integrations/examples/a2a-flow.ts
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  MockA2AFormService,
  agentCard,
  handleA2A,
  type AgentWorkerDeps,
} from "../../apps/worker/src/agents/index.ts";
import { A2AFormProtocolServer } from "../../packages/adapters/a2a/src/server.ts";
import { A2AClient } from "../../packages/adapters/a2a/src/client.ts";
import type { A2ADataPart } from "../../packages/adapters/a2a/src/types.ts";

const ORIGIN = "https://forms.example.org";
const FORM_URL = `${ORIGIN}/f/relocation`;

const service = new MockA2AFormService();
service.registerGrant({
  token: "demo_a2a_token_linxia",
  grantId: "grant_demo_a2a",
  tenantId: "tenant_qingyu",
  principalId: "user_linxia",
  clientId: "example-a2a-client",
  scopes: ["form.read", "case.read", "case.write", "attachment.write", "case.check", "confirmation.request"],
  allowedFormSlugs: ["relocation"],
  revoked: false,
});

const deps: AgentWorkerDeps = {
  domains: service,
  auth: service,
  cases: service,
  a2aServer: new A2AFormProtocolServer({ domains: service, auth: service, cases: service }),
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
    body: req.method === "GET" ? undefined : Buffer.concat(chunks),
  });
  const webRes =
    req.url === "/.well-known/agent-card.json"
      ? await agentCard(webReq, deps)
      : await handleA2A(webReq, deps);
  res.statusCode = webRes.status;
  webRes.headers.forEach((v, k) => res.setHeader(k, v));
  res.end(Buffer.from(await webRes.arrayBuffer()));
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const { port } = server.address() as AddressInfo;

try {
  const client = new A2AClient({
    baseUrl: `http://127.0.0.1:${port}`,
    accessToken: "demo_a2a_token_linxia",
    tenantOriginHeader: ORIGIN,
    locale: "zh-CN",
  });

  const card = await client.fetchAgentCard();
  console.log("Agent Card skills:", card.card?.skills.map((s) => s.id));

  const pdfBase64 = Buffer.from("%PDF-1.4 synthetic-demo").toString("base64");
  const t1 = (
    await client.sendMessage({
      payload: {
        profile: "a2a-form/0.1",
        action: "prepare_form",
        formUrl: FORM_URL,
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
    })
  ).body.result!.task;

  const d1 = (t1.status.message!.parts[0] as A2ADataPart).data as { caseId: string };
  console.log("Step 1 state (missing signedProof):", t1.status.state, "caseId:", d1.caseId);

  const t1Sup = (
    await client.sendMessage({
      contextId: t1.contextId,
      taskId: t1.id,
      payload: {
        profile: "a2a-form/0.1",
        action: "prepare_form",
        caseId: d1.caseId,
        attachment: {
          key: "signedProof",
          fileName: "proof-ZL-2846.pdf",
          mediaType: "application/pdf",
          contentBase64: pdfBase64,
        },
      },
    })
  ).body.result!.task;

  const d2 = (t1Sup.status.message!.parts[0] as A2ADataPart).data as {
    version: number;
    precheck: { precheckId: string };
  };
  const t1Auth = (
    await client.sendMessage({
      contextId: t1.contextId,
      taskId: t1.id,
      payload: {
        profile: "a2a-form/0.1",
        action: "request_confirmation",
        caseId: d1.caseId,
        version: d2.version,
        precheckId: d2.precheck.precheckId,
      },
    })
  ).body.result!.task;

  console.log("Step 3 state (awaiting browser confirmation):", t1Auth.status.state);
} finally {
  server.close();
}
