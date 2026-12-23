# 已知问题与未验证事项

更新日期：2026-12-23。验收结果以 [qa/results/acceptance-results.csv](../../qa/results/acceptance-results.csv) 为准。

## 尚未通过验收的用例

| 用例 | 状态 | 原因 |
|---|---|---|
| AF-003 外站 manifest 不接收资料 | NOT_RUN | 第五轮用仓库内的参考助手客户端执行，只能作为参考证据。计划证据要求真实助手客户端和外站请求日志。第十三轮用 LLM 驱动的 MCP 客户端 @h1deya/mcp-client-cli 0.4.4 在本地从两种外站测试地址启动：客户端连接失败，外站收集端收到 0 个请求。该客户端把地址当作 MCP 端点，不读取页面或 manifest，而且不是获准的真实助手，仍需用获准的真实助手客户端实测。 |
| AF-032 完全离线部署 | NOT_RUN | P1，安排在后续发行。第十三轮在 `44b6c2a` 上重跑本地离线演练（无外网的网络命名空间）：补件、收齐、重启后 caseId、回执和附件一致，浏览器请求全部发往本机。但没有本地账号，唯一不依赖云端的登录是仅限本机回环地址、不做身份验证的测试登录；也没有离线发行包。 |
| AF-034 开源版和 SaaS 同码同测 | NOT_RUN | 第十轮用同一版本 `e5ec41e` 对比了本地运行的自托管配置和预发布环境，9 个场景中 8 个一致，另一个只是代理名片显示名称不同。自托管一侧不是部署好的实例，预发布环境当时存不住附件内容（上传缺陷已在第十一轮修复，但 R2 仍不可用）。 |
| AF-043 客户自有 Cloudflare 账号独立交付 | NOT_RUN | 需要另一个 Cloudflare 账号。 |
| AF-048 预发布与生产分离 | PASS（模板审查） | 已有基于模板的配置审查和发布检查。真实环境资源需要部署后核对。 |
| AF-050 回滚演练与单据恢复 | NOT_RUN | 第十轮在预发布环境执行了演练：Worker 回滚后再切回，申请和回执记录保持不变；恢复点导入隔离数据库后记录一致。附件内容因为没有 R2 无法验证恢复。 |
| AF-051 真实助手首次安装和续办 | NOT_RUN | 需要获准的真实 MCP 客户端。MCP Inspector 2.20.0（开发工具）在预发布环境只拿到普通表单链接也能完成授权，但这不能代替真实助手实测。第十三轮在本地用 @h1deya/mcp-client-cli 0.4.4（LLM 驱动）把普通表单链接配置为 MCP 地址，完成了首次填报、补件续办，caseId 不变，两份回执；但它不支持自行发起 OAuth，使用的是预先签发的令牌，也不是获准的助手。@wong2/mcp-cli 2.0.0 能从普通链接列出工具，但选择需要授权的工具时在客户端内部崩溃。 |
| AF-053 客户外部域名自助接入 | NOT_RUN | P1。第十三轮在 `44b6c2a` 上重跑本地演练（DNS 和证书为模拟）：未完成验证或证书未就绪时不返回申请数据，解绑后原会话和代理令牌在该域名上返回 401，重新加入需要新令牌。非本地环境没有真实的 DNS TXT 和证书校验，没有客户主机名接入和客户域名下的登录。 |

## 产品与运行限制

- 没有配置 R2 文件存储时，`/readyz` 返回 503，附件无法保存。预发布环境目前属于这种情况。第十一轮之前，托管环境没有 R2 时上传仍返回 200，但文件内容只留在处理请求的实例内存中，之后大多读不回来。第十一轮起，托管环境没有持久文件存储时，网页、MCP 和 A2A 的上传都返回 503 `FILE_STORAGE_UNAVAILABLE`，不写入附件记录，草稿保留。
- 演示登录依赖机构的 OIDC 配置。未配置时只能使用本地测试登录，而本地测试登录只在 `APP_ENV=local` 且回环地址下可用。
- 第七轮之前，Worker 没有接入真实的 OIDC ID token 校验器，`/auth/callback` 一律返回 503 `IDENTITY_SERVICE_UNCONFIGURED`，机构登录无法完成。第七轮接入了真实校验器（见下文“OIDC 登录校验”）。第七轮及之后的版本已部署到预发布环境，演示登录可以通过机构 OIDC 流程完成。
- 机构登录中，某个 `(issuer, sub)` 如果没有对应的 `identity_links` 记录，会自动新建一个没有任何角色的主体并建立关联。它不会按邮箱合并，也不会获得任何权限，但会在库中留下记录。是否改为只允许预先关联的主体登录，尚未决定。

## OIDC 登录校验（第七轮）

- Worker 使用 `RemoteOidcTokenVerifier`（`packages/adapters/identity/src/remote-oidc-verifier.ts`）。它以公共客户端方式携带 `code_verifier` 和 `client_id` 向 `token_endpoint` 换取令牌，不发送客户端密钥（`oidc_providers` 表也没有密钥字段）。
- 通过 `{issuer}/.well-known/openid-configuration` 发现 `jwks_uri`，发现文档和 JWKS 在内存中按 issuer 缓存 10 分钟。遇到未知 `kid` 时最多每 60 秒刷新一次 JWKS。
- 只接受 RS256 和 ES256，拒绝 `none`、HS* 以及其他算法；发现文档声明了 `id_token_signing_alg_values_supported` 时，算法还必须在其中。
- 校验签名后返回 `iss`、`sub`、`aud`、`nonce`、`exp`、`iat`，`OidcAuthService` 原有的 iss、aud、nonce、exp 检查保持不变。
- 网络错误、超时（每次外呼 5 秒）、重定向、未知 `kid`、签名错误、发现文档的 issuer 与配置不一致时，一律拒绝登录。
- issuer 和各端点必须使用 HTTPS。只有 `APP_ENV=local` 时，回环地址（localhost、127.0.0.1、::1）可以使用 HTTP。
- 测试专用的 `MockOidcTokenVerifier` 不会接入 Worker，构建产物中不含它。
- 已验证范围：单元测试（本地假身份源和生成的密钥）和本地 Worker 端到端登录（回环地址上的本地身份源）。尚未对真实的第三方 OIDC 身份源或预发布环境验证。
- 本地 `wrangler dev` 不会自动触发 Cron，需要手动调用 `/cdn-cgi/local/scheduled`。
- 本地 D1 中有一批历史 outbox 事件状态为 DEAD，原因是 `NO_RECIPIENT`。它们产生于通知收件人解析修复之前，尚未决定是否重放。
- 提取结果依赖 PDF 文本。扫描件或无法识别的内容会进入人工复核，不会自动判定。
- 自定义域名验证在本地使用模拟的 DNS 和证书状态。真实 DNS 和证书流程需要在部署环境验证。
- 已加入通用多表单支持（按表单定义判定规则，附供应商入驻、政务事项、费用报销样例）。仍有少量安家补贴字段残留，见[交付清单](delivery-checklist.md)。
- 部署后的表单管理页 `/admin/forms` 只能列出表单，不能在界面上新建、编辑或发布。管理接口具备这些能力，见[交付清单](delivery-checklist.md)。
- `6aedf2c` 的 CI `verify` 第一次运行时，`upload-without-storage.test.ts` 在准备数据阶段出现外键错误，重跑通过。原因是并行测试可能读到正在被重新生成的本地种子文件。已在 `c3efecf` 修复。

## 文档

- README 已在第六轮更新，说明仓库中已有可运行的 Web 应用和 Worker。
- 交付项的核对结果见[交付清单](delivery-checklist.md)。
