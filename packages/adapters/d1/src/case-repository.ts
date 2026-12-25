import type { D1Database, D1PreparedStatement } from "./d1-client.ts";
import { computeRequestRef, computeSnapshotRef } from "./snapshot.ts";
import { staffFormInfo } from "./staff-form-info.ts";
import { withSeededRelocationLocales } from "../../../forms/src/seeded-relocation-locales.ts";
import { defaultPrecheckEvaluator } from "./default-precheck.ts";
import { resolveManualReviewFieldKey } from "../../../forms/src/runtime.ts";
import {
  checkScopedCorrection,
  findOutOfScopeGroupChange,
  looksScoped,
  parseScopedCorrectionKey,
  scopedTargetValue,
  sameValue,
  type CorrectionScope,
} from "../../../forms/src/correction-scope.ts";
import {
  RepositoryError,
  type AttachmentView,
  type CaseStatus,
  type CaseSummaryView,
  type CaseView,
  type ConfirmationView,
  type FieldsMap,
  type FieldValue,
  type FormFieldDef,
  type FormManifest,
  type ManualReviewReason,
  type OutboxRecord,
  type PrecheckEvaluator,
  type PrecheckIssue,
  type PrecheckView,
  type ReceiptView,
  type ReviewerSubmissionDetail,
  type ReviewerSubmissionSummary,
  type TenantContext,
  type UploadMetadata,
} from "./types.ts";

export interface D1CaseRepositoryOptions {
  now?: () => number;
  idGenerator?: (prefix: string) => string;
  precheckEvaluator?: PrecheckEvaluator;
}

interface CaseRow {
  tenant_id: string;
  case_id: string;
  form_id: string;
  form_version: number;
  applicant_id: string;
  version: number;
  status: CaseStatus;
  fields_json: string;
  sources_json: string;
  manual_review_reason: ManualReviewReason;
  last_command_id: string;
  updated_at: number;
  created_at: number;
}

interface FormRow {
  tenant_id: string;
  form_id: string;
  slug: string;
  enabled: number;
  mcp_enabled: number;
  a2a_enabled: number;
  latest_version: number;
  definition_json: string;
}

interface ConfirmationRow {
  tenant_id: string;
  case_id: string;
  confirmation_id: string;
  precheck_id: string;
  checked_version: number;
  snapshot_ref: string;
  awaiting_version: number;
  previous_status: "DRAFT" | "NEEDS_INFO";
  state: "OPEN" | "CONSUMED" | "EXPIRED" | "INVALIDATED";
  created_at: number;
  expires_at: number;
  consumed_by_command: string | null;
}

interface CorrectionRow {
  correction_id: string;
  source_version: number;
  keys_json: string;
  originals_json: string;
  reason: string;
  reviewer_id: string;
  state: "OPEN" | "ESCALATED" | "CLOSED";
  specialist_id: string | null;
}

interface IdempotencyRow {
  request_ref: string;
  case_id: string;
  result_json: string;
  expires_at: number;
}

function defaultId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

function toIso(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().replace(/\.000Z$/, "Z");
}

function validateIdempotencyKey(key: string): void {
  if (typeof key !== "string" || key.length < 16 || key.length > 128) {
    throw new RepositoryError(
      "INVALID_IDEMPOTENCY_KEY",
      400,
      "Idempotency-Key header must be between 16 and 128 characters.",
    );
  }
}


/**
 * 重复分组（第三段）：代理（MCP / A2A）读取单据时，去掉分组条目中仅网页（webOnly）子字段的值。
 * 非分组值原样返回。
 */
type ScopeCopyLocale = "zh-CN" | "en" | "ja" | "es";
const SCOPED_CORRECTION_COPY: Record<"REPLACEMENT_REQUIRED" | "CORRECTION_SCOPE_VIOLATION", Record<ScopeCopyLocale, { message: string; suggestion: string }>> = {
  REPLACEMENT_REQUIRED: {
    "zh-CN": { message: "重新提交前，请先更新经办人要求补交的项目。", suggestion: "请修改或更换经办人指定的字段或附件。" },
    en: { message: "Requested correction item must be updated before resubmitting.", suggestion: "Replace or update the requested field or attachment." },
    ja: { message: "再提出する前に、担当者が指定した項目を更新してください。", suggestion: "指定された項目または添付ファイルを修正・差し替えしてください。" },
    es: { message: "Antes de volver a enviar, actualiza el elemento solicitado por el revisor.", suggestion: "Corrige o sustituye el campo o archivo solicitado." },
  },
  CORRECTION_SCOPE_VIOLATION: {
    "zh-CN": { message: "这里改动了经办人没有要求补交的内容。", suggestion: "请只修改经办人指出的项目，并把其他内容恢复为提交时的值。" },
    en: { message: "Something the reviewer did not ask to correct was changed.", suggestion: "Change only the requested item and restore everything else to the submitted value." },
    ja: { message: "担当者が修正を求めていない内容が変更されています。", suggestion: "指定された項目だけを修正し、それ以外は提出時の内容に戻してください。" },
    es: { message: "Se cambió algo que el revisor no pidió corregir.", suggestion: "Cambia solo el elemento solicitado y restaura todo lo demás al valor enviado." },
  },
};

/** Repeated groups (slice 4): localized copy for group/item/child correction precheck issues. */
function scopedCorrectionCopy(code: "REPLACEMENT_REQUIRED" | "CORRECTION_SCOPE_VIOLATION", language: string | undefined) {
  const l = (language ?? "").toLowerCase();
  const locale: ScopeCopyLocale = l.startsWith("zh") ? "zh-CN" : l.startsWith("ja") ? "ja" : l.startsWith("es") ? "es" : l.startsWith("en") ? "en" : "zh-CN";
  return SCOPED_CORRECTION_COPY[code][locale];
}

function stripWebOnlyGroupChildren(manifest: FormManifest | null | undefined, key: string, value: FieldValue): FieldValue {
  const def = manifest?.fields?.find((f) => f.key === key);
  if (!def || def.type !== "group" || !Array.isArray(value)) return value;
  const hidden = new Set((def.fields ?? []).filter((c) => c.webOnly).map((c) => c.key));
  if (hidden.size === 0) return value;
  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    const out: Record<string, unknown> = {};
    for (const [ck, cv] of Object.entries(item as Record<string, unknown>)) {
      if (!hidden.has(ck)) out[ck] = cv;
    }
    return out;
  }) as FieldValue;
}


const GROUP_ATTACHMENT_KEY_RE = /^([a-zA-Z][a-zA-Z0-9_]{0,63})\[(\d+)\]\.([a-zA-Z][a-zA-Z0-9_]{0,63})$/;

export function parseGroupAttachmentKey(
  key: string,
): { groupKey: string; index: number; childKey: string } | null {
  const m = GROUP_ATTACHMENT_KEY_RE.exec(key);
  if (!m) return null;
  const index = Number(m[2]!);
  if (!Number.isInteger(index) || index < 0) return null;
  return { groupKey: m[1]!, index, childKey: m[3]! };
}

function resolveAttachmentFieldDef(
  manifest: FormManifest | null | undefined,
  key: string,
): {
  def: FormFieldDef;
  groupDef?: FormFieldDef;
  parsed?: { groupKey: string; index: number; childKey: string };
} | null {
  if (!manifest) return null;
  const flat = manifest.fields.find((f) => f.key === key);
  if (flat && flat.type === "attachment") return { def: flat };
  const parsed = parseGroupAttachmentKey(key);
  if (!parsed) return null;
  const groupDef = manifest.fields.find((f) => f.key === parsed.groupKey && f.type === "group");
  if (!groupDef) return null;
  const childDef = (groupDef.fields ?? []).find((c) => c.key === parsed.childKey && c.type === "attachment");
  if (!childDef) return null;
  return { def: childDef, groupDef, parsed };
}

/**
 * Produces a shallow-cloned fields map where repeated-group items also carry their bound
 * attachment IDs under each attachment child key, so item-scoped and whole-group correction
 * comparisons treat group item attachments consistently with scalar children.
 */
function injectGroupAttachmentIds(
  manifest: FormManifest,
  fields: Record<string, unknown>,
  attachmentsByKey: Record<string, string | null | undefined>,
): Record<string, unknown> {
  let cloned: Record<string, unknown> | null = null;
  for (const f of manifest.fields) {
    if (f.type !== "group") continue;
    const attChildren = (f.fields ?? []).filter((c) => c.type === "attachment");
    if (attChildren.length === 0) continue;
    const items = fields[f.key];
    if (!Array.isArray(items)) continue;
    if (!cloned) cloned = { ...fields };
    cloned[f.key] = items.map((item, idx) => {
      const baseItem = item && typeof item === "object" && !Array.isArray(item)
        ? { ...(item as Record<string, unknown>) }
        : {};
      for (const c of attChildren) {
        const attKey = `${f.key}[${idx}].${c.key}`;
        baseItem[c.key] = attachmentsByKey[attKey] ?? null;
      }
      return baseItem;
    });
  }
  return cloned ?? fields;
}

export class D1CaseRepository {
  readonly #db: D1Database;
  readonly #now: () => number;
  readonly #id: (prefix: string) => string;
  readonly #evaluatePrecheck: PrecheckEvaluator;

  constructor(db: D1Database, options: D1CaseRepositoryOptions = {}) {
    this.#db = db;
    this.#now = options.now ?? (() => Math.floor(Date.now() / 1000));
    this.#id = options.idGenerator ?? defaultId;
    this.#evaluatePrecheck = options.precheckEvaluator ?? defaultPrecheckEvaluator;
  }

  // ---------------------------------------------------------------------------
  // Forms
  // ---------------------------------------------------------------------------

  async getPublishedFormBySlug(
    tenantId: string,
    slug: string,
  ): Promise<{
    formId: string;
    slug: string;
    enabled: boolean;
    mcpEnabled: boolean;
    a2aEnabled: boolean;
    formVersion: number;
    manifest: FormManifest;
  } | null> {
    const row = await this.#db
      .prepare(
        `SELECT f.tenant_id, f.form_id, f.slug, f.enabled, f.mcp_enabled, f.a2a_enabled,
                fv.form_version AS latest_version, fv.definition_json
         FROM forms AS f
         JOIN tenants AS t ON t.tenant_id = f.tenant_id AND t.enabled = 1
         JOIN form_versions AS fv ON fv.tenant_id = f.tenant_id AND fv.form_id = f.form_id
         WHERE f.tenant_id = ?1 AND f.slug = ?2
         ORDER BY fv.form_version DESC
         LIMIT 1`,
      )
      .bind(tenantId, slug)
      .first<FormRow>();

    if (!row) return null;
    const manifest = JSON.parse(row.definition_json) as FormManifest;
    return {
      formId: row.form_id,
      slug: row.slug,
      enabled: row.enabled === 1,
      mcpEnabled: row.mcp_enabled === 1,
      a2aEnabled: row.a2a_enabled === 1,
      formVersion: row.latest_version,
      manifest: withSeededRelocationLocales({ ...manifest, slug: row.slug, formVersion: row.latest_version }, row.slug),
    };
  }

  async getFormVersion(
    tenantId: string,
    formId: string,
    formVersion: number,
  ): Promise<FormManifest | null> {
    const row = await this.#db
      .prepare(
        `SELECT fv.definition_json, f.slug
         FROM form_versions AS fv
         JOIN forms AS f ON f.tenant_id = fv.tenant_id AND f.form_id = fv.form_id
         WHERE fv.tenant_id = ?1 AND fv.form_id = ?2 AND fv.form_version = ?3`,
      )
      .bind(tenantId, formId, formVersion)
      .first<{ definition_json: string; slug: string }>();
    if (!row) return null;
    const parsed = JSON.parse(row.definition_json) as FormManifest;
    return withSeededRelocationLocales({ ...parsed, slug: row.slug, formVersion }, row.slug);
  }

  // ---------------------------------------------------------------------------
  // Idempotency helper
  // ---------------------------------------------------------------------------

  async #checkIdempotency<T>(
    ctx: TenantContext,
    method: "POST" | "PATCH",
    path: string,
    idempotencyKey: string,
    requestRef: string,
    now: number,
  ): Promise<{ hit: true; result: T; caseId: string } | { hit: false }> {
    validateIdempotencyKey(idempotencyKey);
    const existing = await this.#db
      .prepare(
        `SELECT request_ref, case_id, result_json, expires_at
         FROM idempotency
         WHERE tenant_id = ?1 AND actor_id = ?2 AND client_id = ?3
           AND method = ?4 AND path = ?5 AND idem_key = ?6`,
      )
      .bind(ctx.tenantId, ctx.actorId, ctx.clientId, method, path, idempotencyKey)
      .first<IdempotencyRow>();

    if (!existing) return { hit: false };
    if (existing.expires_at <= now) {
      // Expired idempotency key: prune and allow reuse
      await this.#db
        .prepare(
          `DELETE FROM idempotency
           WHERE tenant_id = ?1 AND actor_id = ?2 AND client_id = ?3
             AND method = ?4 AND path = ?5 AND idem_key = ?6 AND expires_at <= ?7`,
        )
        .bind(ctx.tenantId, ctx.actorId, ctx.clientId, method, path, idempotencyKey, now)
        .run();
      return { hit: false };
    }
    if (existing.request_ref !== requestRef) {
      throw new RepositoryError(
        "IDEMPOTENCY_CONFLICT",
        409,
        "Idempotency-Key was already used with a different request payload.",
      );
    }
    return {
      hit: true,
      result: JSON.parse(existing.result_json) as T,
      caseId: existing.case_id,
    };
  }

  #insertIdempotencyStmt(
    ctx: TenantContext,
    method: "POST" | "PATCH",
    path: string,
    idempotencyKey: string,
    requestRef: string,
    caseId: string,
    result: unknown,
    now: number,
  ): D1PreparedStatement {
    return this.#db
      .prepare(
        `INSERT INTO idempotency (
           tenant_id, actor_id, client_id, method, path, idem_key,
           request_ref, case_id, result_json, created_at, expires_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
      )
      .bind(
        ctx.tenantId,
        ctx.actorId,
        ctx.clientId,
        method,
        path,
        idempotencyKey,
        requestRef,
        caseId,
        JSON.stringify(result),
        now,
        now + 86400,
      );
  }

  #insertAuditStmt(
    ctx: TenantContext,
    caseId: string,
    version: number,
    action: string,
    now: number,
    detail: Record<string, unknown> = {},
  ): D1PreparedStatement {
    return this.#db
      .prepare(
        `INSERT INTO audit_events (
           tenant_id, event_id, case_id, version, actor_id, channel,
           action, occurred_at, request_id, detail_json
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
      )
      .bind(
        ctx.tenantId,
        this.#id("aud"),
        caseId,
        version,
        ctx.actorId,
        ctx.channel,
        action,
        now,
        ctx.requestId,
        JSON.stringify(detail),
      );
  }

  // ---------------------------------------------------------------------------
  // Internal loaders & view builders
  // ---------------------------------------------------------------------------

  async #requireOwnedCase(ctx: TenantContext, caseId: string): Promise<CaseRow> {
    const row = await this.#db
      .prepare(
        `SELECT tenant_id, case_id, form_id, form_version, applicant_id, version, status,
                fields_json, sources_json, manual_review_reason, last_command_id, updated_at, created_at
         FROM cases
         WHERE tenant_id = ?1 AND case_id = ?2`,
      )
      .bind(ctx.tenantId, caseId)
      .first<CaseRow>();

    if (!row || row.applicant_id !== ctx.actorId) {
      throw new RepositoryError("NOT_FOUND", 404, "Case not found.");
    }
    if (ctx.channel === "MCP" || ctx.channel === "A2A") {
      const formRow = await this.#db
        .prepare("SELECT mcp_enabled, a2a_enabled FROM forms WHERE tenant_id = ?1 AND form_id = ?2")
        .bind(ctx.tenantId, row.form_id)
        .first<{ mcp_enabled: number; a2a_enabled: number }>();
      if (ctx.channel === "MCP" && formRow && formRow.mcp_enabled !== 1) {
        throw new RepositoryError("CHANNEL_DISABLED", 403, "MCP access is disabled for this form.");
      }
      if (ctx.channel === "A2A" && formRow && formRow.a2a_enabled !== 1) {
        throw new RepositoryError("CHANNEL_DISABLED", 403, "A2A access is disabled for this form.");
      }
    }
    return row;
  }

  async #loadCaseAttachments(
    tenantId: string,
    caseId: string,
  ): Promise<Record<string, UploadMetadata>> {
    const res = await this.#db
      .prepare(
        `SELECT cf.field_key, u.attachment_id, u.object_key, u.filename,
                u.media_type, u.size_bytes, u.state, u.sha256, u.extracted_json
         FROM case_files AS cf
         JOIN uploads AS u
           ON u.tenant_id = cf.tenant_id AND u.case_id = cf.case_id
          AND u.field_key = cf.field_key AND u.attachment_id = cf.attachment_id
          AND u.state = cf.upload_state
         WHERE cf.tenant_id = ?1 AND cf.case_id = ?2
         ORDER BY cf.field_key ASC`,
      )
      .bind(tenantId, caseId)
      .all<{
        field_key: string;
        attachment_id: string;
        object_key: string;
        filename: string;
        media_type: UploadMetadata["mediaType"];
        size_bytes: number;
        state: UploadMetadata["state"];
        sha256: string | null;
        extracted_json: string;
      }>();

    const map: Record<string, UploadMetadata> = {};
    for (const r of res.results) {
      map[r.field_key] = {
        attachmentId: r.attachment_id,
        fieldKey: r.field_key,
        objectKey: r.object_key,
        filename: r.filename,
        mediaType: r.media_type,
        sizeBytes: r.size_bytes,
        state: r.state,
        sha256: r.sha256,
        extracted: JSON.parse(r.extracted_json || "{}") as Record<string, unknown>,
      };
    }
    return map;
  }

  async #loadActiveCorrection(tenantId: string, caseId: string): Promise<CorrectionRow | null> {
    return this.#db
      .prepare(
        `SELECT correction_id, source_version, keys_json, originals_json, reason,
                reviewer_id, state, specialist_id
         FROM corrections
         WHERE tenant_id = ?1 AND case_id = ?2 AND state <> 'CLOSED'
         LIMIT 1`,
      )
      .bind(tenantId, caseId)
      .first<CorrectionRow>();
  }

  async #loadOpenConfirmation(tenantId: string, caseId: string): Promise<ConfirmationRow | null> {
    return this.#db
      .prepare(
        `SELECT tenant_id, case_id, confirmation_id, precheck_id, checked_version,
                snapshot_ref, awaiting_version, previous_status, state,
                created_at, expires_at, consumed_by_command
         FROM confirmations
         WHERE tenant_id = ?1 AND case_id = ?2 AND state = 'OPEN'
         LIMIT 1`,
      )
      .bind(tenantId, caseId)
      .first<ConfirmationRow>();
  }

  async #expireIfOverdue(caseRow: CaseRow, now: number): Promise<CaseRow> {
    if (caseRow.status !== "AWAITING_CONFIRMATION") return caseRow;
    const open = await this.#loadOpenConfirmation(caseRow.tenant_id, caseRow.case_id);
    if (!open || now < open.expires_at) return caseRow;

    const nextVersion = caseRow.version + 1;
    const cmdId = this.#id("cmd");
    await this.#db.batch([
      this.#db
        .prepare(
          `UPDATE confirmations
           SET state = 'EXPIRED'
           WHERE tenant_id = ?1 AND case_id = ?2 AND confirmation_id = ?3
             AND state = 'OPEN' AND expires_at <= ?4`,
        )
        .bind(caseRow.tenant_id, caseRow.case_id, open.confirmation_id, now),
      this.#db
        .prepare(
          `UPDATE cases
           SET version = ?1, status = ?2, last_command_id = ?3, updated_at = ?4
           WHERE tenant_id = ?5 AND case_id = ?6 AND version = ?7
             AND status = 'AWAITING_CONFIRMATION'`,
        )
        .bind(
          nextVersion,
          open.previous_status,
          cmdId,
          now,
          caseRow.tenant_id,
          caseRow.case_id,
          caseRow.version,
        ),
    ]);

    const refreshed = await this.#db
      .prepare(
        `SELECT tenant_id, case_id, form_id, form_version, applicant_id, version, status,
                fields_json, sources_json, manual_review_reason, last_command_id, updated_at, created_at
         FROM cases
         WHERE tenant_id = ?1 AND case_id = ?2`,
      )
      .bind(caseRow.tenant_id, caseRow.case_id)
      .first<CaseRow>();

    return refreshed ?? caseRow;
  }

  async #buildCaseView(ctx: TenantContext, row: CaseRow): Promise<CaseView> {
    const [manifest, latestForm, attachmentsMap, receiptsRes, correction, openConf] =
      await Promise.all([
        this.getFormVersion(row.tenant_id, row.form_id, row.form_version),
        this.#db
          .prepare(
            `SELECT MAX(form_version) AS max_ver
             FROM form_versions
             WHERE tenant_id = ?1 AND form_id = ?2`,
          )
          .bind(row.tenant_id, row.form_id)
          .first<{ max_ver: number }>(),
        this.#loadCaseAttachments(row.tenant_id, row.case_id),
        this.#db
          .prepare(
            `SELECT receipt_id, version, submitted_at
             FROM submissions
             WHERE tenant_id = ?1 AND case_id = ?2
             ORDER BY version ASC`,
          )
          .bind(row.tenant_id, row.case_id)
          .all<{ receipt_id: string; version: number; submitted_at: number }>(),
        this.#loadActiveCorrection(row.tenant_id, row.case_id),
        this.#loadOpenConfirmation(row.tenant_id, row.case_id),
      ]);

    const rawFields = JSON.parse(row.fields_json || "{}") as FieldsMap;
    const isAgent = ctx.channel === "MCP" || ctx.channel === "A2A";
    const webOnlyKeys = new Set(
      (manifest?.fields ?? []).filter((f) => f.webOnly).map((f) => f.key),
    );
    const allowedSet = ctx.allowedFields ? new Set(ctx.allowedFields) : null;

    const filteredFields: FieldsMap = {};
    for (const [k, v] of Object.entries(rawFields)) {
      if (isAgent && webOnlyKeys.has(k)) continue;
      if (isAgent && allowedSet && !allowedSet.has(k)) continue;
      filteredFields[k] = isAgent ? stripWebOnlyGroupChildren(manifest, k, v) : v;
    }

    const attachments: AttachmentView[] = Object.values(attachmentsMap)
      .filter((a) => {
        if (!isAgent) return true;
        const resolved = resolveAttachmentFieldDef(manifest, a.fieldKey);
        if (resolved?.parsed) {
          if (resolved.groupDef?.webOnly || resolved.def.webOnly) return false;
          if (allowedSet && !allowedSet.has(a.fieldKey) && !allowedSet.has(resolved.parsed.groupKey)) return false;
          return true;
        }
        if (webOnlyKeys.has(a.fieldKey)) return false;
        if (allowedSet && !allowedSet.has(a.fieldKey)) return false;
        return true;
      })
      .map((a) => ({
        key: a.fieldKey,
        attachmentId: a.attachmentId,
        fileName: a.filename,
      }));

    const receipts: ReceiptView[] = receiptsRes.results.map((r) => ({
      receiptId: r.receipt_id,
      version: r.version,
      submittedAt: toIso(r.submitted_at),
    }));

    const view: CaseView = {
      caseId: row.case_id,
      formVersion: row.form_version,
      version: row.version,
      status: row.status,
      updatedAt: toIso(row.updated_at),
      fields: filteredFields,
      attachments,
      receipts,
    };

    if (correction && correction.state === "OPEN") {
      view.correction = {
        correctionId: correction.correction_id,
        keys: JSON.parse(correction.keys_json) as string[],
        reason: correction.reason,
      };
    }

    if (openConf && row.status === "AWAITING_CONFIRMATION") {
      const origin = ctx.origin ?? "https://forms.example.org";
      view.confirmation = {
        caseId: row.case_id,
        version: openConf.awaiting_version,
        status: "AWAITING_CONFIRMATION",
        confirmationUrl: `${origin}/confirm/${openConf.confirmation_id}`,
        expiresAt: toIso(openConf.expires_at),
      };
    }

    // manualReviewReason is visible to the applicant on WEB (and staff on reviewer views), never to agents
    if (!isAgent) {
      view.manualReviewReason = row.manual_review_reason ?? null;
    }

    // OpenAPI: include locked manifest when current published version differs from case.formVersion
    if (manifest && latestForm && latestForm.max_ver !== row.form_version) {
      view.manifest = manifest;
    }

    return view;
  }

  // ---------------------------------------------------------------------------
  // Applicant Operations
  // ---------------------------------------------------------------------------

  async listMyCases(
    ctx: TenantContext,
    slug: string,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<{ items: CaseSummaryView[]; nextCursor?: string }> {
    const form = await this.getPublishedFormBySlug(ctx.tenantId, slug);
    if (!form) {
      throw new RepositoryError("NOT_FOUND", 404, "Form not found.");
    }
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    let cursorUpdatedAt: number | null = null;
    let cursorCaseId: string | null = null;
    if (options.cursor) {
      const [tsStr, cid] = options.cursor.split(":");
      const ts = Number(tsStr);
      if (Number.isFinite(ts) && cid) {
        cursorUpdatedAt = ts;
        cursorCaseId = cid;
      }
    }

    const res =
      cursorUpdatedAt !== null && cursorCaseId !== null
        ? await this.#db
            .prepare(
              `SELECT case_id, form_version, version, status, updated_at
               FROM cases
               WHERE tenant_id = ?1 AND applicant_id = ?2 AND form_id = ?3
                 AND (updated_at < ?4 OR (updated_at = ?4 AND case_id > ?5))
               ORDER BY updated_at DESC, case_id ASC
               LIMIT ?6`,
            )
            .bind(
              ctx.tenantId,
              ctx.actorId,
              form.formId,
              cursorUpdatedAt,
              cursorCaseId,
              limit + 1,
            )
            .all<{
              case_id: string;
              form_version: number;
              version: number;
              status: CaseStatus;
              updated_at: number;
            }>()
        : await this.#db
            .prepare(
              `SELECT case_id, form_version, version, status, updated_at
               FROM cases
               WHERE tenant_id = ?1 AND applicant_id = ?2 AND form_id = ?3
               ORDER BY updated_at DESC, case_id ASC
               LIMIT ?4`,
            )
            .bind(ctx.tenantId, ctx.actorId, form.formId, limit + 1)
            .all<{
              case_id: string;
              form_version: number;
              version: number;
              status: CaseStatus;
              updated_at: number;
            }>();

    const hasMore = res.results.length > limit;
    const page = res.results.slice(0, limit);
    const items: CaseSummaryView[] = page.map((r) => ({
      caseId: r.case_id,
      formVersion: r.form_version,
      version: r.version,
      status: r.status,
      updatedAt: toIso(r.updated_at),
    }));

    const last = page[page.length - 1];
    return {
      items,
      ...(hasMore && last ? { nextCursor: `${last.updated_at}:${last.case_id}` } : {}),
    };
  }

  async createCase(
    ctx: TenantContext,
    slug: string,
    input: { formVersion: number },
    idempotencyKey: string,
  ): Promise<CaseView> {
    const now = this.#now();
    const path = `/api/v1/forms/${slug}/cases`;
    const form = await this.getPublishedFormBySlug(ctx.tenantId, slug);
    if (!form || !form.enabled) {
      throw new RepositoryError("NOT_FOUND", 404, "Form not found or disabled.");
    }
    if (ctx.channel === "MCP" && !form.mcpEnabled) {
      throw new RepositoryError("FORBIDDEN", 403, "MCP access is disabled for this form.");
    }
    if (ctx.channel === "A2A" && !form.a2aEnabled) {
      throw new RepositoryError("FORBIDDEN", 403, "A2A access is disabled for this form.");
    }

    const requestRef = await computeRequestRef({ slug, formVersion: input.formVersion });
    const replay = await this.#checkIdempotency<CaseView>(
      ctx,
      "POST",
      path,
      idempotencyKey,
      requestRef,
      now,
    );
    if (replay.hit) {
      // Re-verify ownership before returning replayed view
      await this.#requireOwnedCase(ctx, replay.caseId);
      return replay.result;
    }

    if (input.formVersion !== form.formVersion) {
      throw new RepositoryError(
        "FORM_VERSION_CONFLICT",
        409,
        `Form version ${input.formVersion} is outdated; current published version is ${form.formVersion}.`,
      );
    }

    const caseId = this.#id("c");
    const cmdId = this.#id("cmd");
    const createdView: CaseView = {
      caseId,
      formVersion: form.formVersion,
      version: 1,
      status: "DRAFT",
      updatedAt: toIso(now),
      fields: {},
      attachments: [],
      receipts: [],
      ...(ctx.channel === "WEB" ? { manualReviewReason: null } : {}),
    };

    await this.#db.batch([
      this.#db
        .prepare(
          `INSERT INTO cases (
             tenant_id, case_id, form_id, form_version, applicant_id,
             version, status, fields_json, sources_json, manual_review_reason,
             last_command_id, updated_at, created_at
           ) VALUES (?1, ?2, ?3, ?4, ?5, 1, 'DRAFT', '{}', '{}', NULL, ?6, ?7, ?7)`,
        )
        .bind(ctx.tenantId, caseId, form.formId, form.formVersion, ctx.actorId, cmdId, now),
      this.#insertAuditStmt(ctx, caseId, 1, "CASE_CREATED", now, {
        formId: form.formId,
        formVersion: form.formVersion,
      }),
      this.#insertIdempotencyStmt(
        ctx,
        "POST",
        path,
        idempotencyKey,
        requestRef,
        caseId,
        createdView,
        now,
      ),
    ]);

    return createdView;
  }

  async getCase(ctx: TenantContext, caseId: string): Promise<CaseView> {
    const now = this.#now();
    const row = await this.#expireIfOverdue(await this.#requireOwnedCase(ctx, caseId), now);
    return this.#buildCaseView(ctx, row);
  }

  async patchCase(
    ctx: TenantContext,
    caseId: string,
    input: {
      version: number;
      fields?: FieldsMap;
      manualReviewReason?: ManualReviewReason;
    },
    idempotencyKey: string,
  ): Promise<CaseView> {
    const now = this.#now();
    const path = `/api/v1/cases/${caseId}`;
    const initialRow = await this.#requireOwnedCase(ctx, caseId);

    const requestRef = await computeRequestRef({
      version: input.version,
      fields: input.fields ?? null,
      manualReviewReason:
        input.manualReviewReason === undefined ? "__unset__" : input.manualReviewReason,
    });

    const replay = await this.#checkIdempotency<CaseView>(
      ctx,
      "PATCH",
      path,
      idempotencyKey,
      requestRef,
      now,
    );
    if (replay.hit) return replay.result;

    const row = await this.#expireIfOverdue(initialRow, now);
    if (row.version !== input.version) {
      throw new RepositoryError(
        "VERSION_CONFLICT",
        409,
        "Case has been updated; reload the latest version before editing.",
      );
    }
    if (
      row.status !== "DRAFT" &&
      row.status !== "NEEDS_INFO" &&
      row.status !== "AWAITING_CONFIRMATION"
    ) {
      throw new RepositoryError(
        "INVALID_STATE",
        409,
        `Cannot edit a case in status ${row.status}.`,
      );
    }

    const hasFields = input.fields !== undefined && Object.keys(input.fields).length > 0;
    const hasManual = input.manualReviewReason !== undefined;
    if (!hasFields && !hasManual) {
      throw new RepositoryError(
        "INVALID_VALUE",
        400,
        "PATCH requires at least one field or manualReviewReason.",
      );
    }

    const manifest = await this.getFormVersion(row.tenant_id, row.form_id, row.form_version);
    if (!manifest) {
      throw new RepositoryError("NOT_FOUND", 404, "Locked form version not found.");
    }

    const fieldDefMap = new Map(manifest.fields.map((f) => [f.key, f]));
    const openConf =
      row.status === "AWAITING_CONFIRMATION"
        ? await this.#loadOpenConfirmation(row.tenant_id, row.case_id)
        : null;
    const targetStatus: "DRAFT" | "NEEDS_INFO" =
      row.status === "AWAITING_CONFIRMATION"
        ? (openConf?.previous_status ?? "DRAFT")
        : (row.status as "DRAFT" | "NEEDS_INFO");

    const activeCorrection =
      targetStatus === "NEEDS_INFO"
        ? await this.#loadActiveCorrection(row.tenant_id, row.case_id)
        : null;
    const correctionKeyList = activeCorrection ? (JSON.parse(activeCorrection.keys_json) as string[]) : null;
    const correctionKeys = correctionKeyList ? new Set(correctionKeyList) : null;
    // Repeated groups (slice 4): item/child scopes of the open correction, by group key.
    const correctionScopes: CorrectionScope[] = (correctionKeyList ?? [])
      .map((k) => parseScopedCorrectionKey(k))
      .filter((s): s is CorrectionScope => s !== null);
    const scopedGroups = new Set(correctionScopes.map((s) => s.groupKey));

    const isAgent = ctx.channel === "MCP" || ctx.channel === "A2A";
    const allowedSet = ctx.allowedFields ? new Set(ctx.allowedFields) : null;

    const currentFields = JSON.parse(row.fields_json || "{}") as FieldsMap;
    const currentSources = JSON.parse(row.sources_json || "{}") as Record<string, string>;
    const nextFields: FieldsMap = { ...currentFields };
    const nextSources: Record<string, string> = { ...currentSources };

    if (input.fields) {
      for (const [key, value] of Object.entries(input.fields)) {
        const def = fieldDefMap.get(key);
        if (!def || def.type === "attachment") {
          throw new RepositoryError(
            "FIELD_NOT_ALLOWED",
            403,
            `Field "${key}" cannot be updated via PATCH.`,
            key,
          );
        }
        if (isAgent && def.webOnly) {
          throw new RepositoryError(
            "FIELD_NOT_ALLOWED",
            403,
            `Field "${key}" is web-only.`,
            key,
          );
        }
        if (isAgent && allowedSet && !allowedSet.has(key)) {
          throw new RepositoryError(
            "FIELD_NOT_ALLOWED",
            403,
            `Agent grant does not permit editing "${key}".`,
            key,
          );
        }
        if (correctionKeys && !correctionKeys.has(key) && !(def.type === "group" && scopedGroups.has(key))) {
          throw new RepositoryError(
            "FIELD_NOT_ALLOWED",
            403,
            `Field "${key}" is not in the requested correction keys.`,
            key,
          );
        }
        if (value === null) {
          if (
            correctionKeys &&
            def.type === "group" &&
            scopedGroups.has(key) &&
            !correctionKeys.has(key) &&
            currentFields[key] !== undefined
          ) {
            // Repeated groups (slice 4): clearing the whole group is outside an item/child scope.
            throw new RepositoryError(
              "FIELD_NOT_ALLOWED",
              403,
              `Only the item or child field requested for correction may be changed in group "${key}".`,
              key,
            );
          }
          delete nextFields[key];
          delete nextSources[key];
        } else if (def.type === "group") {
          if (!Array.isArray(value) || value.length > 100) {
            throw new RepositoryError(
              "INVALID_VALUE",
              400,
              `Field "${key}" must be an array of group items.`,
              key,
            );
          }
          const childMap = new Map((def.fields ?? []).map((c) => [c.key, c]));
          const normalizedItems: Array<Record<string, string | number | boolean | null>> = [];
          for (let i = 0; i < value.length; i++) {
            const rawItem = value[i];
            if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
              throw new RepositoryError(
                "INVALID_VALUE",
                400,
                `Item ${i} in group "${key}" must be an object.`,
                `${key}[${i}]`,
              );
            }
            const cleanItem: Record<string, string | number | boolean | null> = {};
            for (const [ck, cv] of Object.entries(rawItem as Record<string, unknown>)) {
              const cDef = childMap.get(ck);
              if (!cDef || cDef.type === "attachment" || cDef.type === "group") {
                throw new RepositoryError(
                  "INVALID_VALUE",
                  400,
                  `Unknown or unsupported child field "${ck}" in group "${key}".`,
                  `${key}[${i}].${ck}`,
                );
              }
              if (isAgent && cDef.webOnly) {
                throw new RepositoryError(
                  "FIELD_NOT_ALLOWED",
                  403,
                  `Field "${key}[${i}].${ck}" is web-only.`,
                  `${key}[${i}].${ck}`,
                );
              }
              if (
                cv !== null &&
                typeof cv !== "string" &&
                typeof cv !== "boolean" &&
                !(typeof cv === "number" && Number.isFinite(cv))
              ) {
                throw new RepositoryError(
                  "INVALID_VALUE",
                  400,
                  `Invalid value for "${key}[${i}].${ck}".`,
                  `${key}[${i}].${ck}`,
                );
              }
              cleanItem[ck] = cv;
            }
            if (isAgent) {
              // 代理看不到仅网页子字段，整组替换时按条目位置保留本人在网页填写的值。
              const prevItems = currentFields[key];
              const prevItem = Array.isArray(prevItems) ? prevItems[i] : undefined;
              if (prevItem && typeof prevItem === "object" && !Array.isArray(prevItem)) {
                for (const c of def.fields ?? []) {
                  if (c.webOnly && Object.prototype.hasOwnProperty.call(prevItem, c.key)) {
                    cleanItem[c.key] = (prevItem as Record<string, string | number | boolean | null>)[c.key]!;
                  }
                }
              }
            }
            normalizedItems.push(cleanItem);
          }
          if (correctionKeys && scopedGroups.has(key) && !correctionKeys.has(key)) {
            const offending = findOutOfScopeGroupChange(
              key,
              correctionScopes,
              false,
              currentFields[key] ?? null,
              normalizedItems,
              (def.fields ?? []).map((c) => c.key),
            );
            if (offending) {
              throw new RepositoryError(
                "FIELD_NOT_ALLOWED",
                403,
                `Only the item or child field requested for correction may be changed in group "${key}" (change at "${offending}").`,
                offending,
              );
            }
          }
          nextFields[key] = normalizedItems;
          nextSources[key] = ctx.channel;
        } else {
          if (Array.isArray(value) || typeof value === "object") {
            throw new RepositoryError(
              "INVALID_VALUE",
              400,
              `Field "${key}" must be a scalar value.`,
              key,
            );
          }
          nextFields[key] = value;
          nextSources[key] = ctx.channel;
        }
      }
    }

    let nextManual: ManualReviewReason = row.manual_review_reason ?? null;
    if (hasManual) {
      if (isAgent) {
        throw new RepositoryError(
          "FIELD_NOT_ALLOWED",
          403,
          "Only the applicant in a browser session may set or clear manualReviewReason.",
          "manualReviewReason",
        );
      }
      if (input.manualReviewReason !== null && input.manualReviewReason !== "alternativeUnavailable") {
        throw new RepositoryError("INVALID_VALUE", 422, "Invalid manualReviewReason.");
      }
      if (input.manualReviewReason === "alternativeUnavailable") {
        const attachments = await this.#loadCaseAttachments(row.tenant_id, row.case_id);
        const manualKey = resolveManualReviewFieldKey(manifest);
        const signedProofAllowed = !correctionKeys || correctionKeys.has(manualKey);
        if (!manifest.allowManualReview || attachments[manualKey] || !signedProofAllowed) {
          throw new RepositoryError(
            "EXCEPTION_NOT_ALLOWED",
            422,
            "Manual review exception is only allowed when enabled on the form, signedProof is missing, and signedProof is editable.",
          );
        }
      }
      nextManual = input.manualReviewReason ?? null;
    }

    const nextVersion = row.version + 1;
    const cmdId = this.#id("cmd");
    const updatedRow: CaseRow = {
      ...row,
      version: nextVersion,
      status: targetStatus,
      fields_json: JSON.stringify(nextFields),
      sources_json: JSON.stringify(nextSources),
      manual_review_reason: nextManual,
      last_command_id: cmdId,
      updated_at: now,
    };

    // Repeated groups (slice 5): detect bound attachments whose group was cleared or shortened.
    const unboundGroupAttachments: Array<{ fieldKey: string; attachmentId: string }> = [];
    if (hasFields && input.fields) {
      const patchedGroups = Object.keys(input.fields).filter((k) => {
        const d = manifest.fields.find((f) => f.key === k);
        return d?.type === "group";
      });
      if (patchedGroups.length > 0) {
        const currentAtts = await this.#loadCaseAttachments(row.tenant_id, row.case_id);
        for (const att of Object.values(currentAtts)) {
          const parsed = parseGroupAttachmentKey(att.fieldKey);
          if (!parsed || !patchedGroups.includes(parsed.groupKey)) continue;
          const nextGroupVal = nextFields[parsed.groupKey];
          const nextLen = Array.isArray(nextGroupVal) ? nextGroupVal.length : 0;
          if (parsed.index >= nextLen) {
            unboundGroupAttachments.push({ fieldKey: att.fieldKey, attachmentId: att.attachmentId });
          }
        }
      }
    }

    const preview = await this.#buildCaseView(ctx, updatedRow);
    // If openConf existed, it is being invalidated now, so remove confirmation from preview
    delete preview.confirmation;
    if (unboundGroupAttachments.length > 0) {
      const removedKeys = new Set(unboundGroupAttachments.map((u) => u.fieldKey));
      preview.attachments = preview.attachments.filter((a) => !removedKeys.has(a.key));
    }

    const stmts: D1PreparedStatement[] = [
      this.#db
        .prepare(
          `UPDATE cases
           SET version = ?1, status = ?2, fields_json = ?3, sources_json = ?4,
               manual_review_reason = ?5, last_command_id = ?6, updated_at = ?7
           WHERE tenant_id = ?8 AND case_id = ?9 AND version = ?10`,
        )
        .bind(
          nextVersion,
          targetStatus,
          updatedRow.fields_json,
          updatedRow.sources_json,
          nextManual,
          cmdId,
          now,
          row.tenant_id,
          row.case_id,
          row.version,
        ),
    ];

    for (const u of unboundGroupAttachments) {
      stmts.push(
        this.#db
          .prepare(
            `DELETE FROM case_files
             WHERE tenant_id = ?1 AND case_id = ?2 AND field_key = ?3`,
          )
          .bind(row.tenant_id, row.case_id, u.fieldKey),
        this.#db
          .prepare(
            `UPDATE uploads
             SET state = 'PURGE_PENDING'
             WHERE tenant_id = ?1 AND attachment_id = ?2 AND state = 'READY'
               AND NOT EXISTS (SELECT 1 FROM submission_files WHERE tenant_id = ?1 AND attachment_id = ?2)
               AND NOT EXISTS (SELECT 1 FROM case_files WHERE tenant_id = ?1 AND attachment_id = ?2)`,
          )
          .bind(row.tenant_id, u.attachmentId),
      );
    }

    if (openConf) {
      stmts.push(
        this.#db
          .prepare(
            `UPDATE confirmations
             SET state = 'INVALIDATED'
             WHERE tenant_id = ?1 AND case_id = ?2 AND confirmation_id = ?3 AND state = 'OPEN'`,
          )
          .bind(row.tenant_id, row.case_id, openConf.confirmation_id),
      );
    }

    stmts.push(
      this.#insertAuditStmt(ctx, row.case_id, nextVersion, "CASE_PATCHED", now, {
        keys: input.fields ? Object.keys(input.fields) : [],
        invalidatedConfirmationId: openConf?.confirmation_id ?? null,
      }),
      this.#insertIdempotencyStmt(
        ctx,
        "PATCH",
        path,
        idempotencyKey,
        requestRef,
        row.case_id,
        preview,
        now,
      ),
    );

    const results = await this.#db.batch(stmts);
    if (results[0]?.meta.changes !== 1) {
      throw new RepositoryError("VERSION_CONFLICT", 409, "Concurrent modification detected.");
    }

    return preview;
  }

  async putAttachment(
    ctx: TenantContext,
    caseId: string,
    input: {
      version: number;
      key: string;
      upload: UploadMetadata;
    },
    idempotencyKey: string,
  ): Promise<CaseView> {
    const now = this.#now();
    const path = `/api/v1/cases/${caseId}/attachments`;
    const initialRow = await this.#requireOwnedCase(ctx, caseId);

    const requestRef = await computeRequestRef({
      version: input.version,
      key: input.key,
      attachmentId: input.upload.attachmentId,
      sha256: input.upload.sha256 ?? input.upload.objectKey,
      filename: input.upload.filename,
      sizeBytes: input.upload.sizeBytes,
    });

    const replay = await this.#checkIdempotency<CaseView>(
      ctx,
      "POST",
      path,
      idempotencyKey,
      requestRef,
      now,
    );
    if (replay.hit) return replay.result;

    const row = await this.#expireIfOverdue(initialRow, now);
    if (row.version !== input.version) {
      throw new RepositoryError("VERSION_CONFLICT", 409, "Case version mismatch.");
    }
    if (
      row.status !== "DRAFT" &&
      row.status !== "NEEDS_INFO" &&
      row.status !== "AWAITING_CONFIRMATION"
    ) {
      throw new RepositoryError(
        "INVALID_STATE",
        409,
        `Cannot upload attachment in status ${row.status}.`,
      );
    }

    const manifest = await this.getFormVersion(row.tenant_id, row.form_id, row.form_version);
    if (!manifest) {
      throw new RepositoryError("NOT_FOUND", 404, "Locked form version not found.");
    }
    const resolved = resolveAttachmentFieldDef(manifest, input.key);
    if (!resolved) {
      throw new RepositoryError(
        "FIELD_NOT_ALLOWED",
        403,
        `Field "${input.key}" is not an attachment field.`,
        input.key,
      );
    }
    const { def, groupDef, parsed } = resolved;
    if (parsed) {
      const currentFields = JSON.parse(row.fields_json || "{}") as FieldsMap;
      const items = currentFields[parsed.groupKey];
      if (!Array.isArray(items) || parsed.index >= items.length) {
        throw new RepositoryError(
          "INVALID_VALUE",
          400,
          `Group item "${parsed.groupKey}[${parsed.index}]" does not exist.`,
          input.key,
        );
      }
    }

    const isAgent = ctx.channel === "MCP" || ctx.channel === "A2A";
    if (isAgent && (def.webOnly || groupDef?.webOnly)) {
      throw new RepositoryError(
        "FIELD_NOT_ALLOWED",
        403,
        `Attachment field "${input.key}" is web-only.`,
        input.key,
      );
    }
    if (
      isAgent &&
      ctx.allowedFields &&
      !ctx.allowedFields.includes(input.key) &&
      !(parsed && ctx.allowedFields.includes(parsed.groupKey))
    ) {
      throw new RepositoryError(
        "FIELD_NOT_ALLOWED",
        403,
        `Agent grant does not permit uploading "${input.key}".`,
        input.key,
      );
    }

    const openConf =
      row.status === "AWAITING_CONFIRMATION"
        ? await this.#loadOpenConfirmation(row.tenant_id, row.case_id)
        : null;
    const targetStatus: "DRAFT" | "NEEDS_INFO" =
      row.status === "AWAITING_CONFIRMATION"
        ? (openConf?.previous_status ?? "DRAFT")
        : (row.status as "DRAFT" | "NEEDS_INFO");

    if (targetStatus === "NEEDS_INFO") {
      const activeCorrection = await this.#loadActiveCorrection(row.tenant_id, row.case_id);
      const allowedKeys = activeCorrection
        ? new Set(JSON.parse(activeCorrection.keys_json) as string[])
        : new Set<string>();
      const permitted =
        allowedKeys.has(input.key) ||
        Boolean(parsed && (allowedKeys.has(parsed.groupKey) || allowedKeys.has(`${parsed.groupKey}[${parsed.index}]`)));
      if (!permitted) {
        throw new RepositoryError(
          "FIELD_NOT_ALLOWED",
          403,
          `Attachment field "${input.key}" is not in the requested correction keys.`,
          input.key,
        );
      }
    }

    if (input.upload.state !== "READY") {
      throw new RepositoryError(
        "ATTACHMENT_NOT_READY",
        422,
        "Attachment has not passed security and format verification.",
        input.key,
      );
    }

    const maxBytes = Math.min(def.maxBytes ?? 10485760, 10485760);
    if (input.upload.sizeBytes < 1 || input.upload.sizeBytes > maxBytes) {
      throw new RepositoryError("PAYLOAD_TOO_LARGE", 413, "Attachment exceeds size limit.", input.key);
    }
    if (
      def.acceptedMediaTypes &&
      !def.acceptedMediaTypes.includes(input.upload.mediaType)
    ) {
      throw new RepositoryError(
        "UNSUPPORTED_MEDIA_TYPE",
        415,
        "Attachment media type is not accepted for this field.",
        input.key,
      );
    }

    const nextVersion = row.version + 1;
    const cmdId = this.#id("cmd");
    const nextManual: ManualReviewReason =
      input.key === resolveManualReviewFieldKey(manifest) ? null : (row.manual_review_reason ?? null);

    // Prepare updated view for idempotency storage
    const updatedRow: CaseRow = {
      ...row,
      version: nextVersion,
      status: targetStatus,
      manual_review_reason: nextManual,
      last_command_id: cmdId,
      updated_at: now,
    };

    const stmts: D1PreparedStatement[] = [
      this.#db
        .prepare(
          `INSERT INTO uploads (
             tenant_id, case_id, attachment_id, field_key, object_key,
             filename, media_type, size_bytes, state, created_at, sha256, extracted_json
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'READY', ?9, ?10, ?11)
           ON CONFLICT(tenant_id, attachment_id) DO UPDATE SET
             state = 'READY', sha256 = excluded.sha256, extracted_json = excluded.extracted_json`,
        )
        .bind(
          row.tenant_id,
          row.case_id,
          input.upload.attachmentId,
          input.key,
          input.upload.objectKey,
          input.upload.filename,
          input.upload.mediaType,
          input.upload.sizeBytes,
          now,
          input.upload.sha256 ?? null,
          JSON.stringify(input.upload.extracted ?? {}),
        ),
      this.#db
        .prepare(
          `INSERT INTO case_files (tenant_id, case_id, field_key, attachment_id, upload_state)
           VALUES (?1, ?2, ?3, ?4, 'READY')
           ON CONFLICT(tenant_id, case_id, field_key) DO UPDATE SET
             attachment_id = excluded.attachment_id, upload_state = 'READY'`,
        )
        .bind(row.tenant_id, row.case_id, input.key, input.upload.attachmentId),
      this.#db
        .prepare(
          `UPDATE cases
           SET version = ?1, status = ?2, manual_review_reason = ?3,
               last_command_id = ?4, updated_at = ?5
           WHERE tenant_id = ?6 AND case_id = ?7 AND version = ?8`,
        )
        .bind(
          nextVersion,
          targetStatus,
          nextManual,
          cmdId,
          now,
          row.tenant_id,
          row.case_id,
          row.version,
        ),
    ];

    if (openConf) {
      stmts.push(
        this.#db
          .prepare(
            `UPDATE confirmations
             SET state = 'INVALIDATED'
             WHERE tenant_id = ?1 AND case_id = ?2 AND confirmation_id = ?3 AND state = 'OPEN'`,
          )
          .bind(row.tenant_id, row.case_id, openConf.confirmation_id),
      );
    }

    // Build expected view before committing idempotency
    const preView = await this.#buildCaseView(ctx, updatedRow);
    delete preView.confirmation;
    const otherAtts = preView.attachments.filter((a) => a.key !== input.key);
    otherAtts.push({
      key: input.key,
      attachmentId: input.upload.attachmentId,
      fileName: input.upload.filename,
    });
    otherAtts.sort((a, b) => a.key.localeCompare(b.key));
    preView.attachments = otherAtts;

    stmts.push(
      this.#insertAuditStmt(ctx, row.case_id, nextVersion, "ATTACHMENT_BOUND", now, {
        key: input.key,
        attachmentId: input.upload.attachmentId,
      }),
      this.#insertIdempotencyStmt(
        ctx,
        "POST",
        path,
        idempotencyKey,
        requestRef,
        row.case_id,
        preView,
        now,
      ),
    );

    const results = await this.#db.batch(stmts);
    if (results[2]?.meta.changes !== 1) {
      throw new RepositoryError("VERSION_CONFLICT", 409, "Concurrent modification detected.");
    }

    return preView;
  }

  async deleteAttachment(
    ctx: TenantContext,
    caseId: string,
    input: { version: number; key: string },
    idempotencyKey: string,
  ): Promise<CaseView> {
    const now = this.#now();
    const path = `/api/v1/cases/${caseId}/attachments/${encodeURIComponent(input.key)}#delete`;
    const initialRow = await this.#requireOwnedCase(ctx, caseId);

    const requestRef = await computeRequestRef({
      version: input.version,
      key: input.key,
    });

    const replay = await this.#checkIdempotency<CaseView>(
      ctx,
      "POST",
      path,
      idempotencyKey,
      requestRef,
      now,
    );
    if (replay.hit) return replay.result;

    const row = await this.#expireIfOverdue(initialRow, now);
    if (row.version !== input.version) {
      throw new RepositoryError("VERSION_CONFLICT", 409, "Case version mismatch.");
    }
    if (
      row.status !== "DRAFT" &&
      row.status !== "NEEDS_INFO" &&
      row.status !== "AWAITING_CONFIRMATION"
    ) {
      throw new RepositoryError(
        "INVALID_STATE",
        409,
        `Cannot remove attachment in status ${row.status}.`,
      );
    }

    const manifest = await this.getFormVersion(row.tenant_id, row.form_id, row.form_version);
    if (!manifest) {
      throw new RepositoryError("NOT_FOUND", 404, "Locked form version not found.");
    }
    const resolved = resolveAttachmentFieldDef(manifest, input.key);
    if (!resolved) {
      throw new RepositoryError(
        "FIELD_NOT_ALLOWED",
        403,
        `Field "${input.key}" is not an attachment field.`,
        input.key,
      );
    }
    const { def, groupDef, parsed } = resolved;
    const isAgent = ctx.channel === "MCP" || ctx.channel === "A2A";
    if (isAgent && (def.webOnly || groupDef?.webOnly)) {
      throw new RepositoryError(
        "FIELD_NOT_ALLOWED",
        403,
        `Attachment field "${input.key}" is web-only.`,
        input.key,
      );
    }
    if (
      isAgent &&
      ctx.allowedFields &&
      !ctx.allowedFields.includes(input.key) &&
      !(parsed && ctx.allowedFields.includes(parsed.groupKey))
    ) {
      throw new RepositoryError(
        "FIELD_NOT_ALLOWED",
        403,
        `Agent grant does not permit modifying "${input.key}".`,
        input.key,
      );
    }

    const openConf =
      row.status === "AWAITING_CONFIRMATION"
        ? await this.#loadOpenConfirmation(row.tenant_id, row.case_id)
        : null;
    const targetStatus: "DRAFT" | "NEEDS_INFO" =
      row.status === "AWAITING_CONFIRMATION"
        ? (openConf?.previous_status ?? "DRAFT")
        : (row.status as "DRAFT" | "NEEDS_INFO");

    if (targetStatus === "NEEDS_INFO") {
      const activeCorrection = await this.#loadActiveCorrection(row.tenant_id, row.case_id);
      const allowedKeys = activeCorrection
        ? new Set(JSON.parse(activeCorrection.keys_json) as string[])
        : new Set<string>();
      const permitted =
        allowedKeys.has(input.key) ||
        Boolean(parsed && (allowedKeys.has(parsed.groupKey) || allowedKeys.has(`${parsed.groupKey}[${parsed.index}]`)));
      if (!permitted) {
        throw new RepositoryError(
          "FIELD_NOT_ALLOWED",
          403,
          `Attachment field "${input.key}" is not in the requested correction keys.`,
          input.key,
        );
      }
    }

    const existingAtts = await this.#loadCaseAttachments(row.tenant_id, row.case_id);
    const existing = existingAtts[input.key];

    const nextVersion = row.version + 1;
    const cmdId = this.#id("cmd");
    const updatedRow: CaseRow = {
      ...row,
      version: nextVersion,
      status: targetStatus,
      last_command_id: cmdId,
      updated_at: now,
    };

    const preView = await this.#buildCaseView(ctx, updatedRow);
    delete preView.confirmation;
    preView.attachments = preView.attachments.filter((a) => a.key !== input.key);

    const stmts: D1PreparedStatement[] = [
      this.#db
        .prepare(
          `UPDATE cases
           SET version = ?1, status = ?2, last_command_id = ?3, updated_at = ?4
           WHERE tenant_id = ?5 AND case_id = ?6 AND version = ?7`,
        )
        .bind(nextVersion, targetStatus, cmdId, now, row.tenant_id, row.case_id, row.version),
    ];

    if (existing) {
      stmts.push(
        this.#db
          .prepare(
            `DELETE FROM case_files
             WHERE tenant_id = ?1 AND case_id = ?2 AND field_key = ?3`,
          )
          .bind(row.tenant_id, row.case_id, input.key),
        this.#db
          .prepare(
            `UPDATE uploads
             SET state = 'PURGE_PENDING'
             WHERE tenant_id = ?1 AND attachment_id = ?2 AND state = 'READY'
               AND NOT EXISTS (SELECT 1 FROM submission_files WHERE tenant_id = ?1 AND attachment_id = ?2)
               AND NOT EXISTS (SELECT 1 FROM case_files WHERE tenant_id = ?1 AND attachment_id = ?2)`,
          )
          .bind(row.tenant_id, existing.attachmentId),
      );
    }

    if (openConf) {
      stmts.push(
        this.#db
          .prepare(
            `UPDATE confirmations
             SET state = 'INVALIDATED'
             WHERE tenant_id = ?1 AND case_id = ?2 AND confirmation_id = ?3 AND state = 'OPEN'`,
          )
          .bind(row.tenant_id, row.case_id, openConf.confirmation_id),
      );
    }

    stmts.push(
      this.#insertAuditStmt(ctx, row.case_id, nextVersion, "ATTACHMENT_REMOVED", now, {
        key: input.key,
        attachmentId: existing?.attachmentId ?? null,
      }),
      this.#insertIdempotencyStmt(
        ctx,
        "POST",
        path,
        idempotencyKey,
        requestRef,
        row.case_id,
        preView,
        now,
      ),
    );

    const results = await this.#db.batch(stmts);
    if (results[0]?.meta.changes !== 1) {
      throw new RepositoryError("VERSION_CONFLICT", 409, "Concurrent modification detected.");
    }

    return preView;
  }

  async precheckCase(
    ctx: TenantContext,
    caseId: string,
    input: { version: number; language?: string },
    idempotencyKey: string,
  ): Promise<PrecheckView> {
    const now = this.#now();
    const path = `/api/v1/cases/${caseId}/prechecks`;
    const initialRow = await this.#requireOwnedCase(ctx, caseId);

    const requestRef = await computeRequestRef({ version: input.version });
    const replay = await this.#checkIdempotency<PrecheckView>(
      ctx,
      "POST",
      path,
      idempotencyKey,
      requestRef,
      now,
    );
    if (replay.hit) return replay.result;

    const row = await this.#expireIfOverdue(initialRow, now);
    if (row.version !== input.version) {
      throw new RepositoryError("VERSION_CONFLICT", 409, "Case version mismatch.");
    }
    if (row.status !== "DRAFT" && row.status !== "NEEDS_INFO") {
      throw new RepositoryError(
        "INVALID_STATE",
        409,
        `Precheck is only allowed in DRAFT or NEEDS_INFO, not ${row.status}.`,
      );
    }

    const manifest = await this.getFormVersion(row.tenant_id, row.form_id, row.form_version);
    if (!manifest) {
      throw new RepositoryError("NOT_FOUND", 404, "Locked form version not found.");
    }
    const attachments = await this.#loadCaseAttachments(row.tenant_id, row.case_id);
    const activeCorrection =
      row.status === "NEEDS_INFO"
        ? await this.#loadActiveCorrection(row.tenant_id, row.case_id)
        : null;
    const correctionOriginals = activeCorrection
      ? (JSON.parse(activeCorrection.originals_json || "{}") as Record<string, unknown>)
      : null;

    const fields = JSON.parse(row.fields_json || "{}") as FieldsMap;
    const snapshotRef = await computeSnapshotRef({
      formId: row.form_id,
      formVersion: row.form_version,
      recipient: manifest.recipient,
      purpose: manifest.purpose,
      fields,
      attachments: Object.values(attachments).map((a) => ({
        key: a.fieldKey,
        attachmentId: a.attachmentId,
      })),
      manualReviewReason: row.manual_review_reason ?? null,
    });

    const issues: PrecheckIssue[] = this.#evaluatePrecheck({
      manifest,
      fields,
      attachments,
      manualReviewReason: row.manual_review_reason ?? null,
      correctionOriginals,
      language: input.language,
    });

    // Repeated groups (slice 4): whole-group corrections must change the group, and item/child
    // corrections must change the targeted item/child while leaving everything else as submitted.
    if (activeCorrection && correctionOriginals) {
      const corrKeys = JSON.parse(activeCorrection.keys_json) as string[];
      const scopes = corrKeys
        .map((k) => parseScopedCorrectionKey(k))
        .filter((x): x is CorrectionScope => x !== null);
      const groupKeys = new Set(manifest.fields.filter((f) => f.type === "group").map((f) => f.key));
      const wholeGroups = corrKeys.filter((k) => groupKeys.has(k));
      if (scopes.length > 0 || wholeGroups.length > 0) {
        const srcRow = await this.#db
          .prepare(
            `SELECT snapshot_json FROM submissions
             WHERE tenant_id = ?1 AND case_id = ?2 AND version = ?3`,
          )
          .bind(row.tenant_id, row.case_id, activeCorrection.source_version)
          .first<{ snapshot_json: string }>();
        const parsedSnap = srcRow
          ? (JSON.parse(srcRow.snapshot_json) as { fields?: FieldsMap; attachments?: AttachmentView[] })
          : {};
        const subAttByKey: Record<string, string | null> = {};
        for (const a of parsedSnap.attachments ?? []) subAttByKey[a.key] = a.attachmentId;
        const curAttByKey: Record<string, string | null> = {};
        for (const [k, a] of Object.entries(attachments)) curAttByKey[k] = a.attachmentId;
        const submitted = injectGroupAttachmentIds(
          manifest,
          (parsedSnap.fields ?? {}) as Record<string, unknown>,
          subAttByKey,
        );
        const groupChildKeys: Record<string, string[]> = {};
        for (const f of manifest.fields) {
          if (f.type === "group") groupChildKeys[f.key] = (f.fields ?? []).map((c) => c.key);
        }
        const current = injectGroupAttachmentIds(
          manifest,
          fields as Record<string, unknown>,
          curAttByKey,
        );
        const found = checkScopedCorrection({
          scopes,
          keys: corrKeys,
          originals: correctionOriginals,
          submitted,
          current,
          groupChildKeys,
        });
        for (const gk of wholeGroups) {
          const original = Object.prototype.hasOwnProperty.call(correctionOriginals, gk)
            ? correctionOriginals[gk]
            : (submitted[gk] ?? null);
          if (sameValue(current[gk] ?? null, original)) found.push({ key: gk, code: "REPLACEMENT_REQUIRED" });
        }
        for (const f of found) {
          if (issues.some((i) => i.key === f.key && i.code === f.code)) continue;
          const copy = scopedCorrectionCopy(f.code, input.language);
          issues.push({
            key: f.key,
            code: f.code,
            severity: "BLOCKING",
            message: copy.message,
            suggestion: copy.suggestion,
          });
        }
      }
    }

    const passed = issues.every((i) => i.severity !== "BLOCKING");
    const precheckId = this.#id("pc");
    const view: PrecheckView = {
      precheckId,
      version: row.version,
      passed,
      issues,
    };

    await this.#db.batch([
      this.#db
        .prepare(
          `INSERT INTO prechecks (
             tenant_id, case_id, precheck_id, version, snapshot_ref,
             passed, issues_json, created_at
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
        )
        .bind(
          row.tenant_id,
          row.case_id,
          precheckId,
          row.version,
          snapshotRef,
          passed ? 1 : 0,
          JSON.stringify(issues),
          now,
        ),
      this.#insertAuditStmt(ctx, row.case_id, row.version, "CASE_PRECHECKED", now, {
        precheckId,
        passed,
      }),
      this.#insertIdempotencyStmt(
        ctx,
        "POST",
        path,
        idempotencyKey,
        requestRef,
        row.case_id,
        view,
        now,
      ),
    ]);

    return view;
  }

  async requestConfirmation(
    ctx: TenantContext,
    caseId: string,
    input: { version: number; precheckId: string },
    idempotencyKey: string,
  ): Promise<ConfirmationView> {
    const now = this.#now();
    const path = `/api/v1/cases/${caseId}/confirmations`;
    const initialRow = await this.#requireOwnedCase(ctx, caseId);

    const requestRef = await computeRequestRef({
      version: input.version,
      precheckId: input.precheckId,
    });
    const replay = await this.#checkIdempotency<ConfirmationView>(
      ctx,
      "POST",
      path,
      idempotencyKey,
      requestRef,
      now,
    );
    if (replay.hit) return replay.result;

    const row = await this.#expireIfOverdue(initialRow, now);
    if (row.version !== input.version) {
      throw new RepositoryError("VERSION_CONFLICT", 409, "Case version mismatch.");
    }
    if (row.status !== "DRAFT" && row.status !== "NEEDS_INFO") {
      throw new RepositoryError(
        "INVALID_STATE",
        409,
        `Confirmation can only be requested in DRAFT or NEEDS_INFO, not ${row.status}.`,
      );
    }

    const manifest = await this.getFormVersion(row.tenant_id, row.form_id, row.form_version);
    if (!manifest) {
      throw new RepositoryError("NOT_FOUND", 404, "Locked form version not found.");
    }
    const attachments = await this.#loadCaseAttachments(row.tenant_id, row.case_id);
    const fields = JSON.parse(row.fields_json || "{}") as FieldsMap;
    const currentSnapshotRef = await computeSnapshotRef({
      formId: row.form_id,
      formVersion: row.form_version,
      recipient: manifest.recipient,
      purpose: manifest.purpose,
      fields,
      attachments: Object.values(attachments).map((a) => ({
        key: a.fieldKey,
        attachmentId: a.attachmentId,
      })),
      manualReviewReason: row.manual_review_reason ?? null,
    });

    const precheck = await this.#db
      .prepare(
        `SELECT precheck_id, version, snapshot_ref, passed
         FROM prechecks
         WHERE tenant_id = ?1 AND case_id = ?2 AND precheck_id = ?3`,
      )
      .bind(row.tenant_id, row.case_id, input.precheckId)
      .first<{ precheck_id: string; version: number; snapshot_ref: string; passed: number }>();

    if (
      !precheck ||
      precheck.passed !== 1 ||
      precheck.version !== row.version ||
      precheck.snapshot_ref !== currentSnapshotRef
    ) {
      throw new RepositoryError(
        "PRECHECK_REQUIRED",
        409,
        "A passed precheck matching the current case version and snapshot is required.",
      );
    }

    const confirmationId = this.#id("cf");
    const awaitingVersion = row.version + 1;
    const expiresAt = now + 600;
    const cmdId = this.#id("cmd");
    const origin = ctx.origin ?? "https://forms.example.org";
    const view: ConfirmationView = {
      caseId: row.case_id,
      version: awaitingVersion,
      status: "AWAITING_CONFIRMATION",
      confirmationUrl: `${origin}/confirm/${confirmationId}`,
      expiresAt: toIso(expiresAt),
    };

    const results = await this.#db.batch([
      this.#db
        .prepare(
          `UPDATE cases
           SET version = ?1, status = 'AWAITING_CONFIRMATION',
               last_command_id = ?2, updated_at = ?3
           WHERE tenant_id = ?4 AND case_id = ?5 AND version = ?6
             AND status IN ('DRAFT','NEEDS_INFO')`,
        )
        .bind(awaitingVersion, cmdId, now, row.tenant_id, row.case_id, row.version),
      this.#db
        .prepare(
          `INSERT INTO confirmations (
             tenant_id, case_id, confirmation_id, precheck_id, checked_version,
             snapshot_ref, passed, awaiting_version, previous_status, state,
             created_at, expires_at, consumed_by_command
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8, 'OPEN', ?9, ?10, NULL)`,
        )
        .bind(
          row.tenant_id,
          row.case_id,
          confirmationId,
          precheck.precheck_id,
          row.version,
          currentSnapshotRef,
          awaitingVersion,
          row.status,
          now,
          expiresAt,
        ),
      this.#insertAuditStmt(ctx, row.case_id, awaitingVersion, "CONFIRMATION_REQUESTED", now, {
        confirmationId,
        precheckId: precheck.precheck_id,
      }),
      this.#insertIdempotencyStmt(
        ctx,
        "POST",
        path,
        idempotencyKey,
        requestRef,
        row.case_id,
        view,
        now,
      ),
    ]);

    if (results[0]?.meta.changes !== 1) {
      throw new RepositoryError("VERSION_CONFLICT", 409, "Concurrent modification detected.");
    }

    return view;
  }

  /**
   * Read-only preview for GET /confirm/{confirmationId}.
   * Strictly WEB + applicant owner. Never consumes or submits.
   */
  async getConfirmationPreview(
    ctx: TenantContext,
    confirmationId: string,
  ): Promise<{
    confirmationId: string;
    state: ConfirmationRow["state"];
    expiresAt: string;
    recipient: string;
    purpose: string;
    title: string;
    /** 案件所属表单的 slug；确认页据此加载正确的表单定义。 */
    slug: string;
    /** 本次确认对应的提交轮次：1 为首次提交，2 起为补件提交。 */
    round: number;
    caseView: CaseView;
  }> {
    if (ctx.channel !== "WEB") {
      throw new RepositoryError(
        "FORBIDDEN",
        403,
        "Only the applicant's browser session may open a confirmation page.",
      );
    }

    const conf = await this.#db
      .prepare(
        `SELECT tenant_id, case_id, confirmation_id, precheck_id, checked_version,
                snapshot_ref, awaiting_version, previous_status, state,
                created_at, expires_at, consumed_by_command
         FROM confirmations
         WHERE tenant_id = ?1 AND confirmation_id = ?2`,
      )
      .bind(ctx.tenantId, confirmationId)
      .first<ConfirmationRow>();

    if (!conf) {
      throw new RepositoryError("NOT_FOUND", 404, "Confirmation not found.");
    }

    const row = await this.#requireOwnedCase(ctx, conf.case_id);
    const manifest = await this.getFormVersion(row.tenant_id, row.form_id, row.form_version);
    if (!manifest) {
      throw new RepositoryError("NOT_FOUND", 404, "Locked form version not found.");
    }

    const caseView = await this.#buildCaseView(ctx, row);
    // Round of this confirmation = 1 + submissions of this case made before it. Counting
    // receipts + 1 is wrong once this confirmation is consumed. Order by case version, not by
    // created_at: created_at is whole seconds and confirmation ids are random, so two
    // confirmations in the same second could be ordered wrongly. A submission stores
    // version = awaiting_version + 1, and every later confirmation has
    // awaiting_version = checked_version + 1 > that submission version, while this
    // confirmation's own submission has version = awaiting_version + 1.
    const earlier = await this.#db
      .prepare(
        `SELECT COUNT(*) AS n
         FROM submissions s
         WHERE s.tenant_id = ?1 AND s.case_id = ?2
           AND s.version <= ?3`,
      )
      .bind(ctx.tenantId, conf.case_id, conf.awaiting_version)
      .first<{ n: number }>();
    return {
      confirmationId: conf.confirmation_id,
      state: conf.state,
      round: (earlier?.n ?? 0) + 1,
      expiresAt: toIso(conf.expires_at),
      recipient: manifest.recipient,
      purpose: manifest.purpose,
      title: manifest.title,
      slug: manifest.slug,
      caseView,
    };
  }

  /**
   * Atomic personal confirmation & submission (POST /api/v1/confirmations/{confirmationId}/approve).
   * Strictly WEB + applicant owner. Single D1 batch guarantees:
   * - Zero-row conditional update CANNOT create a snapshot, receipt, or outbox event.
   * - Any failure in receipt, assignment, or outbox rolls back the entire batch.
   * - Replaying the same Idempotency-Key + payload returns the original result without duplicate receipts.
   */
  async approveConfirmation(
    ctx: TenantContext,
    confirmationId: string,
    input: { version: number; approved: true },
    idempotencyKey: string,
  ): Promise<CaseView> {
    if (ctx.channel !== "WEB") {
      throw new RepositoryError(
        "FORBIDDEN",
        403,
        "Agents cannot approve or submit on behalf of the applicant.",
      );
    }
    if (input.approved !== true) {
      throw new RepositoryError("INVALID_VALUE", 400, "approved must be true.");
    }

    const now = this.#now();
    const path = `/api/v1/confirmations/${confirmationId}/approve`;

    const conf = await this.#db
      .prepare(
        `SELECT tenant_id, case_id, confirmation_id, precheck_id, checked_version,
                snapshot_ref, awaiting_version, previous_status, state,
                created_at, expires_at, consumed_by_command
         FROM confirmations
         WHERE tenant_id = ?1 AND confirmation_id = ?2`,
      )
      .bind(ctx.tenantId, confirmationId)
      .first<ConfirmationRow>();

    if (!conf) {
      throw new RepositoryError("NOT_FOUND", 404, "Confirmation not found.");
    }

    // Verify ownership BEFORE idempotency replay
    const initialRow = await this.#requireOwnedCase(ctx, conf.case_id);

    const requestRef = await computeRequestRef({
      confirmationId,
      version: input.version,
      approved: true,
    });

    const replay = await this.#checkIdempotency<CaseView>(
      ctx,
      "POST",
      path,
      idempotencyKey,
      requestRef,
      now,
    );
    if (replay.hit) return replay.result;

    // Expiry check: if expired, atomically revert case and return 410 CONFIRMATION_EXPIRED
    if (conf.state === "EXPIRED" || (conf.state === "OPEN" && now >= conf.expires_at)) {
      if (conf.state === "OPEN") {
        await this.#expireIfOverdue(initialRow, now);
      }
      throw new RepositoryError(
        "CONFIRMATION_EXPIRED",
        410,
        "This confirmation link has expired. Please run precheck and request a new confirmation.",
      );
    }

    if (conf.state !== "OPEN") {
      throw new RepositoryError(
        "CONFIRMATION_INVALIDATED",
        409,
        "This confirmation is no longer valid.",
      );
    }

    if (
      initialRow.status !== "AWAITING_CONFIRMATION" ||
      initialRow.version !== input.version ||
      initialRow.version !== conf.awaiting_version
    ) {
      throw new RepositoryError(
        "CONFIRMATION_INVALIDATED",
        409,
        "Case changed since confirmation was requested.",
      );
    }

    const manifest = await this.getFormVersion(
      initialRow.tenant_id,
      initialRow.form_id,
      initialRow.form_version,
    );
    if (!manifest) {
      throw new RepositoryError("NOT_FOUND", 404, "Locked form version not found.");
    }
    const attachments = await this.#loadCaseAttachments(initialRow.tenant_id, initialRow.case_id);
    const fields = JSON.parse(initialRow.fields_json || "{}") as FieldsMap;
    const currentSnapshotRef = await computeSnapshotRef({
      formId: initialRow.form_id,
      formVersion: initialRow.form_version,
      recipient: manifest.recipient,
      purpose: manifest.purpose,
      fields,
      attachments: Object.values(attachments).map((a) => ({
        key: a.fieldKey,
        attachmentId: a.attachmentId,
      })),
      manualReviewReason: initialRow.manual_review_reason ?? null,
    });

    if (currentSnapshotRef !== conf.snapshot_ref) {
      throw new RepositoryError(
        "CONFIRMATION_INVALIDATED",
        409,
        "Snapshot no longer matches the confirmed version.",
      );
    }

    // Load routing policy and existing assignment/correction before atomic batch
    const [existingAssignment, activeCorrection, routingPolicy, precheckRow] = await Promise.all([
      this.#db
        .prepare(
          `SELECT reviewer_id FROM case_assignments WHERE tenant_id = ?1 AND case_id = ?2`,
        )
        .bind(initialRow.tenant_id, initialRow.case_id)
        .first<{ reviewer_id: string }>(),
      this.#loadActiveCorrection(initialRow.tenant_id, initialRow.case_id),
      this.#db
        .prepare(
          `SELECT default_reviewer_id, default_specialist_id
           FROM form_routing_policies
           WHERE tenant_id = ?1 AND form_id = ?2`,
        )
        .bind(initialRow.tenant_id, initialRow.form_id)
        .first<{ default_reviewer_id: string; default_specialist_id: string }>(),
      this.#db
        .prepare(
          `SELECT issues_json FROM prechecks WHERE tenant_id = ?1 AND precheck_id = ?2`,
        )
        .bind(initialRow.tenant_id, conf.precheck_id)
        .first<{ issues_json: string }>(),
    ]);
    const precheckFindings = precheckRow?.issues_json
      ? (JSON.parse(precheckRow.issues_json) as Array<{ key: string; code: string; severity: string }>)
          .map((iss) => ({ key: iss.key, code: iss.code, severity: iss.severity }))
      : [];

    const correctionKeys = activeCorrection
      ? (JSON.parse(activeCorrection.keys_json) as string[])
      : [];
    const shouldEscalate =
      activeCorrection !== null &&
      activeCorrection.state === "OPEN" &&
      initialRow.manual_review_reason === "alternativeUnavailable" &&
      correctionKeys.includes(resolveManualReviewFieldKey(manifest));

    // 新建表单没有单独的路由策略行时，使用锁定版本定义中的 reviewGroup（发布检查已要求配置默认审核人）。
    const definedGroup = (manifest as unknown as { reviewGroup?: { defaultReviewerId?: string | null; specialistId?: string | null } } | null)?.reviewGroup;
    const effectiveRouting: { default_reviewer_id: string; default_specialist_id: string | null } | null = routingPolicy
      ? routingPolicy
      : definedGroup?.defaultReviewerId
        ? { default_reviewer_id: definedGroup.defaultReviewerId, default_specialist_id: definedGroup.specialistId ?? null }
        : null;
    if (!existingAssignment && !effectiveRouting) {
      throw new RepositoryError(
        "ROUTING_NOT_CONFIGURED",
        503,
        "Form default reviewer routing policy is not configured.",
      );
    }
    if (shouldEscalate && !effectiveRouting?.default_specialist_id) {
      throw new RepositoryError(
        "ROUTING_NOT_CONFIGURED",
        503,
        "Form default specialist routing policy is not configured.",
      );
    }

    const submittedVersion = conf.awaiting_version + 1;
    const commandId = this.#id("cmd");
    const receiptId = this.#id("rcpt");
    const snapshotPayload = {
      caseId: initialRow.case_id,
      formId: initialRow.form_id,
      formVersion: initialRow.form_version,
      version: submittedVersion,
      recipient: manifest.recipient,
      purpose: manifest.purpose,
      fields,
      attachments: Object.values(attachments).map((a) => ({
        key: a.fieldKey,
        attachmentId: a.attachmentId,
        fileName: a.filename,
      })),
      findings: precheckFindings,
      manualReviewReason: initialRow.manual_review_reason ?? null,
      snapshotRef: currentSnapshotRef,
    };

    // Build expected response for idempotency record
    const submittedRow: CaseRow = {
      ...initialRow,
      version: submittedVersion,
      status: "SUBMITTED",
      last_command_id: commandId,
      updated_at: now,
    };
    const resultView = await this.#buildCaseView(ctx, submittedRow);
    delete resultView.confirmation;
    delete resultView.correction;
    resultView.receipts = [
      ...resultView.receipts,
      { receiptId, version: submittedVersion, submittedAt: toIso(now) },
    ];

    const stmts: D1PreparedStatement[] = [
      // 1. Conditional consume confirmation ONLY if case is still at awaiting_version & AWAITING_CONFIRMATION.
      //    If this updates 0 rows, step 3's FK on (tenant_id, case_id, confirmation_id, awaiting_version, command_id)
      //    fails inside the transaction and D1 rolls back the entire batch!
      this.#db
        .prepare(
          `UPDATE confirmations
           SET state = 'CONSUMED', consumed_by_command = ?1
           WHERE tenant_id = ?2 AND case_id = ?3 AND confirmation_id = ?4
             AND state = 'OPEN' AND awaiting_version = ?5 AND expires_at > ?6
             AND EXISTS (
               SELECT 1 FROM cases
               WHERE tenant_id = ?2 AND case_id = ?3
                 AND version = ?5 AND status = 'AWAITING_CONFIRMATION'
             )`,
        )
        .bind(
          commandId,
          initialRow.tenant_id,
          initialRow.case_id,
          conf.confirmation_id,
          conf.awaiting_version,
          now,
        ),
      // 2. Conditional case transition to SUBMITTED
      this.#db
        .prepare(
          `UPDATE cases
           SET version = ?1, status = 'SUBMITTED', last_command_id = ?2, updated_at = ?3
           WHERE tenant_id = ?4 AND case_id = ?5 AND version = ?6
             AND status = 'AWAITING_CONFIRMATION'`,
        )
        .bind(
          submittedVersion,
          commandId,
          now,
          initialRow.tenant_id,
          initialRow.case_id,
          conf.awaiting_version,
        ),
      // 3. Immutable submission snapshot + receipt (FK-bound to consumed confirmation!)
      this.#db
        .prepare(
          `INSERT INTO submissions (
             tenant_id, case_id, receipt_id, version, confirmation_id,
             awaiting_version, command_id, snapshot_json, submitted_at
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
        )
        .bind(
          initialRow.tenant_id,
          initialRow.case_id,
          receiptId,
          submittedVersion,
          conf.confirmation_id,
          conf.awaiting_version,
          commandId,
          JSON.stringify(snapshotPayload),
          now,
        ),
      // 4. Freeze current bound READY files into submission_files
      this.#db
        .prepare(
          `INSERT INTO submission_files (tenant_id, case_id, version, field_key, attachment_id, upload_state)
           SELECT tenant_id, case_id, ?1, field_key, attachment_id, upload_state
           FROM case_files
           WHERE tenant_id = ?2 AND case_id = ?3`,
        )
        .bind(submittedVersion, initialRow.tenant_id, initialRow.case_id),
    ];

    // 5. Reviewer assignment / correction closure or specialist escalation
    if (!existingAssignment && effectiveRouting) {
      stmts.push(
        this.#db
          .prepare(
            `INSERT INTO case_assignments (
               tenant_id, case_id, form_id, reviewer_id, role, assigned_version, assigned_at
             ) VALUES (?1, ?2, ?3, ?4, 'REVIEWER', ?5, ?6)`,
          )
          .bind(
            initialRow.tenant_id,
            initialRow.case_id,
            initialRow.form_id,
            effectiveRouting.default_reviewer_id,
            submittedVersion,
            now,
          ),
      );
    }

    if (activeCorrection && activeCorrection.state === "OPEN") {
      if (shouldEscalate && effectiveRouting) {
        stmts.push(
          this.#db
            .prepare(
              `UPDATE corrections
               SET state = 'ESCALATED', specialist_id = ?1, escalated_at = ?2
               WHERE tenant_id = ?3 AND case_id = ?4 AND correction_id = ?5 AND state = 'OPEN'`,
            )
            .bind(
              effectiveRouting.default_specialist_id,
              now,
              initialRow.tenant_id,
              initialRow.case_id,
              activeCorrection.correction_id,
            ),
          this.#db
            .prepare(
              `UPDATE case_assignments
               SET reviewer_id = ?1, assigned_version = ?2, assigned_at = ?3
               WHERE tenant_id = ?4 AND case_id = ?5`,
            )
            .bind(
              effectiveRouting.default_specialist_id,
              submittedVersion,
              now,
              initialRow.tenant_id,
              initialRow.case_id,
            ),
        );
      } else {
        stmts.push(
          this.#db
            .prepare(
              `UPDATE corrections
               SET state = 'CLOSED', closed_at = ?1, closure_kind = 'RESUBMITTED'
               WHERE tenant_id = ?2 AND case_id = ?3 AND correction_id = ?4 AND state = 'OPEN'`,
            )
            .bind(now, initialRow.tenant_id, initialRow.case_id, activeCorrection.correction_id),
        );
      }
    }

    // 6. Transactional outbox notification events
    const eventKind = activeCorrection
      ? shouldEscalate
        ? "CORRECTION_ESCALATED"
        : "CASE_RESUBMITTED"
      : "CASE_SUBMITTED";
    stmts.push(
      this.#db
        .prepare(
          `INSERT INTO outbox (
             tenant_id, event_id, case_id, version, kind, audience,
             state, attempt_count, next_attempt_at, payload_json
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'PENDING', 0, ?7, ?8)`,
        )
        .bind(
          initialRow.tenant_id,
          this.#id("out"),
          initialRow.case_id,
          submittedVersion,
          "REVIEW_ASSIGNED",
          shouldEscalate ? "SPECIALIST" : "REVIEWER",
          (typeof now === "number" ? (now > 1e12 ? Math.floor(now / 1000) : Math.floor(now)) : Math.floor(Date.parse(String(now)) / 1000)),
          JSON.stringify({ receiptId, caseId: initialRow.case_id, version: submittedVersion }),
        ),
      this.#db
        .prepare(
          `INSERT INTO outbox (
             tenant_id, event_id, case_id, version, kind, audience,
             state, attempt_count, next_attempt_at, payload_json
           ) VALUES (?1, ?2, ?3, ?4, ?5, 'APPLICANT', 'PENDING', 0, ?6, ?7)`,
        )
        .bind(
          initialRow.tenant_id,
          this.#id("out"),
          initialRow.case_id,
          submittedVersion,
          "CASE_SUBMITTED",
          (typeof now === "number" ? (now > 1e12 ? Math.floor(now / 1000) : Math.floor(now)) : Math.floor(Date.parse(String(now)) / 1000)),
          JSON.stringify({ receiptId, caseId: initialRow.case_id, version: submittedVersion }),
        ),
      this.#insertAuditStmt(ctx, initialRow.case_id, submittedVersion, eventKind, now, {
        receiptId,
        confirmationId: conf.confirmation_id,
      }),
      this.#insertIdempotencyStmt(
        ctx,
        "POST",
        path,
        idempotencyKey,
        requestRef,
        initialRow.case_id,
        resultView,
        now,
      ),
    );

    try {
      const results = await this.#db.batch(stmts);
      if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
        throw new RepositoryError(
          "CONFIRMATION_INVALIDATED",
          409,
          "Confirmation could not be consumed atomically.",
        );
      }
    } catch (err) {
      if (err instanceof RepositoryError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("FOREIGN KEY") || msg.includes("UNIQUE")) {
        throw new RepositoryError(
          "CONFIRMATION_INVALIDATED",
          409,
          "Concurrent confirmation or stale case version prevented submission.",
        );
      }
      throw err;
    }

    return resultView;
  }

  async withdrawCase(
    ctx: TenantContext,
    caseId: string,
    input: { version: number },
    idempotencyKey: string,
  ): Promise<CaseView> {
    if (ctx.channel !== "WEB") {
      throw new RepositoryError(
        "FORBIDDEN",
        403,
        "Only the applicant in a browser session may withdraw a case.",
      );
    }

    const now = this.#now();
    const path = `/api/v1/cases/${caseId}/withdraw`;
    const initialRow = await this.#requireOwnedCase(ctx, caseId);

    const requestRef = await computeRequestRef({ version: input.version });
    const replay = await this.#checkIdempotency<CaseView>(
      ctx,
      "POST",
      path,
      idempotencyKey,
      requestRef,
      now,
    );
    if (replay.hit) return replay.result;

    const row = await this.#expireIfOverdue(initialRow, now);
    if (row.version !== input.version) {
      throw new RepositoryError("VERSION_CONFLICT", 409, "Case version mismatch.");
    }
    if (row.status === "ACCEPTED" || row.status === "WITHDRAWN") {
      throw new RepositoryError(
        "INVALID_STATE",
        409,
        `Case in status ${row.status} cannot be withdrawn.`,
      );
    }

    const nextVersion = row.version + 1;
    const cmdId = this.#id("cmd");
    const withdrawnRow: CaseRow = {
      ...row,
      version: nextVersion,
      status: "WITHDRAWN",
      last_command_id: cmdId,
      updated_at: now,
    };
    const resultView = await this.#buildCaseView(ctx, withdrawnRow);
    delete resultView.confirmation;
    delete resultView.correction;

    const stmts: D1PreparedStatement[] = [
      this.#db
        .prepare(
          `UPDATE confirmations
           SET state = 'INVALIDATED'
           WHERE tenant_id = ?1 AND case_id = ?2 AND state = 'OPEN'`,
        )
        .bind(row.tenant_id, row.case_id),
      this.#db
        .prepare(
          `UPDATE corrections
           SET state = 'CLOSED', closed_at = ?1, closure_kind = 'WITHDRAWN'
           WHERE tenant_id = ?2 AND case_id = ?3 AND state IN ('OPEN','ESCALATED')`,
        )
        .bind(now, row.tenant_id, row.case_id),
      this.#db
        .prepare(
          `UPDATE cases
           SET version = ?1, status = 'WITHDRAWN', last_command_id = ?2, updated_at = ?3
           WHERE tenant_id = ?4 AND case_id = ?5 AND version = ?6
             AND status IN ('DRAFT','AWAITING_CONFIRMATION','SUBMITTED','NEEDS_INFO')`,
        )
        .bind(nextVersion, cmdId, now, row.tenant_id, row.case_id, row.version),
      this.#insertAuditStmt(ctx, row.case_id, nextVersion, "CASE_WITHDRAWN", now),
      this.#insertIdempotencyStmt(
        ctx,
        "POST",
        path,
        idempotencyKey,
        requestRef,
        row.case_id,
        resultView,
        now,
      ),
    ];

    const results = await this.#db.batch(stmts);
    if (results[2]?.meta.changes !== 1) {
      throw new RepositoryError("VERSION_CONFLICT", 409, "Concurrent modification detected.");
    }

    return resultView;
  }

  // ---------------------------------------------------------------------------
  // Staff / Reviewer Operations (strictly scoped via reviewer_submissions view)
  // ---------------------------------------------------------------------------

  async listReviewerInbox(
    ctx: TenantContext,
    formId?: string,
  ): Promise<ReviewerSubmissionSummary[]> {
    const res = formId
      ? await this.#db
          .prepare(
            `SELECT s.tenant_id, s.reviewer_id, s.form_id, s.case_id,
                    s.version, s.receipt_id, s.submitted_at, s.review_status
             FROM reviewer_submissions AS s
             WHERE s.tenant_id = ?1 AND s.reviewer_id = ?2 AND s.form_id = ?3
               AND s.version = (
                 SELECT MAX(s2.version) FROM reviewer_submissions AS s2
                 WHERE s2.tenant_id = s.tenant_id AND s2.reviewer_id = s.reviewer_id
                   AND s2.case_id = s.case_id
               )
             ORDER BY s.submitted_at DESC, s.case_id ASC`,
          )
          .bind(ctx.tenantId, ctx.actorId, formId)
          .all<{
            tenant_id: string;
            reviewer_id: string;
            form_id: string;
            case_id: string;
            version: number;
            receipt_id: string;
            submitted_at: number;
            review_status: CaseStatus;
          }>()
      : await this.#db
          .prepare(
            `SELECT s.tenant_id, s.reviewer_id, s.form_id, s.case_id,
                    s.version, s.receipt_id, s.submitted_at, s.review_status
             FROM reviewer_submissions AS s
             WHERE s.tenant_id = ?1 AND s.reviewer_id = ?2
               AND s.version = (
                 SELECT MAX(s2.version) FROM reviewer_submissions AS s2
                 WHERE s2.tenant_id = s.tenant_id AND s2.reviewer_id = s.reviewer_id
                   AND s2.case_id = s.case_id
               )
             ORDER BY s.submitted_at DESC, s.case_id ASC`,
          )
          .bind(ctx.tenantId, ctx.actorId)
          .all<{
            tenant_id: string;
            reviewer_id: string;
            form_id: string;
            case_id: string;
            version: number;
            receipt_id: string;
            submitted_at: number;
            review_status: CaseStatus;
          }>();

    return res.results.map((r) => ({
      tenantId: r.tenant_id,
      reviewerId: r.reviewer_id,
      formId: r.form_id,
      caseId: r.case_id,
      version: r.version,
      receiptId: r.receipt_id,
      submittedAt: toIso(r.submitted_at),
      reviewStatus: r.review_status,
    }));
  }

  async getReviewerSubmission(
    ctx: TenantContext,
    caseId: string,
    version?: number,
  ): Promise<ReviewerSubmissionDetail> {
    const row =
      version !== undefined
        ? await this.#db
            .prepare(
              `SELECT rs.tenant_id, rs.reviewer_id, rs.form_id, rs.case_id,
                      rs.version, rs.receipt_id, rs.submitted_at, rs.review_status,
                      sub.snapshot_json
               FROM reviewer_submissions AS rs
               JOIN submissions AS sub
                 ON sub.tenant_id = rs.tenant_id AND sub.case_id = rs.case_id
                AND sub.version = rs.version
               WHERE rs.tenant_id = ?1 AND rs.reviewer_id = ?2
                 AND rs.case_id = ?3 AND rs.version = ?4`,
            )
            .bind(ctx.tenantId, ctx.actorId, caseId, version)
            .first<{
              tenant_id: string;
              reviewer_id: string;
              form_id: string;
              case_id: string;
              version: number;
              receipt_id: string;
              submitted_at: number;
              review_status: CaseStatus;
              snapshot_json: string;
            }>()
        : await this.#db
            .prepare(
              `SELECT rs.tenant_id, rs.reviewer_id, rs.form_id, rs.case_id,
                      rs.version, rs.receipt_id, rs.submitted_at, rs.review_status,
                      sub.snapshot_json
               FROM reviewer_submissions AS rs
               JOIN submissions AS sub
                 ON sub.tenant_id = rs.tenant_id AND sub.case_id = rs.case_id
                AND sub.version = rs.version
               WHERE rs.tenant_id = ?1 AND rs.reviewer_id = ?2 AND rs.case_id = ?3
               ORDER BY rs.version DESC
               LIMIT 1`,
            )
            .bind(ctx.tenantId, ctx.actorId, caseId)
            .first<{
              tenant_id: string;
              reviewer_id: string;
              form_id: string;
              case_id: string;
              version: number;
              receipt_id: string;
              submitted_at: number;
              review_status: CaseStatus;
              snapshot_json: string;
            }>();

    if (!row) {
      throw new RepositoryError("NOT_FOUND", 404, "Submitted case not found or not assigned.");
    }

    const [filesRes, correction] = await Promise.all([
      this.#db
        .prepare(
          `SELECT f.field_key, f.attachment_id, u.filename
           FROM submission_files AS f
           JOIN uploads AS u
             ON u.tenant_id = f.tenant_id AND u.case_id = f.case_id
            AND u.field_key = f.field_key AND u.attachment_id = f.attachment_id
            AND u.state = 'READY'
           WHERE f.tenant_id = ?1 AND f.case_id = ?2 AND f.version = ?3
           ORDER BY f.field_key ASC`,
        )
        .bind(row.tenant_id, row.case_id, row.version)
        .all<{ field_key: string; attachment_id: string; filename: string }>(),
      this.#loadActiveCorrection(row.tenant_id, row.case_id),
    ]);
    // Round 24: full correction history (open and closed), oldest first (rowid breaks ties within the
    // same second, since correction ids are random), so the reviewer can still
    // see a correction after the applicant resubmitted and closed it.
    const historyRes = await this.#db
      .prepare(
        `SELECT correction_id, source_version, keys_json, reason, reviewer_id, state,
                specialist_id, created_at, escalated_at, closed_at, closure_kind, resolution_note
         FROM corrections
         WHERE tenant_id = ?1 AND case_id = ?2
         ORDER BY created_at ASC, rowid ASC`,
      )
      .bind(row.tenant_id, row.case_id)
      .all<{
        correction_id: string;
        source_version: number;
        keys_json: string;
        reason: string;
        reviewer_id: string;
        state: string;
        specialist_id: string | null;
        created_at: number;
        escalated_at: number | null;
        closed_at: number | null;
        closure_kind: string | null;
        resolution_note: string | null;
      }>();

    // Locked form definition of this submission, for localized labels in the reviewer console.
    const snapshotVersion = (JSON.parse(row.snapshot_json) as { formVersion?: unknown }).formVersion;
    const lockedVersion = typeof snapshotVersion === "number" ? snapshotVersion : undefined;
    const defRow = await this.#db
      .prepare(
        `SELECT fv.definition_json, f.slug
         FROM forms AS f
         JOIN form_versions AS fv ON fv.tenant_id = f.tenant_id AND fv.form_id = f.form_id
         WHERE f.tenant_id = ?1 AND f.form_id = ?2
         ORDER BY CASE WHEN fv.form_version = ?3 THEN 0 ELSE 1 END, fv.form_version DESC
         LIMIT 1`,
      )
      .bind(row.tenant_id, row.form_id, lockedVersion ?? -1)
      .first<{ definition_json: string; slug: string }>();
    let formInfo: ReturnType<typeof staffFormInfo> | undefined;
    try {
      formInfo = defRow ? staffFormInfo(JSON.parse(defRow.definition_json), defRow.slug) : undefined;
    } catch {
      formInfo = undefined;
    }

    return {
      tenantId: row.tenant_id,
      reviewerId: row.reviewer_id,
      formId: row.form_id,
      caseId: row.case_id,
      version: row.version,
      receiptId: row.receipt_id,
      submittedAt: toIso(row.submitted_at),
      reviewStatus: row.review_status,
      ...(defRow ? { slug: defRow.slug } : {}),
      ...(formInfo ? { form: formInfo } : {}),
      snapshot: JSON.parse(row.snapshot_json) as Record<string, unknown>,
      attachments: filesRes.results.map((f) => ({
        key: f.field_key,
        attachmentId: f.attachment_id,
        fileName: f.filename,
      })),
      ...(correction
        ? {
            correction: {
              correctionId: correction.correction_id,
              keys: JSON.parse(correction.keys_json) as string[],
              reason: correction.reason,
              state: correction.state,
              specialistId: correction.specialist_id,
            },
          }
        : {}),
      corrections: historyRes.results.map((h) => ({
        correctionId: h.correction_id,
        sourceVersion: h.source_version,
        keys: JSON.parse(h.keys_json) as string[],
        reason: h.reason,
        state: h.state,
        reviewerId: h.reviewer_id,
        specialistId: h.specialist_id,
        createdAt: toIso(h.created_at),
        ...(h.escalated_at !== null ? { escalatedAt: toIso(h.escalated_at) } : {}),
        ...(h.closed_at !== null ? { closedAt: toIso(h.closed_at) } : {}),
        ...(h.closure_kind !== null ? { closureKind: h.closure_kind } : {}),
        ...(h.resolution_note !== null ? { resolutionNote: h.resolution_note } : {}),
      })),
    };
  }

  async getReviewerAttachmentObject(
    ctx: TenantContext,
    caseId: string,
    version: number,
    attachmentId: string,
  ): Promise<{ objectKey: string; mediaType: string; filename: string } | null> {
    const row = await this.#db
      .prepare(
        `SELECT u.object_key, u.media_type, u.filename
         FROM reviewer_submissions AS s
         JOIN submission_files AS f
           ON f.tenant_id = s.tenant_id AND f.case_id = s.case_id AND f.version = s.version
         JOIN uploads AS u
           ON u.tenant_id = f.tenant_id AND u.case_id = f.case_id
          AND u.field_key = f.field_key AND u.attachment_id = f.attachment_id
          AND u.state = 'READY'
         WHERE s.tenant_id = ?1 AND s.reviewer_id = ?2
           AND s.case_id = ?3 AND s.version = ?4 AND f.attachment_id = ?5`,
      )
      .bind(ctx.tenantId, ctx.actorId, caseId, version, attachmentId)
      .first<{ object_key: string; media_type: string; filename: string }>();

    if (!row) return null;
    return {
      objectKey: row.object_key,
      mediaType: row.media_type,
      filename: row.filename,
    };
  }

  async reassignReviewer(
    ctx: TenantContext,
    caseId: string,
    newReviewerId: string,
  ): Promise<void> {
    const now = this.#now();
    const latest = await this.#db
      .prepare(
        `SELECT MAX(version) AS max_ver FROM submissions WHERE tenant_id = ?1 AND case_id = ?2`,
      )
      .bind(ctx.tenantId, caseId)
      .first<{ max_ver: number | null }>();
    if (!latest?.max_ver) {
      throw new RepositoryError("NOT_FOUND", 404, "Submitted case not found.");
    }

    const res = await this.#db.batch([
      this.#db
        .prepare(
          `UPDATE case_assignments
           SET reviewer_id = ?1, assigned_version = ?2, assigned_at = ?3
           WHERE tenant_id = ?4 AND case_id = ?5`,
        )
        .bind(newReviewerId, latest.max_ver, now, ctx.tenantId, caseId),
      this.#insertAuditStmt(ctx, caseId, latest.max_ver, "REVIEWER_REASSIGNED", now, {
        newReviewerId,
      }),
    ]);

    if (res[0]?.meta.changes !== 1) {
      throw new RepositoryError("NOT_FOUND", 404, "Assignment not found.");
    }
  }

  async #requireAssignedReviewerForAction(
    ctx: TenantContext,
    caseId: string,
  ): Promise<{ caseRow: CaseRow; latestSubmissionVersion: number }> {
    if (ctx.channel !== "WEB") {
      throw new RepositoryError("FORBIDDEN", 403, "Reviewer actions require a browser session.");
    }
    const vis = await this.#db
      .prepare(
        `SELECT MAX(version) AS max_ver
         FROM reviewer_submissions
         WHERE tenant_id = ?1 AND reviewer_id = ?2 AND case_id = ?3`,
      )
      .bind(ctx.tenantId, ctx.actorId, caseId)
      .first<{ max_ver: number | null }>();

    if (!vis?.max_ver) {
      throw new RepositoryError("FORBIDDEN", 403, "Reviewer is not authorized for this case.");
    }

    const caseRow = await this.#db
      .prepare(
        `SELECT tenant_id, case_id, form_id, form_version, applicant_id, version, status,
                fields_json, sources_json, manual_review_reason, last_command_id, updated_at, created_at
         FROM cases
         WHERE tenant_id = ?1 AND case_id = ?2`,
      )
      .bind(ctx.tenantId, caseId)
      .first<CaseRow>();

    if (!caseRow) {
      throw new RepositoryError("NOT_FOUND", 404, "Case not found.");
    }

    return { caseRow, latestSubmissionVersion: vis.max_ver };
  }

  async requestCorrection(
    ctx: TenantContext,
    caseId: string,
    input: { version: number; keys: string[]; reason: string },
    idempotencyKey: string,
  ): Promise<CaseView> {
    const now = this.#now();
    const path = `/api/v1/cases/${caseId}/corrections`;
    const { caseRow, latestSubmissionVersion } = await this.#requireAssignedReviewerForAction(
      ctx,
      caseId,
    );

    const requestRef = await computeRequestRef({
      version: input.version,
      keys: [...input.keys].sort(),
      reason: input.reason,
    });
    const replay = await this.#checkIdempotency<CaseView>(
      ctx,
      "POST",
      path,
      idempotencyKey,
      requestRef,
      now,
    );
    if (replay.hit) return replay.result;

    if (caseRow.version !== input.version) {
      throw new RepositoryError("VERSION_CONFLICT", 409, "Case version mismatch.");
    }
    if (caseRow.status !== "SUBMITTED") {
      throw new RepositoryError(
        "INVALID_STATE",
        409,
        `Corrections can only be requested on SUBMITTED cases, not ${caseRow.status}.`,
      );
    }

    const existingCorr = await this.#loadActiveCorrection(caseRow.tenant_id, caseRow.case_id);
    if (existingCorr?.state === "ESCALATED") {
      throw new RepositoryError(
        "CORRECTION_ESCALATED",
        409,
        "Case is escalated to a specialist and must be resolved before regular review.",
      );
    }

    if (!Array.isArray(input.keys) || input.keys.length === 0) {
      throw new RepositoryError("INVALID_VALUE", 422, "keys must be a non-empty array.");
    }
    const uniqueKeys = [...new Set(input.keys)];
    const reason = input.reason?.trim() ?? "";
    if (reason.length < 1 || reason.length > 1000) {
      throw new RepositoryError("INVALID_VALUE", 422, "reason must be 1..1000 characters.");
    }

    const manifest = await this.getFormVersion(
      caseRow.tenant_id,
      caseRow.form_id,
      caseRow.form_version,
    );
    if (!manifest) {
      throw new RepositoryError("NOT_FOUND", 404, "Locked form version not found.");
    }
    const validKeys = new Set(manifest.fields.map((f) => f.key));
    // Repeated groups (slice 4): item/child scopes are validated against the latest submission.
    const scopedRequests = uniqueKeys.filter((k) => looksScoped(k));
    let submittedFields: FieldsMap = {};
    if (scopedRequests.length > 0) {
      const srcRow = await this.#db
        .prepare(
          `SELECT snapshot_json FROM submissions
           WHERE tenant_id = ?1 AND case_id = ?2 AND version = ?3`,
        )
        .bind(caseRow.tenant_id, caseRow.case_id, latestSubmissionVersion)
        .first<{ snapshot_json: string }>();
      submittedFields = srcRow ? ((JSON.parse(srcRow.snapshot_json) as { fields?: FieldsMap }).fields ?? {}) : {};
    }
    for (const k of scopedRequests) {
      const scope = parseScopedCorrectionKey(k);
      const def = scope ? manifest.fields.find((f) => f.key === scope.groupKey) : undefined;
      const items = scope ? submittedFields[scope.groupKey] : undefined;
      const item = scope && Array.isArray(items) ? items[scope.index!] : undefined;
      const ok =
        scope !== null &&
        def?.type === "group" &&
        item !== undefined &&
        item !== null &&
        typeof item === "object" &&
        !Array.isArray(item) &&
        (scope.childKey === undefined || (def.fields ?? []).some((c) => c.key === scope.childKey));
      if (!ok) {
        throw new RepositoryError(
          "FIELD_NOT_ALLOWED",
          422,
          `Correction key "${k}" does not target an existing group item or child field in the latest submission.`,
          k,
        );
      }
    }
    for (const k of uniqueKeys) {
      if (looksScoped(k)) continue;
      if (!validKeys.has(k)) {
        throw new RepositoryError(
          "FIELD_NOT_ALLOWED",
          422,
          `Field "${k}" does not exist in locked form version.`,
          k,
        );
      }
    }

    // Snapshot original values from the latest formal submission for REPLACEMENT_REQUIRED checks
    const sub = await this.#db
      .prepare(
        `SELECT snapshot_json FROM submissions
         WHERE tenant_id = ?1 AND case_id = ?2 AND version = ?3`,
      )
      .bind(caseRow.tenant_id, caseRow.case_id, latestSubmissionVersion)
      .first<{ snapshot_json: string }>();
    const snap = sub ? (JSON.parse(sub.snapshot_json) as { fields?: FieldsMap; attachments?: AttachmentView[] }) : {};
    const snapAttByKey: Record<string, string | null> = {};
    for (const a of snap.attachments ?? []) snapAttByKey[a.key] = a.attachmentId;
    const snapFieldsWithAtt = injectGroupAttachmentIds(
      manifest,
      (snap.fields ?? {}) as Record<string, unknown>,
      snapAttByKey,
    );
    const originals: Record<string, unknown> = {};
    for (const k of uniqueKeys) {
      const scope = parseScopedCorrectionKey(k);
      if (scope) {
        // Repeated groups (slice 4 & 5): store the targeted item or child value (including attachment IDs) at submission time.
        originals[k] = scopedTargetValue(scope, snapFieldsWithAtt);
        continue;
      }
      const def = manifest.fields.find((f) => f.key === k);
      if (def?.type === "attachment") {
        const found = (snap.attachments ?? []).find((a) => a.key === k);
        originals[k] = found?.attachmentId ?? null;
      } else if (def?.type === "group") {
        originals[k] = snapFieldsWithAtt[k] ?? null;
      } else {
        originals[k] = snap.fields?.[k] ?? null;
      }
    }

    const nextVersion = caseRow.version + 1;
    const cmdId = this.#id("cmd");
    const correctionId = this.#id("cor");
    const nextManual: ManualReviewReason = uniqueKeys.includes(resolveManualReviewFieldKey(manifest))
      ? null
      : (caseRow.manual_review_reason ?? null);

    const updatedRow: CaseRow = {
      ...caseRow,
      version: nextVersion,
      status: "NEEDS_INFO",
      manual_review_reason: nextManual,
      last_command_id: cmdId,
      updated_at: now,
    };
    const resultView = await this.#buildCaseView(ctx, updatedRow);
    resultView.correction = { correctionId, keys: uniqueKeys, reason };

    const results = await this.#db.batch([
      this.#db
        .prepare(
          `UPDATE cases
           SET version = ?1, status = 'NEEDS_INFO', manual_review_reason = ?2,
               last_command_id = ?3, updated_at = ?4
           WHERE tenant_id = ?5 AND case_id = ?6 AND version = ?7 AND status = 'SUBMITTED'`,
        )
        .bind(
          nextVersion,
          nextManual,
          cmdId,
          now,
          caseRow.tenant_id,
          caseRow.case_id,
          caseRow.version,
        ),
      this.#db
        .prepare(
          `INSERT INTO corrections (
             tenant_id, case_id, correction_id, source_version, keys_json,
             originals_json, reason, reviewer_id, state, created_at
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'OPEN', ?9)`,
        )
        .bind(
          caseRow.tenant_id,
          caseRow.case_id,
          correctionId,
          latestSubmissionVersion,
          JSON.stringify(uniqueKeys),
          JSON.stringify(originals),
          reason,
          ctx.actorId,
          now,
        ),
      this.#db
        .prepare(
          `INSERT INTO outbox (
             tenant_id, event_id, case_id, version, kind, audience,
             state, attempt_count, next_attempt_at, payload_json
           ) VALUES (?1, ?2, ?3, ?4, 'NEEDS_INFO', 'APPLICANT', 'PENDING', 0, ?5, ?6)`,
        )
        .bind(
          caseRow.tenant_id,
          this.#id("out"),
          caseRow.case_id,
          nextVersion,
          (typeof now === "number" ? (now > 1e12 ? Math.floor(now / 1000) : Math.floor(now)) : Math.floor(Date.parse(String(now)) / 1000)),
          JSON.stringify({ correctionId, keys: uniqueKeys }),
        ),
      this.#insertAuditStmt(ctx, caseRow.case_id, nextVersion, "CORRECTION_REQUESTED", now, {
        correctionId,
        keys: uniqueKeys,
      }),
      this.#insertIdempotencyStmt(
        ctx,
        "POST",
        path,
        idempotencyKey,
        requestRef,
        caseRow.case_id,
        resultView,
        now,
      ),
    ]);

    if (results[0]?.meta.changes !== 1) {
      throw new RepositoryError("VERSION_CONFLICT", 409, "Concurrent modification detected.");
    }

    return resultView;
  }

  async resolveEscalatedCorrection(
    ctx: TenantContext,
    caseId: string,
    input: { version: number; resolutionNote: string },
    idempotencyKey: string,
  ): Promise<CaseView> {
    const now = this.#now();
    const path = `/api/v1/cases/${caseId}/corrections/resolve`;
    const { caseRow } = await this.#requireAssignedReviewerForAction(ctx, caseId);

    const requestRef = await computeRequestRef({
      version: input.version,
      resolutionNote: input.resolutionNote,
    });
    const replay = await this.#checkIdempotency<CaseView>(
      ctx,
      "POST",
      path,
      idempotencyKey,
      requestRef,
      now,
    );
    if (replay.hit) return replay.result;

    if (caseRow.version !== input.version) {
      throw new RepositoryError("VERSION_CONFLICT", 409, "Case version mismatch.");
    }
    if (caseRow.status !== "SUBMITTED") {
      throw new RepositoryError("INVALID_STATE", 409, "Case must be SUBMITTED.");
    }

    const corr = await this.#loadActiveCorrection(caseRow.tenant_id, caseRow.case_id);
    if (!corr || corr.state !== "ESCALATED" || corr.specialist_id !== ctx.actorId) {
      throw new RepositoryError(
        "FORBIDDEN",
        403,
        "Only the assigned specialist may resolve an escalated correction.",
      );
    }

    const note = input.resolutionNote?.trim() ?? "";
    if (note.length < 1 || note.length > 1000) {
      throw new RepositoryError("INVALID_VALUE", 422, "resolutionNote must be 1..1000 characters.");
    }

    const nextVersion = caseRow.version + 1;
    const cmdId = this.#id("cmd");
    const updatedRow: CaseRow = {
      ...caseRow,
      version: nextVersion,
      last_command_id: cmdId,
      updated_at: now,
    };
    const resultView = await this.#buildCaseView(ctx, updatedRow);
    delete resultView.correction;

    const results = await this.#db.batch([
      this.#db
        .prepare(
          `UPDATE corrections
           SET state = 'CLOSED', closed_at = ?1, closure_kind = 'SPECIALIST_RESOLVED',
               resolution_note = ?2
           WHERE tenant_id = ?3 AND case_id = ?4 AND correction_id = ?5
             AND state = 'ESCALATED' AND specialist_id = ?6`,
        )
        .bind(now, note, caseRow.tenant_id, caseRow.case_id, corr.correction_id, ctx.actorId),
      this.#db
        .prepare(
          `UPDATE cases
           SET version = ?1, last_command_id = ?2, updated_at = ?3
           WHERE tenant_id = ?4 AND case_id = ?5 AND version = ?6 AND status = 'SUBMITTED'`,
        )
        .bind(nextVersion, cmdId, now, caseRow.tenant_id, caseRow.case_id, caseRow.version),
      this.#insertAuditStmt(ctx, caseRow.case_id, nextVersion, "CORRECTION_SPECIALIST_RESOLVED", now, {
        correctionId: corr.correction_id,
      }),
      this.#insertIdempotencyStmt(
        ctx,
        "POST",
        path,
        idempotencyKey,
        requestRef,
        caseRow.case_id,
        resultView,
        now,
      ),
    ]);

    if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
      throw new RepositoryError("VERSION_CONFLICT", 409, "Concurrent modification detected.");
    }

    return resultView;
  }

  async acceptCase(
    ctx: TenantContext,
    caseId: string,
    input: { version: number },
    idempotencyKey: string,
  ): Promise<CaseView> {
    const now = this.#now();
    const path = `/api/v1/cases/${caseId}/review`;
    const { caseRow } = await this.#requireAssignedReviewerForAction(ctx, caseId);

    const requestRef = await computeRequestRef({ version: input.version });
    const replay = await this.#checkIdempotency<CaseView>(
      ctx,
      "POST",
      path,
      idempotencyKey,
      requestRef,
      now,
    );
    if (replay.hit) return replay.result;

    if (caseRow.version !== input.version) {
      throw new RepositoryError("VERSION_CONFLICT", 409, "Case version mismatch.");
    }
    if (caseRow.status !== "SUBMITTED") {
      throw new RepositoryError(
        "INVALID_STATE",
        409,
        `Only SUBMITTED cases can be accepted, not ${caseRow.status}.`,
      );
    }

    const activeCorr = await this.#loadActiveCorrection(caseRow.tenant_id, caseRow.case_id);
    if (activeCorr?.state === "ESCALATED") {
      throw new RepositoryError(
        "CORRECTION_ESCALATED",
        409,
        "Escalated correction must be resolved by specialist before accepting.",
      );
    }

    const nextVersion = caseRow.version + 1;
    const cmdId = this.#id("cmd");
    const updatedRow: CaseRow = {
      ...caseRow,
      version: nextVersion,
      status: "ACCEPTED",
      last_command_id: cmdId,
      updated_at: now,
    };
    const resultView = await this.#buildCaseView(ctx, updatedRow);

    const results = await this.#db.batch([
      this.#db
        .prepare(
          `UPDATE cases
           SET version = ?1, status = 'ACCEPTED', last_command_id = ?2, updated_at = ?3
           WHERE tenant_id = ?4 AND case_id = ?5 AND version = ?6 AND status = 'SUBMITTED'`,
        )
        .bind(nextVersion, cmdId, now, caseRow.tenant_id, caseRow.case_id, caseRow.version),
      this.#db
        .prepare(
          `INSERT INTO outbox (
             tenant_id, event_id, case_id, version, kind, audience,
             state, attempt_count, next_attempt_at, payload_json
           ) VALUES (?1, ?2, ?3, ?4, 'CASE_ACCEPTED', 'APPLICANT', 'PENDING', 0, ?5, ?6)`,
        )
        .bind(
          caseRow.tenant_id,
          this.#id("out"),
          caseRow.case_id,
          nextVersion,
          (typeof now === "number" ? (now > 1e12 ? Math.floor(now / 1000) : Math.floor(now)) : Math.floor(Date.parse(String(now)) / 1000)),
          JSON.stringify({ caseId: caseRow.case_id, version: nextVersion }),
        ),
      this.#insertAuditStmt(ctx, caseRow.case_id, nextVersion, "CASE_ACCEPTED", now),
      this.#insertIdempotencyStmt(
        ctx,
        "POST",
        path,
        idempotencyKey,
        requestRef,
        caseRow.case_id,
        resultView,
        now,
      ),
    ]);

    if (results[0]?.meta.changes !== 1) {
      throw new RepositoryError("VERSION_CONFLICT", 409, "Concurrent modification detected.");
    }

    return resultView;
  }

  // ---------------------------------------------------------------------------
  // Background Cron & Outbox Recovery Helpers (for G07 / Worker scheduled())
  // ---------------------------------------------------------------------------

  async expireOverdueConfirmations(limit = 50): Promise<number> {
    const now = this.#now();
    const due = await this.#db
      .prepare(
        `SELECT tenant_id, case_id, confirmation_id, awaiting_version, previous_status
         FROM confirmations
         WHERE state = 'OPEN' AND expires_at <= ?1
         ORDER BY expires_at ASC
         LIMIT ?2`,
      )
      .bind(now, limit)
      .all<{
        tenant_id: string;
        case_id: string;
        confirmation_id: string;
        awaiting_version: number;
        previous_status: "DRAFT" | "NEEDS_INFO";
      }>();

    let expiredCount = 0;
    for (const item of due.results) {
      const cmdId = this.#id("cmd");
      const res = await this.#db.batch([
        this.#db
          .prepare(
            `UPDATE confirmations
             SET state = 'EXPIRED'
             WHERE tenant_id = ?1 AND case_id = ?2 AND confirmation_id = ?3
               AND state = 'OPEN' AND expires_at <= ?4`,
          )
          .bind(item.tenant_id, item.case_id, item.confirmation_id, now),
        this.#db
          .prepare(
            `UPDATE cases
             SET version = version + 1, status = ?1, last_command_id = ?2, updated_at = ?3
             WHERE tenant_id = ?4 AND case_id = ?5 AND version = ?6
               AND status = 'AWAITING_CONFIRMATION'`,
          )
          .bind(
            item.previous_status,
            cmdId,
            now,
            item.tenant_id,
            item.case_id,
            item.awaiting_version,
          ),
      ]);
      if (res[0]?.meta.changes === 1) expiredCount += 1;
    }
    return expiredCount;
  }

  async leaseDueOutboxEvents(
    leaseId: string,
    leaseTtlSeconds = 60,
    limit = 20,
  ): Promise<OutboxRecord[]> {
    const now = this.#now();
    const leaseUntil = now + leaseTtlSeconds;

    // Recover expired leases first
    await this.#db
      .prepare(
        `UPDATE outbox
         SET state = 'PENDING', lease_id = NULL, lease_until = NULL
         WHERE state IN ('LEASED','SENDING') AND lease_until <= ?1`,
      )
      .bind(now)
      .run();

    const due = await this.#db
      .prepare(
        `SELECT tenant_id, event_id FROM outbox
         WHERE state = 'PENDING' AND next_attempt_at <= ?1
         ORDER BY next_attempt_at ASC
         LIMIT ?2`,
      )
      .bind(now, limit)
      .all<{ tenant_id: string; event_id: string }>();

    const leased: OutboxRecord[] = [];
    for (const item of due.results) {
      const upd = await this.#db
        .prepare(
          `UPDATE outbox
           SET state = 'LEASED', lease_id = ?1, lease_until = ?2
           WHERE tenant_id = ?3 AND event_id = ?4 AND state = 'PENDING'`,
        )
        .bind(leaseId, leaseUntil, item.tenant_id, item.event_id)
        .run();
      if (upd.meta.changes === 1) {
        const row = await this.#db
          .prepare(
            `SELECT tenant_id, event_id, case_id, version, kind, audience, state,
                    attempt_count, next_attempt_at, lease_id, lease_until, payload_json
             FROM outbox
             WHERE tenant_id = ?1 AND event_id = ?2`,
          )
          .bind(item.tenant_id, item.event_id)
          .first<{
            tenant_id: string;
            event_id: string;
            case_id: string;
            version: number;
            kind: string;
            audience: string;
            state: OutboxRecord["state"];
            attempt_count: number;
            next_attempt_at: number;
            lease_id: string | null;
            lease_until: number | null;
            payload_json: string;
          }>();
        if (row) {
          leased.push({
            tenantId: row.tenant_id,
            eventId: row.event_id,
            caseId: row.case_id,
            version: row.version,
            kind: row.kind,
            audience: row.audience,
            state: row.state,
            attemptCount: row.attempt_count,
            nextAttemptAt: row.next_attempt_at,
            leaseId: row.lease_id,
            leaseUntil: row.lease_until,
            payload: JSON.parse(row.payload_json || "{}") as Record<string, unknown>,
          });
        }
      }
    }
    return leased;
  }

  async markOutboxQueued(tenantId: string, eventId: string, producerLeaseId: string): Promise<boolean> {
    const res = await this.#db
      .prepare(
        `UPDATE outbox
         SET state = 'QUEUED', lease_id = NULL, lease_until = NULL
         WHERE tenant_id = ?1 AND event_id = ?2 AND state = 'LEASED' AND lease_id = ?3`,
      )
      .bind(tenantId, eventId, producerLeaseId)
      .run();
    return res.meta.changes === 1;
  }

  async startOutboxSending(
    tenantId: string,
    eventId: string,
    senderLeaseId: string,
    leaseTtlSeconds = 60,
  ): Promise<boolean> {
    const now = this.#now();
    const res = await this.#db
      .prepare(
        `UPDATE outbox
         SET state = 'SENDING', lease_id = ?1, lease_until = ?2
         WHERE tenant_id = ?3 AND event_id = ?4 AND state IN ('LEASED','QUEUED')`,
      )
      .bind(senderLeaseId, now + leaseTtlSeconds, tenantId, eventId)
      .run();
    return res.meta.changes === 1;
  }

  async markOutboxSent(tenantId: string, eventId: string, senderLeaseId: string): Promise<boolean> {
    const res = await this.#db
      .prepare(
        `UPDATE outbox
         SET state = 'SENT', lease_id = NULL, lease_until = NULL
         WHERE tenant_id = ?1 AND event_id = ?2 AND state = 'SENDING' AND lease_id = ?3`,
      )
      .bind(tenantId, eventId, senderLeaseId)
      .run();
    return res.meta.changes === 1;
  }

  async failOutboxEvent(
    tenantId: string,
    eventId: string,
    senderLeaseId: string,
    errorMessage: string,
    maxAttempts = 5,
    backoffSeconds = 30,
  ): Promise<boolean> {
    const now = this.#now();
    const res = await this.#db
      .prepare(
        `UPDATE outbox
         SET attempt_count = attempt_count + 1,
             state = CASE WHEN attempt_count + 1 >= ?1 THEN 'DEAD' ELSE 'PENDING' END,
             next_attempt_at = ?2,
             lease_id = NULL,
             lease_until = NULL,
             last_error = ?3
         WHERE tenant_id = ?4 AND event_id = ?5 AND state = 'SENDING' AND lease_id = ?6`,
      )
      .bind(maxAttempts, now + backoffSeconds, errorMessage.slice(0, 500), tenantId, eventId, senderLeaseId)
      .run();
    return res.meta.changes === 1;
  }
}
