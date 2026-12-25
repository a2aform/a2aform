import type {
  CatalogEntryKind,
  CatalogResourceItem,
  CatalogReviewStatus,
  FormDefinitionSpec,
  LocalForkMetadata,
  LocalizedText,
  PackageKind,
  RevocationTombstone,
  SimulationScenarioId,
  TemplateContribution,
  TemplateLicense,
  VersionDiffItem,
  VersionDiffReport,
} from "@a2aform/contracts";

export type CatalogConnectionMode = "online" | "mirror" | "offline";
export type CatalogDataSourceMode = "live_http" | "synthetic_fallback" | "offline_local";

export interface CatalogVersionEntry {
  version: string;
  date: string;
  status: "current" | "historical" | "revoked";
  summary: LocalizedText;
  changes?: VersionDiffItem[];
}

export interface CatalogEntryDetail extends CatalogResourceItem {
  originalTitle: string;
  aliases: string[];
  purpose: LocalizedText;
  audience: LocalizedText;
  requiredMaterials: LocalizedText[];
  fillingSteps: LocalizedText[];
  commonMistakes: LocalizedText[];
  versionHistory: CatalogVersionEntry[];
  relatedIds: string[];
  /** Groups related distinct resources (e.g. DS-160 practice + DS-160 guide) without merging rights. */
  groupKey?: string;
  isDeprecated?: boolean;
  isOfficialInstance?: boolean;
  instanceSlug?: string;
  estimatedBytes?: number;
  fileFormat?: string;
  evidenceNote?: LocalizedText;
  simulationScenarioId?: SimulationScenarioId;
  definition?: FormDefinitionSpec;
  /** Optional newer upstream version metadata for demonstrating diff & selective upgrade (EX-07). */
  upstreamUpdate?: {
    version: string;
    publishedAt: string;
    definition: FormDefinitionSpec;
    diff: VersionDiffReport;
  };
}

export interface CatalogFilterState {
  q: string;
  country: string;
  category: string;
  lang: string;
  year: string;
  kind: CatalogEntryKind | "";
  reviewStatus: CatalogReviewStatus | "";
  downloadable: boolean;
  simulatable: boolean;
  includeHistorical: boolean;
  pageSize: number;
  cursor: number;
}

export const DEFAULT_CATALOG_FILTER: CatalogFilterState = {
  q: "",
  country: "",
  category: "",
  lang: "",
  year: "",
  kind: "",
  reviewStatus: "",
  downloadable: false,
  simulatable: false,
  includeHistorical: false,
  pageSize: 8,
  cursor: 0,
};

export interface CatalogSearchPageResult {
  items: CatalogEntryDetail[];
  total: number;
  cursor: number;
  nextCursor: number | null;
  prevCursor: number | null;
  dataSource: CatalogDataSourceMode;
}

export interface InstalledTemplateRecord {
  localId: string;
  templateId: string;
  title: LocalizedText;
  installedVersion: string;
  upstreamVersion: string;
  forkMeta: LocalForkMetadata;
  localModifiedKeys: string[];
  localDefinition: FormDefinitionSpec;
  license: TemplateLicense;
  sourceOrigin: string;
  installedAt: string;
  revoked?: RevocationTombstone;
}

export interface SignedOfflineBundle {
  formatVersion: "a2aform.package.v1";
  packageId: string;
  packageKind: PackageKind;
  packageVersion: string;
  catalogVersion: string;
  schemaVersion: string;
  minimumClientVersion: string;
  generatedAt: string;
  expiresAt: string;
  publisher: string;
  source: string;
  licenses: string[];
  keyId: string;
  signature: string;
  contentDigest: string;
  revokedItems: RevocationTombstone[];
  templates: Array<{
    id: string;
    version: string;
    title: LocalizedText;
    country: string;
    category: string;
    lang: string;
    sourceOrigin: string;
    license: TemplateLicense;
    definition: FormDefinitionSpec;
  }>;
}

export interface LocalNotificationItem {
  id: string;
  category: "case" | "contribution" | "revocation";
  title: LocalizedText;
  body: LocalizedText;
  createdAt: string;
  read: boolean;
  targetPath?: string;
}

export interface FeedbackReportRecord {
  reportId: string;
  resourceId: string;
  kind: "error" | "broken_link" | "outdated";
  note: string;
  createdAt: string;
}

export interface CatalogStoreSnapshot {
  connectionMode: CatalogConnectionMode;
  mirrorOrigin: string;
  lastSyncAt: string;
  outboundRequestCount: number;
  blockedOutboundCount: number;
  searchHistory: string[];
  favorites: string[];
  recentlyViewed: string[];
  installedTemplates: InstalledTemplateRecord[];
  contributions: TemplateContribution[];
  notifications: LocalNotificationItem[];
  feedbackReports: FeedbackReportRecord[];
}
