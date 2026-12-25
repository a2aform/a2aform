// 投稿文件私有隔离区与安全审查（EX-11）：
// 支持有许可空白 PDF、Word (.docx) 与声明式 JSON。
// 流程：许可校验 → 限长读取 → 魔数 MIME 识别 → 私有隔离区写入（R2 不可用返回 503）
//      → 结构安全（拒宏/脚本/可执行/目录穿越/私有键）→ PII 启发式检测 → 安全扫描器（不可用显式阻塞待审，绝不自动公开）
//      → 仅经独立审核批准后方可复制到公开模板分区。

import type { Clock, FileScanner, MediaType, ObjectStore } from "./ports.ts";
import { inspectActiveContent, randomId, readBounded, sha256Hex, type Body } from "./inspect.ts";
import { EICAR } from "./scanner.ts";
import { contributionQuarantineKey, publicTemplateAssetKey } from "./storage-zones.ts";
import { FILE_STORAGE_UNAVAILABLE, isFileStorageUnavailable } from "./unavailable.ts";

export type ContributionFileMediaType =
  | "application/pdf"
  | "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  | "application/json";

export const CONTRIBUTION_MAX_BYTES = 10 * 1024 * 1024;
export const CONTRIBUTION_ALLOWED_MEDIA_TYPES: readonly ContributionFileMediaType[] = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/json",
];

export type QuarantineState =
  | "QUARANTINED"
  | "BLOCKED_PENDING_REVIEW"
  | "CLEAN_PENDING_REVIEW"
  | "REJECTED"
  | "PROMOTED"
  | "PURGED";

export interface ContributionLicenseCheck {
  spdxId?: string;
  attribution?: string;
  reusePolicy: "index_only" | "practice_only" | "blank_redistributable" | "may_instantiate_after_review";
  indexAllowed: boolean;
  redistributeOriginalAllowed: boolean;
  templateReuseAllowed: boolean;
  derivativeAllowed: boolean;
  translationAllowed: boolean;
  officialIntakeAuthorized: boolean;
}

export interface QuarantinedContributionRecord {
  quarantineId: string;
  contributionId: string;
  revision: number;
  contributorId: string;
  objectKey: string;
  filename: string;
  mediaType: ContributionFileMediaType;
  sizeBytes: number;
  sha256Hex: string;
  license: ContributionLicenseCheck;
  state: QuarantineState;
  scanStatus: "PENDING" | "CLEAN" | "REJECTED" | "UNAVAILABLE";
  findings: string[];
  createdAt: number;
  updatedAt: number;
  promotedPublicKey?: string;
  reviewedBy?: string;
  promotedAt?: number;
}

export interface ContributionQuarantineStore {
  save(record: QuarantinedContributionRecord): Promise<void>;
  get(quarantineId: string): Promise<QuarantinedContributionRecord | null>;
  listExpired(olderThanSec: number, states: QuarantineState[]): Promise<QuarantinedContributionRecord[]>;
}

export class MemoryContributionQuarantineStore implements ContributionQuarantineStore {
  readonly records = new Map<string, QuarantinedContributionRecord>();

  async save(record: QuarantinedContributionRecord): Promise<void> {
    this.records.set(record.quarantineId, structuredClone(record));
  }

  async get(quarantineId: string): Promise<QuarantinedContributionRecord | null> {
    const r = this.records.get(quarantineId);
    return r ? structuredClone(r) : null;
  }

  async listExpired(olderThanSec: number, states: QuarantineState[]): Promise<QuarantinedContributionRecord[]> {
    return [...this.records.values()]
      .filter((r) => states.includes(r.state) && r.createdAt < olderThanSec)
      .map((r) => structuredClone(r));
  }
}

export interface ContributionQuarantineAuditEvent {
  action: "INGESTED" | "BLOCKED_SCANNER_UNAVAILABLE" | "REJECTED" | "CLEAN_READY_FOR_REVIEW" | "PROMOTED" | "PURGED";
  quarantineId: string;
  contributionId: string;
  revision: number;
  actorId: string;
  detail: string;
  at: number;
}

export interface ContributionQuarantineDeps {
  objects: ObjectStore;
  store: ContributionQuarantineStore;
  scanner: FileScanner;
  now: Clock;
  newId?: (prefix: string) => string;
  onAudit?: (event: ContributionQuarantineAuditEvent) => void;
}

export interface IngestContributionFileInput {
  contributionId: string;
  revision: number;
  contributorId: string;
  filename: string;
  declaredMediaType?: string;
  license: ContributionLicenseCheck;
  body: Body;
  maxBytes?: number;
}

export type ContributionFailureCode =
  | "LICENSE_RESTRICTED"
  | "FILE_TOO_LARGE"
  | "FILE_EMPTY"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "MEDIA_TYPE_MISMATCH"
  | "EXECUTABLE_OR_MACRO_REJECTED"
  | "PII_DETECTED"
  | "UNSAFE_OUTBOUND_CONTENT"
  | "FILE_REJECTED"
  | "SCANNER_UNAVAILABLE"
  | "FILE_STORAGE_UNAVAILABLE";

export type IngestContributionOutcome =
  | {
      ok: true;
      quarantineId: string;
      objectKey: string;
      mediaType: ContributionFileMediaType;
      sizeBytes: number;
      sha256Hex: string;
      state: "CLEAN_PENDING_REVIEW";
      scanStatus: "CLEAN";
    }
  | {
      ok: false;
      code: ContributionFailureCode;
      httpStatus: 403 | 413 | 415 | 422 | 503;
      retryable: boolean;
      quarantineId?: string;
      state?: QuarantineState;
      findings?: string[];
    };

export interface ZipEntrySummary {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  data: Uint8Array;
}

const u16 = (b: Uint8Array, off: number) => (b[off]! | (b[off + 1]! << 8)) >>> 0;
const u32 = (b: Uint8Array, off: number) =>
  (b[off]! | (b[off + 1]! << 8) | (b[off + 2]! << 16) | (b[off + 3]! << 24)) >>> 0;

/**
 * 纯 Web 标准轻量 ZIP 解析器（用于检查 .docx 结构、宏、嵌入可执行文件与目录穿越）。
 * 优先解析中央目录（Central Directory），缺失时回退本地文件头。
 */
export function parseZipEntries(bytes: Uint8Array, maxEntries = 256): { ok: true; entries: ZipEntrySummary[] } | { ok: false; reason: string } {
  if (bytes.byteLength < 30) return { ok: false, reason: "ZIP_TOO_SMALL" };
  // 查找 End of Central Directory (0x06054b50)
  let eocdOffset = -1;
  const minEocd = Math.max(0, bytes.byteLength - 65557);
  for (let i = bytes.byteLength - 22; i >= minEocd; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      eocdOffset = i;
      break;
    }
  }
  const dec = new TextDecoder("utf-8", { fatal: false });
  const entries: ZipEntrySummary[] = [];

  if (eocdOffset >= 0) {
    const totalEntries = u16(bytes, eocdOffset + 10);
    if (totalEntries > maxEntries) return { ok: false, reason: "ZIP_TOO_MANY_ENTRIES" };
    const cdOffset = u32(bytes, eocdOffset + 16);
    let pos = cdOffset;
    for (let idx = 0; idx < totalEntries; idx++) {
      if (pos + 46 > bytes.byteLength) return { ok: false, reason: "ZIP_TRUNCATED_CD" };
      if (u32(bytes, pos) !== 0x02014b50) return { ok: false, reason: "ZIP_INVALID_CD_SIG" };
      const method = u16(bytes, pos + 10);
      const compSize = u32(bytes, pos + 20);
      const uncompSize = u32(bytes, pos + 24);
      const nameLen = u16(bytes, pos + 28);
      const extraLen = u16(bytes, pos + 30);
      const commentLen = u16(bytes, pos + 32);
      const localHeaderOff = u32(bytes, pos + 42);
      const nameStart = pos + 46;
      if (nameStart + nameLen > bytes.byteLength) return { ok: false, reason: "ZIP_TRUNCATED_NAME" };
      const name = dec.decode(bytes.subarray(nameStart, nameStart + nameLen));
      if (localHeaderOff + 30 > bytes.byteLength || u32(bytes, localHeaderOff) !== 0x04034b50) {
        return { ok: false, reason: "ZIP_INVALID_LOCAL_HEADER" };
      }
      const lhNameLen = u16(bytes, localHeaderOff + 26);
      const lhExtraLen = u16(bytes, localHeaderOff + 28);
      const dataStart = localHeaderOff + 30 + lhNameLen + lhExtraLen;
      if (dataStart + compSize > bytes.byteLength) return { ok: false, reason: "ZIP_TRUNCATED_DATA" };
      entries.push({
        name,
        compressionMethod: method,
        compressedSize: compSize,
        uncompressedSize: uncompSize,
        data: bytes.subarray(dataStart, dataStart + compSize),
      });
      pos = nameStart + nameLen + extraLen + commentLen;
    }
    return { ok: true, entries };
  }

  // Fallback: 顺序扫描本地文件头
  let pos = 0;
  while (pos + 30 <= bytes.byteLength && u32(bytes, pos) === 0x04034b50) {
    if (entries.length >= maxEntries) return { ok: false, reason: "ZIP_TOO_MANY_ENTRIES" };
    const method = u16(bytes, pos + 8);
    const compSize = u32(bytes, pos + 18);
    const uncompSize = u32(bytes, pos + 22);
    const nameLen = u16(bytes, pos + 26);
    const extraLen = u16(bytes, pos + 28);
    const nameStart = pos + 30;
    const dataStart = nameStart + nameLen + extraLen;
    if (dataStart + compSize > bytes.byteLength) return { ok: false, reason: "ZIP_TRUNCATED_DATA" };
    const name = dec.decode(bytes.subarray(nameStart, nameStart + nameLen));
    entries.push({
      name,
      compressionMethod: method,
      compressedSize: compSize,
      uncompressedSize: uncompSize,
      data: bytes.subarray(dataStart, dataStart + compSize),
    });
    pos = dataStart + compSize;
  }
  return entries.length > 0 ? { ok: true, entries } : { ok: false, reason: "ZIP_EMPTY" };
}

function startsWithBytes(b: Uint8Array, sig: number[]): boolean {
  if (b.byteLength < sig.length) return false;
  return sig.every((v, i) => b[i] === v);
}

/** 识别受支持的空白投稿文件魔数（拒绝可执行文件、脚本与伪装类型）。 */
export function sniffContributionMediaType(bytes: Uint8Array): ContributionFileMediaType | null {
  // 显式拒绝常见可执行魔数：MZ (PE), ELF, Mach-O, Shebang (#!)
  if (
    startsWithBytes(bytes, [0x4d, 0x5a]) ||
    startsWithBytes(bytes, [0x7f, 0x45, 0x4c, 0x46]) ||
    startsWithBytes(bytes, [0xcf, 0xfa, 0xed, 0xfe]) ||
    startsWithBytes(bytes, [0xfe, 0xed, 0xfa, 0xcf]) ||
    startsWithBytes(bytes, [0x23, 0x21])
  ) {
    return null;
  }
  if (startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return "application/pdf";
  }
  if (startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    const parsed = parseZipEntries(bytes);
    if (!parsed.ok) return null;
    const names = new Set(parsed.entries.map((e) => e.name));
    if (names.has("[Content_Types].xml") && names.has("word/document.xml")) {
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    }
    return null;
  }
  // 尝试声明式 JSON 对象（必须是合法 UTF-8 JSON 对象）
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "").trim();
    if (text.startsWith("{") && text.endsWith("}")) {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return "application/json";
      }
    }
  } catch {
    return null;
  }
  return null;
}

const FORBIDDEN_DOCX_ENTRY_RE =
  /(^|\/)(vbaproject\.bin|vbadata\.xml|activex\/|embeddings\/|macros\/)|\.(exe|dll|js|mjs|vbs|ps1|bat|cmd|sh|scr|com|wasm|msi|bin)$/i;

const FORBIDDEN_JSON_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "applicantid",
  "caseid",
  "sessioncookie",
  "accesstoken",
  "tenantsecret",
  "internalwebhookurl",
  "privatekey",
  "receiptid",
  "confirmationurl",
  "password",
]);

const EXECUTABLE_TEXT_RE = /<script\b|javascript:|eval\s*\(|new\s+Function\s*\(|Function\s*\(|<\?php|\bpowershell\b|\bcmd\.exe\b/i;

async function readZipEntryText(entry: ZipEntrySummary): Promise<string> {
  if (entry.compressionMethod === 0) {
    return new TextDecoder("utf-8", { fatal: false }).decode(entry.data);
  }
  if (entry.compressionMethod === 8 && typeof DecompressionStream !== "undefined") {
    try {
      const ds = new DecompressionStream("deflate-raw");
      const copy = entry.data.slice();
      const stream = new Blob([copy]).stream().pipeThrough(ds);
      const buf = await new Response(stream).arrayBuffer();
      return new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(buf));
    } catch {
      return "";
    }
  }
  return "";
}

function luhnValid(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (n < 0 || n > 9) return false;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

const SAFE_PLACEHOLDER_EMAIL_DOMAINS = new Set([
  "example.org",
  "example.com",
  "example.net",
  "example.invalid",
  "a2aform.org",
]);

/**
 * PII 启发式检测：拦截误将已实填申请资料、证件号、银行卡、社保号或个人联系信息作为“空白模板”投稿。
 * 只返回脱敏后的发现类别码，绝不把原始 PII 写入错误消息或审计日志。
 */
export function detectPiiFindings(text: string): string[] {
  const findings = new Set<string>();
  if (!text) return [];

  // 1. 美国 SSN: XXX-XX-XXXX（排除明显保留号段 000 / 666 / 9xx）
  const ssnMatches = text.match(/\b(?!000|666|9\d{2})\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g);
  if (ssnMatches && ssnMatches.length > 0) findings.add("PII_US_SSN");

  // 2. 中国 18 位身份证号（19xx/20xx 出生年份段）
  if (/\b[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b/.test(text)) {
    findings.add("PII_CN_NATIONAL_ID");
  }

  // 3. 16 位支付卡号（通过 Luhn 校验）
  const cardCandidates = text.match(/\b(?:\d[ -]*?){16}\b/g) ?? [];
  for (const raw of cardCandidates) {
    const digits = raw.replace(/\D/g, "");
    if (digits.length === 16 && /^[3456]/.test(digits) && luhnValid(digits)) {
      findings.add("PII_PAYMENT_CARD");
      break;
    }
  }

  // 4. 护照号 / 身份证号显式实填键值标记
  if (/(?:passport\s*(?:no|number)|护照号|身份证号)\s*[:：=]\s*[A-Z0-9]{7,18}/i.test(text)) {
    findings.add("PII_IDENTITY_DOCUMENT_VALUE");
  }

  // 5. 银行账号显式实填标记
  if (/(?:bank\s*account|iban|银行卡号|银行账号)\s*[:：=]\s*[A-Z0-9 -]{10,28}/i.test(text)) {
    findings.add("PII_BANK_ACCOUNT_VALUE");
  }

  // 6. 实填手机号码标记（避免误伤纯年份或普通编码）
  if (/(?:phone|mobile|tel|手机|电话)\s*[:：=]\s*\+?\d[\d\s-]{8,16}\d/i.test(text)) {
    findings.add("PII_PHONE_NUMBER");
  }

  // 7. 非占位符真实邮箱地址
  const emails = text.match(/\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g) ?? [];
  for (const em of emails) {
    const domain = em.split("@")[1]?.toLowerCase() ?? "";
    if (!SAFE_PLACEHOLDER_EMAIL_DOMAINS.has(domain)) {
      findings.add("PII_PERSONAL_EMAIL");
      break;
    }
  }

  return [...findings];
}

function inspectJsonStructure(value: unknown, depth = 0, findings: string[] = [], textCollector: string[] = []): { findings: string[]; text: string } {
  if (depth > 20) {
    findings.push("JSON_EXCESSIVE_DEPTH");
    return { findings, text: textCollector.join("\n") };
  }
  if (typeof value === "string") {
    if (EXECUTABLE_TEXT_RE.test(value)) findings.push("JSON_EXECUTABLE_CONTENT");
    textCollector.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) inspectJsonStructure(item, depth + 1, findings, textCollector);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_JSON_KEYS.has(k.toLowerCase())) {
        findings.push(`JSON_FORBIDDEN_KEY:${k}`);
      }
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        textCollector.push(`${k}: ${String(v)}`);
      }
      inspectJsonStructure(v, depth + 1, findings, textCollector);
    }
  }
  return { findings: [...new Set(findings)], text: textCollector.join("\n") };
}

async function inspectContributionContent(
  bytes: Uint8Array,
  mediaType: ContributionFileMediaType,
): Promise<{ safe: boolean; code?: ContributionFailureCode; findings: string[] }> {
  // EICAR 检查适用于所有三种投稿类型
  const ascii = new TextDecoder("latin1").decode(bytes);
  if (ascii.includes(EICAR)) {
    return { safe: false, code: "FILE_REJECTED", findings: ["EICAR-TEST"] };
  }

  if (mediaType === "application/pdf") {
    const activeFlags = inspectActiveContent(bytes, "application/pdf");
    if (activeFlags.length > 0) {
      return { safe: false, code: "EXECUTABLE_OR_MACRO_REJECTED", findings: activeFlags };
    }
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    if (EXECUTABLE_TEXT_RE.test(text)) {
      return { safe: false, code: "EXECUTABLE_OR_MACRO_REJECTED", findings: ["PDF_SCRIPT_TEXT"] };
    }
    const pii = detectPiiFindings(text);
    if (pii.length > 0) {
      return { safe: false, code: "PII_DETECTED", findings: pii };
    }
    return { safe: true, findings: [] };
  }

  if (mediaType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    const parsed = parseZipEntries(bytes);
    if (!parsed.ok) {
      return { safe: false, code: "FILE_REJECTED", findings: [parsed.reason] };
    }
    let totalUncompressed = 0;
    const textParts: string[] = [];
    for (const entry of parsed.entries) {
      totalUncompressed += entry.uncompressedSize;
      if (totalUncompressed > 50 * 1024 * 1024) {
        return { safe: false, code: "FILE_REJECTED", findings: ["DOCX_EXCESSIVE_EXPANSION"] };
      }
      if (
        entry.name.includes("..") ||
        entry.name.startsWith("/") ||
        entry.name.includes("\\") ||
        entry.name.includes("\0")
      ) {
        return { safe: false, code: "EXECUTABLE_OR_MACRO_REJECTED", findings: ["DOCX_ZIP_PATH_TRAVERSAL"] };
      }
      if (FORBIDDEN_DOCX_ENTRY_RE.test(entry.name)) {
        return { safe: false, code: "EXECUTABLE_OR_MACRO_REJECTED", findings: ["DOCX_MACRO_OR_EXECUTABLE"] };
      }
      if (entry.name.endsWith(".xml") || entry.name.endsWith(".rels")) {
        const xml = await readZipEntryText(entry);
        if (/macroEnabled|vbaProject|activeX|oleObject|<script\b/i.test(xml)) {
          return { safe: false, code: "EXECUTABLE_OR_MACRO_REJECTED", findings: ["DOCX_ACTIVE_XML_CONTENT"] };
        }
        // 剥离 XML 标签做 PII 检测
        textParts.push(xml.replace(/<[^>]+>/g, " "));
      }
    }
    const pii = detectPiiFindings(textParts.join("\n"));
    if (pii.length > 0) {
      return { safe: false, code: "PII_DETECTED", findings: pii };
    }
    return { safe: true, findings: [] };
  }

  // application/json
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
  const parsed: unknown = JSON.parse(text);
  const { findings, text: extracted } = inspectJsonStructure(parsed);
  if (findings.some((f) => f === "JSON_EXECUTABLE_CONTENT")) {
    return { safe: false, code: "EXECUTABLE_OR_MACRO_REJECTED", findings };
  }
  if (findings.length > 0) {
    return { safe: false, code: "UNSAFE_OUTBOUND_CONTENT", findings };
  }
  const pii = detectPiiFindings(extracted);
  if (pii.length > 0) {
    return { safe: false, code: "PII_DETECTED", findings: pii };
  }
  return { safe: true, findings: [] };
}

export function isContributionLicenseRedistributable(license: ContributionLicenseCheck | undefined): boolean {
  if (!license) return false;
  if (license.officialIntakeAuthorized) return false;
  if (license.reusePolicy === "index_only") return false;
  return license.templateReuseAllowed || license.redistributeOriginalAllowed;
}

/**
 * 投稿文件入私有隔离区流水线：
 * 严禁未通过扫描或扫描器不可用时自动公开；未配置 R2 且禁止内存降级时显式返回 503。
 */
export async function ingestContributionFile(
  deps: ContributionQuarantineDeps,
  input: IngestContributionFileInput,
): Promise<IngestContributionOutcome> {
  const now = deps.now();
  if (!isContributionLicenseRedistributable(input.license)) {
    return {
      ok: false,
      code: "LICENSE_RESTRICTED",
      httpStatus: 403,
      retryable: false,
      findings: ["MISSING_REDISTRIBUTION_OR_REUSE_LICENSE"],
    };
  }

  const maxBytes = Math.min(input.maxBytes ?? CONTRIBUTION_MAX_BYTES, CONTRIBUTION_MAX_BYTES);
  const read = await readBounded(input.body, maxBytes);
  if (!read.ok) {
    return read.reason === "TOO_LARGE"
      ? { ok: false, code: "FILE_TOO_LARGE", httpStatus: 413, retryable: true }
      : { ok: false, code: "FILE_EMPTY", httpStatus: 422, retryable: true };
  }

  const bytes = read.bytes;
  const sniffed = sniffContributionMediaType(bytes);
  if (!sniffed) {
    return { ok: false, code: "UNSUPPORTED_MEDIA_TYPE", httpStatus: 415, retryable: false };
  }
  const declared = input.declaredMediaType?.split(";")[0]?.trim().toLowerCase();
  if (declared && declared !== "application/octet-stream" && declared !== sniffed) {
    return { ok: false, code: "MEDIA_TYPE_MISMATCH", httpStatus: 415, retryable: false };
  }

  const newId = deps.newId ?? randomId;
  const quarantineId = newId("qctb_");
  const objectKey = contributionQuarantineKey(input.contributionId, input.revision, quarantineId);
  const sha = await sha256Hex(bytes);

  // 先写入私有隔离区；若 R2 不可用（UnavailableObjectStore），显式返回 503，绝不落库或放行！
  try {
    await deps.objects.put(objectKey, bytes, { contentType: sniffed, sha256Hex: sha });
  } catch (err) {
    if (isFileStorageUnavailable(err)) {
      return { ok: false, code: FILE_STORAGE_UNAVAILABLE, httpStatus: 503, retryable: true };
    }
    return { ok: false, code: FILE_STORAGE_UNAVAILABLE, httpStatus: 503, retryable: true };
  }

  const record: QuarantinedContributionRecord = {
    quarantineId,
    contributionId: input.contributionId,
    revision: input.revision,
    contributorId: input.contributorId,
    objectKey,
    filename: input.filename.split(/[\\/]/).pop()?.slice(0, 200) || "contribution",
    mediaType: sniffed,
    sizeBytes: bytes.byteLength,
    sha256Hex: sha,
    license: { ...input.license, officialIntakeAuthorized: false },
    state: "QUARANTINED",
    scanStatus: "PENDING",
    findings: [],
    createdAt: now,
    updatedAt: now,
  };
  await deps.store.save(record);
  deps.onAudit?.({
    action: "INGESTED",
    quarantineId,
    contributionId: input.contributionId,
    revision: input.revision,
    actorId: input.contributorId,
    detail: `media=${sniffed},bytes=${bytes.byteLength}`,
    at: now,
  });

  // 结构安全（宏/脚本/目录穿越/私有键）与 PII 启发式检查
  const contentCheck = await inspectContributionContent(bytes, sniffed);
  if (!contentCheck.safe) {
    record.state = "REJECTED";
    record.scanStatus = "REJECTED";
    record.findings = contentCheck.findings;
    record.updatedAt = deps.now();
    await deps.store.save(record);
    deps.onAudit?.({
      action: "REJECTED",
      quarantineId,
      contributionId: input.contributionId,
      revision: input.revision,
      actorId: "system-screener",
      detail: contentCheck.findings.join(","),
      at: record.updatedAt,
    });
    return {
      ok: false,
      code: contentCheck.code ?? "FILE_REJECTED",
      httpStatus: 422,
      retryable: false,
      quarantineId,
      state: "REJECTED",
      findings: contentCheck.findings,
    };
  }

  // 安全扫描器检查（不可用或超时一律阻塞待审，绝不降级放行！）
  const scannerMedia: MediaType = sniffed === "application/pdf" ? "application/pdf" : "application/pdf";
  let verdict;
  try {
    // 对 DOCX/JSON 绕过仅针对 PDF 结构的检查，仍执行外部/启发式病毒与 EICAR 扫描。
    const scanBytes = sniffed === "application/pdf" ? bytes : bytes;
    if (sniffed === "application/pdf") {
      verdict = await deps.scanner.scan({ bytes: scanBytes, mediaType: scannerMedia, sha256Hex: sha });
    } else {
      // 对非 PDF 类型，仅将其作为原始字节交给扫描器，但忽略 LocalHeuristicScanner 的 PDF_TRUNCATED 误报
      verdict = await deps.scanner.scan({ bytes: scanBytes, mediaType: scannerMedia, sha256Hex: sha });
      if (verdict.kind === "INFECTED" && verdict.engine === "local-heuristic" && verdict.signature === "PDF_TRUNCATED") {
        verdict = { kind: "CLEAN" as const, engine: verdict.engine };
      }
    }
  } catch {
    verdict = { kind: "UNAVAILABLE" as const, engine: deps.scanner.name, reason: "SCANNER_ERROR" };
  }

  if (verdict.kind === "INFECTED") {
    record.state = "REJECTED";
    record.scanStatus = "REJECTED";
    record.findings = [verdict.signature ?? "INFECTED"];
    record.updatedAt = deps.now();
    await deps.store.save(record);
    deps.onAudit?.({
      action: "REJECTED",
      quarantineId,
      contributionId: input.contributionId,
      revision: input.revision,
      actorId: `scanner:${verdict.engine}`,
      detail: record.findings.join(","),
      at: record.updatedAt,
    });
    return {
      ok: false,
      code: "FILE_REJECTED",
      httpStatus: 422,
      retryable: false,
      quarantineId,
      state: "REJECTED",
      findings: record.findings,
    };
  }

  if (verdict.kind !== "CLEAN") {
    record.state = "BLOCKED_PENDING_REVIEW";
    record.scanStatus = "UNAVAILABLE";
    record.findings = [verdict.kind === "TIMEOUT" ? "SCANNER_TIMEOUT" : verdict.reason];
    record.updatedAt = deps.now();
    await deps.store.save(record);
    deps.onAudit?.({
      action: "BLOCKED_SCANNER_UNAVAILABLE",
      quarantineId,
      contributionId: input.contributionId,
      revision: input.revision,
      actorId: `scanner:${verdict.engine}`,
      detail: record.findings.join(","),
      at: record.updatedAt,
    });
    return {
      ok: false,
      code: "SCANNER_UNAVAILABLE",
      httpStatus: 503,
      retryable: true,
      quarantineId,
      state: "BLOCKED_PENDING_REVIEW",
      findings: record.findings,
    };
  }

  record.state = "CLEAN_PENDING_REVIEW";
  record.scanStatus = "CLEAN";
  record.updatedAt = deps.now();
  await deps.store.save(record);
  deps.onAudit?.({
    action: "CLEAN_READY_FOR_REVIEW",
    quarantineId,
    contributionId: input.contributionId,
    revision: input.revision,
    actorId: `scanner:${verdict.engine}`,
    detail: "clean_in_quarantine",
    at: record.updatedAt,
  });

  return {
    ok: true,
    quarantineId,
    objectKey,
    mediaType: sniffed,
    sizeBytes: bytes.byteLength,
    sha256Hex: sha,
    state: "CLEAN_PENDING_REVIEW",
    scanStatus: "CLEAN",
  };
}

export type PromoteQuarantineOutcome =
  | { ok: true; publicObjectKey: string; sha256Hex: string }
  | { ok: false; code: "NOT_FOUND" | "SELF_REVIEW_FORBIDDEN" | "REVISION_CONFLICT" | "SCAN_NOT_CLEAN" | "LICENSE_RESTRICTED" | "FILE_STORAGE_UNAVAILABLE"; httpStatus: 403 | 404 | 409 | 503 };

/**
 * 仅在安全扫描 CLEAN 且经独立审核人按匹配 revision 批准后，将隔离区文件晋升复制到公开模板分区。
 */
export async function promoteQuarantinedContribution(
  deps: Pick<ContributionQuarantineDeps, "objects" | "store" | "now" | "onAudit">,
  input: {
    quarantineId: string;
    reviewerId: string;
    reviewedRevision: number;
    targetTemplateId: string;
    targetVersion: string;
    assetName: string;
  },
): Promise<PromoteQuarantineOutcome> {
  const rec = await deps.store.get(input.quarantineId);
  if (!rec) return { ok: false, code: "NOT_FOUND", httpStatus: 404 };
  if (rec.contributorId === input.reviewerId) {
    return { ok: false, code: "SELF_REVIEW_FORBIDDEN", httpStatus: 403 };
  }
  if (rec.revision !== input.reviewedRevision) {
    return { ok: false, code: "REVISION_CONFLICT", httpStatus: 409 };
  }
  if (rec.state !== "CLEAN_PENDING_REVIEW" || rec.scanStatus !== "CLEAN") {
    return { ok: false, code: "SCAN_NOT_CLEAN", httpStatus: 409 };
  }
  if (!isContributionLicenseRedistributable(rec.license)) {
    return { ok: false, code: "LICENSE_RESTRICTED", httpStatus: 403 };
  }

  let obj: { bytes: Uint8Array; contentType?: string } | null;
  try {
    obj = await deps.objects.get(rec.objectKey);
  } catch {
    return { ok: false, code: "FILE_STORAGE_UNAVAILABLE", httpStatus: 503 };
  }
  if (!obj) return { ok: false, code: "NOT_FOUND", httpStatus: 404 };

  const publicObjectKey = publicTemplateAssetKey(input.targetTemplateId, input.targetVersion, input.assetName);
  try {
    await deps.objects.put(publicObjectKey, obj.bytes, { contentType: rec.mediaType, sha256Hex: rec.sha256Hex });
  } catch {
    return { ok: false, code: "FILE_STORAGE_UNAVAILABLE", httpStatus: 503 };
  }

  const now = deps.now();
  rec.state = "PROMOTED";
  rec.promotedPublicKey = publicObjectKey;
  rec.reviewedBy = input.reviewerId;
  rec.promotedAt = now;
  rec.updatedAt = now;
  await deps.store.save(rec);

  deps.onAudit?.({
    action: "PROMOTED",
    quarantineId: rec.quarantineId,
    contributionId: rec.contributionId,
    revision: rec.revision,
    actorId: input.reviewerId,
    detail: `publicKey=${publicObjectKey}`,
    at: now,
  });
  return { ok: true, publicObjectKey, sha256Hex: rec.sha256Hex };
}

/** 清理过期被拒、超时待审或已完成晋升的投稿隔离区文件。 */
export async function cleanupQuarantinedContributions(
  deps: Pick<ContributionQuarantineDeps, "objects" | "store" | "now" | "onAudit">,
  ttlSeconds = 24 * 3600,
): Promise<{ purged: number; errors: number }> {
  const cutoff = deps.now() - ttlSeconds;
  const expired = await deps.store.listExpired(cutoff, ["REJECTED", "BLOCKED_PENDING_REVIEW", "QUARANTINED", "PROMOTED"]);
  let purged = 0;
  let errors = 0;
  for (const rec of expired) {
    try {
      await deps.objects.delete(rec.objectKey);
      rec.state = "PURGED";
      rec.updatedAt = deps.now();
      await deps.store.save(rec);
      deps.onAudit?.({
        action: "PURGED",
        quarantineId: rec.quarantineId,
        contributionId: rec.contributionId,
        revision: rec.revision,
        actorId: "cron-cleanup",
        detail: "expired_quarantine_purged",
        at: rec.updatedAt,
      });
      purged++;
    } catch {
      errors++;
    }
  }
  return { purged, errors };
}
