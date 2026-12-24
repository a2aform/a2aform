import type { Field, Manifest } from "./types";

const LEGACY_RELOCATION_OPS = new Set(["allowedEvidence", "matchingDocumentNumber", "allPartiesSigned"]);

/**
 * 安家补贴表单带有签署证明相关的内置规则；其他类型的表单不应显示
 * “补贴待审批”“只补交签署证明”等安家补贴专用文案。
 */
export function isRelocationForm(manifest: Pick<Manifest, "rules"> | null | undefined): boolean {
  const rules = (manifest?.rules ?? []) as Array<{ op?: string }>;
  return rules.some((r) => typeof r?.op === "string" && LEGACY_RELOCATION_OPS.has(r.op));
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** 选项值显示为当前语言的选项文字；布尔值显示为“是/否”。 */
export function displayFieldValue(field: Field, value: unknown, t: Translate): string {
  if (value === undefined || value === null || (typeof value === "string" && value === "")) return t("common.none");
  if (field.type === "group" || Array.isArray(value)) {
    const items = Array.isArray(value) ? value : [];
    return items.length === 0 ? t("common.none") : String(items.length);
  }
  if (field.type === "boolean" || typeof value === "boolean") {
    const truthy = value === true || value === "true";
    return t(truthy ? "common.yes" : "common.no");
  }
  if (field.type === "select" && field.options) {
    const opt = field.options.find((o) => o.value === String(value));
    if (opt?.label) return opt.label;
  }
  return String(value);
}
