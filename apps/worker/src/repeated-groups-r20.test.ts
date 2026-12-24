// Repeated groups (Slice 1) through the worker: publish form, four-locale manifest,
// save/reload group answers, PATCH validation, item-indexed precheck, confirmation & submission snapshot,
// and unchanged relocation form. Fictional data only.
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
  if (["POST", "PATCH", "PUT", "DELETE"].includes(method)) headers["idempotency-key"] = "rg20-" + Math.random().toString(36).slice(2) + "-" + Date.now();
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
      ],
    },
  ];
  d.rules = [];
  d.reviewGroup = { defaultReviewerId: "r_hr1", specialistId: "sp_hr" };
  return d;
}

describe("repeated groups (Round 20 Slice 1) worker flow", () => {
  it("publishes a repeated group form, validates with item index, persists draft, and submits snapshot", async () => {
    const db = seeded();
    const admin = await login(db, "ed_hr");
    const applicant = await login(db, "u_linxia");
    const reviewer = await login(db, "r_hr1");
    const slug = "travel-expenses-r20";

    const created = await call(db, "POST", "/api/v1/admin/forms", { session: admin, body: { slug, template: "blank" } });
    assert.equal(created.status, 201, created.text);
    const draftRes = await call(db, "GET", "/api/v1/admin/forms/" + slug, { session: admin });
    assert.equal(draftRes.status, 200, draftRes.text);
    const saved = await call(db, "PATCH", "/api/v1/admin/forms/" + slug, { session: admin, body: { draftRevision: draftRes.json.draftRevision, draft: repeatedGroupDraft(slug) } });
    assert.equal(saved.status, 200, saved.text);
    const published = await call(db, "POST", "/api/v1/admin/forms/" + slug + "/publish", { session: admin, body: { draftRevision: saved.json.draftRevision, channels: { web: true, mcp: true, a2a: true } } });
    assert.equal(published.status, 200, published.text);

    // Four-locale manifest exposes group field, min/max, and localized child fields
    for (const [lang, expectedLabel] of [["zh-CN", "费用明细"], ["en", "Expense lines"], ["ja", "経費明細"], ["es", "Líneas de gasto"]] as const) {
      const m = await call(db, "GET", "/api/v1/forms/" + slug + "/manifest?lang=" + lang, { session: applicant });
      assert.equal(m.status, 200);
      const g = m.json.fields.find((f: any) => f.key === "expenses");
      assert.equal(g.type, "group");
      assert.equal(typeof g.label === "string" ? g.label : g.label[lang], expectedLabel, lang);
      assert.equal(g.minItems, 1);
      assert.equal(g.maxItems, 3);
      assert.equal(g.fields.length, 6);
    }

    // Create case
    const c = await call(db, "POST", "/api/v1/forms/" + slug + "/cases", { session: applicant, body: { formVersion: 1 } });
    assert.equal(c.status, 201);
    const caseId = c.json.caseId as string;

    // Reject malformed group payload (non-array and unknown child key)
    const bad1 = await call(db, "PATCH", "/api/v1/cases/" + caseId, {
      session: applicant,
      body: { version: 1, fields: { expenses: "not-an-array" } },
    });
    assert.equal(bad1.status, 400);

    const bad2 = await call(db, "PATCH", "/api/v1/cases/" + caseId, {
      session: applicant,
      body: { version: 1, fields: { expenses: [{ unknownChild: "x" }] } },
    });
    assert.equal(bad2.status, 400);

    // Precheck with 0 items reports TOO_FEW_ITEMS in localized copy
    const pEmpty = await call(db, "POST", "/api/v1/cases/" + caseId + "/prechecks", { session: applicant, body: { version: 1 }, lang: "en" });
    assert.equal(pEmpty.status, 200);
    assert.equal(pEmpty.json.passed, false);
    const tooFew = pEmpty.json.issues.find((i: any) => i.key === "expenses");
    assert.equal(tooFew.code, "TOO_FEW_ITEMS");
    assert.match(tooFew.message, /fewer items/i);

    // Save draft with item-level errors (bad date on item 0, missing title & bad amount on item 1)
    const patchBadItems = await call(db, "PATCH", "/api/v1/cases/" + caseId, {
      session: applicant,
      body: {
        version: 1,
        fields: {
          applicantName: "Lin",
          expenses: [
            { title: "Rail", amount: 88, spentOn: "2026-02-30", category: "travel" },
            { title: "", amount: "abc", spentOn: "2026-05-02", category: "lodging" },
          ],
        },
      },
    });
    assert.equal(patchBadItems.status, 200);

    const pBad = await call(db, "POST", "/api/v1/cases/" + caseId + "/prechecks", { session: applicant, body: { version: patchBadItems.json.version }, lang: "en" });
    assert.equal(pBad.status, 200);
    assert.equal(pBad.json.passed, false);
    const byKey = new Map(pBad.json.issues.map((i: any) => [i.key, i.code]));
    assert.equal(byKey.get("expenses[0].spentOn"), "INVALID_DATE");
    assert.equal(byKey.get("expenses[1].title"), "MISSING");
    assert.equal(byKey.get("expenses[1].amount"), "INVALID_VALUE");

    // Save valid items with multiline textarea notes
    const multilineNote = "First line detail\nSecond line detail";
    const patchValid = await call(db, "PATCH", "/api/v1/cases/" + caseId, {
      session: applicant,
      body: {
        version: patchBadItems.json.version,
        fields: {
          applicantName: "Lin",
          expenses: [
            { title: "Rail", notes: multilineNote, amount: 88, spentOn: "2026-05-01", reimbursable: true, category: "travel" },
            { title: "Hotel", notes: "Room 402", amount: 210, spentOn: "2026-05-02", reimbursable: false, category: "lodging" },
          ],
        },
      },
    });
    assert.equal(patchValid.status, 200);

    // Reload case and verify group items survive intact
    const reloaded = await call(db, "GET", "/api/v1/cases/" + caseId, { session: applicant });
    assert.equal(reloaded.status, 200);
    assert.equal(reloaded.json.fields.expenses.length, 2);
    assert.equal(reloaded.json.fields.expenses[0].notes, multilineNote);
    assert.equal(reloaded.json.fields.expenses[1].amount, 210);

    // Precheck passes
    const pOk = await call(db, "POST", "/api/v1/cases/" + caseId + "/prechecks", { session: applicant, body: { version: patchValid.json.version }, lang: "en" });
    assert.equal(pOk.status, 200);
    assert.equal(pOk.json.passed, true);

    // Request confirmation and approve
    const conf = await call(db, "POST", "/api/v1/cases/" + caseId + "/confirmations", {
      session: applicant,
      body: { version: patchValid.json.version, precheckId: pOk.json.precheckId },
    });
    assert.equal(conf.status, 201);
    const confirmationId = String(conf.json.confirmationUrl).split("/confirm/")[1];
    assert.ok(confirmationId);

    const approved = await call(db, "POST", "/api/v1/confirmations/" + confirmationId + "/approve", {
      session: applicant,
      body: { version: conf.json.version, approved: true },
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.json.status, "SUBMITTED");
    assert.equal(approved.json.receipts.length, 1);

    // Reviewer submission snapshot preserves repeated group items
    const reviewDetail = await call(db, "GET", "/api/v1/reviewer/cases/" + caseId, { session: reviewer });
    assert.equal(reviewDetail.status, 200);
    assert.equal(reviewDetail.json.snapshot.fields.expenses.length, 2);
    assert.equal(reviewDetail.json.snapshot.fields.expenses[0].notes, multilineNote);

    // Existing relocation form manifest is unchanged
    const reloc = await call(db, "GET", "/api/v1/forms/relocation/manifest?lang=en", { session: applicant });
    assert.equal(reloc.status, 200);
    assert.ok(reloc.json.fields.every((f: any) => f.type !== "group"));
  });
});
