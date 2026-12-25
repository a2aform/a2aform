// A2A Form · G05 · Public route mount exports for G00-B integration (G05StaffMounts)
// while preserving 100% of original StaffConsoleApp, AdminFormsList, AdminFormEditor & AdminDomains exports.
import { createElement } from "react";
import type { WebRouteMounts } from "../lib/routes.ts";
import { StaffConsoleApp } from "./StaffConsoleApp.tsx";
import { AdminFormsList } from "./admin-editor/AdminFormsList.tsx";
import { AdminFormEditor } from "./admin-editor/AdminFormEditor.tsx";
import { AdminDomains } from "./admin-editor/AdminDomains.tsx";
import { BuilderPage } from "./builder/BuilderPage.tsx";
import { ContributionsPage } from "./contributions/ContributionsPage.tsx";
import { ReviewsPage } from "./reviews/ReviewsPage.tsx";

export {
  StaffConsoleApp,
  AdminFormsList,
  AdminFormEditor,
  AdminDomains,
  BuilderPage,
  ContributionsPage,
  ReviewsPage,
};
export { G05_I18N, g05Text } from "./g05-i18n.ts";

function defaultNavigate(to: string): void {
  if (typeof window === "undefined") return;
  window.history.pushState({}, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

function MountedStaffInboxPage() {
  return createElement(StaffConsoleApp, { view: "staff-queue", onNavigate: defaultNavigate });
}

function MountedStaffCasePage({ caseId }: { caseId: string }) {
  return createElement(StaffConsoleApp, { view: "staff-case", caseId, onNavigate: defaultNavigate });
}

function MountedAdminFormsPage() {
  return createElement(AdminFormsList, { onNavigate: defaultNavigate });
}

function MountedAdminFormEditPage({ slug }: { slug: string }) {
  return createElement(AdminFormEditor, { slug, onNavigate: defaultNavigate });
}

/**
 * G05 route mounts wired into AppRouter by G00-B (`<AppRouter mounts={{ ...G04CatalogMounts, ...G05StaffMounts }} />`).
 */
export const G05StaffMounts: Partial<WebRouteMounts> = {
  BuilderPage,
  ContributionsPage,
  ReviewsPage,
  StaffInboxPage: MountedStaffInboxPage,
  StaffCasePage: MountedStaffCasePage,
  AdminFormsPage: MountedAdminFormsPage,
  AdminFormEditPage: MountedAdminFormEditPage,
};
