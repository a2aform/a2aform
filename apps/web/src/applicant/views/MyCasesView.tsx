import React, { useMemo } from "react";
import { useI18n } from "../../i18n";
import { AlertBanner, Button, Card, StatusBadge } from "../../ui";
import { grantPermissions } from "../grant-permissions";
import type { AgentGrant, CaseSummary, Manifest } from "../types";
import { isRelocationForm } from "../form-kind";

export interface MyCasesViewProps {
  manifest: Manifest;
  cases: CaseSummary[];
  grants: AgentGrant[];
  revokedBanner: boolean;
  onOpenCase: (summary: CaseSummary) => void;
  onRevokeGrant: (grantId: string) => Promise<void>;
  onGoEntry: () => void;
}

export function MyCasesView({
  manifest,
  cases,
  grants,
  revokedBanner,
  onOpenCase,
  onRevokeGrant,
  onGoEntry,
}: MyCasesViewProps): React.ReactElement {
  const { t, formatDateTime } = useI18n();

  const fieldLabelMap = useMemo(
    () => new Map(manifest.fields.map((f) => [f.key, f.label])),
    [manifest.fields]
  );

  return (
    <div className="a2a-stack-lg">
      <Card
        title={t("nav.myCases")}
        actions={
          <Button variant="secondary" size="sm" onClick={onGoEntry}>
            {t("nav.home")}
          </Button>
        }
      >
        {cases.length === 0 ? (
          <p className="a2a-small">{t("cases.empty")}</p>
        ) : (
          <div className="a2a-stack">
            {cases.map((c) => (
              <div
                key={c.caseId}
                className="a2a-row-between"
                style={{
                  padding: "12px",
                  border: "1px solid var(--line-subtle)",
                  borderRadius: "var(--radius)",
                }}
              >
                <div className="a2a-stack" style={{ gap: "4px" }}>
                  <div className="a2a-row">
                    <StatusBadge status={c.status} label={c.status === "ACCEPTED" && !isRelocationForm(manifest) ? t("status.ACCEPTED.generic") : undefined} />
                    <span className="a2a-mono" style={{ fontWeight: 600 }}>
                      {t("case.identifier", { caseId: c.caseId })}
                    </span>
                  </div>
                  <p className="a2a-small a2a-tabular">
                    {t("common.formVersion", { formVersion: c.formVersion })} ·{" "}
                    {t("common.updatedAt", { time: formatDateTime(c.updatedAt) })}
                  </p>
                </div>
                <Button
                  variant={c.status === "NEEDS_INFO" ? "primary" : "secondary"}
                  size="sm"
                  onClick={() => onOpenCase(c)}
                >
                  {c.status === "NEEDS_INFO"
                    ? t("action.provideInfo")
                    : c.status === "DRAFT"
                      ? t("action.resume")
                      : t("cases.open")}
                </Button>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title={t("nav.grants")}>
        {revokedBanner ? (
          <AlertBanner tone="info" role="status" title={t("grant.revoked")} />
        ) : null}

        <p className="a2a-small">{t("grant.webOnlyExcluded")}</p>

        {grants.filter((g) => !g.revoked).length === 0 ? (
          <p className="a2a-small">{t("grant.empty")}</p>
        ) : (
          <div className="a2a-stack">
            {grants
              .filter((g) => !g.revoked)
              .map((g) => {
                const perms = grantPermissions(g);
                return (
                <Card key={g.grantId} title={g.agentName} muted>
                  <p className="a2a-small">{t("grant.summary", { name: g.agentName })}</p>
                  <dl className="a2a-dl" data-can-edit={String(perms.canEditFields)} data-can-upload={String(perms.canUploadAttachments)}>
                    <dt className="a2a-dt">
                      {t(perms.canEditFields ? "grant.scopeFields" : "grant.scopeFieldsRead")}
                    </dt>
                    <dd className="a2a-dd">
                      {g.allowedFields.map((k) => fieldLabelMap.get(k) ?? k).join(" · ")}
                    </dd>
                    <dt className="a2a-dt">
                      {t(perms.canUploadAttachments ? "grant.scopeAttachments" : "grant.scopeAttachmentsRead")}
                    </dt>
                    <dd className="a2a-dd">
                      {g.allowedAttachments.map((k) => fieldLabelMap.get(k) ?? k).join(" · ")}
                      {!perms.canUploadAttachments ? (
                        <span className="a2a-small"> ({t("grant.uploadNotAllowed")})</span>
                      ) : null}
                    </dd>
                  </dl>
                  <p className="a2a-small a2a-tabular">
                    {t("grant.expiresAt", { time: formatDateTime(g.expiresAt) })}
                  </p>
                  <div className="a2a-row">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void onRevokeGrant(g.grantId)}
                    >
                      {t("action.revoke")}
                    </Button>
                  </div>
                </Card>
                );
              })}
          </div>
        )}
      </Card>
    </div>
  );
}
