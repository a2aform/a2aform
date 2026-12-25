/**
 * Version Compatibility Diff Analyzer, Immutable Template Registry, Local Fork Isolation,
 * Instance Version Pinning, Revocation Propagation, and Multi-Lifecycle State Machines
 * (Template, Formal Application, Contribution & Review).
 *
 * Covers TH-005..008, TH-010..012, EX-06, EX-07, EX-08, EX-10, EX-14, EX-15.
 */

import {
  assertTemplateVersionIntegrity,
  computeTemplateDigest,
  deriveCapabilitiesFromLicense,
  inheritLicenseForFork,
  type ContributionKind,
  type ContributionOutboundPreview,
  type ContributionStatus,
  type CorrectionRequestSpec,
  type DomainLocale,
  type FormDefinitionSpec,
  type FormDraftSpec,
  type FormFieldSpec,
  type FormInstanceSpec,
  type FormSubmissionSpec,
  type FormTemplate,
  type LocalForkMetadata,
  type RevocationTombstone,
  type ReusePolicy,
  type SubmissionReceiptSpec,
  type TemplateContribution,
  type TemplateLifecycleStatus,
  type TemplateLicense,
  type TemplateReview,
  type TemplateVersion,
  type TemplateVisibilityScope,
  type VersionDiffItem,
  type VersionDiffReport,
} from "./catalog-models.ts";
import { checkTranslationCompleteness } from "./i18n-messages.ts";
import { assertValidFormDefinition, evaluateForm } from "./rule-engine.ts";
import { canonicalJsonStringify } from "./sha256.ts";
import { DomainError } from "./types.ts";

// ---------------------------------------------------------------------------
// 1. Version Compatibility & Diff Analyzer (`diffTemplateVersions`)
// ---------------------------------------------------------------------------

const REUSE_POLICY_STRICTNESS: Readonly<Record<ReusePolicy, number>> = {
  index_only: 0,
  practice_only: 1,
  blank_redistributable: 2,
  may_instantiate_after_review: 3,
};

function flattenFieldsByPath(
  fields: readonly FormFieldSpec[],
  prefix = "",
): Map<string, FormFieldSpec> {
  const out = new Map<string, FormFieldSpec>();
  for (const field of fields) {
    const path = prefix ? `${prefix}.${field.key}` : field.key;
    out.set(path, field);
    if (field.children && field.children.length > 0) {
      const childPrefix = field.type === "group" ? `${path}[*]` : path;
      for (const [k, v] of flattenFieldsByPath(field.children, childPrefix)) {
        out.set(k, v);
      }
    }
  }
  return out;
}

function majorVersionOf(semver: string): number {
  const m = /^(\d+)/.exec(semver.trim());
  return m ? Number(m[1]) : 0;
}

/**
 * Compares two FormDefinitionSpec + TemplateLicense snapshots across all 8 diff categories
 * and computes exact `breaking` compatibility flags.
 */
export function diffFormDefinitions(input: {
  templateId: string;
  fromVersion: string;
  fromDefinition: FormDefinitionSpec;
  fromLicense?: TemplateLicense;
  toVersion: string;
  toDefinition: FormDefinitionSpec;
  toLicense?: TemplateLicense;
}): VersionDiffReport {
  const changes: VersionDiffItem[] = [];
  const { fromDefinition: fromDef, toDefinition: toDef } = input;

  // 1. Compatibility / schemaVersion change
  if (fromDef.schemaVersion !== toDef.schemaVersion) {
    const breaking = majorVersionOf(fromDef.schemaVersion) !== majorVersionOf(toDef.schemaVersion);
    changes.push({
      kind: "COMPATIBILITY_CHANGED",
      path: "schemaVersion",
      breaking,
      before: fromDef.schemaVersion,
      after: toDef.schemaVersion,
      summary: breaking
        ? `Incompatible major schemaVersion bump ${fromDef.schemaVersion} -> ${toDef.schemaVersion}.`
        : `Minor/patch schemaVersion update ${fromDef.schemaVersion} -> ${toDef.schemaVersion}.`,
    });
  }

  // 2. Fields: added, removed, type changed, required/options/bounds tightened
  const fromFields = flattenFieldsByPath(fromDef.fields);
  const toFields = flattenFieldsByPath(toDef.fields);

  for (const [path, before] of fromFields.entries()) {
    const after = toFields.get(path);
    if (!after) {
      changes.push({
        kind: "FIELD_REMOVED",
        path,
        breaking: true,
        before: before.type,
        summary: `Field "${path}" was removed.`,
      });
      continue;
    }
    if (before.type !== after.type) {
      changes.push({
        kind: "FIELD_TYPE_CHANGED",
        path,
        breaking: true,
        before: before.type,
        after: after.type,
        summary: `Field "${path}" changed type from "${before.type}" to "${after.type}".`,
      });
    } else if (before.type === "money" && before.currencyCode !== after.currencyCode) {
      changes.push({
        kind: "FIELD_TYPE_CHANGED",
        path,
        breaking: true,
        before: before.currencyCode,
        after: after.currencyCode,
        summary: `Money field "${path}" changed currencyCode from "${before.currencyCode}" to "${after.currencyCode}".`,
      });
    }

    if (before.required !== after.required) {
      const breaking = !before.required && after.required;
      changes.push({
        kind: "RULE_CHANGED",
        path: `${path}.required`,
        breaking,
        before: before.required,
        after: after.required,
        summary: breaking
          ? `Field "${path}" became required.`
          : `Field "${path}" became optional.`,
      });
    }

    // Active option removals are breaking; additions are non-breaking
    const beforeOpts = new Set((before.options ?? []).filter((o) => !o.disabled).map((o) => o.value));
    const afterOpts = new Set((after.options ?? []).filter((o) => !o.disabled).map((o) => o.value));
    for (const opt of beforeOpts) {
      if (!afterOpts.has(opt)) {
        changes.push({
          kind: "RULE_CHANGED",
          path: `${path}.options`,
          breaking: true,
          before: opt,
          summary: `Option "${opt}" was removed or disabled on "${path}".`,
        });
      }
    }
    for (const opt of afterOpts) {
      if (!beforeOpts.has(opt)) {
        changes.push({
          kind: "RULE_CHANGED",
          path: `${path}.options`,
          breaking: false,
          after: opt,
          summary: `Option "${opt}" was added to "${path}".`,
        });
      }
    }
  }

  for (const [path, after] of toFields.entries()) {
    if (!fromFields.has(path)) {
      changes.push({
        kind: "FIELD_ADDED",
        path,
        breaking: Boolean(after.required),
        after: { type: after.type, required: after.required },
        summary: after.required
          ? `Required field "${path}" (${after.type}) was added.`
          : `Optional field "${path}" (${after.type}) was added.`,
      });
    }
  }

  // 3. Visibility, Requirement & Validation rules
  const compareRuleSets = <T extends { ruleId: string; targetPath: string }>(
    label: string,
    beforeList: readonly T[],
    afterList: readonly T[],
    addedIsBreaking: boolean,
  ) => {
    const bMap = new Map(beforeList.map((r) => [r.ruleId, r]));
    const aMap = new Map(afterList.map((r) => [r.ruleId, r]));

    for (const [id, bRule] of bMap.entries()) {
      const aRule = aMap.get(id);
      if (!aRule) {
        changes.push({
          kind: "RULE_CHANGED",
          path: `${label}.${id}`,
          breaking: label === "visibilityRules",
          before: bRule,
          summary: `${label} "${id}" targeting "${bRule.targetPath}" was removed.`,
        });
      } else if (canonicalJsonStringify(bRule) !== canonicalJsonStringify(aRule)) {
        changes.push({
          kind: "RULE_CHANGED",
          path: `${label}.${id}`,
          breaking: true,
          before: bRule,
          after: aRule,
          summary: `${label} "${id}" targeting "${aRule.targetPath}" was modified.`,
        });
      }
    }
    for (const [id, aRule] of aMap.entries()) {
      if (!bMap.has(id)) {
        changes.push({
          kind: "RULE_CHANGED",
          path: `${label}.${id}`,
          breaking: addedIsBreaking,
          after: aRule,
          summary: `${label} "${id}" targeting "${aRule.targetPath}" was added.`,
        });
      }
    }
  };

  compareRuleSets("visibilityRules", fromDef.visibilityRules, toDef.visibilityRules, true);
  compareRuleSets("requirementRules", fromDef.requirementRules, toDef.requirementRules, true);
  compareRuleSets("validationRules", fromDef.validationRules, toDef.validationRules, true);

  // 4. Attachment requirements
  const fromAtts = new Map(fromDef.attachmentRequirements.map((a) => [a.requirementId, a]));
  const toAtts = new Map(toDef.attachmentRequirements.map((a) => [a.requirementId, a]));

  for (const [id, bAtt] of fromAtts.entries()) {
    const aAtt = toAtts.get(id);
    if (!aAtt) {
      changes.push({
        kind: "ATTACHMENT_CHANGED",
        path: `attachmentRequirements.${id}`,
        breaking: false,
        before: bAtt,
        summary: `Attachment requirement "${id}" (${bAtt.fieldPath}) was removed.`,
      });
      continue;
    }
    const removedType = bAtt.acceptedMediaTypes.some((t) => !aAtt.acceptedMediaTypes.includes(t));
    const stricterSize = aAtt.maxBytes < bAtt.maxBytes;
    const becameRequired = !bAtt.required && aAtt.required;
    if (canonicalJsonStringify(bAtt) !== canonicalJsonStringify(aAtt)) {
      const breaking = removedType || stricterSize || becameRequired;
      changes.push({
        kind: "ATTACHMENT_CHANGED",
        path: `attachmentRequirements.${id}`,
        breaking,
        before: bAtt,
        after: aAtt,
        summary: breaking
          ? `Attachment requirement "${id}" became stricter.`
          : `Attachment requirement "${id}" was updated without tightening.`,
      });
    }
  }
  for (const [id, aAtt] of toAtts.entries()) {
    if (!fromAtts.has(id)) {
      changes.push({
        kind: "ATTACHMENT_CHANGED",
        path: `attachmentRequirements.${id}`,
        breaking: aAtt.required,
        after: aAtt,
        summary: aAtt.required
          ? `Required attachment "${aAtt.fieldPath}" was added.`
          : `Optional attachment "${aAtt.fieldPath}" was added.`,
      });
    }
  }

  // 5. Locales
  const fromLocales = new Set(fromDef.supportedLocales);
  const toLocales = new Set(toDef.supportedLocales);
  for (const loc of fromLocales) {
    if (!toLocales.has(loc)) {
      changes.push({
        kind: "LOCALE_CHANGED",
        path: `supportedLocales.${loc}`,
        breaking: true,
        before: loc,
        summary: `Supported locale "${loc}" was removed.`,
      });
    }
  }
  for (const loc of toLocales) {
    if (!fromLocales.has(loc)) {
      changes.push({
        kind: "LOCALE_CHANGED",
        path: `supportedLocales.${loc}`,
        breaking: false,
        after: loc,
        summary: `Supported locale "${loc}" was added.`,
      });
    }
  }

  // 6. License changes
  if (input.fromLicense && input.toLicense) {
    const fl = input.fromLicense;
    const tl = input.toLicense;
    if (canonicalJsonStringify(fl) !== canonicalJsonStringify(tl)) {
      const restricted =
        REUSE_POLICY_STRICTNESS[tl.reusePolicy] < REUSE_POLICY_STRICTNESS[fl.reusePolicy] ||
        (fl.indexAllowed && !tl.indexAllowed) ||
        (fl.redistributeOriginalAllowed && !tl.redistributeOriginalAllowed) ||
        (fl.templateReuseAllowed && !tl.templateReuseAllowed) ||
        (fl.derivativeAllowed && !tl.derivativeAllowed) ||
        (fl.translationAllowed && !tl.translationAllowed) ||
        (fl.spdxId !== tl.spdxId && Boolean(fl.spdxId));
      changes.push({
        kind: "LICENSE_CHANGED",
        path: "license",
        breaking: restricted,
        before: fl,
        after: tl,
        summary: restricted
          ? "Template license permissions became more restrictive."
          : "Template license metadata updated without restricting existing rights.",
      });
    }
  }

  return {
    templateId: input.templateId,
    fromVersion: input.fromVersion,
    toVersion: input.toVersion,
    breaking: changes.some((c) => c.breaking),
    changes,
  };
}

/**
 * Compares two immutable TemplateVersion objects and returns a structured VersionDiffReport.
 */
export function diffTemplateVersions(
  fromVersion: TemplateVersion,
  toVersion: TemplateVersion,
): VersionDiffReport {
  return diffFormDefinitions({
    templateId: toVersion.templateId,
    fromVersion: fromVersion.version,
    fromDefinition: fromVersion.definition,
    fromLicense: fromVersion.license,
    toVersion: toVersion.version,
    toDefinition: toVersion.definition,
    toLicense: toVersion.license,
  });
}

// ---------------------------------------------------------------------------
// 2. Template Lifecycle State Machine
// ---------------------------------------------------------------------------

const TEMPLATE_LIFECYCLE_TRANSITIONS: Readonly<
  Record<TemplateLifecycleStatus, readonly TemplateLifecycleStatus[]>
> = {
  DRAFT: ["TRIAL", "PENDING_REVIEW", "ARCHIVED"],
  TRIAL: ["DRAFT", "PENDING_REVIEW", "ARCHIVED"],
  PENDING_REVIEW: ["DRAFT", "PUBLISHED", "ARCHIVED"],
  PUBLISHED: ["SUSPENDED", "REVOKED", "ARCHIVED"],
  SUSPENDED: ["PUBLISHED", "REVOKED", "ARCHIVED"],
  REVOKED: ["ARCHIVED"],
  ARCHIVED: [],
};

export interface TemplateTransitionInput {
  readonly template: FormTemplate;
  readonly targetStatus: TemplateLifecycleStatus;
  readonly actorId: string;
  readonly nowIso: string;
  readonly definition?: FormDefinitionSpec;
  readonly requireCompleteTranslations?: boolean;
}

/**
 * Pure Template Lifecycle State Machine transition with anti-self-review,
 * acyclic rule gate (TH-006), and translation completeness gate (TH-012).
 */
export function transitionTemplateLifecycle(input: TemplateTransitionInput): FormTemplate {
  const { template, targetStatus, actorId, nowIso } = input;
  const allowed = TEMPLATE_LIFECYCLE_TRANSITIONS[template.lifecycleStatus];
  if (!allowed || !allowed.includes(targetStatus)) {
    throw new DomainError("INVALID_STATE", {
      message: `Illegal template lifecycle transition: ${template.lifecycleStatus} -> ${targetStatus}.`,
    });
  }

  if (targetStatus === "PUBLISHED") {
    if (template.lifecycleStatus === "PENDING_REVIEW" && actorId === template.authorId) {
      throw new DomainError("SELF_REVIEW_FORBIDDEN", {
        message: "Template author cannot approve/publish their own template from PENDING_REVIEW.",
      });
    }
    if (input.definition) {
      assertValidFormDefinition(input.definition);
      if (input.requireCompleteTranslations) {
        const i18nReport = checkTranslationCompleteness(input.definition);
        if (!i18nReport.complete) {
          throw new DomainError("MISSING_TRANSLATIONS", {
            message: `Missing critical translations: ${i18nReport.missingCritical.map((g) => `${g.locale}:${g.path}`).join(", ")}`,
          });
        }
      }
    }
  }

  const nextCapabilities =
    targetStatus === "REVOKED" || targetStatus === "SUSPENDED" || targetStatus === "ARCHIVED"
      ? deriveCapabilitiesFromLicense(template.boundaryKind, template.license, { revoked: true })
      : template.capabilities;

  return {
    ...structuredClone(template),
    lifecycleStatus: targetStatus,
    capabilities: nextCapabilities,
    updatedAt: nowIso,
  };
}

/**
 * Checks whether a template is visible to a requester given visibility scope & lifecycle status (TH-008).
 */
export function isTemplateVisibleToActor(
  template: Pick<FormTemplate, "visibility" | "lifecycleStatus" | "authorId" | "ownerTenantId">,
  viewer: { actorId?: string; tenantId?: string; isModerator?: boolean },
): boolean {
  if (template.visibility === "public") {
    if (template.lifecycleStatus === "PUBLISHED") return true;
    return Boolean(viewer.isModerator || (viewer.actorId && viewer.actorId === template.authorId));
  }
  if (template.visibility === "organization" || template.visibility === "members") {
    return Boolean(viewer.tenantId && template.ownerTenantId && viewer.tenantId === template.ownerTenantId);
  }
  if (template.visibility === "private") {
    return Boolean(viewer.actorId && viewer.actorId === template.authorId);
  }
  // unlisted_link requires explicit link holder; never listed in public search
  return template.lifecycleStatus === "PUBLISHED";
}

// ---------------------------------------------------------------------------
// 3. Immutable Template Versions, Local Forks & Instance Pinning (TH-007/010/011, EX-07/14)
// ---------------------------------------------------------------------------

export function createImmutableTemplateVersion(input: {
  templateId: string;
  version: string;
  versionNumber: number;
  definition: FormDefinitionSpec;
  license: TemplateLicense;
  publishedAt: string;
  hasSourceUrl?: boolean;
  requireCompleteTranslations?: boolean;
}): TemplateVersion {
  assertValidFormDefinition(input.definition);
  if (input.requireCompleteTranslations) {
    const report = checkTranslationCompleteness(input.definition);
    if (!report.complete) {
      throw new DomainError("MISSING_TRANSLATIONS", {
        message: `Missing critical translations before version publish: ${report.missingCritical
          .map((g) => `${g.locale}:${g.path}`)
          .join(", ")}`,
      });
    }
  }

  const clonedDef = structuredClone(input.definition);
  const safeLicense: TemplateLicense = {
    ...structuredClone(input.license),
    // Hard invariant: published reusable template versions never auto-grant official intake
    officialIntakeAuthorized: false,
  };
  const immutableDigest = computeTemplateDigest(clonedDef);
  const capabilities = deriveCapabilitiesFromLicense("immutable_template_version", safeLicense, {
    hasSourceUrl: input.hasSourceUrl,
  });

  return {
    templateId: input.templateId,
    version: input.version,
    versionNumber: input.versionNumber,
    boundaryKind: "immutable_template_version",
    immutableDigest,
    definition: clonedDef,
    license: safeLicense,
    capabilities,
    publishedAt: input.publishedAt,
  };
}

export interface LocalForkBundle {
  readonly template: FormTemplate;
  readonly definition: FormDefinitionSpec;
}

/**
 * Clones an immutable upstream TemplateVersion into an independent local fork.
 * - Rejects revoked versions (TH-011 / EX-14).
 * - Enforces monotonic license restriction inheritance (author gets no intake rights;
 *   practice_only copies never gain formal intake capability, TH-005).
 * - Deeply detaches definition so local edits never mutate upstream (TH-007 / EX-07).
 */
export function cloneTemplateToLocalFork(
  upstreamVersion: TemplateVersion,
  options: {
    localTemplateId: string;
    authorId: string;
    ownerTenantId?: string;
    visibility?: TemplateVisibilityScope;
    nowIso: string;
    allowPracticeCopy?: boolean;
    requestedLicense?: Partial<TemplateLicense>;
  },
): LocalForkBundle {
  assertTemplateVersionIntegrity(upstreamVersion);
  if (upstreamVersion.revokedAt) {
    throw new DomainError("RESOURCE_REVOKED", {
      message: `Cannot clone revoked template version ${upstreamVersion.templateId}@${upstreamVersion.version}.`,
    });
  }
  if (upstreamVersion.license.reusePolicy === "index_only") {
    throw new DomainError("LICENSE_RESTRICTED", {
      message: "Index-only resources cannot be cloned as local templates.",
    });
  }
  if (
    upstreamVersion.license.reusePolicy === "practice_only" &&
    !options.allowPracticeCopy
  ) {
    throw new DomainError("SIMULATION_ONLY", {
      message: "Practice-only templates cannot be cloned into reusable intake templates.",
    });
  }
  if (
    upstreamVersion.license.reusePolicy !== "practice_only" &&
    !upstreamVersion.license.templateReuseAllowed
  ) {
    throw new DomainError("LICENSE_RESTRICTED", {
      message: "Upstream template license does not allow template reuse/cloning.",
    });
  }
  if (!options.localTemplateId || options.localTemplateId === upstreamVersion.templateId) {
    throw new DomainError("BOUNDARY_VIOLATION", {
      message: "Local fork must have an independent localTemplateId distinct from upstreamTemplateId.",
    });
  }

  const inheritedLicense = inheritLicenseForFork(upstreamVersion.license, options.requestedLicense);
  const forkMeta: LocalForkMetadata = {
    localTemplateId: options.localTemplateId,
    upstreamTemplateId: upstreamVersion.templateId,
    upstreamVersion: upstreamVersion.version,
    license: inheritedLicense,
    attribution: upstreamVersion.license.attribution,
    lastSyncedAt: options.nowIso,
    localRevision: 1,
    forkStatus: "clean",
  };
  const capabilities = deriveCapabilitiesFromLicense("local_fork", inheritedLicense);

  const template: FormTemplate = {
    templateId: options.localTemplateId,
    boundaryKind: "local_fork",
    ownerTenantId: options.ownerTenantId,
    authorId: options.authorId,
    visibility: options.visibility ?? "organization",
    lifecycleStatus: "DRAFT",
    license: inheritedLicense,
    capabilities,
    forkMeta,
    createdAt: options.nowIso,
    updatedAt: options.nowIso,
  };

  return {
    template,
    definition: structuredClone(upstreamVersion.definition),
  };
}

/**
 * Updates a local fork's definition without ever touching the upstream TemplateVersion (TH-007 / EX-07).
 */
export function updateLocalForkDefinition(
  fork: LocalForkBundle,
  updatedDefinition: FormDefinitionSpec,
  nowIso: string,
): LocalForkBundle {
  if (fork.template.boundaryKind !== "local_fork" || !fork.template.forkMeta) {
    throw new DomainError("BOUNDARY_VIOLATION", {
      message: "Only local_fork bundles can be edited via updateLocalForkDefinition.",
    });
  }
  if (
    fork.template.license.reusePolicy !== "practice_only" &&
    !fork.template.license.derivativeAllowed
  ) {
    throw new DomainError("LICENSE_RESTRICTED", {
      message: "Inherited template license forbids derivative modifications.",
    });
  }
  assertValidFormDefinition(updatedDefinition);

  const nextMeta: LocalForkMetadata = {
    ...fork.template.forkMeta,
    localRevision: fork.template.forkMeta.localRevision + 1,
    forkStatus: "modified",
  };
  return {
    template: {
      ...structuredClone(fork.template),
      forkMeta: nextMeta,
      updatedAt: nowIso,
    },
    definition: structuredClone(updatedDefinition),
  };
}

export interface ForkUpgradePreview {
  readonly localTemplateId: string;
  readonly currentUpstreamVersion: string;
  readonly targetUpstreamVersion: string;
  readonly hasLocalCustomizations: boolean;
  readonly upstreamDiff: VersionDiffReport;
  readonly localToTargetDiff: VersionDiffReport;
}

/**
 * Non-mutating upgrade preview comparing a local fork against a newer upstream TemplateVersion (EX-07).
 */
export function previewLocalForkUpgrade(
  fork: LocalForkBundle,
  upstreamBaseVersion: TemplateVersion,
  upstreamTargetVersion: TemplateVersion,
): ForkUpgradePreview {
  if (fork.template.boundaryKind !== "local_fork" || !fork.template.forkMeta) {
    throw new DomainError("BOUNDARY_VIOLATION", {
      message: "Upgrade preview requires a local_fork bundle.",
    });
  }
  assertTemplateVersionIntegrity(upstreamTargetVersion);
  if (upstreamTargetVersion.revokedAt) {
    throw new DomainError("RESOURCE_REVOKED", {
      message: "Cannot upgrade to a revoked upstream version.",
    });
  }

  return {
    localTemplateId: fork.template.templateId,
    currentUpstreamVersion: fork.template.forkMeta.upstreamVersion,
    targetUpstreamVersion: upstreamTargetVersion.version,
    hasLocalCustomizations: fork.template.forkMeta.forkStatus !== "clean",
    upstreamDiff: diffTemplateVersions(upstreamBaseVersion, upstreamTargetVersion),
    localToTargetDiff: diffFormDefinitions({
      templateId: fork.template.templateId,
      fromVersion: `${fork.template.forkMeta.upstreamVersion}-local.${fork.template.forkMeta.localRevision}`,
      fromDefinition: fork.definition,
      fromLicense: fork.template.license,
      toVersion: upstreamTargetVersion.version,
      toDefinition: upstreamTargetVersion.definition,
      toLicense: upstreamTargetVersion.license,
    }),
  };
}

/**
 * Applies an explicit administrator decision (`discard` or `adopt`) on a local fork upgrade (EX-07).
 * Never silently overwrites local customizations unless `overwriteLocalDefinition` is explicitly true.
 */
export function applyLocalForkUpgradeDecision(
  fork: LocalForkBundle,
  targetVersion: TemplateVersion,
  decision: "discard" | "adopt",
  options: { nowIso: string; overwriteLocalDefinition?: boolean },
): LocalForkBundle {
  if (fork.template.boundaryKind !== "local_fork" || !fork.template.forkMeta) {
    throw new DomainError("BOUNDARY_VIOLATION", {
      message: "Upgrade decision requires a local_fork bundle.",
    });
  }
  if (decision === "discard") {
    return structuredClone(fork);
  }
  assertTemplateVersionIntegrity(targetVersion);
  if (targetVersion.revokedAt) {
    throw new DomainError("RESOURCE_REVOKED", {
      message: "Cannot adopt a revoked upstream version.",
    });
  }

  const isModified = fork.template.forkMeta.forkStatus !== "clean";
  const nextLicense = inheritLicenseForFork(targetVersion.license, fork.template.license);
  const overwrite = Boolean(options.overwriteLocalDefinition);

  const nextMeta: LocalForkMetadata = {
    ...fork.template.forkMeta,
    upstreamVersion: targetVersion.version,
    license: nextLicense,
    lastSyncedAt: options.nowIso,
    localRevision: fork.template.forkMeta.localRevision + 1,
    forkStatus: isModified && !overwrite ? "diverged" : "clean",
  };

  return {
    template: {
      ...structuredClone(fork.template),
      license: nextLicense,
      forkMeta: nextMeta,
      updatedAt: options.nowIso,
    },
    definition: overwrite
      ? structuredClone(targetVersion.definition)
      : structuredClone(fork.definition),
  };
}

/**
 * Instantiates an organization's official intake FormInstance pinned to a specific TemplateVersion.
 * Rejects index-only, practice-only (public affairs), or revoked versions (TH-005 / TH-010).
 */
export function instantiateOfficialInstance(input: {
  instanceId: string;
  tenantId: string;
  recipientName: string;
  slug: string;
  templateVersion: TemplateVersion;
  authRequirement: "anonymous" | "authenticated" | "organization";
  allowCorrections?: boolean;
  retentionDays?: number;
  supportedLocales?: DomainLocale[];
  requireCompleteTranslations?: boolean;
}): FormInstanceSpec {
  const tv = input.templateVersion;
  assertTemplateVersionIntegrity(tv);
  if (tv.revokedAt) {
    throw new DomainError("RESOURCE_REVOKED", {
      message: `Cannot instantiate revoked template version ${tv.templateId}@${tv.version}.`,
    });
  }
  if (tv.license.reusePolicy === "practice_only") {
    throw new DomainError("SIMULATION_ONLY", {
      message: "Practice-only / public-affairs templates cannot be instantiated for formal intake.",
    });
  }
  if (tv.license.reusePolicy !== "may_instantiate_after_review") {
    throw new DomainError("LICENSE_RESTRICTED", {
      message: `Template license reusePolicy "${tv.license.reusePolicy}" does not allow official intake instantiation.`,
    });
  }
  assertValidFormDefinition(tv.definition);

  const targetLocales = input.supportedLocales ?? tv.definition.supportedLocales;
  if (input.requireCompleteTranslations !== false) {
    const i18n = checkTranslationCompleteness(tv.definition, targetLocales);
    if (!i18n.complete) {
      throw new DomainError("MISSING_TRANSLATIONS", {
        message: `Cannot publish official instance for locales missing critical translations: ${i18n.missingCritical
          .map((g) => `${g.locale}:${g.path}`)
          .join(", ")}`,
      });
    }
  }

  return {
    instanceId: input.instanceId,
    boundaryKind: "official_instance",
    tenantId: input.tenantId,
    recipientName: input.recipientName,
    slug: input.slug,
    pinnedTemplateId: tv.templateId,
    pinnedTemplateVersion: tv.version,
    status: "ACTIVE",
    authRequirement: input.authRequirement,
    allowCorrections: input.allowCorrections ?? true,
    retentionDays: input.retentionDays ?? 365,
    supportedLocales: [...targetLocales],
  };
}

/**
 * Explicit admin-confirmed upgrade of an official instance's pinned template version (TH-010).
 * Only affects NEW applications created afterward; existing drafts/submissions keep their original version.
 */
export function upgradeOfficialInstanceVersion(
  instance: FormInstanceSpec,
  targetVersion: TemplateVersion,
  options: { confirmedByAdmin: boolean; currentVersion?: TemplateVersion },
): { instance: FormInstanceSpec; diff: VersionDiffReport | null; existingApplicationsUnaffected: true } {
  if (!options.confirmedByAdmin) {
    throw new DomainError("FORBIDDEN", {
      message: "Explicit organization administrator confirmation is required to upgrade instance version.",
    });
  }
  if (targetVersion.templateId !== instance.pinnedTemplateId) {
    throw new DomainError("BOUNDARY_VIOLATION", {
      message: "Target version templateId does not match instance pinnedTemplateId.",
    });
  }
  assertTemplateVersionIntegrity(targetVersion);
  if (targetVersion.revokedAt) {
    throw new DomainError("RESOURCE_REVOKED", {
      message: "Cannot upgrade instance to a revoked template version.",
    });
  }
  const diff = options.currentVersion
    ? diffTemplateVersions(options.currentVersion, targetVersion)
    : null;
  return {
    instance: {
      ...structuredClone(instance),
      pinnedTemplateVersion: targetVersion.version,
      frozenForNewIntake: false,
    },
    diff,
    existingApplicationsUnaffected: true,
  };
}

/**
 * Revokes a published TemplateVersion and generates a RevocationTombstone (TH-011 / EX-14).
 * Stops new clones/downloads/instantiations while keeping historical receipts & existing local forks intact.
 */
export function revokeTemplateVersion(
  version: TemplateVersion,
  reason: string,
  nowIso: string,
  options: { freezeNewIntake?: boolean } = {},
): { revokedVersion: TemplateVersion; tombstone: RevocationTombstone } {
  const revokedVersion: TemplateVersion = {
    ...structuredClone(version),
    revokedAt: nowIso,
    capabilities: deriveCapabilitiesFromLicense("immutable_template_version", version.license, {
      revoked: true,
    }),
  };
  const tombstone: RevocationTombstone = {
    resourceId: version.templateId,
    version: version.version,
    reason,
    revokedAt: nowIso,
    freezeNewIntake: options.freezeNewIntake ?? true,
  };
  return { revokedVersion, tombstone };
}

export interface OfflineSyncFreshness {
  readonly stale: boolean;
  readonly hoursSinceLastSync: number;
  readonly lastSyncedAt: string;
}

/**
 * Computes offline catalog staleness indicator for self-hosted offline nodes (EX-14).
 */
export function checkOfflineCatalogStaleness(
  lastSyncedAtIso: string,
  nowIso: string,
  maxFreshHours = 24,
): OfflineSyncFreshness {
  const deltaMs = Math.max(0, Date.parse(nowIso) - Date.parse(lastSyncedAtIso));
  const hours = deltaMs / 3_600_000;
  return {
    stale: hours > maxFreshHours,
    hoursSinceLastSync: Math.round(hours * 100) / 100,
    lastSyncedAt: lastSyncedAtIso,
  };
}

// ---------------------------------------------------------------------------
// 4. Formal Application Bridge (Hidden Field Stripping + Human Confirmation + Correction Scope)
// ---------------------------------------------------------------------------

export interface FormalSubmissionPreparationResult {
  readonly submission: FormSubmissionSpec;
  readonly receipt: SubmissionReceiptSpec;
  readonly strippedHiddenFields: readonly string[];
}

/**
 * Prepares and validates a formal application submission against a pinned FormDefinitionSpec.
 * Enforces:
 * - Only `official_instance` (never simulation/template/index).
 * - Only trusted `web` human confirmation (AI/MCP/A2A cannot bypass confirmation).
 * - All hidden fields stripped from `sanitizedValues` before persistence (TH-007 / EX-07).
 * - In `NEEDS_INFO`, only `correction.allowedFieldPaths` may be edited (AF-027).
 */
export function applyFormalDraftPatch(
  draft: FormDraftSpec,
  patch: Readonly<Record<string, unknown>>,
  options: {
    nowIso: string;
    correction?: CorrectionRequestSpec;
  },
): FormDraftSpec {
  if (options.correction) {
    const allowed = new Set(options.correction.allowedFieldPaths);
    for (const key of Object.keys(patch)) {
      if (!allowed.has(key)) {
        throw new DomainError("FIELD_NOT_ALLOWED", {
          message: `Field "${key}" is outside the requested correction scope.`,
          key,
        });
      }
    }
  }
  return {
    ...structuredClone(draft),
    version: draft.version + 1,
    values: {
      ...structuredClone(draft.values),
      ...structuredClone(patch),
    },
    updatedAt: options.nowIso,
  };
}

export function confirmAndBuildFormalSubmission(input: {
  instance: FormInstanceSpec;
  draft: FormDraftSpec;
  definition: FormDefinitionSpec;
  actorChannel: "web" | "mcp" | "a2a" | "agent";
  humanConfirmed: boolean;
  confirmationId: string;
  submissionId: string;
  receiptId: string;
  nowIso: string;
  locale?: DomainLocale;
}): FormalSubmissionPreparationResult {
  if (input.instance.boundaryKind !== "official_instance") {
    throw new DomainError("BOUNDARY_VIOLATION", {
      message: "Formal submissions require an official_instance.",
    });
  }
  if (input.instance.status !== "ACTIVE" || input.instance.frozenForNewIntake) {
    throw new DomainError("INVALID_STATE", {
      message: "Official instance is not accepting new formal submissions.",
    });
  }
  if (input.actorChannel !== "web" || !input.humanConfirmed) {
    throw new DomainError("FORBIDDEN", {
      message: "Formal submission requires explicit human confirmation on trusted web UI.",
    });
  }
  if (input.draft.pinnedTemplateVersion !== input.instance.pinnedTemplateVersion && !input.draft.caseId) {
    throw new DomainError("FORM_VERSION_CONFLICT", {
      message: "Draft pinned template version mismatch.",
    });
  }

  const evalResult = evaluateForm(input.definition, input.draft.values, {
    locale: input.locale ?? input.definition.defaultLocale,
  });
  if (!evalResult.passed) {
    throw new DomainError("VALIDATION_ERROR", {
      message: `Cannot submit formal application: ${evalResult.issues
        .filter((i) => i.blocking)
        .map((i) => `${i.fieldPath}:${i.errorCode}`)
        .join(", ")}`,
      key: evalResult.issues[0]?.fieldPath,
    });
  }

  const nextVersion = input.draft.version + 1;
  const submission: FormSubmissionSpec = {
    submissionId: input.submissionId,
    boundaryKind: "formal_application",
    caseId: input.draft.caseId,
    instanceId: input.instance.instanceId,
    applicantId: input.draft.applicantId,
    pinnedTemplateVersion: input.draft.pinnedTemplateVersion,
    caseVersion: nextVersion,
    confirmationId: input.confirmationId,
    // Hidden fields have already been stripped completely by evaluateForm!
    sanitizedValues: structuredClone(evalResult.sanitizedOutput) as Record<string, unknown>,
    submittedAt: input.nowIso,
  };

  const receipt: SubmissionReceiptSpec = {
    receiptId: input.receiptId,
    caseId: input.draft.caseId,
    submissionId: submission.submissionId,
    version: nextVersion,
    submittedAt: input.nowIso,
  };

  return {
    submission,
    receipt,
    strippedHiddenFields: evalResult.hiddenPaths,
  };
}

// ---------------------------------------------------------------------------
// 5. Contribution & Review State Machine + Outbound Whitelist Sanitizer (EX-08 / EX-10 / EX-11)
// ---------------------------------------------------------------------------

const CONTRIBUTION_TRANSITIONS: Readonly<
  Record<ContributionStatus, readonly ContributionStatus[]>
> = {
  DRAFT: ["SUBMITTED", "WITHDRAWN"],
  SUBMITTED: ["SCREENING", "IN_REVIEW", "WITHDRAWN"],
  SCREENING: ["IN_REVIEW", "CHANGES_REQUESTED", "REJECTED", "WITHDRAWN"],
  IN_REVIEW: ["APPROVED", "CHANGES_REQUESTED", "REJECTED", "WITHDRAWN"],
  CHANGES_REQUESTED: ["SUBMITTED", "WITHDRAWN"],
  APPROVED: ["PUBLISHED", "REJECTED", "WITHDRAWN"],
  PUBLISHED: ["DELISTED"],
  REJECTED: [],
  WITHDRAWN: [],
  DELISTED: [],
};

const PRIVATE_OUTBOUND_KEYS = new Set([
  "applicantId",
  "caseId",
  "receiptId",
  "receipts",
  "answers",
  "draftValues",
  "submissions",
  "attachments",
  "sessionCookie",
  "accessToken",
  "refreshToken",
  "tenantId",
  "tenantSecret",
  "internalWebhookUrl",
  "adminUrl",
  "internalNotes",
]);

function stripDefaultPersonalValues(fields: readonly FormFieldSpec[]): FormFieldSpec[] {
  return fields.map((f) => {
    const cleaned: FormFieldSpec = {
      ...structuredClone(f),
      defaultValue: undefined,
      ...(f.children ? { children: stripDefaultPersonalValues(f.children) } : {}),
    };
    delete cleaned.defaultValue;
    return cleaned;
  });
}

/**
 * Builds a whitelisted, sanitized outbound preview before a user confirms contributing
 * a source link or blank template from SaaS or self-hosted instance (EX-08).
 */
export function buildContributionOutboundPreview(
  rawPayload: Record<string, unknown>,
  targetServiceOrigin: string,
): ContributionOutboundPreview {
  const strippedPrivateKeys: string[] = [];
  for (const key of Object.keys(rawPayload)) {
    if (PRIVATE_OUTBOUND_KEYS.has(key)) {
      strippedPrivateKeys.push(key);
    }
  }

  const rawLicense = rawPayload.license as TemplateLicense | undefined;
  if (!rawLicense) {
    throw new DomainError("BAD_REQUEST", { message: "Contribution requires an explicit TemplateLicense." });
  }
  const safeLicense: TemplateLicense = {
    ...structuredClone(rawLicense),
    officialIntakeAuthorized: false,
  };

  let blankDefinition: FormDefinitionSpec | undefined;
  if (rawPayload.blankDefinition) {
    const def = structuredClone(rawPayload.blankDefinition as FormDefinitionSpec);
    def.fields = stripDefaultPersonalValues(def.fields);
    assertValidFormDefinition(def);
    blankDefinition = def;
  }

  return {
    targetServiceOrigin,
    kind: (rawPayload.kind as ContributionKind) ?? "blank_template",
    publicFields: {
      title: String(rawPayload.title ?? "").trim(),
      purpose: String(rawPayload.purpose ?? "").trim(),
      jurisdiction: String(rawPayload.jurisdiction ?? "GLOBAL").trim(),
      language: String(rawPayload.language ?? "zh-CN").trim(),
      category: String(rawPayload.category ?? "general").trim(),
      ...(typeof rawPayload.attribution === "string" ? { attribution: rawPayload.attribution } : {}),
      ...(typeof rawPayload.originalPublisher === "string"
        ? { originalPublisher: rawPayload.originalPublisher }
        : {}),
      ...(typeof rawPayload.sourceUrl === "string" ? { sourceUrl: rawPayload.sourceUrl } : {}),
      ...(typeof rawPayload.applicableYear === "number"
        ? { applicableYear: rawPayload.applicableYear }
        : {}),
      license: safeLicense,
      ...(typeof rawPayload.versionNotes === "string" ? { versionNotes: rawPayload.versionNotes } : {}),
    },
    ...(blankDefinition ? { blankDefinition } : {}),
    strippedPrivateKeys: strippedPrivateKeys.sort(),
    containsPersonalData: false,
  };
}

export function createContributionRecord(input: {
  contributionId: string;
  contributorId: string;
  preview: ContributionOutboundPreview;
  initialStatus?: "DRAFT" | "SUBMITTED";
  scanStatus?: "PENDING" | "CLEAN" | "REJECTED" | "UNAVAILABLE";
  nowIso: string;
}): TemplateContribution {
  if (!input.contributorId || input.contributorId === "anonymous") {
    throw new DomainError("UNAUTHORIZED", {
      message: "Authenticated contributorId is required to create a contribution.",
    });
  }
  if (input.preview.blankDefinition) {
    assertValidFormDefinition(input.preview.blankDefinition);
  }
  return {
    contributionId: input.contributionId,
    boundaryKind: "community_contribution",
    contributorId: input.contributorId,
    revision: 1,
    kind: input.preview.kind,
    status: input.initialStatus ?? "SUBMITTED",
    title: input.preview.publicFields.title,
    purpose: input.preview.publicFields.purpose,
    jurisdiction: input.preview.publicFields.jurisdiction,
    language: input.preview.publicFields.language,
    category: input.preview.publicFields.category,
    attribution: input.preview.publicFields.attribution,
    originalPublisher: input.preview.publicFields.originalPublisher,
    sourceUrl: input.preview.publicFields.sourceUrl,
    applicableYear: input.preview.publicFields.applicableYear,
    license: {
      ...structuredClone(input.preview.publicFields.license),
      officialIntakeAuthorized: false,
    },
    blankDefinition: input.preview.blankDefinition
      ? structuredClone(input.preview.blankDefinition)
      : undefined,
    scanStatus: input.scanStatus ?? "CLEAN",
    createdAt: input.nowIso,
    updatedAt: input.nowIso,
  };
}

export function transitionContributionStatus(
  contribution: TemplateContribution,
  nextStatus: ContributionStatus,
  nowIso: string,
): TemplateContribution {
  const allowed = CONTRIBUTION_TRANSITIONS[contribution.status];
  if (!allowed || !allowed.includes(nextStatus)) {
    throw new DomainError("INVALID_STATE", {
      message: `Illegal contribution transition: ${contribution.status} -> ${nextStatus}.`,
    });
  }
  return {
    ...structuredClone(contribution),
    status: nextStatus,
    updatedAt: nowIso,
  };
}

/**
 * Submits a revised contribution under the SAME contributionId with `revision + 1` (EX-10).
 */
export function reviseContributionRecord(
  contribution: TemplateContribution,
  actorId: string,
  expectedRevision: number,
  patch: {
    title?: string;
    purpose?: string;
    sourceUrl?: string;
    blankDefinition?: FormDefinitionSpec;
    scanStatus?: "PENDING" | "CLEAN" | "REJECTED" | "UNAVAILABLE";
  },
  nowIso: string,
): TemplateContribution {
  if (contribution.contributorId !== actorId) {
    throw new DomainError("FORBIDDEN", {
      message: "Only the original contributor can submit a new revision.",
    });
  }
  if (contribution.revision !== expectedRevision) {
    throw new DomainError("REVISION_CONFLICT", {
      message: `Expected revision ${expectedRevision}, but current revision is ${contribution.revision}.`,
    });
  }
  if (contribution.status !== "DRAFT" && contribution.status !== "CHANGES_REQUESTED") {
    throw new DomainError("INVALID_STATE", {
      message: `Cannot revise contribution in status "${contribution.status}".`,
    });
  }
  if (patch.blankDefinition) {
    assertValidFormDefinition(patch.blankDefinition);
  }
  return {
    ...structuredClone(contribution),
    revision: contribution.revision + 1,
    status: "SUBMITTED",
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.purpose !== undefined ? { purpose: patch.purpose } : {}),
    ...(patch.sourceUrl !== undefined ? { sourceUrl: patch.sourceUrl } : {}),
    ...(patch.blankDefinition !== undefined
      ? { blankDefinition: structuredClone(patch.blankDefinition) }
      : {}),
    ...(patch.scanStatus !== undefined ? { scanStatus: patch.scanStatus } : {}),
    updatedAt: nowIso,
  };
}

export function withdrawContributionRecord(
  contribution: TemplateContribution,
  actorId: string,
  expectedRevision: number,
  nowIso: string,
): TemplateContribution {
  if (contribution.contributorId !== actorId) {
    throw new DomainError("FORBIDDEN", {
      message: "Only the contributor can withdraw this contribution.",
    });
  }
  if (contribution.revision !== expectedRevision) {
    throw new DomainError("REVISION_CONFLICT", {
      message: `Expected revision ${expectedRevision}, current revision is ${contribution.revision}.`,
    });
  }
  const next = transitionContributionStatus(contribution, "WITHDRAWN", nowIso);
  return {
    ...next,
    revision: contribution.revision + 1,
  };
}

export interface ReviewDecisionExecutionResult {
  readonly contribution: TemplateContribution;
  readonly review: TemplateReview;
  readonly tombstone?: RevocationTombstone;
}

/**
 * Executes an independent moderation review decision on a TemplateContribution (EX-10 / EX-11).
 * - Strictly forbids self-review (`SELF_REVIEW_FORBIDDEN`).
 * - Strictly rejects stale decisions against outdated revisions (`REVISION_CONFLICT`).
 * - Blocks approval/publication when file scan is PENDING/REJECTED/UNAVAILABLE.
 * - Never allows REJECTED or WITHDRAWN contributions to become PUBLISHED.
 */
export function applyContributionReviewDecision(
  contribution: TemplateContribution,
  input: {
    reviewId: string;
    reviewerId: string;
    reviewedRevision: number;
    decision: TemplateReview["decision"];
    reason: string;
    publishCatalogId?: string;
    publishImmediately?: boolean;
    nowIso: string;
  },
): ReviewDecisionExecutionResult {
  if (!input.reviewerId || input.reviewerId === contribution.contributorId) {
    throw new DomainError("SELF_REVIEW_FORBIDDEN", {
      message: "Contributors are strictly forbidden from reviewing their own contributions.",
    });
  }
  if (input.reviewedRevision !== contribution.revision) {
    throw new DomainError("REVISION_CONFLICT", {
      message: `Stale review decision for revision ${input.reviewedRevision}; latest revision is ${contribution.revision}.`,
    });
  }

  let working = structuredClone(contribution);
  let tombstone: RevocationTombstone | undefined;

  if (input.decision === "APPROVE") {
    if (working.status === "SUBMITTED") {
      working = transitionContributionStatus(working, "IN_REVIEW", input.nowIso);
    } else if (working.status === "SCREENING") {
      working = transitionContributionStatus(working, "IN_REVIEW", input.nowIso);
    }
    if (working.status !== "IN_REVIEW") {
      throw new DomainError("INVALID_STATE", {
        message: `Cannot approve contribution in status "${working.status}".`,
      });
    }
    if (working.scanStatus === "REJECTED") {
      throw new DomainError("UNSAFE_OUTBOUND_CONTENT", {
        message: "Cannot approve contribution whose file failed security scan.",
      });
    }
    if (working.scanStatus === "PENDING" || working.scanStatus === "UNAVAILABLE") {
      throw new DomainError("SCANNER_UNAVAILABLE", {
        message: "Cannot approve contribution while safety scanner is pending or unavailable.",
      });
    }
    if (working.blankDefinition) {
      assertValidFormDefinition(working.blankDefinition);
    }
    working = transitionContributionStatus(working, "APPROVED", input.nowIso);
    if (input.publishImmediately !== false) {
      working = transitionContributionStatus(working, "PUBLISHED", input.nowIso);
      working.publishedCatalogId = input.publishCatalogId ?? `tpl_${working.contributionId}`;
      working.publishedVersion = `${working.revision}.0.0`;
    }
    working.latestFeedback = input.reason;
  } else if (input.decision === "REQUEST_CHANGES") {
    if (working.status === "SUBMITTED") {
      working = transitionContributionStatus(working, "IN_REVIEW", input.nowIso);
    }
    working = transitionContributionStatus(working, "CHANGES_REQUESTED", input.nowIso);
    working.latestFeedback = input.reason;
  } else if (input.decision === "REJECT") {
    if (working.status === "SUBMITTED") {
      working = transitionContributionStatus(working, "IN_REVIEW", input.nowIso);
    }
    working = transitionContributionStatus(working, "REJECTED", input.nowIso);
    working.latestFeedback = input.reason;
  } else if (input.decision === "DELIST" || input.decision === "SUSPEND") {
    working = transitionContributionStatus(working, "DELISTED", input.nowIso);
    working.latestFeedback = input.reason;
    if (working.publishedCatalogId) {
      tombstone = {
        resourceId: working.publishedCatalogId,
        version: working.publishedVersion,
        reason: input.reason,
        revokedAt: input.nowIso,
        freezeNewIntake: true,
      };
    }
  }

  const review: TemplateReview = {
    reviewId: input.reviewId,
    contributionId: working.contributionId,
    reviewedRevision: input.reviewedRevision,
    reviewerId: input.reviewerId,
    decision: input.decision,
    reason: input.reason,
    decidedAt: input.nowIso,
  };

  return { contribution: working, review, ...(tombstone ? { tombstone } : {}) };
}

/**
 * Only PUBLISHED contributions may ever appear in the public catalog projection (TH-008 / EX-10).
 */
export function isContributionPubliclyVisible(
  contribution: Pick<TemplateContribution, "status">,
): boolean {
  return contribution.status === "PUBLISHED";
}
