import React, { useEffect, useMemo, useState } from "react";
import type { SimulationResult, SimulationScenarioId, SimulationSession } from "@a2aform/contracts";
import { AiAssistPanel, GenericFormRenderer } from "../applicant";
import { resolveLocalizedText, useI18n } from "../i18n";
import { AlertBanner, Badge, Button, Card } from "../ui";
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

export interface DualAgentSimulatePageProps {
  slug: string;
  onNavigate?: (to: string) => void;
  client?: CatalogClient;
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

  const scenario = useMemo(() => getSimulationScenario(slug), [slug]);
  const [activeMode, setActiveMode] = useState<"dual" | "self" | "ai">("dual");

  const [session, setSession] = useState<SimulationSession>(() =>
    createInitialSimulationSession(scenario.scenarioId as SimulationScenarioId, locale),
  );
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [historyStack, setHistoryStack] = useState<Array<Record<string, unknown>>>([]);
  const [lastResult, setLastResult] = useState<SimulationResult | null>(null);
  const [clearedBanner, setClearedBanner] = useState(false);

  // Reset ephemeral practice state cleanly when switching scenario
  useEffect(() => {
    setSession(createInitialSimulationSession(scenario.scenarioId as SimulationScenarioId, locale));
    setValues({});
    setHistoryStack([]);
    setLastResult(null);
    setClearedBanner(false);
  }, [scenario.scenarioId]);

  // Re-localize active validation issues when UI locale switches WITHOUT losing entered values (TH-012)
  useEffect(() => {
    if (lastResult && Object.keys(values).length > 0) {
      const evaluated = evaluateSimulationTurn(scenario, { ...session, turnCount: Math.max(0, session.turnCount - 1) }, values, locale);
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
    // Only patches the flagged/corrected fields while preserving all other user edits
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
      : `https://forms.example.org/simulate/${scenario.scenarioId}`;

  const unresolvedFieldNames = useMemo(() => {
    if (!lastResult) return "";
    const labelMap = new Map(
      scenario.definition.fields.map((f) => [
        f.key,
        resolveLocalizedText(f.label, locale, scenario.definition.defaultLocale).text,
      ]),
    );
    return lastResult.issues
      .filter((i) => i.blocking)
      .map((i) => labelMap.get(i.fieldPath) ?? i.fieldPath)
      .filter((v, idx, arr) => arr.indexOf(v) === idx)
      .join(", ");
  }, [lastResult, scenario.definition, locale]);

  return (
    <div className="a2a-wide-page" data-testid={`g04-simulate-${scenario.scenarioId}`}>
      <CatalogNavHeader
        active="simulate"
        connectionMode={snapshot.connectionMode}
        mirrorOrigin={snapshot.mirrorOrigin}
        dataSource={snapshot.connectionMode === "offline" ? "offline_local" : "synthetic_fallback"}
        onNavigate={onNavigate}
        onOpenContribute={() => setContribOpen(true)}
      />

      {/* 13-Scenario Direct Switcher (TH-002) */}
      <Card title={t("catalog.sim.scenarioSwitcher")}>
        <div className="a2a-scenario-strip" role="navigation" aria-label={t("catalog.sim.scenarioSwitcher")}>
          {ALL_SIMULATION_SCENARIOS.map((sc) => {
            const active = sc.scenarioId === scenario.scenarioId;
            return (
              <button
                key={sc.scenarioId}
                type="button"
                className="a2a-chip"
                aria-pressed={active}
                data-testid={`sim-switch-${sc.scenarioId}`}
                onClick={() => navigatePath(`/simulate/${sc.scenarioId}`, onNavigate)}
              >
                {resolveLocalizedText(sc.title, locale).text}
              </button>
            );
          })}
        </div>
      </Card>

      {/* Mandatory Zero-Side-Effects & Non-Official Public-Affairs Banners (TH-004, TH-005) */}
      <AlertBanner
        tone="info"
        role="status"
        title={t("catalog.sim.zeroSideEffectsTitle")}
      >
        <p className="a2a-small a2a-mono" data-testid="sim-turn-meta">
          {t("catalog.sim.turnCounter", {
            turn: session.turnCount,
            status: t(`catalog.sim.status.${session.status}`),
            sideEffects: 0,
          })}
        </p>
      </AlertBanner>

      {scenario.publicAffairsPracticeOnly ? (
        <AlertBanner
          tone="attention"
          title={t("catalog.sim.publicAffairsBanner")}
          actions={
            scenario.sourceUrl ? (
              <a
                className="a2a-btn a2a-btn-secondary a2a-btn-sm"
                href={scenario.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="sim-official-site-link"
              >
                {t("catalog.sim.goOfficialSite")} ↗
              </a>
            ) : undefined
          }
        >
          {scenario.officialDisclaimer ? (
            <p className="a2a-small">{resolveLocalizedText(scenario.officialDisclaimer, locale).text}</p>
          ) : null}
        </AlertBanner>
      ) : null}

      {/* Header + 3-Mode Switcher */}
      <Card>
        <div className="a2a-stack">
          <div className="a2a-row-between">
            <div className="a2a-stack" style={{ gap: "4px" }}>
              <div className="a2a-row">
                <Badge tone="attention" icon="◎">
                  {t("catalog.kind.simulation")}
                </Badge>
                <Badge tone="neutral">{t(`catalog.country.${scenario.jurisdiction}`)}</Badge>
                <Badge tone="neutral">{t(`catalog.category.${scenario.category}`)}</Badge>
              </div>
              <h1>{title}</h1>
            </div>

            <div className="a2a-row">
              {scenario.sourceUrl ? (
                <a
                  className="a2a-btn a2a-btn-secondary a2a-btn-sm"
                  href={scenario.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t("catalog.sim.goOfficialSite")} ↗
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
              <Button
                variant="danger"
                size="sm"
                data-testid="sim-clear-btn"
                onClick={handleClearPractice}
              >
                {t("catalog.sim.clearPractice")}
              </Button>
            </div>
          </div>

          <div className="a2a-tabs" role="tablist" aria-label={t("catalog.mode.label")}>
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
        </div>
      </Card>

      {clearedBanner ? (
        <AlertBanner
          tone="success"
          role="status"
          title={t("catalog.sim.clearedNotice")}
        />
      ) : null}

      {/* Mode C: Dual-Agent Collaborative Simulation */}
      {activeMode === "dual" ? (
        <div className="a2a-dual-grid" data-testid="dual-agent-panel">
          {/* Left: Personal Assistant (Preparation & Unresolved-Only Follow-Up) */}
          <section className="a2a-assistant-box a2a-assistant-personal" aria-label={t("catalog.sim.personalAssistant")}>
            <div className="a2a-row-between">
              <h2>{t("catalog.sim.personalAssistant")}</h2>
              <Badge tone="info" icon="✦">
                {t("catalog.sim.status." + session.status)}
              </Badge>
            </div>

            <p className="a2a-small" data-testid="personal-assistant-guidance">
              {lastResult?.applicantAssistantGuidance ?? t("catalog.mode.dualDesc")}
            </p>

            {unresolvedFieldNames ? (
              <div className="a2a-alert a2a-alert-attention" role="status">
                <div className="a2a-alert-body a2a-small">
                  {t("catalog.sim.followUpOnly", { items: unresolvedFieldNames })}
                </div>
              </div>
            ) : null}

            <div className="a2a-stack" style={{ gap: "8px" }}>
              <strong className="a2a-small">{t("catalog.sim.materialsTitle")}</strong>
              {scenario.syntheticMaterials.map((mat) => (
                <div
                  key={mat.materialId}
                  style={{
                    padding: "10px",
                    border: "1px solid var(--line-subtle)",
                    borderRadius: "var(--radius)",
                    background: "var(--canvas)",
                  }}
                >
                  <div className="a2a-row-between">
                    <div className="a2a-stack" style={{ gap: "2px", minWidth: 0 }}>
                      <strong className="a2a-small">{resolveLocalizedText(mat.label, locale).text}</strong>
                      <span className="a2a-small">{resolveLocalizedText(mat.summary, locale).text}</span>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      data-testid={`sim-load-material-${mat.materialId}`}
                      onClick={() => handleLoadSample(mat.fieldsPatch)}
                    >
                      {t("catalog.sim.loadSample")}
                    </Button>
                  </div>
                </div>
              ))}
            </div>

            <div className="a2a-row">
              <Button
                variant="secondary"
                size="sm"
                data-testid="sim-trigger-error-btn"
                onClick={handleTriggerError}
              >
                {t("catalog.sim.triggerError")}
              </Button>
              <Button
                variant="primary"
                size="sm"
                data-testid="sim-apply-fix-btn"
                onClick={handleApplyFix}
              >
                {t("catalog.sim.applyFix")}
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

          {/* Right: Intake Assistant (Shared Declarative Validation Rules) */}
          <section className="a2a-assistant-box a2a-assistant-intake" aria-label={t("catalog.sim.intakeAssistant")}>
            <div className="a2a-row-between">
              <h2>{t("catalog.sim.intakeAssistant")}</h2>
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
                <AlertBanner
                  tone="success"
                  role="status"
                  title={t("catalog.sim.passedTitle")}
                >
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
                  <p className="a2a-small">{t("renderer.preservedNote")}</p>
                  <ul className="a2a-issue-list" data-testid="sim-issue-list">
                    {lastResult.issues.map((iss, idx) => (
                      <li key={`${iss.errorCode}-${idx}`} className="a2a-issue-item" data-code={iss.errorCode}>
                        <strong className="a2a-mono">{iss.errorCode}</strong>
                        <span className="a2a-small">{iss.reason}</span>
                        <span className="a2a-small">{iss.suggestedAction}</span>
                      </li>
                    ))}
                  </ul>
                </AlertBanner>
              )
            ) : (
              <p className="a2a-small">{t("catalog.mode.dualDesc")}</p>
            )}

            <p className="a2a-small" data-testid="sim-no-formal-submit-note">
              {t("catalog.sim.noFormalSubmit")}
            </p>
          </section>
        </div>
      ) : null}

      {/* Mode B: AI Assist Panel */}
      {activeMode === "ai" ? (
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
      ) : null}

      {/* Unified Schema-Driven Form Renderer (Shared by Dual-Agent & Self-Fill modes) */}
      <GenericFormRenderer
        definition={scenario.definition}
        values={values}
        issues={lastResult?.issues}
        practiceOnly
        allowFormalSubmit={false}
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
