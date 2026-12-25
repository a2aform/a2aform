import React, { useEffect, useMemo, useState } from "react";
import type { CatalogEntryKind, CatalogReviewStatus } from "@a2aform/contracts";
import {
  getLanguageDisplayName,
  resolveLocalizedText,
  useI18n,
} from "../i18n";
import { AlertBanner, Button, Card } from "../ui";
import { IconPlus, IconSearch } from "../ui/Icons";
import { CatalogI18nBridge } from "./CatalogI18nBridge";
import { CatalogNavHeader, navigatePath } from "./CatalogNavHeader";
import { ContributionModal } from "./ContributionModal";
import { AllowedActionButtons, ResourceStatusBadges } from "./ResourceBadges";
import { getSharedCatalogClient, triggerBrowserDownload, type CatalogClient } from "./client";
import { buildSearchSuggestions, searchAndFilterCatalog } from "./search";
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

function readUrlFilter(): Partial<CatalogFilterState> {
  if (typeof window === "undefined") return {};
  const params = new URLSearchParams(window.location.search);
  return {
    q: params.get("q") ?? "",
    country: params.get("country") ?? "",
    category: params.get("category") ?? "",
    // Keep UI ?lang= completely separate from original form language filter (?formLang=)
    lang: params.get("formLang") ?? "",
    year: params.get("year") ?? "",
    kind: (params.get("kind") as CatalogEntryKind) || "",
    downloadable: params.get("downloadable") === "true",
    simulatable: params.get("simulatable") === "true",
  };
}

function GlobalCatalogPageInner({
  onNavigate,
  client: injectedClient,
  initialFilter,
}: GlobalCatalogPageProps): React.ReactElement {
  const { locale, t, formatDateTime } = useI18n();
  const client = useMemo(() => injectedClient ?? getSharedCatalogClient(), [injectedClient]);

  const [filter, setFilter] = useState<CatalogFilterState>(() => ({
    ...DEFAULT_CATALOG_FILTER,
    ...readUrlFilter(),
    ...initialFilter,
  }));
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [snapshot, setSnapshot] = useState(() => client.getSnapshot());
  const [dataSource, setDataSource] = useState<CatalogDataSourceMode>(
    snapshot.connectionMode === "offline" ? "offline_local" : "synthetic_fallback",
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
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

  const suggestions = useMemo(
    () => buildSearchSuggestions(pool, filter.q, locale, 5),
    [pool, filter.q, locale],
  );

  // Sync active filters into URL query string so browser Back/Forward preserves search state
  useEffect(() => {
    if (typeof window === "undefined" || injectedClient) return;
    const cur = new URL(window.location.href);
    const setOrDel = (k: string, v: string) => {
      if (v) cur.searchParams.set(k, v);
      else cur.searchParams.delete(k);
    };
    setOrDel("q", filter.q.trim());
    setOrDel("country", filter.country);
    setOrDel("category", filter.category);
    setOrDel("formLang", filter.lang);
    setOrDel("year", filter.year);
    setOrDel("kind", filter.kind);
    setOrDel("downloadable", filter.downloadable ? "true" : "");
    setOrDel("simulatable", filter.simulatable ? "true" : "");
    const nextSearch = cur.searchParams.toString();
    const target = `${cur.pathname}${nextSearch ? `?${nextSearch}` : ""}`;
    if (target !== `${window.location.pathname}${window.location.search}`) {
      window.history.replaceState({}, "", target);
    }
  }, [
    injectedClient,
    filter.q,
    filter.country,
    filter.category,
    filter.lang,
    filter.year,
    filter.kind,
    filter.downloadable,
    filter.simulatable,
  ]);

  // Opportunistic HTTP catalog probe (skipped automatically in offline mode with 0 fetch calls)
  useEffect(() => {
    let cancelled = false;
    void client.searchCatalog(filter, locale).then((res) => {
      if (!cancelled) {
        setDataSource(res.dataSource);
        setSnapshot(client.getSnapshot());
      }
    });
    return () => {
      cancelled = true;
    };
  }, [client, filter.q, filter.country, filter.category, filter.lang, filter.year, filter.kind, filter.downloadable, filter.simulatable, locale]);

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

  const handleCopyShare = (id: string) => {
    const url =
      typeof window !== "undefined"
        ? `${window.location.origin}/catalog/${id}`
        : `/catalog/${id}`;
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(url).catch(() => {});
    }
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const handleDownload = (item: CatalogEntryDetail) => {
    setErrorMsg(null);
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
        <div className="a2a-stack" style={{ gap: "6px", flex: 1, minWidth: 0 }}>
          <ResourceStatusBadges item={item} compact />

          <div className="a2a-stack" style={{ gap: "2px" }}>
            <h3>
              <a
                href={`/catalog/${item.id}`}
                style={{ color: "var(--ink)", textDecoration: "none" }}
                onClick={(e) => {
                  e.preventDefault();
                  client.recordRecentlyViewed(item.id);
                  navigatePath(`/catalog/${item.id}`, onNavigate);
                }}
              >
                {title}
              </a>
            </h3>
            {item.code ? (
              <span className="a2a-small a2a-mono" style={{ fontSize: "0.75rem" }}>
                {item.code}
              </span>
            ) : null}
          </div>

          <p className="a2a-small a2a-clamp-3">{purpose}</p>

          <p className="a2a-small a2a-tabular" style={{ fontSize: "0.75rem" }}>
            {t(`catalog.country.${item.country}`)} · {t(`catalog.category.${item.category}`)} ·{" "}
            {getLanguageDisplayName(item.lang, locale)}
            {item.applicableYear ? ` · ${item.applicableYear}` : ""} · {item.publisher ?? item.sourceOrigin}
            {item.checkedAt ? ` · ${formatDateTime(item.checkedAt)}` : ""}
          </p>
        </div>

        <div className="a2a-stack" style={{ gap: "8px", flexShrink: 0 }}>
          <AllowedActionButtons
            item={item}
            compact
            onNavigate={(to) => {
              client.recordRecentlyViewed(item.id);
              navigatePath(to, onNavigate);
            }}
            onDownload={handleDownload}
            onClone={handleClone}
          />
          <div className="a2a-row" style={{ gap: "6px" }}>
            <Button
              variant="ghost"
              size="sm"
              data-testid={`detail-link-${item.id}`}
              onClick={() => {
                client.recordRecentlyViewed(item.id);
                navigatePath(`/catalog/${item.id}`, onNavigate);
              }}
            >
              {t("catalog.action.viewDetail")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={isFav}
              data-testid={`fav-btn-${item.id}`}
              onClick={() => {
                client.toggleFavorite(item.id);
                setSnapshot(client.getSnapshot());
              }}
            >
              {isFav ? `★ ${t("catalog.action.unfavorite")}` : `☆ ${t("catalog.action.favorite")}`}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleCopyShare(item.id)}
            >
              {copiedId === item.id
                ? t("catalog.action.linkCopied")
                : t("catalog.action.copyShareLink")}
            </Button>
          </div>
        </div>
      </article>
    );
  };

  return (
    <div className="a2a-wide-page" data-testid="g04-catalog-page">
      <CatalogNavHeader
        active="catalog"
        connectionMode={snapshot.connectionMode}
        mirrorOrigin={snapshot.mirrorOrigin}
        dataSource={dataSource}
        onNavigate={onNavigate}
        onOpenContribute={() => setContribOpen(true)}
      />

      {/* Search & View Toolbar */}
      <Card>
        <div className="a2a-stack">
          <div className="a2a-row-between">
            <h1>{t("catalog.nav.catalog")}</h1>
            <div className="a2a-row" style={{ gap: "8px" }}>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setContribOpen(true)}
              >
                <IconPlus size={14} />
                <span>{t("catalog.nav.contribute")}</span>
              </Button>
              <Button
                variant={viewMode === "grid" ? "primary" : "secondary"}
                size="sm"
                aria-pressed={viewMode === "grid"}
                data-testid="view-grid-btn"
                onClick={() => setViewMode("grid")}
              >
                {t("catalog.view.grid")}
              </Button>
              <Button
                variant={viewMode === "list" ? "primary" : "secondary"}
                size="sm"
                aria-pressed={viewMode === "list"}
                data-testid="view-list-btn"
                onClick={() => setViewMode("list")}
              >
                {t("catalog.view.list")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={filtersOpen}
                onClick={() => setFiltersOpen((p) => !p)}
              >
                {t("catalog.filter.toggle")}
              </Button>
            </div>
          </div>

          <form
            className="a2a-search-bar"
            role="search"
            aria-label={t("catalog.search.label")}
            onSubmit={(e) => {
              e.preventDefault();
              if (filter.q.trim()) {
                client.addSearchHistory(filter.q);
                setSnapshot(client.getSnapshot());
              }
            }}
          >
            <input
              type="search"
              data-testid="catalog-search-input"
              className="a2a-search-input"
              aria-label={t("catalog.search.label")}
              placeholder={t("catalog.home.searchPlaceholder")}
              value={filter.q}
              onChange={(e) => updateFilter({ q: e.target.value })}
            />
            <Button type="submit" variant="primary" data-testid="catalog-search-btn">
              <IconSearch size={16} />
              <span>{t("catalog.home.searchAction")}</span>
            </Button>
          </form>

          <p className="a2a-small">{t("catalog.search.normalizedHint")}</p>

          {filter.q.trim().length > 0 && suggestions.length > 0 ? (
            <div className="a2a-row" aria-label={t("catalog.search.suggestions")}>
              <span className="a2a-small">{t("catalog.search.suggestions")}:</span>
              {suggestions.slice(0, 4).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="a2a-chip"
                  onClick={() => navigatePath(`/catalog/${s.id}`, onNavigate)}
                >
                  {s.label} {s.code ? `(${s.code})` : ""}
                </button>
              ))}
            </div>
          ) : null}

          {snapshot.searchHistory.length > 0 ? (
            <div className="a2a-row" data-testid="search-history-bar">
              <span className="a2a-small">{t("catalog.search.history")}:</span>
              {snapshot.searchHistory.map((h) => (
                <button
                  key={h}
                  type="button"
                  className="a2a-chip"
                  onClick={() => updateFilter({ q: h })}
                >
                  {h}
                </button>
              ))}
              <Button
                variant="ghost"
                size="sm"
                data-testid="clear-search-history"
                onClick={() => {
                  client.clearSearchHistory();
                  setSnapshot(client.getSnapshot());
                }}
              >
                {t("catalog.search.clearHistory")}
              </Button>
            </div>
          ) : null}
        </div>
      </Card>

      {statusMsg ? <AlertBanner tone="success" role="status" title={statusMsg} /> : null}
      {errorMsg ? <AlertBanner tone="danger" role="alert" title={errorMsg} /> : null}

      <div className="a2a-catalog-layout">
        {/* Multi-dimensional Filter Sidebar */}
        {filtersOpen ? (
          <aside className="a2a-filter-panel" aria-label={t("catalog.filter.toggle")}>
            <div className="a2a-row-between">
              <h2>{t("catalog.filter.toggle")}</h2>
              <Button
                variant="ghost"
                size="sm"
                data-testid="reset-filters-btn"
                onClick={() => setFilter({ ...DEFAULT_CATALOG_FILTER })}
              >
                {t("catalog.filter.reset")}
              </Button>
            </div>

            <div className="a2a-field">
              <label className="a2a-label" htmlFor="filter-country">
                {t("catalog.filter.country")}
              </label>
              <select
                id="filter-country"
                data-testid="filter-country"
                className="a2a-select"
                value={filter.country}
                onChange={(e) => updateFilter({ country: e.target.value })}
              >
                <option value="">{t("catalog.filter.all")}</option>
                <option value="US">{t("catalog.country.US")}</option>
                <option value="CN">{t("catalog.country.CN")}</option>
                <option value="JP">{t("catalog.country.JP")}</option>
                <option value="ES">{t("catalog.country.ES")}</option>
                <option value="GLOBAL">{t("catalog.country.GLOBAL")}</option>
              </select>
            </div>

            <div className="a2a-field">
              <label className="a2a-label" htmlFor="filter-category">
                {t("catalog.filter.category")}
              </label>
              <select
                id="filter-category"
                data-testid="filter-category"
                className="a2a-select"
                value={filter.category}
                onChange={(e) => updateFilter({ category: e.target.value })}
              >
                <option value="">{t("catalog.filter.all")}</option>
                {(
                  [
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
                  ] as const
                ).map((cat) => (
                  <option key={cat} value={cat}>
                    {t(`catalog.category.${cat}`)}
                  </option>
                ))}
              </select>
            </div>

            <div className="a2a-field">
              <label className="a2a-label" htmlFor="filter-lang">
                {t("catalog.filter.lang")}
              </label>
              <select
                id="filter-lang"
                data-testid="filter-lang"
                className="a2a-select"
                value={filter.lang}
                onChange={(e) => updateFilter({ lang: e.target.value })}
              >
                <option value="">{t("catalog.filter.all")}</option>
                <option value="zh-CN">简体中文</option>
                <option value="en">English</option>
                <option value="ja">日本語</option>
                <option value="es">Español</option>
              </select>
            </div>

            <div className="a2a-field">
              <label className="a2a-label" htmlFor="filter-year">
                {t("catalog.filter.year")}
              </label>
              <select
                id="filter-year"
                data-testid="filter-year"
                className="a2a-select"
                value={filter.year}
                onChange={(e) => updateFilter({ year: e.target.value })}
              >
                <option value="">{t("catalog.filter.all")}</option>
                <option value="2026">2026</option>
                <option value="2025">2025</option>
                <option value="2023">2023 ({t("catalog.status.historical")})</option>
              </select>
            </div>

            <div className="a2a-field">
              <label className="a2a-label" htmlFor="filter-kind">
                {t("catalog.filter.kind")}
              </label>
              <select
                id="filter-kind"
                data-testid="filter-kind"
                className="a2a-select"
                value={filter.kind}
                onChange={(e) => updateFilter({ kind: e.target.value as CatalogEntryKind | "" })}
              >
                <option value="">{t("catalog.filter.all")}</option>
                <option value="template">{t("catalog.kind.template")}</option>
                <option value="simulation">{t("catalog.kind.simulation")}</option>
                <option value="guide">{t("catalog.kind.guide")}</option>
                <option value="file_entry">{t("catalog.kind.file_entry")}</option>
                <option value="directory">{t("catalog.kind.directory")}</option>
                <option value="official_instance">{t("catalog.kind.official_instance")}</option>
              </select>
            </div>

            <div className="a2a-field">
              <label className="a2a-label" htmlFor="filter-review">
                {t("catalog.filter.reviewStatus")}
              </label>
              <select
                id="filter-review"
                data-testid="filter-review"
                className="a2a-select"
                value={filter.reviewStatus}
                onChange={(e) =>
                  updateFilter({ reviewStatus: e.target.value as CatalogReviewStatus | "" })
                }
              >
                <option value="">{t("catalog.filter.all")}</option>
                <option value="verified">{t("catalog.status.verified")}</option>
                <option value="historical">{t("catalog.status.historical")}</option>
              </select>
            </div>

            <label className="a2a-label" style={{ cursor: "pointer" }}>
              <input
                type="checkbox"
                data-testid="filter-downloadable"
                checked={filter.downloadable}
                onChange={(e) => updateFilter({ downloadable: e.target.checked })}
                style={{ width: "20px", height: "20px" }}
              />
              <span className="a2a-small">{t("catalog.filter.downloadable")}</span>
            </label>

            <label className="a2a-label" style={{ cursor: "pointer" }}>
              <input
                type="checkbox"
                data-testid="filter-simulatable"
                checked={filter.simulatable}
                onChange={(e) => updateFilter({ simulatable: e.target.checked })}
                style={{ width: "20px", height: "20px" }}
              />
              <span className="a2a-small">{t("catalog.filter.simulatable")}</span>
            </label>

            <label className="a2a-label" style={{ cursor: "pointer" }}>
              <input
                type="checkbox"
                data-testid="filter-include-historical"
                checked={filter.includeHistorical}
                onChange={(e) => updateFilter({ includeHistorical: e.target.checked })}
                style={{ width: "20px", height: "20px" }}
              />
              <span className="a2a-small">{t("catalog.filter.includeHistorical")}</span>
            </label>
          </aside>
        ) : null}

        {/* Results Pane */}
        <section className="a2a-stack" aria-live="polite" style={{ minWidth: 0 }}>
          <div className="a2a-row-between">
            <p className="a2a-small" data-testid="catalog-result-count">
              {t("catalog.search.resultCount", { count: searchResult.total })}
            </p>
            {searchResult.total > 0 ? (
              <p className="a2a-small a2a-tabular">
                {t("catalog.pagination.showing", {
                  from: searchResult.cursor + 1,
                  to: Math.min(searchResult.cursor + searchResult.pageItems.length, searchResult.total),
                  total: searchResult.total,
                })}
              </p>
            ) : null}
          </div>

          {searchResult.total === 0 ? (
            <Card
              title={t("catalog.search.emptyTitle")}
              subtitle={t("catalog.search.emptyBody", { query: filter.q || t("catalog.filter.all") })}
            >
              <div className="a2a-row" data-testid="catalog-empty-actions">
                <Button
                  variant="primary"
                  onClick={() => navigatePath("/builder", onNavigate)}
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
                onClick={() =>
                  searchResult.prevCursor !== null &&
                  updateFilter({ cursor: searchResult.prevCursor })
                }
              >
                {t("catalog.pagination.prev")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={searchResult.nextCursor === null}
                data-testid="catalog-next-page"
                onClick={() =>
                  searchResult.nextCursor !== null &&
                  updateFilter({ cursor: searchResult.nextCursor })
                }
              >
                {t("catalog.pagination.next")}
              </Button>
            </div>
          ) : null}
        </section>
      </div>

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
