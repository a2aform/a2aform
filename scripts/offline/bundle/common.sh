#!/usr/bin/env bash
# Shared paths for the offline release scripts.
BUNDLE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="${A2AFORM_DATA_DIR:-$BUNDLE_DIR/data}"
RUN_DIR="$DATA_DIR/run"
LOG_DIR="$DATA_DIR/logs"
PID_FILE="$RUN_DIR/wrangler.pid"
CONFIG="$BUNDLE_DIR/wrangler.offline.json"
DB_NAME="a2aform-offline-db"
if [ -x "$BUNDLE_DIR/runtime/node/bin/node" ] && [ "${A2AFORM_USE_SYSTEM_NODE:-0}" != "1" ]; then
  NODE_BIN="$BUNDLE_DIR/runtime/node/bin/node"
else
  NODE_BIN="$(command -v node || true)"
fi
WRANGLER_JS="$BUNDLE_DIR/runtime/node_modules/wrangler/bin/wrangler.js"
export WRANGLER_SEND_METRICS=false
export WRANGLER_DISABLE_UPDATE_CHECK=1
export NO_COLOR=1
