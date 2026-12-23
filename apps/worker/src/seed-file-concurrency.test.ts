// Regression: the local seed SQL is shared by test files that node --test runs in parallel.
// Regenerating it (scripts/local/seed-local.mjs --sql-only) must never expose a truncated or
// partially written file to a concurrent reader, which previously made
// upload-without-storage.test.ts fail in setup with "FOREIGN KEY constraint failed".
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { setImmediate as yieldToLoop } from "node:timers/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { SqliteD1Database, applyMigrations } from "../../../packages/adapters/d1/src/sqlite-d1.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const SEED = resolve(ROOT, "scripts/local/seed-local.sql");

describe("local seed file under concurrent regeneration", () => {
  it("readers never observe a truncated or partial seed while it is regenerated", async () => {
    const committed = readFileSync(SEED, "utf8");
    assert.ok(committed.includes("'u_linxia'"), "committed seed contains principals");
    const loops = 150;
    const writer = spawn(
      process.execPath,
      [
        "-e",
        `const { execFileSync } = require("node:child_process");
         for (let i = 0; i < ${loops}; i++) execFileSync(process.execPath, ["scripts/local/seed-local.mjs", "--sql-only"], { stdio: "ignore" });`,
      ],
      { cwd: ROOT, stdio: "ignore" },
    );
    const exited = new Promise<void>((res) => writer.on("exit", () => res()));
    const deadline = Date.now() + 30_000;
    let reads = 0;
    const problems: string[] = [];
    try {
      while (writer.exitCode === null && writer.signalCode === null && Date.now() < deadline) {
        const sql = readFileSync(SEED, "utf8");
        reads++;
        // Yield so the child process exit event can be delivered.
        if (reads % 20 === 0) await yieldToLoop();
        if (sql !== committed) {
          problems.push(`read ${reads}: length ${sql.length}, expected ${committed.length}`);
          if (problems.length > 3) break;
          continue;
        }
        const db = new SqliteD1Database(":memory:");
        applyMigrations(db, resolve(ROOT, "migrations/d1"));
        try {
          db.raw.exec(sql);
          const now = Date.now();
          db.raw
            .prepare(
              "INSERT INTO sessions (tenant_id, session_id, principal_id, csrf_token_hash, auth_level, kind, created_at, expires_at) VALUES ('t_qingyu', ?1, 'u_linxia', 'x', 'standard', 'USER', ?2, ?3)",
            )
            .run("sess_seed_race_" + reads, now - 1000, now + 3600_000);
        } catch (err) {
          problems.push(`read ${reads}: ${(err as Error).message}`);
          if (problems.length > 3) break;
        }
      }
    } finally {
      writer.kill();
      await exited;
    }
    assert.ok(reads > 0, "reader loop ran");
    assert.deepEqual(problems, []);
    assert.equal(readFileSync(SEED, "utf8"), committed, "seed file unchanged after regeneration");
    const leftovers = readdirSync(resolve(ROOT, "scripts/local")).filter((f) => f.startsWith("seed-local.sql.") && f.endsWith(".tmp"));
    assert.deepEqual(leftovers, [], "no temp seed files left behind");
  });

  it("no lane test regenerates the shared seed file", () => {
    const dir = resolve(ROOT, "apps/worker/src");
    const offenders = readdirSync(dir)
      .filter((f) => f.endsWith(".test.ts") && f !== "seed-file-concurrency.test.ts")
      .filter((f) => /seed-local\.mjs/.test(readFileSync(resolve(dir, f), "utf8")));
    assert.deepEqual(offenders, []);
  });
});
