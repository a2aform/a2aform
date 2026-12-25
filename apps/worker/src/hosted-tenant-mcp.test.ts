// Regression: on hosted deployments (APP_ENV !== "local") anonymous MCP get_form must resolve
// the tenant from the verified host table, not from a fixed "t_default" tenant. Also, a
// client-supplied x-a2aform-origin header must not choose the tenant or the advertised origin.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import worker from "./index.ts";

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
      ('forms.qingyu.example', 't_qingyu', 'ACTIVE', ${now}, 'tok', 1),
      ('apply.qingyu.example', 't_qingyu', 'ACTIVE', ${now}, 'tok', 1),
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

function setup(appEnv: string) {
  const db = makeDb();
  const env = { DB: db as unknown as WorkerEnv["DB"], APP_ENV: appEnv, CORE_SHA: "test" } as unknown as WorkerEnv;
  return { env };
}

async function call(h: ReturnType<typeof setup>, url: string, init: RequestInit) {
  const res = await worker.fetch!(new Request(url, init) as unknown as CfReq, h.env, dummyCtx);
  return { status: res.status, headers: res.headers, raw: await res.text() };
}

async function mcpGetForm(
  h: ReturnType<typeof setup>,
  origin: string,
  formUrl: string,
  extra: Record<string, string> = {},
) {
  const r = await call(h, `${origin}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", ...extra },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "get_form", arguments: { formUrl } },
    }),
  });
  const j = JSON.parse(r.raw) as {
    result?: { isError?: boolean; structuredContent?: Record<string, unknown> };
    error?: { data?: { code?: string } };
  };
  const sc = j.result?.structuredContent ?? {};
  const code = j.error?.data?.code ?? (j.result?.isError ? (sc.code as string) : undefined);
  const manifest = sc.manifest as { recipient?: string } | undefined;
  return { status: r.status, code, formUrl: sc.formUrl as string | undefined, recipient: manifest?.recipient, raw: r.raw };
}

describe("hosted tenant resolution for anonymous MCP get_form", () => {
  it("staging-like deployment: anonymous get_form on the verified host returns the published form", async () => {
    const h = setup("staging");
    const m = await mcpGetForm(h, "https://forms.qingyu.example", "https://forms.qingyu.example/f/relocation");
    assert.equal(m.code, undefined, m.raw.slice(0, 300));
    assert.equal(m.recipient, "青屿科技人事部");
  });

  it("hosted deployment: anonymous get_form via another verified domain of the same tenant works", async () => {
    const h = setup("production");
    const m = await mcpGetForm(h, "https://apply.qingyu.example", "https://forms.qingyu.example/f/relocation");
    assert.equal(m.code, undefined, m.raw.slice(0, 300));
    assert.equal(m.formUrl, "https://forms.qingyu.example/f/relocation");
  });

  it("hosted deployment: anonymous get_form on another tenant's host reads only that tenant's form", async () => {
    const h = setup("staging");
    const m = await mcpGetForm(h, "https://other.example", "https://other.example/f/relocation");
    assert.equal(m.code, undefined, m.raw.slice(0, 300));
    assert.equal(m.recipient, "Other Org HR");
  });

  it("hosted deployment: foreign and other-tenant formUrl stay rejected with FORM_URL_ORIGIN_NOT_ALLOWED", async () => {
    const h = setup("staging");
    for (const u of ["https://evil.example/f/relocation", "https://other.example/f/relocation"]) {
      const m = await mcpGetForm(h, "https://forms.qingyu.example", u);
      assert.equal(m.code, "FORM_URL_ORIGIN_NOT_ALLOWED", `${u}: ${m.raw.slice(0, 300)}`);
    }
  });

  it("hosted deployment: spoofed x-a2aform-origin cannot switch tenant or metadata origin", async () => {
    const h = setup("staging");
    const m = await mcpGetForm(h, "https://forms.qingyu.example", "https://forms.qingyu.example/f/relocation", {
      "x-a2aform-origin": "https://other.example",
    });
    assert.equal(m.code, undefined, m.raw.slice(0, 300));
    assert.equal(m.recipient, "青屿科技人事部");
    const prm = await call(h, "https://forms.qingyu.example/.well-known/oauth-protected-resource", {
      headers: { "x-a2aform-origin": "https://evil.example" },
    });
    assert.equal(prm.status, 200);
    assert.ok(!prm.raw.includes("evil.example"), prm.raw);
    assert.ok(prm.raw.includes('"resource":"https://forms.qingyu.example"'), prm.raw);
  });

  it("hosted deployment: request on an unverified host is not served a tenant's form", async () => {
    const h = setup("staging");
    const m = await mcpGetForm(h, "https://unmapped.example", "https://unmapped.example/f/relocation");
    assert.notEqual(m.recipient, "青屿科技人事部", m.raw.slice(0, 300));
  });
});
