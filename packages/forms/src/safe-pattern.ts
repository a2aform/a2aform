// A2A Form · 受限安全正则：机构在表单定义中配置的 pattern 规则只接受不会产生灾难性回溯的子集。
// 限制：长度上限、禁止反向引用与前后查找、禁止在已含量词或分支的分组外再加量词、禁止相邻量词、有界重复上限。
import { MAX_PATTERN_LENGTH } from "./model.ts";

export interface PatternCheck {
  ok: boolean;
  reason?: string;
}

const MAX_BOUNDED_REPEAT = 256;

interface GroupInfo {
  hasQuantifier: boolean;
  hasAlternation: boolean;
}

/**
 * 语法检查受限正则。只做结构分析，不执行匹配。
 */
export function checkSafePattern(pattern: unknown): PatternCheck {
  if (typeof pattern !== "string" || pattern.length === 0) return { ok: false, reason: "empty" };
  if (pattern.length > MAX_PATTERN_LENGTH) return { ok: false, reason: "tooLong" };
  const stack: GroupInfo[] = [{ hasQuantifier: false, hasAlternation: false }];
  let i = 0;
  let lastWasQuantifier = false;
  let atoms = 0;
  const markQuantifier = (): PatternCheck | null => {
    if (lastWasQuantifier) return { ok: false, reason: "adjacentQuantifiers" };
    stack[stack.length - 1]!.hasQuantifier = true;
    lastWasQuantifier = true;
    return null;
  };
  while (i < pattern.length) {
    const c = pattern[i]!;
    if (c === "\\") {
      const n = pattern[i + 1];
      if (n === undefined) return { ok: false, reason: "danglingEscape" };
      if (/[1-9k]/.test(n)) return { ok: false, reason: "backreference" };
      i += 2;
      atoms++;
      lastWasQuantifier = false;
      continue;
    }
    if (c === "(") {
      if (pattern[i + 1] === "?") {
        if (pattern[i + 2] === ":") i += 3;
        else return { ok: false, reason: "lookaroundOrSpecialGroup" };
      } else i += 1;
      stack.push({ hasQuantifier: false, hasAlternation: false });
      lastWasQuantifier = false;
      continue;
    }
    if (c === ")") {
      if (stack.length === 1) return { ok: false, reason: "unbalanced" };
      const g = stack.pop()!;
      const parent = stack[stack.length - 1]!;
      parent.hasQuantifier = parent.hasQuantifier || g.hasQuantifier;
      parent.hasAlternation = parent.hasAlternation || g.hasAlternation;
      // 记录该分组自身是否含量词/分支，供随后的量词判断
      (stack[stack.length - 1] as GroupInfo & { lastGroup?: GroupInfo }).lastGroup = g;
      i += 1;
      atoms++;
      lastWasQuantifier = false;
      continue;
    }
    if (c === "[") {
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
      lastWasQuantifier = false;
      (stack[stack.length - 1] as GroupInfo & { lastGroup?: GroupInfo }).lastGroup = undefined;
      continue;
    }
    if (c === "|") {
      stack[stack.length - 1]!.hasAlternation = true;
      i++;
      lastWasQuantifier = false;
      continue;
    }
    if (c === "*" || c === "+" || c === "?") {
      const top = stack[stack.length - 1] as GroupInfo & { lastGroup?: GroupInfo };
      if (c !== "?" && top.lastGroup && (top.lastGroup.hasQuantifier || top.lastGroup.hasAlternation))
        return { ok: false, reason: "nestedQuantifier" };
      const bad = markQuantifier();
      if (bad) return bad;
      i++;
      if (pattern[i] === "?") i++; // 懒惰量词
      top.lastGroup = undefined;
      continue;
    }
    if (c === "{") {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(i));
      if (!m) {
        i++;
        atoms++;
        lastWasQuantifier = false;
        continue;
      }
      const lo = Number(m[1]);
      const hi = m[2] === undefined ? lo : m[3] === "" ? Infinity : Number(m[3]);
      if (hi > MAX_BOUNDED_REPEAT || lo > MAX_BOUNDED_REPEAT) return { ok: false, reason: "repeatTooLarge" };
      const top = stack[stack.length - 1] as GroupInfo & { lastGroup?: GroupInfo };
      if ((hi === Infinity || hi > 1) && top.lastGroup && (top.lastGroup.hasQuantifier || top.lastGroup.hasAlternation))
        return { ok: false, reason: "nestedQuantifier" };
      const bad = markQuantifier();
      if (bad) return bad;
      i += m[0].length;
      if (pattern[i] === "?") i++;
      top.lastGroup = undefined;
      continue;
    }
    if (c === "^" || c === "$") {
      i++;
      continue;
    }
    i++;
    atoms++;
    lastWasQuantifier = false;
    (stack[stack.length - 1] as GroupInfo & { lastGroup?: GroupInfo }).lastGroup = undefined;
  }
  if (stack.length !== 1) return { ok: false, reason: "unbalanced" };
  if (atoms === 0) return { ok: false, reason: "empty" };
  try {
    new RegExp("^(?:" + pattern + ")$", "u");
  } catch {
    return { ok: false, reason: "syntax" };
  }
  return { ok: true };
}

/** 整体匹配；输入超过上限直接判为不匹配，避免超长输入放大匹配成本。 */
export function safePatternTest(pattern: string, value: string, maxInput = 256): boolean {
  if (value.length > maxInput) return false;
  if (!checkSafePattern(pattern).ok) return false;
  try {
    return new RegExp("^(?:" + pattern + ")$", "u").test(value);
  } catch {
    return false;
  }
}
