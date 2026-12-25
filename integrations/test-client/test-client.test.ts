import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runFullProtocolDemo } from "./run-protocol-demo.ts";

describe("G06 Standalone Local Protocol Test Client (11-Stage End-to-End)", () => {
  it("runs all 11 protocol stages cleanly with zero external cloud dependencies", async () => {
    const report = await runFullProtocolDemo();
    assert.equal(report.mode, "local-mock-http");
    assert.equal(report.executionMode, "deterministic-simulator");
    assert.equal(report.allPassed, true);
    assert.equal(report.stages.length, 11);
    for (const s of report.stages) {
      assert.equal(s.passed, true, `Stage ${s.stage} (${s.name}) failed`);
    }
  });
});
