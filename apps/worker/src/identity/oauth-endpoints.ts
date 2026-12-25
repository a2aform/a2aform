import {
  IdentityError,
  generateRandomToken,
  parseSessionCookie,
  type IdentityStore,
  type OAuthGrantService,
  type SessionManager,
  type CustomDomainService,
} from "../../../../packages/adapters/identity/src/index.ts";
import {
  AGENT_SCOPES,
  getRegisteredClient,
  isAcceptableRedirectUri,
  MAX_CLIENT_NAME_LENGTH,
  MAX_REDIRECT_URIS,
  MAX_REDIRECT_URI_LENGTH,
  checkRegistrationRateLimit,
  cleanupRegisteredClients,
  hashRegistrationIp,
  listConsentForms,
  makeRoomForClient,
  touchRegisteredClient,
  negotiateOAuthLocale,
  putRegisteredClient,
  redirectUriMatches,
  renderConsentPage,
  renderErrorPage,
  type OAuthBrowserDeps,
  type RegisteredOAuthClient,
} from "./oauth-browser.ts";

export interface OAuthEndpointDeps {
  store: IdentityStore;
  domainService: CustomDomainService;
  sessionManager: SessionManager;
  oauthService: OAuthGrantService;
  browser: OAuthBrowserDeps;
  oauthEnabled: boolean;
}

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version",
};

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...CORS_HEADERS, ...extra },
  });
}

function oauthError(error: string, description: string, status = 400): Response {
  return json({ error, error_description: description }, status);
}

export function issuerFor(request: Request, url: URL): string {
  const host = (request.headers.get("host") ?? url.host).toLowerCase();
  return `${url.protocol}//${host}`;
}

export function authorizationServerMetadata(issuer: string): Record<string, unknown> {
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...AGENT_SCOPES],
    authorization_response_iss_parameter_supported: true,
  };
}

export function protectedResourceMetadataForMcp(issuer: string): Record<string, unknown> {
  return {
    resource: `${issuer}/mcp`,
    authorization_servers: [issuer],
    scopes_supported: [...AGENT_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "A2A Form MCP",
  };
}

/** Paths handled by this module; returns null when the path is not one of them. */
export async function handleStandardOAuthRoutes(
  request: Request,
  deps: OAuthEndpointDeps,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  const isAsMetadata =
    path === "/.well-known/oauth-authorization-server" || path === "/.well-known/openid-configuration";
  const isMcpResourceMetadata =
    path === "/.well-known/oauth-protected-resource/mcp" || path === "/.well-known/oauth-protected-resource/mcp/";
  const isRegister = path === "/oauth/register";
  const isBrowserAuthorize = path === "/oauth/authorize" && method === "GET";
  if (!isAsMetadata && !isMcpResourceMetadata && !isRegister && !isBrowserAuthorize && path !== "/oauth/authorize") {
    return null;
  }
  if (path === "/oauth/authorize" && method === "POST") {
    const ct = request.headers.get("content-type") ?? "";
    if (!ct.includes("application/x-www-form-urlencoded")) return null; // legacy JSON consent from the web app
  } else if (path === "/oauth/authorize" && method !== "GET") {
    return null;
  }

  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { ...CORS_HEADERS, "access-control-max-age": "600" } });
  }

  const issuer = issuerFor(request, url);

  if (isAsMetadata || isMcpResourceMetadata) {
    if (method !== "GET" && method !== "HEAD") {
      return json({ error: "method_not_allowed" }, 405, { allow: "GET, HEAD" });
    }
    const body = isAsMetadata ? authorizationServerMetadata(issuer) : protectedResourceMetadataForMcp(issuer);
    return new Response(method === "HEAD" ? null : JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300", ...CORS_HEADERS },
    });
  }

  let tenantId: string;
  let organization: string;
  try {
    const rawHost = request.headers.get("host") ?? url.host;
    const { tenant } = await deps.domainService.resolveTenantByHost(rawHost, url.protocol);
    tenantId = tenant.tenantId;
    organization = tenant.displayName;
  } catch (err) {
    if (isRegister) return oauthError("invalid_request", "Unknown organization host.", 404);
    throw err;
  }

  if (isRegister) {
    if (method !== "POST") return json({ error: "method_not_allowed" }, 405, { allow: "POST" });
    return registerClient(request, deps, tenantId);
  }

  // /oauth/authorize GET or consent form POST
  const locale = negotiateOAuthLocale(url, request.headers.get("accept-language"));
  if (!deps.oauthEnabled) return renderErrorPage(locale, "unavailable", 503);

  let params: URLSearchParams;
  let form: URLSearchParams | null = null;
  if (method === "GET") {
    params = url.searchParams;
  } else {
    form = new URLSearchParams(await request.text());
    params = form;
  }

  const clientId = params.get("client_id") ?? "";
  const redirectUri = params.get("redirect_uri") ?? "";
  const state = params.get("state");

  // 1. Client and redirect URI must be valid before any redirect is allowed (no open redirect).
  const client = clientId ? await getRegisteredClient(deps.browser, tenantId, clientId) : null;
  if (!client) return renderErrorPage(locale, "invalid_client", 400);
  if (!redirectUri || !redirectUriMatches(client.redirectUris, redirectUri)) {
    return renderErrorPage(locale, "invalid_redirect", 400);
  }

  const redirectBack = (extra: Record<string, string>): Response => {
    const target = new URL(redirectUri);
    for (const [k, v] of Object.entries(extra)) target.searchParams.set(k, v);
    if (state !== null) target.searchParams.set("state", state);
    target.searchParams.set("iss", issuer);
    return new Response(null, { status: 303, headers: { location: target.toString(), "cache-control": "no-store" } });
  };

  // 2. Other parameter errors are reported to the validated redirect URI.
  if ((params.get("response_type") ?? "") !== "code") {
    return redirectBack({ error: "unsupported_response_type", error_description: "response_type must be code" });
  }
  const challenge = params.get("code_challenge") ?? "";
  const challengeMethod = params.get("code_challenge_method") ?? "";
  if (challengeMethod !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) {
    return redirectBack({ error: "invalid_request", error_description: "PKCE S256 code_challenge is required" });
  }
  const resource = params.get("resource");
  if (resource) {
    const normalized = resource.replace(/\/$/, "");
    if (normalized !== issuer && normalized !== `${issuer}/mcp`) {
      return redirectBack({ error: "invalid_target", error_description: "resource does not identify this service" });
    }
  }
  const scopeParam = (params.get("scope") ?? "").trim();
  const requested = scopeParam ? [...new Set(scopeParam.split(/\s+/))] : [...AGENT_SCOPES];
  const allowed = new Set<string>(AGENT_SCOPES);
  // Unknown or non-delegable scopes (e.g. submit/approve) are never granted.
  const scopes = requested.filter((s) => allowed.has(s));
  if (scopes.length === 0 || requested.some((s) => !allowed.has(s) && !/^(openid|profile|email|offline_access)$/.test(s))) {
    return redirectBack({ error: "invalid_scope", error_description: "Requested scope is not permitted for delegated assistants" });
  }

  // 3. The applicant must be signed in with their own browser session (OIDC login).
  const sessionId = parseSessionCookie(request.headers.get("cookie"));
  const session = sessionId ? await deps.sessionManager.validateSession(tenantId, sessionId) : null;
  if (!session || session.kind !== "USER") {
    if (method === "POST") return renderErrorPage(locale, "login_required", 401);
    const returnTo = url.pathname + url.search;
    return new Response(null, {
      status: 303,
      headers: {
        location: `/auth/login?returnTo=${encodeURIComponent(returnTo)}`,
        "cache-control": "no-store",
      },
    });
  }

  const forms = await listConsentForms(deps.browser, tenantId, session.principalId);

  if (method === "GET") {
    return renderConsentPage({
      url,
      locale,
      organization,
      principalId: session.principalId,
      client,
      redirectUri,
      scopes,
      forms,
      csrfToken: session.csrfToken,
      params: consentParams(params),
    });
  }

  // 4. Consent decision from the applicant's own browser: same-origin + session CSRF token.
  const originHeader = request.headers.get("origin");
  // Browsers send Origin on form POST navigations; with Referrer-Policy "same-origin" the
  // same-origin Referer is also present. "null" or a foreign origin is rejected.
  const sameOrigin =
    originHeader === issuer ||
    ((originHeader === null || originHeader === "null") && (request.headers.get("referer") ?? "").startsWith(issuer + "/"));
  const csrf = form?.get("csrf_token") ?? "";
  if (!sameOrigin || !csrf || csrf !== session.csrfToken) {
    return renderErrorPage(locale, "csrf", 403);
  }

  const decision = form?.get("decision") ?? "";
  if (decision !== "approve") {
    return redirectBack({ error: "access_denied", error_description: "The applicant declined the authorization" });
  }

  const formId = form?.get("form_id") ?? "";
  const chosen = forms.find((f) => f.formId === formId);
  if (!chosen) {
    const pageLocale = negotiateOAuthLocale(new URL(`https://x/?lang=${encodeURIComponent(form?.get("lang") ?? "")}`), null);
    return renderConsentError(pageLocale);
  }

  try {
    const issued = await deps.oauthService.createAuthorizationCode({
      tenantId,
      applicantId: session.principalId,
      isTrustedWebSession: true,
      clientId: client.clientId,
      formId: chosen.formId,
      formSlug: chosen.slug,
      requestedScopes: scopes,
      allowedFields: null,
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
      redirectUri,
    });
    // The applicant approved: the registration is in use and is kept by the scheduled cleanup.
    await touchRegisteredClient(deps.browser, tenantId, client.clientId).catch(() => undefined);
    return redirectBack({ code: issued.code });
  } catch (err) {
    if (err instanceof IdentityError) return renderErrorPage(locale, "unavailable", err.status);
    throw err;
  }
}

function renderConsentError(locale: Parameters<typeof renderErrorPage>[0]): Response {
  return renderErrorPage(locale, "form_required", 400);
}

const CONSENT_PARAM_KEYS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "scope",
  "state",
  "code_challenge",
  "code_challenge_method",
  "resource",
];

function consentParams(params: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of CONSENT_PARAM_KEYS) {
    const v = params.get(k);
    if (v !== null) out[k] = v;
  }
  return out;
}

async function registerClient(request: Request, deps: OAuthEndpointDeps, tenantId: string): Promise<Response> {
  if (!deps.oauthEnabled) return oauthError("temporarily_unavailable", "Assistant authorization is not configured.", 503);
  const text = await request.text();
  if (text.length > 16_384) return oauthError("invalid_client_metadata", "Registration request is too large.", 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return oauthError("invalid_client_metadata", "Registration request must be JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return oauthError("invalid_client_metadata", "Registration request must be a JSON object.");
  }
  const redirectUris = body.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {
    return oauthError("invalid_redirect_uri", "redirect_uris must be a non-empty array of at most " + MAX_REDIRECT_URIS + " URIs.");
  }
  for (const u of redirectUris) {
    if (typeof u !== "string" || u.length > MAX_REDIRECT_URI_LENGTH || !isAcceptableRedirectUri(u)) {
      return oauthError("invalid_redirect_uri", "Each redirect URI must be https, or http on a loopback host, at most " + MAX_REDIRECT_URI_LENGTH + " characters, without fragments.");
    }
  }
  if (new Set(redirectUris).size !== redirectUris.length) {
    return oauthError("invalid_redirect_uri", "redirect_uris must not contain duplicates.");
  }
  if (body.client_name !== undefined && typeof body.client_name !== "string") {
    return oauthError("invalid_client_metadata", "client_name must be a string.");
  }
  const authMethod = body.token_endpoint_auth_method;
  if (authMethod !== undefined && authMethod !== "none") {
    return oauthError("invalid_client_metadata", "Only public clients (token_endpoint_auth_method=none) are supported.");
  }
  const grantTypes = body.grant_types;
  if (grantTypes !== undefined && (!Array.isArray(grantTypes) || !grantTypes.includes("authorization_code"))) {
    return oauthError("invalid_client_metadata", "grant_types must include authorization_code.");
  }
  const responseTypes = body.response_types;
  if (responseTypes !== undefined && (!Array.isArray(responseTypes) || !responseTypes.includes("code"))) {
    return oauthError("invalid_client_metadata", "response_types must include code.");
  }
  const rawName = typeof body.client_name === "string" ? body.client_name : "";
  // Strip control characters; rendered escaped on the consent page.
  // Strip control and format characters (including bidi overrides); rendered escaped on the consent page.
  const clientName =
    [...rawName]
      .filter((ch) => !/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u.test(ch))
      .join("")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_CLIENT_NAME_LENGTH)
      .trim() || "MCP client";
  let clientUri: string | null = null;
  if (typeof body.client_uri === "string" && body.client_uri.length <= 2048) {
    try {
      const u = new URL(body.client_uri);
      if (u.protocol === "https:") clientUri = u.toString();
    } catch {
      clientUri = null;
    }
  }
  // Unauthenticated endpoint: fixed-window limits per client IP and per organization, and a cap on stored clients.
  const ipHash = await hashRegistrationIp(clientIp(request));
  const limit = await checkRegistrationRateLimit(deps.browser, tenantId, ipHash);
  if (!limit.allowed) {
    return json(
      { error: "temporarily_unavailable", error_description: "Too many client registrations. Try again later." },
      429,
      { "retry-after": String(limit.retryAfterSeconds) },
    );
  }
  if (!(await makeRoomForClient(deps.browser, tenantId))) {
    return oauthError("temporarily_unavailable", "This organization has reached its limit of registered clients.", 429);
  }
  const client: RegisteredOAuthClient = {
    tenantId,
    clientId: `mcp_client_${generateRandomToken(18)}`,
    clientName,
    clientUri,
    redirectUris: redirectUris as string[],
    createdAt: Date.now(),
    registeredIpHash: ipHash,
  };
  await putRegisteredClient(deps.browser, client);
  return json(
    {
      client_id: client.clientId,
      client_id_issued_at: Math.floor(client.createdAt / 1000),
      client_name: client.clientName,
      ...(client.clientUri ? { client_uri: client.clientUri } : {}),
      redirect_uris: client.redirectUris,
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    201,
  );
}

/** Client address for registration limits: Cloudflare's connecting IP (not client-spoofable), else a shared bucket. */
export function clientIp(request: Request): string {
  const cf = request.headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf.toLowerCase();
  return "unknown";
}

export { cleanupRegisteredClients };
