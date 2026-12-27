import { CATALOG_ENTRY_KINDS } from "@a2aform/contracts";
import { DEFAULT_CATALOG_FILTER, type CatalogFilterState } from "./types";
import { navigatePath } from "./CatalogNavHeader";

export const COUNTRIES = ["US", "CN", "JP", "ES", "GLOBAL"];
export const CATEGORIES = [
  "visa", "tax", "court", "disclosure", "hr", "procurement", "finance",
  "education", "community", "medical", "immigration",
];
export const KINDS = CATALOG_ENTRY_KINDS;

export type CatalogView = "grid" | "list";

export function parseCatalogSearch(search: string): { filter: CatalogFilterState; view: CatalogView; panel?: boolean } {
  const params = new URLSearchParams(search);
  const cursor = Number(params.get("cursor"));
  const review = params.get("reviewStatus");
  const panel = params.get("panel");
  return {
    panel: panel === "open" ? true : panel === "closed" ? false : undefined,
    view: params.get("view") === "list" ? "list" : "grid",
    filter: {
      ...DEFAULT_CATALOG_FILTER,
      q: params.get("q") ?? "",
      country: params.get("country") ?? "",
      category: params.get("category") ?? "",
      lang: params.get("formLang") ?? "",
      year: params.get("year") ?? "",
      kind: KINDS.find((kind) => kind === params.get("kind")) ?? "",
      reviewStatus: review === "verified" || review === "historical" ? review : "",
      downloadable: params.get("downloadable") === "true",
      simulatable: params.get("simulatable") === "true",
      includeHistorical: params.get("includeHistorical") === "true",
      cursor: Number.isSafeInteger(cursor) && cursor > 0 ? cursor : 0,
    },
  };
}

// Only carry discovery parameters. The router owns the interface language (?lang).
export function catalogPath(filter: CatalogFilterState, view: CatalogView, panel?: boolean): string {
  const params = new URLSearchParams();
  const { lang, q, ...values } = filter;
  if (q.trim()) params.set("q", q.trim());
  if (lang) params.set("formLang", lang);
  for (const [key, value] of Object.entries(values)) {
    if (key !== "pageSize" && value) params.set(key, String(value));
  }
  if (view === "list") params.set("view", view);
  if (panel !== undefined) params.set("panel", panel ? "open" : "closed");
  const search = params.toString();
  return search ? "/catalog?" + search : "/catalog";
}

export function catalogReturnPath(): string {
  const path = typeof window !== "undefined" && window.history.state?.catalogReturn;
  return typeof path === "string" && path.startsWith("/catalog?") ? path : "/catalog";
}

// Keep local queries out of shared links, including when opening a related guide.
export function openDetail(id: string, onNavigate?: (to: string) => void, returnPath = "/catalog") {
  const to = "/catalog/" + encodeURIComponent(id);
  navigatePath(to, onNavigate);
  if (typeof window !== "undefined" && window.location.pathname === to) {
    window.history.replaceState({ ...window.history.state, catalogReturn: returnPath }, "");
  }
}
