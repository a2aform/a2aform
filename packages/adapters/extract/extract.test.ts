import { test } from "node:test";
import assert from "node:assert/strict";
import { PdfTextLayerExtractor, DisabledExtractor, HttpModelExtractor, FallbackExtractor } from "./extractors.ts";
import { parseDocumentText } from "./parse.ts";
import { emptyLedger, reviewCandidate, recordUserEntry, effectiveValue } from "./review.ts";
import { checkMaterialConsistency, resolveFact, toDomainFileFact, type AttachmentFacts } from "./consistency.ts";
import { pdfWithText, pdfWithCompressedText, png, jpeg } from "../files/fixtures.test-helpers.ts";
import { LocalHeuristicScanner } from "../files/scanner.ts";
import { MemoryObjectStore, MemoryUploadMetadata } from "../files/memory.ts";
import { uploadAttachment } from "../files/upload.ts";
import { sha256Hex } from "../files/inspect.ts";

const input = async (bytes: Uint8Array, fieldKey: string, mediaType: "application/pdf" | "image/png" | "image/jpeg" = "application/pdf") => ({
  attachmentId: "at_x", fieldKey, mediaType, bytes, sha256Hex: await sha256Hex(bytes),
});
const val = (r: { candidates: { key: string; value: unknown }[] }, k: string) => r.candidates.find((c) => c.key === k)?.value;

test("deterministic PDF text layer extraction yields candidates with source excerpt and page", async () => {
  const ex = new PdfTextLayerExtractor();
  const lease = pdfWithText(["房屋租赁合同", "合同编号：ZL-2846", "承租人：林夏", "租赁地址：青屿市松月路18号302室", "租期：2026-06-01 至 2027-05-31"]);
  const r = await ex.extract(await input(lease, "leasePages"));
  assert.equal(r.status, "EXTRACTED");
  assert.equal(r.requiresUserReview, true);
  assert.equal(val(r, "leaseNo"), "ZL-2846");
  assert.equal(val(r, "renterName"), "林夏");
  assert.equal(val(r, "leaseStart"), "2026-06-01");
  assert.equal(val(r, "leaseEnd"), "2027-05-31");
  const c = r.candidates.find((x) => x.key === "leaseNo")!;
  assert.equal(c.source.page, 1);
  assert.match(c.source.excerpt ?? "", /ZL-2846/);
});

test("FlateDecode compressed PDF text is read", async () => {
  const pdf = await pdfWithCompressedText(["Lease Contract", "Contract No: ZL-2846"]);
  const r = await new PdfTextLayerExtractor().extract(await input(pdf, "leasePages"));
  assert.equal(val(r, "leaseNo"), "ZL-2846");
});

test("AF-018: proof from another contract ZL-1730 and partially signed ZL-2846 are detected", async () => {
  const ex = new PdfTextLayerExtractor();
  const other = await ex.extract(await input(pdfWithText(["电子签署完成证明", "合同编号：ZL-1730", "签署状态：双方已签署"]), "signedProof"));
  assert.equal(val(other, "signedProof.documentNo"), "ZL-1730");
  assert.equal(val(other, "signedProof.evidenceKind"), "electronicCompletion");
  assert.equal(val(other, "signedProof.allPartiesSigned"), true);
  const partial = await ex.extract(await input(pdfWithText(["电子签署完成证明", "合同编号：ZL-2846", "签署状态：待乙方签署"]), "signedProof"));
  assert.equal(val(partial, "signedProof.allPartiesSigned"), false);

  const i1 = checkMaterialConsistency({ leaseNo: "ZL-2846", files: { signedProof: { documentNo: "ZL-1730", allPartiesSigned: true, evidenceKind: "electronicCompletion" } } });
  assert.deepEqual(i1.map((i) => [i.code, i.severity]), [["LEASE_NO_MISMATCH", "BLOCKING"]]);
  assert.deepEqual(i1[0]!.params, { actual: "ZL-1730", expected: "ZL-2846" });
  const i2 = checkMaterialConsistency({ leaseNo: "ZL-2846", files: { signedProof: { documentNo: "ZL-2846", allPartiesSigned: false, evidenceKind: "electronicCompletion" } } });
  assert.deepEqual(i2.map((i) => i.code), ["SIGNATURES_INCOMPLETE"]);
});

test("AF-019: signed page or electronic completion, either alone passes", () => {
  const a = checkMaterialConsistency({ leaseNo: "ZL-2846", files: { leasePages: { documentNo: "ZL-2846", allPartiesSigned: null, evidenceKind: null }, signedProof: { documentNo: "ZL-2846", allPartiesSigned: true, evidenceKind: "signedPage" } } });
  const b = checkMaterialConsistency({ leaseNo: "ZL-2846", files: { leasePages: { documentNo: "ZL-2846", allPartiesSigned: null, evidenceKind: null }, signedProof: { documentNo: "ZL-2846", allPartiesSigned: true, evidenceKind: "electronicCompletion" } } });
  assert.deepEqual(a, []);
  assert.deepEqual(b, []);
  const c = checkMaterialConsistency({ leaseNo: "ZL-2846", files: { signedProof: { documentNo: "ZL-2846", allPartiesSigned: true, evidenceKind: "photo" } } });
  assert.deepEqual(c.map((i) => i.code), ["EVIDENCE_NOT_ACCEPTED"]);
});

test("AF-020: illegible signature status gives REVIEW_REQUIRED warning, not verified", async () => {
  const r = await new PdfTextLayerExtractor().extract(await input(pdfWithText(["签字页", "合同编号：ZL-2846", "签署状态：□□□"]), "signedProof"));
  assert.equal(val(r, "signedProof.allPartiesSigned"), null);
  const issues = checkMaterialConsistency({ leaseNo: "ZL-2846", files: { signedProof: { documentNo: "ZL-2846", allPartiesSigned: null, evidenceKind: "signedPage" } } });
  assert.deepEqual(issues.map((i) => [i.code, i.severity]), [["REVIEW_REQUIRED", "WARNING"]]);
});

test("mismatch on proof does not touch other fields; images without OCR give REVIEW_REQUIRED rather than guesses", async () => {
  const r = await new PdfTextLayerExtractor().extract(await input(png(), "signedProof", "image/png"));
  assert.equal(r.status, "NO_TEXT");
  assert.deepEqual(r.candidates, []);
  const issues = checkMaterialConsistency({ leaseNo: "ZL-2846", files: { leasePages: { documentNo: "ZL-2846", allPartiesSigned: null, evidenceKind: null }, signedProof: { documentNo: null, allPartiesSigned: null, evidenceKind: null } } });
  assert.deepEqual(issues.map((i) => [i.key, i.code]), [["signedProof", "REVIEW_REQUIRED"]]);
});

test("AF-036: misread ZL-2848 corrected by applicant; later checks use ZL-2846; extracted and corrected values distinguishable; original bytes unchanged", async () => {
  const objects = new MemoryObjectStore();
  const metadata = new MemoryUploadMetadata();
  const bytes = pdfWithText(["房屋租赁合同", "合同编号：ZL-2848"]);
  const up = await uploadAttachment({ objects, metadata, scanner: new LocalHeuristicScanner(), now: () => 100 }, { tenantId: "tA", caseId: "c1", fieldKey: "leasePages", expectedVersion: 1, filename: "lease.pdf", body: bytes });
  assert.ok(up.ok);
  const rec = (await metadata.getUpload("tA", up.attachmentId))!;
  const before = (await objects.get(rec.objectKey))!.bytes;
  const ex = await new PdfTextLayerExtractor().extract({ attachmentId: up.attachmentId, fieldKey: "leasePages", mediaType: "application/pdf", bytes: before, sha256Hex: rec.sha256Hex });
  const cand = ex.candidates.find((c) => c.key === "leaseNo")!;
  assert.equal(cand.value, "ZL-2848");
  let ledger = reviewCandidate(emptyLedger(), cand, { kind: "CORRECT", value: "ZL-2846" }, { principalId: "u1", role: "applicant" }, 200);
  const p = ledger.fields.leaseNo;
  assert.equal(p!.value, "ZL-2846");
  assert.equal(p!.origin, "HUMAN_CORRECTED");
  assert.equal(p!.extracted?.value, "ZL-2848");
  assert.equal(p!.correctedBy, "u1");
  assert.equal(effectiveValue(ledger, "leaseNo"), "ZL-2846");
  const issues = checkMaterialConsistency({ leaseNo: String(effectiveValue(ledger, "leaseNo")), files: { signedProof: { documentNo: "ZL-2846", allPartiesSigned: true, evidenceKind: "signedPage" } } });
  assert.deepEqual(issues, []);
  const after = (await objects.get(rec.objectKey))!.bytes;
  assert.deepEqual(after, bytes);
  assert.equal(await sha256Hex(after), rec.sha256Hex);
  // 经办人复核再更正
  ledger = reviewCandidate(ledger, cand, { kind: "CORRECT", value: "ZL-2846" }, { principalId: "rv1", role: "reviewer" }, 300);
  assert.equal(ledger.fields.leaseNo!.origin, "REVIEWER_CORRECTED");
  assert.equal(ledger.history.length, 2);
});

test("accepting a candidate records origin EXTRACTED_ACCEPTED; manual entry without extraction is USER_ENTERED", () => {
  const cand = { key: "leaseNo", value: "ZL-2846", confidence: 0.9, extractor: "pdf-text-layer", source: { attachmentId: "a", sha256Hex: "h" } };
  const l = reviewCandidate(emptyLedger(), cand, { kind: "ACCEPT" }, { principalId: "u1", role: "applicant" }, 1);
  assert.equal(l.fields.leaseNo!.origin, "EXTRACTED_ACCEPTED");
  const m = recordUserEntry(emptyLedger(), "leaseNo", "ZL-2846", 1);
  assert.equal(m.fields.leaseNo!.origin, "USER_ENTERED");
});

test("AF-006: model disabled -> extraction UNAVAILABLE, upload + deterministic checks with declared facts still work", async () => {
  const disabled = new DisabledExtractor();
  assert.equal(disabled.available, false);
  const r = await disabled.extract(await input(jpeg(), "signedProof", "image/jpeg"));
  assert.equal(r.status, "UNAVAILABLE");
  const chain = new FallbackExtractor([new PdfTextLayerExtractor(), disabled]);
  const img = await chain.extract(await input(png(), "signedProof", "image/png"));
  assert.equal(img.status, "NO_TEXT");

  const objects = new MemoryObjectStore();
  const metadata = new MemoryUploadMetadata();
  const deps = { objects, metadata, scanner: new LocalHeuristicScanner(), now: () => 1 };
  const a = await uploadAttachment(deps, { tenantId: "tA", caseId: "c1", fieldKey: "leasePages", expectedVersion: 1, filename: "l.pdf", body: pdfWithText(["scan"]) });
  const b = await uploadAttachment(deps, { tenantId: "tA", caseId: "c1", fieldKey: "signedProof", expectedVersion: 2, filename: "p!.png", body: png() });
  assert.ok(a.ok && b.ok);
  const declared = (id: string, fieldKey: string, no: string, signed: boolean | null, kind: string | null): AttachmentFacts => ({
    attachmentId: id, fieldKey, ready: true,
    documentNo: resolveFact([{ origin: "USER_DECLARED", value: no }]),
    evidenceKind: resolveFact<string>([{ origin: "USER_DECLARED", value: kind }]),
    allPartiesSigned: resolveFact<boolean>([{ origin: "USER_DECLARED", value: signed }]),
  });
  const ok = checkMaterialConsistency({ leaseNo: "ZL-2846", files: { leasePages: toDomainFileFact(declared(a.attachmentId, "leasePages", "ZL-2846", null, null)), signedProof: toDomainFileFact(declared(b.attachmentId, "signedProof", "ZL-2846", true, "signedPage")) } });
  assert.deepEqual(ok, []);
  const bad = checkMaterialConsistency({ leaseNo: "ZL-2846", files: { signedProof: toDomainFileFact(declared(b.attachmentId, "signedProof", "ZL-1730", true, "signedPage")) } });
  assert.deepEqual(bad.map((i) => i.code), ["LEASE_NO_MISMATCH"]);
});

test("fact priority: human correction beats extraction; unchecked attachment yields no fact", () => {
  assert.deepEqual(resolveFact([{ origin: "EXTRACTED", value: "ZL-2848" }, { origin: "HUMAN_CORRECTED", value: "ZL-2846" }]), { value: "ZL-2846", origin: "HUMAN_CORRECTED" });
  assert.deepEqual(resolveFact<string>([]), { value: null, origin: "UNKNOWN" });
  const f: AttachmentFacts = { attachmentId: "q", fieldKey: "signedProof", ready: false, documentNo: { value: "ZL-2846", origin: "EXTRACTED" }, evidenceKind: { value: null, origin: "UNKNOWN" }, allPartiesSigned: { value: null, origin: "UNKNOWN" } };
  assert.equal(toDomainFileFact(f), null);
  assert.deepEqual(checkMaterialConsistency({ leaseNo: "ZL-2846", files: { signedProof: toDomainFileFact(f) } }).map((i) => i.code), ["INVALID_ATTACHMENT"]);
});

test("model adapter treats output as data, filters unknown keys, and degrades on failure without throwing", async () => {
  const good = new HttpModelExtractor({ endpoint: "https://model.example.invalid/extract", fetchImpl: (async () => new Response(JSON.stringify({ fields: { leaseNo: "ZL-2848", admin: true, "signedProof.allPartiesSigned": true, evil: { a: 1 } } }), { status: 200 })) as typeof fetch });
  const r = await good.extract(await input(png(), "leasePages", "image/png"));
  assert.equal(r.status, "EXTRACTED");
  assert.deepEqual(r.candidates.map((c) => c.key).sort(), ["leaseNo", "signedProof.allPartiesSigned"]);
  assert.equal(r.requiresUserReview, true);
  const down = new HttpModelExtractor({ endpoint: "https://model.example.invalid/extract", fetchImpl: (async () => { throw new Error("ECONNREFUSED"); }) as typeof fetch });
  const d = await down.extract(await input(png(), "leasePages", "image/png"));
  assert.equal(d.status, "UNAVAILABLE");
  const text = new HttpModelExtractor({ endpoint: "https://model.example.invalid/x", fetchImpl: (async () => new Response(JSON.stringify({ text: "签字页\n合同编号：ＺＬ－２８４６\n签署状态：双方已签署" }))) as typeof fetch });
  const t = await text.extract(await input(png(), "signedProof", "image/png"));
  assert.equal(val(t, "signedProof.documentNo"), "ZL-2846");
});

test("parser handles four languages of labels", () => {
  assert.equal(parseDocumentText("Contract No: ZL-2846", "leasePages").documentNo, "ZL-2846");
  assert.equal(parseDocumentText("契約番号：ZL-2846", "leasePages").documentNo, "ZL-2846");
  assert.equal(parseDocumentText("Número de contrato: ZL-2846", "leasePages").documentNo, "ZL-2846");
  assert.equal(parseDocumentText("Signature page\nContract Number ZL-2846\nSignature status: Completed", "signedProof").allPartiesSigned, true);
  assert.equal(parseDocumentText("签字页\n合同编号：ZL-2846\n出租方签字：张三\n承租方签字：________", "signedProof").allPartiesSigned, false);
});
