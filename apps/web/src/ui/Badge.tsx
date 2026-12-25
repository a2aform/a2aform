import React from "react";
import type { BadgeProps, UiBadgeTone } from "./types";

const BADGE_META: Record<UiBadgeTone, { cls: string; icon: string }> = {
  neutral: { cls: "a2a-badge-neutral", icon: "○" },
  info: { cls: "a2a-badge-info", icon: "ℹ" },
  attention: { cls: "a2a-badge-attention", icon: "▲" },
  success: { cls: "a2a-badge-success", icon: "✓" },
  danger: { cls: "a2a-badge-danger", icon: "!" },
};

/**
 * General semantic badge pairing an icon with text (never color-only).
 */
export function Badge({
  tone = "neutral",
  icon,
  children,
  className = "",
  testId,
}: BadgeProps): React.ReactElement {
  const meta = BADGE_META[tone];
  return (
    <span
      className={`a2a-badge ${meta.cls}${className ? ` ${className}` : ""}`}
      data-testid={testId}
      data-tone={tone}
    >
      <span aria-hidden="true">{icon ?? meta.icon}</span>
      <span>{children}</span>
    </span>
  );
}
