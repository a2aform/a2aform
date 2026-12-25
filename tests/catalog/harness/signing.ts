/**
 * Web Crypto cryptographic signing, SHA-256 digesting, trust-root verification,
 * and key-rotation helpers for G08 distribution package testing (EX-05, EX-06).
 * Uses standard Web Crypto (ECDSA P-256 + SHA-256) with ephemeral test-only keys.
 */
import type { DistributionManifest } from "../../../packages/contracts/src/index.ts";

export interface SigningKeyPair {
  readonly keyId: string;
  readonly algorithm: "ECDSA-P256-SHA256";
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
  readonly trusted: boolean;
}

export interface SignedDistributionPackage {
  readonly manifest: DistributionManifest;
  readonly payloadJson: string;
  readonly payloadBytes: Uint8Array;
}

const encoder = new TextEncoder();

function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = "";
  for (const b of bytes) {
    out += b.toString(16).padStart(2, "0");
  }
  return out;
}

function toBase64Url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return Buffer.from(bytes).toString("base64url");
}

function fromBase64Url(input: string): Uint8Array {
  return new Uint8Array(Buffer.from(input, "base64url"));
}

export async function sha256Digest(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const hash = await crypto.subtle.digest("SHA-256", copy);
  return `sha256:${toHex(hash)}`;
}

export async function generateTestSigningKey(keyId: string, trusted = true): Promise<SigningKeyPair> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  return {
    keyId,
    algorithm: "ECDSA-P256-SHA256",
    privateKey: pair.privateKey,
    publicKey: pair.publicKey,
    trusted,
  };
}

export function canonicalManifestPayload(manifest: Omit<DistributionManifest, "signature">): string {
  return JSON.stringify({
    formatVersion: manifest.formatVersion,
    packageId: manifest.packageId,
    packageKind: manifest.packageKind,
    packageVersion: manifest.packageVersion,
    catalogVersion: manifest.catalogVersion,
    schemaVersion: manifest.schemaVersion,
    minimumClientVersion: manifest.minimumClientVersion,
    previousVersion: manifest.previousVersion ?? null,
    templateCount: manifest.templateCount,
    generatedAt: manifest.generatedAt,
    expiresAt: manifest.expiresAt,
    publisher: manifest.publisher,
    source: manifest.source,
    licenses: manifest.licenses,
    contentDigest: manifest.contentDigest,
    contentLength: manifest.contentLength,
    keyId: manifest.keyId,
    revokedItems: manifest.revokedItems,
    nextCursor: manifest.nextCursor ?? null,
  });
}

export async function signDistributionManifest(
  unsignedManifest: Omit<DistributionManifest, "signature">,
  key: SigningKeyPair,
): Promise<DistributionManifest> {
  const canonical = encoder.encode(canonicalManifestPayload(unsignedManifest));
  const sigBuf = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key.privateKey,
    canonical,
  );
  return {
    ...unsignedManifest,
    signature: `ecdsa-p256:${toBase64Url(sigBuf)}`,
  };
}

export async function verifyDistributionManifestSignature(
  manifest: DistributionManifest,
  trustedKeys: ReadonlyMap<string, CryptoKey>,
): Promise<{ valid: boolean; reason?: string }> {
  const pubKey = trustedKeys.get(manifest.keyId);
  if (!pubKey) {
    return { valid: false, reason: `Untrusted or unknown keyId: ${manifest.keyId}` };
  }
  if (!manifest.signature.startsWith("ecdsa-p256:")) {
    return { valid: false, reason: "Unsupported signature prefix" };
  }
  const rawSig = fromBase64Url(manifest.signature.slice("ecdsa-p256:".length));
  const sigCopy = new Uint8Array(rawSig.byteLength);
  sigCopy.set(rawSig);
  const { signature: _ignored, ...unsigned } = manifest;
  const canonical = encoder.encode(canonicalManifestPayload(unsigned));
  try {
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      pubKey,
      sigCopy,
      canonical,
    );
    return ok ? { valid: true } : { valid: false, reason: "Signature cryptographic verification failed" };
  } catch {
    return { valid: false, reason: "Malformed signature bytes" };
  }
}

export function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}
