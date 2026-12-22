import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { SqliteD1Database, applyMigrations } from "../src/sqlite-d1.ts";
import {
  D1CaseRepository,
  RepositoryError,
  type FormManifest,
  type TenantContext,
  type UploadMetadata,
} from "../src/index.ts";

const MIGRATIONS_DIR = resolve(import.meta.dirname, "../../../../migrations/d1");

const RELOCATION_MANIFEST: FormManifest = {
  slug: "relocation",
  formVersion: 3,
  title: "安家补贴申请",
  recipient: "青屿科技人事部",
  purpose: "审核本次安家补贴申请",
  languages: ["zh-CN", "en", "ja", "es"],
  defaultLanguage: "zh-CN",
  auth: "organization",
  allowManualReview: true,
  capabilities: { web: true, mcp: true, a2a: true },
  rules: [
    { op: "dateOrder", keys: ["leaseStart", "leaseEnd"], code: "INVALID_RANGE" },
    {
      op: "allowedEvidence",
      keys: ["signedProof"],
      accepts: ["signedPage", "electronicCompletion"],
      code: "EVIDENCE_NOT_ACCEPTED",
    },
    {
      op: "matchingDocumentNumber",
      keys: ["leaseNo", "leasePages", "signedProof"],
      code: "LEASE_NO_MISMATCH",
    },
    { op: "allPartiesSigned", keys: ["signedProof"], code: "SIGNATURES_INCOMPLETE" },
  ],
  fields: [
    { key: "renterName", label: "承租人姓名", type: "text", required: true, webOnly: false },
    { key: "address", label: "租赁地址", type: "text", required: true, webOnly: false },
    { key: "leaseStart", label: "起租日", type: "date", required: true, webOnly: false },
    { key: "leaseEnd", label: "到期日", type: "date", required: true, webOnly: false },
    { key: "leaseNo", label: "合同编号", type: "text", required: true, webOnly: false },
    { key: "bankNote", label: "仅网页备注", type: "text", required: false, webOnly: true },
    {
      key: "leasePages",
      label: "租约前两页",
      type: "attachment",
      required: true,
      webOnly: false,
      maxBytes: 10485760,
      acceptedMediaTypes: ["application/pdf", "image/jpeg", "image/png"],
    },
    {
      key: "signedProof",
      label: "签署证明",
      type: "attachment",
      required: true,
      webOnly: false,
      maxBytes: 10485760,
      acceptedMediaTypes: ["application/pdf", "image/jpeg", "image/png"],
    },
  ],
};

function setupEnv() {
  const db = new SqliteD1Database(":memory:");
  applyMigrations(db, MIGRATIONS_DIR);

  let clock = 1_780_000_000;
  let seq = 0;
  const repo = new D1CaseRepository(db, {
    now: () => clock,
    idGenerator: (prefix) => `${prefix}_${String(++seq).padStart(4, "0")}`,
  });

  // Seed Tenant A and Tenant B
  db.raw.exec(`
    INSERT INTO tenants (tenant_id, display_name, enabled) VALUES ('t_a', 'Qingyu Tech', 1), ('t_b', 'Other Org', 1);
    INSERT INTO principals (tenant_id, principal_id) VALUES
      ('t_a', 'u_alice'), ('t_a', 'u_bob'), ('t_a', 'r_1'), ('t_a', 'r_2'), ('t_a', 'sp_1'),
      ('t_b', 'r_b');
    INSERT INTO forms (tenant_id, form_id, slug, enabled, mcp_enabled, a2a_enabled) VALUES
      ('t_a', 'f_reloc', 'relocation', 1, 1, 1),
      ('t_b', 'f_reloc_b', 'relocation', 1, 1, 1);
    INSERT INTO form_roles (tenant_id, form_id, principal_id, role) VALUES
      ('t_a', 'f_reloc', 'r_1', 'REVIEWER'),
      ('t_a', 'f_reloc', 'r_2', 'REVIEWER'),
      ('t_a', 'f_reloc', 'sp_1', 'REVIEWER'),
      ('t_a', 'f_reloc', 'sp_1', 'SPECIALIST'),
      ('t_b', 'f_reloc_b', 'r_b', 'REVIEWER');
    INSERT INTO form_routing_policies (tenant_id, form_id, default_reviewer_id, default_specialist_id, updated_at)
      VALUES ('t_a', 'f_reloc', 'r_1', 'sp_1', 1780000000);
  `);

  db.raw
    .prepare(
      "INSERT INTO form_versions (tenant_id, form_id, form_version, definition_json, published_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run("t_a", "f_reloc", 3, JSON.stringify(RELOCATION_MANIFEST), 1_780_000_000);

  const ctx = (
    actorId: string,
    channel: TenantContext["channel"] = "WEB",
    tenantId = "t_a",
    clientId = channel === "WEB" ? "web" : "mcp_client",
  ): TenantContext => ({
    tenantId,
    actorId,
    channel,
    clientId,
    requestId: `req_${++seq}`,
    origin: "https://forms.example.org",
  });

  const makeUpload = (
    attachmentId: string,
    fieldKey: string,
    filename: string,
    extracted: Record<string, unknown>,
  ): UploadMetadata => ({
    attachmentId,
    fieldKey,
    objectKey: `t_a/${attachmentId}/${filename}`,
    filename,
    mediaType: "application/pdf",
    sizeBytes: 2048,
    state: "READY",
    sha256: `sha_${attachmentId}`,
    extracted,
  });

  async function createReadyCaseToAwaiting(actorWeb: TenantContext, actorAgent = actorWeb) {
    const c = await repo.createCase(actorAgent, "relocation", { formVersion: 3 }, `idem_create_${++seq}_123456`);
    await repo.patchCase(
      actorAgent,
      c.caseId,
      {
        version: 1,
        fields: {
          renterName: "林夏",
          address: "青屿市松月路18号302室",
          leaseNo: "ZL-2846",
          leaseStart: "2026-06-01",
          leaseEnd: "2027-05-31",
        },
      },
      `idem_patch_${++seq}_123456`,
    );
    await repo.putAttachment(
      actorAgent,
      c.caseId,
      {
        version: 2,
        key: "leasePages",
        upload: makeUpload(`at_lp_${++seq}`, "leasePages", "lease.pdf", { documentNo: "ZL-2846" }),
      },
      `idem_att1_${++seq}_123456`,
    );
    await repo.putAttachment(
      actorAgent,
      c.caseId,
      {
        version: 3,
        key: "signedProof",
        upload: makeUpload(`at_sp_${++seq}`, "signedProof", "proof.pdf", {
          documentNo: "ZL-2846",
          allPartiesSigned: true,
          evidenceKind: "signedPage",
        }),
      },
      `idem_att2_${++seq}_123456`,
    );
    const pc = await repo.precheckCase(actorAgent, c.caseId, { version: 4 }, `idem_pc_${++seq}_123456`);
    assert.equal(pc.passed, true);
    const conf = await repo.requestConfirmation(
      actorAgent,
      c.caseId,
      { version: 4, precheckId: pc.precheckId },
      `idem_cf_${++seq}_123456`,
    );
    const confirmationId = conf.confirmationUrl.split("/").pop()!;
    return { caseId: c.caseId, precheckId: pc.precheckId, confirmationId, conf };
  }

  return {
    db,
    repo,
    ctx,
    makeUpload,
    createReadyCaseToAwaiting,
    advanceTime: (seconds: number) => {
      clock += seconds;
    },
  };
}

describe("D1CaseRepository — G03 P0 Acceptance & Invariants", () => {
  it("AF-013: strict applicant isolation, reviewer visibility only after submit, and immediate revocation on reassignment", async () => {
    const { db, repo, ctx, createReadyCaseToAwaiting } = setupEnv();
    const alice = ctx("u_alice");
    const bob = ctx("u_bob");
    const r1 = ctx("r_1");
    const r2 = ctx("r_2");
    const rb = ctx("r_b", "WEB", "t_b");

    const { caseId, confirmationId } = await createReadyCaseToAwaiting(alice);
    await repo.createCase(bob, "relocation", { formVersion: 3 }, "idem_bob_create_12345678");

    // Bob cannot see Alice's case
    const bobList = await repo.listMyCases(bob, "relocation");
    assert.equal(bobList.items.length, 1);
    assert.notEqual(bobList.items[0].caseId, caseId);
    await assert.rejects(() => repo.getCase(bob, caseId), (e: unknown) => e instanceof RepositoryError && e.status === 404);

    // Before submission, none of the 3 reviewers can see Alice's draft/awaiting case
    assert.equal((await repo.listReviewerInbox(r1)).length, 0);
    assert.equal((await repo.listReviewerInbox(r2)).length, 0);
    assert.equal((await repo.listReviewerInbox(rb)).length, 0);

    // Alice approves -> only assigned r_1 sees snapshot
    const submitted = await repo.approveConfirmation(
      alice,
      confirmationId,
      { version: 5, approved: true },
      "idem_alice_approve_123456",
    );
    assert.equal(submitted.status, "SUBMITTED");

    assert.equal((await repo.listReviewerInbox(r1)).length, 1);
    assert.equal((await repo.listReviewerInbox(r2)).length, 0);
    assert.equal((await repo.listReviewerInbox(rb)).length, 0);

    const r1Detail = await repo.getReviewerSubmission(r1, caseId);
    assert.equal(r1Detail.attachments.length, 2);
    const attObj = await repo.getReviewerAttachmentObject(
      r1,
      caseId,
      r1Detail.version,
      r1Detail.attachments[0].attachmentId,
    );
    assert.ok(attObj?.objectKey);

    // Reassign to r_2 -> r_1 immediately loses access to both snapshot and attachment
    await repo.reassignReviewer(r1, caseId, "r_2");
    assert.equal((await repo.listReviewerInbox(r1)).length, 0);
    assert.equal((await repo.listReviewerInbox(r2)).length, 1);
    await assert.rejects(
      () => repo.getReviewerSubmission(r1, caseId),
      (e: unknown) => e instanceof RepositoryError && e.status === 404,
    );
    const revokedObj = await repo.getReviewerAttachmentObject(
      r1,
      caseId,
      r1Detail.version,
      r1Detail.attachments[0].attachmentId,
    );
    assert.equal(revokedObj, null);
    db.close();
  });

  it("AF-014 & AF-015: optimistic concurrency (409 VERSION_CONFLICT) and idempotency replay vs conflict", async () => {
    const { db, repo, ctx } = setupEnv();
    const alice = ctx("u_alice");

    // AF-015: Duplicate POST create with same Idempotency-Key + same payload returns same caseId
    const c1 = await repo.createCase(alice, "relocation", { formVersion: 3 }, "idem_same_key_1234567890");
    const c2 = await repo.createCase(alice, "relocation", { formVersion: 3 }, "idem_same_key_1234567890");
    assert.equal(c1.caseId, c2.caseId);
    assert.equal(c1.version, 1);
    assert.equal(c1.status, "DRAFT");

    // Same key + different payload -> 409 IDEMPOTENCY_CONFLICT
    await assert.rejects(
      () => repo.createCase(alice, "relocation", { formVersion: 2 }, "idem_same_key_1234567890"),
      (e: unknown) => e instanceof RepositoryError && e.status === 409 && e.code === "IDEMPOTENCY_CONFLICT",
    );
    const countRow = db.raw.prepare("SELECT COUNT(*) AS cnt FROM cases").get() as { cnt: number };
    assert.equal(countRow.cnt, 1);

    // AF-014: Two tabs read version=1; Tab A edits address -> version=2; Tab B edits with stale version=1 -> 409
    const v2 = await repo.patchCase(
      alice,
      c1.caseId,
      { version: 1, fields: { address: "青屿市松月路18号302室" } },
      "idem_tab_a_123456789012",
    );
    assert.equal(v2.version, 2);

    await assert.rejects(
      () =>
        repo.patchCase(
          alice,
          c1.caseId,
          { version: 1, fields: { leaseStart: "2026-06-01" } },
          "idem_tab_b_123456789012",
        ),
      (e: unknown) => e instanceof RepositoryError && e.status === 409 && e.code === "VERSION_CONFLICT",
    );

    // Reload and continue on same caseId
    const latest = await repo.getCase(alice, c1.caseId);
    assert.equal(latest.version, 2);
    assert.equal(latest.fields.address, "青屿市松月路18号302室");
    const v3 = await repo.patchCase(
      alice,
      c1.caseId,
      { version: 2, fields: { leaseStart: "2026-06-01" } },
      "idem_tab_b_retry_123456",
    );
    assert.equal(v3.version, 3);
    db.close();
  });

  it("AF-021 & AF-023: confirmation preview never submits; expired confirmation returns 410 and reverts state", async () => {
    const { db, repo, ctx, createReadyCaseToAwaiting, advanceTime } = setupEnv();
    const aliceWeb = ctx("u_alice", "WEB");
    const aliceAgent = ctx("u_alice", "MCP");

    const { caseId, confirmationId } = await createReadyCaseToAwaiting(aliceWeb, aliceAgent);

    // AF-021: Refresh confirmation preview twice -> zero submissions, zero receipts, zero outbox
    const p1 = await repo.getConfirmationPreview(aliceWeb, confirmationId);
    const p2 = await repo.getConfirmationPreview(aliceWeb, confirmationId);
    assert.equal(p1.recipient, "青屿科技人事部");
    assert.equal(p2.caseView.status, "AWAITING_CONFIRMATION");
    assert.equal((db.raw.prepare("SELECT COUNT(*) AS c FROM submissions").get() as { c: number }).c, 0);
    assert.equal((db.raw.prepare("SELECT COUNT(*) AS c FROM outbox").get() as { c: number }).c, 0);

    // Agent cannot open confirmation or approve
    await assert.rejects(
      () => repo.getConfirmationPreview(aliceAgent, confirmationId),
      (e: unknown) => e instanceof RepositoryError && e.status === 403,
    );
    await assert.rejects(
      () =>
        repo.approveConfirmation(
          aliceAgent,
          confirmationId,
          { version: 5, approved: true },
          "idem_agent_approve_12345",
        ),
      (e: unknown) => e instanceof RepositoryError && e.status === 403,
    );

    // AF-023: Advance clock 601 seconds -> approve returns 410 CONFIRMATION_EXPIRED and reverts to DRAFT
    advanceTime(601);
    await assert.rejects(
      () =>
        repo.approveConfirmation(
          aliceWeb,
          confirmationId,
          { version: 5, approved: true },
          "idem_expired_approve_123",
        ),
      (e: unknown) => e instanceof RepositoryError && e.status === 410 && e.code === "CONFIRMATION_EXPIRED",
    );

    const reverted = await repo.getCase(aliceWeb, caseId);
    assert.equal(reverted.status, "DRAFT");
    assert.equal(reverted.version, 6);
    assert.equal(reverted.receipts.length, 0);

    // Re-precheck and request new confirmation on same caseId
    const pc2 = await repo.precheckCase(aliceWeb, caseId, { version: 6 }, "idem_pc_after_exp_123456");
    assert.equal(pc2.passed, true);
    const conf2 = await repo.requestConfirmation(
      aliceWeb,
      caseId,
      { version: 6, precheckId: pc2.precheckId },
      "idem_cf_after_exp_123456",
    );
    assert.equal(conf2.caseId, caseId);
    assert.equal(conf2.version, 7);
    db.close();
  });

  it("AF-025, AF-027, AF-028: idempotent single submit, correction key lock, and second receipt on resubmit", async () => {
    const { db, repo, ctx, makeUpload, createReadyCaseToAwaiting } = setupEnv();
    const aliceWeb = ctx("u_alice", "WEB");
    const aliceAgent = ctx("u_alice", "MCP");
    const r1 = ctx("r_1", "WEB");

    const { caseId, confirmationId } = await createReadyCaseToAwaiting(aliceWeb, aliceAgent);

    // AF-025: Double-submit with same Idempotency-Key -> identical result, 1 receipt, 1 reviewer outbox
    const sub1 = await repo.approveConfirmation(
      aliceWeb,
      confirmationId,
      { version: 5, approved: true },
      "idem_double_click_123456",
    );
    const sub2 = await repo.approveConfirmation(
      aliceWeb,
      confirmationId,
      { version: 5, approved: true },
      "idem_double_click_123456",
    );
    assert.equal(sub1.version, 6);
    assert.equal(sub2.version, 6);
    assert.equal(sub1.receipts.length, 1);
    assert.equal(sub1.receipts[0].receiptId, sub2.receipts[0].receiptId);
    assert.equal((db.raw.prepare("SELECT COUNT(*) AS c FROM submissions").get() as { c: number }).c, 1);
    assert.equal(
      (db.raw.prepare("SELECT COUNT(*) AS c FROM outbox WHERE audience='REVIEWER'").get() as { c: number }).c,
      1,
    );

    // Reviewer requests correction on signedProof only
    const needsInfo = await repo.requestCorrection(
      r1,
      caseId,
      { version: 6, keys: ["signedProof"], reason: "证明末页模糊，请仅替换清晰的签署证明。" },
      "idem_req_corr_1234567890",
    );
    assert.equal(needsInfo.status, "NEEDS_INFO");
    assert.equal(needsInfo.version, 7);

    // AF-027: Attempting to edit leaseEnd or replace leasePages -> 403 FIELD_NOT_ALLOWED
    await assert.rejects(
      () =>
        repo.patchCase(
          aliceWeb,
          caseId,
          { version: 7, fields: { leaseEnd: "2028-01-01" } },
          "idem_bad_patch_123456789",
        ),
      (e: unknown) => e instanceof RepositoryError && e.status === 403 && e.code === "FIELD_NOT_ALLOWED",
    );
    await assert.rejects(
      () =>
        repo.putAttachment(
          aliceWeb,
          caseId,
          {
            version: 7,
            key: "leasePages",
            upload: makeUpload("at_forbidden", "leasePages", "other.pdf", { documentNo: "ZL-2846" }),
          },
          "idem_bad_att_12345678901",
        ),
      (e: unknown) => e instanceof RepositoryError && e.status === 403 && e.code === "FIELD_NOT_ALLOWED",
    );
    assert.equal((await repo.getCase(aliceWeb, caseId)).version, 7);

    // Precheck before replacing signedProof emits REPLACEMENT_REQUIRED
    const pcBlocked = await repo.precheckCase(aliceAgent, caseId, { version: 7 }, "idem_pc_blocked_12345678");
    assert.equal(pcBlocked.passed, false);
    assert.ok(pcBlocked.issues.some((i) => i.code === "REPLACEMENT_REQUIRED" && i.key === "signedProof"));

    // AF-028: Replace only signedProof, precheck, confirm, and submit -> 2 distinct receipts on same caseId
    await repo.putAttachment(
      aliceWeb,
      caseId,
      {
        version: 7,
        key: "signedProof",
        upload: makeUpload("at_sp_clear", "signedProof", "proof_clear.pdf", {
          documentNo: "ZL-2846",
          allPartiesSigned: true,
          evidenceKind: "signedPage",
        }),
      },
      "idem_replace_sp_12345678",
    );
    const pcPass = await repo.precheckCase(aliceAgent, caseId, { version: 8 }, "idem_pc_pass2_1234567890");
    assert.equal(pcPass.passed, true);
    const conf2 = await repo.requestConfirmation(
      aliceAgent,
      caseId,
      { version: 8, precheckId: pcPass.precheckId },
      "idem_cf2_123456789012345",
    );
    const conf2Id = conf2.confirmationUrl.split("/").pop()!;
    const resubmitted = await repo.approveConfirmation(
      aliceWeb,
      conf2Id,
      { version: 9, approved: true },
      "idem_approve2_1234567890",
    );
    assert.equal(resubmitted.caseId, caseId);
    assert.equal(resubmitted.status, "SUBMITTED");
    assert.equal(resubmitted.receipts.length, 2);
    assert.notEqual(resubmitted.receipts[0].receiptId, resubmitted.receipts[1].receiptId);

    // Reviewer accepts -> ACCEPTED
    const accepted = await repo.acceptCase(r1, caseId, { version: 10 }, "idem_accept_123456789012");
    assert.equal(accepted.status, "ACCEPTED");
    db.close();
  });

  it("AF-030: withdrawal invalidates stale reviewer actions while preserving receipts", async () => {
    const { db, repo, ctx, createReadyCaseToAwaiting } = setupEnv();
    const alice = ctx("u_alice", "WEB");
    const r1 = ctx("r_1", "WEB");

    const { caseId, confirmationId } = await createReadyCaseToAwaiting(alice);
    const sub = await repo.approveConfirmation(
      alice,
      confirmationId,
      { version: 5, approved: true },
      "idem_sub_w_1234567890123",
    );
    assert.equal(sub.receipts.length, 1);

    const withdrawn = await repo.withdrawCase(alice, caseId, { version: 6 }, "idem_withdraw_1234567890");
    assert.equal(withdrawn.status, "WITHDRAWN");
    assert.equal(withdrawn.receipts.length, 1);

    // Stale reviewer action on old version fails; inbox is now empty
    await assert.rejects(
      () => repo.acceptCase(r1, caseId, { version: 6 }, "idem_stale_accept_123456"),
      (e: unknown) => e instanceof RepositoryError && e.status === 403,
    );
    assert.equal((await repo.listReviewerInbox(r1)).length, 0);
    db.close();
  });

  it("AF-038: editing during AWAITING_CONFIRMATION invalidates old confirmation and old precheck", async () => {
    const { db, repo, ctx, createReadyCaseToAwaiting } = setupEnv();
    const alice = ctx("u_alice", "WEB");

    const { caseId, precheckId, confirmationId } = await createReadyCaseToAwaiting(alice);
    // Edit address while AWAITING_CONFIRMATION -> reverts to DRAFT (version 6) & invalidates confirmation
    const edited = await repo.patchCase(
      alice,
      caseId,
      { version: 5, fields: { address: "青屿市松月路20号501室" } },
      "idem_edit_await_12345678",
    );
    assert.equal(edited.status, "DRAFT");
    assert.equal(edited.version, 6);

    // Approving old confirmation -> 409 CONFIRMATION_INVALIDATED
    await assert.rejects(
      () =>
        repo.approveConfirmation(
          alice,
          confirmationId,
          { version: 5, approved: true },
          "idem_old_conf_1234567890",
        ),
      (e: unknown) => e instanceof RepositoryError && e.status === 409 && e.code === "CONFIRMATION_INVALIDATED",
    );

    // Reusing old precheckId -> 409 PRECHECK_REQUIRED
    await assert.rejects(
      () =>
        repo.requestConfirmation(
          alice,
          caseId,
          { version: 6, precheckId },
          "idem_old_pc_123456789012",
        ),
      (e: unknown) => e instanceof RepositoryError && e.status === 409 && e.code === "PRECHECK_REQUIRED",
    );

    // Re-precheck and confirm submits updated address
    const pcNew = await repo.precheckCase(alice, caseId, { version: 6 }, "idem_pc_new_123456789012");
    assert.equal(pcNew.passed, true);
    const cfNew = await repo.requestConfirmation(
      alice,
      caseId,
      { version: 6, precheckId: pcNew.precheckId },
      "idem_cf_new_123456789012",
    );
    const cfNewId = cfNew.confirmationUrl.split("/").pop()!;
    const sub = await repo.approveConfirmation(
      alice,
      cfNewId,
      { version: 7, approved: true },
      "idem_sub_new_12345678901",
    );
    assert.equal(sub.fields.address, "青屿市松月路20号501室");
    assert.equal(sub.receipts.length, 1);
    db.close();
  });

  it("AF-045: atomic submission — zero-row update, receipt fault, outbox fault, and two-key race", async () => {
    const { db, repo, ctx, createReadyCaseToAwaiting } = setupEnv();
    const alice = ctx("u_alice", "WEB");
    const { caseId, confirmationId } = await createReadyCaseToAwaiting(alice);

    // 1. Fault on INSERT INTO submissions -> entire batch rolls back (confirmation stays OPEN, case stays v5)
    db.faultHook = (sql) => {
      if (sql.includes("INSERT INTO submissions")) {
        throw new Error("SIMULATED_RECEIPT_WRITE_FAILURE");
      }
    };
    await assert.rejects(
      () =>
        repo.approveConfirmation(
          alice,
          confirmationId,
          { version: 5, approved: true },
          "idem_fault_rcpt_12345678",
        ),
      /SIMULATED_RECEIPT_WRITE_FAILURE/,
    );
    db.faultHook = null;
    assert.equal((db.raw.prepare("SELECT state FROM confirmations WHERE confirmation_id=?").get(confirmationId) as { state: string }).state, "OPEN");
    assert.equal((db.raw.prepare("SELECT COUNT(*) AS c FROM submissions").get() as { c: number }).c, 0);
    assert.equal((db.raw.prepare("SELECT COUNT(*) AS c FROM outbox").get() as { c: number }).c, 0);

    // 2. Fault on INSERT INTO outbox -> entire batch rolls back (no receipt, no assignment, case stays v5)
    db.faultHook = (sql) => {
      if (sql.includes("INSERT INTO outbox")) {
        throw new Error("SIMULATED_OUTBOX_WRITE_FAILURE");
      }
    };
    await assert.rejects(
      () =>
        repo.approveConfirmation(
          alice,
          confirmationId,
          { version: 5, approved: true },
          "idem_fault_outbox_123456",
        ),
      /SIMULATED_OUTBOX_WRITE_FAILURE/,
    );
    db.faultHook = null;
    assert.equal((db.raw.prepare("SELECT COUNT(*) AS c FROM submissions").get() as { c: number }).c, 0);
    assert.equal((db.raw.prepare("SELECT COUNT(*) AS c FROM case_assignments").get() as { c: number }).c, 0);
    assert.equal((db.raw.prepare("SELECT status FROM cases WHERE case_id=?").get(caseId) as { status: string }).status, "AWAITING_CONFIRMATION");

    // 3. Two different Idempotency-Keys competing to approve the same confirmation -> exactly 1 wins
    const outcomes = await Promise.allSettled([
      repo.approveConfirmation(
        alice,
        confirmationId,
        { version: 5, approved: true },
        "idem_race_key_A_12345678",
      ),
      repo.approveConfirmation(
        alice,
        confirmationId,
        { version: 5, approved: true },
        "idem_race_key_B_12345678",
      ),
    ]);
    const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
    const rejected = outcomes.filter((o) => o.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal((db.raw.prepare("SELECT COUNT(*) AS c FROM submissions").get() as { c: number }).c, 1);
    assert.equal(
      (db.raw.prepare("SELECT COUNT(*) AS c FROM outbox WHERE audience='REVIEWER'").get() as { c: number }).c,
      1,
    );
    db.close();
  });

  it("Outbox lease race safety: stale producer QUEUED cannot overwrite active SENDING", async () => {
    const { db, repo, ctx, createReadyCaseToAwaiting } = setupEnv();
    const alice = ctx("u_alice", "WEB");
    const { confirmationId } = await createReadyCaseToAwaiting(alice);
    await repo.approveConfirmation(
      alice,
      confirmationId,
      { version: 5, approved: true },
      "idem_outbox_test_1234567",
    );

    const leased = await repo.leaseDueOutboxEvents("producer_1", 60, 10);
    assert.equal(leased.length, 2);
    const ev = leased[0];

    assert.equal(await repo.startOutboxSending(ev.tenantId, ev.eventId, "sender_1", 60), true);
    // Stale producer tries to mark QUEUED -> must return false
    assert.equal(await repo.markOutboxQueued(ev.tenantId, ev.eventId, "producer_1"), false);
    assert.equal(await repo.markOutboxSent(ev.tenantId, ev.eventId, "sender_1"), true);
    db.close();
  });

  it("AF-038 (correction branch): replacing signedProof during AWAITING_CONFIRMATION reverts to NEEDS_INFO", async () => {
    const { db, repo, ctx, makeUpload, createReadyCaseToAwaiting } = setupEnv();
    const aliceWeb = ctx("u_alice", "WEB");
    const r1 = ctx("r_1", "WEB");

    const { caseId, confirmationId } = await createReadyCaseToAwaiting(aliceWeb);
    await repo.approveConfirmation(
      aliceWeb,
      confirmationId,
      { version: 5, approved: true },
      "idem_c38_sub1_1234567890",
    );
    await repo.requestCorrection(
      r1,
      caseId,
      { version: 6, keys: ["signedProof"], reason: "Need clearer proof" },
      "idem_c38_corr_1234567890",
    );
    await repo.putAttachment(
      aliceWeb,
      caseId,
      {
        version: 7,
        key: "signedProof",
        upload: makeUpload("at_c38_1", "signedProof", "p1.pdf", {
          documentNo: "ZL-2846",
          allPartiesSigned: true,
          evidenceKind: "signedPage",
        }),
      },
      "idem_c38_att1_1234567890",
    );
    const pc1 = await repo.precheckCase(aliceWeb, caseId, { version: 8 }, "idem_c38_pc1_12345678901");
    assert.equal(pc1.passed, true);
    const cf1 = await repo.requestConfirmation(
      aliceWeb,
      caseId,
      { version: 8, precheckId: pc1.precheckId },
      "idem_c38_cf1_12345678901",
    );
    const cf1Id = cf1.confirmationUrl.split("/").pop()!;

    // Replace signedProof while AWAITING_CONFIRMATION -> reverts to NEEDS_INFO (version 10)
    const replaced = await repo.putAttachment(
      aliceWeb,
      caseId,
      {
        version: 9,
        key: "signedProof",
        upload: makeUpload("at_c38_2", "signedProof", "p2.pdf", {
          documentNo: "ZL-2846",
          allPartiesSigned: true,
          evidenceKind: "signedPage",
        }),
      },
      "idem_c38_att2_1234567890",
    );
    assert.equal(replaced.status, "NEEDS_INFO");
    assert.equal(replaced.version, 10);

    await assert.rejects(
      () =>
        repo.approveConfirmation(
          aliceWeb,
          cf1Id,
          { version: 9, approved: true },
          "idem_c38_old_cf_12345678",
        ),
      (e: unknown) => e instanceof RepositoryError && e.status === 409 && e.code === "CONFIRMATION_INVALIDATED",
    );
    db.close();
  });

  it("AF-045 (zero-row conditional update): mid-flight version bump rolls back entire batch with zero snapshots", async () => {
    const { db, repo, ctx, createReadyCaseToAwaiting } = setupEnv();
    const aliceWeb = ctx("u_alice", "WEB");
    const { caseId, confirmationId } = await createReadyCaseToAwaiting(aliceWeb);

    // Simulate a concurrent write bumping cases.version right before the batch runs
    let bumped = false;
    db.faultHook = (sql) => {
      if (!bumped && sql.includes("UPDATE confirmations")) {
        bumped = true;
        db.raw
          .prepare("UPDATE cases SET version = version + 1, last_command_id = 'cmd_racer' WHERE case_id = ?")
          .run(caseId);
      }
    };

    await assert.rejects(
      () =>
        repo.approveConfirmation(
          aliceWeb,
          confirmationId,
          { version: 5, approved: true },
          "idem_zero_row_1234567890",
        ),
      (e: unknown) => e instanceof RepositoryError && e.status === 409 && e.code === "CONFIRMATION_INVALIDATED",
    );
    db.faultHook = null;

    assert.equal((db.raw.prepare("SELECT COUNT(*) AS c FROM submissions").get() as { c: number }).c, 0);
    assert.equal((db.raw.prepare("SELECT COUNT(*) AS c FROM outbox").get() as { c: number }).c, 0);
    assert.equal(
      (db.raw.prepare("SELECT state FROM confirmations WHERE confirmation_id=?").get(confirmationId) as { state: string }).state,
      "OPEN",
    );
    db.close();
  });

  it("Agent webOnly & manualReviewReason enforcement + Cron expiry + Specialist escalation", async () => {
    const { db, repo, ctx, makeUpload, createReadyCaseToAwaiting, advanceTime } = setupEnv();
    const aliceWeb = ctx("u_alice", "WEB");
    const aliceAgent = ctx("u_alice", "MCP");
    const r1 = ctx("r_1", "WEB");
    const sp1 = ctx("sp_1", "WEB");

    // Create case and test webOnly field isolation
    const c = await repo.createCase(aliceWeb, "relocation", { formVersion: 3 }, "idem_wo_create_123456789");
    await repo.patchCase(
      aliceWeb,
      c.caseId,
      { version: 1, fields: { renterName: "林夏", bankNote: "sensitive-web-only" } },
      "idem_wo_patch_1234567890",
    );
    // Agent cannot see bankNote or manualReviewReason
    const agentView = await repo.getCase(aliceAgent, c.caseId);
    assert.equal(agentView.fields.bankNote, undefined);
    assert.equal("manualReviewReason" in agentView, false);
    // Agent cannot write bankNote or manualReviewReason
    await assert.rejects(
      () =>
        repo.patchCase(
          aliceAgent,
          c.caseId,
          { version: 2, fields: { bankNote: "hack" } },
          "idem_wo_agent_1234567890",
        ),
      (e: unknown) => e instanceof RepositoryError && e.status === 403 && e.code === "FIELD_NOT_ALLOWED",
    );
    await assert.rejects(
      () =>
        repo.patchCase(
          aliceAgent,
          c.caseId,
          { version: 2, manualReviewReason: "alternativeUnavailable" },
          "idem_mr_agent_1234567890",
        ),
      (e: unknown) => e instanceof RepositoryError && e.status === 403 && e.code === "FIELD_NOT_ALLOWED",
    );

    // Cron expiry test
    const { caseId: expCaseId } = await createReadyCaseToAwaiting(aliceWeb);
    advanceTime(605);
    const expired = await repo.expireOverdueConfirmations(10);
    assert.equal(expired, 1);
    assert.equal((await repo.getCase(aliceWeb, expCaseId)).status, "DRAFT");

    // Specialist escalation flow: submit -> reviewer requests signedProof -> applicant removes/omits signedProof?
    // Test manualReviewReason on initial DRAFT without signedProof, then correction escalation:
    const esc = await repo.createCase(aliceWeb, "relocation", { formVersion: 3 }, "idem_esc_create_12345678");
    await repo.patchCase(
      aliceWeb,
      esc.caseId,
      {
        version: 1,
        fields: {
          renterName: "林夏",
          address: "青屿市松月路18号302室",
          leaseNo: "ZL-2846",
          leaseStart: "2026-06-01",
          leaseEnd: "2027-05-31",
        },
        manualReviewReason: "alternativeUnavailable",
      },
      "idem_esc_patch_123456789",
    );
    await repo.putAttachment(
      aliceWeb,
      esc.caseId,
      {
        version: 2,
        key: "leasePages",
        upload: makeUpload("at_esc_lp", "leasePages", "lease.pdf", { documentNo: "ZL-2846" }),
      },
      "idem_esc_lp_123456789012",
    );
    const pcEsc1 = await repo.precheckCase(aliceWeb, esc.caseId, { version: 3 }, "idem_esc_pc1_12345678901");
    assert.equal(pcEsc1.passed, true);
    assert.ok(pcEsc1.issues.some((i) => i.code === "MANUAL_REVIEW_REQUESTED" && i.severity === "WARNING"));
    const cfEsc1 = await repo.requestConfirmation(
      aliceWeb,
      esc.caseId,
      { version: 3, precheckId: pcEsc1.precheckId },
      "idem_esc_cf1_12345678901",
    );
    await repo.approveConfirmation(
      aliceWeb,
      cfEsc1.confirmationUrl.split("/").pop()!,
      { version: 4, approved: true },
      "idem_esc_app1_1234567890",
    );

    // Reviewer asks for signedProof (clears manualReviewReason)
    await repo.requestCorrection(
      r1,
      esc.caseId,
      { version: 5, keys: ["signedProof"], reason: "Please provide signed proof" },
      "idem_esc_corr_1234567890",
    );
    // Applicant again requests manualReviewReason=alternativeUnavailable
    await repo.patchCase(
      aliceWeb,
      esc.caseId,
      { version: 6, manualReviewReason: "alternativeUnavailable" },
      "idem_esc_mr2_12345678901",
    );
    // Note: in this scenario signedProof was null in source_version and is still null,
    // so we clear originals_json check only if specialist exception is allowed or we test with a custom evaluator.
    // Let's verify specialist resolution directly after escalation by uploading a blurry proof? No, manual review is for missing signedProof.
    // Let's verify our default precheck behavior: when manualReviewReason is set and signedProof is missing,
    // wait: in reference/flow.py line 133:
    //   issues = {key: "REPLACEMENT_REQUIRED" for ...}; if self._manual and "signedProof" not in fields: issues["signedProof"] = "MANUAL_REVIEW_REQUESTED"
    // That overrides REPLACEMENT_REQUIRED with WARNING MANUAL_REVIEW_REQUESTED! Let's assert that works!
    const pcEsc2 = await repo.precheckCase(aliceWeb, esc.caseId, { version: 7 }, "idem_esc_pc2_12345678901");
    assert.equal(pcEsc2.passed, true);
    const cfEsc2 = await repo.requestConfirmation(
      aliceWeb,
      esc.caseId,
      { version: 7, precheckId: pcEsc2.precheckId },
      "idem_esc_cf2_12345678901",
    );
    await repo.approveConfirmation(
      aliceWeb,
      cfEsc2.confirmationUrl.split("/").pop()!,
      { version: 8, approved: true },
      "idem_esc_app2_1234567890",
    );

    // Now r_1 loses access and sp_1 sees the escalated case!
    assert.equal((await repo.listReviewerInbox(r1)).length, 0);
    assert.equal((await repo.listReviewerInbox(sp1)).length, 1);

    // Specialist resolves escalation, then accepts
    await repo.resolveEscalatedCorrection(
      sp1,
      esc.caseId,
      { version: 9, resolutionNote: "Verified lease authenticity via HR records." },
      "idem_esc_res_12345678901",
    );
    const acc = await repo.acceptCase(sp1, esc.caseId, { version: 10 }, "idem_esc_acc_12345678901");
    assert.equal(acc.status, "ACCEPTED");
    db.close();
  });
});
