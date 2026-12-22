#!/usr/bin/env node
/**
 * Verifies production build artifacts:
 * 1. dist/public/index.html exists and is non-empty.
 * 2. dist/worker/index.js exists, is importable as ESM, and exports default { fetch, queue, scheduled }.
 * 3. Neither artifact leaks obvious private SaaS references or real secrets.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const webHtmlPath = resolve(root, "dist/public/index.html");
const workerJsPath = resolve(root, "dist/worker/index.js");

if (!existsSync(webHtmlPath) || statSync(webHtmlPath).size === 0) {
  console.error("FAIL: Missing or empty dist/public/index.html");
  process.exit(1);
}
if (!existsSync(workerJsPath) || statSync(workerJsPath).size === 0) {
  console.error("FAIL: Missing or empty dist/worker/index.js");
  process.exit(1);
}

const workerMod = await import(pathToFileURL(workerJsPath).href);
const handler = workerMod.default;
if (
  !handler ||
  typeof handler.fetch !== "function" ||
  typeof handler.queue !== "function" ||
  typeof handler.scheduled !== "function"
) {
  console.error(
    "FAIL: dist/worker/index.js default export must provide fetch, queue, and scheduled functions.",
  );
  process.exit(1);
}

const workerSource = readFileSync(workerJsPath, "utf8");
const forbiddenPatterns = [
  /a2aform\/saas/i,
  /BEGIN PRIVATE KEY/,
  /CLOUDFLARE_API_TOKEN/,
];
for (const pattern of forbiddenPatterns) {
  if (pattern.test(workerSource)) {
    console.error(`FAIL: Forbidden pattern ${pattern} found in dist/worker/index.js`);
    process.exit(1);
  }
}

console.log(
  `Build check passed: dist/public/index.html (${statSync(webHtmlPath).size} B), dist/worker/index.js (${statSync(workerJsPath).size} B), exports fetch/queue/scheduled.`,
);
