import React, { useMemo, useState } from "react";
import { resolveLocalizedText, useI18n } from "../i18n";
import { AlertBanner, Button } from "../ui";
import {
  IconArrowRight, IconBookmark, IconCompass, IconFolder, IconGlobe, IconGrid, IconDownload, IconPlay, IconPlus, IconSliders, IconSparkles,
} from "../ui/Icons";
import { AiHandoffModal } from "./AiHandoffModal";
import { CatalogI18nBridge } from "./CatalogI18nBridge";
import { CatalogNavHeader, navigatePath } from "./CatalogNavHeader";
import { CatalogSearch } from "./CatalogSearch";
import { ContributionModal } from "./ContributionModal";
import { SearchWaves } from "./SearchWaves";
import { TemplateSymbol } from "./TemplateSymbol";
import { CATEGORIES, COUNTRIES, openDetail } from "./catalogLocation";
import { getSharedCatalogClient, triggerBrowserDownload, type CatalogClient } from "./client";
import { ALL_SIMULATION_SCENARIOS } from "./scenarios";
import { buildSearchSuggestions } from "./search";
import type { CatalogEntryDetail } from "./types";

export interface CatalogHomePageProps {
  onNavigate?: (to: string) => void;
  client?: CatalogClient;
}

const QUICK_INTENTS = [
  ["visa", "DS-160"], ["onboarding", "员工入职表"], ["tax", "1040"],
  ["loan", "中国法院起诉状"], ["disclosure", "财产申报"],
] as const;

function CatalogHomePageInner({
  onNavigate,
  client: injectedClient,
}: CatalogHomePageProps): React.ReactElement {
  const { locale, t } = useI18n();
  const client = useMemo(() => injectedClient ?? getSharedCatalogClient(), [injectedClient]);
  const [query, setQuery] = useState("");
  const [contribOpen, setContribOpen] = useState(false);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [snapshot, setSnapshot] = useState(() => client.getSnapshot());
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const [section, setSection] = useState<"featured" | "practice" | "recent">("featured");
  const allItems = useMemo(
    () => client.getAllLocalEntries(),
    [client, snapshot.connectionMode, snapshot.installedTemplates],
  );
  const suggestions = useMemo(
    () => buildSearchSuggestions(allItems, query, locale, 5),
    [allItems, query, locale],
  );
  const featured = allItems.filter((item) =>
    item.kind === "template" && !item.isDeprecated && item.reviewStatus !== "historical",
  ).slice(0, 6);
  const recent = snapshot.recentlyViewed
    .map((id) => allItems.find((item) => item.id === id))
    .filter((item): item is CatalogEntryDetail => Boolean(item))
    .slice(0, 6);
  const go = (to: string) => navigatePath(to, onNavigate);
  const search = (value: string) => {
    const clean = value.trim();
    if (clean) client.addSearchHistory(clean);
    go(clean ? `/catalog?q=${encodeURIComponent(clean)}` : "/catalog");
  };

  const download = (item: CatalogEntryDetail) => {
    try {
      const rawJson = JSON.stringify(client.downloadSingleTemplate(item.id), null, 2);
      client.importOfflinePack(rawJson);
      triggerBrowserDownload(`${item.id}-v${item.version}.a2aform.json`, rawJson);
      setSnapshot(client.getSnapshot());
      setNotice({ error: false, text: t("catalog.detail.downloadedSuccess", { version: item.version }) });
    } catch {
      setNotice({ error: true, text: t("catalog.detail.downloadBlocked") });
    }
  };

  return (
    <div className="a2a-wide-page a2a-home-page" data-testid="g04-home-page">
      <CatalogNavHeader active="home" connectionMode={snapshot.connectionMode} mirrorOrigin={snapshot.mirrorOrigin} />
      <section className="a2a-search-panel" aria-labelledby="home-search-heading">
        <SearchWaves />
        <Button variant="ghost" className="a2a-browse-link" onClick={() => go("/catalog")}>
          <IconCompass size={17} /> {t("catalog.nav.catalog")} <IconArrowRight size={15} />
        </Button>
        <h1 id="home-search-heading">{t("catalog.home.heading")}</h1>
        <p>{t("catalog.home.lead")}</p>
        <CatalogSearch
          home query={query} onChange={setQuery} suggestions={suggestions}
          onSearch={() => search(query)}
          onSelect={(id) => openDetail(id, onNavigate, `/catalog?q=${encodeURIComponent(query.trim())}`)}
        />
        <div className="a2a-popular" role="group" aria-label={t("catalog.home.quickPrompts")}>
          {QUICK_INTENTS.map(([key, query]) => (
            <button
              key={key} type="button" data-testid={`quick-intent-${query}`}
              onClick={() => search(key === "visa" || key === "tax" ? query : t(`catalog.home.${key}`))}
            >
              {t(`catalog.home.${key}`)}
            </button>
          ))}
        </div>
      </section>

      <div className="a2a-shortcuts" role="group" aria-label={t("catalog.home.shortcuts")}>
        <Button variant="ghost" data-testid="home-create-blank" onClick={() => go("/builder?mode=blank")}>
          <IconPlus /> {t("catalog.nav.createBlank")}
          <IconArrowRight className="a2a-shortcut-arrow" />
        </Button>
        <Button variant="ghost" onClick={() => setAiModalOpen(true)}>
          <IconSparkles /> {t("catalog.home.connectAi")}
          <IconArrowRight className="a2a-shortcut-arrow" />
        </Button>
        <Button variant="ghost" data-testid="home-open-contribute" onClick={() => setContribOpen(true)}>
          <IconSliders /> {t("catalog.nav.contribute")}
          <IconArrowRight className="a2a-shortcut-arrow" />
        </Button>
        <Button variant="ghost" data-testid="home-open-relocation" onClick={() => go("/f/relocation")}>
          <IconFolder /> {t("home.openDemo")}
          <IconArrowRight className="a2a-shortcut-arrow" />
        </Button>
      </div>

      <section className="a2a-browse" aria-label={t("catalog.home.browse")}>
        <div className="a2a-browse-heading">
          <div className="a2a-section-switch" role="group" aria-label={t("catalog.home.browse")}>
            <button type="button" aria-pressed={section === "featured"} onClick={() => setSection("featured")}>
              {t("catalog.home.popularTitle")}
            </button>
            <button type="button" aria-pressed={section === "practice"} onClick={() => setSection("practice")}>
              {t("catalog.home.practiceLabTitle")}
            </button>
            {recent.length > 0 && (
              <button type="button" aria-pressed={section === "recent"} onClick={() => setSection("recent")}>
                {t("catalog.workspace.tab.recent")}
              </button>
            )}
          </div>
          <div className="a2a-browse-tools">
            <Button variant="ghost" onClick={() => go(section === "recent" ? "/workspace/recent" : section === "practice" ? "/catalog?simulatable=true" : "/catalog")}>
              {t("catalog.home.viewAllCatalog")} <IconArrowRight />
            </Button>
          </div>
        </div>

        {section !== "recent" && (
          <div className="a2a-home-topics" aria-label={t("catalog.home.browseJurisdictions")} role="group">
            {(["country", "category"] as const).map((key) => (
              <div key={key} className="a2a-option-row">
                <span className="a2a-option-label">
                  {key === "country" ? <IconGlobe /> : <IconGrid />}
                  {t(`catalog.filter.${key}`)}
                </span>
                <div className="a2a-topic-links" data-topic={key}>
                  {(key === "country" ? COUNTRIES : CATEGORIES).map((value) => {
                    const path = `/catalog?${key}=${value}${section === "practice" ? "&simulatable=true" : ""}`;
                    return (
                      <a
                        key={value}
                        href={path}
                        title={t(`catalog.${key}.${value}`)}
                        data-testid={`home-${key}-${value}`}
                        onClick={(event) => {
                          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                          event.preventDefault();
                          go(path);
                        }}
                      >
                        {t(`catalog.short.${key}.${value}`)}
                      </a>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        {notice && <AlertBanner tone={notice.error ? "danger" : "success"} role={notice.error ? "alert" : "status"} title={notice.text} />}
        {section === "featured" && (featured.length ? (
          <div className="a2a-grid-3">
            {featured.map((item) => {
              const title = resolveLocalizedText(item.localizedTitles ?? item.title, locale).text;
              const favorite = snapshot.favorites.includes(item.id);
              const favoriteLabel = t(favorite ? "catalog.action.unfavorite" : "catalog.action.favorite");
              return (
                <article key={item.id} className="a2a-template">
                  <div className="a2a-template-heading">
                    <TemplateSymbol id={item.id} />
                    <div>
                      <h2>
                        <a href={`/catalog/${encodeURIComponent(item.id)}`} onClick={(event) => {
                          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                          event.preventDefault();
                          openDetail(item.id, onNavigate);
                        }}>{title}</a>
                      </h2>
                      <span className="a2a-small">{t(`catalog.category.${item.category}`)}</span>
                    </div>
                    <Button
                      variant="ghost" className="a2a-icon-button" aria-pressed={favorite}
                      title={favoriteLabel} aria-label={`${favoriteLabel} · ${title}`}
                      onClick={() => {
                        client.toggleFavorite(item.id);
                        setSnapshot(client.getSnapshot());
                      }}
                    >
                      <IconBookmark size={20} />
                    </Button>
                  </div>
                  <p className="a2a-clamp-3">{resolveLocalizedText(item.purpose, locale).text}</p>
                  <div className="a2a-template-actions">
                    <Button variant="ghost" onClick={() => openDetail(item.id, onNavigate)}>
                      {t("catalog.action.viewDetail")} <IconArrowRight />
                    </Button>
                    {item.allowedActions.includes("simulate") && item.simulationScenarioId && (
                      <Button
                        variant="ghost" data-testid={`action-simulate-${item.id}`}
                        onClick={() => go(`/simulate/${item.simulationScenarioId}`)}
                      >
                        <IconPlay size={15} /> {t("catalog.home.practice")}
                      </Button>
                    )}
                    {item.allowedActions.includes("download_blank") && (
                      <Button
                        variant="ghost" className="a2a-icon-button" data-testid={`action-download-${item.id}`}
                        aria-label={`${t("catalog.home.download")} · ${title}`} title={t("catalog.action.downloadBlank")}
                        onClick={() => download(item)}
                      >
                        <IconDownload size={19} />
                      </Button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <Button onClick={() => go("/downloads")}>{t("catalog.nav.downloads")}</Button>
        ))}
        <div hidden={section !== "practice"}>
          <p className="a2a-small">{t("catalog.home.practiceLabDesc")}</p>
          <div className="a2a-compact-rows">
            {ALL_SIMULATION_SCENARIOS.map((scenario) => (
              <div className="a2a-compact-row" key={scenario.scenarioId}>
                <button type="button" onClick={() => openDetail(scenario.scenarioId, onNavigate)}>
                  <strong>{resolveLocalizedText(scenario.title, locale).text}</strong>
                  <span className="a2a-small">{t(`catalog.country.${scenario.jurisdiction}`)} · {t(`catalog.category.${scenario.category}`)}</span>
                </button>
                <Button variant="ghost" data-testid={`home-sim-${scenario.scenarioId}`} onClick={() => go(`/simulate/${scenario.scenarioId}`)}>
                  <IconPlay /> {t("catalog.home.practice")}
                </Button>
              </div>
            ))}
          </div>
        </div>
        {section === "recent" && (
          <div className="a2a-compact-rows">
            {recent.map((item) => (
              <div className="a2a-compact-row" key={item.id}>
                <button type="button" onClick={() => openDetail(item.id, onNavigate)}>
                  <strong>{resolveLocalizedText(item.localizedTitles ?? item.title, locale).text}</strong>
                  <span className="a2a-small">{t(`catalog.kind.${item.kind}`)} · {t(`catalog.status.${item.reviewStatus}`)}</span>
                </button>
                <IconArrowRight />
              </div>
            ))}
          </div>
        )}
      </section>
      <ContributionModal
        open={contribOpen} client={client} onClose={() => setContribOpen(false)}
        onSubmitted={() => setSnapshot(client.getSnapshot())}
      />
      <AiHandoffModal
        open={aiModalOpen} onClose={() => setAiModalOpen(false)}
        pageUrl={typeof window !== "undefined" ? window.location.origin : "https://a2aform.com"}
        title="A2A Form"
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
