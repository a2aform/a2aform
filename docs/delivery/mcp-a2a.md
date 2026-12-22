# MCP 与 A2A

两个助手通道调用同一个业务服务，规则与网页一致。工具映射见 [代理约定](../../contracts/agent-integration.md)，客户端接入步骤见 [客户端指南](../../integrations/README.md)。

## MCP（Streamable HTTP）

- 端点：`POST /mcp`，JSON-RPC 2.0。
- 授权：OAuth 2.1 委托授权。资源元数据在 `/.well-known/oauth-protected-resource`。
- 权限范围：`form.read`、`case.read`、`case.write`、`attachment.write`、`case.check`、`confirmation.request`。
- 8 个工具：`get_form`、`list_my_cases`、`get_case`、`create_case`、`patch_case`、`upload_attachment`、`precheck_case`、`request_confirmation`。
- 没有提交工具。`request_confirmation` 只返回本人确认链接，由本人在浏览器确认。
- `webOnly` 字段不能通过工具读写。
- 表单或实例关闭 MCP 时，请求返回 403，错误码 `CHANNEL_DISABLED` 或 `FORBIDDEN`。

## A2A（v1.0.1）

- Agent Card：`GET /.well-known/agent-card.json`。本地 Worker 返回的主要内容：
  - `protocolVersion`: `1.0.1`
  - `url`: 同源 `/a2a`
  - `capabilities`: `streaming=false`、`pushNotifications=false`、`stateTransitionHistory=true`
  - `securitySchemes.oauth2`：授权码流程，权限范围同上
  - `skills`：`form.prepare`、`form.status`，不列出私有表单
- 端点：`POST /a2a`，JSON-RPC。业务数据放在 `profile: "a2a-form/0.1"` 的结构化内容里。
- 任务状态：
  - 缺件或校验不通过时为 `TASK_STATE_INPUT_REQUIRED`，更正后继续同一个任务。
  - 等待本人确认时为 `TASK_STATE_AUTH_REQUIRED`。
  - 服务端已有回执后才返回 `TASK_STATE_COMPLETED`。
- 补件发生在原任务结束之后时，助手在同一个 `contextId` 下新建任务，沿用原 `caseId`。
- 取消 A2A 任务只停止这一次代理执行，不会撤回申请，也不会删除回执。

## 发现安全

助手从普通链接发现 manifest 时只信任同源定义。跨源 manifest 或跳转到外站的地址不会被当作可信入口，见 [助手发现规则](../../integrations/discovery/README.md)。

## 实测状态

本地 MCP 测试端和独立 A2A 客户端的结果属于本地测试。第三方品牌客户端尚未实测，状态见 [integrations/README.md](../../integrations/README.md)。
