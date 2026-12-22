import type { D1Database } from "./d1-client.ts";
import type { SqlExecutor } from "../../../../apps/worker/src/jobs/sqlite-outbox.ts";
import type { DeliveryJournal } from "../../../../apps/worker/src/jobs/outbox-ports.ts";
import type { MediaType, UploadMetadataStore, UploadRecord, UploadState } from "../../files/ports.ts";

/** Adapts D1Database to G07's SqlOutboxStore SqlExecutor interface. */
export function d1SqlExecutor(db: D1Database): SqlExecutor {
  return {
    async run(sql, params) {
      const res = await db.prepare(sql).bind(...params).run();
      return Number(res.meta?.changes ?? 0);
    },
    async all<T>(sql: string, params: (string | number | null)[]) {
      const res = await db.prepare(sql).bind(...params).all<T>();
      return res.results ?? [];
    },
  };
}

/** D1-backed DeliveryJournal using migration 0003 outbox_delivery_journal + outbox columns. */
export class D1DeliveryJournal implements DeliveryJournal {
  readonly #db: D1Database;

  constructor(db: D1Database) {
    this.#db = db;
  }

  async record(entry: {
    tenantId: string;
    eventId: string;
    outcome: "SENT" | "FAILED" | "UNKNOWN" | "SUPPRESSED" | "DEAD" | "REPLAYED" | "RECONCILED";
    detail?: string;
    operatorId?: string;
    at: number;
  }): Promise<void> {
    await this.#db
      .prepare(
        `INSERT INTO outbox_delivery_journal (tenant_id, event_id, outcome, detail, operator_id, occurred_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
      )
      .bind(
        entry.tenantId,
        entry.eventId,
        entry.outcome,
        entry.detail ?? null,
        entry.operatorId ?? null,
        entry.at,
      )
      .run();

    await this.#db
      .prepare(
        `UPDATE outbox SET
           delivery_state = ?3,
           suppression_reason = CASE WHEN ?3 = 'SUPPRESSED' THEN ?4 ELSE suppression_reason END,
           dead_letter_reason = CASE WHEN ?3 = 'DEAD' THEN ?4 ELSE dead_letter_reason END,
           replay_operator = CASE WHEN ?3 = 'REPLAYED' THEN ?5 ELSE replay_operator END
         WHERE tenant_id = ?1 AND event_id = ?2`,
      )
      .bind(entry.tenantId, entry.eventId, entry.outcome, entry.detail ?? null, entry.operatorId ?? null)
      .run();
  }

  async lastOutcome(tenantId: string, eventId: string): Promise<string | null> {
    const row = await this.#db
      .prepare(
        "SELECT outcome FROM outbox_delivery_journal WHERE tenant_id = ?1 AND event_id = ?2 ORDER BY id DESC LIMIT 1",
      )
      .bind(tenantId, eventId)
      .first<{ outcome: string }>();
    return row?.outcome ?? null;
  }
}

/** D1-backed UploadMetadataStore for G07's upload & cleanup pipeline. */
export class D1UploadMetadataStore implements UploadMetadataStore {
  readonly #db: D1Database;

  constructor(db: D1Database) {
    this.#db = db;
  }

  async insertQuarantined(record: UploadRecord): Promise<void> {
    await this.#db
      .prepare(
        `INSERT INTO uploads (tenant_id, attachment_id, case_id, field_key, object_key, filename, media_type, size_bytes, state, sha256, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'QUARANTINED', ?9, ?10)`,
      )
      .bind(
        record.tenantId,
        record.attachmentId,
        record.caseId,
        record.fieldKey,
        record.objectKey,
        record.filename,
        record.mediaType,
        record.sizeBytes,
        record.sha256Hex,
        record.createdAt,
      )
      .run();
  }

  async getUpload(tenantId: string, attachmentId: string): Promise<UploadRecord | null> {
    const row = await this.#db
      .prepare(
        `SELECT tenant_id, case_id, attachment_id, field_key, object_key, filename, media_type, size_bytes, state, sha256, created_at
         FROM uploads WHERE tenant_id = ?1 AND attachment_id = ?2`,
      )
      .bind(tenantId, attachmentId)
      .first<{
        tenant_id: string;
        case_id: string;
        attachment_id: string;
        field_key: string;
        object_key: string;
        filename: string;
        media_type: MediaType;
        size_bytes: number;
        state: UploadState;
        sha256: string | null;
        created_at: number;
      }>();
    if (!row) return null;
    return {
      tenantId: row.tenant_id,
      caseId: row.case_id,
      attachmentId: row.attachment_id,
      fieldKey: row.field_key,
      objectKey: row.object_key,
      filename: row.filename,
      mediaType: row.media_type,
      sizeBytes: row.size_bytes,
      state: row.state,
      createdAt: row.created_at,
      sha256Hex: row.sha256 ?? "",
    };
  }

  async transition(tenantId: string, attachmentId: string, from: UploadState[], to: UploadState): Promise<boolean> {
    if (from.length === 0) return false;
    const placeholders = from.map((_, i) => `?${i + 4}`).join(",");
    const res = await this.#db
      .prepare(
        `UPDATE uploads SET state = ?3 WHERE tenant_id = ?1 AND attachment_id = ?2 AND state IN (${placeholders})`,
      )
      .bind(tenantId, attachmentId, to, ...from)
      .run();
    return Number(res.meta?.changes ?? 0) === 1;
  }

  async bindIfReady(input: {
    tenantId: string;
    caseId: string;
    fieldKey: string;
    attachmentId: string;
    expectedVersion: number;
  }): Promise<{ version: number } | null> {
    const up = await this.#db
      .prepare(
        `SELECT state FROM uploads WHERE tenant_id = ?1 AND attachment_id = ?2 AND case_id = ?3 AND field_key = ?4`,
      )
      .bind(input.tenantId, input.attachmentId, input.caseId, input.fieldKey)
      .first<{ state: string }>();
    if (!up || up.state !== "READY") return null;

    const nextVer = input.expectedVersion + 1;
    const now = Math.floor(Date.now() / 1000);
    const results = await this.#db.batch([
      this.#db
        .prepare(
          `UPDATE cases SET version = ?4, updated_at = ?5
           WHERE tenant_id = ?1 AND case_id = ?2 AND version = ?3 AND status IN ('DRAFT','NEEDS_INFO')`,
        )
        .bind(input.tenantId, input.caseId, input.expectedVersion, nextVer, now),
      this.#db
        .prepare(
          `INSERT INTO case_files (tenant_id, case_id, field_key, attachment_id, bound_version)
           VALUES (?1, ?2, ?3, ?4, ?5)
           ON CONFLICT(tenant_id, case_id, field_key) DO UPDATE SET
             attachment_id = excluded.attachment_id,
             bound_version = excluded.bound_version`,
        )
        .bind(input.tenantId, input.caseId, input.fieldKey, input.attachmentId, nextVer),
    ]);
    if (Number(results[0]?.meta?.changes ?? 0) !== 1) return null;
    return { version: nextVer };
  }

  async getBinding(tenantId: string, caseId: string, fieldKey: string): Promise<string | null> {
    const row = await this.#db
      .prepare("SELECT attachment_id FROM case_files WHERE tenant_id = ?1 AND case_id = ?2 AND field_key = ?3")
      .bind(tenantId, caseId, fieldKey)
      .first<{ attachment_id: string }>();
    return row?.attachment_id ?? null;
  }

  async isReferenced(tenantId: string, attachmentId: string): Promise<boolean> {
    const cf = await this.#db
      .prepare("SELECT 1 AS ok FROM case_files WHERE tenant_id = ?1 AND attachment_id = ?2 LIMIT 1")
      .bind(tenantId, attachmentId)
      .first<{ ok: number }>();
    if (cf) return true;
    const sf = await this.#db
      .prepare("SELECT 1 AS ok FROM submission_files WHERE tenant_id = ?1 AND attachment_id = ?2 LIMIT 1")
      .bind(tenantId, attachmentId)
      .first<{ ok: number }>();
    return Boolean(sf);
  }

  async listByStates(states: UploadState[], createdBefore: number, limit: number): Promise<UploadRecord[]> {
    if (states.length === 0) return [];
    const placeholders = states.map((_, i) => `?${i + 3}`).join(",");
    const res = await this.#db
      .prepare(
        `SELECT tenant_id, case_id, attachment_id, field_key, object_key, filename, media_type, size_bytes, state, sha256, created_at
         FROM uploads WHERE created_at <= ?1 AND state IN (${placeholders}) ORDER BY created_at LIMIT ?2`,
      )
      .bind(createdBefore, limit, ...states)
      .all<{
        tenant_id: string;
        case_id: string;
        attachment_id: string;
        field_key: string;
        object_key: string;
        filename: string;
        media_type: MediaType;
        size_bytes: number;
        state: UploadState;
        sha256: string | null;
        created_at: number;
      }>();
    return (res.results ?? []).map((row) => ({
      tenantId: row.tenant_id,
      caseId: row.case_id,
      attachmentId: row.attachment_id,
      fieldKey: row.field_key,
      objectKey: row.object_key,
      filename: row.filename,
      mediaType: row.media_type,
      sizeBytes: row.size_bytes,
      state: row.state,
      createdAt: row.created_at,
      sha256Hex: row.sha256 ?? "",
    }));
  }

  async deletePurged(tenantId: string, attachmentId: string): Promise<boolean> {
    if (await this.isReferenced(tenantId, attachmentId)) return false;
    const res = await this.#db
      .prepare("DELETE FROM uploads WHERE tenant_id = ?1 AND attachment_id = ?2 AND state = 'PURGE_PENDING'")
      .bind(tenantId, attachmentId)
      .run();
    return Number(res.meta?.changes ?? 0) === 1;
  }

  async knownObjectKeys(): Promise<Set<string>> {
    const res = await this.#db.prepare("SELECT object_key FROM uploads").all<{ object_key: string }>();
    return new Set((res.results ?? []).map((r) => r.object_key));
  }
}
