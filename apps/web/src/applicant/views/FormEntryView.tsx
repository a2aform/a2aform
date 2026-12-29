import { msg } from "../../catalog/assist/words";
import React, { useState } from "react";
import { AiHandoffModal } from "../../catalog/AiHandoffModal";
import { useI18n } from "../../i18n";
import { getAnonymousModeNotice } from "../../identity/anonymous-notice";
import { AlertBanner, Button, Card, StatusBadge } from "../../ui";
import { IconSparkles } from "../../ui/Icons";
import type { ApplicantSession, CaseSummary, Manifest } from "../types";
import { isRelocationForm } from "../form-kind";

export interface FormEntryViewProps {
  manifest: Manifest;
  session: ApplicantSession;
  cases: CaseSummary[];
  modelEnabled: boolean;
  loading?: boolean;
  onSignIn: () => void;
  onStartSelf: () => void;
  onStartExtract: () => void;
  onOpenAiGrant: () => void;
  onResumeCase: (caseSummary: CaseSummary) => void;
}

export function FormEntryView({
  manifest,
  session,
  cases,
  modelEnabled,
  loading = false,
  onSignIn,
  onStartSelf,
  onStartExtract,
  onOpenAiGrant,
  onResumeCase,
}: FormEntryViewProps): React.ReactElement {
  const { t, locale, formatDateTime, formatBytes } = useI18n();
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const anonymousNotice = session.kind === "ANONYMOUS" ? getAnonymousModeNotice(locale) : null;
  const activeCases = cases.filter((c) => c.status !== "WITHDRAWN");
  const primaryActive = activeCases[0];
  const pageUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/f/${manifest.slug}`
      : `https://a2aform.com/f/${manifest.slug}`;

  return (
    <div className="a2a-stack-lg">
      <Card>
        <div className="a2a-stack">
          <p className="a2a-small">
            {t("entry.recipient", { name: manifest.recipient })}
            {manifest.verifiedDomain
              ? ` · ${t("entry.domain", { domain: manifest.verifiedDomain })}`
              : ""}
          </p>
          <h1>{manifest.title}</h1>
          <p>{manifest.purpose}</p>
          <p className="a2a-small">{t("entry.storage")}</p>
        </div>

        {anonymousNotice ? (
          <div data-testid="anonymous-mode-notice">
            <AlertBanner tone="info" title={anonymousNotice.title}>
              <p>{anonymousNotice.body}</p>
              <p>{anonymousNotice.linkWarning}</p>
            </AlertBanner>
          </div>
        ) : null}

        {manifest.paused ? (
          <AlertBanner tone="attention" title={t("entry.paused")} />
        ) : null}

        {!modelEnabled ? (
          <AlertBanner tone="info" title={t("entry.modelDisabled")} />
        ) : null}

        {!session.signedIn ? (
          <AlertBanner
            tone="info"
            title={t("entry.signIn")}
            actions={
              <div className="a2a-row" style={{ gap: "8px" }}>
                <Button variant="primary" onClick={onSignIn} loading={loading}>
                  {t("entry.signIn")}
                </Button>
                <Button variant="secondary" onClick={() => setAiModalOpen(true)}>
                  <IconSparkles size={14} />
                  <span>{msg(locale)("ai")}</span>
                </Button>
              </div>
            }
          >
            <p>{t("entry.signInHint")}</p>
          </AlertBanner>
        ) : null}
      </Card>

      {session.signedIn && activeCases.length > 0 ? (
        <Card
          title={t("entry.existing")}
          actions={
            primaryActive ? (
              <Button
                variant="primary"
                onClick={() => onResumeCase(primaryActive)}
              >
                {primaryActive.status === "NEEDS_INFO"
                  ? t("action.provideInfo")
                  : t("action.resume")}
              </Button>
            ) : undefined
          }
        >
          <div className="a2a-stack">
            {activeCases.map((c) => (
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
                    <StatusBadge status={c.status} testId={null} label={c.status === "ACCEPTED" && !isRelocationForm(manifest) ? t("status.ACCEPTED.generic") : undefined} />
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
                  data-testid={`resume-case-${c.caseId}`}
                  variant={c.caseId === primaryActive?.caseId ? "primary" : "secondary"}
                  size="sm"
                  onClick={() => onResumeCase(c)}
                >
                  {c.status === "NEEDS_INFO"
                    ? t("action.provideInfo")
                    : c.status === "DRAFT" || c.status === "AWAITING_CONFIRMATION"
                      ? t("action.resume")
                      : t("cases.open")}
                </Button>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {session.signedIn && !manifest.paused ? (
        <Card title={t("entry.methodsTitle")}>
          <div className="a2a-stack">
            <div className="a2a-row-between">
              <div className="a2a-stack" style={{ gap: "4px", flex: "1 1 240px" }}>
                <strong>{t("action.self")}</strong>
                <p className="a2a-small">{t("entry.selfDesc")}</p>
              </div>
              <Button
                data-testid="start-case"
                variant={activeCases.length === 0 ? "primary" : "secondary"}
                onClick={onStartSelf}
                loading={loading}
              >
                {activeCases.length === 0 ? t("action.start") : t("action.self")}
              </Button>
            </div>

            <hr className="a2a-divider" />

            <div className="a2a-row-between">
              <div className="a2a-stack" style={{ gap: "4px", flex: "1 1 240px" }}>
                <strong>{t("action.extract")}</strong>
                <p className="a2a-small">{t("entry.extractDesc")}</p>
              </div>
              <Button
                variant="secondary"
                onClick={onStartExtract}
                disabled={!modelEnabled}
                loading={loading}
              >
                {t("action.extract")}
              </Button>
            </div>

            {manifest.capabilities.mcp || manifest.capabilities.a2a ? (
              <>
                <hr className="a2a-divider" />
                <div className="a2a-row-between">
                  <div className="a2a-stack" style={{ gap: "4px", flex: "1 1 240px" }}>
                    <strong>{t("action.assist")}</strong>
                    <p className="a2a-small">{t("entry.assistDesc")}</p>
                  </div>
                  <Button
                    variant="secondary"
                    onClick={onOpenAiGrant}
                    disabled={!modelEnabled}
                  >
                    {t("action.assist")}
                  </Button>
                </div>
              </>
            ) : null}
          </div>
        </Card>
      ) : null}

      <Card title={t("entry.requirementsTitle")}>
        <dl className="a2a-dl">
          {manifest.fields.map((field) => (
            <React.Fragment key={field.key}>
              <dt className="a2a-dt">
                {field.label} ({field.required ? t("common.required") : t("common.optional")})
                {field.webOnly ? ` · ${t("field.webOnly")}` : ""}
              </dt>
              <dd className="a2a-dd">
                <p>{field.help ?? ""}</p>
                {field.type === "attachment" && field.acceptedMediaTypes && field.maxBytes ? (
                  <p className="a2a-small">
                    {t("editor.acceptedFormats", {
                      formats: field.acceptedMediaTypes
                        .map((m) => m.split("/")[1]?.toUpperCase() ?? m)
                        .join(" / "),
                      limit: formatBytes(field.maxBytes),
                    })}
                  </p>
                ) : null}
              </dd>
            </React.Fragment>
          ))}
        </dl>
      </Card>
      <AiHandoffModal
        open={aiModalOpen}
        onClose={() => setAiModalOpen(false)}
        pageUrl={pageUrl}
        title={manifest.title}
        purpose={manifest.purpose}
        manifest={manifest}
      />
    </div>
  );
}
