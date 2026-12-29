// The deterministic MCP driver exercises the protocol. It does not claim to represent an external model.
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual as equal } from "node:util";
import { authorize, check, CheckError, mcp, transport, validateTarget, webClient } from "./clients.mjs";

const fields = {
  renterName: "Synthetic Applicant",
  address: "101 Acceptance Test Road",
  leaseStart: "2026-06-01",
  leaseEnd: "2027-05-31",
  leaseNo: "ZL-2846",
};
const reason = "验收测试，请仅补交清晰的签署证明，其他材料已保留。";
const digest = (value) => createHash("sha256").update(value).digest("hex").slice(0, 16);
const attachment = (c, key) => c.attachments.find((a) => a.key === key)?.attachmentId;

function syntheticPdf(key, number, revision) {
  // Plain ASCII text layer. The server must extract the number and status itself.
  const lines = [
    "SYNTHETIC TEST ONLY " + revision + " " + randomUUID(),
    key === "leasePages" ? "Lease" : "Electronic Signature Completion",
    "Contract No: " + number,
    ...(key === "leasePages" ? ["Renter: " + fields.renterName, "Address: " + fields.address,
      fields.leaseStart + " to " + fields.leaseEnd] : ["Signature status: All parties signed"]),
  ];
  const stream = "BT /F1 10 Tf 40 742 Td 16 TL " + lines.map((s) => "(" + s + ") Tj T*").join(" ") + " ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  let xref = "xref\n0 6\n0000000000 65535 f \n";
  for (const [index, object] of objects.entries()) {
    xref += String(pdf.length).padStart(10, "0") + " 00000 n \n";
    pdf += (index + 1) + " 0 obj\n" + object + "\nendobj\n";
  }
  return Buffer.from(pdf + xref + "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + pdf.length + "\n%%EOF\n").toString("base64");
}

function validateManifest(manifest) {
  const expected = { renterName: "text", address: "text", leaseStart: "date", leaseEnd: "date",
    leaseNo: "text", leasePages: "attachment", signedProof: "attachment" };
  check(manifest.slug === "relocation" && manifest.title?.includes("验收") &&
    Number.isInteger(manifest.formVersion) && manifest.formVersion > 0 && manifest.auth === "organization" &&
    manifest.capabilities?.web === true && manifest.capabilities?.mcp === true &&
    manifest.fields?.length === 7 && manifest.fields.every((f) => !f.webOnly && f.required) &&
    equal(Object.fromEntries(manifest.fields.map((f) => [f.key, f.type])), expected), "synthetic-manifest-required");
}

async function runCase({ link, origin, manifest, call, applicant, reviewer, report, checkpoint }) {
  const form = await call("get_form", { formUrl: link, locale: "zh-CN" });
  validateManifest(form.manifest);
  check(form.formUrl === link && form.manifest.formVersion === manifest.formVersion, "mcp-manifest-version");
  const created = (await call("create_case", { formUrl: link, formVersion: manifest.formVersion })).case;
  const caseId = created.caseId;
  check(typeof caseId === "string" && /^[A-Za-z0-9_-]+$/.test(caseId) && created.status === "DRAFT" && created.receipts.length === 0, "create-draft");
  report("DRAFT", { caseHash: digest(caseId) });
  const read = async () => (await call("get_case", { caseId, locale: "zh-CN" })).case;
  const precheck = async (record) =>
    (await call("precheck_case", { caseId, version: record.version, locale: "zh-CN" })).precheck;
  const upload = async (record, key, number, revision) => {
    const result = await call("upload_attachment", { caseId, key, version: record.version,
      fileName: revision + ".pdf", mediaType: "application/pdf", contentBase64: syntheticPdf(key, number, revision) });
    check(result.case.caseId === caseId && result.case.version > record.version && attachment(result.case, key),
      "attachment-version");
    return result.case;
  };

  const filled = (await call("patch_case", { caseId, version: created.version, fields })).case;
  const lease = await upload(filled, "leasePages", fields.leaseNo, "lease");
  const wrong = await upload(lease, "signedProof", "ZL-1730", "proof-mismatch");
  const issue = await precheck(wrong);
  check(issue.passed === false && issue.issues.some((i) => i.severity === "BLOCKING" &&
    i.code === "LEASE_NO_MISMATCH" && i.key === "signedProof"), "mismatch-must-block");
  report("LEASE_NO_MISMATCH_BLOCKED");
  const corrected = await upload(wrong, "signedProof", fields.leaseNo, "proof");
  const leaseId = attachment(lease, "leasePages");
  const receipts = [];

  async function submit(record, round) {
    check(record.caseId === caseId && equal(record.fields, fields) && attachment(record, "leasePages") === leaseId,
      "preserve-values-and-lease");
    const checked = await precheck(record);
    check(checked.passed && checked.precheckId && checked.version === record.version, "precheck");
    const { confirmation } = await call("request_confirmation", {
      caseId, version: record.version, precheckId: checked.precheckId,
    });
    const target = new URL(confirmation.confirmationUrl);
    const id = /^\/confirm\/([a-zA-Z0-9_-]+)$/.exec(target.pathname)?.[1];
    check(confirmation.caseId === caseId && confirmation.status === "AWAITING_CONFIRMATION" && id &&
      target.href === origin + target.pathname, "confirmation-origin-or-status");
    const awaiting = await read();
    check(awaiting.status === "AWAITING_CONFIRMATION" && awaiting.receipts.length === round - 1,
      "assistant-cannot-submit");
    report("AWAITING_CONFIRMATION", { round });
    // A separate test applicant, using only the WEB session, explicitly approves a validated snapshot.
    const preview = await applicant.get("confirmation-preview", target.pathname);
    const view = preview.caseView;
    check(preview.state === "OPEN" && preview.round === round && preview.confirmationId === id &&
      preview.slug === "relocation" && preview.title.includes("验收") && view.caseId === caseId &&
      view.version === confirmation.version && view.status === "AWAITING_CONFIRMATION" &&
      equal(view.fields, fields) && view.attachments.length === 2 && attachment(view, "leasePages") === leaseId &&
      attachment(view, "signedProof") === attachment(record, "signedProof"), "applicant-snapshot");
    const submitted = await applicant.post("applicant-approve", "/api/v1/confirmations/" + id + "/approve",
      { version: view.version, approved: true });
    check(submitted.caseId === caseId && submitted.status === "SUBMITTED" && submitted.receipts.length === round,
      "applicant-submission");
    const receipt = submitted.receipts.find((r) => r.version === submitted.version)?.receiptId;
    check(receipt && !receipts.includes(receipt), "distinct-receipts");
    receipts.push(receipt);
    await checkpoint("SUBMITTED", { round, receiptHash: digest(receipt) });
    const detail = await reviewer.get("reviewer-read", "/api/v1/reviewer/cases/" + caseId);
    check(detail.caseId === caseId && detail.receiptId === receipt && detail.version === submitted.version &&
      detail.reviewerId === reviewer.principal && attachment(detail, "leasePages") === leaseId &&
      attachment(detail, "signedProof") === attachment(record, "signedProof"), "reviewer-received");
    return detail;
  }

  const first = await submit(corrected, 1);
  const path = "/api/v1/cases/" + caseId;
  const returned = await reviewer.post("request-correction", path + "/corrections",
    { version: first.version, keys: ["signedProof"], reason }, 201);
  check(returned.status === "NEEDS_INFO" && returned.caseId === caseId, "reviewer-correction");
  await checkpoint("NEEDS_INFO");
  const cases = await call("list_my_cases", { formUrl: link });
  check(cases.items.some((item) => item.caseId === caseId && item.status === "NEEDS_INFO"), "resume-from-link");
  const resumed = await read();
  check(resumed.status === "NEEDS_INFO" && resumed.correction?.reason === reason &&
    equal(resumed.correction.keys, ["signedProof"]), "single-correction");
  const replaced = await upload(resumed, "signedProof", fields.leaseNo, "clear-proof");
  check(attachment(replaced, "signedProof") !== attachment(resumed, "signedProof"), "proof-replaced");
  const second = await submit(replaced, 2);
  check(second.corrections?.some((item) => item.state === "CLOSED" && equal(item.keys, ["signedProof"])),
    "correction-closed");
  const accepted = await reviewer.post("accept", path + "/review", { version: second.version });
  check(accepted.status === "ACCEPTED", "reviewer-accept");
  const final = await read();
  check(final.status === "ACCEPTED" && final.caseId === caseId && final.receipts.length === 2 &&
    receipts.every((id) => final.receipts.some((r) => r.receiptId === id)), "same-case-two-receipts");
  await checkpoint("ACCEPTED", { receipts: 2, caseHash: digest(caseId) });
}

export async function run(link, env, fetchImpl = fetch, log = console.log) {
  const { origin, pause } = validateTarget(link, env);
  const report = (stage, data) => log(JSON.stringify({ at: new Date().toISOString(), stage, ...data }));
  const checkpoint = async (stage, data) => {
    report(stage, data);
    if (pause) await wait(pause * 1000);
  };
  const request = transport(origin, fetchImpl);
  const page = await request("link", link, { headers: { accept: "text/html" }, raw: true });
  const discovery = page.headers.get("link") || "";
  await page.body?.cancel();
  check(discovery.includes('</api/v1/forms/relocation/manifest>; rel="alternate"') &&
    discovery.includes('</mcp>; rel="mcp"'), "link-discovery");
  const applicant = await webClient(request, origin, env.A2AFORM_APPLICANT_STATE, "applicant");
  const reviewer = await webClient(request, origin, env.A2AFORM_REVIEWER_STATE, "reviewer");
  check(applicant.tenant === reviewer.tenant && applicant.principal !== reviewer.principal, "separate-principals");
  const manifest = await applicant.get("manifest", "/api/v1/forms/relocation/manifest");
  validateManifest(manifest);
  check(manifest.endpoints?.mcp === "/mcp" && manifest.endpoints.form === "/f/relocation", "manifest-discovery");
  report("DISCOVERED");
  const token = await authorize(request, applicant, origin);
  check(typeof token.grant_id === "string" && /^[a-zA-Z0-9_-]+$/.test(token.grant_id), "missing-grant-id");
  try {
    const call = await mcp(request, token, pause);
    const grants = await applicant.get("applicant-grants", "/api/v1/me/grants");
    const grant = grants.items.find((item) => item.grantId === token.grant_id);
    check(grant?.formId === "form_relocation" && grant.formSlug === "relocation" && !grant.revokedAt &&
      Date.parse(grant.expiresAt) > Date.now() + pause * 4000, "bound-oauth-grant");
    report("AUTHORIZED", { expiresIn: token.expires_in });
    await runCase({ link, origin, manifest, call, applicant, reviewer, report, checkpoint });
  } finally {
    const result = await applicant.post("revoke", "/api/v1/me/grants/" + token.grant_id + "/revoke", {});
    check(result.grantId === token.grant_id && result.revokedAt, "grant-revocation");
    report("REVOKED");
  }
  report("WORKFLOW_PASSED");
}

if (import.meta.main) {
  try {
    check(process.argv.length === 3, "supply-one-https-form-link");
    await run(process.argv[2], process.env);
  } catch (error) {
    console.error(JSON.stringify({ stage: "FAILED", check: error instanceof CheckError ? error.message : "invalid-input-or-response" }));
    process.exitCode = 1;
  }
}
