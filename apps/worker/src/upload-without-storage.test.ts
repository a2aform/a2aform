
// Regression: a hosted deployment (APP_ENV other than "local"/"test") without a durable
// FILES (R2) binding must not accept attachment uploads into isolate memory and report success.
// Uploads fail closed with 503 FILE_STORAGE_UNAVAILABLE before any attachment record is written,
// drafts are kept, and reads of files whose bytes are missing are never reported as success.
// Local development (APP_ENV=local) keeps using the in-memory object store.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import {
  FILE_STORAGE_UNAVAILABLE_MESSAGES,
  FILE_STORAGE_UNAVAILABLE_READ_MESSAGES,
  UnavailableObjectStore,
  allowsEphemeralFileStorage,
} from "../../../packages/adapters/files/unavailable.ts";
import worker from "./index.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../../..");
const AGENT_TOKEN = "a2a_at_local_linxia_relocation";

function makeDb(): SqliteD1Database {
  const db = new SqliteD1Database(":memory:");
  applyMigrations(db, resolve(ROOT, "migrations/d1"));
  db.raw.exec(readFileSync(resolve(ROOT, "scripts/local/seed-local.sql"), "utf8"));
  const now = Date.now();
  const sessions: [string, string, string][] = [
    ["sess_upload_storage", "u_linxia", "csrf_upload_storage"],
    ["sess_upload_staff", "r_hr1", "csrf_upload_staff"],
  ];
  for (const [sid, pid, csrf] of sessions) {
    db.raw
      .prepare(
        "INSERT INTO sessions (tenant_id, session_id, principal_id, csrf_token_hash, auth_level, kind, created_at, expires_at) VALUES ('t_qingyu', ?1, ?2, ?3, 'standard', 'USER', ?4, ?5)",
      )
      .run(sid, pid, csrf, now - 1000, now + 3600_000);
  }
  return db;
}

type CfReq = Parameters<NonNullable<ExportedHandler<WorkerEnv>["fetch"]>>[0];
const dummyCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

function pdfBytes(label: string): Uint8Array {
  const stream = "BT /F1 12 Tf 72 720 Td (Lease contract No ZL-2846 signed " + label + ") Tj ET";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  objs.forEach((o, i) => {
    out += i + 1 + " 0 obj\n" + o + "\nendobj\n";
  });
  out += "trailer\n<< /Root 1 0 R >>\n%%EOF\n";
  return new TextEncoder().encode(out);
}
const b64 = (b: Uint8Array) => btoa(Array.from(b, (x) => String.fromCharCode(x)).join(""));

interface Harness {
  db: SqliteD1Database;
  env: WorkerEnv;
  origin: string;
}

function setup(appEnv: string, withFiles = false): Harness {
  const db = makeDb();
  const origin = appEnv === "local" ? "http://localhost" : "https://forms.qingyu.example";
  if (appEnv !== "local") {
    db.raw.exec(
      "INSERT OR REPLACE INTO tenant_hosts (hostname, tenant_id, state, verified_at, verification_token, https_enabled) VALUES ('forms.qingyu.example', 't_qingyu', 'ACTIVE', 1766390400, 'tok', 1)",
    );
  }
  const env = { DB: db as unknown as WorkerEnv["DB"], APP_ENV: appEnv, CORE_SHA: "test" } as unknown as WorkerEnv;
  if (withFiles) {
    const store = new Map<string, Uint8Array>();
    (env as unknown as Record<string, unknown>).FILES = {
      async put(k: string, v: Uint8Array) {
        store.set(k, new Uint8Array(v));
      },
      async get(k: string) {
        const v = store.get(k);
        return v ? { arrayBuffer: async () => v.slice().buffer, size: v.byteLength, uploaded: new Date() } : null;
      },
      async head(k: string) {
        const v = store.get(k);
        return v ? { size: v.byteLength, uploaded: new Date() } : null;
      },
      async delete(k: string) {
        store.delete(k);
      },
      async list() {
        return { objects: [], truncated: false };
      },
    };
  }
  return { db, env, origin };
}

async function call(h: Harness, path: string, init: RequestInit = {}) {
  const res = await worker.fetch!(new Request(h.origin + path, init) as unknown as CfReq, h.env, dummyCtx);
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text, headers: res.headers };
}

const webHeaders = (origin: string, extra: Record<string, string> = {}) => ({
  cookie: "__Host-a2aform=sess_upload_storage; a2aform_local_session=sess_upload_storage",
  origin,
  "x-csrf-token": "csrf_upload_storage",
  ...extra,
});

const rnd = () => Math.random().toString(36).slice(2, 14);

async function createCase(h: Harness): Promise<{ caseId: string; version: number }> {
  const r = await call(h, "/api/v1/forms/relocation/cases", {
    method: "POST",
    headers: webHeaders(h.origin, { "content-type": "application/json", "idempotency-key": "idem-us-create-" + rnd() }),
    body: JSON.stringify({ formVersion: 3 }),
  });
  assert.equal(r.status, 201, r.text);
  return { caseId: r.json.caseId, version: r.json.version };
}

async function uploadWeb(h: Harness, caseId: string, version: number, lang: string, key = "leasePages") {
  const form = new FormData();
  form.set("version", String(version));
  form.set("key", key);
  form.set("file", new File([pdfBytes(key) as BlobPart], key + "-ZL-2846.pdf", { type: "application/pdf" }));
  return call(h, "/api/v1/cases/" + caseId + "/attachments", {
    method: "POST",
    headers: webHeaders(h.origin, { "accept-language": lang, "idempotency-key": "idem-us-up-" + rnd() }),
    body: form,
  });
}

function counts(db: SqliteD1Database, caseId: string) {
  const uploads = db.raw.prepare("SELECT COUNT(*) AS n FROM uploads WHERE case_id = ?").get(caseId) as { n: number };
  const files = db.raw.prepare("SELECT COUNT(*) AS n FROM case_files WHERE case_id = ?").get(caseId) as { n: number };
  const c = db.raw.prepare("SELECT version, status, fields_json FROM cases WHERE case_id = ?").get(caseId) as {
    version: number;
    status: string;
    fields_json: string;
  };
  return { uploads: Number(uploads.n), files: Number(files.n), ...c };
}

const LANGS = ["zh-CN", "en", "ja", "es"] as const;

describe("uploads without durable file storage", () => {
  it("only local/test environments may use ephemeral object storage", () => {
    assert.equal(allowsEphemeralFileStorage("local"), true);
    assert.equal(allowsEphemeralFileStorage("test"), true);
    assert.equal(allowsEphemeralFileStorage("staging"), false);
    assert.equal(allowsEphemeralFileStorage("production"), false);
    assert.equal(allowsEphemeralFileStorage(undefined), false);
  });

  it("UnavailableObjectStore fails every operation", async () => {
    const s = new UnavailableObjectStore();
    await assert.rejects(() => s.put("k", new Uint8Array([1])));
    await assert.rejects(() => s.get("k"));
    await assert.rejects(() => s.list(""));
  });

  for (const lang of LANGS) {
    it("hosted without FILES: web upload fails closed with 503 FILE_STORAGE_UNAVAILABLE (" + lang + "), no record written, draft kept", async () => {
      const h = setup("staging");
      const c = await createCase(h);
      const patched = await call(h, "/api/v1/cases/" + c.caseId, {
        method: "PATCH",
        headers: webHeaders(h.origin, { "content-type": "application/json", "idempotency-key": "idem-us-patch-" + rnd() }),
        body: JSON.stringify({ version: c.version, fields: { renterName: "Linxia" } }),
      });
      assert.equal(patched.status, 200, patched.text);
      const before = counts(h.db, c.caseId);

      const up = await uploadWeb(h, c.caseId, before.version, lang);
      assert.equal(up.status, 503, up.text);
      assert.equal(up.json.code, "FILE_STORAGE_UNAVAILABLE");
      assert.equal(up.json.message, FILE_STORAGE_UNAVAILABLE_MESSAGES[lang]);

      const after = counts(h.db, c.caseId);
      assert.equal(after.uploads, 0, "no attachment record may be written");
      assert.equal(after.files, 0, "no attachment binding may be written");
      assert.equal(after.version, before.version);
      assert.equal(after.status, "DRAFT");
      assert.match(after.fields_json, /Linxia/);

      const jsonUp = await call(h, "/api/v1/cases/" + c.caseId + "/attachments", {
        method: "POST",
        headers: webHeaders(h.origin, { "content-type": "application/json", "accept-language": lang, "idempotency-key": "idem-us-json-" + rnd() }),
        body: JSON.stringify({
          version: before.version,
          key: "leasePages",
          upload: { attachmentId: "att_fake", fieldKey: "leasePages", objectKey: "k", filename: "a.pdf", mediaType: "application/pdf", sizeBytes: 10, state: "READY" },
        }),
      });
      assert.equal(jsonUp.status, 503, jsonUp.text);
      assert.equal(jsonUp.json.code, "FILE_STORAGE_UNAVAILABLE");
      assert.equal(counts(h.db, c.caseId).uploads, 0);

      const ready = await call(h, "/readyz");
      assert.equal(ready.status, 503);
      assert.equal(ready.json.checks.files, "missing");
    });
  }

  for (const lang of LANGS) {
    it("hosted without FILES: MCP upload_attachment fails closed with localized message (" + lang + ")", async () => {
      const h = setup("staging");
      const c = await createCase(h);
      const before = counts(h.db, c.caseId);
      const r = await call(h, "/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + AGENT_TOKEN },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "upload_attachment",
            arguments: {
              caseId: c.caseId,
              version: before.version,
              key: "leasePages",
              fileName: "lease.pdf",
              mediaType: "application/pdf",
              contentBase64: b64(pdfBytes("mcp")),
              locale: lang,
            },
          },
        }),
      });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json.result?.isError, true, r.text);
      assert.equal(r.json.result.structuredContent.code, "FILE_STORAGE_UNAVAILABLE", r.text);
      assert.equal(r.json.result.structuredContent.message, FILE_STORAGE_UNAVAILABLE_MESSAGES[lang]);
      assert.equal(counts(h.db, c.caseId).uploads, 0);
    });

    it("hosted without FILES: A2A upload_attachment fails closed with localized message (" + lang + ")", async () => {
      const h = setup("staging");
      const c = await createCase(h);
      const before = counts(h.db, c.caseId);
      const r = await call(h, "/a2a", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + AGENT_TOKEN, "a2a-version": "1.0" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "message/send",
          params: {
            message: {
              messageId: "m-" + rnd(),
              role: "ROLE_USER",
              parts: [
                {
                  kind: "data",
                  data: {
                    profile: "a2a-form/0.1",
                    action: "upload_attachment",
                    caseId: c.caseId,
                    version: before.version,
                    locale: lang,
                    attachment: {
                      key: "leasePages",
                      fileName: "lease.pdf",
                      mediaType: "application/pdf",
                      contentBase64: b64(pdfBytes("a2a")),
                    },
                  },
                },
              ],
            },
          },
        }),
      });
      assert.ok(r.text.includes("FILE_STORAGE_UNAVAILABLE"), r.text);
      assert.ok(r.text.includes(FILE_STORAGE_UNAVAILABLE_MESSAGES[lang]), r.text);
      assert.equal(counts(h.db, c.caseId).uploads, 0);
    });
  }

  it("hosted without FILES: reading a submitted file whose bytes were never stored durably returns 503, never success", async () => {
    // Bytes uploaded while the deployment ran in local mode (in-memory store) stand in for the
    // old staging behaviour: records in D1, bytes only in isolate memory.
    const h = setup("local");
    const c = await createCase(h);
    const fields = { renterName: "Linxia", address: "Shanghai", leaseStart: "2026-04-01", leaseEnd: "2027-03-31", leaseNo: "ZL-2846" };
    let r = await call(h, "/api/v1/cases/" + c.caseId, {
      method: "PATCH",
      headers: webHeaders(h.origin, { "content-type": "application/json", "idempotency-key": "idem-us-patch-" + rnd() }),
      body: JSON.stringify({ version: c.version, fields }),
    });
    assert.equal(r.status, 200, r.text);
    let v = r.json.version;
    for (const k of ["leasePages", "signedProof"]) {
      const u = await uploadWeb(h, c.caseId, v, "zh-CN", k);
      assert.equal(u.status, 200, u.text);
      v = u.json.version;
    }
    r = await call(h, "/api/v1/cases/" + c.caseId + "/prechecks", {
      method: "POST",
      headers: webHeaders(h.origin, { "content-type": "application/json", "idempotency-key": "idem-us-pc-" + rnd() }),
      body: JSON.stringify({ version: v }),
    });
    assert.equal(r.json.passed, true, r.text);
    r = await call(h, "/api/v1/cases/" + c.caseId + "/confirmations", {
      method: "POST",
      headers: webHeaders(h.origin, { "content-type": "application/json", "idempotency-key": "idem-us-cf-" + rnd() }),
      body: JSON.stringify({ version: v, precheckId: r.json.precheckId }),
    });
    assert.equal(r.status, 201, r.text);
    const cid = String(r.json.confirmationUrl).split("/").pop();
    r = await call(h, "/api/v1/confirmations/" + cid + "/approve", {
      method: "POST",
      headers: webHeaders(h.origin, { "content-type": "application/json", "idempotency-key": "idem-us-ap-" + rnd() }),
      body: JSON.stringify({ version: r.json.version, approved: true }),
    });
    assert.equal(r.status, 200, r.text);
    const rc = r.json.receipts[0].receiptId;
    const staff = { cookie: "__Host-a2aform=sess_upload_staff; a2aform_local_session=sess_upload_staff" };

    // Same data, still local: the file reads fine.
    const ok = await call(h, "/api/v1/cases/" + c.caseId + "/submissions/" + rc + "/files/leasePages", { headers: staff });
    assert.equal(ok.status, 200, ok.text);

    // Now the deployment is hosted without a FILES binding: the read must fail explicitly.
    h.env.APP_ENV = "staging";
    h.db.raw.exec(
      "INSERT OR REPLACE INTO tenant_hosts (hostname, tenant_id, state, verified_at, verification_token, https_enabled) VALUES ('forms.qingyu.example', 't_qingyu', 'ACTIVE', 1766390400, 'tok', 1)",
    );
    h.origin = "https://forms.qingyu.example";
    for (const lang of LANGS) {
      const rd = await call(h, "/api/v1/cases/" + c.caseId + "/submissions/" + rc + "/files/leasePages", {
        headers: { ...staff, "accept-language": lang },
      });
      assert.equal(rd.status, 503, rd.text);
      assert.equal(rd.json.code, "FILE_STORAGE_UNAVAILABLE");
      assert.equal(rd.json.message, FILE_STORAGE_UNAVAILABLE_READ_MESSAGES[lang]);
    }
    // Case data and receipts are untouched.
    const after = counts(h.db, c.caseId);
    assert.equal(after.status, "SUBMITTED");
    assert.equal(after.uploads, 2);
  });

  it("local development without FILES keeps using in-memory storage: upload succeeds and is recorded", async () => {
    const h = setup("local");
    const c = await createCase(h);
    const up = await uploadWeb(h, c.caseId, c.version, "zh-CN");
    assert.equal(up.status, 200, up.text);
    assert.equal(counts(h.db, c.caseId).uploads, 1);
  });

  it("hosted WITH FILES binding: upload succeeds and is recorded", async () => {
    const h = setup("staging", true);
    const c = await createCase(h);
    const up = await uploadWeb(h, c.caseId, c.version, "zh-CN");
    assert.equal(up.status, 200, up.text);
    assert.equal(counts(h.db, c.caseId).uploads, 1);
  });
});
