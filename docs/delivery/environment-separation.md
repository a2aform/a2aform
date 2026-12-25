# 预发布与生产分离（AF-048）

## 生成配置

`scripts/release/render-config.mjs` 从 `deploy/wrangler.example.jsonc` 生成某个环境的配置。资源文件只包含资源标识，不包含密钥值。输出中的 `x_secret_scope` 只列出该环境需要挂载的密钥名称和来源范围。

## 比较环境

`scripts/acceptance/af048-environment-separation.mjs` 用虚构资源标识生成预发布和生产配置，然后比较：

- 绑定名称
- D1 数据库 ID 和名称
- R2 桶
- 队列和死信队列
- `APP_ORIGIN` 和回调地址 `APP_ORIGIN/auth/callback`
- OIDC 客户端
- 密钥范围

它还会故意让两个环境共用某一项资源，确认比较能发现这些共用。

## 发布检查

`scripts/release/check-release.mjs` 在下列情况下拒绝发布（退出码 2）：

| 情况 | 拒绝码 |
|---|---|
| 发布记录没有 SHA、为 `UNSET`、分支名或短 SHA | `CORE_SHA_NOT_PINNED` |
| SHA 不是本仓库的提交 | `CORE_SHA_UNKNOWN_COMMIT` |
| 配置、制品或当前检出的提交与发布记录不一致 | `VERSION_MISMATCH` |
| 配置的 `APP_ENV` 与目标环境不一致 | `CONFIG_ENVIRONMENT_MISMATCH` |
| 生产环境 `workers_dev` 不为 `false`，或路由指向 workers.dev | `PRODUCTION_WORKERS_DEV_ROUTE` |
| 生产环境没有自定义域名路由 | `PRODUCTION_CUSTOM_DOMAIN_MISSING` |
| 配置仍含模板占位符 | `PLACEHOLDER_PRESENT` |

```bash
node scripts/acceptance/af048-environment-separation.mjs --out /tmp/af048.json
```

## 范围

这是基于模板和虚构资源的配置审查。真实预发布和生产资源是否隔离，需要在部署后对照实际资源再核对一次。
