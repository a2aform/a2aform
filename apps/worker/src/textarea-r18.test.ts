// Textarea (multi-line text) field type through the worker: admin draft/publish, manifest, save and
// reload with line breaks kept, precheck (required, length), submission snapshot, reviewer correction
// of the textarea, and MCP/A2A get_form exposing type "textarea". Fictional data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import { supplierOnboardingSample } from "../../../packages/forms/src/samples.ts";
import worker from "./index.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const ORIGIN = "http://127.0.0.1:8787";
const LL = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });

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
  if (["POST", "PATCH", "PUT", "DELETE"].includes(method)) headers["idempotency-key"] = "ta18-" + Math.random().toString(36).slice(2) + "-" + Date.now();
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
function textareaDraft(slug: string) {
  const d: any = supplierOnboardingSample(slug);
  d.visibility = "public";
  d.title = LL("场地使用申请", "Venue use request", "施設利用申請", "Solicitud de uso de espacio");
  d.fields = [
    { key: "applicantName", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("申请人姓名", "Applicant name", "申請者氏名", "Nombre del solicitante") },
    { key: "usageDetails", type: "textarea", required: true, webOnly: false, pasteAllowed: true, label: LL("使用说明", "Usage details", "利用内容の説明", "Detalles del uso"), help: LL("可分行填写", "You may write several lines", "複数行で記入できます", "Puedes escribir varias líneas") },
  ];
  d.rules = [{ op: "length", keys: ["usageDetails"], minLength: 10, maxLength: 500, code: "INVALID_LENGTH" }];
  d.reviewGroup = { defaultReviewerId: "r_hr1", specialistId: "sp_hr" };
  return d;
}
async function publish(db: SqliteD1Database, slug: string, draft: unknown): Promise<{ status: number; formVersion: number; text: string; saved: any }> {
  const editor = await login(db, "ed_hr");
  const created = await call(db, "POST", "/api/v1/admin/forms", { session: editor, body: { template: "blank", slug } });
  assert.equal(created.status, 201, created.text);
  const draftRes = await call(db, "GET", "/api/v1/admin/forms/" + slug, { session: editor });
  const saved = await call(db, "PATCH", "/api/v1/admin/forms/" + slug, { session: editor, body: { draftRevision: draftRes.json.draftRevision, draft } });
  if (saved.status !== 200) return { status: saved.status, formVersion: 0, text: saved.text, saved: saved.json };
  const pub = await call(db, "POST", "/api/v1/admin/forms/" + slug + "/publish", { session: editor, body: { draftRevision: saved.json.draftRevision, channels: { web: true, mcp: true, a2a: true } } });
  return { status: pub.status, formVersion: pub.json?.formVersion, text: pub.text, saved: saved.json };
}
async function version(db: SqliteD1Database, s: Session, caseId: string): Promise<number> {
  return (await call(db, "GET", "/api/v1/cases/" + caseId, { session: s })).json.version as number;
}
async function submit(db: SqliteD1Database, applicant: Session, caseId: string) {
  const pc = await call(db, "POST", "/api/v1/cases/" + caseId + "/prechecks", { session: applicant, body: { version: await version(db, applicant, caseId) } });
  assert.equal(pc.status, 200, pc.text);
  assert.equal(pc.json.passed, true, JSON.stringify(pc.json.issues));
  const conf = await call(db, "POST", "/api/v1/cases/" + caseId + "/confirmations", { session: applicant, body: { version: await version(db, applicant, caseId), precheckId: pc.json.precheckId } });
  assert.equal(conf.status, 201, conf.text);
  const confId = String(conf.json.confirmationUrl).split("/confirm/")[1]!;
  const preview = await call(db, "GET", "/confirm/" + confId, { session: applicant });
  assert.equal(preview.status, 200, preview.text);
  const approved = await call(db, "POST", "/api/v1/confirmations/" + confId + "/approve", { session: applicant, body: { version: preview.json.caseView.version, approved: true } });
  assert.ok(approved.status === 200 || approved.status === 201, approved.text);
  return preview.json;
}
async function agentToken(db: SqliteD1Database, applicant: Session, slug: string): Promise<string> {
  const { createHash, randomBytes } = await import("node:crypto");
  const reg = await call(db, "POST", "/oauth/register", { body: { redirect_uris: ["https://client.example.test/callback"], token_endpoint_auth_method: "none", client_name: "textarea test agent" } });
  assert.equal(reg.status, 201, reg.text);
  const clientId = reg.json.client_id as string;
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const redirectUri = "https://client.example.test/callback";
  const authRes = await call(db, "POST", "/oauth/authorize", { session: applicant, body: { clientId, formId: "form_" + slug, formSlug: slug, scopes: ["form.read", "case.read", "case.write"], codeChallenge: challenge, codeChallengeMethod: "S256", redirectUri } });
  assert.equal(authRes.status, 201, authRes.text);
  const tok = await call(db, "POST", "/oauth/token", { body: { grantType: "authorization_code", code: authRes.json.code, clientId, codeVerifier: verifier, redirectUri } });
  assert.equal(tok.status, 200, tok.text);
  return (tok.json.access_token ?? tok.json.accessToken) as string;
}
async function agentRpc(db: SqliteD1Database, path: "/mcp" | "/a2a", bearer: string, body: unknown) {
  const res = await worker.fetch(new Request(ORIGIN + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + bearer, "a2a-version": "1.0" },
    body: JSON.stringify(body),
  }) as never, envOf(db), ctx);
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : text);
}
function findFields(o: any): any[] | null {
  if (!o || typeof o !== "object") return null;
  if (Array.isArray(o)) { for (const x of o) { const r = findFields(x); if (r) return r; } return null; }
  if (Array.isArray(o.fields) && o.fields.some((f: any) => f && f.key === "usageDetails")) return o.fields;
  for (const v of Object.values(o)) {
    if (typeof v === "string" && v.trim().startsWith("{")) { try { const r = findFields(JSON.parse(v)); if (r) return r; } catch { /* not json */ } }
    const r = findFields(v); if (r) return r;
  }
  return null;
}

const FIRST = "第一行：社区读书会\n第二行：每周六下午 <b>两点</b>\n第三行：约 12 人";
const FIXED = "第一行：社区读书会（已补充）\n第二行：每周六下午两点到四点\n第三行：约 12 人，需要投影仪";

describe("textarea field type (round 18)", () => {
  it("saves, reloads, prechecks, submits and corrects a multi-line textarea value", async () => {
    const db = seeded();
    const slug = "ta18-venue";
    const pub = await publish(db, slug, textareaDraft(slug));
    assert.equal(pub.status, 200, pub.text);
    const savedDraft = await call(db, "GET", "/api/v1/admin/forms/" + slug, { session: await login(db, "ed_hr") });
    assert.equal(savedDraft.json.draft.fields.find((f: any) => f.key === "usageDetails").type, "textarea", savedDraft.text);

    for (const [lang, label] of [["zh-CN", "使用说明"], ["en", "Usage details"], ["ja", "利用内容の説明"], ["es", "Detalles del uso"]] as const) {
      const m = await call(db, "GET", "/api/v1/forms/" + slug + "/manifest?lang=" + lang);
      assert.equal(m.status, 200, m.text);
      const f = m.json.fields.find((x: any) => x.key === "usageDetails");
      assert.equal(f.type, "textarea", lang);
      assert.equal(typeof f.label === "string" ? f.label : f.label[lang], label, lang);
    }

    const applicant = await login(db, "u_linxia");
    const created = await call(db, "POST", "/api/v1/forms/" + slug + "/cases", { session: applicant, body: { formVersion: pub.formVersion } });
    assert.equal(created.status, 201, created.text);
    const caseId = created.json.caseId as string;

    // required textarea missing
    let pc = await call(db, "POST", "/api/v1/cases/" + caseId + "/prechecks", { session: applicant, body: { version: await version(db, applicant, caseId) } });
    assert.equal(pc.json.passed, false);
    assert.ok(pc.json.issues.some((i: any) => i.key === "usageDetails" && i.code === "MISSING"), JSON.stringify(pc.json.issues));

    const patched = await call(db, "PATCH", "/api/v1/cases/" + caseId, { session: applicant, body: { version: await version(db, applicant, caseId), fields: { applicantName: "林夏", usageDetails: FIRST } } });
    assert.equal(patched.status, 200, patched.text);
    let view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.equal(view.json.fields.usageDetails, FIRST, "line breaks are stored and returned unchanged");

    // length rule applies to the textarea
    await call(db, "PATCH", "/api/v1/cases/" + caseId, { session: applicant, body: { version: view.json.version, fields: { usageDetails: "太短\n了" } } });
    pc = await call(db, "POST", "/api/v1/cases/" + caseId + "/prechecks", { session: applicant, body: { version: await version(db, applicant, caseId) } });
    assert.equal(pc.json.passed, false);
    assert.ok(pc.json.issues.some((i: any) => i.key === "usageDetails" && i.code === "INVALID_LENGTH"), JSON.stringify(pc.json.issues));
    await call(db, "PATCH", "/api/v1/cases/" + caseId, { session: applicant, body: { version: await version(db, applicant, caseId), fields: { usageDetails: FIRST } } });

    const preview = await submit(db, applicant, caseId);
    assert.equal(preview.caseView.fields.usageDetails, FIRST);

    const reviewer = await login(db, "r_hr1");
    let detail = await call(db, "GET", "/api/v1/reviewer/cases/" + caseId, { session: reviewer });
    assert.equal(detail.status, 200, detail.text);
    const corr = await call(db, "POST", "/api/v1/cases/" + caseId + "/corrections", { session: reviewer, body: { version: detail.json.version, keys: ["usageDetails"], reason: "请补充使用时段（虚构测试）。" } });
    assert.equal(corr.status, 201, corr.text);
    view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.equal(view.json.status, "NEEDS_INFO");
    const fix = await call(db, "PATCH", "/api/v1/cases/" + caseId, { session: applicant, body: { version: view.json.version, fields: { usageDetails: FIXED } } });
    assert.equal(fix.status, 200, fix.text);
    const preview2 = await submit(db, applicant, caseId);
    assert.equal(preview2.caseView.fields.usageDetails, FIXED);
    detail = await call(db, "GET", "/api/v1/reviewer/cases/" + caseId, { session: reviewer });
    assert.equal(detail.json.snapshot.fields.usageDetails, FIXED, JSON.stringify(detail.json.snapshot.fields));
    assert.equal(detail.json.form.fields.find((f: any) => f.key === "usageDetails").type, "textarea");
    const receipts = (await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant })).json.receipts;
    assert.equal(receipts.length, 2);
  });

  it("rejects unknown field types on admin drafts", async () => {
    const db = seeded();
    const slug = "ta18-unknown";
    const d = textareaDraft(slug);
    d.fields[1].type = "richtext";
    const editor = await login(db, "ed_hr");
    await call(db, "POST", "/api/v1/admin/forms", { session: editor, body: { template: "blank", slug } });
    const draftRes = await call(db, "GET", "/api/v1/admin/forms/" + slug, { session: editor });
    const saved = await call(db, "PATCH", "/api/v1/admin/forms/" + slug, { session: editor, body: { draftRevision: draftRes.json.draftRevision, draft: d } });
    assert.equal(saved.status, 200, saved.text);
    assert.ok((saved.json.issues ?? []).some((i: any) => i.code === "FIELD_TYPE_INVALID"), saved.text);
    const pub = await call(db, "POST", "/api/v1/admin/forms/" + slug + "/publish", { session: editor, body: { draftRevision: saved.json.draftRevision, channels: { web: true, mcp: true, a2a: true } } });
    assert.notEqual(pub.status, 200, "unknown type must not be publishable: " + pub.text);
  });

  it("existing forms without textarea fields are unchanged", async () => {
    const db = seeded();
    const m = await call(db, "GET", "/api/v1/forms/relocation/manifest?lang=en");
    assert.equal(m.status, 200);
    for (const f of m.json.fields) assert.ok(["text", "date", "number", "boolean", "select", "attachment"].includes(f.type), f.type);
  });

  it("MCP and A2A get_form expose the textarea type in four languages", async () => {
    const db = seeded();
    const slug = "ta18-venue-mcp";
    const pub = await publish(db, slug, textareaDraft(slug));
    assert.equal(pub.status, 200, pub.text);
    const bearer = await agentToken(db, await login(db, "u_linxia"), slug);
    const labels: Record<string, string> = { "zh-CN": "使用说明", en: "Usage details", ja: "利用内容の説明", es: "Detalles del uso" };
    for (const [lang, label] of Object.entries(labels)) {
      const mcp = await agentRpc(db, "/mcp", bearer, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_form", arguments: { formUrl: ORIGIN + "/f/" + slug, locale: lang } } });
      assert.ok(!mcp.result?.isError, JSON.stringify(mcp).slice(0, 400));
      const mf = findFields(mcp)?.find((x: any) => x.key === "usageDetails");
      assert.ok(mf, "MCP fields " + JSON.stringify(mcp).slice(0, 600));
      assert.equal(mf.type, "textarea", lang);
      assert.equal(mf.label, label, lang);

      const a2a = await agentRpc(db, "/a2a", bearer, { jsonrpc: "2.0", id: "ta-" + lang, method: "message/send", params: { message: { messageId: "ta-msg-" + lang + "-" + Date.now(), role: "user", parts: [{ kind: "data", data: { profile: "a2a-form/0.1", action: "get_form", formUrl: ORIGIN + "/f/" + slug, locale: lang } }] } } });
      const af = findFields(a2a)?.find((x: any) => x.key === "usageDetails");
      assert.ok(af, "A2A fields " + JSON.stringify(a2a).slice(0, 600));
      assert.equal(af.type, "textarea", lang);
      assert.equal(af.label, label, lang);
    }
  });
});
