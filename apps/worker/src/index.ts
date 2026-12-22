import { createIntegratedWorkerHandler } from "./wiring.ts";

/**
 * Production Cloudflare Worker entry point.
 * Wires G01 (domain precheck), G02 (identity/OAuth), G03 (D1 cases API),
 * G05 (staff/admin routes), G06 (MCP & A2A agent protocols), and G07 (jobs/queues/cron).
 */
const handler = createIntegratedWorkerHandler();

export default handler;
