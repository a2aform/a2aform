import {
  SENSITIVE_FIELD_CATEGORIES,
  type SensitiveFieldCategory,
} from "../../../contracts/src/catalog.ts";
import { defaultClock, defaultIdGenerator, type Clock, type IdGenerator } from "./types.ts";
import type { AuditEvent } from "./models.ts";

/**
 * Field-name heuristics mapped to the 9 non-none frozen SensitiveFieldCategory buckets.
 * Explicit FormFieldSpec.sensitivity always takes precedence when provided.
 */
const CATEGORY_KEY_PATTERNS: readonly [Exclude<SensitiveFieldCategory, "none">, RegExp][] = [
  ["id_image", /(id[_-]?photo|id[_-]?image|passport[_-]?scan|license[_-]?photo|front[_-]?photo|back[_-]?photo|identity[_-]?doc[_-]?image|证件照|身份证照片)/i],
  ["signature", /(signature|handwritten[_-]?sign|signed[_-]?image|esign[_-]?image|签名|手写签)/i],
  ["identity", /(national[_-]?id|id[_-]?number|id[_-]?card|passport|ssn|social[_-]?security|identity[_-]?check|identity[_-]?doc|driver[_-]?license|citizen[_-]?id|身份证|护照|证件号)/i],
  ["tax", /(tax[_-]?id|tin|ein|ssn|w2|1040|taxpayer|tax[_-]?return|withholding|税号|纳税)/i],
  ["asset", /(asset|net[_-]?worth|equity|stock|holding|property[_-]?value|real[_-]?estate|disclosure[_-]?value|财产|资产|持股|房产)/i],
  ["medical", /(medical|diagnosis|health[_-]?record|patient|prescription|allergy|blood[_-]?type|insurance[_-]?claim|病历|诊断|医疗|体检)/i],
  ["bank", /(bank[_-]?account|account[_-]?number|card[_-]?number|iban|swift|routing[_-]?number|credit[_-]?card|debit[_-]?card|cvv|银行卡|账号|开户行)/i],
  ["address", /(home[_-]?address|street[_-]?address|residential[_-]?address|mailing[_-]?address|postal[_-]?address|shipping[_-]?address|住址|家庭地址|收货地址)/i],
  ["family", /(spouse|dependent|family[_-]?member|child[_-]?name|parent[_-]?name|beneficiary|emergency[_-]?contact|marital|配偶|家庭成员|子女|家属)/i],
];

/**
 * Keys that MUST NEVER appear verbatim in application logs or AuditEvent details.
 */
const STRICT_FORBIDDEN_KEY_RE =
  /^(cookie|set-cookie|__host-a2aform|a2aform_local_session|sessionid|session_id|csrftoken|csrf_token|authorization|bearer|access_token|accesstoken|refresh_token|refreshtoken|id_token|idtoken|outbound_token|contribution_token|code|code_verifier|codeverifier|code_challenge|codechallenge|state|nonce|password|passphrase|secret|api[_-]?key|private[_-]?key|token|attachmentcontent|attachmentbytes|filebytes|rawbytes|rawmaterial|objectkey|object_key|signedurl|signed_url|downloadurl|download_url|r2url|fields|answers|formanswers|submissionvalues|rawpayload|identitycheck|webonly|emailbody|stack|dburl|databaseurl|connectionstring)$/i;

/**
 * Value-level redaction patterns catching leaked secrets, tokens, cookies, IDs, SSNs, cards, IBANs, and raw data URIs.
 */
const REDACTION_VALUE_PATTERNS: readonly [RegExp, string][] = [
  [/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]"],
  [/__Host-a2aform(?:-[a-z0-9_-]+)?=[^;\s]+/gi, "[REDACTED_COOKIE]"],
  [/a2aform_local_session=[^;\s]+/gi, "[REDACTED_COOKIE]"],
  [/\ba2a_(?:at|ctb|ml)_[A-Za-z0-9_-]+\b/g, "[REDACTED_TOKEN]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_JWT]"],
  [/https?:\/\/[^/\s]+\.r2\.cloudflarestorage\.com\S*/gi, "[REDACTED_STORAGE_URL]"],
  [/data:(?:image|application)\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{16,}/gi, "[REDACTED_BINARY_DATA]"],
  // US SSN (NNN-NN-NNNN)
  [/\b\d{3}-\d{2}-\d{4}\b/g, "[REDACTED_SSN]"],
  // China 18-digit Resident ID (6-digit area + 19/20xx birth + 4 check)
  [/\b[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b/g, "[REDACTED_ID_NUMBER]"],
  // IBAN (2 letters + 2 check digits + 11-30 alphanumeric)
  [/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g, "[REDACTED_IBAN]"],
  // Bank / Payment card numbers (13-19 digits, optionally grouped by space or dash)
  [/\b(?:\d[ -]?){13,19}\b/g, "[REDACTED_CARD_OR_ACCOUNT]"],
];

export function isSensitiveCategory(category: SensitiveFieldCategory | undefined): boolean {
  return Boolean(category && category !== "none");
}

export function classifyFieldSensitivity(
  fieldKey: string,
  declared?: SensitiveFieldCategory,
): SensitiveFieldCategory {
  if (declared && (SENSITIVE_FIELD_CATEGORIES as readonly string[]).includes(declared)) {
    return declared;
  }
  const normalized = fieldKey.trim();
  for (const [category, pattern] of CATEGORY_KEY_PATTERNS) {
    if (pattern.test(normalized)) return category;
  }
  return "none";
}

export function classifyRecordSensitivities(
  record: Record<string, unknown>,
  declaredMap?: Readonly<Record<string, SensitiveFieldCategory>>,
): Record<string, SensitiveFieldCategory> {
  const result: Record<string, SensitiveFieldCategory> = {};
  for (const key of Object.keys(record)) {
    result[key] = classifyFieldSensitivity(key, declaredMap?.[key]);
  }
  return result;
}

export function maskValueForConfirmationDisplay(
  value: unknown,
  category: SensitiveFieldCategory,
): string {
  if (value === null || value === undefined) return "";
  const str = typeof value === "string" ? value : JSON.stringify(value);
  if (!isSensitiveCategory(category)) {
    return str.length > 160 ? `${str.slice(0, 157)}...` : str;
  }
  if (category === "id_image" || category === "signature") {
    return `[${category.toUpperCase()} ATTACHED]`;
  }
  const trimmed = str.trim();
  if (trimmed.length <= 4) return "****";
  if (trimmed.length <= 8) return `${trimmed.slice(0, 1)}****${trimmed.slice(-1)}`;
  return `${trimmed.slice(0, 2)}****${trimmed.slice(-4)}`;
}

export function redactSensitiveString(input: string): string {
  let out = input;
  for (const [pattern, replacement] of REDACTION_VALUE_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export interface RedactOptions {
  /** Explicit map of field key -> SensitiveFieldCategory from the form definition. */
  fieldSensitivities?: Readonly<Record<string, SensitiveFieldCategory>>;
  /** When true (default), strip forbidden secret/answer keys completely; when false, replace with "[REDACTED]". */
  dropForbiddenKeys?: boolean;
  maxDepth?: number;
}

function redactValueInternal(
  val: unknown,
  options: RedactOptions,
  depth: number,
): unknown {
  const maxDepth = options.maxDepth ?? 8;
  if (depth > maxDepth) return "[REDACTED_DEPTH_LIMIT]";
  if (val === null || val === undefined) return val;
  if (val instanceof Uint8Array || val instanceof ArrayBuffer) {
    return "[REDACTED_BINARY]";
  }
  if (typeof val === "string") {
    return redactSensitiveString(val);
  }
  if (Array.isArray(val)) {
    return val.map((item) => redactValueInternal(item, options, depth + 1));
  }
  if (typeof val === "object") {
    return redactSensitiveObject(val as Record<string, unknown>, options, depth + 1);
  }
  return val;
}

/**
 * Recursively strips/masks secrets, raw tokens, cookies, ID numbers, bank cards,
 * full application answers, raw attachment payloads, and any classified sensitive fields.
 */
export function redactSensitiveObject(
  input: Record<string, unknown>,
  options: RedactOptions = {},
  depth = 0,
): Record<string, unknown> {
  const dropForbidden = options.dropForbiddenKeys ?? true;
  const out: Record<string, unknown> = {};

  for (const [key, val] of Object.entries(input)) {
    if (STRICT_FORBIDDEN_KEY_RE.test(key)) {
      if (!dropForbidden) out[key] = "[REDACTED]";
      continue;
    }
    const category = classifyFieldSensitivity(key, options.fieldSensitivities?.[key]);
    if (isSensitiveCategory(category)) {
      out[key] = `[REDACTED:${category}]`;
      continue;
    }
    out[key] = redactValueInternal(val, options, depth);
  }
  return out;
}

export interface SecurityAuditSink {
  append(event: AuditEvent): Promise<void> | void;
}

export class InMemorySecurityAuditSink implements SecurityAuditSink {
  readonly events: AuditEvent[] = [];

  append(event: AuditEvent): void {
    this.events.push(structuredClone(event));
  }
}

export interface SecurityAuditTrailOptions {
  sink?: SecurityAuditSink;
  clock?: Clock;
  idGenerator?: IdGenerator;
}

/**
 * Structured security audit logger that unconditionally redacts all details and string fields
 * before persisting AuditEvent records.
 */
export class SecurityAuditTrail {
  readonly sink: SecurityAuditSink;
  private readonly clock: Clock;
  private readonly idGenerator: IdGenerator;

  constructor(options: SecurityAuditTrailOptions = {}) {
    this.sink = options.sink ?? new InMemorySecurityAuditSink();
    this.clock = options.clock ?? defaultClock;
    this.idGenerator = options.idGenerator ?? defaultIdGenerator;
  }

  async record(
    input: Omit<AuditEvent, "eventId" | "occurredAt"> & {
      fieldSensitivities?: Readonly<Record<string, SensitiveFieldCategory>>;
    },
  ): Promise<AuditEvent> {
    const { fieldSensitivities, details, ...rest } = input;
    const sanitizedDetails = details
      ? redactSensitiveObject(details, { fieldSensitivities, dropForbiddenKeys: true })
      : undefined;

    const event: AuditEvent = {
      ...rest,
      eventId: this.idGenerator("evt"),
      occurredAt: new Date(this.clock()).toISOString(),
      ...(rest.routeTemplate ? { routeTemplate: redactSensitiveString(rest.routeTemplate) } : {}),
      ...(sanitizedDetails ? { details: sanitizedDetails } : {}),
    };
    await this.sink.append(event);
    return event;
  }
}
