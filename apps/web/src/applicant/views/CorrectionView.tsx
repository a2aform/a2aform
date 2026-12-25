import React, { useMemo, useRef, useState } from "react";
import { localizeCorrectionReason } from "../../../../../packages/forms/src/correction-reason.ts";
import { useI18n } from "../../i18n";
import {
  AlertBanner,
  AttachmentPreviewModal,
  Button,
  Card,
  IssueSummary,
  ReceiptCard,
  StatusBadge,
  type UiAttachmentPreview,
  type UiIssue,
} from "../../ui";
import { ApplicantApiError, type Case, type FieldsMap, type Manifest, type Precheck, type UploadFileInput } from "../types";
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
    () => manifest.fields.filter((f) => allowedKeys.has(f.key)),
    [manifest.fields, allowedKeys]
  );

  const lockedFields = useMemo(
    () => manifest.fields.filter((f) => !allowedKeys.has(f.key)),
    [manifest.fields, allowedKeys]
  );

  const attByKey = useMemo(
    () => new Map(caseData.attachments.map((a) => [a.key, a])),
    [caseData.attachments]
  );

  const uiIssues: UiIssue[] = useMemo(() => {
    if (!precheck) return [];
    return precheck.issues.map((iss) => ({
      ...iss,
      fieldLabel: iss.key ? fieldLabelMap.get(iss.key) ?? iss.key : undefined,
    }));
  }, [precheck, fieldLabelMap]);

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
          patch[f.key] = editableValues[f.key] ?? null;
        }
        await onPatchAllowedFields(patch);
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

            return (
              <div key={field.key} className="a2a-field">
                <label className="a2a-label" htmlFor={`cor-${field.key}`}>
                  {field.label}
                </label>
                {field.type === "select" && field.options ? (
                  <select
                    id={`cor-${field.key}`}
                    className="a2a-select"
                    value={
                      editableValues[field.key] === null || editableValues[field.key] === undefined
                        ? ""
                        : String(editableValues[field.key])
                    }
                    onChange={(e) =>
                      setEditableValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                    }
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
