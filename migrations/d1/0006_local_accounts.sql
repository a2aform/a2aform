-- Local accounts for offline / self-hosted intranet deployments (AF-032).
-- Passwords are stored only as PBKDF2-SHA256 hashes. The table is inert unless the
-- deployment explicitly sets APP_ENV=selfhosted and LOCAL_ACCOUNTS=true; hosted
-- staging/production never consult it.
CREATE TABLE local_accounts (
  tenant_id TEXT NOT NULL,
  username TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  disabled_at INTEGER,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER,
  last_login_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, username),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES principals(tenant_id, principal_id)
);
CREATE INDEX IF NOT EXISTS local_accounts_by_principal ON local_accounts(tenant_id, principal_id);

-- Per-client failed sign-in throttle (client key = SHA-256 of the connecting address).
CREATE TABLE local_login_throttle (
  tenant_id TEXT NOT NULL,
  client_key TEXT NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL,
  locked_until INTEGER,
  PRIMARY KEY (tenant_id, client_key)
);
