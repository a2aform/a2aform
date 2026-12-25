import React, { useMemo, useRef, useState } from "react";
import { localizeCorrectionReason } from "../../../../../packages/forms/src/correction-reason.ts";
import { useI18n } from "../../i18n";
import {
  AlertBanner,
  AttachmentPreviewModal,
  Button,
  Card,
  Modal,
  ReceiptCard,
  StatusBadge,
  type UiAttachmentPreview,
} from "../../ui";
import type { Case, Manifest } from "../types";
import { displayFieldValue, isRelocationForm } from "../form-kind";

export interface CaseStatusViewProps {
  manifest: Manifest;
  caseData: Case;
  isFixture: boolean;
  modelEnabled: boolean;
  onResumeDraft: () => void;
  onOpenCorrection: () => void;
  onOpenConfirmation: () => void;
  onWithdraw: () => Promise<void>;
  onSimulateCorrection?: () => Promise<void>;
  onSimulateAccept?: () => Promise<void>;
  onToggleModel?: () => void;
  onBack: () => void;
}

export function CaseStatusView({
  manifest,
  caseData,
  isFixture,
  modelEnabled,
  onResumeDraft,
  onOpenCorrection,
  onOpenConfirmation,
  onWithdraw,
  onSimulateCorrection,
  onSimulateAccept,
  onToggleModel,
  onBack,
}: CaseStatusViewProps): React.ReactElement {
  const { t, formatDateTime, locale } = useI18n();
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [previewAtt, setPreviewAtt] = useState<UiAttachmentPreview | null>(null);
  const [previewReturnEl, setPreviewReturnEl] = useState<HTMLElement | null>(null);
  const cancelWithdrawRef = useRef<HTMLButtonElement>(null);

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

  const canWithdraw =
    caseData.status !== "WITHDRAWN" && caseData.status !== "ACCEPTED";

  return (
    <div className="a2a-stack-lg">
      <div className="a2a-row-between">
        <div className="a2a-row">
          <StatusBadge status={caseData.status} label={caseData.status === "ACCEPTED" && !isRelocationForm(manifest) ? t("status.ACCEPTED.generic") : undefined} />
          <span className="a2a-mono" style={{ fontWeight: 600 }}>
            {t("case.identifier", { caseId: caseData.caseId })}
          </span>
        </div>
        <Button variant="ghost" size="sm" onClick={onBack}>
          {t("nav.myCases")}
        </Button>
      </div>

      {/* Status & Next Step */}
      <Card title={t("status.nextStepTitle")}>
        {caseData.status === "NEEDS_INFO" && caseData.correction ? (
          <AlertBanner
            tone="attention"
            title={t("correction.reasonTitle")}
            actions={
              <Button variant="primary" onClick={onOpenCorrection}>
                {t("action.provideInfo")}
              </Button>
            }
          >
            <p>{localizeCorrectionReason(caseData.correction.reason, locale)}</p>
            <p className="a2a-small">{t(isRelocationForm(manifest) ? "correction.proof" : "correction.items")}</p>
          </AlertBanner>
        ) : caseData.status === "ACCEPTED" ? (
          <AlertBanner tone="success" title={t(isRelocationForm(manifest) ? "status.ACCEPTED" : "status.ACCEPTED.generic")}>
            <p>{t(isRelocationForm(manifest) ? "status.acceptedNote" : "status.acceptedNote.generic")}</p>
          </AlertBanner>
        ) : caseData.status === "SUBMITTED" ? (
          <AlertBanner tone="info" title={t("status.SUBMITTED")}>
            <p>{t("status.submittedNote")}</p>
          </AlertBanner>
        ) : caseData.status === "WITHDRAWN" ? (
          <AlertBanner tone="danger" title={t("status.WITHDRAWN")}>
            <p>{t("status.withdrawnNote")}</p>
          </AlertBanner>
        ) : caseData.status === "AWAITING_CONFIRMATION" ? (
          <AlertBanner
            tone="attention"
            title={t("status.AWAITING_CONFIRMATION")}
            actions={
              <Button variant="primary" onClick={onOpenConfirmation}>
                {t("action.requestConfirmation")}
              </Button>
            }
          />
        ) : (
          <div className="a2a-row">
            <Button variant="primary" onClick={onResumeDraft}>
              {t("action.resume")}
            </Button>
          </div>
        )}

        <p className="a2a-small a2a-tabular">
          {t("entry.recipient", { name: manifest.recipient })} ·{" "}
          {t("common.formVersion", { formVersion: caseData.formVersion })} ·{" "}
          {t("common.updatedAt", { time: formatDateTime(caseData.updatedAt) })}
        </p>
      </Card>

      {/* Receipts timeline */}
      <Card title={t("status.receiptsTitle")}>
        {caseData.receipts.length === 0 ? (
          <p className="a2a-small">{t("status.noReceipts")}</p>
        ) : (
          <ul className="a2a-stack" data-testid="receipt-list" style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {caseData.receipts.map((rc, idx) => (
              <li key={rc.receiptId} data-receipt-id={rc.receiptId}>
              <ReceiptCard
                receipt={rc}
                roundLabel={
                  idx === 0
                    ? t("confirm.roundInitial")
                    : t("confirm.roundCorrection", { round: idx + 1 })
                }
              />
              </li>
            ))}
          </ul>
        )}
      </Card>

      {/* Submitted fields & attachments */}
      <Card title={t("confirm.summaryTitle")}>
        <dl className="a2a-dl">
          {nonAttachmentFields.map((field) => {
            const val = caseData.fields[field.key];
            if (field.type === "group") {
              const items = Array.isArray(val) ? val : [];
              return (
                <React.Fragment key={field.key}>
                  <dt className="a2a-dt">{field.label}</dt>
                  <dd className="a2a-dd" data-testid={`status-group-${field.key}`}>
                    {items.length === 0 ? (
                      t("common.none")
                    ) : (
                      <div className="a2a-group-summary">
                        {items.map((item, idx) => (
                          <div
                            key={idx}
                            className="a2a-group-summary-item"
                            data-testid={`status-group-${field.key}-item-${idx}`}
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
            return (
              <React.Fragment key={field.key}>
                <dt className="a2a-dt">{field.label}</dt>
                <dd
                  className={
                    field.key === "leaseNo" || field.type === "date"
                      ? "a2a-dd a2a-mono"
                      : field.type === "textarea"
                        ? "a2a-dd a2a-prewrap"
                        : "a2a-dd"
                  }
                >
                  {displayFieldValue(field, val, t)}
                </dd>
              </React.Fragment>
            );
          })}
        </dl>

        <hr className="a2a-divider" />

        <div className="a2a-stack">
          <strong>{t("confirm.attachmentsTitle")}</strong>
          {caseData.attachments.length === 0 ? (
            <p className="a2a-small">{t("editor.noAttachment")}</p>
          ) : (
            caseData.attachments.map((att) => (
              <div key={att.attachmentId} className="a2a-row-between">
                <div className="a2a-stack" style={{ gap: "2px" }}>
                  <span>{resolveAttachmentLabel(att.key)}</span>
                  <span className="a2a-mono a2a-small">{att.fileName}</span>
                </div>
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
            ))
          )}
        </div>
      </Card>

      {canWithdraw ? (
        <div className="a2a-row">
          <Button variant="secondary" onClick={() => setWithdrawOpen(true)}>
            {t("action.withdraw")}
          </Button>
        </div>
      ) : null}

      {/* Local fixture demo controls (never rendered against production API) */}
      {isFixture ? (
        <div className="a2a-demo-bar" data-testid="fixture-demo-controls">
          <strong className="a2a-small">{t("demo.toolbar")}</strong>
          <div className="a2a-row">
            {caseData.status === "SUBMITTED" && onSimulateCorrection ? (
              <Button variant="secondary" size="sm" onClick={() => void onSimulateCorrection()}>
                {t("demo.simCorrection")}
              </Button>
            ) : null}
            {caseData.status === "SUBMITTED" && onSimulateAccept ? (
              <Button variant="secondary" size="sm" onClick={() => void onSimulateAccept()}>
                {t("demo.simAccept")}
              </Button>
            ) : null}
            {onToggleModel ? (
              <Button variant="ghost" size="sm" onClick={onToggleModel}>
                {t("demo.toggleModel", {
                  state: modelEnabled ? t("demo.on") : t("demo.off"),
                })}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Withdraw confirmation modal — defaults focus to Cancel per design-system.md */}
      <Modal
        open={withdrawOpen}
        title={t("action.withdraw")}
        onClose={() => setWithdrawOpen(false)}
        initialFocusRef={cancelWithdrawRef}
        footer={
          <>
            <Button
              ref={cancelWithdrawRef}
              variant="secondary"
              onClick={() => setWithdrawOpen(false)}
            >
              {t("action.cancel")}
            </Button>
            <Button
              variant="danger"
              loading={withdrawing}
              onClick={async () => {
                setWithdrawing(true);
                try {
                  await onWithdraw();
                  setWithdrawOpen(false);
                } finally {
                  setWithdrawing(false);
                }
              }}
            >
              {t("action.confirmWithdraw")}
            </Button>
          </>
        }
      >
        <p>{t("withdraw.warning")}</p>
      </Modal>

      <AttachmentPreviewModal
        attachment={previewAtt}
        onClose={() => setPreviewAtt(null)}
        returnFocusTo={previewReturnEl}
      />
    </div>
  );
}
