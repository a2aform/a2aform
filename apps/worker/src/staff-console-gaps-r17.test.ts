// Round 17 staff console gaps: localized default correction reason, localized seeded
// relocation-webonly definition for applicants and MCP, and the applicant column of the staff inbox.
// Fictional data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import { DEFAULT_CORRECTION_REASON, localizeCorrectionReason } from "../../../packages/forms/src/correction-reason.ts";
import { withSeededRelocationLocales } from "../../../packages/forms/src/seeded-relocation-locales.ts";
import { supplierOnboardingSample } from "../../../packages/forms/src/samples.ts";
import worker from "./index.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const ORIGIN = "http://127.0.0.1:8787";
const LANGS = ["zh-CN", "en", "ja", "es"] as const;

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

async function call(db: SqliteD1Database, method: string, path: string, opts: { session?: Session; body?: unknown; lang?: string; bearer?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.session) {
    headers.cookie = opts.session.cookie;
    if (method !== "GET") {
      headers["x-csrf-token"] = opts.session.csrf;
      headers.origin = ORIGIN;
    }
  }
  if (opts.bearer) headers.authorization = "Bearer " + opts.bearer;
  if (opts.lang) headers["accept-language"] = opts.lang;
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  if (["POST", "PATCH", "PUT", "DELETE"].includes(method)) headers["idempotency-key"] = "gaps-" + Math.random().toString(36).slice(2) + "-" + Date.now();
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

async function mcpGetForm(db: SqliteD1Database, slug: string, locale: string, bearer: string) {
  const res = await worker.fetch(new Request(ORIGIN + "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + bearer },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_form", arguments: { formUrl: ORIGIN + "/f/" + slug, locale } } }),
  }) as never, envOf(db), ctx);
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : text);
}

const LL = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });

function loanDraft(slug: string) {
  const d: any = supplierOnboardingSample(slug);
  d.visibility = "public";
  d.title = LL("设备借用申请", "Equipment loan request", "備品貸出申請", "Solicitud de préstamo de equipo");
  d.fields = [
    { key: "borrowerName", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("借用人姓名", "Borrower name", "借用者氏名", "Nombre del prestatario") },
    { key: "agreeTerms", type: "boolean", required: true, webOnly: false, pasteAllowed: false, label: LL("同意借用须知", "I agree to the loan terms", "貸出規約に同意する", "Acepto las condiciones del préstamo") },
  ];
  d.rules = [];
  d.reviewGroup = { defaultReviewerId: "r_hr1", specialistId: "sp_hr" };
  return d;
}

async function publishLoan(db: SqliteD1Database, editor: Session, slug: string) {
  assert.equal((await call(db, "POST", "/api/v1/admin/forms", { session: editor, body: { template: "blank", slug } })).status, 201);
  const cur = await call(db, "GET", "/api/v1/admin/forms/" + slug, { session: editor });
  const saved = await call(db, "PATCH", "/api/v1/admin/forms/" + slug, { session: editor, body: { draftRevision: cur.json.draftRevision, draft: { ...cur.json.draft, ...loanDraft(slug) } } });
  assert.equal(saved.status, 200, saved.text);
  const pub = await call(db, "POST", "/api/v1/admin/forms/" + slug + "/publish", { session: editor, body: { draftRevision: saved.json.draftRevision, channels: { web: true, mcp: true, a2a: true } } });
  assert.equal(pub.status, 200, pub.text);
  return pub.json.formVersion as number;
}

async function submitLoan(db: SqliteD1Database, applicant: Session, slug: string, formVersion: number) {
  const created = await call(db, "POST", "/api/v1/forms/" + slug + "/cases", { session: applicant, body: { formVersion } });
  assert.equal(created.status, 201, created.text);
  const caseId = created.json.caseId as string;
  let view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
  const patched = await call(db, "PATCH", "/api/v1/cases/" + caseId, { session: applicant, body: { version: view.json.version, fields: { borrowerName: "林夏", agreeTerms: true } } });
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

async function requestCorrection(db: SqliteD1Database, reviewer: Session, caseId: string, reason: string) {
  const detail = await call(db, "GET", "/api/v1/reviewer/cases/" + caseId, { session: reviewer });
  assert.equal(detail.status, 200, detail.text);
  const r = await call(db, "POST", "/api/v1/cases/" + caseId + "/corrections", { session: reviewer, body: { version: detail.json.version, keys: ["borrowerName"], reason } });
  assert.equal(r.status, 201, r.text);
}

describe("staff console gaps (round 17)", () => {
  it("default correction reason is shown in the viewer's language; reviewer-written reasons are unchanged", async () => {
    assert.equal(localizeCorrectionReason(DEFAULT_CORRECTION_REASON, "ja"), "指定された項目を差し替えるか、追加で提出してください。");
    assert.equal(localizeCorrectionReason(DEFAULT_CORRECTION_REASON, "zh-CN"), "请替换或补充所要求的项目。");
    assert.equal(localizeCorrectionReason(DEFAULT_CORRECTION_REASON, "es-MX"), "Sustituye o completa el elemento solicitado.");
    assert.equal(localizeCorrectionReason("Please replace the requested item. Thanks", "ja"), "Please replace the requested item. Thanks");
    assert.equal(localizeCorrectionReason("请补充签字页", "en"), "请补充签字页");

    const db = seeded();
    const editor = await login(db, "ed_hr");
    const applicant = await login(db, "u_linxia");
    const reviewer = await login(db, "r_hr1");
    const fv = await publishLoan(db, editor, "gaps-loan-a");
    const withDefault = await submitLoan(db, applicant, "gaps-loan-a", fv);
    const written = await submitLoan(db, applicant, "gaps-loan-a", fv);
    await requestCorrection(db, reviewer, withDefault, DEFAULT_CORRECTION_REASON);
    await requestCorrection(db, reviewer, written, "Please upload the signed page (written by reviewer).");

    const stored = db.raw.prepare("SELECT reason FROM corrections WHERE case_id = ?").get(withDefault) as { reason: string };
    assert.equal(stored.reason, DEFAULT_CORRECTION_REASON, "stored reason is not rewritten");

    const expectDefault: Record<string, string> = {
      "zh-CN": "请替换或补充所要求的项目。",
      en: DEFAULT_CORRECTION_REASON,
      ja: "指定された項目を差し替えるか、追加で提出してください。",
      es: "Sustituye o completa el elemento solicitado.",
    };
    for (const lang of LANGS) {
      const v = await call(db, "GET", "/api/v1/cases/" + withDefault, { session: applicant, lang });
      assert.equal(v.status, 200, v.text);
      assert.equal(v.json.correction.reason, expectDefault[lang], "applicant sees default in " + lang);
      const w = await call(db, "GET", "/api/v1/cases/" + written, { session: applicant, lang });
      assert.equal(w.json.correction.reason, "Please upload the signed page (written by reviewer).", "reviewer-written reason unchanged in " + lang);
      const d = await call(db, "GET", "/api/v1/reviewer/cases/" + withDefault, { session: reviewer, lang });
      assert.equal(d.json.correction.reason, expectDefault[lang], "reviewer detail default in " + lang);
    }
  });

  it("seeded relocation-webonly is shown in the requested language on the manifest and MCP get_form, without changing stored data or channels", async () => {
    const db = seeded();
    const applicant = await login(db, "u_linxia");
    const q = (t: string) => db.raw.prepare(t).all();
    const before = JSON.stringify([q("SELECT * FROM form_versions WHERE form_id = 'form_relocation_webonly'"), q("SELECT * FROM form_drafts WHERE form_id = 'form_relocation_webonly'"), q("SELECT * FROM forms WHERE form_id = 'form_relocation_webonly'")]);

    const titles: Record<string, string> = { "zh-CN": "安家补贴申请", en: "Relocation allowance application", ja: "転居手当の申請", es: "Solicitud de ayuda por traslado" };
    const names: Record<string, string> = { "zh-CN": "承租人姓名", en: "Tenant’s full name", ja: "賃借人の氏名", es: "Nombre completo del arrendatario" };
    for (const lang of LANGS) {
      const w = await call(db, "GET", "/api/v1/forms/relocation-webonly/manifest?lang=" + lang, { session: applicant });
      const r = await call(db, "GET", "/api/v1/forms/relocation/manifest?lang=" + lang, { session: applicant });
      assert.equal(w.status, 200, w.text);
      assert.equal(w.json.slug, "relocation-webonly");
      assert.equal(w.json.title, titles[lang], "webonly title " + lang);
      assert.equal(w.json.title, r.json.title);
      assert.equal(w.json.recipient, r.json.recipient);
      assert.equal(w.json.purpose, r.json.purpose);
      for (const f of r.json.fields) {
        const wf = w.json.fields.find((x: { key: string }) => x.key === f.key);
        assert.equal(wf.label, f.label, f.key + " label " + lang);
        assert.equal(wf.help, f.help, f.key + " help " + lang);
      }
      assert.equal(w.json.fields.find((x: { key: string }) => x.key === "renterName").label, names[lang]);
      const id = w.json.fields.find((x: { key: string }) => x.key === "identityCheck");
      assert.equal(id.webOnly, true, "webOnly flag kept");
      if (lang !== "zh-CN") assert.notEqual(id.label, "身份核验码（仅网页）");
      assert.equal(w.json.locales, undefined, "locales map is not exposed");
      assert.deepEqual(w.json.endpoints, { form: "/f/relocation-webonly", manifest: "/api/v1/forms/relocation-webonly/manifest", mcp: "/mcp", a2a: "/a2a", agentCard: "/.well-known/agent-card.json" }, "discovery endpoints unchanged " + lang);

      const mw = await mcpGetForm(db, "relocation-webonly", lang, "a2a_at_local_linxia_webonly");
      const mr = await mcpGetForm(db, "relocation", lang, "a2a_at_local_linxia_relocation");
      const wm = mw.result?.structuredContent?.manifest ?? JSON.parse(mw.result.content[0].text).manifest;
      const rm = mr.result?.structuredContent?.manifest ?? JSON.parse(mr.result.content[0].text).manifest;
      assert.equal(wm.title, rm.title, "MCP webonly title " + lang);
      assert.equal(wm.fields.find((x: { key: string }) => x.key === "signedProof").label, rm.fields.find((x: { key: string }) => x.key === "signedProof").label);
    }
    const after = JSON.stringify([q("SELECT * FROM form_versions WHERE form_id = 'form_relocation_webonly'"), q("SELECT * FROM form_drafts WHERE form_id = 'form_relocation_webonly'"), q("SELECT * FROM forms WHERE form_id = 'form_relocation_webonly'")]);
    assert.equal(after, before, "stored definitions and channel flags unchanged");

    // Only built-in, untranslated relocation variants are mapped.
    const zh = JSON.parse(readFileSync(resolve(ROOT, "fixtures/manifest.zh-CN.json"), "utf8"));
    assert.equal(withSeededRelocationLocales({ ...zh, title: "自定义标题" }, "relocation-webonly").locales, undefined);
    assert.equal(withSeededRelocationLocales({ ...zh }, "other-form").locales, undefined);
    const withLocales = { ...zh, locales: { en: { title: "x" } } };
    assert.equal(withSeededRelocationLocales(withLocales, "relocation-webonly"), withLocales);
  });

  it("staff inbox returns the applicant to the assigned reviewer only", async () => {
    const db = seeded();
    const editor = await login(db, "ed_hr");
    const applicant = await login(db, "u_linxia");
    const reviewer = await login(db, "r_hr1");
    const fv = await publishLoan(db, editor, "gaps-loan-b");
    const caseId = await submitLoan(db, applicant, "gaps-loan-b", fv);

    const inbox = await call(db, "GET", "/api/v1/staff/inbox?limit=100", { session: reviewer });
    assert.equal(inbox.status, 200, inbox.text);
    const item = inbox.json.items.find((i: { caseId: string }) => i.caseId === caseId);
    assert.ok(item, "case is in the assigned reviewer's inbox: " + inbox.text.slice(0, 600));
    assert.equal(item.applicantId, "u_linxia");

    // Reviewers who are not assigned the case do not see it or its applicant.
    const other = await login(db, "r_hr2");
    const otherInbox = await call(db, "GET", "/api/v1/staff/inbox?limit=100", { session: other });
    assert.equal(otherInbox.status, 200, otherInbox.text);
    assert.equal(otherInbox.json.items.some((i: { caseId: string }) => i.caseId === caseId), false);
    assert.equal(otherInbox.text.includes(caseId), false);

    // Applicants and other tenants cannot read the inbox.
    // Applicants get an empty inbox: no cases and no applicant identity.
    const applicantInbox = await call(db, "GET", "/api/v1/staff/inbox?limit=100", { session: applicant });
    assert.ok([200, 403, 404].includes(applicantInbox.status), applicantInbox.text);
    assert.equal(applicantInbox.text.includes(caseId), false, applicantInbox.text);
    if (applicantInbox.status === 200) assert.deepEqual(applicantInbox.json.items, []);
  });
});
