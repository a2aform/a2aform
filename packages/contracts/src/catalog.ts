/**
 * Public A2A Form Catalog, Template Exchange, Simulation, Contribution,
 * Distribution, and Authorization contracts frozen in G00-A.
 */
import { AppError } from "./errors.ts";
import { cryptoIdGenerator, systemClock, type ClockPort, type IdGeneratorPort } from "./ports.ts";
import { DEFAULT_LOCALE, type CaseStatus, type Id, type Locale, type Version } from "./types.ts";

// --- 1. Resource Boundaries & Rights ---

export const RESOURCE_BOUNDARY_KINDS = [
  "public_index",
  "reusable_template",
  "immutable_template_version",
  "official_instance",
  "local_fork",
  "formal_application",
  "simulation_practice",
  "community_contribution",
] as const;
export type ResourceBoundaryKind = (typeof RESOURCE_BOUNDARY_KINDS)[number];

export const CATALOG_ENTRY_KINDS = [
  "form_page",
  "file_entry",
  "directory",
  "guide",
  "template",
  "simulation",
  "official_instance",
] as const;
export type CatalogEntryKind = (typeof CATALOG_ENTRY_KINDS)[number];

export const CATALOG_REVIEW_STATUSES = [
  "unreviewed",
  "pending",
  "verified",
  "rejected",
  "revoked",
  "historical",
] as const;
export type CatalogReviewStatus = (typeof CATALOG_REVIEW_STATUSES)[number];

export const REUSE_POLICIES = [
  "index_only",
  "practice_only",
  "blank_redistributable",
  "may_instantiate_after_review",
] as const;
export type ReusePolicy = (typeof REUSE_POLICIES)[number];

export const CATALOG_ALLOWED_ACTIONS = [
  "view_source",
  "download_blank",
  "clone_local",
  "simulate",
  "ai_assist",
  "official_intake",
] as const;
export type CatalogAllowedAction = (typeof CATALOG_ALLOWED_ACTIONS)[number];

export interface TemplateLicense {
  spdxId?: string;
  attribution?: string;
  reusePolicy: ReusePolicy;
  indexAllowed: boolean;
  redistributeOriginalAllowed: boolean;
  templateReuseAllowed: boolean;
  derivativeAllowed: boolean;
  translationAllowed: boolean;
  /** Must default to false; never granted automatically by copying or moderation approval. */
  officialIntakeAuthorized: boolean;
}

export interface TemplateCapability {
  canViewSource: boolean;
  canDownloadBlank: boolean;
  canCloneLocal: boolean;
  canSimulate: boolean;
  canAiAssist: boolean;
  canOfficialIntake: boolean;
  web: boolean;
  mcp: boolean;
  a2a: boolean;
}

// --- 2. Composable Field Engine & Declarative Rule Engine (G01 / G04 / G05) ---

export const EXTENDED_FIELD_TYPES = [
  "text",
  "textarea",
  "number",
  "integer",
  "decimal",
  "money",
  "percentage",
  "date",
  "time",
  "dateRange",
  "boolean",
  "radio",
  "multiselect",
  "select",
  "country",
  "personName",
  "address",
  "email",
  "phone",
  "identifier",
  "identityDocument",
  "attachment",
  "file",
  "image",
  "declaration",
  "composite",
  "group",
  "step",
  "dynamic",
  "calculated",
  "readonly",
] as const;
export type ExtendedFieldType = (typeof EXTENDED_FIELD_TYPES)[number];

export const DECLARATIVE_RULE_OPS = [
  "required",
  "requiredIf",
  "visibleIf",
  "enabledIf",
  "min",
  "max",
  "minLength",
  "maxLength",
  "pattern",
  "enum",
  "equals",
  "notEquals",
  "contains",
  "before",
  "after",
  "dateRange",
  "sum",
  "compare",
  "allOf",
  "anyOf",
  "not",
  "fileRequired",
  "fileType",
  "fileSize",
  "groupMinItems",
  "groupMaxItems",
] as const;
export type DeclarativeRuleOp = (typeof DECLARATIVE_RULE_OPS)[number];

export const VALIDATION_SEVERITIES = [
  "ERROR",
  "WARNING",
  "INFO",
  "NEEDS_CONFIRMATION",
  "NEEDS_ATTACHMENT",
] as const;
export type ValidationSeverity = (typeof VALIDATION_SEVERITIES)[number];

export interface UnifiedValidationIssue {
  errorCode: string;
  fieldPath: string;
  sectionId?: string;
  severity: ValidationSeverity;
  messageKey: string;
  messageParams?: Record<string, string | number | boolean>;
  reason: string;
  suggestedAction: string;
  blocking: boolean;
}

export type LocalizedText = Partial<Record<Locale, string>> & { [locale: string]: string | undefined };

export interface FieldOptionSpec {
  value: string;
  label: string | LocalizedText;
  disabled?: boolean;
}

export interface DeclarativeConditionNode {
  op: DeclarativeRuleOp;
  fieldPath?: string;
  compareToFieldPath?: string;
  compareOp?: "eq" | "neq" | "lt" | "lte" | "gt" | "gte";
  value?: unknown;
  values?: unknown[];
  pattern?: string;
  min?: number;
  max?: number;
  children?: DeclarativeConditionNode[];
}

export interface VisibilityRuleSpec {
  ruleId: string;
  targetPath: string;
  condition: DeclarativeConditionNode;
}

export interface RequirementRuleSpec {
  ruleId: string;
  targetPath: string;
  condition: DeclarativeConditionNode;
}

export interface ValidationRuleSpec {
  ruleId: string;
  errorCode: string;
  targetPath: string;
  sectionId?: string;
  severity?: ValidationSeverity;
  condition: DeclarativeConditionNode;
  messageKey: string;
  suggestedActionKey?: string;
}

export interface AttachmentRequirementSpec {
  requirementId: string;
  fieldPath: string;
  label: string | LocalizedText;
  acceptedMediaTypes: string[];
  maxBytes: number;
  required: boolean;
  requiredWhen?: DeclarativeConditionNode;
}

export const SENSITIVE_FIELD_CATEGORIES = [
  "none",
  "identity",
  "tax",
  "asset",
  "medical",
  "bank",
  "address",
  "family",
  "id_image",
  "signature",
] as const;
export type SensitiveFieldCategory = (typeof SENSITIVE_FIELD_CATEGORIES)[number];

export interface FormFieldSpec {
  key: string;
  type: ExtendedFieldType;
  label: string | LocalizedText;
  help?: string | LocalizedText;
  placeholder?: string | LocalizedText;
  defaultValue?: unknown;
  required: boolean;
  readOnly?: boolean;
  webOnly?: boolean;
  aiAssistAllowed?: boolean;
  sensitivity?: SensitiveFieldCategory;
  sectionId?: string;
  options?: FieldOptionSpec[];
  currencyCode?: string;
  precision?: number;
  minItems?: number;
  maxItems?: number;
  children?: FormFieldSpec[];
  calculationExpr?: {
    op: "sum" | "count" | "concat";
    sourcePaths: string[];
  };
}

export interface FormSectionSpec {
  sectionId: string;
  stepIndex?: number;
  title: string | LocalizedText;
  description?: string | LocalizedText;
  fieldKeys: string[];
}

export interface FormDefinitionSpec {
  schemaVersion: string;
  slug: string;
  title: string | LocalizedText;
  description?: string | LocalizedText;
  jurisdiction: string;
  category: string;
  applicableYear?: number;
  sourceLocale: string;
  supportedLocales: Locale[];
  defaultLocale: Locale;
  sections: FormSectionSpec[];
  fields: FormFieldSpec[];
  visibilityRules: VisibilityRuleSpec[];
  requirementRules: RequirementRuleSpec[];
  validationRules: ValidationRuleSpec[];
  attachmentRequirements: AttachmentRequirementSpec[];
}

// --- 3. Lifecycle & Version Models (G01 / G03 / G05 / G07) ---

export const TEMPLATE_LIFECYCLE_STATUSES = [
  "DRAFT",
  "TRIAL",
  "PENDING_REVIEW",
  "PUBLISHED",
  "SUSPENDED",
  "REVOKED",
  "ARCHIVED",
] as const;
export type TemplateLifecycleStatus = (typeof TEMPLATE_LIFECYCLE_STATUSES)[number];

export const TEMPLATE_VISIBILITY_SCOPES = [
  "private",
  "members",
  "organization",
  "unlisted_link",
  "public",
] as const;
export type TemplateVisibilityScope = (typeof TEMPLATE_VISIBILITY_SCOPES)[number];

export interface FormSource {
  sourceId: Id;
  country: string;
  countryZh?: string;
  countryEn?: string;
  title: string;
  code?: string;
  category: string;
  kind: CatalogEntryKind;
  lang: string;
  publisher?: string;
  url: string;
  sourceOrigin: string;
  checkedAt?: string;
  flags?: string[];
  keywords?: string[];
  reviewStatus: CatalogReviewStatus;
}

export interface FormTemplate {
  templateId: Id;
  boundaryKind: "reusable_template" | "local_fork";
  ownerTenantId?: Id;
  authorId: Id;
  visibility: TemplateVisibilityScope;
  lifecycleStatus: TemplateLifecycleStatus;
  latestPublishedVersion?: string;
  sourceId?: Id;
  license: TemplateLicense;
  capabilities: TemplateCapability;
  forkMeta?: LocalForkMetadata;
  createdAt: string;
  updatedAt: string;
}

export interface TemplateVersion {
  templateId: Id;
  version: string;
  versionNumber: Version;
  boundaryKind: "immutable_template_version";
  immutableDigest: string;
  definition: FormDefinitionSpec;
  license: TemplateLicense;
  capabilities: TemplateCapability;
  publishedAt: string;
  revokedAt?: string;
}

export interface LocalForkMetadata {
  localTemplateId: Id;
  upstreamTemplateId: Id;
  upstreamVersion: string;
  sourceId?: Id;
  license: TemplateLicense;
  attribution?: string;
  lastSyncedAt: string;
  localRevision: Version;
  forkStatus: "clean" | "modified" | "diverged";
}

export interface FormInstanceSpec {
  instanceId: Id;
  boundaryKind: "official_instance";
  tenantId: Id;
  recipientName: string;
  slug: string;
  pinnedTemplateId: Id;
  pinnedTemplateVersion: string;
  status: "ACTIVE" | "PAUSED" | "CLOSED";
  authRequirement: "anonymous" | "authenticated" | "organization";
  allowCorrections: boolean;
  retentionDays: number;
  opensAt?: string;
  closesAt?: string;
  supportedLocales: Locale[];
}

export interface FormDraftSpec {
  draftId: Id;
  caseId: Id;
  instanceId: Id;
  applicantId: Id;
  pinnedTemplateVersion: string;
  version: Version;
  values: Record<string, unknown>;
  updatedAt: string;
}

export interface FormSubmissionSpec {
  submissionId: Id;
  caseId: Id;
  instanceId: Id;
  applicantId: Id;
  pinnedTemplateVersion: string;
  caseVersion: Version;
  confirmationId: Id;
  sanitizedValues: Record<string, unknown>;
  submittedAt: string;
}

export interface SubmissionReceiptSpec {
  receiptId: Id;
  caseId: Id;
  submissionId: Id;
  version: Version;
  submittedAt: string;
}

export interface CorrectionRequestSpec {
  correctionId: Id;
  caseId: Id;
  sourceVersion: Version;
  allowedFieldPaths: string[];
  reason: string;
  requestedBy: Id;
  createdAt: string;
}

export const VERSION_DIFF_CHANGE_KINDS = [
  "FIELD_ADDED",
  "FIELD_REMOVED",
  "FIELD_TYPE_CHANGED",
  "RULE_CHANGED",
  "ATTACHMENT_CHANGED",
  "LOCALE_CHANGED",
  "LICENSE_CHANGED",
  "COMPATIBILITY_CHANGED",
] as const;
export type VersionDiffChangeKind = (typeof VERSION_DIFF_CHANGE_KINDS)[number];

export interface VersionDiffItem {
  kind: VersionDiffChangeKind;
  path: string;
  breaking: boolean;
  before?: unknown;
  after?: unknown;
  summary: string;
}

export interface VersionDiffReport {
  templateId: Id;
  fromVersion: string;
  toVersion: string;
  breaking: boolean;
  changes: VersionDiffItem[];
}

// --- 4. Simulation Engine & 13 Required Scenarios (G01 / G04 / G06 / G08) ---

export const SIMULATION_SCENARIO_IDS = [
  "us-ds160",
  "us-1040",
  "cn-civil-loan",
  "onboarding",
  "supplier",
  "relocation",
  "event",
  "travel-expense",
  "leave",
  "device",
  "club",
  "volunteer",
  "asset-interest-disclosure",
] as const;
export type SimulationScenarioId = (typeof SIMULATION_SCENARIO_IDS)[number];

export const SIMULATION_MODES = ["self_practice", "dual_agent"] as const;
export type SimulationMode = (typeof SIMULATION_MODES)[number];

export const SIMULATION_STATUSES = [
  "STARTED",
  "IN_PROGRESS",
  "NEEDS_FIX",
  "COMPLETED",
  "CLEARED",
] as const;
export type SimulationStatus = (typeof SIMULATION_STATUSES)[number];

export interface SimulationScenario {
  scenarioId: SimulationScenarioId | (string & {});
  boundaryKind: "simulation_practice";
  title: LocalizedText;
  jurisdiction: string;
  category: string;
  publicAffairsPracticeOnly: boolean;
  officialDisclaimer?: LocalizedText;
  sourceUrl?: string;
  definition: FormDefinitionSpec;
  syntheticMaterials: {
    materialId: string;
    label: LocalizedText;
    summary: LocalizedText;
    fieldsPatch: Record<string, unknown>;
  }[];
  typicalErrorPayload: Record<string, unknown>;
  expectedErrorCodes: string[];
  correctedPayload: Record<string, unknown>;
  completionCriteria: string[];
}

export interface SimulationSession {
  sessionId: Id;
  scenarioId: string;
  boundaryKind: "simulation_practice";
  mode: SimulationMode;
  status: SimulationStatus;
  locale: Locale;
  syntheticValues: Record<string, unknown>;
  lastIssues: UnifiedValidationIssue[];
  turnCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SimulationResult {
  sessionId: Id;
  scenarioId: string;
  passed: boolean;
  status: SimulationStatus;
  issues: UnifiedValidationIssue[];
  applicantAssistantGuidance?: string;
  intakeAssistantFeedback?: string;
  officialDisclaimer?: string;
  /** Invariant: must always equal 0; simulations never create cases, receipts, uploads, or emails. */
  formalSideEffectsCount: 0;
}

// --- 5. Contribution & Moderation Workflow (G01 / G02 / G03 / G05 / G07) ---

export const CONTRIBUTION_STATUSES = [
  "DRAFT",
  "SUBMITTED",
  "SCREENING",
  "IN_REVIEW",
  "CHANGES_REQUESTED",
  "APPROVED",
  "PUBLISHED",
  "REJECTED",
  "WITHDRAWN",
  "DELISTED",
] as const;
export type ContributionStatus = (typeof CONTRIBUTION_STATUSES)[number];

export const CONTRIBUTION_KINDS = [
  "source_url",
  "blank_template",
  "blank_file",
  "new_version",
  "translation",
  "correction",
  "simulation_scenario",
  "guide",
] as const;
export type ContributionKind = (typeof CONTRIBUTION_KINDS)[number];

export interface ContributionOutboundPreview {
  targetServiceOrigin: string;
  kind: ContributionKind;
  publicFields: {
    title: string;
    purpose: string;
    jurisdiction: string;
    language: string;
    category: string;
    attribution?: string;
    originalPublisher?: string;
    sourceUrl?: string;
    applicableYear?: number;
    license: TemplateLicense;
    versionNotes?: string;
  };
  blankDefinition?: FormDefinitionSpec;
  strippedPrivateKeys: string[];
  containsPersonalData: false;
}

export interface TemplateContribution {
  contributionId: Id;
  boundaryKind: "community_contribution";
  contributorId: Id;
  revision: Version;
  kind: ContributionKind;
  status: ContributionStatus;
  title: string;
  purpose: string;
  jurisdiction: string;
  language: string;
  category: string;
  attribution?: string;
  originalPublisher?: string;
  sourceUrl?: string;
  applicableYear?: number;
  license: TemplateLicense;
  blankDefinition?: FormDefinitionSpec;
  quarantineObjectKey?: string;
  scanStatus?: "PENDING" | "CLEAN" | "REJECTED" | "UNAVAILABLE";
  latestFeedback?: string;
  publishedCatalogId?: Id;
  publishedVersion?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TemplateReview {
  reviewId: Id;
  contributionId: Id;
  reviewedRevision: Version;
  reviewerId: Id;
  decision: "APPROVE" | "REQUEST_CHANGES" | "REJECT" | "SUSPEND" | "DELIST";
  reason: string;
  decidedAt: string;
}

// --- 6. Identity, RBAC, A2A ID & AI Delegation Contracts (G02 / G06) ---

export const EXTENDED_ROLES = [
  "ANONYMOUS",
  "USER",
  "APPLICANT",
  "AUTHOR",
  "CONTRIBUTOR",
  "TENANT_ADMIN",
  "FORM_MANAGER",
  "REVIEWER",
  "INTAKE_STAFF",
  "AUDITOR",
  "PLATFORM_MODERATOR",
  "AGENT",
  "SERVICE_ACCOUNT",
] as const;
export type ExtendedRole = (typeof EXTENDED_ROLES)[number];

export const CATALOG_PERMISSIONS = [
  "catalog.read",
  "catalog.download",
  "template.read",
  "template.create",
  "template.update",
  "template.clone",
  "template.publish",
  "template.export",
  "contribution.create",
  "contribution.update",
  "contribution.withdraw",
  "contribution.review",
  "form.read",
  "draft.read",
  "draft.write",
  "attachment.upload",
  "attachment.read",
  "submission.prepare",
  "submission.confirm",
  "submission.submit",
  "submission.amend",
  "submission.status",
  "submission.review",
  "organization.manage",
  "audit.read",
] as const;
export type CatalogPermission = (typeof CATALOG_PERMISSIONS)[number];

export interface A2AIdDescriptor {
  a2aId: string;
  entityKind: "assistant" | "service" | "organization" | "agent";
  issuerOrigin: string;
  localId: string;
  verificationMethod?: string;
  /** Invariant: an A2A ID is a resolvable identifier, never a credential or data grant. */
  isLoginCredential: false;
  grantsUserDataAccess: false;
}

export interface AgentDelegationGrant {
  grantId: Id;
  subject: Id;
  agent: string;
  audience: string;
  tenant: Id;
  resource: string;
  allowedActions: CatalogPermission[];
  allowedFields: string[];
  issuedAt: string;
  expiresAt: string;
  revokedAt?: string;
  consentVersion: string;
}

// --- 7. Public Exchange API v1 & Distribution Package Contracts (G03 / G04 / G07) ---

export const PACKAGE_KINDS = [
  "public_index",
  "single_template",
  "jurisdiction_pack",
  "category_pack",
  "locale_pack",
  "full_catalog",
  "delta_pack",
  "revocation_list",
] as const;
export type PackageKind = (typeof PACKAGE_KINDS)[number];

export interface CatalogResourceItem {
  id: Id;
  title: string;
  localizedTitles?: LocalizedText;
  code?: string;
  country: string;
  countryZh?: string;
  countryEn?: string;
  category: string;
  kind: CatalogEntryKind;
  lang: string;
  applicableYear?: number;
  publisher?: string;
  sourceUrl?: string;
  sourceOrigin: string;
  version: string;
  reviewStatus: "verified" | "historical";
  officialAffiliation: false;
  license: TemplateLicense;
  allowedActions: CatalogAllowedAction[];
  checkedAt?: string;
  updatedAt: string;
}

export interface CatalogSearchQuery {
  q?: string;
  country?: string;
  category?: string;
  lang?: string;
  kind?: CatalogEntryKind;
  year?: number;
  downloadable?: boolean;
  simulatable?: boolean;
  cursor?: string;
  limit?: number;
}

export interface CatalogSearchResponse {
  items: CatalogResourceItem[];
  nextCursor?: string;
  indexVersion: string;
  etag: string;
}

export interface RevocationTombstone {
  resourceId: Id;
  version?: string;
  reason: string;
  revokedAt: string;
  freezeNewIntake: boolean;
}

export interface DistributionManifest {
  formatVersion: "a2aform.package.v1";
  packageId: Id;
  packageKind: PackageKind;
  packageVersion: string;
  catalogVersion: string;
  schemaVersion: string;
  minimumClientVersion: string;
  previousVersion?: string | null;
  templateCount: number;
  generatedAt: string;
  expiresAt: string;
  publisher: string;
  source: string;
  licenses: string[];
  contentDigest: string;
  contentLength: number;
  signature: string;
  keyId: string;
  revokedItems: RevocationTombstone[];
  nextCursor?: string;
}

export interface CatalogDownloadResponse {
  id: Id;
  version: string;
  license: TemplateLicense;
  allowedActions: CatalogAllowedAction[];
  definition?: FormDefinitionSpec;
  sourceRedirectOnly?: {
    sourceUrl: string;
    reason: string;
  };
  contentDigest: string;
}

export interface CreateContributionRequest {
  kind: ContributionKind;
  confirmedOutbound: true;
  title: string;
  purpose: string;
  jurisdiction: string;
  language: string;
  category: string;
  attribution?: string;
  originalPublisher?: string;
  sourceUrl?: string;
  applicableYear?: number;
  license: TemplateLicense;
  versionNotes?: string;
  blankDefinition?: FormDefinitionSpec;
}

export interface CreateContributionReceipt {
  contributionId: Id;
  revision: Version;
  status: ContributionStatus;
  statusUrl: string;
  submittedAt: string;
}

export interface CreateContributionRevisionRequest {
  expectedRevision: Version;
  title?: string;
  purpose?: string;
  versionNotes?: string;
  sourceUrl?: string;
  blankDefinition?: FormDefinitionSpec;
}

export interface WithdrawContributionRequest {
  expectedRevision: Version;
  reason?: string;
}

export interface ReviewDecisionRequest {
  reviewedRevision: Version;
  decision: "APPROVE" | "REQUEST_CHANGES" | "REJECT" | "SUSPEND" | "DELIST";
  reason: string;
}

export interface ReviewDecisionResult {
  reviewId: Id;
  contributionId: Id;
  reviewedRevision: Version;
  status: ContributionStatus;
  publishedCatalogId?: Id;
  publishedVersion?: string;
  decidedAt: string;
}

// --- 8. Exchange Fake Client Stub (for parallel lane development & contract tests) ---

export interface CatalogExchangeClient {
  readonly mode: "http" | "fixture-fake";
  searchCatalog(query?: CatalogSearchQuery): Promise<CatalogSearchResponse>;
  getCatalogItem(id: Id): Promise<CatalogResourceItem>;
  getCatalogManifest(cursor?: string): Promise<DistributionManifest>;
  downloadCatalogTemplate(id: Id, version: string): Promise<CatalogDownloadResponse>;
  createContribution(
    actorId: Id,
    body: CreateContributionRequest,
    idempotencyKey: string,
  ): Promise<CreateContributionReceipt>;
  getContribution(actorId: Id, contributionId: Id): Promise<TemplateContribution>;
  createContributionRevision(
    actorId: Id,
    contributionId: Id,
    body: CreateContributionRevisionRequest,
    idempotencyKey: string,
  ): Promise<TemplateContribution>;
  withdrawContribution(
    actorId: Id,
    contributionId: Id,
    body: WithdrawContributionRequest,
    idempotencyKey: string,
  ): Promise<TemplateContribution>;
  decideReview(
    reviewerId: Id,
    contributionId: Id,
    body: ReviewDecisionRequest,
    idempotencyKey: string,
  ): Promise<ReviewDecisionResult>;
}

const FORBIDDEN_OUTBOUND_KEYS = new Set([
  "applicantId",
  "caseId",
  "sessionCookie",
  "accessToken",
  "tenantSecret",
  "internalWebhookUrl",
]);

function normalizeCodeToken(input: string): string {
  return input.normalize("NFKC").toLowerCase().replace(/[\s\-_]+/g, "");
}

const DEFAULT_SEED_ITEMS: CatalogResourceItem[] = [
  {
    id: "us-ds160",
    title: "美国 DS-160 填报演练",
    localizedTitles: {
      "zh-CN": "美国 DS-160 填报演练",
      en: "DS-160 Nonimmigrant Visa Practice",
      ja: "DS-160 記入練習",
      es: "Práctica del DS-160",
    },
    code: "DS-160",
    country: "US",
    countryZh: "美国",
    countryEn: "United States",
    category: "visa",
    kind: "simulation",
    lang: "en",
    applicableYear: 2026,
    publisher: "U.S. Department of State (Source Index)",
    sourceUrl:
      "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/forms/ds-160-online-nonimmigrant-visa-application.html",
    sourceOrigin: "travel.state.gov",
    version: "1.0.0",
    reviewStatus: "verified",
    officialAffiliation: false,
    license: {
      reusePolicy: "practice_only",
      indexAllowed: true,
      redistributeOriginalAllowed: false,
      templateReuseAllowed: false,
      derivativeAllowed: false,
      translationAllowed: true,
      officialIntakeAuthorized: false,
    },
    allowedActions: ["view_source", "simulate", "ai_assist"],
    checkedAt: "2026-12-25T00:00:00.000Z",
    updatedAt: "2026-12-25T00:00:00.000Z",
  },
  {
    id: "onboarding",
    title: "新员工入职",
    localizedTitles: {
      "zh-CN": "新员工入职",
      en: "Employee Onboarding",
      ja: "入社手続き",
      es: "Incorporación de personal",
    },
    code: "HR-ONBOARD-01",
    country: "GLOBAL",
    countryZh: "通用",
    countryEn: "Global",
    category: "hr",
    kind: "template",
    lang: "zh-CN",
    applicableYear: 2026,
    publisher: "A2A Form Community",
    sourceOrigin: "a2aform.org",
    version: "1.0.0",
    reviewStatus: "verified",
    officialAffiliation: false,
    license: {
      spdxId: "Apache-2.0",
      attribution: "A2A Form Open Template Authors",
      reusePolicy: "blank_redistributable",
      indexAllowed: true,
      redistributeOriginalAllowed: true,
      templateReuseAllowed: true,
      derivativeAllowed: true,
      translationAllowed: true,
      officialIntakeAuthorized: false,
    },
    allowedActions: ["download_blank", "clone_local", "simulate", "ai_assist"],
    checkedAt: "2026-12-25T00:00:00.000Z",
    updatedAt: "2026-12-25T00:00:00.000Z",
  },
];

export function createCatalogFixtureFakeClient(options: {
  clock?: ClockPort;
  idGen?: IdGeneratorPort;
  seedItems?: CatalogResourceItem[];
} = {}): CatalogExchangeClient {
  const clock = options.clock ?? systemClock;
  const idGen = options.idGen ?? cryptoIdGenerator;
  const publicItems = new Map<Id, CatalogResourceItem>(
    (options.seedItems ?? DEFAULT_SEED_ITEMS).map((item) => [item.id, structuredClone(item)]),
  );
  const contributions = new Map<Id, TemplateContribution>();
  const revoked = new Map<Id, RevocationTombstone>();
  const idem = new Map<string, { fp: string; value: unknown }>();

  function withIdem<T>(scope: string, key: string, payload: unknown, fn: () => T): T {
    const k = `${scope}:${key}`;
    const fp = JSON.stringify(payload);
    const hit = idem.get(k);
    if (hit) {
      if (hit.fp !== fp) {
        throw new AppError("IDEMPOTENCY_CONFLICT", "Idempotency-Key reused with different payload.");
      }
      return structuredClone(hit.value as T);
    }
    const val = fn();
    idem.set(k, { fp, value: structuredClone(val) });
    return val;
  }

  return {
    mode: "fixture-fake",

    async searchCatalog(query: CatalogSearchQuery = {}): Promise<CatalogSearchResponse> {
      const qNorm = query.q ? normalizeCodeToken(query.q) : "";
      let list = Array.from(publicItems.values()).filter((item) => !revoked.has(item.id));
      if (query.country) list = list.filter((i) => i.country === query.country);
      if (query.category) list = list.filter((i) => i.category === query.category);
      if (query.lang) list = list.filter((i) => i.lang === query.lang);
      if (query.kind) list = list.filter((i) => i.kind === query.kind);
      if (query.year !== undefined) list = list.filter((i) => i.applicableYear === query.year);
      if (query.downloadable) {
        list = list.filter((i) => i.allowedActions.includes("download_blank"));
      }
      if (query.simulatable) {
        list = list.filter((i) => i.allowedActions.includes("simulate"));
      }
      if (qNorm) {
        list = list.filter((i) => {
          const hay = [
            i.id,
            i.code ?? "",
            i.title,
            ...Object.values(i.localizedTitles ?? {}),
          ]
            .filter(Boolean)
            .map((v) => normalizeCodeToken(String(v)));
          return hay.some((h) => h.includes(qNorm));
        });
      }
      const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);
      const start = query.cursor ? Number.parseInt(query.cursor, 10) || 0 : 0;
      const page = list.slice(start, start + limit);
      const nextCursor = start + limit < list.length ? String(start + limit) : undefined;
      return {
        items: structuredClone(page),
        ...(nextCursor ? { nextCursor } : {}),
        indexVersion: "v1",
        etag: `W/"catalog-${publicItems.size}-${revoked.size}"`,
      };
    },

    async getCatalogItem(id: Id): Promise<CatalogResourceItem> {
      if (revoked.has(id)) {
        throw new AppError("RESOURCE_REVOKED", "Catalog resource has been revoked.");
      }
      const found = publicItems.get(id);
      if (!found) {
        throw new AppError("NOT_FOUND", "Catalog resource not found.");
      }
      return structuredClone(found);
    },

    async getCatalogManifest(cursor?: string): Promise<DistributionManifest> {
      if (cursor === "expired") {
        throw new AppError("CURSOR_EXPIRED", "Sync cursor expired; fetch full snapshot.");
      }
      const now = clock.nowIso();
      return {
        formatVersion: "a2aform.package.v1",
        packageId: "pkg_public_catalog_v1",
        packageKind: "full_catalog",
        packageVersion: "1.0.0",
        catalogVersion: "1",
        schemaVersion: "1.0.0",
        minimumClientVersion: "0.1.0",
        previousVersion: null,
        templateCount: publicItems.size,
        generatedAt: now,
        expiresAt: new Date(clock.now().getTime() + 86_400_000).toISOString(),
        publisher: "a2aform-catalog-fixture",
        source: "https://catalog.example.org",
        licenses: ["Apache-2.0"],
        contentDigest: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
        contentLength: 1024,
        signature: "ed25519-test:fixture-signature",
        keyId: "test-key-2026-01",
        revokedItems: Array.from(revoked.values()),
      };
    },

    async downloadCatalogTemplate(id: Id, version: string): Promise<CatalogDownloadResponse> {
      if (revoked.has(id)) {
        throw new AppError("RESOURCE_REVOKED", "Template version has been revoked.");
      }
      const item = publicItems.get(id);
      if (!item || item.version !== version) {
        throw new AppError("NOT_FOUND", "Catalog template version not found.");
      }
      if (!item.license.redistributeOriginalAllowed && !item.license.templateReuseAllowed) {
        throw new AppError(
          "LICENSE_RESTRICTED",
          "Original resource is index-only; visit official source URL directly.",
        );
      }
      const definition: FormDefinitionSpec = {
        schemaVersion: "1.0.0",
        slug: item.id,
        title: item.localizedTitles ?? { [DEFAULT_LOCALE]: item.title },
        jurisdiction: item.country,
        category: item.category,
        applicableYear: item.applicableYear,
        sourceLocale: item.lang,
        supportedLocales: ["zh-CN", "en", "ja", "es"],
        defaultLocale: DEFAULT_LOCALE,
        sections: [{ sectionId: "main", title: item.title, fieldKeys: ["fullName"] }],
        fields: [{ key: "fullName", type: "personName", label: "Full Name", required: true }],
        visibilityRules: [],
        requirementRules: [],
        validationRules: [],
        attachmentRequirements: [],
      };
      return {
        id: item.id,
        version: item.version,
        license: structuredClone(item.license),
        allowedActions: [...item.allowedActions],
        definition,
        contentDigest: "sha256:fixture-blank-template",
      };
    },

    async createContribution(
      actorId: Id,
      body: CreateContributionRequest,
      idempotencyKey: string,
    ): Promise<CreateContributionReceipt> {
      if (!actorId || actorId === "anonymous") {
        throw new AppError("UNAUTHORIZED", "Authentication required to submit contribution.");
      }
      for (const rawKey of Object.keys(body as unknown as Record<string, unknown>)) {
        if (FORBIDDEN_OUTBOUND_KEYS.has(rawKey)) {
          throw new AppError("UNSAFE_OUTBOUND_CONTENT", `Forbidden private field: ${rawKey}`);
        }
      }
      return withIdem(`contrib:${actorId}`, idempotencyKey, body, () => {
        const now = clock.nowIso();
        const contributionId = idGen.nextId("ctb");
        const record: TemplateContribution = {
          contributionId,
          boundaryKind: "community_contribution",
          contributorId: actorId,
          revision: 1,
          kind: body.kind,
          status: "SUBMITTED",
          title: body.title,
          purpose: body.purpose,
          jurisdiction: body.jurisdiction,
          language: body.language,
          category: body.category,
          attribution: body.attribution,
          originalPublisher: body.originalPublisher,
          sourceUrl: body.sourceUrl,
          applicableYear: body.applicableYear,
          license: {
            ...body.license,
            officialIntakeAuthorized: false,
          },
          blankDefinition: body.blankDefinition,
          scanStatus: "CLEAN",
          createdAt: now,
          updatedAt: now,
        };
        contributions.set(contributionId, record);
        return {
          contributionId,
          revision: 1,
          status: "SUBMITTED",
          statusUrl: `/api/v1/contributions/${contributionId}`,
          submittedAt: now,
        };
      });
    },

    async getContribution(actorId: Id, contributionId: Id): Promise<TemplateContribution> {
      const record = contributions.get(contributionId);
      if (!record || record.contributorId !== actorId) {
        throw new AppError("NOT_FOUND", "Contribution not found.");
      }
      return structuredClone(record);
    },

    async createContributionRevision(
      actorId: Id,
      contributionId: Id,
      body: CreateContributionRevisionRequest,
      idempotencyKey: string,
    ): Promise<TemplateContribution> {
      return withIdem(`rev:${actorId}:${contributionId}`, idempotencyKey, body, () => {
        const record = contributions.get(contributionId);
        if (!record || record.contributorId !== actorId) {
          throw new AppError("NOT_FOUND", "Contribution not found.");
        }
        if (record.revision !== body.expectedRevision) {
          throw new AppError("REVISION_CONFLICT", "Contribution revision mismatch.");
        }
        if (record.status !== "CHANGES_REQUESTED" && record.status !== "DRAFT") {
          throw new AppError("INVALID_STATE", "Contribution cannot be revised in current status.");
        }
        record.revision += 1;
        record.status = "SUBMITTED";
        if (body.title !== undefined) record.title = body.title;
        if (body.purpose !== undefined) record.purpose = body.purpose;
        if (body.sourceUrl !== undefined) record.sourceUrl = body.sourceUrl;
        if (body.blankDefinition !== undefined) record.blankDefinition = body.blankDefinition;
        record.updatedAt = clock.nowIso();
        return structuredClone(record);
      });
    },

    async withdrawContribution(
      actorId: Id,
      contributionId: Id,
      body: WithdrawContributionRequest,
      idempotencyKey: string,
    ): Promise<TemplateContribution> {
      return withIdem(`withdraw:${actorId}:${contributionId}`, idempotencyKey, body, () => {
        const record = contributions.get(contributionId);
        if (!record || record.contributorId !== actorId) {
          throw new AppError("NOT_FOUND", "Contribution not found.");
        }
        if (record.revision !== body.expectedRevision) {
          throw new AppError("REVISION_CONFLICT", "Contribution revision mismatch.");
        }
        record.status = "WITHDRAWN";
        record.revision += 1;
        record.updatedAt = clock.nowIso();
        return structuredClone(record);
      });
    },

    async decideReview(
      reviewerId: Id,
      contributionId: Id,
      body: ReviewDecisionRequest,
      idempotencyKey: string,
    ): Promise<ReviewDecisionResult> {
      return withIdem(`review:${reviewerId}:${contributionId}`, idempotencyKey, body, () => {
        const record = contributions.get(contributionId);
        if (!record) {
          throw new AppError("NOT_FOUND", "Contribution not found.");
        }
        if (record.contributorId === reviewerId) {
          throw new AppError("SELF_REVIEW_FORBIDDEN", "Contributors cannot review their own contribution.");
        }
        if (record.revision !== body.reviewedRevision) {
          throw new AppError("REVISION_CONFLICT", "Stale review decision for outdated revision.");
        }
        if (record.scanStatus && record.scanStatus !== "CLEAN") {
          throw new AppError("SCANNER_UNAVAILABLE", "File safety scan has not passed.");
        }
        const now = clock.nowIso();
        if (body.decision === "APPROVE") {
          record.status = "PUBLISHED";
          const catalogId = record.publishedCatalogId ?? `tpl_${contributionId}`;
          const pubVer = `${record.revision}.0.0`;
          record.publishedCatalogId = catalogId;
          record.publishedVersion = pubVer;
          publicItems.set(catalogId, {
            id: catalogId,
            title: record.title,
            country: record.jurisdiction,
            category: record.category,
            kind: "template",
            lang: record.language,
            applicableYear: record.applicableYear,
            publisher: record.attribution ?? "Community Contributor",
            sourceUrl: record.sourceUrl,
            sourceOrigin: "community",
            version: pubVer,
            reviewStatus: "verified",
            officialAffiliation: false,
            license: { ...record.license, officialIntakeAuthorized: false },
            allowedActions: ["download_blank", "clone_local", "simulate", "ai_assist"],
            updatedAt: now,
          });
        } else if (body.decision === "REQUEST_CHANGES") {
          record.status = "CHANGES_REQUESTED";
          record.latestFeedback = body.reason;
        } else if (body.decision === "REJECT") {
          record.status = "REJECTED";
          record.latestFeedback = body.reason;
        } else if (body.decision === "DELIST" || body.decision === "SUSPEND") {
          record.status = "DELISTED";
          if (record.publishedCatalogId) {
            revoked.set(record.publishedCatalogId, {
              resourceId: record.publishedCatalogId,
              version: record.publishedVersion,
              reason: body.reason,
              revokedAt: now,
              freezeNewIntake: true,
            });
          }
        }
        record.updatedAt = now;
        return {
          reviewId: idGen.nextId("rev"),
          contributionId,
          reviewedRevision: body.reviewedRevision,
          status: record.status,
          publishedCatalogId: record.publishedCatalogId,
          publishedVersion: record.publishedVersion,
          decidedAt: now,
        };
      });
    },
  };
}

/** Ensures CaseStatus re-export alignment with G01 application state machine. */
export type FormalApplicationStatus = CaseStatus;
