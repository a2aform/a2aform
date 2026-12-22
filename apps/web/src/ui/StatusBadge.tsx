import React from "react";
import { useI18n } from "../i18n";
import type { StatusBadgeProps, UiCaseStatus } from "./types";

const STATUS_META: Record<
  UiCaseStatus,
  { toneClass: string; icon: string }
> = {
  DRAFT: { toneClass: "a2a-badge-neutral", icon: "○" },
  AWAITING_CONFIRMATION: { toneClass: "a2a-badge-attention", icon: "!" },
  SUBMITTED: { toneClass: "a2a-badge-info", icon: "●" },
  NEEDS_INFO: { toneClass: "a2a-badge-attention", icon: "▲" },
  ACCEPTED: { toneClass: "a2a-badge-success", icon: "✓" },
  WITHDRAWN: { toneClass: "a2a-badge-danger", icon: "×" },
};

export function StatusBadge({ status, label, testId = "case-status" }: StatusBadgeProps): React.ReactElement {
  const { t } = useI18n();
  const meta = STATUS_META[status];
  const text = label ?? t(`status.${status}`);

  return (
    <span className={`a2a-badge ${meta.toneClass}`} data-testid={testId ?? undefined} data-status={status}>
      <span aria-hidden="true">{meta.icon}</span>
      <span>{text}</span>
    </span>
  );
}
