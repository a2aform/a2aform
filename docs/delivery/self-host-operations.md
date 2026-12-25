# 自托管运维与回滚手册

本手册面向在自己的 Cloudflare 账号上运行 A2A Form 的机构。安装、资源创建和首次发布见 [Cloudflare 自建手册](cloudflare.md)。本手册只讲日常运维、升级和回滚。所有命令中的名称都是示例，执行前换成实际资源名。

## 离线内网部署与本地账号

没有互联网、不能使用云端登录的内网环境，可以使用第十六轮加入的离线发行包和本地账号，详见 [离线内网部署说明](offline-intranet-install.md)。要点：

- 只在 `APP_ENV=selfhosted` 时可用。`LOCAL_ACCOUNTS=true` 启用本地用户名/密码登录，`DEPLOYMENT_MODE=offline` 允许通过内网主机名或 IP 以普通 HTTP 访问。托管环境（`APP_ENV=staging` 或 `production`）即使设置了这些开关，也不会启用。
- 需要迁移 `0006_local_accounts.sql`，它只新增 `local_accounts` 和 `local_login_throttle` 表及索引。
- 本地账号由管理员用发行包中的 `local-accounts.mjs` 创建、重置密码、停用、启用和解锁；没有自助修改或找回密码。
- 普通 HTTP 不加密，只适用于受信任的内网。

## 日常检查

| 项目 | 方法 | 异常时 |
|---|---|---|
| 存活 | `GET /healthz`，核对返回的 `coreSha` 是否为已发布版本 | 与发布记录不一致时停止发布流程并核查 |
| 就绪 | `GET /readyz`，检查 `db`、`files`、`assets` | `files` 异常通常表示没有绑定 R2，附件无法保存 |
| 通知队列 | 查看队列和死信队列 `*-notify-dlq` 的积压 | 邮件故障不影响收件，站内状态仍完整；恢复后重放死信 |
| 定时任务 | Cron `*/5 * * * *` 负责 outbox 恢复、失效处理和孤儿文件清理 | 长时间未运行时检查 Cron 配置 |
| 日志 | Worker 日志只记录路由模板，不记录附件路径和确认链接 | 发现敏感内容时按安全事件处理 |

## 发布前

1. 从已审核的提交构建，记录完整的 40 位提交号。
2. 运行 `pnpm verify`。
3. 为预发布和生产分别生成配置，并用发布检查确认版本和环境隔离：

```bash
node scripts/release/render-config.mjs staging --resources <staging 资源文件> --core-sha <40 位 SHA> --out deploy/wrangler.staging.jsonc
node scripts/release/check-release.mjs --env staging --record <staging 发布记录> --config deploy/wrangler.staging.jsonc --require-head
```

发布检查会拒绝以下情况：未固定的 SHA、发布记录与配置或制品的版本不一致、生产环境开启 `workers_dev` 或使用 workers.dev 路由、配置中仍有模板占位符。详见 [预发布与生产分离](environment-separation.md)。

4. 保存恢复点：当前 Worker 版本号、D1 可恢复时间点、按对象键导出的 R2 文件清单和副本。

## 升级

1. 先在预发布环境升级并运行验收。
2. 应用新增迁移：`wrangler d1 migrations apply DB --remote --config <配置>`。
3. 发布 Worker，检查 `/healthz` 的 `coreSha` 和 `/readyz`。
4. 用合成资料走一遍建单、提交、补件、收齐。

## 回滚

Worker 回滚不会自动恢复业务数据。按顺序处理：

1. 暂停写入和队列消费者，记录暂停时间。
2. 用 `wrangler rollback <上一版本 ID>` 切回上一个兼容的 Worker 版本。
3. 检查迁移是否向后兼容。当前迁移只新增表和列，旧版本可以继续读写。如果以后出现破坏性迁移，必须先恢复数据再切回。
4. 如果数据本身需要恢复，先把 D1 恢复到隔离的数据库，把对应的 R2 文件恢复到隔离的桶，核对同一 `caseId`、历史回执和附件后再决定是否切回。不要直接覆盖正在使用的数据库。
5. 核对暂停期间的新写入和邮件发送记录，再恢复入口。
6. 记录恢复用时、数据差异和处理人。

本地演练脚本：

```bash
node scripts/acceptance/af050-rollback-drill-local.mjs --previous origin/main --out /tmp/af050.json
```

它在本地模拟升级、Worker 回滚和隔离恢复。预发布环境的演练需要另外执行，见 [回滚演练手册](rollback-drill.md)。

## 退出

销毁资源前，先确认导出、保留期限和备份过期要求。
