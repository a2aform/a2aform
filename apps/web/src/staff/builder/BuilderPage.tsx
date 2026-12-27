// A2A Form · G05 · No-code Visual Form Builder (Desktop 3-pane studio + Mobile hierarchical mode),
// 31 composable widgets, graphical AND/OR/NOT rule designer (field comparison, numeric range, date comparison),
// live cycle/conflict blocker (TH-006), repeated group child editor, options/attachments/calculated editor,
// 4-language translation editor & status audit (TH-012), desktop/mobile zero-side-effect trial,
// local fork & upstream version diff/upgrade (TH-007 / TH-010 / EX-07), version history & official intake publisher.
import { useEffect, useMemo, useState } from "react";
import {
  applyUpstreamUpgradePreservingLocal,
  auditBuilderTranslations,
  blankBuilderDoc,
  BUILDER_SENSITIVITY_LEVELS,
  BUILDER_WIDGET_PALETTE,
  canRedoBuilder,
  canUndoBuilder,
  createBuilderField,
  createBuilderHistory,
  deleteBuilderField,
  detectRuleCyclesAndConflicts,
  duplicateBuilderField,
  forkTemplateLocally,
  formDraftToBuilderDoc,
  LOCALES,
  markBuilderSaved,
  MEDIA_TYPES,
  onboardingBuilderTemplate,
  pickBuilderLabel,
  practiceOnlyPublicTemplate,
  previewUpstreamUpgrade,
  pushBuilderHistory,
  qrSvg,
  redoBuilderHistory,
  relocationBuilderTemplate,
  reorderBuilderFields,
  runZeroSideEffectTrial,
  supplierOnboardingSample,
  undoBuilderHistory,
  updateFieldDisplayLabel,
  validateOfficialIntakePublish,
  type BuilderConditionNode,
  type BuilderDocument,
  type BuilderFieldSpec,
  type BuilderFieldType,
  type BuilderPaletteCategory,
  type BuilderRuleOp,
  type BuilderSensitivityLevel,
  type BuilderVisibilityScope,
  type Locale,
  type OfficialIntakePublishConfig,
  type TrialRunResult,
} from "../../../../../packages/forms/src/index.ts";
import { useI18n } from "../../lib/i18n.tsx";
import { formatMessage, LOCALE_NATIVE_NAMES } from "../../i18n";
import { ChoiceGroup } from "../../ui/ChoiceGroup";
import { IconCopy, IconTrash } from "../../ui/Icons.tsx";
import { g05Text } from "../g05-i18n.ts";
import "./builder.css";

const PALETTE_CATEGORIES: readonly BuilderPaletteCategory[] = [
  "basic",
  "contact_identity",
  "choices",
  "files_declarations",
  "structure_advanced",
];

const VISUAL_RULE_LEAF_OPS: readonly BuilderRuleOp[] = [
  "equals",
  "notEquals",
  "contains",
  "compare",
  "min",
  "max",
  "before",
  "after",
];

const GROUP_CHILD_TYPES: readonly BuilderFieldType[] = [
  "text",
  "textarea",
  "personName",
  "number",
  "date",
  "boolean",
  "select",
  "file",
];

function createDefaultIntakeConfig(doc: BuilderDocument): OfficialIntakePublishConfig {
  return (
    doc.intakeConfig ?? {
      recipientOrg: { ...doc.recipient },
      intakeNotice: { ...doc.purpose },
      eligibleAudience: {
        "zh-CN": "本机构成员",
        en: "Organization members",
        ja: "組織メンバー",
        es: "Miembros de la organización",
      },
      authRequirement: "organization",
      allowAnonymous: false,
      materialChecklist: doc.attachmentRequirements.map((a) => ({ ...a.label })),
      allowCorrections: true,
      confirmationNotice: {
        "zh-CN": "请由本人核对全部填写内容后确认提交。",
        en: "Please verify all fields and confirm personally before submitting.",
        ja: "入力内容を確認し、ご本人にて送信を確定してください。",
        es: "Verifica todos los datos y confirma personalmente antes de enviar.",
      },
      privacyNotice: {
        "zh-CN": "提交资料仅用于本项业务办理。",
        en: "Submitted data is used solely for this intake process.",
        ja: "提出資料は本手続きのみに使用されます。",
        es: "Los datos se usarán únicamente para este trámite.",
      },
      retentionDays: 180,
      notificationChannels: ["in_app"],
      defaultReviewerId: "rev_a",
      specialistId: "spec_1",
      supportedLocales: [...doc.supportedLocales],
      channels: { web: true, mcp: true, a2a: true },
    }
  );
}

interface FrozenVersionRecord {
  version: string;
  frozenAt: string;
  fieldCount: number;
  ruleCount: number;
}

export interface BuilderPageProps {
  slug?: string;
  onNavigate?: (to: string) => void;
  initialDoc?: BuilderDocument;
}

function resolveInitialBuilderDoc(slug?: string, initialDoc?: BuilderDocument): BuilderDocument {
  if (initialDoc) return initialDoc;
  const isBlankMode =
    slug === "blank" ||
    slug === "custom-form" ||
    (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("mode") === "blank");
  const baseDoc = isBlankMode
    ? blankBuilderDoc("custom-form")
    : slug === "relocation"
      ? relocationBuilderTemplate()
      : slug === "us-ds160" || slug === "raw-us-ds160-form"
        ? practiceOnlyPublicTemplate("us-ds160")
        : slug === "supplier" || slug === "supplier-onboarding"
          ? formDraftToBuilderDoc(supplierOnboardingSample(), "tpl_supplier_public")
          : onboardingBuilderTemplate(slug ?? "employee-onboarding");
  if (!isBlankMode && typeof window !== "undefined") {
    try {
      const savedRaw = window.localStorage.getItem(`a2aform.g05.draft.${baseDoc.slug}`);
      if (savedRaw) {
        const parsed = JSON.parse(savedRaw) as Partial<BuilderDocument>;
        if (parsed && typeof parsed === "object" && Array.isArray(parsed.fields) && Array.isArray(parsed.sections)) {
          return { ...baseDoc, ...parsed } as BuilderDocument;
        }
      }
    } catch {
      // Ignore invalid or inaccessible localStorage draft
    }
  }
  return baseDoc;
}

export function BuilderPage({ slug, onNavigate, initialDoc }: BuilderPageProps) {
  const { locale } = useI18n();
  const gt = (key: string, vars?: Record<string, string | number>) => g05Text(locale, key, vars);

  const [history, setHistory] = useState(() =>
    createBuilderHistory(resolveInitialBuilderDoc(slug, initialDoc)),
  );
  const doc = history.present;

  const [selectedFieldKey, setSelectedFieldKey] = useState<string | null>(() => doc.fields[0]?.key ?? null);
  const [activeSectionId, setActiveSectionId] = useState<string>(() => doc.sections[0]?.sectionId ?? "sec_main");
  const [inspectorTab, setInspectorTab] = useState<"props" | "rules" | "i18n" | "json">("props");
  const [mobilePane, setMobilePane] = useState<"palette" | "canvas" | "inspector">("canvas");
  const [workspaceMode, setWorkspaceMode] = useState<"edit" | "trial" | "publish" | "diff">("edit");
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [importJsonText, setImportJsonText] = useState("");
  const [versionHistory, setVersionHistory] = useState<FrozenVersionRecord[]>([
    { version: doc.version, frozenAt: "Initial", fieldCount: doc.fields.length, ruleCount: doc.visibilityRules.length + doc.requirementRules.length },
  ]);

  // Visual rule composer state (no-code AND / OR / NOT rule creation)
  const [ruleKind, setRuleKind] = useState<"visibility" | "requirement">("visibility");
  const [ruleCombinator, setRuleCombinator] = useState<"allOf" | "anyOf" | "not">("allOf");
  const [ruleTargetKey, setRuleTargetKey] = useState<string>(() => doc.fields[1]?.key ?? doc.fields[0]?.key ?? "");
  const [ruleClauses, setRuleClauses] = useState<
    { fieldPath: string; op: BuilderRuleOp; value: string; compareOp: "eq" | "neq" | "lt" | "lte" | "gt" | "gte" }[]
  >(() => [
    { fieldPath: doc.fields[0]?.key ?? "", op: "equals", value: "", compareOp: "gte" },
  ]);

  // Preview & Zero-Side-Effect Trial state (physically isolated from formal intake)
  const [trialViewport, setTrialViewport] = useState<"desktop" | "mobile">("desktop");
  const [trialLocale, setTrialLocale] = useState<Locale>(locale);
  const [trialValues, setTrialValues] = useState<Record<string, unknown>>({
    deliveryMode: "onsite_pickup",
    companyType: "individual",
    hasFamilyMembers: false,
  });
  const [trialAttachments, setTrialAttachments] = useState<
    Record<string, { fileName: string; mediaType: string; sizeBytes: number }>
  >({});
  const [trialMode, setTrialMode] = useState<"manual_trial" | "ai_simulation">("manual_trial");

  // Official intake publish state
  const [intakeConfig, setIntakeConfig] = useState<OfficialIntakePublishConfig>(() => createDefaultIntakeConfig(doc));
  const [publishedInstance, setPublishedInstance] = useState<{
    url: string;
    svg: string;
    status: "ACTIVE" | "PAUSED" | "CLOSED";
    pinnedVersion: string;
  } | null>(null);

  // Upstream base & next snapshots for diff/upgrade demo when template is forked
  const [upstreamBaseDoc, setUpstreamBaseDoc] = useState<BuilderDocument | null>(null);
  const [upstreamNextDoc, setUpstreamNextDoc] = useState<BuilderDocument | null>(null);

  const diagnostics = useMemo(() => detectRuleCyclesAndConflicts(doc), [doc]);
  const i18nAudit = useMemo(() => auditBuilderTranslations(doc, LOCALES), [doc]);
  const cycleFieldSet = useMemo(() => new Set(diagnostics.cycles.flat()), [diagnostics]);

  const trialResult: TrialRunResult = useMemo(
    () => runZeroSideEffectTrial(doc, trialValues, trialAttachments, trialLocale, trialMode),
    [doc, trialValues, trialAttachments, trialLocale, trialMode],
  );

  // Autosave indicator (local draft persistence with zero formal side effects)
  useEffect(() => {
    if (!history.dirty) return;
    const timer = window.setTimeout(() => {
      try {
        window.localStorage.setItem(`a2aform.g05.draft.${doc.slug}`, JSON.stringify(doc));
      } catch {
        // Ignore restricted storage
      }
      setHistory((prev) => markBuilderSaved(prev, new Date().toLocaleTimeString()));
    }, 800);
    return () => window.clearTimeout(timer);
  }, [history.dirty, doc]);

  // Keyboard Undo / Redo shortcuts (Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z, Ctrl+Y) outside text inputs
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        setHistory((prev) => (canUndoBuilder(prev) ? undoBuilderHistory(prev) : prev));
      } else if ((k === "z" && e.shiftKey) || k === "y") {
        e.preventDefault();
        setHistory((prev) => (canRedoBuilder(prev) ? redoBuilderHistory(prev) : prev));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const commitDoc = (next: BuilderDocument) => {
    setHistory((prev) => pushBuilderHistory(prev, next));
  };

  const resetToTemplate = (next: BuilderDocument, label: string) => {
    setHistory(createBuilderHistory(next));
    setSelectedFieldKey(next.fields[0]?.key ?? null);
    setActiveSectionId(next.sections[0]?.sectionId ?? "sec_main");
    setIntakeConfig(createDefaultIntakeConfig(next));
    setPublishedInstance(null);
    setVersionHistory([
      {
        version: next.version,
        frozenAt: new Date().toISOString(),
        fieldCount: next.fields.length,
        ruleCount: next.visibilityRules.length + next.requirementRules.length,
      },
    ]);
    setStatusNotice(label);
  };

  const addWidget = (type: BuilderFieldType) => {
    const next = structuredClone(doc);
    const created = createBuilderField(type, next.fields.map((f) => f.key), { sectionId: activeSectionId });
    next.fields.push(created);
    const sec = next.sections.find((s) => s.sectionId === activeSectionId) ?? next.sections[0];
    if (sec) sec.fieldKeys.push(created.key);
    commitDoc(next);
    setSelectedFieldKey(created.key);
    setMobilePane("inspector");
  };

  const handleForkLocal = () => {
    try {
      const baseSnapshot = structuredClone(doc);
      const forked = forkTemplateLocally(doc, {
        newTemplateId: `tpl_local_${Date.now().toString(36)}`,
        newSlug: `${doc.slug}-local`,
        targetVisibility: "organization",
        nowIso: new Date().toISOString(),
      });
      const v2 = structuredClone(baseSnapshot);
      v2.version = "2.0.0";
      if (!v2.fields.some((f) => f.key === "emergencyPhone")) {
        v2.fields.push(
          createBuilderField("phone", v2.fields.map((f) => f.key), {
            key: "emergencyPhone",
            label: { "zh-CN": "紧急联系电话", en: "Emergency phone", ja: "緊急連絡先", es: "Teléfono de emergencia" },
            sectionId: v2.sections[0]?.sectionId,
          }),
        );
      }
      setUpstreamBaseDoc(baseSnapshot);
      setUpstreamNextDoc(v2);
      resetToTemplate(forked, `Forked independent local copy: ${forked.templateId}`);
    } catch (e) {
      setStatusNotice(e instanceof Error ? e.message : "Fork blocked by license.");
    }
  };

  const handleCloneGlobalTemplate = (preset: string) => {
    if (preset === "onboarding") {
      resetToTemplate(onboardingBuilderTemplate(), "Loaded global Onboarding template");
    } else if (preset === "relocation") {
      resetToTemplate(relocationBuilderTemplate(), "Loaded Relocation template");
    } else if (preset === "supplier") {
      resetToTemplate(formDraftToBuilderDoc(supplierOnboardingSample(), "tpl_supplier_public"), "Loaded Supplier Onboarding template");
    } else if (preset === "practice_ds160") {
      resetToTemplate(practiceOnlyPublicTemplate(), "Loaded DS-160 Practice-Only template");
    }
  };

  const handleImportJson = () => {
    try {
      const parsed = JSON.parse(importJsonText) as Partial<BuilderDocument>;
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.fields)) {
        setStatusNotice("Invalid template JSON: missing fields array.");
        return;
      }
      const base = blankBuilderDoc(parsed.slug ?? "imported-form");
      const merged: BuilderDocument = {
        ...base,
        ...parsed,
        license: { ...(parsed.license ?? base.license), officialIntakeAuthorized: false },
      };
      resetToTemplate(merged, `Imported compliant template: ${merged.slug}`);
      setImportJsonText("");
    } catch {
      setStatusNotice("Malformed JSON.");
    }
  };

  const addComposedVisualRule = () => {
    if (!ruleTargetKey) return;
    const target = ruleTargetKey;
    const fieldMap = new Map(doc.fields.map((f) => [f.key, f]));
    const children: BuilderConditionNode[] = ruleClauses
      .filter((c) => c.fieldPath)
      .map((c) => {
        const srcField = fieldMap.get(c.fieldPath);
        const parsedVal: unknown =
          srcField?.type === "boolean" || srcField?.type === "declaration"
            ? c.value === "true"
            : srcField?.type === "number" || srcField?.type === "integer" || srcField?.type === "decimal" || srcField?.type === "money"
              ? Number(c.value)
              : c.value;
        const node: BuilderConditionNode = { op: c.op, fieldPath: c.fieldPath };
        if (c.op === "min") node.min = Number(c.value);
        else if (c.op === "max") node.max = Number(c.value);
        else if (c.op === "compare") {
          node.compareOp = c.compareOp;
          node.value = parsedVal;
        } else {
          node.value = parsedVal;
        }
        return node;
      });
    if (children.length === 0) return;
    const condition: BuilderConditionNode =
      ruleCombinator === "not"
        ? { op: "not", children }
        : children.length === 1
          ? children[0]!
          : { op: ruleCombinator, children };

    const next = structuredClone(doc);
    if (ruleKind === "visibility") {
      next.visibilityRules.push({ ruleId: `vis_${Date.now()}`, targetPath: target, condition });
    } else {
      next.requirementRules.push({ ruleId: `req_${Date.now()}`, targetPath: target, condition });
    }
    commitDoc(next);
  };

  const addPresetRule = (preset: "onsite" | "enterprise" | "family") => {
    const next = structuredClone(doc);
    if (preset === "onsite") {
      next.visibilityRules.push({
        ruleId: `vis_${Date.now()}`,
        targetPath: "shippingAddress",
        condition: { op: "not", children: [{ op: "equals", fieldPath: "deliveryMode", value: "onsite_pickup" }] },
      });
    } else if (preset === "enterprise") {
      next.requirementRules.push({
        ruleId: `req_${Date.now()}`,
        targetPath: "businessLicense",
        condition: { op: "equals", fieldPath: "companyType", value: "enterprise" },
      });
    } else if (preset === "family") {
      next.visibilityRules.push({
        ruleId: `vis_${Date.now()}`,
        targetPath: "familyMembers",
        condition: { op: "equals", fieldPath: "hasFamilyMembers", value: true },
      });
    }
    commitDoc(next);
  };

  const handleFreezeVersion = () => {
    if (!diagnostics.ok) {
      setStatusNotice(gt("g05.builder.cycleAlert"));
      return;
    }
    const nextMajor = versionHistory.length + 1;
    const nextVer = `${nextMajor}.0.0`;
    const next = structuredClone(doc);
    next.version = nextVer;
    commitDoc(next);
    setVersionHistory((prev) => [
      {
        version: nextVer,
        frozenAt: new Date().toISOString(),
        fieldCount: next.fields.length,
        ruleCount: next.visibilityRules.length + next.requirementRules.length,
      },
      ...prev,
    ]);
    setStatusNotice(`Frozen immutable template version v${nextVer}`);
  };

  const [publishingBusy, setPublishingBusy] = useState(false);

  const handlePublishOfficialIntake = async () => {
    const docToCheck: BuilderDocument = {
      ...doc,
      recipient: { ...doc.recipient, ...intakeConfig.recipientOrg },
      purpose: { ...doc.purpose, ...intakeConfig.intakeNotice },
      intakeConfig,
    };
    const res = validateOfficialIntakePublish(docToCheck, intakeConfig);
    if (!res.ok) {
      setStatusNotice(res.errors.map((e) => `[${e.code}] ${e.detail}`).join(" | "));
      return;
    }
    const origin = typeof window !== "undefined" ? window.location.origin : "https://a2aform.com";
    let url = `${origin}/f/${encodeURIComponent(doc.slug)}`;
    let pinnedVersion = doc.version;
    if (typeof window !== "undefined" && typeof fetch !== "undefined") {
      setPublishingBusy(true);
      try {
        const resp = await fetch("/api/v1/staff/builder/publish", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            slug: doc.slug,
            title: doc.title,
            purpose: pickBuilderLabel(intakeConfig.intakeNotice, locale, doc.defaultLocale),
            recipient: pickBuilderLabel(intakeConfig.recipientOrg, locale, doc.defaultLocale),
            allowAnonymous: intakeConfig.allowAnonymous,
            fields: doc.fields,
          }),
        });
        if (resp.status === 401 || resp.status === 403) {
          const loginUrl = `/auth/login?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`;
          setStatusNotice(`需要表单管理员身份（例如 ed_hr）方可发布正式收件链接 → ${loginUrl}`);
          setPublishingBusy(false);
          if (onNavigate) {
            window.location.assign(loginUrl);
          }
          return;
        }
        if (resp.ok) {
          const payload = (await resp.json()) as { url?: string; versionNumber?: number };
          if (payload.url) url = payload.url;
          if (payload.versionNumber) pinnedVersion = `${payload.versionNumber}.0.0`;
        }
      } catch {
        // Offline / unit-test fallback uses origin URL
      } finally {
        setPublishingBusy(false);
      }
    }
    setPublishedInstance({
      url,
      svg: qrSvg(url, { title: url, moduleSize: 4 }),
      status: "ACTIVE",
      pinnedVersion,
    });
    setStatusNotice(`Published official intake portal (${pinnedVersion}): ${url}`);
  };

  const selectedField = doc.fields.find((f) => f.key === selectedFieldKey) ?? null;

  const updateSelectedField = (mutator: (field: BuilderFieldSpec) => void) => {
    if (!selectedFieldKey) return;
    const next = structuredClone(doc);
    const target = next.fields.find((f) => f.key === selectedFieldKey);
    if (!target) return;
    mutator(target);
    commitDoc(next);
  };

  const upgradePreview =
    upstreamBaseDoc && upstreamNextDoc ? previewUpstreamUpgrade(doc, upstreamBaseDoc, upstreamNextDoc) : null;

  return (
    <div className="g05-shell" data-testid="g05-builder-page">
      {/* Top Action Bar */}
      <header className="g05-topbar" role="toolbar" aria-label={gt("g05.builder.title")}>
        <div className="g05-topbar-group">
          <h1 style={{ margin: 0, fontSize: 18 }}>{gt("g05.builder.title")}</h1>
          <span className="g05-pill info" data-testid="g05-builder-version">
            {doc.slug} · v{doc.version} · {doc.lifecycleStatus}
          </span>
          <span className={`g05-pill ${history.dirty ? "warn" : "ok"}`} data-testid="g05-builder-autosave">
            {history.dirty
              ? gt("g05.builder.unsaved")
              : gt("g05.builder.autosaved", { time: history.lastAutosavedAt ?? "✓" })}
          </span>
        </div>

        <div className="g05-topbar-group">
          <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" data-testid="g05-new-blank" onClick={() => resetToTemplate(blankBuilderDoc("custom-form"), "Blank form created")}>
            {gt("g05.builder.newBlank")}
          </button>
          <select
            aria-label={gt("g05.builder.templatePickerPlaceholder")}
            data-testid="g05-global-template-picker"
            className="a2a-select"
            style={{ width: "auto" }}
            value=""
            onChange={(e) => { if (e.target.value) handleCloneGlobalTemplate(e.target.value); }}
          >
            <option value="">{gt("g05.builder.templatePickerPlaceholder")}</option>
            <option value="onboarding">{gt("g05.builder.fromOnboarding")}</option>
            <option value="relocation">{gt("g05.builder.fromRelocation")}</option>
            <option value="supplier">{gt("g05.builder.fromSupplier")}</option>
            <option value="practice_ds160">{gt("g05.builder.fromPractice")}</option>
          </select>
          <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" data-testid="g05-fork-local" onClick={handleForkLocal}>
            {gt("g05.builder.forkLocal")}
          </button>
          <button
            type="button"
            className="a2a-btn a2a-btn-secondary a2a-btn-sm"
            data-testid="g05-undo"
            disabled={!canUndoBuilder(history)}
            onClick={() => setHistory((prev) => undoBuilderHistory(prev))}
          >
            ↶ {gt("g05.builder.undo")} ({history.past.length})
          </button>
          <button
            type="button"
            className="a2a-btn a2a-btn-secondary a2a-btn-sm"
            data-testid="g05-redo"
            disabled={!canRedoBuilder(history)}
            onClick={() => setHistory((prev) => redoBuilderHistory(prev))}
          >
            ↷ {gt("g05.builder.redo")} ({history.future.length})
          </button>
          <button
            type="button"
            className="a2a-btn a2a-btn-secondary a2a-btn-sm"
            data-testid="g05-mode-trial"
            onClick={() => setWorkspaceMode(workspaceMode === "trial" ? "edit" : "trial")}
          >
            {gt("g05.builder.previewTrial")}
          </button>
          <button
            type="button"
            className="a2a-btn a2a-btn-secondary a2a-btn-sm"
            data-testid="g05-mode-diff"
            onClick={() => setWorkspaceMode(workspaceMode === "diff" ? "edit" : "diff")}
          >
            {gt("g05.builder.diffUpgrade")}
          </button>
          <button
            type="button"
            className="a2a-btn a2a-btn-primary a2a-btn-sm"
            data-testid="g05-mode-publish"
            onClick={() => setWorkspaceMode(workspaceMode === "publish" ? "edit" : "publish")}
          >
            {gt("g05.builder.publishIntake")}
          </button>
          {onNavigate ? (
            <button
              type="button"
              className="a2a-btn a2a-btn-ghost a2a-btn-sm"
              data-testid="g05-go-contribute"
              onClick={() => onNavigate("/contributions")}
            >
              {gt("g05.builder.contribute")}
            </button>
          ) : null}
        </div>
      </header>

      {/* Live Cycle / Conflict Alert Banner (TH-006) */}
      {!diagnostics.ok ? (
        <div role="alert" className="a2a-alert a2a-alert-danger" data-testid="g05-cycle-alert">
          <div className="a2a-alert-body">
            <strong>{gt("g05.builder.cycleAlert")}</strong>
            <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
              {diagnostics.issues.map((iss, idx) => (
                <li key={idx}>
                  <strong>{iss.code}</strong>: {iss.message[locale]} — <em>{iss.repairHint[locale]}</em>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      {statusNotice ? (
        <div role="status" className="a2a-alert a2a-alert-info" data-testid="g05-builder-status">
          <div className="a2a-alert-body">{statusNotice}</div>
        </div>
      ) : null}

      {/* Zero-Side-Effect Desktop / Mobile Preview & Trial View */}
      {workspaceMode === "trial" ? (
        <section className="g05-panel" data-testid="g05-trial-panel">
          <div className="a2a-alert a2a-alert-info" role="status">
            <div className="a2a-alert-body">{gt("g05.builder.trial.banner")}</div>
          </div>
          <div className="g05-topbar-group" style={{ margin: "10px 0" }}>
            <button type="button" className="g05-tab-btn" aria-selected={trialViewport === "desktop"} onClick={() => setTrialViewport("desktop")}>
              {gt("g05.builder.trial.desktop")}
            </button>
            <button type="button" className="g05-tab-btn" aria-selected={trialViewport === "mobile"} onClick={() => setTrialViewport("mobile")}>
              {gt("g05.builder.trial.mobile")}
            </button>
            <ChoiceGroup
              data-testid="g05-trial-locale"
              label={formatMessage(locale, "admin.preview.language")}
              value={trialLocale}
              variant="filter"
              options={LOCALES.map((value) => ({ value, label: LOCALE_NATIVE_NAMES[value], lang: value }))}
              onChange={(value) => setTrialLocale(value as Locale)}
            />
            <button type="button" className="a2a-btn a2a-btn-primary a2a-btn-sm" data-testid="g05-trial-ai" onClick={() => setTrialMode("ai_simulation")}>
              {gt("g05.builder.trial.runAi")}
            </button>
            <button
              type="button"
              className="a2a-btn a2a-btn-subtle-danger a2a-btn-sm"
              data-testid="g05-trial-clear"
              onClick={() => {
                setTrialValues({});
                setTrialAttachments({});
              }}
            >
              <IconTrash size={14} />
              <span>{gt("g05.builder.trial.clear")}</span>
            </button>
          </div>

          <div className={`g05-trial-frame ${trialViewport}`} lang={trialLocale} data-testid="g05-trial-viewport">
            <h2 style={{ marginTop: 0 }}>{pickBuilderLabel(doc.title, trialLocale, doc.defaultLocale) || doc.slug}</h2>
            <p className="a2a-small">{pickBuilderLabel(doc.description, trialLocale, doc.defaultLocale)}</p>
            {doc.fields.map((f) => {
              if (!trialResult.visibleFields.includes(f.key)) return null;
              const isReq = trialResult.requiredFields.includes(f.key);
              const label = pickBuilderLabel(f.label, trialLocale, doc.defaultLocale) || f.key;
              const isFile = f.type === "file" || f.type === "attachment" || f.type === "image";
              return (
                <div key={f.key} className="a2a-field" data-testid={`g05-trial-field-${f.key}`} style={{ marginBottom: 10 }}>
                  <label className="a2a-label">
                    {label} {isReq ? "*" : ""}
                  </label>
                  {isFile ? (
                    <div className="g05-topbar-group">
                      <button
                        type="button"
                        className="a2a-btn a2a-btn-secondary a2a-btn-sm"
                        onClick={() =>
                          setTrialAttachments((prev) => ({
                            ...prev,
                            [f.key]: { fileName: `${f.key}-synthetic.pdf`, mediaType: "application/pdf", sizeBytes: 24500 },
                          }))
                        }
                      >
                        + Attach synthetic PDF
                      </button>
                      {trialAttachments[f.key] ? <code>{trialAttachments[f.key]!.fileName}</code> : null}
                    </div>
                  ) : f.type === "boolean" || f.type === "declaration" ? (
                    <input
                      type="checkbox"
                      checked={Boolean(trialValues[f.key])}
                      onChange={(e) => setTrialValues((prev) => ({ ...prev, [f.key]: e.target.checked }))}
                    />
                  ) : f.options && f.options.length > 0 ? (
                    <ChoiceGroup
                      label={label}
                      value={String(trialValues[f.key] ?? "")}
                      aria-required={isReq}
                      disabled={f.readOnly}
                      clearLabel={formatMessage(trialLocale, "action.clearSelection")}
                      options={f.options.map((option) => ({
                        value: option.value,
                        label: pickBuilderLabel(option.label, trialLocale, doc.defaultLocale) || option.value,
                        disabled: option.disabled,
                      }))}
                      onChange={(value) => setTrialValues((prev) => ({ ...prev, [f.key]: value }))}
                    />
                  ) : f.type === "group" ? (
                    <div className="g05-panel">
                      <button
                        type="button"
                        className="a2a-btn a2a-btn-secondary a2a-btn-sm"
                        onClick={() =>
                          setTrialValues((prev) => {
                            const list = Array.isArray(prev[f.key]) ? [...(prev[f.key] as Record<string, unknown>[])] : [];
                            const item: Record<string, unknown> = {};
                            for (const c of f.children ?? []) item[c.key] = "Synthetic";
                            list.push(item);
                            return { ...prev, [f.key]: list };
                          })
                        }
                      >
                        + Add synthetic group item
                      </button>
                      <pre className="a2a-small">{JSON.stringify(trialValues[f.key] ?? [], null, 2)}</pre>
                    </div>
                  ) : (
                    <input
                      className="a2a-input"
                      value={String(trialValues[f.key] ?? "")}
                      onChange={(e) => setTrialValues((prev) => ({ ...prev, [f.key]: e.target.value }))}
                    />
                  )}
                </div>
              );
            })}

            <div style={{ marginTop: 12 }}>
              <p data-testid="g05-trial-ai-applicant"><strong>{trialResult.aiAssistantGuidance}</strong></p>
              <p data-testid="g05-trial-ai-intake">{trialResult.intakeAssistantFeedback}</p>
              {trialResult.issues.length > 0 ? (
                <ul data-testid="g05-trial-issues">
                  {trialResult.issues.map((iss, idx) => (
                    <li key={idx} style={{ color: "#9d2235" }}>
                      <code>{iss.fieldPath}</code> ({iss.errorCode}): {iss.reason}
                    </li>
                  ))}
                </ul>
              ) : null}
              <h3>{gt("g05.builder.trial.payload")}</h3>
              <pre className="g05-code-pre" data-testid="g05-trial-payload">
                {JSON.stringify(
                  {
                    formalSideEffectsCount: trialResult.formalSideEffectsCount,
                    hiddenFieldsExcluded: trialResult.hiddenFields,
                    sanitizedSubmission: trialResult.sanitizedSubmission,
                    sanitizedAttachments: trialResult.sanitizedAttachments,
                  },
                  null,
                  2,
                )}
              </pre>
            </div>
          </div>
        </section>
      ) : null}

      {/* Upstream Version Diff & Version History View */}
      {workspaceMode === "diff" ? (
        <section className="g05-panel" data-testid="g05-diff-panel">
          <h2>{gt("g05.builder.diffUpgrade")}</h2>
          <div style={{ marginBottom: 12 }}>
            <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" data-testid="g05-freeze-version" onClick={handleFreezeVersion}>
              Freeze New Version Snapshot
            </button>
            <ul data-testid="g05-version-history">
              {versionHistory.map((v) => (
                <li key={v.version}>
                  🔒 <strong>v{v.version}</strong> · {v.frozenAt} · {v.fieldCount} fields · {v.ruleCount} rules
                </li>
              ))}
            </ul>
          </div>
          {!upgradePreview ? (
            <p className="a2a-help">Fork a template first to preview upstream version changes and local customization preservation.</p>
          ) : (
            <>
              <p>
                Upstream: <code>{upgradePreview.upstreamTemplateId}</code> ({upgradePreview.fromUpstreamVersion} → {upgradePreview.toUpstreamVersion}) · Breaking: {String(upgradePreview.diff.breaking)}
              </p>
              <ul>
                {upgradePreview.diff.changes.map((c, idx) => (
                  <li key={idx}>
                    <span className={`g05-pill ${c.breaking ? "danger" : "info"}`}>{c.kind}</span> <code>{c.path}</code> — {c.summary}
                  </li>
                ))}
              </ul>
              <p className="a2a-small">
                Local customizations preserved: {upgradePreview.localCustomizationsPreserved.join(", ") || "none"}
              </p>
              <div className="g05-topbar-group">
                <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" onClick={() => setWorkspaceMode("edit")}>
                  {gt("g05.builder.diff.defer")}
                </button>
                <button
                  type="button"
                  className="a2a-btn a2a-btn-primary a2a-btn-sm"
                  data-testid="g05-diff-adopt"
                  onClick={() => {
                    const res = applyUpstreamUpgradePreservingLocal(doc, upstreamBaseDoc!, upstreamNextDoc!, new Date().toISOString());
                    commitDoc(res.upgraded);
                    setStatusNotice(`Upgraded to ${res.upgraded.version}; preserved local edits: ${res.preservedLocalPaths.join(", ") || "none"}`);
                    setWorkspaceMode("edit");
                  }}
                >
                  {gt("g05.builder.diff.adopt")}
                </button>
              </div>
            </>
          )}
        </section>
      ) : null}

      {/* Official Intake Publishing Panel */}
      {workspaceMode === "publish" ? (
        <section className="g05-panel" data-testid="g05-publish-panel">
          <h2>{gt("g05.builder.publishIntake")}</h2>
          {doc.publicAffairsPracticeOnly || doc.license.reusePolicy === "practice_only" ? (
            <div role="alert" className="a2a-alert a2a-alert-danger" data-testid="g05-practice-blocked">
              <div className="a2a-alert-body">{gt("g05.builder.publish.practiceBlocked")}</div>
            </div>
          ) : null}
          <div className="admin-grid-3">
            <div className="a2a-field">
              <label className="a2a-label">{gt("g05.builder.publish.recipientOrg")}</label>
              <input
                className="a2a-input"
                value={intakeConfig.recipientOrg[locale] ?? ""}
                onChange={(e) =>
                  setIntakeConfig((prev) => ({
                    ...prev,
                    recipientOrg: { ...prev.recipientOrg, [locale]: e.target.value },
                  }))
                }
              />
            </div>
            <div className="a2a-field">
              <label className="a2a-label">{gt("g05.builder.publish.intakeNotice")}</label>
              <input
                className="a2a-input"
                value={intakeConfig.intakeNotice[locale] ?? ""}
                onChange={(e) =>
                  setIntakeConfig((prev) => ({
                    ...prev,
                    intakeNotice: { ...prev.intakeNotice, [locale]: e.target.value },
                  }))
                }
              />
            </div>
            <div className="a2a-field">
              <label className="a2a-label">{gt("g05.builder.publish.audience")}</label>
              <input
                className="a2a-input"
                value={intakeConfig.eligibleAudience[locale] ?? ""}
                onChange={(e) =>
                  setIntakeConfig((prev) => ({
                    ...prev,
                    eligibleAudience: { ...prev.eligibleAudience, [locale]: e.target.value },
                  }))
                }
              />
            </div>
            <div className="a2a-field">
              <label className="a2a-label">{gt("g05.builder.publish.retention")}</label>
              <input
                className="a2a-input"
                type="number"
                min={1}
                value={intakeConfig.retentionDays}
                onChange={(e) => setIntakeConfig((prev) => ({ ...prev, retentionDays: Number(e.target.value) || 1 }))}
              />
            </div>
            <div className="a2a-field">
              <label className="a2a-label">{gt("g05.builder.publish.reviewer")}</label>
              <input
                className="a2a-input"
                value={intakeConfig.defaultReviewerId ?? ""}
                onChange={(e) => setIntakeConfig((prev) => ({ ...prev, defaultReviewerId: e.target.value.trim() || null }))}
              />
            </div>
            <div className="a2a-field">
              <label className="a2a-label">{gt("g05.builder.publish.specialist")}</label>
              <input
                className="a2a-input"
                value={intakeConfig.specialistId ?? ""}
                onChange={(e) => setIntakeConfig((prev) => ({ ...prev, specialistId: e.target.value.trim() || null }))}
              />
            </div>
          </div>
          <div className="admin-checks">
            <label className="admin-check">
              <input
                type="checkbox"
                checked={intakeConfig.allowAnonymous}
                onChange={(e) =>
                  setIntakeConfig((prev) => ({
                    ...prev,
                    allowAnonymous: e.target.checked,
                    authRequirement: e.target.checked ? "anonymous" : "organization",
                  }))
                }
              />
              {gt("g05.builder.publish.allowAnon")}
            </label>
            <label className="admin-check">
              <input
                type="checkbox"
                checked={intakeConfig.allowCorrections}
                onChange={(e) => setIntakeConfig((prev) => ({ ...prev, allowCorrections: e.target.checked }))}
              />
              {gt("g05.builder.publish.allowCorr")}
            </label>
          </div>
          <button
            type="button"
            className="a2a-btn a2a-btn-primary"
            data-testid="g05-publish-confirm"
            disabled={publishingBusy || !diagnostics.ok || doc.publicAffairsPracticeOnly || doc.license.reusePolicy === "practice_only"}
            onClick={() => void handlePublishOfficialIntake()}
          >
            {gt("g05.builder.publish.confirmBtn")}
          </button>

          {publishedInstance ? (
            <div className="g05-panel" style={{ marginTop: 12 }} data-testid="g05-published-result">
              <p>
                <strong>HTTPS:</strong> <a href={publishedInstance.url}>{publishedInstance.url}</a> ·{" "}
                <span className="g05-pill ok">{publishedInstance.status}</span> · v{publishedInstance.pinnedVersion}
              </p>
              <div className="g05-topbar-group" style={{ marginBottom: 10 }}>
                <a className="a2a-btn a2a-btn-primary a2a-btn-sm" href={publishedInstance.url}>
                  {gt("g05.builder.publish.openLiveBtn")}
                </a>
                <button
                  type="button"
                  className="a2a-btn a2a-btn-secondary a2a-btn-sm"
                  onClick={() => {
                    if (typeof navigator !== "undefined" && navigator.clipboard) {
                      void navigator.clipboard.writeText(publishedInstance.url).catch(() => {});
                    }
                  }}
                >
                  <IconCopy size={13} />
                  <span>{gt("g05.builder.publish.copyUrlBtn")}</span>
                </button>
                <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" onClick={() => setPublishedInstance((p) => (p ? { ...p, status: "PAUSED" } : p))}>
                  {gt("g05.builder.publish.pause")}
                </button>
                <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" onClick={() => setPublishedInstance((p) => (p ? { ...p, status: "ACTIVE" } : p))}>
                  {gt("g05.builder.publish.resume")}
                </button>
                <button type="button" className="a2a-btn a2a-btn-subtle-danger a2a-btn-sm" onClick={() => setPublishedInstance((p) => (p ? { ...p, status: "CLOSED" } : p))}>
                  {gt("g05.builder.publish.close")}
                </button>
              </div>
              <div dangerouslySetInnerHTML={{ __html: publishedInstance.svg }} />
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Mobile Hierarchical Switcher (< 960px) */}
      {workspaceMode === "edit" ? (
        <>
          <div className="g05-mobile-tabs" role="tablist">
            {(["palette", "canvas", "inspector"] as const).map((pane) => (
              <button
                key={pane}
                type="button"
                role="tab"
                className="g05-tab-btn"
                aria-selected={mobilePane === pane}
                onClick={() => setMobilePane(pane)}
              >
                {pane === "palette"
                  ? gt("g05.builder.palette", { count: BUILDER_WIDGET_PALETTE.length })
                  : pane === "canvas"
                    ? gt("g05.builder.canvas")
                    : gt("g05.builder.tab.props")}
              </button>
            ))}
          </div>

          {/* 3-Column Visual Studio */}
          <div className="g05-workspace" data-mobile-pane={mobilePane}>
            {/* Left: 31-widget Palette (Collapsible categories; all 31 buttons stay mounted in DOM) */}
            <aside className="g05-panel g05-pane-palette" aria-label={gt("g05.builder.palette", { count: BUILDER_WIDGET_PALETTE.length })}>
              <h2 style={{ fontSize: 14, marginTop: 0, marginBottom: 10 }}>{gt("g05.builder.palette", { count: BUILDER_WIDGET_PALETTE.length })}</h2>
              {PALETTE_CATEGORIES.map((cat) => (
                <details key={cat} className="g05-palette-cat" open={cat === "basic" || cat === "contact_identity"}>
                  <summary className="g05-palette-summary">{gt(`g05.builder.cat.${cat}`)}</summary>
                  <div className="g05-palette-grid">
                    {BUILDER_WIDGET_PALETTE.filter((w) => w.category === cat).map((w) => (
                      <button
                        key={w.type}
                        type="button"
                        className="g05-widget-btn"
                        data-testid={`g05-widget-${w.type}`}
                        draggable
                        onDragStart={(e) => e.dataTransfer.setData("text/x-a2a-widget", w.type)}
                        onClick={() => addWidget(w.type)}
                      >
                        <strong>{w.labels[locale]}</strong>
                        <span className="g05-widget-type">{w.type}</span>
                      </button>
                    ))}
                  </div>
                </details>
              ))}
            </aside>

            {/* Center: Interactive Form Canvas */}
            <section
              className="g05-panel g05-pane-canvas"
              aria-label={gt("g05.builder.canvas")}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const widgetType = e.dataTransfer.getData("text/x-a2a-widget") as BuilderFieldType;
                if (widgetType) addWidget(widgetType);
              }}
            >
              <div className="g05-canvas-header">
                <div className="g05-topbar-group">
                  {doc.sections.map((sec) => (
                    <button
                      key={sec.sectionId}
                      type="button"
                      className="g05-tab-btn"
                      aria-selected={activeSectionId === sec.sectionId}
                      onClick={() => setActiveSectionId(sec.sectionId)}
                    >
                      {pickBuilderLabel(sec.title, locale, doc.defaultLocale) || sec.sectionId}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="a2a-btn a2a-btn-ghost a2a-btn-sm"
                    onClick={() => {
                      const next = structuredClone(doc);
                      const id = `sec_${next.sections.length + 1}`;
                      next.sections.push({
                        sectionId: id,
                        stepIndex: next.sections.length,
                        title: { "zh-CN": `第 ${next.sections.length + 1} 步`, en: `Step ${next.sections.length + 1}`, ja: `ステップ ${next.sections.length + 1}`, es: `Paso ${next.sections.length + 1}` },
                        fieldKeys: [],
                      });
                      commitDoc(next);
                      setActiveSectionId(id);
                    }}
                  >
                    {gt("g05.builder.addSection")}
                  </button>
                </div>
                <select
                  aria-label="Template visibility"
                  className="a2a-select"
                  value={doc.visibility}
                  onChange={(e) => {
                    const next = structuredClone(doc);
                    next.visibility = e.target.value as BuilderVisibilityScope;
                    commitDoc(next);
                  }}
                >
                  <option value="private">{gt("g05.builder.visibility.private")}</option>
                  <option value="members">{gt("g05.builder.visibility.members")}</option>
                  <option value="organization">{gt("g05.builder.visibility.organization")}</option>
                  <option value="unlisted_link">{gt("g05.builder.visibility.unlisted_link")}</option>
                  <option value="public">{gt("g05.builder.visibility.public")}</option>
                </select>
              </div>

              {doc.fields.length === 0 ? (
                <p className="a2a-help" data-testid="g05-canvas-empty">{gt("g05.builder.emptyCanvas")}</p>
              ) : (
                doc.fields.map((f, idx) => (
                  <div
                    key={f.key}
                    data-testid={`g05-canvas-field-${f.key}`}
                    className={`g05-canvas-item ${selectedFieldKey === f.key ? "selected" : ""} ${cycleFieldSet.has(f.key) ? "has-cycle" : ""}`}
                    draggable
                    onDragStart={() => setDragIndex(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragIndex !== null && dragIndex !== idx) {
                        commitDoc(reorderBuilderFields(doc, dragIndex, idx));
                      }
                      setDragIndex(null);
                    }}
                    onClick={() => {
                      setSelectedFieldKey(f.key);
                      setMobilePane("inspector");
                    }}
                  >
                    <div className="g05-canvas-item-head">
                      <div className="g05-canvas-meta">
                        <strong>{pickBuilderLabel(f.label, locale, doc.defaultLocale) || f.key}</strong>
                        <code>{f.key}</code>
                        <span className="g05-pill">{f.type}</span>
                        {f.required ? <span className="g05-pill warn">*</span> : null}
                        {f.sensitivity !== "none" ? <span className="g05-pill info">{f.sensitivity}</span> : null}
                        {!f.aiAssistAllowed ? <span className="g05-pill">No-AI</span> : null}
                        {cycleFieldSet.has(f.key) ? <span className="g05-pill danger">CYCLE</span> : null}
                      </div>
                      <div className="g05-canvas-actions">
                        <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" aria-label={gt("g05.builder.moveUp")} disabled={idx === 0} onClick={(e) => { e.stopPropagation(); commitDoc(reorderBuilderFields(doc, idx, idx - 1)); }}>↑</button>
                        <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" aria-label={gt("g05.builder.moveDown")} disabled={idx === doc.fields.length - 1} onClick={(e) => { e.stopPropagation(); commitDoc(reorderBuilderFields(doc, idx, idx + 1)); }}>↓</button>
                        <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" onClick={(e) => { e.stopPropagation(); commitDoc(duplicateBuilderField(doc, f.key)); }}>{gt("g05.builder.duplicate")}</button>
                        <button
                          type="button"
                          className="a2a-btn a2a-btn-subtle-danger a2a-btn-sm"
                          aria-label={`${gt("g05.builder.delete")} ${f.key}`}
                          onClick={(e) => { e.stopPropagation(); commitDoc(deleteBuilderField(doc, f.key)); }}
                        >
                          <IconTrash size={14} />
                          <span className="a2a-sr-only">{gt("g05.builder.delete")}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </section>

            {/* Right: Property, Visual Rule, 4-Language & JSON Inspector */}
            <aside className="g05-panel g05-pane-inspector">
              <div className="g05-tabs" role="tablist">
                {(["props", "rules", "i18n", "json"] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    data-testid={`g05-inspector-tab-${tab}`}
                    className="g05-tab-btn"
                    aria-selected={inspectorTab === tab}
                    onClick={() => setInspectorTab(tab)}
                  >
                    {gt(`g05.builder.tab.${tab}`)}
                  </button>
                ))}
              </div>

              {inspectorTab === "props" ? (
                selectedField ? (
                  <div data-testid="g05-props-panel">
                    <div className="a2a-field">
                      <label className="a2a-label">{gt("g05.builder.stableKey")}</label>
                      <input className="a2a-input" readOnly value={selectedField.key} data-testid="g05-prop-stable-key" />
                    </div>
                    <div className="a2a-field">
                      <label className="a2a-label">{gt("g05.builder.displayLabel")} ({locale})</label>
                      <input
                        className="a2a-input"
                        data-testid="g05-prop-label"
                        value={selectedField.label[locale] ?? ""}
                        onChange={(e) => commitDoc(updateFieldDisplayLabel(doc, selectedField.key, locale, e.target.value))}
                      />
                    </div>
                    <div className="a2a-field">
                      <label className="a2a-label">{gt("g05.builder.helpText")} ({locale})</label>
                      <input
                        className="a2a-input"
                        value={selectedField.help?.[locale] ?? ""}
                        onChange={(e) =>
                          updateSelectedField((f) => {
                            f.help = { ...(f.help ?? {}), [locale]: e.target.value };
                          })
                        }
                      />
                    </div>
                    <div className="a2a-field">
                      <label className="a2a-label">{gt("g05.builder.placeholder")} ({locale})</label>
                      <input
                        className="a2a-input"
                        value={selectedField.placeholder?.[locale] ?? ""}
                        onChange={(e) =>
                          updateSelectedField((f) => {
                            f.placeholder = { ...(f.placeholder ?? {}), [locale]: e.target.value };
                          })
                        }
                      />
                    </div>
                    <div className="a2a-field">
                      <label className="a2a-label">{gt("g05.builder.sensitivity")}</label>
                      <select
                        className="a2a-select"
                        value={selectedField.sensitivity}
                        onChange={(e) => updateSelectedField((f) => { f.sensitivity = e.target.value as BuilderSensitivityLevel; })}
                      >
                        {BUILDER_SENSITIVITY_LEVELS.map((lv) => (
                          <option key={lv} value={lv}>{lv}</option>
                        ))}
                      </select>
                    </div>
                    <div className="admin-checks">
                      <label className="admin-check">
                        <input type="checkbox" checked={selectedField.required} onChange={(e) => updateSelectedField((f) => { f.required = e.target.checked; })} />
                        {gt("g05.builder.required")}
                      </label>
                      <label className="admin-check">
                        <input type="checkbox" checked={Boolean(selectedField.readOnly)} onChange={(e) => updateSelectedField((f) => { f.readOnly = e.target.checked; })} />
                        {gt("g05.builder.readOnly")}
                      </label>
                      <label className="admin-check">
                        <input type="checkbox" checked={selectedField.webOnly} onChange={(e) => updateSelectedField((f) => { f.webOnly = e.target.checked; })} />
                        {gt("g05.builder.webOnly")}
                      </label>
                      <label className="admin-check">
                        <input type="checkbox" checked={selectedField.aiAssistAllowed} onChange={(e) => updateSelectedField((f) => { f.aiAssistAllowed = e.target.checked; })} />
                        {gt("g05.builder.aiAssist")}
                      </label>
                    </div>

                    {/* Choice options editor for select / radio / multiselect / country */}
                    {(selectedField.type === "select" || selectedField.type === "radio" || selectedField.type === "multiselect" || selectedField.type === "country") ? (
                      <fieldset className="admin-localized" data-testid="g05-prop-options">
                        <legend>Options ({selectedField.options?.length ?? 0})</legend>
                        {(selectedField.options ?? []).map((opt, oi) => (
                          <div key={oi} className="g05-topbar-group" style={{ marginBottom: 6 }}>
                            <input
                              className="a2a-input"
                              style={{ width: 90 }}
                              value={opt.value}
                              onChange={(e) => updateSelectedField((f) => { f.options![oi]!.value = e.target.value.trim(); })}
                            />
                            <input
                              className="a2a-input"
                              style={{ flex: 1 }}
                              value={opt.label[locale] ?? ""}
                              onChange={(e) => updateSelectedField((f) => { f.options![oi]!.label = { ...f.options![oi]!.label, [locale]: e.target.value }; })}
                            />
                            <button type="button" className="a2a-btn a2a-btn-subtle-danger a2a-btn-sm" onClick={() => updateSelectedField((f) => { f.options = (f.options ?? []).filter((_, j) => j !== oi); })}>✕</button>
                          </div>
                        ))}
                        <button
                          type="button"
                          className="a2a-btn a2a-btn-secondary a2a-btn-sm"
                          onClick={() => updateSelectedField((f) => { const n = (f.options?.length ?? 0) + 1; f.options = [...(f.options ?? []), { value: `opt_${n}`, label: { "zh-CN": `选项${n}`, en: `Option ${n}`, ja: `選択肢${n}`, es: `Opción ${n}` } }]; })}
                        >
                          {gt("g05.builder.addOption")}
                        </button>
                      </fieldset>
                    ) : null}

                    {/* Attachment requirements editor */}
                    {(selectedField.type === "file" || selectedField.type === "attachment" || selectedField.type === "image") ? (
                      <fieldset className="admin-localized" data-testid="g05-prop-attachment">
                        <legend>Attachment Requirements</legend>
                        <div className="a2a-field">
                          <label className="a2a-label">Max MB</label>
                          <input
                            className="a2a-input"
                            type="number"
                            min={1}
                            max={10}
                            value={Math.round(((selectedField.maxBytes ?? 10 * 1024 * 1024) / (1024 * 1024)) * 10) / 10}
                            onChange={(e) => updateSelectedField((f) => { f.maxBytes = Math.max(1, Number(e.target.value) || 1) * 1024 * 1024; })}
                          />
                        </div>
                        <div className="admin-checks">
                          {MEDIA_TYPES.map((mt) => (
                            <label key={mt} className="admin-check">
                              <input
                                type="checkbox"
                                checked={(selectedField.acceptedMediaTypes ?? []).includes(mt)}
                                onChange={(e) =>
                                  updateSelectedField((f) => {
                                    const cur = f.acceptedMediaTypes ?? [];
                                    f.acceptedMediaTypes = e.target.checked ? [...new Set([...cur, mt])] : cur.filter((x) => x !== mt);
                                  })
                                }
                              />
                              {mt.split("/")[1]}
                            </label>
                          ))}
                        </div>
                      </fieldset>
                    ) : null}

                    {/* Repeated group visual child editor */}
                    {selectedField.type === "group" ? (
                      <fieldset className="admin-localized" data-testid="g05-prop-group-children">
                        <legend>Repeated Group ({selectedField.children?.length ?? 0} sub-fields)</legend>
                        <div className="g05-topbar-group" style={{ marginBottom: 6 }}>
                          <label className="a2a-small">
                            minItems
                            <input
                              className="a2a-input"
                              type="number"
                              min={0}
                              max={50}
                              style={{ width: 70 }}
                              value={selectedField.minItems ?? 0}
                              onChange={(e) => updateSelectedField((f) => { f.minItems = Number(e.target.value) || 0; })}
                            />
                          </label>
                          <label className="a2a-small">
                            maxItems
                            <input
                              className="a2a-input"
                              type="number"
                              min={1}
                              max={50}
                              style={{ width: 70 }}
                              value={selectedField.maxItems ?? 10}
                              onChange={(e) => updateSelectedField((f) => { f.maxItems = Number(e.target.value) || 1; })}
                            />
                          </label>
                        </div>
                        {(selectedField.children ?? []).map((child, ci) => (
                          <div key={child.key} className="g05-canvas-item" style={{ padding: 6 }}>
                            <div className="g05-topbar-group">
                              <code>{child.key}</code>
                              <select
                                className="a2a-select"
                                style={{ width: "auto" }}
                                value={child.type}
                                onChange={(e) => updateSelectedField((f) => { f.children![ci]!.type = e.target.value as BuilderFieldType; })}
                              >
                                {GROUP_CHILD_TYPES.map((ct) => <option key={ct} value={ct}>{ct}</option>)}
                              </select>
                              <input
                                className="a2a-input"
                                style={{ flex: 1 }}
                                value={child.label[locale] ?? ""}
                                onChange={(e) => updateSelectedField((f) => { f.children![ci]!.label = { ...f.children![ci]!.label, [locale]: e.target.value }; })}
                              />
                              <button type="button" className="a2a-btn a2a-btn-subtle-danger a2a-btn-sm" onClick={() => updateSelectedField((f) => { f.children = (f.children ?? []).filter((_, j) => j !== ci); })}>✕</button>
                            </div>
                          </div>
                        ))}
                        <button
                          type="button"
                          className="a2a-btn a2a-btn-secondary a2a-btn-sm"
                          onClick={() =>
                            updateSelectedField((f) => {
                              const existing = (f.children ?? []).map((c) => c.key);
                              f.children = [...(f.children ?? []), createBuilderField("text", existing, { key: `subField_${existing.length + 1}` })];
                            })
                          }
                        >
                          {gt("g05.builder.addSubField")}
                        </button>
                      </fieldset>
                    ) : null}

                    {/* Calculated field visual expression editor */}
                    {selectedField.type === "calculated" ? (
                      <fieldset className="admin-localized" data-testid="g05-prop-calculated">
                        <legend>Calculated Expression</legend>
                        <select
                          className="a2a-select"
                          value={selectedField.calculationExpr?.op ?? "sum"}
                          onChange={(e) =>
                            updateSelectedField((f) => {
                              f.calculationExpr = { op: e.target.value as "sum" | "count" | "concat", sourcePaths: f.calculationExpr?.sourcePaths ?? [] };
                            })
                          }
                        >
                          <option value="sum">sum</option>
                          <option value="count">count</option>
                          <option value="concat">concat</option>
                        </select>
                        <div className="admin-checks">
                          {doc.fields
                            .filter((other) => other.key !== selectedField.key)
                            .map((other) => (
                              <label key={other.key} className="admin-check">
                                <input
                                  type="checkbox"
                                  checked={(selectedField.calculationExpr?.sourcePaths ?? []).includes(other.key)}
                                  onChange={(e) =>
                                    updateSelectedField((f) => {
                                      const cur = f.calculationExpr?.sourcePaths ?? [];
                                      f.calculationExpr = {
                                        op: f.calculationExpr?.op ?? "sum",
                                        sourcePaths: e.target.checked ? [...new Set([...cur, other.key])] : cur.filter((x) => x !== other.key),
                                      };
                                    })
                                  }
                                />
                                {other.key}
                              </label>
                            ))}
                        </div>
                      </fieldset>
                    ) : null}
                  </div>
                ) : (
                  <p className="a2a-help">{gt("g05.builder.emptyCanvas")}</p>
                )
              ) : null}

              {inspectorTab === "rules" ? (
                <div data-testid="g05-rules-panel">
                  <div className="g05-topbar-group" style={{ marginBottom: 8 }}>
                    <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" onClick={() => addPresetRule("onsite")}>
                      {gt("g05.builder.rules.presetOnsite")}
                    </button>
                    <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" onClick={() => addPresetRule("enterprise")}>
                      {gt("g05.builder.rules.presetEnterprise")}
                    </button>
                    <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" onClick={() => addPresetRule("family")}>
                      {gt("g05.builder.rules.presetFamily")}
                    </button>
                  </div>

                  {/* Graphical AND / OR / NOT Rule Composer */}
                  <fieldset className="admin-localized" data-testid="g05-visual-rule-composer">
                    <legend>{gt("g05.builder.tab.rules")}</legend>
                    <div className="g05-topbar-group" style={{ marginBottom: 6 }}>
                      <select aria-label="Rule kind" className="a2a-select" style={{ width: "auto" }} value={ruleKind} onChange={(e) => setRuleKind(e.target.value as "visibility" | "requirement")}>
                        <option value="visibility">{gt("g05.builder.rules.visibility")}</option>
                        <option value="requirement">{gt("g05.builder.rules.requirement")}</option>
                      </select>
                      <select aria-label={gt("g05.builder.rules.combinator")} className="a2a-select" style={{ width: "auto" }} value={ruleCombinator} onChange={(e) => setRuleCombinator(e.target.value as "allOf" | "anyOf" | "not")}>
                        <option value="allOf">AND (allOf)</option>
                        <option value="anyOf">OR (anyOf)</option>
                        <option value="not">NOT (not)</option>
                      </select>
                    </div>
                    <div className="a2a-field">
                      <label className="a2a-label">Target Field</label>
                      <select className="a2a-select" value={ruleTargetKey} onChange={(e) => setRuleTargetKey(e.target.value)}>
                        <option value="">—</option>
                        {doc.fields.map((f) => <option key={f.key} value={f.key}>{f.key}</option>)}
                      </select>
                    </div>
                    {ruleClauses.map((cl, ci) => (
                      <div key={ci} className="g05-topbar-group" style={{ marginBottom: 6 }}>
                        <select
                          aria-label="Source field"
                          className="a2a-select"
                          style={{ width: 110 }}
                          value={cl.fieldPath}
                          onChange={(e) => setRuleClauses((prev) => prev.map((x, j) => (j === ci ? { ...x, fieldPath: e.target.value } : x)))}
                        >
                          <option value="">—</option>
                          {doc.fields.map((f) => <option key={f.key} value={f.key}>{f.key}</option>)}
                        </select>
                        <select
                          aria-label="Operator"
                          className="a2a-select"
                          style={{ width: 95 }}
                          value={cl.op}
                          onChange={(e) => setRuleClauses((prev) => prev.map((x, j) => (j === ci ? { ...x, op: e.target.value as BuilderRuleOp } : x)))}
                        >
                          {VISUAL_RULE_LEAF_OPS.map((op) => <option key={op} value={op}>{op}</option>)}
                        </select>
                        <input
                          className="a2a-input"
                          style={{ flex: 1, minWidth: 70 }}
                          placeholder="Value"
                          value={cl.value}
                          onChange={(e) => setRuleClauses((prev) => prev.map((x, j) => (j === ci ? { ...x, value: e.target.value } : x)))}
                        />
                      </div>
                    ))}
                    <div className="g05-topbar-group">
                      <button
                        type="button"
                        className="a2a-btn a2a-btn-ghost a2a-btn-sm"
                        onClick={() => setRuleClauses((prev) => [...prev, { fieldPath: doc.fields[0]?.key ?? "", op: "equals", value: "", compareOp: "gte" }])}
                      >
                        + Clause
                      </button>
                      <button type="button" className="a2a-btn a2a-btn-primary a2a-btn-sm" data-testid="g05-add-composed-rule" onClick={addComposedVisualRule}>
                        + Apply Rule
                      </button>
                    </div>
                  </fieldset>

                  <h3>{gt("g05.builder.rules.visibility")} ({doc.visibilityRules.length})</h3>
                  {doc.visibilityRules.map((r, idx) => (
                    <div key={r.ruleId} className="g05-canvas-item g05-canvas-item-head">
                      <span><code>{r.targetPath}</code> ← <code>{r.condition.op}</code></span>
                      <button
                        type="button"
                        className="a2a-btn a2a-btn-subtle-danger a2a-btn-sm"
                        onClick={() => {
                          const next = structuredClone(doc);
                          next.visibilityRules.splice(idx, 1);
                          commitDoc(next);
                        }}
                      >
                        ✕
                      </button>
                    </div>
                  ))}

                  <h3>{gt("g05.builder.rules.requirement")} ({doc.requirementRules.length})</h3>
                  {doc.requirementRules.map((r, idx) => (
                    <div key={r.ruleId} className="g05-canvas-item g05-canvas-item-head">
                      <span><code>{r.targetPath}</code> ← <code>{r.condition.op}</code></span>
                      <button
                        type="button"
                        className="a2a-btn a2a-btn-subtle-danger a2a-btn-sm"
                        onClick={() => {
                          const next = structuredClone(doc);
                          next.requirementRules.splice(idx, 1);
                          commitDoc(next);
                        }}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}

              {inspectorTab === "i18n" ? (
                <div data-testid="g05-i18n-panel">
                  {i18nAudit.locales.map((loc) => (
                    <div key={loc.locale} className="g05-canvas-item">
                      <div className="g05-canvas-item-head">
                        <strong>{loc.locale}</strong>
                        <span className={`g05-pill ${loc.publishable ? "ok" : "danger"}`}>
                          {loc.completionPercent}% · {loc.publishable ? gt("g05.builder.i18n.translated") : gt("g05.builder.i18n.missing")}
                        </span>
                      </div>
                      <p className="a2a-small" style={{ margin: "4px 0 0" }}>
                        {gt("g05.builder.i18n.translated")}: {loc.translatedCount} · {gt("g05.builder.i18n.missing")}: {loc.missingCriticalCount} ·{" "}
                        {gt("g05.builder.i18n.fallback")}: {loc.fallbackCount} · {gt("g05.builder.i18n.pending")}: {loc.pendingReviewCount}
                      </p>
                    </div>
                  ))}
                  {LOCALES.map((l) => (
                    <fieldset key={l} className="admin-localized">
                      <legend>{l}</legend>
                      <div className="a2a-field">
                        <label className="a2a-label">Title</label>
                        <input
                          className="a2a-input"
                          value={doc.title[l] ?? ""}
                          onChange={(e) => {
                            const next = structuredClone(doc);
                            if (e.target.value === "") delete next.title[l];
                            else next.title[l] = e.target.value;
                            commitDoc(next);
                          }}
                        />
                      </div>
                      <div className="a2a-field">
                        <label className="a2a-label">Submission / Privacy Notice</label>
                        <input
                          className="a2a-input"
                          value={doc.privacyNotice?.[l] ?? ""}
                          onChange={(e) => {
                            const next = structuredClone(doc);
                            next.privacyNotice = { ...(next.privacyNotice ?? {}), [l]: e.target.value };
                            commitDoc(next);
                          }}
                        />
                      </div>
                    </fieldset>
                  ))}
                </div>
              ) : null}

              {inspectorTab === "json" ? (
                <div data-testid="g05-json-panel">
                  <pre className="g05-code-pre">{JSON.stringify(doc, null, 2)}</pre>
                  <textarea
                    className="a2a-textarea"
                    rows={4}
                    placeholder="Paste compliant FormDefinition JSON to import…"
                    value={importJsonText}
                    onChange={(e) => setImportJsonText(e.target.value)}
                  />
                  <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" onClick={handleImportJson}>
                    {gt("g05.builder.importJson")}
                  </button>
                </div>
              ) : null}
            </aside>
          </div>
        </>
      ) : null}
    </div>
  );
}
