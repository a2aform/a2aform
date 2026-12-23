// 从文档文字中解析安家补贴试点需要的候选：合同编号、证据类型、双方签署情况、姓名、地址、租期。
// 文字一律当数据处理。无法确定时返回 null（不猜测）。
import type { EvidenceKind } from "./types.ts";

export interface ParsedDocument {
  documentNo: string | null;
  documentNoExcerpt?: string;
  evidenceKind: EvidenceKind | null;
  allPartiesSigned: boolean | null;
  signatureExcerpt?: string;
  renterName: string | null;
  address: string | null;
  leaseStart: string | null;
  leaseEnd: string | null;
}

const NO_LABEL = /(?:合同编号|合同号|契約番号|契約書番号|Contract\s*(?:No\.?|Number|#)|Lease\s*(?:No\.?|Number)|N[úu]mero\s+de\s+contrato|N\.º\s+de\s+contrato)\s*[:：#]?\s*([A-Za-z0-9][A-Za-z0-9-]{1,39})/i;

// 通用表单附件上的编号标签（供应商执照、政务登记、发票等）。只在合同编号标签缺失时使用，安家补贴表的提取结果不变。
const GENERIC_NO_LABEL = /(?:营业执照编号|执照编号|登记编号|注册号|发票号码|发票号|单据编号|申请编号|编[号碼]|番[号號]|登録番号|許可番号|Invoice\s*(?:No\.?|Number|#)|Licen[cs]e\s*(?:No\.?|Number)|Registration\s*(?:No\.?|Number)|Document\s*(?:No\.?|Number)|Reference\s*(?:No\.?|Number)|N[úu]mero\s+de\s+(?:factura|licencia|registro|documento))\s*[:：#]?\s*([A-Za-z0-9][A-Za-z0-9-]{1,39})/i;

const normalizeNo = (v: string) =>
  v
    .normalize("NFKC") // 全角字母、数字与连字符（ＺＬ－２８４６）转为半角
    .replace(/[‐‑‒–—―]/g, "-")
    .toUpperCase();

function line(text: string, labels: RegExp): string | null {
  const m = labels.exec(text);
  if (!m) return null;
  const v = ((m[1] ?? "").split(/\r?\n/)[0] ?? "").trim();
  return v || null;
}

export function parseDocumentText(text: string, fieldKey: string): ParsedDocument {
  const t = text.replace(/\u00a0/g, " ").normalize("NFKC");
  const noMatch = NO_LABEL.exec(t) ?? GENERIC_NO_LABEL.exec(t);
  const documentNo = noMatch?.[1] ? normalizeNo(noMatch[1]) : null;

  let evidenceKind: EvidenceKind | null = null;
  if (fieldKey === "signedProof") {
    if (/电子签[署名]完成证明|電子署名完了証明|electronic\s+signature\s+completion|certificate\s+of\s+completion|certificado\s+de\s+finalizaci[oó]n/i.test(t)) evidenceKind = "electronicCompletion";
    else if (/签字页|签署页|署名ページ|signature\s+page|p[aá]gina\s+de\s+firmas/i.test(t)) evidenceKind = "signedPage";
  }

  let allPartiesSigned: boolean | null = null;
  let signatureExcerpt: string | undefined;
  const statusLine = /(?:签署状态|签名状态|署名状況|Signature\s+status|Signing\s+status|Estado\s+de\s+(?:la\s+)?firma)\s*[:：]\s*([^\n\r]+)/i.exec(t);
  if (statusLine) {
    const v = statusLine[1] ?? "";
    signatureExcerpt = statusLine[0].slice(0, 120);
    if (/双方.{0,6}(已|均已).{0,4}(签署|签字)|completed|fully\s+signed|all\s+parties\s+signed|全員.{0,3}署名済|firmado\s+por\s+(ambas|todas)/i.test(v) && !/未|not|pending|incomplete/i.test(v)) allPartiesSigned = true;
    else if (/未完成|未签|待|仅一方|一方|pending|incomplete|not\s+(yet\s+)?signed|awaiting|未署名|pendiente/i.test(v)) allPartiesSigned = false;
    else allPartiesSigned = null;
  } else if (fieldKey === "signedProof" && evidenceKind === "signedPage") {
    const landlord = /(?:出租方|甲方|Landlord|Lessor|Arrendador)\s*(?:签[名字]|署名|signature)?\s*[:：]\s*([^\n\r]*)/i.exec(t);
    const tenant = /(?:承租方|乙方|Tenant|Lessee|Arrendatario)\s*(?:签[名字]|署名|signature)?\s*[:：]\s*([^\n\r]*)/i.exec(t);
    if (landlord && tenant) {
      const signed = (v: string) => v.trim().length > 0 && !/^[_\-—\s]*$|未签|unsigned/i.test(v.trim());
      signatureExcerpt = `${landlord[0]} | ${tenant[0]}`.slice(0, 120);
      allPartiesSigned = signed(landlord[1] ?? "") && signed(tenant[1] ?? "") ? true : false;
    }
  }

  const dates = [...t.matchAll(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/g)].map((m) => `${m[1]}-${(m[2] ?? "").padStart(2, "0")}-${(m[3] ?? "").padStart(2, "0")}`);
  return {
    documentNo,
    documentNoExcerpt: noMatch ? noMatch[0].slice(0, 120) : undefined,
    evidenceKind,
    allPartiesSigned,
    signatureExcerpt,
    renterName: line(t, /(?:承租人|承租方|Tenant|Lessee|賃借人|Arrendatario)\s*[:：]\s*([^\n\r]+)/i),
    address: line(t, /(?:租赁地址|地址|Address|所在地|Direcci[oó]n)\s*[:：]\s*([^\n\r]+)/i),
    leaseStart: dates[0] ?? null,
    leaseEnd: dates[1] ?? null,
  };
}
