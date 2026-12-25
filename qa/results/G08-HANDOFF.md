# G08 交接说明与 G00-B / G08-B / G08-C 一键复验手册

本文档由 **G08** 在 `catalog/g08` 分支基于冻结基线 `185327e92c7908452b94952fd769dd78a0e362cf` 交付，供 **G00-B** 集成、**G08-B** 本地候选版独立验收以及 **G08-C** 获准环境复验使用。

## 1. 写入边界与零污染核验

G08 全部改动严格位于 `plan/lanes.json` 授权的三个目录内，**零产品代码修改、零基线契约修改、零临时认证或数据库文件提交**：

1. `tests/`
   - `tests/catalog/harness/`：三实例隔离拓扑（`CatalogService` / `SelfHostedA` / `SelfHostedB`）、12 类合成身份矩阵、Web Crypto ECDSA P-256 签名校验、声明式规则/循环检测/四语发布门禁、13 场景零副作用模拟器、20,000+ 流式合成目录索引
   - `tests/catalog/01..07-*.test.ts`：38 条自动化测试覆盖 `EX-01..16`、`TH-001..12`、原安家补贴回归、四语一致性及实时 Worker 探针
   - `tests/contract/test_catalog_contract.py`：9 个 G00-A Catalog/Contribution/Review OpenAPI 操作正反例契约测试
   - `tests/e2e/specs/catalog-g08-readiness.spec.ts`：四浏览器（Chromium/WebKit/Mobile）320px..1440px 响应式、无障碍焦点、四语 `<html lang>` 与 Catalog API 门禁
   - `tests/e2e/specs/staff-console-gaps-r17.spec.ts` & `repeated-groups-s5.spec.ts`：修复硬编码 Linux 截图路径（`G08-HARNESS-001`）与删除分组项异步 `PATCH` 等待
   - `tests/load/catalog_benchmark.mjs`：20,000 目录检索、50 项重复组、草稿冲突与分片/游标故障恢复基准脚本
2. `qa/results/`
   - 保留 `acceptance-results.csv`（严格仅含 `AF-001..AF-056`）与 `summarize.py` 100% 兼容
   - 新增 `th-results.csv`、`ex-results.csv`、`catalog-acceptance-index.json`（86 条统一索引）、`summarize_catalog.py`、`test_summarize_catalog.py`、`perf-benchmark-baseline.json`、`baseline-report.md`、`defects-and-pending-integration.json`、`G08-HANDOFF.md`
   - 修复 `test_summarize.py` 过期基线假设（现 13/13 自测全绿）
3. `scripts/smoke/`
   - 新增 `catalog_smoke.py`（支持 `--allow-unwired-catalog` 与 G00-B 严格模式）
   - 修复 `smoke.py` 对 A2A Agent Card 标准 `tokenUrl` 的误报（现 32/32 PASS）

## 2. 需交由其他组处理的发现（详见 `defects-and-pending-integration.json`）

- **`CONTRACT-001`（交 G00）**：`contracts/openapi.yaml` 中 5 个 OAuth/Well-Known 操作缺少 `default` 响应，导致既有 `tests/contract/test_fixture_contract.py::test_every_operation_has_default_error` 5 项子测试失败。G08 未放宽断言，待 G00 统一对齐。
- **`G04-UX-RACE-001`（交 G04）**：`apps/web/src/applicant/views/CaseEditorView.tsx` 中 `handleGroupRemove` 先同步更新本地状态隐藏分组项，再异步 `PATCH /api/v1/cases/:caseId`；建议在持久化完成前禁用/提示保存中状态，防止用户立即刷新丢失删除。

## 3. G00-B 集成 G01–G07 后的一键复验命令

当 G00-B 将 `catalog/g01`..`catalog/g08` 合并至 `catalog/g00-b` 并构建候选版本后，按以下顺序将 `TH-001..TH-012` 与 `EX-01..EX-16` 从 `BLOCKED`（`mock` 夹具通过）推进为真实 `local-worker` 实测证据：

```bash
# 1. 工程与三套验收台账结构校验
pnpm verify
.venv/bin/python qa/results/summarize.py
.venv/bin/python qa/results/summarize_catalog.py
.venv/bin/python -m unittest discover -s qa/results -v
.venv/bin/python -m unittest tests/contract/test_catalog_contract.py -v
node --test tests/catalog/*.test.ts
pnpm exec tsc -p tests/catalog/tsconfig.json --noEmit

# 2. 启动隔离本地 Worker（独立端口 8798 与隔离 --persist-to，不污染仓库 .wrangler）
TMP_ROOT="$(mktemp -d)"
node scripts/local/seed-local.mjs --sql-only
CI=true pnpm exec wrangler d1 migrations apply a2aform-self-db --local --config deploy/wrangler.example.jsonc --persist-to "$TMP_ROOT/state"
CI=true pnpm exec wrangler d1 execute a2aform-self-db --local --config deploy/wrangler.example.jsonc --persist-to "$TMP_ROOT/state" --file scripts/local/seed-local.sql
git checkout -- scripts/local/seed-local.sql
pnpm exec wrangler dev --local --config deploy/wrangler.example.jsonc --ip 127.0.0.1 --port 8798 --persist-to "$TMP_ROOT/state" --log-level warn > "$TMP_ROOT/worker.log" 2>&1 &
WRANGLER_PID=$!
A2AFORM_BASE_URL=http://127.0.0.1:8798 E2E_AUTH_DIR="$TMP_ROOT/auth" node scripts/local/generate-e2e-auth.mjs

# 3. 开启严格目录门禁复验（G08_REQUIRE_CATALOG_API=1，不再允许 501）
APP_ORIGIN=http://127.0.0.1:8798 .venv/bin/python scripts/smoke/smoke.py
APP_ORIGIN=http://127.0.0.1:8798 .venv/bin/python scripts/smoke/catalog_smoke.py
APP_ORIGIN=http://127.0.0.1:8798 .venv/bin/python tests/contract/live_contract.py
G08_REQUIRE_CATALOG_API=1 A2AFORM_LIVE_URL=http://127.0.0.1:8798 node --test tests/catalog/07-live-worker-probe.test.ts
G08_REQUIRE_CATALOG_API=1 A2AFORM_BASE_URL=http://127.0.0.1:8798 APP_ORIGIN=http://127.0.0.1:8798 E2E_BASE_URL=http://127.0.0.1:8798 E2E_AUTH_DIR="$TMP_ROOT/auth" A2AFORM_WORKER_LOG="$TMP_ROOT/worker.log" pnpm test:e2e

# 4. 清理临时进程与状态
kill "$WRANGLER_PID" && rm -rf "$TMP_ROOT" test-results tests/e2e/test-results playwright-report .wrangler
```

## 4. G08-C 发布阻断门禁（当前 `READY_FOR_RELEASE=false`）

在全部 **34 项未通过 P0** 完成产品级实测并通过前，严禁宣称可上线：
1. **待 G00-B / G08-B 本地集成复验（28 项 P0）**：`TH-001..TH-012`（12 项）、`EX-01..EX-16`（16 项）。
2. **待 G08-C 预发布与真实客户端复验（6 项 P0 + 3 项 P1）**：
   - 预发布与 R2 / 回滚同版对比：`AF-034`、`AF-050`、`EX-17`（当前 staging R2 不可用，`/readyz` 503）
   - 客户自有 Cloudflare 账号独立交付：`AF-043`
   - 真实获准第三方 AI 客户端实测：`AF-003`、`AF-051`（P0）；`EX-18`（P1，WorkBuddy / Muse / GPT / Claude）
   - P1 人工专项：`AF-032`（完全离线发行）、`AF-053`（客户外部域名自助接入）
