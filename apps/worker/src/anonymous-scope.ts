// Anonymous browser sessions are only valid for forms that allow anonymous use
// (published definition auth === "anonymous" or allowAnonymous === true), and only
// for the single form the session was issued for.

export interface AnonymousScope {
  principalId: string;
  formSlug: string | null;
}

function cookieValue(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=") || null;
  }
  return null;
}

export async function anonymousSessionOf(request: Request, db: D1Database): Promise<AnonymousScope | null> {
  const cookie = request.headers.get("cookie");
  const sid = cookieValue(cookie, "__Host-a2aform") ?? cookieValue(cookie, "a2aform_local_session");
  if (!sid) return null;
  const row = await db
    .prepare("SELECT principal_id, kind, anonymous_form_slug, expires_at, revoked_at FROM sessions WHERE session_id = ?1 LIMIT 1")
    .bind(sid)
    .first<{ principal_id: string; kind: string; anonymous_form_slug: string | null; expires_at: number; revoked_at: number | null }>();
  if (!row || row.kind !== "ANONYMOUS" || row.revoked_at || row.expires_at <= Date.now()) return null;
  return { principalId: row.principal_id, formSlug: row.anonymous_form_slug };
}

export function formAllowsAnonymous(definition: Record<string, unknown> | null | undefined): boolean {
  if (!definition) return false;
  return definition.auth === "anonymous" || definition.allowAnonymous === true;
}

async function publishedDefinition(db: D1Database, tenantId: string, slug: string) {
  const row = await db
    .prepare(
      "SELECT f.enabled, fv.definition_json FROM forms f JOIN form_versions fv ON fv.tenant_id = f.tenant_id AND fv.form_id = f.form_id WHERE f.tenant_id = ?1 AND f.slug = ?2 ORDER BY fv.form_version DESC LIMIT 1",
    )
    .bind(tenantId, slug)
    .first<{ enabled: number; definition_json: string }>();
  if (!row || row.enabled !== 1) return null;
  try {
    return JSON.parse(row.definition_json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function tenantOfHost(db: D1Database, request: Request, url: URL): Promise<string | null> {
  const host = (request.headers.get("host") ?? url.host).toLowerCase().split(":")[0] ?? "";
  const row = await db.prepare("SELECT tenant_id FROM tenant_hosts WHERE hostname = ?1 AND state = 'ACTIVE'").bind(host).first<{ tenant_id: string }>();
  return row?.tenant_id ?? null;
}

function deny(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ code, message }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * Returns a denial response when an anonymous session is requested or used outside
 * forms that allow anonymous use; otherwise null so normal routing continues.
 */
export async function enforceAnonymousScope(request: Request, env: { DB?: D1Database }): Promise<Response | null> {
  const db = env.DB;
  if (!db) return null;
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/auth/anonymous" && request.method.toUpperCase() === "POST") {
    const body = (await request.clone().json().catch(() => ({}))) as { formSlug?: unknown };
    if (typeof body.formSlug !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(body.formSlug)) return null;
    const tenantId = await tenantOfHost(db, request, url);
    if (!tenantId) return null;
    const def = await publishedDefinition(db, tenantId, body.formSlug);
    if (!def) return deny(404, "FORM_NOT_FOUND", "Form not found.");
    if (!formAllowsAnonymous(def)) return deny(403, "ANONYMOUS_NOT_ALLOWED", "This form requires organization sign-in.");
    return null;
  }

  const isCaseApi =
    path.startsWith("/api/v1/cases/") ||
    path.startsWith("/api/v1/confirmations/") ||
    /^\/api\/v1\/forms\/[a-z0-9-]+\/cases$/.test(path) ||
    path.startsWith("/api/v1/staff/") ||
    path.startsWith("/api/v1/admin/") ||
    path.startsWith("/api/v1/reviewer/");
  if (!isCaseApi) return null;
  const anon = await anonymousSessionOf(request, db);
  if (!anon) return null;

  const slugMatch = /^\/api\/v1\/forms\/([a-z0-9][a-z0-9-]{0,79})\/cases$/.exec(path);
  let slug: string | null = slugMatch?.[1] ?? null;
  let tenantId: string | null = null;
  if (!slug) {
    const caseMatch = /^\/api\/v1\/(?:staff\/|reviewer\/)?cases\/([^/]+)/.exec(path);
    const confMatch = /^\/api\/v1\/confirmations\/([^/]+)/.exec(path);
    let row: { tenant_id: string; slug: string } | null = null;
    if (caseMatch) {
      row = await db
        .prepare("SELECT c.tenant_id, f.slug FROM cases c JOIN forms f ON f.tenant_id = c.tenant_id AND f.form_id = c.form_id WHERE c.case_id = ?1 LIMIT 1")
        .bind(decodeURIComponent(caseMatch[1]!))
        .first<{ tenant_id: string; slug: string }>();
    } else if (confMatch) {
      row = await db
        .prepare("SELECT c.tenant_id, f.slug FROM confirmations k JOIN cases c ON c.tenant_id = k.tenant_id AND c.case_id = k.case_id JOIN forms f ON f.tenant_id = c.tenant_id AND f.form_id = c.form_id WHERE k.confirmation_id = ?1 LIMIT 1")
        .bind(decodeURIComponent(confMatch[1]!))
        .first<{ tenant_id: string; slug: string }>();
    }
    if (row) {
      slug = row.slug;
      tenantId = row.tenant_id;
    }
  }
  if (path.startsWith("/api/v1/staff/") || path.startsWith("/api/v1/admin/") || path.startsWith("/api/v1/reviewer/")) {
    return deny(403, "FORBIDDEN", "Anonymous sessions cannot use staff or administration endpoints.");
  }
  if (!slug) return null;
  if (anon.formSlug !== slug) return deny(403, "ANONYMOUS_SESSION_SCOPE_MISMATCH", "Anonymous session is not valid for this form.");
  tenantId ??= await tenantOfHost(db, request, url);
  if (!tenantId) return deny(403, "ANONYMOUS_NOT_ALLOWED", "This form requires organization sign-in.");
  const def = await publishedDefinition(db, tenantId, slug);
  if (!formAllowsAnonymous(def)) return deny(403, "ANONYMOUS_NOT_ALLOWED", "This form requires organization sign-in.");
  return null;
}
