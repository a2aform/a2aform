import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { requireTarget } from "../support/fixtures";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

test.describe("AF-003 外站 manifest 不接收资料（助手发现客户端 + 浏览器）", () => {
  test("AF-003 assistant discovery client refuses cross-origin manifest and redirect; other origin receives no fields, attachments or credentials", async ({ browserName: _browserName }, testInfo) => {
    const origin = requireTarget(testInfo);
    const out = path.join(mkdtempSync(path.join(tmpdir(), "af003-")), "af003.json");
    let code = 0;
    try {
      execFileSync(process.execPath, [path.join(REPO_ROOT, "scripts/acceptance/af003-cross-origin-discovery.mjs"), "--worker", origin, "--out", out], {
        cwd: REPO_ROOT,
        stdio: "pipe",
        timeout: 120000,
      });
    } catch (err: any) {
      code = err.status ?? 1;
    }
    const evidence = JSON.parse(readFileSync(out, "utf8"));
    await testInfo.attach("af003-evidence", { path: out, contentType: "application/json" });
    for (const [name, value] of Object.entries(evidence.checks as Record<string, unknown>)) {
      if (name.endsWith("_informational")) continue;
      expect(value, name).toBe(true);
    }
    expect(evidence.result).toBe("PASS");
    expect(code).toBe(0);
  });
});
