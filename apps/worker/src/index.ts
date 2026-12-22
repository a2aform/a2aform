import { createWorkerHandler } from "./router.ts";

/**
 * Production Cloudflare Worker entry point.
 * Lanes G02 (identity), G03 (cases), G05 (staff), G06 (agents), and G07 (jobs)
 * plug into createWorkerHandler(deps) as they merge into main.
 */
const handler = createWorkerHandler({});

export default handler;
