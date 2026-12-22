// 孤立文件清理。删除前验证工作副本与历次正式件都不引用对象；先标记 PURGE_PENDING，再删 R2，最后删元数据。
import type { Clock, ObjectStore, UploadMetadataStore } from "./ports.ts";

export interface CleanupPolicy {
  /** 隔离/被拒对象保留时间，默认 24 小时。 */
  quarantineTtlSeconds: number;
  /** READY 但从未绑定成功的对象保留时间，默认 24 小时。 */
  unboundReadyTtlSeconds: number;
  /** R2 中没有元数据的对象的宽限期，默认 1 小时，避免误删正在写入的对象。 */
  orphanObjectGraceSeconds: number;
  batchLimit: number;
}
export const DEFAULT_CLEANUP_POLICY: CleanupPolicy = {
  quarantineTtlSeconds: 24 * 3600,
  unboundReadyTtlSeconds: 24 * 3600,
  orphanObjectGraceSeconds: 3600,
  batchLimit: 200,
};

export interface CleanupReport {
  purgedAttachments: number;
  purgedOrphanObjects: number;
  skippedReferenced: number;
  resumedPurges: number;
  errors: number;
}

export async function cleanupFiles(
  deps: { objects: ObjectStore; metadata: UploadMetadataStore; now: Clock; objectPrefix?: string },
  policy: CleanupPolicy = DEFAULT_CLEANUP_POLICY,
): Promise<CleanupReport> {
  const now = deps.now();
  const report: CleanupReport = { purgedAttachments: 0, purgedOrphanObjects: 0, skippedReferenced: 0, resumedPurges: 0, errors: 0 };

  // 1. 续做上次中断的 PURGE_PENDING。
  for (const rec of await deps.metadata.listByStates(["PURGE_PENDING"], now + 1, policy.batchLimit)) {
    if (await deps.metadata.isReferenced(rec.tenantId, rec.attachmentId)) {
      report.skippedReferenced++;
      continue;
    }
    try {
      await deps.objects.delete(rec.objectKey);
      if (await deps.metadata.deletePurged(rec.tenantId, rec.attachmentId)) report.resumedPurges++;
    } catch {
      report.errors++;
    }
  }

  // 2. 过期的隔离、被拒对象。
  const expiredQuarantine = await deps.metadata.listByStates(["QUARANTINED", "REJECTED"], now - policy.quarantineTtlSeconds, policy.batchLimit);
  // 3. 过期且未绑定的 READY 对象。
  const staleReady = await deps.metadata.listByStates(["READY"], now - policy.unboundReadyTtlSeconds, policy.batchLimit);
  for (const rec of [...expiredQuarantine, ...staleReady]) {
    if (await deps.metadata.isReferenced(rec.tenantId, rec.attachmentId)) {
      report.skippedReferenced++;
      continue;
    }
    const marked = await deps.metadata.transition(rec.tenantId, rec.attachmentId, [rec.state], "PURGE_PENDING");
    if (!marked) continue; // 并发绑定或引用出现时，条件更新失败，跳过。
    try {
      await deps.objects.delete(rec.objectKey);
      if (await deps.metadata.deletePurged(rec.tenantId, rec.attachmentId)) report.purgedAttachments++;
    } catch {
      report.errors++; // 保留 PURGE_PENDING，下次续做。
    }
  }

  // 4. R2 写入成功但 D1 无记录的孤儿对象。
  const known = await deps.metadata.knownObjectKeys();
  for (const obj of await deps.objects.list(deps.objectPrefix ?? "t/")) {
    if (known.has(obj.key)) continue;
    if (obj.uploadedAt > now - policy.orphanObjectGraceSeconds) continue;
    try {
      await deps.objects.delete(obj.key);
      report.purgedOrphanObjects++;
    } catch {
      report.errors++;
    }
  }
  return report;
}
