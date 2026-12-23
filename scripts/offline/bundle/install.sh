#!/usr/bin/env bash
# First-time setup on the intranet machine: creates the local database, applies all D1
# migrations, optionally loads the fictional demo organization, and registers intranet hosts.
#
#   ./install.sh [--demo-seed] [--host <hostname-or-ip>]... [--tenant <tenant-id>]
#
# Safe to re-run: migrations already applied are skipped; hosts are upserted.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
[ -n "$NODE_BIN" ] || { echo "Node.js 22+ is required (no bundled runtime found)." >&2; exit 1; }
DEMO=0; HOSTS=(); TENANT="t_qingyu"
while [ $# -gt 0 ]; do
  case "$1" in
    --demo-seed) DEMO=1; shift ;;
    --host) HOSTS+=("$2"); shift 2 ;;
    --tenant) TENANT="$2"; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
mkdir -p "$DATA_DIR" "$RUN_DIR" "$LOG_DIR"
cd "$BUNDLE_DIR"
echo "==> Applying D1 migrations to $DATA_DIR"
"$NODE_BIN" "$WRANGLER_JS" d1 migrations apply "$DB_NAME" --local --config "$CONFIG" --persist-to "$DATA_DIR" >"$LOG_DIR/install-migrations.log" 2>&1 || { cat "$LOG_DIR/install-migrations.log" >&2; exit 1; }
if [ "$DEMO" = "1" ]; then
  echo "==> Loading fictional demo organization (seed/demo-seed.sql)"
  "$NODE_BIN" "$WRANGLER_JS" d1 execute "$DB_NAME" --local --config "$CONFIG" --persist-to "$DATA_DIR" --file "$BUNDLE_DIR/seed/demo-seed.sql" >"$LOG_DIR/install-seed.log" 2>&1 || { cat "$LOG_DIR/install-seed.log" >&2; exit 1; }
fi
for h in "${HOSTS[@]+"${HOSTS[@]}"}"; do
  echo "==> Registering intranet host $h for tenant $TENANT"
  "$NODE_BIN" "$BUNDLE_DIR/local-accounts.mjs" host --tenant "$TENANT" --hostname "$h" --wrangler "$WRANGLER_JS" --config "$CONFIG" --persist-to "$DATA_DIR" --database "$DB_NAME" >/dev/null
done
echo "==> Installed. Data directory: $DATA_DIR"
echo "    Create local accounts with: printf '%s' '<password>' | $NODE_BIN local-accounts.mjs create --tenant $TENANT --username <name> --principal <principalId>"
