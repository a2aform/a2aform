// 文件类型、大小与基础安全检查。声明的类型和扩展名只作参考，以内容魔数为准。
import type { MediaType } from "./ports.ts";

export const SERVICE_MAX_BYTES = 10 * 1024 * 1024;
export const SERVICE_MEDIA_TYPES: readonly MediaType[] = ["application/pdf", "image/jpeg", "image/png"];

export interface FieldFileLimits {
  maxBytes?: number;
  acceptedMediaTypes?: string[];
}

/** 附件规则取字段限制与服务上限的较严者。 */
export function effectiveLimits(field?: FieldFileLimits) {
  const maxBytes = Math.min(field?.maxBytes ?? SERVICE_MAX_BYTES, SERVICE_MAX_BYTES);
  const types = SERVICE_MEDIA_TYPES.filter((t) => !field?.acceptedMediaTypes || field.acceptedMediaTypes.includes(t));
  return { maxBytes, acceptedMediaTypes: types };
}

export type Body = Uint8Array | ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>;

export type ReadResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: "TOO_LARGE"; limit: number }
  | { ok: false; reason: "EMPTY" };

/** 流式读取并在超过上限时立即停止，不把超大文件整体读入内存。 */
export async function readBounded(body: Body, maxBytes: number): Promise<ReadResult> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const push = (c: Uint8Array) => {
    total += c.byteLength;
    if (total > maxBytes) return false;
    chunks.push(c);
    return true;
  };
  if (body instanceof Uint8Array) {
    if (!push(body)) return { ok: false, reason: "TOO_LARGE", limit: maxBytes };
  } else if (typeof (body as ReadableStream<Uint8Array>).getReader === "function") {
    const reader = (body as ReadableStream<Uint8Array>).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && !push(value)) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "TOO_LARGE", limit: maxBytes };
      }
    }
  } else {
    for await (const c of body as AsyncIterable<Uint8Array>) {
      if (!push(c)) return { ok: false, reason: "TOO_LARGE", limit: maxBytes };
    }
  }
  if (total === 0) return { ok: false, reason: "EMPTY" };
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return { ok: true, bytes: out };
}

const startsWith = (b: Uint8Array, sig: number[], offset = 0) => sig.every((v, i) => b[offset + i] === v);

export function sniffMediaType(b: Uint8Array): MediaType | null {
  if (startsWith(b, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf"; // %PDF-
  if (startsWith(b, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  return null;
}

const latin1 = (b: Uint8Array) => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return s;
};

/**
 * 基础内容检查（不是杀毒引擎）：PDF 中的脚本、启动动作、嵌入文件，以及图片尾部附加内容。
 * 返回命中的风险标记；空数组表示通过。
 */
export function inspectActiveContent(b: Uint8Array, media: MediaType): string[] {
  const flags: string[] = [];
  if (media === "application/pdf") {
    const s = latin1(b);
    if (!/%%EOF\s*$/.test(s.slice(-1024)) && !s.includes("%%EOF")) flags.push("PDF_TRUNCATED");
    for (const [re, name] of [
      [/\/JavaScript\b|\/JS\b/, "PDF_JAVASCRIPT"],
      [/\/Launch\b/, "PDF_LAUNCH_ACTION"],
      [/\/EmbeddedFiles?\b/, "PDF_EMBEDDED_FILE"],
      [/\/RichMedia\b|\/XFA\b/, "PDF_ACTIVE_CONTENT"],
      [/\/OpenAction\b[^]*?\/JavaScript/, "PDF_JAVASCRIPT"],
    ] as [RegExp, string][]) {
      if (re.test(s) && !flags.includes(name)) flags.push(name);
    }
  } else if (media === "image/png") {
    // PNG 必须以 IEND 块结束；其后的附加数据视为可疑。
    const s = latin1(b);
    const iend = s.lastIndexOf("IEND");
    if (iend < 0) flags.push("PNG_TRUNCATED");
    else if (b.length - (iend + 8) > 0) flags.push("TRAILING_DATA");
  } else if (media === "image/jpeg") {
    let end = -1;
    for (let i = b.length - 2; i >= 2; i--) {
      if (b[i] === 0xff && b[i + 1] === 0xd9) {
        end = i + 2;
        break;
      }
    }
    if (end < 0) flags.push("JPEG_TRUNCATED");
    else if (b.length - end > 0) flags.push("TRAILING_DATA");
  }
  return flags;
}

export async function sha256Hex(b: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", b as unknown as ArrayBuffer);
  return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** 文件名仅作展示数据：去掉路径、控制字符与双向控制符，限制长度。 */
export function sanitizeFilename(name: string, media: MediaType): string {
  const base = String(name ?? "").split(/[\\/]/).pop() ?? "";
  const cleaned = stripControl(base, false).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, 200);
  if (cleaned) return cleaned;
  return media === "application/pdf" ? "attachment.pdf" : media === "image/png" ? "attachment.png" : "attachment.jpg";
}

export function randomId(prefix: string): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return prefix + [...bytes].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function stripControl(s: string, keepNewline: boolean): string {
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if ((c < 0x20 && !(keepNewline && c === 0x0a)) || c === 0x7f) out += " ";
    else out += ch;
  }
  return out;
}
