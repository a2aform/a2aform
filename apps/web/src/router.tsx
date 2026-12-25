import type { Locale } from "@a2aform/contracts";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ApplicantApp, type ApplicantRoute } from "./applicant/ApplicantApp.tsx";
import { formatMessage, type SupportedLocale } from "./i18n";
import { createHttpApplicantClient } from "./lib/http-applicant-client.ts";
import { LOCALE_LABELS, useI18n } from "./lib/i18n.tsx";
import { matchRoute, type WebRouteMounts } from "./lib/routes.ts";
import { StaffConsoleApp } from "./staff/StaffConsoleApp.tsx";
import { AdminDomains } from "./staff/admin-editor/AdminDomains.tsx";
import { AdminFormEditor } from "./staff/admin-editor/AdminFormEditor.tsx";
import { AdminFormsList } from "./staff/admin-editor/AdminFormsList.tsx";
import { Button } from "./ui";
import {
  IconBrandMark,
  IconCompass,
  IconDownload,
  IconFolder,
  IconGlobe,
  IconPlay,
  IconSliders,
  IconUser,
} from "./ui/Icons.tsx";

export function navigate(to: string) {
  if (typeof window === "undefined") return;
  const curParams = new URLSearchParams(window.location.search);
  const curLang = curParams.get("lang");
  let nextUrl = to;
  if (curLang && !/[?&]lang=/.test(to) && to.startsWith("/")) {
    nextUrl = `${to}${to.includes("?") ? "&" : "?"}lang=${encodeURIComponent(curLang)}`;
  }
  const prevPath = window.location.pathname;
  window.history.pushState({}, "", nextUrl);
  if (window.location.pathname !== prevPath) {
    window.scrollTo({ top: 0 });
  }
  window.dispatchEvent(new PopStateEvent("popstate"));
}

function readInitialLang(fallback: Locale): SupportedLocale {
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
  subtle = false,
  icon,
  onNavigate,
  children,
}: {
  to: string;
  current: boolean;
  subtle?: boolean;
  icon?: ReactNode;
  onNavigate: (to: string) => void;
  children: ReactNode;
}) {
  return (
    <a
      className={`a2a-nav-link${subtle ? " a2a-nav-link-subtle" : ""}`}
      href={to}
      aria-current={current ? "page" : undefined}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        onNavigate(to);
      }}
    >
      {icon}
      <span>{children}</span>
    </a>
  );
}

const SHELL_LABELS: Record<
  Locale,
  {
    explore: string;
    simulate: string;
    builder: string;
    downloads: string;
    signIn: string;
    signOut: string;
    menu: string;
  }
> = {
  "zh-CN": {
    explore: "全球模板",
    simulate: "模拟演练",
    builder: "创建表单",
    downloads: "离线分发",
    signIn: "登录",
    signOut: "退出",
    menu: "导航菜单",
  },
  en: {
    explore: "Templates",
    simulate: "Practice Lab",
    builder: "Builder",
    downloads: "Offline Packs",
    signIn: "Sign in",
    signOut: "Sign out",
    menu: "Navigation menu",
  },
  ja: {
    explore: "テンプレート",
    simulate: "模擬演習",
    builder: "フォーム作成",
    downloads: "オフライン配信",
    signIn: "ログイン",
    signOut: "ログアウト",
    menu: "メニュー",
  },
  es: {
    explore: "Plantillas",
    simulate: "Simulación",
    builder: "Constructor",
    downloads: "Paquetes offline",
    signIn: "Iniciar sesión",
    signOut: "Salir",
    menu: "Menú de navegación",
  },
};

export function AppRouter({ mounts = {} }: { mounts?: WebRouteMounts }) {
  const { locale, setLocale, t } = useI18n();
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const [search, setSearch] = useState(() => window.location.search);
  const [sessionPrincipal, setSessionPrincipal] = useState<string | null>(null);
  const applicantClient = useMemo(() => createHttpApplicantClient(), []);

  useEffect(() => {
    const onPop = () => {
      setPathname(window.location.pathname);
      setSearch(window.location.search);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/auth/session", { headers: { Accept: "application/json" }, credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { authenticated?: boolean; principalId?: string } | null) => {
        if (!cancelled) {
          setSessionPrincipal(data?.authenticated && data.principalId ? data.principalId : null);
        }
      })
      .catch(() => {
        if (!cancelled) setSessionPrincipal(null);
      });
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  const handleNav = useCallback((to: string) => {
    navigate(to);
  }, []);

  const handleSignOut = useCallback(async () => {
    try {
      await fetch("/auth/logout", { method: "POST", credentials: "same-origin" });
    } catch {
      /* ignore */
    }
    setSessionPrincipal(null);
    window.location.reload();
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

  useEffect(() => {
    const loc = locale as SupportedLocale;
    const base = "A2A Form";
    const routeTitle: Record<string, string> = {
      home: `${base} · ${formatMessage(loc, "catalog.home.heading", undefined, base)}`,
      catalog: `${formatMessage(loc, "catalog.center.heading", undefined, "Catalog")} · ${base}`,
      catalogItem: `${formatMessage(loc, "catalog.center.heading", undefined, "Template")} · ${base}`,
      simulate: `${formatMessage(loc, "catalog.nav.simulate", undefined, "Simulation")} · ${base}`,
      builder: `${SHELL_LABELS[locale].builder} · ${base}`,
      downloads: `${SHELL_LABELS[locale].downloads} · ${base}`,
      workspace: `${t("nav.myCases")} · ${base}`,
      staffInbox: `${t("nav.staff")} · ${base}`,
      adminForms: `${t("nav.admin")} · ${base}`,
    };
    document.title = routeTitle[route.kind] ?? base;
  }, [route.kind, locale, t]);

  let content: ReactNode;
  switch (route.kind) {
    case "home": {
      const CustomHome = mounts.HomePage;
      content = CustomHome ? <CustomHome onNavigate={handleNav} /> : <HomePage />;
      break;
    }
    case "catalog": {
      const CatalogPage = mounts.CatalogPage;
      content = CatalogPage ? <CatalogPage onNavigate={handleNav} /> : <HomePage />;
      break;
    }
    case "catalogItem": {
      const CatalogItemPage = mounts.CatalogItemPage;
      content = CatalogItemPage ? (
        <CatalogItemPage resourceId={route.resourceId} onNavigate={handleNav} />
      ) : (
        <HomePage />
      );
      break;
    }
    case "simulate": {
      const SimulatePage = mounts.SimulatePage;
      content = SimulatePage ? (
        <SimulatePage slug={route.slug} onNavigate={handleNav} />
      ) : (
        <HomePage />
      );
      break;
    }
    case "workspace": {
      const WorkspacePage = mounts.WorkspacePage;
      content = WorkspacePage ? (
        <WorkspacePage section={route.section} onNavigate={handleNav} />
      ) : (
        <ApplicantApp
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
      content = DownloadsPage ? <DownloadsPage onNavigate={handleNav} /> : <HomePage />;
      break;
    }
    case "builder": {
      const BuilderPage = mounts.BuilderPage;
      content = BuilderPage ? (
        <BuilderPage slug={route.slug} onNavigate={handleNav} />
      ) : route.slug ? (
        <AdminFormEditor slug={route.slug} onNavigate={handleNav} />
      ) : (
        <AdminFormsList onNavigate={handleNav} />
      );
      break;
    }
    case "contributions": {
      const ContributionsPage = mounts.ContributionsPage;
      content = ContributionsPage ? (
        <ContributionsPage contributionId={route.contributionId} onNavigate={handleNav} />
      ) : (
        <AdminFormsList onNavigate={handleNav} />
      );
      break;
    }
    case "reviews": {
      const ReviewsPage = mounts.ReviewsPage;
      content = ReviewsPage ? (
        <ReviewsPage reviewId={route.reviewId} onNavigate={handleNav} />
      ) : (
        <StaffConsoleApp view="staff-queue" onNavigate={handleNav} />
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
          key={`form-${route.slug}`}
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
          key={`confirm-${route.confirmationId}`}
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
        <StaffConsoleApp view="staff-queue" onNavigate={handleNav} />
      );
      break;
    }
    case "staffCase": {
      const StaffCasePage = mounts.StaffCasePage;
      content = StaffCasePage ? (
        <StaffCasePage caseId={route.caseId} />
      ) : (
        <StaffConsoleApp view="staff-case" caseId={route.caseId} onNavigate={handleNav} />
      );
      break;
    }
    case "adminForms": {
      const AdminFormsPage = mounts.AdminFormsPage;
      content = AdminFormsPage ? (
        <AdminFormsPage />
      ) : (
        <AdminFormsList onNavigate={handleNav} />
      );
      break;
    }
    case "adminDomains": {
      content = <AdminDomains onNavigate={handleNav} />;
      break;
    }
    case "adminFormEdit": {
      const AdminFormEditPage = mounts.AdminFormEditPage;
      content = AdminFormEditPage ? (
        <AdminFormEditPage slug={route.slug} />
      ) : (
        <AdminFormEditor slug={route.slug} onNavigate={handleNav} />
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
          <Button variant="primary" onClick={() => handleNav("/")}>
            {t("nav.home")}
          </Button>
        </section>
      );
      break;
  }

  if (isApplicantRoute) {
    return <>{content}</>;
  }

  const sl = SHELL_LABELS[locale];
  const loginHref = `/auth/login?returnTo=${encodeURIComponent(pathname + search)}&lang=${encodeURIComponent(locale)}`;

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
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                handleNav("/");
              }}
            >
              <span className="a2a-brand-mark">
                <IconBrandMark size={16} />
              </span>
              <span>A2A Form</span>
            </a>
          </div>

          <nav
            className="a2a-nav"
            aria-label={t("app.title")}
          >
            <NavLink
              to="/catalog"
              current={route.kind === "catalog" || route.kind === "catalogItem"}
              icon={<IconCompass size={15} />}
              onNavigate={handleNav}
            >
              {sl.explore}
            </NavLink>
            <NavLink
              to="/simulate/us-ds160"
              current={route.kind === "simulate"}
              icon={<IconPlay size={14} />}
              onNavigate={handleNav}
            >
              {sl.simulate}
            </NavLink>
            <NavLink
              to="/builder"
              current={route.kind === "builder"}
              icon={<IconSliders size={15} />}
              onNavigate={handleNav}
            >
              {sl.builder}
            </NavLink>
            <NavLink
              to="/downloads"
              current={route.kind === "downloads"}
              icon={<IconDownload size={15} />}
              onNavigate={handleNav}
            >
              {sl.downloads}
            </NavLink>
            <NavLink
              to="/workspace"
              current={route.kind === "workspace"}
              icon={<IconFolder size={15} />}
              onNavigate={handleNav}
            >
              {t("nav.myCases")}
            </NavLink>

            <span className="a2a-nav-divider" aria-hidden="true" />

            <NavLink
              to="/staff"
              subtle
              current={route.kind === "staffInbox" || route.kind === "staffCase" || route.kind === "reviews"}
              onNavigate={handleNav}
            >
              {t("nav.staff")}
            </NavLink>
            <NavLink
              to="/admin/forms"
              subtle
              current={route.kind === "adminForms" || route.kind === "adminFormEdit" || route.kind === "adminDomains"}
              onNavigate={handleNav}
            >
              {t("nav.admin")}
            </NavLink>
          </nav>

          <div className="a2a-header-controls">
            <label className="a2a-lang-switcher" title={t("nav.language")}>
              <IconGlobe size={15} />
              <span className="a2a-sr-only">{t("nav.language")}</span>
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

            {sessionPrincipal ? (
              <div className="a2a-row" style={{ gap: "6px", flexWrap: "nowrap" }}>
                <span className="a2a-badge a2a-badge-success">
                  <IconUser size={13} />
                  <span>{sessionPrincipal}</span>
                </span>
                <Button variant="ghost" size="sm" onClick={handleSignOut}>
                  {sl.signOut}
                </Button>
              </div>
            ) : (
              <a className="a2a-btn a2a-btn-secondary a2a-btn-sm" href={loginHref}>
                <IconUser size={14} />
                <span>{sl.signIn}</span>
              </a>
            )}
          </div>
        </div>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="a2a-main"
      >
        {content}
      </main>
    </div>
  );
}
