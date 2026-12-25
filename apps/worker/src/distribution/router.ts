// G07 Worker SubRouter（供 G00-B 直接挂载至 WorkerDeps.distributionRoutes）：
// 处理：
//   - GET  /api/v1/catalog/manifest                             (清单、签名摘要、撤回项、增量游标、ETag/304)
//   - GET  /api/v1/catalog/{id}/versions/{version}/download     (匿名下载有许可空白模板，index_only 返回 403)
//   - GET  /api/v1/distribution/packages                        (分页列出可下载签名分发包)
//   - GET  /api/v1/distribution/packages/{packageId}/manifest   (单包清单与密钥轮换链)
//   - GET/HEAD /api/v1/distribution/packages/{packageId}/download (流式 + HTTP Range 分片续传 + ETag/304)
//   - GET  /api/v1/distribution/revocations                     (签名撤回清单)
//   - GET  /api/v1/distribution/keys                            (公开信任根与密钥轮换链，绝不暴露私钥)
//   - POST /api/v1/distribution/offline/import                  (离线包 14 步验签与原子切换安装)
//   - GET  /api/v1/distribution/sync/status                     (自建端同步版本、最后同步时间与陈旧状态)
//   - POST /api/v1/distribution/sync/run                        (触发自建端增量同步)
//   - POST /api/v1/distribution/sources/check                   (受控 HTTPS 来源链接检查)

import {
  AppError,
  PACKAGE_KINDS,
  errorResponse,
  jsonResponse,
  type DistributionManifest,
  type PackageKind,
  type SubRouter,
  type SubRouterContext,
} from "@a2aform/contracts";
import { checkControlledSourceUrl, type SourceUrlCheckerOptions } from "../../../../packages/adapters/files/source-url-checker.ts";
import { R2ObjectStore, type R2BucketLike } from "../../../../packages/adapters/files/r2.ts";
import { MemoryObjectStore } from "../../../../packages/adapters/files/memory.ts";
import { UnavailableObjectStore, allowsEphemeralFileStorage } from "../../../../packages/adapters/files/unavailable.ts";
import type { ObjectStore } from "../../../../packages/adapters/files/ports.ts";
import { base64ToBytes, generateSigningKeyPair, type KeyRotationCertificate, type TrustRootStore } from "./crypto.ts";
import { installDistributionPackage } from "./installer.ts";
import type { SelfHostedCatalogStore } from "./local-store.ts";
import { DistributionCatalogService, parseHttpRangeHeader } from "./service.ts";
import type { CatalogSyncClient } from "./sync-client.ts";

export interface DistributionRouterOptions {
  /** SaaS 或镜像服务提供方；省略时延迟初始化一个空的安全默认实例。 */
  service?: DistributionCatalogService;
  /** 自建端本地目录仓库（用于 /offline/import 与 /sync/status）。 */
  localStore?: SelfHostedCatalogStore;
  /** 自建端信任根（用于验证离线导入包）。 */
  trustRoot?: TrustRootStore;
  /** 自建端同步客户端（用于 POST /sync/run）。 */
  syncClient?: CatalogSyncClient;
  /** 客户端版本号（用于 minimumClientVersion 兼容性校验）。 */
  clientVersion?: string;
  /** 受控 HTTPS 来源检查器选项（测试时可注入 fetchImpl / resolveHostIps）。 */
  sourceCheckerOptions?: SourceUrlCheckerOptions;
  /** 当前时间（毫秒）。 */
  nowMs?: () => number;
}

function isEtagMatch(ifNoneMatch: string | null, currentEtag: string): boolean {
  if (!ifNoneMatch) return false;
  const norm = (s: string) => s.trim().replace(/^W\//i, "");
  const target = norm(currentEtag);
  return ifNoneMatch
    .split(",")
    .map((p) => p.trim())
    .some((tag) => tag === "*" || norm(tag) === target);
}

function notModifiedResponse(etag: string, requestId: string, locale: string): Response {
  return new Response(null, {
    status: 304,
    headers: {
      etag,
      "cache-control": "public, max-age=60",
      "x-request-id": requestId,
      "x-content-type-options": "nosniff",
      "content-language": locale,
    },
  });
}

function parsePackageKind(raw: string | null): PackageKind | undefined {
  if (!raw) return undefined;
  if ((PACKAGE_KINDS as readonly string[]).includes(raw)) return raw as PackageKind;
  throw new AppError("BAD_REQUEST", `Invalid package kind: ${raw}`);
}

/** 构造 G07 模板分发与离线同步 Worker SubRouter（供 G00-B 挂载到 WorkerDeps.distributionRoutes）。 */
export function createDistributionRouter(options: DistributionRouterOptions = {}): SubRouter {
  let lazyServicePromise: Promise<DistributionCatalogService> | null = null;
  const nowMs = options.nowMs ?? (() => Date.now());

  const getService = async (rc: SubRouterContext): Promise<DistributionCatalogService> => {
    if (options.service) return options.service;
    if (!lazyServicePromise) {
      lazyServicePromise = (async () => {
        const keyId = rc.env.CATALOG_SIGNING_KEY_ID || "local-ephemeral-key-v1";
        const signingKey = await generateSigningKeyPair(keyId, "ed25519");
        let objects: ObjectStore;
        if (rc.env.FILES) {
          objects = new R2ObjectStore(rc.env.FILES as unknown as R2BucketLike);
        } else if (allowsEphemeralFileStorage(rc.env.APP_ENV)) {
          objects = new MemoryObjectStore(() => Math.floor(nowMs() / 1000));
        } else {
          objects = new UnavailableObjectStore();
        }
        return new DistributionCatalogService({
          objects,
          signingKey,
          source: rc.env.APP_ORIGIN?.startsWith("https://") ? rc.env.APP_ORIGIN : "https://catalog.example.org",
          nowMs,
        });
      })();
    }
    return lazyServicePromise;
  };

  return {
    async handle(rc: SubRouterContext): Promise<Response | null> {
      const { pathname, searchParams } = rc.url;
      const method = rc.request.method.toUpperCase();
      const ifNoneMatch = rc.request.headers.get("if-none-match");

      try {
        // 1. GET /api/v1/catalog/manifest
        if (pathname === "/api/v1/catalog/manifest") {
          if (method !== "GET" && method !== "HEAD") {
            throw new AppError("METHOD_NOT_ALLOWED", "Method not allowed.", { headers: { allow: "GET, HEAD" } });
          }
          const svc = await getService(rc);
          const kind = parsePackageKind(searchParams.get("kind"));
          const cursor = searchParams.get("cursor") ?? undefined;
          const { manifest, etag } = await svc.getOrBuildPackage({
            kind,
            cursor,
            country: searchParams.get("country") ?? undefined,
            category: searchParams.get("category") ?? undefined,
            lang: searchParams.get("lang") ?? undefined,
            id: searchParams.get("id") ?? undefined,
            version: searchParams.get("version") ?? undefined,
          });
          // 对全量/增量目录同步清单使用基于目录版本与密钥的稳定 ETag，使已同步到最新版本的重复增量轮询直接命中 304。
          const manifestEtag =
            manifest.packageKind === "full_catalog" || manifest.packageKind === "delta_pack"
              ? `"catalog-v${manifest.catalogVersion}-${manifest.keyId}"`
              : etag;
          if (isEtagMatch(ifNoneMatch, manifestEtag) || isEtagMatch(ifNoneMatch, etag)) {
            return notModifiedResponse(manifestEtag, rc.requestId, rc.locale);
          }
          if (method === "HEAD") {
            return new Response(null, {
              status: 200,
              headers: {
                "content-type": "application/json; charset=utf-8",
                etag: manifestEtag,
                "cache-control": "public, max-age=60",
                "x-request-id": rc.requestId,
                "x-content-type-options": "nosniff",
              },
            });
          }
          return jsonResponse(manifest, {
            requestId: rc.requestId,
            locale: rc.locale,
            cacheControl: "public, max-age=60",
            headers: { etag: manifestEtag },
          });
        }

        // 2. GET /api/v1/catalog/{id}/versions/{version}/download
        const singleDlMatch = /^\/api\/v1\/catalog\/([^/]+)\/versions\/([^/]+)\/download$/.exec(pathname);
        if (singleDlMatch) {
          if (method !== "GET" && method !== "HEAD") {
            throw new AppError("METHOD_NOT_ALLOWED", "Method not allowed.", { headers: { allow: "GET, HEAD" } });
          }
          const svc = await getService(rc);
          const id = decodeURIComponent(singleDlMatch[1]!);
          const version = decodeURIComponent(singleDlMatch[2]!);
          const { response, etag } = await svc.downloadSingleTemplate(id, version);
          if (isEtagMatch(ifNoneMatch, etag)) {
            return notModifiedResponse(etag, rc.requestId, rc.locale);
          }
          if (method === "HEAD") {
            return new Response(null, {
              status: 200,
              headers: {
                "content-type": "application/json; charset=utf-8",
                etag,
                "cache-control": "public, max-age=300, immutable",
                "x-request-id": rc.requestId,
                "x-content-type-options": "nosniff",
              },
            });
          }
          return jsonResponse(response, {
            requestId: rc.requestId,
            locale: rc.locale,
            cacheControl: "public, max-age=300, immutable",
            headers: { etag },
          });
        }

        // 非 /api/v1/distribution/* 的其余 /api/v1/catalog* 路径交给 G03/G05 处理
        if (pathname !== "/api/v1/distribution" && !pathname.startsWith("/api/v1/distribution/")) {
          return null;
        }

        // 3. GET /api/v1/distribution/keys
        if (pathname === "/api/v1/distribution/keys") {
          if (method !== "GET") {
            throw new AppError("METHOD_NOT_ALLOWED", "Method not allowed.", { headers: { allow: "GET" } });
          }
          const svc = await getService(rc);
          const keys = svc.getPublicKeysDiscovery();
          return jsonResponse(keys, {
            requestId: rc.requestId,
            locale: rc.locale,
            cacheControl: "public, max-age=300",
          });
        }

        // 4. GET /api/v1/distribution/revocations
        if (pathname === "/api/v1/distribution/revocations") {
          if (method !== "GET") {
            throw new AppError("METHOD_NOT_ALLOWED", "Method not allowed.", { headers: { allow: "GET" } });
          }
          const svc = await getService(rc);
          const { manifest, etag } = await svc.getOrBuildPackage({ kind: "revocation_list" });
          if (isEtagMatch(ifNoneMatch, etag)) {
            return notModifiedResponse(etag, rc.requestId, rc.locale);
          }
          return jsonResponse(
            { manifest, revokedItems: manifest.revokedItems },
            {
              requestId: rc.requestId,
              locale: rc.locale,
              cacheControl: "public, max-age=60",
              headers: { etag },
            },
          );
        }

        // 5. GET /api/v1/distribution/packages
        if (pathname === "/api/v1/distribution/packages") {
          if (method !== "GET") {
            throw new AppError("METHOD_NOT_ALLOWED", "Method not allowed.", { headers: { allow: "GET" } });
          }
          const svc = await getService(rc);
          const limitRaw = searchParams.get("limit");
          const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
          const page = svc.listStoredPackages({
            kind: parsePackageKind(searchParams.get("kind")),
            cursor: searchParams.get("cursor") ?? undefined,
            limit: Number.isFinite(limit) ? limit : undefined,
          });
          if (isEtagMatch(ifNoneMatch, page.etag)) {
            return notModifiedResponse(page.etag, rc.requestId, rc.locale);
          }
          return jsonResponse(page, {
            requestId: rc.requestId,
            locale: rc.locale,
            cacheControl: "public, max-age=60",
            headers: { etag: page.etag },
          });
        }

        // 6. GET /api/v1/distribution/packages/{packageId}/manifest
        const pkgManifestMatch = /^\/api\/v1\/distribution\/packages\/([^/]+)\/manifest$/.exec(pathname);
        if (pkgManifestMatch) {
          if (method !== "GET") {
            throw new AppError("METHOD_NOT_ALLOWED", "Method not allowed.", { headers: { allow: "GET" } });
          }
          const svc = await getService(rc);
          const pkgId = decodeURIComponent(pkgManifestMatch[1]!);
          const rec = svc.getStoredPackage(pkgId);
          if (!rec) throw new AppError("NOT_FOUND", `Distribution package "${pkgId}" not found.`);
          if (isEtagMatch(ifNoneMatch, rec.etag)) {
            return notModifiedResponse(rec.etag, rc.requestId, rc.locale);
          }
          return jsonResponse(
            { manifest: rec.manifest, keyChain: svc.getPublicKeysDiscovery().keyChain },
            {
              requestId: rc.requestId,
              locale: rc.locale,
              cacheControl: "public, max-age=300",
              headers: { etag: rec.etag },
            },
          );
        }

        // 7. GET/HEAD /api/v1/distribution/packages/{packageId}/download (流式 + HTTP Range + ETag/304)
        const pkgDlMatch = /^\/api\/v1\/distribution\/packages\/([^/]+)\/download$/.exec(pathname);
        if (pkgDlMatch) {
          if (method !== "GET" && method !== "HEAD") {
            throw new AppError("METHOD_NOT_ALLOWED", "Method not allowed.", { headers: { allow: "GET, HEAD" } });
          }
          const svc = await getService(rc);
          const pkgId = decodeURIComponent(pkgDlMatch[1]!);
          const rec = svc.getStoredPackage(pkgId);
          if (!rec) throw new AppError("NOT_FOUND", `Distribution package "${pkgId}" not found.`);

          if (isEtagMatch(ifNoneMatch, rec.etag)) {
            return notModifiedResponse(rec.etag, rc.requestId, rc.locale);
          }

          const ifRange = rc.request.headers.get("if-range");
          const rangeHeader =
            ifRange && !isEtagMatch(ifRange, rec.etag) ? null : rc.request.headers.get("range");

          const parsedRange = parseHttpRangeHeader(rangeHeader, rec.contentLength);
          if (parsedRange === "UNSATISFIABLE") {
            return new Response(null, {
              status: 416,
              headers: {
                "content-range": `bytes */${rec.contentLength}`,
                etag: rec.etag,
                "accept-ranges": "bytes",
                "x-request-id": rc.requestId,
              },
            });
          }

          const commonHeaders = new Headers({
            "content-type": "application/json; charset=utf-8",
            "accept-ranges": "bytes",
            etag: rec.etag,
            "cache-control": "public, max-age=300",
            "x-content-type-options": "nosniff",
            "x-request-id": rc.requestId,
            "x-content-sha256": rec.contentDigest,
            "x-package-key-id": rec.manifest.keyId,
            "x-format-version": rec.manifest.formatVersion,
          });

          if (method === "HEAD") {
            commonHeaders.set("content-length", String(parsedRange ? parsedRange.length : rec.contentLength));
            if (parsedRange) {
              commonHeaders.set("content-range", `bytes ${parsedRange.start}-${parsedRange.end}/${rec.contentLength}`);
            }
            return new Response(null, { status: parsedRange ? 206 : 200, headers: commonHeaders });
          }

          const opened = await svc.openPackageStream(
            pkgId,
            parsedRange ? { offset: parsedRange.start, length: parsedRange.length } : undefined,
          );
          if (!opened) throw new AppError("NOT_FOUND", `Package payload for "${pkgId}" not found in storage.`);

          commonHeaders.set("content-length", String(opened.stream.length));
          if (parsedRange) {
            commonHeaders.set(
              "content-range",
              `bytes ${parsedRange.start}-${parsedRange.start + opened.stream.length - 1}/${rec.contentLength}`,
            );
            return new Response(opened.stream.stream, { status: 206, headers: commonHeaders });
          }
          return new Response(opened.stream.stream, { status: 200, headers: commonHeaders });
        }

        // 8. POST /api/v1/distribution/offline/import (14 步离线包验签与原子安装)
        if (pathname === "/api/v1/distribution/offline/import") {
          if (method !== "POST") {
            throw new AppError("METHOD_NOT_ALLOWED", "Method not allowed.", { headers: { allow: "POST" } });
          }
          if (!options.localStore || !options.trustRoot) {
            throw new AppError("SERVICE_UNAVAILABLE", "Offline package installer is not configured on this instance.");
          }
          let body: {
            manifest?: DistributionManifest;
            payloadBase64?: string;
            keyChain?: KeyRotationCertificate[];
            dryRun?: boolean;
          };
          try {
            body = (await rc.request.json()) as typeof body;
          } catch {
            throw new AppError("BAD_REQUEST", "Invalid JSON body for offline package import.");
          }
          if (!body.manifest || typeof body.payloadBase64 !== "string") {
            throw new AppError("BAD_REQUEST", "Offline import requires manifest and payloadBase64.");
          }
          let payloadBytes: Uint8Array;
          try {
            payloadBytes = base64ToBytes(body.payloadBase64);
          } catch {
            throw new AppError("BAD_REQUEST", "payloadBase64 is not valid base64.");
          }
          const result = await installDistributionPackage(
            { manifest: body.manifest, payloadBytes },
            {
              store: options.localStore,
              trustRoot: options.trustRoot,
              keyChain: body.keyChain,
              clientVersion: options.clientVersion ?? "1.0.0",
              dryRun: body.dryRun === true,
              nowMs: nowMs(),
            },
          );
          return jsonResponse(result, {
            status: body.dryRun ? 200 : 201,
            requestId: rc.requestId,
            locale: rc.locale,
          });
        }

        // 9. GET /api/v1/distribution/sync/status
        if (pathname === "/api/v1/distribution/sync/status") {
          if (method !== "GET") {
            throw new AppError("METHOD_NOT_ALLOWED", "Method not allowed.", { headers: { allow: "GET" } });
          }
          if (!options.localStore) {
            throw new AppError("SERVICE_UNAVAILABLE", "Local catalog store is not configured on this instance.");
          }
          return jsonResponse(options.localStore.getSyncStatus(nowMs()), {
            requestId: rc.requestId,
            locale: rc.locale,
          });
        }

        // 10. POST /api/v1/distribution/sync/run
        if (pathname === "/api/v1/distribution/sync/run") {
          if (method !== "POST") {
            throw new AppError("METHOD_NOT_ALLOWED", "Method not allowed.", { headers: { allow: "POST" } });
          }
          if (!options.syncClient) {
            throw new AppError("SERVICE_UNAVAILABLE", "Upstream sync client is not configured on this instance.");
          }
          const syncRes = await options.syncClient.syncWithUpstream();
          return jsonResponse(syncRes, {
            requestId: rc.requestId,
            locale: rc.locale,
          });
        }

        // 11. POST /api/v1/distribution/sources/check (受控 HTTPS 来源检查)
        if (pathname === "/api/v1/distribution/sources/check") {
          if (method !== "POST") {
            throw new AppError("METHOD_NOT_ALLOWED", "Method not allowed.", { headers: { allow: "POST" } });
          }
          let body: { url?: string };
          try {
            body = (await rc.request.json()) as { url?: string };
          } catch {
            throw new AppError("BAD_REQUEST", "Invalid JSON body.");
          }
          if (typeof body.url !== "string" || !body.url.trim()) {
            throw new AppError("BAD_REQUEST", "Field 'url' is required.");
          }
          const result = await checkControlledSourceUrl(body.url.trim(), options.sourceCheckerOptions);
          return jsonResponse(result, {
            status: result.status === "REJECTED_UNSAFE_URL" ? 422 : 200,
            requestId: rc.requestId,
            locale: rc.locale,
          });
        }

        return null;
      } catch (err) {
        return errorResponse(err, rc.requestId, rc.locale);
      }
    },
  };
}
