import { describe, expect, it } from "vitest";
import {
  ApplicantApiError,
  FixtureApplicantClient,
  extractSelectedFields,
  parsePastePayload,
} from "../index";
import { SUPPORTED_LOCALES } from "../../i18n";

describe("Applicant FixtureClient & Domain Flows (G04 P0 Acceptance)", () => {
  it("AF-004: 4 locales share identical case data and fr falls back to zh-CN", async () => {
    const client = new FixtureApplicantClient({ initialSignedIn: true, seedTraceDraft: true });
    const frRes = await client.getManifest("relocation", "fr");
    expect(frRes.contentLanguage).toBe("zh-CN");

    const baseCase = await client.getCase("c_017", "zh-CN");
    for (const lang of SUPPORTED_LOCALES) {
      const m = await client.getManifest("relocation", lang);
      const c = await client.getCase("c_017", lang);
      expect(m.contentLanguage).toBe(lang);
      expect(c.caseId).toBe(baseCase.caseId);
      expect(c.version).toBe(baseCase.version);
      expect(c.fields.renterName).toBe("林夏");
      expect(c.fields.leaseNo).toBe("ZL-2846");
      expect(c.fields.leaseStart).toBe("2026-06-01");
      expect(c.fields.leaseEnd).toBe("2027-05-31");
    }
  });

  it("AF-005: 4-language LEASE_NO_MISMATCH points to signedProof with exact numbers", async () => {
    const client = new FixtureApplicantClient({ initialSignedIn: true, seedTraceDraft: true });
    const c = await client.getCase("c_017", "zh-CN");
    await client.uploadAttachment(
      c.caseId,
      c.version,
      "signedProof",
      { name: "proof-ZL-1730.pdf", size: 2048, type: "application/pdf" },
      "up-wrong-1",
      "zh-CN"
    );

    for (const lang of SUPPORTED_LOCALES) {
      const pc = await client.precheckCase("c_017", lang);
      expect(pc.passed).toBe(false);
      const mismatch = pc.issues.find((i) => i.code === "LEASE_NO_MISMATCH");
      expect(mismatch).toBeDefined();
      expect(mismatch?.key).toBe("signedProof");
      expect(mismatch?.message).toContain("ZL-1730");
      expect(mismatch?.message).toContain("ZL-2846");
      expect(mismatch?.message).not.toContain("{");
    }
  });

  it("AF-006: pure-web manual flow completes end-to-end to ACCEPTED without any model", async () => {
    const client = new FixtureApplicantClient({ initialSignedIn: true, seedTraceDraft: false });
    const created = await client.createCase("relocation", 3, "create-pure-web", "zh-CN");
    let current = await client.patchCase(
      created.caseId,
      created.version,
      {
        fields: {
          renterName: "林夏",
          address: "青屿市松月路18号302室",
          leaseStart: "2026-06-01",
          leaseEnd: "2027-05-31",
          leaseNo: "ZL-2846",
        },
      },
      "zh-CN"
    );
    current = await client.uploadAttachment(
      current.caseId,
      current.version,
      "leasePages",
      { name: "lease-ZL-2846.pdf", size: 50000, type: "application/pdf" },
      "up-lease",
      "zh-CN"
    );
    current = await client.uploadAttachment(
      current.caseId,
      current.version,
      "signedProof",
      { name: "proof-ZL-2846.pdf", size: 40000, type: "application/pdf" },
      "up-proof",
      "zh-CN"
    );
    const pc = await client.precheckCase(current.caseId, "zh-CN");
    expect(pc.passed).toBe(true);

    const conf = await client.requestConfirmation(
      current.caseId,
      current.version,
      pc.precheckId,
      "req-conf-1",
      "zh-CN"
    );
    const submitted = await client.approveConfirmation(
      conf.confirmationId,
      conf.version,
      "approve-1",
      "zh-CN"
    );
    expect(submitted.status).toBe("SUBMITTED");
    expect(submitted.receipts).toHaveLength(1);

    const accepted = await client.simulateAccept(submitted.caseId, "zh-CN");
    expect(accepted.status).toBe("ACCEPTED");
    expect(accepted.caseId).toBe(created.caseId);
  });

  it("AF-007 & AF-008: universal paste generates editable draft only and rejects unknown/invalid/webOnly fields without overwriting valid values", async () => {
    const client = new FixtureApplicantClient({
      initialSignedIn: true,
      seedTraceDraft: true,
      extraWebOnlyField: true,
    });
    const { manifest } = await client.getManifest("relocation", "zh-CN");
    const draft = await client.getCase("c_017", "zh-CN");

    const raw = JSON.stringify({
      formVersion: 3,
      fields: {
        leaseStart: "2026-06-15",
        leaseEnd: "not-a-date",
        unknownKey: "hack",
        renterName: "不允许回填",
        bankAccountWebOnly: "6222-secret",
      },
    });

    const parsed = parsePastePayload(raw, manifest, draft);
    expect(parsed.valid).toBe(true);
    // leaseStart is overwrite -> NOT pre-selected per design-system.md
    expect(parsed.candidates).toHaveLength(1);
    expect(parsed.candidates[0]!.key).toBe("leaseStart");
    expect(parsed.candidates[0]!.isOverwrite).toBe(true);
    expect(parsed.candidates[0]!.selected).toBe(false);

    // Rejected items preserve original draft
    const reasons = new Map(parsed.rejected.map((r) => [r.key, r.reasonKey]));
    expect(reasons.get("leaseEnd")).toBe("paste.reasonInvalidDate");
    expect(reasons.get("unknownKey")).toBe("paste.reasonUnknown");
    expect(reasons.get("renterName")).toBe("paste.reasonNotAllowed");
    expect(reasons.get("bankAccountWebOnly")).toBe("paste.reasonWebOnly");

    // User manually selects leaseStart and applies -> remains DRAFT, 0 receipts
    parsed.candidates[0]!.selected = true;
    const updated = await client.patchCase(
      draft.caseId,
      draft.version,
      { fields: extractSelectedFields(parsed.candidates) },
      "zh-CN"
    );
    expect(updated.caseId).toBe("c_017");
    expect(updated.status).toBe("DRAFT");
    expect(updated.receipts).toHaveLength(0);
    expect(updated.fields.leaseStart).toBe("2026-06-15");
    expect(updated.fields.leaseEnd).toBe("2027-05-31");
  });

  it("AF-016: oversized attachment returns 413, keeps existing files, and single retry succeeds on same caseId", async () => {
    const client = new FixtureApplicantClient({ initialSignedIn: true, seedTraceDraft: true });
    const draft = await client.getCase("c_017", "zh-CN");

    await expect(
      client.uploadAttachment(
        draft.caseId,
        draft.version,
        "signedProof",
        { name: "huge-proof.pdf", size: 20 * 1024 * 1024, type: "application/pdf" },
        "up-huge",
        "zh-CN"
      )
    ).rejects.toMatchObject({ status: 413, code: "FILE_TOO_LARGE" });

    const afterFail = await client.getCase("c_017", "zh-CN");
    expect(afterFail.attachments).toHaveLength(1);
    expect(afterFail.attachments[0]!.key).toBe("leasePages");

    const afterRetry = await client.uploadAttachment(
      afterFail.caseId,
      afterFail.version,
      "signedProof",
      { name: "proof-ZL-2846.pdf", size: 102400, type: "application/pdf" },
      "up-ok",
      "zh-CN"
    );
    expect(afterRetry.caseId).toBe("c_017");
    expect(afterRetry.attachments).toHaveLength(2);
  });

  it("AF-017: missing signedProof keeps all fields/attachments, DRAFT status, and unchanged version across repeated prechecks", async () => {
    const client = new FixtureApplicantClient({ initialSignedIn: true, seedTraceDraft: true });
    const before = await client.getCase("c_017", "zh-CN");

    const pc1 = await client.precheckCase("c_017", "zh-CN");
    const pc2 = await client.precheckCase("c_017", "zh-CN");
    const after = await client.getCase("c_017", "zh-CN");

    expect(pc1.passed).toBe(false);
    expect(pc2.passed).toBe(false);
    expect(pc1.issues).toHaveLength(1);
    expect(pc1.issues[0]!.code).toBe("MISSING_PROOF");
    expect(pc1.issues[0]!.key).toBe("signedProof");
    expect(after.status).toBe("DRAFT");
    expect(after.version).toBe(before.version);
    expect(after.attachments).toHaveLength(1);
  });

  it("AF-021, AF-024, AF-026, AF-028: confirmation is read-only on GET/refresh, agent draft resumes on web, single-item correction preserves fields & adds 2nd receipt", async () => {
    const client = new FixtureApplicantClient({ initialSignedIn: true, seedTraceDraft: true });
    // AF-024: resume seeded agent draft c_017
    const resumed = await client.getCase("c_017", "zh-CN");
    expect(resumed.fields.leaseNo).toBe("ZL-2846");

    const withProof = await client.uploadAttachment(
      resumed.caseId,
      resumed.version,
      "signedProof",
      { name: "proof-ZL-2846-blurry.pdf", size: 50000, type: "application/pdf" },
      "up-r1",
      "zh-CN"
    );
    const pc1 = await client.precheckCase(withProof.caseId, "zh-CN");
    expect(pc1.passed).toBe(true);

    const conf1 = await client.requestConfirmation(
      withProof.caseId,
      withProof.version,
      pc1.precheckId,
      "cf-r1",
      "zh-CN"
    );
    // AF-021: GET confirmation twice -> still AWAITING_CONFIRMATION, 0 receipts
    const view1 = await client.getConfirmation(conf1.confirmationId, "zh-CN");
    const view2 = await client.getConfirmation(conf1.confirmationId, "zh-CN");
    expect(view1.caseData.status).toBe("AWAITING_CONFIRMATION");
    expect(view2.caseData.receipts).toHaveLength(0);

    // Human approves round 1
    const sub1 = await client.approveConfirmation(
      conf1.confirmationId,
      conf1.version,
      "app-r1",
      "zh-CN"
    );
    expect(sub1.status).toBe("SUBMITTED");
    expect(sub1.receipts).toHaveLength(1);

    // AF-026: reviewer requests correction ONLY on signedProof
    const needsInfo = await client.simulateRequestCorrection(
      sub1.caseId,
      ["signedProof"],
      "签署末页模糊，请补交清晰版。",
      "zh-CN"
    );
    expect(needsInfo.status).toBe("NEEDS_INFO");
    expect(needsInfo.correction?.keys).toEqual(["signedProof"]);

    // Attempting to edit non-requested field fails with FIELD_NOT_ALLOWED
    await expect(
      client.patchCase(
        needsInfo.caseId,
        needsInfo.version,
        { fields: { renterName: "改名" } },
        "zh-CN"
      )
    ).rejects.toBeInstanceOf(ApplicantApiError);

    // AF-028: replace only signedProof, precheck, confirm again -> 2 independent receipts on same caseId
    const replaced = await client.uploadAttachment(
      needsInfo.caseId,
      needsInfo.version,
      "signedProof",
      { name: "proof-ZL-2846-clear.pdf", size: 60000, type: "application/pdf" },
      "up-r2",
      "zh-CN"
    );
    const pc2 = await client.precheckCase(replaced.caseId, "zh-CN");
    expect(pc2.passed).toBe(true);

    const conf2 = await client.requestConfirmation(
      replaced.caseId,
      replaced.version,
      pc2.precheckId,
      "cf-r2",
      "zh-CN"
    );
    expect(conf2.isCorrection).toBe(true);

    const sub2 = await client.approveConfirmation(
      conf2.confirmationId,
      conf2.version,
      "app-r2",
      "zh-CN"
    );
    expect(sub2.caseId).toBe("c_017");
    expect(sub2.status).toBe("SUBMITTED");
    expect(sub2.receipts).toHaveLength(2);
    expect(sub2.receipts[0]!.receiptId).not.toBe(sub2.receipts[1]!.receiptId);
    expect(sub2.fields.renterName).toBe("林夏");
    expect(sub2.attachments.find((a) => a.key === "leasePages")?.fileName).toBe(
      "lease-ZL-2846-pages1-2.pdf"
    );
  });

  it("AF-033: old draft stays locked to v3 while new creation with old v3 returns 409 FORM_VERSION_CONFLICT", async () => {
    const client = new FixtureApplicantClient({
      initialSignedIn: true,
      seedTraceDraft: true,
      publishedFormVersion: 4,
    });
    const oldDraft = await client.getCase("c_017", "zh-CN");
    expect(oldDraft.formVersion).toBe(3);
    expect(oldDraft.manifest?.formVersion).toBe(3);

    await expect(
      client.createCase("relocation", 3, "create-old-v3", "zh-CN")
    ).rejects.toMatchObject({ status: 409, code: "FORM_VERSION_CONFLICT" });

    const newDraft = await client.createCase("relocation", 4, "create-v4", "zh-CN");
    expect(newDraft.formVersion).toBe(4);
  });

  it("AF-055: webOnly fields are excluded from assistant grant scope and revoke works cleanly", async () => {
    const client = new FixtureApplicantClient({
      initialSignedIn: true,
      seedTraceDraft: true,
      extraWebOnlyField: true,
    });
    const grants = await client.listGrants();
    expect(grants[0]!.allowedFields).not.toContain("bankAccountWebOnly");
    expect(grants[0]!.excludedWebOnly).toContain("bankAccountWebOnly");

    const afterRevoke = await client.revokeGrant(grants[0]!.grantId);
    expect(afterRevoke[0]!.revoked).toBe(true);
  });
});
