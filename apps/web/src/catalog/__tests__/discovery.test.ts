import { describe, expect, it } from "vitest";
import { catalogPath, parseCatalogSearch } from "../catalogLocation";
import { formatMessage, SUPPORTED_LOCALES } from "../../i18n";
import { DEFAULT_CATALOG_FILTER } from "../types";
import { searchAndFilterCatalog } from "../search";
import { SYNTHETIC_CATALOG_ITEMS } from "../seed-data";

describe("G04 discovery (TH-001, EX-02)", () => {
  it.each(SUPPORTED_LOCALES)("resolves localized quick searches in %s", (locale) => {
    const entries = { onboarding: "onboarding", loan: "cn-civil-loan", disclosure: "asset-interest-disclosure" };
    for (const [key, id] of Object.entries(entries)) {
      const q = formatMessage(locale, "catalog.home." + key);
      const result = searchAndFilterCatalog(SYNTHETIC_CATALOG_ITEMS, { ...DEFAULT_CATALOG_FILTER, q }, locale);
      expect(result.pageItems.map((item) => item.id), q).toContain(id);
    }
  });

  it("restores an out-of-range page to the full last page, without repeating results", () => {
    const result = searchAndFilterCatalog(SYNTHETIC_CATALOG_ITEMS, {
      ...DEFAULT_CATALOG_FILTER, cursor: 999, pageSize: 8,
    }, "en");
    expect(result.cursor % 8).toBe(0);
    expect(result.pageItems).toEqual(result.allMatched.slice(Math.floor((result.total - 1) / 8) * 8));
    expect(result.nextCursor).toBeNull();
  });
});

describe("Catalog links and language (AF-004, EX-16)", () => {
  it("keeps all filters and list pagination independent of the interface locale", () => {
    const filter = {
      ...DEFAULT_CATALOG_FILTER, q: "DS-160 & visa", lang: "en", country: "US",
      category: "visa", year: "2026", kind: "simulation", reviewStatus: "verified",
      downloadable: true, simulatable: true, includeHistorical: true, cursor: 8,
    } as const;
    const link = new URL(catalogPath(filter, "list"), "https://forms.example.org");
    expect(link.searchParams.has("lang")).toBe(false);
    link.searchParams.set("lang", "ja");
    expect(parseCatalogSearch(link.search)).toEqual({ filter, view: "list" });
    expect(catalogPath(DEFAULT_CATALOG_FILTER, "grid")).toBe("/catalog");
  });

  it("remembers an explicit filter panel choice and leaves new visits responsive", () => {
    for (const panel of [false, true, undefined]) {
      const path = catalogPath(DEFAULT_CATALOG_FILTER, "grid", panel);
      expect(parseCatalogSearch(new URL(path, "https://forms.example.org").search).panel).toBe(panel);
    }
    expect(parseCatalogSearch("?panel=unknown").panel).toBeUndefined();
  });

  it("discards invalid page and view parameters", () => {
    expect(parseCatalogSearch("?cursor=-4&view=wide&lang=es&kind=unknown")).toEqual({
      filter: DEFAULT_CATALOG_FILTER, view: "grid",
    });
  });
});
