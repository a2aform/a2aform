import React, { useCallback, useEffect, useMemo, useState } from "react";
import { I18nProvider, useI18n, type SupportedLocale } from "../i18n";
import { AlertBanner, AppShell } from "../ui";
import { FixtureApplicantClient } from "./client";
import type {
  AgentGrant,
  ApplicantClient,
  ApplicantSession,
  Case,
  CaseSummary,
  Confirmation,
  FieldsMap,
  Manifest,
  Precheck,
  UploadFileInput,
} from "./types";
import { CaseEditorView } from "./views/CaseEditorView";
import { CaseStatusView } from "./views/CaseStatusView";
import { ConfirmationView } from "./views/ConfirmationView";
import { CorrectionView } from "./views/CorrectionView";
import { FormEntryView } from "./views/FormEntryView";
import { MyCasesView } from "./views/MyCasesView";

export type ApplicantRoute =
  | { name: "entry" }
  | { name: "my-cases" }
  | { name: "editor"; caseId: string; openPaste?: boolean }
  | { name: "correction"; caseId: string }
  | { name: "confirmation"; confirmationId: string }
  | { name: "status"; caseId: string };

export interface ApplicantAppProps {
  slug?: string;
  client?: ApplicantClient;
  initialLocale?: SupportedLocale;
  initialRoute?: ApplicantRoute;
  modelEnabled?: boolean;
}

function makeIdempotencyKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function ApplicantAppInner({
  slug = "relocation",
  client,
  initialRoute = { name: "entry" },
  initialModelEnabled = true,
}: {
  slug: string;
  client: ApplicantClient;
  initialRoute: ApplicantRoute;
  initialModelEnabled: boolean;
}): React.ReactElement {
  const { locale, t } = useI18n();

  const [route, setRoute] = useState<ApplicantRoute>(initialRoute);
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [session, setSession] = useState<ApplicantSession>({ signedIn: false });
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [activeCase, setActiveCase] = useState<Case | null>(null);
  const [activeConfirmation, setActiveConfirmation] = useState<Confirmation | null>(null);
  const [precheck, setPrecheck] = useState<Precheck | null>(null);
  const [grants, setGrants] = useState<AgentGrant[]>([]);
  const [revokedBanner, setRevokedBanner] = useState(false);
  const [modelEnabled, setModelEnabled] = useState(initialModelEnabled);
  const [loading, setLoading] = useState(false);
  const [liveMsg, setLiveMsg] = useState("");
  const [topError, setTopError] = useState<string | null>(null);

  const loadBootstrap = useCallback(async () => {
    setTopError(null);
    try {
      const [mRes, sess, grantList] = await Promise.all([
        client.getManifest(slug, locale, activeCase?.formVersion),
        client.getSession(),
        client.listGrants(),
      ]);
      setManifest(mRes.manifest);
      setSession(sess);
      setGrants(grantList);
      if (sess.signedIn) {
        const list = await client.listMyCases(slug, locale);
        setCases(list);
      }
      // Re-localize active precheck issues if locale changed (AF-004 & AF-005)
      if (activeCase && precheck) {
        const refreshed = await client.precheckCase(activeCase.caseId, locale);
        setPrecheck(refreshed);
      }
    } catch (err) {
      setTopError(err instanceof Error ? err.message : t("error.unknownResult"));
    }
  }, [client, slug, locale, activeCase?.caseId, activeCase?.formVersion]);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  const refreshCases = useCallback(async () => {
    const list = await client.listMyCases(slug, locale);
    setCases(list);
  }, [client, slug, locale]);

  const openCaseBySummary = useCallback(
    async (summary: CaseSummary) => {
      setLoading(true);
      setTopError(null);
      try {
        const full = await client.getCase(summary.caseId, locale);
        setActiveCase(full);
        setPrecheck(null);
        const mRes = await client.getManifest(slug, locale, full.formVersion);
        setManifest(mRes.manifest);

        if (full.status === "DRAFT") {
          setRoute({ name: "editor", caseId: full.caseId });
        } else if (full.status === "NEEDS_INFO") {
          setRoute({ name: "correction", caseId: full.caseId });
        } else if (full.status === "AWAITING_CONFIRMATION" && full.confirmation) {
          setActiveConfirmation(full.confirmation);
          setRoute({
            name: "confirmation",
            confirmationId: full.confirmation.confirmationId,
          });
        } else {
          setRoute({ name: "status", caseId: full.caseId });
        }
      } catch (err) {
        setTopError(err instanceof Error ? err.message : t("error.unknownResult"));
      } finally {
        setLoading(false);
      }
    },
    [client, slug, locale, t]
  );

  const handleSignIn = async () => {
    setLoading(true);
    try {
      const sess = await client.signIn();
      setSession(sess);
      const list = await client.listMyCases(slug, locale);
      setCases(list);
    } finally {
      setLoading(false);
    }
  };

  const handleSignOut = async () => {
    const sess = await client.signOut();
    setSession(sess);
    setActiveCase(null);
    setActiveConfirmation(null);
    setPrecheck(null);
    setCases([]);
    setRoute({ name: "entry" });
  };

  const handleCreateDraft = async (openPaste = false) => {
    if (!manifest) return;
    setLoading(true);
    setTopError(null);
    try {
      const created = await client.createCase(
        slug,
        manifest.formVersion,
        makeIdempotencyKey("create"),
        locale
      );
      setActiveCase(created);
      setPrecheck(null);
      await refreshCases();
      setRoute({ name: "editor", caseId: created.caseId, openPaste });
    } catch (err) {
      setTopError(err instanceof Error ? err.message : t("error.unknownResult"));
    } finally {
      setLoading(false);
    }
  };

  const handleSaveFields = async (fields: FieldsMap) => {
    if (!activeCase) return;
    const updated = await client.patchCase(
      activeCase.caseId,
      activeCase.version,
      { fields },
      locale
    );
    setActiveCase(updated);
    await refreshCases();
  };

  const handleResolveConflict = async (serverCase: Case, mergedFields: FieldsMap) => {
    const updated = await client.patchCase(
      serverCase.caseId,
      serverCase.version,
      { fields: mergedFields },
      locale
    );
    setActiveCase(updated);
    await refreshCases();
  };

  const handleUploadAttachment = async (key: string, file: UploadFileInput) => {
    if (!activeCase) return;
    const updated = await client.uploadAttachment(
      activeCase.caseId,
      activeCase.version,
      key,
      file,
      makeIdempotencyKey(`upload-${key}`),
      locale
    );
    setActiveCase(updated);
    setPrecheck(null);
    await refreshCases();
  };

  const handleSetManualReview = async (reason: "alternativeUnavailable" | null) => {
    if (!activeCase) return;
    const updated = await client.patchCase(
      activeCase.caseId,
      activeCase.version,
      { manualReviewReason: reason },
      locale
    );
    setActiveCase(updated);
    setPrecheck(null);
  };

  const handleRunPrecheck = async (): Promise<Precheck> => {
    if (!activeCase) throw new Error("No active case");
    const result = await client.precheckCase(activeCase.caseId, locale);
    setPrecheck(result);
    return result;
  };

  const handleRequestConfirmation = async (precheckId: string) => {
    if (!activeCase) return;
    const conf = await client.requestConfirmation(
      activeCase.caseId,
      activeCase.version,
      precheckId,
      makeIdempotencyKey("confirm"),
      locale
    );
    const refreshed = await client.getConfirmation(conf.confirmationId, locale);
    setActiveConfirmation(refreshed.confirmation);
    setActiveCase(refreshed.caseData);
    await refreshCases();
    setRoute({ name: "confirmation", confirmationId: conf.confirmationId });
  };

  const handleApproveConfirmation = async () => {
    if (!activeConfirmation || !activeCase) return;
    const submitted = await client.approveConfirmation(
      activeConfirmation.confirmationId,
      activeCase.version,
      makeIdempotencyKey("approve"),
      locale
    );
    setActiveCase(submitted);
    setActiveConfirmation(null);
    setPrecheck(null);
    await refreshCases();
    setRoute({ name: "status", caseId: submitted.caseId });
    setLiveMsg(t("status.SUBMITTED"));
  };

  const handleWithdraw = async () => {
    if (!activeCase) return;
    const withdrawn = await client.withdrawCase(
      activeCase.caseId,
      activeCase.version,
      makeIdempotencyKey("withdraw"),
      locale
    );
    setActiveCase(withdrawn);
    await refreshCases();
    setLiveMsg(t("status.WITHDRAWN"));
  };

  const navItems = useMemo(() => {
    if (!session.signedIn) return [];
    return [
      {
        id: "entry",
        label: t("nav.home"),
        active: route.name === "entry",
        onClick: () => setRoute({ name: "entry" }),
      },
      {
        id: "my-cases",
        label: t("nav.myCases"),
        active: route.name === "my-cases",
        onClick: () => setRoute({ name: "my-cases" }),
      },
    ];
  }, [session.signedIn, route.name, t]);

  if (!manifest) {
    return (
      <div style={{ padding: "24px" }}>
        <p>{t("common.loading")}</p>
      </div>
    );
  }

  return (
    <AppShell
      orgName={manifest.recipient}
      domain={manifest.verifiedDomain}
      title={manifest.title}
      navItems={navItems}
      userLabel={
        session.signedIn && session.displayName
          ? t("nav.signedInAs", { name: session.displayName })
          : undefined
      }
      onSignOut={session.signedIn ? () => void handleSignOut() : undefined}
      liveAnnouncement={liveMsg}
      narrow={route.name !== "editor"}
    >
      {topError ? (
        <div style={{ marginBottom: "16px" }}>
          <AlertBanner tone="danger" role="alert" title={topError} />
        </div>
      ) : null}

      {route.name === "entry" ? (
        <FormEntryView
          manifest={manifest}
          session={session}
          cases={cases}
          modelEnabled={modelEnabled}
          loading={loading}
          onSignIn={() => void handleSignIn()}
          onStartSelf={() => void handleCreateDraft(false)}
          onStartExtract={() => void handleCreateDraft(true)}
          onOpenAiGrant={() => setRoute({ name: "my-cases" })}
          onResumeCase={(c) => void openCaseBySummary(c)}
        />
      ) : null}

      {route.name === "my-cases" ? (
        <MyCasesView
          manifest={manifest}
          cases={cases}
          grants={grants}
          revokedBanner={revokedBanner}
          onOpenCase={(c) => void openCaseBySummary(c)}
          onRevokeGrant={async (grantId) => {
            const next = await client.revokeGrant(grantId);
            setGrants(next);
            setRevokedBanner(true);
            setLiveMsg(t("grant.revoked"));
          }}
          onGoEntry={() => setRoute({ name: "entry" })}
        />
      ) : null}

      {route.name === "editor" && activeCase ? (
        <CaseEditorView
          manifest={manifest}
          caseData={activeCase}
          precheck={precheck}
          grants={grants}
          modelEnabled={modelEnabled}
          initialOpenPaste={route.openPaste}
          onSaveFields={handleSaveFields}
          onUploadAttachment={handleUploadAttachment}
          onSetManualReview={handleSetManualReview}
          onRunPrecheck={handleRunPrecheck}
          onRequestConfirmation={handleRequestConfirmation}
          onResolveConflict={handleResolveConflict}
          onBack={() => setRoute({ name: "entry" })}
          onAnnounce={setLiveMsg}
        />
      ) : null}

      {route.name === "correction" && activeCase ? (
        <CorrectionView
          manifest={manifest}
          caseData={activeCase}
          precheck={precheck}
          onPatchAllowedFields={handleSaveFields}
          onUploadAllowedAttachment={handleUploadAttachment}
          onRunPrecheck={handleRunPrecheck}
          onRequestConfirmation={handleRequestConfirmation}
          onBack={() => setRoute({ name: "status", caseId: activeCase.caseId })}
          onAnnounce={setLiveMsg}
        />
      ) : null}

      {route.name === "confirmation" && activeCase && activeConfirmation ? (
        <ConfirmationView
          manifest={manifest}
          caseData={activeCase}
          confirmation={activeConfirmation}
          onApprove={handleApproveConfirmation}
          onEdit={() => {
            if (activeCase.correction) {
              setRoute({ name: "correction", caseId: activeCase.caseId });
            } else {
              setRoute({ name: "editor", caseId: activeCase.caseId });
            }
          }}
        />
      ) : null}

      {route.name === "status" && activeCase ? (
        <CaseStatusView
          manifest={manifest}
          caseData={activeCase}
          isFixture={client.isFixture}
          modelEnabled={modelEnabled}
          onResumeDraft={() => setRoute({ name: "editor", caseId: activeCase.caseId })}
          onOpenCorrection={() => setRoute({ name: "correction", caseId: activeCase.caseId })}
          onOpenConfirmation={() => {
            if (activeCase.confirmation) {
              setActiveConfirmation(activeCase.confirmation);
              setRoute({
                name: "confirmation",
                confirmationId: activeCase.confirmation.confirmationId,
              });
            }
          }}
          onWithdraw={handleWithdraw}
          onSimulateCorrection={
            client.simulateRequestCorrection
              ? async () => {
                  const next = await client.simulateRequestCorrection!(
                    activeCase.caseId,
                    ["signedProof"],
                    t("correction.proof"),
                    locale
                  );
                  setActiveCase(next);
                  await refreshCases();
                }
              : undefined
          }
          onSimulateAccept={
            client.simulateAccept
              ? async () => {
                  const next = await client.simulateAccept!(activeCase.caseId, locale);
                  setActiveCase(next);
                  await refreshCases();
                }
              : undefined
          }
          onToggleModel={() => setModelEnabled((prev) => !prev)}
          onBack={() => setRoute({ name: "my-cases" })}
        />
      ) : null}
    </AppShell>
  );
}

export function ApplicantApp({
  slug = "relocation",
  client,
  initialLocale = "zh-CN",
  initialRoute = { name: "entry" },
  modelEnabled = true,
}: ApplicantAppProps): React.ReactElement {
  const effectiveClient = useMemo(
    () => client ?? new FixtureApplicantClient({ initialSignedIn: false, seedTraceDraft: true }),
    [client]
  );

  return (
    <I18nProvider initialLocale={initialLocale}>
      <ApplicantAppInner
        slug={slug}
        client={effectiveClient}
        initialRoute={initialRoute}
        initialModelEnabled={modelEnabled}
      />
    </I18nProvider>
  );
}
