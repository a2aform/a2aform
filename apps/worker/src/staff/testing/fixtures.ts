// A2A Form · G05 · 测试夹具：虚构机构、人员与合成材料。仅用于本地测试。
import { relocationTemplate } from "../../../../../packages/forms/src/templates.ts";
import { freezeVersion, type PublishEnvironment } from "../../../../../packages/forms/src/index.ts";
import { MemoryFileReader, MemoryStaffStore } from "../memory-store.ts";
import type { Clock, FormRecord, IdGenerator, StaffCaseRecord, StaffPrincipal } from "../ports.ts";

export const T = "t_qingyu";
export const OTHER = "t_other";

export class FakeClock implements Clock {
  t = Date.parse("2026-06-28T09:05:00Z");
  now() { return new Date(this.t); }
  advance(ms: number) { this.t += ms; }
}

export class SeqIds implements IdGenerator {
  n = 0;
  next(prefix: string) { this.n++; return prefix + "_" + String(this.n).padStart(3, "0"); }
}

export const principal = (principalId: string, over: Partial<StaffPrincipal> = {}): StaffPrincipal => ({
  tenantId: T, principalId, channel: "web", csrfValid: true, ...over,
});

export const env: PublishEnvironment = {
  hosts: [{ host: "forms.example.org", verified: true, https: true, tenantMatches: true }],
  canonicalHost: "forms.example.org",
  oauthConfigured: true,
  channelSelfChecks: { mcp: true, a2a: true },
  activeReviewerIds: ["rev_a", "rev_b", "spec_1"],
  activeSpecialistIds: ["spec_1"],
  loginConfigured: true,
};

export function relocationForm(tenantId = T, versions = [3]): FormRecord {
  const draft = relocationTemplate();
  draft.reviewGroup = { defaultReviewerId: "rev_a", specialistId: "spec_1" };
  return {
    tenantId,
    formId: "form_relocation",
    slug: "relocation",
    draft: structuredClone(draft),
    draftRevision: 1,
    versions: versions.map((v) =>
      freezeVersion({ tenantId, draft, draftRevision: 1, previousVersion: v - 1, publishedBy: "editor_1", now: "2026-06-01T00:00:00Z" }),
    ),
    acceptingNew: true,
    channels: { web: true, mcp: true, a2a: true },
    roles: [
      { principalId: "editor_1", role: "EDITOR" },
      { principalId: "rev_a", role: "REVIEWER" },
      { principalId: "rev_b", role: "REVIEWER" },
      { principalId: "spec_1", role: "REVIEWER" },
    ],
    assignerIds: ["manager_1"],
    specialistIds: ["spec_1"],
  };
}

const baseFields = { renterName: "林夏", address: "青屿市松月路18号302室", leaseStart: "2026-06-01", leaseEnd: "2027-05-31", leaseNo: "ZL-2846" };

export function submittedCase(over: Partial<StaffCaseRecord> = {}): StaffCaseRecord {
  return {
    tenantId: T,
    caseId: "c_017",
    formId: "form_relocation",
    slug: "relocation",
    applicantId: "applicant_jia",
    formVersion: 3,
    status: "SUBMITTED",
    version: 7,
    updatedAt: "2026-06-28T09:06:00Z",
    submissions: [
      {
        receiptId: "receipt_017_01",
        version: 7,
        submittedAt: "2026-06-28T09:06:00Z",
        formVersion: 3,
        fields: { ...baseFields },
        attachments: [
          { key: "leasePages", attachmentId: "at_11", fileName: "lease-ZL-2846.pdf", mediaType: "application/pdf", scanStatus: "READY" },
          { key: "signedProof", attachmentId: "at_12", fileName: "proof-ZL-2846.pdf", mediaType: "application/pdf", scanStatus: "READY" },
        ],
        findings: [],
      },
    ],
    assignment: { reviewerId: "rev_a", assignedVersion: 7, assignedAt: "2026-06-28T09:06:00Z" },
    corrections: [],
    history: [],
    workingFields: { renterName: "UNSUBMITTED-EDIT" },
    ...over,
  };
}

export async function setup() {
  const store = new MemoryStaffStore();
  const files = new MemoryFileReader();
  await store.insertForm(relocationForm());
  store.seedCase(submittedCase());
  files.put(T, "c_017", "receipt_017_01", "signedProof", "at_12", "proof-ZL-2846.pdf");
  files.put(T, "c_017", "receipt_017_01", "leasePages", "at_11", "lease-ZL-2846.pdf");
  return { store, files, clock: new FakeClock(), ids: new SeqIds() };
}

/** 模拟申请人补交：新增第二轮正式快照。 */
export function resubmit(c: StaffCaseRecord): StaffCaseRecord {
  const next = structuredClone(c);
  next.submissions.push({
    receiptId: "receipt_017_02",
    version: 11,
    submittedAt: "2026-06-28T09:10:00Z",
    formVersion: 3,
    fields: { ...baseFields },
    attachments: [
      { key: "leasePages", attachmentId: "at_11", fileName: "lease-ZL-2846.pdf", mediaType: "application/pdf", scanStatus: "READY" },
      { key: "signedProof", attachmentId: "at_13", fileName: "proof-ZL-2846-clear.pdf", mediaType: "application/pdf", scanStatus: "READY" },
    ],
    findings: [],
  });
  for (const x of next.corrections) if (x.state === "OPEN") { x.state = "CLOSED"; x.closureKind = "RESUBMITTED"; x.closedAt = "2026-06-28T09:10:00Z"; }
  next.status = "SUBMITTED";
  next.version = 11;
  return next;
}
