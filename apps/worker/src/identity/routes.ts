import type {
  AuditLogger,
  CustomDomainService,
  OAuthGrantService,
  OidcAuthService,
  PrincipalResolver,
  SessionManager} from "../../../../packages/adapters/identity/src/index.ts";
import {
  IdentityError,
  buildHealthPayload,
  formatClearSessionCookie,
  formatSetSessionCookie,
  LOCAL_SESSION_COOKIE_NAME,
  negotiateLocale,
  parseCookies,
  parseSessionCookie,
  type IdentityStore,
} from "../../../../packages/adapters/identity/src/index.ts";
import { errorToResponse, jsonNoStore, withResolvedPrincipal } from "./middleware.ts";
import { handleStandardOAuthRoutes, type OAuthEndpointDeps } from "./oauth-endpoints.ts";
import type { OAuthBrowserDeps } from "./oauth-browser.ts";

const LOGIN_UI_LOCALES = new Set(["zh-CN", "en", "ja", "es"]);

/** UI language for the identity provider: ?lang= on /auth/login, else ?lang= inside a same-site returnTo. */
export function loginUiLocale(url: URL, returnTo: string | null): string | null {
  const direct = url.searchParams.get("lang");
  if (direct && LOGIN_UI_LOCALES.has(direct)) return direct;
  if (returnTo && returnTo.startsWith("/") && !returnTo.startsWith("//")) {
    try {
      const inner = new URL(returnTo, "https://return.invalid").searchParams.get("lang");
      if (inner && LOGIN_UI_LOCALES.has(inner)) return inner;
    } catch {
      // ignore malformed returnTo
    }
  }
  return null;
}

const OIDC_STATE_COOKIE = "__Host-a2aform-oidc";

export interface IdentityWorkerDeps {
  store: IdentityStore;
  domainService: CustomDomainService;
  oidcService: OidcAuthService;
  sessionManager: SessionManager;
  oauthService: OAuthGrantService;
  resolver: PrincipalResolver;
  auditLogger?: AuditLogger;
  /** Optional readiness check callback for /readyz; defaults to checking store availability. */
  checkReady?: () => Promise<Record<string, "ok" | "fail">>;
  /** D1-backed storage for dynamically registered OAuth clients and consent form listing. */
  oauthBrowser?: OAuthBrowserDeps;
}

/**
 * Handles all G02 identity, session, OAuth, grant-revocation, and safe health routes.
 * Returns null if the request path does not belong to the identity module.
 */
export async function handleIdentityRoutes(
  request: Request,
  deps: IdentityWorkerDeps,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const locale = negotiateLocale(request.headers.get("accept-language"));

  // Standard OAuth discovery / dynamic registration / browser authorization for generic MCP clients.
  {
    const standard = await handleStandardOAuthRoutes(request, {
      store: deps.store,
      domainService: deps.domainService,
      sessionManager: deps.sessionManager,
      oauthService: deps.oauthService,
      browser: deps.oauthBrowser ?? { db: null },
      oauthEnabled: true,
    } satisfies OAuthEndpointDeps).catch((err: unknown) => errorToResponse(err, locale));
    if (standard) return standard;
  }

  // AF-052: Zero-leak health endpoints
  if (path === "/healthz") {
    if (method !== "GET") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_healthz" }, 405, locale);
    }
    return jsonNoStore(buildHealthPayload(true), 200, locale);
  }

  if (path === "/readyz") {
    if (method !== "GET") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_readyz" }, 405, locale);
    }
    const checks = deps.checkReady ? await deps.checkReady() : { identity: "ok" as const };
    const ready = Object.values(checks).every((v) => v === "ok");
    return jsonNoStore(buildHealthPayload(ready, checks), ready ? 200 : 503, locale);
  }

  // OIDC Login
  if (path === "/auth/login") {
    if (method !== "GET") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_login" }, 405, locale);
    }
    try {
      const rawHost = request.headers.get("host") ?? url.host;
      const { tenant, host } = await deps.domainService.resolveTenantByHost(rawHost, url.protocol);
      const returnTo = url.searchParams.get("returnTo");
      const { authorizationUrl, state } = await deps.oidcService.startLogin({
        tenantId: tenant.tenantId,
        returnTo,
        requestHost: { hostname: host.hostname, hostHeader: rawHost, protocol: url.protocol },
      });
      // Pass a supported UI language on to the identity provider as the standard
      // ui_locales parameter: explicit ?lang= on /auth/login, else ?lang= inside returnTo.
      const uiLocale = loginUiLocale(url, returnTo);
      let loginLocation = authorizationUrl;
      if (uiLocale) {
        const target = new URL(authorizationUrl);
        target.searchParams.set("ui_locales", uiLocale);
        loginLocation = target.toString();
      }
      const headers = new Headers({
        location: loginLocation,
        "cache-control": "no-store",
        "set-cookie": `${OIDC_STATE_COOKIE}=${state}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`,
      });
      return new Response(null, { status: 302, headers });
    } catch (err) {
      return errorToResponse(err, locale);
    }
  }

  // OIDC Callback
  if (path === "/auth/callback") {
    if (method !== "GET") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_cb" }, 405, locale);
    }
    try {
      const rawHost = request.headers.get("host") ?? url.host;
      const { tenant, host } = await deps.domainService.resolveTenantByHost(rawHost, url.protocol);
      const code = url.searchParams.get("code") ?? "";
      const state = url.searchParams.get("state") ?? "";
      const cookies = parseCookies(request.headers.get("cookie"));
      const expectedStateCookie = cookies[OIDC_STATE_COOKIE] ?? null;
      const previousSessionId = parseSessionCookie(request.headers.get("cookie"));

      const { principal, returnTo } = await deps.oidcService.handleCallback({
        tenantId: tenant.tenantId,
        code,
        state,
        expectedStateCookie,
        requestHost: { hostname: host.hostname, hostHeader: rawHost, protocol: url.protocol },
      });

      const session = await deps.sessionManager.createUserSession(
        tenant.tenantId,
        principal.principalId,
        previousSessionId,
      );

      const headers = new Headers({
        location: returnTo,
        "cache-control": "no-store",
      });
      headers.append("set-cookie", formatSetSessionCookie(session.sessionId, 8 * 3600));
      headers.append(
        "set-cookie",
        `${OIDC_STATE_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
      );
      return new Response(null, { status: 302, headers });
    } catch (err) {
      return errorToResponse(err, locale);
    }
  }

  // Logout (trusted web session + CSRF)
  if (path === "/auth/logout") {
    if (method !== "POST") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_logout" }, 405, locale);
    }
    return withResolvedPrincipal(
      deps.resolver,
      request,
      "listMyGrants",
      { routeTemplate: "/auth/logout" },
      async (ctx) => {
        if (ctx.principal?.sessionId) {
          await deps.sessionManager.revokeSession(ctx.tenantId, ctx.principal.sessionId);
        }
        return jsonNoStore({ ok: true }, 200, ctx.locale, {
          "set-cookie": formatClearSessionCookie(),
        });
      },
    );
  }

  // AF-042: Isolated anonymous browser session for low-risk anonymous forms
  if (path === "/auth/anonymous") {
    if (method !== "POST") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_anon" }, 405, locale);
    }
    try {
      const rawHost = request.headers.get("host") ?? url.host;
      const { tenant } = await deps.domainService.resolveTenantByHost(rawHost, url.protocol);
      const body = (await request.json()) as { formSlug?: string };
      if (!body.formSlug || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(body.formSlug)) {
        throw new IdentityError({
          code: "INVALID_FORM_SLUG",
          status: 400,
          message: "A valid formSlug is required.",
        });
      }
      const session = await deps.sessionManager.createAnonymousSession(
        tenant.tenantId,
        body.formSlug,
      );
      const anonRes = jsonNoStore(
        {
          principalId: session.principalId,
          kind: session.kind,
          formSlug: session.anonymousFormSlug,
          csrfToken: session.csrfToken,
        },
        201,
        locale,
        { "set-cookie": formatSetSessionCookie(session.sessionId, 4 * 3600) },
      );
      if (url.protocol === "http:") {
        // Plain-HTTP local development only: WebKit drops Secure __Host- cookies over http,
        // so mirror the local test-login cookie used by the local session endpoint.
        const headers = new Headers(anonRes.headers);
        headers.append(
          "set-cookie",
          LOCAL_SESSION_COOKIE_NAME + "=" + session.sessionId + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=14400",
        );
        return new Response(anonRes.body, { status: anonRes.status, headers });
      }
      return anonRes;
    } catch (err) {
      return errorToResponse(err, locale);
    }
  }

  // Current principal summary (never returns tokens/secrets)
  if (path === "/api/v1/me") {
    if (method !== "GET") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_me" }, 405, locale);
    }
    return withResolvedPrincipal(
      deps.resolver,
      request,
      "openForm",
      { routeTemplate: "/api/v1/me" },
      async (ctx) => {
        if (!ctx.principal) {
          return jsonNoStore({ authenticated: false, principal: null }, 200, ctx.locale);
        }
        let csrfToken: string | undefined;
        if (ctx.principal.isTrustedWebSession && ctx.principal.sessionId) {
          const sess = await deps.store.getSession(ctx.principal.sessionId);
          csrfToken = sess?.csrfToken;
        }
        return jsonNoStore(
          {
            authenticated: true,
            principal: {
              principalId: ctx.principal.principalId,
              kind: ctx.principal.kind,
              isTrustedWebSession: ctx.principal.isTrustedWebSession,
              roles: ctx.principal.roles,
            },
            ...(csrfToken ? { csrfToken } : {}),
          },
          200,
          ctx.locale,
        );
      },
    );
  }

  // List applicant's delegated grants (trusted WEB session only)
  if (path === "/api/v1/me/grants") {
    if (method !== "GET") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_grants" }, 405, locale);
    }
    return withResolvedPrincipal(
      deps.resolver,
      request,
      "listMyGrants",
      { routeTemplate: "/api/v1/me/grants" },
      async (ctx) => {
        const grants = await deps.store.listApplicantGrants(
          ctx.tenantId,
          ctx.principal!.principalId,
        );
        return jsonNoStore(
          {
            items: grants.map((g) => ({
              grantId: g.grantId,
              clientId: g.clientId,
              formId: g.formId,
              formSlug: g.formSlug,
              scopes: g.scopes,
              // null = every non-webOnly field of the form; otherwise the field-level allowlist.
              allowedFields: g.allowedFields ? [...g.allowedFields] : null,
              expiresAt: new Date(g.expiresAt).toISOString(),
              revokedAt: g.revokedAt ? new Date(g.revokedAt).toISOString() : null,
            })),
          },
          200,
          ctx.locale,
        );
      },
    );
  }

  // Revoke a delegated grant immediately (AF-011; trusted WEB session + CSRF only)
  const revokeMatch = /^\/api\/v1\/me\/grants\/([^/]+)\/revoke$/.exec(path);
  if (revokeMatch) {
    if (method !== "POST") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_revoke" }, 405, locale);
    }
    const grantId = decodeURIComponent(revokeMatch[1]!);
    return withResolvedPrincipal(
      deps.resolver,
      request,
      "revokeGrant",
      { routeTemplate: "/api/v1/me/grants/{id}/revoke" },
      async (ctx) => {
        const result = await deps.oauthService.revokeGrant({
          tenantId: ctx.tenantId,
          actorPrincipalId: ctx.principal!.principalId,
          isTrustedWebSession: ctx.principal!.isTrustedWebSession,
          grantId,
          requestId: ctx.requestId,
        });
        return jsonNoStore(
          {
            grantId: result.grantId,
            revokedAt: new Date(result.revokedAt).toISOString(),
          },
          200,
          ctx.locale,
        );
      },
    );
  }

  // OAuth Authorize (applicant approves delegated agent grant from trusted WEB session + CSRF)
  if (path === "/oauth/authorize") {
    if (method !== "POST") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_oa" }, 405, locale);
    }
    return withResolvedPrincipal(
      deps.resolver,
      request,
      "listMyGrants",
      { routeTemplate: "/oauth/authorize" },
      async (ctx) => {
        const body = (await request.json()) as {
          clientId: string;
          formId: string;
          formSlug: string;
          scopes: string[];
          allowedFields?: string[] | null;
          codeChallenge: string;
          codeChallengeMethod: string;
          redirectUri: string;
        };
        const issued = await deps.oauthService.createAuthorizationCode({
          tenantId: ctx.tenantId,
          applicantId: ctx.principal!.principalId,
          isTrustedWebSession: ctx.principal!.isTrustedWebSession,
          clientId: body.clientId,
          formId: body.formId,
          formSlug: body.formSlug,
          requestedScopes: body.scopes ?? [],
          allowedFields: body.allowedFields ?? null,
          codeChallenge: body.codeChallenge,
          codeChallengeMethod: body.codeChallengeMethod,
          redirectUri: body.redirectUri,
          requestId: ctx.requestId,
        });
        return jsonNoStore(
          {
            code: issued.code,
            expiresAt: new Date(issued.expiresAt).toISOString(),
          },
          201,
          ctx.locale,
        );
      },
    );
  }

  // OAuth Token exchange (PKCE S256)
  if (path === "/oauth/token") {
    if (method !== "POST") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_ot" }, 405, locale);
    }
    let formEncodedRequest = false;
    try {
      const rawHost = request.headers.get("host") ?? url.host;
      const { tenant } = await deps.domainService.resolveTenantByHost(rawHost, url.protocol);
      // Standard OAuth clients send application/x-www-form-urlencoded with snake_case names;
      // the web/JSON clients send camelCase JSON. Both are accepted.
      const contentType = request.headers.get("content-type") ?? "";
      formEncodedRequest = contentType.includes("application/x-www-form-urlencoded");
      let body: {
        grantType?: string;
        code: string;
        clientId: string;
        codeVerifier: string;
        redirectUri: string;
        resource?: string;
      };
      const formEncoded = contentType.includes("application/x-www-form-urlencoded");
      if (formEncoded) {
        const form = new URLSearchParams(await request.text());
        body = {
          grantType: form.get("grant_type") ?? undefined,
          code: form.get("code") ?? "",
          clientId: form.get("client_id") ?? "",
          codeVerifier: form.get("code_verifier") ?? "",
          redirectUri: form.get("redirect_uri") ?? "",
          resource: form.get("resource") ?? undefined,
        };
      } else {
        body = (await request.json()) as typeof body;
      }
      if (formEncoded && body.resource) {
        const issuer = `${url.protocol}//${(request.headers.get("host") ?? url.host).toLowerCase()}`;
        const normalized = body.resource.replace(/\/$/, "");
        if (normalized !== issuer && normalized !== `${issuer}/mcp`) {
          return jsonNoStore(
            { error: "invalid_target", error_description: "resource does not identify this service" },
            400,
            locale,
          );
        }
      }
      if (body.grantType && body.grantType !== "authorization_code") {
        throw new IdentityError({
          code: "UNSUPPORTED_GRANT_TYPE",
          status: 400,
          message: "Only authorization_code grant is supported.",
        });
      }
      const tokenRes = await deps.oauthService.exchangeAuthorizationCode({
        tenantId: tenant.tenantId,
        code: body.code,
        clientId: body.clientId,
        codeVerifier: body.codeVerifier,
        redirectUri: body.redirectUri,
      });
      return jsonNoStore(
        {
          access_token: tokenRes.accessToken,
          token_type: tokenRes.tokenType,
          expires_in: tokenRes.expiresIn,
          scope: tokenRes.scope,
          grant_id: tokenRes.grant.grantId,
        },
        200,
        locale,
      );
    } catch (err) {
      if (formEncodedRequest) {
        const code = err instanceof IdentityError ? err.code : "server_error";
        const status = err instanceof IdentityError ? err.status : 500;
        const mapped =
          code === "UNSUPPORTED_GRANT_TYPE" ? "unsupported_grant_type" : status === 503 ? "temporarily_unavailable" : status >= 500 ? "server_error" : "invalid_grant";
        return jsonNoStore(
          { error: mapped, error_description: err instanceof IdentityError ? err.message : "Token request failed." },
          status === 401 ? 400 : status,
          locale,
        );
      }
      return errorToResponse(err, locale);
    }
  }

  return null;
}
