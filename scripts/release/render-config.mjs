#!/usr/bin/env node
/**
 * Renders an environment Wrangler config from deploy/wrangler.example.jsonc (AF-048).
 *
 *   node scripts/release/render-config.mjs <staging|production> --resources <file.json> --core-sha <sha> --out <file.jsonc>
 *
 * The resources file holds resource identifiers only (no secret values):
 *   { "workerName", "d1DatabaseName", "d1DatabaseId", "r2BucketName", "queueName",
 *     "appOrigin", "oidcIssuer", "oidcClientId", "workersDev"?, "routes"? }
 * Secrets are never written into the config; the output lists the secret *scope*
 * (the names that must be mounted for this environment) under "x_secret_scope".
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, "../..");
export const SECRET_NAMES = ["SESSION_SECRET", "OIDC_CLIENT_SECRET"];

export function stripJsonc(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

export function renderConfig(environment, resources, coreSha, templateText) {
  if (!["staging", "production"].includes(environment)) throw new Error("environment must be staging or production");
  const cfg = JSON.parse(stripJsonc(templateText ?? readFileSync(path.join(REPO_ROOT, "deploy/wrangler.example.jsonc"), "utf8")));
  const required = ["workerName", "d1DatabaseName", "d1DatabaseId", "r2BucketName", "queueName", "appOrigin", "oidcIssuer", "oidcClientId"];
  for (const k of required) if (typeof resources[k] !== "string" || !resources[k]) throw new Error(`resources.${k} is required`);
  cfg.name = resources.workerName;
  cfg.workers_dev = resources.workersDev ?? (environment === "staging");
  cfg.preview_urls = false;
  if (resources.routes) cfg.routes = resources.routes;
  else delete cfg.routes;
  cfg.vars = {
    ...cfg.vars,
    APP_ENV: environment,
    APP_ORIGIN: resources.appOrigin,
    CORE_SHA: coreSha ?? "UNSET",
    OIDC_ISSUER: resources.oidcIssuer,
    OIDC_CLIENT_ID: resources.oidcClientId,
  };
  cfg.d1_databases = cfg.d1_databases.map((d) =>
    d.binding === "DB" ? { ...d, database_name: resources.d1DatabaseName, database_id: resources.d1DatabaseId } : d,
  );
  cfg.r2_buckets = cfg.r2_buckets.map((b) => (b.binding === "FILES" ? { ...b, bucket_name: resources.r2BucketName } : b));
  cfg.queues = {
    producers: cfg.queues.producers.map((p) => (p.binding === "NOTIFY_QUEUE" ? { ...p, queue: resources.queueName } : p)),
    consumers: cfg.queues.consumers.map((c) => ({ ...c, queue: resources.queueName, dead_letter_queue: `${resources.queueName}-dlq` })),
  };
  cfg.x_secret_scope = {
    environment,
    secretNames: SECRET_NAMES,
    mountedFrom: `${environment}/runtime-secrets`,
  };
  return cfg;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const environment = args.shift();
  const opt = (n) => {
    const i = args.indexOf(n);
    return i >= 0 ? args[i + 1] : undefined;
  };
  try {
    const resources = JSON.parse(readFileSync(opt("--resources"), "utf8"));
    const cfg = renderConfig(environment, resources, opt("--core-sha"));
    const out = opt("--out");
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(cfg, null, 2) + "\n");
    console.log(`rendered ${environment} config -> ${out}`);
  } catch (err) {
    console.error(`render failed: ${err.message}`);
    process.exitCode = 1;
  }
}
