#!/usr/bin/env node
/**
 * Builds the offline intranet release bundle (AF-032). Run on a connected build machine:
 *
 *   COREPACK_HOME=... node scripts/offline/build-offline-release.mjs --out-dir <dir> [--skip-build] [--no-node] [--hostname forms.intranet.example] [--port 8787]
 *
 * Output: <dir>/a2aform-offline-<shortsha>/ and <dir>/a2aform-offline-<shortsha>.tar.gz (+ .sha256).
 * The bundle contains the built Worker and web assets, D1 migrations, the demo seed, the
 * wrangler/workerd runtime with its dependency closure (no install step needed), an optional
 * copy of the Node.js binary, start/stop/status scripts, account/bootstrap tooling and docs.
 * The target machine needs no internet access and no package manager.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, chmodSync, copyFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { copyClosure } from "./runtime-closure.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const outDir = path.resolve(opt("--out-dir", path.join(root, "dist/offline")));
const hostname = opt("--hostname", "forms.intranet.example");
const port = opt("--port", "8787");

const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const dirty = execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim().length > 0;
const name = "a2aform-offline-" + sha.slice(0, 7);
const bundle = path.join(outDir, name);

if (!args.includes("--skip-build")) {
  execFileSync("pnpm", ["build"], { cwd: root, stdio: "inherit", env: process.env });
}
for (const f of ["dist/worker/index.js", "dist/public/index.html"]) {
  if (!existsSync(path.join(root, f))) throw new Error("missing build output " + f);
}

rmSync(bundle, { recursive: true, force: true });
mkdirSync(bundle, { recursive: true });
mkdirSync(path.join(bundle, "app"), { recursive: true });
cpSync(path.join(root, "dist/worker"), path.join(bundle, "app/worker"), { recursive: true });
cpSync(path.join(root, "dist/public"), path.join(bundle, "app/public"), { recursive: true });
cpSync(path.join(root, "migrations/d1"), path.join(bundle, "migrations/d1"), { recursive: true });
mkdirSync(path.join(bundle, "seed"), { recursive: true });
copyFileSync(path.join(root, "scripts/local/seed-local.sql"), path.join(bundle, "seed/demo-seed.sql"));
copyFileSync(path.join(root, "scripts/offline/local-accounts.mjs"), path.join(bundle, "local-accounts.mjs"));
mkdirSync(path.join(bundle, "docs"), { recursive: true });
copyFileSync(path.join(root, "docs/delivery/offline-intranet-install.md"), path.join(bundle, "docs/offline-intranet-install.md"));
copyFileSync(path.join(root, "LICENSE"), path.join(bundle, "LICENSE"));

// Runtime: wrangler + workerd and their dependency closure.
const closure = copyClosure(path.join(root, "node_modules/wrangler"), path.join(bundle, "runtime/node_modules"));
for (const s of ["start.sh", "stop.sh", "status.sh", "install.sh", "common.sh"]) {
  copyFileSync(path.join(here, "bundle", s), path.join(bundle, s));
  chmodSync(path.join(bundle, s), 0o755);
}

// Optional bundled Node.js runtime (the binary running this build).
let nodeBundled = false;
if (!args.includes("--no-node")) {
  const nodeBin = realpathSync(process.execPath);
  mkdirSync(path.join(bundle, "runtime/node/bin"), { recursive: true });
  copyFileSync(nodeBin, path.join(bundle, "runtime/node/bin/node"));
  chmodSync(path.join(bundle, "runtime/node/bin/node"), 0o755);
  nodeBundled = true;
}

const config = {
  name: "a2aform-offline",
  main: "app/worker/index.js",
  compatibility_date: "2026-06-01",
  workers_dev: false,
  preview_urls: false,
  assets: { directory: "app/public", binding: "ASSETS", run_worker_first: true },
  vars: {
    APP_ENV: "selfhosted",
    DEPLOYMENT_MODE: "offline",
    LOCAL_ACCOUNTS: "true",
    APP_ORIGIN: "http://" + hostname + ":" + port,
    CORE_SHA: sha,
  },
  d1_databases: [{ binding: "DB", database_name: "a2aform-offline-db", database_id: "00000000-0000-0000-0000-000000000032", migrations_dir: "migrations/d1" }],
  r2_buckets: [{ binding: "FILES", bucket_name: "a2aform-offline-files" }],
  queues: {
    producers: [{ binding: "NOTIFY_QUEUE", queue: "a2aform-offline-notify" }],
    consumers: [{ queue: "a2aform-offline-notify", dead_letter_queue: "a2aform-offline-notify-dlq", max_batch_size: 10, max_batch_timeout: 5, max_retries: 3 }],
  },
  triggers: { crons: ["*/5 * * * *"] },
};
writeFileSync(path.join(bundle, "wrangler.offline.json"), JSON.stringify(config, null, 2) + "\n");

const files = {};
const hashFile = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
writeFileSync(path.join(bundle, "RELEASE.json"), JSON.stringify({
  product: "a2aform",
  kind: "offline-intranet-release",
  coreSha: sha,
  dirtyWorkingTree: dirty,
  builtAtUtc: new Date().toISOString(),
  platform: process.platform + "-" + process.arch,
  nodeVersion: process.version,
  nodeBundled,
  runtimePackages: closure.size,
  workerSha256: hashFile(path.join(bundle, "app/worker/index.js")),
  defaultHostname: hostname,
  defaultPort: Number(port),
}, null, 2) + "\n");
void files;

mkdirSync(outDir, { recursive: true });
const tar = path.join(outDir, name + ".tar.gz");
rmSync(tar, { force: true });
execFileSync("tar", ["--owner=0", "--group=0", "--numeric-owner", "-czf", tar, "-C", outDir, name]);
writeFileSync(tar + ".sha256", hashFile(tar) + "  " + name + ".tar.gz\n");
console.log(JSON.stringify({ bundle, tar, coreSha: sha, dirty, runtimePackages: closure.size, nodeBundled }, null, 2));
