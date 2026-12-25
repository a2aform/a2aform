import React, { useMemo, useState } from "react";
import type { VersionDiffReport } from "@a2aform/contracts";
import { GenericFormRenderer } from "../applicant";
import { resolveLocalizedText, useI18n } from "../i18n";
import { AlertBanner, Badge, Button, Card, DiffTable } from "../ui";
import { IconPlus } from "../ui/Icons";
import { CatalogI18nBridge } from "./CatalogI18nBridge";
import { CatalogNavHeader, navigatePath } from "./CatalogNavHeader";
import { ContributionModal } from "./ContributionModal";
import { getSharedCatalogClient, type CatalogClient } from "./client";
import { SYNTHETIC_CATALOG_ITEMS } from "./seed-data";
import type {
  CatalogConnectionMode,
  InstalledTemplateRecord,
  SignedOfflineBundle,
} from "./types";

export interface OfflineDownloadsPageProps {
  onNavigate?: (to: string) => void;
  client?: CatalogClient;
}

function triggerJsonFileDownload(fileName: string, jsonText: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) {
    return;
  }
  try {
    const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  } catch {
    // Headless / restricted browser fallback
  }
}

function OfflineDownloadsPageInner({
  onNavigate,
  client: injectedClient,
}: OfflineDownloadsPageProps): React.ReactElement {
  const { locale, t, formatDateTime, formatBytes } = useI18n();
  const client = useMemo(() => injectedClient ?? getSharedCatalogClient(), [injectedClient]);
  const [snapshot, setSnapshot] = useState(() => client.getSnapshot());
  const [selectedMode, setSelectedMode] = useState<CatalogConnectionMode>(snapshot.connectionMode);
  const [mirrorUrl, setMirrorUrl] = useState<string>(snapshot.mirrorOrigin);
  const [packCountry, setPackCountry] = useState<string>("GLOBAL");
  const [packCategory, setPackCategory] = useState<string>("hr");
  const [importText, setImportText] = useState<string>("");
  const [lastExported, setLastExported] = useState<SignedOfflineBundle | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeDiff, setActiveDiff] = useState<{
    local: InstalledTemplateRecord;
    diff: VersionDiffReport;
  } | null>(null);
  const [offlineTryTpl, setOfflineTryTpl] = useState<InstalledTemplateRecord | null>(null);
  const [offlineTryValues, setOfflineTryValues] = useState<Record<string, unknown>>({});
  const [contribOpen, setContribOpen] = useState(false);

  const downloadableItems = useMemo(
    () =>
      SYNTHETIC_CATALOG_ITEMS.filter(
        (i) => i.allowedActions.includes("download_blank") && !i.isDeprecated,
      ),
    [],
  );

  const indexOnlyItems = useMemo(
    () =>
      SYNTHETIC_CATALOG_ITEMS.filter(
        (i) => i.license.reusePolicy === "index_only" && !i.isDeprecated && i.reviewStatus !== "historical",
      ),
    [],
  );

  const handleApplyConnection = () => {
    const next = client.setConnectionMode(selectedMode, mirrorUrl);
    setSnapshot(next);
    setStatusMsg(
      selectedMode === "offline"
        ? t("catalog.source.offlineActive")
        : selectedMode === "mirror"
          ? t("catalog.source.mirrorApi", { origin: next.mirrorOrigin })
          : t("catalog.source.liveApi"),
    );
    setErrorMsg(null);
  };

  const handleExportPack = (
    kind: "full_catalog" | "jurisdiction_pack" | "category_pack" | "single_template",
    opts?: { country?: string; category?: string; templateId?: string },
  ) => {
    setErrorMsg(null);
    const bundle = client.exportOfflinePack(kind, opts);
    const json = JSON.stringify(bundle, null, 2);
    setLastExported(bundle);
    setImportText(json);
    triggerJsonFileDownload(`${bundle.packageId}.json`, json);
    setStatusMsg(
      t("catalog.detail.downloadedSuccess", {
        version: `${bundle.packageVersion} (${bundle.templates.length})`,
      }),
    );
  };

  const handleImportBundle = (raw?: string) => {
    setStatusMsg(null);
    setErrorMsg(null);
    const text = raw ?? importText;
    const res = client.importOfflinePack(text);
    setSnapshot(client.getSnapshot());
    if (res.ok) {
      setStatusMsg(t("catalog.downloads.importSuccess", { count: res.installedCount }));
    } else {
      setErrorMsg(t("catalog.downloads.importFailed", { reason: res.reason }));
    }
  };

  const handleTestCorruptBundle = () => {
    const corrupt = JSON.stringify(
      {
        formatVersion: "a2aform.package.v1",
        packageId: "pkg_corrupt_test",
        schemaVersion: "1.0.0",
        keyId: "a2aform-root-2026-01",
        signature: "ed25519:invalid-signature",
        contentDigest: "sha256:tampered-digest-mismatch",
        templates: [{ id: "tampered", version: "1.0.0" }],
      },
      null,
      2,
    );
    setImportText(corrupt);
    handleImportBundle(corrupt);
  };

  return (
    <div className="a2a-wide-page" data-testid="g04-downloads-page">
      <CatalogNavHeader
        active="downloads"
        connectionMode={snapshot.connectionMode}
        mirrorOrigin={snapshot.mirrorOrigin}
        dataSource={snapshot.connectionMode === "offline" ? "offline_local" : "synthetic_fallback"}
        onNavigate={onNavigate}
        onOpenContribute={() => setContribOpen(true)}
      />

      <Card>
        <div className="a2a-row-between">
          <div className="a2a-stack" style={{ gap: "4px" }}>
            <h1>{t("catalog.downloads.title")}</h1>
            <p className="a2a-small">{t("catalog.downloads.subtitle")}</p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => setContribOpen(true)}>
            <IconPlus size={14} />
            <span>{t("catalog.nav.contribute")}</span>
          </Button>
        </div>
        <p className="a2a-small a2a-tabular" data-testid="downloads-sync-status">
          {t("catalog.downloads.lastSync", {
            time: formatDateTime(snapshot.lastSyncAt),
            blocked: snapshot.blockedOutboundCount,
          })}
        </p>
      </Card>

      {statusMsg ? <AlertBanner tone="success" role="status" title={statusMsg} /> : null}
      {errorMsg ? <AlertBanner tone="danger" role="alert" title={errorMsg} /> : null}

      {/* 1. Connection Mode Selector (Online / Mirror / Air-Gapped Offline) */}
      <Card title={t("catalog.downloads.connectionTitle")}>
        <div className="a2a-row" role="radiogroup" aria-label={t("catalog.downloads.connectionTitle")}>
          {(["online", "mirror", "offline"] as const).map((m) => (
            <label key={m} className="a2a-chip" style={{ cursor: "pointer" }}>
              <input
                type="radio"
                name="catalog-connection-mode"
                value={m}
                data-testid={`conn-mode-${m}`}
                checked={selectedMode === m}
                onChange={() => setSelectedMode(m)}
              />
              <span>{t(`catalog.downloads.mode.${m}`)}</span>
            </label>
          ))}
        </div>

        {selectedMode === "mirror" ? (
          <div className="a2a-field">
            <label className="a2a-label" htmlFor="mirror-origin-input">
              {t("catalog.downloads.mirrorUrlLabel")}
            </label>
            <input
              id="mirror-origin-input"
              type="url"
              className="a2a-input a2a-mono"
              value={mirrorUrl}
              onChange={(e) => setMirrorUrl(e.target.value)}
            />
          </div>
        ) : null}

        <div className="a2a-row">
          <Button
            variant="primary"
            size="sm"
            data-testid="save-connection-btn"
            onClick={handleApplyConnection}
          >
            {t("catalog.downloads.saveConnection")}
          </Button>
        </div>
      </Card>

      {/* 2. Anonymous Pack Downloads (EX-03: Full / Country / Category / Single) */}
      <Card title={t("catalog.downloads.packsTitle")}>
        <AlertBanner tone="info" title={t("catalog.downloads.indexOnlyExcluded")} />

        <div className="a2a-grid-3">
          {/* Full Catalog Pack */}
          <div className="a2a-resource-card">
            <div className="a2a-stack" style={{ gap: "6px" }}>
              <h3>{t("catalog.downloads.packFull")}</h3>
              <p className="a2a-small a2a-mono">
                a2aform.package.v1 · Apache-2.0 · {downloadableItems.length} items
              </p>
            </div>
            <Button
              variant="primary"
              size="sm"
              data-testid="download-full-pack-btn"
              onClick={() => handleExportPack("full_catalog")}
            >
              {t("catalog.downloads.downloadPackBtn", { count: downloadableItems.length })}
            </Button>
          </div>

          {/* Country Pack */}
          <div className="a2a-resource-card">
            <div className="a2a-stack" style={{ gap: "6px" }}>
              <h3>{t("catalog.downloads.packCountry")}</h3>
              <select
                className="a2a-select"
                aria-label={t("catalog.downloads.packCountry")}
                value={packCountry}
                onChange={(e) => setPackCountry(e.target.value)}
              >
                <option value="GLOBAL">{t("catalog.country.GLOBAL")}</option>
                <option value="US">{t("catalog.country.US")}</option>
                <option value="CN">{t("catalog.country.CN")}</option>
              </select>
            </div>
            <Button
              variant="secondary"
              size="sm"
              data-testid="download-country-pack-btn"
              onClick={() => handleExportPack("jurisdiction_pack", { country: packCountry })}
            >
              {t("catalog.downloads.downloadPackBtn", {
                count: downloadableItems.filter((i) => i.country === packCountry).length,
              })}
            </Button>
          </div>

          {/* Category Pack */}
          <div className="a2a-resource-card">
            <div className="a2a-stack" style={{ gap: "6px" }}>
              <h3>{t("catalog.downloads.packCategory")}</h3>
              <select
                className="a2a-select"
                aria-label={t("catalog.downloads.packCategory")}
                value={packCategory}
                onChange={(e) => setPackCategory(e.target.value)}
              >
                <option value="hr">{t("catalog.category.hr")}</option>
                <option value="procurement">{t("catalog.category.procurement")}</option>
                <option value="finance">{t("catalog.category.finance")}</option>
                <option value="education">{t("catalog.category.education")}</option>
                <option value="community">{t("catalog.category.community")}</option>
                <option value="medical">{t("catalog.category.medical")}</option>
              </select>
            </div>
            <Button
              variant="secondary"
              size="sm"
              data-testid="download-category-pack-btn"
              onClick={() => handleExportPack("category_pack", { category: packCategory })}
            >
              {t("catalog.downloads.downloadPackBtn", {
                count: downloadableItems.filter((i) => i.category === packCategory).length,
              })}
            </Button>
          </div>
        </div>

        {/* Single Templates Table (with size/type/source/license/version transparency!) */}
        <h3 style={{ marginTop: "8px" }}>{t("catalog.downloads.packSingle")}</h3>
        <div className="a2a-table-wrap">
          <table className="a2a-table">
            <thead>
              <tr>
                <th>{t("admin.col.form")}</th>
                <th>{t("catalog.detail.licenseMatrix")}</th>
                <th>{t("catalog.detail.sourceOrigin")}</th>
                <th>{t("admin.col.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {downloadableItems.map((item) => (
                <tr key={item.id}>
                  <td>
                    <strong>{resolveLocalizedText(item.localizedTitles ?? item.title, locale).text}</strong>
                    <div className="a2a-small a2a-mono">
                      v{item.version} · {formatBytes(item.estimatedBytes ?? 14336)}
                    </div>
                  </td>
                  <td>
                    <Badge tone="success">{item.license.spdxId ?? item.license.reusePolicy}</Badge>
                  </td>
                  <td className="a2a-mono">{item.sourceOrigin}</td>
                  <td>
                    <Button
                      variant="secondary"
                      size="sm"
                      data-testid={`dl-single-${item.id}`}
                      onClick={() => handleExportPack("single_template", { templateId: item.id })}
                    >
                      {t("catalog.action.downloadBlank")}
                    </Button>
                  </td>
                </tr>
              ))}
              {indexOnlyItems.slice(0, 2).map((item) => (
                <tr key={item.id} data-testid={`dl-blocked-${item.id}`}>
                  <td>
                    <strong>{resolveLocalizedText(item.localizedTitles ?? item.title, locale).text}</strong>
                    <div className="a2a-small">{t("catalog.badge.indexOnly")}</div>
                  </td>
                  <td>
                    <Badge tone="neutral">{item.license.reusePolicy}</Badge>
                  </td>
                  <td className="a2a-mono">{item.sourceOrigin}</td>
                  <td>
                    {item.sourceUrl ? (
                      <a
                        className="a2a-btn a2a-btn-ghost a2a-btn-sm"
                        href={item.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {t("catalog.action.viewSource")} ↗
                      </a>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {lastExported ? (
          <p className="a2a-small a2a-mono" data-testid="last-exported-digest">
            {lastExported.packageId} · {lastExported.contentDigest} · {lastExported.signature}
          </p>
        ) : null}
      </Card>

      {/* 3. Offline Package Import (Atomic Verify & Rollback) */}
      <Card title={t("catalog.downloads.importTitle")} subtitle={t("catalog.downloads.importHelp")}>
        <div className="a2a-row">
          <label className="a2a-btn a2a-btn-secondary a2a-btn-sm a2a-file-input-wrap">
            <span>{t("catalog.downloads.importFile")}</span>
            <input
              type="file"
              accept="application/json,.json"
              className="a2a-file-input"
              aria-label={t("catalog.downloads.importFile")}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                void file.text().then((txt) => setImportText(txt));
                e.target.value = "";
              }}
            />
          </label>
          <Button
            variant="ghost"
            size="sm"
            data-testid="test-corrupt-bundle-btn"
            onClick={handleTestCorruptBundle}
          >
            {t("catalog.downloads.importLoadCorrupt")}
          </Button>
        </div>

        <div className="a2a-field">
          <label className="a2a-label" htmlFor="offline-bundle-json">
            {t("catalog.downloads.importPaste")}
          </label>
          <textarea
            id="offline-bundle-json"
            data-testid="offline-bundle-textarea"
            className="a2a-textarea a2a-mono"
            rows={5}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
          />
        </div>

        <div className="a2a-row">
          <Button
            variant="primary"
            data-testid="offline-import-submit"
            onClick={() => handleImportBundle()}
          >
            {t("catalog.downloads.importAction")}
          </Button>
        </div>
      </Card>

      {/* 4. Installed Local Templates, Diff Compare & Selective Fork-Safe Upgrade (EX-07) */}
      <Card title={t("catalog.downloads.installedTitle")}>
        <div className="a2a-stack" data-testid="installed-templates-list">
          {snapshot.installedTemplates.length === 0 ? (
            <p className="a2a-small">{t("catalog.workspace.emptySection")}</p>
          ) : null}
          {snapshot.installedTemplates.map((tpl) => {
            const diff = client.getUpstreamDiff(tpl.localId);
            const hasUpdate = Boolean(diff);
            const title = resolveLocalizedText(tpl.title, locale).text;
            return (
              <div key={tpl.localId} className="a2a-resource-card" data-testid={`installed-${tpl.templateId}`}>
                <div className="a2a-row-between">
                  <div className="a2a-stack" style={{ gap: "4px" }}>
                    <div className="a2a-row">
                      <strong>{title}</strong>
                      <Badge tone={hasUpdate ? "attention" : "success"}>
                        {hasUpdate
                          ? t("catalog.downloads.updateAvailable", { version: tpl.upstreamVersion })
                          : t("catalog.downloads.upToDate", { version: tpl.installedVersion })}
                      </Badge>
                      <Badge tone="info">
                        {t(`catalog.workspace.forkStatus.${tpl.forkMeta.forkStatus}`)}
                      </Badge>
                    </div>
                    <span className="a2a-small a2a-mono">
                      {tpl.localId} · v{tpl.installedVersion} · {tpl.sourceOrigin}
                    </span>
                    {tpl.localModifiedKeys.length > 0 ? (
                      <span className="a2a-small">
                        {tpl.localModifiedKeys.join(" · ")}
                      </span>
                    ) : null}
                  </div>

                  <div className="a2a-row">
                    {diff ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        data-testid={`preview-diff-${tpl.templateId}`}
                        onClick={() => setActiveDiff({ local: tpl, diff })}
                      >
                        {t("catalog.downloads.previewDiff")}
                      </Button>
                    ) : null}
                    <Button
                      variant="primary"
                      size="sm"
                      data-testid={`offline-try-${tpl.templateId}`}
                      onClick={() => {
                        setOfflineTryTpl(tpl);
                        const defaults: Record<string, unknown> = {};
                        for (const f of tpl.localDefinition.fields) {
                          if (f.defaultValue !== undefined) defaults[f.key] = f.defaultValue;
                        }
                        setOfflineTryValues(defaults);
                      }}
                    >
                      {t("catalog.downloads.localOnlyTry")}
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Version Diff Preview & Fork-Safe Selective Upgrade */}
        {activeDiff ? (
          <Card
            title={`${resolveLocalizedText(activeDiff.local.title, locale).text} (v${activeDiff.diff.fromVersion} → v${activeDiff.diff.toVersion})`}
            muted
          >
            <DiffTable
              fieldHeader={t("paste.colField")}
              currentHeader={`v${activeDiff.diff.fromVersion}`}
              incomingHeader={`v${activeDiff.diff.toVersion}`}
              rows={activeDiff.diff.changes.map((c) => ({
                key: c.path,
                label: `${c.path} (${c.kind})`,
                currentValue: c.before ? String(c.before) : t("common.none"),
                incomingValue: c.summary,
                selected: false,
                isOverwrite: c.breaking,
              }))}
            />
            <div className="a2a-row">
              <Button
                variant="primary"
                size="sm"
                data-testid="confirm-selective-upgrade"
                onClick={() => {
                  const upgraded = client.applySelectiveUpgrade(activeDiff.local.localId);
                  setSnapshot(client.getSnapshot());
                  if (upgraded) {
                    setStatusMsg(
                      t("catalog.downloads.upgradedNotice", {
                        title: resolveLocalizedText(upgraded.title, locale).text,
                        version: upgraded.installedVersion,
                        kept: upgraded.localModifiedKeys.join(", ") || t("common.none"),
                      }),
                    );
                  }
                  setActiveDiff(null);
                }}
              >
                {t("catalog.downloads.selectiveUpgrade")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setActiveDiff(null)}
              >
                {t("catalog.downloads.keepCurrent")}
              </Button>
            </div>
          </Card>
        ) : null}
      </Card>

      {/* Inline Offline Local Try-It Runner (Proves EX-04 zero outbound requests!) */}
      {offlineTryTpl ? (
        <Card
          title={`${t("catalog.downloads.localOnlyTry")}: ${resolveLocalizedText(offlineTryTpl.title, locale).text}`}
          actions={
            <Button variant="ghost" size="sm" onClick={() => setOfflineTryTpl(null)}>
              {t("common.close")}
            </Button>
          }
        >
          <GenericFormRenderer
            definition={offlineTryTpl.localDefinition}
            values={offlineTryValues}
            practiceOnly
            allowFormalSubmit={false}
            onChangeValues={setOfflineTryValues}
          />
        </Card>
      ) : null}

      <ContributionModal
        open={contribOpen}
        client={client}
        onClose={() => setContribOpen(false)}
        onSubmitted={() => {
          setSnapshot(client.getSnapshot());
          navigatePath("/workspace/contributions", onNavigate);
        }}
      />
    </div>
  );
}

export function OfflineDownloadsPage(props: OfflineDownloadsPageProps): React.ReactElement {
  return (
    <CatalogI18nBridge>
      <OfflineDownloadsPageInner {...props} />
    </CatalogI18nBridge>
  );
}
