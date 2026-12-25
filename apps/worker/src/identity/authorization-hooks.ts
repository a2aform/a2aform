import type { SubRouter, SubRouterContext } from "@a2aform/contracts";
import type {
  A2AIdProofVerifier,
  ConfirmationChallengeService,
  ContributionTokenService,
  DelegationService,
  LocalDevIdentityProvider,
  OrganizationContextSwitcher,
  PasskeyWebAuthnService,
  SecurityAuditTrail,
  TenantScopedCache,
  A2AIdentityProof,
  AuthorizationDecision,
  AuthorizationResource,
  AuthorizationSubject,
  BuildOutboundPreviewInput,
  ContributionTokenScope,
  Delegation,
  Locale,
  Permission,
  Role,
  SubmissionSnapshotForConfirmation,
  WebAuthnAssertionInput,
} from "../../../../packages/adapters/identity/src/index.ts";
import {
  AuthProviderRegistry,
  AuthorizationEngine,
  IdentityError,
  LOCAL_SESSION_COOKIE_NAME,
  MagicLinkAuthService,
  assertLocalDevIdentityAllowed,
  assertNoSpoofedBodyClaims,
  assertSafeOutboundContributionRequest,
  buildSanitizedContributionPreview,
  formatSetSessionCookie,
  negotiateLocale,
  parseSessionCookie,
} from "../../../../packages/adapters/identity/src/index.ts";
import { errorToResponse, jsonNoStore } from "./middleware.ts";
import { handleIdentityRoutes, type IdentityWorkerDeps } from "./routes.ts";

export interface ExtendedIdentityWorkerDeps extends IdentityWorkerDeps {
  appEnv?: string;
  allowLocalDevLogin?: boolean;
  authEngine?: AuthorizationEngine;
  orgSwitcher?: OrganizationContextSwitcher;
  delegationService?: DelegationService;
  confirmationService?: ConfirmationChallengeService;
  contributionTokenService?: ContributionTokenService;
  a2aProofVerifier?: A2AIdProofVerifier;
  passkeyService?: PasskeyWebAuthnService;
  magicLinkService?: MagicLinkAuthService;
  localDevProvider?: LocalDevIdentityProvider;
  providerRegistry?: AuthProviderRegistry;
  tenantCache?: TenantScopedCache;
  auditTrail?: SecurityAuditTrail;
  /** Optional role lookup for a verified user session in a tenant. */
  resolveUserRoles?: (tenantId: string, principalId: string) => Promise<Role[]>;
}

async function resolveVerifiedHostTenant(
  request: Request,
  url: URL,
  deps: ExtendedIdentityWorkerDeps,
): Promise<{ tenantId: string; hostname: string; origin: string }> {
  const rawHost = request.headers.get("host") ?? url.host;
  const { tenant, host } = await deps.domainService.resolveTenantByHost(rawHost, url.protocol);
  return {
    tenantId: tenant.tenantId,
    hostname: host.hostname,
    origin: `${url.protocol}//${rawHost.toLowerCase()}`,
  };
}

function assertSameOriginAndCsrf(
  request: Request,
  expectedOrigin: string,
  expectedCsrfToken: string,
  requestId?: string,
): void {
  const originHeader = request.headers.get("origin");
  const refererHeader = request.headers.get("referer");
  if (originHeader) {
    if (originHeader !== expectedOrigin) {
      throw new IdentityError({
        code: "CSRF_ORIGIN_MISMATCH",
        status: 403,
        message: "Cross-origin write request rejected.",
        requestId,
      });
    }
  } else if (refererHeader) {
    let refOrigin: string;
    try {
      refOrigin = new URL(refererHeader).origin;
    } catch {
      refOrigin = "";
    }
    if (refOrigin !== expectedOrigin) {
      throw new IdentityError({
        code: "CSRF_ORIGIN_MISMATCH",
        status: 403,
        message: "Cross-origin write request rejected.",
        requestId,
      });
    }
  } else {
    throw new IdentityError({
      code: "CSRF_ORIGIN_MISSING",
      status: 403,
      message: "Same-origin header is required for write requests.",
      requestId,
    });
  }

  const token = request.headers.get("x-csrf-token");
  if (!token || token !== expectedCsrfToken) {
    throw new IdentityError({
      code: "CSRF_TOKEN_INVALID",
      status: 403,
      message: "CSRF token verification failed.",
      requestId,
    });
  }
}

async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new IdentityError({
      code: "BAD_REQUEST",
      status: 400,
      message: "Request body must be valid JSON.",
    });
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new IdentityError({
      code: "BAD_REQUEST",
      status: 400,
      message: "Request body must be a JSON object.",
    });
  }
  return raw as Record<string, unknown>;
}

/**
 * Resolves a verified AuthorizationSubject from a Worker Request without EVER trusting
 * caller-supplied X-Tenant-Id, X-User-Id, X-Role, X-Permissions, or X-Confirmed headers.
 */
export async function resolveAuthorizationSubject(
  request: Request,
  deps: ExtendedIdentityWorkerDeps,
  options: {
    allowAnonymousHostless?: boolean;
    requiredContributionScope?: ContributionTokenScope;
    delegationGrantId?: string;
    a2aProof?: A2AIdentityProof;
    agentChannel?: "MCP" | "A2A";
  } = {},
): Promise<{
  subject: AuthorizationSubject;
  tenantId: string | null;
  origin: string;
  locale: Locale;
  delegation?: Delegation | null;
  outboundToken?: Awaited<ReturnType<ContributionTokenService["verifyOutboundToken"]>> | null;
}> {
  const url = new URL(request.url);
  const locale = negotiateLocale(request.headers.get("accept-language"));
  const rawHost = request.headers.get("host") ?? url.host;
  const origin = `${url.protocol}//${rawHost.toLowerCase()}`;

  let tenantId: string | null = null;
  try {
    const resolved = await deps.domainService.resolveTenantByHost(rawHost, url.protocol);
    tenantId = resolved.tenant.tenantId;
  } catch (err) {
    if (!options.allowAnonymousHostless) throw err;
  }

  const authHeader = request.headers.get("authorization");
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    const rawToken = authHeader.replace(/^Bearer\s+/i, "").trim();

    // 1. Short-lived self-hosted outbound contribution token (`a2a_ctb_*`)
    if (rawToken.startsWith("a2a_ctb_") && deps.contributionTokenService) {
      const scope = options.requiredContributionScope ?? "contribution.create";
      const outboundToken = await deps.contributionTokenService.verifyOutboundToken({
        rawToken,
        expectedTargetOrigin: origin,
        requiredScope: scope,
      });
      return {
        subject: {
          actorId: outboundToken.contributorId,
          actorKind: "SERVICE",
          isAuthenticated: true,
          isTrustedWebSession: false,
          channel: "WEB",
          activeTenantId: tenantId,
          roles: ["SERVICE_ACCOUNT", "CONTRIBUTOR"],
        },
        tenantId,
        origin,
        locale,
        outboundToken,
      };
    }

    // 2. Delegated AI agent bearer token (`a2a_at_*`)
    if (tenantId) {
      const grant = await deps.oauthService.verifyAccessToken(tenantId, rawToken);
      const delegation =
        options.delegationGrantId && deps.delegationService
          ? await deps.delegationService.store.getDelegation(options.delegationGrantId)
          : null;
      return {
        subject: {
          actorId: grant.clientId,
          actorKind: "AGENT",
          isAuthenticated: true,
          isTrustedWebSession: false,
          channel: options.agentChannel ?? "MCP",
          activeTenantId: tenantId,
          roles: ["AGENT"],
        },
        tenantId,
        origin,
        locale,
        delegation,
      };
    }
  }

  // 3. Verified A2A ID proof alone (still strictly marked a2aIdOnly=true!)
  if (options.a2aProof && deps.a2aProofVerifier) {
    const verified = await deps.a2aProofVerifier.verifyProof({
      proof: options.a2aProof,
      expectedAudience: origin,
    });
    return {
      subject: {
        actorId: verified.descriptor.a2aId,
        actorKind: verified.descriptor.entityKind === "service" ? "SERVICE" : "AGENT",
        isAuthenticated: false,
        isTrustedWebSession: false,
        channel: options.agentChannel ?? "A2A",
        activeTenantId: tenantId,
        roles: ["ANONYMOUS"],
        a2aIdOnly: true,
      },
      tenantId,
      origin,
      locale,
    };
  }

  // 4. Trusted browser session cookie (supports both rich multi-org sessions and legacy sessions)
  const cookieSessionId = parseSessionCookie(request.headers.get("cookie"));
  if (cookieSessionId && tenantId) {
    if (deps.orgSwitcher) {
      const rich = await deps.orgSwitcher.validateOrganizationSession(cookieSessionId, tenantId);
      if (rich) {
        return {
          subject: {
            actorId: rich.userId,
            actorKind: rich.kind,
            isAuthenticated: true,
            isTrustedWebSession: rich.isTrustedWebSession,
            channel: "WEB",
            activeTenantId: rich.activeTenantId,
            activeOrganizationId: rich.activeOrganizationId,
            roles: [...rich.roles],
            membershipStatus: "ACTIVE",
            anonymousFormSlug: rich.anonymousFormSlug ?? null,
          },
          tenantId,
          origin,
          locale,
        };
      }
    }

    const legacy = await deps.sessionManager.validateSession(tenantId, cookieSessionId);
    if (legacy) {
      const roles: Role[] =
        legacy.kind === "ANONYMOUS"
          ? ["APPLICANT"]
          : deps.resolveUserRoles
            ? await deps.resolveUserRoles(tenantId, legacy.principalId)
            : ["USER", "APPLICANT"];
      return {
        subject: {
          actorId: legacy.principalId,
          actorKind: legacy.kind,
          isAuthenticated: true,
          isTrustedWebSession: true,
          channel: "WEB",
          activeTenantId: tenantId,
          roles,
          anonymousFormSlug: legacy.anonymousFormSlug ?? null,
        },
        tenantId,
        origin,
        locale,
      };
    }
  }

  // 5. Unauthenticated anonymous visitor (permitted for public catalog read & licensed blank download!)
  return {
    subject: {
      actorId: "anonymous",
      actorKind: "ANONYMOUS",
      isAuthenticated: false,
      isTrustedWebSession: false,
      channel: "WEB",
      activeTenantId: tenantId,
      roles: ["ANONYMOUS"],
    },
    tenantId,
    origin,
    locale,
  };
}

/**
 * Worker-ready authorization guard for G00-B / G03 / G05 / G07 catalog, contribution, and review routes.
 */
export function createCatalogAuthorizationGuard(deps: ExtendedIdentityWorkerDeps) {
  const engine = deps.authEngine ?? new AuthorizationEngine({ auditTrail: deps.auditTrail });

  return async function authorizeCatalogRequest(params: {
    request: Request;
    permission: Permission;
    resource: AuthorizationResource;
    expectedRevision?: number;
    requestedFields?: readonly string[];
    confirmationVerified?: boolean;
    spoofedConfirmedFlag?: boolean;
    routeTemplate?: string;
  }): Promise<{ decision: AuthorizationDecision; subject: AuthorizationSubject; tenantId: string | null }> {
    const isPublicCatalogOp =
      params.permission === "catalog.read" || params.permission === "catalog.download";
    const contribScope: ContributionTokenScope | undefined =
      params.permission === "contribution.create" ||
      params.permission === "contribution.update" ||
      params.permission === "contribution.withdraw"
        ? params.permission
        : undefined;

    const resolved = await resolveAuthorizationSubject(params.request, deps, {
      allowAnonymousHostless: isPublicCatalogOp,
      requiredContributionScope: contribScope,
    });

    const decision = await engine.authorize({
      subject: resolved.subject,
      permission: params.permission,
      resource: params.resource,
      context: {
        audience: resolved.origin,
        expectedRevision: params.expectedRevision,
        requestedFields: params.requestedFields,
        delegation: resolved.delegation,
        outboundToken: resolved.outboundToken,
        confirmationVerified: params.confirmationVerified,
        spoofedConfirmedFlag: params.spoofedConfirmedFlag,
        routeTemplate: params.routeTemplate,
      },
    });

    return { decision, subject: resolved.subject, tenantId: resolved.tenantId };
  };
}

/**
 * Worker-ready delegation guard for G06 MCP/A2A routes.
 */
export function createAgentDelegationGuard(deps: ExtendedIdentityWorkerDeps) {
  const engine = deps.authEngine ?? new AuthorizationEngine({ auditTrail: deps.auditTrail });

  return async function authorizeAgentCall(params: {
    request: Request;
    agentChannel: "MCP" | "A2A";
    grantId?: string;
    a2aProof?: A2AIdentityProof;
    permission: Permission;
    resource: AuthorizationResource;
    requestedFields?: readonly string[];
    routeTemplate?: string;
  }): Promise<{ decision: AuthorizationDecision; subject: AuthorizationSubject; delegation: Delegation | null }> {
    const resolved = await resolveAuthorizationSubject(params.request, deps, {
      agentChannel: params.agentChannel,
      delegationGrantId: params.grantId,
      a2aProof: params.a2aProof,
    });

    const decision = await engine.authorize({
      subject: resolved.subject,
      permission: params.permission,
      resource: params.resource,
      context: {
        audience: resolved.origin,
        requestedFields: params.requestedFields,
        delegation: resolved.delegation ?? null,
        routeTemplate: params.routeTemplate,
      },
    });

    return {
      decision,
      subject: resolved.subject,
      delegation: resolved.delegation ?? null,
    };
  };
}

/**
 * Extended G02 Worker routes:
 * - Provider inventory (real protocols vs controlled test doubles)
 * - Multi-organization session switching with cache/session isolation
 * - AI least-privilege delegation issuance/listing/revocation
 * - Trusted confirmation challenge lifecycle
 * - Self-hosted outbound contribution preview & short-lived token issuance/revocation
 * - Passkey/WebAuthn, Magic Link (test double), and hard-gated Local Dev login
 */
export async function handleExtendedIdentityRoutes(
  request: Request,
  deps: ExtendedIdentityWorkerDeps,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const locale = negotiateLocale(request.headers.get("accept-language"));

  // 1. Provider Inventory (honest real-protocol vs test-double manifest)
  if (path === "/api/v1/identity/providers") {
    if (method !== "GET") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_prov" }, 405, locale);
    }
    const registry =
      deps.providerRegistry ??
      new AuthProviderRegistry({
        oidcService: deps.oidcService,
        oauthService: deps.oauthService,
        passkey: deps.passkeyService,
        magicLink: deps.magicLinkService,
        localDev: deps.localDevProvider,
      });
    const rawHost = request.headers.get("host") ?? url.host;
    return jsonNoStore(
      {
        providers: registry.listProviderInventory({
          appEnv: deps.appEnv,
          hostname: rawHost,
        }),
      },
      200,
      locale,
    );
  }

  // 2. Hard-gated Local Dev Test Login (STRICTLY APP_ENV === "local" + loopback host!)
  if (path === "/auth/local-dev/login") {
    if (method !== "POST") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_ld" }, 405, locale);
    }
    try {
      const rawHost = request.headers.get("host") ?? url.host;
      assertLocalDevIdentityAllowed({
        appEnv: deps.appEnv,
        hostname: rawHost,
        enabled: deps.allowLocalDevLogin ?? false,
      });
      if (!deps.localDevProvider) {
        throw new IdentityError({
          code: "LOCAL_DEV_IDENTITY_FORBIDDEN",
          status: 403,
          message: "Local development identity provider is not enabled.",
        });
      }
      const { tenantId } = await resolveVerifiedHostTenant(request, url, deps);
      const body = await readJsonObject(request);
      assertNoSpoofedBodyClaims(body);
      const username = typeof body.username === "string" ? body.username : "";
      const account = deps.localDevProvider.authenticate({
        appEnv: deps.appEnv,
        hostname: rawHost,
        enabled: deps.allowLocalDevLogin ?? false,
        tenantId,
        username,
      });
      const session = await deps.sessionManager.createUserSession(tenantId, account.principalId);
      const headers = new Headers({
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "content-language": locale,
      });
      headers.append("set-cookie", formatSetSessionCookie(session.sessionId, 8 * 3600));
      if (url.protocol === "http:") {
        headers.append(
          "set-cookie",
          `${LOCAL_SESSION_COOKIE_NAME}=${session.sessionId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800`,
        );
      }
      return new Response(
        JSON.stringify({
          authenticated: true,
          providerKind: "controlled_test_double",
          tenantId,
          principalId: account.principalId,
          roles: account.roles,
          csrfToken: session.csrfToken,
        }),
        { status: 200, headers },
      );
    } catch (err) {
      return errorToResponse(err, locale);
    }
  }

  // 3. Passkey / WebAuthn Challenge & Verification
  if (path === "/auth/passkey/challenge") {
    if (method !== "POST") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_pkc" }, 405, locale);
    }
    try {
      if (!deps.passkeyService) {
        throw new IdentityError({ code: "SERVICE_UNCONFIGURED", status: 503, message: "Passkey service is not configured." });
      }
      const { tenantId, hostname, origin } = await resolveVerifiedHostTenant(request, url, deps);
      const challenge = deps.passkeyService.createAuthenticationChallenge({
        tenantId,
        rpId: hostname,
        expectedOrigin: origin,
      });
      return jsonNoStore(
        {
          challengeId: challenge.challengeId,
          challenge: challenge.challenge,
          rpId: challenge.rpId,
          expiresAt: new Date(challenge.expiresAt).toISOString(),
          userVerification: challenge.userVerification,
        },
        201,
        locale,
      );
    } catch (err) {
      return errorToResponse(err, locale);
    }
  }

  if (path === "/auth/passkey/verify") {
    if (method !== "POST") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_pkv" }, 405, locale);
    }
    try {
      if (!deps.passkeyService) {
        throw new IdentityError({ code: "SERVICE_UNCONFIGURED", status: 503, message: "Passkey service is not configured." });
      }
      const { tenantId } = await resolveVerifiedHostTenant(request, url, deps);
      const body = await readJsonObject(request);
      assertNoSpoofedBodyClaims(body);
      const assertion = body as unknown as WebAuthnAssertionInput;
      const verified = await deps.passkeyService.verifyAssertion({ tenantId, assertion });
      const prev = parseSessionCookie(request.headers.get("cookie"));
      const session = await deps.sessionManager.createUserSession(tenantId, verified.principalId, prev);
      return jsonNoStore(
        {
          authenticated: true,
          principalId: verified.principalId,
          credentialId: verified.credentialId,
          userVerified: verified.userVerified,
          csrfToken: session.csrfToken,
        },
        200,
        locale,
        { "set-cookie": formatSetSessionCookie(session.sessionId, 8 * 3600) },
      );
    } catch (err) {
      return errorToResponse(err, locale);
    }
  }

  // 4. Magic Link Controlled Test Double (NEVER sends real external emails)
  if (path === "/auth/magic-link/request") {
    if (method !== "POST") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_mlr" }, 405, locale);
    }
    try {
      const ml = deps.magicLinkService ?? new MagicLinkAuthService({ store: deps.store });
      const { tenantId } = await resolveVerifiedHostTenant(request, url, deps);
      const body = await readJsonObject(request);
      assertNoSpoofedBodyClaims(body);
      const email = typeof body.email === "string" ? body.email : "";
      const res = await ml.requestMagicLink({ tenantId, email });
      return jsonNoStore(res, 202, locale);
    } catch (err) {
      return errorToResponse(err, locale);
    }
  }

  if (path === "/auth/magic-link/verify") {
    if (method !== "POST") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_mlv" }, 405, locale);
    }
    try {
      const ml = deps.magicLinkService ?? new MagicLinkAuthService({ store: deps.store });
      const { tenantId } = await resolveVerifiedHostTenant(request, url, deps);
      const body = await readJsonObject(request);
      assertNoSpoofedBodyClaims(body);
      const token = typeof body.token === "string" ? body.token : "";
      const verified = await ml.verifyMagicLink({ tenantId, token });
      const prev = parseSessionCookie(request.headers.get("cookie"));
      const session = await deps.sessionManager.createUserSession(tenantId, verified.principal.principalId, prev);
      return jsonNoStore(
        {
          authenticated: true,
          principalId: verified.principal.principalId,
          csrfToken: session.csrfToken,
        },
        200,
        locale,
        { "set-cookie": formatSetSessionCookie(session.sessionId, 8 * 3600) },
      );
    } catch (err) {
      return errorToResponse(err, locale);
    }
  }

  // 5. Multi-Organization Switching (rotates session + resets tenant scope & cache)
  if (path === "/api/v1/me/organizations/switch") {
    if (method !== "POST") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_orgsw" }, 405, locale);
    }
    try {
      if (!deps.orgSwitcher) {
        throw new IdentityError({ code: "SERVICE_UNCONFIGURED", status: 503, message: "Organization switching is not configured." });
      }
      const { tenantId, origin } = await resolveVerifiedHostTenant(request, url, deps);
      const cookieSessionId = parseSessionCookie(request.headers.get("cookie"));
      if (!cookieSessionId) {
        throw new IdentityError({ code: "AUTHENTICATION_REQUIRED", status: 401, message: "Authentication is required." });
      }
      const current = await deps.orgSwitcher.validateOrganizationSession(cookieSessionId, tenantId);
      if (!current || !current.isTrustedWebSession) {
        throw new IdentityError({ code: "WEB_SESSION_REQUIRED", status: 403, message: "Trusted web session is required." });
      }
      assertSameOriginAndCsrf(request, origin, current.csrfToken);

      const body = await readJsonObject(request);
      assertNoSpoofedBodyClaims(body);
      const targetTenantId = typeof body.targetTenantId === "string" ? body.targetTenantId : "";
      if (!targetTenantId) {
        throw new IdentityError({ code: "BAD_REQUEST", status: 400, message: "targetTenantId is required." });
      }

      const switched = await deps.orgSwitcher.switchActiveOrganization({
        currentSessionId: current.sessionId,
        currentTenantId: tenantId,
        targetTenantId,
      });

      deps.tenantCache?.invalidatePrincipal(tenantId, current.userId);

      return jsonNoStore(
        {
          activeTenantId: switched.session.activeTenantId,
          activeOrganizationId: switched.organization.organizationId,
          organizationDisplayName: switched.organization.displayName,
          roles: switched.session.roles,
          csrfToken: switched.session.csrfToken,
          invalidatedCacheNamespaces: switched.invalidatedCacheNamespaces,
        },
        200,
        locale,
        { "set-cookie": formatSetSessionCookie(switched.session.sessionId, 8 * 3600) },
      );
    } catch (err) {
      return errorToResponse(err, locale);
    }
  }

  // 6. AI Delegation Issuance, Listing & Immediate Revocation
  if (path === "/api/v1/me/delegations") {
    try {
      if (!deps.delegationService) {
        throw new IdentityError({ code: "SERVICE_UNCONFIGURED", status: 503, message: "Delegation service is not configured." });
      }
      const { tenantId, origin } = await resolveVerifiedHostTenant(request, url, deps);
      const cookieSessionId = parseSessionCookie(request.headers.get("cookie"));
      const session = cookieSessionId
        ? await deps.sessionManager.validateSession(tenantId, cookieSessionId)
        : null;
      if (!session || session.kind !== "USER") {
        throw new IdentityError({ code: "WEB_SESSION_REQUIRED", status: 403, message: "Trusted web session is required." });
      }

      if (method === "GET") {
        const items = await deps.delegationService.store.listSubjectDelegations(tenantId, session.principalId);
        return jsonNoStore({ items }, 200, locale);
      }
      if (method === "POST") {
        assertSameOriginAndCsrf(request, origin, session.csrfToken);
        const body = await readJsonObject(request);
        assertNoSpoofedBodyClaims(body);
        const issued = await deps.delegationService.issueDelegation({
          subject: session.principalId,
          isTrustedWebSession: true,
          agent: String(body.agent ?? ""),
          audience: typeof body.audience === "string" && body.audience ? body.audience : origin,
          tenant: tenantId,
          resource: String(body.resource ?? ""),
          allowedActions: Array.isArray(body.allowedActions) ? (body.allowedActions as Permission[]) : [],
          allowedFields: Array.isArray(body.allowedFields) ? (body.allowedFields as string[]) : [],
          consentVersion: typeof body.consentVersion === "string" && body.consentVersion ? body.consentVersion : "v1",
          purpose: typeof body.purpose === "string" ? body.purpose : undefined,
        });
        return jsonNoStore(issued, 201, locale);
      }
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_del" }, 405, locale);
    } catch (err) {
      return errorToResponse(err, locale);
    }
  }

  const revokeDelMatch = /^\/api\/v1\/me\/delegations\/([^/]+)\/revoke$/.exec(path);
  if (revokeDelMatch) {
    if (method !== "POST") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_delrev" }, 405, locale);
    }
    try {
      if (!deps.delegationService) {
        throw new IdentityError({ code: "SERVICE_UNCONFIGURED", status: 503, message: "Delegation service is not configured." });
      }
      const { tenantId, origin } = await resolveVerifiedHostTenant(request, url, deps);
      const cookieSessionId = parseSessionCookie(request.headers.get("cookie"));
      const session = cookieSessionId
        ? await deps.sessionManager.validateSession(tenantId, cookieSessionId)
        : null;
      if (!session || session.kind !== "USER") {
        throw new IdentityError({ code: "WEB_SESSION_REQUIRED", status: 403, message: "Only a trusted web session can revoke AI delegations." });
      }
      assertSameOriginAndCsrf(request, origin, session.csrfToken);
      const grantId = decodeURIComponent(revokeDelMatch[1]!);
      const res = await deps.delegationService.revokeDelegation({
        tenantId,
        actorSubject: session.principalId,
        isTrustedWebSession: true,
        grantId,
      });
      return jsonNoStore(res, 200, locale);
    } catch (err) {
      return errorToResponse(err, locale);
    }
  }

  // 7. Trusted Confirmation Challenge Endpoints
  if (path === "/api/v1/confirmations/challenges" && method === "POST") {
    try {
      if (!deps.confirmationService) {
        throw new IdentityError({ code: "SERVICE_UNCONFIGURED", status: 503, message: "Confirmation service is not configured." });
      }
      const { tenantId, origin } = await resolveVerifiedHostTenant(request, url, deps);
      const resolved = await resolveAuthorizationSubject(request, deps);
      if (!resolved.subject.isAuthenticated) {
        throw new IdentityError({ code: "AUTHENTICATION_REQUIRED", status: 401, message: "Authentication is required." });
      }
      if (resolved.subject.isTrustedWebSession) {
        const cookieSessionId = parseSessionCookie(request.headers.get("cookie"));
        const sess = cookieSessionId ? await deps.sessionManager.validateSession(tenantId, cookieSessionId) : null;
        if (sess) assertSameOriginAndCsrf(request, origin, sess.csrfToken);
      }
      const body = await readJsonObject(request);
      assertNoSpoofedBodyClaims(body);
      const snapshot = {
        ...(body as unknown as SubmissionSnapshotForConfirmation),
        tenantId,
        userId: resolved.subject.actorKind === "AGENT" && resolved.delegation
          ? resolved.delegation.subject
          : resolved.subject.actorId,
      };
      const challenge = await deps.confirmationService.createChallenge({ snapshot });
      return jsonNoStore(challenge, 201, locale);
    } catch (err) {
      return errorToResponse(err, locale);
    }
  }

  const confirmChallengeMatch = /^\/api\/v1\/confirmations\/challenges\/([^/]+)\/confirm$/.exec(path);
  if (confirmChallengeMatch) {
    if (method !== "POST") {
      return jsonNoStore({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed.", requestId: "req_cfc" }, 405, locale);
    }
    try {
      if (!deps.confirmationService) {
        throw new IdentityError({ code: "SERVICE_UNCONFIGURED", status: 503, message: "Confirmation service is not configured." });
      }
      const { tenantId, origin } = await resolveVerifiedHostTenant(request, url, deps);
      const resolved = await resolveAuthorizationSubject(request, deps);
      if (resolved.subject.channel !== "WEB" || !resolved.subject.isTrustedWebSession) {
        throw new IdentityError({
          code: "WEB_SESSION_REQUIRED",
          status: 403,
          message: "Final confirmation requires the applicant's trusted web session; AI agents cannot confirm.",
        });
      }
      const cookieSessionId = parseSessionCookie(request.headers.get("cookie"));
      const sess = cookieSessionId ? await deps.sessionManager.validateSession(tenantId, cookieSessionId) : null;
      if (!sess) {
        throw new IdentityError({ code: "AUTHENTICATION_REQUIRED", status: 401, message: "Session is invalid." });
      }
      assertSameOriginAndCsrf(request, origin, sess.csrfToken);

      const body = await readJsonObject(request);
      assertNoSpoofedBodyClaims(body);
      const idempotencyKey = request.headers.get("idempotency-key") ?? "";
      const liveSnapshot = {
        ...(body.liveSnapshot as SubmissionSnapshotForConfirmation),
        tenantId,
        userId: resolved.subject.actorId,
      };
      const receipt = await deps.confirmationService.confirmChallenge({
        challengeId: decodeURIComponent(confirmChallengeMatch[1]!),
        tenantId,
        actorUserId: resolved.subject.actorId,
        channel: resolved.subject.channel,
        isTrustedWebSession: resolved.subject.isTrustedWebSession,
        idempotencyKey,
        acknowledgedDeclarations: body.acknowledgedDeclarations === true,
        liveSnapshot,
      });
      return jsonNoStore(receipt, 200, locale);
    } catch (err) {
      return errorToResponse(err, locale);
    }
  }

  // 8. Self-Hosted Outbound Contribution Preview & Short-Lived Token Issuance
  if (path === "/api/v1/contributions/outbound-preview" && method === "POST") {
    try {
      const { tenantId, origin } = await resolveVerifiedHostTenant(request, url, deps);
      const resolved = await resolveAuthorizationSubject(request, deps);
      if (resolved.subject.channel !== "WEB" || !resolved.subject.isTrustedWebSession) {
        throw new IdentityError({ code: "AGENT_CONTRIBUTION_FORBIDDEN", status: 403, message: "Trusted web session is required." });
      }
      const cookieSessionId = parseSessionCookie(request.headers.get("cookie"));
      const sess = cookieSessionId ? await deps.sessionManager.validateSession(tenantId, cookieSessionId) : null;
      if (sess) assertSameOriginAndCsrf(request, origin, sess.csrfToken);

      const body = await readJsonObject(request);
      const preview = await buildSanitizedContributionPreview({
        actorChannel: resolved.subject.channel,
        isTrustedWebSession: resolved.subject.isTrustedWebSession,
        actorRoles: resolved.subject.roles,
        isOrganizationOwnedTemplate: body.isOrganizationOwnedTemplate === true,
        targetServiceOrigin: String(body.targetServiceOrigin ?? ""),
        allowLocalhostTarget: deps.appEnv === "local",
        kind: body.kind as BuildOutboundPreviewInput["kind"],
        rawPayload: (body.rawPayload ?? {}) as BuildOutboundPreviewInput["rawPayload"],
      });
      return jsonNoStore(preview, 200, locale);
    } catch (err) {
      return errorToResponse(err, locale);
    }
  }

  if (path === "/api/v1/contributions/outbound-tokens" && method === "POST") {
    try {
      if (!deps.contributionTokenService) {
        throw new IdentityError({ code: "SERVICE_UNCONFIGURED", status: 503, message: "Contribution token service is not configured." });
      }
      const { tenantId, origin } = await resolveVerifiedHostTenant(request, url, deps);
      const resolved = await resolveAuthorizationSubject(request, deps);
      if (resolved.subject.channel !== "WEB" || !resolved.subject.isTrustedWebSession) {
        throw new IdentityError({ code: "AGENT_CONTRIBUTION_FORBIDDEN", status: 403, message: "Trusted web session is required." });
      }
      const cookieSessionId = parseSessionCookie(request.headers.get("cookie"));
      const sess = cookieSessionId ? await deps.sessionManager.validateSession(tenantId, cookieSessionId) : null;
      if (sess) assertSameOriginAndCsrf(request, origin, sess.csrfToken);

      const body = await readJsonObject(request);
      assertNoSpoofedBodyClaims(body);
      const issued = await deps.contributionTokenService.issueOutboundToken({
        contributorId: resolved.subject.actorId,
        isTrustedWebSession: resolved.subject.isTrustedWebSession,
        channel: resolved.subject.channel,
        sourceInstanceOrigin: origin,
        targetCatalogOrigin: String(body.targetCatalogOrigin ?? ""),
        scopes: Array.isArray(body.scopes)
          ? (body.scopes as ContributionTokenScope[])
          : ["contribution.create", "contribution.status"],
        userConfirmedOutbound: body.userConfirmedOutbound === true,
        boundPreviewDigest: typeof body.boundPreviewDigest === "string" ? body.boundPreviewDigest : undefined,
        allowLocalhostTarget: deps.appEnv === "local",
      });
      return jsonNoStore(
        {
          tokenId: issued.record.tokenId,
          token: issued.token,
          targetCatalogOrigin: issued.record.targetCatalogOrigin,
          scopes: issued.record.scopes,
          expiresAt: issued.record.expiresAt,
        },
        201,
        locale,
      );
    } catch (err) {
      return errorToResponse(err, locale);
    }
  }

  const revokeOutboundMatch = /^\/api\/v1\/contributions\/outbound-tokens\/([^/]+)\/revoke$/.exec(path);
  if (revokeOutboundMatch && method === "POST") {
    try {
      if (!deps.contributionTokenService) {
        throw new IdentityError({ code: "SERVICE_UNCONFIGURED", status: 503, message: "Contribution token service is not configured." });
      }
      const { tenantId, origin } = await resolveVerifiedHostTenant(request, url, deps);
      const resolved = await resolveAuthorizationSubject(request, deps);
      if (!resolved.subject.isTrustedWebSession) {
        throw new IdentityError({ code: "WEB_SESSION_REQUIRED", status: 403, message: "Trusted web session is required." });
      }
      const cookieSessionId = parseSessionCookie(request.headers.get("cookie"));
      const sess = cookieSessionId ? await deps.sessionManager.validateSession(tenantId, cookieSessionId) : null;
      if (sess) assertSameOriginAndCsrf(request, origin, sess.csrfToken);
      const res = await deps.contributionTokenService.revokeOutboundToken({
        tokenId: decodeURIComponent(revokeOutboundMatch[1]!),
        actorContributorId: resolved.subject.actorId,
        isTrustedWebSession: true,
      });
      return jsonNoStore(res, 200, locale);
    } catch (err) {
      return errorToResponse(err, locale);
    }
  }

  return null;
}

/**
 * Combined G02 SubRouter implementing @a2aform/contracts SubRouter for G00-B wiring.
 */
export function createG02IdentitySubRouter(deps: ExtendedIdentityWorkerDeps): SubRouter {
  return {
    async handle(rc: SubRouterContext): Promise<Response | null> {
      const mergedDeps: ExtendedIdentityWorkerDeps = {
        ...deps,
        appEnv: deps.appEnv ?? rc.env.APP_ENV,
      };
      const extended = await handleExtendedIdentityRoutes(rc.request, mergedDeps);
      if (extended) return extended;
      return handleIdentityRoutes(rc.request, mergedDeps);
    },
  };
}

export { assertSafeOutboundContributionRequest };
