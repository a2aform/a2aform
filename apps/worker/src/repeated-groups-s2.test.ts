// Repeated groups (Slice 2) through the worker: an admin draft with a group edited through the
// admin API keeps children and min/max, invalid group definitions are reported by publish checks,
// and the reviewer case detail exposes localized group child labels for the staff console.
// Fictional data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import { staffFormInfo } from "../../../packages/adapters/d1/src/staff-form-info.ts";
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
  if (["POST", "PATCH", "PUT", "DELETE"].includes(method)) headers["idempotency-key"] = "rgs2-" + Math.random().toString(36).slice(2) + "-" + Date.now();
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

function groupDraft(slug: string) {
  const d: any = supplierOnboardingSample(slug);
  d.visibility = "public";
  d.title = LL("家庭成员登记", "Family members form", "家族情報登録", "Registro de familiares");
  d.fields = [
    { key: "applicantName", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("申请人", "Applicant", "申請者", "Solicitante") },
    {
      key: "members", type: "group", required: true, webOnly: false, pasteAllowed: false, minItems: 1, maxItems: 3,
      label: LL("家庭成员", "Family members", "家族メンバー", "Familiares"),
      fields: [
        { key: "name", type: "text", required: true, webOnly: false, label: LL("姓名", "Name", "氏名", "Nombre") },
        { key: "relation", type: "select", required: true, webOnly: false, label: LL("关系", "Relation", "続柄", "Parentesco"),
          options: [{ value: "spouse", label: LL("配偶", "Spouse", "配偶者", "Cónyuge") }, { value: "child", label: LL("子女", "Child", "子", "Hijo/a") }] },
        { key: "notes", type: "textarea", required: false, webOnly: false, label: LL("备注", "Notes", "備考", "Notas") },
      ],
    },
  ];
  d.rules = [];
  d.reviewGroup = { defaultReviewerId: "r_hr1", specialistId: "sp_hr" };
  return d;
}

describe("repeated groups (Slice 2) admin drafts and staff form info", () => {
  it("staffFormInfo describes group child fields with localized labels and option labels", () => {
    const info = staffFormInfo(groupDraft("family"), "family");
    const g = info.fields.find((f) => f.key === "members")!;
    assert.equal(g.type, "group");
    assert.deepEqual(g.fields!.map((c) => c.key), ["name", "relation", "notes"]);
    assert.equal(g.fields![0]!.label.ja, "氏名");
    assert.equal(g.fields![2]!.type, "textarea");
    assert.equal(g.fields![1]!.options![1]!.label.es, "Hijo/a");
    assert.equal(info.fields.find((f) => f.key === "applicantName")!.fields, undefined);
  });

  it("admin saves an edited group draft, reports invalid group settings, and reviewer detail carries child labels", async () => {
    const db = seeded();
    const admin = await login(db, "ed_hr");
    const applicant = await login(db, "u_linxia");
    const reviewer = await login(db, "r_hr1");
    const slug = "family-members-s2";

    assert.equal((await call(db, "POST", "/api/v1/admin/forms", { session: admin, body: { slug, template: "blank" } })).status, 201);
    let cur = await call(db, "GET", "/api/v1/admin/forms/" + slug, { session: admin });
    const draft = groupDraft(slug);
    let saved = await call(db, "PATCH", "/api/v1/admin/forms/" + slug, { session: admin, body: { draftRevision: cur.json.draftRevision, draft } });
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual(saved.json.issues.filter((i: any) => i.severity === "error"), []);

    // Editor reorders children and changes maxItems: the saved draft round-trips unchanged.
    cur = await call(db, "GET", "/api/v1/admin/forms/" + slug, { session: admin });
    const edited = structuredClone(cur.json.draft);
    const g = edited.fields.find((f: any) => f.key === "members");
    g.fields = [g.fields[2], g.fields[0], g.fields[1]];
    g.maxItems = 2;
    saved = await call(db, "PATCH", "/api/v1/admin/forms/" + slug, { session: admin, body: { draftRevision: cur.json.draftRevision, draft: edited } });
    assert.equal(saved.status, 200, saved.text);
    cur = await call(db, "GET", "/api/v1/admin/forms/" + slug, { session: admin });
    const stored = cur.json.draft.fields.find((f: any) => f.key === "members");
    assert.deepEqual(stored.fields.map((c: any) => c.key), ["notes", "name", "relation"]);
    assert.equal(stored.maxItems, 2);
    assert.equal(stored.fields[2].options[0].label.en, "Spouse");

    // Invalid group settings are reported (draft save keeps them; publish checks block).
    const invalid = structuredClone(cur.json.draft);
    const ig = invalid.fields.find((f: any) => f.key === "members");
    ig.minItems = 3;
    ig.maxItems = 2;
    ig.fields = [];
    saved = await call(db, "PATCH", "/api/v1/admin/forms/" + slug, { session: admin, body: { draftRevision: cur.json.draftRevision, draft: invalid } });
    assert.equal(saved.status, 200, saved.text);
    const codes = saved.json.issues.map((i: any) => i.code);
    assert.ok(codes.includes("GROUP_MAX_ITEMS_INVALID"), JSON.stringify(codes));
    assert.ok(codes.includes("GROUP_FIELDS_EMPTY"), JSON.stringify(codes));
    const blocked = await call(db, "POST", "/api/v1/admin/forms/" + slug + "/publish", { session: admin, body: { draftRevision: saved.json.draftRevision, channels: { web: true } } });
    assert.notEqual(blocked.status, 200);

    // Restore the valid draft and publish.
    cur = await call(db, "GET", "/api/v1/admin/forms/" + slug, { session: admin });
    saved = await call(db, "PATCH", "/api/v1/admin/forms/" + slug, { session: admin, body: { draftRevision: cur.json.draftRevision, draft: edited } });
    assert.equal(saved.status, 200, saved.text);
    const published = await call(db, "POST", "/api/v1/admin/forms/" + slug + "/publish", { session: admin, body: { draftRevision: saved.json.draftRevision, channels: { web: true } } });
    assert.equal(published.status, 200, published.text);

    // Applicant fills two items, one with multiline notes, and submits.
    const c = await call(db, "POST", "/api/v1/forms/" + slug + "/cases", { session: applicant, body: { formVersion: 1 } });
    assert.equal(c.status, 201, c.text);
    const caseId = c.json.caseId as string;
    const note = "Allergic to peanuts\nNeeds a seat near the exit";
    const patched = await call(db, "PATCH", "/api/v1/cases/" + caseId, { session: applicant, body: { version: 1, fields: { applicantName: "Lin", members: [
      { notes: note, name: "Bo", relation: "spouse" },
      { notes: "", name: "Cy", relation: "child" },
    ] } } });
    assert.equal(patched.status, 200, patched.text);
    const pOk = await call(db, "POST", "/api/v1/cases/" + caseId + "/prechecks", { session: applicant, body: { version: patched.json.version } });
    assert.equal(pOk.json.passed, true, pOk.text);
    const conf = await call(db, "POST", "/api/v1/cases/" + caseId + "/confirmations", { session: applicant, body: { version: patched.json.version, precheckId: pOk.json.precheckId } });
    assert.equal(conf.status, 201, conf.text);
    const approved = await call(db, "POST", "/api/v1/confirmations/" + String(conf.json.confirmationUrl).split("/confirm/")[1] + "/approve", { session: applicant, body: { version: conf.json.version, approved: true } });
    assert.equal(approved.status, 200, approved.text);

    const detail = await call(db, "GET", "/api/v1/reviewer/cases/" + caseId, { session: reviewer });
    assert.equal(detail.status, 200, detail.text);
    const fields = detail.json.snapshot?.fields ?? detail.json.fields;
    assert.equal(fields.members.length, 2);
    assert.equal(fields.members[0].notes, note);
    const fg = detail.json.form.fields.find((f: any) => f.key === "members");
    assert.equal(fg.type, "group");
    assert.deepEqual(fg.fields.map((x: any) => x.key), ["notes", "name", "relation"]);
    assert.equal(fg.fields[0].label.ja, "備考");
    assert.equal(fg.fields[2].options[1].label.es, "Hijo/a");
  });
});
