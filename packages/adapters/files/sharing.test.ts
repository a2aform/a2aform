import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describeAttachments, sharingTuple, type Surface, type Channel } from "./sharing.ts";

test("AF-055: sharing scope, purpose and recipient identical across surfaces and four languages of the locked version; webOnly hidden from agents", () => {
  for (const lang of ["zh-CN", "en", "ja", "es"]) {
    const m = JSON.parse(readFileSync(new URL(`../../../fixtures/manifest.${lang}.json`, import.meta.url), "utf8"));
    const form = { formVersion: m.formVersion, recipient: m.recipient, purpose: m.purpose, fields: [...m.fields, { key: "identityCheck", type: "attachment", webOnly: true }] };
    const atts = [
      { key: "leasePages", attachmentId: "at_11", fileName: "lease-ZL-2846.pdf" },
      { key: "signedProof", attachmentId: "at_12", fileName: "proof-ZL-2846.pdf" },
      { key: "identityCheck", attachmentId: "at_99", fileName: "id.pdf" },
    ];
    const surfaces: [Surface, Channel][] = [["GRANT_CARD", "WEB"], ["UPLOAD_PROMPT", "WEB"], ["PRECHECK_LIST", "WEB"], ["CONFIRMATION_PREVIEW", "WEB"], ["REVIEW_SNAPSHOT", "REVIEW"], ["AGENT_RESPONSE", "MCP"], ["AGENT_RESPONSE", "A2A"]];
    const tuples = new Set<string>();
    for (const [s, c] of surfaces) {
      const d = describeAttachments(form, atts, s, c);
      for (const x of d) tuples.add(sharingTuple(x));
      const agent = s === "AGENT_RESPONSE" || c === "MCP" || c === "A2A";
      assert.equal(d.some((x) => x.key === "identityCheck"), !agent, `${lang} ${s}`);
      if (!agent) assert.equal(d.find((x) => x.key === "identityCheck")?.agentUploadAllowed, false);
      assert.ok(d.every((x) => x.recipient === m.recipient && x.purpose === m.purpose && x.formVersion === 3));
      assert.ok(d.every((x) => !("objectKey" in x)));
    }
    assert.equal(tuples.size, 1, lang);
  }
});
