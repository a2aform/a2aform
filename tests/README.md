# G08 独立质量与验收测试目录

本目录存放 **AF（56 项）+ TH（12 项）+ EX（18 项）** 三套独立可复现验收、契约、端到端与性能基准测试。所有数据均为虚构样本（青屿科技、蓝禾科技、林夏、苏文、ZL-2846、ZL-1730，以及 20,000+ 合成目录条目）。严禁使用真实个人资料、真实附件或云端生产凭据。

## 目录结构

| 路径 | 职责 | 证据类型 |
|---|---|---|
| `tests/catalog/harness/` | 三实例隔离拓扑夹具（`CatalogService` / `SelfHostedA` / `SelfHostedB`）、12 类合成身份角色矩阵、Web Crypto ECDSA P-256 签名校验、声明式规则/循环检测/四语门禁引擎、13 场景确定性模拟器、20,000+ 流式合成目录索引 | `mock`（默认）/ `local-worker`（设 `A2AFORM_LIVE_URL` 时） |
| `tests/catalog/01..07-*.test.ts` | EX-01..16、TH-001..12、AF-001/003/022/051 回归、15 步跨实例投稿闭环、13 场景零副作用测试及实时 Worker 探针 | `mock` / `local-worker` |
| `tests/contract/` | `contracts/openapi.yaml` 契约静态校验（原 23 步与新增 9 个 Catalog/Contribution/Review 操作）与只读在线契约校验 | `reference` / `local-worker` |
| `tests/e2e/` | Playwright 四浏览器项目（`chromium`、`webkit`、`mobile-chromium`、`mobile-webkit`），含原有 AF 规格及新增 `catalog-g08-readiness.spec.ts` | `local-worker` / `staging` |
| `tests/load/` | `load.py`（AF-056 20 并发 15 分钟持续负载）与 `catalog_benchmark.mjs`（20,000 目录检索、50 项重复组、乐观锁恢复、分片续传与游标过期恢复基准） | `mock` / `local-worker` |

## 证据分层（严禁混用）

| 类型 | 含义 | 能否作为产品验收 PASS |
|---|---|---|
| `reference` | Python 规格基线、夹具与 OpenAPI 一致性 | 否 |
| `mock` | 冻结契约替身或三实例内存拓扑夹具 | 否（仅记作 `harnessStatus=PASS`，产品状态保持 `BLOCKED`/`NOT_RUN`） |
| `local-worker` | 本地 `wrangler dev --local` + 本地 D1/R2/Queues | 是（本地层） |
| `staging` | 隔离的 Cloudflare 预发布环境 | 是（预发布层） |
| `client` | 真实获准第三方 MCP / A2A / 品牌助手客户端联调 | 是（客户端层） |
| `manual` | 人工检查、回滚演练、配置与读屏核验 | 是（人工层） |

## 可复现运行命令

```bash
# 1. AF / TH / EX 三套结果表与统一索引校验
.venv/bin/python qa/results/summarize.py
.venv/bin/python qa/results/summarize_catalog.py
.venv/bin/python -m unittest discover -s qa/results -v

# 2. G08 Catalog / Simulation / Contribution / Distribution 自动化测试（Node 24 原生 TS）
node --test tests/catalog/*.test.ts
pnpm exec tsc -p tests/catalog/tsconfig.json --noEmit

# 3. 契约校验（参考级）
.venv/bin/python -m unittest tests/contract/test_catalog_contract.py -v
.venv/bin/python -m unittest tests/contract/test_fixture_contract.py -v

# 4. 本地性能与故障恢复基准测试（20,000 条合成目录 + 50 项重复组 + 同步恢复）
node tests/load/catalog_benchmark.mjs --out qa/results/perf-benchmark-baseline.json

# 5. 本地 Worker（端口 8798 隔离状态）只读巡检、在线契约与四浏览器 Playwright E2E
APP_ORIGIN=http://127.0.0.1:8798 .venv/bin/python scripts/smoke/smoke.py
APP_ORIGIN=http://127.0.0.1:8798 .venv/bin/python scripts/smoke/catalog_smoke.py --allow-unwired-catalog
APP_ORIGIN=http://127.0.0.1:8798 .venv/bin/python tests/contract/live_contract.py
A2AFORM_LIVE_URL=http://127.0.0.1:8798 node --test tests/catalog/07-live-worker-probe.test.ts

# 6. G00-B 集成 G01–G07 后的严格在线复验开关
G08_REQUIRE_CATALOG_API=1 A2AFORM_LIVE_URL=http://127.0.0.1:8798 node --test tests/catalog/07-live-worker-probe.test.ts
APP_ORIGIN=http://127.0.0.1:8798 .venv/bin/python scripts/smoke/catalog_smoke.py
G08_REQUIRE_CATALOG_API=1 A2AFORM_BASE_URL=http://127.0.0.1:8798 E2E_BASE_URL=http://127.0.0.1:8798 E2E_AUTH_DIR=/tmp/a2aform-auth A2AFORM_WORKER_LOG=/tmp/worker.log pnpm test:e2e
```

## 约束

- 不使用 `test.skip`、`test.fixme` 或 `test.only`（`forbidOnly` 已开启）。
- `qa/results/acceptance-results.csv` 严格仅保存 `AF-001..AF-056`；`TH-*` 与 `EX-*` 独立记录于 `qa/results/th-results.csv`、`qa/results/ex-results.csv` 与 `qa/results/catalog-acceptance-index.json`。
- 严禁提交临时 `E2E_AUTH_DIR`、Cookie、Token、`.wrangler` 或测试数据库；运行 `seed-local.mjs` 后须用 `git checkout -- scripts/local/seed-local.sql` 还原。
