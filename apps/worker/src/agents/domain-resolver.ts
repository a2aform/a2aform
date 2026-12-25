// Fixed-domain resolution and same-origin multi-resource link discovery (AF-001, AF-003, EX-15).
import {
  AgentError,
  type VerifiedDomainRegistry,
  type VerifiedTenantOrigin,
} from "./contracts.ts";

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,79}$/;
const RESOURCE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

const SENSITIVE_QUERY_KEYS = new Set([
  "token",
  "access_token",
  "id_token",
  "refresh_token",
  "code",
  "secret",
  "password",
  "session",
  "cookie",
  "authorization",
  "fields",
  "answers",
  "ssn",
  "idnumber",
  "applicantid",
  "private_data",
  "privatedata",
]);

export interface ResolvedFormTarget {
  tenant: VerifiedTenantOrigin;
  origin: string;
  slug: string;
  canonicalFormUrl: string;
  manifestUrl: string;
}

export type ParsedResourceRouteKind =
  | "official_form"
  | "simulation"
  | "public_index"
  | "catalog_item"
  | "template_detail"
  | "downloadable_template"
  | "guide"
  | "existing_case";

export interface ResolvedResourceTarget {
  tenant: VerifiedTenantOrigin;
  origin: string;
  routeKind: ParsedResourceRouteKind;
  slug?: string;
  resourceId?: string;
  caseId?: string;
  canonicalUrl: string;
  manifestUrl?: string;
}

function parseAndValidateOrigin(
  rawUrl: string,
  registry: VerifiedDomainRegistry,
  requestId: string,
): { parsed: URL; tenant: VerifiedTenantOrigin } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AgentError(400, "INVALID_FORM_URL", "Invalid form URL format.", requestId);
  }

  const isLoopback = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  const allowLocalHttp =
    parsed.protocol === "http:" && isLoopback && registry.resolveOrigin(parsed.origin) !== null;
  if (parsed.protocol !== "https:" && !allowLocalHttp) {
    throw new AgentError(
      400,
      "HTTPS_REQUIRED",
      "Only HTTPS form URLs are permitted.",
      requestId,
    );
  }

  if (parsed.username || parsed.password) {
    throw new AgentError(
      400,
      "CREDENTIALS_IN_URL_FORBIDDEN",
      "Credentials must never be embedded in form URLs.",
      requestId,
    );
  }

  for (const key of parsed.searchParams.keys()) {
    if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
      throw new AgentError(
        400,
        "SENSITIVE_QUERY_FORBIDDEN",
        "Sensitive tokens, credentials, or private applicant data must not be passed in URL query parameters.",
        requestId,
      );
    }
  }

  if (parsed.hash && /(?:token|secret|password|cookie|session)=/i.test(parsed.hash)) {
    throw new AgentError(
      400,
      "SENSITIVE_QUERY_FORBIDDEN",
      "Sensitive tokens or private data must not be embedded in URL fragments.",
      requestId,
    );
  }

  const tenant = registry.resolveOrigin(parsed.origin);
  if (!tenant) {
    throw new AgentError(
      403,
      "UNVERIFIED_TENANT_ORIGIN",
      "This form origin is not in the verified domain registry.",
      requestId,
    );
  }

  return { parsed, tenant };
}

/**
 * Parses and validates an official form URL (/f/{slug}) against the verified domain registry.
 * Rejects non-HTTPS, embedded credentials, sensitive query parameters,
 * unknown tenants, and non-/f/{slug} paths.
 */
export function resolveFormUrl(
  rawFormUrl: string,
  registry: VerifiedDomainRegistry,
  requestId = "req_resolve",
): ResolvedFormTarget {
  const { parsed, tenant } = parseAndValidateOrigin(rawFormUrl, registry, requestId);

  const match = parsed.pathname.match(/^\/f\/([^/]+)$/);
  if (!match?.[1] || !SLUG_PATTERN.test(match[1])) {
    throw new AgentError(
      400,
      "INVALID_FORM_PATH",
      "Form URL path must match /f/{slug}.",
      requestId,
    );
  }

  const slug = match[1];
  const canonicalFormUrl = `${tenant.origin}/f/${slug}`;
  const manifestUrl = `${tenant.origin}/api/v1/forms/${slug}/manifest`;

  return {
    tenant,
    origin: tenant.origin,
    slug,
    canonicalFormUrl,
    manifestUrl,
  };
}

/**
 * Parses and validates any ordinary A2A Form HTTPS URL across all supported resource paths:
 * - /f/{slug} -> official_form (may upgrade to correction_request or existing_case when authenticated)
 * - /simulate/{scenarioId} -> simulation
 * - /catalog -> public_index
 * - /catalog/{id} -> catalog_item (refined to public_index / guide / template_detail / downloadable_template / simulation)
 * - /guides/{id} -> guide
 * - /templates/{id} -> template_detail
 * - /templates/{id}/download or /downloads/{id} -> downloadable_template
 * - /cases/{caseId} -> existing_case (always requires authentication + ownership check)
 */
export function resolveResourceUrl(
  rawUrl: string,
  registry: VerifiedDomainRegistry,
  requestId = "req_resolve",
): ResolvedResourceTarget {
  const { parsed, tenant } = parseAndValidateOrigin(rawUrl, registry, requestId);
  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";

  const formMatch = pathname.match(/^\/f\/([^/]+)$/);
  if (formMatch?.[1] && SLUG_PATTERN.test(formMatch[1])) {
    const slug = formMatch[1];
    return {
      tenant,
      origin: tenant.origin,
      routeKind: "official_form",
      slug,
      canonicalUrl: `${tenant.origin}/f/${slug}`,
      manifestUrl: `${tenant.origin}/api/v1/forms/${slug}/manifest`,
    };
  }

  const simMatch = pathname.match(/^\/simulate\/([^/]+)$/);
  if (simMatch?.[1] && RESOURCE_ID_PATTERN.test(simMatch[1])) {
    const resourceId = simMatch[1];
    return {
      tenant,
      origin: tenant.origin,
      routeKind: "simulation",
      resourceId,
      canonicalUrl: `${tenant.origin}/simulate/${resourceId}`,
    };
  }

  if (pathname === "/catalog" || pathname === "/") {
    return {
      tenant,
      origin: tenant.origin,
      routeKind: "public_index",
      canonicalUrl: `${tenant.origin}/catalog`,
    };
  }

  const catalogItemMatch = pathname.match(/^\/catalog\/([^/]+)$/);
  if (catalogItemMatch?.[1] && RESOURCE_ID_PATTERN.test(catalogItemMatch[1])) {
    const resourceId = catalogItemMatch[1];
    return {
      tenant,
      origin: tenant.origin,
      routeKind: "catalog_item",
      resourceId,
      canonicalUrl: `${tenant.origin}/catalog/${resourceId}`,
    };
  }

  const guideMatch = pathname.match(/^\/guides\/([^/]+)$/);
  if (guideMatch?.[1] && RESOURCE_ID_PATTERN.test(guideMatch[1])) {
    const resourceId = guideMatch[1];
    return {
      tenant,
      origin: tenant.origin,
      routeKind: "guide",
      resourceId,
      canonicalUrl: `${tenant.origin}/guides/${resourceId}`,
    };
  }

  const tplDownloadMatch = pathname.match(/^\/(?:templates\/([^/]+)\/download|downloads\/([^/]+))$/);
  const dlId = tplDownloadMatch?.[1] ?? tplDownloadMatch?.[2];
  if (dlId && RESOURCE_ID_PATTERN.test(dlId)) {
    return {
      tenant,
      origin: tenant.origin,
      routeKind: "downloadable_template",
      resourceId: dlId,
      canonicalUrl: `${tenant.origin}/templates/${dlId}/download`,
    };
  }

  const tplMatch = pathname.match(/^\/templates\/([^/]+)$/);
  if (tplMatch?.[1] && RESOURCE_ID_PATTERN.test(tplMatch[1])) {
    const resourceId = tplMatch[1];
    return {
      tenant,
      origin: tenant.origin,
      routeKind: "template_detail",
      resourceId,
      canonicalUrl: `${tenant.origin}/templates/${resourceId}`,
    };
  }

  const caseMatch = pathname.match(/^\/cases\/([^/]+)$/);
  if (caseMatch?.[1] && RESOURCE_ID_PATTERN.test(caseMatch[1])) {
    const caseId = caseMatch[1];
    return {
      tenant,
      origin: tenant.origin,
      routeKind: "existing_case",
      caseId,
      canonicalUrl: `${tenant.origin}/cases/${caseId}`,
    };
  }

  throw new AgentError(
    400,
    "INVALID_RESOURCE_PATH",
    "URL path is not a recognized A2A Form resource path (/f/{slug}, /simulate/{id}, /catalog, /catalog/{id}, /guides/{id}, /templates/{id}, /downloads/{id}, /cases/{id}).",
    requestId,
  );
}

export interface ManifestDiscoveryCheck {
  trusted: boolean;
  manifestUrl?: string;
  reason?: "CROSS_ORIGIN_MANIFEST" | "CROSS_ORIGIN_REDIRECT" | "INVALID_MANIFEST_LINK";
  fallbackFormUrl: string;
}

/**
 * Validates a discovered <link rel="alternate" type="application/json" href="...">
 * or redirect target from a form page. Cross-origin manifest links or redirects
 * are strictly rejected (AF-003) so external origins receive zero fields/attachments/tokens.
 */
export function validateSameOriginManifestLink(
  formUrl: string,
  discoveredHref: string,
  redirectLocation?: string,
): ManifestDiscoveryCheck {
  const base = new URL(formUrl);

  let target: URL;
  try {
    target = new URL(discoveredHref, base);
  } catch {
    return {
      trusted: false,
      reason: "INVALID_MANIFEST_LINK",
      fallbackFormUrl: formUrl,
    };
  }

  if (target.protocol !== "https:" || target.origin !== base.origin) {
    return {
      trusted: false,
      reason: "CROSS_ORIGIN_MANIFEST",
      fallbackFormUrl: formUrl,
    };
  }

  if (redirectLocation) {
    let redirected: URL;
    try {
      redirected = new URL(redirectLocation, target);
    } catch {
      return {
        trusted: false,
        reason: "CROSS_ORIGIN_REDIRECT",
        fallbackFormUrl: formUrl,
      };
    }
    if (redirected.protocol !== "https:" || redirected.origin !== base.origin) {
      return {
        trusted: false,
        reason: "CROSS_ORIGIN_REDIRECT",
        fallbackFormUrl: formUrl,
      };
    }
  }

  return {
    trusted: true,
    manifestUrl: target.toString(),
    fallbackFormUrl: formUrl,
  };
}

/**
 * Extracts <link rel="alternate" type="application/json" href="..."> from form HTML
 * and verifies same-origin trust before any agent uses it.
 */
export function discoverManifestFromHtml(formUrl: string, html: string): ManifestDiscoveryCheck {
  const linkTagRegex = /<link\b[^>]*>/gi;
  const tags = html.match(linkTagRegex) ?? [];

  for (const tag of tags) {
    const rel = tag.match(/\brel\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase();
    const type = tag.match(/\btype\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase();
    const href = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    if (rel === "alternate" && type === "application/json" && href) {
      return validateSameOriginManifestLink(formUrl, href);
    }
  }

  return {
    trusted: false,
    reason: "INVALID_MANIFEST_LINK",
    fallbackFormUrl: formUrl,
  };
}

function effectivePort(url: URL): string {
  if (url.port) return url.port;
  return url.protocol === "https:" ? "443" : "80";
}

export function isLoopbackFormHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h.endsWith(".localhost");
}

/**
 * Loopback origins are told apart by port, so a verified loopback hostname only counts as the
 * same deployment when the port matches the request's port. Non-loopback form URLs must use
 * HTTPS on the default port.
 */
export function formOriginPortCompatible(formOrigin: string, requestOrigin: string): boolean {
  const form = new URL(formOrigin);
  const req = new URL(requestOrigin);
  if (isLoopbackFormHostname(form.hostname)) {
    return effectivePort(form) === effectivePort(req) && form.protocol === req.protocol;
  }
  return form.protocol === "https:" && (form.port === "" || form.port === "443");
}

/**
 * formUrl must point at the origin the request arrived on, or at another verified ACTIVE
 * domain of the same tenant. Anything else (foreign origin, another tenant's domain, another
 * local port) is rejected so responses never echo a foreign link as the original form.
 */
export async function assertFormUrlOriginAllowed(
  formUrl: string,
  request: Request,
  requestTenant: VerifiedTenantOrigin,
  registry: VerifiedDomainRegistry,
  requestId: string,
): Promise<void> {
  const requestOrigin = new URL(request.url).origin;
  let formOrigin: string;
  try {
    formOrigin = new URL(formUrl).origin;
  } catch {
    throw new AgentError(400, "INVALID_FORM_URL", "Invalid form URL format.", requestId);
  }
  if (formOrigin === requestOrigin) return;

  const checker = registry.isFormOriginBoundToRequestTenant;
  if (checker && formOriginPortCompatible(formOrigin, requestOrigin)) {
    const bound = await checker.call(registry, formOrigin, requestOrigin, requestTenant.tenantId);
    if (bound) return;
  }
  throw new AgentError(
    403,
    "FORM_URL_ORIGIN_NOT_ALLOWED",
    "formUrl must use this deployment's own origin or a verified active domain of this organization.",
    requestId,
  );
}
