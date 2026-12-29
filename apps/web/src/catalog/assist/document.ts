/** All processing stays in memory. Nothing here fetches an input URL or stores an answer. */
export type LocalField = {
  id: string;
  label: string;
  type: "text" | "checkbox" | "select";
  value: string;
  options?: string[];
  required: boolean;
  maxLength?: number;
  multiline?: boolean;
};

export type LocalDocument = {
  text: string;
  fields: LocalField[];
  kind: "pdf" | "image" | "text" | "docx";
  scanned?: boolean;
  pageCount?: number;
  exportPdf?: (values: Record<string, string>) => Promise<Uint8Array>;
};

export const MAX_FILE_BYTES = 12 * 1024 * 1024;
export const MAX_TEXT = 250_000;

export function documentError(error: unknown): Error {
  if (error instanceof Error) {
    if (["too_large", "encrypted", "unsupported", "invalid_field"].includes(error.message)) return error;
    if (["PasswordException", "EncryptedPDFError"].includes(error.name)) return new Error("encrypted");
  }
  // Do not expose parser diagnostics that could contain answers, filenames or internal details.
  return new Error("invalid_file");
}

function requireSize(file: File) {
  if (file.size > MAX_FILE_BYTES) throw new Error("too_large");
  if (!file.size) throw new Error("invalid_file");
}

function starts(bytes: Uint8Array, ...signature: number[]) {
  return signature.every((b, i) => bytes[i] === b);
}

export async function readDocument(file: File): Promise<LocalDocument> {
  requireSize(file);
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    const ext = file.name.split(".").pop()?.toLowerCase();
    if (starts(data, 0x25, 0x50, 0x44, 0x46, 0x2d)) {
      const { readPdf } = await import("./docPdf");
      return await readPdf(data);
    }
    if (starts(data, 137, 80, 78, 71, 13, 10, 26, 10) || starts(data, 255, 216, 255) ||
        (starts(data, 82, 73, 70, 70) && starts(data.subarray(8), 87, 69, 66, 80))) {
      return { kind: "image", fields: [], text: "" };
    }
    if (ext === "docx" || ext === "xlsx") {
      if (starts(data, 0xd0, 0xcf, 0x11, 0xe0)) throw new Error("encrypted");
      if (!starts(data, 80, 75, 3, 4)) throw new Error("invalid_file");
      const { readOffice } = await import("./docOffice");
      return await readOffice(data, ext);
    }
    if (ext === "pdf" || file.type === "application/pdf") throw new Error("invalid_file");
    if (ext !== "txt" && file.type !== "text/plain") throw new Error("unsupported");
    const encoding = starts(data, 255, 254) ? "utf-16le" : starts(data, 254, 255) ? "utf-16be" : "utf-8";
    const text = new TextDecoder(encoding, { fatal: true }).decode(data).trim();
    if (!text || text.includes("\u0000")) throw new Error("invalid_file");
    if (text.length > MAX_TEXT) throw new Error("too_large");
    return { text, fields: [], kind: "text" };
  } catch (error) {
    throw documentError(error);
  }
}

/** One-based page number. Obtain a bounded local image only on explicit OCR request. */
export async function scanPage(file: File, pageNo = 1): Promise<Blob> {
  requireSize(file);
  try {
    const { renderScan } = await import("./docPdf");
    return await renderScan(new Uint8Array(await file.arrayBuffer()), pageNo);
  } catch (error) {
    throw documentError(error);
  }
}
