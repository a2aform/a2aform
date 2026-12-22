# WorkBuddy 接入与使用指南

> **兼容状态**：**NOT_RUN（未实测）** — 本手册与 `connector-metadata.json` 为按 `contracts/agent-integration.md` 与 `docs/engineering/clients.md` 准备的接入基线；实际兼容结论需在 staging HTTPS 部署及获准的 WorkBuddy 工作区完成 AF-051 后更新。

## 1. 接入前置条件

1. 机构已在 Cloudflare 完成部署并启用 HTTPS 固定域名（例如 `https://forms.example.org`）。
2. 机构管理员已完成代理 OAuth 授权服务配置，并在表单设置中开启 `capabilities.mcp = true`。
3. WorkBuddy 工作区策略允许安装并授权外部 MCP + Skill 连接器。

## 2. 安装与授权配置

1. 在 WorkBuddy 连接器管理中导入 `integrations/workbuddy/connector-metadata.json`（将 `{verified-tenant-host}` 替换为机构已核验的 HTTPS 域名）。
2. WorkBuddy 通过 `GET https://{host}/.well-known/oauth-protected-resource` 自动发现授权服务器，并使用 OAuth 2.1 + PKCE 完成用户授权。
3. 授权卡必须向申请人清晰展示：收件机构、用途、授权表单范围、允许操作（读/写/上传/预检/请求确认）、到期时间及撤销入口（`POST /api/v1/me/grants/{id}/revoke`）。
4. **严禁**让用户在聊天框粘贴 Access Token、Cookie 或账号密码。

## 3. 推荐用户提示词（首办与补件续办）

```text
请帮我办理 https://forms.example.org/f/relocation 。先看看我是否已经有申请（尤其是待补件的），只使用我选的文件。检查后告诉我还缺什么，等我本人确认再交。
```

## 4. 预期工具调用顺序

1. `get_form`（读取同源 manifest 与规则）
2. `list_my_cases`（优先提示 `NEEDS_INFO`，其次 `DRAFT`，多条记录交由本人选择）
3. `create_case`（仅在明确需要新单时调用）或 `get_case`（续办原单）
4. `patch_case`（仅写入授权的非 `webOnly` 字段）
5. `upload_attachment`（仅通过受控文件句柄上传用户选择的文件；若客户端不支持附件上传，请引导本人打开原表单网页上传后重读 `get_case` 获取新 `version`）
6. `precheck_case`（服务端确定性预检；`passed=false` 时仅要求修正问题项）
7. `request_confirmation`（获取 `confirmationUrl`，提示本人在浏览器打开并点击“确认并提交”）

## 5. 网页降级路径

- 当 WorkBuddy 未启用自定义连接器、OAuth 回调受限、或机构关闭 `capabilities.mcp` 时：
  1. 立即停止工具调用，不提示用户粘贴任何令牌或隐私字段。
  2. 直接给出原始 HTTPS 表单链接（`https://{host}/f/{slug}`）。
  3. 如需辅助填报，仅按 `integrations/examples/web-fallback.md` 提供 `pasteAllowed=true` 的非敏感字段清单。
