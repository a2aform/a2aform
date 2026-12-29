import { interpret } from "./assist/interpret";
import { msg } from "./assist/words";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  getLanguageDisplayName,
  LOCALE_NATIVE_NAMES,
  SUPPORTED_LOCALES,
  resolveLocalizedText,
  useI18n,
} from "../i18n";
import { matchRoute } from "../lib/routes";
import { AlertBanner, Button, Card, ChoiceGroup } from "../ui";
import { IconBookmark, IconClose, IconFilter, IconGrid, IconMenu, IconPlus } from "../ui/Icons";
import { CatalogSearch } from "./CatalogSearch";
import { ShareLink } from "./ShareLink";
import { CATEGORIES, COUNTRIES, KINDS, catalogPath, openDetail, parseCatalogSearch } from "./catalogLocation";
import { CatalogI18nBridge } from "./CatalogI18nBridge";
import { CatalogNavHeader, navigatePath } from "./CatalogNavHeader";
import { ContributionModal } from "./ContributionModal";
import { AllowedActionButtons, ResourceStatusBadges } from "./ResourceBadges";
import { getSharedCatalogClient, triggerBrowserDownload, type CatalogClient } from "./client";
import { searchAndFilterCatalog } from "./search";
import {
  DEFAULT_CATALOG_FILTER,
  type CatalogDataSourceMode,
  type CatalogEntryDetail,
  type CatalogFilterState,
} from "./types";

export interface GlobalCatalogPageProps {
  onNavigate?: (to: string) => void;
  client?: CatalogClient;
  initialFilter?: Partial<CatalogFilterState>;
}

function readLocation() {
  return parseCatalogSearch(typeof window === "undefined" ? "" : window.location.search);
}

function GlobalCatalogPageInner({
  onNavigate,
  client: injectedClient,
  initialFilter,
}: GlobalCatalogPageProps): React.ReactElement {
  const { locale, t, formatDateTime } = useI18n();
  const client = useMemo(() => injectedClient ?? getSharedCatalogClient(), [injectedClient]);

  const [filter, setFilter] = useState<CatalogFilterState>(() => ({
    ...readLocation().filter,
    ...initialFilter,
  }));
  // A pasted link is kept out of the query string, history and remote registry.
  const [pastedLink, setPastedLink] = useState<string>();
  const linkHelp = pastedLink ? interpret(pastedLink,locale) : undefined;
  const [viewMode, setViewMode] = useState(() => readLocation().view);
  const [panel, setPanel] = useState(() => readLocation().panel);
  const filtersOpen = panel === true;
  const resultHeading = useRef<HTMLParagraphElement>(null);
  const [snapshot, setSnapshot] = useState(() => client.getSnapshot());
  const [dataSource, setDataSource] = useState<CatalogDataSourceMode>(
    snapshot.connectionMode === "offline" ? "offline_local" : "synthetic_fallback",
  );
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [contribOpen, setContribOpen] = useState(false);

  const pool = useMemo(
    () => client.getAllLocalEntries(),
    [client, snapshot.connectionMode, snapshot.installedTemplates],
  );

  const searchResult = useMemo(
    () => searchAndFilterCatalog(pool, filter, locale),
    [pool, filter, locale],
  );

  const suggestions = filter.q.trim() ? searchResult.allMatched.slice(0, 5).map((item) => ({
    id: item.id,
    label: resolveLocalizedText(item.localizedTitles ?? item.title, locale).text,
    country: item.country,
    kind: item.kind,
  })) : [];
  const currentPath = catalogPath({ ...filter, cursor: searchResult.cursor }, viewMode, panel);
  const detail = (id: string) => openDetail(id, onNavigate, currentPath);

  useEffect(() => {
    if (injectedClient) return;
    const restore = () => {
      if (matchRoute(window.location.pathname).kind !== "catalog") return;
      const { filter, view, panel } = readLocation();
      setPastedLink(undefined);
      setPanel(panel);
      setFilter(filter);
      setViewMode(view);
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [injectedClient]);

  useEffect(() => {
    if (injectedClient || matchRoute(window.location.pathname).kind !== "catalog") return;
    const target = new URL(currentPath, window.location.origin);
    const lang = new URLSearchParams(window.location.search).get("lang");
    if (lang) target.searchParams.set("lang", lang);
    if (target.search !== window.location.search) {
      window.history.replaceState(window.history.state, "", window.location.pathname + target.search + window.location.hash);
    }
  }, [currentPath, injectedClient]);

  // Match locally as the user types. Only probe the remote catalog after a pause.
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      void client.searchCatalog(filter, locale).then((res) => {
        if (!cancelled) {
          setDataSource(res.dataSource);
          setSnapshot(client.getSnapshot());
        }
      });
    }, filter.q ? 220 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, filter, locale]);

  // Group linked topic resources (e.g. DS-160 practice + DS-160 guide) without merging them!
  const groupedRenderBlocks = useMemo(() => {
    const blocks: Array<
      | { type: "single"; item: CatalogEntryDetail }
      | { type: "group"; groupKey: string; items: CatalogEntryDetail[] }
    > = [];
    const consumed = new Set<string>();

    for (const item of searchResult.pageItems) {
      if (consumed.has(item.id)) continue;
      if (item.groupKey) {
        const siblings = searchResult.pageItems.filter((x) => x.groupKey === item.groupKey);
        if (siblings.length > 1) {
          for (const s of siblings) consumed.add(s.id);
          blocks.push({ type: "group", groupKey: item.groupKey, items: siblings });
          continue;
        }
      }
      consumed.add(item.id);
      blocks.push({ type: "single", item });
    }
    return blocks;
  }, [searchResult.pageItems]);

  const updateFilter = (patch: Partial<CatalogFilterState>) => {
    setFilter((prev) => ({
      ...prev,
      ...patch,
      cursor: patch.cursor !== undefined ? patch.cursor : 0,
    }));
  };

  const focusResults = () => {
    requestAnimationFrame(() => {
      resultHeading.current?.focus({ preventScroll: true });
      resultHeading.current?.scrollIntoView({ block: "start" });
    });
  };

  const changePage = (cursor: number | null) => {
    if (cursor === null) return;
    updateFilter({ cursor });
    focusResults();
  };

  const primary = [
    { key: "country", values: COUNTRIES, label: (v: string) => t(`catalog.short.country.${v}`, undefined, v) },
    { key: "category", values: CATEGORIES, label: (v: string) => t(`catalog.short.category.${v}`, undefined, v) },
    { key: "lang", values: SUPPORTED_LOCALES, label: (v: string) => LOCALE_NATIVE_NAMES[v as keyof typeof LOCALE_NATIVE_NAMES] ?? v },
  ] as const;
  const advanced = [
    { key: "year", values: ["2026", "2025", "2023"], label: (v: string) =>
      v === "2023" ? `${v} (${t("catalog.status.historical")})` : v },
    { key: "kind", values: KINDS, label: (v: string) => t(`catalog.kind.${v}`) },
    { key: "reviewStatus", values: ["verified", "historical"], label: (v: string) => t(`catalog.status.${v}`) },
  ] as const;
  const toggles = ["downloadable", "simulatable", "includeHistorical"] as const;
  const extraFilters = [
    ...advanced.filter(({ key }) => filter[key]).map(({ key, label }) => ({
      key, text: label(filter[key]), remove: () => updateFilter({ [key]: "" }),
    })),
    ...toggles.filter((key) => filter[key]).map((key) => ({
      key, text: t(`catalog.filter.${key}`), remove: () => updateFilter({ [key]: false }),
    })),
  ];

  function choiceRow({ key, values, label }: typeof primary[number] | typeof advanced[number]) {
    const id = "filter-" + (key === "reviewStatus" ? "review" : key);
    const title = t(`catalog.filter.${key}`);
    const options = ["", ...values].map((value) => ({
      value,
      label: value ? label(value) : t("catalog.filter.all"),
      lang: value && key === "lang" ? value : undefined,
      fullLabel: value && (key === "country" || key === "category") ? t(`catalog.${key}.${value}`) : undefined,
    }));
    return (
      <div className="a2a-option-row" key={key}>
        <span className="a2a-option-label">{title}</span>
        <ChoiceGroup
          variant="filter" id={id} data-testid={id} data-topic={key}
          value={filter[key]} options={options} label={title}
          onChange={(value) => updateFilter({ [key]: value })}
        />
      </div>
    );
  }

  const handleDownload = (item: CatalogEntryDetail) => {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const bundle = client.downloadSingleTemplate(item.id);
      const rawJson = JSON.stringify(bundle, null, 2);
      client.importOfflinePack(rawJson);
      triggerBrowserDownload(`${item.id}-v${item.version}.a2aform.json`, rawJson);
      setSnapshot(client.getSnapshot());
      setStatusMsg(t("catalog.detail.downloadedSuccess", { version: item.version }));
    } catch {
      setErrorMsg(t("catalog.detail.downloadBlocked"));
    }
  };

  const handleClone = (item: CatalogEntryDetail) => {
    setErrorMsg(null);
    client.cloneTemplateLocally(item.id);
    setSnapshot(client.getSnapshot());
    navigatePath(`/builder/${encodeURIComponent(item.id)}`, onNavigate);
  };

  const renderCard = (item: CatalogEntryDetail) => {
    const title = resolveLocalizedText(item.localizedTitles ?? item.title, locale).text;
    const purpose = resolveLocalizedText(item.purpose, locale).text;
    const isFav = snapshot.favorites.includes(item.id);

    return (
      <article
        key={item.id}
        data-testid={`catalog-card-${item.id}`}
        className={`a2a-resource-card${viewMode === "list" ? " a2a-resource-card-list" : ""}`}
      >
        <div className="a2a-result-description">
          <div className="a2a-row-between">
            <ResourceStatusBadges item={item} compact />
            <div className="a2a-result-tools">
              <Button
                variant="ghost" className="a2a-icon-button"
                aria-pressed={isFav} data-testid={`fav-btn-${item.id}`}
                aria-label={t(isFav ? "catalog.action.unfavorite" : "catalog.action.favorite") + " · " + title}
                title={t(isFav ? "catalog.action.unfavorite" : "catalog.action.favorite")}
                onClick={() => {
                  client.toggleFavorite(item.id);
                  setSnapshot(client.getSnapshot());
                }}
              >
                <IconBookmark size={18} />
              </Button>
              <ShareLink id={item.id} compact />
            </div>
          </div>
          <h3>
            <a href={`/catalog/${encodeURIComponent(item.id)}`} onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              detail(item.id);
            }}>{title}</a>
          </h3>
          <p className="a2a-small">
            {item.code && <span className="a2a-mono">{item.code} · </span>}
            {t(`catalog.country.${item.country}`)} · {getLanguageDisplayName(item.lang, locale)}
            {item.applicableYear ? ` · ${item.applicableYear}` : ""}
          </p>
          <p className="a2a-clamp-3">{purpose}</p>
          <details className="a2a-source-details">
            <summary>{t("catalog.detail.sourceOrigin")} · {item.sourceOrigin}</summary>
            <p>{item.publisher ?? item.sourceOrigin} · {t(`catalog.category.${item.category}`)}{item.version && " · v"+item.version}</p>
            <p>{item.originalTitle} · {item.license.spdxId ?? item.license.reusePolicy}</p>
            {item.checkedAt && <p>{t("catalog.detail.checkedAt")} · {formatDateTime(item.checkedAt)}</p>}
          </details>
        </div>
        <div className="a2a-result-actions">
          <AllowedActionButtons
            item={item} compact
            onNavigate={(to) => {
              client.recordRecentlyViewed(item.id);
              navigatePath(to, onNavigate);
            }}
            onDownload={handleDownload}
            onClone={handleClone}
          />
          <Button
            variant="ghost" size="sm" data-testid={`detail-link-${item.id}`}
            onClick={() => detail(item.id)}
          >
            {t("catalog.action.viewDetail")}
          </Button>
        </div>
      </article>
    );
  };

  return (
    <div className="a2a-wide-page a2a-directory" data-testid="g04-catalog-page">
      <CatalogNavHeader
        active="catalog"
        connectionMode={snapshot.connectionMode}
        mirrorOrigin={snapshot.mirrorOrigin}
        dataSource={dataSource}
        onNavigate={onNavigate}
        onOpenContribute={() => setContribOpen(true)}
      />

      <div className="a2a-directory-heading">
        <div className="a2a-row-between">
          <h1>{t("catalog.nav.catalog")}</h1>
          <Button variant="secondary" onClick={() => setContribOpen(true)}>
            <IconPlus /> {t("catalog.nav.contribute")}
          </Button>
        </div>
        <CatalogSearch
          query={pastedLink ?? filter.q} onChange={(q) => {
            if (/https?:\/\/|www\./i.test(q)) {
              const result=interpret(q,locale);
              setPastedLink(q);
              updateFilter({ q: result.query });
            } else {
              setPastedLink(undefined);
              updateFilter({ q });
            }
          }} suggestions={suggestions}
          onSelect={detail}
          onSearch={() => {
            if (linkHelp && !linkHelp.query) return;
            setPastedLink(undefined);
            if (filter.q.trim()) {
              client.addSearchHistory(filter.q);
              setSnapshot(client.getSnapshot());
            }
            updateFilter({ q: filter.q.trim() });
            focusResults();
          }}
        />
        {linkHelp && !linkHelp.query && <p role="status">{linkHelp.hint}</p>}
        {!pastedLink && snapshot.searchHistory.length > 0 && (
          <details className="a2a-history" data-testid="search-history-bar">
            <summary>{t("catalog.search.history")}</summary>
            <div className="a2a-row">
              {snapshot.searchHistory.map((q) => (
                <Button key={q} variant="ghost" onClick={() => updateFilter({ q })}>{q}</Button>
              ))}
              <Button variant="secondary" data-testid="clear-search-history" onClick={() => {
                client.clearSearchHistory();
                setSnapshot(client.getSnapshot());
              }}>{t("catalog.search.clearHistory")}</Button>
            </div>
          </details>
        )}
      </div>

      {statusMsg ? <AlertBanner tone="success" role="status" title={statusMsg} /> : null}
      {errorMsg ? <AlertBanner tone="danger" role="alert" title={errorMsg} /> : null}

      {(!linkHelp || linkHelp.query) && <div className="a2a-catalog-layout">
        <section className="a2a-filter-panel" aria-label={t("catalog.filter.toggle")}>
          {primary.map(choiceRow)}
          <div id="catalog-filters" hidden={!filtersOpen}>
            {advanced.map(choiceRow)}
            <div className="a2a-filter-flags">
              {toggles.map((key) => (
                <label key={key}>
                  <input
                    type="checkbox" checked={filter[key]}
                    data-testid={"filter-" + (key === "includeHistorical" ? "include-historical" : key)}
                    onChange={(event) => updateFilter({ [key]: event.target.checked })}
                  />
                  {t(`catalog.filter.${key}`)}
                </label>
              ))}
            </div>
          </div>
          <div className="a2a-filter-actions">
            <Button
              variant="ghost" aria-expanded={filtersOpen} aria-controls="catalog-filters"
              onClick={() => setPanel(!filtersOpen)}
            >
              <IconFilter /> {t(filtersOpen ? "catalog.filter.less" : "catalog.filter.more")}
            </Button>
            {extraFilters.map(({ key, text, remove }) => (
              <Button
                key={key} variant="ghost" size="sm" className="a2a-filter-remove"
                aria-label={t("catalog.action.removeFilter", { label: text })} onClick={remove}
              >
                {text} <IconClose size={14} />
              </Button>
            ))}
            <Button
              variant="ghost" size="sm" data-testid="reset-filters-btn"
              disabled={!extraFilters.length && !primary.some(({ key }) => filter[key])}
              onClick={() => setFilter({ ...DEFAULT_CATALOG_FILTER, q: filter.q })}
            >
              {t("catalog.filter.clear")}
            </Button>
            {filtersOpen && (
              <Button className="a2a-mobile-results" onClick={() => {
                setPanel(false);
                focusResults();
              }}>{t("catalog.filter.show", { count: searchResult.total })}</Button>
            )}
          </div>
        </section>

        <section className="a2a-stack a2a-results">
          <div className="a2a-results-toolbar">
            <p data-testid="catalog-result-count" ref={resultHeading} tabIndex={-1} role="status">
              {t("catalog.search.resultCount", { count: searchResult.total })}
            </p>
            {searchResult.total > filter.pageSize && (
              <p className="a2a-small a2a-tabular">
                {t("catalog.pagination.showing", {
                  from: searchResult.cursor + 1,
                  to: Math.min(searchResult.cursor + searchResult.pageItems.length, searchResult.total),
                  total: searchResult.total,
                })}
              </p>
            )}
            <div className="a2a-view-switch">
              {(["grid", "list"] as const).map((view) => (
                <Button
                  key={view} variant="ghost" className="a2a-icon-button"
                  aria-pressed={viewMode === view} title={t(`catalog.view.${view}`)}
                  aria-label={t(`catalog.view.${view}`)} data-testid={`view-${view}-btn`}
                  onClick={() => setViewMode(view)}
                >
                  {view === "grid" ? <IconGrid size={18} /> : <IconMenu size={18} />}
                </Button>
              ))}
            </div>
          </div>

          {searchResult.total === 0 ? (
            <Card
              title={t("catalog.search.emptyTitle")}
              subtitle={t("catalog.search.emptyBody")}
            >
              <div className="a2a-row" data-testid="catalog-empty-actions">
                <Button
                  variant="primary" onClick={() => navigatePath("/", onNavigate)}>{msg(locale)("assist")}</Button>
                <Button
                  variant="secondary"
                  onClick={() => navigatePath("/builder?mode=blank", onNavigate)}
                >
                  {t("catalog.nav.createBlank")}
                </Button>
                <Button
                  variant="secondary"
                  data-testid="empty-submit-source-btn"
                  onClick={() => setContribOpen(true)}
                >
                  {t("catalog.search.emptySubmitSource")}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => setFilter({ ...DEFAULT_CATALOG_FILTER })}
                >
                  {t("catalog.filter.reset")}
                </Button>
              </div>
            </Card>
          ) : (
            <div className="a2a-stack">
              {groupedRenderBlocks.map((block) => {
                if (block.type === "group") {
                  return (
                    <section
                      key={`group-${block.groupKey}`}
                      className="a2a-topic-group"
                      data-testid={`topic-group-${block.groupKey}`}
                    >
                      <p className="a2a-small" style={{ fontWeight: 600, color: "var(--info)" }}>
                        {t("catalog.group.relatedTopic")} ({block.groupKey.toUpperCase()})
                      </p>
                      <div className={viewMode === "grid" ? "a2a-grid-2" : "a2a-stack"}>
                        {block.items.map(renderCard)}
                      </div>
                    </section>
                  );
                }
                return null;
              })}

              <div className={viewMode === "grid" ? "a2a-grid-2" : "a2a-stack"}>
                {groupedRenderBlocks
                  .filter((b): b is { type: "single"; item: CatalogEntryDetail } => b.type === "single")
                  .map((b) => renderCard(b.item))}
              </div>
            </div>
          )}

          {/* Stable Cursor Pagination */}
          {searchResult.total > filter.pageSize ? (
            <div className="a2a-row-between" data-testid="catalog-pagination">
              <Button
                variant="secondary"
                size="sm"
                disabled={searchResult.prevCursor === null}
                onClick={() => changePage(searchResult.prevCursor)}
              >
                {t("catalog.pagination.prev")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={searchResult.nextCursor === null}
                data-testid="catalog-next-page"
                onClick={() => changePage(searchResult.nextCursor)}
              >
                {t("catalog.pagination.next")}
              </Button>
            </div>
          ) : null}
        </section>
      </div>}

      <ContributionModal
        open={contribOpen}
        client={client}
        initialKind="source_url"
        initialTitle={filter.q}
        onClose={() => setContribOpen(false)}
        onSubmitted={() => setSnapshot(client.getSnapshot())}
      />
    </div>
  );
}

export function GlobalCatalogPage(props: GlobalCatalogPageProps): React.ReactElement {
  return (
    <CatalogI18nBridge>
      <GlobalCatalogPageInner {...props} />
    </CatalogI18nBridge>
  );
}
