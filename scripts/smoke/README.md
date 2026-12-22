# 只读在线巡检（scripts/smoke）

对应 `docs/delivery/testing.md` 中的 `APP_ORIGIN=https://forms.example.org pnpm smoke`。只发送 GET/HEAD，不建单、不登录、不上传、不发信。只对操作者指定并已核准的域名运行。

```bash
python3 scripts/smoke/smoke.py                                   # 未设置 APP_ORIGIN：打印 NOT_RUN，退出 2
APP_ORIGIN=http://127.0.0.1:8787 python3 scripts/smoke/smoke.py  # 本地 Worker
APP_ORIGIN=https://<approved-staging-host> python3 scripts/smoke/smoke.py
```

可选变量：`FORM_SLUG`（默认 relocation）、`SMOKE_MCP_PATH`（默认 /mcp）、`SMOKE_TIMEOUT`（秒，默认 10）。

退出码：0 全部通过；1 有失败；2 NOT_RUN（未指定目标）；4 BLOCKED（目标不可达）。
Agent Card 或 MCP 端点返回 404 时单列为 NOT_RUN 并打印，不会被当作通过。

G00 接线：根脚本可写为 `"smoke": "python3 scripts/smoke/smoke.py"`。
