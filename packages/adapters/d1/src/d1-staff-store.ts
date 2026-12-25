import type { D1Database } from "./d1-client.ts";
import type { Channels, FormDraft, PublishedVersion } from "../../../../packages/forms/src/model.ts";
import type {
  AuditEntry,
  CaseStatus,
  CorrectionRecord,
  FormRecord,
  IdempotencyRecord,
  SnapshotAttachment,
  StaffCaseRecord,
  StaffStore,
  SubmissionSnapshot,
} from "../../../../apps/worker/src/staff/ports.ts";
import type { ApplicantNameLookup } from "../../../../apps/worker/src/staff/applicant-name.ts";

/** True when a D1 error is a uniqueness violation on the forms table (duplicate slug or form id). */
function isFormsUniqueViolation(e: unknown): boolean {
  const parts: string[] = [];
  let cur: unknown = e;
  for (let depth = 0; cur && depth < 5; depth++) {
    if (cur instanceof Error) {
      parts.push(cur.message);
      cur = (cur as { cause?: unknown }).cause;
    } else {
      parts.push(String(cur));
      break;
    }
  }
  return /UNIQUE constraint failed:\s*forms\.(tenant_id,\s*forms\.)?(slug|form_id)/i.test(parts.join(" "));
}

/**
 * D1-backed StaffStore for G05 (admin form publishing + reviewer inbox/snapshots/corrections/accept).
 * Shares the same D1 database tables as G03's D1CaseRepository so applicant submissions appear
 * immediately in the reviewer inbox and reviewer corrections/accepts update the live case.
 */
export class D1StaffStore implements StaffStore, ApplicantNameLookup {
  readonly #db: D1Database;

  constructor(db: D1Database) {
    this.#db = db;
  }

  private async hydrateForm(row: {
    tenant_id: string;
    form_id: string;
    slug: string;
    enabled: number;
    mcp_enabled: number;
    a2a_enabled: number;
  }): Promise<FormRecord> {
    const [draftRow, verRows, roleRows, policyRow] = await Promise.all([
      this.#db
        .prepare("SELECT draft_version, definition_json FROM form_drafts WHERE tenant_id = ?1 AND form_id = ?2")
        .bind(row.tenant_id, row.form_id)
        .first<{ draft_version: number; definition_json: string }>(),
      this.#db
        .prepare("SELECT form_version, definition_json, published_at FROM form_versions WHERE tenant_id = ?1 AND form_id = ?2 ORDER BY form_version ASC")
        .bind(row.tenant_id, row.form_id)
        .all<{ form_version: number; definition_json: string; published_at: number }>(),
      this.#db
        .prepare("SELECT principal_id, role FROM form_roles WHERE tenant_id = ?1 AND form_id = ?2")
        .bind(row.tenant_id, row.form_id)
        .all<{ principal_id: string; role: string }>(),
      this.#db
        .prepare("SELECT default_reviewer_id, default_specialist_id FROM form_routing_policies WHERE tenant_id = ?1 AND form_id = ?2")
        .bind(row.tenant_id, row.form_id)
        .first<{ default_reviewer_id: string; default_specialist_id: string }>(),
    ]);

    const versions: PublishedVersion[] = (verRows.results ?? []).map((v) => {
      const def = JSON.parse(v.definition_json) as FormDraft;
      return {
        tenantId: row.tenant_id,
        slug: row.slug,
        formVersion: v.form_version,
        draftRevision: v.form_version,
        definition: def,
        publishedAt: new Date(v.published_at * 1000).toISOString(),
        publishedBy: "system",
      };
    });

    const fallbackDraft = (versions[versions.length - 1]?.definition ?? {
      slug: row.slug,
      title: { "zh-CN": row.slug, en: row.slug, ja: row.slug, es: row.slug },
      recipient: { "zh-CN": "", en: "", ja: "", es: "" },
      purpose: { "zh-CN": "", en: "", ja: "", es: "" },
      defaultLanguage: "zh-CN",
      auth: "organization",
      allowManualReview: true,
      fields: [],
      rules: [],
      defaultReviewerId: policyRow?.default_reviewer_id ?? "",
      defaultSpecialistId: policyRow?.default_specialist_id ?? "",
    }) as FormDraft;

    const draft = draftRow ? (JSON.parse(draftRow.definition_json) as FormDraft) : fallbackDraft;
    const roles = (roleRows.results ?? [])
      .filter((r): r is { principal_id: string; role: "EDITOR" | "REVIEWER" } => r.role === "EDITOR" || r.role === "REVIEWER")
      .map((r) => ({ principalId: r.principal_id, role: r.role }));
    const specialistIds = (roleRows.results ?? [])
      .filter((r) => r.role === "SPECIALIST")
      .map((r) => r.principal_id);
    if (policyRow?.default_specialist_id && !specialistIds.includes(policyRow.default_specialist_id)) {
      specialistIds.push(policyRow.default_specialist_id);
    }

    return {
      tenantId: row.tenant_id,
      formId: row.form_id,
      slug: row.slug,
      draft,
      draftRevision: draftRow?.draft_version ?? 1,
      versions,
      acceptingNew: row.enabled === 1,
      channels: { web: true, mcp: row.mcp_enabled === 1, a2a: row.a2a_enabled === 1 },
      roles,
      assignerIds: roles.filter((r) => r.role === "EDITOR").map((r) => r.principalId),
      specialistIds,
    };
  }

  async getFormBySlug(tenantId: string, slug: string): Promise<FormRecord | null> {
    const row = await this.#db
      .prepare("SELECT tenant_id, form_id, slug, enabled, mcp_enabled, a2a_enabled FROM forms WHERE tenant_id = ?1 AND slug = ?2")
      .bind(tenantId, slug)
      .first<{ tenant_id: string; form_id: string; slug: string; enabled: number; mcp_enabled: number; a2a_enabled: number }>();
    return row ? this.hydrateForm(row) : null;
  }

  async listForms(tenantId: string): Promise<FormRecord[]> {
    const res = await this.#db
      .prepare("SELECT tenant_id, form_id, slug, enabled, mcp_enabled, a2a_enabled FROM forms WHERE tenant_id = ?1 ORDER BY slug ASC")
      .bind(tenantId)
      .all<{ tenant_id: string; form_id: string; slug: string; enabled: number; mcp_enabled: number; a2a_enabled: number }>();
    return Promise.all((res.results ?? []).map((r) => this.hydrateForm(r)));
  }

  async insertForm(form: FormRecord): Promise<boolean> {
    const existing = await this.getFormBySlug(form.tenantId, form.slug);
    if (existing) return false;
    const now = Math.floor(Date.now() / 1000);
    const updater = form.roles[0]?.principalId ?? "system";
    try {
      await this.#db.batch([
      this.#db
        .prepare("INSERT INTO forms (tenant_id, form_id, slug, enabled, mcp_enabled, a2a_enabled) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
        .bind(form.tenantId, form.formId, form.slug, form.acceptingNew ? 1 : 0, form.channels.mcp ? 1 : 0, form.channels.a2a ? 1 : 0),
      this.#db
        .prepare("INSERT INTO form_drafts (tenant_id, form_id, draft_version, definition_json, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
        .bind(form.tenantId, form.formId, form.draftRevision, JSON.stringify(form.draft), updater, now),
      ]);
    } catch (e) {
      // The existence check above and the insert are not atomic: a concurrent create of the same slug
      // can pass the check and then hit UNIQUE (tenant_id, slug) or the (tenant_id, form_id) primary key.
      // Report it like the pre-check (false -> 409 FORM_EXISTS) instead of letting it become a 500.
      if (isFormsUniqueViolation(e)) return false;
      throw e;
    }
    for (const r of form.roles) {
      await this.#db
        .prepare("INSERT OR IGNORE INTO form_roles (tenant_id, form_id, principal_id, role) VALUES (?1, ?2, ?3, ?4)")
        .bind(form.tenantId, form.formId, r.principalId, r.role)
        .run();
    }
    return true;
  }

  async saveDraft(tenantId: string, slug: string, expectedRevision: number, draft: FormDraft): Promise<boolean> {
    const form = await this.getFormBySlug(tenantId, slug);
    if (!form) return false;
    const now = Math.floor(Date.now() / 1000);
    const res = await this.#db
      .prepare(
        "UPDATE form_drafts SET draft_version = ?4, definition_json = ?5, updated_at = ?6 WHERE tenant_id = ?1 AND form_id = ?2 AND draft_version = ?3",
      )
      .bind(tenantId, form.formId, expectedRevision, expectedRevision + 1, JSON.stringify(draft), now)
      .run();
    return Number(res.meta?.changes ?? 0) === 1;
  }

  async appendVersion(
    tenantId: string,
    slug: string,
    expectedLatest: number,
    version: PublishedVersion,
    channels: Channels,
  ): Promise<boolean> {
    const form = await this.getFormBySlug(tenantId, slug);
    if (!form) return false;
    const latest = form.versions[form.versions.length - 1]?.formVersion ?? 0;
    if (latest !== expectedLatest) return false;
    const now = Math.floor(Date.now() / 1000);
    const manifestPayload = version.definition;
    await this.#db.batch([
      this.#db
        .prepare("INSERT INTO form_versions (tenant_id, form_id, form_version, definition_json, published_at) VALUES (?1, ?2, ?3, ?4, ?5)")
        .bind(tenantId, form.formId, version.formVersion, JSON.stringify(manifestPayload), now),
      this.#db
        .prepare("UPDATE forms SET enabled = 1, mcp_enabled = ?3, a2a_enabled = ?4 WHERE tenant_id = ?1 AND form_id = ?2")
        .bind(tenantId, form.formId, channels.mcp ? 1 : 0, channels.a2a ? 1 : 0),
    ]);
    // 发布时把定义中的审核组登记为该表单的 REVIEWER / SPECIALIST 角色，
    // 否则新建表单提交后的案件分配会因 form_roles 外键失败。只新增，不删除既有角色。
    const group = version.definition.reviewGroup;
    const roleRows: Array<[string, string]> = [];
    if (group?.defaultReviewerId) roleRows.push([group.defaultReviewerId, "REVIEWER"]);
    if (group?.specialistId) roleRows.push([group.specialistId, "REVIEWER"], [group.specialistId, "SPECIALIST"]);
    for (const [principalId, role] of roleRows) {
      const exists = await this.#db
        .prepare("SELECT 1 AS ok FROM principals WHERE tenant_id = ?1 AND principal_id = ?2")
        .bind(tenantId, principalId)
        .first<{ ok: number }>();
      if (!exists) continue;
      await this.#db
        .prepare("INSERT OR IGNORE INTO form_roles (tenant_id, form_id, principal_id, role) VALUES (?1, ?2, ?3, ?4)")
        .bind(tenantId, form.formId, principalId, role)
        .run();
    }
    return true;
  }

  async setRuntime(
    tenantId: string,
    slug: string,
    patch: { acceptingNew?: boolean; channels?: Partial<Channels> },
  ): Promise<boolean> {
    const form = await this.getFormBySlug(tenantId, slug);
    if (!form) return false;
    const enabled = patch.acceptingNew !== undefined ? (patch.acceptingNew ? 1 : 0) : form.acceptingNew ? 1 : 0;
    const mcp = patch.channels?.mcp !== undefined ? (patch.channels.mcp ? 1 : 0) : form.channels.mcp ? 1 : 0;
    const a2a = patch.channels?.a2a !== undefined ? (patch.channels.a2a ? 1 : 0) : form.channels.a2a ? 1 : 0;
    const res = await this.#db
      .prepare("UPDATE forms SET enabled = ?3, mcp_enabled = ?4, a2a_enabled = ?5 WHERE tenant_id = ?1 AND form_id = ?2")
      .bind(tenantId, form.formId, enabled, mcp, a2a)
      .run();
    return Number(res.meta?.changes ?? 0) === 1;
  }

  private async hydrateCase(row: {
    tenant_id: string;
    case_id: string;
    form_id: string;
    slug: string;
    applicant_id: string;
    form_version: number;
    status: CaseStatus;
    version: number;
    updated_at: number;
  }): Promise<StaffCaseRecord> {
    const [subRows, subFileRows, assignRow, corrRows] = await Promise.all([
      this.#db
        .prepare(
          "SELECT version, receipt_id, snapshot_json, submitted_at FROM submissions WHERE tenant_id = ?1 AND case_id = ?2 ORDER BY version ASC",
        )
        .bind(row.tenant_id, row.case_id)
        .all<{ version: number; receipt_id: string; snapshot_json: string; submitted_at: number }>(),
      this.#db
        .prepare(
          `SELECT sf.version, sf.field_key, sf.attachment_id, u.filename, u.media_type, u.state
           FROM submission_files sf
           JOIN uploads u ON u.tenant_id = sf.tenant_id AND u.attachment_id = sf.attachment_id
           WHERE sf.tenant_id = ?1 AND sf.case_id = ?2`,
        )
        .bind(row.tenant_id, row.case_id)
        .all<{ version: number; field_key: string; attachment_id: string; filename: string; media_type: string; state: string }>(),
      this.#db
        .prepare("SELECT reviewer_id, assigned_at FROM case_assignments WHERE tenant_id = ?1 AND case_id = ?2")
        .bind(row.tenant_id, row.case_id)
        .first<{ reviewer_id: string; assigned_at: number }>(),
      this.#db
        .prepare(
          `SELECT correction_id, source_version, keys_json, reason, reviewer_id, state, specialist_id, created_at
           FROM corrections WHERE tenant_id = ?1 AND case_id = ?2 ORDER BY created_at ASC`,
        )
        .bind(row.tenant_id, row.case_id)
        .all<{
          correction_id: string;
          source_version: number;
          keys_json: string;
          reason: string;
          reviewer_id: string;
          state: "OPEN" | "CLOSED" | "ESCALATED";
          specialist_id: string | null;
          created_at: number;
        }>(),
    ]);

    const filesByVer = new Map<number, SnapshotAttachment[]>();
    for (const f of subFileRows.results ?? []) {
      const list = filesByVer.get(f.version) ?? [];
      list.push({
        key: f.field_key,
        attachmentId: f.attachment_id,
        fileName: f.filename,
        mediaType: f.media_type,
        scanStatus: f.state === "READY" ? "READY" : "QUARANTINED",
      });
      filesByVer.set(f.version, list);
    }

    const submissions: SubmissionSnapshot[] = (subRows.results ?? []).map((s) => {
      const snap = JSON.parse(s.snapshot_json || "{}") as {
        fields?: Record<string, string | number | boolean>;
        findings?: Array<{ key: string; code: string; severity: string }>;
        manualReviewReason?: "alternativeUnavailable" | null;
      };
      return {
        receiptId: s.receipt_id,
        version: s.version,
        submittedAt: new Date(s.submitted_at * 1000).toISOString(),
        formVersion: row.form_version,
        fields: snap.fields ?? {},
        attachments: filesByVer.get(s.version) ?? [],
        findings: Array.isArray(snap.findings) ? snap.findings.map((f) => ({ key: f.key, code: f.code, severity: (String(f.severity || "").toLowerCase() === "warning" ? "warning" : "blocking") as "blocking" | "warning" })) : [],
        manualReviewReason: snap.manualReviewReason ?? undefined,
      };
    });

    const corrections: CorrectionRecord[] = (corrRows.results ?? []).map((c, idx) => ({
      correctionId: c.correction_id,
      sourceVersion: c.source_version,
      keys: JSON.parse(c.keys_json) as string[],
      reason: c.reason,
      reviewerId: c.reviewer_id,
      state: c.state,
      specialistId: c.specialist_id ?? undefined,
      createdAt: new Date(c.created_at * 1000).toISOString(),
      round: idx + 1,
    }));

    return {
      tenantId: row.tenant_id,
      caseId: row.case_id,
      formId: row.form_id,
      slug: row.slug,
      applicantId: row.applicant_id,
      formVersion: row.form_version,
      status: row.status,
      version: row.version,
      updatedAt: new Date(row.updated_at * 1000).toISOString(),
      submissions,
      assignment: assignRow
        ? {
            reviewerId: assignRow.reviewer_id,
            assignedAt: new Date(assignRow.assigned_at * 1000).toISOString(),
            assignedVersion: row.version,
          }
        : undefined,
      corrections,
      history: [],
    };
  }

  /**
   * Round 20: local account usernames (migration 0006) for applicants of one tenant, used only to
   * label the staff inbox. Always filtered by tenant_id. Deployments without the table get none.
   */
  async localUsernames(tenantId: string, principalIds: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const ids = [...new Set(principalIds)].filter((x) => typeof x === "string" && x);
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      const marks = chunk.map((_, j) => "?" + (j + 2)).join(", ");
      try {
        const res = await this.#db
          .prepare(
            `SELECT principal_id, username FROM local_accounts
             WHERE tenant_id = ?1 AND principal_id IN (${marks})
             ORDER BY (disabled_at IS NOT NULL) ASC, username ASC`,
          )
          .bind(tenantId, ...chunk)
          .all<{ principal_id: string; username: string }>();
        for (const r of res.results ?? []) if (!out.has(r.principal_id)) out.set(r.principal_id, r.username);
      } catch (err) {
        if (/no such table/i.test(String((err as Error)?.message ?? err))) return out;
        throw err;
      }
    }
    return out;
  }

  async listCases(tenantId: string): Promise<StaffCaseRecord[]> {
    const res = await this.#db
      .prepare(
        `SELECT c.tenant_id, c.case_id, c.form_id, f.slug, c.applicant_id, c.form_version, c.status, c.version, c.updated_at
         FROM cases c
         JOIN forms f ON f.tenant_id = c.tenant_id AND f.form_id = c.form_id
         WHERE c.tenant_id = ?1
           AND EXISTS (SELECT 1 FROM submissions s WHERE s.tenant_id = c.tenant_id AND s.case_id = c.case_id)
         ORDER BY c.updated_at DESC`,
      )
      .bind(tenantId)
      .all<{
        tenant_id: string;
        case_id: string;
        form_id: string;
        slug: string;
        applicant_id: string;
        form_version: number;
        status: CaseStatus;
        version: number;
        updated_at: number;
      }>();
    const rows = res.results ?? [];
    if (!rows.length) return [];
    // Batch-load related rows for the tenant (5 queries total) instead of 4 queries per case,
    // which made every inbox page take seconds once a few hundred cases existed.
    const [subAll, fileAll, assignAll, corrAll] = await Promise.all([
      this.#db
        .prepare(
          "SELECT case_id, version, receipt_id, snapshot_json, submitted_at FROM submissions WHERE tenant_id = ?1 ORDER BY case_id ASC, version ASC",
        )
        .bind(tenantId)
        .all<{ case_id: string; version: number; receipt_id: string; snapshot_json: string; submitted_at: number }>(),
      this.#db
        .prepare(
          `SELECT sf.case_id, sf.version, sf.field_key, sf.attachment_id, u.filename, u.media_type, u.state
           FROM submission_files sf
           JOIN uploads u ON u.tenant_id = sf.tenant_id AND u.attachment_id = sf.attachment_id
           WHERE sf.tenant_id = ?1`,
        )
        .bind(tenantId)
        .all<{ case_id: string; version: number; field_key: string; attachment_id: string; filename: string; media_type: string; state: string }>(),
      this.#db
        .prepare("SELECT case_id, reviewer_id, assigned_at FROM case_assignments WHERE tenant_id = ?1")
        .bind(tenantId)
        .all<{ case_id: string; reviewer_id: string; assigned_at: number }>(),
      this.#db
        .prepare(
          `SELECT case_id, correction_id, source_version, keys_json, reason, reviewer_id, state, specialist_id, created_at
           FROM corrections WHERE tenant_id = ?1 ORDER BY case_id ASC, created_at ASC`,
        )
        .bind(tenantId)
        .all<{
          case_id: string;
          correction_id: string;
          source_version: number;
          keys_json: string;
          reason: string;
          reviewer_id: string;
          state: "OPEN" | "CLOSED" | "ESCALATED";
          specialist_id: string | null;
          created_at: number;
        }>(),
    ]);
    const group = <T extends { case_id: string }>(items: T[] | undefined) => {
      const m = new Map<string, T[]>();
      for (const it of items ?? []) {
        const list = m.get(it.case_id) ?? [];
        list.push(it);
        m.set(it.case_id, list);
      }
      return m;
    };
    const subsBy = group(subAll.results);
    const filesBy = group(fileAll.results);
    const corrBy = group(corrAll.results);
    const assignBy = new Map((assignAll.results ?? []).map((a) => [a.case_id, a]));
    return rows.map((row) => {
      const filesByVer = new Map<number, SnapshotAttachment[]>();
      for (const f of filesBy.get(row.case_id) ?? []) {
        const list = filesByVer.get(f.version) ?? [];
        list.push({
          key: f.field_key,
          attachmentId: f.attachment_id,
          fileName: f.filename,
          mediaType: f.media_type,
          scanStatus: f.state === "READY" ? "READY" : "QUARANTINED",
        });
        filesByVer.set(f.version, list);
      }
      const submissions: SubmissionSnapshot[] = (subsBy.get(row.case_id) ?? []).map((s) => {
        const snap = JSON.parse(s.snapshot_json || "{}") as {
          fields?: Record<string, string | number | boolean>;
          findings?: Array<{ key: string; code: string; severity: string }>;
          manualReviewReason?: "alternativeUnavailable" | null;
        };
        return {
          receiptId: s.receipt_id,
          version: s.version,
          submittedAt: new Date(s.submitted_at * 1000).toISOString(),
          formVersion: row.form_version,
          fields: snap.fields ?? {},
          attachments: filesByVer.get(s.version) ?? [],
          findings: Array.isArray(snap.findings)
            ? snap.findings.map((f) => ({
                key: f.key,
                code: f.code,
                severity: (String(f.severity || "").toLowerCase() === "warning" ? "warning" : "blocking") as "blocking" | "warning",
              }))
            : [],
          manualReviewReason: snap.manualReviewReason ?? undefined,
        };
      });
      const corrections: CorrectionRecord[] = (corrBy.get(row.case_id) ?? []).map((c, idx) => ({
        correctionId: c.correction_id,
        sourceVersion: c.source_version,
        keys: JSON.parse(c.keys_json) as string[],
        reason: c.reason,
        reviewerId: c.reviewer_id,
        state: c.state,
        specialistId: c.specialist_id ?? undefined,
        createdAt: new Date(c.created_at * 1000).toISOString(),
        round: idx + 1,
      }));
      const assignRow = assignBy.get(row.case_id);
      return {
        tenantId: row.tenant_id,
        caseId: row.case_id,
        formId: row.form_id,
        slug: row.slug,
        applicantId: row.applicant_id,
        formVersion: row.form_version,
        status: row.status,
        version: row.version,
        updatedAt: new Date(row.updated_at * 1000).toISOString(),
        submissions,
        assignment: assignRow
          ? {
              reviewerId: assignRow.reviewer_id,
              assignedAt: new Date(assignRow.assigned_at * 1000).toISOString(),
              assignedVersion: row.version,
            }
          : undefined,
        corrections,
        history: [],
      };
    });
  }

  async getCase(tenantId: string, caseId: string): Promise<StaffCaseRecord | null> {
    const row = await this.#db
      .prepare(
        `SELECT c.tenant_id, c.case_id, c.form_id, f.slug, c.applicant_id, c.form_version, c.status, c.version, c.updated_at
         FROM cases c
         JOIN forms f ON f.tenant_id = c.tenant_id AND f.form_id = c.form_id
         WHERE c.tenant_id = ?1 AND c.case_id = ?2`,
      )
      .bind(tenantId, caseId)
      .first<{
        tenant_id: string;
        case_id: string;
        form_id: string;
        slug: string;
        applicant_id: string;
        form_version: number;
        status: CaseStatus;
        version: number;
        updated_at: number;
      }>();
    return row ? this.hydrateCase(row) : null;
  }

  async replaceCase(
    record: StaffCaseRecord,
    expectedVersion: number,
    expectedAssignee: string | undefined,
  ): Promise<boolean> {
    const curAssign = await this.#db
      .prepare("SELECT reviewer_id FROM case_assignments WHERE tenant_id = ?1 AND case_id = ?2")
      .bind(record.tenantId, record.caseId)
      .first<{ reviewer_id: string }>();
    if ((curAssign?.reviewer_id ?? undefined) !== expectedAssignee) return false;

    const now = Math.floor(Date.now() / 1000);
    const upd = await this.#db
      .prepare(
        "UPDATE cases SET status = ?4, version = ?5, updated_at = ?6 WHERE tenant_id = ?1 AND case_id = ?2 AND version = ?3",
      )
      .bind(record.tenantId, record.caseId, expectedVersion, record.status, record.version, now)
      .run();
    if (Number(upd.meta?.changes ?? 0) !== 1) return false;

    if (record.assignment) {
      const assignedVer =
        record.assignment.assignedVersion ??
        record.submissions[record.submissions.length - 1]?.version ??
        record.version;
      await this.#db
        .prepare(
          `INSERT INTO case_assignments (tenant_id, case_id, form_id, reviewer_id, role, assigned_version, assigned_at)
           VALUES (?1, ?2, ?3, ?4, 'REVIEWER', ?5, ?6)
           ON CONFLICT(tenant_id, case_id) DO UPDATE SET reviewer_id = excluded.reviewer_id, assigned_version = excluded.assigned_version, assigned_at = excluded.assigned_at`,
        )
        .bind(record.tenantId, record.caseId, record.formId, record.assignment.reviewerId, assignedVer, now)
        .run();
    }
    for (const corr of record.corrections) {
      if (corr.state === "CLOSED") {
        const closedSec = corr.closedAt ? Math.floor(Date.parse(corr.closedAt) / 1000) : now;
        await this.#db
          .prepare(
            `UPDATE corrections
             SET state = 'CLOSED', closed_at = COALESCE(closed_at, ?4), closure_kind = COALESCE(?5, closure_kind), resolution_note = COALESCE(?6, resolution_note)
             WHERE tenant_id = ?1 AND case_id = ?2 AND correction_id = ?3`,
          )
          .bind(record.tenantId, record.caseId, corr.correctionId, closedSec, corr.closureKind ?? null, corr.resolutionNote ?? null)
          .run();
      }
    }
    return true;
  }

  async getIdempotency(scope: string): Promise<IdempotencyRecord | null> {
    const row = await this.#db
      .prepare("SELECT fingerprint, status, body_json, expires_at FROM staff_idempotency WHERE scope = ?1")
      .bind(scope)
      .first<{ fingerprint: string; status: number; body_json: string; expires_at: number }>();
    if (!row) return null;
    return {
      fingerprint: row.fingerprint,
      status: row.status,
      body: JSON.parse(row.body_json),
      expiresAt: row.expires_at,
    };
  }

  async putIdempotency(scope: string, record: IdempotencyRecord): Promise<void> {
    await this.#db
      .prepare(
        `INSERT INTO staff_idempotency (scope, fingerprint, status, body_json, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(scope) DO UPDATE SET
           fingerprint = excluded.fingerprint,
           status = excluded.status,
           body_json = excluded.body_json,
           expires_at = excluded.expires_at`,
      )
      .bind(scope, record.fingerprint, record.status, JSON.stringify(record.body), record.expiresAt)
      .run();
  }

  async appendAudit(entry: AuditEntry): Promise<void> {
    try {
      await this.#db
        .prepare(
          `INSERT INTO config_audit_events (tenant_id, event_id, actor_id, resource_kind, resource_id, action, detail_json, request_id, occurred_at)
           VALUES (?1, ?2, ?3, 'staff', ?4, ?5, '{}', ?6, ?7)`,
        )
        .bind(
          entry.tenantId,
          `ev_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
          entry.actorId,
          entry.target,
          entry.action,
          entry.requestId,
          Math.floor(Date.now() / 1000),
        )
        .run();
    } catch {
      // Best-effort audit
    }
  }

  async enqueueOutbox(event: { tenantId: string; kind: string; caseId?: string; slug?: string }): Promise<void> {
    if (!event.caseId) return;
    const now = Math.floor(Date.now() / 1000);
    const cRow = await this.#db
      .prepare("SELECT version FROM cases WHERE tenant_id = ?1 AND case_id = ?2")
      .bind(event.tenantId, event.caseId)
      .first<{ version: number }>();
    const ver = cRow?.version ?? 1;
    await this.#db
      .prepare(
        `INSERT OR IGNORE INTO outbox (tenant_id, event_id, case_id, version, kind, audience, state, attempt_count, next_attempt_at, payload_json)
         VALUES (?1, ?2, ?3, ?4, ?5, 'APPLICANT', 'PENDING', 0, ?6, ?7)`,
      )
      .bind(
        event.tenantId,
        `out_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
        event.caseId,
        ver,
        event.kind,
        now,
        JSON.stringify(event),
      )
      .run();
  }

  async counters(): Promise<{ cases: number; outbox: number; audit: number }> {
    const [c, o, a] = await Promise.all([
      this.#db.prepare("SELECT COUNT(*) AS n FROM cases").first<{ n: number }>(),
      this.#db.prepare("SELECT COUNT(*) AS n FROM outbox").first<{ n: number }>(),
      this.#db.prepare("SELECT COUNT(*) AS n FROM config_audit_events").first<{ n: number }>(),
    ]);
    return { cases: Number(c?.n ?? 0), outbox: Number(o?.n ?? 0), audit: Number(a?.n ?? 0) };
  }
}
