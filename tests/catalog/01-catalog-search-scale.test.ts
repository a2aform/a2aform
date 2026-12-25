/**
 * G08 Catalog Search, Quarantine Import & 20,000+ Scale Test Suite
 * Covers: EX-01, EX-02, TH-001 (contract/harness mock layer; switches to live HTTP when A2AFORM_LIVE_URL is set).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createThreeInstanceTopology,
  type QuarantinedSeedRow,
} from "./harness/index.ts";

describe("EX-01 / EX-02 / TH-001: Global catalog import isolation, search normalization, and 20,000+ scale", () => {
  it("EX-01: seed import goes ONLY to quarantine, is idempotent, and blocks bad/unlicensed/unreviewed rows", async () => {
    const { catalog } = await createThreeInstanceTopology({ syntheticCatalogCount: 20_000 });
    const seedBatch: QuarantinedSeedRow[] = [
      {
        rawId: "raw-us-i9-001",
        country: "US",
        title: "Form I-9 Employment Eligibility Verification",
        code: "I-9",
        category: "hr",
        kind: "file_entry",
        lang: "en",
        applicableYear: 2026,
        sourceUrl: "https://www.uscis.gov/i-9",
        sourceOrigin: "uscis.gov",
        reviewStatus: "unreviewed",
        licenseGranted: false,
      },
      {
        rawId: "raw-unreviewed-claim-verified",
        country: "CN",
        title: "Raw Scrape Claiming Verified",
        code: "RAW-999",
        category: "tax",
        kind: "form_page",
        lang: "zh-CN",
        applicableYear: 2026,
        sourceUrl: "https://example.gov.test/raw-999",
        sourceOrigin: "example.gov.test",
        reviewStatus: "verified", // Must be downgraded to pending in quarantine
        licenseGranted: false,
      },
      {
        rawId: "",
        country: "US",
        title: "Malformed Row Without ID",
        category: "visa",
        kind: "form_page",
        lang: "en",
        sourceOrigin: "broken.test",
        reviewStatus: "unreviewed",
        licenseGranted: false,
        malformed: true,
      },
    ];

    const first = catalog.index.importSeedBatchToQuarantine(seedBatch);
    assert.equal(first.imported, 2);
    assert.equal(first.deduplicated, 0);
    assert.equal(first.rejectedMalformed, 1);
    assert.equal(first.publicCountAfter, first.publicCountBefore, "quarantine import must NEVER leak into public index");

    // Re-importing same batch is strictly idempotent
    const second = catalog.index.importSeedBatchToQuarantine(seedBatch);
    assert.equal(second.imported, 0);
    assert.equal(second.deduplicated, 2);
    assert.equal(second.quarantineTotal, first.quarantineTotal);
    assert.equal(second.publicCountAfter, first.publicCountBefore);

    // Raw row claiming verified is forced to non-public pending status
    assert.equal(catalog.index.getQuarantinedRow("raw-unreviewed-claim-verified")?.reviewStatus, "pending");

    // Quarantined & unreviewed items are completely invisible in search and non-downloadable
    const searchRaw = catalog.searchCatalog({ q: "RAW-999" });
    assert.equal(searchRaw.items.length, 0);
    await assert.rejects(
      () => catalog.downloadTemplate("raw-us-i9-001", "1.0.0"),
      (err: unknown) => (err as { code?: string }).code === "NOT_FOUND",
    );
  });

  it("EX-02 / TH-001: anonymous search normalizes DS160/DS-160 and W4/W-4, keeps form_page vs guide distinct, and hides historical from current recommendations", async () => {
    const { catalog, roles } = await createThreeInstanceTopology({ syntheticCatalogCount: 20_000 });
    assert.equal(roles.anonymousVisitor.authenticated, false);

    // DS160 vs DS-160 vs full-width ＤＳ－１６０ all hit the same DS-160 topic
    const qCompact = catalog.searchCatalog({ q: "DS160" });
    const qHyphen = catalog.searchCatalog({ q: "DS-160" });
    const qFullWidth = catalog.searchCatalog({ q: "ＤＳ－１６０" });

    assert.deepEqual(
      qCompact.items.map((i) => i.id),
      qHyphen.items.map((i) => i.id),
    );
    assert.deepEqual(
      qCompact.items.map((i) => i.id),
      qFullWidth.items.map((i) => i.id),
    );

    // Form page vs Guide MUST stay distinct resources (never merged)
    const kinds = qCompact.items.map((i) => i.kind);
    assert.ok(kinds.includes("form_page"), "DS-160 form_page must exist");
    assert.ok(kinds.includes("guide"), "DS-160 guide must exist separately");
    assert.notEqual(
      qCompact.items.find((i) => i.kind === "form_page")?.id,
      qCompact.items.find((i) => i.kind === "guide")?.id,
    );

    // W4 vs W-4 normalization and historical version filtering
    const w4Default = catalog.searchCatalog({ q: "W4", country: "US" });
    const w4Hyphen = catalog.searchCatalog({ q: "W-4", country: "US" });
    assert.deepEqual(
      w4Default.items.map((i) => i.id),
      w4Hyphen.items.map((i) => i.id),
    );
    assert.ok(w4Default.items.some((i) => i.id === "us-w4-2026"));
    assert.ok(
      w4Default.items.every((i) => i.reviewStatus !== "historical"),
      "historical expired forms must not be recommended as current by default",
    );

    // Explicitly querying year=2021 surfaces historical W-4 clearly tagged as historical
    const w4Hist = catalog.searchCatalog({ q: "W-4", country: "US", year: 2021 });
    assert.equal(w4Hist.items.length, 1);
    assert.equal(w4Hist.items[0]?.id, "us-w4-2021-historical");
    assert.equal(w4Hist.items[0]?.reviewStatus, "historical");

    // Switching country filter never mixes other jurisdictions
    const cnOnly = catalog.searchCatalog({ country: "CN", limit: 25 });
    assert.ok(cnOnly.items.length > 0);
    assert.ok(cnOnly.items.every((i) => i.country === "CN"));

    // Index-only entries expose sourceUrl ONLY and refuse download API with 403 LICENSE_RESTRICTED
    const formPage = catalog.getCatalogItem("us-ds160-form");
    assert.deepEqual(formPage.allowedActions, ["view_source"]);
    assert.ok(formPage.sourceUrl?.startsWith("https://"));
    await assert.rejects(
      () => catalog.downloadTemplate("us-ds160-form", formPage.version),
      (err: unknown) => (err as { code?: string; status?: number }).code === "LICENSE_RESTRICTED" && (err as { status?: number }).status === 403,
    );
  });

  it("EX-02 / scale: 20,000+ synthetic records paginate stably via cursor + ETag/304 without full-corpus materialization", async () => {
    const { catalog } = await createThreeInstanceTopology({ syntheticCatalogCount: 20_000 });
    assert.ok(catalog.index.totalPublicCount >= 20_000);

    const seenIds = new Set<string>();
    let cursor: string | undefined;
    let firstEtag = "";
    const pagesToWalk = 10;

    for (let p = 0; p < pagesToWalk; p++) {
      const res = catalog.searchCatalog({ country: "US", limit: 25, cursor });
      if (p === 0) firstEtag = res.etag;
      assert.equal(res.items.length, 25, `page ${p} should return exact limit=25`);
      // Streaming check: early pages scan far fewer than all 20,000 records!
      assert.ok(
        res.scannedCount < 1000,
        `page ${p} scanned ${res.scannedCount} items; must not materialize all 20,000 records per page`,
      );
      for (const item of res.items) {
        assert.equal(item.country, "US");
        assert.ok(!seenIds.has(item.id), `duplicate id ${item.id} across cursor pages`);
        seenIds.add(item.id);
      }
      assert.ok(res.nextCursor, `page ${p} should produce nextCursor`);
      cursor = res.nextCursor;
    }
    assert.equal(seenIds.size, pagesToWalk * 25);

    // ETag / 304 check
    const notMod = catalog.searchCatalog({ country: "US", limit: 25, ifNoneMatch: firstEtag });
    assert.equal(notMod.notModified, true);
    assert.equal(notMod.items.length, 0);

    // Revoked resource disappears from search & cannot be downloaded
    catalog.revokePublishedResource("onboarding", "1.0.0", "Revocation visibility test", true);
    const afterRevoke = catalog.searchCatalog({ q: "HR-ONBOARD-01" });
    assert.equal(afterRevoke.items.length, 0);
    await assert.rejects(
      () => catalog.downloadTemplate("onboarding", "1.0.0"),
      (err: unknown) => (err as { code?: string; status?: number }).code === "RESOURCE_REVOKED" && (err as { status?: number }).status === 410,
    );
  });
});
