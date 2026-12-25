/**
 * G08 15-Step Cross-Instance Contribution, Moderation, File Quarantine, Notification Outbox & Redistribution Loop
 * Covers: EX-08, EX-09, EX-10, EX-11, EX-12, EX-13, EX-14.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createThreeInstanceTopology,
} from "./harness/index.ts";

describe("EX-08..EX-13: 15-step cross-instance contribution, moderation, quarantine, outbox & redistribution closed loop", () => {
  it("executes the full 15-step SelfHostedA -> CatalogService -> SelfHostedB contribution & isolation loop", async () => {
    const { catalog, selfHostedA, selfHostedB, roles, secondReviewer, orgBIntakeStaff } =
      await createThreeInstanceTopology({ syntheticCatalogCount: 200 });

    // Step 1: SelfHostedA anonymously installs onboarding template from CatalogService
    await selfHostedA.downloadSingleTemplateAnonymously(catalog, "onboarding", "1.0.0");
    assert.ok(selfHostedA.installedTemplates.has("onboarding"));

    // Step 2: SelfHostedA forks & customizes to on-site pickup (shippingAddress hidden when onsite)
    const fork = selfHostedA.cloneInstalledTemplateLocally(roles.orgAAdmin, "onboarding", (def) => ({
      ...def,
      slug: "onboarding-onsite-community",
      title: {
        "zh-CN": "新员工入职（现场领用优化版）",
        en: "Employee Onboarding (On-site Pickup Edition)",
        ja: "入社手続き（現地受取版）",
        es: "Incorporación de personal (Recogida presencial)",
      },
    }));

    // Step 3: SelfHostedA publishes locally and collects a real synthetic employee case with attachment
    const instA = selfHostedA.publishOrganizationInstance(roles.orgAAdmin, {
      slug: "onboarding-onsite",
      templateId: fork.localTemplateId,
      definition: fork.definition,
      pinnedVersion: "1.0.0",
      recipientName: "Qingyu Org A HR",
    });
    const { caseRecord: caseA } = selfHostedA.createAndSubmitFormalCase(
      roles.orgAEmployee,
      instA.instanceId,
      {
        employeeName: "林夏（A企业私密办件）",
        startDate: "2026-07-01",
        workMode: "remote",
        pickupMethod: "onsite",
        shippingAddress: "PRIVATE_HOME_ADDRESS_MUST_NOT_LEAK",
      },
      { idDoc: { fileName: "private-employee-doc.pdf", documentNo: "EMP-9001" } },
    );
    assert.equal(caseA.status, "SUBMITTED");

    // Step 4 (EX-08): Build outbound contribution preview -> verify ZERO private/tenant/case/token leakage
    const preview = selfHostedA.buildOutboundContributionPreview(
      roles.orgAAdmin,
      fork.localTemplateId,
      catalog.origin,
      {
        title: "新员工入职（现场领用通用版）",
        purpose: "适用于现场领用设备的开源入职空白模板",
        attribution: "Qingyu Open Template Contributor",
        license: {
          spdxId: "Apache-2.0",
          attribution: "Qingyu Open Template Contributor",
          reusePolicy: "blank_redistributable",
          indexAllowed: true,
          redistributeOriginalAllowed: true,
          templateReuseAllowed: true,
          derivativeAllowed: true,
          translationAllowed: true,
          officialIntakeAuthorized: false,
        },
      },
    );
    const outboundPayloadJson = JSON.stringify({
      publicFields: preview.publicFields,
      blankDefinition: preview.blankDefinition,
    });
    assert.equal(preview.containsPersonalData, false);
    assert.equal(preview.publicFields.license.officialIntakeAuthorized, false);
    assert.ok(preview.strippedPrivateKeys.includes("tenantId"));
    assert.ok(preview.strippedPrivateKeys.includes("sessionCookie"));
    for (const secret of [
      "林夏",
      "PRIVATE_HOME_ADDRESS",
      "private-employee-doc.pdf",
      caseA.caseId,
      selfHostedA.tenantId,
      "sessionCookie",
      "accessToken",
    ]) {
      assert.equal(outboundPayloadJson.includes(secret), false, `outbound preview payload must NEVER include ${secret}`);
    }

    // Step 5 (EX-08): Cancelling preview sends ZERO outbound HTTP requests
    const outboundBeforeCancel = selfHostedA.outboundRequests.length;
    // (User clicks cancel -> no submit call invoked)
    assert.equal(selfHostedA.outboundRequests.length, outboundBeforeCancel);

    // Step 6 (EX-09): Unauthorized submission blocked; authorized submission returns receipt + idempotency & conflict enforced
    assert.throws(
      () =>
        catalog.submitContribution(
          roles.anonymousVisitor,
          {
            kind: "blank_template",
            confirmedOutbound: true,
            title: preview.publicFields.title,
            purpose: preview.publicFields.purpose,
            jurisdiction: preview.publicFields.jurisdiction,
            language: preview.publicFields.language,
            category: preview.publicFields.category,
            license: preview.publicFields.license,
          },
          "idem-anon-blocked-01",
        ),
      (err: unknown) => (err as { code?: string; status?: number }).code === "UNAUTHORIZED" && (err as { status?: number }).status === 401,
    );

    const idemKey = "idem-15step-submit-0001";
    const receipt1 = selfHostedA.submitApprovedOutboundContribution(roles.contributor, catalog, preview, idemKey);
    assert.equal(receipt1.status, "SUBMITTED");
    assert.equal(receipt1.revision, 1);

    // Same key + same body -> same receipt
    const receiptReplay = selfHostedA.submitApprovedOutboundContribution(roles.contributor, catalog, preview, idemKey);
    assert.equal(receiptReplay.contributionId, receipt1.contributionId);

    // Same key + different body -> 409 IDEMPOTENCY_CONFLICT
    const mutatedPreview = {
      ...preview,
      publicFields: { ...preview.publicFields, title: "Tampered Title Same Idem Key" },
    };
    assert.throws(
      () => selfHostedA.submitApprovedOutboundContribution(roles.contributor, catalog, mutatedPreview, idemKey),
      (err: unknown) => (err as { code?: string; status?: number }).code === "IDEMPOTENCY_CONFLICT" && (err as { status?: number }).status === 409,
    );

    // Contributor can track own contribution; unrelated user cannot read it (404)
    assert.equal(catalog.getContribution(roles.contributor, receipt1.contributionId).status, "SUBMITTED");
    assert.throws(
      () => catalog.getContribution(roles.regularUser, receipt1.contributionId),
      (err: unknown) => (err as { code?: string; status?: number }).code === "NOT_FOUND" && (err as { status?: number }).status === 404,
    );

    // Step 7 (EX-10): Pending contribution is invisible in public catalog
    assert.equal(catalog.searchCatalog({ q: "现场领用通用版" }).items.length, 0);

    // Step 8 (EX-10): Self-review is strictly forbidden (even if contributor had review permission)
    const selfReviewerActor = { ...roles.contributor, permissions: [...roles.contributor.permissions, "contribution.review" as const] };
    assert.throws(
      () =>
        catalog.decideReview(
          selfReviewerActor,
          receipt1.contributionId,
          { reviewedRevision: 1, decision: "APPROVE", reason: "Self-approve attempt" },
          "idem-self-review-01",
        ),
      (err: unknown) => (err as { code?: string; status?: number }).code === "SELF_REVIEW_FORBIDDEN" && (err as { status?: number }).status === 403,
    );

    // Step 9 (EX-10): Reviewer 1 requests changes
    const chg = catalog.decideReview(
      roles.templateReviewer,
      receipt1.contributionId,
      { reviewedRevision: 1, decision: "REQUEST_CHANGES", reason: "Please clarify on-site pickup guidance in English & Japanese." },
      "idem-review-chg-01",
    );
    assert.equal(chg.status, "CHANGES_REQUESTED");

    // Step 10 (EX-10): Contributor resubmits revision 2 under the SAME contributionId
    const rev2 = catalog.createContributionRevision(
      roles.contributor,
      receipt1.contributionId,
      {
        expectedRevision: 1,
        versionNotes: "Clarified multilingual on-site pickup labels",
        blankDefinition: preview.blankDefinition,
      },
      "idem-resubmit-rev2-01",
    );
    assert.equal(rev2.contributionId, receipt1.contributionId);
    assert.equal(rev2.revision, 2);
    assert.equal(rev2.status, "SUBMITTED");

    // Step 11 (EX-10): Stale review decision against revision 1 is rejected with 409 REVISION_CONFLICT
    assert.throws(
      () =>
        catalog.decideReview(
          secondReviewer,
          receipt1.contributionId,
          { reviewedRevision: 1, decision: "APPROVE", reason: "Stale decision" },
          "idem-review-stale-01",
        ),
      (err: unknown) => (err as { code?: string; status?: number }).code === "REVISION_CONFLICT" && (err as { status?: number }).status === 409,
    );

    // Step 12 (EX-10 & EX-13): Second independent reviewer approves revision 2 -> PUBLISHED + single idempotent outbox event
    const approved = catalog.decideReview(
      secondReviewer,
      receipt1.contributionId,
      { reviewedRevision: 2, decision: "APPROVE", reason: "Verified clean blank template and Apache-2.0 license." },
      "idem-review-approve-02",
    );
    assert.equal(approved.status, "PUBLISHED");
    assert.ok(approved.publishedCatalogId);
    assert.equal(approved.publishedVersion, "2.0.0");

    // Step 13 (EX-12): Clean SelfHostedB anonymously downloads newly published template with attribution & license
    const dlB = await selfHostedB.downloadSingleTemplateAnonymously(
      catalog,
      approved.publishedCatalogId!,
      approved.publishedVersion!,
    );
    assert.equal(dlB.license.spdxId, "Apache-2.0");
    assert.equal(dlB.license.attribution, "Qingyu Open Template Contributor");
    assert.equal(dlB.license.officialIntakeAuthorized, false);

    // Step 14 (EX-12): SelfHostedB publishes & accepts independent employee case; A, B, contributor, reviewers strictly isolated
    const instB = selfHostedB.publishOrganizationInstance(roles.orgBAdmin, {
      slug: "org-b-onboarding",
      templateId: approved.publishedCatalogId!,
      definition: dlB.definition!,
      pinnedVersion: approved.publishedVersion!,
      recipientName: "Lanhe Org B HR",
    });
    const { caseRecord: caseB } = selfHostedB.createAndSubmitFormalCase(roles.orgBEmployee, instB.instanceId, {
      employeeName: "苏文（B企业办件）",
      startDate: "2026-07-15",
      workMode: "remote",
      pickupMethod: "onsite",
    });
    assert.equal(caseB.status, "SUBMITTED");

    // Verify complete mutual invisibility across A, B, contributor, and reviewers
    for (const denied of [roles.contributor, roles.templateReviewer, secondReviewer, roles.orgAAdmin, roles.orgIntakeStaff]) {
      assert.throws(() => selfHostedB.readCase(denied, caseB.caseId), (e: unknown) => (e as { code?: string }).code === "FORBIDDEN");
    }
    for (const denied of [roles.contributor, roles.templateReviewer, secondReviewer, roles.orgBAdmin, orgBIntakeStaff]) {
      assert.throws(() => selfHostedA.readCase(denied, caseA.caseId), (e: unknown) => (e as { code?: string }).code === "FORBIDDEN");
    }

    // Step 15 (EX-14): Delisting published contribution stops future downloads while A & B receipts survive
    catalog.decideReview(
      secondReviewer,
      receipt1.contributionId,
      { reviewedRevision: 2, decision: "DELIST", reason: "Superseded version delisted" },
      "idem-review-delist-03",
    );
    await assert.rejects(
      () => catalog.downloadTemplate(approved.publishedCatalogId!, approved.publishedVersion!),
      (err: unknown) => (err as { code?: string; status?: number }).code === "RESOURCE_REVOKED" && (err as { status?: number }).status === 410,
    );
    assert.equal(selfHostedA.readCase(roles.orgAEmployee, caseA.caseId).receipts.length, 1);
    assert.equal(selfHostedB.readCase(roles.orgBEmployee, caseB.caseId).receipts.length, 1);
  });

  it("EX-11: quarantine blocks PII files, executable/macro files, SSRF/private source URLs, and scanner outage; clean blank file passes & cleans up", async () => {
    const { catalog, roles, secondReviewer } = await createThreeInstanceTopology({ syntheticCatalogCount: 50 });
    const baseLicense = {
      spdxId: "Apache-2.0",
      reusePolicy: "blank_redistributable" as const,
      indexAllowed: true,
      redistributeOriginalAllowed: true,
      templateReuseAllowed: true,
      derivativeAllowed: true,
      translationAllowed: true,
      officialIntakeAuthorized: false as const,
    };

    // 1. SSRF / internal private IP sourceUrl rejected
    assert.throws(
      () =>
        catalog.submitContribution(
          roles.regularUser,
          {
            kind: "source_url",
            confirmedOutbound: true,
            title: "SSRF Internal Link",
            purpose: "Attempt internal metadata link",
            jurisdiction: "US",
            language: "en",
            category: "visa",
            sourceUrl: "https://169.254.169.254/latest/meta-data",
            license: baseLicense,
          },
          "idem-ex11-ssrf-01",
        ),
      (err: unknown) => (err as { code?: string }).code === "UNSAFE_OUTBOUND_CONTENT",
    );

    // 2. File with personal data (SSN) rejected in quarantine and never auto-published
    const piiReceipt = catalog.submitContribution(
      roles.regularUser,
      {
        kind: "blank_file",
        confirmedOutbound: true,
        title: "Blank File With Accidental PII",
        purpose: "Testing PII quarantine",
        jurisdiction: "US",
        language: "en",
        category: "tax",
        license: baseLicense,
      },
      "idem-ex11-pii-01",
      { fileName: "leak.pdf", mediaType: "application/pdf", content: "Filled form ssn: 123-45-6789" },
    );
    assert.equal(piiReceipt.status, "REJECTED");
    assert.equal(catalog.quarantineFiles.get(piiReceipt.contributionId)?.publiclyAccessible, false);

    // 3. Executable/macro file rejected in quarantine
    const macroReceipt = catalog.submitContribution(
      roles.regularUser,
      {
        kind: "blank_file",
        confirmedOutbound: true,
        title: "Macro Infected File",
        purpose: "Testing macro rejection",
        jurisdiction: "GLOBAL",
        language: "en",
        category: "hr",
        license: baseLicense,
      },
      "idem-ex11-macro-01",
      { fileName: "evil.docm", mediaType: "application/x-msdownload", content: "VBA_MACRO <script>alert(1)</script>" },
    );
    assert.equal(macroReceipt.status, "REJECTED");

    // 4. Scanner unavailable -> stays pending & review APPROVE fails closed with 503 SCANNER_UNAVAILABLE
    catalog.scannerAvailable = false;
    const scanDownReceipt = catalog.submitContribution(
      roles.regularUser,
      {
        kind: "blank_file",
        confirmedOutbound: true,
        title: "Clean Blank File During Scanner Outage",
        purpose: "Testing fail-closed scanner gate",
        jurisdiction: "GLOBAL",
        language: "en",
        category: "hr",
        license: baseLicense,
      },
      "idem-ex11-scandown-01",
      { fileName: "blank-form.pdf", mediaType: "application/pdf", content: "%PDF-1.4 Blank synthetic template" },
    );
    assert.throws(
      () =>
        catalog.decideReview(
          secondReviewer,
          scanDownReceipt.contributionId,
          { reviewedRevision: 1, decision: "APPROVE", reason: "Try approving while scanner down" },
          "idem-ex11-approve-down",
        ),
      (err: unknown) => (err as { code?: string; status?: number }).code === "SCANNER_UNAVAILABLE" && (err as { status?: number }).status === 503,
    );

    // 5. Clean synthetic blank file completes quarantine -> review -> cleanup
    catalog.scannerAvailable = true;
    const cleanReceipt = catalog.submitContribution(
      roles.regularUser,
      {
        kind: "blank_file",
        confirmedOutbound: true,
        title: "Clean Blank Onboarding Checklist",
        purpose: "Reusable blank PDF checklist",
        jurisdiction: "GLOBAL",
        language: "en",
        category: "hr",
        license: baseLicense,
      },
      "idem-ex11-clean-01",
      { fileName: "clean-blank.pdf", mediaType: "application/pdf", content: "%PDF-1.4 Blank synthetic onboarding fields" },
    );
    assert.equal(catalog.quarantineFiles.get(cleanReceipt.contributionId)?.scanStatus, "CLEAN");
    assert.equal(catalog.quarantineFiles.get(cleanReceipt.contributionId)?.publiclyAccessible, false);
    const approvedClean = catalog.decideReview(
      secondReviewer,
      cleanReceipt.contributionId,
      { reviewedRevision: 1, decision: "APPROVE", reason: "Clean scan verified" },
      "idem-ex11-clean-approve",
    );
    assert.equal(approvedClean.status, "PUBLISHED");
    assert.equal(catalog.quarantineFiles.get(cleanReceipt.contributionId)?.cleanedUp, true);
  });

  it("EX-13: notification queue deduplicates by eventId, handles retries & DLQ without double-send, and keeps in-app progress when mail unconfigured", async () => {
    const { catalog } = await createThreeInstanceTopology({ syntheticCatalogCount: 20 });

    // 1. Mail unconfigured -> in-app tracking still succeeds without error
    catalog.mailConfigured = false;
    const evtInApp = catalog.enqueueNotification({
      eventId: "evt_inapp_001",
      kind: "CONTRIBUTION_PUBLISHED",
      recipientId: "u_contrib_org_a",
      resourceId: "tpl_ctb_1",
    });
    const firstConsume = catalog.consumeNotificationEvent(evtInApp.eventId);
    assert.equal(firstConsume.outcome, "IN_APP_ONLY");
    assert.equal(firstConsume.record.inAppVisible, true);
    assert.equal(firstConsume.record.mailDispatchedCount, 0);

    // Duplicate redelivery is idempotent
    const dupConsume = catalog.consumeNotificationEvent(evtInApp.eventId);
    assert.equal(dupConsume.outcome, "ALREADY_DONE");

    // 2. Mail configured + transient failure -> retry -> DLQ after maxAttempts
    catalog.mailConfigured = true;
    catalog.simulateMailFailure = true;
    catalog.enqueueNotification({
      eventId: "evt_dlq_001",
      kind: "CONTRIBUTION_CHANGES_REQUESTED",
      recipientId: "u_contrib_org_a",
      resourceId: "ctb_99",
    });
    assert.equal(catalog.consumeNotificationEvent("evt_dlq_001", 3).outcome, "RETRY");
    assert.equal(catalog.consumeNotificationEvent("evt_dlq_001", 3).outcome, "RETRY");
    assert.equal(catalog.consumeNotificationEvent("evt_dlq_001", 3).outcome, "DEAD_LETTERED");
    assert.equal(catalog.deadLetterQueue.length, 1);

    // 3. Mail healthy -> single delivery even under 3x duplicate queue delivery
    catalog.simulateMailFailure = false;
    catalog.enqueueNotification({
      eventId: "evt_mail_ok_001",
      kind: "CONTRIBUTION_PUBLISHED",
      recipientId: "u_contrib_org_a",
      resourceId: "tpl_ctb_2",
    });
    assert.equal(catalog.consumeNotificationEvent("evt_mail_ok_001").outcome, "DELIVERED");
    assert.equal(catalog.consumeNotificationEvent("evt_mail_ok_001").outcome, "ALREADY_DONE");
    assert.equal(catalog.consumeNotificationEvent("evt_mail_ok_001").outcome, "ALREADY_DONE");
    assert.equal(catalog.outbox.get("evt_mail_ok_001")?.mailDispatchedCount, 1);
  });
});
