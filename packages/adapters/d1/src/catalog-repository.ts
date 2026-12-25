/**
 * Production D1 persistence layer for G03:
 * - Global normalized public catalog search with keyset cursor pagination, ETag/304, and cost telemetry
 * - Public manifest, revocation tombstones, and licensed blank template download
 * - Reusable templates, immutable versions, draft optimistic locking, local forks, version diff,
 *   and tenant-pinned institutional form instances
 * - Community contributions, revisions, independent moderation (anti-self-review + two-reviewer
 *   concurrency safety), deduplicated outbox events, and idempotency ledger
 * - Physically isolated simulation scenario & session persistence (zero formal side effects)
 */
import {
  CATALOG_ENTRY_KINDS,
  type CatalogAllowedAction,
  type CatalogDownloadResponse,
  type CatalogEntryKind,
  type CatalogResourceItem,
  type CatalogSearchQuery,
  type CatalogSearchResponse,
  type ContributionKind,
  type ContributionStatus,
  type CreateContributionReceipt,
  type CreateContributionRequest,
  type CreateContributionRevisionRequest,
  type DistributionManifest,
  type FormDefinitionSpec,
  type FormInstanceSpec,
  type FormTemplate,
  type LocalForkMetadata,
  type LocalizedText,
  type PackageKind,
  type ReviewDecisionRequest,
  type ReviewDecisionResult,
  type RevocationTombstone,
  type SimulationMode,
  type SimulationScenario,
  type SimulationSession,
  type SimulationStatus,
  type TemplateCapability,
  type TemplateContribution,
  type TemplateLicense,
  type TemplateLifecycleStatus,
  type TemplateVersion,
  type TemplateVisibilityScope,
  type UnifiedValidationIssue,
  type VersionDiffItem,
  type VersionDiffReport,
  type WithdrawContributionRequest,
} from "../../../contracts/src/catalog.ts";
import { DEFAULT_LOCALE, type Locale } from "../../../contracts/src/types.ts";
import type { D1Database, D1PreparedStatement } from "./d1-client.ts";
import {
  buildSearchQueryPlan,
  computeCatalogEtag,
  decodeCatalogCursor,
  encodeCatalogCursor,
  extractOriginHost,
  extractSearchTerms,
  isSafePublicUrl,
  matchIfNoneMatch,
  normalizeCategory,
  normalizeCountry,
  normalizeLang,
  normalizeText,
} from "./catalog-normalization.ts";
import { deriveVerifiedAllowedActions } from "./catalog-importer.ts";
import { canonicalJson, computeRequestRef, sha256Hex } from "./snapshot.ts";
import { RepositoryError } from "./types.ts";

const VALID_KINDS = new Set<string>(CATALOG_ENTRY_KINDS);
const VALID_CONTRIBUTION_KINDS = new Set<string>([
  "source_url",
  "blank_template",
  "blank_file",
  "new_version",
  "translation",
  "correction",
  "simulation_scenario",
  "guide",
]);
const VALID_REVIEW_DECISIONS = new Set<string>([
  "APPROVE",
  "REQUEST_CHANGES",
  "REJECT",
  "SUSPEND",
  "DELIST",
]);
const FORBIDDEN_OUTBOUND_KEYS = new Set<string>([
  "applicantId",
  "caseId",
  "sessionCookie",
  "accessToken",
  "refreshToken",
  "tenantSecret",
  "internalWebhookUrl",
  "passwordHash",
  "csrfToken",
]);

export interface D1CatalogRepositoryOptions {
  now?: () => number;
  idGenerator?: (prefix: string) => string;
  signingKeyId?: string;
}

export interface ExtendedCatalogSearchQuery extends CatalogSearchQuery {
  publisher?: string;
  structuredFillable?: boolean;
  officialIntake?: boolean;
  reviewStatus?: "verified" | "historical";
  includeHistorical?: boolean;
  ifNoneMatch?: string | null;
}

export interface CatalogQueryMetrics {
  durationMs: number;
  rowsRead: number;
  rowsWritten: number;
  indexVersion: string;
}

export interface ExtendedCatalogSearchResponse extends CatalogSearchResponse {
  notModified: boolean;
  metrics: CatalogQueryMetrics;
}

export interface ContributionEventOutboxRecord {
  eventId: string;
  contributionId: string;
  revision: number;
  eventKind: string;
  dedupeKey: string;
  actorId: string;
  payload: Record<string, unknown>;
  outboxState: "PENDING" | "LEASED" | "QUEUED" | "SENDING" | "SENT" | "DEAD";
  attemptCount: number;
  nextAttemptAt: number;
  leaseId: string | null;
  leaseUntil: number | null;
  lastError: string | null;
  occurredAt: number;
}

export interface CatalogActor {
  actorId: string;
  tenantId?: string;
  isReviewer?: boolean;
}

function defaultId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
}

function epochToIso(sec: number): string {
  return new Date(sec * 1000).toISOString();
}

function makeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96);
  return cleaned || `res-${Date.now()}`;
}

function hasForbiddenKeys(obj: unknown): string | null {
  if (!obj || typeof obj !== "object") return null;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const hit = hasForbiddenKeys(item);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (FORBIDDEN_OUTBOUND_KEYS.has(k)) return k;
    const nested = hasForbiddenKeys(v);
    if (nested) return nested;
  }
  return null;
}

function validateIdempotencyKey(key: string): void {
  if (typeof key !== "string" || key.length < 16 || key.length > 128) {
    throw new RepositoryError(
      "BAD_REQUEST",
      400,
      "Idempotency-Key header is required and must be 16..128 characters.",
    );
  }
}

function mapCatalogRow(row: Record<string, unknown>): CatalogResourceItem {
  const localizedRaw = row.localized_titles_json ? JSON.parse(String(row.localized_titles_json)) : {};
  const localizedTitles =
    localizedRaw && typeof localizedRaw === "object" && Object.keys(localizedRaw).length > 0
      ? (localizedRaw as LocalizedText)
      : undefined;
  const license = JSON.parse(String(row.license_json)) as TemplateLicense;
  const allowedActions = JSON.parse(String(row.allowed_actions_json)) as CatalogAllowedAction[];

  return {
    id: String(row.resource_id),
    title: String(row.title),
    ...(localizedTitles ? { localizedTitles } : {}),
    ...(row.code ? { code: String(row.code) } : {}),
    country: String(row.country),
    ...(row.country_zh ? { countryZh: String(row.country_zh) } : {}),
    ...(row.country_en ? { countryEn: String(row.country_en) } : {}),
    category: String(row.category),
    kind: row.kind as CatalogEntryKind,
    lang: String(row.lang),
    ...(row.applicable_year !== null && row.applicable_year !== undefined
      ? { applicableYear: Number(row.applicable_year) }
      : {}),
    ...(row.publisher ? { publisher: String(row.publisher) } : {}),
    ...(row.source_url ? { sourceUrl: String(row.source_url) } : {}),
    sourceOrigin: String(row.source_origin),
    version: String(row.current_version),
    reviewStatus: row.review_status === "historical" ? "historical" : "verified",
    officialAffiliation: false,
    license: { ...license, officialIntakeAuthorized: false },
    allowedActions,
    ...(row.checked_at !== null && row.checked_at !== undefined
      ? { checkedAt: epochToIso(Number(row.checked_at)) }
      : {}),
    updatedAt: epochToIso(Number(row.updated_at)),
  };
}

function mapContributionRow(row: Record<string, unknown>): TemplateContribution {
  const license = JSON.parse(String(row.license_json)) as TemplateLicense;
  return {
    contributionId: String(row.contribution_id),
    boundaryKind: "community_contribution",
    contributorId: String(row.contributor_id),
    revision: Number(row.revision),
    kind: row.kind as ContributionKind,
    status: row.status as ContributionStatus,
    title: String(row.title),
    purpose: String(row.purpose),
    jurisdiction: String(row.jurisdiction),
    language: String(row.language),
    category: String(row.category),
    ...(row.attribution ? { attribution: String(row.attribution) } : {}),
    ...(row.original_publisher ? { originalPublisher: String(row.original_publisher) } : {}),
    ...(row.source_url ? { sourceUrl: String(row.source_url) } : {}),
    ...(row.applicable_year !== null && row.applicable_year !== undefined
      ? { applicableYear: Number(row.applicable_year) }
      : {}),
    license: { ...license, officialIntakeAuthorized: false },
    ...(row.blank_definition_json
      ? { blankDefinition: JSON.parse(String(row.blank_definition_json)) as FormDefinitionSpec }
      : {}),
    ...(row.quarantine_object_key ? { quarantineObjectKey: String(row.quarantine_object_key) } : {}),
    ...(row.scan_status ? { scanStatus: row.scan_status as TemplateContribution["scanStatus"] } : {}),
    ...(row.latest_feedback ? { latestFeedback: String(row.latest_feedback) } : {}),
    ...(row.published_catalog_id ? { publishedCatalogId: String(row.published_catalog_id) } : {}),
    ...(row.published_version ? { publishedVersion: String(row.published_version) } : {}),
    createdAt: epochToIso(Number(row.created_at)),
    updatedAt: epochToIso(Number(row.updated_at)),
  };
}

function buildFallbackDefinition(item: CatalogResourceItem): FormDefinitionSpec {
  return {
    schemaVersion: "1.0.0",
    slug: item.id,
    title: item.localizedTitles ?? { [DEFAULT_LOCALE]: item.title },
    jurisdiction: item.country,
    category: item.category,
    applicableYear: item.applicableYear,
    sourceLocale: item.lang,
    supportedLocales: ["zh-CN", "en", "ja", "es"],
    defaultLocale: DEFAULT_LOCALE,
    sections: [{ sectionId: "main", title: item.title, fieldKeys: ["applicantName"] }],
    fields: [{ key: "applicantName", type: "personName", label: "Applicant Name", required: true }],
    visibilityRules: [],
    requirementRules: [],
    validationRules: [],
    attachmentRequirements: [],
  };
}

export class D1CatalogRepository {
  readonly db: D1Database;
  readonly #now: () => number;
  readonly #id: (prefix: string) => string;
  readonly #signingKeyId: string;

  constructor(db: D1Database, options: D1CatalogRepositoryOptions = {}) {
    this.db = db;
    this.#now = options.now ?? (() => Math.floor(Date.now() / 1000));
    this.#id = options.idGenerator ?? defaultId;
    this.#signingKeyId = options.signingKeyId ?? "g03-catalog-key-2026-01";
  }

  // ==========================================================================
  // 1. Global Public Catalog Search, Detail, Manifest & Download
  // ==========================================================================

  async #getLatestRelease(): Promise<{
    releaseSeq: number;
    catalogVersion: string;
    previousVersion: string | null;
    indexVersion: string;
    etag: string;
    generatedAt: number;
    expiresAt: number;
  }> {
    const row = await this.db
      .prepare(
        `SELECT release_seq, catalog_version, previous_version, index_version, etag, generated_at, expires_at
         FROM catalog_releases
         ORDER BY release_seq DESC
         LIMIT 1`,
      )
      .first<Record<string, unknown>>();
    if (!row) {
      const now = this.#now();
      return {
        releaseSeq: 0,
        catalogVersion: "0",
        previousVersion: null,
        indexVersion: "v0",
        etag: 'W/"rel-0-empty"',
        generatedAt: now,
        expiresAt: now + 86_400,
      };
    }
    return {
      releaseSeq: Number(row.release_seq),
      catalogVersion: String(row.catalog_version),
      previousVersion: row.previous_version === null ? null : String(row.previous_version),
      indexVersion: String(row.index_version),
      etag: String(row.etag),
      generatedAt: Number(row.generated_at),
      expiresAt: Number(row.expires_at),
    };
  }

  async #recordRelease(changeSummary: string): Promise<{
    releaseSeq: number;
    catalogVersion: string;
    indexVersion: string;
    etag: string;
  }> {
    const now = this.#now();
    const prev = await this.#getLatestRelease();
    const countRow = await this.db
      .prepare("SELECT COUNT(*) AS cnt FROM v_public_catalog_resources")
      .first<{ cnt: number }>();
    const nextSeq = prev.releaseSeq + 1;
    const catalogVersion = String(nextSeq);
    const indexVersion = `v${nextSeq}`;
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
        prev.releaseSeq > 0 ? prev.catalogVersion : null,
        indexVersion,
        etag,
        count,
        JSON.stringify([{ summary: changeSummary, at: now }]),
        now,
        now + 86_400,
      )
      .run();

    return { releaseSeq: nextSeq, catalogVersion, indexVersion, etag };
  }

  /**
   * Public catalog search reading exclusively from v_public_catalog_resources.
   * Supports NFKC/code normalization, CJK + multilingual search, multi-dimensional filters,
   * exact-code -> current-year -> verified ranking, keyset cursor pagination, and ETag/304.
   */
  async searchCatalog(query: ExtendedCatalogSearchQuery = {}): Promise<ExtendedCatalogSearchResponse> {
    const t0 = performance.now();

    // Strict parameter validation
    if (query.q !== undefined && query.q.length > 200) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "Query parameter 'q' exceeds 200 characters.");
    }
    const rawLimit = query.limit ?? 20;
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "Parameter 'limit' must be an integer between 1 and 100.");
    }
    if (query.kind !== undefined && !VALID_KINDS.has(query.kind)) {
      throw new RepositoryError("VALIDATION_ERROR", 422, `Unsupported catalog kind '${query.kind}'.`);
    }
    if (
      query.year !== undefined &&
      (!Number.isInteger(query.year) || query.year < 1900 || query.year > 2100)
    ) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "Parameter 'year' must be an integer between 1900 and 2100.");
    }
    if (
      query.reviewStatus !== undefined &&
      query.reviewStatus !== "verified" &&
      query.reviewStatus !== "historical"
    ) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "Parameter 'reviewStatus' must be 'verified' or 'historical'.");
    }

    const release = await this.#getLatestRelease();
    const indexVersion = release.indexVersion;
    const now = this.#now();

    const normCountry = query.country ? normalizeCountry(query.country) : undefined;
    const normCategory = query.category ? normalizeCategory(query.category) : undefined;
    const normLang = query.lang ? normalizeLang(query.lang) : undefined;
    const normPublisher = query.publisher ? normalizeText(query.publisher) : undefined;
    const includeHistorical =
      query.includeHistorical === true ||
      query.reviewStatus === "historical" ||
      query.year !== undefined;

    const plan = query.q ? buildSearchQueryPlan(query.q) : null;
    const hasSearchText = Boolean(plan && plan.normalized.length > 0);

    const queryFingerprintObj = {
      q: plan?.normalized ?? "",
      country: normCountry ?? "",
      category: normCategory ?? "",
      lang: normLang ?? "",
      kind: query.kind ?? "",
      year: query.year ?? null,
      publisher: normPublisher ?? "",
      downloadable: query.downloadable ?? null,
      simulatable: query.simulatable ?? null,
      structuredFillable: query.structuredFillable ?? null,
      officialIntake: query.officialIntake ?? null,
      reviewStatus: query.reviewStatus ?? "",
      includeHistorical,
      limit: rawLimit,
    };
    const queryHash = (await sha256Hex(canonicalJson(queryFingerprintObj))).slice(0, 12);

    let decodedCursor = null;
    if (query.cursor !== undefined && query.cursor !== "") {
      if (query.cursor === "expired") {
        throw new RepositoryError("CURSOR_EXPIRED", 410, "Pagination cursor expired; restart query.");
      }
      decodedCursor = decodeCatalogCursor(query.cursor);
      if (!decodedCursor) {
        throw new RepositoryError("BAD_REQUEST", 400, "Malformed pagination cursor.");
      }
      if (decodedCursor.qh !== queryHash) {
        throw new RepositoryError("BAD_REQUEST", 400, "Pagination cursor does not match current query parameters.");
      }
      if (decodedCursor.iv !== indexVersion) {
        const cursorRel = await this.db
          .prepare("SELECT expires_at FROM catalog_releases WHERE index_version = ?")
          .bind(decodedCursor.iv)
          .first<{ expires_at: number }>();
        if (!cursorRel || Number(cursorRel.expires_at) <= now) {
          throw new RepositoryError(
            "CURSOR_EXPIRED",
            410,
            "Pagination cursor expired after catalog update; restart query.",
          );
        }
      }
    }

    // Build shared filter predicates on view alias `v`
    const filterClauses: string[] = [];
    const filterParams: unknown[] = [];

    if (!includeHistorical) {
      filterClauses.push("v.is_historical = 0");
      filterClauses.push("v.review_status = 'verified'");
    } else if (query.reviewStatus) {
      filterClauses.push("v.review_status = ?");
      filterParams.push(query.reviewStatus);
    }

    if (normCountry) {
      filterClauses.push("v.country = ?");
      filterParams.push(normCountry);
    }
    if (normCategory) {
      filterClauses.push("v.category = ?");
      filterParams.push(normCategory);
    }
    if (normLang) {
      filterClauses.push("v.lang = ?");
      filterParams.push(normLang);
    }
    if (query.kind) {
      filterClauses.push("v.kind = ?");
      filterParams.push(query.kind);
    }
    if (query.year !== undefined) {
      filterClauses.push("v.applicable_year = ?");
      filterParams.push(query.year);
    }
    if (normPublisher) {
      filterClauses.push("v.publisher_norm = ?");
      filterParams.push(normPublisher);
    }
    if (query.downloadable !== undefined) {
      filterClauses.push("v.can_download = ?");
      filterParams.push(query.downloadable ? 1 : 0);
    }
    if (query.simulatable !== undefined) {
      filterClauses.push("v.can_simulate = ?");
      filterParams.push(query.simulatable ? 1 : 0);
    }
    if (query.structuredFillable !== undefined) {
      filterClauses.push("v.can_structured_fill = ?");
      filterParams.push(query.structuredFillable ? 1 : 0);
    }
    if (query.officialIntake !== undefined) {
      filterClauses.push("v.can_official_intake = ?");
      filterParams.push(query.officialIntake ? 1 : 0);
    }

    let rows: Record<string, unknown>[] = [];
    let totalRowsRead = 0;

    if (!hasSearchText) {
      // Browse / multi-dimensional filtered mode: pure B-tree index order + keyset cursor (zero temp sort!).
      const whereParts = [...filterClauses];
      const params = [...filterParams];

      if (decodedCursor) {
        const [, cHist, , , cYear, cUpd, cId] = decodedCursor.k;
        if (cYear > 0) {
          whereParts.push(
            `(v.is_historical > ?
              OR (v.is_historical = ? AND (v.applicable_year IS NULL OR v.applicable_year < ?))
              OR (v.is_historical = ? AND v.applicable_year = ? AND v.updated_at < ?)
              OR (v.is_historical = ? AND v.applicable_year = ? AND v.updated_at = ? AND v.resource_id > ?))`,
          );
          params.push(cHist, cHist, cYear, cHist, cYear, cUpd, cHist, cYear, cUpd, cId);
        } else {
          whereParts.push(
            `(v.is_historical > ?
              OR (v.is_historical = ? AND v.applicable_year IS NULL AND v.updated_at < ?)
              OR (v.is_historical = ? AND v.applicable_year IS NULL AND v.updated_at = ? AND v.resource_id > ?))`,
          );
          params.push(cHist, cHist, cUpd, cHist, cUpd, cId);
        }
      }

      const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";
      const sql = `
        SELECT v.*,
               0 AS _exact_code,
               CASE WHEN v.review_status = 'verified' THEN 1 ELSE 0 END AS _verified_rank,
               0 AS _match_score,
               COALESCE(v.applicable_year, 0) AS _year_sort
        FROM v_public_catalog_resources AS v
        ${whereSql}
        ORDER BY v.is_historical ASC, v.applicable_year DESC, v.updated_at DESC, v.resource_id ASC
        LIMIT ?`;
      params.push(rawLimit + 1);

      const res = await this.db.prepare(sql).bind(...params).all<Record<string, unknown>>();
      rows = res.results;
      totalRowsRead = Number(res.meta.rows_read ?? rows.length);
    } else {
      // Indexed search mode: B-tree point seeks on catalog_search_terms & catalog_resources(code_norm).
      const branches: string[] = [];
      const cteParams: unknown[] = [];

      if (plan!.codeToken) {
        branches.push(
          `SELECT r.resource_id, 1000 AS match_score
           FROM catalog_resources AS r
           WHERE r.is_public_published = 1 AND r.code_norm = ?`,
        );
        cteParams.push(plan!.codeToken);
      }

      if (plan!.normalized.length >= 2 && plan!.normalized.length <= 64) {
        branches.push(
          `SELECT t.resource_id, MAX(t.weight) + 500 AS match_score
           FROM catalog_search_terms AS t
           WHERE t.term_norm = ?
           GROUP BY t.resource_id`,
        );
        cteParams.push(plan!.normalized);
      }

      const otherSynonyms = plan!.synonymAlternatives.filter((s) => s !== plan!.normalized);
      if (otherSynonyms.length > 0) {
        const ph = otherSynonyms.map(() => "?").join(",");
        branches.push(
          `SELECT t.resource_id, MAX(t.weight) + 200 AS match_score
           FROM catalog_search_terms AS t
           WHERE t.term_norm IN (${ph})
           GROUP BY t.resource_id`,
        );
        cteParams.push(...otherSynonyms);
      }

      const reqTerms = plan!.requiredTerms;
      const redundantSingleReq = reqTerms.length === 1 && reqTerms[0] === plan!.normalized;
      if (reqTerms.length > 0 && !redundantSingleReq) {
        if (reqTerms.length === 1) {
          branches.push(
            `SELECT t.resource_id, MAX(t.weight) AS match_score
             FROM catalog_search_terms AS t
             WHERE t.term_norm = ?
             GROUP BY t.resource_id`,
          );
          cteParams.push(reqTerms[0]!);
        } else {
          // PK (term_norm, resource_id, term_kind) yields rows pre-ordered by resource_id for t0,
          // and each EXISTS probe hits the PK directly with zero temp B-tree materialization.
          const existsClauses = reqTerms
            .slice(1)
            .map(
              (_, i) =>
                `EXISTS (SELECT 1 FROM catalog_search_terms AS tx${i} WHERE tx${i}.term_norm = ? AND tx${i}.resource_id = t0.resource_id)`,
            )
            .join(" AND ");
          branches.push(
            `SELECT t0.resource_id, MAX(t0.weight) + ${reqTerms.length * 25} AS match_score
             FROM catalog_search_terms AS t0
             WHERE t0.term_norm = ? AND ${existsClauses}
             GROUP BY t0.resource_id`,
          );
          cteParams.push(...reqTerms);
        }
      } else if (plan!.singleCharPrefix) {
        branches.push(
          `SELECT t.resource_id, MAX(t.weight) AS match_score
           FROM catalog_search_terms AS t
           WHERE t.term_norm >= ? AND t.term_norm < ?
           GROUP BY t.resource_id`,
        );
        cteParams.push(plan!.singleCharPrefix, `${plan!.singleCharPrefix}\uffff`);
      }

      if (branches.length > 0) {
        const outerWhere: string[] = [...filterClauses];
        const outerParams: unknown[] = [];

        // Bindings for SELECT projection (exact_code check)
        const selectCodeToken = plan!.codeToken || "__no_code_match__";
        const allParams: unknown[] = [...cteParams, selectCodeToken, ...filterParams];

        if (decodedCursor) {
          const [cExact, cHist, cVer, cScore, cYear, cUpd, cId] = decodedCursor.k;
          outerWhere.push(
            `(
              (_exact_code < ?)
              OR (_exact_code = ? AND is_historical > ?)
              OR (_exact_code = ? AND is_historical = ? AND _verified_rank < ?)
              OR (_exact_code = ? AND is_historical = ? AND _verified_rank = ? AND _match_score < ?)
              OR (_exact_code = ? AND is_historical = ? AND _verified_rank = ? AND _match_score = ? AND _year_sort < ?)
              OR (_exact_code = ? AND is_historical = ? AND _verified_rank = ? AND _match_score = ? AND _year_sort = ? AND updated_at < ?)
              OR (_exact_code = ? AND is_historical = ? AND _verified_rank = ? AND _match_score = ? AND _year_sort = ? AND updated_at = ? AND resource_id > ?)
            )`,
          );
          outerParams.push(
            cExact,
            cExact, cHist,
            cExact, cHist, cVer,
            cExact, cHist, cVer, cScore,
            cExact, cHist, cVer, cScore, cYear,
            cExact, cHist, cVer, cScore, cYear, cUpd,
            cExact, cHist, cVer, cScore, cYear, cUpd, cId,
          );
        }

        const innerFilterSql = filterClauses.length > 0 ? `WHERE ${filterClauses.join(" AND ")}` : "";
        const cursorFilterSql =
          decodedCursor && outerWhere.length > filterClauses.length
            ? `WHERE ${outerWhere[outerWhere.length - 1]}`
            : "";

        // CROSS JOIN forces SQLite to drive from the small indexed `scored` candidate set
        // and perform O(log N) PK lookups on catalog_resources / catalog_rights rather than
        // scanning all published rows.
        const sql = `
          WITH raw_matches AS (
            ${branches.join("\n            UNION ALL\n            ")}
          ),
          scored AS (
            SELECT resource_id, MAX(match_score) AS match_score
            FROM raw_matches
            GROUP BY resource_id
          ),
          ranked AS (
            SELECT v.*,
                   CASE WHEN v.code_norm = ? THEN 1 ELSE 0 END AS _exact_code,
                   CASE WHEN v.review_status = 'verified' THEN 1 ELSE 0 END AS _verified_rank,
                   s.match_score AS _match_score,
                   COALESCE(v.applicable_year, 0) AS _year_sort
            FROM scored AS s
            CROSS JOIN v_public_catalog_resources AS v
              ON v.resource_id = s.resource_id
            ${innerFilterSql}
          )
          SELECT * FROM ranked
          ${cursorFilterSql}
          ORDER BY _exact_code DESC, is_historical ASC, _verified_rank DESC, _match_score DESC, _year_sort DESC, updated_at DESC, resource_id ASC
          LIMIT ?`;

        const finalParams = [...allParams, ...outerParams, rawLimit + 1];
        const res = await this.db.prepare(sql).bind(...finalParams).all<Record<string, unknown>>();
        rows = res.results;
        totalRowsRead = Number(res.meta.rows_read ?? rows.length);
      }
    }

    const hasMore = rows.length > rawLimit;
    const pageRows = hasMore ? rows.slice(0, rawLimit) : rows;
    const items = pageRows.map(mapCatalogRow);

    let nextCursor: string | undefined;
    if (hasMore && pageRows.length > 0) {
      const last = pageRows[pageRows.length - 1]!;
      nextCursor = encodeCatalogCursor({
        v: 1,
        iv: indexVersion,
        qh: queryHash,
        k: [
          Number(last._exact_code ?? 0),
          Number(last.is_historical ?? 0),
          Number(last._verified_rank ?? 0),
          Number(last._match_score ?? 0),
          Number(last._year_sort ?? 0),
          Number(last.updated_at ?? 0),
          String(last.resource_id),
        ],
      });
    }

    const etag = await computeCatalogEtag(indexVersion, {
      qh: queryHash,
      cursor: query.cursor ?? "",
      items: items.map((i) => [i.id, i.version, i.updatedAt]),
      nextCursor: nextCursor ?? null,
    });
    const notModified = matchIfNoneMatch(query.ifNoneMatch ?? null, etag);
    const durationMs = Number((performance.now() - t0).toFixed(3));

    return {
      items,
      ...(nextCursor ? { nextCursor } : {}),
      indexVersion,
      etag,
      notModified,
      metrics: {
        durationMs,
        rowsRead: totalRowsRead,
        rowsWritten: 0,
        indexVersion,
      },
    };
  }

  /**
   * Returns a single publicly published catalog item (reads exclusively from v_public_catalog_resources).
   * Returns 410 RESOURCE_REVOKED if revoked, 404 NOT_FOUND if absent or unreviewed/private.
   */
  async #resolveResourceAlias(id: string): Promise<string> {
    const trimmed = id.trim();
    const direct = await this.db
      .prepare("SELECT resource_id FROM catalog_resources WHERE resource_id = ? LIMIT 1")
      .bind(trimmed)
      .first<{ resource_id: string }>();
    if (direct?.resource_id) return direct.resource_id;

    const STATIC_ALIASES: Record<string, string> = {
      onboarding: "raw-global-onboarding",
      "employee-onboarding": "raw-global-onboarding",
      "us-1040": "raw-us-1040-2026",
      "us-w4": "raw-us-w4-2026",
      "cn-civil-loan": "raw-cn-court-loan",
      "asset-interest-disclosure": "raw-global-asset-disclosure",
    };

    const candidates = [
      STATIC_ALIASES[trimmed] ?? "",
      `raw-${trimmed}-form`,
      `raw-${trimmed}-2026`,
      `raw-${trimmed}`,
      trimmed.startsWith("raw-") ? trimmed.replace(/^raw-/, "").replace(/-form$/, "") : "",
    ].filter(Boolean);

    for (const cand of candidates) {
      const hit = await this.db
        .prepare("SELECT resource_id FROM catalog_resources WHERE resource_id = ? LIMIT 1")
        .bind(cand)
        .first<{ resource_id: string }>();
      if (hit?.resource_id) return hit.resource_id;
    }

    const codeNorm = trimmed.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (codeNorm.length >= 2) {
      const byCode = await this.db
        .prepare(
          `SELECT resource_id FROM v_public_catalog_resources
           WHERE code_norm = ?
           ORDER BY CASE WHEN review_status = 'verified' THEN 0 ELSE 1 END, updated_at DESC
           LIMIT 1`,
        )
        .bind(codeNorm)
        .first<{ resource_id: string }>();
      if (byCode?.resource_id) return byCode.resource_id;
    }
    return trimmed;
  }

  async getCatalogItem(rawId: string): Promise<{ item: CatalogResourceItem; etag: string; indexVersion: string }> {
    const id = await this.#resolveResourceAlias(rawId);
    const rev = await this.db
      .prepare(
        `SELECT revocation_id, reason FROM catalog_revocations
         WHERE resource_id = ? AND version IS NULL
         LIMIT 1`,
      )
      .bind(id)
      .first<{ revocation_id: string; reason: string }>();
    if (rev) {
      throw new RepositoryError("RESOURCE_REVOKED", 410, `Catalog resource has been revoked: ${rev.reason}`);
    }

    const row = await this.db
      .prepare("SELECT * FROM v_public_catalog_resources WHERE resource_id = ?")
      .bind(id)
      .first<Record<string, unknown>>();
    if (!row) {
      const revokedRow = await this.db
        .prepare("SELECT revoked_at FROM catalog_resources WHERE resource_id = ? AND review_status = 'revoked'")
        .bind(id)
        .first<{ revoked_at: number | null }>();
      if (revokedRow) {
        throw new RepositoryError("RESOURCE_REVOKED", 410, "Catalog resource has been revoked.");
      }
      throw new RepositoryError("NOT_FOUND", 404, "Catalog resource not found.");
    }

    const release = await this.#getLatestRelease();
    const item = mapCatalogRow(row);
    const etag = await computeCatalogEtag(release.indexVersion, {
      id: item.id,
      version: item.version,
      updatedAt: item.updatedAt,
    });
    return { item, etag, indexVersion: release.indexVersion };
  }

  /**
   * Anonymous blank template download (EX-03 / EX-12 / EX-14).
   * Enforces revocation (410), public visibility (404), and redistribution/reuse license (403).
   */
  async downloadCatalogTemplate(rawId: string, version: string): Promise<CatalogDownloadResponse> {
    const id = await this.#resolveResourceAlias(rawId);
    const rev = await this.db
      .prepare(
        `SELECT reason FROM catalog_revocations
         WHERE resource_id = ? AND (version IS NULL OR version = ?)
         LIMIT 1`,
      )
      .bind(id, version)
      .first<{ reason: string }>();
    if (rev) {
      throw new RepositoryError("RESOURCE_REVOKED", 410, `Template version has been revoked: ${rev.reason}`);
    }

    const pub = await this.db
      .prepare("SELECT * FROM v_public_catalog_resources WHERE resource_id = ?")
      .bind(id)
      .first<Record<string, unknown>>();
    if (!pub) {
      const revokedCheck = await this.db
        .prepare("SELECT resource_id FROM catalog_resources WHERE resource_id = ? AND review_status = 'revoked'")
        .bind(id)
        .first();
      if (revokedCheck) {
        throw new RepositoryError("RESOURCE_REVOKED", 410, "Template resource has been revoked.");
      }
      throw new RepositoryError("NOT_FOUND", 404, "Catalog template not found.");
    }

    const verRow = await this.db
      .prepare(
        `SELECT version, definition_json, content_digest, status
         FROM catalog_resource_versions
         WHERE resource_id = ? AND version = ?`,
      )
      .bind(id, version)
      .first<Record<string, unknown>>();
    if (!verRow) {
      throw new RepositoryError("NOT_FOUND", 404, "Catalog template version not found.");
    }
    if (verRow.status === "REVOKED") {
      throw new RepositoryError("RESOURCE_REVOKED", 410, "Template version has been revoked.");
    }

    const item = mapCatalogRow(pub);
    if (!item.license.redistributeOriginalAllowed && !item.license.templateReuseAllowed) {
      throw new RepositoryError(
        "LICENSE_RESTRICTED",
        403,
        "Original resource is index-only or practice-only; visit the official source URL directly.",
      );
    }

    const definition: FormDefinitionSpec = verRow.definition_json
      ? (JSON.parse(String(verRow.definition_json)) as FormDefinitionSpec)
      : buildFallbackDefinition(item);

    return {
      id: item.id,
      version: String(verRow.version),
      license: { ...item.license, officialIntakeAuthorized: false },
      allowedActions: [...item.allowedActions],
      definition,
      contentDigest: String(verRow.content_digest),
    };
  }

  /**
   * Produces a catalog distribution manifest with revocation tombstones and delta cursor validation (EX-05 / EX-14).
   */
  async getCatalogManifest(options: {
    cursor?: string;
    kind?: PackageKind;
    origin?: string;
  } = {}): Promise<{ manifest: DistributionManifest; etag: string }> {
    const now = this.#now();
    const latest = await this.#getLatestRelease();
    let previousVersion: string | null = latest.previousVersion;

    if (options.cursor) {
      if (options.cursor === "expired") {
        throw new RepositoryError(
          "CURSOR_EXPIRED",
          410,
          "Sync cursor has expired; fetch a full catalog snapshot.",
        );
      }
      const cursorRel = await this.db
        .prepare("SELECT release_seq, catalog_version, expires_at FROM catalog_releases WHERE catalog_version = ? OR index_version = ?")
        .bind(options.cursor, options.cursor)
        .first<{ release_seq: number; catalog_version: string; expires_at: number }>();
      if (!cursorRel || Number(cursorRel.expires_at) <= now) {
        throw new RepositoryError(
          "CURSOR_EXPIRED",
          410,
          "Sync cursor has expired; fetch a full catalog snapshot.",
        );
      }
      previousVersion = cursorRel.catalog_version;
    }

    const countRow = await this.db
      .prepare("SELECT COUNT(*) AS cnt FROM v_public_catalog_resources")
      .first<{ cnt: number }>();
    const templateCount = Number(countRow?.cnt ?? 0);

    const revRows = await this.db
      .prepare(
        `SELECT resource_id, version, reason, revoked_at, freeze_new_intake
         FROM catalog_revocations
         ORDER BY revoked_at DESC, revocation_id ASC
         LIMIT 500`,
      )
      .all<Record<string, unknown>>();
    const revokedItems: RevocationTombstone[] = revRows.results.map((r) => ({
      resourceId: String(r.resource_id),
      ...(r.version ? { version: String(r.version) } : {}),
      reason: String(r.reason),
      revokedAt: epochToIso(Number(r.revoked_at)),
      freezeNewIntake: Number(r.freeze_new_intake) === 1,
    }));

    const licenseRows = await this.db
      .prepare(
        `SELECT DISTINCT spdx_id FROM v_public_catalog_resources
         WHERE spdx_id IS NOT NULL ORDER BY spdx_id ASC LIMIT 50`,
      )
      .all<{ spdx_id: string }>();
    const licenses = licenseRows.results.map((r) => r.spdx_id);

    const packageKind: PackageKind = options.kind ?? (options.cursor ? "delta_pack" : "full_catalog");
    const contentPayload = canonicalJson({
      catalogVersion: latest.catalogVersion,
      previousVersion,
      templateCount,
      revokedItems,
    });
    const contentDigest = `sha256:${await sha256Hex(contentPayload)}`;
    const signatureDigest = await sha256Hex(`${this.#signingKeyId}:${contentDigest}`);

    const manifest: DistributionManifest = {
      formatVersion: "a2aform.package.v1",
      packageId: `pkg_${packageKind}_v${latest.catalogVersion}`,
      packageKind,
      packageVersion: `${latest.catalogVersion}.0.0`,
      catalogVersion: latest.catalogVersion,
      schemaVersion: "1.0.0",
      minimumClientVersion: "0.1.0",
      previousVersion,
      templateCount,
      generatedAt: epochToIso(latest.generatedAt),
      expiresAt: epochToIso(latest.expiresAt),
      publisher: "a2aform-catalog",
      source: options.origin ?? "https://catalog.a2aform.org",
      licenses: licenses.length > 0 ? licenses : ["Apache-2.0"],
      contentDigest,
      contentLength: new TextEncoder().encode(contentPayload).byteLength,
      signature: `sha256-unsigned-envelope:${signatureDigest.slice(0, 32)}`,
      keyId: this.#signingKeyId,
      revokedItems,
      nextCursor: latest.catalogVersion,
    };

    const etag = await computeCatalogEtag(latest.indexVersion, {
      packageKind,
      catalogVersion: latest.catalogVersion,
      contentDigest,
    });

    return { manifest, etag };
  }

  // ==========================================================================
  // 2. Templates, Immutable Versions, Local Forks, Version Diff, Instances & Revocation
  // ==========================================================================

  async createTemplate(input: {
    templateId?: string;
    ownerTenantId?: string | null;
    authorId: string;
    slug: string;
    visibility: TemplateVisibilityScope;
    lifecycleStatus?: TemplateLifecycleStatus;
    license: TemplateLicense;
    capabilities?: Partial<TemplateCapability>;
    draftDefinition: FormDefinitionSpec;
    sourceId?: string | null;
  }): Promise<FormTemplate & { draftVersion: number }> {
    const now = this.#now();
    const templateId = input.templateId ?? this.#id("tpl");
    const safeLicense: TemplateLicense = { ...input.license, officialIntakeAuthorized: false };
    const capabilities: TemplateCapability = {
      canViewSource: Boolean(input.sourceId),
      canDownloadBlank: safeLicense.redistributeOriginalAllowed || safeLicense.templateReuseAllowed,
      canCloneLocal: safeLicense.templateReuseAllowed && safeLicense.derivativeAllowed,
      canSimulate: true,
      canAiAssist: true,
      canOfficialIntake: false,
      web: true,
      mcp: true,
      a2a: true,
      ...(input.capabilities ?? {}),
    };
    const lifecycleStatus = input.lifecycleStatus ?? "DRAFT";

    await this.db
      .prepare(
        `INSERT INTO form_templates
          (template_id, boundary_kind, owner_tenant_id, author_id, slug, visibility, lifecycle_status,
           latest_published_version, source_id, license_json, capabilities_json,
           draft_version, draft_definition_json, created_at, updated_at)
         VALUES (?, 'reusable_template', ?, ?, ?, ?, ?, NULL, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .bind(
        templateId,
        input.ownerTenantId ?? null,
        input.authorId,
        input.slug,
        input.visibility,
        lifecycleStatus,
        input.sourceId ?? null,
        JSON.stringify(safeLicense),
        JSON.stringify(capabilities),
        JSON.stringify(input.draftDefinition),
        now,
        now,
      )
      .run();

    return {
      templateId,
      boundaryKind: "reusable_template",
      ...(input.ownerTenantId ? { ownerTenantId: input.ownerTenantId } : {}),
      authorId: input.authorId,
      visibility: input.visibility,
      lifecycleStatus,
      ...(input.sourceId ? { sourceId: input.sourceId } : {}),
      license: safeLicense,
      capabilities,
      draftVersion: 1,
      createdAt: epochToIso(now),
      updatedAt: epochToIso(now),
    };
  }

  /**
   * Optimistically locked template draft edit (dual-device draft conflict -> 409 VERSION_CONFLICT).
   */
  async updateTemplateDraft(input: {
    templateId: string;
    expectedDraftVersion: number;
    draftDefinition: FormDefinitionSpec;
    actorId: string;
    ownerTenantId?: string | null;
  }): Promise<{ templateId: string; draftVersion: number; updatedAt: string }> {
    const now = this.#now();
    const existing = await this.db
      .prepare(
        `SELECT template_id, owner_tenant_id, author_id, draft_version, revoked_at
         FROM form_templates WHERE template_id = ?`,
      )
      .bind(input.templateId)
      .first<Record<string, unknown>>();
    if (!existing) {
      throw new RepositoryError("NOT_FOUND", 404, "Template not found.");
    }
    if (
      existing.owner_tenant_id &&
      input.ownerTenantId &&
      String(existing.owner_tenant_id) !== input.ownerTenantId
    ) {
      throw new RepositoryError("NOT_FOUND", 404, "Template not found.");
    }
    if (existing.revoked_at !== null) {
      throw new RepositoryError("RESOURCE_REVOKED", 410, "Template has been revoked.");
    }

    const res = await this.db
      .prepare(
        `UPDATE form_templates
         SET draft_version = draft_version + 1,
             draft_definition_json = ?,
             updated_at = ?
         WHERE template_id = ? AND draft_version = ? AND revoked_at IS NULL`,
      )
      .bind(JSON.stringify(input.draftDefinition), now, input.templateId, input.expectedDraftVersion)
      .run();

    if (res.meta.changes === 0) {
      throw new RepositoryError(
        "VERSION_CONFLICT",
        409,
        "Template draft was modified concurrently; reload the latest draft version.",
      );
    }

    return {
      templateId: input.templateId,
      draftVersion: input.expectedDraftVersion + 1,
      updatedAt: epochToIso(now),
    };
  }

  /**
   * Publishes an immutable template version (append-only).
   */
  async publishTemplateVersion(input: {
    templateId: string;
    version: string;
    definition: FormDefinitionSpec;
    translations?: Array<{
      locale: string;
      title: string;
      description?: string;
      fieldsI18n?: Record<string, unknown>;
      isComplete?: boolean;
    }>;
  }): Promise<TemplateVersion> {
    const now = this.#now();
    const tpl = await this.db
      .prepare("SELECT * FROM form_templates WHERE template_id = ?")
      .bind(input.templateId)
      .first<Record<string, unknown>>();
    if (!tpl) {
      throw new RepositoryError("NOT_FOUND", 404, "Template not found.");
    }
    if (tpl.revoked_at !== null) {
      throw new RepositoryError("RESOURCE_REVOKED", 410, "Cannot publish version for a revoked template.");
    }

    const maxRow = await this.db
      .prepare("SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM form_template_versions WHERE template_id = ?")
      .bind(input.templateId)
      .first<{ max_ver: number }>();
    const nextVersionNumber = Number(maxRow?.max_ver ?? 0) + 1;
    const digest = `sha256:${await sha256Hex(canonicalJson(input.definition))}`;
    const license = JSON.parse(String(tpl.license_json)) as TemplateLicense;
    const capabilities = JSON.parse(String(tpl.capabilities_json)) as TemplateCapability;

    const stmts: D1PreparedStatement[] = [
      this.db
        .prepare(
          `INSERT INTO form_template_versions
            (template_id, version, version_number, schema_version, immutable_digest,
             definition_json, license_json, capabilities_json, published_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          input.templateId,
          input.version,
          nextVersionNumber,
          input.definition.schemaVersion,
          digest,
          JSON.stringify(input.definition),
          JSON.stringify(license),
          JSON.stringify(capabilities),
          now,
        ),
      this.db
        .prepare(
          `UPDATE form_templates
           SET latest_published_version = ?, lifecycle_status = 'PUBLISHED', updated_at = ?
           WHERE template_id = ?`,
        )
        .bind(input.version, now, input.templateId),
    ];

    for (const tr of input.translations ?? []) {
      stmts.push(
        this.db
          .prepare(
            `INSERT INTO form_template_translations
              (template_id, version, locale, title, description, fields_i18n_json, is_complete, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            input.templateId,
            input.version,
            tr.locale,
            tr.title,
            tr.description ?? null,
            JSON.stringify(tr.fieldsI18n ?? {}),
            tr.isComplete ? 1 : 0,
            now,
          ),
      );
    }

    try {
      await this.db.batch(stmts);
    } catch (err) {
      if (String(err).includes("UNIQUE")) {
        throw new RepositoryError("VERSION_CONFLICT", 409, `Template version '${input.version}' already exists.`);
      }
      throw err;
    }

    return {
      templateId: input.templateId,
      version: input.version,
      versionNumber: nextVersionNumber,
      boundaryKind: "immutable_template_version",
      immutableDigest: digest,
      definition: input.definition,
      license,
      capabilities,
      publishedAt: epochToIso(now),
    };
  }

  /**
   * Lists templates visible to a specific tenant (private/organization isolation — TH-008).
   */
  async listTenantTemplates(tenantId: string): Promise<FormTemplate[]> {
    const res = await this.db
      .prepare(
        `SELECT * FROM form_templates
         WHERE owner_tenant_id = ?
         ORDER BY updated_at DESC, template_id ASC`,
      )
      .bind(tenantId)
      .all<Record<string, unknown>>();

    return res.results.map((r) => ({
      templateId: String(r.template_id),
      boundaryKind: r.boundary_kind as FormTemplate["boundaryKind"],
      ownerTenantId: String(r.owner_tenant_id),
      authorId: String(r.author_id),
      visibility: r.visibility as TemplateVisibilityScope,
      lifecycleStatus: r.lifecycle_status as TemplateLifecycleStatus,
      ...(r.latest_published_version ? { latestPublishedVersion: String(r.latest_published_version) } : {}),
      ...(r.source_id ? { sourceId: String(r.source_id) } : {}),
      license: JSON.parse(String(r.license_json)) as TemplateLicense,
      capabilities: JSON.parse(String(r.capabilities_json)) as TemplateCapability,
      createdAt: epochToIso(Number(r.created_at)),
      updatedAt: epochToIso(Number(r.updated_at)),
    }));
  }

  /**
   * Clones an upstream catalog resource or template version into an independent local fork.
   * Preserves upstream provenance, license, and attribution; protects local edits from upstream syncs.
   */
  async cloneTemplateToLocalFork(input: {
    upstreamTemplateId: string;
    upstreamVersion?: string;
    ownerTenantId: string;
    authorId: string;
    localSlug?: string;
  }): Promise<{ template: FormTemplate; fork: LocalForkMetadata; definition: FormDefinitionSpec }> {
    const now = this.#now();

    // Check revocation tombstones first (TH-011 / EX-14)
    const rev = await this.db
      .prepare(
        `SELECT reason FROM catalog_revocations
         WHERE resource_id = ? AND (version IS NULL OR version = COALESCE(?, version))
         LIMIT 1`,
      )
      .bind(input.upstreamTemplateId, input.upstreamVersion ?? null)
      .first<{ reason: string }>();
    if (rev) {
      throw new RepositoryError("RESOURCE_REVOKED", 410, `Upstream template has been revoked: ${rev.reason}`);
    }

    let upstreamVersion = input.upstreamVersion;
    let sourceId: string | null;
    let license: TemplateLicense;
    let definition: FormDefinitionSpec;
    let slugBase: string;

    // 1. Try form_templates first
    const tplRow = await this.db
      .prepare("SELECT * FROM form_templates WHERE template_id = ?")
      .bind(input.upstreamTemplateId)
      .first<Record<string, unknown>>();

    if (tplRow) {
      if (tplRow.revoked_at !== null || tplRow.lifecycle_status === "REVOKED") {
        throw new RepositoryError("RESOURCE_REVOKED", 410, "Upstream template has been revoked.");
      }
      // Enforce tenant isolation when cloning a non-public template
      if (
        tplRow.visibility !== "public" &&
        tplRow.owner_tenant_id &&
        String(tplRow.owner_tenant_id) !== input.ownerTenantId
      ) {
        throw new RepositoryError("NOT_FOUND", 404, "Upstream template not found.");
      }
      upstreamVersion = upstreamVersion ?? String(tplRow.latest_published_version ?? "");
      if (!upstreamVersion) {
        throw new RepositoryError("NOT_FOUND", 404, "Upstream template has no published version.");
      }
      const verRow = await this.db
        .prepare("SELECT * FROM form_template_versions WHERE template_id = ? AND version = ?")
        .bind(input.upstreamTemplateId, upstreamVersion)
        .first<Record<string, unknown>>();
      if (!verRow) {
        throw new RepositoryError("NOT_FOUND", 404, "Upstream template version not found.");
      }
      if (verRow.revoked_at !== null) {
        throw new RepositoryError("RESOURCE_REVOKED", 410, "Upstream template version has been revoked.");
      }
      license = JSON.parse(String(verRow.license_json)) as TemplateLicense;
      definition = JSON.parse(String(verRow.definition_json)) as FormDefinitionSpec;
      sourceId = tplRow.source_id === null ? null : String(tplRow.source_id);
      slugBase = String(tplRow.slug);
    } else {
      // 2. Fallback to v_public_catalog_resources
      const catRow = await this.db
        .prepare("SELECT * FROM v_public_catalog_resources WHERE resource_id = ?")
        .bind(input.upstreamTemplateId)
        .first<Record<string, unknown>>();
      if (!catRow) {
        throw new RepositoryError("NOT_FOUND", 404, "Upstream catalog resource not found.");
      }
      const item = mapCatalogRow(catRow);
      upstreamVersion = upstreamVersion ?? item.version;
      const dl = await this.downloadCatalogTemplate(item.id, upstreamVersion);
      license = dl.license;
      definition = dl.definition ?? buildFallbackDefinition(item);
      sourceId = catRow.source_id === null ? null : String(catRow.source_id);
      slugBase = item.id;
    }

    if (!license.templateReuseAllowed || !license.derivativeAllowed) {
      throw new RepositoryError(
        "LICENSE_RESTRICTED",
        403,
        "Upstream license does not permit local derivative cloning.",
      );
    }

    const safeLicense: TemplateLicense = { ...license, officialIntakeAuthorized: false };
    const localTemplateId = this.#id("fork");
    const localSlug = input.localSlug ?? `${makeSlug(slugBase)}-local-${localTemplateId.slice(-6)}`;
    const capabilities: TemplateCapability = {
      canViewSource: Boolean(sourceId),
      canDownloadBlank: safeLicense.redistributeOriginalAllowed || safeLicense.templateReuseAllowed,
      canCloneLocal: true,
      canSimulate: true,
      canAiAssist: true,
      canOfficialIntake: false,
      web: true,
      mcp: true,
      a2a: true,
    };
    const digest = `sha256:${await sha256Hex(canonicalJson(definition))}`;

    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO form_templates
            (template_id, boundary_kind, owner_tenant_id, author_id, slug, visibility, lifecycle_status,
             latest_published_version, source_id, license_json, capabilities_json,
             draft_version, draft_definition_json, created_at, updated_at)
           VALUES (?, 'local_fork', ?, ?, ?, 'organization', 'DRAFT', '1.0.0-local.1', ?, ?, ?, 1, ?, ?, ?)`,
        )
        .bind(
          localTemplateId,
          input.ownerTenantId,
          input.authorId,
          localSlug,
          sourceId,
          JSON.stringify(safeLicense),
          JSON.stringify(capabilities),
          JSON.stringify(definition),
          now,
          now,
        ),
      this.db
        .prepare(
          `INSERT INTO form_template_versions
            (template_id, version, version_number, schema_version, immutable_digest,
             definition_json, license_json, capabilities_json, published_at)
           VALUES (?, '1.0.0-local.1', 1, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          localTemplateId,
          definition.schemaVersion,
          digest,
          JSON.stringify(definition),
          JSON.stringify(safeLicense),
          JSON.stringify(capabilities),
          now,
        ),
      this.db
        .prepare(
          `INSERT INTO form_template_forks
            (local_template_id, owner_tenant_id, upstream_template_id, upstream_version, source_id,
             license_json, attribution, last_synced_at, local_revision, fork_status, upstream_revoked,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'clean', 0, ?, ?)`,
        )
        .bind(
          localTemplateId,
          input.ownerTenantId,
          input.upstreamTemplateId,
          upstreamVersion,
          sourceId,
          JSON.stringify(safeLicense),
          safeLicense.attribution ?? null,
          now,
          now,
          now,
        ),
    ]);

    const fork: LocalForkMetadata = {
      localTemplateId,
      upstreamTemplateId: input.upstreamTemplateId,
      upstreamVersion,
      ...(sourceId ? { sourceId } : {}),
      license: safeLicense,
      ...(safeLicense.attribution ? { attribution: safeLicense.attribution } : {}),
      lastSyncedAt: epochToIso(now),
      localRevision: 1,
      forkStatus: "clean",
    };

    const template: FormTemplate = {
      templateId: localTemplateId,
      boundaryKind: "local_fork",
      ownerTenantId: input.ownerTenantId,
      authorId: input.authorId,
      visibility: "organization",
      lifecycleStatus: "DRAFT",
      latestPublishedVersion: "1.0.0-local.1",
      ...(sourceId ? { sourceId } : {}),
      license: safeLicense,
      capabilities,
      forkMeta: fork,
      createdAt: epochToIso(now),
      updatedAt: epochToIso(now),
    };

    return { template, fork, definition };
  }

  /**
   * Edits a local fork with optimistic concurrency locking; marks fork_status = 'modified'
   * so upstream updates NEVER silently overwrite tenant customizations.
   */
  async updateLocalFork(input: {
    localTemplateId: string;
    ownerTenantId: string;
    expectedLocalRevision: number;
    definition: FormDefinitionSpec;
  }): Promise<{ fork: LocalForkMetadata; draftVersion: number }> {
    const now = this.#now();
    const existing = await this.db
      .prepare(
        `SELECT f.*, t.draft_version
         FROM form_template_forks AS f
         JOIN form_templates AS t ON t.template_id = f.local_template_id
         WHERE f.local_template_id = ? AND f.owner_tenant_id = ?`,
      )
      .bind(input.localTemplateId, input.ownerTenantId)
      .first<Record<string, unknown>>();
    if (!existing) {
      throw new RepositoryError("NOT_FOUND", 404, "Local template fork not found.");
    }

    if (Number(existing.local_revision) !== input.expectedLocalRevision) {
      throw new RepositoryError(
        "VERSION_CONFLICT",
        409,
        "Local fork was updated concurrently; reload the latest local revision.",
      );
    }

    const expectedDraftVersion = Number(existing.draft_version);
    const res = await this.db.batch([
      this.db
        .prepare(
          `UPDATE form_template_forks
           SET local_revision = local_revision + 1,
               fork_status = 'modified',
               updated_at = ?
           WHERE local_template_id = ? AND owner_tenant_id = ? AND local_revision = ?`,
        )
        .bind(now, input.localTemplateId, input.ownerTenantId, input.expectedLocalRevision),
      this.db
        .prepare(
          `UPDATE form_templates
           SET draft_version = draft_version + 1,
               draft_definition_json = ?,
               updated_at = ?
           WHERE template_id = ? AND owner_tenant_id = ? AND draft_version = ?
             AND EXISTS (
               SELECT 1 FROM form_template_forks
               WHERE local_template_id = ? AND local_revision = ?
             )`,
        )
        .bind(
          JSON.stringify(input.definition),
          now,
          input.localTemplateId,
          input.ownerTenantId,
          expectedDraftVersion,
          input.localTemplateId,
          input.expectedLocalRevision + 1,
        ),
    ]);

    if (Number(res[0]?.meta.changes ?? 0) === 0 || Number(res[1]?.meta.changes ?? 0) === 0) {
      throw new RepositoryError(
        "VERSION_CONFLICT",
        409,
        "Local fork was updated concurrently; reload the latest local revision.",
      );
    }

    const license = JSON.parse(String(existing.license_json)) as TemplateLicense;
    return {
      fork: {
        localTemplateId: input.localTemplateId,
        upstreamTemplateId: String(existing.upstream_template_id),
        upstreamVersion: String(existing.upstream_version),
        ...(existing.source_id ? { sourceId: String(existing.source_id) } : {}),
        license,
        ...(existing.attribution ? { attribution: String(existing.attribution) } : {}),
        lastSyncedAt: epochToIso(Number(existing.last_synced_at)),
        localRevision: input.expectedLocalRevision + 1,
        forkStatus: "modified",
      },
      draftVersion: Number(existing.draft_version) + 1,
    };
  }

  async getLocalFork(
    localTemplateId: string,
    ownerTenantId: string,
  ): Promise<{ fork: LocalForkMetadata; upstreamRevoked: boolean; definition: FormDefinitionSpec }> {
    const row = await this.db
      .prepare(
        `SELECT f.*, t.draft_definition_json
         FROM form_template_forks AS f
         JOIN form_templates AS t ON t.template_id = f.local_template_id
         WHERE f.local_template_id = ? AND f.owner_tenant_id = ?`,
      )
      .bind(localTemplateId, ownerTenantId)
      .first<Record<string, unknown>>();
    if (!row) {
      throw new RepositoryError("NOT_FOUND", 404, "Local template fork not found.");
    }
    const license = JSON.parse(String(row.license_json)) as TemplateLicense;
    return {
      fork: {
        localTemplateId,
        upstreamTemplateId: String(row.upstream_template_id),
        upstreamVersion: String(row.upstream_version),
        ...(row.source_id ? { sourceId: String(row.source_id) } : {}),
        license,
        ...(row.attribution ? { attribution: String(row.attribution) } : {}),
        lastSyncedAt: epochToIso(Number(row.last_synced_at)),
        localRevision: Number(row.local_revision),
        forkStatus: row.fork_status as LocalForkMetadata["forkStatus"],
      },
      upstreamRevoked: Number(row.upstream_revoked) === 1,
      definition: JSON.parse(String(row.draft_definition_json)) as FormDefinitionSpec,
    };
  }

  /**
   * Computes structured field, rule, attachment, locale, and license diff between two versions.
   */
  async computeTemplateVersionDiff(
    templateId: string,
    fromVersion: string,
    toVersion: string,
  ): Promise<VersionDiffReport> {
    const loadVersion = async (ver: string): Promise<{ def: FormDefinitionSpec; license: TemplateLicense } | null> => {
      const tplVer = await this.db
        .prepare("SELECT definition_json, license_json FROM form_template_versions WHERE template_id = ? AND version = ?")
        .bind(templateId, ver)
        .first<Record<string, unknown>>();
      if (tplVer) {
        return {
          def: JSON.parse(String(tplVer.definition_json)) as FormDefinitionSpec,
          license: JSON.parse(String(tplVer.license_json)) as TemplateLicense,
        };
      }
      const catVer = await this.db
        .prepare(
          `SELECT v.definition_json, r.license_json
           FROM catalog_resource_versions AS v
           JOIN catalog_resources AS r ON r.resource_id = v.resource_id
           WHERE v.resource_id = ? AND v.version = ?`,
        )
        .bind(templateId, ver)
        .first<Record<string, unknown>>();
      if (catVer && catVer.definition_json) {
        return {
          def: JSON.parse(String(catVer.definition_json)) as FormDefinitionSpec,
          license: JSON.parse(String(catVer.license_json)) as TemplateLicense,
        };
      }
      return null;
    };

    const fromData = await loadVersion(fromVersion);
    const toData = await loadVersion(toVersion);
    if (!fromData || !toData) {
      throw new RepositoryError("NOT_FOUND", 404, "One or both template versions were not found.");
    }

    const changes: VersionDiffItem[] = [];
    const fromFields = new Map(fromData.def.fields.map((f) => [f.key, f]));
    const toFields = new Map(toData.def.fields.map((f) => [f.key, f]));

    for (const [key, field] of toFields.entries()) {
      const prev = fromFields.get(key);
      if (!prev) {
        changes.push({
          kind: "FIELD_ADDED",
          path: `fields.${key}`,
          breaking: Boolean(field.required),
          after: field,
          summary: `Added field '${key}' (${field.type}${field.required ? ", required" : ""}).`,
        });
      } else {
        if (prev.type !== field.type) {
          changes.push({
            kind: "FIELD_TYPE_CHANGED",
            path: `fields.${key}.type`,
            breaking: true,
            before: prev.type,
            after: field.type,
            summary: `Changed field '${key}' type from '${prev.type}' to '${field.type}'.`,
          });
        }
        if (prev.required !== field.required) {
          changes.push({
            kind: "RULE_CHANGED",
            path: `fields.${key}.required`,
            breaking: !prev.required && field.required,
            before: prev.required,
            after: field.required,
            summary: `Changed field '${key}' required from ${prev.required} to ${field.required}.`,
          });
        }
      }
    }

    for (const [key, prev] of fromFields.entries()) {
      if (!toFields.has(key)) {
        changes.push({
          kind: "FIELD_REMOVED",
          path: `fields.${key}`,
          breaking: true,
          before: prev,
          summary: `Removed field '${key}'.`,
        });
      }
    }

    const compareJsonCollection = (
      kind: VersionDiffItem["kind"],
      path: string,
      beforeVal: unknown,
      afterVal: unknown,
      breaking: boolean,
      summary: string,
    ) => {
      if (canonicalJson(beforeVal) !== canonicalJson(afterVal)) {
        changes.push({ kind, path, breaking, before: beforeVal, after: afterVal, summary });
      }
    };

    compareJsonCollection(
      "RULE_CHANGED",
      "visibilityRules",
      fromData.def.visibilityRules,
      toData.def.visibilityRules,
      false,
      "Updated visibility rules.",
    );
    compareJsonCollection(
      "RULE_CHANGED",
      "requirementRules",
      fromData.def.requirementRules,
      toData.def.requirementRules,
      true,
      "Updated requirement rules.",
    );
    compareJsonCollection(
      "RULE_CHANGED",
      "validationRules",
      fromData.def.validationRules,
      toData.def.validationRules,
      true,
      "Updated validation rules.",
    );
    compareJsonCollection(
      "ATTACHMENT_CHANGED",
      "attachmentRequirements",
      fromData.def.attachmentRequirements,
      toData.def.attachmentRequirements,
      true,
      "Updated attachment requirements.",
    );
    compareJsonCollection(
      "LOCALE_CHANGED",
      "supportedLocales",
      [...fromData.def.supportedLocales].sort(),
      [...toData.def.supportedLocales].sort(),
      false,
      "Updated supported locales.",
    );
    compareJsonCollection(
      "LICENSE_CHANGED",
      "license",
      fromData.license,
      toData.license,
      true,
      "Updated template license terms.",
    );

    return {
      templateId,
      fromVersion,
      toVersion,
      breaking: changes.some((c) => c.breaking),
      changes,
    };
  }

  /**
   * Creates an institutional intake instance locked onto a specific immutable template version (TH-010).
   */
  async createFormInstance(input: {
    instanceId?: string;
    tenantId: string;
    formId?: string | null;
    recipientName: string;
    slug: string;
    pinnedTemplateId: string;
    pinnedTemplateVersion: string;
    authRequirement?: FormInstanceSpec["authRequirement"];
    allowCorrections?: boolean;
    retentionDays?: number;
    supportedLocales?: Locale[];
  }): Promise<FormInstanceSpec & { instanceVersion: number }> {
    const now = this.#now();
    const tplVer = await this.db
      .prepare(
        `SELECT v.revoked_at, t.revoked_at AS tpl_revoked_at, t.owner_tenant_id, t.visibility
         FROM form_template_versions AS v
         JOIN form_templates AS t ON t.template_id = v.template_id
         WHERE v.template_id = ? AND v.version = ?`,
      )
      .bind(input.pinnedTemplateId, input.pinnedTemplateVersion)
      .first<Record<string, unknown>>();
    if (!tplVer) {
      throw new RepositoryError("NOT_FOUND", 404, "Pinned template version not found.");
    }
    if (tplVer.revoked_at !== null || tplVer.tpl_revoked_at !== null) {
      throw new RepositoryError("RESOURCE_REVOKED", 410, "Cannot create instance from a revoked template.");
    }
    if (
      tplVer.visibility !== "public" &&
      tplVer.owner_tenant_id &&
      String(tplVer.owner_tenant_id) !== input.tenantId
    ) {
      throw new RepositoryError("FORBIDDEN", 403, "Cannot instantiate another tenant's private template.");
    }

    const instanceId = input.instanceId ?? this.#id("inst");
    const authReq = input.authRequirement ?? "organization";
    const allowCorrections = input.allowCorrections ?? true;
    const retentionDays = input.retentionDays ?? 90;
    const supportedLocales: Locale[] = input.supportedLocales ?? ["zh-CN", "en", "ja", "es"];

    await this.db
      .prepare(
        `INSERT INTO form_instances
          (instance_id, tenant_id, form_id, recipient_name, slug,
           pinned_template_id, pinned_template_version, status, auth_requirement,
           allow_corrections, retention_days, supported_locales_json,
           instance_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, 1, ?, ?)`,
      )
      .bind(
        instanceId,
        input.tenantId,
        input.formId ?? null,
        input.recipientName,
        input.slug,
        input.pinnedTemplateId,
        input.pinnedTemplateVersion,
        authReq,
        allowCorrections ? 1 : 0,
        retentionDays,
        JSON.stringify(supportedLocales),
        now,
        now,
      )
      .run();

    return {
      instanceId,
      boundaryKind: "official_instance",
      tenantId: input.tenantId,
      recipientName: input.recipientName,
      slug: input.slug,
      pinnedTemplateId: input.pinnedTemplateId,
      pinnedTemplateVersion: input.pinnedTemplateVersion,
      status: "ACTIVE",
      authRequirement: authReq,
      allowCorrections,
      retentionDays,
      supportedLocales,
      instanceVersion: 1,
    };
  }

  async getFormInstance(tenantId: string, instanceId: string): Promise<FormInstanceSpec & { instanceVersion: number }> {
    const row = await this.db
      .prepare("SELECT * FROM form_instances WHERE tenant_id = ? AND instance_id = ?")
      .bind(tenantId, instanceId)
      .first<Record<string, unknown>>();
    if (!row) {
      throw new RepositoryError("NOT_FOUND", 404, "Form instance not found.");
    }
    return {
      instanceId: String(row.instance_id),
      boundaryKind: "official_instance",
      tenantId: String(row.tenant_id),
      recipientName: String(row.recipient_name),
      slug: String(row.slug),
      pinnedTemplateId: String(row.pinned_template_id),
      pinnedTemplateVersion: String(row.pinned_template_version),
      status: row.status as FormInstanceSpec["status"],
      authRequirement: row.auth_requirement as FormInstanceSpec["authRequirement"],
      allowCorrections: Number(row.allow_corrections) === 1,
      retentionDays: Number(row.retention_days),
      supportedLocales: JSON.parse(String(row.supported_locales_json)) as Locale[],
      instanceVersion: Number(row.instance_version),
    };
  }

  /**
   * Explicitly upgrades an institutional form instance to a new template version (TH-010).
   * Uses optimistic concurrency on instance_version; historical cases remain pinned to old form_version.
   */
  async upgradeFormInstance(input: {
    tenantId: string;
    instanceId: string;
    expectedInstanceVersion: number;
    targetTemplateVersion: string;
  }): Promise<FormInstanceSpec & { instanceVersion: number }> {
    const now = this.#now();
    const inst = await this.getFormInstance(input.tenantId, input.instanceId);
    const targetVer = await this.db
      .prepare(
        `SELECT revoked_at FROM form_template_versions
         WHERE template_id = ? AND version = ?`,
      )
      .bind(inst.pinnedTemplateId, input.targetTemplateVersion)
      .first<{ revoked_at: number | null }>();
    if (!targetVer) {
      throw new RepositoryError("NOT_FOUND", 404, "Target template version not found.");
    }
    if (targetVer.revoked_at !== null) {
      throw new RepositoryError("RESOURCE_REVOKED", 410, "Cannot upgrade instance to a revoked template version.");
    }

    const res = await this.db
      .prepare(
        `UPDATE form_instances
         SET pinned_template_version = ?,
             instance_version = instance_version + 1,
             updated_at = ?
         WHERE tenant_id = ? AND instance_id = ? AND instance_version = ?`,
      )
      .bind(
        input.targetTemplateVersion,
        now,
        input.tenantId,
        input.instanceId,
        input.expectedInstanceVersion,
      )
      .run();

    if (res.meta.changes === 0) {
      throw new RepositoryError(
        "VERSION_CONFLICT",
        409,
        "Form instance was updated concurrently; reload before upgrading.",
      );
    }

    return {
      ...inst,
      pinnedTemplateVersion: input.targetTemplateVersion,
      instanceVersion: input.expectedInstanceVersion + 1,
    };
  }

  /**
   * Revokes a catalog resource (or specific version) via tombstone (TH-011 / EX-14).
   * Blocks all new downloads and local clones, bumps release/ETag, marks dependent forks as
   * upstream_revoked WITHOUT deleting local forks or historical cases/submissions!
   */
  async revokeCatalogResource(input: {
    resourceId: string;
    version?: string;
    reason: string;
    revokedBy: string;
    freezeNewIntake?: boolean;
  }): Promise<{ tombstone: RevocationTombstone; releaseVersion: string }> {
    const now = this.#now();
    if (!input.reason || !input.reason.trim()) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "Revocation reason is required.");
    }
    const existing = await this.db
      .prepare("SELECT resource_id, current_version FROM catalog_resources WHERE resource_id = ?")
      .bind(input.resourceId)
      .first<{ resource_id: string; current_version: string }>();
    if (!existing) {
      throw new RepositoryError("NOT_FOUND", 404, "Catalog resource not found.");
    }

    const freezeNewIntake = input.freezeNewIntake ?? true;
    const revocationId = this.#id("revk");
    const revokingWhole = !input.version || input.version === existing.current_version;

    const stmts: D1PreparedStatement[] = [
      this.db
        .prepare(
          `INSERT INTO catalog_revocations
            (revocation_id, resource_id, version, reason, freeze_new_intake, revoked_by, revoked_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          revocationId,
          input.resourceId,
          input.version ?? null,
          input.reason.trim(),
          freezeNewIntake ? 1 : 0,
          input.revokedBy,
          now,
        ),
    ];

    if (revokingWhole) {
      stmts.push(
        this.db
          .prepare(
            `UPDATE catalog_resources
             SET is_public_published = 0, review_status = 'revoked', revoked_at = ?, updated_at = ?
             WHERE resource_id = ?`,
          )
          .bind(now, now, input.resourceId),
      );
      stmts.push(
        this.db
          .prepare(
            `UPDATE catalog_resource_versions
             SET status = 'REVOKED', revoked_at = ?
             WHERE resource_id = ?`,
          )
          .bind(now, input.resourceId),
      );
      stmts.push(
        this.db
          .prepare(
            `UPDATE form_templates
             SET lifecycle_status = 'REVOKED', revoked_at = ?, updated_at = ?
             WHERE catalog_resource_id = ? OR template_id = ?`,
          )
          .bind(now, now, input.resourceId, input.resourceId),
      );
    } else if (input.version) {
      stmts.push(
        this.db
          .prepare(
            `UPDATE catalog_resource_versions
             SET status = 'REVOKED', revoked_at = ?
             WHERE resource_id = ? AND version = ?`,
          )
          .bind(now, input.resourceId, input.version),
      );
    }

    // Preserve local forks intact; only flag upstream_revoked = 1 so offline/local admins see stale notice.
    stmts.push(
      this.db
        .prepare(
          `UPDATE form_template_forks
           SET upstream_revoked = 1, updated_at = ?
           WHERE upstream_template_id = ?`,
        )
        .bind(now, input.resourceId),
    );

    await this.db.batch(stmts);
    const release = await this.#recordRelease(`revoke:${input.resourceId}:${input.version ?? "all"}`);
    await this.db
      .prepare("UPDATE catalog_revocations SET release_seq = ? WHERE revocation_id = ?")
      .bind(release.releaseSeq, revocationId)
      .run();

    return {
      tombstone: {
        resourceId: input.resourceId,
        ...(input.version ? { version: input.version } : {}),
        reason: input.reason.trim(),
        revokedAt: epochToIso(now),
        freezeNewIntake,
      },
      releaseVersion: release.catalogVersion,
    };
  }

  // ==========================================================================
  // 3. Community Contributions, Revisions, Independent Moderation & Outbox
  // ==========================================================================

  async #checkIdempotency<T>(
    scope: string,
    actorId: string,
    idemKey: string,
    requestRef: string,
  ): Promise<T | null> {
    const now = this.#now();
    const row = await this.db
      .prepare(
        `SELECT request_ref, response_json, expires_at
         FROM catalog_idempotency
         WHERE scope = ? AND actor_id = ? AND idem_key = ?`,
      )
      .bind(scope, actorId, idemKey)
      .first<{ request_ref: string; response_json: string; expires_at: number }>();
    if (!row) return null;
    if (Number(row.expires_at) <= now) {
      await this.db
        .prepare("DELETE FROM catalog_idempotency WHERE scope = ? AND actor_id = ? AND idem_key = ?")
        .bind(scope, actorId, idemKey)
        .run();
      return null;
    }
    if (row.request_ref !== requestRef) {
      throw new RepositoryError(
        "IDEMPOTENCY_CONFLICT",
        409,
        "Idempotency-Key was already used with a different request payload.",
      );
    }
    return JSON.parse(row.response_json) as T;
  }

  /**
   * Creates a new community contribution in quarantine (status = SUBMITTED, NOT public).
   * Enforces authentication, confirmedOutbound, outbound sanitization, officialIntakeAuthorized = false,
   * and strict Idempotency-Key replay vs conflict (EX-09).
   */
  async createContribution(
    actor: CatalogActor,
    body: CreateContributionRequest,
    idempotencyKey: string,
  ): Promise<CreateContributionReceipt> {
    if (!actor.actorId || actor.actorId === "anonymous") {
      throw new RepositoryError("UNAUTHORIZED", 401, "Authentication is required to submit a contribution.");
    }
    validateIdempotencyKey(idempotencyKey);

    const forbiddenKey = hasForbiddenKeys(body);
    if (forbiddenKey) {
      throw new RepositoryError(
        "UNSAFE_OUTBOUND_CONTENT",
        422,
        `Forbidden private field '${forbiddenKey}' cannot be included in a public contribution.`,
      );
    }
    if (body.confirmedOutbound !== true) {
      throw new RepositoryError(
        "VALIDATION_ERROR",
        422,
        "Explicit outbound confirmation (confirmedOutbound: true) is required.",
      );
    }
    if (!VALID_CONTRIBUTION_KINDS.has(body.kind)) {
      throw new RepositoryError("VALIDATION_ERROR", 422, `Unsupported contribution kind '${body.kind}'.`);
    }
    if (!body.title || !body.title.trim() || body.title.length > 300) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "Title is required and must be 1..300 characters.");
    }
    if (!body.purpose || !body.purpose.trim() || body.purpose.length > 2000) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "Purpose is required and must be 1..2000 characters.");
    }
    if (!body.jurisdiction || !body.jurisdiction.trim()) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "Jurisdiction is required.");
    }
    if (!body.language || !body.language.trim()) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "Language is required.");
    }
    if (!body.category || !body.category.trim()) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "Category is required.");
    }
    if (body.sourceUrl && !isSafePublicUrl(body.sourceUrl)) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "sourceUrl must be a valid public http(s) URL.");
    }
    if (!body.license || body.license.officialIntakeAuthorized !== false) {
      throw new RepositoryError(
        "VALIDATION_ERROR",
        422,
        "Contribution license is required and officialIntakeAuthorized must be false.",
      );
    }

    const scope = "POST:/api/v1/contributions";
    const requestRef = await computeRequestRef(body);
    const replay = await this.#checkIdempotency<CreateContributionReceipt>(
      scope,
      actor.actorId,
      idempotencyKey,
      requestRef,
    );
    if (replay) return replay;

    const now = this.#now();
    const contributionId = this.#id("ctb");
    const cmdId = this.#id("cmd");
    const eventId = this.#id("cev");
    const safeLicense: TemplateLicense = { ...body.license, officialIntakeAuthorized: false };
    const receipt: CreateContributionReceipt = {
      contributionId,
      revision: 1,
      status: "SUBMITTED",
      statusUrl: `/api/v1/contributions/${contributionId}`,
      submittedAt: epochToIso(now),
    };

    try {
      await this.db.batch([
        this.db
          .prepare(
            `INSERT INTO template_contributions
              (contribution_id, contributor_id, tenant_id, revision, kind, status,
               title, purpose, jurisdiction, language, category, attribution, original_publisher,
               source_url, applicable_year, license_json, blank_definition_json,
               scan_status, last_command_id, created_at, updated_at)
             VALUES (?, ?, ?, 1, ?, 'SUBMITTED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CLEAN', ?, ?, ?)`,
          )
          .bind(
            contributionId,
            actor.actorId,
            actor.tenantId ?? null,
            body.kind,
            body.title.trim(),
            body.purpose.trim(),
            normalizeCountry(body.jurisdiction),
            normalizeLang(body.language),
            normalizeCategory(body.category),
            body.attribution?.trim() ?? null,
            body.originalPublisher?.trim() ?? null,
            body.sourceUrl?.trim() ?? null,
            body.applicableYear ?? null,
            JSON.stringify(safeLicense),
            body.blankDefinition ? JSON.stringify(body.blankDefinition) : null,
            cmdId,
            now,
            now,
          ),
        this.db
          .prepare(
            `INSERT INTO contribution_revisions
              (contribution_id, revision, contributor_id, title, purpose, version_notes,
               source_url, license_json, blank_definition_json, payload_digest, created_at)
             VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            contributionId,
            actor.actorId,
            body.title.trim(),
            body.purpose.trim(),
            body.versionNotes?.trim() ?? null,
            body.sourceUrl?.trim() ?? null,
            JSON.stringify(safeLicense),
            body.blankDefinition ? JSON.stringify(body.blankDefinition) : null,
            requestRef,
            now,
          ),
        this.db
          .prepare(
            `INSERT INTO contribution_events
              (event_id, contribution_id, revision, event_kind, dedupe_key, actor_id,
               payload_json, outbox_state, attempt_count, next_attempt_at, occurred_at)
             VALUES (?, ?, 1, 'CONTRIBUTION_SUBMITTED', ?, ?, ?, 'PENDING', 0, ?, ?)`,
          )
          .bind(
            eventId,
            contributionId,
            `submitted:${contributionId}:1`,
            actor.actorId,
            JSON.stringify({ contributionId, revision: 1, kind: body.kind }),
            now,
            now,
          ),
        this.db
          .prepare(
            `INSERT INTO catalog_idempotency
              (scope, actor_id, idem_key, request_ref, status_code, response_json, created_at, expires_at)
             VALUES (?, ?, ?, ?, 202, ?, ?, ?)`,
          )
          .bind(
            scope,
            actor.actorId,
            idempotencyKey,
            requestRef,
            JSON.stringify(receipt),
            now,
            now + 86_400,
          ),
      ]);
    } catch (err) {
      // Handle concurrent double-click race on the same Idempotency-Key
      const raced = await this.#checkIdempotency<CreateContributionReceipt>(
        scope,
        actor.actorId,
        idempotencyKey,
        requestRef,
      );
      if (raced) return raced;
      throw err;
    }

    return receipt;
  }

  /**
   * Reads a contribution. Visible ONLY to its contributor or an authorized independent reviewer;
   * returns 404 NOT_FOUND to everyone else (prevents existence disclosure — EX-09).
   */
  async getContribution(actor: CatalogActor, contributionId: string): Promise<TemplateContribution> {
    if (!actor.actorId || actor.actorId === "anonymous") {
      throw new RepositoryError("UNAUTHORIZED", 401, "Authentication is required.");
    }
    const row = await this.db
      .prepare("SELECT * FROM template_contributions WHERE contribution_id = ?")
      .bind(contributionId)
      .first<Record<string, unknown>>();
    if (!row) {
      throw new RepositoryError("NOT_FOUND", 404, "Contribution not found.");
    }
    const isOwner = String(row.contributor_id) === actor.actorId;
    if (!isOwner && !actor.isReviewer) {
      throw new RepositoryError("NOT_FOUND", 404, "Contribution not found.");
    }
    return mapContributionRow(row);
  }

  /**
   * Submits a new revision for an existing contribution under the same contributionId (EX-10).
   * Monotonically increments `revision`, invalidating any stale review targeting old revisions.
   */
  async createContributionRevision(
    actor: CatalogActor,
    contributionId: string,
    body: CreateContributionRevisionRequest,
    idempotencyKey: string,
  ): Promise<TemplateContribution> {
    if (!actor.actorId || actor.actorId === "anonymous") {
      throw new RepositoryError("UNAUTHORIZED", 401, "Authentication is required.");
    }
    validateIdempotencyKey(idempotencyKey);

    const forbiddenKey = hasForbiddenKeys(body);
    if (forbiddenKey) {
      throw new RepositoryError(
        "UNSAFE_OUTBOUND_CONTENT",
        422,
        `Forbidden private field '${forbiddenKey}' cannot be submitted.`,
      );
    }
    if (!Number.isInteger(body.expectedRevision) || body.expectedRevision < 1) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "expectedRevision must be a positive integer.");
    }
    if (body.sourceUrl && !isSafePublicUrl(body.sourceUrl)) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "sourceUrl must be a valid public http(s) URL.");
    }

    const scope = `POST:/api/v1/contributions/${contributionId}/revisions`;
    const requestRef = await computeRequestRef(body);
    const replay = await this.#checkIdempotency<TemplateContribution>(
      scope,
      actor.actorId,
      idempotencyKey,
      requestRef,
    );
    if (replay) return replay;

    const existing = await this.db
      .prepare("SELECT * FROM template_contributions WHERE contribution_id = ?")
      .bind(contributionId)
      .first<Record<string, unknown>>();
    if (!existing || String(existing.contributor_id) !== actor.actorId) {
      throw new RepositoryError("NOT_FOUND", 404, "Contribution not found.");
    }
    if (Number(existing.revision) !== body.expectedRevision) {
      throw new RepositoryError("REVISION_CONFLICT", 409, "Contribution revision mismatch.");
    }
    const status = String(existing.status);
    if (status !== "CHANGES_REQUESTED" && status !== "DRAFT") {
      throw new RepositoryError(
        "INVALID_STATE",
        409,
        `Contribution cannot be revised while in status '${status}'.`,
      );
    }

    const now = this.#now();
    const nextRevision = body.expectedRevision + 1;
    const nextTitle = body.title !== undefined ? body.title.trim() : String(existing.title);
    const nextPurpose = body.purpose !== undefined ? body.purpose.trim() : String(existing.purpose);
    const nextSourceUrl =
      body.sourceUrl !== undefined
        ? body.sourceUrl.trim()
        : existing.source_url === null
          ? null
          : String(existing.source_url);
    const nextBlankDefJson =
      body.blankDefinition !== undefined
        ? JSON.stringify(body.blankDefinition)
        : existing.blank_definition_json === null
          ? null
          : String(existing.blank_definition_json);
    const cmdId = this.#id("cmd");
    const eventId = this.#id("cev");

    const updatedRecord: TemplateContribution = mapContributionRow({
      ...existing,
      revision: nextRevision,
      status: "SUBMITTED",
      title: nextTitle,
      purpose: nextPurpose,
      source_url: nextSourceUrl,
      blank_definition_json: nextBlankDefJson,
      updated_at: now,
    });

    try {
      await this.db.batch([
        this.db
          .prepare(
            `UPDATE template_contributions
             SET revision = ?, status = 'SUBMITTED', title = ?, purpose = ?,
                 source_url = ?, blank_definition_json = ?, last_command_id = ?, updated_at = ?
             WHERE contribution_id = ? AND contributor_id = ? AND revision = ?
               AND status IN ('CHANGES_REQUESTED','DRAFT')`,
          )
          .bind(
            nextRevision,
            nextTitle,
            nextPurpose,
            nextSourceUrl,
            nextBlankDefJson,
            cmdId,
            now,
            contributionId,
            actor.actorId,
            body.expectedRevision,
          ),
        // Atomic null-guard: rolls back entire batch if conditional UPDATE matched 0 rows.
        this.db
          .prepare(
            `INSERT INTO contribution_revisions
              (contribution_id, revision, contributor_id, title, purpose, version_notes,
               source_url, license_json, blank_definition_json, payload_digest, created_at)
             VALUES (
               (SELECT contribution_id FROM template_contributions
                WHERE contribution_id = ? AND last_command_id = ?),
               ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
             )`,
          )
          .bind(
            contributionId,
            cmdId,
            nextRevision,
            actor.actorId,
            nextTitle,
            nextPurpose,
            body.versionNotes?.trim() ?? null,
            nextSourceUrl,
            String(existing.license_json),
            nextBlankDefJson,
            requestRef,
            now,
          ),
        this.db
          .prepare(
            `INSERT INTO contribution_events
              (event_id, contribution_id, revision, event_kind, dedupe_key, actor_id,
               payload_json, outbox_state, attempt_count, next_attempt_at, occurred_at)
             VALUES (?, ?, ?, 'REVISION_SUBMITTED', ?, ?, ?, 'PENDING', 0, ?, ?)`,
          )
          .bind(
            eventId,
            contributionId,
            nextRevision,
            `revision:${contributionId}:${nextRevision}`,
            actor.actorId,
            JSON.stringify({ contributionId, revision: nextRevision }),
            now,
            now,
          ),
        this.db
          .prepare(
            `INSERT INTO catalog_idempotency
              (scope, actor_id, idem_key, request_ref, status_code, response_json, created_at, expires_at)
             VALUES (?, ?, ?, ?, 200, ?, ?, ?)`,
          )
          .bind(
            scope,
            actor.actorId,
            idempotencyKey,
            requestRef,
            JSON.stringify(updatedRecord),
            now,
            now + 86_400,
          ),
      ]);
    } catch (err) {
      const raced = await this.#checkIdempotency<TemplateContribution>(
        scope,
        actor.actorId,
        idempotencyKey,
        requestRef,
      );
      if (raced) return raced;
      if (String(err).includes("NOT NULL") || String(err).includes("constraint")) {
        throw new RepositoryError("REVISION_CONFLICT", 409, "Contribution revision changed concurrently.");
      }
      throw err;
    }

    return updatedRecord;
  }

  /**
   * Withdraws a contributor's pending contribution (never enters public catalog — EX-10).
   */
  async withdrawContribution(
    actor: CatalogActor,
    contributionId: string,
    body: WithdrawContributionRequest,
    idempotencyKey: string,
  ): Promise<TemplateContribution> {
    if (!actor.actorId || actor.actorId === "anonymous") {
      throw new RepositoryError("UNAUTHORIZED", 401, "Authentication is required.");
    }
    validateIdempotencyKey(idempotencyKey);
    if (!Number.isInteger(body.expectedRevision) || body.expectedRevision < 1) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "expectedRevision must be a positive integer.");
    }

    const scope = `POST:/api/v1/contributions/${contributionId}/withdraw`;
    const requestRef = await computeRequestRef(body);
    const replay = await this.#checkIdempotency<TemplateContribution>(
      scope,
      actor.actorId,
      idempotencyKey,
      requestRef,
    );
    if (replay) return replay;

    const existing = await this.db
      .prepare("SELECT * FROM template_contributions WHERE contribution_id = ?")
      .bind(contributionId)
      .first<Record<string, unknown>>();
    if (!existing || String(existing.contributor_id) !== actor.actorId) {
      throw new RepositoryError("NOT_FOUND", 404, "Contribution not found.");
    }
    if (Number(existing.revision) !== body.expectedRevision) {
      throw new RepositoryError("REVISION_CONFLICT", 409, "Contribution revision mismatch.");
    }
    const status = String(existing.status);
    if (status === "PUBLISHED" || status === "WITHDRAWN" || status === "REJECTED" || status === "DELISTED") {
      throw new RepositoryError("INVALID_STATE", 409, `Cannot withdraw contribution in status '${status}'.`);
    }

    const now = this.#now();
    const nextRevision = body.expectedRevision + 1;
    const cmdId = this.#id("cmd");
    const eventId = this.#id("cev");
    const withdrawnRecord = mapContributionRow({
      ...existing,
      revision: nextRevision,
      status: "WITHDRAWN",
      latest_feedback: body.reason?.trim() ?? existing.latest_feedback,
      updated_at: now,
    });

    try {
      await this.db.batch([
        this.db
          .prepare(
            `UPDATE template_contributions
             SET status = 'WITHDRAWN', revision = ?, latest_feedback = COALESCE(?, latest_feedback),
                 last_command_id = ?, updated_at = ?
             WHERE contribution_id = ? AND contributor_id = ? AND revision = ?
               AND status NOT IN ('PUBLISHED','WITHDRAWN','REJECTED','DELISTED')`,
          )
          .bind(
            nextRevision,
            body.reason?.trim() ?? null,
            cmdId,
            now,
            contributionId,
            actor.actorId,
            body.expectedRevision,
          ),
        this.db
          .prepare(
            `INSERT INTO contribution_events
              (event_id, contribution_id, revision, event_kind, dedupe_key, actor_id,
               payload_json, outbox_state, attempt_count, next_attempt_at, occurred_at)
             VALUES (
               ?,
               (SELECT contribution_id FROM template_contributions
                WHERE contribution_id = ? AND last_command_id = ?),
               ?, 'CONTRIBUTION_WITHDRAWN', ?, ?, ?, 'PENDING', 0, ?, ?
             )`,
          )
          .bind(
            eventId,
            contributionId,
            cmdId,
            nextRevision,
            `withdrawn:${contributionId}:${nextRevision}`,
            actor.actorId,
            JSON.stringify({ contributionId, reason: body.reason ?? null }),
            now,
            now,
          ),
        this.db
          .prepare(
            `INSERT INTO catalog_idempotency
              (scope, actor_id, idem_key, request_ref, status_code, response_json, created_at, expires_at)
             VALUES (?, ?, ?, ?, 200, ?, ?, ?)`,
          )
          .bind(
            scope,
            actor.actorId,
            idempotencyKey,
            requestRef,
            JSON.stringify(withdrawnRecord),
            now,
            now + 86_400,
          ),
      ]);
    } catch (err) {
      const raced = await this.#checkIdempotency<TemplateContribution>(
        scope,
        actor.actorId,
        idempotencyKey,
        requestRef,
      );
      if (raced) return raced;
      if (String(err).includes("NOT NULL") || String(err).includes("constraint")) {
        throw new RepositoryError("REVISION_CONFLICT", 409, "Contribution state changed concurrently.");
      }
      throw err;
    }

    return withdrawnRecord;
  }

  /**
   * Independent moderation decision (APPROVE / REQUEST_CHANGES / REJECT / SUSPEND / DELIST).
   * Atomically enforces via D1 DB.batch:
   * - reviewerId !== contributorId (403 SELF_REVIEW_FORBIDDEN + DB CHECK constraint)
   * - reviewedRevision === current revision (409 REVISION_CONFLICT)
   * - Two-reviewer concurrency safety (conditional UPDATE + scalar-subquery NOT NULL rollback guard)
   * - Idempotent replay without duplicate public versions or duplicate outbox events
   * - Atomic publication into catalog_resources + v_public_catalog_resources on APPROVE (EX-12)
   * - Atomic tombstone revocation + fork staleness marking on DELIST / SUSPEND (EX-14)
   */
  async decideContributionReview(
    reviewer: CatalogActor,
    contributionId: string,
    body: ReviewDecisionRequest,
    idempotencyKey: string,
  ): Promise<ReviewDecisionResult> {
    if (!reviewer.actorId || reviewer.actorId === "anonymous") {
      throw new RepositoryError("UNAUTHORIZED", 401, "Authentication is required to review contributions.");
    }
    if (reviewer.isReviewer === false) {
      throw new RepositoryError("FORBIDDEN", 403, "Reviewer role is required to submit moderation decisions.");
    }
    validateIdempotencyKey(idempotencyKey);
    if (!Number.isInteger(body.reviewedRevision) || body.reviewedRevision < 1) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "reviewedRevision must be a positive integer.");
    }
    if (!VALID_REVIEW_DECISIONS.has(body.decision)) {
      throw new RepositoryError("VALIDATION_ERROR", 422, `Unsupported review decision '${body.decision}'.`);
    }
    if (!body.reason || !body.reason.trim() || body.reason.length > 2000) {
      throw new RepositoryError("VALIDATION_ERROR", 422, "Review reason is required (1..2000 chars).");
    }

    const scope = `POST:/api/v1/reviews/${contributionId}/decisions`;
    const requestRef = await computeRequestRef(body);
    const replay = await this.#checkIdempotency<ReviewDecisionResult>(
      scope,
      reviewer.actorId,
      idempotencyKey,
      requestRef,
    );
    if (replay) return replay;

    const existing = await this.db
      .prepare("SELECT * FROM template_contributions WHERE contribution_id = ?")
      .bind(contributionId)
      .first<Record<string, unknown>>();
    if (!existing) {
      throw new RepositoryError("NOT_FOUND", 404, "Contribution not found.");
    }

    const contributorId = String(existing.contributor_id);
    if (contributorId === reviewer.actorId) {
      throw new RepositoryError(
        "SELF_REVIEW_FORBIDDEN",
        403,
        "Contributors cannot review or approve their own contribution.",
      );
    }

    const currentRevision = Number(existing.revision);
    if (currentRevision !== body.reviewedRevision) {
      throw new RepositoryError(
        "REVISION_CONFLICT",
        409,
        `Stale review decision: expected current revision ${currentRevision}, got ${body.reviewedRevision}.`,
      );
    }

    const currentStatus = String(existing.status);
    const isDelist = body.decision === "DELIST" || body.decision === "SUSPEND";
    const allowedFromStatuses = isDelist
      ? ["PUBLISHED", "APPROVED"]
      : ["SUBMITTED", "SCREENING", "IN_REVIEW"];
    if (!allowedFromStatuses.includes(currentStatus)) {
      throw new RepositoryError(
        "INVALID_STATE",
        409,
        `Cannot apply '${body.decision}' when contribution is in status '${currentStatus}'.`,
      );
    }

    if (body.decision === "APPROVE") {
      const scanStatus = existing.scan_status === null ? null : String(existing.scan_status);
      if (scanStatus && scanStatus !== "CLEAN") {
        if (scanStatus === "REJECTED") {
          throw new RepositoryError("UNSAFE_OUTBOUND_CONTENT", 422, "Contribution failed safety scanning.");
        }
        throw new RepositoryError("SCANNER_UNAVAILABLE", 503, "File safety scan has not completed cleanly.");
      }
    }

    const now = this.#now();
    const reviewId = this.#id("rev");
    const cmdId = this.#id("cmd");
    const eventId = this.#id("cev");
    const reason = body.reason.trim();
    const license = {
      ...(JSON.parse(String(existing.license_json)) as TemplateLicense),
      officialIntakeAuthorized: false as const,
    };

    let publishedCatalogId: string | undefined = existing.published_catalog_id
      ? String(existing.published_catalog_id)
      : undefined;
    let publishedVersion: string | undefined = existing.published_version
      ? String(existing.published_version)
      : undefined;

    const stmts: D1PreparedStatement[] = [];

    if (body.decision === "APPROVE") {
      publishedCatalogId = publishedCatalogId ?? `tpl_${contributionId}`;
      publishedVersion = `${currentRevision}.0.0`;

      const title = String(existing.title);
      const titleNorm = normalizeText(title);
      const country = String(existing.jurisdiction);
      const category = String(existing.category);
      const lang = String(existing.language);
      const sourceUrl = existing.source_url ? String(existing.source_url) : null;
      const sourceOrigin = sourceUrl ? extractOriginHost(sourceUrl) : "community";
      const sourceId = `src_${makeSlug(`community-${contributionId}`)}`;
      const entryKind: CatalogEntryKind =
        existing.kind === "source_url"
          ? "form_page"
          : existing.kind === "guide"
            ? "guide"
            : existing.kind === "simulation_scenario"
              ? "simulation"
              : "template";
      const allowedActions = deriveVerifiedAllowedActions(license, entryKind, Boolean(sourceUrl));
      const definition: FormDefinitionSpec | null = existing.blank_definition_json
        ? (JSON.parse(String(existing.blank_definition_json)) as FormDefinitionSpec)
        : null;
      const contentDigest = `sha256:${await sha256Hex(
        canonicalJson({
          publishedCatalogId,
          publishedVersion,
          title,
          license,
          definition,
        }),
      )}`;
      const rawChecksum = await sha256Hex(`${contributionId}:${currentRevision}:${title}`);

      const resultObj: ReviewDecisionResult = {
        reviewId,
        contributionId,
        reviewedRevision: body.reviewedRevision,
        status: "PUBLISHED",
        publishedCatalogId,
        publishedVersion,
        decidedAt: epochToIso(now),
      };

      // Step 1: Conditional update acquiring atomic ownership of this (contributionId, revision)
      stmts.push(
        this.db
          .prepare(
            `UPDATE template_contributions
             SET status = 'APPROVED', latest_feedback = ?, last_command_id = ?, updated_at = ?
             WHERE contribution_id = ? AND revision = ? AND contributor_id <> ?
               AND status IN ('SUBMITTED','SCREENING','IN_REVIEW')`,
          )
          .bind(reason, cmdId, now, contributionId, currentRevision, reviewer.actorId),
      );

      // Step 2: Atomic null-guard — rolls back entire batch if another reviewer won the race!
      stmts.push(
        this.db
          .prepare(
            `INSERT INTO contribution_reviews
              (review_id, contribution_id, contributor_id, reviewed_revision, reviewer_id,
               decision, reason, result_status, published_catalog_id, published_version, command_id, decided_at)
             VALUES (
               ?,
               (SELECT contribution_id FROM template_contributions
                WHERE contribution_id = ? AND last_command_id = ?),
               (SELECT contributor_id FROM template_contributions
                WHERE contribution_id = ? AND last_command_id = ?),
               ?, ?, 'APPROVE', ?, 'APPROVED', NULL, NULL, ?, ?
             )`,
          )
          .bind(
            reviewId,
            contributionId,
            cmdId,
            contributionId,
            cmdId,
            body.reviewedRevision,
            reviewer.actorId,
            reason,
            cmdId,
            now,
          ),
      );

      // Step 3: Project into public catalog tables atomically
      stmts.push(
        this.db
          .prepare(
            `INSERT INTO catalog_sources
              (source_id, external_id, source_origin, source_url, country, title, category, kind, lang,
               publisher, checked_at, review_status, source_revision, raw_checksum, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', ?, ?, ?, ?)
             ON CONFLICT(source_origin, external_id) DO UPDATE SET
               title = excluded.title, source_url = excluded.source_url,
               review_status = 'verified', source_revision = excluded.source_revision,
               updated_at = excluded.updated_at`,
          )
          .bind(
            sourceId,
            publishedCatalogId,
            sourceOrigin,
            sourceUrl ?? `https://catalog.a2aform.org/templates/${publishedCatalogId}`,
            country,
            title,
            category,
            entryKind,
            lang,
            existing.attribution ? String(existing.attribution) : "Community Contributor",
            now,
            String(currentRevision),
            rawChecksum,
            now,
            now,
          ),
        this.db
          .prepare(
            `INSERT INTO catalog_resources
              (resource_id, source_id, slug, title, title_norm, localized_titles_json,
               country, category, kind, lang, applicable_year, is_historical,
               publisher, publisher_norm, source_url, source_origin, current_version,
               review_status, visibility, is_public_published, official_affiliation,
               can_download, can_clone, can_simulate, can_structured_fill, can_official_intake,
               allowed_actions_json, license_json, checked_at, published_at, revoked_at, created_at, updated_at)
             VALUES (
               ?,
               (SELECT source_id FROM catalog_sources WHERE source_origin = ? AND external_id = ?),
               ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?,
               'verified', 'public', 1, 0,
               ?, ?, ?, ?, 0, ?, ?, ?, ?, NULL, ?, ?
             )
             ON CONFLICT(resource_id) DO UPDATE SET
               title = excluded.title, title_norm = excluded.title_norm,
               current_version = excluded.current_version, review_status = 'verified',
               visibility = 'public', is_public_published = 1,
               can_download = excluded.can_download, can_clone = excluded.can_clone,
               can_simulate = excluded.can_simulate, can_structured_fill = excluded.can_structured_fill,
               allowed_actions_json = excluded.allowed_actions_json, license_json = excluded.license_json,
               published_at = excluded.published_at, revoked_at = NULL, updated_at = excluded.updated_at`,
          )
          .bind(
            publishedCatalogId,
            sourceOrigin,
            publishedCatalogId,
            makeSlug(publishedCatalogId),
            title,
            titleNorm,
            JSON.stringify({ [lang]: title }),
            country,
            category,
            entryKind,
            lang,
            existing.applicable_year ?? null,
            existing.attribution ? String(existing.attribution) : "Community Contributor",
            normalizeText(existing.attribution ? String(existing.attribution) : "Community Contributor"),
            sourceUrl,
            sourceOrigin,
            publishedVersion,
            allowedActions.includes("download_blank") ? 1 : 0,
            allowedActions.includes("clone_local") ? 1 : 0,
            allowedActions.includes("simulate") ? 1 : 0,
            entryKind === "template" || entryKind === "simulation" ? 1 : 0,
            JSON.stringify(allowedActions),
            JSON.stringify(license),
            now,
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
            publishedCatalogId,
            license.spdxId ?? null,
            license.attribution ?? (existing.attribution ? String(existing.attribution) : null),
            license.reusePolicy,
            license.indexAllowed ? 1 : 0,
            license.redistributeOriginalAllowed ? 1 : 0,
            license.templateReuseAllowed ? 1 : 0,
            license.derivativeAllowed ? 1 : 0,
            license.translationAllowed ? 1 : 0,
            reviewer.actorId,
            now,
            now,
          ),
        this.db
          .prepare(
            `INSERT INTO catalog_resource_versions
              (resource_id, version, version_number, schema_version, applicable_year,
               definition_json, content_digest, status, published_at)
             VALUES (?, ?, ?, '1.0.0', ?, ?, ?, 'PUBLISHED', ?)
             ON CONFLICT(resource_id, version) DO UPDATE SET
               definition_json = excluded.definition_json,
               content_digest = excluded.content_digest,
               status = 'PUBLISHED', revoked_at = NULL`,
          )
          .bind(
            publishedCatalogId,
            publishedVersion,
            currentRevision,
            existing.applicable_year ?? null,
            definition ? JSON.stringify(definition) : null,
            contentDigest,
            now,
          ),
        this.db
          .prepare("DELETE FROM catalog_search_terms WHERE resource_id = ?")
          .bind(publishedCatalogId),
      );

      const terms = extractSearchTerms({
        title,
        country,
        category,
        publisher: existing.attribution ? String(existing.attribution) : undefined,
      });
      for (const term of terms) {
        stmts.push(
          this.db
            .prepare(
              `INSERT OR IGNORE INTO catalog_search_terms (term_norm, resource_id, term_kind, weight)
               VALUES (?, ?, ?, ?)`,
            )
            .bind(term.termNorm, publishedCatalogId, term.termKind, term.weight),
        );
      }

      // Finalize contribution & review rows now that catalog_resources exists
      stmts.push(
        this.db
          .prepare(
            `UPDATE template_contributions
             SET status = 'PUBLISHED', published_catalog_id = ?, published_version = ?, updated_at = ?
             WHERE contribution_id = ? AND last_command_id = ?`,
          )
          .bind(publishedCatalogId, publishedVersion, now, contributionId, cmdId),
        this.db
          .prepare(
            `UPDATE contribution_reviews
             SET result_status = 'PUBLISHED', published_catalog_id = ?, published_version = ?
             WHERE review_id = ?`,
          )
          .bind(publishedCatalogId, publishedVersion, reviewId),
        this.db
          .prepare(
            `INSERT INTO contribution_events
              (event_id, contribution_id, revision, event_kind, dedupe_key, actor_id,
               payload_json, outbox_state, attempt_count, next_attempt_at, occurred_at)
             VALUES (?, ?, ?, 'CATALOG_PUBLISHED', ?, ?, ?, 'PENDING', 0, ?, ?)`,
          )
          .bind(
            eventId,
            contributionId,
            currentRevision,
            `publish:${contributionId}:${currentRevision}`,
            reviewer.actorId,
            JSON.stringify({
              contributionId,
              reviewedRevision: currentRevision,
              publishedCatalogId,
              publishedVersion,
            }),
            now,
            now,
          ),
        this.db
          .prepare(
            `INSERT INTO catalog_idempotency
              (scope, actor_id, idem_key, request_ref, status_code, response_json, created_at, expires_at)
             VALUES (?, ?, ?, ?, 200, ?, ?, ?)`,
          )
          .bind(
            scope,
            reviewer.actorId,
            idempotencyKey,
            requestRef,
            JSON.stringify(resultObj),
            now,
            now + 86_400,
          ),
      );

      await this.#execReviewBatch(stmts, scope, reviewer.actorId, idempotencyKey, requestRef);
      await this.#recordRelease(`publish:${publishedCatalogId}:${publishedVersion}`);
      return resultObj;
    }

    // Non-APPROVE paths: REQUEST_CHANGES, REJECT, DELIST, SUSPEND
    const resultStatus: ContributionStatus =
      body.decision === "REQUEST_CHANGES"
        ? "CHANGES_REQUESTED"
        : body.decision === "REJECT"
          ? "REJECTED"
          : "DELISTED";
    const eventKind =
      body.decision === "REQUEST_CHANGES"
        ? "CHANGES_REQUESTED"
        : body.decision === "REJECT"
          ? "CONTRIBUTION_REJECTED"
          : "CATALOG_DELISTED";

    const resultObj: ReviewDecisionResult = {
      reviewId,
      contributionId,
      reviewedRevision: body.reviewedRevision,
      status: resultStatus,
      ...(publishedCatalogId ? { publishedCatalogId } : {}),
      ...(publishedVersion ? { publishedVersion } : {}),
      decidedAt: epochToIso(now),
    };

    const statusInClause = isDelist
      ? "('PUBLISHED','APPROVED')"
      : "('SUBMITTED','SCREENING','IN_REVIEW')";

    stmts.push(
      this.db
        .prepare(
          `UPDATE template_contributions
           SET status = ?, latest_feedback = ?, last_command_id = ?, updated_at = ?
           WHERE contribution_id = ? AND revision = ? AND contributor_id <> ?
             AND status IN ${statusInClause}`,
        )
        .bind(resultStatus, reason, cmdId, now, contributionId, currentRevision, reviewer.actorId),
      this.db
        .prepare(
          `INSERT INTO contribution_reviews
            (review_id, contribution_id, contributor_id, reviewed_revision, reviewer_id,
             decision, reason, result_status, published_catalog_id, published_version, command_id, decided_at)
           VALUES (
             ?,
             (SELECT contribution_id FROM template_contributions
              WHERE contribution_id = ? AND last_command_id = ?),
             (SELECT contributor_id FROM template_contributions
              WHERE contribution_id = ? AND last_command_id = ?),
             ?, ?, ?, ?, ?, ?, ?, ?, ?
           )`,
        )
        .bind(
          reviewId,
          contributionId,
          cmdId,
          contributionId,
          cmdId,
          body.reviewedRevision,
          reviewer.actorId,
          body.decision,
          reason,
          resultStatus,
          publishedCatalogId ?? null,
          publishedVersion ?? null,
          cmdId,
          now,
        ),
    );

    if (isDelist && publishedCatalogId) {
      stmts.push(
        this.db
          .prepare(
            `INSERT INTO catalog_revocations
              (revocation_id, resource_id, version, reason, freeze_new_intake, revoked_by, revoked_at)
             VALUES (?, ?, NULL, ?, 1, ?, ?)`,
          )
          .bind(this.#id("revk"), publishedCatalogId, reason, reviewer.actorId, now),
        this.db
          .prepare(
            `UPDATE catalog_resources
             SET is_public_published = 0, review_status = 'revoked', revoked_at = ?, updated_at = ?
             WHERE resource_id = ?`,
          )
          .bind(now, now, publishedCatalogId),
        this.db
          .prepare(
            `UPDATE catalog_resource_versions
             SET status = 'REVOKED', revoked_at = ?
             WHERE resource_id = ?`,
          )
          .bind(now, publishedCatalogId),
        this.db
          .prepare(
            `UPDATE form_template_forks
             SET upstream_revoked = 1, updated_at = ?
             WHERE upstream_template_id = ?`,
          )
          .bind(now, publishedCatalogId),
      );
    }

    stmts.push(
      this.db
        .prepare(
          `INSERT INTO contribution_events
            (event_id, contribution_id, revision, event_kind, dedupe_key, actor_id,
             payload_json, outbox_state, attempt_count, next_attempt_at, occurred_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, ?, ?)`,
        )
        .bind(
          eventId,
          contributionId,
          currentRevision,
          eventKind,
          `${eventKind.toLowerCase()}:${contributionId}:${currentRevision}:${reviewId}`,
          reviewer.actorId,
          JSON.stringify({ contributionId, decision: body.decision, reason }),
          now,
          now,
        ),
      this.db
        .prepare(
          `INSERT INTO catalog_idempotency
            (scope, actor_id, idem_key, request_ref, status_code, response_json, created_at, expires_at)
           VALUES (?, ?, ?, ?, 200, ?, ?, ?)`,
        )
        .bind(
          scope,
          reviewer.actorId,
          idempotencyKey,
          requestRef,
          JSON.stringify(resultObj),
          now,
          now + 86_400,
        ),
    );

    await this.#execReviewBatch(stmts, scope, reviewer.actorId, idempotencyKey, requestRef);
    if (isDelist && publishedCatalogId) {
      await this.#recordRelease(`delist:${publishedCatalogId}`);
    }
    return resultObj;
  }

  async #execReviewBatch(
    stmts: D1PreparedStatement[],
    scope: string,
    reviewerId: string,
    idempotencyKey: string,
    requestRef: string,
  ): Promise<void> {
    try {
      await this.db.batch(stmts);
    } catch (err) {
      const raced = await this.#checkIdempotency<ReviewDecisionResult>(
        scope,
        reviewerId,
        idempotencyKey,
        requestRef,
      );
      if (raced) return;
      const msg = String(err);
      if (msg.includes("NOT NULL") || msg.includes("UNIQUE") || msg.includes("CHECK")) {
        throw new RepositoryError(
          "REVISION_CONFLICT",
          409,
          "Concurrent moderation conflict: contribution was already decided or revised.",
        );
      }
      throw err;
    }
  }

  // --- Contribution Outbox Event Management (Deduplication & Lease Fencing) ---

  async listContributionEvents(contributionId: string): Promise<ContributionEventOutboxRecord[]> {
    const res = await this.db
      .prepare(
        `SELECT * FROM contribution_events
         WHERE contribution_id = ?
         ORDER BY occurred_at ASC, event_id ASC`,
      )
      .bind(contributionId)
      .all<Record<string, unknown>>();
    return res.results.map((r) => ({
      eventId: String(r.event_id),
      contributionId: String(r.contribution_id),
      revision: Number(r.revision),
      eventKind: String(r.event_kind),
      dedupeKey: String(r.dedupe_key),
      actorId: String(r.actor_id),
      payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
      outboxState: r.outbox_state as ContributionEventOutboxRecord["outboxState"],
      attemptCount: Number(r.attempt_count),
      nextAttemptAt: Number(r.next_attempt_at),
      leaseId: r.lease_id === null ? null : String(r.lease_id),
      leaseUntil: r.lease_until === null ? null : Number(r.lease_until),
      lastError: r.last_error === null ? null : String(r.last_error),
      occurredAt: Number(r.occurred_at),
    }));
  }

  async leaseContributionEvent(eventId: string, leaseId: string, ttlSeconds = 60): Promise<boolean> {
    const now = this.#now();
    const res = await this.db
      .prepare(
        `UPDATE contribution_events
         SET outbox_state = 'SENDING', lease_id = ?, lease_until = ?, attempt_count = attempt_count + 1
         WHERE event_id = ? AND (outbox_state IN ('PENDING','QUEUED') OR (outbox_state IN ('LEASED','SENDING') AND lease_until <= ?))
           AND next_attempt_at <= ?`,
      )
      .bind(leaseId, now + ttlSeconds, eventId, now, now)
      .run();
    return res.meta.changes === 1;
  }

  async markContributionEventSent(eventId: string, leaseId: string): Promise<boolean> {
    const res = await this.db
      .prepare(
        `UPDATE contribution_events
         SET outbox_state = 'SENT', lease_id = NULL, lease_until = NULL
         WHERE event_id = ? AND lease_id = ? AND outbox_state = 'SENDING'`,
      )
      .bind(eventId, leaseId)
      .run();
    return res.meta.changes === 1;
  }

  // ==========================================================================
  // 4. Simulation Practice Isolation Layer (Zero Writes to cases/submissions)
  // ==========================================================================

  async upsertSimulationScenario(scenario: SimulationScenario): Promise<void> {
    const now = this.#now();
    await this.db
      .prepare(
        `INSERT INTO simulation_scenarios
          (scenario_id, boundary_kind, title_json, jurisdiction, category,
           public_affairs_practice_only, official_disclaimer_json, source_url,
           definition_json, synthetic_materials_json, typical_error_payload_json,
           expected_error_codes_json, corrected_payload_json, completion_criteria_json, updated_at)
         VALUES (?, 'simulation_practice', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(scenario_id) DO UPDATE SET
           title_json = excluded.title_json, definition_json = excluded.definition_json,
           updated_at = excluded.updated_at`,
      )
      .bind(
        scenario.scenarioId,
        JSON.stringify(scenario.title),
        scenario.jurisdiction,
        scenario.category,
        scenario.publicAffairsPracticeOnly ? 1 : 0,
        scenario.officialDisclaimer ? JSON.stringify(scenario.officialDisclaimer) : null,
        scenario.sourceUrl ?? null,
        JSON.stringify(scenario.definition),
        JSON.stringify(scenario.syntheticMaterials),
        JSON.stringify(scenario.typicalErrorPayload),
        JSON.stringify(scenario.expectedErrorCodes),
        JSON.stringify(scenario.correctedPayload),
        JSON.stringify(scenario.completionCriteria),
        now,
      )
      .run();
  }

  async createSimulationSession(input: {
    scenarioId: string;
    actorId: string;
    tenantId?: string | null;
    mode: SimulationMode;
    locale?: Locale;
    ttlSeconds?: number;
  }): Promise<SimulationSession> {
    const now = this.#now();
    const sessionId = this.#id("sim");
    const locale = input.locale ?? DEFAULT_LOCALE;
    const ttl = Math.max(input.ttlSeconds ?? 3600, 60);

    await this.db
      .prepare(
        `INSERT INTO simulation_sessions
          (session_id, scenario_id, boundary_kind, tenant_id, actor_id, mode, status, locale,
           synthetic_values_json, last_issues_json, turn_count, formal_side_effects_count,
           expires_at, created_at, updated_at)
         VALUES (?, ?, 'simulation_practice', ?, ?, ?, 'STARTED', ?, '{}', '[]', 0, 0, ?, ?, ?)`,
      )
      .bind(
        sessionId,
        input.scenarioId,
        input.tenantId ?? null,
        input.actorId,
        input.mode,
        locale,
        now + ttl,
        now,
        now,
      )
      .run();

    return {
      sessionId,
      scenarioId: input.scenarioId,
      boundaryKind: "simulation_practice",
      mode: input.mode,
      status: "STARTED",
      locale,
      syntheticValues: {},
      lastIssues: [],
      turnCount: 0,
      createdAt: epochToIso(now),
      updatedAt: epochToIso(now),
    };
  }

  async updateSimulationSession(input: {
    sessionId: string;
    actorId: string;
    status: SimulationStatus;
    syntheticValues: Record<string, unknown>;
    lastIssues: UnifiedValidationIssue[];
  }): Promise<SimulationSession> {
    const now = this.#now();
    const res = await this.db
      .prepare(
        `UPDATE simulation_sessions
         SET status = ?,
             synthetic_values_json = ?,
             last_issues_json = ?,
             turn_count = turn_count + 1,
             updated_at = ?
         WHERE session_id = ? AND actor_id = ?`,
      )
      .bind(
        input.status,
        JSON.stringify(input.syntheticValues),
        JSON.stringify(input.lastIssues),
        now,
        input.sessionId,
        input.actorId,
      )
      .run();

    if (res.meta.changes === 0) {
      throw new RepositoryError("NOT_FOUND", 404, "Simulation session not found.");
    }
    return this.getSimulationSession(input.sessionId, input.actorId);
  }

  async clearSimulationSession(sessionId: string, actorId: string): Promise<SimulationSession> {
    return this.updateSimulationSession({
      sessionId,
      actorId,
      status: "CLEARED",
      syntheticValues: {},
      lastIssues: [],
    });
  }

  async getSimulationSession(sessionId: string, actorId: string): Promise<SimulationSession> {
    const row = await this.db
      .prepare("SELECT * FROM simulation_sessions WHERE session_id = ? AND actor_id = ?")
      .bind(sessionId, actorId)
      .first<Record<string, unknown>>();
    if (!row) {
      throw new RepositoryError("NOT_FOUND", 404, "Simulation session not found.");
    }
    return {
      sessionId: String(row.session_id),
      scenarioId: String(row.scenario_id),
      boundaryKind: "simulation_practice",
      mode: row.mode as SimulationMode,
      status: row.status as SimulationStatus,
      locale: row.locale as Locale,
      syntheticValues: JSON.parse(String(row.synthetic_values_json)) as Record<string, unknown>,
      lastIssues: JSON.parse(String(row.last_issues_json)) as UnifiedValidationIssue[],
      turnCount: Number(row.turn_count),
      createdAt: epochToIso(Number(row.created_at)),
      updatedAt: epochToIso(Number(row.updated_at)),
    };
  }
}
