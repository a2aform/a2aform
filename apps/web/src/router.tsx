import type { Locale } from "@a2aform/contracts";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ApplicantApp, type ApplicantRoute } from "./applicant/ApplicantApp.tsx";
import type { SupportedLocale } from "./i18n";
import { createHttpApplicantClient } from "./lib/http-applicant-client.ts";
import { LOCALE_LABELS, useI18n } from "./lib/i18n.tsx";
import { matchRoute, type WebRouteMounts } from "./lib/routes.ts";
import { StaffConsoleApp } from "./staff/StaffConsoleApp.tsx";
import { AdminFormsList } from "./staff/admin-editor/AdminFormsList.tsx";
import { AdminDomains } from "./staff/admin-editor/AdminDomains.tsx";
import { AdminFormEditor } from "./staff/admin-editor/AdminFormEditor.tsx";
import { Button } from "./ui";

function navigate(to: string) {
  window.history.pushState({}, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

function readInitialLang(fallback: Locale): SupportedLocale {
  // The app-level provider already applies ?lang=, the saved preference and the browser language.
  return fallback as SupportedLocale;
}

function readInitialCaseId(): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("caseId");
}

function HomePage() {
  const { t } = useI18n();
  return (
    <section className="a2a-card a2a-home">
      <h1>{t("app.title")}</h1>
      <p>{t("home.subtitle")}</p>
      <div className="a2a-row">
        <Button variant="primary" onClick={() => navigate("/f/relocation")}>
          {t("home.openDemo")}
        </Button>
      </div>
    </section>
  );
}

function NavLink({
  to,
  current,
  onNavigate,
  children,
}: {
  to: string;
  current: boolean;
  onNavigate: (to: string) => void;
  children: ReactNode;
}) {
  return (
    <a
      className="a2a-btn a2a-btn-ghost a2a-btn-sm"
      href={to}
      aria-current={current ? "page" : undefined}
      onClick={(e) => {
        e.preventDefault();
        onNavigate(to);
      }}
    >
      {children}
    </a>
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
    case "home": {
      const CustomHome = mounts.HomePage;
      content = CustomHome ? <CustomHome onNavigate={navigate} /> : <HomePage />;
      break;
    }
    case "catalog": {
      const CatalogPage = mounts.CatalogPage;
      content = CatalogPage ? <CatalogPage onNavigate={navigate} /> : <HomePage />;
      break;
    }
    case "catalogItem": {
      const CatalogItemPage = mounts.CatalogItemPage;
      content = CatalogItemPage ? (
        <CatalogItemPage resourceId={route.resourceId} onNavigate={navigate} />
      ) : (
        <HomePage />
      );
      break;
    }
    case "simulate": {
      const SimulatePage = mounts.SimulatePage;
      content = SimulatePage ? (
        <SimulatePage slug={route.slug} onNavigate={navigate} />
      ) : (
        <HomePage />
      );
      break;
    }
    case "workspace": {
      const WorkspacePage = mounts.WorkspacePage;
      content = WorkspacePage ? (
        <WorkspacePage section={route.section} onNavigate={navigate} />
      ) : (
        <ApplicantApp
          key={`workspace-${initialLocale}`}
          slug="relocation"
          client={applicantClient}
          initialLocale={initialLocale}
          initialRoute={{ name: "my-cases" }}
        />
      );
      break;
    }
    case "downloads": {
      const DownloadsPage = mounts.DownloadsPage;
      content = DownloadsPage ? <DownloadsPage onNavigate={navigate} /> : <HomePage />;
      break;
    }
    case "builder": {
      const BuilderPage = mounts.BuilderPage;
      content = BuilderPage ? (
        <BuilderPage slug={route.slug} onNavigate={navigate} />
      ) : route.slug ? (
        <AdminFormEditor slug={route.slug} onNavigate={navigate} />
      ) : (
        <AdminFormsList onNavigate={navigate} />
      );
      break;
    }
    case "contributions": {
      const ContributionsPage = mounts.ContributionsPage;
      content = ContributionsPage ? (
        <ContributionsPage contributionId={route.contributionId} onNavigate={navigate} />
      ) : (
        <AdminFormsList onNavigate={navigate} />
      );
      break;
    }
    case "reviews": {
      const ReviewsPage = mounts.ReviewsPage;
      content = ReviewsPage ? (
        <ReviewsPage reviewId={route.reviewId} onNavigate={navigate} />
      ) : (
        <StaffConsoleApp view="staff-queue" onNavigate={navigate} />
      );
      break;
    }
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
        <AdminFormsList onNavigate={navigate} />
      );
      break;
    }
    case "adminDomains": {
      content = <AdminDomains onNavigate={navigate} />;
      break;
    }
    case "adminFormEdit": {
      const AdminFormEditPage = mounts.AdminFormEditPage;
      content = AdminFormEditPage ? (
        <AdminFormEditPage slug={route.slug} />
      ) : (
        <AdminFormEditor slug={route.slug} onNavigate={navigate} />
      );
      break;
    }
    case "auth": {
      const AuthPage = mounts.AuthPage;
      content = AuthPage ? (
        <AuthPage subPath={route.subPath} />
      ) : (
        <section className="a2a-card">
          <h1>Authentication</h1>
          <p><code>/auth/{route.subPath}</code></p>
        </section>
      );
      break;
    }
    case "notFound":
      content = (
        <section className="a2a-card">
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
    <div className="a2a-shell">
      <a href="#main-content" className="a2a-skip-link">
        {t("a11y.skip")}
      </a>
      <header className="a2a-header">
        <div className="a2a-header-inner">
          <div className="a2a-brand">
            <a
              className="a2a-brand-title"
              href="/"
              onClick={(e) => {
                e.preventDefault();
                navigate("/");
              }}
            >
              {t("app.title")}
            </a>
          </div>
          <div className="a2a-header-controls">
            <nav className="a2a-nav" aria-label={t("app.title")}>
              {route.kind === "home" ? null : (
                <NavLink to="/f/relocation" current={false} onNavigate={navigate}>
                  {t("home.openDemo")}
                </NavLink>
              )}
              <NavLink to="/me/cases" current={false} onNavigate={navigate}>
                {t("nav.myCases")}
              </NavLink>
              <NavLink to="/staff" current={route.kind === "staffInbox" || route.kind === "staffCase"} onNavigate={navigate}>
                {t("nav.staff")}
              </NavLink>
              <NavLink
                to="/admin/forms"
                current={route.kind === "adminForms" || route.kind === "adminFormEdit" || route.kind === "adminDomains"}
                onNavigate={navigate}
              >
                {t("nav.admin")}
              </NavLink>
            </nav>
            <label className="a2a-lang-switcher">
              <span className="a2a-small">{t("nav.language")}</span>
              <select
                className="a2a-lang-select"
                aria-label={t("nav.language")}
                value={locale}
                onChange={(e) => setLocale(e.target.value as Locale)}
              >
                {(Object.keys(LOCALE_LABELS) as Locale[]).map((code) => (
                  <option key={code} value={code}>
                    {LOCALE_LABELS[code]}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className={
          route.kind === "home" ||
          route.kind === "catalog" ||
          route.kind === "catalogItem" ||
          route.kind === "simulate" ||
          route.kind === "workspace" ||
          route.kind === "downloads" ||
          route.kind === "builder" ||
          route.kind === "contributions" ||
          route.kind === "reviews" ||
          route.kind === "staffInbox" ||
          route.kind === "staffCase" ||
          route.kind === "adminForms" ||
          route.kind === "adminFormEdit" ||
          route.kind === "adminDomains"
            ? "a2a-main"
            : "a2a-main a2a-main-narrow"
        }
      >
        {content}
      </main>
    </div>
  );
}
