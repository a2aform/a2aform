// Round 21 stability: creating a form whose slug already exists must answer 409 FORM_EXISTS even when
// the duplicate is only detected by the database (the slug check and the insert in insertForm are not
// atomic, so a concurrent duplicate insert hits UNIQUE (tenant_id, slug) instead of the pre-check).
// Fictional data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import { D1StaffStore } from "../../../packages/adapters/d1/src/d1-staff-store.ts";
import { blankTemplate } from "../../../packages/forms/src/templates.ts";
import type { FormRecord } from "./staff/ports.ts";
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

/**
 * Wraps a D1 database so that the first "already exists?" lookup of insertForm sees no row even
 * though the slug exists. This reproduces the window in which a concurrent create commits the same
 * slug between the check and the insert.
 */
function hideExistingSlugOnce(db: SqliteD1Database): { db: unknown; hidden: () => number } {
  let hidden = 0;
  const lookup = "SELECT tenant_id, form_id, slug, enabled, mcp_enabled, a2a_enabled FROM forms WHERE tenant_id = ?1 AND slug = ?2";
  const wrap = (stmt: any, sql: string): any =>
    new Proxy(stmt, {
      get(target, prop) {
        if (prop === "bind") return (...args: unknown[]) => wrap(target.bind(...args), sql);
        if (prop === "first" && sql.replace(/\s+/g, " ").trim() === lookup && hidden === 0) {
          return async () => {
            hidden++;
            return null;
          };
        }
        const v = target[prop];
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
  const proxy = new Proxy(db as any, {
    get(target, prop) {
      if (prop === "prepare") return (sql: string) => wrap(target.prepare(sql), sql);
      const v = target[prop];
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  return { db: proxy, hidden: () => hidden };
}

function record(slug: string): FormRecord {
  return {
    tenantId: "t_qingyu",
    formId: "form_" + slug,
    slug,
    draft: blankTemplate(slug),
    draftRevision: 1,
    versions: [],
    acceptingNew: true,
    channels: { web: true, mcp: false, a2a: false },
    roles: [{ principalId: "ed_hr", role: "EDITOR" }],
    assignerIds: [],
    specialistIds: [],
  };
}

async function login(db: SqliteD1Database, principalId: string): Promise<{ cookie: string; csrf: string }> {
  const res = await worker.fetch(new Request(ORIGIN + "/auth/local-login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ principalId, tenantId: "t_qingyu" }) }) as never, { CORE_SHA: "test", APP_ENV: "local", APP_ORIGIN: ORIGIN, DB: db as unknown as WorkerEnv["DB"] } as WorkerEnv, ctx);
  assert.equal(res.status, 200);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const json = (await res.json()) as { csrfToken: string };
  return { cookie, csrf: json.csrfToken };
}

async function createViaApi(db: SqliteD1Database, s: { cookie: string; csrf: string }, slug: string) {
  const res = await worker.fetch(
    new Request(ORIGIN + "/api/v1/admin/forms", {
      method: "POST",
      headers: { cookie: s.cookie, "x-csrf-token": s.csrf, origin: ORIGIN, "content-type": "application/json", "idempotency-key": "stability-r21-" + Math.random().toString(36).slice(2) + "-" + Date.now() },
      body: JSON.stringify({ slug, template: "blank" }),
    }) as never,
    { CORE_SHA: "test", APP_ENV: "local", APP_ORIGIN: ORIGIN, DB: db as unknown as WorkerEnv["DB"] } as WorkerEnv,
    ctx,
  );
  return { status: res.status, json: (await res.json()) as { code?: string } };
}

describe("Admin form create: duplicate slug (round 21 stability)", () => {
  it("a duplicate slug found by the pre-check returns 409 FORM_EXISTS", async () => {
    const db = seeded();
    const ed = await login(db, "ed_hr");
    assert.equal((await createViaApi(db, ed, "dup-precheck-r21")).status, 201);
    const again = await createViaApi(db, ed, "dup-precheck-r21");
    assert.equal(again.status, 409);
    assert.equal(again.json.code, "FORM_EXISTS");
  });

  it("insertForm returns false instead of throwing when the insert hits the forms unique constraint", async () => {
    const db = seeded();
    const store = new D1StaffStore(db as never);
    assert.equal(await store.insertForm(record("dup-race-r21")), true);
    assert.equal(await store.insertForm(record("dup-race-r21")), false, "sequential duplicate");
    const racy = hideExistingSlugOnce(db);
    const racingStore = new D1StaffStore(racy.db as never);
    assert.equal(await racingStore.insertForm(record("dup-race-r21")), false, "duplicate detected by the unique constraint");
    assert.equal(racy.hidden(), 1, "the pre-check was bypassed, so the insert itself hit the constraint");
    const rows = db.raw.prepare("SELECT form_id FROM forms WHERE tenant_id = 't_qingyu' AND slug = 'dup-race-r21'").all();
    assert.equal(rows.length, 1);
  });

  it("concurrent creates of the same slug never fail with a server error", async () => {
    const db = seeded();
    const store = new D1StaffStore(db as never);
    for (let i = 0; i < 10; i++) {
      const results = await Promise.all([store.insertForm(record("dup-concurrent-r21-" + i)), store.insertForm(record("dup-concurrent-r21-" + i))]);
      assert.deepEqual([...results].sort(), [false, true], "round " + i);
    }
  });

  it("other database errors from insertForm are still reported", async () => {
    const db = seeded();
    const store = new D1StaffStore(db as never);
    db.raw.exec("DROP TABLE form_drafts");
    await assert.rejects(() => store.insertForm(record("dup-other-error-r21")));
  });
});
