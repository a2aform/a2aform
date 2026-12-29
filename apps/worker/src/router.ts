import {
  AppError,
  cryptoIdGenerator,
  errorResponse,
  jsonResponse,
  isSupportedLocale,
  negotiateLocale,
  systemClock,
  type ClockPort,
  type HealthzResponse,
  type IdGeneratorPort,
  type IdentityPort,
  type JobsPort,
  type ReadyzResponse,
  type SubRouter,
  type SubRouterContext,
  type WorkerEnv,
} from "@a2aform/contracts";

import { publicFormHtml } from "./agents/public-form.ts";

export interface WorkerDeps {
  /** G02: identity & multi-tenant principal resolver */
  identity?: IdentityPort;
  /** G02: /auth/*, /oauth/*, /.well-known/oauth-*, /api/v1/me/grants/* */
  identityRoutes?: SubRouter;
  /** G03: /api/v1/forms/*, /api/v1/cases/*, /api/v1/confirmations/* */
  casesRoutes?: SubRouter;
  /** G03: /api/v1/catalog*, /api/v1/contributions*, /api/v1/reviews* */
  catalogRoutes?: SubRouter;
  /** G05: /api/v1/admin/*, /api/v1/staff/* */
  staffRoutes?: SubRouter;
  /** G06: /.well-known/agent-card.json, /mcp, /a2a */
  agentRoutes?: SubRouter;
  /** G07: /api/v1/distribution*, package download & sync endpoints */
  distributionRoutes?: SubRouter;
  /** G07: queue consumer & cron sweeper */
  jobs?: JobsPort;
  clock?: ClockPort;
  idGen?: IdGeneratorPort;
}

const VALID_HOST_PATTERN = /^[a-z0-9.-]+(?::\d{1,5})?$/i;

const SPA_SHELL_PATTERNS = [
  /^\/$/,
  /^\/f\/[a-z0-9][a-z0-9-]{0,79}$/,
  /^\/confirm\/[A-Za-z0-9_-]{1,128}$/,
  /^\/me(?:\/.*)?$/,
  /^\/staff(?:\/.*)?$/,
  /^\/admin(?:\/.*)?$/,
  /^\/catalog(?:\/.*)?$/,
  /^\/templates(?:\/.*)?$/,
  /^\/simulate(?:\/.*)?$/,
  /^\/workspace(?:\/.*)?$/,
  /^\/builder(?:\/.*)?$/,
  /^\/contributions(?:\/.*)?$/,
  /^\/reviews(?:\/.*)?$/,
  /^\/downloads(?:\/.*)?$/,
];

function isStaticAssetPath(pathname: string): boolean {
  return (
    pathname.startsWith("/assets/") ||
    pathname === "/favicon.ico" ||
    pathname === "/robots.txt" ||
    pathname === "/manifest.webmanifest"
  );
}

/**
 * MCP Streamable HTTP clients POST JSON-RPC and send Accept listing both
 * application/json and text/event-stream. Only such requests on /f/{slug} are
 * treated as MCP; anything else keeps the browser behaviour.
 */
export function isMcpStreamablePost(request: Request): boolean {
  if (request.method.toUpperCase() !== "POST") return false;
  const ct = (request.headers.get("content-type") ?? "").toLowerCase();
  const accept = (request.headers.get("accept") ?? "").toLowerCase();
  return (
    ct.includes("application/json") &&
    accept.includes("application/json") &&
    accept.includes("text/event-stream")
  );
}

/** Same-origin discovery links advertised by the ordinary form page (relative paths only). */
export function formLinkHeader(manifestHref: string): string {
  return [
    `<${manifestHref}>; rel="alternate"; type="application/json"`,
    `</mcp>; rel="mcp"`,
    `</.well-known/agent-card.json>; rel="agent-card"; type="application/json"`,
  ].join(", ");
}

export function formLinkTags(manifestHref: string): string {
  return [
    `<link rel="alternate" type="application/json" href="${manifestHref}" />`,
    `<link rel="mcp" href="/mcp" />`,
    `<link rel="agent-card" type="application/json" href="/.well-known/agent-card.json" />`,
  ].join("\n  ");
}

/**
 * Resolves the machine-readable JSON discovery endpoint for any public SPA page
 * so AI agents & non-JS crawlers never face an empty `<div id="root"></div>`.
 */
export function resolveSpaDiscoveryHref(pathname: string, url: URL): string | null {
  const formMatch = pathname.match(/^\/f\/([a-z0-9][a-z0-9-]{0,79})$/);
  if (formMatch?.[1]) return `/api/v1/forms/${formMatch[1]}/manifest`;
  if (pathname === "/" || pathname === "/catalog" || pathname === "/catalog/") {
    return `/api/v1/catalog${url.search || ""}`;
  }
  if (pathname === "/downloads" || pathname === "/downloads/") {
    return "/api/v1/catalog/manifest";
  }
  const catItemMatch = pathname.match(/^\/(?:catalog|templates)\/([A-Za-z0-9._-]{1,120})$/);
  if (catItemMatch?.[1]) {
    return `/api/v1/catalog/${encodeURIComponent(catItemMatch[1])}`;
  }
  const simMatch = pathname.match(/^\/simulate\/([A-Za-z0-9._-]{1,120})$/);
  if (simMatch?.[1]) {
    return `/api/v1/agent/discover?url=${encodeURIComponent(`${url.origin}${pathname}`)}`;
  }
  return null;
}

function prefersExplicitJsonOverHtml(request: Request): boolean {
  if (request.method.toUpperCase() !== "GET") return false;
  if ((request.headers.get("sec-fetch-dest") ?? "").toLowerCase() === "document") return false;
  const accept = (request.headers.get("accept") ?? "").toLowerCase();
  return accept.includes("application/json") && !accept.includes("text/html") && !accept.includes("*/*");
}

const SPA_HTML_LANGS = new Set(["zh-CN", "en", "ja", "es"]);

/**
 * Cookie that mirrors the language saved by the web app in localStorage
 * ("a2aform.locale"), so the server can see the saved preference. It is only a
 * display preference and is never used for identity or authorization.
 */
export const LOCALE_COOKIE = "a2aform_locale";

export interface SpaHtmlLangChoice {
  lang: string;
  /** Request headers the served <html lang> depends on (for Vary). */
  vary: string[];
}

function localeCookie(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== LOCALE_COOKIE) continue;
    const raw = part.slice(eq + 1).trim().replace(/^"|"$/g, "");
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

/**
 * Server-rendered SPA shell language, with the same precedence the web app uses
 * when it loads:
 * 1. a ?lang= in the URL: a supported value is used as-is; any other value
 *    (unsupported, empty) keeps the shell default zh-CN, as before;
 * 2. without ?lang=, the saved preference if the browser sent it as the
 *    a2aform_locale cookie (localStorage itself is not visible to the server);
 * 3. otherwise the Accept-Language header (negotiated like the app does with
 *    navigator.languages);
 * 4. otherwise zh-CN.
 */
export function chooseSpaHtmlLang(url: URL, headers: Headers): SpaHtmlLangChoice {
  const query = url.searchParams.get("lang");
  if (query !== null) {
    return { lang: SPA_HTML_LANGS.has(query) ? query : "zh-CN", vary: [] };
  }
  const saved = localeCookie(headers.get("cookie"));
  if (saved && SPA_HTML_LANGS.has(saved)) {
    return { lang: saved, vary: ["Cookie"] };
  }
  return {
    lang: negotiateLocale(headers.get("accept-language")),
    vary: ["Cookie", "Accept-Language"],
  };
}

function addVary(headers: Headers, names: string[]): void {
  if (names.length === 0) return;
  const current = (headers.get("vary") ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  if (current.includes("*")) return;
  const lower = new Set(current.map((v) => v.toLowerCase()));
  for (const n of names) {
    if (!lower.has(n.toLowerCase())) {
      current.push(n);
      lower.add(n.toLowerCase());
    }
  }
  headers.set("vary", current.join(", "));
}

/**
 * Server-rendered SPA shell: put the chosen language on <html lang> so the
 * document language is right before the app loads.
 */
export function applySpaHtmlLang(html: string, lang: string | null): string {
  if (!lang || !SPA_HTML_LANGS.has(lang)) return html;
  return html.replace(/<html\b([^>]*?)\slang=("[^"]*"|'[^']*')/i, (_m, pre: string) => `<html${pre} lang="${lang}"`);
}

function isRecognizedSpaRoute(pathname: string): boolean {
  return SPA_SHELL_PATTERNS.some((re) => re.test(pathname));
}

function notImplementedLane(lane: string, path: string): never {
  throw new AppError(
    "NOT_IMPLEMENTED",
    `Route ${path} is not yet wired (owned by lane ${lane}).`,
  );
}

function isValidHost(request: Request, url: URL): boolean {
  const hostHeader = request.headers.get("host") ?? url.host;
  if (!hostHeader || hostHeader.length > 253) return false;
  return VALID_HOST_PATTERN.test(hostHeader.trim());
}

export function createWorkerHandler(
  deps: WorkerDeps = {},
): ExportedHandler<WorkerEnv> {
  const clock = deps.clock ?? systemClock;
  const idGen = deps.idGen ?? cryptoIdGenerator;

  const handler: ExportedHandler<WorkerEnv> = {
    async fetch(
      request: Request,
      env: WorkerEnv,
      ctx: ExecutionContext,
    ): Promise<Response> {
      const requestId = idGen.nextId("req");
      const locale = negotiateLocale(request.headers.get("accept-language"));

      try {
        const url = new URL(request.url);
        if (!isValidHost(request, url)) {
          throw new AppError("BAD_REQUEST", "Invalid or missing Host header.");
        }

        const { pathname } = url;
        const method = request.method.toUpperCase();

        // 1. Operational health & readiness endpoints
        if (pathname === "/healthz") {
          if (method !== "GET" && method !== "HEAD") {
            throw new AppError("METHOD_NOT_ALLOWED", "Method not allowed.", {
              headers: { allow: "GET, HEAD" },
            });
          }
          const body: HealthzResponse = {
            status: "ok",
            coreSha: env.CORE_SHA ?? "UNSET",
          };
          return jsonResponse(body, { requestId, locale });
        }

        if (pathname === "/readyz") {
          if (method !== "GET" && method !== "HEAD") {
            throw new AppError("METHOD_NOT_ALLOWED", "Method not allowed.", {
              headers: { allow: "GET, HEAD" },
            });
          }
          let dbStatus: "ok" | "missing" | "error" = env.DB ? "ok" : "missing";
          if (env.DB) {
            try {
              await env.DB.prepare("SELECT 1").first();
            } catch {
              dbStatus = "error";
            }
          }
          const filesStatus = env.FILES ? "ok" : "missing";
          const assetsStatus = env.ASSETS ? "ok" : "missing";
          const ready =
            dbStatus === "ok" &&
            filesStatus === "ok" &&
            assetsStatus === "ok";
          const body: ReadyzResponse = {
            status: ready ? "ready" : "not_ready",
            checks: {
              db: dbStatus,
              files: filesStatus,
              assets: assetsStatus,
            },
          };
          return jsonResponse(body, {
            status: ready ? 200 : 503,
            requestId,
            locale,
          });
        }

        const rc: SubRouterContext = {
          request,
          url,
          env,
          ctx,
          requestId,
          locale,
          identity: deps.identity,
          clock,
          idGen,
        };

        // 2a. OAuth Protected Resource Metadata (RFC 9728, G06) ahead of G02 /.well-known/oauth-*
        if (pathname === "/.well-known/oauth-protected-resource") {
          if (deps.agentRoutes) {
            const res = await deps.agentRoutes.handle(rc);
            if (res) return res;
          }
        }

        // 2b. Identity & OAuth routes (G02)
        if (
          pathname.startsWith("/auth/") ||
          pathname.startsWith("/oauth/") ||
          pathname.startsWith("/.well-known/oauth-") ||
          pathname === "/.well-known/openid-configuration" ||
          pathname.startsWith("/api/v1/me/grants") ||
          pathname.startsWith("/api/v1/identity/") ||
          pathname.startsWith("/api/v1/me/organizations") ||
          pathname.startsWith("/api/v1/me/delegations") ||
          pathname.startsWith("/api/v1/confirmations/challenges") ||
          pathname.startsWith("/api/v1/contributions/outbound-")
        ) {
          if (!deps.identityRoutes) {
            notImplementedLane("G02", pathname);
          }
          const res = await deps.identityRoutes.handle(rc);
          if (res) return res;
          throw new AppError("NOT_FOUND", "Identity endpoint not found.");
        }

        // 3. Agent protocol routes: MCP & A2A & Link Discovery (G06)
        if (
          pathname === "/.well-known/agent-card.json" ||
          pathname === "/api/v1/agent/discover" ||
          pathname === "/mcp" ||
          pathname.startsWith("/mcp/") ||
          pathname === "/a2a" ||
          pathname.startsWith("/a2a/")
        ) {
          const isMcp = pathname === "/mcp" || pathname.startsWith("/mcp/");
          const isA2a =
            pathname === "/a2a" ||
            pathname.startsWith("/a2a/") ||
            pathname === "/.well-known/agent-card.json";
          if (isMcp && env.ENABLE_MCP === "false") {
            throw new AppError("FORBIDDEN", "MCP channel is disabled on this instance.");
          }
          if (isA2a && env.ENABLE_A2A === "false") {
            throw new AppError("FORBIDDEN", "A2A channel is disabled on this instance.");
          }
          if (!deps.agentRoutes) {
            notImplementedLane("G06", pathname);
          }
          const res = await deps.agentRoutes.handle(rc);
          if (res) return res;
          throw new AppError("NOT_FOUND", "Agent endpoint not found.");
        }

        // 4. Enterprise admin & staff review routes (G05)
        if (
          pathname.startsWith("/api/v1/admin/") ||
          pathname.startsWith("/api/v1/staff/") ||
          /^\/api\/v1\/cases\/[^/]+\/submissions\/[^/]+\/files\/[^/]+$/.test(pathname)
        ) {
          if (!deps.staffRoutes) {
            notImplementedLane("G05", pathname);
          }
          const res = await deps.staffRoutes.handle(rc);
          if (res) return res;
          throw new AppError("NOT_FOUND", "Staff/admin endpoint not found.");
        }

        // 5. Core forms, cases & confirmations API routes (G03)
        if (
          pathname.startsWith("/api/v1/forms/") ||
          pathname.startsWith("/api/v1/cases/") ||
          pathname.startsWith("/api/v1/confirmations/") ||
          pathname.startsWith("/api/v1/reviewer/") ||
          (pathname.startsWith("/confirm/") &&
            ((request.headers.get("accept") ?? "").includes("application/json") || !env.ASSETS))
        ) {
          if (!deps.casesRoutes) {
            notImplementedLane("G03", pathname);
          }
          const res = await deps.casesRoutes.handle(rc);
          if (res) return res;
          throw new AppError("NOT_FOUND", "Case API endpoint not found.");
        }

        // 5b. Public catalog, distribution, contribution & moderation routes (G03 / G05 / G07)
        if (pathname === "/api/v1/distribution" || pathname.startsWith("/api/v1/distribution/")) {
          if (!deps.distributionRoutes) {
            notImplementedLane("G07", pathname);
          }
          const res = await deps.distributionRoutes.handle(rc);
          if (res) return res;
          throw new AppError("NOT_FOUND", "Distribution endpoint not found.");
        }

        if (
          pathname === "/api/v1/catalog" ||
          pathname.startsWith("/api/v1/catalog/") ||
          pathname === "/api/v1/contributions" ||
          pathname.startsWith("/api/v1/contributions/") ||
          pathname === "/api/v1/reviews" ||
          pathname.startsWith("/api/v1/reviews/")
        ) {
          const preferStaffRoute =
            pathname === "/api/v1/contributions/preview" ||
            (pathname === "/api/v1/contributions" && method === "GET") ||
            pathname === "/api/v1/reviews" ||
            (pathname.startsWith("/api/v1/reviews/") && !pathname.endsWith("/decisions"));
          if (preferStaffRoute && deps.staffRoutes) {
            const staffFirst = await deps.staffRoutes.handle(rc);
            if (staffFirst) return staffFirst;
          }
          if (deps.catalogRoutes) {
            const catRes = await deps.catalogRoutes.handle(rc);
            if (catRes) return catRes;
          }
          if (deps.staffRoutes) {
            const staffRes = await deps.staffRoutes.handle(rc);
            if (staffRes) return staffRes;
          }
          if (deps.distributionRoutes) {
            const distRes = await deps.distributionRoutes.handle(rc);
            if (distRes) return distRes;
          }
          notImplementedLane("G03", pathname);
        }

        // 6. Unknown /api/* MUST return structured 404 JSON, never SPA HTML 200
        if (pathname === "/api" || pathname.startsWith("/api/")) {
          throw new AppError("NOT_FOUND", "API endpoint not found.");
        }

        // 6b. Ordinary form link as MCP entry: a Streamable HTTP POST (JSON-RPC with
        // Accept: application/json, text/event-stream) to /f/{slug} is served by the same
        // MCP handler as POST /mcp, on the same verified origin. Browsers never send such
        // a POST, and every other method keeps the existing behaviour (405).
        const formLinkMatch = pathname.match(/^\/f\/([a-z0-9][a-z0-9-]{0,79})$/);
        if (formLinkMatch && method === "POST" && isMcpStreamablePost(request)) {
          if (env.ENABLE_MCP === "false") {
            throw new AppError("FORBIDDEN", "MCP channel is disabled on this instance.");
          }
          if (!deps.agentRoutes) {
            notImplementedLane("G06", pathname);
          }
          const mcpUrl = new URL(url.toString());
          mcpUrl.pathname = "/mcp";
          const mcpRequest = new Request(mcpUrl.toString(), request);
          const res = await deps.agentRoutes.handle({ ...rc, request: mcpRequest, url: mcpUrl });
          if (res) return res;
          throw new AppError("NOT_FOUND", "Agent endpoint not found.");
        }

        // 7. Static assets & recognized SPA shell paths
        if (isStaticAssetPath(pathname) || isRecognizedSpaRoute(pathname)) {
          if (method !== "GET" && method !== "HEAD") {
            throw new AppError("METHOD_NOT_ALLOWED", "Method not allowed.", {
              headers: { allow: "GET, HEAD" },
            });
          }

          const discoveryHref = !isStaticAssetPath(pathname) ? resolveSpaDiscoveryHref(pathname, url) : null;
          if (discoveryHref && prefersExplicitJsonOverHtml(request)) {
            const internalUrl = new URL(discoveryHref, url.origin);
            const subReq = new Request(internalUrl.toString(), {
              method: "GET",
              headers: request.headers,
            });
            const subRes = await handler.fetch!(subReq as unknown as Parameters<NonNullable<ExportedHandler<WorkerEnv>["fetch"]>>[0], env, ctx);
            const jsonHeaders = new Headers(subRes.headers);
            jsonHeaders.set("link", formLinkHeader(discoveryHref));
            addVary(jsonHeaders, ["Accept"]);
            return new Response(subRes.body, {
              status: subRes.status,
              statusText: subRes.statusText,
              headers: jsonHeaders,
            });
          }

          if (!env.ASSETS) {
            throw new AppError(
              "SERVICE_UNAVAILABLE",
              "Static assets binding (ASSETS) is unavailable.",
            );
          }

          const assetReq = isStaticAssetPath(pathname)
            ? request
            : new Request(new URL("/index.html", url.origin), {
                method: "GET",
                headers: request.headers,
              });
          const assetRes = await env.ASSETS.fetch(assetReq as unknown as Request);
          const headers = new Headers(assetRes.headers);
          const isShell = !isStaticAssetPath(pathname);
          const spaChoice = isShell ? chooseSpaHtmlLang(url, request.headers) : null;
          const spaLang = spaChoice?.lang ?? null;
          const rewriteLang =
            spaLang !== null &&
            spaLang !== "zh-CN" &&
            (headers.get("content-type") ?? "").includes("text/html") &&
            assetRes.ok;
          headers.set("x-request-id", requestId);
          headers.set("x-content-type-options", "nosniff");
          headers.set("content-language", locale);

          if (isStaticAssetPath(pathname)) {
            if (!headers.has("cache-control")) {
              headers.set("cache-control", "public, max-age=31536000, immutable");
            }
          } else {
            headers.set("cache-control", "no-store");
            if ((headers.get("content-type") ?? "").includes("text/html") && spaChoice) {
              addVary(headers, spaChoice.vary);
            }
            if (discoveryHref) {
              headers.set("link", formLinkHeader(discoveryHref));
              const ct = headers.get("content-type") ?? "";
              if (ct.includes("text/html") && method === "GET") {
                const html = applySpaHtmlLang(await assetRes.text(), spaLang);
                const linkTag = formLinkTags(discoveryHref);
                let injected = html.includes("</head>")
                  ? html.replace("</head>", `  ${linkTag}\n  </head>`)
                  : `${linkTag}\n${html}`;
                if (formLinkMatch?.[1] && assetRes.ok && spaLang && isSupportedLocale(spaLang) && html.includes('<div id="root"></div>')) {
                  const summary = await publicFormHtml({ ...rc, locale: spaLang }, formLinkMatch[1], deps.casesRoutes);
                  headers.set("content-language", spaLang);
                  if (summary) injected = injected.replace('<div id="root"></div>', () => `<div id="root">${summary}</div>`);
                }
                headers.delete("content-length");
                headers.delete("etag");
                return new Response(injected, {
                  status: assetRes.status,
                  statusText: assetRes.statusText,
                  headers,
                });
              }
            }
          }

          if (rewriteLang && method === "GET") {
            headers.delete("content-length");
            headers.delete("etag");
            return new Response(applySpaHtmlLang(await assetRes.text(), spaLang), {
              status: assetRes.status,
              statusText: assetRes.statusText,
              headers,
            });
          }

          return new Response(assetRes.body, {
            status: assetRes.status,
            statusText: assetRes.statusText,
            headers,
          });
        }

        throw new AppError("NOT_FOUND", "Resource not found.");
      } catch (err) {
        if (!(err instanceof AppError)) console.error("[worker:unhandled]", requestId, err);
        return errorResponse(err, requestId, locale);
      }
    },

    async queue(
      batch: MessageBatch<unknown>,
      env: WorkerEnv,
      ctx: ExecutionContext,
    ): Promise<void> {
      if (!deps.jobs) {
        throw new Error(
          "[NOT_IMPLEMENTED] Queue consumer is not yet wired (owned by lane G07).",
        );
      }
      await deps.jobs.consume(batch, env, ctx);
    },

    async scheduled(
      controller: ScheduledController,
      env: WorkerEnv,
      ctx: ExecutionContext,
    ): Promise<void> {
      if (!deps.jobs) {
        console.warn(
          JSON.stringify({
            level: "warn",
            event: "scheduled.unwired",
            cron: controller.cron,
            owner: "G07",
          }),
        );
        return;
      }
      await deps.jobs.sweep(controller, env, ctx);
    },
  };
  return handler;
}
