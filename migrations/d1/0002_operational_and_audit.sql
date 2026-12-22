-- Migration 0002: Operational gaps from schema review
-- Adds: tenant_roles, form_drafts, form_routing_policies, sessions,
-- config_audit_events, retention_policies, cleanup_runs, and additive metadata columns.

CREATE TABLE tenant_roles (
  tenant_id TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('TENANT_ADMIN','FORM_ADMIN','SECURITY_ADMIN')),
  granted_at INTEGER NOT NULL,
  granted_by TEXT NOT NULL,
  PRIMARY KEY (tenant_id, principal_id, role),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES principals(tenant_id, principal_id),
  FOREIGN KEY (tenant_id, granted_by) REFERENCES principals(tenant_id, principal_id)
);

CREATE TABLE form_drafts (
  tenant_id TEXT NOT NULL,
  form_id TEXT NOT NULL,
  draft_version INTEGER NOT NULL DEFAULT 1 CHECK (draft_version >= 1),
  definition_json TEXT NOT NULL CHECK (json_valid(definition_json)),
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, form_id),
  FOREIGN KEY (tenant_id, form_id) REFERENCES forms(tenant_id, form_id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES principals(tenant_id, principal_id)
);

-- Default reviewer & specialist assignment policy required before publishing a form.
-- Both default_reviewer_id and default_specialist_id must hold REVIEWER role on the form
-- so atomic assignment on first submit and specialist takeover always satisfy FK constraints.
CREATE TABLE form_routing_policies (
  tenant_id TEXT NOT NULL,
  form_id TEXT NOT NULL,
  default_reviewer_id TEXT NOT NULL,
  default_specialist_id TEXT NOT NULL,
  reviewer_role TEXT NOT NULL DEFAULT 'REVIEWER' CHECK (reviewer_role = 'REVIEWER'),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, form_id),
  FOREIGN KEY (tenant_id, form_id) REFERENCES forms(tenant_id, form_id),
  FOREIGN KEY (tenant_id, form_id, default_reviewer_id, reviewer_role)
    REFERENCES form_roles(tenant_id, form_id, principal_id, role),
  FOREIGN KEY (tenant_id, form_id, default_specialist_id, reviewer_role)
    REFERENCES form_roles(tenant_id, form_id, principal_id, role)
);

-- Server-side browser sessions and revocation store.
CREATE TABLE sessions (
  tenant_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  csrf_token_hash TEXT NOT NULL,
  auth_level TEXT NOT NULL DEFAULT 'standard' CHECK (auth_level IN ('anonymous','standard','elevated')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  revoked_at INTEGER,
  revoked_reason TEXT,
  PRIMARY KEY (tenant_id, session_id),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES principals(tenant_id, principal_id)
);
CREATE INDEX sessions_principal ON sessions(tenant_id, principal_id, expires_at);
CREATE INDEX sessions_expiry ON sessions(expires_at);

-- Configuration & security audit log (non-case-scoped events: host verification, form publish, role changes).
CREATE TABLE config_audit_events (
  tenant_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  resource_kind TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  action TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json)),
  request_id TEXT,
  occurred_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, event_id),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES principals(tenant_id, principal_id)
);
CREATE INDEX config_audit_lookup ON config_audit_events(tenant_id, resource_kind, resource_id, occurred_at DESC);

-- Per-tenant retention windows (in seconds) for scheduled cleanup jobs.
CREATE TABLE retention_policies (
  tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES tenants(tenant_id),
  draft_ttl_seconds INTEGER NOT NULL DEFAULT 7776000 CHECK (draft_ttl_seconds >= 86400),
  quarantine_upload_ttl_seconds INTEGER NOT NULL DEFAULT 86400 CHECK (quarantine_upload_ttl_seconds >= 300),
  idempotency_ttl_seconds INTEGER NOT NULL DEFAULT 86400 CHECK (idempotency_ttl_seconds = 86400),
  audit_retention_seconds INTEGER NOT NULL DEFAULT 31536000 CHECK (audit_retention_seconds >= 86400),
  updated_at INTEGER NOT NULL
);

CREATE TABLE cleanup_runs (
  run_id TEXT PRIMARY KEY NOT NULL,
  job_kind TEXT NOT NULL CHECK (job_kind IN ('EXPIRE_CONFIRMATIONS','PRUNE_IDEMPOTENCY','PURGE_UPLOADS','PRUNE_SESSIONS','OUTBOX_RECOVER')),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  affected_rows INTEGER NOT NULL DEFAULT 0 CHECK (affected_rows >= 0),
  status TEXT NOT NULL CHECK (status IN ('RUNNING','SUCCEEDED','FAILED')),
  error_message TEXT
);
CREATE INDEX cleanup_runs_kind ON cleanup_runs(job_kind, started_at DESC);

-- Additive columns preserving backward compatibility with 0001 inserts.
ALTER TABLE cases ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE uploads ADD COLUMN sha256 TEXT;
ALTER TABLE uploads ADD COLUMN extracted_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extracted_json));
ALTER TABLE corrections ADD COLUMN originals_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(originals_json));
ALTER TABLE audit_events ADD COLUMN request_id TEXT;
ALTER TABLE audit_events ADD COLUMN detail_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json));
ALTER TABLE outbox ADD COLUMN payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json));
ALTER TABLE outbox ADD COLUMN last_error TEXT;
