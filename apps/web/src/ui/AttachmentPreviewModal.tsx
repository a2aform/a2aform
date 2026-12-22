import React from "react";
import { useI18n } from "../i18n";
import { Button } from "./Button";
import { Modal } from "./Modal";
import type { UiAttachmentPreview } from "./types";

export interface AttachmentPreviewModalProps {
  attachment: UiAttachmentPreview | null;
  onClose: () => void;
  returnFocusTo?: HTMLElement | null;
}

export function AttachmentPreviewModal({
  attachment,
  onClose,
  returnFocusTo,
}: AttachmentPreviewModalProps): React.ReactElement | null {
  const { t, formatBytes } = useI18n();
  if (!attachment) return null;

  return (
    <Modal
      open={Boolean(attachment)}
      title={t("preview.title")}
      onClose={onClose}
      returnFocusTo={returnFocusTo}
      footer={
        <Button variant="primary" onClick={onClose}>
          {t("common.close")}
        </Button>
      }
    >
      <p className="a2a-mono" style={{ fontWeight: 600 }}>
        {attachment.fileName}
      </p>
      <dl className="a2a-dl">
        {attachment.mediaType ? (
          <>
            <dt className="a2a-dt">{t("preview.mediaType", { type: "" }).replace(/[：:]\s*$/, "")}</dt>
            <dd className="a2a-dd a2a-mono">{attachment.mediaType}</dd>
          </>
        ) : null}
        {typeof attachment.sizeBytes === "number" ? (
          <>
            <dt className="a2a-dt">{t("preview.size", { size: "" }).replace(/[：:]\s*$/, "")}</dt>
            <dd className="a2a-dd a2a-tabular">{formatBytes(attachment.sizeBytes)}</dd>
          </>
        ) : null}
        {attachment.detectedNumber ? (
          <>
            <dt className="a2a-dt">{t("editor.detectedNumber", { number: "" }).replace(/[：:]\s*$/, "")}</dt>
            <dd className="a2a-dd a2a-mono">{attachment.detectedNumber}</dd>
          </>
        ) : null}
      </dl>
      <div className="a2a-card a2a-card-muted">
        <p className="a2a-small">{t("preview.syntheticNote")}</p>
        {attachment.previewText ? (
          <pre
            className="a2a-mono"
            style={{
              margin: 0,
              whiteSpace: "pre-wrap",
              fontSize: "0.875rem",
              lineHeight: 1.5,
            }}
          >
            {attachment.previewText}
          </pre>
        ) : null}
      </div>
    </Modal>
  );
}
