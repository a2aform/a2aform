import React, { useState } from "react";
import { useI18n } from "../i18n";
import { Button } from "./Button";
import type { ReceiptCardProps } from "./types";

export function ReceiptCard({
  receipt,
  roundLabel,
  onCopyId,
}: ReceiptCardProps): React.ReactElement {
  const { t, formatDateTime } = useI18n();
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(receipt.receiptId).catch(() => {});
    }
    onCopyId?.(receipt.receiptId);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <article className="a2a-receipt" data-receipt-id={receipt.receiptId}>
      <div className="a2a-row-between">
        <div>
          {roundLabel ? <p className="a2a-small">{roundLabel}</p> : null}
          <h3 className="a2a-mono">
            {t("receipt.identifier", { receiptId: receipt.receiptId })}
          </h3>
        </div>
        <Button variant="ghost" size="sm" onClick={handleCopy}>
          {copied ? t("common.copied") : t("common.copy")}
        </Button>
      </div>
      <p className="a2a-small a2a-tabular">
        {t("receipt.sent", { time: formatDateTime(receipt.submittedAt) })} ·{" "}
        {t("common.version", { version: receipt.version })}
      </p>
    </article>
  );
}
