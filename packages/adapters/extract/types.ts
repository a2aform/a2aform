// 文档信息提取的候选模型。提取结果只是候选：必须允许用户对照原件核对和更正，不能直接当作已核实事实。

export type EvidenceKind = "signedPage" | "electronicCompletion" | string;

export interface CandidateSource {
  attachmentId: string;
  sha256Hex: string;
  page?: number;
  /** 原文片段，便于用户定位。仅向有权查看该附件的人展示。 */
  excerpt?: string;
}

export interface FieldCandidate {
  key: string; // 表单字段键，或 "evidenceKind" / "allPartiesSigned"
  value: string | boolean | null;
  confidence: number; // 0..1
  extractor: string;
  source: CandidateSource;
}

export type ExtractionStatus = "EXTRACTED" | "NO_TEXT" | "UNAVAILABLE" | "FAILED";

export interface ExtractionResult {
  status: ExtractionStatus;
  attachmentId: string;
  sha256Hex: string;
  candidates: FieldCandidate[];
  /** 始终为 true：候选需要本人核对。 */
  requiresUserReview: true;
  reason?: string;
}

export interface ExtractInput {
  attachmentId: string;
  fieldKey: string;
  mediaType: "application/pdf" | "image/jpeg" | "image/png";
  bytes: Uint8Array;
  sha256Hex: string;
}

/** OCR 或模型适配接口。实现不得修改原件。 */
export interface DocumentExtractor {
  readonly name: string;
  readonly available: boolean;
  extract(input: ExtractInput): Promise<ExtractionResult>;
}
