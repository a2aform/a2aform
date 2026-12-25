// Repeated groups (slice 4): corrections scoped to a whole group, one item, or one child field
// of one item. Correction keys use the same format as precheck issue keys:
//   groupKey                 whole group
//   groupKey[index]          one item (0-based index in the submitted group)
//   groupKey[index].childKey one child field of one item
// Pure helpers shared by the D1 repository (request, patch, precheck).

export interface CorrectionScope {
  /** The key as requested by the reviewer. */
  key: string;
  groupKey: string;
  /** Item index for item and child scopes; undefined for a whole group. */
  index?: number;
  /** Child key for child scopes. */
  childKey?: string;
}

const SCOPED_KEY = /^([a-z][a-zA-Z0-9_]{0,63})\[(\d{1,3})\](?:\.([a-z][a-zA-Z0-9_]{0,63}))?$/;

/** Parses an item or child scoped key; returns null for plain field keys or malformed keys. */
export function parseScopedCorrectionKey(key: string): CorrectionScope | null {
  const m = SCOPED_KEY.exec(key);
  if (!m) return null;
  const scope: CorrectionScope = { key, groupKey: m[1]!, index: Number(m[2]!) };
  if (m[3] !== undefined) scope.childKey = m[3];
  return scope;
}

/** True when the key looks like an item/child path (contains "["), valid or not. */
export function looksScoped(key: string): boolean {
  return key.includes("[") || key.includes("]");
}

type Item = Record<string, unknown>;

function isItem(v: unknown): v is Item {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function itemsOf(v: unknown): unknown[] | null {
  return Array.isArray(v) ? v : null;
}

/** Canonical JSON with object keys sorted; missing values and blank strings compare as empty. */
export function canonicalValue(value: unknown): string {
  if (value === undefined || value === null) return "null";
  if (typeof value === "string") return value.trim() === "" ? "null" : JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((v) => canonicalItem(v)).join(",") + "]";
  if (typeof value === "object") return canonicalItem(value);
  return JSON.stringify(String(value));
}

function canonicalItem(value: unknown): string {
  if (!isItem(value)) return canonicalValue(value);
  const keys = Object.keys(value)
    .filter((k) => canonicalValue(value[k]) !== "null")
    .sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalValue(value[k])).join(",") + "}";
}

export function sameValue(a: unknown, b: unknown): boolean {
  return canonicalValue(a) === canonicalValue(b);
}

/** The value of the targeted group / item / child inside a fields map (null when absent). */
export function scopedTargetValue(scope: CorrectionScope, fields: Record<string, unknown>): unknown {
  const group = itemsOf(fields[scope.groupKey]);
  if (scope.index === undefined) return group ?? null;
  const item = group ? group[scope.index] : undefined;
  if (scope.childKey === undefined) return isItem(item) ? item : null;
  if (!isItem(item)) return null;
  const v = item[scope.childKey];
  return v === undefined ? null : v;
}

/**
 * Checks that a patch of one group only changes what the open correction allows.
 * `wholeGroup` is true when the reviewer asked for the whole group.
 * Returns the offending key (groupKey[i] or groupKey[i].child) or null when the change is allowed.
 */
export function findOutOfScopeGroupChange(
  groupKey: string,
  scopes: CorrectionScope[],
  wholeGroup: boolean,
  before: unknown,
  after: unknown,
  childKeys: string[],
): string | null {
  if (wholeGroup) return null;
  const own = scopes.filter((s) => s.groupKey === groupKey && s.index !== undefined);
  if (own.length === 0) return groupKey;
  const prev = itemsOf(before) ?? [];
  const next = itemsOf(after) ?? [];
  // Item and child scopes never allow adding or removing items: indexes must stay stable.
  if (prev.length !== next.length || (after !== null && after !== undefined && !Array.isArray(after))) {
    return groupKey;
  }
  for (let i = 0; i < prev.length; i++) {
    const itemScopes = own.filter((s) => s.index === i);
    if (itemScopes.some((s) => s.childKey === undefined)) continue;
    const a = prev[i];
    const b = next[i];
    if (itemScopes.length === 0) {
      if (!sameValue(isItem(a) ? a : null, isItem(b) ? b : null)) return `${groupKey}[${i}]`;
      continue;
    }
    const editable = new Set(itemScopes.map((s) => s.childKey!));
    const ai = isItem(a) ? a : {};
    const bi = isItem(b) ? b : {};
    const keys = new Set([...childKeys, ...Object.keys(ai), ...Object.keys(bi)]);
    for (const ck of keys) {
      if (editable.has(ck)) continue;
      if (!sameValue(ai[ck], bi[ck])) return `${groupKey}[${i}].${ck}`;
    }
  }
  return null;
}

/**
 * Checks current case data against the submission the correction refers to:
 * - every scoped target must differ from its submitted value (REPLACEMENT_REQUIRED),
 * - nothing outside the requested scope may differ (CORRECTION_SCOPE_VIOLATION).
 */
export function checkScopedCorrection(input: {
  scopes: CorrectionScope[];
  /** All correction keys, including plain field keys. */
  keys: string[];
  originals: Record<string, unknown>;
  submitted: Record<string, unknown>;
  current: Record<string, unknown>;
  groupChildKeys: Record<string, string[]>;
}): Array<{ key: string; code: "REPLACEMENT_REQUIRED" | "CORRECTION_SCOPE_VIOLATION" }> {
  const out: Array<{ key: string; code: "REPLACEMENT_REQUIRED" | "CORRECTION_SCOPE_VIOLATION" }> = [];
  const { scopes, keys, originals, submitted, current } = input;
  for (const s of scopes) {
    const original = Object.prototype.hasOwnProperty.call(originals, s.key)
      ? originals[s.key]
      : scopedTargetValue(s, submitted);
    if (sameValue(scopedTargetValue(s, current), original)) {
      out.push({ key: s.key, code: "REPLACEMENT_REQUIRED" });
    }
  }
  const plain = new Set(keys.filter((k) => !looksScoped(k)));
  const touchedGroups = new Set(scopes.map((s) => s.groupKey));
  const allKeys = new Set([...Object.keys(submitted), ...Object.keys(current)]);
  for (const k of allKeys) {
    if (plain.has(k)) continue;
    if (touchedGroups.has(k)) {
      if (plain.has(k)) continue;
      const bad = findOutOfScopeGroupChange(k, scopes, false, submitted[k] ?? null, current[k] ?? null, input.groupChildKeys[k] ?? []);
      if (bad) out.push({ key: bad, code: "CORRECTION_SCOPE_VIOLATION" });
      continue;
    }
    if (!sameValue(submitted[k] ?? null, current[k] ?? null)) {
      out.push({ key: k, code: "CORRECTION_SCOPE_VIOLATION" });
    }
  }
  return out;
}
