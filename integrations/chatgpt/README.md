# ChatGPT 自定义 MCP 接入与验证指南

> **兼容状态**：**NOT_RUN（未实测）** — 需在允许自定义 HTTPS MCP 的 ChatGPT 测试工作区对接真实 staging HTTPS 端点完成实测。实测仅记录该工作区状态，不宣称已上架官方应用目录。

## 1. 连接配置

1. 确保目标 A2A Form 实例已通过 HTTPS 发布，且 `/.well-known/oauth-protected-resource` 与 `/mcp` 可达。
2. 参考 `integrations/chatgpt/mcp-config.example.json`，在允许自定义 MCP 的测试工作区添加服务器地址 `https://{verified-tenant-host}/mcp`。
3. 完成 OAuth 授权后，核对工具列表**严格仅包含**以下 8 个工具：
   - 只读：`get_form`、`list_my_cases`、`get_case`
   - 写入/检查：`create_case`、`patch_case`、`upload_attachment`、`precheck_case`、`request_confirmation`
4. 确认工具列表中**不存在**任何可代用户提交、批准、退补或撤回的工具。

## 2. 确认边界与附件降级

- ChatGPT 调用 `request_confirmation` 后只会拿到 `confirmationUrl` 与过期时间；在用户本人于浏览器完成确认并由 `get_case` 读到正式 `receiptId` 前，助手不得宣称“已提交”或“机构已收件”。
- 若测试工作区不支持受控二进制附件传递给 `upload_attachment`：
  1. 由助手完成非 `webOnly` 文本/日期字段填报。
  2. 引导用户在同源表单网页上传附件。
  3. 上传完成后，助手调用 `get_case` 读取最新 `version`，再执行 `precheck_case` 与 `request_confirmation`。

## 3. 工作区禁用自定义 MCP 时的降级路径

- 当工作区策略禁用自定义 MCP 时，不要求用户粘贴任何凭据或上传附件到聊天。
- 引导用户直接打开原 HTTPS 表单网页，并仅参考 `integrations/examples/web-fallback.md` 复制 `pasteAllowed=true` 的普通字段。
