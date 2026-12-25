// Cloudflare Queues 11 类幂等异步作业处理器、退避重试与死信队列（EX-13 / AF-046）：
// 覆盖全部 11 类作业：
//  1. PACKAGE_BUILD        (模板包生成)
//  2. CATALOG_IMPORT       (数据导入)
//  3. INCREMENTAL_SYNC     (增量同步)
//  4. FILE_INSPECT         (文件检查)
//  5. CONTRIBUTION_SCREEN  (投稿内容检查)
//  6. NOTIFICATION_SEND    (通知发送)
//  7. REVIEW_NOTIFY        (审核通知)
//  8. CATALOG_UPDATE       (目录更新)
//  9. REVOCATION_PROPAGATE (撤回传播)
// 10. CACHE_INVALIDATE     (缓存失效)
// 11. TEMP_FILE_CLEANUP    (临时文件清理)

import type { ExecutionContextLike, JobsPort, MessageBatchLike as ContractsBatchLike, ScheduledControllerLike, WorkerEnv } from "@a2aform/contracts";
import type { Clock } from "./outbox-ports.ts";
import type { MessageBatchLike } from "./consumer.ts";

export const ASYNC_JOB_TYPES = [
  "PACKAGE_BUILD",
  "CATALOG_IMPORT",
  "INCREMENTAL_SYNC",
  "FILE_INSPECT",
  "CONTRIBUTION_SCREEN",
  "NOTIFICATION_SEND",
  "REVIEW_NOTIFY",
  "CATALOG_UPDATE",
  "REVOCATION_PROPAGATE",
  "CACHE_INVALIDATE",
  "TEMP_FILE_CLEANUP",
] as const;
export type AsyncJobType = (typeof ASYNC_JOB_TYPES)[number];

export interface AsyncJobEnvelope<TPayload = Record<string, unknown>> {
  jobId: string;
  eventId: string;
  type: AsyncJobType;
  version: number;
  tenantId: string;
  createdAt: string;
  attemptCount: number;
  idempotencyKey: string;
  maxRetries: number;
  payload: TPayload;
}

export type AsyncJobState = "PENDING" | "RUNNING" | "COMPLETED" | "RETRY_SCHEDULED" | "DEAD";

export interface JobFailureRecord {
  attempt: number;
  code: string;
  message: string;
  retryable: boolean;
  at: number;
}

export interface AsyncJobRecord {
  jobId: string;
  eventId: string;
  type: AsyncJobType;
  version: number;
  tenantId: string;
  idempotencyKey: string;
  state: AsyncJobState;
  attemptCount: number;
  maxRetries: number;
  createdAt: string;
  nextAttemptAt: number;
  completedAt?: number;
  deadLetteredAt?: number;
  resultSummary?: string;
  failures: JobFailureRecord[];
  replayedBy?: string[];
  envelope: AsyncJobEnvelope;
}

export interface DeadLetterJobRecord {
  jobId: string;
  eventId: string;
  type: AsyncJobType;
  tenantId: string;
  idempotencyKey: string;
  reason: string;
  attempts: number;
  deadAt: number;
  envelope: AsyncJobEnvelope;
}

export interface AsyncJobStore {
  getById(jobId: string): Promise<AsyncJobRecord | null>;
  getByIdempotency(tenantId: string, type: AsyncJobType, idempotencyKey: string): Promise<AsyncJobRecord | null>;
  /** 原子登记或幂等复用作业记录；若已存在同幂等键记录，返回 created=false 与原记录。 */
  register(envelope: AsyncJobEnvelope): Promise<{ created: boolean; record: AsyncJobRecord }>;
  /** 独占领取为 RUNNING，attemptCount + 1。仅 PENDING / RETRY_SCHEDULED 可领取。 */
  claim(jobId: string): Promise<AsyncJobRecord | null>;
  markCompleted(jobId: string, at: number, resultSummary?: string): Promise<boolean>;
  markRetry(jobId: string, nextAttemptAt: number, failure: JobFailureRecord): Promise<boolean>;
  markDead(jobId: string, at: number, failure: JobFailureRecord): Promise<boolean>;
  replayDead(jobId: string, operatorId: string, now: number): Promise<boolean>;
  listDeadLetters(): Promise<DeadLetterJobRecord[]>;
  listDueRetries(now: number, limit: number): Promise<AsyncJobRecord[]>;
}

export class MemoryAsyncJobStore implements AsyncJobStore {
  readonly jobs = new Map<string, AsyncJobRecord>();
  private readonly idemIndex = new Map<string, string>();
  readonly deadLetters = new Map<string, DeadLetterJobRecord>();

  private idemKey(tenantId: string, type: AsyncJobType, key: string): string {
    return `${tenantId}|${type}|${key}`;
  }

  async getById(jobId: string): Promise<AsyncJobRecord | null> {
    const r = this.jobs.get(jobId);
    return r ? structuredClone(r) : null;
  }

  async getByIdempotency(tenantId: string, type: AsyncJobType, idempotencyKey: string): Promise<AsyncJobRecord | null> {
    const id = this.idemIndex.get(this.idemKey(tenantId, type, idempotencyKey));
    if (!id) return null;
    return this.getById(id);
  }

  async register(envelope: AsyncJobEnvelope): Promise<{ created: boolean; record: AsyncJobRecord }> {
    const ik = this.idemKey(envelope.tenantId, envelope.type, envelope.idempotencyKey);
    const existingId = this.idemIndex.get(ik) ?? (this.jobs.has(envelope.jobId) ? envelope.jobId : undefined);
    if (existingId) {
      const existing = this.jobs.get(existingId)!;
      return { created: false, record: structuredClone(existing) };
    }
    const rec: AsyncJobRecord = {
      jobId: envelope.jobId,
      eventId: envelope.eventId,
      type: envelope.type,
      version: envelope.version,
      tenantId: envelope.tenantId,
      idempotencyKey: envelope.idempotencyKey,
      state: "PENDING",
      attemptCount: 0,
      maxRetries: Math.max(1, envelope.maxRetries),
      createdAt: envelope.createdAt,
      nextAttemptAt: 0,
      failures: [],
      envelope: structuredClone(envelope),
    };
    this.jobs.set(envelope.jobId, rec);
    this.idemIndex.set(ik, envelope.jobId);
    return { created: true, record: structuredClone(rec) };
  }

  async claim(jobId: string): Promise<AsyncJobRecord | null> {
    const rec = this.jobs.get(jobId);
    if (!rec) return null;
    if (rec.state !== "PENDING" && rec.state !== "RETRY_SCHEDULED") return null;
    rec.state = "RUNNING";
    rec.attemptCount += 1;
    return structuredClone(rec);
  }

  async markCompleted(jobId: string, at: number, resultSummary?: string): Promise<boolean> {
    const rec = this.jobs.get(jobId);
    if (!rec || rec.state !== "RUNNING") return false;
    rec.state = "COMPLETED";
    rec.completedAt = at;
    rec.resultSummary = resultSummary;
    this.deadLetters.delete(jobId);
    return true;
  }

  async markRetry(jobId: string, nextAttemptAt: number, failure: JobFailureRecord): Promise<boolean> {
    const rec = this.jobs.get(jobId);
    if (!rec || rec.state !== "RUNNING") return false;
    rec.state = "RETRY_SCHEDULED";
    rec.nextAttemptAt = nextAttemptAt;
    rec.failures.push({ ...failure });
    return true;
  }

  async markDead(jobId: string, at: number, failure: JobFailureRecord): Promise<boolean> {
    const rec = this.jobs.get(jobId);
    if (!rec || rec.state === "COMPLETED") return false;
    rec.state = "DEAD";
    rec.deadLetteredAt = at;
    rec.failures.push({ ...failure });
    this.deadLetters.set(jobId, {
      jobId: rec.jobId,
      eventId: rec.eventId,
      type: rec.type,
      tenantId: rec.tenantId,
      idempotencyKey: rec.idempotencyKey,
      reason: `${failure.code}:${failure.message}`,
      attempts: rec.attemptCount,
      deadAt: at,
      envelope: structuredClone(rec.envelope),
    });
    return true;
  }

  async replayDead(jobId: string, operatorId: string, now: number): Promise<boolean> {
    if (!operatorId) return false;
    const rec = this.jobs.get(jobId);
    if (!rec || rec.state !== "DEAD") return false;
    rec.state = "PENDING";
    rec.nextAttemptAt = now;
    rec.attemptCount = 0;
    rec.replayedBy = [...(rec.replayedBy ?? []), `${operatorId}@${now}`];
    this.deadLetters.delete(jobId);
    return true;
  }

  async listDeadLetters(): Promise<DeadLetterJobRecord[]> {
    return [...this.deadLetters.values()].map((d) => structuredClone(d));
  }

  async listDueRetries(now: number, limit: number): Promise<AsyncJobRecord[]> {
    return [...this.jobs.values()]
      .filter((r) => (r.state === "RETRY_SCHEDULED" || r.state === "PENDING") && r.nextAttemptAt <= now)
      .sort((a, b) => a.nextAttemptAt - b.nextAttemptAt)
      .slice(0, limit)
      .map((r) => structuredClone(r));
  }
}

export type AsyncJobHandlerResult =
  | { ok: true; summary?: string }
  | { ok: false; code: string; message: string; retryable: boolean };

export type AsyncJobHandler = (envelope: AsyncJobEnvelope) => Promise<AsyncJobHandlerResult>;

export type AsyncJobHandlers = Partial<Record<AsyncJobType, AsyncJobHandler>>;

export interface AsyncJobProcessorOptions {
  backoffBaseSeconds: number;
  backoffMaxSeconds: number;
  defaultMaxRetries: number;
}

export const DEFAULT_ASYNC_JOB_OPTIONS: AsyncJobProcessorOptions = {
  backoffBaseSeconds: 15,
  backoffMaxSeconds: 1800,
  defaultMaxRetries: 5,
};

export function computeJobBackoffSeconds(attempt: number, opts: AsyncJobProcessorOptions = DEFAULT_ASYNC_JOB_OPTIONS): number {
  return Math.min(opts.backoffMaxSeconds, opts.backoffBaseSeconds * 2 ** Math.max(0, attempt - 1));
}

export function createAsyncJobEnvelope<TPayload = Record<string, unknown>>(input: {
  jobId: string;
  eventId: string;
  type: AsyncJobType;
  tenantId: string;
  idempotencyKey: string;
  payload: TPayload;
  version?: number;
  maxRetries?: number;
  createdAt?: string;
}): AsyncJobEnvelope<TPayload> {
  return {
    jobId: input.jobId,
    eventId: input.eventId,
    type: input.type,
    version: input.version ?? 1,
    tenantId: input.tenantId,
    createdAt: input.createdAt ?? new Date().toISOString(),
    attemptCount: 0,
    idempotencyKey: input.idempotencyKey,
    maxRetries: input.maxRetries ?? DEFAULT_ASYNC_JOB_OPTIONS.defaultMaxRetries,
    payload: input.payload,
  };
}

export function isAsyncJobEnvelope(body: unknown): body is AsyncJobEnvelope {
  if (!body || typeof body !== "object") return false;
  const b = body as Record<string, unknown>;
  if (typeof b.jobId !== "string" || typeof b.eventId !== "string" || typeof b.idempotencyKey !== "string") return false;
  if (typeof b.tenantId !== "string" || typeof b.createdAt !== "string") return false;
  if (typeof b.version !== "number" || !Number.isInteger(b.version) || b.version < 1) return false;
  if (typeof b.type !== "string" || !(ASYNC_JOB_TYPES as readonly string[]).includes(b.type)) return false;
  if (typeof b.maxRetries !== "number" || !Number.isInteger(b.maxRetries) || b.maxRetries < 1) return false;
  return true;
}

export type AsyncJobConsumeOutcome =
  | { status: "COMPLETED"; jobId: string; summary?: string }
  | { status: "ALREADY_COMPLETED"; jobId: string }
  | { status: "IN_FLIGHT_BUSY"; jobId: string; retryAfterSeconds: number }
  | { status: "RETRY_SCHEDULED"; jobId: string; retryAfterSeconds: number }
  | { status: "DEAD"; jobId: string; reason: string }
  | { status: "INVALID_ENVELOPE" };

export interface AsyncJobProcessorDeps {
  store: AsyncJobStore;
  handlers: AsyncJobHandlers;
  now: Clock;
  dlqProducer?: { send(message: AsyncJobEnvelope): Promise<void> };
  options?: Partial<AsyncJobProcessorOptions>;
}

/**
 * 幂等消费单条异步作业：
 * - 相同 (tenantId, type, idempotencyKey) 或 jobId 已 COMPLETED 时直接返回 ALREADY_COMPLETED，零副作用重放；
 * - 失败按指数退避重试，达到 maxRetries 或永久失败时进入 DEAD 并写入死信队列记录。
 */
export async function processAsyncJob(deps: AsyncJobProcessorDeps, rawBody: unknown): Promise<AsyncJobConsumeOutcome> {
  if (!isAsyncJobEnvelope(rawBody)) {
    return { status: "INVALID_ENVELOPE" };
  }
  const opts: AsyncJobProcessorOptions = { ...DEFAULT_ASYNC_JOB_OPTIONS, ...deps.options };
  const { record } = await deps.store.register(rawBody);
  if (record.state === "COMPLETED") {
    return { status: "ALREADY_COMPLETED", jobId: record.jobId };
  }
  if (record.state === "DEAD") {
    return { status: "DEAD", jobId: record.jobId, reason: "ALREADY_DEAD" };
  }
  if (record.state === "RUNNING") {
    return { status: "IN_FLIGHT_BUSY", jobId: record.jobId, retryAfterSeconds: opts.backoffBaseSeconds };
  }

  const claimed = await deps.store.claim(record.jobId);
  if (!claimed) {
    return { status: "IN_FLIGHT_BUSY", jobId: record.jobId, retryAfterSeconds: opts.backoffBaseSeconds };
  }

  const handler = deps.handlers[claimed.type];
  const now = deps.now();
  if (!handler) {
    const failure: JobFailureRecord = {
      attempt: claimed.attemptCount,
      code: "HANDLER_NOT_REGISTERED",
      message: `No handler registered for job type ${claimed.type}`,
      retryable: false,
      at: now,
    };
    await deps.store.markDead(claimed.jobId, now, failure);
    await deps.dlqProducer?.send({ ...claimed.envelope, attemptCount: claimed.attemptCount }).catch(() => {});
    return { status: "DEAD", jobId: claimed.jobId, reason: failure.code };
  }

  let res: AsyncJobHandlerResult;
  try {
    res = await handler({ ...claimed.envelope, attemptCount: claimed.attemptCount });
  } catch (err) {
    res = {
      ok: false,
      code: "HANDLER_EXCEPTION",
      message: err instanceof Error ? err.message : "Unhandled exception",
      retryable: true,
    };
  }

  if (res.ok) {
    await deps.store.markCompleted(claimed.jobId, deps.now(), res.summary);
    return { status: "COMPLETED", jobId: claimed.jobId, summary: res.summary };
  }

  const failure: JobFailureRecord = {
    attempt: claimed.attemptCount,
    code: res.code,
    message: res.message,
    retryable: res.retryable,
    at: deps.now(),
  };
  const exhausted = !res.retryable || claimed.attemptCount >= claimed.maxRetries;
  if (exhausted) {
    await deps.store.markDead(claimed.jobId, deps.now(), failure);
    await deps.dlqProducer?.send({ ...claimed.envelope, attemptCount: claimed.attemptCount }).catch(() => {});
    return { status: "DEAD", jobId: claimed.jobId, reason: failure.code };
  }

  const delay = computeJobBackoffSeconds(claimed.attemptCount, opts);
  await deps.store.markRetry(claimed.jobId, deps.now() + delay, failure);
  return { status: "RETRY_SCHEDULED", jobId: claimed.jobId, retryAfterSeconds: delay };
}

/** Cloudflare Queues 异步作业批次消费者。 */
export async function handleAsyncJobBatch(
  deps: AsyncJobProcessorDeps,
  batch: MessageBatchLike,
): Promise<AsyncJobConsumeOutcome[]> {
  const outcomes: AsyncJobConsumeOutcome[] = [];
  for (const m of batch.messages) {
    const out = await processAsyncJob(deps, m.body);
    outcomes.push(out);
    if (out.status === "IN_FLIGHT_BUSY" || out.status === "RETRY_SCHEDULED") {
      m.retry({ delaySeconds: out.retryAfterSeconds });
    } else {
      m.ack();
    }
  }
  return outcomes;
}

/** 死信队列消费：将未完成作业标记为可见 DEAD，绝不自动重试产生重复副作用。 */
export async function handleAsyncJobDlqBatch(
  deps: { store: AsyncJobStore; now: Clock },
  batch: MessageBatchLike,
): Promise<string[]> {
  const recorded: string[] = [];
  for (const m of batch.messages) {
    if (isAsyncJobEnvelope(m.body)) {
      const { record } = await deps.store.register(m.body);
      if (record.state !== "COMPLETED" && record.state !== "DEAD") {
        await deps.store.markDead(record.jobId, deps.now(), {
          attempt: Math.max(record.attemptCount, m.attempts),
          code: "DLQ_DELIVERED",
          message: "Exhausted queue retries and routed to DLQ",
          retryable: false,
          at: deps.now(),
        });
      }
      recorded.push(record.jobId);
    }
    m.ack();
  }
  return recorded;
}

/** 运营人工重放死信作业：要求操作人 ID，保留原 jobId/eventId。 */
export async function replayDeadAsyncJob(
  deps: { store: AsyncJobStore; now: Clock },
  input: { jobId: string; operatorId: string },
): Promise<"REQUEUED" | "NOT_FOUND" | "NOT_DEAD" | "OPERATOR_REQUIRED"> {
  if (!input.operatorId.trim()) return "OPERATOR_REQUIRED";
  const rec = await deps.store.getById(input.jobId);
  if (!rec) return "NOT_FOUND";
  if (rec.state !== "DEAD") return "NOT_DEAD";
  const ok = await deps.store.replayDead(input.jobId, input.operatorId, deps.now());
  return ok ? "REQUEUED" : "NOT_DEAD";
}

/**
 * 组合 G07 统一 JobsPort（供 G00-B 直接挂到 WorkerDeps.jobs）：
 * 同时分派 11 类异步作业消息与既有 outbox 通知消息、DLQ 与 Cron 清扫。
 */
export function createG07JobsPort(deps: {
  asyncJobs?: AsyncJobProcessorDeps;
  onLegacyNotifyBatch?: (batch: ContractsBatchLike<unknown>, env: WorkerEnv, ctx: ExecutionContextLike) => Promise<void>;
  onScheduledSweep?: (controller: ScheduledControllerLike, env: WorkerEnv, ctx: ExecutionContextLike) => Promise<void>;
}): JobsPort {
  return {
    async consume(batch, env, ctx): Promise<void> {
      const isDlq = batch.queue.toLowerCase().includes("dlq") || batch.queue.toLowerCase().includes("dead");
      const asyncMsgs: MessageBatchLike["messages"][number][] = [];
      const legacyMsgs: ContractsBatchLike<unknown>["messages"][number][] = [];

      for (const m of batch.messages) {
        if (isAsyncJobEnvelope(m.body)) {
          asyncMsgs.push({
            body: m.body,
            attempts: 1,
            ack: () => m.ack(),
            retry: (o) => m.retry(o),
          });
        } else {
          legacyMsgs.push(m);
        }
      }

      if (asyncMsgs.length > 0 && deps.asyncJobs) {
        const subBatch: MessageBatchLike = { queue: batch.queue, messages: asyncMsgs };
        if (isDlq) {
          await handleAsyncJobDlqBatch({ store: deps.asyncJobs.store, now: deps.asyncJobs.now }, subBatch);
        } else {
          await handleAsyncJobBatch(deps.asyncJobs, subBatch);
        }
      }

      if (legacyMsgs.length > 0 && deps.onLegacyNotifyBatch) {
        await deps.onLegacyNotifyBatch(
          {
            queue: batch.queue,
            messages: legacyMsgs,
            ackAll: () => batch.ackAll(),
            retryAll: (o) => batch.retryAll(o),
          },
          env,
          ctx,
        );
      }
    },

    async sweep(controller, env, ctx): Promise<void> {
      if (deps.asyncJobs) {
        const due = await deps.asyncJobs.store.listDueRetries(deps.asyncJobs.now(), 50);
        for (const job of due) {
          if (job.state === "RETRY_SCHEDULED") {
            await processAsyncJob(deps.asyncJobs, job.envelope);
          }
        }
      }
      if (deps.onScheduledSweep) {
        await deps.onScheduledSweep(controller, env, ctx);
      }
    },
  };
}
