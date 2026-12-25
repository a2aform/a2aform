// A2A Form · 第十七轮通用表单审计的回归测试：确认预览返回表单 slug、代理读取表单按语言返回文字、
// 内置预检问题四语提示、管理列表旧版表单标题本地化。全部使用虚构数据。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import { supplierOnboardingSample } from "../../../packages/forms/src/samples.ts";
import worker from "./index.ts";
import { builtinIssueCopy, genericIssueCopy } from "./generic-messages.ts";
import { localizeManifestForLocale } from "./wiring.ts";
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

async function call(db: SqliteD1Database, method: string, path: string, opts: { session?: Session; body?: unknown; lang?: string; headers?: Record<string, string>; multipart?: FormData } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.session) {
    headers.cookie = opts.session.cookie;
    if (method !== "GET") {
      headers["x-csrf-token"] = opts.session.csrf;
      headers.origin = ORIGIN;
    }
  }
  if (opts.lang) headers["accept-language"] = opts.lang;
  if (["POST", "PATCH", "PUT", "DELETE"].includes(method)) headers["idempotency-key"] = "r17-audit-" + Math.random().toString(36).slice(2) + "-" + Date.now();
  let body: string | FormData | undefined;
  if (opts.multipart) body = opts.multipart;
  else if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const res = await worker.fetch(new Request(ORIGIN + path, { method, headers, body }) as never, envOf(db), ctx);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers };
}

async function login(db: SqliteD1Database, principalId: string): Promise<Session> {
  const res = await worker.fetch(new Request(ORIGIN + "/auth/local-login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ principalId, tenantId: "t_qingyu" }) }) as never, envOf(db), ctx);
  assert.equal(res.status, 200);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const json = (await res.json()) as { csrfToken?: string };
  let csrf = json.csrfToken ?? "";
  if (!csrf) {
    const s = await call(db, "GET", "/auth/session", { session: { cookie, csrf: "" } });
    csrf = s.json?.csrfToken ?? "";
  }
  return { cookie, csrf };
}

async function publishSupplier(db: SqliteD1Database, slug: string): Promise<number> {
  const editor = await login(db, "ed_hr");
  const created = await call(db, "POST", "/api/v1/admin/forms", { session: editor, body: { template: "blank", slug } });
  assert.equal(created.status, 201, created.text);
  const draftRes = await call(db, "GET", `/api/v1/admin/forms/${slug}`, { session: editor });
  const draft = { ...supplierOnboardingSample(slug), reviewGroup: { defaultReviewerId: "r_hr1", specialistId: "sp_hr" } };
  const saved = await call(db, "PATCH", `/api/v1/admin/forms/${slug}`, { session: editor, body: { draftRevision: draftRes.json.draftRevision, draft } });
  assert.equal(saved.status, 200, saved.text);
  const pub = await call(db, "POST", `/api/v1/admin/forms/${slug}/publish`, { session: editor, body: { draftRevision: saved.json.draftRevision, channels: { web: true, mcp: true, a2a: true } } });
  assert.equal(pub.status, 200, pub.text);
  return pub.json.formVersion as number;
}

describe("generic forms audit (round 17)", () => {
  it("confirmation preview names the form slug so a reloaded /confirm page shows the right form", async () => {
    const db = seeded();
    const slug = "r17-supplier-regression";
    const fv = await publishSupplier(db, slug);
    const applicant = await login(db, "u_linxia");
    const created = await call(db, "POST", `/api/v1/forms/${slug}/cases`, { session: applicant, body: { formVersion: fv } });
    assert.equal(created.status, 201, created.text);
    const caseId = created.json.caseId as string;
    const patched = await call(db, "PATCH", `/api/v1/cases/${caseId}`, {
      session: applicant,
      body: { version: created.json.version, fields: { companyName: "青屿示例供应链有限公司", contactEmail: "contact@supplier.example", contactPhone: "+86 10 5555 0100", creditCode: "91310000MA1FL0XY2B", employeeCount: 120, supplierType: "manufacturer", licenseNo: "BL-5521" } },
    });
    assert.equal(patched.status, 200, patched.text);
    let version = (await call(db, "GET", `/api/v1/cases/${caseId}`, { session: applicant })).json.version as number;
    const fd = new FormData();
    fd.set("version", String(version));
    fd.set("key", "businessLicense");
    const pdf = `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n4 0 obj << /Length 44 >> stream\nBT /F1 12 Tf 72 720 Td (Business license: BL-5521) Tj ET\nendstream endobj\n%%EOF\n`;
    fd.set("file", new File([pdf], "license-BL-5521.pdf", { type: "application/pdf" }));
    const up = await call(db, "POST", `/api/v1/cases/${caseId}/attachments`, { session: applicant, multipart: fd });
    assert.equal(up.status, 200, up.text);
    version = (await call(db, "GET", `/api/v1/cases/${caseId}`, { session: applicant })).json.version as number;
    const pc = await call(db, "POST", `/api/v1/cases/${caseId}/prechecks`, { session: applicant, body: { version } });
    assert.equal(pc.status, 200, pc.text);
    assert.equal(pc.json.passed, true, JSON.stringify(pc.json.issues));
    version = (await call(db, "GET", `/api/v1/cases/${caseId}`, { session: applicant })).json.version as number;
    const conf = await call(db, "POST", `/api/v1/cases/${caseId}/confirmations`, { session: applicant, body: { version, precheckId: pc.json.precheckId } });
    assert.equal(conf.status, 201, conf.text);
    const confirmationId = String(conf.json.confirmationUrl).split("/confirm/")[1]!;
    const preview = await call(db, "GET", `/confirm/${confirmationId}`, { session: applicant, headers: { accept: "application/json" } });
    assert.equal(preview.status, 200, preview.text);
    assert.equal(preview.json.slug, slug);
    assert.equal(preview.json.caseView.caseId, caseId);
  });

  it("built-in precheck issues are localized in zh-CN, en, ja and es", async () => {
    const db = seeded();
    const applicant = await login(db, "u_linxia");
    const created = await call(db, "POST", "/api/v1/forms/relocation/cases", { session: applicant, body: { formVersion: 3 } });
    assert.equal(created.status, 201, created.text);
    const caseId = created.json.caseId as string;
    const expected: Record<string, string> = { "zh-CN": "请补充这一项。", en: "Please complete this item.", ja: "この項目を入力してください。", es: "Completa este apartado." };
    for (const [lang, message] of Object.entries(expected)) {
      const version = (await call(db, "GET", `/api/v1/cases/${caseId}`, { session: applicant })).json.version as number;
      const pc = await call(db, "POST", `/api/v1/cases/${caseId}/prechecks`, { session: applicant, body: { version }, lang });
      assert.equal(pc.status, 200, pc.text);
      const missing = pc.json.issues.find((i: { code: string }) => i.code === "MISSING");
      assert.ok(missing, JSON.stringify(pc.json));
      assert.equal(missing.message, message, lang);
    }
    // date order on the relocation form
    const version = (await call(db, "GET", `/api/v1/cases/${caseId}`, { session: applicant })).json.version as number;
    await call(db, "PATCH", `/api/v1/cases/${caseId}`, { session: applicant, body: { version, fields: { leaseStart: "2026-06-01", leaseEnd: "2026-05-01" } } });
    const v2 = (await call(db, "GET", `/api/v1/cases/${caseId}`, { session: applicant })).json.version as number;
    const range = await call(db, "POST", `/api/v1/cases/${caseId}/prechecks`, { session: applicant, body: { version: v2 }, lang: "ja" });
    const invalid = range.json.issues.find((i: { code: string }) => i.code === "INVALID_RANGE");
    assert.equal(invalid?.message, "終了日は開始日以降の日付にしてください。", JSON.stringify(range.json));
  });

  it("the editor default code REQUIRED_WHEN uses the conditionally-required wording", () => {
    assert.equal(genericIssueCopy("REQUIRED_WHEN", "zh-CN", new Set(["REQUIRED_WHEN"]))?.message, "根据已填写的其他内容，此项必须填写。");
    assert.equal(genericIssueCopy("REQUIRED_WHEN", "en", new Set(["REQUIRED_WHEN"]))?.message, "This item is required based on your other answers.");
    assert.equal(genericIssueCopy("REQUIRED_WHEN", "ja", new Set(["REQUIRED_WHEN"]))?.message, "他の回答内容により、この項目は必須です。");
    assert.equal(genericIssueCopy("REQUIRED_WHEN", "es", new Set(["REQUIRED_WHEN"]))?.message, "Este dato es obligatorio según tus otras respuestas.");
    assert.equal(builtinIssueCopy("MISSING", "en")?.message, "Please complete this item.");
    assert.equal(builtinIssueCopy("UNKNOWN_CODE", "en"), null);
  });

  it("agent get_form manifests are localized to the requested locale", () => {
    const legacy = { slug: "relocation", defaultLanguage: "zh-CN", title: "安家补贴申请", fields: [{ key: "renterName", label: "承租人姓名" }], locales: { en: { slug: "relocation", defaultLanguage: "zh-CN", title: "Relocation allowance application", fields: [{ key: "renterName", label: "Tenant's full name" }] } } };
    const legacyEn = localizeManifestForLocale(legacy, "en");
    assert.equal(legacyEn.title, "Relocation allowance application");
    assert.equal((legacyEn.fields as any)[0].label, "Tenant's full name");
    assert.equal("locales" in legacyEn, false);
    assert.equal(localizeManifestForLocale(legacy, "zh-CN").title, "安家补贴申请");

    const admin = { slug: "loan", defaultLanguage: "zh-CN", title: { "zh-CN": "设备借用申请", en: "Equipment loan request", ja: "備品貸出申請" }, fields: [{ key: "equipmentType", label: { "zh-CN": "设备类型", ja: "備品の種類" }, options: [{ value: "camera", label: { "zh-CN": "相机", es: "Cámara" } }] }] };
    assert.equal(localizeManifestForLocale(admin, "ja").title, "備品貸出申請");
    assert.equal((localizeManifestForLocale(admin, "ja").fields as any)[0].label, "備品の種類");
    assert.equal((localizeManifestForLocale(admin, "es").fields as any)[0].options[0].label, "Cámara");
    // missing translation falls back to the default language
    assert.equal(localizeManifestForLocale(admin, "es").title, "设备借用申请");
    assert.equal((admin.title as any).ja, "備品貸出申請", "input is not mutated");
  });

  it("admin form list returns localized titles for legacy seeded drafts", async () => {
    const legacy = { title: "安家补贴申请", locales: { "zh-CN": { title: "安家补贴申请" }, en: { title: "Relocation allowance application" }, ja: { title: "転居手当の申請" }, es: { title: "Solicitud de ayuda por traslado" } } };
    assert.deepEqual(adminListTitle(legacy), { "zh-CN": "安家补贴申请", en: "Relocation allowance application", ja: "転居手当の申請", es: "Solicitud de ayuda por traslado" });
    assert.equal(adminListTitle({ title: "安家补贴申请" }), "安家补贴申请");
    const modern = { title: { "zh-CN": "费用报销申请", en: "Expense claim" } };
    assert.deepEqual(adminListTitle(modern), modern.title);

    const db = seeded();
    const editor = await login(db, "ed_hr");
    const list = await call(db, "GET", "/api/v1/admin/forms", { session: editor });
    assert.equal(list.status, 200, list.text);
    const relocation = list.json.find((f: { slug: string }) => f.slug === "relocation");
    assert.equal(relocation.title.en, "Relocation allowance application", JSON.stringify(relocation));
  });
});
