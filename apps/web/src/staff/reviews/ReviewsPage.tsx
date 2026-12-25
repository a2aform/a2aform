// A2A Form · G05 · Community Content Moderation Workbench (9 review queues, structure & scan status,
// source & license evidence, revision diff, duplicate candidates, risk prompts, hard self-review block
// SELF_REVIEW_FORBIDDEN, and hard non-CLEAN file safety scan publish block).
import { useCallback, useEffect, useState } from "react";
import { useI18n } from "../../lib/i18n.tsx";
import { adminRequest, isFailure } from "../admin-editor/model.ts";
import { g05Text } from "../g05-i18n.ts";
import "../builder/builder.css";

const QUEUE_BUCKETS = [
  "pending",
  "needs_info",
  "license_check",
  "duplicate",
  "sensitive_risk",
  "approved",
  "rejected",
  "delisted",
  "reports",
] as const;
type QueueBucket = (typeof QUEUE_BUCKETS)[number];

interface ModerationQueueItem {
  contributionId: string;
  contributorId: string;
  revision: number;
  kind: string;
  status: string;
  title: string;
  purpose: string;
  jurisdiction: string;
  category: string;
  language: string;
  attribution?: string;
  sourceUrl?: string;
  license?: { spdxId?: string; reusePolicy?: string; officialIntakeAuthorized?: boolean };
  scanStatus: "NOT_REQUIRED" | "PENDING" | "CLEAN" | "REJECTED" | "UNAVAILABLE";
  duplicateCandidates?: { id: string; title: string; reason: string }[];
  riskFlags?: string[];
  selfReviewBlocked?: boolean;
  latestFeedback?: string;
  blankDefinition?: Record<string, unknown>;
}

interface ReportItem {
  reportId: string;
  targetId: string;
  reporterId: string;
  reason: string;
  status: string;
  createdAt: string;
}

export interface ReviewsPageProps {
  reviewId?: string;
  onNavigate?: (to: string) => void;
}

export function ReviewsPage({ reviewId, onNavigate }: ReviewsPageProps) {
  const { locale } = useI18n();
  const gt = (key: string, vars?: Record<string, string | number>) => g05Text(locale, key, vars);

  const [bucket, setBucket] = useState<QueueBucket>("pending");
  const [items, setItems] = useState<ModerationQueueItem[]>([]);
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(reviewId ?? null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadQueue = useCallback(async (targetBucket: QueueBucket) => {
    setError(null);
    try {
      const res = await adminRequest<{ items?: ModerationQueueItem[]; reports?: ReportItem[] }>(
        "GET",
        `/api/v1/reviews?bucket=${encodeURIComponent(targetBucket)}`,
        { locale },
      );
      setItems(res.items ?? []);
      setReports(res.reports ?? []);
      if (res.items && res.items.length > 0) {
        setSelectedId((prev) => prev ?? res.items![0]!.contributionId);
      }
    } catch (e) {
      setError(isFailure(e) ? `${e.code}: ${e.message}` : "Failed to load moderation queue.");
    }
  }, [locale]);

  useEffect(() => {
    void loadQueue(bucket);
  }, [bucket, loadQueue]);

  const selected = items.find((i) => i.contributionId === selectedId) ?? items[0] ?? null;
  const scanBlocked = Boolean(selected && selected.scanStatus !== "NOT_REQUIRED" && selected.scanStatus !== "CLEAN");
  const selfBlocked = Boolean(selected?.selfReviewBlocked);

  const decide = async (decision: "APPROVE" | "REQUEST_CHANGES" | "REJECT" | "DELIST") => {
    if (!selected) return;
    if (!reason.trim()) {
      setError(gt("g05.review.reasonLabel"));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await adminRequest<{ status: string; publishedCatalogId?: string }>(
        "POST",
        `/api/v1/reviews/${encodeURIComponent(selected.contributionId)}/decisions`,
        {
          body: {
            reviewedRevision: selected.revision,
            decision,
            reason: reason.trim(),
          },
          locale,
        },
      );
      setNotice(`${selected.contributionId} -> ${res.status}${res.publishedCatalogId ? ` (${res.publishedCatalogId})` : ""}`);
      setReason("");
      await loadQueue(bucket);
    } catch (e) {
      setError(isFailure(e) ? `${e.code}: ${e.message}` : "Decision failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="g05-shell" data-testid="g05-reviews-page">
      <header className="g05-topbar">
        <h1 style={{ margin: 0, fontSize: 20 }}>{gt("g05.review.title")}</h1>
        {onNavigate ? (
          <div className="g05-topbar-group">
            <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" onClick={() => onNavigate("/builder")}>
              {gt("g05.nav.builder")}
            </button>
            <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" onClick={() => onNavigate("/contributions")}>
              {gt("g05.nav.contributions")}
            </button>
            <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" onClick={() => onNavigate("/staff")}>
              {gt("g05.nav.inbox")}
            </button>
          </div>
        ) : null}
      </header>

      {/* 9 Moderation Queue Tabs */}
      <div className="g05-tabs" role="tablist" data-testid="g05-review-buckets">
        {QUEUE_BUCKETS.map((b) => (
          <button
            key={b}
            type="button"
            role="tab"
            data-testid={`g05-review-bucket-${b}`}
            className="g05-tab-btn"
            aria-selected={bucket === b}
            onClick={() => {
              setBucket(b);
              setSelectedId(null);
            }}
          >
            {gt(`g05.review.q.${b}`)}
          </button>
        ))}
      </div>

      {error ? (
        <div role="alert" className="a2a-alert a2a-alert-danger" data-testid="g05-review-error">
          <div className="a2a-row-between">
            <div className="a2a-alert-body">{error}</div>
            <a
              className="a2a-btn a2a-btn-primary a2a-btn-sm"
              href={`/auth/login?returnTo=${encodeURIComponent("/reviews")}&lang=${encodeURIComponent(locale)}`}
            >
              {locale === "en" ? "Sign in" : locale === "ja" ? "ログイン" : locale === "es" ? "Iniciar sesión" : "登录审核账号"} →
            </a>
          </div>
        </div>
      ) : null}
      {notice ? (
        <div role="status" className="a2a-alert a2a-alert-success" data-testid="g05-review-notice">
          <div className="a2a-alert-body">{notice}</div>
        </div>
      ) : null}

      {bucket === "reports" ? (
        <section className="g05-panel" data-testid="g05-review-reports">
          <h2>{gt("g05.review.q.reports")} ({reports.length})</h2>
          {reports.length === 0 ? (
            <p className="a2a-help">
              {locale === "en" ? "No open reports." : locale === "ja" ? "未処理の報告はありません。" : locale === "es" ? "No hay reportes abiertos." : "当前暂无待处理的举报记录。"}
            </p>
          ) : (
            <ul>
              {reports.map((r) => (
                <li key={r.reportId}>
                  <code>{r.targetId}</code> · {r.reason} · <span className="g05-pill warn">{r.status}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <div className="g05-review-grid">
          <aside className="g05-panel" data-testid="g05-review-list">
            {items.length === 0 ? (
              <p className="a2a-help">
                {locale === "en" ? "Queue is empty." : locale === "ja" ? "キューは空です。" : locale === "es" ? "La cola está vacía." : "当前审核队列为空。"}
              </p>
            ) : (
              items.map((item) => (
                <div
                  key={item.contributionId}
                  className={`g05-canvas-item ${selected?.contributionId === item.contributionId ? "selected" : ""}`}
                  data-testid={`g05-review-item-${item.contributionId}`}
                  onClick={() => setSelectedId(item.contributionId)}
                >
                  <strong>{item.title}</strong>
                  <div className="a2a-small">
                    <code>{item.contributionId}</code> · rev {item.revision} · {item.kind}
                  </div>
                  <div className="g05-topbar-group" style={{ marginTop: 4 }}>
                    <span className="g05-pill info">{item.status}</span>
                    <span className={`g05-pill ${item.scanStatus === "CLEAN" || item.scanStatus === "NOT_REQUIRED" ? "ok" : "danger"}`}>
                      Scan: {item.scanStatus}
                    </span>
                    {item.selfReviewBlocked ? <span className="g05-pill danger">SELF-REVIEW</span> : null}
                  </div>
                </div>
              ))
            )}
          </aside>

          <section className="g05-panel" data-testid="g05-review-detail">
            {!selected ? (
              <p className="a2a-help">
                {locale === "en"
                  ? "Select a contribution to inspect structure, license, scan status, duplicates, and risks."
                  : locale === "ja"
                    ? "左のリストから投稿を選択して構造・ライセンス・スキャン状態を審査してください。"
                    : locale === "es"
                      ? "Seleccione una contribución para revisar estructura, licencia y seguridad."
                      : "请从左侧队列选择一条投稿，核查字段结构、开源许可、安全扫描状态与重复风险。"}
              </p>
            ) : (
              <>
                <h2 style={{ marginTop: 0 }}>
                  {selected.title} · <code>{selected.contributionId}</code> (rev {selected.revision})
                </h2>
                <p>{selected.purpose}</p>
                <p className="a2a-small">
                  Author: <code>{selected.contributorId}</code> · License: <code>{selected.license?.spdxId ?? "—"}</code> ({selected.license?.reusePolicy}) ·{" "}
                  Scan: <strong>{selected.scanStatus}</strong>
                  {selected.sourceUrl ? <> · Source: <a href={selected.sourceUrl} target="_blank" rel="noreferrer">{selected.sourceUrl}</a></> : null}
                </p>

                {selfBlocked ? (
                  <div role="alert" className="a2a-alert a2a-alert-danger" data-testid="g05-self-review-alert">
                    <div className="a2a-alert-body">{gt("g05.review.selfBlocked")}</div>
                  </div>
                ) : null}

                {scanBlocked ? (
                  <div role="alert" className="a2a-alert a2a-alert-danger" data-testid="g05-scan-blocked-alert">
                    <div className="a2a-alert-body">{gt("g05.review.scanBlocked")}</div>
                  </div>
                ) : null}

                {selected.riskFlags && selected.riskFlags.length > 0 ? (
                  <div className="a2a-alert a2a-alert-attention">
                    <div className="a2a-alert-body">Risk flags: <code>{selected.riskFlags.join(", ")}</code></div>
                  </div>
                ) : null}

                {selected.duplicateCandidates && selected.duplicateCandidates.length > 0 ? (
                  <div className="a2a-alert a2a-alert-attention">
                    <div className="a2a-alert-body">
                      Duplicate candidates: {selected.duplicateCandidates.map((d) => `${d.id} (${d.reason})`).join(", ")}
                    </div>
                  </div>
                ) : null}

                {selected.blankDefinition ? (
                  <pre className="g05-code-pre">{JSON.stringify(selected.blankDefinition, null, 2)}</pre>
                ) : null}

                <div className="a2a-field" style={{ marginTop: 12 }}>
                  <label className="a2a-label" htmlFor="g05-review-reason">{gt("g05.review.reasonLabel")}</label>
                  <textarea
                    id="g05-review-reason"
                    data-testid="g05-review-reason"
                    className="a2a-textarea"
                    rows={3}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </div>
                <div className="g05-topbar-group">
                  <button
                    type="button"
                    className="a2a-btn a2a-btn-primary"
                    data-testid="g05-review-approve"
                    disabled={busy || selfBlocked || scanBlocked}
                    onClick={() => void decide("APPROVE")}
                  >
                    {gt("g05.review.approve")}
                  </button>
                  <button
                    type="button"
                    className="a2a-btn a2a-btn-secondary"
                    data-testid="g05-review-request-changes"
                    disabled={busy || selfBlocked}
                    onClick={() => void decide("REQUEST_CHANGES")}
                  >
                    {gt("g05.review.requestChanges")}
                  </button>
                  <button
                    type="button"
                    className="a2a-btn a2a-btn-danger"
                    data-testid="g05-review-reject"
                    disabled={busy || selfBlocked}
                    onClick={() => void decide("REJECT")}
                  >
                    {gt("g05.review.reject")}
                  </button>
                  <button
                    type="button"
                    className="a2a-btn a2a-btn-danger"
                    data-testid="g05-review-delist"
                    disabled={busy || selfBlocked}
                    onClick={() => void decide("DELIST")}
                  >
                    {gt("g05.review.delist")}
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
