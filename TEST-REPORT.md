# Test & Verification Report — `integration/round1` (2026-12-22)

## Summary
- **Lint (`pnpm lint`)**: PASS (0 errors, 0 warnings)
- **Typecheck (`pnpm typecheck`)**: PASS across all workspace projects (strict mode + `noUncheckedIndexedAccess`)
- **Build (`pnpm build`)**: PASS
  - `dist/public/index.html` (396 B) + `dist/public/assets/index-*.js` (371.1 kB) + CSS (12.7 kB)
  - `dist/worker/index.js` (384.9 kB, Workers-native ESM, zero `node:*` imports, exports `fetch`/`queue`/`scheduled`)
- **Automated Unit, Lane & Baseline Tests**: **232 passed, 0 failed**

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
| G08 Acceptance Summarize & Fixture Contract | `python -m unittest` | 12 | 0 | reference |
| **Total** | | **232** | **0** | |

## Local Worker Runtime Verification (`wrangler dev --local`)
Verified live HTTP responses from `dist/worker/index.js` + `dist/public/` on `http://127.0.0.1:8799`:
- `GET /healthz` -> `200 OK` `{"status":"ok","coreSha":"UNSET"}`
- `GET /` -> `200 OK` Applicant UI HTML
- `GET /f/relocation` -> `200 OK` Applicant UI HTML with `Link: </api/v1/forms/relocation/manifest>; rel="alternate"; type="application/json"` and `Cache-Control: no-store`
- `GET /.well-known/agent-card.json` -> `200 OK` A2A v1.0.1 Agent Card
- `GET /api/v1/unknown` -> `404 Not Found` structured JSON (not SPA HTML)
- `POST /mcp` (`tools/list`) -> `200 OK` returning all 8 delegated tools (no approve shortcut)

## Product Acceptance, Smoke, E2E & Load Status (Honest Reporting)
- **`qa/results/acceptance-results.csv` (56 cases: 54 P0, 2 P1)**: All 56 remain `NOT_RUN` (product acceptance requires live staging/local seeded E2E run, never marked PASS from unit/mock tests).
- **`pnpm smoke`** (no `APP_ORIGIN`): `NOT_RUN` (exit code 2).
- **`pnpm test:load`** (no `APP_ORIGIN`): `NOT_RUN` (exit code 2).
- **`pnpm test:e2e`** (no `APP_ORIGIN`): `NOT_RUN=7` on `discovery.spec.ts` (no skipped tests; honest failure when target unset).
