// Regression: MCP and A2A must reject a formUrl whose origin is neither the origin the
// request arrived on nor a verified ACTIVE domain of the same tenant.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import { createIntegratedWorkerHandler } from "./wiring.ts";
import { sha256Base64Url } from "../../../packages/adapters/identity/src/pkce-oidc.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../../..");

function makeDb(): SqliteD1Database {
  const db = new SqliteD1Database(":memory:");
  applyMigrations(db, resolve(ROOT, "migrations/d1"));
  const now = 1_766_390_400;
  const manifestZh = JSON.parse(readFileSync(resolve(ROOT, "fixtures/manifest.zh-CN.json"), "utf8"));
  db.raw.exec(`
    INSERT INTO tenants (tenant_id, display_name, enabled, policy_json) VALUES
      ('t_qingyu', 'Qingyu Tech', 1, '{}'),
      ('t_other', 'Other Org', 1, '{}');
    INSERT INTO tenant_hosts (hostname, tenant_id, state, verified_at, verification_token, https_enabled) VALUES
      ('localhost', 't_qingyu', 'ACTIVE', ${now}, 'tok', 1),
      ('127.0.0.1', 't_qingyu', 'ACTIVE', ${now}, 'tok', 1),
      ('forms.qingyu.example', 't_qingyu', 'ACTIVE', ${now}, 'tok', 1),
      ('apply.qingyu.example', 't_qingyu', 'ACTIVE', ${now}, 'tok', 1),
      ('pending.qingyu.example', 't_qingyu', 'PENDING', NULL, 'tok', 1),
      ('other.example', 't_other', 'ACTIVE', ${now}, 'tok', 1);
    INSERT INTO principals (tenant_id, principal_id, kind) VALUES ('t_qingyu', 'u_linxia', 'USER'), ('t_other', 'r_other', 'USER');
    INSERT INTO forms (tenant_id, form_id, slug, enabled, mcp_enabled, a2a_enabled) VALUES
      ('t_qingyu', 'form_relocation', 'relocation', 1, 1, 1),
      ('t_other', 'form_other_relocation', 'relocation', 1, 1, 1);
  `);
  const ins = db.raw.prepare(
    "INSERT INTO form_versions (tenant_id, form_id, form_version, definition_json, published_at) VALUES (?, ?, ?, ?, ?)",
  );
  ins.run("t_qingyu", "form_relocation", 3, JSON.stringify(manifestZh), now);
  ins.run("t_other", "form_other_relocation", 3, JSON.stringify({ ...manifestZh, recipient: "Other Org HR" }), now);
  return db;
}

type CfReq = Parameters<NonNullable<ExportedHandler<WorkerEnv>["fetch"]>>[0];
const dummyCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

const TOKEN = "a2a_at_formurl_origin_test_token";

async function setup(appEnv: string) {
  const db = makeDb();
  const hash = await sha256Base64Url(TOKEN);
  db.raw.exec(`
    INSERT INTO agent_grants (tenant_id, grant_id, client_id, applicant_id, form_id, scope_json, expires_at, revoked_at) VALUES
      ('t_qingyu', 'g_test', 'client_test', 'u_linxia', 'form_relocation', '{"scopes":["form.read","case.read","case.write"],"formSlug":"relocation"}', 4102444800000, NULL);
    INSERT INTO oauth_access_tokens (token_hash, tenant_id, grant_id, expires_at, revoked_at) VALUES ('${hash}', 't_qingyu', 'g_test', 4102444800000, NULL);
  `);
  const handler = createIntegratedWorkerHandler({ d1Override: db });
  const env = { DB: db as unknown as WorkerEnv["DB"], APP_ENV: appEnv } as unknown as WorkerEnv;
  return { handler, env };
}

interface Outcome {
  status: number;
  code?: string;
  formUrl?: string;
  raw: string;
}

async function mcpGetForm(
  h: Awaited<ReturnType<typeof setup>>,
  endpoint: string,
  formUrl: string,
  tool = "get_form",
  extra: Record<string, string> = {},
): Promise<Outcome> {
  const args: Record<string, unknown> = { formUrl };
  if (tool === "create_case") Object.assign(args, { formVersion: 3, intentId: `intent-${Math.random().toString(36).slice(2)}-xxxx` });
  const res = await h.handler.fetch!(
    new Request(`${endpoint}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${TOKEN}`, ...extra },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
    }) as unknown as CfReq,
    h.env,
    dummyCtx,
  );
  const raw = await res.text();
  const j = JSON.parse(raw) as { result?: { isError?: boolean; structuredContent?: Record<string, unknown> }; error?: { data?: { code?: string } } };
  const sc = j.result?.structuredContent ?? {};
  const code = j.error?.data?.code ?? (j.result?.isError ? (sc.code as string) : undefined);
  return { status: res.status, code, formUrl: sc.formUrl as string | undefined, raw };
}

async function a2aGetForm(h: Awaited<ReturnType<typeof setup>>, endpoint: string, formUrl: string, extra: Record<string, string> = {}): Promise<Outcome> {
  const res = await h.handler.fetch!(
    new Request(`${endpoint}/a2a`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, ...extra },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "message/send",
        params: { message: { messageId: "m1", role: "ROLE_USER", parts: [{ kind: "data", data: { profile: "a2a-form/0.1", action: "get_form", formUrl } }] } },
      }),
    }) as unknown as CfReq,
    h.env,
    dummyCtx,
  );
  const raw = await res.text();
  const j = JSON.parse(raw) as { error?: { data?: { code?: string } } };
  const m = raw.match(/"formUrl":"([^"]+)"/);
  return { status: res.status, code: j.error?.data?.code, formUrl: m?.[1], raw };
}

const REJECT = "FORM_URL_ORIGIN_NOT_ALLOWED";

describe("formUrl origin binding for MCP and A2A", () => {
  it("local deployment: accepts same-origin and same-port verified loopback alias", async () => {
    const h = await setup("local");
    for (const u of ["http://127.0.0.1:8793/f/relocation", "http://localhost:8793/f/relocation"]) {
      const m = await mcpGetForm(h, "http://127.0.0.1:8793", u);
      assert.equal(m.code, undefined, `MCP ${u}: ${m.raw.slice(0, 300)}`);
      assert.equal(m.formUrl, u);
      const a = await a2aGetForm(h, "http://127.0.0.1:8793", u);
      assert.equal(a.code, undefined, `A2A ${u}: ${a.raw.slice(0, 300)}`);
      assert.equal(a.formUrl, u);
    }
  });

  it("local deployment: rejects foreign-origin, other-port and foreign-https formUrl on MCP tools", async () => {
    const h = await setup("local");
    for (const tool of ["get_form", "list_my_cases", "create_case"]) {
      for (const u of [
        "http://127.0.0.1:8798/f/relocation",
        "http://localhost:9999/f/relocation",
        "https://evil.example/f/relocation",
        "https://other.example/f/relocation",
        "https://pending.qingyu.example/f/relocation",
      ]) {
        const m = await mcpGetForm(h, "http://127.0.0.1:8793", u, tool);
        assert.equal(m.code, REJECT, `MCP ${tool} ${u}: ${m.raw.slice(0, 300)}`);
        assert.ok(!m.raw.includes(new URL(u).origin) || tool !== "get_form" || m.code === REJECT, "foreign origin must not be echoed as formUrl");
        assert.equal(m.formUrl, undefined);
      }
    }
  });

  it("local deployment: rejects foreign-origin formUrl on A2A and ignores spoofed x-a2aform-origin", async () => {
    const h = await setup("local");
    for (const u of ["http://127.0.0.1:8798/f/relocation", "https://evil.example/f/relocation", "https://other.example/f/relocation"]) {
      const a = await a2aGetForm(h, "http://127.0.0.1:8793", u);
      assert.equal(a.code, REJECT, `A2A ${u}: ${a.raw.slice(0, 300)}`);
      assert.equal(a.formUrl, undefined);
    }
    const spoof = await a2aGetForm(h, "http://127.0.0.1:8793", "https://evil.example/f/relocation", { "x-a2aform-origin": "https://evil.example" });
    assert.equal(spoof.formUrl, undefined);
    const spoofM = await mcpGetForm(h, "http://127.0.0.1:8793", "https://evil.example/f/relocation", "get_form", { "x-a2aform-origin": "https://evil.example" });
    assert.equal(spoofM.code, REJECT, spoofM.raw.slice(0, 300));
  });

  it("hosted deployment: accepts own origin and another verified active domain of the same tenant", async () => {
    const h = await setup("production");
    for (const u of ["https://forms.qingyu.example/f/relocation", "https://apply.qingyu.example/f/relocation"]) {
      const m = await mcpGetForm(h, "https://forms.qingyu.example", u);
      assert.equal(m.code, undefined, `MCP ${u}: ${m.raw.slice(0, 300)}`);
      assert.equal(m.formUrl, u);
      const a = await a2aGetForm(h, "https://forms.qingyu.example", u);
      assert.equal(a.code, undefined, `A2A ${u}: ${a.raw.slice(0, 300)}`);
      assert.equal(a.formUrl, u);
    }
  });

  it("hosted deployment: rejects foreign, other-tenant and pending domains on MCP and A2A", async () => {
    const h = await setup("production");
    for (const u of ["https://evil.example/f/relocation", "https://other.example/f/relocation", "https://pending.qingyu.example/f/relocation"]) {
      for (const tool of ["get_form", "list_my_cases", "create_case"]) {
        const m = await mcpGetForm(h, "https://forms.qingyu.example", u, tool);
        assert.equal(m.code, REJECT, `MCP ${tool} ${u}: ${m.raw.slice(0, 300)}`);
        assert.equal(m.formUrl, undefined);
      }
      const a = await a2aGetForm(h, "https://forms.qingyu.example", u);
      assert.equal(a.code, REJECT, `A2A ${u}: ${a.raw.slice(0, 300)}`);
      assert.equal(a.formUrl, undefined);
    }
  });
});
