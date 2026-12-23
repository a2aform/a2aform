# 发布记录（公开摘要）

本页汇总公开仓库的代码版本和预发布环境 https://a2aform.com 的发布情况。账号、资源 ID、恢复点和内部配置保存在受控位置，不写入公开仓库。时间均为北京时间（UTC+8）。

## 代码版本

| 分支 / PR | 提交 | 说明 |
|---|---|---|
| `main` | `6829d49` | 当前 `main`，合并自 PR #2（`integration/round1`） |
| `integration/round9`，[PR #11](https://github.com/a2aform/a2aform/pull/11) | `db4c459` | 第九轮集成分支当前头部，合并 PR #17 之后。PR #11 未合并 |
| PR #7 `feature/generic-forms` | `17f7b5b` | 通用多表单支持 |
| PR #8 `test/p1-offline-domain` | `b0920fa` | P1 离线部署与客户域名本地演练 |
| PR #10 `test/formurl-origin` | `796dc7f` | MCP/A2A 拒绝外站 `formUrl` |
| PR #13 `fix/mcp-oauth-discovery` | `1398ef9` | 标准 MCP 授权发现、动态客户端注册、浏览器授权页及加固；合并提交 `e5ec41e` |
| PR #14 `docs/acceptance-r10` | `63816e4` | 第十轮 AF-050、AF-034、AF-003、AF-051 证据记录；合并提交 `6aedf2c` |
| PR #15 `feature/form-link-mcp-discovery` | `777291d` | 普通表单链接引导通用 MCP 客户端到 MCP；合并提交 `ba0e56c` |
| PR #16 `fix/upload-without-storage` | `68a9abd` | 托管环境没有持久文件存储时拒绝上传；合并提交 `26128e1` |
| PR #17 `fix/ci-flake-upload-status` | `c3efecf` | 修复并行测试读到写了一半的本地种子文件引起的 CI 偶发失败；合并提交 `db4c459` |

PR #13 至 #17 的目标分支都是 `integration/round9`。它们在 GitHub 上显示为已合并，是因为提交进入了 `integration/round9`，不是进入了 `main`。

## 预发布环境

- 地址：https://a2aform.com
- 当前版本：`6aedf2c`（2026-12-23 10:21 部署，`/healthz` 返回的 `coreSha` 为 `6aedf2c863e5d8df6d58dda612a1ebee42188919`）。`db4c459` 只改测试和种子生成脚本，尚未部署。
- 回滚目标：上一版 `e5ec41e`。
- `/readyz` 返回 503：没有可用的 R2 文件存储，`files` 检查为缺失。

### 入口

| 用途 | 路径 |
|---|---|
| 首页（zh-CN、en、ja、es） | `/` |
| 示例表单：安家补贴 | `/f/relocation` |
| 我的申请、已授权的助手 | `/me/cases`、`/me/grants` |
| 登录 | `/auth/login` |
| 经办工作台 | `/staff`、`/staff/inbox`、`/staff/cases/:caseId` |
| 表单管理（目前只能列出表单，见[交付清单](delivery-checklist.md)） | `/admin/forms` |
| MCP | `POST /mcp`，或对 `POST /f/{slug}` 发送 MCP 请求 |
| A2A 名片与端点 | `GET /.well-known/agent-card.json`、`POST /a2a` |
| 授权发现 | `/.well-known/oauth-protected-resource`、`/.well-known/oauth-authorization-server`、`POST /oauth/register`、`GET /oauth/authorize` |
| 运行状态 | `/healthz`、`/readyz` |

### 测试账号

预发布环境使用虚构机构和虚构身份：机构 `t_qingyu`，申请人 `u_linxia`、`u_chen`，经办人 `r_hr1`、`r_hr2`，表单编辑 `ed_hr`，专员 `sp_hr`；另一个机构 `t_other` 的经办人 `r_other`。

登录通过机构 OIDC 流程完成：打开 `/auth/login`，在演示身份源选择测试身份并输入访问码。访问码不写入公开仓库，需要时另行提供。错误访问码会被拒绝，重复使用同一个回调返回 400 `INVALID_OIDC_STATE`。本地测试登录 `POST /auth/local-login` 只在 `APP_ENV=local` 且回环地址下可用，预发布环境不可用。

### 部署历史

| 时间 | 版本 | 内容 | 回滚目标 |
|---|---|---|---|
| 03:54 | `6829d49` | 首次部署 `main` | 无上一版本 |
| 07:29 | `d36f648` | 第四轮 | `6829d49` |
| 07:56 | `86a0a10` | 第六轮 | `d36f648` |
| 08:12 | `caf2ae5` | 第七轮，真实 OIDC ID token 校验；接入演示身份源 | `86a0a10` |
| 08:30 | `bd9002c` | 第八轮，OIDC 状态 Cookie `Path=/` 修复 | `caf2ae5` |
| 08:51 | `733ba64` | 第九轮，通用表单、授权范围显示、“我的申请”白屏修复 | `bd9002c` |
| 09:04 | `cc36933` | 托管环境 MCP 租户解析和来源请求头修复 | `733ba64` |
| 09:42 | `e5ec41e` | 第十轮，MCP 标准授权；部署前备份数据库并执行迁移 0004、0005 | `cc36933` |
| 10:21 | `6aedf2c` | 第十一轮，普通表单链接的 MCP 接入、无存储时拒绝上传、验收记录 | `e5ec41e` |

迁移 0004 和 0005 只新增表和列。所有版本的迁移都向后兼容，回滚 Worker 不需要回退数据库。

第十轮在预发布环境做了回滚演练：09:54 回滚到 `cc36933`，09:56 切回 `e5ec41e`。申请和回执记录在回滚和隔离恢复后保持一致；附件内容因为没有 R2 无法验证恢复。详见[回滚演练手册](rollback-drill.md)。

## 可复现制品

```bash
pnpm install --frozen-lockfile
pnpm build
```

构建产物为 `dist/worker/index.js`、`dist/public/` 和 `migrations/d1/`。`db4c459` 在本机用 Node.js 22 和 pnpm 10.33.0 构建的 `dist/worker/index.js` sha256 为 `c3cd76d84431d7d0e4134e4c8c08df736a761a7a6b43346a23ff1945879ce7f9`。构建产物可能随工具链版本变化，核对时使用同一工具链。
