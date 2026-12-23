// A2A Form · 运行时从表单定义推断行为：人工复核例外字段、签署类附件字段。不依赖固定字段名。

export interface RuntimeFieldLike {
  key: string;
  type: string;
}

export interface RuntimeRuleLike {
  op: string;
  keys: readonly string[];
}

export interface ManualReviewManifest {
  allowManualReview?: boolean;
  manualReviewFieldKey?: string;
  fields?: readonly RuntimeFieldLike[];
  rules?: readonly RuntimeRuleLike[];
}

/**
 * 人工复核例外针对的附件字段：
 * 1. 定义显式给出 manualReviewFieldKey；
 * 2. 否则沿用安家补贴表的 signedProof（该字段存在时）；
 * 3. 否则取 allowedEvidence / allPartiesSigned 规则引用的附件；
 * 4. 否则表单只有一个附件字段时取它；
 * 5. 否则回退 signedProof（与旧行为一致：不存在的字段视为缺失）。
 */
export function resolveManualReviewFieldKey(manifest: ManualReviewManifest | null | undefined): string {
  const fields = manifest?.fields ?? [];
  const explicit = manifest?.manualReviewFieldKey;
  if (typeof explicit === "string" && explicit && fields.some((f) => f.key === explicit && f.type === "attachment")) return explicit;
  if (fields.some((f) => f.key === "signedProof")) return "signedProof";
  const attachments = new Set(fields.filter((f) => f.type === "attachment").map((f) => f.key));
  for (const r of manifest?.rules ?? []) {
    if ((r.op === "allowedEvidence" || r.op === "allPartiesSigned") && r.keys[0] && attachments.has(r.keys[0])) return r.keys[0];
  }
  if (attachments.size === 1) return [...attachments][0]!;
  return "signedProof";
}

/**
 * 附件是否按“签署证明”提取证据类型与签署情况：
 * 字段为 signedProof（旧行为），或定义中的 allowedEvidence / allPartiesSigned 规则引用了该附件。
 */
export function isSigningEvidenceField(manifest: ManualReviewManifest | null | undefined, fieldKey: string): boolean {
  if (fieldKey === "signedProof") return true;
  return (manifest?.rules ?? []).some((r) => (r.op === "allowedEvidence" || r.op === "allPartiesSigned") && r.keys.includes(fieldKey));
}

export const GENERIC_RULE_OPS: ReadonlySet<string> = new Set([
  "required",
  "format",
  "length",
  "numericRange",
  "pattern",
  "compare",
  "requiredWhen",
  "attachmentMatchesField",
]);

export function isGenericRuleOp(op: string): boolean {
  return GENERIC_RULE_OPS.has(op);
}
