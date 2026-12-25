import React, { useState } from "react";
import type {
  ContributionKind,
  ContributionOutboundPreview,
  CreateContributionReceipt,
  CreateContributionRequest,
} from "@a2aform/contracts";
import { useI18n } from "../i18n";
import { AlertBanner, Button, ContributionStatusBadge, Modal } from "../ui";
import type { CatalogClient } from "./client";

export interface ContributionModalProps {
  open: boolean;
  client: CatalogClient;
  initialKind?: ContributionKind;
  initialTitle?: string;
  initialSourceUrl?: string;
  initialCategory?: string;
  initialJurisdiction?: string;
  onClose: () => void;
  onSubmitted?: (receipt: CreateContributionReceipt) => void;
}

const CONTRIBUTION_OPTIONS: ContributionKind[] = [
  "source_url",
  "blank_template",
  "new_version",
  "translation",
  "correction",
];

/**
 * Public Contribution Portal (EX-08):
 * 1) Compose public metadata (source URL, original blank template, new version, translation, or correction)
 * 2) Mandatory Outbound Content Whitelist Preview showing exact public payload & stripped private keys
 * 3) Cancel sends ZERO requests; active confirmation required before any outbound call.
 */
export function ContributionModal({
  open,
  client,
  initialKind = "source_url",
  initialTitle = "",
  initialSourceUrl = "",
  initialCategory = "hr",
  initialJurisdiction = "GLOBAL",
  onClose,
  onSubmitted,
}: ContributionModalProps): React.ReactElement | null {
  const { locale, t } = useI18n();
  const [kind, setKind] = useState<ContributionKind>(initialKind);
  const [title, setTitle] = useState(initialTitle);
  const [purpose, setPurpose] = useState("");
  const [jurisdiction, setJurisdiction] = useState(initialJurisdiction);
  const [language, setLanguage] = useState<string>(locale);
  const [category, setCategory] = useState(initialCategory);
  const [sourceUrl, setSourceUrl] = useState(initialSourceUrl);
  const [attribution, setAttribution] = useState("");
  const [step, setStep] = useState<"compose" | "preview" | "receipt">("compose");
  const [preview, setPreview] = useState<ContributionOutboundPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<CreateContributionReceipt | null>(null);

  if (!open) return null;

  const isOffline = client.getConnectionMode() === "offline";

  const buildRequestDraft = (): Omit<CreateContributionRequest, "confirmedOutbound"> => ({
    kind,
    title: title.trim(),
    purpose: purpose.trim(),
    jurisdiction,
    language,
    category,
    attribution: attribution.trim() || undefined,
    sourceUrl: sourceUrl.trim() || undefined,
    applicableYear: 2026,
    license: {
      spdxId: kind === "source_url" ? undefined : "Apache-2.0",
      attribution: attribution.trim() || "Community Contributor",
      reusePolicy: kind === "source_url" ? "index_only" : "blank_redistributable",
      indexAllowed: true,
      redistributeOriginalAllowed: kind !== "source_url",
      templateReuseAllowed: kind !== "source_url",
      derivativeAllowed: kind !== "source_url",
      translationAllowed: true,
      officialIntakeAuthorized: false,
    },
  });

  const handlePreview = () => {
    setErrorMsg(null);
    if (!title.trim() || !purpose.trim()) {
      setErrorMsg(t("catalog.contribute.validationMissing"));
      return;
    }
    if (
      (kind === "source_url" || sourceUrl.trim().length > 0) &&
      !sourceUrl.trim().startsWith("https://")
    ) {
      setErrorMsg(t("catalog.contribute.validationMissing"));
      return;
    }
    const nextPreview = client.buildOutboundPreview(buildRequestDraft());
    setPreview(nextPreview);
    setConfirmed(false);
    setStep("preview");
  };

  const handleConfirmSubmit = async () => {
    if (!confirmed || !preview) return;
    setErrorMsg(null);
    if (isOffline) {
      setErrorMsg(t("catalog.contribute.offlineBlocked"));
      return;
    }
    setSubmitting(true);
    try {
      const res = await client.submitContribution({
        ...buildRequestDraft(),
        confirmedOutbound: true,
      });
      setReceipt(res);
      setStep("receipt");
      onSubmitted?.(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t("error.unknownResult"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = () => {
    setStep("compose");
    setPreview(null);
    setConfirmed(false);
    setErrorMsg(null);
    setReceipt(null);
    onClose();
  };

  return (
    <Modal
      open={open}
      title={t("catalog.contribute.title")}
      onClose={handleCancel}
      footer={
        step === "compose" ? (
          <>
            <Button variant="primary" data-testid="contrib-preview-btn" onClick={handlePreview}>
              {t("catalog.contribute.previewBtn")}
            </Button>
            <Button variant="secondary" data-testid="contrib-cancel-btn" onClick={handleCancel}>
              {t("action.cancel")}
            </Button>
          </>
        ) : step === "preview" ? (
          <>
            <Button
              variant="primary"
              data-testid="contrib-submit-btn"
              disabled={!confirmed || isOffline || submitting}
              loading={submitting}
              onClick={() => void handleConfirmSubmit()}
            >
              {t("catalog.contribute.submitConfirm")}
            </Button>
            <Button variant="secondary" onClick={() => setStep("compose")}>
              {t("common.back")}
            </Button>
            <Button variant="ghost" data-testid="contrib-preview-cancel" onClick={handleCancel}>
              {t("action.cancel")}
            </Button>
          </>
        ) : (
          <Button variant="primary" onClick={handleCancel}>
            {t("common.close")}
          </Button>
        )
      }
    >
      {isOffline ? (
        <AlertBanner tone="attention" title={t("catalog.contribute.offlineBlocked")} />
      ) : null}

      {errorMsg ? <AlertBanner tone="danger" role="alert" title={errorMsg} /> : null}

      {step === "compose" ? (
        <div className="a2a-stack" data-testid="contrib-compose-step">
          <p className="a2a-small" style={{ fontWeight: 600 }}>
            {t("catalog.contribute.stepCompose")}
          </p>

          <div className="a2a-field">
            <label className="a2a-label" htmlFor="contrib-kind">
              {t("catalog.contribute.kindLabel")}
            </label>
            <select
              id="contrib-kind"
              data-testid="contrib-kind"
              className="a2a-select"
              value={kind}
              onChange={(e) => setKind(e.target.value as ContributionKind)}
            >
              {CONTRIBUTION_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {t(`catalog.contribute.kind.${opt}`)}
                </option>
              ))}
            </select>
          </div>

          <div className="a2a-field">
            <label className="a2a-label" htmlFor="contrib-title">
              {t("catalog.contribute.titleField")} ({t("common.required")})
            </label>
            <input
              id="contrib-title"
              data-testid="contrib-title"
              type="text"
              className="a2a-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="a2a-field">
            <label className="a2a-label" htmlFor="contrib-purpose">
              {t("catalog.contribute.purposeField")} ({t("common.required")})
            </label>
            <textarea
              id="contrib-purpose"
              data-testid="contrib-purpose"
              className="a2a-textarea"
              rows={3}
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
            />
          </div>

          <div className="a2a-grid-2">
            <div className="a2a-field">
              <label className="a2a-label" htmlFor="contrib-country">
                {t("catalog.filter.country")}
              </label>
              <select
                id="contrib-country"
                className="a2a-select"
                value={jurisdiction}
                onChange={(e) => setJurisdiction(e.target.value)}
              >
                <option value="GLOBAL">{t("catalog.country.GLOBAL")}</option>
                <option value="US">{t("catalog.country.US")}</option>
                <option value="CN">{t("catalog.country.CN")}</option>
                <option value="JP">{t("catalog.country.JP")}</option>
                <option value="ES">{t("catalog.country.ES")}</option>
              </select>
            </div>

            <div className="a2a-field">
              <label className="a2a-label" htmlFor="contrib-category">
                {t("catalog.filter.category")}
              </label>
              <select
                id="contrib-category"
                className="a2a-select"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                <option value="hr">{t("catalog.category.hr")}</option>
                <option value="visa">{t("catalog.category.visa")}</option>
                <option value="tax">{t("catalog.category.tax")}</option>
                <option value="court">{t("catalog.category.court")}</option>
                <option value="disclosure">{t("catalog.category.disclosure")}</option>
                <option value="procurement">{t("catalog.category.procurement")}</option>
                <option value="finance">{t("catalog.category.finance")}</option>
                <option value="education">{t("catalog.category.education")}</option>
                <option value="community">{t("catalog.category.community")}</option>
                <option value="medical">{t("catalog.category.medical")}</option>
                <option value="immigration">{t("catalog.category.immigration")}</option>
              </select>
            </div>
          </div>

          <div className="a2a-grid-2">
            <div className="a2a-field">
              <label className="a2a-label" htmlFor="contrib-lang">
                {t("catalog.filter.lang")}
              </label>
              <select
                id="contrib-lang"
                className="a2a-select"
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
              >
                <option value="zh-CN">简体中文</option>
                <option value="en">English</option>
                <option value="ja">日本語</option>
                <option value="es">Español</option>
              </select>
            </div>

            <div className="a2a-field">
              <label className="a2a-label" htmlFor="contrib-attribution">
                {t("catalog.contribute.attributionField")}
              </label>
              <input
                id="contrib-attribution"
                type="text"
                className="a2a-input"
                value={attribution}
                onChange={(e) => setAttribution(e.target.value)}
              />
            </div>
          </div>

          <div className="a2a-field">
            <label className="a2a-label" htmlFor="contrib-url">
              {t("catalog.contribute.sourceUrlField")}
              {kind === "source_url" ? ` (${t("common.required")})` : ` (${t("common.optional")})`}
            </label>
            <input
              id="contrib-url"
              data-testid="contrib-source-url"
              type="url"
              className="a2a-input a2a-mono"
              placeholder="https://..."
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
            />
          </div>

          <p className="a2a-small">{t("catalog.contribute.licenseField")}</p>
        </div>
      ) : null}

      {step === "preview" && preview ? (
        <div className="a2a-stack" data-testid="contrib-preview-step">
          <p className="a2a-small" style={{ fontWeight: 600 }}>
            {t("catalog.contribute.stepPreview")}
          </p>
          <AlertBanner
            tone="info"
            title={t("catalog.contribute.previewNotice", {
              origin: preview.targetServiceOrigin,
            })}
          >
            <p className="a2a-small a2a-mono">
              {t("catalog.contribute.strippedKeys", {
                keys: preview.strippedPrivateKeys.join(", "),
              })}
            </p>
          </AlertBanner>

          <pre className="a2a-code-preview" data-testid="contrib-outbound-json">
            {JSON.stringify(preview.publicFields, null, 2)}
          </pre>

          <label className="a2a-label" style={{ cursor: "pointer" }}>
            <input
              type="checkbox"
              data-testid="contrib-confirm-checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              style={{ width: "22px", height: "22px" }}
            />
            <span>{t("catalog.contribute.confirmCheckbox")}</span>
          </label>
        </div>
      ) : null}

      {step === "receipt" && receipt ? (
        <div className="a2a-stack" data-testid="contrib-receipt-step">
          <AlertBanner tone="success" role="status" title={t("catalog.contribute.receiptTitle")}>
            <div className="a2a-row">
              <ContributionStatusBadge status={receipt.status} />
              <span className="a2a-mono a2a-small">
                {t("catalog.contribute.receiptMeta", {
                  id: receipt.contributionId,
                  revision: receipt.revision,
                  status: t(`contribution.status.${receipt.status}`),
                })}
              </span>
            </div>
          </AlertBanner>
        </div>
      ) : null}
    </Modal>
  );
}
