/**
 * Declarative Rule & Condition Engine for A2A Form.
 *
 * - Strictly declarative (26 frozen operators; ZERO eval / new Function / executable scripts).
 * - Dependency graph construction, cycle detection (TH-006), invalid reference check,
 *   type consistency validation, ReDoS-safe regex check, and anti-DoS depth/step limits.
 * - Deterministic topological evaluation of visibility, enabled state, and calculated fields.
 * - Hidden fields never block validation and are completely stripped from sanitized output (TH-007 / EX-07).
 * - Returns all issues at once while preserving all valid user entries.
 */

import {
  DECLARATIVE_RULE_OPS,
  DOMAIN_DEFAULT_LOCALE,
  type DeclarativeConditionNode,
  type DeclarativeRuleOp,
  type DomainLocale,
  type DynamicFieldBranch,
  type ExtendedFieldType,
  type FormDefinitionSpec,
  type FormFieldSpec,
  type UnifiedValidationIssue,
  type ValidationRuleSpec,
} from "./catalog-models.ts";
import {
  checkSafeDeclarativePattern,
  evaluateFieldValue,
  formatScaledBigInt,
  getCurrencyScale,
  isFieldValueEmpty,
  isStrictIsoTime,
  parseDecimalToScaledBigInt,
  parseMoneyValue,
  sumMoneyValues,
  testSafeDeclarativePattern,
  type FileFieldValue,
  type NormalizedMoneyValue,
} from "./field-engine.ts";
import { localizeValidationIssue, resolveLocalizedText } from "./i18n-messages.ts";
import { isStrictIsoDate, normalizeDocNo } from "./rules.ts";
import { DomainError } from "./types.ts";

// ---------------------------------------------------------------------------
// 1. Constants & Schema Index Helpers
// ---------------------------------------------------------------------------

const VALID_RULE_OPS: ReadonlySet<string> = new Set(DECLARATIVE_RULE_OPS);
const DEFAULT_MAX_DEPTH = 16;
const DEFAULT_MAX_EVAL_STEPS = 10_000;

const SCRIPT_INJECTION_RE = /(?:<\s*script\b|javascript\s*:|\beval\s*\(|\bnew\s+Function\b)/i;

export interface IndexedFieldEntry {
  readonly canonicalPath: string;
  readonly field: FormFieldSpec;
  readonly sectionId?: string;
  readonly parentPath?: string;
}

/**
 * Normalizes a concrete indexed path like `employmentHistory[2].endDate` to its schema
 * template path `employmentHistory[*].endDate`.
 */
export function toSchemaPath(path: string): string {
  return path.replace(/\[\d+\]/g, "[*]");
}

function buildFieldIndex(definition: FormDefinitionSpec): Map<string, IndexedFieldEntry> {
  const index = new Map<string, IndexedFieldEntry>();
  const sectionByKey = new Map<string, string>();
  for (const sec of definition.sections) {
    for (const k of sec.fieldKeys) {
      sectionByKey.set(k, sec.sectionId);
    }
  }

  function visit(fields: readonly FormFieldSpec[], prefix: string, inheritedSection?: string): void {
    for (const field of fields) {
      const path = prefix ? `${prefix}.${field.key}` : field.key;
      const sectionId = field.sectionId ?? inheritedSection ?? sectionByKey.get(field.key);
      index.set(path, {
        canonicalPath: path,
        field,
        sectionId,
        parentPath: prefix || undefined,
      });
      if (field.type === "group" && field.children) {
        visit(field.children, `${path}[*]`, sectionId);
      } else if ((field.type === "composite" || field.type === "step") && field.children) {
        visit(field.children, path, sectionId);
      }
    }
  }

  visit(definition.fields, "");
  return index;
}

function isKnownSchemaPath(schemaPath: string, index: Map<string, IndexedFieldEntry>): boolean {
  if (index.has(schemaPath)) return true;
  // Support sub-properties on dateRange (`*.start`, `*.end`), money (`*.amount`, `*.currency`),
  // address (`*.country`, `*.city`, etc.), personName (`*.fullName`), identityDocument (`*.documentNumber`)
  const lastDot = schemaPath.lastIndexOf(".");
  if (lastDot > 0) {
    const parentPath = schemaPath.slice(0, lastDot);
    const prop = schemaPath.slice(lastDot + 1);
    const parent = index.get(parentPath);
    if (!parent) return false;
    if (parent.field.type === "dateRange" && (prop === "start" || prop === "end")) return true;
    if (parent.field.type === "money" && (prop === "amount" || prop === "currency" || prop === "minorUnits")) {
      return true;
    }
    if (
      parent.field.type === "address" &&
      ["country", "line1", "line2", "city", "stateOrProvince", "district", "postalCode"].includes(prop)
    ) {
      return true;
    }
    if (
      parent.field.type === "personName" &&
      ["fullName", "familyName", "givenName", "middleName"].includes(prop)
    ) {
      return true;
    }
    if (
      parent.field.type === "identityDocument" &&
      ["documentType", "documentNumber", "issuingCountry", "expiresAt"].includes(prop)
    ) {
      return true;
    }
  }
  return false;
}

function collectConditionPaths(node: DeclarativeConditionNode, out: Set<string>): void {
  if (node.fieldPath) out.add(toSchemaPath(node.fieldPath));
  if (node.compareToFieldPath) out.add(toSchemaPath(node.compareToFieldPath));
  if (node.op === "sum" && Array.isArray(node.values)) {
    for (const v of node.values) {
      if (typeof v === "string") out.add(toSchemaPath(v));
    }
  }
  if (node.children) {
    for (const child of node.children) {
      collectConditionPaths(child, out);
    }
  }
}

// ---------------------------------------------------------------------------
// 2. Static Schema Validation, Dependency Graph & Cycle Detection (TH-006)
// ---------------------------------------------------------------------------

export interface RuleGraphAnalysis {
  readonly valid: boolean;
  readonly cycles: readonly (readonly string[])[];
  readonly invalidReferences: readonly string[];
  readonly typeErrors: readonly string[];
  readonly unsafePatterns: readonly string[];
  readonly scriptViolations: readonly string[];
  readonly dependencyGraph: Readonly<Record<string, readonly string[]>>;
  readonly visibilityOrder: readonly string[];
  readonly calculationOrder: readonly string[];
  readonly issues: readonly UnifiedValidationIssue[];
}

const NUMERIC_LIKE_TYPES: ReadonlySet<ExtendedFieldType> = new Set([
  "integer",
  "decimal",
  "number",
  "money",
  "percentage",
  "calculated",
  "dynamic",
]);
const TEMPORAL_TYPES: ReadonlySet<ExtendedFieldType> = new Set(["date", "time", "dateRange", "dynamic"]);
const FILE_TYPES: ReadonlySet<ExtendedFieldType> = new Set(["file", "image", "attachment", "dynamic"]);
const TEXT_LIKE_TYPES: ReadonlySet<ExtendedFieldType> = new Set([
  "text",
  "textarea",
  "identifier",
  "email",
  "phone",
  "country",
  "personName",
  "dynamic",
  "readonly",
]);

function checkConditionNodeStatic(
  node: DeclarativeConditionNode,
  index: Map<string, IndexedFieldEntry>,
  ruleLabel: string,
  depth: number,
  out: {
    invalidReferences: string[];
    typeErrors: string[];
    unsafePatterns: string[];
    scriptViolations: string[];
  },
): void {
  if (depth > DEFAULT_MAX_DEPTH) {
    out.typeErrors.push(`${ruleLabel}: nesting depth exceeds ${DEFAULT_MAX_DEPTH}`);
    return;
  }
  if (!VALID_RULE_OPS.has(node.op)) {
    out.typeErrors.push(`${ruleLabel}: unsupported operator "${String(node.op)}"`);
    return;
  }

  if (typeof node.value === "string" && SCRIPT_INJECTION_RE.test(node.value)) {
    out.scriptViolations.push(`${ruleLabel}: executable script marker forbidden in rule value`);
  }
  if (typeof node.pattern === "string") {
    if (SCRIPT_INJECTION_RE.test(node.pattern)) {
      out.scriptViolations.push(`${ruleLabel}: executable script marker forbidden in pattern`);
    }
    const check = checkSafeDeclarativePattern(node.pattern);
    if (!check.ok) {
      out.unsafePatterns.push(`${ruleLabel}: unsafe regex pattern (${check.reason ?? "invalid"})`);
    }
  }

  const checkRef = (rawPath: string | undefined): IndexedFieldEntry | undefined => {
    if (!rawPath) return undefined;
    const sp = toSchemaPath(rawPath);
    if (!isKnownSchemaPath(sp, index)) {
      out.invalidReferences.push(`${ruleLabel}: unknown field reference "${rawPath}"`);
      return undefined;
    }
    return index.get(sp);
  };

  const entry = checkRef(node.fieldPath);
  checkRef(node.compareToFieldPath);

  if (node.op === "sum" && Array.isArray(node.values)) {
    for (const v of node.values) {
      if (typeof v === "string") checkRef(v);
    }
  }

  // Operator / field-type consistency checks
  if (entry) {
    const ftype = entry.field.type;
    if ((node.op === "min" || node.op === "max") && !NUMERIC_LIKE_TYPES.has(ftype)) {
      out.typeErrors.push(`${ruleLabel}: operator "${node.op}" incompatible with field type "${ftype}"`);
    }
    if ((node.op === "before" || node.op === "after" || node.op === "dateRange") && !TEMPORAL_TYPES.has(ftype)) {
      out.typeErrors.push(`${ruleLabel}: operator "${node.op}" incompatible with field type "${ftype}"`);
    }
    if ((node.op === "fileRequired" || node.op === "fileType" || node.op === "fileSize") && !FILE_TYPES.has(ftype)) {
      out.typeErrors.push(`${ruleLabel}: operator "${node.op}" requires file/image/attachment field, got "${ftype}"`);
    }
    if ((node.op === "groupMinItems" || node.op === "groupMaxItems") && ftype !== "group" && ftype !== "multiselect") {
      out.typeErrors.push(`${ruleLabel}: operator "${node.op}" requires group or multiselect field, got "${ftype}"`);
    }
    if (node.op === "pattern" && !TEXT_LIKE_TYPES.has(ftype)) {
      out.typeErrors.push(`${ruleLabel}: operator "pattern" incompatible with field type "${ftype}"`);
    }
  }

  if (node.children) {
    for (const child of node.children) {
      checkConditionNodeStatic(child, index, ruleLabel, depth + 1, out);
    }
  }
}

function detectCyclesAndTopoOrder(
  graph: Map<string, Set<string>>,
): { cycles: string[][]; topoOrder: string[] } {
  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=visited
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seenCycleKeys = new Set<string>();
  const topoOrder: string[] = [];

  const nodes = Array.from(graph.keys()).sort();

  function dfs(node: string): void {
    state.set(node, 1);
    stack.push(node);

    const deps = Array.from(graph.get(node) ?? []).sort();
    for (const dep of deps) {
      if (!graph.has(dep)) {
        graph.set(dep, new Set());
      }
      const depState = state.get(dep) ?? 0;
      if (depState === 1) {
        const startIdx = stack.indexOf(dep);
        const cycle = [...stack.slice(startIdx), dep];
        const canonicalKey = [...new Set(cycle)].sort().join("->");
        if (!seenCycleKeys.has(canonicalKey)) {
          seenCycleKeys.add(canonicalKey);
          cycles.push(cycle);
        }
      } else if (depState === 0) {
        dfs(dep);
      }
    }

    stack.pop();
    state.set(node, 2);
    topoOrder.push(node);
  }

  for (const node of nodes) {
    if ((state.get(node) ?? 0) === 0) {
      dfs(node);
    }
  }

  return { cycles, topoOrder };
}

/**
 * Analyzes a FormDefinitionSpec statically:
 * - detects cyclic dependencies across visibility, requirement, enabled, and calculated rules (TH-006)
 * - detects unknown field references
 * - validates operator-to-field-type consistency
 * - rejects unsafe regexes and embedded script patterns
 * - returns deterministic topological orders for visibility and calculated fields
 */
export function analyzeFormDefinition(
  definition: FormDefinitionSpec,
  locale: DomainLocale = definition.defaultLocale ?? DOMAIN_DEFAULT_LOCALE,
): RuleGraphAnalysis {
  const index = buildFieldIndex(definition);
  const invalidReferences: string[] = [];
  const typeErrors: string[] = [];
  const unsafePatterns: string[] = [];
  const scriptViolations: string[] = [];

  const depGraph = new Map<string, Set<string>>();
  const visGraph = new Map<string, Set<string>>();
  const calcGraph = new Map<string, Set<string>>();

  const addEdge = (g: Map<string, Set<string>>, from: string, to: string) => {
    let set = g.get(from);
    if (!set) {
      set = new Set();
      g.set(from, set);
    }
    set.add(to);
    if (!g.has(to)) g.set(to, new Set());
  };

  // Check field-level patterns & calculated expressions
  for (const [path, entry] of index.entries()) {
    const f = entry.field;
    if (f.pattern) {
      const check = checkSafeDeclarativePattern(f.pattern);
      if (!check.ok) {
        unsafePatterns.push(`field:${path}: unsafe pattern (${check.reason ?? "invalid"})`);
      }
    }
    if (typeof f.defaultValue === "string" && SCRIPT_INJECTION_RE.test(f.defaultValue)) {
      scriptViolations.push(`field:${path}: executable script marker forbidden in defaultValue`);
    }
    if (f.type === "calculated" && f.calculationExpr) {
      for (const src of f.calculationExpr.sourcePaths) {
        const sp = toSchemaPath(src);
        if (!isKnownSchemaPath(sp, index)) {
          invalidReferences.push(`calculated:${path}: unknown sourcePath "${src}"`);
        } else {
          addEdge(depGraph, path, sp);
          addEdge(calcGraph, path, sp);
        }
      }
    }
    if (f.type === "dynamic" && f.dynamicBranches) {
      for (let b = 0; b < f.dynamicBranches.length; b++) {
        const branch = f.dynamicBranches[b]!;
        checkConditionNodeStatic(branch.when, index, `dynamic:${path}[${b}]`, 0, {
          invalidReferences,
          typeErrors,
          unsafePatterns,
          scriptViolations,
        });
        const refs = new Set<string>();
        collectConditionPaths(branch.when, refs);
        for (const r of refs) addEdge(depGraph, path, r);
      }
    }
  }

  // Visibility rules
  for (const vr of definition.visibilityRules) {
    const target = toSchemaPath(vr.targetPath);
    if (!isKnownSchemaPath(target, index)) {
      invalidReferences.push(`visibilityRule:${vr.ruleId}: unknown targetPath "${vr.targetPath}"`);
    }
    checkConditionNodeStatic(vr.condition, index, `visibilityRule:${vr.ruleId}`, 0, {
      invalidReferences,
      typeErrors,
      unsafePatterns,
      scriptViolations,
    });
    const refs = new Set<string>();
    collectConditionPaths(vr.condition, refs);
    for (const r of refs) {
      addEdge(depGraph, target, r);
      addEdge(visGraph, target, r);
    }
  }

  // Requirement rules
  for (const rr of definition.requirementRules) {
    const target = toSchemaPath(rr.targetPath);
    if (!isKnownSchemaPath(target, index)) {
      invalidReferences.push(`requirementRule:${rr.ruleId}: unknown targetPath "${rr.targetPath}"`);
    }
    checkConditionNodeStatic(rr.condition, index, `requirementRule:${rr.ruleId}`, 0, {
      invalidReferences,
      typeErrors,
      unsafePatterns,
      scriptViolations,
    });
    const refs = new Set<string>();
    collectConditionPaths(rr.condition, refs);
    for (const r of refs) {
      addEdge(depGraph, target, r);
    }
  }

  // Attachment requirements
  for (const att of definition.attachmentRequirements) {
    const target = toSchemaPath(att.fieldPath);
    if (!isKnownSchemaPath(target, index)) {
      invalidReferences.push(`attachmentRequirement:${att.requirementId}: unknown fieldPath "${att.fieldPath}"`);
    }
    if (att.requiredWhen) {
      checkConditionNodeStatic(att.requiredWhen, index, `attachmentRequirement:${att.requirementId}`, 0, {
        invalidReferences,
        typeErrors,
        unsafePatterns,
        scriptViolations,
      });
      const refs = new Set<string>();
      collectConditionPaths(att.requiredWhen, refs);
      for (const r of refs) {
        addEdge(depGraph, target, r);
      }
    }
  }

  // Validation rules
  for (const valRule of definition.validationRules) {
    const target = toSchemaPath(valRule.targetPath);
    if (!isKnownSchemaPath(target, index)) {
      invalidReferences.push(`validationRule:${valRule.ruleId}: unknown targetPath "${valRule.targetPath}"`);
    }
    checkConditionNodeStatic(valRule.condition, index, `validationRule:${valRule.ruleId}`, 0, {
      invalidReferences,
      typeErrors,
      unsafePatterns,
      scriptViolations,
    });
    if (
      valRule.condition.op === "visibleIf" ||
      valRule.condition.op === "enabledIf" ||
      valRule.condition.op === "requiredIf"
    ) {
      const refs = new Set<string>();
      collectConditionPaths(valRule.condition, refs);
      for (const r of refs) {
        addEdge(depGraph, target, r);
        if (valRule.condition.op === "visibleIf") addEdge(visGraph, target, r);
      }
    }
  }

  const { cycles } = detectCyclesAndTopoOrder(depGraph);
  const { topoOrder: visibilityOrder } = detectCyclesAndTopoOrder(visGraph);
  const { topoOrder: calculationOrder } = detectCyclesAndTopoOrder(calcGraph);

  const issues: UnifiedValidationIssue[] = [];
  for (const cycle of cycles) {
    const cycleDisplay = cycle.join(" -> ");
    const uniqueFields = [...new Set(cycle)];
    for (const fieldPath of uniqueFields) {
      issues.push(
        localizeValidationIssue(
          {
            errorCode: "CYCLIC_RULE_DEPENDENCY",
            fieldPath,
            sectionId: index.get(fieldPath)?.sectionId,
            severity: "ERROR",
            messageKey: "validation.rule_failed",
            messageParams: { field: fieldPath, code: `CYCLIC_RULE_DEPENDENCY (${cycleDisplay})` },
            reason: `Cyclic dependency detected: ${cycleDisplay}`,
            suggestedAction: `Break the cycle involving ${cycleDisplay}.`,
            blocking: true,
          },
          locale,
        ),
      );
    }
  }

  for (const refErr of invalidReferences) {
    issues.push({
      errorCode: "INVALID_FIELD_REFERENCE",
      fieldPath: refErr,
      severity: "ERROR",
      messageKey: "validation.rule_failed",
      reason: refErr,
      suggestedAction: "Fix rule fieldPath to reference a defined field in the form schema.",
      blocking: true,
    });
  }

  for (const typeErr of typeErrors) {
    issues.push({
      errorCode: "INVALID_RULE_TYPE",
      fieldPath: typeErr,
      severity: "ERROR",
      messageKey: "validation.rule_failed",
      reason: typeErr,
      suggestedAction: "Use an operator compatible with the target field type.",
      blocking: true,
    });
  }

  for (const patErr of unsafePatterns) {
    issues.push({
      errorCode: "UNSAFE_REGEX_PATTERN",
      fieldPath: patErr,
      severity: "ERROR",
      messageKey: "validation.pattern_mismatch",
      reason: patErr,
      suggestedAction: "Replace the regex with a bounded, non-backtracking safe pattern.",
      blocking: true,
    });
  }

  for (const scriptErr of scriptViolations) {
    issues.push({
      errorCode: "UNSAFE_OUTBOUND_CONTENT",
      fieldPath: scriptErr,
      severity: "ERROR",
      messageKey: "validation.rule_failed",
      reason: scriptErr,
      suggestedAction: "Remove executable scripts; forms and rules must be purely declarative.",
      blocking: true,
    });
  }

  const dependencyGraphObj: Record<string, readonly string[]> = {};
  for (const [k, v] of depGraph.entries()) {
    dependencyGraphObj[k] = Array.from(v).sort();
  }

  const valid =
    cycles.length === 0 &&
    invalidReferences.length === 0 &&
    typeErrors.length === 0 &&
    unsafePatterns.length === 0 &&
    scriptViolations.length === 0;

  return {
    valid,
    cycles,
    invalidReferences,
    typeErrors,
    unsafePatterns,
    scriptViolations,
    dependencyGraph: dependencyGraphObj,
    visibilityOrder,
    calculationOrder,
    issues,
  };
}

/**
 * Throws DomainError if a FormDefinitionSpec has cyclic rules or invalid declarative schema.
 * Used as a hard publishing gate (TH-006).
 */
export function assertValidFormDefinition(definition: FormDefinitionSpec): RuleGraphAnalysis {
  const analysis = analyzeFormDefinition(definition);
  if (analysis.cycles.length > 0) {
    const cycleDesc = analysis.cycles.map((c) => c.join(" -> ")).join("; ");
    throw new DomainError("CYCLIC_RULE_DEPENDENCY", {
      message: `Cannot publish form "${definition.slug}": cyclic rule dependency detected (${cycleDesc}).`,
      key: analysis.cycles[0]?.[0],
    });
  }
  if (!analysis.valid) {
    const details = [
      ...analysis.invalidReferences,
      ...analysis.typeErrors,
      ...analysis.unsafePatterns,
      ...analysis.scriptViolations,
    ].join("; ");
    throw new DomainError("INVALID_RULE_DEFINITION", {
      message: `Invalid declarative form definition "${definition.slug}": ${details}`,
    });
  }
  return analysis;
}

// ---------------------------------------------------------------------------
// 3. Path Get / Set / Delete Utilities
// ---------------------------------------------------------------------------

type PathSegment = { kind: "key"; key: string } | { kind: "index"; index: number } | { kind: "wildcard" };

function parsePathSegments(path: string): PathSegment[] {
  const segments: PathSegment[] = [];
  const parts = path.split(".");
  for (const part of parts) {
    const re = /^([^[\]]+)(?:\[(\*|\d+)\])?$/;
    const m = re.exec(part);
    if (!m) {
      segments.push({ kind: "key", key: part });
      continue;
    }
    segments.push({ kind: "key", key: m[1]! });
    if (m[2] === "*") {
      segments.push({ kind: "wildcard" });
    } else if (m[2] !== undefined) {
      segments.push({ kind: "index", index: Number(m[2]) });
    }
  }
  return segments;
}

export function getValueAtPath(root: Readonly<Record<string, unknown>>, path: string): unknown {
  const segments = parsePathSegments(path);
  let cur: unknown = root;
  for (const seg of segments) {
    if (cur === null || cur === undefined) return undefined;
    if (seg.kind === "key") {
      if (typeof cur !== "object" || Array.isArray(cur)) return undefined;
      cur = (cur as Record<string, unknown>)[seg.key];
    } else if (seg.kind === "index") {
      if (!Array.isArray(cur)) return undefined;
      cur = cur[seg.index];
    } else {
      return undefined;
    }
  }
  return cur;
}

export function getValuesAtWildcardPath(
  root: Readonly<Record<string, unknown>>,
  path: string,
): { concretePath: string; value: unknown }[] {
  const segments = parsePathSegments(path);
  const results: { concretePath: string; value: unknown }[] = [];

  function walk(cur: unknown, idx: number, builtPath: string): void {
    if (idx === segments.length) {
      results.push({ concretePath: builtPath, value: cur });
      return;
    }
    const seg = segments[idx]!;
    if (cur === null || cur === undefined) return;
    if (seg.kind === "key") {
      if (typeof cur !== "object" || Array.isArray(cur)) return;
      const nextPath = builtPath ? `${builtPath}.${seg.key}` : seg.key;
      walk((cur as Record<string, unknown>)[seg.key], idx + 1, nextPath);
    } else if (seg.kind === "index") {
      if (!Array.isArray(cur) || seg.index >= cur.length) return;
      walk(cur[seg.index], idx + 1, `${builtPath}[${seg.index}]`);
    } else {
      if (!Array.isArray(cur)) return;
      for (let i = 0; i < cur.length; i++) {
        walk(cur[i], idx + 1, `${builtPath}[${i}]`);
      }
    }
  }

  walk(root, 0, "");
  return results;
}

function setTopLevelOrNestedPath(
  target: Record<string, unknown>,
  path: string,
  value: unknown,
): void {
  const segments = parsePathSegments(path);
  let cur: Record<string, unknown> = target;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!;
    if (seg.kind !== "key") return;
    const existing = cur[seg.key];
    if (!existing || typeof existing !== "object" || Array.isArray(existing)) {
      cur[seg.key] = {};
    }
    cur = cur[seg.key] as Record<string, unknown>;
  }
  const last = segments[segments.length - 1];
  if (last && last.kind === "key") {
    cur[last.key] = value;
  }
}

// ---------------------------------------------------------------------------
// 4. Value Comparison & Exact Fixed-Point Sum Engine
// ---------------------------------------------------------------------------

function extractComparableMoney(val: unknown, fallbackCurrency?: string): NormalizedMoneyValue | null {
  if (val && typeof val === "object" && !Array.isArray(val)) {
    const obj = val as Record<string, unknown>;
    if (typeof obj.minorUnits === "number" && typeof obj.currency === "string" && typeof obj.scale === "number") {
      return obj as unknown as NormalizedMoneyValue;
    }
  }
  return parseMoneyValue(val, fallbackCurrency);
}

function extractNumericValue(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string") {
    const s = val.normalize("NFKC").trim().replace(/%$/, "");
    if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(s)) {
      const n = Number(s);
      return Number.isFinite(n) ? n : null;
    }
  }
  if (val && typeof val === "object" && !Array.isArray(val)) {
    const obj = val as Record<string, unknown>;
    if (typeof obj.amount === "string") {
      const n = Number(obj.amount);
      return Number.isFinite(n) ? n : null;
    }
  }
  return null;
}

function canonicalComparableEqual(a: unknown, b: unknown, fieldType?: ExtendedFieldType): boolean {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) return false;

  if (fieldType === "money") {
    const ma = extractComparableMoney(a);
    const mb = extractComparableMoney(b, ma?.currency);
    if (ma && mb) {
      return ma.currency === mb.currency && ma.scale === mb.scale && ma.minorUnits === mb.minorUnits;
    }
  }
  if (fieldType === "identifier" && typeof a === "string" && typeof b === "string") {
    return normalizeDocNo(a) === normalizeDocNo(b);
  }
  if (fieldType === "personName") {
    const sa = typeof a === "object" ? String((a as Record<string, unknown>).fullName ?? "") : String(a);
    const sb = typeof b === "object" ? String((b as Record<string, unknown>).fullName ?? "") : String(b);
    return sa.normalize("NFC").trim() === sb.normalize("NFC").trim();
  }
  if (typeof a === "string" && typeof b === "string") {
    return a.normalize("NFKC").trim() === b.normalize("NFKC").trim();
  }
  const na = extractNumericValue(a);
  const nb = extractNumericValue(b);
  if (na !== null && nb !== null) return na === nb;
  return JSON.stringify(a) === JSON.stringify(b);
}

function compareTwoValues(a: unknown, b: unknown, fieldType?: ExtendedFieldType): number | null {
  if (a === null || a === undefined || b === null || b === undefined) return null;

  if (fieldType === "money") {
    const ma = extractComparableMoney(a);
    const mb = extractComparableMoney(b, ma?.currency);
    if (!ma || !mb || ma.currency !== mb.currency || ma.scale !== mb.scale) return null;
    return ma.minorUnits === mb.minorUnits ? 0 : ma.minorUnits < mb.minorUnits ? -1 : 1;
  }

  if (typeof a === "string" && typeof b === "string") {
    const ta = a.trim();
    const tb = b.trim();
    if (isStrictIsoDate(ta) && isStrictIsoDate(tb)) {
      return ta === tb ? 0 : ta < tb ? -1 : 1;
    }
    if (isStrictIsoTime(ta) && isStrictIsoTime(tb)) {
      const pa = ta.length === 5 ? `${ta}:00` : ta;
      const pb = tb.length === 5 ? `${tb}:00` : tb;
      return pa === pb ? 0 : pa < pb ? -1 : 1;
    }
  }

  const na = extractNumericValue(a);
  const nb = extractNumericValue(b);
  if (na !== null && nb !== null) {
    return na === nb ? 0 : na < nb ? -1 : 1;
  }

  if (typeof a === "string" && typeof b === "string") {
    const sa = a.normalize("NFKC").trim();
    const sb = b.normalize("NFKC").trim();
    return sa === sb ? 0 : sa < sb ? -1 : 1;
  }

  return null;
}

function applyCompareOp(cmp: number | null, op: "eq" | "neq" | "lt" | "lte" | "gt" | "gte"): boolean {
  if (cmp === null) return false;
  switch (op) {
    case "eq":
      return cmp === 0;
    case "neq":
      return cmp !== 0;
    case "lt":
      return cmp < 0;
    case "lte":
      return cmp <= 0;
    case "gt":
      return cmp > 0;
    case "gte":
      return cmp >= 0;
  }
}

// ---------------------------------------------------------------------------
// 5. Declarative Condition Evaluator (All 26 Operators, Anti-DoS Limits)
// ---------------------------------------------------------------------------

interface EvalBudget {
  steps: number;
  readonly maxSteps: number;
  readonly maxDepth: number;
}

interface ConditionEvalContext {
  readonly values: Readonly<Record<string, unknown>>;
  readonly fieldIndex: Map<string, IndexedFieldEntry>;
  readonly hiddenPaths: ReadonlySet<string>;
  readonly resolveFile?: (fieldPath: string, fileId: string) => FileFieldValue | undefined;
  readonly budget: EvalBudget;
  readonly activeIndex?: number;
}

function substituteWildcardIndex(path: string | undefined, idx: number | undefined): string | undefined {
  if (!path || idx === undefined) return path;
  return path.replace(/\[\*\]/, `[${idx}]`);
}

function isPathHidden(path: string, hiddenPaths: ReadonlySet<string>): boolean {
  const sp = toSchemaPath(path);
  if (hiddenPaths.has(path) || hiddenPaths.has(sp)) return true;
  // Check ancestor paths
  let dot = sp.lastIndexOf(".");
  while (dot > 0) {
    const parent = sp.slice(0, dot).replace(/\[\*\]$/, "");
    if (hiddenPaths.has(parent)) return true;
    dot = sp.lastIndexOf(".", dot - 1);
  }
  return false;
}

function resolveFileDescriptor(
  raw: unknown,
  path: string,
  ctx: ConditionEvalContext,
): FileFieldValue | undefined {
  if (typeof raw === "string") {
    return ctx.resolveFile?.(path, raw.trim());
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.fileName === "string" && typeof obj.mediaType === "string" && typeof obj.sizeBytes === "number") {
      return obj as unknown as FileFieldValue;
    }
  }
  return undefined;
}

function computeExactSum(
  node: DeclarativeConditionNode,
  ctx: ConditionEvalContext,
): { kind: "money"; money: NormalizedMoneyValue } | { kind: "decimal"; scaled: bigint; scale: number } | null {
  const rawItems: { val: unknown; field?: FormFieldSpec }[] = [];

  if (node.fieldPath) {
    const sp = toSchemaPath(node.fieldPath);
    const entry = ctx.fieldIndex.get(sp);
    if (node.fieldPath.includes("[*]")) {
      for (const hit of getValuesAtWildcardPath(ctx.values, node.fieldPath)) {
        if (!isPathHidden(hit.concretePath, ctx.hiddenPaths) && hit.value !== undefined && hit.value !== null) {
          rawItems.push({ val: hit.value, field: entry?.field });
        }
      }
    } else if (!isPathHidden(node.fieldPath, ctx.hiddenPaths)) {
      const v = getValueAtPath(ctx.values, node.fieldPath);
      if (v !== undefined && v !== null) rawItems.push({ val: v, field: entry?.field });
    }
  } else if (Array.isArray(node.values)) {
    for (const p of node.values) {
      if (typeof p !== "string") continue;
      if (isPathHidden(p, ctx.hiddenPaths)) continue;
      const entry = ctx.fieldIndex.get(toSchemaPath(p));
      if (p.includes("[*]")) {
        for (const hit of getValuesAtWildcardPath(ctx.values, p)) {
          if (hit.value !== undefined && hit.value !== null) {
            rawItems.push({ val: hit.value, field: entry?.field });
          }
        }
      } else {
        const v = getValueAtPath(ctx.values, p);
        if (v !== undefined && v !== null) rawItems.push({ val: v, field: entry?.field });
      }
    }
  }

  if (rawItems.length === 0) {
    return { kind: "decimal", scaled: 0n, scale: 6 };
  }

  const isMoney = rawItems.some(
    (item) =>
      item.field?.type === "money" ||
      (typeof item.val === "object" &&
        item.val !== null &&
        "currency" in (item.val as Record<string, unknown>)),
  );

  if (isMoney) {
    const monies: NormalizedMoneyValue[] = [];
    for (const item of rawItems) {
      const m = extractComparableMoney(item.val, item.field?.currencyCode);
      if (!m) return null;
      monies.push(m);
    }
    const summed = sumMoneyValues(monies);
    if (!summed) return null;
    return { kind: "money", money: summed };
  }

  const scale = 6;
  let total = 0n;
  for (const item of rawItems) {
    const scaled = parseDecimalToScaledBigInt(item.val, scale);
    if (scaled === null) return null;
    total += scaled;
  }
  return { kind: "decimal", scaled: total, scale };
}

function evalNode(
  node: DeclarativeConditionNode,
  ctx: ConditionEvalContext,
  depth: number,
  defaultTargetPath?: string,
): boolean {
  if (depth > ctx.budget.maxDepth) {
    throw new DomainError("RULE_EVALUATION_LIMIT_EXCEEDED", {
      message: `Rule evaluation exceeded max depth ${ctx.budget.maxDepth}.`,
    });
  }
  ctx.budget.steps += 1;
  if (ctx.budget.steps > ctx.budget.maxSteps) {
    throw new DomainError("RULE_EVALUATION_LIMIT_EXCEEDED", {
      message: `Rule evaluation exceeded max step budget ${ctx.budget.maxSteps}.`,
    });
  }

  const rawPath = substituteWildcardIndex(node.fieldPath ?? defaultTargetPath, ctx.activeIndex);
  const comparePath = substituteWildcardIndex(node.compareToFieldPath, ctx.activeIndex);
  const fieldEntry = rawPath ? ctx.fieldIndex.get(toSchemaPath(rawPath)) : undefined;
  const fieldType = fieldEntry?.field.type;
  const val = rawPath && !isPathHidden(rawPath, ctx.hiddenPaths) ? getValueAtPath(ctx.values, rawPath) : undefined;
  const compareVal =
    comparePath && !isPathHidden(comparePath, ctx.hiddenPaths)
      ? getValueAtPath(ctx.values, comparePath)
      : node.value;

  switch (node.op) {
    case "allOf":
      return (node.children ?? []).every((child) => evalNode(child, ctx, depth + 1, defaultTargetPath));

    case "anyOf":
      return (node.children ?? []).some((child) => evalNode(child, ctx, depth + 1, defaultTargetPath));

    case "not":
      return node.children && node.children[0]
        ? !evalNode(node.children[0], ctx, depth + 1, defaultTargetPath)
        : false;

    case "required": {
      if (!rawPath) return false;
      const stubField = fieldEntry?.field ?? { type: "text" as ExtendedFieldType };
      return !isFieldValueEmpty(stubField, val);
    }

    case "requiredIf": {
      const condHolds =
        node.children && node.children.length > 0
          ? node.children.every((c) => evalNode(c, ctx, depth + 1, defaultTargetPath))
          : canonicalComparableEqual(val, node.value, fieldType);
      if (!condHolds) return true;
      const targetPath = substituteWildcardIndex(defaultTargetPath, ctx.activeIndex);
      if (!targetPath) return true;
      const targetEntry = ctx.fieldIndex.get(toSchemaPath(targetPath));
      const targetVal = getValueAtPath(ctx.values, targetPath);
      return !isFieldValueEmpty(targetEntry?.field ?? { type: "text" }, targetVal);
    }

    case "visibleIf":
    case "enabledIf": {
      if (node.children && node.children.length > 0) {
        return node.children.every((c) => evalNode(c, ctx, depth + 1, defaultTargetPath));
      }
      if (node.value !== undefined) {
        return canonicalComparableEqual(val, node.value, fieldType);
      }
      if (node.values !== undefined) {
        return node.values.some((v) => canonicalComparableEqual(val, v, fieldType));
      }
      return Boolean(val);
    }

    case "equals":
      return canonicalComparableEqual(val, compareVal, fieldType);

    case "notEquals":
      return !canonicalComparableEqual(val, compareVal, fieldType);

    case "enum":
      return Array.isArray(node.values) && node.values.some((v) => canonicalComparableEqual(val, v, fieldType));

    case "contains": {
      if (typeof val === "string") {
        if (typeof compareVal === "string") return val.includes(compareVal);
        if (Array.isArray(node.values)) {
          return node.values.some((v) => typeof v === "string" && val.includes(v));
        }
        return false;
      }
      if (Array.isArray(val)) {
        if (compareVal !== undefined) {
          return val.some((item) => canonicalComparableEqual(item, compareVal));
        }
        if (Array.isArray(node.values)) {
          return node.values.every((needle) => val.some((item) => canonicalComparableEqual(item, needle)));
        }
      }
      return false;
    }

    case "min": {
      const threshold = node.min ?? (typeof node.value === "number" ? node.value : undefined);
      if (threshold === undefined) return true;
      const n = extractNumericValue(val);
      return n !== null && n >= threshold;
    }

    case "max": {
      const threshold = node.max ?? (typeof node.value === "number" ? node.value : undefined);
      if (threshold === undefined) return true;
      const n = extractNumericValue(val);
      return n !== null && n <= threshold;
    }

    case "minLength": {
      const minLen = node.min ?? (typeof node.value === "number" ? node.value : undefined);
      if (minLen === undefined) return true;
      if (typeof val === "string") return [...val].length >= minLen;
      if (Array.isArray(val)) return val.length >= minLen;
      return false;
    }

    case "maxLength": {
      const maxLen = node.max ?? (typeof node.value === "number" ? node.value : undefined);
      if (maxLen === undefined) return true;
      if (typeof val === "string") return [...val].length <= maxLen;
      if (Array.isArray(val)) return val.length <= maxLen;
      return false;
    }

    case "pattern": {
      if (typeof val !== "string" || typeof node.pattern !== "string") return false;
      return testSafeDeclarativePattern(node.pattern, val);
    }

    case "before": {
      const cmp = compareTwoValues(val, compareVal, fieldType);
      return cmp !== null && cmp < 0;
    }

    case "after": {
      const cmp = compareTwoValues(val, compareVal, fieldType);
      return cmp !== null && cmp > 0;
    }

    case "dateRange": {
      if (val && typeof val === "object" && !Array.isArray(val)) {
        const dr = val as Record<string, unknown>;
        const start = typeof dr.start === "string" ? dr.start.trim() : "";
        const end = typeof dr.end === "string" ? dr.end.trim() : "";
        if (!isStrictIsoDate(start) || !isStrictIsoDate(end) || start > end) return false;
        if (node.value && typeof node.value === "object" && !Array.isArray(node.value)) {
          const bounds = node.value as Record<string, unknown>;
          if (typeof bounds.start === "string" && start < bounds.start) return false;
          if (typeof bounds.end === "string" && end > bounds.end) return false;
        }
        return true;
      }
      if (typeof val === "string" && isStrictIsoDate(val.trim())) {
        const d = val.trim();
        if (node.value && typeof node.value === "object" && !Array.isArray(node.value)) {
          const bounds = node.value as Record<string, unknown>;
          if (typeof bounds.start === "string" && d < bounds.start) return false;
          if (typeof bounds.end === "string" && d > bounds.end) return false;
          return true;
        }
      }
      return false;
    }

    case "sum": {
      const sumRes = computeExactSum(node, ctx);
      if (!sumRes) return false;
      const op = node.compareOp ?? "eq";

      if (sumRes.kind === "money") {
        const target = compareVal;
        if (target !== undefined) {
          const targetMoney = extractComparableMoney(target, sumRes.money.currency);
          if (!targetMoney || targetMoney.currency !== sumRes.money.currency || targetMoney.scale !== sumRes.money.scale) {
            return false;
          }
          const cmp =
            sumRes.money.minorUnits === targetMoney.minorUnits
              ? 0
              : sumRes.money.minorUnits < targetMoney.minorUnits
                ? -1
                : 1;
          return applyCompareOp(cmp, op);
        }
        const sumNum = Number(sumRes.money.amount);
        if (node.min !== undefined && sumNum < node.min) return false;
        if (node.max !== undefined && sumNum > node.max) return false;
        return true;
      }

      if (compareVal !== undefined) {
        const targetScaled = parseDecimalToScaledBigInt(compareVal, sumRes.scale);
        if (targetScaled === null) return false;
        const cmp =
          sumRes.scaled === targetScaled ? 0 : sumRes.scaled < targetScaled ? -1 : 1;
        return applyCompareOp(cmp, op);
      }
      const sumNum = Number(formatScaledBigInt(sumRes.scaled, sumRes.scale));
      if (node.min !== undefined && sumNum < node.min) return false;
      if (node.max !== undefined && sumNum > node.max) return false;
      return true;
    }

    case "compare": {
      const op = node.compareOp ?? "eq";
      const cmp = compareTwoValues(val, compareVal, fieldType);
      return applyCompareOp(cmp, op);
    }

    case "fileRequired": {
      if (!rawPath) return false;
      if (val === undefined || val === null || val === "") return false;
      const desc = resolveFileDescriptor(val, rawPath, ctx);
      if (typeof val === "string" && !ctx.resolveFile) return val.trim().length > 0;
      if (!desc) return false;
      return desc.scanStatus !== "REJECTED" && desc.scanStatus !== "PENDING" && desc.scanStatus !== "UNAVAILABLE";
    }

    case "fileType": {
      if (!rawPath) return false;
      const desc = resolveFileDescriptor(val, rawPath, ctx);
      if (!desc) return false;
      const allowed = (node.values ?? []).map((v) => String(v).toLowerCase());
      return allowed.includes(desc.mediaType.toLowerCase());
    }

    case "fileSize": {
      if (!rawPath) return false;
      const desc = resolveFileDescriptor(val, rawPath, ctx);
      if (!desc) return false;
      if (node.min !== undefined && desc.sizeBytes < node.min) return false;
      if (node.max !== undefined && desc.sizeBytes > node.max) return false;
      return true;
    }

    case "groupMinItems": {
      const min = node.min ?? 0;
      return Array.isArray(val) && val.length >= min;
    }

    case "groupMaxItems": {
      const max = node.max ?? Number.MAX_SAFE_INTEGER;
      return Array.isArray(val) && val.length <= max;
    }
  }
}

// ---------------------------------------------------------------------------
// 6. Full Deterministic Form Evaluation Engine
// ---------------------------------------------------------------------------

export interface EvaluateFormOptions {
  readonly locale?: DomainLocale;
  readonly resolveFile?: (fieldPath: string, fileId: string) => FileFieldValue | undefined;
  readonly strictReadonlyValues?: Readonly<Record<string, unknown>>;
  readonly maxDepth?: number;
  readonly maxEvalSteps?: number;
}

export interface FormEvaluationResult {
  readonly passed: boolean;
  readonly locale: DomainLocale;
  readonly issues: readonly UnifiedValidationIssue[];
  readonly visiblePaths: readonly string[];
  readonly hiddenPaths: readonly string[];
  readonly disabledPaths: readonly string[];
  readonly calculatedValues: Readonly<Record<string, unknown>>;
  /**
   * Canonical normalized values with ALL hidden fields completely stripped.
   * Safe for formal submission snapshots (TH-007 / EX-07).
   */
  readonly sanitizedOutput: Readonly<Record<string, unknown>>;
  /**
   * All visible fields that passed validation are preserved intact even when other fields fail.
   */
  readonly preservedValidValues: Readonly<Record<string, unknown>>;
  readonly graphAnalysis: RuleGraphAnalysis;
}

function evaluateCalculatedField(
  field: FormFieldSpec,
  values: Readonly<Record<string, unknown>>,
  fieldIndex: Map<string, IndexedFieldEntry>,
  hiddenPaths: ReadonlySet<string>,
): unknown {
  const expr = field.calculationExpr;
  if (!expr) return null;

  const collected: { val: unknown; field?: FormFieldSpec }[] = [];
  for (const src of expr.sourcePaths) {
    if (isPathHidden(src, hiddenPaths)) continue;
    const entry = fieldIndex.get(toSchemaPath(src));
    if (src.includes("[*]")) {
      for (const hit of getValuesAtWildcardPath(values, src)) {
        if (!isPathHidden(hit.concretePath, hiddenPaths) && hit.value !== undefined && hit.value !== null) {
          collected.push({ val: hit.value, field: entry?.field });
        }
      }
    } else {
      const v = getValueAtPath(values, src);
      if (v !== undefined && v !== null) collected.push({ val: v, field: entry?.field });
    }
  }

  if (expr.op === "count") {
    return collected.length;
  }
  if (expr.op === "concat") {
    return collected
      .map((item) => {
        if (item.val && typeof item.val === "object" && "fullName" in (item.val as Record<string, unknown>)) {
          return String((item.val as Record<string, unknown>).fullName ?? "");
        }
        return String(item.val);
      })
      .filter((s) => s.length > 0)
      .join(" ");
  }
  if (expr.op === "sum") {
    const isMoney =
      Boolean(field.currencyCode) ||
      collected.some(
        (c) =>
          c.field?.type === "money" ||
          (typeof c.val === "object" && c.val !== null && "currency" in (c.val as Record<string, unknown>)),
      );
    if (isMoney) {
      const currency = field.currencyCode ?? "USD";
      const scale = field.precision ?? getCurrencyScale(currency) ?? 2;
      if (collected.length === 0) {
        return {
          amount: formatScaledBigInt(0n, scale),
          currency,
          minorUnits: 0,
          scale,
        } satisfies NormalizedMoneyValue;
      }
      const monies: NormalizedMoneyValue[] = [];
      for (const item of collected) {
        const m = extractComparableMoney(item.val, item.field?.currencyCode ?? currency);
        if (!m) return null;
        monies.push(m);
      }
      return sumMoneyValues(monies);
    }
    const scale = field.precision ?? 6;
    let total = 0n;
    for (const item of collected) {
      const s = parseDecimalToScaledBigInt(item.val, scale);
      if (s === null) return null;
      total += s;
    }
    return Number(formatScaledBigInt(total, scale));
  }
  return null;
}

function defaultMessageKeyForRule(rule: ValidationRuleSpec): string {
  if (rule.messageKey) return rule.messageKey;
  if (rule.condition.op === "sum") return "validation.sum_mismatch";
  if (rule.condition.op === "fileRequired") return "validation.attachment_required";
  if (rule.condition.op === "pattern") return "validation.pattern_mismatch";
  return "validation.rule_failed";
}

function getFieldDisplayName(
  fieldPath: string,
  fieldIndex: Map<string, IndexedFieldEntry>,
  locale: DomainLocale,
): string {
  const entry = fieldIndex.get(toSchemaPath(fieldPath));
  if (!entry) return fieldPath;
  const resolved = resolveLocalizedText(entry.field.label, locale, DOMAIN_DEFAULT_LOCALE).text;
  return resolved || fieldPath;
}

/**
 * Evaluates a FormDefinitionSpec deterministically against raw input values.
 */
export function evaluateForm(
  definition: FormDefinitionSpec,
  rawValues: Readonly<Record<string, unknown>>,
  options: EvaluateFormOptions = {},
): FormEvaluationResult {
  const locale = options.locale ?? definition.defaultLocale ?? DOMAIN_DEFAULT_LOCALE;
  const graphAnalysis = analyzeFormDefinition(definition, locale);
  const fieldIndex = buildFieldIndex(definition);

  if (!graphAnalysis.valid) {
    return {
      passed: false,
      locale,
      issues: graphAnalysis.issues,
      visiblePaths: [],
      hiddenPaths: [],
      disabledPaths: [],
      calculatedValues: {},
      sanitizedOutput: {},
      preservedValidValues: {},
      graphAnalysis,
    };
  }

  const budget: EvalBudget = {
    steps: 0,
    maxSteps: options.maxEvalSteps ?? DEFAULT_MAX_EVAL_STEPS,
    maxDepth: options.maxDepth ?? DEFAULT_MAX_DEPTH,
  };

  const workingValues: Record<string, unknown> = structuredClone(rawValues);
  const hiddenPaths = new Set<string>();
  const disabledPaths = new Set<string>();

  // Step 1: Evaluate visibility rules in deterministic topological order
  const visRuleByTarget = new Map<string, DeclarativeConditionNode[]>();
  for (const vr of definition.visibilityRules) {
    const t = toSchemaPath(vr.targetPath);
    const list = visRuleByTarget.get(t) ?? [];
    list.push(vr.condition);
    visRuleByTarget.set(t, list);
  }
  for (const valRule of definition.validationRules) {
    if (valRule.condition.op === "visibleIf") {
      const t = toSchemaPath(valRule.targetPath);
      const list = visRuleByTarget.get(t) ?? [];
      list.push(valRule.condition);
      visRuleByTarget.set(t, list);
    }
  }

  const evalOrder = [
    ...graphAnalysis.visibilityOrder,
    ...Array.from(visRuleByTarget.keys()).filter((k) => !graphAnalysis.visibilityOrder.includes(k)),
  ];

  for (const target of evalOrder) {
    const conds = visRuleByTarget.get(target);
    if (!conds) continue;
    const condCtx: ConditionEvalContext = {
      values: workingValues,
      fieldIndex,
      hiddenPaths,
      resolveFile: options.resolveFile,
      budget,
    };
    const isVisible = conds.every((c) => evalNode(c, condCtx, 0, target));
    if (!isVisible) {
      hiddenPaths.add(target);
      // Hide all descendant fields of a hidden composite/group/step
      for (const path of fieldIndex.keys()) {
        if (path.startsWith(`${target}.`) || path.startsWith(`${target}[*].`)) {
          hiddenPaths.add(path);
        }
      }
    }
  }

  // Step 2: Evaluate enabledIf rules
  for (const valRule of definition.validationRules) {
    if (valRule.condition.op !== "enabledIf") continue;
    const t = toSchemaPath(valRule.targetPath);
    if (isPathHidden(t, hiddenPaths)) continue;
    const condCtx: ConditionEvalContext = {
      values: workingValues,
      fieldIndex,
      hiddenPaths,
      resolveFile: options.resolveFile,
      budget,
    };
    const enabled = evalNode(valRule.condition, condCtx, 0, t);
    if (!enabled) {
      disabledPaths.add(t);
    }
  }

  // Step 3: Evaluate calculated fields in topological order
  const calculatedValues: Record<string, unknown> = {};
  const calcPaths = [
    ...graphAnalysis.calculationOrder,
    ...Array.from(fieldIndex.keys()).filter(
      (k) => fieldIndex.get(k)?.field.type === "calculated" && !graphAnalysis.calculationOrder.includes(k),
    ),
  ];
  for (const path of calcPaths) {
    const entry = fieldIndex.get(path);
    if (!entry || entry.field.type !== "calculated") continue;
    if (isPathHidden(path, hiddenPaths)) continue;
    const computed = evaluateCalculatedField(entry.field, workingValues, fieldIndex, hiddenPaths);
    calculatedValues[path] = computed;
    setTopLevelOrNestedPath(workingValues, path, computed);
  }

  // Step 4: Evaluate dynamic field branches
  const resolvedDynamicBranches = new Map<string, DynamicFieldBranch>();
  for (const [path, entry] of fieldIndex.entries()) {
    if (entry.field.type !== "dynamic" || !entry.field.dynamicBranches || isPathHidden(path, hiddenPaths)) {
      continue;
    }
    const condCtx: ConditionEvalContext = {
      values: workingValues,
      fieldIndex,
      hiddenPaths,
      resolveFile: options.resolveFile,
      budget,
    };
    for (const branch of entry.field.dynamicBranches) {
      if (evalNode(branch.when, condCtx, 0, path)) {
        resolvedDynamicBranches.set(path, branch);
        break;
      }
    }
  }

  // Step 5: Compute conditionally required paths (requirementRules)
  const requiredByRule = new Set<string>();
  for (const rr of definition.requirementRules) {
    const t = toSchemaPath(rr.targetPath);
    if (isPathHidden(t, hiddenPaths)) continue;
    const condCtx: ConditionEvalContext = {
      values: workingValues,
      fieldIndex,
      hiddenPaths,
      resolveFile: options.resolveFile,
      budget,
    };
    if (evalNode(rr.condition, condCtx, 0, t)) {
      requiredByRule.add(t);
    }
  }

  // Step 6: Validate & normalize all visible top-level fields, stripping hidden fields completely
  const issues: UnifiedValidationIssue[] = [];
  const sanitizedOutput: Record<string, unknown> = {};
  const preservedValidValues: Record<string, unknown> = {};
  const visiblePaths: string[] = [];

  const sectionByKey = new Map<string, string>();
  for (const sec of definition.sections) {
    for (const k of sec.fieldKeys) {
      sectionByKey.set(k, sec.sectionId);
    }
  }

  for (const field of definition.fields) {
    const path = field.key;
    if (isPathHidden(path, hiddenPaths)) {
      // Hidden fields NEVER trigger validation and NEVER appear in sanitizedOutput!
      continue;
    }
    visiblePaths.push(path);
    const sectionId = field.sectionId ?? sectionByKey.get(field.key);
    const rawVal = workingValues[field.key];
    const dynBranch = resolvedDynamicBranches.get(path);
    const isReq = Boolean(field.required || dynBranch?.required || requiredByRule.has(path));

    if (field.type === "calculated") {
      sanitizedOutput[field.key] = workingValues[field.key];
      preservedValidValues[field.key] = workingValues[field.key];
      continue;
    }

    if (isFieldValueEmpty(field, rawVal)) {
      if (isReq) {
        const isFile = field.type === "file" || field.type === "image" || field.type === "attachment";
        const isDecl = field.type === "declaration";
        issues.push(
          localizeValidationIssue(
            {
              errorCode: isDecl ? "DECLARATION_REQUIRED" : isFile ? "ATTACHMENT_REQUIRED" : "MISSING",
              fieldPath: path,
              sectionId,
              severity: isDecl ? "NEEDS_CONFIRMATION" : isFile ? "NEEDS_ATTACHMENT" : "ERROR",
              messageKey: isDecl
                ? "validation.declaration_required"
                : isFile
                  ? "validation.attachment_required"
                  : "validation.required",
              messageParams: { field: getFieldDisplayName(path, fieldIndex, locale) },
              reason: "",
              suggestedAction: "",
              blocking: true,
            },
            locale,
          ),
        );
      }
      continue;
    }

    const effectiveField: FormFieldSpec = {
      ...field,
      required: isReq,
      // Filter out hidden child fields and propagate conditional requiredness onto children
      children: field.children
        ?.filter((child) => {
          const childSchemaPath =
            field.type === "group" ? `${path}[*].${child.key}` : `${path}.${child.key}`;
          return !isPathHidden(childSchemaPath, hiddenPaths);
        })
        .map((child) => {
          const childSchemaPath =
            field.type === "group" ? `${path}[*].${child.key}` : `${path}.${child.key}`;
          return requiredByRule.has(childSchemaPath) ? { ...child, required: true } : child;
        }),
    };

    const res = evaluateFieldValue(effectiveField, rawVal, path, {
      locale,
      sectionId,
      resolveFile: options.resolveFile,
      strictReadonlyValues: options.strictReadonlyValues,
      resolveDynamicBranch: (f, p) =>
        resolvedDynamicBranches.get(toSchemaPath(p)) ?? resolvedDynamicBranches.get(f.key),
    });

    workingValues[field.key] = res.normalized;
    sanitizedOutput[field.key] = res.normalized;
    if (res.issues.length === 0) {
      preservedValidValues[field.key] = res.normalized;
    } else {
      issues.push(...res.issues);
    }
  }

  // Step 7: Evaluate AttachmentRequirements (with requiredWhen)
  for (const attReq of definition.attachmentRequirements) {
    const path = toSchemaPath(attReq.fieldPath);
    if (isPathHidden(path, hiddenPaths)) continue;

    const condCtx: ConditionEvalContext = {
      values: workingValues,
      fieldIndex,
      hiddenPaths,
      resolveFile: options.resolveFile,
      budget,
    };
    const isRequiredNow =
      attReq.required ||
      (attReq.requiredWhen !== undefined && evalNode(attReq.requiredWhen, condCtx, 0, path));

    const val = getValueAtPath(workingValues, attReq.fieldPath);
    const labelText =
      resolveLocalizedText(attReq.label, locale, DOMAIN_DEFAULT_LOCALE).text || attReq.fieldPath;

    if (val === undefined || val === null || val === "") {
      if (isRequiredNow && !issues.some((i) => i.fieldPath === attReq.fieldPath)) {
        issues.push(
          localizeValidationIssue(
            {
              errorCode: "ATTACHMENT_REQUIRED",
              fieldPath: attReq.fieldPath,
              sectionId: fieldIndex.get(path)?.sectionId,
              severity: "NEEDS_ATTACHMENT",
              messageKey: "validation.attachment_required",
              messageParams: { field: labelText },
              reason: "",
              suggestedAction: "",
              blocking: true,
            },
            locale,
          ),
        );
      }
      continue;
    }

    const desc = resolveFileDescriptor(val, attReq.fieldPath, condCtx);
    if (desc) {
      if (
        attReq.acceptedMediaTypes.length > 0 &&
        !attReq.acceptedMediaTypes.includes(desc.mediaType)
      ) {
        issues.push(
          localizeValidationIssue(
            {
              errorCode: "UNSUPPORTED_MEDIA_TYPE",
              fieldPath: attReq.fieldPath,
              sectionId: fieldIndex.get(path)?.sectionId,
              severity: "NEEDS_ATTACHMENT",
              messageKey: "validation.invalid_file",
              messageParams: { field: labelText },
              reason: "",
              suggestedAction: "",
              blocking: true,
            },
            locale,
          ),
        );
      }
      if (desc.sizeBytes > attReq.maxBytes) {
        issues.push(
          localizeValidationIssue(
            {
              errorCode: "PAYLOAD_TOO_LARGE",
              fieldPath: attReq.fieldPath,
              sectionId: fieldIndex.get(path)?.sectionId,
              severity: "NEEDS_ATTACHMENT",
              messageKey: "validation.invalid_file",
              messageParams: { field: labelText },
              reason: "",
              suggestedAction: "",
              blocking: true,
            },
            locale,
          ),
        );
      }
    }
  }

  // Step 8: Evaluate Declarative ValidationRules (cross-field, per-row wildcard, pairwise uniqueness, sum)
  for (const rule of definition.validationRules) {
    if (rule.condition.op === "visibleIf" || rule.condition.op === "enabledIf") {
      continue;
    }
    const targetSchemaPath = toSchemaPath(rule.targetPath);
    if (isPathHidden(targetSchemaPath, hiddenPaths)) continue;

    // Special case: pairwise uniqueness across repeated group items when
    // `notEquals` compares a wildcard path with itself (e.g., expenseItems[*].receiptNumber)
    if (
      rule.condition.op === "notEquals" &&
      rule.condition.fieldPath &&
      rule.condition.fieldPath === rule.condition.compareToFieldPath &&
      rule.condition.fieldPath.includes("[*]")
    ) {
      const hits = getValuesAtWildcardPath(workingValues, rule.condition.fieldPath);
      const seen = new Map<string, string>();
      const fieldType = fieldIndex.get(toSchemaPath(rule.condition.fieldPath))?.field.type;
      for (const hit of hits) {
        if (hit.value === undefined || hit.value === null || hit.value === "") continue;
        const normKey =
          fieldType === "identifier" && typeof hit.value === "string"
            ? normalizeDocNo(hit.value)
            : typeof hit.value === "string"
              ? hit.value.normalize("NFKC").trim()
              : JSON.stringify(hit.value);
        if (seen.has(normKey)) {
          const sev = rule.severity ?? "ERROR";
          issues.push(
            localizeValidationIssue(
              {
                errorCode: rule.errorCode,
                fieldPath: hit.concretePath,
                sectionId: rule.sectionId ?? fieldIndex.get(targetSchemaPath)?.sectionId,
                severity: sev,
                messageKey: defaultMessageKeyForRule(rule),
                messageParams: {
                  field: hit.concretePath,
                  code: rule.errorCode,
                },
                reason: "",
                suggestedAction: "",
                blocking: sev === "ERROR" || sev === "NEEDS_ATTACHMENT" || sev === "NEEDS_CONFIRMATION",
              },
              locale,
            ),
          );
          delete preservedValidValues[hit.concretePath.split("[")[0]!];
        } else {
          seen.set(normKey, hit.concretePath);
        }
      }
      continue;
    }

    // Per-row wildcard expansion (except `sum` which aggregates all items)
    if (rule.targetPath.includes("[*]") && rule.condition.op !== "sum") {
      const groupKey = rule.targetPath.slice(0, rule.targetPath.indexOf("[*]"));
      const groupVal = getValueAtPath(workingValues, groupKey);
      if (!Array.isArray(groupVal)) continue;

      for (let i = 0; i < groupVal.length; i++) {
        const concreteTarget = rule.targetPath.replace(/\[\*\]/, `[${i}]`);
        const concreteTargetVal = getValueAtPath(workingValues, concreteTarget);
        if (
          rule.condition.op !== "required" &&
          rule.condition.op !== "requiredIf" &&
          rule.condition.op !== "fileRequired" &&
          (concreteTargetVal === undefined || concreteTargetVal === null || concreteTargetVal === "")
        ) {
          continue;
        }
        const condCtx: ConditionEvalContext = {
          values: workingValues,
          fieldIndex,
          hiddenPaths,
          resolveFile: options.resolveFile,
          budget,
          activeIndex: i,
        };
        const ok = evalNode(rule.condition, condCtx, 0, concreteTarget);
        if (!ok) {
          const sev = rule.severity ?? "ERROR";
          issues.push(
            localizeValidationIssue(
              {
                errorCode: rule.errorCode,
                fieldPath: concreteTarget,
                sectionId: rule.sectionId ?? fieldIndex.get(targetSchemaPath)?.sectionId,
                severity: sev,
                messageKey: defaultMessageKeyForRule(rule),
                messageParams: {
                  field: concreteTarget,
                  code: rule.errorCode,
                },
                reason: "",
                suggestedAction: "",
                blocking: sev === "ERROR" || sev === "NEEDS_ATTACHMENT" || sev === "NEEDS_CONFIRMATION",
              },
              locale,
            ),
          );
          delete preservedValidValues[groupKey];
        }
      }
      continue;
    }

    const condCtx: ConditionEvalContext = {
      values: workingValues,
      fieldIndex,
      hiddenPaths,
      resolveFile: options.resolveFile,
      budget,
    };

    // Skip non-requiredness cross-field validation if target value is empty and already flagged as MISSING
    const targetVal = getValueAtPath(workingValues, rule.targetPath);
    if (
      rule.condition.op !== "required" &&
      rule.condition.op !== "requiredIf" &&
      rule.condition.op !== "fileRequired" &&
      rule.condition.op !== "groupMinItems" &&
      rule.condition.op !== "sum" &&
      (targetVal === undefined || targetVal === null || targetVal === "")
    ) {
      continue;
    }

    const ok = evalNode(rule.condition, condCtx, 0, rule.targetPath);
    if (!ok) {
      const sev =
        rule.severity ??
        (rule.condition.op === "fileRequired" ? "NEEDS_ATTACHMENT" : "ERROR");
      issues.push(
        localizeValidationIssue(
          {
            errorCode: rule.errorCode,
            fieldPath: rule.targetPath,
            sectionId: rule.sectionId ?? fieldIndex.get(targetSchemaPath)?.sectionId,
            severity: sev,
            messageKey: defaultMessageKeyForRule(rule),
            messageParams: {
              field: getFieldDisplayName(rule.targetPath, fieldIndex, locale),
              code: rule.errorCode,
            },
            reason: "",
            suggestedAction: "",
            blocking: sev === "ERROR" || sev === "NEEDS_ATTACHMENT" || sev === "NEEDS_CONFIRMATION",
          },
          locale,
        ),
      );
      const topKey = rule.targetPath.split(/[.[]/)[0];
      if (topKey) {
        delete preservedValidValues[topKey];
      }
    }
  }

  const passed = issues.every((i) => !i.blocking);

  return {
    passed,
    locale,
    issues,
    visiblePaths,
    hiddenPaths: Array.from(hiddenPaths).sort(),
    disabledPaths: Array.from(disabledPaths).sort(),
    calculatedValues,
    sanitizedOutput,
    preservedValidValues,
    graphAnalysis,
  };
}

/**
 * Convenience helper to strip all hidden fields from raw values given a FormDefinitionSpec.
 */
export function stripHiddenFields(
  definition: FormDefinitionSpec,
  rawValues: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return { ...evaluateForm(definition, rawValues).sanitizedOutput };
}

export function isDeclarativeRuleOp(value: unknown): value is DeclarativeRuleOp {
  return typeof value === "string" && VALID_RULE_OPS.has(value);
}
