import { msg } from "./assist/words";
import { interpret } from "./assist/interpret";
import { Guide } from "./assist/Guide";
import React, { useEffect, useMemo, useState } from "react";
import {
  LOCALE_NATIVE_NAMES,
  getLanguageDisplayName,
  resolveLocalizedText,
  useI18n,
} from "../i18n";
import { AiAssistPanel, GenericFormRenderer } from "../applicant";
import { AlertBanner, Badge, Button, Card, DiffTable, Modal } from "../ui";
import { IconArrowLeft, IconBookmark, IconPlus, IconSparkles } from "../ui/Icons";
import { AiHandoffModal } from "./AiHandoffModal";
import { CatalogI18nBridge } from "./CatalogI18nBridge";
import { CatalogNavHeader, navigatePath } from "./CatalogNavHeader";
import { ShareLink } from "./ShareLink";
import { catalogReturnPath, openDetail } from "./catalogLocation";
import { ContributionModal } from "./ContributionModal";
import { AllowedActionButtons, ResourceStatusBadges } from "./ResourceBadges";
import { getSharedCatalogClient, triggerBrowserDownload, type CatalogClient } from "./client";
import type { CatalogDataSourceMode, CatalogEntryDetail } from "./types";

export interface CatalogDetailPageProps {
  resourceId: string;
  onNavigate?: (to: string) => void;
  client?: CatalogClient;
}

function CatalogDetailPageInner({
  resourceId,
  onNavigate,
  client: injectedClient,
}: CatalogDetailPageProps): React.ReactElement {
  const { locale, t, formatDateTime, formatBytes } = useI18n();
  const client = useMemo(() => injectedClient ?? getSharedCatalogClient(), [injectedClient]);
  const [snapshot, setSnapshot] = useState(() => client.getSnapshot());
  const [dataSource, setDataSource] = useState<CatalogDataSourceMode>(
    snapshot.connectionMode === "offline" ? "offline_local" : "synthetic_fallback",
  );
  const [prepMode, setPrepMode] = useState<"self" | "ai">("self");
  const [draftValues, setDraftValues] = useState<Record<string, unknown>>({});
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [returnPath] = useState(catalogReturnPath);
  const [loading, setLoading] = useState(true);
  const [contribOpen, setContribOpen] = useState(false);
  const [contribKind, setContribKind] = useState<"translation" | "correction">("translation");
  const [reportTrigger, setReportTrigger] = useState<HTMLButtonElement | null>(null);
  const [reportNote, setReportNote] = useState("");
  const [aiModalOpen, setAiModalOpen] = useState(false);

  const allItems = useMemo(
    () => client.getAllLocalEntries(),
    [client, snapshot.connectionMode, snapshot.installedTemplates],
  );
  const [resolvedRemoteItem, setResolvedRemoteItem] = useState<CatalogEntryDetail | null>(null);
  const item: CatalogEntryDetail | null = useMemo(() => {
    const direct = allItems.find((i) => i.id === resourceId);
    if (direct) return direct;
    const stripped = resourceId.replace(/^raw-/, "").replace(/-form$/, "").replace(/^global-/, "");
    return (
      allItems.find(
        (i) =>
          i.id === stripped ||
          i.aliases?.some(
            (a) => a.toLowerCase() === resourceId.toLowerCase() || a.toLowerCase() === stripped.toLowerCase(),
          ),
      ) ?? resolvedRemoteItem
    );
  }, [allItems, resourceId, resolvedRemoteItem]);

  useEffect(() => {
    let cancelled = false;
    void client.getItemDetail(resourceId).then((res) => {
      if (!cancelled) {
        if (res.item) setResolvedRemoteItem(res.item);
        setLoading(false);
        setDataSource(res.dataSource);
        setSnapshot(client.getSnapshot());
      }
    });
    return () => {
      cancelled = true;
    };
  }, [client, resourceId]);

  const itemId = item?.id;
  useEffect(() => {
    if (itemId) client.recordRecentlyViewed(itemId);
  }, [client, itemId]);

  if (!item && loading) return <p role="status">{t("common.loading")}</p>;

  if (!item) {
    return (
      <div className="a2a-wide-page" data-testid="catalog-detail-notfound">
        <CatalogNavHeader
          active="catalog"
          connectionMode={snapshot.connectionMode}
          dataSource={dataSource}
          onNavigate={onNavigate}
        />
        <Card title={t("catalog.detail.notFoundTitle")} subtitle={t("catalog.detail.notFoundBody")}>
          <Button variant="primary" onClick={() => navigatePath(returnPath, onNavigate)}>
            {t("catalog.detail.backToCatalog")}
          </Button>
        </Card>
      </div>
    );
  }

  const title = resolveLocalizedText(item.localizedTitles ?? item.title, locale).text;
  const purpose = resolveLocalizedText(item.purpose, locale).text;
  const advice = !item.requiredMaterials.length && !item.fillingSteps.length && !item.commonMistakes.length &&
    item.reviewStatus === "verified" && !item.isDeprecated && item.sourceUrl
      ? interpret(item.sourceUrl, locale) : undefined;
  const audience = resolveLocalizedText(item.audience, locale).text;
  const isFav = snapshot.favorites.includes(item.id);
  const relatedItems = item.relatedIds
    .map((id) => allItems.find((x) => x.id === id))
    .filter((x): x is CatalogEntryDetail => Boolean(x));

  const rightsRows = [
    { key: "index", label: t("catalog.detail.rightIndex"), allowed: item.license.indexAllowed },
    {
      key: "redist",
      label: t("catalog.detail.rightRedistribute"),
      allowed: item.license.redistributeOriginalAllowed,
    },
    {
      key: "reuse",
      label: t("catalog.detail.rightTemplateReuse"),
      allowed: item.license.templateReuseAllowed,
    },
    {
      key: "deriv",
      label: t("catalog.detail.rightDerivative"),
      allowed: item.license.derivativeAllowed,
    },
    {
      key: "trans",
      label: t("catalog.detail.rightTranslation"),
      allowed: item.license.translationAllowed,
    },
    {
      key: "intake",
      label: t("catalog.detail.rightOfficialIntake"),
      allowed: Boolean(item.isOfficialInstance && item.allowedActions.includes("official_intake")),
    },
  ];

  const handleDownload = (target: CatalogEntryDetail) => {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const bundle = client.downloadSingleTemplate(target.id);
      const rawJson = JSON.stringify(bundle, null, 2);
      client.importOfflinePack(rawJson);
      triggerBrowserDownload(`${target.id}-v${target.version}.a2aform.json`, rawJson);
      setSnapshot(client.getSnapshot());
      setStatusMsg(t("catalog.detail.downloadedSuccess", { version: target.version }));
    } catch {
      setErrorMsg(t("catalog.detail.downloadBlocked"));
    }
  };

  const handleClone = (target: CatalogEntryDetail) => {
    setErrorMsg(null);
    client.cloneTemplateLocally(target.id);
    setSnapshot(client.getSnapshot());
    navigatePath(`/builder/${encodeURIComponent(target.id)}`, onNavigate);
  };

  const formUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/catalog/${item.id}`
      : `https://forms.example.org/catalog/${item.id}`;

  return (
    <div className="a2a-wide-page a2a-detail" data-testid={`g04-detail-${item.id}`}>
      <CatalogNavHeader
        active="catalog"
        connectionMode={snapshot.connectionMode}
        mirrorOrigin={snapshot.mirrorOrigin}
        dataSource={dataSource}
        onNavigate={onNavigate}
        onOpenContribute={() => {
          setContribKind("translation");
          setContribOpen(true);
        }}
      />

      <div className="a2a-row-between a2a-detail-tools">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => navigatePath(returnPath, onNavigate)}
        >
          <IconArrowLeft /> {t("catalog.detail.backToCatalog")}
        </Button>
        <div className="a2a-row">
          <Button variant="ghost" size="sm" onClick={() => setAiModalOpen(true)}>
            <IconSparkles size={14} />
            <span>{msg(locale)("ai")}</span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setContribKind("translation");
              setContribOpen(true);
            }}
          >
            <IconPlus size={14} />
            <span>{t("catalog.nav.contribute")}</span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            aria-pressed={isFav}
            onClick={() => {
              client.toggleFavorite(item.id);
              setSnapshot(client.getSnapshot());
            }}
          >
            <IconBookmark size={16} /> {t(isFav ? "catalog.action.unfavorite" : "catalog.action.favorite")}
          </Button>
          <ShareLink id={item.id} />
        </div>
      </div>

      {/* Header & Actions */}
      <Card>
        <div className="a2a-stack">
          <ResourceStatusBadges item={item} compact />
          <h1>{title}</h1>
          {purpose && purpose!==title && <p>{purpose}</p>}
          <p className="a2a-small">
            {t("catalog.detail.uiVsSourceLang", {
              uiLang: LOCALE_NATIVE_NAMES[locale],
              sourceLang: getLanguageDisplayName(item.lang, locale),
            })}
          </p>

          {item.reviewStatus === "historical" || item.isDeprecated ? (
            <AlertBanner
              tone="danger"
              title={t("catalog.detail.historicalWarning", {
                year: item.applicableYear ?? "—",
              })}
            />
          ) : null}

          {item.license.reusePolicy === "practice_only" ? (
            <AlertBanner tone="attention" title={t("catalog.sim.publicAffairsBanner")} />
          ) : null}

          {item.evidenceNote ? (
            <AlertBanner
              tone="success"
              title={resolveLocalizedText(item.evidenceNote, locale).text}
            />
          ) : null}

          {item.allowedActions.includes("download_blank") ? (
            <p className="a2a-small a2a-mono">
              {t("catalog.detail.downloadDisclosure", {
                format: item.fileFormat ?? "a2aform.template.v1+json",
                size: item.estimatedBytes == null ? "—" : formatBytes(item.estimatedBytes),
                source: item.sourceOrigin,
                license: item.license.spdxId ?? item.license.reusePolicy,
                version: item.version,
              })}
            </p>
          ) : item.license.reusePolicy === "index_only" ? (
            <AlertBanner tone="info" title={t("catalog.detail.downloadBlocked")} />
          ) : null}

          <div className="a2a-row">
            <AllowedActionButtons
              item={item}
              onNavigate={(to) => navigatePath(to, onNavigate)}
              onDownload={handleDownload}
              onClone={handleClone}
            />
            {!item.definition && !item.isDeprecated && item.reviewStatus === "verified" && (
              <Button variant="secondary" onClick={() => navigatePath("/", onNavigate)}>{msg(locale)("assist")}</Button>
            )}
            {item.definition && (
              <Button variant="ghost" onClick={() => {
                const prep = document.getElementById("catalog-preparation");
                prep?.querySelector("button")?.focus({ preventScroll: true });
                prep?.scrollIntoView({ block: "start" });
              }}>
                {t("catalog.detail.tryNowTitle")} ↓
              </Button>
            )}
          </div>
        </div>
      </Card>

      {statusMsg ? <AlertBanner tone="success" role="status" title={statusMsg} /> : null}
      {errorMsg ? <AlertBanner tone="danger" role="alert" title={errorMsg} /> : null}

      {advice && advice.items.length > 0 && (
        <Card><div className="help-root">
          <Guide result={{ ...advice, sourceUrl: undefined, scenarioId: undefined, query: "" }}
            showTitle={false} go={to=>navigatePath(to,onNavigate)}/>
        </div></Card>
      )}

      {/* Materials, Steps, Common Mistakes */}
      {(item.requiredMaterials.length > 0 || item.fillingSteps.length > 0 || item.commonMistakes.length > 0) && (
        <div className="a2a-grid-3">
          {item.requiredMaterials.length > 0 && <Card title={t("catalog.detail.materials")}>
            <ul style={{ margin: 0, paddingLeft: "20px" }}>
              {item.requiredMaterials.map((m, idx) => (
                <li key={idx} className="a2a-small" style={{ marginBottom: "6px" }}>
                  {resolveLocalizedText(m, locale).text}
                </li>
              ))}
            </ul>
          </Card>}
          {item.fillingSteps.length > 0 && <Card title={t("catalog.detail.steps")}>
            <ol style={{ margin: 0, paddingLeft: "20px" }}>
              {item.fillingSteps.map((s, idx) => (
                <li key={idx} className="a2a-small" style={{ marginBottom: "6px" }}>
                  {resolveLocalizedText(s, locale).text}
                </li>
              ))}
            </ol>
          </Card>}
          {item.commonMistakes.length > 0 && <Card title={t("catalog.detail.mistakes")}>
            <ul style={{ margin: 0, paddingLeft: "20px" }}>
              {item.commonMistakes.map((m, idx) => (
                <li key={idx} className="a2a-small" style={{ marginBottom: "6px" }}>
                  {resolveLocalizedText(m, locale).text}
                </li>
              ))}
            </ul>
          </Card>}
        </div>
      )}

      {/* Interactive Mode A / Mode B Try-It Workbench (Zero Formal Side Effects) */}
      {item.definition ? (
        <Card id="catalog-preparation" title={t("catalog.detail.tryNowTitle")}>
          <div className="a2a-tabs" role="group" aria-label={t("catalog.mode.label")}>
            <button
              type="button"
              aria-pressed={prepMode === "self"}
              className="a2a-tab"
              onClick={() => setPrepMode("self")}
            >
              {t("catalog.mode.self")}
            </button>
            <button
              type="button"
              aria-pressed={prepMode === "ai"}
              className="a2a-tab"
              onClick={() => setPrepMode("ai")}
            >
              {t("catalog.mode.ai")}
            </button>
            {item.allowedActions.includes("simulate") && item.simulationScenarioId ? (
              <button
                type="button"
                className="a2a-tab"
                onClick={() => navigatePath(`/simulate/${item.simulationScenarioId}`, onNavigate)}
              >
                {t("catalog.mode.dual")} →
              </button>
            ) : null}
          </div>

          {prepMode === "self" ? (
            <GenericFormRenderer
              definition={item.definition}
              values={draftValues}
              practiceOnly
              allowFormalSubmit={false}
              onChangeValues={setDraftValues}
            />
          ) : (
            <AiAssistPanel
              definition={item.definition}
              formUrl={formUrl}
              currentValues={draftValues}
              onApplyPatch={(patch) => setDraftValues((prev) => ({ ...prev, ...patch }))}
            />
          )}
        </Card>
      ) : null}

      <details className="help-meta">
      <summary>{t("catalog.detail.overview")} · {t("catalog.detail.licenseMatrix")}</summary>
      <div className="a2a-grid-2">
        <Card title={t("catalog.detail.overview")}>
          <dl className="a2a-dl">
            <dt className="a2a-dt">{t("catalog.detail.originalName")}</dt>
            <dd className="a2a-dd">{item.originalTitle}</dd>

            {item.code ? (
              <>
                <dt className="a2a-dt">{t("catalog.detail.formCode")}</dt>
                <dd className="a2a-dd a2a-mono">{item.code}</dd>
              </>
            ) : null}

            <dt className="a2a-dt">{t("catalog.detail.audience")}</dt>
            <dd className="a2a-dd">{audience}</dd>

            <dt className="a2a-dt">{t("catalog.detail.jurisdictionYear")}</dt>
            <dd className="a2a-dd">
              {t(`catalog.country.${item.country}`)}
              {item.applicableYear ? ` · ${item.applicableYear}` : ""}
            </dd>

            <dt className="a2a-dt">{t("catalog.detail.publisher")}</dt>
            <dd className="a2a-dd">{item.publisher ?? item.sourceOrigin}</dd>

            <dt className="a2a-dt">{t("catalog.detail.sourceOrigin")}</dt>
            <dd className="a2a-dd a2a-mono">
              {item.sourceUrl ? (
                <a href={item.sourceUrl} target="_blank" rel="noopener noreferrer">
                  {item.sourceUrl}
                </a>
              ) : (
                item.sourceOrigin
              )}
            </dd>

            {item.checkedAt ? (
              <>
                <dt className="a2a-dt">{t("catalog.detail.checkedAt")}</dt>
                <dd className="a2a-dd a2a-tabular">{formatDateTime(item.checkedAt)}</dd>
              </>
            ) : null}
          </dl>
        </Card>

        <Card title={t("catalog.detail.licenseMatrix")}>
          <div className="a2a-rights-grid">
            {rightsRows.map((row) => (
              <div key={row.key} className="a2a-right-row">
                <span className="a2a-small" style={{ fontWeight: 600 }}>
                  {row.label}
                </span>
                <Badge tone={row.allowed ? "success" : "neutral"} icon={row.allowed ? "✓" : "×"}>
                  {row.allowed ? t("catalog.detail.rightAllowed") : t("catalog.detail.rightDenied")}
                </Badge>
              </div>
            ))}
          </div>
          <div className="a2a-row" style={{ marginTop: "8px" }}>
            <Button
              variant="secondary"
              size="sm"
              data-testid="detail-report-btn"
              onClick={(event) => setReportTrigger(event.currentTarget)}
            >
              {t("catalog.detail.reportFeedback")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setContribKind("translation");
                setContribOpen(true);
              }}
            >
              {t("catalog.detail.suggestTranslation")}
            </Button>
          </div>
        </Card>
      </div>

      {/* Version History & Diff */}
      {item.versionHistory.length > 0 && <Card title={t("catalog.detail.versions")}>
        <div className="a2a-stack">
          {item.versionHistory.map((ver) => (
            <div key={ver.version} className="a2a-stack" style={{ gap: "6px" }}>
              <div className="a2a-row">
                <strong className="a2a-mono">v{ver.version}</strong>
                <span className="a2a-small a2a-tabular">{ver.date}</span>
                <Badge tone={ver.status === "current" ? "success" : "neutral"}>
                  {ver.status === "current"
                    ? t("catalog.status.verified")
                    : t("catalog.status.historical")}
                </Badge>
              </div>
              <p className="a2a-small">{resolveLocalizedText(ver.summary, locale).text}</p>
              {ver.changes && ver.changes.length > 0 ? (
                <DiffTable
                  fieldHeader={t("paste.colField")}
                  currentHeader={t("paste.colCurrent")}
                  incomingHeader={t("paste.colIncoming")}
                  rows={ver.changes.map((ch) => ({
                    key: ch.path,
                    label: `${ch.path} (${ch.kind})`,
                    currentValue: ch.before ? JSON.stringify(ch.before) : t("common.none"),
                    incomingValue: ch.summary,
                    selected: false,
                    isOverwrite: ch.breaking,
                  }))}
                />
              ) : null}
            </div>
          ))}
        </div>
      </Card>}
      </details>

      {/* Related Templates & Linked Guides */}
      {relatedItems.length > 0 ? (
        <Card title={t("catalog.detail.related")}>
          <div className="a2a-grid-2">
            {relatedItems.map((rel) => (
              <div key={rel.id} className="a2a-resource-card">
                <div className="a2a-stack" style={{ gap: "6px" }}>
                  <ResourceStatusBadges item={rel} />
                  <strong>{resolveLocalizedText(rel.localizedTitles ?? rel.title, locale).text}</strong>
                  <p className="a2a-small">{resolveLocalizedText(rel.purpose, locale).text}</p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => openDetail(rel.id, onNavigate, returnPath)}
                >
                  {t("catalog.action.viewDetail")}
                </Button>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {/* Feedback / Broken Link Modal */}
      <Modal
        open={reportTrigger !== null}
        returnFocusTo={reportTrigger}
        title={t("catalog.detail.reportFeedback")}
        onClose={() => setReportTrigger(null)}
        footer={
          <>
            <Button
              variant="primary"
              disabled={!reportNote.trim()}
              onClick={() => {
                if (reportNote.trim()) {
                  client.recordFeedbackReport(item.id, "broken_link", reportNote);
                  setReportNote("");
                  setReportTrigger(null);
                  setStatusMsg(t("catalog.contribute.receiptTitle"));
                }
              }}
            >
              {t("catalog.contribute.submitConfirm")}
            </Button>
            <Button variant="secondary" onClick={() => setReportTrigger(null)}>
              {t("action.cancel")}
            </Button>
          </>
        }
      >
        <div className="a2a-field">
          <label className="a2a-label" htmlFor="detail-report-note">
            {t("catalog.contribute.purposeField")}
          </label>
          <textarea
            id="detail-report-note"
            className="a2a-textarea"
            rows={4}
            value={reportNote}
            onChange={(e) => setReportNote(e.target.value)}
          />
        </div>
      </Modal>

      <ContributionModal
        open={contribOpen}
        client={client}
        initialKind={contribKind}
        initialTitle={title}
        initialSourceUrl={item.sourceUrl ?? ""}
        initialCategory={item.category}
        initialJurisdiction={item.country}
        onClose={() => setContribOpen(false)}
        onSubmitted={() => setSnapshot(client.getSnapshot())}
      />

      <AiHandoffModal
        open={aiModalOpen}
        onClose={() => setAiModalOpen(false)}
        pageUrl={formUrl}
        title={title}
        purpose={purpose}
        definition={item.definition}
      />
    </div>
  );
}

export function CatalogDetailPage(props: CatalogDetailPageProps): React.ReactElement {
  return (
    <CatalogI18nBridge>
      <CatalogDetailPageInner key={props.resourceId} {...props} />
    </CatalogI18nBridge>
  );
}
