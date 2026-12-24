// Repeated groups slice 4: corrections scoped to a whole group, one item (groupKey[index]) or one
// child of one item (groupKey[index].childKey). Reviewer request, originals_json, patchCase scope
// enforcement (web and MCP/A2A agents), precheck replacement and scope checks in four locales,
// resubmission and history. Fictional data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import { supplierOnboardingSample } from "../../../packages/forms/src/samples.ts";
import {
  checkScopedCorrection,
  findOutOfScopeGroupChange,
  parseScopedCorrectionKey,
  sameValue,
} from "../../../packages/forms/src/correction-scope.ts";
import { normalizeDraft } from "../../../apps/web/src/staff/admin-editor/model.ts";
import { formatReviewValue } from "../../../apps/web/src/staff/review-views.ts";
import { previewDraft } from "../../../packages/forms/src/publish.ts";
import worker from "./index.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const ORIGIN = "http://127.0.0.1:8787";
const LL = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });
const LOCALES = ["zh-CN", "en", "ja", "es"] as const;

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
  if (["POST", "PATCH", "PUT", "DELETE"].includes(method)) headers["idempotency-key"] = "s4-" + Math.random().toString(36).slice(2) + "-" + Date.now();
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
async function publish(db: SqliteD1Database, slug: string, draft: unknown): Promise<number> {
  const editor = await login(db, "ed_hr");
  const created = await call(db, "POST", "/api/v1/admin/forms", { session: editor, body: { template: "blank", slug } });
  assert.equal(created.status, 201, created.text);
  const draftRes = await call(db, "GET", "/api/v1/admin/forms/" + slug, { session: editor });
  const saved = await call(db, "PATCH", "/api/v1/admin/forms/" + slug, { session: editor, body: { draftRevision: draftRes.json.draftRevision, draft } });
  assert.equal(saved.status, 200, saved.text);
  const pub = await call(db, "POST", "/api/v1/admin/forms/" + slug + "/publish", { session: editor, body: { draftRevision: saved.json.draftRevision, channels: { web: true, mcp: true, a2a: true } } });
  assert.equal(pub.status, 200, pub.text);
  return pub.json.formVersion as number;
}
async function agentToken(db: SqliteD1Database, applicant: Session, slug: string): Promise<string> {
  const { createHash, randomBytes } = await import("node:crypto");
  const reg = await call(db, "POST", "/oauth/register", { body: { redirect_uris: ["https://client.example.test/callback"], token_endpoint_auth_method: "none", client_name: "slice 4 test agent" } });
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
async function mcpCall(db: SqliteD1Database, bearer: string, name: string, args: Record<string, unknown>) {
  const res = await worker.fetch(new Request(ORIGIN + "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + bearer },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }) as never, envOf(db), ctx);
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : text);
}
const mcpData = (r: any) => r.result?.structuredContent ?? JSON.parse(r.result.content[0].text);

// Round 24: A2A message/send helper (same envelope as repeated-groups-s3.test.ts).
async function a2aRpc(db: SqliteD1Database, bearer: string, body: unknown) {
  const res = await worker.fetch(new Request(ORIGIN + "/a2a", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + bearer, "a2a-version": "1.0" },
    body: JSON.stringify(body),
  }) as never, envOf(db), ctx);
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : text);
}
let a2aSeq = 0;
function a2aSend(db: SqliteD1Database, bearer: string, data: Record<string, unknown>) {
  a2aSeq++;
  return a2aRpc(db, bearer, {
    jsonrpc: "2.0",
    id: "s4-a2a-" + a2aSeq,
    method: "message/send",
    params: { message: { messageId: "s4-a2a-msg-" + a2aSeq + "-" + Date.now(), role: "user", parts: [{ kind: "data", data: { profile: "a2a-form/0.1", ...data } }] } },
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

function draft(slug: string) {
  const d: any = supplierOnboardingSample(slug);
  d.visibility = "public";
  d.title = LL("家庭成员登记", "Family members form", "家族情報登録", "Registro de familiares");
  d.fields = [
    { key: "applicantName", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("申请人", "Applicant", "申請者", "Solicitante") },
    {
      key: "members", type: "group", required: true, webOnly: false, minItems: 1, maxItems: 4,
      label: LL("家庭成员", "Family members", "家族メンバー", "Familiares"),
      fields: [
        { key: "name", type: "text", required: true, webOnly: false, label: LL("姓名", "Name", "氏名", "Nombre") },
        { key: "relation", type: "select", required: true, webOnly: false, label: LL("关系", "Relation", "続柄", "Parentesco"), options: [
          { value: "spouse", label: LL("配偶", "Spouse", "配偶者", "Cónyuge") },
          { value: "child", label: LL("子女", "Child", "子", "Hijo/a") },
        ] },
        { key: "notes", type: "textarea", required: false, webOnly: false, label: LL("备注", "Notes", "備考", "Notas") },
      ],
    },
  ];
  d.rules = [];
  d.reviewGroup = { defaultReviewerId: "r_hr1", specialistId: "sp_hr" };
  return d;
}

const ITEMS = [
  { name: "Bo Lin", relation: "spouse", notes: "First" },
  { name: "Cy Lin", relation: "child", notes: "Second" },
];

async function submittedCase(slug: string) {
  const db = seeded();
  const formVersion = await publish(db, slug, draft(slug));
  const applicant = await login(db, "u_linxia");
  const reviewer = await login(db, "r_hr1");
  const created = await call(db, "POST", "/api/v1/forms/" + slug + "/cases", { session: applicant, body: { formVersion } });
  assert.equal(created.status, 201, created.text);
  const caseId = created.json.caseId as string;
  const patched = await call(db, "PATCH", "/api/v1/cases/" + caseId, { session: applicant, body: { version: created.json.version, fields: { applicantName: "Lin", members: ITEMS } } });
  assert.equal(patched.status, 200, patched.text);
  const pc = await call(db, "POST", "/api/v1/cases/" + caseId + "/prechecks", { session: applicant, body: { version: patched.json.version } });
  assert.equal(pc.json.passed, true, pc.text);
  const conf = await call(db, "POST", "/api/v1/cases/" + caseId + "/confirmations", { session: applicant, body: { version: patched.json.version, precheckId: pc.json.precheckId } });
  assert.equal(conf.status, 201, conf.text);
  const approved = await call(db, "POST", "/api/v1/confirmations/" + String(conf.json.confirmationUrl).split("/confirm/")[1] + "/approve", { session: applicant, body: { version: conf.json.version, approved: true } });
  assert.equal(approved.status, 200, approved.text);
  return { db, applicant, reviewer, caseId, slug };
}

async function caseVersion(db: SqliteD1Database, s: Session, caseId: string): Promise<number> {
  return (await call(db, "GET", "/api/v1/cases/" + caseId, { session: s })).json.version;
}
async function requestCorrection(db: SqliteD1Database, reviewer: Session, caseId: string, keys: string[]) {
  const detail = await call(db, "GET", "/api/v1/reviewer/cases/" + caseId, { session: reviewer });
  assert.equal(detail.status, 200, detail.text);
  return call(db, "POST", "/api/v1/cases/" + caseId + "/corrections", { session: reviewer, body: { version: detail.json.version, keys, reason: "Please correct the second family member." } });
}
function originals(db: SqliteD1Database, caseId: string): { keys: string[]; originals: Record<string, unknown> } {
  const row = db.raw.prepare("SELECT keys_json, originals_json FROM corrections WHERE case_id = ? ORDER BY created_at DESC LIMIT 1").get(caseId) as { keys_json: string; originals_json: string };
  return { keys: JSON.parse(row.keys_json), originals: JSON.parse(row.originals_json) };
}
async function patch(db: SqliteD1Database, s: Session, caseId: string, fields: unknown) {
  return call(db, "PATCH", "/api/v1/cases/" + caseId, { session: s, body: { version: await caseVersion(db, s, caseId), fields } });
}
async function precheck(db: SqliteD1Database, s: Session, caseId: string, lang?: string) {
  return call(db, "POST", "/api/v1/cases/" + caseId + "/prechecks", { session: s, lang, body: { version: await caseVersion(db, s, caseId) } });
}

describe("repeated groups slice 4: item-scoped corrections", () => {
  it("parses scoped keys and compares values canonically", () => {
    assert.deepEqual(parseScopedCorrectionKey("members[1]"), { key: "members[1]", groupKey: "members", index: 1 });
    assert.deepEqual(parseScopedCorrectionKey("members[0].name"), { key: "members[0].name", groupKey: "members", index: 0, childKey: "name" });
    assert.equal(parseScopedCorrectionKey("members"), null);
    assert.equal(parseScopedCorrectionKey("members[x]"), null);
    assert.ok(sameValue([{ b: 1, a: "x" }], [{ a: "x", b: 1 }]));
    assert.ok(sameValue({ a: "" }, {}));
    assert.ok(!sameValue([{ a: "x" }], [{ a: "y" }]));
    const scopes = [parseScopedCorrectionKey("members[1].name")!];
    assert.equal(findOutOfScopeGroupChange("members", scopes, false, ITEMS, [ITEMS[0], { ...ITEMS[1], name: "Cy" }], ["name", "relation", "notes"]), null);
    assert.equal(findOutOfScopeGroupChange("members", scopes, false, ITEMS, [ITEMS[0], { ...ITEMS[1], notes: "changed" }], ["name", "relation", "notes"]), "members[1].notes");
    assert.equal(findOutOfScopeGroupChange("members", scopes, false, ITEMS, [{ ...ITEMS[0], name: "X" }, ITEMS[1]], ["name", "relation", "notes"]), "members[0]");
    assert.equal(findOutOfScopeGroupChange("members", scopes, false, ITEMS, [ITEMS[0]], ["name", "relation", "notes"]), "members");
    const itemScopes = [parseScopedCorrectionKey("members[0]")!];
    assert.equal(findOutOfScopeGroupChange("members", itemScopes, false, ITEMS, [{ ...ITEMS[0], notes: "n", relation: "child" }, ITEMS[1]], ["name", "relation", "notes"]), null);
    assert.equal(findOutOfScopeGroupChange("members", scopes, true, ITEMS, [], []), null);
    const chk = checkScopedCorrection({ scopes, keys: ["members[1].name"], originals: { "members[1].name": "Cy Lin" }, submitted: { applicantName: "Lin", members: ITEMS }, current: { applicantName: "Lin", members: ITEMS }, groupChildKeys: { members: ["name", "relation", "notes"] } });
    assert.deepEqual(chk, [{ key: "members[1].name", code: "REPLACEMENT_REQUIRED" }]);
  });

  it("reviewer requests a correction on one child of one item; only that child can change and must change", async () => {
    const { db, applicant, reviewer, caseId } = await submittedCase("rg-s4-child");
    for (const bad of ["members[9].name", "members[1].ghost", "members[0].name.extra", "applicantName[0]", "members[]"]) {
      const r = await requestCorrection(db, reviewer, caseId, [bad]);
      assert.equal(r.status, 422, bad + " " + r.text);
    }
    const req = await requestCorrection(db, reviewer, caseId, ["members[1].name"]);
    assert.equal(req.status, 201, req.text);
    const o = originals(db, caseId);
    assert.deepEqual(o.keys, ["members[1].name"]);
    assert.equal(o.originals["members[1].name"], "Cy Lin", "originals_json stores the targeted child at submission");

    const view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.equal(view.json.status, "NEEDS_INFO");
    assert.deepEqual(view.json.correction.keys, ["members[1].name"]);

    // Unchanged: precheck blocks in every language
    const expected: Record<string, string> = {
      "zh-CN": "重新提交前，请先更新经办人要求补交的项目。",
      en: "Requested correction item must be updated before resubmitting.",
      ja: "再提出する前に、担当者が指定した項目を更新してください。",
      es: "Antes de volver a enviar, actualiza el elemento solicitado por el revisor.",
    };
    for (const lang of LOCALES) {
      const pc = await precheck(db, applicant, caseId, lang);
      const issue = pc.json.issues.find((i: any) => i.code === "REPLACEMENT_REQUIRED");
      assert.ok(issue, lang + " " + pc.text);
      assert.equal(issue.key, "members[1].name");
      assert.equal(issue.message, expected[lang], lang);
    }

    // Out-of-scope edits are rejected and nothing is written
    const other = await patch(db, applicant, caseId, { applicantName: "Other" });
    assert.equal(other.status, 403, other.text);
    const otherItem = await patch(db, applicant, caseId, { members: [{ ...ITEMS[0], name: "Changed" }, ITEMS[1]] });
    assert.equal(otherItem.status, 403, otherItem.text);
    assert.equal(otherItem.json.key ?? otherItem.json.error?.key, "members[0]");
    const otherChild = await patch(db, applicant, caseId, { members: [ITEMS[0], { ...ITEMS[1], notes: "Changed" }] });
    assert.equal(otherChild.status, 403, otherChild.text);
    const removed = await patch(db, applicant, caseId, { members: [ITEMS[0]] });
    assert.equal(removed.status, 403, removed.text);
    const cleared = await patch(db, applicant, caseId, { members: null });
    assert.equal(cleared.status, 403, cleared.text);
    const after = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.deepEqual(after.json.fields.members, ITEMS);
    assert.equal(after.json.fields.applicantName, "Lin");

    // Targeted child changes; other data kept; resubmission succeeds
    const ok = await patch(db, applicant, caseId, { members: [ITEMS[0], { ...ITEMS[1], name: "Cai Lin" }] });
    assert.equal(ok.status, 200, ok.text);
    const pc = await precheck(db, applicant, caseId);
    assert.equal(pc.json.passed, true, pc.text);
    const conf = await call(db, "POST", "/api/v1/cases/" + caseId + "/confirmations", { session: applicant, body: { version: await caseVersion(db, applicant, caseId), precheckId: pc.json.precheckId } });
    assert.equal(conf.status, 201, conf.text);
    const approved = await call(db, "POST", "/api/v1/confirmations/" + String(conf.json.confirmationUrl).split("/confirm/")[1] + "/approve", { session: applicant, body: { version: conf.json.version, approved: true } });
    assert.equal(approved.status, 200, approved.text);
    const done = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.equal(done.json.status, "SUBMITTED");
    assert.equal(done.json.receipts.length, 2, "history keeps both receipts");
    assert.deepEqual(done.json.fields.members, [ITEMS[0], { ...ITEMS[1], name: "Cai Lin" }]);
    const closed = db.raw.prepare("SELECT state, closure_kind FROM corrections WHERE case_id = ?").get(caseId) as { state: string; closure_kind: string };
    assert.equal(closed.state, "CLOSED");
    assert.equal(closed.closure_kind, "RESUBMITTED");
    const detail = await call(db, "GET", "/api/v1/reviewer/cases/" + caseId, { session: reviewer });
    assert.equal(detail.status, 200, detail.text);
    assert.deepEqual(detail.json.snapshot.fields.members[1].name, "Cai Lin");
  });

  it("item-scoped and whole-group corrections store the targeted item or group and enforce change", async () => {
    const a = await submittedCase("rg-s4-item");
    const req = await requestCorrection(a.db, a.reviewer, a.caseId, ["members[0]"]);
    assert.equal(req.status, 201, req.text);
    assert.deepEqual(originals(a.db, a.caseId).originals["members[0]"], ITEMS[0]);
    let pc = await precheck(a.db, a.applicant, a.caseId);
    assert.ok(pc.json.issues.some((i: any) => i.key === "members[0]" && i.code === "REPLACEMENT_REQUIRED"), pc.text);
    const sibling = await patch(a.db, a.applicant, a.caseId, { members: [ITEMS[0], { ...ITEMS[1], name: "Z" }] });
    assert.equal(sibling.status, 403, sibling.text);
    const added = await patch(a.db, a.applicant, a.caseId, { members: [...ITEMS, { name: "New", relation: "child" }] });
    assert.equal(added.status, 403, added.text);
    const ok = await patch(a.db, a.applicant, a.caseId, { members: [{ ...ITEMS[0], notes: "Updated note", relation: "child" }, ITEMS[1]] });
    assert.equal(ok.status, 200, ok.text);
    pc = await precheck(a.db, a.applicant, a.caseId);
    assert.equal(pc.json.passed, true, pc.text);

    const b = await submittedCase("rg-s4-group");
    const req2 = await requestCorrection(b.db, b.reviewer, b.caseId, ["members"]);
    assert.equal(req2.status, 201, req2.text);
    assert.deepEqual(originals(b.db, b.caseId).originals.members, ITEMS, "whole group original stored as the submitted array");
    pc = await precheck(b.db, b.applicant, b.caseId);
    assert.ok(pc.json.issues.some((i: any) => i.key === "members" && i.code === "REPLACEMENT_REQUIRED"), "unchanged whole group is blocked: " + pc.text);
    const name = await patch(b.db, b.applicant, b.caseId, { applicantName: "Other" });
    assert.equal(name.status, 403, name.text);
    const grow = await patch(b.db, b.applicant, b.caseId, { members: [...ITEMS, { name: "Dee Lin", relation: "child" }] });
    assert.equal(grow.status, 200, grow.text);
    pc = await precheck(b.db, b.applicant, b.caseId);
    assert.equal(pc.json.passed, true, pc.text);
  });

  it("an MCP agent can patch only the targeted child under an open item correction and cannot submit", async () => {
    const { db, applicant, reviewer, caseId, slug } = await submittedCase("rg-s4-mcp");
    const req = await requestCorrection(db, reviewer, caseId, ["members[1].notes"]);
    assert.equal(req.status, 201, req.text);
    const bearer = await agentToken(db, applicant, slug);
    const v = await caseVersion(db, applicant, caseId);
    const bad = mcpData(await mcpCall(db, bearer, "patch_case", { caseId, version: v, fields: { members: [{ ...ITEMS[0], name: "Agent" }, ITEMS[1]] }, intentId: "s4-bad-1" }));
    const badText = JSON.stringify(bad);
    assert.ok(/FIELD_NOT_ALLOWED/.test(badText), badText.slice(0, 500));
    const good = mcpData(await mcpCall(db, bearer, "patch_case", { caseId, version: v, fields: { members: [ITEMS[0], { ...ITEMS[1], notes: "Agent note" }] }, intentId: "s4-good-1" }));
    assert.ok(!/FIELD_NOT_ALLOWED|isError/.test(JSON.stringify(good)), JSON.stringify(good).slice(0, 500));
    const view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.deepEqual(view.json.fields.members, [ITEMS[0], { ...ITEMS[1], notes: "Agent note" }]);
    assert.equal(view.json.status, "NEEDS_INFO", "agent patch never submits");
    assert.equal(view.json.receipts.length, 1);
  });
});

  it("an A2A agent patch_case enforces the same item-scoped correction restriction and cannot confirm or submit", async () => {
    const { db, applicant, reviewer, caseId, slug } = await submittedCase("rg-s4-a2a");
    const req = await requestCorrection(db, reviewer, caseId, ["members[1].notes"]);
    assert.equal(req.status, 201, req.text);
    const bearer = await agentToken(db, applicant, slug);
    const before = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.equal(before.json.status, "NEEDS_INFO");
    const v = before.json.version as number;

    // Out-of-scope edits: another item, another child of the targeted item, another field, removing an item.
    const outOfScope: Record<string, unknown>[] = [
      { members: [{ ...ITEMS[0], name: "Agent" }, ITEMS[1]] },
      { members: [ITEMS[0], { ...ITEMS[1], name: "Agent name" }] },
      { applicantName: "Agent" },
      { members: [ITEMS[0]] },
    ];
    for (const fields of outOfScope) {
      const bad = await a2aSend(db, bearer, { action: "patch_case", caseId, version: v, fields });
      const err = deepFind(bad, (x) => x.code === "FIELD_NOT_ALLOWED");
      assert.ok(err, "A2A out-of-scope patch rejected with FIELD_NOT_ALLOWED: " + JSON.stringify(fields) + " " + JSON.stringify(bad).slice(0, 600));
    }
    let view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.deepEqual(view.json.fields.members, ITEMS, "rejected A2A patches write nothing");
    assert.equal(view.json.fields.applicantName, "Lin");
    assert.equal(view.json.version, v);

    // The targeted child can be edited through A2A.
    const good = await a2aSend(db, bearer, { action: "patch_case", caseId, version: v, fields: { members: [ITEMS[0], { ...ITEMS[1], notes: "Agent note" }] } });
    assert.equal(deepFind(good, (x) => x.code === "FIELD_NOT_ALLOWED"), null, JSON.stringify(good).slice(0, 600));
    view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.deepEqual(view.json.fields.members, [ITEMS[0], { ...ITEMS[1], notes: "Agent note" }]);

    // The agent still cannot confirm or submit on the applicant's behalf.
    for (const action of ["approveAndSubmit", "approve_confirmation", "submit_case"]) {
      const denied = await a2aSend(db, bearer, { action, caseId, version: view.json.version });
      assert.ok(denied.error || deepFind(denied, (x) => typeof x.code === "string" && /FORBIDDEN|INVALID|NOT|UNSUPPORTED|UNKNOWN/.test(x.code)), action + " rejected: " + JSON.stringify(denied).slice(0, 400));
    }
    view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.equal(view.json.status, "NEEDS_INFO", "A2A never submits the correction");
    assert.equal(view.json.receipts.length, 1);
    const open = db.raw.prepare("SELECT state FROM corrections WHERE case_id = ?").get(caseId) as { state: string };
    assert.equal(open.state, "OPEN");
  });

  it("staff case detail lists every correction, including resolved item-scoped ones, oldest first", async () => {
    const { db, applicant, reviewer, caseId } = await submittedCase("rg-s4-history");
    let detail = await call(db, "GET", "/api/v1/reviewer/cases/" + caseId, { session: reviewer });
    assert.equal(detail.status, 200, detail.text);
    assert.deepEqual(detail.json.corrections, []);
    assert.equal(detail.json.correction, undefined);

    const req = await requestCorrection(db, reviewer, caseId, ["members[1].name"]);
    assert.equal(req.status, 201, req.text);
    detail = await call(db, "GET", "/api/v1/reviewer/cases/" + caseId, { session: reviewer });
    assert.equal(detail.json.corrections.length, 1);
    assert.equal(detail.json.corrections[0].state, "OPEN");
    assert.deepEqual(detail.json.corrections[0].keys, ["members[1].name"]);
    assert.equal(detail.json.correction.correctionId, detail.json.corrections[0].correctionId, "open correction field unchanged");

    // Applicant fixes the targeted child and resubmits; the correction closes.
    const ok = await patch(db, applicant, caseId, { members: [ITEMS[0], { ...ITEMS[1], name: "Cai Lin" }] });
    assert.equal(ok.status, 200, ok.text);
    const pc = await precheck(db, applicant, caseId);
    assert.equal(pc.json.passed, true, pc.text);
    const conf = await call(db, "POST", "/api/v1/cases/" + caseId + "/confirmations", { session: applicant, body: { version: await caseVersion(db, applicant, caseId), precheckId: pc.json.precheckId } });
    assert.equal(conf.status, 201, conf.text);
    const approved = await call(db, "POST", "/api/v1/confirmations/" + String(conf.json.confirmationUrl).split("/confirm/")[1] + "/approve", { session: applicant, body: { version: conf.json.version, approved: true } });
    assert.equal(approved.status, 200, approved.text);

    detail = await call(db, "GET", "/api/v1/reviewer/cases/" + caseId, { session: reviewer });
    assert.equal(detail.status, 200, detail.text);
    assert.equal(detail.json.correction, undefined, "no open correction after resubmission");
    assert.equal(detail.json.corrections.length, 1, detail.text);
    const c = detail.json.corrections[0];
    assert.equal(c.state, "CLOSED");
    assert.deepEqual(c.keys, ["members[1].name"]);
    assert.equal(c.reason, "Please correct the second family member.");
    assert.equal(c.closureKind, "RESUBMITTED");
    assert.ok(!Number.isNaN(Date.parse(c.createdAt)), c.createdAt);
    assert.ok(!Number.isNaN(Date.parse(c.closedAt)), c.closedAt);
    assert.ok(Date.parse(c.closedAt) >= Date.parse(c.createdAt));

    // A second correction is listed after the resolved one.
    const req2 = await requestCorrection(db, reviewer, caseId, ["members[0]"]);
    assert.equal(req2.status, 201, req2.text);
    detail = await call(db, "GET", "/api/v1/reviewer/cases/" + caseId, { session: reviewer });
    assert.deepEqual(detail.json.corrections.map((x: any) => [x.state, x.keys]), [["CLOSED", ["members[1].name"]], ["OPEN", ["members[0]"]]]);
    assert.equal(detail.json.correction.state, "OPEN");
    assert.deepEqual(detail.json.correction.keys, ["members[0]"]);

    // Another reviewer who is not assigned cannot read the history.
    const other = await login(db, "r_hr2").catch(() => null);
    if (other) {
      const denied = await call(db, "GET", "/api/v1/reviewer/cases/" + caseId, { session: other });
      assert.notEqual(denied.status, 200, denied.text);
    }
  });

describe("repeated groups leftovers", () => {
  it("legacy locales-map drafts keep non-default child labels and option labels", () => {
    const legacy = {
      slug: "legacy-group",
      title: "家庭成员登记",
      defaultLanguage: "zh-CN",
      languages: ["zh-CN", "en", "ja", "es"],
      fields: [{ key: "members", type: "group", required: true, label: "家庭成员", fields: [
        { key: "name", type: "text", required: true, label: "姓名" },
        { key: "relation", type: "select", label: "关系", options: [{ value: "child", label: "子女" }] },
      ] }],
      locales: {
        en: { title: "Family", fields: [{ key: "members", label: "Family members", fields: [
          { key: "name", label: "Name" },
          { key: "relation", label: "Relation", options: [{ value: "child", label: "Child" }] },
        ] }] },
      },
    };
    const { draft: d } = normalizeDraft(legacy, "legacy-group");
    const g = d.fields.find((f) => f.key === "members")!;
    assert.equal(g.label.en, "Family members");
    assert.equal(g.fields![0]!.label.en, "Name");
    assert.equal(g.fields![0]!.label["zh-CN"], "姓名");
    assert.equal(g.fields![1]!.label.en, "Relation");
    assert.equal(g.fields![1]!.options![0]!.label.en, "Child");
  });

  it("server-rendered staff pages format group answers instead of [object Object]", () => {
    const t = ((k: string, vars?: Record<string, string | number>) => (k === "group.itemTitle" ? "Item #" + vars?.index : k === "common.yes" ? "Yes" : k)) as any;
    const text = formatReviewValue(t, [{ name: "Bo", ok: true }, { name: "Cy" }]);
    assert.ok(!text.includes("[object Object]"), text);
    assert.equal(text, "Item #1 — name: Bo; ok: Yes\nItem #2 — name: Cy");
    assert.equal(formatReviewValue(t, "plain"), "plain");
  });

  it("admin editor preview shows sample group items instead of the placeholder", () => {
    const d: any = draft("rg-s4-preview");
    const p = previewDraft(d, 1, 1);
    const normal = p.scenarios.find((s) => s.name === "normal" && s.locale === "en")!;
    const g = normal.sample.fields.members as any;
    assert.ok(Array.isArray(g) && g.length >= 1, JSON.stringify(normal.sample.fields));
    assert.equal(g[0].name, "Sample");
    assert.equal(g[0].relation, "spouse");
    assert.equal(normal.sample.fields.applicantName, "示例");
  });
});
