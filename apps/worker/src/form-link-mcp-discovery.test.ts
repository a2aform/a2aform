// Ordinary form link -> MCP discovery.
// A generic MCP client given only https://host/f/{slug} POSTs Streamable HTTP JSON-RPC to that
// URL. The form link serves those requests with the same MCP handler as /mcp, on the same
// verified origin. Browsers still get HTML, and other POSTs still get 405.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import worker from "./index.ts";
import { AssistantDiscoveryClient } from "../../../integrations/discovery/assistant-client.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../../..");
const HOST = "https://forms.qingyu.example";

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
      ('forms.qingyu.example', 't_qingyu', 'ACTIVE', ${now}, 'tok', 1),
      ('other.example', 't_other', 'ACTIVE', ${now}, 'tok', 1),
      ('unmapped.example', 't_qingyu', 'PENDING', NULL, 'tok', 0);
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

const assets = {
  async fetch(req: Request) {
    const u = new URL(req.url);
    if (u.pathname === "/index.html" || u.pathname.startsWith("/f/")) {
      return new Response("<!doctype html><html><head><title>form</title></head><body><h1>form</h1></body></html>", {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    return new Response("not found", { status: 404 });
  },
};

function setup(extra: Record<string, unknown> = {}) {
  const db = makeDb();
  const env = {
    DB: db as unknown as WorkerEnv["DB"],
    ASSETS: assets,
    APP_ENV: "staging",
    CORE_SHA: "test",
    ...extra,
  } as unknown as WorkerEnv;
  return { db, env };
}

async function call(h: ReturnType<typeof setup>, url: string, init: RequestInit = {}) {
  const res = await worker.fetch!(new Request(url, init) as unknown as CfReq, h.env, dummyCtx);
  return { status: res.status, headers: res.headers, raw: await res.text() };
}

const MCP_HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream" };

function rpc(method: string, params?: unknown, id = 1) {
  return JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) });
}

async function mcpPost(h: ReturnType<typeof setup>, url: string, body: string, extra: Record<string, string> = {}) {
  return call(h, url, { method: "POST", headers: { ...MCP_HEADERS, ...extra }, body });
}

describe("ordinary form link leads a generic MCP client to MCP", () => {
  it("browser GET /f/{slug} returns HTML and advertises manifest, MCP and Agent Card on the same origin", async () => {
    const h = setup();
    const r = await call(h, `${HOST}/f/relocation`, { headers: { accept: "text/html" } });
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type") ?? "", /text\/html/);
    const link = r.headers.get("link") ?? "";
    assert.ok(link.startsWith('</api/v1/forms/relocation/manifest>; rel="alternate"; type="application/json"'), link);
    assert.ok(link.includes('</mcp>; rel="mcp"'), link);
    assert.ok(link.includes('</.well-known/agent-card.json>; rel="agent-card"'), link);
    assert.ok(!/https?:\/\//.test(link), "advertised links are relative (same origin)");
    assert.match(r.raw, /<link rel="alternate" type="application\/json" href="\/api\/v1\/forms\/relocation\/manifest" \/>/);
    assert.match(r.raw, /<link rel="mcp" href="\/mcp" \/>/);
    assert.match(r.raw, /<link rel="agent-card" type="application\/json" href="\/.well-known\/agent-card.json" \/>/);
  });

  it("manifest lists same-origin relative MCP, A2A and Agent Card endpoints", async () => {
    const h = setup();
    const r = await call(h, `${HOST}/api/v1/forms/relocation/manifest`);
    assert.equal(r.status, 200);
    const m = JSON.parse(r.raw);
    assert.equal(m.slug, "relocation");
    assert.equal(m.formVersion, 3);
    assert.deepEqual(m.endpoints, {
      form: "/f/relocation",
      manifest: "/api/v1/forms/relocation/manifest",
      mcp: "/mcp",
      a2a: "/a2a",
      agentCard: "/.well-known/agent-card.json",
    });
    for (const v of Object.values(m.endpoints as Record<string, string>)) {
      assert.ok(v.startsWith("/") && !v.startsWith("//"), v);
    }
  });

  it("Streamable HTTP POST to the form link is served by MCP exactly like POST /mcp", async () => {
    const h = setup();
    for (const body of [
      rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "0" } }),
      rpc("tools/list"),
      rpc("tools/call", { name: "get_form", arguments: { formUrl: `${HOST}/f/relocation` } }),
    ]) {
      const viaLink = await mcpPost(h, `${HOST}/f/relocation`, body);
      const viaMcp = await mcpPost(h, `${HOST}/mcp`, body);
      assert.equal(viaLink.status, viaMcp.status, body);
      const a = JSON.parse(viaLink.raw);
      const b = JSON.parse(viaMcp.raw);
      assert.deepEqual(a.result ?? a.error, b.result ?? b.error, body);
    }
    const list = JSON.parse((await mcpPost(h, `${HOST}/f/relocation`, rpc("tools/list"))).raw);
    assert.equal(list.result.tools.length, 8);
    const init = await mcpPost(
      h,
      `${HOST}/f/relocation`,
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    );
    assert.equal(init.status, 202);
  });

  it("unauthenticated tools/call through the form link returns 401 with same-origin resource metadata", async () => {
    const h = setup();
    const r = await mcpPost(
      h,
      `${HOST}/f/relocation`,
      rpc("tools/call", { name: "list_my_cases", arguments: { formUrl: `${HOST}/f/relocation` } }),
    );
    assert.equal(r.status, 401);
    assert.match(r.headers.get("www-authenticate") ?? "", new RegExp(`resource_metadata="${HOST}/\\.well-known/oauth-protected-resource"`));
  });

  it("non-MCP POSTs to the form link keep returning 405", async () => {
    const h = setup();
    const plain = await call(h, `${HOST}/f/relocation`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "a=b",
    });
    assert.equal(plain.status, 405);
    const jsonNoSse = await call(h, `${HOST}/f/relocation`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: rpc("tools/list"),
    });
    assert.equal(jsonNoSse.status, 405);
    const put = await call(h, `${HOST}/f/relocation`, { method: "PUT", headers: MCP_HEADERS, body: rpc("tools/list") });
    assert.equal(put.status, 405);
  });

  it("ENABLE_MCP=false disables MCP on the form link as on /mcp", async () => {
    const h = setup({ ENABLE_MCP: "false" });
    const r = await mcpPost(h, `${HOST}/f/relocation`, rpc("tools/list"));
    assert.equal(r.status, 403);
  });

  it("hosted deployment: form link on an unverified host does not serve MCP", async () => {
    const h = setup();
    for (const body of [
      rpc("tools/list"),
      rpc("tools/call", { name: "get_form", arguments: { formUrl: "https://unmapped.example/f/relocation" } }),
    ]) {
      const viaLink = await mcpPost(h, "https://unmapped.example/f/relocation", body);
      const viaMcp = await mcpPost(h, "https://unmapped.example/mcp", body);
      assert.equal(viaLink.status, viaMcp.status, body);
      assert.ok(!viaLink.raw.includes("青屿科技人事部"), viaLink.raw.slice(0, 300));
    }
  });

  it("hosted deployment: a client x-a2aform-origin header cannot pick another tenant through the form link", async () => {
    const h = setup();
    const r = await mcpPost(
      h,
      `${HOST}/f/relocation`,
      rpc("tools/call", { name: "get_form", arguments: { formUrl: `${HOST}/f/relocation` } }),
      { "x-a2aform-origin": "https://other.example" },
    );
    assert.equal(r.status, 200, r.raw.slice(0, 300));
    assert.ok(!r.raw.includes("Other Org HR"), r.raw.slice(0, 300));
  });

  it("formUrl origin checks still apply when MCP is reached through the form link", async () => {
    const h = setup();
    const foreign = await mcpPost(
      h,
      `${HOST}/f/relocation`,
      rpc("tools/call", { name: "get_form", arguments: { formUrl: "https://evil.example/f/relocation" } }),
    );
    const viaMcp = await mcpPost(
      h,
      `${HOST}/mcp`,
      rpc("tools/call", { name: "get_form", arguments: { formUrl: "https://evil.example/f/relocation" } }),
    );
    assert.equal(foreign.status, viaMcp.status);
    assert.equal(foreign.raw.includes("青屿科技人事部"), false);
    const otherTenant = await mcpPost(
      h,
      `${HOST}/f/relocation`,
      rpc("tools/call", { name: "get_form", arguments: { formUrl: "https://other.example/f/relocation" } }),
    );
    assert.ok(!otherTenant.raw.includes("Other Org HR"), otherTenant.raw.slice(0, 300));
    const direct = await mcpPost(
      h,
      `${HOST}/mcp`,
      rpc("tools/call", { name: "get_form", arguments: { formUrl: "https://other.example/f/relocation" } }),
    );
    assert.equal(otherTenant.status, direct.status);
  });

  it("AF-003 regression: reference discovery client still trusts the form link and reads the same-origin manifest", async () => {
    const h = setup();
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input as RequestInfo, init);
      return worker.fetch!(req as unknown as CfReq, h.env, dummyCtx);
    }) as typeof fetch;
    const client = new AssistantDiscoveryClient({ fetchImpl });
    const result = (await client.discover(`${HOST}/f/relocation`)) as unknown as Record<string, unknown>;
    assert.equal(result.trusted ?? result.ok, true, JSON.stringify(result).slice(0, 400));
  });
});
