import { staffFormInfo } from "../../../../packages/adapters/d1/src/staff-form-info.ts";
// A2A Form · G05 · 审核工作台：待办筛选、正式快照、受限原件、补件、收齐、转派与专员处置。
// 经办人只能访问本机构、分配给自己、已正式提交的申请；只看正式快照，不看未提交的修改。
import { pickText, type Locale } from "../../../../packages/forms/src/model.ts";
import { fail } from "./errors.ts";
import {
  applicantNameFieldKey,
  chooseApplicantName,
  type ApplicantNameLookup,
  type ApplicantNameSource,
} from "./applicant-name.ts";
import type {
  CaseStatus,
  Clock,
  CorrectionRecord,
  FormRecord,
  IdGenerator,
  StaffCaseRecord,
  StaffPrincipal,
  StaffStore,
  SubmissionFileReader,
  SubmissionSnapshot,
} from "./ports.ts";

export type ReviewStatus = "SUBMITTED" | "NEEDS_INFO" | "ACCEPTED";

export interface ReviewDeps {
  store: StaffStore;
  /** Optional source of local account usernames / stored display names for inbox applicant labels. */
  applicantNames?: ApplicantNameLookup;
  files: SubmissionFileReader;
  clock: Clock;
  ids: IdGenerator;
}

export interface InboxFilter {
  slug?: string;
  status?: ReviewStatus;
  todo?: boolean;
  from?: string;
  to?: string;
  caseId?: string;
  cursor?: string;
  limit?: number;
}

export interface InboxItem {
  caseId: string;
  slug: string;
  receiptId: string;
  round: number;
  submittedAt: string;
  reviewStatus: ReviewStatus;
  version: number;
  formVersion: number;
  escalated: boolean;
  needsManualReview: boolean;
  assignedToMe: boolean;
  /** Applicant principal id, returned only to reviewers authorized for the case. */
  applicantId: string;
  /** Human-readable applicant for staff: stored display name, name field answer, local username, or the id. */
  applicantName?: string;
  applicantNameSource?: ApplicantNameSource;
}

const FIELD_KEY = /^[a-z][a-zA-Z0-9_]{0,63}$/;

export function activeCorrection(c: StaffCaseRecord): CorrectionRecord | undefined {
  return [...c.corrections].reverse().find((x) => x.state === "OPEN" || x.state === "ESCALATED");
}

export function isEscalated(c: StaffCaseRecord): boolean {
  return c.corrections.some((x) => x.state === "ESCALATED");
}

/** 经办视图状态：补件后本人尚未重新确认时仍显示 NEEDS_INFO（对应 reviewer_submissions 视图）。 */
export function reviewStatus(c: StaffCaseRecord): ReviewStatus | null {
  if (c.submissions.length === 0) return null;
  if (c.status === "SUBMITTED") return "SUBMITTED";
  if (c.status === "NEEDS_INFO" || c.status === "AWAITING_CONFIRMATION") return "NEEDS_INFO";
  if (c.status === "ACCEPTED") return "ACCEPTED";
  return null; // DRAFT / WITHDRAWN 不进入经办台
}

function hasRole(form: FormRecord, principalId: string, role: "EDITOR" | "REVIEWER"): boolean {
  return form.roles.some((r) => r.principalId === principalId && r.role === role);
}

/** 是否可读：同机构、网页会话、已正式提交、非撤回、当前分配给本人且本人仍是该表有效 REVIEWER；升级期间仅专员。 */
export function canReview(p: StaffPrincipal, c: StaffCaseRecord, form: FormRecord | null): boolean {
  if (!form || p.disabled || p.channel !== "web" || p.tenantId !== c.tenantId || form.tenantId !== c.tenantId) return false;
  if (reviewStatus(c) === null) return false;
  if (!c.assignment || c.assignment.reviewerId !== p.principalId) return false;
  if (!hasRole(form, p.principalId, "REVIEWER")) return false;
  if (isEscalated(c)) {
    const esc = c.corrections.find((x) => x.state === "ESCALATED");
    if (!esc || esc.specialistId !== p.principalId) return false;
  }
  return true;
}

export class ReviewService {
  private deps: ReviewDeps;
  constructor(deps: ReviewDeps) {
    this.deps = deps;
  }

  private requireWeb(p: StaffPrincipal | null): StaffPrincipal {
    if (!p || p.disabled) fail(401, "UNAUTHENTICATED");
    if ((p as StaffPrincipal).channel !== "web") fail(403, "FORBIDDEN");
    return p as StaffPrincipal;
  }

  private async loadVisible(p: StaffPrincipal, caseId: string): Promise<{ c: StaffCaseRecord; form: FormRecord }> {
    const c = await this.deps.store.getCase(p.tenantId, caseId);
    const form = c ? await this.deps.store.getFormBySlug(p.tenantId, c.slug) : null;
    if (!c || !form || !canReview(p, c, form)) fail(404, "NOT_FOUND");
    return { c: c as StaffCaseRecord, form: form as FormRecord };
  }

  async inbox(principal: StaffPrincipal | null, filter: InboxFilter = {}): Promise<{ items: InboxItem[]; nextCursor: string | null }> {
    const p = this.requireWeb(principal);
    const forms = new Map((await this.deps.store.listForms(p.tenantId)).map((f) => [f.slug, f]));
    const all = await this.deps.store.listCases(p.tenantId);
    let rows = all
      .filter((c) => canReview(p, c, forms.get(c.slug) ?? null))
      .map((c) => {
        const last = c.submissions[c.submissions.length - 1]!;
        const rs = reviewStatus(c) as ReviewStatus;
        const escalated = isEscalated(c);
        const form = forms.get(c.slug);
        const locked = form?.versions.find((v) => v.formVersion === c.formVersion) ?? form?.versions[form.versions.length - 1];
        const item: InboxItem & { sortAt: string } = {
          caseId: c.caseId,
          slug: c.slug,
          // Only cases this reviewer may review reach this list (canReview above).
          applicantId: c.applicantId,
          ...(locked ? { form: staffFormInfo(locked.definition, c.slug) } : {}),
          receiptId: last.receiptId,
          round: c.submissions.length,
          submittedAt: last.submittedAt,
          reviewStatus: rs,
          version: c.version,
          formVersion: c.formVersion,
          escalated,
          needsManualReview: last.findings.some((f) => f.code === "REVIEW_REQUIRED" || f.code === "MANUAL_REVIEW_REQUESTED") || Boolean(last.manualReviewReason),
          assignedToMe: true,
          sortAt: last.submittedAt,
        };
        return item;
      });
    if (filter.slug) rows = rows.filter((r) => r.slug === filter.slug);
    if (filter.status) rows = rows.filter((r) => r.reviewStatus === filter.status);
    if (filter.todo) rows = rows.filter((r) => r.reviewStatus === "SUBMITTED");
    if (filter.caseId) rows = rows.filter((r) => r.caseId === filter.caseId);
    if (filter.from) rows = rows.filter((r) => r.submittedAt >= (filter.from as string));
    if (filter.to) rows = rows.filter((r) => r.submittedAt <= (filter.to as string));
    rows.sort((a, b) => (a.sortAt === b.sortAt ? b.caseId.localeCompare(a.caseId) : b.sortAt.localeCompare(a.sortAt)));
    const limit = Math.min(Math.max(filter.limit ?? 20, 1), 100);
    let start = 0;
    if (filter.cursor) {
      const idx = rows.findIndex((r) => r.caseId === filter.cursor);
      if (idx < 0) fail(400, "INVALID_REQUEST");
      start = idx + 1;
    }
    const page = rows.slice(start, start + limit).map(({ sortAt: _sortAt, ...r }) => r);
    await this.labelApplicants(p.tenantId, page, all, forms);
    const nextCursor = start + limit < rows.length ? page[page.length - 1]!.caseId : null;
    return { items: page, nextCursor };
  }

  /**
   * Adds applicantName to inbox items. Called only with items that passed canReview for this
   * reviewer, so names never reach other reviewers, applicants or agents. Every lookup is scoped
   * to the reviewer's tenant.
   */
  private async labelApplicants(
    tenantId: string,
    page: InboxItem[],
    cases: StaffCaseRecord[],
    forms: Map<string, FormRecord>,
  ): Promise<void> {
    if (page.length === 0) return;
    const byId = new Map(cases.filter((c) => c.tenantId === tenantId).map((c) => [c.caseId, c]));
    const ids = [...new Set(page.map((i) => i.applicantId))];
    const lookup = this.deps.applicantNames;
    let usernames = new Map<string, string>();
    let displays = new Map<string, string>();
    if (lookup) {
      try {
        usernames = await lookup.localUsernames(tenantId, ids);
        if (lookup.displayNames) displays = await lookup.displayNames(tenantId, ids);
      } catch {
        // A failed name lookup must not break the inbox; fall back to the remaining sources.
      }
    }
    const keyCache = new Map<string, string | null>();
    for (const item of page) {
      const c = byId.get(item.caseId);
      let formAnswerName: string | null = null;
      if (c) {
        const form = forms.get(c.slug);
        const locked = form?.versions.find((v) => v.formVersion === c.formVersion) ?? form?.versions[form.versions.length - 1];
        if (locked) {
          const ck = c.slug + "@" + locked.formVersion;
          if (!keyCache.has(ck)) keyCache.set(ck, applicantNameFieldKey(locked.definition));
          const key = keyCache.get(ck) ?? null;
          const last = c.submissions[c.submissions.length - 1];
          if (key && last) {
            const v = last.fields[key];
            formAnswerName = typeof v === "string" ? v : null;
          }
        }
      }
      const chosen = chooseApplicantName({
        principalId: item.applicantId,
        displayName: displays.get(item.applicantId) ?? null,
        formAnswerName,
        localUsername: usernames.get(item.applicantId) ?? null,
      });
      item.applicantName = chosen.name;
      item.applicantNameSource = chosen.source;
    }
  }

  private snapshotView(c: StaffCaseRecord, form: FormRecord, s: SubmissionSnapshot, locale: Locale) {
    const def = form.versions.find((v) => v.formVersion === s.formVersion)?.definition ?? form.versions[form.versions.length - 1]?.definition;
    const dl = def?.defaultLanguage ?? "zh-CN";
    const label = (key: string) => {
      const f = def?.fields.find((x) => x.key === key);
      return f ? pickText(f.label, locale, dl) : key;
    };
    return {
      receiptId: s.receiptId,
      version: s.version,
      submittedAt: s.submittedAt,
      formVersion: s.formVersion,
      fields: Object.entries(s.fields).map(([key, value]) => ({ key, label: label(key), value })),
      attachments: s.attachments.map((a) => ({
        key: a.key,
        label: label(a.key),
        attachmentId: a.attachmentId,
        fileName: a.fileName,
        mediaType: a.mediaType,
        readable: a.scanStatus === "READY",
        href: "/api/v1/cases/" + encodeURIComponent(c.caseId) + "/submissions/" + encodeURIComponent(s.receiptId) + "/files/" + encodeURIComponent(a.key),
      })),
      findings: s.findings.map((f) => ({ ...f, label: label(f.key) })),
      manualReviewRequested: Boolean(s.manualReviewReason),
    };
  }

  async submission(principal: StaffPrincipal | null, caseId: string, receiptId: string, locale: Locale = "zh-CN") {
    const p = this.requireWeb(principal);
    const { c, form } = await this.loadVisible(p, caseId);
    const idx = c.submissions.findIndex((s) => s.receiptId === receiptId);
    if (idx < 0) fail(404, "NOT_FOUND");
    const s = c.submissions[idx]!;
    const prev = idx > 0 ? c.submissions[idx - 1] : undefined;
    const changes: { key: string; kind: "field" | "attachment"; before?: unknown; after?: unknown }[] = [];
    if (prev) {
      const keys = new Set([...Object.keys(prev.fields), ...Object.keys(s.fields)]);
      for (const k of keys) if (prev.fields[k] !== s.fields[k]) changes.push({ key: k, kind: "field", before: prev.fields[k], after: s.fields[k] });
      const fileKeys = new Set([...prev.attachments.map((a) => a.key), ...s.attachments.map((a) => a.key)]);
      for (const k of fileKeys) {
        const a = prev.attachments.find((x) => x.key === k);
        const b = s.attachments.find((x) => x.key === k);
        if (a?.attachmentId !== b?.attachmentId) changes.push({ key: k, kind: "attachment", before: a?.fileName, after: b?.fileName });
      }
    }
    const escalated = isEscalated(c);
    const rs = reviewStatus(c) as ReviewStatus;
    const latest = idx === c.submissions.length - 1;
    const lockedDef = form.versions.find((v) => v.formVersion === c.formVersion)?.definition;
    return {
      caseId: c.caseId,
      slug: c.slug,
      status: c.status as CaseStatus,
      reviewStatus: rs,
      version: c.version,
      formVersion: c.formVersion,
      round: idx + 1,
      isLatestRound: latest,
      snapshot: this.snapshotView(c, form, s, locale),
      changes,
      receipts: c.submissions.map((x, i) => ({ receiptId: x.receiptId, round: i + 1, version: x.version, submittedAt: x.submittedAt })),
      corrections: c.corrections.map((x) => ({ ...x })),
      history: c.history.map((h) => ({ ...h })),
      assignee: c.assignment?.reviewerId ?? null,
      escalated,
      correctionKeysAllowed: (lockedDef?.fields ?? []).map((f) => f.key),
      actions: {
        requestCorrection: latest && rs === "SUBMITTED" && !escalated,
        accept: latest && rs === "SUBMITTED" && !escalated,
        resolveException: latest && escalated && c.corrections.find((x) => x.state === "ESCALATED")?.specialistId === p.principalId,
        assign: form.assignerIds.includes(p.principalId),
      },
      acceptanceMeaning: "MATERIALS_COMPLETE_APPROVAL_PENDING",
    };
  }

  /** 受限原件：仅当前可见经办人的网页会话，且文件必须属于该轮正式提交。 */
  async openFile(principal: StaffPrincipal | null, caseId: string, receiptId: string, key: string) {
    const p = this.requireWeb(principal);
    const { c } = await this.loadVisible(p, caseId);
    const s = c.submissions.find((x) => x.receiptId === receiptId);
    const a = s?.attachments.find((x) => x.key === key);
    if (!s || !a) fail(404, "NOT_FOUND");
    if ((a as { scanStatus: string }).scanStatus !== "READY") fail(404, "NOT_FOUND");
    const file = await this.deps.files.read(p.tenantId, caseId, receiptId, key, (a as { attachmentId: string }).attachmentId);
    if (!file) fail(404, "NOT_FOUND");
    await this.deps.store.appendAudit({ tenantId: p.tenantId, actorId: p.principalId, action: "staff.file.read", target: caseId + "/" + receiptId + "/" + key, at: this.deps.clock.now().toISOString(), requestId: "" });
    return file as NonNullable<typeof file>;
  }

  private checkVersion(c: StaffCaseRecord, version: unknown) {
    if (!Number.isInteger(version) || (version as number) < 1) fail(400, "INVALID_REQUEST");
    if (version !== c.version) fail(409, "VERSION_CONFLICT", { currentVersion: c.version });
  }

  async requestCorrection(p: StaffPrincipal, caseId: string, body: { version: number; keys: unknown; reason: unknown }) {
    const { c, form } = await this.loadVisible(p, caseId);
    this.checkVersion(c, body.version);
    if (isEscalated(c)) fail(409, "CORRECTION_ESCALATED");
    if (reviewStatus(c) !== "SUBMITTED") fail(409, "INVALID_STATE");
    const def = form.versions.find((v) => v.formVersion === c.formVersion)?.definition ?? fail(409, "INVALID_STATE");
    const keys = body.keys;
    if (!Array.isArray(keys) || keys.length === 0 || new Set(keys).size !== keys.length || keys.some((k) => typeof k !== "string" || !FIELD_KEY.test(k)))
      fail(400, "INVALID_REQUEST");
    const allowed = new Set((def as { fields: { key: string }[] }).fields.map((f) => f.key));
    const bad = (keys as string[]).filter((k) => !allowed.has(k));
    if (bad.length) fail(422, "FIELD_NOT_ALLOWED", { keys: bad });
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!reason || reason.length > 1000) fail(400, "INVALID_REQUEST");
    const now = this.deps.clock.now().toISOString();
    const last = c.submissions[c.submissions.length - 1]!;
    const previousAssignee = c.assignment?.reviewerId;
    const next: StaffCaseRecord = structuredClone(c);
    next.corrections.push({
      correctionId: this.deps.ids.next("cr"),
      sourceVersion: last.version,
      keys: [...(keys as string[])],
      reason,
      reviewerId: p.principalId,
      state: "OPEN",
      createdAt: now,
      round: c.submissions.length,
    });
    next.status = "NEEDS_INFO";
    next.version = c.version + 1;
    next.updatedAt = now;
    next.history.push({ at: now, actorId: p.principalId, action: "correction.requested", reason, version: next.version });
    if (!(await this.deps.store.replaceCase(next, c.version, previousAssignee))) fail(409, "VERSION_CONFLICT");
    await this.deps.store.enqueueOutbox({ tenantId: p.tenantId, kind: "correction.requested", caseId });
    await this.deps.store.appendAudit({ tenantId: p.tenantId, actorId: p.principalId, action: "correction.requested", target: caseId, at: now, requestId: "" });
    return this.result(next);
  }

  async accept(p: StaffPrincipal, caseId: string, body: { version: number }) {
    const { c } = await this.loadVisible(p, caseId);
    this.checkVersion(c, body.version);
    if (isEscalated(c)) fail(409, "CORRECTION_ESCALATED");
    if (reviewStatus(c) !== "SUBMITTED") fail(409, "INVALID_STATE");
    const now = this.deps.clock.now().toISOString();
    const next: StaffCaseRecord = structuredClone(c);
    next.status = "ACCEPTED";
    next.version = c.version + 1;
    next.updatedAt = now;
    next.history.push({ at: now, actorId: p.principalId, action: "materials.complete", version: next.version });
    if (!(await this.deps.store.replaceCase(next, c.version, c.assignment?.reviewerId))) fail(409, "VERSION_CONFLICT");
    await this.deps.store.enqueueOutbox({ tenantId: p.tenantId, kind: "materials.complete", caseId });
    await this.deps.store.appendAudit({ tenantId: p.tenantId, actorId: p.principalId, action: "materials.complete", target: caseId, at: now, requestId: "" });
    return { ...this.result(next), acceptanceMeaning: "MATERIALS_COMPLETE_APPROVAL_PENDING" };
  }

  /** 转派：仅有分派权限的管理者；目标须为该表有效 REVIEWER；原经办人立即失权；升级期间不可转派。 */
  async assign(principal: StaffPrincipal | null, caseId: string, body: { reviewerId: unknown; version: unknown; reason: unknown }) {
    const p = this.requireWeb(principal);
    const c = await this.deps.store.getCase(p.tenantId, caseId);
    const form = c ? await this.deps.store.getFormBySlug(p.tenantId, c.slug) : null;
    if (!c || !form || c.submissions.length === 0 || reviewStatus(c) === null) fail(404, "NOT_FOUND");
    if (!form!.assignerIds.includes(p.principalId)) fail(403, "FORBIDDEN");
    this.checkVersion(c as StaffCaseRecord, body.version);
    if (isEscalated(c as StaffCaseRecord)) fail(409, "CORRECTION_ESCALATED");
    const target = typeof body.reviewerId === "string" ? body.reviewerId : "";
    if (!target || !hasRole(form as FormRecord, target, "REVIEWER")) fail(422, "ASSIGNEE_INVALID");
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!reason || reason.length > 1000) fail(400, "INVALID_REQUEST");
    const cur = c as StaffCaseRecord;
    const now = this.deps.clock.now().toISOString();
    const next: StaffCaseRecord = structuredClone(cur);
    const from = cur.assignment?.reviewerId;
    next.assignment = { reviewerId: target, assignedVersion: cur.submissions[cur.submissions.length - 1]!.version, assignedAt: now };
    next.version = cur.version + 1;
    next.updatedAt = now;
    next.history.push({ at: now, actorId: p.principalId, action: "case.assigned", fromReviewerId: from, toReviewerId: target, reason, version: next.version });
    if (!(await this.deps.store.replaceCase(next, cur.version, from))) fail(409, "VERSION_CONFLICT");
    await this.deps.store.appendAudit({ tenantId: p.tenantId, actorId: p.principalId, action: "case.assigned", target: caseId, at: now, requestId: "" });
    return { caseId, assignee: target, previousAssignee: from ?? null, version: next.version };
  }

  /** 专员处置：仅当前受派且匹配的专员；关闭例外后案件保持 SUBMITTED，仍需经办收齐。 */
  async resolveException(principal: StaffPrincipal | null, caseId: string, body: { version: unknown; correctionId: unknown; note: unknown }) {
    const p = this.requireWeb(principal);
    const { c, form } = await this.loadVisible(p, caseId);
    if (!form.specialistIds.includes(p.principalId)) fail(403, "FORBIDDEN");
    this.checkVersion(c, body.version);
    const esc = c.corrections.find((x) => x.state === "ESCALATED");
    if (!esc || c.status !== "SUBMITTED") fail(409, "INVALID_STATE");
    if ((esc as CorrectionRecord).specialistId !== p.principalId) fail(404, "NOT_FOUND");
    if (body.correctionId !== (esc as CorrectionRecord).correctionId) fail(409, "INVALID_STATE");
    const note = typeof body.note === "string" ? body.note.trim() : "";
    if (!note || note.length > 1000) fail(400, "INVALID_REQUEST");
    const now = this.deps.clock.now().toISOString();
    const next: StaffCaseRecord = structuredClone(c);
    const target = next.corrections.find((x) => x.correctionId === (esc as CorrectionRecord).correctionId) as CorrectionRecord;
    target.state = "CLOSED";
    target.closedAt = now;
    target.closureKind = "SPECIALIST_RESOLVED";
    target.resolutionNote = note;
    next.status = "SUBMITTED";
    next.version = c.version + 1;
    next.updatedAt = now;
    // 例外解决后回到默认经办人继续常规审核。
    const fallback = form.draft?.reviewGroup?.defaultReviewerId ?? form.roles.find((r) => r.role === "REVIEWER")?.principalId;
    if (fallback) next.assignment = { reviewerId: fallback, assignedVersion: c.submissions[c.submissions.length - 1]!.version, assignedAt: now };
    next.history.push({ at: now, actorId: p.principalId, action: "exception.resolved", reason: note, version: next.version });
    if (!(await this.deps.store.replaceCase(next, c.version, c.assignment?.reviewerId))) fail(409, "VERSION_CONFLICT");
    await this.deps.store.appendAudit({ tenantId: p.tenantId, actorId: p.principalId, action: "exception.resolved", target: caseId, at: now, requestId: "" });
    return this.result(next);
  }

  private result(c: StaffCaseRecord) {
    const open = activeCorrection(c);
    return {
      caseId: c.caseId,
      formVersion: c.formVersion,
      status: c.status,
      version: c.version,
      receipts: c.submissions.map((s) => ({ receiptId: s.receiptId, version: s.version, submittedAt: s.submittedAt })),
      ...(open ? { correction: { correctionId: open.correctionId, keys: open.keys, reason: open.reason, state: open.state } } : {}),
      updatedAt: c.updatedAt,
    };
  }
}
