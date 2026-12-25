// A2A Form · G05 · Template lifecycle, license enforcement, independent local forking,
// upstream version diffing & safe upgrade (TH-007, TH-010, TH-011, EX-07), and official intake publish guards.
import type { Locale } from "./model.ts";
import {
  type BuilderDocument,
  type BuilderTemplateLicense,
  type OfficialIntakePublishConfig,
} from "./builder-model.ts";
import { detectRuleCyclesAndConflicts } from "./rule-engine.ts";
import { auditBuilderTranslations } from "./i18n-audit.ts";
import { SLUG } from "./validate.ts";

export type TemplateAction =
  | "view_source"
  | "download_blank"
  | "clone_local"
  | "derive_edit"
  | "translate"
  | "simulate"
  | "publish_official_intake";

export interface TemplateActionDecision {
  allowed: boolean;
  code?:
    | "LICENSE_RESTRICTED"
    | "PRACTICE_ONLY_OFFICIAL_INTAKE_FORBIDDEN"
    | "RESOURCE_REVOKED"
    | "TEMPLATE_SUSPENDED"
    | "SOURCE_EXPIRED";
  reason: string;
}

export interface ForkTemplateOptions {
  newTemplateId: string;
  newSlug: string;
  targetVisibility: "private" | "members" | "organization";
  nowIso: string;
  sourceId?: string;
}

export type DiffChangeKind =
  | "FIELD_ADDED"
  | "FIELD_REMOVED"
  | "FIELD_TYPE_CHANGED"
  | "RULE_CHANGED"
  | "ATTACHMENT_CHANGED"
  | "LOCALE_CHANGED"
  | "LICENSE_CHANGED"
  | "COMPATIBILITY_CHANGED";

export interface TemplateDiffItem {
  kind: DiffChangeKind;
  path: string;
  breaking: boolean;
  before?: unknown;
  after?: unknown;
  summary: string;
}

export interface TemplateVersionDiffReport {
  templateId: string;
  fromVersion: string;
  toVersion: string;
  breaking: boolean;
  changes: TemplateDiffItem[];
}

export interface UpstreamUpgradePreview {
  localTemplateId: string;
  upstreamTemplateId: string;
  fromUpstreamVersion: string;
  toUpstreamVersion: string;
  diff: TemplateVersionDiffReport;
  localCustomizationsPreserved: string[];
  conflictingPaths: string[];
  /** Existing official instances remain pinned to their locked version until explicitly upgraded. */
  existingInstancesUnaffected: true;
}

/**
 * Computes inherited license when cloning/forking an upstream template.
 * Server-side invariant: cloning NEVER broadens rights and ALWAYS forces `officialIntakeAuthorized: false`.
 */
export function inheritTemplateLicense(upstream: BuilderTemplateLicense): BuilderTemplateLicense {
  return {
    ...upstream,
    officialIntakeAuthorized: false,
  };
}

/**
 * Authoritative server-side policy check for template actions.
 * Client-side flags (like tampering `officialIntakeAuthorized: true`) CANNOT bypass this gate!
 */
export function checkTemplateActionAllowed(
  doc: Pick<BuilderDocument, "lifecycleStatus" | "license" | "publicAffairsPracticeOnly" | "applicableYear">,
  action: TemplateAction,
  opts: { isSourceExpired?: boolean } = {},
): TemplateActionDecision {
  if (doc.lifecycleStatus === "REVOKED") {
    if (action === "clone_local" || action === "download_blank" || action === "publish_official_intake") {
      return {
        allowed: false,
        code: "RESOURCE_REVOKED",
        reason: "Template has been revoked/retracted; new downloads, copies, and intakes are blocked.",
      };
    }
  }
  if (doc.lifecycleStatus === "SUSPENDED" && action === "publish_official_intake") {
    return {
      allowed: false,
      code: "TEMPLATE_SUSPENDED",
      reason: "Suspended templates cannot publish new official intake links.",
    };
  }
  if (opts.isSourceExpired && action === "view_source") {
    return {
      allowed: false,
      code: "SOURCE_EXPIRED",
      reason: "Upstream source link has expired; guidance is temporarily unavailable.",
    };
  }

  const lic = doc.license;
  switch (action) {
    case "view_source":
      return lic.indexAllowed
        ? { allowed: true, reason: "Index allowed." }
        : { allowed: false, code: "LICENSE_RESTRICTED", reason: "Source indexing is not permitted." };
    case "download_blank":
      if (lic.reusePolicy === "index_only" || (!lic.redistributeOriginalAllowed && !lic.templateReuseAllowed)) {
        return {
          allowed: false,
          code: "LICENSE_RESTRICTED",
          reason: "Resource is index-only; blank download is forbidden by license.",
        };
      }
      return { allowed: true, reason: "Blank download allowed." };
    case "clone_local":
      if (!lic.templateReuseAllowed || lic.reusePolicy === "index_only") {
        return {
          allowed: false,
          code: "LICENSE_RESTRICTED",
          reason: "Template copying/cloning is restricted by upstream license.",
        };
      }
      return { allowed: true, reason: "Local cloning allowed." };
    case "derive_edit":
      if (!lic.derivativeAllowed) {
        return {
          allowed: false,
          code: "LICENSE_RESTRICTED",
          reason: "Derivative modifications are not allowed by upstream license.",
        };
      }
      return { allowed: true, reason: "Derivative edits allowed." };
    case "translate":
      if (!lic.translationAllowed) {
        return {
          allowed: false,
          code: "LICENSE_RESTRICTED",
          reason: "Translations are not allowed by upstream license.",
        };
      }
      return { allowed: true, reason: "Translation allowed." };
    case "simulate":
      return { allowed: true, reason: "Practice simulation allowed." };
    case "publish_official_intake":
      // Hard invariant: public-affairs practice_only / index_only templates can NEVER be published
      // as official intake portals impersonating government/public authorities!
      if (
        doc.publicAffairsPracticeOnly === true ||
        lic.reusePolicy === "practice_only" ||
        lic.reusePolicy === "index_only"
      ) {
        return {
          allowed: false,
          code: "PRACTICE_ONLY_OFFICIAL_INTAKE_FORBIDDEN",
          reason: "Public-affairs practice_only or index_only templates can never be published as official intake portals.",
        };
      }
      if (!lic.templateReuseAllowed && lic.reusePolicy !== "may_instantiate_after_review") {
        return {
          allowed: false,
          code: "LICENSE_RESTRICTED",
          reason: "Template license does not permit instantiating an official intake form.",
        };
      }
      return { allowed: true, reason: "Organization official intake instantiation allowed after publish checks." };
  }
}

/**
 * Forks an upstream template into a completely independent local copy (TH-007 / EX-07).
 * Preserves upstream origin, version, attribution, and inherited license restrictions.
 * Mutating the returned fork NEVER mutates the upstream template.
 */
export function forkTemplateLocally(upstream: BuilderDocument, opts: ForkTemplateOptions): BuilderDocument {
  const decision = checkTemplateActionAllowed(upstream, "clone_local");
  if (!decision.allowed) {
    throw new Error(`${decision.code ?? "LICENSE_RESTRICTED"}: ${decision.reason}`);
  }
  const forked = structuredClone(upstream);
  forked.templateId = opts.newTemplateId;
  forked.slug = opts.newSlug;
  forked.visibility = opts.targetVisibility;
  forked.lifecycleStatus = "DRAFT";
  forked.license = inheritTemplateLicense(upstream.license);
  forked.forkMeta = {
    localTemplateId: opts.newTemplateId,
    upstreamTemplateId: upstream.templateId,
    upstreamVersion: upstream.version,
    sourceId: opts.sourceId ?? upstream.forkMeta?.sourceId,
    license: inheritTemplateLicense(upstream.license),
    attribution: upstream.license.attribution,
    lastSyncedAt: opts.nowIso,
    localRevision: 1,
    forkStatus: "clean",
    localCustomizedKeys: [],
  };
  return forked;
}

/**
 * Computes a structured field, rule, attachment, locale, license, and compatibility diff
 * between two template versions.
 */
export function diffBuilderVersions(
  fromDoc: BuilderDocument,
  toDoc: BuilderDocument,
): TemplateVersionDiffReport {
  const changes: TemplateDiffItem[] = [];
  const fromFields = new Map(fromDoc.fields.map((f) => [f.key, f]));
  const toFields = new Map(toDoc.fields.map((f) => [f.key, f]));

  for (const [k, tf] of toFields.entries()) {
    const ff = fromFields.get(k);
    if (!ff) {
      changes.push({
        kind: "FIELD_ADDED",
        path: `fields.${k}`,
        breaking: tf.required,
        after: { type: tf.type, required: tf.required },
        summary: tf.required
          ? `Added required field "${k}" (${tf.type})`
          : `Added optional field "${k}" (${tf.type})`,
      });
    } else if (ff.type !== tf.type) {
      changes.push({
        kind: "FIELD_TYPE_CHANGED",
        path: `fields.${k}`,
        breaking: true,
        before: ff.type,
        after: tf.type,
        summary: `Changed field "${k}" type from ${ff.type} to ${tf.type}`,
      });
    } else if (ff.required !== tf.required) {
      changes.push({
        kind: "COMPATIBILITY_CHANGED",
        path: `fields.${k}.required`,
        breaking: !ff.required && tf.required,
        before: ff.required,
        after: tf.required,
        summary: `Changed "${k}" required from ${ff.required} to ${tf.required}`,
      });
    }
  }
  for (const [k, ff] of fromFields.entries()) {
    if (!toFields.has(k)) {
      changes.push({
        kind: "FIELD_REMOVED",
        path: `fields.${k}`,
        breaking: true,
        before: { type: ff.type, required: ff.required },
        summary: `Removed field "${k}"`,
      });
    }
  }

  const ruleSig = (doc: BuilderDocument) =>
    JSON.stringify({
      v: doc.visibilityRules,
      r: doc.requirementRules,
      val: doc.validationRules,
      vw: doc.fields.map((f) => [f.key, f.visibleWhen ?? null]),
    });
  if (ruleSig(fromDoc) !== ruleSig(toDoc)) {
    const fromTargets = new Set([
      ...fromDoc.visibilityRules.map((r) => r.targetPath),
      ...fromDoc.requirementRules.map((r) => r.targetPath),
    ]);
    const toTargets = new Set([
      ...toDoc.visibilityRules.map((r) => r.targetPath),
      ...toDoc.requirementRules.map((r) => r.targetPath),
    ]);
    const allTargets = new Set([...fromTargets, ...toTargets]);
    const ruleBreaking = toDoc.requirementRules.length > fromDoc.requirementRules.length;
    changes.push({
      kind: "RULE_CHANGED",
      path: `rules(${[...allTargets].join(",") || "all"})`,
      breaking: ruleBreaking,
      before: { visibility: fromDoc.visibilityRules.length, requirement: fromDoc.requirementRules.length },
      after: { visibility: toDoc.visibilityRules.length, requirement: toDoc.requirementRules.length },
      summary: `Rules updated (${fromDoc.visibilityRules.length}/${fromDoc.requirementRules.length} -> ${toDoc.visibilityRules.length}/${toDoc.requirementRules.length})`,
    });
  }

  if (JSON.stringify(fromDoc.attachmentRequirements) !== JSON.stringify(toDoc.attachmentRequirements)) {
    changes.push({
      kind: "ATTACHMENT_CHANGED",
      path: "attachmentRequirements",
      breaking: toDoc.attachmentRequirements.some((a) => a.required),
      before: fromDoc.attachmentRequirements.map((a) => a.fieldPath),
      after: toDoc.attachmentRequirements.map((a) => a.fieldPath),
      summary: "Attachment requirements changed",
    });
  }

  if (JSON.stringify(fromDoc.supportedLocales) !== JSON.stringify(toDoc.supportedLocales)) {
    const removedLocales = fromDoc.supportedLocales.filter((l) => !toDoc.supportedLocales.includes(l));
    changes.push({
      kind: "LOCALE_CHANGED",
      path: "supportedLocales",
      breaking: removedLocales.length > 0,
      before: fromDoc.supportedLocales,
      after: toDoc.supportedLocales,
      summary: `Supported locales changed (${fromDoc.supportedLocales.join(",")} -> ${toDoc.supportedLocales.join(",")})`,
    });
  }

  if (JSON.stringify(fromDoc.license) !== JSON.stringify(toDoc.license)) {
    changes.push({
      kind: "LICENSE_CHANGED",
      path: "license",
      breaking: fromDoc.license.reusePolicy !== toDoc.license.reusePolicy,
      before: fromDoc.license.reusePolicy,
      after: toDoc.license.reusePolicy,
      summary: `License changed (${fromDoc.license.reusePolicy} -> ${toDoc.license.reusePolicy})`,
    });
  }

  return {
    templateId: toDoc.templateId,
    fromVersion: fromDoc.version,
    toVersion: toDoc.version,
    breaking: changes.some((c) => c.breaking),
    changes,
  };
}

/** Identifies fields/rules that were customized locally relative to the upstream base version. */
export function detectLocalCustomizations(baseUpstream: BuilderDocument, localFork: BuilderDocument): string[] {
  const diff = diffBuilderVersions(baseUpstream, localFork);
  const paths = new Set<string>(diff.changes.map((c) => c.path));
  const baseMap = new Map(baseUpstream.fields.map((f) => [f.key, f]));
  for (const lf of localFork.fields) {
    const bf = baseMap.get(lf.key);
    if (!bf || JSON.stringify(bf) !== JSON.stringify(lf)) {
      paths.add(`fields.${lf.key}`);
    }
  }
  return [...paths];
}

/**
 * Generates an upstream upgrade preview without modifying the local fork or any active instances.
 */
export function previewUpstreamUpgrade(
  localFork: BuilderDocument,
  upstreamBase: BuilderDocument,
  upstreamNext: BuilderDocument,
): UpstreamUpgradePreview {
  const diff = diffBuilderVersions(upstreamBase, upstreamNext);
  const localCustomized = detectLocalCustomizations(upstreamBase, localFork);
  const localSet = new Set(localCustomized);
  const conflictingPaths = diff.changes
    .map((c) => c.path)
    .filter((p) => localSet.has(p));

  return {
    localTemplateId: localFork.templateId,
    upstreamTemplateId: upstreamNext.templateId,
    fromUpstreamVersion: upstreamBase.version,
    toUpstreamVersion: upstreamNext.version,
    diff,
    localCustomizationsPreserved: localCustomized,
    conflictingPaths,
    existingInstancesUnaffected: true,
  };
}

/**
 * Applies an upstream upgrade to a local fork while PRESERVING local customizations (EX-07 / TH-010).
 * - Non-conflicting newly added upstream fields & optional rules are adopted.
 * - Locally customized fields/rules (e.g., onsite pickup hiding shippingAddress) are NEVER overwritten.
 */
export function applyUpstreamUpgradePreservingLocal(
  localFork: BuilderDocument,
  upstreamBase: BuilderDocument,
  upstreamNext: BuilderDocument,
  nowIso: string,
): { upgraded: BuilderDocument; adoptedChanges: string[]; preservedLocalPaths: string[] } {
  const preview = previewUpstreamUpgrade(localFork, upstreamBase, upstreamNext);
  const preservedSet = new Set(preview.localCustomizationsPreserved);
  const next = structuredClone(localFork);
  const adoptedChanges: string[] = [];

  const localFieldMap = new Map(next.fields.map((f) => [f.key, f]));
  for (const uf of upstreamNext.fields) {
    const path = `fields.${uf.key}`;
    if (!localFieldMap.has(uf.key)) {
      next.fields.push(structuredClone(uf));
      const sec = next.sections.find((s) => s.sectionId === uf.sectionId) ?? next.sections[0];
      if (sec && !sec.fieldKeys.includes(uf.key)) sec.fieldKeys.push(uf.key);
      adoptedChanges.push(`Added upstream field ${uf.key}`);
    } else if (!preservedSet.has(path)) {
      const idx = next.fields.findIndex((f) => f.key === uf.key);
      if (idx >= 0 && JSON.stringify(next.fields[idx]) !== JSON.stringify(uf)) {
        next.fields[idx] = structuredClone(uf);
        adoptedChanges.push(`Updated uncustomized field ${uf.key}`);
      }
    }
  }

  for (const ur of upstreamNext.visibilityRules) {
    if (!preservedSet.has(`fields.${ur.targetPath}`) && !next.visibilityRules.some((r) => r.ruleId === ur.ruleId)) {
      next.visibilityRules.push(structuredClone(ur));
      adoptedChanges.push(`Added upstream visibility rule ${ur.ruleId}`);
    }
  }
  for (const ur of upstreamNext.requirementRules) {
    if (!preservedSet.has(`fields.${ur.targetPath}`) && !next.requirementRules.some((r) => r.ruleId === ur.ruleId)) {
      next.requirementRules.push(structuredClone(ur));
      adoptedChanges.push(`Added upstream requirement rule ${ur.ruleId}`);
    }
  }

  next.version = upstreamNext.version;
  if (next.forkMeta) {
    next.forkMeta = {
      ...next.forkMeta,
      upstreamVersion: upstreamNext.version,
      lastSyncedAt: nowIso,
      localRevision: next.forkMeta.localRevision + 1,
      forkStatus: preview.localCustomizationsPreserved.length > 0 ? "modified" : "clean",
      localCustomizedKeys: preview.localCustomizationsPreserved,
    };
  }

  return {
    upgraded: next,
    adoptedChanges,
    preservedLocalPaths: preview.localCustomizationsPreserved,
  };
}

export interface OfficialIntakePublishCheckResult {
  ok: boolean;
  errors: { code: string; path: string; detail: string }[];
  blockedLocales: Locale[];
}

/**
 * Validates whether a BuilderDocument + OfficialIntakePublishConfig can be published
 * as an official organization intake portal.
 */
export function validateOfficialIntakePublish(
  doc: BuilderDocument,
  config?: OfficialIntakePublishConfig,
): OfficialIntakePublishCheckResult {
  const errors: { code: string; path: string; detail: string }[] = [];

  // 1. Server-side license & practice_only guard
  const policy = checkTemplateActionAllowed(doc, "publish_official_intake");
  if (!policy.allowed) {
    errors.push({
      code: policy.code ?? "LICENSE_RESTRICTED",
      path: "license.reusePolicy",
      detail: policy.reason,
    });
  }

  // 2. Slug & fields check
  if (!SLUG.test(doc.slug)) {
    errors.push({ code: "SLUG_INVALID", path: "slug", detail: doc.slug });
  }
  if (doc.fields.length === 0) {
    errors.push({ code: "NO_FIELDS", path: "fields", detail: "At least one field is required." });
  }

  // 3. Cycle & conflict check (TH-006)
  const diag = detectRuleCyclesAndConflicts(doc);
  for (const iss of diag.issues) {
    errors.push({
      code: iss.code,
      path: iss.fieldPaths.join(" -> "),
      detail: iss.message["zh-CN"],
    });
  }

  // 4. Translation check for configured intake locales (TH-012 / AF-054)
  const targetLocales = config?.supportedLocales?.length ? config.supportedLocales : doc.supportedLocales;
  const i18n = auditBuilderTranslations(doc, targetLocales);
  for (const loc of i18n.locales) {
    if (!loc.publishable) {
      errors.push({
        code: "TRANSLATION_MISSING_CRITICAL",
        path: `${loc.locale}:${loc.missingCriticalPaths.join(",")}`,
        detail: `Missing critical translations in ${loc.locale}: ${loc.missingCriticalPaths.join(", ")}`,
      });
    }
  }

  // 5. Formal intake config checks
  const cfg = config ?? doc.intakeConfig;
  if (cfg) {
    if (!cfg.defaultReviewerId) {
      errors.push({ code: "DEFAULT_REVIEWER_REQUIRED", path: "intakeConfig.defaultReviewerId", detail: "Assign a default reviewer." });
    }
    if (!Number.isInteger(cfg.retentionDays) || cfg.retentionDays < 1) {
      errors.push({ code: "RETENTION_INVALID", path: "intakeConfig.retentionDays", detail: "Retention days must be >= 1." });
    }
    if (cfg.opensAt && cfg.closesAt && cfg.opensAt > cfg.closesAt) {
      errors.push({ code: "SCHEDULE_INVALID", path: "intakeConfig.closesAt", detail: "closesAt must be after opensAt." });
    }
    if (!cfg.channels.web) {
      errors.push({ code: "WEB_CHANNEL_REQUIRED", path: "intakeConfig.channels.web", detail: "Web channel must remain enabled." });
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    blockedLocales: i18n.blockedLocales,
  };
}
