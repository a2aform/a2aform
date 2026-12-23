// A2A Form · 管理后台 SPA：自定义域名（AF-053）。申请绑定、查看 TXT 验证记录与状态、校验、解绑与重新接入。
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useI18n } from "../../lib/i18n.tsx";
import { adminRequest, isFailure } from "./model.ts";
import "./admin-editor.css";

interface DomainView {
  hostname: string;
  tenantId: string;
  state: "PENDING" | "ACTIVE" | "DISABLED" | string;
  verifiedAt: number | null;
  httpsEnabled: boolean;
  verificationRecord: { type: string; name: string; value: string | null };
}

interface VerifyResult extends DomainView {
  verified: boolean;
  reason: "TXT_RECORD_MISSING" | "TXT_RECORD_MISMATCH" | "HTTPS_NOT_READY" | null;
}

interface Session {
  authenticated: boolean;
  principalId?: string;
  csrfToken?: string;
}

const HOSTNAME_INPUT_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function AdminDomains({ onNavigate }: { onNavigate: (to: string) => void }) {
  const { t, locale } = useI18n();
  const [session, setSession] = useState<Session | null>(null);
  const [items, setItems] = useState<DomainView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [hostname, setHostname] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmUnbind, setConfirmUnbind] = useState<string | null>(null);
  const currentHost = typeof window !== "undefined" ? window.location.hostname.toLowerCase() : "";
  // The organization's own platform hosts (the host in use, loopback hosts) cannot be unbound from this page.
  const isOwnHost = (h: string) => h === currentHost || h === "localhost" || h === "127.0.0.1" || h.endsWith(".localhost");

  const describe = useCallback(
    (e: unknown): string => {
      if (!isFailure(e)) return t("admin.err.generic", { status: "", code: "" });
      if (e.code === "NETWORK") return t("admin.err.network");
      const specific = t("domains.err." + e.code);
      if (specific) return specific;
      const known = t("admin.err." + e.code);
      return known || e.message || t("admin.err.generic", { status: e.status, code: e.code });
    },
    [t],
  );

  const load = useCallback(async () => {
    setError(null);
    try {
      const s = await adminRequest<Session>("GET", "/auth/session");
      setSession(s);
      if (!s.authenticated) {
        setItems([]);
        return;
      }
      const data = await adminRequest<{ items?: DomainView[] }>("GET", "/api/v1/admin/domains", { locale });
      setItems(data.items ?? []);
    } catch (e) {
      setItems([]);
      setError(describe(e));
    }
  }, [describe, locale]);

  useEffect(() => {
    void load();
  }, [load]);

  const csrfForWrite = async (): Promise<string | undefined> => {
    if (session?.csrfToken) return session.csrfToken;
    const s = await adminRequest<Session>("GET", "/auth/session");
    setSession(s);
    return s.csrfToken;
  };

  const onRequest = async (ev: FormEvent) => {
    ev.preventDefault();
    setNotice(null);
    const clean = hostname.trim().toLowerCase();
    if (!HOSTNAME_INPUT_RE.test(clean)) {
      setError(t("domains.err.INVALID_HOSTNAME"));
      return;
    }
    setBusy("request");
    setError(null);
    try {
      const csrf = await csrfForWrite();
      const rec = await adminRequest<DomainView>("POST", "/api/v1/admin/domains", { body: { hostname: clean }, csrf, locale });
      setHostname("");
      setNotice(rec.state === "ACTIVE" ? t("domains.notice.alreadyActive", { host: rec.hostname }) : t("domains.notice.requested", { host: rec.hostname }));
      await load();
    } catch (e) {
      setError(describe(e));
    } finally {
      setBusy(null);
    }
  };

  const onVerify = async (host: string) => {
    setBusy("verify:" + host);
    setError(null);
    setNotice(null);
    try {
      const csrf = await csrfForWrite();
      // A failed verification is a 409 whose body carries the reason, so read the body directly.
      const headers: Record<string, string> = { Accept: "application/json", "Content-Type": "application/json", "Accept-Language": locale };
      if (csrf) headers["X-CSRF-Token"] = csrf;
      const res = await fetch("/api/v1/admin/domains/" + encodeURIComponent(host) + "/verify", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: "{}",
      });
      const body = (await res.json().catch(() => null)) as (Partial<VerifyResult> & { code?: string; message?: string }) | null;
      if (res.status === 200 && body?.verified) {
        setNotice(t("domains.notice.verified", { host }));
      } else if (res.status === 409 && body && "verified" in body) {
        setNotice(body.reason ? t("domains.reason." + body.reason) : t("domains.reason.notVerified"));
      } else {
        setError(describe({ status: res.status, code: body?.code ?? "HTTP_" + res.status, message: body?.message ?? "" }));
      }
    } catch (e) {
      setError(describe(isFailure(e) ? e : { status: 0, code: "NETWORK", message: "" }));
    } finally {
      setBusy(null);
      await load();
    }
  };

  const onUnbind = async (host: string) => {
    setBusy("unbind:" + host);
    setError(null);
    setNotice(null);
    try {
      const csrf = await csrfForWrite();
      await adminRequest<DomainView>("DELETE", "/api/v1/admin/domains/" + encodeURIComponent(host), { csrf, locale });
      setNotice(t("domains.notice.unbound", { host }));
      setConfirmUnbind(null);
    } catch (e) {
      setError(describe(e));
    } finally {
      setBusy(null);
      await load();
    }
  };

  const onRejoin = async (host: string) => {
    setBusy("rejoin:" + host);
    setError(null);
    setNotice(null);
    try {
      const csrf = await csrfForWrite();
      await adminRequest<DomainView>("POST", "/api/v1/admin/domains", { body: { hostname: host }, csrf, locale });
      setNotice(t("domains.notice.requested", { host }));
    } catch (e) {
      setError(describe(e));
    } finally {
      setBusy(null);
      await load();
    }
  };

  const stateLabel = (s: string) => t("domains.state." + s) || s;
  const fmtDate = (sec: number | null) => (sec ? new Date(sec * 1000).toLocaleString(locale) : "—");

  return (
    <div className="admin-editor admin-domains" data-testid="admin-domains-page">
      <p className="a2a-small">
        <a
          href="/admin/forms"
          onClick={(e) => {
            e.preventDefault();
            onNavigate("/admin/forms");
          }}
        >
          {t("domains.backToForms")}
        </a>
      </p>
      <h1>{t("domains.title")}</h1>
      <p className="a2a-help">{t("domains.intro")}</p>

      {error ? (
        <div role="alert" className="a2a-alert a2a-alert-danger" data-testid="admin-domains-error">
          <div className="a2a-alert-body">{error}</div>
        </div>
      ) : null}
      {notice ? (
        <div role="status" className="a2a-alert a2a-alert-attention" data-testid="admin-domains-notice">
          <div className="a2a-alert-body">{notice}</div>
        </div>
      ) : null}
      {session && !session.authenticated ? (
        <div role="alert" className="a2a-alert a2a-alert-attention">
          <div className="a2a-alert-body">{t("admin.signedOut")}</div>
        </div>
      ) : null}

      {items === null ? (
        <p role="status">{t("admin.loading")}</p>
      ) : items.length === 0 ? (
        <p data-testid="admin-domains-empty">{t("domains.empty")}</p>
      ) : (
        <section aria-labelledby="admin-domains-list-heading" data-testid="admin-domains-table">
          <h2 id="admin-domains-list-heading" className="a2a-small">
            {t("domains.caption")}
          </h2>
          <ul className="admin-domain-list">
            {items.map((d) => (
              <li key={d.hostname} className="a2a-card admin-domain-item" data-testid={"admin-domain-row-" + d.hostname} data-state={d.state}>
                <div className="admin-domain-head">
                  <code className="admin-domain-host">{d.hostname}</code>
                  {isOwnHost(d.hostname) ? <span className="a2a-small"> · {t("domains.currentHost")}</span> : null}
                  <span className="admin-domain-state" data-testid={"admin-domain-state-" + d.hostname}>
                    {stateLabel(d.state)}
                  </span>
                </div>
                <dl className="admin-domain-meta">
                  <div>
                    <dt>{t("domains.col.https")}</dt>
                    <dd>{d.httpsEnabled ? t("domains.https.ready") : t("domains.https.notReady")}</dd>
                  </div>
                  <div>
                    <dt>{t("domains.col.verifiedAt")}</dt>
                    <dd>{fmtDate(d.verifiedAt)}</dd>
                  </div>
                </dl>
                {d.state === "PENDING" && d.verificationRecord?.value ? (
                  <dl className="admin-domain-txt" data-testid={"admin-domain-txt-" + d.hostname}>
                    <div>
                      <dt>{t("domains.col.txt")} · {t("domains.txt.name")}</dt>
                      <dd>
                        <code>{d.verificationRecord.name}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>{t("domains.col.txt")} · {t("domains.txt.value")}</dt>
                      <dd>
                        <code>{d.verificationRecord.value}</code>
                      </dd>
                    </div>
                  </dl>
                ) : null}
                <div className="admin-domain-actions" role="group" aria-label={t("admin.col.actions") + ": " + d.hostname}>
                  {d.state === "PENDING" ? (
                    <button
                      type="button"
                      className="a2a-btn"
                      data-testid={"admin-domain-verify-" + d.hostname}
                      disabled={busy !== null}
                      onClick={() => void onVerify(d.hostname)}
                    >
                      {t("domains.action.verify")}
                    </button>
                  ) : null}
                  {d.state === "DISABLED" ? (
                    <button
                      type="button"
                      className="a2a-btn"
                      data-testid={"admin-domain-rejoin-" + d.hostname}
                      disabled={busy !== null}
                      onClick={() => void onRejoin(d.hostname)}
                    >
                      {t("domains.action.rejoin")}
                    </button>
                  ) : null}
                  {d.state !== "DISABLED" && !isOwnHost(d.hostname) ? (
                    confirmUnbind === d.hostname ? (
                      <span role="group" aria-label={t("domains.unbind.confirmLabel", { host: d.hostname })} className="admin-domain-confirm">
                        <span className="a2a-small">{t("domains.unbind.confirm", { host: d.hostname })}</span>
                        <button
                          type="button"
                          className="a2a-btn a2a-btn-danger"
                          data-testid={"admin-domain-unbind-confirm-" + d.hostname}
                          disabled={busy !== null}
                          onClick={() => void onUnbind(d.hostname)}
                        >
                          {t("domains.unbind.yes")}
                        </button>
                        <button type="button" className="a2a-btn" onClick={() => setConfirmUnbind(null)}>
                          {t("domains.unbind.cancel")}
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="a2a-btn"
                        data-testid={"admin-domain-unbind-" + d.hostname}
                        disabled={busy !== null}
                        onClick={() => setConfirmUnbind(d.hostname)}
                      >
                        {t("domains.action.unbind")}
                      </button>
                    )
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <form className="a2a-card admin-section" onSubmit={onRequest} aria-labelledby="admin-domain-add-heading" noValidate>
        <h2 id="admin-domain-add-heading">{t("domains.add.title")}</h2>
        <p className="a2a-help">{t("domains.add.help")}</p>
        <div className="a2a-field">
          <label className="a2a-label" htmlFor="admin-domain-hostname">
            {t("domains.add.hostname")}
          </label>
          <input
            id="admin-domain-hostname"
            className="a2a-input"
            data-testid="admin-domain-hostname"
            value={hostname}
            autoComplete="off"
            spellCheck={false}
            inputMode="url"
            onChange={(e) => setHostname(e.target.value)}
          />
        </div>
        <button type="submit" className="a2a-btn a2a-btn-primary" data-testid="admin-domain-add-submit" disabled={busy !== null || session === null}>
          {t("domains.add.submit")}
        </button>
      </form>

      <section className="a2a-card admin-section" aria-labelledby="admin-domain-login-heading">
        <h2 id="admin-domain-login-heading">{t("domains.login.title")}</h2>
        <p className="a2a-help">{t("domains.login.help")}</p>
      </section>
    </div>
  );
}
