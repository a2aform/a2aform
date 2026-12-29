import { describe, expect, it } from "vitest";
import { CatalogClient } from "../client";
import { DEFAULT_CATALOG_FILTER } from "../types";

const base = { id: "remote-index-482", title: "Workshop intake", reviewStatus: "verified" };

function remote(...responses: unknown[]) {
  return new CatalogClient({
    persist: false,
    fetchImpl: async () => Response.json(responses.shift()),
  });
}

describe("remote catalog entries", () => {
  it("does not manufacture a version, dates, audit claims or permissions", async () => {
    const { item } = await remote({ item: base }).getItemDetail(base.id);
    expect(item).toMatchObject({
      reviewStatus: "verified",
      version: "",
      updatedAt: "",
      versionHistory: [],
      purpose: {},
      audience: {},
      license: { reusePolicy: "index_only", translationAllowed: false },
    });
    expect(item?.publisher).toBeUndefined();
    expect(item?.evidenceNote).toBeUndefined();
    expect(item?.checkedAt).toBeUndefined();
  });

  it("only lists public review states and discards a previously published entry on revocation", async () => {
    const invalid = [undefined, "pending", "unreviewed", "rejected", "revoked", "unknown", 1];
    const client = remote(
      { items: [base, ...invalid.map((reviewStatus, i) => ({ ...base, id: base.id + i, reviewStatus }))] },
      { item: { ...base, reviewStatus: "revoked" } },
    );
    const result = await client.searchCatalog({ ...DEFAULT_CATALOG_FILTER, q: base.id }, "en");
    expect(result.items.filter((item) => item.id.startsWith(base.id)).map((item) => item.id)).toEqual([base.id]);
    expect((await client.getItemDetail(base.id)).item).toBeNull();
    expect(client.getAllLocalEntries().some(({ id }) => id === base.id)).toBe(false);
  });

  it("loads the public API's bare detail after a list request and keeps only usable localized guidance", async () => {
    const change = { kind: "FIELD_ADDED", summary: "Added date", path: "date", breaking: false };
    const history = {
      version: "3", date: "2025-06-12", status: "historical", summary: { es: "Anterior" },
    };
    const client = remote({ items: [base] }, {
      ...base,
      lang: "ja",
      reviewStatus: "historical",
      version: "3",
      updatedAt: "2025-08-09T00:00:00.000Z",
      checkedAt: "2025-08-01",
      localizedTitles: { ja: "申込書", en: 12 },
      license: { translationAllowed: true, reusePolicy: "practice_only" },
      purpose: "参加申し込み",
      audience: { "zh-CN": "参加人", ja: false },
      requiredMaterials: [null, { en: "Name badge", ja: 12 }, "  ", [], 0, "参加票"],
      fillingSteps: ["氏名を記入", { "zh-CN": "填写姓名", en: true }, {}, { en: " " }],
      commonMistakes: [{ es: "Falta la fecha" }, false, ["nested"]],
      versionHistory: [{ ...history, changes: [change, 0, {}] }, { version: "4" }, { ...history, status: "new" }, null],
      relatedIds: ["other-index", 12, null],
    });
    await client.searchCatalog(DEFAULT_CATALOG_FILTER, "ja");
    const { item } = await client.getItemDetail(base.id);
    expect(item).toMatchObject({
      reviewStatus: "historical",
      version: "3",
      updatedAt: "2025-08-09T00:00:00.000Z",
      checkedAt: "2025-08-01",
      license: { translationAllowed: true, reusePolicy: "practice_only" },
      versionHistory: [{ ...history, changes: [change] }],
      relatedIds: ["other-index"],
    });
    expect(item?.localizedTitles).toEqual({ ja: "申込書" });
    expect(item?.purpose).toEqual({ ja: "参加申し込み" });
    expect(item?.audience).toEqual({ "zh-CN": "参加人" });
    expect(item?.requiredMaterials).toEqual([{ en: "Name badge" }, { ja: "参加票" }]);
    expect(item?.fillingSteps).toEqual([{ ja: "氏名を記入" }, { "zh-CN": "填写姓名" }]);
    expect(item?.commonMistakes).toEqual([{ es: "Falta la fecha" }]);
  });

  it("discards malformed metadata without treating strings as permission grants", async () => {
    const { item } = await remote({ item: {
      ...base,
      kind: "unrecognized",
      version: 42,
      updatedAt: "undated",
      checkedAt: false,
      license: { translationAllowed: "true", templateReuseAllowed: 1, reusePolicy: "anything" },
      allowedActions: ["ai_assist", "download_blank", "bogus", {}, "official_intake"],
      requiredMaterials: { en: "not a list" },
      sourceUrl: "javascript:void(0)",
      versionHistory: "not a list",
    } }).getItemDetail(base.id);
    expect(item).toMatchObject({
      kind: "form_page",
      version: "",
      updatedAt: "",
      license: { translationAllowed: false, templateReuseAllowed: false, reusePolicy: "index_only" },
      allowedActions: ["ai_assist"],
      requiredMaterials: [],
      versionHistory: [],
    });
    expect(item?.sourceUrl).toBeUndefined();
    expect(item?.checkedAt).toBeUndefined();
  });
});
