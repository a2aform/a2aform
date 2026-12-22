// 最小 PDF 文本层读取：支持未压缩与 FlateDecode 内容流中的 Tj / TJ / ' 文本操作。
// 仅用于生成候选；无法读取时返回空，交给 OCR/模型或人工填写。不执行 PDF 中的任何动作。

// 以 latin1 视图处理字节，保证字节与字符一一对应（TextDecoder("latin1") 实际是 windows-1252）。
const latin1 = (b: Uint8Array) => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return s;
};
const utf8 = new TextDecoder("utf-8", { fatal: false });
const fromLatin1Bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
/** 文本串：UTF-16BE BOM → UTF-16BE；否则按 UTF-8 解码（合成样本与多数生成器）；失败退回 latin1。 */
const decodeText = (latin: string) => {
  const bytes = fromLatin1Bytes(latin);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    let s = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) s += String.fromCharCode(((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0));
    return s;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return latin;
  }
};
void utf8;

async function inflateOnce(data: Uint8Array): Promise<Uint8Array | null> {
  try {
    const ds = new DecompressionStream("deflate");
    const stream = new Blob([data as unknown as BlobPart]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

/** 去掉 endstream 前的行尾；解压失败或输出超过上限（防解压炸弹）时返回 null。 */
async function inflate(data: Uint8Array, maxOut = 8 * 1024 * 1024): Promise<Uint8Array | null> {
  let end = data.length;
  while (end > 0 && (data[end - 1] === 0x0a || data[end - 1] === 0x0d)) end--;
  const out = (await inflateOnce(data.subarray(0, end))) ?? (await inflateOnce(data));
  if (!out || out.length > maxOut) return null;
  return out;
}

function decodeLiteral(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c !== "\\") {
      out += c;
      continue;
    }
    const n = raw[++i];
    if (n === undefined) break;
    const map: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "(": "(", ")": ")", "\\": "\\" };
    if (Object.hasOwn(map, n)) out += map[n];
    else if (/[0-7]/.test(n)) {
      let oct = n;
      while (oct.length < 3 && /[0-7]/.test(raw[i + 1] ?? "")) oct += raw[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else if (n === "\n") {
      // 行继续
    } else out += n;
  }
  return decodeText(out);
}

function decodeHex(hex: string): string {
  const clean = hex.replace(/\s+/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 2) bytes.push(parseInt(clean.slice(i, i + 2).padEnd(2, "0"), 16));
  return decodeText(String.fromCharCode(...bytes));
}

function textFromContent(content: string): string {
  let out = "";
  // 逐个匹配字符串与文本定位操作。
  const re = /\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\bT\*|\bTd\b|\bTD\b|\bET\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content))) {
    const tok = m[0];
    if (tok.startsWith("(")) out += decodeLiteral(tok.slice(1, -1));
    else if (tok.startsWith("<")) out += decodeHex(tok.slice(1, -1));
    else out += "\n";
  }
  return out;
}

export async function extractPdfText(bytes: Uint8Array): Promise<{ text: string; pages: string[] }> {
  const s = latin1(bytes);
  const pages: string[] = [];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const end = s.indexOf("endstream", start);
    if (end < 0) break;
    const dictStart = s.lastIndexOf("<<", m.index);
    const dict = dictStart >= 0 ? s.slice(dictStart, m.index) : "";
    let data = bytes.subarray(start, end);
    if (/\/Filter\s*(\[\s*)?\/FlateDecode/.test(dict)) {
      const inflated = await inflate(data);
      if (!inflated) continue;
      data = inflated;
    } else if (/\/Filter/.test(dict)) {
      continue; // 其他编码不处理
    }
    const content = latin1(data);
    if (!/\bBT\b/.test(content)) continue;
    pages.push(textFromContent(content));
    re.lastIndex = end;
  }
  return { text: pages.join("\n"), pages };
}
