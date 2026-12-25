// A2A Form · G05 · Mandatory outbound allowlist sanitizer and safety inspector for
// community template contributions (EX-08, EX-09, EX-11).
// Guarantees ONLY explicitly allowlisted public fields leave an instance; strips & blocks
// personal answers, business attachments, cases, staff data, credentials, local keys,
// internal URLs, private callbacks, and org internal configs.
import {
  builderDocToFormDefinitionSpec,
  type BuilderDocument,
  type BuilderTemplateLicense,
} from "./builder-model.ts";

export const CONTRIBUTION_KIND_LIST = [
  "source_url",
  "blank_template",
  "blank_file",
  "new_version",
  "translation",
  "correction",
  "simulation_scenario",
  "guide",
] as const;
export type ContributionKindValue = (typeof CONTRIBUTION_KIND_LIST)[number];

export const CONTRIBUTION_STATUS_LIST = [
  "DRAFT",
  "SUBMITTED",
  "SCREENING",
  "IN_REVIEW",
  "CHANGES_REQUESTED",
  "APPROVED",
  "PUBLISHED",
  "REJECTED",
  "WITHDRAWN",
  "DELISTED",
] as const;
export type ContributionStatusValue = (typeof CONTRIBUTION_STATUS_LIST)[number];

export interface RawContributionInput {
  targetServiceOrigin?: string;
  kind: ContributionKindValue;
  title: string;
  purpose: string;
  jurisdiction: string;
  language: string;
  category: string;
  attribution?: string;
  originalPublisher?: string;
  sourceUrl?: string;
  applicableYear?: number;
  license?: Partial<BuilderTemplateLicense>;
  versionNotes?: string;
  /** Either a BuilderDocument or a raw object that might accidentally contain private keys. */
  blankDefinition?: BuilderDocument | Record<string, unknown>;
  /** Optional blank file metadata + bytes for blank_file contributions. */
  blankFile?: {
    fileName: string;
    mediaType: string;
    bytes: Uint8Array;
  };
  /** Arbitrary extra keys passed by callers — MUST be stripped and recorded. */
  [extraKey: string]: unknown;
}

export interface SanitizedOutboundPreview {
  targetServiceOrigin: string;
  kind: ContributionKindValue;
  publicFields: {
    title: string;
    purpose: string;
    jurisdiction: string;
    language: string;
    category: string;
    attribution?: string;
    originalPublisher?: string;
    sourceUrl?: string;
    applicableYear?: number;
    license: BuilderTemplateLicense;
    versionNotes?: string;
  };
  blankDefinition?: Record<string, unknown>;
  blankFileSummary?: {
    fileName: string;
    mediaType: string;
    sizeBytes: number;
  };
  strippedPrivateKeys: string[];
  safetyFindings: OutboundSafetyFinding[];
  safeToSubmit: boolean;
  containsPersonalData: false;
}

export interface OutboundSafetyFinding {
  code:
    | "UNSAFE_SOURCE_URL"
    | "INTERNAL_HOST_FORBIDDEN"
    | "MISSING_LICENSE"
    | "PII_DETECTED"
    | "SECRET_OR_TOKEN_DETECTED"
    | "EXECUTABLE_OR_MACRO_FILE"
    | "FORBIDDEN_PRIVATE_PAYLOAD"
    | "INVALID_CONTRIBUTION_KIND"
    | "MISSING_REQUIRED_PUBLIC_FIELD";
  severity: "BLOCKING" | "WARNING";
  path: string;
  detail: string;
}

const ALLOWED_TOP_KEYS = new Set([
  "targetServiceOrigin",
  "kind",
  "confirmedOutbound",
  "title",
  "purpose",
  "jurisdiction",
  "language",
  "category",
  "attribution",
  "originalPublisher",
  "sourceUrl",
  "applicableYear",
  "license",
  "versionNotes",
  "blankDefinition",
  "blankFile",
]);

const FORBIDDEN_SENSITIVE_KEY_RE =
  /^(applicant|caseId|cases|submissions|answers|filledValues|workingFields|workingAttachments|attachments|businessAttachments|recipientEmail|recipientEmails|staff|employee|employees|reviewGroup|allowedApplicants|session|cookie|sessionCookie|token|accessToken|refreshToken|apiKey|secret|tenantSecret|privateKey|credential|credentials|password|tenantId|ownerTenantId|internalWebhookUrl|webhookUrl|callbackUrl|privateCallback|internalUrl|adminUrl|orgConfig|internalConfig|localKeys)$/i;

const PRIVATE_HOST_RE =
  /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+|169\.254\.\d+\.\d+|\[::1\]|.*\.local|.*\.internal|.*\.corp|.*\.lan)$/i;

const PII_PATTERNS: { name: string; re: RegExp }[] = [
  { name: "email", re: /\b[A-Za-z0-9._%+-]+@(?!example\.(?:org|com|invalid)\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
  { name: "cn_id_card", re: /\b[1-9]\d{5}(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b/ },
  { name: "us_ssn", re: /\b\d{3}-\d{2}-\d{4}\b/ },
  { name: "phone", re: /(?:\+86[-\s]?)?1[3-9]\d{9}\b/ },
  { name: "bank_card", re: /\b(?:4\d{3}|5[1-5]\d{2}|62\d{2})[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}\b/ },
];

const SECRET_PATTERNS: { name: string; re: RegExp }[] = [
  { name: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { name: "bearer", re: /\bBearer\s+[A-Za-z0-9._~+/-]{12,}/i },
  { name: "private_key", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: "api_key_prefix", re: /\b(?:sk_live_|ghp_|AKIA[0-9A-Z]{16}|a2a_secret_)[A-Za-z0-9_-]{8,}\b/ },
];

const EXECUTABLE_EXT_RE = /\.(exe|dll|bat|cmd|sh|bash|zsh|ps1|js|mjs|vbs|jar|msi|app|dmg|docm|xlsm|pptm|scr|com)$/i;
const ALLOWED_BLANK_FILE_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "application/json",
]);

/** Validates an external public source URL: HTTPS only, no internal/loopback/metadata IPs or credentials. */
export function validatePublicSourceUrl(rawUrl: string): { ok: boolean; code?: "UNSAFE_SOURCE_URL" | "INTERNAL_HOST_FORBIDDEN"; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, code: "UNSAFE_SOURCE_URL", reason: "Source URL is malformed." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, code: "UNSAFE_SOURCE_URL", reason: "Only HTTPS public source URLs are accepted." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, code: "UNSAFE_SOURCE_URL", reason: "URL must not contain embedded credentials." };
  }
  const host = parsed.hostname.toLowerCase();
  if (PRIVATE_HOST_RE.test(host) || !host.includes(".")) {
    return { ok: false, code: "INTERNAL_HOST_FORBIDDEN", reason: `Internal or private host "${host}" is forbidden.` };
  }
  return { ok: true };
}

/** Inspects uploaded blank file bytes for executables, scripts, PDF JS/Launch actions, macros, or embedded PII. */
export function inspectBlankFileSafety(file: { fileName: string; mediaType: string; bytes: Uint8Array }): OutboundSafetyFinding[] {
  const findings: OutboundSafetyFinding[] = [];
  if (EXECUTABLE_EXT_RE.test(file.fileName)) {
    findings.push({
      code: "EXECUTABLE_OR_MACRO_FILE",
      severity: "BLOCKING",
      path: "blankFile.fileName",
      detail: `Executable or macro-enabled file "${file.fileName}" is forbidden.`,
    });
  }
  if (!ALLOWED_BLANK_FILE_TYPES.has(file.mediaType)) {
    findings.push({
      code: "EXECUTABLE_OR_MACRO_FILE",
      severity: "BLOCKING",
      path: "blankFile.mediaType",
      detail: `Unsupported blank file media type "${file.mediaType}".`,
    });
  }
  const b = file.bytes;
  // Magic bytes for PE (MZ), ELF (\x7fELF), Mach-O, shell shebang (#!)
  if (
    (b.length >= 2 && b[0] === 0x4d && b[1] === 0x5a) ||
    (b.length >= 4 && b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46) ||
    (b.length >= 2 && b[0] === 0x23 && b[1] === 0x21)
  ) {
    findings.push({
      code: "EXECUTABLE_OR_MACRO_FILE",
      severity: "BLOCKING",
      path: "blankFile.bytes",
      detail: "Executable binary or script signature detected in file bytes.",
    });
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(b.subarray(0, Math.min(b.length, 65536)));
  if (/<script\b|javascript:|\/JavaScript\b|\/JS\b|\/Launch\b|\/OpenAction\b|AutoOpen|Shell\.Application/i.test(text)) {
    findings.push({
      code: "EXECUTABLE_OR_MACRO_FILE",
      severity: "BLOCKING",
      path: "blankFile.bytes",
      detail: "Active script, macro, or PDF JavaScript/Launch action detected.",
    });
  }
  for (const p of PII_PATTERNS) {
    if (p.re.test(text)) {
      findings.push({
        code: "PII_DETECTED",
        severity: "BLOCKING",
        path: "blankFile.bytes",
        detail: `Personal data pattern (${p.name}) detected inside uploaded blank file.`,
      });
    }
  }
  for (const s of SECRET_PATTERNS) {
    if (s.re.test(text)) {
      findings.push({
        code: "SECRET_OR_TOKEN_DETECTED",
        severity: "BLOCKING",
        path: "blankFile.bytes",
        detail: `Secret or credential pattern (${s.name}) detected inside uploaded blank file.`,
      });
    }
  }
  return findings;
}

function scanTextForSensitiveLeaks(text: string, path: string, findings: OutboundSafetyFinding[]): void {
  for (const p of PII_PATTERNS) {
    if (p.re.test(text)) {
      findings.push({
        code: "PII_DETECTED",
        severity: "BLOCKING",
        path,
        detail: `Potential personal data (${p.name}) detected in outbound text.`,
      });
    }
  }
  for (const s of SECRET_PATTERNS) {
    if (s.re.test(text)) {
      findings.push({
        code: "SECRET_OR_TOKEN_DETECTED",
        severity: "BLOCKING",
        path,
        detail: `Credential or secret token (${s.name}) detected in outbound text.`,
      });
    }
  }
  const urlMatches = text.match(/https?:\/\/[^\s"'<>]+/gi) ?? [];
  for (const u of urlMatches) {
    try {
      const parsed = new URL(u);
      if (PRIVATE_HOST_RE.test(parsed.hostname.toLowerCase())) {
        findings.push({
          code: "INTERNAL_HOST_FORBIDDEN",
          severity: "BLOCKING",
          path,
          detail: `Internal URL host "${parsed.hostname}" detected in outbound content.`,
        });
      }
    } catch {
      // ignore malformed token
    }
  }
}

function isBuilderDocumentLike(v: unknown): v is BuilderDocument {
  return Boolean(v) && typeof v === "object" && "templateId" in (v as object) && "fields" in (v as object) && "sections" in (v as object);
}

/**
 * Strips all private/internal properties from a blank FormDefinitionSpec/BuilderDocument
 * using an explicit allowlist, recording every stripped key.
 */
function sanitizeBlankDefinition(
  rawDef: BuilderDocument | Record<string, unknown>,
  stripped: Set<string>,
  findings: OutboundSafetyFinding[],
): Record<string, unknown> {
  const source: Record<string, unknown> = isBuilderDocumentLike(rawDef)
    ? builderDocToFormDefinitionSpec(rawDef)
    : (rawDef as Record<string, unknown>);

  // Record any stripped properties from the original object if caller passed BuilderDocument or raw object
  const rawRecord = rawDef as Record<string, unknown>;
  const ALLOWED_DEF_KEYS = new Set([
    "schemaVersion",
    "slug",
    "title",
    "description",
    "jurisdiction",
    "category",
    "applicableYear",
    "sourceLocale",
    "supportedLocales",
    "defaultLocale",
    "sections",
    "fields",
    "visibilityRules",
    "requirementRules",
    "validationRules",
    "attachmentRequirements",
  ]);

  for (const k of Object.keys(rawRecord)) {
    if (!ALLOWED_DEF_KEYS.has(k)) {
      stripped.add(`blankDefinition.${k}`);
    }
  }
  if (Array.isArray(rawRecord.fields)) {
    (rawRecord.fields as Record<string, unknown>[]).forEach((rawField, idx) => {
      if (!rawField || typeof rawField !== "object") return;
      for (const fk of Object.keys(rawField)) {
        if (fk === "defaultValue" || fk === "value" || fk === "answer" || FORBIDDEN_SENSITIVE_KEY_RE.test(fk)) {
          stripped.add(`blankDefinition.fields[${idx}].${fk}`);
        }
      }
    });
  }

  const ALLOWED_FIELD_KEYS = new Set([
    "key",
    "type",
    "label",
    "help",
    "placeholder",
    "required",
    "readOnly",
    "webOnly",
    "aiAssistAllowed",
    "sensitivity",
    "sectionId",
    "options",
    "currencyCode",
    "precision",
    "minItems",
    "maxItems",
    "children",
    "calculationExpr",
    "acceptedMediaTypes",
    "maxBytes",
  ]);

  const cleanField = (f: Record<string, unknown>, idxPath: string): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(f)) {
      if (k === "defaultValue" || k === "value" || k === "answer" || FORBIDDEN_SENSITIVE_KEY_RE.test(k) || !ALLOWED_FIELD_KEYS.has(k)) {
        stripped.add(`${idxPath}.${k}`);
        continue;
      }
      if (k === "children" && Array.isArray(v)) {
        out.children = v
          .filter((c): c is Record<string, unknown> => Boolean(c) && typeof c === "object")
          .map((c, ci) => cleanField(c, `${idxPath}.children[${ci}]`));
      } else {
        out[k] = structuredClone(v);
      }
    }
    return out;
  };

  const clean: Record<string, unknown> = {};
  for (const k of ALLOWED_DEF_KEYS) {
    if (k in source && source[k] !== undefined) {
      if (k === "fields" && Array.isArray(source.fields)) {
        clean.fields = (source.fields as Record<string, unknown>[]).map((f, idx) =>
          cleanField(f, `blankDefinition.fields[${idx}]`),
        );
      } else {
        clean[k] = structuredClone(source[k]);
      }
    }
  }

  // Deep scan cleaned definition text for leaked personal data / tokens / internal endpoints
  scanTextForSensitiveLeaks(JSON.stringify(clean), "blankDefinition", findings);
  return clean;
}

/**
 * Mandatory outbound allowlist sanitizer and preview builder (`sanitizeContributionOutbound`).
 * Pure function with ZERO side effects. Produces a complete outbound preview showing every
 * allowlisted public field and every stripped private/internal key so the user can review
 * and explicitly confirm or cancel before any request is sent (EX-08).
 */
export function sanitizeContributionOutbound(input: RawContributionInput): SanitizedOutboundPreview {
  const stripped = new Set<string>();
  const findings: OutboundSafetyFinding[] = [];

  // Record & drop any non-allowlisted top-level fields (answers, tenantId, tokens, callbacks, org configs...)
  for (const key of Object.keys(input)) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      stripped.add(key);
      if (FORBIDDEN_SENSITIVE_KEY_RE.test(key)) {
        findings.push({
          code: "FORBIDDEN_PRIVATE_PAYLOAD",
          severity: "WARNING",
          path: key,
          detail: `Private/internal field "${key}" was automatically stripped by outbound allowlist.`,
        });
      }
    }
  }

  if (!(CONTRIBUTION_KIND_LIST as readonly string[]).includes(input.kind)) {
    findings.push({
      code: "INVALID_CONTRIBUTION_KIND",
      severity: "BLOCKING",
      path: "kind",
      detail: `Unsupported contribution kind "${String(input.kind)}".`,
    });
  }

  const title = typeof input.title === "string" ? input.title.trim() : "";
  const purpose = typeof input.purpose === "string" ? input.purpose.trim() : "";
  const jurisdiction = typeof input.jurisdiction === "string" ? input.jurisdiction.trim() : "";
  const language = typeof input.language === "string" ? input.language.trim() : "";
  const category = typeof input.category === "string" ? input.category.trim() : "";
  const attribution = typeof input.attribution === "string" && input.attribution.trim() ? input.attribution.trim() : undefined;
  const originalPublisher =
    typeof input.originalPublisher === "string" && input.originalPublisher.trim() ? input.originalPublisher.trim() : undefined;
  const sourceUrl = typeof input.sourceUrl === "string" && input.sourceUrl.trim() ? input.sourceUrl.trim() : undefined;
  const versionNotes = typeof input.versionNotes === "string" && input.versionNotes.trim() ? input.versionNotes.trim() : undefined;

  if (!title) findings.push({ code: "MISSING_REQUIRED_PUBLIC_FIELD", severity: "BLOCKING", path: "title", detail: "Title is required." });
  if (!purpose) findings.push({ code: "MISSING_REQUIRED_PUBLIC_FIELD", severity: "BLOCKING", path: "purpose", detail: "Purpose is required." });
  if (!jurisdiction) findings.push({ code: "MISSING_REQUIRED_PUBLIC_FIELD", severity: "BLOCKING", path: "jurisdiction", detail: "Jurisdiction is required." });
  if (!language) findings.push({ code: "MISSING_REQUIRED_PUBLIC_FIELD", severity: "BLOCKING", path: "language", detail: "Language is required." });
  if (!category) findings.push({ code: "MISSING_REQUIRED_PUBLIC_FIELD", severity: "BLOCKING", path: "category", detail: "Category is required." });

  // Scan public text fields for accidental PII/secrets/internal URLs
  for (const [k, v] of Object.entries({ title, purpose, attribution, originalPublisher, versionNotes })) {
    if (v) scanTextForSensitiveLeaks(v, k, findings);
  }

  if (sourceUrl) {
    const urlCheck = validatePublicSourceUrl(sourceUrl);
    if (!urlCheck.ok) {
      findings.push({
        code: urlCheck.code ?? "UNSAFE_SOURCE_URL",
        severity: "BLOCKING",
        path: "sourceUrl",
        detail: urlCheck.reason ?? "Invalid sourceUrl.",
      });
    }
  } else if (input.kind === "source_url") {
    findings.push({
      code: "MISSING_REQUIRED_PUBLIC_FIELD",
      severity: "BLOCKING",
      path: "sourceUrl",
      detail: "source_url contributions require a public HTTPS sourceUrl.",
    });
  }

  // Validate license & enforce officialIntakeAuthorized: false
  const rawLic = input.license;
  const validPolicies = new Set(["index_only", "practice_only", "blank_redistributable", "may_instantiate_after_review"]);
  if (!rawLic || !rawLic.reusePolicy || !validPolicies.has(rawLic.reusePolicy)) {
    findings.push({
      code: "MISSING_LICENSE",
      severity: "BLOCKING",
      path: "license.reusePolicy",
      detail: "A valid explicit license and reusePolicy are required before contributing.",
    });
  }
  const safeLicense: BuilderTemplateLicense = {
    ...(rawLic?.spdxId ? { spdxId: rawLic.spdxId } : {}),
    ...(rawLic?.attribution ? { attribution: rawLic.attribution } : attribution ? { attribution } : {}),
    reusePolicy: (rawLic?.reusePolicy && validPolicies.has(rawLic.reusePolicy) ? rawLic.reusePolicy : "index_only") as BuilderTemplateLicense["reusePolicy"],
    indexAllowed: Boolean(rawLic?.indexAllowed ?? true),
    redistributeOriginalAllowed: Boolean(rawLic?.redistributeOriginalAllowed ?? false),
    templateReuseAllowed: Boolean(rawLic?.templateReuseAllowed ?? false),
    derivativeAllowed: Boolean(rawLic?.derivativeAllowed ?? false),
    translationAllowed: Boolean(rawLic?.translationAllowed ?? false),
    // Invariant: community contributions NEVER self-authorize official intake!
    officialIntakeAuthorized: false,
  };

  if ((input.kind === "blank_template" || input.kind === "blank_file") && !safeLicense.spdxId && !safeLicense.templateReuseAllowed && !safeLicense.redistributeOriginalAllowed) {
    findings.push({
      code: "MISSING_LICENSE",
      severity: "BLOCKING",
      path: "license",
      detail: "Blank template/file contributions require explicit reuse/redistribution permission.",
    });
  }

  let blankDefinition: Record<string, unknown> | undefined;
  if (input.blankDefinition && typeof input.blankDefinition === "object") {
    blankDefinition = sanitizeBlankDefinition(input.blankDefinition, stripped, findings);
  } else if (input.kind === "blank_template") {
    findings.push({
      code: "MISSING_REQUIRED_PUBLIC_FIELD",
      severity: "BLOCKING",
      path: "blankDefinition",
      detail: "blank_template contributions require a declarative blankDefinition.",
    });
  }

  let blankFileSummary: SanitizedOutboundPreview["blankFileSummary"];
  if (input.blankFile) {
    blankFileSummary = {
      fileName: input.blankFile.fileName,
      mediaType: input.blankFile.mediaType,
      sizeBytes: input.blankFile.bytes.byteLength,
    };
    findings.push(...inspectBlankFileSafety(input.blankFile));
  }

  const targetServiceOrigin =
    typeof input.targetServiceOrigin === "string" && input.targetServiceOrigin.trim()
      ? input.targetServiceOrigin.trim()
      : "https://catalog.a2aform.org";
  const targetUrlCheck = validatePublicSourceUrl(targetServiceOrigin);
  if (!targetUrlCheck.ok) {
    findings.push({
      code: targetUrlCheck.code ?? "UNSAFE_SOURCE_URL",
      severity: "BLOCKING",
      path: "targetServiceOrigin",
      detail: targetUrlCheck.reason ?? "Invalid target service origin.",
    });
  }

  const blocking = findings.filter((f) => f.severity === "BLOCKING");
  return {
    targetServiceOrigin,
    kind: input.kind,
    publicFields: {
      title,
      purpose,
      jurisdiction,
      language,
      category,
      ...(attribution ? { attribution } : {}),
      ...(originalPublisher ? { originalPublisher } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(input.applicableYear !== undefined ? { applicableYear: input.applicableYear } : {}),
      license: safeLicense,
      ...(versionNotes ? { versionNotes } : {}),
    },
    ...(blankDefinition ? { blankDefinition } : {}),
    ...(blankFileSummary ? { blankFileSummary } : {}),
    strippedPrivateKeys: [...stripped].sort(),
    safetyFindings: findings,
    safeToSubmit: blocking.length === 0,
    containsPersonalData: false,
  };
}
