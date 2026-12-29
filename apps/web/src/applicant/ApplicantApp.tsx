import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { I18nProvider, useI18n, type SupportedLocale } from "../i18n";
import { CatalogI18nBridge } from "../catalog/CatalogI18nBridge";
import { AlertBanner, AppShell, Button, Card } from "../ui";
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
import { ApplicantApiError } from "./types";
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
  slug: initialSlug = "relocation",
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
  // /confirm/:id 不带表单 slug；直接打开或刷新确认页时，由确认预览返回的 slug 决定表单。
  const [slug, setSlug] = useState<string>(initialSlug);
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const bootstrapSlugRef = useRef<string>(initialSlug);
  bootstrapSlugRef.current = slug;
  // Updated synchronously when the confirmation preview resolves the case's form, so a bootstrap
  // response for the default slug that lands before the re-render cannot overwrite the case's form.
  const updateSlug = useCallback((next: string) => {
    bootstrapSlugRef.current = next;
    setSlug(next);
  }, []);
  // /confirm/:id starts from the default slug ("relocation"). Until the confirmation preview
  // has told us which form the case belongs to, the bootstrap manifest is the default form's and
  // must not be shown.
  const confirmSlugResolvedRef = useRef<boolean>(!(initialRoute.name === "confirmation" && initialSlug === "relocation"));
  const routeNameRef = useRef<ApplicantRoute["name"]>(initialRoute.name);
  routeNameRef.current = route.name;
  const [session, setSession] = useState<ApplicantSession>({ signedIn: false });
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [activeCase, setActiveCaseState] = useState<Case | null>(null);
  const activeCaseRef = useRef<Case | null>(null);
  const setActiveCase = useCallback((next: Case | null) => {
    activeCaseRef.current = next;
    setActiveCaseState(next);
  }, []);
  const mutationQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const enqueueMutation = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const next = mutationQueueRef.current.then(fn, fn);
    mutationQueueRef.current = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }, []);
  const [activeConfirmation, setActiveConfirmation] = useState<Confirmation | null>(null);
  const [precheck, setPrecheck] = useState<Precheck | null>(null);
  const [grants, setGrants] = useState<AgentGrant[]>([]);
  const [revokedBanner, setRevokedBanner] = useState(false);
  const [modelEnabled, setModelEnabled] = useState(initialModelEnabled);
  const [loading, setLoading] = useState(false);
  const [liveMsg, setLiveMsg] = useState("");
  const [topError, setTopError] = useState<string | null>(null);
  const [signInRequired, setSignInRequired] = useState(false);
  // Set when the form manifest cannot be loaded, so the page does not stay on "Loading…".
  const [manifestError, setManifestError] = useState<{ notFound: boolean; message: string } | null>(null);

  const loadBootstrap = useCallback(async () => {
    setTopError(null);
    // A confirmation URL has no form slug. Do not load an unrelated default form.
    if (!confirmSlugResolvedRef.current && routeNameRef.current === "confirmation") return;
    let manifestFailure: unknown = null;
    const requestedSlug = slug;
    try {
      const [mRes, sess, grantList] = await Promise.all([
        client.getManifest(slug, locale, activeCase?.formVersion).catch((err: unknown) => {
          manifestFailure = err ?? new Error("manifest");
          throw err;
        }),
        client.getSession(),
        client.listGrants(),
      ]);
      if (bootstrapSlugRef.current !== requestedSlug) return;
      if (!confirmSlugResolvedRef.current && routeNameRef.current === "confirmation") return;
      setManifest(mRes.manifest);
      setManifestError(null);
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
      if (manifestFailure) {
        if (manifestFailure instanceof ApplicantApiError && manifestFailure.status === 401) {
          setSignInRequired(true);
          return;
        }
        // 404 covers unknown slugs and forms that are not published; the API answers both the same way.
        const notFound = manifestFailure instanceof ApplicantApiError && manifestFailure.status === 404;
        setManifestError({ notFound, message: manifestFailure instanceof Error ? manifestFailure.message : "" });
        return;
      }
      setTopError(err instanceof Error ? err.message : t("error.unknownResult"));
    }
  }, [client, slug, locale, activeCase?.caseId, activeCase?.formVersion, t]);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  // Hydrate activeConfirmation or activeCase on direct load / reload
  useEffect(() => {
    const handleLoadFailure = (err: unknown) => {
      if (err instanceof ApplicantApiError && err.status === 401) {
        setSignInRequired(true);
        return;
      }
      setTopError(err instanceof Error ? err.message : t("error.unknownResult"));
    };
    if (route.name === "confirmation" && (!activeConfirmation || activeConfirmation.confirmationId !== route.confirmationId)) {
      void client.getConfirmation(route.confirmationId, locale).then((res) => {
        setActiveConfirmation(res.confirmation);
        setActiveCase(res.caseData);
        if (res.manifest?.slug) updateSlug(res.manifest.slug);
        if (res.manifest) setManifest(res.manifest);
        confirmSlugResolvedRef.current = true;
      }).catch(handleLoadFailure);
    } else if ((route.name === "editor" || route.name === "correction" || route.name === "status") && (!activeCase || activeCase.caseId !== route.caseId)) {
      void client.getCase(route.caseId, locale).then((full) => {
        setActiveCase(full);
        if (full.status === "NEEDS_INFO" && route.name !== "correction") {
          setRoute({ name: "correction", caseId: full.caseId });
        } else if (full.status === "AWAITING_CONFIRMATION" && full.confirmation) {
          setActiveConfirmation(full.confirmation);
          setRoute({ name: "confirmation", confirmationId: full.confirmation.confirmationId });
        } else if ((full.status === "SUBMITTED" || full.status === "ACCEPTED" || full.status === "WITHDRAWN") && route.name !== "status") {
          setRoute({ name: "status", caseId: full.caseId });
        }
      }).catch(handleLoadFailure);
    }
  }, [route, activeConfirmation, activeCase, client, locale]);

  // Keep browser URL in sync with route so reload & caseId inspection work
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const langParam = params.get("lang");
    const langSuffix = langParam ? `&lang=${encodeURIComponent(langParam)}` : "";
    let targetPath: string | null = null;
    if (route.name === "confirmation") {
      targetPath = `/confirm/${encodeURIComponent(route.confirmationId)}${langParam ? `?lang=${encodeURIComponent(langParam)}` : ""}`;
    } else if (route.name === "editor" || route.name === "correction" || route.name === "status") {
      targetPath = `/f/${encodeURIComponent(slug)}?caseId=${encodeURIComponent(route.caseId)}${langSuffix}`;
    } else if (route.name === "entry" && (params.has("caseId") || window.location.pathname.startsWith("/confirm/"))) {
      targetPath = `/f/${encodeURIComponent(slug)}${langParam ? `?lang=${encodeURIComponent(langParam)}` : ""}`;
    }
    if (targetPath && window.location.pathname + window.location.search !== targetPath) {
      window.history.replaceState({}, "", targetPath);
    }
  }, [route, slug]);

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
      // HTTP sign-in navigates to /auth/login and returns to this exact deep link.
      if (!sess.signedIn) return;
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

  const handleSaveFields = (fields: FieldsMap) =>
    enqueueMutation(async () => {
      const cur = activeCaseRef.current;
      if (!cur) return;
      const updated = await client.patchCase(cur.caseId, cur.version, { fields }, locale);
      setActiveCase(updated);
      await refreshCases();
    });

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

  const handleUploadAttachment = (key: string, file: UploadFileInput) =>
    enqueueMutation(async () => {
      const cur = activeCaseRef.current;
      if (!cur) return;
      const updated = await client.uploadAttachment(
        cur.caseId,
        cur.version,
        key,
        file,
        makeIdempotencyKey(`upload-${key}`),
        locale
      );
      setActiveCase(updated);
      setPrecheck(null);
      await refreshCases();
    });

  const handleDeleteAttachment = (key: string) =>
    enqueueMutation(async () => {
      const cur = activeCaseRef.current;
      if (!cur || !client.deleteAttachment) return;
      const updated = await client.deleteAttachment(
        cur.caseId,
        cur.version,
        key,
        makeIdempotencyKey(`delete-${key}`),
        locale
      );
      setActiveCase(updated);
      setPrecheck(null);
      await refreshCases();
    });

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

  const handleRunPrecheck = (): Promise<Precheck> =>
    enqueueMutation(async () => {
      const cur = activeCaseRef.current;
      if (!cur) throw new Error("No active case");
      const result = await client.precheckCase(cur.caseId, locale);
      setPrecheck(result);
      return result;
    });

  const handleRequestConfirmation = (precheckId: string) =>
    enqueueMutation(async () => {
      const cur = activeCaseRef.current;
      if (!cur) return;
      const conf = await client.requestConfirmation(
        cur.caseId,
        cur.version,
        precheckId,
        makeIdempotencyKey("confirm"),
        locale
      );
      const refreshed = await client.getConfirmation(conf.confirmationId, locale);
      setActiveConfirmation(refreshed.confirmation);
      setActiveCase(refreshed.caseData);
      await refreshCases();
      setRoute({ name: "confirmation", confirmationId: conf.confirmationId });
    });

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

  if (signInRequired) {
    return (
      <main className="a2a-main a2a-main-narrow">
        <Card>
          <h1>{t("entry.signInToContinue")}</h1>
          <div className="a2a-row">
            <Button variant="primary" data-testid="sign-in-to-continue" onClick={() => void handleSignIn()} loading={loading}>
              {t("entry.signIn")}
            </Button>
          </div>
        </Card>
      </main>
    );
  }

  if (!manifest) {
    if (manifestError) {
      return (
        <div style={{ padding: "24px" }} data-testid="form-unavailable">
          <h1>{manifestError.notFound ? t("form.unavailable.title") : t("form.loadFailed.title")}</h1>
          <p role="alert">{manifestError.notFound ? t("form.unavailable.body") : t("form.loadFailed.body")}</p>
          <p>
            <a href={"/".concat(locale ? "?lang=" + encodeURIComponent(locale) : "")}>{t("form.unavailable.home")}</a>
          </p>
        </div>
      );
    }
    return (
      <div style={{ padding: "24px" }}>
        <p>{topError ?? t("common.loading")}</p>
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
          onDeleteAttachment={handleDeleteAttachment}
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
          onViewStatus={() => setRoute({ name: "status", caseId: activeCase.caseId })}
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

  void I18nProvider;
  return (
    <CatalogI18nBridge initialLocale={initialLocale}>
      <ApplicantAppInner
        slug={slug}
        client={effectiveClient}
        initialRoute={initialRoute}
        initialModelEnabled={modelEnabled}
      />
    </CatalogI18nBridge>
  );
}
