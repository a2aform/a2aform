import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./ui/tokens.css";
import "./ui/components.css";
import "./lib/styles.css";
import { G04CatalogMounts } from "./catalog/index.ts";
import { G02IdentityMounts } from "./identity/index.ts";
import { I18nProvider } from "./lib/i18n.tsx";
import type { WebRouteMounts } from "./lib/routes.ts";
import { AppRouter } from "./router.tsx";
import { G05StaffMounts } from "./staff/index.ts";

const INTEGRATED_MOUNTS: WebRouteMounts = {
  ...G04CatalogMounts,
  BuilderPage: G05StaffMounts.BuilderPage,
  ContributionsPage: G05StaffMounts.ContributionsPage,
  ReviewsPage: G05StaffMounts.ReviewsPage,
  AuthPage: G02IdentityMounts.AuthPage,
};

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Missing #root mount element.");
}

createRoot(rootEl).render(
  <StrictMode>
    <I18nProvider>
      <AppRouter mounts={INTEGRATED_MOUNTS} />
    </I18nProvider>
  </StrictMode>,
);
