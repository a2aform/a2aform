// Node 24. Public MCP client and two separate WEB clients. The CLI never follows redirects.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, lstatSync } from "node:fs";
import { isAbsolute } from "node:path";

const scopes = ["form.read", "case.read", "case.write", "attachment.write", "case.check", "confirmation.request"];
const callback = "http://127.0.0.1:8765/acceptance/callback";
const random = () => randomBytes(32).toString("base64url");

// Only hard-coded stage identifiers, counts and HTTP statuses may reach stdout/stderr.
export class CheckError extends Error {}
export function check(condition, stage) {
  if (!condition) throw new CheckError(stage);
}

export function validateTarget(link, env) {
  check(env.A2AFORM_ACCEPTANCE_WRITE === "synthetic-relocation", "explicit-write-opt-in-required");
  const origin = env.A2AFORM_ACCEPTANCE_ORIGIN;
  check(/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(origin) && new URL(origin).origin === origin, "invalid-https-origin");
  check(link === origin + "/f/relocation", "unexpected-form-or-origin");
  const pause = Number(env.A2AFORM_ACCEPTANCE_PAUSE_SECONDS ?? "0");
  check(Number.isInteger(pause) && pause >= 0 && pause <= 300, "invalid-pause");
  return { origin, link, pause };
}

function sessionCookie(path, origin) {
  check(typeof path === "string" && isAbsolute(path), "dedicated-state-file-required");
  const stat = lstatSync(path);
  check(stat.isFile() && !(stat.mode & 0o077) && stat.size < 1_000_000, "use-private-state-file");
  const state = JSON.parse(readFileSync(path, "utf8"));
  const matched = state.cookies.filter((c) =>
    c.name === "__Host-a2aform" && c.domain === new URL(origin).hostname && c.path === "/" &&
    c.httpOnly && c.secure && (c.expires === -1 || c.expires > Date.now() / 1000));
  check(matched.length === 1 && /^[a-zA-Z0-9_-]{16,256}$/.test(matched[0].value), "dedicated-session-absent");
  return "__Host-a2aform=" + matched[0].value;
}

export function transport(origin, fetchImpl) {
  return async function request(stage, path, options = {}) {
    const { headers = {}, body, expected = 200, raw = false } = options;
    const url = new URL(path, origin);
    check(url.origin === origin && !url.username && !url.password, "unexpected-http-target");
    const form = body instanceof URLSearchParams;
    let response;
    try {
      response = await fetchImpl(url, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          accept: "application/json", "accept-language": "zh-CN",
          ...(body !== undefined && { "content-type": form ? "application/x-www-form-urlencoded" : "application/json" }),
          ...headers,
        },
        body: form ? body : JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw new CheckError(stage + "-transport");
    }
    check(response.status === expected, stage + "-http-" + response.status);
    if (raw) return response;
    try {
      return await response.json();
    } catch {
      throw new CheckError(stage + "-expected-json");
    }
  };
}

export async function webClient(request, origin, file, role) {
  const cookie = sessionCookie(file, origin);
  const session = await request(role + "-session", "/auth/session", { headers: { cookie } });
  check(session.authenticated && session.kind === "USER" && session.csrfToken &&
    session.tenantId && session.principalId, role + "-login");
  if (role === "reviewer") check(session.roles.includes("REVIEWER"), "reviewer-role");
  return {
    tenant: session.tenantId, principal: session.principalId, csrf: session.csrfToken,
    get: (stage, path, options) => request(stage, path, { ...options, headers: { cookie, ...options?.headers } }),
    post: (stage, path, body, expected = 200, raw = false) => request(stage, path, {
      headers: { cookie, origin, "x-csrf-token": session.csrfToken, "idempotency-key": randomUUID() },
      body, expected, raw,
    }),
  };
}

export async function authorize(request, applicant, origin) {
  const resource = origin + "/mcp";
  const descriptor = await request("resource-metadata", "/.well-known/oauth-protected-resource/mcp");
  check(descriptor.resource === resource && descriptor.authorization_servers?.includes(origin), "protected-resource");
  const metadata = await request("oauth-metadata", "/.well-known/oauth-authorization-server");
  check(metadata.issuer === origin && metadata.code_challenge_methods_supported?.includes("S256") &&
    metadata.authorization_endpoint === origin + "/oauth/authorize" &&
    metadata.token_endpoint === origin + "/oauth/token" &&
    metadata.registration_endpoint === origin + "/oauth/register", "issuer-or-endpoint");

  const client = await request("register", metadata.registration_endpoint, {
    body: { client_name: "A2A Form synthetic acceptance", token_endpoint_auth_method: "none",
      redirect_uris: [callback], response_types: ["code"], grant_types: ["authorization_code"] },
    expected: 201,
  });
  check(client.client_id && client.redirect_uris?.[0] === callback, "client-registration");
  const verifier = random();
  const state = random();
  const params = new URLSearchParams({
    client_id: client.client_id, response_type: "code", redirect_uri: callback, resource, state,
    scope: scopes.join(" "), code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  const consent = await applicant.get("consent", "/oauth/authorize?" + params,
    { raw: true, headers: { accept: "text/html" } });
  const html = await consent.text();
  // Select the single designated published form only. Do not follow URLs in HTML.
  check(html.includes('name="csrf_token" value="' + applicant.csrf + '"') &&
    /(?:<input type="radio" name="form_id"|<option) value="form_relocation"[^>]*>[^<]*(?:<span class="muted">)?\(\/f\/relocation[ )]/.test(html),
    "consent-missing-form-or-csrf");
  params.set("form_id", "form_relocation");
  params.set("csrf_token", applicant.csrf);
  params.set("decision", "approve");
  const redirect = await applicant.post("consent-decision", "/oauth/authorize", params, 303, true);
  const location = new URL(redirect.headers.get("location"));
  const q = location.searchParams;
  check(location.origin + location.pathname === callback && !location.username && !location.password &&
    !location.hash && q.get("state") === state && q.get("iss") === origin && q.get("code") && !q.has("error"),
    "invalid-callback");
  return request("token", metadata.token_endpoint, { body: new URLSearchParams({
    grant_type: "authorization_code", client_id: client.client_id, redirect_uri: callback,
    resource, code: q.get("code"), code_verifier: verifier,
  }) });
}

export async function mcp(request, token, pause) {
  const granted = token.scope?.split(" ");
  check(token.token_type === "Bearer" && token.access_token && granted?.length === scopes.length &&
    scopes.every((scope) => granted.includes(scope)), "invalid-token-scope");
  check(Number.isInteger(token.expires_in) && token.expires_in > 4 * pause + 60 &&
    token.expires_in <= 3600, "unexpected-token-ttl");
  const expiry = Date.now() + token.expires_in * 1000;
  let id = 0;
  async function rpc(method, params) {
    const stage = params.name ?? method;
    check(Date.now() < expiry, "grant-expired");
    const envelope = await request(stage, "/f/relocation", {
      headers: { accept: "application/json, text/event-stream", authorization: "Bearer " + token.access_token },
      body: { jsonrpc: "2.0", id: ++id, method, params },
    });
    check(envelope.id === id && envelope.jsonrpc === "2.0" && !envelope.error &&
      envelope.result && !envelope.result.isError, stage + "-rpc");
    return envelope.result;
  }
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {},
    clientInfo: { name: "a2aform-synthetic-acceptance", version: "1.0" } });
  check(init.capabilities?.tools, "mcp-init");
  const names = (await rpc("tools/list", {})).tools.map((t) => t.name);
  const allowed = ["get_form", "list_my_cases", "get_case", "create_case", "patch_case", "upload_attachment",
    "precheck_case", "request_confirmation"];
  check(allowed.every((name) => names.includes(name)) && names.every((name) => allowed.includes(name)), "mcp-tools");
  return async (name, args) => {
    check(allowed.includes(name), "unexpected-tool");
    const write = !["get_form", "list_my_cases", "get_case"].includes(name);
    const result = await rpc("tools/call", { name, arguments: { ...args, ...(write && { intentId: randomUUID() }) } });
    return result.structuredContent;
  };
}
