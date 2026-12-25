# 外部 AI 客户端互操作能力矩阵（G06 · EX-18）

> **诚实声明（严禁夸大）**：本地模拟协议测试客户端（`integrations/test-client/run-protocol-demo.ts`、`packages/adapters/mcp/src/client.ts`、`packages/adapters/a2a/src/client.ts`）运行于本机受控环回服务之上，证据类型均为 `mock`（`local-mock-http` + `deterministic-simulator`），**绝不计入真实外部品牌客户端的实测通过记录**。所有未在真实 staging HTTPS 部署及获准测试工作区实测的外部品牌客户端，一律如实标注为 `NOT_RUN` 或 `BLOCKED`。

## 1. 协议与规范对齐清单

| 协议 / 标准 | 实际实现版本 | 端点 / 发现路径 | 自定义扩展命名空间 |
|---|---|---|---|
| MCP Streamable HTTP | `2025-06-18`（兼容 `2025-03-26`） | `POST /mcp`（以及同源普通表单链接 `POST /f/{slug}`） | `capabilities.experimental["a2a-form"]`（`namespace: "a2a-form"`, `version: "1.0"`） |
| OAuth 2.1 Protected Resource Metadata | RFC 9728 | `GET /.well-known/oauth-protected-resource` | 无自定义顶层覆盖，遵循标准字段 `resource` / `authorization_servers` / `scopes_supported` / `bearer_methods_supported` |
| A2A Protocol | `v1.0.1` | `GET /.well-known/agent-card.json`、`POST /a2a`（`message/send`、`tasks/get`、`tasks/cancel`） | `capabilities.extensions`（URI `https://a2aform.org/extensions/a2a-form/v1`，`namespace: "a2a-form"`, `version: "1.0"`）与结构化数据载荷 `profile: "a2a-form/0.1"` |
| 普通 HTTPS 链接发现 | 同源 `Link` 头 + `<link>` + `GET /api/v1/agent/discover` | 覆盖 8 类资源（`public_index` / `guide` / `template_detail` / `downloadable_template` / `simulation` / `official_form` / `existing_case` / `correction_request`） | `extension: { namespace: "a2a-form", version: "1.0" }`，保证 `sideEffectsPerformed: 0` |

## 2. 外部与自有客户端互操作能力矩阵

| 客户端 / 平台 | 协议通道 | 链接发现 | OAuth 2.1 授权与撤销 | 受控本地附件上传 | 浏览器本人确认交接 | 跨会话续办与单项补件 | 当前状态 | 证据类型 | 失败 / 无能力回退路径 |
|---|---|---|---|---|---|---|---|---|---|
| **G06 本地独立协议测试客户端** (`integrations/test-client/run-protocol-demo.ts`) | MCP `2025-06-18` (30 工具) + A2A `v1.0.1` | 8 类资源全覆盖 | 过期/受众/案件绑定/即时撤销 | 重复组子项 `employmentHistory[1].proof` | 模拟浏览器会话验证 + 防伪造 | 原链接自动发现 `correction_request` + 2 回执 | **PASS (本地模拟)** | `mock` | — |
| **自有 MCP 测试端** (`packages/adapters/mcp/src/client.ts`) | MCP Streamable HTTP (`2025-06-18` / `2025-03-26`) | 同源 manifest + `discover_form` | RFC 9728 + 作用域/表单隔离/撤权 | 支持受控 base64 句柄，拒绝外部 URL | 仅返回 `confirmationUrl`，禁止代交 | `list_my_cases` / `discover_form` 续办 | **PASS (本地模拟)** | `mock` | `buildWebFallback` 返回原网页 + `pasteAllowed` 项 |
| **标准独立 A2A 客户端** (`packages/adapters/a2a/src/client.ts`) | A2A `v1.0.1` (`/.well-known/agent-card.json` + `/a2a`) | Agent Card 通用技能 + `discover_form` | OAuth Bearer + 跨客户端防劫持 | 支持结构化受控附件，拒绝消息内凭据 | `TASK_STATE_AUTH_REQUIRED` → 轮询回执后 `COMPLETED` | 终态 T1 不可复活 → 同 `contextId` 新建 T2 | **PASS (本地模拟)** | `mock` | 关闭 A2A 通道立即返 403/404，回退网页 |
| **MCP Inspector 2.20.0**（开发调试工具，非品牌助手） | MCP Streamable HTTP (`/mcp`、`/f/{slug}`) | 同源 OAuth 发现 | 动态注册 + 浏览器授权 + 拒绝返回 `access_denied` | — | 仅核验未暴露提交工具 | 基线已验证 `list_my_cases` | **PASS (开发工具历史基线)** | `client`（开发工具，非品牌助手） | 仅传普通链接需 `--transport http` |
| **OpenAI ChatGPT / GPT** | Custom MCP (HTTPS Streamable HTTP) | 核对协议规范兼容；待真实工作区验证 | OAuth 2.1 + PKCE（依赖测试工作区启用自定义 MCP） | 待核实工作区二进制文件句柄直传能力 | 必须由用户点击 `confirmationUrl` 在浏览器确认 | 待实测 AF-051（关聊天重发原链接） | **NOT_RUN**（本环境无 staging HTTPS 与 ChatGPT 测试工作区凭据） | — | 见 `integrations/chatgpt/README.md`；不可用时退回原网页 + `pasteAllowed` 字段 + 可复制提示词 |
| **Google Gemini** | Remote MCP (HTTPS) / A2A v1.0.1 | 核对协议规范兼容；待获准工作区验证 | OAuth 2.1 + PKCE（配置见 `integrations/gemini/`） | 待核实扩展/工具文件上传边界 | 必须由本人在浏览器打开确认链接完成提交 | 待实测 AF-051 与 A2A T2 补件 | **NOT_RUN**（本环境无真实 Gemini 连接器工作区凭据） | — | 见 `integrations/gemini/README.md`；回退原网页 + 结构化提示词 |
| **Anthropic Claude** | Remote MCP Streamable HTTP (`2025-06-18`) | 核对协议规范兼容；待获准工作区验证 | RFC 9728 + OAuth 2.1 + PKCE（配置见 `integrations/claude/`） | 待核实连接器本地文件句柄直传 | 必须由本人在浏览器确认并提交 | 待实测 AF-051 跨会话续办 | **NOT_RUN**（本环境无真实 Claude 连接器测试账号与公网 staging） | — | 见 `integrations/claude/README.md`；无直连或不支持附件时引导网页上传后重读 `version` |
| **WorkBuddy** | MCP + Skill | 配置元数据已就绪（`integrations/workbuddy/`） | OAuth 2.1 + PKCE + 授权卡展示 | 待实测受控文件句柄传输 | 禁止代提交，须浏览器本人确认 | 待实测 AF-051 首办 + 补件两轮 | **NOT_RUN**（无 staging HTTPS 与获准 WorkBuddy 测试工作区） | — | 见 `integrations/workbuddy/README.md`；禁用时停止工具调用并退回原网页 |
| **Muse** | 待核验（未确认 MCP / A2A 支持） | 未确认 | 未确认是否支持 OAuth 2.1 委托与撤销 | 未确认 | 强制网页本人确认 | 未确认 | **BLOCKED / NOT_RUN**（缺少产品形态确认、官方开发者准入文档与测试账号） | — | 见 `integrations/muse/compatibility-assessment.md`；当前仅提供普通 HTTPS 网页 + 合规 `pasteAllowed` 回填 |

## 3. 解除 `NOT_RUN` / `BLOCKED` 的统一验收门槛（EX-18 / AF-051）

任何外部品牌客户端升级为 `PASS` 前，必须在真实 staging HTTPS 环境（非 localhost mock）完成并留存脱敏证据：
1. 记录客户端名称、确切版本号、操作系统、工作区策略、测试日期与核心 Git SHA。
2. 核验 `tools/list` 不含任何 `approve` / `submit` / `contribute` 工具。
3. 验证首办（普通链接发现 → 授权 → 填报 → 预检 → 本人浏览器确认 → 回执 #1）。
4. 验证跨会话补件续办（删除/关闭原聊天 → 经办退回单项 → 换设备重发同一原链接 → 自动续办原 `caseId` → 其他字段不变 → 二次本人确认 → 回执 #2）。
5. 验证 OAuth 撤权即时生效、模拟练习不可转正式提交、无工具回退网页可用。
