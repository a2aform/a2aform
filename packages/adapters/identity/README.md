# `@a2aform/adapter-identity` · G02 Identity, Authorization & Tenant Security

`packages/adapters/identity/` (paired with `apps/worker/src/identity/` and `apps/web/src/identity/`) implements A2A Form's production identity, RBAC+ABAC resource authorization, AI least-privilege delegation, trusted user confirmation challenge, self-hosted outbound contribution boundary, and multi-tenant isolation layer.

## 1. Unified Identity Object Model (`src/models.ts`)

Exported domain objects aligned with frozen `@a2aform/contracts`:

- `UserIdentity`, `OrganizationIdentity`, `AgentIdentity`, `ServiceIdentity`, `TenantIdentity`
- `Session`, `Membership`, `Role` (`EXTENDED_ROLES`, 13 roles), `Permission` (`CATALOG_PERMISSIONS`, 25 permissions)
- `Delegation` (extends `AgentDelegationGrant`), `Consent`, `AuthorizationGrant`
- `ConfirmationChallenge`, `AuditEvent`
- `OrganizationContextSwitcher`: allows one `UserIdentity` to hold multiple organization `Membership` records while strictly isolating active tenant sessions, effective roles/permissions, and `TenantScopedCache` namespaces on every organization switch (session rotation + prior session revocation + prior org cache invalidation).

## 2. A2A ID Specification & Proof Verifier (`src/a2a-id.ts`)

- **Canonical format**: `a2a://<issuer-host>/<kind>/<local-id>` (`kind ∈ {assistant, service, organization, agent}`).
- **Interoperable DID format**: `did:web:<issuer-host>:<kind>:<local-id>` normalized into the same `A2AIdDescriptor`.
- **Decentralized / No Mandatory SaaS Account**: self-hosted instances and independent assistants issue and verify keys from their own HTTPS domain (`{issuerOrigin}/.well-known/a2a-identity.json`).
- **Standard Web Crypto Only**: `ES256` (ECDSA P-256) and `RS256` (RSASSA-PKCS1-v1_5 + SHA-256) with audience binding, expiry, clock-skew guard, and nonce replay prevention.
- **Six-Layer Capability Boundary (`assertA2AIdBoundary`)**:
  1. `identifier` (A2A ID alone)
  2. `login_credential` (OIDC / Passkey / Enterprise SSO / Self-hosted IdP)
  3. `identity_proof` (Web Crypto signed A2A proof)
  4. `user_consent` (explicit versioned `Consent`)
  5. `agent_delegation` (scoped, expiring, revocable `Delegation`)
  6. `official_intake_authority` (verified org `official_instance` + `officialIntakeAuthorized: true`)

  **Invariant**: Presenting an A2A ID — or even a cryptographically valid A2A ID proof — **never** reads user profile/application data or bypasses authentication and explicit delegation (`403 A2A_ID_INSUFFICIENT`).

## 3. Authentication Providers: Real Protocols vs. Controlled Test Doubles (`src/auth-providers.ts`)

| Provider | Method | Kind | Production Ready | External Service Connected | Notes |
| --- | --- | --- | --- | --- | --- |
| OpenID Connect (`OidcAuthService` + `RemoteOidcTokenVerifier`) | `oidc` | `real_protocol` | Yes (fail-closed until tenant configures IdP) | No external IdP wired in repo | Real Discovery, JWKS RS256/ES256, PKCE S256, state/nonce |
| OAuth 2.1 Authorization Code + PKCE (`OAuthGrantService` + `oauth-endpoints.ts`) | `oauth2_pkce` | `real_protocol` | Yes | Self-contained | RFC 8414/9728/7591, PKCE S256, SHA-256 hashed opaque `a2a_at_*` tokens |
| Enterprise SSO (`EnterpriseSsoProviderAdapter`) | `enterprise_sso` | `real_protocol` | Yes (fail-closed until tenant configures IdP) | No third-party brand IdP wired | Enforces tenant issuer allowlist, verified email domain, MFA `amr`, tenant-scoped role mapping (blocks `PLATFORM_MODERATOR` escalation) |
| Self-Hosted Identity Service | `self_hosted_idp` | `real_protocol` | Yes | Institution-managed | Supports independent self-hosted OIDC / intranet accounts without SaaS cloud login |
| Passkey / WebAuthn (`PasskeyWebAuthnService`) | `passkey_webauthn` | `real_protocol` | Yes | Browser WebAuthn API | Real 32-byte challenge, origin/`rpIdHash`/UP/UV/monotonic `signCount` & Web Crypto ES256/RS256 assertion verification; unit tests use `ControlledWebAuthnTestAuthenticator` |
| Email Magic Link (`MagicLinkAuthService`) | `magic_link` | `controlled_test_double` | No (defaults to `DisabledMagicLinkTransport` 503) | Never sends real email | Local `InMemoryMagicLinkTransport` test double only; SHA-256 hashed single-use tenant-bound tokens |
| Local Dev Test Identity (`LocalDevIdentityProvider`) | `local_dev` | `controlled_test_double` | **Hard-blocked (`403 LOCAL_DEV_IDENTITY_FORBIDDEN`)** | None | Strictly gated by `assertLocalDevIdentityAllowed`: requires `APP_ENV === "local"` **AND** loopback host (`localhost`/`127.0.0.1`/`::1`) |

## 4. 13-Role RBAC + 25-Permission Resource-Level ABAC Matrix (`src/rbac-abac.ts`)

Default-deny `AuthorizationEngine` enforces all 13 `EXTENDED_ROLES` and 25 `CATALOG_PERMISSIONS`:

- **Anonymous Public Access (`EX-03`)**: `ANONYMOUS` may execute `catalog.read` and `catalog.download` on `public` + `PUBLISHED` items whose license allows redistribution/template reuse without any cloud account. `index_only` and `practice_only` items reject `catalog.download` with `403 LICENSE_RESTRICTED`.
- **Visibility Isolation (`TH-008`)**: `private`, `members`, `organization`, and `PENDING_REVIEW` templates are excluded from public catalog and external reads.
- **Author & Multi-Org Intake Isolation (`TH-009`, `EX-12`)**: template authors and contributors never gain access to `formal_application` drafts, submissions, or attachments created from their templates (`403 AUTHOR_NO_INTAKE_ACCESS`). Two organizations reusing the same template stay strictly isolated by `tenantId` (`403 TENANT_ISOLATION_VIOLATION`).
- **Zero Self-Review & Revision Fencing (`EX-10`)**: contributors can never review their own contribution even if holding `REVIEWER` / `PLATFORM_MODERATOR` (`403 SELF_REVIEW_FORBIDDEN`). Decisions referencing stale revisions fail with `409 REVISION_CONFLICT`.
- **Platform Moderator Isolation (`EX-12`)**: `PLATFORM_MODERATOR` moderates public contributions/templates and moderation audits, and is unconditionally blocked from formal application drafts, answers, and business attachments (`403 MODERATOR_NO_INTAKE_ACCESS`).
- **Simulation / Index-Only Boundary (`EX-15`, `TH-005`)**: formal confirm/submit/amend/review on `simulation_practice`, `public_index`, or `officialIntakeAuthorized === false` resources fail with `403 SIMULATION_ONLY` / `403 OFFICIAL_INTAKE_NOT_AUTHORIZED`.

## 5. AI Least-Privilege Delegation (`src/delegation.ts`)

- Binds `subject`, `agent`, `audience`, `tenant`, specific non-wildcard `resource`, `allowedActions`, `allowedFields`, `issuedAt`, `expiresAt`, `revokedAt`, `consentVersion`, and `consentId`.
- **Delegatable actions only**: `catalog.read`, `form.read`, `draft.read`, `draft.write`, `attachment.upload` (explicitly allowlisted fields only), `submission.prepare`, `submission.status`.
- **Hard-forbidden by default**: `submission.submit`, `submission.confirm`, `submission.amend`, signing declarations, `contribution.*`, `template.publish`, `template.export`, reading full user profile, cross-resource/cross-tenant/cross-audience calls, uploading unauthorized files, and converting `simulation_practice` into `formal_application`.
- Immediate revocation via the owning user's trusted web session (`revokeDelegation`).

## 6. Trusted User Confirmation Challenge (`src/confirmation.ts`)

- `ConfirmationChallengeService` computes canonical SHA-256 digests (`fieldsDigest`, `attachmentsDigest`, `payloadDigest`) over recipient organization, form name, template version, application version, exact field values, attachment manifest/hashes, data purpose, declarations, and `userId`.
- Mutating any field, attachment, or version immediately invalidates the challenge (`409 CONFIRMATION_INVALIDATED`).
- Enforces single-use, idempotent replay on identical `Idempotency-Key`, atomic per-challenge mutual exclusion against concurrent double confirmation, expiry (`410 CONFIRMATION_EXPIRED`), and revocation (`409 CONFIRMATION_INVALIDATED`).
- Hard-rejects AI agent calls (`403 WEB_SESSION_REQUIRED`) and caller-spoofed `confirmed: true` shortcuts (`403 SPOOFED_CONFIRMATION_REJECTED`).

## 7. Self-Hosted Outbound Contribution Boundary, Anti-Spoofing & Redaction (`src/contribution-boundary.ts`, `src/tenant-isolation.ts`, `src/redaction.ts`)

- **Outbound Contribution (`EX-08`, `EX-09`)**: `buildSanitizedContributionPreview` strips all private/tenant/credential/default-answer keys; canceling preview sends strictly 0 requests (`sendConfirmedOutboundContribution`); confirmed uploads use short-lived, revocable, audience-bound `a2a_ctb_*` tokens (`ContributionTokenService`) with `credentials: "omit"` and `assertSafeOutboundContributionRequest` blocking cookies, DB URLs, and secrets.
- **Anti-Spoofing & Cache Isolation (`AF-044`)**: `detectSpoofedIdentityClaims`, `assertNoSpoofedBodyClaims`, and `TenantScopedCache` prevent untrusted `userId`/`tenantId`/`role`/`permissions`/`confirmed` claims and cross-tenant cache poisoning.
- **Sensitive Field Classification & Redaction (`AF-052`)**: covers all 10 `SENSITIVE_FIELD_CATEGORIES` (`none`, `identity`, `tax`, `asset`, `medical`, `bank`, `address`, `family`, `id_image`, `signature`); `SecurityAuditTrail` redacts tokens, cookies, IDs, SSNs, cards, IBANs, full answers, and binary payloads before writing any `AuditEvent`.

## 8. Running Tests

```bash
node --test packages/adapters/identity/test/*.test.ts apps/worker/src/identity/*.test.ts apps/web/src/identity/*.test.ts
pnpm verify
```
