import type { Locale } from "@a2aform/contracts";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ApplicantApp } from "./applicant/ApplicantApp.tsx";
import { createHttpApplicantClient } from "./lib/http-applicant-client.ts";
import { LOCALE_LABELS, useI18n } from "./lib/i18n.tsx";
import { matchRoute, type WebRouteMounts } from "./lib/routes.ts";

function navigate(to: string) {
  window.history.pushState({}, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

function MountPlaceholder({
  title,
  lane,
  detail,
}: {
  title: string;
  lane: string;
  detail: string;
}) {
  return (
    <section className="af-card" aria-label={title}>
      <h1>{title}</h1>
      <p>{detail}</p>
      <p style={{ color: "var(--af-text-muted)", fontSize: "0.9rem" }}>
        Mount point ready for lane {lane}.
      </p>
    </section>
  );
}

export function AppRouter({ mounts = {} }: { mounts?: WebRouteMounts }) {
  const { locale, setLocale, t, locales } = useI18n();
  const [pathname, setPathname] = useState<string>(() => window.location.pathname);
  const httpClient = useMemo(() => createHttpApplicantClient(), []);

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const route = matchRoute(pathname);

  // Applicant routes (/f/:slug, /confirm/:confirmationId, /me/cases) render G04's full ApplicantApp
  // backed by the real HTTP ApplicantClient talking to /api/v1/* (unless overridden via mounts).
  if (route.kind === "form" && !mounts.FormPage) {
    return (
      <ApplicantApp
        slug={route.slug}
        client={httpClient}
        initialLocale={locale}
        initialRoute={{ name: "entry" }}
      />
    );
  }
  if (route.kind === "confirm" && !mounts.ConfirmationPage) {
    return (
      <ApplicantApp
        client={httpClient}
        initialLocale={locale}
        initialRoute={{ name: "confirmation", confirmationId: route.confirmationId }}
      />
    );
  }
  if (route.kind === "myCases" && !mounts.MyCasesPage) {
    return (
      <ApplicantApp
        client={httpClient}
        initialLocale={locale}
        initialRoute={{ name: "my-cases" }}
      />
    );
  }

  let content: ReactNode;
  switch (route.kind) {
    case "home":
      content = (
        <section className="af-card">
          <h1>A2A Form</h1>
          <p>{t("entry.storage")}</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", marginTop: "1rem" }}>
            <a
              href="/f/relocation"
              onClick={(e) => {
                e.preventDefault();
                navigate("/f/relocation");
              }}
            >
              {t("action.start")} (/f/relocation)
            </a>
            <a
              href="/me/cases"
              onClick={(e) => {
                e.preventDefault();
                navigate("/me/cases");
              }}
            >
              {t("nav.myCases")}
            </a>
            <a
              href="/staff"
              onClick={(e) => {
                e.preventDefault();
                navigate("/staff");
              }}
            >
              Staff Workbench
            </a>
            <a
              href="/admin/forms"
              onClick={(e) => {
                e.preventDefault();
                navigate("/admin/forms");
              }}
            >
              Admin Forms
            </a>
          </div>
        </section>
      );
      break;
    case "form":
      content = mounts.FormPage ? <mounts.FormPage slug={route.slug} /> : null;
      break;
    case "confirm":
      content = mounts.ConfirmationPage ? (
        <mounts.ConfirmationPage confirmationId={route.confirmationId} />
      ) : null;
      break;
    case "myCases":
      content = mounts.MyCasesPage ? <mounts.MyCasesPage /> : null;
      break;
    case "myGrants":
      content = mounts.GrantsPage ? (
        <mounts.GrantsPage />
      ) : (
        <MountPlaceholder title={t("nav.grants")} lane="G02" detail={t("action.revoke")} />
      );
      break;
    case "auth":
      content = mounts.AuthPage ? (
        <mounts.AuthPage subPath={route.subPath} />
      ) : (
        <MountPlaceholder title={t("entry.signIn")} lane="G02" detail={`/auth/${route.subPath}`} />
      );
      break;
    case "staffInbox":
      content = mounts.StaffInboxPage ? (
        <mounts.StaffInboxPage />
      ) : (
        <MountPlaceholder title="Staff Inbox" lane="G05" detail="/staff" />
      );
      break;
    case "staffCase":
      content = mounts.StaffCasePage ? (
        <mounts.StaffCasePage caseId={route.caseId} />
      ) : (
        <MountPlaceholder
          title={`Staff Case ${route.caseId}`}
          lane="G05"
          detail={`/staff/cases/${route.caseId}`}
        />
      );
      break;
    case "adminForms":
      content = mounts.AdminFormsPage ? (
        <mounts.AdminFormsPage />
      ) : (
        <MountPlaceholder title="Admin Forms" lane="G05" detail="/admin/forms" />
      );
      break;
    case "adminFormEdit":
      content = mounts.AdminFormEditPage ? (
        <mounts.AdminFormEditPage slug={route.slug} />
      ) : (
        <MountPlaceholder
          title={`Admin Form ${route.slug}`}
          lane="G05"
          detail={`/admin/forms/${route.slug}`}
        />
      );
      break;
    case "notFound":
      content = (
        <section className="af-card" role="alert">
          <h1>404</h1>
          <p>{route.pathname}</p>
        </section>
      );
      break;
  }

  return (
    <div className="af-shell">
      <a className="af-skip-link" href="#main-content">
        Skip to content
      </a>
      <header className="af-header">
        <a
          className="af-brand"
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigate("/");
          }}
        >
          A2A Form
        </a>
        <nav className="af-nav" aria-label="Primary">
          <a
            href="/me/cases"
            onClick={(e) => {
              e.preventDefault();
              navigate("/me/cases");
            }}
          >
            {t("nav.myCases")}
          </a>
          <a
            href="/me/grants"
            onClick={(e) => {
              e.preventDefault();
              navigate("/me/grants");
            }}
          >
            {t("nav.grants")}
          </a>
          <label>
            <span style={{ marginRight: "0.4rem", fontSize: "0.9rem" }}>
              {t("nav.language")}
            </span>
            <select
              className="af-select"
              aria-label={t("nav.language")}
              value={locale}
              onChange={(e) => setLocale(e.target.value as Locale)}
            >
              {locales.map((loc) => (
                <option key={loc} value={loc}>
                  {LOCALE_LABELS[loc]}
                </option>
              ))}
            </select>
          </label>
        </nav>
      </header>
      <main id="main-content" className="af-main">
        {content}
      </main>
    </div>
  );
}
