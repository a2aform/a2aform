# A2A Form 客户端接入与兼容状态

本目录包含 A2A Form（G06）的本地独立协议测试客户端、外部 AI 客户端互操作能力矩阵、脱敏连接器配置模板、四语用户提示词范例、协议请求/响应样例、网页降级方案及跨组交接文档。

> **诚实声明**：模拟服务（`mock`）和本地环回 HTTP 测试客户端**绝不计入真实外部品牌客户端兼容清单**。在真实 staging HTTPS 部署及获准的第三方测试工作区完成 AF-051 / EX-18 实测前，所有外部品牌客户端均明确标为 **NOT_RUN** 或 **BLOCKED**。详见 [外部 AI 客户端互操作能力矩阵](./INTEROPERABILITY-MATRIX.md)。

## 快速本地验证（零外部云依赖）

```bash
# 运行 11 阶段本地独立协议测试客户端（MCP 30 工具 + A2A v1.0.1 + 8 类发现 + 模拟隔离 + 重复组补件）
node integrations/test-client/run-protocol-demo.ts

# 原有 MCP / A2A 最小示例
node integrations/examples/mcp-flow.ts
node integrations/examples/a2a-flow.ts
```

## 兼容状态速览（完整矩阵见 `INTEROPERABILITY-MATRIX.md`）

| 客户端 / 对象 | 通道 | 当前状态 | 证据类型 | 说明与降级路径 |
|---|---|---|---|---|
| 本地独立协议测试客户端 (`integrations/test-client/`) | MCP `2025-06-18` (30 工具) + A2A `v1.0.1` | **PASS (本地模拟)** | `mock` | 11 阶段全链路通过：全球搜索、8 类发现、提示注入防护、双助手模拟与 `403 SIMULATION_ONLY`、重复组单项补件、双回执与 A2A 闭环。 |
| 自有 MCP 测试端 (`packages/adapters/mcp/src/client.ts`) | MCP Streamable HTTP (`/mcp`) | **PASS (本地模拟)** | `mock` | 通过核心 8 工具兼容 + 扩展 22 工具（共 30 工具）、OAuth 过期/受众/撤权、`webOnly` 与确认失效保护。 |
| 独立 A2A 客户端 (`packages/adapters/a2a/src/client.ts`) | A2A v1.0.1 (`/.well-known/agent-card.json` + `/a2a`) | **PASS (本地模拟)** | `mock` | 通过 Agent Card 扩展声明、模拟隔离、`INPUT_REQUIRED` → `AUTH_REQUIRED` → `COMPLETED`、终态不可复活与 T2 补件。 |
| MCP Inspector 2.20.0 | MCP Streamable HTTP (`/mcp`、`/f/{slug}`) | **PASS (开发工具历史基线)** | `client`（开发工具） | 开发调试工具，不计入第三方品牌助手兼容。 |
| OpenAI ChatGPT / GPT | Custom MCP (HTTPS) | **NOT_RUN** | — | 见 `integrations/chatgpt/`；禁用或未授权时回退网页及 `pasteAllowed` 项。 |
| Google Gemini | MCP / A2A v1.0.1 | **NOT_RUN** | — | 见 `integrations/gemini/`；无工具时回退网页与结构化提示词。 |
| Anthropic Claude | Remote MCP Streamable HTTP | **NOT_RUN** | — | 见 `integrations/claude/`；无附件直传时网页上传后重读 `version`。 |
| WorkBuddy | MCP + Skill | **NOT_RUN** | — | 见 `integrations/workbuddy/`；无授权时回退原网页。 |
| Muse | 待核验 | **BLOCKED / NOT_RUN** | — | 见 `integrations/muse/compatibility-assessment.md`；当前仅走普通 HTTPS 网页及允许回填方案。 |

## 目录结构

- `integrations/G06-HANDOFF.md` — G06 协议实现、工具清单、跨组接线点与验证交接总文档
- `integrations/INTEROPERABILITY-MATRIX.md` — 外部客户端互操作能力矩阵（EX-18）
- `integrations/test-client/` — 零云依赖可独立运行的 11 阶段本地协议测试客户端与单测
- `integrations/chatgpt/` — OpenAI ChatGPT 自定义 MCP 配置示例与降级指引
- `integrations/claude/` — Anthropic Claude Remote MCP 配置示例与降级指引
- `integrations/gemini/` — Google Gemini MCP / A2A 配置示例与降级指引
- `integrations/workbuddy/` — WorkBuddy MCP + Skill 连接器元数据与使用手册
- `integrations/muse/` — Muse 兼容性评估报告与网页降级方案
- `integrations/discovery/` — AF-003 同源参考发现客户端
- `integrations/examples/` — `mcp-flow.ts`、`a2a-flow.ts`、`prompts.md`、`protocol-samples.json`、`web-fallback.md`
