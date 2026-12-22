// Adapter-side idempotency key manager (24-hour window, reuse on identical retry, new key on changed payload).
import { createHash, randomUUID } from "node:crypto";

const TTL_MS = 24 * 60 * 60 * 1000;

interface IdempotencyEntry {
  key: string;
  payloadHash: string;
  createdAtMs: number;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(stableStringify).join(",") + "]";
  }
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return (
    "{" +
    keys
      .map((k) => JSON.stringify(k) + ":" + stableStringify((value as Record<string, unknown>)[k]))
      .join(",") +
    "}"
  );
}

export class AdapterIdempotencyStore {
  private readonly entries = new Map<string, IdempotencyEntry>();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  /**
   * Returns an idempotency key (16..128 chars) for a mutating adapter intent.
   * Identical intent + payload within 24h reuses the same key.
   * Changed payload or expired entry generates a new key.
   */
  resolveKey(intentScope: string, payload: unknown): { key: string; reused: boolean } {
    const hash = createHash("sha256").update(stableStringify(payload)).digest("hex");
    const nowMs = this.now();
    const existing = this.entries.get(intentScope);

    if (existing && nowMs - existing.createdAtMs < TTL_MS && existing.payloadHash === hash) {
      return { key: existing.key, reused: true };
    }

    const key = `idem_${randomUUID().replaceAll("-", "")}`;
    this.entries.set(intentScope, {
      key,
      payloadHash: hash,
      createdAtMs: nowMs,
    });
    return { key, reused: false };
  }
}
