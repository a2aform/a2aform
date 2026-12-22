import React from "react";
import { useI18n } from "../i18n";
import { Button } from "./Button";
import { LanguageSwitcher } from "./LanguageSwitcher";
import type { AppShellProps } from "./types";

export function AppShell({
  orgName,
  domain,
  title,
  navItems = [],
  userLabel,
  onSignOut,
  liveAnnouncement,
  narrow = false,
  children,
}: AppShellProps): React.ReactElement {
  const { t } = useI18n();

  return (
    <div className="a2a-shell">
      <a href="#main-content" className="a2a-skip-link">
        {t("a11y.skip")}
      </a>

      <header className="a2a-header">
        <div className="a2a-header-inner">
          <div className="a2a-brand">
            <span className="a2a-brand-org">
              {orgName}
              {domain ? ` · ${domain}` : ""}
            </span>
            <span className="a2a-brand-title">{title}</span>
          </div>

          <div className="a2a-header-controls">
            {navItems.length > 0 ? (
              <nav className="a2a-nav" aria-label={title}>
                {navItems.map((item) => (
                  <Button
                    key={item.id}
                    variant={item.active ? "secondary" : "ghost"}
                    size="sm"
                    aria-current={item.active ? "page" : undefined}
                    onClick={item.onClick}
                  >
                    {item.label}
                  </Button>
                ))}
              </nav>
            ) : null}

            <LanguageSwitcher />

            {userLabel ? (
              <div className="a2a-row" style={{ gap: "8px" }}>
                <span className="a2a-small">{userLabel}</span>
                {onSignOut ? (
                  <Button variant="ghost" size="sm" onClick={onSignOut}>
                    {t("nav.signOut")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </header>

      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="a2a-sr-only"
      >
        {liveAnnouncement ?? ""}
      </div>

      <main
        id="main-content"
        tabIndex={-1}
        className={narrow ? "a2a-main a2a-main-narrow" : "a2a-main"}
      >
        {children}
      </main>
    </div>
  );
}
