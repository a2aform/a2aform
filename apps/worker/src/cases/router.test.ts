import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { SqliteD1Database, applyMigrations } from "../../../../packages/adapters/d1/src/sqlite-d1.ts";
import {
  D1CaseRepository,
  type FormManifest,
  type TenantContext,
} from "../../../../packages/adapters/d1/src/index.ts";
import { createCasesRouter } from "./router.ts";

const MIGRATIONS_DIR = resolve(import.meta.dirname, "../../../../migrations/d1");

const MANIFEST: FormManifest = {
  slug: "relocation",
  formVersion: 3,
  title: "安家补贴申请",
  recipient: "青屿科技人事部",
  purpose: "审核本次安家补贴申请",
  languages: ["zh-CN", "en", "ja", "es"],
  defaultLanguage: "zh-CN",
  auth: "organization",
  allowManualReview: true,
  capabilities: { web: true, mcp: true, a2a: true },
  rules: [
    { op: "dateOrder", keys: ["leaseStart", "leaseEnd"], code: "INVALID_RANGE" },
    {
      op: "matchingDocumentNumber",
      keys: ["leaseNo", "leasePages", "signedProof"],
      code: "LEASE_NO_MISMATCH",
    },
    { op: "allPartiesSigned", keys: ["signedProof"], code: "SIGNATURES_INCOMPLETE" },
  ],
  fields: [
    { key: "renterName", label: "承租人姓名", type: "text", required: true, webOnly: false },
    { key: "address", label: "租赁地址", type: "text", required: true, webOnly: false },
    { key: "leaseStart", label: "起租日", type: "date", required: true, webOnly: false },
    { key: "leaseEnd", label: "到期日", type: "date", required: true, webOnly: false },
    { key: "leaseNo", label: "合同编号", type: "text", required: true, webOnly: false },
    {
      key: "leasePages",
      label: "租约前两页",
      type: "attachment",
      required: true,
      webOnly: false,
      maxBytes: 10485760,
      acceptedMediaTypes: ["application/pdf", "image/jpeg", "image/png"],
    },
    {
      key: "signedProof",
      label: "签署证明",
      type: "attachment",
      required: true,
      webOnly: false,
      maxBytes: 10485760,
      acceptedMediaTypes: ["application/pdf", "image/jpeg", "image/png"],
    },
  ],
};

describe("Cases REST Router — OpenAPI Contract & End-to-End Flow", () => {
  it("executes the full applicant + reviewer + correction HTTP lifecycle with multipart upload", async () => {
    const db = new SqliteD1Database(":memory:");
    applyMigrations(db, MIGRATIONS_DIR);

    db.raw.exec(`
      INSERT INTO tenants (tenant_id, display_name, enabled) VALUES ('t_a', 'Qingyu Tech', 1);
      INSERT INTO principals (tenant_id, principal_id) VALUES ('t_a', 'u_lin'), ('t_a', 'r_hr'), ('t_a', 'sp_hr');
      INSERT INTO forms (tenant_id, form_id, slug, enabled, mcp_enabled, a2a_enabled)
        VALUES ('t_a', 'f_reloc', 'relocation', 1, 1, 1);
      INSERT INTO form_roles (tenant_id, form_id, principal_id, role) VALUES
        ('t_a', 'f_reloc', 'r_hr', 'REVIEWER'),
        ('t_a', 'f_reloc', 'sp_hr', 'REVIEWER');
      INSERT INTO form_routing_policies (tenant_id, form_id, default_reviewer_id, default_specialist_id, updated_at)
        VALUES ('t_a', 'f_reloc', 'r_hr', 'sp_hr', 1780000000);
    `);
    db.raw
      .prepare(
        "INSERT INTO form_versions (tenant_id, form_id, form_version, definition_json, published_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run("t_a", "f_reloc", 3, JSON.stringify(MANIFEST), 1_780_000_000);

    const repo = new D1CaseRepository(db, { now: () => 1_780_000_100 });
    let attSeq = 0;

    const router = createCasesRouter({
      repo,
      auth: {
        async resolve(request: Request): Promise<TenantContext | null> {
          const actor = request.headers.get("X-Test-Actor");
          if (!actor) return null;
          const channel = (request.headers.get("X-Test-Channel") as TenantContext["channel"]) ?? "WEB";
          return {
            tenantId: "t_a",
            actorId: actor,
            channel,
            clientId: channel === "WEB" ? "web" : "agent_1",
            requestId: "req_test_01",
            origin: "https://forms.example.org",
          };
        },
      },
      attachments: {
        async ingest({ caseId, fieldKey, file }) {
          const id = `at_${++attSeq}`;
          const docNo = file.name.includes("wrong") ? "ZL-1730" : "ZL-2846";
          return {
            attachmentId: id,
            fieldKey,
            objectKey: `t_a/${caseId}/${id}/${file.name}`,
            filename: file.name,
            mediaType: file.type as "application/pdf",
            sizeBytes: file.size || 128,
            state: "READY",
            sha256: `sha_${id}`,
            extracted: { documentNo: docNo, allPartiesSigned: true, evidenceKind: "signedPage" },
          };
        },
      },
    });

    const call = async (path: string, init: RequestInit = {}) => {
      const res = await router(new Request(`https://forms.example.org${path}`, init));
      assert.ok(res !== null, `Expected route match for ${path}`);
      return res;
    };

    // Unauthenticated -> 401
    const unauth = await call("/api/v1/forms/relocation/manifest");
    assert.equal(unauth.status, 401);

    // Unknown route -> null (fallthrough)
    const fallthrough = await router(new Request("https://forms.example.org/healthz"));
    assert.equal(fallthrough, null);

    // Manifest with Accept-Language negotiation
    const mRes = await call("/api/v1/forms/relocation/manifest", {
      headers: { "X-Test-Actor": "u_lin", "Accept-Language": "en-US, zh-CN;q=0.8" },
    });
    assert.equal(mRes.status, 200);
    assert.equal(mRes.headers.get("Content-Language"), "en");
    assert.equal(mRes.headers.get("Cache-Control"), "no-store");

    // Create case
    const createRes = await call("/api/v1/forms/relocation/cases", {
      method: "POST",
      headers: {
        "X-Test-Actor": "u_lin",
        "X-Test-Channel": "MCP",
        "Content-Type": "application/json",
        "Idempotency-Key": "idem_http_create_1234567",
      },
      body: JSON.stringify({ formVersion: 3 }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { caseId: string; version: number };

    // Patch fields
    const patchRes = await call(`/api/v1/cases/${created.caseId}`, {
      method: "PATCH",
      headers: {
        "X-Test-Actor": "u_lin",
        "X-Test-Channel": "MCP",
        "Content-Type": "application/json",
        "Idempotency-Key": "idem_http_patch_12345678",
      },
      body: JSON.stringify({
        version: 1,
        fields: {
          renterName: "林夏",
          address: "青屿市松月路18号302室",
          leaseNo: "ZL-2846",
          leaseStart: "2026-06-01",
          leaseEnd: "2027-05-31",
        },
      }),
    });
    assert.equal(patchRes.status, 200);

    // Multipart upload leasePages + wrong signedProof -> precheck detects LEASE_NO_MISMATCH
    const fd1 = new FormData();
    fd1.append("version", "2");
    fd1.append("key", "leasePages");
    fd1.append("file", new File(["%PDF-1.4 lease"], "lease.pdf", { type: "application/pdf" }));
    assert.equal(
      (
        await call(`/api/v1/cases/${created.caseId}/attachments`, {
          method: "POST",
          headers: { "X-Test-Actor": "u_lin", "Idempotency-Key": "idem_http_att1_123456789" },
          body: fd1,
        })
      ).status,
      200,
    );

    const fdWrong = new FormData();
    fdWrong.append("version", "3");
    fdWrong.append("key", "signedProof");
    fdWrong.append("file", new File(["%PDF-1.4 wrong"], "wrong_proof.pdf", { type: "application/pdf" }));
    assert.equal(
      (
        await call(`/api/v1/cases/${created.caseId}/attachments`, {
          method: "POST",
          headers: { "X-Test-Actor": "u_lin", "Idempotency-Key": "idem_http_att2_123456789" },
          body: fdWrong,
        })
      ).status,
      200,
    );

    const pcFailRes = await call(`/api/v1/cases/${created.caseId}/prechecks`, {
      method: "POST",
      headers: {
        "X-Test-Actor": "u_lin",
        "Content-Type": "application/json",
        "Idempotency-Key": "idem_http_pc1_1234567890",
      },
      body: JSON.stringify({ version: 4 }),
    });
    const pcFail = (await pcFailRes.json()) as { passed: boolean; issues: Array<{ code: string }> };
    assert.equal(pcFail.passed, false);
    assert.ok(pcFail.issues.some((i) => i.code === "LEASE_NO_MISMATCH"));

    // Replace only signedProof -> precheck passes -> request confirmation -> GET /confirm -> POST /approve
    const fdRight = new FormData();
    fdRight.append("version", "4");
    fdRight.append("key", "signedProof");
    fdRight.append("file", new File(["%PDF-1.4 right"], "right_proof.pdf", { type: "application/pdf" }));
    assert.equal(
      (
        await call(`/api/v1/cases/${created.caseId}/attachments`, {
          method: "POST",
          headers: { "X-Test-Actor": "u_lin", "Idempotency-Key": "idem_http_att3_123456789" },
          body: fdRight,
        })
      ).status,
      200,
    );

    const pcOk = (await (
      await call(`/api/v1/cases/${created.caseId}/prechecks`, {
        method: "POST",
        headers: {
          "X-Test-Actor": "u_lin",
          "Content-Type": "application/json",
          "Idempotency-Key": "idem_http_pc2_1234567890",
        },
        body: JSON.stringify({ version: 5 }),
      })
    ).json()) as { precheckId: string; passed: boolean };
    assert.equal(pcOk.passed, true);

    const cfRes = await call(`/api/v1/cases/${created.caseId}/confirmations`, {
      method: "POST",
      headers: {
        "X-Test-Actor": "u_lin",
        "X-Test-Channel": "MCP",
        "Content-Type": "application/json",
        "Idempotency-Key": "idem_http_cf1_1234567890",
      },
      body: JSON.stringify({ version: 5, precheckId: pcOk.precheckId }),
    });
    assert.equal(cfRes.status, 201);
    const cf = (await cfRes.json()) as { confirmationUrl: string; version: number };
    const cfId = cf.confirmationUrl.split("/").pop()!;

    // GET /confirm/:id returns HTML and does not submit
    const htmlRes = await call(`/confirm/${cfId}`, {
      headers: { "X-Test-Actor": "u_lin", "X-Test-Channel": "WEB" },
    });
    assert.equal(htmlRes.status, 200);
    assert.ok((await htmlRes.text()).includes("青屿科技人事部"));

    // Approve on WEB
    const approveRes = await call(`/api/v1/confirmations/${cfId}/approve`, {
      method: "POST",
      headers: {
        "X-Test-Actor": "u_lin",
        "X-Test-Channel": "WEB",
        "Content-Type": "application/json",
        "Idempotency-Key": "idem_http_app1_123456789",
      },
      body: JSON.stringify({ version: 6, approved: true }),
    });
    assert.equal(approveRes.status, 200);
    const sub = (await approveRes.json()) as { status: string; receipts: Array<{ receiptId: string }> };
    assert.equal(sub.status, "SUBMITTED");
    assert.equal(sub.receipts.length, 1);

    // Reviewer sees case in inbox and accepts
    const inboxRes = await call("/api/v1/reviewer/inbox", {
      headers: { "X-Test-Actor": "r_hr", "X-Test-Channel": "WEB" },
    });
    assert.equal(((await inboxRes.json()) as { items: unknown[] }).items.length, 1);

    const acceptRes = await call(`/api/v1/cases/${created.caseId}/review`, {
      method: "POST",
      headers: {
        "X-Test-Actor": "r_hr",
        "X-Test-Channel": "WEB",
        "Content-Type": "application/json",
        "Idempotency-Key": "idem_http_acc_1234567890",
      },
      body: JSON.stringify({ version: 7 }),
    });
    assert.equal(acceptRes.status, 200);
    assert.equal(((await acceptRes.json()) as { status: string }).status, "ACCEPTED");
    db.close();
  });
});
