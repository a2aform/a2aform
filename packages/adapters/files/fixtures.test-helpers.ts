// 合成测试文件。全部为虚构内容。
const enc = new TextEncoder();

export function pdfWithText(lines: string[], opts: { compress?: boolean; extra?: string } = {}): Uint8Array {
  const content = `BT /F1 12 Tf 50 750 Td ${lines.map((l, i) => `${i ? "0 -20 Td " : ""}(${l.replace(/[\\()]/g, (c) => "\\" + c)}) Tj`).join(" ")} ET`;
  let streamBytes: Uint8Array = enc.encode(content);
  let filter = "";
  if (opts.compress) {
    // 同步压缩不可用，调用方使用 pdfWithCompressedText
  }
  // 按字节拼接，避免 TextDecoder("latin1")（实为 windows-1252）改变非 ASCII 字节。
  return concat(
    `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n${opts.extra ?? ""}\n4 0 obj << /Length ${streamBytes.length} ${filter}>>\nstream\n`,
    streamBytes,
    "\nendstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n",
  );
}

export async function pdfWithCompressedText(lines: string[]): Promise<Uint8Array> {
  const content = `BT /F1 12 Tf 50 750 Td ${lines.map((l, i) => `${i ? "0 -20 Td " : ""}(${l}) Tj`).join(" ")} ET`;
  const cs = new Blob([enc.encode(content)]).stream().pipeThrough(new CompressionStream("deflate"));
  const z = new Uint8Array(await new Response(cs).arrayBuffer());
  const head = enc.encode(`%PDF-1.4
4 0 obj << /Length ${z.length} /Filter /FlateDecode >>
stream
`);
  const tail = enc.encode(`
endstream
endobj
%%EOF
`);
  const out = new Uint8Array(head.length + z.length + tail.length);
  out.set(head, 0);
  out.set(z, head.length);
  out.set(tail, head.length + z.length);
  return out;
}

export function png(extraTrailing = 0): Uint8Array {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const ihdr = [0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0, 0x3a, 0x7e, 0x9b, 0x55];
  const iend = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
  return new Uint8Array([...sig, ...ihdr, ...iend, ...new Array(extraTrailing).fill(0x41)]);
}

export function jpeg(extraTrailing = 0): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9, ...new Array(extraTrailing).fill(0x42)]);
}

export function concat(...parts: (Uint8Array | string)[]): Uint8Array {
  const arr = parts.map((p) => (typeof p === "string" ? enc.encode(p) : p));
  const out = new Uint8Array(arr.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of arr) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}
