import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ASYNC_JOB_TYPES,
  MemoryAsyncJobStore,
  computeJobBackoffSeconds,
  createAsyncJobEnvelope,
  createG07JobsPort,
  handleAsyncJobBatch,
  handleAsyncJobDlqBatch,
  processAsyncJob,
  replayDeadAsyncJob,
  type AsyncJobEnvelope,
  type AsyncJobHandlers,
} from "./job-queue.ts";
import { MemoryOutboxStore, MemoryQueue } from "./memory-outbox.ts";
import { MemoryJournal, type RecipientDirectory } from "./outbox-ports.ts";
import { dispatchDueOutbox } from "./dispatch.ts";
import { consumeNotification } from "./consumer.ts";
import { DisabledMailProvider } from "../../../../packages/adapters/notify/mail.ts";
import { MemoryInAppNotificationStore, MockMailInbox } from "../../../../packages/adapters/notify/inbox.ts";

test("all 11 async job types execute with metadata, idempotent deduplication, and zero duplicate side effects (EX-13)", async () => {
  assert.equal(ASYNC_JOB_TYPES.length, 11);
  let nowSec = 10_000;
  const store = new MemoryAsyncJobStore();
  const executed = new Map<string, number>();
  const handlers: AsyncJobHandlers = {};
  for (const jobType of ASYNC_JOB_TYPES) {
    handlers[jobType] = async (env) => {
      executed.set(env.type, (executed.get(env.type) ?? 0) + 1);
      return { ok: true, summary: `done:${env.type}:${env.eventId}` };
    };
  }

  for (const jobType of ASYNC_JOB_TYPES) {
    const env = createAsyncJobEnvelope({
      jobId: `job_${jobType}`,
      eventId: `evt_${jobType}`,
      type: jobType,
      tenantId: "public",
      idempotencyKey: `idem_${jobType}_v1`,
      version: 1,
      maxRetries: 3,
      createdAt: "2026-12-25T00:00:00.000Z",
      payload: { ref: jobType },
    });
    const first = await processAsyncJob({ store, handlers, now: () => nowSec }, env);
    assert.equal(first.status, "COMPLETED");

    // Duplicate queue delivery with same idempotencyKey MUST NOT re-execute handler!
    const dupSameJob = await processAsyncJob({ store, handlers, now: () => nowSec }, env);
    assert.equal(dupSameJob.status, "ALREADY_COMPLETED");

    const dupNewJobSameIdem = await processAsyncJob(
      { store, handlers, now: () => nowSec },
      { ...env, jobId: `job_${jobType}_dup` },
    );
    assert.equal(dupNewJobSameIdem.status, "ALREADY_COMPLETED");
    assert.equal(executed.get(jobType), 1, `${jobType} must run exactly once`);
  }
  nowSec += 10;
});

test("async job backoff, retry exhaustion -> DLQ, failure recording, and audited operator replay (EX-13 / AF-046)", async () => {
  let nowSec = 20_000;
  const store = new MemoryAsyncJobStore();
  const dlqSent: AsyncJobEnvelope[] = [];
  let shouldFail = true;
  let successes = 0;

  const handlers: AsyncJobHandlers = {
    PACKAGE_BUILD: async () => {
      if (shouldFail) {
        return { ok: false, code: "R2_TRANSIENT", message: "R2 temporary 503", retryable: true };
      }
      successes += 1;
      return { ok: true, summary: "built_v2" };
    },
  };

  const env = createAsyncJobEnvelope({
    jobId: "job_pkg_1",
    eventId: "evt_pub_v2",
    type: "PACKAGE_BUILD",
    tenantId: "public",
    idempotencyKey: "pkg_build_v2",
    maxRetries: 3,
    payload: { catalogVersion: "2" },
  });

  const deps = {
    store,
    handlers,
    now: () => nowSec,
    dlqProducer: {
      async send(m: AsyncJobEnvelope) {
        dlqSent.push(m);
      },
    },
  };

  const r1 = await processAsyncJob(deps, env);
  assert.equal(r1.status, "RETRY_SCHEDULED");
  if (r1.status === "RETRY_SCHEDULED") assert.equal(r1.retryAfterSeconds, computeJobBackoffSeconds(1));

  nowSec += 60;
  const r2 = await processAsyncJob(deps, env);
  assert.equal(r2.status, "RETRY_SCHEDULED");
  if (r2.status === "RETRY_SCHEDULED") assert.equal(r2.retryAfterSeconds, computeJobBackoffSeconds(2));

  nowSec += 120;
  const r3 = await processAsyncJob(deps, env);
  assert.equal(r3.status, "DEAD");
  assert.equal(dlqSent.length, 1);

  const deadList = await store.listDeadLetters();
  assert.equal(deadList.length, 1);
  assert.equal(deadList[0]!.jobId, "job_pkg_1");

  const stored = await store.getById("job_pkg_1");
  assert.equal(stored?.failures.length, 3);
  assert.equal(stored?.state, "DEAD");

  // Re-delivering DEAD job does not execute handler
  assert.equal((await processAsyncJob(deps, env)).status, "DEAD");
  assert.equal(successes, 0);

  // Operator replay requires operatorId
  assert.equal(await replayDeadAsyncJob({ store, now: () => nowSec }, { jobId: "job_pkg_1", operatorId: "" }), "OPERATOR_REQUIRED");
  assert.equal(await replayDeadAsyncJob({ store, now: () => nowSec }, { jobId: "job_pkg_1", operatorId: "ops_alice" }), "REQUEUED");

  // Fix underlying cause and process replayed job
  shouldFail = false;
  const r4 = await processAsyncJob(deps, env);
  assert.equal(r4.status, "COMPLETED");
  assert.equal(successes, 1);
  assert.equal((await store.listDeadLetters()).length, 0);

  // Replay after completion is rejected; duplicate delivery after replay is ALREADY_COMPLETED
  assert.equal(await replayDeadAsyncJob({ store, now: () => nowSec }, { jobId: "job_pkg_1", operatorId: "ops_alice" }), "NOT_DEAD");
  assert.equal((await processAsyncJob(deps, env)).status, "ALREADY_COMPLETED");
  assert.equal(successes, 1);
});

test("queue batch adapter, DLQ batch handler, and unified JobsPort routing", async () => {
  let nowSec = 30_000;
  const store = new MemoryAsyncJobStore();
  let calls = 0;
  const handlers: AsyncJobHandlers = {
    CACHE_INVALIDATE: async () => {
      calls++;
      return { ok: true };
    },
    REVOCATION_PROPAGATE: async () => ({ ok: false, code: "TEMP", message: "retry", retryable: true }),
  };

  const e1 = createAsyncJobEnvelope({
    jobId: "j_cache",
    eventId: "e_cache",
    type: "CACHE_INVALIDATE",
    tenantId: "public",
    idempotencyKey: "inv_1",
    payload: { keys: ["pkg_1"] },
  });
  const e2 = createAsyncJobEnvelope({
    jobId: "j_rev",
    eventId: "e_rev",
    type: "REVOCATION_PROPAGATE",
    tenantId: "public",
    idempotencyKey: "rev_1",
    payload: { resourceId: "tpl_bad" },
  });

  const acked: string[] = [];
  const retried: string[] = [];
  const outcomes = await handleAsyncJobBatch(
    { store, handlers, now: () => nowSec },
    {
      queue: "catalog-jobs",
      messages: [
        { body: e1, attempts: 1, ack: () => acked.push("e1"), retry: () => retried.push("e1") },
        { body: e2, attempts: 1, ack: () => acked.push("e2"), retry: () => retried.push("e2") },
      ],
    },
  );
  assert.equal(outcomes[0]!.status, "COMPLETED");
  assert.equal(outcomes[1]!.status, "RETRY_SCHEDULED");
  assert.deepEqual(acked, ["e1"]);
  assert.deepEqual(retried, ["e2"]);

  const dlqRecorded = await handleAsyncJobDlqBatch(
    { store, now: () => nowSec },
    {
      queue: "catalog-jobs-dlq",
      messages: [{ body: e2, attempts: 5, ack: () => {}, retry: () => {} }],
    },
  );
  assert.deepEqual(dlqRecorded, ["j_rev"]);
  assert.equal((await store.getById("j_rev"))?.state, "DEAD");

  // Unified JobsPort delegates async envelopes and legacy notify separately
  let legacyCount = 0;
  const port = createG07JobsPort({
    asyncJobs: { store, handlers, now: () => nowSec },
    onLegacyNotifyBatch: async (b) => {
      legacyCount += b.messages.length;
    },
  });
  await port.consume(
    {
      queue: "main-queue",
      messages: [
        { id: "m1", timestamp: new Date(), body: e1, ack() {}, retry() {} },
        { id: "m2", timestamp: new Date(), body: { tenantId: "tA", eventId: "legacy_1" }, ack() {}, retry() {} },
      ],
      ackAll() {},
      retryAll() {},
    },
    {},
    { waitUntil() {}, passThroughOnException() {} },
  );
  assert.equal(calls, 1, "e1 already completed so handler was not called again");
  assert.equal(legacyCount, 1);
  nowSec += 1;
});

test("EX-13 / AF-031: email failure or disabled mail provider still records queryable in-app notification without duplicate sends", async () => {
  let nowSec = 40_000;
  const outbox = new MemoryOutboxStore(() => nowSec);
  const queue = new MemoryQueue();
  const journal = new MemoryJournal();
  const inApp = new MemoryInAppNotificationStore();
  const recipients: RecipientDirectory = {
    async resolve(row) {
      return {
        email: "contributor@example.invalid",
        recipientId: row.audience,
        locale: "zh-CN",
        organizationName: "A2A Form 全球目录",
        entryLink: "https://catalog.example.org/contributions",
      };
    },
  };
  const validity = { async isStillRelevant() { return true; } };

  // 1. Disabled mail provider: outbox schedules retry, in-app notification IS immediately queryable!
  outbox.insert({
    tenantId: "public",
    eventId: "evt_tpl_pub_1",
    caseId: "tpl_onboarding_v2",
    version: 2,
    kind: "TEMPLATE_PUBLISHED",
    audience: "contributor_a",
  });
  await dispatchDueOutbox({ outbox, queue, now: () => nowSec });
  const msg = queue.drain()[0]!;
  const resDisabled = await consumeNotification(
    { outbox, mail: new DisabledMailProvider(), recipients, validity, journal, now: () => nowSec, inApp },
    msg,
  );
  assert.equal(resDisabled.result, "RETRY_SCHEDULED");
  const list1 = await inApp.listForRecipient("public", "contributor_a");
  assert.equal(list1.length, 1);
  assert.equal(list1[0]!.kind, "TEMPLATE_PUBLISHED");
  assert.equal(list1[0]!.emailStatus, "DISABLED");

  // 2. Later when mock mail inbox recovers -> sends exactly ONCE and updates in-app emailStatus -> SENT without duplicating in-app row!
  const mockInbox = new MockMailInbox();
  nowSec += 120;
  await dispatchDueOutbox({ outbox, queue, now: () => nowSec });
  const msg2 = queue.drain()[0]!;
  const resSent = await consumeNotification(
    { outbox, mail: mockInbox, recipients, validity, journal, now: () => nowSec, inApp },
    msg2,
  );
  assert.equal(resSent.result, "SENT");
  assert.equal(mockInbox.countSent("evt_tpl_pub_1"), 1);
  const list2 = await inApp.listForRecipient("public", "contributor_a");
  assert.equal(list2.length, 1, "In-app notification must NOT duplicate on email retry");
  assert.equal(list2[0]!.emailStatus, "SENT");
});
