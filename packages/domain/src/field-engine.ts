/**
 * Composable Field Engine for A2A Form covering all 31 EXTENDED_FIELD_TYPES
 * (29 canonical catalog types + legacy `number` and `attachment`).
 *
 * Every field type has explicit null/empty semantics, canonical normalization,
 * serialization, and structured UnifiedValidationIssue reporting.
 */

import {
  DOMAIN_DEFAULT_LOCALE,
  type DomainLocale,
  type DynamicFieldBranch,
  type ExtendedFieldType,
  type FormFieldSpec,
  type UnifiedValidationIssue,
} from "./catalog-models.ts";
import { localizeValidationIssue, resolveLocalizedText } from "./i18n-messages.ts";
import { isStrictIsoDate, isValidEmail, isValidIdNumber, normalizeDocNo } from "./rules.ts";

// ---------------------------------------------------------------------------
// 1. Safe Regular Expression Guard (ReDoS-Resistant Subset)
// ---------------------------------------------------------------------------

export interface SafePatternCheck {
  readonly ok: boolean;
  readonly reason?: string;
}

const MAX_DECLARATIVE_PATTERN_LEN = 160;
const MAX_REPEAT_BOUND = 256;

interface RegexGroupFrame {
  hasQuantifier: boolean;
  hasAlternation: boolean;
  lastClosed?: RegexGroupFrame;
}

/**
 * Structural static analyzer for declarative regex patterns.
 * Rejects lookarounds, backreferences, nested quantifiers, unbounded repetitions,
 * and adjacent quantifiers to prevent catastrophic backtracking (ReDoS).
 */
export function checkSafeDeclarativePattern(pattern: unknown): SafePatternCheck {
  if (typeof pattern !== "string" || pattern.length === 0) {
    return { ok: false, reason: "empty" };
  }
  if (pattern.length > MAX_DECLARATIVE_PATTERN_LEN) {
    return { ok: false, reason: "tooLong" };
  }

  const stack: RegexGroupFrame[] = [{ hasQuantifier: false, hasAlternation: false }];
  let i = 0;
  let atoms = 0;
  let prevWasQuantifier = false;

  const markQuantifier = (): SafePatternCheck | null => {
    if (prevWasQuantifier) return { ok: false, reason: "adjacentQuantifiers" };
    stack[stack.length - 1]!.hasQuantifier = true;
    prevWasQuantifier = true;
    return null;
  };

  while (i < pattern.length) {
    const ch = pattern[i]!;
    const frame = stack[stack.length - 1]!;

    if (ch === "\\") {
      const next = pattern[i + 1];
      if (next === undefined) return { ok: false, reason: "danglingEscape" };
      if (/[1-9k]/.test(next)) return { ok: false, reason: "backreference" };
      i += 2;
      atoms++;
      prevWasQuantifier = false;
      frame.lastClosed = undefined;
      continue;
    }

    if (ch === "(") {
      if (pattern[i + 1] === "?") {
        if (pattern[i + 2] === ":") {
          i += 3;
        } else {
          return { ok: false, reason: "lookaroundOrSpecialGroup" };
        }
      } else {
        i += 1;
      }
      stack.push({ hasQuantifier: false, hasAlternation: false });
      prevWasQuantifier = false;
      continue;
    }

    if (ch === ")") {
      if (stack.length === 1) return { ok: false, reason: "unbalanced" };
      const closed = stack.pop()!;
      const parent = stack[stack.length - 1]!;
      parent.hasQuantifier = parent.hasQuantifier || closed.hasQuantifier;
      parent.hasAlternation = parent.hasAlternation || closed.hasAlternation;
      parent.lastClosed = closed;
      i += 1;
      atoms++;
      prevWasQuantifier = false;
      continue;
    }

    if (ch === "[") {
      let j = i + 1;
      if (pattern[j] === "^") j++;
      if (pattern[j] === "]") j++;
      while (j < pattern.length && pattern[j] !== "]") {
        if (pattern[j] === "\\") j++;
        j++;
      }
      if (j >= pattern.length) return { ok: false, reason: "unbalancedClass" };
      i = j + 1;
      atoms++;
      prevWasQuantifier = false;
      frame.lastClosed = undefined;
      continue;
    }

    if (ch === "|") {
      frame.hasAlternation = true;
      i++;
      prevWasQuantifier = false;
      frame.lastClosed = undefined;
      continue;
    }

    if (ch === "*" || ch === "+" || ch === "?") {
      if (
        ch !== "?" &&
        frame.lastClosed &&
        (frame.lastClosed.hasQuantifier || frame.lastClosed.hasAlternation)
      ) {
        return { ok: false, reason: "nestedQuantifier" };
      }
      const err = markQuantifier();
      if (err) return err;
      i++;
      if (pattern[i] === "?") i++;
      frame.lastClosed = undefined;
      continue;
    }

    if (ch === "{") {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(i));
      if (!m) {
        i++;
        atoms++;
        prevWasQuantifier = false;
        frame.lastClosed = undefined;
        continue;
      }
      const lo = Number(m[1]);
      const hi = m[2] === undefined ? lo : m[3] === "" ? Infinity : Number(m[3]);
      if (lo > MAX_REPEAT_BOUND || hi > MAX_REPEAT_BOUND) {
        return { ok: false, reason: "repeatTooLarge" };
      }
      if (
        (hi === Infinity || hi > 1) &&
        frame.lastClosed &&
        (frame.lastClosed.hasQuantifier || frame.lastClosed.hasAlternation)
      ) {
        return { ok: false, reason: "nestedQuantifier" };
      }
      const err = markQuantifier();
      if (err) return err;
      i += m[0].length;
      if (pattern[i] === "?") i++;
      frame.lastClosed = undefined;
      continue;
    }

    if (ch === "^" || ch === "$") {
      i++;
      continue;
    }

    i++;
    atoms++;
    prevWasQuantifier = false;
    frame.lastClosed = undefined;
  }

  if (stack.length !== 1) return { ok: false, reason: "unbalanced" };
  if (atoms === 0) return { ok: false, reason: "empty" };

  try {
    new RegExp(`^(?:${pattern})$`, "u");
  } catch {
    return { ok: false, reason: "syntax" };
  }
  return { ok: true };
}

export function testSafeDeclarativePattern(
  pattern: string,
  value: string,
  maxInputLength = 512,
): boolean {
  if (value.length > maxInputLength) return false;
  if (!checkSafeDeclarativePattern(pattern).ok) return false;
  try {
    return new RegExp(`^(?:${pattern})$`, "u").test(value);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 2. Exact Fixed-Point Decimal & Money Arithmetic (Zero Float Drift)
// ---------------------------------------------------------------------------

export const CURRENCY_MINOR_UNIT_SCALES: Readonly<Record<string, number>> = {
  JPY: 0,
  KRW: 0,
  VND: 0,
  CLP: 0,
  ISK: 0,
  TWD: 2,
  USD: 2,
  CNY: 2,
  EUR: 2,
  GBP: 2,
  HKD: 2,
  SGD: 2,
  AUD: 2,
  CAD: 2,
  CHF: 2,
  MXN: 2,
  INR: 2,
  BRL: 2,
  NZD: 2,
  SEK: 2,
  NOK: 2,
  DKK: 2,
  PLN: 2,
  THB: 2,
  MYR: 2,
  PHP: 2,
  IDR: 2,
  ZAR: 2,
  AED: 2,
  SAR: 2,
  KWD: 3,
  BHD: 3,
  OMR: 3,
  JOD: 3,
  TND: 3,
};

export interface NormalizedMoneyValue {
  readonly amount: string;
  readonly currency: string;
  readonly minorUnits: number;
  readonly scale: number;
}

export function getCurrencyScale(currencyCode: string): number | null {
  const code = currencyCode.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return null;
  if (code in CURRENCY_MINOR_UNIT_SCALES) {
    return CURRENCY_MINOR_UNIT_SCALES[code]!;
  }
  return null;
}

const STRICT_DECIMAL_RE = /^([+-])?(\d+)(?:\.(\d+))?$/;

/**
 * Parses a decimal string or finite number into an exact scaled BigInt without IEEE-754 drift.
 * Returns null if invalid or if fractional digits exceed `scale`.
 */
export function parseDecimalToScaledBigInt(raw: unknown, scale: number): bigint | null {
  if (typeof raw === "boolean" || raw === null || raw === undefined) return null;
  let str: string;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return null;
    str = raw.toString();
    if (/[eE]/.test(str)) {
      str = raw.toFixed(Math.min(Math.max(scale, 0), 12)).replace(/\.?0+$/, "");
      if (str === "" || str === "-") str = "0";
    }
  } else if (typeof raw === "string") {
    str = raw.normalize("NFKC").trim();
  } else {
    return null;
  }

  const m = STRICT_DECIMAL_RE.exec(str);
  if (!m) return null;
  const negative = m[1] === "-";
  const intPart = m[2]!;
  const fracPart = m[3] ?? "";
  if (fracPart.length > scale) return null;

  const paddedFrac = fracPart.padEnd(scale, "0");
  const combined = BigInt(`${intPart}${paddedFrac}`);
  return negative ? -combined : combined;
}

/**
 * Formats an exact scaled BigInt back into a canonical decimal string with `scale` decimals.
 */
export function formatScaledBigInt(value: bigint, scale: number): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const raw = abs.toString();
  if (scale === 0) {
    return `${negative ? "-" : ""}${raw}`;
  }
  const padded = raw.padStart(scale + 1, "0");
  const intPart = padded.slice(0, padded.length - scale);
  const fracPart = padded.slice(padded.length - scale);
  return `${negative ? "-" : ""}${intPart}.${fracPart}`;
}

export function parseMoneyValue(
  raw: unknown,
  defaultCurrency?: string,
  overrideScale?: number,
): NormalizedMoneyValue | null {
  if (raw === null || raw === undefined || typeof raw === "boolean") return null;

  let currency: string | undefined = defaultCurrency?.trim().toUpperCase();
  let minorUnitsBig: bigint | null;
  let scale: number | null;

  if (typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.currency === "string" && obj.currency.trim().length > 0) {
      currency = obj.currency.trim().toUpperCase();
    }
    if (!currency) return null;
    const knownScale = overrideScale ?? getCurrencyScale(currency);
    if (knownScale === null) return null;
    scale = knownScale;

    if (obj.minorUnits !== undefined && obj.amount === undefined) {
      if (typeof obj.minorUnits === "bigint") {
        minorUnitsBig = obj.minorUnits;
      } else if (typeof obj.minorUnits === "number" && Number.isSafeInteger(obj.minorUnits)) {
        minorUnitsBig = BigInt(obj.minorUnits);
      } else {
        return null;
      }
    } else if (obj.amount !== undefined) {
      minorUnitsBig = parseDecimalToScaledBigInt(obj.amount, scale);
    } else {
      return null;
    }
  } else {
    if (!currency) return null;
    const knownScale = overrideScale ?? getCurrencyScale(currency);
    if (knownScale === null) return null;
    scale = knownScale;
    minorUnitsBig = parseDecimalToScaledBigInt(raw, scale);
  }

  if (minorUnitsBig === null || scale === null || !currency) return null;
  if (
    minorUnitsBig > BigInt(Number.MAX_SAFE_INTEGER) ||
    minorUnitsBig < BigInt(Number.MIN_SAFE_INTEGER)
  ) {
    return null;
  }

  return {
    amount: formatScaledBigInt(minorUnitsBig, scale),
    currency,
    minorUnits: Number(minorUnitsBig),
    scale,
  };
}

export function sumMoneyValues(values: readonly NormalizedMoneyValue[]): NormalizedMoneyValue | null {
  if (values.length === 0) return null;
  const first = values[0]!;
  let total = 0n;
  for (const v of values) {
    if (v.currency !== first.currency || v.scale !== first.scale) {
      return null;
    }
    total += BigInt(v.minorUnits);
  }
  return {
    amount: formatScaledBigInt(total, first.scale),
    currency: first.currency,
    minorUnits: Number(total),
    scale: first.scale,
  };
}

// ---------------------------------------------------------------------------
// 3. Domain Primitives: Country, Time, DateRange, Phone, PersonName, Address, ID, File
// ---------------------------------------------------------------------------

const COMMON_ISO_ALPHA2 = new Set([
  "AE", "AR", "AT", "AU", "BE", "BH", "BR", "CA", "CH", "CL", "CN", "CO", "CZ",
  "DE", "DK", "EG", "ES", "FI", "FR", "GB", "GR", "HK", "HU", "ID", "IE", "IL",
  "IN", "IS", "IT", "JO", "JP", "KR", "KW", "LU", "MO", "MX", "MY", "NL", "NO",
  "NZ", "OM", "PE", "PH", "PL", "PT", "QA", "RO", "SA", "SE", "SG", "TH", "TN",
  "TR", "TW", "UA", "US", "VN", "ZA",
]);

let cachedRegionDisplayNames: Intl.DisplayNames | null | undefined;

function getRegionDisplayNames(): Intl.DisplayNames | null {
  if (cachedRegionDisplayNames !== undefined) return cachedRegionDisplayNames;
  try {
    cachedRegionDisplayNames = new Intl.DisplayNames(["en"], { type: "region" });
  } catch {
    cachedRegionDisplayNames = null;
  }
  return cachedRegionDisplayNames;
}

/**
 * Validates ISO-3166-1 alpha-2 country/region codes, rejecting private/unknown codes like XX or ZZ.
 */
export function isValidIsoCountryCode(raw: string): boolean {
  const code = raw.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return false;
  // Exclude ISO-3166 user-assigned / unknown ranges
  if (
    code === "AA" ||
    code === "ZZ" ||
    code === "EU" ||
    code === "EZ" ||
    code === "UN" ||
    (code >= "QM" && code <= "QZ") ||
    (code >= "XA" && code <= "XZ")
  ) {
    return false;
  }
  if (COMMON_ISO_ALPHA2.has(code)) return true;
  const dn = getRegionDisplayNames();
  if (!dn) return false;
  try {
    const label = dn.of(code);
    return Boolean(label && label !== code && label !== "Unknown Region");
  } catch {
    return false;
  }
}

const STRICT_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

export function isStrictIsoTime(value: string): boolean {
  return STRICT_TIME_RE.test(value.trim());
}

export interface NormalizedDateRange {
  readonly start: string;
  readonly end: string;
}

export interface NormalizedPersonName {
  readonly fullName: string;
  readonly familyName?: string;
  readonly givenName?: string;
  readonly middleName?: string;
  readonly order: "western" | "eastern" | "japanese";
}

const PERSON_NAME_SAFE_RE = /^[\p{L}\p{M}][\p{L}\p{M}\s'.·・\-‐‑]{0,118}[\p{L}\p{M}.]$/u;
const SINGLE_LETTER_NAME_RE = /^[\p{L}\p{M}]$/u;

function isValidNameToken(value: string): boolean {
  const trimmed = value.normalize("NFC").replace(/\s+/g, " ").trim();
  if (trimmed.length === 0 || trimmed.length > 120) return false;
  if (/\d/.test(trimmed)) return false;
  if (/[\p{Cc}\p{Cs}]/u.test(trimmed)) return false;
  return SINGLE_LETTER_NAME_RE.test(trimmed) || PERSON_NAME_SAFE_RE.test(trimmed);
}

export function normalizePersonName(
  raw: unknown,
  defaultOrder: "western" | "eastern" | "japanese" = "western",
): NormalizedPersonName | null {
  if (typeof raw === "string") {
    const cleaned = raw.normalize("NFC").replace(/\s+/g, " ").trim();
    if (!isValidNameToken(cleaned)) return null;
    return { fullName: cleaned, order: defaultOrder };
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const order =
      obj.order === "eastern" || obj.order === "japanese" || obj.order === "western"
        ? obj.order
        : defaultOrder;
    const family =
      typeof obj.familyName === "string"
        ? obj.familyName.normalize("NFC").replace(/\s+/g, " ").trim()
        : undefined;
    const given =
      typeof obj.givenName === "string"
        ? obj.givenName.normalize("NFC").replace(/\s+/g, " ").trim()
        : undefined;
    const middle =
      typeof obj.middleName === "string"
        ? obj.middleName.normalize("NFC").replace(/\s+/g, " ").trim()
        : undefined;
    const explicitFull =
      typeof obj.fullName === "string"
        ? obj.fullName.normalize("NFC").replace(/\s+/g, " ").trim()
        : undefined;

    if (family && !isValidNameToken(family)) return null;
    if (given && !isValidNameToken(given)) return null;
    if (middle && !isValidNameToken(middle)) return null;
    if (explicitFull && !isValidNameToken(explicitFull)) return null;

    let fullName = explicitFull ?? "";
    if (!fullName) {
      if (!family && !given) return null;
      if (order === "eastern") {
        fullName = `${family ?? ""}${given ?? ""}`;
      } else if (order === "japanese") {
        fullName = [family, given].filter(Boolean).join(" ");
      } else {
        fullName = [given, middle, family].filter(Boolean).join(" ");
      }
    }
    if (!isValidNameToken(fullName)) return null;
    return {
      fullName,
      ...(family ? { familyName: family } : {}),
      ...(given ? { givenName: given } : {}),
      ...(middle ? { middleName: middle } : {}),
      order,
    };
  }
  return null;
}

export interface NormalizedAddress {
  readonly country: string;
  readonly line1: string;
  readonly line2?: string;
  readonly city: string;
  readonly stateOrProvince?: string;
  readonly district?: string;
  readonly postalCode?: string;
}

const POSTAL_PATTERNS: Readonly<Record<string, RegExp>> = {
  US: /^\d{5}(?:-\d{4})?$/,
  CN: /^\d{6}$/,
  JP: /^\d{3}-\d{4}$/,
  ES: /^\d{5}$/,
  CA: /^[A-Z]\d[A-Z]\s?\d[A-Z]\d$/i,
  GB: /^[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}$/i,
  DE: /^\d{5}$/,
  FR: /^\d{5}$/,
  AU: /^\d{4}$/,
  SG: /^\d{6}$/,
};

export function normalizeAddress(raw: unknown): NormalizedAddress | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const country = typeof obj.country === "string" ? obj.country.trim().toUpperCase() : "";
  const line1 = typeof obj.line1 === "string" ? obj.line1.normalize("NFC").trim() : "";
  const city = typeof obj.city === "string" ? obj.city.normalize("NFC").trim() : "";
  if (!isValidIsoCountryCode(country) || line1.length === 0 || city.length === 0) {
    return null;
  }
  const line2 =
    typeof obj.line2 === "string" && obj.line2.trim().length > 0
      ? obj.line2.normalize("NFC").trim()
      : undefined;
  const stateOrProvince =
    typeof obj.stateOrProvince === "string" && obj.stateOrProvince.trim().length > 0
      ? obj.stateOrProvince.normalize("NFC").trim()
      : undefined;
  const district =
    typeof obj.district === "string" && obj.district.trim().length > 0
      ? obj.district.normalize("NFC").trim()
      : undefined;
  const postalCode =
    typeof obj.postalCode === "string" && obj.postalCode.trim().length > 0
      ? obj.postalCode.normalize("NFKC").trim().toUpperCase()
      : undefined;

  if (postalCode) {
    const pattern = POSTAL_PATTERNS[country];
    if (pattern && !pattern.test(postalCode)) {
      return null;
    }
  }

  return {
    country,
    line1,
    ...(line2 ? { line2 } : {}),
    city,
    ...(stateOrProvince ? { stateOrProvince } : {}),
    ...(district ? { district } : {}),
    ...(postalCode ? { postalCode } : {}),
  };
}

/**
 * Normalizes international phone numbers to E.164 (`+<digits>`).
 * Requires leading `+` with valid non-zero country code and 7-15 total digits.
 */
export function normalizeE164Phone(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.normalize("NFKC").trim();
  if (!/^\+[1-9][0-9\s\-().]{6,24}$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  if (digits.startsWith("0")) return null;
  return `+${digits}`;
}

export const IDENTITY_DOCUMENT_TYPES = [
  "passport",
  "national_id",
  "driver_license",
  "residence_permit",
  "tax_id",
  "other",
] as const;
export type IdentityDocumentType = (typeof IDENTITY_DOCUMENT_TYPES)[number];

export interface NormalizedIdentityDocument {
  readonly documentType: IdentityDocumentType;
  readonly documentNumber: string;
  readonly issuingCountry?: string;
  readonly expiresAt?: string;
}

export function normalizeIdentityDocument(raw: unknown): NormalizedIdentityDocument | null {
  if (typeof raw === "string") {
    const cleaned = normalizeDocNo(raw);
    if (!isValidIdNumber(cleaned)) return null;
    return { documentType: "other", documentNumber: cleaned };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const docType = obj.documentType;
  if (
    typeof docType !== "string" ||
    !(IDENTITY_DOCUMENT_TYPES as readonly string[]).includes(docType)
  ) {
    return null;
  }
  const rawNumber = typeof obj.documentNumber === "string" ? obj.documentNumber : "";
  const cleanedNum = normalizeDocNo(rawNumber);
  if (cleanedNum.length === 0) return null;

  const issuingCountry =
    typeof obj.issuingCountry === "string" && obj.issuingCountry.trim().length > 0
      ? obj.issuingCountry.trim().toUpperCase()
      : undefined;
  if (issuingCountry && !isValidIsoCountryCode(issuingCountry)) return null;

  const expiresAt =
    typeof obj.expiresAt === "string" && obj.expiresAt.trim().length > 0
      ? obj.expiresAt.trim()
      : undefined;
  if (expiresAt && !isStrictIsoDate(expiresAt)) return null;

  if (docType === "national_id" && issuingCountry === "CN") {
    if (!/^\d{17}[\dX]$/.test(cleanedNum) || !isValidIdNumber(cleanedNum)) return null;
  } else if (!/^[A-Z0-9-]{5,24}$/.test(cleanedNum) || !/\d/.test(cleanedNum)) {
    return null;
  }

  return {
    documentType: docType as IdentityDocumentType,
    documentNumber: cleanedNum,
    ...(issuingCountry ? { issuingCountry } : {}),
    ...(expiresAt ? { expiresAt } : {}),
  };
}

export interface FileFieldValue {
  readonly fileId?: string;
  readonly attachmentId?: string;
  readonly fileName: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly scanStatus?: "CLEAN" | "PENDING" | "REJECTED" | "UNAVAILABLE";
  readonly sha256?: string;
  readonly documentNumber?: string | null;
  readonly evidenceType?: string;
  readonly allPartiesSigned?: boolean | null;
  readonly widthPx?: number;
  readonly heightPx?: number;
}

export interface FieldValidationContext {
  readonly locale: DomainLocale;
  readonly sectionId?: string;
  readonly resolveFile?: (fieldPath: string, fileId: string) => FileFieldValue | undefined;
  readonly strictReadonlyValues?: Readonly<Record<string, unknown>>;
  readonly resolveDynamicBranch?: (field: FormFieldSpec, fieldPath: string) => DynamicFieldBranch | undefined;
}

// ---------------------------------------------------------------------------
// 4. Null / Empty Semantics per Field Type
// ---------------------------------------------------------------------------

export function isFieldValueEmpty(field: Pick<FormFieldSpec, "type">, value: unknown): boolean {
  if (value === undefined || value === null) return true;
  switch (field.type) {
    case "boolean":
      return false;
    case "declaration":
      if (typeof value === "boolean") return !value;
      if (typeof value === "object" && !Array.isArray(value)) {
        return (value as Record<string, unknown>).accepted !== true;
      }
      return true;
    case "integer":
    case "decimal":
    case "number":
    case "percentage":
      if (typeof value === "string") return value.trim().length === 0;
      return false;
    case "money":
      if (typeof value === "string") return value.trim().length === 0;
      if (typeof value === "object" && !Array.isArray(value)) {
        const obj = value as Record<string, unknown>;
        return obj.amount === undefined && obj.minorUnits === undefined;
      }
      return false;
    case "multiselect":
    case "group":
      return Array.isArray(value) ? value.length === 0 : false;
    case "composite":
    case "step":
      return typeof value === "object" && !Array.isArray(value)
        ? Object.keys(value as Record<string, unknown>).length === 0
        : false;
    case "dateRange":
      if (typeof value === "object" && !Array.isArray(value)) {
        const dr = value as Record<string, unknown>;
        return (
          (dr.start === undefined || dr.start === null || dr.start === "") &&
          (dr.end === undefined || dr.end === null || dr.end === "")
        );
      }
      return false;
    default:
      if (typeof value === "string") return value.trim().length === 0;
      return false;
  }
}

// ---------------------------------------------------------------------------
// 5. Validation & Canonical Normalization across All 31 Field Types
// ---------------------------------------------------------------------------

function makeIssue(
  locale: DomainLocale,
  params: {
    errorCode: string;
    fieldPath: string;
    sectionId?: string;
    severity?: UnifiedValidationIssue["severity"];
    messageKey: string;
    messageParams?: Record<string, string | number | boolean>;
    blocking?: boolean;
  },
): UnifiedValidationIssue {
  const severity = params.severity ?? "ERROR";
  const blocking =
    params.blocking ??
    (severity === "ERROR" || severity === "NEEDS_ATTACHMENT" || severity === "NEEDS_CONFIRMATION");
  return localizeValidationIssue(
    {
      errorCode: params.errorCode,
      fieldPath: params.fieldPath,
      ...(params.sectionId ? { sectionId: params.sectionId } : {}),
      severity,
      messageKey: params.messageKey,
      messageParams: params.messageParams,
      reason: "",
      suggestedAction: "",
      blocking,
    },
    locale,
  );
}

export interface FieldEvaluationResult {
  readonly normalized: unknown;
  readonly issues: readonly UnifiedValidationIssue[];
}

function hasControlChars(value: string, allowNewlines: boolean): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x09) continue; // tab
    if (allowNewlines && (code === 0x0a || code === 0x0d)) continue;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function getFieldLabel(field: FormFieldSpec, locale: DomainLocale): string {
  const resolved = resolveLocalizedText(field.label, locale, DOMAIN_DEFAULT_LOCALE).text;
  return resolved || field.key;
}

function activeOptionValues(field: FormFieldSpec): Set<string> | null {
  if (!field.options || field.options.length === 0) return null;
  return new Set(field.options.filter((o) => !o.disabled).map((o) => o.value));
}

function validateFileLike(
  field: FormFieldSpec,
  raw: unknown,
  fieldPath: string,
  ctx: FieldValidationContext,
  isImage: boolean,
): FieldEvaluationResult {
  const label = getFieldLabel(field, ctx.locale);
  let descriptor: FileFieldValue | undefined;

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (ctx.resolveFile) {
      descriptor = ctx.resolveFile(fieldPath, trimmed);
      if (!descriptor) {
        return {
          normalized: raw,
          issues: [
            makeIssue(ctx.locale, {
              errorCode: "INVALID_ATTACHMENT",
              fieldPath,
              sectionId: field.sectionId ?? ctx.sectionId,
              severity: "NEEDS_ATTACHMENT",
              messageKey: "validation.invalid_file",
              messageParams: { field: label },
            }),
          ],
        };
      }
    } else {
      return { normalized: trimmed, issues: [] };
    }
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (
      typeof obj.fileName !== "string" ||
      typeof obj.mediaType !== "string" ||
      typeof obj.sizeBytes !== "number" ||
      !Number.isFinite(obj.sizeBytes) ||
      obj.sizeBytes < 0
    ) {
      return {
        normalized: raw,
        issues: [
          makeIssue(ctx.locale, {
            errorCode: "INVALID_ATTACHMENT",
            fieldPath,
            sectionId: field.sectionId ?? ctx.sectionId,
            severity: "NEEDS_ATTACHMENT",
            messageKey: "validation.invalid_file",
            messageParams: { field: label },
          }),
        ],
      };
    }
    descriptor = obj as unknown as FileFieldValue;
  } else {
    return {
      normalized: raw,
      issues: [
        makeIssue(ctx.locale, {
          errorCode: "INVALID_ATTACHMENT",
          fieldPath,
          sectionId: field.sectionId ?? ctx.sectionId,
          severity: "NEEDS_ATTACHMENT",
          messageKey: "validation.invalid_file",
          messageParams: { field: label },
        }),
      ],
    };
  }

  const issues: UnifiedValidationIssue[] = [];
  const fileName = descriptor.fileName.trim();
  if (
    fileName.length === 0 ||
    fileName.includes("..") ||
    fileName.includes("/") ||
    fileName.includes("\\")
  ) {
    issues.push(
      makeIssue(ctx.locale, {
        errorCode: "INVALID_FILENAME",
        fieldPath,
        sectionId: field.sectionId ?? ctx.sectionId,
        severity: "NEEDS_ATTACHMENT",
        messageKey: "validation.invalid_file",
        messageParams: { field: label },
      }),
    );
  }

  if (descriptor.scanStatus === "REJECTED") {
    issues.push(
      makeIssue(ctx.locale, {
        errorCode: "UNSAFE_ATTACHMENT",
        fieldPath,
        sectionId: field.sectionId ?? ctx.sectionId,
        severity: "ERROR",
        messageKey: "validation.invalid_file",
        messageParams: { field: label },
      }),
    );
  } else if (descriptor.scanStatus === "PENDING" || descriptor.scanStatus === "UNAVAILABLE") {
    issues.push(
      makeIssue(ctx.locale, {
        errorCode: "ATTACHMENT_SCAN_PENDING",
        fieldPath,
        sectionId: field.sectionId ?? ctx.sectionId,
        severity: "NEEDS_ATTACHMENT",
        messageKey: "validation.invalid_file",
        messageParams: { field: label },
      }),
    );
  }

  const allowedMedia =
    field.acceptedMediaTypes ??
    (isImage ? ["image/jpeg", "image/png", "image/webp"] : undefined);
  if (isImage && !descriptor.mediaType.startsWith("image/")) {
    issues.push(
      makeIssue(ctx.locale, {
        errorCode: "UNSUPPORTED_MEDIA_TYPE",
        fieldPath,
        sectionId: field.sectionId ?? ctx.sectionId,
        severity: "NEEDS_ATTACHMENT",
        messageKey: "validation.invalid_file",
        messageParams: { field: label },
      }),
    );
  } else if (allowedMedia && allowedMedia.length > 0 && !allowedMedia.includes(descriptor.mediaType)) {
    issues.push(
      makeIssue(ctx.locale, {
        errorCode: "UNSUPPORTED_MEDIA_TYPE",
        fieldPath,
        sectionId: field.sectionId ?? ctx.sectionId,
        severity: "NEEDS_ATTACHMENT",
        messageKey: "validation.invalid_file",
        messageParams: { field: label },
      }),
    );
  }

  const maxBytes = field.maxBytes ?? 10_485_760;
  if (descriptor.sizeBytes > maxBytes) {
    issues.push(
      makeIssue(ctx.locale, {
        errorCode: "PAYLOAD_TOO_LARGE",
        fieldPath,
        sectionId: field.sectionId ?? ctx.sectionId,
        severity: "NEEDS_ATTACHMENT",
        messageKey: "validation.invalid_file",
        messageParams: { field: label },
      }),
    );
  }

  return {
    normalized: {
      ...descriptor,
      fileName,
      mediaType: descriptor.mediaType.toLowerCase(),
    },
    issues,
  };
}

/**
 * Validates and normalizes a single field value according to its ExtendedFieldType.
 * Does NOT check `required` on empty values (handled at form-evaluation level alongside `requiredIf`),
 * EXCEPT `declaration` where an explicit `false` on a required declaration is flagged.
 */
export function evaluateFieldValue(
  field: FormFieldSpec,
  rawValue: unknown,
  fieldPath: string,
  ctx: FieldValidationContext,
): FieldEvaluationResult {
  const locale = ctx.locale;
  const sectionId = field.sectionId ?? ctx.sectionId;
  const label = getFieldLabel(field, locale);

  // Dynamic field resolves effective sub-type / options declaratively before validating
  if (field.type === "dynamic") {
    const branch = ctx.resolveDynamicBranch?.(field, fieldPath);
    const resolvedField: FormFieldSpec = {
      ...field,
      type: branch?.resolvedType ?? "text",
      options: branch?.options ?? field.options,
      currencyCode: branch?.currencyCode ?? field.currencyCode,
      pattern: branch?.pattern ?? field.pattern,
      required: branch?.required ?? field.required,
    };
    return evaluateFieldValue(resolvedField, rawValue, fieldPath, ctx);
  }

  // Readonly field enforces immutability against bound default/initial value
  if (field.type === "readonly") {
    const bound = ctx.strictReadonlyValues?.[fieldPath] ?? field.defaultValue;
    if (bound !== undefined && rawValue !== undefined && rawValue !== bound) {
      return {
        normalized: bound,
        issues: [
          makeIssue(locale, {
            errorCode: "READONLY_FIELD_MODIFIED",
            fieldPath,
            sectionId,
            messageKey: "validation.readonly_modified",
            messageParams: { field: label },
          }),
        ],
      };
    }
    return { normalized: bound ?? rawValue ?? null, issues: [] };
  }

  if (field.type === "calculated") {
    return { normalized: rawValue ?? null, issues: [] };
  }

  if (rawValue === undefined || rawValue === null) {
    return { normalized: null, issues: [] };
  }

  const issues: UnifiedValidationIssue[] = [];

  switch (field.type) {
    case "text": {
      if (typeof rawValue !== "string") {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_TEXT",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_text",
              messageParams: { field: label },
            }),
          ],
        };
      }
      if (hasControlChars(rawValue, false)) {
        issues.push(
          makeIssue(locale, {
            errorCode: "INVALID_TEXT",
            fieldPath,
            sectionId,
            messageKey: "validation.invalid_text",
            messageParams: { field: label },
          }),
        );
      }
      const norm = rawValue.normalize("NFC").trim();
      const charLen = [...norm].length;
      if (field.minLength !== undefined && charLen < field.minLength) {
        issues.push(
          makeIssue(locale, {
            errorCode: "MIN_LENGTH",
            fieldPath,
            sectionId,
            messageKey: "validation.range_or_length",
            messageParams: { field: label, minLength: field.minLength },
          }),
        );
      }
      if (field.maxLength !== undefined && charLen > field.maxLength) {
        issues.push(
          makeIssue(locale, {
            errorCode: "MAX_LENGTH",
            fieldPath,
            sectionId,
            messageKey: "validation.range_or_length",
            messageParams: { field: label, maxLength: field.maxLength },
          }),
        );
      }
      if (field.pattern && !testSafeDeclarativePattern(field.pattern, norm)) {
        issues.push(
          makeIssue(locale, {
            errorCode: "PATTERN_MISMATCH",
            fieldPath,
            sectionId,
            messageKey: "validation.pattern_mismatch",
            messageParams: { field: label },
          }),
        );
      }
      return { normalized: norm, issues };
    }

    case "textarea": {
      if (typeof rawValue !== "string") {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_TEXTAREA",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_text",
              messageParams: { field: label },
            }),
          ],
        };
      }
      const norm = rawValue.normalize("NFC").replace(/\r\n?/g, "\n").trim();
      if (hasControlChars(norm, true)) {
        issues.push(
          makeIssue(locale, {
            errorCode: "INVALID_TEXTAREA",
            fieldPath,
            sectionId,
            messageKey: "validation.invalid_text",
            messageParams: { field: label },
          }),
        );
      }
      const charLen = [...norm].length;
      if (field.minLength !== undefined && charLen < field.minLength) {
        issues.push(
          makeIssue(locale, {
            errorCode: "MIN_LENGTH",
            fieldPath,
            sectionId,
            messageKey: "validation.range_or_length",
            messageParams: { field: label, minLength: field.minLength },
          }),
        );
      }
      if (field.maxLength !== undefined && charLen > field.maxLength) {
        issues.push(
          makeIssue(locale, {
            errorCode: "MAX_LENGTH",
            fieldPath,
            sectionId,
            messageKey: "validation.range_or_length",
            messageParams: { field: label, maxLength: field.maxLength },
          }),
        );
      }
      if (field.pattern && !testSafeDeclarativePattern(field.pattern, norm)) {
        issues.push(
          makeIssue(locale, {
            errorCode: "PATTERN_MISMATCH",
            fieldPath,
            sectionId,
            messageKey: "validation.pattern_mismatch",
            messageParams: { field: label },
          }),
        );
      }
      return { normalized: norm, issues };
    }

    case "integer": {
      let parsed: number | null = null;
      if (typeof rawValue === "number") {
        parsed = Number.isSafeInteger(rawValue) ? rawValue : null;
      } else if (typeof rawValue === "string") {
        const s = rawValue.normalize("NFKC").trim();
        if (/^[+-]?\d+$/.test(s)) {
          const n = Number(s);
          parsed = Number.isSafeInteger(n) ? n : null;
        }
      }
      if (parsed === null) {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_INTEGER",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_integer",
              messageParams: { field: label },
            }),
          ],
        };
      }
      if (field.min !== undefined && parsed < field.min) {
        issues.push(
          makeIssue(locale, {
            errorCode: "MIN_VALUE",
            fieldPath,
            sectionId,
            messageKey: "validation.range_or_length",
            messageParams: { field: label, min: field.min },
          }),
        );
      }
      if (field.max !== undefined && parsed > field.max) {
        issues.push(
          makeIssue(locale, {
            errorCode: "MAX_VALUE",
            fieldPath,
            sectionId,
            messageKey: "validation.range_or_length",
            messageParams: { field: label, max: field.max },
          }),
        );
      }
      return { normalized: parsed, issues };
    }

    case "decimal":
    case "number": {
      const precision = field.precision ?? 12;
      const scaled = parseDecimalToScaledBigInt(rawValue, precision);
      if (scaled === null) {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_DECIMAL",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_decimal",
              messageParams: { field: label },
            }),
          ],
        };
      }
      const numVal = Number(formatScaledBigInt(scaled, precision));
      if (!Number.isFinite(numVal)) {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_DECIMAL",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_decimal",
              messageParams: { field: label },
            }),
          ],
        };
      }
      if (field.min !== undefined && numVal < field.min) {
        issues.push(
          makeIssue(locale, {
            errorCode: "MIN_VALUE",
            fieldPath,
            sectionId,
            messageKey: "validation.range_or_length",
            messageParams: { field: label, min: field.min },
          }),
        );
      }
      if (field.max !== undefined && numVal > field.max) {
        issues.push(
          makeIssue(locale, {
            errorCode: "MAX_VALUE",
            fieldPath,
            sectionId,
            messageKey: "validation.range_or_length",
            messageParams: { field: label, max: field.max },
          }),
        );
      }
      return { normalized: numVal, issues };
    }

    case "money": {
      const parsed = parseMoneyValue(rawValue, field.currencyCode, field.precision);
      if (!parsed) {
        const currencyHint =
          (typeof rawValue === "object" &&
            rawValue !== null &&
            typeof (rawValue as Record<string, unknown>).currency === "string" &&
            String((rawValue as Record<string, unknown>).currency).toUpperCase()) ||
          field.currencyCode ||
          "USD";
        const scaleHint = field.precision ?? getCurrencyScale(currencyHint) ?? 2;
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_MONEY",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_money",
              messageParams: { field: label, currency: currencyHint, scale: scaleHint },
            }),
          ],
        };
      }
      const numericAmount = Number(parsed.amount);
      if (field.min !== undefined && numericAmount < field.min) {
        issues.push(
          makeIssue(locale, {
            errorCode: "MIN_VALUE",
            fieldPath,
            sectionId,
            messageKey: "validation.range_or_length",
            messageParams: { field: label, min: field.min },
          }),
        );
      }
      if (field.max !== undefined && numericAmount > field.max) {
        issues.push(
          makeIssue(locale, {
            errorCode: "MAX_VALUE",
            fieldPath,
            sectionId,
            messageKey: "validation.range_or_length",
            messageParams: { field: label, max: field.max },
          }),
        );
      }
      return { normalized: parsed, issues };
    }

    case "percentage": {
      const stripped =
        typeof rawValue === "string" ? rawValue.normalize("NFKC").trim().replace(/%$/, "").trim() : rawValue;
      const precision = field.precision ?? 4;
      const scaled = parseDecimalToScaledBigInt(stripped, precision);
      if (scaled === null) {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_PERCENTAGE",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_percentage",
              messageParams: { field: label },
            }),
          ],
        };
      }
      const pct = Number(formatScaledBigInt(scaled, precision));
      const minPct = field.min ?? 0;
      const maxPct = field.max ?? 100;
      if (pct < minPct || pct > maxPct) {
        issues.push(
          makeIssue(locale, {
            errorCode: "INVALID_PERCENTAGE",
            fieldPath,
            sectionId,
            messageKey: "validation.range_or_length",
            messageParams: { field: label, min: minPct, max: maxPct },
          }),
        );
      }
      return { normalized: pct, issues };
    }

    case "date": {
      if (typeof rawValue !== "string") {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_DATE",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_date",
              messageParams: { field: label },
            }),
          ],
        };
      }
      const norm = rawValue.trim();
      if (!isStrictIsoDate(norm)) {
        issues.push(
          makeIssue(locale, {
            errorCode: "INVALID_DATE",
            fieldPath,
            sectionId,
            messageKey: "validation.invalid_date",
            messageParams: { field: label },
          }),
        );
      }
      return { normalized: norm, issues };
    }

    case "time": {
      if (typeof rawValue !== "string" || !isStrictIsoTime(rawValue)) {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_TIME",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_time",
              messageParams: { field: label },
            }),
          ],
        };
      }
      return { normalized: rawValue.trim(), issues: [] };
    }

    case "dateRange": {
      if (!rawValue || typeof rawValue !== "object" || Array.isArray(rawValue)) {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_DATE_RANGE",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_date",
              messageParams: { field: label },
            }),
          ],
        };
      }
      const obj = rawValue as Record<string, unknown>;
      const start = typeof obj.start === "string" ? obj.start.trim() : "";
      const end = typeof obj.end === "string" ? obj.end.trim() : "";
      if (!isStrictIsoDate(start)) {
        issues.push(
          makeIssue(locale, {
            errorCode: "INVALID_DATE",
            fieldPath: `${fieldPath}.start`,
            sectionId,
            messageKey: "validation.invalid_date",
            messageParams: { field: `${label} (start)` },
          }),
        );
      }
      if (!isStrictIsoDate(end)) {
        issues.push(
          makeIssue(locale, {
            errorCode: "INVALID_DATE",
            fieldPath: `${fieldPath}.end`,
            sectionId,
            messageKey: "validation.invalid_date",
            messageParams: { field: `${label} (end)` },
          }),
        );
      }
      if (issues.length === 0 && start > end) {
        issues.push(
          makeIssue(locale, {
            errorCode: "DATE_RANGE_INVERTED",
            fieldPath,
            sectionId,
            messageKey: "validation.date_range_inverted",
            messageParams: { field: label },
          }),
        );
      }
      return { normalized: { start, end } satisfies NormalizedDateRange, issues };
    }

    case "boolean": {
      if (typeof rawValue === "boolean") {
        return { normalized: rawValue, issues: [] };
      }
      if (rawValue === "true" || rawValue === "false") {
        return { normalized: rawValue === "true", issues: [] };
      }
      return {
        normalized: rawValue,
        issues: [
          makeIssue(locale, {
            errorCode: "INVALID_BOOLEAN",
            fieldPath,
            sectionId,
            messageKey: "validation.invalid_boolean",
            messageParams: { field: label },
          }),
        ],
      };
    }

    case "radio":
    case "select": {
      if (typeof rawValue !== "string") {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_OPTION",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_option",
              messageParams: { field: label },
            }),
          ],
        };
      }
      const norm = rawValue.trim();
      const allowed = activeOptionValues(field);
      if (allowed && !allowed.has(norm)) {
        issues.push(
          makeIssue(locale, {
            errorCode: "INVALID_OPTION",
            fieldPath,
            sectionId,
            messageKey: "validation.invalid_option",
            messageParams: { field: label },
          }),
        );
      }
      return { normalized: norm, issues };
    }

    case "multiselect": {
      if (!Array.isArray(rawValue)) {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_OPTION",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_option",
              messageParams: { field: label },
            }),
          ],
        };
      }
      const allowed = activeOptionValues(field);
      const dedup: string[] = [];
      const seen = new Set<string>();
      for (const item of rawValue) {
        if (typeof item !== "string") {
          issues.push(
            makeIssue(locale, {
              errorCode: "INVALID_OPTION",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_option",
              messageParams: { field: label },
            }),
          );
          continue;
        }
        const trimmed = item.trim();
        if (allowed && !allowed.has(trimmed)) {
          issues.push(
            makeIssue(locale, {
              errorCode: "INVALID_OPTION",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_option",
              messageParams: { field: label },
            }),
          );
          continue;
        }
        if (!seen.has(trimmed)) {
          seen.add(trimmed);
          dedup.push(trimmed);
        }
      }
      if (field.minItems !== undefined && dedup.length < field.minItems) {
        issues.push(
          makeIssue(locale, {
            errorCode: "TOO_FEW_ITEMS",
            fieldPath,
            sectionId,
            messageKey: "validation.group_bounds",
            messageParams: { field: label, minItems: field.minItems },
          }),
        );
      }
      if (field.maxItems !== undefined && dedup.length > field.maxItems) {
        issues.push(
          makeIssue(locale, {
            errorCode: "TOO_MANY_ITEMS",
            fieldPath,
            sectionId,
            messageKey: "validation.group_bounds",
            messageParams: { field: label, maxItems: field.maxItems },
          }),
        );
      }
      return { normalized: dedup, issues };
    }

    case "country": {
      if (typeof rawValue !== "string" || !isValidIsoCountryCode(rawValue)) {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_COUNTRY",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_country",
              messageParams: { field: label },
            }),
          ],
        };
      }
      return { normalized: rawValue.trim().toUpperCase(), issues: [] };
    }

    case "personName": {
      const normalized = normalizePersonName(rawValue, field.nameOrder ?? "western");
      if (!normalized) {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_PERSON_NAME",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_person_name",
              messageParams: { field: label },
            }),
          ],
        };
      }
      return { normalized, issues: [] };
    }

    case "address": {
      const normalized = normalizeAddress(rawValue);
      if (!normalized) {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_ADDRESS",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_address",
              messageParams: { field: label },
            }),
          ],
        };
      }
      return { normalized, issues: [] };
    }

    case "email": {
      if (typeof rawValue !== "string") {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_EMAIL",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_email",
              messageParams: { field: label },
            }),
          ],
        };
      }
      const trimmed = rawValue.trim();
      if (!isValidEmail(trimmed)) {
        return {
          normalized: trimmed,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_EMAIL",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_email",
              messageParams: { field: label },
            }),
          ],
        };
      }
      const atIdx = trimmed.lastIndexOf("@");
      const normalized = `${trimmed.slice(0, atIdx)}@${trimmed.slice(atIdx + 1).toLowerCase()}`;
      return { normalized, issues: [] };
    }

    case "phone": {
      const normalized = normalizeE164Phone(rawValue);
      if (!normalized) {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_PHONE",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_phone",
              messageParams: { field: label },
            }),
          ],
        };
      }
      return { normalized, issues: [] };
    }

    case "identifier": {
      if (typeof rawValue !== "string") {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_IDENTIFIER",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_identifier",
              messageParams: { field: label },
            }),
          ],
        };
      }
      const normalized = normalizeDocNo(rawValue);
      if (!/^[A-Z0-9][A-Z0-9._/-]{1,63}$/.test(normalized)) {
        issues.push(
          makeIssue(locale, {
            errorCode: "INVALID_IDENTIFIER",
            fieldPath,
            sectionId,
            messageKey: "validation.invalid_identifier",
            messageParams: { field: label },
          }),
        );
      } else if (field.pattern && !testSafeDeclarativePattern(field.pattern, normalized)) {
        issues.push(
          makeIssue(locale, {
            errorCode: "PATTERN_MISMATCH",
            fieldPath,
            sectionId,
            messageKey: "validation.pattern_mismatch",
            messageParams: { field: label },
          }),
        );
      }
      return { normalized, issues };
    }

    case "identityDocument": {
      const normalized = normalizeIdentityDocument(rawValue);
      if (!normalized) {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_IDENTITY_DOCUMENT",
              fieldPath,
              sectionId,
              messageKey: "validation.invalid_identity_document",
              messageParams: { field: label },
            }),
          ],
        };
      }
      return { normalized, issues: [] };
    }

    case "file":
    case "attachment":
      return validateFileLike(field, rawValue, fieldPath, ctx, false);

    case "image":
      return validateFileLike(field, rawValue, fieldPath, ctx, true);

    case "declaration": {
      if (rawValue === true) {
        return { normalized: { accepted: true }, issues: [] };
      }
      if (rawValue === false) {
        return {
          normalized: { accepted: false },
          issues: field.required
            ? [
                makeIssue(locale, {
                  errorCode: "DECLARATION_REQUIRED",
                  fieldPath,
                  sectionId,
                  severity: "NEEDS_CONFIRMATION",
                  messageKey: "validation.declaration_required",
                  messageParams: { field: label },
                }),
              ]
            : [],
        };
      }
      if (typeof rawValue === "object" && !Array.isArray(rawValue)) {
        const obj = rawValue as Record<string, unknown>;
        if (typeof obj.accepted === "boolean") {
          return {
            normalized: {
              accepted: obj.accepted,
              ...(typeof obj.acknowledgedAt === "string"
                ? { acknowledgedAt: obj.acknowledgedAt }
                : {}),
              ...(typeof obj.statementVersion === "string"
                ? { statementVersion: obj.statementVersion }
                : {}),
            },
            issues:
              field.required && !obj.accepted
                ? [
                    makeIssue(locale, {
                      errorCode: "DECLARATION_REQUIRED",
                      fieldPath,
                      sectionId,
                      severity: "NEEDS_CONFIRMATION",
                      messageKey: "validation.declaration_required",
                      messageParams: { field: label },
                    }),
                  ]
                : [],
          };
        }
      }
      return {
        normalized: rawValue,
        issues: [
          makeIssue(locale, {
            errorCode: "DECLARATION_REQUIRED",
            fieldPath,
            sectionId,
            severity: "NEEDS_CONFIRMATION",
            messageKey: "validation.declaration_required",
            messageParams: { field: label },
          }),
        ],
      };
    }

    case "composite":
    case "step": {
      if (typeof rawValue !== "object" || Array.isArray(rawValue)) {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_COMPOSITE",
              fieldPath,
              sectionId,
              messageKey: "validation.rule_failed",
              messageParams: { field: label, code: "INVALID_COMPOSITE" },
            }),
          ],
        };
      }
      const inputObj = rawValue as Record<string, unknown>;
      const normalizedObj: Record<string, unknown> = {};
      for (const child of field.children ?? []) {
        const childPath = `${fieldPath}.${child.key}`;
        const childVal = inputObj[child.key];
        if (isFieldValueEmpty(child, childVal)) {
          if (child.required) {
            issues.push(
              makeIssue(locale, {
                errorCode: child.type === "declaration" ? "DECLARATION_REQUIRED" : "MISSING",
                fieldPath: childPath,
                sectionId: child.sectionId ?? sectionId,
                severity:
                  child.type === "file" || child.type === "image" || child.type === "attachment"
                    ? "NEEDS_ATTACHMENT"
                    : child.type === "declaration"
                      ? "NEEDS_CONFIRMATION"
                      : "ERROR",
                messageKey:
                  child.type === "file" || child.type === "image" || child.type === "attachment"
                    ? "validation.attachment_required"
                    : child.type === "declaration"
                      ? "validation.declaration_required"
                      : "validation.required",
                messageParams: { field: getFieldLabel(child, locale) },
              }),
            );
          }
          continue;
        }
        const childRes = evaluateFieldValue(child, childVal, childPath, {
          ...ctx,
          sectionId: child.sectionId ?? sectionId,
        });
        normalizedObj[child.key] = childRes.normalized;
        issues.push(...childRes.issues);
      }
      return { normalized: normalizedObj, issues };
    }

    case "group": {
      if (!Array.isArray(rawValue)) {
        return {
          normalized: rawValue,
          issues: [
            makeIssue(locale, {
              errorCode: "INVALID_GROUP",
              fieldPath,
              sectionId,
              messageKey: "validation.group_bounds",
              messageParams: { field: label },
            }),
          ],
        };
      }
      const minItems = field.minItems ?? (field.required ? 1 : 0);
      if (rawValue.length < minItems) {
        issues.push(
          makeIssue(locale, {
            errorCode: "TOO_FEW_ITEMS",
            fieldPath,
            sectionId,
            messageKey: "validation.group_bounds",
            messageParams: { field: label, minItems },
          }),
        );
      }
      if (field.maxItems !== undefined && rawValue.length > field.maxItems) {
        issues.push(
          makeIssue(locale, {
            errorCode: "TOO_MANY_ITEMS",
            fieldPath,
            sectionId,
            messageKey: "validation.group_bounds",
            messageParams: { field: label, maxItems: field.maxItems },
          }),
        );
      }
      const normalizedArr: unknown[] = [];
      for (let i = 0; i < rawValue.length; i++) {
        const item = rawValue[i];
        const itemPath = `${fieldPath}[${i}]`;
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          issues.push(
            makeIssue(locale, {
              errorCode: "INVALID_GROUP_ITEM",
              fieldPath: itemPath,
              sectionId,
              messageKey: "validation.rule_failed",
              messageParams: { field: itemPath, code: "INVALID_GROUP_ITEM" },
            }),
          );
          normalizedArr.push(item);
          continue;
        }
        const itemRec = item as Record<string, unknown>;
        const normItem: Record<string, unknown> = {};
        for (const child of field.children ?? []) {
          const childPath = `${itemPath}.${child.key}`;
          const childVal = itemRec[child.key];
          if (isFieldValueEmpty(child, childVal)) {
            if (child.required) {
              issues.push(
                makeIssue(locale, {
                  errorCode: child.type === "declaration" ? "DECLARATION_REQUIRED" : "MISSING",
                  fieldPath: childPath,
                  sectionId: child.sectionId ?? sectionId,
                  severity:
                    child.type === "file" || child.type === "image" || child.type === "attachment"
                      ? "NEEDS_ATTACHMENT"
                      : child.type === "declaration"
                        ? "NEEDS_CONFIRMATION"
                        : "ERROR",
                  messageKey:
                    child.type === "file" || child.type === "image" || child.type === "attachment"
                      ? "validation.attachment_required"
                      : child.type === "declaration"
                        ? "validation.declaration_required"
                        : "validation.required",
                  messageParams: { field: `${getFieldLabel(child, locale)} (#${i + 1})` },
                }),
              );
            }
            continue;
          }
          const childRes = evaluateFieldValue(child, childVal, childPath, {
            ...ctx,
            sectionId: child.sectionId ?? sectionId,
          });
          normItem[child.key] = childRes.normalized;
          issues.push(...childRes.issues);
        }
        normalizedArr.push(normItem);
      }
      return { normalized: normalizedArr, issues };
    }
  }
}

export function isExtendedFieldType(value: unknown): value is ExtendedFieldType {
  return (
    typeof value === "string" &&
    [
      "text", "textarea", "number", "integer", "decimal", "money", "percentage",
      "date", "time", "dateRange", "boolean", "radio", "multiselect", "select",
      "country", "personName", "address", "email", "phone", "identifier",
      "identityDocument", "attachment", "file", "image", "declaration",
      "composite", "group", "step", "dynamic", "calculated", "readonly",
    ].includes(value)
  );
}
