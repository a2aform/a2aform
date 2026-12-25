// Round 20: relocation wording is decided by form identity (slug), not by legacy relocation rule
// types. A custom form created from the relocation template under another slug must not be reported
// as a relocation form to the staff console, and must not receive the seeded relocation display
// mapping. The built-in relocation forms keep their behaviour. Fictional data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import { staffFormInfo, seededRelocationTitle } from "../../../packages/adapters/d1/src/staff-form-info.ts";
import { withSeededRelocationLocales } from "../../../packages/forms/src/seeded-relocation-locales.ts";
import { isRelocationFormSlug } from "../../../packages/forms/src/relocation-identity.ts";
import worker from "./index.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const ORIGIN = "http://127.0.0.1:8787";

function seeded(): SqliteD1Database {
  const db = new SqliteD1Database(":memory:");
  applyMigrations(db, resolve(ROOT, "migrations/d1"));
  db.raw.exec(readFileSync(resolve(ROOT, "scripts/local/seed-local.sql"), "utf8"));
  return db;
}
function envOf(db: SqliteD1Database): WorkerEnv {
  return { CORE_SHA: "test", APP_ENV: "local", APP_ORIGIN: ORIGIN, DB: db as unknown as WorkerEnv["DB"] } as WorkerEnv;
}
interface Session { cookie: string; csrf: string }
async function call(db: SqliteD1Database, method: string, path: string, opts: { session?: Session; body?: unknown; lang?: string } = {}) {
  const headers: Record<string, string> = { accept: "application/json" };
  if (opts.session) {
    headers.cookie = opts.session.cookie;
    if (method !== "GET") { headers["x-csrf-token"] = opts.session.csrf; headers.origin = ORIGIN; }
  }
  if (opts.lang) headers["accept-language"] = opts.lang;
  let body: string | undefined;
  if (opts.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(opts.body); }
  if (["POST", "PATCH", "PUT", "DELETE"].includes(method)) headers["idempotency-key"] = "rw20-" + Math.random().toString(36).slice(2) + "-" + Date.now();
  const res = await worker.fetch(new Request(ORIGIN + path, { method, headers, body }) as never, envOf(db), ctx);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text };
}
async function login(db: SqliteD1Database, principalId: string): Promise<Session> {
  const res = await worker.fetch(new Request(ORIGIN + "/auth/local-login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ principalId, tenantId: "t_qingyu" }) }) as never, envOf(db), ctx);
  assert.equal(res.status, 200);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const json = (await res.json()) as { csrfToken: string };
  return { cookie, csrf: json.csrfToken };
}

const LEGACY_RULES = [
  { op: "allowedEvidence", keys: ["signedProof"], accepts: ["signedPage", "electronicCompletion"], code: "EVIDENCE_NOT_ACCEPTED" },
  { op: "allPartiesSigned", keys: ["signedProof"], code: "SIGNATURES_INCOMPLETE" },
];

describe("relocation wording by form identity (round 20)", () => {
  it("recognises only the built-in relocation slugs", () => {
    for (const s of ["relocation", "relocation-webonly", "relocation-private"]) assert.equal(isRelocationFormSlug(s), true, s);
    for (const s of ["relocation-copy", "relocationx", "lease-claim", "", undefined, null]) assert.equal(isRelocationFormSlug(s), false, String(s));
  });

  it("staff label catalog: custom forms reusing relocation rules are not relocation; built-in ones are", () => {
    const zh = JSON.parse(readFileSync(resolve(ROOT, "fixtures/manifest.zh-CN.json"), "utf8"));
    for (const s of ["relocation", "relocation-webonly", "relocation-private"]) {
      assert.equal(staffFormInfo({ ...zh, slug: s }, s).relocation, true, s);
    }
    const custom = staffFormInfo({ ...zh, slug: "lease-claim", rules: LEGACY_RULES }, "lease-claim");
    assert.equal(custom.relocation, false);
    assert.equal(staffFormInfo({ ...zh, slug: "relocation-copy", rules: LEGACY_RULES }, "relocation-copy").relocation, false);
    // Seeded display mapping of built-in Chinese texts only applies to built-in relocation slugs.
    const noLocales = { ...zh, locales: undefined, rules: LEGACY_RULES };
    assert.equal(staffFormInfo({ ...noLocales, slug: "relocation-webonly" }, "relocation-webonly").fields.find((f) => f.key === "signedProof")!.label.ja, "署名の証明書");
    assert.equal(staffFormInfo({ ...noLocales, slug: "lease-claim" }, "lease-claim").fields.find((f) => f.key === "signedProof")!.label.ja, undefined);
    assert.equal(seededRelocationTitle({ title: "安家补贴申请", rules: LEGACY_RULES }, "lease-claim"), null);
    assert.equal(seededRelocationTitle({ title: "安家补贴申请", rules: LEGACY_RULES }, "relocation-copy"), null);
    assert.equal(seededRelocationTitle({ title: "安家补贴申请", rules: LEGACY_RULES }, "relocation-webonly")?.en, "Relocation allowance application");
    assert.equal((withSeededRelocationLocales({ ...noLocales, slug: "lease-claim" }, "lease-claim") as any).locales, undefined);
    assert.ok((withSeededRelocationLocales({ ...noLocales, slug: "relocation-webonly" }, "relocation-webonly") as any).locales);
  });

  it("a form created from the relocation template under another slug is served with its own slug and is not relocation for staff", async () => {
    const db = seeded();
    const editor = await login(db, "ed_hr");
    const slug = "r20-lease-claim";
    const created = await call(db, "POST", "/api/v1/admin/forms", { session: editor, body: { template: "relocation", slug } });
    assert.equal(created.status, 201, created.text);
    const cur = await call(db, "GET", "/api/v1/admin/forms/" + slug, { session: editor });
    const draft = { ...cur.json.draft, reviewGroup: { defaultReviewerId: "r_hr1", specialistId: "sp_hr" } };
    const saved = await call(db, "PATCH", "/api/v1/admin/forms/" + slug, { session: editor, body: { draftRevision: cur.json.draftRevision, draft } });
    assert.equal(saved.status, 200, saved.text);
    const pub = await call(db, "POST", "/api/v1/admin/forms/" + slug + "/publish", { session: editor, body: { draftRevision: saved.json.draftRevision, channels: { web: true, mcp: true, a2a: true } } });
    assert.equal(pub.status, 200, pub.text);

    for (const lang of ["zh-CN", "en", "ja", "es"]) {
      const m = await call(db, "GET", "/api/v1/forms/" + slug + "/manifest", { lang });
      assert.equal(m.status, 200, m.text);
      assert.equal(m.json.slug, slug);
      const ops = (m.json.rules ?? []).map((r: { op: string }) => r.op);
      assert.ok(ops.includes("allPartiesSigned"), "custom form keeps the relocation rule types: " + JSON.stringify(ops));
    }
    for (const s of ["relocation", "relocation-webonly"]) {
      const m = await call(db, "GET", "/api/v1/forms/" + s + "/manifest");
      assert.equal(m.status, 200, m.text);
      assert.equal(m.json.slug, s);
    }
  });
});
