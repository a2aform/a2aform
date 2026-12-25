import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { WorkerEnv } from "@a2aform/contracts";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";
import { InMemoryIdentityStore } from "../../../packages/adapters/identity/src/index.ts";
import { createDomainPrecheckEvaluator, createIntegratedWorkerHandler } from "./wiring.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../../..");

function makeTestDb(): SqliteD1Database {
  const db = new SqliteD1Database(":memory:");
  applyMigrations(db, resolve(ROOT, "migrations/d1"));

  const now = Math.floor(Date.now() / 1000);
  const manifestZh = JSON.parse(
    readFileSync(resolve(ROOT, "fixtures/manifest.zh-CN.json"), "utf8"),
  );

  db.raw.exec(`
    INSERT INTO tenants (tenant_id, display_name, enabled) VALUES ('t_acme', 'Acme Org', 1);
    INSERT INTO principals (tenant_id, principal_id)
      VALUES ('t_acme', 'u_linxia'), ('t_acme', 'u_rev1'), ('t_acme', 'u_spec1');
    INSERT INTO forms (tenant_id, form_id, slug, enabled, mcp_enabled, a2a_enabled)
      VALUES ('t_acme', 'f_reloc', 'relocation', 1, 1, 1);
    INSERT INTO form_roles (tenant_id, form_id, principal_id, role)
      VALUES ('t_acme', 'f_reloc', 'u_rev1', 'REVIEWER'),
             ('t_acme', 'f_reloc', 'u_spec1', 'REVIEWER');
    INSERT INTO form_routing_policies (tenant_id, form_id, default_reviewer_id, default_specialist_id, updated_at)
      VALUES ('t_acme', 'f_reloc', 'u_rev1', 'u_spec1', ${now});
  `);

  db.raw
    .prepare(
      "INSERT INTO form_versions (tenant_id, form_id, form_version, definition_json, published_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run("t_acme", "f_reloc", 1, JSON.stringify(manifestZh), now);

  return db;
}

type CfReq = Parameters<NonNullable<ExportedHandler<WorkerEnv>['fetch']>>[0];
const cfReq = (url: string, init?: RequestInit): CfReq => new Request(url, init) as unknown as CfReq;

const dummyCtx = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext;

describe("Integrated Worker wiring (G00 + G01 + G02 + G03 + G05 + G06 + G07)", () => {
  it("serves /healthz, /readyz, unknown /api/* 404 JSON, and /f/:slug discovery Link header", async () => {
    const db = makeTestDb();
    const handler = createIntegratedWorkerHandler({ d1Override: db });
    const env: WorkerEnv = {
      CORE_SHA: "test-sha",
      DB: db as unknown as WorkerEnv["DB"],
      ASSETS: {
        async fetch() {
          return new Response("<html><body>SPA</body></html>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        },
      },
    };

    const health = await handler.fetch!(cfReq("https://forms.example.org/healthz"), env, dummyCtx);
    assert.equal(health.status, 200);
    const hBody = (await health.json()) as { status: string; coreSha: string };
    assert.equal(hBody.status, "ok");
    assert.equal(hBody.coreSha, "test-sha");

    const notFound = await handler.fetch!(
      cfReq("https://forms.example.org/api/v1/does-not-exist"),
      env,
      dummyCtx,
    );
    assert.equal(notFound.status, 404);
    assert.ok((notFound.headers.get("content-type") ?? "").includes("application/json"));

    const formPage = await handler.fetch!(
      cfReq("https://forms.example.org/f/relocation"),
      env,
      dummyCtx,
    );
    assert.equal(formPage.status, 200);
    assert.equal(
      formPage.headers.get("link"),
      '</api/v1/forms/relocation/manifest>; rel="alternate"; type="application/json", </mcp>; rel="mcp", </.well-known/agent-card.json>; rel="agent-card"; type="application/json"',
    );
  });

  it("mounts G06 Agent Card, OAuth Protected Resource Metadata, and MCP tools/list (8 tools, no approve tool)", async () => {
    const db = makeTestDb();
    const handler = createIntegratedWorkerHandler({ d1Override: db });
    const env: WorkerEnv = { DB: db as unknown as WorkerEnv["DB"] };

    const cardRes = await handler.fetch!(
      cfReq("https://forms.example.org/.well-known/agent-card.json"),
      env,
      dummyCtx,
    );
    assert.equal(cardRes.status, 200);
    const card = (await cardRes.json()) as { name?: string; url?: string };
    assert.ok(card.name);

    const prmRes = await handler.fetch!(
      cfReq("https://forms.example.org/.well-known/oauth-protected-resource"),
      env,
      dummyCtx,
    );
    assert.equal(prmRes.status, 200);
    const prm = (await prmRes.json()) as { resource?: string; scopes_supported?: string[] };
    assert.equal(prm.resource, "https://forms.example.org");
    assert.ok(Array.isArray(prm.scopes_supported));

    const mcpList = await handler.fetch!(
      cfReq("https://forms.example.org/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
      env,
      dummyCtx,
    );
    assert.equal(mcpList.status, 200);
    const mcpJson = (await mcpList.json()) as { result: { tools: Array<{ name: string }> } };
    const names = mcpJson.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "create_case",
      "get_case",
      "get_form",
      "list_my_cases",
      "patch_case",
      "precheck_case",
      "request_confirmation",
      "upload_attachment",
    ]);
  });

  it("mounts G03 cases API with G01 domain precheck and G05 staff auth guard", async () => {
    const db = makeTestDb();
    const idStore = new InMemoryIdentityStore();
    const handler = createIntegratedWorkerHandler({
      identityStore: idStore,
      d1Override: db,
      authOverride: {
        async resolve() {
          return {
            tenantId: "t_acme",
            actorId: "u_linxia",
            channel: "WEB",
            clientId: "web",
            requestId: "req_test",
            origin: "https://forms.example.org",
          };
        },
      },
    });
    const env: WorkerEnv = { DB: db as unknown as WorkerEnv["DB"] };

    // G03: fetch manifest
    const mRes = await handler.fetch!(
      cfReq("https://forms.example.org/api/v1/forms/relocation/manifest", {
        headers: { "accept-language": "zh-CN" },
      }),
      env,
      dummyCtx,
    );
    assert.equal(mRes.status, 200);
    const manifest = (await mRes.json()) as { slug: string; formVersion: number };
    assert.equal(manifest.slug, "relocation");

    // G03: create case + precheck via G01 domain evaluator
    const createRes = await handler.fetch!(
      cfReq("https://forms.example.org/api/v1/forms/relocation/cases", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "idem-wiring-create-0001",
        },
        body: JSON.stringify({ formVersion: 1 }),
      }),
      env,
      dummyCtx,
    );
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { caseId: string; version: number; status: string };
    assert.equal(created.status, "DRAFT");

    const pcRes = await handler.fetch!(
      cfReq(`https://forms.example.org/api/v1/cases/${created.caseId}/prechecks`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "idem-wiring-precheck-0001",
        },
        body: JSON.stringify({ version: created.version }),
      }),
      env,
      dummyCtx,
    );
    assert.equal(pcRes.status, 200);
    const pc = (await pcRes.json()) as { passed: boolean; issues: Array<{ code: string }> };
    assert.equal(pc.passed, false);
    assert.ok(pc.issues.some((i) => i.code === "MISSING"));

    // G05: staff inbox denies unauthenticated requests
    const staffRes = await handler.fetch!(
      cfReq("https://forms.example.org/api/v1/staff/inbox"),
      env,
      dummyCtx,
    );
    assert.equal(staffRes.status, 401);
  });

  it("wires G01 domain precheck evaluator to catch DOCUMENT_MISMATCH", () => {
    const manifestZh = JSON.parse(
      readFileSync(resolve(ROOT, "fixtures/manifest.zh-CN.json"), "utf8"),
    );
    const evaluator = createDomainPrecheckEvaluator();
    const issues = evaluator({
      manifest: manifestZh,
      fields: {
        renterName: "林夏",
        address: "上海",
        leaseStart: "2026-04-01",
        leaseEnd: "2027-03-31",
        leaseNo: "ZL-2846",
      },
      attachments: {
        leasePages: {
          attachmentId: "att_1",
          fieldKey: "leasePages",
          objectKey: "k1",
          filename: "lease.pdf",
          mediaType: "application/pdf",
          sizeBytes: 100,
          state: "READY",
          extracted: { documentNumber: "ZL-2846" },
        },
        signedProof: {
          attachmentId: "att_2",
          fieldKey: "signedProof",
          objectKey: "k2",
          filename: "wrong-proof.pdf",
          mediaType: "application/pdf",
          sizeBytes: 100,
          state: "READY",
          extracted: { documentNumber: "ZL-9999", evidenceKind: "signedPage", allPartiesSigned: true },
        },
      },
      manualReviewReason: null,
      correctionOriginals: null,
    });
    assert.ok(issues.some((i) => i.code === "LEASE_NO_MISMATCH"));
  });

  it("wires G07 queue() and scheduled() entrypoints cleanly", async () => {
    const handler = createIntegratedWorkerHandler();
    const env: WorkerEnv = {};
    let acked = false;
    await handler.queue!(
      {
        queue: "a2aform-notify-dlq",
        messages: [
          {
            id: "msg_1",
            timestamp: new Date(),
            body: { tenantId: "t_acme", eventId: "ev_1", kind: "CORRECTION_REQUESTED" },
            ack() {
              acked = true;
            },
            retry() {},
          },
        ],
        ackAll() {},
        retryAll() {},
      } as unknown as MessageBatch<unknown>,
      env,
      dummyCtx,
    );
    assert.equal(acked, true);

    await handler.scheduled!(
      { cron: "*/5 * * * *", scheduledTime: Date.now(), noRetry() {} } as ScheduledController,
      env,
      dummyCtx,
    );
  });
});
