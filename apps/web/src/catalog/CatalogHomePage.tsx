import React, { useMemo, useState } from "react";
import {
  getLanguageDisplayName,
  resolveLocalizedText,
  useI18n,
} from "../i18n";
import { Badge, Button, Card } from "../ui";
import {
  IconCompass,
  IconDownload,
  IconPlay,
  IconPlus,
  IconSearch,
  IconSliders,
  IconSparkles,
} from "../ui/Icons";
import { AiHandoffModal } from "./AiHandoffModal";
import { CatalogI18nBridge } from "./CatalogI18nBridge";
import { CatalogNavHeader, navigatePath } from "./CatalogNavHeader";
import { ContributionModal } from "./ContributionModal";
import { AllowedActionButtons, ResourceStatusBadges } from "./ResourceBadges";
import { getSharedCatalogClient, triggerBrowserDownload, type CatalogClient } from "./client";
import { ALL_SIMULATION_SCENARIOS } from "./scenarios";
import { buildSearchSuggestions } from "./search";
import type { CatalogEntryDetail } from "./types";

export interface CatalogHomePageProps {
  onNavigate?: (to: string) => void;
  client?: CatalogClient;
}

const QUICK_INTENTS: Array<{ query: string; label: Record<"zh-CN" | "en" | "ja" | "es", string> }> = [
  {
    query: "DS-160",
    label: {
      "zh-CN": "美国签证 DS-160",
      en: "US Visa DS-160",
      ja: "米国ビザ DS-160",
      es: "Visa EE. UU. DS-160",
    },
  },
  {
    query: "员工入职表",
    label: {
      "zh-CN": "新员工入职表",
      en: "Employee Onboarding",
      ja: "入社手続きフォーム",
      es: "Incorporación de personal",
    },
  },
  {
    query: "1040",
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
      "zh-CN": "民间借贷起诉状",
      en: "Civil Loan Complaint",
      ja: "民事訴状（貸借）",
      es: "Demanda civil",
    },
  },
  {
    query: "财产申报",
    label: {
      "zh-CN": "财产与利益申报",
      en: "Asset Disclosure",
      ja: "資産・利益相反申告",
      es: "Declaración patrimonial",
    },
  },
];

const COUNTRIES = ["US", "CN", "JP", "ES", "GLOBAL"] as const;
const TOP_CATEGORIES = ["visa", "tax", "court", "hr", "procurement", "finance", "disclosure", "education"] as const;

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
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const allItems = useMemo(
    () => client.getAllLocalEntries(),
    [client, snapshot.connectionMode, snapshot.installedTemplates],
  );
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
      const rawJson = JSON.stringify(bundle, null, 2);
      client.importOfflinePack(rawJson);
      triggerBrowserDownload(`${item.id}-v${item.version}.a2aform.json`, rawJson);
      setSnapshot(client.getSnapshot());
      setStatusMsg(t("catalog.detail.downloadedSuccess", { version: item.version }));
    } catch {
      setStatusMsg(t("catalog.detail.downloadBlocked"));
    }
  };

  const handleClone = (item: CatalogEntryDetail) => {
    client.cloneTemplateLocally(item.id);
    setSnapshot(client.getSnapshot());
    navigatePath(`/builder/${encodeURIComponent(item.id)}`, onNavigate);
  };

  const pillarText = useMemo(() => {
    if (locale === "en") {
      return [
        { title: "Explore Global Forms", desc: "Search verified government, court, tax & HR forms.", to: "/catalog", icon: <IconCompass size={17} /> },
        { title: "Practice Without Risk", desc: "Dual-agent guided rehearsal with synthetic data.", to: "/simulate/us-ds160", icon: <IconPlay size={16} /> },
        { title: "Hand Off to Your AI", desc: "One link or MCP config for Claude, ChatGPT & Cursor.", action: () => setAiModalOpen(true), icon: <IconSparkles size={17} /> },
        { title: "Create & Publish Forms", desc: "Visual 31-field studio with instant live URL publishing.", to: "/builder?mode=blank", icon: <IconSliders size={17} /> },
      ];
    }
    if (locale === "ja") {
      return [
        { title: "世界のフォームを検索", desc: "ビザ・税務・裁判所・人事の公開様式を横断検索。", to: "/catalog", icon: <IconCompass size={17} /> },
        { title: "ゼロリスク模擬演習", desc: "架空データと双方向アシスタントで事前練習。", to: "/simulate/us-ds160", icon: <IconPlay size={16} /> },
        { title: "AI アシスタント連携", desc: "ChatGPT・Claude・Cursor MCP へワンクリック連携。", action: () => setAiModalOpen(true), icon: <IconSparkles size={17} /> },
        { title: "フォーム作成・公開", desc: "コード不要のビジュアル設計と即座の URL 公開。", to: "/builder?mode=blank", icon: <IconSliders size={17} /> },
      ];
    }
    if (locale === "es") {
      return [
        { title: "Explorar formularios", desc: "Busque trámites de visa, impuestos, juzgados y RR. HH.", to: "/catalog", icon: <IconCompass size={17} /> },
        { title: "Simulación sin riesgo", desc: "Practique con datos sintéticos y doble asistente.", to: "/simulate/us-ds160", icon: <IconPlay size={16} /> },
        { title: "Conectar con su IA", desc: "Prompt listo y MCP para ChatGPT, Claude y Cursor.", action: () => setAiModalOpen(true), icon: <IconSparkles size={17} /> },
        { title: "Crear formulario propio", desc: "Editor visual con reglas y publicación en vivo.", to: "/builder?mode=blank", icon: <IconSliders size={17} /> },
      ];
    }
    return [
      { title: "检索全球表单目录", desc: "按意图或表号查找签证、税务、司法与企业模板。", to: "/catalog", icon: <IconCompass size={17} /> },
      { title: "双助手模拟演练", desc: "用虚构样例预演填报与纠错，零真实提交风险。", to: "/simulate/us-ds160", icon: <IconPlay size={16} /> },
      { title: "交给我的 AI 填写", desc: "一键复制提示词或接入 Claude / Cursor MCP。", action: () => setAiModalOpen(true), icon: <IconSparkles size={17} /> },
      { title: "创建与发布新表单", desc: "可视化拖拽字段与条件规则，一键生成收件链接。", to: "/builder?mode=blank", icon: <IconSliders size={17} /> },
    ];
  }, [locale]);

  return (
    <div className="a2a-wide-page" data-testid="g04-home-page">
      <CatalogNavHeader
        active="home"
        connectionMode={snapshot.connectionMode}
        mirrorOrigin={snapshot.mirrorOrigin}
        onNavigate={onNavigate}
      />

      {/* Focused, Clean Hero Search Panel */}
      <section className="a2a-search-panel" aria-labelledby="home-search-heading">
        <div className="a2a-stack" style={{ gap: "8px" }}>
          <div className="a2a-row-between">
            <h1 id="home-search-heading">{t("catalog.home.heading")}</h1>
            <div className="a2a-row" style={{ gap: "8px" }}>
              <Button
                variant="secondary"
                size="sm"
                data-testid="home-open-relocation"
                onClick={() => navigatePath("/f/relocation", onNavigate)}
              >
                {t("home.openDemo")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                data-testid="home-open-contribute"
                onClick={() => setContribOpen(true)}
              >
                <IconPlus size={14} />
                <span>{t("catalog.nav.contribute")}</span>
              </Button>
            </div>
          </div>
          <p style={{ color: "var(--muted)", maxWidth: "78ch" }}>{t("catalog.home.lead")}</p>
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
            <IconSearch size={16} />
            <span>{t("catalog.home.searchAction")}</span>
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

        <div className="a2a-row" style={{ gap: "6px" }}>
          <span className="a2a-small" style={{ fontWeight: 600, marginRight: "4px" }}>
            {t("catalog.home.quickPrompts")}:
          </span>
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
      </section>

      {statusMsg ? (
        <div role="status" className="a2a-alert a2a-alert-success">
          <div className="a2a-alert-title">{statusMsg}</div>
        </div>
      ) : null}

      {/* 4 Core Product Pillars */}
      <div className="a2a-feature-pillars">
        {pillarText.map((p) => (
          <button
            key={p.title}
            type="button"
            className="a2a-pillar-card"
            data-testid={p.to?.startsWith("/builder") ? "home-create-blank" : undefined}
            onClick={() => (p.action ? p.action() : navigatePath(p.to!, onNavigate))}
          >
            <span className="a2a-pillar-icon">{p.icon}</span>
            <strong style={{ fontSize: "0.95rem" }}>{p.title}</strong>
            <span className="a2a-small">{p.desc}</span>
          </button>
        ))}
      </div>

      {/* Featured Reusable Templates (Clean header + flush-left unified filter strip + aligned 3-col cards) */}
      <Card
        title={t("catalog.home.popularTitle")}
        actions={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigatePath("/catalog", onNavigate)}
          >
            {t("catalog.home.viewAllCatalog")} →
          </Button>
        }
      >
        <div className="a2a-filter-strip">
          <div className="a2a-filter-row">
            <span className="a2a-filter-label">{t("catalog.filter.country")}</span>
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
          <div className="a2a-filter-row">
            <span className="a2a-filter-label">{t("catalog.filter.category")}</span>
            {TOP_CATEGORIES.map((cat) => (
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

        <div className="a2a-grid-3">
          {featuredTemplates.map((item) => {
            const itemTitle = resolveLocalizedText(item.localizedTitles ?? item.title, locale).text;
            return (
              <article key={item.id} className="a2a-resource-card">
                <div className="a2a-stack" style={{ gap: "8px", flex: 1 }}>
                  <ResourceStatusBadges item={item} compact />
                  <h3>
                    <a
                      href={`/catalog/${item.id}`}
                      style={{ color: "var(--ink)", textDecoration: "none" }}
                      onClick={(e) => {
                        e.preventDefault();
                        navigatePath(`/catalog/${item.id}`, onNavigate);
                      }}
                    >
                      {itemTitle}
                    </a>
                  </h3>
                  <p className="a2a-small a2a-clamp-3">
                    {resolveLocalizedText(item.purpose, locale).text}
                  </p>
                  <p className="a2a-meta-line">
                    {item.code ? <span className="a2a-mono">{item.code} · </span> : null}
                    {t(`catalog.country.${item.country}`)} · {getLanguageDisplayName(item.lang, locale)} · v{item.version}
                  </p>
                </div>
                <div className="a2a-row-between" style={{ paddingTop: "4px" }}>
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
            );
          })}
        </div>
      </Card>

      {/* 13 Interactive Simulation Scenarios (Compact Grid) */}
      <Card
        title={t("catalog.home.practiceLabTitle")}
        subtitle={t("catalog.home.practiceLabDesc")}
        actions={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigatePath("/downloads", onNavigate)}
          >
            <IconDownload size={14} />
            <span>{t("catalog.nav.downloads")}</span>
          </Button>
        }
      >
        <div className="a2a-grid-3">
          {ALL_SIMULATION_SCENARIOS.map((sc) => (
            <article key={sc.scenarioId} className="a2a-resource-card" style={{ padding: "12px 14px", gap: "8px" }}>
              <div className="a2a-stack" style={{ gap: "4px" }}>
                <div className="a2a-row-between">
                  <Badge tone={sc.publicAffairsPracticeOnly ? "attention" : "info"}>
                    {t(`catalog.country.${sc.jurisdiction}`)} · {t(`catalog.category.${sc.category}`)}
                  </Badge>
                </div>
                <h3 style={{ fontSize: "0.95rem" }}>{resolveLocalizedText(sc.title, locale).text}</h3>
              </div>
              <div className="a2a-row-between">
                <Button
                  variant="secondary"
                  size="sm"
                  data-testid={`home-sim-${sc.scenarioId}`}
                  onClick={() => navigatePath(`/simulate/${sc.scenarioId}`, onNavigate)}
                >
                  <IconPlay size={12} />
                  <span>{t("catalog.action.simulate")}</span>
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

      <ContributionModal
        open={contribOpen}
        client={client}
        onClose={() => setContribOpen(false)}
        onSubmitted={() => setSnapshot(client.getSnapshot())}
      />

      <AiHandoffModal
        open={aiModalOpen}
        onClose={() => setAiModalOpen(false)}
        pageUrl={typeof window !== "undefined" ? window.location.origin : "https://a2aform.com"}
        title="A2A Form Global Form Platform"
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
