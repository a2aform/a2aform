// 材料一致性检查：把附件的材料事实交给确定性规则。规则本身由 G01 领域层执行；
// 这里负责“事实从哪里来”：人工核对值 > 经办人核对 > 确定性提取 > 已保存的人工声明 > 未知。
// 模型不可用时，用户可在网页上声明证据类型等事实，确定性检查照常运行（AF-006）。

export type FactOrigin = "HUMAN_CORRECTED" | "REVIEWER_CORRECTED" | "EXTRACTED" | "USER_DECLARED" | "UNKNOWN";

export interface Fact<T> {
  value: T | null;
  origin: FactOrigin;
}

export interface AttachmentFacts {
  attachmentId: string;
  fieldKey: string;
  /** 附件 READY 且安全检查通过。未检查文件不能参与判断。 */
  ready: boolean;
  documentNo: Fact<string>;
  evidenceKind: Fact<string>;
  allPartiesSigned: Fact<boolean>;
}

/** 与 reference/flow.py 的 FILES 目录一致的领域输入形状。 */
export interface DomainFileFact {
  documentNo: string | null;
  allPartiesSigned: boolean | null;
  evidenceKind: string | null;
}

export function toDomainFileFact(f: AttachmentFacts | undefined): DomainFileFact | null {
  if (!f || !f.ready) return null;
  return { documentNo: f.documentNo.value, allPartiesSigned: f.allPartiesSigned.value, evidenceKind: f.evidenceKind.value };
}

export interface MaterialIssue {
  key: string;
  code: "INVALID_ATTACHMENT" | "LEASE_NO_MISMATCH" | "SIGNATURES_INCOMPLETE" | "REVIEW_REQUIRED" | "EVIDENCE_NOT_ACCEPTED";
  severity: "BLOCKING" | "WARNING";
  params?: Record<string, string>;
}

const norm = (v: string) => v.trim().toUpperCase();

/**
 * 参考实现（reference/flow.py precheck）中附件相关规则的等价判定，供 G07 自测与 G01 对照。
 * 正式预检以 G01 为准。只报告 signedProof / leasePages 上的问题，不改动其他字段。
 */
export function checkMaterialConsistency(input: {
  leaseNo: string | null;
  files: Record<string, DomainFileFact | null | undefined>;
  acceptedEvidence?: readonly string[];
}): MaterialIssue[] {
  const issues: MaterialIssue[] = [];
  const accepted = input.acceptedEvidence ?? ["signedPage", "electronicCompletion"];
  for (const key of ["leasePages", "signedProof"]) {
    const f = input.files[key];
    if (f === undefined) continue; // 缺失由 MISSING 规则处理
    if (f === null) {
      issues.push({ key, code: "INVALID_ATTACHMENT", severity: "BLOCKING" });
      continue;
    }
    if (key === "signedProof" && f.evidenceKind && !accepted.includes(f.evidenceKind)) {
      issues.push({ key, code: "EVIDENCE_NOT_ACCEPTED", severity: "BLOCKING" });
      continue;
    }
    if (input.leaseNo && f.documentNo && norm(f.documentNo) !== norm(input.leaseNo)) {
      issues.push({ key, code: "LEASE_NO_MISMATCH", severity: "BLOCKING", params: { actual: f.documentNo, expected: input.leaseNo } });
      continue;
    }
    if (key === "signedProof") {
      if (f.allPartiesSigned === false) issues.push({ key, code: "SIGNATURES_INCOMPLETE", severity: "BLOCKING" });
      else if (f.allPartiesSigned === null || f.documentNo === null) issues.push({ key, code: "REVIEW_REQUIRED", severity: "WARNING" });
    } else if (input.leaseNo && f.documentNo === null) {
      issues.push({ key, code: "REVIEW_REQUIRED", severity: "WARNING" });
    }
  }
  return issues;
}

/** 按优先级合并同一事实的多个来源。 */
export function resolveFact<T>(sources: { origin: FactOrigin; value: T | null | undefined }[]): Fact<T> {
  const order: FactOrigin[] = ["REVIEWER_CORRECTED", "HUMAN_CORRECTED", "EXTRACTED", "USER_DECLARED"];
  for (const origin of order) {
    const s = sources.find((x) => x.origin === origin && x.value !== null && x.value !== undefined);
    if (s) return { value: s.value as T, origin };
  }
  return { value: null, origin: "UNKNOWN" };
}
