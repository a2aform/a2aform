// 模板分发包标准 Web Crypto 签名、验签、信任根与密钥轮换链（EX-06）：
// 仅使用标准 crypto.subtle (Ed25519 或 ECDSA P-256 + SHA-256)，严禁自创加密算法。

import type { DistributionManifest } from "@a2aform/contracts";

export type SigningAlgorithm = "ed25519" | "ecdsa-p256";

export interface PublicKeyRecord {
  keyId: string;
  algorithm: SigningAlgorithm;
  publicKeyJwk: JsonWebKey;
  validFrom: string;
  validUntil: string;
  revoked?: boolean;
}

export interface KeyRotationCertificate {
  certVersion: 1;
  newKeyId: string;
  newAlgorithm: SigningAlgorithm;
  newPublicKeyJwk: JsonWebKey;
  validFrom: string;
  validUntil: string;
  signedByKeyId: string;
  rotatedAt: string;
  /** 由 signedByKeyId 对应的私钥对证书规范 JSON 产生的标准签名。 */
  signature: string;
}

export interface SigningKeyPair {
  keyId: string;
  algorithm: SigningAlgorithm;
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicKeyJwk: JsonWebKey;
  validFrom: string;
  validUntil: string;
}

export interface TrustRootStore {
  roots: Map<string, PublicKeyRecord>;
  revokedKeyIds: Set<string>;
}

const enc = new TextEncoder();

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlToBytes(input: string): Uint8Array {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const bin = atob(normalized + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin);
}

export function base64ToBytes(input: string): Uint8Array {
  const bin = atob(input);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

/** 计算标准 SHA-256 十六进制摘要（小写 64 位）。 */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(bytes));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 计算带协议前缀的 SHA-256 摘要："sha256:<hex>"。 */
export async function sha256Prefixed(bytes: Uint8Array): Promise<string> {
  return `sha256:${await sha256Hex(bytes)}`;
}

/** 常数时间字符串比较（用于摘要与签名校验）。 */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** 递归按键排序的确定性规范 JSON 序列化，确保签名负载跨环境字节一致。 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

export type UnsignedDistributionManifest = Omit<DistributionManifest, "signature">;

export function manifestSigningBytes(manifest: UnsignedDistributionManifest | DistributionManifest): Uint8Array {
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(manifest)) {
    if (k !== "signature" && v !== undefined) rest[k] = v;
  }
  return enc.encode(canonicalJson(rest));
}

function certSigningBytes(cert: Omit<KeyRotationCertificate, "signature"> | KeyRotationCertificate): Uint8Array {
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(cert)) {
    if (k !== "signature" && v !== undefined) rest[k] = v;
  }
  return enc.encode(canonicalJson(rest));
}

function keyGenAlgorithm(alg: SigningAlgorithm): AlgorithmIdentifier | EcKeyGenParams {
  return alg === "ed25519" ? { name: "Ed25519" } : { name: "ECDSA", namedCurve: "P-256" };
}

function keyImportAlgorithm(alg: SigningAlgorithm): AlgorithmIdentifier | EcKeyImportParams {
  return alg === "ed25519" ? { name: "Ed25519" } : { name: "ECDSA", namedCurve: "P-256" };
}

function signVerifyAlgorithm(alg: SigningAlgorithm): AlgorithmIdentifier | EcdsaParams {
  return alg === "ed25519" ? { name: "Ed25519" } : { name: "ECDSA", hash: "SHA-256" };
}

/** 动态生成标准 Web Crypto 签名密钥对（仅用于测试或受控轮换）。 */
export async function generateSigningKeyPair(
  keyId: string,
  algorithm: SigningAlgorithm = "ed25519",
  options: { validFrom?: string; validUntil?: string } = {},
): Promise<SigningKeyPair> {
  const now = new Date();
  const validFrom = options.validFrom ?? new Date(now.getTime() - 60_000).toISOString();
  const validUntil = options.validUntil ?? new Date(now.getTime() + 365 * 86_400_000).toISOString();
  const pair = (await crypto.subtle.generateKey(
    keyGenAlgorithm(algorithm) as EcKeyGenParams,
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const publicKeyJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  return {
    keyId,
    algorithm,
    privateKey: pair.privateKey,
    publicKey: pair.publicKey,
    publicKeyJwk,
    validFrom,
    validUntil,
  };
}

export async function importPublicKey(algorithm: SigningAlgorithm, jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "jwk",
    jwk,
    keyImportAlgorithm(algorithm) as EcKeyImportParams,
    true,
    ["verify"],
  );
}

export async function signBytes(
  signingKey: Pick<SigningKeyPair, "algorithm" | "privateKey">,
  payload: Uint8Array,
): Promise<string> {
  const sigBuf = await crypto.subtle.sign(
    signVerifyAlgorithm(signingKey.algorithm),
    signingKey.privateKey,
    toArrayBuffer(payload),
  );
  return `${signingKey.algorithm}:${bytesToBase64Url(new Uint8Array(sigBuf))}`;
}

export async function verifyBytesSignature(
  publicKey: CryptoKey,
  expectedAlgorithm: SigningAlgorithm,
  signature: string,
  payload: Uint8Array,
): Promise<boolean> {
  const colon = signature.indexOf(":");
  if (colon <= 0) return false;
  const algPrefix = signature.slice(0, colon);
  if (algPrefix !== expectedAlgorithm) return false;
  let sigBytes: Uint8Array;
  try {
    sigBytes = base64UrlToBytes(signature.slice(colon + 1));
  } catch {
    return false;
  }
  if (sigBytes.byteLength === 0) return false;
  try {
    return await crypto.subtle.verify(
      signVerifyAlgorithm(expectedAlgorithm),
      publicKey,
      toArrayBuffer(sigBytes),
      toArrayBuffer(payload),
    );
  } catch {
    return false;
  }
}

export function createTrustRootStore(initialRoots: PublicKeyRecord[] = []): TrustRootStore {
  const roots = new Map<string, PublicKeyRecord>();
  for (const r of initialRoots) {
    roots.set(r.keyId, structuredClone(r));
  }
  return { roots, revokedKeyIds: new Set<string>() };
}

export function publicRecordFromKeyPair(kp: SigningKeyPair): PublicKeyRecord {
  return {
    keyId: kp.keyId,
    algorithm: kp.algorithm,
    publicKeyJwk: structuredClone(kp.publicKeyJwk),
    validFrom: kp.validFrom,
    validUntil: kp.validUntil,
  };
}

/** 使用现有受信私钥为新轮换公钥签发标准密钥轮换证书（EX-06 信任链）。 */
export async function issueKeyRotationCertificate(
  issuerKey: SigningKeyPair,
  nextKey: SigningKeyPair,
  rotatedAt = new Date().toISOString(),
): Promise<KeyRotationCertificate> {
  const unsigned: Omit<KeyRotationCertificate, "signature"> = {
    certVersion: 1,
    newKeyId: nextKey.keyId,
    newAlgorithm: nextKey.algorithm,
    newPublicKeyJwk: structuredClone(nextKey.publicKeyJwk),
    validFrom: nextKey.validFrom,
    validUntil: nextKey.validUntil,
    signedByKeyId: issuerKey.keyId,
    rotatedAt,
  };
  const signature = await signBytes(issuerKey, certSigningBytes(unsigned));
  return { ...unsigned, signature };
}

function isWithinValidityWindow(validFrom: string, validUntil: string, nowMs: number): boolean {
  const fromMs = Date.parse(validFrom);
  const untilMs = Date.parse(validUntil);
  if (!Number.isFinite(fromMs) || !Number.isFinite(untilMs)) return false;
  return nowMs >= fromMs && nowMs <= untilMs;
}

export type KeyChainVerifyOutcome =
  | { ok: true; key: PublicKeyRecord; chainLength: number }
  | { ok: false; reason: string };

/**
 * 验证给定 keyId 是否直连受信根或通过有效的已签名密钥轮换证书链回溯到非吊销受信根。
 * 严禁接受自签名、断链、吊销或过期密钥（EX-06）。
 */
export async function resolveTrustedSigningKey(
  keyId: string,
  trustRoot: TrustRootStore,
  keyChain: readonly KeyRotationCertificate[] = [],
  nowMs = Date.now(),
): Promise<KeyChainVerifyOutcome> {
  if (!keyId || trustRoot.revokedKeyIds.has(keyId)) {
    return { ok: false, reason: "KEY_REVOKED_OR_EMPTY" };
  }
  const directRoot = trustRoot.roots.get(keyId);
  if (directRoot) {
    if (directRoot.revoked) return { ok: false, reason: "ROOT_KEY_REVOKED" };
    if (!isWithinValidityWindow(directRoot.validFrom, directRoot.validUntil, nowMs)) {
      return { ok: false, reason: "ROOT_KEY_EXPIRED_OR_NOT_YET_VALID" };
    }
    return { ok: true, key: directRoot, chainLength: 0 };
  }

  // 在轮换链中按有向无环图向信任根回溯（最多 8 跳防止环路与 DoS）
  const certByNewKey = new Map<string, KeyRotationCertificate>();
  for (const cert of keyChain) {
    certByNewKey.set(cert.newKeyId, cert);
  }

  const visited = new Set<string>();
  const path: KeyRotationCertificate[] = [];
  let cursor = keyId;

  while (path.length < 8) {
    if (visited.has(cursor)) return { ok: false, reason: "KEY_CHAIN_CYCLE" };
    visited.add(cursor);
    if (trustRoot.revokedKeyIds.has(cursor)) return { ok: false, reason: "KEY_CHAIN_CONTAINS_REVOKED_KEY" };

    const rootHit = trustRoot.roots.get(cursor);
    if (rootHit) {
      if (rootHit.revoked || !isWithinValidityWindow(rootHit.validFrom, rootHit.validUntil, nowMs)) {
        return { ok: false, reason: "TRUST_ROOT_INVALID" };
      }
      // 自根向下逐跳验签每个轮换证书
      let currentRecord = rootHit;
      for (let i = path.length - 1; i >= 0; i--) {
        const cert = path[i]!;
        if (cert.signedByKeyId !== currentRecord.keyId) {
          return { ok: false, reason: "KEY_CHAIN_ISSUER_MISMATCH" };
        }
        if (trustRoot.revokedKeyIds.has(cert.newKeyId)) {
          return { ok: false, reason: "ROTATED_KEY_REVOKED" };
        }
        if (!isWithinValidityWindow(cert.validFrom, cert.validUntil, nowMs)) {
          return { ok: false, reason: "ROTATED_KEY_EXPIRED_OR_NOT_YET_VALID" };
        }
        const issuerCryptoKey = await importPublicKey(currentRecord.algorithm, currentRecord.publicKeyJwk);
        const validSig = await verifyBytesSignature(
          issuerCryptoKey,
          currentRecord.algorithm,
          cert.signature,
          certSigningBytes(cert),
        );
        if (!validSig) {
          return { ok: false, reason: "ROTATION_CERT_SIGNATURE_INVALID" };
        }
        currentRecord = {
          keyId: cert.newKeyId,
          algorithm: cert.newAlgorithm,
          publicKeyJwk: cert.newPublicKeyJwk,
          validFrom: cert.validFrom,
          validUntil: cert.validUntil,
        };
      }
      return { ok: true, key: currentRecord, chainLength: path.length };
    }

    const cert = certByNewKey.get(cursor);
    if (!cert) return { ok: false, reason: "UNTRUSTED_KEY_ID" };
    if (cert.newKeyId === cert.signedByKeyId) return { ok: false, reason: "SELF_SIGNED_KEY_FORBIDDEN" };
    path.push(cert);
    cursor = cert.signedByKeyId;
  }

  return { ok: false, reason: "KEY_CHAIN_TOO_DEEP" };
}

/** 签名分发包清单（返回完整 DistributionManifest）。 */
export async function signDistributionManifest(
  unsigned: UnsignedDistributionManifest,
  signingKey: SigningKeyPair,
): Promise<DistributionManifest> {
  const withKey: UnsignedDistributionManifest = {
    ...unsigned,
    keyId: signingKey.keyId,
  };
  const signature = await signBytes(signingKey, manifestSigningBytes(withKey));
  return {
    ...withKey,
    signature,
  };
}

/** 验证分发包清单签名及密钥信任链。 */
export async function verifyDistributionManifestSignature(
  manifest: DistributionManifest,
  trustRoot: TrustRootStore,
  keyChain: readonly KeyRotationCertificate[] = [],
  nowMs = Date.now(),
): Promise<{ ok: true; keyId: string; chainLength: number } | { ok: false; reason: string }> {
  const keyRes = await resolveTrustedSigningKey(manifest.keyId, trustRoot, keyChain, nowMs);
  if (!keyRes.ok) return keyRes;
  const pubKey = await importPublicKey(keyRes.key.algorithm, keyRes.key.publicKeyJwk);
  const verified = await verifyBytesSignature(
    pubKey,
    keyRes.key.algorithm,
    manifest.signature,
    manifestSigningBytes(manifest),
  );
  if (!verified) return { ok: false, reason: "MANIFEST_SIGNATURE_INVALID" };
  return { ok: true, keyId: keyRes.key.keyId, chainLength: keyRes.chainLength };
}
