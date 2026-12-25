import type { ComponentType } from "react";

export type MatchedRoute =
  | { kind: "home" }
  | { kind: "catalog" }
  | { kind: "catalogItem"; resourceId: string }
  | { kind: "simulate"; slug: string }
  | { kind: "workspace"; section?: string }
  | { kind: "downloads" }
  | { kind: "builder"; slug?: string }
  | { kind: "contributions"; contributionId?: string }
  | { kind: "reviews"; reviewId?: string }
  | { kind: "form"; slug: string }
  | { kind: "confirm"; confirmationId: string }
  | { kind: "myCases" }
  | { kind: "myGrants" }
  | { kind: "staffInbox" }
  | { kind: "staffCase"; caseId: string }
  | { kind: "adminForms" }
  | { kind: "adminFormEdit"; slug: string }
  | { kind: "adminDomains" }
  | { kind: "auth"; subPath: string }
  | { kind: "notFound"; pathname: string };

export function matchRoute(pathname: string): MatchedRoute {
  if (pathname === "/" || pathname === "") return { kind: "home" };

  if (pathname === "/catalog" || pathname === "/templates") {
    return { kind: "catalog" };
  }
  const catalogMatch = pathname.match(/^\/(?:catalog|templates)\/([A-Za-z0-9_.-]{1,128})$/);
  if (catalogMatch?.[1]) {
    return { kind: "catalogItem", resourceId: catalogMatch[1] };
  }

  const simMatch = pathname.match(/^\/simulate\/([a-z0-9][a-z0-9-]{0,79})$/);
  if (simMatch?.[1]) {
    return { kind: "simulate", slug: simMatch[1] };
  }

  if (pathname === "/workspace") return { kind: "workspace" };
  const wsMatch = pathname.match(/^\/workspace\/([a-z0-9-]{1,64})$/);
  if (wsMatch?.[1]) return { kind: "workspace", section: wsMatch[1] };

  if (pathname === "/downloads") return { kind: "downloads" };

  if (pathname === "/builder") return { kind: "builder" };
  const builderMatch = pathname.match(/^\/builder\/([a-z0-9][a-z0-9-]{0,79})$/);
  if (builderMatch?.[1]) return { kind: "builder", slug: builderMatch[1] };

  if (pathname === "/contributions") return { kind: "contributions" };
  const contribMatch = pathname.match(/^\/contributions\/([A-Za-z0-9_-]{1,128})$/);
  if (contribMatch?.[1]) return { kind: "contributions", contributionId: contribMatch[1] };

  if (pathname === "/reviews") return { kind: "reviews" };
  const reviewMatch = pathname.match(/^\/reviews\/([A-Za-z0-9_-]{1,128})$/);
  if (reviewMatch?.[1]) return { kind: "reviews", reviewId: reviewMatch[1] };

  const formMatch = pathname.match(/^\/f\/([a-z0-9][a-z0-9-]{0,79})$/);
  if (formMatch?.[1]) return { kind: "form", slug: formMatch[1] };

  const confirmMatch = pathname.match(/^\/confirm\/([A-Za-z0-9_-]{1,128})$/);
  if (confirmMatch?.[1]) {
    return { kind: "confirm", confirmationId: confirmMatch[1] };
  }

  if (pathname === "/me/cases") return { kind: "myCases" };
  if (pathname === "/me/grants") return { kind: "myGrants" };
  if (pathname === "/staff" || pathname === "/staff/inbox") {
    return { kind: "staffInbox" };
  }

  const staffCaseMatch = pathname.match(/^\/staff\/cases\/([A-Za-z0-9_-]{1,128})$/);
  if (staffCaseMatch?.[1]) {
    return { kind: "staffCase", caseId: staffCaseMatch[1] };
  }

  if (pathname === "/admin/forms") return { kind: "adminForms" };
  if (pathname === "/admin/domains") return { kind: "adminDomains" };

  const adminFormMatch = pathname.match(/^\/admin\/forms\/([a-z0-9][a-z0-9-]{0,79})$/);
  if (adminFormMatch?.[1]) {
    return { kind: "adminFormEdit", slug: adminFormMatch[1] };
  }

  if (pathname.startsWith("/auth/")) {
    return { kind: "auth", subPath: pathname.slice("/auth/".length) };
  }

  return { kind: "notFound", pathname };
}

/**
 * Mount points for UI lanes:
 * - G02 (apps/web/src/identity/): AuthPage, GrantsPage
 * - G04 (apps/web/src/catalog/, apps/web/src/applicant/): HomePage, CatalogPage, CatalogItemPage, SimulatePage, WorkspacePage, DownloadsPage, FormPage, ConfirmationPage, MyCasesPage
 * - G05 (apps/web/src/staff/): BuilderPage, ContributionsPage, ReviewsPage, StaffInboxPage, StaffCasePage, AdminFormsPage, AdminFormEditPage
 */
export interface WebRouteMounts {
  HomePage?: ComponentType<{ onNavigate?: (to: string) => void }>;
  CatalogPage?: ComponentType<{ onNavigate?: (to: string) => void }>;
  CatalogItemPage?: ComponentType<{ resourceId: string; onNavigate?: (to: string) => void }>;
  SimulatePage?: ComponentType<{ slug: string; onNavigate?: (to: string) => void }>;
  WorkspacePage?: ComponentType<{ section?: string; onNavigate?: (to: string) => void }>;
  DownloadsPage?: ComponentType<{ onNavigate?: (to: string) => void }>;
  BuilderPage?: ComponentType<{ slug?: string; onNavigate?: (to: string) => void }>;
  ContributionsPage?: ComponentType<{ contributionId?: string; onNavigate?: (to: string) => void }>;
  ReviewsPage?: ComponentType<{ reviewId?: string; onNavigate?: (to: string) => void }>;
  FormPage?: ComponentType<{ slug: string }>;
  ConfirmationPage?: ComponentType<{ confirmationId: string }>;
  MyCasesPage?: ComponentType;
  GrantsPage?: ComponentType;
  AuthPage?: ComponentType<{ subPath: string }>;
  StaffInboxPage?: ComponentType;
  StaffCasePage?: ComponentType<{ caseId: string }>;
  AdminFormsPage?: ComponentType;
  AdminFormEditPage?: ComponentType<{ slug: string }>;
}
