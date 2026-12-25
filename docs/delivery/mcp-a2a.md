# MCP 与 A2A

两个助手通道调用同一个业务服务，规则与网页一致。工具映射见 [代理约定](../../contracts/agent-integration.md)，客户端接入步骤见 [客户端指南](../../integrations/README.md)。

## MCP（Streamable HTTP）

- 端点：`POST /mcp`，JSON-RPC 2.0。
- 授权：OAuth 2.1 委托授权（授权码 + PKCE S256，仅公共客户端）。通用 MCP 客户端按以下顺序发现并授权：
  1. 未授权的 MCP 请求返回 401，`WWW-Authenticate` 带 `resource_metadata` 和所需 `scope`。
  2. 受保护资源元数据（RFC 9728）：`/.well-known/oauth-protected-resource`（`resource` 为机构来源）和路径式 `/.well-known/oauth-protected-resource/mcp`（`resource` 为 `{origin}/mcp`）。两者的 `authorization_servers` 都指向同一来源。
  3. 授权服务器元数据（RFC 8414）：`/.well-known/oauth-authorization-server`；`/.well-known/openid-configuration` 返回同一文档。
  4. 动态客户端注册（RFC 7591）：`POST /oauth/register`，返回公共客户端 `client_id`，不签发密钥。`redirect_uris` 最多 5 个、每个最多 512 个字符，只接受 https 或回环地址上的 http。接口无需认证，按客户端 IP（每小时 20 次）和机构（每小时 200 次）限流，超限返回 429；每个机构最多保存 1000 个注册。从未完成授权且 7 天未使用的注册、以及 90 天未使用的注册，由定时清理任务删除。

  5. 浏览器授权：`GET /oauth/authorize`。未登录时先经 `/auth/login` 完成机构 OIDC 登录，再回到授权请求。申请人本人在授权页选择表单并同意或拒绝。授权页只列出该申请人可以通过 MCP 办理的表单：已发布、已启用 MCP 通道，且按表单可见性规则对该申请人可见（私有表单的允许名单不包含该申请人时不显示）。表单超过 8 个时改为下拉选择；授权页有 zh-CN、en、ja、es 四种语言。同意后带 `code`、`state`、`iss` 跳回客户端登记的 `redirect_uri`。
  6. 令牌：`POST /oauth/token` 接受标准的 `application/x-www-form-urlencoded` 请求，也继续接受原有 JSON 请求。不签发刷新令牌，授权默认 1 小时后过期。
  - 网页应用原有的 JSON `POST /oauth/authorize` 保持不变。
  - 授权只授予所选表单和允许的权限范围，永远不包含确认、提交或撤回申请。`request_confirmation` 只返回本人确认链接。
  - Client ID Metadata Documents 暂未实现；不支持动态注册的客户端需要预注册，目前没有预注册入口。
- 权限范围：`form.read`、`case.read`、`case.write`、`attachment.write`、`case.check`、`confirmation.request`。
- 8 个工具：`get_form`、`list_my_cases`、`get_case`、`create_case`、`patch_case`、`upload_attachment`、`precheck_case`、`request_confirmation`。
- 没有提交工具。`request_confirmation` 只返回本人确认链接，由本人在浏览器确认。
- `webOnly` 字段不能通过工具读写。
- 表单或实例关闭 MCP 时，请求返回 403，错误码 `CHANNEL_DISABLED` 或 `FORBIDDEN`。

## 从普通表单链接发现 MCP 与 A2A

普通链接 `/f/{slug}` 仍然是人和助手共用的入口：

- 浏览器 `GET /f/{slug}` 返回 HTML。响应头 `Link` 和页面 `<link>` 除了原有的同源 manifest（`rel="alternate"; type="application/json"`，保持第一项）外，还列出同源 `/mcp`（`rel="mcp"`）和 `/.well-known/agent-card.json`（`rel="agent-card"`）。所有地址都是相对路径。
- manifest 响应增加 `endpoints`，只含相对路径：`form`、`manifest`，表单启用 MCP 时有 `mcp`（`/mcp`），启用 A2A 时有 `a2a`（`/a2a`）和 `agentCard`。存储的表单定义不变。
- 通用 MCP 客户端拿到普通链接后，会直接向该链接 POST Streamable HTTP 请求。`POST /f/{slug}` 在请求是 JSON（`Content-Type: application/json`）且 `Accept` 同时包含 `application/json` 和 `text/event-stream` 时，由与 `POST /mcp` 相同的 MCP 处理器处理，包括 401 `WWW-Authenticate` 授权发现、租户校验和 `formUrl` 来源校验。其他 POST 仍返回 405，`GET` 仍返回网页。实例关闭 MCP（`ENABLE_MCP=false`）时同样拒绝。
- A2A 客户端按 A2A 规范从同源 `/.well-known/agent-card.json` 发现代理；表单页和 manifest 现在指向该地址。
- 发现规则不变：只信任同源定义，跨源 manifest 或跳转到外站的地址仍被拒绝（AF-003）。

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

## 重复分组

MCP 和 A2A 对重复分组（`type: "group"`）的读写和预检约定见 [代理约定](../../contracts/agent-integration.md#六重复分组第三段)。助手读取表单时能看到分组的子字段、`minItems` 和 `maxItems`；填写时分组答案是条目对象数组；预检用 `groupKey[index].childKey` 指出第几条的哪个子字段有问题，并按请求语言返回提示。助手仍然不能确认或提交。
