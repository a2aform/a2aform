import type { Case, Field, FieldsMap, Manifest } from "./types";

export interface PasteCandidate {
  key: string;
  label: string;
  currentValue: string;
  incomingValue: string;
  isOverwrite: boolean;
  selected: boolean;
}

export interface PasteRejectedItem {
  key: string;
  rawValue: string;
  reasonKey:
    | "paste.reasonUnknown"
    | "paste.reasonNotAllowed"
    | "paste.reasonWebOnly"
    | "paste.reasonInvalidDate";
}

export interface PasteParseResult {
  valid: boolean;
  errorKey?: string;
  candidates: PasteCandidate[];
  rejected: PasteRejectedItem[];
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidIsoDate(val: unknown): val is string {
  if (typeof val !== "string") return false;
  const m = ISO_DATE_RE.exec(val.trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export function buildPasteRequestTemplate(manifest: Manifest): string {
  const allowed = manifest.fields.filter(
    (f) => f.pasteAllowed && !f.webOnly && f.type !== "attachment"
  );
  const sampleFields: Record<string, string> = {};
  for (const field of allowed) {
    sampleFields[field.key] = field.type === "date" ? "YYYY-MM-DD" : "";
  }
  return JSON.stringify(
    {
      slug: manifest.slug,
      formVersion: manifest.formVersion,
      fields: sampleFields,
    },
    null,
    2
  );
}

/**
 * Parses a universal AI paste payload strictly per AF-007 & AF-008:
 * - Never writes directly to the case.
 * - Rejects unknown fields, webOnly fields, attachments, non-pasteAllowed fields, and invalid dates.
 * - Never pre-checks overwrite items (design-system.md).
 */
export function stripMarkdownCodeFence(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = /^```(?:json|javascript|js|ts)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(trimmed);
  if (fenced?.[1]) return fenced[1].trim();
  const inlineBlock = /```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/i.exec(trimmed);
  if (inlineBlock?.[1]) return inlineBlock[1].trim();
  return trimmed;
}

export function parsePastePayload(
  rawText: string,
  manifest: Manifest,
  currentCase: Case
): PasteParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripMarkdownCodeFence(rawText));
  } catch {
    return { valid: false, errorKey: "paste.invalid", candidates: [], rejected: [] };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { valid: false, errorKey: "paste.invalid", candidates: [], rejected: [] };
  }

  const obj = parsed as Record<string, unknown>;
  if (
    obj.formVersion !== undefined &&
    Number(obj.formVersion) !== manifest.formVersion
  ) {
    return { valid: false, errorKey: "paste.invalid", candidates: [], rejected: [] };
  }

  const rawFields =
    obj.fields && typeof obj.fields === "object" && !Array.isArray(obj.fields)
      ? (obj.fields as Record<string, unknown>)
      : obj;

  const fieldByKey = new Map<string, Field>(manifest.fields.map((f) => [f.key, f]));
  const candidates: PasteCandidate[] = [];
  const rejected: PasteRejectedItem[] = [];

  for (const [key, value] of Object.entries(rawFields)) {
    if (key === "slug" || key === "formVersion") continue;
    const rawStr = value === null || value === undefined ? "" : String(value);
    const field = fieldByKey.get(key);

    if (!field) {
      rejected.push({ key, rawValue: rawStr, reasonKey: "paste.reasonUnknown" });
      continue;
    }
    if (field.webOnly) {
      rejected.push({ key, rawValue: rawStr, reasonKey: "paste.reasonWebOnly" });
      continue;
    }
    if (!field.pasteAllowed || field.type === "attachment") {
      rejected.push({ key, rawValue: rawStr, reasonKey: "paste.reasonNotAllowed" });
      continue;
    }
    if (field.type === "date" && !isValidIsoDate(value)) {
      rejected.push({ key, rawValue: rawStr, reasonKey: "paste.reasonInvalidDate" });
      continue;
    }

    const currentVal =
      currentCase.fields[key] === null || currentCase.fields[key] === undefined
        ? ""
        : String(currentCase.fields[key]);
    const incomingVal = rawStr.trim();
    const isOverwrite = currentVal !== "" && currentVal !== incomingVal;

    candidates.push({
      key,
      label: field.label,
      currentValue: currentVal,
      incomingValue: incomingVal,
      isOverwrite,
      // Never pre-check overwrite items per design-system.md
      selected: !isOverwrite && incomingVal !== "",
    });
  }

  return {
    valid: true,
    candidates,
    rejected,
  };
}

export function extractSelectedFields(candidates: PasteCandidate[]): FieldsMap {
  const out: FieldsMap = {};
  for (const item of candidates) {
    if (item.selected) {
      out[item.key] = item.incomingValue;
    }
  }
  return out;
}
