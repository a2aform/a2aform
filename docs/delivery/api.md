# API 文档

机器接口的正式定义是 [OpenAPI 3.1](../../contracts/openapi.yaml)，共 45 个操作。助手工具与 HTTP 操作的对应关系见 [代理约定](../../contracts/agent-integration.md)。本页按用途归纳这些接口，细节以 OpenAPI 为准。

## 通用约定

- 路径前缀为 `/api/v1`。错误响应是 JSON，包含 `code`、`message` 和 `requestId`。
- 浏览器会话使用 `__Host-a2aform` Cookie。写请求必须同源，并带 `X-CSRF-Token`。
- 写请求带 `Idempotency-Key`。同一个键重试会返回原结果，不会重复建单或重复提交。
- 修改案件时带当前 `version`。版本过期返回 409 `VERSION_CONFLICT`。
- `Accept-Language` 支持 `zh-CN`、`en`、`ja`、`es`，其他语言回退到 `zh-CN`。

## 发现

| 接口 | 说明 |
|---|---|
| `GET /f/{slug}` | 表单入口页。响应头 `Link` 和页面中的 `link rel="alternate"` 指向同源 manifest。 |
| `GET /api/v1/forms/{slug}/manifest` | 公开表单定义：版本、字段、规则和通道开关。私有表单要求登录。 |
| `GET /.well-known/agent-card.json` | A2A Agent Card，见 [MCP 与 A2A](mcp-a2a.md)。 |
| `GET /.well-known/oauth-protected-resource` | 委托授权的资源元数据。 |
| `GET /.well-known/oauth-protected-resource/mcp` | MCP 端点的路径式受保护资源元数据（RFC 9728）。 |
| `GET /.well-known/oauth-authorization-server`、`GET /.well-known/openid-configuration` | 授权服务器元数据（RFC 8414）。 |
| `POST /oauth/register` | 通用 MCP 客户端动态注册（RFC 7591），仅公共客户端。 |
| `GET /oauth/authorize` | 浏览器授权端点。未登录先走机构 OIDC 登录，登录后由申请人本人选择表单并同意。 |
| `POST /oauth/authorize` | 授权页表单提交；网页应用的 JSON 授权保持不变。 |
| `POST /oauth/token` | 授权码换令牌，支持表单编码和原有 JSON。 |

## 申请人

| 接口 | 说明 |
|---|---|
| `GET /api/v1/forms/{slug}/cases` | 列出本人的申请。匿名请求返回 401 `UNAUTHENTICATED`。 |
| `POST /api/v1/forms/{slug}/cases` | 新建草稿。 |
| `GET /api/v1/cases/{caseId}` | 读取本人案件：状态、版本、字段、附件、回执和当前补件范围。 |
| `PATCH /api/v1/cases/{caseId}` | 修改字段。补件期间只能修改补件范围内的字段，否则返回 403 `FIELD_NOT_ALLOWED`。 |
| `POST /api/v1/cases/{caseId}/attachments` | 以 multipart 上传或替换附件（PDF、JPEG、PNG）。 |
| `POST /api/v1/cases/{caseId}/prechecks` | 服务端预检，返回 `passed` 和问题码，例如 `LEASE_NO_MISMATCH`。 |
| `POST /api/v1/cases/{caseId}/confirmations` | 生成 10 分钟有效的本人确认入口。预检未通过时返回 409 `PRECHECK_REQUIRED`。 |
| `GET /confirm/{confirmationId}` | 本人确认页。打开只展示内容，不会提交。 |
| `POST /api/v1/confirmations/{confirmationId}/approve` | 本人确认并提交，生成回执。助手不能调用。 |
| `POST /api/v1/cases/{caseId}/withdraw` | 本人撤回。 |
| `GET /api/v1/cases/{caseId}/extractions`、`POST /api/v1/cases/{caseId}/extraction-corrections` | 查看提取结果，并在提交前纠正提取值。 |

## 经办与管理

| 接口 | 说明 |
|---|---|
| `GET /api/v1/staff/inbox` | 经办队列，按 `nextCursor` 翻页。 |
| `GET /api/v1/staff/cases/{caseId}/submissions/{receiptId}` | 某一轮提交的快照和与上一轮的差异。 |
| `GET /api/v1/cases/{caseId}/submissions/{receiptId}/files/{key}` | 经办人读取该轮提交的附件原件。 |
| `POST /api/v1/staff/cases/{caseId}/assign` | 分配经办人。 |
| `POST /api/v1/cases/{caseId}/corrections` | 要求补件，只指定需要修改的字段。 |
| `POST /api/v1/cases/{caseId}/review` | 确认材料收齐。 |
| `POST /api/v1/staff/cases/{caseId}/resolve-exception` | 处理人工复核例外。 |
| `GET/POST /api/v1/admin/forms`、`GET /api/v1/admin/forms/{slug}` | 表单列表、创建草案、读取草案。 |
| `POST .../preview`、`.../publish`、`.../pause`、`.../resume`、`.../channels`、`GET .../share`、`.../qr.svg` | 预览、发布、暂停、恢复、通道开关和分享。 |
| `GET/POST /api/v1/admin/domains`、`GET /api/v1/admin/domains/{hostname}`、`POST .../verify`、`DELETE /api/v1/admin/domains/{hostname}` | 自定义域名绑定、验证与解绑。同一机构再次申请已生效的域名时幂等返回 ACTIVE。 |

## 助手通道

| 接口 | 说明 |
|---|---|
| `POST /mcp` | MCP Streamable HTTP，8 个委托工具。 |
| `POST /a2a` | A2A v1.0.1 JSON-RPC。 |

两个通道都没有提交、审批、要求补件或撤回的工具。正式提交始终由本人在网页上确认。

## 运行状态

- `GET /healthz` 返回 `coreSha`。
- `GET /readyz` 检查 D1、文件存储和静态资源。

## 仅本地可用

`APP_ENV=local` 且请求来自回环地址时，`POST /auth/local-login` 和 `/local/test/*` 可用于测试。其他环境不提供这些接口。
