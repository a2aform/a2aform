import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "./lib/i18n.tsx";
import "./lib/styles.css";
import { AppRouter } from "./router.tsx";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Missing #root mount element.");
}

createRoot(rootEl).render(
  <StrictMode>
    <I18nProvider>
      <AppRouter />
    </I18nProvider>
  </StrictMode>,
);
