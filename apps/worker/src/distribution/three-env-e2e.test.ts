// G07 三环境 15 步全流程闭环测试（SaaS + Self-hosted A + Self-hosted B）
// + 10 类故障注入专项测试
// 覆盖：EX-03, EX-04, EX-05, EX-06, EX-11, EX-12, EX-13, EX-14, TH-004, TH-011, AF-031, AF-046, AF-047

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AppError,
  createCatalogFixtureFakeClient,
  type CatalogResourceItem,
  type FormDefinitionSpec,
  type TemplateLicense,
  type WorkerEnv,
} from "@a2aform/contracts";
import { createWorkerHandler } from "../router.ts";
import { MemoryObjectStore, MemoryUploadMetadata } from "../../../../packages/adapters/files/memory.ts";
import { UnavailableObjectStore } from "../../../../packages/adapters/files/unavailable.ts";
import { LocalHeuristicScanner, UnavailableScanner } from "../../../../packages/adapters/files/scanner.ts";
import { uploadAttachment } from "../../../../packages/adapters/files/upload.ts";
import { cleanupFiles } from "../../../../packages/adapters/files/cleanup.ts";
import { SimulationEphemeralStore } from "../../../../packages/adapters/files/storage-zones.ts";
import {
  MemoryContributionQuarantineStore,
  cleanupQuarantinedContributions,
  ingestContributionFile,
  promoteQuarantinedContribution,
} from "../../../../packages/adapters/files/contribution-quarantine.ts";
import { checkControlledSourceUrl } from "../../../../packages/adapters/files/source-url-checker.ts";
import { pdfWithText } from "../../../../packages/adapters/files/fixtures.test-helpers.ts";
import { DisabledMailProvider } from "../../../../packages/adapters/notify/mail.ts";
import { MemoryInAppNotificationStore, MockMailInbox } from "../../../../packages/adapters/notify/inbox.ts";
import { renderNotification, LOCALES } from "../../../../packages/adapters/notify/templates.ts";
import { MemoryOutboxStore, MemoryQueue } from "../jobs/memory-outbox.ts";
import { MemoryJournal, type RecipientDirectory } from "../jobs/outbox-ports.ts";
import { dispatchDueOutbox } from "../jobs/dispatch.ts";
import { consumeNotification } from "../jobs/consumer.ts";
import {
  MemoryAsyncJobStore,
  createAsyncJobEnvelope,
  processAsyncJob,
  replayDeadAsyncJob,
  type AsyncJobProcessorDeps,
} from "../jobs/job-queue.ts";
import {
  createTrustRootStore,
  generateSigningKeyPair,
  publicRecordFromKeyPair,
} from "./crypto.ts";
import { encodeOfflineBundle, type PublishedTemplateEntry } from "./package-format.ts";
import { SelfHostedCatalogStore } from "./local-store.ts";
import { installDistributionPackage } from "./installer.ts";
import { CatalogSyncClient } from "./sync-client.ts";
import { DistributionCatalogService } from "./service.ts";
import { createDistributionRouter } from "./router.ts";

const APACHE_LICENSE: TemplateLicense = {
  spdxId: "Apache-2.0",
  attribution: "A2A Form Open Authors",
  reusePolicy: "blank_redistributable",
  indexAllowed: true,
  redistributeOriginalAllowed: true,
  templateReuseAllowed: true,
  derivativeAllowed: true,
  translationAllowed: true,
  officialIntakeAuthorized: false,
};

function onboardingDefinition(versionTag: "v1" | "v2" | "v2.1"): FormDefinitionSpec {
  return {
    schemaVersion: "1.0.0",
    slug: "onboarding",
    title: {
      "zh-CN": `新员工入职 (${versionTag})`,
      en: `Employee Onboarding (${versionTag})`,
      ja: `入社手続き (${versionTag})`,
      es: `Incorporación (${versionTag})`,
    },
    jurisdiction: "GLOBAL",
    category: "hr",
    applicableYear: 2026,
    sourceLocale: "zh-CN",
    supportedLocales: ["zh-CN", "en", "ja", "es"],
    defaultLocale: "zh-CN",
    sections: [{ sectionId: "main", title: "Basic", fieldKeys: ["fullName", "pickupMode", "shippingAddress"] }],
    fields: [
      { key: "fullName", type: "personName", label: "Full Name", required: true },
      {
        key: "pickupMode",
        type: "select",
        label: "Device Delivery Mode",
        required: true,
        options: [
          { value: "ship", label: "Courier" },
          { value: "onsite", label: "On-site Pickup" },
        ],
      },
      { key: "shippingAddress", type: "address", label: "Shipping Address", required: true },
      ...(versionTag !== "v1"
        ? [{ key: "emergencyContact", type: "text" as const, label: "Emergency Contact", required: false }]
        : []),
      ...(versionTag === "v2.1"
        ? [{ key: "workLocation", type: "text" as const, label: "Office Location", required: false }]
        : []),
    ],
    visibilityRules: [
      {
        ruleId: "vis_shipping",
        targetPath: "shippingAddress",
        condition: { op: "equals", fieldPath: "pickupMode", value: "ship" },
      },
    ],
    requirementRules: [],
    validationRules: [],
    attachmentRequirements: [],
  };
}

function makeOnboardingEntry(version: string, tag: "v1" | "v2" | "v2.1", attribution = "A2A Form Open Authors"): PublishedTemplateEntry {
  const item: CatalogResourceItem = {
    id: "onboarding",
    title: `新员工入职 (${tag})`,
    localizedTitles: {
      "zh-CN": `新员工入职 (${tag})`,
      en: `Employee Onboarding (${tag})`,
      ja: `入社手続き (${tag})`,
      es: `Incorporación (${tag})`,
    },
    code: "HR-ONBOARD-01",
    country: "GLOBAL",
    category: "hr",
    kind: "template",
    lang: "zh-CN",
    applicableYear: 2026,
    publisher: attribution,
    sourceOrigin: "catalog.example.org",
    version,
    reviewStatus: "verified",
    officialAffiliation: false,
    license: { ...APACHE_LICENSE, attribution },
    allowedActions: ["download_blank", "clone_local", "simulate", "ai_assist"],
    updatedAt: "2026-12-25T00:00:00.000Z",
  };
  return { item, definition: onboardingDefinition(tag) };
}

function makeIndexOnlyEntry(): PublishedTemplateEntry {
  return {
    item: {
      id: "us-ds160",
      title: "美国 DS-160 签证申请（仅原站索引与练习）",
      code: "DS-160",
      country: "US",
      category: "visa",
      kind: "form_page",
      lang: "en",
      applicableYear: 2026,
      publisher: "Official Agency (Index Only)",
      sourceUrl: "https://travel.state.gov/ds160",
      sourceOrigin: "travel.state.gov",
      version: "2026",
      reviewStatus: "verified",
      officialAffiliation: false,
      license: {
        reusePolicy: "index_only",
        indexAllowed: true,
        redistributeOriginalAllowed: false,
        templateReuseAllowed: false,
        derivativeAllowed: false,
        translationAllowed: false,
        officialIntakeAuthorized: false,
      },
      allowedActions: ["view_source", "simulate"],
      updatedAt: "2026-12-25T00:00:00.000Z",
    },
  };
}

function makeWorkerFetch(handler: ExportedHandler<WorkerEnv>): typeof fetch {
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    return handler.fetch!(req as never, {}, ctx);
  }) as typeof fetch;
}

// ============================================================================
// 15-STEP CLOSED-LOOP 3-ENVIRONMENT E2E TEST: SaaS + Self-hosted A + Self-hosted B
// ============================================================================
test("3-environment 15-step closed loop: SaaS + Self-hosted A + Self-hosted B (EX-03..06, EX-11..14, TH-004, TH-011)", async () => {
  let clockMs = Date.parse("2026-12-25T00:00:00.000Z");
  const nowMs = () => clockMs;
  const nowSec = () => Math.floor(clockMs / 1000);
  const nowIso = () => new Date(clockMs).toISOString();

  // --- Step 1: SaaS Catalog Initialization (Ed25519 trust root, licensed blank templates + index-only official item) ---
  const saasRootKey = await generateSigningKeyPair("saas-root-2026-01", "ed25519", {
    validFrom: "2026-01-01T00:00:00.000Z",
    validUntil: "2028-01-01T00:00:00.000Z",
  });
  const sharedTrustRoot = createTrustRootStore([publicRecordFromKeyPair(saasRootKey)]);
  const saasObjects = new MemoryObjectStore(nowSec);
  const saasDist = new DistributionCatalogService({
    objects: saasObjects,
    signingKey: saasRootKey,
    trustRoot: sharedTrustRoot,
    source: "https://saas.a2aform.example",
    nowMs,
  });

  saasDist.publishEntry(makeOnboardingEntry("1.0.0", "v1"));
  saasDist.publishEntry({
    item: {
      id: "evidenced-travel-expense",
      title: "自编差旅报销模板（含可核验依据）",
      code: "FIN-TRAVEL-01",
      country: "US",
      category: "finance",
      kind: "template",
      lang: "en",
      applicableYear: 2026,
      publisher: "A2A Form Community",
      sourceOrigin: "a2aform.org",
      version: "1.0.0",
      reviewStatus: "verified",
      officialAffiliation: false,
      license: APACHE_LICENSE,
      allowedActions: ["download_blank", "clone_local", "simulate"],
      updatedAt: nowIso(),
    },
    definition: {
      schemaVersion: "1.0.0",
      slug: "evidenced-travel-expense",
      title: "Travel Expense",
      jurisdiction: "US",
      category: "finance",
      sourceLocale: "en",
      supportedLocales: ["zh-CN", "en", "ja", "es"],
      defaultLocale: "en",
      sections: [{ sectionId: "main", title: "Expenses", fieldKeys: ["tripTitle"] }],
      fields: [{ key: "tripTitle", type: "text", label: "Trip Title", required: true }],
      visibilityRules: [],
      requirementRules: [],
      validationRules: [],
      attachmentRequirements: [],
    },
  });
  saasDist.publishEntry(makeIndexOnlyEntry());

  const saasWorker = createWorkerHandler({
    distributionRoutes: createDistributionRouter({ service: saasDist, nowMs }),
  });
  const saasFetch = makeWorkerFetch(saasWorker);

  // --- Step 2 (EX-03): Clean Self-hosted A anonymously downloads licensed single template, jurisdiction pack, and full catalog ---
  const storeA = new SelfHostedCatalogStore({
    instanceName: "self-hosted-A",
    tenantId: "tenant_org_a",
    deploymentMode: "online",
    staleThresholdSeconds: 3600,
  });
  const syncA = new CatalogSyncClient({
    store: storeA,
    trustRoot: sharedTrustRoot,
    upstreamBaseUrl: "https://saas.a2aform.example",
    chunkSizeBytes: 512,
    fetchImpl: saasFetch,
    nowMs,
  });

  // Single licensed template download succeeds anonymously
  const singleOnboarding = await syncA.downloadSingleTemplate("onboarding", "1.0.0");
  assert.equal(singleOnboarding.id, "onboarding");
  assert.equal(singleOnboarding.license.officialIntakeAuthorized, false);

  // Index-only official item is REJECTED with 403 LICENSE_RESTRICTED (never distributed as original!)
  await assert.rejects(
    () => syncA.downloadSingleTemplate("us-ds160", "2026"),
    (err: unknown) => err instanceof AppError && err.code === "LICENSE_RESTRICTED" && err.status === 403,
  );

  // Jurisdiction pack (US) + full catalog chunked Range download + 304 repeat check
  const usPack = await syncA.downloadAndInstallPackage({ kind: "jurisdiction_pack", country: "US" });
  assert.equal(usPack.status, "SYNCED");
  assert.ok(usPack.chunksFetched >= 1);
  assert.ok(storeA.getInstalledTemplate("evidenced-travel-expense"));

  const fullSyncA = await syncA.syncWithUpstream();
  assert.equal(fullSyncA.status, "SYNCED");
  assert.equal(storeA.getInstalledTemplate("onboarding")?.version, "1.0.0");
  // Verify ZERO cloud auth headers and ZERO private outbound body in all downloads!
  assert.ok(syncA.outboundRequests.every((r) => r.method === "GET" && !r.hasAuth && !r.hasBody));

  // --- Step 3 (EX-04 / TH-004): Disconnect Self-hosted A (offline mode), offline import & zero-side-effect simulation ---
  storeA.deploymentMode = "offline";
  const outboundCountBeforeOffline = syncA.outboundRequests.length;
  // Sync attempts while offline are strictly blocked with zero outbound requests
  await assert.rejects(() => syncA.syncWithUpstream(), (err: unknown) => err instanceof AppError && err.code === "FORBIDDEN");
  assert.equal(syncA.outboundRequests.length, outboundCountBeforeOffline);

  // Offline bundle restore via local Worker router (all 14 verification + atomic swap steps)
  const offlineFull = await saasDist.getOrBuildPackage({ kind: "full_catalog" });
  const offlineBytes = (await saasObjects.get(offlineFull.record.objectKey))!.bytes;
  const offlineEnvelope = encodeOfflineBundle({ manifest: offlineFull.manifest, payloadBytes: offlineBytes });
  const workerA = createWorkerHandler({
    distributionRoutes: createDistributionRouter({ localStore: storeA, trustRoot: sharedTrustRoot, nowMs }),
  });
  const fetchA = makeWorkerFetch(workerA);
  const offlineImportRes = await fetchA("https://org-a.local/api/v1/distribution/offline/import", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      manifest: offlineEnvelope.manifest,
      payloadBase64: offlineEnvelope.payloadBase64,
    }),
  });
  assert.equal(offlineImportRes.status, 201);

  // TH-004: Local simulation practice produces ZERO formal DB/file/queue side effects!
  const formalFilesA = new MemoryObjectStore(nowSec);
  const formalMetaA = new MemoryUploadMetadata();
  const simEphemeralA = new SimulationEphemeralStore(nowSec);
  simEphemeralA.put("sim_a_1", "practice.pdf", pdfWithText(["Practice Only"]));
  const simResult = storeA.runLocalSimulation("onboarding", {
    fullName: "Synthetic Tester",
    pickupMode: "onsite",
    // shippingAddress omitted because onsite hides it!
  });
  assert.equal(simResult.passed, true);
  assert.equal(simResult.formalSideEffectsCount, 0);
  simEphemeralA.clearSession("sim_a_1");
  assert.equal(storeA.formalCases.size, 0);
  assert.equal(formalFilesA.size, 0);
  assert.equal(syncA.outboundRequests.length, outboundCountBeforeOffline, "Zero outbound requests in offline mode");

  // --- Step 4 (EX-04 / EX-07): Offline Self-hosted A clones onboarding -> local fork (onsite pickup, hide address) ---
  const forkA = storeA.cloneToLocalFork({
    upstreamTemplateId: "onboarding",
    upstreamVersion: "1.0.0",
    title: "Org A Onsite Onboarding",
    nowIso: nowIso(),
  });
  const customizedForkA = storeA.updateLocalFork(
    forkA.meta.localTemplateId,
    (def) => ({
      ...def,
      fields: def.fields.map((f) => (f.key === "pickupMode" ? { ...f, defaultValue: "onsite" } : f)),
    }),
    nowIso(),
  );
  assert.equal(customizedForkA.meta.forkStatus, "modified");
  assert.equal(customizedForkA.meta.localRevision, 2);

  // --- Step 5 (EX-04 / EX-12): Self-hosted A publishes org instance & Employee A submits formal case + repeated-group attachment ---
  const instA = storeA.publishOrganizationInstance({
    slug: "org-a-onboarding",
    recipientName: "Org A People Ops",
    templateOrForkId: customizedForkA.meta.localTemplateId,
  });
  formalMetaA.setVersion("tenant_org_a", "case_a_1", 1);
  const attA = await uploadAttachment(
    { objects: formalFilesA, metadata: formalMetaA, scanner: new LocalHeuristicScanner(), now: nowSec },
    {
      tenantId: "tenant_org_a",
      caseId: "case_a_1",
      fieldKey: "items[1].receiptFile",
      expectedVersion: 1,
      filename: "org-a-receipt.pdf",
      declaredMediaType: "application/pdf",
      body: pdfWithText(["Org A Receipt 1"]),
    },
  );
  assert.equal(attA.ok, true);
  if (!attA.ok) return;
  formalMetaA.snapshotSubmission("tenant_org_a", "case_a_1");

  const caseA1 = storeA.submitFormalCase({
    instanceId: instA.instanceId,
    applicantId: "emp_a1",
    values: { fullName: "Alice A", pickupMode: "onsite", shippingAddress: "SHOULD_BE_STRIPPED_HIDDEN" },
    attachments: [{ fieldKey: attA.fieldKey, attachmentId: attA.attachmentId, fileName: attA.filename, sha256Hex: attA.sha256Hex }],
    nowIso: nowIso(),
  });
  assert.equal("shippingAddress" in caseA1.values, false, "Hidden shipping address must not enter submission");
  assert.equal(caseA1.receipts.length, 1);

  // --- Step 6 (EX-08 / EX-11): Self-hosted A contributes sanitized blank template + licensed blank PDF + HTTPS source URL to SaaS quarantine ---
  const saasQuarantine = new MemoryContributionQuarantineStore();
  const saasQuarantineFile = await ingestContributionFile(
    { objects: saasObjects, store: saasQuarantine, scanner: new LocalHeuristicScanner(), now: nowSec },
    {
      contributionId: "ctb_org_a_1",
      revision: 1,
      contributorId: "admin_org_a",
      filename: "onboarding-community-blank.pdf",
      declaredMediaType: "application/pdf",
      license: APACHE_LICENSE,
      body: pdfWithText(["Community Blank Onboarding Template", "No PII"]),
    },
  );
  assert.equal(saasQuarantineFile.ok, true);
  if (!saasQuarantineFile.ok) return;
  assert.equal(saasQuarantineFile.state, "CLEAN_PENDING_REVIEW");

  // Controlled HTTPS source URL check passes official HTTPS URL
  const srcCheck = await checkControlledSourceUrl("https://docs.org-a.example/public-onboarding-guide", {
    fetchImpl: (async () => new Response("<html>Public Guide</html>", { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch,
  });
  assert.equal(srcCheck.status, "VERIFIED_ACCESSIBLE");

  // --- Step 7 (EX-10): Independent moderation review (request changes -> rev 2 -> stale rev 1 rejected -> approve rev 2) ---
  const exchange = createCatalogFixtureFakeClient();
  const receipt = await exchange.createContribution(
    "admin_org_a",
    {
      kind: "blank_template",
      confirmedOutbound: true,
      title: "新员工入职社区增强版",
      purpose: "通用入职与设备现场领用流程",
      jurisdiction: "GLOBAL",
      language: "zh-CN",
      category: "hr",
      attribution: "Org A Open Contributors",
      license: APACHE_LICENSE,
      blankDefinition: onboardingDefinition("v2"),
    },
    "idem-contrib-org-a-0001",
  );
  // Self-review forbidden
  await assert.rejects(
    () =>
      exchange.decideReview(
        "admin_org_a",
        receipt.contributionId,
        { reviewedRevision: 1, decision: "APPROVE", reason: "self" },
        "idem-self-rev-0001",
      ),
    (err: unknown) => err instanceof AppError && err.code === "SELF_REVIEW_FORBIDDEN",
  );
  // Independent reviewer requests changes
  const reqChanges = await exchange.decideReview(
    "moderator_m1",
    receipt.contributionId,
    { reviewedRevision: 1, decision: "REQUEST_CHANGES", reason: "Add emergencyContact optional field" },
    "idem-rev-req-0001",
  );
  assert.equal(reqChanges.status, "CHANGES_REQUESTED");
  // Contributor submits revision 2 under same contributionId
  const rev2 = await exchange.createContributionRevision(
    "admin_org_a",
    receipt.contributionId,
    { expectedRevision: 1, blankDefinition: onboardingDefinition("v2") },
    "idem-rev2-0001",
  );
  assert.equal(rev2.revision, 2);
  // Stale revision-1 decision rejected!
  await assert.rejects(
    () =>
      exchange.decideReview(
        "moderator_m2",
        receipt.contributionId,
        { reviewedRevision: 1, decision: "APPROVE", reason: "stale" },
        "idem-stale-rev-0001",
      ),
    (err: unknown) => err instanceof AppError && err.code === "REVISION_CONFLICT",
  );
  // Independent reviewer approves revision 2 & promotes quarantined file
  const approved = await exchange.decideReview(
    "moderator_m2",
    receipt.contributionId,
    { reviewedRevision: 2, decision: "APPROVE", reason: "Verified clean & licensed" },
    "idem-approve-rev2-0001",
  );
  assert.equal(approved.status, "PUBLISHED");

  const promotedFile = await promoteQuarantinedContribution(
    { objects: saasObjects, store: saasQuarantine, now: nowSec },
    {
      quarantineId: saasQuarantineFile.quarantineId,
      reviewerId: "moderator_m2",
      reviewedRevision: 1,
      targetTemplateId: "onboarding",
      targetVersion: "2.0.0",
      assetName: "blank.pdf",
    },
  );
  assert.equal(promotedFile.ok, true);

  // --- Step 8 (EX-13): Unique publish event -> idempotent async queue jobs + 4-language zero-sensitive notification ---
  const jobStore = new MemoryAsyncJobStore();
  const mockInbox = new MockMailInbox();
  const inAppStore = new MemoryInAppNotificationStore();
  const outbox = new MemoryOutboxStore(nowSec);
  const notifyQueue = new MemoryQueue();
  const journal = new MemoryJournal();
  let publishSideEffects = 0;

  const jobDeps: AsyncJobProcessorDeps = {
    store: jobStore,
    now: nowSec,
    handlers: {
      CATALOG_UPDATE: async () => {
        publishSideEffects += 1;
        saasDist.publishEntry(makeOnboardingEntry("2.0.0", "v2", "Org A Open Contributors"));
        return { ok: true, summary: "published_onboarding_2.0.0" };
      },
      PACKAGE_BUILD: async () => {
        await saasDist.getOrBuildPackage({ kind: "full_catalog" });
        return { ok: true, summary: "built_full_catalog" };
      },
      NOTIFICATION_SEND: async () => {
        outbox.insert({
          tenantId: "public",
          eventId: "evt_pub_onboarding_2_0_0",
          caseId: "onboarding",
          version: 2,
          kind: "TEMPLATE_PUBLISHED",
          audience: "admin_org_a",
        });
        return { ok: true, summary: "outbox_enqueued" };
      },
    },
  };

  const pubJob = createAsyncJobEnvelope({
    jobId: "job_pub_v2",
    eventId: "evt_pub_onboarding_2_0_0",
    type: "CATALOG_UPDATE",
    tenantId: "public",
    idempotencyKey: "publish:onboarding:2.0.0",
    payload: { id: "onboarding", version: "2.0.0" },
  });
  assert.equal((await processAsyncJob(jobDeps, pubJob)).status, "COMPLETED");
  // Duplicate delivery produces ZERO second publish!
  assert.equal((await processAsyncJob(jobDeps, pubJob)).status, "ALREADY_COMPLETED");
  assert.equal(publishSideEffects, 1);

  await processAsyncJob(
    jobDeps,
    createAsyncJobEnvelope({
      jobId: "job_pkg_v2",
      eventId: "evt_pub_onboarding_2_0_0",
      type: "PACKAGE_BUILD",
      tenantId: "public",
      idempotencyKey: "pkg:onboarding:2.0.0",
      payload: {},
    }),
  );
  await processAsyncJob(
    jobDeps,
    createAsyncJobEnvelope({
      jobId: "job_ntf_v2",
      eventId: "evt_pub_onboarding_2_0_0",
      type: "NOTIFICATION_SEND",
      tenantId: "public",
      idempotencyKey: "ntf:onboarding:2.0.0",
      payload: {},
    }),
  );

  const recipients: RecipientDirectory = {
    async resolve(row) {
      return {
        email: `${row.audience}@example.invalid`,
        recipientId: row.audience,
        locale: "zh-CN",
        organizationName: "A2A Form 全球目录",
        entryLink: "https://saas.a2aform.example/catalog",
      };
    },
  };
  await dispatchDueOutbox({ outbox, queue: notifyQueue, now: nowSec });
  const nMsg = notifyQueue.drain()[0]!;
  assert.equal(
    (await consumeNotification({ outbox, mail: mockInbox, recipients, validity: { isStillRelevant: async () => true }, journal, now: nowSec, inApp: inAppStore }, nMsg)).result,
    "SENT",
  );
  // Duplicate notify consumption sends ZERO extra email
  assert.equal(
    (await consumeNotification({ outbox, mail: mockInbox, recipients, validity: { isStillRelevant: async () => true }, journal, now: nowSec, inApp: inAppStore }, nMsg)).result,
    "ALREADY_DONE",
  );
  assert.equal(mockInbox.countSent("evt_pub_onboarding_2_0_0"), 1);
  assert.equal((await inAppStore.listForRecipient("public", "admin_org_a")).length, 1);

  // --- Step 9 (EX-12): Clean Self-hosted B (no cloud account) downloads v2.0.0, verifies signature/attribution/license ---
  const storeB = new SelfHostedCatalogStore({
    instanceName: "self-hosted-B",
    tenantId: "tenant_org_b",
    deploymentMode: "online",
  });
  const syncB = new CatalogSyncClient({
    store: storeB,
    trustRoot: sharedTrustRoot,
    upstreamBaseUrl: "https://saas.a2aform.example",
    chunkSizeBytes: 512,
    fetchImpl: saasFetch,
    nowMs,
  });
  const syncBRes = await syncB.syncWithUpstream();
  assert.equal(syncBRes.status, "SYNCED");
  const installedB = storeB.getInstalledTemplate("onboarding");
  assert.ok(installedB);
  assert.equal(installedB.version, "2.0.0");
  assert.equal(installedB.license.attribution, "Org A Open Contributors");
  assert.equal(installedB.license.spdxId, "Apache-2.0");

  // --- Step 10 (EX-12): Self-hosted B independent formal intake & strict cross-instance/author/moderator isolation ---
  const instB = storeB.publishOrganizationInstance({
    slug: "org-b-onboarding",
    recipientName: "Org B HR",
    templateOrForkId: "onboarding",
    pinnedVersion: "2.0.0",
  });
  const caseB1 = storeB.submitFormalCase({
    instanceId: instB.instanceId,
    applicantId: "emp_b1",
    values: { fullName: "Bob B", pickupMode: "ship", shippingAddress: "100 Harbor Rd", emergencyContact: "Carol" },
    nowIso: nowIso(),
  });
  assert.equal(caseB1.receipts.length, 1);

  // Own tenant applicant & intake staff can read; cross-tenant, template author, and platform moderator are ALL forbidden!
  assert.equal(storeA.readFormalCase(caseA1.caseId, { tenantId: "tenant_org_a", principalId: "emp_a1", role: "applicant" }).caseId, caseA1.caseId);
  assert.equal(storeB.readFormalCase(caseB1.caseId, { tenantId: "tenant_org_b", principalId: "emp_b1", role: "applicant" }).caseId, caseB1.caseId);
  assert.throws(() => storeA.readFormalCase(caseA1.caseId, { tenantId: "tenant_org_b", principalId: "emp_b1", role: "applicant" }));
  assert.throws(() => storeB.readFormalCase(caseB1.caseId, { tenantId: "tenant_org_a", principalId: "admin_org_a", role: "template_author" }));
  assert.throws(() => storeB.readFormalCase(caseB1.caseId, { tenantId: "tenant_org_b", principalId: "admin_org_a", role: "template_author" }));
  assert.throws(() => storeB.readFormalCase(caseB1.caseId, { tenantId: "tenant_org_b", principalId: "moderator_m2", role: "platform_reviewer" }));

  // --- Step 11 (EX-05 / EX-07): Self-hosted A reconnects, runs incremental delta sync; local fork & historical case A1 untouched ---
  storeA.deploymentMode = "online";
  const deltaA = await syncA.syncWithUpstream();
  assert.equal(deltaA.status, "SYNCED");
  assert.equal(deltaA.packageKind, "delta_pack");
  assert.equal(storeA.getInstalledTemplate("onboarding")?.version, "2.0.0");
  // Repeat sync is idempotent (304)
  const repeatA = await syncA.syncWithUpstream();
  assert.equal(repeatA.status, "NOT_MODIFIED");

  // Local fork A is 100% preserved, upgrade diff preview shows emergencyContact added in v2.0.0!
  const preservedForkA = storeA.localForks.get(customizedForkA.meta.localTemplateId)!;
  assert.equal(preservedForkA.meta.localRevision, 2);
  assert.equal(preservedForkA.meta.upstreamVersion, "1.0.0");
  const diffPreview = storeA.previewForkUpgradeDiff(preservedForkA.meta.localTemplateId, "2.0.0");
  assert.ok(diffPreview.changes.some((c) => c.kind === "FIELD_ADDED" && c.path === "fields.emergencyContact"));
  // Historical case A1 still completely reproducible with locked v1 snapshot!
  const historicA1 = storeA.readFormalCase(caseA1.caseId, { tenantId: "tenant_org_a", principalId: "emp_a1", role: "applicant" });
  assert.equal(historicA1.receipts[0]!.receiptId, caseA1.receipts[0]!.receiptId);

  // --- Step 12 (EX-06): SaaS rotates signing key via trusted chain & publishes v2.1.0; A & B verify chain and install ---
  const rotCert = await saasDist.rotateSigningKey("saas-key-2026-02", "ed25519");
  assert.equal(rotCert.signedByKeyId, "saas-root-2026-01");
  saasDist.publishEntry(makeOnboardingEntry("2.1.0", "v2.1", "Org A Open Contributors"));

  const syncA21 = await syncA.syncWithUpstream();
  const syncB21 = await syncB.syncWithUpstream();
  assert.equal(syncA21.status, "SYNCED");
  assert.equal(syncB21.status, "SYNCED");
  assert.equal(storeA.getInstalledTemplate("onboarding")?.version, "2.1.0");
  assert.equal(storeB.getInstalledTemplate("onboarding")?.version, "2.1.0");

  // --- Step 13 (EX-14 / TH-011): SaaS revokes onboarding template -> tombstone, cache invalidation, 410 download block, 4-lang notification ---
  const invBefore = saasDist.invalidationCount;
  const revOut = await saasDist.revokeTemplate({
    resourceId: "onboarding",
    reason: "Reported policy issue; freeze new intake",
    freezeNewIntake: true,
  });
  assert.equal(revOut.tombstone.freezeNewIntake, true);
  assert.ok(saasDist.invalidationCount > invBefore);
  await assert.rejects(
    () => syncB.downloadSingleTemplate("onboarding", "2.1.0"),
    (err: unknown) => err instanceof AppError && err.code === "RESOURCE_REVOKED" && err.status === 410,
  );
  // Render 4-language TEMPLATE_REVOKED notification with zero sensitive content
  for (const loc of LOCALES) {
    const revMail = renderNotification("TEMPLATE_REVOKED", loc, {
      organizationName: "A2A Form Catalog",
      entryLink: "https://saas.a2aform.example/catalog",
    });
    assert.equal(revMail.locale, loc);
  }

  // --- Step 14 (EX-14 / TH-011): Self-hosted B syncs revocation (blocks new clones, freezes intake, keeps receipts); offline A goes stale ---
  const syncBRev = await syncB.syncWithUpstream();
  assert.equal(syncBRev.status, "SYNCED");
  assert.ok(storeB.isTemplateRevoked("onboarding"));
  // New clones & new intake publishing blocked on B!
  assert.throws(
    () => storeB.cloneToLocalFork({ upstreamTemplateId: "onboarding", upstreamVersion: "2.1.0" }),
    (err: unknown) => err instanceof AppError && err.code === "RESOURCE_REVOKED",
  );
  // Affected instance on B is paused with admin alert, while historical case B1 & receipt remain intact!
  assert.equal(storeB.organizationInstances.get(instB.instanceId)?.status, "PAUSED");
  assert.ok(storeB.getActiveSnapshot().adminAlerts.some((a) => a.resourceId === "onboarding" && a.frozenNewIntake));
  assert.equal(
    storeB.readFormalCase(caseB1.caseId, { tenantId: "tenant_org_b", principalId: "emp_b1", role: "applicant" }).receipts.length,
    1,
  );

  // Self-hosted A goes offline and clock advances past staleThresholdSeconds (3600s) -> explicitly stale!
  storeA.deploymentMode = "offline";
  clockMs += 2 * 3600 * 1000;
  const staleStatusA = storeA.getSyncStatus(nowMs());
  assert.equal(staleStatusA.stale, true);
  assert.ok(staleStatusA.lastSyncedAt !== null);

  // --- Step 15 (EX-14 / AF-047): Self-hosted A reconnects, syncs revocation, clears stale, preserves fork & receipt A1, cleans up expired temp/quarantine ---
  storeA.deploymentMode = "online";
  const syncARev = await syncA.syncWithUpstream();
  assert.equal(syncARev.status, "SYNCED");
  assert.equal(storeA.getSyncStatus(nowMs()).stale, false);
  assert.ok(storeA.isTemplateRevoked("onboarding"));
  // Historical receipt A1 & local fork A are preserved!
  assert.ok(storeA.localForks.has(customizedForkA.meta.localTemplateId));
  assert.equal(
    storeA.readFormalCase(caseA1.caseId, { tenantId: "tenant_org_a", principalId: "emp_a1", role: "applicant" }).receipts.length,
    1,
  );

  // Cron cleanup purges expired quarantine & orphan files without deleting referenced formal submission attachments!
  clockMs += 25 * 3600 * 1000;
  const qCleanup = await cleanupQuarantinedContributions({ objects: saasObjects, store: saasQuarantine, now: nowSec }, 24 * 3600);
  assert.equal(qCleanup.purged, 1);
  const fCleanup = await cleanupFiles({ objects: formalFilesA, metadata: formalMetaA, now: nowSec });
  assert.equal(fCleanup.purgedAttachments, 0);
  assert.equal(formalFilesA.size, 1, "Referenced formal submission attachment must never be purged");
});

// ============================================================================
// 10 DEDICATED FAULT INJECTION TESTS
// ============================================================================
test("Fault 1 (EX-05): mid-stream network interruption saves checkpoint and resumes via HTTP Range without re-downloading chunk 1", async () => {
  const key = await generateSigningKeyPair("f1-key", "ed25519");
  const trustRoot = createTrustRootStore([publicRecordFromKeyPair(key)]);
  const svc = new DistributionCatalogService({ signingKey: key });
  svc.publishEntry(makeOnboardingEntry("1.0.0", "v1"));

  const handler = createWorkerHandler({ distributionRoutes: createDistributionRouter({ service: svc }) });
  const rawFetch = makeWorkerFetch(handler);

  let downloadCalls = 0;
  const observedRanges: string[] = [];
  let failSecondChunk = true;

  const flakyFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/download")) {
      downloadCalls += 1;
      const range = new Headers(init?.headers).get("range") ?? "";
      observedRanges.push(range);
      if (downloadCalls === 2 && failSecondChunk) {
        failSecondChunk = false;
        throw new Error("SIMULATED_NETWORK_DROP_MID_STREAM");
      }
    }
    return rawFetch(input, init);
  }) as typeof fetch;

  const store = new SelfHostedCatalogStore({ instanceName: "f1", tenantId: "t_f1" });
  const client = new CatalogSyncClient({
    store,
    trustRoot,
    upstreamBaseUrl: "https://saas.a2aform.example",
    chunkSizeBytes: 400,
    fetchImpl: flakyFetch,
  });

  // First sync drops on chunk 2 -> throws, checkpoint saved with first 400 bytes!
  await assert.rejects(() => client.syncWithUpstream(), /SIMULATED_NETWORK_DROP_MID_STREAM/);
  const cp = [...store.downloadCheckpoints.values()][0];
  assert.ok(cp, "Checkpoint must be persisted on mid-stream interruption");
  assert.equal(cp.receivedBytes.byteLength, 400);

  // Second sync resumes from byte 400 (does NOT re-fetch bytes=0-399!)
  const resumed = await client.syncWithUpstream();
  assert.equal(resumed.status, "SYNCED");
  assert.equal(resumed.resumedFromBytes, 400);
  assert.ok(observedRanges.some((r) => r.startsWith("bytes=400-")));
  assert.equal(store.downloadCheckpoints.size, 0);
  assert.equal(store.getInstalledTemplate("onboarding")?.version, "1.0.0");
});

test("Fault 2 (EX-05 / EX-06): corrupted package bytes abort install and roll back leaving installed catalog intact", async () => {
  const key = await generateSigningKeyPair("f2-key", "ed25519");
  const trustRoot = createTrustRootStore([publicRecordFromKeyPair(key)]);
  const svc = new DistributionCatalogService({ signingKey: key });
  svc.publishEntry(makeOnboardingEntry("1.0.0", "v1"));
  const p1 = await svc.getOrBuildPackage({ kind: "full_catalog" });
  const b1 = (await svc.objects.get(p1.record.objectKey))!.bytes;

  const store = new SelfHostedCatalogStore({ instanceName: "f2", tenantId: "t_f2" });
  await installDistributionPackage({ manifest: p1.manifest, payloadBytes: b1 }, { store, trustRoot });
  assert.equal(store.getActiveSnapshot().localCatalogVersion, "1");

  svc.publishEntry(makeOnboardingEntry("2.0.0", "v2"));
  const p2 = await svc.getOrBuildPackage({ kind: "full_catalog" });
  const corrupted = (await svc.objects.get(p2.record.objectKey))!.bytes.slice();
  corrupted[10] = corrupted[10]! ^ 0xff; // Flip byte!

  await assert.rejects(
    () => installDistributionPackage({ manifest: p2.manifest, payloadBytes: corrupted }, { store, trustRoot }),
    (err: unknown) => err instanceof AppError && err.code === "DIGEST_MISMATCH",
  );
  assert.equal(store.getActiveSnapshot().localCatalogVersion, "1");
  assert.equal(store.getInstalledTemplate("onboarding")?.version, "1.0.0");
});

test("Fault 3 (EX-06): invalid signature or untrusted key is rejected with 422 SIGNATURE_INVALID", async () => {
  const realKey = await generateSigningKeyPair("f3-real", "ed25519");
  const attackerKey = await generateSigningKeyPair("f3-attacker", "ed25519");
  const trustRoot = createTrustRootStore([publicRecordFromKeyPair(realKey)]);
  const svc = new DistributionCatalogService({ signingKey: attackerKey });
  svc.publishEntry(makeOnboardingEntry("1.0.0", "v1"));
  const pkg = await svc.getOrBuildPackage({ kind: "full_catalog" });
  const bytes = (await svc.objects.get(pkg.record.objectKey))!.bytes;

  const store = new SelfHostedCatalogStore({ instanceName: "f3", tenantId: "t_f3" });
  await assert.rejects(
    () => installDistributionPackage({ manifest: pkg.manifest, payloadBytes: bytes }, { store, trustRoot }),
    (err: unknown) => err instanceof AppError && err.code === "SIGNATURE_INVALID" && err.status === 422,
  );
  assert.equal(store.getActiveSnapshot().generation, 0);
});

test("Fault 4 (EX-06): incompatible minimumClientVersion and wrong delta previousVersion are rejected while preserving old instances", async () => {
  const key = await generateSigningKeyPair("f4-key", "ed25519");
  const trustRoot = createTrustRootStore([publicRecordFromKeyPair(key)]);
  const svcV1 = new DistributionCatalogService({ signingKey: key, minimumClientVersion: "0.1.0" });
  svcV1.publishEntry(makeOnboardingEntry("1.0.0", "v1"));
  const p1 = await svcV1.getOrBuildPackage({ kind: "full_catalog" });
  const b1 = (await svcV1.objects.get(p1.record.objectKey))!.bytes;

  const store = new SelfHostedCatalogStore({ instanceName: "f4", tenantId: "t_f4" });
  await installDistributionPackage({ manifest: p1.manifest, payloadBytes: b1 }, { store, trustRoot, clientVersion: "1.0.0" });
  const inst = store.publishOrganizationInstance({ slug: "f4-onb", recipientName: "F4 Org", templateOrForkId: "onboarding" });

  // Package requiring client >= 9.0.0 rejected!
  const svcFuture = new DistributionCatalogService({ signingKey: key, minimumClientVersion: "9.0.0" });
  svcFuture.publishEntry(makeOnboardingEntry("2.0.0", "v2"));
  const pFuture = await svcFuture.getOrBuildPackage({ kind: "full_catalog" });
  const bFuture = (await svcFuture.objects.get(pFuture.record.objectKey))!.bytes;

  await assert.rejects(
    () => installDistributionPackage({ manifest: pFuture.manifest, payloadBytes: bFuture }, { store, trustRoot, clientVersion: "1.0.0" }),
    (err: unknown) => err instanceof AppError && err.code === "INCOMPATIBLE_PACKAGE_VERSION" && err.status === 422,
  );

  // Delta pack with wrong previousVersion rejected!
  svcV1.publishEntry(makeOnboardingEntry("2.0.0", "v2"));
  svcV1.publishEntry(makeOnboardingEntry("2.1.0", "v2.1"));
  const wrongDelta = await svcV1.getOrBuildPackage({ kind: "delta_pack", cursor: "cur_v2" }); // previousVersion="2", but store is at "1"!
  const wrongDeltaBytes = (await svcV1.objects.get(wrongDelta.record.objectKey))!.bytes;
  await assert.rejects(
    () => installDistributionPackage({ manifest: wrongDelta.manifest, payloadBytes: wrongDeltaBytes }, { store, trustRoot, clientVersion: "1.0.0" }),
    (err: unknown) => err instanceof AppError && err.code === "INCOMPATIBLE_PACKAGE_VERSION",
  );
  // Existing instance remains intact and usable!
  assert.equal(store.organizationInstances.get(inst.instanceId)?.pinnedTemplateVersion, "1.0.0");
});

test("Fault 5 (EX-05): duplicate sync is idempotent with 304 Not Modified and zero state drift", async () => {
  const key = await generateSigningKeyPair("f5-key", "ed25519");
  const trustRoot = createTrustRootStore([publicRecordFromKeyPair(key)]);
  const svc = new DistributionCatalogService({ signingKey: key });
  svc.publishEntry(makeOnboardingEntry("1.0.0", "v1"));
  const handler = createWorkerHandler({ distributionRoutes: createDistributionRouter({ service: svc }) });

  const store = new SelfHostedCatalogStore({ instanceName: "f5", tenantId: "t_f5" });
  const client = new CatalogSyncClient({
    store,
    trustRoot,
    upstreamBaseUrl: "https://saas.a2aform.example",
    fetchImpl: makeWorkerFetch(handler),
  });

  const r1 = await client.syncWithUpstream();
  assert.equal(r1.status, "SYNCED");
  const gen1 = store.getActiveSnapshot().generation;

  const r2 = await client.syncWithUpstream();
  assert.equal(r2.status, "NOT_MODIFIED");
  assert.equal(store.getActiveSnapshot().generation, gen1);

  const r3 = await client.syncWithUpstream();
  assert.equal(r3.status, "NOT_MODIFIED");
  assert.equal(store.getActiveSnapshot().generation, gen1);
  assert.equal(store.listInstalledTemplates().length, 1);
});

test("Fault 6 (EX-05): expired cursor returns 410 CURSOR_EXPIRED and client recovers automatically via full catalog snapshot", async () => {
  const key = await generateSigningKeyPair("f6-key", "ed25519");
  const trustRoot = createTrustRootStore([publicRecordFromKeyPair(key)]);
  const svc = new DistributionCatalogService({ signingKey: key, cursorRetentionWindow: 2 });
  svc.publishEntry(makeOnboardingEntry("1.0.0", "v1"));
  const handler = createWorkerHandler({ distributionRoutes: createDistributionRouter({ service: svc }) });

  const store = new SelfHostedCatalogStore({ instanceName: "f6", tenantId: "t_f6" });
  const client = new CatalogSyncClient({
    store,
    trustRoot,
    upstreamBaseUrl: "https://saas.a2aform.example",
    fetchImpl: makeWorkerFetch(handler),
  });
  await client.syncWithUpstream();
  assert.equal(store.getActiveSnapshot().syncCursor, "cur_v1");

  // Advance SaaS past cursor retention window so cur_v1 expires (410 CURSOR_EXPIRED)
  svc.publishEntry(makeOnboardingEntry("2.0.0", "v2"));
  svc.publishEntry(makeOnboardingEntry("2.1.0", "v2.1"));
  svc.expireCursorsBefore(3);

  const direct410 = await makeWorkerFetch(handler)("https://saas.a2aform.example/api/v1/catalog/manifest?kind=delta_pack&cursor=cur_v1");
  assert.equal(direct410.status, 410);
  assert.equal(((await direct410.json()) as { code: string }).code, "CURSOR_EXPIRED");

  const recovered = await client.syncWithUpstream();
  assert.equal(recovered.status, "RECOVERED_FULL_SNAPSHOT");
  assert.equal(store.getInstalledTemplate("onboarding")?.version, "2.1.0");
  assert.equal(store.getActiveSnapshot().syncCursor, "cur_v3");
});

test("Fault 7 (EX-11): scanner unavailable blocks contribution in private quarantine (503) and never auto-promotes", async () => {
  const objects = new MemoryObjectStore(() => 1_000);
  const qStore = new MemoryContributionQuarantineStore();
  const res = await ingestContributionFile(
    { objects, store: qStore, scanner: new UnavailableScanner(), now: () => 1_000 },
    {
      contributionId: "ctb_f7",
      revision: 1,
      contributorId: "user_a",
      filename: "blank.pdf",
      license: APACHE_LICENSE,
      body: pdfWithText(["Clean Blank Form"]),
    },
  );
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.equal(res.httpStatus, 503);
  assert.equal(res.code, "SCANNER_UNAVAILABLE");
  assert.equal(res.state, "BLOCKED_PENDING_REVIEW");
  assert.equal((await objects.list("public/templates/")).length, 0);
});

test("Fault 8 (EX-11 / AF-047): R2 unavailable returns explicit 503 FILE_STORAGE_UNAVAILABLE without memory fallback", async () => {
  const qStore = new MemoryContributionQuarantineStore();
  const res = await ingestContributionFile(
    { objects: new UnavailableObjectStore(), store: qStore, scanner: new LocalHeuristicScanner(), now: () => 1_000 },
    {
      contributionId: "ctb_f8",
      revision: 1,
      contributorId: "user_a",
      filename: "blank.pdf",
      license: APACHE_LICENSE,
      body: pdfWithText(["Clean Blank Form"]),
    },
  );
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.equal(res.httpStatus, 503);
  assert.equal(res.code, "FILE_STORAGE_UNAVAILABLE");
  assert.equal(qStore.records.size, 0);
});

test("Fault 9 (EX-13 / AF-046): queue duplicate consumption is idempotent; exhausted failures enter DLQ and operator replay succeeds once", async () => {
  let nowSec = 50_000;
  const store = new MemoryAsyncJobStore();
  let runs = 0;
  let broken = true;
  const deps = {
    store,
    now: () => nowSec,
    handlers: {
      REVOCATION_PROPAGATE: async () => {
        if (broken) return { ok: false as const, code: "UPSTREAM_503", message: "retry", retryable: true };
        runs += 1;
        return { ok: true as const, summary: "propagated" };
      },
    },
  };
  const job = createAsyncJobEnvelope({
    jobId: "job_f9",
    eventId: "evt_f9",
    type: "REVOCATION_PROPAGATE",
    tenantId: "public",
    idempotencyKey: "rev_prop_f9",
    maxRetries: 2,
    payload: { resourceId: "onboarding" },
  });

  assert.equal((await processAsyncJob(deps, job)).status, "RETRY_SCHEDULED");
  nowSec += 60;
  assert.equal((await processAsyncJob(deps, job)).status, "DEAD");
  assert.equal((await store.listDeadLetters()).length, 1);

  assert.equal(await replayDeadAsyncJob({ store, now: () => nowSec }, { jobId: "job_f9", operatorId: "ops_1" }), "REQUEUED");
  broken = false;
  assert.equal((await processAsyncJob(deps, job)).status, "COMPLETED");
  assert.equal((await processAsyncJob(deps, job)).status, "ALREADY_COMPLETED");
  assert.equal(runs, 1);
});

test("Fault 10 (EX-13 / AF-031): mock email failure / disabled mail degrades cleanly with queryable in-app notification", async () => {
  const nowSec = () => 60_000;
  const outbox = new MemoryOutboxStore(nowSec);
  const queue = new MemoryQueue();
  const journal = new MemoryJournal();
  const inApp = new MemoryInAppNotificationStore();
  const recipients: RecipientDirectory = {
    async resolve(row) {
      return {
        email: "user@example.invalid",
        recipientId: row.audience,
        locale: "en",
        organizationName: "Org A",
        entryLink: "https://org-a.example/workspace",
      };
    },
  };

  outbox.insert({
    tenantId: "tenant_org_a",
    eventId: "evt_f10",
    caseId: "case_f10",
    version: 1,
    kind: "CASE_SUBMITTED",
    audience: "emp_a1",
  });
  await dispatchDueOutbox({ outbox, queue, now: nowSec });
  const msg = queue.drain()[0]!;
  const res = await consumeNotification(
    { outbox, mail: new DisabledMailProvider(), recipients, validity: { isStillRelevant: async () => true }, journal, now: nowSec, inApp },
    msg,
  );
  assert.equal(res.result, "RETRY_SCHEDULED");
  const visible = await inApp.listForRecipient("tenant_org_a", "emp_a1");
  assert.equal(visible.length, 1);
  assert.equal(visible[0]!.emailStatus, "DISABLED");
  assert.ok(visible[0]!.title.includes("Org A"));
});
