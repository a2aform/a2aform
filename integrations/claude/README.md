# Anthropic Claude Remote MCP 接入与验证指南

> **兼容状态**：**NOT_RUN（未实测）** — 当前环境无公网 staging HTTPS 部署与获准的 Claude Remote MCP 测试工作区凭据。本指南和配置模板遵循 MCP Streamable HTTP `2025-06-18` 与 RFC 9728 OAuth 2.1 规范准备，待真实测试环境完成 AF-051 后更新状态。

## 1. 连接配置

1. 参考 `integrations/claude/mcp-config.example.json`，在支持 Remote MCP（Streamable HTTP）的 Claude 客户端/工作区中添加机构 HTTPS 端点 `https://{verified-tenant-host}/mcp`（或直接添加普通表单链接 `https://{verified-tenant-host}/f/{slug}`）。
2. 如需启用 G06 扩展 30 工具集（含全球检索、8 类链接发现、隔离模拟演练与单项补件），可在受控客户端附加请求头 `x-a2aform-mcp-profile: extended` 或调用服务端开启 `toolProfile: "extended"`；默认模式暴露核心 8 工具。
3. 通过 `GET https://{verified-tenant-host}/.well-known/oauth-protected-resource` 完成 OAuth 2.1 + PKCE 申请人委托授权。**严禁**让用户在对话中粘贴 Token 或 Cookie。

## 2. 安全与确认边界

- Claude 永不具备代提交（`approveAndSubmit`）、自动投稿（`submit_contribution`）或将模拟升级为实办的权限。
- 涉及 `webOnly` 字段或客户端不支持受控本地文件句柄上传时，先由用户回到原 HTTPS 表单网页完成填写/上传，再由 Claude 调用 `get_draft` / `get_case` 读取最新 `version` 继续预检并生成 `confirmationUrl`。
- 最终正式提交必须由申请人本人在浏览器打开 `confirmationUrl` 核对后点击“确认并提交”。

## 3. 网页降级路径

当工作区未开启自定义 Remote MCP 时，停止工具调用，使用 `integrations/examples/prompts.md` 中的无工具提示词和 `integrations/examples/web-fallback.md` 的合规回填清单在原网页办理。
