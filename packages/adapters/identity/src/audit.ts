import {
  defaultClock,
  defaultIdGenerator,
  type AuditEventRecord,
  type Channel,
  type Clock,
  type IdGenerator,
  type IdentityStore,
} from "./types.ts";

/**
 * AF-052: Keys that MUST NEVER appear in application, task, or audit logs.
 */
const FORBIDDEN_LOG_KEY_RE =
  /^(cookie|set-cookie|__host-a2aform|sessionid|session_id|csrftoken|csrf_token|authorization|bearer|access_token|accesstoken|refresh_token|refreshtoken|id_token|idtoken|code|code_verifier|codeverifier|code_challenge|codechallenge|state|nonce|password|secret|token|attachmentcontent|filebytes|rawmaterial|objectkey|object_key|signedurl|signed_url|downloadurl|download_url|r2url|fields|identitycheck|webonly|emailbody|members|tenants|stack)$/i;

const FORBIDDEN_VALUE_PATTERNS = [
  /Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi,
  /__Host-a2aform=[^;\s]+/gi,
  /a2a_at_[A-Za-z0-9_-]+/g,
  /https?:\/\/[^\/\s]+\.r2\.cloudflarestorage\.com\S*/gi,
];

export function sanitizeLogString(value: string): string {
  let out = value;
  for (const re of FORBIDDEN_VALUE_PATTERNS) {
    out = out.replace(re, "[REDACTED]");
  }
  return out;
}

/**
 * Recursively strips forbidden keys and redacts sensitive token/URL patterns from log objects.
 */
export function sanitizeLogPayload(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input)) {
    if (FORBIDDEN_LOG_KEY_RE.test(key)) {
      continue;
    }
    if (typeof val === "string") {
      out[key] = sanitizeLogString(val);
    } else if (Array.isArray(val)) {
      out[key] = val.map((item) => {
        if (typeof item === "string") return sanitizeLogString(item);
        if (item && typeof item === "object") {
          return sanitizeLogPayload(item as Record<string, unknown>);
        }
        return item;
      });
    } else if (val && typeof val === "object") {
      out[key] = sanitizeLogPayload(val as Record<string, unknown>);
    } else {
      out[key] = val;
    }
  }
  return out;
}

export interface AuditLoggerOptions {
  store: IdentityStore;
  clock?: Clock;
  idGenerator?: IdGenerator;
}

export class AuditLogger {
  private readonly store: IdentityStore;
  private readonly clock: Clock;
  private readonly idGenerator: IdGenerator;

  constructor(options: AuditLoggerOptions) {
    this.store = options.store;
    this.clock = options.clock ?? defaultClock;
    this.idGenerator = options.idGenerator ?? defaultIdGenerator;
  }

  async record(params: {
    tenantId: string;
    actorId: string;
    channel: Channel;
    action: string;
    outcome: "ALLOW" | "DENY" | "ERROR";
    requestId: string;
    caseId?: string;
    version?: number;
    reasonCode?: string;
    routeTemplate?: string;
    statusCode?: number;
  }): Promise<AuditEventRecord> {
    const event: AuditEventRecord = {
      tenantId: params.tenantId,
      eventId: this.idGenerator("evt"),
      actorId: params.actorId,
      channel: params.channel,
      action: params.action,
      outcome: params.outcome,
      requestId: params.requestId,
      occurredAt: this.clock(),
      ...(params.caseId !== undefined ? { caseId: params.caseId } : {}),
      ...(params.version !== undefined ? { version: params.version } : {}),
      ...(params.reasonCode !== undefined ? { reasonCode: params.reasonCode } : {}),
      ...(params.routeTemplate !== undefined ? { routeTemplate: params.routeTemplate } : {}),
      ...(params.statusCode !== undefined ? { statusCode: params.statusCode } : {}),
    };
    await this.store.appendAuditEvent(event);
    return event;
  }
}

export interface HealthPayload {
  status: "ok" | "degraded";
  checks?: Record<string, "ok" | "fail">;
}

/**
 * AF-052: Health and readiness endpoints NEVER echo tenant IDs, members, case details, URL params, or stack traces.
 */
export function buildHealthPayload(
  ready: boolean,
  checks?: Record<string, "ok" | "fail">,
): HealthPayload {
  if (!checks) {
    return { status: ready ? "ok" : "degraded" };
  }
  const safeChecks: Record<string, "ok" | "fail"> = {};
  for (const [k, v] of Object.entries(checks)) {
    if (/^[a-z][a-z0-9_-]{0,31}$/i.test(k)) {
      safeChecks[k] = v === "ok" ? "ok" : "fail";
    }
  }
  return {
    status: ready ? "ok" : "degraded",
    checks: safeChecks,
  };
}
