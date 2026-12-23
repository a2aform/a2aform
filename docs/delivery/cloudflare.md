# 自建手册 · Cloudflare 首版

**适用阶段。** 仓库已包含可运行的 Web 应用、Worker 和正式迁移 `migrations/d1/0001`–`0005`，本地运行见 README。本手册说明如何在机构自己的 Cloudflare 账号上交付。仓库不包含任何云账号信息。示例模板仅用于本地开发，未绑定公开域名。不要把候选 SQL 当作线上迁移。客户自有账号上的独立交付（AF-043）尚未验证。

## 1. 选择资源边界

机构拥有自己的 Cloudflare 账号、OIDC 身份源、私有附件存储和通知服务。自建实例无须平台托管账号。每个实例部署同一套 TypeScript Worker 和 React 静态资源。单租户也要保留租户检查。外部模型和邮件可关闭，处理结果在站内可查。断网环境另列后续适配。

| 用途 | 绑定与默认名 | 要确认的事项 |
|---|---|---|
| HTTP、消息与定时入口 | a2aform-self | 导出 fetch、queue、scheduled。使用 [Worker 优先的静态路由](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/) |
| 数据库 | DB → a2aform-self-db | 仅使用已审查的 migrations/d1。按[迁移说明](https://developers.cloudflare.com/d1/reference/migrations/)登记顺序和备份点 |
| 附件 | FILES → a2aform-self-files | 关闭公开访问。只从受权 Worker 返回已检查且仍在保留期的文件 |
| 通知 | NOTIFY_QUEUE → a2aform-self-notify | 配同名 -dlq，接收失败事件。按[队列至少一次投递](https://developers.cloudflare.com/queues/reference/delivery-guarantees/)设计消费去重 |
| 静态资源 | ASSETS → dist/public | 未识别 API 不能返回首页。私有 HTML 和数据禁止共享缓存 |
| 定时任务 | `*/5 * * * *` | 恢复 outbox、处理失效与清理，使用可续跑的有限批次。定期对账死信 |

生产、预发布各用不同名称、数据库 ID、桶、队列、身份客户端和密钥。启用产品前核实账号功能、存储地区要求、配额、费用、保留规则和处理服务许可。任何试点默认只用合成资料。

## 2. 本地构建和预检

候选发布必须含 pnpm 锁文件、构建任务和正式迁移。预计 Node 24、pnpm 10.33.0、项目锁定的 Wrangler 4.176.0。先按 README 安装 Python 检查依赖。以下为 Bash，每次从干净的已审核提交开始。

```bash
set -euo pipefail
python -B tools/verify.py
pnpm install --frozen-lockfile
pnpm verify
pnpm build
pnpm test:e2e
test -s dist/worker/index.js
test -s dist/public/index.html
test -d migrations/d1
W="$PWD/node_modules/.bin/wrangler"
CFG="$PWD/deploy/wrangler.self.jsonc"
test ! -e "$CFG"
cp deploy/wrangler.example.jsonc "$CFG"
"$W" d1 migrations apply DB --local --config "$CFG"
"$W" deploy --dry-run --config "$CFG" --outdir "$PWD/dist/dry-self"
"$W" dev --local --config "$CFG" --port 8787
```

使用显式测试身份适配器和本地邮件桩。假账号仅允许在 local 且回环地址生效。另开终端执行 `APP_ORIGIN=http://localhost:8787 pnpm smoke`，完整跑[手册](../product/manual.md)。预检通过仍不能证明云资源、扫描服务或真实 OAuth 可用。

## 3. 自有账号上的独立环境

下列命令会创建云资源并可能计费，只在目标账号获准后执行。先用 `"$W" whoami` 在受控终端核对账号和目标，检查同名资源并登记所有权。已有资源核对后复用，禁止随意重建。不同实例需统一修改命令与模板中的前缀。

```bash
"$W" d1 create a2aform-self-db
"$W" r2 bucket create a2aform-self-files
"$W" queues create a2aform-self-notify
"$W" queues create a2aform-self-notify-dlq
```

编辑本地忽略的 `deploy/wrangler.self.jsonc`，保留相对路径。使用对应数据库的真实 ID，固定 `CORE_SHA` 到构建提交，设置 `APP_ENV` 为 staging 或 production。将 `APP_ORIGIN` 设为唯一的 HTTPS 来源，无路径。只选一种入口。

- 独立验证环境可启用 `workers_dev`，用实际分配的 workers.dev 地址，保持 `preview_urls=false`。进入应用前先做访问限制。
- 正式环境使用已有控制权且未承载其他站点的主机，保持 `workers_dev=false`，配置 `"routes":[{"pattern":"forms.example.org","custom_domain":true}]` 并换成实际主机。按 [Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) 核验区域、证书和路由。未完成租户映射前业务路径保持关闭。

把 `OIDC_ISSUER` 与 `OIDC_CLIENT_ID` 指向本机构的已验证配置，注册 `APP_ORIGIN/auth/callback`。机构登录的身份源配置保存在 D1 的 `oidc_providers` 表中（每个租户一行：issuer、client_id、authorization_endpoint、token_endpoint、redirect_uri）。Worker 以公共客户端加 PKCE 的方式换取令牌，通过 issuer 的发现文档取得 JWKS 并校验 ID token 签名，只接受 RS256 和 ES256。issuer 和各端点必须使用 HTTPS，只有本地开发可以用回环 HTTP。登录主体通过 `identity_links` 表按 `(tenant_id, issuer, sub)` 关联。开启代理前配置委托授权与资源发现。使用邮件时增加 `EMAIL_ACCOUNT_ID`、`EMAIL_FROM` 并校验发信域。自建关闭邮件时不需要邮件凭据。文件检查服务由机构选择，未配置时保持上传禁用，不能收真实材料或通过附件场景。

`SESSION_SECRET`、`OIDC_CLIENT_SECRET` 和可选 `EMAIL_API_TOKEN`、扫描服务所需凭据仅从密管服务挂载。Cloudflare CLI 的权限令牌不进入 Worker。[Secrets 文档](https://developers.cloudflare.com/workers/configuration/secrets/)说明运行时绑定。任何审批记录都只能写密钥名称和轮换时间。

## 4. 迁移、启动与退出

把 `RUNTIME_SECRETS_FILE` 指向仓库外、只读且短期挂载的密钥文件。先验证 Wrangler 帮助、备份、回退目标和迁移兼容性。远程命令只用于已经批准的环境。不要发布占位符或本地模式的配置。

```bash
set +x
test -r "$RUNTIME_SECRETS_FILE"
"$W" deploy --dry-run --config "$CFG" --outdir "$PWD/dist/dry-self"
"$W" d1 migrations list DB --remote --config "$CFG"
"$W" d1 migrations apply DB --remote --config "$CFG"
"$W" deploy --config "$CFG" --secrets-file "$RUNTIME_SECRETS_FILE"
APP_ORIGIN="$APP_ORIGIN" pnpm smoke
```

G00 与 G02 需提供受控初始化命令，原子创建机构、验证域名映射、设初始管理者、经办与专员，重复执行不得额外授权。初始化使用经验证的机构登录主体。绝不开放“首个注册人自动成为管理员”。之后由负责人发布四语模板，跑 AF-043、044、045、049 及完整 P0。验证实际工作流前保持对公众关闭。

升级前保存 Worker 版本、D1 可恢复点、按对象键的私有 R2 副本及对应清单。异常时先暂停写入和消费者，定位最后兼容版本，按 [Workers 回滚](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/)切回。Worker 回滚不会自动恢复业务数据。需要恢复时先在隔离资源核对数据库、两份回执和对象，核查新写入与邮件对账，再由负责人恢复入口。任何销毁或退出应先核实导出、保留和备份过期要求。
