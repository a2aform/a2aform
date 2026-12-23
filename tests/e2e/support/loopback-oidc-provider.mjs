// Loopback-only fake OIDC provider for the browser OIDC login regression test.
// Fictional subjects only. Serves discovery, JWKS, /authorize (auto-approves the configured subject)
// and /token (authorization_code + PKCE S256, public client). Never used outside tests.
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";

const port = Number(process.env.IDP_PORT || 0);
const subject = process.env.IDP_SUBJECT || "u_linxia";
const b64u = (b) => Buffer.from(b).toString("base64url");
const kp = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const pub = await crypto.subtle.exportKey("jwk", kp.publicKey);
const jwk = { kty: "RSA", n: pub.n, e: pub.e, kid: "loopback-idp-1", use: "sig", alg: "RS256" };
const codes = new Map();
let issuer = "";

async function idToken(nonce, clientId) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u(JSON.stringify({ alg: "RS256", kid: "loopback-idp-1", typ: "JWT" }));
  const p = b64u(JSON.stringify({ iss: issuer, sub: subject, aud: clientId, nonce, iat: now, exp: now + 300 }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", kp.privateKey, new TextEncoder().encode(h + "." + p));
  return h + "." + p + "." + b64u(new Uint8Array(sig));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", issuer);
  const json = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/.well-known/openid-configuration") {
    return json(200, {
      issuer,
      authorization_endpoint: issuer + "/authorize",
      token_endpoint: issuer + "/token",
      jwks_uri: issuer + "/jwks",
      response_types_supported: ["code"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
      code_challenge_methods_supported: ["S256"],
    });
  }
  if (url.pathname === "/jwks") return json(200, { keys: [jwk] });
  if (url.pathname === "/authorize") {
    const q = url.searchParams;
    if (q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" || !q.get("code_challenge")) {
      res.writeHead(400);
      return res.end("bad authorize request");
    }
    const code = randomBytes(24).toString("base64url");
    codes.set(code, {
      nonce: q.get("nonce"),
      challenge: q.get("code_challenge"),
      clientId: q.get("client_id"),
      redirectUri: q.get("redirect_uri"),
    });
    const back = new URL(q.get("redirect_uri"));
    back.searchParams.set("code", code);
    back.searchParams.set("state", q.get("state"));
    res.writeHead(302, { location: back.toString() });
    return res.end();
  }
  if (url.pathname === "/token" && req.method === "POST") {
    let b = "";
    for await (const c of req) b += c;
    const f = new URLSearchParams(b);
    const entry = codes.get(f.get("code"));
    codes.delete(f.get("code"));
    const pkce = entry && b64u(createHash("sha256").update(f.get("code_verifier") || "").digest()) === entry.challenge;
    if (
      !entry ||
      f.get("grant_type") !== "authorization_code" ||
      f.get("client_id") !== entry.clientId ||
      f.get("redirect_uri") !== entry.redirectUri ||
      !pkce ||
      f.get("client_secret")
    ) {
      return json(400, { error: "invalid_grant" });
    }
    return json(200, {
      access_token: randomBytes(16).toString("base64url"),
      token_type: "Bearer",
      id_token: await idToken(entry.nonce, entry.clientId),
    });
  }
  res.writeHead(404);
  res.end();
});
server.listen(port, "127.0.0.1", () => {
  issuer = "http://localhost:" + server.address().port;
  console.log("loopback idp on " + issuer);
});
