/**
 * Deterministic canonical JSON serialization and SHA-256 hashing.
 * Uses Web Crypto (crypto.subtle) so it runs identically in Cloudflare Workers and Node 24.
 */

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalJson(item)).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return (
    "{" +
    keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(obj[k])).join(",") +
    "}"
  );
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export interface SnapshotInput {
  formId: string;
  formVersion: number;
  recipient: string;
  purpose: string;
  fields: Record<string, string | number | boolean | null | Array<Record<string, string | number | boolean | null>>>;
  attachments: Array<{ key: string; attachmentId: string }>;
  manualReviewReason: "alternativeUnavailable" | null;
}

export async function computeSnapshotRef(input: SnapshotInput): Promise<string> {
  const normalized = {
    formId: input.formId,
    formVersion: input.formVersion,
    recipient: input.recipient,
    purpose: input.purpose,
    fields: input.fields,
    attachments: [...input.attachments]
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((a) => ({ key: a.key, attachmentId: a.attachmentId })),
    manualReviewReason: input.manualReviewReason,
  };
  return sha256Hex(canonicalJson(normalized));
}

export async function computeRequestRef(payload: unknown): Promise<string> {
  return sha256Hex(canonicalJson(payload));
}
