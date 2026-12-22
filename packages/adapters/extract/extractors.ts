// 提取器实现：确定性 PDF 文本层、可替换的 OCR/模型适配、关闭模型时的空实现，以及组合。
import type { DocumentExtractor, ExtractInput, ExtractionResult, FieldCandidate } from "./types.ts";
import { extractPdfText } from "./pdf-text.ts";
import { parseDocumentText } from "./parse.ts";

const base = (input: ExtractInput, status: ExtractionResult["status"], candidates: FieldCandidate[], reason?: string): ExtractionResult => ({
  status,
  attachmentId: input.attachmentId,
  sha256Hex: input.sha256Hex,
  candidates,
  requiresUserReview: true,
  reason,
});

function candidatesFrom(input: ExtractInput, text: string, extractor: string, confidence: number, pageOf?: (key: string) => number | undefined): FieldCandidate[] {
  const p = parseDocumentText(text, input.fieldKey);
  const out: FieldCandidate[] = [];
  const src = (excerpt?: string) => ({ attachmentId: input.attachmentId, sha256Hex: input.sha256Hex, excerpt, page: pageOf?.(excerpt ?? "") });
  if (p.documentNo) out.push({ key: input.fieldKey === "leasePages" ? "leaseNo" : `${input.fieldKey}.documentNo`, value: p.documentNo, confidence, extractor, source: src(p.documentNoExcerpt) });
  if (input.fieldKey === "leasePages") {
    if (p.renterName) out.push({ key: "renterName", value: p.renterName, confidence, extractor, source: src(p.renterName) });
    if (p.address) out.push({ key: "address", value: p.address, confidence, extractor, source: src(p.address) });
    if (p.leaseStart) out.push({ key: "leaseStart", value: p.leaseStart, confidence, extractor, source: src(p.leaseStart) });
    if (p.leaseEnd) out.push({ key: "leaseEnd", value: p.leaseEnd, confidence, extractor, source: src(p.leaseEnd) });
  }
  if (input.fieldKey === "signedProof") {
    if (p.evidenceKind) out.push({ key: "signedProof.evidenceKind", value: p.evidenceKind, confidence, extractor, source: src(p.evidenceKind) });
    out.push({ key: "signedProof.allPartiesSigned", value: p.allPartiesSigned, confidence: p.allPartiesSigned === null ? 0 : confidence, extractor, source: src(p.signatureExcerpt) });
  }
  return out;
}

/** 确定性提取：读取 PDF 自带文本层。无需模型或外部服务。图片没有文本层，返回 NO_TEXT。 */
export class PdfTextLayerExtractor implements DocumentExtractor {
  readonly name = "pdf-text-layer";
  readonly available = true;
  async extract(input: ExtractInput): Promise<ExtractionResult> {
    if (input.mediaType !== "application/pdf") return base(input, "NO_TEXT", [], "IMAGE_REQUIRES_OCR_OR_MANUAL_ENTRY");
    try {
      const { text, pages } = await extractPdfText(input.bytes);
      if (!text.trim()) return base(input, "NO_TEXT", [], "PDF_HAS_NO_TEXT_LAYER");
      const pageOf = (excerpt: string) => {
        if (!excerpt) return undefined;
        const n = (x: string) => x.replace(/\u00a0/g, " ").normalize("NFKC");
        const needle = n(excerpt).slice(0, 12);
        const i = pages.findIndex((p) => n(p).includes(needle));
        return i >= 0 ? i + 1 : undefined;
      };
      return base(input, "EXTRACTED", candidatesFrom(input, text, this.name, 0.9, pageOf));
    } catch {
      return base(input, "FAILED", [], "PDF_PARSE_FAILED");
    }
  }
}

/** 关闭模型、OCR 与自动提取：返回 UNAVAILABLE，不产生候选。人工填写与确定性规则检查不受影响。 */
export class DisabledExtractor implements DocumentExtractor {
  readonly name = "disabled";
  readonly available = false;
  async extract(input: ExtractInput): Promise<ExtractionResult> {
    return base(input, "UNAVAILABLE", [], "EXTRACTION_DISABLED");
  }
}

/**
 * OCR / 模型服务适配。服务返回纯文本或结构化字段；输出一律视为候选数据，
 * 过滤未知键，并强制 requiresUserReview。网络或响应错误返回 FAILED/UNAVAILABLE，不抛给业务流程。
 */
export class HttpModelExtractor implements DocumentExtractor {
  readonly name: string;
  readonly available = true;
  private endpoint: string;
  private token?: string;
  private timeoutMs: number;
  private fetchImpl: typeof fetch;
  constructor(options: { endpoint: string; token?: string; timeoutMs?: number; name?: string; fetchImpl?: typeof fetch }) {
    this.endpoint = options.endpoint;
    this.token = options.token;
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.name = options.name ?? "http-model";
    this.fetchImpl = options.fetchImpl ?? fetch;
  }
  async extract(input: ExtractInput): Promise<ExtractionResult> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const headers: Record<string, string> = { "content-type": input.mediaType, "x-field-key": input.fieldKey };
      if (this.token) headers.authorization = `Bearer ${this.token}`;
      const res = await this.fetchImpl(this.endpoint, { method: "POST", headers, body: input.bytes as unknown as BodyInit, signal: ctrl.signal });
      if (!res.ok) return base(input, "UNAVAILABLE", [], `HTTP_${res.status}`);
      const body = (await res.json()) as { text?: string; fields?: Record<string, unknown> };
      if (typeof body.text === "string" && body.text.trim()) return base(input, "EXTRACTED", candidatesFrom(input, body.text, this.name, 0.7));
      if (body.fields && typeof body.fields === "object") {
        const allowed = new Set(["leaseNo", "renterName", "address", "leaseStart", "leaseEnd", "signedProof.documentNo", "signedProof.evidenceKind", "signedProof.allPartiesSigned"]);
        const cands: FieldCandidate[] = [];
        for (const [k, v] of Object.entries(body.fields)) {
          if (!allowed.has(k)) continue;
          if (typeof v !== "string" && typeof v !== "boolean" && v !== null) continue;
          cands.push({ key: k, value: v, confidence: 0.6, extractor: this.name, source: { attachmentId: input.attachmentId, sha256Hex: input.sha256Hex } });
        }
        return base(input, cands.length ? "EXTRACTED" : "NO_TEXT", cands);
      }
      return base(input, "NO_TEXT", []);
    } catch {
      return base(input, "UNAVAILABLE", [], "MODEL_UNREACHABLE");
    } finally {
      clearTimeout(timer);
    }
  }
}

/** 依次尝试：前一个得到 EXTRACTED 即返回；否则尝试下一个。全部不可用时返回 UNAVAILABLE。 */
export class FallbackExtractor implements DocumentExtractor {
  readonly name: string;
  private list: DocumentExtractor[];
  constructor(list: DocumentExtractor[]) {
    this.list = list;
    this.name = list.map((e) => e.name).join(">");
  }
  get available() {
    return this.list.some((e) => e.available);
  }
  async extract(input: ExtractInput): Promise<ExtractionResult> {
    let last: ExtractionResult | null = null;
    for (const e of this.list) {
      if (!e.available) continue;
      const r = await e.extract(input);
      if (r.status === "EXTRACTED") return r;
      last = r;
    }
    return last ?? base(input, "UNAVAILABLE", [], "EXTRACTION_DISABLED");
  }
}
