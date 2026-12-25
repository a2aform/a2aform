/**
 * Idempotent batched JSONL catalog importer (quarantine -> validate -> audited projection).
 * Strictly enforces EX-01:
 * - Raw imports land ONLY in catalog_candidates (quarantine zone).
 * - Raw actions, submission claims, and review_status in source files are NEVER trusted.
 * - Repeated imports are idempotent (total count unchanged).
 * - Bad lines are isolated in catalog_import_errors with explicit reasons.
 * - Supports checkpoint resume, incremental update, and batch rollback.
 * - NEVER overwrites user local forks (form_template_forks).
 */
import {
  CATALOG_ENTRY_KINDS,
  type CatalogAllowedAction,
  type CatalogEntryKind,
  type FormDefinitionSpec,
  type LocalizedText,
  type TemplateLicense,
} from "../../../contracts/src/catalog.ts";
import type { D1Database, D1PreparedStatement } from "./d1-client.ts";
import {
  extractOriginHost,
  extractSearchTerms,
  isSafePublicUrl,
  normalizeCategory,
  normalizeCodeToken,
  normalizeCountry,
  normalizeLang,
  normalizeText,
} from "./catalog-normalization.ts";
import { canonicalJson, sha256Hex } from "./snapshot.ts";
import { RepositoryError } from "./types.ts";

const VALID_KINDS = new Set<string>(CATALOG_ENTRY_KINDS);
const YEAR_FLAG_RE = /^year:(\d{4})$/;
const TOPIC_FLAG_RE = /^topic:([a-z0-9._-]{1,80})$/i;
const TITLE_YEAR_RE = /\b(19\d{2}|20\d{2})\b/;

export interface D1CatalogImporterOptions {
  now?: () => number;
  idGenerator?: (prefix: string) => string;
}

export interface ImportJsonlOptions {
  sourceOrigin: string;
  sourceRevision: string;
  batchSize?: number;
  importBatchId?: string;
  resumeFromLine?: number;
  stopAfterLine?: number;
  metadata?: Record<string, unknown>;
}

export interface ImportBatchSummary {
  importBatchId: string;
  sourceOrigin: string;
  sourceRevision: string;
  checksum: string;
  status: "RUNNING" | "COMPLETED" | "FAILED" | "ROLLED_BACK";
  totalLines: number;
  insertedCount: number;
  updatedCount: number;
  skippedCount: number;
  errorCount: number;
  lastProcessedLine: number;
  startedAt: number;
  finishedAt: number | null;
  rolledBackAt: number | null;
}

export interface ImportErrorRecord {
  errorId: string;
  importBatchId: string;
  lineNumber: number;
  externalId: string | null;
  errorCode: string;
  reason: string;
  rawSnippet: string | null;
  createdAt: number;
}

export interface QuarantinedCandidate {
  candidateId: string;
  importBatchId: string;
  sourceOrigin: string;
  externalId: string;
  sourceRevision: string;
  country: string;
  countryZh: string | null;
  countryEn: string | null;
  title: string;
  code: string | null;
  codeNorm: string | null;
  category: string;
  kind: CatalogEntryKind;
  lang: string;
  applicableYear: number | null;
  publisher: string | null;
  url: string;
  quarantineStatus: "QUARANTINED" | "APPROVED_FOR_PROJECTION" | "REJECTED" | "ROLLED_BACK";
  rawReviewStatus: string | null;
  checksum: string;
  importedAt: number;
  updatedAt: number;
}

export interface PromoteCandidateOptions {
  reviewerId: string;
  license: TemplateLicense;
  reviewStatus: "verified" | "historical";
  version?: string;
  localizedTitles?: LocalizedText;
  aliases?: string[];
  definition?: FormDefinitionSpec;
  topicKey?: string;
  applicableYear?: number;
  bumpRelease?: boolean;
}

export interface PromotedResourceSummary {
  resourceId: string;
  slug: string;
  version: string;
  reviewStatus: "verified" | "historical";
  allowedActions: CatalogAllowedAction[];
}

interface ParsedCandidateRow {
  lineNumber: number;
  externalId: string;
  sourceOrigin: string;
  dedupeKey: string;
  country: string;
  countryZh: string | null;
  countryEn: string | null;
  title: string;
  titleNorm: string;
  code: string | null;
  codeNorm: string | null;
  category: string;
  kind: CatalogEntryKind;
  lang: string;
  applicableYear: number | null;
  publisher: string | null;
  url: string;
  checkedRaw: string | null;
  flags: string[];
  keywords: string[];
  rawActions: unknown[];
  rawSubmission: Record<string, unknown>;
  rawReviewStatus: string | null;
  normalizedPayload: Record<string, unknown>;
  checksum: string;
}

interface ParsedErrorRow {
  lineNumber: number;
  externalId: string | null;
  errorCode: string;
  reason: string;
  rawSnippet: string;
}

function defaultId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
}

function parseApplicableYear(raw: Record<string, unknown>, flags: string[], title: string): number | null {
  if (typeof raw.applicable_year === "number" && Number.isInteger(raw.applicable_year)) {
    if (raw.applicable_year >= 1900 && raw.applicable_year <= 2100) {
      return raw.applicable_year;
    }
  }
  for (const flag of flags) {
    const m = YEAR_FLAG_RE.exec(flag.trim());
    if (m) {
      const y = Number.parseInt(m[1]!, 10);
      if (y >= 1900 && y <= 2100) return y;
    }
  }
  const titleMatch = TITLE_YEAR_RE.exec(title);
  if (titleMatch) {
    const y = Number.parseInt(titleMatch[1]!, 10);
    if (y >= 1900 && y <= 2100) return y;
  }
  return null;
}

function extractTopicKey(flags: string[], codeNorm: string | null, country: string): string | null {
  for (const flag of flags) {
    const m = TOPIC_FLAG_RE.exec(flag.trim());
    if (m) return m[1]!.toLowerCase();
  }
  if (codeNorm) {
    return `${country.toLowerCase()}-${codeNorm}`;
  }
  return null;
}

function parseCheckedEpoch(checkedRaw: string | null): number | null {
  if (!checkedRaw) return null;
  const ms = Date.parse(checkedRaw);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

export function deriveVerifiedAllowedActions(
  license: TemplateLicense,
  kind: CatalogEntryKind,
  hasSourceUrl: boolean,
): CatalogAllowedAction[] {
  const actions: CatalogAllowedAction[] = [];
  if (hasSourceUrl && license.indexAllowed) {
    actions.push("view_source");
  }
  if (license.redistributeOriginalAllowed || license.templateReuseAllowed) {
    actions.push("download_blank");
  }
  if (license.templateReuseAllowed && license.derivativeAllowed) {
    actions.push("clone_local");
  }
  if (
    kind === "simulation" ||
    kind === "template" ||
    license.reusePolicy === "practice_only" ||
    license.reusePolicy === "blank_redistributable"
  ) {
    actions.push("simulate");
  }
  if (license.indexAllowed) {
    actions.push("ai_assist");
  }
  // Never derive official_intake from public catalog projection; officialIntakeAuthorized is always false.
  return actions;
}

function makeSlug(resourceId: string): string {
  const cleaned = resourceId
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96);
  return cleaned || `res-${Date.now()}`;
}

export class D1CatalogImporter {
  readonly db: D1Database;
  readonly #now: () => number;
  readonly #id: (prefix: string) => string;

  constructor(db: D1Database, options: D1CatalogImporterOptions = {}) {
    this.db = db;
    this.#now = options.now ?? (() => Math.floor(Date.now() / 1000));
    this.#id = options.idGenerator ?? defaultId;
  }

  /**
   * Imports raw JSONL lines strictly into the catalog_candidates quarantine zone.
   * Never creates public catalog_resources rows or downloadable official forms directly.
   */
  async importJsonl(
    input: string | Iterable<string>,
    options: ImportJsonlOptions,
  ): Promise<ImportBatchSummary> {
    const sourceOrigin = options.sourceOrigin.trim();
    const sourceRevision = options.sourceRevision.trim();
    if (!sourceOrigin) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "sourceOrigin is required.");
    }
    if (!sourceRevision) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "sourceRevision is required.");
    }

    const batchSize = Math.min(Math.max(options.batchSize ?? 200, 1), 500);
    const resumeFromLine = Math.max(options.resumeFromLine ?? 0, 0);
    const stopAfterLine = options.stopAfterLine;
    const now = this.#now();

    const lines = typeof input === "string" ? input.split(/\r?\n/) : Array.from(input);
    const nonEmptyCount = lines.filter((l) => l.trim().length > 0).length;
    if (nonEmptyCount === 0) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "JSONL input cannot be empty.");
    }

    const inputChecksum = await sha256Hex(
      `${sourceOrigin}:${sourceRevision}:${lines.length}:${lines[0] ?? ""}:${lines[lines.length - 1] ?? ""}`,
    );

    let importBatchId = options.importBatchId;
    let insertedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    let errorCount = 0;
    let totalLines = 0;
    let lastProcessedLine = resumeFromLine;

    if (importBatchId) {
      const existing = await this.db
        .prepare("SELECT * FROM catalog_import_batches WHERE import_batch_id = ?")
        .bind(importBatchId)
        .first<Record<string, unknown>>();
      if (existing) {
        if (existing.status === "ROLLED_BACK") {
          throw new RepositoryError("INVALID_STATE", 409, "Cannot resume a rolled-back import batch.");
        }
        insertedCount = Number(existing.inserted_count ?? 0);
        updatedCount = Number(existing.updated_count ?? 0);
        skippedCount = Number(existing.skipped_count ?? 0);
        errorCount = Number(existing.error_count ?? 0);
        totalLines = Number(existing.total_lines ?? 0);
        lastProcessedLine = Math.max(resumeFromLine, Number(existing.last_processed_line ?? 0));
      } else {
        await this.db
          .prepare(
            `INSERT INTO catalog_import_batches
              (import_batch_id, source_origin, source_revision, checksum, status,
               total_lines, inserted_count, updated_count, skipped_count, error_count,
               last_processed_line, started_at, metadata_json)
             VALUES (?, ?, ?, ?, 'RUNNING', 0, 0, 0, 0, 0, 0, ?, ?)`,
          )
          .bind(
            importBatchId,
            sourceOrigin,
            sourceRevision,
            inputChecksum,
            now,
            JSON.stringify(options.metadata ?? {}),
          )
          .run();
      }
    } else {
      importBatchId = this.#id("imp");
      await this.db
        .prepare(
          `INSERT INTO catalog_import_batches
            (import_batch_id, source_origin, source_revision, checksum, status,
             total_lines, inserted_count, updated_count, skipped_count, error_count,
             last_processed_line, started_at, metadata_json)
           VALUES (?, ?, ?, ?, 'RUNNING', 0, 0, 0, 0, 0, 0, ?, ?)`,
        )
        .bind(
          importBatchId,
          sourceOrigin,
          sourceRevision,
          inputChecksum,
          now,
          JSON.stringify(options.metadata ?? {}),
        )
        .run();
    }

    let pendingValid: ParsedCandidateRow[] = [];
    let pendingErrors: ParsedErrorRow[] = [];
    let stoppedEarly = false;

    const flushChunk = async () => {
      if (pendingValid.length === 0 && pendingErrors.length === 0) return;

      // Deduplicate repeated externalIds inside the same chunk (last-wins or first-wins; keep first, skip dup)
      const uniqueChunk = new Map<string, ParsedCandidateRow>();
      for (const row of pendingValid) {
        const key = `${row.sourceOrigin}\0${row.externalId}`;
        if (uniqueChunk.has(key)) {
          skippedCount += 1;
        } else {
          uniqueChunk.set(key, row);
        }
      }

      const chunkRows = Array.from(uniqueChunk.values());

      // Group lookup by source_origin to check existing candidate checksums
      const existingMap = new Map<string, { checksum: string; quarantineStatus: string }>();
      const byOrigin = new Map<string, string[]>();
      for (const row of chunkRows) {
        const list = byOrigin.get(row.sourceOrigin);
        if (list) list.push(row.externalId);
        else byOrigin.set(row.sourceOrigin, [row.externalId]);
      }

      for (const [origin, extIds] of byOrigin.entries()) {
        // Query in sub-chunks of 90 to stay well below SQLite variable limits
        for (let i = 0; i < extIds.length; i += 90) {
          const slice = extIds.slice(i, i + 90);
          const placeholders = slice.map(() => "?").join(",");
          const existingRes = await this.db
            .prepare(
              `SELECT external_id, checksum, quarantine_status
               FROM catalog_candidates
               WHERE source_origin = ? AND external_id IN (${placeholders})`,
            )
            .bind(origin, ...slice)
            .all<{ external_id: string; checksum: string; quarantine_status: string }>();
          for (const ex of existingRes.results) {
            existingMap.set(`${origin}\0${ex.external_id}`, {
              checksum: ex.checksum,
              quarantineStatus: ex.quarantine_status,
            });
          }
        }
      }

      const stmts: D1PreparedStatement[] = [];
      const ts = this.#now();

      for (const row of chunkRows) {
        const key = `${row.sourceOrigin}\0${row.externalId}`;
        const existing = existingMap.get(key);
        if (existing) {
          if (existing.checksum === row.checksum && existing.quarantineStatus !== "ROLLED_BACK") {
            skippedCount += 1;
            continue;
          }
          updatedCount += 1;
          stmts.push(
            this.db
              .prepare(
                `UPDATE catalog_candidates
                 SET import_batch_id = ?, source_revision = ?, dedupe_key = ?,
                     country = ?, country_zh = ?, country_en = ?, title = ?, title_norm = ?,
                     code = ?, code_norm = ?, category = ?, kind = ?, lang = ?,
                     applicable_year = ?, publisher = ?, url = ?, checked_raw = ?,
                     flags_json = ?, keywords_json = ?, raw_actions_json = ?,
                     raw_submission_json = ?, raw_review_status = ?,
                     quarantine_status = 'QUARANTINED', normalized_payload_json = ?,
                     checksum = ?, updated_at = ?
                 WHERE source_origin = ? AND external_id = ?`,
              )
              .bind(
                importBatchId,
                sourceRevision,
                row.dedupeKey,
                row.country,
                row.countryZh,
                row.countryEn,
                row.title,
                row.titleNorm,
                row.code,
                row.codeNorm,
                row.category,
                row.kind,
                row.lang,
                row.applicableYear,
                row.publisher,
                row.url,
                row.checkedRaw,
                JSON.stringify(row.flags),
                JSON.stringify(row.keywords),
                JSON.stringify(row.rawActions),
                JSON.stringify(row.rawSubmission),
                row.rawReviewStatus,
                JSON.stringify(row.normalizedPayload),
                row.checksum,
                ts,
                row.sourceOrigin,
                row.externalId,
              ),
          );
        } else {
          insertedCount += 1;
          stmts.push(
            this.db
              .prepare(
                `INSERT INTO catalog_candidates
                  (candidate_id, import_batch_id, source_origin, external_id, source_revision,
                   dedupe_key, country, country_zh, country_en, title, title_norm,
                   code, code_norm, category, kind, lang, applicable_year, publisher,
                   url, checked_raw, flags_json, keywords_json, raw_actions_json,
                   raw_submission_json, raw_review_status, quarantine_status,
                   normalized_payload_json, checksum, imported_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUARANTINED', ?, ?, ?, ?)`,
              )
              .bind(
                this.#id("cand"),
                importBatchId,
                row.sourceOrigin,
                row.externalId,
                sourceRevision,
                row.dedupeKey,
                row.country,
                row.countryZh,
                row.countryEn,
                row.title,
                row.titleNorm,
                row.code,
                row.codeNorm,
                row.category,
                row.kind,
                row.lang,
                row.applicableYear,
                row.publisher,
                row.url,
                row.checkedRaw,
                JSON.stringify(row.flags),
                JSON.stringify(row.keywords),
                JSON.stringify(row.rawActions),
                JSON.stringify(row.rawSubmission),
                row.rawReviewStatus,
                JSON.stringify(row.normalizedPayload),
                row.checksum,
                ts,
                ts,
              ),
          );
        }
      }

      for (const errRow of pendingErrors) {
        errorCount += 1;
        stmts.push(
          this.db
            .prepare(
              `INSERT INTO catalog_import_errors
                (error_id, import_batch_id, line_number, external_id, error_code, reason, raw_snippet, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(
              this.#id("iperr"),
              importBatchId,
              errRow.lineNumber,
              errRow.externalId,
              errRow.errorCode,
              errRow.reason,
              errRow.rawSnippet,
              ts,
            ),
        );
      }

      stmts.push(
        this.db
          .prepare(
            `UPDATE catalog_import_batches
             SET total_lines = ?, inserted_count = ?, updated_count = ?,
                 skipped_count = ?, error_count = ?, last_processed_line = ?
             WHERE import_batch_id = ?`,
          )
          .bind(
            totalLines,
            insertedCount,
            updatedCount,
            skippedCount,
            errorCount,
            lastProcessedLine,
            importBatchId,
          ),
      );

      await this.db.batch(stmts);
      pendingValid = [];
      pendingErrors = [];
    };

    for (let idx = 0; idx < lines.length; idx += 1) {
      const lineNumber = idx + 1;
      const rawLine = lines[idx]!;
      if (!rawLine.trim()) continue;
      if (lineNumber <= lastProcessedLine) continue;

      if (stopAfterLine !== undefined && lineNumber > stopAfterLine) {
        stoppedEarly = true;
        break;
      }

      totalLines += 1;
      lastProcessedLine = lineNumber;

      const parsed = await this.#validateLine(rawLine, lineNumber, sourceOrigin);
      if (parsed.ok) {
        pendingValid.push(parsed.row);
      } else {
        pendingErrors.push(parsed.error);
      }

      if (pendingValid.length + pendingErrors.length >= batchSize) {
        await flushChunk();
      }
    }

    await flushChunk();

    const finalStatus = stoppedEarly ? "RUNNING" : "COMPLETED";
    const finishedAt = stoppedEarly ? null : this.#now();

    await this.db
      .prepare(
        `UPDATE catalog_import_batches
         SET status = ?, total_lines = ?, inserted_count = ?, updated_count = ?,
             skipped_count = ?, error_count = ?, last_processed_line = ?, finished_at = ?
         WHERE import_batch_id = ?`,
      )
      .bind(
        finalStatus,
        totalLines,
        insertedCount,
        updatedCount,
        skippedCount,
        errorCount,
        lastProcessedLine,
        finishedAt,
        importBatchId,
      )
      .run();

    return {
      importBatchId,
      sourceOrigin,
      sourceRevision,
      checksum: inputChecksum,
      status: finalStatus,
      totalLines,
      insertedCount,
      updatedCount,
      skippedCount,
      errorCount,
      lastProcessedLine,
      startedAt: now,
      finishedAt,
      rolledBackAt: null,
    };
  }

  async #validateLine(
    rawLine: string,
    lineNumber: number,
    fallbackSourceOrigin: string,
  ): Promise<{ ok: true; row: ParsedCandidateRow } | { ok: false; error: ParsedErrorRow }> {
    const snippet = rawLine.slice(0, 240);
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      return {
        ok: false,
        error: {
          lineNumber,
          externalId: null,
          errorCode: "MALFORMED_JSON",
          reason: "Line is not valid JSON.",
          rawSnippet: snippet,
        },
      };
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        ok: false,
        error: {
          lineNumber,
          externalId: null,
          errorCode: "INVALID_RECORD_TYPE",
          reason: "JSONL record must be a JSON object.",
          rawSnippet: snippet,
        },
      };
    }

    const rec = parsed as Record<string, unknown>;
    const externalId = typeof rec.id === "string" ? rec.id.trim() : "";
    if (!externalId || externalId.length > 128) {
      return {
        ok: false,
        error: {
          lineNumber,
          externalId: externalId || null,
          errorCode: "INVALID_ID",
          reason: "Field 'id' is required and must be 1..128 characters.",
          rawSnippet: snippet,
        },
      };
    }

    const rawCountry = typeof rec.country === "string" ? rec.country.trim() : "";
    if (!rawCountry) {
      return {
        ok: false,
        error: {
          lineNumber,
          externalId,
          errorCode: "MISSING_COUNTRY",
          reason: "Field 'country' is required.",
          rawSnippet: snippet,
        },
      };
    }

    const rawTitle = typeof rec.title === "string" ? rec.title.trim() : "";
    if (!rawTitle || rawTitle.length > 1000) {
      return {
        ok: false,
        error: {
          lineNumber,
          externalId,
          errorCode: "INVALID_TITLE",
          reason: "Field 'title' is required and must be 1..1000 characters.",
          rawSnippet: snippet,
        },
      };
    }

    const rawCategory = typeof rec.category === "string" ? rec.category.trim() : "";
    if (!rawCategory) {
      return {
        ok: false,
        error: {
          lineNumber,
          externalId,
          errorCode: "MISSING_CATEGORY",
          reason: "Field 'category' is required.",
          rawSnippet: snippet,
        },
      };
    }

    const rawKind = typeof rec.kind === "string" ? rec.kind.trim() : "";
    if (!VALID_KINDS.has(rawKind)) {
      return {
        ok: false,
        error: {
          lineNumber,
          externalId,
          errorCode: "INVALID_KIND",
          reason: `Unsupported kind '${rawKind}'.`,
          rawSnippet: snippet,
        },
      };
    }

    const rawUrl = typeof rec.url === "string" ? rec.url.trim() : "";
    if (!isSafePublicUrl(rawUrl)) {
      return {
        ok: false,
        error: {
          lineNumber,
          externalId,
          errorCode: "UNSAFE_OR_INVALID_URL",
          reason: "Field 'url' must be a valid public http(s) URL without private/loopback hosts.",
          rawSnippet: snippet,
        },
      };
    }

    const country = normalizeCountry(rawCountry);
    const countryZh = typeof rec.country_zh === "string" && rec.country_zh.trim() ? rec.country_zh.trim().slice(0, 64) : null;
    const countryEn = typeof rec.country_en === "string" && rec.country_en.trim() ? rec.country_en.trim().slice(0, 64) : null;
    const code = typeof rec.code === "string" && rec.code.trim() ? rec.code.trim().slice(0, 64) : null;
    const codeNorm = code ? normalizeCodeToken(code) : null;
    const category = normalizeCategory(rawCategory);
    const kind = rawKind as CatalogEntryKind;
    const lang = normalizeLang(typeof rec.lang === "string" ? rec.lang : undefined);
    const publisher = typeof rec.publisher === "string" && rec.publisher.trim() ? rec.publisher.trim().slice(0, 300) : null;
    const sourceOrigin =
      typeof rec.source === "string" && rec.source.trim()
        ? rec.source.trim().toLowerCase().slice(0, 128)
        : extractOriginHost(rawUrl) || fallbackSourceOrigin;
    const checkedRaw = typeof rec.checked === "string" && rec.checked.trim() ? rec.checked.trim().slice(0, 64) : null;
    const flags = Array.isArray(rec.flags)
      ? rec.flags.filter((f): f is string => typeof f === "string" && f.trim().length > 0).map((f) => f.trim())
      : [];
    const keywords = Array.isArray(rec.keywords)
      ? rec.keywords.filter((k): k is string => typeof k === "string" && k.trim().length > 0).map((k) => k.trim())
      : [];
    const rawActions = Array.isArray(rec.actions) ? rec.actions : [];
    const rawSubmission =
      rec.submission && typeof rec.submission === "object" && !Array.isArray(rec.submission)
        ? (rec.submission as Record<string, unknown>)
        : {};
    const rawReviewStatus = typeof rec.review_status === "string" ? rec.review_status.trim().slice(0, 64) : null;

    const titleNorm = normalizeText(rawTitle);
    const applicableYear = parseApplicableYear(rec, flags, rawTitle);
    const dedupeKey = `${sourceOrigin}:${externalId}`;

    const normalizedPayload = {
      id: externalId,
      country,
      countryZh,
      countryEn,
      title: rawTitle,
      code,
      codeNorm,
      category,
      kind,
      lang,
      applicableYear,
      publisher,
      url: rawUrl,
      source: sourceOrigin,
      checked: checkedRaw,
      flags,
      keywords,
    };
    const checksum = await sha256Hex(canonicalJson(normalizedPayload));

    return {
      ok: true,
      row: {
        lineNumber,
        externalId,
        sourceOrigin,
        dedupeKey,
        country,
        countryZh,
        countryEn,
        title: rawTitle,
        titleNorm,
        code,
        codeNorm,
        category,
        kind,
        lang,
        applicableYear,
        publisher,
        url: rawUrl,
        checkedRaw,
        flags,
        keywords,
        rawActions,
        rawSubmission,
        rawReviewStatus,
        normalizedPayload,
        checksum,
      },
    };
  }

  async getImportBatch(importBatchId: string): Promise<ImportBatchSummary | null> {
    const row = await this.db
      .prepare("SELECT * FROM catalog_import_batches WHERE import_batch_id = ?")
      .bind(importBatchId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      importBatchId: String(row.import_batch_id),
      sourceOrigin: String(row.source_origin),
      sourceRevision: String(row.source_revision),
      checksum: String(row.checksum),
      status: row.status as ImportBatchSummary["status"],
      totalLines: Number(row.total_lines),
      insertedCount: Number(row.inserted_count),
      updatedCount: Number(row.updated_count),
      skippedCount: Number(row.skipped_count),
      errorCount: Number(row.error_count),
      lastProcessedLine: Number(row.last_processed_line),
      startedAt: Number(row.started_at),
      finishedAt: row.finished_at === null ? null : Number(row.finished_at),
      rolledBackAt: row.rolled_back_at === null ? null : Number(row.rolled_back_at),
    };
  }

  async listImportErrors(importBatchId: string, limit = 100): Promise<ImportErrorRecord[]> {
    const bounded = Math.min(Math.max(limit, 1), 500);
    const res = await this.db
      .prepare(
        `SELECT error_id, import_batch_id, line_number, external_id, error_code, reason, raw_snippet, created_at
         FROM catalog_import_errors
         WHERE import_batch_id = ?
         ORDER BY line_number ASC
         LIMIT ?`,
      )
      .bind(importBatchId, bounded)
      .all<Record<string, unknown>>();

    return res.results.map((r) => ({
      errorId: String(r.error_id),
      importBatchId: String(r.import_batch_id),
      lineNumber: Number(r.line_number),
      externalId: r.external_id === null ? null : String(r.external_id),
      errorCode: String(r.error_code),
      reason: String(r.reason),
      rawSnippet: r.raw_snippet === null ? null : String(r.raw_snippet),
      createdAt: Number(r.created_at),
    }));
  }

  async listQuarantinedCandidates(options: {
    importBatchId?: string;
    status?: QuarantinedCandidate["quarantineStatus"];
    limit?: number;
  } = {}): Promise<QuarantinedCandidate[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (options.importBatchId) {
      clauses.push("import_batch_id = ?");
      params.push(options.importBatchId);
    }
    if (options.status) {
      clauses.push("quarantine_status = ?");
      params.push(options.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
    params.push(limit);

    const res = await this.db
      .prepare(
        `SELECT candidate_id, import_batch_id, source_origin, external_id, source_revision,
                country, country_zh, country_en, title, code, code_norm, category, kind, lang,
                applicable_year, publisher, url, quarantine_status, raw_review_status,
                checksum, imported_at, updated_at
         FROM catalog_candidates
         ${where}
         ORDER BY imported_at DESC, candidate_id ASC
         LIMIT ?`,
      )
      .bind(...params)
      .all<Record<string, unknown>>();

    return res.results.map((r) => ({
      candidateId: String(r.candidate_id),
      importBatchId: String(r.import_batch_id),
      sourceOrigin: String(r.source_origin),
      externalId: String(r.external_id),
      sourceRevision: String(r.source_revision),
      country: String(r.country),
      countryZh: r.country_zh === null ? null : String(r.country_zh),
      countryEn: r.country_en === null ? null : String(r.country_en),
      title: String(r.title),
      code: r.code === null ? null : String(r.code),
      codeNorm: r.code_norm === null ? null : String(r.code_norm),
      category: String(r.category),
      kind: r.kind as CatalogEntryKind,
      lang: String(r.lang),
      applicableYear: r.applicable_year === null ? null : Number(r.applicable_year),
      publisher: r.publisher === null ? null : String(r.publisher),
      url: String(r.url),
      quarantineStatus: r.quarantine_status as QuarantinedCandidate["quarantineStatus"],
      rawReviewStatus: r.raw_review_status === null ? null : String(r.raw_review_status),
      checksum: String(r.checksum),
      importedAt: Number(r.imported_at),
      updatedAt: Number(r.updated_at),
    }));
  }

  /**
   * Rolls back an unpromoted import batch without affecting already-published resources
   * or user local forks.
   */
  async rollbackImportBatch(importBatchId: string): Promise<{ rolledBackCandidates: number }> {
    const existing = await this.getImportBatch(importBatchId);
    if (!existing) {
      throw new RepositoryError("NOT_FOUND", 404, "Import batch not found.");
    }
    if (existing.status === "ROLLED_BACK") {
      return { rolledBackCandidates: 0 };
    }
    const now = this.#now();
    const results = await this.db.batch([
      this.db
        .prepare(
          `UPDATE catalog_candidates
           SET quarantine_status = 'ROLLED_BACK', updated_at = ?
           WHERE import_batch_id = ? AND quarantine_status = 'QUARANTINED'`,
        )
        .bind(now, importBatchId),
      this.db
        .prepare(
          `UPDATE catalog_import_batches
           SET status = 'ROLLED_BACK', rolled_back_at = ?
           WHERE import_batch_id = ?`,
        )
        .bind(now, importBatchId),
    ]);
    return { rolledBackCandidates: Number(results[0]?.meta.changes ?? 0) };
  }

  /**
   * Explicitly projects a reviewed quarantine candidate into the public catalog projection.
   * Requires verified license & reviewer identity; enforces officialIntakeAuthorized = false.
   * Never mutates form_template_forks.
   */
  async promoteCandidateToCatalog(
    candidateId: string,
    options: PromoteCandidateOptions,
  ): Promise<PromotedResourceSummary> {
    if (!options.reviewerId || !options.reviewerId.trim()) {
      throw new RepositoryError("UNAUTHORIZED", 401, "Verified reviewerId is required to promote candidates.");
    }
    if (options.license.officialIntakeAuthorized !== false) {
      throw new RepositoryError(
        "VALIDATION_ERROR",
        422,
        "Public catalog promotion cannot grant officialIntakeAuthorized.",
      );
    }

    const row = await this.db
      .prepare("SELECT * FROM catalog_candidates WHERE candidate_id = ?")
      .bind(candidateId)
      .first<Record<string, unknown>>();
    if (!row || row.quarantine_status === "ROLLED_BACK" || row.quarantine_status === "REJECTED") {
      throw new RepositoryError("NOT_FOUND", 404, "Eligible quarantine candidate not found.");
    }

    const promoted = await this.#projectCandidateRow(row, options);
    if (options.bumpRelease !== false) {
      await this.publishCatalogRelease(`promote:${promoted.resourceId}:${promoted.version}`);
    }
    return promoted;
  }

  /**
   * High-throughput audited batch projection for verified datasets (e.g., 20,000+ synthetic catalog tests).
   * Applies the exact same verified rights, officialIntakeAuthorized=false, and search-index invariants.
   */
  async promoteBatchToCatalog(
    importBatchId: string,
    options: {
      reviewerId: string;
      chunkSize?: number;
      licenseResolver?: (candidate: {
        externalId: string;
        kind: CatalogEntryKind;
        country: string;
        category: string;
        rawFlags: string[];
      }) => {
        license: TemplateLicense;
        reviewStatus: "verified" | "historical";
        definition?: FormDefinitionSpec;
        localizedTitles?: LocalizedText;
        aliases?: string[];
      } | null;
    },
  ): Promise<{ promotedCount: number; skippedCount: number; releaseVersion: string }> {
    if (!options.reviewerId || !options.reviewerId.trim()) {
      throw new RepositoryError("UNAUTHORIZED", 401, "Verified reviewerId is required.");
    }
    const chunkSize = Math.min(Math.max(options.chunkSize ?? 100, 1), 250);
    let promotedCount = 0;
    let skippedCount = 0;
    let lastCandidateId = "";

    while (true) {
      const page = await this.db
        .prepare(
          `SELECT * FROM catalog_candidates
           WHERE import_batch_id = ? AND quarantine_status = 'QUARANTINED'
             AND candidate_id > ?
           ORDER BY candidate_id ASC
           LIMIT ?`,
        )
        .bind(importBatchId, lastCandidateId, chunkSize)
        .all<Record<string, unknown>>();

      if (page.results.length === 0) break;

      const batchStmts: D1PreparedStatement[] = [];
      for (const row of page.results) {
        lastCandidateId = String(row.candidate_id);
        const kind = row.kind as CatalogEntryKind;
        const rawFlags = JSON.parse(String(row.flags_json ?? "[]")) as string[];
        const isHist = rawFlags.includes("historical");

        const resolved = options.licenseResolver
          ? options.licenseResolver({
              externalId: String(row.external_id),
              kind,
              country: String(row.country),
              category: String(row.category),
              rawFlags,
            })
          : {
              license: {
                ...(kind === "template" ? { spdxId: "Apache-2.0", attribution: String(row.publisher ?? "Community") } : {}),
                reusePolicy:
                  kind === "template"
                    ? ("blank_redistributable" as const)
                    : kind === "simulation"
                      ? ("practice_only" as const)
                      : ("index_only" as const),
                indexAllowed: true,
                redistributeOriginalAllowed: kind === "template",
                templateReuseAllowed: kind === "template",
                derivativeAllowed: kind === "template",
                translationAllowed: true,
                officialIntakeAuthorized: false,
              },
              reviewStatus: isHist ? ("historical" as const) : ("verified" as const),
            };

        if (!resolved) {
          skippedCount += 1;
          continue;
        }
        if (resolved.license.officialIntakeAuthorized !== false) {
          throw new RepositoryError(
            "VALIDATION_ERROR",
            422,
            "Public catalog promotion cannot grant officialIntakeAuthorized.",
          );
        }

        const stmts = await this.#buildPromotionStatements(row, {
          reviewerId: options.reviewerId,
          license: resolved.license,
          reviewStatus: resolved.reviewStatus,
          localizedTitles: resolved.localizedTitles,
          aliases: resolved.aliases,
          definition: resolved.definition,
          bumpRelease: false,
        });
        batchStmts.push(...stmts.statements);
        promotedCount += 1;
      }

      if (batchStmts.length > 0) {
        await this.db.batch(batchStmts);
      }
    }

    const release = await this.publishCatalogRelease(`batch_promote:${importBatchId}:${promotedCount}`);
    return { promotedCount, skippedCount, releaseVersion: release.catalogVersion };
  }

  async #projectCandidateRow(
    row: Record<string, unknown>,
    options: PromoteCandidateOptions,
  ): Promise<PromotedResourceSummary> {
    const built = await this.#buildPromotionStatements(row, options);
    await this.db.batch(built.statements);
    return built.summary;
  }

  async #buildPromotionStatements(
    row: Record<string, unknown>,
    options: PromoteCandidateOptions,
  ): Promise<{ statements: D1PreparedStatement[]; summary: PromotedResourceSummary }> {
    const now = this.#now();
    const externalId = String(row.external_id);
    const sourceOrigin = String(row.source_origin);
    const sourceId = `src_${makeSlug(`${sourceOrigin}-${externalId}`)}`;
    const resourceId = externalId;
    const slug = makeSlug(externalId);
    const title = String(row.title);
    const titleNorm = String(row.title_norm);
    const code = row.code === null ? null : String(row.code);
    const codeNorm = row.code_norm === null ? null : String(row.code_norm);
    const country = String(row.country);
    const countryZh = row.country_zh === null ? null : String(row.country_zh);
    const countryEn = row.country_en === null ? null : String(row.country_en);
    const category = String(row.category);
    const kind = row.kind as CatalogEntryKind;
    const lang = String(row.lang);
    const applicableYear =
      options.applicableYear !== undefined
        ? options.applicableYear
        : row.applicable_year === null
          ? null
          : Number(row.applicable_year);
    const publisher = row.publisher === null ? null : String(row.publisher);
    const publisherNorm = publisher ? normalizeText(publisher) : null;
    const sourceUrl = String(row.url);
    const flags = JSON.parse(String(row.flags_json ?? "[]")) as string[];
    const keywords = JSON.parse(String(row.keywords_json ?? "[]")) as string[];
    const topicKey = options.topicKey ?? extractTopicKey(flags, codeNorm, country);
    const version = options.version ?? "1.0.0";
    const isHistorical = options.reviewStatus === "historical" ? 1 : 0;
    const checkedAt = parseCheckedEpoch(row.checked_raw === null ? null : String(row.checked_raw)) ?? now;

    const safeLicense: TemplateLicense = {
      ...options.license,
      officialIntakeAuthorized: false,
    };
    const allowedActions = deriveVerifiedAllowedActions(safeLicense, kind, Boolean(sourceUrl));
    const canDownload = allowedActions.includes("download_blank") ? 1 : 0;
    const canClone = allowedActions.includes("clone_local") ? 1 : 0;
    const canSimulate = allowedActions.includes("simulate") ? 1 : 0;
    const canStructuredFill = kind === "template" || kind === "simulation" ? 1 : 0;

    const localizedTitles: Record<string, string | undefined> = {
      [lang]: title,
      ...(options.localizedTitles ?? {}),
    };

    const contentDigest = `sha256:${await sha256Hex(
      canonicalJson({
        resourceId,
        version,
        title,
        code,
        license: safeLicense,
        definition: options.definition ?? null,
      }),
    )}`;

    const stmts: D1PreparedStatement[] = [
      this.db
        .prepare(
          `INSERT INTO catalog_sources
            (source_id, external_id, source_origin, source_url, country, country_zh, country_en,
             title, code, code_norm, category, kind, lang, publisher, checked_at,
             flags_json, keywords_json, review_status, source_revision, raw_checksum, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(source_origin, external_id) DO UPDATE SET
             source_url = excluded.source_url, title = excluded.title, code = excluded.code,
             code_norm = excluded.code_norm, review_status = excluded.review_status,
             source_revision = excluded.source_revision, raw_checksum = excluded.raw_checksum,
             updated_at = excluded.updated_at`,
        )
        .bind(
          sourceId,
          externalId,
          sourceOrigin,
          sourceUrl,
          country,
          countryZh,
          countryEn,
          title,
          code,
          codeNorm,
          category,
          kind,
          lang,
          publisher,
          checkedAt,
          JSON.stringify(flags),
          JSON.stringify(keywords),
          options.reviewStatus,
          String(row.source_revision),
          String(row.checksum),
          now,
          now,
        ),
      this.db
        .prepare(
          `INSERT INTO catalog_resources
            (resource_id, source_id, slug, code, code_norm, title, title_norm, localized_titles_json,
             country, country_zh, country_en, category, kind, lang, applicable_year, is_historical,
             publisher, publisher_norm, source_url, source_origin, topic_key, current_version,
             review_status, visibility, is_public_published, official_affiliation,
             can_download, can_clone, can_simulate, can_structured_fill, can_official_intake,
             allowed_actions_json, license_json, checked_at, published_at, revoked_at, created_at, updated_at)
           VALUES (?, (SELECT source_id FROM catalog_sources WHERE source_origin = ? AND external_id = ?),
                   ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'public', 1, 0,
                   ?, ?, ?, ?, 0, ?, ?, ?, ?, NULL, ?, ?)
           ON CONFLICT(resource_id) DO UPDATE SET
             title = excluded.title, title_norm = excluded.title_norm,
             localized_titles_json = excluded.localized_titles_json,
             code = excluded.code, code_norm = excluded.code_norm,
             applicable_year = excluded.applicable_year, is_historical = excluded.is_historical,
             publisher = excluded.publisher, publisher_norm = excluded.publisher_norm,
             source_url = excluded.source_url, topic_key = excluded.topic_key,
             current_version = excluded.current_version, review_status = excluded.review_status,
             visibility = 'public', is_public_published = 1,
             can_download = excluded.can_download, can_clone = excluded.can_clone,
             can_simulate = excluded.can_simulate, can_structured_fill = excluded.can_structured_fill,
             allowed_actions_json = excluded.allowed_actions_json, license_json = excluded.license_json,
             checked_at = excluded.checked_at, published_at = excluded.published_at,
             revoked_at = NULL, updated_at = excluded.updated_at`,
        )
        .bind(
          resourceId,
          sourceOrigin,
          externalId,
          slug,
          code,
          codeNorm,
          title,
          titleNorm,
          JSON.stringify(localizedTitles),
          country,
          countryZh,
          countryEn,
          category,
          kind,
          lang,
          applicableYear,
          isHistorical,
          publisher,
          publisherNorm,
          sourceUrl,
          sourceOrigin,
          topicKey,
          version,
          options.reviewStatus,
          canDownload,
          canClone,
          canSimulate,
          canStructuredFill,
          JSON.stringify(allowedActions),
          JSON.stringify(safeLicense),
          checkedAt,
          now,
          now,
          now,
        ),
      this.db
        .prepare(
          `INSERT INTO catalog_rights
            (resource_id, spdx_id, attribution, reuse_policy, index_allowed,
             redistribute_original_allowed, template_reuse_allowed, derivative_allowed,
             translation_allowed, official_intake_authorized, verified_by, verified_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
           ON CONFLICT(resource_id) DO UPDATE SET
             spdx_id = excluded.spdx_id, attribution = excluded.attribution,
             reuse_policy = excluded.reuse_policy, index_allowed = excluded.index_allowed,
             redistribute_original_allowed = excluded.redistribute_original_allowed,
             template_reuse_allowed = excluded.template_reuse_allowed,
             derivative_allowed = excluded.derivative_allowed,
             translation_allowed = excluded.translation_allowed,
             official_intake_authorized = 0,
             verified_by = excluded.verified_by, verified_at = excluded.verified_at,
             updated_at = excluded.updated_at`,
        )
        .bind(
          resourceId,
          safeLicense.spdxId ?? null,
          safeLicense.attribution ?? null,
          safeLicense.reusePolicy,
          safeLicense.indexAllowed ? 1 : 0,
          safeLicense.redistributeOriginalAllowed ? 1 : 0,
          safeLicense.templateReuseAllowed ? 1 : 0,
          safeLicense.derivativeAllowed ? 1 : 0,
          safeLicense.translationAllowed ? 1 : 0,
          options.reviewerId,
          now,
          now,
        ),
      this.db
        .prepare(
          `INSERT INTO catalog_resource_versions
            (resource_id, version, version_number, schema_version, applicable_year,
             definition_json, content_digest, status, published_at)
           VALUES (?, ?, 1, '1.0.0', ?, ?, ?, 'PUBLISHED', ?)
           ON CONFLICT(resource_id, version) DO UPDATE SET
             definition_json = excluded.definition_json,
             content_digest = excluded.content_digest,
             status = 'PUBLISHED', revoked_at = NULL`,
        )
        .bind(
          resourceId,
          version,
          applicableYear,
          options.definition ? JSON.stringify(options.definition) : null,
          contentDigest,
          now,
        ),
      this.db
        .prepare("DELETE FROM catalog_search_terms WHERE resource_id = ?")
        .bind(resourceId),
      this.db
        .prepare(
          `UPDATE catalog_candidates
           SET quarantine_status = 'APPROVED_FOR_PROJECTION', updated_at = ?
           WHERE candidate_id = ?`,
        )
        .bind(now, String(row.candidate_id)),
    ];

    for (const [loc, locTitle] of Object.entries(localizedTitles)) {
      if (!locTitle) continue;
      stmts.push(
        this.db
          .prepare(
            `INSERT INTO catalog_translations (resource_id, locale, title, title_norm, keywords_json, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(resource_id, locale) DO UPDATE SET
               title = excluded.title, title_norm = excluded.title_norm, updated_at = excluded.updated_at`,
          )
          .bind(resourceId, loc, locTitle, normalizeText(locTitle), JSON.stringify(keywords), now),
      );
    }

    const allAliases = new Set<string>(options.aliases ?? []);
    if (code) allAliases.add(code);
    for (const aliasText of allAliases) {
      const aliasNorm = normalizeCodeToken(aliasText) || normalizeText(aliasText);
      if (!aliasNorm) continue;
      stmts.push(
        this.db
          .prepare(
            `INSERT OR IGNORE INTO catalog_aliases (alias_id, resource_id, alias_text, alias_norm, alias_kind, locale)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            this.#id("ali"),
            resourceId,
            aliasText,
            aliasNorm,
            aliasText === code ? "code" : "synonym",
            lang,
          ),
      );
    }

    const terms = extractSearchTerms({
      code,
      title,
      localizedTitles,
      country,
      countryZh,
      countryEn,
      category,
      publisher,
      keywords,
      aliases: Array.from(allAliases),
    });
    for (const term of terms) {
      stmts.push(
        this.db
          .prepare(
            `INSERT OR IGNORE INTO catalog_search_terms (term_norm, resource_id, term_kind, weight)
             VALUES (?, ?, ?, ?)`,
          )
          .bind(term.termNorm, resourceId, term.termKind, term.weight),
      );
    }

    return {
      statements: stmts,
      summary: {
        resourceId,
        slug,
        version,
        reviewStatus: options.reviewStatus,
        allowedActions,
      },
    };
  }

  async publishCatalogRelease(changeSummary: string): Promise<{
    releaseSeq: number;
    catalogVersion: string;
    indexVersion: string;
    etag: string;
  }> {
    const now = this.#now();
    const prev = await this.db
      .prepare("SELECT release_seq, catalog_version FROM catalog_releases ORDER BY release_seq DESC LIMIT 1")
      .first<{ release_seq: number; catalog_version: string }>();
    const countRow = await this.db
      .prepare("SELECT COUNT(*) AS cnt FROM v_public_catalog_resources")
      .first<{ cnt: number }>();
    const nextNum = (prev?.release_seq ?? 0) + 1;
    const catalogVersion = String(nextNum);
    const indexVersion = `v${nextNum}`;
    const count = Number(countRow?.cnt ?? 0);
    const digest = await sha256Hex(`${catalogVersion}:${count}:${changeSummary}:${now}`);
    const etag = `W/"rel-${catalogVersion}-${digest.slice(0, 12)}"`;

    await this.db
      .prepare(
        `INSERT INTO catalog_releases
          (catalog_version, previous_version, index_version, etag, resource_count, changes_json, generated_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        catalogVersion,
        prev?.catalog_version ?? null,
        indexVersion,
        etag,
        count,
        JSON.stringify([{ summary: changeSummary, at: now }]),
        now,
        now + 86_400,
      )
      .run();

    return { releaseSeq: nextNum, catalogVersion, indexVersion, etag };
  }
}
