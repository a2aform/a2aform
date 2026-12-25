import React, { useMemo, useRef, useState } from "react";
import type {
  FormDefinitionSpec,
  FormFieldSpec,
  UnifiedValidationIssue,
} from "@a2aform/contracts";
import {
  LOCALE_NATIVE_NAMES,
  resolveLocalizedText,
  useI18n,
} from "../i18n";
import { AlertBanner, Badge, Button, Card } from "../ui";
import {
  computeCalculatedValue,
  computeVisibleFieldKeys,
  evaluateFormDefinition,
  stripHiddenFields,
  type GenericAttachmentRecord,
} from "./declarative-rules";

export interface GenericFormRendererProps {
  definition: FormDefinitionSpec;
  values: Record<string, unknown>;
  attachments?: Record<string, GenericAttachmentRecord>;
  issues?: UnifiedValidationIssue[];
  practiceOnly?: boolean;
  allowFormalSubmit?: boolean;
  hideErrorSummary?: boolean;
  statusLabel?: string;
  autoSaveTimestamp?: string | null;
  dirty?: boolean;
  onChangeValues: (nextValues: Record<string, unknown>) => void;
  onChangeAttachments?: (nextAttachments: Record<string, GenericAttachmentRecord>) => void;
  onValidate?: (issues: UnifiedValidationIssue[]) => void;
  onFormalSubmit?: (sanitizedValues: Record<string, unknown>) => void;
}

export function GenericFormRenderer({
  definition,
  values,
  attachments = {},
  issues: externalIssues,
  practiceOnly = true,
  allowFormalSubmit = false,
  hideErrorSummary = false,
  statusLabel,
  autoSaveTimestamp,
  dirty = false,
  onChangeValues,
  onChangeAttachments,
  onValidate,
  onFormalSubmit,
}: GenericFormRendererProps): React.ReactElement {
  const { locale, t, formatDateTime, formatBytes } = useI18n();
  const [stepIdx, setStepIdx] = useState(0);
  const [showAllSteps, setShowAllSteps] = useState(definition.sections.length <= 1);
  const [internalIssues, setInternalIssues] = useState<UnifiedValidationIssue[] | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<Record<string, number>>({});
  const [uploadErrors, setUploadErrors] = useState<Record<string, string>>({});
  const summaryRef = useRef<HTMLDivElement>(null);

  const visibleKeys = useMemo(
    () => computeVisibleFieldKeys(definition, values, attachments),
    [definition, values, attachments],
  );

  const fieldByKey = useMemo(
    () => new Map(definition.fields.map((f) => [f.key, f])),
    [definition.fields],
  );

  const activeIssues = externalIssues ?? internalIssues ?? [];
  const blockingIssues = useMemo(
    () => activeIssues.filter((i) => i.blocking),
    [activeIssues],
  );
  const issuesByPath = useMemo(() => {
    const map = new Map<string, UnifiedValidationIssue[]>();
    for (const iss of activeIssues) {
      const list = map.get(iss.fieldPath) ?? [];
      list.push(iss);
      map.set(iss.fieldPath, list);
    }
    return map;
  }, [activeIssues]);

  // Detect any fallback translation across title and visible field labels (TH-012)
  const fallbackMeta = useMemo(() => {
    const titleRes = resolveLocalizedText(definition.title, locale, definition.defaultLocale);
    if (titleRes.isFallback) return titleRes;
    for (const f of definition.fields) {
      const res = resolveLocalizedText(f.label, locale, definition.defaultLocale);
      if (res.isFallback) return res;
    }
    return null;
  }, [definition, locale]);

  const sections = definition.sections.length > 0
    ? definition.sections
    : [
        {
          sectionId: "default",
          title: definition.title,
          fieldKeys: definition.fields.map((f) => f.key),
        },
      ];

  const safeStepIdx = Math.min(stepIdx, sections.length - 1);
  const visibleSections = showAllSteps ? sections : [sections[safeStepIdx]!];

  const resolveFieldLabel = (fieldPath: string): string => {
    const match = /^([^[]+)\[(\d+)\]\.(.+)$/.exec(fieldPath);
    if (match) {
      const g = fieldByKey.get(match[1]!);
      const gLabel = g ? resolveLocalizedText(g.label, locale, definition.defaultLocale).text : match[1]!;
      const c = g?.children?.find((ch) => ch.key === match[3]);
      const cLabel = c ? resolveLocalizedText(c.label, locale, definition.defaultLocale).text : match[3]!;
      return `${gLabel} #${Number(match[2]) + 1} · ${cLabel}`;
    }
    const f = fieldByKey.get(fieldPath);
    return f ? resolveLocalizedText(f.label, locale, definition.defaultLocale).text : fieldPath;
  };

  const updateField = (key: string, nextVal: unknown) => {
    onChangeValues({ ...values, [key]: nextVal });
  };

  const handleGroupAdd = (field: FormFieldSpec) => {
    const list = Array.isArray(values[field.key])
      ? [...(values[field.key] as Array<Record<string, unknown>>)]
      : [];
    if (field.maxItems !== undefined && list.length >= field.maxItems) return;
    list.push({});
    updateField(field.key, list);
  };

  const handleGroupRemove = (field: FormFieldSpec, idx: number) => {
    const list = Array.isArray(values[field.key])
      ? (values[field.key] as Array<Record<string, unknown>>)
      : [];
    const min = field.minItems ?? (field.required ? 1 : 0);
    if (list.length <= min) return;
    updateField(
      field.key,
      list.filter((_, i) => i !== idx),
    );
  };

  const handleGroupChildChange = (
    groupKey: string,
    idx: number,
    childKey: string,
    val: unknown,
  ) => {
    const list = Array.isArray(values[groupKey])
      ? (values[groupKey] as Array<Record<string, unknown>>)
      : [];
    const next = list.map((row, i) => (i === idx ? { ...row, [childKey]: val } : row));
    updateField(groupKey, next);
  };

  const handleFilePick = (fieldKey: string, file: File) => {
    setUploadErrors((prev) => {
      const next = { ...prev };
      delete next[fieldKey];
      return next;
    });
    const req = definition.attachmentRequirements.find((r) => r.fieldPath === fieldKey);
    if (req && file.size > req.maxBytes) {
      setUploadErrors((prev) => ({
        ...prev,
        [fieldKey]: t("file.tooLarge", { limit: formatBytes(req.maxBytes) }),
      }));
      return;
    }
    if (req && req.acceptedMediaTypes.length > 0 && file.type && !req.acceptedMediaTypes.includes(file.type)) {
      setUploadErrors((prev) => ({
        ...prev,
        [fieldKey]: t("file.unsupported"),
      }));
      return;
    }
    setUploadProgress((prev) => ({ ...prev, [fieldKey]: 65 }));
    const nextRecord: GenericAttachmentRecord = {
      fieldPath: fieldKey,
      fileName: file.name,
      mediaType: file.type || "application/pdf",
      sizeBytes: file.size,
      uploadedAt: new Date().toISOString(),
    };
    onChangeAttachments?.({ ...attachments, [fieldKey]: nextRecord });
    setUploadProgress((prev) => ({ ...prev, [fieldKey]: 100 }));
  };

  const handleRunValidation = (): UnifiedValidationIssue[] => {
    const result = evaluateFormDefinition(definition, values, attachments, locale);
    setInternalIssues(result);
    onValidate?.(result);
    if (result.some((i) => i.blocking)) {
      setTimeout(() => summaryRef.current?.focus(), 0);
    }
    return result;
  };

  const jumpToField = (fieldPath: string) => {
    const baseKey = fieldPath.split("[")[0]?.split(".")[0] ?? fieldPath;
    const targetSectionIdx = sections.findIndex((s) => s.fieldKeys.includes(baseKey));
    if (targetSectionIdx >= 0 && !showAllSteps && targetSectionIdx !== safeStepIdx) {
      setStepIdx(targetSectionIdx);
    }
    const cleanId = `gfr-${definition.slug}-${fieldPath.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
    setTimeout(() => {
      const el = document.getElementById(cleanId);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.focus();
      }
    }, 0);
  };

  const renderFieldInput = (field: FormFieldSpec) => {
    const labelText = resolveLocalizedText(field.label, locale, definition.defaultLocale).text;
    const helpText = field.help
      ? resolveLocalizedText(field.help, locale, definition.defaultLocale).text
      : "";
    const placeholderText = field.placeholder
      ? resolveLocalizedText(field.placeholder, locale, definition.defaultLocale).text
      : "";
    const fieldId = `gfr-${definition.slug}-${field.key}`;
    const helpId = `${fieldId}-help`;
    const errId = `${fieldId}-err`;
    const fieldIssues = issuesByPath.get(field.key) ?? [];
    const hasBlocking = fieldIssues.some((i) => i.blocking);
    const describedBy = [helpText ? helpId : null, fieldIssues.length > 0 ? errId : null]
      .filter(Boolean)
      .join(" ");
    const val = values[field.key];

    if (field.type === "calculated") {
      const calcVal = computeCalculatedValue(field, values);
      return (
        <div key={field.key} className="a2a-field">
          <span className="a2a-label">
            <span>{labelText}</span>
            <Badge tone="neutral">{t("renderer.calculatedLabel")}</Badge>
          </span>
          <output id={fieldId} className="a2a-input a2a-mono" aria-live="polite">
            {calcVal || t("common.none")}
          </output>
        </div>
      );
    }

    if (field.type === "attachment" || field.type === "file" || field.type === "image") {
      const currentAtt = attachments[field.key];
      const progress = uploadProgress[field.key];
      const upErr = uploadErrors[field.key];
      const req = definition.attachmentRequirements.find((r) => r.fieldPath === field.key);
      return (
        <div
          key={field.key}
          id={fieldId}
          tabIndex={-1}
          className="a2a-field a2a-attachment-box"
          data-invalid={hasBlocking || Boolean(upErr) || undefined}
        >
          <div className="a2a-label">
            <span>{labelText}</span>
            <span className="a2a-small">
              ({field.required ? t("common.required") : t("common.optional")})
            </span>
          </div>
          {helpText ? (
            <p id={helpId} className="a2a-help">
              {helpText}
            </p>
          ) : null}
          {req ? (
            <p className="a2a-small">
              {t("editor.acceptedFormats", {
                formats: req.acceptedMediaTypes.map((m) => m.split("/")[1]?.toUpperCase() ?? m).join(" / "),
                limit: formatBytes(req.maxBytes),
              })}
            </p>
          ) : null}
          {currentAtt ? (
            <p className="a2a-mono a2a-small">
              {t("editor.currentFile", { name: currentAtt.fileName })} ({formatBytes(currentAtt.sizeBytes)})
            </p>
          ) : (
            <p className="a2a-small">{t("editor.noAttachment")}</p>
          )}
          {typeof progress === "number" ? (
            <div className="a2a-stack" style={{ gap: "4px" }} role="status">
              <span className="a2a-small">{t("renderer.uploadProgress", { percent: progress })}</span>
              <div className="a2a-progress-track">
                <div className="a2a-progress-fill" style={{ width: `${progress}%` }} />
              </div>
            </div>
          ) : null}
          {upErr ? (
            <p className="a2a-field-error" role="alert">
              {upErr}
            </p>
          ) : null}
          {fieldIssues.length > 0 ? (
            <div id={errId} className="a2a-field-error" role="alert">
              {fieldIssues.map((iss, idx) => (
                <span key={idx}>
                  {iss.reason} {iss.suggestedAction}
                </span>
              ))}
            </div>
          ) : null}
          <div className="a2a-row">
            <label className="a2a-btn a2a-btn-secondary a2a-btn-sm a2a-file-input-wrap">
              <span>{currentAtt ? t("editor.replaceFile") : t("action.chooseFile")}</span>
              <input
                type="file"
                className="a2a-file-input"
                accept={req?.acceptedMediaTypes.join(",") || undefined}
                aria-label={`${labelText}: ${t("action.chooseFile")}`}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFilePick(field.key, f);
                  e.target.value = "";
                }}
              />
            </label>
          </div>
        </div>
      );
    }

    if (field.type === "group") {
      const items = Array.isArray(val) ? (val as Array<Record<string, unknown>>) : [];
      const minItems = field.minItems ?? (field.required ? 1 : 0);
      const maxItems = field.maxItems;
      return (
        <fieldset
          key={field.key}
          id={fieldId}
          tabIndex={-1}
          className="a2a-field a2a-group-fieldset"
        >
          <legend className="a2a-label">
            <span>{labelText}</span>
            <span className="a2a-small">
              ({field.required ? t("common.required") : t("common.optional")})
            </span>
          </legend>
          {helpText ? (
            <p id={helpId} className="a2a-help">
              {helpText}
            </p>
          ) : null}
          {fieldIssues.length > 0 ? (
            <div id={errId} className="a2a-field-error" role="alert">
              {fieldIssues.map((iss, idx) => (
                <span key={idx}>
                  {iss.reason} {iss.suggestedAction}
                </span>
              ))}
            </div>
          ) : null}
          <div className="a2a-group-list">
            {items.length === 0 ? (
              <p className="a2a-small">{t("group.empty")}</p>
            ) : (
              items.map((item, idx) => (
                <div key={idx} className="a2a-group-item">
                  <div className="a2a-group-item-header">
                    <strong>{t("group.itemTitle", { index: idx + 1 })}</strong>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={items.length <= minItems}
                      onClick={() => handleGroupRemove(field, idx)}
                    >
                      {t("group.removeItem")}
                    </Button>
                  </div>
                  {(field.children ?? []).map((child) => {
                    const childId = `gfr-${definition.slug}-${field.key}-${idx}-${child.key}`;
                    const childPath = `${field.key}[${idx}].${child.key}`;
                    const childIssues = issuesByPath.get(childPath) ?? [];
                    const childBlocking = childIssues.some((i) => i.blocking);
                    const childErrId = `${childId}-err`;
                    const childLabel = resolveLocalizedText(
                      child.label,
                      locale,
                      definition.defaultLocale,
                    ).text;
                    const childVal = item[child.key];
                    return (
                      <div key={child.key} className="a2a-field">
                        <label className="a2a-label" htmlFor={childId}>
                          <span>{childLabel}</span>
                          <span className="a2a-small">
                            ({child.required ? t("common.required") : t("common.optional")})
                          </span>
                        </label>
                        <input
                          id={childId}
                          type={
                            child.type === "date"
                              ? "date"
                              : child.type === "number" || child.type === "money" || child.type === "integer"
                                ? "number"
                                : "text"
                          }
                          className={child.type === "date" ? "a2a-input a2a-mono" : "a2a-input"}
                          value={childVal === null || childVal === undefined ? "" : String(childVal)}
                          aria-invalid={childBlocking || undefined}
                          aria-describedby={childIssues.length > 0 ? childErrId : undefined}
                          onChange={(e) =>
                            handleGroupChildChange(field.key, idx, child.key, e.target.value)
                          }
                        />
                        {childIssues.length > 0 ? (
                          <div id={childErrId} className="a2a-field-error" role="alert">
                            {childIssues.map((ci, cIdx) => (
                              <span key={cIdx}>
                                {ci.reason} {ci.suggestedAction}
                              </span>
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
              variant="secondary"
              size="sm"
              disabled={maxItems !== undefined && items.length >= maxItems}
              onClick={() => handleGroupAdd(field)}
            >
              {t("group.addItem")}
            </Button>
          </div>
        </fieldset>
      );
    }

    if (field.type === "radio" && field.options) {
      return (
        <fieldset key={field.key} className="a2a-field a2a-group-fieldset">
          <legend className="a2a-label">
            <span>{labelText}</span>
            <span className="a2a-small">
              ({field.required ? t("common.required") : t("common.optional")})
            </span>
          </legend>
          {helpText ? (
            <p id={helpId} className="a2a-help">
              {helpText}
            </p>
          ) : null}
          <div className="a2a-row">
            {field.options.map((opt) => {
              const optLabel = resolveLocalizedText(opt.label, locale, definition.defaultLocale).text;
              const optId = `${fieldId}-${opt.value}`;
              return (
                <label
                  key={opt.value}
                  htmlFor={optId}
                  className="a2a-chip"
                  style={{ cursor: "pointer" }}
                >
                  <input
                    id={optId}
                    type="radio"
                    name={fieldId}
                    value={opt.value}
                    checked={val === opt.value}
                    aria-invalid={hasBlocking || undefined}
                    aria-describedby={describedBy || undefined}
                    onChange={() => updateField(field.key, opt.value)}
                  />
                  <span>{optLabel}</span>
                </label>
              );
            })}
          </div>
          {fieldIssues.length > 0 ? (
            <div id={errId} className="a2a-field-error" role="alert">
              {fieldIssues.map((iss, idx) => (
                <span key={idx}>
                  {iss.reason} {iss.suggestedAction}
                </span>
              ))}
            </div>
          ) : null}
        </fieldset>
      );
    }

    if (field.type === "declaration" || field.type === "boolean") {
      return (
        <div key={field.key} className="a2a-field">
          <label className="a2a-label" htmlFor={fieldId} style={{ cursor: "pointer" }}>
            <input
              id={fieldId}
              data-testid={`gfr-field-${field.key}`}
              type="checkbox"
              checked={val === true}
              aria-invalid={hasBlocking || undefined}
              aria-describedby={describedBy || undefined}
              onChange={(e) => updateField(field.key, e.target.checked)}
              style={{ width: "22px", height: "22px" }}
            />
            <span>{field.type === "declaration" ? `${labelText} — ${t("renderer.declarationConfirm")}` : labelText}</span>
          </label>
          {helpText ? (
            <p id={helpId} className="a2a-help">
              {helpText}
            </p>
          ) : null}
          {fieldIssues.length > 0 ? (
            <div id={errId} className="a2a-field-error" role="alert">
              {fieldIssues.map((iss, idx) => (
                <span key={idx}>
                  {iss.reason} {iss.suggestedAction}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      );
    }

    const inputType =
      field.type === "date"
        ? "date"
        : field.type === "time"
          ? "time"
          : field.type === "email"
            ? "email"
            : field.type === "phone"
              ? "tel"
              : field.type === "number" ||
                  field.type === "integer" ||
                  field.type === "decimal" ||
                  field.type === "money" ||
                  field.type === "percentage"
                ? "number"
                : "text";

    return (
      <div key={field.key} className="a2a-field">
        <label className="a2a-label" htmlFor={fieldId}>
          <span>{labelText}</span>
          <span className="a2a-small">
            ({field.required ? t("common.required") : t("common.optional")})
          </span>
          {field.webOnly ? <Badge tone="info">{t("field.webOnly")}</Badge> : null}
        </label>
        {helpText ? (
          <p id={helpId} className="a2a-help">
            {helpText}
          </p>
        ) : null}
        {field.type === "select" && field.options ? (
          <select
            id={fieldId}
            data-testid={`gfr-field-${field.key}`}
            className="a2a-select"
            value={val === null || val === undefined ? "" : String(val)}
            disabled={field.readOnly}
            aria-invalid={hasBlocking || undefined}
            aria-describedby={describedBy || undefined}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.preventDefault();
            }}
            onChange={(e) => updateField(field.key, e.target.value)}
          >
            <option value="">{t("common.none")}</option>
            {field.options.map((opt) => (
              <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                {resolveLocalizedText(opt.label, locale, definition.defaultLocale).text}
              </option>
            ))}
          </select>
        ) : field.type === "textarea" ? (
          <textarea
            id={fieldId}
            data-testid={`gfr-field-${field.key}`}
            className="a2a-textarea"
            rows={4}
            readOnly={field.readOnly}
            placeholder={placeholderText || undefined}
            value={val === null || val === undefined ? "" : String(val)}
            aria-invalid={hasBlocking || undefined}
            aria-describedby={describedBy || undefined}
            onChange={(e) => updateField(field.key, e.target.value)}
          />
        ) : (
          <input
            id={fieldId}
            data-testid={`gfr-field-${field.key}`}
            type={inputType}
            className={
              inputType === "date" || field.type === "identifier" || field.type === "identityDocument"
                ? "a2a-input a2a-mono"
                : "a2a-input"
            }
            readOnly={field.readOnly}
            placeholder={placeholderText || undefined}
            value={val === null || val === undefined ? "" : String(val)}
            aria-invalid={hasBlocking || undefined}
            aria-describedby={describedBy || undefined}
            onChange={(e) => updateField(field.key, e.target.value)}
          />
        )}
        {fieldIssues.length > 0 ? (
          <div id={errId} className="a2a-field-error" role="alert">
            {fieldIssues.map((iss, idx) => (
              <span key={idx}>
                {iss.reason} {iss.suggestedAction}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    );
  };

  const hiddenCount = definition.fields.length - visibleKeys.size;
  const sanitizedValues = useMemo(
    () => stripHiddenFields(definition, values, attachments),
    [definition, values, attachments],
  );

  return (
    <div className="a2a-stack-lg" data-testid={`generic-renderer-${definition.slug}`}>
      {fallbackMeta ? (
        <AlertBanner
          tone="attention"
          title={t("renderer.missingTranslationBanner", {
            locale: LOCALE_NATIVE_NAMES[locale],
            fallback: LOCALE_NATIVE_NAMES[fallbackMeta.resolvedLocale],
          })}
        />
      ) : null}

      {/* Auto-save status & Step Controls */}
      <div className="a2a-row-between">
        <p className="a2a-small a2a-tabular" role="status">
          {dirty
            ? t("renderer.autosaveDirty")
            : autoSaveTimestamp
              ? t("renderer.autosaveSaved", { time: formatDateTime(autoSaveTimestamp) })
              : (statusLabel ?? t("catalog.mode.self"))}
        </p>
        {sections.length > 1 ? (
          <div className="a2a-row">
            <span className="a2a-small">
              {t("renderer.stepProgress", {
                current: safeStepIdx + 1,
                total: sections.length,
                title: resolveLocalizedText(
                  sections[safeStepIdx]!.title,
                  locale,
                  definition.defaultLocale,
                ).text,
              })}
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowAllSteps((p) => !p)}
            >
              {t("renderer.allSteps")}
            </Button>
          </div>
        ) : null}
      </div>

      {/* Structured Error Summary: Where + Why + How to fix + Preserved assurance */}
      {!hideErrorSummary && blockingIssues.length > 0 ? (
        <AlertBanner
          tone="danger"
          role="alert"
          focusRef={summaryRef}
          title={t("precheck.blocked")}
          actions={
            <Button
              variant="primary"
              size="sm"
              onClick={() => jumpToField(blockingIssues[0]!.fieldPath)}
            >
              {t("action.firstIssue")}
            </Button>
          }
        >
          <p className="a2a-small">{t("renderer.preservedNote")}</p>
          <ul className="a2a-issue-list" data-testid="gfr-error-summary">
            {blockingIssues.map((iss, idx) => {
              const label = resolveFieldLabel(iss.fieldPath);
              return (
                <li key={`${iss.errorCode}-${iss.fieldPath}-${idx}`} className="a2a-issue-item">
                  <div className="a2a-row-between">
                    <strong>{t("renderer.errorWhere", { field: label })}</strong>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => jumpToField(iss.fieldPath)}
                    >
                      {label}
                    </Button>
                  </div>
                  <p className="a2a-small">{t("renderer.errorWhy", { reason: iss.reason })}</p>
                  <p className="a2a-small">{t("renderer.errorHow", { action: iss.suggestedAction })}</p>
                </li>
              );
            })}
          </ul>
        </AlertBanner>
      ) : internalIssues !== null && blockingIssues.length === 0 ? (
        <AlertBanner tone="success" role="status" title={t("renderer.validationPassed")} />
      ) : null}

      {/* Form Sections */}
      {visibleSections.map((section) => {
        const sectionTitle = resolveLocalizedText(section.title, locale, definition.defaultLocale).text;
        const sectionDesc = section.description
          ? resolveLocalizedText(section.description, locale, definition.defaultLocale).text
          : undefined;
        const sectionFields = section.fieldKeys
          .map((k) => fieldByKey.get(k))
          .filter((f): f is FormFieldSpec => Boolean(f));

        return (
          <Card key={section.sectionId} title={sectionTitle} subtitle={sectionDesc}>
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                handleRunValidation();
              }}
            >
              {sectionFields.map((field) => {
                if (!visibleKeys.has(field.key)) {
                  return (
                    <span
                      key={field.key}
                      className="a2a-sr-only"
                      data-testid={`gfr-hidden-${field.key}`}
                    >
                      {resolveLocalizedText(field.label, locale, definition.defaultLocale).text}:{" "}
                      {t("renderer.hiddenExcluded")}
                    </span>
                  );
                }
                return renderFieldInput(field);
              })}
            </form>
          </Card>
        );
      })}

      {/* Stepper & Action Buttons */}
      <div className="a2a-row-between">
        <div className="a2a-row">
          {!showAllSteps && safeStepIdx > 0 ? (
            <Button
              variant="secondary"
              onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
            >
              {t("renderer.prevStep")}
            </Button>
          ) : null}
          {!showAllSteps && safeStepIdx < sections.length - 1 ? (
            <Button
              variant="secondary"
              onClick={() => setStepIdx((i) => Math.min(sections.length - 1, i + 1))}
            >
              {t("renderer.nextStep")}
            </Button>
          ) : null}
        </div>

        <div className="a2a-row">
          <Button
            variant="primary"
            data-testid="gfr-validate-btn"
            onClick={() => handleRunValidation()}
          >
            {t("renderer.validate")}
          </Button>
          <Button
            variant="secondary"
            data-testid="gfr-review-btn"
            onClick={() => setReviewOpen((p) => !p)}
          >
            {t("renderer.reviewSubmit")}
          </Button>
          {/* Strict TH-005 guardrail: NEVER render formal submit for practiceOnly forms */}
          {!practiceOnly && allowFormalSubmit && onFormalSubmit ? (
            <Button
              variant="primary"
              data-testid="gfr-formal-submit-btn"
              onClick={() => {
                const res = handleRunValidation();
                if (!res.some((i) => i.blocking)) {
                  onFormalSubmit(sanitizedValues);
                }
              }}
            >
              {t("action.confirmSubmit")}
            </Button>
          ) : null}
        </div>
      </div>

      {/* Material & Checklist Summary */}
      {reviewOpen ? (
        <Card title={t("renderer.checklistTitle")} muted>
          {hiddenCount > 0 ? (
            <p className="a2a-small">{t("renderer.hiddenExcluded")}</p>
          ) : null}
          <dl className="a2a-dl">
            {definition.fields
              .filter((f) => visibleKeys.has(f.key))
              .map((field) => {
                const v = sanitizedValues[field.key];
                const display =
                  v === undefined || v === null || v === ""
                    ? t("common.none")
                    : typeof v === "boolean"
                      ? v
                        ? t("common.yes")
                        : t("common.no")
                      : Array.isArray(v)
                        ? JSON.stringify(v)
                        : String(v);
                return (
                  <React.Fragment key={field.key}>
                    <dt className="a2a-dt">
                      {resolveLocalizedText(field.label, locale, definition.defaultLocale).text}
                    </dt>
                    <dd className="a2a-dd a2a-mono">{display}</dd>
                  </React.Fragment>
                );
              })}
          </dl>
        </Card>
      ) : null}
    </div>
  );
}
