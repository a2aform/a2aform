-- Migration 0004: Dynamically registered OAuth clients (RFC 7591) for generic MCP assistants.
-- Public clients only (token_endpoint_auth_method = none). Stores no secrets.
CREATE TABLE IF NOT EXISTS oauth_clients (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  client_uri TEXT,
  redirect_uris_json TEXT NOT NULL CHECK (json_valid(redirect_uris_json)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, client_id)
);
CREATE INDEX IF NOT EXISTS oauth_clients_created ON oauth_clients(tenant_id, created_at);
