// A2A Form · G05 · Active Community Contribution Workflow with Mandatory Outbound Allowlist Preview
// (EX-08, EX-09, EX-10), 8 contribution kinds, 10 lifecycle statuses, zero-request Cancel,
// revision resubmission under the same contributionId, and clear separation from official case receipts.
import { useMemo, useState } from "react";
import {
  CONTRIBUTION_KIND_LIST,
  onboardingBuilderTemplate,
  sanitizeContributionOutbound,
  type ContributionKindValue,
  type ContributionStatusValue,
  type SanitizedOutboundPreview,
} from "../../../../../packages/forms/src/index.ts";
import { useI18n } from "../../lib/i18n.tsx";
import { adminRequest, isFailure } from "../admin-editor/model.ts";
import { g05Text } from "../g05-i18n.ts";
import "../builder/builder.css";

interface TrackedContribution {
  contributionId: string;
  receiptKind: "COMMUNITY_CONTRIBUTION_RECEIPT";
  revision: number;
  kind: ContributionKindValue;
  status: ContributionStatusValue;
  title: string;
  latestFeedback?: string;
  submittedAt: string;
}

export interface ContributionsPageProps {
  contributionId?: string;
  onNavigate?: (to: string) => void;
}

export function ContributionsPage({ contributionId, onNavigate }: ContributionsPageProps) {
  const { locale } = useI18n();
  const gt = (key: string, vars?: Record<string, string | number>) => g05Text(locale, key, vars);

  const [kind, setKind] = useState<ContributionKindValue>("blank_template");
  const [title, setTitle] = useState("新员工入职标准空白模板");
  const [purpose, setPurpose] = useState("面向企业的通用入职信息与设备领用空白表单");
  const [jurisdiction, setJurisdiction] = useState("GLOBAL");
  const [language, setLanguage] = useState("zh-CN");
  const [category, setCategory] = useState("hr");
  const [attribution, setAttribution] = useState("A2A Form Community Author");
  const [sourceUrl, setSourceUrl] = useState("");
  const [spdxId, setSpdxId] = useState("Apache-2.0");
  const [versionNotes, setVersionNotes] = useState("Initial sanitized blank template");

  const [preview, setPreview] = useState<SanitizedOutboundPreview | null>(null);
  const [confirmedOutbound, setConfirmedOutbound] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [items, setItems] = useState<TrackedContribution[]>([]);

  const [revisionNote, setRevisionNote] = useState("");

  const sampleDoc = useMemo(() => onboardingBuilderTemplate("community-onboarding"), []);

  const buildRawInput = () => ({
    kind,
    title,
    purpose,
    jurisdiction,
    language,
    category,
    attribution,
    ...(sourceUrl.trim() ? { sourceUrl: sourceUrl.trim() } : {}),
    versionNotes,
    license: {
      spdxId: spdxId.trim() || undefined,
      attribution,
      reusePolicy: kind === "source_url" ? ("index_only" as const) : ("blank_redistributable" as const),
      indexAllowed: true,
      redistributeOriginalAllowed: kind !== "source_url",
      templateReuseAllowed: kind !== "source_url",
      derivativeAllowed: kind !== "source_url",
      translationAllowed: true,
      officialIntakeAuthorized: false as const,
    },
    ...(kind === "blank_template" || kind === "new_version" ? { blankDefinition: sampleDoc } : {}),
  });

  /** Pure local outbound allowlist preview — sends ZERO network requests until user confirms (EX-08). */
  const handleGeneratePreview = () => {
    setError(null);
    setNotice(null);
    setConfirmedOutbound(false);
    setPreview(sanitizeContributionOutbound(buildRawInput()));
  };

  /** Canceling preview clears state and guarantees ZERO requests were sent (EX-08). */
  const handleCancelPreview = () => {
    setPreview(null);
    setConfirmedOutbound(false);
    setNotice(gt("g05.contrib.cancelBtn"));
  };

  const handleConfirmSubmit = async () => {
    if (!preview || !preview.safeToSubmit || !confirmedOutbound) return;
    setSubmitting(true);
    setError(null);
    try {
      const payload = {
        kind: preview.kind,
        confirmedOutbound: true as const,
        ...preview.publicFields,
        ...(preview.blankDefinition ? { blankDefinition: preview.blankDefinition } : {}),
      };
      const receipt = await adminRequest<{
        contributionId: string;
        revision: number;
        status: ContributionStatusValue;
        submittedAt: string;
      }>("POST", "/api/v1/contributions", { body: payload, locale });
      setItems((prev) => [
        {
          contributionId: receipt.contributionId,
          receiptKind: "COMMUNITY_CONTRIBUTION_RECEIPT",
          revision: receipt.revision,
          kind: preview.kind,
          status: receipt.status,
          title: preview.publicFields.title,
          submittedAt: receipt.submittedAt,
        },
        ...prev,
      ]);
      setPreview(null);
      setConfirmedOutbound(false);
      setNotice(`${gt("g05.contrib.receiptBadge")}: ${receipt.contributionId} (rev ${receipt.revision})`);
    } catch (e) {
      setError(isFailure(e) ? `${e.code}: ${e.message}` : "Contribution submission failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleResubmitRevision = async (item: TrackedContribution) => {
    setError(null);
    try {
      const updated = await adminRequest<{ revision: number; status: ContributionStatusValue }>(
        "POST",
        `/api/v1/contributions/${encodeURIComponent(item.contributionId)}/revisions`,
        {
          body: {
            expectedRevision: item.revision,
            versionNotes: revisionNote.trim() || "Addressed moderation feedback",
          },
          locale,
        },
      );
      setItems((prev) =>
        prev.map((x) =>
          x.contributionId === item.contributionId ? { ...x, revision: updated.revision, status: updated.status } : x,
        ),
      );
      setRevisionNote("");
      setNotice(`${item.contributionId} -> revision ${updated.revision} (${updated.status})`);
    } catch (e) {
      setError(isFailure(e) ? `${e.code}: ${e.message}` : "Resubmission failed.");
    }
  };

  const handleWithdraw = async (item: TrackedContribution) => {
    setError(null);
    try {
      const updated = await adminRequest<{ revision: number; status: ContributionStatusValue }>(
        "POST",
        `/api/v1/contributions/${encodeURIComponent(item.contributionId)}/withdraw`,
        { body: { expectedRevision: item.revision, reason: "Withdrawn by contributor" }, locale },
      );
      setItems((prev) =>
        prev.map((x) =>
          x.contributionId === item.contributionId ? { ...x, revision: updated.revision, status: updated.status } : x,
        ),
      );
    } catch (e) {
      setError(isFailure(e) ? `${e.code}: ${e.message}` : "Withdraw failed.");
    }
  };

  return (
    <div className="g05-shell" data-testid="g05-contributions-page">
      <header className="g05-topbar">
        <div>
          <h1 style={{ margin: 0, fontSize: 20 }}>{gt("g05.contrib.title")}</h1>
          <p className="a2a-small" style={{ margin: "4px 0 0" }}>{gt("g05.contrib.subtitle")}</p>
        </div>
        {onNavigate ? (
          <div className="g05-topbar-group">
            <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" onClick={() => onNavigate("/builder")}>
              {gt("g05.nav.builder")}
            </button>
            <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" onClick={() => onNavigate("/reviews")}>
              {gt("g05.nav.reviews")}
            </button>
          </div>
        ) : null}
      </header>

      {contributionId ? (
        <div className="a2a-alert a2a-alert-info">
          <div className="a2a-alert-body">Tracking contribution: <code>{contributionId}</code></div>
        </div>
      ) : null}
      {error ? (
        <div role="alert" className="a2a-alert a2a-alert-danger" data-testid="g05-contrib-error">
          <div className="a2a-alert-body">{error}</div>
        </div>
      ) : null}
      {notice ? (
        <div role="status" className="a2a-alert a2a-alert-success" data-testid="g05-contrib-notice">
          <div className="a2a-alert-body">{notice}</div>
        </div>
      ) : null}

      {/* Step 1: Compose Contribution */}
      <section className="g05-panel">
        <div className="admin-grid-3">
          <div className="a2a-field">
            <label className="a2a-label" htmlFor="g05-contrib-kind">{gt("g05.contrib.kind")}</label>
            <select
              id="g05-contrib-kind"
              data-testid="g05-contrib-kind"
              className="a2a-select"
              value={kind}
              onChange={(e) => setKind(e.target.value as ContributionKindValue)}
            >
              {CONTRIBUTION_KIND_LIST.map((k) => (
                <option key={k} value={k}>{gt(`g05.contrib.kind.${k}`)}</option>
              ))}
            </select>
          </div>
          <div className="a2a-field">
            <label className="a2a-label" htmlFor="g05-contrib-title">
              {locale === "en" ? "Title" : locale === "ja" ? "タイトル" : locale === "es" ? "Título" : "模板或资源标题"}
            </label>
            <input id="g05-contrib-title" className="a2a-input" data-testid="g05-contrib-title" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="a2a-field">
            <label className="a2a-label" htmlFor="g05-contrib-jurisdiction">
              {locale === "en" ? "Region / Category / Lang" : locale === "ja" ? "地域 / 分類 / 言語" : locale === "es" ? "Región / Categoría / Idioma" : "国家地区 / 分类 / 语言"}
            </label>
            <div className="g05-topbar-group">
              <input id="g05-contrib-jurisdiction" aria-label="Jurisdiction" className="a2a-input" style={{ width: 90 }} value={jurisdiction} onChange={(e) => setJurisdiction(e.target.value)} />
              <input aria-label="Category" className="a2a-input" style={{ width: 90 }} value={category} onChange={(e) => setCategory(e.target.value)} />
              <input aria-label="Language" className="a2a-input" style={{ width: 90 }} value={language} onChange={(e) => setLanguage(e.target.value)} />
            </div>
          </div>
        </div>
        <div className="admin-grid-3">
          <div className="a2a-field">
            <label className="a2a-label" htmlFor="g05-contrib-purpose">
              {locale === "en" ? "Purpose" : locale === "ja" ? "用途説明" : locale === "es" ? "Propósito" : "适用场景与用途"}
            </label>
            <input id="g05-contrib-purpose" className="a2a-input" value={purpose} onChange={(e) => setPurpose(e.target.value)} />
          </div>
          <div className="a2a-field">
            <label className="a2a-label" htmlFor="g05-contrib-attr">
              {locale === "en" ? "Attribution & License" : locale === "ja" ? "署名とライセンス" : locale === "es" ? "Autoría y licencia" : "作者署名与开源许可"}
            </label>
            <div className="g05-topbar-group">
              <input id="g05-contrib-attr" className="a2a-input" value={attribution} onChange={(e) => setAttribution(e.target.value)} />
              <input aria-label="SPDX License" className="a2a-input" style={{ width: 120 }} value={spdxId} onChange={(e) => setSpdxId(e.target.value)} />
            </div>
          </div>
          <div className="a2a-field">
            <label className="a2a-label" htmlFor="g05-contrib-url">
              {locale === "en" ? "Public Source URL (HTTPS)" : locale === "ja" ? "公開元 URL (HTTPS)" : locale === "es" ? "URL pública (HTTPS)" : "公开来源链接 (HTTPS)"}
            </label>
            <input id="g05-contrib-url" className="a2a-input" placeholder="https://…" value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} />
          </div>
        </div>
        <div className="a2a-field">
          <label className="a2a-label" htmlFor="g05-contrib-notes">
            {locale === "en" ? "Version Notes" : locale === "ja" ? "更新メモ" : locale === "es" ? "Notas de versión" : "版本与变更说明"}
          </label>
          <input id="g05-contrib-notes" className="a2a-input" value={versionNotes} onChange={(e) => setVersionNotes(e.target.value)} />
        </div>
        <button type="button" className="a2a-btn a2a-btn-primary" data-testid="g05-contrib-preview-btn" onClick={handleGeneratePreview}>
          {gt("g05.contrib.previewBtn")}
        </button>
      </section>

      {/* Step 2: Mandatory Outbound Allowlist Preview & Explicit Confirmation (EX-08) */}
      {preview ? (
        <section className="g05-panel" data-testid="g05-outbound-preview">
          <h2>
            {locale === "en" ? "Outbound Allowlist Preview → " : "出站安全脱敏预览 → "}
            <code>{preview.targetServiceOrigin}</code>
          </h2>
          {preview.safetyFindings.length > 0 ? (
            <ul data-testid="g05-outbound-findings">
              {preview.safetyFindings.map((f, idx) => (
                <li key={idx} style={{ color: f.severity === "BLOCKING" ? "#9d2235" : "#7b4700" }}>
                  <strong>{f.code}</strong> ({f.path}): {f.detail}
                </li>
              ))}
            </ul>
          ) : null}
          {preview.strippedPrivateKeys.length > 0 ? (
            <div className="a2a-alert a2a-alert-attention" data-testid="g05-stripped-keys">
              <div className="a2a-alert-body">
                <strong>{gt("g05.contrib.strippedTitle")}:</strong>{" "}
                <code>{preview.strippedPrivateKeys.join(", ")}</code>
              </div>
            </div>
          ) : null}
          <pre className="g05-code-pre">{JSON.stringify(preview.publicFields, null, 2)}</pre>
          <label className="admin-check">
            <input
              type="checkbox"
              data-testid="g05-contrib-confirm-checkbox"
              checked={confirmedOutbound}
              onChange={(e) => setConfirmedOutbound(e.target.checked)}
            />
            {gt("g05.contrib.confirmCheck")}
          </label>
          <div className="g05-topbar-group" style={{ marginTop: 10 }}>
            <button type="button" className="a2a-btn a2a-btn-secondary" data-testid="g05-contrib-cancel-btn" onClick={handleCancelPreview}>
              {gt("g05.contrib.cancelBtn")}
            </button>
            <button
              type="button"
              className="a2a-btn a2a-btn-primary"
              data-testid="g05-contrib-submit-btn"
              disabled={!preview.safeToSubmit || !confirmedOutbound || submitting}
              onClick={() => void handleConfirmSubmit()}
            >
              {gt("g05.contrib.submitBtn")}
            </button>
          </div>
        </section>
      ) : null}

      {/* Step 3: Contribution Receipts & Resubmission */}
      <section className="g05-panel" data-testid="g05-contrib-list">
        <h2>
          {locale === "en"
            ? `My Contributions (${items.length})`
            : locale === "ja"
              ? `投稿履歴 (${items.length})`
              : locale === "es"
                ? `Mis contribuciones (${items.length})`
                : `我的投稿记录 (${items.length})`}
        </h2>
        {items.length === 0 ? (
          <p className="a2a-help">
            {locale === "en"
              ? "No submitted contributions yet."
              : locale === "ja"
                ? "まだ投稿記録はありません。"
                : locale === "es"
                  ? "Aún no hay contribuciones enviadas."
                  : "暂无已提交的社区投稿记录。"}
          </p>
        ) : (
          items.map((item) => (
            <div key={item.contributionId} className="g05-canvas-item" data-testid={`g05-contrib-row-${item.contributionId}`}>
              <div className="g05-canvas-item-head">
                <div>
                  <strong>{item.title}</strong> · <code>{item.contributionId}</code> · rev {item.revision}{" "}
                  <span className="g05-pill info">{gt("g05.contrib.receiptBadge")}</span>
                </div>
                <span className="g05-pill ok">{item.status}</span>
              </div>
              {item.latestFeedback ? <p className="a2a-small">Feedback: {item.latestFeedback}</p> : null}
              <div className="g05-topbar-group" style={{ marginTop: 8 }}>
                {item.status === "CHANGES_REQUESTED" ? (
                  <>
                    <input
                      className="a2a-input"
                      style={{ width: 240 }}
                      placeholder="Revision notes…"
                      value={revisionNote}
                      onChange={(e) => setRevisionNote(e.target.value)}
                    />
                    <button type="button" className="a2a-btn a2a-btn-primary a2a-btn-sm" onClick={() => void handleResubmitRevision(item)}>
                      {gt("g05.contrib.resubmit")}
                    </button>
                  </>
                ) : null}
                {item.status !== "WITHDRAWN" && item.status !== "PUBLISHED" ? (
                  <button type="button" className="a2a-btn a2a-btn-danger a2a-btn-sm" onClick={() => void handleWithdraw(item)}>
                    {gt("g05.contrib.withdraw")}
                  </button>
                ) : null}
              </div>
            </div>
          ))
        )}
      </section>
    </div>
  );
}
