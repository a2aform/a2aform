// AF-052: application request log with sensitive path segments redacted.
// Confirmation links (/confirm/{id}, /api/v1/confirmations/{id}) act as bearer-like
// capabilities; attachment identifiers and file paths point at original materials.
// The application log therefore records a route template, never those values,
// and never cookies, Authorization headers, query strings or bodies.

const RULES: [RegExp, string][] = [
  [/^\/confirm\/[^/]+/, "/confirm/:confirmationId"],
  [/^(\/api\/v1\/confirmations)\/[^/]+/, "$1/:confirmationId"],
  [/^(\/api\/v1\/cases)\/[^/]+/, "$1/:caseId"],
  [/^(\/api\/v1\/staff\/cases)\/[^/]+/, "$1/:caseId"],
  [/^(\/api\/v1\/reviewer\/cases)\/[^/]+/, "$1/:caseId"],
  [/(\/submissions)\/[^/]+/, "$1/:receiptId"],
  [/^(\/api\/v1\/admin\/domains)\/[^/]+/, "$1/:hostname"],
  [/^(\/staff\/cases)\/[^/]+/, "$1/:caseId"],
];

const SAFE_PREFIXES = ["/api/", "/f/", "/confirm/", "/auth/", "/oauth/", "/staff", "/mcp", "/a2a", "/.well-known/", "/healthz", "/readyz", "/me/", "/local/"];

export function redactPathForLog(pathname: string): string {
  let p = pathname;
  for (const [re, rep] of RULES) p = p.replace(re, rep);
  // Any remaining opaque identifier-looking segment is masked.
  p = p
    .split("/")
    .map((seg) => (/^(?:cf|c|rcpt|att|evt|pc|tok|cr)_[A-Za-z0-9]+$/.test(seg) || /^[A-Fa-f0-9]{16,}$/.test(seg) ? ":id" : seg))
    .join("/");
  if (!SAFE_PREFIXES.some((s) => p === s || p.startsWith(s))) {
    // Static assets keep their name; anything else unknown is reduced to its first segment.
    if (!p.startsWith("/assets/")) p = "/" + (p.split("/")[1] ?? "") + (p.split("/").length > 2 ? "/…" : "");
  }
  return p;
}

export function logRequestRedacted(method: string, url: string, status: number, requestId: string | null, startedMs: number): void {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    pathname = "/";
  }
  console.warn(
    JSON.stringify({
      level: "info",
      event: "http.request",
      method,
      route: redactPathForLog(pathname),
      status,
      requestId,
      durationMs: Math.max(0, Math.round(performance.now() - startedMs)),
    }),
  );
}
