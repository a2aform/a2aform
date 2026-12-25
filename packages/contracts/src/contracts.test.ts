import { describe, expect, it, vi } from "vitest";
import { createWorkerHandler } from "../../../apps/worker/src/router.ts";
import {
  AppError,
  CATALOG_PERMISSIONS,
  CASE_STATUSES,
  CONTRIBUTION_STATUSES,
  DECLARATIVE_RULE_OPS,
  EXTENDED_FIELD_TYPES,
  EXTENDED_ROLES,
  SIMULATION_SCENARIO_IDS,
  SUPPORTED_LOCALES,
  TEMPLATE_LIFECYCLE_STATUSES,
  createCatalogFixtureFakeClient,
  createFixtureFakeClient,
  errorResponse,
  formatErrorEnvelope,
  getAllDictionaries,
  negotiateLocale,
  translate,
  type WorkerEnv,
} from "./index.ts";

describe("i18n four-locale loading", () => {
  it("loads all four dictionaries with identical keys and all 6 case statuses", () => {
    const all = getAllDictionaries();
    const baseKeys = Object.keys(all["zh-CN"]).sort();
    expect(baseKeys.length).toBeGreaterThanOrEqual(100);

    for (const loc of SUPPORTED_LOCALES) {
      const dict = all[loc];
      expect(Object.keys(dict).sort()).toEqual(baseKeys);
      for (const status of CASE_STATUSES) {
        expect(dict[`status.${status}`]).toBeTruthy();
      }
    }
  });

  it("negotiates BCP 47 Accept-Language headers accurately", () => {
    expect(negotiateLocale("ja-JP, en;q=0.8")).toBe("ja");
    expect(negotiateLocale("es-MX;q=0.9, en-US;q=0.7")).toBe("es");
    expect(negotiateLocale("en-GB")).toBe("en");
    expect(negotiateLocale("zh-Hans-CN")).toBe("zh-CN");
    expect(negotiateLocale("fr-FR, de;q=0.5")).toBe("zh-CN");
    expect(negotiateLocale(null)).toBe("zh-CN");
  });

  it("translates keys safely without leaking unreplaced placeholders", () => {
    expect(translate("en", "status.ACCEPTED")).toBeTruthy();
    expect(translate("en", "nonexistent.key")).toBe("");
    const safe = translate("en", "receipt.number", {});
    expect(safe).not.toContain("{");
  });
});

describe("error envelope", () => {
  it("formats AppError and unknown errors consistently", async () => {
    const err = new AppError("VERSION_CONFLICT", "Stale version", {
      key: "signedProof",
    });
    const env = formatErrorEnvelope(err, "req_123");
    expect(env.status).toBe(409);
    expect(env.body).toEqual({
      code: "VERSION_CONFLICT",
      message: "Stale version",
      requestId: "req_123",
      key: "signedProof",
    });

    const res = errorResponse(err, "req_123", "ja");
    expect(res.status).toBe(409);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-language")).toBe("ja");
    expect(res.headers.get("x-request-id")).toBe("req_123");

    const unknown = formatErrorEnvelope(new Error("boom"), "req_999");
    expect(unknown.status).toBe(500);
    expect(unknown.body.code).toBe("INTERNAL_ERROR");
  });
});

describe("fixture fake client", () => {
  it("runs full first-submission and correction loop with two receipts on one caseId", async () => {
    let seq = 0;
    const client = createFixtureFakeClient({
      clock: {
        now: () => new Date("2026-06-28T09:00:00Z"),
        nowIso: () => "2026-06-28T09:00:00.000Z",
      },
      idGen: { nextId: (prefix) => `${prefix}_${++seq}` },
    });
    expect(client.mode).toBe("fixture-fake");

    for (const loc of SUPPORTED_LOCALES) {
      const m = await client.getManifest("relocation", loc);
      expect(m.slug).toBe("relocation");
      expect(m.formVersion).toBe(3);
    }

    const created = await client.createCase(
      "relocation",
      { formVersion: 3 },
      "idem-create-00000001",
    );
    const createdRetry = await client.createCase(
      "relocation",
      { formVersion: 3 },
      "idem-create-00000001",
    );
    expect(createdRetry.caseId).toBe(created.caseId);

    const patched = await client.updateCase(
      created.caseId,
      {
        version: 1,
        fields: {
          renterName: "林夏",
          address: "青屿市松月路18号302室",
          leaseStart: "2026-06-01",
          leaseEnd: "2027-05-31",
          leaseNo: "ZL-2846",
        },
      },
      "idem-patch-00000001",
    );
    expect(patched.version).toBe(2);

    const withLease = await client.putAttachment(
      created.caseId,
      {
        version: 2,
        key: "leasePages",
        file: new Blob(["pdf"]),
        fileName: "lease.pdf",
      },
      "idem-att-000000001",
    );
    const withProof = await client.putAttachment(
      created.caseId,
      {
        version: withLease.version,
        key: "signedProof",
        file: new Blob(["pdf"]),
        fileName: "proof-1.pdf",
      },
      "idem-att-000000002",
    );

    const pc1 = await client.precheckCase(
      created.caseId,
      { version: withProof.version },
      "idem-pc-0000000001",
    );
    expect(pc1.passed).toBe(true);

    const cf1 = await client.requestConfirmation(
      created.caseId,
      { version: withProof.version, precheckId: pc1.precheckId },
      "idem-cf-0000000001",
    );
    const cf1Id = cf1.confirmationUrl.split("/").pop()!;

    const submitted1 = await client.approveAndSubmit(
      cf1Id,
      { version: cf1.version, approved: true },
      "idem-sub-000000001",
    );
    expect(submitted1.status).toBe("SUBMITTED");
    expect(submitted1.receipts).toHaveLength(1);

    const needsInfo = await client.requestCorrection(
      created.caseId,
      {
        version: submitted1.version,
        keys: ["signedProof"],
        reason: "Please upload a clearer signed proof.",
      },
      "idem-cor-000000001",
    );
    expect(needsInfo.status).toBe("NEEDS_INFO");

    await expect(
      client.updateCase(
        created.caseId,
        { version: needsInfo.version, fields: { renterName: "Other" } },
        "idem-bad-000000001",
      ),
    ).rejects.toMatchObject({ code: "FIELD_NOT_ALLOWED" });

    const replaced = await client.putAttachment(
      created.caseId,
      {
        version: needsInfo.version,
        key: "signedProof",
        file: new Blob(["pdf2"]),
        fileName: "proof-clear.pdf",
      },
      "idem-att-000000003",
    );
    const pc2 = await client.precheckCase(
      created.caseId,
      { version: replaced.version },
      "idem-pc-0000000002",
    );
    const cf2 = await client.requestConfirmation(
      created.caseId,
      { version: replaced.version, precheckId: pc2.precheckId },
      "idem-cf-0000000002",
    );
    const cf2Id = cf2.confirmationUrl.split("/").pop()!;
    const submitted2 = await client.approveAndSubmit(
      cf2Id,
      { version: cf2.version, approved: true },
      "idem-sub-000000002",
    );
    expect(submitted2.receipts).toHaveLength(2);
    expect(submitted2.receipts[0]?.receiptId).not.toBe(
      submitted2.receipts[1]?.receiptId,
    );

    const accepted = await client.acceptCase(
      created.caseId,
      { version: submitted2.version },
      "idem-acc-000000001",
    );
    expect(accepted.status).toBe("ACCEPTED");
    expect(accepted.caseId).toBe(created.caseId);
  });
});

describe("worker router", () => {
  type CfRequest = Parameters<NonNullable<ReturnType<typeof createWorkerHandler>["fetch"]>>[0];
  const cfReq = (url: string, init?: RequestInit): CfRequest => new Request(url, init) as unknown as CfRequest;
  const dummyCtx = {
    waitUntil: vi.fn(),
    passThroughOnException: vi.fn(),
  } as unknown as ExecutionContext;

  it("handles /healthz, /readyz, unknown /api/* 404, and unwired lane 501", async () => {
    const worker = createWorkerHandler();
    const env: WorkerEnv = { CORE_SHA: "abc1234" };

    const health = await worker.fetch!(
      cfReq("https://forms.example.org/healthz"),
      env,
      dummyCtx,
    );
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok", coreSha: "abc1234" });

    const healthPost = await worker.fetch!(
      cfReq("https://forms.example.org/healthz", { method: "POST" }),
      env,
      dummyCtx,
    );
    expect(healthPost.status).toBe(405);

    const readyMissing = await worker.fetch!(
      cfReq("https://forms.example.org/readyz"),
      env,
      dummyCtx,
    );
    expect(readyMissing.status).toBe(503);

    const unknownApi = await worker.fetch!(
      cfReq("https://forms.example.org/api/v1/unknown"),
      env,
      dummyCtx,
    );
    expect(unknownApi.status).toBe(404);
    expect((await unknownApi.json() as { code: string }).code).toBe("NOT_FOUND");

    const unwiredCases = await worker.fetch!(
      cfReq("https://forms.example.org/api/v1/forms/relocation/manifest"),
      env,
      dummyCtx,
    );
    expect(unwiredCases.status).toBe(501);
  });

  it("mounts lane sub-routers, enforces MCP/A2A feature flags, and serves SPA shell with alternate Link", async () => {
    const mockAssets: Fetcher = {
      fetch: vi.fn(async () => new Response("<html><body>ok</body></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      })),
    } as unknown as Fetcher;

    const mockDb = {
      prepare: vi.fn(() => ({ first: vi.fn(async () => ({ 1: 1 })) })),
    } as unknown as D1Database;

    const worker = createWorkerHandler({
      casesRoutes: {
        handle: async ({ url }) =>
          url.pathname === "/api/v1/forms/relocation/manifest"
            ? new Response(JSON.stringify({ slug: "relocation" }), {
                status: 200,
                headers: { "content-type": "application/json" },
              })
            : null,
      },
    });

    const env: WorkerEnv = {
      ASSETS: mockAssets,
      DB: mockDb,
      FILES: {} as R2Bucket,
      ENABLE_MCP: "false",
    };

    const ready = await worker.fetch!(
      cfReq("https://forms.example.org/readyz"),
      env,
      dummyCtx,
    );
    expect(ready.status).toBe(200);

    const formPage = await worker.fetch!(
      cfReq("https://forms.example.org/f/relocation", {
        headers: { "accept-language": "en" },
      }),
      env,
      dummyCtx,
    );
    expect(formPage.status).toBe(200);
    expect(formPage.headers.get("link")).toContain(
      "/api/v1/forms/relocation/manifest",
    );
    expect(formPage.headers.get("cache-control")).toBe("no-store");

    const mcpDisabled = await worker.fetch!(
      cfReq("https://forms.example.org/mcp", { method: "POST" }),
      env,
      dummyCtx,
    );
    expect(mcpDisabled.status).toBe(403);

    const mounted = await worker.fetch!(
      cfReq("https://forms.example.org/api/v1/forms/relocation/manifest"),
      env,
      dummyCtx,
    );
    expect(mounted.status).toBe(200);

    const catalogSpa = await worker.fetch!(
      cfReq("https://forms.example.org/catalog?lang=ja"),
      env,
      dummyCtx,
    );
    expect(catalogSpa.status).toBe(200);
  });
});

describe("G00-A catalog & exchange frozen contracts", () => {
  it("exposes complete frozen field, rule, role, permission, lifecycle, and 13 scenario enums", () => {
    expect(EXTENDED_FIELD_TYPES.length).toBeGreaterThanOrEqual(29);
    expect(DECLARATIVE_RULE_OPS).toHaveLength(26);
    expect(SIMULATION_SCENARIO_IDS).toHaveLength(13);
    expect(SIMULATION_SCENARIO_IDS).toContain("asset-interest-disclosure");
    expect(TEMPLATE_LIFECYCLE_STATUSES).toHaveLength(7);
    expect(CONTRIBUTION_STATUSES).toHaveLength(10);
    expect(EXTENDED_ROLES).toHaveLength(13);
    expect(CATALOG_PERMISSIONS).toHaveLength(25);
  });

  it("validates positive & negative catalog search, download license, contribution idempotency, self-review, revision conflict, and revocation", async () => {
    let seq = 0;
    const client = createCatalogFixtureFakeClient({
      clock: {
        now: () => new Date("2026-12-25T03:00:00Z"),
        nowIso: () => "2026-12-25T03:00:00.000Z",
      },
      idGen: { nextId: (p) => `${p}_${++seq}` },
    });

    // DS160 and DS-160 hit the same resource
    const q1 = await client.searchCatalog({ q: "DS160" });
    const q2 = await client.searchCatalog({ q: "ds-160" });
    expect(q1.items.map((i) => i.id)).toEqual(["us-ds160"]);
    expect(q2.items.map((i) => i.id)).toEqual(["us-ds160"]);

    // Practice-only / index-only resource rejects blank download
    await expect(client.downloadCatalogTemplate("us-ds160", "1.0.0")).rejects.toMatchObject({
      code: "LICENSE_RESTRICTED",
      status: 403,
    });

    // Blank redistributable template succeeds anonymous download without officialIntakeAuthorized
    const dl = await client.downloadCatalogTemplate("onboarding", "1.0.0");
    expect(dl.license.officialIntakeAuthorized).toBe(false);
    expect(dl.definition?.slug).toBe("onboarding");

    // Expired cursor returns 410 CURSOR_EXPIRED
    await expect(client.getCatalogManifest("expired")).rejects.toMatchObject({
      code: "CURSOR_EXPIRED",
      status: 410,
    });

    // Anonymous contribution rejected
    const reqBody = {
      kind: "blank_template" as const,
      confirmedOutbound: true as const,
      title: "入职现场领用版",
      purpose: "员工入职信息收集",
      jurisdiction: "GLOBAL",
      language: "zh-CN",
      category: "hr",
      attribution: "Self-hosted Org A",
      license: {
        spdxId: "Apache-2.0",
        reusePolicy: "blank_redistributable" as const,
        indexAllowed: true,
        redistributeOriginalAllowed: true,
        templateReuseAllowed: true,
        derivativeAllowed: true,
        translationAllowed: true,
        officialIntakeAuthorized: false,
      },
    };
    await expect(
      client.createContribution("anonymous", reqBody, "idem-ctb-00000001"),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED", status: 401 });

    // Idempotent contribution creation & payload conflict
    const r1 = await client.createContribution("author_a", reqBody, "idem-ctb-00000001");
    const r2 = await client.createContribution("author_a", reqBody, "idem-ctb-00000001");
    expect(r2.contributionId).toBe(r1.contributionId);
    await expect(
      client.createContribution("author_a", { ...reqBody, title: "Changed" }, "idem-ctb-00000001"),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT", status: 409 });

    // Self-review forbidden
    await expect(
      client.decideReview(
        "author_a",
        r1.contributionId,
        { reviewedRevision: 1, decision: "APPROVE", reason: "self" },
        "idem-rev-00000001",
      ),
    ).rejects.toMatchObject({ code: "SELF_REVIEW_FORBIDDEN", status: 403 });

    // Reviewer 1 requests changes -> author submits revision 2 -> stale rev 1 decision rejected -> reviewer 2 approves rev 2
    await client.decideReview(
      "reviewer_1",
      r1.contributionId,
      { reviewedRevision: 1, decision: "REQUEST_CHANGES", reason: "Add attribution notes" },
      "idem-rev-00000002",
    );
    const rev2 = await client.createContributionRevision(
      "author_a",
      r1.contributionId,
      { expectedRevision: 1, versionNotes: "Added attribution" },
      "idem-upd-00000001",
    );
    expect(rev2.revision).toBe(2);

    await expect(
      client.decideReview(
        "reviewer_2",
        r1.contributionId,
        { reviewedRevision: 1, decision: "APPROVE", reason: "stale" },
        "idem-rev-00000003",
      ),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT", status: 409 });

    const approved = await client.decideReview(
      "reviewer_2",
      r1.contributionId,
      { reviewedRevision: 2, decision: "APPROVE", reason: "Verified clean" },
      "idem-rev-00000004",
    );
    expect(approved.status).toBe("PUBLISHED");
    expect(approved.publishedCatalogId).toBeTruthy();

    // Delist/revocation blocks further download
    await client.decideReview(
      "reviewer_2",
      r1.contributionId,
      { reviewedRevision: 2, decision: "DELIST", reason: "Withdrawn upstream" },
      "idem-rev-00000005",
    );
    await expect(
      client.downloadCatalogTemplate(approved.publishedCatalogId!, approved.publishedVersion!),
    ).rejects.toMatchObject({ code: "RESOURCE_REVOKED", status: 410 });
  });
});
