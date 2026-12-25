# G02 Handoff · Identity, Authorization & Tenant Security

- **Lane**: `G02`
- **Branch**: `catalog/g02`
- **Base SHA (`FROZEN_SHA`)**: `185327e92c7908452b94952fd769dd78a0e362cf`
- **Write Boundary**: `packages/adapters/identity/`, `apps/worker/src/identity/`, `apps/web/src/identity/` (100% compliant with `plan/lanes.json`)

## 1. Downstream Integration Entry Points

### G00-B (Main Worker Wiring & Web Router Mounts)
- **Worker Identity SubRouter**:
  - Import `createG02IdentitySubRouter`, `handleExtendedIdentityRoutes`, `createCatalogAuthorizationGuard`, `createAgentDelegationGuard` from `apps/worker/src/identity/index.ts`.
  - Wire `createG02IdentitySubRouter(deps)` into `WorkerDeps.identityRoutes` (preserves 100% of legacy `/auth/*`, `/oauth/*`, `/.well-known/oauth-*`, `/api/v1/me`, `/api/v1/me/grants*` routes plus new extended routes).
  - Pass `appEnv: env.APP_ENV` and keep `allowLocalDevLogin` strictly `false` outside local loopback dev (`assertLocalDevIdentityAllowed` double-enforces fail-closed protection).
  - Expose extended routes in `apps/worker/src/router.ts` during G00-B integration:
    - `/api/v1/identity/providers`
    - `/api/v1/me/organizations/switch`
    - `/api/v1/me/delegations*`
    - `/api/v1/confirmations/challenges*`
    - `/api/v1/contributions/outbound-preview`
    - `/api/v1/contributions/outbound-tokens*`
- **Web AppRouter Mounts**:
  - Import `G02IdentityMounts` (`{ AuthPage, GrantsPage }`) plus `OrganizationSwitcherPanel`, `ConfirmationSummaryCard`, `OutboundContributionConsentCard`, and `WebIdentityConsoleClient` from `apps/web/src/identity/index.ts`.
  - Spread `...G02IdentityMounts` into `<AppRouter mounts={...} />`.

### G03 (Catalog, D1 Persistence & Contributions)
- Call `createCatalogAuthorizationGuard(deps)` before serving:
  - `GET /api/v1/catalog` & `/api/v1/catalog/{id}` (`permission: "catalog.read"`, anonymous allowed for `public` + `PUBLISHED`)
  - `GET /api/v1/catalog/{id}/versions/{version}/download` (`permission: "catalog.download"`, anonymous allowed ONLY when license permits reuse/redistribution; rejects `index_only` / `practice_only` with `403 LICENSE_RESTRICTED`)
  - `POST /api/v1/contributions`, `POST /api/v1/contributions/{id}/revisions`, `POST /api/v1/contributions/{id}/withdraw` (`contribution.create` / `contribution.update` / `contribution.withdraw` — accepts trusted WEB session OR short-lived `a2a_ctb_*` outbound token)
  - `POST /api/v1/reviews/{id}/decisions` (`contribution.review` — enforces `403 SELF_REVIEW_FORBIDDEN` and `409 REVISION_CONFLICT`)
- Store persistent multi-org `Membership`, `Delegation`, `Consent`, `ConfirmationChallenge`, `OutboundContributionTokenRecord`, and redacted `AuditEvent` records via D1 adapters implementing `MultiOrgDirectory`, `DelegationStore`, `ConfirmationChallengeStore`, `OutboundContributionTokenStore`, and `SecurityAuditSink`.

### G04 (Template Center & Applicant UX)
- Mount `ConfirmationSummaryCard` on `/confirm/:confirmationId` to display recipient org, form name, template version, application version, masked field summary, attachment manifest, data purpose, declarations, and SHA-256 digest.
- Use `buildAuthPageViewModel` / `AuthPage` so public catalog browsing and licensed blank downloads clearly advertise no cloud account required (`noCloudAccountNote`), and local dev login never renders outside local loopback.
- Use `OrganizationSwitcherPanel` in workspace/account header to switch organizations cleanly with session rotation & cache reset.

### G05 (Form Builder, Contributions & Review Workbench)
- Call `buildSanitizedContributionPreview` + `OutboundContributionConsentCard` before any self-hosted -> SaaS outbound contribution; canceling preview sends 0 requests.
- Enforce `template.export` (`TENANT_ADMIN` / `FORM_MANAGER`) before exporting organization-owned templates.
- Keep `INTAKE_STAFF` (assigned same-tenant formal submissions) strictly separated from `REVIEWER` / `PLATFORM_MODERATOR` (public template/contribution moderation) via `AuthorizationEngine`.

### G06 (MCP / A2A Interoperability)
- Call `createAgentDelegationGuard(deps)` on `/mcp` and `/a2a` tool/task handlers.
- Verify optional A2A caller proofs via `A2AIdProofVerifier` while enforcing `assertA2AIdBoundary` so A2A ID / proof alone never bypasses user `Delegation` (`403 A2A_ID_INSUFFICIENT`).
- Reject formal submission, declaration signing, template publishing/contribution, full profile reads, and `simulation_practice -> formal_application` conversion via `DelegationService.verifyDelegationAccess` + `assertAgentOperationAllowed`.

### G07 (Distribution Packages, Offline Sync & File Security)
- Use `createCatalogAuthorizationGuard` (`catalog.download`) to enforce license-gated anonymous download and `410 RESOURCE_REVOKED` blocking for tombstoned versions.
- Use `redactSensitiveObject` / `SecurityAuditTrail` before writing queue/notification/file-scan audit logs so raw file bytes, signed R2 URLs, and PII never leak.

### G08 (Independent QA & Acceptance)
- All G02 unit & Worker/Web route tests live in:
  - `packages/adapters/identity/test/g02-authorization-and-security.test.ts` (plus 4 legacy AF/OIDC/Domain suites)
  - `apps/worker/src/identity/authorization-hooks.test.ts` (plus 3 legacy Worker OAuth/Routes suites)
  - `apps/web/src/identity/identity-console.test.ts` (plus legacy `identity.test.ts`)
- Covers **AF-002, AF-003, AF-011, AF-012, AF-013, AF-022, AF-024, AF-037, AF-042, AF-044, AF-052**, **TH-008, TH-009**, and **EX-03, EX-08, EX-09, EX-10, EX-12, EX-15**.

## 2. External Identity & Infrastructure Services Not Yet Connected (Honest Readiness Disclosure)

The following external services are **NOT connected** in this open-source repository (all fail closed by default and require deployment-time configuration in staging/production):

1. **External OIDC / Enterprise SSO Identity Providers** (e.g., Okta, Microsoft Entra ID, Auth0, Keycloak, Google Workspace): protocol verification (`RemoteOidcTokenVerifier`, `EnterpriseSsoProviderAdapter`) is implemented and tested against signed RS256/ES256 test fixtures, but no third-party brand IdP tenant credentials are connected.
2. **Real Transactional Email Delivery for Magic Links**: `MagicLinkAuthService` defaults to `DisabledMagicLinkTransport` (503) and uses `InMemoryMagicLinkTransport` only in local/unit tests; no SMTP/Resend/Postmark/SES service is configured or called.
3. **Browser Hardware Passkey / WebAuthn Ceremonies in Live Browsers**: `PasskeyWebAuthnService` implements real Web Crypto ES256/RS256 assertion verification and is verified using `ControlledWebAuthnTestAuthenticator`; real browser `navigator.credentials.get()` E2E verification requires G08 Playwright / staging HTTPS testing.
4. **D1 Durable Backing for New G02 Stores**: In-memory reference stores (`InMemoryMultiOrgDirectory`, `InMemoryDelegationStore`, `InMemoryConfirmationChallengeStore`, `InMemoryOutboundContributionTokenStore`) are provided in `packages/adapters/identity/`; durable D1 tables/migrations are owned exclusively by G03 (`migrations/d1/`).
5. **Cloudflare for SaaS / Live DNS-over-HTTPS / Staging Deployment**: Tested with mocked HTTP/DoH fetchers; real zone & certificate tests require authorized staging credentials (G08-C).
