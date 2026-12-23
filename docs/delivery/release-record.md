# 发布记录（公开摘要）

本页汇总公开仓库的代码版本和预发布环境 https://a2aform.com 的发布情况。账号、资源 ID、恢复点和内部配置保存在受控位置，不写入公开仓库。时间均为北京时间（UTC+8）。

## 代码版本

| 分支 / PR | 提交 | 说明 |
|---|---|---|
| `main` | `6829d49` | 当前 `main`，合并自 PR #2（`integration/round1`） |
| `integration/round9`，[PR #11](https://github.com/a2aform/a2aform/pull/11) | `e989ce4` | 第九轮集成分支当前头部，合并 PR #26 之后。PR #11 未合并 |
| PR #7 `feature/generic-forms` | `17f7b5b` | 通用多表单支持 |
| PR #8 `test/p1-offline-domain` | `b0920fa` | P1 离线部署与客户域名本地演练 |
| PR #10 `test/formurl-origin` | `796dc7f` | MCP/A2A 拒绝外站 `formUrl` |
| PR #13 `fix/mcp-oauth-discovery` | `1398ef9` | 标准 MCP 授权发现、动态客户端注册、浏览器授权页及加固；合并提交 `e5ec41e` |
| PR #14 `docs/acceptance-r10` | `63816e4` | 第十轮 AF-050、AF-034、AF-003、AF-051 证据记录；合并提交 `6aedf2c` |
| PR #15 `feature/form-link-mcp-discovery` | `777291d` | 普通表单链接引导通用 MCP 客户端到 MCP；合并提交 `ba0e56c` |
| PR #16 `fix/upload-without-storage` | `68a9abd` | 托管环境没有持久文件存储时拒绝上传；合并提交 `26128e1` |
| PR #17 `fix/ci-flake-upload-status` | `c3efecf` | 修复并行测试读到写了一半的本地种子文件引起的 CI 偶发失败；合并提交 `db4c459` |
| PR #18 `docs/delivery-r12` | `44b6c2a` | 第十二轮交付清单核对、发布记录、证据索引；经办退补项按案件快照列出字段；合并提交 `d3f1512` |
| PR #19 `feature/admin-form-editor` | `d45260a` | 管理端表单管理界面：新建、编辑、预览、发布、暂停和入口开关；合并提交 `74a8128` |
| PR #20 `feature/admin-editor-layout` | `8cb8fb8` | 表单编辑界面中已保存的字段和规则卡片默认折叠为一行摘要；合并提交 `8eacb77` |
| PR #21 `docs/cost-acceptance-r13` | `13eb639` | 费用估算补上金额和来源；第十三轮验收缺口复查（状态不变）；合并提交 `6a02e84` |
| PR #22 `fix/applicant-form-not-found` | `39b3765` | 申请人打开不存在或未发布的表单链接时显示“找不到表单或表单不可用”，不再一直停在加载中；合并提交 `31974ed` |
| PR #23 `docs/delivery-refresh-r13` | `9881dec` | 第十三轮交付文档更新和 AF-034 复查记录（状态不变）；合并提交 `d85068a` |
| PR #24 `fix/html-lang` | `4bc6727` | 页面加载后 `<html lang>` 在各单页应用页面上跟随 `?lang=`；`?lang=` 也作用于首页、经办页和管理页；合并提交 `016ffb5` |
| PR #25 `fix/server-html-lang` | `6041d11` | Worker 返回的单页应用 HTML 中 `<html lang>` 取受支持的 `?lang=`（zh-CN、en、ja、es）；没有受支持的 `?lang=` 时仍为 zh-CN；合并提交 `2139805` |
| PR #26 `feature/signin-lang` | `405f409` | 申请人登录按钮在 `/auth/login` 上带上当前语言 `?lang=`；`/auth/login` 把受支持的语言以 `ui_locales` 传给身份源（取 `/auth/login` 的 `?lang=`，或同站 `returnTo` 中的 `?lang=`）；合并提交 `e989ce4` |

PR #13 至 #26 的目标分支都是 `integration/round9`。它们在 GitHub 上显示为已合并，是因为提交进入了 `integration/round9`，不是进入了 `main`。

## 预发布环境

- 地址：https://a2aform.com
- 当前版本：`e989ce4`（2026-12-23 13:02 部署，Worker 版本 `c928d0c2`，`/healthz` 返回的 `coreSha` 为 `e989ce46851ee1d4aa83cde4eaf991907d839832`）。包含 PR #18 至 #26。
- 回滚目标：上一版 `016ffb5`（Worker 版本 `0fe4a673`，第十四轮 12:24 部署）。
- 预发布演示身份源是单独的 Worker，不在公开仓库中。第十五轮同时部署了新版本 `719f004d`，登录页按 `ui_locales`、`lang` 或 `Accept-Language` 显示 zh-CN、en、ja、es；其回滚目标是 `38b9733b`。
- `/readyz` 返回 503：没有可用的 R2 文件存储，`files` 检查为缺失。

### 入口

| 用途 | 路径 |
|---|---|
| 首页（zh-CN、en、ja、es） | `/` |
| 示例表单：安家补贴 | `/f/relocation` |
| 我的申请、已授权的助手 | `/me/cases`、`/me/grants` |
| 登录 | `/auth/login` |
| 经办工作台 | `/staff`、`/staff/inbox`、`/staff/cases/:caseId` |
| 表单管理（列表、新建、编辑草案、预览、发布、暂停和入口开关，见[交付清单](delivery-checklist.md)） | `/admin/forms`、`/admin/forms/:slug` |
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
| 11:36 | `74a8128` | 第十二轮，交付文档、经办退补项修复、管理端表单编辑界面（含尚未部署的 `db4c459`）；Worker 版本 `c5db7a4b` | `6aedf2c` |
| 11:59 | `31974ed` | 第十三轮，表单编辑界面折叠布局、费用估算金额、申请人表单不存在时的提示；Worker 版本 `cc953b51` | `74a8128` |
| 12:24 | `016ffb5` | 第十四轮，第十三轮交付文档更新、`<html lang>` 跟随 `?lang=`；Worker 版本 `0fe4a673` | `31974ed` |
| 13:02 | `e989ce4` | 第十五轮，Worker 返回的 HTML 语言、登录时向身份源传递界面语言；演示身份源更新为 `719f004d`；Worker 版本 `c928d0c2` | `016ffb5` |

第十二轮至第十五轮部署都没有新的数据库迁移，也没有接入 R2。

迁移 0004 和 0005 只新增表和列。所有版本的迁移都向后兼容，回滚 Worker 不需要回退数据库。

第十轮在预发布环境做了回滚演练：09:54 回滚到 `cc36933`，09:56 切回 `e5ec41e`。申请和回执记录在回滚和隔离恢复后保持一致；附件内容因为没有 R2 无法验证恢复。详见[回滚演练手册](rollback-drill.md)。

## 可复现制品

```bash
pnpm install --frozen-lockfile
pnpm build
```

构建产物为 `dist/worker/index.js`、`dist/public/` 和 `migrations/d1/`。`e989ce4` 在本机用 Node.js 24 和 pnpm 10.33.0 构建的 `dist/worker/index.js` sha256 为 `d6bd66135736d1dccf5b3f138a31703d28190c26d400f3f5aaa5252a6a1bbbb2`，与第十五轮部署的制品一致。第十四轮的 `016ffb5` 构建的 `dist/worker/index.js` sha256 为 `27ad41e94fb556ccec9c45e75375c0ff836590fdbec3934a40cec2e3b97e7ed3`，与第十三轮相同（PR #23、#24 只改了网页资源和文档）。构建产物可能随工具链版本变化，核对时使用同一工具链。
