import React from "react";
import { useI18n } from "../i18n";
import { AlertBanner } from "./AlertBanner";
import { Button } from "./Button";
import type { IssueSummaryProps } from "./types";

export function IssueSummary({
  issues,
  summaryRef,
  onJumpToField,
  onQuickAction,
  quickActionLabel,
}: IssueSummaryProps): React.ReactElement | null {
  const { t } = useI18n();
  if (issues.length === 0) return <div data-testid="precheck-issues" />;

  const blocking = issues.filter((i) => i.severity === "BLOCKING");
  const warnings = issues.filter((i) => i.severity === "WARNING");
  const firstBlockingKey = blocking.find((i) => i.key)?.key;

  return (
    <div className="a2a-stack" data-testid="precheck-issues">
      {blocking.length > 0 ? (
        <AlertBanner
          tone="danger"
          role="alert"
          focusRef={summaryRef}
          title={t("precheck.blocked")}
          actions={
            firstBlockingKey && onJumpToField ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => onJumpToField(firstBlockingKey)}
              >
                {t("action.firstIssue")}
              </Button>
            ) : undefined
          }
        >
          <ul className="a2a-issue-list">
            {blocking.map((issue, idx) => {
              const actionText = quickActionLabel?.(issue);
              return (
                <li key={`${issue.code}-${issue.key ?? idx}`} className="a2a-issue-item" data-code={issue.code} data-severity={issue.severity}>
                  <div className="a2a-row-between">
                    <strong>{issue.fieldLabel ?? issue.key ?? issue.code}</strong>
                    {issue.key && onJumpToField ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => onJumpToField(issue.key!)}
                      >
                        {issue.fieldLabel ?? issue.key}
                      </Button>
                    ) : null}
                  </div>
                  <p>{issue.message}</p>
                  {issue.suggestion && issue.suggestion !== issue.message ? (
                    <p className="a2a-small">{issue.suggestion}</p>
                  ) : null}
                  {actionText && onQuickAction ? (
                    <div className="a2a-row">
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => onQuickAction(issue)}
                      >
                        {actionText}
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </AlertBanner>
      ) : null}

      {warnings.length > 0 ? (
        <AlertBanner
          tone="attention"
          role="status"
          focusRef={blocking.length === 0 ? summaryRef : undefined}
          title={t("editor.manualReviewTitle")}
        >
          <ul className="a2a-issue-list">
            {warnings.map((issue, idx) => (
              <li key={`${issue.code}-${issue.key ?? idx}`} className="a2a-issue-item" data-code={issue.code} data-severity={issue.severity}>
                <strong>{issue.fieldLabel ?? issue.key ?? issue.code}</strong>
                <p>{issue.message}</p>
                {issue.suggestion && issue.suggestion !== issue.message ? (
                  <p className="a2a-small">{issue.suggestion}</p>
                ) : null}
              </li>
            ))}
          </ul>
        </AlertBanner>
      ) : null}
    </div>
  );
}
