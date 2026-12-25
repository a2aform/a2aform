import type { A2AIdDescriptor } from "../../../contracts/src/catalog.ts";
import {
  IdentityError,
  defaultClock,
  type Clock,
} from "./types.ts";
import { base64UrlEncode } from "./pkce-oidc.ts";
import { isLoopbackHostname } from "./remote-oidc-verifier.ts";

export const A2A_ENTITY_KINDS = [
  "assistant",
  "service",
  "organization",
  "agent",
] as const;
export type A2AEntityKind = (typeof A2A_ENTITY_KINDS)[number];

/**
 * Six strictly separated security capability layers.
 * An A2A ID alone sits at layer 1 (`identifier`), and a signed A2A ID proof sits at layer 3 (`identity_proof`).
 * Neither can ever substitute for login credentials, user consent, agent delegation, or official intake authority.
 */
export const IDENTITY_CAPABILITY_LAYERS = [
  "identifier",
  "login_credential",
  "identity_proof",
  "user_consent",
  "agent_delegation",
  "official_intake_authority",
] as const;
export type IdentityCapabilityLayer = (typeof IDENTITY_CAPABILITY_LAYERS)[number];

export interface ParsedA2AId extends A2AIdDescriptor {
  scheme: "a2a" | "did:web";
  issuerHost: string;
  didUri: string;
}

const VALID_HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const LOCAL_HOST_RE = /^(?:(?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1)(?::\d{1,5})?$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const LOCAL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,127}$/;

function validateHost(rawHost: string, allowLocalhost: boolean, requestId?: string): { host: string; origin: string } {
  const lower = rawHost.trim().toLowerCase();
  if (!lower || /[\s/\\@#?]/.test(lower)) {
    throw new IdentityError({
      code: "INVALID_A2A_ID",
      status: 400,
      message: "A2A ID issuer host is invalid.",
      requestId,
    });
  }

  if (allowLocalhost && LOCAL_HOST_RE.test(lower)) {
    const scheme = lower.startsWith("localhost") || lower.startsWith("127.0.0.1") || lower.includes(".localhost")
      ? "http"
      : "https";
    return { host: lower, origin: `${scheme}://${lower}` };
  }

  const withoutPort = lower.replace(/:\d{1,5}$/, "");
  if (lower.includes(":") || IPV4_RE.test(withoutPort) || !VALID_HOST_RE.test(lower) || lower.length > 253) {
    throw new IdentityError({
      code: "INVALID_A2A_ID",
      status: 400,
      message: "A2A ID issuer host must be a valid DNS domain.",
      requestId,
    });
  }
  return { host: lower, origin: `https://${lower}` };
}

export function formatA2AId(params: {
  issuerHost: string;
  entityKind: A2AEntityKind;
  localId: string;
  allowLocalhost?: boolean;
}): string {
  const { host } = validateHost(params.issuerHost, params.allowLocalhost ?? false);
  if (!LOCAL_ID_RE.test(params.localId) || params.localId.includes("..")) {
    throw new IdentityError({
      code: "INVALID_A2A_ID",
      status: 400,
      message: "A2A ID local identifier is invalid.",
    });
  }
  return `a2a://${host}/${params.entityKind}/${params.localId}`;
}

export function toDidWebUri(descriptor: Pick<ParsedA2AId, "issuerHost" | "entityKind" | "localId">): string {
  const encodedHost = descriptor.issuerHost.replace(/:/g, "%3A");
  return `did:web:${encodedHost}:${descriptor.entityKind}:${descriptor.localId}`;
}

/**
 * Parses and validates standardized A2A IDs in either canonical `a2a://<host>/<kind>/<localId>`
 * or interoperable `did:web:<host>:<kind>:<localId>` format.
 * Does NOT require any centralized SaaS registration.
 */
export function parseA2AId(
  raw: string,
  options: { allowLocalhost?: boolean; requestId?: string } = {},
): ParsedA2AId {
  const allowLocalhost = options.allowLocalhost ?? false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || /[\s\r\n\0#?]/.test(trimmed)) {
    throw new IdentityError({
      code: "INVALID_A2A_ID",
      status: 400,
      message: "A2A ID format is invalid.",
      requestId: options.requestId,
    });
  }

  if (trimmed.startsWith("did:web:")) {
    const parts = trimmed.slice("did:web:".length).split(":");
    if (parts.length !== 3) {
      throw new IdentityError({
        code: "INVALID_A2A_ID",
        status: 400,
        message: "did:web A2A ID must have format did:web:<host>:<kind>:<localId>.",
        requestId: options.requestId,
      });
    }
    const rawHost = decodeURIComponent(parts[0]!);
    const kind = parts[1]!;
    const localId = parts[2]!;
    if (!(A2A_ENTITY_KINDS as readonly string[]).includes(kind)) {
      throw new IdentityError({
        code: "INVALID_A2A_ID",
        status: 400,
        message: "A2A ID entity kind is unsupported.",
        requestId: options.requestId,
      });
    }
    if (!LOCAL_ID_RE.test(localId) || localId.includes("..")) {
      throw new IdentityError({
        code: "INVALID_A2A_ID",
        status: 400,
        message: "A2A ID local identifier is invalid.",
        requestId: options.requestId,
      });
    }
    const { host, origin } = validateHost(rawHost, allowLocalhost, options.requestId);
    const entityKind = kind as A2AEntityKind;
    const canonical = `a2a://${host}/${entityKind}/${localId}`;
    return {
      scheme: "did:web",
      a2aId: canonical,
      didUri: toDidWebUri({ issuerHost: host, entityKind, localId }),
      entityKind,
      issuerHost: host,
      issuerOrigin: origin,
      localId,
      verificationMethod: `${origin}/.well-known/a2a-identity.json`,
      isLoginCredential: false,
      grantsUserDataAccess: false,
    };
  }

  if (!trimmed.startsWith("a2a://")) {
    throw new IdentityError({
      code: "INVALID_A2A_ID",
      status: 400,
      message: "A2A ID must start with a2a:// or did:web:.",
      requestId: options.requestId,
    });
  }

  const remainder = trimmed.slice("a2a://".length);
  if (remainder.includes("@") || remainder.includes("\\")) {
    throw new IdentityError({
      code: "INVALID_A2A_ID",
      status: 400,
      message: "A2A ID must not contain userinfo or backslashes.",
      requestId: options.requestId,
    });
  }
  const segments = remainder.split("/");
  if (segments.length !== 3) {
    throw new IdentityError({
      code: "INVALID_A2A_ID",
      status: 400,
      message: "A2A ID must match a2a://<issuer-host>/<kind>/<local-id>.",
      requestId: options.requestId,
    });
  }
  const [rawHost, kind, localId] = segments as [string, string, string];
  if (!(A2A_ENTITY_KINDS as readonly string[]).includes(kind)) {
    throw new IdentityError({
      code: "INVALID_A2A_ID",
      status: 400,
      message: "A2A ID entity kind is unsupported.",
      requestId: options.requestId,
    });
  }
  if (!LOCAL_ID_RE.test(localId) || localId.includes("..")) {
    throw new IdentityError({
      code: "INVALID_A2A_ID",
      status: 400,
      message: "A2A ID local identifier is invalid.",
      requestId: options.requestId,
    });
  }
  const { host, origin } = validateHost(rawHost, allowLocalhost, options.requestId);
  const entityKind = kind as A2AEntityKind;
  return {
    scheme: "a2a",
    a2aId: `a2a://${host}/${entityKind}/${localId}`,
    didUri: toDidWebUri({ issuerHost: host, entityKind, localId }),
    entityKind,
    issuerHost: host,
    issuerOrigin: origin,
    localId,
    verificationMethod: `${origin}/.well-known/a2a-identity.json`,
    isLoginCredential: false,
    grantsUserDataAccess: false,
  };
}

export type A2AProofAlgorithm = "ES256" | "RS256";

export interface A2APublicJwk extends JsonWebKey {
  kid: string;
  alg?: A2AProofAlgorithm;
  use?: string;
}

export interface A2AIdentityDocument {
  a2aId: string;
  keys: readonly A2APublicJwk[];
}

export interface A2AIdentityResolver {
  resolvePublicKey(parsed: ParsedA2AId, kid: string): Promise<A2APublicJwk | null>;
}

/**
 * Production default: fails closed when no A2A identity key resolver is configured.
 */
export class UnconfiguredA2AIdentityResolver implements A2AIdentityResolver {
  async resolvePublicKey(): Promise<A2APublicJwk | null> {
    throw new IdentityError({
      code: "A2A_RESOLVER_UNCONFIGURED",
      status: 503,
      message: "A2A identity key resolver is not configured.",
    });
  }
}

/**
 * In-memory A2A public key registry for deterministic testing and pre-pinned federation keys.
 */
export class InMemoryA2AKeyRegistry implements A2AIdentityResolver {
  private readonly docs = new Map<string, A2AIdentityDocument>();

  registerDocument(doc: A2AIdentityDocument): void {
    this.docs.set(doc.a2aId, structuredClone(doc));
  }

  revokeKey(a2aId: string, kid: string): void {
    const doc = this.docs.get(a2aId);
    if (!doc) return;
    this.docs.set(a2aId, {
      ...doc,
      keys: doc.keys.filter((k) => k.kid !== kid),
    });
  }

  async resolvePublicKey(parsed: ParsedA2AId, kid: string): Promise<A2APublicJwk | null> {
    const doc = this.docs.get(parsed.a2aId);
    if (!doc) return null;
    return doc.keys.find((k) => k.kid === kid) ?? null;
  }
}

/**
 * HTTPS-only federated resolver fetching `{issuerOrigin}/.well-known/a2a-identity.json`.
 * Never follows redirects, enforces size/timeout bounds, and fails closed.
 */
export class RemoteA2AIdentityResolver implements A2AIdentityResolver {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly allowInsecureLoopback: boolean;

  constructor(options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    allowInsecureLoopback?: boolean;
  } = {}) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.allowInsecureLoopback = options.allowInsecureLoopback ?? false;
  }

  async resolvePublicKey(parsed: ParsedA2AId, kid: string): Promise<A2APublicJwk | null> {
    const url = new URL(`${parsed.issuerOrigin}/.well-known/a2a-identity.json`);
    if (
      url.protocol !== "https:" &&
      !(this.allowInsecureLoopback && isLoopbackHostname(url.hostname))
    ) {
      throw new IdentityError({
        code: "HTTPS_REQUIRED",
        status: 400,
        message: "A2A identity resolution requires HTTPS.",
      });
    }
    let res: Response;
    try {
      res = await this.fetchImpl(url.toString(), {
        method: "GET",
        redirect: "manual",
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new IdentityError({
        code: "A2A_RESOLUTION_FAILED",
        status: 502,
        message: "Failed to resolve remote A2A identity document.",
      });
    }
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length > 128 * 1024) {
      throw new IdentityError({
        code: "A2A_RESOLUTION_FAILED",
        status: 502,
        message: "A2A identity document exceeded size limit.",
      });
    }
    let body: { identities?: A2AIdentityDocument[]; a2aId?: string; keys?: A2APublicJwk[] };
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      return null;
    }
    if (Array.isArray(body.identities)) {
      const doc = body.identities.find((d) => d.a2aId === parsed.a2aId);
      return doc?.keys.find((k) => k.kid === kid) ?? null;
    }
    if (body.a2aId === parsed.a2aId && Array.isArray(body.keys)) {
      return body.keys.find((k) => k.kid === kid) ?? null;
    }
    return null;
  }
}

export interface A2AIdentityProof {
  alg: A2AProofAlgorithm;
  kid: string;
  a2aId: string;
  audience: string;
  nonce: string;
  issuedAt: number; // epoch seconds
  expiresAt: number; // epoch seconds
  challenge?: string;
  signature: string; // base64url
}

export interface VerifiedA2AIdentityProof {
  descriptor: ParsedA2AId;
  kid: string;
  alg: A2AProofAlgorithm;
  audience: string;
  nonce: string;
  verifiedAt: string;
  /** Strictly proves key possession for an identifier — NEVER login, consent, delegation, or intake authority. */
  satisfiedLayer: "identity_proof";
  isLoginCredential: false;
  grantsUserDataAccess: false;
}

function base64UrlDecode(input: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) {
    throw new IdentityError({
      code: "INVALID_A2A_PROOF",
      status: 401,
      message: "Malformed A2A proof signature encoding.",
    });
  }
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function canonicalProofSigningInput(proof: Omit<A2AIdentityProof, "signature">): Uint8Array {
  const canonical = JSON.stringify({
    alg: proof.alg,
    kid: proof.kid,
    a2aId: proof.a2aId,
    audience: proof.audience,
    nonce: proof.nonce,
    issuedAt: proof.issuedAt,
    expiresAt: proof.expiresAt,
    ...(proof.challenge !== undefined ? { challenge: proof.challenge } : {}),
  });
  return new TextEncoder().encode(canonical);
}

/**
 * Generates a standard Web Crypto keypair (ES256 P-256 or RS256) for A2A ID proof signing & verification.
 */
export async function generateA2AKeyPair(
  alg: A2AProofAlgorithm = "ES256",
  kid = "key-1",
): Promise<{ privateKey: CryptoKey; publicJwk: A2APublicJwk }> {
  if (alg === "ES256") {
    const pair = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const exported = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
    return {
      privateKey: pair.privateKey,
      publicJwk: {
        kty: "EC",
        crv: "P-256",
        x: exported.x,
        y: exported.y,
        kid,
        alg: "ES256",
        use: "sig",
      },
    };
  }

  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const exported = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  return {
    privateKey: pair.privateKey,
    publicJwk: {
      kty: "RSA",
      n: exported.n,
      e: exported.e,
      kid,
      alg: "RS256",
      use: "sig",
    },
  };
}

export async function signA2AIdProof(
  payload: Omit<A2AIdentityProof, "signature">,
  privateKey: CryptoKey,
): Promise<A2AIdentityProof> {
  const input = canonicalProofSigningInput(payload);
  let rawSig: ArrayBuffer;
  if (payload.alg === "ES256") {
    rawSig = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      privateKey,
      input as BufferSource,
    );
  } else {
    rawSig = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      privateKey,
      input as BufferSource,
    );
  }
  return {
    ...payload,
    signature: base64UrlEncode(new Uint8Array(rawSig)),
  };
}

export interface A2AIdProofVerifierOptions {
  resolver?: A2AIdentityResolver;
  clock?: Clock;
  allowLocalhost?: boolean;
  clockSkewSec?: number;
  maxProofTtlSec?: number;
}

/**
 * Verifies cryptographic A2A ID proofs using standard Web Crypto (ES256 / RS256)
 * with strict audience binding, expiry, and nonce replay prevention.
 */
export class A2AIdProofVerifier {
  private readonly resolver: A2AIdentityResolver;
  private readonly clock: Clock;
  private readonly allowLocalhost: boolean;
  private readonly clockSkewSec: number;
  private readonly maxProofTtlSec: number;
  private readonly seenNonces = new Map<string, number>();

  constructor(options: A2AIdProofVerifierOptions = {}) {
    this.resolver = options.resolver ?? new UnconfiguredA2AIdentityResolver();
    this.clock = options.clock ?? defaultClock;
    this.allowLocalhost = options.allowLocalhost ?? false;
    this.clockSkewSec = options.clockSkewSec ?? 60;
    this.maxProofTtlSec = options.maxProofTtlSec ?? 300;
  }

  async verifyProof(params: {
    proof: A2AIdentityProof;
    expectedAudience: string;
    expectedChallenge?: string;
    requestId?: string;
  }): Promise<VerifiedA2AIdentityProof> {
    const { proof } = params;
    const parsed = parseA2AId(proof.a2aId, {
      allowLocalhost: this.allowLocalhost,
      requestId: params.requestId,
    });

    if (proof.alg !== "ES256" && proof.alg !== "RS256") {
      throw new IdentityError({
        code: "INVALID_A2A_PROOF",
        status: 401,
        message: "Unsupported A2A proof signing algorithm.",
        requestId: params.requestId,
      });
    }

    if (proof.audience !== params.expectedAudience) {
      throw new IdentityError({
        code: "A2A_PROOF_AUDIENCE_MISMATCH",
        status: 401,
        message: "A2A proof audience does not match this service.",
        requestId: params.requestId,
      });
    }

    if (params.expectedChallenge !== undefined && proof.challenge !== params.expectedChallenge) {
      throw new IdentityError({
        code: "A2A_PROOF_CHALLENGE_MISMATCH",
        status: 401,
        message: "A2A proof challenge does not match.",
        requestId: params.requestId,
      });
    }

    const nowMs = this.clock();
    const nowSec = Math.floor(nowMs / 1000);
    if (!Number.isFinite(proof.issuedAt) || !Number.isFinite(proof.expiresAt)) {
      throw new IdentityError({
        code: "INVALID_A2A_PROOF",
        status: 401,
        message: "A2A proof timestamps are invalid.",
        requestId: params.requestId,
      });
    }
    if (proof.issuedAt > nowSec + this.clockSkewSec) {
      throw new IdentityError({
        code: "INVALID_A2A_PROOF",
        status: 401,
        message: "A2A proof issuedAt is in the future.",
        requestId: params.requestId,
      });
    }
    if (proof.expiresAt <= nowSec) {
      throw new IdentityError({
        code: "A2A_PROOF_EXPIRED",
        status: 401,
        message: "A2A proof has expired.",
        requestId: params.requestId,
      });
    }
    if (proof.expiresAt - proof.issuedAt > this.maxProofTtlSec) {
      throw new IdentityError({
        code: "INVALID_A2A_PROOF",
        status: 401,
        message: "A2A proof lifetime exceeds maximum allowed duration.",
        requestId: params.requestId,
      });
    }
    if (!proof.nonce || proof.nonce.length < 12) {
      throw new IdentityError({
        code: "INVALID_A2A_PROOF",
        status: 401,
        message: "A2A proof requires a high-entropy nonce.",
        requestId: params.requestId,
      });
    }

    // Evict expired nonces and reject replays
    for (const [k, expSec] of this.seenNonces.entries()) {
      if (expSec <= nowSec) this.seenNonces.delete(k);
    }
    const nonceKey = `${parsed.a2aId}::${proof.nonce}`;
    if (this.seenNonces.has(nonceKey)) {
      throw new IdentityError({
        code: "A2A_PROOF_REPLAYED",
        status: 401,
        message: "A2A proof nonce has already been used.",
        requestId: params.requestId,
      });
    }

    const jwk = await this.resolver.resolvePublicKey(parsed, proof.kid);
    if (!jwk || (jwk.use !== undefined && jwk.use !== "sig") || (jwk.alg !== undefined && jwk.alg !== proof.alg)) {
      throw new IdentityError({
        code: "A2A_KEY_UNKNOWN",
        status: 401,
        message: "A2A identity signing key is unknown or revoked.",
        requestId: params.requestId,
      });
    }

    const sigBytes = base64UrlDecode(proof.signature);
    const { signature: _sig, ...unsigned } = proof;
    const signingInput = canonicalProofSigningInput({ ...unsigned, a2aId: parsed.a2aId });
    const rawSigningInput = canonicalProofSigningInput(unsigned);

    const verifyWith = async (data: Uint8Array): Promise<boolean> => {
      try {
        if (proof.alg === "ES256") {
          if (jwk.kty !== "EC" || jwk.crv !== "P-256" || sigBytes.length !== 64) return false;
          const pub = await crypto.subtle.importKey(
            "jwk",
            { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y },
            { name: "ECDSA", namedCurve: "P-256" },
            false,
            ["verify"],
          );
          return await crypto.subtle.verify(
            { name: "ECDSA", hash: "SHA-256" },
            pub,
            sigBytes as BufferSource,
            data as BufferSource,
          );
        }
        if (jwk.kty !== "RSA") return false;
        const pub = await crypto.subtle.importKey(
          "jwk",
          { kty: "RSA", n: jwk.n, e: jwk.e },
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          false,
          ["verify"],
        );
        return await crypto.subtle.verify(
          "RSASSA-PKCS1-v1_5",
          pub,
          sigBytes as BufferSource,
          data as BufferSource,
        );
      } catch {
        return false;
      }
    };

    const ok = (await verifyWith(rawSigningInput)) || (await verifyWith(signingInput));
    if (!ok) {
      throw new IdentityError({
        code: "INVALID_A2A_PROOF",
        status: 401,
        message: "A2A proof signature verification failed.",
        requestId: params.requestId,
      });
    }

    this.seenNonces.set(nonceKey, proof.expiresAt);

    return {
      descriptor: parsed,
      kid: proof.kid,
      alg: proof.alg,
      audience: proof.audience,
      nonce: proof.nonce,
      verifiedAt: new Date(nowMs).toISOString(),
      satisfiedLayer: "identity_proof",
      isLoginCredential: false,
      grantsUserDataAccess: false,
    };
  }
}

/**
 * Enforces the core A2A ID invariant:
 * Presenting an A2A ID (or even a cryptographically verified A2A ID proof) NEVER grants
 * login session status, user data access, user consent, agent delegation, or official intake authority.
 */
export function assertA2AIdBoundary(params: {
  presentLayers: readonly IdentityCapabilityLayer[];
  requiredLayer: IdentityCapabilityLayer;
  requestId?: string;
}): void {
  if (params.presentLayers.includes(params.requiredLayer)) {
    return;
  }

  const onlyIdentifierOrProof = params.presentLayers.every(
    (layer) => layer === "identifier" || layer === "identity_proof",
  );
  if (
    onlyIdentifierOrProof &&
    (params.requiredLayer === "login_credential" ||
      params.requiredLayer === "user_consent" ||
      params.requiredLayer === "agent_delegation" ||
      params.requiredLayer === "official_intake_authority")
  ) {
    throw new IdentityError({
      code: "A2A_ID_INSUFFICIENT",
      status: 403,
      message: `An A2A ID or identity proof alone cannot satisfy ${params.requiredLayer}; explicit user authentication and authorization are required.`,
      requestId: params.requestId,
    });
  }

  throw new IdentityError({
    code: "AUTHORIZATION_BOUNDARY_VIOLATION",
    status: 403,
    message: `Missing required authorization boundary: ${params.requiredLayer}.`,
    requestId: params.requestId,
  });
}
