import "./catalog.css";
import "./discovery.css";
import type { WebRouteMounts } from "../lib/routes";
import { CatalogDetailPage } from "./CatalogDetailPage";
import { CatalogHomePage } from "./CatalogHomePage";
import { DualAgentSimulatePage } from "./DualAgentSimulatePage";
import { GlobalCatalogPage } from "./GlobalCatalogPage";
import { OfflineDownloadsPage } from "./OfflineDownloadsPage";
import { UserWorkspacePage } from "./UserWorkspacePage";

/**
 * G04 WebRouteMounts bundle for G00-B wiring into AppRouter:
 *   <AppRouter mounts={{ ...G04CatalogMounts, ...G05StaffMounts }} />
 *
 * Preserves existing /f/relocation, /confirm/:id, and /me/cases ApplicantApp flows unchanged.
 */
export const G04CatalogMounts: Partial<WebRouteMounts> = {
  HomePage: CatalogHomePage,
  CatalogPage: GlobalCatalogPage,
  CatalogItemPage: CatalogDetailPage,
  SimulatePage: DualAgentSimulatePage,
  WorkspacePage: UserWorkspacePage,
  DownloadsPage: OfflineDownloadsPage,
};

export { CatalogHomePage, type CatalogHomePageProps } from "./CatalogHomePage";
export { GlobalCatalogPage, type GlobalCatalogPageProps } from "./GlobalCatalogPage";
export { CatalogDetailPage, type CatalogDetailPageProps } from "./CatalogDetailPage";
export { DualAgentSimulatePage, type DualAgentSimulatePageProps } from "./DualAgentSimulatePage";
export { UserWorkspacePage, type UserWorkspacePageProps, type WorkspaceSectionId } from "./UserWorkspacePage";
export { OfflineDownloadsPage, type OfflineDownloadsPageProps } from "./OfflineDownloadsPage";
export { ContributionModal, type ContributionModalProps } from "./ContributionModal";
export { CatalogI18nBridge } from "./CatalogI18nBridge";
export { CatalogNavHeader, type CatalogNavHeaderProps } from "./CatalogNavHeader";
export { AllowedActionButtons, ResourceStatusBadges } from "./ResourceBadges";
export { CatalogClient, getSharedCatalogClient, type CatalogClientOptions } from "./client";
export {
  ALL_SIMULATION_SCENARIOS,
  SIMULATION_SCENARIOS,
  clearSimulationSession,
  createInitialSimulationSession,
  evaluateSimulationTurn,
  getSimulationScenario,
} from "./scenarios";
export {
  buildSearchSuggestions,
  expandSearchTokens,
  normalizeSearchToken,
  searchAndFilterCatalog,
  type SearchFilterResult,
  type SearchSuggestion,
} from "./search";
export {
  INITIAL_INSTALLED_TEMPLATES,
  INITIAL_SEED_CONTRIBUTIONS,
  INITIAL_SEED_NOTIFICATIONS,
  SYNTHETIC_CATALOG_ITEMS,
} from "./seed-data";
export {
  DEFAULT_CATALOG_FILTER,
  type CatalogConnectionMode,
  type CatalogDataSourceMode,
  type CatalogEntryDetail,
  type CatalogFilterState,
  type CatalogSearchPageResult,
  type CatalogStoreSnapshot,
  type CatalogVersionEntry,
  type FeedbackReportRecord,
  type InstalledTemplateRecord,
  type LocalNotificationItem,
  type SignedOfflineBundle,
} from "./types";
