/**
 * Pure Web/Worker-compatible normalization, multilingual/CJK search tokenization,
 * keyset cursor encoding, ETag matching, and safe URL validation for G03 Catalog.
 */
import { canonicalJson, sha256Hex } from "./snapshot.ts";

export type SearchTermKind =
  | "code"
  | "alias"
  | "title"
  | "keyword"
  | "country"
  | "publisher"
  | "category"
  | "cjk_bigram";

export interface ExtractedSearchTerm {
  termNorm: string;
  termKind: SearchTermKind;
  weight: number;
}

const CJK_RUN_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;
const LATIN_TOKEN_RE = /[a-z0-9]+(?:[-_/][a-z0-9]+)*/gi;
const CODE_STRIP_RE = /[\s\-_./·•—–‐‑‒―:：()（）[\]【】]+/g;

/**
 * Curated domain synonym groups (strictly normalized) so colloquial queries like
 * "美国签证" / "公司入职" / "财产申报" / "中国法院" / "企业税收申报" reliably hit
 * canonical resources without full-table LIKE scans.
 */
const RAW_SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ["美国签证", "美国非移民签证", "美签"],
  ["公司入职", "员工入职", "新员工入职", "入职登记", "入职表", "onboarding"],
  ["财产申报", "财产与利益申报", "资产申报", "利益申报"],
  ["中国法院", "人民法院", "民事起诉状", "法院起诉状"],
  ["民间借贷起诉状", "民间借贷", "借贷起诉状"],
  ["企业税收申报", "企业所得税申报", "企业税务申报", "公司报税"],
  ["个人所得税", "美国报税"],
  ["员工预扣税", "预扣税证明"],
];

/** One-way query hints: conceptual phrases can also recall canonical form codes, never vice versa. */
const PHRASE_TO_CODE_HINTS: Readonly<Record<string, readonly string[]>> = {
  美国签证: ["ds160"],
  美国非移民签证: ["ds160"],
  美签: ["ds160"],
  美国报税: ["1040"],
  员工预扣税: ["w4"],
  预扣税证明: ["w4"],
};

export function normalizeText(input: string): string {
  return input
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeCodeToken(input: string): string {
  return input
    .normalize("NFKC")
    .toLowerCase()
    .replace(CODE_STRIP_RE, "")
    .trim();
}

export function normalizeCountry(input: string): string {
  return input.normalize("NFKC").trim().toUpperCase().slice(0, 16);
}

export function normalizeCategory(input: string): string {
  return input
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_")
    .slice(0, 64);
}

const KNOWN_LANG_CANONICAL: Record<string, string> = {
  zh: "zh-CN",
  "zh-cn": "zh-CN",
  "zh-hans": "zh-CN",
  "zh-hans-cn": "zh-CN",
  "zh-tw": "zh-TW",
  "zh-hant": "zh-TW",
  en: "en",
  "en-us": "en",
  "en-gb": "en",
  ja: "ja",
  "ja-jp": "ja",
  es: "es",
  "es-es": "es",
  "es-mx": "es",
};

export function normalizeLang(input: string | undefined | null): string {
  if (!input) return "und";
  const cleaned = input.normalize("NFKC").trim().replace(/_/g, "-");
  if (!cleaned) return "und";
  const lower = cleaned.toLowerCase();
  if (KNOWN_LANG_CANONICAL[lower]) {
    return KNOWN_LANG_CANONICAL[lower]!;
  }
  return cleaned.slice(0, 32);
}

const PRIVATE_OR_LOCAL_HOSTS = [
  /^localhost$/i,
  /^127\./,
  /^0\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^\[?::1\]?$/,
  /^\[?fe80:/i,
  /^\[?fc/i,
  /^\[?fd/i,
  /\.local$/i,
  /\.internal$/i,
];

/**
 * Validates that a public source URL is a syntactically valid http(s) URL
 * and does not point to loopback / private-network addresses.
 */
export function isSafePublicUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || !host.includes(".")) {
    return false;
  }
  for (const pattern of PRIVATE_OR_LOCAL_HOSTS) {
    if (pattern.test(host)) return false;
  }
  return true;
}

export function extractOriginHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "unknown";
  }
}

const SYNONYM_MAP: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, readonly string[]>();
  for (const group of RAW_SYNONYM_GROUPS) {
    const normalized = Array.from(
      new Set(
        group.flatMap((g) => {
          const t = normalizeText(g);
          const c = normalizeCodeToken(g);
          return c && c !== t ? [t, c] : [t];
        }),
      ),
    );
    for (const entry of normalized) {
      map.set(entry, normalized);
    }
  }
  return map;
})();

function addCjkNgrams(
  text: string,
  add: (term: string, kind: SearchTermKind, weight: number) => void,
  phraseKind: SearchTermKind,
  phraseWeight: number,
  bigramWeight: number,
): void {
  const runs = text.match(CJK_RUN_RE);
  if (!runs) return;
  for (const run of runs) {
    if (run.length >= 2 && run.length <= 24) {
      add(run, phraseKind, phraseWeight);
    }
    const maxBigrams = Math.min(run.length - 1, 32);
    for (let i = 0; i < maxBigrams; i += 1) {
      add(run.slice(i, i + 2), "cjk_bigram", bigramWeight);
    }
    const maxTrigrams = Math.min(run.length - 2, 16);
    for (let i = 0; i < maxTrigrams; i += 1) {
      add(run.slice(i, i + 3), phraseKind, Math.max(bigramWeight + 4, phraseWeight - 10));
    }
  }
}

function addLatinTokens(
  text: string,
  add: (term: string, kind: SearchTermKind, weight: number) => void,
  kind: SearchTermKind,
  weight: number,
): void {
  const matches = text.match(LATIN_TOKEN_RE);
  if (!matches) return;
  for (const raw of matches) {
    const lower = raw.toLowerCase();
    if (lower.length >= 2 && lower.length <= 48) {
      add(lower, kind, weight);
    }
    const compact = normalizeCodeToken(lower);
    if (compact.length >= 2 && compact.length <= 48 && compact !== lower) {
      add(compact, kind, weight + 10);
    }
    // Split hyphenated parts when helpful (e.g. "ds-160" -> "ds160", "160", "hr-onboard-01" -> "onboard")
    if (lower.includes("-") || lower.includes("_")) {
      for (const part of lower.split(/[-_/]+/)) {
        if (part.length >= 2 && part.length <= 32) {
          add(part, kind, Math.max(10, weight - 10));
        }
      }
    }
  }
}

export interface SearchIndexInput {
  code?: string | null;
  title: string;
  localizedTitles?: Record<string, string | undefined>;
  country: string;
  countryZh?: string | null;
  countryEn?: string | null;
  category: string;
  publisher?: string | null;
  keywords?: readonly string[];
  aliases?: readonly string[];
}

/**
 * Extracts deterministic normalized B-tree index terms for catalog_search_terms.
 */
export function extractSearchTerms(input: SearchIndexInput): ExtractedSearchTerm[] {
  const best = new Map<string, ExtractedSearchTerm>();
  const add = (term: string, kind: SearchTermKind, weight: number) => {
    const t = term.trim();
    if (!t || t.length > 64) return;
    const key = `${t}\0${kind}`;
    const prev = best.get(key);
    if (!prev || prev.weight < weight) {
      best.set(key, { termNorm: t, termKind: kind, weight });
    }
  };

  if (input.code) {
    const codeNorm = normalizeCodeToken(input.code);
    if (codeNorm) {
      add(codeNorm, "code", 100);
      if (codeNorm.startsWith("form") && codeNorm.length > 4) {
        add(codeNorm.slice(4), "code", 95);
      }
    }
  }

  const indexTextField = (text: string, kind: SearchTermKind, phraseWeight: number, bigramWeight: number) => {
    const norm = normalizeText(text);
    if (!norm) return;
    if (norm.length <= 48) {
      add(norm, kind, phraseWeight);
    }
    const compact = normalizeCodeToken(norm);
    if (compact.length >= 2 && compact.length <= 32 && /^[a-z0-9]+$/.test(compact)) {
      add(compact, kind, phraseWeight + 5);
    }
    addLatinTokens(norm, add, kind, phraseWeight - 5);
    addCjkNgrams(norm, add, kind, phraseWeight, bigramWeight);
  };

  indexTextField(input.title, "title", 60, 28);

  if (input.localizedTitles) {
    for (const localized of Object.values(input.localizedTitles)) {
      if (localized) {
        indexTextField(localized, "title", 58, 26);
      }
    }
  }

  if (input.aliases) {
    for (const alias of input.aliases) {
      if (!alias) continue;
      const norm = normalizeText(alias);
      const compact = normalizeCodeToken(alias);
      if (norm) add(norm, "alias", 80);
      if (compact && compact !== norm) add(compact, "alias", 85);
      addCjkNgrams(norm, add, "alias", 75, 32);
      addLatinTokens(norm, add, "alias", 72);
    }
  }

  if (input.keywords) {
    for (const kw of input.keywords) {
      if (!kw) continue;
      indexTextField(kw, "keyword", 42, 22);
    }
  }

  const countryCode = normalizeText(input.country);
  if (countryCode) add(countryCode, "country", 35);
  if (input.countryZh) indexTextField(input.countryZh, "country", 36, 20);
  if (input.countryEn) indexTextField(input.countryEn, "country", 36, 20);

  const catNorm = normalizeCategory(input.category);
  if (catNorm) {
    add(catNorm, "category", 30);
    addLatinTokens(catNorm, add, "category", 25);
  }

  if (input.publisher) {
    const pubNorm = normalizeText(input.publisher);
    if (pubNorm) {
      addLatinTokens(pubNorm.slice(0, 120), add, "publisher", 24);
      addCjkNgrams(pubNorm.slice(0, 60), add, "publisher", 26, 16);
    }
  }

  return Array.from(best.values());
}

export interface SearchQueryPlan {
  raw: string;
  normalized: string;
  codeToken: string;
  /** Exact / synonym phrase alternatives that immediately satisfy the query if present in catalog_search_terms. */
  synonymAlternatives: string[];
  /** Conjunctive token groups (ALL groups must match when matching by decomposition). */
  requiredTerms: string[];
  /** Single-character CJK prefix token if the user typed only 1 Han/Kana character. */
  singleCharPrefix?: string;
}

function splitCjkToCoveringBigrams(run: string): string[] {
  if (run.length <= 1) return [];
  if (run.length === 2) return [run];
  const pairs: string[] = [];
  for (let i = 0; i + 2 <= run.length; i += 2) {
    pairs.push(run.slice(i, i + 2));
  }
  if (run.length % 2 === 1) {
    const tail = run.slice(run.length - 2);
    if (!pairs.includes(tail)) {
      pairs.push(tail);
    }
  }
  return pairs;
}

/**
 * Compiles a user query string into an index-friendly lookup plan.
 * Guarantees DS160 === DS-160 === ＤＳ－１６０ and W4 === W-4, plus CJK & multilingual precision.
 */
export function buildSearchQueryPlan(rawQuery: string): SearchQueryPlan {
  const normalized = normalizeText(rawQuery);
  const codeToken = normalizeCodeToken(rawQuery);
  if (!normalized) {
    return {
      raw: rawQuery,
      normalized: "",
      codeToken: "",
      synonymAlternatives: [],
      requiredTerms: [],
    };
  }

  const synonymSet = new Set<string>();
  const directSyns = SYNONYM_MAP.get(normalized) ?? (codeToken ? SYNONYM_MAP.get(codeToken) : undefined);
  if (directSyns) {
    for (const s of directSyns) synonymSet.add(s);
  }
  const codeHints = PHRASE_TO_CODE_HINTS[normalized];
  if (codeHints) {
    for (const h of codeHints) synonymSet.add(h);
  }
  // Exact code token or full normalized phrase is always a direct match alternative if indexed verbatim
  if (codeToken && /^[a-z0-9]{2,32}$/.test(codeToken)) {
    synonymSet.add(codeToken);
  }

  const requiredSet = new Set<string>();
  let singleCharPrefix: string | undefined;

  // Handle Latin/ASCII segments (merging patterns like "DS 160" or "W 4" into compact code tokens!)
  const strippedCjk = normalized.replace(CJK_RUN_RE, " ").trim();
  if (strippedCjk) {
    const compactLatin = normalizeCodeToken(strippedCjk);
    // If the entire non-CJK portion looks like a single form code (e.g. "ds 160", "w 4", "form 1040", "hr-onboard-01")
    if (/^[a-z]{1,4}\s*[-_]?\s*\d+[a-z0-9-]*$/i.test(strippedCjk) || /^form\s+\d+[a-z0-9-]*$/i.test(strippedCjk)) {
      const bare = compactLatin.startsWith("form") && compactLatin.length > 4
        ? compactLatin.slice(4)
        : compactLatin;
      requiredSet.add(bare);
      synonymSet.add(bare);
    } else {
      const latinTokens = strippedCjk.match(LATIN_TOKEN_RE) ?? [];
      for (const tok of latinTokens) {
        const compact = normalizeCodeToken(tok);
        if (compact.length >= 2) {
          requiredSet.add(compact);
        } else if (compact.length === 1 && latinTokens.length === 1) {
          requiredSet.add(compact);
        }
      }
    }
  }

  // Handle CJK segments
  const cjkRuns = normalized.match(CJK_RUN_RE) ?? [];
  for (const run of cjkRuns) {
    const runSyns = SYNONYM_MAP.get(run);
    if (runSyns) {
      for (const s of runSyns) synonymSet.add(s);
    }
    if (run.length === 1) {
      singleCharPrefix = run;
    } else {
      for (const pair of splitCjkToCoveringBigrams(run)) {
        requiredSet.add(pair);
      }
    }
  }

  // If the full normalized query is short CJK/phrase (2..24 chars), include it as a direct exact alternative
  if (normalized.length >= 2 && normalized.length <= 24 && cjkRuns.length > 0 && !strippedCjk) {
    synonymSet.add(normalized);
  }

  const requiredTerms = Array.from(requiredSet);
  const synonymAlternatives = Array.from(synonymSet);

  return {
    raw: rawQuery,
    normalized,
    codeToken,
    synonymAlternatives,
    requiredTerms,
    ...(singleCharPrefix ? { singleCharPrefix } : {}),
  };
}

// --- Opaque Keyset Cursor Encoding (Web/Worker compatible, zero node:buffer dependency) ---

export interface CatalogCursorPayload {
  v: 1;
  iv: string;
  qh: string;
  /**
   * Keyset sort tuple matching ORDER BY:
   * [exactCodeMatch DESC, isHistorical ASC, verifiedRank DESC, matchScore DESC, applicableYear DESC, updatedAt DESC, resourceId ASC]
   */
  k: [number, number, number, number, number, number, string];
}

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(token: string): string {
  const padded = token.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (token.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function encodeCatalogCursor(payload: CatalogCursorPayload): string {
  return toBase64Url(JSON.stringify(payload));
}

export function decodeCatalogCursor(cursor: string): CatalogCursorPayload | null {
  if (!cursor || cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
    return null;
  }
  try {
    const parsed = JSON.parse(fromBase64Url(cursor)) as Partial<CatalogCursorPayload>;
    if (
      parsed.v !== 1 ||
      typeof parsed.iv !== "string" ||
      typeof parsed.qh !== "string" ||
      !Array.isArray(parsed.k) ||
      parsed.k.length !== 7
    ) {
      return null;
    }
    const [a, b, c, d, e, f, id] = parsed.k;
    if (
      typeof a !== "number" ||
      typeof b !== "number" ||
      typeof c !== "number" ||
      typeof d !== "number" ||
      typeof e !== "number" ||
      typeof f !== "number" ||
      typeof id !== "string" ||
      !id
    ) {
      return null;
    }
    return { v: 1, iv: parsed.iv, qh: parsed.qh, k: [a, b, c, d, e, f, id] };
  } catch {
    return null;
  }
}

export async function computeCatalogEtag(
  indexVersion: string,
  fingerprintPayload: unknown,
): Promise<string> {
  const digest = await sha256Hex(canonicalJson(fingerprintPayload));
  return `W/"cat-${indexVersion}-${digest.slice(0, 16)}"`;
}

function stripWeakPrefix(tag: string): string {
  const t = tag.trim();
  return t.startsWith("W/") || t.startsWith("w/") ? t.slice(2).trim() : t;
}

/**
 * RFC 9110 weak comparison for If-None-Match headers.
 */
export function matchIfNoneMatch(ifNoneMatch: string | null, currentEtag: string): boolean {
  if (!ifNoneMatch) return false;
  const trimmed = ifNoneMatch.trim();
  if (!trimmed) return false;
  if (trimmed === "*") return true;
  const target = stripWeakPrefix(currentEtag);
  return trimmed
    .split(",")
    .map((part) => stripWeakPrefix(part))
    .some((candidate) => candidate === target);
}
