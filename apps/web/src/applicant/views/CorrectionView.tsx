import React, { useMemo, useRef, useState } from "react";
import { localizeCorrectionReason } from "../../../../../packages/forms/src/correction-reason.ts";
import { useI18n } from "../../i18n";
import { FieldLabel } from "../FieldControl";
import {
  AlertBanner,
  AttachmentPreviewModal,
  Button,
  Card,
  ChoiceGroup,
  IssueSummary,
  ReceiptCard,
  StatusBadge,
  type UiAttachmentPreview,
  type UiIssue,
} from "../../ui";
import { ApplicantApiError, type Case, type Field, type FieldsMap, type GroupItemValue, type Manifest, type Precheck, type ScalarFieldValue, type UploadFileInput } from "../types";
import { parseScopedCorrectionKey, type CorrectionScope } from "../../../../../packages/forms/src/correction-scope.ts";
import { displayFieldValue, isRelocationForm } from "../form-kind";

export interface CorrectionViewProps {
  manifest: Manifest;
  caseData: Case;
  precheck: Precheck | null;
  onPatchAllowedFields: (fields: FieldsMap) => Promise<void>;
  onUploadAllowedAttachment: (key: string, file: UploadFileInput) => Promise<void>;
  onRunPrecheck: () => Promise<Precheck>;
  onRequestConfirmation: (precheckId: string) => Promise<void>;
  onBack: () => void;
  onAnnounce: (msg: string) => void;
}

/**
 * Single-item / targeted correction view (AF-026 & AF-028):
 * - Specified correction keys are shown first and editable.
 * - All other fields and original attachments are collapsed & read-only.
 * - Historical receipts remain preserved and visible.
 */
export function CorrectionView({
  manifest,
  caseData,
  precheck,
  onPatchAllowedFields,
  onUploadAllowedAttachment,
  onRunPrecheck,
  onRequestConfirmation,
  onBack,
  onAnnounce,
}: CorrectionViewProps): React.ReactElement {
  const { t, formatBytes, locale } = useI18n();
  const correction = caseData.correction;
  const allowedKeys = useMemo(() => new Set(correction?.keys ?? []), [correction]);
  // Repeated groups (slice 4): corrections may target one item (groupKey[index]) or one child
  // field of one item (groupKey[index].childKey).
  const scopes = useMemo(
    () => (correction?.keys ?? []).map((k) => parseScopedCorrectionKey(k)).filter((x): x is CorrectionScope => x !== null),
    [correction],
  );
  const scopedGroups = useMemo(() => new Set(scopes.map((x) => x.groupKey)), [scopes]);

  const [groupValues, setGroupValues] = useState<Record<string, GroupItemValue[]>>(() => {
    const init: Record<string, GroupItemValue[]> = {};
    for (const f of manifest.fields) {
      if (f.type !== "group") continue;
      const raw = caseData.fields[f.key];
      init[f.key] = Array.isArray(raw) ? raw.map((item) => ({ ...item })) : [];
    }
    return init;
  });

  const changeGroupChild = (groupKey: string, index: number, childKey: string, value: ScalarFieldValue) => {
    setGroupValues((prev) => {
      const items = prev[groupKey] ?? [];
      return { ...prev, [groupKey]: items.map((item, i) => (i === index ? { ...item, [childKey]: value } : item)) };
    });
  };
  const addGroupItem = (field: Field) => {
    setGroupValues((prev) => {
      const items = prev[field.key] ?? [];
      if (field.maxItems !== undefined && items.length >= field.maxItems) return prev;
      return { ...prev, [field.key]: [...items, {}] };
    });
  };
  const removeGroupItem = (field: Field, index: number) => {
    setGroupValues((prev) => {
      const items = prev[field.key] ?? [];
      const minItems = field.minItems ?? (field.required ? 1 : 0);
      if (items.length <= minItems) return prev;
      return { ...prev, [field.key]: items.filter((_, i) => i !== index) };
    });
  };

  const [editableValues, setEditableValues] = useState<FieldsMap>(() => {
    const init: FieldsMap = {};
    for (const k of allowedKeys) {
      if (caseData.fields[k] !== undefined) init[k] = caseData.fields[k];
    }
    return init;
  });

  const [previousFileNames, setPreviousFileNames] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const att of caseData.attachments) {
      map[att.key] = att.fileName;
    }
    return map;
  });

  const [uploadErrors, setUploadErrors] = useState<Record<string, string>>({});
  const [showLocked, setShowLocked] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [previewAtt, setPreviewAtt] = useState<UiAttachmentPreview | null>(null);
  const [previewReturnEl, setPreviewReturnEl] = useState<HTMLElement | null>(null);
  const summaryRef = useRef<HTMLDivElement>(null);

  const fieldLabelMap = useMemo(
    () => new Map(manifest.fields.map((f) => [f.key, f.label])),
    [manifest.fields]
  );

  const editableFields = useMemo(
    () => manifest.fields.filter((f) => allowedKeys.has(f.key) || (f.type === "group" && scopedGroups.has(f.key))),
    [manifest.fields, allowedKeys, scopedGroups]
  );

  const lockedFields = useMemo(
    () => manifest.fields.filter((f) => !(allowedKeys.has(f.key) || (f.type === "group" && scopedGroups.has(f.key)))),
    [manifest.fields, allowedKeys, scopedGroups]
  );

  const attByKey = useMemo(
    () => new Map(caseData.attachments.map((a) => [a.key, a])),
    [caseData.attachments]
  );

  const resolveIssueLabel = useMemo(() => {
    const groupMap = new Map(manifest.fields.filter((f) => f.type === "group").map((f) => [f.key, f]));
    return (key: string): string => {
      const scope = parseScopedCorrectionKey(key);
      if (scope) {
        const g = groupMap.get(scope.groupKey);
        const gLabel = g?.label ?? scope.groupKey;
        const itemLabel = `${gLabel} · ${t("group.itemTitle", { index: scope.index! + 1 })}`;
        if (scope.childKey === undefined) return itemLabel;
        return `${itemLabel} · ${g?.fields?.find((c) => c.key === scope.childKey)?.label ?? scope.childKey}`;
      }
      return fieldLabelMap.get(key) ?? key;
    };
  }, [manifest.fields, fieldLabelMap, t]);

  const uiIssues: UiIssue[] = useMemo(() => {
    if (!precheck) return [];
    return precheck.issues.map((iss) => ({
      ...iss,
      fieldLabel: iss.key ? resolveIssueLabel(iss.key) : undefined,
    }));
  }, [precheck, resolveIssueLabel]);

  const renderChoice = (
    field: Field,
    id: string,
    path: string,
    value: unknown,
    onChange: (next: string) => void,
  ) => {
    const issues = uiIssues.filter((issue) => issue.key === path);
    const description = [field.help && `${id}-help`, issues.length > 0 && `${id}-err`]
      .filter(Boolean)
      .join(" ");
    const blocking = issues.some((issue) => issue.severity === "BLOCKING");
    return (
      <>
        {field.help && <p id={`${id}-help`} className="a2a-help">{field.help}</p>}
        <ChoiceGroup
          id={id}
          data-testid={id}
          label={resolveIssueLabel(path)}
          options={field.options ?? []}
          value={String(value ?? "")}
          clearLabel={t("action.clearSelection")}
          aria-required={field.required}
          aria-invalid={blocking || undefined}
          aria-describedby={description || undefined}
          onChange={onChange}
        />
        {issues.length > 0 && (
          <div id={`${id}-err`} className={blocking ? "a2a-field-error" : "a2a-field-warning"}>
            {issues.map((issue, i) => <span key={i}>{issue.message}</span>)}
          </div>
        )}
      </>
    );
  };

  const precheckCurrent = Boolean(precheck && precheck.version === caseData.version && precheck.passed);

  const handleUpload = async (key: string, input: UploadFileInput) => {
    setUploadErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    const current = attByKey.get(key);
    if (current && !previousFileNames[key]) {
      setPreviousFileNames((prev) => ({ ...prev, [key]: current.fileName }));
    }
    try {
      await onUploadAllowedAttachment(key, input);
      onAnnounce(t("a11y.uploaded", { name: input.name }));
    } catch (err) {
      setUploadErrors((prev) => ({
        ...prev,
        [key]:
          err instanceof ApplicantApiError && err.code === "FILE_STORAGE_UNAVAILABLE"
            ? t("file.storageUnavailable")
            : err instanceof Error
              ? err.message
              : t("error.unknownResult"),
      }));
    }
  };

  const handlePrecheck = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const editableNonAttachments = editableFields.filter((f) => f.type !== "attachment");
      if (editableNonAttachments.length > 0) {
        const patch: FieldsMap = {};
        for (const f of editableNonAttachments) {
          if (f.type === "group") {
            const whole = allowedKeys.has(f.key);
            const own = scopes.filter((x) => x.groupKey === f.key);
            const attChildKeys = new Set((f.fields ?? []).filter((c) => c.type === "attachment").map((c) => c.key));
            const onlyAttachments = !whole && own.length > 0 && own.every((x) => x.childKey !== undefined && attChildKeys.has(x.childKey));
            if (onlyAttachments) continue;
            patch[f.key] = groupValues[f.key] ?? [];
            continue;
          }
          patch[f.key] = editableValues[f.key] ?? null;
        }
        if (Object.keys(patch).length > 0) {
          await onPatchAllowedFields(patch);
        }
      }
      const res = await onRunPrecheck();
      if (!res.passed) {
        setTimeout(() => summaryRef.current?.focus(), 0);
      } else {
        onAnnounce(t("precheck.passed"));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t("error.unknownResult"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="a2a-stack-lg">
      <div className="a2a-row-between">
        <div className="a2a-row">
          <StatusBadge status={caseData.status} />
          <span className="a2a-mono" style={{ fontWeight: 600 }}>
            {t("case.identifier", { caseId: caseData.caseId })}
          </span>
        </div>
        <Button variant="ghost" size="sm" onClick={onBack}>
          {t("common.back")}
        </Button>
      </div>

      <Card title={t("correction.title")}>
        {correction ? (
          <AlertBanner tone="attention" title={t("correction.reasonTitle")}>
            <p data-testid="correction-reason">{localizeCorrectionReason(correction.reason, locale)}</p>
            <p className="a2a-small">{t(isRelocationForm(manifest) ? "correction.proof" : "correction.items")}</p>
          </AlertBanner>
        ) : null}

        {errorMsg ? <AlertBanner tone="danger" role="alert" title={errorMsg} /> : null}

        <IssueSummary issues={uiIssues} summaryRef={summaryRef} />

        {precheckCurrent && precheck ? (
          <AlertBanner
            tone="success"
            role="status"
            title={t("precheck.passed")}
            actions={
              <Button
                data-testid="request-confirmation"
                variant="primary"
                loading={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onRequestConfirmation(precheck.precheckId);
                  } catch (err) {
                    setErrorMsg(err instanceof Error ? err.message : t("error.unknownResult"));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {t("action.requestConfirmation")}
              </Button>
            }
          />
        ) : null}

        {/* Specified editable correction items FIRST */}
        <div className="a2a-stack">
          {editableFields.map((field) => {
            if (field.type === "attachment") {
              const current = attByKey.get(field.key);
              const oldName = previousFileNames[field.key];
              const isReplaced = Boolean(current && oldName && oldName !== current.fileName);
              const formats = (field.acceptedMediaTypes ?? [])
                .map((m) => m.split("/")[1]?.toUpperCase() ?? m)
                .join(" / ");

              return (
                <div
                  key={field.key}
                  id={`field-${field.key}`}
                  className="a2a-attachment-box"
                  data-invalid={Boolean(uploadErrors[field.key]) || undefined}
                >
                  <strong>{field.label}</strong>
                  {field.help ? <p className="a2a-help">{field.help}</p> : null}
                  {field.maxBytes ? (
                    <p className="a2a-small">
                      {t("editor.acceptedFormats", {
                        formats,
                        limit: formatBytes(field.maxBytes),
                      })}
                    </p>
                  ) : null}

                  {isReplaced && current ? (
                    <p className="a2a-mono a2a-small" style={{ color: "var(--success)", fontWeight: 600 }}>
                      {t("confirm.diffReplaced", {
                        oldName,
                        newName: current.fileName,
                      })}
                    </p>
                  ) : current ? (
                    <p className="a2a-mono a2a-small">
                      {t("editor.currentFile", { name: current.fileName })}
                    </p>
                  ) : null}

                  {uploadErrors[field.key] ? (
                    <p className="a2a-field-error" role="alert">
                      {uploadErrors[field.key]}
                    </p>
                  ) : null}

                  <div className="a2a-row">
                    <label className="a2a-btn a2a-btn-primary a2a-btn-sm a2a-file-input-wrap">
                      <span>
                        {field.key === "signedProof"
                          ? t("action.replaceProof")
                          : t("editor.replaceFile")}
                      </span>
                      <input
                        type="file" data-testid={`upload-${field.key}`}
                        className="a2a-file-input"
                        accept={(field.acceptedMediaTypes ?? []).join(",")}
                        aria-label={`${field.label}: ${t("action.replaceProof")}`}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (!f) return;
                          void handleUpload(field.key, {
                          name: f.name,
                          size: f.size,
                          type: f.type || "application/pdf",
                          rawFile: f,
                        });
                          e.target.value = "";
                        }}
                      />
                    </label>
                    {current ? (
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
                    ) : null}
                  </div>
                </div>
              );
            }

            if (field.type === "group") {
              const items = groupValues[field.key] ?? [];
              const whole = allowedKeys.has(field.key);
              const own = scopes.filter((x) => x.groupKey === field.key);
              const minItems = field.minItems ?? (field.required ? 1 : 0);
              const maxItems = field.maxItems;
              const itemEditable = (i: number) => whole || own.some((x) => x.index === i && x.childKey === undefined);
              const childEditable = (i: number, ck: string) => itemEditable(i) || own.some((x) => x.index === i && x.childKey === ck);
              const scopeNote = whole
                ? t("correction.scopeWholeGroup")
                : own
                    .map((x) =>
                      x.childKey === undefined
                        ? t("correction.scopeItem", { index: x.index! + 1 })
                        : t("correction.scopeChild", {
                            index: x.index! + 1,
                            child: (field.fields ?? []).find((c) => c.key === x.childKey)?.label ?? x.childKey,
                          }),
                    )
                    .join("; ");
              return (
                <fieldset
                  key={field.key}
                  id={`field-${field.key}`}
                  data-testid={`correction-group-${field.key}`}
                  data-scope={whole ? "group" : "partial"}
                  className="a2a-field a2a-group-fieldset"
                  tabIndex={-1}
                >
                  <legend className="a2a-label">{field.label}</legend>
                  <p className="a2a-help" data-testid={`correction-group-${field.key}-scope`}>{scopeNote}</p>
                  <div className="a2a-group-list">
                    {items.map((item, itemIdx) => {
                      const itemLocked = !whole && !own.some((x) => x.index === itemIdx);
                      return (
                        <div
                          key={itemIdx}
                          className="a2a-group-item"
                          data-testid={`group-${field.key}-item-${itemIdx}`}
                          data-locked={itemLocked || undefined}
                        >
                          <div className="a2a-group-item-header">
                            <strong>{t("group.itemTitle", { index: itemIdx + 1 })}</strong>
                            {itemLocked ? <span className="a2a-small">({t("common.readOnly")})</span> : null}
                            {whole ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                data-testid={`group-${field.key}-remove-${itemIdx}`}
                                disabled={items.length <= minItems}
                                onClick={() => removeGroupItem(field, itemIdx)}
                              >
                                {t("group.removeItem")}
                              </Button>
                            ) : null}
                          </div>
                          {(field.fields ?? []).map((child) => {
                            const inputId = `field-${field.key}-${itemIdx}-${child.key}`;
                            const childVal = item[child.key];
                            const attKey = `${field.key}[${itemIdx}].${child.key}`;
                            if (!childEditable(itemIdx, child.key)) {
                              const roAtt = child.type === "attachment" ? attByKey.get(attKey) : undefined;
                              return (
                                <div key={child.key} className="a2a-field">
                                  <span className="a2a-label">{child.label} ({t("common.readOnly")})</span>
                                  <p
                                    className={child.type === "textarea" ? "a2a-dd a2a-prewrap" : "a2a-dd"}
                                    data-testid={`correction-ro-${field.key}-${itemIdx}-${child.key}`}
                                  >
                                    {child.type === "attachment"
                                      ? (roAtt ? roAtt.fileName : t("common.none"))
                                      : displayFieldValue(child, childVal, t)}
                                  </p>
                                </div>
                              );
                            }
                            if (child.type === "attachment") {
                              const currentAtt = attByKey.get(attKey);
                              const oldName = previousFileNames[attKey];
                              const isReplaced = Boolean(currentAtt && oldName && oldName !== currentAtt.fileName);
                              const acceptAttr = (child.acceptedMediaTypes ?? []).join(",");
                              return (
                                <div key={child.key} className="a2a-field" data-testid={inputId}>
                                  <label className="a2a-label" htmlFor={`${inputId}-file`}>
                                    <span>{child.label}</span>
                                  </label>
                                  {currentAtt ? (
                                    <p className="a2a-small">
                                      {isReplaced
                                        ? t("correction.newVersion", { name: currentAtt.fileName })
                                        : t("file.uploaded", {
                                            name: currentAtt.fileName,
                                            size: formatBytes(currentAtt.sizeBytes ?? 0),
                                          })}
                                    </p>
                                  ) : (
                                    <p className="a2a-small">{t("common.none")}</p>
                                  )}
                                  <input
                                    id={`${inputId}-file`}
                                    data-testid={`${inputId}-file`}
                                    type="file"
                                    accept={acceptAttr || undefined}
                                    onChange={(e) => {
                                      const f = e.target.files?.[0];
                                      if (!f) return;
                                      void handleUpload(attKey, {
                                        name: f.name,
                                        size: f.size,
                                        type: f.type || "application/pdf",
                                        rawFile: f,
                                      });
                                      e.target.value = "";
                                    }}
                                  />
                                  {uploadErrors[attKey] ? (
                                    <p className="a2a-error" role="alert">{uploadErrors[attKey]}</p>
                                  ) : null}
                                </div>
                              );
                            }
                            return (
                              <div key={child.key} className="a2a-field">
                                <FieldLabel htmlFor={child.type === "select" && child.options ? undefined : inputId}>
                                  <span>{child.label}</span>
                                </FieldLabel>
                                {child.type === "select" && child.options ? (
                                  renderChoice(child, inputId, attKey, childVal, (value) =>
                                    changeGroupChild(field.key, itemIdx, child.key, value),
                                  )
                                ) : child.type === "boolean" ? (
                                  <input
                                    id={inputId}
                                    data-testid={inputId}
                                    type="checkbox"
                                    checked={childVal === true || childVal === "true"}
                                    onChange={(e) => changeGroupChild(field.key, itemIdx, child.key, e.target.checked)}
                                    style={{ width: "22px", height: "22px" }}
                                  />
                                ) : child.type === "textarea" ? (
                                  <textarea
                                    id={inputId}
                                    data-testid={inputId}
                                    className="a2a-textarea"
                                    rows={3}
                                    value={childVal === null || childVal === undefined ? "" : String(childVal)}
                                    onChange={(e) => changeGroupChild(field.key, itemIdx, child.key, e.target.value)}
                                  />
                                ) : (
                                  <input
                                    id={inputId}
                                    data-testid={inputId}
                                    type={child.type === "date" ? "date" : child.type === "number" ? "number" : "text"}
                                    className="a2a-input"
                                    value={childVal === null || childVal === undefined ? "" : String(childVal)}
                                    onChange={(e) =>
                                      changeGroupChild(
                                        field.key,
                                        itemIdx,
                                        child.key,
                                        child.type === "number" && e.target.value !== "" ? Number(e.target.value) : e.target.value,
                                      )
                                    }
                                  />
                                )}
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                  {whole ? (
                    <div className="a2a-row" style={{ marginTop: "8px" }}>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        data-testid={`group-${field.key}-add`}
                        disabled={maxItems !== undefined && items.length >= maxItems}
                        onClick={() => addGroupItem(field)}
                      >
                        {t("group.addItem")}
                      </Button>
                    </div>
                  ) : null}
                </fieldset>
              );
            }

            return (
              <div key={field.key} className="a2a-field">
                <FieldLabel htmlFor={field.type === "select" && field.options ? undefined : `cor-${field.key}`}>
                  {field.label}
                </FieldLabel>
                {field.type === "select" && field.options ? (
                  renderChoice(field, `cor-${field.key}`, field.key, editableValues[field.key], (value) =>
                    setEditableValues((prev) => ({ ...prev, [field.key]: value })),
                  )
                ) : field.type === "boolean" ? (
                  <input
                    id={`cor-${field.key}`}
                    type="checkbox"
                    checked={editableValues[field.key] === true || editableValues[field.key] === "true"}
                    onChange={(e) =>
                      setEditableValues((prev) => ({ ...prev, [field.key]: e.target.checked }))
                    }
                    style={{ width: "22px", height: "22px" }}
                  />
                ) : field.type === "textarea" ? (
                  <textarea
                    id={`cor-${field.key}`}
                    className="a2a-textarea"
                    rows={5}
                    value={
                      editableValues[field.key] === null || editableValues[field.key] === undefined
                        ? ""
                        : String(editableValues[field.key])
                    }
                    onChange={(e) =>
                      setEditableValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                    }
                  />
                ) : (
                  <input
                    id={`cor-${field.key}`}
                    type={field.type === "date" ? "date" : field.type === "number" ? "number" : "text"}
                    className="a2a-input"
                    value={
                      editableValues[field.key] === null || editableValues[field.key] === undefined
                        ? ""
                        : String(editableValues[field.key])
                    }
                    onChange={(e) =>
                      setEditableValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                    }
                  />
                )}
              </div>
            );
          })}
        </div>

        <div className="a2a-row">
          <Button variant="primary" data-testid="precheck" onClick={() => void handlePrecheck()} loading={busy}>
            {t("action.precheck")}
          </Button>
          {precheckCurrent && precheck ? (
            <Button
              variant="primary"
              loading={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onRequestConfirmation(precheck.precheckId);
                } catch (err) {
                  setErrorMsg(err instanceof Error ? err.message : t("error.unknownResult"));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {t("action.requestConfirmation")}
            </Button>
          ) : null}
        </div>
      </Card>

      {/* Other preserved fields & attachments — collapsed and read-only */}
      <Card
        title={t("correction.lockedSection")}
        muted
        actions={
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={showLocked}
            onClick={() => setShowLocked((p) => !p)}
          >
            {showLocked ? t("correction.hideLocked") : t("correction.showLocked")}
          </Button>
        }
      >
        {showLocked ? (
          <dl className="a2a-dl">
            {lockedFields.map((field) => {
              if (field.type === "attachment") {
                const att = attByKey.get(field.key);
                return (
                  <React.Fragment key={field.key}>
                    <dt className="a2a-dt">
                      {field.label} ({t("common.readOnly")})
                    </dt>
                    <dd className="a2a-dd a2a-mono">
                      {att ? att.fileName : t("common.none")}
                    </dd>
                  </React.Fragment>
                );
              }
              if (field.type === "group") {
                const raw = caseData.fields[field.key];
                const lockedItems = Array.isArray(raw) ? raw : [];
                return (
                  <React.Fragment key={field.key}>
                    <dt className="a2a-dt">
                      {field.label} ({t("common.readOnly")})
                    </dt>
                    <dd className="a2a-dd" data-testid={`correction-locked-group-${field.key}`}>
                      {lockedItems.length === 0 ? (
                        t("common.none")
                      ) : (
                        <div className="a2a-group-summary">
                          {lockedItems.map((item, idx) => (
                            <div key={idx} className="a2a-group-summary-item">
                              <div className="a2a-group-summary-title">{t("group.itemTitle", { index: idx + 1 })}</div>
                              <dl className="a2a-dl a2a-group-summary-dl">
                                {(field.fields ?? []).map((child) => (
                                  <React.Fragment key={child.key}>
                                    <dt className="a2a-dt">{child.label}</dt>
                                    <dd className={child.type === "textarea" ? "a2a-dd a2a-prewrap" : "a2a-dd"}>
                                      {displayFieldValue(child, item?.[child.key], t)}
                                    </dd>
                                  </React.Fragment>
                                ))}
                              </dl>
                            </div>
                          ))}
                        </div>
                      )}
                    </dd>
                  </React.Fragment>
                );
              }
              return (
                <React.Fragment key={field.key}>
                  <dt className="a2a-dt">
                    {field.label} ({t("common.readOnly")})
                  </dt>
                  <dd className={field.type === "textarea" ? "a2a-dd a2a-prewrap" : "a2a-dd"}>
                    {displayFieldValue(field, caseData.fields[field.key], t)}
                  </dd>
                </React.Fragment>
              );
            })}
          </dl>
        ) : (
          <p className="a2a-small">{t(isRelocationForm(manifest) ? "correction.proof" : "correction.items")}</p>
        )}
      </Card>

      {/* Preserved historical receipts */}
      {caseData.receipts.length > 0 ? (
        <Card title={t("status.receiptsTitle")}>
          <div className="a2a-stack">
            {caseData.receipts.map((rc, idx) => (
              <ReceiptCard
                key={rc.receiptId}
                receipt={rc}
                roundLabel={
                  idx === 0
                    ? t("confirm.roundInitial")
                    : t("confirm.roundCorrection", { round: idx + 1 })
                }
              />
            ))}
          </div>
        </Card>
      ) : null}

      <AttachmentPreviewModal
        attachment={previewAtt}
        onClose={() => setPreviewAtt(null)}
        returnFocusTo={previewReturnEl}
      />
    </div>
  );
}
