import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { CaseFlow, WARNING_CODES, type Actor, type ActorChannel } from "../index.ts";

interface TraceStep {
  step: number;
  phase: string;
  actor: ActorChannel;
  request: {
    method: string;
    path: string;
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
  };
  response: {
    status: number;
    body: unknown;
  };
}

interface CaseTrace {
  caseId: string;
  formVersion: number;
  steps: TraceStep[];
}

const TRACE_PATH = resolve(import.meta.dirname, "../../../../fixtures/case-trace.json");

const ACTORS: Record<string, Actor> = {
  agent: { subject: "lin", channel: "agent" },
  web: { subject: "lin", channel: "web" },
  reviewer: { subject: "hr", channel: "reviewer" },
};

const FILES: Record<string, string> = {
  "lease-ZL-2846.pdf": "at_11",
  "proof-ZL-1730.pdf": "at_old",
  "proof-ZL-2846.pdf": "at_12",
  "proof-ZL-2846-clear.pdf": "at_13",
};

describe("23-step Reference Replay (fixtures/case-trace.json)", () => {
  it("replays all 23 steps with exact parity to reference/replay.py", () => {
    const trace = JSON.parse(readFileSync(TRACE_PATH, "utf-8")) as CaseTrace;
    assert.equal(trace.steps.length, 23);

    const issuedIds = trace.steps
      .filter((s) => s.request.path.endsWith("/confirmations"))
      .map((s) => {
        const body = s.response.body as { confirmationUrl: string };
        return body.confirmationUrl.split("/").at(-1)!;
      });
    let issuedIdx = 0;

    let flow: CaseFlow | null = null;
    const receipts: number[] = [];
    let currentTime = 0;

    for (const step of trace.steps) {
      currentTime = 30 * (step.step - 1);
      const req = step.request;
      const expected = step.response.body as Record<string, unknown>;
      const actor = ACTORS[step.actor]!;
      const { path, method } = req;
      const arg = (req.body ?? {}) as Record<string, unknown>;
      const version = arg.version as number;

      if (method === "GET") {
        if (path.startsWith("/confirm/")) {
          assert.equal(path, `/confirm/${flow!.confirmationId}`);
        }
      } else if (method === "POST" && path.endsWith("/cases")) {
        assert.equal(flow, null);
        assert.equal(arg.formVersion, trace.formVersion);
        flow = new CaseFlow({
          caseId: trace.caseId,
          applicant: actor.subject,
          now: () => currentTime,
          newConfirmationId: () => issuedIds[issuedIdx++]!,
        });
      } else if (method === "PATCH") {
        flow!.edit(actor, version, arg.fields as Record<string, string>);
      } else if (path.endsWith("/attachments")) {
        const key = arg.key as string;
        const file = arg.file as string;
        flow!.edit(actor, version, { [key]: FILES[file]! });
      } else if (path.endsWith("/prechecks")) {
        const errors = flow!.precheck(actor, version);
        const expectedIssues = expected.issues as { key: string; code: string }[];
        const expectedMap: Record<string, string> = {};
        for (const issue of expectedIssues) {
          expectedMap[issue.key] = issue.code;
        }
        assert.deepEqual(errors, expectedMap);
        const allWarnings = Object.values(errors).every((code) => WARNING_CODES.has(code));
        assert.equal(expected.passed, allWarnings);
      } else if (path.endsWith("/confirmations")) {
        flow!.prepare(actor, version);
      } else if (path.endsWith("/approve")) {
        assert.equal(actor.channel, "web");
        assert.equal(arg.approved, true);
        const parts = path.split("/");
        const confirmationId = parts[parts.length - 2]!;
        const receipt = flow!.confirm(
          actor,
          version,
          req.headers!["Idempotency-Key"]!,
          confirmationId,
        );
        receipts.push(receipt.version);
      } else if (path.endsWith("/corrections")) {
        flow!.requestInfo(actor, version, arg.keys as string[]);
      } else if (path.endsWith("/review")) {
        flow!.accept(actor, version);
      } else {
        assert.fail(`Unexpected path: ${path}`);
      }

      if (flow !== null && expected && typeof expected === "object") {
        if ("version" in expected) {
          assert.equal(expected.version, flow.version, `step ${step.step} version`);
        }
        if ("caseId" in expected) {
          assert.equal(expected.caseId, flow.caseId, `step ${step.step} caseId`);
        }
        if ("status" in expected) {
          assert.equal(expected.status, flow.state, `step ${step.step} status`);
        }
        if ("receipts" in expected) {
          const expectedReceipts = (expected.receipts as { version: number }[]).map(
            (r) => r.version,
          );
          assert.deepEqual(expectedReceipts, receipts, `step ${step.step} receipts`);
        }
      }
    }

    assert.ok(flow !== null);
    assert.equal(flow.state, "ACCEPTED");
    assert.equal(flow.version, 12);
    assert.deepEqual(receipts, [7, 11]);
    assert.equal(flow.snapshots.length, 2);
    assert.equal(flow.snapshots[0]!.version, 7);
    assert.equal(flow.snapshots[1]!.version, 11);
    // Unchanged original fields preserved across correction round
    assert.equal(flow.data.renterName, "林夏");
    assert.equal(flow.data.leaseNo, "ZL-2846");
    assert.equal(flow.data.leasePages, "at_11");
    assert.equal(flow.data.signedProof, "at_13");
  });
});
