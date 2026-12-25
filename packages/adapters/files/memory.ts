// 内存测试替身：私有对象存储与附件元数据。不连接 Cloudflare。
import type { ByteRange, ObjectStore, RangeObjectResult, StreamObjectResult, UploadMetadataStore, UploadRecord, UploadState } from "./ports.ts";

export class MemoryObjectStore implements ObjectStore {
  private objects = new Map<string, { bytes: Uint8Array; contentType?: string; uploadedAt: number; sha256Hex?: string }>();
  now: () => number;
  failNextPut = false;
  failNextDelete = false;
  constructor(now: () => number = () => Math.floor(Date.now() / 1000)) {
    this.now = now;
  }
  async put(key: string, bytes: Uint8Array, options?: { contentType?: string; sha256Hex?: string }) {
    if (this.failNextPut) {
      this.failNextPut = false;
      throw new Error("OBJECT_STORE_UNAVAILABLE");
    }
    this.objects.set(key, { bytes: bytes.slice(), contentType: options?.contentType, uploadedAt: this.now(), sha256Hex: options?.sha256Hex });
  }
  async get(key: string) {
    const o = this.objects.get(key);
    return o ? { bytes: o.bytes.slice(), contentType: o.contentType } : null;
  }
  async getRange(key: string, range: ByteRange): Promise<RangeObjectResult | null> {
    const o = this.objects.get(key);
    if (!o) return null;
    const totalSize = o.bytes.byteLength;
    const offset = Math.max(0, Math.floor(range.offset));
    if (offset >= totalSize && totalSize > 0) return null;
    const reqLen = range.length !== undefined ? Math.max(0, Math.floor(range.length)) : Math.max(0, totalSize - offset);
    const length = Math.min(reqLen, Math.max(0, totalSize - offset));
    const slice = o.bytes.slice(offset, offset + length);
    return {
      bytes: slice,
      totalSize,
      offset,
      length: slice.byteLength,
      contentType: o.contentType,
      etag: o.sha256Hex ? `"${o.sha256Hex}"` : `"mem-${totalSize}-${o.uploadedAt}"`,
    };
  }
  async getStream(key: string, range?: ByteRange): Promise<StreamObjectResult | null> {
    const r = await this.getRange(key, range ?? { offset: 0 });
    if (!r) return null;
    const bytes = r.bytes;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunkSize = 16 * 1024;
        for (let i = 0; i < bytes.byteLength; i += chunkSize) {
          controller.enqueue(bytes.subarray(i, Math.min(bytes.byteLength, i + chunkSize)));
        }
        controller.close();
      },
    });
    return {
      stream,
      totalSize: r.totalSize,
      offset: r.offset,
      length: r.length,
      contentType: r.contentType,
      etag: r.etag,
    };
  }
  async head(key: string) {
    const o = this.objects.get(key);
    return o ? { size: o.bytes.length, uploadedAt: o.uploadedAt, sha256Hex: o.sha256Hex } : null;
  }
  async delete(key: string) {
    if (this.failNextDelete) {
      this.failNextDelete = false;
      throw new Error("OBJECT_STORE_UNAVAILABLE");
    }
    this.objects.delete(key);
  }
  async list(prefix: string) {
    return [...this.objects.entries()]
      .filter(([k]) => k.startsWith(prefix))
      .map(([key, o]) => ({ key, uploadedAt: o.uploadedAt, size: o.bytes.length }));
  }
  has(key: string) {
    return this.objects.has(key);
  }
  get size() {
    return this.objects.size;
  }
}

/**
 * 内存元数据替身。模拟 uploads / case_files / submission_files 的关键约束：
 * 只有 READY 可绑定；引用存在时不能进入 PURGE_PENDING。
 */
export class MemoryUploadMetadata implements UploadMetadataStore {
  uploads = new Map<string, UploadRecord>();
  bindings = new Map<string, string>(); // tenant|case|field -> attachmentId
  submissions = new Set<string>(); // tenant|attachmentId
  versions = new Map<string, number>(); // tenant|case -> version
  failNextInsert = false;
  failNextBind = false;

  private k(t: string, a: string) {
    return `${t}|${a}`;
  }
  setVersion(tenantId: string, caseId: string, v: number) {
    this.versions.set(`${tenantId}|${caseId}`, v);
  }
  getVersion(tenantId: string, caseId: string) {
    return this.versions.get(`${tenantId}|${caseId}`) ?? 1;
  }
  /** 模拟正式提交：把当前绑定写入 submission_files。 */
  snapshotSubmission(tenantId: string, caseId: string) {
    for (const [bk, att] of this.bindings) {
      const [t, c] = bk.split("|");
      if (t === tenantId && c === caseId) this.submissions.add(`${t}|${att}`);
    }
  }
  async insertQuarantined(r: UploadRecord) {
    if (this.failNextInsert) {
      this.failNextInsert = false;
      throw new Error("D1_WRITE_FAILED");
    }
    if (r.state !== "QUARANTINED") throw new Error("MUST_START_QUARANTINED");
    const key = this.k(r.tenantId, r.attachmentId);
    if (this.uploads.has(key)) throw new Error("DUPLICATE_ATTACHMENT");
    for (const u of this.uploads.values()) if (u.objectKey === r.objectKey) throw new Error("DUPLICATE_OBJECT_KEY");
    this.uploads.set(key, { ...r });
  }
  async getUpload(t: string, a: string) {
    const r = this.uploads.get(this.k(t, a));
    return r ? { ...r } : null;
  }
  async isReferenced(t: string, a: string) {
    if (this.submissions.has(`${t}|${a}`)) return true;
    for (const [bk, att] of this.bindings) if (bk.startsWith(`${t}|`) && att === a) return true;
    return false;
  }
  async transition(t: string, a: string, from: UploadState[], to: UploadState) {
    const r = this.uploads.get(this.k(t, a));
    if (!r || !from.includes(r.state)) return false;
    if (to === "PURGE_PENDING" && (await this.isReferenced(t, a))) return false;
    r.state = to;
    return true;
  }
  async bindIfReady(i: { tenantId: string; caseId: string; fieldKey: string; attachmentId: string; expectedVersion: number }) {
    if (this.failNextBind) {
      this.failNextBind = false;
      return null;
    }
    const r = this.uploads.get(this.k(i.tenantId, i.attachmentId));
    if (!r || r.state !== "READY" || r.caseId !== i.caseId || r.fieldKey !== i.fieldKey) return null;
    if (this.getVersion(i.tenantId, i.caseId) !== i.expectedVersion) return null;
    this.bindings.set(`${i.tenantId}|${i.caseId}|${i.fieldKey}`, i.attachmentId);
    const v = i.expectedVersion + 1;
    this.setVersion(i.tenantId, i.caseId, v);
    return { version: v };
  }
  async getBinding(t: string, c: string, f: string) {
    return this.bindings.get(`${t}|${c}|${f}`) ?? null;
  }
  async listByStates(states: UploadState[], createdBefore: number, limit: number) {
    return [...this.uploads.values()]
      .filter((u) => states.includes(u.state) && u.createdAt < createdBefore)
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(0, limit)
      .map((u) => ({ ...u }));
  }
  async deletePurged(t: string, a: string) {
    const r = this.uploads.get(this.k(t, a));
    if (!r || r.state !== "PURGE_PENDING" || (await this.isReferenced(t, a))) return false;
    this.uploads.delete(this.k(t, a));
    return true;
  }
  async knownObjectKeys() {
    return new Set([...this.uploads.values()].map((u) => u.objectKey));
  }
}
