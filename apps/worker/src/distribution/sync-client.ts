// 开源自建端下载与增量同步客户端（EX-03 / EX-04 / EX-05 / EX-06 / EX-14）：
// - 匿名下载公开包无需云账号，且绝不上传任何本地私有模板或业务资料；
// - 支持 ETag / If-None-Match -> 304 与 HTTP Range 分片断点续传；
// - 游标过期（410 CURSOR_EXPIRED）自动回退全量快照恢复；
// - 离线模式（deploymentMode === "offline"）零出站请求；
// - 重复同步严格幂等，且绝不自动覆盖本地派生模板与锁定实例。

import {
  AppError,
  type CatalogDownloadResponse,
  type DistributionManifest,
  type PackageKind,
} from "@a2aform/contracts";
import type { KeyRotationCertificate, PublicKeyRecord, TrustRootStore } from "./crypto.ts";
import { installDistributionPackage, type InstallPackageResult } from "./installer.ts";
import type { SelfHostedCatalogStore } from "./local-store.ts";

export interface SyncClientOptions {
  store: SelfHostedCatalogStore;
  trustRoot: TrustRootStore;
  upstreamBaseUrl: string;
  clientVersion?: string;
  chunkSizeBytes?: number;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
}

export interface ResumableDownloadResult {
  status: "DOWNLOADED" | "NOT_MODIFIED";
  packageId: string;
  etag?: string;
  bytes?: Uint8Array;
  chunksFetched: number;
  resumedFromBytes: number;
}

export interface SyncRunResult {
  status: "SYNCED" | "NOT_MODIFIED" | "RECOVERED_FULL_SNAPSHOT";
  packageKind: PackageKind;
  catalogVersion: string | null;
  cursor: string | null;
  chunksFetched: number;
  resumedFromBytes: number;
  installResult?: InstallPackageResult;
}

function concatUint8(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

export class CatalogSyncClient {
  readonly store: SelfHostedCatalogStore;
  readonly trustRoot: TrustRootStore;
  readonly upstreamBaseUrl: string;
  readonly clientVersion: string;
  readonly chunkSizeBytes: number;
  private readonly fetchImpl: typeof fetch;
  private readonly nowMs: () => number;
  /** 记录已发出的出站请求路径，便于测试断言离线零请求且不含私有上传。 */
  readonly outboundRequests: { method: string; url: string; hasAuth: boolean; hasBody: boolean }[] = [];

  constructor(options: SyncClientOptions) {
    this.store = options.store;
    this.trustRoot = options.trustRoot;
    this.upstreamBaseUrl = options.upstreamBaseUrl.replace(/\/$/, "");
    this.clientVersion = options.clientVersion ?? "1.0.0";
    this.chunkSizeBytes = Math.max(64, options.chunkSizeBytes ?? 64 * 1024);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  private assertOnlineAllowed(): void {
    if (this.store.deploymentMode === "offline") {
      throw new AppError("FORBIDDEN", "Outbound network sync is disabled in offline mode.");
    }
  }

  private async outboundGet(path: string, headers: Record<string, string> = {}): Promise<Response> {
    this.assertOnlineAllowed();
    const url = `${this.upstreamBaseUrl}${path}`;
    // 严格约束：公开目录下载和同步仅发送匿名 GET 请求，绝不携带云端凭据或上传本地私有数据！
    this.outboundRequests.push({
      method: "GET",
      url,
      hasAuth: "authorization" in headers || "cookie" in headers,
      hasBody: false,
    });
    return this.fetchImpl(url, { method: "GET", headers });
  }

  /** 拉取上游公开密钥轮换链（仅公钥，不含私钥）。 */
  async fetchKeyRotationChain(): Promise<{ roots: PublicKeyRecord[]; keyChain: KeyRotationCertificate[] }> {
    const res = await this.outboundGet("/api/v1/distribution/keys");
    if (!res.ok) {
      throw new AppError("SERVICE_UNAVAILABLE", `Failed to fetch distribution keys: HTTP ${res.status}`);
    }
    return (await res.json()) as { roots: PublicKeyRecord[]; keyChain: KeyRotationCertificate[] };
  }

  /** 匿名下载单模板定义（无需云账号；index_only 明确返回 403 LICENSE_RESTRICTED）。 */
  async downloadSingleTemplate(id: string, version: string): Promise<CatalogDownloadResponse> {
    const res = await this.outboundGet(
      `/api/v1/catalog/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}/download`,
    );
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok) {
      throw new AppError(
        String(body?.code ?? "INTERNAL_ERROR"),
        String(body?.message ?? `Download failed with HTTP ${res.status}`),
        { status: res.status },
      );
    }
    return body as unknown as CatalogDownloadResponse;
  }

  /**
   * 支持 ETag/304 与 HTTP Range 分片断点续传的下载器：
   * - 网络中断时保留已下载前缀检查点；
   * - 恢复后从 `bytes=<received>-<nextEnd>` 继续拉取，避免重复下载已完成分片。
   */
  async downloadPackageResumable(manifest: DistributionManifest): Promise<ResumableDownloadResult> {
    const path = `/api/v1/distribution/packages/${encodeURIComponent(manifest.packageId)}/download`;
    const cachedEtag = this.store.getActiveSnapshot().packageEtags.get(manifest.packageId);

    // 1. 尝试带 If-None-Match 探测 304（当不存在未完成断点且本地已有同版本 ETag）
    const existingCp = this.store.downloadCheckpoints.get(manifest.packageId);
    if (!existingCp && cachedEtag) {
      const probe = await this.outboundGet(path, {
        "if-none-match": cachedEtag,
        range: `bytes=0-${Math.min(this.chunkSizeBytes - 1, Math.max(0, manifest.contentLength - 1))}`,
      });
      if (probe.status === 304) {
        return {
          status: "NOT_MODIFIED",
          packageId: manifest.packageId,
          etag: cachedEtag,
          chunksFetched: 0,
          resumedFromBytes: 0,
        };
      }
      // 若服务端返回 206 或 200，立即消费该首批数据避免浪费一次往返
      if (probe.status === 200 || probe.status === 206) {
        const etag = probe.headers.get("etag") ?? undefined;
        const firstChunk = new Uint8Array(await probe.arrayBuffer());
        if (probe.status === 200 || firstChunk.byteLength >= manifest.contentLength) {
          this.store.downloadCheckpoints.delete(manifest.packageId);
          return {
            status: "DOWNLOADED",
            packageId: manifest.packageId,
            etag,
            bytes: firstChunk,
            chunksFetched: 1,
            resumedFromBytes: 0,
          };
        }
        this.store.downloadCheckpoints.set(manifest.packageId, {
          packageId: manifest.packageId,
          etag: etag ?? "",
          totalLength: manifest.contentLength,
          receivedBytes: firstChunk,
          updatedAt: new Date(this.nowMs()).toISOString(),
        });
      }
    }

    // 2. 分片循环拉取直至满长，支持从已有 checkpoint 续传
    const cp = this.store.downloadCheckpoints.get(manifest.packageId);
    const resumedFromBytes = cp?.receivedBytes.byteLength ?? 0;
    let received = cp ? cp.receivedBytes : new Uint8Array(0);
    let etag = cp?.etag || undefined;
    let chunksFetched = 0;

    if (manifest.contentLength === 0) {
      return {
        status: "DOWNLOADED",
        packageId: manifest.packageId,
        etag,
        bytes: new Uint8Array(0),
        chunksFetched: 0,
        resumedFromBytes: 0,
      };
    }

    while (received.byteLength < manifest.contentLength) {
      const start = received.byteLength;
      const end = Math.min(manifest.contentLength - 1, start + this.chunkSizeBytes - 1);
      const headers: Record<string, string> = {
        range: `bytes=${start}-${end}`,
      };
      if (etag) headers["if-range"] = etag;

      const res = await this.outboundGet(path, headers);
      if (res.status === 304) {
        this.store.downloadCheckpoints.delete(manifest.packageId);
        return {
          status: "NOT_MODIFIED",
          packageId: manifest.packageId,
          etag: etag ?? cachedEtag,
          chunksFetched,
          resumedFromBytes,
        };
      }
      if (res.status === 416) {
        // Range 失配（包已变动），清理断点从头下载
        this.store.downloadCheckpoints.delete(manifest.packageId);
        received = new Uint8Array(0);
        etag = undefined;
        continue;
      }
      if (res.status !== 206 && res.status !== 200) {
        const errBody = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        throw new AppError(
          String(errBody?.code ?? "SERVICE_UNAVAILABLE"),
          String(errBody?.message ?? `Chunk download failed with HTTP ${res.status}`),
          { status: res.status },
        );
      }

      const respEtag = res.headers.get("etag") ?? etag;
      const chunk = new Uint8Array(await res.arrayBuffer());
      chunksFetched += 1;

      if (res.status === 200) {
        // 服务端返回完整响应（例如 ETag 变化导致 If-Range 回退为完整体）
        received = chunk;
        etag = respEtag;
        break;
      }

      received = concatUint8(received, chunk);
      etag = respEtag;
      // 实时保存已校验偏移检查点，以便下一次连接中断可断点续传
      this.store.downloadCheckpoints.set(manifest.packageId, {
        packageId: manifest.packageId,
        etag: etag ?? "",
        totalLength: manifest.contentLength,
        receivedBytes: received,
        updatedAt: new Date(this.nowMs()).toISOString(),
      });
      if (chunk.byteLength === 0) break;
    }

    this.store.downloadCheckpoints.delete(manifest.packageId);
    return {
      status: "DOWNLOADED",
      packageId: manifest.packageId,
      etag,
      bytes: received,
      chunksFetched,
      resumedFromBytes,
    };
  }

  /** 下载指定类型包（如单表包、地区包、分类包、语言包、全量包）并通过 14 步原子安装器落地。 */
  async downloadAndInstallPackage(query: {
    kind: PackageKind;
    country?: string;
    category?: string;
    lang?: string;
    id?: string;
    version?: string;
    cursor?: string;
  }): Promise<SyncRunResult> {
    this.assertOnlineAllowed();
    const params = new URLSearchParams();
    params.set("kind", query.kind);
    if (query.country) params.set("country", query.country);
    if (query.category) params.set("category", query.category);
    if (query.lang) params.set("lang", query.lang);
    if (query.id) params.set("id", query.id);
    if (query.version) params.set("version", query.version);
    if (query.cursor) params.set("cursor", query.cursor);

    const manifestHeaders: Record<string, string> = {};
    const manifestCacheKey =
      query.kind === "full_catalog" || query.kind === "delta_pack"
        ? "manifest:catalog-sync"
        : `manifest:${params.toString()}`;
    const prevManifestEtag = this.store.getActiveSnapshot().packageEtags.get(manifestCacheKey);
    if (prevManifestEtag) {
      manifestHeaders["if-none-match"] = prevManifestEtag;
    }

    const mRes = await this.outboundGet(`/api/v1/catalog/manifest?${params.toString()}`, manifestHeaders);
    if (mRes.status === 304) {
      const snap = this.store.getActiveSnapshot();
      snap.lastSyncedAt = new Date(this.nowMs()).toISOString();
      return {
        status: "NOT_MODIFIED",
        packageKind: query.kind,
        catalogVersion: snap.localCatalogVersion,
        cursor: snap.syncCursor,
        chunksFetched: 0,
        resumedFromBytes: 0,
      };
    }
    if (!mRes.ok) {
      const body = (await mRes.json().catch(() => null)) as Record<string, unknown> | null;
      throw new AppError(
        String(body?.code ?? "SERVICE_UNAVAILABLE"),
        String(body?.message ?? `Manifest fetch failed with HTTP ${mRes.status}`),
        { status: mRes.status },
      );
    }

    const manifestEtag = mRes.headers.get("etag") ?? undefined;
    const manifest = (await mRes.json()) as DistributionManifest;
    const keys = await this.fetchKeyRotationChain();
    const dl = await this.downloadPackageResumable(manifest);
    if (dl.status === "NOT_MODIFIED" || !dl.bytes) {
      const snap = this.store.getActiveSnapshot();
      snap.lastSyncedAt = new Date(this.nowMs()).toISOString();
      if (manifestEtag) snap.packageEtags.set(manifestCacheKey, manifestEtag);
      return {
        status: "NOT_MODIFIED",
        packageKind: manifest.packageKind,
        catalogVersion: snap.localCatalogVersion,
        cursor: snap.syncCursor,
        chunksFetched: dl.chunksFetched,
        resumedFromBytes: dl.resumedFromBytes,
      };
    }

    const installResult = await installDistributionPackage(
      { manifest, payloadBytes: dl.bytes, etag: dl.etag },
      {
        store: this.store,
        trustRoot: this.trustRoot,
        keyChain: keys.keyChain,
        clientVersion: this.clientVersion,
        nowMs: this.nowMs(),
      },
    );
    if (manifestEtag) {
      this.store.getActiveSnapshot().packageEtags.set(manifestCacheKey, manifestEtag);
    }
    const after = this.store.getActiveSnapshot();
    return {
      status: "SYNCED",
      packageKind: manifest.packageKind,
      catalogVersion: after.localCatalogVersion,
      cursor: after.syncCursor,
      chunksFetched: dl.chunksFetched,
      resumedFromBytes: dl.resumedFromBytes,
      installResult,
    };
  }

  /**
   * 增量同步主流程（EX-05 / EX-14）：
   * - 首次同步拉取 full_catalog 快照；
   * - 后续同步带本地游标拉取 delta_pack；
   * - 遇到 410 CURSOR_EXPIRED 自动回退全量快照恢复安装；
   * - 重复同步命中 304 / 同版本幂等无副作用。
   */
  async syncWithUpstream(): Promise<SyncRunResult> {
    this.assertOnlineAllowed();
    const snap = this.store.getActiveSnapshot();
    if (!snap.syncCursor || !snap.localCatalogVersion) {
      return this.downloadAndInstallPackage({ kind: "full_catalog" });
    }
    try {
      return await this.downloadAndInstallPackage({
        kind: "delta_pack",
        cursor: snap.syncCursor,
      });
    } catch (err) {
      if (err instanceof AppError && err.code === "CURSOR_EXPIRED") {
        const recovered = await this.downloadAndInstallPackage({ kind: "full_catalog" });
        return {
          ...recovered,
          status: "RECOVERED_FULL_SNAPSHOT",
        };
      }
      throw err;
    }
  }
}
