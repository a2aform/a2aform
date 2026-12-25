// 受权读取：下载经 Worker 再验租户、案件与快照权限；私有桶不设公开访问；不向客户端暴露 object_key。
import type { MediaType, ObjectStore, UploadMetadataStore } from "./ports.ts";
import { parseAttachmentFieldKey } from "./upload.ts";

/** 服务端已核验的读取主体。 */
export type VerifiedReader =
  | { kind: "applicant"; tenantId: string; principalId: string }
  | { kind: "agent"; tenantId: string; principalId: string; allowedFields: readonly string[]; grantActive: boolean }
  | { kind: "reviewer"; tenantId: string; principalId: string };

/**
 * 由 G02/G03 提供的授权事实查询。实现必须按 tenant_id + case_id 查询，
 * 经办人事实须来自 reviewer_submissions（仅正式送达版本）。
 */
export interface FileAccessFacts {
  getCaseOwner(tenantId: string, caseId: string): Promise<{ applicantId: string; status: string } | null>;
  isCurrentBinding(tenantId: string, caseId: string, attachmentId: string): Promise<boolean>;
  /** 该附件是否出现在本案任一正式提交快照中。 */
  submittedVersionsOf(tenantId: string, caseId: string, attachmentId: string): Promise<number[]>;
  /** 经办人当前是否被分配该案且角色、账号、机构有效，并且该附件属于指定正式版本。 */
  reviewerCanRead(tenantId: string, reviewerId: string, caseId: string, version: number, attachmentId: string): Promise<boolean>;
}

export interface ReadRequest {
  reader: VerifiedReader;
  /** 路径中的租户由 Host 解析得到，必须与主体租户一致。 */
  tenantId: string;
  caseId: string;
  attachmentId: string;
  /** 经办人读取某轮正式快照时必填。 */
  submissionVersion?: number;
}

export type ReadOutcome =
  | { ok: true; bytes: Uint8Array; mediaType: MediaType; filename: string; headers: Record<string, string> }
  | { ok: false; httpStatus: 404 };

const DENY: ReadOutcome = { ok: false, httpStatus: 404 };

export async function authorizeAttachmentRead(
  deps: { metadata: UploadMetadataStore; facts: FileAccessFacts },
  req: ReadRequest,
): Promise<{ ok: true; objectKey: string; mediaType: MediaType; filename: string } | { ok: false }> {
  const { reader } = req;
  if (!reader.tenantId || reader.tenantId !== req.tenantId) return { ok: false };
  const rec = await deps.metadata.getUpload(req.tenantId, req.attachmentId);
  // 未检查（QUARANTINED）、被拒（REJECTED）、清理中（PURGE_PENDING）一律不开放。
  if (!rec || rec.caseId !== req.caseId || rec.state !== "READY") return { ok: false };
  const owner = await deps.facts.getCaseOwner(req.tenantId, req.caseId);
  if (!owner) return { ok: false };

  if (reader.kind === "reviewer") {
    if (req.submissionVersion === undefined) return { ok: false };
    const allowed = await deps.facts.reviewerCanRead(req.tenantId, reader.principalId, req.caseId, req.submissionVersion, req.attachmentId);
    return allowed ? { ok: true, objectKey: rec.objectKey, mediaType: rec.mediaType, filename: rec.filename } : { ok: false };
  }
  if (owner.applicantId !== reader.principalId) return { ok: false };
  if (reader.kind === "agent") {
    const parsed = parseAttachmentFieldKey(rec.fieldKey);
    const allowedField =
      reader.allowedFields.includes(rec.fieldKey) ||
      (parsed?.groupKey !== undefined &&
        (reader.allowedFields.includes(parsed.groupKey) ||
          reader.allowedFields.includes(`${parsed.groupKey}[].${parsed.childKey}`)));
    if (!reader.grantActive || !allowedField) return { ok: false };
  }
  // 申请人可读当前工作副本绑定，或本人历史正式提交中的原件（原件可回查）。撤回后仍可查已有回执附件。
  const current = await deps.facts.isCurrentBinding(req.tenantId, req.caseId, req.attachmentId);
  const submitted = (await deps.facts.submittedVersionsOf(req.tenantId, req.caseId, req.attachmentId)).length > 0;
  if (!current && !submitted) return { ok: false };
  if (current && owner.status === "WITHDRAWN" && !submitted) return { ok: false };
  return { ok: true, objectKey: rec.objectKey, mediaType: rec.mediaType, filename: rec.filename };
}

export async function readAttachment(
  deps: { objects: ObjectStore; metadata: UploadMetadataStore; facts: FileAccessFacts },
  req: ReadRequest,
): Promise<ReadOutcome> {
  const auth = await authorizeAttachmentRead(deps, req);
  if (!auth.ok) return DENY;
  const obj = await deps.objects.get(auth.objectKey);
  if (!obj) return DENY;
  const asciiName = auth.filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return {
    ok: true,
    bytes: obj.bytes,
    mediaType: auth.mediaType,
    filename: auth.filename,
    headers: {
      "Content-Type": auth.mediaType,
      "Content-Disposition": `inline; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(auth.filename)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; sandbox",
    },
  };
}
