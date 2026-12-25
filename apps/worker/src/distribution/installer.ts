// 14 步离线导入验签与原子切换安装器（EX-04 / EX-05 / EX-06 / EX-14）：
//   1. READ_MANIFEST
//   2. VERIFY_SOURCE
//   3. VERIFY_FORMAT_AND_CLIENT_VERSION
//   4. VERIFY_TRUST_ROOT_AND_SIGNATURE
//   5. VERIFY_CONTENT_LENGTH
//   6. VERIFY_SHA256_DIGEST
//   7. VERIFY_STRUCTURE_AND_PATH_SAFETY
//   8. VERIFY_FILE_TYPES_AND_LIMITS
//   9. VERIFY_LICENSES
//  10. VERIFY_REVOCATION_AND_EXPIRY
//  11. GENERATE_PREVIEW_SUMMARY
//  12. WRITE_STAGING
//  13. ATOMIC_SWAP
//  14. RETURN_RESULT
// 任何一步失败立即回滚暂存区，100% 保持当前可用模板库完好无损！

import {
  AppError,
  type CatalogResourceItem,
  type DistributionManifest,
  type FormDefinitionSpec,
  type RevocationTombstone,
  type TemplateLicense,
} from "@a2aform/contracts";
import {
  base64ToBytes,
  constantTimeEqual,
  sha256Prefixed,
  verifyDistributionManifestSignature,
  type KeyRotationCertificate,
  type TrustRootStore,
} from "./crypto.ts";
import {
  PACKAGE_FORMAT_VERSION,
  REQUIRED_PACKAGE_DIRECTORIES,
  isLicenseDistributable,
  type PackageArchiveEntry,
  type SerializedPackageArchive,
} from "./package-format.ts";
import type { InstalledTemplateRecord, SelfHostedCatalogStore } from "./local-store.ts";

export const INSTALL_STEP_NAMES = [
  "READ_MANIFEST",
  "VERIFY_SOURCE",
  "VERIFY_FORMAT_AND_CLIENT_VERSION",
  "VERIFY_TRUST_ROOT_AND_SIGNATURE",
  "VERIFY_CONTENT_LENGTH",
  "VERIFY_SHA256_DIGEST",
  "VERIFY_STRUCTURE_AND_PATH_SAFETY",
  "VERIFY_FILE_TYPES_AND_LIMITS",
  "VERIFY_LICENSES",
  "VERIFY_REVOCATION_AND_EXPIRY",
  "GENERATE_PREVIEW_SUMMARY",
  "WRITE_STAGING",
  "ATOMIC_SWAP",
  "RETURN_RESULT",
] as const;
export type InstallStepName = (typeof INSTALL_STEP_NAMES)[number];

export interface InstallStepResult {
  step: number;
  name: InstallStepName;
  ok: boolean;
  detail?: string;
}

export interface InstallPreviewSummary {
  packageId: string;
  packageKind: DistributionManifest["packageKind"];
  packageVersion: string;
  catalogVersion: string;
  addedTemplates: string[];
  updatedTemplates: string[];
  revokedResources: string[];
  preservedLocalForks: string[];
  preservedInstances: string[];
  licenses: string[];
}

export interface InstallPackageOptions {
  store: SelfHostedCatalogStore;
  trustRoot: TrustRootStore;
  keyChain?: readonly KeyRotationCertificate[];
  clientVersion?: string;
  allowedSourceOrigins?: readonly string[];
  maxPackageBytes?: number;
  maxEntryCount?: number;
  maxEntryBytes?: number;
  dryRun?: boolean;
  nowMs?: number;
  /** 可选故障注入钩子（仅用于验证暂存区写入或切换异常时 100% 自动回滚）。 */
  injectFaultAtStep?: "WRITE_STAGING" | "ATOMIC_SWAP";
}

export interface InstallPackageResult {
  ok: true;
  status: "PREVIEW_ONLY" | "INSTALLED";
  previousCatalogVersion: string | null;
  activeCatalogVersion: string | null;
  activeGeneration: number;
  preview: InstallPreviewSummary;
  steps: InstallStepResult[];
  installedAt: string;
}

export interface InstallPackageInput {
  manifest: DistributionManifest | string;
  payloadBytes: Uint8Array;
  etag?: string;
}

const DEFAULT_MAX_PACKAGE_BYTES = 50 * 1024 * 1024;
const DEFAULT_MAX_ENTRY_COUNT = 5000;
const DEFAULT_MAX_ENTRY_BYTES = 10 * 1024 * 1024;
const ALLOWED_EXTENSIONS = new Set([".json", ".txt", ".md", ".pdf", ".png", ".jpg", ".jpeg"]);
const ALLOWED_MEDIA_TYPES = new Set([
  "application/json",
  "text/plain",
  "text/markdown",
  "application/pdf",
  "image/png",
  "image/jpeg",
]);
const FORBIDDEN_EXTENSIONS_RE = /\.(js|mjs|cjs|ts|tsx|jsx|sh|bash|zsh|exe|dll|so|dylib|wasm|bat|cmd|ps1|vbs|py|rb|php|html|htm|svg)$/i;
const FORBIDDEN_CONTENT_RE = /<script\b|javascript:|eval\s*\(|new\s+Function\s*\(|Function\s*\(/i;
const FORBIDDEN_KEYS_RE = /"(applicantId|caseId|sessionCookie|accessToken|tenantSecret|internalWebhookUrl|privateKey|password)"\s*:/i;

function parseSemver(v: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(v.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareSemver(a: string, b: string): number | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa[i]! !== pb[i]!) return pa[i]! - pb[i]!;
  }
  return 0;
}

function isSafeArchiveEntryPath(path: string): boolean {
  if (!path || path.length > 260) return false;
  if (path.startsWith("/") || path.endsWith("/") || path.includes("\\") || path.includes("\0")) return false;
  if (/^[A-Za-z]:/.test(path)) return false;
  const lower = path.toLowerCase();
  if (lower.includes("%2e") || lower.includes("%2f") || lower.includes("%5c")) return false;
  const segments = path.split("/");
  if (segments.some((s) => s.length === 0 || s === "." || s === ".." || s.includes(".."))) return false;
  if (FORBIDDEN_EXTENSIONS_RE.test(path)) return false;
  return (
    path === "manifest.json" ||
    REQUIRED_PACKAGE_DIRECTORIES.some((dir) => path.startsWith(dir))
  );
}

function getExtension(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot >= 0 ? path.slice(dot).toLowerCase() : "";
}

function entryToBytes(entry: PackageArchiveEntry): Uint8Array {
  if (entry.encoding === "base64") return base64ToBytes(entry.content);
  return new TextEncoder().encode(entry.content);
}

interface ParsedTemplateFile {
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
  allowedActions: CatalogResourceItem["allowedActions"];
  updatedAt: string;
  definition: FormDefinitionSpec;
}

/**
 * 14 步离线导入与原子安装器：
 * 任意校验、写入或切换失败立即抛出 AppError 并回滚暂存区，保证当前已安装模板库毫发无损。
 */
export async function installDistributionPackage(
  input: InstallPackageInput,
  options: InstallPackageOptions,
): Promise<InstallPackageResult> {
  const steps: InstallStepResult[] = [];
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const clientVersion = options.clientVersion ?? "1.0.0";
  const maxPackageBytes = options.maxPackageBytes ?? DEFAULT_MAX_PACKAGE_BYTES;
  const maxEntryCount = options.maxEntryCount ?? DEFAULT_MAX_ENTRY_COUNT;
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;

  const pass = (step: number, name: InstallStepName, detail?: string) => {
    steps.push({ step, name, ok: true, detail });
  };
  const fail: (step: number, name: InstallStepName, code: string, message: string) => never = (
    step,
    name,
    code,
    message,
  ) => {
    steps.push({ step, name, ok: false, detail: message });
    throw new AppError(code, `[Step ${step}:${name}] ${message}`);
  };

  // --- Step 1: READ_MANIFEST ---
  let manifest: DistributionManifest;
  try {
    manifest = typeof input.manifest === "string" ? (JSON.parse(input.manifest) as DistributionManifest) : input.manifest;
  } catch {
    fail(1, "READ_MANIFEST", "VALIDATION_ERROR", "Manifest JSON is malformed.");
  }
  if (!manifest || typeof manifest !== "object" || !manifest.packageId || !manifest.keyId || !manifest.signature) {
    fail(1, "READ_MANIFEST", "VALIDATION_ERROR", "Manifest is missing required fields.");
  }
  pass(1, "READ_MANIFEST", `packageId=${manifest.packageId}`);

  // --- Step 2: VERIFY_SOURCE ---
  let sourceOrigin: string;
  try {
    const u = new URL(manifest.source);
    if (u.protocol !== "https:") {
      fail(2, "VERIFY_SOURCE", "VALIDATION_ERROR", "Package source must use HTTPS.");
    }
    sourceOrigin = u.origin;
  } catch {
    fail(2, "VERIFY_SOURCE", "VALIDATION_ERROR", "Package source URL is invalid.");
  }
  if (options.allowedSourceOrigins && options.allowedSourceOrigins.length > 0 && !options.allowedSourceOrigins.includes(sourceOrigin)) {
    fail(2, "VERIFY_SOURCE", "FORBIDDEN", `Package source origin "${sourceOrigin}" is not in trusted source allowlist.`);
  }
  if (!manifest.publisher || manifest.publisher.trim().length === 0) {
    fail(2, "VERIFY_SOURCE", "VALIDATION_ERROR", "Package publisher is required.");
  }
  pass(2, "VERIFY_SOURCE", sourceOrigin);

  // --- Step 3: VERIFY_FORMAT_AND_CLIENT_VERSION ---
  if (manifest.formatVersion !== PACKAGE_FORMAT_VERSION) {
    fail(3, "VERIFY_FORMAT_AND_CLIENT_VERSION", "INCOMPATIBLE_PACKAGE_VERSION", `Unsupported formatVersion: ${String(manifest.formatVersion)}`);
  }
  const schemaVer = parseSemver(manifest.schemaVersion);
  if (!schemaVer || schemaVer[0] !== 1) {
    fail(3, "VERIFY_FORMAT_AND_CLIENT_VERSION", "INCOMPATIBLE_PACKAGE_VERSION", `Unsupported schema major version: ${manifest.schemaVersion}`);
  }
  const cmp = compareSemver(clientVersion, manifest.minimumClientVersion);
  if (cmp === null || cmp < 0) {
    fail(
      3,
      "VERIFY_FORMAT_AND_CLIENT_VERSION",
      "INCOMPATIBLE_PACKAGE_VERSION",
      `Client version ${clientVersion} is lower than required minimumClientVersion ${manifest.minimumClientVersion}.`,
    );
  }
  const activeSnap = options.store.getActiveSnapshot();
  if (manifest.packageKind === "delta_pack") {
    if (!manifest.previousVersion) {
      fail(3, "VERIFY_FORMAT_AND_CLIENT_VERSION", "INCOMPATIBLE_PACKAGE_VERSION", "Delta pack requires previousVersion.");
    }
    if (activeSnap.localCatalogVersion && manifest.previousVersion !== activeSnap.localCatalogVersion) {
      fail(
        3,
        "VERIFY_FORMAT_AND_CLIENT_VERSION",
        "INCOMPATIBLE_PACKAGE_VERSION",
        `Delta previousVersion (${manifest.previousVersion}) does not match installed version (${activeSnap.localCatalogVersion}).`,
      );
    }
  }
  pass(3, "VERIFY_FORMAT_AND_CLIENT_VERSION", `client=${clientVersion} >= min=${manifest.minimumClientVersion}`);

  // --- Step 4: VERIFY_TRUST_ROOT_AND_SIGNATURE ---
  const sigRes = await verifyDistributionManifestSignature(manifest, options.trustRoot, options.keyChain, nowMs);
  if (!sigRes.ok) {
    fail(4, "VERIFY_TRUST_ROOT_AND_SIGNATURE", "SIGNATURE_INVALID", `Manifest signature verification failed: ${sigRes.reason}`);
  }
  pass(4, "VERIFY_TRUST_ROOT_AND_SIGNATURE", `keyId=${sigRes.keyId},chain=${sigRes.chainLength}`);

  // --- Step 5: VERIFY_CONTENT_LENGTH ---
  if (manifest.contentLength < 0 || manifest.contentLength > maxPackageBytes || input.payloadBytes.byteLength > maxPackageBytes) {
    fail(5, "VERIFY_CONTENT_LENGTH", "PAYLOAD_TOO_LARGE", `Package exceeds max allowed size (${maxPackageBytes} bytes).`);
  }
  if (input.payloadBytes.byteLength !== manifest.contentLength) {
    fail(
      5,
      "VERIFY_CONTENT_LENGTH",
      "DIGEST_MISMATCH",
      `Content length mismatch: expected ${manifest.contentLength}, got ${input.payloadBytes.byteLength}.`,
    );
  }
  pass(5, "VERIFY_CONTENT_LENGTH", `${input.payloadBytes.byteLength} bytes`);

  // --- Step 6: VERIFY_SHA256_DIGEST ---
  const actualDigest = await sha256Prefixed(input.payloadBytes);
  if (!constantTimeEqual(actualDigest, manifest.contentDigest)) {
    fail(6, "VERIFY_SHA256_DIGEST", "DIGEST_MISMATCH", `SHA-256 mismatch: expected ${manifest.contentDigest}, got ${actualDigest}.`);
  }
  pass(6, "VERIFY_SHA256_DIGEST", actualDigest);

  // --- Step 7: VERIFY_STRUCTURE_AND_PATH_SAFETY ---
  let archive: SerializedPackageArchive;
  try {
    const rawText = new TextDecoder("utf-8", { fatal: true }).decode(input.payloadBytes);
    archive = JSON.parse(rawText) as SerializedPackageArchive;
  } catch {
    fail(7, "VERIFY_STRUCTURE_AND_PATH_SAFETY", "VALIDATION_ERROR", "Package archive payload is not valid UTF-8 JSON.");
  }
  if (!archive || archive.archiveFormat !== "a2aform.archive.v1" || !archive.entries || typeof archive.entries !== "object") {
    fail(7, "VERIFY_STRUCTURE_AND_PATH_SAFETY", "VALIDATION_ERROR", "Package archive envelope is invalid.");
  }
  for (const dir of REQUIRED_PACKAGE_DIRECTORIES) {
    if (!Array.isArray(archive.directories) || !archive.directories.includes(dir)) {
      fail(7, "VERIFY_STRUCTURE_AND_PATH_SAFETY", "VALIDATION_ERROR", `Missing required package directory metadata: ${dir}`);
    }
  }
  const entryKeys = Object.keys(archive.entries);
  if (!archive.entries["checksums/sha256sums.json"] || !archive.entries["revocations/tombstones.json"]) {
    fail(7, "VERIFY_STRUCTURE_AND_PATH_SAFETY", "VALIDATION_ERROR", "Missing required checksums/ or revocations/ entries.");
  }
  let expectedSums: Record<string, string>;
  try {
    expectedSums = JSON.parse(archive.entries["checksums/sha256sums.json"].content) as Record<string, string>;
  } catch {
    fail(7, "VERIFY_STRUCTURE_AND_PATH_SAFETY", "VALIDATION_ERROR", "checksums/sha256sums.json is invalid.");
  }

  for (const entryPath of entryKeys) {
    const entry = archive.entries[entryPath]!;
    if (entry.path !== entryPath || !isSafeArchiveEntryPath(entryPath)) {
      fail(7, "VERIFY_STRUCTURE_AND_PATH_SAFETY", "VALIDATION_ERROR", `Unsafe or executable archive entry path rejected: ${entryPath}`);
    }
    const bytes = entryToBytes(entry);
    // 校验二进制与文本项均无可执行载荷与私有字段
    if (
      bytes.byteLength >= 2 &&
      ((bytes[0] === 0x4d && bytes[1] === 0x5a) ||
        (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) ||
        (bytes[0] === 0x23 && bytes[1] === 0x21))
    ) {
      fail(7, "VERIFY_STRUCTURE_AND_PATH_SAFETY", "UNSAFE_OUTBOUND_CONTENT", `Executable binary detected in entry ${entryPath}.`);
    }
    if (entry.encoding === "utf8") {
      if (FORBIDDEN_CONTENT_RE.test(entry.content)) {
        fail(7, "VERIFY_STRUCTURE_AND_PATH_SAFETY", "UNSAFE_OUTBOUND_CONTENT", `Executable script detected in entry ${entryPath}.`);
      }
      if (FORBIDDEN_KEYS_RE.test(entry.content)) {
        fail(7, "VERIFY_STRUCTURE_AND_PATH_SAFETY", "UNSAFE_OUTBOUND_CONTENT", `Forbidden private/credential key detected in ${entryPath}.`);
      }
    }
    const entryDigest = await sha256Prefixed(bytes);
    if (!constantTimeEqual(entryDigest, entry.sha256)) {
      fail(7, "VERIFY_STRUCTURE_AND_PATH_SAFETY", "DIGEST_MISMATCH", `Entry checksum mismatch on ${entryPath}.`);
    }
    if (entryPath !== "checksums/sha256sums.json") {
      const listedSum = expectedSums[entryPath];
      if (!listedSum || !constantTimeEqual(listedSum, entryDigest)) {
        fail(7, "VERIFY_STRUCTURE_AND_PATH_SAFETY", "DIGEST_MISMATCH", `Entry ${entryPath} missing or mismatched in checksums/sha256sums.json.`);
      }
    }
  }
  pass(7, "VERIFY_STRUCTURE_AND_PATH_SAFETY", `${entryKeys.length} safe verified entries`);

  // --- Step 8: VERIFY_FILE_TYPES_AND_LIMITS ---
  if (entryKeys.length > maxEntryCount) {
    fail(8, "VERIFY_FILE_TYPES_AND_LIMITS", "PAYLOAD_TOO_LARGE", `Package entry count (${entryKeys.length}) exceeds limit (${maxEntryCount}).`);
  }
  for (const entryPath of entryKeys) {
    const entry = archive.entries[entryPath]!;
    const ext = getExtension(entryPath);
    if (!ALLOWED_EXTENSIONS.has(ext) || !ALLOWED_MEDIA_TYPES.has(entry.mediaType)) {
      fail(8, "VERIFY_FILE_TYPES_AND_LIMITS", "UNSUPPORTED_MEDIA_TYPE", `Disallowed entry type ${entry.mediaType} at ${entryPath}.`);
    }
    if (entry.sizeBytes > maxEntryBytes) {
      fail(8, "VERIFY_FILE_TYPES_AND_LIMITS", "PAYLOAD_TOO_LARGE", `Entry ${entryPath} exceeds size limit (${maxEntryBytes} bytes).`);
    }
  }
  pass(8, "VERIFY_FILE_TYPES_AND_LIMITS", "all entry types & sizes within limits");

  // --- Step 9: VERIFY_LICENSES ---
  const parsedTemplates: ParsedTemplateFile[] = [];
  const parsedIndexItems: CatalogResourceItem[] = [];
  const assetsByTemplate = new Map<string, Record<string, { mediaType: string; bytes: Uint8Array; sha256: string }>>();

  for (const entryPath of entryKeys) {
    if (entryPath === "templates/_index.json") {
      const idx = JSON.parse(archive.entries[entryPath]!.content) as { items?: CatalogResourceItem[] };
      if (Array.isArray(idx.items)) parsedIndexItems.push(...idx.items);
      continue;
    }
    if (entryPath.startsWith("templates/")) {
      const tpl = JSON.parse(archive.entries[entryPath]!.content) as ParsedTemplateFile;
      const licEntry = archive.entries[`licenses/${tpl.id}.json`];
      if (!licEntry) {
        fail(9, "VERIFY_LICENSES", "LICENSE_RESTRICTED", `Template "${tpl.id}" missing licenses/${tpl.id}.json.`);
      }
      if (!isLicenseDistributable(tpl.license)) {
        fail(9, "VERIFY_LICENSES", "LICENSE_RESTRICTED", `Template "${tpl.id}" lacks valid redistribution/reuse license.`);
      }
      if (tpl.officialAffiliation !== false || tpl.license.officialIntakeAuthorized !== false) {
        fail(9, "VERIFY_LICENSES", "LICENSE_RESTRICTED", `Template "${tpl.id}" illegally asserts official intake authority.`);
      }
      parsedTemplates.push(tpl);
    }
    if (entryPath.startsWith("assets/")) {
      // assets/<templateId>/<version>/<assetName>
      const parts = entryPath.split("/");
      if (parts.length < 4) {
        fail(9, "VERIFY_LICENSES", "VALIDATION_ERROR", `Malformed asset path: ${entryPath}`);
      }
      const key = `${parts[1]}@${parts[2]}`;
      const assetName = parts.slice(3).join("/");
      const bucket = assetsByTemplate.get(key) ?? {};
      const e = archive.entries[entryPath]!;
      bucket[assetName] = { mediaType: e.mediaType, bytes: entryToBytes(e), sha256: e.sha256 };
      assetsByTemplate.set(key, bucket);
    }
  }
  pass(9, "VERIFY_LICENSES", `${parsedTemplates.length} licensed templates verified`);

  // --- Step 10: VERIFY_REVOCATION_AND_EXPIRY ---
  const expiresMs = Date.parse(manifest.expiresAt);
  if (!Number.isFinite(expiresMs) || nowMs > expiresMs) {
    fail(10, "VERIFY_REVOCATION_AND_EXPIRY", "VALIDATION_ERROR", `Package expired at ${manifest.expiresAt}.`);
  }
  const tombstoneDoc = JSON.parse(archive.entries["revocations/tombstones.json"]!.content) as {
    revokedItems?: RevocationTombstone[];
  };
  const allRevocations: RevocationTombstone[] = [...manifest.revokedItems];
  for (const t of tombstoneDoc.revokedItems ?? []) {
    if (!allRevocations.some((x) => x.resourceId === t.resourceId && x.version === t.version)) {
      allRevocations.push(t);
    }
  }
  const revokedKeys = new Set(allRevocations.map((r) => `${r.resourceId}@${r.version ?? "*"}`));
  for (const tpl of parsedTemplates) {
    if (
      revokedKeys.has(`${tpl.id}@*`) ||
      revokedKeys.has(`${tpl.id}@${tpl.version}`) ||
      options.store.isTemplateRevoked(tpl.id, tpl.version)
    ) {
      fail(10, "VERIFY_REVOCATION_AND_EXPIRY", "RESOURCE_REVOKED", `Package attempts to install revoked template ${tpl.id}@${tpl.version}.`);
    }
  }
  pass(10, "VERIFY_REVOCATION_AND_EXPIRY", `expiresAt=${manifest.expiresAt},revocations=${allRevocations.length}`);

  // --- Step 11: GENERATE_PREVIEW_SUMMARY ---
  const addedTemplates: string[] = [];
  const updatedTemplates: string[] = [];
  for (const tpl of parsedTemplates) {
    const existingRecommended = activeSnap.recommendedVersionById.get(tpl.id);
    if (!existingRecommended) addedTemplates.push(`${tpl.id}@${tpl.version}`);
    else if (existingRecommended !== tpl.version) updatedTemplates.push(`${tpl.id}:${existingRecommended}->${tpl.version}`);
  }
  const preview: InstallPreviewSummary = {
    packageId: manifest.packageId,
    packageKind: manifest.packageKind,
    packageVersion: manifest.packageVersion,
    catalogVersion: manifest.catalogVersion,
    addedTemplates,
    updatedTemplates,
    revokedResources: allRevocations.map((r) => `${r.resourceId}${r.version ? `@${r.version}` : ""}`),
    preservedLocalForks: [...options.store.localForks.keys()],
    preservedInstances: [...options.store.organizationInstances.keys()],
    licenses: [...manifest.licenses],
  };
  pass(11, "GENERATE_PREVIEW_SUMMARY", `added=${addedTemplates.length},updated=${updatedTemplates.length},revoked=${allRevocations.length}`);

  if (options.dryRun) {
    return {
      ok: true,
      status: "PREVIEW_ONLY",
      previousCatalogVersion: activeSnap.localCatalogVersion,
      activeCatalogVersion: activeSnap.localCatalogVersion,
      activeGeneration: activeSnap.generation,
      preview,
      steps,
      installedAt: nowIso,
    };
  }

  // --- Step 12: WRITE_STAGING ---
  const txId = `stg_${manifest.packageId}_${nowMs}`;
  const previousCatalogVersion = activeSnap.localCatalogVersion;
  try {
    const staged = options.store.beginStaging(txId);
    if (options.injectFaultAtStep === "WRITE_STAGING") {
      throw new AppError("SERVICE_UNAVAILABLE", "Simulated staging write failure.");
    }

    for (const item of parsedIndexItems) {
      staged.publicIndexItems.set(item.id, structuredClone(item));
    }

    for (const tpl of parsedTemplates) {
      const versionKey = `${tpl.id}@${tpl.version}`;
      const record: InstalledTemplateRecord = {
        ...tpl,
        assets: assetsByTemplate.get(versionKey) ?? {},
        installedAt: nowIso,
        packageId: manifest.packageId,
      };
      // 已安装不可变版本按 id@version 持久化，绝不覆盖旧版本与本地派生副本！
      staged.installedVersions.set(versionKey, record);
      staged.recommendedVersionById.set(tpl.id, tpl.version);
    }

    for (const tomb of allRevocations) {
      const rKey = `${tomb.resourceId}@${tomb.version ?? "*"}`;
      staged.revocations.set(rKey, structuredClone(tomb));
      // 停止新推荐，但保留 installedVersions 中的历史版本供旧申请回查
      const recVer = staged.recommendedVersionById.get(tomb.resourceId);
      if (recVer && (!tomb.version || tomb.version === recVer)) {
        staged.recommendedVersionById.delete(tomb.resourceId);
      }
      staged.publicIndexItems.delete(tomb.resourceId);
    }

    staged.remoteCatalogVersion = manifest.catalogVersion;
    if (
      manifest.packageKind === "full_catalog" ||
      manifest.packageKind === "delta_pack" ||
      manifest.packageKind === "revocation_list" ||
      !staged.localCatalogVersion
    ) {
      staged.localCatalogVersion = manifest.catalogVersion;
    }
    if (manifest.nextCursor) {
      staged.syncCursor = manifest.nextCursor;
    }
    staged.lastSyncedAt = nowIso;
    if (input.etag) {
      staged.packageEtags.set(manifest.packageId, input.etag);
    }
    pass(12, "WRITE_STAGING", `txId=${txId}`);

    // --- Step 13: ATOMIC_SWAP ---
    if (options.injectFaultAtStep === "ATOMIC_SWAP") {
      throw new AppError("SERVICE_UNAVAILABLE", "Simulated atomic swap failure.");
    }
    options.store.commitStaging(txId);
    pass(13, "ATOMIC_SWAP", `generation=${options.store.getActiveSnapshot().generation}`);
  } catch (err) {
    // 任意写入或切换失败，立即清理回滚暂存区，保证线上活跃库完好无损！
    options.store.rollbackStaging(txId);
    if (err instanceof AppError) throw err;
    throw new AppError("INTERNAL_ERROR", err instanceof Error ? err.message : "Staging install failed and rolled back.");
  }

  // --- Step 14: RETURN_RESULT ---
  const finalSnap = options.store.getActiveSnapshot();
  pass(14, "RETURN_RESULT", `activeCatalogVersion=${finalSnap.localCatalogVersion ?? "none"}`);
  return {
    ok: true,
    status: "INSTALLED",
    previousCatalogVersion,
    activeCatalogVersion: finalSnap.localCatalogVersion,
    activeGeneration: finalSnap.generation,
    preview,
    steps,
    installedAt: nowIso,
  };
}
