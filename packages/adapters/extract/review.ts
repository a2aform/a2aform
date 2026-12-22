// 候选核对与更正记录。区分提取值与人工更正值；原件不被改写（AF-036）。
import type { FieldCandidate } from "./types.ts";

export type ReviewDecision =
  | { kind: "ACCEPT" }
  | { kind: "CORRECT"; value: string | boolean | null }
  | { kind: "REJECT" };

export interface FieldProvenance {
  key: string;
  /** 最终用于校验与提交的值。 */
  value: string | boolean | null;
  origin: "USER_ENTERED" | "EXTRACTED_ACCEPTED" | "HUMAN_CORRECTED" | "REVIEWER_CORRECTED";
  extracted?: {
    value: string | boolean | null;
    extractor: string;
    attachmentId: string;
    sha256Hex: string;
    page?: number;
    excerpt?: string;
  };
  correctedBy?: string;
  correctedAt?: number;
}

/** 每个字段的候选与更正历史，可序列化存入 cases.sources_json（由 G03 落库）。 */
export interface ReviewLedger {
  fields: Record<string, FieldProvenance>;
  history: (FieldProvenance & { recordedAt: number })[];
}

export const emptyLedger = (): ReviewLedger => ({ fields: {}, history: [] });

export function recordUserEntry(ledger: ReviewLedger, key: string, value: string | boolean | null, at: number): ReviewLedger {
  const prev = ledger.fields[key];
  const next: FieldProvenance = { key, value, origin: prev?.extracted ? "HUMAN_CORRECTED" : "USER_ENTERED", extracted: prev?.extracted };
  return { fields: { ...ledger.fields, [key]: next }, history: [...ledger.history, { ...next, recordedAt: at }] };
}

/** 用户或经办人对某个候选作出决定。CORRECT 保存更正值并保留提取值与来源。 */
export function reviewCandidate(
  ledger: ReviewLedger,
  candidate: FieldCandidate,
  decision: ReviewDecision,
  actor: { principalId: string; role: "applicant" | "reviewer" },
  at: number,
): ReviewLedger {
  const extracted = {
    value: candidate.value,
    extractor: candidate.extractor,
    attachmentId: candidate.source.attachmentId,
    sha256Hex: candidate.source.sha256Hex,
    page: candidate.source.page,
    excerpt: candidate.source.excerpt,
  };
  if (decision.kind === "REJECT") {
    const prev = ledger.fields[candidate.key];
    const entry: FieldProvenance = prev ? { ...prev } : { key: candidate.key, value: null, origin: "USER_ENTERED" };
    return { fields: ledger.fields, history: [...ledger.history, { ...entry, extracted, recordedAt: at }] };
  }
  const corrected = decision.kind === "CORRECT";
  const next: FieldProvenance = {
    key: candidate.key,
    value: corrected ? decision.value : candidate.value,
    origin: corrected ? (actor.role === "reviewer" ? "REVIEWER_CORRECTED" : "HUMAN_CORRECTED") : "EXTRACTED_ACCEPTED",
    extracted,
    correctedBy: corrected ? actor.principalId : undefined,
    correctedAt: corrected ? at : undefined,
  };
  return { fields: { ...ledger.fields, [candidate.key]: next }, history: [...ledger.history, { ...next, recordedAt: at }] };
}

/** 取用于规则校验的有效值：人工更正优先于提取值。 */
export function effectiveValue(ledger: ReviewLedger, key: string): string | boolean | null | undefined {
  return ledger.fields[key]?.value;
}
