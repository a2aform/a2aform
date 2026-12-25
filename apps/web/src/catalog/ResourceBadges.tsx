import React from "react";
import type { CatalogAllowedAction } from "@a2aform/contracts";
import { useI18n } from "../i18n";
import { Badge, Button } from "../ui";
import type { CatalogEntryDetail } from "./types";

/**
 * Renders honest, explicit resource classification, license, and non-official badges.
 * Invariant: NEVER labels third-party public resources as "Official Certified" or
 * turns index-only resources into online official submission buttons.
 */
export function ResourceStatusBadges({
  item,
}: {
  item: CatalogEntryDetail;
}): React.ReactElement {
  const { t } = useI18n();

  return (
    <div className="a2a-resource-meta" data-testid={`badges-${item.id}`}>
      {/* Resource Kind */}
      <Badge
        tone={
          item.kind === "official_instance"
            ? "success"
            : item.kind === "template"
              ? "info"
              : item.kind === "simulation"
                ? "attention"
                : "neutral"
        }
        icon={
          item.kind === "official_instance"
            ? "✓"
            : item.kind === "template"
              ? "◫"
              : item.kind === "simulation"
                ? "◎"
                : "↗"
        }
      >
        {t(`catalog.kind.${item.kind}`)}
      </Badge>

      {/* Review / Historical Status */}
      {item.reviewStatus === "historical" || item.isDeprecated ? (
        <Badge tone="danger" icon="!" testId={`historical-badge-${item.id}`}>
          {t("catalog.status.historical")}
        </Badge>
      ) : (
        <Badge tone="success" icon="✓">
          {t(`catalog.status.${item.reviewStatus}`)}
        </Badge>
      )}

      {/* Explicit Rights & Boundaries */}
      {item.license.reusePolicy === "index_only" ? (
        <Badge tone="neutral" icon="↗">
          {t("catalog.badge.indexOnly")}
        </Badge>
      ) : null}

      {item.license.reusePolicy === "practice_only" ? (
        <Badge tone="attention" icon="▲">
          {t("catalog.badge.practiceOnly")}
        </Badge>
      ) : null}

      {item.allowedActions.includes("download_blank") ? (
        <Badge tone="info" icon="↓">
          {t("catalog.badge.downloadable")}
        </Badge>
      ) : null}

      {item.evidenceNote ? (
        <Badge tone="success" icon="★">
          {t("catalog.badge.selfAuthoredEvidence")}
        </Badge>
      ) : null}

      {item.isOfficialInstance ? (
        <Badge tone="success" icon="✓">
          {t("catalog.badge.officialIntake")}
        </Badge>
      ) : (
        <Badge tone="neutral" icon="ℹ">
          {t("catalog.badge.nonOfficial")}
        </Badge>
      )}
    </div>
  );
}

export interface AllowedActionButtonsProps {
  item: CatalogEntryDetail;
  compact?: boolean;
  onNavigate?: (to: string) => void;
  onDownload?: (item: CatalogEntryDetail) => void;
  onClone?: (item: CatalogEntryDetail) => void;
}

/**
 * Strictly renders ONLY the actions permitted by item.allowedActions.
 */
export function AllowedActionButtons({
  item,
  compact = false,
  onNavigate,
  onDownload,
  onClone,
}: AllowedActionButtonsProps): React.ReactElement {
  const { t } = useI18n();
  const has = (action: CatalogAllowedAction) => item.allowedActions.includes(action);
  const size = compact ? "sm" : "md";

  return (
    <div className="a2a-row" data-testid={`actions-${item.id}`}>
      {has("official_intake") && item.instanceSlug ? (
        <Button
          variant="primary"
          size={size}
          data-testid={`action-official-${item.id}`}
          onClick={() => onNavigate?.(`/f/${item.instanceSlug}`)}
        >
          {t("catalog.action.officialIntake")}
        </Button>
      ) : null}

      {has("simulate") && item.simulationScenarioId ? (
        <Button
          variant={has("official_intake") ? "secondary" : "primary"}
          size={size}
          data-testid={`action-simulate-${item.id}`}
          onClick={() => onNavigate?.(`/simulate/${item.simulationScenarioId}`)}
        >
          {t("catalog.action.simulate")}
        </Button>
      ) : null}

      {has("download_blank") && onDownload ? (
        <Button
          variant={has("simulate") || has("official_intake") ? "secondary" : "primary"}
          size={size}
          data-testid={`action-download-${item.id}`}
          onClick={() => onDownload(item)}
        >
          {t("catalog.action.downloadBlank")}
        </Button>
      ) : null}

      {has("clone_local") && onClone ? (
        <Button
          variant="secondary"
          size={size}
          data-testid={`action-clone-${item.id}`}
          onClick={() => onClone(item)}
        >
          {t("catalog.action.cloneLocal")}
        </Button>
      ) : null}

      {has("view_source") && item.sourceUrl ? (
        <a
          className={`a2a-btn ${has("simulate") || has("download_blank") ? "a2a-btn-secondary" : "a2a-btn-primary"}${compact ? " a2a-btn-sm" : ""}`}
          href={item.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-testid={`action-source-${item.id}`}
        >
          {t("catalog.action.viewSource")} ↗
        </a>
      ) : null}
    </div>
  );
}
