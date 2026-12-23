// Round 17 staff console i18n: the reviewer case and inbox APIs return the locked form's label
// catalog, and the admin form list localizes the seeded relocation-webonly title. Fictional data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import { staffFormInfo, seededRelocationTitle } from "../../../packages/adapters/d1/src/staff-form-info.ts";
import { supplierOnboardingSample } from "../../../packages/forms/src/samples.ts";
import worker from "./index.ts";
import { adminListTitle } from "./staff/publishing.ts";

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

async function call(db: SqliteD1Database, method: string, path: string, opts: { session?: Session; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.session) {
    headers.cookie = opts.session.cookie;
    if (method !== "GET") {
      headers["x-csrf-token"] = opts.session.csrf;
      headers.origin = ORIGIN;
    }
  }
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  if (["POST", "PATCH", "PUT", "DELETE"].includes(method)) headers["idempotency-key"] = "staff-i18n-" + Math.random().toString(36).slice(2) + "-" + Date.now();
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

const LL = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });

function loanDraft(slug: string) {
  const d: any = supplierOnboardingSample(slug);
  d.visibility = "public";
  d.title = LL("设备借用申请", "Equipment loan request", "備品貸出申請", "Solicitud de préstamo de equipo");
  d.fields = [
    { key: "borrowerName", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("借用人姓名", "Borrower name", "借用者氏名", "Nombre del prestatario") },
    {
      key: "equipmentType", type: "select", required: true, webOnly: false, pasteAllowed: true,
      label: LL("设备类型", "Equipment type", "備品の種類", "Tipo de equipo"),
      options: [
        { value: "camera", label: LL("相机", "Camera", "カメラ", "Cámara") },
        { value: "projector", label: LL("投影仪", "Projector", "プロジェクター", "Proyector") },
      ],
    },
    { key: "agreeTerms", type: "boolean", required: true, webOnly: false, pasteAllowed: false, label: LL("同意借用须知", "I agree to the loan terms", "貸出規約に同意する", "Acepto las condiciones del préstamo") },
  ];
  d.rules = [];
  d.reviewGroup = { defaultReviewerId: "r_hr1", specialistId: "sp_hr" };
  return d;
}

describe("staff console i18n (round 17)", () => {
  it("admin form list localizes the seeded relocation-webonly title without changing stored data", async () => {
    const db = seeded();
    const before = db.raw.prepare("SELECT definition_json FROM form_drafts WHERE form_id = 'form_relocation_webonly'").get() as { definition_json: string };
    const editor = await login(db, "ed_hr");
    const list = await call(db, "GET", "/api/v1/admin/forms", { session: editor });
    assert.equal(list.status, 200, list.text);
    const webonly = list.json.find((f: { slug: string }) => f.slug === "relocation-webonly");
    assert.deepEqual(webonly.title, { "zh-CN": "安家补贴申请", en: "Relocation allowance application", ja: "転居手当の申請", es: "Solicitud de ayuda por traslado" });
    const relocation = list.json.find((f: { slug: string }) => f.slug === "relocation");
    assert.equal(relocation.title.ja, "転居手当の申請");
    const after = db.raw.prepare("SELECT definition_json FROM form_drafts WHERE form_id = 'form_relocation_webonly'").get() as { definition_json: string };
    assert.equal(after.definition_json, before.definition_json, "stored draft is not modified");

    const rules = [{ op: "allowedEvidence", keys: ["signedProof"] }];
    assert.equal(adminListTitle({ title: "安家补贴申请" } as never), "安家补贴申请", "without a slug nothing changes");
    assert.equal(adminListTitle({ title: "自定义标题", rules } as never, "relocation-webonly"), "自定义标题", "a renamed title is kept");
    assert.equal(adminListTitle({ title: "安家补贴申请", rules } as never, "other-form"), "安家补贴申请", "only relocation slugs are mapped");
    assert.equal(seededRelocationTitle({ title: "安家补贴申请", rules, locales: { en: { title: "x" } } }, "relocation-webonly"), null);
  });

  it("builds a localized label catalog for legacy relocation definitions and admin-published definitions", () => {
    const zh = JSON.parse(readFileSync(resolve(ROOT, "fixtures/manifest.zh-CN.json"), "utf8"));
    const legacy = staffFormInfo({ ...zh, locales: { en: JSON.parse(readFileSync(resolve(ROOT, "fixtures/manifest.en.json"), "utf8")) } }, "relocation");
    assert.equal(legacy.relocation, true);
    assert.equal(legacy.fields.find((f) => f.key === "renterName")!.label.en, "Tenant’s full name");
    assert.equal(legacy.title.en, "Relocation allowance application");

    const webonly = staffFormInfo({ ...zh, slug: "relocation-webonly", fields: [...zh.fields, { key: "identityCheck", type: "text", label: "身份核验码（仅网页）" }] }, "relocation-webonly");
    assert.equal(webonly.fields.find((f) => f.key === "signedProof")!.label.ja, "署名の証明書");
    assert.equal(webonly.fields.find((f) => f.key === "identityCheck")!.label.es, "Código de verificación de identidad (solo web)");

    const admin = staffFormInfo(loanDraft("loan"), "loan");
    assert.equal(admin.relocation, false);
    assert.equal(admin.fields.find((f) => f.key === "equipmentType")!.options![0]!.label.ja, "カメラ");
    const unlabeled = staffFormInfo({ defaultLanguage: "zh-CN", fields: [{ key: "noLabel", type: "text" }] }, "x");
    assert.deepEqual(unlabeled.fields[0]!.label, {});
  });

  it("reviewer case detail and inbox include the case form's label catalog", async () => {
    const db = seeded();
    const editor = await login(db, "ed_hr");
    const applicant = await login(db, "u_linxia");
    const reviewer = await login(db, "r_hr1");
    const slug = "staff-i18n-loan";
    assert.equal((await call(db, "POST", "/api/v1/admin/forms", { session: editor, body: { template: "blank", slug } })).status, 201);
    const cur = await call(db, "GET", "/api/v1/admin/forms/" + slug, { session: editor });
    const saved = await call(db, "PATCH", "/api/v1/admin/forms/" + slug, { session: editor, body: { draftRevision: cur.json.draftRevision, draft: { ...cur.json.draft, ...loanDraft(slug) } } });
    assert.equal(saved.status, 200, saved.text);
    const pub = await call(db, "POST", "/api/v1/admin/forms/" + slug + "/publish", { session: editor, body: { draftRevision: saved.json.draftRevision, channels: { web: true, mcp: true, a2a: true } } });
    assert.equal(pub.status, 200, pub.text);

    const created = await call(db, "POST", "/api/v1/forms/" + slug + "/cases", { session: applicant, body: { formVersion: pub.json.formVersion } });
    assert.equal(created.status, 201, created.text);
    const caseId = created.json.caseId as string;
    let view = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    const patched = await call(db, "PATCH", "/api/v1/cases/" + caseId, { session: applicant, body: { version: view.json.version, fields: { borrowerName: "林夏", equipmentType: "camera", agreeTerms: true } } });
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

    const detail = await call(db, "GET", "/api/v1/reviewer/cases/" + caseId, { session: reviewer });
    assert.equal(detail.status, 200, detail.text);
    assert.equal(detail.json.slug, slug);
    assert.equal(detail.json.form.relocation, false);
    assert.equal(detail.json.form.title.ja, "備品貸出申請");
    const eq = detail.json.form.fields.find((f: { key: string }) => f.key === "equipmentType");
    assert.equal(eq.label.es, "Tipo de equipo");
    assert.equal(eq.options.find((o: { value: string }) => o.value === "camera").label.en, "Camera");
    assert.equal(detail.json.snapshot.fields.equipmentType, "camera", "stored values are unchanged");

    const inbox = await call(db, "GET", "/api/v1/staff/inbox?limit=100", { session: reviewer });
    assert.equal(inbox.status, 200, inbox.text);
    const item = inbox.json.items.find((i: { caseId: string }) => i.caseId === caseId);
    assert.equal(item.form.title.en, "Equipment loan request");

    // Permissions unchanged: another applicant cannot read the reviewer view.
    const other = await login(db, "u_chen");
    const denied = await call(db, "GET", "/api/v1/reviewer/cases/" + caseId, { session: other });
    assert.equal(denied.status, 404, denied.text);
  });
});
