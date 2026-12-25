/**
 * Reproducible G03 scale & index performance benchmark runner.
 * Run with:
 *   node packages/adapters/d1/test/catalog-perf-runner.ts [20000|50000]
 *
 * Dynamically generates N synthetic multi-country/multi-category/multi-year catalog records,
 * measures import & promotion throughput, and compares BEFORE-index (full table scan baseline)
 * vs AFTER-index (0007 composite + B-tree inverted index + keyset cursor) P50/P95 latency
 * and SQLite EXPLAIN QUERY PLAN scan behavior.
 */
import { resolve } from "node:path";
import { SqliteD1Database, applyMigrations } from "../src/sqlite-d1.ts";
import {
  D1CatalogImporter,
  D1CatalogRepository,
  generateSyntheticCatalogJsonl,
} from "../src/index.ts";

const MIGRATIONS_DIR = resolve(import.meta.dirname, "../../../../migrations/d1");

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number((sorted[idx] ?? 0).toFixed(3));
}

async function timeRuns(iterations: number, fn: () => Promise<unknown> | unknown): Promise<{
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}> {
  const samples: number[] = [];
  for (let i = 0; i < iterations; i += 1) {
    const t0 = performance.now();
    await fn();
    samples.push(performance.now() - t0);
  }
  return {
    p50Ms: percentile(samples, 50),
    p95Ms: percentile(samples, 95),
    maxMs: Number(Math.max(...samples).toFixed(3)),
  };
}

function explainPlan(db: SqliteD1Database, sql: string, params: unknown[] = []): string[] {
  const rows = db.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as string[])) as Array<{
    detail: string;
  }>;
  return rows.map((r) => r.detail);
}

async function runBenchmark(recordCount: number) {
  const db = new SqliteD1Database(":memory:");
  try {
    applyMigrations(db, MIGRATIONS_DIR);
    const importer = new D1CatalogImporter(db);
    const catalog = new D1CatalogRepository(db);

    const genStart = performance.now();
    const lines = Array.from(
      generateSyntheticCatalogJsonl({
        totalCount: recordCount,
        includeGolden: true,
        badLines: 9,
      }),
    );
    const genMs = Number((performance.now() - genStart).toFixed(1));

    const impStart = performance.now();
    const batch = await importer.importJsonl(lines, {
      sourceOrigin: "perf_bench",
      sourceRevision: `bench-${recordCount}`,
      batchSize: 500,
    });
    const impMs = Number((performance.now() - impStart).toFixed(1));

    const idemStart = performance.now();
    const repeat = await importer.importJsonl(lines, {
      sourceOrigin: "perf_bench",
      sourceRevision: `bench-${recordCount}`,
      batchSize: 500,
    });
    const idemMs = Number((performance.now() - idemStart).toFixed(1));

    const promStart = performance.now();
    const prom = await importer.promoteBatchToCatalog(batch.importBatchId, {
      reviewerId: "bench_mod",
      chunkSize: 200,
    });
    const promMs = Number((performance.now() - promStart).toFixed(1));

    const termsCount = (
      db.raw.prepare("SELECT COUNT(*) AS c FROM catalog_search_terms").get() as { c: number }
    ).c;

    // --- AFTER INDEX (0007 indexed search & keyset pagination) ---
    const afterCodeSearch = await timeRuns(25, () => catalog.searchCatalog({ q: "DS160", limit: 20 }));
    const afterCjkSearch = await timeRuns(25, () => catalog.searchCatalog({ q: "美国签证", limit: 20 }));
    const afterFilterBrowse = await timeRuns(25, () =>
      catalog.searchCatalog({ country: "US", category: "tax", limit: 20 }),
    );

    // Deep keyset cursor pagination (walk 15 pages x 20 rows = depth 300)
    let cursor: string | undefined;
    const pageTimes: number[] = [];
    for (let p = 0; p < 15; p += 1) {
      const t0 = performance.now();
      const res = await catalog.searchCatalog({ country: "US", limit: 20, cursor });
      pageTimes.push(performance.now() - t0);
      cursor = res.nextCursor;
      if (!cursor) break;
    }
    const afterKeysetCursor = {
      p50Ms: percentile(pageTimes, 50),
      p95Ms: percentile(pageTimes, 95),
      maxMs: Number(Math.max(...pageTimes).toFixed(3)),
    };

    const planCodeIndexed = explainPlan(
      db,
      `SELECT resource_id FROM catalog_resources WHERE is_public_published = 1 AND code_norm = ?`,
      ["ds160"],
    );
    const planTermsIndexed = explainPlan(
      db,
      `SELECT resource_id, MAX(weight) FROM catalog_search_terms WHERE term_norm IN (?, ?) GROUP BY resource_id`,
      ["美国", "签证"],
    );
    const planBrowseIndexed = explainPlan(
      db,
      `SELECT resource_id FROM v_public_catalog_resources
       WHERE is_historical = 0 AND review_status = 'verified' AND country = ? AND category = ?
       ORDER BY is_historical ASC, applicable_year DESC, updated_at DESC, resource_id ASC LIMIT 21`,
      ["US", "tax"],
    );

    // --- BEFORE INDEX (drop secondary catalog_resources indexes & run naive LIKE / OFFSET scans) ---
    const secondaryIndexes = [
      "idx_catalog_resources_pub_browse",
      "idx_catalog_resources_pub_code",
      "idx_catalog_resources_pub_country",
      "idx_catalog_resources_pub_category",
      "idx_catalog_resources_pub_lang",
      "idx_catalog_resources_pub_kind",
      "idx_catalog_resources_pub_country_cat",
      "idx_catalog_resources_pub_flags",
      "idx_catalog_resources_pub_publisher",
      "idx_catalog_resources_topic",
    ];
    for (const idx of secondaryIndexes) {
      db.raw.exec(`DROP INDEX IF EXISTS ${idx};`);
    }

    const beforeCodeLikeSql = `
      SELECT r.resource_id FROM catalog_resources AS r
      WHERE r.is_public_published = 1 AND (r.code_norm = ? OR r.title_norm LIKE ?)
      ORDER BY r.is_historical ASC, r.applicable_year DESC, r.updated_at DESC, r.resource_id ASC
      LIMIT 21`;
    const beforeCjkLikeSql = `
      SELECT r.resource_id FROM catalog_resources AS r
      WHERE r.is_public_published = 1 AND (r.title LIKE ? OR r.localized_titles_json LIKE ?)
      ORDER BY r.is_historical ASC, r.applicable_year DESC, r.updated_at DESC, r.resource_id ASC
      LIMIT 21`;
    const beforeFilterSql = `
      SELECT r.resource_id FROM catalog_resources AS r
      WHERE r.is_public_published = 1 AND r.is_historical = 0 AND r.country = ? AND r.category = ?
      ORDER BY r.applicable_year DESC, r.updated_at DESC, r.resource_id ASC
      LIMIT 21`;
    const beforeDeepOffsetSql = `
      SELECT r.resource_id FROM catalog_resources AS r
      WHERE r.is_public_published = 1 AND r.is_historical = 0 AND r.country = ?
      ORDER BY r.applicable_year DESC, r.updated_at DESC, r.resource_id ASC
      LIMIT 20 OFFSET 280`;

    const beforeCodeScan = await timeRuns(25, () =>
      db.raw.prepare(beforeCodeLikeSql).all("ds160", "%ds-160%"),
    );
    const beforeCjkScan = await timeRuns(25, () =>
      db.raw.prepare(beforeCjkLikeSql).all("%美国%签证%", "%美国%签证%"),
    );
    const beforeFilterScan = await timeRuns(25, () =>
      db.raw.prepare(beforeFilterSql).all("US", "tax"),
    );
    const beforeDeepOffset = await timeRuns(25, () =>
      db.raw.prepare(beforeDeepOffsetSql).all("US"),
    );

    const planBeforeCode = explainPlan(db, beforeCodeLikeSql, ["ds160", "%ds-160%"]);
    const planBeforeFilter = explainPlan(db, beforeFilterSql, ["US", "tax"]);

    return {
      recordCount,
      inserted: batch.insertedCount,
      errorsIsolated: batch.errorCount,
      idempotentSkipped: repeat.skippedCount,
      promotedCount: prom.promotedCount,
      searchTermRows: termsCount,
      timingsMs: {
        generate: genMs,
        importQuarantine: impMs,
        idempotentReimport: idemMs,
        auditedPromotion: promMs,
      },
      beforeIndex: {
        codeLikeScan: beforeCodeScan,
        cjkLikeScan: beforeCjkScan,
        countryCategoryFilter: beforeFilterScan,
        deepOffsetPage15: beforeDeepOffset,
        scannedRowsEstimate: recordCount,
        plans: { code: planBeforeCode, filter: planBeforeFilter },
      },
      afterIndex: {
        codeSearchDS160: afterCodeSearch,
        cjkSearchUsVisa: afterCjkSearch,
        countryCategoryFilter: afterFilterBrowse,
        keysetCursor15Pages: afterKeysetCursor,
        plans: {
          code: planCodeIndexed,
          terms: planTermsIndexed,
          browse: planBrowseIndexed,
        },
      },
    };
  } finally {
    db.close();
  }
}

const rawArg = process.argv[2];
const sizes = rawArg ? [Number.parseInt(rawArg, 10)] : [20_000, 50_000];
const results = [];
for (const size of sizes) {
  results.push(await runBenchmark(size));
}
console.log(JSON.stringify(results, null, 2));
