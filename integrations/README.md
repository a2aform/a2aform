# A2A Form 客户端接入与兼容状态

本目录包含 A2A Form v0.1 的客户端接入指南、脱敏连接器声明、可运行调用示例与网页降级方案。

> **诚实声明**：模拟服务（mock）和本地 HTTP 测试不计入第三方品牌兼容清单。在 staging HTTPS 真实部署及获准的第三方工作区完成实测前，所有外部品牌客户端均明确标为 **NOT_RUN（未实测）**。

## 兼容状态矩阵（对应 docs/engineering/clients.md 与 AF-051）

| 客户端 / 对象 | 通道 | 当前状态 | 证据类型 | 说明与降级路径 |
|---|---|---|---|---|
| 自有 MCP 测试端 (`packages/adapters/mcp/src/client.ts`) | MCP Streamable HTTP (`/mcp`) | **PASS (本地模拟)** | `mock` | 已通过本地 HTTP 8 工具全流程、权限边界、`webOnly` 与撤权验证。此后已在本地 Worker 和预发布环境复测。 |
| 独立 A2A 客户端 (`packages/adapters/a2a/src/client.ts`) | A2A v1.0.1 (`/.well-known/agent-card.json` + `/a2a`) | **PASS (本地模拟)** | `mock` | 已通过 Agent Card 发现、`INPUT_REQUIRED` 补件、`AUTH_REQUIRED`、终态不可复活与 T2 二次补件验证。此后已在本地 Worker 上复测：演示脚本 `scripts/local/run-demo-evidence.mjs` 通过 A2A 任务完成建单、本人确认、补件和第二份回执，最终 ACCEPTED。预发布环境上检查了 Agent Card（200）和未带令牌的 A2A 请求被拒（401），完整的 A2A 办理流程没有在预发布环境复测。 |
| MCP Inspector 2.20.0 | MCP Streamable HTTP (`/mcp`、`/f/{slug}`) | **PASS (开发工具实测)** | `client`（开发工具） | 本地和预发布环境均完成标准 OAuth 发现、动态注册、浏览器登录和申请人授权，随后调用 `list_my_cases`；拒绝时返回 `access_denied`。只给普通表单链接时需要 `--transport http`。开发工具不是助手，不计入第三方品牌兼容。 |
| WorkBuddy | MCP + Skill | **NOT_RUN (未实测)** | — | 已交付脱敏连接器元数据与安装手册（见 `integrations/workbuddy/`）。需 staging HTTPS 与获准 WorkBuddy 工作区实测 AF-051。无授权时回退原网页。 |
| ChatGPT | Custom MCP (HTTPS) | **NOT_RUN (未实测)** | — | 已交付配置模板与验证步骤（见 `integrations/chatgpt/`）。需 staging HTTPS 与开启自定义 MCP 的测试工作区实测。禁用时回退网页及允许回填项。 |
| Muse | 待核验 | **NOT_RUN / 暂不承诺直连** | — | 见 `integrations/muse/compatibility-assessment.md`。当前默认走普通 HTTPS 网页及允许回填方案。 |

## 目录结构

- `integrations/workbuddy/` — WorkBuddy MCP 连接器元数据、OAuth 配置要点、安装与使用手册
- `integrations/chatgpt/` — ChatGPT 自定义 MCP 端点配置示例、权限核对与降级指引
- `integrations/muse/` — Muse 兼容性评估报告与网页降级方案
- `integrations/examples/mcp-flow.ts` — 可运行的 Node 24 MCP 8 工具端到端示例（本地 mock HTTP）
- `integrations/examples/a2a-flow.ts` — 可运行的 Node 24 A2A v1.0.1 发现、预检、确认与 T2 补件示例（本地 mock HTTP）
- `integrations/examples/web-fallback.md` — 通用网页降级与合规回填指南（严格遵守 `pasteAllowed`，排除 `webOnly`、附件与凭证）
