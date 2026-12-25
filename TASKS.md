# A2A Form MVP Task Board & Integration Gaps

## Round 1 Merge Status (`integration/round1`)
| Lane | Branch | Merged SHA | Status |
| --- | --- | --- | --- |
| G00 | `bot/g00` -> `integration/round1` | `25a0a3f` + integration | Merged & wired |
| G01 | `bot/g01` | `77c8930` | Merged; wired as `D1CaseRepository` precheck evaluator |
| G02 | `bot/g02` | `2257c7d` | Merged; mounted on `/auth/*`, `/oauth/*`, `/api/v1/me/grants*`; wired as `AuthResolver` & `OAuthDelegationHook` |
| G03 | `bot/g03` | `ae321fd` | Merged; mounted on `/api/v1/forms/*`, `/api/v1/cases/*`, `/api/v1/confirmations/*` |
| G04 | `bot/g04` | `9e23975` | Merged; `ApplicantApp` mounted in `apps/web/src/router.tsx` with real HTTP `ApplicantClient` |
| G05 | `bot/g05` | `b6c5a10` | Merged; mounted on `/api/v1/admin/*`, `/api/v1/staff/*`; added 15 operations to `contracts/openapi.yaml` |
| G06 | `bot/g06` | `a7b2f87` | Merged; mounted on `/mcp`, `/a2a`, `/.well-known/agent-card.json`, `/.well-known/oauth-protected-resource` |
| G07 | `bot/g07` | `a92ed68` | Merged; wired into Worker `queue()` (notify + DLQ) and `scheduled()` |
| G08 | `bot/g08` | `4cd01e6` | Merged; `@playwright/test` installed; `pnpm test:e2e`, `pnpm smoke`, `pnpm test:load` wired |

## Schema Gaps for G03 (Migration `0003`)

### Already Covered by G03 Migration `0002_operational_and_audit.sql`
- `uploads.sha256` — **COVERED** (`ALTER TABLE uploads ADD COLUMN sha256 TEXT;` in `0002`)
- `form_drafts` (`tenant_id, form_id, draft_version, definition_json, updated_by, updated_at`) — **COVERED** in `0002` (satisfies G05 draft + draftRevision storage)
- `form_routing_policies` (`default_reviewer_id, default_specialist_id`) — **COVERED** in `0002`
- `sessions` (`tenant_id, session_id, principal_id, csrf_token_hash, auth_level, created_at, expires_at, revoked_at, revoked_reason`) — **COVERED** in `0002`
- `outbox.payload_json` and `outbox.last_error` — **COVERED** in `0002`

### Schema Gaps Resolved in Round 2 by Migration `0003_runtime_persistence.sql` (Complete)
1. **G07 Outbox Delivery Tracking**: `outbox` still lacks columns (or a companion `outbox_delivery_journal` table) for:
   - `delivery_state` / unknown-delivery pending reconciliation state
   - `suppression_reason` (when obsolete notifications are suppressed before send)
   - `dead_letter_reason`
   - `replay_operator` (manual DLQ replay actor audit)
   - `queued_at` (timestamp for stale-queued recovery)
2. **G02 Identity & OAuth Persistence**: `sessions` exists in `0002`, and `agent_grants`/`tenant_hosts` exist in `0001`, but G02 still needs D1 tables for:
   - OIDC PKCE transaction state/nonce/code_verifier (`oidc_transactions`)
   - OAuth authorization codes (`oauth_authorization_codes`)
   - OAuth access/refresh token hashes (`oauth_access_tokens`)
   - Custom domain DNS TXT verification tokens/challenges (`tenant_hosts.verification_token`, `verified_at`, `https_enabled`)
3. **G06 A2A Task Persistence**: `A2AFormProtocolServer` currently stores A2A tasks in memory per Worker isolate; needs a D1 `a2a_tasks` table keyed by `(tenant_id, task_id)` to survive isolate restarts and prevent stale task resurrection across isolates.

## Remaining Runtime Integration Gaps (Round 2)
- **G02 -> D1**: Replace `InMemoryIdentityStore` in `apps/worker/src/wiring.ts` with a D1-backed `IdentityStore`.
- **G05 -> D1 & Web UI**: Replace `MemoryStaffStore` with a D1-backed `StaffStore` (using `form_drafts` and `reviewer_submissions`), wire `SubmissionFileReader` to G07's `R2ObjectStore`/`readAttachment`, and mount React staff/admin views in `apps/web/src/router.tsx` (G05's current `apps/web/src/staff/` is Node SSR HTML using `node:fs`).
- **G07 -> D1 & R2**: Replace `MemoryOutboxStore` and `MemoryUploadMetadata` in `wiring.ts` with D1-backed stores, and wire `createCasesRouter`'s `AttachmentIngress` to G07's upload/scan/R2 pipeline.
- **G08 E2E Auth Hook**: Provide local Playwright storageState seeding (`E2E_AUTH_DIR`) and seed script for local `wrangler dev` D1 so all 56 acceptance cases can run end-to-end against the real Worker.

## Round 3 Status (2026-12-23)
| Item | Status |
| --- | --- |
| `pnpm verify` | PASS |
| Full Playwright, 4 projects | 196 passed; 32 pending-placeholder failures; 0 real failures |
| Acceptance results | 40 PASS / 16 NOT_RUN / 0 FAIL / 0 BLOCKED (P0 40 PASS / 14 NOT_RUN) |
| AF-006 / correction-loop staff queue timeouts | Fixed (pagination, newest first, batched inbox) |
| Outbox notification delivery on local worker | Fixed (recipient directory, local stub, kind mapping) |
| Orphan cleanup prefix (AF-047) | Fixed |
| Anonymous notice + local WebKit anonymous cookie (AF-042) | Fixed |
| Precheck vs in-flight upload race | Fixed |

### Still open
- NOT_RUN: AF-003 (assistant client), AF-008 (partial), AF-031 (live mail outage/retry), AF-032 (P1 offline), AF-034 (OSS vs SaaS same SHA), AF-036 (no product extraction-correction path), AF-037 (no domain binding route; staging), AF-041 (unconfigured channel publish failure not exercised), AF-043 (customer Cloudflare account), AF-046 (live queue duplicate/DLQ), AF-048, AF-050, AF-051, AF-052 (request log records attachment paths and confirmation URLs), AF-053 (P1), AF-056 (queue backlog check NOT_RUN).
- 86 historical outbox events are DEAD with `NO_RECIPIENT` from before the recipient fix; decide whether to replay them.
- Pending placeholder tests remain in `tests/e2e/specs/pending-cases.spec.ts` and fail explicitly as NOT_RUN.

## Round 4 Status (2026-12-23, `integration/round4`, tested `cd119f5`)
| Item | Status |
| --- | --- |
| `pnpm verify` | PASS |
| Full Playwright, 4 projects | 204 passed; 32 pending-placeholder failures; 0 real failures |
| AF-011 webkit 403 | Root cause: parallel AF-041 disabled MCP on shared `relocation` form (`CHANNEL_DISABLED`); AF-041 moved to a dedicated form |
| AF-056 load 20 x 900 s | PASS (0 errors; query P95 262 ms, save 320 ms, precheck 312 ms; backlog max 2 final 0) |
| Acceptance results | 48 PASS / 8 NOT_RUN / 0 FAIL / 0 BLOCKED (P0 48 PASS / 6 NOT_RUN) |

### Still open
- NOT_RUN: AF-003 (assistant client cross-origin manifest behavior), AF-032 (P1 offline), AF-034 (OSS vs SaaS same SHA), AF-043 (customer Cloudflare account), AF-048 (staging/production separation), AF-050 (rollback drill), AF-051 (real assistant install/resume), AF-053 (P1 external domain).
- 87 outbox events are DEAD in local D1 (86 historical `NO_RECIPIENT` plus one later dead event); decide whether to replay them.
- Staging deployment and staging acceptance not started.

## Round 5 Status (2026-12-23, `integration/round5`, tested `9d6a5f3`)
| Item | Status |
| --- | --- |
| `pnpm verify` | PASS |
| Full Playwright, 4 projects | 208 passed; 32 pending-placeholder failures; 0 real failures |
| AF-003 | PASS with repository reference assistant discovery client; branded assistants not tested |
| AF-048 | PASS for template configuration review and release guard; real resources unchecked |
| AF-034 | NOT_RUN; local self-hosted vs SaaS-style comparison identical |
| AF-050 | NOT_RUN; local rollback drill rehearsal passed |
| Acceptance results | 50 PASS / 6 NOT_RUN / 0 FAIL / 0 BLOCKED (P0 50 PASS / 4 NOT_RUN) |

### Still open
- NOT_RUN: AF-032 (P1 offline), AF-034 (hosted SaaS tenant vs self-hosted on staging), AF-043 (customer Cloudflare account), AF-050 (staging rollback drill), AF-051 (real assistant install/resume), AF-053 (P1 external domain).
- Staging deployment and staging acceptance are handled separately.

## Round 6 Status (2026-12-23, `integration/round6`, tested `dd128cb`)
| Item | Status |
| --- | --- |
| `pnpm verify` | PASS |
| Full Playwright, 4 projects | 244 passed; 32 pending-placeholder failures; 0 real failures |
| AF-003 | NOT_RUN; round 5 run kept as reference evidence; real assistant client run needed |
| Homepage duplicate navigation and default styling | Fixed, regression tests added (local only, not deployed) |
| README | Updated to describe the working web app and Worker |
| Acceptance results | 49 PASS / 7 NOT_RUN / 0 FAIL / 0 BLOCKED (P0 49 PASS / 5 NOT_RUN) |

### Still open
- NOT_RUN: AF-003 (real assistant client cross-origin run), AF-032 (P1 offline), AF-034 (hosted SaaS tenant vs self-hosted on staging), AF-043 (customer Cloudflare account), AF-050 (staging rollback drill), AF-051 (real assistant install/resume), AF-053 (P1 external domain).

## Round 13 Status (2026-12-23, `docs/cost-acceptance-r13`, based on `integration/round9` 74a8128)
| Item | Status |
| --- | --- |
| Cost estimate amounts | Done: official prices checked 2026-12-23, sources cited, scenarios computed |
| AF-032 offline deployment | NOT_RUN: local drill passes on loopback with test login; no local accounts, no offline release package |
| AF-053 customer domain | NOT_RUN: local simulated drill passes; no real DNS/certificate verifier, no customer-domain login |
| AF-003 / AF-051 real assistant | NOT_RUN: LLM-driven MCP client evidence recorded; approved assistant still needed |
| AF-034 / AF-043 / AF-050 | NOT_RUN: deployed self-hosted instance, separate customer Cloudflare account, and R2 still missing |
| Acceptance results | 49 PASS / 7 NOT_RUN |

## Rounds 20–23 Status (2026-12-25, `integration/round23`, tested `d0d4423`)
| Item | Status |
| --- | --- |
| Repeated groups slice 1 (PR #46, round 20) | Completed, deployed with round 20 |
| Repeated groups slice 2 (PR #48, round 21) | Completed, deployed with round 21 |
| Repeated groups slice 3, MCP/A2A (PR #51, round 22) | Completed, deployed with round 22; Copy-to-AI paste for groups still not enabled |
| Repeated groups slice 4, item-scoped corrections (PR #54, round 23) | Completed, deployed with round 23; three leftovers from round 21 fixed |
| Repeated groups slice 5, attachments in groups (PR #55, round 23) | Completed, deployed with round 23 |
| Lost-fill WebKit e2e fix (PR #52, round 22) | Completed (test-only) |
| `pnpm verify` on `d0d4423` | PASS (182/182 lane tests) |
| Full Playwright, 4 projects, on `d0d4423` | 392 passed; 0 real failures; 32 NOT_RUN placeholders |
| Staging | Round 23 `d0d4423`, Worker `02c314f8`, rollback `66084285` |
| R2 file storage on staging | Not available: `/readyz` 503, uploads 503 `FILE_STORAGE_UNAVAILABLE` |
| PostgreSQL and RustFS/S3 backends | Not implemented; runtime is Cloudflare Workers with D1 and R2 |
| Acceptance results | 49 PASS / 7 NOT_RUN |

### Still open
- NOT_RUN: AF-003, AF-032, AF-034, AF-043, AF-050, AF-051, AF-053.
- Repeated groups slices 4 and 5 could not be checked end to end on staging: no published staging form has a group field, and staging has no R2.
