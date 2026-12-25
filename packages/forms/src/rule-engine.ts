// A2A Form · G05 · Declarative visual rule engine, cycle & conflict detector,
// hidden-field stripper (TH-007 / EX-07), and zero-side-effect trial/simulation runner.
import type { Locale, LocalizedText } from "./model.ts";
import { checkSafePattern, safePatternTest } from "./safe-pattern.ts";
import type {
  BuilderConditionNode,
  BuilderDocument,
  BuilderFieldSpec,
  BuilderValidationSeverity,
} from "./builder-model.ts";

export interface RuleCycleOrConflictIssue {
  code:
    | "RULE_CYCLE_DETECTED"
    | "RULE_UNKNOWN_FIELD_REF"
    | "RULE_CONTRADICTION"
    | "RULE_WEB_ONLY_LEAK"
    | "RULE_PATTERN_UNSAFE"
    | "RULE_INVALID_RANGE";
  severity: "ERROR";
  ruleId?: string;
  fieldPaths: string[];
  cycleChain?: string[];
  message: Record<Locale, string>;
  repairHint: Record<Locale, string>;
}

export interface RuleDiagnosticsReport {
  ok: boolean;
  hasCycle: boolean;
  cycles: string[][];
  issues: RuleCycleOrConflictIssue[];
}

export interface TrialValidationIssue {
  errorCode: string;
  fieldPath: string;
  sectionId?: string;
  severity: BuilderValidationSeverity;
  messageKey: string;
  reason: string;
  suggestedAction: string;
  blocking: boolean;
}

export interface TrialRunResult {
  passed: boolean;
  locale: Locale;
  mode: "manual_trial" | "ai_simulation";
  visibleFields: string[];
  hiddenFields: string[];
  requiredFields: string[];
  calculatedValues: Record<string, unknown>;
  /** Strictly excludes all hidden fields so hidden values never enter submissions (TH-007 / EX-07). */
  sanitizedSubmission: Record<string, unknown>;
  sanitizedAttachments: Record<string, { fileName: string; mediaType: string; sizeBytes: number }>;
  issues: TrialValidationIssue[];
  aiAssistantGuidance: string;
  intakeAssistantFeedback: string;
  /** Hard invariant: trial/simulation ALWAYS produces 0 formal side effects. */
  formalSideEffectsCount: 0;
}

/** Collect every field path referenced inside a declarative condition tree. */
export function collectConditionFieldRefs(node: BuilderConditionNode | undefined): string[] {
  if (!node) return [];
  const refs = new Set<string>();
  const walk = (cur: BuilderConditionNode) => {
    if (cur.fieldPath) refs.add(cur.fieldPath);
    if (cur.compareToFieldPath) refs.add(cur.compareToFieldPath);
    for (const c of cur.children ?? []) walk(c);
  };
  walk(node);
  return [...refs];
}

function buildLocalizedCycleMsg(chain: string[]): { message: Record<Locale, string>; repairHint: Record<Locale, string> } {
  const path = chain.join(" → ");
  return {
    message: {
      "zh-CN": `检测到循环依赖规则：${path}，已阻止发布，其余编辑内容已保留。`,
      en: `Circular rule dependency detected: ${path}. Publishing is blocked while keeping all other edits.`,
      ja: `循環依存ルールを検出しました：${path}。公開をブロックしました（他の編集内容は保持されています）。`,
      es: `Se detectó una dependencia circular en las reglas: ${path}. Se bloqueó la publicación conservando los demás cambios.`,
    },
    repairHint: {
      "zh-CN": `请移除或改写链路 ${path} 中至少一条条件引用，使字段依赖形成有向无环图。`,
      en: `Remove or rewrite at least one condition reference along ${path} to break the cycle.`,
      ja: `循環を解消するため、${path} のいずれかの条件参照を削除または修正してください。`,
      es: `Elimina o modifica al menos una referencia de condición en ${path} para romper el ciclo.`,
    },
  };
}

function detectConditionContradiction(node: BuilderConditionNode): string | null {
  if (node.op === "min" && node.min !== undefined && node.max !== undefined && node.min > node.max) {
    return "min > max";
  }
  if (node.op === "minLength" && node.min !== undefined && node.max !== undefined && node.min > node.max) {
    return "minLength > maxLength";
  }
  if (node.op === "dateRange" && typeof node.value === "string" && typeof node.values?.[0] === "string") {
    if (node.value > String(node.values[0])) return "start > end";
  }
  if (node.op === "allOf" && Array.isArray(node.children)) {
    const eqMap = new Map<string, Set<string>>();
    const neqMap = new Map<string, Set<string>>();
    for (const c of node.children) {
      const sub = detectConditionContradiction(c);
      if (sub) return sub;
      if (c.op === "equals" && c.fieldPath) {
        const s = eqMap.get(c.fieldPath) ?? new Set<string>();
        s.add(JSON.stringify(c.value));
        eqMap.set(c.fieldPath, s);
      }
      if (c.op === "notEquals" && c.fieldPath) {
        const s = neqMap.get(c.fieldPath) ?? new Set<string>();
        s.add(JSON.stringify(c.value));
        neqMap.set(c.fieldPath, s);
      }
      if (c.op === "not" && c.children?.length === 1 && c.children[0]?.op === "equals" && c.children[0].fieldPath) {
        const k = c.children[0].fieldPath;
        const s = neqMap.get(k) ?? new Set<string>();
        s.add(JSON.stringify(c.children[0].value));
        neqMap.set(k, s);
      }
    }
    for (const [k, vals] of eqMap.entries()) {
      if (vals.size > 1) return `${k} equals conflicting values`;
      const negated = neqMap.get(k);
      if (negated) {
        for (const v of vals) {
          if (negated.has(v)) return `${k} both equals and not-equals ${v}`;
        }
      }
    }
  }
  for (const c of node.children ?? []) {
    const sub = detectConditionContradiction(c);
    if (sub) return sub;
  }
  return null;
}

/**
 * Pure static analyzer for circular dependencies, unknown references, web-only leaks,
 * unsafe regex patterns, and logical contradictions across all visual rules.
 * Never mutates the BuilderDocument so user edits are 100% preserved.
 */
export function detectRuleCyclesAndConflicts(doc: BuilderDocument): RuleDiagnosticsReport {
  const issues: RuleCycleOrConflictIssue[] = [];
  const fieldMap = new Map<string, BuilderFieldSpec>(doc.fields.map((f) => [f.key, f]));
  const adj = new Map<string, Set<string>>();
  const addEdge = (from: string, to: string) => {
    const set = adj.get(from) ?? new Set<string>();
    set.add(to);
    adj.set(from, set);
  };

  const inspectNode = (ruleId: string, targetPath: string, condition: BuilderConditionNode) => {
    const targetField = fieldMap.get(targetPath);
    if (!targetField) {
      issues.push({
        code: "RULE_UNKNOWN_FIELD_REF",
        severity: "ERROR",
        ruleId,
        fieldPaths: [targetPath],
        message: {
          "zh-CN": `规则 ${ruleId} 引用了不存在的目标字段 ${targetPath}。`,
          en: `Rule ${ruleId} targets unknown field ${targetPath}.`,
          ja: `ルール ${ruleId} は存在しない項目 ${targetPath} を対象にしています。`,
          es: `La regla ${ruleId} apunta al campo inexistente ${targetPath}.`,
        },
        repairHint: {
          "zh-CN": "请重新选择有效的目标字段或删除该规则。",
          en: "Select a valid target field or remove this rule.",
          ja: "有効な対象項目を選び直すか、このルールを削除してください。",
          es: "Selecciona un campo de destino válido o elimina esta regla.",
        },
      });
    }

    const refs = collectConditionFieldRefs(condition);
    for (const ref of refs) {
      const refField = fieldMap.get(ref);
      if (!refField) {
        issues.push({
          code: "RULE_UNKNOWN_FIELD_REF",
          severity: "ERROR",
          ruleId,
          fieldPaths: [targetPath, ref],
          message: {
            "zh-CN": `规则 ${ruleId} 引用了不存在的字段 ${ref}。`,
            en: `Rule ${ruleId} references unknown field ${ref}.`,
            ja: `ルール ${ruleId} は存在しない項目 ${ref} を参照しています。`,
            es: `La regla ${ruleId} hace referencia al campo inexistente ${ref}.`,
          },
          repairHint: {
            "zh-CN": `请将条件中的字段 ${ref} 替换为画布中已存在的字段。`,
            en: `Replace ${ref} in the rule condition with an existing field.`,
            ja: `条件内の ${ref} を存在する項目に置き換えてください。`,
            es: `Reemplaza ${ref} en la condición por un campo existente.`,
          },
        });
      } else {
        addEdge(targetPath, ref);
        if (refField.webOnly && targetField && !targetField.webOnly) {
          issues.push({
            code: "RULE_WEB_ONLY_LEAK",
            severity: "ERROR",
            ruleId,
            fieldPaths: [targetPath, ref],
            message: {
              "zh-CN": `普通字段 ${targetPath} 不能依赖仅网页敏感字段 ${ref}。`,
              en: `Standard field ${targetPath} cannot depend on web-only field ${ref}.`,
              ja: `通常項目 ${targetPath} はウェブ専用項目 ${ref} に依存できません。`,
              es: `El campo ${targetPath} no puede depender del campo solo web ${ref}.`,
            },
            repairHint: {
              "zh-CN": `请将 ${targetPath} 也设为仅网页填写，或改用非敏感字段作为条件。`,
              en: `Mark ${targetPath} as web-only or use a non-web-only field in the condition.`,
              ja: `${targetPath} もウェブ専用にするか、別項目を条件に使用してください。`,
              es: `Marca ${targetPath} como solo web o usa otro campo en la condición.`,
            },
          });
        }
      }
    }

    const walkPattern = (cur: BuilderConditionNode) => {
      if (cur.op === "pattern") {
        const res = checkSafePattern(cur.pattern);
        if (!res.ok) {
          issues.push({
            code: "RULE_PATTERN_UNSAFE",
            severity: "ERROR",
            ruleId,
            fieldPaths: [targetPath],
            message: {
              "zh-CN": `规则 ${ruleId} 的正则模式不安全或无效（${res.reason}）。`,
              en: `Rule ${ruleId} has an unsafe or invalid pattern (${res.reason}).`,
              ja: `ルール ${ruleId} の正規表現が安全でないか無効です（${res.reason}）。`,
              es: `La regla ${ruleId} tiene un patrón no seguro o inválido (${res.reason}).`,
            },
            repairHint: {
              "zh-CN": "请移除嵌套量词、前后查找或反向引用，使用有界正则。",
              en: "Remove nested quantifiers, lookarounds, or backreferences and use a bounded regex.",
              ja: "ネスト量指定子や後方参照を取り除き、安全な正規表現にしてください。",
              es: "Elimina cuantificadores anidados o referencias inversas y usa una expresión acotada.",
            },
          });
        }
      }
      for (const c of cur.children ?? []) walkPattern(c);
    };
    walkPattern(condition);

    const contradiction = detectConditionContradiction(condition);
    if (contradiction) {
      issues.push({
        code: "RULE_CONTRADICTION",
        severity: "ERROR",
        ruleId,
        fieldPaths: [targetPath, ...refs],
        message: {
          "zh-CN": `规则 ${ruleId} 存在逻辑冲突（${contradiction}），条件永远无法同时满足。`,
          en: `Rule ${ruleId} has a logical contradiction (${contradiction}) and can never be satisfied.`,
          ja: `ルール ${ruleId} に論理矛盾（${contradiction}）があり、条件を同時に満たせません。`,
          es: `La regla ${ruleId} contiene una contradicción lógica (${contradiction}) imposible de cumplir.`,
        },
        repairHint: {
          "zh-CN": "请检查 AND 条件中的互斥比较或将组合方式调整为 OR。",
          en: "Check mutually exclusive comparisons under AND or switch the combinator to OR.",
          ja: "AND 条件内の矛盾する比較を修正するか、OR 条件に変更してください。",
          es: "Revisa las comparaciones excluyentes bajo AND o cambia el combinador a OR.",
        },
      });
    }
  };

  // Collect edges from field-level visibleWhen & calculationExpr
  for (const f of doc.fields) {
    if (f.visibleWhen?.key) {
      inspectNode(`field_vw_${f.key}`, f.key, {
        op: "equals",
        fieldPath: f.visibleWhen.key,
        value: f.visibleWhen.equals,
      });
    }
    if (f.type === "calculated" && f.calculationExpr) {
      for (const src of f.calculationExpr.sourcePaths) {
        if (!fieldMap.has(src)) {
          issues.push({
            code: "RULE_UNKNOWN_FIELD_REF",
            severity: "ERROR",
            ruleId: `calc_${f.key}`,
            fieldPaths: [f.key, src],
            message: {
              "zh-CN": `计算字段 ${f.key} 引用了不存在的源字段 ${src}。`,
              en: `Calculated field ${f.key} references unknown field ${src}.`,
              ja: `計算項目 ${f.key} は存在しない項目 ${src} を参照しています。`,
              es: `El campo calculado ${f.key} referencia el campo inexistente ${src}.`,
            },
            repairHint: {
              "zh-CN": "请从已存在的数字或文本字段中选择计算来源。",
              en: "Pick calculation sources from existing fields on the canvas.",
              ja: "キャンバス上の既存項目から計算元を選択してください。",
              es: "Selecciona campos existentes como fuente del cálculo.",
            },
          });
        } else {
          addEdge(f.key, src);
        }
      }
    }
  }

  for (const r of doc.visibilityRules) inspectNode(r.ruleId, r.targetPath, r.condition);
  for (const r of doc.requirementRules) inspectNode(r.ruleId, r.targetPath, r.condition);
  for (const r of doc.validationRules) inspectNode(r.ruleId, r.targetPath, r.condition);
  for (const a of doc.attachmentRequirements) {
    if (a.requiredWhen) inspectNode(`att_${a.requirementId}`, a.fieldPath, a.requiredWhen);
  }

  // DFS 3-color cycle detection capturing exact cycle chains
  const cycles: string[][] = [];
  const seenSignatures = new Set<string>();
  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];

  const dfs = (u: string) => {
    color.set(u, 1);
    stack.push(u);
    for (const v of adj.get(u) ?? []) {
      const c = color.get(v) ?? 0;
      if (c === 1) {
        const idx = stack.indexOf(v);
        const rawChain = [...stack.slice(idx), v];
        // Canonicalize cycle rotation for deduplication while preserving readable chain
        const core = rawChain.slice(0, -1);
        const minKey = [...core].sort()[0]!;
        const minIdx = core.indexOf(minKey);
        const sig = [...core.slice(minIdx), ...core.slice(0, minIdx)].join("->");
        if (!seenSignatures.has(sig)) {
          seenSignatures.add(sig);
          cycles.push(rawChain);
          const copy = buildLocalizedCycleMsg(rawChain);
          issues.push({
            code: "RULE_CYCLE_DETECTED",
            severity: "ERROR",
            fieldPaths: [...new Set(core)],
            cycleChain: rawChain,
            message: copy.message,
            repairHint: copy.repairHint,
          });
        }
      } else if (c === 0) {
        dfs(v);
      }
    }
    stack.pop();
    color.set(u, 2);
  };

  for (const key of adj.keys()) {
    if ((color.get(key) ?? 0) === 0) dfs(key);
  }

  return {
    ok: issues.length === 0,
    hasCycle: cycles.length > 0,
    cycles,
    issues,
  };
}

function getValueAtPath(values: Record<string, unknown>, path?: string): unknown {
  if (!path) return undefined;
  return values[path];
}

function isEmptyValue(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

function compareScalars(a: unknown, b: unknown, op: "eq" | "neq" | "lt" | "lte" | "gt" | "gte"): boolean {
  if (op === "eq") return a === b;
  if (op === "neq") return a !== b;
  const na = typeof a === "number" ? a : Number(a);
  const nb = typeof b === "number" ? b : Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb) && a !== "" && b !== "") {
    if (op === "lt") return na < nb;
    if (op === "lte") return na <= nb;
    if (op === "gt") return na > nb;
    if (op === "gte") return na >= nb;
  }
  const sa = String(a ?? "");
  const sb = String(b ?? "");
  if (op === "lt") return sa < sb;
  if (op === "lte") return sa <= sb;
  if (op === "gt") return sa > sb;
  return sa >= sb;
}

/** Pure, side-effect-free declarative condition evaluator (zero eval / Function). */
export function evaluateCondition(
  node: BuilderConditionNode,
  values: Record<string, unknown>,
  attachments: Record<string, { fileName: string; mediaType: string; sizeBytes: number }> = {},
): boolean {
  const v = getValueAtPath(values, node.fieldPath);
  switch (node.op) {
    case "allOf":
      return (node.children ?? []).every((c) => evaluateCondition(c, values, attachments));
    case "anyOf":
      return (node.children ?? []).some((c) => evaluateCondition(c, values, attachments));
    case "not":
      return !(node.children ?? []).every((c) => evaluateCondition(c, values, attachments));
    case "equals":
      return v === node.value;
    case "notEquals":
      return v !== node.value;
    case "contains":
      if (Array.isArray(v)) return v.includes(node.value);
      return typeof v === "string" && typeof node.value === "string" && v.includes(node.value);
    case "enum":
      return Array.isArray(node.values) ? node.values.includes(v) : false;
    case "required":
    case "requiredIf":
    case "visibleIf":
    case "enabledIf":
      return !isEmptyValue(v);
    case "min":
      return typeof v === "number" ? v >= (node.min ?? -Infinity) : Number.isFinite(Number(v)) && Number(v) >= (node.min ?? -Infinity);
    case "max":
      return typeof v === "number" ? v <= (node.max ?? Infinity) : Number.isFinite(Number(v)) && Number(v) <= (node.max ?? Infinity);
    case "minLength":
      return typeof v === "string" && v.length >= (node.min ?? 0);
    case "maxLength":
      return typeof v === "string" && v.length <= (node.max ?? Infinity);
    case "pattern":
      return typeof v === "string" && typeof node.pattern === "string" && safePatternTest(node.pattern, v);
    case "before": {
      const target = node.compareToFieldPath ? getValueAtPath(values, node.compareToFieldPath) : node.value;
      return typeof v === "string" && typeof target === "string" && v < target;
    }
    case "after": {
      const target = node.compareToFieldPath ? getValueAtPath(values, node.compareToFieldPath) : node.value;
      return typeof v === "string" && typeof target === "string" && v > target;
    }
    case "dateRange": {
      const start = typeof node.value === "string" ? node.value : "";
      const end = typeof node.values?.[0] === "string" ? String(node.values[0]) : "";
      return typeof v === "string" && (!start || v >= start) && (!end || v <= end);
    }
    case "compare": {
      const other = node.compareToFieldPath ? getValueAtPath(values, node.compareToFieldPath) : node.value;
      return compareScalars(v, other, node.compareOp ?? "eq");
    }
    case "sum": {
      const items = Array.isArray(v) ? v : [];
      const total = items.reduce((acc, item) => acc + (typeof item === "number" ? item : Number(item) || 0), 0);
      if (node.min !== undefined && total < node.min) return false;
      if (node.max !== undefined && total > node.max) return false;
      return true;
    }
    case "fileRequired":
      return Boolean(node.fieldPath && attachments[node.fieldPath]);
    case "fileType": {
      const att = node.fieldPath ? attachments[node.fieldPath] : undefined;
      return Boolean(att && Array.isArray(node.values) && node.values.includes(att.mediaType));
    }
    case "fileSize": {
      const att = node.fieldPath ? attachments[node.fieldPath] : undefined;
      return Boolean(att && (node.max === undefined || att.sizeBytes <= node.max));
    }
    case "groupMinItems":
      return Array.isArray(v) && v.length >= (node.min ?? 0);
    case "groupMaxItems":
      return Array.isArray(v) && v.length <= (node.max ?? Infinity);
    default:
      return true;
  }
}

/**
 * Evaluates which fields are visible and which are hidden under given answers.
 * Iterative fixed-point evaluation (bounded by field count) so transitive visibility rules converge safely.
 */
export function evaluateFieldVisibility(
  doc: BuilderDocument,
  values: Record<string, unknown>,
  attachments: Record<string, { fileName: string; mediaType: string; sizeBytes: number }> = {},
): { visible: Set<string>; hidden: Set<string> } {
  const visible = new Set<string>(doc.fields.map((f) => f.key));
  const rulesByTarget = new Map<string, BuilderConditionNode[]>();
  for (const f of doc.fields) {
    if (f.visibleWhen?.key) {
      const list = rulesByTarget.get(f.key) ?? [];
      list.push({ op: "equals", fieldPath: f.visibleWhen.key, value: f.visibleWhen.equals });
      rulesByTarget.set(f.key, list);
    }
  }
  for (const r of doc.visibilityRules) {
    const list = rulesByTarget.get(r.targetPath) ?? [];
    list.push(r.condition);
    rulesByTarget.set(r.targetPath, list);
  }

  const maxPasses = Math.max(1, doc.fields.length);
  for (let pass = 0; pass < maxPasses; pass++) {
    let changed = false;
    const activeValues: Record<string, unknown> = {};
    for (const k of visible) {
      if (k in values) activeValues[k] = values[k];
    }
    for (const f of doc.fields) {
      const conds = rulesByTarget.get(f.key);
      if (!conds || conds.length === 0) continue;
      const shouldShow = conds.every((cond) => {
        const refs = collectConditionFieldRefs(cond);
        if (refs.some((r) => !visible.has(r))) return false;
        return evaluateCondition(cond, activeValues, attachments);
      });
      if (shouldShow && !visible.has(f.key)) {
        visible.add(f.key);
        changed = true;
      } else if (!shouldShow && visible.has(f.key)) {
        visible.delete(f.key);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const hidden = new Set<string>(doc.fields.filter((f) => !visible.has(f.key)).map((f) => f.key));
  return { visible, hidden };
}

/**
 * Strips all hidden fields and hidden attachments from a submission payload (TH-007 / EX-07).
 */
export function stripHiddenFields(
  doc: BuilderDocument,
  values: Record<string, unknown>,
  attachments: Record<string, { fileName: string; mediaType: string; sizeBytes: number }> = {},
): {
  sanitizedValues: Record<string, unknown>;
  sanitizedAttachments: Record<string, { fileName: string; mediaType: string; sizeBytes: number }>;
  visible: Set<string>;
  hidden: Set<string>;
} {
  const { visible, hidden } = evaluateFieldVisibility(doc, values, attachments);
  const sanitizedValues: Record<string, unknown> = {};
  for (const f of doc.fields) {
    if (!visible.has(f.key)) continue;
    if (f.type === "file" || f.type === "attachment" || f.type === "image" || f.type === "step") continue;
    if (f.key in values && values[f.key] !== undefined) {
      sanitizedValues[f.key] = structuredClone(values[f.key]);
    }
  }
  const sanitizedAttachments: Record<string, { fileName: string; mediaType: string; sizeBytes: number }> = {};
  for (const [k, att] of Object.entries(attachments)) {
    if (visible.has(k)) sanitizedAttachments[k] = { ...att };
  }
  return { sanitizedValues, sanitizedAttachments, visible, hidden };
}

function localizedText(text: LocalizedText | undefined, locale: Locale, fallback: Locale): string {
  if (!text) return "";
  return text[locale] ?? text[fallback] ?? Object.values(text).find(Boolean) ?? "";
}

/**
 * Pure, zero-side-effect preview trial and dual-assistant simulation runner.
 * Guaranteed: `formalSideEffectsCount === 0`; never mutates external state.
 */
export function runZeroSideEffectTrial(
  doc: BuilderDocument,
  rawValues: Record<string, unknown>,
  rawAttachments: Record<string, { fileName: string; mediaType: string; sizeBytes: number }> = {},
  locale: Locale = doc.defaultLocale,
  mode: "manual_trial" | "ai_simulation" = "manual_trial",
): TrialRunResult {
  const { sanitizedValues, sanitizedAttachments, visible, hidden } = stripHiddenFields(doc, rawValues, rawAttachments);
  const calculatedValues: Record<string, unknown> = {};

  // Compute declarative calculated fields (sum / count / concat)
  for (const f of doc.fields) {
    if (!visible.has(f.key) || f.type !== "calculated" || !f.calculationExpr) continue;
    const sources = f.calculationExpr.sourcePaths.filter((p) => visible.has(p)).map((p) => sanitizedValues[p]);
    if (f.calculationExpr.op === "sum") {
      calculatedValues[f.key] = sources.reduce((acc: number, v) => acc + (typeof v === "number" ? v : Number(v) || 0), 0);
    } else if (f.calculationExpr.op === "count") {
      calculatedValues[f.key] = sources.reduce((acc: number, v) => acc + (Array.isArray(v) ? v.length : isEmptyValue(v) ? 0 : 1), 0);
    } else if (f.calculationExpr.op === "concat") {
      calculatedValues[f.key] = sources.filter((v) => !isEmptyValue(v)).map(String).join(" ");
    }
    sanitizedValues[f.key] = calculatedValues[f.key];
  }

  // Evaluate required fields (static + conditional requirementRules + attachmentRequirements)
  const requiredSet = new Set<string>();
  for (const f of doc.fields) {
    if (!visible.has(f.key)) continue;
    if (f.required) requiredSet.add(f.key);
  }
  for (const r of doc.requirementRules) {
    if (!visible.has(r.targetPath)) continue;
    if (evaluateCondition(r.condition, sanitizedValues, sanitizedAttachments)) {
      requiredSet.add(r.targetPath);
    }
  }
  for (const att of doc.attachmentRequirements) {
    if (!visible.has(att.fieldPath)) continue;
    if (att.required || (att.requiredWhen && evaluateCondition(att.requiredWhen, sanitizedValues, sanitizedAttachments))) {
      requiredSet.add(att.fieldPath);
    }
  }

  const issues: TrialValidationIssue[] = [];
  const labelOf = (f: BuilderFieldSpec) => localizedText(f.label, locale, doc.defaultLocale) || f.key;

  for (const f of doc.fields) {
    if (!visible.has(f.key) || f.type === "step" || f.type === "readonly") continue;
    const isFile = f.type === "file" || f.type === "attachment" || f.type === "image";
    const isReq = requiredSet.has(f.key);
    const label = labelOf(f);

    if (isFile) {
      const att = sanitizedAttachments[f.key];
      if (isReq && !att) {
        issues.push({
          errorCode: "MISSING_ATTACHMENT",
          fieldPath: f.key,
          sectionId: f.sectionId,
          severity: "NEEDS_ATTACHMENT",
          messageKey: "issue.MISSING_ATTACHMENT",
          reason:
            locale === "en"
              ? `Required attachment "${label}" is missing.`
              : locale === "ja"
                ? `必須の添付資料「${label}」が不足しています。`
                : locale === "es"
                  ? `Falta el documento obligatorio «${label}».`
                  : `缺少必填材料「${label}」。`,
          suggestedAction:
            locale === "en"
              ? `Upload a valid file for "${label}".`
              : locale === "ja"
                ? `「${label}」のファイルをアップロードしてください。`
                : locale === "es"
                  ? `Sube un archivo válido para «${label}».`
                  : `请上传「${label}」对应的材料文件。`,
          blocking: true,
        });
      } else if (att) {
        const allowedTypes = f.acceptedMediaTypes ?? ["application/pdf", "image/jpeg", "image/png"];
        const maxBytes = f.maxBytes ?? 10 * 1024 * 1024;
        if (!allowedTypes.includes(att.mediaType)) {
          issues.push({
            errorCode: "UNSUPPORTED_MEDIA_TYPE",
            fieldPath: f.key,
            sectionId: f.sectionId,
            severity: "ERROR",
            messageKey: "issue.UNSUPPORTED_MEDIA_TYPE",
            reason: `${label}: ${att.mediaType}`,
            suggestedAction: `Allowed: ${allowedTypes.join(", ")}`,
            blocking: true,
          });
        }
        if (att.sizeBytes > maxBytes) {
          issues.push({
            errorCode: "FILE_TOO_LARGE",
            fieldPath: f.key,
            sectionId: f.sectionId,
            severity: "ERROR",
            messageKey: "issue.FILE_TOO_LARGE",
            reason: `${label}: ${att.sizeBytes} > ${maxBytes}`,
            suggestedAction: `Max ${Math.round(maxBytes / (1024 * 1024))} MB`,
            blocking: true,
          });
        }
      }
      continue;
    }

    const val = sanitizedValues[f.key];
    if (f.type === "group") {
      const items = Array.isArray(val) ? (val as Record<string, unknown>[]) : [];
      const minItems = f.minItems ?? (isReq ? 1 : 0);
      if (items.length < minItems) {
        issues.push({
          errorCode: "TOO_FEW_ITEMS",
          fieldPath: f.key,
          sectionId: f.sectionId,
          severity: "ERROR",
          messageKey: "issue.TOO_FEW_ITEMS",
          reason:
            locale === "en"
              ? `"${label}" requires at least ${minItems} item(s).`
              : locale === "ja"
                ? `「${label}」は最低 ${minItems} 件必要です。`
                : locale === "es"
                  ? `«${label}» requiere al menos ${minItems} elemento(s).`
                  : `「${label}」至少需要填写 ${minItems} 条记录。`,
          suggestedAction:
            locale === "en" ? "Add another entry." : locale === "ja" ? "項目を追加してください。" : locale === "es" ? "Agrega un elemento." : "请新增条目。",
          blocking: true,
        });
      }
      if (f.maxItems !== undefined && items.length > f.maxItems) {
        issues.push({
          errorCode: "TOO_MANY_ITEMS",
          fieldPath: f.key,
          sectionId: f.sectionId,
          severity: "ERROR",
          messageKey: "issue.TOO_MANY_ITEMS",
          reason: `${label}: ${items.length} > ${f.maxItems}`,
          suggestedAction: `Max ${f.maxItems}`,
          blocking: true,
        });
      }
      items.forEach((item, idx) => {
        for (const child of f.children ?? []) {
          if (child.required && isEmptyValue(item?.[child.key])) {
            const cLabel = localizedText(child.label, locale, doc.defaultLocale) || child.key;
            issues.push({
              errorCode: "MISSING",
              fieldPath: `${f.key}[${idx}].${child.key}`,
              sectionId: f.sectionId,
              severity: "ERROR",
              messageKey: "issue.MISSING",
              reason: `${label} #${idx + 1} · ${cLabel}`,
              suggestedAction: cLabel,
              blocking: true,
            });
          }
        }
      });
      continue;
    }

    if (isReq && isEmptyValue(val)) {
      issues.push({
        errorCode: "MISSING",
        fieldPath: f.key,
        sectionId: f.sectionId,
        severity: "ERROR",
        messageKey: "issue.MISSING",
        reason:
          locale === "en"
            ? `Required field "${label}" is empty.`
            : locale === "ja"
              ? `必須項目「${label}」が未入力です。`
              : locale === "es"
                ? `El campo obligatorio «${label}» está vacío.`
                : `必填项「${label}」尚未填写。`,
        suggestedAction:
          locale === "en"
            ? `Fill in "${label}".`
            : locale === "ja"
              ? `「${label}」を入力してください。`
              : locale === "es"
                ? `Completa «${label}».`
                : `请补充填写「${label}」。`,
        blocking: true,
      });
    } else if (!isEmptyValue(val)) {
      if (f.type === "email" && typeof val === "string" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
        issues.push({
          errorCode: "INVALID_EMAIL",
          fieldPath: f.key,
          sectionId: f.sectionId,
          severity: "ERROR",
          messageKey: "issue.INVALID_EMAIL",
          reason: `${label}: invalid email`,
          suggestedAction: "name@example.org",
          blocking: true,
        });
      }
      if (f.type === "date" && typeof val === "string" && !/^\d{4}-\d{2}-\d{2}$/.test(val)) {
        issues.push({
          errorCode: "INVALID_DATE",
          fieldPath: f.key,
          sectionId: f.sectionId,
          severity: "ERROR",
          messageKey: "issue.INVALID_DATE",
          reason: `${label}: YYYY-MM-DD`,
          suggestedAction: "YYYY-MM-DD",
          blocking: true,
        });
      }
    }
  }

  for (const vr of doc.validationRules) {
    if (!visible.has(vr.targetPath)) continue;
    if (!evaluateCondition(vr.condition, sanitizedValues, sanitizedAttachments)) {
      const severity = vr.severity ?? "ERROR";
      issues.push({
        errorCode: vr.errorCode,
        fieldPath: vr.targetPath,
        sectionId: vr.sectionId,
        severity,
        messageKey: vr.messageKey,
        reason: localizedText(vr.localizedMessage, locale, doc.defaultLocale) || vr.errorCode,
        suggestedAction: vr.suggestedActionKey ?? vr.messageKey,
        blocking: severity === "ERROR" || severity === "NEEDS_ATTACHMENT",
      });
    }
  }

  const blockingCount = issues.filter((i) => i.blocking).length;
  const passed = blockingCount === 0;
  const aiAssistantGuidance = passed
    ? locale === "en"
      ? "Applicant Assistant (Simulation): All visible required fields and materials look ready. Hidden fields were automatically excluded."
      : locale === "ja"
        ? "個人アシスタント（模擬）：表示中の必須項目と資料が揃いました。非表示項目は自動で除外されています。"
        : locale === "es"
          ? "Asistente personal (simulación): Todos los campos visibles obligatorios están completos. Los campos ocultos se excluyeron."
          : "个人助手（演练模式）：当前所有可见必填项与材料均已就绪，隐藏字段已自动从提交结果中剔除。"
    : locale === "en"
      ? `Applicant Assistant (Simulation): ${blockingCount} item(s) still need attention (${issues.map((i) => i.fieldPath).join(", ")}). Other entries remain preserved.`
      : locale === "ja"
        ? `個人アシスタント（模擬）：${blockingCount} 件の未解決項目があります（${issues.map((i) => i.fieldPath).join(", ")}）。他の入力は保持されます。`
        : locale === "es"
          ? `Asistente personal (simulación): Faltan ${blockingCount} elemento(s) (${issues.map((i) => i.fieldPath).join(", ")}). El resto se conserva.`
          : `个人助手（演练模式）：仍有 ${blockingCount} 项待补正（${issues.map((i) => i.fieldPath).join("、")}），其余已填内容保持不变。`;

  const intakeAssistantFeedback = passed
    ? locale === "en"
      ? "Intake Assistant (Simulation): Precheck passed with zero formal records written."
      : locale === "ja"
        ? "受付アシスタント（模擬）：事前チェック合格。正式な申請データは一切作成されていません。"
        : locale === "es"
          ? "Asistente de recepción (simulación): Preverificación superada sin crear registros formales."
          : "收件助手（演练模式）：预检通过。本次试填严格隔离，零正式申请/零外发副作用。"
    : locale === "en"
      ? `Intake Assistant (Simulation): Please resolve ${issues.map((i) => `${i.fieldPath} (${i.errorCode})`).join("; ")}.`
      : locale === "ja"
        ? `受付アシスタント（模擬）：次を修正してください：${issues.map((i) => `${i.fieldPath} (${i.errorCode})`).join("、")}。`
        : locale === "es"
          ? `Asistente de recepción (simulación): Corrige ${issues.map((i) => `${i.fieldPath} (${i.errorCode})`).join("; ")}.`
          : `收件助手（演练模式）：请修正以下问题：${issues.map((i) => `${i.fieldPath} (${i.errorCode})`).join("；")}。`;

  return {
    passed,
    locale,
    mode,
    visibleFields: [...visible],
    hiddenFields: [...hidden],
    requiredFields: [...requiredSet],
    calculatedValues,
    sanitizedSubmission: sanitizedValues,
    sanitizedAttachments,
    issues,
    aiAssistantGuidance,
    intakeAssistantFeedback,
    formalSideEffectsCount: 0,
  };
}
