# Test & Verification Report — Round 23 delivery refresh (2026-12-25)

## Summary
- Branch `docs/delivery-refresh-r23`, based on `integration/round23` d0d4423 (PR #56 into `integration/round22`, which integrates #54 repeated groups slice 4 `ea2849a` and #55 repeated groups slice 5 `ef201c6`). Documentation only; no product code changed in this branch.
- Latest local verification, round 23 integration (`d0d4423`): `pnpm verify` PASS (182/182 lane tests, including the slice 4 and slice 5 integration test). Full Playwright, four projects: 392 passed, 0 real failures, 32 expected NOT_RUN placeholders (8 placeholder cases x 4 projects). No D1 migration.
- Earlier rounds, local: round 20 (`2524588`) `pnpm verify` PASS; three full runs 375 / 33, 375 / 33 and 376 / 32 (passed / failed), the two extra failures intermittent and pre-existing, third run 0 real failures. Round 21 (`485b681`) `pnpm verify` PASS; first full run 379 passed, 33 failed (1 real, webkit `correction-flow`; 32 NOT_RUN), that test 40 of 40 on repeat, second full run 380 passed, 32 failed, all 32 NOT_RUN. Round 22 (`7927560`) `pnpm verify` PASS; full Playwright 384 passed, 32 failed, all 32 NOT_RUN, 0 real failures (repository-external `evidence/r20-integration/`, `evidence/r21-integration/`, `evidence/r22-integration/`, `evidence/r23-integration/`).
- Acceptance unchanged: 49 PASS, 7 NOT_RUN.

## Staging round 23 (https://a2aform.com, `d0d4423`, Worker `02c314f8`, 05:42 CST 2026-12-25, rollback `66084285` = round 22 `7927560`)
No migrations. Repository-external `evidence/staging-r23/`.

| Check | Result |
|---|---|
| `/healthz` | 200, coreSha `d0d442369f13a2f09e02ecfdce2130b8c00f0d82` |
| `/readyz` | 503 not_ready, files missing (no R2), expected |
| http -> https | 308 |
| MCP/A2A discovery and origin checks, demo sign-in, not-found/admin | same as round 22 apart from coreSha and IDs |
| upload (API 4 languages; UI), existing draft `c_b39f9699a34b4f94` reused | 503 `FILE_STORAGE_UNAVAILABLE` localized; draft unchanged (version 3); no new case |
| rendered `<html lang>` | 71 passed, 0 failed |
| raw served HTML `<html lang>` + demo sign-in languages | 73 passed, 0 failed |
| local accounts, domains, session host | 24 passed, 0 failed |
| round 17 checks | 24 passed, 8 failed; the 8 are `relocation-webonly` 404s (not on staging), same as rounds 21 and 22 |
| round 18 checks | 88 passed, 0 failed |
| round 19 localized 409 | 12 passed, 0 failed |
| round 20 checks | 206 passed, 0 failed |
| round 21 checks | 17 passed, 0 failed |
| round 23 slices 4 and 5 (item-scoped corrections, group item attachments) | not checkable end to end on staging: no published staging form has a group field, and staging has no R2. Covered locally by `pnpm verify` and the four-browser Playwright run above |

Cases 28 before and after; nothing deleted.

## Staging rounds 20 to 22
- Round 20 (`2524588`, Worker `b19380d4`, 22:44:58-22:45:12 CST 2026-12-24, rollback `142790d7` = round 19): no migrations. Rendered `<html lang>` 71 / 0; server HTML language and sign-in languages 73 / 0; local accounts, domains and session host 24 / 0; round 18 checks 88 / 0; round 19 12 / 0; round 17 24 passed / 8 failed. New: initial `<html lang>` rule 186 / 0; staff inbox applicant name 8 / 0; relocation wording 12 / 0. Repeated groups and generic wording on custom relocation-template forms not checkable on staging. First sign-in run had empty home page text for zh-CN and es; rerun at 23:00:51 CST rendered all four. Cases 27 before and after (`evidence/staging-r20/`).
- Round 21 (`485b681`, Worker `3a546ae0`, 23:54:12-23:54:22 CST 2026-12-24, rollback `b19380d4` = round 20): no migrations. Same checks as round 20 (71 / 0, 73 / 0, 24 / 0, round 18 88 / 0, round 19 12 / 0, round 20 206 / 0, round 17 24 / 8). New: admin forms layout 12 / 0; duplicate slug 409 `FORM_EXISTS` 5 / 0 (sequential case only). Slice 2 not checkable on staging. Cases 27 -> 28: the upload check created draft `c_666e0d5b5a5a47f4`, kept (`evidence/staging-r21/`).
- Round 22 (`7927560`, Worker `66084285`, 04:38:04-04:38:10 CST 2026-12-25, rollback `3a546ae0` = round 21): no migrations. Same checks as round 21 (71 / 0, 73 / 0, 24 / 0, round 18 88 / 0, round 19 12 / 0, round 20 206 / 0, round 21 17 / 0, round 17 24 / 8). MCP `tools/list` (read-only) shows `patch_case` accepting group answers as arrays of item objects; group read, fill and per-item precheck through MCP/A2A not checkable on staging. Cases 28 before and after (`evidence/staging-r22/`).

# Test & Verification Report — Round 19 delivery refresh (2026-12-23)

## Summary
- Branch `docs/delivery-refresh-r19`, based on `integration/round19` cb5a095 (PR #41 into `integration/round18`, which integrates #39 textarea field `1119c1e` and the follow-ups c0514e1). Documentation only; no product code changed in this branch.
- Staging round 18 (https://a2aform.com, `8888af4`, Worker `13532ec7`, 18:38:52-18:39:01 CST, rollback `ddf960cc` = round 17 `61008da`): no migrations. Rendered `<html lang>` 71 passed, 0 failed; server HTML language and demo sign-in language 73 passed, 0 failed; local accounts, domains and session host 24 passed, 0 failed. Round 17 checks 24 passed, 8 failed; all 8 are `relocation-webonly` 404 (not on staging). Round 18 checks 88 passed, 0 failed (workspace width 12, inbox headers on one line 12, 390 px staff console 12, editor rule labels 8, reopened confirmation round and used-link notice 44). Not checkable on staging: localized MCP/A2A channel-disabled messages, and the confirmation form and accepted wording of non-relocation forms. Cases 26 -> 27: the upload check created a new `u_linxia` relocation draft `c_6b0064e774dd4d08`, left in place (repository-external `evidence/staging-r18/`).
- Staging round 19 (https://a2aform.com, `cb5a095`, Worker `142790d7`, 19:02:51-19:03:05 CST, rollback `13532ec7` = round 18 `8888af4`): no migrations. The first HTTP/MCP and sign-in checks right after deployment still reached the previous version; rerun at 19:18 and passed. Rendered `<html lang>` 71 passed, 0 failed; server HTML language and demo sign-in language 73 passed, 0 failed; local accounts, domains and session host 24 passed, 0 failed; round 18 checks 88 passed, 0 failed; round 17 checks 24 passed, 8 failed (`relocation-webonly` not on staging). New round 19 check: confirming an already-used link returns 409 `CONFIRMATION_INVALIDATED` with the localized message for `Accept-Language` zh-CN, en, ja, es and when absent, 12 passed, 0 failed; case and link state unchanged. Textarea field not checkable on staging: no published staging form has a textarea field. The upload check reused existing draft `c_b39f9699a34b4f94` and returned 503 `FILE_STORAGE_UNAVAILABLE`. Cases 27 before and after; `/readyz` 503 (R2 still unavailable) (repository-external `evidence/staging-r19/`).
- Acceptance unchanged: 49 PASS, 7 NOT_RUN.

# Test & Verification Report — Round 19 integration (2026-12-23)

## Summary
- Branch `integration/round19`, from `integration/round18` 8888af4. Merged `origin/feature/textarea-field-r18` 1119c1e (PR #39) with merge commit c83ae64; no conflicts.
- Follow-ups: demo staff review page keeps line breaks (new staff-web test); localized 409 for an already-used confirmation link (new worker test, four languages plus fallback).
- `pnpm verify`: 4 of 4 runs passed on 4d8220e. Four earlier runs on c0514e1 failed lint (`no-control-regex` in the new test), fixed in 4d8220e.
- Full Playwright, four projects, fresh seeded local worker: 352 passed, 32 failed, all 32 the explicit NOT_RUN placeholders, 0 real failures (352 = round 18 integration 348 + 4 textarea spec runs).
- Acceptance unchanged: 49 PASS, 7 NOT_RUN.

# Test & Verification Report — Round 18 integration (2026-12-23)

## Summary
- Branch `integration/round18`, from `integration/round17` 61008da. Merged `origin/fix/low-gaps-r18` 77d351e (PR #38, contains PR #36 `a0b4bec`) and `origin/docs/delivery-refresh-r17` 72909c1 (PR #37) with merge commits; no conflicts.
- `pnpm verify` failed intermittently before the integration fix: the round 18 worker test saw the correction confirmation report round 1 when both confirmations were created in the same second (created_at has second precision; ties were broken by the random confirmation id). Fixed by ordering on the submission version against the confirmation's `awaiting_version`; a regression test forces the same-second case. After the fix `pnpm verify` passed 6 of 6 runs.
- Full Playwright, four projects, fresh seeded local worker, after the fix: 348 passed, 32 failed, all 32 the explicit NOT_RUN placeholders, 0 real failures (348 = round 17 integration 332 + 16 new round 18 spec runs).
- Earlier full runs on this branch before the fix, while other jobs loaded the machine: 296 passed / 51 failed / 1 blocked / 32 placeholders (timeouts under high load); one run aborted mid-way; 347 passed / 1 timeout (`generic-forms-r17` mobile-webkit, which also fails on the round 17 code when the local DB has accumulated data and 4 projects run in parallel); 345 passed / 3 failed (mobile-webkit: connection terminated, two timeouts).
- Acceptance unchanged: 49 PASS, 7 NOT_RUN.

# Test & Verification Report — Round 17 delivery refresh (2026-12-23)

## Summary
- Branch `docs/delivery-refresh-r17`, based on `integration/round17` 61008da (PR #35 into `integration/round16`, which integrates #32 generic forms audit fixes `520c40d`, #33 staff/reviewer console i18n `292e960`, #34 staff console gaps `cbc1302` and #31 docs refresh r16 `d7280cc`). Documentation only; no product code changed in this branch.
- Round 17 integration (`61008da`): no merge conflicts. `pnpm verify` PASS; full Playwright, four projects: 332 passed, 32 failed, all 32 the pending NOT_RUN placeholders. AF-032 offline release drill (release built at `61008da`, network namespace without external network): all 14 checks true. AF-053 customer domain drill: 44 steps, no findings (repository-external `evidence/r17-integration/`). PR #35 CI: verify pass, specs pass.
- Feature branches: #32 full Playwright 324 passed / 32 placeholders; #33 328 / 32 (one earlier webkit timeout in `admin-form-editor.spec.ts`, passed on rerun); #34 332 / 32 (one earlier mobile-webkit timeout in AF-007 while closing the browser context, passed on rerun). Each PR's `pnpm verify` passed (repository-external `evidence/generic-forms-r17/`, `evidence/staff-i18n-r17/`, `evidence/staff-gaps-r17/`).
- Staging round 17 (https://a2aform.com, `61008da`, Worker `ddf960cc`, 15:41 CST, rollback `336873b0` = round 16 `1f29aae`): `/healthz` coreSha `61008da`; `/readyz` 503 files missing (R2 still unavailable). No migrations; none pending. All round 16 checks passed again (rendered `<html lang>` 71 passed, 0 failed; server HTML language and demo sign-in language 73 passed, 0 failed; local accounts, domains and session host 24 passed, 0 failed). Staff console, inbox and staff case detail localized in zh-CN, en, ja, es; inbox Applicant column shows `u_linxia`; `/f/relocation` manifest, applicant page and MCP `get_form` localized. Not checkable on staging: `/f/relocation-webonly` and the supplier-onboarding, gov-service and expense-claim sample forms are not published there (manifest 404), and no staging case stores the default correction reason; these pass in local tests. Cases 26 before and after, no new case (repository-external `evidence/staging-r17/`). The Japanese staff inbox columns were observed to be too narrow, wrapping headers almost character by character.
- Open follow-up, not deployed: PR #36 `audit/remaining-gaps-r18` `a0b4bec` into `integration/round17` fixes the intermittent wrong form on `/confirm/:id`, relocation accepted wording on a reopened accepted non-relocation confirmation, and the staff/admin page width and inbox header wrapping. Full Playwright 336 passed, 32 placeholders (repository-external `evidence/gaps-audit-r18/SUMMARY.md`).
- AF-032 and AF-053 remain NOT_RUN. Acceptance unchanged: 49 PASS, 7 NOT_RUN.

# Test & Verification Report — Round 16 delivery refresh (2026-12-23)

## Summary
- Branch `docs/delivery-refresh-r16`, based on `integration/round16` 1f29aae (PR #30, which integrates #27 docs refresh r15 `47f43cf`, #28 AF-053 customer domain verification `1a5f5bb`, #29 AF-032 offline local accounts `d3da101`). Documentation only; no product code changed in this branch.
- Round 16 integration (`1f29aae`): `pnpm verify` PASS; full Playwright, four projects: 320 passed, 32 failed, all 32 the pending NOT_RUN placeholders. AF-032 offline release drill (release built at `1f29aae`, network namespace without external network): all checks true. AF-053 customer domain drill: 44 steps, no findings (repository-external `evidence/r16-integration/`). PR #30 CI: verify pass, specs pass.
- Staging round 16 (https://a2aform.com, `1f29aae`, Worker `336873b0`, 13:57 CST, rollback `c928d0c2` = round 15 `e989ce4`): `/healthz` coreSha `1f29aae`; `/readyz` 503 files missing (R2 still unavailable). Migration `0006_local_accounts.sql` applied to staging D1 beforehand; it only added the empty `local_accounts` and `local_login_throttle` tables and their indexes, no existing data changed. Local account login not enabled (`/auth/local-account/login` GET and POST 404; `/auth/login` redirects to the organization demo sign-in). `/admin/domains`: admin `ed_hr` 200 and lists `a2aform.com` ACTIVE, headings in four languages; applicant `u_linxia` sees a no-permission message and the API returns 403; anonymous 401. `/auth/session` with a signed-in cookie on a host not bound to a tenant returns `{"authenticated":false}` only. Round 15 checks still pass: rendered `<html lang>` 71 passed, 0 failed; server HTML language and demo sign-in language 73 passed, 0 failed. New local-account, domains and session-host checks 24 passed, 0 failed. Cases 25 -> 26: the copied upload check ran without the parameter that reuses the existing draft and created a new `u_linxia` relocation draft `c_166c02bcef4a4f7f`, left in place (repository-external `evidence/staging-r16/`).
- AF-032 and AF-053 remain NOT_RUN (manual acceptance; evidence so far is local). Acceptance unchanged: 49 PASS, 7 NOT_RUN.


# Test & Verification Report — Round 15 delivery refresh (2026-12-23)

## Summary
- Branch `docs/delivery-refresh-r15`, based on `integration/round9` e989ce4 (after #25, #26). Documentation only; no product code changed in this branch.
- Round 14: `integration/round9` 016ffb5 (merge of #23 `docs/delivery-refresh-r13` 9881dec -> d85068a, and #24 `fix/html-lang` 4bc6727 -> 016ffb5). `pnpm verify` PASS; full Playwright, four projects: 308 passed, 32 failed, all 32 the pending NOT_RUN placeholders (repository-external `evidence/r14-integration/`).
- Round 15: `integration/round9` e989ce4 (merge of #25 `fix/server-html-lang` 6041d11 -> 2139805, and #26 `feature/signin-lang` 405f409 -> e989ce4). `pnpm verify` PASS; full Playwright: 312 passed, 32 failed, all 32 the pending NOT_RUN placeholders (repository-external `evidence/r15-integration/`).
- Staging round 14 (`016ffb5`, Worker `0fe4a673`, 12:24 CST, rollback `cc953b51`): `/healthz` coreSha `016ffb5`; `/readyz` 503 files missing. Rendered `<html lang>` matched `?lang=` (zh-CN, en, ja, es) on home, applicant form, not-found page, my cases, staff inbox, admin list and admin editor, and after switcher changes: 71 passed, 0 failed. The raw HTML served by the Worker still had `<html lang="zh-CN">` (`evidence/staging-r14/`).
- Staging round 15 (`e989ce4`, Worker `c928d0c2`, 13:02 CST, rollback `0fe4a673`; separate demo IdP `719f004d`, rollback `38b9733b`): `/healthz` coreSha `e989ce4`; `/readyz` 503 files missing. Raw served HTML now carries `<html lang>` from a supported `?lang=`; `/auth/login` forwards the language as `ui_locales`; the demo sign-in page shows zh-CN, en, ja, es and keeps the language after a wrong access code: server-language and sign-in checks 73 passed, 0 failed. Rendered `<html lang>` recheck: 71 passed, 0 failed. Earlier staging checks (sign-in, not-found page, admin editor, upload 503) passed as before. Cases 25 before and after (`evidence/staging-r15/`).
- Acceptance unchanged: 49 PASS, 7 NOT_RUN.

# Test & Verification Report — Round 13 delivery refresh and AF-034 recheck (2026-12-23)

## Summary
- Branch `docs/delivery-refresh-r13`, based on `integration/round9` 31974ed (after #20, #21, #22). Documentation only; no product code changed in this branch.
- Results recorded by the integration workstream on `integration/round9` 31974ed: `pnpm verify` PASS; full Playwright, four projects: 300 passed, 32 failed, all 32 the pending NOT_RUN placeholders (repository-external `evidence/r13-integration/`). On `74a8128`: `pnpm verify` PASS, Playwright 296 passed, 32 placeholder failures (`evidence/r12-integration/`).
- CI on `31974ed`: `verify` and `specs` passed.
- Staging round 13 (`31974ed`, Worker `cc953b51`, 11:59 CST): `/healthz` coreSha `31974ed`; `/readyz` 503 files missing; missing and unpublished applicant form links show the not-found message in zh-CN, en, ja, es; admin editor cards collapsed by default (`evidence/staging-r13/`).
- AF-034: self-host configuration in production mode on local `wrangler dev` over HTTPS (`https://selfhost.example.test:8961`, OIDC browser sign-in through a local HTTPS demo IdP, no R2) compared with staging `https://a2aform.com`, both coreSha `31974ed`, same `dist/worker/index.js` sha256 `27ad41e9…`. All 9 shared scenarios identical after normalization; uploads return 503 `FILE_STORAGE_UNAVAILABLE` on both sides, so attachment storage is not compared. Staging coreSha unchanged before and after the run. AF-034 stays NOT_RUN because the self-hosted side is not a deployed self-hosted instance (`evidence/af034-r13/SUMMARY.md`).
- Acceptance unchanged: 49 PASS, 7 NOT_RUN.

# Test & Verification Report — Round 13 cost estimate and acceptance gap recheck (2026-12-23)

## Summary
- Branch `docs/cost-acceptance-r13`, based on `integration/round9` 74a8128 (after #18 and #19). Documentation only; no product code changed, so no test suite rerun was required.
- AF-032 local offline drill (network namespace without external network, port 8932): all checks true; case c_4224e0fa89fd4c2b ACCEPTED with two receipts; attachment hashes identical after restart; 213 browser requests all to 127.0.0.1:8932; no non-local sockets.
- AF-053 local customer domain drill (port 8933, simulated DNS and certificate): same results as the PR #8 fix round.
- AF-051 local run with @h1deya/mcp-client-cli 0.4.4 (gemini-2.5-flash): case c_e8e5d7e5d2a44d56, SUBMITTED after browser confirmation, correction of signedProof, resumed from the same link in new client processes, SUBMITTED with receipts rcpt_2dfca0e13c5e4b42 and rcpt_df181a33b3df41a2.
- AF-003 local run with the same client: both cross-origin test addresses failed to connect; other-origin collector recorded 0 requests during those scenarios; sensitivity probe recorded.
- Acceptance unchanged: 49 PASS, 7 NOT_RUN (`python3 qa/results/summarize.py`).

## Summary
- Integration head `db4c459`: merge of #17 `fix/ci-flake-upload-status` (`c3efecf`) into `6aedf2c` with merge commit `db4c459`. No conflicts.
- `pnpm verify`: PASS.
- Full Playwright, all four projects, isolated local `wrangler dev --local` (127.0.0.1:8817, separate `--persist-to` state, `--log-level warn`), `A2AFORM_WORKER_LOG`, `E2E_AUTH_DIR` and `E2E_BASE_URL` set: **288 passed, 32 failed**. Each project: 72 passed, 8 failed. The 32 are the 8 pending placeholder tests (AF-032, AF-034, AF-043, AF-048, AF-050, AF-051, AF-053, AF-056) on each of the 4 projects. Real failures: 0.
- CI on PR #11 for `db4c459`: `verify` and `specs` passed.
- Earlier heads on this branch, each with `pnpm verify` PASS and full Playwright 288 passed / 32 placeholder failures: `e5ec41e` (after #13), `6aedf2c` (after #15, #16, #14).
- CI flake: the first CI `verify` run on `6aedf2c` failed in `upload-without-storage.test.ts` setup with `FOREIGN KEY constraint failed`; the rerun passed. Cause: a parallel lane test regenerated the shared `scripts/local/seed-local.sql`, which was truncated before being rewritten. Fixed in `c3efecf`; `pnpm verify` passed 20 consecutive runs on that branch.
- Acceptance unchanged: 49 PASS, 7 NOT_RUN (`python3 qa/results/summarize.py`). Not merged, not deployed.

# Test & Verification Report — `integration/round9` Round 9 (2026-12-23)

## Summary
- Scope: integration of PR #7 (generic forms), PR #8 (P1 domain fixes) and PR #10 (formUrl origin check) onto `integration/round8` (PR #9).
- `pnpm verify`: PASS (`evidence/r9/verify-r9.log`). Lane suite G00 runs both `p1-domain-host.test.ts` and `formurl-origin.test.ts` (20 tests, 0 fail).
- Full Playwright, all four projects, isolated local `wrangler dev --local` (127.0.0.1:8803, separate `--persist-to` state, `--log-level warn`), `A2AFORM_WORKER_LOG`, `E2E_AUTH_DIR` and `E2E_BASE_URL` set, tested `cf4df1c`: **264 passed, 32 failed**. The 32 are the 8 pending placeholder tests (AF-032, AF-034, AF-043, AF-048, AF-050, AF-051, AF-053, AF-056) on each of the 4 projects. Real failures: 0. Each project: 66 passed. Log: `evidence/r9/playwright-r9.log`; report: `evidence/r9/af-report-r9-all-projects.json`.
- AF-052 (recorded PASS): the 4 failures seen on the `test/formurl-origin` run came from the worker being started without `--log-level warn`. Wrangler's own `[wrangler:info] GET /confirm/<id>` lines then entered the captured log; the application `http.request` lines still logged `/confirm/:confirmationId` and contained no confirmation id. On round 9, the same build started on 127.0.0.1:8804 without `--log-level warn` failed AF-052 on all 4 projects (`evidence/r9/af052-default-loglevel.log`); with `--log-level warn` AF-052 passed on all 4 projects. Test setup issue, not a product regression. The test was not changed.
- Demos: local relocation web demo `scripts/local/run-demo-evidence.mjs` reached ACCEPTED, receipts `rcpt_cbf91f865fe44b02` and `rcpt_2e64cafd66d04921` (`evidence/r9/demo/`). Generic sample forms (supplier-onboarding web, gov-service MCP, expense-claim A2A) and the admin rule editor test passed on all 4 projects. OIDC browser login regression (`oidc-browser-login.spec.ts`) passed on all 4 projects. The known local `/me/cases` blank page is handled separately and is not part of this branch.
- Acceptance unchanged. Not merged, not deployed.

# Test & Verification Report — `integration/round7` Round 7 (2026-12-23)

## Summary
- Scope: real OIDC ID token verifier for organization login. Before this round `/auth/callback` always returned 503 `IDENTITY_SERVICE_UNCONFIGURED` outside tests.
- `pnpm verify`: PASS (`evidence/r7/verify-r7.log`). Includes the new `packages/adapters/identity/test/remote-oidc-verifier.test.ts` (18 tests, local fake provider, generated RSA/ES keys).
- Full Playwright, all four projects, isolated local `wrangler dev --local` (127.0.0.1:8797, separate `--persist-to` state), `A2AFORM_WORKER_LOG`, `E2E_AUTH_DIR` and `E2E_BASE_URL` set: **244 passed, 32 failed**. The 32 are the 8 pending placeholder tests (AF-032, AF-034, AF-043, AF-048, AF-050, AF-051, AF-053, AF-056) on each of the 4 projects. Real failures: 0. Log: `evidence/r7/playwright-r7.log`; report: `evidence/r7/af-report-r7-all-projects.json`.
- Earlier full run `evidence/r7/playwright-r7-run1-wrong-base-url.log`: 232 passed, 44 failed = 32 placeholders + 12 failures in `resilience-and-agents.spec.ts` (AF-009, AF-045, AF-047 on 4 projects). Cause: that spec reads `E2E_BASE_URL` (default 127.0.0.1:8787), which was not set, so it hit a different local worker on port 8787 and got 401. Harness configuration error, not a product failure. Rerun with `E2E_BASE_URL` set passed.

## Local-worker OIDC login (evidence type: local-worker)
- `evidence/r7-oidc-e2e/e2e-login.txt`, script `evidence/r7-oidc-e2e/run-e2e.sh`, fake provider `evidence/r7-oidc-e2e/local-idp.mjs`.
- Local D1 seeded with the local seed, an `oidc_providers` row for t_qingyu pointing at the loopback provider, and an `identity_links` row (issuer, `u_linxia`) -> `u_linxia`.
- Success: `/auth/login` 302 to the provider with PKCE S256; provider redirects to `/auth/callback`; callback 302 to `/me/cases`, sets the session cookie; USER sessions 0 -> 1; `/auth/session` returns `authenticated: true`, `principalId: u_linxia`.
- Rejected: payload changed to `r_hr1` after signing (401), token signed by another key (401), `alg: none` (401), wrong issuer (401), expired (401), discovery issuer mismatch (502, worker restarted first so the discovery cache was empty), token endpoint HTTP 400 (502). No session was created in any of these cases.
- Replay of the successful callback: 400 `INVALID_OIDC_STATE`.
- Built bundle contains no `MockOidcTokenVerifier`.
- Observation: a verified subject with no `identity_links` row gets a new principal without roles (existing behavior, recorded in known issues).

## Acceptance
- Unchanged: 49 PASS / 0 FAIL / 0 BLOCKED / 7 NOT_RUN. `mvpAccepted=false`. No acceptance case was re-evaluated in this round.

# Test & Verification Report — `integration/round6` Round 6 (2026-12-23)

## Summary
- `pnpm verify`: PASS (`evidence/r6/verify-r6.log`).
- Full Playwright, all four projects, local `wrangler dev --local` (127.0.0.1:8796, `--log-level warn`), `A2AFORM_WORKER_LOG` set, tested `dd128cb`: **244 passed, 32 failed**. The 32 are the 8 pending placeholder tests (AF-032, AF-034, AF-043, AF-048, AF-050, AF-051, AF-053, AF-056) on each of the 4 projects. Real failures: 0. Each project: 61 passed. Log: `evidence/r6/playwright-r6.log`; report: `evidence/r6/af-report-r6-all-projects.json`.
- Earlier full run (`evidence/r6/playwright-r6-run1.log`): 243 passed; one webkit failure in "correction loop keeps one case and adds a second receipt" (`field-renterName` was empty). Repeated alone on webkit 5 times: 5 passed. Not reproduced in the rerun.

## Homepage regression
- Before fix (`integration/round5` build): `homepage.spec.ts` 32 failed, 4 passed (the primary-action navigation check) — `evidence/r6/homepage-before-fix.log`.
- After fix: 36 passed — `evidence/r6/homepage-after-fix.log`.
- Screenshots: `evidence/r6/before-home-{zh-CN,en,ja,es}.png`, `evidence/r6/after-home-{zh-CN,en,ja,es}.png`, `evidence/r6/after-home-zh-CN-mobile.png`.

## AF-003 review
- Round 5 run `evidence/r5/af003-cross-origin-discovery.json` kept as reference evidence. Status: NOT_RUN until a real assistant client is run against the cross-origin scenarios with the other origin's request log.

## Acceptance
- 49 PASS / 0 FAIL / 0 BLOCKED / 7 NOT_RUN. P0: 49 PASS / 5 NOT_RUN. P1: 2 NOT_RUN. `mvpAccepted=false`.



## Summary
- `pnpm verify`: PASS on `9d6a5f3` (`evidence/r5/verify-r5.log`).
- Full Playwright, all four projects, local `wrangler dev` (127.0.0.1:8787), `A2AFORM_WORKER_LOG` set: **208 passed, 32 failed**. The 32 are the 8 pending placeholder tests (AF-032, AF-034, AF-043, AF-048, AF-050, AF-051, AF-053, AF-056) on each of the 4 projects. Real failures: 0. Each project: 52 passed. Log: `evidence/r5/playwright-r5.log`; report: `evidence/r5/af-report-r5-all-projects.json`.

## Round 5 acceptance runs
- AF-003 `evidence/r5/af003-cross-origin-discovery.json`: PASS. Reference assistant discovery client refused the cross-origin manifest (CROSS_ORIGIN_MANIFEST), the entry redirect to the other origin (ENTRY_REDIRECT_CROSS_ORIGIN) and the manifest redirect to the other origin (CROSS_ORIGIN_REDIRECT); control real form trusted; sends after refusal refused with NO_TRUSTED_ENTRY; other origin received 0 requests during client scenarios; browser returned to the original page. The browser itself followed the entry redirect as a plain navigation GET without cookies, credentials, fields or attachments.
- AF-048 `evidence/r5/af048-environment-separation.json`: PASS. Template-based review with fictional ids; guard refusals recorded per case.
- AF-034 `evidence/r5/af034-same-core-two-deployments.json`: local comparison PASS (9/9 scenarios identical), acceptance kept NOT_RUN (no hosted SaaS tenant).
- AF-050 `evidence/r5/af050-rollback-drill-local.json`: local rehearsal PASS, worker rollback 2206 ms, isolated restore verified in 1831 ms, no data diff; acceptance kept NOT_RUN (staging drill pending).

## Acceptance
- 50 PASS / 0 FAIL / 0 BLOCKED / 6 NOT_RUN. P0: 50 PASS / 4 NOT_RUN. P1: 2 NOT_RUN. `mvpAccepted=false`.

# Test & Verification Report — `integration/round4` Round 4 (2026-12-23)

## Summary
- `pnpm verify`: PASS on `cd119f5`.
- Full Playwright, all four projects, local `wrangler dev` (127.0.0.1:8787): **204 passed, 32 failed**. The 32 are the 8 pending placeholder tests (AF-032, AF-034, AF-043, AF-048, AF-050, AF-051, AF-053, AF-056) on each of the 4 projects. Real failures: 0. Log: `evidence/r4/playwright-r4-final.log`.
- Earlier round 4 full run (`evidence/r4/playwright-r4.log`): 203 passed, 33 failed = 32 placeholders + 1 real failure, `[webkit]` AF-011 expected 200 got 403.

## AF-011 investigation
- Trace of the reproduced failure: delegated read response body `{"code":"CHANNEL_DISABLED","message":"MCP access is disabled for this form."}`.
- Worker log of the original run: `POST /api/v1/admin/forms/relocation/channels` between AF-011 token issue and the failing read.
- Direct reproduction (`evidence/r4/af011-repro-channel-disabled.json`): delegated read 200, disable MCP 200, read 403 `CHANNEL_DISABLED`, re-enable, read 200.
- Running only AF-011 and AF-041 together reproduced failures on all four projects; after isolating AF-041 on its own form, 6 of 6 runs passed 8/8.

## Live local-worker evidence (round 4)
- AF-031 `evidence/r4/af031-out.json`, AF-036 `evidence/r4/af036-out.json`, AF-037 `evidence/r4/af037-out.json` + `af037-other-tenant.json`, AF-041 `evidence/r4/af041-out.json`, AF-046 `evidence/r4/af046-out.json`.
- AF-056 `evidence/r4/af056-load-round4.json`: 20 users x 900 s, query P95 262 ms, save P95 320 ms, precheck P95 312 ms, 0 errors, backlog max 2 final 0, 60/60 notification submissions. Notification latency `evidence/r4/af056-notification-latency-from-d1.txt` (P50 10 s, P95 15 s, max 15 s). Attachment latency `evidence/r4/af056-attachment-latency-from-log.txt` (116 uploads, P95 290 ms). No model provider on the local worker.

## Acceptance
- 48 PASS / 0 FAIL / 0 BLOCKED / 8 NOT_RUN. P0: 48 PASS / 6 NOT_RUN. P1: 2 NOT_RUN. `mvpAccepted=false`.

# Test & Verification Report — `integration/round1` Round 3 (2026-12-23)

## Summary
- `pnpm verify`: PASS (lint, typecheck, build, lane node tests, spec checks).
- Full Playwright, all four projects, fresh local `wrangler dev` on current build `f87cfa7`: 196 passed, 32 unexpected. The 32 are the 8 pending placeholder tests (AF-032, AF-034, AF-043, AF-048, AF-050, AF-051, AF-053, AF-056) on each of the 4 projects. Real failures: 0. Flaky: 0. Report: `/workspace/a2aform-project/evidence/af-report-r3-all-projects.json` (started 2026-12-22T19:44:43Z = 2026-12-23 03:44 CST).
- Per project: chromium 49 passed, webkit 49, mobile-chromium 49, mobile-webkit 49.

## Additional live local-worker evidence
- AF-023: `evidence/af-023-expiry-live.json` — approval 615 s after confirmation -> 410 CONFIRMATION_EXPIRED, case DRAFT, 0 receipts; re-confirm on same caseId -> SUBMITTED.
- AF-025: `evidence/af-025-039-live.json` — version 5 -> 6 once, same-key replay returns same receipt, 1 submission, one outbox event per audience.
- AF-039: `evidence/af-039-agent-confirm.json` — T1 stays TASK_STATE_COMPLETED; T2 new id, same contextId/caseId; 2 receipts.
- AF-042: `evidence/af-042-anonymous-notice.png`.
- AF-047: `evidence/af-047-orphan-live.json` — EICAR 422, exe 415; orphan object removed by scheduled cleanup, referenced receipt file still downloadable.
- AF-056: `evidence/af-056-load-local-rerun.json` — 20 users x 900 s on loopback: query P95 248 ms, save P95 315 ms, precheck P95 296 ms, 0 errors. `queueBacklog` NOT_RUN. First load run failed with 30 x 503 caused by local dev-server reloads during rebuilds, not product errors.

## Outbox / dead letters
- 86 events are DEAD with `NO_RECIPIENT`: created 2026-12-22 18:26-18:45 CST, marked dead 19:44-19:46 CST, before recipient resolution existed (recipients always null). 32 applicant + 54 reviewer events across 36 cases; all 54 reviewer events are on cases without an assignment row.
- After the fix, 568 events that had accumulated while cron was not triggered drained to SENT (1673 SENT total); no PENDING/QUEUED left. No new DEAD events.
- Local `wrangler dev` does not fire cron automatically; scheduled dispatch must be triggered via `/cdn-cgi/local/scheduled`.

## Acceptance
- 40 PASS / 0 FAIL / 0 BLOCKED / 16 NOT_RUN. P0: 40 PASS / 14 NOT_RUN. P1: 2 NOT_RUN. `mvpAccepted=false`.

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
