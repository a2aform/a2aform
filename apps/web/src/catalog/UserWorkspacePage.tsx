import React, { useEffect, useMemo, useState } from "react";
import { FixtureApplicantClient, type AgentGrant, type Case } from "../applicant";
import { createHttpApplicantClient } from "../lib/http-applicant-client";
import { resolveLocalizedText, useI18n } from "../i18n";
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  ContributionStatusBadge,
  ReceiptCard,
  StatusBadge,
} from "../ui";
import { IconUser } from "../ui/Icons";
import { CatalogI18nBridge } from "./CatalogI18nBridge";
import { CatalogNavHeader, navigatePath } from "./CatalogNavHeader";
import { ContributionModal } from "./ContributionModal";
import { getSharedCatalogClient, type CatalogClient } from "./client";
import type { CatalogEntryDetail } from "./types";

export type WorkspaceSectionId =
  | "cases"
  | "drafts"
  | "receipts"
  | "corrections"
  | "templates"
  | "favorites"
  | "downloads"
  | "contributions"
  | "grants"
  | "notifications"
  | "recent";

const ALL_SECTIONS: WorkspaceSectionId[] = [
  "cases",
  "drafts",
  "receipts",
  "corrections",
  "templates",
  "favorites",
  "downloads",
  "contributions",
  "grants",
  "notifications",
  "recent",
];

export interface UserWorkspacePageProps {
  section?: string;
  onNavigate?: (to: string) => void;
  client?: CatalogClient;
}

function normalizeSection(section?: string): WorkspaceSectionId {
  if (section && (ALL_SECTIONS as string[]).includes(section)) {
    return section as WorkspaceSectionId;
  }
  return "cases";
}

function UserWorkspacePageInner({
  section,
  onNavigate,
  client: injectedClient,
}: UserWorkspacePageProps): React.ReactElement {
  const { locale, t, formatDateTime } = useI18n();
  const catalogClient = useMemo(() => injectedClient ?? getSharedCatalogClient(), [injectedClient]);
  const applicantClient = useMemo(
    () =>
      injectedClient
        ? new FixtureApplicantClient({ initialSignedIn: true, seedTraceDraft: true })
        : createHttpApplicantClient(),
    [injectedClient],
  );

  const [activeTab, setActiveTab] = useState<WorkspaceSectionId>(() => normalizeSection(section));
  const [snapshot, setSnapshot] = useState(() => catalogClient.getSnapshot());
  const [signedIn, setSignedIn] = useState<boolean>(Boolean(injectedClient));
  const [cases, setCases] = useState<Case[]>([]);
  const [grants, setGrants] = useState<AgentGrant[]>([]);
  const [contribOpen, setContribOpen] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    setActiveTab(normalizeSection(section));
  }, [section]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const sess = await applicantClient.getSession();
        if (cancelled) return;
        setSignedIn(Boolean(sess.signedIn));
        if (!sess.signedIn) {
          setCases([]);
          setGrants([]);
          return;
        }
        const summaries = await applicantClient.listMyCases("relocation", locale);
        const detailed = await Promise.all(
          summaries.map((s) => applicantClient.getCase(s.caseId, locale)),
        );
        const grantList = await applicantClient.listGrants();
        if (!cancelled) {
          setCases(detailed);
          setGrants(grantList);
        }
      } catch {
        if (!cancelled) {
          setSignedIn(false);
          setCases([]);
          setGrants([]);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applicantClient, locale]);

  const allEntries = useMemo(() => catalogClient.getAllLocalEntries(), [catalogClient, snapshot.connectionMode, snapshot.installedTemplates]);
  const entryMap = useMemo(() => new Map(allEntries.map((e) => [e.id, e])), [allEntries]);

  const drafts = cases.filter((c) => c.status === "DRAFT");
  const pendingCorrections = cases.filter((c) => c.status === "NEEDS_INFO");
  const allReceipts = cases.flatMap((c) =>
    c.receipts.map((r, idx) => ({ caseId: c.caseId, receipt: r, round: idx + 1 })),
  );
  const favoriteItems = snapshot.favorites
    .map((id) => entryMap.get(id))
    .filter((i): i is CatalogEntryDetail => Boolean(i));
  const recentItems = snapshot.recentlyViewed
    .map((id) => entryMap.get(id))
    .filter((i): i is CatalogEntryDetail => Boolean(i));

  const switchTab = (tab: WorkspaceSectionId) => {
    setActiveTab(tab);
    setStatusMsg(null);
  };

  return (
    <div className="a2a-wide-page" data-testid="g04-workspace-page">
      <CatalogNavHeader
        active="workspace"
        connectionMode={snapshot.connectionMode}
        mirrorOrigin={snapshot.mirrorOrigin}
        dataSource={snapshot.connectionMode === "offline" ? "offline_local" : "synthetic_fallback"}
        onNavigate={onNavigate}
        onOpenContribute={() => setContribOpen(true)}
      />

      <Card
        title={t("catalog.workspace.title")}
        subtitle={t("catalog.workspace.subtitle")}
        actions={
          <div className="a2a-row">
            {!signedIn ? (
              <a
                className="a2a-btn a2a-btn-primary a2a-btn-sm"
                href={`/auth/login?returnTo=${encodeURIComponent("/workspace")}&lang=${encodeURIComponent(locale)}`}
              >
                <IconUser size={14} />
                <span>{t("entry.signIn")}</span>
              </a>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigatePath("/f/relocation", onNavigate)}
            >
              {t("catalog.workspace.openRelocation")}
            </Button>
            <Button
              variant={signedIn ? "primary" : "secondary"}
              size="sm"
              data-testid="ws-new-contrib-btn"
              onClick={() => setContribOpen(true)}
            >
              {t("catalog.workspace.newContribution")}
            </Button>
          </div>
        }
      >
        <div
          className="a2a-tabs"
          style={{ paddingBottom: 0, borderBottom: "none" }}
          role="tablist"
          aria-label={t("catalog.workspace.title")}
        >
          {ALL_SECTIONS.map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={activeTab === tab}
              className="a2a-tab"
              data-testid={`ws-tab-${tab}`}
              onClick={() => switchTab(tab)}
            >
              {t(`catalog.workspace.tab.${tab}`)}
            </button>
          ))}
        </div>
      </Card>

      {statusMsg ? <AlertBanner tone="success" role="status" title={statusMsg} /> : null}

      {/* 1. My Cases — STRICTLY separate list & StatusBadge (UiCaseStatus) */}
      {activeTab === "cases" ? (
        <Card title={t("catalog.workspace.tab.cases")} subtitle={t("catalog.workspace.caseSectionNote")}>
          {cases.length === 0 ? (
            <p className="a2a-small">{t("catalog.workspace.emptySection")}</p>
          ) : (
            <div className="a2a-stack" data-testid="ws-cases-list">
              {cases.map((c) => (
                <div
                  key={c.caseId}
                  className="a2a-row-between"
                  style={{
                    padding: "12px",
                    border: "1px solid var(--line-subtle)",
                    borderRadius: "var(--radius)",
                  }}
                >
                  <div className="a2a-stack" style={{ gap: "4px" }}>
                    <div className="a2a-row">
                      <StatusBadge status={c.status} />
                      <strong className="a2a-mono">
                        {t("case.identifier", { caseId: c.caseId })}
                      </strong>
                    </div>
                    <span className="a2a-small a2a-tabular">
                      {t("common.formVersion", { formVersion: c.formVersion })} ·{" "}
                      {t("common.updatedAt", { time: formatDateTime(c.updatedAt) })}
                    </span>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => navigatePath(`/f/relocation?caseId=${c.caseId}`, onNavigate)}
                  >
                    {t("action.resume")}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>
      ) : null}

      {/* 2. Drafts */}
      {activeTab === "drafts" ? (
        <Card title={t("catalog.workspace.tab.drafts")}>
          {drafts.length === 0 ? (
            <p className="a2a-small">{t("catalog.workspace.emptySection")}</p>
          ) : (
            <div className="a2a-stack">
              {drafts.map((c) => (
                <div key={c.caseId} className="a2a-row-between">
                  <div className="a2a-row">
                    <StatusBadge status={c.status} />
                    <span className="a2a-mono">{c.caseId}</span>
                  </div>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => navigatePath(`/f/relocation?caseId=${c.caseId}`, onNavigate)}
                  >
                    {t("action.resume")}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>
      ) : null}

      {/* 3. Receipts */}
      {activeTab === "receipts" ? (
        <Card title={t("catalog.workspace.tab.receipts")}>
          {allReceipts.length === 0 ? (
            <p className="a2a-small">{t("status.noReceipts")}</p>
          ) : (
            <div className="a2a-stack">
              {allReceipts.map((item) => (
                <ReceiptCard
                  key={item.receipt.receiptId}
                  receipt={item.receipt}
                  roundLabel={
                    item.round === 1
                      ? t("confirm.roundInitial")
                      : t("confirm.roundCorrection", { round: item.round })
                  }
                />
              ))}
            </div>
          )}
        </Card>
      ) : null}

      {/* 4. Pending Corrections */}
      {activeTab === "corrections" ? (
        <Card title={t("catalog.workspace.tab.corrections")}>
          {pendingCorrections.length === 0 ? (
            <p className="a2a-small">{t("catalog.workspace.emptySection")}</p>
          ) : (
            <div className="a2a-stack">
              {pendingCorrections.map((c) => (
                <div key={c.caseId} className="a2a-row-between">
                  <div className="a2a-row">
                    <StatusBadge status={c.status} />
                    <span className="a2a-mono">{c.caseId}</span>
                  </div>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => navigatePath(`/f/relocation?caseId=${c.caseId}`, onNavigate)}
                  >
                    {t("action.provideInfo")}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>
      ) : null}

      {/* 5. My Templates (Local Clones & Forks) */}
      {activeTab === "templates" ? (
        <Card
          title={t("catalog.workspace.tab.templates")}
          actions={
            <Button variant="secondary" size="sm" onClick={() => navigatePath("/builder", onNavigate)}>
              {t("catalog.nav.createBlank")}
            </Button>
          }
        >
          {snapshot.installedTemplates.length === 0 ? (
            <p className="a2a-small">{t("catalog.workspace.emptySection")}</p>
          ) : (
            <div className="a2a-stack" data-testid="ws-templates-list">
              {snapshot.installedTemplates.map((tpl) => (
                <div
                  key={tpl.localId}
                  className="a2a-resource-card"
                >
                  <div className="a2a-row-between">
                    <div className="a2a-stack" style={{ gap: "4px" }}>
                      <div className="a2a-row">
                        <strong>{resolveLocalizedText(tpl.title, locale).text}</strong>
                        <Badge tone={tpl.forkMeta.forkStatus === "clean" ? "success" : "info"}>
                          {t(`catalog.workspace.forkStatus.${tpl.forkMeta.forkStatus}`)}
                        </Badge>
                      </div>
                      <span className="a2a-small a2a-mono">
                        {tpl.localId} · v{tpl.installedVersion} (upstream v{tpl.upstreamVersion})
                      </span>
                      {tpl.localModifiedKeys.length > 0 ? (
                        <span className="a2a-small">
                          {tpl.localModifiedKeys.join(" · ")}
                        </span>
                      ) : null}
                    </div>
                    <div className="a2a-row">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => navigatePath("/downloads", onNavigate)}
                      >
                        {t("catalog.downloads.previewDiff")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => navigatePath(`/catalog/${tpl.templateId}`, onNavigate)}
                      >
                        {t("catalog.action.viewDetail")}
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      ) : null}

      {/* 6. Favorites */}
      {activeTab === "favorites" ? (
        <Card title={t("catalog.workspace.tab.favorites")}>
          {favoriteItems.length === 0 ? (
            <p className="a2a-small">{t("catalog.workspace.emptySection")}</p>
          ) : (
            <div className="a2a-grid-2">
              {favoriteItems.map((item) => (
                <div key={item.id} className="a2a-resource-card">
                  <strong>{resolveLocalizedText(item.localizedTitles ?? item.title, locale).text}</strong>
                  <p className="a2a-small">{resolveLocalizedText(item.purpose, locale).text}</p>
                  <div className="a2a-row">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => navigatePath(`/catalog/${item.id}`, onNavigate)}
                    >
                      {t("catalog.action.viewDetail")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        catalogClient.toggleFavorite(item.id);
                        setSnapshot(catalogClient.getSnapshot());
                      }}
                    >
                      {t("catalog.action.unfavorite")}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      ) : null}

      {/* 7. Downloads summary linking to /downloads */}
      {activeTab === "downloads" ? (
        <Card
          title={t("catalog.workspace.tab.downloads")}
          actions={
            <Button variant="primary" size="sm" onClick={() => navigatePath("/downloads", onNavigate)}>
              {t("catalog.nav.downloads")}
            </Button>
          }
        >
          <p className="a2a-small a2a-tabular">
            {t("catalog.downloads.lastSync", {
              time: formatDateTime(snapshot.lastSyncAt),
              blocked: snapshot.blockedOutboundCount,
            })}
          </p>
          <div className="a2a-stack">
            {snapshot.installedTemplates.map((tpl) => (
              <div key={tpl.localId} className="a2a-row-between">
                <span>
                  <strong>{resolveLocalizedText(tpl.title, locale).text}</strong>{" "}
                  <span className="a2a-mono a2a-small">v{tpl.installedVersion}</span>
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => navigatePath("/downloads", onNavigate)}
                >
                  {t("catalog.downloads.localOnlyTry")}
                </Button>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {/* 8. My Contributions — COMPLETELY SEPARATE list & ContributionStatusBadge! */}
      {activeTab === "contributions" ? (
        <Card
          title={t("catalog.workspace.tab.contributions")}
          subtitle={t("catalog.workspace.contributionSectionNote")}
          actions={
            <Button
              variant="primary"
              size="sm"
              onClick={() => setContribOpen(true)}
            >
              {t("catalog.workspace.newContribution")}
            </Button>
          }
        >
          {snapshot.contributions.length === 0 ? (
            <p className="a2a-small">{t("catalog.workspace.emptySection")}</p>
          ) : (
            <div className="a2a-stack" data-testid="ws-contributions-list">
              {snapshot.contributions.map((ctb) => (
                <div
                  key={ctb.contributionId}
                  className="a2a-resource-card"
                  data-testid={`ws-contrib-${ctb.contributionId}`}
                >
                  <div className="a2a-row-between">
                    <div className="a2a-stack" style={{ gap: "4px" }}>
                      <div className="a2a-row">
                        <ContributionStatusBadge status={ctb.status} />
                        <strong className="a2a-mono">
                          {ctb.contributionId} · r{ctb.revision}
                        </strong>
                      </div>
                      <h3>{ctb.title}</h3>
                      <p className="a2a-small">{ctb.purpose}</p>
                      {ctb.latestFeedback ? (
                        <p className="a2a-small" style={{ color: "var(--attention)" }}>
                          {ctb.latestFeedback}
                        </p>
                      ) : null}
                    </div>
                    <div className="a2a-row">
                      {ctb.status === "CHANGES_REQUESTED" ? (
                        <Button
                          variant="primary"
                          size="sm"
                          data-testid={`ws-revise-${ctb.contributionId}`}
                          onClick={() => {
                            catalogClient.reviseContribution(
                              ctb.contributionId,
                              "Added ja/es labels",
                            );
                            setSnapshot(catalogClient.getSnapshot());
                            setStatusMsg(t("catalog.contribute.receiptTitle"));
                          }}
                        >
                          {t("catalog.workspace.resubmitRevision")}
                        </Button>
                      ) : null}
                      {ctb.status !== "WITHDRAWN" && ctb.status !== "PUBLISHED" ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            catalogClient.withdrawContribution(ctb.contributionId);
                            setSnapshot(catalogClient.getSnapshot());
                          }}
                        >
                          {t("catalog.workspace.withdrawContribution")}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      ) : null}

      {/* 9. My AI Grants */}
      {activeTab === "grants" ? (
        <Card title={t("catalog.workspace.tab.grants")}>
          <p className="a2a-small">{t("grant.webOnlyExcluded")}</p>
          {grants.filter((g) => !g.revoked).length === 0 ? (
            <p className="a2a-small">{t("grant.empty")}</p>
          ) : (
            <div className="a2a-stack">
              {grants
                .filter((g) => !g.revoked)
                .map((g) => (
                  <Card key={g.grantId} title={g.agentName} muted>
                    <p className="a2a-small">{t("grant.summary", { name: g.agentName })}</p>
                    <p className="a2a-small a2a-tabular">
                      {t("grant.expiresAt", { time: formatDateTime(g.expiresAt) })}
                    </p>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={async () => {
                        const updated = await applicantClient.revokeGrant(g.grantId);
                        setGrants(updated);
                        setStatusMsg(t("grant.revoked"));
                      }}
                    >
                      {t("action.revoke")}
                    </Button>
                  </Card>
                ))}
            </div>
          )}
        </Card>
      ) : null}

      {/* 10. Notifications (Case vs Contribution clearly separated!) */}
      {activeTab === "notifications" ? (
        <Card
          title={t("catalog.workspace.tab.notifications")}
          actions={
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                catalogClient.markAllNotificationsRead();
                setSnapshot(catalogClient.getSnapshot());
              }}
            >
              {t("catalog.workspace.markAllRead")}
            </Button>
          }
        >
          {snapshot.notifications.length === 0 ? (
            <p className="a2a-small">{t("catalog.workspace.emptySection")}</p>
          ) : (
            <div className="a2a-stack">
              {snapshot.notifications.map((n) => (
                <div
                  key={n.id}
                  className="a2a-resource-card"
                  style={{ opacity: n.read ? 0.72 : 1 }}
                >
                  <div className="a2a-row-between">
                    <div className="a2a-row">
                      <Badge tone={n.category === "case" ? "info" : n.category === "contribution" ? "attention" : "danger"}>
                        {n.category === "case"
                          ? t("catalog.workspace.tab.cases")
                          : t("catalog.workspace.tab.contributions")}
                      </Badge>
                      <strong>{resolveLocalizedText(n.title, locale).text}</strong>
                    </div>
                    <span className="a2a-small a2a-tabular">{formatDateTime(n.createdAt)}</span>
                  </div>
                  <p className="a2a-small">{resolveLocalizedText(n.body, locale).text}</p>
                  {n.targetPath ? (
                    <div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => navigatePath(n.targetPath!, onNavigate)}
                      >
                        {t("catalog.action.viewDetail")} →
                      </Button>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </Card>
      ) : null}

      {/* 11. Recently Viewed */}
      {activeTab === "recent" ? (
        <Card
          title={t("catalog.workspace.tab.recent")}
          actions={
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                catalogClient.clearRecentlyViewed();
                setSnapshot(catalogClient.getSnapshot());
              }}
            >
              {t("catalog.workspace.clearRecent")}
            </Button>
          }
        >
          {recentItems.length === 0 ? (
            <p className="a2a-small">{t("catalog.workspace.emptySection")}</p>
          ) : (
            <div className="a2a-stack">
              {recentItems.map((item) => (
                <div key={item.id} className="a2a-row-between">
                  <strong>{resolveLocalizedText(item.localizedTitles ?? item.title, locale).text}</strong>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => navigatePath(`/catalog/${item.id}`, onNavigate)}
                  >
                    {t("catalog.action.viewDetail")}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>
      ) : null}

      <ContributionModal
        open={contribOpen}
        client={catalogClient}
        onClose={() => setContribOpen(false)}
        onSubmitted={() => {
          setSnapshot(catalogClient.getSnapshot());
          setActiveTab("contributions");
        }}
      />
    </div>
  );
}

export function UserWorkspacePage(props: UserWorkspacePageProps): React.ReactElement {
  return (
    <CatalogI18nBridge>
      <UserWorkspacePageInner {...props} />
    </CatalogI18nBridge>
  );
}
