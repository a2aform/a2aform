import React from "react";
import { useI18n } from "../i18n";
import { AlertBanner, Badge, Button } from "../ui";
import type { CatalogConnectionMode, CatalogDataSourceMode } from "./types";

export type CatalogActiveTab =
  | "home"
  | "catalog"
  | "simulate"
  | "workspace"
  | "downloads";

export interface CatalogNavHeaderProps {
  active: CatalogActiveTab;
  connectionMode: CatalogConnectionMode;
  dataSource?: CatalogDataSourceMode;
  mirrorOrigin?: string;
  onNavigate?: (to: string) => void;
  onOpenContribute?: () => void;
}

export function navigatePath(to: string, onNavigate?: (to: string) => void): void {
  if (onNavigate) {
    onNavigate(to);
    return;
  }
  if (typeof window !== "undefined") {
    window.history.pushState({}, "", to);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }
}

export function CatalogNavHeader({
  active,
  connectionMode,
  dataSource,
  mirrorOrigin,
  onNavigate,
  onOpenContribute,
}: CatalogNavHeaderProps): React.ReactElement {
  const { t } = useI18n();

  const items: Array<{ id: CatalogActiveTab; label: string; to: string }> = [
    { id: "home", label: t("catalog.nav.home"), to: "/" },
    { id: "catalog", label: t("catalog.nav.catalog"), to: "/catalog" },
    { id: "simulate", label: t("catalog.nav.simulate"), to: "/simulate/us-ds160" },
    { id: "workspace", label: t("catalog.nav.workspace"), to: "/workspace" },
    { id: "downloads", label: t("catalog.nav.downloads"), to: "/downloads" },
  ];

  return (
    <div className="a2a-stack" style={{ gap: "12px" }}>
      <div
        role="region"
        className="a2a-cat-subnav"
        aria-label={t("catalog.nav.label")}
        data-testid="catalog-subnav"
      >
        <div className="a2a-cat-subnav-links">
          {items.map((item) => (
            <Button
              key={item.id}
              variant={active === item.id ? "primary" : "ghost"}
              size="sm"
              aria-current={active === item.id ? "page" : undefined}
              data-testid={`cat-nav-${item.id}`}
              onClick={() => navigatePath(item.to, onNavigate)}
            >
              {item.label}
            </Button>
          ))}
          <Button
            variant="ghost"
            size="sm"
            data-testid="cat-nav-relocation"
            onClick={() => navigatePath("/f/relocation", onNavigate)}
          >
            {t("catalog.nav.relocation")}
          </Button>
        </div>

        <div className="a2a-row" style={{ gap: "8px" }}>
          {connectionMode === "offline" ? (
            <Badge tone="attention" icon="⊘" testId="connection-mode-badge">
              {t("catalog.downloads.mode.offline")}
            </Badge>
          ) : connectionMode === "mirror" ? (
            <Badge tone="info" icon="⇄" testId="connection-mode-badge">
              {t("catalog.source.mirrorApi", { origin: mirrorOrigin ?? "" })}
            </Badge>
          ) : null}

          {onOpenContribute ? (
            <Button
              variant="secondary"
              size="sm"
              data-testid="cat-nav-contribute"
              onClick={onOpenContribute}
            >
              {t("catalog.nav.contribute")}
            </Button>
          ) : null}
        </div>
      </div>

      {connectionMode === "offline" ? (
        <AlertBanner
          tone="attention"
          role="status"
          title={t("catalog.source.offlineActive")}
        />
      ) : dataSource === "synthetic_fallback" ? (
        <div
          className="a2a-small"
          role="status"
          data-testid="synthetic-fallback-notice"
          style={{
            padding: "8px 12px",
            background: "var(--info-bg)",
            color: "var(--info)",
            borderRadius: "var(--radius)",
            border: "1px solid var(--line-subtle)",
          }}
        >
          {t("catalog.source.syntheticFallback")}
        </div>
      ) : null}
    </div>
  );
}
