# A2A Form 本地独立协议测试客户端（G06）

无需任何外部云服务、真实 OAuth 账号或第三方大模型 API，一条命令即可在本地真实 HTTP 环回端口完整演练 **MCP Streamable HTTP (`2025-06-18`) + A2A (`v1.0.1`) + RFC 9728 OAuth 元数据 + 8 类链接发现 + 隔离模拟练习 + 重复组单项补件与双回执** 全链路。

> **证据类型说明**：本客户端运行在本地模拟服务（`local-mock-http` + `deterministic-simulator`）之上，仅证明协议实现与本地端到端语义正确，**不冒充任何真实外部品牌客户端（ChatGPT / Gemini / Claude / WorkBuddy / Muse）的实测结论**。

## 运行命令

```bash
# 人类可读摘要输出
node integrations/test-client/run-protocol-demo.ts

# 机器可读 JSON 输出
node integrations/test-client/run-protocol-demo.ts --json

# 作为自动化单测运行
node --test integrations/test-client/test-client.test.ts
```

## 覆盖的 11 个验证阶段

1. **MCP 初始化、30 工具注册审计与全球目录检索**：核验 `DS160` 归一化命中 `DS-160` 表单索引、官方指南与模拟练习三类可区分资源，且不存在任何代提交或自动投稿工具。
2. **普通 HTTPS 链接零副作用发现**：依次发现 `public_index`、`guide`、`template_detail`、`downloadable_template`、`simulation`、`official_form`，核验 `sideEffectsPerformed === 0` 且正式申请数为 `0`。
3. **表单结构、要求、字段解释与提示注入防护**：验证重复组子附件路径 `employmentHistory[1].proof` 解释及恶意提示注入剥离。
4. **双助手模拟演练与 `403 SIMULATION_ONLY` 隔离**：演练 DS-160 日期冲突修复，核验尝试升级模拟为实办返回 `403 SIMULATION_ONLY`，清空答案后无残留且零正式副作用。
5. **正式草稿、重复组与 `webOnly` 隔离**：在 `onboarding-official` 创建正式草稿、写入重复组 `employmentHistory` 与附件，确认 `webOnly` 字段对代理完全不可见且不可写。
6. **服务端预检与收件助手校验**：确认选择 `onsite` 现场领用后隐藏的 `shippingAddress` 不触发必填阻断。
7. **确认链接失效保护、反伪造与首次浏览器确认**：修改待确认草稿后旧确认立即返回 `409 CONFIRMATION_INVALIDATED`，拒绝 `confirmed: true` 注入，由模拟浏览器本人确认生成首份回执。
8. **经办人发起重复组单项补件**：仅退回 `employmentHistory[1].proof`。
9. **关闭对话后重发同一原始链接跨会话续办**：全新客户端重新授权后调用 `discover_form`，自动识别为 `correction_request` 并定位原 `caseId`。
10. **单项补件越界拦截与二次确认双回执**：修改未退回字段或 `employmentHistory[0].proof` 返回 `403 FIELD_NOT_ALLOWED`，仅替换 `employmentHistory[1].proof` 并经 `request_resubmission` 由本人二次确认，在同一 `caseId` 下产生 2 份连续回执。
11. **独立 A2A v1.0.1 客户端闭环**：读取 `/.well-known/agent-card.json`（含 `a2a-form` v1.0 命名空间扩展），完成 `INPUT_REQUIRED` → 补件 → `AUTH_REQUIRED` → 浏览器确认 → `TASK_STATE_COMPLETED`。
