#!/usr/bin/env node
/**
 * Full verification entrypoint for `pnpm verify`.
 * Runs lint, typecheck, unit tests, production build check, and Python spec baseline.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = process.cwd();

function execStep(label, cmd, args) {
  console.log(`\n=== [verify] ${label} ===`);
  const res = spawnSync(cmd, args, { cwd: root, stdio: "inherit" });
  if (res.status !== 0) {
    console.error(`FAIL: ${label} exited with code ${res.status ?? 1}`);
    process.exit(res.status ?? 1);
  }
}

function findPython() {
  const candidates = [
    process.env.PYTHON,
    resolve(root, ".venv/bin/python"),
    resolve(root, "../../a2aform/.venv/bin/python"),
    "python3",
    "python",
  ].filter(Boolean);
  for (const bin of candidates) {
    if (bin.includes("/") && !existsSync(bin)) continue;
    const probe = spawnSync(bin, ["-c", "import jsonschema, yaml"], {
      stdio: "ignore",
    });
    if (probe.status === 0) return bin;
  }
  return "python3";
}

execStep("pnpm lint", "pnpm", ["lint"]);
execStep("pnpm typecheck", "pnpm", ["typecheck"]);
execStep("pnpm test", "pnpm", ["test"]);
execStep("pnpm build", "pnpm", ["build"]);
execStep("python -B tools/verify.py", findPython(), ["-B", "tools/verify.py"]);
console.log("\nAll pnpm verify checks passed.");
