// Server-rendered SPA shell: <html lang> follows a supported ?lang= before the app loads.
import assert from "node:assert/strict";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import worker from "./index.ts";
import { applySpaHtmlLang, chooseSpaHtmlLang } from "./router.ts";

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
    it(`${page}: unsupported or empty ?lang= keeps the default shell`, async () => {
      // A ?lang= that is present but not supported keeps the previous behaviour (zh-CN),
      // whatever Accept-Language or the saved-preference cookie says.
      for (const q of ["?lang=", "?lang=fr", "?lang=EN", "?lang=zh", "?lang=%22%3E"]) {
        const r = await get(page + q, {
          headers: { accept: "text/html", "accept-language": "ja", cookie: "a2aform_locale=es" },
        });
        assert.equal(r.status, 200, page + q);
        assert.equal(r.body.includes('<html lang="zh-CN">'), true, `${page}${q}`);
      }
    });

    it(`${page}: without ?lang= the served shell follows Accept-Language`, async () => {
      for (const q of ["", "?other=en"]) {
        const r = await get(page + q, { headers: { accept: "text/html", "accept-language": "ja" } });
        assert.equal(r.status, 200, page + q);
        assert.equal(langOf(r.body), "ja", `${page}${q}`);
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

async function getShell(path: string, headers: Record<string, string> = {}) {
  return get(path, { headers: { accept: "text/html", ...headers } });
}
const varyOf = (h: Headers) => (h.get("vary") ?? "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean);
const LOCALES = ["zh-CN", "en", "ja", "es"] as const;
// applicant form, home, confirmation, status (my cases), staff, admin
const SHELL_PAGES = ["/", "/f/relocation", "/confirm/abc123", "/me/cases", "/staff/inbox", "/staff/cases/c_1", "/admin/forms", "/admin/forms/relocation"];

describe("initial <html lang> without ?lang=", () => {
  for (const page of SHELL_PAGES) {
    it(`${page}: Accept-Language decides when there is no saved preference`, async () => {
      const cases: [string | undefined, string][] = [
        [undefined, "zh-CN"],
        ["zh-CN", "zh-CN"],
        ["zh", "zh-CN"],
        ["en", "en"],
        ["en-US,en;q=0.9", "en"],
        ["ja", "ja"],
        ["ja-JP", "ja"],
        ["es", "es"],
        ["es-MX,es;q=0.9", "es"],
        ["fr-FR,fr;q=0.9", "zh-CN"],
        ["fr,ja;q=0.8,en;q=0.5", "ja"],
        ["en;q=0.2,es;q=0.9", "es"],
        ["ja;q=0,en;q=0.5", "en"],
      ];
      for (const [al, want] of cases) {
        const r = await getShell(page, al ? { "accept-language": al } : {});
        assert.equal(r.status, 200, page);
        assert.equal(langOf(r.body), want, `${page} Accept-Language=${al}`);
        assert.equal(r.headers.get("cache-control"), "no-store");
        const vary = varyOf(r.headers);
        assert.ok(vary.includes("accept-language"), `${page} Vary=${vary}`);
        assert.ok(vary.includes("cookie"), `${page} Vary=${vary}`);
        assert.match(r.body, /<div id="root"><\/div>/);
      }
    });

    it(`${page}: saved preference cookie wins over Accept-Language`, async () => {
      for (const saved of LOCALES) {
        for (const al of ["zh-CN", "en", "ja", "es", "fr"]) {
          const r = await getShell(page, { cookie: `a2aform_locale=${saved}`, "accept-language": al });
          assert.equal(langOf(r.body), saved, `${page} cookie=${saved} Accept-Language=${al}`);
          const vary = varyOf(r.headers);
          assert.ok(vary.includes("cookie"), `${page} Vary=${vary}`);
        }
        // cookie among other cookies
        const r2 = await getShell(page, { cookie: `other=1; a2aform_locale=${saved}; x=y`, "accept-language": "fr" });
        assert.equal(langOf(r2.body), saved, `${page} cookie list ${saved}`);
      }
    });

    it(`${page}: unsupported or malformed cookie falls back to Accept-Language`, async () => {
      for (const cookie of ["a2aform_locale=fr", "a2aform_locale=EN", "a2aform_locale=", "a2aform_locale=%E0%A4%A", "a2aform_locale=%22%3E%3Cscript%3E", "xa2aform_locale=ja", "a2aform_locale_x=ja"]) {
        const r = await getShell(page, { cookie, "accept-language": "es" });
        assert.equal(langOf(r.body), "es", `${page} ${cookie}`);
      }
    });

    it(`${page}: explicit ?lang= still wins over cookie and Accept-Language`, async () => {
      for (const l of LOCALES) {
        for (const saved of LOCALES) {
          const r = await getShell(`${page}?lang=${l}`, { cookie: `a2aform_locale=${saved}`, "accept-language": "ja" });
          assert.equal(langOf(r.body), l, `${page}?lang=${l} cookie=${saved}`);
          assert.equal(r.headers.get("vary"), null, `${page}?lang=${l} keeps headers unchanged`);
        }
      }
      for (const q of ["?lang=fr", "?lang=EN", "?lang="]) {
        const r = await getShell(page + q, { cookie: "a2aform_locale=ja", "accept-language": "es" });
        assert.equal(langOf(r.body), "zh-CN", `${page}${q}`);
        assert.equal(r.headers.get("vary"), null, `${page}${q}`);
      }
    });
  }

  it("form link keeps discovery tags when the language comes from cookie or Accept-Language", async () => {
    const a = await getShell("/f/relocation", { cookie: "a2aform_locale=es" });
    assert.equal(langOf(a.body), "es");
    assert.match(a.body, /<link rel="alternate"/);
    assert.match(a.headers.get("link") ?? "", /manifest/);
    const b = await getShell("/f/relocation", { "accept-language": "ja" });
    assert.equal(langOf(b.body), "ja");
    assert.match(b.body, /<link rel="mcp"/);
  });

  it("static assets are not rewritten and get no language Vary", async () => {
    const a = await getShell("/assets/index-abc.js", { "accept-language": "ja", cookie: "a2aform_locale=es" });
    assert.equal(a.status, 200);
    assert.equal(a.body, "console.log(1)");
    assert.equal(a.headers.get("vary"), null);
  });

  it("chooseSpaHtmlLang reports the precedence and the headers it depends on", async () => {
    const pick = (path: string, h: Record<string, string> = {}) =>
      chooseSpaHtmlLang(new URL(HOST + path), new Headers(h));
    assert.deepEqual(pick("/?lang=en", { cookie: "a2aform_locale=ja", "accept-language": "es" }), { lang: "en", vary: [] });
    assert.deepEqual(pick("/?lang=de", { "accept-language": "es" }), { lang: "zh-CN", vary: [] });
    assert.deepEqual(pick("/", { cookie: "a2aform_locale=ja", "accept-language": "es" }), { lang: "ja", vary: ["Cookie"] });
    assert.deepEqual(pick("/", { "accept-language": "es" }), { lang: "es", vary: ["Cookie", "Accept-Language"] });
    assert.deepEqual(pick("/"), { lang: "zh-CN", vary: ["Cookie", "Accept-Language"] });
  });
});
