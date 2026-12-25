import React from "react";
import type { CatalogAllowedAction } from "@a2aform/contracts";
import { useI18n } from "../i18n";
import { Badge, Button } from "../ui";
import { IconDownload, IconExternal, IconPlay } from "../ui/Icons";
import type { CatalogEntryDetail } from "./types";

/**
 * Renders honest, restrained resource classification & rights badges.
 * - `compact={true}` (default for list/grid cards): at most 2 soft tinted badges to prevent "Pill Hell".
 * - `compact={false}` (detail page): full rights & source status breakdown.
 */
export function ResourceStatusBadges({
  item,
  compact = true,
}: {
  item: CatalogEntryDetail;
  compact?: boolean;
}): React.ReactElement {
  const { t } = useI18n();
  const isHist = item.reviewStatus === "historical" || item.isDeprecated;

  if (compact) {
    return (
      <div className="a2a-resource-meta" data-testid={`badges-${item.id}`}>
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
        >
          {t(`catalog.kind.${item.kind}`)}
        </Badge>

        {isHist ? (
          <Badge tone="danger" testId={`historical-badge-${item.id}`}>
            {t("catalog.status.historical")}
          </Badge>
        ) : item.license.reusePolicy === "practice_only" ? (
          <Badge tone="attention">{t("catalog.badge.practiceOnly")}</Badge>
        ) : item.allowedActions.includes("download_blank") ? (
          <Badge tone="success">{t("catalog.badge.downloadable")}</Badge>
        ) : item.isOfficialInstance ? (
          <Badge tone="success">{t("catalog.badge.officialIntake")}</Badge>
        ) : (
          <Badge tone="neutral">{t("catalog.badge.indexOnly")}</Badge>
        )}
      </div>
    );
  }

  return (
    <div className="a2a-resource-meta" data-testid={`badges-${item.id}`}>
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
      >
        {t(`catalog.kind.${item.kind}`)}
      </Badge>

      {isHist ? (
        <Badge tone="danger" testId={`historical-badge-${item.id}`}>
          {t("catalog.status.historical")}
        </Badge>
      ) : (
        <Badge tone="success">{t(`catalog.status.${item.reviewStatus}`)}</Badge>
      )}

      {item.license.reusePolicy === "index_only" ? (
        <Badge tone="neutral">{t("catalog.badge.indexOnly")}</Badge>
      ) : null}

      {item.license.reusePolicy === "practice_only" ? (
        <Badge tone="attention">{t("catalog.badge.practiceOnly")}</Badge>
      ) : null}

      {item.allowedActions.includes("download_blank") ? (
        <Badge tone="info">{t("catalog.badge.downloadable")}</Badge>
      ) : null}

      {item.isOfficialInstance ? (
        <Badge tone="success">{t("catalog.badge.officialIntake")}</Badge>
      ) : (
        <Badge tone="neutral">{t("catalog.badge.nonOfficial")}</Badge>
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
 * Strictly renders ONLY actions permitted by item.allowedActions.
 * In `compact` mode (cards), surfaces 1 clear primary CTA + at most 1 secondary action.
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

  if (compact) {
    return (
      <div className="a2a-row" style={{ gap: "6px" }} data-testid={`actions-${item.id}`}>
        {has("official_intake") && item.instanceSlug ? (
          <Button
            variant="primary"
            size={size}
            data-testid={`action-official-${item.id}`}
            onClick={() => onNavigate?.(`/f/${item.instanceSlug}`)}
          >
            {t("catalog.action.officialIntake")}
          </Button>
        ) : has("simulate") && item.simulationScenarioId ? (
          <Button
            variant="primary"
            size={size}
            data-testid={`action-simulate-${item.id}`}
            onClick={() => onNavigate?.(`/simulate/${item.simulationScenarioId}`)}
          >
            <IconPlay size={13} />
            <span>{t("catalog.action.simulate")}</span>
          </Button>
        ) : has("download_blank") && onDownload ? (
          <Button
            variant="primary"
            size={size}
            data-testid={`action-download-${item.id}`}
            onClick={() => onDownload(item)}
          >
            <IconDownload size={14} />
            <span>{t("catalog.action.downloadBlank")}</span>
          </Button>
        ) : has("view_source") && item.sourceUrl ? (
          <a
            className="a2a-btn a2a-btn-secondary a2a-btn-sm"
            href={item.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid={`action-source-${item.id}`}
          >
            <span>{t("catalog.action.viewSource")}</span>
            <IconExternal size={13} />
          </a>
        ) : null}

        {has("download_blank") && (has("simulate") || has("official_intake")) && onDownload ? (
          <Button
            variant="secondary"
            size={size}
            data-testid={`action-download-${item.id}`}
            onClick={() => onDownload(item)}
          >
            <IconDownload size={13} />
            <span>{t("catalog.action.downloadBlank")}</span>
          </Button>
        ) : has("clone_local") && onClone ? (
          <Button
            variant="secondary"
            size={size}
            data-testid={`action-clone-${item.id}`}
            onClick={() => onClone(item)}
          >
            {t("catalog.action.cloneLocal")}
          </Button>
        ) : null}
      </div>
    );
  }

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
          <IconPlay size={14} />
          <span>{t("catalog.action.simulate")}</span>
        </Button>
      ) : null}

      {has("download_blank") && onDownload ? (
        <Button
          variant={has("simulate") || has("official_intake") ? "secondary" : "primary"}
          size={size}
          data-testid={`action-download-${item.id}`}
          onClick={() => onDownload(item)}
        >
          <IconDownload size={15} />
          <span>{t("catalog.action.downloadBlank")}</span>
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
          className="a2a-btn a2a-btn-secondary"
          href={item.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-testid={`action-source-${item.id}`}
        >
          <span>{t("catalog.action.viewSource")}</span>
          <IconExternal size={14} />
        </a>
      ) : null}
    </div>
  );
}
