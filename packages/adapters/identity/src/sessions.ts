import {
  IdentityError,
  defaultClock,
  defaultIdGenerator,
  type Clock,
  type IdGenerator,
  type IdentityStore,
  type SessionRecord,
} from "./types.ts";
import { constantTimeEqual, generateRandomToken } from "./pkce-oidc.ts";

export const SESSION_COOKIE_NAME = "__Host-a2aform";
export const CSRF_HEADER_NAME = "x-csrf-token";

export function parseCookies(cookieHeader: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

export const LOCAL_SESSION_COOKIE_NAME = "a2aform_local_session";

export function parseSessionCookie(cookieHeader: string | null | undefined): string | null {
  const cookies = parseCookies(cookieHeader);
  return cookies[SESSION_COOKIE_NAME] ?? cookies[LOCAL_SESSION_COOKIE_NAME] ?? null;
}

export function formatSetSessionCookie(sessionId: string, maxAgeSeconds: number): string {
  return `${SESSION_COOKIE_NAME}=${sessionId}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;
}

export function formatClearSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export interface SessionManagerOptions {
  store: IdentityStore;
  clock?: Clock;
  idGenerator?: IdGenerator;
  userSessionTtlMs?: number;
  anonymousSessionTtlMs?: number;
}

export class SessionManager {
  private readonly store: IdentityStore;
  private readonly clock: Clock;
  private readonly idGenerator: IdGenerator;
  private readonly userSessionTtlMs: number;
  private readonly anonymousSessionTtlMs: number;

  constructor(options: SessionManagerOptions) {
    this.store = options.store;
    this.clock = options.clock ?? defaultClock;
    this.idGenerator = options.idGenerator ?? defaultIdGenerator;
    this.userSessionTtlMs = options.userSessionTtlMs ?? 8 * 60 * 60 * 1000;
    this.anonymousSessionTtlMs = options.anonymousSessionTtlMs ?? 4 * 60 * 60 * 1000;
  }

  async createUserSession(
    tenantId: string,
    principalId: string,
    previousSessionId?: string | null,
  ): Promise<SessionRecord> {
    const now = this.clock();
    if (previousSessionId) {
      await this.store.revokeSession(tenantId, previousSessionId, now);
    }

    const session: SessionRecord = {
      sessionId: generateRandomToken(32),
      tenantId,
      principalId,
      kind: "USER",
      csrfToken: generateRandomToken(24),
      createdAt: now,
      expiresAt: now + this.userSessionTtlMs,
      revokedAt: null,
      rotatedFrom: previousSessionId ?? null,
      anonymousFormSlug: null,
    };
    await this.store.putSession(session);
    return session;
  }

  /**
   * AF-042: Creates an isolated browser-bound anonymous principal & session for a low-risk form.
   * Plain links do not carry this session; another browser gets a distinct principalId.
   */
  async createAnonymousSession(
    tenantId: string,
    formSlug: string,
    requestId?: string,
  ): Promise<SessionRecord> {
    const tenant = await this.store.getTenant(tenantId);
    if (!tenant || !tenant.enabled) {
      throw new IdentityError({
        code: "TENANT_UNAVAILABLE",
        status: 403,
        message: "Organization is disabled.",
        requestId,
      });
    }
    if (!tenant.policy.allowAnonymousForms) {
      throw new IdentityError({
        code: "ANONYMOUS_NOT_ALLOWED",
        status: 403,
        message: "Anonymous sessions are not enabled for this organization.",
        requestId,
      });
    }

    const now = this.clock();
    const principalId = this.idGenerator("anon");
    await this.store.putPrincipal({
      tenantId,
      principalId,
      kind: "ANONYMOUS",
      disabledAt: null,
    });

    const session: SessionRecord = {
      sessionId: generateRandomToken(32),
      tenantId,
      principalId,
      kind: "ANONYMOUS",
      csrfToken: generateRandomToken(24),
      createdAt: now,
      expiresAt: now + this.anonymousSessionTtlMs,
      revokedAt: null,
      rotatedFrom: null,
      anonymousFormSlug: formSlug,
    };
    await this.store.putSession(session);
    return session;
  }

  async validateSession(tenantId: string, sessionId: string | null | undefined): Promise<SessionRecord | null> {
    if (!sessionId) return null;
    const session = await this.store.getSession(sessionId);
    if (!session) return null;

    const now = this.clock();
    if (session.tenantId !== tenantId) return null;
    if (session.revokedAt != null || session.expiresAt <= now) return null;

    const tenant = await this.store.getTenant(tenantId);
    if (!tenant || !tenant.enabled) return null;

    const principal = await this.store.getPrincipal(tenantId, session.principalId);
    if (!principal || principal.disabledAt != null) return null;

    return session;
  }

  validateCsrf(params: {
    session: SessionRecord;
    request: Request;
    expectedOrigin: string;
    requestId?: string;
  }): void {
    const originHeader = params.request.headers.get("origin");
    const refererHeader = params.request.headers.get("referer");

    if (originHeader) {
      if (originHeader !== params.expectedOrigin) {
        throw new IdentityError({
          code: "CSRF_ORIGIN_MISMATCH",
          status: 403,
          message: "Cross-origin write request rejected.",
          requestId: params.requestId,
        });
      }
    } else if (refererHeader) {
      try {
        const refOrigin = new URL(refererHeader).origin;
        if (refOrigin !== params.expectedOrigin) {
          throw new IdentityError({
            code: "CSRF_ORIGIN_MISMATCH",
            status: 403,
            message: "Cross-origin write request rejected.",
            requestId: params.requestId,
          });
        }
      } catch {
        throw new IdentityError({
          code: "CSRF_ORIGIN_MISMATCH",
          status: 403,
          message: "Invalid request origin.",
          requestId: params.requestId,
        });
      }
    } else {
      throw new IdentityError({
        code: "CSRF_ORIGIN_MISSING",
        status: 403,
        message: "Same-origin header is required for write requests.",
        requestId: params.requestId,
      });
    }

    const token = params.request.headers.get(CSRF_HEADER_NAME);
    if (!token || !constantTimeEqual(token, params.session.csrfToken)) {
      throw new IdentityError({
        code: "CSRF_TOKEN_INVALID",
        status: 403,
        message: "CSRF token verification failed.",
        requestId: params.requestId,
      });
    }
  }

  async revokeSession(tenantId: string, sessionId: string): Promise<void> {
    await this.store.revokeSession(tenantId, sessionId, this.clock());
  }

  async revokeAllPrincipalSessions(tenantId: string, principalId: string): Promise<void> {
    await this.store.revokeAllPrincipalSessions(tenantId, principalId, this.clock());
  }
}
