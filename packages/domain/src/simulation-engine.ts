/**
 * Deterministic Zero-Side-Effect Simulation Engine for A2A Form.
 *
 * - Runs both `self_practice` and `dual_agent` modes deterministically without any LLM.
 * - Evaluates all 13 built-in (and any custom) scenarios via the universal `evaluateForm` engine.
 * - In `dual_agent` mode, Applicant Assistant ONLY follows up on unresolved items (TH-003).
 * - Clearing a session wipes all practice answers with zero residue (TH-003).
 * - Enforces hard zero-side-effect invariant (`formalSideEffectsCount === 0`) and rejects
 *   any attempt to submit or upgrade a simulation session to a formal application (TH-004, TH-005).
 */

import {
  DOMAIN_DEFAULT_LOCALE,
  type DomainLocale,
  type SimulationMode,
  type SimulationResult,
  type SimulationScenario,
  type SimulationSession,
  type SimulationStatus,
  type UnifiedValidationIssue,
} from "./catalog-models.ts";
import { resolveLocalizedText } from "./i18n-messages.ts";
import { evaluateForm } from "./rule-engine.ts";
import { BUILTIN_SIMULATION_SCENARIOS } from "./simulation-scenarios.ts";
import { DomainError } from "./types.ts";

// ---------------------------------------------------------------------------
// 1. Simulation State Machine & PII / Boundary Guards
// ---------------------------------------------------------------------------

const ALLOWED_SIMULATION_TRANSITIONS: Readonly<Record<SimulationStatus, readonly SimulationStatus[]>> = {
  STARTED: ["IN_PROGRESS", "NEEDS_FIX", "COMPLETED", "CLEARED"],
  IN_PROGRESS: ["IN_PROGRESS", "NEEDS_FIX", "COMPLETED", "CLEARED"],
  NEEDS_FIX: ["IN_PROGRESS", "NEEDS_FIX", "COMPLETED", "CLEARED"],
  COMPLETED: ["IN_PROGRESS", "NEEDS_FIX", "CLEARED"],
  CLEARED: ["STARTED"],
};

export function transitionSimulationStatus(
  current: SimulationStatus,
  next: SimulationStatus,
): SimulationStatus {
  const allowed = ALLOWED_SIMULATION_TRANSITIONS[current];
  if (!allowed || !allowed.includes(next)) {
    throw new DomainError("INVALID_STATE", {
      message: `Illegal simulation state transition: ${current} -> ${next}.`,
    });
  }
  return next;
}

const FORBIDDEN_SIMULATION_KEYS = new Set([
  "applicantId",
  "caseId",
  "receiptId",
  "submissionId",
  "instanceId",
  "confirmationId",
  "sessionCookie",
  "accessToken",
  "refreshToken",
  "authorization",
  "tenantSecret",
  "internalWebhookUrl",
  "realSsn",
  "realPassportToken",
]);

const CREDENTIAL_VALUE_RE = /^(?:Bearer\s+[A-Za-z0-9._-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/;

/**
 * Rejects real applicant credentials, formal case identifiers, or auth tokens
 * from ever entering simulation state or simulation outputs.
 */
export function assertNoPersonalOrFormalDataInSimulation(
  payload: unknown,
  path = "",
): void {
  if (payload === null || payload === undefined) return;
  if (typeof payload === "string") {
    if (CREDENTIAL_VALUE_RE.test(payload.trim())) {
      throw new DomainError("UNSAFE_OUTBOUND_CONTENT", {
        message: `Real authentication token is forbidden inside simulation payload at "${path || "root"}".`,
        key: path || undefined,
      });
    }
    return;
  }
  if (Array.isArray(payload)) {
    for (let i = 0; i < payload.length; i++) {
      assertNoPersonalOrFormalDataInSimulation(payload[i], `${path}[${i}]`);
    }
    return;
  }
  if (typeof payload === "object") {
    for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
      const childPath = path ? `${path}.${k}` : k;
      if (FORBIDDEN_SIMULATION_KEYS.has(k)) {
        throw new DomainError("UNSAFE_OUTBOUND_CONTENT", {
          message: `Forbidden personal/formal key "${k}" cannot enter simulation session.`,
          key: childPath,
        });
      }
      assertNoPersonalOrFormalDataInSimulation(v, childPath);
    }
  }
}

// ---------------------------------------------------------------------------
// 2. Dual-Agent Deterministic Guidance & Unresolved Follow-up Extraction
// ---------------------------------------------------------------------------

export interface SimulationRequirementsBrief {
  readonly scenarioId: string;
  readonly title: string;
  readonly jurisdiction: string;
  readonly category: string;
  readonly publicAffairsPracticeOnly: boolean;
  readonly officialDisclaimer?: string;
  readonly sourceUrl?: string;
  readonly sections: readonly { sectionId: string; title: string; fieldKeys: readonly string[] }[];
  readonly requiredAttachments: readonly string[];
  readonly syntheticMaterials: readonly { materialId: string; label: string; summary: string }[];
  readonly completionCriteria: readonly string[];
}

export interface SimulationTurnResult extends SimulationResult {
  readonly sanitizedSyntheticOutput: Readonly<Record<string, unknown>>;
  readonly preservedValidFields: readonly string[];
  readonly unresolvedFieldPaths: readonly string[];
  readonly followUpQuestions: readonly string[];
}

export interface SimulationSideEffectAudit {
  readonly formalCasesCreated: 0;
  readonly formalReceiptsCreated: 0;
  readonly realAttachmentsUploaded: 0;
  readonly outboundEmailsSent: 0;
  readonly formalNotificationsQueued: 0;
}

function buildDualAgentMessages(
  locale: DomainLocale,
  passed: boolean,
  issues: readonly UnifiedValidationIssue[],
  preservedKeys: readonly string[],
): {
  intakeFeedback: string;
  applicantGuidance: string;
  followUpQuestions: string[];
} {
  const blocking = issues.filter((i) => i.blocking);
  const unresolvedPaths = [...new Set(blocking.map((i) => i.fieldPath))];

  if (passed || unresolvedPaths.length === 0) {
    const doneIntake: Record<DomainLocale, string> = {
      "zh-CN": "【受理方模拟助手】全部必填项与规则校验均已通过，本次演练已完成（未产生任何正式办件或外发记录）。",
      en: "[Intake Simulation Assistant] All required fields and declarative checks passed. Practice complete with zero formal side effects.",
      ja: "【受付側シミュレーター】すべての必須項目とルール検証が完了しました（正式申請・外部送信はゼロです）。",
      es: "[Asistente de recepción simulado] Todas las reglas y campos obligatorios superados. Práctica completada sin efectos formales.",
    };
    const doneApplicant: Record<DomainLocale, string> = {
      "zh-CN": "【个人助手】全部项目已核对完成，无需补充其他字段。您可以随时清空本次练习数据。",
      en: "[Personal Assistant] All items verified; no remaining follow-ups. You may clear this practice session anytime.",
      ja: "【個人アシスタント】すべての項目を確認しました。追加質問はありません。いつでも練習内容を消去できます。",
      es: "[Asistente personal] Todo verificado sin preguntas pendientes. Puede borrar esta sesión de práctica cuando desee.",
    };
    return {
      intakeFeedback: doneIntake[locale],
      applicantGuidance: doneApplicant[locale],
      followUpQuestions: [],
    };
  }

  const issueLines = blocking.map((i) => `${i.fieldPath}: ${i.reason}`).join("; ");
  const followUpQuestions = blocking.map((i) => {
    const prefix: Record<DomainLocale, string> = {
      "zh-CN": `仅需处理「${i.fieldPath}」：${i.suggestedAction}`,
      en: `Only update "${i.fieldPath}": ${i.suggestedAction}`,
      ja: `「${i.fieldPath}」のみ修正してください：${i.suggestedAction}`,
      es: `Actualice únicamente "${i.fieldPath}": ${i.suggestedAction}`,
    };
    return prefix[locale];
  });

  const preservedSummary =
    preservedKeys.length > 0 ? preservedKeys.join(", ") : "-";

  const intakeByLocale: Record<DomainLocale, string> = {
    "zh-CN": `【受理方模拟助手】发现 ${blocking.length} 项待修正问题（其余已填项已保留：${preservedSummary}）：${issueLines}`,
    en: `[Intake Simulation Assistant] Found ${blocking.length} blocking issue(s) (preserved valid fields: ${preservedSummary}): ${issueLines}`,
    ja: `【受付側シミュレーター】${blocking.length} 件の要修正項目があります（有効な入力は保持済み: ${preservedSummary}）：${issueLines}`,
    es: `[Asistente de recepción simulado] ${blocking.length} problema(s) pendiente(s) (campos válidos conservados: ${preservedSummary}): ${issueLines}`,
  };

  const applicantByLocale: Record<DomainLocale, string> = {
    "zh-CN": `【个人助手】仅追问未解决的 ${unresolvedPaths.length} 项（${unresolvedPaths.join("、")}），不重复询问已正确填写的内容。${followUpQuestions.join(" ")}`,
    en: `[Personal Assistant] Following up ONLY on ${unresolvedPaths.length} unresolved item(s) (${unresolvedPaths.join(", ")}); already valid fields are skipped. ${followUpQuestions.join(" ")}`,
    ja: `【個人アシスタント】未解決の ${unresolvedPaths.length} 項目（${unresolvedPaths.join("、")}）のみ確認します。正しい入力項目は再質問しません。${followUpQuestions.join(" ")}`,
    es: `[Asistente personal] Consultando SOLO ${unresolvedPaths.length} elemento(s) pendiente(s) (${unresolvedPaths.join(", ")}); los campos válidos no se vuelven a preguntar. ${followUpQuestions.join(" ")}`,
  };

  return {
    intakeFeedback: intakeByLocale[locale],
    applicantGuidance: applicantByLocale[locale],
    followUpQuestions,
  };
}

// ---------------------------------------------------------------------------
// 3. SimulationEngine Class (Stateful Ephemeral Session Store, Zero Formal I/O)
// ---------------------------------------------------------------------------

export interface SimulationEngineOptions {
  readonly scenarios?: readonly SimulationScenario[];
  readonly nowIso?: () => string;
  readonly nextSessionId?: () => string;
}

export class SimulationEngine {
  private readonly scenarios = new Map<string, SimulationScenario>();
  private readonly sessions = new Map<string, SimulationSession>();
  private readonly nowIso: () => string;
  private readonly nextSessionId: () => string;
  private seq = 1;

  constructor(options: SimulationEngineOptions = {}) {
    for (const s of options.scenarios ?? BUILTIN_SIMULATION_SCENARIOS) {
      this.scenarios.set(s.scenarioId, structuredClone(s));
    }
    this.nowIso = options.nowIso ?? (() => new Date().toISOString());
    this.nextSessionId =
      options.nextSessionId ?? (() => `sim_${String(this.seq++).padStart(4, "0")}`);
  }

  registerScenario(scenario: SimulationScenario): void {
    if (scenario.boundaryKind !== "simulation_practice") {
      throw new DomainError("BOUNDARY_VIOLATION", {
        message: "Only simulation_practice scenarios may be registered in SimulationEngine.",
      });
    }
    this.scenarios.set(scenario.scenarioId, structuredClone(scenario));
  }

  listScenarios(): readonly SimulationScenario[] {
    return Array.from(this.scenarios.values()).map((s) => structuredClone(s));
  }

  getScenario(scenarioId: string): SimulationScenario {
    const scenario = this.scenarios.get(scenarioId);
    if (!scenario) {
      throw new DomainError("NOT_FOUND", {
        message: `Simulation scenario "${scenarioId}" not found.`,
      });
    }
    return structuredClone(scenario);
  }

  /**
   * Starts a fresh zero-side-effect simulation session.
   */
  startSession(input: {
    scenarioId: string;
    mode?: SimulationMode;
    locale?: DomainLocale;
  }): SimulationSession {
    const scenario = this.scenarios.get(input.scenarioId);
    if (!scenario) {
      throw new DomainError("NOT_FOUND", {
        message: `Simulation scenario "${input.scenarioId}" not found.`,
      });
    }
    const now = this.nowIso();
    const session: SimulationSession = {
      sessionId: this.nextSessionId(),
      scenarioId: scenario.scenarioId,
      boundaryKind: "simulation_practice",
      mode: input.mode ?? "self_practice",
      status: "STARTED",
      locale: input.locale ?? DOMAIN_DEFAULT_LOCALE,
      syntheticValues: {},
      lastIssues: [],
      turnCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(session.sessionId, session);
    return structuredClone(session);
  }

  getSession(sessionId: string): SimulationSession {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new DomainError("NOT_FOUND", {
        message: `Simulation session "${sessionId}" not found.`,
      });
    }
    return structuredClone(session);
  }

  /**
   * Explains scenario requirements, synthetic materials, and official disclaimers.
   */
  explainRequirements(sessionId: string): SimulationRequirementsBrief {
    const session = this.requireActiveSession(sessionId);
    const scenario = this.scenarios.get(session.scenarioId)!;
    const loc = session.locale;

    return {
      scenarioId: scenario.scenarioId,
      title: resolveLocalizedText(scenario.title, loc).text,
      jurisdiction: scenario.jurisdiction,
      category: scenario.category,
      publicAffairsPracticeOnly: scenario.publicAffairsPracticeOnly,
      ...(scenario.officialDisclaimer
        ? { officialDisclaimer: resolveLocalizedText(scenario.officialDisclaimer, loc).text }
        : {}),
      ...(scenario.sourceUrl ? { sourceUrl: scenario.sourceUrl } : {}),
      sections: scenario.definition.sections.map((sec) => ({
        sectionId: sec.sectionId,
        title: resolveLocalizedText(sec.title, loc).text,
        fieldKeys: [...sec.fieldKeys],
      })),
      requiredAttachments: scenario.definition.attachmentRequirements
        .filter((a) => a.required)
        .map((a) => resolveLocalizedText(a.label, loc).text || a.fieldPath),
      syntheticMaterials: scenario.syntheticMaterials.map((m) => ({
        materialId: m.materialId,
        label: resolveLocalizedText(m.label, loc).text,
        summary: resolveLocalizedText(m.summary, loc).text,
      })),
      completionCriteria: [...scenario.completionCriteria],
    };
  }

  /**
   * Applies a built-in synthetic material preset into the session.
   */
  applySyntheticMaterial(sessionId: string, materialId: string): SimulationSession {
    const session = this.requireActiveSession(sessionId);
    const scenario = this.scenarios.get(session.scenarioId)!;
    const mat = scenario.syntheticMaterials.find((m) => m.materialId === materialId);
    if (!mat) {
      throw new DomainError("NOT_FOUND", {
        message: `Synthetic material "${materialId}" not found in scenario "${scenario.scenarioId}".`,
      });
    }
    return this.updateSyntheticValues(sessionId, mat.fieldsPatch);
  }

  /**
   * Merges synthetic field updates into an active practice session.
   * Preserves previously entered fields and rejects forbidden personal/formal keys.
   */
  updateSyntheticValues(
    sessionId: string,
    patch: Readonly<Record<string, unknown>>,
  ): SimulationSession {
    const session = this.requireActiveSession(sessionId);
    assertNoPersonalOrFormalDataInSimulation(patch);

    const nextStatus = transitionSimulationStatus(session.status, "IN_PROGRESS");
    const nextSession: SimulationSession = {
      ...session,
      status: nextStatus,
      syntheticValues: {
        ...structuredClone(session.syntheticValues),
        ...structuredClone(patch),
      },
      updatedAt: this.nowIso(),
    };
    this.sessions.set(sessionId, nextSession);
    return structuredClone(nextSession);
  }

  /**
   * Runs universal declarative validation & deterministic dual-agent guidance on the session.
   * Always guarantees `formalSideEffectsCount === 0`.
   */
  checkSession(sessionId: string): SimulationTurnResult {
    const session = this.requireActiveSession(sessionId);
    const scenario = this.scenarios.get(session.scenarioId)!;

    assertNoPersonalOrFormalDataInSimulation(session.syntheticValues);

    const evalRes = evaluateForm(scenario.definition, session.syntheticValues, {
      locale: session.locale,
    });

    const nextStatus: SimulationStatus = evalRes.passed ? "COMPLETED" : "NEEDS_FIX";
    transitionSimulationStatus(session.status, nextStatus);

    const blockingIssues = evalRes.issues.filter((i) => i.blocking);
    const unresolvedFieldPaths = [...new Set(blockingIssues.map((i) => i.fieldPath))];
    const preservedValidFields = Object.keys(evalRes.preservedValidValues).sort();

    const updatedSession: SimulationSession = {
      ...session,
      status: nextStatus,
      lastIssues: [...evalRes.issues],
      turnCount: session.turnCount + 1,
      updatedAt: this.nowIso(),
    };
    this.sessions.set(sessionId, updatedSession);

    const dualMsg =
      session.mode === "dual_agent"
        ? buildDualAgentMessages(session.locale, evalRes.passed, evalRes.issues, preservedValidFields)
        : undefined;

    const officialDisclaimer = scenario.officialDisclaimer
      ? resolveLocalizedText(scenario.officialDisclaimer, session.locale).text
      : undefined;

    return {
      sessionId: updatedSession.sessionId,
      scenarioId: updatedSession.scenarioId,
      passed: evalRes.passed,
      status: updatedSession.status,
      issues: [...evalRes.issues],
      ...(dualMsg
        ? {
            applicantAssistantGuidance: dualMsg.applicantGuidance,
            intakeAssistantFeedback: dualMsg.intakeFeedback,
          }
        : {}),
      ...(officialDisclaimer ? { officialDisclaimer } : {}),
      formalSideEffectsCount: 0,
      sanitizedSyntheticOutput: evalRes.sanitizedOutput,
      preservedValidFields,
      unresolvedFieldPaths,
      followUpQuestions: dualMsg?.followUpQuestions ?? [],
    };
  }

  /**
   * Clears a simulation session so ZERO practice answers or issues remain (TH-003).
   */
  clearSession(sessionId: string): SimulationSession {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new DomainError("NOT_FOUND", {
        message: `Simulation session "${sessionId}" not found.`,
      });
    }
    if (session.status !== "CLEARED") {
      transitionSimulationStatus(session.status, "CLEARED");
    }
    const cleared: SimulationSession = {
      ...session,
      status: "CLEARED",
      syntheticValues: {},
      lastIssues: [],
      turnCount: 0,
      updatedAt: this.nowIso(),
    };
    this.sessions.set(sessionId, cleared);
    return structuredClone(cleared);
  }

  /**
   * Hard redline (TH-004 / TH-005 / EX-15): Simulation sessions can NEVER produce
   * a formal submission, receipt, upload, email, or official filing.
   */
  attemptFormalSubmission(sessionId: string): never {
    const session = this.sessions.get(sessionId);
    throw new DomainError("SIMULATION_ONLY", {
      message: `Simulation session "${session?.sessionId ?? sessionId}" is strictly practice-only and cannot be submitted as a formal application.`,
    });
  }

  /**
   * Hard redline (TH-004 / TH-005 / EX-15): Simulation sessions can NEVER be upgraded
   * or converted into a formal application on any official instance.
   */
  attemptUpgradeToFormalApplication(sessionId: string, targetInstanceId: string): never {
    throw new DomainError("SIMULATION_ONLY", {
      message: `Cannot upgrade simulation session "${sessionId}" to formal instance "${targetInstanceId}". Practice data is strictly isolated from formal intake.`,
    });
  }

  /**
   * Returns a read-only zero-side-effect invariant audit confirming zero formal writes.
   */
  getSideEffectAudit(): SimulationSideEffectAudit {
    return {
      formalCasesCreated: 0,
      formalReceiptsCreated: 0,
      realAttachmentsUploaded: 0,
      outboundEmailsSent: 0,
      formalNotificationsQueued: 0,
    };
  }

  private requireActiveSession(sessionId: string): SimulationSession {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new DomainError("NOT_FOUND", {
        message: `Simulation session "${sessionId}" not found.`,
      });
    }
    if (session.status === "CLEARED") {
      throw new DomainError("INVALID_STATE", {
        message: `Simulation session "${sessionId}" has been cleared; start a new session to practice again.`,
      });
    }
    return session;
  }
}
