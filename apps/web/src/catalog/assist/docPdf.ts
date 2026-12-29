import {
  EncryptedPDFError, PDFBool, PDFCheckBox, PDFDocument, PDFDropdown, PDFHexString,
  PDFName, PDFOptionList, PDFRadioGroup, PDFSignature, PDFString, PDFTextField,
  type PDFField, type PDFForm,
} from "pdf-lib";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { documentError, MAX_TEXT, type LocalDocument, type LocalField } from "./document";

const MAX_PAGES = 80;
const MAX_FIELDS = 300;

async function withReader<T>(bytes: Uint8Array, work: (doc: PDFDocumentProxy) => Promise<T>): Promise<T> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  if (typeof window !== "undefined") {
    // Emit the worker with the application. No document bytes are sent to a remote service.
    pdfjs.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")).default;
  }
  const task = pdfjs.getDocument({
    data: bytes.slice(), useWorkerFetch: false, useSystemFonts: true, enableXfa: false,
    isEvalSupported: false, maxImageSize: 24_000_000, verbosity: 0,
  });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > MAX_PAGES) throw new Error("too_large");
    return await work(pdf);
  } finally {
    await task.destroy();
  }
}

async function extractText(pdf: PDFDocumentProxy) {
  let text = "";
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    for (const item of content.items) {
      if (!("str" in item)) continue;
      text += item.str + (item.hasEOL ? "\n" : "");
      if (text.length > MAX_TEXT) throw new Error("too_large");
    }
    text += "\n";
    page.cleanup();
  }
  return text.trim();
}

function png(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("invalid_file")), "image/png");
  });
}

export async function renderScan(data: Uint8Array, pageNo: number): Promise<Blob> {
  return withReader(data, async pdf => {
    const page = await pdf.getPage(pageNo);
    const { width, height } = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(3, 2400 / Math.max(width, height)) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    try {
      await page.render({ canvas, viewport }).promise;
      return await png(canvas);
    } finally {
      canvas.width = canvas.height = 0;
    }
  });
}

function describe(field: PDFField, index: number): LocalField[] {
  if (field.isReadOnly()) return [];
  const alt = field.acroField.dict.lookup(PDFName.of("TU"));
  const tooltip = alt instanceof PDFString || alt instanceof PDFHexString ? alt.decodeText() : "";
  // Avoid exposing arbitrary PDF field names as object keys on the client.
  const common = { id: "pdf-" + index, label: tooltip.trim() || field.getName(), required: field.isRequired() };
  if (field instanceof PDFTextField) {
    if (field.isPassword() || field.isFileSelector() || field.isRichFormatted()) return [];
    return [{ ...common, type: "text", value: field.getText() ?? "", multiline: field.isMultiline(),
      maxLength: field.getMaxLength() }];
  }
  if (field instanceof PDFCheckBox) {
    return [{ ...common, type: "checkbox", value: String(field.isChecked()) }];
  }
  if (field instanceof PDFRadioGroup) {
    return [{ ...common, type: "select", value: field.getSelected() ?? "", options: field.getOptions() }];
  }
  if ((field instanceof PDFDropdown || field instanceof PDFOptionList) && !field.isMultiselect()) {
    const current = field.getSelected();
    const options = field.getOptions();
    if (current.length > 1 || !options.length || current.some(v => !options.includes(v))) return [];
    return [{ ...common, type: "select", value: current[0] ?? "", options }];
  }
  return [];
}

/** Keep the actual UTF-16 field editable. A local canvas supplies a printable appearance
 * for glyphs absent from the PDF standard fonts, without uploading data or adding a font CDN. */
async function unicodeAppearance(pdf: PDFDocument, field: PDFTextField, value: string) {
  const rect = field.acroField.getWidgets()[0]?.getRectangle();
  if (!rect || typeof document === "undefined") return false;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(16, Math.min(2400, Math.round(rect.width * 3)));
  canvas.height = Math.max(16, Math.min(1200, Math.round(rect.height * 3)));
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  const lines = value.split(/\r\n?|\n/);
  const lineHeight = (canvas.height - 4) / lines.length;
  ctx.font = Math.min(36, lineHeight * 0.8) + "px sans-serif";
  ctx.textBaseline = "middle";
  if (field.getAlignment() === 1) ctx.textAlign = "center";
  if (field.getAlignment() === 2) ctx.textAlign = "right";
  const x = ctx.textAlign === "center" ? canvas.width / 2 : ctx.textAlign === "right" ? canvas.width - 4 : 4;
  lines.forEach((line, n) => ctx.fillText(line, x, 2 + (n + 0.5) * lineHeight, canvas.width - 8));
  const image = await png(canvas);
  canvas.width = canvas.height = 0;
  field.setImage(await pdf.embedPng(await image.arrayBuffer()));
  return true;
}

async function apply(pdf: PDFDocument, form: PDFForm, field: PDFField, original: LocalField, value: string) {
  if (typeof value !== "string" || value.length > (original.maxLength ?? MAX_TEXT)) throw new Error("invalid_field");
  if (field instanceof PDFCheckBox) {
    if (value !== "true" && value !== "false") throw new Error("invalid_field");
    if (value === "true") field.check();
    else field.uncheck();
    return;
  }
  if (field instanceof PDFTextField) {
    field.setText(value);
  } else if (field instanceof PDFRadioGroup || field instanceof PDFDropdown || field instanceof PDFOptionList) {
    if (value && !original.options?.includes(value)) throw new Error("invalid_field");
    if (value) field.select(value);
    else field.clear();
    if (field instanceof PDFRadioGroup) return;
  } else {
    throw new Error("invalid_field");
  }
  const font = form.getDefaultFont();
  const supported = new Set(font.getCharacterSet());
  if ([...value].every(ch => /[\r\n]/.test(ch) || supported.has(ch.codePointAt(0)!))) {
    field.updateAppearances(font);
  } else if (!(field instanceof PDFTextField && await unicodeAppearance(pdf, field, value))) {
    // Some readers regenerate appearances from /V. Do not leave a stale rendering of an old answer.
    for (const widget of field.acroField.getWidgets()) widget.dict.delete(PDFName.of("AP"));
    form.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);
  }
}

async function copyWithEdits(data: Uint8Array, values: Record<string, string>): Promise<Uint8Array> {
  try {
    // A fresh document for every export. Partial failures never mutate later downloads or the original.
    const doc = await PDFDocument.load(data.slice(), { updateMetadata: false });
    const form = doc.getForm();
    const fields = form.getFields();
    let edited = false;
    for (const [index, field] of fields.entries()) {
      const def = describe(field, index)[0];
      if (!def || !Object.hasOwn(values, def.id) || values[def.id] === def.value) continue;
      await apply(doc, form, field, def, values[def.id]!);
      edited = true;
    }
    if (!edited) return data.slice();
    return await doc.save({ updateFieldAppearances: false });
  } catch (error) {
    throw documentError(error);
  }
}

export async function readPdf(data: Uint8Array): Promise<LocalDocument> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(data, { updateMetadata: false });
  } catch (error) {
    // pdf-lib's ES5 build loses the Error subclass prototype in some runtimes.
    if (error instanceof EncryptedPDFError || (error instanceof Error && error.message === new EncryptedPDFError().message)) {
      throw new Error("encrypted", { cause: error });
    }
    throw error;
  }
  const pageCount = doc.getPageCount();
  if (pageCount > MAX_PAGES) throw new Error("too_large");
  if (!pageCount) throw new Error("invalid_file");
  const acro = doc.catalog.getAcroForm();
  let fields: LocalField[] = [];
  // Do not rewrite XFA or signed PDFs. A rewrite could invalidate signatures or strip the form.
  if (acro && !acro.dict.has(PDFName.of("XFA")) && !doc.catalog.has(PDFName.of("Perms"))) {
    const controls = doc.getForm().getFields();
    if (controls.length > MAX_FIELDS) throw new Error("too_large");
    if (!controls.some(f => f instanceof PDFSignature && f.acroField.dict.has(PDFName.of("V")))) {
      fields = controls.flatMap(describe);
    }
  }
  const text = await withReader(data, extractText);
  return {
    kind: "pdf", text, fields, pageCount, scanned: !text && !fields.length,
    ...(fields.length ? { exportPdf: (values: Record<string, string>) => copyWithEdits(data, values) } : {}),
  };
}
