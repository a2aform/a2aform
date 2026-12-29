-- Optional invite login. UTC Unix milliseconds, matching the identity/session clock.
-- The issuer creates a 256-bit code offline. Only its SHA-256 digest enters D1.
CREATE TABLE login_invites (
  tenant_id TEXT NOT NULL,
  code_hash TEXT NOT NULL CHECK (length(code_hash) = 64 AND code_hash NOT GLOB '*[^0-9a-f]*'),
  principal_id TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > issued_at AND expires_at <= issued_at + 86400000),
  used_at INTEGER,
  revoked_at INTEGER,
  PRIMARY KEY (tenant_id, code_hash),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES principals(tenant_id, principal_id)
);
CREATE INDEX login_invites_principal ON login_invites (tenant_id, principal_id, expires_at);

-- Short-lived per-tenant counters. Never store the connecting address.
CREATE TABLE invite_login_limits (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  client_hash TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  attempts INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, client_hash)
);
CREATE INDEX invite_login_limits_expiry ON invite_login_limits (window_start);
