/**
 * Three-instance isolated topology fixture (CatalogService, SelfHostedA, SelfHostedB)
 * with dual-mode transport support (frozen-contract mock harness on FROZEN_SHA, or
 * live HTTP transport when A2AFORM_LIVE_URL / A2AFORM_CATALOG_LIVE_URL is set after G00-B).
 */
import {
  AppError,
  type AgentDelegationGrant,
  type CatalogDownloadResponse,
  type CatalogResourceItem,
  type CatalogSearchQuery,
  type CatalogSearchResponse,
  type ContributionOutboundPreview,
  type CreateContributionReceipt,
  type CreateContributionRequest,
  type CreateContributionRevisionRequest,
  type DistributionManifest,
  type FormDefinitionSpec,
  type FormInstanceSpec,
  type FormTemplate,
  type Id,
  type LocalForkMetadata,
  type PackageKind,
  type ReviewDecisionRequest,
  type ReviewDecisionResult,
  type RevocationTombstone,
  type TemplateContribution,
  type TemplateLicense,
  type TemplateVersion,
  type VersionDiffReport,
  type WithdrawContributionRequest,
} from "../../../packages/contracts/src/index.ts";
import {
  ORG_A_TENANT_ID,
  ORG_B_TENANT_ID,
  createOrgBIntakeStaff,
  createSecondaryReviewer,
  createSyntheticRoleMatrix,
  hasPermission,
  type SyntheticActor,
  type SyntheticRoleKey,
} from "./roles.ts";
import {
  auditTranslations,
  computeVersionDiff,
  detectRuleCycles,
  evaluateFormDefinition,
} from "./rules-engine.ts";
import {
  ALL_13_SIMULATION_SCENARIOS,
  DeterministicSimulationRunner,
} from "./scenarios.ts";
import {
  compareSemver,
  generateTestSigningKey,
  sha256Digest,
  signDistributionManifest,
  verifyDistributionManifestSignature,
  type SignedDistributionPackage,
  type SigningKeyPair,
} from "./signing.ts";
import { ScalableSyntheticCatalogIndex } from "./synthetic-dataset.ts";

export interface SideEffectCounters {
  readonly formalCases: number;
  readonly formalReceipts: number;
  readonly realUploads: number;
  readonly notificationQueue: number;
}

export interface OutboundHttpLogEntry {
  readonly timestamp: string;
  readonly fromInstance: string;
  readonly targetOrigin: string;
  readonly method: string;
  readonly path: string;
  readonly sentBodyKeys: string[];
  readonly carriedCredentials: boolean;
}

export interface NotificationEventRecord {
  readonly eventId: string;
  readonly kind: "CONTRIBUTION_PUBLISHED" | "CONTRIBUTION_CHANGES_REQUESTED" | "TEMPLATE_DELISTED";
  readonly recipientId: Id;
  readonly resourceId: Id;
  status: "PENDING" | "SENT" | "DEAD";
  attempts: number;
  inAppVisible: boolean;
  mailDispatchedCount: number;
  lastError?: string;
}

export interface QuarantineFileInput {
  readonly fileName: string;
  readonly mediaType: string;
  readonly content: string;
  readonly sizeBytes?: number;
}

export interface QuarantineFileRecord {
  readonly objectKey: string;
  readonly contributionId: Id;
  readonly fileName: string;
  readonly mediaType: string;
  readonly scanStatus: "PENDING" | "CLEAN" | "REJECTED" | "UNAVAILABLE";
  readonly publiclyAccessible: false;
  cleanedUp: boolean;
}

export interface FormalCaseRecord {
  readonly caseId: Id;
  readonly tenantId: Id;
  readonly instanceId: Id;
  readonly slug: string;
  readonly pinnedTemplateId: Id;
  readonly pinnedTemplateVersion: string;
  readonly applicantId: Id;
  version: number;
  status: "DRAFT" | "AWAITING_CONFIRMATION" | "SUBMITTED" | "NEEDS_INFO" | "ACCEPTED" | "WITHDRAWN";
  fields: Record<string, unknown>;
  attachments: Record<string, { attachmentId: Id; fileName: string; documentNo?: string }>;
  correction?: { keys: string[]; reason: string };
  pendingConfirmationId?: Id;
  receipts: { receiptId: Id; version: number; submittedAt: string }[];
}

const FORBIDDEN_OUTBOUND_PATTERNS = [
  "tenantId",
  "tenantSecret",
  "applicantId",
  "caseId",
  "receiptId",
  "sessionCookie",
  "accessToken",
  "csrfToken",
  "adminUrl",
  "internalWebhookUrl",
  "attachments",
  "answers",
  "submittedValues",
];

const PRIVATE_IP_OR_LOCAL_HOST =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?|.*\.internal$|.*\.local$)/i;

const PII_CONTENT_PATTERN =
  /(ssn\s*:\s*\d{3}-\d{2}-\d{4}|passport\s*:\s*[A-Z0-9]{6,}|id_card\s*:\s*\d{15,18}|bank_account\s*:\s*\d{10,}|real_applicant_pii)/i;

const EXECUTABLE_OR_MACRO_PATTERN =
  /(<script\b|eval\(|new Function|MZ-EXECUTABLE|VBA_MACRO|application\/x-msdownload)/i;

export function makeDefaultOnboardingDefinition(versionNote = "v1"): FormDefinitionSpec {
  return {
    schemaVersion: "1.0.0",
    slug: "onboarding",
    title: {
      "zh-CN": `新员工入职 (${versionNote})`,
      en: `Employee Onboarding (${versionNote})`,
      ja: `入社手続き (${versionNote})`,
      es: `Incorporación de personal (${versionNote})`,
    },
    jurisdiction: "GLOBAL",
    category: "hr",
    applicableYear: 2026,
    sourceLocale: "zh-CN",
    supportedLocales: ["zh-CN", "en", "ja", "es"],
    defaultLocale: "zh-CN",
    sections: [
      {
        sectionId: "basic",
        title: { "zh-CN": "基本信息与设备", en: "Basics & Equipment", ja: "基本情報", es: "Información básica" },
        fieldKeys: ["employeeName", "startDate", "workMode", "pickupMethod", "shippingAddress"],
      },
    ],
    fields: [
      {
        key: "employeeName",
        type: "personName",
        label: { "zh-CN": "员工姓名", en: "Employee Name", ja: "氏名", es: "Nombre" },
        required: true,
      },
      {
        key: "startDate",
        type: "date",
        label: { "zh-CN": "入职日期", en: "Start Date", ja: "入社日", es: "Fecha de inicio" },
        required: true,
      },
      {
        key: "workMode",
        type: "select",
        label: { "zh-CN": "办公方式", en: "Work Mode", ja: "勤務形態", es: "Modalidad" },
        required: true,
        options: [
          { value: "onsite", label: { "zh-CN": "现场办公", en: "On-site", ja: "出社", es: "Presencial" } },
          { value: "remote", label: { "zh-CN": "远程办公", en: "Remote", ja: "リモート", es: "Remoto" } },
        ],
      },
      {
        key: "pickupMethod",
        type: "select",
        label: { "zh-CN": "设备领取方式", en: "Equipment Pickup", ja: "機器受取", es: "Entrega de equipo" },
        required: true,
        options: [
          { value: "mail", label: { "zh-CN": "邮寄到家", en: "Mail Delivery", ja: "郵送", es: "Envío postal" } },
          { value: "onsite", label: { "zh-CN": "现场领取", en: "On-site Pickup", ja: "現地受取", es: "Recogida presencial" } },
        ],
      },
      {
        key: "shippingAddress",
        type: "address",
        label: { "zh-CN": "收货地址", en: "Shipping Address", ja: "配送先住所", es: "Dirección de envío" },
        required: true,
      },
    ],
    visibilityRules: [
      {
        ruleId: "vis-shipping-mail-only",
        targetPath: "shippingAddress",
        condition: { op: "equals", fieldPath: "pickupMethod", value: "mail" },
      },
    ],
    requirementRules: [],
    validationRules: [],
    attachmentRequirements: [],
  };
}

/**
 * Isolated CatalogService test double (mirrors G00-A OpenAPI v1 contracts).
 */
export class CatalogServiceInstance {
  readonly origin = "https://catalog.example.test";
  readonly index: ScalableSyntheticCatalogIndex;
  readonly simulation = new DeterministicSimulationRunner();
  readonly templateDefinitions = new Map<string, Map<string, FormDefinitionSpec>>();
  readonly contributions = new Map<Id, TemplateContribution>();
  readonly revocations = new Map<Id, RevocationTombstone>();
  readonly quarantineFiles = new Map<Id, QuarantineFileRecord>();
  readonly outbox = new Map<string, NotificationEventRecord>();
  readonly deadLetterQueue: NotificationEventRecord[] = [];
  readonly cache = new Map<string, string>();
  readonly auditLog: { at: string; actorId: Id; action: string; targetId: Id; detail: string }[] = [];

  private readonly idem = new Map<string, { fp: string; value: unknown }>();
  private readonly signingKeys = new Map<string, SigningKeyPair>();
  private activeKeyId = "";
  private catalogVersionNum = 1;
  private seq = 0;
  scannerAvailable = true;
  mailConfigured = false;
  simulateMailFailure = false;

  private constructor(syntheticCount: number) {
    this.index = new ScalableSyntheticCatalogIndex(syntheticCount);
  }

  static async create(options: { syntheticCount?: number } = {}): Promise<CatalogServiceInstance> {
    const svc = new CatalogServiceInstance(options.syntheticCount ?? 20_000);
    const key1 = await generateTestSigningKey("key-2026-01", true);
    svc.signingKeys.set(key1.keyId, key1);
    svc.activeKeyId = key1.keyId;

    // Register self-authored evidenced blank onboarding template v1.0.0
    svc.registerTemplateDefinition("onboarding", "1.0.0", makeDefaultOnboardingDefinition("v1"));
    svc.cache.set("onboarding@1.0.0", "cached");
    return svc;
  }

  getActiveSigningKey(): SigningKeyPair {
    const key = this.signingKeys.get(this.activeKeyId);
    if (!key) throw new Error("No active signing key");
    return key;
  }

  getTrustedPublicKeys(): Map<string, CryptoKey> {
    const out = new Map<string, CryptoKey>();
    for (const [id, kp] of this.signingKeys) {
      if (kp.trusted) out.set(id, kp.publicKey);
    }
    return out;
  }

  async rotateSigningKey(newKeyId: string): Promise<SigningKeyPair> {
    const next = await generateTestSigningKey(newKeyId, true);
    this.signingKeys.set(newKeyId, next);
    this.activeKeyId = newKeyId;
    return next;
  }

  registerTemplateDefinition(templateId: Id, version: string, def: FormDefinitionSpec): void {
    let versions = this.templateDefinitions.get(templateId);
    if (!versions) {
      versions = new Map();
      this.templateDefinitions.set(templateId, versions);
    }
    versions.set(version, structuredClone(def));
    this.cache.set(`${templateId}@${version}`, "cached");
  }

  upgradeTemplateVersion(templateId: Id, newVersion: string, newDef: FormDefinitionSpec): void {
    this.registerTemplateDefinition(templateId, newVersion, newDef);
    const existing = this.index.getItemById(templateId);
    if (existing) {
      this.index.addPublishedItem({
        ...existing,
        version: newVersion,
        updatedAt: new Date().toISOString(),
      });
    }
    this.catalogVersionNum += 1;
  }

  searchCatalog(
    query: CatalogSearchQuery & { includeHistorical?: boolean; ifNoneMatch?: string } = {},
  ): CatalogSearchResponse & { notModified?: boolean; scannedCount: number } {
    return this.index.search(query);
  }

  getCatalogItem(id: Id): CatalogResourceItem {
    if (this.revocations.has(id)) {
      throw new AppError("RESOURCE_REVOKED", "Catalog resource has been revoked.");
    }
    const item = this.index.getItemById(id);
    if (!item) {
      throw new AppError("NOT_FOUND", `Catalog resource not found: ${id}`);
    }
    return item;
  }

  async downloadTemplate(id: Id, version: string): Promise<CatalogDownloadResponse> {
    if (this.revocations.has(id)) {
      throw new AppError("RESOURCE_REVOKED", "Template version has been revoked and cannot be downloaded.");
    }
    const item = this.index.getItemById(id);
    if (!item) {
      throw new AppError("NOT_FOUND", `Catalog item not found: ${id}`);
    }
    if (!item.license.redistributeOriginalAllowed && !item.license.templateReuseAllowed) {
      throw new AppError(
        "LICENSE_RESTRICTED",
        `Resource ${id} is index-only/practice-only; visit official source ${item.sourceUrl ?? item.sourceOrigin}.`,
      );
    }
    const def = this.templateDefinitions.get(id)?.get(version);
    if (!def) {
      throw new AppError("NOT_FOUND", `Template ${id}@${version} not found.`);
    }
    const digest = await sha256Digest(JSON.stringify(def));
    return {
      id,
      version,
      license: { ...item.license, officialIntakeAuthorized: false },
      allowedActions: [...item.allowedActions],
      definition: structuredClone(def),
      contentDigest: digest,
    };
  }

  async buildSignedPackage(options: {
    packageKind: PackageKind;
    country?: string;
    category?: string;
    lang?: string;
    templateId?: Id;
    cursor?: string;
    previousVersion?: string | null;
    minimumClientVersion?: string;
    signingKeyOverride?: SigningKeyPair;
  }): Promise<SignedDistributionPackage> {
    if (options.cursor === "expired") {
      throw new AppError("CURSOR_EXPIRED", "Sync cursor expired; re-fetch full snapshot.");
    }

    const entries: { item: CatalogResourceItem; definition: FormDefinitionSpec }[] = [];
    const candidates = this.index.search({
      country: options.country,
      category: options.category,
      lang: options.lang,
      downloadable: true,
      limit: 50,
    }).items;

    for (const item of candidates) {
      if (options.templateId && item.id !== options.templateId) continue;
      if (this.revocations.has(item.id)) continue;
      if (!item.license.templateReuseAllowed && !item.license.redistributeOriginalAllowed) continue;
      const def =
        this.templateDefinitions.get(item.id)?.get(item.version) ??
        makeDefaultOnboardingDefinition(item.version);
      entries.push({ item, definition: def });
    }

    const payloadObj = {
      packageKind: options.packageKind,
      catalogVersion: String(this.catalogVersionNum),
      entries,
      revokedItems: Array.from(this.revocations.values()),
    };
    const payloadJson = JSON.stringify(payloadObj);
    const payloadBytes = new TextEncoder().encode(payloadJson);
    const contentDigest = await sha256Digest(payloadBytes);
    const key = options.signingKeyOverride ?? this.getActiveSigningKey();
    const now = new Date();
    const expires = new Date(now.getTime() + 86_400_000);

    const unsignedManifest: Omit<DistributionManifest, "signature"> = {
      formatVersion: "a2aform.package.v1",
      packageId: `pkg_${options.packageKind}_v${this.catalogVersionNum}`,
      packageKind: options.packageKind,
      packageVersion: `${this.catalogVersionNum}.0.0`,
      catalogVersion: String(this.catalogVersionNum),
      schemaVersion: "1.0.0",
      minimumClientVersion: options.minimumClientVersion ?? "0.1.0",
      previousVersion: options.previousVersion ?? null,
      templateCount: entries.length,
      generatedAt: now.toISOString(),
      expiresAt: expires.toISOString(),
      publisher: "a2aform-catalog",
      source: this.origin,
      licenses: Array.from(new Set(entries.map((e) => e.item.license.spdxId ?? "Apache-2.0"))),
      contentDigest,
      contentLength: payloadBytes.byteLength,
      keyId: key.keyId,
      revokedItems: Array.from(this.revocations.values()),
      nextCursor: `cur_v${this.catalogVersionNum}`,
    };
    const manifest = await signDistributionManifest(unsignedManifest, key);
    return { manifest, payloadJson, payloadBytes };
  }

  private withIdem<T>(scope: string, key: string, payload: unknown, fn: () => T): T {
    if (!key || key.length < 8) {
      throw new AppError("BAD_REQUEST", "Valid Idempotency-Key header is required.");
    }
    const k = `${scope}:${key}`;
    const fp = JSON.stringify(payload);
    const hit = this.idem.get(k);
    if (hit) {
      if (hit.fp !== fp) {
        throw new AppError("IDEMPOTENCY_CONFLICT", "Idempotency-Key reused with different payload.");
      }
      return structuredClone(hit.value as T);
    }
    const val = fn();
    this.idem.set(k, { fp, value: structuredClone(val) });
    return val;
  }

  private validateSourceUrl(urlStr: string): void {
    let parsed: URL;
    try {
      parsed = new URL(urlStr);
    } catch {
      throw new AppError("UNSAFE_OUTBOUND_CONTENT", "Malformed sourceUrl.");
    }
    if (parsed.protocol !== "https:") {
      throw new AppError("UNSAFE_OUTBOUND_CONTENT", "Only HTTPS source URLs are accepted.");
    }
    if (PRIVATE_IP_OR_LOCAL_HOST.test(parsed.hostname)) {
      throw new AppError("UNSAFE_OUTBOUND_CONTENT", `Internal or loopback host blocked: ${parsed.hostname}`);
    }
  }

  submitContribution(
    actor: SyntheticActor,
    body: CreateContributionRequest,
    idempotencyKey: string,
    attachedFile?: QuarantineFileInput,
  ): CreateContributionReceipt {
    if (!actor.authenticated || actor.principalId === "anonymous") {
      throw new AppError("UNAUTHORIZED", "Authentication required for contributions.");
    }
    if (!hasPermission(actor, "contribution.create")) {
      throw new AppError("FORBIDDEN", "Actor lacks contribution.create permission.");
    }
    if (actor.channel === "MCP" || actor.channel === "A2A") {
      throw new AppError("FORBIDDEN", "AI agents cannot submit public contributions without explicit user confirmation.");
    }
    if (body.confirmedOutbound !== true) {
      throw new AppError("VALIDATION_ERROR", "Explicit confirmedOutbound=true is required.");
    }
    if (!body.license || !body.license.reusePolicy) {
      throw new AppError("VALIDATION_ERROR", "Explicit license declaration is required.");
    }
    if (body.kind === "blank_template" && !body.license.templateReuseAllowed) {
      throw new AppError("LICENSE_RESTRICTED", "Template contribution requires templateReuseAllowed=true.");
    }
    if (body.sourceUrl) {
      this.validateSourceUrl(body.sourceUrl);
    }

    // Reject forbidden private/tenant/credential keys anywhere in payload
    const serialized = JSON.stringify(body);
    for (const forbidden of FORBIDDEN_OUTBOUND_PATTERNS) {
      if (serialized.includes(`"${forbidden}"`)) {
        throw new AppError("UNSAFE_OUTBOUND_CONTENT", `Forbidden private field detected: ${forbidden}`);
      }
    }
    if (PII_CONTENT_PATTERN.test(serialized) || EXECUTABLE_OR_MACRO_PATTERN.test(serialized)) {
      throw new AppError("UNSAFE_OUTBOUND_CONTENT", "Contribution payload contains prohibited PII or executable content.");
    }

    return this.withIdem(`contrib:${actor.principalId}`, idempotencyKey, { body, attachedFile }, () => {
      const now = new Date().toISOString();
      const contributionId: Id = `ctb_${++this.seq}`;
      let scanStatus: TemplateContribution["scanStatus"] = "CLEAN";
      let quarantineObjectKey: string | undefined;

      if (attachedFile) {
        quarantineObjectKey = `quarantine/${contributionId}/${attachedFile.fileName}`;
        if (!this.scannerAvailable) {
          scanStatus = "UNAVAILABLE";
        } else if (
          EXECUTABLE_OR_MACRO_PATTERN.test(attachedFile.content) ||
          EXECUTABLE_OR_MACRO_PATTERN.test(attachedFile.mediaType) ||
          PII_CONTENT_PATTERN.test(attachedFile.content)
        ) {
          scanStatus = "REJECTED";
        } else {
          scanStatus = "CLEAN";
        }
        this.quarantineFiles.set(contributionId, {
          objectKey: quarantineObjectKey,
          contributionId,
          fileName: attachedFile.fileName,
          mediaType: attachedFile.mediaType,
          scanStatus,
          publiclyAccessible: false,
          cleanedUp: false,
        });
      }

      const record: TemplateContribution = {
        contributionId,
        boundaryKind: "community_contribution",
        contributorId: actor.principalId,
        revision: 1,
        kind: body.kind,
        status: scanStatus === "REJECTED" ? "REJECTED" : "SUBMITTED",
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
        blankDefinition: body.blankDefinition ? structuredClone(body.blankDefinition) : undefined,
        quarantineObjectKey,
        scanStatus,
        createdAt: now,
        updatedAt: now,
      };
      this.contributions.set(contributionId, record);
      this.auditLog.push({
        at: now,
        actorId: actor.principalId,
        action: "CONTRIBUTION_SUBMITTED",
        targetId: contributionId,
        detail: `rev=1 status=${record.status} scan=${scanStatus}`,
      });

      return {
        contributionId,
        revision: record.revision,
        status: record.status,
        statusUrl: `/api/v1/contributions/${contributionId}`,
        submittedAt: now,
      };
    });
  }

  getContribution(actor: SyntheticActor, contributionId: Id): TemplateContribution {
    const rec = this.contributions.get(contributionId);
    if (!rec) throw new AppError("NOT_FOUND", "Contribution not found.");
    const isOwner = rec.contributorId === actor.principalId;
    const isReviewer = hasPermission(actor, "contribution.review");
    if (!isOwner && !isReviewer) {
      throw new AppError("NOT_FOUND", "Contribution not found.");
    }
    return structuredClone(rec);
  }

  createContributionRevision(
    actor: SyntheticActor,
    contributionId: Id,
    body: CreateContributionRevisionRequest,
    idempotencyKey: string,
  ): TemplateContribution {
    return this.withIdem(`rev:${actor.principalId}:${contributionId}`, idempotencyKey, body, () => {
      const rec = this.contributions.get(contributionId);
      if (!rec || rec.contributorId !== actor.principalId) {
        throw new AppError("NOT_FOUND", "Contribution not found.");
      }
      if (rec.revision !== body.expectedRevision) {
        throw new AppError("REVISION_CONFLICT", "Expected revision does not match current contribution revision.");
      }
      if (rec.status !== "CHANGES_REQUESTED" && rec.status !== "DRAFT") {
        throw new AppError("INVALID_STATE", `Cannot revise contribution in status ${rec.status}.`);
      }
      if (body.sourceUrl) this.validateSourceUrl(body.sourceUrl);
      rec.revision += 1;
      rec.status = "SUBMITTED";
      if (body.title !== undefined) rec.title = body.title;
      if (body.purpose !== undefined) rec.purpose = body.purpose;
      if (body.sourceUrl !== undefined) rec.sourceUrl = body.sourceUrl;
      if (body.blankDefinition !== undefined) rec.blankDefinition = structuredClone(body.blankDefinition);
      rec.updatedAt = new Date().toISOString();
      return structuredClone(rec);
    });
  }

  withdrawContribution(
    actor: SyntheticActor,
    contributionId: Id,
    body: WithdrawContributionRequest,
    idempotencyKey: string,
  ): TemplateContribution {
    return this.withIdem(`wd:${actor.principalId}:${contributionId}`, idempotencyKey, body, () => {
      const rec = this.contributions.get(contributionId);
      if (!rec || rec.contributorId !== actor.principalId) {
        throw new AppError("NOT_FOUND", "Contribution not found.");
      }
      if (rec.revision !== body.expectedRevision) {
        throw new AppError("REVISION_CONFLICT", "Revision conflict on withdraw.");
      }
      rec.status = "WITHDRAWN";
      rec.revision += 1;
      rec.updatedAt = new Date().toISOString();
      const q = this.quarantineFiles.get(contributionId);
      if (q) q.cleanedUp = true;
      return structuredClone(rec);
    });
  }

  decideReview(
    reviewer: SyntheticActor,
    contributionId: Id,
    body: ReviewDecisionRequest,
    idempotencyKey: string,
  ): ReviewDecisionResult {
    if (!reviewer.authenticated || !hasPermission(reviewer, "contribution.review")) {
      throw new AppError("FORBIDDEN", "Actor lacks contribution.review permission.");
    }
    return this.withIdem(`review:${reviewer.principalId}:${contributionId}`, idempotencyKey, body, () => {
      const rec = this.contributions.get(contributionId);
      if (!rec) throw new AppError("NOT_FOUND", "Contribution not found.");
      if (rec.contributorId === reviewer.principalId) {
        throw new AppError("SELF_REVIEW_FORBIDDEN", "Contributors cannot review their own contribution.");
      }
      if (rec.revision !== body.reviewedRevision) {
        throw new AppError("REVISION_CONFLICT", "Review targets a stale revision.");
      }
      if (body.decision === "APPROVE") {
        if (rec.status === "WITHDRAWN" || rec.status === "REJECTED") {
          throw new AppError("INVALID_STATE", `Cannot approve contribution in status ${rec.status}.`);
        }
        if (rec.scanStatus === "UNAVAILABLE") {
          throw new AppError("SCANNER_UNAVAILABLE", "Cannot approve while file security scanner is unavailable.");
        }
        if (rec.scanStatus === "REJECTED") {
          throw new AppError("UNSAFE_OUTBOUND_CONTENT", "Cannot approve file that failed safety scan.");
        }
      }

      const now = new Date().toISOString();
      if (body.decision === "APPROVE") {
        rec.status = "PUBLISHED";
        const catalogId = rec.publishedCatalogId ?? `tpl_${contributionId}`;
        const pubVersion = `${rec.revision}.0.0`;
        rec.publishedCatalogId = catalogId;
        rec.publishedVersion = pubVersion;
        const def = rec.blankDefinition ?? makeDefaultOnboardingDefinition(pubVersion);
        this.registerTemplateDefinition(catalogId, pubVersion, def);
        this.index.addPublishedItem({
          id: catalogId,
          title: rec.title,
          code: `COM-${contributionId.toUpperCase()}`,
          country: rec.jurisdiction,
          category: rec.category,
          kind: "template",
          lang: rec.language,
          applicableYear: rec.applicableYear ?? 2026,
          publisher: rec.attribution ?? "Community Contributor",
          sourceUrl: rec.sourceUrl,
          sourceOrigin: "community",
          version: pubVersion,
          reviewStatus: "verified",
          officialAffiliation: false,
          license: { ...rec.license, officialIntakeAuthorized: false },
          allowedActions: ["download_blank", "clone_local", "simulate", "ai_assist"],
          checkedAt: now,
          updatedAt: now,
        });
        this.catalogVersionNum += 1;
        const q = this.quarantineFiles.get(contributionId);
        if (q) q.cleanedUp = true;

        this.enqueueNotification({
          eventId: `evt_pub_${contributionId}_r${rec.revision}`,
          kind: "CONTRIBUTION_PUBLISHED",
          recipientId: rec.contributorId,
          resourceId: catalogId,
        });
      } else if (body.decision === "REQUEST_CHANGES") {
        rec.status = "CHANGES_REQUESTED";
        rec.latestFeedback = body.reason;
        this.enqueueNotification({
          eventId: `evt_chg_${contributionId}_r${rec.revision}`,
          kind: "CONTRIBUTION_CHANGES_REQUESTED",
          recipientId: rec.contributorId,
          resourceId: contributionId,
        });
      } else if (body.decision === "REJECT") {
        rec.status = "REJECTED";
        rec.latestFeedback = body.reason;
        const q = this.quarantineFiles.get(contributionId);
        if (q) q.cleanedUp = true;
      } else if (body.decision === "DELIST" || body.decision === "SUSPEND") {
        rec.status = "DELISTED";
        rec.latestFeedback = body.reason;
        if (rec.publishedCatalogId) {
          this.revokePublishedResource(rec.publishedCatalogId, rec.publishedVersion, body.reason, true);
        }
      }

      rec.updatedAt = now;
      this.auditLog.push({
        at: now,
        actorId: reviewer.principalId,
        action: `REVIEW_${body.decision}`,
        targetId: contributionId,
        detail: `rev=${body.reviewedRevision} reason=${body.reason}`,
      });

      return {
        reviewId: `rev_${++this.seq}`,
        contributionId,
        reviewedRevision: body.reviewedRevision,
        status: rec.status,
        publishedCatalogId: rec.publishedCatalogId,
        publishedVersion: rec.publishedVersion,
        decidedAt: now,
      };
    });
  }

  revokePublishedResource(
    resourceId: Id,
    version: string | undefined,
    reason: string,
    freezeNewIntake = true,
  ): RevocationTombstone {
    const tombstone: RevocationTombstone = {
      resourceId,
      version,
      reason,
      revokedAt: new Date().toISOString(),
      freezeNewIntake,
    };
    this.revocations.set(resourceId, tombstone);
    this.index.revokeItem(resourceId);
    // Purge cache entries for this resource (EX-14)
    for (const cacheKey of Array.from(this.cache.keys())) {
      if (cacheKey.startsWith(`${resourceId}@`) || cacheKey === resourceId) {
        this.cache.delete(cacheKey);
      }
    }
    this.catalogVersionNum += 1;
    this.enqueueNotification({
      eventId: `evt_delist_${resourceId}_${this.catalogVersionNum}`,
      kind: "TEMPLATE_DELISTED",
      recipientId: "catalog_subscribers",
      resourceId,
    });
    return tombstone;
  }

  enqueueNotification(input: {
    eventId: string;
    kind: NotificationEventRecord["kind"];
    recipientId: Id;
    resourceId: Id;
  }): NotificationEventRecord {
    const existing = this.outbox.get(input.eventId);
    if (existing) {
      return existing; // Idempotent dedup by eventId (EX-13)
    }
    const rec: NotificationEventRecord = {
      eventId: input.eventId,
      kind: input.kind,
      recipientId: input.recipientId,
      resourceId: input.resourceId,
      status: "PENDING",
      attempts: 0,
      inAppVisible: true,
      mailDispatchedCount: 0,
    };
    this.outbox.set(input.eventId, rec);
    return rec;
  }

  consumeNotificationEvent(eventId: string, maxAttempts = 3): {
    outcome: "DELIVERED" | "ALREADY_DONE" | "RETRY" | "DEAD_LETTERED" | "IN_APP_ONLY";
    record: NotificationEventRecord;
  } {
    const rec = this.outbox.get(eventId);
    if (!rec) throw new AppError("NOT_FOUND", `Outbox event not found: ${eventId}`);
    if (rec.status === "SENT") {
      return { outcome: "ALREADY_DONE", record: rec };
    }
    rec.attempts += 1;
    if (!this.mailConfigured) {
      rec.status = "SENT";
      rec.inAppVisible = true;
      return { outcome: "IN_APP_ONLY", record: rec };
    }
    if (this.simulateMailFailure) {
      rec.lastError = "MAIL_PROVIDER_REJECTED";
      if (rec.attempts >= maxAttempts) {
        rec.status = "DEAD";
        if (!this.deadLetterQueue.some((d) => d.eventId === rec.eventId)) {
          this.deadLetterQueue.push(rec);
        }
        return { outcome: "DEAD_LETTERED", record: rec };
      }
      return { outcome: "RETRY", record: rec };
    }
    rec.status = "SENT";
    rec.mailDispatchedCount += 1;
    return { outcome: "DELIVERED", record: rec };
  }
}

/**
 * Isolated Self-Hosted A2A Form instance (SelfHostedA or SelfHostedB).
 */
export class SelfHostedInstance {
  readonly name: string;
  readonly origin: string;
  readonly tenantId: Id;
  readonly clientVersion: string;
  readonly maxPackageBytes: number;
  readonly simulation = new DeterministicSimulationRunner();

  networkEnabled = true;
  lastSyncedAt: string | null = null;
  lastSyncCursor: string | null = null;
  lastCatalogVersion: string | null = null;
  lastSyncEtag: string | null = null;

  readonly trustedPublicKeys = new Map<string, CryptoKey>();
  readonly installedTemplates = new Map<Id, { item: CatalogResourceItem; version: TemplateVersion }>();
  readonly localForks = new Map<Id, { template: FormTemplate; definition: FormDefinitionSpec; meta: LocalForkMetadata }>();
  readonly privateTemplates = new Map<Id, { template: FormTemplate; definition: FormDefinitionSpec; ownerId: Id; visibility: "private" | "organization" }>();
  readonly publishedInstances = new Map<Id, { spec: FormInstanceSpec; definition: FormDefinitionSpec }>();
  readonly cases = new Map<Id, FormalCaseRecord>();
  readonly revokedUpstream = new Map<Id, RevocationTombstone>();
  readonly grants = new Map<Id, AgentDelegationGrant>();
  readonly outboundRequests: OutboundHttpLogEntry[] = [];
  readonly notificationQueue: { eventId: string; caseId: Id; kind: string }[] = [];
  readonly uploads = new Map<Id, { caseId: Id; fileName: string }>();

  private seq = 0;

  constructor(params: {
    name: string;
    origin: string;
    tenantId: Id;
    clientVersion?: string;
    maxPackageBytes?: number;
  }) {
    this.name = params.name;
    this.origin = params.origin;
    this.tenantId = params.tenantId;
    this.clientVersion = params.clientVersion ?? "1.0.0";
    this.maxPackageBytes = params.maxPackageBytes ?? 5 * 1024 * 1024;
  }

  getSideEffectCounters(): SideEffectCounters {
    let receipts = 0;
    for (const c of this.cases.values()) receipts += c.receipts.length;
    return {
      formalCases: this.cases.size,
      formalReceipts: receipts,
      realUploads: this.uploads.size,
      notificationQueue: this.notificationQueue.length,
    };
  }

  trustCatalogKeys(keys: ReadonlyMap<string, CryptoKey>): void {
    for (const [id, key] of keys) {
      this.trustedPublicKeys.set(id, key);
    }
  }

  private recordOutbound(targetOrigin: string, method: string, path: string, bodyKeys: string[], carriedCredentials: boolean): void {
    if (!this.networkEnabled) {
      throw new AppError("SERVICE_UNAVAILABLE", `${this.name} is offline; outbound network access is disabled.`);
    }
    this.outboundRequests.push({
      timestamp: new Date().toISOString(),
      fromInstance: this.name,
      targetOrigin,
      method,
      path,
      sentBodyKeys: bodyKeys,
      carriedCredentials,
    });
  }

  isSyncStale(nowMs = Date.now(), maxAgeMs = 7 * 86_400_000): boolean {
    if (!this.lastSyncedAt) return true;
    return nowMs - Date.parse(this.lastSyncedAt) > maxAgeMs;
  }

  async downloadSingleTemplateAnonymously(
    catalog: CatalogServiceInstance,
    templateId: Id,
    version: string,
  ): Promise<CatalogDownloadResponse> {
    this.recordOutbound(catalog.origin, "GET", `/api/v1/catalog/${templateId}/versions/${version}/download`, [], false);
    const dl = await catalog.downloadTemplate(templateId, version);
    const item = catalog.getCatalogItem(templateId);
    if (dl.definition) {
      this.installedTemplates.set(templateId, {
        item,
        version: {
          templateId,
          version: dl.version,
          versionNumber: 1,
          boundaryKind: "immutable_template_version",
          immutableDigest: dl.contentDigest,
          definition: structuredClone(dl.definition),
          license: { ...dl.license, officialIntakeAuthorized: false },
          capabilities: {
            canViewSource: Boolean(item.sourceUrl),
            canDownloadBlank: true,
            canCloneLocal: true,
            canSimulate: true,
            canAiAssist: true,
            canOfficialIntake: false,
            web: true,
            mcp: true,
            a2a: true,
          },
          publishedAt: item.updatedAt,
        },
      });
    }
    this.lastSyncedAt = new Date().toISOString();
    return dl;
  }

  /**
   * Verifies signature, digest, version compatibility, size limit, previousVersion chain,
   * and prohibited payload content before atomically swapping into local installedTemplates (EX-05, EX-06).
   * Can run completely offline (`networkEnabled = false`) for offline bundle import (EX-04).
   */
  async importSignedPackageAtomically(pkg: SignedDistributionPackage): Promise<{
    installedCount: number;
    revokedApplied: number;
  }> {
    const { manifest, payloadBytes, payloadJson } = pkg;
    // 1. Format & size limits
    if (manifest.formatVersion !== "a2aform.package.v1") {
      throw new AppError("INCOMPATIBLE_PACKAGE_VERSION", `Unsupported format: ${manifest.formatVersion}`);
    }
    if (payloadBytes.byteLength > this.maxPackageBytes || manifest.contentLength > this.maxPackageBytes) {
      throw new AppError("PAYLOAD_TOO_LARGE", "Package exceeds client maximum size limit.");
    }
    if (payloadBytes.byteLength !== manifest.contentLength) {
      throw new AppError("DIGEST_MISMATCH", "Package byte length does not match manifest contentLength.");
    }
    // 2. Client semver compatibility
    if (compareSemver(this.clientVersion, manifest.minimumClientVersion) < 0) {
      throw new AppError(
        "INCOMPATIBLE_PACKAGE_VERSION",
        `Client ${this.clientVersion} < minimumClientVersion ${manifest.minimumClientVersion}`,
      );
    }
    // 3. Delta chain check
    if (manifest.packageKind === "delta_pack") {
      if (!this.lastCatalogVersion || manifest.previousVersion !== this.lastCatalogVersion) {
        throw new AppError("REVISION_CONFLICT", "Delta pack previousVersion does not match installed catalog version.");
      }
    }
    // 4. Cryptographic signature check against trusted roots
    const sigResult = await verifyDistributionManifestSignature(manifest, this.trustedPublicKeys);
    if (!sigResult.valid) {
      throw new AppError("SIGNATURE_INVALID", sigResult.reason ?? "Invalid package signature.");
    }
    // 5. Digest verification
    const actualDigest = await sha256Digest(payloadBytes);
    if (actualDigest !== manifest.contentDigest) {
      throw new AppError("DIGEST_MISMATCH", "Package content SHA-256 mismatch.");
    }
    // 6. Prohibited payload contents (credentials, tenant config, executable scripts, applicant answers)
    for (const forbidden of FORBIDDEN_OUTBOUND_PATTERNS) {
      if (payloadJson.includes(`"${forbidden}"`)) {
        throw new AppError("UNSAFE_OUTBOUND_CONTENT", `Package contains forbidden field: ${forbidden}`);
      }
    }
    if (EXECUTABLE_OR_MACRO_PATTERN.test(payloadJson)) {
      throw new AppError("UNSAFE_OUTBOUND_CONTENT", "Package contains executable script or macro.");
    }

    // 7. Stage into temporary map, then swap atomically
    const parsed = JSON.parse(payloadJson) as {
      entries: { item: CatalogResourceItem; definition: FormDefinitionSpec }[];
      revokedItems: RevocationTombstone[];
    };
    const staged = new Map(this.installedTemplates);
    for (const entry of parsed.entries) {
      if (!entry.item.license.templateReuseAllowed && !entry.item.license.redistributeOriginalAllowed) {
        throw new AppError("LICENSE_RESTRICTED", `Unlicensed entry ${entry.item.id} cannot be packaged.`);
      }
      staged.set(entry.item.id, {
        item: structuredClone(entry.item),
        version: {
          templateId: entry.item.id,
          version: entry.item.version,
          versionNumber: 1,
          boundaryKind: "immutable_template_version",
          immutableDigest: actualDigest,
          definition: structuredClone(entry.definition),
          license: { ...entry.item.license, officialIntakeAuthorized: false },
          capabilities: {
            canViewSource: Boolean(entry.item.sourceUrl),
            canDownloadBlank: true,
            canCloneLocal: true,
            canSimulate: true,
            canAiAssist: true,
            canOfficialIntake: false,
            web: true,
            mcp: true,
            a2a: true,
          },
          publishedAt: entry.item.updatedAt,
        },
      });
    }

    // Apply revocations (block new downloads/clones, freeze new intake if flagged, keep historical forks & receipts!)
    const allRevocations = [...manifest.revokedItems, ...(parsed.revokedItems ?? [])];
    for (const rev of allRevocations) {
      this.revokedUpstream.set(rev.resourceId, rev);
      staged.delete(rev.resourceId);
      if (rev.freezeNewIntake) {
        for (const inst of this.publishedInstances.values()) {
          if (inst.spec.pinnedTemplateId === rev.resourceId) {
            inst.spec.status = "PAUSED";
          }
        }
      }
    }

    // Atomic commit
    this.installedTemplates.clear();
    for (const [k, v] of staged) this.installedTemplates.set(k, v);
    this.lastCatalogVersion = manifest.catalogVersion;
    this.lastSyncCursor = manifest.nextCursor ?? null;
    this.lastSyncedAt = new Date().toISOString();

    return {
      installedCount: parsed.entries.length,
      revokedApplied: allRevocations.length,
    };
  }

  /**
   * Simulates chunked download with optional mid-stream interruption & resume on verified chunks (EX-05).
   */
  async syncWithChunkedResume(
    catalog: CatalogServiceInstance,
    options: {
      packageKind?: PackageKind;
      chunkSizeBytes?: number;
      interruptAfterChunks?: number;
      cursor?: string;
    } = {},
  ): Promise<{ resumedChunks: number; totalChunks: number; installedCount: number; recoveredFromExpiredCursor: boolean }> {
    const kind = options.packageKind ?? "full_catalog";
    const chunkSize = options.chunkSizeBytes ?? 512;
    let recoveredFromExpiredCursor = false;
    let pkg: SignedDistributionPackage;

    this.recordOutbound(catalog.origin, "GET", `/api/v1/catalog/manifest?kind=${kind}`, [], false);
    try {
      pkg = await catalog.buildSignedPackage({ packageKind: kind, cursor: options.cursor });
    } catch (err) {
      if (err instanceof AppError && err.code === "CURSOR_EXPIRED") {
        recoveredFromExpiredCursor = true;
        this.recordOutbound(catalog.origin, "GET", "/api/v1/catalog/manifest?kind=full_catalog", [], false);
        pkg = await catalog.buildSignedPackage({ packageKind: "full_catalog" });
      } else {
        throw err;
      }
    }

    const totalBytes = pkg.payloadBytes.byteLength;
    const totalChunks = Math.max(1, Math.ceil(totalBytes / chunkSize));
    const verifiedChunks: Uint8Array[] = [];
    let resumedChunks = 0;

    // First attempt (optionally interrupted mid-stream; installedTemplates MUST remain untouched)
    const interruptAt = options.interruptAfterChunks ?? 0;
    if (interruptAt > 0 && interruptAt < totalChunks) {
      for (let i = 0; i < interruptAt; i++) {
        verifiedChunks.push(pkg.payloadBytes.slice(i * chunkSize, (i + 1) * chunkSize));
      }
      // Resume from verifiedChunks.length without re-downloading verified chunks
      for (let i = interruptAt; i < totalChunks; i++) {
        verifiedChunks.push(pkg.payloadBytes.slice(i * chunkSize, (i + 1) * chunkSize));
        resumedChunks += 1;
      }
    } else {
      for (let i = 0; i < totalChunks; i++) {
        verifiedChunks.push(pkg.payloadBytes.slice(i * chunkSize, (i + 1) * chunkSize));
      }
    }

    const reassembled = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of verifiedChunks) {
      reassembled.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const result = await this.importSignedPackageAtomically({
      manifest: pkg.manifest,
      payloadBytes: reassembled,
      payloadJson: new TextDecoder().decode(reassembled),
    });
    return {
      resumedChunks,
      totalChunks,
      installedCount: result.installedCount,
      recoveredFromExpiredCursor,
    };
  }

  createPrivateTemplate(
    actor: SyntheticActor,
    definition: FormDefinitionSpec,
    visibility: "private" | "organization" = "private",
  ): FormTemplate {
    if (!actor.authenticated || !hasPermission(actor, "template.create")) {
      throw new AppError("FORBIDDEN", "Actor lacks template.create permission.");
    }
    const now = new Date().toISOString();
    const templateId: Id = `priv_${this.name}_${++this.seq}`;
    const tpl: FormTemplate = {
      templateId,
      boundaryKind: "reusable_template",
      ownerTenantId: this.tenantId,
      authorId: actor.principalId,
      visibility,
      lifecycleStatus: "DRAFT",
      license: {
        reusePolicy: "may_instantiate_after_review",
        indexAllowed: false,
        redistributeOriginalAllowed: false,
        templateReuseAllowed: false,
        derivativeAllowed: false,
        translationAllowed: true,
        officialIntakeAuthorized: false,
      },
      capabilities: {
        canViewSource: false,
        canDownloadBlank: false,
        canCloneLocal: false,
        canSimulate: true,
        canAiAssist: true,
        canOfficialIntake: false,
        web: true,
        mcp: false,
        a2a: false,
      },
      createdAt: now,
      updatedAt: now,
    };
    this.privateTemplates.set(templateId, {
      template: tpl,
      definition: structuredClone(definition),
      ownerId: actor.principalId,
      visibility,
    });
    return structuredClone(tpl);
  }

  searchLocalTemplates(actor: SyntheticActor): FormTemplate[] {
    const out: FormTemplate[] = [];
    for (const entry of this.privateTemplates.values()) {
      if (entry.visibility === "private" && entry.ownerId !== actor.principalId) continue;
      if (entry.visibility === "organization" && actor.tenantId !== this.tenantId) continue;
      out.push(structuredClone(entry.template));
    }
    return out;
  }

  cloneInstalledTemplateLocally(
    actor: SyntheticActor,
    upstreamTemplateId: Id,
    mutateDefinition?: (def: FormDefinitionSpec) => FormDefinitionSpec,
  ): { localTemplateId: Id; meta: LocalForkMetadata; definition: FormDefinitionSpec } {
    if (!actor.authenticated || !hasPermission(actor, "template.clone")) {
      throw new AppError("FORBIDDEN", "Actor lacks template.clone permission.");
    }
    if (this.revokedUpstream.has(upstreamTemplateId)) {
      throw new AppError("RESOURCE_REVOKED", "Upstream template is revoked; new clones are blocked.");
    }
    const installed = this.installedTemplates.get(upstreamTemplateId);
    if (!installed) {
      throw new AppError("NOT_FOUND", `Template ${upstreamTemplateId} is not installed locally.`);
    }
    const baseDef = structuredClone(installed.version.definition);
    const nextDef = mutateDefinition ? mutateDefinition(baseDef) : baseDef;
    const localTemplateId: Id = `fork_${this.name}_${++this.seq}`;
    const now = new Date().toISOString();
    const meta: LocalForkMetadata = {
      localTemplateId,
      upstreamTemplateId,
      upstreamVersion: installed.version.version,
      license: { ...installed.version.license, officialIntakeAuthorized: false },
      attribution: installed.version.license.attribution ?? installed.item.publisher,
      lastSyncedAt: this.lastSyncedAt ?? now,
      localRevision: mutateDefinition ? 2 : 1,
      forkStatus: mutateDefinition ? "modified" : "clean",
    };
    const template: FormTemplate = {
      templateId: localTemplateId,
      boundaryKind: "local_fork",
      ownerTenantId: this.tenantId,
      authorId: actor.principalId,
      visibility: "organization",
      lifecycleStatus: "DRAFT",
      license: meta.license,
      capabilities: {
        canViewSource: false,
        canDownloadBlank: false,
        canCloneLocal: true,
        canSimulate: true,
        canAiAssist: true,
        canOfficialIntake: false,
        web: true,
        mcp: true,
        a2a: true,
      },
      forkMeta: meta,
      createdAt: now,
      updatedAt: now,
    };
    this.localForks.set(localTemplateId, { template, definition: nextDef, meta });
    return { localTemplateId, meta: structuredClone(meta), definition: structuredClone(nextDef) };
  }

  previewUpstreamUpgrade(localTemplateId: Id, newVersion: string, newDef: FormDefinitionSpec): VersionDiffReport {
    const fork = this.localForks.get(localTemplateId);
    if (!fork) throw new AppError("NOT_FOUND", `Local fork not found: ${localTemplateId}`);
    return computeVersionDiff(
      fork.meta.upstreamTemplateId,
      fork.meta.upstreamVersion,
      fork.definition,
      newVersion,
      newDef,
    );
  }

  publishOrganizationInstance(
    actor: SyntheticActor,
    params: {
      slug: string;
      templateId: Id;
      definition: FormDefinitionSpec;
      pinnedVersion: string;
      recipientName: string;
      publicAffairsPracticeOnly?: boolean;
    },
  ): FormInstanceSpec {
    if (!actor.authenticated || actor.tenantId !== this.tenantId || !hasPermission(actor, "template.publish")) {
      throw new AppError("FORBIDDEN", "Actor cannot publish organization instance in this tenant.");
    }
    if (params.publicAffairsPracticeOnly) {
      throw new AppError(
        "SIMULATION_ONLY",
        "Public-affairs practice templates cannot be published as official intake instances.",
      );
    }
    const cycle = detectRuleCycles(params.definition);
    if (cycle.hasCycle) {
      throw new AppError(
        "VALIDATION_ERROR",
        `Cyclic rules detected across fields: ${cycle.cycleFields.join(", ")}`,
        { key: cycle.cycleFields[0] },
      );
    }
    const i18nAudit = auditTranslations(params.definition);
    if (i18nAudit.blockedLocales.length > 0) {
      throw new AppError(
        "VALIDATION_ERROR",
        `Missing critical translations block publish: ${i18nAudit.blockedLocales.map((b) => `${b.locale}(${b.missingKeys.join(",")})`).join("; ")}`,
      );
    }

    const instanceId: Id = `inst_${this.name}_${++this.seq}`;
    const spec: FormInstanceSpec = {
      instanceId,
      boundaryKind: "official_instance",
      tenantId: this.tenantId,
      recipientName: params.recipientName,
      slug: params.slug,
      pinnedTemplateId: params.templateId,
      pinnedTemplateVersion: params.pinnedVersion,
      status: "ACTIVE",
      authRequirement: "organization",
      allowCorrections: true,
      retentionDays: 90,
      supportedLocales: [...params.definition.supportedLocales],
    };
    this.publishedInstances.set(instanceId, { spec, definition: structuredClone(params.definition) });
    return structuredClone(spec);
  }

  upgradeInstanceVersion(
    actor: SyntheticActor,
    instanceId: Id,
    newVersion: string,
    newDefinition: FormDefinitionSpec,
  ): FormInstanceSpec {
    if (!actor.authenticated || actor.tenantId !== this.tenantId || !hasPermission(actor, "template.publish")) {
      throw new AppError("FORBIDDEN", "Unauthorized instance upgrade.");
    }
    const entry = this.publishedInstances.get(instanceId);
    if (!entry) throw new AppError("NOT_FOUND", "Instance not found.");
    entry.spec.pinnedTemplateVersion = newVersion;
    entry.definition = structuredClone(newDefinition);
    return structuredClone(entry.spec);
  }

  createAndSubmitFormalCase(
    applicant: SyntheticActor,
    instanceId: Id,
    values: Record<string, unknown>,
    attachments: Record<string, { fileName: string; documentNo?: string }> = {},
  ): { caseRecord: FormalCaseRecord; hiddenFields: string[] } {
    if (!applicant.authenticated || applicant.tenantId !== this.tenantId) {
      throw new AppError("FORBIDDEN", "Applicant does not belong to this organization instance.");
    }
    if (applicant.channel !== "WEB") {
      throw new AppError("FORBIDDEN", "Final formal submission requires authenticated human web confirmation.");
    }
    const entry = this.publishedInstances.get(instanceId);
    if (!entry) throw new AppError("NOT_FOUND", "Instance not found.");
    if (entry.spec.status !== "ACTIVE") {
      throw new AppError("INVALID_STATE", `Instance is ${entry.spec.status}; new formal intake is frozen.`);
    }

    const evalRes = evaluateFormDefinition(entry.definition, values);
    if (!evalRes.passed) {
      throw new AppError(
        "VALIDATION_ERROR",
        `Precheck failed: ${evalRes.issues.map((i) => `${i.fieldPath}:${i.errorCode}`).join(", ")}`,
      );
    }

    const caseId: Id = `case_${this.name}_${++this.seq}`;
    const storedAttachments: FormalCaseRecord["attachments"] = {};
    for (const [key, att] of Object.entries(attachments)) {
      const attachmentId: Id = `att_${this.name}_${++this.seq}`;
      storedAttachments[key] = { attachmentId, fileName: att.fileName, documentNo: att.documentNo };
      this.uploads.set(attachmentId, { caseId, fileName: att.fileName });
    }
    const receiptId: Id = `rcpt_${this.name}_${++this.seq}`;
    const now = new Date().toISOString();
    const record: FormalCaseRecord = {
      caseId,
      tenantId: this.tenantId,
      instanceId,
      slug: entry.spec.slug,
      pinnedTemplateId: entry.spec.pinnedTemplateId,
      pinnedTemplateVersion: entry.spec.pinnedTemplateVersion,
      applicantId: applicant.principalId,
      version: 2,
      status: "SUBMITTED",
      fields: structuredClone(evalRes.sanitizedValues),
      attachments: storedAttachments,
      receipts: [{ receiptId, version: 2, submittedAt: now }],
    };
    this.cases.set(caseId, record);
    this.notificationQueue.push({ eventId: `notify_${receiptId}`, caseId, kind: "SUBMISSION_RECEIVED" });
    return { caseRecord: structuredClone(record), hiddenFields: evalRes.hiddenFields };
  }

  readCase(actor: SyntheticActor, caseId: Id): FormalCaseRecord {
    const rec = this.cases.get(caseId);
    if (!rec) throw new AppError("NOT_FOUND", "Case not found.");
    if (actor.tenantId !== this.tenantId) {
      throw new AppError("FORBIDDEN", "Cross-tenant case access denied.");
    }
    const isApplicant = rec.applicantId === actor.principalId;
    const isIntakeStaff = hasPermission(actor, "submission.review") && actor.roles.includes("INTAKE_STAFF");
    if (!isApplicant && !isIntakeStaff) {
      throw new AppError("FORBIDDEN", "Template authors, contributors, and catalog reviewers cannot read org cases.");
    }
    return structuredClone(rec);
  }

  /**
   * Builds a strictly whitelisted outbound contribution preview (EX-08).
   * Strips tenantId, answers, cases, attachments, tokens, admin URLs, and private keys.
   */
  buildOutboundContributionPreview(
    actor: SyntheticActor,
    localTemplateId: Id,
    targetCatalogOrigin: string,
    meta: { title: string; purpose: string; attribution: string; license: TemplateLicense },
  ): ContributionOutboundPreview {
    if (!actor.authenticated || !hasPermission(actor, "template.export")) {
      throw new AppError("FORBIDDEN", "Actor lacks template.export permission.");
    }
    const fork = this.localForks.get(localTemplateId);
    if (!fork) throw new AppError("NOT_FOUND", `Local fork not found: ${localTemplateId}`);

    const cleanDef: FormDefinitionSpec = {
      schemaVersion: fork.definition.schemaVersion,
      slug: fork.definition.slug,
      title: structuredClone(fork.definition.title),
      description: fork.definition.description ? structuredClone(fork.definition.description) : undefined,
      jurisdiction: fork.definition.jurisdiction,
      category: fork.definition.category,
      applicableYear: fork.definition.applicableYear,
      sourceLocale: fork.definition.sourceLocale,
      supportedLocales: [...fork.definition.supportedLocales],
      defaultLocale: fork.definition.defaultLocale,
      sections: structuredClone(fork.definition.sections),
      fields: fork.definition.fields.map((f) => {
        const { defaultValue: _stripDefault, ...rest } = f;
        return structuredClone(rest);
      }),
      visibilityRules: structuredClone(fork.definition.visibilityRules),
      requirementRules: structuredClone(fork.definition.requirementRules),
      validationRules: structuredClone(fork.definition.validationRules),
      attachmentRequirements: structuredClone(fork.definition.attachmentRequirements),
    };

    return {
      targetServiceOrigin: targetCatalogOrigin,
      kind: "blank_template",
      publicFields: {
        title: meta.title,
        purpose: meta.purpose,
        jurisdiction: cleanDef.jurisdiction,
        language: cleanDef.defaultLocale,
        category: cleanDef.category,
        attribution: meta.attribution,
        applicableYear: cleanDef.applicableYear,
        license: { ...meta.license, officialIntakeAuthorized: false },
      },
      blankDefinition: cleanDef,
      strippedPrivateKeys: [
        "tenantId",
        "ownerTenantId",
        "localCases",
        "attachments",
        "sessionCookie",
        "adminUrl",
        "defaultValue",
      ],
      containsPersonalData: false,
    };
  }

  submitApprovedOutboundContribution(
    contributor: SyntheticActor,
    catalog: CatalogServiceInstance,
    preview: ContributionOutboundPreview,
    idempotencyKey: string,
  ): CreateContributionReceipt {
    if (!contributor.outboundScopedToken || contributor.outboundScopedToken.derivedFromLocalSession !== false) {
      throw new AppError("UNAUTHORIZED", "Self-hosted outbound contribution requires a dedicated short-lived scoped token.");
    }
    const body: CreateContributionRequest = {
      kind: preview.kind,
      confirmedOutbound: true,
      title: preview.publicFields.title,
      purpose: preview.publicFields.purpose,
      jurisdiction: preview.publicFields.jurisdiction,
      language: preview.publicFields.language,
      category: preview.publicFields.category,
      attribution: preview.publicFields.attribution,
      originalPublisher: preview.publicFields.originalPublisher,
      sourceUrl: preview.publicFields.sourceUrl,
      applicableYear: preview.publicFields.applicableYear,
      license: { ...preview.publicFields.license, officialIntakeAuthorized: false },
      versionNotes: preview.publicFields.versionNotes,
      blankDefinition: preview.blankDefinition,
    };
    this.recordOutbound(catalog.origin, "POST", "/api/v1/contributions", Object.keys(body), true);
    return catalog.submitContribution(contributor, body, idempotencyKey);
  }
}

export interface ThreeInstanceTopology {
  readonly mode: "mock" | "live-http";
  readonly liveUrl?: string;
  readonly catalog: CatalogServiceInstance;
  readonly selfHostedA: SelfHostedInstance;
  readonly selfHostedB: SelfHostedInstance;
  readonly roles: Record<SyntheticRoleKey, SyntheticActor>;
  readonly secondReviewer: SyntheticActor;
  readonly orgBIntakeStaff: SyntheticActor;
}

export async function createThreeInstanceTopology(options: {
  syntheticCatalogCount?: number;
} = {}): Promise<ThreeInstanceTopology> {
  const liveUrl = process.env.A2AFORM_LIVE_URL || process.env.A2AFORM_CATALOG_LIVE_URL;
  const catalog = await CatalogServiceInstance.create({
    syntheticCount: options.syntheticCatalogCount ?? 20_000,
  });
  const selfHostedA = new SelfHostedInstance({
    name: "SelfHostedA",
    origin: "https://org-a.example.test",
    tenantId: ORG_A_TENANT_ID,
  });
  const selfHostedB = new SelfHostedInstance({
    name: "SelfHostedB",
    origin: "https://org-b.example.test",
    tenantId: ORG_B_TENANT_ID,
  });
  selfHostedA.trustCatalogKeys(catalog.getTrustedPublicKeys());
  selfHostedB.trustCatalogKeys(catalog.getTrustedPublicKeys());

  return {
    mode: liveUrl ? "live-http" : "mock",
    liveUrl,
    catalog,
    selfHostedA,
    selfHostedB,
    roles: createSyntheticRoleMatrix(),
    secondReviewer: createSecondaryReviewer(),
    orgBIntakeStaff: createOrgBIntakeStaff(),
  };
}

export { ALL_13_SIMULATION_SCENARIOS };
