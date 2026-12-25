import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { TemplateLicense, WorkerEnv } from "@a2aform/contracts";
import { createWorkerHandler } from "../router.ts";
import { createCatalogRouter } from "./index.ts";
import { SqliteD1Database, applyMigrations } from "../../../../packages/adapters/d1/src/sqlite-d1.ts";
import {
  D1CatalogImporter,
  D1CatalogRepository,
  buildGoldenRawRecords,
} from "../../../../packages/adapters/d1/src/index.ts";

const MIGRATIONS_DIR = resolve(import.meta.dirname, "../../../../migrations/d1");

type CfReq = Parameters<NonNullable<ReturnType<typeof createWorkerHandler>["fetch"]>>[0];
const cfReq = (url: string, init?: RequestInit): CfReq => new Request(url, init) as unknown as CfReq;
const dummyCtx = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext;

const APACHE_LICENSE: TemplateLicense = {
  spdxId: "Apache-2.0",
  attribution: "Community Template Authors",
  reusePolicy: "blank_redistributable",
  indexAllowed: true,
  redistributeOriginalAllowed: true,
  templateReuseAllowed: true,
  derivativeAllowed: true,
  translationAllowed: true,
  officialIntakeAuthorized: false,
};

const PRACTICE_ONLY_LICENSE: TemplateLicense = {
  reusePolicy: "practice_only",
  indexAllowed: true,
  redistributeOriginalAllowed: false,
  templateReuseAllowed: false,
  derivativeAllowed: false,
  translationAllowed: true,
  officialIntakeAuthorized: false,
};

async function setupWorkerCatalog() {
  const db = new SqliteD1Database(":memory:");
  applyMigrations(db, MIGRATIONS_DIR);

  let clockSec = 1_780_000_000;
  let seq = 0;
  const now = () => clockSec;
  const idGen = (p: string) => `${p}_${String(++seq).padStart(4, "0")}`;

  const importer = new D1CatalogImporter(db, { now, idGenerator: idGen });
  const repo = new D1CatalogRepository(db, { now, idGenerator: idGen });

  // Import & promote golden catalog records
  const golden = buildGoldenRawRecords();
  const batch = await importer.importJsonl(
    golden.map((r) => JSON.stringify(r)),
    { sourceOrigin: "golden", sourceRevision: "v1" },
  );
  await importer.promoteBatchToCatalog(batch.importBatchId, {
    reviewerId: "mod_seed",
    licenseResolver: ({ externalId, kind, rawFlags }) => ({
      license:
        kind === "template"
          ? APACHE_LICENSE
          : kind === "simulation" || externalId === "raw-us-ds160-form"
            ? PRACTICE_ONLY_LICENSE
            : {
                reusePolicy: "index_only",
                indexAllowed: true,
                redistributeOriginalAllowed: false,
                templateReuseAllowed: false,
                derivativeAllowed: false,
                translationAllowed: true,
                officialIntakeAuthorized: false,
              },
      reviewStatus: rawFlags.includes("historical") ? "historical" : "verified",
    }),
  });

  // Also insert one UNREVIEWED quarantine record that must NEVER leak over HTTP!
  await importer.importJsonl(
    [
      JSON.stringify({
        id: "unreviewed-secret-cand",
        country: "US",
        title: "Unreviewed DS-160 Leak Probe",
        code: "DS-160",
        category: "visa",
        kind: "template",
        lang: "en",
        url: "https://example.org/unreviewed-probe",
        source: "example.org",
        review_status: "verified",
        actions: ["download_blank", "official_intake"],
      }),
    ],
    { sourceOrigin: "unreviewed_feed", sourceRevision: "v1" },
  );

  const catalogRoutes = createCatalogRouter({
    repo,
    async resolveActor(rc) {
      const actorHeader = rc.request.headers.get("X-Test-Actor");
      if (!actorHeader) return null;
      const roleHeader = rc.request.headers.get("X-Test-Role") ?? "contributor";
      return {
        actorId: actorHeader,
        tenantId: rc.request.headers.get("X-Test-Tenant") ?? undefined,
        isReviewer: roleHeader === "reviewer",
      };
    },
  });

  const worker = createWorkerHandler({
    catalogRoutes,
    clock: {
      now: () => new Date(clockSec * 1000),
      nowIso: () => new Date(clockSec * 1000).toISOString(),
    },
    idGen: { nextId: idGen },
  });

  const env: WorkerEnv = {
    DB: db as unknown as WorkerEnv["DB"],
  };

  return {
    db,
    worker,
    env,
    advanceClock(sec: number) {
      clockSec += sec;
    },
  };
}

describe("Worker Catalog SubRouter — Mounted inside createWorkerHandler", () => {
  it("serves anonymous catalog search (DS160/DS-160, cursor pagination, ETag/304), detail, manifest, and licensed download with zero unreviewed leak", async () => {
    const { db, worker, env, advanceClock } = await setupWorkerCatalog();
    try {
      // 1. GET /api/v1/catalog?q=DS160 vs DS-160 (anonymous, zero unreviewed leak)
      const r1 = await worker.fetch!(cfReq("https://catalog.example.org/api/v1/catalog?q=DS160"), env, dummyCtx);
      assert.equal(r1.status, 200);
      const etag1 = r1.headers.get("etag");
      assert.ok(etag1);
      const b1 = (await r1.json()) as { items: Array<{ id: string; kind: string }>; indexVersion: string; etag: string };
      assert.equal(b1.items.length, 2);
      assert.ok(!b1.items.some((i) => i.id === "unreviewed-secret-cand"));
      assert.deepEqual(new Set(b1.items.map((i) => i.kind)), new Set(["form_page", "guide"]));

      const r2 = await worker.fetch!(cfReq("https://catalog.example.org/api/v1/catalog?q=DS-160"), env, dummyCtx);
      assert.equal(r2.status, 200);
      const b2 = (await r2.json()) as { items: Array<{ id: string }> };
      assert.deepEqual(
        b1.items.map((i) => i.id),
        b2.items.map((i) => i.id),
      );

      // 2. If-None-Match -> 304 Not Modified
      const r304 = await worker.fetch!(
        cfReq("https://catalog.example.org/api/v1/catalog?q=DS160", {
          headers: { "If-None-Match": etag1! },
        }),
        env,
        dummyCtx,
      );
      assert.equal(r304.status, 304);
      assert.equal(await r304.text(), "");

      // 3. Invalid params & method guards
      const badLimit = await worker.fetch!(
        cfReq("https://catalog.example.org/api/v1/catalog?limit=500"),
        env,
        dummyCtx,
      );
      assert.equal(badLimit.status, 422);

      const badMethod = await worker.fetch!(
        cfReq("https://catalog.example.org/api/v1/catalog", { method: "POST" }),
        env,
        dummyCtx,
      );
      assert.equal(badMethod.status, 405);

      // 4. Cursor pagination over all public catalog items
      const collected: string[] = [];
      let nextCursor: string | undefined;
      do {
        const qs = nextCursor ? `?limit=4&cursor=${encodeURIComponent(nextCursor)}` : "?limit=4";
        const pageRes = await worker.fetch!(cfReq(`https://catalog.example.org/api/v1/catalog${qs}`), env, dummyCtx);
        assert.equal(pageRes.status, 200);
        const page = (await pageRes.json()) as { items: Array<{ id: string }>; nextCursor?: string };
        collected.push(...page.items.map((i) => i.id));
        nextCursor = page.nextCursor;
      } while (nextCursor);
      assert.equal(collected.length, new Set(collected).size);
      assert.ok(!collected.includes("unreviewed-secret-cand"));

      // 5. GET /api/v1/catalog/{id} -> unreviewed returns 404, verified returns 200 + 304
      const leakProbe = await worker.fetch!(
        cfReq("https://catalog.example.org/api/v1/catalog/unreviewed-secret-cand"),
        env,
        dummyCtx,
      );
      assert.equal(leakProbe.status, 404);

      const detailRes = await worker.fetch!(
        cfReq("https://catalog.example.org/api/v1/catalog/raw-global-onboarding"),
        env,
        dummyCtx,
      );
      assert.equal(detailRes.status, 200);
      const detailEtag = detailRes.headers.get("etag")!;
      const detail304 = await worker.fetch!(
        cfReq("https://catalog.example.org/api/v1/catalog/raw-global-onboarding", {
          headers: { "If-None-Match": detailEtag },
        }),
        env,
        dummyCtx,
      );
      assert.equal(detail304.status, 304);

      // 6. GET /api/v1/catalog/{id}/versions/{version}/download
      const restrictedDl = await worker.fetch!(
        cfReq("https://catalog.example.org/api/v1/catalog/raw-us-ds160-form/versions/1.0.0/download"),
        env,
        dummyCtx,
      );
      assert.equal(restrictedDl.status, 403);
      assert.equal(((await restrictedDl.json()) as { code: string }).code, "LICENSE_RESTRICTED");

      const okDl = await worker.fetch!(
        cfReq("https://catalog.example.org/api/v1/catalog/raw-global-onboarding/versions/1.0.0/download"),
        env,
        dummyCtx,
      );
      assert.equal(okDl.status, 200);
      const dlBody = (await okDl.json()) as { license: TemplateLicense; definition: { slug: string } };
      assert.equal(dlBody.license.officialIntakeAuthorized, false);
      assert.equal(dlBody.definition.slug, "raw-global-onboarding");

      // 7. GET /api/v1/catalog/manifest + 304 + expired cursor 410
      const mfRes = await worker.fetch!(cfReq("https://catalog.example.org/api/v1/catalog/manifest"), env, dummyCtx);
      assert.equal(mfRes.status, 200);
      const mfEtag = mfRes.headers.get("etag")!;
      const mfBody = (await mfRes.json()) as { formatVersion: string; nextCursor: string };
      assert.equal(mfBody.formatVersion, "a2aform.package.v1");

      const mf304 = await worker.fetch!(
        cfReq("https://catalog.example.org/api/v1/catalog/manifest", { headers: { "If-None-Match": mfEtag } }),
        env,
        dummyCtx,
      );
      assert.equal(mf304.status, 304);

      advanceClock(90_000);
      const mfExpired = await worker.fetch!(
        cfReq(`https://catalog.example.org/api/v1/catalog/manifest?cursor=${encodeURIComponent(mfBody.nextCursor)}`),
        env,
        dummyCtx,
      );
      assert.equal(mfExpired.status, 410);
      assert.equal(((await mfExpired.json()) as { code: string }).code, "CURSOR_EXPIRED");
    } finally {
      db.close();
    }
  });

  it("executes full HTTP contribution -> revision -> independent review -> public catalog -> delist lifecycle", async () => {
    const { db, worker, env } = await setupWorkerCatalog();
    try {
      const createBody = {
        kind: "blank_template",
        confirmedOutbound: true,
        title: "企业差旅费用报销通用表",
        purpose: "收集员工出差行程、票据与费用明细",
        jurisdiction: "GLOBAL",
        language: "zh-CN",
        category: "finance",
        attribution: "Org A Contributors",
        license: APACHE_LICENSE,
      };

      // 1. Anonymous rejected with 401
      const unauth = await worker.fetch!(
        cfReq("https://catalog.example.org/api/v1/contributions", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-http-ctb-00001" },
          body: JSON.stringify(createBody),
        }),
        env,
        dummyCtx,
      );
      assert.equal(unauth.status, 401);

      // 2. Forbidden outbound private field rejected with 422 UNSAFE_OUTBOUND_CONTENT
      const unsafe = await worker.fetch!(
        cfReq("https://catalog.example.org/api/v1/contributions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "idem-http-ctb-00002",
            "X-Test-Actor": "author_a",
          },
          body: JSON.stringify({ ...createBody, accessToken: "secret-tok" }),
        }),
        env,
        dummyCtx,
      );
      assert.equal(unsafe.status, 422);
      assert.equal(((await unsafe.json()) as { code: string }).code, "UNSAFE_OUTBOUND_CONTENT");

      // 3. Create contribution (202) + idempotent replay (202 same id) + payload conflict (409)
      const c1 = await worker.fetch!(
        cfReq("https://catalog.example.org/api/v1/contributions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "idem-http-ctb-00003",
            "X-Test-Actor": "author_a",
          },
          body: JSON.stringify(createBody),
        }),
        env,
        dummyCtx,
      );
      assert.equal(c1.status, 202);
      const receipt1 = (await c1.json()) as { contributionId: string; revision: number; status: string };
      assert.equal(receipt1.status, "SUBMITTED");

      const c1Replay = await worker.fetch!(
        cfReq("https://catalog.example.org/api/v1/contributions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "idem-http-ctb-00003",
            "X-Test-Actor": "author_a",
          },
          body: JSON.stringify(createBody),
        }),
        env,
        dummyCtx,
      );
      assert.equal(c1Replay.status, 202);
      assert.equal(((await c1Replay.json()) as { contributionId: string }).contributionId, receipt1.contributionId);

      const c1Conflict = await worker.fetch!(
        cfReq("https://catalog.example.org/api/v1/contributions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "idem-http-ctb-00003",
            "X-Test-Actor": "author_a",
          },
          body: JSON.stringify({ ...createBody, title: "Modified Payload" }),
        }),
        env,
        dummyCtx,
      );
      assert.equal(c1Conflict.status, 409);
      assert.equal(((await c1Conflict.json()) as { code: string }).code, "IDEMPOTENCY_CONFLICT");

      // 4. GET contribution: owner sees 200, stranger gets 404
      const getOwn = await worker.fetch!(
        cfReq(`https://catalog.example.org/api/v1/contributions/${receipt1.contributionId}`, {
          headers: { "X-Test-Actor": "author_a" },
        }),
        env,
        dummyCtx,
      );
      assert.equal(getOwn.status, 200);

      const getStranger = await worker.fetch!(
        cfReq(`https://catalog.example.org/api/v1/contributions/${receipt1.contributionId}`, {
          headers: { "X-Test-Actor": "stranger_b" },
        }),
        env,
        dummyCtx,
      );
      assert.equal(getStranger.status, 404);

      // 5. Self-review returns 403 SELF_REVIEW_FORBIDDEN
      const selfRev = await worker.fetch!(
        cfReq(`https://catalog.example.org/api/v1/reviews/${receipt1.contributionId}/decisions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "idem-http-rev-00001",
            "X-Test-Actor": "author_a",
            "X-Test-Role": "reviewer",
          },
          body: JSON.stringify({ reviewedRevision: 1, decision: "APPROVE", reason: "Self" }),
        }),
        env,
        dummyCtx,
      );
      assert.equal(selfRev.status, 403);
      assert.equal(((await selfRev.json()) as { code: string }).code, "SELF_REVIEW_FORBIDDEN");

      // 6. Reviewer 1 requests changes -> author submits rev 2 -> stale rev 1 approval returns 409 -> Reviewer 2 approves rev 2
      const reqChg = await worker.fetch!(
        cfReq(`https://catalog.example.org/api/v1/reviews/${receipt1.contributionId}/decisions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "idem-http-rev-00002",
            "X-Test-Actor": "reviewer_1",
            "X-Test-Role": "reviewer",
          },
          body: JSON.stringify({ reviewedRevision: 1, decision: "REQUEST_CHANGES", reason: "Add English notes" }),
        }),
        env,
        dummyCtx,
      );
      assert.equal(reqChg.status, 200);

      const rev2Res = await worker.fetch!(
        cfReq(`https://catalog.example.org/api/v1/contributions/${receipt1.contributionId}/revisions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "idem-http-upd-00001",
            "X-Test-Actor": "author_a",
          },
          body: JSON.stringify({ expectedRevision: 1, versionNotes: "Added notes" }),
        }),
        env,
        dummyCtx,
      );
      assert.equal(rev2Res.status, 200);
      assert.equal(((await rev2Res.json()) as { revision: number }).revision, 2);

      const staleRev = await worker.fetch!(
        cfReq(`https://catalog.example.org/api/v1/reviews/${receipt1.contributionId}/decisions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "idem-http-rev-00003",
            "X-Test-Actor": "reviewer_2",
            "X-Test-Role": "reviewer",
          },
          body: JSON.stringify({ reviewedRevision: 1, decision: "APPROVE", reason: "Stale" }),
        }),
        env,
        dummyCtx,
      );
      assert.equal(staleRev.status, 409);
      assert.equal(((await staleRev.json()) as { code: string }).code, "REVISION_CONFLICT");

      const approveRes = await worker.fetch!(
        cfReq(`https://catalog.example.org/api/v1/reviews/${receipt1.contributionId}/decisions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "idem-http-rev-00004",
            "X-Test-Actor": "reviewer_2",
            "X-Test-Role": "reviewer",
          },
          body: JSON.stringify({ reviewedRevision: 2, decision: "APPROVE", reason: "Approved clean" }),
        }),
        env,
        dummyCtx,
      );
      assert.equal(approveRes.status, 200);
      const approved = (await approveRes.json()) as {
        status: string;
        publishedCatalogId: string;
        publishedVersion: string;
      };
      assert.equal(approved.status, "PUBLISHED");

      // Now searchable and anonymously downloadable!
      const dlRes = await worker.fetch!(
        cfReq(
          `https://catalog.example.org/api/v1/catalog/${approved.publishedCatalogId}/versions/${approved.publishedVersion}/download`,
        ),
        env,
        dummyCtx,
      );
      assert.equal(dlRes.status, 200);

      // 7. Delist revokes public access -> 410 RESOURCE_REVOKED
      const delistRes = await worker.fetch!(
        cfReq(`https://catalog.example.org/api/v1/reviews/${receipt1.contributionId}/decisions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "idem-http-rev-00005",
            "X-Test-Actor": "reviewer_2",
            "X-Test-Role": "reviewer",
          },
          body: JSON.stringify({ reviewedRevision: 2, decision: "DELIST", reason: "Withdrawn by author" }),
        }),
        env,
        dummyCtx,
      );
      assert.equal(delistRes.status, 200);

      const dlAfterDelist = await worker.fetch!(
        cfReq(
          `https://catalog.example.org/api/v1/catalog/${approved.publishedCatalogId}/versions/${approved.publishedVersion}/download`,
        ),
        env,
        dummyCtx,
      );
      assert.equal(dlAfterDelist.status, 410);
      assert.equal(((await dlAfterDelist.json()) as { code: string }).code, "RESOURCE_REVOKED");

      // 8. Withdraw endpoint test
      const c2 = await worker.fetch!(
        cfReq("https://catalog.example.org/api/v1/contributions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "idem-http-ctb-00009",
            "X-Test-Actor": "author_a",
          },
          body: JSON.stringify(createBody),
        }),
        env,
        dummyCtx,
      );
      const r2 = (await c2.json()) as { contributionId: string };
      const wdRes = await worker.fetch!(
        cfReq(`https://catalog.example.org/api/v1/contributions/${r2.contributionId}/withdraw`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "idem-http-wd-000001",
            "X-Test-Actor": "author_a",
          },
          body: JSON.stringify({ expectedRevision: 1, reason: "Revising locally first" }),
        }),
        env,
        dummyCtx,
      );
      assert.equal(wdRes.status, 200);
      assert.equal(((await wdRes.json()) as { status: string }).status, "WITHDRAWN");
    } finally {
      db.close();
    }
  });
});
