import { useCallback, useEffect, useState } from "react";
import { LOCALE_DICTIONARIES } from "../i18n";
import { useI18n } from "../lib/i18n.tsx";
import {
  pickLocalized,
  staffCorrectionStateLabel,
  staffCorrectionTargetLabel,
  staffDateTime,
  staffFieldLabel,
  staffFieldInfo,
  staffFieldValue,
  staffFormTitle,
  staffGroupItems,
  staffStatusLabel,
  withLangQuery,
  type StaffFormInfo,
} from "./staff-labels.ts";
import { localizeCorrectionReason } from "../../../../packages/forms/src/correction-reason.ts";
import { g05Text } from "./g05-i18n.ts";

interface StaffCaseSummary {
  caseId: string;
  slug: string;
  applicantId: string;
  /** Round 20: human-readable applicant chosen by the server; absent on older servers. */
  applicantName?: string;
  applicantNameSource?: string;
  status: string;
  reviewStatus?: string;
  submittedAt?: string;
  form?: StaffFormInfo;
  version: number;
  updatedAt: string;
  submissionCount?: number;
  assignedReviewerId?: string;
}

interface StaffCaseDetail {
  caseId: string;
  slug?: string;
  formVersion: number;
  applicantId: string;
  status: string;
  version: number;
  updatedAt: string;
  fields?: Record<string, unknown>;
  attachments?: Array<{ key: string; attachmentId: string; fileName: string; mediaType?: string }>;
  receipts?: Array<{ receiptId: string; version: number; submittedAt: string }>;
  submissions?: Array<{
    receiptId: string;
    version: number;
    submittedAt: string;
    fields: Record<string, unknown>;
    attachments: Array<{ key: string; attachmentId: string; fileName: string }>;
  }>;
  corrections?: Array<{
    correctionId: string;
    keys: string[];
    reason: string;
    state: string;
    reviewerId: string;
  }>;
  /** Round 24: all corrections, oldest first; absent on older servers. */
  correctionHistory?: StaffCorrectionHistoryItem[];
  form?: StaffFormInfo;
}

interface StaffCorrection {
  correctionId: string;
  keys: string[];
  reason: string;
  state: string;
  reviewerId: string;
}

/** Round 24: one entry of the staff case detail correction history (open and closed). */
interface StaffCorrectionHistoryItem extends StaffCorrection {
  sourceVersion?: number;
  createdAt?: string;
  escalatedAt?: string;
  closedAt?: string;
  closureKind?: string;
  resolutionNote?: string;
}

interface AdminFormItem {
  formId: string;
  slug: string;
  enabled: boolean;
  mcpEnabled: boolean;
  a2aEnabled: boolean;
  latestVersion?: number;
}

function makeIdemKey(prefix: string): string {
  const rand = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
    : Math.random().toString(36).slice(2, 14);
  return `${prefix}-${Date.now()}-${rand}`;
}

// Relocation keys, used only when the submitted snapshot has no field or attachment keys.
const DEFAULT_CORRECTION_KEYS = [
  "signedProof",
  "leasePages",
  "applicantName",
  "employeeNo",
  "leaseNo",
  "moveInDate",
  "monthlyRent",
  "city",
  "bankAccountLast4",
];

/**
 * Correction targets offered to the reviewer: the field and attachment keys of the submitted
 * snapshot of this case's own form, so generic forms are not limited to the relocation keys.
 */
export function correctionKeyOptions(detail: Pick<StaffCaseDetail, "fields" | "attachments">): string[] {
  const keys = new Set<string>();
  for (const key of Object.keys(detail.fields ?? {})) keys.add(key);
  for (const att of detail.attachments ?? []) {
    if (!att.key) continue;
    // Repeated group item attachments (groupKey[i].childKey) are already expanded under their group key.
    const bracket = att.key.indexOf("[");
    if (bracket > 0 && keys.has(att.key.slice(0, bracket))) continue;
    keys.add(att.key);
  }
  return keys.size > 0 ? [...keys] : [...DEFAULT_CORRECTION_KEYS];
}

/**
 * Round 24: the correction history to show. Newer servers return every correction (open and closed)
 * in corrections; older servers only returned the open one as correction, which is kept as fallback.
 */
function correctionHistoryOf(detail: Pick<StaffCaseDetail, "corrections" | "correctionHistory">): StaffCorrectionHistoryItem[] {
  return detail.correctionHistory ?? detail.corrections ?? [];
}

export function StaffConsoleApp({
  view,
  caseId,
  slug,
  onNavigate,
}: {
  view: "staff-queue" | "staff-case" | "admin-forms" | "admin-form";
  caseId?: string;
  slug?: string;
  onNavigate: (to: string) => void;
}) {
  const { locale, t } = useI18n();
  const hasKey = (key: string) => Boolean(LOCALE_DICTIONARIES[locale]?.[key] ?? LOCALE_DICTIONARIES["zh-CN"]?.[key]);
  const go = (to: string) => onNavigate(withLangQuery(to, typeof window !== "undefined" ? window.location.search : ""));
  const [csrfToken, setCsrfToken] = useState<string>("");
  const [principalId, setPrincipalId] = useState<string>("");
  const [cases, setCases] = useState<StaffCaseSummary[]>([]);
  const [detail, setDetail] = useState<StaffCaseDetail | null>(null);
  const [forms, setForms] = useState<AdminFormItem[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [reason, setReason] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [slugFilter, setSlugFilter] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const filteredCases = cases.filter((c) => {
    const st = c.status || c.reviewStatus || "";
    if (statusFilter && st !== statusFilter) return false;
    if (slugFilter && c.slug !== slugFilter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const hay = `${c.caseId} ${c.slug} ${c.applicantId} ${c.applicantName ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const distinctSlugs = [...new Set(cases.map((c) => c.slug))];

  const loadSession = useCallback(async () => {
    const res = await fetch("/auth/session", { credentials: "same-origin" });
    if (res.ok) {
      const data = (await res.json()) as {
        authenticated: boolean;
        principalId?: string;
        csrfToken?: string;
      };
      if (data.authenticated) {
        setPrincipalId(data.principalId ?? "");
        setCsrfToken(data.csrfToken ?? "");
      }
    }
  }, []);

  const loadQueue = useCallback(async () => {
    setError(null);
    // Render the newest page first, then keep following nextCursor so every assigned
    // case stays reachable once the queue exceeds one page (no silent truncation).
    const all: StaffCaseSummary[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 1000; guard++) {
      const qs = new URLSearchParams({ limit: "100" });
      if (cursor) qs.set("cursor", cursor);
      const res = await fetch(`/api/v1/staff/inbox?${qs.toString()}`, { credentials: "same-origin" });
      if (!res.ok) {
        const text = await res.text();
        void text;
        setError(t("staffConsole.loadQueueFailed", { status: res.status }));
        return;
      }
      const data = (await res.json()) as { items?: StaffCaseSummary[]; cases?: StaffCaseSummary[]; nextCursor?: string | null };
      all.push(...(data.items ?? data.cases ?? []));
      setCases([...all]);
      cursor = data.nextCursor ?? null;
      if (!cursor) break;
    }
  }, []);

  const loadCaseDetail = useCallback(async (id: string) => {
    setError(null);
    const staffRes = await fetch(`/api/v1/reviewer/cases/${encodeURIComponent(id)}`, { credentials: "same-origin" });
    if (staffRes.ok) {
      const raw = (await staffRes.json()) as {
        caseId?: string;
        slug?: string;
        formVersion?: number;
        applicantId?: string;
        status?: string;
        caseStatus?: string;
        reviewStatus?: string;
        currentVersion?: number;
        caseVersion?: number;
        version?: number;
        updatedAt?: string;
        submittedAt?: string;
        receiptId?: string;
        fields?: Record<string, unknown>;
        attachments?: Array<{ key: string; attachmentId: string; fileName: string; mediaType?: string }>;
        receipts?: Array<{ receiptId: string; version: number; submittedAt: string }>;
        corrections?: StaffCorrectionHistoryItem[];
        correction?: StaffCorrection;
        form?: StaffFormInfo;
        snapshot?: {
          fields?: Record<string, unknown>;
          attachments?: Array<{ key: string; attachmentId: string; fileName: string; mediaType?: string }>;
        };
      };
      const snap = raw.snapshot ?? {};
      const ver = Number(raw.currentVersion ?? raw.caseVersion ?? raw.version ?? 1);
      const status = String(raw.status ?? raw.caseStatus ?? raw.reviewStatus ?? "SUBMITTED");
      setDetail({
        caseId: String(raw.caseId ?? id),
        slug: raw.slug ?? raw.form?.slug ?? "relocation",
        formVersion: Number(raw.formVersion ?? 3),
        applicantId: String(raw.applicantId ?? ""),
        status,
        version: ver,
        updatedAt: String(raw.updatedAt ?? raw.submittedAt ?? ""),
        fields: raw.fields ?? snap.fields ?? {},
        attachments: raw.attachments ?? snap.attachments ?? [],
        receipts: raw.receipts ?? (raw.receiptId ? [{ receiptId: raw.receiptId, version: ver, submittedAt: String(raw.submittedAt ?? "") }] : []),
        corrections: raw.corrections ?? (raw.correction ? [raw.correction] : []),
        ...(raw.corrections ? { correctionHistory: raw.corrections } : {}),
        form: raw.form,
      });
      return;
    }
    setError(t("staffConsole.loadCaseFailed", { caseId: id, status: staffRes.status }));
  }, []);

  const loadAdminForms = useCallback(async () => {
    setError(null);
    const res = await fetch("/api/v1/admin/forms", { credentials: "same-origin" });
    if (!res.ok) {
      await res.text();
      setError(t("staffConsole.loadQueueFailed", { status: res.status }));
      return;
    }
    const data = (await res.json()) as { items?: AdminFormItem[]; forms?: AdminFormItem[] };
    setForms(data.items ?? data.forms ?? []);
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  useEffect(() => {
    setMessage(null);
    if (view === "staff-queue") {
      void loadQueue();
    } else if (view === "staff-case" && caseId) {
      void loadCaseDetail(caseId);
    } else if (view === "admin-forms" || view === "admin-form") {
      void loadAdminForms();
    }
  }, [view, caseId, loadQueue, loadCaseDetail, loadAdminForms]);

  const toggleKey = (key: string) => {
    setSelectedKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const handleRequestCorrection = async () => {
    if (!detail) return;
    if (selectedKeys.length === 0) {
      setError(t("staffConsole.selectKey"));
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "Idempotency-Key": makeIdemKey("staff-corr"),
      };
      if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
      const res = await fetch(`/api/v1/cases/${encodeURIComponent(detail.caseId)}/corrections`, {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({
          version: detail.version,
          keys: selectedKeys,
          reason: reason.trim() || "Please replace the requested item.",
        }),
      });
      if (!res.ok) {
        await res.text();
        throw new Error(t("staffConsole.correctionFailed", { status: res.status }));
      }
      setMessage(t("staffConsole.correctionRequested", { status: staffStatusLabel("NEEDS_INFO", detail.form, t, hasKey) }));
      setSelectedKeys([]);
      await loadCaseDetail(detail.caseId);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("staffConsole.actionFailed"));
    } finally {
      setBusy(false);
    }
  };

  const handleAccept = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "Idempotency-Key": makeIdemKey("staff-accept"),
      };
      if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
      const res = await fetch(`/api/v1/cases/${encodeURIComponent(detail.caseId)}/review`, {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({ version: detail.version }),
      });
      if (!res.ok) {
        await res.text();
        throw new Error(t("staffConsole.acceptFailed", { status: res.status }));
      }
      setMessage(t("staffConsole.accepted", { status: staffStatusLabel("ACCEPTED", detail.form, t, hasKey) }));
      await loadCaseDetail(detail.caseId);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("staffConsole.actionFailed"));
    } finally {
      setBusy(false);
    }
  };

  const allStatusLabel =
    locale === "en" ? "All statuses" : locale === "ja" ? "すべての状態" : locale === "es" ? "Todos los estados" : "全部状态";
  const allFormsLabel =
    locale === "en" ? "All forms" : locale === "ja" ? "すべてのフォーム" : locale === "es" ? "Todos los formularios" : "全部表单";
  const signInHref = `/auth/login?returnTo=${encodeURIComponent("/staff")}&lang=${encodeURIComponent(locale)}`;

  return (
    <div className="a2a-wide-page">
      <div className="a2a-card">
        <div className="a2a-row-between">
          <div className="a2a-stack" style={{ gap: "4px" }}>
            <h1>{t("staffConsole.title")}</h1>
            <p className="a2a-small">
              {principalId
                ? t("nav.signedInAs", { name: principalId })
                : t("staffConsole.anonymous")}
            </p>
          </div>
          <div className="a2a-row" style={{ gap: "6px" }}>
            {!principalId ? (
              <a className="a2a-btn a2a-btn-primary a2a-btn-sm" href={signInHref}>
                {t("entry.signIn")}
              </a>
            ) : null}
            <button type="button" className="a2a-btn a2a-btn-secondary a2a-btn-sm" onClick={() => go("/staff")}>{t("staffConsole.reviewQueue")}</button>
            <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" onClick={() => go("/admin/forms")}>{t("staffConsole.adminForms")}</button>
            <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" data-testid="staff-nav-builder" onClick={() => go("/builder")}>{g05Text(locale, "g05.nav.builder")}</button>
            <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" data-testid="staff-nav-contributions" onClick={() => go("/contributions")}>{g05Text(locale, "g05.nav.contributions")}</button>
            <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" data-testid="staff-nav-reviews" onClick={() => go("/reviews")}>{g05Text(locale, "g05.nav.reviews")}</button>
            <button type="button" className="a2a-btn a2a-btn-ghost a2a-btn-sm" onClick={() => go("/f/relocation")}>{t("staffConsole.applicantForm")}</button>
          </div>
        </div>
      </div>

      {error ? (
        <div role="alert" className="a2a-alert a2a-alert-danger">
          <div className="a2a-row-between">
            <span>{error}</span>
            {!principalId ? (
              <a className="a2a-btn a2a-btn-primary a2a-btn-sm" href={signInHref}>
                {t("entry.signIn")} →
              </a>
            ) : null}
          </div>
        </div>
      ) : null}

      {message ? (
        <div role="status" className="a2a-alert a2a-alert-success">
          <div>{message}</div>
        </div>
      ) : null}

      {view === "staff-queue" ? (
        <section className="a2a-card">
          <h2>{t("staffConsole.assignedCases", { count: filteredCases.length })}</h2>
          <div className="a2a-row" data-testid="staff-inbox-toolbar">
            <input
              type="search"
              className="a2a-input"
              data-testid="staff-inbox-search"
              placeholder={g05Text(locale, "g05.staff.searchPlaceholder")}
              aria-label={g05Text(locale, "g05.staff.searchPlaceholder")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{ flex: "1 1 220px" }}
            />
            <select
              className="a2a-select"
              data-testid="staff-inbox-status-filter"
              aria-label={t("staffConsole.col.status")}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              style={{ width: "auto" }}
            >
              <option value="">{allStatusLabel}</option>
              <option value="SUBMITTED">SUBMITTED</option>
              <option value="NEEDS_INFO">NEEDS_INFO</option>
              <option value="ACCEPTED">ACCEPTED</option>
            </select>
            <select
              className="a2a-select"
              data-testid="staff-inbox-slug-filter"
              aria-label={t("staffConsole.col.form")}
              value={slugFilter}
              onChange={(e) => setSlugFilter(e.target.value)}
              style={{ width: "auto" }}
            >
              <option value="">{allFormsLabel}</option>
              {distinctSlugs.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <a href="/api/v1/staff/inbox/export?format=csv" data-testid="staff-export-csv" className="a2a-btn a2a-btn-secondary a2a-btn-sm">
              {g05Text(locale, "g05.staff.exportCsv")}
            </a>
            <a href="/api/v1/staff/inbox/export?format=json" data-testid="staff-export-json" className="a2a-btn a2a-btn-secondary a2a-btn-sm">
              {g05Text(locale, "g05.staff.exportJson")}
            </a>
          </div>
          {filteredCases.length === 0 ? (
            <p data-testid="staff-queue-empty">{t("staffConsole.emptyQueue")}</p>
          ) : (
            <div style={{ overflowX: "auto", maxWidth: "100%", WebkitOverflowScrolling: "touch" }}>
            <table style={{ width: "100%", minWidth: 640, borderCollapse: "collapse", fontSize: 14 }}>
              <thead>
                <tr style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb" }}>
                  <th style={{ padding: 8, whiteSpace: "nowrap" }}>{t("staffConsole.col.caseId")}</th>
                  <th style={{ padding: 8, whiteSpace: "nowrap" }}>{t("staffConsole.col.form")}</th>
                  <th style={{ padding: 8, whiteSpace: "nowrap" }}>{t("staffConsole.col.applicant")}</th>
                  <th style={{ padding: 8, whiteSpace: "nowrap" }}>{t("staffConsole.col.status")}</th>
                  <th style={{ padding: 8, whiteSpace: "nowrap" }}>{t("staffConsole.col.version")}</th>
                  <th style={{ padding: 8, whiteSpace: "nowrap" }}>{t("staffConsole.col.action")}</th>
                </tr>
              </thead>
              <tbody>
                {filteredCases.map((c) => (
                  <tr key={c.caseId} style={{ borderBottom: "1px solid #f3f4f6" }}>
                    <td style={{ padding: 8 }}><code>{c.caseId}</code></td>
                    <td style={{ padding: 8 }} data-form-slug={c.slug}>{c.form ? staffFormTitle(c.form, locale, c.slug) : c.slug}</td>
                    <td style={{ padding: 8 }} data-testid={`staff-queue-applicant-${c.caseId}`} data-applicant-source={c.applicantNameSource ?? "principalId"}>
                      {c.applicantName && c.applicantName !== c.applicantId ? (
                        <>
                          <span data-testid={`staff-queue-applicant-name-${c.caseId}`} title={t("staffConsole.applicantAccountId", { id: c.applicantId })}>{c.applicantName}</span>
                          <br />
                          <code style={{ fontSize: 12, color: "#666" }} data-testid={`staff-queue-applicant-id-${c.caseId}`} title={t("staffConsole.applicantAccountId", { id: c.applicantId })}>{c.applicantId}</code>
                        </>
                      ) : (
                        <code>{c.applicantId}</code>
                      )}
                    </td>
                    <td style={{ padding: 8 }} data-testid={`staff-queue-status-${c.caseId}`} data-status={c.status || c.reviewStatus || ""}>
                      <strong>{staffStatusLabel(c.status || c.reviewStatus || "", c.form, t, hasKey)}</strong>
                    </td>
                    <td style={{ padding: 8, whiteSpace: "nowrap" }}>{t("common.version", { version: c.version })}</td>
                    <td style={{ padding: 8 }}>
                      <button
                        type="button"
                        style={{ whiteSpace: "nowrap" }}
                        data-testid={`staff-case-${c.caseId}`}
                        onClick={() => go(`/staff/cases/${encodeURIComponent(c.caseId)}`)}
                      >
                        {t("staffConsole.reviewCase")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
        </section>
      ) : null}

      {view === "staff-case" && detail ? (
        <section>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
            <div>
            <h2 style={{ margin: 0 }}>
              {t("staffConsole.caseHeading", { caseId: detail.caseId })}
              </h2>
              {detail.form ? (
                <div data-testid="staff-case-form" style={{ fontSize: 14, color: "#555", marginTop: 4 }}>
                  {staffFormTitle(detail.form, locale, detail.slug ?? "")}
                </div>
              ) : null}
            </div>
            <span data-testid="staff-case-status" data-status={detail.status} style={{ fontWeight: 600 }}>
              {staffStatusLabel(detail.status, detail.form, t, hasKey)} ({t("common.version", { version: detail.version })})
            </span>
          </div>

          <div style={{ display: "grid", gap: 16, gridTemplateColumns: "1fr 1fr", marginBottom: 20 }}>
            <div style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: 14 }}>
              <h3 style={{ marginTop: 0 }}>{t("staffConsole.submittedFields")}</h3>
              <dl style={{ margin: 0, fontSize: 13 }} data-testid="staff-case-fields">
                {Object.entries(detail.fields ?? {}).map(([k, v]) => {
                  const type = staffFieldInfo(detail.form, k)?.type;
                  const items = type === "group" ? staffGroupItems(detail.form, k, v, locale, t, detail.attachments) : null;
                  if (items) {
                    // Repeated groups (slice 2): show each item with its localized child labels and values.
                    return (
                      <div key={k} style={{ padding: "4px 0", borderBottom: "1px solid #f3f4f6" }} data-field-type="group" data-testid={"staff-group-" + k}>
                        <dt style={{ fontWeight: 600 }} data-field-key={k}>{staffFieldLabel(detail.form, k, locale)}</dt>
                        <dd style={{ margin: "4px 0 0" }}>
                          {items.length === 0 ? <span data-testid={"staff-group-" + k + "-empty"}>{t("staffConsole.groupNoItems")}</span> : (
                            <ol style={{ margin: 0, paddingLeft: 20 }}>
                              {items.map((item) => (
                                <li key={item.index} data-testid={"staff-group-" + k + "-item-" + item.index} style={{ marginBottom: 6 }}>
                                  <div style={{ fontWeight: 600 }}>{t("staffConsole.groupItem", { index: item.index + 1 })}</div>
                                  <dl style={{ margin: 0 }}>
                                    {item.children.map((c) => (
                                      <div key={c.key} style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "2px 0" }}>
                                        <dt data-child-key={c.key}>{c.label}</dt>
                                        <dd data-child-type={c.multiline ? "textarea" : undefined} style={c.multiline ? { margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere", textAlign: "right" } : { margin: 0, textAlign: "right" }}>{c.value}</dd>
                                      </div>
                                    ))}
                                  </dl>
                                </li>
                              ))}
                            </ol>
                          )}
                        </dd>
                      </div>
                    );
                  }
                  return (
                  <div key={k} style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "4px 0", borderBottom: "1px solid #f3f4f6" }}>
                    <dt style={{ fontWeight: 600 }} data-field-key={k}>{staffFieldLabel(detail.form, k, locale)}</dt>
                    <dd style={type === "textarea" ? { margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" } : { margin: 0 }} data-field-type={type}>{staffFieldValue(detail.form, k, v, locale, t)}</dd>
                  </div>
                  );
                })}
                {Object.keys(detail.fields ?? {}).length === 0 ? <p style={{ margin: 0 }}>{t("staffConsole.noFields")}</p> : null}
              </dl>
            </div>

            <div style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: 14 }}>
              <h3 style={{ marginTop: 0 }}>{t("staffConsole.attachments")}</h3>
              <ul style={{ paddingLeft: 18, fontSize: 13 }} data-testid="staff-case-attachments">
                {(detail.attachments ?? []).map((a) => (
                  <li key={a.attachmentId} data-field-key={a.key}>
                    <strong>{staffFieldLabel(detail.form, a.key, locale)}</strong>: <code>{a.fileName}</code>
                    {a.mediaType ? <span style={{ color: "#666" }}> ({a.mediaType})</span> : null}
                  </li>
                ))}
              </ul>
              {(detail.attachments ?? []).length === 0 ? <p style={{ fontSize: 13 }}>{t("staffConsole.noAttachments")}</p> : null}
              <h4>{t("staffConsole.receipts", { count: detail.receipts?.length ?? 0 })}</h4>
              <ul style={{ paddingLeft: 18, fontSize: 13 }} data-testid="staff-case-receipts">
                {(detail.receipts ?? []).map((r) => (
                  <li key={r.receiptId}>
                    {t("staffConsole.receiptItem", { receiptId: r.receiptId, version: r.version, time: staffDateTime(r.submittedAt, locale) })}
                  </li>
                ))}
              </ul>
              {(detail.receipts ?? []).length === 0 ? <p style={{ fontSize: 13 }}>{t("staffConsole.noReceipts")}</p> : null}
              {correctionHistoryOf(detail).length > 0 ? (
                <>
                  <h4>{t("staffConsole.corrections")}</h4>
                  <ol style={{ paddingLeft: 18, fontSize: 13 }} data-testid="staff-case-corrections">
                    {correctionHistoryOf(detail).map((c) => {
                      const closed = c.state === "CLOSED";
                      const closureKey = c.closureKind ? "staffConsole.correctionClosure." + c.closureKind : "";
                      return (
                        <li
                          key={c.correctionId}
                          data-testid="staff-case-correction-history-item"
                          data-correction-id={c.correctionId}
                          data-state={closed ? "RESOLVED" : c.state}
                          style={{ marginBottom: 6 }}
                        >
                          <div>
                            {t("staffConsole.correctionItem", {
                              keys: c.keys.map((k) => staffCorrectionTargetLabel(detail.form, k, locale, t)).join(", "),
                              reason: localizeCorrectionReason(c.reason, locale),
                            })}
                            {" "}
                            <span data-state={c.state}>({staffCorrectionStateLabel(closed ? "RESOLVED" : c.state, t, hasKey)})</span>
                          </div>
                          {c.createdAt || c.closedAt ? (
                            <div style={{ color: "#555", fontSize: 12 }} data-testid="staff-case-correction-times">
                              {c.createdAt ? <span data-testid="staff-case-correction-requested-at">{t("staffConsole.correctionRequestedAt", { time: staffDateTime(c.createdAt, locale) })}</span> : null}
                              {c.closedAt ? <span data-testid="staff-case-correction-resolved-at">{" · "}{t("staffConsole.correctionResolvedAt", { time: staffDateTime(c.closedAt, locale) })}</span> : null}
                              {closed && closureKey && hasKey(closureKey) ? <span data-testid="staff-case-correction-closure">{" · "}{t(closureKey)}</span> : null}
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ol>
                </>
              ) : null}
            </div>
          </div>

          <div style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: 16, marginBottom: 16 }}>
            <h3 style={{ marginTop: 0 }}>{t("staffConsole.requestCorrectionTitle")}</h3>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginBottom: 12 }}>
              {correctionKeyOptions(detail).map((key) => {
                const info = staffFieldInfo(detail.form, key);
                const groupItems = info?.type === "group" && Array.isArray(detail.fields?.[key]) ? (detail.fields![key] as unknown[]) : null;
                const box = (k: string, label: string, extra?: Record<string, string | number>) => (
                  <label key={k} style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 13, ...extra }}>
                    <input
                      type="checkbox"
                      data-testid={`staff-correction-key-${k}`}
                      checked={selectedKeys.includes(k)}
                      onChange={() => toggleKey(k)}
                    />
                    <span data-field-key={k}>{label}</span>
                  </label>
                );
                if (!groupItems) return box(key, staffFieldLabel(detail.form, key, locale));
                // Repeated groups (slice 4): offer the whole group, each submitted item, and each child of each item.
                const gLabel = staffFieldLabel(detail.form, key, locale);
                const children = info?.fields ?? [];
                return (
                  <div key={key} data-testid={`staff-correction-group-${key}`} style={{ display: "flex", flexDirection: "column", gap: 4, width: "100%" }}>
                    {box(key, `${gLabel} (${t("staffConsole.correctionWholeGroup")})`)}
                    {groupItems.map((_, i) => (
                      <div key={i} style={{ display: "flex", flexWrap: "wrap", gap: 12, paddingLeft: 20 }}>
                        {box(`${key}[${i}]`, `${gLabel} · ${t("staffConsole.groupItem", { index: i + 1 })}`)}
                        {children.map((c) =>
                          box(
                            `${key}[${i}].${c.key}`,
                            `${gLabel} · ${t("staffConsole.groupItem", { index: i + 1 })} · ${pickLocalized(c.label, locale, detail.form?.defaultLanguage ?? "zh-CN") || c.key}`,
                            { paddingLeft: 16 },
                          ),
                        )}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
            <textarea
              data-testid="staff-correction-reason"
              rows={3}
              style={{ width: "100%", marginBottom: 10, padding: 8 }}
              placeholder={t("staffConsole.reasonPlaceholder")}
              aria-label={t("review.reason")}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <div style={{ display: "flex", gap: 10 }}>
              <button
                type="button"
                data-testid="staff-request-correction"
                disabled={busy || detail.status !== "SUBMITTED"}
                onClick={() => void handleRequestCorrection()}
              >
                {t("staffConsole.requestCorrection")}
              </button>
              <button
                type="button"
                data-testid="staff-accept"
                disabled={busy || detail.status !== "SUBMITTED"}
                onClick={() => void handleAccept()}
                style={{ fontWeight: 600 }}
              >
                {t("staffConsole.accept")}
              </button>
            </div>
            <p style={{ fontSize: 12, color: "#486069", marginTop: 10, marginBottom: 4 }} data-testid="staff-correction-scope-note">
              {g05Text(locale, "g05.staff.correctionScopeNote")}
            </p>
            <p style={{ fontSize: 12, color: "#7b4700", background: "#fff3d7", padding: "8px 10px", borderRadius: 6, margin: 0 }} data-testid="staff-materials-vs-approval-notice">
              {g05Text(locale, "g05.staff.materialsVsApproval")}
            </p>
          </div>
        </section>
      ) : null}

      {(view === "admin-forms" || view === "admin-form") ? (
        <section>
          <h2>{t("staffConsole.adminFormsHeading")} {slug ? `(${slug})` : ""}</h2>
          {forms.length === 0 ? (
            <p>{t("staffConsole.noForms")}</p>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
              <thead>
                <tr style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb" }}>
                  <th style={{ padding: 8, whiteSpace: "nowrap" }}>{t("staffConsole.col.slug")}</th>
                  <th style={{ padding: 8, whiteSpace: "nowrap" }}>{t("staffConsole.col.enabled")}</th>
                  <th style={{ padding: 8 }}>MCP</th>
                  <th style={{ padding: 8 }}>A2A</th>
                  <th style={{ padding: 8, whiteSpace: "nowrap" }}>{t("staffConsole.col.version")}</th>
                </tr>
              </thead>
              <tbody>
                {forms.map((f) => (
                  <tr key={f.formId} style={{ borderBottom: "1px solid #f3f4f6" }}>
                    <td style={{ padding: 8 }}><code>{f.slug}</code></td>
                    <td style={{ padding: 8 }}>{f.enabled ? t("staffConsole.published") : t("staffConsole.paused")}</td>
                    <td style={{ padding: 8 }}>{f.mcpEnabled ? t("staffConsole.on") : t("staffConsole.off")}</td>
                    <td style={{ padding: 8 }}>{f.a2aEnabled ? t("staffConsole.on") : t("staffConsole.off")}</td>
                    <td style={{ padding: 8 }}>v{f.latestVersion ?? 1}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ) : null}
    </div>
  );
}
