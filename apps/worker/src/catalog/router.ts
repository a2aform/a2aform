/**
 * G03 Production Cloudflare Worker SubRouter for Global Catalog, Contributions,
 * and Independent Moderation API v1.
 *
 * Implements @a2aform/contracts SubRouter for direct G00-B mounting on WorkerDeps.catalogRoutes:
 * - GET  /api/v1/catalog
 * - GET  /api/v1/catalog/manifest
 * - GET  /api/v1/catalog/{id}
 * - GET  /api/v1/catalog/{id}/versions/{version}/download
 * - POST /api/v1/contributions
 * - GET  /api/v1/contributions/{id}
 * - POST /api/v1/contributions/{id}/revisions
 * - POST /api/v1/contributions/{id}/withdraw
 * - POST /api/v1/reviews/{id}/decisions
 */
import {
  AppError,
  CATALOG_ENTRY_KINDS,
  PACKAGE_KINDS,
  errorResponse,
  jsonResponse,
  type CatalogEntryKind,
  type CatalogSearchResponse,
  type CreateContributionRequest,
  type CreateContributionRevisionRequest,
  type PackageKind,
  type RequiredAction,
  type ReviewDecisionRequest,
  type SubRouter,
  type SubRouterContext,
  type WithdrawContributionRequest,
} from "@a2aform/contracts";
import {
  D1CatalogRepository,
  RepositoryError,
  matchIfNoneMatch,
  type CatalogActor,
  type D1Database,
  type ExtendedCatalogSearchQuery,
} from "../../../../packages/adapters/d1/src/index.ts";

export type CatalogAuthAction =
  | "contribution.create"
  | "contribution.read"
  | "contribution.revise"
  | "contribution.withdraw"
  | "review.decide";

export type CatalogActorResolver = (
  rc: SubRouterContext,
  action: CatalogAuthAction,
) => Promise<CatalogActor | null>;

export interface CatalogRouterDeps {
  /** Pre-configured repository (useful in tests or shared Worker wiring). */
  repo?: D1CatalogRepository;
  /** Direct D1 database override; falls back to rc.env.DB when omitted. */
  db?: D1Database;
  /** Optional custom actor resolver; falls back to rc.identity.resolvePrincipal when omitted. */
  resolveActor?: CatalogActorResolver;
  /** Signing key ID propagated to manifest envelopes. */
  signingKeyId?: string;
}

const VALID_KINDS = new Set<string>(CATALOG_ENTRY_KINDS);
const VALID_PACKAGE_KINDS = new Set<string>(PACKAGE_KINDS);

const CONTRIBUTION_CREATE_KEYS = new Set([
  "kind",
  "confirmedOutbound",
  "title",
  "purpose",
  "jurisdiction",
  "language",
  "category",
  "attribution",
  "originalPublisher",
  "sourceUrl",
  "applicableYear",
  "license",
  "versionNotes",
  "blankDefinition",
]);

const CONTRIBUTION_REVISION_KEYS = new Set([
  "expectedRevision",
  "title",
  "purpose",
  "versionNotes",
  "sourceUrl",
  "blankDefinition",
]);

const CONTRIBUTION_WITHDRAW_KEYS = new Set(["expectedRevision", "reason"]);
const REVIEW_DECISION_KEYS = new Set(["reviewedRevision", "decision", "reason"]);

const FORBIDDEN_PRIVATE_BODY_KEYS = new Set([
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

function parseOptionalBool(value: string | null, name: string): boolean | undefined {
  if (value === null || value === "") return undefined;
  const lower = value.trim().toLowerCase();
  if (lower === "true" || lower === "1") return true;
  if (lower === "false" || lower === "0") return false;
  throw new AppError("VALIDATION_ERROR", `Query parameter '${name}' must be a boolean (true/false).`);
}

function parseOptionalInt(
  value: string | null,
  name: string,
  min: number,
  max: number,
): number | undefined {
  if (value === null || value === "") return undefined;
  if (!/^-?\d+$/.test(value.trim())) {
    throw new AppError("VALIDATION_ERROR", `Query parameter '${name}' must be an integer.`);
  }
  const num = Number.parseInt(value.trim(), 10);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    throw new AppError(
      "VALIDATION_ERROR",
      `Query parameter '${name}' must be between ${min} and ${max}.`,
    );
  }
  return num;
}

async function parseStrictJsonObject(
  request: Request,
  allowedKeys: ReadonlySet<string>,
): Promise<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new AppError("BAD_REQUEST", "Request body must be valid JSON.");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new AppError("BAD_REQUEST", "Request body must be a JSON object.");
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_PRIVATE_BODY_KEYS.has(key)) {
      throw new AppError(
        "UNSAFE_OUTBOUND_CONTENT",
        `Forbidden private field '${key}' is not permitted in outbound catalog payloads.`,
      );
    }
    if (!allowedKeys.has(key)) {
      throw new AppError("VALIDATION_ERROR", `Unexpected property '${key}' in request body.`);
    }
  }
  return obj;
}

function requireIdempotencyKey(request: Request): string {
  const key = request.headers.get("Idempotency-Key") ?? "";
  if (key.length < 16 || key.length > 128) {
    throw new AppError(
      "BAD_REQUEST",
      "Idempotency-Key header is required and must be 16..128 characters.",
    );
  }
  return key;
}

function notModifiedResponse(etag: string, requestId: string, locale: string, extraHeaders: Record<string, string> = {}): Response {
  return new Response(null, {
    status: 304,
    headers: {
      etag,
      "cache-control": "public, max-age=60, must-revalidate",
      "x-content-type-options": "nosniff",
      "x-request-id": requestId,
      "content-language": locale,
      ...extraHeaders,
    },
  });
}

function methodNotAllowed(allow: string, requestId: string, locale: SubRouterContext["locale"]): Response {
  return errorResponse(
    new AppError("METHOD_NOT_ALLOWED", "Method not allowed.", { headers: { allow } }),
    requestId,
    locale,
  );
}

async function resolveDefaultActor(
  rc: SubRouterContext,
  action: CatalogAuthAction,
): Promise<CatalogActor | null> {
  if (!rc.identity) return null;
  const reqAction: RequiredAction = {
    action,
    allowAnonymous: false,
    requireCsrf: action !== "contribution.read",
    ...(action === "review.decide" ? { requiredRoles: ["reviewer"] } : {}),
  };
  const ctx = await rc.identity.resolvePrincipal(rc.request, reqAction, rc.env);
  if (!ctx.principalId || ctx.principalId === "anonymous") {
    return null;
  }
  const isReviewer =
    ctx.roles.includes("reviewer") ||
    ctx.roles.includes("admin") ||
    ctx.roles.includes("specialist");
  return {
    actorId: ctx.principalId,
    tenantId: ctx.tenantId,
    isReviewer,
  };
}

function toAppError(err: unknown): unknown {
  if (err instanceof AppError) return err;
  if (err instanceof RepositoryError) {
    return new AppError(err.code, err.message, {
      status: err.status,
      ...(err.key ? { key: err.key } : {}),
    });
  }
  return err;
}

export function createCatalogRouter(deps: CatalogRouterDeps = {}): SubRouter {
  const resolveRepo = (rc: SubRouterContext): D1CatalogRepository => {
    if (deps.repo) return deps.repo;
    const db = deps.db ?? (rc.env.DB as unknown as D1Database | undefined);
    if (!db) {
      throw new AppError("SERVICE_UNAVAILABLE", "D1 database binding (DB) is not configured.");
    }
    return new D1CatalogRepository(db, {
      now: () => Math.floor(rc.clock.now().getTime() / 1000),
      idGenerator: (prefix) => rc.idGen.nextId(prefix),
      signingKeyId: deps.signingKeyId ?? rc.env.CATALOG_SIGNING_KEY_ID,
    });
  };

  const resolveActor = async (
    rc: SubRouterContext,
    action: CatalogAuthAction,
  ): Promise<CatalogActor> => {
    const actor = deps.resolveActor
      ? await deps.resolveActor(rc, action)
      : await resolveDefaultActor(rc, action);
    if (!actor || !actor.actorId || actor.actorId === "anonymous") {
      throw new AppError("UNAUTHORIZED", "Authentication is required.");
    }
    return actor;
  };

  return {
    async handle(rc: SubRouterContext): Promise<Response | null> {
      const { pathname } = rc.url;
      const method = rc.request.method.toUpperCase();

      const isCatalogSearch = pathname === "/api/v1/catalog";
      const isCatalogManifest = pathname === "/api/v1/catalog/manifest";
      const downloadMatch = pathname.match(/^\/api\/v1\/catalog\/([^/]+)\/versions\/([^/]+)\/download$/);
      const catalogItemMatch =
        !isCatalogManifest && !downloadMatch ? pathname.match(/^\/api\/v1\/catalog\/([^/]+)$/) : null;
      const isContributionsRoot = pathname === "/api/v1/contributions";
      const contribItemMatch = pathname.match(/^\/api\/v1\/contributions\/([^/]+)$/);
      const contribActionMatch = pathname.match(/^\/api\/v1\/contributions\/([^/]+)\/(revisions|withdraw)$/);
      const reviewDecisionMatch = pathname.match(/^\/api\/v1\/reviews\/([^/]+)\/decisions$/);

      if (
        !isCatalogSearch &&
        !isCatalogManifest &&
        !downloadMatch &&
        !catalogItemMatch &&
        !isContributionsRoot &&
        !contribItemMatch &&
        !contribActionMatch &&
        !reviewDecisionMatch
      ) {
        return null;
      }

      try {
        const repo = resolveRepo(rc);

        // 1. GET /api/v1/catalog (anonymous search, cursor pagination, ETag/304)
        if (isCatalogSearch) {
          if (method !== "GET" && method !== "HEAD") {
            return methodNotAllowed("GET, HEAD", rc.requestId, rc.locale);
          }
          const sp = rc.url.searchParams;
          const kindRaw = sp.get("kind");
          if (kindRaw && !VALID_KINDS.has(kindRaw)) {
            throw new AppError("VALIDATION_ERROR", `Unsupported kind '${kindRaw}'.`);
          }
          const reviewStatusRaw = sp.get("reviewStatus");
          if (reviewStatusRaw && reviewStatusRaw !== "verified" && reviewStatusRaw !== "historical") {
            throw new AppError("VALIDATION_ERROR", "reviewStatus must be 'verified' or 'historical'.");
          }

          const query: ExtendedCatalogSearchQuery = {
            ...(sp.get("q") !== null ? { q: sp.get("q")! } : {}),
            ...(sp.get("country") ? { country: sp.get("country")! } : {}),
            ...(sp.get("category") ? { category: sp.get("category")! } : {}),
            ...(sp.get("lang") ? { lang: sp.get("lang")! } : {}),
            ...(kindRaw ? { kind: kindRaw as CatalogEntryKind } : {}),
            ...(sp.get("year") !== null ? { year: parseOptionalInt(sp.get("year"), "year", 1900, 2100) } : {}),
            ...(sp.get("publisher") ? { publisher: sp.get("publisher")! } : {}),
            ...(sp.get("downloadable") !== null
              ? { downloadable: parseOptionalBool(sp.get("downloadable"), "downloadable") }
              : {}),
            ...(sp.get("simulatable") !== null
              ? { simulatable: parseOptionalBool(sp.get("simulatable"), "simulatable") }
              : {}),
            ...(sp.get("structuredFillable") !== null
              ? { structuredFillable: parseOptionalBool(sp.get("structuredFillable"), "structuredFillable") }
              : {}),
            ...(sp.get("officialIntake") !== null
              ? { officialIntake: parseOptionalBool(sp.get("officialIntake"), "officialIntake") }
              : {}),
            ...(reviewStatusRaw ? { reviewStatus: reviewStatusRaw as "verified" | "historical" } : {}),
            ...(sp.get("includeHistorical") !== null
              ? { includeHistorical: parseOptionalBool(sp.get("includeHistorical"), "includeHistorical") }
              : {}),
            ...(sp.get("cursor") ? { cursor: sp.get("cursor")! } : {}),
            ...(sp.get("limit") !== null ? { limit: parseOptionalInt(sp.get("limit"), "limit", 1, 100) } : {}),
            ifNoneMatch: rc.request.headers.get("If-None-Match"),
          };

          const result = await repo.searchCatalog(query);
          if (result.notModified) {
            return notModifiedResponse(result.etag, rc.requestId, rc.locale, {
              "x-catalog-index-version": result.indexVersion,
            });
          }

          const payload: CatalogSearchResponse = {
            items: result.items,
            ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
            indexVersion: result.indexVersion,
            etag: result.etag,
          };
          const res = jsonResponse(payload, {
            status: 200,
            requestId: rc.requestId,
            locale: rc.locale,
            cacheControl: "public, max-age=60, must-revalidate",
            headers: {
              etag: result.etag,
              "x-catalog-index-version": result.indexVersion,
            },
          });
          if (method === "HEAD") {
            return new Response(null, { status: 200, headers: res.headers });
          }
          return res;
        }

        // 2. GET /api/v1/catalog/manifest
        if (isCatalogManifest) {
          if (method !== "GET" && method !== "HEAD") {
            return methodNotAllowed("GET, HEAD", rc.requestId, rc.locale);
          }
          const sp = rc.url.searchParams;
          const kindRaw = sp.get("kind");
          if (kindRaw && !VALID_PACKAGE_KINDS.has(kindRaw)) {
            throw new AppError("VALIDATION_ERROR", `Unsupported package kind '${kindRaw}'.`);
          }
          const { manifest, etag } = await repo.getCatalogManifest({
            cursor: sp.get("cursor") ?? undefined,
            kind: kindRaw ? (kindRaw as PackageKind) : undefined,
            origin: rc.url.origin,
          });
          if (matchIfNoneMatch(rc.request.headers.get("If-None-Match"), etag)) {
            return notModifiedResponse(etag, rc.requestId, rc.locale);
          }
          const res = jsonResponse(manifest, {
            status: 200,
            requestId: rc.requestId,
            locale: rc.locale,
            cacheControl: "public, max-age=60, must-revalidate",
            headers: { etag },
          });
          return method === "HEAD" ? new Response(null, { status: 200, headers: res.headers }) : res;
        }

        // 3. GET /api/v1/catalog/{id}/versions/{version}/download
        if (downloadMatch) {
          if (method !== "GET" && method !== "HEAD") {
            return methodNotAllowed("GET, HEAD", rc.requestId, rc.locale);
          }
          const resourceId = decodeURIComponent(downloadMatch[1]!);
          const version = decodeURIComponent(downloadMatch[2]!);
          const dl = await repo.downloadCatalogTemplate(resourceId, version);
          const etag = `W/"dl-${dl.id}-${dl.version}-${dl.contentDigest.slice(-12)}"`;
          if (matchIfNoneMatch(rc.request.headers.get("If-None-Match"), etag)) {
            return notModifiedResponse(etag, rc.requestId, rc.locale);
          }
          const res = jsonResponse(dl, {
            status: 200,
            requestId: rc.requestId,
            locale: rc.locale,
            cacheControl: "public, max-age=300, must-revalidate",
            headers: { etag },
          });
          return method === "HEAD" ? new Response(null, { status: 200, headers: res.headers }) : res;
        }

        // 4. GET /api/v1/catalog/{id}
        if (catalogItemMatch) {
          if (method !== "GET" && method !== "HEAD") {
            return methodNotAllowed("GET, HEAD", rc.requestId, rc.locale);
          }
          const resourceId = decodeURIComponent(catalogItemMatch[1]!);
          const { item, etag, indexVersion } = await repo.getCatalogItem(resourceId);
          if (matchIfNoneMatch(rc.request.headers.get("If-None-Match"), etag)) {
            return notModifiedResponse(etag, rc.requestId, rc.locale, {
              "x-catalog-index-version": indexVersion,
            });
          }
          const res = jsonResponse(item, {
            status: 200,
            requestId: rc.requestId,
            locale: rc.locale,
            cacheControl: "public, max-age=60, must-revalidate",
            headers: {
              etag,
              "x-catalog-index-version": indexVersion,
            },
          });
          return method === "HEAD" ? new Response(null, { status: 200, headers: res.headers }) : res;
        }

        // 5. POST /api/v1/contributions
        if (isContributionsRoot) {
          if (method !== "POST") {
            return methodNotAllowed("POST", rc.requestId, rc.locale);
          }
          const actor = await resolveActor(rc, "contribution.create");
          const idemKey = requireIdempotencyKey(rc.request);
          const body = (await parseStrictJsonObject(
            rc.request,
            CONTRIBUTION_CREATE_KEYS,
          )) as unknown as CreateContributionRequest;
          const receipt = await repo.createContribution(actor, body, idemKey);
          return jsonResponse(receipt, {
            status: 202,
            requestId: rc.requestId,
            locale: rc.locale,
            cacheControl: "no-store",
          });
        }

        // 6. GET /api/v1/contributions/{id}
        if (contribItemMatch) {
          if (method !== "GET") {
            return methodNotAllowed("GET", rc.requestId, rc.locale);
          }
          const actor = await resolveActor(rc, "contribution.read");
          const contributionId = decodeURIComponent(contribItemMatch[1]!);
          const detail = await repo.getContribution(actor, contributionId);
          return jsonResponse(detail, {
            status: 200,
            requestId: rc.requestId,
            locale: rc.locale,
            cacheControl: "no-store",
          });
        }

        // 7. POST /api/v1/contributions/{id}/revisions & /withdraw
        if (contribActionMatch) {
          if (method !== "POST") {
            return methodNotAllowed("POST", rc.requestId, rc.locale);
          }
          const contributionId = decodeURIComponent(contribActionMatch[1]!);
          const subAction = contribActionMatch[2]!;
          const idemKey = requireIdempotencyKey(rc.request);

          if (subAction === "revisions") {
            const actor = await resolveActor(rc, "contribution.revise");
            const body = (await parseStrictJsonObject(
              rc.request,
              CONTRIBUTION_REVISION_KEYS,
            )) as unknown as CreateContributionRevisionRequest;
            const updated = await repo.createContributionRevision(actor, contributionId, body, idemKey);
            return jsonResponse(updated, {
              status: 200,
              requestId: rc.requestId,
              locale: rc.locale,
              cacheControl: "no-store",
            });
          }

          const actor = await resolveActor(rc, "contribution.withdraw");
          const body = (await parseStrictJsonObject(
            rc.request,
            CONTRIBUTION_WITHDRAW_KEYS,
          )) as unknown as WithdrawContributionRequest;
          const withdrawn = await repo.withdrawContribution(actor, contributionId, body, idemKey);
          return jsonResponse(withdrawn, {
            status: 200,
            requestId: rc.requestId,
            locale: rc.locale,
            cacheControl: "no-store",
          });
        }

        // 8. POST /api/v1/reviews/{id}/decisions
        if (reviewDecisionMatch) {
          if (method !== "POST") {
            return methodNotAllowed("POST", rc.requestId, rc.locale);
          }
          const reviewer = await resolveActor(rc, "review.decide");
          if (!reviewer.isReviewer) {
            throw new AppError("FORBIDDEN", "Independent reviewer authorization is required.");
          }
          const idemKey = requireIdempotencyKey(rc.request);
          const contributionId = decodeURIComponent(reviewDecisionMatch[1]!);
          const body = (await parseStrictJsonObject(
            rc.request,
            REVIEW_DECISION_KEYS,
          )) as unknown as ReviewDecisionRequest;
          const result = await repo.decideContributionReview(reviewer, contributionId, body, idemKey);
          return jsonResponse(result, {
            status: 200,
            requestId: rc.requestId,
            locale: rc.locale,
            cacheControl: "no-store",
          });
        }

        return null;
      } catch (err) {
        return errorResponse(toAppError(err), rc.requestId, rc.locale);
      }
    },
  };
}
