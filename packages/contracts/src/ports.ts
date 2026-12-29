import type {
  ApproveConfirmationRequest,
  Case,
  Confirmation,
  CreateCaseRequest,
  Id,
  ListCasesResponse,
  Locale,
  Manifest,
  Precheck,
  RequestConfirmationRequest,
  RequestCorrectionRequest,
  UpdateCaseRequest,
  Version,
  VersionRequest,
} from "./types.ts";

export interface ClockPort {
  now(): Date;
  nowIso(): string;
}

export interface IdGeneratorPort {
  nextId(prefix: string): string;
}

export const systemClock: ClockPort = {
  now: () => new Date(),
  nowIso: () => new Date().toISOString(),
};

export const cryptoIdGenerator: IdGeneratorPort = {
  nextId: (prefix: string) => {
    const raw = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    return `${prefix}_${raw}`;
  },
};

export type Channel = "web" | "mcp" | "a2a";
export type PrincipalRole =
  | "applicant"
  | "reviewer"
  | "specialist"
  | "editor"
  | "admin";

export type OAuthScope =
  | "form.read"
  | "case.read"
  | "case.write"
  | "attachment.write"
  | "case.check"
  | "confirmation.request";

export interface RequestContext {
  requestId: string;
  tenantId: string;
  host: string;
  locale: Locale;
  channel: Channel;
  principalId?: string;
  roles: PrincipalRole[];
  scopes: OAuthScope[];
  allowedFields?: string[];
  clientId?: string;
  sessionId?: string;
}

export interface RequiredAction {
  action: string;
  allowAnonymous?: boolean;
  requireWebSession?: boolean;
  requireCsrf?: boolean;
  requiredScopes?: OAuthScope[];
  requiredRoles?: PrincipalRole[];
  slug?: string;
  caseId?: string;
}

export interface FetcherLike {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<{ success: boolean; results?: T[]; meta?: unknown }>;
  all<T = Record<string, unknown>>(): Promise<{ success: boolean; results: T[]; meta?: unknown }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<{ success: boolean; results: T[]; meta?: unknown }[]>;
}

export interface R2BucketLike {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown, options?: unknown): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
}

export interface QueueLike<Body = unknown> {
  send(message: Body, options?: unknown): Promise<void>;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export interface MessageBatchLike<Body = unknown> {
  readonly queue: string;
  readonly messages: readonly {
    readonly id: string;
    readonly timestamp: Date;
    readonly body: Body;
    ack(): void;
    retry(options?: unknown): void;
  }[];
  ackAll(): void;
  retryAll(options?: unknown): void;
}

export interface ScheduledControllerLike {
  readonly cron: string;
  readonly scheduledTime: number;
  noRetry(): void;
}

export interface WorkerEnv {
  ASSETS?: FetcherLike;
  DB?: D1DatabaseLike;
  FILES?: R2BucketLike;
  NOTIFY_QUEUE?: QueueLike<unknown>;
  APP_ENV?: string;
  APP_ORIGIN?: string;
  /** Explicitly opt in to one-use institution invitations on HTTPS. */
  INVITE_LOGIN?: string;
  /** Open sign-in via an expiring email code. The keyed digest secret is a Worker secret. */
  EMAIL_LOGIN?: string;
  EMAIL_LOGIN_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  EMAIL_PROVIDER?: string;
  EMAIL_FROM?: string;
  EMAIL_ALLOWED_RECIPIENTS?: string;
  EMAIL?: { send(message: { from: string; to: string; subject: string; text: string }): Promise<{ messageId: string }> };
  RESEND_API_KEY?: string;
  CORE_SHA?: string;
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
  ENABLE_MCP?: string;
  ENABLE_A2A?: string;
  /** AF-053: "cloudflare", "google" or an https DNS-over-HTTPS JSON endpoint for custom domain TXT checks. */
  CUSTOM_DOMAIN_DNS_RESOLVER?: string;
  /** AF-053: "probe" (default) or "cloudflare-saas" for the certificate readiness check. */
  CUSTOM_DOMAIN_HTTPS_CHECK?: string;
  /** AF-053: optional Cloudflare for SaaS zone that holds customer custom hostnames. */
  CF_SAAS_ZONE_ID?: string;
  /** AF-053: optional Cloudflare for SaaS API token (secret). */
  CF_SAAS_API_TOKEN?: string;
  /** G04/G07: "online" | "offline" | "mirror" catalog connection mode for self-hosted instances. */
  DEPLOYMENT_MODE?: string;
  /** G07: optional upstream catalog base URL for self-hosted sync. */
  CATALOG_UPSTREAM_URL?: string;
  /** G07: optional public verification key (JWK/PEM/hex) for signed distribution manifests. */
  CATALOG_VERIFY_PUBLIC_KEY?: string;
  /** G07: optional signing key ID for catalog package manifests in local/test mode. */
  CATALOG_SIGNING_KEY_ID?: string;
  /** Staging/preview demo role sign-in & quick-publish enablement (never enabled when APP_ENV="production"). */
  DEMO_ROLE_LOGIN?: string;
  /** Optional default MCP tool profile ("core-v0.1" | "extended"). */
  MCP_DEFAULT_PROFILE?: string;
}

/**
 * G02 Identity & Multi-Tenant port.
 */
export interface IdentityPort {
  resolvePrincipal(
    request: Request,
    action: RequiredAction,
    env: WorkerEnv,
  ): Promise<RequestContext>;
}

/**
 * Pluggable sub-router contract for Worker lanes (G02, G03, G05, G06).
 * Return a Response if handled, or null to let the core router continue / return 404/405.
 */
export interface SubRouterContext {
  request: Request;
  url: URL;
  env: WorkerEnv;
  ctx: ExecutionContextLike;
  requestId: string;
  locale: Locale;
  identity?: IdentityPort;
  clock: ClockPort;
  idGen: IdGeneratorPort;
}

export interface SubRouter {
  handle(rc: SubRouterContext): Promise<Response | null>;
}

/**
 * G07 Queue & Cron background jobs port.
 */
export interface JobsPort {
  consume(
    batch: MessageBatchLike<unknown>,
    env: WorkerEnv,
    ctx: ExecutionContextLike,
  ): Promise<void>;
  sweep(
    controller: ScheduledControllerLike,
    env: WorkerEnv,
    ctx: ExecutionContextLike,
  ): Promise<void>;
}

/**
 * Unified API client contract shared by real HTTP client (apps/web) and fixture fake client.
 */
export interface ApiClient {
  readonly mode: "http" | "fixture-fake";
  getManifest(slug: string, locale?: Locale): Promise<Manifest>;
  listMyCases(slug: string, cursor?: string): Promise<ListCasesResponse>;
  createCase(
    slug: string,
    body: CreateCaseRequest,
    idempotencyKey: string,
  ): Promise<Case>;
  getCase(caseId: Id, locale?: Locale): Promise<Case>;
  updateCase(
    caseId: Id,
    body: UpdateCaseRequest,
    idempotencyKey: string,
  ): Promise<Case>;
  putAttachment(
    caseId: Id,
    input: { version: Version; key: string; file: File | Blob; fileName: string },
    idempotencyKey: string,
  ): Promise<Case>;
  precheckCase(
    caseId: Id,
    body: VersionRequest,
    idempotencyKey: string,
    locale?: Locale,
  ): Promise<Precheck>;
  requestConfirmation(
    caseId: Id,
    body: RequestConfirmationRequest,
    idempotencyKey: string,
  ): Promise<Confirmation>;
  approveAndSubmit(
    confirmationId: Id,
    body: ApproveConfirmationRequest,
    idempotencyKey: string,
  ): Promise<Case>;
  requestCorrection(
    caseId: Id,
    body: RequestCorrectionRequest,
    idempotencyKey: string,
  ): Promise<Case>;
  acceptCase(
    caseId: Id,
    body: VersionRequest,
    idempotencyKey: string,
  ): Promise<Case>;
  withdrawCase(
    caseId: Id,
    body: VersionRequest,
    idempotencyKey: string,
  ): Promise<Case>;
}
