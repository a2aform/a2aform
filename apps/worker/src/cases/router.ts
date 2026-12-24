import type {
  D1CaseRepository} from "../../../../packages/adapters/d1/src/index.ts";
import { fileStorageMessage } from "../../../../packages/adapters/files/unavailable.ts";
import { localizeCaseCorrectionReason } from "../../../../packages/forms/src/correction-reason.ts";
import {
  RepositoryError,
  type TenantContext,
  type UploadMetadata,
} from "../../../../packages/adapters/d1/src/index.ts";

/**
 * Adds same-origin, relative discovery endpoints to the served manifest so an assistant
 * that started from the ordinary form link can find the MCP endpoint, the A2A endpoint and
 * the Agent Card. Relative paths only: nothing points at another origin. Channels that the
 * form disables are omitted. The stored definition is not changed.
 */
export function withDiscoveryEndpoints(manifest: Record<string, unknown>, slug: string): Record<string, unknown> {
  const caps = (manifest.capabilities ?? {}) as { mcp?: boolean; a2a?: boolean };
  const endpoints: Record<string, string> = {
    form: `/f/${slug}`,
    manifest: `/api/v1/forms/${slug}/manifest`,
  };
  if (caps.mcp !== false) endpoints.mcp = "/mcp";
  if (caps.a2a !== false) {
    endpoints.a2a = "/a2a";
    endpoints.agentCard = "/.well-known/agent-card.json";
  }
  const { endpoints: _drop, ...rest } = manifest;
  return { ...rest, endpoints };
}

export interface AuthResolver {
  resolve(request: Request): Promise<TenantContext | null>;
}

export interface AttachmentIngress {
  ingest(input: {
    ctx: TenantContext;
    caseId: string;
    fieldKey: string;
    file: File;
  }): Promise<UploadMetadata>;
  /** False when no durable file storage is configured on a hosted deployment; uploads then fail closed. */
  storageAvailable?: boolean;
}

export interface CasesRouterDeps {
  repo: D1CaseRepository;
  auth: AuthResolver;
  attachments?: AttachmentIngress;
}

const LEASE_MISMATCH_TEMPLATES: Record<string, { message: string; suggestion: string }> = {
  "zh-CN": {
    message: "证明上的编号是 {actual}，租约上的编号是 {expected}。请只更换签署证明。",
    suggestion: "请只替换为对应合同编号的签署证明，其他材料已保留。",
  },
  en: {
    message: "The proof shows {actual}, but the lease shows {expected}. Replace only the proof of signing.",
    suggestion: "Replace only the proof of signing with the document matching your lease number.",
  },
  ja: {
    message: "証明書の番号は {actual}、契約書の番号は {expected} です。署名の証明書だけを差し替えてください。",
    suggestion: "契約番号が一致する署名の証明書だけを差し替えてください。",
  },
  es: {
    message: "El comprobante indica {actual} y el contrato indica {expected}. Cambia solo el comprobante de firma.",
    suggestion: "Reemplaza solo el comprobante de firma con el número de contrato correcto.",
  },
};

function localizePrecheck<T extends { issues?: Array<{ code: string; message: string; suggestion: string }> }>(
  result: T,
  lang: string,
): T {
  if (!result.issues) return result;
  const tpl = LEASE_MISMATCH_TEMPLATES[lang] ?? LEASE_MISMATCH_TEMPLATES["zh-CN"]!;
  return {
    ...result,
    issues: result.issues.map((iss) => {
      if (iss.code === "LEASE_NO_MISMATCH" && iss.message.startsWith("__LEASE_NO_MISMATCH__:")) {
        const [, actual = "", expected = ""] = iss.message.split(":");
        return {
          ...iss,
          message: tpl.message.replace("{actual}", actual).replace("{expected}", expected),
          suggestion: tpl.suggestion,
        };
      }
      return iss;
    }),
  };
}

const SUPPORTED_LANGS = ["zh-CN", "en", "ja", "es"] as const;

export function negotiateLanguage(
  acceptLanguage: string | null,
  available: readonly string[] = SUPPORTED_LANGS,
  defaultLanguage = "zh-CN",
): string {
  if (!acceptLanguage) return defaultLanguage;
  const availLower = new Map(available.map((l) => [l.toLowerCase(), l]));
  const parts = acceptLanguage
    .split(",")
    .map((p) => {
      const [tag = '', ...params] = p.trim().split(";");
      const qParam = params.find((x) => x.trim().startsWith("q="));
      const q = qParam ? Number(qParam.trim().slice(2)) : 1;
      return { tag: tag.trim().toLowerCase(), q: Number.isFinite(q) ? q : 0 };
    })
    .sort((a, b) => b.q - a.q);

  for (const { tag } of parts) {
    if (!tag) continue;
    const exact = availLower.get(tag);
    if (exact) return exact;
    const prefix = tag.split("-")[0];
    for (const [k, orig] of availLower.entries()) {
      if (k === prefix || k.startsWith(prefix + "-")) return orig;
    }
  }
  return defaultLanguage;
}

function jsonResponse(
  body: unknown,
  status: number,
  language = "zh-CN",
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Language": language,
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

// 409 when confirming a link that was already used (or invalidated). The repository
// message is English; the API answers in the request language. Code and status are unchanged.
const CONFIRMATION_NO_LONGER_VALID = "This confirmation is no longer valid.";
const CONFIRMATION_NO_LONGER_VALID_MESSAGES: Record<string, string> = {
  "zh-CN": "此确认链接已不能再用于确认，可能已提交过或已失效。请查看申请进度，或重新检查后再申请确认。",
  en: "This confirmation link can no longer be used to confirm. It may already have been submitted or is no longer valid. Check the application status, or run the checks again.",
  ja: "この確認リンクはもう確認に使えません。すでに提出済みか、無効になっています。申請状況を確認するか、もう一度チェックしてください。",
  es: "Este enlace de confirmación ya no se puede usar para confirmar. Puede que ya se haya enviado o que ya no sea válido. Revisa el estado de la solicitud o repite la comprobación.",
};
function confirmationNoLongerValidMessage(locale: string | null | undefined): string {
  const l = (locale ?? "").toLowerCase();
  const key = l.startsWith("zh") ? "zh-CN" : l.startsWith("ja") ? "ja" : l.startsWith("es") ? "es" : l.startsWith("en") ? "en" : "zh-CN";
  return CONFIRMATION_NO_LONGER_VALID_MESSAGES[key]!;
}

function errorResponse(
  status: number,
  code: string,
  message: string,
  requestId: string,
  language = "zh-CN",
  key?: string,
): Response {
  return jsonResponse(
    { code, message, requestId, ...(key ? { key } : {}) },
    status,
    language,
  );
}

async function parseJsonObject(request: Request): Promise<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new RepositoryError("INVALID_JSON", 400, "Request body must be valid JSON.");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new RepositoryError("INVALID_BODY", 400, "Request body must be a JSON object.");
  }
  return raw as Record<string, unknown>;
}

function requireIdempotencyHeader(request: Request): string {
  const key = request.headers.get("Idempotency-Key") ?? "";
  if (key.length < 16 || key.length > 128) {
    throw new RepositoryError(
      "INVALID_IDEMPOTENCY_KEY",
      400,
      "Idempotency-Key header is required and must be 16..128 characters.",
    );
  }
  return key;
}

function requireVersion(body: Record<string, unknown>): number {
  const v = body.version;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
    throw new RepositoryError("INVALID_VALUE", 400, "version must be a positive integer.");
  }
  return v;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Creates a Cloudflare Worker-compatible Fetch handler for all G03 applicant & review routes.
 * Returns null when the pathname does not belong to the cases/forms/confirmations API
 * so G00's root router can fall through to other lanes or static assets.
 */
export function createCasesRouter(deps: CasesRouterDeps) {
  const { repo, auth, attachments } = deps;

  return async function handleCasesRequest(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();
    const fallbackReqId = `req_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const reqLang = negotiateLanguage(request.headers.get("Accept-Language"));

    // Match routes first so non-matching paths return null cleanly
    const manifestMatch = pathname.match(/^\/api\/v1\/forms\/([a-z0-9][a-z0-9-]{0,79})\/manifest$/);
    const formCasesMatch = pathname.match(/^\/api\/v1\/forms\/([a-z0-9][a-z0-9-]{0,79})\/cases$/);
    const caseMatch = pathname.match(/^\/api\/v1\/cases\/([^/]+)$/);
    const caseSubMatch = pathname.match(
      /^\/api\/v1\/cases\/([^/]+)\/(attachments|prechecks|confirmations|corrections|review|withdraw)$/,
    );
    const caseAttachKeyMatch = pathname.match(/^\/api\/v1\/cases\/([^/]+)\/attachments\/([^/]+)$/);
    const corrResolveMatch = pathname.match(/^\/api\/v1\/cases\/([^/]+)\/corrections\/resolve$/);
    const confirmPageMatch = pathname.match(/^\/confirm\/([^/]+)$/);
    const confirmApproveMatch = pathname.match(/^\/api\/v1\/confirmations\/([^/]+)\/approve$/);
    const reviewerInboxMatch = pathname === "/api/v1/reviewer/inbox";
    const reviewerCaseMatch = pathname.match(/^\/api\/v1\/reviewer\/cases\/([^/]+)$/);

    if (
      !manifestMatch &&
      !formCasesMatch &&
      !caseMatch &&
      !caseSubMatch &&
      !caseAttachKeyMatch &&
      !corrResolveMatch &&
      !confirmPageMatch &&
      !confirmApproveMatch &&
      !reviewerInboxMatch &&
      !reviewerCaseMatch
    ) {
      return null;
    }

    let requestId = fallbackReqId;
    try {
      const ctx = await auth.resolve(request);
      if (!ctx) {
        return errorResponse(401, "UNAUTHENTICATED", "Authentication is required.", requestId, reqLang);
      }
      requestId = ctx.requestId || fallbackReqId;

      // 1. GET /api/v1/forms/:slug/manifest
      if (manifestMatch) {
        if (method !== "GET") {
          return errorResponse(405, "METHOD_NOT_ALLOWED", "Method not allowed.", requestId, reqLang);
        }
        const form = await repo.getPublishedFormBySlug(ctx.tenantId, manifestMatch[1]!);
        if (!form || !form.enabled) {
          return errorResponse(404, "NOT_FOUND", "Form not found.", requestId, reqLang);
        }
        const qLang = url.searchParams.get("lang");
        const lang = negotiateLanguage(
          qLang || request.headers.get("Accept-Language"),
          form.manifest.languages,
          form.manifest.defaultLanguage,
        );
        const raw = form.manifest as unknown as Record<string, unknown>;
        const isPrivate = raw.visibility === "private" || raw.isPrivate === true;
        if (isPrivate) {
          if (!ctx.actorId || ctx.actorId === "anonymous") {
            return errorResponse(401, "UNAUTHENTICATED", "Authentication is required to view this private form.", requestId, reqLang);
          }
          const allowed = Array.isArray(raw.allowedApplicants) ? (raw.allowedApplicants as string[]) : null;
          if (allowed && !allowed.includes(ctx.actorId)) {
            return errorResponse(403, "FORBIDDEN", "You do not have permission to access this private form.", requestId, reqLang);
          }
        }
        const localesMap = raw.locales as Record<string, Record<string, unknown>> | undefined;
        const rawLocalized = localesMap?.[lang] ?? (() => {
          const { locales: _drop, ...rest } = raw;
          return rest;
        })();
        const { allowedApplicants: _stripAllowed, ...localized } = rawLocalized as Record<string, unknown>;
        return jsonResponse(withDiscoveryEndpoints(localized, manifestMatch[1]!), 200, lang);
      }

      // 2. GET / POST /api/v1/forms/:slug/cases
      if (formCasesMatch) {
        const slug = formCasesMatch[1]!;
        if (method === "GET") {
          const cursor = url.searchParams.get("cursor") ?? undefined;
          const result = await repo.listMyCases(ctx, slug, { cursor });
          return jsonResponse(result, 200, reqLang);
        }
        if (method === "POST") {
          const idemKey = requireIdempotencyHeader(request);
          const body = await parseJsonObject(request);
          const fv = body.formVersion;
          if (typeof fv !== "number" || !Number.isInteger(fv) || fv < 1) {
            throw new RepositoryError("INVALID_VALUE", 400, "formVersion must be a positive integer.");
          }
          const created = await repo.createCase(ctx, slug, { formVersion: fv }, idemKey);
          return jsonResponse(created, 201, reqLang);
        }
        return errorResponse(405, "METHOD_NOT_ALLOWED", "Method not allowed.", requestId, reqLang);
      }

      // 3. GET / PATCH /api/v1/cases/:caseId
      if (caseMatch) {
        const caseId = decodeURIComponent(caseMatch[1]!);
        if (method === "GET") {
          const view = await repo.getCase(ctx, caseId);
          return jsonResponse(localizeCaseCorrectionReason(view, reqLang), 200, reqLang);
        }
        if (method === "PATCH") {
          const idemKey = requireIdempotencyHeader(request);
          const body = await parseJsonObject(request);
          const version = requireVersion(body);
          const allowedBodyKeys = new Set(["version", "fields", "manualReviewReason"]);
          for (const k of Object.keys(body)) {
            if (!allowedBodyKeys.has(k)) {
              throw new RepositoryError("INVALID_BODY", 400, `Unexpected property "${k}".`);
            }
          }
          const updated = await repo.patchCase(
            ctx,
            caseId,
            {
              version,
              fields: body.fields as Record<string, string | number | boolean | null | Array<Record<string, string | number | boolean | null>>> | undefined,
              manualReviewReason:
                "manualReviewReason" in body
                  ? (body.manualReviewReason as "alternativeUnavailable" | null)
                  : undefined,
            },
            idemKey,
          );
          return jsonResponse(updated, 200, reqLang);
        }
        return errorResponse(405, "METHOD_NOT_ALLOWED", "Method not allowed.", requestId, reqLang);
      }

      // 3b. DELETE /api/v1/cases/:caseId/attachments/:key
      if (caseAttachKeyMatch) {
        const caseId = decodeURIComponent(caseAttachKeyMatch[1]!);
        const attKey = decodeURIComponent(caseAttachKeyMatch[2]!);
        if (method !== "DELETE") {
          return errorResponse(405, "METHOD_NOT_ALLOWED", "Method not allowed.", requestId, reqLang);
        }
        const idemKey = requireIdempotencyHeader(request);
        const qVer = url.searchParams.get("version");
        let version = qVer !== null ? Number(qVer) : NaN;
        if (!Number.isInteger(version) || version < 1) {
          const body = await parseJsonObject(request).catch(() => ({}));
          version = requireVersion(body as Record<string, unknown>);
        }
        const view = await repo.deleteAttachment(ctx, caseId, { version, key: attKey }, idemKey);
        return jsonResponse(view, 200, reqLang);
      }

      // 4. Case sub-routes
      if (caseSubMatch) {
        const caseId = decodeURIComponent(caseSubMatch[1]!);
        const sub = caseSubMatch[2]!;
        if (method !== "POST") {
          return errorResponse(405, "METHOD_NOT_ALLOWED", "Method not allowed.", requestId, reqLang);
        }
        const idemKey = requireIdempotencyHeader(request);

        if (sub === "attachments") {
          if (attachments && attachments.storageAvailable === false) {
            // Fail closed before any attachment record (including the JSON binding fallback) is written.
            return errorResponse(
              503,
              "FILE_STORAGE_UNAVAILABLE",
              fileStorageMessage(reqLang, "upload"),
              requestId,
              reqLang,
            );
          }
          const contentType = request.headers.get("Content-Type") ?? "";
          if (contentType.includes("multipart/form-data")) {
            if (!attachments) {
              return errorResponse(
                503,
                "SERVICE_UNAVAILABLE",
                "Attachment ingress adapter is not configured.",
                requestId,
                reqLang,
              );
            }
            const formData = await request.formData();
            const versionRaw = formData.get("version");
            const keyRaw = formData.get("key");
            const fileRaw = formData.get("file");
            const version = Number(versionRaw);
            if (!Number.isInteger(version) || version < 1) {
              throw new RepositoryError("INVALID_VALUE", 400, "version must be a positive integer.");
            }
            if (typeof keyRaw !== "string" || !keyRaw) {
              throw new RepositoryError("INVALID_VALUE", 400, "key is required.");
            }
            if (!(fileRaw instanceof File)) {
              throw new RepositoryError("INVALID_VALUE", 400, "file is required.");
            }
            const upload = await attachments.ingest({
              ctx,
              caseId,
              fieldKey: keyRaw,
              file: fileRaw,
            });
            const view = await repo.putAttachment(ctx, caseId, { version, key: keyRaw, upload }, idemKey);
            return jsonResponse(view, 200, reqLang);
          }

          // Structured JSON fallback for pre-scanned upload binding
          const body = await parseJsonObject(request);
          const version = requireVersion(body);
          if (typeof body.key !== "string" || !body.upload || typeof body.upload !== "object") {
            throw new RepositoryError("INVALID_BODY", 400, "key and upload metadata are required.");
          }
          const view = await repo.putAttachment(
            ctx,
            caseId,
            { version, key: body.key, upload: body.upload as UploadMetadata },
            idemKey,
          );
          return jsonResponse(view, 200, reqLang);
        }

        const body = await parseJsonObject(request);
        const version = requireVersion(body);

        if (sub === "prechecks") {
          const result = await repo.precheckCase(ctx, caseId, { version, language: reqLang }, idemKey);
          return jsonResponse(localizePrecheck(result, reqLang), 200, reqLang);
        }
        if (sub === "confirmations") {
          if (typeof body.precheckId !== "string" || !body.precheckId) {
            throw new RepositoryError("INVALID_VALUE", 400, "precheckId is required.");
          }
          const conf = await repo.requestConfirmation(
            ctx,
            caseId,
            { version, precheckId: body.precheckId },
            idemKey,
          );
          return jsonResponse(conf, 201, reqLang);
        }
        if (sub === "corrections") {
          if (!Array.isArray(body.keys) || typeof body.reason !== "string") {
            throw new RepositoryError("INVALID_VALUE", 400, "keys array and reason string are required.");
          }
          const updated = await repo.requestCorrection(
            ctx,
            caseId,
            { version, keys: body.keys as string[], reason: body.reason },
            idemKey,
          );
          return jsonResponse(updated, 201, reqLang);
        }
        if (sub === "review") {
          const accepted = await repo.acceptCase(ctx, caseId, { version }, idemKey);
          return jsonResponse(accepted, 200, reqLang);
        }
        if (sub === "withdraw") {
          const withdrawn = await repo.withdrawCase(ctx, caseId, { version }, idemKey);
          return jsonResponse(withdrawn, 200, reqLang);
        }
      }

      // 5. POST /api/v1/cases/:caseId/corrections/resolve
      if (corrResolveMatch) {
        if (method !== "POST") {
          return errorResponse(405, "METHOD_NOT_ALLOWED", "Method not allowed.", requestId, reqLang);
        }
        const idemKey = requireIdempotencyHeader(request);
        const body = await parseJsonObject(request);
        const version = requireVersion(body);
        if (typeof body.resolutionNote !== "string") {
          throw new RepositoryError("INVALID_VALUE", 400, "resolutionNote is required.");
        }
        const updated = await repo.resolveEscalatedCorrection(
          ctx,
          decodeURIComponent(corrResolveMatch[1]!),
          { version, resolutionNote: body.resolutionNote },
          idemKey,
        );
        return jsonResponse(updated, 200, reqLang);
      }

      // 6. GET /confirm/:confirmationId (read-only personal confirmation preview; NEVER submits)
      if (confirmPageMatch) {
        if (method !== "GET") {
          return errorResponse(405, "METHOD_NOT_ALLOWED", "Method not allowed.", requestId, reqLang);
        }
        const preview = await repo.getConfirmationPreview(ctx, decodeURIComponent(confirmPageMatch[1]!));
        const accept = request.headers.get("Accept") ?? "";
        if (accept.includes("application/json")) {
          return jsonResponse(preview, 200, reqLang);
        }
        const html = `<!doctype html>
<html lang="${escapeHtml(reqLang)}">
<head><meta charset="utf-8"><title>${escapeHtml(preview.title)}</title></head>
<body>
  <main data-confirmation-id="${escapeHtml(preview.confirmationId)}" data-state="${escapeHtml(preview.state)}">
    <h1>${escapeHtml(preview.title)}</h1>
    <p data-recipient>${escapeHtml(preview.recipient)}</p>
    <p data-purpose>${escapeHtml(preview.purpose)}</p>
    <p data-expires-at>${escapeHtml(preview.expiresAt)}</p>
  </main>
</body>
</html>`;
        return new Response(html, {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Language": reqLang,
            "Cache-Control": "no-store",
          },
        });
      }

      // 7. POST /api/v1/confirmations/:confirmationId/approve
      if (confirmApproveMatch) {
        if (method !== "POST") {
          return errorResponse(405, "METHOD_NOT_ALLOWED", "Method not allowed.", requestId, reqLang);
        }
        const idemKey = requireIdempotencyHeader(request);
        const body = await parseJsonObject(request);
        const version = requireVersion(body);
        if (body.approved !== true) {
          throw new RepositoryError("INVALID_VALUE", 400, "approved must be true.");
        }
        const submitted = await repo.approveConfirmation(
          ctx,
          decodeURIComponent(confirmApproveMatch[1]!),
          { version, approved: true },
          idemKey,
        );
        return jsonResponse(submitted, 200, reqLang);
      }

      // 8. Reviewer read endpoints
      if (reviewerInboxMatch) {
        if (method !== "GET") {
          return errorResponse(405, "METHOD_NOT_ALLOWED", "Method not allowed.", requestId, reqLang);
        }
        const formId = url.searchParams.get("formId") ?? undefined;
        const items = await repo.listReviewerInbox(ctx, formId);
        return jsonResponse({ items }, 200, reqLang);
      }

      if (reviewerCaseMatch) {
        if (method !== "GET") {
          return errorResponse(405, "METHOD_NOT_ALLOWED", "Method not allowed.", requestId, reqLang);
        }
        const verParam = url.searchParams.get("version");
        const ver = verParam ? Number(verParam) : undefined;
        const detail = await repo.getReviewerSubmission(
          ctx,
          decodeURIComponent(reviewerCaseMatch[1]!),
          ver && Number.isInteger(ver) ? ver : undefined,
        );
        return jsonResponse(localizeCaseCorrectionReason(detail, reqLang), 200, reqLang);
      }

      return null;
    } catch (err) {
      if (err instanceof RepositoryError) {
        const message =
          err.code === "FILE_STORAGE_UNAVAILABLE"
            ? fileStorageMessage(reqLang, "upload")
            : err.code === "CONFIRMATION_INVALIDATED" && err.status === 409 && err.message === CONFIRMATION_NO_LONGER_VALID
              ? confirmationNoLongerValidMessage(reqLang)
              : err.message;
        return errorResponse(err.status, err.code, message, requestId, reqLang, err.key);
      }
      return errorResponse(500, "INTERNAL_ERROR", "An unexpected error occurred.", requestId, reqLang);
    }
  };
}
