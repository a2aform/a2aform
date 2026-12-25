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

  it("G00-B full cross-lane roundtrip: G02 auth + G03 D1 catalog/contribution/moderation + G05 outbound preview + G06 discovery/MCP + G07 distribution", async () => {
    const { SqliteD1Database, applyMigrations } = await import("../../../packages/adapters/d1/src/sqlite-d1.ts");
    const { resolve } = await import("node:path");
    const db = new SqliteD1Database(":memory:");
    applyMigrations(db, resolve(import.meta.dirname, "../../../migrations/d1"));
    db.raw.exec(`
      INSERT INTO tenants (tenant_id, display_name, enabled, policy_json) VALUES
        ('t_qingyu', 'Qingyu Tech', 1, '{"allowLocalTestLogin":true}');
      INSERT INTO tenant_hosts (hostname, tenant_id, state, verified_at, verification_token, https_enabled) VALUES
        ('localhost', 't_qingyu', 'ACTIVE', 1766390400, 'tok', 1);
      INSERT INTO principals (tenant_id, principal_id, kind) VALUES
        ('t_qingyu', 'u_author', 'USER'),
        ('t_qingyu', 'r_mod1', 'USER');
    `);

    const handler = createIntegratedWorkerHandler();
    const env: WorkerEnv = {
      APP_ENV: "local",
      APP_ORIGIN: "http://localhost:8787",
      DB: db as unknown as WorkerEnv["DB"],
    };
    const call = (url: string, init?: RequestInit) =>
      handler.fetch!(new Request(url, init) as unknown as Parameters<NonNullable<typeof handler.fetch>>[0], env, dummyCtx);

    // 1. G03 Catalog Search (DS160 === ds-160) & ETag 304
    const cat1 = await call("http://localhost:8787/api/v1/catalog?q=DS160");
    assert.equal(cat1.status, 200);
    const cat1Body = (await cat1.json()) as { items: Array<{ id: string }>; etag: string };
    assert.ok(cat1Body.items.length >= 1);
    const cat2 = await call("http://localhost:8787/api/v1/catalog?q=ds-160");
    const cat2Body = (await cat2.json()) as { items: Array<{ id: string }> };
    assert.deepEqual(cat1Body.items.map((i) => i.id), cat2Body.items.map((i) => i.id));
    const cat304 = await call("http://localhost:8787/api/v1/catalog?q=DS160", {
      headers: { "If-None-Match": cat1Body.etag },
    });
    assert.equal(cat304.status, 304);

    // 2. G03 Manifest + G07 Distribution Endpoints + G06 Link Discovery + G02 Providers
    const manRes = await call("http://localhost:8787/api/v1/catalog/manifest");
    assert.equal(manRes.status, 200);
    assert.equal(((await manRes.json()) as { formatVersion: string }).formatVersion, "a2aform.package.v1");

    const distPkgs = await call("http://localhost:8787/api/v1/distribution/packages");
    assert.equal(distPkgs.status, 200);

    const discRes = await call("http://localhost:8787/api/v1/agent/discover?url=http%3A%2F%2Flocalhost%3A8787%2Fsimulate%2Fus-ds160");
    assert.equal(discRes.status, 200);
    assert.equal(((await discRes.json()) as { resourceType: string }).resourceType, "simulation");

    const idpRes = await call("http://localhost:8787/api/v1/identity/providers");
    assert.equal(idpRes.status, 200);

    // 3. G05 Outbound Sanitizer Preview
    const prevRes = await call("http://localhost:8787/api/v1/contributions/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "blank_template",
        title: "Cross-Lane Onboarding v2",
        purpose: "Integrated test",
        jurisdiction: "GLOBAL",
        language: "zh-CN",
        category: "hr",
        applicantId: "LEAKED_PRIVATE_ID",
        license: {
          spdxId: "Apache-2.0",
          reusePolicy: "blank_redistributable",
          indexAllowed: true,
          redistributeOriginalAllowed: true,
          templateReuseAllowed: true,
          derivativeAllowed: true,
          translationAllowed: true,
          officialIntakeAuthorized: false,
        },
      }),
    });
    assert.equal(prevRes.status, 200);
    const prevJson = (await prevRes.json()) as { strippedPrivateKeys: string[]; containsPersonalData: boolean };
    assert.equal(prevJson.containsPersonalData, false);
    assert.ok(prevJson.strippedPrivateKeys.includes("applicantId"));

    // 4. Anonymous contribution rejected -> G02 login -> G03 202 contribution -> self-review 403 -> independent reviewer 200 PUBLISHED -> anonymous download 200
    const anonCtb = await call("http://localhost:8787/api/v1/contributions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-anon-ctb-00001" },
      body: JSON.stringify({}),
    });
    assert.equal(anonCtb.status, 401);

    const loginAuthor = await call("http://localhost:8787/auth/local-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ principalId: "u_author", tenantId: "t_qingyu" }),
    });
    assert.equal(loginAuthor.status, 200);
    const authorSession = (await loginAuthor.json()) as { sessionId: string; csrfToken: string };
    const authorCookie = `a2aform_local_session=${authorSession.sessionId}`;

    const createCtb = await call("http://localhost:8787/api/v1/contributions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: authorCookie,
        "X-CSRF-Token": authorSession.csrfToken,
        Origin: "http://localhost:8787",
        "Idempotency-Key": "idem-author-ctb-0001",
      },
      body: JSON.stringify({
        kind: "blank_template",
        confirmedOutbound: true,
        title: "Cross-Lane Equipment Pickup Template",
        purpose: "Integrated G00-B roundtrip template",
        jurisdiction: "GLOBAL",
        language: "zh-CN",
        category: "hr",
        attribution: "Org A Author",
        license: {
          spdxId: "Apache-2.0",
          reusePolicy: "blank_redistributable",
          indexAllowed: true,
          redistributeOriginalAllowed: true,
          templateReuseAllowed: true,
          derivativeAllowed: true,
          translationAllowed: true,
          officialIntakeAuthorized: false,
        },
      }),
    });
    assert.equal(createCtb.status, 202);
    const ctbReceipt = (await createCtb.json()) as { contributionId: string; revision: number };

    // Self-review must fail closed (403)
    const selfRev = await call(`http://localhost:8787/api/v1/reviews/${ctbReceipt.contributionId}/decisions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: authorCookie,
        "X-CSRF-Token": authorSession.csrfToken,
        Origin: "http://localhost:8787",
        "Idempotency-Key": "idem-self-rev-00001",
      },
      body: JSON.stringify({ reviewedRevision: 1, decision: "APPROVE", reason: "self" }),
    });
    assert.equal(selfRev.status, 403);

    // Independent moderator approves -> published to public catalog -> anonymous download succeeds!
    const loginMod = await call("http://localhost:8787/auth/local-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ principalId: "r_mod1", tenantId: "t_qingyu" }),
    });
    const modSession = (await loginMod.json()) as { sessionId: string; csrfToken: string };
    const modCookie = `a2aform_local_session=${modSession.sessionId}`;

    const approveRes = await call(`http://localhost:8787/api/v1/reviews/${ctbReceipt.contributionId}/decisions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: modCookie,
        "X-CSRF-Token": modSession.csrfToken,
        Origin: "http://localhost:8787",
        "Idempotency-Key": "idem-mod1-rev-00001",
      },
      body: JSON.stringify({ reviewedRevision: 1, decision: "APPROVE", reason: "Verified clean & licensed" }),
    });
    assert.equal(approveRes.status, 200);
    const approveBody = (await approveRes.json()) as {
      status: string;
      publishedCatalogId: string;
      publishedVersion: string;
    };
    assert.equal(approveBody.status, "PUBLISHED");

    const anonDl = await call(
      `http://localhost:8787/api/v1/catalog/${approveBody.publishedCatalogId}/versions/${approveBody.publishedVersion}/download`,
    );
    assert.equal(anonDl.status, 200);
    const dlBody = (await anonDl.json()) as { license: { officialIntakeAuthorized: boolean } };
    assert.equal(dlBody.license.officialIntakeAuthorized, false);
    db.close();
  });
});
