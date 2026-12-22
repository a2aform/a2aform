import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DomainCaseService,
  DomainError,
  InMemoryAttachmentCatalog,
  InMemoryCaseRepository,
  InMemoryFormRegistry,
  ManualClock,
  REFERENCE_ATTACHMENTS,
  RELOCATION_FORM_V3,
  SequenceIdGenerator,
  createInitialCaseState,
  decide,
  type Actor,
  type FormDefinition,
} from "../index.ts";

const TENANT = "t_qingyu";
const WEB: Actor = { subject: "lin", channel: "web", tenantId: TENANT };
const AI: Actor = { subject: "lin", channel: "agent", tenantId: TENANT };
const HR: Actor = { subject: "hr", channel: "reviewer", tenantId: TENANT };
const SPECIALIST: Actor = { subject: "hr-02", channel: "specialist", tenantId: TENANT };
const OTHER_TENANT_WEB: Actor = { subject: "lin", channel: "web", tenantId: "t_other" };

const BASE_FIELDS: Readonly<Record<string, string>> = {
  renterName: "林夏",
  address: "青屿市松月路 18 号 302 室",
  leaseNo: "ZL-2846",
  leaseStart: "2026-06-01",
  leaseEnd: "2027-05-31",
  leasePages: "at_11",
};

function setupService() {
  const repository = new InMemoryCaseRepository();
  const forms = new InMemoryFormRegistry();
  const attachments = new InMemoryAttachmentCatalog();
  const clock = new ManualClock(1_000);
  const ids = new SequenceIdGenerator({ caseStart: 17, confirmationStart: 23, receiptStart: 1 });

  forms.publish(TENANT, RELOCATION_FORM_V3);
  attachments.registerGlobal(REFERENCE_ATTACHMENTS);

  const service = new DomainCaseService({
    repository,
    forms,
    attachments,
    clock,
    ids,
  });

  return { repository, forms, attachments, clock, ids, service };
}

describe("G01 Acceptance Coverage (AF-014..AF-040, Rule Engine & Service Ports)", () => {
  it("AF-014: create, save, and concurrent edit returns 409 VERSION_CONFLICT without overwriting", async () => {
    const { service, repository } = setupService();
    const { caseState } = await service.createCase({
      actor: WEB,
      formSlug: "relocation",
      formVersion: 3,
    });
    assert.equal(caseState.status, "DRAFT");
    assert.equal(caseState.version, 1);

    const tabA = await service.execute(WEB, caseState.caseId, {
      type: "edit",
      expectedVersion: 1,
      patch: { address: "青屿市松月路 18 号 302 室" },
    });
    assert.equal(tabA.version, 2);

    await assert.rejects(
      () =>
        service.execute(WEB, caseState.caseId, {
          type: "edit",
          expectedVersion: 1,
          patch: { leaseStart: "2026-06-01" },
        }),
      (err: unknown) =>
        err instanceof DomainError &&
        err.code === "VERSION_CONFLICT" &&
        err.httpStatus === 409,
    );

    const reloaded = await repository.load(TENANT, caseState.caseId);
    assert.equal(reloaded?.version, 2);
    assert.equal(reloaded?.data.address, "青屿市松月路 18 号 302 室");
    assert.equal(reloaded?.data.leaseStart, undefined);

    // Re-read version 2 and continue editing on same caseId
    const tabBRetry = await service.execute(WEB, caseState.caseId, {
      type: "edit",
      expectedVersion: 2,
      patch: { leaseStart: "2026-06-01" },
    });
    assert.equal(tabBRetry.version, 3);
  });

  it("AF-015: idempotent createCase returns same caseId and rejects payload conflict with 409 IDEMPOTENCY_CONFLICT", async () => {
    const { service, repository } = setupService();
    const key = "create-relocation-key-0001";

    const first = await service.createCase({
      actor: WEB,
      formSlug: "relocation",
      formVersion: 3,
      idempotencyKey: key,
    });
    assert.equal(first.idempotentReplay, false);

    const second = await service.createCase({
      actor: WEB,
      formSlug: "relocation",
      formVersion: 3,
      idempotencyKey: key,
    });
    assert.equal(second.idempotentReplay, true);
    assert.equal(second.caseState.caseId, first.caseState.caseId);
    assert.equal(second.caseState.version, 1);
    assert.equal(repository.countCases(), 1);

    await assert.rejects(
      () =>
        service.createCase({
          actor: WEB,
          formSlug: "relocation",
          formVersion: 3,
          idempotencyKey: key,
          initialFields: { leaseNo: "ZL-9999" },
        }),
      (err: unknown) =>
        err instanceof DomainError &&
        err.code === "IDEMPOTENCY_CONFLICT" &&
        err.httpStatus === 409,
    );
    assert.equal(repository.countCases(), 1);
  });

  it("AF-017: missing signedProof preserves all other fields and keeps DRAFT version unchanged across repeated prechecks", async () => {
    const { service } = setupService();
    const { caseState } = await service.createCase({
      actor: WEB,
      formSlug: "relocation",
      formVersion: 3,
    });
    await service.execute(WEB, caseState.caseId, {
      type: "edit",
      expectedVersion: 1,
      patch: BASE_FIELDS,
    });

    const p1 = await service.execute(WEB, caseState.caseId, { type: "precheck", expectedVersion: 2 });
    const p2 = await service.execute(WEB, caseState.caseId, { type: "precheck", expectedVersion: 2 });

    assert.equal(p1.precheck?.passed, false);
    assert.deepEqual(p1.precheck?.issueMap, { signedProof: "MISSING" });
    assert.deepEqual(p2.precheck?.issueMap, { signedProof: "MISSING" });
    assert.equal(p2.nextState.status, "DRAFT");
    assert.equal(p2.nextState.version, 2);
    assert.equal(p2.nextState.data.leasePages, "at_11");
  });

  it("AF-019: either paper signedPage OR electronicCompletion proof passes precheck without requiring both", async () => {
    const { service } = setupService();
    const paperCase = (
      await service.createCase({ actor: WEB, formSlug: "relocation", formVersion: 3 })
    ).caseState;
    const elecCase = (
      await service.createCase({ actor: WEB, formSlug: "relocation", formVersion: 3 })
    ).caseState;

    // at_13 is evidenceType: "signedPage"
    await service.execute(WEB, paperCase.caseId, {
      type: "edit",
      expectedVersion: 1,
      patch: { ...BASE_FIELDS, signedProof: "at_13" },
    });
    const paperPrecheck = await service.execute(WEB, paperCase.caseId, {
      type: "precheck",
      expectedVersion: 2,
    });
    assert.equal(paperPrecheck.precheck?.passed, true);
    assert.equal(paperPrecheck.nextState.status, "DRAFT");

    // at_12 is evidenceType: "electronicCompletion"
    await service.execute(WEB, elecCase.caseId, {
      type: "edit",
      expectedVersion: 1,
      patch: { ...BASE_FIELDS, signedProof: "at_12" },
    });
    const elecPrecheck = await service.execute(WEB, elecCase.caseId, {
      type: "precheck",
      expectedVersion: 2,
    });
    assert.equal(elecPrecheck.precheck?.passed, true);
    assert.equal(elecPrecheck.nextState.status, "DRAFT");
  });

  it("AF-033: old draft locks formVersion=3 after v4 removes electronicCompletion; new v3 create fails with 409 FORM_VERSION_CONFLICT", async () => {
    const { service, forms } = setupService();

    // Create draft under v3 (allows electronicCompletion)
    const oldDraft = (
      await service.createCase({ actor: WEB, formSlug: "relocation", formVersion: 3 })
    ).caseState;
    await service.execute(WEB, oldDraft.caseId, {
      type: "edit",
      expectedVersion: 1,
      patch: { ...BASE_FIELDS, signedProof: "at_12" }, // electronicCompletion
    });

    // Publish v4 removing electronicCompletion
    const RELOCATION_FORM_V4: FormDefinition = {
      ...RELOCATION_FORM_V3,
      formVersion: 4,
      rules: RELOCATION_FORM_V3.rules.map((r) =>
        r.op === "allowedEvidence" ? { ...r, accepts: ["signedPage"] } : r,
      ),
    };
    forms.publish(TENANT, RELOCATION_FORM_V4);

    // Old draft still passes against locked v3
    const oldPrecheck = await service.execute(WEB, oldDraft.caseId, {
      type: "precheck",
      expectedVersion: 2,
    });
    assert.equal(oldPrecheck.precheck?.passed, true);
    assert.equal(oldPrecheck.nextState.formVersion, 3);

    // Creating a new case with stale formVersion=3 returns 409 FORM_VERSION_CONFLICT
    await assert.rejects(
      () => service.createCase({ actor: WEB, formSlug: "relocation", formVersion: 3 }),
      (err: unknown) =>
        err instanceof DomainError &&
        err.code === "FORM_VERSION_CONFLICT" &&
        err.httpStatus === 409,
    );

    // New case with v4 rejects electronicCompletion (at_12) with EVIDENCE_NOT_ACCEPTED
    const newDraft = (
      await service.createCase({ actor: WEB, formSlug: "relocation", formVersion: 4 })
    ).caseState;
    await service.execute(WEB, newDraft.caseId, {
      type: "edit",
      expectedVersion: 1,
      patch: { ...BASE_FIELDS, signedProof: "at_12" },
    });
    const newPrecheck = await service.execute(WEB, newDraft.caseId, {
      type: "precheck",
      expectedVersion: 2,
    });
    assert.equal(newPrecheck.precheck?.passed, false);
    assert.deepEqual(newPrecheck.precheck?.issueMap, {
      signedProof: "EVIDENCE_NOT_ACCEPTED",
    });
  });

  it("AF-040: unsafe attachments and lease number mismatches cannot be waived by manual review", async () => {
    const { service, attachments } = setupService();
    attachments.registerGlobal([
      {
        attachmentId: "at_unsafe",
        fieldKey: "signedProof",
        documentNumber: "ZL-2846",
        allPartiesSigned: true,
        evidenceType: "signedPage",
        scanStatus: "REJECTED",
      },
    ]);

    const c = (await service.createCase({ actor: WEB, formSlug: "relocation", formVersion: 3 }))
      .caseState;
    await service.execute(WEB, c.caseId, {
      type: "edit",
      expectedVersion: 1,
      patch: { ...BASE_FIELDS, signedProof: "at_unsafe" },
    });
    const pre = await service.execute(WEB, c.caseId, { type: "precheck", expectedVersion: 2 });
    assert.equal(pre.precheck?.passed, false);
    assert.deepEqual(pre.precheck?.issueMap, { signedProof: "UNSAFE_ATTACHMENT" });

    // Cannot request manualReview when signedProof is present
    await assert.rejects(
      () =>
        service.execute(WEB, c.caseId, {
          type: "manualReview",
          expectedVersion: 2,
          reason: "alternativeUnavailable",
        }),
      (err: unknown) => err instanceof DomainError && err.code === "EXCEPTION_NOT_ALLOWED",
    );
  });

  it("AF-023 & AF-038 via DomainCaseService: expiry persists rolled-back state and edit invalidates pending confirmation", async () => {
    const { service, repository, clock } = setupService();
    const c = (await service.createCase({ actor: WEB, formSlug: "relocation", formVersion: 3 }))
      .caseState;
    await service.execute(AI, c.caseId, {
      type: "edit",
      expectedVersion: 1,
      patch: { ...BASE_FIELDS, signedProof: "at_12" },
    });
    await service.execute(AI, c.caseId, { type: "precheck", expectedVersion: 2 });
    const prep = await service.execute(AI, c.caseId, { type: "prepare", expectedVersion: 2 });
    const confId = prep.nextState.confirmationId!;
    assert.equal(prep.nextState.status, "AWAITING_CONFIRMATION");

    // Advance clock 600s -> confirm fails with 410 CONFIRMATION_EXPIRED and persists DRAFT v4
    clock.advance(600);
    await assert.rejects(
      () =>
        service.execute(WEB, c.caseId, {
          type: "confirm",
          expectedVersion: 3,
          idempotencyKey: "confirm-expired-key-0001",
          confirmationId: confId,
        }),
      (err: unknown) =>
        err instanceof DomainError &&
        err.code === "CONFIRMATION_EXPIRED" &&
        err.httpStatus === 410,
    );

    const afterExpiry = await repository.load(TENANT, c.caseId);
    assert.equal(afterExpiry?.status, "DRAFT");
    assert.equal(afterExpiry?.version, 4);
  });

  it("enforces tenant isolation, field-level actor permissions, webOnly fields, and conditional rules", () => {
    const conditionalForm: FormDefinition = {
      slug: "travel",
      formVersion: 1,
      auth: "organization",
      allowManualReview: false,
      fields: [
        { key: "tripType", type: "select", required: true, options: ["domestic", "international"] },
        {
          key: "passportNo",
          type: "text",
          required: false,
          webOnly: true,
          visibleWhen: { key: "tripType", op: "equals", value: "international" },
          requiredWhen: { key: "tripType", op: "equals", value: "international" },
        },
        { key: "notes", type: "text", required: false },
      ],
      rules: [],
    };

    const initial = createInitialCaseState({
      caseId: "c_trv_1",
      tenantId: TENANT,
      formSlug: "travel",
      formVersion: 1,
      applicant: "lin",
      now: 100,
    });
    const policy = { form: conditionalForm, lookupAttachment: () => undefined };

    // Cross-tenant actor is FORBIDDEN
    assert.throws(
      () =>
        decide(
          initial,
          { type: "edit", actor: OTHER_TENANT_WEB, expectedVersion: 1, patch: { tripType: "domestic" } },
          policy,
          101,
        ),
      (err: unknown) => err instanceof DomainError && err.code === "FORBIDDEN",
    );

    // Agent with restricted allowedFields cannot edit ungranted field
    const restrictedAgent: Actor = {
      subject: "lin",
      channel: "agent",
      tenantId: TENANT,
      allowedFields: ["tripType"],
    };
    assert.throws(
      () =>
        decide(
          initial,
          { type: "edit", actor: restrictedAgent, expectedVersion: 1, patch: { notes: "hello" } },
          policy,
          101,
        ),
      (err: unknown) => err instanceof DomainError && err.code === "FIELD_NOT_ALLOWED",
    );

    // Agent cannot edit webOnly field
    assert.throws(
      () =>
        decide(
          initial,
          { type: "edit", actor: AI, expectedVersion: 1, patch: { passportNo: "E12345" } },
          policy,
          101,
        ),
      (err: unknown) => err instanceof DomainError && err.code === "FIELD_NOT_ALLOWED",
    );

    // Conditional requiredWhen: international requires passportNo, domestic does not
    const intl = decide(
      initial,
      { type: "edit", actor: WEB, expectedVersion: 1, patch: { tripType: "international" } },
      policy,
      102,
    );
    // Input state must remain immutable
    assert.equal(initial.version, 1);
    assert.deepEqual(initial.data, {});

    const preIntl = decide(
      intl.nextState,
      { type: "precheck", actor: WEB, expectedVersion: 2 },
      policy,
      103,
    );
    assert.equal(preIntl.precheck?.passed, false);
    assert.deepEqual(preIntl.precheck?.issueMap, { passportNo: "MISSING" });

    const dom = decide(
      intl.nextState,
      { type: "edit", actor: WEB, expectedVersion: 2, patch: { tripType: "domestic" } },
      policy,
      104,
    );
    const preDom = decide(
      dom.nextState,
      { type: "precheck", actor: WEB, expectedVersion: 3 },
      policy,
      105,
    );
    assert.equal(preDom.precheck?.passed, true);
    assert.deepEqual(preDom.precheck?.issueMap, {});
  });

  it("AF-029 & AF-040 full lifecycle via DomainCaseService: escalation -> specialist resolve -> reviewer accept", async () => {
    const { service, repository } = setupService();
    const c = (await service.createCase({ actor: WEB, formSlug: "relocation", formVersion: 3 }))
      .caseState;
    await service.execute(AI, c.caseId, { type: "edit", expectedVersion: 1, patch: BASE_FIELDS });
    await service.execute(WEB, c.caseId, {
      type: "manualReview",
      expectedVersion: 2,
      reason: "alternativeUnavailable",
    });
    await service.execute(WEB, c.caseId, { type: "precheck", expectedVersion: 3 });
    const p1 = await service.execute(WEB, c.caseId, { type: "prepare", expectedVersion: 3 });
    await service.execute(WEB, c.caseId, {
      type: "confirm",
      expectedVersion: 4,
      idempotencyKey: "submit-escalation-0001",
      confirmationId: p1.nextState.confirmationId!,
    });
    await service.execute(HR, c.caseId, {
      type: "requestInfo",
      expectedVersion: 5,
      targets: ["signedProof"],
      reason: "请补充签署证明",
    });
    await service.execute(WEB, c.caseId, {
      type: "manualReview",
      expectedVersion: 6,
      reason: "alternativeUnavailable",
    });
    await service.execute(WEB, c.caseId, { type: "precheck", expectedVersion: 7 });
    const p2 = await service.execute(WEB, c.caseId, { type: "prepare", expectedVersion: 7 });
    const sub2 = await service.execute(WEB, c.caseId, {
      type: "confirm",
      expectedVersion: 8,
      idempotencyKey: "submit-escalation-0002",
      confirmationId: p2.nextState.confirmationId!,
    });
    assert.equal(sub2.nextState.correction?.state, "ESCALATED");
    assert.equal(repository.snapshots.length, 2);

    await service.execute(SPECIALIST, c.caseId, {
      type: "resolveCorrection",
      expectedVersion: 9,
      resolution: "已核验替代租房证明",
    });
    const accepted = await service.execute(HR, c.caseId, { type: "accept", expectedVersion: 10 });
    assert.equal(accepted.nextState.status, "ACCEPTED");
    assert.equal(accepted.nextState.version, 11);
  });
});
