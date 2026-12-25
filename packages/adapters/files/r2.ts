// Cloudflare R2 绑定适配。只依赖绑定的结构类型，不导入 SDK，也不创建资源。
import type { ByteRange, ObjectStore, RangeObjectResult, StreamObjectResult } from "./ports.ts";

interface R2ObjectLike {
  size: number;
  uploaded: Date;
  httpEtag?: string;
  etag?: string;
  httpMetadata?: { contentType?: string };
  checksums?: { sha256?: ArrayBuffer };
  body?: ReadableStream<Uint8Array>;
  arrayBuffer?(): Promise<ArrayBuffer>;
}
export interface R2GetOptions {
  range?: { offset?: number; length?: number; suffix?: number };
}
export interface R2BucketLike {
  put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string }; sha256?: string }): Promise<unknown>;
  get(key: string, options?: R2GetOptions): Promise<(R2ObjectLike & { arrayBuffer(): Promise<ArrayBuffer> }) | null>;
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
  async getRange(key: string, range: ByteRange): Promise<RangeObjectResult | null> {
    const meta = await this.bucket.head(key);
    if (!meta) return null;
    const offset = Math.max(0, Math.floor(range.offset));
    if (offset >= meta.size && meta.size > 0) return null;
    const requestedLen = range.length !== undefined ? Math.max(0, Math.floor(range.length)) : Math.max(0, meta.size - offset);
    const length = Math.min(requestedLen, Math.max(0, meta.size - offset));
    const o = await this.bucket.get(key, { range: { offset, length } });
    if (!o) return null;
    const raw = new Uint8Array(await o.arrayBuffer());
    // 某些简化 mock R2 实现可能忽略 range 参数返回整份字节，此处做兼容切片。
    const bytes = raw.byteLength > length && offset + length <= raw.byteLength ? raw.subarray(offset, offset + length) : raw;
    return {
      bytes: bytes.slice(),
      totalSize: meta.size,
      offset,
      length: bytes.byteLength,
      contentType: o.httpMetadata?.contentType ?? meta.httpMetadata?.contentType,
      etag: o.httpEtag ?? o.etag ?? meta.httpEtag ?? meta.etag,
    };
  }
  async getStream(key: string, range?: ByteRange): Promise<StreamObjectResult | null> {
    const meta = await this.bucket.head(key);
    if (!meta) return null;
    const offset = range ? Math.max(0, Math.floor(range.offset)) : 0;
    if (offset >= meta.size && meta.size > 0) return null;
    const requestedLen = range?.length !== undefined ? Math.max(0, Math.floor(range.length)) : Math.max(0, meta.size - offset);
    const length = Math.min(requestedLen, Math.max(0, meta.size - offset));
    const o = range ? await this.bucket.get(key, { range: { offset, length } }) : await this.bucket.get(key);
    if (!o) return null;
    if (o.body && (!range || o.size === length)) {
      return {
        stream: o.body,
        totalSize: meta.size,
        offset,
        length,
        contentType: o.httpMetadata?.contentType ?? meta.httpMetadata?.contentType,
        etag: o.httpEtag ?? o.etag ?? meta.httpEtag ?? meta.etag,
      };
    }
    const raw = new Uint8Array(await o.arrayBuffer());
    const sliced = range && raw.byteLength > length && offset + length <= raw.byteLength ? raw.subarray(offset, offset + length) : raw;
    const copy = sliced.slice();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        if (copy.byteLength > 0) controller.enqueue(copy);
        controller.close();
      },
    });
    return {
      stream,
      totalSize: meta.size,
      offset,
      length: copy.byteLength,
      contentType: o.httpMetadata?.contentType ?? meta.httpMetadata?.contentType,
      etag: o.httpEtag ?? o.etag ?? meta.httpEtag ?? meta.etag,
    };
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
