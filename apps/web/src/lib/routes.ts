import type { ComponentType } from "react";

export type MatchedRoute =
  | { kind: "home" }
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
 * - G04 (apps/web/src/applicant/): FormPage, ConfirmationPage, MyCasesPage
 * - G05 (apps/web/src/staff/): StaffInboxPage, StaffCasePage, AdminFormsPage, AdminFormEditPage
 */
export interface WebRouteMounts {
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
