import React from "react";
import type { ContributionStatus } from "@a2aform/contracts";
import { useI18n } from "../i18n";
import type { ContributionStatusBadgeProps, UiBadgeTone } from "./types";

const CONTRIBUTION_STATUS_META: Record<
  ContributionStatus,
  { tone: UiBadgeTone; icon: string }
> = {
  DRAFT: { tone: "neutral", icon: "✎" },
  SUBMITTED: { tone: "info", icon: "↗" },
  SCREENING: { tone: "info", icon: "◌" },
  IN_REVIEW: { tone: "info", icon: "◎" },
  CHANGES_REQUESTED: { tone: "attention", icon: "↺" },
  APPROVED: { tone: "success", icon: "✓" },
  PUBLISHED: { tone: "success", icon: "★" },
  REJECTED: { tone: "danger", icon: "×" },
  WITHDRAWN: { tone: "neutral", icon: "−" },
  DELISTED: { tone: "danger", icon: "⊘" },
};

/**
 * Dedicated badge for public catalog contribution moderation statuses.
 * Kept strictly distinct from StatusBadge (which represents formal CaseStatus).
 */
export function ContributionStatusBadge({
  status,
  testId = "contribution-status",
}: ContributionStatusBadgeProps): React.ReactElement {
  const { t } = useI18n();
  const meta = CONTRIBUTION_STATUS_META[status];
  return (
    <span
      className={`a2a-badge a2a-badge-${meta.tone} a2a-badge-contrib`}
      data-testid={testId ?? undefined}
      data-contribution-status={status}
    >
      <span aria-hidden="true">{meta.icon}</span>
      <span>{t(`contribution.status.${status}`)}</span>
    </span>
  );
}
