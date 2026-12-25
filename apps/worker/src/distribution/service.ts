// SaaS 侧全球模板分发服务、不可变版本仓库、增量日志、缓存失效、密钥轮换与撤回传播（EX-03 / EX-05 / EX-06 / EX-12 / EX-14）

import {
  AppError,
  type CatalogDownloadResponse,
  type DistributionManifest,
  type PackageKind,
  type RevocationTombstone,
} from "@a2aform/contracts";
import type { ByteRange, ObjectStore, StreamObjectResult } from "../../../../packages/adapters/files/ports.ts";
import { MemoryObjectStore } from "../../../../packages/adapters/files/memory.ts";
import { publicPackageKey } from "../../../../packages/adapters/files/storage-zones.ts";
import { FILE_STORAGE_UNAVAILABLE, isFileStorageUnavailable } from "../../../../packages/adapters/files/unavailable.ts";
import {
  canonicalJson,
  createTrustRootStore,
  generateSigningKeyPair,
  issueKeyRotationCertificate,
  publicRecordFromKeyPair,
  sha256Prefixed,
  type KeyRotationCertificate,
  type PublicKeyRecord,
  type SigningAlgorithm,
  type SigningKeyPair,
  type TrustRootStore,
} from "./crypto.ts";
import {
  buildDistributionPackage,
  isLicenseDistributable,
  type BuiltDistributionPackage,
  type PublishedTemplateEntry,
} from "./package-format.ts";

export interface CatalogChangeEvent {
  catalogSeq: number;
  kind: "PUBLISHED" | "REVOKED";
  resourceId: string;
  version?: string;
  at: string;
}

export interface StoredPackageRecord {
  packageId: string;
  packageKind: PackageKind;
  packageVersion: string;
  catalogVersion: string;
  objectKey: string;
  etag: string;
  contentLength: number;
  contentDigest: string;
  manifest: DistributionManifest;
  filters?: { country?: string; category?: string; lang?: string; id?: string; version?: string };
}

export interface ManifestQuery {
  kind?: PackageKind;
  cursor?: string;
  country?: string;
  category?: string;
  lang?: string;
  id?: string;
  version?: string;
}

export interface DistributionServiceOptions {
  objects?: ObjectStore;
  signingKey: SigningKeyPair;
  trustRoot?: TrustRootStore;
  publisher?: string;
  source?: string;
  minimumClientVersion?: string;
  packageTtlSeconds?: number;
  cursorRetentionWindow?: number;
  nowMs?: () => number;
}

export interface ParsedHttpRange {
  start: number;
  end: number;
  length: number;
}

/** 解析单个 HTTP `Range: bytes=start-end` 字节范围头；越界返回 `"UNSATISFIABLE"`。 */
export function parseHttpRangeHeader(
  header: string | null,
  totalSize: number,
): ParsedHttpRange | "UNSATISFIABLE" | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!trimmed.toLowerCase().startsWith("bytes=")) return null;
  const spec = trimmed.slice(6).trim();
  // 仅处理单范围请求，防止多段攻击放大
  if (spec.includes(",")) return "UNSATISFIABLE";
  const dash = spec.indexOf("-");
  if (dash < 0) return "UNSATISFIABLE";
  const startStr = spec.slice(0, dash).trim();
  const endStr = spec.slice(dash + 1).trim();

  if (totalSize === 0) return "UNSATISFIABLE";

  let start: number;
  let end: number;
  if (startStr === "") {
    const suffix = Number.parseInt(endStr, 10);
    if (!Number.isInteger(suffix) || suffix <= 0) return "UNSATISFIABLE";
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(startStr, 10);
    if (!Number.isInteger(start) || start < 0 || start >= totalSize) return "UNSATISFIABLE";
    if (endStr === "") {
      end = totalSize - 1;
    } else {
      end = Number.parseInt(endStr, 10);
      if (!Number.isInteger(end) || end < start) return "UNSATISFIABLE";
      end = Math.min(end, totalSize - 1);
    }
  }
  return { start, end, length: end - start + 1 };
}

export class DistributionCatalogService {
  readonly objects: ObjectStore;
  readonly trustRoot: TrustRootStore;
  readonly publisher: string;
  readonly source: string;
  readonly minimumClientVersion: string;
  readonly packageTtlSeconds: number;
  cursorRetentionWindow: number;

  private activeKey: SigningKeyPair;
  private readonly keyRotationChain: KeyRotationCertificate[] = [];
  private readonly nowMs: () => number;

  /** 不可变已发布版本库：id -> (version -> PublishedTemplateEntry) */
  private readonly entriesById = new Map<string, Map<string, PublishedTemplateEntry>>();
  private readonly latestVersionById = new Map<string, string>();
  /** 仅索引/演练等不可再分发条目（返回 403 LICENSE_RESTRICTED，绝不打包原件） */
  private readonly indexOnlyItems = new Map<string, PublishedTemplateEntry>();
  /** 撤回清单：`${resourceId}@${version ?? "*"}` -> RevocationTombstone */
  private readonly revocations = new Map<string, RevocationTombstone>();
  /** 顺序目录版本与变更日志 */
  private catalogSeq = 0;
  private minRetainedSeq = 0;
  private readonly changeLog: CatalogChangeEvent[] = [];

  /** 包元数据注册表与可失效清单缓存 */
  private readonly packagesById = new Map<string, StoredPackageRecord>();
  private readonly manifestCache = new Map<string, { manifest: DistributionManifest; etag: string }>();
  private cacheInvalidationCount = 0;

  constructor(options: DistributionServiceOptions) {
    this.objects = options.objects ?? new MemoryObjectStore(() => Math.floor(this.nowMs() / 1000));
    this.activeKey = options.signingKey;
    this.trustRoot = options.trustRoot ?? createTrustRootStore([publicRecordFromKeyPair(options.signingKey)]);
    this.publisher = options.publisher ?? "a2aform-catalog";
    this.source = options.source ?? "https://catalog.example.org";
    this.minimumClientVersion = options.minimumClientVersion ?? "0.1.0";
    this.packageTtlSeconds = options.packageTtlSeconds ?? 7 * 86_400;
    this.cursorRetentionWindow = options.cursorRetentionWindow ?? 50;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  get currentCatalogVersion(): string {
    return String(this.catalogSeq);
  }

  get currentCursor(): string {
    return `cur_v${this.catalogSeq}`;
  }

  get invalidationCount(): number {
    return this.cacheInvalidationCount;
  }

  get activeSigningKey(): SigningKeyPair {
    return this.activeKey;
  }

  getPublicKeysDiscovery(): { roots: PublicKeyRecord[]; keyChain: KeyRotationCertificate[] } {
    return {
      roots: [...this.trustRoot.roots.values()].map((r) => structuredClone(r)),
      keyChain: structuredClone(this.keyRotationChain),
    };
  }

  /** 执行受控密钥轮换：用当前活跃私钥签发新公钥轮换证书并切换签名密钥（EX-06）。 */
  async rotateSigningKey(newKeyId: string, algorithm: SigningAlgorithm = "ed25519"): Promise<KeyRotationCertificate> {
    const nowIso = new Date(this.nowMs()).toISOString();
    const nextKey = await generateSigningKeyPair(newKeyId, algorithm, {
      validFrom: new Date(this.nowMs() - 60_000).toISOString(),
      validUntil: new Date(this.nowMs() + 365 * 86_400_000).toISOString(),
    });
    const cert = await issueKeyRotationCertificate(this.activeKey, nextKey, nowIso);
    this.keyRotationChain.push(cert);
    this.activeKey = nextKey;
    this.invalidateCaches("KEY_ROTATION");
    return structuredClone(cert);
  }

  /** 使所有缓存清单失效（发布新版、撤回下架或密钥轮换时调用）。 */
  invalidateCaches(_reason: string): number {
    const cleared = this.manifestCache.size;
    this.manifestCache.clear();
    this.cacheInvalidationCount += 1;
    return cleared;
  }

  /** 手动推进游标保留水位（用于测试 410 CURSOR_EXPIRED 过期游标恢复）。 */
  expireCursorsBefore(seq: number): void {
    this.minRetainedSeq = Math.max(this.minRetainedSeq, seq);
  }

  /**
   * 登记已审核通过的公开条目（不可变版本）：
   * - 有再分发/复用许可的模板进入可分发版本库；
   * - 仅有公开索引权的条目仅进入索引表，绝不打包原件！
   */
  publishEntry(entry: PublishedTemplateEntry): { catalogVersion: string; cursor: string } {
    const { item } = entry;
    if (item.officialAffiliation !== false) {
      throw new AppError("VALIDATION_ERROR", "Public catalog items must set officialAffiliation=false.");
    }
    const nowIso = new Date(this.nowMs()).toISOString();

    if (!isLicenseDistributable(item.license)) {
      this.indexOnlyItems.set(item.id, { item: structuredClone(item) });
      this.catalogSeq += 1;
      this.changeLog.push({
        catalogSeq: this.catalogSeq,
        kind: "PUBLISHED",
        resourceId: item.id,
        version: item.version,
        at: nowIso,
      });
      this.invalidateCaches("INDEX_PUBLISHED");
      return { catalogVersion: this.currentCatalogVersion, cursor: this.currentCursor };
    }

    if (!entry.definition) {
      throw new AppError("VALIDATION_ERROR", `Distributable template "${item.id}" requires a declarative definition.`);
    }

    const versionMap = this.entriesById.get(item.id) ?? new Map<string, PublishedTemplateEntry>();
    const existing = versionMap.get(item.version);
    if (existing) {
      // 已发布版本严格不可变：相同内容幂等，不同内容拒绝 409 VERSION_CONFLICT！
      if (canonicalJson(existing.definition) !== canonicalJson(entry.definition)) {
        throw new AppError("VERSION_CONFLICT", `Published template ${item.id}@${item.version} is immutable.`);
      }
      return { catalogVersion: this.currentCatalogVersion, cursor: this.currentCursor };
    }

    const normalized: PublishedTemplateEntry = {
      item: {
        ...structuredClone(item),
        officialAffiliation: false,
        license: { ...structuredClone(item.license), officialIntakeAuthorized: false },
      },
      definition: structuredClone(entry.definition),
      assets: entry.assets?.map((a) => ({ ...a, bytes: a.bytes.slice() })),
      localeBundles: entry.localeBundles ? structuredClone(entry.localeBundles) : undefined,
    };
    versionMap.set(item.version, normalized);
    this.entriesById.set(item.id, versionMap);
    this.latestVersionById.set(item.id, item.version);

    this.catalogSeq += 1;
    this.changeLog.push({
      catalogSeq: this.catalogSeq,
      kind: "PUBLISHED",
      resourceId: item.id,
      version: item.version,
      at: nowIso,
    });
    this.invalidateCaches("TEMPLATE_PUBLISHED");
    return { catalogVersion: this.currentCatalogVersion, cursor: this.currentCursor };
  }

  /**
   * 撤回/下架模板（EX-14 / TH-011）：
   * 生成 RevocationTombstone、递增目录版本、清理全部缓存与单表包对象、立即阻断新下载。
   */
  async revokeTemplate(input: {
    resourceId: string;
    version?: string;
    reason: string;
    freezeNewIntake?: boolean;
  }): Promise<{ tombstone: RevocationTombstone; catalogVersion: string; purgedPackages: number }> {
    const nowIso = new Date(this.nowMs()).toISOString();
    const tombstone: RevocationTombstone = {
      resourceId: input.resourceId,
      ...(input.version ? { version: input.version } : {}),
      reason: input.reason,
      revokedAt: nowIso,
      freezeNewIntake: input.freezeNewIntake ?? true,
    };
    const key = `${tombstone.resourceId}@${tombstone.version ?? "*"}`;
    this.revocations.set(key, tombstone);

    this.catalogSeq += 1;
    this.changeLog.push({
      catalogSeq: this.catalogSeq,
      kind: "REVOKED",
      resourceId: tombstone.resourceId,
      version: tombstone.version,
      at: nowIso,
    });

    // 清理缓存与已被撤回的单模板包对象
    this.invalidateCaches("TEMPLATE_REVOKED");
    let purgedPackages = 0;
    for (const [pkgId, rec] of [...this.packagesById.entries()]) {
      if (rec.packageKind === "single_template" && rec.filters?.id === input.resourceId) {
        await this.objects.delete(rec.objectKey).catch(() => {});
        this.packagesById.delete(pkgId);
        purgedPackages += 1;
      }
    }

    return { tombstone: structuredClone(tombstone), catalogVersion: this.currentCatalogVersion, purgedPackages };
  }

  isRevoked(resourceId: string, version?: string): RevocationTombstone | null {
    return (
      this.revocations.get(`${resourceId}@*`) ??
      (version ? this.revocations.get(`${resourceId}@${version}`) : undefined) ??
      null
    );
  }

  listRevocations(): RevocationTombstone[] {
    return [...this.revocations.values()].map((r) => structuredClone(r));
  }

  /** 匿名下载单模板（GET /api/v1/catalog/{id}/versions/{version}/download）。 */
  async downloadSingleTemplate(id: string, version: string): Promise<{ response: CatalogDownloadResponse; etag: string }> {
    if (this.isRevoked(id, version)) {
      throw new AppError("RESOURCE_REVOKED", `Template "${id}" version "${version}" has been revoked.`);
    }
    const indexOnly = this.indexOnlyItems.get(id);
    if (indexOnly) {
      throw new AppError(
        "LICENSE_RESTRICTED",
        `Resource "${id}" is index-only; visit official source URL (${indexOnly.item.sourceUrl ?? indexOnly.item.sourceOrigin}) directly.`,
      );
    }
    const verMap = this.entriesById.get(id);
    const entry = verMap?.get(version);
    if (!entry || !entry.definition) {
      throw new AppError("NOT_FOUND", `Catalog template "${id}" version "${version}" not found.`);
    }
    if (!isLicenseDistributable(entry.item.license)) {
      throw new AppError("LICENSE_RESTRICTED", `Resource "${id}" does not permit blank template download.`);
    }
    const defBytes = new TextEncoder().encode(canonicalJson(entry.definition));
    const contentDigest = await sha256Prefixed(defBytes);
    const etag = `"tpl-${contentDigest.slice(7, 39)}"`;
    const response: CatalogDownloadResponse = {
      id: entry.item.id,
      version: entry.item.version,
      license: structuredClone(entry.item.license),
      allowedActions: [...entry.item.allowedActions],
      definition: structuredClone(entry.definition),
      contentDigest,
    };
    return { response, etag };
  }

  private parseCursorSeq(cursor: string): number {
    if (cursor === "expired") {
      throw new AppError("CURSOR_EXPIRED", "Sync cursor expired; fetch full catalog snapshot.");
    }
    const m = /^cur_v(\d+)$/.exec(cursor.trim());
    if (!m) {
      throw new AppError("CURSOR_EXPIRED", `Unrecognized or expired sync cursor "${cursor}"; fetch full snapshot.`);
    }
    const seq = Number.parseInt(m[1]!, 10);
    const floor = Math.max(this.minRetainedSeq, this.catalogSeq - this.cursorRetentionWindow);
    if (seq < floor || seq > this.catalogSeq) {
      throw new AppError("CURSOR_EXPIRED", `Sync cursor "${cursor}" is expired (min retained cur_v${floor}); fetch full snapshot.`);
    }
    return seq;
  }

  private collectLatestDistributableEntries(): PublishedTemplateEntry[] {
    const list: PublishedTemplateEntry[] = [];
    for (const [id, ver] of this.latestVersionById.entries()) {
      if (this.isRevoked(id, ver)) continue;
      const entry = this.entriesById.get(id)?.get(ver);
      if (entry) list.push(entry);
    }
    return list.sort((a, b) => a.item.id.localeCompare(b.item.id));
  }

  private collectAllPublicIndexEntries(): PublishedTemplateEntry[] {
    const out: PublishedTemplateEntry[] = [...this.collectLatestDistributableEntries()];
    for (const entry of this.indexOnlyItems.values()) {
      if (!this.isRevoked(entry.item.id, entry.item.version)) out.push(entry);
    }
    return out.sort((a, b) => a.item.id.localeCompare(b.item.id));
  }

  /** 按包类型与筛选条件构建或命中缓存的签名分发包并写入 ObjectStore。 */
  async getOrBuildPackage(query: ManifestQuery): Promise<{
    manifest: DistributionManifest;
    etag: string;
    record: StoredPackageRecord;
  }> {
    const kind: PackageKind = query.kind ?? (query.cursor ? "delta_pack" : "full_catalog");
    let fromSeq = 0;
    if (query.cursor) {
      fromSeq = this.parseCursorSeq(query.cursor);
    }

    const cacheKey = JSON.stringify({
      seq: this.catalogSeq,
      keyId: this.activeKey.keyId,
      kind,
      cursor: query.cursor ?? null,
      country: query.country ?? null,
      category: query.category ?? null,
      lang: query.lang ?? null,
      id: query.id ?? null,
      version: query.version ?? null,
    });

    const cached = this.manifestCache.get(cacheKey);
    if (cached) {
      const rec = this.packagesById.get(cached.manifest.packageId);
      if (rec) {
        return { manifest: structuredClone(cached.manifest), etag: cached.etag, record: rec };
      }
    }

    let entries: PublishedTemplateEntry[] = [];
    let packageId = "";
    let packageVersion = `${this.catalogSeq}.0.0`;
    let previousVersion: string | null = null;

    switch (kind) {
      case "public_index":
        entries = this.collectAllPublicIndexEntries();
        packageId = `pkg_public_index_v${this.catalogSeq}`;
        break;
      case "full_catalog":
        entries = this.collectLatestDistributableEntries();
        packageId = `pkg_full_catalog_v${this.catalogSeq}`;
        break;
      case "single_template": {
        if (!query.id) throw new AppError("BAD_REQUEST", "single_template package requires id parameter.");
        const indexOnly = this.indexOnlyItems.get(query.id);
        if (indexOnly) {
          throw new AppError("LICENSE_RESTRICTED", `Resource "${query.id}" is index-only and cannot be packaged.`);
        }
        const ver = query.version ?? this.latestVersionById.get(query.id);
        if (!ver) throw new AppError("NOT_FOUND", `Template "${query.id}" not found.`);
        if (this.isRevoked(query.id, ver)) {
          throw new AppError("RESOURCE_REVOKED", `Template "${query.id}@${ver}" has been revoked.`);
        }
        const entry = this.entriesById.get(query.id)?.get(ver);
        if (!entry) throw new AppError("NOT_FOUND", `Template "${query.id}@${ver}" not found.`);
        entries = [entry];
        packageId = `pkg_tpl_${query.id}_${ver.replace(/[^A-Za-z0-9._-]/g, "_")}`;
        packageVersion = ver;
        break;
      }
      case "jurisdiction_pack": {
        if (!query.country) throw new AppError("BAD_REQUEST", "jurisdiction_pack requires country parameter.");
        const cc = query.country.trim().toUpperCase();
        entries = this.collectLatestDistributableEntries().filter(
          (e) => e.item.country.toUpperCase() === cc || e.item.country.toUpperCase() === "GLOBAL",
        );
        packageId = `pkg_country_${cc}_v${this.catalogSeq}`;
        break;
      }
      case "category_pack": {
        if (!query.category) throw new AppError("BAD_REQUEST", "category_pack requires category parameter.");
        const cat = query.category.trim().toLowerCase();
        entries = this.collectLatestDistributableEntries().filter((e) => e.item.category.toLowerCase() === cat);
        packageId = `pkg_category_${cat.replace(/[^a-z0-9_-]/g, "_")}_v${this.catalogSeq}`;
        break;
      }
      case "locale_pack": {
        if (!query.lang) throw new AppError("BAD_REQUEST", "locale_pack requires lang parameter.");
        const lang = query.lang.trim().toLowerCase();
        entries = this.collectLatestDistributableEntries().filter(
          (e) =>
            e.item.lang.toLowerCase() === lang ||
            e.definition?.supportedLocales.some((l) => l.toLowerCase() === lang),
        );
        packageId = `pkg_locale_${lang.replace(/[^a-z0-9_-]/g, "_")}_v${this.catalogSeq}`;
        break;
      }
      case "delta_pack": {
        if (!query.cursor) throw new AppError("BAD_REQUEST", "delta_pack requires cursor parameter.");
        previousVersion = String(fromSeq);
        const changedIds = new Set<string>();
        for (const ev of this.changeLog) {
          if (ev.catalogSeq > fromSeq && ev.kind === "PUBLISHED") {
            changedIds.add(ev.resourceId);
          }
        }
        entries = this.collectLatestDistributableEntries().filter((e) => changedIds.has(e.item.id));
        packageId = `pkg_delta_v${fromSeq}_to_v${this.catalogSeq}`;
        break;
      }
      case "revocation_list":
        entries = [];
        packageId = `pkg_revocations_v${this.catalogSeq}`;
        break;
    }

    const nowMs = this.nowMs();
    const built: BuiltDistributionPackage = await buildDistributionPackage({
      packageId,
      packageKind: kind,
      packageVersion,
      catalogVersion: this.currentCatalogVersion,
      previousVersion,
      minimumClientVersion: this.minimumClientVersion,
      publisher: this.publisher,
      source: this.source,
      generatedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + this.packageTtlSeconds * 1000).toISOString(),
      nextCursor: this.currentCursor,
      entries,
      revokedItems: this.listRevocations(),
      signingKey: this.activeKey,
    });

    const objectKey = publicPackageKey(built.manifest.packageId, built.manifest.packageVersion);
    try {
      await this.objects.put(objectKey, built.payloadBytes, {
        contentType: "application/json; charset=utf-8",
        sha256Hex: built.manifest.contentDigest.replace(/^sha256:/, ""),
      });
    } catch (err) {
      if (isFileStorageUnavailable(err)) {
        throw new AppError(FILE_STORAGE_UNAVAILABLE, "Durable R2 file storage is unavailable for package distribution.", { status: 503 });
      }
      throw new AppError("SERVICE_UNAVAILABLE", "Failed to store distribution package in object storage.", { status: 503 });
    }

    const record: StoredPackageRecord = {
      packageId: built.manifest.packageId,
      packageKind: built.manifest.packageKind,
      packageVersion: built.manifest.packageVersion,
      catalogVersion: built.manifest.catalogVersion,
      objectKey,
      etag: built.etag,
      contentLength: built.manifest.contentLength,
      contentDigest: built.manifest.contentDigest,
      manifest: built.manifest,
      filters: {
        country: query.country,
        category: query.category,
        lang: query.lang,
        id: query.id,
        version: query.version,
      },
    };
    this.packagesById.set(record.packageId, record);
    this.manifestCache.set(cacheKey, { manifest: built.manifest, etag: built.etag });

    return { manifest: structuredClone(built.manifest), etag: built.etag, record };
  }

  getStoredPackage(packageId: string): StoredPackageRecord | null {
    return this.packagesById.get(packageId) ?? null;
  }

  listStoredPackages(options: { kind?: PackageKind; cursor?: string; limit?: number } = {}): {
    items: DistributionManifest[];
    nextCursor?: string;
    etag: string;
  } {
    let list = [...this.packagesById.values()].map((r) => structuredClone(r.manifest));
    if (options.kind) list = list.filter((m) => m.packageKind === options.kind);
    list.sort((a, b) => a.packageId.localeCompare(b.packageId));
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    const start = options.cursor ? Number.parseInt(options.cursor, 10) || 0 : 0;
    const page = list.slice(start, start + limit);
    const nextCursor = start + limit < list.length ? String(start + limit) : undefined;
    return {
      items: page,
      ...(nextCursor ? { nextCursor } : {}),
      etag: `W/"packages-v${this.catalogSeq}-${list.length}"`,
    };
  }

  /** 流式/分片打开包对象下载（优先调用 R2/ObjectStore.getStream 避免大包全量缓冲）。 */
  async openPackageStream(
    packageId: string,
    range?: ByteRange,
  ): Promise<{ record: StoredPackageRecord; stream: StreamObjectResult } | null> {
    const rec = this.packagesById.get(packageId);
    if (!rec) return null;
    if (this.objects.getStream) {
      const s = await this.objects.getStream(rec.objectKey, range);
      if (!s) return null;
      return { record: rec, stream: s };
    }
    const got = await this.objects.get(rec.objectKey);
    if (!got) return null;
    const totalSize = got.bytes.byteLength;
    const offset = range ? Math.max(0, range.offset) : 0;
    const length = range?.length !== undefined ? Math.min(range.length, totalSize - offset) : totalSize - offset;
    const slice = got.bytes.slice(offset, offset + Math.max(0, length));
    return {
      record: rec,
      stream: {
        stream: new ReadableStream<Uint8Array>({
          start(c) {
            if (slice.byteLength > 0) c.enqueue(slice);
            c.close();
          },
        }),
        totalSize,
        offset,
        length: slice.byteLength,
        contentType: got.contentType,
        etag: rec.etag,
      },
    };
  }
}
