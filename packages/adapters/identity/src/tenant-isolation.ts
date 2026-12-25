import { IdentityError, defaultClock, type Clock } from "./types.ts";

/**
 * Headers that MUST NEVER be trusted as caller-asserted identity, tenant, role, or confirmation state.
 */
export const SPOOFABLE_IDENTITY_HEADERS = [
  "x-user-id",
  "x-tenant-id",
  "x-organization-id",
  "x-org-id",
  "x-principal-id",
  "x-actor-id",
  "x-role",
  "x-roles",
  "x-permissions",
  "x-is-admin",
  "x-confirmed",
  "x-agent-id",
  "x-forwarded-host",
  "x-original-host",
] as const;

/**
 * Request-body fields that callers MUST NEVER use to assert or escalate identity/authorization state.
 */
export const SPOOFABLE_BODY_IDENTITY_KEYS = new Set<string>([
  "userId",
  "tenantId",
  "organizationId",
  "principalId",
  "actorId",
  "role",
  "roles",
  "permissions",
  "isAdmin",
  "confirmed",
  "isConfirmed",
  "trustedWebSession",
]);

export interface SpoofDetectionReport {
  hasSpoofedClaims: boolean;
  spoofedHeaders: string[];
  spoofedBodyKeys: string[];
}

export function detectSpoofedIdentityClaims(
  request: Pick<Request, "headers">,
  parsedBody?: Record<string, unknown> | null,
): SpoofDetectionReport {
  const spoofedHeaders: string[] = [];
  for (const headerName of SPOOFABLE_IDENTITY_HEADERS) {
    if (request.headers.get(headerName) !== null) {
      spoofedHeaders.push(headerName);
    }
  }

  const spoofedBodyKeys: string[] = [];
  if (parsedBody && typeof parsedBody === "object" && !Array.isArray(parsedBody)) {
    for (const key of Object.keys(parsedBody)) {
      if (SPOOFABLE_BODY_IDENTITY_KEYS.has(key)) {
        spoofedBodyKeys.push(key);
      }
    }
  }

  return {
    hasSpoofedClaims: spoofedHeaders.length > 0 || spoofedBodyKeys.length > 0,
    spoofedHeaders,
    spoofedBodyKeys,
  };
}

/**
 * Strictly rejects any request body attempting to inject caller-asserted identity/authorization claims.
 * Note: Untrusted headers are ignored by PrincipalResolver by default, while sensitive write handlers
 * may also call this guard to fail closed on body/header spoofing attempts.
 */
export function assertNoSpoofedBodyClaims(
  parsedBody: Record<string, unknown> | null | undefined,
  options: {
    allowKeys?: readonly string[];
    requestId?: string;
  } = {},
): void {
  if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) return;
  const allow = new Set(options.allowKeys ?? []);
  for (const key of Object.keys(parsedBody)) {
    if (SPOOFABLE_BODY_IDENTITY_KEYS.has(key) && !allow.has(key)) {
      throw new IdentityError({
        code: "SPOOFED_IDENTITY_CLAIM",
        status: 403,
        message: "Caller-asserted identity, tenant, role, permission, or confirmation fields are forbidden.",
        requestId: options.requestId,
        key,
      });
    }
  }
}

export function stripUntrustedIdentityBodyClaims<T extends Record<string, unknown>>(
  parsedBody: T,
  allowKeys: readonly string[] = [],
): Partial<T> {
  const allow = new Set(allowKeys);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsedBody)) {
    if (SPOOFABLE_BODY_IDENTITY_KEYS.has(k) && !allow.has(k)) continue;
    out[k] = v;
  }
  return out as Partial<T>;
}

const SAFE_SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:@-]{0,127}$/;

export interface TenantCacheKeyParts {
  tenantId: string;
  namespace: string;
  key: string;
  principalId?: string | null;
  organizationId?: string | null;
}

/**
 * Builds a collision-proof, strictly tenant-partitioned cache key.
 * Prevents cross-tenant cache poisoning and multi-org leakage.
 */
export function buildTenantCacheKey(parts: TenantCacheKeyParts): string {
  if (!SAFE_SEGMENT_RE.test(parts.tenantId)) {
    throw new IdentityError({
      code: "INVALID_TENANT_CACHE_KEY",
      status: 400,
      message: "Valid tenantId is required for tenant-scoped caching.",
    });
  }
  if (!SAFE_SEGMENT_RE.test(parts.namespace)) {
    throw new IdentityError({
      code: "INVALID_TENANT_CACHE_KEY",
      status: 400,
      message: "Valid namespace is required for tenant-scoped caching.",
    });
  }
  if (!parts.key || /[\r\n\0]/.test(parts.key)) {
    throw new IdentityError({
      code: "INVALID_TENANT_CACHE_KEY",
      status: 400,
      message: "Cache key contains invalid characters.",
    });
  }
  const orgSeg = parts.organizationId ? encodeURIComponent(parts.organizationId) : "_";
  const principalSeg = parts.principalId ? encodeURIComponent(parts.principalId) : "_public_";
  return `t:${encodeURIComponent(parts.tenantId)}|o:${orgSeg}|p:${principalSeg}|ns:${encodeURIComponent(parts.namespace)}|k:${encodeURIComponent(parts.key)}`;
}

interface CacheEntry<V> {
  tenantId: string;
  principalId: string | null;
  namespace: string;
  value: V;
  expiresAt: number;
}

/**
 * Multi-tenant isolated cache. Every lookup requires an explicit tenantId (and optional principalId)
 * and verifies stored tenant ownership on read to make cross-tenant cache pollution impossible.
 */
export class TenantScopedCache<V = unknown> {
  private readonly entries = new Map<string, CacheEntry<V>>();
  private readonly clock: Clock;
  private readonly defaultTtlMs: number;

  constructor(options: { clock?: Clock; defaultTtlMs?: number } = {}) {
    this.clock = options.clock ?? defaultClock;
    this.defaultTtlMs = options.defaultTtlMs ?? 5 * 60 * 1000;
  }

  set(parts: TenantCacheKeyParts, value: V, ttlMs = this.defaultTtlMs): string {
    const fullKey = buildTenantCacheKey(parts);
    const expiresAt = this.clock() + Math.max(1, ttlMs);
    this.entries.set(fullKey, {
      tenantId: parts.tenantId,
      principalId: parts.principalId ?? null,
      namespace: parts.namespace,
      value: structuredClone(value),
      expiresAt,
    });
    return fullKey;
  }

  get(parts: TenantCacheKeyParts): V | undefined {
    const fullKey = buildTenantCacheKey(parts);
    const entry = this.entries.get(fullKey);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.clock()) {
      this.entries.delete(fullKey);
      return undefined;
    }
    // Defense-in-depth invariant check
    if (entry.tenantId !== parts.tenantId) {
      return undefined;
    }
    if ((parts.principalId ?? null) !== entry.principalId) {
      return undefined;
    }
    return structuredClone(entry.value);
  }

  delete(parts: TenantCacheKeyParts): boolean {
    return this.entries.delete(buildTenantCacheKey(parts));
  }

  invalidateTenant(tenantId: string): number {
    let removed = 0;
    for (const [k, entry] of this.entries.entries()) {
      if (entry.tenantId === tenantId) {
        this.entries.delete(k);
        removed += 1;
      }
    }
    return removed;
  }

  invalidatePrincipal(tenantId: string, principalId: string): number {
    let removed = 0;
    for (const [k, entry] of this.entries.entries()) {
      if (entry.tenantId === tenantId && entry.principalId === principalId) {
        this.entries.delete(k);
        removed += 1;
      }
    }
    return removed;
  }

  sizeForTenant(tenantId: string): number {
    let count = 0;
    const now = this.clock();
    for (const entry of this.entries.values()) {
      if (entry.tenantId === tenantId && entry.expiresAt > now) count += 1;
    }
    return count;
  }
}
