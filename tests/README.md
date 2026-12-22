# G08 测试目录

本目录存放验收、契约、端到端和负载测试。根目录 pnpm workspace、锁文件和根脚本由 G00 维护；在其合并前，这里的命令可直接运行。所有数据均为虚构样本（青屿科技、林夏、ZL-2846、ZL-1730）。

## 证据分层

| 类型 | 含义 | 能否作为产品验收 PASS |
|---|---|---|
| reference | Python 基线、夹具与 OpenAPI 的一致性 | 否 |
| mock | 替身服务或假客户端 | 否 |
| local-worker | 本地 Wrangler/Miniflare Worker + 本地 D1/R2/Queues | 是 |
| staging | 隔离的 Cloudflare 预发布环境 | 是 |
| client | 真实 MCP / A2A / 助手客户端联调 | 是 |
| manual | 人工检查、演练、配置审查 | 是 |

## 命令

```bash
# 记录表校验与汇总
python3 qa/results/summarize.py
python3 -m unittest discover -s qa/results -v

# 参考级契约检查（夹具、23 步记录 vs contracts/openapi.yaml）
.venv/bin/python -m unittest discover -s tests/contract -v      # 需要 qa/requirements.txt

# 只读线上契约检查：0 通过 / 1 失败 / 2 NOT_RUN / 4 BLOCKED
APP_ORIGIN=http://127.0.0.1:8787 .venv/bin/python tests/contract/live_contract.py

# 只读巡检
APP_ORIGIN=http://127.0.0.1:8787 python3 scripts/smoke/smoke.py

# Playwright（Chromium、WebKit、移动 Chromium、移动 WebKit）
cd tests && npm install --no-package-lock && npx playwright install chromium webkit && cd ..
cd tests/e2e && ../node_modules/.bin/playwright test --config playwright.config.ts
A2AFORM_BASE_URL=http://127.0.0.1:8787 E2E_AUTH_DIR=/tmp/a2aform-auth ../node_modules/.bin/playwright test --config playwright.config.ts

# AF-056 负载：默认 20 用户 900 秒，只写本机；0 达标 / 1 未达标 / 2 NOT_RUN / 4 BLOCKED / 5 非完整规格
APP_ORIGIN=http://127.0.0.1:8787 LOAD_COOKIE=<synthetic session> python3 tests/load/load.py
```

`tests/package.json` 是临时的本地依赖清单，不含锁文件。G00 合并 workspace 后，请把 `@playwright/test` 1.66.1 收入根依赖，并把 `test:e2e`、`smoke`、`test:load` 接到上述命令。

## 结果判定规则

- 未设置目标地址：相关用例以 `NOT_RUN: ...` 失败，退出码非零。
- 目标不可达：以 `BLOCKED: ...` 失败。
- 缺少测试身份（`E2E_AUTH_DIR`）：以 `NOT_RUN` 失败。
- 尚未编写的用例在 `tests/e2e/specs/pending-cases.spec.ts` 中逐条登记为 NOT_RUN。补上真实用例时在同一提交中删除对应登记。
- 不使用 `test.skip`、`test.fixme` 或 `test.only`（`forbidOnly` 已开启）。
- `af-reporter` 输出 `test-results/af-report.json`，只汇总自动化检查结果；产品验收结论以 `qa/results/acceptance-results.csv` 为准。

## 需要其他组提供的接口

- G02：本地测试身份钩子，为 applicantA、applicantB、reviewerA1、reviewerA2、reviewerB、editor、specialist 各生成一个 Playwright storageState 文件，放在 `E2E_AUTH_DIR`；另需代理 OAuth 测试令牌和可控测试时钟。
- G04/G05：稳定的 `data-testid`：`start-case`、`field-<key>`、`upload-<key>`、`save-draft`、`precheck`、`precheck-issues`（带 `data-code`、`data-severity`）、`request-confirmation`、`confirm-submit`、`receipt-list`（`li[data-receipt-id]`）、`case-status[data-status]`、`resume-case-<caseId>`、`correction-reason`、`staff-case-<caseId>`、`staff-correction-key-<key>`、`staff-correction-reason`、`staff-request-correction`、`staff-accept`。
- G03/G07：故障注入与观测钩子（D1 写失败、队列重复/DLQ、R2 孤儿），以及只读队列积压端点 `LOAD_QUEUE_STATS_URL` 返回 `{"backlog": n}`。
- G00：把 `tests/` 纳入 workspace 或提供运行入口，并提供 `pnpm dev` 启动的本地 Worker。
