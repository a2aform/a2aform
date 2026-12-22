import React from "react";
import type { AlertBannerProps, UiTone } from "./types";

const TONE_ICON: Record<UiTone, string> = {
  info: "ℹ",
  success: "✓",
  attention: "▲",
  danger: "!",
};

export function AlertBanner({
  tone,
  title,
  children,
  actions,
  role = "region",
  focusRef,
}: AlertBannerProps): React.ReactElement {
  return (
    <div
      ref={focusRef}
      tabIndex={focusRef ? -1 : undefined}
      role={role}
      aria-label={role === "region" ? title : undefined}
      className={`a2a-alert a2a-alert-${tone}`}
    >
      <div className="a2a-alert-title">
        <span aria-hidden="true">{TONE_ICON[tone]}</span>
        <span>{title}</span>
      </div>
      {children ? <div className="a2a-alert-body">{children}</div> : null}
      {actions ? <div className="a2a-row">{actions}</div> : null}
    </div>
  );
}
