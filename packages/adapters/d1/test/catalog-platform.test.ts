import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { FormDefinitionSpec, TemplateLicense } from "../../../contracts/src/catalog.ts";
import { SqliteD1Database, applyMigrations } from "../src/sqlite-d1.ts";
import {
  D1CaseRepository,
  D1CatalogImporter,
  D1CatalogRepository,
  RepositoryError,
  buildGoldenRawRecords,
  type FormManifest,
  type TenantContext,
} from "../src/index.ts";

const MIGRATIONS_DIR = resolve(import.meta.dirname, "../../../../migrations/d1");

const APACHE_LICENSE: TemplateLicense = {
  spdxId: "Apache-2.0",
  attribution: "A2A Form Open Authors",
  reusePolicy: "blank_redistributable",
  indexAllowed: true,
  redistributeOriginalAllowed: true,
  templateReuseAllowed: true,
  derivativeAllowed: true,
  translationAllowed: true,
  officialIntakeAuthorized: false,
};

const INDEX_ONLY_LICENSE: TemplateLicense = {
  reusePolicy: "index_only",
  indexAllowed: true,
  redistributeOriginalAllowed: false,
  templateReuseAllowed: false,
  derivativeAllowed: false,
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

const SAMPLE_ONBOARDING_DEF: FormDefinitionSpec = {
  schemaVersion: "1.0.0",
  slug: "onboarding",
  title: { "zh-CN": "新员工入职", en: "Employee Onboarding", ja: "入社手続き", es: "Incorporación" },
  jurisdiction: "GLOBAL",
  category: "hr",
  applicableYear: 2026,
  sourceLocale: "zh-CN",
  supportedLocales: ["zh-CN", "en", "ja", "es"],
  defaultLocale: "zh-CN",
  sections: [{ sectionId: "main", title: "Basic Info", fieldKeys: ["fullName", "deliveryMode", "shippingAddress"] }],
  fields: [
    { key: "fullName", type: "personName", label: "姓名", required: true },
    {
      key: "deliveryMode",
      type: "select",
      label: "设备领取方式",
      required: true,
      options: [
        { value: "ship", label: "快递" },
        { value: "onsite", label: "现场领取" },
      ],
    },
    { key: "shippingAddress", type: "address", label: "收货地址", required: true },
  ],
  visibilityRules: [],
  requirementRules: [],
  validationRules: [],
  attachmentRequirements: [],
};

function setupPlatform() {
  const db = new SqliteD1Database(":memory:");
  applyMigrations(db, MIGRATIONS_DIR);

  let clock = 1_780_000_000;
  let seq = 0;
  const now = () => clock;
  const nextId = (p: string) => `${p}_${String(++seq).padStart(4, "0")}`;

  db.raw.exec(`
    INSERT INTO tenants (tenant_id, display_name, enabled) VALUES
      ('t_org_a', 'Self-Hosted Org A', 1),
      ('t_org_b', 'Self-Hosted Org B', 1);
    INSERT INTO principals (tenant_id, principal_id) VALUES
      ('t_org_a', 'u_admin_a'), ('t_org_a', 'u_emp_a'), ('t_org_a', 'r_hr_a'), ('t_org_a', 'sp_hr_a'),
      ('t_org_b', 'u_admin_b'), ('t_org_b', 'u_emp_b'), ('t_org_b', 'r_hr_b'), ('t_org_b', 'sp_hr_b');
  `);

  const importer = new D1CatalogImporter(db, { now, idGenerator: nextId });
  const catalog = new D1CatalogRepository(db, { now, idGenerator: nextId });
  const cases = new D1CaseRepository(db, { now, idGenerator: nextId });

  return {
    db,
    importer,
    catalog,
    cases,
    advanceClock(sec: number) {
      clock += sec;
    },
  };
}

describe("G03 Global Catalog, Importer, Forks, Contributions, Independent Moderation & Simulation Isolation", () => {
  it("EX-01: imports raw 18-field JSONL strictly into quarantine with idempotency, error isolation, resume, incremental update, and rollback", async () => {
    const { db, importer, catalog } = setupPlatform();
    try {
      const golden = buildGoldenRawRecords();
      const lines = [
        ...golden.map((r) => JSON.stringify(r)),
        "{not valid json",
        JSON.stringify({
          id: "bad-ssrf-1",
          country: "US",
          title: "Internal admin",
          category: "tax",
          kind: "form_page",
          lang: "en",
          url: "http://127.0.0.1:8787/internal",
          source: "internal.local",
        }),
        JSON.stringify({
          id: "bad-kind-1",
          country: "US",
          title: "Bad kind record",
          category: "tax",
          kind: "executable_script",
          lang: "en",
          url: "https://example.org/bad-kind",
          source: "example.org",
        }),
      ];

      // Interrupted import (stop after line 5) then resume to completion
      const partial = await importer.importJsonl(lines, {
        sourceOrigin: "seed_feed",
        sourceRevision: "rev-1",
        batchSize: 3,
        stopAfterLine: 5,
      });
      assert.equal(partial.status, "RUNNING");
      assert.equal(partial.lastProcessedLine, 5);
      assert.equal(partial.insertedCount, 5);

      const resumed = await importer.importJsonl(lines, {
        sourceOrigin: "seed_feed",
        sourceRevision: "rev-1",
        batchSize: 4,
        importBatchId: partial.importBatchId,
      });
      assert.equal(resumed.status, "COMPLETED");
      assert.equal(resumed.insertedCount, golden.length);
      assert.equal(resumed.errorCount, 3);

      // Verify ZERO public leak before explicit review/promotion!
      const publicSearch = await catalog.searchCatalog({ includeHistorical: true });
      assert.equal(publicSearch.items.length, 0);
      await assert.rejects(() => catalog.getCatalogItem("raw-us-ds160-form"), { code: "NOT_FOUND" });
      await assert.rejects(() => catalog.downloadCatalogTemplate("raw-us-ds160-form", "1.0.0"), {
        code: "NOT_FOUND",
      });

      // Verify errors were isolated with explicit codes and line numbers
      const errs = await importer.listImportErrors(resumed.importBatchId);
      assert.equal(errs.length, 3);
      assert.deepEqual(
        errs.map((e) => e.errorCode),
        ["MALFORMED_JSON", "UNSAFE_OR_INVALID_URL", "INVALID_KIND"],
      );

      // Repeat import of exact same JSONL -> 100% idempotent (0 inserts, 0 updates, all skipped!)
      const repeat = await importer.importJsonl(lines, {
        sourceOrigin: "seed_feed",
        sourceRevision: "rev-1",
      });
      assert.equal(repeat.insertedCount, 0);
      assert.equal(repeat.updatedCount, 0);
      assert.equal(repeat.skippedCount, golden.length);
      const totalCand = db.raw.prepare("SELECT COUNT(*) AS c FROM catalog_candidates").get() as { c: number };
      assert.equal(totalCand.c, golden.length);

      // Edge cases preserved in quarantine: missing code + unknown lang + long title
      const edge = (await importer.listQuarantinedCandidates({ limit: 50 })).find(
        (c) => c.externalId === "raw-edge-nocode-unknown-lang",
      );
      assert.ok(edge);
      assert.equal(edge.code, null);
      assert.equal(edge.lang, "tl-PH-x-unknown");

      // Promotion rejects officialIntakeAuthorized: true even if raw file claimed it
      const ds160Cand = (await importer.listQuarantinedCandidates({ limit: 50 })).find(
        (c) => c.externalId === "raw-us-ds160-form",
      )!;
      await assert.rejects(
        () =>
          importer.promoteCandidateToCatalog(ds160Cand.candidateId, {
            reviewerId: "mod_1",
            license: { ...INDEX_ONLY_LICENSE, officialIntakeAuthorized: true },
            reviewStatus: "verified",
          }),
        (err: unknown) => err instanceof RepositoryError && err.code === "VALIDATION_ERROR" && err.status === 422,
      );

      // Valid promotion derives rights strictly from verified license, ignoring raw untrusted actions!
      const promoted = await importer.promoteCandidateToCatalog(ds160Cand.candidateId, {
        reviewerId: "mod_1",
        license: PRACTICE_ONLY_LICENSE,
        reviewStatus: "verified",
      });
      assert.ok(!promoted.allowedActions.includes("official_intake"));
      assert.ok(!promoted.allowedActions.includes("download_blank"));
      await assert.rejects(() => catalog.downloadCatalogTemplate("raw-us-ds160-form", "1.0.0"), {
        code: "LICENSE_RESTRICTED",
        status: 403,
      });

      // Incremental update on a fresh batch + rollback does NOT affect promoted DS-160
      const batch2 = await importer.importJsonl(
        [
          JSON.stringify({
            id: "temp-rollback-item",
            country: "SG",
            title: "Temporary Staging Item",
            category: "tax",
            kind: "guide",
            lang: "en",
            url: "https://iras.gov.sg/temp-guide",
            source: "iras.gov.sg",
          }),
        ],
        { sourceOrigin: "temp_feed", sourceRevision: "rev-2" },
      );
      assert.equal(batch2.insertedCount, 1);
      const rb = await importer.rollbackImportBatch(batch2.importBatchId);
      assert.equal(rb.rolledBackCandidates, 1);
      const batch2Info = await importer.getImportBatch(batch2.importBatchId);
      assert.equal(batch2Info?.status, "ROLLED_BACK");

      // Promoted DS-160 still cleanly visible
      const ds160Item = await catalog.getCatalogItem("raw-us-ds160-form");
      assert.equal(ds160Item.item.id, "raw-us-ds160-form");
    } finally {
      db.close();
    }
  });

  it("EX-02 & TH-001: normalizes DS160/DS-160/W4/W-4/1040/CJK queries, isolates historical versions, paginates stably, and supports ETag/304", async () => {
    const { db, importer, catalog } = setupPlatform();
    try {
      const golden = buildGoldenRawRecords();
      const batch = await importer.importJsonl(
        golden.map((r) => JSON.stringify(r)),
        { sourceOrigin: "golden", sourceRevision: "v1" },
      );
      await importer.promoteBatchToCatalog(batch.importBatchId, {
        reviewerId: "mod_1",
        licenseResolver: ({ externalId, kind, rawFlags }) => ({
          license:
            kind === "template"
              ? APACHE_LICENSE
              : kind === "simulation" || externalId === "raw-us-ds160-form"
                ? PRACTICE_ONLY_LICENSE
                : INDEX_ONLY_LICENSE,
          reviewStatus: rawFlags.includes("historical") ? "historical" : "verified",
          ...(externalId === "raw-global-onboarding" ? { definition: SAMPLE_ONBOARDING_DEF } : {}),
        }),
      });

      // 1. DS160, DS-160, ds 160, and full-width ＤＳ－１６０ hit identical theme (both form_page and guide as distinct records!)
      const q1 = await catalog.searchCatalog({ q: "DS160" });
      const q2 = await catalog.searchCatalog({ q: "DS-160" });
      const q3 = await catalog.searchCatalog({ q: "ＤＳ－１６０" });
      assert.deepEqual(
        q1.items.map((i) => i.id),
        q2.items.map((i) => i.id),
      );
      assert.deepEqual(
        q1.items.map((i) => i.id),
        q3.items.map((i) => i.id),
      );
      assert.equal(q1.items.length, 2);
      assert.deepEqual(new Set(q1.items.map((i) => i.kind)), new Set(["form_page", "guide"]));

      // 2. W4 and W-4 hit identical W-4 resource
      const w1 = await catalog.searchCatalog({ q: "W4" });
      const w2 = await catalog.searchCatalog({ q: "W-4" });
      assert.deepEqual(w1.items.map((i) => i.id), ["raw-us-w4-2026"]);
      assert.deepEqual(w2.items.map((i) => i.id), ["raw-us-w4-2026"]);

      // 3. Required Chinese & code queries hit accurately
      const queryExpectations: Array<[string, string]> = [
        ["1040", "raw-us-1040-2026"],
        ["美国签证", "raw-us-ds160-form"],
        ["美国非移民签证", "raw-us-ds160-form"],
        ["公司入职", "raw-global-onboarding"],
        ["新员工入职", "raw-global-onboarding"],
        ["财产申报", "raw-global-asset-disclosure"],
        ["中国法院", "raw-cn-court-loan"],
        ["民间借贷起诉状", "raw-cn-court-loan"],
        ["企业税收申报", "raw-cn-corp-tax"],
      ];
      for (const [q, expectedId] of queryExpectations) {
        const res = await catalog.searchCatalog({ q });
        assert.ok(
          res.items.some((item) => item.id === expectedId),
          `Query "${q}" should match "${expectedId}", got [${res.items.map((i) => i.id).join(", ")}]`,
        );
      }

      // 4. Historical 2023 Form 1040 is excluded by default, visible only when explicitly requested
      const current1040 = await catalog.searchCatalog({ q: "1040" });
      assert.ok(!current1040.items.some((i) => i.id === "raw-us-1040-2023-hist"));
      const withHist1040 = await catalog.searchCatalog({ q: "1040", includeHistorical: true });
      assert.ok(withHist1040.items.some((i) => i.id === "raw-us-1040-2023-hist"));
      // Current verified 2026 version MUST rank ahead of historical 2023 version
      const idx2026 = withHist1040.items.findIndex((i) => i.id === "raw-us-1040-2026");
      const idx2023 = withHist1040.items.findIndex((i) => i.id === "raw-us-1040-2023-hist");
      assert.ok(idx2026 >= 0 && idx2023 > idx2026);

      // 5. Country / kind / downloadable / simulatable / officialIntake filters
      const usOnly = await catalog.searchCatalog({ country: "US" });
      assert.ok(usOnly.items.every((i) => i.country === "US"));
      const cnOnly = await catalog.searchCatalog({ country: "CN" });
      assert.ok(cnOnly.items.every((i) => i.country === "CN"));
      const dlOnly = await catalog.searchCatalog({ downloadable: true });
      assert.deepEqual(dlOnly.items.map((i) => i.id), ["raw-global-onboarding"]);
      const officialOnly = await catalog.searchCatalog({ officialIntake: true });
      assert.equal(officialOnly.items.length, 0);

      // 6. Cursor pagination across all verified resources (limit=3) with zero duplicates or gaps
      const seenIds: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = await catalog.searchCatalog({ limit: 3, cursor });
        seenIds.push(...page.items.map((i) => i.id));
        cursor = page.nextCursor;
        pages += 1;
        assert.ok(pages <= 20, "Pagination loop guard");
      } while (cursor);
      assert.equal(seenIds.length, new Set(seenIds).size);
      assert.equal(seenIds.length, golden.length - 1); // minus the 1 historical 2023 record

      // 7. Parameter validation & ETag / 304
      await assert.rejects(() => catalog.searchCatalog({ limit: 101 }), { code: "VALIDATION_ERROR", status: 422 });
      await assert.rejects(() => catalog.searchCatalog({ cursor: "not-a-valid-cursor!" }), {
        code: "BAD_REQUEST",
        status: 400,
      });
      await assert.rejects(() => catalog.searchCatalog({ cursor: "expired" }), {
        code: "CURSOR_EXPIRED",
        status: 410,
      });

      const first = await catalog.searchCatalog({ country: "US", limit: 10 });
      const second = await catalog.searchCatalog({ country: "US", limit: 10, ifNoneMatch: first.etag });
      assert.equal(second.notModified, true);
    } finally {
      db.close();
    }
  });

  it("TH-008, TH-010, TH-011, EX-07, EX-14: enforces template visibility, dual-device draft conflict, fork protection, version diff, pinned instances, and revocation tombstones", async () => {
    const { db, importer, catalog, cases } = setupPlatform();
    try {
      // 1. Private template in Org A is invisible to public search and Org B
      const priv = await catalog.createTemplate({
        ownerTenantId: "t_org_a",
        authorId: "u_admin_a",
        slug: "org-a-secret",
        visibility: "private",
        license: APACHE_LICENSE,
        draftDefinition: SAMPLE_ONBOARDING_DEF,
      });
      await catalog.publishTemplateVersion({
        templateId: priv.templateId,
        version: "1.0.0",
        definition: SAMPLE_ONBOARDING_DEF,
      });
      assert.equal((await catalog.searchCatalog({ q: "onboarding" })).items.length, 0);
      assert.equal((await catalog.listTenantTemplates("t_org_b")).length, 0);
      await assert.rejects(
        () =>
          catalog.cloneTemplateToLocalFork({
            upstreamTemplateId: priv.templateId,
            ownerTenantId: "t_org_b",
            authorId: "u_admin_b",
          }),
        { code: "NOT_FOUND", status: 404 },
      );

      // 2. Dual-device draft edit conflict (optimistic lock -> 409 VERSION_CONFLICT)
      const draftV2 = await catalog.updateTemplateDraft({
        templateId: priv.templateId,
        expectedDraftVersion: 1,
        draftDefinition: { ...SAMPLE_ONBOARDING_DEF, applicableYear: 2027 },
        actorId: "u_admin_a",
        ownerTenantId: "t_org_a",
      });
      assert.equal(draftV2.draftVersion, 2);
      await assert.rejects(
        () =>
          catalog.updateTemplateDraft({
            templateId: priv.templateId,
            expectedDraftVersion: 1,
            draftDefinition: SAMPLE_ONBOARDING_DEF,
            actorId: "u_admin_a",
            ownerTenantId: "t_org_a",
          }),
        { code: "VERSION_CONFLICT", status: 409 },
      );

      // 3. Promote public onboarding template, fork into Org A, customize locally, and verify protection
      const golden = buildGoldenRawRecords().filter((r) => r.id === "raw-global-onboarding");
      const b1 = await importer.importJsonl(
        golden.map((r) => JSON.stringify(r)),
        { sourceOrigin: "community", sourceRevision: "r1" },
      );
      const cand = (await importer.listQuarantinedCandidates({ importBatchId: b1.importBatchId }))[0]!;
      await importer.promoteCandidateToCatalog(cand.candidateId, {
        reviewerId: "mod_1",
        license: APACHE_LICENSE,
        reviewStatus: "verified",
        definition: SAMPLE_ONBOARDING_DEF,
      });

      const cloned = await catalog.cloneTemplateToLocalFork({
        upstreamTemplateId: "raw-global-onboarding",
        upstreamVersion: "1.0.0",
        ownerTenantId: "t_org_a",
        authorId: "u_admin_a",
      });
      assert.equal(cloned.fork.upstreamTemplateId, "raw-global-onboarding");
      assert.equal(cloned.fork.forkStatus, "clean");

      // Customize local fork (remove shippingAddress requirement for onsite pickup)
      const customizedDef: FormDefinitionSpec = {
        ...SAMPLE_ONBOARDING_DEF,
        fields: SAMPLE_ONBOARDING_DEF.fields.map((f) =>
          f.key === "shippingAddress" ? { ...f, required: false } : f,
        ),
      };
      const editedFork = await catalog.updateLocalFork({
        localTemplateId: cloned.fork.localTemplateId,
        ownerTenantId: "t_org_a",
        expectedLocalRevision: 1,
        definition: customizedDef,
      });
      assert.equal(editedFork.fork.localRevision, 2);
      assert.equal(editedFork.fork.forkStatus, "modified");

      // Stale concurrent fork edit rejected with 409
      await assert.rejects(
        () =>
          catalog.updateLocalFork({
            localTemplateId: cloned.fork.localTemplateId,
            ownerTenantId: "t_org_a",
            expectedLocalRevision: 1,
            definition: SAMPLE_ONBOARDING_DEF,
          }),
        { code: "VERSION_CONFLICT", status: 409 },
      );

      // Publish v2 on the fork and verify version diff detects rule/field changes
      const v2Def: FormDefinitionSpec = {
        ...customizedDef,
        fields: [
          ...customizedDef.fields,
          { key: "badgePhoto", type: "image", label: "工牌照片", required: true },
        ],
      };
      await catalog.publishTemplateVersion({
        templateId: cloned.fork.localTemplateId,
        version: "2.0.0-local",
        definition: v2Def,
      });
      const diff = await catalog.computeTemplateVersionDiff(
        cloned.fork.localTemplateId,
        "1.0.0-local.1",
        "2.0.0-local",
      );
      assert.equal(diff.breaking, true);
      assert.ok(diff.changes.some((c) => c.kind === "FIELD_ADDED" && c.path === "fields.badgePhoto"));

      // TH-010: Institutional form_instance pinned to 1.0.0-local.1 stays pinned until explicit upgrade
      const instance = await catalog.createFormInstance({
        tenantId: "t_org_a",
        recipientName: "Org A HR",
        slug: "org-a-onboarding",
        pinnedTemplateId: cloned.fork.localTemplateId,
        pinnedTemplateVersion: "1.0.0-local.1",
      });
      assert.equal(instance.pinnedTemplateVersion, "1.0.0-local.1");

      // Re-importing upstream with updated title NEVER overwrites Org A's local fork!
      await importer.importJsonl(
        [JSON.stringify({ ...golden[0]!, title: "新员工入职登记（上游修订版）" })],
        { sourceOrigin: "community", sourceRevision: "r2" },
      );
      const forkAfterImport = await catalog.getLocalFork(cloned.fork.localTemplateId, "t_org_a");
      assert.equal(forkAfterImport.fork.forkStatus, "modified");
      assert.equal(
        forkAfterImport.definition.fields.find((f) => f.key === "shippingAddress")?.required,
        false,
      );

      // Explicit upgrade moves instance to 2.0.0-local; stale version fails 409
      const upgraded = await catalog.upgradeFormInstance({
        tenantId: "t_org_a",
        instanceId: instance.instanceId,
        expectedInstanceVersion: 1,
        targetTemplateVersion: "2.0.0-local",
      });
      assert.equal(upgraded.pinnedTemplateVersion, "2.0.0-local");
      await assert.rejects(
        () =>
          catalog.upgradeFormInstance({
            tenantId: "t_org_a",
            instanceId: instance.instanceId,
            expectedInstanceVersion: 1,
            targetTemplateVersion: "1.0.0-local.1",
          }),
        { code: "VERSION_CONFLICT", status: 409 },
      );

      // Seed a historical formal case & receipt before upstream revocation (TH-011 / EX-14)
      db.raw.exec(`
        INSERT INTO forms (tenant_id, form_id, slug, enabled) VALUES ('t_org_a', 'f_onb', 'onboarding', 1);
        INSERT INTO form_roles (tenant_id, form_id, principal_id, role) VALUES
          ('t_org_a', 'f_onb', 'r_hr_a', 'REVIEWER'),
          ('t_org_a', 'f_onb', 'sp_hr_a', 'REVIEWER');
        INSERT INTO form_routing_policies (tenant_id, form_id, default_reviewer_id, default_specialist_id, updated_at)
          VALUES ('t_org_a', 'f_onb', 'r_hr_a', 'sp_hr_a', 1780000000);
      `);
      const caseManifest: FormManifest = {
        slug: "onboarding",
        formVersion: 1,
        title: "入职",
        recipient: "Org A HR",
        purpose: "入职收集",
        languages: ["zh-CN"],
        defaultLanguage: "zh-CN",
        auth: "organization",
        capabilities: { web: true, mcp: false, a2a: false },
        fields: [{ key: "fullName", label: "姓名", type: "text", required: true, webOnly: false }],
      };
      db.raw
        .prepare("INSERT INTO form_versions VALUES (?, ?, ?, ?, ?)")
        .run("t_org_a", "f_onb", 1, JSON.stringify(caseManifest), 1780000000);
      const empCtx: TenantContext = {
        tenantId: "t_org_a",
        actorId: "u_emp_a",
        channel: "WEB",
        clientId: "web",
        requestId: "req_1",
      };
      const c1 = await cases.createCase(empCtx, "onboarding", { formVersion: 1 }, "idem-case-onb-0000001");
      await cases.patchCase(empCtx, c1.caseId, { version: 1, fields: { fullName: "张三" } }, "idem-case-onb-0000002");
      const pc = await cases.precheckCase(empCtx, c1.caseId, { version: 2 }, "idem-case-onb-0000003");
      const cf = await cases.requestConfirmation(
        empCtx,
        c1.caseId,
        { version: 2, precheckId: pc.precheckId },
        "idem-case-onb-0000004",
      );
      const sub = await cases.approveConfirmation(
        empCtx,
        cf.confirmationUrl.split("/").pop()!,
        { version: cf.version, approved: true },
        "idem-case-onb-0000005",
      );
      assert.equal(sub.receipts.length, 1);

      // Revoke upstream catalog resource -> blocks new download/clone, propagates tombstone, preserves local fork & historical receipts!
      const revoked = await catalog.revokeCatalogResource({
        resourceId: "raw-global-onboarding",
        reason: "Author requested withdrawal",
        revokedBy: "mod_1",
      });
      assert.equal(revoked.tombstone.resourceId, "raw-global-onboarding");

      await assert.rejects(() => catalog.getCatalogItem("raw-global-onboarding"), {
        code: "RESOURCE_REVOKED",
        status: 410,
      });
      await assert.rejects(() => catalog.downloadCatalogTemplate("raw-global-onboarding", "1.0.0"), {
        code: "RESOURCE_REVOKED",
        status: 410,
      });
      await assert.rejects(
        () =>
          catalog.cloneTemplateToLocalFork({
            upstreamTemplateId: "raw-global-onboarding",
            ownerTenantId: "t_org_b",
            authorId: "u_admin_b",
          }),
        { code: "RESOURCE_REVOKED", status: 410 },
      );

      // Manifest includes revocation tombstone (EX-14)
      const { manifest } = await catalog.getCatalogManifest();
      assert.ok(manifest.revokedItems.some((r) => r.resourceId === "raw-global-onboarding"));

      // Local fork preserved and marked upstreamRevoked = true; historical case receipt intact!
      const forkAfterRevoke = await catalog.getLocalFork(cloned.fork.localTemplateId, "t_org_a");
      assert.equal(forkAfterRevoke.upstreamRevoked, true);
      const historicalCase = await cases.getCase(empCtx, c1.caseId);
      assert.equal(historicalCase.receipts.length, 1);
      assert.equal(historicalCase.receipts[0]?.receiptId, sub.receipts[0]?.receiptId);
    } finally {
      db.close();
    }
  });

  it("EX-09, EX-10, EX-12, EX-05: handles contribution idempotency, anti-self-review, revision invalidation, two-reviewer concurrency race, outbox dedupe, and manifest cursor expiry", async () => {
    const { db, catalog, advanceClock } = setupPlatform();
    try {
      const payload = {
        kind: "blank_template" as const,
        confirmedOutbound: true as const,
        title: "现场领用入职表",
        purpose: "企业新员工入职与现场设备领用登记",
        jurisdiction: "GLOBAL",
        language: "zh-CN",
        category: "hr",
        attribution: "Org A Open Template Team",
        license: APACHE_LICENSE,
        blankDefinition: SAMPLE_ONBOARDING_DEF,
      };

      // 1. Anonymous rejected, forbidden private fields rejected
      await assert.rejects(
        () => catalog.createContribution({ actorId: "anonymous" }, payload, "idem-ctb-anon-000001"),
        { code: "UNAUTHORIZED", status: 401 },
      );
      await assert.rejects(
        () =>
          catalog.createContribution(
            { actorId: "u_admin_a", tenantId: "t_org_a" },
            { ...payload, sessionCookie: "secret" } as unknown as typeof payload,
            "idem-ctb-leak-000001",
          ),
        { code: "UNSAFE_OUTBOUND_CONTENT", status: 422 },
      );

      // 2. Idempotent create (same key + same body -> same receipt; same key + different body -> 409)
      const author = { actorId: "u_admin_a", tenantId: "t_org_a", isReviewer: false };
      const r1 = await catalog.createContribution(author, payload, "idem-ctb-create-0001");
      const r2 = await catalog.createContribution(author, payload, "idem-ctb-create-0001");
      assert.equal(r1.contributionId, r2.contributionId);
      assert.equal(r1.revision, 1);

      await assert.rejects(
        () =>
          catalog.createContribution(
            author,
            { ...payload, title: "Different Title" },
            "idem-ctb-create-0001",
          ),
        { code: "IDEMPOTENCY_CONFLICT", status: 409 },
      );

      // 3. Pending contribution invisible to public catalog and unrelated user (EX-09 / EX-10)
      assert.equal((await catalog.searchCatalog({ q: "现场领用" })).items.length, 0);
      await assert.rejects(
        () => catalog.getContribution({ actorId: "u_emp_b", isReviewer: false }, r1.contributionId),
        { code: "NOT_FOUND", status: 404 },
      );

      // 4. Author self-review blocked (403 SELF_REVIEW_FORBIDDEN)
      await assert.rejects(
        () =>
          catalog.decideContributionReview(
            { actorId: "u_admin_a", isReviewer: true },
            r1.contributionId,
            { reviewedRevision: 1, decision: "APPROVE", reason: "Self approve" },
            "idem-rev-self-000001",
          ),
        { code: "SELF_REVIEW_FORBIDDEN", status: 403 },
      );

      // 5. Reviewer 1 requests changes -> author submits revision 2 -> stale rev 1 approval rejected
      const reviewer1 = { actorId: "mod_reviewer_1", isReviewer: true };
      const reviewer2 = { actorId: "mod_reviewer_2", isReviewer: true };

      const reqChanges = await catalog.decideContributionReview(
        reviewer1,
        r1.contributionId,
        { reviewedRevision: 1, decision: "REQUEST_CHANGES", reason: "Please clarify license attribution." },
        "idem-rev-chg-0000001",
      );
      assert.equal(reqChanges.status, "CHANGES_REQUESTED");

      const rev2 = await catalog.createContributionRevision(
        author,
        r1.contributionId,
        { expectedRevision: 1, versionNotes: "Clarified Apache-2.0 attribution" },
        "idem-rev2-upd-000001",
      );
      assert.equal(rev2.revision, 2);
      assert.equal(rev2.status, "SUBMITTED");

      // Stale review on revision 1 rejected with 409 REVISION_CONFLICT
      await assert.rejects(
        () =>
          catalog.decideContributionReview(
            reviewer2,
            r1.contributionId,
            { reviewedRevision: 1, decision: "APPROVE", reason: "Stale decision" },
            "idem-rev-stale-00001",
          ),
        { code: "REVISION_CONFLICT", status: 409 },
      );

      // 6. True mid-flight two-reviewer concurrent race:
      // Simulate reviewer1 committing APPROVE after reviewer2 passed initial read but before reviewer2's batch runs!
      let injectedRace = false;
      db.faultHook = (sql, _params, idx) => {
        if (!injectedRace && idx === 0 && sql.includes("UPDATE template_contributions")) {
          injectedRace = true;
          // Reviewer 1 wins the race right before reviewer 2's conditional UPDATE executes!
          db.raw
            .prepare(
              `UPDATE template_contributions
               SET status = 'REJECTED', latest_feedback = 'Won race', last_command_id = 'cmd_race_winner', updated_at = 1780000050
               WHERE contribution_id = ? AND revision = 2`,
            )
            .run(r1.contributionId);
        }
      };
      await assert.rejects(
        () =>
          catalog.decideContributionReview(
            reviewer2,
            r1.contributionId,
            { reviewedRevision: 2, decision: "APPROVE", reason: "Race loser" },
            "idem-rev-race-000001",
          ),
        { code: "REVISION_CONFLICT", status: 409 },
      );
      db.faultHook = null;

      // Verify zero leaked catalog_resources or contribution_reviews from the rolled-back race!
      const leakedCatalog = db.raw
        .prepare("SELECT COUNT(*) AS c FROM catalog_resources WHERE resource_id = ?")
        .get(`tpl_${r1.contributionId}`) as { c: number };
      assert.equal(leakedCatalog.c, 0);

      // Reset status back to SUBMITTED to verify clean APPROVE + idempotent replay + outbox dedupe
      db.raw
        .prepare("UPDATE template_contributions SET status = 'SUBMITTED' WHERE contribution_id = ?")
        .run(r1.contributionId);

      const approved = await catalog.decideContributionReview(
        reviewer2,
        r1.contributionId,
        { reviewedRevision: 2, decision: "APPROVE", reason: "Verified clean & redistributable" },
        "idem-rev-ok-00000001",
      );
      assert.equal(approved.status, "PUBLISHED");
      assert.ok(approved.publishedCatalogId);
      assert.equal(approved.publishedVersion, "2.0.0");

      // Idempotent replay of same review returns identical result without creating duplicate events/versions
      const approvedReplay = await catalog.decideContributionReview(
        reviewer2,
        r1.contributionId,
        { reviewedRevision: 2, decision: "APPROVE", reason: "Verified clean & redistributable" },
        "idem-rev-ok-00000001",
      );
      assert.deepEqual(approvedReplay, approved);

      // Outbox publish event exists exactly ONCE and enforces lease fencing
      const events = await catalog.listContributionEvents(r1.contributionId);
      const pubEvents = events.filter((e) => e.eventKind === "CATALOG_PUBLISHED");
      assert.equal(pubEvents.length, 1);
      const leased = await catalog.leaseContributionEvent(pubEvents[0]!.eventId, "worker_1", 60);
      assert.equal(leased, true);
      assert.equal(await catalog.leaseContributionEvent(pubEvents[0]!.eventId, "worker_2", 60), false);
      assert.equal(await catalog.markContributionEventSent(pubEvents[0]!.eventId, "worker_2"), false);
      assert.equal(await catalog.markContributionEventSent(pubEvents[0]!.eventId, "worker_1"), true);

      // Clean Org B anonymously downloads the newly published template with attribution & license (EX-12)
      const dl = await catalog.downloadCatalogTemplate(approved.publishedCatalogId!, approved.publishedVersion!);
      assert.equal(dl.license.spdxId, "Apache-2.0");
      assert.equal(dl.license.officialIntakeAuthorized, false);
      assert.equal(dl.definition?.slug, "onboarding");

      // EX-05: Manifest delta sync cursor works while fresh, and returns 410 CURSOR_EXPIRED after expiry
      const m1 = await catalog.getCatalogManifest();
      const deltaOk = await catalog.getCatalogManifest({ cursor: m1.manifest.nextCursor });
      assert.equal(deltaOk.manifest.packageKind, "delta_pack");
      advanceClock(90_000); // expire release cursor window (86400s)
      await assert.rejects(() => catalog.getCatalogManifest({ cursor: m1.manifest.nextCursor }), {
        code: "CURSOR_EXPIRED",
        status: 410,
      });

      // Rejected and withdrawn contributions NEVER enter public catalog
      const c2 = await catalog.createContribution(author, payload, "idem-ctb-withdraw-01");
      const withdrawn = await catalog.withdrawContribution(
        author,
        c2.contributionId,
        { expectedRevision: 1, reason: "Cancel" },
        "idem-wd-000000000001",
      );
      assert.equal(withdrawn.status, "WITHDRAWN");
      await assert.rejects(() => catalog.getCatalogItem(`tpl_${c2.contributionId}`), { code: "NOT_FOUND" });
    } finally {
      db.close();
    }
  });

  it("TH-004: simulation session persistence is physically isolated with zero formal case/submission/outbox side effects", async () => {
    const { db, catalog } = setupPlatform();
    try {
      await catalog.upsertSimulationScenario({
        scenarioId: "us-ds160",
        boundaryKind: "simulation_practice",
        title: { "zh-CN": "美国 DS-160 演练", en: "DS-160 Practice" },
        jurisdiction: "US",
        category: "visa",
        publicAffairsPracticeOnly: true,
        definition: SAMPLE_ONBOARDING_DEF,
        syntheticMaterials: [],
        typicalErrorPayload: {},
        expectedErrorCodes: ["REQUIRED"],
        correctedPayload: { fullName: "Alex Synthetic" },
        completionCriteria: ["no_blocking_issues"],
      });

      const sess = await catalog.createSimulationSession({
        scenarioId: "us-ds160",
        actorId: "u_emp_a",
        tenantId: "t_org_a",
        mode: "dual_agent",
        locale: "zh-CN",
      });
      assert.equal(sess.boundaryKind, "simulation_practice");

      const updated = await catalog.updateSimulationSession({
        sessionId: sess.sessionId,
        actorId: "u_emp_a",
        status: "COMPLETED",
        syntheticValues: { fullName: "Alex Synthetic" },
        lastIssues: [],
      });
      assert.equal(updated.turnCount, 1);
      assert.equal(updated.status, "COMPLETED");

      const cleared = await catalog.clearSimulationSession(sess.sessionId, "u_emp_a");
      assert.equal(cleared.status, "CLEARED");
      assert.deepEqual(cleared.syntheticValues, {});

      // Verify zero writes to formal tables
      for (const table of ["cases", "submissions", "uploads", "confirmations", "outbox", "audit_events"]) {
        const cnt = db.raw.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number };
        assert.equal(cnt.c, 0, `Simulation must not write to formal table ${table}`);
      }
    } finally {
      db.close();
    }
  });
});
