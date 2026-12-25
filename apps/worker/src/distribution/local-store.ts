// 自建实例本地目录存储、本地派生保护、机构实例隔离与离线状态管理（EX-04 / EX-05 / EX-07 / EX-12 / EX-14）：
// 严格区分：
//   1. 上游公共模板已安装不可变版本（installedTemplates）
//   2. 用户修改的本地派生模板（localForks —— 同步严禁自动覆盖！）
//   3. 正式发布机构实例（organizationInstances —— 锁定版本）
//   4. 历史正式申请与回执（formalCases —— 锁定模板快照，租户隔离，作者与平台审核人无权访问）
//   5. 撤回清单与陈旧状态（revocations / lastSyncedAt / isStale）

import {
  AppError,
  type CatalogAllowedAction,
  type CatalogResourceItem,
  type FormDefinitionSpec,
  type FormInstanceSpec,
  type LocalForkMetadata,
  type RevocationTombstone,
  type TemplateLicense,
  type VersionDiffItem,
  type VersionDiffReport,
} from "@a2aform/contracts";

export type DeploymentMode = "online" | "offline" | "mirror";

export interface InstalledTemplateRecord {
  id: string;
  version: string;
  title: string;
  localizedTitles?: CatalogResourceItem["localizedTitles"];
  code?: string;
  country: string;
  category: string;
  kind: CatalogResourceItem["kind"];
  lang: string;
  applicableYear?: number;
  publisher?: string;
  sourceUrl?: string;
  sourceOrigin: string;
  reviewStatus: "verified" | "historical";
  officialAffiliation: false;
  license: TemplateLicense;
  allowedActions: CatalogAllowedAction[];
  updatedAt: string;
  definition: FormDefinitionSpec;
  assets: Record<string, { mediaType: string; bytes: Uint8Array; sha256: string }>;
  installedAt: string;
  packageId: string;
}

export interface LocalForkRecord {
  meta: LocalForkMetadata;
  title: string;
  definition: FormDefinitionSpec;
  updatedAt: string;
}

export interface FormalAttachmentBinding {
  fieldKey: string;
  attachmentId: string;
  fileName: string;
  sha256Hex: string;
}

export interface FormalCaseRecord {
  caseId: string;
  tenantId: string;
  instanceId: string;
  applicantId: string;
  pinnedTemplateId: string;
  pinnedTemplateVersion: string;
  /** 历史申请锁定的完整模板快照，确保上游更新或撤回后仍可完整重现。 */
  lockedDefinition: FormDefinitionSpec;
  values: Record<string, unknown>;
  attachments: FormalAttachmentBinding[];
  receipts: { receiptId: string; version: number; submittedAt: string }[];
  status: "SUBMITTED" | "ACCEPTED";
  createdAt: string;
}

export interface AdminFreezeAlert {
  instanceId: string;
  resourceId: string;
  version?: string;
  reason: string;
  revokedAt: string;
  frozenNewIntake: boolean;
}

export interface DownloadCheckpoint {
  packageId: string;
  etag: string;
  totalLength: number;
  receivedBytes: Uint8Array;
  updatedAt: string;
}

export interface CatalogSnapshotState {
  generation: number;
  localCatalogVersion: string | null;
  remoteCatalogVersion: string | null;
  syncCursor: string | null;
  lastSyncedAt: string | null;
  /** 已安装不可变版本，键为 `${id}@${version}`，永不因新版到达而删除历史版本。 */
  installedVersions: Map<string, InstalledTemplateRecord>;
  /** 指向每个模板最新推荐安装版本的指针（仅影响新安装/新复制，不改已有派生与实例）。 */
  recommendedVersionById: Map<string, string>;
  /** 公开索引条目（含 index_only 仅原站跳转项）。 */
  publicIndexItems: Map<string, CatalogResourceItem>;
  /** 同步到的撤回清单（键为 `${resourceId}@${version ?? "*"}`）。 */
  revocations: Map<string, RevocationTombstone>;
  /** 各包的缓存 ETag（支持 If-None-Match -> 304）。 */
  packageEtags: Map<string, string>;
  /** 撤回触发的新开办冻结管理员提示。 */
  adminAlerts: AdminFreezeAlert[];
}

export interface SyncStatusSummary {
  instanceName: string;
  tenantId: string;
  deploymentMode: DeploymentMode;
  generation: number;
  localCatalogVersion: string | null;
  remoteCatalogVersion: string | null;
  syncCursor: string | null;
  lastSyncedAt: string | null;
  stale: boolean;
  staleThresholdSeconds: number;
  installedVersionCount: number;
  localForkCount: number;
  organizationInstanceCount: number;
  formalCaseCount: number;
  revokedCount: number;
  adminAlertCount: number;
}

export interface LocalSimulationResult {
  sessionId: string;
  templateId: string;
  passed: boolean;
  missingRequiredFields: string[];
  formalSideEffectsCount: 0;
  cleared: boolean;
}

export class SelfHostedCatalogStore {
  readonly instanceName: string;
  readonly tenantId: string;
  deploymentMode: DeploymentMode;
  staleThresholdSeconds: number;

  private active: CatalogSnapshotState;
  private readonly stagingAreas = new Map<string, CatalogSnapshotState>();

  /** 下列三类本地业务资产独立于目录快照之外，原子切换上游目录包时严禁自动覆盖！ */
  readonly localForks = new Map<string, LocalForkRecord>();
  readonly organizationInstances = new Map<string, FormInstanceSpec>();
  readonly formalCases = new Map<string, FormalCaseRecord>();
  readonly downloadCheckpoints = new Map<string, DownloadCheckpoint>();

  private seq = 0;

  constructor(options: {
    instanceName: string;
    tenantId: string;
    deploymentMode?: DeploymentMode;
    staleThresholdSeconds?: number;
  }) {
    this.instanceName = options.instanceName;
    this.tenantId = options.tenantId;
    this.deploymentMode = options.deploymentMode ?? "online";
    this.staleThresholdSeconds = options.staleThresholdSeconds ?? 24 * 3600;
    this.active = {
      generation: 0,
      localCatalogVersion: null,
      remoteCatalogVersion: null,
      syncCursor: null,
      lastSyncedAt: null,
      installedVersions: new Map(),
      recommendedVersionById: new Map(),
      publicIndexItems: new Map(),
      revocations: new Map(),
      packageEtags: new Map(),
      adminAlerts: [],
    };
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${this.tenantId}_${this.seq}`;
  }

  /** 深拷贝当前活跃快照，用于隔离暂存区写入与失败回滚。 */
  cloneSnapshot(src: CatalogSnapshotState): CatalogSnapshotState {
    return {
      generation: src.generation,
      localCatalogVersion: src.localCatalogVersion,
      remoteCatalogVersion: src.remoteCatalogVersion,
      syncCursor: src.syncCursor,
      lastSyncedAt: src.lastSyncedAt,
      installedVersions: new Map(
        [...src.installedVersions.entries()].map(([k, v]) => [k, structuredClone(v)]),
      ),
      recommendedVersionById: new Map(src.recommendedVersionById),
      publicIndexItems: new Map(
        [...src.publicIndexItems.entries()].map(([k, v]) => [k, structuredClone(v)]),
      ),
      revocations: new Map(
        [...src.revocations.entries()].map(([k, v]) => [k, structuredClone(v)]),
      ),
      packageEtags: new Map(src.packageEtags),
      adminAlerts: structuredClone(src.adminAlerts),
    };
  }

  getActiveSnapshot(): CatalogSnapshotState {
    return this.active;
  }

  beginStaging(txId: string): CatalogSnapshotState {
    const staged = this.cloneSnapshot(this.active);
    this.stagingAreas.set(txId, staged);
    return staged;
  }

  commitStaging(txId: string): void {
    const staged = this.stagingAreas.get(txId);
    if (!staged) throw new Error(`STAGING_TX_NOT_FOUND:${txId}`);
    staged.generation = this.active.generation + 1;
    // 对冻结新开办的撤回项生成管理员提醒，但不删除历史办件和已有分叉
    const alerts: AdminFreezeAlert[] = [];
    for (const inst of this.organizationInstances.values()) {
      const fork = this.localForks.get(inst.pinnedTemplateId);
      const upstreamId = fork ? fork.meta.upstreamTemplateId : inst.pinnedTemplateId;
      const upstreamVer = fork ? fork.meta.upstreamVersion : inst.pinnedTemplateVersion;
      const tomb = this.findRevocationIn(staged.revocations, upstreamId, upstreamVer);
      if (tomb) {
        if (tomb.freezeNewIntake) {
          inst.status = "PAUSED";
        }
        alerts.push({
          instanceId: inst.instanceId,
          resourceId: upstreamId,
          version: tomb.version ?? upstreamVer,
          reason: tomb.reason,
          revokedAt: tomb.revokedAt,
          frozenNewIntake: tomb.freezeNewIntake,
        });
      }
    }
    staged.adminAlerts = alerts;
    this.active = staged;
    this.stagingAreas.delete(txId);
  }

  rollbackStaging(txId: string): void {
    this.stagingAreas.delete(txId);
  }

  get activeStagingCount(): number {
    return this.stagingAreas.size;
  }

  private findRevocationIn(
    revocations: Map<string, RevocationTombstone>,
    resourceId: string,
    version?: string,
  ): RevocationTombstone | null {
    return (
      revocations.get(`${resourceId}@*`) ??
      (version ? revocations.get(`${resourceId}@${version}`) : undefined) ??
      null
    );
  }

  isTemplateRevoked(templateId: string, version?: string): RevocationTombstone | null {
    return this.findRevocationIn(this.active.revocations, templateId, version);
  }

  getInstalledTemplate(templateId: string, version?: string): InstalledTemplateRecord | null {
    const v = version ?? this.active.recommendedVersionById.get(templateId);
    if (!v) return null;
    const rec = this.active.installedVersions.get(`${templateId}@${v}`);
    return rec ? structuredClone(rec) : null;
  }

  listInstalledTemplates(): InstalledTemplateRecord[] {
    return [...this.active.installedVersions.values()].map((t) => structuredClone(t));
  }

  /** 判断离线端或长期未同步实例是否已进入陈旧（stale）状态（EX-14）。 */
  isStale(nowMs = Date.now()): boolean {
    if (!this.active.lastSyncedAt) return true;
    const syncedMs = Date.parse(this.active.lastSyncedAt);
    if (!Number.isFinite(syncedMs)) return true;
    return nowMs - syncedMs > this.staleThresholdSeconds * 1000;
  }

  getSyncStatus(nowMs = Date.now()): SyncStatusSummary {
    return {
      instanceName: this.instanceName,
      tenantId: this.tenantId,
      deploymentMode: this.deploymentMode,
      generation: this.active.generation,
      localCatalogVersion: this.active.localCatalogVersion,
      remoteCatalogVersion: this.active.remoteCatalogVersion,
      syncCursor: this.active.syncCursor,
      lastSyncedAt: this.active.lastSyncedAt,
      stale: this.isStale(nowMs),
      staleThresholdSeconds: this.staleThresholdSeconds,
      installedVersionCount: this.active.installedVersions.size,
      localForkCount: this.localForks.size,
      organizationInstanceCount: this.organizationInstances.size,
      formalCaseCount: this.formalCases.size,
      revokedCount: this.active.revocations.size,
      adminAlertCount: this.active.adminAlerts.length,
    };
  }

  /**
   * 从已安装上游模板创建本地派生副本（EX-04 / EX-07）：
   * 若模板已被撤回或无派生许可，立即拒绝。
   */
  cloneToLocalFork(input: {
    upstreamTemplateId: string;
    upstreamVersion?: string;
    title?: string;
    nowIso?: string;
  }): LocalForkRecord {
    const installed = this.getInstalledTemplate(input.upstreamTemplateId, input.upstreamVersion);
    if (!installed) {
      throw new AppError("NOT_FOUND", `Installed template "${input.upstreamTemplateId}" not found.`);
    }
    const revoked = this.isTemplateRevoked(installed.id, installed.version);
    if (revoked) {
      throw new AppError("RESOURCE_REVOKED", `Template "${installed.id}" has been revoked and cannot be cloned.`);
    }
    if (!installed.license.templateReuseAllowed && !installed.license.derivativeAllowed) {
      throw new AppError("LICENSE_RESTRICTED", `Template "${installed.id}" does not permit local cloning.`);
    }
    const localTemplateId = this.nextId("fork");
    const nowIso = input.nowIso ?? new Date().toISOString();
    const record: LocalForkRecord = {
      meta: {
        localTemplateId,
        upstreamTemplateId: installed.id,
        upstreamVersion: installed.version,
        license: structuredClone(installed.license),
        attribution: installed.license.attribution ?? installed.publisher,
        lastSyncedAt: nowIso,
        localRevision: 1,
        forkStatus: "clean",
      },
      title: input.title ?? `${installed.title} (Local)`,
      definition: structuredClone(installed.definition),
      updatedAt: nowIso,
    };
    this.localForks.set(localTemplateId, record);
    return structuredClone(record);
  }

  /** 修改本地派生模板（标记为 modified，同步上游更新时绝不自动覆盖）。 */
  updateLocalFork(
    localTemplateId: string,
    mutate: (def: FormDefinitionSpec) => FormDefinitionSpec,
    nowIso = new Date().toISOString(),
  ): LocalForkRecord {
    const fork = this.localForks.get(localTemplateId);
    if (!fork) throw new AppError("NOT_FOUND", `Local fork "${localTemplateId}" not found.`);
    fork.definition = mutate(structuredClone(fork.definition));
    fork.meta.localRevision += 1;
    fork.meta.forkStatus = "modified";
    fork.updatedAt = nowIso;
    return structuredClone(fork);
  }

  /** 升级差异预览：比较本地派生基线与新上游版本字段差异，不修改本地分叉（EX-07）。 */
  previewForkUpgradeDiff(localTemplateId: string, targetUpstreamVersion?: string): VersionDiffReport {
    const fork = this.localForks.get(localTemplateId);
    if (!fork) throw new AppError("NOT_FOUND", `Local fork "${localTemplateId}" not found.`);
    const target = this.getInstalledTemplate(fork.meta.upstreamTemplateId, targetUpstreamVersion);
    if (!target) {
      throw new AppError("NOT_FOUND", `Target upstream version not installed for "${fork.meta.upstreamTemplateId}".`);
    }
    const changes: VersionDiffItem[] = [];
    const localByKey = new Map(fork.definition.fields.map((f) => [f.key, f]));
    const targetByKey = new Map(target.definition.fields.map((f) => [f.key, f]));

    for (const [k, f] of targetByKey) {
      const existing = localByKey.get(k);
      if (!existing) {
        changes.push({
          kind: "FIELD_ADDED",
          path: `fields.${k}`,
          breaking: f.required,
          after: f,
          summary: `Upstream adds field "${k}"`,
        });
      } else if (existing.type !== f.type) {
        changes.push({
          kind: "FIELD_TYPE_CHANGED",
          path: `fields.${k}`,
          breaking: true,
          before: existing.type,
          after: f.type,
          summary: `Field "${k}" type changed from ${existing.type} to ${f.type}`,
        });
      }
    }
    for (const [k, f] of localByKey) {
      if (!targetByKey.has(k)) {
        changes.push({
          kind: "FIELD_REMOVED",
          path: `fields.${k}`,
          breaking: true,
          before: f,
          summary: `Local fork has field "${k}" absent in upstream ${target.version}`,
        });
      }
    }
    return {
      templateId: fork.meta.upstreamTemplateId,
      fromVersion: fork.meta.upstreamVersion,
      toVersion: target.version,
      breaking: changes.some((c) => c.breaking),
      changes,
    };
  }

  /** 本地离线/在线零副作用试填演练（TH-004 / EX-04）：不写正式办件、不写附件库、不入通知队列。 */
  runLocalSimulation(templateOrForkId: string, syntheticValues: Record<string, unknown>): LocalSimulationResult {
    const fork = this.localForks.get(templateOrForkId);
    const installed = fork ? null : this.getInstalledTemplate(templateOrForkId);
    const definition = fork?.definition ?? installed?.definition;
    if (!definition) {
      throw new AppError("NOT_FOUND", `Template or fork "${templateOrForkId}" not found for simulation.`);
    }
    // 遵循显隐规则：隐藏字段不作为必填项
    const hiddenPaths = new Set<string>();
    for (const rule of definition.visibilityRules) {
      if (rule.condition.op === "equals" && rule.condition.fieldPath) {
        if (syntheticValues[rule.condition.fieldPath] !== rule.condition.value) {
          hiddenPaths.add(rule.targetPath);
        }
      }
    }
    const missingRequiredFields: string[] = [];
    for (const field of definition.fields) {
      if (hiddenPaths.has(field.key)) continue;
      if (field.required) {
        const v = syntheticValues[field.key];
        if (v === undefined || v === null || String(v).trim() === "") {
          missingRequiredFields.push(field.key);
        }
      }
    }
    return {
      sessionId: `sim_ephemeral_${Date.now()}`,
      templateId: templateOrForkId,
      passed: missingRequiredFields.length === 0,
      missingRequiredFields,
      formalSideEffectsCount: 0,
      cleared: true,
    };
  }

  /** 在本机构发布受管正式收件实例（锁定模板版本；若上游已撤回则阻止新开办）。 */
  publishOrganizationInstance(input: {
    slug: string;
    recipientName: string;
    templateOrForkId: string;
    pinnedVersion?: string;
  }): FormInstanceSpec {
    const fork = this.localForks.get(input.templateOrForkId);
    const installed = fork ? null : this.getInstalledTemplate(input.templateOrForkId, input.pinnedVersion);
    if (!fork && !installed) {
      throw new AppError("NOT_FOUND", `Template "${input.templateOrForkId}" not found locally.`);
    }
    const upstreamId = fork ? fork.meta.upstreamTemplateId : installed!.id;
    const upstreamVer = fork ? fork.meta.upstreamVersion : installed!.version;
    const revoked = this.isTemplateRevoked(upstreamId, upstreamVer);
    if (revoked && revoked.freezeNewIntake) {
      throw new AppError(
        "RESOURCE_REVOKED",
        `Cannot publish new intake from revoked template "${upstreamId}": ${revoked.reason}`,
      );
    }
    const instanceId = this.nextId("inst");
    const spec: FormInstanceSpec = {
      instanceId,
      boundaryKind: "official_instance",
      tenantId: this.tenantId,
      recipientName: input.recipientName,
      slug: input.slug,
      pinnedTemplateId: fork ? fork.meta.localTemplateId : installed!.id,
      pinnedTemplateVersion: fork ? `local-${fork.meta.localRevision}` : installed!.version,
      status: "ACTIVE",
      authRequirement: "organization",
      allowCorrections: true,
      retentionDays: 365,
      supportedLocales: ["zh-CN", "en", "ja", "es"],
    };
    this.organizationInstances.set(instanceId, spec);
    return structuredClone(spec);
  }

  /** 在本机构受管实例下提交正式申请（隐藏字段自动剥离，锁定模板定义快照，生成回执）。 */
  submitFormalCase(input: {
    instanceId: string;
    applicantId: string;
    values: Record<string, unknown>;
    attachments?: FormalAttachmentBinding[];
    nowIso?: string;
  }): FormalCaseRecord {
    const inst = this.organizationInstances.get(input.instanceId);
    if (!inst || inst.tenantId !== this.tenantId) {
      throw new AppError("NOT_FOUND", `Organization instance "${input.instanceId}" not found.`);
    }
    if (inst.status !== "ACTIVE") {
      throw new AppError("RESOURCE_REVOKED", `Organization instance "${inst.instanceId}" is paused or closed for new intake.`);
    }
    const fork = this.localForks.get(inst.pinnedTemplateId);
    const installed = fork ? null : this.getInstalledTemplate(inst.pinnedTemplateId, inst.pinnedTemplateVersion);
    const def = fork?.definition ?? installed?.definition;
    if (!def) {
      throw new AppError("NOT_FOUND", `Pinned template "${inst.pinnedTemplateId}" definition missing.`);
    }
    const hidden = new Set<string>();
    for (const rule of def.visibilityRules) {
      if (rule.condition.op === "equals" && rule.condition.fieldPath) {
        if (input.values[rule.condition.fieldPath] !== rule.condition.value) {
          hidden.add(rule.targetPath);
        }
      }
    }
    const sanitizedValues: Record<string, unknown> = {};
    for (const f of def.fields) {
      if (hidden.has(f.key)) continue;
      if (f.key in input.values) {
        sanitizedValues[f.key] = input.values[f.key];
      }
    }
    const nowIso = input.nowIso ?? new Date().toISOString();
    const caseId = this.nextId("case");
    const receiptId = this.nextId("rcpt");
    const rec: FormalCaseRecord = {
      caseId,
      tenantId: this.tenantId,
      instanceId: inst.instanceId,
      applicantId: input.applicantId,
      pinnedTemplateId: inst.pinnedTemplateId,
      pinnedTemplateVersion: inst.pinnedTemplateVersion,
      lockedDefinition: structuredClone(def),
      values: sanitizedValues,
      attachments: structuredClone(input.attachments ?? []),
      receipts: [{ receiptId, version: 1, submittedAt: nowIso }],
      status: "SUBMITTED",
      createdAt: nowIso,
    };
    this.formalCases.set(caseId, rec);
    return structuredClone(rec);
  }

  /** 严控正式办件读取边界：仅同租户本人或本机构经办人可读；跨实例、模板作者、平台审核人均拒绝（EX-12）。 */
  readFormalCase(
    caseId: string,
    actor: { tenantId: string; principalId: string; role: "applicant" | "intake_staff" | "template_author" | "platform_reviewer" },
  ): FormalCaseRecord {
    const rec = this.formalCases.get(caseId);
    if (!rec || rec.tenantId !== this.tenantId || actor.tenantId !== this.tenantId) {
      throw new AppError("FORBIDDEN", "Cross-tenant or unauthorized access to formal application is forbidden.");
    }
    if (actor.role === "template_author" || actor.role === "platform_reviewer") {
      throw new AppError("FORBIDDEN", "Template authors and platform moderators cannot access organization applications.");
    }
    if (actor.role === "applicant" && rec.applicantId !== actor.principalId) {
      throw new AppError("FORBIDDEN", "Applicants can only read their own formal applications.");
    }
    return structuredClone(rec);
  }
}
