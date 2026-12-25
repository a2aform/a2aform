// A2A Form · 管理后台 SPA：表单草案编辑、字段与四语内容、校验规则、预览、发布新版本与入口开关。
import React, { useCallback, useEffect, useId, useMemo, useState } from "react";
import { useI18n } from "../../lib/i18n.tsx";
import {
  adminRequest,
  changeFieldType,
  changeGroupChildType,
  groupEditorIssues,
  GROUP_CHILD_TYPES,
  MAX_GROUP_ITEMS,
  newGroupChild,
  isFailure,
  LOCALES,
  MEDIA_TYPES,
  newField,
  newRule,
  normalizeDraft,
  parseConstant,
  type FieldDefinition,
  type FieldType,
  type FormDraft,
  type Locale,
  type LocalizedText,
  type RuleDefinition,
} from "./model.ts";
import "./admin-editor.css";

interface Issue {
  code: string;
  severity: "error" | "warning";
  path: string;
  key?: string;
  locale?: string;
  detail?: string;
}
interface PublishCheck {
  ok: boolean;
  issues: Issue[];
  checks: { name: string; ok: boolean; detail?: string }[];
}
interface DraftInfo {
  slug: string;
  draftRevision: number;
  draft: unknown;
  latestVersion: number;
  versions: { formVersion: number; publishedAt: string; draftRevision: number }[];
  acceptingNew: boolean;
  channels: { web: boolean; mcp: boolean; a2a: boolean };
  issues: Issue[];
  publishCheck: PublishCheck;
}
interface PreviewField {
  key: string;
  label: string;
  type: string;
  required: boolean;
  help?: string;
  options?: { value: string; label: string }[];
  /** Repeated groups: child fields. */
  fields?: PreviewField[];
}

interface Scenario {
  name: "normal" | "missing" | "exception";
  locale: Locale;
  manifest: {
    formVersion: number;
    title: string;
    recipient: string;
    purpose: string;
    fields: PreviewField[];
    rules: RuleDefinition[];
  };
  sample: { fields: Record<string, string | Record<string, string>[]>; attachments: Record<string, string>; issues: { key: string; code: string }[] };
}

const FIELD_TYPES: FieldType[] = ["text", "textarea", "date", "number", "boolean", "select", "attachment", "group"];
const GENERIC_OPS: RuleDefinition["op"][] = ["required", "format", "length", "numericRange", "pattern", "compare", "requiredWhen", "attachmentMatchesField"];
const LEGACY_OPS: RuleDefinition["op"][] = ["dateOrder", "allowedEvidence", "matchingDocumentNumber", "allPartiesSigned"];
const KNOWN_ISSUES = new Set([
  "NO_FIELDS", "TRANSLATION_MISSING_CRITICAL", "TRANSLATION_MISSING_OPTIONAL", "DEFAULT_REVIEWER_REQUIRED", "SPECIALIST_REQUIRED",
  "FIELD_KEY_INVALID", "FIELD_KEY_DUPLICATE", "VISIBILITY_INVALID", "RULE_PATTERN_UNSAFE", "RULE_UNKNOWN_KEY", "RULE_KEY_TYPE_MISMATCH",
  "ATTACHMENT_MAX_BYTES_INVALID", "ATTACHMENT_MEDIA_TYPES_INVALID", "SELECT_OPTIONS_INVALID",
  "GROUP_MIN_ITEMS_INVALID", "GROUP_MAX_ITEMS_INVALID", "GROUP_FIELDS_EMPTY", "GROUP_NESTED_NOT_SUPPORTED",
  "GROUP_CHILD_TYPE_INVALID", "GROUP_CHILD_VISIBLE_WHEN_UNSUPPORTED", "NON_GROUP_PROPS", "FIELD_TYPE_INVALID",
]);

function LocalizedInputs({
  legend,
  value,
  onChange,
  area = false,
  testId,
}: {
  legend: string;
  value: LocalizedText | undefined;
  onChange: (next: LocalizedText) => void;
  area?: boolean;
  testId: string;
}) {
  return (
    <fieldset className="admin-localized">
      <legend>{legend}</legend>
      <div className="admin-grid-4">
        {LOCALES.map((l) => {
          const id = testId + "-" + l;
          const common = {
            id,
            lang: l,
            "data-testid": id,
            className: area ? "a2a-textarea" : "a2a-input",
            value: value?.[l] ?? "",
            onChange: (e: { target: { value: string } }) => {
              const next = { ...(value ?? {}) };
              if (e.target.value === "") delete next[l];
              else next[l] = e.target.value;
              onChange(next);
            },
          };
          return (
            <div key={l} className="a2a-field">
              <label className="a2a-label a2a-small" htmlFor={id} lang={l}>
                {l}
              </label>
              {area ? <textarea {...common} rows={2} /> : <input {...common} />}
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}

/** 保存前把条件值转换为字段类型对应的常量（布尔、数字）。 */
function prepareForSave(draft: FormDraft): FormDraft {
  const d = structuredClone(draft);
  const byKey = new Map(d.fields.map((f) => [f.key, f]));
  for (const f of d.fields) {
    if (f.visibleWhen && typeof f.visibleWhen.equals === "string") {
      f.visibleWhen.equals = parseConstant(f.visibleWhen.equals, byKey.get(f.visibleWhen.key));
    }
  }
  for (const r of d.rules) {
    if (r.when && typeof r.when.equals === "string") r.when.equals = parseConstant(r.when.equals, byKey.get(r.when.key));
  }
  return d;
}

export function AdminFormEditor({ slug, onNavigate }: { slug: string; onNavigate: (to: string) => void }) {
  const { t, locale } = useI18n();
  const uid = useId();
  const [csrf, setCsrf] = useState("");
  const [info, setInfo] = useState<DraftInfo | null>(null);
  const [draft, setDraft] = useState<FormDraft | null>(null);
  const [legacy, setLegacy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<{ status: number; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [publishIssues, setPublishIssues] = useState<Issue[] | null>(null);
  const [publishedUrl, setPublishedUrl] = useState<string | null>(null);
  // Field/rule cards collapse to a one-line summary; cards added in this session start expanded.
  const [fieldOpen, setFieldOpen] = useState<boolean[]>([]);
  const [ruleOpen, setRuleOpen] = useState<boolean[]>([]);
  const [scenarios, setScenarios] = useState<Scenario[] | null>(null);
  const [previewLocale, setPreviewLocale] = useState<Locale>("zh-CN");
  const [pubMcp, setPubMcp] = useState(false);
  const [pubA2a, setPubA2a] = useState(false);

  const base = "/api/v1/admin/forms/" + encodeURIComponent(slug);

  const describe = useCallback(
    (e: unknown): string => {
      if (!isFailure(e)) return t("admin.err.generic", { status: "", code: "" });
      if (e.code === "NETWORK") return t("admin.err.network");
      return t("admin.err." + e.code) || e.message || t("admin.err.generic", { status: e.status, code: e.code });
    },
    [t],
  );

  const applyInfo = useCallback((d: DraftInfo) => {
    const n = normalizeDraft(d.draft, slug);
    setInfo(d);
    setDraft(n.draft);
    setFieldOpen(n.draft.fields.map(() => false));
    setRuleOpen(n.draft.rules.map(() => false));
    setLegacy(n.legacy);
    setDirty(false);
    setPubMcp(Boolean(d.channels?.mcp));
    setPubA2a(Boolean(d.channels?.a2a));
  }, [slug]);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const s = await adminRequest<{ authenticated: boolean; csrfToken?: string }>("GET", "/auth/session");
      setCsrf(s.csrfToken ?? "");
      const d = await adminRequest<DraftInfo>("GET", base, { locale });
      applyInfo(d);
      setConflict(false);
    } catch (e) {
      const status = isFailure(e) ? e.status : 0;
      const text = status === 404 ? t("admin.notFound") : status === 403 ? t("admin.forbidden") : status === 401 ? t("admin.signedOut") : describe(e);
      setLoadError({ status, text });
    }
  }, [applyInfo, base, describe, locale, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const update = (fn: (d: FormDraft) => void) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const next = structuredClone(prev);
      fn(next);
      return next;
    });
    setDirty(true);
    setMessage(null);
  };

  const csrfForWrite = async (): Promise<string> => {
    if (csrf) return csrf;
    const s = await adminRequest<{ authenticated: boolean; csrfToken?: string }>("GET", "/auth/session");
    setCsrf(s.csrfToken ?? "");
    return s.csrfToken ?? "";
  };

  const refreshInfo = async () => {
    const d = await adminRequest<DraftInfo>("GET", base, { locale });
    setInfo(d);
    return d;
  };

  const handleError = (e: unknown) => {
    setError(describe(e));
    if (isFailure(e) && e.code === "REVISION_CONFLICT") setConflict(true);
    if (isFailure(e) && e.code === "PUBLISH_CHECK_FAILED") {
      const issues = (e.details?.issues as Issue[] | undefined) ?? [];
      setPublishIssues(issues);
    }
  };

  const save = async (): Promise<number | null> => {
    if (!draft || !info) return null;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await adminRequest<{ draftRevision: number }>("PATCH", base, {
        body: { draftRevision: info.draftRevision, draft: prepareForSave(draft) },
        csrf: await csrfForWrite(),
        locale,
      });
      const d = await refreshInfo();
      setLegacy(false);
      setDirty(false);
      setConflict(false);
      setPublishIssues(null);
      setMessage(t("admin.saved", { revision: res.draftRevision }));
      return d.draftRevision;
    } catch (e) {
      handleError(e);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const preview = async () => {
    if (!info) return;
    setBusy(true);
    setError(null);
    try {
      const res = await adminRequest<{ scenarios: Scenario[] }>("POST", base + "/preview", { body: { draftRevision: info.draftRevision }, csrf: await csrfForWrite(), locale });
      setScenarios(res.scenarios ?? []);
      setPreviewLocale(draft?.defaultLanguage ?? "zh-CN");
    } catch (e) {
      handleError(e);
    } finally {
      setBusy(false);
    }
  };

  const publish = async () => {
    if (!info) return;
    if (dirty) {
      setError(t("admin.publish.saveFirst"));
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    setPublishIssues(null);
    try {
      const res = await adminRequest<{ formVersion: number; url: string }>("POST", base + "/publish", {
        body: { draftRevision: info.draftRevision, channels: { web: true, mcp: pubMcp, a2a: pubA2a } },
        csrf: await csrfForWrite(),
        locale,
      });
      await refreshInfo();
      const url = window.location.origin + "/f/" + slug;
      setPublishedUrl(url);
      setMessage(t("admin.publish.done", { version: res.formVersion, url }));
    } catch (e) {
      handleError(e);
      void refreshInfo().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  const runtime = async (path: string, body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await adminRequest("POST", base + path, { body, csrf: await csrfForWrite(), locale });
      await refreshInfo();
      setMessage(t("admin.channels.updated"));
    } catch (e) {
      handleError(e);
    } finally {
      setBusy(false);
    }
  };

  const issueText = (i: Issue) => {
    const label = KNOWN_ISSUES.has(i.code) ? t("admin.issue." + i.code, { locale: i.locale ?? "" }) : t("admin.issue.other");
    return label;
  };

  const fields = draft?.fields ?? [];
  const attachmentFields = fields.filter((f) => f.type === "attachment");
  const fieldByKey = useMemo(() => new Map(fields.map((f) => [f.key, f])), [fields]);

  const backLink = (
    <p>
      <a
        href="/admin/forms"
        onClick={(e) => {
          e.preventDefault();
          onNavigate("/admin/forms");
        }}
      >
        ← {t("admin.back")}
      </a>
    </p>
  );

  if (loadError) {
    return (
      <div className="admin-editor" data-testid="admin-editor-load-error">
        {backLink}
        <div role="alert" className="a2a-alert a2a-alert-danger">
          <div className="a2a-alert-body">{loadError.text}</div>
        </div>
      </div>
    );
  }
  if (!info || !draft) {
    return (
      <div className="admin-editor">
        <p role="status">{t("admin.loading")}</p>
      </div>
    );
  }

  const isOpen = (list: boolean[], i: number) => list[i] ?? false;
  const setOpenAt = (setter: (fn: (prev: boolean[]) => boolean[]) => void, len: number, i: number, open: boolean) =>
    setter((prev) => { const next = Array.from({ length: len }, (_, j) => prev[j] ?? false); next[i] = open; return next; });
  const swapOpen = (setter: (fn: (prev: boolean[]) => boolean[]) => void, len: number, a: number, b: number) =>
    setter((prev) => { const next = Array.from({ length: len }, (_, j) => prev[j] ?? false); [next[a], next[b]] = [next[b]!, next[a]!]; return next; });
  const removeOpen = (setter: (fn: (prev: boolean[]) => boolean[]) => void, len: number, i: number) =>
    setter((prev) => { const next = Array.from({ length: len }, (_, j) => prev[j] ?? false); next.splice(i, 1); return next; });
  const foldButtons = (kind: "fields" | "rules", setter: (v: boolean[]) => void, len: number) =>
    len > 1 ? (
      <span className="admin-fold-buttons">
        <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" data-testid={"admin-" + kind + "-expand-all"} onClick={() => setter(Array.from({ length: len }, () => true))}>{t("admin.cards.expandAll")}</button>
        <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" data-testid={"admin-" + kind + "-collapse-all"} onClick={() => setter(Array.from({ length: len }, () => false))}>{t("admin.cards.collapseAll")}</button>
      </span>
    ) : null;

  const check = info.publishCheck;
  const checkIssues = publishIssues ?? check?.issues ?? [];
  const published = info.latestVersion > 0;

  const keySelect = (value: string, onChange: (v: string) => void, id: string, testId: string, filter?: (f: FieldDefinition) => boolean, emptyLabel = "—") => (
    <select id={id} className="a2a-select" data-testid={testId} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{emptyLabel}</option>
      {fields.filter((f) => (filter ? filter(f) : true)).map((f) => (
        <option key={f.key} value={f.key}>
          {f.key}
        </option>
      ))}
      {value && !fieldByKey.has(value) ? <option value={value}>{value}</option> : null}
    </select>
  );

  return (
    <div className="admin-editor" data-testid="admin-form-editor">
      {backLink}
      <h1>{t("admin.editor.title", { slug })}</h1>
      <p className="a2a-small" data-testid="admin-editor-meta">
        {t("admin.editor.revision", { revision: info.draftRevision })} ·{" "}
        {published ? t("admin.editor.latest", { version: info.latestVersion }) : t("admin.status.draft")}
        {published && !info.acceptingNew ? " · " + t("admin.status.paused") : ""}
        {dirty ? (
          <>
            {" · "}
            <strong data-testid="admin-unsaved">{t("admin.unsaved")}</strong>
          </>
        ) : null}
      </p>
      <p className="a2a-help">{t("admin.editor.locked")}</p>
      {legacy ? (
        <div className="a2a-alert a2a-alert-info" data-testid="admin-legacy-note">
          <div className="a2a-alert-body">{t("admin.editor.legacy")}</div>
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="a2a-alert a2a-alert-danger" data-testid="admin-editor-error">
          <div className="a2a-alert-body">{error}</div>
          {conflict ? (
            <div className="a2a-row">
              <button type="button" className="a2a-btn a2a-btn-secondary" onClick={() => void load()}>
                {t("admin.reload")}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {message ? (
        <div role="status" className="a2a-alert a2a-alert-success" data-testid="admin-editor-message">
          <div className="a2a-alert-body">
            {message}
            {publishedUrl ? (
              <>
                {" "}
                <a href={"/f/" + slug} data-testid="admin-published-link">
                  /f/{slug}
                </a>
              </>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="admin-toolbar" role="group" aria-label={t("admin.save")}>
        <button type="button" className="a2a-btn a2a-btn-primary" data-testid="admin-save" disabled={busy} onClick={() => void save()}>
          {t("admin.save")}
        </button>
        <button type="button" className="a2a-btn a2a-btn-secondary" data-testid="admin-preview" disabled={busy} onClick={() => void preview()}>
          {t("admin.preview.run")}
        </button>
      </div>

      {/* 基本信息 */}
      <section className="a2a-card admin-section" aria-labelledby={uid + "-basics"}>
        <h2 id={uid + "-basics"}>{t("admin.section.basics")}</h2>
        <div className="admin-grid-3">
          <div className="a2a-field">
            <label className="a2a-label" htmlFor={uid + "-vis"}>{t("admin.basics.visibility")}</label>
            <select id={uid + "-vis"} className="a2a-select" data-testid="admin-visibility" value={draft.visibility} onChange={(e) => update((d) => { d.visibility = e.target.value as "public" | "private"; })}>
              <option value="public">{t("admin.visibility.public")}</option>
              <option value="private">{t("admin.visibility.private")}</option>
            </select>
          </div>
          <div className="a2a-field">
            <label className="a2a-label" htmlFor={uid + "-dl"}>{t("admin.basics.defaultLanguage")}</label>
            <select id={uid + "-dl"} className="a2a-select" data-testid="admin-default-language" value={draft.defaultLanguage} onChange={(e) => update((d) => { d.defaultLanguage = e.target.value as Locale; })}>
              {LOCALES.map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
          </div>
          <div className="a2a-field">
            <label className="a2a-label" htmlFor={uid + "-ret"}>{t("admin.basics.retentionDays")}</label>
            <input id={uid + "-ret"} className="a2a-input" type="number" min={1} value={draft.retentionDays ?? ""} onChange={(e) => update((d) => { if (e.target.value === "") delete d.retentionDays; else d.retentionDays = Number(e.target.value); })} />
          </div>
        </div>
        <fieldset className="admin-localized">
          <legend>{t("admin.basics.languages")}</legend>
          <div className="admin-checks">
            {LOCALES.map((l) => (
              <label key={l} className="admin-check">
                <input type="checkbox" checked={draft.languages.includes(l)} data-testid={"admin-language-" + l} onChange={(e) => update((d) => { d.languages = e.target.checked ? [...new Set([...d.languages, l])] : d.languages.filter((x) => x !== l); })} />
                <span lang={l}>{l}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <LocalizedInputs legend={t("admin.basics.title")} value={draft.title} testId="admin-title" onChange={(v) => update((d) => { d.title = v; })} />
        <LocalizedInputs legend={t("admin.basics.recipient")} value={draft.recipient} testId="admin-recipient" onChange={(v) => update((d) => { d.recipient = v; })} />
        <LocalizedInputs legend={t("admin.basics.purpose")} value={draft.purpose} area testId="admin-purpose" onChange={(v) => update((d) => { d.purpose = v; })} />
        <LocalizedInputs legend={t("admin.basics.contact")} value={draft.contact} testId="admin-contact" onChange={(v) => update((d) => { if (Object.keys(v).length) d.contact = v; else delete d.contact; })} />
        <div className="a2a-field">
          <label className="a2a-label" htmlFor={uid + "-allowed"}>{t("admin.basics.allowedApplicants")}</label>
          <input id={uid + "-allowed"} className="a2a-input" value={draft.allowedApplicants.join(", ")} onChange={(e) => update((d) => { d.allowedApplicants = e.target.value.split(",").map((s) => s.trim()).filter(Boolean); })} />
        </div>
      </section>

      {/* 字段 */}
      <section className="a2a-card admin-section" aria-labelledby={uid + "-fields"}>
        <div className="admin-section-head">
          <h2 id={uid + "-fields"}>{t("admin.section.fields")} ({fields.length})</h2>
          {foldButtons("fields", setFieldOpen, fields.length)}
        </div>
        {fields.length === 0 ? <p>{t("admin.field.none")}</p> : null}
        {fields.map((f, i) => {
          const p = "admin-field-" + i;
          const set = (fn: (x: FieldDefinition) => void) => update((d) => { fn(d.fields[i]!); });
          return (
            <fieldset key={i} className="admin-field-card" data-testid={p}>
              <legend className="a2a-sr-only">{t("admin.field.n", { n: i + 1 })}{f.key ? " · " + f.key : ""}</legend>
              <details className="admin-card-details" open={isOpen(fieldOpen, i)} onToggle={(e) => { const o = e.currentTarget.open; if (o !== isOpen(fieldOpen, i)) setOpenAt(setFieldOpen, fields.length, i, o); }}>
              <summary className="admin-card-summary" data-testid={p + "-summary"}>
                <span className="admin-card-title">{t("admin.field.n", { n: i + 1 })}{f.key ? " · " + f.key : ""}</span>
                <span className="admin-card-meta">{t("admin.type." + f.type)}{f.required ? " · " + t("admin.field.required") : ""}{f.label?.[locale as Locale] ? " · " + f.label[locale as Locale] : ""}</span>
              </summary>
              <div className="admin-card-body">
              <div className="admin-grid-3">
                <div className="a2a-field">
                  <label className="a2a-label" htmlFor={p + "-key"}>{t("admin.field.key")}</label>
                  <input id={p + "-key"} className="a2a-input" data-testid={p + "-key"} value={f.key} spellCheck={false} autoComplete="off" onChange={(e) => set((x) => { x.key = e.target.value.trim(); })} />
                </div>
                <div className="a2a-field">
                  <label className="a2a-label" htmlFor={p + "-type"}>{t("admin.field.type")}</label>
                  <select id={p + "-type"} className="a2a-select" data-testid={p + "-type"} value={f.type} onChange={(e) => update((d) => { d.fields[i] = changeFieldType(d.fields[i]!, e.target.value as FieldType); })}>
                    {FIELD_TYPES.map((ty) => <option key={ty} value={ty}>{t("admin.type." + ty)}</option>)}
                  </select>
                </div>
              </div>
              <div className="admin-checks">
                <label className="admin-check"><input type="checkbox" data-testid={p + "-required"} checked={f.required} onChange={(e) => set((x) => { x.required = e.target.checked; })} />{t("admin.field.required")}</label>
                <label className="admin-check"><input type="checkbox" checked={f.webOnly} onChange={(e) => set((x) => { x.webOnly = e.target.checked; })} />{t("admin.field.webOnly")}</label>
                {f.type !== "attachment" && f.type !== "group" ? (
                  <label className="admin-check"><input type="checkbox" checked={Boolean(f.pasteAllowed)} onChange={(e) => set((x) => { x.pasteAllowed = e.target.checked; })} />{t("admin.field.pasteAllowed")}</label>
                ) : null}
              </div>
              <LocalizedInputs legend={t("admin.field.label")} value={f.label} testId={p + "-label"} onChange={(v) => set((x) => { x.label = v; })} />
              <LocalizedInputs legend={t("admin.field.help")} value={f.help} testId={p + "-help"} onChange={(v) => set((x) => { if (Object.keys(v).length) x.help = v; else delete x.help; })} />
              {f.type === "attachment" ? (
                <div className="admin-grid-3" data-testid={p + "-attachment"}>
                  <div className="a2a-field">
                    <label className="a2a-label" htmlFor={p + "-mb"}>{t("admin.field.maxMb")}</label>
                    <input id={p + "-mb"} className="a2a-input" type="number" min={0.1} max={10} step={0.1} data-testid={p + "-maxmb"} value={f.maxBytes ? Math.round((f.maxBytes / (1024 * 1024)) * 100) / 100 : ""} onChange={(e) => set((x) => { x.maxBytes = e.target.value === "" ? 0 : Math.round(Number(e.target.value) * 1024 * 1024); })} />
                  </div>
                  <fieldset className="admin-localized">
                    <legend>{t("admin.field.mediaTypes")}</legend>
                    <div className="admin-checks">
                      {MEDIA_TYPES.map((m) => (
                        <label key={m} className="admin-check">
                          <input type="checkbox" data-testid={p + "-media-" + m.split("/")[1]} checked={(f.acceptedMediaTypes ?? []).includes(m)} onChange={(e) => set((x) => { const cur = x.acceptedMediaTypes ?? []; x.acceptedMediaTypes = e.target.checked ? [...new Set([...cur, m])] : cur.filter((y) => y !== m); })} />
                          {t("admin.media." + m.split("/")[1])}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                </div>
              ) : null}
              {f.type === "select" ? (
                <fieldset className="admin-localized" data-testid={p + "-options"}>
                  <legend>{t("admin.field.options")}</legend>
                  {(f.options ?? []).map((o, oi) => (
                    <div key={oi} className="admin-option">
                      <div className="a2a-field">
                        <label className="a2a-label a2a-small" htmlFor={p + "-opt-" + oi}>{t("admin.field.optionValue")}</label>
                        <input id={p + "-opt-" + oi} className="a2a-input" data-testid={p + "-option-" + oi + "-value"} value={o.value} onChange={(e) => set((x) => { x.options![oi]!.value = e.target.value.trim(); })} />
                      </div>
                      <LocalizedInputs legend={t("admin.field.label")} value={o.label} testId={p + "-option-" + oi + "-label"} onChange={(v) => set((x) => { x.options![oi]!.label = v; })} />
                      <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" aria-label={t("admin.rule.remove") + " " + (o.value || oi + 1)} onClick={() => set((x) => { x.options = (x.options ?? []).filter((_, j) => j !== oi); })}>✕</button>
                    </div>
                  ))}
                  <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" data-testid={p + "-add-option"} onClick={() => set((x) => { x.options = [...(x.options ?? []), { value: "", label: {} }]; })}>{t("admin.field.addOption")}</button>
                </fieldset>
              ) : null}
              {f.type === "group" ? (() => {
                const children = f.fields ?? [];
                const gp = p + "-group";
                const setChild = (j: number, fn: (c: FieldDefinition) => void) => set((x) => { x.fields = x.fields ?? []; fn(x.fields[j]!); });
                const intOrDelete = (x: FieldDefinition, k: "minItems" | "maxItems", raw: string) => {
                  if (raw.trim() === "") delete x[k];
                  else x[k] = Number(raw);
                };
                const problems = groupEditorIssues(f, fields);
                return (
                  <fieldset className="admin-localized admin-group" data-testid={gp}>
                    <legend>{t("admin.group.legend")}</legend>
                    <p className="a2a-help">{t("admin.group.hint", { max: MAX_GROUP_ITEMS })}</p>
                    <div className="admin-grid-3">
                      <div className="a2a-field">
                        <label className="a2a-label" htmlFor={gp + "-min"}>{t("admin.group.minItems")}</label>
                        <input id={gp + "-min"} className="a2a-input" type="number" min={0} max={MAX_GROUP_ITEMS} step={1} data-testid={gp + "-min"} value={f.minItems ?? ""} onChange={(e) => set((x) => intOrDelete(x, "minItems", e.target.value))} />
                      </div>
                      <div className="a2a-field">
                        <label className="a2a-label" htmlFor={gp + "-max"}>{t("admin.group.maxItems")}</label>
                        <input id={gp + "-max"} className="a2a-input" type="number" min={1} max={MAX_GROUP_ITEMS} step={1} data-testid={gp + "-max"} value={f.maxItems ?? ""} onChange={(e) => set((x) => intOrDelete(x, "maxItems", e.target.value))} />
                      </div>
                    </div>
                    <h3 className="admin-group-children-title">{t("admin.group.children")} ({children.length})</h3>
                    {children.length === 0 ? <p data-testid={gp + "-no-children"}>{t("admin.group.noChildren")}</p> : null}
                    {children.map((c, j) => {
                      const cp = gp + "-child-" + j;
                      const childTypes = GROUP_CHILD_TYPES.includes(c.type) ? GROUP_CHILD_TYPES : [...GROUP_CHILD_TYPES, c.type];
                      return (
                        <fieldset key={j} className="admin-field-card admin-group-child" data-testid={cp}>
                          <legend>{t("admin.group.childN", { n: j + 1 })}{c.key ? " · " + c.key : ""}</legend>
                          <div className="admin-grid-3">
                            <div className="a2a-field">
                              <label className="a2a-label" htmlFor={cp + "-key"}>{t("admin.field.key")}</label>
                              <input id={cp + "-key"} className="a2a-input" data-testid={cp + "-key"} value={c.key} spellCheck={false} autoComplete="off" onChange={(e) => setChild(j, (x) => { x.key = e.target.value.trim(); })} />
                            </div>
                            <div className="a2a-field">
                              <label className="a2a-label" htmlFor={cp + "-type"}>{t("admin.field.type")}</label>
                              <select id={cp + "-type"} className="a2a-select" data-testid={cp + "-type"} value={c.type} onChange={(e) => set((x) => { x.fields![j] = changeGroupChildType(x.fields![j]!, e.target.value as FieldType); })}>
                                {childTypes.map((ty) => <option key={ty} value={ty}>{t("admin.type." + ty) || ty}</option>)}
                              </select>
                            </div>
                          </div>
                          <div className="admin-checks">
                            <label className="admin-check"><input type="checkbox" data-testid={cp + "-required"} checked={Boolean(c.required)} onChange={(e) => setChild(j, (x) => { x.required = e.target.checked; })} />{t("admin.field.required")}</label>
                            <label className="admin-check"><input type="checkbox" data-testid={cp + "-webonly"} checked={Boolean(c.webOnly)} onChange={(e) => setChild(j, (x) => { x.webOnly = e.target.checked; })} />{t("admin.field.webOnly")}</label>
                          </div>
                          <LocalizedInputs legend={t("admin.field.label")} value={c.label} testId={cp + "-label"} onChange={(v) => setChild(j, (x) => { x.label = v; })} />
                          <LocalizedInputs legend={t("admin.field.help")} value={c.help} testId={cp + "-help"} onChange={(v) => setChild(j, (x) => { if (Object.keys(v).length) x.help = v; else delete x.help; })} />
                          {c.type === "attachment" ? (
                            <div className="admin-grid-3" data-testid={cp + "-attachment"}>
                              <div className="a2a-field">
                                <label className="a2a-label" htmlFor={cp + "-mb"}>{t("admin.field.maxMb")}</label>
                                <input id={cp + "-mb"} className="a2a-input" type="number" min={0.1} max={10} step={0.1} data-testid={cp + "-maxmb"} value={c.maxBytes ? Math.round((c.maxBytes / (1024 * 1024)) * 100) / 100 : ""} onChange={(e) => setChild(j, (x) => { x.maxBytes = e.target.value === "" ? 0 : Math.round(Number(e.target.value) * 1024 * 1024); })} />
                              </div>
                              <fieldset className="admin-localized">
                                <legend>{t("admin.field.mediaTypes")}</legend>
                                <div className="admin-checks">
                                  {MEDIA_TYPES.map((m) => (
                                    <label key={m} className="admin-check">
                                      <input type="checkbox" data-testid={cp + "-media-" + m.split("/")[1]} checked={(c.acceptedMediaTypes ?? []).includes(m)} onChange={(e) => setChild(j, (x) => { const cur = x.acceptedMediaTypes ?? []; x.acceptedMediaTypes = e.target.checked ? [...new Set([...cur, m])] : cur.filter((y) => y !== m); })} />
                                      {t("admin.media." + m.split("/")[1])}
                                    </label>
                                  ))}
                                </div>
                              </fieldset>
                            </div>
                          ) : null}
                          {c.type === "select" ? (
                            <fieldset className="admin-localized" data-testid={cp + "-options"}>
                              <legend>{t("admin.field.options")}</legend>
                              {(c.options ?? []).map((o, oi) => (
                                <div key={oi} className="admin-option">
                                  <div className="a2a-field">
                                    <label className="a2a-label a2a-small" htmlFor={cp + "-opt-" + oi}>{t("admin.field.optionValue")}</label>
                                    <input id={cp + "-opt-" + oi} className="a2a-input" data-testid={cp + "-option-" + oi + "-value"} value={o.value} onChange={(e) => setChild(j, (x) => { x.options![oi]!.value = e.target.value.trim(); })} />
                                  </div>
                                  <LocalizedInputs legend={t("admin.field.label")} value={o.label} testId={cp + "-option-" + oi + "-label"} onChange={(v) => setChild(j, (x) => { x.options![oi]!.label = v; })} />
                                  <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" aria-label={t("admin.rule.remove") + " " + (o.value || oi + 1)} onClick={() => setChild(j, (x) => { x.options = (x.options ?? []).filter((_, k) => k !== oi); })}>✕</button>
                                </div>
                              ))}
                              <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" data-testid={cp + "-add-option"} onClick={() => setChild(j, (x) => { x.options = [...(x.options ?? []), { value: "", label: {} }]; })}>{t("admin.field.addOption")}</button>
                            </fieldset>
                          ) : null}
                          <div className="a2a-row admin-field-actions">
                            <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" data-testid={cp + "-up"} disabled={j === 0} aria-label={t("admin.field.up") + ": " + t("admin.group.childN", { n: j + 1 })} onClick={() => set((x) => { const a = x.fields!; [a[j - 1], a[j]] = [a[j]!, a[j - 1]!]; })}>↑ {t("admin.field.up")}</button>
                            <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" data-testid={cp + "-down"} disabled={j === children.length - 1} aria-label={t("admin.field.down") + ": " + t("admin.group.childN", { n: j + 1 })} onClick={() => set((x) => { const a = x.fields!; [a[j + 1], a[j]] = [a[j]!, a[j + 1]!]; })}>↓ {t("admin.field.down")}</button>
                            <button type="button" className="a2a-btn a2a-btn-danger a2a-btn-sm" data-testid={cp + "-remove"} aria-label={t("admin.field.remove") + ": " + t("admin.group.childN", { n: j + 1 })} onClick={() => set((x) => { x.fields = (x.fields ?? []).filter((_, k) => k !== j); })}>{t("admin.field.remove")}</button>
                          </div>
                        </fieldset>
                      );
                    })}
                    <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" data-testid={gp + "-add-child"} onClick={() => set((x) => { x.fields = [...(x.fields ?? []), newGroupChild("text")]; })}>+ {t("admin.group.addChild")}</button>
                    {problems.length > 0 ? (
                      <ul className="a2a-issue-list admin-group-issues" role="status" data-testid={gp + "-issues"}>
                        {problems.map((g, gi) => (
                          <li key={gi} className="a2a-issue-item" data-code={g.code}>
                            {g.child !== undefined ? t("admin.group.childN", { n: g.child + 1 }) + ": " : ""}
                            {KNOWN_ISSUES.has(g.code) ? t("admin.issue." + g.code) : t("admin.issue.other")} <span className="a2a-small"><code>{g.code}</code></span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </fieldset>
                );
              })() : null}
              <div className="admin-grid-3">
                <div className="a2a-field">
                  <label className="a2a-label" htmlFor={p + "-vwk"}>{t("admin.field.visibleWhenKey")}</label>
                  {keySelect(f.visibleWhen?.key ?? "", (v) => set((x) => { if (!v) delete x.visibleWhen; else x.visibleWhen = { key: v, equals: x.visibleWhen?.equals ?? "" }; }), p + "-vwk", p + "-vwkey")}
                </div>
                {f.visibleWhen ? (
                  <div className="a2a-field">
                    <label className="a2a-label" htmlFor={p + "-vwe"}>{t("admin.field.visibleWhenEquals")}</label>
                    <input id={p + "-vwe"} className="a2a-input" value={String(f.visibleWhen.equals)} onChange={(e) => set((x) => { x.visibleWhen = { key: x.visibleWhen!.key, equals: e.target.value }; })} />
                  </div>
                ) : null}
              </div>
              <div className="a2a-row admin-field-actions">
                <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" disabled={i === 0} aria-label={t("admin.field.up") + ": " + t("admin.field.n", { n: i + 1 })} onClick={() => { update((d) => { const [x] = d.fields.splice(i, 1); d.fields.splice(i - 1, 0, x!); }); swapOpen(setFieldOpen, fields.length, i, i - 1); }}>↑ {t("admin.field.up")}</button>
                <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" disabled={i === fields.length - 1} aria-label={t("admin.field.down") + ": " + t("admin.field.n", { n: i + 1 })} onClick={() => { update((d) => { const [x] = d.fields.splice(i, 1); d.fields.splice(i + 1, 0, x!); }); swapOpen(setFieldOpen, fields.length, i, i + 1); }}>↓ {t("admin.field.down")}</button>
                <button type="button" className="a2a-btn a2a-btn-danger a2a-btn-sm" data-testid={p + "-remove"} aria-label={t("admin.field.remove") + ": " + t("admin.field.n", { n: i + 1 })} onClick={() => { update((d) => { d.fields.splice(i, 1); }); removeOpen(setFieldOpen, fields.length, i); }}>{t("admin.field.remove")}</button>
              </div>
              </div>
              </details>
            </fieldset>
          );
        })}
        <button type="button" className="a2a-btn a2a-btn-secondary" data-testid="admin-add-field" onClick={() => { setFieldOpen([...Array.from({ length: fields.length }, (_, j) => fieldOpen[j] ?? false), true]); update((d) => { d.fields.push(newField("text")); }); }}>+ {t("admin.field.add")}</button>
      </section>

      {/* 规则 */}
      <section className="a2a-card admin-section" aria-labelledby={uid + "-rules"}>
        <div className="admin-section-head">
          <h2 id={uid + "-rules"}>{t("admin.section.rules")} ({draft.rules.length})</h2>
          {foldButtons("rules", setRuleOpen, draft.rules.length)}
        </div>
        {draft.rules.length === 0 ? <p>{t("admin.rule.none")}</p> : null}
        {draft.rules.map((r, i) => {
          const p = "admin-rule-" + i;
          const set = (fn: (x: RuleDefinition) => void) => update((d) => { fn(d.rules[i]!); });
          const legacyRule = LEGACY_OPS.includes(r.op);
          const opLabel = t("admin.op." + r.op) || r.op;
          const codeLabel = t("admin.code." + r.code) || r.code;
          const num = (k: "minLength" | "maxLength" | "min" | "max", label: string) => (
            <div className="a2a-field">
              <label className="a2a-label" htmlFor={p + "-" + k}>{label}</label>
              <input id={p + "-" + k} className="a2a-input" type="number" step={k === "min" || k === "max" ? "any" : 1} data-testid={p + "-" + k} value={r[k] ?? ""} onChange={(e) => set((x) => { if (e.target.value === "") delete x[k]; else x[k] = Number(e.target.value); })} />
            </div>
          );
          return (
            <fieldset key={i} className="admin-field-card" data-testid={p}>
              <legend className="a2a-sr-only">{t("admin.rule.n", { n: i + 1 })} · {legacyRule ? t("admin.rule.legacy") + " " : ""}{opLabel}</legend>
              <details className="admin-card-details" open={isOpen(ruleOpen, i)} onToggle={(e) => { const o = e.currentTarget.open; if (o !== isOpen(ruleOpen, i)) setOpenAt(setRuleOpen, draft.rules.length, i, o); }}>
              <summary className="admin-card-summary" data-testid={p + "-summary"}>
                <span className="admin-card-title">{t("admin.rule.n", { n: i + 1 })} · {legacyRule ? t("admin.rule.legacy") + " " : ""}{opLabel}</span>
                <span className="admin-card-meta">{(r.keys ?? []).join(", ")}</span>
              </summary>
              <div className="admin-card-body">
              {legacyRule ? (
                <>
                <p className="a2a-small" data-testid={p + "-legacy"}>{opLabel} · {r.keys.join(", ")} · {codeLabel}{r.accepts ? " · " + t("admin.rule.accepts") + ": " + r.accepts.map((a) => t("admin.evidence." + a) || a).join(", ") : ""}</p>
                <p className="a2a-small">{t("admin.rule.legacyNote")}</p>
                </>
              ) : (
                <>
                  <div className="admin-grid-3">
                    <div className="a2a-field">
                      <label className="a2a-label" htmlFor={p + "-op"}>{t("admin.rule.op")}</label>
                      <select id={p + "-op"} className="a2a-select" data-testid={p + "-op"} value={r.op} onChange={(e) => update((d) => { const nr = newRule(e.target.value as RuleDefinition["op"]); nr.keys = d.rules[i]!.keys; d.rules[i] = nr; })}>
                        {GENERIC_OPS.map((op) => <option key={op} value={op}>{t("admin.op." + op)}</option>)}
                      </select>
                    </div>
                    <div className="a2a-field">
                      <label className="a2a-label" htmlFor={p + "-k0"}>{r.op === "attachmentMatchesField" ? t("admin.rule.key1") : t("admin.rule.keys")}</label>
                      {keySelect(r.keys[0] ?? "", (v) => set((x) => { x.keys = v ? [v, ...x.keys.slice(1)] : x.keys.slice(1); }), p + "-k0", p + "-key0")}
                    </div>
                    {r.op === "compare" || r.op === "attachmentMatchesField" ? (
                      <div className="a2a-field">
                        <label className="a2a-label" htmlFor={p + "-k1"}>{r.op === "attachmentMatchesField" ? t("admin.type.attachment") : t("admin.rule.key2")}</label>
                        {keySelect(r.keys[1] ?? "", (v) => set((x) => { const k0 = x.keys[0] ?? ""; x.keys = v ? [k0, v] : [k0]; }), p + "-k1", p + "-key1", r.op === "attachmentMatchesField" ? (f) => f.type === "attachment" : undefined)}
                      </div>
                    ) : null}
                  </div>
                  <div className="admin-grid-3">
                    {r.op === "format" ? (
                      <div className="a2a-field">
                        <label className="a2a-label" htmlFor={p + "-fmt"}>{t("admin.rule.format")}</label>
                        <select id={p + "-fmt"} className="a2a-select" data-testid={p + "-format"} value={r.format ?? ""} onChange={(e) => set((x) => { x.format = e.target.value as RuleDefinition["format"]; })}>
                          {["email", "phone", "idNumber"].map((fm) => <option key={fm} value={fm}>{t("admin.format." + fm)}</option>)}
                        </select>
                      </div>
                    ) : null}
                    {r.op === "length" ? <>{num("minLength", t("admin.rule.minLength"))}{num("maxLength", t("admin.rule.maxLength"))}</> : null}
                    {r.op === "numericRange" ? <>{num("min", t("admin.rule.min"))}{num("max", t("admin.rule.max"))}</> : null}
                    {r.op === "pattern" ? (
                      <div className="a2a-field">
                        <label className="a2a-label" htmlFor={p + "-pat"}>{t("admin.rule.pattern")}</label>
                        <input id={p + "-pat"} className="a2a-input" maxLength={120} data-testid={p + "-pattern"} value={r.pattern ?? ""} spellCheck={false} onChange={(e) => set((x) => { x.pattern = e.target.value; })} />
                      </div>
                    ) : null}
                    {r.op === "compare" ? (
                      <div className="a2a-field">
                        <label className="a2a-label" htmlFor={p + "-cmp"}>{t("admin.rule.compare")}</label>
                        <select id={p + "-cmp"} className="a2a-select" data-testid={p + "-compare"} value={r.compare ?? "eq"} onChange={(e) => set((x) => { x.compare = e.target.value as RuleDefinition["compare"]; })}>
                          {["eq", "neq", "lt", "lte", "gt", "gte"].map((c) => <option key={c} value={c}>{t("admin.compare." + c)}</option>)}
                        </select>
                      </div>
                    ) : null}
                    {r.op === "requiredWhen" ? (
                      <>
                        <div className="a2a-field">
                          <label className="a2a-label" htmlFor={p + "-wk"}>{t("admin.rule.whenKey")}</label>
                          {keySelect(r.when?.key ?? "", (v) => set((x) => { if (!v) delete x.when; else x.when = { key: v, equals: x.when?.equals ?? "" }; }), p + "-wk", p + "-whenkey")}
                        </div>
                        <div className="a2a-field">
                          <label className="a2a-label" htmlFor={p + "-we"}>{t("admin.rule.whenEquals")}</label>
                          <input id={p + "-we"} className="a2a-input" data-testid={p + "-whenequals"} value={r.when ? String(r.when.equals) : ""} onChange={(e) => set((x) => { x.when = { key: x.when?.key ?? "", equals: e.target.value }; })} />
                        </div>
                      </>
                    ) : null}
                    <div className="a2a-field">
                      <label className="a2a-label" htmlFor={p + "-code"}>{t("admin.rule.code")}</label>
                      <input id={p + "-code"} className="a2a-input" data-testid={p + "-code"} value={r.code} spellCheck={false} onChange={(e) => set((x) => { x.code = e.target.value.trim(); })} />
                    </div>
                  </div>
                </>
              )}
              <button type="button" className="a2a-btn a2a-btn-danger a2a-btn-sm" data-testid={p + "-remove"} aria-label={t("admin.rule.remove") + ": " + t("admin.rule.n", { n: i + 1 })} onClick={() => { update((d) => { d.rules.splice(i, 1); }); removeOpen(setRuleOpen, draft.rules.length, i); }}>{t("admin.rule.remove")}</button>
              </div>
              </details>
            </fieldset>
          );
        })}
        <div className="a2a-row">
          <label className="a2a-label" htmlFor={uid + "-add-rule"}>{t("admin.rule.add")}</label>
          <select id={uid + "-add-rule"} className="a2a-select admin-inline-select" data-testid="admin-add-rule" value="" onChange={(e) => { const op = e.target.value as RuleDefinition["op"]; if (op) { setRuleOpen([...Array.from({ length: draft.rules.length }, (_, j) => ruleOpen[j] ?? false), true]); update((d) => { d.rules.push(newRule(op)); }); } }}>
            <option value="">—</option>
            {GENERIC_OPS.map((op) => <option key={op} value={op}>{t("admin.op." + op)}</option>)}
          </select>
        </div>
      </section>

      {/* 审核设置 */}
      <section className="a2a-card admin-section" aria-labelledby={uid + "-review"}>
        <h2 id={uid + "-review"}>{t("admin.section.review")}</h2>
        <label className="admin-check">
          <input type="checkbox" data-testid="admin-allow-manual" checked={draft.allowManualReview} onChange={(e) => update((d) => { d.allowManualReview = e.target.checked; })} />
          {t("admin.review.allowManual")}
        </label>
        <div className="admin-grid-3">
          <div className="a2a-field">
            <label className="a2a-label" htmlFor={uid + "-mrf"}>{t("admin.review.manualField")}</label>
            <select id={uid + "-mrf"} className="a2a-select" data-testid="admin-manual-review-field" value={draft.manualReviewFieldKey ?? ""} onChange={(e) => update((d) => { if (e.target.value) d.manualReviewFieldKey = e.target.value; else delete d.manualReviewFieldKey; })}>
              <option value="">{t("admin.review.auto")}</option>
              {attachmentFields.map((f) => <option key={f.key} value={f.key}>{f.key}</option>)}
            </select>
          </div>
          <div className="a2a-field">
            <label className="a2a-label" htmlFor={uid + "-rev"}>{t("admin.review.defaultReviewer")}</label>
            <input id={uid + "-rev"} className="a2a-input" data-testid="admin-reviewer" value={draft.reviewGroup.defaultReviewerId ?? ""} autoComplete="off" onChange={(e) => update((d) => { d.reviewGroup.defaultReviewerId = e.target.value.trim() || null; })} />
          </div>
          <div className="a2a-field">
            <label className="a2a-label" htmlFor={uid + "-spec"}>{t("admin.review.specialist")}</label>
            <input id={uid + "-spec"} className="a2a-input" data-testid="admin-specialist" value={draft.reviewGroup.specialistId ?? ""} autoComplete="off" onChange={(e) => update((d) => { d.reviewGroup.specialistId = e.target.value.trim() || null; })} />
          </div>
        </div>
        <p className="a2a-help">{t("admin.review.help")}</p>
      </section>

      <div className="admin-toolbar">
        <button type="button" className="a2a-btn a2a-btn-primary" data-testid="admin-save-bottom" disabled={busy} onClick={() => void save()}>{t("admin.save")}</button>
      </div>

      {/* 检查 */}
      <section className="a2a-card admin-section" aria-labelledby={uid + "-checks"}>
        <h2 id={uid + "-checks"}>{t("admin.section.checks")}</h2>
        <p className="a2a-help">{t("admin.checks.savedNote")}</p>
        {check?.ok && !publishIssues ? (
          <p data-testid="admin-checks-ok">✓ {t("admin.checks.ok")}</p>
        ) : (
          <>
            <p>{t("admin.checks.failed")}</p>
            <ul className="a2a-issue-list" data-testid="admin-checks-issues">
              {checkIssues.map((i, idx) => (
                <li key={idx} className="a2a-issue-item" data-severity={i.severity}>
                  <strong>{i.severity === "warning" ? t("admin.issue.warning") : t("admin.issue.error")}</strong>: {issueText(i)}{" "}
                  <span className="a2a-small"><code>{i.code}</code> · <code>{i.path}</code>{i.locale ? " · " + i.locale : ""}{i.detail ? " · " + i.detail : ""}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {/* 预览 */}
      {scenarios ? (
        <section className="a2a-card admin-section" aria-labelledby={uid + "-preview"} data-testid="admin-preview-panel">
          <h2 id={uid + "-preview"}>{t("admin.section.preview")}</h2>
          {dirty ? <p className="a2a-help">{t("admin.preview.unsaved")}</p> : null}
          <div className="a2a-field">
            <label className="a2a-label" htmlFor={uid + "-pl"}>{t("admin.preview.language")}</label>
            <select id={uid + "-pl"} className="a2a-select admin-inline-select" data-testid="admin-preview-locale" value={previewLocale} onChange={(e) => setPreviewLocale(e.target.value as Locale)}>
              {LOCALES.map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
          </div>
          {scenarios.filter((s) => s.locale === previewLocale).map((s) => (
            <div key={s.name} className="admin-preview-scenario" lang={s.locale} data-testid={"admin-preview-" + s.name}>
              <h3>{s.manifest.title || slug} <span className="a2a-small">· {t("admin.preview.scenario." + s.name)}</span></h3>
              <p className="a2a-small">{s.manifest.recipient}</p>
              <p>{s.manifest.purpose}</p>
              <dl className="a2a-dl">
                {s.manifest.fields.map((f) => {
                  const issue = s.sample.issues.find((x) => x.key === f.key);
                  const v = f.type === "attachment" ? s.sample.attachments[f.key] : s.sample.fields[f.key];
                  return (
                    <div key={f.key}>
                      <dt className="a2a-dt">{f.label}{f.required ? " *" : ""}</dt>
                      <dd className="a2a-dd" data-testid={`admin-preview-value-${f.key}`}>
                        {f.type === "group" && Array.isArray(v) ? (
                          <div className="a2a-group-summary" data-testid={`admin-preview-group-${f.key}`}>
                            {v.length === 0 ? "—" : v.map((item, idx) => (
                              <div key={idx} className="a2a-group-summary-item">
                                <div className="a2a-group-summary-title">{t("group.itemTitle", { index: idx + 1 })}</div>
                                <dl className="a2a-dl a2a-group-summary-dl">
                                  {(f.fields ?? []).map((child) => {
                                    const cv = item?.[child.key];
                                    const shown =
                                      cv === undefined || cv === null || cv === ""
                                        ? "—"
                                        : child.type === "boolean"
                                          ? t(cv === "true" ? "common.yes" : "common.no")
                                          : child.type === "select"
                                            ? child.options?.find((o) => o.value === cv)?.label ?? cv
                                            : cv;
                                    return (
                                      <React.Fragment key={child.key}>
                                        <dt className="a2a-dt">{child.label}</dt>
                                        <dd className={child.type === "textarea" ? "a2a-dd a2a-prewrap" : "a2a-dd"}>{shown}</dd>
                                      </React.Fragment>
                                    );
                                  })}
                                </dl>
                              </div>
                            ))}
                          </div>
                        ) : Array.isArray(v) ? String(v.length) : (v ?? "—")}
                        {issue ? <span className="a2a-badge a2a-badge-attention"> {issue.code}</span> : null}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </div>
          ))}
          <h3>{t("admin.preview.rules")}</h3>
          <ul data-testid="admin-preview-rules">
            {(scenarios.find((s) => s.locale === previewLocale)?.manifest.rules ?? []).map((r, i) => (
              <li key={i}>{t("admin.op." + r.op) || r.op}: {r.keys.join(", ")} · {t("admin.code." + r.code) || r.code}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* 发布与入口 */}
      <section className="a2a-card admin-section" aria-labelledby={uid + "-publish"}>
        <h2 id={uid + "-publish"}>{t("admin.section.publish")}</h2>
        <label className="admin-check"><input type="checkbox" data-testid="admin-publish-mcp" checked={pubMcp} onChange={(e) => setPubMcp(e.target.checked)} />{t("admin.publish.mcp")}</label>
        <label className="admin-check"><input type="checkbox" data-testid="admin-publish-a2a" checked={pubA2a} onChange={(e) => setPubA2a(e.target.checked)} />{t("admin.publish.a2a")}</label>
        <p>
          <button type="button" className="a2a-btn a2a-btn-primary" data-testid="admin-publish" disabled={busy || dirty} onClick={() => void publish()}>{t("admin.publish.button")}</button>
          {dirty ? <span className="a2a-help"> {t("admin.publish.saveFirst")}</span> : null}
        </p>
        {published ? (
          <p>
            {t("admin.share")}: <a href={"/f/" + slug} data-testid="admin-share-link">{window.location.origin}/f/{slug}</a>
          </p>
        ) : null}

        <h3>{t("admin.channels.title")}</h3>
        {!published ? <p className="a2a-help">{t("admin.channels.unpublished")}</p> : null}
        <p className="a2a-help">{t("admin.channels.webNote")}</p>
        <ul className="admin-channels" data-testid="admin-channels">
          <li>
            <span>{t("admin.channel.web")}: <strong data-testid="admin-channel-web-state">{info.acceptingNew ? t("admin.status.accepting") : t("admin.status.paused")}</strong></span>{" "}
            <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" data-testid="admin-channel-web-toggle" disabled={busy || !published} onClick={() => void runtime(info.acceptingNew ? "/pause" : "/resume", {})}>
              {info.acceptingNew ? t("admin.channels.pause") : t("admin.channels.resume")}
            </button>
          </li>
          {(["mcp", "a2a"] as const).map((c) => (
            <li key={c}>
              <span>{t("admin.channel." + c)}: <strong data-testid={"admin-channel-" + c + "-state"}>{info.channels[c] ? t("admin.on") : t("admin.off")}</strong></span>{" "}
              <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" data-testid={"admin-channel-" + c + "-toggle"} disabled={busy || !published} onClick={() => void runtime("/channels", { channel: c, enabled: !info.channels[c] })}>
                {t(info.channels[c] ? "admin.channels.disable" : "admin.channels.enable", { channel: t("admin.channel." + c) })}
              </button>
            </li>
          ))}
        </ul>
      </section>

      {/* 版本 */}
      <section className="a2a-card admin-section" aria-labelledby={uid + "-versions"}>
        <h2 id={uid + "-versions"}>{t("admin.section.versions")}</h2>
        {info.versions.length === 0 ? <p>{t("admin.versions.none")}</p> : (
          <ul data-testid="admin-versions">
            {[...info.versions].reverse().map((v) => (
              <li key={v.formVersion}>🔒 {t("admin.versions.item", { version: v.formVersion, date: new Date(v.publishedAt).toLocaleString(locale) })}</li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
