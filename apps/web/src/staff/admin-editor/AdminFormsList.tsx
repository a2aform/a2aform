// A2A Form · 管理后台 SPA：表单列表与新建（空白、安家补贴模板或三个示例模板）。
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useI18n } from "../../lib/i18n.tsx";
import { adminRequest, isFailure, normalizeDraft, sampleFor, SLUG_RE, TEMPLATE_IDS, type Locale, type TemplateId } from "./model.ts";
import "./admin-editor.css";

interface FormSummary {
  slug: string;
  draftRevision: number;
  latestVersion: number;
  acceptingNew: boolean;
  channels: { web: boolean; mcp: boolean; a2a: boolean };
  title: string | Partial<Record<Locale, string>>;
  visibility?: string;
}

interface Session {
  authenticated: boolean;
  principalId?: string;
  csrfToken?: string;
}

export function titleText(title: FormSummary["title"] | undefined, locale: string, slug: string): string {
  if (!title) return slug;
  if (typeof title === "string") return title || slug;
  return title[locale as Locale] ?? title["zh-CN"] ?? Object.values(title).find(Boolean) ?? slug;
}

export function AdminFormsList({ onNavigate }: { onNavigate: (to: string) => void }) {
  const { t, locale } = useI18n();
  const [session, setSession] = useState<Session | null>(null);
  const [forms, setForms] = useState<FormSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slug, setSlug] = useState("");
  const [template, setTemplate] = useState<TemplateId>("blank");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const describe = useCallback(
    (e: unknown): string => {
      if (!isFailure(e)) return t("admin.err.generic", { status: "", code: "" });
      if (e.code === "NETWORK") return t("admin.err.network");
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
        setForms([]);
        return;
      }
      const data = await adminRequest<FormSummary[] | { items?: FormSummary[] }>("GET", "/api/v1/admin/forms", { locale });
      setForms(Array.isArray(data) ? data : (data.items ?? []));
    } catch (e) {
      setForms([]);
      setError(describe(e));
    }
  }, [describe, locale]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 写请求需要会话中的 CSRF 令牌；会话尚未返回时先重新读取，避免请求因缺少令牌被拒绝。 */
  const csrfForWrite = async (): Promise<string | undefined> => {
    if (session?.csrfToken) return session.csrfToken;
    const s = await adminRequest<Session>("GET", "/auth/session");
    setSession(s);
    return s.csrfToken;
  };

  const onCreate = async (ev: FormEvent) => {
    ev.preventDefault();
    setCreateError(null);
    const clean = slug.trim();
    if (!SLUG_RE.test(clean)) {
      setCreateError(t("admin.create.slugInvalid"));
      return;
    }
    setCreating(true);
    try {
      const csrf = await csrfForWrite();
      const created = await adminRequest<{ slug: string; draftRevision: number }>("POST", "/api/v1/admin/forms", {
        body: { slug: clean, template: template === "relocation" ? "relocation" : "blank" },
        csrf,
        locale,
      });
      const sample = sampleFor(template, clean);
      if (sample) {
        const info = await adminRequest<{ draftRevision: number; draft: unknown }>("GET", "/api/v1/admin/forms/" + encodeURIComponent(clean), { locale });
        const base = normalizeDraft(info.draft, clean).draft;
        const draft = { ...sample, slug: clean, reviewGroup: base.reviewGroup };
        await adminRequest("PATCH", "/api/v1/admin/forms/" + encodeURIComponent(clean), {
          body: { draftRevision: info.draftRevision, draft },
          csrf,
          locale,
        });
      }
      void created;
      onNavigate("/admin/forms/" + encodeURIComponent(clean));
    } catch (e) {
      setCreateError(describe(e));
      void load();
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="admin-editor" data-testid="admin-forms-page">
      <h1>{t("admin.list.title")}</h1>
      <p className="a2a-small">
        <a
          href="/admin/domains"
          data-testid="admin-domains-link"
          onClick={(e) => {
            e.preventDefault();
            onNavigate("/admin/domains");
          }}
        >
          {t("domains.title")}
        </a>
      </p>
      <p className="a2a-help">{t("admin.list.intro")}</p>
      {/* The create form comes before the list, session line and errors: those load asynchronously,
          and rendering them above the form would push it down and lose clicks or input made meanwhile. */}
      <form className="a2a-card admin-section" onSubmit={onCreate} aria-labelledby="admin-create-heading" noValidate>
        <h2 id="admin-create-heading">{t("admin.create.title")}</h2>
        {createError ? (
          <div role="alert" className="a2a-alert a2a-alert-danger" data-testid="admin-create-error">
            <div className="a2a-alert-body">{createError}</div>
          </div>
        ) : null}
        <div className="a2a-field">
          <label className="a2a-label" htmlFor="admin-create-slug">
            {t("admin.create.slug")}
          </label>
          <input
            id="admin-create-slug"
            className="a2a-input"
            data-testid="admin-create-slug"
            value={slug}
            autoComplete="off"
            spellCheck={false}
            aria-describedby="admin-create-slug-help"
            onChange={(e) => setSlug(e.target.value)}
          />
          <p id="admin-create-slug-help" className="a2a-help">
            {t("admin.create.slugHelp", { slug: slug.trim() || "…" })}
          </p>
        </div>
        <div className="a2a-field">
          <label className="a2a-label" htmlFor="admin-create-template">
            {t("admin.create.template")}
          </label>
          <select
            id="admin-create-template"
            className="a2a-select"
            data-testid="admin-create-template"
            value={template}
            onChange={(e) => setTemplate(e.target.value as TemplateId)}
          >
            {TEMPLATE_IDS.map((id) => (
              <option key={id} value={id}>
                {t("admin.template." + id)}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="a2a-btn a2a-btn-primary" data-testid="admin-create-submit" disabled={creating || session === null}>
          {t("admin.create.submit")}
        </button>
      </form>

      {session ? (
        <p className="a2a-small">
          <code>{session.principalId ?? "—"}</code>
        </p>
      ) : null}

      {error ? (
        <div role="alert" className="a2a-alert a2a-alert-danger" data-testid="admin-error">
          <div className="a2a-alert-body">{error}</div>
        </div>
      ) : null}
      {session && !session.authenticated ? (
        <div role="alert" className="a2a-alert a2a-alert-attention">
          <div className="a2a-alert-body">{t("admin.signedOut")}</div>
        </div>
      ) : null}

      {forms === null ? (
        <p role="status">{t("admin.loading")}</p>
      ) : forms.length === 0 ? (
        <p data-testid="admin-forms-empty">{t("admin.list.empty")}</p>
      ) : (
        <div className="a2a-table-wrap">
          <table className="a2a-table" data-testid="admin-forms-table">
            <caption className="a2a-small">{t("admin.list.caption")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("admin.col.form")}</th>
                <th scope="col">{t("admin.col.status")}</th>
                <th scope="col">{t("admin.col.version")}</th>
                <th scope="col">{t("admin.col.channels")}</th>
                <th scope="col">{t("admin.col.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {forms.map((f) => (
                <tr key={f.slug} data-testid={"admin-form-row-" + f.slug}>
                  <th scope="row">
                    {titleText(f.title, locale, f.slug)} <span className="a2a-small">/f/{f.slug}</span>
                  </th>
                  <td>{f.latestVersion === 0 ? t("admin.status.draft") : f.acceptingNew ? t("admin.status.accepting") : t("admin.status.paused")}</td>
                  <td>{f.latestVersion > 0 ? "v" + f.latestVersion : "—"}</td>
                  <td>
                    {(["web", "mcp", "a2a"] as const)
                      .map((c) => t("admin.channel." + c) + " " + (f.channels?.[c] ? t("admin.on") : t("admin.off")))
                      .join(" · ")}
                  </td>
                  <td>
                    <a
                      href={"/admin/forms/" + encodeURIComponent(f.slug)}
                      data-testid={"admin-form-edit-" + f.slug}
                      onClick={(e) => {
                        e.preventDefault();
                        onNavigate("/admin/forms/" + encodeURIComponent(f.slug));
                      }}
                    >
                      {t("admin.action.edit")}
                    </a>
                    {f.latestVersion > 0 ? (
                      <>
                        {" · "}
                        <a href={"/f/" + encodeURIComponent(f.slug)}>{t("admin.action.open")}</a>
                      </>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
