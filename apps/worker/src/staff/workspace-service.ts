// A2A Form · G05 · Multi-tenant Template Workspace, Official Intake Isolation,
// Community Contribution Outbound Sanitizer, Quarantine Scanner & Independent Moderation Service.
import {
  applyUpstreamUpgradePreservingLocal,
  auditBuilderTranslations,
  blankBuilderDoc,
  checkTemplateActionAllowed,
  detectRuleCyclesAndConflicts,
  diffBuilderVersions,
  forkTemplateLocally,
  inspectBlankFileSafety,
  onboardingBuilderTemplate,
  practiceOnlyPublicTemplate,
  previewUpstreamUpgrade,
  qrSvg,
  relocationBuilderTemplate,
  runZeroSideEffectTrial,
  sanitizeContributionOutbound,
  stripHiddenFields,
  validateOfficialIntakePublish,
  type BuilderDocument,
  type BuilderLifecycleStatus,
  type BuilderTemplateLicense,
  type BuilderVisibilityScope,
  type ContributionKindValue,
  type ContributionStatusValue,
  type Locale,
  type OfficialIntakePublishConfig,
  type RawContributionInput,
  type SanitizedOutboundPreview,
  type TemplateVersionDiffReport,
  type TrialRunResult,
  type UpstreamUpgradePreview,
} from "../../../../packages/forms/src/index.ts";
import { fail } from "./errors.ts";
import type { Clock, IdGenerator, StaffPrincipal } from "./ports.ts";

export interface ManagedTemplateRecord {
  templateId: string;
  ownerTenantId: string;
  authorId: string;
  visibility: BuilderVisibilityScope;
  lifecycleStatus: BuilderLifecycleStatus;
  draftRevision: number;
  draft: BuilderDocument;
  publishedVersions: {
    version: string;
    versionNumber: number;
    publishedAt: string;
    publishedBy: string;
    definition: BuilderDocument;
    revokedAt?: string;
  }[];
  sourceExpired?: boolean;
  revokedAt?: string;
  revokeReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface OfficialIntakeInstanceRecord {
  instanceId: string;
  tenantId: string;
  slug: string;
  pinnedTemplateId: string;
  pinnedTemplateVersion: string;
  pinnedDefinition: BuilderDocument;
  config: OfficialIntakePublishConfig;
  status: "ACTIVE" | "PAUSED" | "CLOSED";
  canonicalUrl: string;
  publishedBy: string;
  publishedAt: string;
  updatedAt: string;
}

export interface OrgIntakeSubmission {
  receiptId: string;
  receiptKind: "FORMAL_INTAKE_RECEIPT";
  round: number;
  version: number;
  submittedAt: string;
  pinnedTemplateVersion: string;
  fields: Record<string, unknown>;
  attachments: Record<string, { fileName: string; mediaType: string; sizeBytes: number }>;
}

export interface OrgIntakeCorrection {
  correctionId: string;
  keys: string[];
  reason: string;
  reviewerId: string;
  state: "OPEN" | "CLOSED";
  createdAt: string;
  closedAt?: string;
}

export interface OrgIntakeCaseRecord {
  caseId: string;
  tenantId: string;
  instanceId: string;
  slug: string;
  applicantId: string;
  pinnedTemplateId: string;
  pinnedTemplateVersion: string;
  status: "SUBMITTED" | "NEEDS_INFO" | "ACCEPTED";
  /** Hard separation: materialsComplete != businessApproved (AF-029). */
  materialsComplete: boolean;
  businessApproved: false;
  acceptanceMeaning?: "MATERIALS_COMPLETE_APPROVAL_PENDING";
  version: number;
  submissions: OrgIntakeSubmission[];
  corrections: OrgIntakeCorrection[];
  createdAt: string;
  updatedAt: string;
}

export interface PublicCatalogEntry {
  catalogId: string;
  templateId: string;
  version: string;
  title: string;
  jurisdiction: string;
  category: string;
  language: string;
  attribution: string;
  sourceUrl?: string;
  license: BuilderTemplateLicense;
  definition?: BuilderDocument;
  officialAffiliation: false;
  revoked: boolean;
  revokedAt?: string;
  revokeReason?: string;
  publishedAt: string;
}

export interface RevocationRecord {
  resourceId: string;
  version?: string;
  reason: string;
  revokedAt: string;
  freezeNewIntake: boolean;
}

export type ModerationQueueBucket =
  | "pending"
  | "needs_info"
  | "license_check"
  | "duplicate"
  | "sensitive_risk"
  | "approved"
  | "rejected"
  | "delisted"
  | "reports";

export interface ContributionRevisionHistory {
  revision: number;
  submittedAt: string;
  versionNotes?: string;
  snapshot: BuilderDocument | Record<string, unknown> | undefined;
  diffFromPrevious?: TemplateVersionDiffReport;
}

export interface ContributionRecord {
  contributionId: string;
  receiptKind: "COMMUNITY_CONTRIBUTION_RECEIPT";
  contributorId: string;
  contributorTenantId: string;
  revision: number;
  kind: ContributionKindValue;
  status: ContributionStatusValue;
  title: string;
  purpose: string;
  jurisdiction: string;
  language: string;
  category: string;
  attribution?: string;
  originalPublisher?: string;
  sourceUrl?: string;
  applicableYear?: number;
  license: BuilderTemplateLicense;
  versionNotes?: string;
  blankDefinition?: Record<string, unknown>;
  quarantineObjectKey?: string;
  blankFileMeta?: { fileName: string; mediaType: string; sizeBytes: number };
  scanStatus: "NOT_REQUIRED" | "PENDING" | "CLEAN" | "REJECTED" | "UNAVAILABLE";
  latestFeedback?: string;
  publishedCatalogId?: string;
  publishedVersion?: string;
  revisions: ContributionRevisionHistory[];
  reviewHistory: {
    reviewId: string;
    reviewedRevision: number;
    reviewerId: string;
    decision: "APPROVE" | "REQUEST_CHANGES" | "REJECT" | "SUSPEND" | "DELIST";
    reason: string;
    decidedAt: string;
  }[];
  createdAt: string;
  updatedAt: string;
}

export interface CommunityReportRecord {
  reportId: string;
  targetId: string;
  reporterId: string;
  reason: string;
  status: "OPEN" | "RESOLVED";
  createdAt: string;
}

export interface WorkspaceAuditEntry {
  tenantId: string;
  actorId: string;
  action: string;
  target: string;
  at: string;
}

function stableJson(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(stableJson).join(",") + "]";
  if (v && typeof v === "object") {
    return (
      "{" +
      Object.keys(v as Record<string, unknown>)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + stableJson((v as Record<string, unknown>)[k]))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(v);
}

function defaultIntakeConfig(doc: BuilderDocument, reviewerId = "rev_a", specialistId = "spec_1"): OfficialIntakePublishConfig {
  return (
    doc.intakeConfig ?? {
      recipientOrg: doc.recipient,
      intakeNotice: doc.purpose,
      eligibleAudience: { "zh-CN": "本机构成员", en: "Organization members", ja: "組織メンバー", es: "Miembros" },
      authRequirement: "organization",
      allowAnonymous: false,
      materialChecklist: doc.attachmentRequirements.map((a) => ({ ...a.label })),
      allowCorrections: true,
      confirmationNotice: {
        "zh-CN": "请由本人核对全部内容后确认提交。",
        en: "Please verify all fields and confirm personally.",
        ja: "内容を確認の上、ご本人で送信確定してください。",
        es: "Verifica todos los datos y confirma personalmente.",
      },
      privacyNotice: {
        "zh-CN": "资料仅用于本次申请办理。",
        en: "Data is used solely for this application.",
        ja: "本申請手続きのみに使用されます。",
        es: "Los datos se usan únicamente para esta solicitud.",
      },
      retentionDays: 180,
      notificationChannels: ["in_app"],
      defaultReviewerId: reviewerId,
      specialistId,
      supportedLocales: [...doc.supportedLocales],
      channels: { web: true, mcp: true, a2a: true },
    }
  );
}

/**
 * Multi-tenant Template Workspace & Official Intake Service.
 * Strictly enforces:
 * - Visibility isolation (TH-008)
 * - License & practice_only blocking (TH-005 / TH-011)
 * - Fork independence & upstream version diff/upgrade (TH-007 / TH-010 / EX-07)
 * - Multi-organization intake isolation (TH-009 / EX-12)
 * - Single-item correction scope & materials-complete vs business-approved separation (AF-026 / AF-029)
 */
export class TemplateWorkspaceService {
  templates = new Map<string, ManagedTemplateRecord>();
  instances = new Map<string, OfficialIntakeInstanceRecord>();
  orgCases = new Map<string, OrgIntakeCaseRecord>();
  publicCatalog = new Map<string, PublicCatalogEntry>();
  revocations: RevocationRecord[] = [];
  audit: WorkspaceAuditEntry[] = [];
  writes = 0;

  private clock: Clock;
  private ids: IdGenerator;

  constructor(deps: { clock: Clock; ids: IdGenerator; seedDefaults?: boolean }) {
    this.clock = deps.clock;
    this.ids = deps.ids;
    if (deps.seedDefaults !== false) {
      this.seedBuiltinCatalog();
    }
  }

  private seedBuiltinCatalog(): void {
    const now = this.clock.now().toISOString();
    const onb = onboardingBuilderTemplate("employee-onboarding", "tpl_public_onboarding");
    this.publicCatalog.set("tpl_public_onboarding", {
      catalogId: "tpl_public_onboarding",
      templateId: "tpl_public_onboarding",
      version: onb.version,
      title: onb.title["zh-CN"] ?? "新员工入职",
      jurisdiction: onb.jurisdiction,
      category: onb.category,
      language: onb.defaultLocale,
      attribution: onb.license.attribution ?? "A2A Form Community",
      license: { ...onb.license, officialIntakeAuthorized: false },
      definition: structuredClone(onb),
      officialAffiliation: false,
      revoked: false,
      publishedAt: now,
    });

    const ds160 = practiceOnlyPublicTemplate("us-ds160");
    this.publicCatalog.set("us-ds160", {
      catalogId: "us-ds160",
      templateId: ds160.templateId,
      version: ds160.version,
      title: ds160.title["zh-CN"] ?? "美国 DS-160 填报演练",
      jurisdiction: "US",
      category: "visa",
      language: "en",
      attribution: "U.S. Department of State (Source Index)",
      sourceUrl: "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/forms/ds-160-online-nonimmigrant-visa-application.html",
      license: { ...ds160.license, officialIntakeAuthorized: false },
      definition: structuredClone(ds160),
      officialAffiliation: false,
      revoked: false,
      publishedAt: now,
    });
  }

  private requireAuth(p: StaffPrincipal | null): StaffPrincipal {
    if (!p || p.disabled) fail(401, "UNAUTHENTICATED");
    if ((p as StaffPrincipal).channel !== "web") fail(403, "FORBIDDEN");
    return p as StaffPrincipal;
  }

  private canReadTemplate(p: StaffPrincipal, rec: ManagedTemplateRecord): boolean {
    if (rec.visibility === "public" && rec.lifecycleStatus === "PUBLISHED") return true;
    if (rec.ownerTenantId !== p.tenantId) return false;
    if (rec.visibility === "private") return rec.authorId === p.principalId;
    return true; // members / organization / unlisted_link within same tenant
  }

  private canEditTemplate(p: StaffPrincipal, rec: ManagedTemplateRecord): boolean {
    if (rec.ownerTenantId !== p.tenantId) return false;
    if (rec.visibility === "private") return rec.authorId === p.principalId;
    return true;
  }

  /**
   * Public catalog search: ONLY returns PUBLISHED, non-revoked public catalog entries.
   * Private, team, organization, and PENDING_REVIEW templates NEVER leak here (TH-008).
   */
  searchPublicCatalog(query?: string): PublicCatalogEntry[] {
    const q = (query ?? "").trim().toLowerCase();
    const list = [...this.publicCatalog.values()].filter((e) => !e.revoked);
    if (!q) return structuredClone(list);
    return structuredClone(
      list.filter(
        (e) =>
          e.catalogId.toLowerCase().includes(q) ||
          e.title.toLowerCase().includes(q) ||
          e.category.toLowerCase().includes(q) ||
          e.jurisdiction.toLowerCase().includes(q),
      ),
    );
  }

  /** Anonymous or clean-instance download of a published public catalog entry (EX-12 / TH-011). */
  downloadFromPublicCatalog(catalogId: string): PublicCatalogEntry {
    const entry = this.publicCatalog.get(catalogId);
    if (!entry) fail(404, "NOT_FOUND");
    if (entry!.revoked) fail(410, "RESOURCE_REVOKED", { reason: entry!.revokeReason ?? "Revoked" });
    const lic = entry!.license;
    if (lic.reusePolicy === "index_only" || (!lic.redistributeOriginalAllowed && !lic.templateReuseAllowed)) {
      fail(403, "LICENSE_RESTRICTED", { sourceUrl: entry!.sourceUrl });
    }
    return structuredClone(entry!);
  }

  /** Lists templates visible to this authenticated actor within their tenant/auth boundary (TH-008). */
  listTemplates(principal: StaffPrincipal | null): ManagedTemplateRecord[] {
    const p = this.requireAuth(principal);
    return [...this.templates.values()]
      .filter((t) => this.canReadTemplate(p, t))
      .map((t) => structuredClone(t));
  }

  getTemplate(principal: StaffPrincipal | null, templateId: string): ManagedTemplateRecord {
    const p = this.requireAuth(principal);
    const rec = this.templates.get(templateId);
    if (!rec || !this.canReadTemplate(p, rec)) fail(404, "NOT_FOUND");
    return structuredClone(rec!);
  }

  createTemplate(
    principal: StaffPrincipal | null,
    input: {
      slug: string;
      base?: "blank" | "onboarding" | "relocation" | "practice_ds160" | "import";
      visibility?: BuilderVisibilityScope;
      draft?: BuilderDocument;
    },
  ): ManagedTemplateRecord {
    const p = this.requireAuth(principal);
    const now = this.clock.now().toISOString();
    const templateId = this.ids.next("tpl");
    let doc: BuilderDocument;
    if (input.base === "import" && input.draft) {
      doc = structuredClone(input.draft);
      doc.templateId = templateId;
      doc.slug = input.slug || doc.slug;
      doc.license = { ...doc.license, officialIntakeAuthorized: false };
    } else if (input.base === "onboarding") {
      doc = onboardingBuilderTemplate(input.slug, templateId);
    } else if (input.base === "relocation") {
      doc = relocationBuilderTemplate();
      doc.templateId = templateId;
      doc.slug = input.slug || "relocation";
    } else if (input.base === "practice_ds160") {
      doc = practiceOnlyPublicTemplate(input.slug || "us-ds160-copy");
      doc.templateId = templateId;
    } else {
      doc = blankBuilderDoc(input.slug || `form-${templateId}`, templateId);
    }
    doc.visibility = input.visibility ?? "private";
    doc.lifecycleStatus = "DRAFT";

    const rec: ManagedTemplateRecord = {
      templateId,
      ownerTenantId: p.tenantId,
      authorId: p.principalId,
      visibility: doc.visibility,
      lifecycleStatus: "DRAFT",
      draftRevision: 1,
      draft: doc,
      publishedVersions: [],
      createdAt: now,
      updatedAt: now,
    };
    this.templates.set(templateId, rec);
    this.writes++;
    this.audit.push({ tenantId: p.tenantId, actorId: p.principalId, action: "template.created", target: templateId, at: now });
    return structuredClone(rec);
  }

  updateTemplate(
    principal: StaffPrincipal | null,
    templateId: string,
    input: { expectedRevision: number; draft: BuilderDocument; visibility?: BuilderVisibilityScope },
  ): { record: ManagedTemplateRecord; diagnostics: ReturnType<typeof detectRuleCyclesAndConflicts>; translations: ReturnType<typeof auditBuilderTranslations> } {
    const p = this.requireAuth(principal);
    const rec = this.templates.get(templateId);
    if (!rec || !this.canEditTemplate(p, rec)) fail(404, "NOT_FOUND");
    if (rec!.draftRevision !== input.expectedRevision) {
      fail(409, "REVISION_CONFLICT", { currentRevision: rec!.draftRevision });
    }
    const nextDoc = structuredClone(input.draft);
    nextDoc.templateId = templateId;
    // Server-side guard: never allow client tamper to elevate officialIntakeAuthorized on public/forked templates
    if (nextDoc.publicAffairsPracticeOnly || nextDoc.license.reusePolicy === "practice_only") {
      nextDoc.license.officialIntakeAuthorized = false;
    }
    if (input.visibility) nextDoc.visibility = input.visibility;
    if (nextDoc.forkMeta) {
      nextDoc.forkMeta.localRevision += 1;
      nextDoc.forkMeta.forkStatus = "modified";
    }

    const diagnostics = detectRuleCyclesAndConflicts(nextDoc);
    const translations = auditBuilderTranslations(nextDoc);
    const now = this.clock.now().toISOString();
    rec!.draft = nextDoc;
    rec!.visibility = nextDoc.visibility;
    rec!.draftRevision += 1;
    rec!.updatedAt = now;
    this.writes++;
    return { record: structuredClone(rec!), diagnostics, translations };
  }

  /** Pure zero-side-effect trial & simulation (guaranteed zero store writes and formalSideEffectsCount = 0). */
  trialTemplate(
    principal: StaffPrincipal | null,
    templateId: string,
    input: {
      values: Record<string, unknown>;
      attachments?: Record<string, { fileName: string; mediaType: string; sizeBytes: number }>;
      locale?: Locale;
      mode?: "manual_trial" | "ai_simulation";
    },
  ): TrialRunResult {
    const rec = this.getTemplate(principal, templateId);
    return runZeroSideEffectTrial(
      rec.draft,
      input.values,
      input.attachments ?? {},
      input.locale ?? rec.draft.defaultLocale,
      input.mode ?? "manual_trial",
    );
  }

  /** Forks either a tenant template or a public catalog template into an independent local copy (TH-007 / EX-07). */
  forkTemplate(
    principal: StaffPrincipal | null,
    sourceId: string,
    input: { newSlug: string; targetVisibility?: "private" | "members" | "organization" },
  ): ManagedTemplateRecord {
    const p = this.requireAuth(principal);
    let upstreamDoc: BuilderDocument | undefined;

    const managed = this.templates.get(sourceId);
    if (managed) {
      if (!this.canReadTemplate(p, managed)) fail(404, "NOT_FOUND");
      if (managed.lifecycleStatus === "REVOKED") fail(410, "RESOURCE_REVOKED");
      upstreamDoc = managed.publishedVersions[managed.publishedVersions.length - 1]?.definition ?? managed.draft;
    } else {
      const pub = this.publicCatalog.get(sourceId);
      if (!pub) fail(404, "NOT_FOUND");
      if (pub!.revoked) fail(410, "RESOURCE_REVOKED");
      upstreamDoc = pub!.definition;
    }
    if (!upstreamDoc) fail(403, "LICENSE_RESTRICTED");

    const check = checkTemplateActionAllowed(upstreamDoc!, "clone_local");
    if (!check.allowed) fail(check.code === "RESOURCE_REVOKED" ? 410 : 403, check.code ?? "LICENSE_RESTRICTED");

    const now = this.clock.now().toISOString();
    const newId = this.ids.next("tpl");
    const forkedDoc = forkTemplateLocally(upstreamDoc!, {
      newTemplateId: newId,
      newSlug: input.newSlug,
      targetVisibility: input.targetVisibility ?? "organization",
      nowIso: now,
      sourceId,
    });
    const rec: ManagedTemplateRecord = {
      templateId: newId,
      ownerTenantId: p.tenantId,
      authorId: p.principalId,
      visibility: forkedDoc.visibility,
      lifecycleStatus: "DRAFT",
      draftRevision: 1,
      draft: forkedDoc,
      publishedVersions: [],
      createdAt: now,
      updatedAt: now,
    };
    this.templates.set(newId, rec);
    this.writes++;
    this.audit.push({ tenantId: p.tenantId, actorId: p.principalId, action: "template.forked", target: `${sourceId}->${newId}`, at: now });
    return structuredClone(rec);
  }

  /** Publishes an immutable template version (blocks on cycle, conflict, or missing critical translations). */
  publishTemplateVersion(
    principal: StaffPrincipal | null,
    templateId: string,
    input: { versionLabel?: string; makePendingPublic?: boolean } = {},
  ): ManagedTemplateRecord {
    const p = this.requireAuth(principal);
    const rec = this.templates.get(templateId);
    if (!rec || !this.canEditTemplate(p, rec)) fail(404, "NOT_FOUND");
    if (rec!.lifecycleStatus === "REVOKED") fail(410, "RESOURCE_REVOKED");

    const diag = detectRuleCyclesAndConflicts(rec!.draft);
    if (!diag.ok) fail(422, "CYCLE_DETECTED", { issues: diag.issues, cycles: diag.cycles });

    const i18n = auditBuilderTranslations(rec!.draft);
    if (!i18n.allPublishable) {
      fail(422, "TRANSLATION_MISSING_CRITICAL", { blockedLocales: i18n.blockedLocales });
    }

    const now = this.clock.now().toISOString();
    const nextNum = rec!.publishedVersions.length + 1;
    const versionStr = input.versionLabel ?? `${nextNum}.0.0`;
    const frozen = structuredClone(rec!.draft);
    frozen.version = versionStr;
    // Public templates MUST go through moderation (PENDING_REVIEW) before appearing in public catalog (TH-008)!
    if (input.makePendingPublic || rec!.visibility === "public") {
      frozen.lifecycleStatus = "PENDING_REVIEW";
      rec!.lifecycleStatus = "PENDING_REVIEW";
    } else {
      frozen.lifecycleStatus = "PUBLISHED";
      rec!.lifecycleStatus = "PUBLISHED";
    }
    rec!.draft.version = versionStr;
    rec!.publishedVersions.push({
      version: versionStr,
      versionNumber: nextNum,
      publishedAt: now,
      publishedBy: p.principalId,
      definition: frozen,
    });
    rec!.updatedAt = now;
    this.writes++;
    this.audit.push({ tenantId: p.tenantId, actorId: p.principalId, action: "template.version_published", target: `${templateId}@${versionStr}`, at: now });
    return structuredClone(rec!);
  }

  /** Publishes an approved version into the global public catalog (called by independent moderation). */
  promoteToPublicCatalog(entry: Omit<PublicCatalogEntry, "officialAffiliation" | "revoked">): PublicCatalogEntry {
    const safe: PublicCatalogEntry = {
      ...structuredClone(entry),
      license: { ...entry.license, officialIntakeAuthorized: false },
      officialAffiliation: false,
      revoked: false,
    };
    this.publicCatalog.set(safe.catalogId, safe);
    this.writes++;
    return structuredClone(safe);
  }

  /** Previews upstream version diff against a local fork (TH-010 / EX-07). */
  previewForkUpgrade(principal: StaffPrincipal | null, localTemplateId: string): UpstreamUpgradePreview {
    const local = this.getTemplate(principal, localTemplateId);
    const meta = local.draft.forkMeta;
    if (!meta) fail(400, "INVALID_REQUEST");
    const upstreamPub = this.publicCatalog.get(meta!.upstreamTemplateId);
    const upstreamManaged = this.templates.get(meta!.upstreamTemplateId);
    const upstreamLatest = upstreamPub?.definition ?? upstreamManaged?.publishedVersions[upstreamManaged.publishedVersions.length - 1]?.definition ?? upstreamManaged?.draft;
    if (!upstreamLatest) fail(404, "NOT_FOUND");
    const upstreamBase =
      upstreamManaged?.publishedVersions.find((v) => v.version === meta!.upstreamVersion)?.definition ??
      onboardingBuilderTemplate(local.draft.slug, meta!.upstreamTemplateId);
    return previewUpstreamUpgrade(local.draft, upstreamBase, upstreamLatest!);
  }

  /** Adopts or defers an upstream upgrade while preserving local customizations and active instances (EX-07 / TH-010). */
  upgradeFork(
    principal: StaffPrincipal | null,
    localTemplateId: string,
    input: { action: "defer" | "adopt" },
  ): { status: "deferred" | "upgraded"; record: ManagedTemplateRecord; adoptedChanges: string[]; preservedLocalPaths: string[] } {
    const p = this.requireAuth(principal);
    const rec = this.templates.get(localTemplateId);
    if (!rec || !this.canEditTemplate(p, rec)) fail(404, "NOT_FOUND");
    if (input.action === "defer") {
      return { status: "deferred", record: structuredClone(rec!), adoptedChanges: [], preservedLocalPaths: rec!.draft.forkMeta?.localCustomizedKeys ?? [] };
    }
    const meta = rec!.draft.forkMeta;
    if (!meta) fail(400, "INVALID_REQUEST");
    const upstreamPub = this.publicCatalog.get(meta!.upstreamTemplateId);
    const upstreamManaged = this.templates.get(meta!.upstreamTemplateId);
    const upstreamLatest = upstreamPub?.definition ?? upstreamManaged?.publishedVersions[upstreamManaged.publishedVersions.length - 1]?.definition ?? upstreamManaged?.draft;
    if (!upstreamLatest) fail(404, "NOT_FOUND");
    const upstreamBase =
      upstreamManaged?.publishedVersions.find((v) => v.version === meta!.upstreamVersion)?.definition ??
      onboardingBuilderTemplate(rec!.draft.slug, meta!.upstreamTemplateId);
    const now = this.clock.now().toISOString();
    const res = applyUpstreamUpgradePreservingLocal(rec!.draft, upstreamBase, upstreamLatest!, now);
    rec!.draft = res.upgraded;
    rec!.draftRevision += 1;
    rec!.updatedAt = now;
    this.writes++;
    return {
      status: "upgraded",
      record: structuredClone(rec!),
      adoptedChanges: res.adoptedChanges,
      preservedLocalPaths: res.preservedLocalPaths,
    };
  }

  /** Author retraction / delisting: stops new copies/downloads while historical receipts remain queryable (TH-011). */
  revokeTemplate(principal: StaffPrincipal | null, templateId: string, reason: string): RevocationRecord {
    const p = this.requireAuth(principal);
    const now = this.clock.now().toISOString();
    const rec = this.templates.get(templateId);
    if (rec) {
      if (rec.ownerTenantId !== p.tenantId && rec.authorId !== p.principalId) fail(403, "FORBIDDEN");
      rec.lifecycleStatus = "REVOKED";
      rec.draft.lifecycleStatus = "REVOKED";
      rec.revokedAt = now;
      rec.revokeReason = reason;
      rec.updatedAt = now;
    }
    const pub = this.publicCatalog.get(templateId);
    if (pub) {
      pub.revoked = true;
      pub.revokedAt = now;
      pub.revokeReason = reason;
    }
    if (!rec && !pub) fail(404, "NOT_FOUND");
    const tombstone: RevocationRecord = {
      resourceId: templateId,
      version: pub?.version ?? rec?.draft.version,
      reason,
      revokedAt: now,
      freezeNewIntake: true,
    };
    this.revocations.push(tombstone);
    this.writes++;
    this.audit.push({ tenantId: p.tenantId, actorId: p.principalId, action: "template.revoked", target: templateId, at: now });
    return tombstone;
  }

  /** Publishes an official organization intake portal locked to a specific template version. */
  publishOfficialInstance(
    principal: StaffPrincipal | null,
    templateId: string,
    input: {
      slug?: string;
      canonicalHost?: string;
      config?: OfficialIntakePublishConfig;
    } = {},
  ): { instance: OfficialIntakeInstanceRecord; qrSvg: string } {
    const p = this.requireAuth(principal);
    const rec = this.templates.get(templateId);
    if (!rec || !this.canEditTemplate(p, rec)) fail(404, "NOT_FOUND");
    const doc = structuredClone(rec!.publishedVersions[rec!.publishedVersions.length - 1]?.definition ?? rec!.draft);
    if (input.slug) doc.slug = input.slug;
    const cfg = input.config ?? defaultIntakeConfig(doc);
    if (cfg.recipientOrg && Object.keys(cfg.recipientOrg).length > 0) {
      doc.recipient = { ...doc.recipient, ...cfg.recipientOrg };
    }
    if (cfg.intakeNotice && Object.keys(cfg.intakeNotice).length > 0) {
      doc.purpose = { ...cfg.intakeNotice, ...doc.purpose };
    }

    const check = validateOfficialIntakePublish(doc, cfg);
    if (!check.ok) {
      const isPracticeBlocked = check.errors.some((e) => e.code === "PRACTICE_ONLY_OFFICIAL_INTAKE_FORBIDDEN");
      const isLicenseBlocked = check.errors.some((e) => e.code === "LICENSE_RESTRICTED");
      fail(
        isPracticeBlocked || isLicenseBlocked ? 403 : 422,
        isPracticeBlocked
          ? "PRACTICE_ONLY_OFFICIAL_INTAKE_FORBIDDEN"
          : isLicenseBlocked
            ? "LICENSE_RESTRICTED"
            : check.errors[0]?.code ?? "PUBLISH_CHECK_FAILED",
        { errors: check.errors, blockedLocales: check.blockedLocales },
      );
    }

    const now = this.clock.now().toISOString();
    const instanceId = this.ids.next("inst");
    const host = (input.canonicalHost ?? `${p.tenantId}.forms.example.org`).toLowerCase();
    const url = `https://${host}/f/${doc.slug}`;
    const instance: OfficialIntakeInstanceRecord = {
      instanceId,
      tenantId: p.tenantId,
      slug: doc.slug,
      pinnedTemplateId: rec!.templateId,
      pinnedTemplateVersion: doc.version,
      pinnedDefinition: doc,
      config: structuredClone(cfg),
      status: "ACTIVE",
      canonicalUrl: url,
      publishedBy: p.principalId,
      publishedAt: now,
      updatedAt: now,
    };
    this.instances.set(instanceId, instance);
    this.writes++;
    this.audit.push({ tenantId: p.tenantId, actorId: p.principalId, action: "instance.published", target: `${instanceId}@${doc.version}`, at: now });
    return {
      instance: structuredClone(instance),
      qrSvg: qrSvg(url, { title: url }),
    };
  }

  /** Explicitly upgrades an official intake instance to the newer template version; existing cases remain pinned (TH-010). */
  upgradeInstancePinnedVersion(principal: StaffPrincipal | null, instanceId: string): OfficialIntakeInstanceRecord {
    const p = this.requireAuth(principal);
    const inst = this.instances.get(instanceId);
    if (!inst || inst.tenantId !== p.tenantId) fail(404, "NOT_FOUND");
    const tpl = this.templates.get(inst!.pinnedTemplateId);
    if (!tpl) fail(404, "NOT_FOUND");
    const nextDef = structuredClone(tpl!.publishedVersions[tpl!.publishedVersions.length - 1]?.definition ?? tpl!.draft);
    const check = validateOfficialIntakePublish(nextDef, inst!.config);
    if (!check.ok) fail(422, "PUBLISH_CHECK_FAILED", { errors: check.errors });
    inst!.pinnedTemplateVersion = nextDef.version;
    inst!.pinnedDefinition = nextDef;
    inst!.updatedAt = this.clock.now().toISOString();
    this.writes++;
    return structuredClone(inst!);
  }

  setInstanceStatus(principal: StaffPrincipal | null, instanceId: string, status: "ACTIVE" | "PAUSED" | "CLOSED"): OfficialIntakeInstanceRecord {
    const p = this.requireAuth(principal);
    const inst = this.instances.get(instanceId);
    if (!inst || inst.tenantId !== p.tenantId) fail(404, "NOT_FOUND");
    inst!.status = status;
    inst!.updatedAt = this.clock.now().toISOString();
    this.writes++;
    return structuredClone(inst!);
  }

  /**
   * Formal applicant submission to an official organization intake instance.
   * - Enforces ACTIVE status (paused/closed blocks new cases).
   * - Strips hidden fields so hidden values NEVER enter submitted payload (TH-007 / EX-07).
   * - Locks case to `instance.pinnedTemplateVersion` (TH-010).
   */
  submitInstanceCase(
    applicant: { tenantId: string; applicantId: string },
    instanceId: string,
    payload: {
      values: Record<string, unknown>;
      attachments?: Record<string, { fileName: string; mediaType: string; sizeBytes: number }>;
      locale?: Locale;
    },
  ): OrgIntakeCaseRecord {
    const inst = this.instances.get(instanceId);
    if (!inst || inst.tenantId !== applicant.tenantId) fail(404, "NOT_FOUND");
    if (inst!.status !== "ACTIVE") fail(409, "INVALID_STATE", { instanceStatus: inst!.status });

    const trial = runZeroSideEffectTrial(
      inst!.pinnedDefinition,
      payload.values,
      payload.attachments ?? {},
      payload.locale ?? inst!.pinnedDefinition.defaultLocale,
      "manual_trial",
    );
    if (!trial.passed) {
      fail(422, "INVALID_REQUEST", { issues: trial.issues });
    }

    const now = this.clock.now().toISOString();
    const caseId = this.ids.next("case");
    const receiptId = this.ids.next("rcpt");
    const record: OrgIntakeCaseRecord = {
      caseId,
      tenantId: inst!.tenantId,
      instanceId: inst!.instanceId,
      slug: inst!.slug,
      applicantId: applicant.applicantId,
      pinnedTemplateId: inst!.pinnedTemplateId,
      pinnedTemplateVersion: inst!.pinnedTemplateVersion,
      status: "SUBMITTED",
      materialsComplete: false,
      businessApproved: false,
      version: 1,
      submissions: [
        {
          receiptId,
          receiptKind: "FORMAL_INTAKE_RECEIPT",
          round: 1,
          version: 1,
          submittedAt: now,
          pinnedTemplateVersion: inst!.pinnedTemplateVersion,
          fields: trial.sanitizedSubmission,
          attachments: trial.sanitizedAttachments,
        },
      ],
      corrections: [],
      createdAt: now,
      updatedAt: now,
    };
    this.orgCases.set(caseId, record);
    this.writes++;
    return structuredClone(record);
  }

  /** Enterprise staff single-item correction request (AF-026). */
  requestCaseCorrection(
    staff: StaffPrincipal | null,
    caseId: string,
    input: { keys: string[]; reason: string; expectedVersion: number },
  ): OrgIntakeCaseRecord {
    const p = this.requireAuth(staff);
    const rec = this.orgCases.get(caseId);
    if (!rec || rec.tenantId !== p.tenantId) fail(404, "NOT_FOUND");
    if (rec!.version !== input.expectedVersion) fail(409, "VERSION_CONFLICT");
    if (rec!.status !== "SUBMITTED") fail(409, "INVALID_STATE");
    if (!input.keys.length || !input.reason.trim()) fail(400, "INVALID_REQUEST");

    const now = this.clock.now().toISOString();
    rec!.corrections.push({
      correctionId: this.ids.next("corr"),
      keys: [...input.keys],
      reason: input.reason.trim(),
      reviewerId: p.principalId,
      state: "OPEN",
      createdAt: now,
    });
    rec!.status = "NEEDS_INFO";
    rec!.version += 1;
    rec!.updatedAt = now;
    this.writes++;
    return structuredClone(rec!);
  }

  /**
   * Applicant resubmission during single-item correction:
   * - Applicant can ONLY modify keys listed in the OPEN correction!
   * - Modifying any untouched accepted key fails with 422 CORRECTION_SCOPE_VIOLATION.
   * - All other accepted values are preserved automatically, producing a second receipt on the same case.
   */
  resubmitCaseCorrection(
    applicant: { tenantId: string; applicantId: string },
    caseId: string,
    patch: {
      values?: Record<string, unknown>;
      attachments?: Record<string, { fileName: string; mediaType: string; sizeBytes: number }>;
    },
  ): OrgIntakeCaseRecord {
    const rec = this.orgCases.get(caseId);
    if (!rec || rec.tenantId !== applicant.tenantId || rec.applicantId !== applicant.applicantId) fail(404, "NOT_FOUND");
    if (rec!.status !== "NEEDS_INFO") fail(409, "INVALID_STATE");
    const open = rec!.corrections.find((c) => c.state === "OPEN");
    if (!open) fail(409, "INVALID_STATE");

    const allowed = new Set(open!.keys);
    for (const k of Object.keys(patch.values ?? {})) {
      if (!allowed.has(k)) {
        fail(422, "CORRECTION_SCOPE_VIOLATION", { key: k, allowedKeys: open!.keys });
      }
    }
    for (const k of Object.keys(patch.attachments ?? {})) {
      if (!allowed.has(k)) {
        fail(422, "CORRECTION_SCOPE_VIOLATION", { key: k, allowedKeys: open!.keys });
      }
    }

    const prev = rec!.submissions[rec!.submissions.length - 1]!;
    const mergedFields = { ...prev.fields, ...(patch.values ?? {}) };
    const mergedAttachments = { ...prev.attachments, ...(patch.attachments ?? {}) };
    const inst = this.instances.get(rec!.instanceId);
    const cleaned = inst ? stripHiddenFields(inst.pinnedDefinition, mergedFields, mergedAttachments) : { sanitizedValues: mergedFields, sanitizedAttachments: mergedAttachments };

    const now = this.clock.now().toISOString();
    open!.state = "CLOSED";
    open!.closedAt = now;
    rec!.status = "SUBMITTED";
    rec!.version += 1;
    rec!.updatedAt = now;
    rec!.submissions.push({
      receiptId: this.ids.next("rcpt"),
      receiptKind: "FORMAL_INTAKE_RECEIPT",
      round: rec!.submissions.length + 1,
      version: rec!.version,
      submittedAt: now,
      pinnedTemplateVersion: rec!.pinnedTemplateVersion,
      fields: cleaned.sanitizedValues,
      attachments: cleaned.sanitizedAttachments,
    });
    this.writes++;
    return structuredClone(rec!);
  }

  /**
   * Marks materials complete (ACCEPTED) while explicitly distinguishing it from business approval (AF-029).
   */
  acceptCaseMaterialsComplete(
    staff: StaffPrincipal | null,
    caseId: string,
    expectedVersion: number,
  ): OrgIntakeCaseRecord {
    const p = this.requireAuth(staff);
    const rec = this.orgCases.get(caseId);
    if (!rec || rec.tenantId !== p.tenantId) fail(404, "NOT_FOUND");
    if (rec!.version !== expectedVersion) fail(409, "VERSION_CONFLICT");
    if (rec!.status !== "SUBMITTED") fail(409, "INVALID_STATE");

    const now = this.clock.now().toISOString();
    rec!.status = "ACCEPTED";
    rec!.materialsComplete = true;
    rec!.businessApproved = false;
    rec!.acceptanceMeaning = "MATERIALS_COMPLETE_APPROVAL_PENDING";
    rec!.version += 1;
    rec!.updatedAt = now;
    this.writes++;
    return structuredClone(rec!);
  }

  /** Strict multi-organization isolation: ONLY same-tenant staff can list or read org cases (TH-009 / EX-12). */
  listOrgCases(staff: StaffPrincipal | null, filter: { slug?: string; status?: string; search?: string } = {}): OrgIntakeCaseRecord[] {
    const p = this.requireAuth(staff);
    let list = [...this.orgCases.values()].filter((c) => c.tenantId === p.tenantId);
    if (filter.slug) list = list.filter((c) => c.slug === filter.slug);
    if (filter.status) list = list.filter((c) => c.status === filter.status);
    if (filter.search) {
      const q = filter.search.trim().toLowerCase();
      list = list.filter(
        (c) =>
          c.caseId.toLowerCase().includes(q) ||
          c.applicantId.toLowerCase().includes(q) ||
          c.slug.toLowerCase().includes(q),
      );
    }
    return structuredClone(list);
  }

  getOrgCase(staff: StaffPrincipal | null, caseId: string): OrgIntakeCaseRecord {
    const p = this.requireAuth(staff);
    const rec = this.orgCases.get(caseId);
    if (!rec || rec.tenantId !== p.tenantId) fail(404, "NOT_FOUND");
    return structuredClone(rec!);
  }
}

/**
 * Community Contribution & Independent Content Moderation Service.
 * Enforces:
 * - Outbound allowlist preview with zero side effects on cancel (EX-08)
 * - Auth + idempotency + private tracking (EX-09)
 * - Non-self-review + optimistic revision lock + revision resubmission under same ID (EX-10)
 * - Private quarantine + file safety scan gate + scanner outage fail-closed (EX-11)
 * - Approved publication into global catalog downloadable by clean instances (EX-12)
 */
export class ContributionModerationService {
  contributions = new Map<string, ContributionRecord>();
  quarantineFiles = new Map<string, { fileName: string; mediaType: string; bytes: Uint8Array }>();
  reports: CommunityReportRecord[] = [];
  idem = new Map<string, { fp: string; value: unknown }>();
  audit: WorkspaceAuditEntry[] = [];
  writes = 0;

  /** Configurable test switch simulating scanner downtime (EX-11: fail closed, never auto-publish). */
  scannerAvailable = true;

  private clock: Clock;
  private ids: IdGenerator;
  private workspace: TemplateWorkspaceService;
  private moderatorIds: Set<string>;

  constructor(deps: {
    clock: Clock;
    ids: IdGenerator;
    workspace: TemplateWorkspaceService;
    moderatorIds?: Iterable<string>;
  }) {
    this.clock = deps.clock;
    this.ids = deps.ids;
    this.workspace = deps.workspace;
    this.moderatorIds = new Set(deps.moderatorIds ?? ["mod_1", "mod_2", "reviewer_independent"]);
  }

  isModerator(principalId: string): boolean {
    return this.moderatorIds.has(principalId);
  }

  addModerator(principalId: string): void {
    this.moderatorIds.add(principalId);
  }

  private requireActor(actor: StaffPrincipal | null, requireWeb = false): StaffPrincipal {
    if (!actor || actor.disabled) fail(401, "UNAUTHENTICATED");
    const p = actor as StaffPrincipal;
    if (requireWeb && p.channel !== "web") fail(403, "FORBIDDEN");
    return p;
  }

  private requireModerator(moderator: StaffPrincipal | null, requireWeb = false): StaffPrincipal {
    const m = this.requireActor(moderator, requireWeb);
    if (!this.isModerator(m.principalId)) fail(403, "FORBIDDEN");
    return m;
  }

  private withIdem<T>(scope: string, key: string | null | undefined, payload: unknown, fn: () => T): T {
    if (!key || key.length < 8 || key.length > 128) fail(400, "IDEMPOTENCY_REQUIRED");
    const full = `${scope}:${key}`;
    const fp = stableJson(payload);
    const hit = this.idem.get(full);
    if (hit) {
      if (hit.fp !== fp) fail(409, "IDEMPOTENCY_CONFLICT");
      return structuredClone(hit.value as T);
    }
    const val = fn();
    this.idem.set(full, { fp, value: structuredClone(val) });
    return val;
  }

  /** Dry-run outbound allowlist preview: ZERO writes, ZERO requests sent on cancel (EX-08). */
  previewOutbound(input: RawContributionInput): SanitizedOutboundPreview {
    return sanitizeContributionOutbound(input);
  }

  /**
   * Submits a community contribution after explicit user outbound confirmation.
   * Returns 202-compatible receipt strictly distinct from formal intake receipts.
   */
  createContribution(
    actor: StaffPrincipal | null,
    rawBody: RawContributionInput & { confirmedOutbound?: boolean },
    idempotencyKey: string | null | undefined,
  ): {
    contributionId: string;
    receiptKind: "COMMUNITY_CONTRIBUTION_RECEIPT";
    revision: number;
    status: ContributionStatusValue;
    statusUrl: string;
    submittedAt: string;
    strippedPrivateKeys: string[];
  } {
    const p = this.requireActor(actor, true);
    if (rawBody.confirmedOutbound !== true) {
      fail(422, "OUTBOUND_CONFIRMATION_REQUIRED");
    }

    const sanitized = sanitizeContributionOutbound(rawBody);
    const blocking = sanitized.safetyFindings.filter((f) => f.severity === "BLOCKING");
    if (blocking.length > 0) {
      fail(422, "UNSAFE_OUTBOUND_CONTENT", { findings: blocking });
    }

    return this.withIdem(`contrib:${p.principalId}`, idempotencyKey, rawBody, () => {
      const now = this.clock.now().toISOString();
      const contributionId = this.ids.next("ctb");
      let quarantineObjectKey: string | undefined;
      let scanStatus: ContributionRecord["scanStatus"] = "NOT_REQUIRED";

      if (rawBody.blankFile) {
        quarantineObjectKey = `quarantine/${contributionId}/${rawBody.blankFile.fileName.replace(/[^a-zA-Z0-9._-]+/g, "_")}`;
        this.quarantineFiles.set(quarantineObjectKey, {
          fileName: rawBody.blankFile.fileName,
          mediaType: rawBody.blankFile.mediaType,
          bytes: new Uint8Array(rawBody.blankFile.bytes),
        });
        if (!this.scannerAvailable) {
          scanStatus = "UNAVAILABLE";
        } else {
          const fileIssues = inspectBlankFileSafety(rawBody.blankFile);
          scanStatus = fileIssues.length === 0 ? "CLEAN" : "REJECTED";
        }
      } else if (sanitized.kind === "blank_file") {
        scanStatus = "PENDING";
      }

      const record: ContributionRecord = {
        contributionId,
        receiptKind: "COMMUNITY_CONTRIBUTION_RECEIPT",
        contributorId: p.principalId,
        contributorTenantId: p.tenantId,
        revision: 1,
        kind: sanitized.kind,
        status: scanStatus === "PENDING" || scanStatus === "UNAVAILABLE" ? "SCREENING" : "IN_REVIEW",
        title: sanitized.publicFields.title,
        purpose: sanitized.publicFields.purpose,
        jurisdiction: sanitized.publicFields.jurisdiction,
        language: sanitized.publicFields.language,
        category: sanitized.publicFields.category,
        attribution: sanitized.publicFields.attribution,
        originalPublisher: sanitized.publicFields.originalPublisher,
        sourceUrl: sanitized.publicFields.sourceUrl,
        applicableYear: sanitized.publicFields.applicableYear,
        license: { ...sanitized.publicFields.license, officialIntakeAuthorized: false },
        versionNotes: sanitized.publicFields.versionNotes,
        blankDefinition: sanitized.blankDefinition,
        quarantineObjectKey,
        blankFileMeta: sanitized.blankFileSummary,
        scanStatus,
        revisions: [
          {
            revision: 1,
            submittedAt: now,
            versionNotes: sanitized.publicFields.versionNotes,
            snapshot: sanitized.blankDefinition,
          },
        ],
        reviewHistory: [],
        createdAt: now,
        updatedAt: now,
      };
      this.contributions.set(contributionId, record);
      this.writes++;
      this.audit.push({ tenantId: p.tenantId, actorId: p.principalId, action: "contribution.submitted", target: contributionId, at: now });

      return {
        contributionId,
        receiptKind: "COMMUNITY_CONTRIBUTION_RECEIPT",
        revision: 1,
        status: record.status,
        statusUrl: `/api/v1/contributions/${contributionId}`,
        submittedAt: now,
        strippedPrivateKeys: sanitized.strippedPrivateKeys,
      };
    });
  }

  /** Uploads and scans a blank file into the private quarantine zone for a contribution (EX-11). */
  uploadBlankFile(
    actor: StaffPrincipal | null,
    contributionId: string,
    file: { fileName: string; mediaType: string; bytes: Uint8Array },
  ): ContributionRecord {
    const p = this.requireActor(actor);
    const rec = this.contributions.get(contributionId);
    if (!rec || rec.contributorId !== p.principalId) fail(404, "NOT_FOUND");
    const safeName = file.fileName.replace(/[^a-zA-Z0-9._-]+/g, "_");
    const key = `quarantine/${contributionId}/rev${rec!.revision}/${safeName}`;
    this.quarantineFiles.set(key, { fileName: file.fileName, mediaType: file.mediaType, bytes: new Uint8Array(file.bytes) });
    rec!.quarantineObjectKey = key;
    rec!.blankFileMeta = { fileName: file.fileName, mediaType: file.mediaType, sizeBytes: file.bytes.byteLength };
    if (!this.scannerAvailable) {
      rec!.scanStatus = "UNAVAILABLE";
      rec!.status = "SCREENING";
    } else {
      const issues = inspectBlankFileSafety(file);
      if (issues.length > 0) {
        rec!.scanStatus = "REJECTED";
        rec!.status = "SCREENING";
        rec!.latestFeedback = issues.map((i) => i.detail).join("; ");
      } else {
        rec!.scanStatus = "CLEAN";
        if (rec!.status === "SCREENING") rec!.status = "IN_REVIEW";
      }
    }
    rec!.updatedAt = this.clock.now().toISOString();
    this.writes++;
    return structuredClone(rec!);
  }

  /** Only the contributor or an authorized moderator may inspect a contribution (EX-09). */
  getContribution(actor: StaffPrincipal | null, contributionId: string): ContributionRecord {
    const p = this.requireActor(actor);
    const rec = this.contributions.get(contributionId);
    if (!rec) fail(404, "NOT_FOUND");
    if (rec!.contributorId !== p.principalId && !this.isModerator(p.principalId)) {
      fail(404, "NOT_FOUND");
    }
    return structuredClone(rec!);
  }

  listMyContributions(actor: StaffPrincipal | null): ContributionRecord[] {
    const p = this.requireActor(actor);
    return [...this.contributions.values()]
      .filter((c) => c.contributorId === p.principalId)
      .map((c) => structuredClone(c));
  }

  /**
   * Resubmits a contribution revision after CHANGES_REQUESTED, keeping the SAME contributionId
   * and incrementing `revision` (1 -> 2) with optimistic revision checking (EX-10).
   */
  createRevision(
    actor: StaffPrincipal | null,
    contributionId: string,
    body: {
      expectedRevision: number;
      title?: string;
      purpose?: string;
      versionNotes?: string;
      sourceUrl?: string;
      attribution?: string;
      license?: Partial<BuilderTemplateLicense>;
      blankDefinition?: BuilderDocument | Record<string, unknown>;
    },
    idempotencyKey: string | null | undefined,
  ): ContributionRecord {
    const p = this.requireActor(actor, true);

    return this.withIdem(`ctb-rev:${p.principalId}:${contributionId}`, idempotencyKey, body, () => {
      const rec = this.contributions.get(contributionId);
      if (!rec || rec.contributorId !== p.principalId) fail(404, "NOT_FOUND");
      if (rec!.revision !== body.expectedRevision) {
        fail(409, "REVISION_CONFLICT", { currentRevision: rec!.revision });
      }
      if (rec!.status !== "CHANGES_REQUESTED" && rec!.status !== "DRAFT") {
        fail(409, "INVALID_STATE", { currentStatus: rec!.status });
      }

      const preview = sanitizeContributionOutbound({
        kind: rec!.kind,
        title: body.title ?? rec!.title,
        purpose: body.purpose ?? rec!.purpose,
        jurisdiction: rec!.jurisdiction,
        language: rec!.language,
        category: rec!.category,
        attribution: body.attribution ?? rec!.attribution,
        originalPublisher: rec!.originalPublisher,
        sourceUrl: body.sourceUrl ?? rec!.sourceUrl,
        applicableYear: rec!.applicableYear,
        license: body.license ? { ...rec!.license, ...body.license } : rec!.license,
        versionNotes: body.versionNotes ?? rec!.versionNotes,
        blankDefinition: body.blankDefinition ?? rec!.blankDefinition,
      });
      const blocking = preview.safetyFindings.filter((f) => f.severity === "BLOCKING");
      if (blocking.length > 0) fail(422, "UNSAFE_OUTBOUND_CONTENT", { findings: blocking });

      const now = this.clock.now().toISOString();
      const prevSnap = rec!.revisions[rec!.revisions.length - 1]?.snapshot;
      let diffFromPrevious: TemplateVersionDiffReport | undefined;
      if (
        prevSnap &&
        body.blankDefinition &&
        "fields" in prevSnap &&
        "fields" in body.blankDefinition
      ) {
        const fakeDoc = (raw: Record<string, unknown>, ver: string): BuilderDocument => ({
          ...blankBuilderDoc(String(raw.slug ?? "form"), contributionId),
          ...(raw as Partial<BuilderDocument>),
          version: ver,
          fields: (Array.isArray(raw.fields) ? raw.fields : []) as BuilderDocument["fields"],
          visibilityRules: (Array.isArray(raw.visibilityRules) ? raw.visibilityRules : []) as BuilderDocument["visibilityRules"],
          requirementRules: (Array.isArray(raw.requirementRules) ? raw.requirementRules : []) as BuilderDocument["requirementRules"],
          validationRules: (Array.isArray(raw.validationRules) ? raw.validationRules : []) as BuilderDocument["validationRules"],
          attachmentRequirements: (Array.isArray(raw.attachmentRequirements) ? raw.attachmentRequirements : []) as BuilderDocument["attachmentRequirements"],
        });
        diffFromPrevious = diffBuilderVersions(
          fakeDoc(prevSnap as Record<string, unknown>, `rev-${rec!.revision}`),
          fakeDoc((preview.blankDefinition ?? {}) as Record<string, unknown>, `rev-${rec!.revision + 1}`),
        );
      }

      rec!.revision += 1;
      rec!.title = preview.publicFields.title;
      rec!.purpose = preview.publicFields.purpose;
      rec!.attribution = preview.publicFields.attribution;
      rec!.sourceUrl = preview.publicFields.sourceUrl;
      rec!.versionNotes = preview.publicFields.versionNotes;
      rec!.license = { ...preview.publicFields.license, officialIntakeAuthorized: false };
      if (preview.blankDefinition) rec!.blankDefinition = preview.blankDefinition;
      rec!.status = "IN_REVIEW";
      rec!.updatedAt = now;
      rec!.revisions.push({
        revision: rec!.revision,
        submittedAt: now,
        versionNotes: rec!.versionNotes,
        snapshot: rec!.blankDefinition,
        diffFromPrevious,
      });
      this.writes++;
      this.audit.push({ tenantId: p.tenantId, actorId: p.principalId, action: "contribution.revised", target: `${contributionId}@rev${rec!.revision}`, at: now });
      return structuredClone(rec!);
    });
  }

  /** Withdraws a contribution and cleans up any quarantined files. Withdrawn contributions never publish (EX-10). */
  withdrawContribution(
    actor: StaffPrincipal | null,
    contributionId: string,
    body: { expectedRevision: number; reason?: string },
    idempotencyKey: string | null | undefined,
  ): ContributionRecord {
    const p = this.requireActor(actor);
    return this.withIdem(`ctb-wd:${p.principalId}:${contributionId}`, idempotencyKey, body, () => {
      const rec = this.contributions.get(contributionId);
      if (!rec || rec.contributorId !== p.principalId) fail(404, "NOT_FOUND");
      if (rec!.revision !== body.expectedRevision) fail(409, "REVISION_CONFLICT", { currentRevision: rec!.revision });
      const now = this.clock.now().toISOString();
      rec!.status = "WITHDRAWN";
      rec!.revision += 1;
      rec!.latestFeedback = body.reason;
      rec!.updatedAt = now;
      if (rec!.quarantineObjectKey) {
        this.quarantineFiles.delete(rec!.quarantineObjectKey);
      }
      this.writes++;
      return structuredClone(rec!);
    });
  }

  /** Computes duplicate candidates and risk signals for the moderation detail view. */
  private analyzeReviewMetadata(rec: ContributionRecord): {
    duplicateCandidates: { id: string; title: string; reason: string }[];
    riskFlags: string[];
  } {
    const duplicateCandidates: { id: string; title: string; reason: string }[] = [];
    const normTitle = rec.title.toLowerCase().replace(/\s+/g, "");
    for (const pub of this.workspace.publicCatalog.values()) {
      if (pub.catalogId === rec.publishedCatalogId) continue;
      if (pub.title.toLowerCase().replace(/\s+/g, "") === normTitle || (rec.sourceUrl && pub.sourceUrl === rec.sourceUrl)) {
        duplicateCandidates.push({
          id: pub.catalogId,
          title: pub.title,
          reason: pub.sourceUrl && pub.sourceUrl === rec.sourceUrl ? "same_source_url" : "similar_title",
        });
      }
    }
    const riskFlags: string[] = [];
    if (rec.scanStatus === "REJECTED") riskFlags.push("FILE_SCAN_REJECTED");
    if (rec.scanStatus === "UNAVAILABLE") riskFlags.push("SCANNER_UNAVAILABLE");
    if (rec.scanStatus === "PENDING") riskFlags.push("FILE_SCAN_PENDING");
    if (!rec.license.spdxId && rec.kind === "blank_template") riskFlags.push("LICENSE_CONFIRMATION_NEEDED");
    if (duplicateCandidates.length > 0) riskFlags.push("POSSIBLE_DUPLICATE");
    return { duplicateCandidates, riskFlags };
  }

  /** Lists moderation queue items across all 9 required buckets. */
  listReviewQueue(moderator: StaffPrincipal | null, bucket?: ModerationQueueBucket) {
    const m = this.requireModerator(moderator);

    if (bucket === "reports") {
      return {
        bucket: "reports" as const,
        items: [],
        reports: structuredClone(this.reports),
      };
    }

    const all = [...this.contributions.values()].map((rec) => {
      const meta = this.analyzeReviewMetadata(rec);
      return {
        ...structuredClone(rec),
        duplicateCandidates: meta.duplicateCandidates,
        riskFlags: meta.riskFlags,
        selfReviewBlocked: rec.contributorId === m.principalId,
      };
    });

    let filtered = all;
    switch (bucket) {
      case "pending":
        filtered = all.filter((c) => c.status === "SUBMITTED" || c.status === "SCREENING" || c.status === "IN_REVIEW");
        break;
      case "needs_info":
        filtered = all.filter((c) => c.status === "CHANGES_REQUESTED");
        break;
      case "license_check":
        filtered = all.filter((c) => c.riskFlags.includes("LICENSE_CONFIRMATION_NEEDED"));
        break;
      case "duplicate":
        filtered = all.filter((c) => c.duplicateCandidates.length > 0);
        break;
      case "sensitive_risk":
        filtered = all.filter((c) => c.scanStatus === "REJECTED" || c.scanStatus === "UNAVAILABLE" || c.riskFlags.includes("FILE_SCAN_REJECTED"));
        break;
      case "approved":
        filtered = all.filter((c) => c.status === "APPROVED" || c.status === "PUBLISHED");
        break;
      case "rejected":
        filtered = all.filter((c) => c.status === "REJECTED");
        break;
      case "delisted":
        filtered = all.filter((c) => c.status === "DELISTED");
        break;
    }

    return {
      bucket: bucket ?? "pending",
      items: filtered,
      reports: structuredClone(this.reports),
    };
  }

  getReviewDetail(moderator: StaffPrincipal | null, contributionId: string) {
    const m = this.requireModerator(moderator);
    const rec = this.contributions.get(contributionId);
    if (!rec) fail(404, "NOT_FOUND");
    const meta = this.analyzeReviewMetadata(rec!);
    return {
      ...structuredClone(rec!),
      duplicateCandidates: meta.duplicateCandidates,
      riskFlags: meta.riskFlags,
      selfReviewBlocked: rec!.contributorId === m.principalId,
      canApprove:
        rec!.contributorId !== m.principalId &&
        (rec!.scanStatus === "NOT_REQUIRED" || rec!.scanStatus === "CLEAN") &&
        (rec!.status === "SUBMITTED" || rec!.status === "IN_REVIEW" || rec!.status === "SCREENING"),
    };
  }

  /**
   * Authoritative moderation decision handler (EX-10, EX-11, EX-12):
   * - Hard-forbids self-review (403 SELF_REVIEW_FORBIDDEN)
   * - Hard-enforces revision lock (409 REVISION_CONFLICT on stale decision)
   * - Hard-forbids publishing if blank file scan is not CLEAN (503 SCANNER_UNAVAILABLE / 422 SCAN_NOT_CLEAN)
   * - Promotes approved version to public catalog and cleans quarantine files.
   */
  decideReview(
    moderator: StaffPrincipal | null,
    contributionId: string,
    body: {
      reviewedRevision: number;
      decision: "APPROVE" | "REQUEST_CHANGES" | "REJECT" | "SUSPEND" | "DELIST";
      reason: string;
    },
    idempotencyKey: string | null | undefined,
  ): {
    reviewId: string;
    contributionId: string;
    reviewedRevision: number;
    status: ContributionStatusValue;
    publishedCatalogId?: string;
    publishedVersion?: string;
    decidedAt: string;
  } {
    const m = this.requireModerator(moderator, true);
    if (!body.reason || !body.reason.trim()) fail(400, "INVALID_REQUEST");

    return this.withIdem(`review:${m.principalId}:${contributionId}`, idempotencyKey, body, () => {
      const rec = this.contributions.get(contributionId);
      if (!rec) fail(404, "NOT_FOUND");

      // HARD GATE 1: Self-review is strictly forbidden!
      if (rec!.contributorId === m.principalId) {
        fail(403, "SELF_REVIEW_FORBIDDEN");
      }

      // HARD GATE 2: Optimistic revision check rejects stale decisions!
      if (rec!.revision !== body.reviewedRevision) {
        fail(409, "REVISION_CONFLICT", { currentRevision: rec!.revision });
      }

      if (rec!.status === "WITHDRAWN" && body.decision === "APPROVE") {
        fail(409, "INVALID_STATE", { currentStatus: rec!.status });
      }

      const now = this.clock.now().toISOString();
      const reviewId = this.ids.next("rev");

      if (body.decision === "APPROVE") {
        // HARD GATE 3: File safety scan MUST be CLEAN (or NOT_REQUIRED if no file)
        if (rec!.kind === "blank_file" || rec!.quarantineObjectKey) {
          if (rec!.scanStatus === "UNAVAILABLE") {
            fail(503, "SCANNER_UNAVAILABLE");
          }
          if (rec!.scanStatus !== "CLEAN") {
            fail(422, "SCAN_NOT_CLEAN", { scanStatus: rec!.scanStatus });
          }
        }
        // Re-verify blankDefinition has no rule cycles before publishing
        const catalogId = rec!.publishedCatalogId ?? `tpl_${contributionId}`;
        const publishedVersion = `${rec!.revision}.0.0`;
        let docForCatalog: BuilderDocument | undefined;
        if (rec!.blankDefinition) {
          const base = blankBuilderDoc(String(rec!.blankDefinition.slug ?? catalogId), catalogId);
          docForCatalog = {
            ...base,
            ...(rec!.blankDefinition as Partial<BuilderDocument>),
            templateId: catalogId,
            version: publishedVersion,
            visibility: "public",
            lifecycleStatus: "PUBLISHED",
            purpose:
              (rec!.blankDefinition.description as BuilderDocument["purpose"] | undefined) ??
              { "zh-CN": rec!.purpose, en: rec!.purpose, ja: rec!.purpose, es: rec!.purpose },
            license: { ...rec!.license, officialIntakeAuthorized: false },
          };
          const diag = detectRuleCyclesAndConflicts(docForCatalog);
          if (!diag.ok) fail(422, "CYCLE_DETECTED", { issues: diag.issues });
        }

        rec!.status = "PUBLISHED";
        rec!.publishedCatalogId = catalogId;
        rec!.publishedVersion = publishedVersion;
        rec!.latestFeedback = body.reason.trim();

        this.workspace.promoteToPublicCatalog({
          catalogId,
          templateId: catalogId,
          version: publishedVersion,
          title: rec!.title,
          jurisdiction: rec!.jurisdiction,
          category: rec!.category,
          language: rec!.language,
          attribution: rec!.attribution ?? "Community Contributor",
          sourceUrl: rec!.sourceUrl,
          license: { ...rec!.license, officialIntakeAuthorized: false },
          definition: docForCatalog,
          publishedAt: now,
        });

        // Clean up quarantine artifact after promotion (EX-11)
        if (rec!.quarantineObjectKey) {
          this.quarantineFiles.delete(rec!.quarantineObjectKey);
        }
      } else if (body.decision === "REQUEST_CHANGES") {
        rec!.status = "CHANGES_REQUESTED";
        rec!.latestFeedback = body.reason.trim();
      } else if (body.decision === "REJECT") {
        rec!.status = "REJECTED";
        rec!.latestFeedback = body.reason.trim();
        if (rec!.quarantineObjectKey) {
          this.quarantineFiles.delete(rec!.quarantineObjectKey);
        }
      } else if (body.decision === "SUSPEND" || body.decision === "DELIST") {
        rec!.status = "DELISTED";
        rec!.latestFeedback = body.reason.trim();
        if (rec!.publishedCatalogId) {
          this.workspace.revokeTemplate(m, rec!.publishedCatalogId, body.reason.trim());
        }
      }

      rec!.reviewHistory.push({
        reviewId,
        reviewedRevision: body.reviewedRevision,
        reviewerId: m.principalId,
        decision: body.decision,
        reason: body.reason.trim(),
        decidedAt: now,
      });
      rec!.updatedAt = now;
      this.writes++;
      this.audit.push({
        tenantId: m.tenantId,
        actorId: m.principalId,
        action: `review.${body.decision.toLowerCase()}`,
        target: `${contributionId}@rev${body.reviewedRevision}`,
        at: now,
      });

      return {
        reviewId,
        contributionId,
        reviewedRevision: body.reviewedRevision,
        status: rec!.status,
        publishedCatalogId: rec!.publishedCatalogId,
        publishedVersion: rec!.publishedVersion,
        decidedAt: now,
      };
    });
  }

  submitReport(actor: StaffPrincipal | null, targetId: string, reason: string): CommunityReportRecord {
    const p = this.requireActor(actor);
    if (!reason.trim()) fail(400, "INVALID_REQUEST");
    const rec: CommunityReportRecord = {
      reportId: this.ids.next("rpt"),
      targetId,
      reporterId: p.principalId,
      reason: reason.trim(),
      status: "OPEN",
      createdAt: this.clock.now().toISOString(),
    };
    this.reports.push(rec);
    this.writes++;
    return structuredClone(rec);
  }
}
