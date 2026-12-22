// A2A Form · G05 · 本地演示服务器（仅回环地址）。使用内存替身仓储与演示身份切换，全部为虚构数据。
// 运行：node apps/worker/src/staff/dev-server.ts  然后访问 http://127.0.0.1:8787/staff/inbox?as=rev_a
import { createServer, type IncomingMessage } from "node:http";
import { randomUUID } from "node:crypto";
import { createStaffRouter } from "./router.ts";
import { PublishingService } from "./publishing.ts";
import { ReviewService } from "./review.ts";
import { MemoryFileReader, MemoryStaffStore } from "./memory-store.ts";
import type { StaffPrincipal } from "./ports.ts";
import { env, relocationForm, submittedCase, T } from "./testing/fixtures.ts";
import { createStaffWeb } from "../../../web/src/staff/app.ts";

const store = new MemoryStaffStore();
const files = new MemoryFileReader();
const clock = { now: () => new Date() };
let seq = 0;
const ids = { next: (p: string) => p + "_" + String(++seq).padStart(3, "0") };

await store.insertForm(relocationForm());
store.seedCase(submittedCase());
const warned = submittedCase({ caseId: "c_018" });
warned.submissions[0]!.findings = [{ key: "signedProof", code: "REVIEW_REQUIRED", severity: "warning" }];
store.seedCase(warned);
store.seedCase(submittedCase({ caseId: "c_019", assignment: { reviewerId: "rev_b", assignedVersion: 7, assignedAt: "2026-06-28T09:06:00Z" } }));
store.seedCase(submittedCase({ caseId: "c_draft", status: "DRAFT", submissions: [], assignment: undefined }));
const escalated = submittedCase({ caseId: "c_020", version: 11, assignment: { reviewerId: "spec_1", assignedVersion: 7, assignedAt: "x" } });
escalated.corrections.push({ correctionId: "cr_020", sourceVersion: 7, keys: ["signedProof"], reason: "无法提供签署证明", reviewerId: "rev_a", state: "ESCALATED", createdAt: "x", specialistId: "spec_1", escalatedAt: "y", round: 1 });
store.seedCase(escalated);
for (const c of ["c_017", "c_018", "c_019", "c_020"]) {
  files.put(T, c, "receipt_017_01", "signedProof", "at_12", "proof-ZL-2846.pdf");
  files.put(T, c, "receipt_017_01", "leasePages", "at_11", "lease-ZL-2846.pdf");
}

const review = new ReviewService({ store, files, clock, ids });
const publishing = new PublishingService({ store, clock, environment: async () => env });
const api = createStaffRouter({ review, publishing, store, clock, canCreateForms: async (p) => p.principalId === "editor_1", requestId: () => "req_" + randomUUID().slice(0, 8) });

const KNOWN = ["rev_a", "rev_b", "spec_1", "manager_1", "editor_1"];
const CSRF = "demo-csrf-token";

function identity(req: Request, url: URL): { principal: StaffPrincipal | null; csrf: string; setCookie?: string } {
  const q = url.searchParams.get("as");
  const cookie = /(?:^|;\s*)demo_as=([^;]+)/.exec(req.headers.get("Cookie") ?? "")?.[1];
  const who = q && KNOWN.includes(q) ? q : cookie && KNOWN.includes(cookie) ? cookie : null;
  if (!who) return { principal: null, csrf: CSRF };
  return { principal: { tenantId: T, principalId: who, channel: "web", csrfValid: true }, csrf: CSRF, setCookie: q ? "demo_as=" + who + "; Path=/; SameSite=Lax" : undefined };
}

const web = createStaffWeb({
  review,
  publishing,
  store,
  orgName: "青屿科技人事部（演示）",
  idem: () => randomUUID(),
  canCreateForms: async (p) => p.principalId === "editor_1",
  resolvePrincipal: async (req) => identity(req, new URL(req.url)),
});

async function toRequest(req: IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = Buffer.concat(chunks);
  return new Request("http://" + (req.headers.host ?? "127.0.0.1") + (req.url ?? "/"), {
    method: req.method,
    headers: Object.entries(req.headers).flatMap(([k, v]) => (v === undefined ? [] : [[k, Array.isArray(v) ? v.join(",") : v] as [string, string]])),
    body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
  });
}

const port = Number(process.env.PORT ?? 8787);
createServer(async (req, res) => {
  try {
    const request = await toRequest(req);
    const url = new URL(request.url);
    let response: Response | null = null;
    if (url.pathname.startsWith("/api/")) {
      const id = identity(request, url);
      response = await api(request, { principal: id.principal });
    } else {
      response = await web(request);
    }
    if (!response) {
      res.writeHead(404, { "Content-Type": "application/json" }).end(JSON.stringify({ code: "NOT_FOUND" }));
      return;
    }
    const id = identity(request, url);
    const headers: Record<string, string | string[]> = {};
    response.headers.forEach((v, k) => { headers[k] = v; });
    if (id.setCookie) headers["Set-Cookie"] = [id.setCookie, ...(headers["Set-Cookie"] ? [String(headers["Set-Cookie"])] : [])];
    res.writeHead(response.status, headers);
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ code: "INTERNAL_ERROR" }));
    console.error(e);
  }
}).listen(port, "127.0.0.1", () => console.log("G05 staff demo on http://127.0.0.1:" + port + "/staff/inbox?as=rev_a"));
