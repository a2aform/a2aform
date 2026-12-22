# Test & Verification Report — `integration/round1` Round 2 (2026-12-22)

## Summary
- **Lint (`pnpm lint`)**: PASS (0 errors, 0 warnings)
- **Typecheck (`pnpm typecheck`)**: PASS across all 13 workspace projects (strict mode + `noUncheckedIndexedAccess`)
- **Build (`pnpm build`)**: PASS
  - `dist/public/index.html` (396 B) + `dist/public/assets/index-*.js` (384.0 kB) + CSS (12.65 kB)
  - `dist/worker/index.js` (451.3 kB, Workers-native ESM, zero `node:*` imports, exports `fetch`/`queue`/`scheduled`)
- **Automated Unit, Lane & Baseline Tests (`pnpm verify`)**: **220 passed, 0 failed** (21 Vitest + 169 Lane Node + 30 Python baseline)
- **G08 Playwright E2E against Live Local Worker (`wrangler dev --local` + local D1 + local R2)**:
  - `chromium` + `mobile-chromium` (5 implemented specs): **32 passed, 0 failed** (16/16 `chromium`, 16/16 `mobile-chromium`, 15.9s)
  - `webkit` + `mobile-webkit`: 12/17 API-only checks passed per project; 5 browser-launch tests per project failed because WebKit browser binary cannot launch on this Linux container (`browserType.launch: Target page, context or browser has been closed`) due to missing OS shared libraries
  - Web-only disabled-channels mode (`ENABLE_MCP=false`, `ENABLE_A2A=false`): `POST /mcp -> 403`, `POST /a2a -> 403`, `web-only-flow.spec.ts` **1/1 passed**
- **Acceptance Ledger (`qa/results/acceptance-results.csv`)**: **13 PASS (`local-worker`), 0 FAIL, 0 BLOCKED, 43 NOT_RUN** (`mvpAccepted=false`)

## Breakdown by Suite
| Suite | Runner | Passed | Failed | Evidence Kind |
| --- | --- | ---: | ---: | --- |
| G00 Contracts + G04 Web i18n & Applicant | `pnpm test:unit` (Vitest) | 21 | 0 | unit / fixture-mock |
| G01 Domain & 23-step replay | `node --test` | 28 | 0 | unit / reference |
| G02 Identity, OIDC, OAuth, RBAC | `node --test` | 23 | 0 | unit / mock |
| G03 D1 Repository & Cases Router | `node --test` (SQLite D1) | 12 | 0 | local SQLite |
| G05 Forms, Publishing & Staff Review | `node --test` | 32 | 0 | unit / mock |
| G06 MCP Streamable HTTP & A2A v1.0.1 | `node --test` | 14 | 0 | local HTTP mock |
| G07 Files, Extract, Notify & Jobs | `node --test` | 55 | 0 | unit / mock |
| G00 Integrated Worker Wiring | `node --test` (SQLite D1) | 5 | 0 | local integrated |
| Python Reference Flow + D1 Proposal | `python -B tools/verify.py` | 30 | 0 | reference |
| G08 Playwright Live E2E (`chromium` + `mobile-chromium`) | `playwright test` | 32 | 0 | **local-worker** |
| Web-only Disabled-Channels Check (`ENABLE_MCP/A2A=false`) | `playwright test` + `curl` | 1 | 0 | **local-worker** |

## Live Local Worker Evidence (`/workspace/a2aform-project/evidence/`)
- **Section 八 Browser + Staff Console Demo** (`round2-demo-report.json`): `caseId=c_cee35767be764baa`, `LEASE_NO_MISMATCH` (`ZL-1730` vs `ZL-2846`) while preserving other fields, single-file replacement, 2 distinct receipts, final status `ACCEPTED`. Screenshots: `01-entry-relocation.png` through `08-accepted-two-receipts.png`.
- **MCP Streamable HTTP + Correction Resume** (`round2-agent-report.json`): `caseId=c_d04d3216de1f4869`, 8 tools (no submit/approve), Round 1 `request_confirmation` -> browser Receipt #1 (`rcpt_b72b03b7ccf8437b`) -> staff correction (`NEEDS_INFO`) -> MCP `list_my_cases` resumed same case -> replaced only `signedProof` -> Round 2 `request_confirmation` -> browser Receipt #2 (`rcpt_2eadad6c204d4f28`) -> `ACCEPTED`. Screenshots: `09-mcp-browser-confirmed-receipt.png`, `10-mcp-correction-two-receipts.png`.
- **Independent A2A v1.0.1 Client (`profile: "a2a-form/0.1"`)** (`round2-agent-report.json`): `/.well-known/agent-card.json` (200, v1.0.1), `taskId=task_a30d2009-eee`, `caseId=c_788b8156155f45d1`, `TASK_STATE_INPUT_REQUIRED` -> `TASK_STATE_AUTH_REQUIRED` persisted in D1 `a2a_tasks`, `tasks/get` verified, browser confirmed -> `rcpt_58d50ea7ddf243e3` (`SUBMITTED`). Screenshot: `11-a2a-browser-confirmed-receipt.png`.
- **Playwright AF Reports**: `af-report-chromium-mobile.json` (32/32 PASS), `af-report-all-projects.json`.

## Remaining Gaps
- **43 AF cases remain `NOT_RUN`** (security/isolation/RBAC/concurrency/idempotency/expiry/withdrawal/outbox/staging/load scenarios not yet automated as Playwright specs or requiring staging Cloudflare resources).
- **WebKit / mobile-webkit** browser launch fails on this Linux container due to missing WebKit OS dependencies.
- **Cloudflare staging deployment**, real OIDC provider, real transactional mail provider, `pnpm smoke`, and AF-056 20-VU 15-minute load test are deferred to Phase 3.
