// Repeated groups slice 3: MCP and A2A read group definitions, fill group answers as arrays,
// return per-item precheck issues in four locales, hide webOnly children, and never submit.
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
import { MCP_TOOLS } from "../../../packages/adapters/mcp/src/tools.ts";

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

function repeatedGroupDraft(slug: string) {
  const d: any = supplierOnboardingSample(slug);
  d.visibility = "public";
  d.title = LL("出差报销单", "Travel expense claim", "出張経費精算", "Solicitud de gastos de viaje");
  d.fields = [
    { key: "applicantName", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("申请人", "Applicant", "申請者", "Solicitante") },
    {
      key: "expenses",
      type: "group",
      required: true,
      webOnly: false,
      minItems: 1,
      maxItems: 3,
      label: LL("费用明细", "Expense lines", "経費明細", "Líneas de gasto"),
      fields: [
        { key: "title", type: "text", required: true, webOnly: false, label: LL("项目", "Item", "項目", "Concepto") },
        { key: "notes", type: "textarea", required: false, webOnly: false, label: LL("备注", "Notes", "備考", "Notas") },
        { key: "amount", type: "number", required: true, webOnly: false, label: LL("金额", "Amount", "金額", "Importe") },
        { key: "spentOn", type: "date", required: true, webOnly: false, label: LL("日期", "Date", "日付", "Fecha") },
        { key: "reimbursable", type: "boolean", required: false, webOnly: false, label: LL("可报销", "Reimbursable", "精算対象", "Reembolsable") },
        {
          key: "category",
          type: "select",
          required: true,
          webOnly: false,
          label: LL("类别", "Category", "区分", "Categoría"),
          options: [
            { value: "travel", label: LL("交通", "Travel", "交通", "Viaje") },
            { value: "lodging", label: LL("住宿", "Lodging", "宿泊", "Alojamiento") },
          ],
        },
        { key: "childSecret", type: "text", required: false, webOnly: true, label: LL("内部备注", "Internal note", "内部メモ", "Nota interna") },
      ],
    },
    {
      key: "privateGroup",
      type: "group",
      required: false,
      webOnly: true,
      label: LL("仅网页分组", "Web-only group", "Webのみグループ", "Grupo solo web"),
      fields: [{ key: "secret", type: "text", required: false, webOnly: false, label: LL("秘密", "Secret", "秘密", "Secreto") }],
    },
  ];
  d.rules = [];
  d.reviewGroup = { defaultReviewerId: "r_hr1", specialistId: "sp_hr" };
  return d;
}
const LOCALES = ["zh-CN", "en", "ja", "es"] as const;
const CHILD_LABELS: Record<string, Record<string, string>> = {
  title: { "zh-CN": "项目", en: "Item", ja: "項目", es: "Concepto" },
  amount: { "zh-CN": "金额", en: "Amount", ja: "金額", es: "Importe" },
};
const GROUP_LABELS: Record<string, string> = { "zh-CN": "费用明细", en: "Expense lines", ja: "経費明細", es: "Líneas de gasto" };
const TOO_FEW: Record<string, string> = {
  "zh-CN": "该重复分组的条目数少于最少要求。",
  en: "This repeated group has fewer items than required.",
  ja: "この繰り返しグループの項目数が最小数未満です。",
  es: "Este grupo repetido tiene menos elementos de los requeridos.",
};
const INVALID_VALUE_MSG: Record<string, string> = {
  "zh-CN": "这一条中的值无效。",
  en: "A value in this item is invalid.",
  ja: "この項目の値が無効です。",
  es: "Un valor de este elemento no es válido.",
};

function mcpCall(db: SqliteD1Database, bearer: string, name: string, args: Record<string, unknown>) {
  return agentRpc(db, "/mcp", bearer, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
}
let a2aSeq = 0;
function a2aSend(db: SqliteD1Database, bearer: string, data: Record<string, unknown>, taskId?: string) {
  a2aSeq++;
  return agentRpc(db, "/a2a", bearer, {
    jsonrpc: "2.0",
    id: "s3-" + a2aSeq,
    method: "message/send",
    params: { message: { messageId: "s3-msg-" + a2aSeq + "-" + Date.now(), role: "user", ...(taskId ? { taskId } : {}), parts: [{ kind: "data", data: { profile: "a2a-form/0.1", ...data } }] } },
  });
}
function deepFind(o: any, pred: (x: any) => boolean): any {
  if (!o || typeof o !== "object") return null;
  if (!Array.isArray(o) && pred(o)) return o;
  for (const v of Object.values(o)) {
    if (typeof v === "string" && v.trim().startsWith("{")) {
      try { const r = deepFind(JSON.parse(v), pred); if (r) return r; } catch { /* not json */ }
    }
    const r = deepFind(v, pred);
    if (r) return r;
  }
  return null;
}
const mcpData = (r: any) => r.result?.structuredContent ?? JSON.parse(r.result.content[0].text);
const a2aData = (r: any) => deepFind(r, (x) => x.profile === "a2a-form/0.1" && !x.action);

async function setup(slug: string) {
  const db = seeded();
  const pub = await publish(db, slug, repeatedGroupDraft(slug));
  assert.equal(pub.status, 200, pub.text);
  const applicant = await login(db, "u_linxia");
  const bearer = await agentToken(db, applicant, slug);
  return { db, pub, applicant, bearer };
}

function assertGroupManifest(manifest: any, lang: string, channel: string) {
  const g = manifest.fields.find((f: any) => f.key === "expenses");
  assert.ok(g, channel + " group field " + lang);
  assert.equal(g.type, "group", channel + " " + lang);
  assert.equal(g.label, GROUP_LABELS[lang], channel + " group label " + lang);
  assert.equal(g.minItems, 1, channel + " minItems " + lang);
  assert.equal(g.maxItems, 3, channel + " maxItems " + lang);
  assert.ok(Array.isArray(g.fields) && g.fields.length === 7, channel + " children " + lang + " " + JSON.stringify(g.fields));
  for (const [key, labels] of Object.entries(CHILD_LABELS)) {
    const c = g.fields.find((x: any) => x.key === key);
    assert.equal(c.label, labels[lang], channel + " child " + key + " label " + lang);
  }
  const cat = g.fields.find((x: any) => x.key === "category");
  assert.equal(cat.options[0].label, { "zh-CN": "交通", en: "Travel", ja: "交通", es: "Viaje" }[lang], channel + " option label " + lang);
  assert.equal(g.fields.find((x: any) => x.key === "childSecret").webOnly, true, "webOnly flag on child kept");
}

describe("repeated groups slice 3: MCP and A2A", () => {
  it("MCP and A2A get_form expose group children, minItems and maxItems localized in four languages", async () => {
    const slug = "rg-s3-read";
    const { db, bearer } = await setup(slug);
    for (const lang of LOCALES) {
      const mcp = await mcpCall(db, bearer, "get_form", { formUrl: ORIGIN + "/f/" + slug, locale: lang });
      assert.ok(!mcp.result?.isError, JSON.stringify(mcp).slice(0, 400));
      assertGroupManifest(mcpData(mcp).manifest, lang, "MCP");
      const a2a = await a2aSend(db, bearer, { action: "get_form", formUrl: ORIGIN + "/f/" + slug, locale: lang });
      const data = a2aData(a2a);
      assert.ok(data?.manifest, "A2A manifest " + JSON.stringify(a2a).slice(0, 600));
      assertGroupManifest(data.manifest, lang, "A2A");
    }
  });

  it("MCP patch_case input schema accepts group answers as arrays of items", () => {
    const patch = MCP_TOOLS.find((t) => t.name === "patch_case")!;
    const fields = (patch.inputSchema as any).properties.fields;
    const variants = fields.additionalProperties.oneOf as any[];
    assert.ok(variants.some((v) => v.type === "array" && v.items?.type === "object"), JSON.stringify(fields));
    assert.ok(variants.some((v) => Array.isArray(v.type) && v.type.includes("string")), "scalar values still allowed");
  });

  it("MCP fills group answers as arrays, reports per-item issues in four locales, and never submits", async () => {
    const slug = "rg-s3-mcp";
    const { db, pub, applicant, bearer } = await setup(slug);
    const created = mcpData(await mcpCall(db, bearer, "create_case", { formUrl: ORIGIN + "/f/" + slug, formVersion: pub.formVersion, intentId: "s3-create" }));
    const caseId = created.case.caseId as string;

    for (const lang of LOCALES) {
      const v = (await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant })).json.version;
      const pc = mcpData(await mcpCall(db, bearer, "precheck_case", { caseId, version: v, locale: lang, intentId: "s3-empty-" + lang }));
      const issue = pc.precheck.issues.find((i: any) => i.key === "expenses");
      assert.equal(pc.precheck.passed, false);
      assert.equal(issue?.code, "TOO_FEW_ITEMS", lang + " " + JSON.stringify(pc.precheck.issues));
      assert.equal(issue.message, TOO_FEW[lang], "TOO_FEW_ITEMS " + lang);
    }

    const v1 = (await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant })).json.version;
    const patched = await mcpCall(db, bearer, "patch_case", {
      caseId,
      version: v1,
      intentId: "s3-patch-1",
      fields: {
        applicantName: "林夏",
        expenses: [
          { title: "高铁", amount: 120, spentOn: "2026-05-01", category: "travel", notes: "第一行\n第二行" },
          { title: "酒店", amount: "not-a-number", spentOn: "2026-05-02", category: "lodging" },
        ],
      },
    });
    assert.ok(!patched.result?.isError, JSON.stringify(patched).slice(0, 600));
    const saved = mcpData(patched).case;
    assert.equal(saved.fields.expenses.length, 2);
    assert.equal(saved.fields.expenses[0].notes, "第一行\n第二行");
    const web = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.deepEqual(web.json.fields.expenses[1], { title: "酒店", amount: "not-a-number", spentOn: "2026-05-02", category: "lodging" });

    for (const lang of LOCALES) {
      const pc = mcpData(await mcpCall(db, bearer, "precheck_case", { caseId, version: web.json.version, locale: lang, intentId: "s3-bad-" + lang }));
      assert.equal(pc.precheck.passed, false);
      const issue = pc.precheck.issues.find((i: any) => i.key === "expenses[1].amount");
      assert.equal(issue?.code, "INVALID_VALUE", lang + " " + JSON.stringify(pc.precheck.issues));
      assert.equal(issue.message, INVALID_VALUE_MSG[lang], "INVALID_VALUE " + lang);
      assert.ok(!pc.precheck.issues.some((i: any) => i.key === "expenses[0].title"));
    }

    // invalid group payload shape is rejected with the item key
    const bad = await mcpCall(db, bearer, "patch_case", { caseId, version: web.json.version, intentId: "s3-bad-shape", fields: { expenses: ["Train"] } });
    assert.equal(bad.result?.isError, true);
    assert.equal(mcpData(bad).code, "INVALID_VALUE");
    assert.equal(mcpData(bad).key, "expenses[0]");

    const fixed = mcpData(await mcpCall(db, bearer, "patch_case", {
      caseId,
      version: web.json.version,
      intentId: "s3-fix",
      fields: { expenses: [
        { title: "高铁", amount: 120, spentOn: "2026-05-01", category: "travel" },
        { title: "酒店", amount: 300, spentOn: "2026-05-02", category: "lodging" },
      ] },
    }));
    const got = mcpData(await mcpCall(db, bearer, "get_case", { caseId, locale: "en" }));
    assert.equal(got.case.fields.expenses[1].amount, 300);
    const ok = mcpData(await mcpCall(db, bearer, "precheck_case", { caseId, version: fixed.case.version, locale: "ja", intentId: "s3-ok" }));
    assert.equal(ok.precheck.passed, true, JSON.stringify(ok.precheck.issues));

    const conf = await mcpCall(db, bearer, "request_confirmation", { caseId, version: fixed.case.version, precheckId: ok.precheck.precheckId, intentId: "s3-conf" });
    assert.ok(!conf.result?.isError, JSON.stringify(conf).slice(0, 400));
    assert.match(String(mcpData(conf).confirmation?.confirmationUrl ?? mcpData(conf).confirmationUrl), /\/confirm\//);
    const after = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.equal(after.json.status, "AWAITING_CONFIRMATION", "agent request_confirmation must not submit");
    assert.equal(after.json.receipts.length, 0);

    // Agents still cannot submit: no submit tool exists and forbidden names are rejected.
    const list = await agentRpc(db, "/mcp", bearer, { jsonrpc: "2.0", id: 9, method: "tools/list", params: {} });
    const names = list.result.tools.map((t: any) => t.name).sort();
    assert.deepEqual(names, ["create_case", "get_case", "get_form", "list_my_cases", "patch_case", "precheck_case", "request_confirmation", "upload_attachment"]);
    for (const name of ["approveAndSubmit", "approve_and_submit", "submit_case"]) {
      const r = await mcpCall(db, bearer, name, { caseId });
      assert.ok(r.error || r.result?.isError, name + " must be rejected: " + JSON.stringify(r).slice(0, 300));
    }
    const still = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.equal(still.json.status, "AWAITING_CONFIRMATION");
    assert.equal(still.json.receipts.length, 0);
  });

  it("A2A fills group answers as arrays and reports per-item issues in four locales without submitting", async () => {
    const slug = "rg-s3-a2a";
    const { db, pub, applicant, bearer } = await setup(slug);
    const created = await call(db, "POST", "/api/v1/forms/" + slug + "/cases", { session: applicant, body: { formVersion: pub.formVersion } });
    assert.equal(created.status, 201, created.text);
    const caseId = created.json.caseId as string;

    const patched = await a2aSend(db, bearer, {
      action: "patch_case",
      caseId,
      version: created.json.version,
      locale: "en",
      fields: {
        applicantName: "Lin Xia",
        expenses: [
          { title: "Train", amount: 50, spentOn: "2026-06-01", category: "travel" },
          { title: "Hotel", spentOn: "not-a-date", category: "lodging" },
        ],
      },
    });
    let web = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.equal(web.json.fields.expenses?.length, 2, "A2A patch stored group: " + JSON.stringify(patched).slice(0, 800));

    for (const lang of LOCALES) {
      const r = await a2aSend(db, bearer, { action: "precheck_case", caseId, version: web.json.version, locale: lang });
      const pc = deepFind(r, (x) => x.precheck && Array.isArray(x.precheck.issues))?.precheck;
      assert.ok(pc, "A2A precheck " + JSON.stringify(r).slice(0, 800));
      assert.equal(pc.passed, false);
      const missing = pc.issues.find((i: any) => i.key === "expenses[1].amount");
      const badDate = pc.issues.find((i: any) => i.key === "expenses[1].spentOn");
      assert.equal(missing?.code, "MISSING", lang + " " + JSON.stringify(pc.issues));
      assert.equal(badDate?.code, "INVALID_DATE", lang + " " + JSON.stringify(pc.issues));
      for (const i of [missing, badDate]) {
        assert.ok(!/^Validation issue/.test(i.message), lang + " localized: " + i.message);
        if (lang !== "en") assert.ok(!/^(Please|Date must|Required)/.test(i.message), lang + " localized: " + i.message);
      }
    }

    const fix = await a2aSend(db, bearer, {
      action: "patch_case",
      caseId,
      version: web.json.version,
      fields: { expenses: [
        { title: "Train", amount: 50, spentOn: "2026-06-01", category: "travel" },
        { title: "Hotel", amount: 200, spentOn: "2026-06-02", category: "lodging" },
      ] },
    });
    web = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.equal(web.json.fields.expenses[1].amount, 200, JSON.stringify(fix).slice(0, 400));
    const read = await a2aSend(db, bearer, { action: "get_case", caseId, locale: "es" });
    const rec = deepFind(read, (x) => x.case && x.case.caseId === caseId)?.case;
    assert.equal(rec?.fields?.expenses?.length, 2, "A2A get_case returns group array " + JSON.stringify(read).slice(0, 600));

    const submit = await a2aSend(db, bearer, { action: "approveAndSubmit", caseId });
    assert.ok(submit.error || deepFind(submit, (x) => typeof x.code === "string" && /FORBIDDEN|INVALID|NOT|UNSUPPORTED/.test(x.code)), "A2A approveAndSubmit rejected: " + JSON.stringify(submit).slice(0, 400));
    web = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.equal(web.json.status, "DRAFT");
    assert.equal(web.json.receipts.length, 0);
  });

  it("webOnly group children are hidden from and not writable by MCP and A2A agents, and preserved on agent replace", async () => {
    const slug = "rg-s3-webonly";
    const { db, pub, applicant, bearer } = await setup(slug);
    const created = await call(db, "POST", "/api/v1/forms/" + slug + "/cases", { session: applicant, body: { formVersion: pub.formVersion } });
    const caseId = created.json.caseId as string;
    // applicant fills a webOnly child and a webOnly group on the web
    const webPatch = await call(db, "PATCH", "/api/v1/cases/" + caseId, {
      session: applicant,
      body: { version: created.json.version, fields: { applicantName: "林夏", expenses: [{ title: "高铁", amount: 1, spentOn: "2026-05-01", category: "travel", childSecret: "网页填写" }], privateGroup: [{ secret: "仅网页" }] } },
    });
    assert.equal(webPatch.status, 200, webPatch.text);

    const got = mcpData(await mcpCall(db, bearer, "get_case", { caseId })).case;
    assert.equal(got.fields.privateGroup, undefined, "webOnly group hidden");
    assert.deepEqual(got.fields.expenses, [{ title: "高铁", amount: 1, spentOn: "2026-05-01", category: "travel" }], "webOnly child hidden from MCP");
    const read = await a2aSend(db, bearer, { action: "get_case", caseId });
    const rec = deepFind(read, (x) => x.case && x.case.caseId === caseId)?.case;
    assert.equal(rec.fields.expenses[0].childSecret, undefined, "webOnly child hidden from A2A");
    assert.equal(rec.fields.privateGroup, undefined);

    let v = (await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant })).json.version;
    const denied = await mcpCall(db, bearer, "patch_case", { caseId, version: v, intentId: "s3-wo-1", fields: { expenses: [{ title: "高铁", childSecret: "代理写入" }] } });
    assert.equal(denied.result?.isError, true, JSON.stringify(denied).slice(0, 300));
    assert.equal(mcpData(denied).code, "FIELD_NOT_ALLOWED");
    assert.equal(mcpData(denied).key, "expenses[0].childSecret");
    const deniedA2a = await a2aSend(db, bearer, { action: "patch_case", caseId, version: v, fields: { expenses: [{ title: "高铁", childSecret: "代理写入" }] } });
    assert.ok(deepFind(deniedA2a, (x) => x.code === "FIELD_NOT_ALLOWED"), "A2A webOnly child write rejected " + JSON.stringify(deniedA2a).slice(0, 500));
    const deniedGroup = await mcpCall(db, bearer, "patch_case", { caseId, version: v, intentId: "s3-wo-2", fields: { privateGroup: [{ secret: "x" }] } });
    assert.equal(mcpData(deniedGroup).code, "FIELD_NOT_ALLOWED");

    // agent replaces the group without the hidden child; the web value is kept
    v = (await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant })).json.version;
    const replaced = await mcpCall(db, bearer, "patch_case", { caseId, version: v, intentId: "s3-wo-3", fields: { expenses: [{ title: "动车", amount: 2, spentOn: "2026-05-03", category: "travel" }] } });
    assert.ok(!replaced.result?.isError, JSON.stringify(replaced).slice(0, 400));
    assert.equal(mcpData(replaced).case.fields.expenses[0].childSecret, undefined, "patch response hides webOnly child");
    const web = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.equal(web.json.fields.expenses[0].title, "动车");
    assert.equal(web.json.fields.expenses[0].childSecret, "网页填写", "webOnly child preserved");
    assert.deepEqual(web.json.fields.privateGroup, [{ secret: "仅网页" }]);
  });

  it("web applicant behaviour for repeated groups is unchanged", async () => {
    const slug = "rg-s3-web";
    const { db, pub, applicant } = await setup(slug);
    const created = await call(db, "POST", "/api/v1/forms/" + slug + "/cases", { session: applicant, body: { formVersion: pub.formVersion } });
    const caseId = created.json.caseId as string;
    const p = await call(db, "PATCH", "/api/v1/cases/" + caseId, { session: applicant, body: { version: created.json.version, fields: { expenses: [{ title: "x", childSecret: "网页" }] } } });
    assert.equal(p.status, 200, p.text);
    const web = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.equal(web.json.fields.expenses[0].childSecret, "网页", "web reads keep webOnly children");
    const m = await call(db, "GET", "/api/v1/forms/" + slug + "/manifest?lang=en");
    assert.equal(typeof m.json.fields.find((f: any) => f.key === "expenses").fields[0].label, "object", "web manifest keeps localized objects");
  });
});
