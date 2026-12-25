// 六类文件存储边界与前缀隔离：
// 1. public_template_asset   -> public/templates/... | public/packages/...
// 2. contribution_quarantine -> quarantine/contributions/...
// 3. formal_case_material    -> tenants/... | t/...
// 4. simulation_practice     -> ephemeral/simulations/... (零正式持久化)
// 5. temp_staging            -> temp/staging/...
// 6. ops_backup              -> ops/backups/...

import type { ByteRange, ObjectStore, RangeObjectResult, StreamObjectResult } from "./ports.ts";

export const STORAGE_ZONES = [
  "public_template_asset",
  "contribution_quarantine",
  "formal_case_material",
  "simulation_practice",
  "temp_staging",
  "ops_backup",
] as const;
export type StorageZone = (typeof STORAGE_ZONES)[number];

export type StorageActorKind =
  | "anonymous"
  | "applicant"
  | "contributor"
  | "platform_reviewer"
  | "intake_reviewer"
  | "publisher_system"
  | "ops_admin";

const SAFE_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** 校验并清理单个路径段，严格拒绝目录穿越（..）、绝对路径、反斜杠与控制字符。 */
export function assertSafeKeySegment(segment: string, label = "segment"): string {
  if (typeof segment !== "string" || segment.length === 0) {
    throw new Error(`INVALID_STORAGE_KEY_SEGMENT:${label}`);
  }
  const lower = segment.toLowerCase();
  if (
    segment === "." ||
    segment === ".." ||
    segment.includes("..") ||
    segment.includes("/") ||
    segment.includes("\\") ||
    segment.includes("\0") ||
    lower.includes("%2e") ||
    lower.includes("%2f") ||
    lower.includes("%5c") ||
    !SAFE_SEGMENT_RE.test(segment)
  ) {
    throw new Error(`UNSAFE_STORAGE_KEY_SEGMENT:${label}`);
  }
  return segment;
}

export function isSafeObjectKey(key: string): boolean {
  if (typeof key !== "string" || key.length === 0 || key.length > 512) return false;
  if (key.startsWith("/") || key.endsWith("/") || key.includes("\\") || key.includes("\0")) return false;
  const lower = key.toLowerCase();
  if (lower.includes("%2e") || lower.includes("%2f") || lower.includes("%5c")) return false;
  const parts = key.split("/");
  return parts.every((p) => p.length > 0 && p !== "." && p !== ".." && !p.includes(".."));
}

export function publicTemplateAssetKey(templateId: string, version: string, assetName: string): string {
  return `public/templates/${assertSafeKeySegment(templateId, "templateId")}/${assertSafeKeySegment(version, "version")}/${assertSafeKeySegment(assetName, "assetName")}`;
}

export function publicPackageKey(packageId: string, packageVersion: string): string {
  return `public/packages/${assertSafeKeySegment(packageId, "packageId")}/${assertSafeKeySegment(packageVersion, "packageVersion")}.a2apkg.json`;
}

export function contributionQuarantineKey(contributionId: string, revision: number, objectId: string): string {
  if (!Number.isInteger(revision) || revision < 1) throw new Error("INVALID_REVISION");
  return `quarantine/contributions/${assertSafeKeySegment(contributionId, "contributionId")}/rev-${revision}/${assertSafeKeySegment(objectId, "objectId")}`;
}

export function formalCaseMaterialKey(tenantId: string, caseId: string, attachmentId: string): string {
  return `tenants/${assertSafeKeySegment(tenantId, "tenantId")}/cases/${assertSafeKeySegment(caseId, "caseId")}/attachments/${assertSafeKeySegment(attachmentId, "attachmentId")}`;
}

export function simulationEphemeralKey(sessionId: string, objectId: string): string {
  return `ephemeral/simulations/${assertSafeKeySegment(sessionId, "sessionId")}/${assertSafeKeySegment(objectId, "objectId")}`;
}

export function tempStagingKey(scopeId: string, objectId: string): string {
  return `temp/staging/${assertSafeKeySegment(scopeId, "scopeId")}/${assertSafeKeySegment(objectId, "objectId")}`;
}

export function opsBackupKey(snapshotId: string, objectId: string): string {
  return `ops/backups/${assertSafeKeySegment(snapshotId, "snapshotId")}/${assertSafeKeySegment(objectId, "objectId")}`;
}

/** 按物理前缀分类对象所属存储分区；路径不安全或前缀未知时返回 null。 */
export function classifyStorageZone(key: string): StorageZone | null {
  if (!isSafeObjectKey(key)) return null;
  if (key.startsWith("public/templates/") || key.startsWith("public/packages/")) return "public_template_asset";
  if (key.startsWith("quarantine/contributions/")) return "contribution_quarantine";
  if (key.startsWith("tenants/") || key.startsWith("t/")) return "formal_case_material";
  if (key.startsWith("ephemeral/simulations/")) return "simulation_practice";
  if (key.startsWith("temp/staging/")) return "temp_staging";
  if (key.startsWith("ops/backups/")) return "ops_backup";
  return null;
}

/** 六类存储边界权限矩阵检查。未显式允许的操作默认拒绝。 */
export function canActorAccessZone(
  zone: StorageZone,
  actor: StorageActorKind,
  op: "read" | "write" | "delete",
): boolean {
  switch (zone) {
    case "public_template_asset":
      if (op === "read") return true;
      return actor === "publisher_system" || actor === "ops_admin";
    case "contribution_quarantine":
      if (op === "write") return actor === "contributor" || actor === "publisher_system";
      if (op === "read") return actor === "platform_reviewer" || actor === "publisher_system" || actor === "ops_admin";
      return actor === "platform_reviewer" || actor === "publisher_system" || actor === "ops_admin";
    case "formal_case_material":
      if (op === "read") return actor === "applicant" || actor === "intake_reviewer";
      if (op === "write") return actor === "applicant";
      return actor === "ops_admin";
    case "simulation_practice":
      // 模拟练习资源严禁写入或删除正式持久化存储，只能在独立临时内存中流转。
      return false;
    case "temp_staging":
      return actor === "publisher_system" || actor === "ops_admin";
    case "ops_backup":
      return actor === "ops_admin";
  }
}

export class StorageZoneViolationError extends Error {
  readonly code = "STORAGE_ZONE_VIOLATION";
  readonly zone: StorageZone | null;
  constructor(message: string, zone: StorageZone | null) {
    super(message);
    this.name = "StorageZoneViolationError";
    this.zone = zone;
  }
}

/**
 * 分区守卫存储包装器：强制所有对象读写归属六类边界之一，
 * 拒绝目录穿越键、拒绝模拟练习写入正式存储（TH-004）、并强制按角色授权。
 */
export class ZoneEnforcedObjectStore implements ObjectStore {
  private readonly inner: ObjectStore;
  private readonly actor: StorageActorKind;

  constructor(inner: ObjectStore, actor: StorageActorKind) {
    this.inner = inner;
    this.actor = actor;
  }

  private guard(key: string, op: "read" | "write" | "delete"): StorageZone {
    const zone = classifyStorageZone(key);
    if (!zone) {
      throw new StorageZoneViolationError(`Key "${key}" does not belong to any valid storage zone.`, null);
    }
    if (zone === "simulation_practice") {
      throw new StorageZoneViolationError("Simulation practice assets must never be persisted to formal storage.", zone);
    }
    if (!canActorAccessZone(zone, this.actor, op)) {
      throw new StorageZoneViolationError(`Actor "${this.actor}" is not allowed to ${op} zone "${zone}".`, zone);
    }
    return zone;
  }

  async put(key: string, bytes: Uint8Array, options?: { contentType?: string; sha256Hex?: string }): Promise<void> {
    this.guard(key, "write");
    await this.inner.put(key, bytes, options);
  }

  async get(key: string): Promise<{ bytes: Uint8Array; contentType?: string } | null> {
    this.guard(key, "read");
    return this.inner.get(key);
  }

  async getRange(key: string, range: ByteRange): Promise<RangeObjectResult | null> {
    this.guard(key, "read");
    if (this.inner.getRange) return this.inner.getRange(key, range);
    const full = await this.inner.get(key);
    if (!full) return null;
    const totalSize = full.bytes.byteLength;
    const offset = Math.max(0, Math.floor(range.offset));
    if (offset >= totalSize && totalSize > 0) return null;
    const length = Math.min(range.length ?? totalSize - offset, Math.max(0, totalSize - offset));
    return {
      bytes: full.bytes.slice(offset, offset + length),
      totalSize,
      offset,
      length,
      contentType: full.contentType,
    };
  }

  async getStream(key: string, range?: ByteRange): Promise<StreamObjectResult | null> {
    this.guard(key, "read");
    if (this.inner.getStream) return this.inner.getStream(key, range);
    const r = await this.getRange(key, range ?? { offset: 0 });
    if (!r) return null;
    const bytes = r.bytes;
    return {
      stream: new ReadableStream<Uint8Array>({
        start(c) {
          if (bytes.byteLength > 0) c.enqueue(bytes);
          c.close();
        },
      }),
      totalSize: r.totalSize,
      offset: r.offset,
      length: r.length,
      contentType: r.contentType,
      etag: r.etag,
    };
  }

  async head(key: string): Promise<{ size: number; uploadedAt: number; sha256Hex?: string } | null> {
    this.guard(key, "read");
    return this.inner.head(key);
  }

  async delete(key: string): Promise<void> {
    this.guard(key, "delete");
    await this.inner.delete(key);
  }

  async list(prefix: string): Promise<{ key: string; uploadedAt: number; size: number }[]> {
    const sampleKey = prefix.endsWith("/") ? `${prefix}probe` : `${prefix}/probe`;
    this.guard(sampleKey, "read");
    return this.inner.list(prefix);
  }
}

/**
 * 独立模拟练习零副作用临时存储：严格只存在会话内存，清空后零残留，绝不接触正式 ObjectStore（TH-004）。
 */
export class SimulationEphemeralStore {
  private readonly items = new Map<string, { bytes: Uint8Array; contentType?: string; createdAt: number }>();
  private readonly now: () => number;

  constructor(now: () => number = () => Math.floor(Date.now() / 1000)) {
    this.now = now;
  }

  put(sessionId: string, objectId: string, bytes: Uint8Array, contentType?: string): string {
    const key = simulationEphemeralKey(sessionId, objectId);
    this.items.set(key, { bytes: bytes.slice(), contentType, createdAt: this.now() });
    return key;
  }

  get(sessionId: string, objectId: string): { bytes: Uint8Array; contentType?: string } | null {
    const key = simulationEphemeralKey(sessionId, objectId);
    const hit = this.items.get(key);
    return hit ? { bytes: hit.bytes.slice(), contentType: hit.contentType } : null;
  }

  clearSession(sessionId: string): number {
    const prefix = `ephemeral/simulations/${assertSafeKeySegment(sessionId, "sessionId")}/`;
    let removed = 0;
    for (const k of [...this.items.keys()]) {
      if (k.startsWith(prefix)) {
        this.items.delete(k);
        removed++;
      }
    }
    return removed;
  }

  get size(): number {
    return this.items.size;
  }
}
