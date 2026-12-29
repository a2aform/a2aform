import { describe, expect, it } from "vitest";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import { zipSync, strToU8 } from "fflate";
import { MAX_FILE_BYTES, readDocument } from "./document";

function asFile(bytes: Uint8Array, name = "example.pdf") {
  return new File([Uint8Array.from(bytes)], name);
}

async function questionnaire() {
  const src = await PDFDocument.create();
  const page = src.addPage();
  page.drawText("Practice only", { x: 8, y: 740 });
  const form = src.getForm();
  const name = form.createTextField("contact");
  name.acroField.dict.set(PDFName.of("TU"), PDFString.of("Preferred name"));
  name.setText("Example Person");
  name.enableRequired();
  name.setMaxLength(32);
  name.addToPage(page, { x: 10, y: 680 });
  const city = form.createTextField("city");
  city.addToPage(page, { x: 10, y: 620 });
  const box = form.createCheckBox("mail");
  box.addToPage(page, { x: 10, y: 560 });
  const list = form.createDropdown("mode");
  list.addOptions(["Collect", "Post"]);
  list.select("Collect");
  list.addToPage(page, { x: 10, y: 500 });
  const locked = form.createTextField("case");
  locked.setText("SAMPLE-1");
  locked.enableReadOnly();
  locked.addToPage(page, { x: 10, y: 440 });
  return src;
}

// The first read starts the locally bundled PDF.js worker on a cold CI runner.
describe("local document reading", { timeout: 45_000 }, () => {
  it("reads PDF fields without exposing locked fields and writes only changed answers", async () => {
    const original = await (await questionnaire()).save();
    const file = asFile(original);
    const data = await readDocument(file);
    expect(data.kind).toBe("pdf");
    expect(data.text).toContain("Practice only");
    expect(data.fields).toHaveLength(4);
    const [name, city, mail, mode] = data.fields;
    expect(name).toMatchObject({ label: "Preferred name", value: "Example Person", required: true, maxLength: 32 });
    expect(mail).toMatchObject({ type: "checkbox", value: "false" });
    expect(mode).toMatchObject({ type: "select", options: ["Collect", "Post"], value: "Collect" });
    const out = await data.exportPdf!({ [city!.id]: "杭州市", [mail!.id]: "true", [mode!.id]: "Post" });
    const form = (await PDFDocument.load(out)).getForm();
    expect(form.getTextField("contact").getText()).toBe("Example Person");
    expect(form.getTextField("city").getText()).toBe("杭州市");
    expect(form.getCheckBox("mail").isChecked()).toBe(true);
    expect(form.getDropdown("mode").getSelected()).toEqual(["Post"]);
    expect(form.getTextField("case").getText()).toBe("SAMPLE-1");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(original);
    expect(await data.exportPdf!({})).toEqual(original);
  });
  it("does not silently truncate answers, add choices, or carry partial edits across exports", async () => {
    const data = await readDocument(asFile(await (await questionnaire()).save()));
    const [name, city, , mode] = data.fields;
    await expect(data.exportPdf!({ [name!.id]: "A".repeat(33) })).rejects.toThrow("invalid_field");
    await expect(data.exportPdf!({ [city!.id]: "Stale", [mode!.id]: "Other" })).rejects.toThrow("invalid_field");
    const form = (await PDFDocument.load(await data.exportPdf!({ [name!.id]: "Example Two" }))).getForm();
    expect(form.getTextField("contact").getText()).toBe("Example Two");
    expect(form.getTextField("city").getText()).toBeUndefined();
  });
  it("reports encrypted input before trying to return any document fields", async () => {
    const doc = await questionnaire();
    doc.context.trailerInfo.Encrypt = doc.context.register(doc.context.obj({ Filter: "Standard" }));
    await expect(readDocument(asFile(await doc.save()))).rejects.toThrow("encrypted");
  });
  it("does not offer to rewrite certified PDF documents", async () => {
    const src = await questionnaire();
    src.catalog.set(PDFName.of("Perms"), src.context.obj({}));
    const doc = await readDocument(asFile(await src.save()));
    expect(doc.fields).toHaveLength(0);
    expect(doc.exportPdf).toBeUndefined();
    expect(doc.text).toContain("Practice only");
  });
  it("marks only image-only PDFs for OCR", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    expect(await readDocument(asFile(await pdf.save()))).toMatchObject({ pageCount: 1, scanned: true, fields: [] });
    pdf.getPages()[0]!.drawText("Example");
    expect(await readDocument(asFile(await pdf.save()))).toMatchObject({ scanned: false, text: "Example" });
  });
  it("accepts UTF-8 and BOM-marked UTF-16 text", async () => {
    expect((await readDocument(new File(["请重新上传正面"], "notice.txt"))).text).toBe("请重新上传正面");
    expect((await readDocument(asFile(Uint8Array.of(255, 254, 65, 0), "note.txt"))).text).toBe("A");
  });
  it("rejects unsupported, oversized and malformed documents with stable messages", async () => {
    await expect(readDocument(new File(["junk"], "unknown.exe"))).rejects.toThrow("unsupported");
    await expect(readDocument(new File(["junk"], "broken.pdf"))).rejects.toThrow("invalid_file");
    await expect(readDocument(new File([""], "blank.txt"))).rejects.toThrow("invalid_file");
    await expect(readDocument(asFile(new Uint8Array(MAX_FILE_BYTES + 1)))).rejects.toThrow("too_large");
  });
  it("blocks macros, unsafe XML, and oversized Office parts before parsing", async () => {
    const file = (parts: Record<string, Uint8Array>) => asFile(zipSync(parts), "form.docx");
    await expect(readDocument(file({ "word/vbaProject.bin": strToU8("synthetic") }))).rejects.toThrow("unsupported");
    await expect(readDocument(file({ "word/document.xml": strToU8("<!DOCTYPE doc>") }))).rejects.toThrow("unsupported");
    const large = new Uint8Array(4 * 1024 * 1024 + 1);
    await expect(readDocument(file({ "word/document.xml": large }))).rejects.toThrow("too_large");
  });
});
