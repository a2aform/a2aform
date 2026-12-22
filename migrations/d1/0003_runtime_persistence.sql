-- Migration 0003: Runtime persistence for G02 identity/OAuth, G05 staff idempotency,
-- G06 A2A task state, and G07 outbox delivery journal/tracking columns.

-- G02: Custom domain DNS verification & HTTPS readiness
ALTER TABLE tenant_hosts ADD COLUMN verification_token TEXT;
ALTER TABLE tenant_hosts ADD COLUMN https_enabled INTEGER NOT NULL DEFAULT 1 CHECK (https_enabled IN (0,1));

-- G02: Principal kind & session metadata
ALTER TABLE principals ADD COLUMN kind TEXT NOT NULL DEFAULT 'USER' CHECK (kind IN ('USER','ANONYMOUS','SYSTEM'));
ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'USER' CHECK (kind IN ('USER','ANONYMOUS'));
ALTER TABLE sessions ADD COLUMN rotated_from TEXT;
ALTER TABLE sessions ADD COLUMN anonymous_form_slug TEXT;

-- G02: OIDC provider config & PKCE transaction store
CREATE TABLE oidc_providers (
  tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES tenants(tenant_id),
  issuer TEXT NOT NULL,
  client_id TEXT NOT NULL,
  authorization_endpoint TEXT NOT NULL,
  token_endpoint TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1))
);

CREATE TABLE oidc_transactions (
  state TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  nonce TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  return_to TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);
CREATE INDEX oidc_transactions_expiry ON oidc_transactions(expires_at);

-- G02: OAuth authorization codes & access tokens
CREATE TABLE oauth_authorization_codes (
  code TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  applicant_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  form_id TEXT NOT NULL,
  form_slug TEXT NOT NULL,
  scopes_json TEXT NOT NULL CHECK (json_valid(scopes_json)),
  allowed_fields_json TEXT CHECK (allowed_fields_json IS NULL OR json_valid(allowed_fields_json)),
  code_challenge TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  FOREIGN KEY (tenant_id, applicant_id) REFERENCES principals(tenant_id, principal_id)
);
CREATE INDEX oauth_codes_expiry ON oauth_authorization_codes(expires_at);

CREATE TABLE oauth_access_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  FOREIGN KEY (tenant_id, grant_id) REFERENCES agent_grants(tenant_id, grant_id)
);
CREATE INDEX oauth_tokens_grant ON oauth_access_tokens(tenant_id, grant_id);

-- G05: Admin/staff idempotency store (supports non-case-scoped admin writes)
CREATE TABLE staff_idempotency (
  scope TEXT PRIMARY KEY NOT NULL,
  fingerprint TEXT NOT NULL,
  status INTEGER NOT NULL,
  body_json TEXT NOT NULL CHECK (json_valid(body_json)),
  expires_at INTEGER NOT NULL
);
CREATE INDEX staff_idem_expiry ON staff_idempotency(expires_at);

-- G06: A2A v1.0.1 task persistence across Worker isolates
CREATE TABLE a2a_tasks (
  task_id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  context_id TEXT NOT NULL,
  principal_id TEXT,
  case_id TEXT,
  state TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX a2a_tasks_tenant_ctx ON a2a_tasks(tenant_id, context_id, updated_at DESC);

-- G07: Outbox delivery tracking columns & journal
ALTER TABLE outbox ADD COLUMN delivery_state TEXT;
ALTER TABLE outbox ADD COLUMN suppression_reason TEXT;
ALTER TABLE outbox ADD COLUMN dead_letter_reason TEXT;
ALTER TABLE outbox ADD COLUMN replay_operator TEXT;
ALTER TABLE outbox ADD COLUMN queued_at INTEGER;

CREATE TABLE outbox_delivery_journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('SENT','FAILED','UNKNOWN','SUPPRESSED','DEAD','REPLAYED','RECONCILED')),
  detail TEXT,
  operator_id TEXT,
  occurred_at INTEGER NOT NULL
);
CREATE INDEX outbox_journal_lookup ON outbox_delivery_journal(tenant_id, event_id, id DESC);
