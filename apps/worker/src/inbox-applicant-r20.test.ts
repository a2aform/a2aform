// Round 20: the staff inbox shows a human-readable applicant where one is available.
// Order: stored display name (none stored today) > applicant name field of the latest formal
// submission > local account username > principal id. Fictional data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import { D1StaffStore } from "../../../packages/adapters/d1/src/d1-staff-store.ts";
import { supplierOnboardingSample } from "../../../packages/forms/src/samples.ts";
import worker from "./index.ts";
import { applicantNameFieldKey, chooseApplicantName, cleanName } from "./staff/applicant-name.ts";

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

async function call(db: SqliteD1Database, method: string, path: string, opts: { session?: Session; body?: unknown; bearer?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.session) {
    headers.cookie = opts.session.cookie;
    if (method !== "GET") {
      headers["x-csrf-token"] = opts.session.csrf;
      headers.origin = ORIGIN;
    }
  }
  if (opts.bearer) headers.authorization = "Bearer " + opts.bearer;
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  if (["POST", "PATCH", "PUT", "DELETE"].includes(method)) headers["idempotency-key"] = "inbox-r20-" + Math.random().toString(36).slice(2) + "-" + Date.now();
  const res = await worker.fetch(new Request(ORIGIN + path, { method, headers, body }) as never, envOf(db), ctx);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text };
}

async function login(db: SqliteD1Database, principalId: string, tenantId = "t_qingyu"): Promise<Session> {
  const res = await worker.fetch(new Request(ORIGIN + "/auth/local-login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ principalId, tenantId }) }) as never, envOf(db), ctx);
  assert.equal(res.status, 200);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const json = (await res.json()) as { csrfToken: string };
  return { cookie, csrf: json.csrfToken };
}

const LL = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });

async function publish(db: SqliteD1Database, editor: Session, slug: string, fields: unknown[]) {
  assert.equal((await call(db, "POST", "/api/v1/admin/forms", { session: editor, body: { template: "blank", slug } })).status, 201);
  const cur = await call(db, "GET", "/api/v1/admin/forms/" + slug, { session: editor });
  const d: any = supplierOnboardingSample(slug);
  d.visibility = "public";
  d.fields = fields;
  d.rules = [];
  d.reviewGroup = { defaultReviewerId: "r_hr1", specialistId: "sp_hr" };
  const saved = await call(db, "PATCH", "/api/v1/admin/forms/" + slug, { session: editor, body: { draftRevision: cur.json.draftRevision, draft: { ...cur.json.draft, ...d } } });
  assert.equal(saved.status, 200, saved.text);
  const pub = await call(db, "POST", "/api/v1/admin/forms/" + slug + "/publish", { session: editor, body: { draftRevision: saved.json.draftRevision, channels: { web: true, mcp: true, a2a: true } } });
  assert.equal(pub.status, 200, pub.text);
  return pub.json.formVersion as number;
}

async function submit(db: SqliteD1Database, applicant: Session, slug: string, formVersion: number, fields: Record<string, unknown>) {
  const created = await call(db, "POST", "/api/v1/forms/" + slug + "/cases", { session: applicant, body: { formVersion } });
  assert.equal(created.status, 201, created.text);
  const caseId = created.json.caseId as string;
  let view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
  const patched = await call(db, "PATCH", "/api/v1/cases/" + caseId, { session: applicant, body: { version: view.json.version, fields } });
  assert.equal(patched.status, 200, patched.text);
  view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
  const pre = await call(db, "POST", "/api/v1/cases/" + caseId + "/prechecks", { session: applicant, body: { version: view.json.version } });
  assert.equal(pre.status, 200, pre.text);
  const precheckId = pre.json.precheckId ?? pre.json.id;
  view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
  const conf = await call(db, "POST", "/api/v1/cases/" + caseId + "/confirmations", { session: applicant, body: { version: view.json.version, precheckId } });
  assert.ok(conf.status === 200 || conf.status === 201, conf.text);
  const confId = conf.json.confirmationId ?? conf.json.id ?? String(conf.json.confirmationUrl ?? "").split("/confirm/")[1];
  const approved = await call(db, "POST", "/api/v1/confirmations/" + confId + "/approve", { session: applicant, body: { version: conf.json.version ?? view.json.version, approved: true } });
  assert.ok(approved.status === 200 || approved.status === 201, approved.text);
  return caseId;
}

async function inboxItem(db: SqliteD1Database, reviewer: Session, caseId: string) {
  const inbox = await call(db, "GET", "/api/v1/staff/inbox?limit=100", { session: reviewer });
  assert.equal(inbox.status, 200, inbox.text);
  const item = inbox.json.items.find((i: { caseId: string }) => i.caseId === caseId);
  assert.ok(item, "case in inbox: " + inbox.text.slice(0, 400));
  return { item, text: inbox.text };
}

function addLocalAccount(db: SqliteD1Database, tenantId: string, username: string, principalId: string) {
  const now = 1766390400;
  db.raw.prepare("INSERT INTO local_accounts (tenant_id, username, principal_id, password_hash, created_at, updated_at) VALUES (?, ?, ?, 'x', ?, ?)").run(tenantId, username, principalId, now, now);
}

describe("inbox applicant name (round 20)", () => {
  it("detects the applicant name field from keys and four-language labels, never other people's or company names", () => {
    assert.equal(applicantNameFieldKey({ fields: [{ key: "applicantName", type: "text", label: { "zh-CN": "申请人姓名" } }] }), "applicantName");
    assert.equal(applicantNameFieldKey({ fields: [{ key: "applicant_name", type: "text", label: "x" }] }), "applicant_name");
    assert.equal(applicantNameFieldKey({ fields: [{ key: "fullName", type: "text", label: "x" }] }), "fullName");
    assert.equal(applicantNameFieldKey({ fields: [{ key: "who", type: "text", label: "Applicant name" }] }), "who");
    assert.equal(applicantNameFieldKey({ fields: [{ key: "who", type: "text", label: "申請者氏名" }] }), "who");
    assert.equal(applicantNameFieldKey({ fields: [{ key: "who", type: "text", label: "Nombre del solicitante" }] }), "who");
    // Seeded relocation: Chinese-only label, and the locales map of the localized definition.
    assert.equal(applicantNameFieldKey({ fields: [{ key: "renterName", type: "text", label: "承租人姓名" }] }), "renterName");
    assert.equal(applicantNameFieldKey({ fields: [{ key: "borrowerName", type: "text", label: LL("借用人姓名", "Borrower name", "借用者氏名", "Nombre del prestatario") }] }), null);
    assert.equal(applicantNameFieldKey({ fields: [{ key: "companyName", type: "text", label: LL("公司名称", "Company name", "会社名", "Nombre de la empresa") }] }), null);
    assert.equal(applicantNameFieldKey({ fields: [{ key: "ec", type: "text", label: LL("紧急联系人姓名", "Emergency contact name", "緊急連絡先氏名", "Nombre del contacto de emergencia") }] }), null);
    assert.equal(applicantNameFieldKey({ fields: [{ key: "applicantName", type: "textarea", label: "申请人姓名" }] }), null);
    assert.equal(applicantNameFieldKey({ fields: [{ key: "amount", type: "number", label: "申请人姓名" }] }), null);
    // Applicant key wins over the relocation field.
    assert.equal(applicantNameFieldKey({ fields: [{ key: "renterName", type: "text", label: "承租人姓名" }, { key: "applicantName", type: "text", label: "x" }] }), "applicantName");
    // Localized label in the locales map counts.
    assert.equal(applicantNameFieldKey({ fields: [{ key: "who", type: "text", label: "姓名栏" }], locales: { en: { fields: [{ key: "who", label: "Applicant's name" }] } } }), "who");
    assert.equal(applicantNameFieldKey(null), null);
  });

  it("chooses sources in order and cleans the value", () => {
    assert.deepEqual(chooseApplicantName({ principalId: "u_1", displayName: "Stored", formAnswerName: "Answer", localUsername: "user" }), { name: "Stored", source: "displayName" });
    assert.deepEqual(chooseApplicantName({ principalId: "u_1", formAnswerName: "Answer", localUsername: "user" }), { name: "Answer", source: "formAnswer" });
    assert.deepEqual(chooseApplicantName({ principalId: "u_1", formAnswerName: "   ", localUsername: "user" }), { name: "user", source: "localUsername" });
    assert.deepEqual(chooseApplicantName({ principalId: "u_1" }), { name: "u_1", source: "principalId" });
    assert.equal(cleanName("  林\n夏  "), "林 夏");
    assert.equal(cleanName(42), null);
    assert.equal(cleanName("x".repeat(200))!.length, 120);
  });

  it("inbox shows the name from the form's applicant name field, keeps the id, and uses the latest formal submission", async () => {
    const db = seeded();
    const editor = await login(db, "ed_hr");
    const applicant = await login(db, "u_linxia");
    const reviewer = await login(db, "r_hr1");
    const fv = await publish(db, editor, "r20-named", [
      { key: "applicantName", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("申请人姓名", "Applicant name", "申請者氏名", "Nombre del solicitante") },
    ]);
    const caseId = await submit(db, applicant, "r20-named", fv, { applicantName: "林夏" });
    const { item } = await inboxItem(db, reviewer, caseId);
    assert.equal(item.applicantId, "u_linxia");
    assert.equal(item.applicantName, "林夏");
    assert.equal(item.applicantNameSource, "formAnswer");
  });

  it("relocation shows the tenant name the applicant entered; a form without a name field falls back to the local username, then the id", async () => {
    const db = seeded();
    const editor = await login(db, "ed_hr");
    const applicant = await login(db, "u_linxia");
    const reviewer = await login(db, "r_hr1");

    // Relocation-style form: the person-name field is renterName (承租人姓名 in the seeded definition).
    const rv = await publish(db, editor, "r20-relocation-like", [
      { key: "renterName", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("承租人姓名", "Tenant’s full name", "賃借人の氏名", "Nombre completo del arrendatario") },
    ]);
    const relocCase = await submit(db, applicant, "r20-relocation-like", rv, { renterName: "林夏" });
    const reloc = (await inboxItem(db, reviewer, relocCase)).item;
    assert.equal(reloc.applicantName, "林夏");
    assert.equal(reloc.applicantNameSource, "formAnswer");
    assert.equal(reloc.applicantId, "u_linxia");

    // Form without any name field.
    const fv = await publish(db, editor, "r20-noname", [
      { key: "claimTitle", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("事由", "Title", "件名", "Concepto") },
      { key: "companyName", type: "text", required: false, webOnly: false, pasteAllowed: true, label: LL("公司名称", "Company name", "会社名", "Nombre de la empresa") },
    ]);
    const caseId = await submit(db, applicant, "r20-noname", fv, { claimTitle: "测试", companyName: "青屿公司" });
    let { item } = await inboxItem(db, reviewer, caseId);
    assert.equal(item.applicantName, "u_linxia", "no name source: principal id");
    assert.equal(item.applicantNameSource, "principalId");

    addLocalAccount(db, "t_qingyu", "linxia.local", "u_linxia");
    ({ item } = await inboxItem(db, reviewer, caseId));
    assert.equal(item.applicantName, "linxia.local");
    assert.equal(item.applicantNameSource, "localUsername");

    // Another tenant's local account with the same principal id is never used.
    db.raw.exec("DELETE FROM local_accounts WHERE tenant_id = 't_qingyu'");
    db.raw.prepare("INSERT OR IGNORE INTO principals (tenant_id, principal_id) VALUES ('t_other', 'u_linxia')").run();
    addLocalAccount(db, "t_other", "other-tenant-name", "u_linxia");
    ({ item } = await inboxItem(db, reviewer, caseId));
    assert.equal(item.applicantName, "u_linxia", "other tenant username not used");
  });

  it("local username lookup is tenant-scoped and tolerates a missing local_accounts table", async () => {
    const db = seeded();
    addLocalAccount(db, "t_qingyu", "linxia.local", "u_linxia");
    const store = new D1StaffStore(db as never);
    assert.deepEqual([...(await store.localUsernames("t_qingyu", ["u_linxia", "u_chen"]))], [["u_linxia", "linxia.local"]]);
    assert.equal((await store.localUsernames("t_other", ["u_linxia"])).size, 0);
    db.raw.exec("DROP TABLE local_accounts");
    assert.equal((await store.localUsernames("t_qingyu", ["u_linxia"])).size, 0);
  });

  it("applicant names are not exposed to applicants, unassigned reviewers or agents", async () => {
    const db = seeded();
    const editor = await login(db, "ed_hr");
    const applicant = await login(db, "u_linxia");
    const other = await login(db, "u_chen");
    const reviewer = await login(db, "r_hr1");
    const unassigned = await login(db, "r_hr2");
    const fv = await publish(db, editor, "r20-private-name", [
      { key: "applicantName", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("申请人姓名", "Applicant name", "申請者氏名", "Nombre del solicitante") },
    ]);
    const caseId = await submit(db, applicant, "r20-private-name", fv, { applicantName: "林夏秘密" });
    assert.equal((await inboxItem(db, reviewer, caseId)).item.applicantName, "林夏秘密");

    const un = await call(db, "GET", "/api/v1/staff/inbox?limit=100", { session: unassigned });
    assert.equal(un.text.includes("林夏秘密"), false, un.text.slice(0, 300));
    assert.equal(un.text.includes(caseId), false);
    for (const s of [applicant, other]) {
      const r = await call(db, "GET", "/api/v1/staff/inbox?limit=100", { session: s });
      assert.equal(r.text.includes("林夏秘密"), false);
      const mine = await call(db, "GET", "/api/v1/forms/r20-private-name/cases", { session: s });
      assert.equal(mine.text.includes("applicantName\":\"林夏秘密") && s === other, false);
      assert.equal(mine.text.includes("applicantNameSource"), false);
    }
    const agent = await call(db, "GET", "/api/v1/staff/inbox?limit=100", { bearer: "a2a_at_local_linxia_relocation" });
    assert.notEqual(agent.status, 200, agent.text);
    assert.equal(agent.text.includes("林夏秘密"), false);
    const anon = await call(db, "GET", "/api/v1/staff/inbox?limit=100");
    assert.equal(anon.status, 401);
  });
});
