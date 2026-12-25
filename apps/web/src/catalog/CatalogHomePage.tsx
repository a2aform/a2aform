import React, { useMemo, useState } from "react";
import {
  getLanguageDisplayName,
  resolveLocalizedText,
  useI18n,
} from "../i18n";
import { Badge, Button, Card } from "../ui";
import { CatalogI18nBridge } from "./CatalogI18nBridge";
import { CatalogNavHeader, navigatePath } from "./CatalogNavHeader";
import { ContributionModal } from "./ContributionModal";
import { AllowedActionButtons, ResourceStatusBadges } from "./ResourceBadges";
import { getSharedCatalogClient, type CatalogClient } from "./client";
import { ALL_SIMULATION_SCENARIOS } from "./scenarios";
import { buildSearchSuggestions } from "./search";
import type { CatalogEntryDetail } from "./types";

export interface CatalogHomePageProps {
  onNavigate?: (to: string) => void;
  client?: CatalogClient;
}

const QUICK_INTENTS: Array<{ query: string; label: Record<"zh-CN" | "en" | "ja" | "es", string> }> = [
  {
    query: "我要办理美国旅游签证",
    label: {
      "zh-CN": "我要办理美国旅游签证 (DS-160)",
      en: "US Tourist Visa (DS-160)",
      ja: "米国観光ビザ (DS-160)",
      es: "Visa de turista EE. UU. (DS-160)",
    },
  },
  {
    query: "员工入职表",
    label: {
      "zh-CN": "员工入职表",
      en: "Employee Onboarding",
      ja: "入社手続きフォーム",
      es: "Incorporación de personal",
    },
  },
  {
    query: "个人所得税 1040",
    label: {
      "zh-CN": "个人所得税 1040",
      en: "Form 1040 Tax Return",
      ja: "米国確定申告 1040",
      es: "Impuestos Form 1040",
    },
  },
  {
    query: "中国法院起诉状",
    label: {
      "zh-CN": "中国法院起诉状 · 民间借贷",
      en: "China Court Civil Complaint",
      ja: "中国民事訴状（貸借）",
      es: "Demanda civil (China)",
    },
  },
  {
    query: "财产申报",
    label: {
      "zh-CN": "财产与利益申报",
      en: "Asset & Interest Disclosure",
      ja: "資産・利益相反申告",
      es: "Declaración patrimonial",
    },
  },
  {
    query: "W-4",
    label: {
      "zh-CN": "IRS Form W-4",
      en: "IRS Form W-4",
      ja: "IRS Form W-4",
      es: "IRS Form W-4",
    },
  },
];

const COUNTRIES = ["US", "CN", "JP", "ES", "GLOBAL"] as const;
const CATEGORIES = [
  "visa",
  "tax",
  "court",
  "disclosure",
  "hr",
  "procurement",
  "finance",
  "education",
  "community",
  "medical",
  "immigration",
] as const;

function CatalogHomePageInner({
  onNavigate,
  client: injectedClient,
}: CatalogHomePageProps): React.ReactElement {
  const { locale, t } = useI18n();
  const client = useMemo(() => injectedClient ?? getSharedCatalogClient(), [injectedClient]);
  const [query, setQuery] = useState("");
  const [contribOpen, setContribOpen] = useState(false);
  const [snapshot, setSnapshot] = useState(() => client.getSnapshot());
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const allItems = useMemo(() => client.getAllLocalEntries(), [client, snapshot.connectionMode, snapshot.installedTemplates]);
  const suggestions = useMemo(
    () => buildSearchSuggestions(allItems, query, locale, 5),
    [allItems, query, locale],
  );

  const featuredTemplates = useMemo(
    () =>
      allItems
        .filter((i) => !i.isDeprecated && i.reviewStatus !== "historical")
        .filter((i) => i.kind === "template" || i.kind === "official_instance")
        .slice(0, 6),
    [allItems],
  );

  const recentUpdated = useMemo(
    () =>
      [...allItems]
        .filter((i) => !i.isDeprecated && i.reviewStatus !== "historical")
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 4),
    [allItems],
  );

  const recentlyUsedItems = useMemo(
    () =>
      snapshot.recentlyViewed
        .map((id) => allItems.find((i) => i.id === id))
        .filter((i): i is CatalogEntryDetail => Boolean(i))
        .slice(0, 4),
    [snapshot.recentlyViewed, allItems],
  );

  const goSearch = (q: string) => {
    const clean = q.trim();
    if (clean) {
      client.addSearchHistory(clean);
      setSnapshot(client.getSnapshot());
    }
    const target = clean ? `/catalog?q=${encodeURIComponent(clean)}` : "/catalog";
    navigatePath(target, onNavigate);
  };

  const handleDownload = (item: CatalogEntryDetail) => {
    try {
      const bundle = client.downloadSingleTemplate(item.id);
      client.importOfflinePack(JSON.stringify(bundle));
      setSnapshot(client.getSnapshot());
      setStatusMsg(t("catalog.detail.downloadedSuccess", { version: item.version }));
    } catch {
      setStatusMsg(t("catalog.detail.downloadBlocked"));
    }
  };

  const handleClone = (item: CatalogEntryDetail) => {
    const local = client.cloneTemplateLocally(item.id);
    setSnapshot(client.getSnapshot());
    setStatusMsg(t("catalog.detail.clonedSuccess", { localId: local.localId }));
  };

  return (
    <div className="a2a-wide-page" data-testid="g04-home-page">
      <CatalogNavHeader
        active="home"
        connectionMode={snapshot.connectionMode}
        mirrorOrigin={snapshot.mirrorOrigin}
        dataSource={snapshot.connectionMode === "offline" ? "offline_local" : "synthetic_fallback"}
        onNavigate={onNavigate}
        onOpenContribute={() => setContribOpen(true)}
      />

      {/* Focused Intent-First Global Search Panel (No marketing fluff or vanity stats) */}
      <section className="a2a-search-panel" aria-labelledby="home-search-heading">
        <div className="a2a-stack" style={{ gap: "8px" }}>
          <h1 id="home-search-heading">{t("catalog.home.heading")}</h1>
          <p style={{ color: "var(--muted)", maxWidth: "70ch" }}>{t("catalog.home.lead")}</p>
        </div>

        <form
          className="a2a-search-bar"
          role="search"
          aria-label={t("catalog.search.label")}
          onSubmit={(e) => {
            e.preventDefault();
            goSearch(query);
          }}
        >
          <input
            type="search"
            data-testid="home-search-input"
            className="a2a-search-input"
            aria-label={t("catalog.search.label")}
            placeholder={t("catalog.home.searchPlaceholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Button type="submit" variant="primary" data-testid="home-search-submit">
            {t("catalog.home.searchAction")}
          </Button>
        </form>

        {suggestions.length > 0 ? (
          <div className="a2a-suggestions-box" role="listbox" aria-label={t("catalog.search.suggestions")}>
            {suggestions.map((sug) => (
              <button
                key={sug.id}
                type="button"
                role="option"
                aria-selected={false}
                className="a2a-suggestion-item"
                onClick={() => navigatePath(`/catalog/${sug.id}`, onNavigate)}
              >
                <span>
                  <strong>{sug.label}</strong>
                  {sug.code ? <span className="a2a-mono a2a-small"> · {sug.code}</span> : null}
                </span>
                <span className="a2a-small">
                  {t(`catalog.country.${sug.country}`)} · {t(`catalog.kind.${sug.kind}`)}
                </span>
              </button>
            ))}
          </div>
        ) : null}

        <div className="a2a-stack" style={{ gap: "8px" }}>
          <span className="a2a-small" style={{ fontWeight: 600 }}>
            {t("catalog.home.quickPrompts")}
          </span>
          <div className="a2a-row" style={{ gap: "8px" }}>
            {QUICK_INTENTS.map((intent) => (
              <button
                key={intent.query}
                type="button"
                className="a2a-chip"
                data-testid={`quick-intent-${intent.query}`}
                onClick={() => goSearch(intent.query)}
              >
                {intent.label[locale]}
              </button>
            ))}
          </div>
        </div>

        <p className="a2a-small">{t("catalog.home.anonymousNotice")}</p>
      </section>

      {statusMsg ? (
        <div role="status" className="a2a-alert a2a-alert-success">
          <div className="a2a-alert-title">{statusMsg}</div>
        </div>
      ) : null}

      {/* Jurisdiction & Category Navigation */}
      <Card
        title={t("catalog.home.browseJurisdictions")}
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => navigatePath("/catalog", onNavigate)}
          >
            {t("catalog.home.viewAllCatalog")}
          </Button>
        }
      >
        <div className="a2a-stack">
          <div className="a2a-row" style={{ gap: "8px" }}>
            {COUNTRIES.map((code) => (
              <button
                key={code}
                type="button"
                className="a2a-chip"
                data-testid={`home-country-${code}`}
                onClick={() => navigatePath(`/catalog?country=${code}`, onNavigate)}
              >
                {t(`catalog.country.${code}`)}
              </button>
            ))}
          </div>
          <div className="a2a-row" style={{ gap: "8px" }}>
            {CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                className="a2a-chip"
                data-testid={`home-category-${cat}`}
                onClick={() => navigatePath(`/catalog?category=${cat}`, onNavigate)}
              >
                {t(`catalog.category.${cat}`)}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {/* Organization Formal Intake (/f/relocation preserved!) + Contribute / Blank Create */}
      <div className="a2a-grid-2">
        <Card
          title={t("catalog.home.orgIntakeTitle")}
          subtitle={t("catalog.home.orgIntakeDesc")}
        >
          <div className="a2a-row">
            <Button
              variant="primary"
              data-testid="home-open-relocation"
              onClick={() => navigatePath("/f/relocation", onNavigate)}
            >
              {t("home.openDemo")}
            </Button>
            <Button
              variant="secondary"
              onClick={() => navigatePath("/workspace", onNavigate)}
            >
              {t("catalog.nav.workspace")}
            </Button>
          </div>
        </Card>

        <Card
          title={t("catalog.home.contributeBoxTitle")}
          subtitle={t("catalog.home.contributeBoxDesc")}
        >
          <div className="a2a-row">
            <Button
              variant="primary"
              data-testid="home-create-blank"
              onClick={() => navigatePath("/builder", onNavigate)}
            >
              {t("catalog.nav.createBlank")}
            </Button>
            <Button
              variant="secondary"
              data-testid="home-open-contribute"
              onClick={() => setContribOpen(true)}
            >
              {t("catalog.nav.contribute")}
            </Button>
            <Button
              variant="ghost"
              onClick={() => navigatePath("/downloads", onNavigate)}
            >
              {t("catalog.nav.downloads")}
            </Button>
          </div>
        </Card>
      </div>

      {/* All 13 Interactive Simulation Scenarios */}
      <Card
        title={t("catalog.home.practiceLabTitle")}
        subtitle={t("catalog.home.practiceLabDesc")}
      >
        <div className="a2a-grid-3">
          {ALL_SIMULATION_SCENARIOS.map((sc) => (
            <article key={sc.scenarioId} className="a2a-resource-card">
              <div className="a2a-stack" style={{ gap: "6px" }}>
                <div className="a2a-resource-meta">
                  <Badge tone={sc.publicAffairsPracticeOnly ? "attention" : "info"}>
                    {sc.publicAffairsPracticeOnly
                      ? t("catalog.badge.practiceOnly")
                      : t("catalog.badge.simulatable")}
                  </Badge>
                  <span className="a2a-small">{t(`catalog.country.${sc.jurisdiction}`)}</span>
                </div>
                <h3>{resolveLocalizedText(sc.title, locale).text}</h3>
                <p className="a2a-small">{t(`catalog.category.${sc.category}`)}</p>
              </div>
              <div className="a2a-row">
                <Button
                  variant="secondary"
                  size="sm"
                  data-testid={`home-sim-${sc.scenarioId}`}
                  onClick={() => navigatePath(`/simulate/${sc.scenarioId}`, onNavigate)}
                >
                  {t("catalog.action.simulate")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => navigatePath(`/catalog/${sc.scenarioId}`, onNavigate)}
                >
                  {t("catalog.action.viewDetail")}
                </Button>
              </div>
            </article>
          ))}
        </div>
      </Card>

      {/* Featured Reusable Templates */}
      <Card
        title={t("catalog.home.popularTitle")}
        actions={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigatePath("/catalog?downloadable=true", onNavigate)}
          >
            {t("catalog.home.viewAllCatalog")}
          </Button>
        }
      >
        <div className="a2a-grid-3">
          {featuredTemplates.map((item) => (
            <article key={item.id} className="a2a-resource-card">
              <div className="a2a-stack" style={{ gap: "8px" }}>
                <ResourceStatusBadges item={item} />
                <h3>{resolveLocalizedText(item.localizedTitles ?? item.title, locale).text}</h3>
                <p className="a2a-small">
                  {item.code ? <span className="a2a-mono">{item.code} · </span> : null}
                  {t(`catalog.country.${item.country}`)} ·{" "}
                  {getLanguageDisplayName(item.lang, locale)} · v{item.version}
                </p>
                <p className="a2a-small">{resolveLocalizedText(item.purpose, locale).text}</p>
              </div>
              <div className="a2a-stack" style={{ gap: "8px" }}>
                <AllowedActionButtons
                  item={item}
                  compact
                  onNavigate={(to) => navigatePath(to, onNavigate)}
                  onDownload={handleDownload}
                  onClone={handleClone}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => navigatePath(`/catalog/${item.id}`, onNavigate)}
                >
                  {t("catalog.action.viewDetail")}
                </Button>
              </div>
            </article>
          ))}
        </div>
      </Card>

      {/* Recently Updated & Recently Used */}
      <div className="a2a-grid-2">
        <Card title={t("catalog.home.recentUpdatedTitle")}>
          <div className="a2a-stack">
            {recentUpdated.map((item) => (
              <div
                key={item.id}
                className="a2a-row-between"
                style={{
                  paddingBottom: "8px",
                  borderBottom: "1px solid var(--line-subtle)",
                }}
              >
                <div className="a2a-stack" style={{ gap: "2px", minWidth: 0 }}>
                  <strong>{resolveLocalizedText(item.localizedTitles ?? item.title, locale).text}</strong>
                  <span className="a2a-small a2a-mono">
                    {item.code ?? item.id} · v{item.version} · {item.sourceOrigin}
                  </span>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => navigatePath(`/catalog/${item.id}`, onNavigate)}
                >
                  {t("catalog.action.viewDetail")}
                </Button>
              </div>
            ))}
          </div>
        </Card>

        <Card title={t("catalog.home.recentUsedTitle")}>
          {recentlyUsedItems.length === 0 ? (
            <p className="a2a-small">{t("catalog.workspace.emptySection")}</p>
          ) : (
            <div className="a2a-stack">
              {recentlyUsedItems.map((item) => (
                <div
                  key={item.id}
                  className="a2a-row-between"
                  style={{
                    paddingBottom: "8px",
                    borderBottom: "1px solid var(--line-subtle)",
                  }}
                >
                  <div className="a2a-stack" style={{ gap: "2px", minWidth: 0 }}>
                    <strong>{resolveLocalizedText(item.localizedTitles ?? item.title, locale).text}</strong>
                    <span className="a2a-small">{t(`catalog.category.${item.category}`)}</span>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      navigatePath(
                        item.simulationScenarioId
                          ? `/simulate/${item.simulationScenarioId}`
                          : `/catalog/${item.id}`,
                        onNavigate,
                      )
                    }
                  >
                    {item.simulationScenarioId
                      ? t("catalog.action.simulate")
                      : t("catalog.action.viewDetail")}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <ContributionModal
        open={contribOpen}
        client={client}
        onClose={() => setContribOpen(false)}
        onSubmitted={() => setSnapshot(client.getSnapshot())}
      />
    </div>
  );
}

export function CatalogHomePage(props: CatalogHomePageProps): React.ReactElement {
  return (
    <CatalogI18nBridge>
      <CatalogHomePageInner {...props} />
    </CatalogI18nBridge>
  );
}
