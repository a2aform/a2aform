import React from "react";
import { useI18n } from "../i18n";
import { AlertBanner, Badge, Button } from "../ui";
import { IconPlus } from "../ui/Icons";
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
    const curLang = new URLSearchParams(window.location.search).get("lang");
    const target =
      curLang && !/[?&]lang=/.test(to)
        ? `${to}${to.includes("?") ? "&" : "?"}lang=${encodeURIComponent(curLang)}`
        : to;
    window.history.pushState({}, "", target);
    window.scrollTo({ top: 0 });
    window.dispatchEvent(new PopStateEvent("popstate"));
  }
}

/**
 * Lightweight contextual status & action bar (the duplicate stacked second navbar and
 * hardcoded synthetic_fallback debug banner have been retired into the unified 56px AppRouter header).
 */
export function CatalogNavHeader({
  connectionMode,
  mirrorOrigin,
  onOpenContribute,
}: CatalogNavHeaderProps): React.ReactElement | null {
  const { t } = useI18n();
  const showOffline = connectionMode === "offline";
  const showMirror = connectionMode === "mirror";

  if (!showOffline && !showMirror && !onOpenContribute) {
    return null;
  }

  return (
    <div className="a2a-row-between" style={{ gap: "10px" }}>
      <div className="a2a-row" style={{ gap: "8px" }}>
        {showOffline ? (
          <AlertBanner
            tone="attention"
            role="status"
            title={t("catalog.source.offlineActive")}
          />
        ) : showMirror ? (
          <Badge tone="info" testId="connection-mode-badge">
            {t("catalog.source.mirrorApi", { origin: mirrorOrigin ?? "" })}
          </Badge>
        ) : null}
      </div>
      {onOpenContribute ? (
        <Button variant="secondary" size="sm" onClick={onOpenContribute}>
          <IconPlus size={14} />
          <span>{t("catalog.nav.contribute")}</span>
        </Button>
      ) : null}
    </div>
  );
}
