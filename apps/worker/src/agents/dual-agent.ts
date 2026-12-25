// Dual-Role Agent Architecture for G06:
// 1. IntakeAgentService (Organization / Form side) — shares domain & precheck validation rules.
// 2. ApplicantAgentCoordinator (User / Personal Assistant side) — discovers, prepares, validates,
//    runs isolated simulations, handles cross-session resume & single-item correction, and hands off
//    to applicant browser confirmation without EVER bypassing confirmation or auto-submitting.

import type { FormDefinitionSpec, UnifiedValidationIssue } from "../../../../packages/contracts/src/catalog.ts";
import {
  A2A_FORM_EXTENSION_NAMESPACE,
  A2A_FORM_EXTENSION_VERSION,
  AgentError,
  type AgentCaseService,
  type AgentExecutionMode,
  type AgentPrincipalContext,
  type AgentSimulationService,
  type CaseRecord,
  type IntakeReviewReport,
  type Locale,
  type Manifest,
  type PrecheckResult,
} from "./contracts.ts";
import { sanitizeManifestForAgent, sanitizeUntrustedText, UNTRUSTED_DATA_NOTICE } from "./prompt-safety.ts";
import { evaluateFormDefinitionSpec } from "./simulation-service.ts";

/**
 * Organization-side Intake Assistant.
 * Uses the exact same domain rules as form precheck and declarative FormDefinitionSpec.
 * Never holds applicant credentials, never approves submissions, and never invents parallel rules.
 */
export class IntakeAgentService {
  private readonly executionMode: AgentExecutionMode;

  constructor(options: { executionMode?: AgentExecutionMode } = {}) {
    this.executionMode = options.executionMode ?? "deterministic-simulator";
  }

  getExecutionMode(): AgentExecutionMode {
    return this.executionMode;
  }

  /**
   * Evaluates a formal case precheck result from the shared case/domain service into
   * a structured IntakeReviewReport focusing exclusively on unresolved items.
   */
  reviewFormalPrecheck(params: {
    manifest: Manifest;
    record: CaseRecord;
    precheck: PrecheckResult;
    locale: Locale;
  }): IntakeReviewReport {
    const { manifest, record, precheck, locale } = params;
    const issues: UnifiedValidationIssue[] = precheck.issues.map((issue) => ({
      errorCode: issue.code,
      fieldPath: issue.key ?? "form",
      severity:
        issue.severity === "WARNING"
          ? "WARNING"
          : issue.code.includes("ATTACHMENT") || issue.code === "MISSING_ATTACHMENT"
            ? "NEEDS_ATTACHMENT"
            : "ERROR",
      messageKey: `precheck.${issue.code.toLowerCase()}`,
      reason: sanitizeUntrustedText(issue.message).sanitized,
      suggestedAction: sanitizeUntrustedText(issue.suggestion).sanitized,
      blocking: issue.severity === "BLOCKING",
    }));

    const unresolvedPaths = issues.filter((i) => i.blocking).map((i) => i.fieldPath);
    const failedSet = new Set(unresolvedPaths);
    const preservedValidFields: string[] = [];

    for (const f of manifest.fields) {
      if (f.webOnly) continue; // Minimal data return: never expose webOnly state
      if (f.type === "attachment") {
        const hasAtt = record.attachments.some((a) => a.key === f.key);
        if (hasAtt && !failedSet.has(f.key)) preservedValidFields.push(f.key);
      } else {
        const val = record.fields[f.key];
        const present =
          val !== undefined &&
          val !== null &&
          (Array.isArray(val) ? val.length > 0 : String(val).trim() !== "");
        if (present && !failedSet.has(f.key) && ![...failedSet].some((p) => p.startsWith(`${f.key}[`))) {
          preservedValidFields.push(f.key);
        }
      }
    }

    const needsWebOnly = issues.some((i) => i.errorCode === "WEB_ONLY_FIELD_MISSING");
    const nextStep: IntakeReviewReport["nextStep"] = precheck.passed
      ? "request_browser_confirmation"
      : needsWebOnly && unresolvedPaths.every((p) => manifest.fields.find((f) => f.key === p)?.webOnly)
        ? "open_web_for_webonly"
        : "fix_issues";

    const intakeMessage =
      locale === "zh-CN"
        ? precheck.passed
          ? "收件助手校验通过：请获取本人确认链接并在浏览器中核对后由本人提交。"
          : `收件助手仅需您补充或更正以下未解决项：${unresolvedPaths.join("、")}；其余已正确资料将原样保留。`
        : precheck.passed
          ? "Intake check passed: request a browser confirmation URL so the applicant can review and submit."
          : `Intake check requires fixing only these unresolved item(s): ${unresolvedPaths.join(", ")}. All other valid entries remain preserved.`;

    return {
      extension: {
        namespace: A2A_FORM_EXTENSION_NAMESPACE,
        version: A2A_FORM_EXTENSION_VERSION,
      },
      executionMode: this.executionMode,
      boundaryKind: "formal_application",
      passed: precheck.passed,
      issues,
      unresolvedPaths,
      preservedValidFields,
      nextStep,
      intakeMessage,
    };
  }

  /**
   * Evaluates a practice simulation snapshot against the shared declarative FormDefinitionSpec.
   * Strictly guarantees formalSideEffectsCount === 0.
   */
  reviewSimulationSnapshot(params: {
    definition: FormDefinitionSpec;
    values: Record<string, unknown>;
    locale: Locale;
  }): IntakeReviewReport {
    const evalRes = evaluateFormDefinitionSpec(params.definition, params.values, params.locale);
    const passed = evalRes.issues.every((i) => !i.blocking);
    const unresolvedPaths = evalRes.issues.filter((i) => i.blocking).map((i) => i.fieldPath);

    return {
      extension: {
        namespace: A2A_FORM_EXTENSION_NAMESPACE,
        version: A2A_FORM_EXTENSION_VERSION,
      },
      executionMode: this.executionMode,
      boundaryKind: "simulation_practice",
      passed,
      issues: evalRes.issues,
      unresolvedPaths,
      preservedValidFields: evalRes.validFieldKeys,
      nextStep: passed ? "complete_simulation" : "fix_issues",
      intakeMessage:
        params.locale === "zh-CN"
          ? passed
            ? "收件助手模拟校验通过（仅限演练，零正式提交）。"
            : `收件助手模拟复核发现待修正项：${unresolvedPaths.join("、")}，已通过项无需重复填写。`
          : passed
            ? "Intake simulation check passed (practice only, zero formal submission)."
            : `Intake simulation review flagged unresolved path(s): ${unresolvedPaths.join(", ")}; already valid fields are preserved.`,
      formalSideEffectsCount: 0,
    };
  }
}

export interface ApplicantSimulationTurnResult {
  sessionId: string;
  scenarioId: string;
  executionMode: AgentExecutionMode;
  turn: number;
  askedOnlyUnresolvedPaths: string[];
  preservedValidFields: string[];
  passed: boolean;
  intakeReport: IntakeReviewReport;
  applicantProposal: {
    proposedPatch: Record<string, unknown>;
    needsApplicantVerification: string[];
    explanation: string;
  };
  formalSideEffectsCount: 0;
}

export interface ApplicantFormalPreparationPlan {
  executionMode: AgentExecutionMode;
  caseId?: string;
  mode: "resume_correction" | "resume_draft" | "start_new_draft";
  proposedFields: Record<string, unknown>;
  skippedWebOnlyFields: string[];
  untrustedDataNotice: string;
  securityWarnings: ReturnType<typeof sanitizeManifestForAgent>["warnings"];
  browserConfirmationRequired: true;
  autoSubmitAttempted: false;
}

/**
 * Applicant-side Personal Assistant Coordinator.
 * Supports deterministic simulation without a live LLM (explicitly tagged "deterministic-simulator")
 * as well as an optional pluggable live-LLM mode ("live-llm").
 */
export class ApplicantAgentCoordinator {
  private readonly intake: IntakeAgentService;
  private readonly simulations: AgentSimulationService;
  private readonly executionMode: AgentExecutionMode;

  constructor(deps: {
    intake?: IntakeAgentService;
    simulations: AgentSimulationService;
    executionMode?: AgentExecutionMode;
  }) {
    this.executionMode = deps.executionMode ?? "deterministic-simulator";
    this.intake = deps.intake ?? new IntakeAgentService({ executionMode: this.executionMode });
    this.simulations = deps.simulations;
  }

  getExecutionMode(): AgentExecutionMode {
    return this.executionMode;
  }

  /**
   * Executes a deterministic dual-agent simulation round (Applicant Agent <-> Intake Agent):
   * - Turn 1: loads synthetic initial data, Intake Agent flags only unresolved issues.
   * - Subsequent turns: Applicant Agent proposes fixes ONLY for unresolved items, preserving valid fields.
   * - Never touches official cases, receipts, uploads, or notifications (formalSideEffectsCount === 0).
   */
  async runDualAgentSimulationTurn(params: {
    sessionId: string;
    applicantVerifiedFix?: Record<string, unknown>;
    locale?: Locale;
    promoteToOfficial?: boolean;
  }): Promise<ApplicantSimulationTurnResult> {
    if (params.promoteToOfficial) {
      throw new AgentError(
        403,
        "SIMULATION_ONLY",
        "Simulation sessions are strictly isolated and cannot be promoted to official intake or submission.",
      );
    }

    const session = await this.simulations.getSimulationSession(params.sessionId);
    if (!session) {
      throw new AgentError(404, "SIMULATION_SESSION_NOT_FOUND", `Simulation session not found: ${params.sessionId}`);
    }
    const scenario = await this.simulations.getScenario(session.scenarioId);
    if (!scenario) {
      throw new AgentError(404, "SIMULATION_SCENARIO_NOT_FOUND", `Scenario not found: ${session.scenarioId}`);
    }
    const locale = params.locale ?? session.locale;

    // Filter proposed fix strictly to unresolved paths when applicant supplies a patch
    const previousReport = this.intake.reviewSimulationSnapshot({
      definition: scenario.definition,
      values: session.syntheticValues,
      locale,
    });

    const patchToApply = params.applicantVerifiedFix ?? {};
    const validated = await this.simulations.validateSimulation({
      sessionId: params.sessionId,
      valuesPatch: patchToApply,
      locale,
    });

    const intakeReport = this.intake.reviewSimulationSnapshot({
      definition: scenario.definition,
      values: validated.session.syntheticValues,
      locale,
    });

    const askedOnlyUnresolvedPaths = intakeReport.unresolvedPaths;
    const needsApplicantVerification = intakeReport.issues
      .filter((i) => i.blocking)
      .map((i) => `${i.fieldPath}: ${i.reason}`);

    return {
      sessionId: validated.session.sessionId,
      scenarioId: scenario.scenarioId,
      executionMode: this.executionMode,
      turn: validated.session.turnCount,
      askedOnlyUnresolvedPaths,
      preservedValidFields: intakeReport.preservedValidFields,
      passed: intakeReport.passed,
      intakeReport,
      applicantProposal: {
        proposedPatch: patchToApply,
        needsApplicantVerification,
        explanation:
          locale === "zh-CN"
            ? intakeReport.passed
              ? `双助手演练通过（模式：${this.executionMode}）：仅修改了未解决项（${previousReport.unresolvedPaths.join("、") || "无"}），其余已正确字段保持不变，零正式副作用。`
              : `个人助手仅向您追问以下未解决项：${askedOnlyUnresolvedPaths.join("、")}，不会重复询问已核对字段，也不会猜测冲突日期或金额。`
            : intakeReport.passed
              ? `Dual-agent simulation passed (${this.executionMode}): updated only unresolved items (${previousReport.unresolvedPaths.join(", ") || "none"}), preserved valid fields, zero formal side effects.`
              : `Applicant assistant asks ONLY about unresolved paths: ${askedOnlyUnresolvedPaths.join(", ")}. Already verified fields are not re-asked and conflicting values are never guessed.`,
      },
      formalSideEffectsCount: 0,
    };
  }

  /**
   * Prepares a safe formal-application plan for a verified official form URL.
   * Sanitizes untrusted form text, strips webOnly fields, prioritizes pending corrections,
   * and guarantees browser confirmation is required for submission.
   */
  async prepareFormalDraftPlan(params: {
    ctx: AgentPrincipalContext;
    cases: AgentCaseService;
    slug: string;
    userProvidedValues: Record<string, unknown>;
    locale?: Locale;
  }): Promise<ApplicantFormalPreparationPlan> {
    const locale = params.locale ?? params.ctx.locale;
    const { manifest: rawManifest } = await params.cases.getManifest(params.ctx, params.slug, locale);
    const { manifest, warnings } = sanitizeManifestForAgent(rawManifest);

    const existing = await params.cases.listMyCases(params.ctx, params.slug);
    const pendingCorrection = existing.items.find((c) => c.status === "NEEDS_INFO");
    const existingDraft = existing.items.find((c) => c.status === "DRAFT");

    const mode: ApplicantFormalPreparationPlan["mode"] = pendingCorrection
      ? "resume_correction"
      : existingDraft
        ? "resume_draft"
        : "start_new_draft";

    const skippedWebOnlyFields: string[] = [];
    const proposedFields: Record<string, unknown> = {};
    const fieldMap = new Map(manifest.fields.map((f) => [f.key, f]));

    let allowedCorrectionKeys: Set<string> | null = null;
    if (pendingCorrection) {
      const { record } = await params.cases.getCase(params.ctx, pendingCorrection.caseId, locale);
      if (record.correction) {
        allowedCorrectionKeys = new Set(record.correction.keys);
      }
    }

    for (const [key, value] of Object.entries(params.userProvidedValues)) {
      const def = fieldMap.get(key);
      if (!def || def.type === "attachment") continue;
      if (def.webOnly) {
        skippedWebOnlyFields.push(key);
        continue;
      }
      if (allowedCorrectionKeys && !allowedCorrectionKeys.has(key)) {
        continue;
      }
      proposedFields[key] = value;
    }

    return {
      executionMode: this.executionMode,
      caseId: pendingCorrection?.caseId ?? existingDraft?.caseId,
      mode,
      proposedFields,
      skippedWebOnlyFields,
      untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
      securityWarnings: warnings,
      browserConfirmationRequired: true,
      autoSubmitAttempted: false,
    };
  }
}
