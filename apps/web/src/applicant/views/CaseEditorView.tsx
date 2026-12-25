import React, { useMemo, useRef, useState } from "react";
import { resolveManualReviewFieldKey } from "../../../../../packages/forms/src/runtime.ts";
import { useI18n } from "../../i18n";
import { grantPermissions } from "../grant-permissions";
import {
  AlertBanner,
  AttachmentPreviewModal,
  Button,
  Card,
  DiffTable,
  IssueSummary,
  Modal,
  StatusBadge,
  type UiAttachmentPreview,
  type UiIssue,
} from "../../ui";
import {
  buildPasteRequestTemplate,
  extractSelectedFields,
  parsePastePayload,
  type PasteParseResult,
} from "../paste";
import {
  ApplicantApiError,
  type AgentGrant,
  type Attachment,
  type Case,
  type Field,
  type FieldsMap,
  type GroupItemValue,
  type ScalarFieldValue,
  type Manifest,
  type Precheck,
  type UploadFileInput,
} from "../types";

export interface CaseEditorViewProps {
  manifest: Manifest;
  caseData: Case;
  precheck: Precheck | null;
  grants: AgentGrant[];
  modelEnabled: boolean;
  initialOpenPaste?: boolean;
  onSaveFields: (fields: FieldsMap) => Promise<void>;
  onUploadAttachment: (key: string, file: UploadFileInput) => Promise<void>;
  onDeleteAttachment?: (key: string) => Promise<void>;
  onSetManualReview: (reason: "alternativeUnavailable" | null) => Promise<void>;
  onRunPrecheck: () => Promise<Precheck>;
  onRequestConfirmation: (precheckId: string) => Promise<void>;
  onResolveConflict: (serverCase: Case, mergedFields: FieldsMap) => Promise<void>;
  onBack: () => void;
  onAnnounce: (msg: string) => void;
}

function isFieldVisible(field: Field, values: FieldsMap): boolean {
  if (!field.visibleWhen) return true;
  return values[field.visibleWhen.key] === field.visibleWhen.equals;
}

export function CaseEditorView({
  manifest,
  caseData,
  precheck,
  grants,
  modelEnabled,
  initialOpenPaste = false,
  onSaveFields,
  onUploadAttachment,
  onDeleteAttachment,
  onSetManualReview,
  onRunPrecheck,
  onRequestConfirmation,
  onResolveConflict,
  onBack,
  onAnnounce,
}: CaseEditorViewProps): React.ReactElement {
  const { t, formatDateTime, formatBytes } = useI18n();

  const [draftValues, setDraftValues] = useState<FieldsMap>(() => ({ ...caseData.fields }));
  const [saveState, setSaveState] = useState<"saved" | "unsynced" | "saving">("saved");
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [conflictServerCase, setConflictServerCase] = useState<Case | null>(null);

  // Attachment upload states per field key
  const [uploadStatus, setUploadStatus] = useState<Record<string, "idle" | "uploading" | "checking">>({});
  const [uploadErrors, setUploadErrors] = useState<Record<string, string>>({});
  const [lastFailedFiles, setLastFailedFiles] = useState<Record<string, UploadFileInput>>({});

  // Modals & focus management
  const [previewAtt, setPreviewAtt] = useState<UiAttachmentPreview | null>(null);
  const [previewReturnEl, setPreviewReturnEl] = useState<HTMLElement | null>(null);
  const [pasteOpen, setPasteOpen] = useState<boolean>(initialOpenPaste && modelEnabled);
  const [pasteText, setPasteText] = useState<string>("");
  const [pasteResult, setPasteResult] = useState<PasteParseResult | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState<boolean>(false);
  const [grantModalOpen, setGrantModalOpen] = useState<boolean>(false);
  const [busyAction, setBusyAction] = useState<boolean>(false);

  const summaryRef = useRef<HTMLDivElement>(null);
  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  // Sync draftValues if caseData changes externally (e.g., after paste apply or conflict resolve)
  const lastVersionRef = useRef<number>(caseData.version);
  if (lastVersionRef.current !== caseData.version) {
    lastVersionRef.current = caseData.version;
    setDraftValues({ ...caseData.fields });
    setSaveState("saved");
  }

  const fieldLabelMap = useMemo(
    () => new Map(manifest.fields.map((f) => [f.key, f.label])),
    [manifest.fields]
  );

  const nonAttachmentFields = useMemo(
    () => manifest.fields.filter((f) => f.type !== "attachment" && isFieldVisible(f, draftValues)),
    [manifest.fields, draftValues]
  );
  const attachmentFields = useMemo(
    () => manifest.fields.filter((f) => f.type === "attachment"),
    [manifest.fields]
  );

  const attByKey = useMemo(
    () => new Map<string, Attachment>(caseData.attachments.map((a) => [a.key, a])),
    [caseData.attachments]
  );

  const resolveIssueLabel = useMemo(() => {
    const groupMap = new Map(
      manifest.fields
        .filter((f) => f.type === "group")
        .map((f) => [f.key, f]),
    );
    return (key: string): string => {
      const m = /^([^[]+)\[(\d+)\](?:\.(.+))?$/.exec(key);
      if (m) {
        const gKey = m[1]!;
        const idx = Number(m[2]!);
        const cKey = m[3];
        const g = groupMap.get(gKey);
        const gLabel = g?.label ?? gKey;
        if (!cKey) return `${gLabel} #${idx + 1}`;
        const cLabel = g?.fields?.find((c) => c.key === cKey)?.label ?? cKey;
        return `${gLabel} #${idx + 1} · ${cLabel}`;
      }
      return fieldLabelMap.get(key) ?? key;
    };
  }, [manifest.fields, fieldLabelMap]);

  const uiIssues: UiIssue[] = useMemo(() => {
    if (!precheck) return [];
    return precheck.issues.map((iss) => ({
      ...iss,
      fieldLabel: iss.key ? resolveIssueLabel(iss.key) : undefined,
    }));
  }, [precheck, resolveIssueLabel]);

  const issuesByField = useMemo(() => {
    const map = new Map<string, UiIssue[]>();
    for (const iss of uiIssues) {
      if (!iss.key) continue;
      const list = map.get(iss.key) ?? [];
      list.push(iss);
      map.set(iss.key, list);
    }
    return map;
  }, [uiIssues]);

  const precheckIsCurrent = Boolean(precheck && precheck.version === caseData.version && precheck.passed);

  const handleFieldChange = (key: string, value: string | boolean) => {
    setDraftValues((prev) => ({ ...prev, [key]: value }));
    setSaveState("unsynced");
    setErrorBanner(null);
  };

  const getGroupItems = (key: string): GroupItemValue[] => {
    const raw = draftValues[key];
    return Array.isArray(raw) ? raw : [];
  };

  const handleGroupAdd = (field: Field) => {
    setDraftValues((prev) => {
      const current = Array.isArray(prev[field.key]) ? (prev[field.key] as GroupItemValue[]) : [];
      if (field.maxItems !== undefined && current.length >= field.maxItems) return prev;
      return { ...prev, [field.key]: [...current, {}] };
    });
    setSaveState("unsynced");
    setErrorBanner(null);
  };

  const handleGroupRemove = async (field: Field, index: number) => {
    const current = Array.isArray(draftValues[field.key]) ? (draftValues[field.key] as GroupItemValue[]) : [];
    const minItems = field.minItems ?? (field.required ? 1 : 0);
    if (current.length <= minItems) return;
    const nextItems = current.filter((_, i) => i !== index);
    const nextDraft: FieldsMap = { ...draftValues, [field.key]: nextItems };
    setDraftValues(nextDraft);
    setSaveState("unsynced");
    setErrorBanner(null);

    // Slice 5: if the removed item (or any trailing slot) has bound attachments, unbind & persist
    // immediately so removed files are never inherited by a shifted item or orphaned.
    const prefix = `${field.key}[`;
    const affectedAtts = caseData.attachments.filter((a) => {
      if (!a.key.startsWith(prefix)) return false;
      const m = /^([^[]+)\[(\d+)\]\.(.+)$/.exec(a.key);
      return Boolean(m && m[1] === field.key && Number(m[2]) >= index);
    });
    if (affectedAtts.length > 0) {
      try {
        if (onDeleteAttachment) {
          for (const att of affectedAtts) {
            const m = /^([^[]+)\[(\d+)\]\.(.+)$/.exec(att.key);
            if (m && Number(m[2]) === index && index < current.length - 1) {
              await onDeleteAttachment(att.key);
            }
          }
        }
        setSaveState("saving");
        await onSaveFields(nextDraft);
        setSaveState("saved");
      } catch (err) {
        setSaveState("unsynced");
        setErrorBanner(err instanceof Error ? err.message : t("error.unknownResult"));
      }
    }
  };

  const handleDeleteFile = async (key: string) => {
    if (!onDeleteAttachment) return;
    setUploadErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      await onDeleteAttachment(key);
    } catch (err) {
      setUploadErrors((prev) => ({
        ...prev,
        [key]: err instanceof Error ? err.message : t("error.unknownResult"),
      }));
    }
  };

  const handleGroupChildChange = (groupKey: string, index: number, childKey: string, value: ScalarFieldValue) => {
    setDraftValues((prev) => {
      const current = Array.isArray(prev[groupKey]) ? (prev[groupKey] as GroupItemValue[]) : [];
      const next = current.map((item, i) => (i === index ? { ...item, [childKey]: value } : item));
      return { ...prev, [groupKey]: next };
    });
    setSaveState("unsynced");
    setErrorBanner(null);
  };

  const handleSave = async (): Promise<boolean> => {
    setSaveState("saving");
    setErrorBanner(null);
    try {
      await onSaveFields(draftValues);
      setSaveState("saved");
      onAnnounce(t("draft.saved", { time: formatDateTime(new Date().toISOString()) }));
      return true;
    } catch (err) {
      setSaveState("unsynced");
      if (err instanceof ApplicantApiError && err.code === "VERSION_CONFLICT" && err.serverCase) {
        setConflictServerCase(err.serverCase);
      }
      setErrorBanner(err instanceof Error ? err.message : t("error.unknownResult"));
      return false;
    }
  };

  // Uploads still in flight. Precheck waits for them so a check started right after
  // choosing a file never evaluates the previous attachment (stale result race).
  const pendingUploadsRef = useRef<Set<Promise<unknown>>>(new Set());
  const [uploadsInFlight, setUploadsInFlight] = useState(0);

  const handleFileUpload = (key: string, input: UploadFileInput): Promise<void> => {
    const task = runFileUpload(key, input);
    pendingUploadsRef.current.add(task);
    setUploadsInFlight(pendingUploadsRef.current.size);
    void task.finally(() => {
      pendingUploadsRef.current.delete(task);
      setUploadsInFlight(pendingUploadsRef.current.size);
    });
    return task;
  };

  const runFileUpload = async (key: string, input: UploadFileInput) => {
    setUploadErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setUploadStatus((prev) => ({ ...prev, [key]: "uploading" }));
    onAnnounce(t("file.uploading", { name: input.name }));

    try {
      // Save unsynced text fields first so version stays aligned
      if (saveState === "unsynced") {
        const ok = await handleSave();
        if (!ok) {
          setUploadStatus((prev) => ({ ...prev, [key]: "idle" }));
          return;
        }
      }
      setUploadStatus((prev) => ({ ...prev, [key]: "checking" }));
      await onUploadAttachment(key, input);
      setLastFailedFiles((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      onAnnounce(t("a11y.uploaded", { name: input.name }));
    } catch (err) {
      const msg =
        err instanceof ApplicantApiError && err.code === "FILE_STORAGE_UNAVAILABLE"
          ? t("file.storageUnavailable")
          : err instanceof Error
            ? err.message
            : t("error.unknownResult");
      setUploadErrors((prev) => ({ ...prev, [key]: msg }));
      setLastFailedFiles((prev) => ({ ...prev, [key]: input }));
    } finally {
      setUploadStatus((prev) => ({ ...prev, [key]: "idle" }));
    }
  };

  const handlePrecheck = async () => {
    setBusyAction(true);
    setErrorBanner(null);
    try {
      while (pendingUploadsRef.current.size > 0) {
        await Promise.allSettled([...pendingUploadsRef.current]);
      }
      if (saveState === "unsynced") {
        const ok = await handleSave();
        if (!ok) return;
      }
      const result = await onRunPrecheck();
      if (!result.passed) {
        setTimeout(() => summaryRef.current?.focus(), 0);
      } else {
        onAnnounce(t("precheck.passed"));
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : t("error.unknownResult"));
    } finally {
      setBusyAction(false);
    }
  };

  const handleJumpToField = (key: string) => {
    const m = /^([^[]+)\[(\d+)\]\.(.+)$/.exec(key);
    const targetId = m ? `field-${m[1]}-${m[2]}-${m[3]}` : `field-${key}`;
    const el = document.getElementById(targetId);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.focus();
    }
  };

  const handleQuickAction = (issue: UiIssue) => {
    if (issue.key === "signedProof") {
      fileInputRefs.current["signedProof"]?.click();
    } else if (issue.key) {
      handleJumpToField(issue.key);
    }
  };

  const handleParsePaste = () => {
    const res = parsePastePayload(pasteText, manifest, {
      ...caseData,
      fields: draftValues,
    });
    setPasteResult(res);
  };

  const handleApplyPaste = async () => {
    if (!pasteResult) return;
    const selected = extractSelectedFields(pasteResult.candidates);
    if (Object.keys(selected).length === 0) {
      setPasteOpen(false);
      return;
    }
    const merged: FieldsMap = { ...draftValues, ...selected };
    setDraftValues(merged);
    setBusyAction(true);
    try {
      await onSaveFields(merged);
      setSaveState("saved");
      setPasteOpen(false);
      setPasteResult(null);
      setPasteText("");
      onAnnounce(t("draft.saved", { time: formatDateTime(new Date().toISOString()) }));
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : t("error.unknownResult"));
    } finally {
      setBusyAction(false);
    }
  };

  const pastePromptTemplate = useMemo(
    () => buildPasteRequestTemplate(manifest),
    [manifest]
  );

  const manualReviewKey = resolveManualReviewFieldKey(manifest as unknown as Parameters<typeof resolveManualReviewFieldKey>[0]);
  const missingProof = !attByKey.get(manualReviewKey);

  return (
    <div className="a2a-stack-lg">
      {/* Top header & save status */}
      <div className="a2a-row-between">
        <div className="a2a-stack" style={{ gap: "4px" }}>
          <div className="a2a-row">
            <StatusBadge status={caseData.status} />
            <span className="a2a-mono" style={{ fontWeight: 600 }}>
              {t("case.identifier", { caseId: caseData.caseId })}
            </span>
            <span className="a2a-small">
              {t("common.formVersion", { formVersion: caseData.formVersion })}
            </span>
          </div>
          <p className="a2a-small a2a-tabular" role="status">
            {saveState === "saving"
              ? t("draft.saving")
              : saveState === "unsynced"
                ? t("draft.unsynced")
                : t("draft.saved", { time: formatDateTime(caseData.updatedAt) })}
          </p>
        </div>

        <div className="a2a-row">
          {modelEnabled ? (
            <>
              <Button variant="secondary" size="sm" onClick={() => setPasteOpen(true)}>
                {t("action.paste")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setGrantModalOpen(true)}>
                {t("nav.grants")}
              </Button>
            </>
          ) : null}
          <Button variant="ghost" size="sm" onClick={onBack}>
            {t("common.back")}
          </Button>
        </div>
      </div>

      {errorBanner ? (
        <AlertBanner tone="danger" role="alert" title={errorBanner} />
      ) : null}

      {/* Version conflict side-by-side merge */}
      {conflictServerCase ? (
        <AlertBanner tone="attention" role="alert" title={t("editor.conflictTitle")}>
          <p>{t("error.VERSION_CONFLICT")}</p>
          <DiffTable
            fieldHeader={t("paste.colField")}
            currentHeader={t("editor.conflictLocal")}
            incomingHeader={t("editor.conflictServer")}
            rows={nonAttachmentFields
              .filter(
                (f) =>
                  JSON.stringify(draftValues[f.key] ?? "") !==
                  JSON.stringify(conflictServerCase.fields[f.key] ?? "")
              )
              .map((f) => ({
                key: f.key,
                label: f.label,
                currentValue: Array.isArray(draftValues[f.key]) ? JSON.stringify(draftValues[f.key]) : String(draftValues[f.key] ?? ""),
                incomingValue: Array.isArray(conflictServerCase.fields[f.key]) ? JSON.stringify(conflictServerCase.fields[f.key]) : String(conflictServerCase.fields[f.key] ?? ""),
                selected: false,
                isOverwrite: true,
              }))}
          />
          <div className="a2a-row">
            <Button
              variant="primary"
              size="sm"
              onClick={async () => {
                await onResolveConflict(conflictServerCase, draftValues);
                setConflictServerCase(null);
              }}
            >
              {t("editor.conflictKeepMine")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={async () => {
                setDraftValues({ ...conflictServerCase.fields });
                await onResolveConflict(conflictServerCase, conflictServerCase.fields);
                setConflictServerCase(null);
              }}
            >
              {t("editor.conflictUseServer")}
            </Button>
          </div>
        </AlertBanner>
      ) : null}

      {/* Precheck feedback */}
      <IssueSummary
        issues={uiIssues}
        summaryRef={summaryRef}
        onJumpToField={handleJumpToField}
        onQuickAction={handleQuickAction}
        quickActionLabel={(iss) =>
          iss.key === "signedProof" ? t("action.replaceProof") : null
        }
      />

      {precheckIsCurrent ? (
        <AlertBanner
          tone="success"
          role="status"
          title={t("precheck.passed")}
          actions={
            <Button
              variant="primary"
              loading={busyAction}
              onClick={async () => {
                if (!precheck) return;
                setBusyAction(true);
                try {
                  await onRequestConfirmation(precheck.precheckId);
                } catch (err) {
                  setErrorBanner(err instanceof Error ? err.message : t("error.unknownResult"));
                } finally {
                  setBusyAction(false);
                }
              }}
            >
              {t("action.requestConfirmation")}
            </Button>
          }
        />
      ) : null}

      <div className="a2a-workspace-grid">
        {/* Main form column */}
        <div className="a2a-stack-lg">
          <Card title={t("editor.fieldsTitle")}>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSave();
              }}
              noValidate
            >
              {nonAttachmentFields.map((field) => {
                const val = draftValues[field.key];
                const fieldIssues = issuesByField.get(field.key) ?? [];
                const hasBlocking = fieldIssues.some((i) => i.severity === "BLOCKING");
                const helpId = `help-${field.key}`;
                const errId = `err-${field.key}`;
                const describedBy = [
                  field.help ? helpId : null,
                  fieldIssues.length > 0 ? errId : null,
                ]
                  .filter(Boolean)
                  .join(" ");

                if (field.type === "group") {
                  const items = getGroupItems(field.key);
                  const minItems = field.minItems ?? (field.required ? 1 : 0);
                  const maxItems = field.maxItems;
                  const canAdd = maxItems === undefined || items.length < maxItems;
                  const canRemove = items.length > minItems;
                  const rangeHint =
                    minItems > 0 && maxItems !== undefined
                      ? t("group.rangeHint", { min: minItems, max: maxItems })
                      : minItems > 0
                        ? t("group.minHint", { min: minItems })
                        : maxItems !== undefined
                          ? t("group.maxHint", { max: maxItems })
                          : null;

                  return (
                    <fieldset
                      key={field.key}
                      id={`field-${field.key}`}
                      data-testid={`group-${field.key}`}
                      className="a2a-field a2a-group-fieldset"
                      tabIndex={-1}
                    >
                      <legend className="a2a-label">
                        <span>{field.label}</span>
                        <span className="a2a-small">
                          ({field.required ? t("common.required") : t("common.optional")})
                        </span>
                        {rangeHint ? <span className="a2a-small">· {rangeHint}</span> : null}
                      </legend>

                      {field.help ? (
                        <p id={helpId} className="a2a-help">
                          {field.help}
                        </p>
                      ) : null}

                      {fieldIssues.length > 0 ? (
                        <div
                          id={errId}
                          className={hasBlocking ? "a2a-field-error" : "a2a-field-warning"}
                        >
                          {fieldIssues.map((iss, idx) => (
                            <span key={idx}>{iss.message}</span>
                          ))}
                        </div>
                      ) : null}

                      <div className="a2a-group-list">
                        {items.length === 0 ? (
                          <p className="a2a-small">{t("group.empty")}</p>
                        ) : (
                          items.map((item, itemIdx) => (
                            <div
                              key={itemIdx}
                              className="a2a-group-item"
                              data-testid={`group-${field.key}-item-${itemIdx}`}
                            >
                              <div className="a2a-group-item-header">
                                <strong>{t("group.itemTitle", { index: itemIdx + 1 })}</strong>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  data-testid={`group-${field.key}-remove-${itemIdx}`}
                                  disabled={!canRemove}
                                  onClick={() => void handleGroupRemove(field, itemIdx)}
                                >
                                  {t("group.removeItem")}
                                </Button>
                              </div>

                              {(field.fields ?? []).map((child) => {
                                const childVal = item[child.key];
                                const childIssueKey = `${field.key}[${itemIdx}].${child.key}`;
                                const childIssues = issuesByField.get(childIssueKey) ?? [];
                                const childBlocking = childIssues.some((i) => i.severity === "BLOCKING");
                                const inputId = `field-${field.key}-${itemIdx}-${child.key}`;
                                const childHelpId = `help-${field.key}-${itemIdx}-${child.key}`;
                                const childErrId = `err-${field.key}-${itemIdx}-${child.key}`;
                                const childDescribedBy = [
                                  child.help ? childHelpId : null,
                                  childIssues.length > 0 ? childErrId : null,
                                ]
                                  .filter(Boolean)
                                  .join(" ");

                                return (
                                  <div key={child.key} className="a2a-field">
                                    <label className="a2a-label" htmlFor={inputId}>
                                      <span>{child.label}</span>
                                      <span className="a2a-small">
                                        ({child.required ? t("common.required") : t("common.optional")})
                                      </span>
                                      {child.webOnly ? (
                                        <span className="a2a-badge a2a-badge-info">{t("field.webOnly")}</span>
                                      ) : null}
                                    </label>
                                    {child.help ? (
                                      <p id={childHelpId} className="a2a-help">
                                        {child.help}
                                      </p>
                                    ) : null}

                                    {child.type === "attachment" ? (() => {
                                      const attKey = `${field.key}[${itemIdx}].${child.key}`;
                                      const currentAtt = attByKey.get(attKey);
                                      const attState = uploadStatus[attKey] ?? "idle";
                                      const attErr = uploadErrors[attKey];
                                      const formats = (child.acceptedMediaTypes ?? [])
                                        .map((m) => m.split("/")[1]?.toUpperCase() ?? m)
                                        .join(" / ");
                                      const acceptAttr = (child.acceptedMediaTypes ?? []).join(",");
                                      return (
                                        <div
                                          id={inputId}
                                          data-testid={inputId}
                                          tabIndex={-1}
                                          className="a2a-attachment-box"
                                          data-invalid={childBlocking || Boolean(attErr) || undefined}
                                        >
                                          {child.maxBytes ? (
                                            <p className="a2a-small">
                                              {t("editor.acceptedFormats", {
                                                formats,
                                                limit: formatBytes(child.maxBytes),
                                              })}
                                            </p>
                                          ) : null}
                                          {currentAtt ? (
                                            <div className="a2a-row-between">
                                              <span className="a2a-mono" style={{ fontWeight: 600 }}>
                                                {t("editor.currentFile", { name: currentAtt.fileName })}
                                              </span>
                                              <div className="a2a-row">
                                                <Button
                                                  type="button"
                                                  variant="ghost"
                                                  size="sm"
                                                  data-testid={`preview-${field.key}-${itemIdx}-${child.key}`}
                                                  onClick={(e) => {
                                                    setPreviewReturnEl(e.currentTarget);
                                                    setPreviewAtt(currentAtt);
                                                  }}
                                                >
                                                  {t("action.openFile")}
                                                </Button>
                                                {onDeleteAttachment ? (
                                                  <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="sm"
                                                    data-testid={`remove-${field.key}-${itemIdx}-${child.key}`}
                                                    onClick={() => void handleDeleteFile(attKey)}
                                                  >
                                                    {t("action.removeFile")}
                                                  </Button>
                                                ) : null}
                                              </div>
                                            </div>
                                          ) : (
                                            <p className="a2a-small">{t("editor.noAttachment")}</p>
                                          )}
                                          {attState === "uploading" ? (
                                            <p className="a2a-small" role="status">
                                              {t("file.uploading", { name: child.label })}
                                            </p>
                                          ) : attState === "checking" ? (
                                            <p className="a2a-small" role="status">
                                              {t("file.checking")}
                                            </p>
                                          ) : null}
                                          {attErr ? (
                                            <div className="a2a-field-error" role="alert">
                                              <span>{attErr}</span>
                                              {currentAtt ? (
                                                <span className="a2a-small">
                                                  {t("editor.previousKept", { name: currentAtt.fileName })}
                                                </span>
                                              ) : null}
                                            </div>
                                          ) : null}
                                          <div className="a2a-row">
                                            <label className="a2a-btn a2a-btn-secondary a2a-btn-sm a2a-file-input-wrap">
                                              <span>
                                                {currentAtt ? t("editor.replaceFile") : t("action.chooseFile")}
                                              </span>
                                              <input
                                                ref={(el) => {
                                                  fileInputRefs.current[attKey] = el;
                                                }}
                                                type="file"
                                                data-testid={`upload-${field.key}-${itemIdx}-${child.key}`}
                                                className="a2a-file-input"
                                                accept={acceptAttr}
                                                aria-label={`${child.label}: ${t("action.chooseFile")}`}
                                                onChange={(e) => {
                                                  const f = e.target.files?.[0];
                                                  if (!f) return;
                                                  void handleFileUpload(attKey, {
                                                    name: f.name,
                                                    size: f.size,
                                                    type: f.type || "application/pdf",
                                                    rawFile: f,
                                                  });
                                                  e.target.value = "";
                                                }}
                                              />
                                            </label>
                                          </div>
                                        </div>
                                      );
                                    })() : child.type === "select" && child.options ? (
                                      <select
                                        id={inputId}
                                        data-testid={inputId}
                                        className="a2a-select"
                                        value={childVal === null || childVal === undefined ? "" : String(childVal)}
                                        aria-invalid={childBlocking || undefined}
                                        aria-describedby={childDescribedBy || undefined}
                                        onChange={(e) => handleGroupChildChange(field.key, itemIdx, child.key, e.target.value)}
                                      >
                                        <option value="">{t("common.none")}</option>
                                        {child.options.map((opt) => (
                                          <option key={opt.value} value={opt.value}>
                                            {opt.label}
                                          </option>
                                        ))}
                                      </select>
                                    ) : child.type === "boolean" ? (
                                      <input
                                        id={inputId}
                                        data-testid={inputId}
                                        type="checkbox"
                                        checked={Boolean(childVal)}
                                        aria-invalid={childBlocking || undefined}
                                        aria-describedby={childDescribedBy || undefined}
                                        onChange={(e) => handleGroupChildChange(field.key, itemIdx, child.key, e.target.checked)}
                                        style={{ width: "22px", height: "22px" }}
                                      />
                                    ) : child.type === "textarea" ? (
                                      <textarea
                                        id={inputId}
                                        data-testid={inputId}
                                        className="a2a-textarea"
                                        rows={3}
                                        value={childVal === null || childVal === undefined ? "" : String(childVal)}
                                        aria-invalid={childBlocking || undefined}
                                        aria-describedby={childDescribedBy || undefined}
                                        onChange={(e) => handleGroupChildChange(field.key, itemIdx, child.key, e.target.value)}
                                      />
                                    ) : (
                                      <input
                                        id={inputId}
                                        data-testid={inputId}
                                        type={child.type === "date" ? "date" : child.type === "number" ? "number" : "text"}
                                        className={child.type === "date" ? "a2a-input a2a-mono" : "a2a-input"}
                                        value={childVal === null || childVal === undefined ? "" : String(childVal)}
                                        aria-invalid={childBlocking || undefined}
                                        aria-describedby={childDescribedBy || undefined}
                                        onChange={(e) => handleGroupChildChange(field.key, itemIdx, child.key, e.target.value)}
                                      />
                                    )}

                                    {childIssues.length > 0 ? (
                                      <div
                                        id={childErrId}
                                        className={childBlocking ? "a2a-field-error" : "a2a-field-warning"}
                                      >
                                        {childIssues.map((iss, idx) => (
                                          <span key={idx}>{iss.message}</span>
                                        ))}
                                      </div>
                                    ) : null}
                                  </div>
                                );
                              })}
                            </div>
                          ))
                        )}
                      </div>

                      <div className="a2a-row" style={{ marginTop: "8px" }}>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          data-testid={`group-${field.key}-add`}
                          disabled={!canAdd}
                          onClick={() => handleGroupAdd(field)}
                        >
                          {t("group.addItem")}
                        </Button>
                      </div>
                    </fieldset>
                  );
                }

                return (
                  <div key={field.key} className="a2a-field">
                    <label className="a2a-label" htmlFor={`field-${field.key}`}>
                      <span>{field.label}</span>
                      <span className="a2a-small">
                        ({field.required ? t("common.required") : t("common.optional")})
                      </span>
                      {field.webOnly ? (
                        <span className="a2a-badge a2a-badge-info">{t("field.webOnly")}</span>
                      ) : null}
                    </label>

                    {field.help ? (
                      <p id={helpId} className="a2a-help">
                        {field.help}
                      </p>
                    ) : null}

                    {field.type === "select" && field.options ? (
                      <select
                        id={`field-${field.key}`}
                        data-testid={`field-${field.key}`}
                        className="a2a-select"
                        value={val === null || val === undefined ? "" : String(val)}
                        aria-invalid={hasBlocking || undefined}
                        aria-describedby={describedBy || undefined}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") e.preventDefault();
                        }}
                        onChange={(e) => handleFieldChange(field.key, e.target.value)}
                      >
                        <option value="">{t("common.none")}</option>
                        {field.options.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    ) : field.type === "boolean" ? (
                      <input
                        id={`field-${field.key}`}
                        data-testid={`field-${field.key}`}
                        type="checkbox"
                        checked={Boolean(val)}
                        aria-invalid={hasBlocking || undefined}
                        aria-describedby={describedBy || undefined}
                        onChange={(e) => handleFieldChange(field.key, e.target.checked)}
                        style={{ width: "22px", height: "22px" }}
                      />
                    ) : field.type === "textarea" ? (
                      <textarea
                        id={`field-${field.key}`}
                        data-testid={`field-${field.key}`}
                        className="a2a-textarea"
                        rows={5}
                        value={val === null || val === undefined ? "" : String(val)}
                        aria-invalid={hasBlocking || undefined}
                        aria-describedby={describedBy || undefined}
                        onChange={(e) => handleFieldChange(field.key, e.target.value)}
                      />
                    ) : (
                      <input
                        id={`field-${field.key}`}
                        data-testid={`field-${field.key}`}
                        type={field.type === "date" ? "date" : field.type === "number" ? "number" : "text"}
                        className={
                          field.key === "leaseNo" || field.type === "date"
                            ? "a2a-input a2a-mono"
                            : "a2a-input"
                        }
                        value={val === null || val === undefined ? "" : String(val)}
                        aria-invalid={hasBlocking || undefined}
                        aria-describedby={describedBy || undefined}
                        onChange={(e) => handleFieldChange(field.key, e.target.value)}
                      />
                    )}

                    {fieldIssues.length > 0 ? (
                      <div
                        id={errId}
                        className={hasBlocking ? "a2a-field-error" : "a2a-field-warning"}
                      >
                        {fieldIssues.map((iss, idx) => (
                          <span key={idx}>{iss.message}</span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </form>
          </Card>

          <Card title={t("editor.attachmentsTitle")}>
            <div className="a2a-stack">
              {attachmentFields.map((field) => {
                const current = attByKey.get(field.key);
                const state = uploadStatus[field.key] ?? "idle";
                const errMsg = uploadErrors[field.key];
                const failedFile = lastFailedFiles[field.key];
                const fieldIssues = issuesByField.get(field.key) ?? [];
                const hasBlocking = fieldIssues.some((i) => i.severity === "BLOCKING");
                const formats = (field.acceptedMediaTypes ?? [])
                  .map((m) => m.split("/")[1]?.toUpperCase() ?? m)
                  .join(" / ");
                const acceptAttr = (field.acceptedMediaTypes ?? []).join(",");

                return (
                  <div
                    key={field.key}
                    id={`field-${field.key}`}
                    tabIndex={-1}
                    className="a2a-attachment-box"
                    data-invalid={hasBlocking || Boolean(errMsg) || undefined}
                  >
                    <div className="a2a-row-between">
                      <div className="a2a-stack" style={{ gap: "4px" }}>
                        <div className="a2a-row">
                          <strong>{field.label}</strong>
                          <span className="a2a-small">
                            ({field.required ? t("common.required") : t("common.optional")})
                          </span>
                          {field.webOnly ? (
                            <span className="a2a-badge a2a-badge-info">{t("field.webOnly")}</span>
                          ) : null}
                        </div>
                        {field.help ? <p className="a2a-help">{field.help}</p> : null}
                        {field.maxBytes ? (
                          <p className="a2a-small">
                            {t("editor.acceptedFormats", {
                              formats,
                              limit: formatBytes(field.maxBytes),
                            })}
                          </p>
                        ) : null}
                      </div>
                    </div>

                    {current ? (
                      <div className="a2a-row-between">
                        <div className="a2a-stack" style={{ gap: "2px" }}>
                          <span className="a2a-mono" style={{ fontWeight: 600 }}>
                            {t("editor.currentFile", { name: current.fileName })}
                          </span>
                          {current.detectedNumber ? (
                            <span className="a2a-small a2a-mono">
                              {t("editor.detectedNumber", { number: current.detectedNumber })}
                            </span>
                          ) : null}
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={(e) => {
                            setPreviewReturnEl(e.currentTarget);
                            setPreviewAtt(current);
                          }}
                        >
                          {t("action.openFile")}
                        </Button>
                      </div>
                    ) : (
                      <p className="a2a-small">{t("editor.noAttachment")}</p>
                    )}

                    {state === "uploading" ? (
                      <p className="a2a-small" role="status">
                        {t("file.uploading", { name: field.label })}
                      </p>
                    ) : state === "checking" ? (
                      <p className="a2a-small" role="status">
                        {t("file.checking")}
                      </p>
                    ) : null}

                    {errMsg ? (
                      <div className="a2a-field-error" role="alert">
                        <span>{errMsg}</span>
                        {current ? (
                          <span className="a2a-small">
                            {t("editor.previousKept", { name: current.fileName })}
                          </span>
                        ) : null}
                      </div>
                    ) : null}

                    {fieldIssues.length > 0 ? (
                      <div className={hasBlocking ? "a2a-field-error" : "a2a-field-warning"}>
                        {fieldIssues.map((iss, idx) => (
                          <span key={idx}>{iss.message}</span>
                        ))}
                      </div>
                    ) : null}

                    <div className="a2a-row">
                      <label className="a2a-btn a2a-btn-secondary a2a-btn-sm a2a-file-input-wrap">
                        <span>
                          {current
                            ? field.key === "signedProof"
                              ? t("action.replaceProof")
                              : t("editor.replaceFile")
                            : t("action.chooseFile")}
                        </span>
                        <input
                          ref={(el) => {
                            fileInputRefs.current[field.key] = el;
                          }}
                          type="file"
                          data-testid={`upload-${field.key}`}
                          className="a2a-file-input"
                          accept={acceptAttr}
                          aria-label={`${field.label}: ${t("action.chooseFile")}`}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (!f) return;
                            void handleFileUpload(field.key, {
                              name: f.name,
                              size: f.size,
                              type: f.type || "application/pdf",
                              rawFile: f,
                            });
                            e.target.value = "";
                          }}
                        />
                      </label>

                      {errMsg && failedFile ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void handleFileUpload(field.key, failedFile)}
                        >
                          {t("action.retry")}
                        </Button>
                      ) : null}

                      {field.key === manualReviewKey && missingProof && manifest.allowManualReview ? (
                        caseData.manualReviewReason === "alternativeUnavailable" ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void onSetManualReview(null)}
                          >
                            {t("editor.cancelManualReview")}
                          </Button>
                        ) : (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void onSetManualReview("alternativeUnavailable")}
                          >
                            {t("action.manualReview")}
                          </Button>
                        )
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>

          <div className="a2a-row">
            <Button
              variant="secondary"
              onClick={() => void handleSave()}
              loading={saveState === "saving"}
            >
              {t("action.save")}
            </Button>
            <Button
              variant="secondary"
              data-testid="save-draft"
              onClick={() => void handleSave()}
              disabled={saveState === "saving"}
            >
              {t("action.saveDraft") || "Save Draft"}
            </Button>
            <Button
              data-testid="precheck"
              variant={precheckIsCurrent ? "secondary" : "primary"}
              onClick={() => void handlePrecheck()}
              loading={busyAction}
              disabled={uploadsInFlight > 0}
            >
              {t("action.precheck")}
            </Button>
            {precheckIsCurrent && precheck ? (
              <Button
                data-testid="request-confirmation"
                variant="primary"
                loading={busyAction}
                onClick={async () => {
                  setBusyAction(true);
                  try {
                    await onRequestConfirmation(precheck.precheckId);
                  } catch (err) {
                    setErrorBanner(err instanceof Error ? err.message : t("error.unknownResult"));
                  } finally {
                    setBusyAction(false);
                  }
                }}
              >
                {t("action.requestConfirmation")}
              </Button>
            ) : null}
          </div>
        </div>

        {/* Right evidence & verification sidebar (>=320px on desktop, below form on mobile) */}
        <aside className="a2a-stack" aria-label={t("editor.evidenceTitle")}>
          <Card title={t("editor.evidenceTitle")} muted>
            <p className="a2a-small">
              {t("entry.recipient", { name: manifest.recipient })}
            </p>
            <p className="a2a-small">{t("entry.storage")}</p>
            <hr className="a2a-divider" />
            {caseData.attachments.length === 0 ? (
              <p className="a2a-small">{t("editor.noAttachment")}</p>
            ) : (
              <div className="a2a-stack">
                {caseData.attachments.map((att) => (
                  <div key={att.attachmentId} className="a2a-stack" style={{ gap: "4px" }}>
                    <strong>{fieldLabelMap.get(att.key) ?? att.key}</strong>
                    <span className="a2a-mono a2a-small">{att.fileName}</span>
                    {att.detectedNumber ? (
                      <span className="a2a-small a2a-mono">
                        {t("editor.detectedNumber", { number: att.detectedNumber })}
                      </span>
                    ) : null}
                    <div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={(e) => {
                          setPreviewReturnEl(e.currentTarget);
                          setPreviewAtt(att);
                        }}
                      >
                        {t("action.openFile")}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </aside>
      </div>

      {/* Attachment full preview modal */}
      <AttachmentPreviewModal
        attachment={previewAtt}
        onClose={() => setPreviewAtt(null)}
        returnFocusTo={previewReturnEl}
      />

      {/* Universal AI Paste Import Modal (AF-007 & AF-008) */}
      <Modal
        open={pasteOpen}
        title={t("paste.title")}
        onClose={() => setPasteOpen(false)}
        footer={
          <>
            {pasteResult && pasteResult.valid && pasteResult.candidates.length > 0 ? (
              <Button variant="primary" onClick={() => void handleApplyPaste()} loading={busyAction}>
                {t("action.apply")}
              </Button>
            ) : null}
            <Button variant="secondary" onClick={() => setPasteOpen(false)}>
              {t("action.cancel")}
            </Button>
          </>
        }
      >
        <p className="a2a-small">{t("paste.copyHint")}</p>
        <div className="a2a-row-between">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              if (typeof navigator !== "undefined" && navigator.clipboard) {
                void navigator.clipboard.writeText(pastePromptTemplate).catch(() => {});
              }
              setCopiedPrompt(true);
              setTimeout(() => setCopiedPrompt(false), 1800);
            }}
          >
            {copiedPrompt ? t("common.copied") : t("action.copyRequest")}
          </Button>
        </div>
        <pre
          className="a2a-mono a2a-small"
          style={{
            background: "var(--canvas)",
            padding: "12px",
            borderRadius: "var(--radius)",
            margin: 0,
            overflowX: "auto",
          }}
        >
          {pastePromptTemplate}
        </pre>

        <div className="a2a-field">
          <label className="a2a-label" htmlFor="paste-json-input">
            {t("paste.inputLabel")}
          </label>
          <textarea
            id="paste-json-input"
            className="a2a-textarea a2a-mono"
            rows={5}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
          />
        </div>

        <div>
          <Button variant="secondary" size="sm" onClick={handleParsePaste}>
            {t("paste.parseAction")}
          </Button>
        </div>

        {pasteResult ? (
          !pasteResult.valid ? (
            <AlertBanner
              tone="danger"
              role="alert"
              title={t(pasteResult.errorKey ?? "paste.invalid")}
            />
          ) : (
            <div className="a2a-stack">
              {pasteResult.candidates.length > 0 ? (
                <>
                  <p className="a2a-small">{t("paste.preview")}</p>
                  <DiffTable
                    selectable
                    fieldHeader={t("paste.colField")}
                    currentHeader={t("paste.colCurrent")}
                    incomingHeader={t("paste.colIncoming")}
                    selectHeader={t("paste.colSelect")}
                    rows={pasteResult.candidates}
                    onToggleRow={(key, selected) => {
                      setPasteResult((prev) =>
                        prev
                          ? {
                              ...prev,
                              candidates: prev.candidates.map((c) =>
                                c.key === key ? { ...c, selected } : c
                              ),
                            }
                          : prev
                      );
                    }}
                  />
                </>
              ) : (
                <p className="a2a-small">{t("paste.noChanges")}</p>
              )}

              {pasteResult.rejected.length > 0 ? (
                <AlertBanner tone="attention" title={t("paste.rejectedTitle")}>
                  <ul className="a2a-issue-list">
                    {pasteResult.rejected.map((rej, idx) => (
                      <li key={`${rej.key}-${idx}`} className="a2a-small">
                        <strong className="a2a-mono">{rej.key}</strong>:{" "}
                        <span className="a2a-mono">{rej.rawValue}</span> — {t(rej.reasonKey)}
                      </li>
                    ))}
                  </ul>
                </AlertBanner>
              ) : null}
            </div>
          )
        ) : null}
      </Modal>

      {/* AI Assistant Authorization Scope Modal (AF-055) */}
      <Modal
        open={grantModalOpen}
        title={t("grant.title")}
        onClose={() => setGrantModalOpen(false)}
        footer={
          <Button variant="primary" onClick={() => setGrantModalOpen(false)}>
            {t("common.close")}
          </Button>
        }
      >
        <p className="a2a-small">{t("grant.webOnlyExcluded")}</p>
        {grants.filter((g) => !g.revoked).length === 0 ? (
          <p className="a2a-small">{t("grant.empty")}</p>
        ) : (
          grants
            .filter((g) => !g.revoked)
            .map((g) => {
              const perms = grantPermissions(g);
              return (
              <Card key={g.grantId} title={g.agentName} muted>
                <p className="a2a-small">{t("grant.summary", { name: g.agentName })}</p>
                <dl className="a2a-dl" data-can-edit={String(perms.canEditFields)} data-can-upload={String(perms.canUploadAttachments)}>
                  <dt className="a2a-dt">
                    {t(perms.canEditFields ? "grant.scopeFields" : "grant.scopeFieldsRead")}
                  </dt>
                  <dd className="a2a-dd">
                    {(g.allowedFields ?? []).map((k) => fieldLabelMap.get(k) ?? k).join(" · ")}
                  </dd>
                  <dt className="a2a-dt">
                    {t(perms.canUploadAttachments ? "grant.scopeAttachments" : "grant.scopeAttachmentsRead")}
                  </dt>
                  <dd className="a2a-dd">
                    {(g.allowedAttachments ?? []).map((k) => fieldLabelMap.get(k) ?? k).join(" · ")}
                    {!perms.canUploadAttachments ? (
                      <span className="a2a-small"> ({t("grant.uploadNotAllowed")})</span>
                    ) : null}
                  </dd>
                </dl>
                <p className="a2a-small a2a-tabular">
                  {t("grant.expiresAt", { time: formatDateTime(g.expiresAt) })}
                </p>
              </Card>
              );
            })
        )}
      </Modal>
    </div>
  );
}
