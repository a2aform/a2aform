/**
 * Universal A2A Form Domain Models, 8-Resource Boundary Enforcement,
 * License Inheritance, Immutable Version Integrity, and Same-Link Capability Guards.
 *
 * Structurally aligned 1:1 with frozen `@a2aform/contracts` (`packages/contracts/src/catalog.ts`)
 * while preserving zero external runtime dependencies.
 */

import { computeContentDigest, sha256Hex } from "./sha256.ts";
import { DomainError, type CaseStatus, type FormDefinition } from "./types.ts";

// ---------------------------------------------------------------------------
// 1. Locales & Localized Text
// ---------------------------------------------------------------------------

export const DOMAIN_SUPPORTED_LOCALES = ["zh-CN", "en", "ja", "es"] as const;
export type DomainLocale = (typeof DOMAIN_SUPPORTED_LOCALES)[number];
export const DOMAIN_DEFAULT_LOCALE: DomainLocale = "zh-CN";

export type LocalizedText = Partial<Record<DomainLocale, string>> & {
  [locale: string]: string | undefined;
};

// ---------------------------------------------------------------------------
// 2. Eight Strictly Isolated Resource Boundaries
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// 3. Composable Field Types (All 29+ Types) & Declarative Rule Operators (26)
// ---------------------------------------------------------------------------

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

export interface FieldOptionSpec {
  value: string;
  label: string | LocalizedText;
  disabled?: boolean;
}
export type FieldOption = FieldOptionSpec;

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
export type VisibilityRule = VisibilityRuleSpec;

export interface RequirementRuleSpec {
  ruleId: string;
  targetPath: string;
  condition: DeclarativeConditionNode;
}
export type RequirementRule = RequirementRuleSpec;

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
export type ValidationRule = ValidationRuleSpec;

export interface AttachmentRequirementSpec {
  requirementId: string;
  fieldPath: string;
  label: string | LocalizedText;
  acceptedMediaTypes: string[];
  maxBytes: number;
  required: boolean;
  requiredWhen?: DeclarativeConditionNode;
}
export type AttachmentRequirement = AttachmentRequirementSpec;

export interface DynamicFieldBranch {
  when: DeclarativeConditionNode;
  resolvedType?: Exclude<ExtendedFieldType, "dynamic" | "calculated" | "step">;
  options?: FieldOptionSpec[];
  required?: boolean;
  currencyCode?: string;
  pattern?: string;
}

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
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  acceptedMediaTypes?: string[];
  maxBytes?: number;
  stepIndex?: number;
  nameOrder?: "western" | "eastern" | "japanese";
  dynamicBranches?: DynamicFieldBranch[];
  children?: FormFieldSpec[];
  calculationExpr?: {
    op: "sum" | "count" | "concat";
    sourcePaths: string[];
  };
}
export type FormField = FormFieldSpec;

export interface FormSectionSpec {
  sectionId: string;
  stepIndex?: number;
  title: string | LocalizedText;
  description?: string | LocalizedText;
  fieldKeys: string[];
}
export type FormSection = FormSectionSpec;

export interface FormDefinitionSpec {
  schemaVersion: string;
  slug: string;
  title: string | LocalizedText;
  description?: string | LocalizedText;
  jurisdiction: string;
  category: string;
  applicableYear?: number;
  sourceLocale: string;
  supportedLocales: DomainLocale[];
  defaultLocale: DomainLocale;
  sections: FormSectionSpec[];
  fields: FormFieldSpec[];
  visibilityRules: VisibilityRuleSpec[];
  requirementRules: RequirementRuleSpec[];
  validationRules: ValidationRuleSpec[];
  attachmentRequirements: AttachmentRequirementSpec[];
}
export type CatalogFormDefinition = FormDefinitionSpec;

// ---------------------------------------------------------------------------
// 4. Lifecycle, Template, Instance, Application, Simulation & Contribution Models
// ---------------------------------------------------------------------------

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
  sourceId: string;
  boundaryKind?: "public_index";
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
  expiresAt?: string;
  flags?: string[];
  keywords?: string[];
  reviewStatus: CatalogReviewStatus;
}

export interface LocalForkMetadata {
  localTemplateId: string;
  upstreamTemplateId: string;
  upstreamVersion: string;
  sourceId?: string;
  license: TemplateLicense;
  attribution?: string;
  lastSyncedAt: string;
  localRevision: number;
  forkStatus: "clean" | "modified" | "diverged";
}

export interface FormTemplate {
  templateId: string;
  boundaryKind: "reusable_template" | "local_fork";
  ownerTenantId?: string;
  authorId: string;
  visibility: TemplateVisibilityScope;
  lifecycleStatus: TemplateLifecycleStatus;
  latestPublishedVersion?: string;
  sourceId?: string;
  license: TemplateLicense;
  capabilities: TemplateCapability;
  forkMeta?: LocalForkMetadata;
  createdAt: string;
  updatedAt: string;
}

export interface TemplateVersion {
  templateId: string;
  version: string;
  versionNumber: number;
  boundaryKind: "immutable_template_version";
  immutableDigest: string;
  definition: FormDefinitionSpec;
  license: TemplateLicense;
  capabilities: TemplateCapability;
  publishedAt: string;
  revokedAt?: string;
}

export interface FormInstanceSpec {
  instanceId: string;
  boundaryKind: "official_instance";
  tenantId: string;
  recipientName: string;
  slug: string;
  pinnedTemplateId: string;
  pinnedTemplateVersion: string;
  status: "ACTIVE" | "PAUSED" | "CLOSED";
  authRequirement: "anonymous" | "authenticated" | "organization";
  allowCorrections: boolean;
  retentionDays: number;
  opensAt?: string;
  closesAt?: string;
  supportedLocales: DomainLocale[];
  frozenForNewIntake?: boolean;
}
export type FormInstance = FormInstanceSpec;

export interface FormDraftSpec {
  draftId: string;
  boundaryKind?: "formal_application";
  caseId: string;
  instanceId: string;
  applicantId: string;
  pinnedTemplateVersion: string;
  version: number;
  values: Record<string, unknown>;
  updatedAt: string;
}
export type FormDraft = FormDraftSpec;

export interface FormSubmissionSpec {
  submissionId: string;
  boundaryKind?: "formal_application";
  caseId: string;
  instanceId: string;
  applicantId: string;
  pinnedTemplateVersion: string;
  caseVersion: number;
  confirmationId: string;
  sanitizedValues: Record<string, unknown>;
  submittedAt: string;
}
export type FormSubmission = FormSubmissionSpec;

export interface SubmissionReceiptSpec {
  receiptId: string;
  caseId: string;
  submissionId: string;
  version: number;
  submittedAt: string;
}
export type SubmissionReceipt = SubmissionReceiptSpec;

export interface CorrectionRequestSpec {
  correctionId: string;
  caseId: string;
  sourceVersion: number;
  allowedFieldPaths: string[];
  reason: string;
  requestedBy: string;
  createdAt: string;
}
export type CorrectionRequest = CorrectionRequestSpec;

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
  templateId: string;
  fromVersion: string;
  toVersion: string;
  breaking: boolean;
  changes: VersionDiffItem[];
}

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
  sessionId: string;
  scenarioId: string;
  boundaryKind: "simulation_practice";
  mode: SimulationMode;
  status: SimulationStatus;
  locale: DomainLocale;
  syntheticValues: Record<string, unknown>;
  lastIssues: UnifiedValidationIssue[];
  turnCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SimulationResult {
  sessionId: string;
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
  contributionId: string;
  boundaryKind: "community_contribution";
  contributorId: string;
  revision: number;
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
  publishedCatalogId?: string;
  publishedVersion?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TemplateReview {
  reviewId: string;
  contributionId: string;
  reviewedRevision: number;
  reviewerId: string;
  decision: "APPROVE" | "REQUEST_CHANGES" | "REJECT" | "SUSPEND" | "DELIST";
  reason: string;
  decidedAt: string;
}

export interface RevocationTombstone {
  resourceId: string;
  version?: string;
  reason: string;
  revokedAt: string;
  freezeNewIntake: boolean;
}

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

export interface DistributionManifest {
  formatVersion: "a2aform.package.v1";
  packageId: string;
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

export interface AgentDelegationGrant {
  grantId: string;
  subject: string;
  agent: string;
  audience: string;
  tenant: string;
  resource: string;
  allowedActions: string[];
  allowedFields: string[];
  issuedAt: string;
  expiresAt: string;
  revokedAt?: string;
  consentVersion: string;
}

export type FormalApplicationStatus = CaseStatus;

// ---------------------------------------------------------------------------
// 5. Eight-Resource Boundary Isolation Guards
// ---------------------------------------------------------------------------

export function isResourceBoundaryKind(value: unknown): value is ResourceBoundaryKind {
  return typeof value === "string" && (RESOURCE_BOUNDARY_KINDS as readonly string[]).includes(value);
}

export function assertResourceBoundary<K extends ResourceBoundaryKind>(
  resource: { boundaryKind?: string } | null | undefined,
  expectedKind: K,
): asserts resource is { boundaryKind: K } {
  if (!resource || resource.boundaryKind !== expectedKind) {
    throw new DomainError("BOUNDARY_VIOLATION", {
      message: `Expected resource boundary "${expectedKind}", got "${resource?.boundaryKind ?? "undefined"}".`,
    });
  }
}

export interface BoundaryValidationReport {
  readonly valid: boolean;
  readonly boundaryKind: ResourceBoundaryKind | "unknown";
  readonly violations: readonly string[];
}

const FORBIDDEN_TEMPLATE_OR_CONTRIBUTION_KEYS = new Set([
  "applicantId",
  "caseId",
  "receiptId",
  "confirmationId",
  "sessionCookie",
  "accessToken",
  "tenantSecret",
  "internalWebhookUrl",
  "submittedAt",
]);

/**
 * Validates strict identity, capability, and lifecycle isolation across the 8 resource boundaries.
 */
export function validateResourceBoundaryIsolation(
  resource: Record<string, unknown>,
): BoundaryValidationReport {
  const kind = resource.boundaryKind;
  if (!isResourceBoundaryKind(kind)) {
    return {
      valid: false,
      boundaryKind: "unknown",
      violations: ["Missing or unrecognized boundaryKind."],
    };
  }

  const violations: string[] = [];

  if (kind === "public_index") {
    if ("applicantId" in resource || "caseId" in resource || "receiptId" in resource) {
      violations.push("public_index must never carry applicant, case, or receipt identifiers.");
    }
    if ((resource.capabilities as TemplateCapability | undefined)?.canOfficialIntake) {
      violations.push("public_index must never grant official intake capability.");
    }
    if ((resource.license as TemplateLicense | undefined)?.officialIntakeAuthorized) {
      violations.push("public_index license must have officialIntakeAuthorized=false.");
    }
    if (!resource.sourceId || !resource.url) {
      violations.push("public_index requires sourceId and official source url.");
    }
  }

  if (kind === "reusable_template" || kind === "local_fork") {
    for (const k of FORBIDDEN_TEMPLATE_OR_CONTRIBUTION_KEYS) {
      if (k in resource && resource[k] !== undefined) {
        violations.push(`${kind} must not contain formal/private key "${k}".`);
      }
    }
    const license = resource.license as TemplateLicense | undefined;
    if (license?.officialIntakeAuthorized) {
      violations.push(`${kind} license must never set officialIntakeAuthorized=true.`);
    }
    const cap = resource.capabilities as TemplateCapability | undefined;
    if (cap?.canOfficialIntake) {
      violations.push(`${kind} cannot directly perform official intake without an official_instance.`);
    }
    if (kind === "local_fork") {
      const forkMeta = resource.forkMeta as LocalForkMetadata | undefined;
      if (!forkMeta || !forkMeta.localTemplateId || !forkMeta.upstreamTemplateId || !forkMeta.upstreamVersion) {
        violations.push("local_fork requires forkMeta with localTemplateId, upstreamTemplateId, and upstreamVersion.");
      } else if (forkMeta.localTemplateId === forkMeta.upstreamTemplateId) {
        violations.push("local_fork must have an independent localTemplateId distinct from upstreamTemplateId.");
      }
    }
  }

  if (kind === "immutable_template_version") {
    if (!resource.templateId || !resource.version || !resource.immutableDigest || !resource.definition) {
      violations.push("immutable_template_version requires templateId, version, immutableDigest, and definition.");
    } else {
      const expected = computeTemplateDigest(resource.definition as FormDefinitionSpec);
      if (resource.immutableDigest !== expected) {
        violations.push("immutable_template_version digest does not match definition (possible silent mutation).");
      }
    }
    const license = resource.license as TemplateLicense | undefined;
    if (license?.officialIntakeAuthorized) {
      violations.push("immutable_template_version license must keep officialIntakeAuthorized=false.");
    }
  }

  if (kind === "official_instance") {
    if (!resource.instanceId || !resource.tenantId || !resource.pinnedTemplateId || !resource.pinnedTemplateVersion) {
      violations.push("official_instance requires instanceId, tenantId, pinnedTemplateId, and pinnedTemplateVersion.");
    }
    if ("simulationId" in resource || "scenarioId" in resource) {
      violations.push("official_instance must not be mixed with simulation_practice fields.");
    }
  }

  if (kind === "formal_application") {
    if (!resource.caseId || !resource.instanceId || !resource.applicantId || !resource.pinnedTemplateVersion) {
      violations.push("formal_application requires caseId, instanceId, applicantId, and pinnedTemplateVersion.");
    }
    if ("scenarioId" in resource || "syntheticValues" in resource) {
      violations.push("formal_application must not contain simulation_practice state.");
    }
  }

  if (kind === "simulation_practice") {
    if ("caseId" in resource || "receiptId" in resource || "submissionId" in resource || "instanceId" in resource) {
      violations.push("simulation_practice must never contain formal application/case/receipt/instance references.");
    }
    if ("formalSideEffectsCount" in resource && resource.formalSideEffectsCount !== 0) {
      violations.push("simulation_practice must maintain formalSideEffectsCount === 0.");
    }
  }

  if (kind === "community_contribution") {
    for (const k of FORBIDDEN_TEMPLATE_OR_CONTRIBUTION_KEYS) {
      if (k in resource && resource[k] !== undefined) {
        violations.push(`community_contribution must not contain private/formal key "${k}".`);
      }
    }
    const license = resource.license as TemplateLicense | undefined;
    if (license?.officialIntakeAuthorized) {
      violations.push("community_contribution must enforce license.officialIntakeAuthorized=false.");
    }
    if (!resource.contributionId || typeof resource.revision !== "number" || resource.revision < 1) {
      violations.push("community_contribution requires contributionId and revision >= 1.");
    }
  }

  return {
    valid: violations.length === 0,
    boundaryKind: kind,
    violations,
  };
}

export function assertResourceBoundaryIsolation(resource: Record<string, unknown>): void {
  const report = validateResourceBoundaryIsolation(resource);
  if (!report.valid) {
    throw new DomainError("BOUNDARY_VIOLATION", {
      message: `Resource boundary violation (${report.boundaryKind}): ${report.violations.join(" ")}`,
    });
  }
}

// ---------------------------------------------------------------------------
// 6. License Inheritance, Capabilities, Digest & Source Expiry
// ---------------------------------------------------------------------------

const REUSE_POLICY_RANK: Readonly<Record<ReusePolicy, number>> = {
  index_only: 0,
  practice_only: 1,
  blank_redistributable: 2,
  may_instantiate_after_review: 3,
};

/**
 * Computes monotonically restricted license when cloning/forking or copying a template.
 * Copying NEVER widens permissions, NEVER removes restrictions, and NEVER grants officialIntakeAuthorized.
 */
export function inheritLicenseForFork(
  parent: TemplateLicense,
  requested?: Partial<TemplateLicense>,
): TemplateLicense {
  const reqPolicy = requested?.reusePolicy ?? parent.reusePolicy;
  const effectivePolicy =
    REUSE_POLICY_RANK[reqPolicy] <= REUSE_POLICY_RANK[parent.reusePolicy]
      ? reqPolicy
      : parent.reusePolicy;

  return {
    spdxId: requested?.spdxId ?? parent.spdxId,
    attribution: parent.attribution ?? requested?.attribution,
    reusePolicy: effectivePolicy,
    indexAllowed: parent.indexAllowed && (requested?.indexAllowed ?? true),
    redistributeOriginalAllowed:
      parent.redistributeOriginalAllowed && (requested?.redistributeOriginalAllowed ?? true),
    templateReuseAllowed:
      parent.templateReuseAllowed && (requested?.templateReuseAllowed ?? true),
    derivativeAllowed:
      parent.derivativeAllowed && (requested?.derivativeAllowed ?? true),
    translationAllowed:
      parent.translationAllowed && (requested?.translationAllowed ?? true),
    // Hard invariant: copying/forking NEVER grants official intake authority
    officialIntakeAuthorized: false,
  };
}

/**
 * Derives allowed TemplateCapability strictly from resource boundary + license.
 * Unspecified rights default to closed (false).
 */
export function deriveCapabilitiesFromLicense(
  boundaryKind: ResourceBoundaryKind,
  license: TemplateLicense,
  options: {
    hasSourceUrl?: boolean;
    hasSimulationScenario?: boolean;
    instanceAuthorizedByTenant?: boolean;
    revoked?: boolean;
    sourceExpired?: boolean;
    channels?: { web?: boolean; mcp?: boolean; a2a?: boolean };
  } = {},
): TemplateCapability {
  const web = options.channels?.web ?? true;
  const mcp = options.channels?.mcp ?? true;
  const a2a = options.channels?.a2a ?? true;

  if (options.revoked) {
    return {
      canViewSource: false,
      canDownloadBlank: false,
      canCloneLocal: false,
      canSimulate: false,
      canAiAssist: false,
      canOfficialIntake: false,
      web,
      mcp,
      a2a,
    };
  }

  const canViewSource =
    Boolean(options.hasSourceUrl) &&
    license.indexAllowed &&
    !options.sourceExpired;

  if (boundaryKind === "public_index" || license.reusePolicy === "index_only") {
    return {
      canViewSource,
      canDownloadBlank: false,
      canCloneLocal: false,
      canSimulate: false,
      canAiAssist: canViewSource,
      canOfficialIntake: false,
      web,
      mcp,
      a2a,
    };
  }

  if (boundaryKind === "simulation_practice" || license.reusePolicy === "practice_only") {
    return {
      canViewSource,
      canDownloadBlank: false,
      canCloneLocal: false,
      canSimulate: true,
      canAiAssist: true,
      canOfficialIntake: false,
      web,
      mcp,
      a2a,
    };
  }

  const canDownloadBlank =
    (license.redistributeOriginalAllowed || license.templateReuseAllowed) &&
    (license.reusePolicy === "blank_redistributable" ||
      license.reusePolicy === "may_instantiate_after_review");

  const canCloneLocal =
    license.templateReuseAllowed &&
    (license.reusePolicy === "blank_redistributable" ||
      license.reusePolicy === "may_instantiate_after_review");

  const canOfficialIntake =
    boundaryKind === "official_instance" &&
    Boolean(options.instanceAuthorizedByTenant) &&
    license.reusePolicy === "may_instantiate_after_review";

  return {
    canViewSource,
    canDownloadBlank,
    canCloneLocal,
    canSimulate: options.hasSimulationScenario ?? true,
    canAiAssist: true,
    canOfficialIntake,
    web,
    mcp,
    a2a,
  };
}

/**
 * Invariant (TH-009 / EX-12): Template authorship NEVER confers submission/intake read access
 * on a downstream organization's official instance.
 */
export function canAuthorAccessInstanceSubmissions(
  _template: Pick<FormTemplate, "templateId" | "authorId" | "ownerTenantId">,
  _instance: Pick<FormInstanceSpec, "instanceId" | "tenantId" | "pinnedTemplateId">,
): false {
  return false;
}

export function isSourceExpired(source: FormSource, nowIso: string): boolean {
  if (source.reviewStatus === "revoked" || source.reviewStatus === "rejected") {
    return true;
  }
  if (source.flags?.includes("expired") || source.flags?.includes("obsolete")) {
    return true;
  }
  if (source.expiresAt) {
    return Date.parse(nowIso) >= Date.parse(source.expiresAt);
  }
  return false;
}

export function assertSourceUsable(source: FormSource, nowIso: string): void {
  if (source.reviewStatus === "revoked") {
    throw new DomainError("RESOURCE_REVOKED", {
      message: `Form source "${source.sourceId}" has been revoked.`,
    });
  }
  if (isSourceExpired(source, nowIso)) {
    throw new DomainError("SOURCE_EXPIRED", {
      message: `Form source "${source.sourceId}" is expired and guidance is unavailable.`,
    });
  }
}

/**
 * Computes canonical SHA-256 digest of a FormDefinitionSpec for immutable version locking.
 */
export function computeTemplateDigest(definition: FormDefinitionSpec): string {
  return computeContentDigest(definition);
}

/**
 * Verifies an immutable TemplateVersion has not been silently mutated.
 */
export function verifyTemplateVersionIntegrity(version: TemplateVersion): boolean {
  const actual = computeTemplateDigest(version.definition);
  return actual === version.immutableDigest;
}

export function assertTemplateVersionIntegrity(version: TemplateVersion): void {
  if (!verifyTemplateVersionIntegrity(version)) {
    throw new DomainError("DIGEST_MISMATCH", {
      message: `Template version ${version.templateId}@${version.version} failed immutable digest verification.`,
    });
  }
}

// ---------------------------------------------------------------------------
// 7. Distribution Package Integrity Verification (EX-06)
// ---------------------------------------------------------------------------

export interface TrustedSigningKey {
  keyId: string;
  status: "active" | "rotated_grace" | "revoked";
  trustedChainRoot: string;
}

export interface PackageVerificationOptions {
  currentClientVersion: string;
  supportedMajorSchemaVersion: number;
  expectedPreviousVersion?: string | null;
  trustedKeys: readonly TrustedSigningKey[];
  trustedRoots: readonly string[];
  verifySignature: (manifest: DistributionManifest, key: TrustedSigningKey) => boolean;
  payloadBytes?: Uint8Array | string;
  payloadObject?: unknown;
  maxContentLength?: number;
  maxTemplateCount?: number;
  nowIso: string;
}

const DEFAULT_MAX_PACKAGE_BYTES = 50 * 1024 * 1024;
const DEFAULT_MAX_TEMPLATE_COUNT = 50_000;

function parseSemver(v: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemver(a: [number, number, number], b: [number, number, number]): number {
  if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
  if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
  if (a[2] !== b[2]) return a[2] < b[2] ? -1 : 1;
  return 0;
}

/**
 * Domain-level integrity, signature chain, previousVersion continuity, semver compatibility,
 * size-cap, and forbidden-payload verification for signed catalog distribution packages (EX-06).
 */
export function verifyDistributionPackage(
  manifest: DistributionManifest,
  options: PackageVerificationOptions,
): { ok: true } {
  if (manifest.formatVersion !== "a2aform.package.v1") {
    throw new DomainError("INCOMPATIBLE_PACKAGE_VERSION", {
      message: `Unsupported package formatVersion "${String(manifest.formatVersion)}".`,
    });
  }

  // 1. Key rotation & trusted chain check
  const signingKey = options.trustedKeys.find((k) => k.keyId === manifest.keyId);
  if (
    !signingKey ||
    signingKey.status === "revoked" ||
    !options.trustedRoots.includes(signingKey.trustedChainRoot)
  ) {
    throw new DomainError("SIGNATURE_INVALID", {
      message: `Untrusted or revoked signing key "${manifest.keyId}".`,
    });
  }
  if (!manifest.signature || !options.verifySignature(manifest, signingKey)) {
    throw new DomainError("SIGNATURE_INVALID", {
      message: `Manifest signature verification failed for key "${manifest.keyId}".`,
    });
  }

  // 2. Schema major version & minimumClientVersion compatibility
  const schemaVer = parseSemver(manifest.schemaVersion);
  const minClient = parseSemver(manifest.minimumClientVersion);
  const curClient = parseSemver(options.currentClientVersion);
  if (!schemaVer || schemaVer[0] !== options.supportedMajorSchemaVersion) {
    throw new DomainError("INCOMPATIBLE_PACKAGE_VERSION", {
      message: `Incompatible package schemaVersion "${manifest.schemaVersion}" (supported major: ${options.supportedMajorSchemaVersion}).`,
    });
  }
  if (!minClient || !curClient || compareSemver(curClient, minClient) < 0) {
    throw new DomainError("INCOMPATIBLE_PACKAGE_VERSION", {
      message: `Client version "${options.currentClientVersion}" is below minimumClientVersion "${manifest.minimumClientVersion}".`,
    });
  }

  // 3. Delta / sequence previousVersion continuity
  if (
    options.expectedPreviousVersion !== undefined &&
    manifest.previousVersion !== options.expectedPreviousVersion
  ) {
    throw new DomainError("REVISION_CONFLICT", {
      message: `Unexpected previousVersion "${String(manifest.previousVersion)}" (expected "${String(options.expectedPreviousVersion)}").`,
    });
  }

  // 4. Size and count limits
  const maxBytes = options.maxContentLength ?? DEFAULT_MAX_PACKAGE_BYTES;
  const maxTemplates = options.maxTemplateCount ?? DEFAULT_MAX_TEMPLATE_COUNT;
  if (manifest.contentLength < 0 || manifest.contentLength > maxBytes) {
    throw new DomainError("PAYLOAD_TOO_LARGE", {
      message: `Package contentLength ${manifest.contentLength} exceeds limit ${maxBytes}.`,
    });
  }
  if (manifest.templateCount < 0 || manifest.templateCount > maxTemplates) {
    throw new DomainError("PAYLOAD_TOO_LARGE", {
      message: `Package templateCount ${manifest.templateCount} exceeds limit ${maxTemplates}.`,
    });
  }

  // 5. Digest verification when payload provided
  if (options.payloadObject !== undefined) {
    const actualDigest = computeContentDigest(options.payloadObject);
    if (actualDigest !== manifest.contentDigest) {
      throw new DomainError("DIGEST_MISMATCH", {
        message: `Package digest mismatch: expected ${manifest.contentDigest}, got ${actualDigest}.`,
      });
    }
    const serialized = JSON.stringify(options.payloadObject);
    for (const forbidden of [
      "\"sessionCookie\"",
      "\"accessToken\"",
      "\"tenantSecret\"",
      "\"applicantAnswers\"",
      "<script",
      "new Function",
      "eval(",
    ]) {
      if (serialized.includes(forbidden)) {
        throw new DomainError("UNSAFE_OUTBOUND_CONTENT", {
          message: `Package payload contains forbidden content marker: ${forbidden}`,
        });
      }
    }
  } else if (options.payloadBytes !== undefined) {
    const rawDigest = `sha256:${sha256Hex(options.payloadBytes)}`;
    const rawStr =
      typeof options.payloadBytes === "string"
        ? options.payloadBytes
        : new TextDecoder().decode(options.payloadBytes);
    let parsedCanonicalDigest: string | null;
    try {
      parsedCanonicalDigest = computeContentDigest(JSON.parse(rawStr));
    } catch {
      parsedCanonicalDigest = null;
    }
    if (
      rawDigest !== manifest.contentDigest &&
      parsedCanonicalDigest !== manifest.contentDigest
    ) {
      throw new DomainError("DIGEST_MISMATCH", {
        message: `Package raw payload digest mismatch: expected ${manifest.contentDigest}, got ${rawDigest}.`,
      });
    }
    for (const forbidden of [
      "\"sessionCookie\"",
      "\"accessToken\"",
      "\"tenantSecret\"",
      "\"applicantAnswers\"",
      "<script",
      "new Function",
      "eval(",
    ]) {
      if (rawStr.includes(forbidden)) {
        throw new DomainError("UNSAFE_OUTBOUND_CONTENT", {
          message: `Package payload contains forbidden content marker: ${forbidden}`,
        });
      }
    }
  }

  // 6. Expiry check
  if (manifest.expiresAt && Date.parse(options.nowIso) > Date.parse(manifest.expiresAt)) {
    throw new DomainError("SOURCE_EXPIRED", {
      message: `Package manifest "${manifest.packageId}" expired at ${manifest.expiresAt}.`,
    });
  }

  return { ok: true };
}

// ---------------------------------------------------------------------------
// 8. Same-Link Multi-Channel Capability & AI Boundary Check (EX-15 / TH-005)
// ---------------------------------------------------------------------------

export type LinkChannel = "web" | "mcp" | "a2a";

export type LinkAction =
  | "discover"
  | "view_source"
  | "download_blank"
  | "clone_local"
  | "simulate"
  | "prepare_draft"
  | "confirm_submit"
  | "submit_contribution"
  | "upgrade_simulation_to_formal";

export interface SameLinkTarget {
  readonly resourceId: string;
  readonly boundaryKind: ResourceBoundaryKind;
  readonly license: TemplateLicense;
  readonly capabilities: TemplateCapability;
  readonly revoked?: boolean;
  readonly sourceExpired?: boolean;
}

export interface SameLinkRequest {
  readonly channel: LinkChannel;
  readonly action: LinkAction;
  readonly nowIso: string;
  readonly delegationGrant?: AgentDelegationGrant;
  readonly humanConfirmedOnTrustedWeb?: boolean;
}

export interface SameLinkDecision {
  readonly allowed: boolean;
  readonly errorCode?: "SIMULATION_ONLY" | "LICENSE_RESTRICTED" | "FORBIDDEN" | "RESOURCE_REVOKED" | "SOURCE_EXPIRED";
  readonly reason: string;
}

/**
 * Evaluates whether a given action on a shared HTTPS link is allowed across Web, MCP, and A2A.
 * Enforces TH-005 and EX-15:
 * - Index-only and simulation-only resources reject formal submission across all channels.
 * - AI channels (MCP/A2A) can NEVER perform human confirmation/formal submission,
 *   unconfirmed user contribution, or simulation-to-formal promotion.
 * - Revoked or expired AgentDelegationGrant takes effect immediately.
 */
export function evaluateSameLinkBoundary(
  target: SameLinkTarget,
  req: SameLinkRequest,
): SameLinkDecision {
  if (target.revoked && req.action !== "discover") {
    return {
      allowed: false,
      errorCode: "RESOURCE_REVOKED",
      reason: "Resource has been revoked and cannot accept new operations.",
    };
  }

  // Check AI delegation grant immediately if MCP/A2A non-discovery action
  if (req.channel !== "web" && req.delegationGrant) {
    if (req.delegationGrant.revokedAt) {
      return {
        allowed: false,
        errorCode: "FORBIDDEN",
        reason: "Agent delegation grant has been revoked.",
      };
    }
    if (Date.parse(req.nowIso) >= Date.parse(req.delegationGrant.expiresAt)) {
      return {
        allowed: false,
        errorCode: "FORBIDDEN",
        reason: "Agent delegation grant has expired.",
      };
    }
  }

  if (req.action === "upgrade_simulation_to_formal") {
    return {
      allowed: false,
      errorCode: "SIMULATION_ONLY",
      reason: "Simulation practice sessions can never be upgraded or submitted as formal applications.",
    };
  }

  if (req.action === "discover") {
    return { allowed: true, reason: "Read-only metadata discovery is allowed." };
  }

  if (req.action === "view_source") {
    if (target.sourceExpired) {
      return {
        allowed: false,
        errorCode: "SOURCE_EXPIRED",
        reason: "Source metadata has expired.",
      };
    }
    return target.capabilities.canViewSource
      ? { allowed: true, reason: "Source viewing is allowed." }
      : { allowed: false, errorCode: "LICENSE_RESTRICTED", reason: "Source URL unavailable or indexing disallowed." };
  }

  if (req.action === "download_blank") {
    return target.capabilities.canDownloadBlank
      ? { allowed: true, reason: "Blank template download is permitted by license." }
      : { allowed: false, errorCode: "LICENSE_RESTRICTED", reason: "Blank template download is not permitted by license." };
  }

  if (req.action === "clone_local") {
    return target.capabilities.canCloneLocal
      ? { allowed: true, reason: "Local cloning is permitted by license." }
      : { allowed: false, errorCode: "LICENSE_RESTRICTED", reason: "Cloning is restricted by template license." };
  }

  if (req.action === "simulate") {
    return target.capabilities.canSimulate
      ? { allowed: true, reason: "Zero-side-effect simulation is allowed." }
      : { allowed: false, errorCode: "LICENSE_RESTRICTED", reason: "Simulation is not enabled for this resource." };
  }

  if (req.action === "submit_contribution") {
    if (req.channel !== "web") {
      return {
        allowed: false,
        errorCode: "FORBIDDEN",
        reason: "AI channels cannot submit community contributions on a user's behalf.",
      };
    }
    if (!req.humanConfirmedOnTrustedWeb) {
      return {
        allowed: false,
        errorCode: "FORBIDDEN",
        reason: "Explicit user outbound preview confirmation is required before contribution.",
      };
    }
    return { allowed: true, reason: "Human-confirmed contribution is allowed on trusted web UI." };
  }

  if (req.action === "prepare_draft") {
    if (
      target.boundaryKind === "simulation_practice" ||
      target.license.reusePolicy === "practice_only"
    ) {
      return {
        allowed: false,
        errorCode: "SIMULATION_ONLY",
        reason: "Practice-only / public-affairs simulation resources cannot create formal drafts.",
      };
    }
    if (target.boundaryKind !== "official_instance" || !target.capabilities.canOfficialIntake) {
      return {
        allowed: false,
        errorCode: "LICENSE_RESTRICTED",
        reason: "Formal intake requires an organization-authorized official_instance.",
      };
    }
    return { allowed: true, reason: "Draft preparation is allowed on official_instance." };
  }

  if (req.action === "confirm_submit") {
    if (
      target.boundaryKind === "simulation_practice" ||
      target.license.reusePolicy === "practice_only"
    ) {
      return {
        allowed: false,
        errorCode: "SIMULATION_ONLY",
        reason: "Practice-only and public-affairs preparation resources reject formal submission.",
      };
    }
    if (target.boundaryKind !== "official_instance" || !target.capabilities.canOfficialIntake) {
      return {
        allowed: false,
        errorCode: "LICENSE_RESTRICTED",
        reason: "Resource is not an authorized official_instance for formal submission.",
      };
    }
    if (req.channel !== "web") {
      return {
        allowed: false,
        errorCode: "FORBIDDEN",
        reason: "AI channels (MCP/A2A) can never sign or confirm formal submissions.",
      };
    }
    if (!req.humanConfirmedOnTrustedWeb) {
      return {
        allowed: false,
        errorCode: "FORBIDDEN",
        reason: "Applicant confirmation on trusted web UI is required for formal submission.",
      };
    }
    return { allowed: true, reason: "Human-confirmed formal submission is allowed." };
  }

  return { allowed: false, errorCode: "FORBIDDEN", reason: "Unsupported action." };
}

// ---------------------------------------------------------------------------
// 9. Bridge Between Legacy AF FormDefinition and Universal FormDefinitionSpec
// ---------------------------------------------------------------------------

/**
 * Converts a legacy AF `FormDefinition` into a `FormDefinitionSpec` without losing rules.
 */
export function fromLegacyFormDefinition(legacy: FormDefinition): FormDefinitionSpec {
  const fields: FormFieldSpec[] = legacy.fields.map((f) => ({
    key: f.key,
    type: f.type,
    label: { "zh-CN": f.key, en: f.key, ja: f.key, es: f.key },
    required: f.required,
    webOnly: f.webOnly,
    options: f.options?.map((o) => ({ value: o, label: o })),
    minLength: f.minLength,
    maxLength: f.maxLength,
    pattern: f.pattern,
    acceptedMediaTypes: f.acceptedMediaTypes ? [...f.acceptedMediaTypes] : undefined,
    maxBytes: f.maxBytes,
    minItems: f.minItems,
    maxItems: f.maxItems,
    children: f.fields?.map((c) => ({
      key: c.key,
      type: c.type,
      label: c.key,
      required: c.required,
      webOnly: c.webOnly,
      options: c.options?.map((o) => ({ value: o, label: o })),
      acceptedMediaTypes: c.acceptedMediaTypes ? [...c.acceptedMediaTypes] : undefined,
      maxBytes: c.maxBytes,
    })),
  }));

  const visibilityRules: VisibilityRuleSpec[] = [];
  const requirementRules: RequirementRuleSpec[] = [];
  const attachmentRequirements: AttachmentRequirementSpec[] = [];

  for (const f of legacy.fields) {
    if (f.visibleWhen) {
      visibilityRules.push({
        ruleId: `vis_${f.key}`,
        targetPath: f.key,
        condition: {
          op: f.visibleWhen.op === "notEquals" ? "notEquals" : f.visibleWhen.op === "in" ? "enum" : f.visibleWhen.op === "present" ? "required" : "equals",
          fieldPath: f.visibleWhen.key,
          value: f.visibleWhen.value,
          values: Array.isArray(f.visibleWhen.value) ? [...f.visibleWhen.value] : undefined,
        },
      });
    }
    if (f.requiredWhen) {
      requirementRules.push({
        ruleId: `req_${f.key}`,
        targetPath: f.key,
        condition: {
          op: f.requiredWhen.op === "notEquals" ? "notEquals" : f.requiredWhen.op === "in" ? "enum" : f.requiredWhen.op === "present" ? "required" : "equals",
          fieldPath: f.requiredWhen.key,
          value: f.requiredWhen.value,
          values: Array.isArray(f.requiredWhen.value) ? [...f.requiredWhen.value] : undefined,
        },
      });
    }
    if (f.type === "attachment") {
      attachmentRequirements.push({
        requirementId: `att_${f.key}`,
        fieldPath: f.key,
        label: f.key,
        acceptedMediaTypes: f.acceptedMediaTypes ? [...f.acceptedMediaTypes] : ["application/pdf", "image/jpeg", "image/png"],
        maxBytes: f.maxBytes ?? 10_485_760,
        required: f.required,
      });
    }
  }

  return {
    schemaVersion: "1.0.0",
    slug: legacy.slug,
    title: { "zh-CN": legacy.slug, en: legacy.slug, ja: legacy.slug, es: legacy.slug },
    jurisdiction: "GLOBAL",
    category: "general",
    sourceLocale: "zh-CN",
    supportedLocales: ["zh-CN", "en", "ja", "es"],
    defaultLocale: "zh-CN",
    sections: [
      {
        sectionId: "main",
        title: { "zh-CN": "主要信息", en: "Main Section", ja: "基本情報", es: "Sección principal" },
        fieldKeys: fields.map((f) => f.key),
      },
    ],
    fields,
    visibilityRules,
    requirementRules,
    validationRules: [],
    attachmentRequirements,
  };
}
