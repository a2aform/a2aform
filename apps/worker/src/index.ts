import type { WorkerEnv } from "@a2aform/contracts";
import { createIntegratedWorkerHandler } from "./wiring.ts";
import { handleRound4Routes } from "./round4.ts";
import { logRequestRedacted } from "./log-redaction.ts";
import { enforceAnonymousScope } from "./anonymous-scope.ts";
import { isLoopbackHostname } from "./round4.ts";

/**
 * Production Cloudflare Worker entry point.
 * Wires G01 (domain precheck), G02 (identity/OAuth), G03 (D1 cases API),
 * G05 (staff/admin routes), G06 (MCP & A2A agent protocols), and G07 (jobs/queues/cron).
 */
const handler = createIntegratedWorkerHandler();

export default {
  async fetch(request, env, ctx) {
    const started = performance.now();
    const url = new URL(request.url);
    // Redirect plain HTTP to HTTPS for public hosts; local loopback development stays on HTTP.
    // Local dev (wrangler dev) is plain HTTP by design, including simulated custom Host values used by tests.
    if (url.protocol === "http:" && env.APP_ENV !== "local" && !isLoopbackHostname(url.hostname)) {
      const redirect = new Response(null, { status: 308, headers: { Location: "https://" + url.host + url.pathname + url.search, "Cache-Control": "no-store" } });
      logRequestRedacted(request.method.toUpperCase(), request.url, 308, null, started);
      return redirect;
    }
    let response: Response;
    const denied = await enforceAnonymousScope(request, { DB: env.DB as unknown as D1Database | undefined });
    if (denied) {
      logRequestRedacted(request.method.toUpperCase(), request.url, denied.status, null, started);
      return denied;
    }
    const extra = await handleRound4Routes(request, env);
    if (extra) response = extra;
    else response = await handler.fetch!(request, env, ctx);
    // AF-052: emit a redacted application request log (route template only).
    logRequestRedacted(request.method.toUpperCase(), request.url, response.status, response.headers.get("x-request-id"), started);
    return response;
  },
  async queue(batch, env, ctx) {
    await handler.queue!(batch, env, ctx);
  },
  async scheduled(controller, env, ctx) {
    await handler.scheduled!(controller, env, ctx);
  },
} satisfies ExportedHandler<WorkerEnv>;
