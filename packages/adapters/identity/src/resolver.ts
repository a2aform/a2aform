import {
  IdentityError,
  SUPPORTED_LOCALES,
  defaultIdGenerator,
  type Action,
  type Channel,
  type IdGenerator,
  type IdentityStore,
  type Locale,
  type ResolvedContext,
} from "./types.ts";
import type { CustomDomainService } from "./host-tenant.ts";
import type { SessionManager} from "./sessions.ts";
import { parseSessionCookie } from "./sessions.ts";
import type { OAuthGrantService } from "./oauth-grants.ts";
import { assertActionChannelAndScopes } from "./permissions.ts";
import { AuditLogger } from "./audit.ts";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function negotiateLocale(acceptLanguage: string | null | undefined): Locale {
  if (!acceptLanguage) return "zh-CN";
  const tags = acceptLanguage
    .split(",")
    .map((part) => {
      const [rawTag, ...params] = part.trim().split(";");
      let q = 1;
      for (const p of params) {
        const m = /^q=([0-9.]+)$/i.exec(p.trim());
        if (m) q = Number.parseFloat(m[1]!);
      }
      return { tag: (rawTag ?? "").toLowerCase(), q: Number.isFinite(q) ? q : 0 };
    })
    .sort((a, b) => b.q - a.q);

  for (const { tag } of tags) {
    if (tag.startsWith("zh")) return "zh-CN";
    if (tag.startsWith("en")) return "en";
    if (tag.startsWith("ja")) return "ja";
    if (tag.startsWith("es")) return "es";
    const exact = SUPPORTED_LOCALES.find((l) => l.toLowerCase() === tag);
    if (exact) return exact;
  }
  return "zh-CN";
}

export interface PrincipalResolverOptions {
  store: IdentityStore;
  domainService: CustomDomainService;
  sessionManager: SessionManager;
  oauthService: OAuthGrantService;
  auditLogger?: AuditLogger;
  idGenerator?: IdGenerator;
}

export interface ResolvePrincipalOptions {
  /** For bearer-authenticated agent routes, specify "MCP" or "A2A". Defaults to "MCP". */
  agentChannel?: "MCP" | "A2A";
  /** Optional formId to hydrate principal's form-scoped RBAC roles into ctx.principal.roles. */
  formId?: string;
  /** Optional route template for sanitized audit logging (never raw URL params). */
  routeTemplate?: string;
  /** Skip CSRF check only for non-browser / special flows if ever explicitly needed; default false. */
  skipCsrf?: boolean;
}

/**
 * Primary G02 -> All Routes contract (docs/engineering/integration.md).
 * Resolves verified tenant, principal, channel, scopes, locale, and requestId from the HTTP Request.
 * NEVER trusts caller-asserted identity headers (X-Tenant-Id, X-Principal-Id, X-User-Id, X-Agent-Id, X-Confirmed).
 */
export class PrincipalResolver {
  private readonly store: IdentityStore;
  private readonly domainService: CustomDomainService;
  private readonly sessionManager: SessionManager;
  private readonly oauthService: OAuthGrantService;
  private readonly auditLogger: AuditLogger;
  private readonly idGenerator: IdGenerator;

  constructor(options: PrincipalResolverOptions) {
    this.store = options.store;
    this.domainService = options.domainService;
    this.sessionManager = options.sessionManager;
    this.oauthService = options.oauthService;
    this.auditLogger = options.auditLogger ?? new AuditLogger({ store: options.store });
    this.idGenerator = options.idGenerator ?? defaultIdGenerator;
  }

  async resolvePrincipal(
    request: Request,
    requiredAction: Action,
    options: ResolvePrincipalOptions = {},
  ): Promise<ResolvedContext> {
    const requestId = this.idGenerator("req");
    const locale = negotiateLocale(request.headers.get("accept-language"));

    const url = new URL(request.url);
    const rawHost = request.headers.get("host") ?? url.host;

    // 1. Resolve verified host -> tenant (never from X-Tenant-Id or query string)
    const { tenant, host } = await this.domainService.resolveTenantByHost(
      rawHost,
      url.protocol,
      requestId,
    );

    const expectedOrigin = `${url.protocol}//${rawHost.toLowerCase()}`;
    const authHeader = request.headers.get("authorization");
    const cookieSessionId = parseSessionCookie(request.headers.get("cookie"));

    let channel: Channel = "WEB";
    let context: ResolvedContext;

    try {
      if (authHeader && /^Bearer\s+/i.test(authHeader)) {
        // Delegated agent channel (MCP or A2A) — NEVER elevated to trusted WEB session
        channel = options.agentChannel ?? "MCP";
        const rawToken = authHeader.replace(/^Bearer\s+/i, "").trim();
        const grant = await this.oauthService.verifyAccessToken(
          tenant.tenantId,
          rawToken,
          requestId,
        );

        context = {
          tenantId: tenant.tenantId,
          hostname: host.hostname,
          principal: {
            principalId: grant.applicantId,
            kind: "USER",
            isAuthenticated: true,
            isTrustedWebSession: false,
            roles: [], // Agents never inherit staff RBAC roles
          },
          channel,
          scopes: [...grant.scopes],
          grantId: grant.grantId,
          clientId: grant.clientId,
          grantFormId: grant.formId,
          grantFormSlug: grant.formSlug,
          allowedFields: grant.allowedFields ?? null,
          locale,
          requestId,
        };
      } else if (cookieSessionId) {
        const session = await this.sessionManager.validateSession(
          tenant.tenantId,
          cookieSessionId,
        );

        if (session) {
          if (WRITE_METHODS.has(request.method.toUpperCase()) && !options.skipCsrf) {
            this.sessionManager.validateCsrf({
              session,
              request,
              expectedOrigin,
              requestId,
            });
          }

          const roleRecords =
            session.kind === "USER"
              ? await this.store.listPrincipalFormRoles(
                  tenant.tenantId,
                  session.principalId,
                  options.formId,
                )
              : [];

          context = {
            tenantId: tenant.tenantId,
            hostname: host.hostname,
            principal: {
              principalId: session.principalId,
              kind: session.kind,
              isAuthenticated: true,
              isTrustedWebSession: true,
              sessionId: session.sessionId,
              anonymousFormSlug: session.anonymousFormSlug ?? null,
              roles: roleRecords.map((r) => r.role),
            },
            channel: "WEB",
            scopes: [],
            locale,
            requestId,
          };
        } else {
          context = {
            tenantId: tenant.tenantId,
            hostname: host.hostname,
            principal: null,
            channel: "WEB",
            scopes: [],
            locale,
            requestId,
          };
        }
      } else {
        context = {
          tenantId: tenant.tenantId,
          hostname: host.hostname,
          principal: null,
          channel: "WEB",
          scopes: [],
          locale,
          requestId,
        };
      }

      // 2. Enforce action-level channel & scope requirements
      assertActionChannelAndScopes(context, requiredAction);

      await this.auditLogger.record({
        tenantId: tenant.tenantId,
        actorId: context.principal?.principalId ?? "anonymous",
        channel: context.channel,
        action: requiredAction,
        outcome: "ALLOW",
        requestId,
        routeTemplate: options.routeTemplate,
        statusCode: 200,
      });

      return context;
    } catch (err) {
      const code = err instanceof IdentityError ? err.code : "INTERNAL_ERROR";
      const status = err instanceof IdentityError ? err.status : 500;
      await this.auditLogger.record({
        tenantId: tenant.tenantId,
        actorId: "unauthenticated",
        channel,
        action: requiredAction,
        outcome: "DENY",
        reasonCode: code,
        requestId,
        routeTemplate: options.routeTemplate,
        statusCode: status,
      });
      throw err;
    }
  }
}
