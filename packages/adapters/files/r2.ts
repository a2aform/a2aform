// Cloudflare R2 绑定适配。只依赖绑定的结构类型，不导入 SDK，也不创建资源。
import type { ObjectStore } from "./ports.ts";

interface R2ObjectLike {
  size: number;
  uploaded: Date;
  httpMetadata?: { contentType?: string };
  checksums?: { sha256?: ArrayBuffer };
  arrayBuffer?(): Promise<ArrayBuffer>;
}
export interface R2BucketLike {
  put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string }; sha256?: string }): Promise<unknown>;
  get(key: string): Promise<(R2ObjectLike & { arrayBuffer(): Promise<ArrayBuffer> }) | null>;
  head(key: string): Promise<R2ObjectLike | null>;
  delete(key: string | string[]): Promise<void>;
  list(options?: { prefix?: string; cursor?: string; limit?: number }): Promise<{ objects: ({ key: string } & R2ObjectLike)[]; truncated: boolean; cursor?: string }>;
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

export class R2ObjectStore implements ObjectStore {
  private bucket: R2BucketLike;
  constructor(bucket: R2BucketLike) {
    this.bucket = bucket;
  }
  async put(key: string, bytes: Uint8Array, options?: { contentType?: string; sha256Hex?: string }) {
    await this.bucket.put(key, bytes, {
      httpMetadata: options?.contentType ? { contentType: options.contentType } : undefined,
      sha256: options?.sha256Hex,
    });
  }
  async get(key: string) {
    const o = await this.bucket.get(key);
    if (!o) return null;
    return { bytes: new Uint8Array(await o.arrayBuffer()), contentType: o.httpMetadata?.contentType };
  }
  async head(key: string) {
    const o = await this.bucket.head(key);
    if (!o) return null;
    return { size: o.size, uploadedAt: Math.floor(o.uploaded.getTime() / 1000), sha256Hex: o.checksums?.sha256 ? hex(o.checksums.sha256) : undefined };
  }
  async delete(key: string) {
    await this.bucket.delete(key);
  }
  async list(prefix: string) {
    const out: { key: string; uploadedAt: number; size: number }[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({ prefix, cursor, limit: 1000 });
      for (const o of page.objects) out.push({ key: o.key, uploadedAt: Math.floor(o.uploaded.getTime() / 1000), size: o.size });
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return out;
  }
}
