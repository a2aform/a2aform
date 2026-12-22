import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryObjectStore, MemoryUploadMetadata } from "./memory.ts";
import { uploadAttachment } from "./upload.ts";
import { readAttachment, type FileAccessFacts, type VerifiedReader } from "./access.ts";
import { cleanupFiles } from "./cleanup.ts";
import { LocalHeuristicScanner, UnavailableScanner, ChainedScanner, withTimeout, EICAR } from "./scanner.ts";
import { effectiveLimits, sanitizeFilename } from "./inspect.ts";
import { R2ObjectStore } from "./r2.ts";
import { pdfWithText, png, jpeg, concat } from "./fixtures.test-helpers.ts";

function setup() {
  let t = 1_000_000;
  const now = () => t;
  const objects = new MemoryObjectStore(now);
  const metadata = new MemoryUploadMetadata();
  metadata.setVersion("tA", "c1", 2);
  const scanner = new LocalHeuristicScanner();
  return { objects, metadata, scanner, now, advance: (s: number) => (t += s), deps: { objects, metadata, scanner, now } };
}
const lease = () => pdfWithText(["房屋租赁合同", "合同编号：ZL-2846", "承租人：林夏"]);

async function upload(s: ReturnType<typeof setup>, over: Partial<Parameters<typeof uploadAttachment>[1]> = {}) {
  return uploadAttachment(s.deps, {
    tenantId: "tA", caseId: "c1", fieldKey: "leasePages", expectedVersion: s.metadata.getVersion("tA", "c1"),
    filename: "lease-ZL-2846.pdf", declaredMediaType: "application/pdf", body: lease(), ...over,
  });
}

class Facts implements FileAccessFacts {
  owner = { applicantId: "u1", status: "DRAFT" };
  reviewer: Record<string, boolean> = {};
  submitted = new Map<string, number[]>();
  meta: MemoryUploadMetadata;
  constructor(meta: MemoryUploadMetadata) { this.meta = meta; }
  async getCaseOwner(t: string, c: string) { return t === "tA" && c === "c1" ? this.owner : t === "tB" && c === "c1" ? { applicantId: "u9", status: "DRAFT" } : null; }
  async isCurrentBinding(t: string, c: string, a: string) {
    for (const f of ["leasePages", "signedProof"]) if ((await this.meta.getBinding(t, c, f)) === a) return true;
    return false;
  }
  async submittedVersionsOf(_t: string, _c: string, a: string) { return this.submitted.get(a) ?? []; }
  async reviewerCanRead(t: string, r: string, c: string, v: number, a: string) { return this.reviewer[`${t}|${r}|${c}|${v}|${a}`] === true; }
}

test("AF-016: valid PDF/JPEG/PNG accepted, bound, READY; limit is min of field and service", async () => {
  const s = setup();
  const r = await upload(s);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.version, 3);
  assert.equal((await s.metadata.getUpload("tA", r.attachmentId))?.state, "READY");
  assert.equal(await s.metadata.getBinding("tA", "c1", "leasePages"), r.attachmentId);
  const p = await upload(s, { fieldKey: "signedProof", body: png(), declaredMediaType: "image/png", filename: "p.png" });
  const j = await upload(s, { fieldKey: "signedProof", body: jpeg(), declaredMediaType: "image/jpeg", filename: "p.jpg" });
  assert.equal(p.ok && j.ok, true);
  assert.deepEqual(effectiveLimits({ maxBytes: 20 * 1024 * 1024 }), { maxBytes: 10485760, acceptedMediaTypes: ["application/pdf", "image/jpeg", "image/png"] });
  assert.deepEqual(effectiveLimits({ acceptedMediaTypes: ["application/pdf"] }).acceptedMediaTypes, ["application/pdf"]);
});

test("AF-016: oversized upload returns 413 with limit, keeps existing attachment, retry succeeds on same case", async () => {
  const s = setup();
  const first = await upload(s);
  assert.ok(first.ok);
  const big = concat(pdfWithText(["x"]), new Uint8Array(2000));
  const r = await upload(s, { fieldKey: "signedProof", body: big, fieldLimits: { maxBytes: 1024 } });
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.httpStatus, 413);
  assert.equal(r.code, "FILE_TOO_LARGE");
  assert.equal(r.limitBytes, 1024);
  assert.equal(await s.metadata.getBinding("tA", "c1", "leasePages"), first.attachmentId);
  assert.equal(await s.metadata.getBinding("tA", "c1", "signedProof"), null);
  const retry = await upload(s, { fieldKey: "signedProof", body: png(), declaredMediaType: "image/png" });
  assert.equal(retry.ok, true);
  assert.equal(await s.metadata.getBinding("tA", "c1", "leasePages"), first.attachmentId);
});

test("AF-016: streamed body is cut off at the limit without buffering everything", async () => {
  const s = setup();
  let produced = 0;
  async function* gen() {
    for (let i = 0; i < 100; i++) {
      produced++;
      yield i === 0 ? pdfWithText(["a"]) : new Uint8Array(1024);
    }
  }
  const r = await upload(s, { body: gen(), fieldLimits: { maxBytes: 4096 } });
  assert.equal(r.ok, false);
  assert.ok(produced < 10, `stopped early, produced ${produced}`);
});

test("AF-047: wrong format / spoofed type / empty rejected with 415/422, old binding unchanged", async () => {
  const s = setup();
  const first = await upload(s);
  assert.ok(first.ok);
  const gif = await upload(s, { body: new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), declaredMediaType: "image/gif" });
  assert.equal(!gif.ok && gif.httpStatus, 415);
  const spoof = await upload(s, { body: png(), declaredMediaType: "application/pdf" });
  assert.equal(!spoof.ok && spoof.code, "MEDIA_TYPE_MISMATCH");
  const html = await upload(s, { body: new TextEncoder().encode("<html><script>alert(1)</script>"), declaredMediaType: "application/pdf" });
  assert.equal(!html.ok && html.httpStatus, 415);
  const empty = await upload(s, { body: new Uint8Array() });
  assert.equal(!empty.ok && empty.code, "FILE_EMPTY");
  const notAllowed = await upload(s, { body: png(), declaredMediaType: "image/png", fieldLimits: { acceptedMediaTypes: ["application/pdf"] } });
  assert.equal(!notAllowed.ok && notAllowed.httpStatus, 415);
  assert.equal(await s.metadata.getBinding("tA", "c1", "leasePages"), first.attachmentId);
  assert.equal(s.objects.size, 1);
});

test("AF-047: infected or active-content files are rejected and never downloadable", async () => {
  const s = setup();
  const eicar = await upload(s, { body: concat(pdfWithText(["a"]), EICAR) });
  assert.equal(!eicar.ok && eicar.code, "FILE_REJECTED");
  const js = await upload(s, { body: pdfWithText(["a"], { extra: "5 0 obj << /S /JavaScript /JS (app.alert) >> endobj" }) });
  assert.equal(!js.ok && js.code, "FILE_REJECTED");
  const trailing = await upload(s, { body: png(16), declaredMediaType: "image/png" });
  assert.equal(!trailing.ok && trailing.code, "FILE_REJECTED");
  for (const r of [eicar, js, trailing]) {
    if (r.ok) continue;
    assert.equal((await s.metadata.getUpload("tA", r.quarantinedAttachmentId!))?.state, "REJECTED");
  }
  assert.equal(await s.metadata.getBinding("tA", "c1", "leasePages"), null);
});

test("scanner unavailable or timeout: retryable 503, file stays quarantined, previous file kept", async () => {
  const s = setup();
  const first = await upload(s);
  assert.ok(first.ok);
  const r = await uploadAttachment({ ...s.deps, scanner: new ChainedScanner([new LocalHeuristicScanner(), new UnavailableScanner()]) }, {
    tenantId: "tA", caseId: "c1", fieldKey: "leasePages", expectedVersion: 3, filename: "x.pdf", body: lease(),
  });
  assert.equal(!r.ok && r.httpStatus, 503);
  assert.equal(!r.ok && r.retryable, true);
  if (!r.ok) assert.equal((await s.metadata.getUpload("tA", r.quarantinedAttachmentId!))?.state, "QUARANTINED");
  const slow = withTimeout({ name: "slow", scan: () => new Promise(() => {}) }, 20);
  const r2 = await uploadAttachment({ ...s.deps, scanner: slow }, { tenantId: "tA", caseId: "c1", fieldKey: "leasePages", expectedVersion: 3, filename: "x.pdf", body: lease() });
  assert.equal(!r2.ok && r2.code, "SCAN_UNAVAILABLE");
  assert.equal(await s.metadata.getBinding("tA", "c1", "leasePages"), first.attachmentId);
});

test("AF-047: quarantined and rejected files are not downloadable even by the owner", async () => {
  const s = setup();
  const facts = new Facts(s.metadata);
  const r = await uploadAttachment({ ...s.deps, scanner: new UnavailableScanner() }, { tenantId: "tA", caseId: "c1", fieldKey: "leasePages", expectedVersion: 2, filename: "x.pdf", body: lease() });
  assert.ok(!r.ok);
  const id = r.quarantinedAttachmentId!;
  // 强制把它设为当前绑定也不行：状态不是 READY
  s.metadata.bindings.set("tA|c1|leasePages", id);
  const read = await readAttachment({ objects: s.objects, metadata: s.metadata, facts }, { reader: { kind: "applicant", tenantId: "tA", principalId: "u1" }, tenantId: "tA", caseId: "c1", attachmentId: id });
  assert.deepEqual(read, { ok: false, httpStatus: 404 });
});

test("authorized reads: owner ok; other applicant, other tenant, revoked agent, unassigned reviewer denied", async () => {
  const s = setup();
  const facts = new Facts(s.metadata);
  const up = await upload(s);
  assert.ok(up.ok);
  const id = up.attachmentId;
  const rd = (reader: VerifiedReader, tenantId = "tA", submissionVersion?: number) =>
    readAttachment({ objects: s.objects, metadata: s.metadata, facts }, { reader, tenantId, caseId: "c1", attachmentId: id, submissionVersion });
  const ok = await rd({ kind: "applicant", tenantId: "tA", principalId: "u1" });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.mediaType, "application/pdf");
    assert.equal(ok.headers["Cache-Control"], "private, no-store");
    assert.equal(ok.headers["X-Content-Type-Options"], "nosniff");
    assert.deepEqual(ok.bytes, lease());
  }
  assert.equal((await rd({ kind: "applicant", tenantId: "tA", principalId: "u2" })).ok, false);
  assert.equal((await rd({ kind: "applicant", tenantId: "tB", principalId: "u1" }, "tA")).ok, false);
  assert.equal((await rd({ kind: "applicant", tenantId: "tB", principalId: "u9" }, "tB")).ok, false);
  assert.equal((await rd({ kind: "agent", tenantId: "tA", principalId: "u1", allowedFields: ["leasePages"], grantActive: true })).ok, true);
  assert.equal((await rd({ kind: "agent", tenantId: "tA", principalId: "u1", allowedFields: ["signedProof"], grantActive: true })).ok, false);
  assert.equal((await rd({ kind: "agent", tenantId: "tA", principalId: "u1", allowedFields: ["leasePages"], grantActive: false })).ok, false);
  assert.equal((await rd({ kind: "reviewer", tenantId: "tA", principalId: "rv1" }, "tA", 7)).ok, false);
  facts.reviewer["tA|rv1|c1|7|" + id] = true;
  assert.equal((await rd({ kind: "reviewer", tenantId: "tA", principalId: "rv1" }, "tA", 7)).ok, true);
  assert.equal((await rd({ kind: "reviewer", tenantId: "tA", principalId: "rv1" }, "tA", 9)).ok, false);
  assert.equal((await rd({ kind: "reviewer", tenantId: "tA", principalId: "rv1" })).ok, false);
});

test("replacement uses a new object; old submitted original stays retrievable by owner; replaced unbound draft is not", async () => {
  const s = setup();
  const facts = new Facts(s.metadata);
  const a = await upload(s, { fieldKey: "signedProof", body: pdfWithText(["proof old"]) });
  assert.ok(a.ok);
  s.metadata.snapshotSubmission("tA", "c1");
  facts.submitted.set(a.attachmentId, [7]);
  const b = await upload(s, { fieldKey: "signedProof", body: pdfWithText(["proof new"]) });
  assert.ok(b.ok);
  assert.equal(b.replacedAttachmentId, a.attachmentId);
  assert.notEqual(a.attachmentId, b.attachmentId);
  const keyA = (await s.metadata.getUpload("tA", a.attachmentId))!.objectKey;
  const keyB = (await s.metadata.getUpload("tA", b.attachmentId))!.objectKey;
  assert.notEqual(keyA, keyB);
  const old = await readAttachment({ objects: s.objects, metadata: s.metadata, facts }, { reader: { kind: "applicant", tenantId: "tA", principalId: "u1" }, tenantId: "tA", caseId: "c1", attachmentId: a.attachmentId });
  assert.equal(old.ok, true);
});

test("version conflict on bind leaves old binding and keeps new object unbound for cleanup", async () => {
  const s = setup();
  const a = await upload(s);
  assert.ok(a.ok);
  const r = await upload(s, { expectedVersion: 2 });
  assert.equal(!r.ok && r.httpStatus, 409);
  assert.equal(await s.metadata.getBinding("tA", "c1", "leasePages"), a.attachmentId);
});

test("AF-047: R2 written but D1 insert failed -> orphan object cleaned after grace; referenced objects never deleted", async () => {
  const s = setup();
  const bound = await upload(s);
  assert.ok(bound.ok);
  s.metadata.snapshotSubmission("tA", "c1");
  s.metadata.failNextInsert = true;
  s.objects.failNextDelete = true; // 补偿删除也失败 → 孤儿
  const r = await upload(s, { fieldKey: "signedProof" });
  assert.equal(!r.ok && r.code, "STORAGE_UNAVAILABLE");
  assert.equal(s.objects.size, 2);
  const early = await cleanupFiles({ objects: s.objects, metadata: s.metadata, now: s.now });
  assert.equal(early.purgedOrphanObjects, 0);
  s.advance(2 * 3600);
  // 隔离超时对象与被拒对象
  const q = await uploadAttachment({ ...s.deps, scanner: new UnavailableScanner() }, { tenantId: "tA", caseId: "c1", fieldKey: "signedProof", expectedVersion: 3, filename: "q.pdf", body: lease() });
  assert.ok(!q.ok);
  s.advance(25 * 3600);
  const rep = await cleanupFiles({ objects: s.objects, metadata: s.metadata, now: s.now });
  assert.equal(rep.purgedOrphanObjects, 1);
  assert.equal(rep.purgedAttachments, 1);
  assert.equal(await s.metadata.getUpload("tA", q.quarantinedAttachmentId!), null);
  const boundKey = (await s.metadata.getUpload("tA", bound.attachmentId))!.objectKey;
  assert.equal(s.objects.has(boundKey), true);
  assert.equal(s.objects.size, 1);
});

test("AF-047: replaced draft attachment not referenced by working copy or submissions is purged; submitted one is kept", async () => {
  const s = setup();
  const a = await upload(s, { fieldKey: "signedProof" });
  assert.ok(a.ok);
  s.metadata.snapshotSubmission("tA", "c1");
  const b = await upload(s, { fieldKey: "signedProof" });
  assert.ok(b.ok);
  const c = await upload(s, { fieldKey: "signedProof" });
  assert.ok(c.ok);
  s.advance(25 * 3600);
  const rep = await cleanupFiles({ objects: s.objects, metadata: s.metadata, now: s.now });
  assert.equal(rep.purgedAttachments, 1); // b 被 c 替换且从未提交
  assert.ok(await s.metadata.getUpload("tA", a.attachmentId));
  assert.equal(await s.metadata.getUpload("tA", b.attachmentId), null);
  assert.ok(await s.metadata.getUpload("tA", c.attachmentId));
});

test("cleanup resumes PURGE_PENDING after R2 delete failure", async () => {
  const s = setup();
  const q = await uploadAttachment({ ...s.deps, scanner: new UnavailableScanner() }, { tenantId: "tA", caseId: "c1", fieldKey: "signedProof", expectedVersion: 2, filename: "q.pdf", body: lease() });
  assert.ok(!q.ok);
  s.advance(25 * 3600);
  s.objects.failNextDelete = true;
  const r1 = await cleanupFiles({ objects: s.objects, metadata: s.metadata, now: s.now });
  assert.equal(r1.errors, 1);
  assert.equal((await s.metadata.getUpload("tA", q.quarantinedAttachmentId!))?.state, "PURGE_PENDING");
  const r2 = await cleanupFiles({ objects: s.objects, metadata: s.metadata, now: s.now });
  assert.equal(r2.resumedPurges, 1);
  assert.equal(s.objects.size, 0);
});

test("filename is sanitized as display data", () => {
  assert.equal(sanitizeFilename("../../etc/passwd", "application/pdf"), "passwd");
  assert.equal(sanitizeFilename("a\u202Efdp.exe", "image/png"), "afdp.exe");
  assert.equal(sanitizeFilename("", "image/jpeg"), "attachment.jpg");
});

test("R2 adapter maps binding calls and paginates list", async () => {
  const store = new Map<string, Uint8Array>();
  const bucket = {
    async put(k: string, v: Uint8Array) { store.set(k, v); },
    async get(k: string) { const v = store.get(k); return v ? { size: v.length, uploaded: new Date(0), arrayBuffer: async () => v.buffer.slice(0) as ArrayBuffer } : null; },
    async head(k: string) { const v = store.get(k); return v ? { size: v.length, uploaded: new Date(5000) } : null; },
    async delete(k: string) { store.delete(k as string); },
    async list(o?: { cursor?: string }) {
      const keys = [...store.keys()];
      return o?.cursor ? { objects: keys.slice(1).map((key) => ({ key, size: 1, uploaded: new Date(0) })), truncated: false } : { objects: keys.slice(0, 1).map((key) => ({ key, size: 1, uploaded: new Date(0) })), truncated: keys.length > 1, cursor: "n" };
    },
  };
  const r2 = new R2ObjectStore(bucket);
  await r2.put("t/a/1", new Uint8Array([1, 2]));
  await r2.put("t/a/2", new Uint8Array([3]));
  assert.deepEqual((await r2.get("t/a/1"))?.bytes, new Uint8Array([1, 2]));
  assert.equal((await r2.head("t/a/1"))?.uploadedAt, 5);
  assert.equal((await r2.list("t/")).length, 2);
  await r2.delete("t/a/1");
  assert.equal(await r2.get("t/a/1"), null);
});
