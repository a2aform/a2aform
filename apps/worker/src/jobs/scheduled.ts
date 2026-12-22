// Cron（每 5 分钟）入口：回收过期生产者租约 → 对账超时发送 → 投递到期 outbox → 清理孤立文件。
// 每一步独立失败，互不阻断。确认与幂等记录的到期处理归 G03，可在此组合。
import type { ObjectStore, UploadMetadataStore } from "../../../../packages/adapters/files/ports.ts";
import { cleanupFiles, DEFAULT_CLEANUP_POLICY, type CleanupPolicy } from "../../../../packages/adapters/files/cleanup.ts";
import type { MailProvider } from "../../../../packages/adapters/notify/mail.ts";
import type { Clock, DeliveryJournal, OutboxStore, QueueProducer } from "./outbox-ports.ts";
import { dispatchDueOutbox } from "./dispatch.ts";
import { reconcileExpiredSending } from "./reconcile.ts";

export interface ScheduledDeps {
  outbox: OutboxStore;
  queue: QueueProducer;
  mail: MailProvider;
  journal: DeliveryJournal;
  objects: ObjectStore;
  metadata: UploadMetadataStore;
  now: Clock;
  /** Object key prefix scanned for orphan objects; defaults to "t/". */
  objectPrefix?: string;
}

export async function runScheduledJobs(deps: ScheduledDeps, opts: { cleanupPolicy?: CleanupPolicy; dispatchLimit?: number } = {}) {
  const errors: string[] = [];
  const step = async <T>(name: string, fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch {
      errors.push(name);
      return null;
    }
  };
  const reclaimed = await step("reclaim", () => deps.outbox.reclaimExpiredProducerLeases(deps.now()));
  const reconciled = await step("reconcile", () => reconcileExpiredSending(deps));
  const dispatched = await step("dispatch", () => dispatchDueOutbox(deps, { batchLimit: opts.dispatchLimit ?? 50, leaseSeconds: 300 }));
  const cleanup = await step("cleanup", () => cleanupFiles({ objects: deps.objects, metadata: deps.metadata, now: deps.now, objectPrefix: deps.objectPrefix }, opts.cleanupPolicy ?? DEFAULT_CLEANUP_POLICY));
  const counts = await step("counts", () => deps.outbox.counts());
  return { reclaimed, reconciled, dispatched, cleanup, counts, errors };
}
