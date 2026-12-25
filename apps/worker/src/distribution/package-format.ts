// 标准版本化模板分发包结构与强制许可门禁（EX-03 / EX-06）：
// 完整覆盖 8 类包结构目录：
//   manifest.json, templates/, schemas/, locales/, assets/, licenses/, checksums/, revocations/
// 强制门禁：
//   只有具备再分发或模板复用许可的空白模板才允许打入分发包，
//   仅有公开索引权（index_only）的原件绝不打包再分发！

import {
  AppError,
  SUPPORTED_LOCALES,
  type CatalogResourceItem,
  type DistributionManifest,
  type FormDefinitionSpec,
  type Locale,
  type PackageKind,
  type RevocationTombstone,
  type TemplateLicense,
} from "@a2aform/contracts";
import {
  bytesToBase64,
  canonicalJson,
  sha256Prefixed,
  signDistributionManifest,
  type SigningKeyPair,
  type UnsignedDistributionManifest,
} from "./crypto.ts";

export const PACKAGE_FORMAT_VERSION = "a2aform.package.v1" as const;
export const PACKAGE_SCHEMA_VERSION = "1.0.0" as const;
export const DEFAULT_MINIMUM_CLIENT_VERSION = "0.1.0" as const;

export const REQUIRED_PACKAGE_DIRECTORIES = [
  "templates/",
  "schemas/",
  "locales/",
  "assets/",
  "licenses/",
  "checksums/",
  "revocations/",
] as const;

export interface DistributableAssetInput {
  /** 相对于 assets/<templateId>/<version>/ 的安全文件名（如 blank-guide.pdf） */
  name: string;
  mediaType: "application/pdf" | "image/png" | "image/jpeg" | "text/plain" | "application/json";
  bytes: Uint8Array;
}

export interface PublishedTemplateEntry {
  item: CatalogResourceItem;
  /** 仅当具备再分发/模板复用许可的模板才可提供空白结构定义；index_only 必须为 undefined。 */
  definition?: FormDefinitionSpec;
  /** 仅当具备再分发许可的模板才可提供空白附件资源。 */
  assets?: DistributableAssetInput[];
  /** 可选多语言词条补充（zh-CN / en / ja / es）。 */
  localeBundles?: Partial<Record<Locale, Record<string, string>>>;
}

export interface PackageArchiveEntry {
  path: string;
  mediaType: string;
  encoding: "utf8" | "base64";
  content: string;
  sizeBytes: number;
  sha256: string;
}

export interface SerializedPackageArchive {
  archiveFormat: "a2aform.archive.v1";
  directories: string[];
  entries: Record<string, PackageArchiveEntry>;
}

export interface BuiltDistributionPackage {
  manifest: DistributionManifest;
  payloadBytes: Uint8Array;
  etag: string;
  archive: SerializedPackageArchive;
}

export interface BuildDistributionPackageInput {
  packageId: string;
  packageKind: PackageKind;
  packageVersion: string;
  catalogVersion: string;
  previousVersion?: string | null;
  minimumClientVersion?: string;
  schemaVersion?: string;
  publisher: string;
  source: string;
  generatedAt: string;
  expiresAt: string;
  nextCursor?: string;
  entries: PublishedTemplateEntry[];
  revokedItems: RevocationTombstone[];
  signingKey: SigningKeyPair;
}

const enc = new TextEncoder();

const FORBIDDEN_PACKAGE_KEYS = new Set([
  "applicantid",
  "caseid",
  "sessioncookie",
  "accesstoken",
  "tenantsecret",
  "internalwebhookurl",
  "webhooksecret",
  "privatekey",
  "password",
  "authorization",
]);

const FORBIDDEN_SCRIPT_RE = /<script\b|javascript:|eval\s*\(|new\s+Function\s*\(|Function\s*\(/i;

/** 严格许可门禁：判断条目是否具备空白模板打包再分发或复用许可。 */
export function isLicenseDistributable(license: TemplateLicense | undefined): boolean {
  if (!license) return false;
  if (license.officialIntakeAuthorized) return false;
  if (license.reusePolicy === "index_only") return false;
  return license.templateReuseAllowed || license.redistributeOriginalAllowed;
}

function assertSafeArchivePath(path: string): void {
  if (!path || path.startsWith("/") || path.includes("\\") || path.includes("..") || path.includes("\0")) {
    throw new AppError("VALIDATION_ERROR", `Unsafe archive path rejected: ${path}`);
  }
}

function scanObjectForForbiddenContent(value: unknown, depth = 0): void {
  if (depth > 25) throw new AppError("VALIDATION_ERROR", "Package JSON nesting exceeds safe limit.");
  if (typeof value === "string") {
    if (FORBIDDEN_SCRIPT_RE.test(value)) {
      throw new AppError("UNSAFE_OUTBOUND_CONTENT", "Executable script content is forbidden inside distribution packages.");
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const v of value) scanObjectForForbiddenContent(v, depth + 1);
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_PACKAGE_KEYS.has(k.toLowerCase())) {
        throw new AppError("UNSAFE_OUTBOUND_CONTENT", `Forbidden private or credential key in package: ${k}`);
      }
      scanObjectForForbiddenContent(v, depth + 1);
    }
  }
}

async function makeUtf8Entry(path: string, mediaType: string, content: string): Promise<PackageArchiveEntry> {
  assertSafeArchivePath(path);
  const bytes = enc.encode(content);
  return {
    path,
    mediaType,
    encoding: "utf8",
    content,
    sizeBytes: bytes.byteLength,
    sha256: await sha256Prefixed(bytes),
  };
}

async function makeBinaryEntry(path: string, mediaType: string, bytes: Uint8Array): Promise<PackageArchiveEntry> {
  assertSafeArchivePath(path);
  return {
    path,
    mediaType,
    encoding: "base64",
    content: bytesToBase64(bytes),
    sizeBytes: bytes.byteLength,
    sha256: await sha256Prefixed(bytes),
  };
}

/**
 * 构建标准版本化签名模板分发包：
 * - 强制过滤并阻止无再分发/模板复用许可的原件打入 templates/ 与 assets/；
 * - 填充 manifest.json、templates/、schemas/、locales/、assets/、licenses/、checksums/、revocations/；
 * - 计算每项与整包 SHA-256 摘要并使用标准 Web Crypto 私钥签名 manifest。
 */
export async function buildDistributionPackage(
  input: BuildDistributionPackageInput,
): Promise<BuiltDistributionPackage> {
  if (!input.source.startsWith("https://")) {
    throw new AppError("VALIDATION_ERROR", "Distribution package source must be an HTTPS origin.");
  }

  const revokedSet = new Set(input.revokedItems.map((r) => `${r.resourceId}@${r.version ?? "*"}`));
  const isEntryRevoked = (item: CatalogResourceItem) =>
    revokedSet.has(`${item.id}@*`) || revokedSet.has(`${item.id}@${item.version}`);

  const entries: Record<string, PackageArchiveEntry> = {};
  const licensesSeen = new Set<string>();
  const localeIndex: Record<Locale, Record<string, string>> = {
    "zh-CN": {},
    en: {},
    ja: {},
    es: {},
  };
  let packedTemplateCount = 0;

  // 1. schemas/ 声明式格式说明
  const schemaDoc = {
    formatVersion: PACKAGE_FORMAT_VERSION,
    schemaVersion: input.schemaVersion ?? PACKAGE_SCHEMA_VERSION,
    requiredDirectories: [...REQUIRED_PACKAGE_DIRECTORIES],
    declarativeOnly: true,
    executableCodeAllowed: false,
  };
  entries["schemas/form-definition-v1.json"] = await makeUtf8Entry(
    "schemas/form-definition-v1.json",
    "application/json",
    canonicalJson(schemaDoc),
  );

  // 2. 遍历条目，按包类型与严格许可门禁打包
  const indexSummary: CatalogResourceItem[] = [];
  for (const entry of input.entries) {
    const { item } = entry;
    if (isEntryRevoked(item)) continue;
    if (item.officialAffiliation !== false) {
      throw new AppError("VALIDATION_ERROR", `Catalog item ${item.id} must have officialAffiliation=false.`);
    }

    const distributable = isLicenseDistributable(item.license);
    if (input.packageKind === "public_index") {
      // 公开索引包仅包含公开发现元数据与许可/原站说明，绝不打包未许可原件
      indexSummary.push(structuredClone(item));
      licensesSeen.add(item.license.spdxId ?? item.license.reusePolicy);
      continue;
    }

    if (input.packageKind === "revocation_list") {
      continue;
    }

    if (!distributable) {
      // 仅有索引权或无复用/再分发许可的原件：单模板包直接拒绝 403，聚合包跳过绝不打包原件！
      if (input.packageKind === "single_template") {
        throw new AppError(
          "LICENSE_RESTRICTED",
          `Resource "${item.id}" is index-only or lacks redistribution/reuse license and cannot be packaged.`,
        );
      }
      continue;
    }

    if (!entry.definition) {
      if (input.packageKind === "single_template") {
        throw new AppError("VALIDATION_ERROR", `Template "${item.id}" is missing blank declarative definition.`);
      }
      continue;
    }

    scanObjectForForbiddenContent(entry.definition);
    scanObjectForForbiddenContent(item);

    const safeLicense: TemplateLicense = {
      ...item.license,
      officialIntakeAuthorized: false,
    };
    licensesSeen.add(safeLicense.spdxId ?? safeLicense.reusePolicy);

    const tplPath = `templates/${item.id}/${item.version}.json`;
    const tplRecord = {
      id: item.id,
      version: item.version,
      title: item.title,
      localizedTitles: item.localizedTitles,
      code: item.code,
      country: item.country,
      category: item.category,
      kind: item.kind,
      lang: item.lang,
      applicableYear: item.applicableYear,
      publisher: item.publisher,
      sourceUrl: item.sourceUrl,
      sourceOrigin: item.sourceOrigin,
      reviewStatus: item.reviewStatus,
      officialAffiliation: false,
      license: safeLicense,
      allowedActions: item.allowedActions.filter((a) => a !== "official_intake"),
      updatedAt: item.updatedAt,
      definition: entry.definition,
    };
    entries[tplPath] = await makeUtf8Entry(tplPath, "application/json", canonicalJson(tplRecord));
    packedTemplateCount += 1;

    // licenses/<id>.json
    const licPath = `licenses/${item.id}.json`;
    entries[licPath] = await makeUtf8Entry(
      licPath,
      "application/json",
      canonicalJson({
        templateId: item.id,
        version: item.version,
        publisher: item.publisher,
        sourceOrigin: item.sourceOrigin,
        license: safeLicense,
      }),
    );

    // locales/ 四语标题与词条聚合
    for (const loc of SUPPORTED_LOCALES) {
      const titleText = item.localizedTitles?.[loc] ?? item.title;
      localeIndex[loc][`template.${item.id}.title`] = titleText;
      const extra = entry.localeBundles?.[loc];
      if (extra) {
        for (const [k, v] of Object.entries(extra)) {
          localeIndex[loc][`template.${item.id}.${k}`] = v;
        }
      }
    }

    // assets/ 仅允许有许可的空白附件进入包
    for (const asset of entry.assets ?? []) {
      const assetPath = `assets/${item.id}/${item.version}/${asset.name}`;
      entries[assetPath] = await makeBinaryEntry(assetPath, asset.mediaType, asset.bytes);
    }
  }

  if (input.packageKind === "public_index") {
    entries["templates/_index.json"] = await makeUtf8Entry(
      "templates/_index.json",
      "application/json",
      canonicalJson({ items: indexSummary }),
    );
    entries["licenses/_index.json"] = await makeUtf8Entry(
      "licenses/_index.json",
      "application/json",
      canonicalJson({ licenses: [...licensesSeen].sort() }),
    );
  }

  // 3. locales/{zh-CN,en,ja,es}.json
  for (const loc of SUPPORTED_LOCALES) {
    const locPath = `locales/${loc}.json`;
    entries[locPath] = await makeUtf8Entry(locPath, "application/json", canonicalJson(localeIndex[loc]));
  }

  // 4. revocations/tombstones.json
  const sortedRevocations = [...input.revokedItems].sort((a, b) =>
    `${a.resourceId}:${a.version ?? ""}`.localeCompare(`${b.resourceId}:${b.version ?? ""}`),
  );
  entries["revocations/tombstones.json"] = await makeUtf8Entry(
    "revocations/tombstones.json",
    "application/json",
    canonicalJson({ revokedItems: sortedRevocations }),
  );

  // 5. checksums/sha256sums.json（覆盖除 checksums 自身与最终 manifest 外的全部内容项）
  const sums: Record<string, string> = {};
  for (const key of Object.keys(entries).sort()) {
    sums[key] = entries[key]!.sha256;
  }
  entries["checksums/sha256sums.json"] = await makeUtf8Entry(
    "checksums/sha256sums.json",
    "application/json",
    canonicalJson(sums),
  );

  // 6. 先序列化不含签名 manifest 的负载，以计算准确 contentLength 与 contentDigest，再签名 manifest
  const orderedEntries: Record<string, PackageArchiveEntry> = {};
  for (const k of Object.keys(entries).sort()) {
    orderedEntries[k] = entries[k]!;
  }
  const archive: SerializedPackageArchive = {
    archiveFormat: "a2aform.archive.v1",
    directories: [...REQUIRED_PACKAGE_DIRECTORIES],
    entries: orderedEntries,
  };
  const payloadBytes = enc.encode(canonicalJson(archive));
  const contentDigest = await sha256Prefixed(payloadBytes);
  const contentLength = payloadBytes.byteLength;

  const unsignedManifest: UnsignedDistributionManifest = {
    formatVersion: PACKAGE_FORMAT_VERSION,
    packageId: input.packageId,
    packageKind: input.packageKind,
    packageVersion: input.packageVersion,
    catalogVersion: input.catalogVersion,
    schemaVersion: input.schemaVersion ?? PACKAGE_SCHEMA_VERSION,
    minimumClientVersion: input.minimumClientVersion ?? DEFAULT_MINIMUM_CLIENT_VERSION,
    previousVersion: input.previousVersion ?? null,
    templateCount: input.packageKind === "public_index" ? indexSummary.length : packedTemplateCount,
    generatedAt: input.generatedAt,
    expiresAt: input.expiresAt,
    publisher: input.publisher,
    source: input.source,
    licenses: [...licensesSeen].sort(),
    contentDigest,
    contentLength,
    keyId: input.signingKey.keyId,
    revokedItems: sortedRevocations,
    ...(input.nextCursor ? { nextCursor: input.nextCursor } : {}),
  };

  const manifest = await signDistributionManifest(unsignedManifest, input.signingKey);
  const etag = `"${contentDigest.replace(/^sha256:/, "").slice(0, 32)}"`;

  return {
    manifest,
    payloadBytes,
    etag,
    archive,
  };
}

/** 将清单与包体打包成单份离线文件（包含 manifest.json 与 payloadBase64），供空气隔离导入使用。 */
export interface OfflineBundleEnvelope {
  bundleFormat: "a2aform.offline-bundle.v1";
  manifest: DistributionManifest;
  payloadBase64: string;
}

export function encodeOfflineBundle(pkg: Pick<BuiltDistributionPackage, "manifest" | "payloadBytes">): OfflineBundleEnvelope {
  return {
    bundleFormat: "a2aform.offline-bundle.v1",
    manifest: structuredClone(pkg.manifest),
    payloadBase64: bytesToBase64(pkg.payloadBytes),
  };
}
