#!/usr/bin/env bash
# G07 本地检查（工作区建立前使用）。在仓库根目录运行：bash apps/worker/src/jobs/run-g07-tests.sh
# 类型检查借用相邻 G00 工作树已安装的 typescript（只读使用，不写入 G00）。
set -u
cd "$(dirname "$0")/../../../.."
fail=0
echo "== node --test (files, extract, notify/jobs)"
node --experimental-sqlite --test packages/adapters/files/*.test.ts packages/adapters/extract/*.test.ts apps/worker/src/jobs/jobs.test.ts 2>&1 | grep -vE "ExperimentalWarning|trace-warnings" | grep -E "^(✔|✖)|ℹ (tests|pass|fail)" || fail=1
TSC="${TSC:-../G00/node_modules/.bin/tsc}"
if [ -x "$TSC" ]; then
  echo "== tsc --noEmit (strict)"
  "$TSC" -p apps/worker/src/jobs/tsconfig.g07.json && echo "tsc: 0 errors" || fail=1
else
  echo "== tsc skipped: $TSC not found (set TSC=...)"
fi
echo "== python baseline"
PY="python3"; [ -x .venv/bin/python ] && PY=.venv/bin/python
$PY -B tools/verify.py > /tmp/g07-verify.log 2>&1 && echo "verify.py: OK" || { fail=1; tail -5 /tmp/g07-verify.log; }
exit $fail
