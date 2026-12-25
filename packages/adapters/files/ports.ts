// G07 文件适配层的端口定义。只依赖 Web 标准 API，可在 Workers 与 Node 24 运行。
// 身份、租户与案件上下文必须由服务端（G02/G03）核验后传入，不能来自客户端自报。

export type MediaType = "application/pdf" | "image/jpeg" | "image/png";
export type UploadState = "QUARANTINED" | "READY" | "REJECTED" | "PURGE_PENDING";

export interface ByteRange {
  offset: number;
  length?: number;
}

export interface RangeObjectResult {
  bytes: Uint8Array;
  totalSize: number;
  offset: number;
  length: number;
  contentType?: string;
  etag?: string;
}

export interface StreamObjectResult {
  stream: ReadableStream<Uint8Array>;
  totalSize: number;
  offset: number;
  length: number;
  contentType?: string;
  etag?: string;
}

/** 私有对象存储端口。R2 绑定结构上满足此接口；测试使用内存实现。 */
export interface ObjectStore {
  put(key: string, bytes: Uint8Array, options?: { contentType?: string; sha256Hex?: string }): Promise<void>;
  get(key: string): Promise<{ bytes: Uint8Array; contentType?: string } | null>;
  /** 可选分片读取，支持 R2 原生 Range 读取避免大包全量缓冲进 Worker 内存。 */
  getRange?(key: string, range: ByteRange): Promise<RangeObjectResult | null>;
  /** 可选流式读取，支持整包或 Range 分片流式下发。 */
  getStream?(key: string, range?: ByteRange): Promise<StreamObjectResult | null>;
  head(key: string): Promise<{ size: number; uploadedAt: number; sha256Hex?: string } | null>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<{ key: string; uploadedAt: number; size: number }[]>;
}

export interface UploadRecord {
  tenantId: string;
  caseId: string;
  attachmentId: string;
  fieldKey: string;
  objectKey: string;
  filename: string;
  mediaType: MediaType;
  sizeBytes: number;
  state: UploadState;
  createdAt: number;
  sha256Hex: string;
}

/**
 * 附件元数据端口。D1 实现归 G03；本包提供内存与 node:sqlite 测试替身。
 * 所有方法必须带 tenant_id（案件子对象另带 case_id）。
 */
export interface UploadMetadataStore {
  insertQuarantined(record: UploadRecord): Promise<void>;
  getUpload(tenantId: string, attachmentId: string): Promise<UploadRecord | null>;
  /** 条件更新状态，返回是否命中。 */
  transition(tenantId: string, attachmentId: string, from: UploadState[], to: UploadState): Promise<boolean>;
  /**
   * 将 READY 附件绑定到工作副本字段。必须原子地：核验附件为同案同字段 READY、
   * 替换 case_files 绑定、案件 version+1 且 expectedVersion 匹配。失败返回 null 且不改绑定。
   */
  bindIfReady(input: {
    tenantId: string;
    caseId: string;
    fieldKey: string;
    attachmentId: string;
    expectedVersion: number;
  }): Promise<{ version: number } | null>;
  getBinding(tenantId: string, caseId: string, fieldKey: string): Promise<string | null>;
  /** 工作副本 case_files 或任一 submission_files 是否引用该附件。 */
  isReferenced(tenantId: string, attachmentId: string): Promise<boolean>;
  listByStates(states: UploadState[], createdBefore: number, limit: number): Promise<UploadRecord[]>;
  /** 清理中的记录：仅在仍为 PURGE_PENDING 且无引用时删除元数据。 */
  deletePurged(tenantId: string, attachmentId: string): Promise<boolean>;
  /** 已知对象键集合（用于识别 R2 中没有元数据的孤儿）。 */
  knownObjectKeys(): Promise<Set<string>>;
}

export type ScanVerdict =
  | { kind: "CLEAN"; engine: string }
  | { kind: "INFECTED"; engine: string; signature?: string }
  | { kind: "UNAVAILABLE"; engine: string; reason: string }
  | { kind: "TIMEOUT"; engine: string };

/** 文件安全检查服务接口。结果只能由服务端扫描产生，不接受调用方自报。 */
export interface FileScanner {
  readonly name: string;
  scan(input: { bytes: Uint8Array; mediaType: MediaType; sha256Hex: string }): Promise<ScanVerdict>;
}

export type Clock = () => number; // Unix 秒
