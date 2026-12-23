# 已知问题与未验证事项

更新日期：2026-12-23。验收结果以 [qa/results/acceptance-results.csv](../../qa/results/acceptance-results.csv) 为准。

## 尚未通过验收的用例

| 用例 | 状态 | 原因 |
|---|---|---|
| AF-003 外站 manifest 不接收资料 | NOT_RUN | 第五轮用仓库内的参考助手客户端执行，只能作为参考证据。计划证据要求真实助手客户端和外站请求日志，仍需用真实助手客户端实测。 |
| AF-032 完全离线部署 | NOT_RUN | P1，安排在后续发行。 |
| AF-034 开源版和 SaaS 同码同测 | NOT_RUN | 本地已对比自托管配置和托管配置形状。托管测试租户尚未对比。 |
| AF-043 客户自有 Cloudflare 账号独立交付 | NOT_RUN | 需要另一个 Cloudflare 账号。 |
| AF-048 预发布与生产分离 | PASS（模板审查） | 已有基于模板的配置审查和发布检查。真实环境资源需要部署后核对。 |
| AF-050 回滚演练与单据恢复 | NOT_RUN | 已有本地预演。预发布环境的演练尚未执行。 |
| AF-051 真实助手首次安装和续办 | NOT_RUN | 需要获准的真实 MCP 客户端。 |
| AF-053 客户外部域名自助接入 | NOT_RUN | P1。 |

## 产品与运行限制

- 没有配置 R2 文件存储时，`/readyz` 返回 503，附件无法保存。
- 演示登录依赖机构的 OIDC 配置。未配置时只能使用本地测试登录，而本地测试登录只在 `APP_ENV=local` 且回环地址下可用。
- 第七轮之前，Worker 没有接入真实的 OIDC ID token 校验器，`/auth/callback` 一律返回 503 `IDENTITY_SERVICE_UNCONFIGURED`，机构登录无法完成。第七轮接入了真实校验器（见下文“OIDC 登录校验”）。预发布环境仍运行第六轮版本，尚未部署第七轮。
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
- 多种表单的通用创建尚未决定是否纳入 MVP。

## 文档

- README 中“还没有可上线的 Web 应用、Worker”的描述已经过时，应用和 Worker 已在本仓库中实现。
