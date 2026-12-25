import React, { useMemo, useState } from "react";
import { useI18n } from "../../i18n";
import {
  AlertBanner,
  AttachmentPreviewModal,
  Button,
  Card,
  StatusBadge,
  type UiAttachmentPreview,
} from "../../ui";
import type { Case, Confirmation, Manifest } from "../types";
import { displayFieldValue, isRelocationForm } from "../form-kind";

export interface ConfirmationViewProps {
  manifest: Manifest;
  caseData: Case;
  confirmation: Confirmation;
  onApprove: () => Promise<void>;
  onEdit: () => void;
  /** Opens the case status page; used when the confirmation link is already closed. */
  onViewStatus?: () => void;
}

/**
 * Applicant human confirmation view (/confirm/{confirmationId}).
 * Strictly read-only on open/refresh (AF-021): submission occurs ONLY when the user
 * clicks the explicit confirmation button.
 */
export function ConfirmationView({
  manifest,
  caseData,
  confirmation,
  onApprove,
  onEdit,
  onViewStatus,
}: ConfirmationViewProps): React.ReactElement {
  const { t, formatDateTime } = useI18n();
  // Round of THIS confirmation. The server reports it; without it, count only the receipts
  // that existed before this confirmation (a consumed link already produced one receipt).
  const consumed = confirmation.state === "CONSUMED";
  const roundNumber =
    confirmation.round ?? Math.max(1, caseData.receipts.length + (consumed ? 0 : 1));
  const isCorrection = confirmation.round !== undefined
    ? confirmation.round > 1
    : Boolean(confirmation.isCorrection || roundNumber > 1 || (caseData.receipts.length > 0 && !consumed));
  const [showAll, setShowAll] = useState<boolean>(!isCorrection);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [previewAtt, setPreviewAtt] = useState<UiAttachmentPreview | null>(null);
  const [previewReturnEl, setPreviewReturnEl] = useState<HTMLElement | null>(null);

  const fieldLabelMap = useMemo(
    () => new Map(manifest.fields.map((f) => [f.key, f.label])),
    [manifest.fields]
  );
  const attByKey = useMemo(
    () => new Map(caseData.attachments.map((a) => [a.key, a])),
    [caseData.attachments]
  );
  const resolveAttachmentLabel = (key: string): string => {
    const m = /^([^[]+)\[(\d+)\]\.(.+)$/.exec(key);
    if (m) {
      const g = manifest.fields.find((f) => f.key === m[1] && f.type === "group");
      const gLabel = g?.label ?? m[1]!;
      const cLabel = g?.fields?.find((c) => c.key === m[3])?.label ?? m[3]!;
      return `${gLabel} #${Number(m[2]) + 1} · ${cLabel}`;
    }
    return fieldLabelMap.get(key) ?? key;
  };

  const nonAttachmentFields = useMemo(
    () => manifest.fields.filter((f) => f.type !== "attachment"),
    [manifest.fields]
  );

  const pastExpiry = new Date(confirmation.expiresAt).getTime() < Date.now();
  // A consumed link was used before its deadline; its deadline passing later does not expire it.
  const closed: "consumed" | "invalidated" | "expired" | null = consumed
    ? "consumed"
    : confirmation.state === "INVALIDATED"
      ? "invalidated"
      : confirmation.state === "EXPIRED" || pastExpiry
        ? "expired"
        : null;
  const isExpired = closed !== null;
  const closedTitle =
    closed === "consumed"
      ? t("confirm.closed.consumed")
      : closed === "invalidated"
        ? t("confirm.closed.invalidated")
        : t("error.CONFIRMATION_EXPIRED");
  const caseClosed = caseData.status === "SUBMITTED" || caseData.status === "ACCEPTED" || caseData.status === "WITHDRAWN";

  const handleConfirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await onApprove();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t("error.unknownResult"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="a2a-stack-lg">
      <Card>
        <div className="a2a-stack">
          <div className="a2a-row">
            <StatusBadge
              status={caseData.status}
              label={caseData.status === "ACCEPTED" && !isRelocationForm(manifest) ? t("status.ACCEPTED.generic") : undefined}
            />
            <span className="a2a-small">
              {isCorrection
                ? t("confirm.roundCorrection", { round: roundNumber })
                : t("confirm.roundInitial")}
            </span>
          </div>

          <h1>{isCorrection ? t("confirm.changes") : t("confirm.title")}</h1>

          <dl className="a2a-dl">
            <dt className="a2a-dt">{t("confirm.recipientLabel")}</dt>
            <dd className="a2a-dd">
              {manifest.recipient}
              {manifest.verifiedDomain ? ` (${manifest.verifiedDomain})` : ""}
            </dd>
            <dt className="a2a-dt">{t("confirm.purpose")}</dt>
            <dd className="a2a-dd">{manifest.purpose}</dd>
            <dt className="a2a-dt">{t("case.identifier", { caseId: "" }).trim()}</dt>
            <dd className="a2a-dd a2a-mono">{caseData.caseId}</dd>
          </dl>

          <p className="a2a-small">{t("confirm.scope")}</p>
          {closed === null ? (
            <p className="a2a-small a2a-tabular">
              {t("confirm.expires", { time: formatDateTime(confirmation.expiresAt) })}
            </p>
          ) : null}
          {closed === null ? <p className="a2a-small">{t("confirm.readOnlyNote")}</p> : null}
        </div>

        {closed !== null ? (
          <AlertBanner
            tone={closed === "consumed" ? "info" : "danger"}
            role={closed === "consumed" ? "status" : "alert"}
            title={closedTitle}
            actions={
              closed === "consumed" || caseClosed ? (
                <Button variant="secondary" size="sm" onClick={onViewStatus ?? onEdit}>
                  {t("action.viewStatus")}
                </Button>
              ) : (
                <Button variant="secondary" size="sm" onClick={onEdit}>
                  {t("action.edit")}
                </Button>
              )
            }
          />
        ) : null}

        {errorMsg ? (
          <AlertBanner tone="danger" role="alert" title={errorMsg} />
        ) : null}
      </Card>

      {/* Correction round: lead with this round's changed attachments (design-system.md) */}
      {isCorrection && confirmation.changedAttachments && confirmation.changedAttachments.length > 0 ? (
        <Card title={t("confirm.changes")}>
          <div className="a2a-stack">
            {confirmation.changedAttachments.map((chg) => {
              const att = caseData.attachments.find((a) => a.key === chg.key);
              return (
                <div key={chg.key} className="a2a-row-between">
                  <div className="a2a-stack" style={{ gap: "4px" }}>
                    <strong>{fieldLabelMap.get(chg.key) ?? chg.key}</strong>
                    <span className="a2a-mono">
                      {chg.oldFileName
                        ? t("confirm.diffReplaced", {
                            oldName: chg.oldFileName,
                            newName: chg.newFileName,
                          })
                        : chg.newFileName}
                    </span>
                  </div>
                  {att ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={(e) => {
                        setPreviewReturnEl(e.currentTarget);
                        setPreviewAtt(att);
                      }}
                    >
                      {t("action.openFile")}
                    </Button>
                  ) : null}
                </div>
              );
            })}

            <div>
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={showAll}
                onClick={() => setShowAll((prev) => !prev)}
              >
                {showAll ? t("confirm.hideAll") : t("action.showAll")}
              </Button>
            </div>
          </div>
        </Card>
      ) : null}

      {/* Full shared fields & attachments */}
      {showAll ? (
        <>
          <Card title={t("confirm.summaryTitle")}>
            <dl className="a2a-dl">
              {nonAttachmentFields.map((field) => {
                const rawVal = caseData.fields[field.key];
                if (field.type === "group") {
                  const items = Array.isArray(rawVal) ? rawVal : [];
                  return (
                    <React.Fragment key={field.key}>
                      <dt className="a2a-dt">
                        {field.label}
                        {field.webOnly ? ` (${t("field.webOnly")})` : ""}
                      </dt>
                      <dd className="a2a-dd" data-testid={`confirm-group-${field.key}`}>
                        {items.length === 0 ? (
                          t("common.none")
                        ) : (
                          <div className="a2a-group-summary">
                            {items.map((item, idx) => (
                              <div
                                key={idx}
                                className="a2a-group-summary-item"
                                data-testid={`confirm-group-${field.key}-item-${idx}`}
                              >
                                <div className="a2a-group-summary-title">
                                  {t("group.itemTitle", { index: idx + 1 })}
                                </div>
                                <dl className="a2a-dl a2a-group-summary-dl">
                                  {(field.fields ?? []).map((child) => (
                                    <React.Fragment key={child.key}>
                                      <dt className="a2a-dt">{child.label}</dt>
                                      <dd
                                        className={
                                          child.type === "date"
                                            ? "a2a-dd a2a-mono"
                                            : child.type === "textarea"
                                              ? "a2a-dd a2a-prewrap"
                                              : "a2a-dd"
                                        }
                                      >
                                        {child.type === "attachment" ? (() => {
                                          const att = attByKey.get(`${field.key}[${idx}].${child.key}`);
                                          return att ? (
                                            <span className="a2a-row">
                                              <span className="a2a-mono">{att.fileName}</span>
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
                                            </span>
                                          ) : (
                                            t("common.none")
                                          );
                                        })() : (
                                          displayFieldValue(child, item?.[child.key], t)
                                        )}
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
                const displayVal = displayFieldValue(field, rawVal, t);
                return (
                  <React.Fragment key={field.key}>
                    <dt className="a2a-dt">
                      {field.label}
                      {field.webOnly ? ` (${t("field.webOnly")})` : ""}
                    </dt>
                    <dd
                      className={
                        field.key === "leaseNo" || field.type === "date"
                          ? "a2a-dd a2a-mono"
                          : field.type === "textarea"
                            ? "a2a-dd a2a-prewrap"
                            : "a2a-dd"
                      }
                    >
                      {displayVal}
                    </dd>
                  </React.Fragment>
                );
              })}
            </dl>
          </Card>

          <Card title={t("confirm.attachmentsTitle")}>
            {caseData.attachments.length === 0 ? (
              <p className="a2a-small">{t("editor.noAttachment")}</p>
            ) : (
              <div className="a2a-stack">
                {caseData.attachments.map((att) => (
                  <div key={att.attachmentId} className="a2a-row-between">
                    <div className="a2a-stack" style={{ gap: "2px" }}>
                      <strong>{resolveAttachmentLabel(att.key)}</strong>
                      <span className="a2a-mono">{att.fileName}</span>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={(e) => {
                        setPreviewReturnEl(e.currentTarget);
                        setPreviewAtt(att);
                      }}
                    >
                      {t("action.openFile")}
                    </Button>
                  </div>
                ))}
              </div>
            )}
            {caseData.manualReviewReason === "alternativeUnavailable" ? (
              <AlertBanner
                tone="attention"
                title={t("issue.MANUAL_REVIEW_REQUESTED")}
              />
            ) : null}
          </Card>
        </>
      ) : null}

      <ul data-testid="receipt-list" style={{ listStyle: "none", padding: 0, margin: 0 }}>
        {caseData.receipts.map((r) => (
          <li key={r.receiptId} data-receipt-id={r.receiptId} className="a2a-small a2a-mono">
            {r.receiptId}
          </li>
        ))}
      </ul>

      {closed === "consumed" || (closed !== null && caseClosed) ? (
        <div className="a2a-row">
          <Button variant="secondary" onClick={onViewStatus ?? onEdit}>
            {t("action.viewStatus")}
          </Button>
        </div>
      ) : (
      <div className="a2a-row">
        <Button
          data-testid="confirm-submit"
          variant="primary"
          disabled={isExpired || submitting}
          loading={submitting}
          onClick={() => void handleConfirm()}
        >
          {submitting
            ? t("confirm.submitting")
            : isCorrection
              ? t("action.confirmCorrection")
              : t("action.confirmSubmit")}
        </Button>
        <Button variant="secondary" disabled={submitting} onClick={onEdit}>
          {t("action.edit")}
        </Button>
      </div>
      )}

      <AttachmentPreviewModal
        attachment={previewAtt}
        onClose={() => setPreviewAtt(null)}
        returnFocusTo={previewReturnEl}
      />
    </div>
  );
}
