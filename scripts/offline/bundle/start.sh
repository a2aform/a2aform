#!/usr/bin/env bash
# Starts the offline intranet server (workerd via the bundled wrangler, local D1/R2 persistence).
#   ./start.sh [--host <listen-ip>] [--port <port>]
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
[ -n "$NODE_BIN" ] || { echo "Node.js 22+ is required (no bundled runtime found)." >&2; exit 1; }
LISTEN="${A2AFORM_LISTEN:-0.0.0.0}"; PORT="${A2AFORM_PORT:-8787}"
while [ $# -gt 0 ]; do
  case "$1" in
    --host) LISTEN="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  echo "already running (pid $(cat "$PID_FILE"))"; exit 0
fi
[ -d "$DATA_DIR" ] || { echo "not installed: run ./install.sh first" >&2; exit 1; }
mkdir -p "$RUN_DIR" "$LOG_DIR"
cd "$BUNDLE_DIR"
setsid "$NODE_BIN" "$WRANGLER_JS" dev --local --config "$CONFIG" --persist-to "$DATA_DIR" --ip "$LISTEN" --port "$PORT" \
  --inspector-port 0 --log-level "${A2AFORM_LOG_LEVEL:-warn}" --show-interactive-dev-session=false \
  >"$LOG_DIR/server.log" 2>&1 < /dev/null &
echo $! > "$PID_FILE"
echo "$PORT" > "$RUN_DIR/port"
for i in $(seq 1 120); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/healthz" || true)
  if [ "$code" = "200" ]; then echo "started (pid $(cat "$PID_FILE")) on $LISTEN:$PORT"; exit 0; fi
  if ! kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then echo "server exited during startup:" >&2; tail -n 40 "$LOG_DIR/server.log" >&2; exit 1; fi
  sleep 0.5
done
echo "server did not become ready; see $LOG_DIR/server.log" >&2; exit 1
