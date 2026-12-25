# 只读在线巡检（scripts/smoke）

对应 `docs/delivery/testing.md` 中的 `APP_ORIGIN=https://forms.example.org pnpm smoke`。只发送 GET/HEAD，不建单、不登录、不上传、不发信。只对操作者指定并已核准的域名运行。

## 1. 原有核心巡检（`smoke.py`）

```bash
python3 scripts/smoke/smoke.py                                   # 未设置 APP_ORIGIN：打印 NOT_RUN，退出 2
APP_ORIGIN=http://127.0.0.1:8798 python3 scripts/smoke/smoke.py  # 本地 Worker
APP_ORIGIN=https://<approved-staging-host> python3 scripts/smoke/smoke.py
```

可选变量：`FORM_SLUG`（默认 relocation）、`SMOKE_MCP_PATH`（默认 /mcp）、`SMOKE_TIMEOUT`（秒，默认 10）。

## 2. Catalog + Core 联合只读巡检（`catalog_smoke.py`）

在保留原有 `/healthz`、`/readyz`、`/f/{slug}`、四语 manifest 及未知 `/api/v1/*` 检查基础上，新增检查 G00-A/G00-B 目录 SPA 路由（`/catalog`、`/simulate/us-ds160`、`/downloads`、`/workspace`、`/builder`）及公开交换端点（`/api/v1/catalog`、`/api/v1/catalog/manifest`）：

```bash
# FROZEN_SHA 基线（允许未接线目录路由返回 JSON 501 NOT_IMPLEMENTED 并标为 BLOCKED）
APP_ORIGIN=http://127.0.0.1:8798 python3 scripts/smoke/catalog_smoke.py --allow-unwired-catalog

# G00-B 集成后严格模式（要求 /api/v1/catalog 与 /api/v1/catalog/manifest 返回 200 JSON）
APP_ORIGIN=http://127.0.0.1:8798 python3 scripts/smoke/catalog_smoke.py
```

退出码：0 全部通过；1 有失败；2 NOT_RUN（未指定目标）；4 BLOCKED（目标不可达）。
