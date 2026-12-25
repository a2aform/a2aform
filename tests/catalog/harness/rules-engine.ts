/**
 * Declarative form rule evaluator, cycle detector, hidden-field sanitizer,
 * version diff analyzer, and 4-locale translation gate used by G08 harness tests
 * (TH-006..TH-012, EX-07). Strictly declarative; zero eval / new Function.
 */
import {
  SUPPORTED_LOCALES,
  type DeclarativeConditionNode,
  type FormDefinitionSpec,
  type FormFieldSpec,
  type Locale,
  type LocalizedText,
  type UnifiedValidationIssue,
  type VersionDiffItem,
  type VersionDiffReport,
} from "../../../packages/contracts/src/index.ts";

export interface CycleCheckResult {
  readonly hasCycle: boolean;
  readonly cycleFields: readonly string[];
}

export interface TranslationAuditResult {
  readonly readyLocales: readonly Locale[];
  readonly blockedLocales: readonly { locale: Locale; missingKeys: string[] }[];
}

function collectConditionDeps(node: DeclarativeConditionNode, out: Set<string>): void {
  if (node.fieldPath) out.add(node.fieldPath);
  if (node.compareToFieldPath) out.add(node.compareToFieldPath);
  if (node.children) {
    for (const child of node.children) {
      collectConditionDeps(child, out);
    }
  }
}

/**
 * Detects circular dependencies across visibilityRules and requirementRules (TH-006).
 */
export function detectRuleCycles(definition: FormDefinitionSpec): CycleCheckResult {
  const adj = new Map<string, Set<string>>();
  const addEdge = (target: string, dep: string) => {
    let set = adj.get(target);
    if (!set) {
      set = new Set<string>();
      adj.set(target, set);
    }
    set.add(dep);
  };

  for (const rule of [...definition.visibilityRules, ...definition.requirementRules]) {
    const deps = new Set<string>();
    collectConditionDeps(rule.condition, deps);
    for (const dep of deps) {
      addEdge(rule.targetPath, dep);
    }
  }

  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const stack: string[] = [];
  const cycleSet = new Set<string>();

  const dfs = (node: string): void => {
    state.set(node, 1);
    stack.push(node);
    for (const next of adj.get(node) ?? []) {
      const st = state.get(next) ?? 0;
      if (st === 1) {
        const idx = stack.indexOf(next);
        for (let i = Math.max(0, idx); i < stack.length; i++) {
          const item = stack[i];
          if (item) cycleSet.add(item);
        }
      } else if (st === 0) {
        dfs(next);
      }
    }
    stack.pop();
    state.set(node, 2);
  };

  for (const node of adj.keys()) {
    if ((state.get(node) ?? 0) === 0) {
      dfs(node);
    }
  }

  return {
    hasCycle: cycleSet.size > 0,
    cycleFields: Array.from(cycleSet).sort(),
  };
}

export function evaluateCondition(
  node: DeclarativeConditionNode,
  values: Record<string, unknown>,
): boolean {
  const val = node.fieldPath ? values[node.fieldPath] : undefined;
  switch (node.op) {
    case "equals":
      return val === node.value;
    case "notEquals":
      return val !== node.value;
    case "contains":
      return typeof val === "string" && typeof node.value === "string"
        ? val.includes(node.value)
        : Array.isArray(val) && val.includes(node.value);
    case "enum":
      return Array.isArray(node.values) ? node.values.includes(val) : false;
    case "required":
      return val !== undefined && val !== null && String(val).trim() !== "";
    case "min":
      return typeof val === "number" && node.min !== undefined && val >= node.min;
    case "max":
      return typeof val === "number" && node.max !== undefined && val <= node.max;
    case "minLength":
      return typeof val === "string" && node.min !== undefined && val.length >= node.min;
    case "maxLength":
      return typeof val === "string" && node.max !== undefined && val.length <= node.max;
    case "pattern":
      return typeof val === "string" && typeof node.pattern === "string"
        ? new RegExp(node.pattern).test(val)
        : false;
    case "before":
    case "after":
    case "dateRange": {
      const other = node.compareToFieldPath ? values[node.compareToFieldPath] : node.value;
      if (typeof val !== "string" || typeof other !== "string") return true;
      if (node.op === "before") return val < other;
      if (node.op === "after") return val > other;
      return val <= other;
    }
    case "compare": {
      const other = node.compareToFieldPath ? values[node.compareToFieldPath] : node.value;
      if (val === undefined || other === undefined) return true;
      const a = typeof val === "number" ? val : String(val);
      const b = typeof other === "number" ? other : String(other);
      switch (node.compareOp) {
        case "eq": return a === b;
        case "neq": return a !== b;
        case "lt": return a < b;
        case "lte": return a <= b;
        case "gt": return a > b;
        case "gte": return a >= b;
        default: return a === b;
      }
    }
    case "allOf":
      return (node.children ?? []).every((c) => evaluateCondition(c, values));
    case "anyOf":
      return (node.children ?? []).some((c) => evaluateCondition(c, values));
    case "not":
      return !(node.children?.[0] ? evaluateCondition(node.children[0], values) : false);
    case "visibleIf":
    case "requiredIf":
    case "enabledIf":
      return node.children?.[0] ? evaluateCondition(node.children[0], values) : Boolean(val);
    default:
      return true;
  }
}

export function evaluateVisibility(
  definition: FormDefinitionSpec,
  values: Record<string, unknown>,
): ReadonlySet<string> {
  const hidden = new Set<string>();
  for (const rule of definition.visibilityRules) {
    if (!evaluateCondition(rule.condition, values)) {
      hidden.add(rule.targetPath);
    }
  }
  return hidden;
}

/**
 * Evaluates a form definition against candidate values, suppressing hidden fields
 * from both validation AND outbound sanitized submission payloads (TH-007, EX-07).
 */
export function evaluateFormDefinition(
  definition: FormDefinitionSpec,
  values: Record<string, unknown>,
): {
  passed: boolean;
  hiddenFields: string[];
  sanitizedValues: Record<string, unknown>;
  issues: UnifiedValidationIssue[];
} {
  const hidden = evaluateVisibility(definition, values);
  const issues: UnifiedValidationIssue[] = [];
  const sanitizedValues: Record<string, unknown> = {};

  const dynamicRequired = new Set<string>();
  for (const reqRule of definition.requirementRules) {
    if (!hidden.has(reqRule.targetPath) && evaluateCondition(reqRule.condition, values)) {
      dynamicRequired.add(reqRule.targetPath);
    }
  }

  for (const field of definition.fields) {
    if (hidden.has(field.key)) {
      continue; // Hidden fields never enter validation or outbound payload
    }
    const raw = values[field.key];
    if (raw !== undefined) {
      sanitizedValues[field.key] = raw;
    }

    const isRequired = field.required || dynamicRequired.has(field.key);
    const isEmpty =
      raw === undefined ||
      raw === null ||
      (typeof raw === "string" && raw.trim() === "") ||
      (Array.isArray(raw) && raw.length === 0);

    if (isRequired && isEmpty) {
      issues.push({
        errorCode: "MISSING_REQUIRED_FIELD",
        fieldPath: field.key,
        sectionId: field.sectionId,
        severity: "ERROR",
        messageKey: "issue.MISSING",
        reason: `Required field ${field.key} is missing.`,
        suggestedAction: `Provide a valid value for ${field.key}.`,
        blocking: true,
      });
      continue;
    }

    if (field.type === "group" && Array.isArray(raw)) {
      if (field.minItems !== undefined && raw.length < field.minItems) {
        issues.push({
          errorCode: "TOO_FEW_ITEMS",
          fieldPath: field.key,
          severity: "ERROR",
          messageKey: "issue.TOO_FEW_ITEMS",
          reason: `Group ${field.key} requires at least ${field.minItems} items.`,
          suggestedAction: `Add items to ${field.key}.`,
          blocking: true,
        });
      }
      if (field.maxItems !== undefined && raw.length > field.maxItems) {
        issues.push({
          errorCode: "TOO_MANY_ITEMS",
          fieldPath: field.key,
          severity: "ERROR",
          messageKey: "issue.TOO_MANY_ITEMS",
          reason: `Group ${field.key} allows at most ${field.maxItems} items.`,
          suggestedAction: `Remove extra items from ${field.key}.`,
          blocking: true,
        });
      }
      for (let i = 0; i < raw.length; i++) {
        const item = raw[i];
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const itemObj = item as Record<string, unknown>;
        for (const child of field.children ?? []) {
          const childVal = itemObj[child.key];
          const childEmpty =
            childVal === undefined ||
            childVal === null ||
            (typeof childVal === "string" && childVal.trim() === "");
          if (child.required && childEmpty) {
            issues.push({
              errorCode: "MISSING_REQUIRED_FIELD",
              fieldPath: `${field.key}[${i}].${child.key}`,
              severity: "ERROR",
              messageKey: "issue.MISSING",
              reason: `Missing required child ${child.key} at index ${i}.`,
              suggestedAction: `Fill ${field.key}[${i}].${child.key}.`,
              blocking: true,
            });
          }
        }
      }
    }
  }

  for (const vRule of definition.validationRules) {
    if (hidden.has(vRule.targetPath)) continue;
    if (!evaluateCondition(vRule.condition, sanitizedValues)) {
      const severity = vRule.severity ?? "ERROR";
      issues.push({
        errorCode: vRule.errorCode,
        fieldPath: vRule.targetPath,
        sectionId: vRule.sectionId,
        severity,
        messageKey: vRule.messageKey,
        reason: `Validation rule ${vRule.ruleId} failed on ${vRule.targetPath}.`,
        suggestedAction: vRule.suggestedActionKey ?? `Fix ${vRule.targetPath}.`,
        blocking: severity === "ERROR" || severity === "NEEDS_ATTACHMENT",
      });
    }
  }

  return {
    passed: issues.every((i) => !i.blocking),
    hiddenFields: Array.from(hidden).sort(),
    sanitizedValues,
    issues,
  };
}

function hasLocalizedValue(text: string | LocalizedText | undefined, locale: Locale): boolean {
  if (!text) return false;
  if (typeof text === "string") return text.trim().length > 0;
  const v = text[locale];
  return typeof v === "string" && v.trim().length > 0;
}

/**
 * Checks 4-locale critical translation completeness (TH-012).
 * Missing critical translations block formal publication for that locale.
 */
export function auditTranslations(definition: FormDefinitionSpec): TranslationAuditResult {
  const readyLocales: Locale[] = [];
  const blockedLocales: { locale: Locale; missingKeys: string[] }[] = [];

  for (const locale of definition.supportedLocales) {
    const missing: string[] = [];
    if (!hasLocalizedValue(definition.title, locale)) {
      missing.push("title");
    }
    const inspectField = (f: FormFieldSpec, prefix = "") => {
      const path = prefix ? `${prefix}.${f.key}` : f.key;
      if (!hasLocalizedValue(f.label, locale)) {
        missing.push(`field.${path}.label`);
      }
      for (const child of f.children ?? []) {
        inspectField(child, path);
      }
    };
    for (const f of definition.fields) {
      inspectField(f);
    }
    if (missing.length === 0) {
      readyLocales.push(locale);
    } else {
      blockedLocales.push({ locale, missingKeys: missing });
    }
  }
  return { readyLocales, blockedLocales };
}

export function resolveLocalizedText(
  text: string | LocalizedText | undefined,
  locale: Locale,
  defaultLocale: Locale = "zh-CN",
): { value: string; fellBackTo?: Locale } {
  if (!text) return { value: "" };
  if (typeof text === "string") return { value: text };
  const exact = text[locale];
  if (typeof exact === "string" && exact.trim()) return { value: exact };
  const def = text[defaultLocale];
  if (typeof def === "string" && def.trim()) return { value: def, fellBackTo: defaultLocale };
  for (const loc of SUPPORTED_LOCALES) {
    const candidate = text[loc];
    if (typeof candidate === "string" && candidate.trim()) {
      return { value: candidate, fellBackTo: loc };
    }
  }
  return { value: "" };
}

/**
 * Computes version diff between two FormDefinitionSpecs (TH-010, EX-07).
 */
export function computeVersionDiff(
  templateId: string,
  fromVersion: string,
  fromDef: FormDefinitionSpec,
  toVersion: string,
  toDef: FormDefinitionSpec,
): VersionDiffReport {
  const changes: VersionDiffItem[] = [];
  const prevFields = new Map(fromDef.fields.map((f) => [f.key, f]));
  const nextFields = new Map(toDef.fields.map((f) => [f.key, f]));

  for (const [key, nf] of nextFields) {
    const pf = prevFields.get(key);
    if (!pf) {
      changes.push({
        kind: "FIELD_ADDED",
        path: `fields.${key}`,
        breaking: nf.required,
        after: nf,
        summary: `Added field ${key} (required=${String(nf.required)})`,
      });
    } else if (pf.type !== nf.type) {
      changes.push({
        kind: "FIELD_TYPE_CHANGED",
        path: `fields.${key}`,
        breaking: true,
        before: pf.type,
        after: nf.type,
        summary: `Field ${key} type changed ${pf.type} -> ${nf.type}`,
      });
    }
  }
  for (const [key, pf] of prevFields) {
    if (!nextFields.has(key)) {
      changes.push({
        kind: "FIELD_REMOVED",
        path: `fields.${key}`,
        breaking: true,
        before: pf,
        summary: `Removed field ${key}`,
      });
    }
  }
  if (JSON.stringify(fromDef.visibilityRules) !== JSON.stringify(toDef.visibilityRules)) {
    changes.push({
      kind: "RULE_CHANGED",
      path: "visibilityRules",
      breaking: false,
      before: fromDef.visibilityRules,
      after: toDef.visibilityRules,
      summary: "Visibility rules updated",
    });
  }
  if (JSON.stringify(fromDef.validationRules) !== JSON.stringify(toDef.validationRules)) {
    changes.push({
      kind: "RULE_CHANGED",
      path: "validationRules",
      breaking: true,
      before: fromDef.validationRules,
      after: toDef.validationRules,
      summary: "Validation rules updated",
    });
  }

  return {
    templateId,
    fromVersion,
    toVersion,
    breaking: changes.some((c) => c.breaking),
    changes,
  };
}
