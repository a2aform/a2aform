import type { Locale } from "@a2aform/contracts";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ApplicantApp, type ApplicantRoute } from "./applicant/ApplicantApp.tsx";
import type { SupportedLocale } from "./i18n";
import { createHttpApplicantClient } from "./lib/http-applicant-client.ts";
import { LOCALE_LABELS, useI18n } from "./lib/i18n.tsx";
import { matchRoute, type WebRouteMounts } from "./lib/routes.ts";
import { StaffConsoleApp } from "./staff/StaffConsoleApp.tsx";

function navigate(to: string) {
  window.history.pushState({}, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

function readInitialLang(fallback: Locale): SupportedLocale {
  if (typeof window === "undefined") return fallback as SupportedLocale;
  const q = new URLSearchParams(window.location.search).get("lang");
  if (q === "zh-CN" || q === "en" || q === "ja" || q === "es") return q;
  return fallback as SupportedLocale;
}

function readInitialCaseId(): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("caseId");
}

function HomePage() {
  const { t } = useI18n();
  return (
    <section className="card">
      <h1>{t("app.title")}</h1>
      <p>{t("home.subtitle")}</p>
      <div className="btn-row">
        <button
          type="button"
          className="btn-primary"
          onClick={() => navigate("/f/relocation")}
        >
          {t("home.openDemo")}
        </button>
        <button type="button" onClick={() => navigate("/me/cases")}>
          {t("nav.myCases")}
        </button>
        <button type="button" onClick={() => navigate("/staff")}>
          {t("nav.staff")}
        </button>
        <button type="button" onClick={() => navigate("/admin/forms")}>
          {t("nav.admin")}
        </button>
      </div>
    </section>
  );
}

export function AppRouter({ mounts = {} }: { mounts?: WebRouteMounts }) {
  const { locale, setLocale, t } = useI18n();
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const [search, setSearch] = useState(() => window.location.search);
  const applicantClient = useMemo(() => createHttpApplicantClient(), []);

  useEffect(() => {
    const onPop = () => {
      setPathname(window.location.pathname);
      setSearch(window.location.search);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const route = matchRoute(pathname);
  const isApplicantRoute =
    route.kind === "form" ||
    route.kind === "confirm" ||
    route.kind === "myCases" ||
    route.kind === "myGrants";

  const initialLocale = readInitialLang(locale);
  const queryCaseId = useMemo(() => {
    void search;
    return readInitialCaseId();
  }, [search]);

  let content: ReactNode;
  switch (route.kind) {
    case "home":
      content = <HomePage />;
      break;
    case "form": {
      const FormPage = mounts.FormPage;
      const initialRoute: ApplicantRoute = queryCaseId
        ? { name: "editor", caseId: queryCaseId }
        : { name: "entry" };
      content = FormPage ? (
        <FormPage slug={route.slug} />
      ) : (
        <ApplicantApp
          key={`form-${route.slug}-${initialLocale}`}
          slug={route.slug}
          client={applicantClient}
          initialLocale={initialLocale}
          initialRoute={initialRoute}
        />
      );
      break;
    }
    case "confirm": {
      const ConfirmationPage = mounts.ConfirmationPage;
      content = ConfirmationPage ? (
        <ConfirmationPage confirmationId={route.confirmationId} />
      ) : (
        <ApplicantApp
          key={`confirm-${route.confirmationId}-${initialLocale}`}
          slug="relocation"
          client={applicantClient}
          initialLocale={initialLocale}
          initialRoute={{ name: "confirmation", confirmationId: route.confirmationId }}
        />
      );
      break;
    }
    case "myCases":
    case "myGrants": {
      const MyCasesPage = mounts.MyCasesPage;
      content = MyCasesPage ? (
        <MyCasesPage />
      ) : (
        <ApplicantApp
          key={`my-cases-${initialLocale}`}
          slug="relocation"
          client={applicantClient}
          initialLocale={initialLocale}
          initialRoute={{ name: "my-cases" }}
        />
      );
      break;
    }
    case "staffInbox": {
      const StaffInboxPage = mounts.StaffInboxPage;
      content = StaffInboxPage ? (
        <StaffInboxPage />
      ) : (
        <StaffConsoleApp view="staff-queue" onNavigate={navigate} />
      );
      break;
    }
    case "staffCase": {
      const StaffCasePage = mounts.StaffCasePage;
      content = StaffCasePage ? (
        <StaffCasePage caseId={route.caseId} />
      ) : (
        <StaffConsoleApp view="staff-case" caseId={route.caseId} onNavigate={navigate} />
      );
      break;
    }
    case "adminForms": {
      const AdminFormsPage = mounts.AdminFormsPage;
      content = AdminFormsPage ? (
        <AdminFormsPage />
      ) : (
        <StaffConsoleApp view="admin-forms" onNavigate={navigate} />
      );
      break;
    }
    case "adminFormEdit": {
      const AdminFormEditPage = mounts.AdminFormEditPage;
      content = AdminFormEditPage ? (
        <AdminFormEditPage slug={route.slug} />
      ) : (
        <StaffConsoleApp view="admin-form" slug={route.slug} onNavigate={navigate} />
      );
      break;
    }
    case "auth": {
      const AuthPage = mounts.AuthPage;
      content = AuthPage ? (
        <AuthPage subPath={route.subPath} />
      ) : (
        <section className="card">
          <h1>Authentication</h1>
          <p><code>/auth/{route.subPath}</code></p>
        </section>
      );
      break;
    }
    case "notFound":
      content = (
        <section className="card">
          <h1>{t("error.notFound")}</h1>
          <p>
            <code>{route.pathname}</code>
          </p>
          <button type="button" onClick={() => navigate("/")}>
            {t("nav.home")}
          </button>
        </section>
      );
      break;
  }

  if (isApplicantRoute) {
    return <>{content}</>;
  }

  return (
    <div className="shell">
      <header className="topbar">
        <a
          className="brand"
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigate("/");
          }}
        >
          {t("app.title")}
        </a>
        <nav className="nav" aria-label="Primary">
          <a href="/f/relocation" onClick={(e) => { e.preventDefault(); navigate("/f/relocation"); }}>
            {t("home.openDemo")}
          </a>
          <a href="/me/cases" onClick={(e) => { e.preventDefault(); navigate("/me/cases"); }}>
            {t("nav.myCases")}
          </a>
          <a href="/staff" onClick={(e) => { e.preventDefault(); navigate("/staff"); }}>
            {t("nav.staff")}
          </a>
          <a href="/admin/forms" onClick={(e) => { e.preventDefault(); navigate("/admin/forms"); }}>
            {t("nav.admin")}
          </a>
          <select
            aria-label={t("locale.label")}
            value={locale}
            onChange={(e) => setLocale(e.target.value as Locale)}
          >
            {(Object.keys(LOCALE_LABELS) as Locale[]).map((code) => (
              <option key={code} value={code}>
                {LOCALE_LABELS[code]}
              </option>
            ))}
          </select>
        </nav>
      </header>
      <main className="main">{content}</main>
    </div>
  );
}
