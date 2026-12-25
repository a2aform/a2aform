import {
  IdentityError,
  defaultClock,
  defaultIdGenerator,
  type Clock,
  type IdGenerator,
  type IdentityStore,
  type TenantHostRecord,
  type TenantRecord,
} from "./types.ts";

export interface DnsTxtVerifier {
  lookupTxtRecords(recordName: string): Promise<string[]>;
  checkHttpsReady(hostname: string): Promise<boolean>;
}

/**
 * Production default: fails closed when DNS/certificate verification service is not configured.
 */
export class UnconfiguredDnsTxtVerifier implements DnsTxtVerifier {
  async lookupTxtRecords(): Promise<string[]> {
    throw new IdentityError({
      code: "SERVICE_UNCONFIGURED",
      status: 503,
      message: "Domain verification service is not configured.",
    });
  }

  async checkHttpsReady(): Promise<boolean> {
    throw new IdentityError({
      code: "SERVICE_UNCONFIGURED",
      status: 503,
      message: "TLS verification service is not configured.",
    });
  }
}

const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const LOCALHOST_RE = /^(?:(?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1)(?::\d{1,5})?$/;

export function normalizeHostname(rawHost: string | null | undefined, allowLocalhost = false): string | null {
  if (!rawHost) return null;
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed || /[\s/\\@#?]/.test(trimmed)) return null;

  if (allowLocalhost && LOCALHOST_RE.test(trimmed)) {
    return trimmed.split(":")[0] ?? null;
  }

  // Strip any explicit numeric port. Intranet deployments are often reached on a non-default
  // port (e.g. forms.intranet.test:8796 or 10.77.0.1:8796); the port does not select a tenant.
  // Anything else containing ":" (non-numeric port, IPv6 literal) stays invalid.
  const portSuffix = /^(.*):(\d{1,5})$/.exec(trimmed);
  if (portSuffix) {
    const port = Number(portSuffix[2]);
    if (port < 1 || port > 65535) return null;
  }
  const withoutDefaultPort = portSuffix ? (portSuffix[1] ?? "") : trimmed;
  if (withoutDefaultPort.includes(":")) {
    return null;
  }
  if (withoutDefaultPort.length > 253 || !HOSTNAME_RE.test(withoutDefaultPort)) {
    return null;
  }
  return withoutDefaultPort;
}

export interface DomainVerificationResult {
  verified: boolean;
  reason?: "TXT_RECORD_MISSING" | "TXT_RECORD_MISMATCH" | "HTTPS_NOT_READY";
  record: TenantHostRecord;
}

export interface CustomDomainServiceOptions {
  store: IdentityStore;
  dnsVerifier?: DnsTxtVerifier;
  clock?: Clock;
  idGenerator?: IdGenerator;
  allowInsecureLocalhost?: boolean;
  /**
   * Local development only (APP_ENV=local): the local dev server is plain HTTP, so a verified,
   * HTTPS-enabled custom host may be reached over HTTP while developing. Never set in staging/production.
   */
  allowInsecureHttpForVerifiedHosts?: boolean;
  /**
   * Offline intranet mode (APP_ENV=selfhosted, DEPLOYMENT_MODE=offline): a verified ACTIVE host
   * may be reached over plain HTTP even though no HTTPS certificate exists on the intranet.
   * Never set for hosted staging/production.
   */
  allowPlainHttpForActiveHosts?: boolean;
}

export class CustomDomainService {
  private readonly store: IdentityStore;
  private readonly dnsVerifier: DnsTxtVerifier;
  private readonly clock: Clock;
  private readonly idGenerator: IdGenerator;
  private readonly allowInsecureLocalhost: boolean;
  private readonly allowInsecureHttpForVerifiedHosts: boolean;
  private readonly allowPlainHttpForActiveHosts: boolean;

  constructor(options: CustomDomainServiceOptions) {
    this.store = options.store;
    this.dnsVerifier = options.dnsVerifier ?? new UnconfiguredDnsTxtVerifier();
    this.clock = options.clock ?? defaultClock;
    this.idGenerator = options.idGenerator ?? defaultIdGenerator;
    this.allowInsecureLocalhost = options.allowInsecureLocalhost ?? false;
    this.allowInsecureHttpForVerifiedHosts = options.allowInsecureHttpForVerifiedHosts ?? false;
    this.allowPlainHttpForActiveHosts = options.allowPlainHttpForActiveHosts ?? false;
  }

  verificationTxtRecordName(hostname: string): string {
    return `_a2aform-verify.${hostname}`;
  }

  async requestDomainBinding(
    tenantId: string,
    rawHostname: string,
    requestId?: string,
  ): Promise<TenantHostRecord> {
    const hostname = normalizeHostname(rawHostname, false);
    if (!hostname) {
      throw new IdentityError({
        code: "INVALID_HOSTNAME",
        status: 400,
        message: "Hostname is invalid.",
        requestId,
      });
    }

    const tenant = await this.store.getTenant(tenantId);
    if (!tenant || !tenant.enabled) {
      throw new IdentityError({
        code: "TENANT_UNAVAILABLE",
        status: 403,
        message: "Tenant is disabled or unknown.",
        requestId,
      });
    }

    const existing = await this.store.getHost(hostname);
    if (existing && existing.tenantId !== tenantId && existing.state !== "DISABLED") {
      throw new IdentityError({
        code: "HOST_ALREADY_BOUND",
        status: 409,
        message: "Hostname is already bound to another organization.",
        requestId,
      });
    }
    // AF-053: re-requesting a hostname that is already ACTIVE for the same organization is
    // idempotent. It must not reset the binding to PENDING or rotate the verification token,
    // which would take the live custom domain out of service.
    if (existing && existing.tenantId === tenantId && existing.state === "ACTIVE") {
      return existing;
    }

    const token = `a2aform-verify=${this.idGenerator("tok")}`;
    const record: TenantHostRecord = {
      hostname,
      tenantId,
      state: "PENDING",
      verificationToken: token,
      verifiedAt: null,
      httpsEnabled: false,
    };
    await this.store.putHost(record);
    return record;
  }

  async verifyDomainBinding(
    tenantId: string,
    rawHostname: string,
    requestId?: string,
  ): Promise<DomainVerificationResult> {
    const hostname = normalizeHostname(rawHostname, false);
    if (!hostname) {
      throw new IdentityError({
        code: "INVALID_HOSTNAME",
        status: 400,
        message: "Hostname is invalid.",
        requestId,
      });
    }

    const existing = await this.store.getHost(hostname);
    if (!existing) {
      throw new IdentityError({
        code: "HOST_NOT_FOUND",
        status: 404,
        message: "Hostname binding request not found.",
        requestId,
      });
    }
    if (existing.tenantId !== tenantId) {
      throw new IdentityError({
        code: "HOST_ALREADY_BOUND",
        status: 409,
        message: "Hostname belongs to another organization.",
        requestId,
      });
    }
    if (!existing.verificationToken) {
      throw new IdentityError({
        code: "VERIFICATION_TOKEN_MISSING",
        status: 409,
        message: "Hostname has no active verification token.",
        requestId,
      });
    }

    const txtName = this.verificationTxtRecordName(hostname);
    const records = await this.dnsVerifier.lookupTxtRecords(txtName);
    if (records.length === 0) {
      return { verified: false, reason: "TXT_RECORD_MISSING", record: existing };
    }
    if (!records.includes(existing.verificationToken)) {
      return { verified: false, reason: "TXT_RECORD_MISMATCH", record: existing };
    }

    const httpsReady = await this.dnsVerifier.checkHttpsReady(hostname);
    if (!httpsReady) {
      return { verified: false, reason: "HTTPS_NOT_READY", record: existing };
    }

    const active: TenantHostRecord = {
      ...existing,
      state: "ACTIVE",
      verifiedAt: this.clock(),
      httpsEnabled: true,
    };
    await this.store.putHost(active);
    return { verified: true, record: active };
  }

  /**
   * AF-053: unbinds a hostname owned by the organization. The binding becomes DISABLED, stops
   * serving on that host, and loses its verification token and HTTPS flag, so it cannot be
   * re-activated by verifying again; rejoining requires a new request with a new TXT token.
   * Unbinding an already DISABLED binding is idempotent.
   */
  async unbindDomainBinding(
    tenantId: string,
    rawHostname: string,
    requestId?: string,
  ): Promise<{ record: TenantHostRecord; previousState: TenantHostRecord["state"]; changed: boolean }> {
    const hostname = normalizeHostname(rawHostname, false);
    if (!hostname) {
      throw new IdentityError({
        code: "INVALID_HOSTNAME",
        status: 400,
        message: "Hostname is invalid.",
        requestId,
      });
    }
    const existing = await this.store.getHost(hostname);
    if (!existing || existing.tenantId !== tenantId) {
      throw new IdentityError({
        code: "HOST_NOT_FOUND",
        status: 404,
        message: "Hostname binding not found.",
        requestId,
      });
    }
    if (existing.state === "DISABLED") {
      return { record: existing, previousState: existing.state, changed: false };
    }
    const disabled: TenantHostRecord = {
      hostname,
      tenantId,
      state: "DISABLED",
      verificationToken: undefined,
      verifiedAt: null,
      httpsEnabled: false,
    };
    await this.store.putHost(disabled);
    return { record: disabled, previousState: existing.state, changed: true };
  }

  async resolveTenantByHost(
    rawHost: string | null | undefined,
    protocol: string,
    requestId?: string,
  ): Promise<{ tenant: TenantRecord; host: TenantHostRecord }> {
    const normalized = normalizeHostname(rawHost, this.allowInsecureLocalhost);
    if (!normalized) {
      throw new IdentityError({
        code: "UNKNOWN_HOST",
        status: 404,
        message: "Host is not recognized.",
        requestId,
      });
    }

    const isLocalhost = normalized === "localhost" || normalized === "127.0.0.1" || normalized.endsWith(".localhost");
    if (protocol !== "https:" && !(this.allowInsecureLocalhost && isLocalhost) && !this.allowInsecureHttpForVerifiedHosts && !this.allowPlainHttpForActiveHosts) {
      throw new IdentityError({
        code: "HTTPS_REQUIRED",
        status: 400,
        message: "HTTPS is required.",
        requestId,
      });
    }

    const host = await this.store.getHost(normalized);
    const httpsReady = host?.httpsEnabled || this.allowPlainHttpForActiveHosts;
    if (!host || host.state !== "ACTIVE" || host.verifiedAt == null || !httpsReady) {
      throw new IdentityError({
        code: "HOST_NOT_VERIFIED",
        status: 404,
        message: "Host is not verified for any active organization.",
        requestId,
      });
    }

    const tenant = await this.store.getTenant(host.tenantId);
    if (!tenant || !tenant.enabled) {
      throw new IdentityError({
        code: "TENANT_UNAVAILABLE",
        status: 403,
        message: "Organization is disabled.",
        requestId,
      });
    }

    return { tenant, host };
  }
}

export interface ManifestOriginCheckResult {
  valid: boolean;
  reason?:
    | "INVALID_URL"
    | "HTTPS_REQUIRED"
    | "CROSS_ORIGIN_MANIFEST"
    | "CROSS_ORIGIN_REDIRECT"
    | "UNEXPECTED_MANIFEST_PATH";
  slug?: string;
}

const MANIFEST_PATH_RE = /^\/api\/v1\/forms\/([a-z0-9][a-z0-9-]{0,79})\/manifest$/;

/**
 * AF-003: Validates that a discovered manifest URL (and any redirect target)
 * stays strictly on the same verified HTTPS origin and expected manifest path.
 */
export function validateSameOriginManifestUrl(
  pageUrlStr: string,
  manifestUrlStr: string,
  redirectTargetUrlStr?: string,
  allowInsecureLocalhost = false,
): ManifestOriginCheckResult {
  let pageUrl: URL;
  let manifestUrl: URL;
  try {
    pageUrl = new URL(pageUrlStr);
    manifestUrl = new URL(manifestUrlStr, pageUrl);
  } catch {
    return { valid: false, reason: "INVALID_URL" };
  }

  const isLocalhost = pageUrl.hostname === "localhost";
  if (
    (pageUrl.protocol !== "https:" || manifestUrl.protocol !== "https:") &&
    !(allowInsecureLocalhost && isLocalhost)
  ) {
    return { valid: false, reason: "HTTPS_REQUIRED" };
  }

  if (manifestUrl.origin !== pageUrl.origin) {
    return { valid: false, reason: "CROSS_ORIGIN_MANIFEST" };
  }

  const match = MANIFEST_PATH_RE.exec(manifestUrl.pathname);
  if (!match) {
    return { valid: false, reason: "UNEXPECTED_MANIFEST_PATH" };
  }

  if (redirectTargetUrlStr !== undefined) {
    let targetUrl: URL;
    try {
      targetUrl = new URL(redirectTargetUrlStr, manifestUrl);
    } catch {
      return { valid: false, reason: "INVALID_URL" };
    }
    if (targetUrl.origin !== pageUrl.origin) {
      return { valid: false, reason: "CROSS_ORIGIN_REDIRECT" };
    }
  }

  return { valid: true, slug: match[1] };
}
