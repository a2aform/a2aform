import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { SqliteD1Database, applyMigrations } from "../src/sqlite-d1.ts";
import {
  D1CatalogImporter,
  D1CatalogRepository,
  generateSyntheticCatalogJsonl,
} from "../src/index.ts";

const MIGRATIONS_DIR = resolve(import.meta.dirname, "../../../../migrations/d1");

describe("G03 Scale Verification — 20,000+ Synthetic Catalog Records", () => {
  it("imports 20,000 synthetic records idempotently into quarantine, verifies zero leak, projects, and executes indexed search, cursor pagination & ETag/304", async () => {
    const RECORD_COUNT = 20_000;
    const db = new SqliteD1Database(":memory:");
    try {
      applyMigrations(db, MIGRATIONS_DIR);
      const importer = new D1CatalogImporter(db);
      const catalog = new D1CatalogRepository(db);

      const lines = Array.from(
        generateSyntheticCatalogJsonl({
          totalCount: RECORD_COUNT,
          includeGolden: true,
          badLines: 6,
        }),
      );

      // 1. First import of 20,000 valid + 6 bad lines into quarantine
      const batch1 = await importer.importJsonl(lines, {
        sourceOrigin: "synthetic_scale",
        sourceRevision: "scale-20k-v1",
        batchSize: 400,
      });
      assert.equal(batch1.status, "COMPLETED");
      assert.equal(batch1.insertedCount, RECORD_COUNT);
      assert.equal(batch1.errorCount, 6);

      // Zero public leak while in quarantine!
      assert.equal((await catalog.searchCatalog({ q: "DS160" })).items.length, 0);
      assert.equal((await catalog.searchCatalog({ limit: 20 })).items.length, 0);

      // 2. Repeat import is 100% idempotent (total count remains exactly 20,000)
      const batch2 = await importer.importJsonl(lines, {
        sourceOrigin: "synthetic_scale",
        sourceRevision: "scale-20k-v1",
        batchSize: 400,
      });
      assert.equal(batch2.insertedCount, 0);
      assert.equal(batch2.updatedCount, 0);
      assert.equal(batch2.skippedCount, RECORD_COUNT);
      const candCount = db.raw.prepare("SELECT COUNT(*) AS c FROM catalog_candidates").get() as { c: number };
      assert.equal(candCount.c, RECORD_COUNT);

      // 3. Audited batch promotion of all 20,000 records
      const promoted = await importer.promoteBatchToCatalog(batch1.importBatchId, {
        reviewerId: "mod_scale_verifier",
        chunkSize: 200,
      });
      assert.equal(promoted.promotedCount, RECORD_COUNT);

      // 4. Precision verification across 20,000 records: DS160 == DS-160, W4 == W-4, Chinese queries
      const ds1 = await catalog.searchCatalog({ q: "DS160" });
      const ds2 = await catalog.searchCatalog({ q: "DS-160" });
      assert.deepEqual(
        ds1.items.map((i) => i.id),
        ds2.items.map((i) => i.id),
      );
      assert.equal(ds1.items.length, 2);
      assert.ok(ds1.metrics.durationMs < 200, `Expected fast DS160 search, got ${ds1.metrics.durationMs}ms`);

      const w1 = await catalog.searchCatalog({ q: "W4" });
      const w2 = await catalog.searchCatalog({ q: "W-4" });
      assert.deepEqual(w1.items.map((i) => i.id), ["raw-us-w4-2026"]);
      assert.deepEqual(w2.items.map((i) => i.id), ["raw-us-w4-2026"]);

      for (const [q, expectedId] of [
        ["1040", "raw-us-1040-2026"],
        ["美国签证", "raw-us-ds160-form"],
        ["公司入职", "raw-global-onboarding"],
        ["财产申报", "raw-global-asset-disclosure"],
        ["中国法院", "raw-cn-court-loan"],
        ["民间借贷起诉状", "raw-cn-court-loan"],
        ["企业税收申报", "raw-cn-corp-tax"],
      ] as const) {
        const res = await catalog.searchCatalog({ q, limit: 20 });
        assert.ok(
          res.items.some((i) => i.id === expectedId),
          `20k scale search for "${q}" did not include "${expectedId}"`,
        );
      }

      // 5. Multi-page keyset cursor pagination over 20,000 records (10 pages x 50 = 500 unique rows, zero duplicates)
      const seen = new Set<string>();
      let cursor: string | undefined;
      for (let pageIdx = 0; pageIdx < 10; pageIdx += 1) {
        const page = await catalog.searchCatalog({ country: "US", limit: 50, cursor });
        assert.ok(page.items.length > 0);
        for (const item of page.items) {
          assert.equal(item.country, "US");
          assert.ok(!seen.has(item.id), `Duplicate id across keyset pages: ${item.id}`);
          seen.add(item.id);
        }
        assert.ok(page.metrics.durationMs < 200, `Keyset page ${pageIdx} took ${page.metrics.durationMs}ms`);
        cursor = page.nextCursor;
        if (!cursor) break;
      }
      assert.equal(seen.size, 500);

      // 6. ETag / 304 match at 20,000 scale
      const p1 = await catalog.searchCatalog({ country: "CN", category: "tax", limit: 20 });
      const p1Cached = await catalog.searchCatalog({
        country: "CN",
        category: "tax",
        limit: 20,
        ifNoneMatch: p1.etag,
      });
      assert.equal(p1Cached.notModified, true);
    } finally {
      db.close();
    }
  });
});
