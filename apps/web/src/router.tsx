import type { Locale } from "@a2aform/contracts";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApplicantApp, type ApplicantRoute } from "./applicant/ApplicantApp.tsx";
import { formatMessage, type SupportedLocale } from "./i18n";
import { createHttpApplicantClient } from "./lib/http-applicant-client.ts";
import { useI18n } from "./lib/i18n.tsx";
import { matchRoute, type WebRouteMounts } from "./lib/routes.ts";
import { StaffConsoleApp } from "./staff/StaffConsoleApp.tsx";
import { AdminDomains } from "./staff/admin-editor/AdminDomains.tsx";
import { AdminFormEditor } from "./staff/admin-editor/AdminFormEditor.tsx";
import { AdminFormsList } from "./staff/admin-editor/AdminFormsList.tsx";
import { Button } from "./ui";
import { Globe2, ChevronDown, Menu, LogOut } from "lucide-react";
import { msg } from "./catalog/assist/words";
import "./catalog/assist/help.css";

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
  const [compact, setCompact] = useState(() => typeof window !== "undefined" && window.matchMedia?.("(max-width: 680px)").matches);
  useEffect(() => {
    const media = window.matchMedia?.("(max-width: 680px)");
    if (!media) return;
    const resize = () => setCompact(media.matches);
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);
  const menuRef = useRef<HTMLDetailsElement>(null);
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
    if (window.dispatchEvent(new Event("assist:leaving", { cancelable:true }))) navigate(to);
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

  useEffect(() => {
    const dismiss = (event: Event) => {
      const m = menuRef.current;
      if (m?.open && !m.contains(event.target as Node)) m.open = false;
    };
    const escape = (e: KeyboardEvent) => {
      const menu = menuRef.current;
      if (e.key === "Escape" && menu?.open) {
        menu.open = false;
        menu.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("keydown", escape);
    };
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
      home: `${base} · ${msg(loc)("heading")}`,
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
    <div className={route.kind === "home" ? "a2a-shell assist-shell" : "a2a-shell"}>
      <a href="#main-content" className="a2a-skip-link">
        {t("a11y.skip")}
      </a>
      <header className="simple-head">
        <nav className="simple-inner" aria-label={t("app.title")}>
          <a className="simple-brand" href="/" onClick={(e) => {
            if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
              e.preventDefault();
              if (route.kind === "home") window.dispatchEvent(new Event("assist:home"));
              else handleNav("/");
            }
          }}>
            <svg width="32" height="34" viewBox="0 0 32 34" aria-hidden="true" fill="none">
              <path d="M4 7Q4 2 9 2H20L29 11V27Q29 32 24 32H9Q4 32 4 27Z" fill="currentColor"/>
              <path d="M19 2V9Q19 12 22 12H29Z" fill="#9ad3b9"/>
              <path d="m10 19 4.4 4.4 8-8" stroke="white" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            A2A Form
          </a>
          {!compact && <div className="simple-nav">
            <NavLink to="/catalog" current={route.kind === "catalog"} onNavigate={handleNav}>{msg(initialLocale)("resources")}</NavLink>
            <NavLink to="/workspace" current={route.kind === "workspace"} onNavigate={handleNav}>{t("nav.myCases")}</NavLink>
          </div>}
          <label className="simple-language">
            <Globe2 size={17} aria-hidden="true"/>
            <span>{{ "zh-CN": "中文", en: "EN", ja: "日本語", es: "ES" }[locale]}</span>
            <ChevronDown size={13} aria-hidden="true"/>
            <select data-testid="language-switcher" value={locale} aria-label={{ "zh-CN": "语言", en: "Language", ja: "言語", es: "Idioma" }[locale]} onChange={e => setLocale(e.target.value as Locale)}>
              <option value="zh-CN">简体中文</option><option value="en">English</option>
              <option value="ja">日本語</option><option value="es">Español</option>
            </select>
          </label>
          {!sessionPrincipal && <a className="simple-login" href={loginHref}>{sl.signIn}</a>}
          <details ref={menuRef} className="simple-menu">
            <summary aria-label={sl.menu}><Menu size={21} aria-hidden="true"/></summary>
            <div className="simple-options">
              {[
                ...(compact ? [["/catalog", msg(initialLocale)("resources")], ["/workspace", t("nav.myCases")]] : []),
                ["/catalog?simulatable=true", sl.simulate], ["/builder", sl.builder],
                ["/downloads", sl.downloads], ["/staff", t("nav.staff")], ["/admin/forms", t("nav.admin")],
              ].map(([url,label]) => <NavLink key={url} to={url!} current={pathname === url} onNavigate={to=>{
                if (menuRef.current) menuRef.current.open = false;
                handleNav(to);
              }}>{label}</NavLink>)}
              {sessionPrincipal && <button type="button" onClick={handleSignOut}><LogOut size={16}/>{sl.signOut}</button>}
            </div>
          </details>
        </nav>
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
