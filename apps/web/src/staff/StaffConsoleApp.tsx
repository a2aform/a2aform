import { useCallback, useEffect, useState } from "react";

interface StaffCaseSummary {
  caseId: string;
  slug: string;
  applicantId: string;
  status: string;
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
  for (const att of detail.attachments ?? []) if (att.key) keys.add(att.key);
  return keys.size > 0 ? [...keys] : [...DEFAULT_CORRECTION_KEYS];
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
  const [csrfToken, setCsrfToken] = useState<string>("");
  const [principalId, setPrincipalId] = useState<string>("");
  const [cases, setCases] = useState<StaffCaseSummary[]>([]);
  const [detail, setDetail] = useState<StaffCaseDetail | null>(null);
  const [forms, setForms] = useState<AdminFormItem[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [reason, setReason] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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
        setError(`Failed to load staff queue (${res.status}): ${text}`);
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
        corrections?: Array<{ correctionId: string; keys: string[]; reason: string; state: string; reviewerId: string }>;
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
        slug: raw.slug ?? "relocation",
        formVersion: Number(raw.formVersion ?? 3),
        applicantId: String(raw.applicantId ?? ""),
        status,
        version: ver,
        updatedAt: String(raw.updatedAt ?? raw.submittedAt ?? ""),
        fields: raw.fields ?? snap.fields ?? {},
        attachments: raw.attachments ?? snap.attachments ?? [],
        receipts: raw.receipts ?? (raw.receiptId ? [{ receiptId: raw.receiptId, version: ver, submittedAt: String(raw.submittedAt ?? "") }] : []),
        corrections: raw.corrections ?? [],
      });
      return;
    }
    setError(`Failed to load case ${id} (${staffRes.status})`);
  }, []);

  const loadAdminForms = useCallback(async () => {
    setError(null);
    const res = await fetch("/api/v1/admin/forms", { credentials: "same-origin" });
    if (!res.ok) {
      const text = await res.text();
      setError(`Failed to load admin forms (${res.status}): ${text}`);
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
      setError("Select at least one key to request correction.");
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
        const text = await res.text();
        throw new Error(`Correction request failed (${res.status}): ${text}`);
      }
      setMessage("Correction requested (status: NEEDS_INFO).");
      setSelectedKeys([]);
      await loadCaseDetail(detail.caseId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
        const text = await res.text();
        throw new Error(`Accept failed (${res.status}): ${text}`);
      }
      setMessage("Materials marked complete (status: ACCEPTED).");
      await loadCaseDetail(detail.caseId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ maxWidth: 960, margin: "0 auto", padding: "24px 16px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22 }}>Staff &amp; Admin Console</h1>
          <p style={{ margin: "4px 0 0", fontSize: 13, color: "#666" }}>
            Signed in as: <code>{principalId || "anonymous"}</code>
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" onClick={() => onNavigate("/staff")}>Review Queue</button>
          <button type="button" onClick={() => onNavigate("/admin/forms")}>Admin Forms</button>
          <button type="button" onClick={() => onNavigate("/f/relocation")}>Applicant Form</button>
        </div>
      </div>

      {error ? (
        <div role="alert" style={{ padding: 12, marginBottom: 16, background: "#fef2f2", border: "1px solid #fecaca", color: "#991b1b", borderRadius: 6 }}>
          {error}
        </div>
      ) : null}

      {message ? (
        <div role="status" style={{ padding: 12, marginBottom: 16, background: "#f0fdf4", border: "1px solid #bbf7d0", color: "#166534", borderRadius: 6 }}>
          {message}
        </div>
      ) : null}

      {view === "staff-queue" ? (
        <section>
          <h2>Assigned Cases ({cases.length})</h2>
          {cases.length === 0 ? (
            <p>No submitted cases in your review queue yet.</p>
          ) : (
            <div style={{ overflowX: "auto", WebkitOverflowScrolling: "touch" }}>
            <table style={{ width: "100%", minWidth: 640, borderCollapse: "collapse", fontSize: 14 }}>
              <thead>
                <tr style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb" }}>
                  <th style={{ padding: 8 }}>Case ID</th>
                  <th style={{ padding: 8 }}>Form</th>
                  <th style={{ padding: 8 }}>Applicant</th>
                  <th style={{ padding: 8 }}>Status</th>
                  <th style={{ padding: 8 }}>Version</th>
                  <th style={{ padding: 8 }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {cases.map((c) => (
                  <tr key={c.caseId} style={{ borderBottom: "1px solid #f3f4f6" }}>
                    <td style={{ padding: 8 }}><code>{c.caseId}</code></td>
                    <td style={{ padding: 8 }}>{c.slug}</td>
                    <td style={{ padding: 8 }}><code>{c.applicantId}</code></td>
                    <td style={{ padding: 8 }}><strong>{c.status}</strong></td>
                    <td style={{ padding: 8 }}>v{c.version}</td>
                    <td style={{ padding: 8 }}>
                      <button
                        type="button"
                        style={{ whiteSpace: "nowrap" }}
                        data-testid={`staff-case-${c.caseId}`}
                        onClick={() => onNavigate(`/staff/cases/${encodeURIComponent(c.caseId)}`)}
                      >
                        Review Case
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
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
            <h2 style={{ margin: 0 }}>
              Case <code>{detail.caseId}</code>
            </h2>
            <span data-testid="staff-case-status" data-status={detail.status} style={{ fontWeight: 600 }}>
              {detail.status} (v{detail.version})
            </span>
          </div>

          <div style={{ display: "grid", gap: 16, gridTemplateColumns: "1fr 1fr", marginBottom: 20 }}>
            <div style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: 14 }}>
              <h3 style={{ marginTop: 0 }}>Submitted Fields</h3>
              <dl style={{ margin: 0, fontSize: 13 }}>
                {Object.entries(detail.fields ?? {}).map(([k, v]) => (
                  <div key={k} style={{ display: "flex", justifyContent: "space-between", padding: "4px 0", borderBottom: "1px solid #f3f4f6" }}>
                    <dt style={{ fontWeight: 600 }}>{k}</dt>
                    <dd style={{ margin: 0 }}>{String(v ?? "")}</dd>
                  </div>
                ))}
              </dl>
            </div>

            <div style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: 14 }}>
              <h3 style={{ marginTop: 0 }}>Attachments &amp; Receipts</h3>
              <ul style={{ paddingLeft: 18, fontSize: 13 }}>
                {(detail.attachments ?? []).map((a) => (
                  <li key={a.attachmentId}>
                    <strong>{a.key}</strong>: <code>{a.fileName}</code>
                  </li>
                ))}
              </ul>
              <h4>Receipts ({detail.receipts?.length ?? 0})</h4>
              <ul style={{ paddingLeft: 18, fontSize: 13 }}>
                {(detail.receipts ?? []).map((r) => (
                  <li key={r.receiptId}>
                    <code>{r.receiptId}</code> (v{r.version}, {r.submittedAt})
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: 16, marginBottom: 16 }}>
            <h3 style={{ marginTop: 0 }}>Request Single-Item Correction</h3>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginBottom: 12 }}>
              {correctionKeyOptions(detail).map((key) => (
                <label key={key} style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    data-testid={`staff-correction-key-${key}`}
                    checked={selectedKeys.includes(key)}
                    onChange={() => toggleKey(key)}
                  />
                  {key}
                </label>
              ))}
            </div>
            <textarea
              data-testid="staff-correction-reason"
              rows={3}
              style={{ width: "100%", marginBottom: 10, padding: 8 }}
              placeholder="Explain which item needs replacement..."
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
                Request Correction
              </button>
              <button
                type="button"
                data-testid="staff-accept"
                disabled={busy || detail.status !== "SUBMITTED"}
                onClick={() => void handleAccept()}
                style={{ fontWeight: 600 }}
              >
                Mark Complete (ACCEPT)
              </button>
            </div>
          </div>
        </section>
      ) : null}

      {(view === "admin-forms" || view === "admin-form") ? (
        <section>
          <h2>Published &amp; Draft Forms {slug ? `(${slug})` : ""}</h2>
          {forms.length === 0 ? (
            <p>No forms returned (requires EDITOR / FORM_ADMIN role).</p>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
              <thead>
                <tr style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb" }}>
                  <th style={{ padding: 8 }}>Slug</th>
                  <th style={{ padding: 8 }}>Enabled</th>
                  <th style={{ padding: 8 }}>MCP</th>
                  <th style={{ padding: 8 }}>A2A</th>
                  <th style={{ padding: 8 }}>Version</th>
                </tr>
              </thead>
              <tbody>
                {forms.map((f) => (
                  <tr key={f.formId} style={{ borderBottom: "1px solid #f3f4f6" }}>
                    <td style={{ padding: 8 }}><code>{f.slug}</code></td>
                    <td style={{ padding: 8 }}>{f.enabled ? "Published" : "Paused"}</td>
                    <td style={{ padding: 8 }}>{f.mcpEnabled ? "ON" : "OFF"}</td>
                    <td style={{ padding: 8 }}>{f.a2aEnabled ? "ON" : "OFF"}</td>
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
