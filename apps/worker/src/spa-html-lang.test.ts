// Server-rendered SPA shell: <html lang> follows a supported ?lang= before the app loads.
import assert from "node:assert/strict";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import worker from "./index.ts";
import { applySpaHtmlLang } from "./router.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const HOST = "https://forms.qingyu.example";
const SHELL =
  '<!doctype html>\n<html lang="zh-CN">\n  <head>\n    <meta charset="UTF-8" />\n    <title>A2A Form</title>\n  </head>\n  <body>\n    <div id="root"></div>\n  </body>\n</html>\n';

function setup() {
  const db = new SqliteD1Database(":memory:");
  applyMigrations(db, resolve(ROOT, "migrations/d1"));
  const now = 1_766_390_400;
  db.raw.exec(`
    INSERT INTO tenants (tenant_id, display_name, enabled, policy_json) VALUES ('t_qingyu', 'Qingyu Tech', 1, '{}');
    INSERT INTO tenant_hosts (hostname, tenant_id, state, verified_at, verification_token, https_enabled) VALUES
      ('forms.qingyu.example', 't_qingyu', 'ACTIVE', ${now}, 'tok', 1);
  `);
  const assets = {
    async fetch(req: Request) {
      const u = new URL(req.url);
      if (u.pathname === "/index.html") {
        return new Response(SHELL, { headers: { "content-type": "text/html; charset=utf-8", etag: '"shell"' } });
      }
      if (u.pathname.startsWith("/assets/")) {
        return new Response("console.log(1)", { headers: { "content-type": "text/javascript" } });
      }
      return new Response("not found", { status: 404 });
    },
  };
  return { DB: db as unknown as WorkerEnv["DB"], ASSETS: assets, APP_ENV: "staging", CORE_SHA: "test" } as unknown as WorkerEnv;
}

const env = setup();
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
async function get(path: string, init: RequestInit = {}) {
  const res = await worker.fetch!(new Request(HOST + path, init) as never, env, ctx);
  return { status: res.status, headers: res.headers, body: await res.text() };
}
const langOf = (html: string) => html.match(/<html[^>]*\slang="([^"]*)"/)?.[1];

const PAGES = ["/", "/f/relocation", "/f/no-such-form", "/me/cases", "/staff/inbox", "/admin/forms", "/admin/forms/relocation", "/confirm/abc123"];

describe("SPA shell <html lang> follows ?lang=", () => {
  for (const page of PAGES) {
    it(`${page}: supported ?lang= is written into the served HTML`, async () => {
      for (const l of ["zh-CN", "en", "ja", "es"]) {
        const r = await get(`${page}?lang=${l}`, { headers: { accept: "text/html" } });
        assert.equal(r.status, 200, page);
        assert.equal(langOf(r.body), l, `${page} ?lang=${l}`);
        assert.equal(r.headers.get("cache-control"), "no-store");
        assert.match(r.body, /<div id="root"><\/div>/);
      }
    });
    it(`${page}: no or unsupported ?lang= keeps the default shell`, async () => {
      for (const q of ["", "?lang=", "?lang=fr", "?lang=EN", "?lang=zh", "?lang=%22%3E", "?other=en"]) {
        const r = await get(page + q, { headers: { accept: "text/html", "accept-language": "ja" } });
        assert.equal(r.status, 200, page + q);
        assert.equal(r.body.includes('<html lang="zh-CN">'), true, `${page}${q}`);
      }
    });
  }

  it("form link keeps its discovery link tags and headers", async () => {
    const r = await get("/f/relocation?lang=ja", { headers: { accept: "text/html" } });
    assert.match(r.body, /<link rel="alternate"/);
    assert.match(r.headers.get("link") ?? "", /manifest/);
    assert.equal(langOf(r.body), "ja");
  });

  it("static assets and API routes are not affected", async () => {
    const a = await get("/assets/index-abc.js?lang=en");
    assert.equal(a.status, 200);
    assert.equal(a.body, "console.log(1)");
    const api = await get("/api/v1/nope?lang=en");
    assert.equal(api.status, 404);
    assert.match(api.headers.get("content-type") ?? "", /json/);
    const mcpPost = await get("/f/relocation?lang=en", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.match(mcpPost.headers.get("content-type") ?? "", /json/);
  });

  it("applySpaHtmlLang only rewrites supported values", () => {
    assert.equal(applySpaHtmlLang(SHELL, "es").includes('<html lang="es">'), true);
    assert.equal(applySpaHtmlLang(SHELL, null), SHELL);
    assert.equal(applySpaHtmlLang(SHELL, "de"), SHELL);
    assert.equal(applySpaHtmlLang(SHELL, '"><script>'), SHELL);
    assert.equal(applySpaHtmlLang('<html dir="ltr" lang="zh-CN">', "ja"), '<html dir="ltr" lang="ja">');
  });
});
