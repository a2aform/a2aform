import type { Field, Manifest } from "./types";
import { isRelocationFormSlug } from "../../../../packages/forms/src/relocation-identity.ts";

/**
 * 只有内置的安家补贴表单（按表单 slug 识别：relocation、relocation-webonly、relocation-private）
 * 才显示“补贴待审批”“只补交签署证明”等安家补贴专用文案。管理端创建的自定义表单即使复用了
 * 安家补贴的旧规则类型，也使用通用文案（第二十轮）。
 */
export function isRelocationForm(manifest: Pick<Manifest, "slug"> | null | undefined): boolean {
  return isRelocationFormSlug(manifest?.slug);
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
