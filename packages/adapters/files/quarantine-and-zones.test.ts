import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryObjectStore, MemoryUploadMetadata } from "./memory.ts";
import { R2ObjectStore } from "./r2.ts";
import { UnavailableObjectStore } from "./unavailable.ts";
import { LocalHeuristicScanner, UnavailableScanner, withTimeout, EICAR } from "./scanner.ts";
import { uploadAttachment, parseAttachmentFieldKey } from "./upload.ts";
import { readAttachment, type FileAccessFacts } from "./access.ts";
import { describeAttachments } from "./sharing.ts";
import {
  STORAGE_ZONES,
  SimulationEphemeralStore,
  StorageZoneViolationError,
  ZoneEnforcedObjectStore,
  canActorAccessZone,
  classifyStorageZone,
  contributionQuarantineKey,
  formalCaseMaterialKey,
  opsBackupKey,
  publicPackageKey,
  publicTemplateAssetKey,
  simulationEphemeralKey,
  tempStagingKey,
} from "./storage-zones.ts";
import {
  MemoryContributionQuarantineStore,
  cleanupQuarantinedContributions,
  detectPiiFindings,
  ingestContributionFile,
  promoteQuarantinedContribution,
  type ContributionLicenseCheck,
} from "./contribution-quarantine.ts";
import { checkControlledSourceUrl, validateControlledHttpsUrl } from "./source-url-checker.ts";
import { pdfWithText, concat } from "./fixtures.test-helpers.ts";

/** 构建最小合法未压缩 ZIP（用于合成空白 .docx 与含宏/目录穿越 .docx 测试）。 */
function makeMinimalZip(files: { name: string; content: string | Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const cdChunks: Uint8Array[] = [];
  let offset = 0;

  const w16 = (arr: Uint8Array, pos: number, v: number) => {
    arr[pos] = v & 0xff;
    arr[pos + 1] = (v >>> 8) & 0xff;
  };
  const w32 = (arr: Uint8Array, pos: number, v: number) => {
    arr[pos] = v & 0xff;
    arr[pos + 1] = (v >>> 8) & 0xff;
    arr[pos + 2] = (v >>> 16) & 0xff;
    arr[pos + 3] = (v >>> 24) & 0xff;
  };

  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const dataBytes = typeof f.content === "string" ? enc.encode(f.content) : f.content;

    const lh = new Uint8Array(30 + nameBytes.length + dataBytes.length);
    w32(lh, 0, 0x04034b50);
    w16(lh, 4, 20);
    w16(lh, 8, 0); // stored
    w32(lh, 18, dataBytes.length);
    w32(lh, 22, dataBytes.length);
    w16(lh, 26, nameBytes.length);
    lh.set(nameBytes, 30);
    lh.set(dataBytes, 30 + nameBytes.length);
    localChunks.push(lh);

    const cd = new Uint8Array(46 + nameBytes.length);
    w32(cd, 0, 0x02014b50);
    w16(cd, 4, 20);
    w16(cd, 6, 20);
    w16(cd, 10, 0);
    w32(cd, 20, dataBytes.length);
    w32(cd, 24, dataBytes.length);
    w16(cd, 28, nameBytes.length);
    w32(cd, 42, offset);
    cd.set(nameBytes, 46);
    cdChunks.push(cd);

    offset += lh.length;
  }

  const cdStart = offset;
  const cdSize = cdChunks.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  w32(eocd, 0, 0x06054b50);
  w16(eocd, 8, files.length);
  w16(eocd, 10, files.length);
  w32(eocd, 12, cdSize);
  w32(eocd, 16, cdStart);

  return concat(...localChunks, ...cdChunks, eocd);
}

const VALID_LICENSE: ContributionLicenseCheck = {
  spdxId: "Apache-2.0",
  attribution: "A2A Form Test Contributor",
  reusePolicy: "blank_redistributable",
  indexAllowed: true,
  redistributeOriginalAllowed: true,
  templateReuseAllowed: true,
  derivativeAllowed: true,
  translationAllowed: true,
  officialIntakeAuthorized: false,
};

const INDEX_ONLY_LICENSE: ContributionLicenseCheck = {
  reusePolicy: "index_only",
  indexAllowed: true,
  redistributeOriginalAllowed: false,
  templateReuseAllowed: false,
  derivativeAllowed: false,
  translationAllowed: false,
  officialIntakeAuthorized: false,
};

test("six storage zones enforce prefix classification, actor permissions, traversal blocking, and TH-004 zero formal simulation writes", async () => {
  assert.equal(STORAGE_ZONES.length, 6);
  const keys = {
    pub: publicTemplateAssetKey("onboarding", "1.0.0", "blank.pdf"),
    pkg: publicPackageKey("pkg_full", "1.0.0"),
    quarantine: contributionQuarantineKey("ctb_1", 1, "q_1"),
    formal: formalCaseMaterialKey("tA", "c_1", "at_1"),
    sim: simulationEphemeralKey("sim_1", "tmp_1"),
    staging: tempStagingKey("tx_1", "part_1"),
    backup: opsBackupKey("snap_1", "db.bin"),
  };

  assert.equal(classifyStorageZone(keys.pub), "public_template_asset");
  assert.equal(classifyStorageZone(keys.pkg), "public_template_asset");
  assert.equal(classifyStorageZone(keys.quarantine), "contribution_quarantine");
  assert.equal(classifyStorageZone(keys.formal), "formal_case_material");
  assert.equal(classifyStorageZone(keys.sim), "simulation_practice");
  assert.equal(classifyStorageZone(keys.staging), "temp_staging");
  assert.equal(classifyStorageZone(keys.backup), "ops_backup");
  assert.equal(classifyStorageZone("public/templates/../../secret"), null);
  assert.equal(classifyStorageZone("/etc/passwd"), null);
  assert.throws(() => publicTemplateAssetKey("../evil", "1.0.0", "a.pdf"));

  assert.equal(canActorAccessZone("public_template_asset", "anonymous", "read"), true);
  assert.equal(canActorAccessZone("contribution_quarantine", "anonymous", "read"), false);
  assert.equal(canActorAccessZone("formal_case_material", "platform_reviewer", "read"), false);
  assert.equal(canActorAccessZone("ops_backup", "applicant", "read"), false);
  assert.equal(canActorAccessZone("simulation_practice", "publisher_system", "write"), false);

  const rawStore = new MemoryObjectStore(() => 1_000);
  const pubStore = new ZoneEnforcedObjectStore(rawStore, "publisher_system");
  const anonStore = new ZoneEnforcedObjectStore(rawStore, "anonymous");

  await pubStore.put(keys.pub, new Uint8Array([1, 2, 3]));
  assert.deepEqual((await anonStore.get(keys.pub))?.bytes, new Uint8Array([1, 2, 3]));

  await pubStore.put(keys.quarantine, new Uint8Array([4, 5]));
  await assert.rejects(() => anonStore.get(keys.quarantine), StorageZoneViolationError);
  // TH-004: simulation assets must NEVER enter formal ObjectStore
  await assert.rejects(() => pubStore.put(keys.sim, new Uint8Array([9])), StorageZoneViolationError);

  const simStore = new SimulationEphemeralStore(() => 1_000);
  simStore.put("sim_1", "mock.pdf", new Uint8Array([7, 8]));
  assert.equal(simStore.size, 1);
  assert.equal(simStore.clearSession("sim_1"), 1);
  assert.equal(simStore.size, 0);
  // Formal store never received any simulation artifact
  assert.equal((await rawStore.list("ephemeral/")).length, 0);
});

test("repeated-group attachment binding (items[1].receiptFile), single-item failure isolation, and sharing/access rules", async () => {
  assert.deepEqual(parseAttachmentFieldKey("items[1].receiptFile"), {
    raw: "items[1].receiptFile",
    groupKey: "items",
    itemIndex: 1,
    childKey: "receiptFile",
  });
  assert.equal(parseAttachmentFieldKey("../bad"), null);
  assert.equal(parseAttachmentFieldKey("items[-1].receiptFile"), null);

  const now = () => 1_000_000;
  const objects = new MemoryObjectStore(now);
  const metadata = new MemoryUploadMetadata();
  metadata.setVersion("tA", "c1", 1);
  const scanner = new LocalHeuristicScanner();
  const deps = { objects, metadata, scanner, now };

  const ok0 = await uploadAttachment(deps, {
    tenantId: "tA",
    caseId: "c1",
    fieldKey: "items[0].receiptFile",
    expectedVersion: 1,
    filename: "receipt-0.pdf",
    declaredMediaType: "application/pdf",
    body: pdfWithText(["Receipt 0"]),
  });
  assert.equal(ok0.ok, true);
  if (!ok0.ok) return;
  assert.equal(ok0.fieldKey, "items[0].receiptFile");

  // Single attachment failure on items[1].receiptFile keeps items[0].receiptFile intact!
  const bad1 = await uploadAttachment(deps, {
    tenantId: "tA",
    caseId: "c1",
    fieldKey: "items[1].receiptFile",
    expectedVersion: ok0.version,
    filename: "bad.exe",
    declaredMediaType: "application/pdf",
    body: new Uint8Array([0x4d, 0x5a, 0x90, 0x00]),
  });
  assert.equal(bad1.ok, false);
  assert.equal(await metadata.getBinding("tA", "c1", "items[0].receiptFile"), ok0.attachmentId);
  assert.equal(await metadata.getBinding("tA", "c1", "items[1].receiptFile"), null);

  // Retry items[1].receiptFile with clean PDF succeeds
  const ok1 = await uploadAttachment(deps, {
    tenantId: "tA",
    caseId: "c1",
    fieldKey: "items[1].receiptFile",
    expectedVersion: ok0.version,
    filename: "receipt-1.pdf",
    declaredMediaType: "application/pdf",
    body: pdfWithText(["Receipt 1"]),
  });
  assert.equal(ok1.ok, true);
  if (!ok1.ok) return;
  assert.equal(await metadata.getBinding("tA", "c1", "items[0].receiptFile"), ok0.attachmentId);
  assert.equal(await metadata.getBinding("tA", "c1", "items[1].receiptFile"), ok1.attachmentId);

  // Sharing descriptor & webOnly isolation on repeated group item attachments
  const form = {
    formVersion: 2,
    recipient: "Finance Dept",
    purpose: "Travel reimbursement",
    fields: [
      {
        key: "items",
        type: "group",
        webOnly: false,
        fields: [
          { key: "receiptFile", type: "attachment", webOnly: false },
          { key: "personalIdCopy", type: "attachment", webOnly: true },
        ],
      },
    ],
  };
  const atts = [
    { key: "items[0].receiptFile", attachmentId: ok0.attachmentId, fileName: "receipt-0.pdf" },
    { key: "items[1].receiptFile", attachmentId: ok1.attachmentId, fileName: "receipt-1.pdf" },
    { key: "items[1].personalIdCopy", attachmentId: "at_webonly", fileName: "id.pdf" },
  ];
  const webDesc = describeAttachments(form, atts, "CONFIRMATION_PREVIEW", "WEB");
  const agentDesc = describeAttachments(form, atts, "AGENT_RESPONSE", "MCP");
  assert.equal(webDesc.length, 3);
  assert.equal(agentDesc.length, 2);
  assert.equal(agentDesc.some((d) => d.key === "items[1].personalIdCopy"), false);

  // Agent access via wildcard child key items[].receiptFile
  const facts: FileAccessFacts = {
    getCaseOwner: async () => ({ applicantId: "u1", status: "DRAFT" }),
    isCurrentBinding: async (t, c, a) =>
      (await metadata.getBinding(t, c, "items[1].receiptFile")) === a,
    submittedVersionsOf: async () => [],
    reviewerCanRead: async () => false,
  };
  const agentRead = await readAttachment(
    { objects, metadata, facts },
    {
      reader: {
        kind: "agent",
        tenantId: "tA",
        principalId: "u1",
        allowedFields: ["items[].receiptFile"],
        grantActive: true,
      },
      tenantId: "tA",
      caseId: "c1",
      attachmentId: ok1.attachmentId,
    },
  );
  assert.equal(agentRead.ok, true);
});

test("R2ObjectStore and MemoryObjectStore support Range and streaming reads", async () => {
  const payload = new Uint8Array(Array.from({ length: 100 }, (_, i) => i));
  const mem = new MemoryObjectStore(() => 10);
  await mem.put("public/packages/p1/1.0.0.a2apkg.json", payload, {
    contentType: "application/json",
    sha256Hex: "abc",
  });
  const range = await mem.getRange("public/packages/p1/1.0.0.a2apkg.json", { offset: 20, length: 15 });
  assert.ok(range);
  assert.equal(range.totalSize, 100);
  assert.equal(range.offset, 20);
  assert.equal(range.length, 15);
  assert.deepEqual(range.bytes, payload.slice(20, 35));

  const streamRes = await mem.getStream("public/packages/p1/1.0.0.a2apkg.json", { offset: 90, length: 50 });
  assert.ok(streamRes);
  assert.equal(streamRes.length, 10);
  const streamBytes = new Uint8Array(await new Response(streamRes.stream).arrayBuffer());
  assert.deepEqual(streamBytes, payload.slice(90, 100));

  // R2 range delegation
  const bucketStore = new Map<string, Uint8Array>();
  let lastRange: unknown = null;
  const r2 = new R2ObjectStore({
    async put(k, v) {
      bucketStore.set(k, v);
    },
    async get(k, opts) {
      lastRange = opts?.range ?? null;
      const v = bucketStore.get(k);
      if (!v) return null;
      const off = opts?.range?.offset ?? 0;
      const len = opts?.range?.length ?? v.length - off;
      const slice = v.subarray(off, off + len);
      return {
        size: slice.length,
        uploaded: new Date(0),
        arrayBuffer: async () => slice.slice().buffer,
      };
    },
    async head(k) {
      const v = bucketStore.get(k);
      return v ? { size: v.length, uploaded: new Date(0) } : null;
    },
    async delete(k) {
      bucketStore.delete(k as string);
    },
    async list() {
      return { objects: [], truncated: false };
    },
  });
  await r2.put("pkg/1", payload);
  const r2Range = await r2.getRange("pkg/1", { offset: 10, length: 25 });
  assert.ok(r2Range);
  assert.deepEqual(lastRange, { offset: 10, length: 25 });
  assert.deepEqual(r2Range.bytes, payload.slice(10, 35));
});

test("EX-11: contribution private quarantine accepts clean licensed PDF/DOCX/JSON, blocks PII/macros/scripts/unlicensed/scanner-unavailable/R2-503, and promotes only after independent review", async () => {
  let t = 500_000;
  const now = () => t;
  const objects = new MemoryObjectStore(now);
  const store = new MemoryContributionQuarantineStore();
  const audit: string[] = [];
  const deps = {
    objects,
    store,
    scanner: new LocalHeuristicScanner(),
    now,
    onAudit: (e: { action: string }) => audit.push(e.action),
  };

  // 1. Clean blank PDF -> quarantined CLEAN_PENDING_REVIEW (not public yet!)
  const pdfOk = await ingestContributionFile(deps, {
    contributionId: "ctb_1",
    revision: 1,
    contributorId: "author_a",
    filename: "blank-onboarding.pdf",
    declaredMediaType: "application/pdf",
    license: VALID_LICENSE,
    body: pdfWithText(["Employee Onboarding Blank Template", "Field: Full Name"]),
  });
  assert.equal(pdfOk.ok, true);
  if (!pdfOk.ok) return;
  assert.ok(pdfOk.objectKey.startsWith("quarantine/contributions/ctb_1/rev-1/"));
  assert.equal((await objects.list("public/templates/")).length, 0);

  // Self-review promotion rejected!
  const selfPromo = await promoteQuarantinedContribution(deps, {
    quarantineId: pdfOk.quarantineId,
    reviewerId: "author_a",
    reviewedRevision: 1,
    targetTemplateId: "onboarding-community",
    targetVersion: "1.0.0",
    assetName: "blank.pdf",
  });
  assert.equal(selfPromo.ok, false);
  if (!selfPromo.ok) assert.equal(selfPromo.code, "SELF_REVIEW_FORBIDDEN");

  // Independent reviewer approves -> promoted to public/templates/...
  const promo = await promoteQuarantinedContribution(deps, {
    quarantineId: pdfOk.quarantineId,
    reviewerId: "reviewer_b",
    reviewedRevision: 1,
    targetTemplateId: "onboarding-community",
    targetVersion: "1.0.0",
    assetName: "blank.pdf",
  });
  assert.equal(promo.ok, true);
  if (promo.ok) {
    assert.equal(promo.publicObjectKey, "public/templates/onboarding-community/1.0.0/blank.pdf");
    assert.ok(await objects.get(promo.publicObjectKey));
  }

  // 2. Clean blank DOCX accepted
  const cleanDocx = makeMinimalZip([
    { name: "[Content_Types].xml", content: "<Types></Types>" },
    { name: "word/document.xml", content: "<w:document><w:body><w:p><w:t>Blank Form Template</w:t></w:p></w:body></w:document>" },
  ]);
  const docxOk = await ingestContributionFile(deps, {
    contributionId: "ctb_docx",
    revision: 1,
    contributorId: "author_a",
    filename: "blank.docx",
    license: VALID_LICENSE,
    body: cleanDocx,
  });
  assert.equal(docxOk.ok, true);

  // 3. Clean declarative JSON accepted
  const cleanJson = new TextEncoder().encode(
    JSON.stringify({ schemaVersion: "1.0.0", slug: "blank-intake", fields: [{ key: "fullName", type: "text" }] }),
  );
  const jsonOk = await ingestContributionFile(deps, {
    contributionId: "ctb_json",
    revision: 1,
    contributorId: "author_a",
    filename: "blank.json",
    declaredMediaType: "application/json",
    license: VALID_LICENSE,
    body: cleanJson,
  });
  assert.equal(jsonOk.ok, true);

  // 4. Index-only / missing license rejected (403)
  const noLic = await ingestContributionFile(deps, {
    contributionId: "ctb_nolic",
    revision: 1,
    contributorId: "author_a",
    filename: "official.pdf",
    license: INDEX_ONLY_LICENSE,
    body: pdfWithText(["Official IRS Form"]),
  });
  assert.equal(noLic.ok, false);
  if (!noLic.ok) {
    assert.equal(noLic.httpStatus, 403);
    assert.equal(noLic.code, "LICENSE_RESTRICTED");
  }

  // 5. DOCX with macro (vbaProject.bin) and zip-slip rejected
  const macroDocx = makeMinimalZip([
    { name: "[Content_Types].xml", content: "<Types></Types>" },
    { name: "word/document.xml", content: "<w:document/>" },
    { name: "word/vbaProject.bin", content: "macro-bytes" },
  ]);
  const macroRes = await ingestContributionFile(deps, {
    contributionId: "ctb_macro",
    revision: 1,
    contributorId: "author_a",
    filename: "macro.docx",
    license: VALID_LICENSE,
    body: macroDocx,
  });
  assert.equal(macroRes.ok, false);
  if (!macroRes.ok) assert.equal(macroRes.code, "EXECUTABLE_OR_MACRO_REJECTED");

  const slipDocx = makeMinimalZip([
    { name: "[Content_Types].xml", content: "<Types></Types>" },
    { name: "word/document.xml", content: "<w:document/>" },
    { name: "../evil.txt", content: "escape" },
  ]);
  const slipRes = await ingestContributionFile(deps, {
    contributionId: "ctb_slip",
    revision: 1,
    contributorId: "author_a",
    filename: "slip.docx",
    license: VALID_LICENSE,
    body: slipDocx,
  });
  assert.equal(slipRes.ok, false);
  if (!slipRes.ok) assert.equal(slipRes.code, "EXECUTABLE_OR_MACRO_REJECTED");

  // 6. Executable PE binary rejected (415)
  const exeRes = await ingestContributionFile(deps, {
    contributionId: "ctb_exe",
    revision: 1,
    contributorId: "author_a",
    filename: "payload.pdf",
    license: VALID_LICENSE,
    body: new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03]),
  });
  assert.equal(exeRes.ok, false);
  if (!exeRes.ok) assert.equal(exeRes.httpStatus, 415);

  // 7. JSON with script / forbidden private keys rejected
  const badJson = new TextEncoder().encode(JSON.stringify({ slug: "x", accessToken: "secret_tok", title: "<script>alert(1)</script>" }));
  const badJsonRes = await ingestContributionFile(deps, {
    contributionId: "ctb_badjson",
    revision: 1,
    contributorId: "author_a",
    filename: "bad.json",
    license: VALID_LICENSE,
    body: badJson,
  });
  assert.equal(badJsonRes.ok, false);

  // 8. PII in PDF & DOCX rejected (never allowed to publish!)
  const piiPdf = await ingestContributionFile(deps, {
    contributionId: "ctb_pii",
    revision: 1,
    contributorId: "author_a",
    filename: "filled-real-person.pdf",
    license: VALID_LICENSE,
    body: pdfWithText(["Filled Form", "SSN: 123-45-6789", "ID: 110101199001011234"]),
  });
  assert.equal(piiPdf.ok, false);
  if (!piiPdf.ok) {
    assert.equal(piiPdf.code, "PII_DETECTED");
    assert.ok(piiPdf.findings?.includes("PII_US_SSN"));
    assert.ok(piiPdf.findings?.includes("PII_CN_NATIONAL_ID"));
  }
  assert.ok(detectPiiFindings("Email: realperson@gmail.com").includes("PII_PERSONAL_EMAIL"));
  assert.equal(detectPiiFindings("Placeholder: user@example.org").length, 0);

  // 9. EICAR test string rejected
  const eicarRes = await ingestContributionFile(deps, {
    contributionId: "ctb_eicar",
    revision: 1,
    contributorId: "author_a",
    filename: "eicar.pdf",
    license: VALID_LICENSE,
    body: concat(pdfWithText(["blank"]), EICAR),
  });
  assert.equal(eicarRes.ok, false);
  if (!eicarRes.ok) assert.equal(eicarRes.code, "FILE_REJECTED");

  // 10. Scanner unavailable / timeout -> BLOCKED_PENDING_REVIEW (503), NEVER promotable!
  const unavailRes = await ingestContributionFile(
    { ...deps, scanner: new UnavailableScanner() },
    {
      contributionId: "ctb_scan_down",
      revision: 1,
      contributorId: "author_a",
      filename: "blank.pdf",
      license: VALID_LICENSE,
      body: pdfWithText(["Clean Blank Form"]),
    },
  );
  assert.equal(unavailRes.ok, false);
  if (!unavailRes.ok) {
    assert.equal(unavailRes.httpStatus, 503);
    assert.equal(unavailRes.code, "SCANNER_UNAVAILABLE");
    assert.equal(unavailRes.state, "BLOCKED_PENDING_REVIEW");
    const tryPromote = await promoteQuarantinedContribution(deps, {
      quarantineId: unavailRes.quarantineId!,
      reviewerId: "reviewer_b",
      reviewedRevision: 1,
      targetTemplateId: "should-not-promote",
      targetVersion: "1.0.0",
      assetName: "blank.pdf",
    });
    assert.equal(tryPromote.ok, false);
    if (!tryPromote.ok) assert.equal(tryPromote.code, "SCAN_NOT_CLEAN");
  }

  const timeoutRes = await ingestContributionFile(
    { ...deps, scanner: withTimeout({ name: "slow", scan: () => new Promise(() => {}) }, 15) },
    {
      contributionId: "ctb_scan_timeout",
      revision: 1,
      contributorId: "author_a",
      filename: "blank.pdf",
      license: VALID_LICENSE,
      body: pdfWithText(["Clean Blank Form"]),
    },
  );
  assert.equal(timeoutRes.ok, false);
  if (!timeoutRes.ok) assert.equal(timeoutRes.code, "SCANNER_UNAVAILABLE");

  // 11. R2 unavailable (UnavailableObjectStore) -> 503 FILE_STORAGE_UNAVAILABLE, zero store writes
  const noR2Store = new MemoryContributionQuarantineStore();
  const r2DownRes = await ingestContributionFile(
    { ...deps, objects: new UnavailableObjectStore(), store: noR2Store },
    {
      contributionId: "ctb_r2_down",
      revision: 1,
      contributorId: "author_a",
      filename: "blank.pdf",
      license: VALID_LICENSE,
      body: pdfWithText(["Clean Blank Form"]),
    },
  );
  assert.equal(r2DownRes.ok, false);
  if (!r2DownRes.ok) {
    assert.equal(r2DownRes.httpStatus, 503);
    assert.equal(r2DownRes.code, "FILE_STORAGE_UNAVAILABLE");
  }
  assert.equal(noR2Store.records.size, 0);

  // 12. Cleanup purges expired quarantine records & objects
  t += 25 * 3600;
  const cleaned = await cleanupQuarantinedContributions(deps, 24 * 3600);
  assert.ok(cleaned.purged >= 5);
  assert.equal(cleaned.errors, 0);
  assert.ok(audit.includes("PROMOTED"));
  assert.ok(audit.includes("PURGED"));
});

test("EX-11 / TH-011: controlled HTTPS source URL checker blocks SSRF/HTTP/redirects/oversize and classifies login walls & CAPTCHAs as PENDING_MANUAL_VERIFICATION", async () => {
  const blockedUrls = [
    "http://travel.state.gov/form",
    "file:///etc/passwd",
    "https://user:pass@travel.state.gov/form",
    "https://localhost/form",
    "https://sub.localhost/form",
    "https://127.0.0.1/form",
    "https://127.255.0.1/form",
    "https://10.0.0.1/internal",
    "https://172.16.5.4/internal",
    "https://192.168.1.10/router",
    "https://169.254.169.254/latest/meta-data/",
    "https://metadata.google.internal/computeMetadata/v1/",
    "https://2130706433/decimal-loopback",
    "https://0x7f000001/hex-loopback",
    "https://[::1]/ipv6-loopback",
    "https://[fc00::1]/ula",
    "https://[fd00:ec2::254]/aws-v6-meta",
    "https://[fe80::1]/link-local",
    "https://[::ffff:127.0.0.1]/v4-mapped-loopback",
    "https://[::ffff:169.254.169.254]/v4-mapped-meta",
    "https://intranet.local/form",
    "https://travel.state.gov:8443/nonstandard-port",
  ];
  for (const url of blockedUrls) {
    const v = validateControlledHttpsUrl(url);
    assert.equal(v.ok, false, `Expected blocked URL: ${url}`);
    const checked = await checkControlledSourceUrl(url, {
      fetchImpl: (async () => {
        throw new Error("MUST_NOT_FETCH_BLOCKED_URL");
      }) as typeof fetch,
    });
    assert.equal(checked.status, "REJECTED_UNSAFE_URL", `Expected REJECTED_UNSAFE_URL for ${url}`);
  }

  // DNS resolving to private IP blocked before fetch!
  const dnsRebind = await checkControlledSourceUrl("https://evil-rebind.example.org/form", {
    resolveHostIps: async () => ["10.20.30.40"],
    fetchImpl: (async () => {
      throw new Error("MUST_NOT_FETCH");
    }) as typeof fetch,
  });
  assert.equal(dnsRebind.status, "REJECTED_UNSAFE_URL");

  // Redirect into cloud metadata SSRF blocked
  const redirectSsrf = await checkControlledSourceUrl("https://gov.example.org/start", {
    fetchImpl: (async () =>
      new Response(null, { status: 302, headers: { location: "https://169.254.169.254/latest/meta-data/" } })) as typeof fetch,
  });
  assert.equal(redirectSsrf.status, "REJECTED_UNSAFE_URL");

  // >3 redirects rejected
  let hopCount = 0;
  const tooManyRedirects = await checkControlledSourceUrl("https://gov.example.org/r0", {
    maxRedirects: 3,
    fetchImpl: (async () => {
      hopCount++;
      return new Response(null, { status: 302, headers: { location: `https://gov.example.org/r${hopCount}` } });
    }) as typeof fetch,
  });
  assert.equal(tooManyRedirects.status, "REJECTED_TOO_MANY_REDIRECTS");

  // Login wall (401/403/login redirect) & CAPTCHA -> PENDING_MANUAL_VERIFICATION (never bypassed!)
  const auth401 = await checkControlledSourceUrl("https://portal.gov.example.org/private", {
    fetchImpl: (async () => new Response("Unauthorized", { status: 401 })) as typeof fetch,
  });
  assert.equal(auth401.status, "PENDING_MANUAL_VERIFICATION");

  const loginRedirect = await checkControlledSourceUrl("https://portal.gov.example.org/form", {
    fetchImpl: (async () =>
      new Response(null, { status: 302, headers: { location: "https://portal.gov.example.org/login?next=/form" } })) as typeof fetch,
  });
  assert.equal(loginRedirect.status, "PENDING_MANUAL_VERIFICATION");

  const captchaPage = await checkControlledSourceUrl("https://portal.gov.example.org/protected", {
    fetchImpl: (async () =>
      new Response("<html><body>Please verify you are human via Cloudflare Turnstile</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      })) as typeof fetch,
  });
  assert.equal(captchaPage.status, "PENDING_MANUAL_VERIFICATION");

  const cfChallengeHeader = await checkControlledSourceUrl("https://portal.gov.example.org/cf", {
    fetchImpl: (async () =>
      new Response("Checking browser", { status: 403, headers: { "cf-mitigated": "challenge" } })) as typeof fetch,
  });
  assert.equal(cfChallengeHeader.status, "PENDING_MANUAL_VERIFICATION");

  // Oversized response rejected
  const tooLarge = await checkControlledSourceUrl("https://gov.example.org/huge.pdf", {
    maxResponseBytes: 1024,
    fetchImpl: (async () => new Response(new Uint8Array(2048), { status: 200 })) as typeof fetch,
  });
  assert.equal(tooLarge.status, "REJECTED_RESPONSE_TOO_LARGE");

  // Timeout -> UNREACHABLE
  const timedOut = await checkControlledSourceUrl("https://gov.example.org/slow", {
    timeoutMs: 15,
    fetchImpl: ((_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const e = new Error("aborted");
          e.name = "AbortError";
          reject(e);
        });
      })) as typeof fetch,
  });
  assert.equal(timedOut.status, "UNREACHABLE");
  assert.equal(timedOut.reason, "TIMEOUT");

  // 410 Gone -> EXPIRED_OR_NOT_FOUND (TH-011)
  const gone = await checkControlledSourceUrl("https://gov.example.org/old-form-2020", {
    fetchImpl: (async () => new Response("Gone", { status: 410 })) as typeof fetch,
  });
  assert.equal(gone.status, "EXPIRED_OR_NOT_FOUND");

  // Clean 2-hop redirect to 200 official page -> VERIFIED_ACCESSIBLE
  let step = 0;
  const ok = await checkControlledSourceUrl("https://gov.example.org/ds160", {
    resolveHostIps: async () => ["93.184.216.34"],
    fetchImpl: (async () => {
      step++;
      if (step === 1) {
        return new Response(null, { status: 301, headers: { location: "https://travel.gov.example.org/forms/ds160" } });
      }
      return new Response("<html><title>DS-160 Official Form Info</title></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }) as typeof fetch,
  });
  assert.equal(ok.status, "VERIFIED_ACCESSIBLE");
  assert.equal(ok.finalUrl, "https://travel.gov.example.org/forms/ds160");
  assert.equal(ok.redirectChain.length, 1);
});
