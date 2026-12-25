import React from "react";
import { useI18n } from "../i18n";
import { Button } from "./Button";
import { IconArrowLeft, IconBrandMark } from "./Icons";
import { LanguageSwitcher } from "./LanguageSwitcher";
import type { AppShellProps } from "./types";

function navigateToRoot(path: string): void {
  if (typeof window === "undefined") return;
  const lang = new URLSearchParams(window.location.search).get("lang");
  const target = lang && !/[?&]lang=/.test(path) ? `${path}${path.includes("?") ? "&" : "?"}lang=${encodeURIComponent(lang)}` : path;
  window.history.pushState({}, "", target);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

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
  const { locale, t } = useI18n();
  const backLabel =
    locale === "en"
      ? "Template Center"
      : locale === "ja"
        ? "テンプレート一覧"
        : locale === "es"
          ? "Centro de plantillas"
          : "全球模板中心";

  return (
    <div className="a2a-shell">
      <a href="#main-content" className="a2a-skip-link">
        {t("a11y.skip")}
      </a>

      <header className="a2a-header">
        <div className="a2a-header-inner">
          <div className="a2a-brand">
            <a
              className="a2a-brand-title"
              href="/"
              onClick={(e) => {
                e.preventDefault();
                navigateToRoot("/");
              }}
              title="A2A Form"
            >
              <span className="a2a-brand-mark">
                <IconBrandMark size={16} />
              </span>
            </a>
            <div className="a2a-brand-stack">
              <span className="a2a-brand-org">
                {orgName}
                {domain ? ` · ${domain}` : ""}
              </span>
              <span className="a2a-brand-title">{title}</span>
            </div>
          </div>

          <div className="a2a-header-controls">
            <a
              className="a2a-nav-link"
              href="/catalog"
              onClick={(e) => {
                e.preventDefault();
                navigateToRoot("/catalog");
              }}
            >
              <IconArrowLeft size={14} />
              <span>{backLabel}</span>
            </a>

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
              <div className="a2a-row" style={{ gap: "6px" }}>
                <span className="a2a-badge a2a-badge-info">{userLabel}</span>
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
