import React, { useMemo, useState } from "react";
import type { SimulationScenario, SimulationScenarioId } from "@a2aform/contracts";
import { AiAssistPanel, GenericFormRenderer } from "../applicant";
import { resolveLocalizedText, useI18n } from "../i18n";
import { Button, Modal } from "../ui";
import { IconCheck, IconExternal, IconGrid, IconSparkles, IconTrash } from "../ui/Icons";
import { AiHandoffModal } from "./AiHandoffModal";
import { CatalogI18nBridge } from "./CatalogI18nBridge";
import { CatalogNavHeader, navigatePath } from "./CatalogNavHeader";
import { getSharedCatalogClient, type CatalogClient } from "./client";
import { practiceCopy } from "./practiceCopy";
import {
  ALL_SIMULATION_SCENARIOS,
  createInitialSimulationSession,
  evaluateSimulationTurn,
  getPracticeSuggestion,
  getSimulationScenario,
  type PracticeSuggestion,
} from "./scenarios";
import "./practice.css";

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

type Answers = Record<string, unknown>;

function ReviewSuggestion({ scenario, suggestion, onConfirm }: {
  scenario: SimulationScenario;
  suggestion: PracticeSuggestion;
  onConfirm: () => void;
}) {
  const { locale } = useI18n();
  const copy = practiceCopy(locale);
  const group = /^(.+)\[(\d+)\]\.(.+)$/.exec(suggestion.fieldPath);
  const parent = scenario.definition.fields.find((f) => f.key === (group?.[1] ?? suggestion.fieldPath));
  const field = group ? parent?.children?.find((f) => f.key === group[3]) : parent;
  if (!field) return null;
  const name = resolveLocalizedText(field.label, locale).text;
  const display = (value: unknown) => {
    const option = field.options?.find((item) => item.value === value);
    if (option) return resolveLocalizedText(option.label, locale).text;
    return value === "" || value == null ? copy.empty : String(value);
  };
  return (
    <div className="practice-proposal" data-testid="sim-issue-list">
      <div aria-live="polite">
        <strong>{copy.review}</strong>
        <p className="practice-change">
          <span>{group ? name + " #" + (Number(group[2]) + 1) : name}</span>
          <s>{display(suggestion.before)}</s>
          <span>→</span>
          <strong>{display(suggestion.after)}</strong>
        </p>
        <p className="a2a-small" data-testid="personal-assistant-guidance">{copy.unchanged}</p>
      </div>
      <Button data-testid="sim-apply-fix-btn" onClick={onConfirm}>{copy.confirm}</Button>
    </div>
  );
}

function PracticeSession({
  scenario,
  onNavigate,
  client: injectedClient,
}: DualAgentSimulatePageProps & { scenario: SimulationScenario }): React.ReactElement {
  const { locale, t } = useI18n();
  const copy = practiceCopy(locale);
  const client = useMemo(() => injectedClient ?? getSharedCatalogClient(), [injectedClient]);
  const snapshot = client.getSnapshot();
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [switchTrigger, setSwitchTrigger] = useState<HTMLButtonElement | null>(null);
  const [activeMode, setActiveMode] = useState<"dual" | "self" | "ai">("dual");
  const [session, setSession] = useState(() =>
    createInitialSimulationSession(scenario.scenarioId as SimulationScenarioId, locale),
  );
  const [values, setValues] = useState<Answers>({});
  const [undo, setUndo] = useState<Answers | null>(null);
  const [sample, setSample] = useState(false);
  const [checked, setChecked] = useState(false);
  const [reset, setReset] = useState(0);
  const blank = Object.keys(values).length === 0;

  // Derive the check from the latest answers and locale. A previous diagnosis
  // must not survive a manual change or an accepted assistant suggestion.
  const result = useMemo(
    () => checked ? evaluateSimulationTurn(scenario, session, values, locale).result : null,
    [checked, locale, scenario, session, values],
  );
  const suggestion = sample && result && !result.passed
    ? getPracticeSuggestion(scenario, values, result.issues)
    : null;

  const edit = (next: Answers) => {
    setValues(next);
    setUndo(null);
  };
  const loadExample = (example: Answers) => {
    if (!blank) return;
    setValues(structuredClone(example));
    setSample(true);
    setChecked(true);
  };
  const clear = () => {
    edit({});
    setSample(false);
    setChecked(false);
    setSession(createInitialSimulationSession(scenario.scenarioId as SimulationScenarioId, locale));
    // Also reset steps, expanded review, AI suggestions and renderer errors.
    setReset((key) => key + 1);
  };

  const title = resolveLocalizedText(scenario.title, locale).text;
  const origin = typeof window === "undefined" ? "https://a2aform.com" : window.location.origin;
  const formUrl = origin + "/simulate/" + scenario.scenarioId;

  return (
    <div className="a2a-wide-page practice-page" data-testid={"g04-simulate-" + scenario.scenarioId}>
      <CatalogNavHeader
        active="simulate"
        connectionMode={snapshot.connectionMode}
        mirrorOrigin={snapshot.mirrorOrigin}
        onNavigate={onNavigate}
      />

      <header className="practice-intro">
        <div className="practice-actions">
          <Button variant="ghost" size="sm" aria-haspopup="dialog" data-testid="sim-switcher"
            onClick={(event) => setSwitchTrigger(event.currentTarget)}>
            <IconGrid size={15} /> {copy.switch}
          </Button>
          {scenario.sourceUrl && (
            <a href={scenario.sourceUrl} target="_blank" rel="noopener noreferrer" data-testid="sim-official-site-link">
              {copy.source} <IconExternal size={13} />
            </a>
          )}
          {scenario.scenarioId === "relocation" && (
            <Button variant="ghost" size="sm" data-testid="sim-open-live-relocation"
              onClick={() => navigatePath("/f/relocation", onNavigate)}>
              {t("catalog.sim.goLiveRelocation")}
            </Button>
          )}
          <Button variant="ghost" size="sm" className="practice-clear" data-testid="sim-clear-btn"
            disabled={blank && !checked && activeMode !== "ai"} onClick={clear}>
            <IconTrash size={14} /> {t("catalog.sim.clearPractice")}
          </Button>
        </div>
        <h1>{title}</h1>
        <p className="a2a-small" data-testid="sim-no-formal-submit-note">{copy.note}</p>
      </header>

      <div className="practice-modes" role="group" aria-label={t("catalog.mode.label")}>
        {(["dual", "self", "ai"] as const).map((mode) => (
          <button key={mode} type="button" aria-pressed={activeMode === mode}
            data-testid={"mode-tab-" + mode} onClick={() => setActiveMode(mode)}>
            {mode === "dual" ? copy.guided : t("catalog.mode." + mode)}
          </button>
        ))}
      </div>

      {blank && reset > 0 && !checked && <p role="status" className="a2a-small">{copy.restart}</p>}
      {activeMode === "dual" && (blank || result) && (
        <aside data-testid="dual-agent-panel" aria-label={copy.guided}>
          {blank && !checked && scenario.syntheticMaterials.map((mat) => (
            <div className="practice-sample" key={mat.materialId}>
              <p className="a2a-small" data-testid="personal-assistant-guidance">{copy.sample}</p>
              <Button size="sm" data-testid={"sim-load-material-" + mat.materialId}
                onClick={() => loadExample(mat.fieldsPatch)}>
                {copy.load}
              </Button>
            </div>
          ))}
          {suggestion && (
            <ReviewSuggestion scenario={scenario} suggestion={suggestion} onConfirm={() => {
              setUndo(values);
              setValues(suggestion.next);
            }} />
          )}
          {!suggestion && result && (
            <div className={result.passed ? "practice-success" : "practice-hint"} role="status">
              {result.passed && <IconCheck size={18} />}
              <p data-testid="intake-assistant-feedback">{result.passed ? copy.done : copy.check}</p>
              {undo && (
                <Button variant="ghost" size="sm" data-testid="sim-prev-step-btn" onClick={() => edit(undo)}>
                  {copy.undo}
                </Button>
              )}
            </div>
          )}
        </aside>
      )}

      <div className={activeMode === "ai" ? "a2a-sim-workbench" : "practice-form"} key={reset}>
        <GenericFormRenderer
          definition={scenario.definition}
          values={values}
          issues={result?.issues}
          practiceOnly
          allowFormalSubmit={false}
          hideErrorSummary={activeMode === "dual" && Boolean(suggestion) && result?.issues.length === 1}
          statusLabel={t("catalog.country." + scenario.jurisdiction)}
          onChangeValues={edit}
          onValidate={() => setChecked(true)}
        />
        {activeMode === "ai" && (
          <aside className="a2a-sim-sidebar">
            <Button variant="ghost" onClick={() => setAiModalOpen(true)}>
              <IconSparkles size={15} /> {copy.ai}
            </Button>
            <AiAssistPanel
              definition={scenario.definition}
              formUrl={formUrl}
              currentValues={values}
              onApplyPatch={(patch) => edit({ ...values, ...patch })}
            />
          </aside>
        )}
      </div>

      {scenario.officialDisclaimer && (
        <p className="a2a-small practice-disclaimer">{resolveLocalizedText(scenario.officialDisclaimer, locale).text}</p>
      )}

      <Modal open={switchTrigger !== null} title={copy.switch}
        onClose={() => setSwitchTrigger(null)} returnFocusTo={switchTrigger}>
        {scenarioGroups.map(({ country, items }) => (
          <section className="a2a-stack" key={country}>
            <h3 className="a2a-small">{t("catalog.country." + country)}</h3>
            <div className="a2a-grid-2">
              {items.map((item) => {
                const current = item.scenarioId === scenario.scenarioId;
                return (
                  <Button
                    key={item.scenarioId}
                    variant={current ? "primary" : "secondary"}
                    aria-current={current ? "page" : undefined}
                    data-testid={"sim-switch-" + item.scenarioId}
                    className="practice-switch"
                    onClick={() => {
                      setSwitchTrigger(null);
                      if (!current) navigatePath("/simulate/" + item.scenarioId, onNavigate);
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

function PracticeUnavailable({ onNavigate }: DualAgentSimulatePageProps) {
  const { locale, t } = useI18n();
  return (
    <div className="practice-page a2a-stack" data-testid="practice-unavailable">
      <h1>{practiceCopy(locale).unavailable}</h1>
      <Button onClick={() => navigatePath("/catalog", onNavigate)}>{t("catalog.detail.backToCatalog")}</Button>
    </div>
  );
}

export function DualAgentSimulatePage(props: DualAgentSimulatePageProps): React.ReactElement {
  const scenario = getSimulationScenario(props.slug);
  return (
    <CatalogI18nBridge>
      {scenario
        ? <PracticeSession key={scenario.scenarioId} {...props} scenario={scenario} />
        : <PracticeUnavailable {...props} />}
    </CatalogI18nBridge>
  );
}
