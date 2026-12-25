#!/usr/bin/env bash
# Prints whether the offline intranet server is running and its /healthz response.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
PORT="$(cat "$RUN_DIR/port" 2>/dev/null || echo 8787)"
if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  echo "running (pid $(cat "$PID_FILE"), port $PORT)"
  curl -s "http://127.0.0.1:$PORT/healthz" || true; echo
else
  echo "not running"; exit 3
fi
