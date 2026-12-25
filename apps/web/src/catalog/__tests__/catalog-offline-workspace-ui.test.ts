import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nProvider as LibI18nProvider } from "../../lib/i18n";
import { AppRouter } from "../../router";
import { I18nProvider, SUPPORTED_LOCALES } from "../../i18n";
import {
  CatalogClient,
  CatalogDetailPage,
  CatalogHomePage,
  ContributionModal,
  G04CatalogMounts,
  GlobalCatalogPage,
  OfflineDownloadsPage,
  UserWorkspacePage,
} from "../index";

describe("G04 Anonymous Downloads, Offline Air-Gap, Contribution Safety & Multi-Locale UI (EX-03, EX-04, EX-08, EX-16, TH-012)", () => {
  it("EX-03: allows anonymous blank downloads (single, region, category, full) including self-authored evidenced template while rejecting index-only entries", () => {
    const client = new CatalogClient({ persist: false });

    const single = client.downloadSingleTemplate("onboarding");
    expect(single.formatVersion).toBe("a2aform.package.v1");
    expect(single.templates).toHaveLength(1);
    expect(single.signature.startsWith("ed25519:")).toBe(true);

    // Self-authored evidenced template is downloadable
    const evidenced = client.downloadSingleTemplate("community-medical-intake");
    expect(evidenced.templates[0]!.id).toBe("community-medical-intake");
    expect(evidenced.templates[0]!.license.officialIntakeAuthorized).toBe(false);

    // Full pack, region pack, category pack all exclude index-only entries
    const full = client.exportOfflinePack("full_catalog");
    const fullIds = full.templates.map((t) => t.id);
    expect(fullIds).toContain("onboarding");
    expect(fullIds).toContain("community-medical-intake");
    expect(fullIds).not.toContain("us-w4");
    expect(fullIds).not.toContain("us-ds160-guide");
    expect(fullIds).not.toContain("us-1040-2023");

    const hrPack = client.exportOfflinePack("category_pack", { category: "hr" });
    expect(hrPack.templates.every((t) => t.category === "hr")).toBe(true);

    // Index-only entries MUST throw LICENSE_RESTRICTED on download attempt
    expect(() => client.downloadSingleTemplate("us-w4")).toThrow(/index-only/i);
    expect(() => client.downloadSingleTemplate("us-ds160-guide")).toThrow(/index-only/i);
  });

  it("EX-04, EX-05, EX-06, EX-07: offline mode makes ZERO outbound fetch calls, rejects corrupt bundles with rollback, and upgrades local fork without losing edits", async () => {
    let fetchCalls = 0;
    const trackingFetch: typeof fetch = async () => {
      fetchCalls += 1;
      throw new Error("Should never make outbound fetch in offline mode");
    };

    const client = new CatalogClient({
      fetchImpl: trackingFetch,
      initialMode: "offline",
      persist: false,
    });

    // Offline browsing & detail make ZERO fetch calls
    const res = await client.searchCatalog(
      {
        q: "入职",
        country: "",
        category: "",
        lang: "",
        year: "",
        kind: "",
        reviewStatus: "",
        downloadable: false,
        simulatable: false,
        includeHistorical: false,
        pageSize: 10,
        cursor: 0,
      },
      "zh-CN",
    );
    expect(fetchCalls).toBe(0);
    expect(res.dataSource).toBe("offline_local");
    expect(res.items.some((i) => i.id === "onboarding")).toBe(true);

    const detail = await client.getItemDetail("onboarding");
    expect(fetchCalls).toBe(0);
    expect(detail.item?.id).toBe("onboarding");

    // Offline bundle roundtrip (export -> import)
    const beforeInstalled = client.getSnapshot().installedTemplates;
    const validBundle = client.exportOfflinePack("single_template", { templateId: "supplier" });
    const importOk = client.importOfflinePack(JSON.stringify(validBundle));
    expect(importOk.ok).toBe(true);
    expect(client.getSnapshot().installedTemplates.some((t) => t.templateId === "supplier")).toBe(true);

    // Corrupt / tampered / unsafe bundles are rejected and roll back cleanly!
    const installedCountAfterValid = client.getSnapshot().installedTemplates.length;
    const corruptDigest = client.importOfflinePack(
      JSON.stringify({ ...validBundle, contentDigest: "sha256:corrupt" }),
    );
    expect(corruptDigest.ok).toBe(false);

    const unsafeScript = client.importOfflinePack(
      JSON.stringify({ ...validBundle, publisher: "<script>alert(1)</script>" }),
    );
    expect(unsafeScript.ok).toBe(false);
    expect(client.getSnapshot().installedTemplates).toHaveLength(installedCountAfterValid);
    expect(beforeInstalled.length).toBeGreaterThanOrEqual(2);

    // EX-07: selective upgrade updates base to v1.1.0 while keeping local fork modifications intact
    const onboardLocal = client
      .getSnapshot()
      .installedTemplates.find((t) => t.templateId === "onboarding")!;
    const diff = client.getUpstreamDiff(onboardLocal.localId);
    expect(diff?.fromVersion).toBe("1.0.0");
    expect(diff?.toVersion).toBe("1.1.0");

    const upgraded = client.applySelectiveUpgrade(onboardLocal.localId)!;
    expect(upgraded.installedVersion).toBe("1.1.0");
    expect(upgraded.localModifiedKeys).toEqual(onboardLocal.localModifiedKeys);
    const pickupField = upgraded.localDefinition.fields.find((f) => f.key === "pickupMethod");
    expect(pickupField?.defaultValue).toBe("onsite");
    expect(upgraded.localDefinition.fields.some((f) => f.key === "emergencyContact")).toBe(true);
    expect(fetchCalls).toBe(0);
  });

  it("EX-08: contribution outbound preview strips private keys, requires confirmation, and blocks offline submission", async () => {
    const client = new CatalogClient({ persist: false, initialMode: "offline" });
    const preview = client.buildOutboundPreview({
      kind: "source_url",
      title: "Sample Official Tax Index",
      purpose: "Public link submission",
      jurisdiction: "US",
      language: "en",
      category: "tax",
      sourceUrl: "https://www.irs.gov/forms-pubs",
      license: {
        reusePolicy: "index_only",
        indexAllowed: true,
        redistributeOriginalAllowed: false,
        templateReuseAllowed: false,
        derivativeAllowed: false,
        translationAllowed: false,
        officialIntakeAuthorized: false,
      },
    });
    expect(preview.containsPersonalData).toBe(false);
    expect(preview.publicFields.license.officialIntakeAuthorized).toBe(false);
    expect(preview.strippedPrivateKeys).toContain("accessToken");
    expect(preview.strippedPrivateKeys).toContain("caseId");
    expect(preview.strippedPrivateKeys).toContain("tenantSecret");

    await expect(
      client.submitContribution({
        ...preview.publicFields,
        kind: "source_url",
        confirmedOutbound: true,
      }),
    ).rejects.toThrow(/offline/i);
  });

  it("EX-16 & TH-012: exports all G04CatalogMounts and renders all 6 pages cleanly across zh-CN, en, ja, es with separated Case vs Contribution statuses", () => {
    expect(G04CatalogMounts.HomePage).toBeDefined();
    expect(G04CatalogMounts.CatalogPage).toBeDefined();
    expect(G04CatalogMounts.CatalogItemPage).toBeDefined();
    expect(G04CatalogMounts.SimulatePage).toBeDefined();
    expect(G04CatalogMounts.WorkspacePage).toBeDefined();
    expect(G04CatalogMounts.DownloadsPage).toBeDefined();

    const client = new CatalogClient({ persist: false });

    for (const loc of SUPPORTED_LOCALES) {
      const homeHtml = renderToStaticMarkup(
        React.createElement(I18nProvider, {
          initialLocale: loc,
          children: React.createElement(CatalogHomePage, { client }),
        }),
      );
      expect(homeHtml).toContain("g04-home-page");
      expect(homeHtml).toContain("home-open-relocation");
      expect(homeHtml).toContain("home-sim-asset-interest-disclosure");
      expect(homeHtml).not.toContain("{");

      const catalogHtml = renderToStaticMarkup(
        React.createElement(I18nProvider, {
          initialLocale: loc,
          children: React.createElement(GlobalCatalogPage, {
            client,
            initialFilter: { q: "DS160" },
          }),
        }),
      );
      expect(catalogHtml).toContain("topic-group-ds-160");
      expect(catalogHtml).toContain("catalog-card-us-ds160");
      expect(catalogHtml).toContain("catalog-card-us-ds160-guide");
      expect(catalogHtml).not.toContain("{");

      const detailHtml = renderToStaticMarkup(
        React.createElement(I18nProvider, {
          initialLocale: loc,
          children: React.createElement(CatalogDetailPage, {
            resourceId: "onboarding",
            client,
          }),
        }),
      );
      expect(detailHtml).toContain("g04-detail-onboarding");
      expect(detailHtml).toContain("action-download-onboarding");
      expect(detailHtml).not.toContain("{");

      const wsContribHtml = renderToStaticMarkup(
        React.createElement(I18nProvider, {
          initialLocale: loc,
          children: React.createElement(UserWorkspacePage, {
            section: "contributions",
            client,
          }),
        }),
      );
      expect(wsContribHtml).toContain("ws-contributions-list");
      expect(wsContribHtml).toContain('data-testid="contribution-status"');
      expect(wsContribHtml).toContain("a2a-badge-contrib");
      expect(wsContribHtml).not.toContain("{");

      const dlHtml = renderToStaticMarkup(
        React.createElement(I18nProvider, {
          initialLocale: loc,
          children: React.createElement(OfflineDownloadsPage, { client }),
        }),
      );
      expect(dlHtml).toContain("g04-downloads-page");
      expect(dlHtml).toContain("download-full-pack-btn");
      expect(dlHtml).toContain("dl-blocked-us-w4");
      expect(dlHtml).not.toContain("{");

      const contribModalHtml = renderToStaticMarkup(
        React.createElement(I18nProvider, {
          initialLocale: loc,
          children: React.createElement(ContributionModal, {
            open: true,
            client,
            onClose: () => {},
          }),
        }),
      );
      expect(contribModalHtml).toContain('role="dialog"');
      expect(contribModalHtml).toContain('aria-modal="true"');
      expect(contribModalHtml).not.toContain("{");
    }
  });

  it("CatalogI18nBridge works seamlessly when mounted inside AppRouter + lib/i18n.tsx", () => {
    // Provide minimal window shim for AppRouter SSR check
    const origWindow = globalThis.window;
    const origDocument = globalThis.document;
    Object.defineProperty(globalThis, "window", {
      value: {
        location: { pathname: "/", search: "", origin: "https://forms.example.org", protocol: "https:" },
        localStorage: { getItem: () => null, setItem: () => {} },
        addEventListener: () => {},
        removeEventListener: () => {},
        history: { pushState: () => {}, replaceState: () => {} },
        dispatchEvent: () => true,
      },
      configurable: true,
    });
    Object.defineProperty(globalThis, "document", {
      value: { cookie: "", documentElement: { lang: "zh-CN" } },
      configurable: true,
    });

    try {
      const html = renderToStaticMarkup(
        React.createElement(LibI18nProvider, {
          children: React.createElement(AppRouter, { mounts: G04CatalogMounts }),
        }),
      );
      expect(html).toContain("g04-home-page");
      expect(html).toContain("a2a-wide-page");
      expect(html).toContain("home-search-input");

      // Switching to /catalog?lang=ja changes UI locale WITHOUT filtering original form language
      (window.location as { pathname: string; search: string }).pathname = "/catalog";
      (window.location as { pathname: string; search: string }).search = "?lang=ja";
      const catalogJaHtml = renderToStaticMarkup(
        React.createElement(LibI18nProvider, {
          children: React.createElement(AppRouter, { mounts: G04CatalogMounts }),
        }),
      );
      expect(catalogJaHtml).toContain("g04-catalog-page");
      expect(catalogJaHtml).toContain("catalog-card-us-ds160");
      expect(catalogJaHtml).toContain("catalog-card-onboarding");
    } finally {
      Object.defineProperty(globalThis, "window", { value: origWindow, configurable: true });
      Object.defineProperty(globalThis, "document", { value: origDocument, configurable: true });
    }
  });
});
