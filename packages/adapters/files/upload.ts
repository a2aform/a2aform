// 上传流水线：限长读取 → 类型嗅探 → 写入私有对象（隔离）→ 登记 QUARANTINED → 安全检查 → READY → 绑定。
// 任何失败都不改变该字段原有绑定；未通过检查的对象保持隔离，之后由清理任务处理。
import type { Clock, FileScanner, MediaType, ObjectStore, UploadMetadataStore } from "./ports.ts";
import { effectiveLimits, readBounded, sanitizeFilename, sha256Hex, sniffMediaType, randomId, type Body, type FieldFileLimits } from "./inspect.ts";

export interface UploadDeps {
  objects: ObjectStore;
  metadata: UploadMetadataStore;
  scanner: FileScanner;
  now: Clock;
  newId?: (prefix: string) => string;
}

export interface UploadInput {
  tenantId: string;
  caseId: string;
  fieldKey: string;
  expectedVersion: number;
  filename: string;
  declaredMediaType?: string;
  body: Body;
  fieldLimits?: FieldFileLimits;
}

export type UploadFailureCode =
  | "FILE_TOO_LARGE"
  | "FILE_EMPTY"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "MEDIA_TYPE_MISMATCH"
  | "FILE_REJECTED"
  | "SCAN_UNAVAILABLE"
  | "STORAGE_UNAVAILABLE"
  | "VERSION_CONFLICT"
  | "INVALID_FIELD_KEY";

export interface ParsedAttachmentFieldKey {
  raw: string;
  groupKey?: string;
  itemIndex?: number;
  childKey?: string;
}

const TOP_LEVEL_FIELD_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
const REPEATED_GROUP_FIELD_RE = /^([a-zA-Z][a-zA-Z0-9_]{0,63})\[(\d+)\]\.([a-zA-Z][a-zA-Z0-9_]{0,63})$/;

/**
 * 解析顶层附件字段键（如 signedProof）或重复字段组具体条目附件键（如 items[1].receiptFile）。
 * 非法键返回 null，防止路径注入或跨条目串绑。
 */
export function parseAttachmentFieldKey(fieldKey: string): ParsedAttachmentFieldKey | null {
  if (typeof fieldKey !== "string" || fieldKey.length === 0 || fieldKey.length > 140) return null;
  if (TOP_LEVEL_FIELD_RE.test(fieldKey)) {
    return { raw: fieldKey };
  }
  const m = REPEATED_GROUP_FIELD_RE.exec(fieldKey);
  if (!m) return null;
  const idx = Number.parseInt(m[2]!, 10);
  if (!Number.isInteger(idx) || idx < 0 || idx > 999) return null;
  return {
    raw: fieldKey,
    groupKey: m[1]!,
    itemIndex: idx,
    childKey: m[3]!,
  };
}

export type UploadOutcome =
  | {
      ok: true;
      attachmentId: string;
      fieldKey: string;
      version: number;
      mediaType: MediaType;
      sizeBytes: number;
      filename: string;
      sha256Hex: string;
      replacedAttachmentId: string | null;
    }
  | {
      ok: false;
      code: UploadFailureCode;
      httpStatus: 409 | 413 | 415 | 422 | 503;
      retryable: boolean;
      limitBytes?: number;
      acceptedMediaTypes?: readonly MediaType[];
      /** 已写入但未绑定的隔离附件，供清理任务回收。 */
      quarantinedAttachmentId?: string;
    };

export function objectKeyFor(tenantId: string, caseId: string, attachmentId: string): string {
  // 每次上传使用新的随机对象键；替换不覆盖旧对象。键不暴露给客户端。
  return `t/${encodeURIComponent(tenantId)}/c/${encodeURIComponent(caseId)}/o/${attachmentId}`;
}

export async function uploadAttachment(deps: UploadDeps, input: UploadInput): Promise<UploadOutcome> {
  if (!parseAttachmentFieldKey(input.fieldKey)) {
    return { ok: false, code: "INVALID_FIELD_KEY", httpStatus: 422, retryable: false };
  }
  const limits = effectiveLimits(input.fieldLimits);
  const read = await readBounded(input.body, limits.maxBytes);
  if (!read.ok) {
    if (read.reason === "TOO_LARGE") return { ok: false, code: "FILE_TOO_LARGE", httpStatus: 413, retryable: true, limitBytes: read.limit };
    return { ok: false, code: "FILE_EMPTY", httpStatus: 422, retryable: true };
  }
  const bytes = read.bytes;
  const sniffed = sniffMediaType(bytes);
  if (!sniffed || !limits.acceptedMediaTypes.includes(sniffed)) {
    return { ok: false, code: "UNSUPPORTED_MEDIA_TYPE", httpStatus: 415, retryable: true, acceptedMediaTypes: limits.acceptedMediaTypes };
  }
  const declared = input.declaredMediaType?.split(";")[0]?.trim().toLowerCase();
  if (declared && declared !== "application/octet-stream" && declared !== sniffed) {
    return { ok: false, code: "MEDIA_TYPE_MISMATCH", httpStatus: 415, retryable: true, acceptedMediaTypes: limits.acceptedMediaTypes };
  }

  const newId = deps.newId ?? randomId;
  const attachmentId = newId("at_");
  const objectKey = objectKeyFor(input.tenantId, input.caseId, attachmentId);
  const sha = await sha256Hex(bytes);
  const previous = await deps.metadata.getBinding(input.tenantId, input.caseId, input.fieldKey);

  try {
    await deps.objects.put(objectKey, bytes, { contentType: sniffed, sha256Hex: sha });
  } catch {
    return { ok: false, code: "STORAGE_UNAVAILABLE", httpStatus: 503, retryable: true };
  }
  try {
    await deps.metadata.insertQuarantined({
      tenantId: input.tenantId,
      caseId: input.caseId,
      attachmentId,
      fieldKey: input.fieldKey,
      objectKey,
      filename: sanitizeFilename(input.filename, sniffed),
      mediaType: sniffed,
      sizeBytes: bytes.byteLength,
      state: "QUARANTINED",
      createdAt: deps.now(),
      sha256Hex: sha,
    });
  } catch {
    // R2 写成功但 D1 失败：尽力删除对象；删除失败则留下孤儿，由清理任务按对象键对账。
    await deps.objects.delete(objectKey).catch(() => {});
    return { ok: false, code: "STORAGE_UNAVAILABLE", httpStatus: 503, retryable: true };
  }

  let verdict;
  try {
    verdict = await deps.scanner.scan({ bytes, mediaType: sniffed, sha256Hex: sha });
  } catch {
    verdict = { kind: "UNAVAILABLE" as const, engine: deps.scanner.name, reason: "SCANNER_ERROR" };
  }
  if (verdict.kind === "INFECTED") {
    await deps.metadata.transition(input.tenantId, attachmentId, ["QUARANTINED"], "REJECTED");
    return { ok: false, code: "FILE_REJECTED", httpStatus: 422, retryable: true, quarantinedAttachmentId: attachmentId };
  }
  if (verdict.kind !== "CLEAN") {
    // 扫描超时或服务不可用：返回可重试失败，保留原稿，隔离对象留待后台清理。
    return { ok: false, code: "SCAN_UNAVAILABLE", httpStatus: 503, retryable: true, quarantinedAttachmentId: attachmentId };
  }
  if (!(await deps.metadata.transition(input.tenantId, attachmentId, ["QUARANTINED"], "READY"))) {
    return { ok: false, code: "STORAGE_UNAVAILABLE", httpStatus: 503, retryable: true, quarantinedAttachmentId: attachmentId };
  }
  const bound = await deps.metadata.bindIfReady({
    tenantId: input.tenantId,
    caseId: input.caseId,
    fieldKey: input.fieldKey,
    attachmentId,
    expectedVersion: input.expectedVersion,
  });
  if (!bound) {
    // 版本冲突或状态不允许：新附件保持 READY 但未绑定，成为可清理对象；旧绑定不变。
    return { ok: false, code: "VERSION_CONFLICT", httpStatus: 409, retryable: true, quarantinedAttachmentId: attachmentId };
  }
  return {
    ok: true,
    attachmentId,
    fieldKey: input.fieldKey,
    version: bound.version,
    mediaType: sniffed,
    sizeBytes: bytes.byteLength,
    filename: sanitizeFilename(input.filename, sniffed),
    sha256Hex: sha,
    replacedAttachmentId: previous,
  };
}
