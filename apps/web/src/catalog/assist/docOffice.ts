import { unzipSync } from "fflate";
import { MAX_TEXT, type LocalDocument } from "./document";

const XML_BUDGET = 4 * 1024 * 1024;
const MAX_PARTS = 2000;

function elements(node: XMLDocument | Element, tag: string) {
  return [...node.getElementsByTagNameNS("*", tag)];
}

/** Only read the parts needed for visible text. Never resolve external links, macros or formulas. */
export function readOffice(data: Uint8Array, kind: "docx" | "xlsx"): LocalDocument {
  let remaining = XML_BUDGET;
  function parts(names: string[]) {
    const seen = new Set<string>();
    let count = 0;
    return unzipSync(data, {
      filter(entry) {
        if (++count > MAX_PARTS) throw new Error("too_large");
        if (/vbaProject\.bin$/i.test(entry.name)) throw new Error("unsupported");
        if (!names.includes(entry.name)) return false;
        if (seen.has(entry.name)) throw new Error("invalid_file");
        seen.add(entry.name);
        remaining -= entry.originalSize;
        if (!Number.isSafeInteger(remaining) || remaining < 0) throw new Error("too_large");
        return true;
      },
    });
  }

  function parse(bytes?: Uint8Array) {
    if (!bytes?.length) throw new Error("invalid_file");
    if (bytes.length > XML_BUDGET) throw new Error("too_large");
    const xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("unsupported");
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    if (elements(doc, "parsererror").length > 0) throw new Error("invalid_file");
    return doc;
  }

  let text = "";
  if (kind === "docx") {
    const xml = parse(parts(["word/document.xml"])["word/document.xml"]);
    const body = elements(xml, "body")[0];
    if (!body) throw new Error("invalid_file");
    const tokens: string[] = [];
    for (const el of body.getElementsByTagName("*")) {
      switch (el.localName) {
        case "p":
        case "br":
        case "cr": tokens.push("\n"); break;
        case "tab": tokens.push("\t"); break;
        case "t": tokens.push(el.textContent ?? ""); break;
      }
    }
    text = tokens.join("").trim();
  } else {
    const archive = parts(["xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/sharedStrings.xml"]);
    const book = parse(archive["xl/workbook.xml"]);
    const sheet = elements(book, "sheet").find(s => (s.getAttribute("state") ?? "visible") === "visible");
    const id = sheet?.getAttribute("r:id");
    if (!id) throw new Error("unsupported");
    const rels = parse(archive["xl/_rels/workbook.xml.rels"]);
    const rel = elements(rels, "Relationship").find(el => el.getAttribute("Id") === id);
    const target = rel?.getAttribute("Target")?.replace(/^\/xl\//, "") ?? "";
    if (rel?.getAttribute("TargetMode") === "External" || !/^worksheets\/[\w-]+\.xml$/.test(target)) {
      throw new Error("unsupported");
    }
    const path = "xl/" + target;
    const sheetXml = parse(parts([path])[path]);
    const string = (node: Element) => elements(node, "t").map(t => t.textContent).join("");
    const shared = archive["xl/sharedStrings.xml"];
    const strings = shared ? elements(parse(shared), "si").map(string) : [];
    for (const row of elements(sheetXml, "row")) {
      if (row.getAttribute("hidden") === "1") continue;
      for (const cell of elements(row, "c")) {
        if (elements(cell, "f").length) continue;
        const type = cell.getAttribute("t");
        const value = elements(cell, "v")[0]?.textContent ?? "";
        const result = type === "s" ? strings[Number(value)] : type === "inlineStr" ? string(cell) : value;
        if (result) text += result + "\t";
        if (text.length > MAX_TEXT) throw new Error("too_large");
      }
      text += "\n";
    }
    text = text.replace(/\t\n/g, "\n").trim();
  }

  if (!text) throw new Error("unsupported");
  if (text.length > MAX_TEXT) throw new Error("too_large");
  return { text, fields: [], kind: kind === "xlsx" ? "text" : kind };
}
