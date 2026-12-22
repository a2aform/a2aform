#!/usr/bin/env node
/**
 * Release guard (AF-048). Refuses a release when:
 *   - the core SHA is not pinned to a full 40-character commit id (missing, UNSET, branch, tag, short SHA)
 *   - the pinned SHA does not exist as a commit, or differs from the checked-out HEAD when --require-head is set
 *   - the release record, the rendered config CORE_SHA and (optionally) the artifact SHA disagree (version mismatch)
 *   - the config APP_ENV differs from the release record environment
 *   - production enables workers_dev, preview_urls, or routes to a workers.dev host
 *   - production APP_ORIGIN is not https or is a workers.dev host
 *   - the config still contains template placeholders (REPLACE_BEFORE_DEPLOY, example ids)
 *
 *   node scripts/release/check-release.mjs --env <staging|production> --record <release.json> --config <wrangler.jsonc> [--artifact-sha <sha>] [--require-head]
 *
 * Exit 0 = allowed, exit 2 = refused. No network access, no writes.
 */
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripJsonc, REPO_ROOT } from "./render-config.mjs";

const FULL_SHA = /^[0-9a-f]{40}$/;

export function checkRelease({ environment, record, config, artifactSha, headSha, commitExists }) {
  const refusals = [];
  const refuse = (code, detail) => refusals.push({ code, detail });

  if (!["staging", "production"].includes(environment)) refuse("UNKNOWN_ENVIRONMENT", String(environment));
  if (record?.environment !== environment) refuse("RELEASE_RECORD_ENVIRONMENT_MISMATCH", `record=${record?.environment} requested=${environment}`);

  const pinned = record?.coreSha;
  if (typeof pinned !== "string" || pinned === "" || pinned === "UNSET" || pinned === null) {
    refuse("CORE_SHA_NOT_PINNED", `release record coreSha=${JSON.stringify(pinned ?? null)}`);
  } else if (!FULL_SHA.test(pinned)) {
    refuse("CORE_SHA_NOT_PINNED", `release record coreSha "${pinned}" is not a full 40-character commit id`);
  } else if (commitExists && !commitExists(pinned)) {
    refuse("CORE_SHA_UNKNOWN_COMMIT", `${pinned} is not a commit in this repository`);
  }

  const cfgSha = config?.vars?.CORE_SHA;
  if (typeof cfgSha !== "string" || !FULL_SHA.test(cfgSha)) refuse("CONFIG_CORE_SHA_NOT_PINNED", `config CORE_SHA=${JSON.stringify(cfgSha ?? null)}`);
  else if (typeof pinned === "string" && FULL_SHA.test(pinned) && cfgSha !== pinned) refuse("VERSION_MISMATCH", `config CORE_SHA ${cfgSha} != release record ${pinned}`);

  if (artifactSha !== undefined) {
    if (!FULL_SHA.test(artifactSha)) refuse("ARTIFACT_SHA_NOT_PINNED", `artifact sha=${artifactSha}`);
    else if (artifactSha !== pinned) refuse("VERSION_MISMATCH", `artifact ${artifactSha} != release record ${pinned}`);
  }
  if (headSha !== undefined && headSha !== pinned) refuse("VERSION_MISMATCH", `checked-out HEAD ${headSha} != release record ${pinned}`);

  if (config?.vars?.APP_ENV !== environment) refuse("CONFIG_ENVIRONMENT_MISMATCH", `config APP_ENV=${config?.vars?.APP_ENV}`);

  if (environment === "production") {
    if (config?.workers_dev !== false) refuse("PRODUCTION_WORKERS_DEV_ROUTE", `workers_dev=${JSON.stringify(config?.workers_dev ?? null)}`);
    if (config?.preview_urls === true) refuse("PRODUCTION_PREVIEW_URLS", "preview_urls=true");
    for (const r of config?.routes ?? []) {
      const pattern = typeof r === "string" ? r : r?.pattern ?? "";
      if (/workers\.dev/i.test(pattern)) refuse("PRODUCTION_WORKERS_DEV_ROUTE", `route ${pattern}`);
    }
    const origin = config?.vars?.APP_ORIGIN ?? "";
    if (!origin.startsWith("https://") || /workers\.dev/i.test(origin)) refuse("PRODUCTION_ORIGIN_INVALID", `APP_ORIGIN=${origin}`);
    if (!(config?.routes ?? []).length) refuse("PRODUCTION_CUSTOM_DOMAIN_MISSING", "production needs a custom domain route");
  }

  const text = JSON.stringify(config ?? {});
  if (/REPLACE_BEFORE_DEPLOY/.test(text)) refuse("PLACEHOLDER_PRESENT", "REPLACE_BEFORE_DEPLOY");
  if (/00000000-0000-0000-0000-000000000001/.test(text)) refuse("PLACEHOLDER_PRESENT", "example D1 database id");

  return { allowed: refusals.length === 0, refusals };
}

export function gitCommitExists(sha, cwd = REPO_ROOT) {
  try {
    execFileSync("git", ["cat-file", "-e", `${sha}^{commit}`], { cwd, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function gitHead(cwd = REPO_ROOT) {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (n) => {
    const i = args.indexOf(n);
    return i >= 0 ? args[i + 1] : undefined;
  };
  try {
    const environment = opt("--env");
    const record = JSON.parse(readFileSync(opt("--record"), "utf8"));
    const config = JSON.parse(stripJsonc(readFileSync(opt("--config"), "utf8")));
    const result = checkRelease({
      environment,
      record,
      config,
      artifactSha: opt("--artifact-sha"),
      headSha: args.includes("--require-head") ? gitHead() : undefined,
      commitExists: gitCommitExists,
    });
    console.log(JSON.stringify({ environment, ...result }, null, 2));
    process.exitCode = result.allowed ? 0 : 2;
  } catch (err) {
    console.error(`release guard error: ${err.message}`);
    process.exitCode = 1;
  }
}
