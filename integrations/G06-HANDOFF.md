# G06 交接文档 · A2A / MCP / 同一链接 AI 互操作协议

本交接文档由 **G06** 在 `catalog/g06` 分支交付，面向 **G00-B（集成构建）** 及 **G01 / G02 / G03 / G04 / G05 / G07 / G08** 协作组。

## 1. 协议版本与自定义扩展命名空间

- **MCP Streamable HTTP**：`2025-06-18`（向后兼容 `2025-03-26`）
  - 扩展能力声明位于标准 `initialize.result.capabilities.experimental["a2a-form"]`（`namespace: "a2a-form"`, `version: "1.0"`），绝不伪装成标准内置字段。
  - 向后兼容策略：默认实例化 `new A2AFormMcpServer({ domains, auth, cases })` 时 `tools/list` 保持原 8 个核心工具（确保既有 `wiring.test.ts`、`form-link-mcp-discovery.test.ts`、`repeated-groups-s3.test.ts` 100% 兼容）；传入 `toolProfile: "extended"`（或注入 `catalog` / `simulations`，或客户端携带请求头 `x-a2aform-mcp-profile: extended` / 参数 `profile: "extended"`）时，`tools/list` 暴露全部 **30 个工具**（8 核心 + 22 扩展）。所有 30 个工具在 `tools/call` 上均可直接调用。
- **OAuth 2.1 Protected Resource Metadata**：遵循 RFC 9728（`GET /.well-known/oauth-protected-resource`）。
- **A2A Protocol**：`v1.0.1`（`GET /.well-known/agent-card.json`、`POST /a2a` 支持 `message/send` / `tasks/get` / `tasks/cancel`）。
  - Agent Card 严格仅公布通用技能 `form.prepare`、`form.status`，绝不枚举私有表单或 slug。
  - 自定义能力显式声明在标准 A2A v1.0.1 `capabilities.extensions`（URI: `https://a2aform.org/extensions/a2a-form/v1`，`namespace: "a2a-form"`, `version: "1.0"`）。

## 2. 已实现工具清单（8 核心 + 22 扩展 = 30 工具）

### 2.1 核心 8 工具（100% 保留兼容）
`get_form`、`list_my_cases`、`get_case`、`create_case`、`patch_case`、`upload_attachment`、`precheck_case`、`request_confirmation`

### 2.2 新增 22 扩展工具
- **目录与多资源发现（6）**：`search_forms`、`discover_form`、`get_form_schema`、`get_form_requirements`、`explain_field`、`get_supported_actions`
- **隔离模拟演练（3）**：`start_simulation`、`validate_simulation`、`finish_simulation`
- **正式草稿与材料（8）**：`create_draft`、`get_draft`、`update_draft`、`validate_draft`、`list_missing_fields`、`list_required_documents`、`prepare_attachment`、`get_confirmation_url`
- **状态与回执（2）**：`get_application_status`、`get_receipt`
- **单项补件与二次确认（3）**：`get_correction_request`、`update_correction`、`request_resubmission`

### 2.3 绝对禁止工具与参数（永不注册且硬性返回 `403`）
- 禁止工具：`approveAndSubmit` / `approve_and_submit` / `submit_case` / `final_submit` / `requestCorrection` / `acceptCase` / `withdrawCase`（`403 AGENT_CONFIRMATION_FORBIDDEN`）；`submit_contribution` / `publish_template` / `auto_contribute`（`403 AGENT_CONTRIBUTION_FORBIDDEN`）；`escalate_simulation` / `convert_simulation_to_case` / `submit_simulation`（`403 SIMULATION_ONLY`）。
- 禁止注入参数：`confirmed` / `userConfirmed` / `userAgreed` / `autoApprove` / `bypassConfirmation` / `approved`（`403 AGENT_CONFIRMATION_FORBIDDEN`）；`promoteToOfficial` / `submitOfficial`（`403 SIMULATION_ONLY`）；`targetSubmitUrl` / `overrideEndpoint` / `escalateScopes`（`403 PROMPT_INJECTION_BLOCKED`）；`manualReviewReason`（`403 FIELD_NOT_ALLOWED`）；`fileUrl` / `remoteUrl`（`400 REMOTE_FILE_URL_FORBIDDEN`）。

## 3. 八类普通 HTTPS 链接发现与零副作用边界

`apps/worker/src/agents/discovery.ts` 与 `domain-resolver.ts` 区分全部 8 类资源，且所有 GET / 发现 / 预览请求恒满足 `sideEffectsPerformed === 0`：
1. `public_index`（`/catalog` 或仅索引来源条目）
2. `guide`（`/guides/{id}` 或 `kind: "guide"`）
3. `template_detail`（`/templates/{id}`）
4. `downloadable_template`（`/templates/{id}/download` / `/downloads/{id}`，仅索引资源返回 `403 LICENSE_RESTRICTED`）
5. `simulation`（`/simulate/{scenarioId}`，零正式副作用）
6. `official_form`（`/f/{slug}`，匿名访问仅见公开定义，不泄露用户申请）
7. `existing_case`（已授权用户重开 `/f/{slug}` 且存在草稿/已提交单，或已授权访问 `/cases/{caseId}`）
8. `correction_request`（已授权用户重开 `/f/{slug}` 且存在 `NEEDS_INFO` 待补件单时自动优先命中，实现关聊天后跨会话自动续办）

## 4. 双逻辑角色、模拟隔离与提示注入防护

- **`IntakeAgentService`**（`apps/worker/src/agents/dual-agent.ts`）：机构侧收件助手，与领域/预检共用同一套校验规则，仅列出未解决项（`unresolvedPaths`）并明确确认已保留字段（`preservedValidFields`）。
- **`ApplicantAgentCoordinator`**（`apps/worker/src/agents/dual-agent.ts`）：个人侧助手协调器，支持无模型确定性运行（显式标明 `executionMode: "deterministic-simulator"`，并预留 `"live-llm"` 标识），覆盖全部 13 个 `SIMULATION_SCENARIO_IDS`（含 DS-160、IRS 1040、中国法院民间借贷、财产与利益申报、新员工入职、安家补贴）。
- **模拟/实办硬边界**：模拟会话永远 `formalSideEffectsCount: 0`、`officialSubmissionCreated: false`；`clearAnswers: true` 彻底清空练习答案（`TH-003`）；任何升级/转正式/将 `sim_*` 用于正式接口均返回 `403 SIMULATION_ONLY`（`TH-005`、`EX-15`）。
- **提示注入防护**（`apps/worker/src/agents/prompt-safety.ts`）：所有模板标题、说明、字段帮助、目录条目、补件原因及文件抽取文本一律封装于 `UNTRUSTED_DATA_BOUNDARY` 并剥离 7 类恶意指令（角色覆盖、扩权、外部提交重定向、窃取凭据、绕过本人确认、自动投稿、模拟升级实办）。

## 5. 给其他组的具体接线点（供 G00-B 集成）

| 下游 / 协作组 | 需对接的导出函数 / 接口 | 位置与说明 |
|---|---|---|
| **G00-B（Worker 主路由与接线）** | `handleMcp`、`handleA2A`、`agentCard`、`protectedResourceMetadata`、`handleResourceDiscovery`、`A2AFormMcpServer`、`A2AFormProtocolServer` | 在 `apps/worker/src/wiring.ts` 接入 G03 `AgentCatalogService` 与 G01 `AgentSimulationService` 时，可传入 `new A2AFormMcpServer({ ...agentDeps, catalog, simulations, toolProfile: "extended" })` 与 `new A2AFormProtocolServer({ ...agentDeps, catalog, simulations })`；并在 `router.ts` 按需挂载 `GET /api/v1/agent/discover`。 |
| **G01（领域与模拟引擎）** | `AgentSimulationService` 端口 | 位于 `apps/worker/src/agents/contracts.ts`，G01 真实实现可直接替换默认的 `InMemoryAgentSimulationService`。 |
| **G02（身份与 OAuth 委托）** | `OAuthDelegationHook`、`VerifiedDomainRegistry`、`AgentPrincipalContext`（新增可选 `audience`、`resource`、`expiresAt`、`allowedCaseIds`） | 位于 `apps/worker/src/agents/contracts.ts` 与 `oauth-hooks.ts`；支持短时过期、受众校验、案件级绑定与撤权即时生效。 |
| **G03（目录与案件持久化）** | `AgentCaseService`（支持重复组数组、子路径附件与单项补件）、`AgentCatalogService` | 位于 `apps/worker/src/agents/contracts.ts`。 |
| **G04 / G05（网页回退与提示词）** | `buildWebFallback`、`buildCopyablePrompt`、`integrations/examples/prompts.md` | 网页“交给我的 AI”面板可直接复用四语提示词与仅包含 `pasteAllowed=true` 的回填清单。 |
| **G08（独立验收测试）** | `runFullProtocolDemo` (`integrations/test-client/run-protocol-demo.ts`)、`McpStreamableHttpClient`、`A2AClient`、`AssistantDiscoveryClient` | 可直接复用本地 11 阶段协议测试客户端，并在 staging HTTPS 环境中按 `integrations/INTEROPERABILITY-MATRIX.md` 逐项登记第三方品牌客户端真实结果。 |

## 6. 未决风险与诚实阻塞项

1. **真实外部品牌客户端（EX-18 / AF-051）**：OpenAI ChatGPT、Google Gemini、Anthropic Claude、WorkBuddy 均为 `NOT_RUN`，Muse 为 `BLOCKED / NOT_RUN`，需公网 staging HTTPS 部署及对应平台获准测试工作区凭据后由 G08-C 实测。
2. **远端推送**：本机暂未登录 `myrust-go` 的 `gh` 凭据，本次全部改动已按功能在本地 `catalog/g06` 分支拆分提交并通过全量本地校验，待负责人登录 `myrust-go` 后推送远端。
