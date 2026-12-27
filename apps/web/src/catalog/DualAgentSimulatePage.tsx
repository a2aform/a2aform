import React, { useEffect, useMemo, useState } from "react";
import type { SimulationResult, SimulationScenarioId, SimulationSession } from "@a2aform/contracts";
import { AiAssistPanel, GenericFormRenderer } from "../applicant";
import { resolveLocalizedText, useI18n } from "../i18n";
import { AlertBanner, Badge, Button, Modal } from "../ui";
import { IconCheck, IconExternal, IconGrid, IconSparkles, IconTrash } from "../ui/Icons";
import { AiHandoffModal } from "./AiHandoffModal";
import { CatalogI18nBridge } from "./CatalogI18nBridge";
import { CatalogNavHeader, navigatePath } from "./CatalogNavHeader";
import { ContributionModal } from "./ContributionModal";
import { getSharedCatalogClient, type CatalogClient } from "./client";
import {
  ALL_SIMULATION_SCENARIOS,
  clearSimulationSession,
  createInitialSimulationSession,
  evaluateSimulationTurn,
  getSimulationScenario,
} from "./scenarios";

const scenarioGroups = [...new Set(ALL_SIMULATION_SCENARIOS.map((item) => item.jurisdiction))]
  .map((country) => ({
    country,
    items: ALL_SIMULATION_SCENARIOS.filter((item) => item.jurisdiction === country),
  }));

export interface DualAgentSimulatePageProps {
  slug: string;
  onNavigate?: (to: string) => void;
  client?: CatalogClient;
}

function focusFieldOnPage(fieldPath: string): void {
  if (typeof document === "undefined") return;
  const baseKey = fieldPath.split(/[.[[]/)[0] ?? fieldPath;
  const candidates = [
    `field-${fieldPath}`,
    `field-${baseKey}`,
    `gfr-field-${fieldPath}`,
    `gfr-field-${baseKey}`,
  ];
  for (const id of candidates) {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.focus();
      return;
    }
  }
}

function DualAgentSimulatePageInner({
  slug,
  onNavigate,
  client: injectedClient,
}: DualAgentSimulatePageProps): React.ReactElement {
  const { locale, t } = useI18n();
  const client = useMemo(() => injectedClient ?? getSharedCatalogClient(), [injectedClient]);
  const [snapshot, setSnapshot] = useState(() => client.getSnapshot());
  const [contribOpen, setContribOpen] = useState(false);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [switchTrigger, setSwitchTrigger] = useState<HTMLButtonElement | null>(null);

  const scenario = useMemo(() => getSimulationScenario(slug), [slug]);
  const [activeMode, setActiveMode] = useState<"dual" | "self" | "ai">("dual");

  const [session, setSession] = useState<SimulationSession>(() =>
    createInitialSimulationSession(scenario.scenarioId as SimulationScenarioId, locale),
  );
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [historyStack, setHistoryStack] = useState<Array<Record<string, unknown>>>([]);
  const [lastResult, setLastResult] = useState<SimulationResult | null>(null);
  const [clearedBanner, setClearedBanner] = useState(false);

  useEffect(() => {
    setSession(createInitialSimulationSession(scenario.scenarioId as SimulationScenarioId, locale));
    setValues({});
    setHistoryStack([]);
    setLastResult(null);
    setClearedBanner(false);
  }, [scenario.scenarioId]);

  useEffect(() => {
    if (lastResult && Object.keys(values).length > 0) {
      const evaluated = evaluateSimulationTurn(
        scenario,
        { ...session, turnCount: Math.max(0, session.turnCount - 1) },
        values,
        locale,
      );
      setSession(evaluated.session);
      setLastResult(evaluated.result);
    }
  }, [locale]);

  const runCheckWithValues = (nextVals: Record<string, unknown>, recordHistory = true) => {
    if (recordHistory) {
      setHistoryStack((prev) => [...prev, { ...values }]);
    }
    setClearedBanner(false);
    setValues(nextVals);
    const { session: nextSession, result } = evaluateSimulationTurn(
      scenario,
      session,
      nextVals,
      locale,
    );
    setSession(nextSession);
    setLastResult(result);
  };

  const handleLoadSample = (patch: Record<string, unknown>) => {
    runCheckWithValues({ ...values, ...patch });
  };

  const handleTriggerError = () => {
    runCheckWithValues(structuredClone(scenario.typicalErrorPayload));
  };

  const handleApplyFix = () => {
    const nextVals = { ...values, ...structuredClone(scenario.correctedPayload) };
    runCheckWithValues(nextVals);
  };

  const handlePrevStep = () => {
    if (historyStack.length === 0) return;
    const prevVals = historyStack[historyStack.length - 1]!;
    setHistoryStack((h) => h.slice(0, -1));
    setValues(prevVals);
    if (Object.keys(prevVals).length === 0) {
      setLastResult(null);
    } else {
      const evaluated = evaluateSimulationTurn(scenario, session, prevVals, locale);
      setSession(evaluated.session);
      setLastResult(evaluated.result);
    }
  };

  const handleClearPractice = () => {
    const cleared = clearSimulationSession(session);
    setSession(cleared);
    setValues({});
    setHistoryStack([]);
    setLastResult(null);
    setClearedBanner(true);
  };

  const title = resolveLocalizedText(scenario.title, locale).text;
  const formUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/simulate/${scenario.scenarioId}`
      : `https://a2aform.com/simulate/${scenario.scenarioId}`;

  const fieldLabelMap = useMemo(
    () =>
      new Map(
        scenario.definition.fields.map((f) => [
          f.key,
          resolveLocalizedText(f.label, locale, scenario.definition.defaultLocale).text,
        ]),
      ),
    [scenario.definition, locale],
  );

  const unresolvedFieldNames = useMemo(() => {
    if (!lastResult) return "";
    return lastResult.issues
      .filter((i) => i.blocking)
      .map((i) => fieldLabelMap.get(i.fieldPath) ?? i.fieldPath)
      .filter((v, idx, arr) => arr.indexOf(v) === idx)
      .join(", ");
  }, [lastResult, fieldLabelMap]);

  return (
    <div className="a2a-wide-page" style={{ gap: "14px" }} data-testid={`g04-simulate-${scenario.scenarioId}`}>
      <CatalogNavHeader
        active="simulate"
        connectionMode={snapshot.connectionMode}
        mirrorOrigin={snapshot.mirrorOrigin}
        onNavigate={onNavigate}
      />

      <section className="a2a-sim-studio-header">
        <div className="a2a-row-between">
          <div className="a2a-row" style={{ gap: "10px", minWidth: 0 }}>
            <Badge tone="attention">{t("catalog.kind.simulation")}</Badge>
            <h1 style={{ fontSize: "1.25rem", lineHeight: "1.6rem" }}>{title}</h1>
            <Badge tone="neutral">{t(`catalog.country.${scenario.jurisdiction}`)}</Badge>
          </div>

          <div className="a2a-row" style={{ gap: "8px" }}>
            <Button
              variant="secondary"
              size="sm"
              aria-haspopup="dialog"
              data-testid="sim-switcher"
              onClick={(event) => setSwitchTrigger(event.currentTarget)}
            >
              <IconGrid size={15} />
              {t("catalog.sim.scenarioSwitcher")}
            </Button>

            <Button variant="secondary" size="sm" onClick={() => setAiModalOpen(true)}>
              <IconSparkles size={14} />
              <span>AI / MCP</span>
            </Button>

            {scenario.sourceUrl ? (
              <a
                className="a2a-btn a2a-btn-secondary a2a-btn-sm"
                href={scenario.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="sim-official-site-link"
              >
                <span>{t("catalog.sim.goOfficialSite")}</span>
                <IconExternal size={13} />
              </a>
            ) : null}

            {scenario.scenarioId === "relocation" ? (
              <Button
                variant="secondary"
                size="sm"
                data-testid="sim-open-live-relocation"
                onClick={() => navigatePath("/f/relocation", onNavigate)}
              >
                {t("catalog.sim.goLiveRelocation")}
              </Button>
            ) : null}

            <button
              type="button"
              className="a2a-btn a2a-btn-subtle-danger a2a-btn-sm"
              data-testid="sim-clear-btn"
              onClick={handleClearPractice}
            >
              <IconTrash size={14} />
              <span>{t("catalog.sim.clearPractice")}</span>
            </button>
          </div>
        </div>

        {/* Single-line safety & non-official notice + Mode Switcher */}
        <div className="a2a-sim-safety-strip" role="status">
          <span>
            <strong>{t("catalog.sim.zeroSideEffectsTitle")}</strong>
            {scenario.publicAffairsPracticeOnly && scenario.officialDisclaimer
              ? ` · ${resolveLocalizedText(scenario.officialDisclaimer, locale).text}`
              : ""}
          </span>
          <span className="a2a-small a2a-tabular" data-testid="sim-turn-meta">
            {t("catalog.sim.turnCounter", {
              turn: session.turnCount,
              status: t(`catalog.sim.status.${session.status}`),
              sideEffects: 0,
            })}
          </span>
        </div>

        <div className="a2a-tabs" style={{ paddingBottom: 0, borderBottom: "none" }} role="tablist" aria-label={t("catalog.mode.label")}>
          <button
            type="button"
            role="tab"
            aria-selected={activeMode === "dual"}
            className="a2a-tab"
            data-testid="mode-tab-dual"
            onClick={() => setActiveMode("dual")}
          >
            {t("catalog.mode.dual")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeMode === "self"}
            className="a2a-tab"
            data-testid="mode-tab-self"
            onClick={() => setActiveMode("self")}
          >
            {t("catalog.mode.self")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeMode === "ai"}
            className="a2a-tab"
            data-testid="mode-tab-ai"
            onClick={() => setActiveMode("ai")}
          >
            {t("catalog.mode.ai")}
          </button>
        </div>
      </section>

      {clearedBanner ? (
        <AlertBanner tone="success" role="status" title={t("catalog.sim.clearedNotice")} />
      ) : null}

      {/* Above-the-Fold 2-Column Studio: Left 62% Interactive Form + Right 38% Sticky AI Coach */}
      <div className={activeMode === "self" ? "a2a-stack" : "a2a-sim-workbench"}>
        <div className="a2a-stack">
          <GenericFormRenderer
            definition={scenario.definition}
            values={values}
            issues={lastResult?.issues}
            practiceOnly
            allowFormalSubmit={false}
            hideErrorSummary={activeMode === "dual"}
            statusLabel={t(`catalog.mode.${activeMode}`)}
            onChangeValues={(next) => {
              setValues(next);
              setClearedBanner(false);
            }}
            onValidate={(validatedIssues) => {
              const evaluated = evaluateSimulationTurn(scenario, session, values, locale);
              setSession(evaluated.session);
              setLastResult({ ...evaluated.result, issues: validatedIssues });
            }}
          />
        </div>

        {activeMode === "dual" ? (
          <aside className="a2a-sim-sidebar a2a-dual-grid" data-testid="dual-agent-panel">
            {/* Personal Assistant */}
            <section className="a2a-assistant-box" aria-label={t("catalog.sim.personalAssistant")}>
              <div className="a2a-row-between">
                <h2 style={{ fontSize: "1rem" }}>{t("catalog.sim.personalAssistant")}</h2>
                <Badge tone="info">{t("catalog.sim.status." + session.status)}</Badge>
              </div>

              <p className="a2a-small" data-testid="personal-assistant-guidance">
                {lastResult?.applicantAssistantGuidance ?? t("catalog.mode.dualDesc")}
              </p>

              {unresolvedFieldNames ? (
                <div className="a2a-alert a2a-alert-attention" role="status" style={{ padding: "10px 12px" }}>
                  <div className="a2a-alert-body a2a-small">
                    {t("catalog.sim.followUpOnly", { items: unresolvedFieldNames })}
                  </div>
                </div>
              ) : null}

              <div className="a2a-stack" style={{ gap: "6px" }}>
                <strong className="a2a-small">{t("catalog.sim.materialsTitle")}</strong>
                {scenario.syntheticMaterials.map((mat) => (
                  <div
                    key={mat.materialId}
                    className="a2a-row-between"
                    style={{
                      padding: "8px 10px",
                      border: "1px solid var(--line-subtle)",
                      borderRadius: "8px",
                      background: "var(--surface-subtle)",
                    }}
                  >
                    <div className="a2a-stack" style={{ gap: "1px", minWidth: 0, flex: 1 }}>
                      <strong className="a2a-small">{resolveLocalizedText(mat.label, locale).text}</strong>
                      <span className="a2a-small" style={{ fontSize: "0.75rem" }}>
                        {resolveLocalizedText(mat.summary, locale).text}
                      </span>
                    </div>
                    <Button
                      variant="primary"
                      size="sm"
                      data-testid={`sim-load-material-${mat.materialId}`}
                      onClick={() => handleLoadSample(mat.fieldsPatch)}
                    >
                      {t("catalog.sim.loadSample")}
                    </Button>
                  </div>
                ))}
              </div>

              <div className="a2a-row" style={{ gap: "6px" }}>
                <Button
                  variant="secondary"
                  size="sm"
                  data-testid="sim-apply-fix-btn"
                  onClick={handleApplyFix}
                >
                  {t("catalog.sim.applyFix")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  data-testid="sim-trigger-error-btn"
                  onClick={handleTriggerError}
                >
                  {t("catalog.sim.triggerError")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={historyStack.length === 0}
                  data-testid="sim-prev-step-btn"
                  onClick={handlePrevStep}
                >
                  {t("catalog.sim.prevStep")}
                </Button>
              </div>
            </section>

            {/* Intake Assistant (Single deduplicated error feedback with click-to-focus!) */}
            <section className="a2a-assistant-box" aria-label={t("catalog.sim.intakeAssistant")}>
              <div className="a2a-row-between">
                <h2 style={{ fontSize: "1rem" }}>{t("catalog.sim.intakeAssistant")}</h2>
                <Button
                  variant="primary"
                  size="sm"
                  data-testid="sim-run-check-btn"
                  onClick={() => runCheckWithValues(values, false)}
                >
                  {t("catalog.sim.runCheck")}
                </Button>
              </div>

              {lastResult ? (
                lastResult.passed ? (
                  <AlertBanner tone="success" role="status" title={t("catalog.sim.passedTitle")}>
                    <p className="a2a-small" data-testid="intake-assistant-feedback">
                      {lastResult.intakeAssistantFeedback}
                    </p>
                  </AlertBanner>
                ) : (
                  <AlertBanner
                    tone="danger"
                    role="alert"
                    title={t("catalog.sim.needsFixTitle", {
                      count: lastResult.issues.filter((i) => i.blocking).length,
                    })}
                  >
                    <p className="a2a-small" data-testid="intake-assistant-feedback">
                      {lastResult.intakeAssistantFeedback}
                    </p>
                    <ul className="a2a-issue-list" data-testid="sim-issue-list">
                      {lastResult.issues.map((iss, idx) => {
                        const fieldLabel = fieldLabelMap.get(iss.fieldPath) ?? iss.fieldPath;
                        return (
                          <li key={`${iss.errorCode}-${idx}`} className="a2a-issue-item" data-code={iss.errorCode}>
                            <div className="a2a-row-between">
                              <strong>{fieldLabel}</strong>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => focusFieldOnPage(iss.fieldPath)}
                              >
                                {t("action.firstIssue")} →
                              </Button>
                            </div>
                            <span className="a2a-small">{iss.reason}</span>
                            <span className="a2a-small" style={{ color: "var(--ink)" }}>
                              {iss.suggestedAction}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </AlertBanner>
                )
              ) : (
                <p className="a2a-small">{t("catalog.mode.dualDesc")}</p>
              )}

              <p className="a2a-small" style={{ fontSize: "0.75rem" }} data-testid="sim-no-formal-submit-note">
                {t("catalog.sim.noFormalSubmit")}
              </p>
            </section>
          </aside>
        ) : activeMode === "ai" ? (
          <aside className="a2a-sim-sidebar">
            <AiAssistPanel
              definition={scenario.definition}
              formUrl={formUrl}
              currentValues={values}
              onApplyPatch={(patch) => {
                const merged = { ...values, ...patch };
                setValues(merged);
                setClearedBanner(false);
              }}
            />
          </aside>
        ) : null}
      </div>

      <Modal
        open={switchTrigger !== null}
        title={t("catalog.sim.scenarioSwitcher")}
        onClose={() => setSwitchTrigger(null)}
        returnFocusTo={switchTrigger}
      >
        {scenarioGroups.map(({ country, items }) => (
          <section className="a2a-stack" key={country} style={{ gap: "8px" }}>
            <h3 className="a2a-small">{t(`catalog.country.${country}`)}</h3>
            <div className="a2a-grid-2" style={{ gap: "8px" }}>
              {items.map((item) => {
                const current = item.scenarioId === scenario.scenarioId;
                return (
                  <Button
                    key={item.scenarioId}
                    variant={current ? "primary" : "secondary"}
                    aria-current={current ? "page" : undefined}
                    data-testid={`sim-switch-${item.scenarioId}`}
                    style={{
                      justifyContent: "space-between", textAlign: "start", whiteSpace: "normal",
                      minHeight: "44px", padding: "8px 12px",
                    }}
                    onClick={() => {
                      setSwitchTrigger(null);
                      if (!current) navigatePath(`/simulate/${item.scenarioId}`, onNavigate);
                    }}
                  >
                    {resolveLocalizedText(item.title, locale).text}
                    {current && <IconCheck size={16} />}
                  </Button>
                );
              })}
            </div>
          </section>
        ))}
      </Modal>

      <ContributionModal
        open={contribOpen}
        client={client}
        initialKind="correction"
        initialTitle={title}
        initialSourceUrl={scenario.sourceUrl ?? ""}
        initialCategory={scenario.category}
        initialJurisdiction={scenario.jurisdiction}
        onClose={() => setContribOpen(false)}
        onSubmitted={() => setSnapshot(client.getSnapshot())}
      />

      <AiHandoffModal
        open={aiModalOpen}
        onClose={() => setAiModalOpen(false)}
        pageUrl={formUrl}
        title={title}
        definition={scenario.definition}
      />
    </div>
  );
}

export function DualAgentSimulatePage(props: DualAgentSimulatePageProps): React.ReactElement {
  return (
    <CatalogI18nBridge>
      <DualAgentSimulatePageInner {...props} />
    </CatalogI18nBridge>
  );
}
