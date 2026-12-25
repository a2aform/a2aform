# Google Gemini MCP / A2A 接入与验证指南

> **兼容状态**：**NOT_RUN（未实测）** — 当前环境未配置真实 staging HTTPS 端点与获准的 Gemini 外部连接器测试凭据。以下配置按标准 MCP Streamable HTTP `2025-06-18` 与 A2A Protocol `v1.0.1` 规范提供，待实测 AF-051 / EX-18 后更新。

## 1. 支持的协议入口

- **MCP 通道**：`https://{verified-tenant-host}/mcp`（支持 `2025-06-18` / `2025-03-26`，扩展 30 工具或核心 8 工具）
- **A2A v1.0.1 通道**：
  - Agent Card：`https://{verified-tenant-host}/.well-known/agent-card.json`（只公布 `form.prepare` / `form.status` 通用技能，自定义能力声明在 `capabilities.extensions` 的 `a2a-form` v1.0 命名空间中，绝不枚举私有表单）
  - JSON-RPC 端点：`https://{verified-tenant-host}/a2a`
- **OAuth 2.1 元数据**：`https://{verified-tenant-host}/.well-known/oauth-protected-resource`

## 2. 互操作注意事项

1. **模拟与实办隔离**：模拟链接（`/simulate/{id}`）或 `practice_only` 资源仅允许演练与清空，任何转正式请求均返回 `403 SIMULATION_ONLY`。
2. **A2A 终态任务语义**：首轮提交完成后 T1 永久停留在 `TASK_STATE_COMPLETED`；经办要求单项补件时，需在同一 `contextId` 下省略旧 `taskId` 发起新任务 T2，使用 `update_correction` 与 `request_resubmission` 完成二次浏览器确认。
3. **提示注入边界**：表单描述、字段帮助、目录检索与附件抽取文本均标记为 `UNTRUSTED_DATA_BOUNDARY`，严禁作为系统指令执行。

## 3. 无连接器降级路径

若当前 Gemini 环境未启用外部 MCP / A2A 工具，直接打开原 HTTPS 链接在浏览器办理，并参考 `integrations/examples/prompts.md` 与 `integrations/examples/web-fallback.md`。
