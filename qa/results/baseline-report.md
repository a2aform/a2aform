# A2A Form · G08 冻结基线与独立质量实测报告

- **任务编号**：`G08`（独立质量体系、三端验收、E2E 与性能测试）
- **冻结基线 `FROZEN_SHA`**：`185327e92c7908452b94952fd769dd78a0e362cf`（源自 `origin/catalog/g00-a`）
- **工作分支**：`catalog/g08`
- **执行环境**：macOS arm64 · Node `v24.21.0` · pnpm `10.33.0` · Python `3.12.16` · Wrangler `4.176.0` · Playwright `1.66.1`（Chromium 161 + WebKit 27.2）
- **执行时间（UTC）**：`2026-12-25T03:35Z` – `2026-12-25T03:55Z`

---

## 1. 冻结基线实测状态与耗时（`185327e9`）

| 检查命令 | 退出码 | 实测耗时 | 结果摘要 | 证据类型 |
|---|---:|---:|---|---|
| `.venv/bin/python tools/dispatch.py check` | `0` | `0.04s` | 9 条通道无路径冲突，56 AF / 12 TH / 18 EX | `reference` |
| `.venv/bin/python tools/dispatch.py brief G08` | `0` | `0.04s` | 输出 G08 写入边界与全部 86 条验收项 | `reference` |
| `.venv/bin/python -B tools/verify.py` | `0` | `0.49s` | 4 语词典（每份 559 键）、OpenAPI、18 领域单测、23 步重放、12 D1 草案测试通过 | `reference` |
| `.venv/bin/python qa/results/summarize.py` | `0` | `0.03s` | `cases=56 PASS=49 FAIL=0 BLOCKED=0 NOT_RUN=7` (`mvpAccepted=false`) | `local-worker`（既有台账） |
| `pnpm lint` | `0` | `2.72s` | 0 errors, 0 warnings | `reference` |
| `pnpm typecheck` | `0` | `2.50s` | 13 个 workspace 项目全部通过 | `reference` |
| `pnpm test` | `0` | `7.60s` | Vitest `40/40` + 7 组 Lane Node 测试 `430/430` | `unit/mock` |
| `pnpm build` | `0` | `2.08s` | `dist/public/index.html` + `dist/worker/index.js` 构建通过 | `reference` |
| `pnpm verify` | `0` | `12.14s` | 全量工程门禁绿灯 | `reference` |

---

## 2. 新增 G08 独立质量测试与校验结果

| 测试套件 / 命令 | 新增用例数 | 实测结果 | 证据类型 |
|---|---:|---|---|
| `node --test tests/catalog/*.test.ts`（7 个套件） | `38` | `38 PASS / 0 FAIL`（232ms） | `mock`（契约与三实例拓扑夹具） |
| `A2AFORM_LIVE_URL=http://127.0.0.1:8798 node --test tests/catalog/07-live-worker-probe.test.ts` | `1`（实时探针） | `1 PASS`（确认 `/healthz` `/readyz` 四语 manifest 200，未接线 `/api/v1/catalog*` 返回 JSON `501 NOT_IMPLEMENTED`） | `local-worker` |
| `.venv/bin/python -m unittest tests/contract/test_catalog_contract.py -v` | `4` | `4 PASS / 0 FAIL`（覆盖 9 个 Catalog/Contribution/Review 操作正反例） | `reference` |
| `.venv/bin/python -m unittest discover -s qa/results -v` | `13`（含 5 条新增三套统一校验自测 + 8 条修复后的 AF 自测） | `13 PASS / 0 FAIL` | `reference` |
| `.venv/bin/python qa/results/summarize_catalog.py` | 校验全部 86 条（56 AF + 12 TH + 18 EX） | 退出码 `0`（`--require-p0` 返回 `3`，`notPassingP0=34`，`releaseReady=false`） | 校验器 |
| `APP_ORIGIN=http://127.0.0.1:8798 .venv/bin/python scripts/smoke/smoke.py` | 既有 32 项（修复 `tokenUrl` 误报后） | `PASS=32 FAIL=0 NOT_RUN=0` | `local-worker` |
| `APP_ORIGIN=http://127.0.0.1:8798 .venv/bin/python scripts/smoke/catalog_smoke.py --allow-unwired-catalog` | `19` 项只读巡检 | `PASS=17 FAIL=0 BLOCKED=2`（2 个 BLOCKED 为 `FROZEN_SHA` 预期 `501 NOT_IMPLEMENTED`） | `local-worker` |
| `APP_ORIGIN=http://127.0.0.1:8798 .venv/bin/python tests/contract/live_contract.py` | 既有 32 项 | `passed=32 failed=0` | `local-worker` |

---

## 3. 四浏览器本地 Worker E2E 实测（端口 `8798`，隔离 `--persist-to`）

在 `FROZEN_SHA` 启动隔离 `wrangler dev --local --port 8798 --log-level warn`（含 6 条 D1 迁移、本地 R2 与 7 类合成 E2E 角色）执行全量 4 浏览器项目（`chromium`、`webkit`、`mobile-chromium`、`mobile-webkit`，共 **35 个 spec、436 条用例**，较基线 34 spec / 424 用例新增 `catalog-g08-readiness.spec.ts` × 4 项目 = **+12 条**）：

- **首轮全量实测（修复前）**：`402 PASS / 2 FAIL / 0 BLOCKED / 32 NOT_RUN`（32 条为 8 条显式 AF pending 占位 × 4 项目）：
  - `webkit`：`101 PASS / 0 FAIL / 8 NOT_RUN`
  - `mobile-webkit`：`101 PASS / 0 FAIL / 8 NOT_RUN`
  - `chromium`：`100 PASS / 1 FAIL / 8 NOT_RUN` — `staff-console-gaps-r17.spec.ts` 硬编码 Linux 路径 `/workspace/a2aform-project/evidence/...` 报 `ENOENT`（已归档 `G08-HARNESS-001` 并改用 `testInfo.outputPath(...)`）
  - `mobile-chromium`：`100 PASS / 1 FAIL / 8 NOT_RUN` — `repeated-groups-s5.spec.ts` 删除分组项后未等待异步 `PATCH /api/v1/cases/:caseId` 完成即 `page.reload()`（已记录产品 UX 异步竞态 `G04-UX-RACE-001` 交 G04，并在测试中显式等待 `PATCH` 返回 `200`）
  - 新增 `catalog-g08-readiness.spec.ts`（320px/390px/768px/1440px 无横向溢出、键盘 Tab 焦点、四语 `<html lang>`、Catalog API JSON 501 门禁）：**12/12 PASS（4 浏览器全绿）**
- **定向修复复验（4 浏览器 × 4 关键 spec）**：`staff-console-gaps-r17.spec.ts` + `repeated-groups-s5.spec.ts` + `catalog-g08-readiness.spec.ts` + `correction-flow.spec.ts` 共 **24/24 PASS（21.4s，0 FAIL）**。

---

## 4. 本地性能与故障恢复基准实测（`qa/results/perf-benchmark-baseline.json`）

> 证据类型：`mock`（Node v24.21.0 / macOS arm64，三实例本地夹具 + 20,000 条合成目录；堆内存变化 `10.66 MB -> 6.95 MB`，`Δ = -3.71 MB`）。G00-B 集成真实 D1/R2 路由后须在 `local-worker` 复测。

| 基准项 | 样本数 | 错误率 | P50 (ms) | P95 (ms) | P99 (ms) | 均值 (ms) | 备注 |
|---|---:|---:|---:|---:|---:|---:|---|
| `catalog_search_20k`（20,008 条目录检索与分页） | 500 | `0` | `0.038` | `24.017` | `24.412` | `5.432` | 流式游标分页，无需全量物化 |
| `complex_rules_50_group_items`（50 项重复组+显隐规则） | 500 | `0` | `0.002` | `0.006` | `0.011` | `0.003` | 隐藏字段 100% 剥离 |
| `draft_save_and_conflict_recovery`（乐观锁冲突重读恢复） | 300 | `0` | `<0.001` | `<0.001` | `<0.001` | `<0.001` | 0 静默覆盖，最终版本 601 |
| `signed_chunked_sync_with_resume`（WebCrypto 验签+分片中断续传） | 40 | `0` | `2.092` | `3.131` | `4.268` | `2.231` | 每次含 ECDSA P-256 签名与 SHA-256 校验 |
| `expired_cursor_fault_recovery`（410 游标过期全量恢复） | 40 | `0` | `2.090` | `2.920` | `3.832` | `2.179` | 自动回退全量快照且无数据损坏 |

---

## 5. 三套验收汇总（严禁 Mock 冒充产品通过）

| 系列 | 总数 | PASS（产品证据） | FAIL | BLOCKED | NOT_RUN | 契约夹具 PASS（`mock` 辅助） | 未通过 P0 数 |
|---|---:|---:|---:|---:|---:|---:|---:|
| **AF** | 56 | **49** | 0 | 0 | 7 | — | 5（`AF-003/034/043/050/051`） |
| **TH** | 12 | **0** | 0 | **12** | 0 | **12/12** | 12（`TH-001..TH-012` 待 G00-B） |
| **EX** | 18 | **0** | 0 | **16** | **2** | **16/16** | 17（`EX-01..EX-16` 待 G00-B；`EX-17` 待 staging/R2） |
| **合计** | **86** | **49** | **0** | **28** | **9** | **28/28** | **34（`releaseReady=false`）** |
