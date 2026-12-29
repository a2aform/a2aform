import React, { useState } from "react";
import { useI18n } from "../../i18n";
import { getAnonymousModeNotice } from "../../identity/anonymous-notice";
import { AlertBanner, Button, Card, StatusBadge } from "../../ui";
import { IconCheck, IconCopy } from "../../ui/Icons";
import { copyText, publicFormLink } from "../form-link";
import { isRelocationForm } from "../form-kind";
import type { ApplicantSession, CaseSummary, Manifest } from "../types";

export interface FormEntryViewProps {
  manifest: Manifest;
  session: ApplicantSession;
  cases: CaseSummary[];
  modelEnabled: boolean;
  loading?: boolean;
  onSignIn: () => void;
  onStartSelf: () => void;
  onStartExtract: () => void;
  onResumeCase: (caseSummary: CaseSummary) => void;
}

function casePriority({ status }: CaseSummary): number {
  if (status === "NEEDS_INFO") return 0;
  if (status === "AWAITING_CONFIRMATION") return 1;
  if (status === "DRAFT") return 2;
  return 3;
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
  onResumeCase,
}: FormEntryViewProps): React.ReactElement {
  const { t, locale, formatDateTime, formatBytes } = useI18n();
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle");
  const anonymousNotice = session.kind === "ANONYMOUS" ? getAnonymousModeNotice(locale) : null;
  const activeCases = session.signedIn
    ? cases.filter((c) => c.status !== "WITHDRAWN").sort((a, b) => casePriority(a) - casePriority(b))
    : [];
  const canAssist = !anonymousNotice && !manifest.paused && modelEnabled &&
    manifest.visibility !== "private" && !manifest.isPrivate &&
    (manifest.capabilities.mcp || manifest.capabilities.a2a);
  const canPaste = modelEnabled && manifest.fields.some(
    (f) => f.pasteAllowed && !f.webOnly && f.type !== "attachment" && f.type !== "group",
  );
  const copyLink = async () => {
    const link = publicFormLink(window.location.href, manifest.slug);
    if (link) setCopyState(await copyText(link, navigator) ? "copied" : "manual");
  };

  return (
    <div className="a2a-stack-lg">
      <Card>
        <div className="a2a-stack">
          <h1>{manifest.title}</h1>
          <p>{manifest.purpose}</p>
          <p className="a2a-small">
            {t("entry.recipient", { name: manifest.recipient })}
            {manifest.verifiedDomain
              ? ` · ${t("entry.domain", { domain: manifest.verifiedDomain })}`
              : ""}
          </p>

          {anonymousNotice ? (
            <div data-testid="anonymous-mode-notice">
              <AlertBanner tone="info" title={anonymousNotice.title}>
                <p>{anonymousNotice.body}</p>
                <p>{anonymousNotice.linkWarning}</p>
              </AlertBanner>
            </div>
          ) : null}
          {manifest.paused ? <AlertBanner tone="attention" title={t("entry.paused")} /> : null}
          {!modelEnabled ? <AlertBanner tone="info" title={t("entry.modelDisabled")} /> : null}

          <div className="a2a-row">
            {canAssist ? (
              <Button
                data-testid="copy-form-link"
                variant={activeCases.length ? "secondary" : "primary"}
                onClick={() => void copyLink()}
              >
                {copyState === "copied" ? <IconCheck size={16} /> : <IconCopy size={16} />}
                {t("entry.copyLink")}
              </Button>
            ) : null}
            {!session.signedIn ? (
              <Button variant={canAssist ? "secondary" : "primary"} onClick={onSignIn} loading={loading}>
                {manifest.paused ? t("entry.signIn") : t("entry.signInToFill")}
              </Button>
            ) : !manifest.paused ? (
              <>
                <Button
                  data-testid="start-case"
                  variant={canAssist || activeCases.length ? "secondary" : "primary"}
                  onClick={onStartSelf}
                  loading={loading}
                >
                  {activeCases.length ? t("entry.newCase") : t("action.start")}
                </Button>
                {canPaste && !activeCases.length ? (
                  <Button variant="ghost" onClick={onStartExtract} loading={loading}>
                    {t("action.paste")}
                  </Button>
                ) : null}
              </>
            ) : null}
          </div>
          {canAssist ? (
            <div role="status" className="a2a-small">
              {copyState === "manual" ? (
                <label className="a2a-label">
                  {t("catalog.action.copyManually")}
                  <input
                    readOnly
                    className="a2a-input"
                    value={publicFormLink(window.location.href, manifest.slug) ?? ""}
                    onFocus={(event) => event.currentTarget.select()}
                  />
                </label>
              ) : copyState === "copied" ? t("entry.linkCopied") : t("entry.linkHint")}
            </div>
          ) : null}

          <details>
            <summary style={{ cursor: "pointer" }}>{t("entry.requirementsTitle")}</summary>
            <dl className="a2a-dl">
              {manifest.fields.map((field) => (
                <React.Fragment key={field.key}>
                  <dt className="a2a-dt">
                    {field.label} ({field.required ? t("common.required") : t("common.optional")})
                    {field.webOnly ? ` · ${t("field.webOnly")}` : ""}
                  </dt>
                  <dd className="a2a-dd">
                    {field.help ? <p>{field.help}</p> : null}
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
            <p className="a2a-small">{t("entry.storage")}</p>
          </details>
        </div>
      </Card>

      {activeCases.length > 0 ? (
        <Card title={t("nav.myCases")}>
          <div className="a2a-stack">
            {activeCases.map((c, index) => (
              <div key={c.caseId} className="a2a-row-between">
                <div className="a2a-stack" style={{ gap: "4px" }}>
                  <div className="a2a-row">
                    <StatusBadge
                      status={c.status}
                      testId={null}
                      label={c.status === "ACCEPTED" && !isRelocationForm(manifest)
                        ? t("status.ACCEPTED.generic")
                        : undefined}
                    />
                    <span className="a2a-mono">{t("case.identifier", { caseId: c.caseId })}</span>
                  </div>
                  <p className="a2a-small a2a-tabular">
                    {t("common.formVersion", { formVersion: c.formVersion })} ·{" "}
                    {t("common.updatedAt", { time: formatDateTime(c.updatedAt) })}
                  </p>
                </div>
                <Button
                  data-testid={`resume-case-${c.caseId}`}
                  variant={index === 0 ? "primary" : "secondary"}
                  size="sm"
                  onClick={() => onResumeCase(c)}
                >
                  {c.status === "NEEDS_INFO"
                    ? t("action.provideInfo")
                    : c.status === "AWAITING_CONFIRMATION"
                      ? t("action.requestConfirmation")
                      : c.status === "DRAFT"
                        ? t("action.resume")
                        : t("cases.open")}
                </Button>
              </div>
            ))}
          </div>
        </Card>
      ) : null}
    </div>
  );
}
