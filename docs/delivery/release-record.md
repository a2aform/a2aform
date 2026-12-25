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
| PR #27 `docs/delivery-refresh-r15` | `47f43cf` | 第十五轮交付文档更新（第十四、十五轮的 `<html lang>` 和登录页语言）；合入 `integration/round16` 的合并提交 `f958d4c` |
| PR #28 `feature/customer-domain-verify` | `1a5f5bb` | 客户域名真实 DNS TXT 与 HTTPS 证书校验、可选的 Cloudflare for SaaS 接入、客户域名上的登录、管理页 `/admin/domains`、`/auth/session` 主机检查（AF-053）；合入 `integration/round16` 的合并提交 `82781b7` |
| PR #29 `feature/offline-local-accounts` | `d3da101` | 自托管离线部署的本地账号、内网普通 HTTP 模式、离线发行包（AF-032）；迁移 `0006_local_accounts.sql`；合入 `integration/round16` 的合并提交 `1f29aae` |
| `integration/round16`，[PR #30](https://github.com/a2aform/a2aform/pull/30) | `1f29aae` | 第十六轮集成分支，合并 PR #27、#28、#29。PR #30 的目标分支是 `integration/round9`，尚未合并 |
| PR #31 `docs/delivery-refresh-r16` | `d7280cc` | 第十六轮交付文档更新；合入 `integration/round17` 的合并提交 `61008da` |
| PR #32 `test/generic-forms-audit-r17` | `520c40d` | 通用多表单审计发现的问题修复：确认链接刷新后保持案件自己的表单、内置预检提示四语、非安家补贴表单的补件和已通过措辞、补件页和确认页的选项与是/否显示、MCP `get_form` 和管理端列表标题按语言返回 |
| PR #33 `feature/staff-console-i18n` | `292e960` | 经办控制台支持 zh-CN、en、ja、es，显示本地化字段标签和值；种子 `relocation-webonly` 在管理端列表中的标题按语言显示 |
| PR #34 `fix/staff-console-gaps-r17` | `cbc1302` | 默认补件理由按查看者语言显示；种子 `/f/relocation-webonly` 的申请页、manifest 和 MCP `get_form` 按语言返回；经办收件箱“申请人”一栏显示申请人 ID |
| `integration/round17`，[PR #35](https://github.com/a2aform/a2aform/pull/35) | `61008da` | 第十七轮集成分支，合并 PR #31 至 #34。PR #35 的目标分支是 `integration/round16`，尚未合并 |
| PR #36 `audit/remaining-gaps-r18` | `a0b4bec` | 第十八轮剩余缺口审计：确认页偶发显示默认安家补贴表单、已通过的非安家补贴案件确认页措辞、经办和后台页面宽度与收件箱表头换行。PR #36 尚未合并；其提交已随 PR #38 合入 `integration/round18`，并随第十八轮部署 |
| PR #37 `docs/delivery-refresh-r17` | `72909c1` | 第十七轮交付文档更新；合入 `integration/round18` 的合并提交 `5373cb9` |
| PR #38 `fix/low-gaps-r18` | `77d351e` | 第十八轮低优先级缺口：重新打开的确认链接显示对应提交的轮次和本地化的已关闭提示、390 像素宽西班牙文经办控制台、编辑器本地化规则名称、MCP/A2A 通道关闭提示四语；包含 PR #36；合入 `integration/round18` 的合并提交 `fd72865` |
| `integration/round18`，[PR #40](https://github.com/a2aform/a2aform/pull/40) | `8888af4` | 第十八轮集成分支，合并 PR #38（含 #36）和 #37，另有确认轮次排序修复 `d77fe0a`。PR #40 的目标分支是 `integration/round17`，尚未合并 |
| PR #39 `feature/textarea-field-r18` | `1119c1e` | 新增多行文本（`textarea`）字段类型；合入 `integration/round19` 的合并提交 `c83ae64` |
| `integration/round19`，[PR #41](https://github.com/a2aform/a2aform/pull/41) | `cb5a095` | 第十九轮集成分支，合并 PR #39，另有 `c0514e1`（本地演示用的经办审核页保留换行；对已使用的确认链接再次确认时 409 提示四语）和测试 lint 修正 `4d8220e`。PR #41 的目标分支是 `integration/round18`，尚未合并 |
| PR #42 `docs/delivery-refresh-r19` | `345b3f5` | 第十九轮交付文档更新（第十八轮、第十九轮预发布部署；PostgreSQL 和 RustFS/S3 后端尚未实现）；合入 `integration/round20` 的合并提交 `e0f4787` |
| PR #43 `fix/inbox-applicant-name-r20` | `39b9f51` | 经办收件箱显示申请人姓名，主体 ID 以小字显示；合入 `integration/round20` 的合并提交 `ed72e11` |
| PR #44 `fix/relocation-wording-r20` | `004cf1f` | 按表单 slug 判断安家补贴措辞，复用旧规则类型的自定义表单使用通用措辞；合入 `integration/round20` 的合并提交 `07426a6` |
| PR #45 `fix/initial-html-lang-r20` | `de419b9` | 不带 `?lang=` 时，Worker 返回的 `<html lang>` 依次按保存的语言偏好 cookie、`Accept-Language`、zh-CN 选择；合入 `integration/round20` 的合并提交 `69256a9` |
| PR #46 `feature/repeated-groups-r20` | `fe7f85c` | 重复分组第一段：字段定义、校验、保存、申请人增删条目、逐条预检、确认页和状态页，四种语言；合入 `integration/round20` 的合并提交 `9ed0cdc` |
| `integration/round20`，[PR #47](https://github.com/a2aform/a2aform/pull/47) | `2524588` | 第二十轮集成分支，合并 PR #42 至 #46。PR #47 的目标分支是 `integration/round19`，尚未合并 |
| PR #48 `feature/repeated-groups-slice2-r21` | `67ae9d3` | 重复分组第二段：管理端编辑器支持分组字段和子字段，经办审核页逐条显示分组答案；合入 `integration/round21` 的合并提交 `99ba14a` |
| PR #49 `fix/stability-r21` | `c227316` | 管理端新建表单在列表加载时不再被挤动；重复 slug 返回 409 `FORM_EXISTS`；稳定三个端到端测试的等待；合入 `integration/round21` 的合并提交 `5003d28` |
| `integration/round21`，[PR #50](https://github.com/a2aform/a2aform/pull/50) | `485b681` | 第二十一轮集成分支，合并 PR #48、#49。PR #50 的目标分支是 `integration/round20`，尚未合并 |
| PR #51 `feature/repeated-groups-slice3-r22` | `26f98a8` | 重复分组第三段：MCP 和 A2A 读写分组，隐藏并保护 `webOnly` 子字段，逐条预检提示四语；合入 `integration/round22` 的合并提交 `dd75330` |
| PR #52 `fix/draft-overwrite-r22` | `47e16ac` | 端到端测试的文本填入改为填入后回读，处理 WebKit 上偶发的填入丢失；只改测试；合入 `integration/round22` 的合并提交 `5de3037` |
| `integration/round22`，[PR #53](https://github.com/a2aform/a2aform/pull/53) | `7927560` | 第二十二轮集成分支，合并 PR #51、#52。PR #53 的目标分支是 `integration/round21`，尚未合并 |
| PR #54 `feature/repeated-groups-slice4-r23` | `ea2849a` | 重复分组第四段：补件可针对整个分组、某一条或某一条的某个子字段；修复旧版服务端经办页显示 `[object Object]`、管理端预览占位、旧格式草稿丢失非默认语言子字段标签三个遗留问题；合入 `integration/round23` 的合并提交 `2802162` |
| PR #55 `feature/repeated-groups-slice5-r23` | `ef201c6` | 重复分组第五段：分组内附件子字段，附件删除接口，删条和缩减时清理，经办页展示和下载，MCP/A2A 上传；合入 `integration/round23` 的合并提交 `be33337` |
| `integration/round23`，[PR #56](https://github.com/a2aform/a2aform/pull/56) | `d0d4423` | 第二十三轮集成分支，合并 PR #54、#55，并衔接分组内附件子字段的按条补件。PR #56 的目标分支是 `integration/round22`，尚未合并 |

PR #13 至 #29 的目标分支都是 `integration/round9`。PR #30、#31、#32 和 #35 的目标分支是 `integration/round16`；PR #33 基于 #32 的分支，PR #34 基于 #33 的分支；PR #36 和 #37 的目标分支是 `integration/round17`；PR #38 的目标分支是 `audit/remaining-gaps-r18`；PR #39 的目标分支是 `fix/low-gaps-r18`；PR #40 的目标分支是 `integration/round17`，PR #41 的目标分支是 `integration/round18`。以上 PR 均未合并。其中 PR #27、#28、#29 尚未合并到 `integration/round9`，已合入 `integration/round16`。显示为已合并的 PR，是因为提交进入了 `integration/round9`，不是进入了 `main`。

## 预发布环境

- 地址：https://a2aform.com
- 当前版本：`d0d4423`（2026-12-25 05:42 部署，Worker 版本 `02c314f8`，`/healthz` 返回的 `coreSha` 为 `d0d442369f13a2f09e02ecfdce2130b8c00f0d82`）。包含 PR #18 至 #55 的改动。
- 回滚目标：上一版 `7927560`（Worker 版本 `66084285`，第二十二轮 04:38 部署）。第二十轮至第二十三轮都没有数据库迁移。
- 预发布演示身份源是单独的 Worker，不在公开仓库中。第十六轮至第二十三轮没有改动它，仍是第十五轮部署的 `719f004d`，登录页按 `ui_locales`、`lang` 或 `Accept-Language` 显示 zh-CN、en、ja、es；其回滚目标是 `38b9733b`。
- `/readyz` 返回 503：没有可用的 R2 文件存储，`files` 检查为缺失。

### 入口

| 用途 | 路径 |
|---|---|
| 首页（zh-CN、en、ja、es） | `/` |
| 示例表单：安家补贴 | `/f/relocation` |
| 我的申请、已授权的助手 | `/me/cases`、`/me/grants` |
| 登录 | `/auth/login` |
| 经办工作台（第十七轮起支持 zh-CN、en、ja、es） | `/staff`、`/staff/inbox`、`/staff/cases/:caseId` |
| 表单管理（列表、新建、编辑草案、预览、发布、暂停和入口开关，见[交付清单](delivery-checklist.md)） | `/admin/forms`、`/admin/forms/:slug` |
| 自定义域名管理（第十六轮新增，仅机构管理员） | `/admin/domains` |
| MCP | `POST /mcp`，或对 `POST /f/{slug}` 发送 MCP 请求 |
| A2A 名片与端点 | `GET /.well-known/agent-card.json`、`POST /a2a` |
| 授权发现 | `/.well-known/oauth-protected-resource`、`/.well-known/oauth-authorization-server`、`POST /oauth/register`、`GET /oauth/authorize` |
| 运行状态 | `/healthz`、`/readyz` |

### 测试账号

预发布环境使用虚构机构和虚构身份：机构 `t_qingyu`，申请人 `u_linxia`、`u_chen`，经办人 `r_hr1`、`r_hr2`，表单编辑 `ed_hr`，专员 `sp_hr`；另一个机构 `t_other` 的经办人 `r_other`。

登录通过机构 OIDC 流程完成：打开 `/auth/login`，在演示身份源选择测试身份并输入访问码。访问码不写入公开仓库，需要时另行提供。错误访问码会被拒绝，重复使用同一个回调返回 400 `INVALID_OIDC_STATE`。本地测试登录 `POST /auth/local-login` 只在 `APP_ENV=local` 且回环地址下可用，预发布环境不可用。第十六轮加入的本地用户名/密码账号只在 `APP_ENV=selfhosted` 且 `LOCAL_ACCOUNTS=true` 时启用；预发布环境上 `/auth/local-account/login` 返回 404。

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
| 13:57 | `1f29aae` | 第十六轮，第十五轮交付文档、客户域名校验与管理页、离线本地账号与发行包；部署前执行迁移 `0006_local_accounts.sql`；Worker 版本 `336873b0` | `e989ce4` |
| 15:41 | `61008da` | 第十七轮，第十六轮交付文档、通用表单审计修复、经办控制台四语、默认补件理由和 `relocation-webonly` 的语言、收件箱申请人栏；没有数据库迁移；Worker 版本 `ddf960cc` | `1f29aae` |
| 18:39 | `8888af4` | 第十八轮，剩余缺口审计修复、低优先级缺口修复、确认轮次排序修复、第十七轮交付文档；没有数据库迁移；Worker 版本 `13532ec7` | `61008da`（Worker 版本 `ddf960cc`） |
| 19:03 | `cb5a095` | 第十九轮，多行文本字段、本地演示用的经办审核页保留换行、已使用确认链接的 409 提示四语；没有数据库迁移；Worker 版本 `142790d7` | `8888af4`（Worker 版本 `13532ec7`） |
| 2026-12-24 22:45 | `2524588` | 第二十轮，第十九轮交付文档、收件箱申请人姓名、按 slug 判断安家补贴措辞、初始 `<html lang>`、重复分组第一段；没有数据库迁移；Worker 版本 `b19380d4` | `cb5a095`（Worker 版本 `142790d7`） |
| 2026-12-24 23:54 | `485b681` | 第二十一轮，重复分组第二段、管理端新建表单稳定性修复；没有数据库迁移；Worker 版本 `3a546ae0` | `2524588`（Worker 版本 `b19380d4`） |
| 2026-12-25 04:38 | `7927560` | 第二十二轮，重复分组第三段（MCP/A2A）、端到端测试填入后回读；没有数据库迁移；Worker 版本 `66084285` | `485b681`（Worker 版本 `3a546ae0`） |
| 2026-12-25 05:42 | `d0d4423` | 第二十三轮，重复分组第四段（按条补件）和第五段（分组内附件）；没有数据库迁移；Worker 版本 `02c314f8` | `7927560`（Worker 版本 `66084285`） |

第十二轮至第十五轮部署都没有新的数据库迁移，也没有接入 R2。第十六轮执行了迁移 `0006_local_accounts.sql`，只新增空的 `local_accounts`、`local_login_throttle` 表及索引，原有表和数据没有变化；R2 仍未接入。第十七轮至第二十三轮没有新的数据库迁移，R2 仍未接入。

迁移 0004、0005 和 0006 只新增表和列。所有版本的迁移都向后兼容，回滚 Worker 不需要回退数据库。

第十轮在预发布环境做了回滚演练：09:54 回滚到 `cc36933`，09:56 切回 `e5ec41e`。申请和回执记录在回滚和隔离恢复后保持一致；附件内容因为没有 R2 无法验证恢复。详见[回滚演练手册](rollback-drill.md)。

## 可复现制品

```bash
pnpm install --frozen-lockfile
pnpm build
```

构建产物为 `dist/worker/index.js`、`dist/public/` 和 `migrations/d1/`。第十六轮部署的 `1f29aae` 构建的 `dist/worker/index.js` sha256 为 `70960d13741a3a3ad4833f9aeb4ffa61e801f010bc5c89f67674647bbd3149c0`。第十七轮部署的 `61008da` 构建的 `dist/worker/index.js` sha256 为 `f985300ccf25679c221a5596f55b481e1d4e1bfb4ddb94eb66aec3419e4832b5`。`e989ce4` 在本机用 Node.js 24 和 pnpm 10.33.0 构建的 `dist/worker/index.js` sha256 为 `d6bd66135736d1dccf5b3f138a31703d28190c26d400f3f5aaa5252a6a1bbbb2`，与第十五轮部署的制品一致。第十四轮的 `016ffb5` 构建的 `dist/worker/index.js` sha256 为 `27ad41e94fb556ccec9c45e75375c0ff836590fdbec3934a40cec2e3b97e7ed3`，与第十三轮相同（PR #23、#24 只改了网页资源和文档）。第十八轮部署的 `8888af4` 构建的 `dist/worker/index.js` sha256 为 `cbdd602e36646f6f1bc08d3d6f54229b1e42b96d295c7069470f2ecd743e04cc`。第十九轮部署的 `cb5a095` 构建的 `dist/worker/index.js` sha256 为 `b1aa629406fc19615933fea1b0f4158b8b551ea6106a9da6cbaa904c047a4f53`。构建产物可能随工具链版本变化，核对时使用同一工具链。仓库 `package.json` 的 `packageManager` 固定为 `pnpm@10.33.0`；2026-12-23 在构建机上检查，`pnpm -v` 为 10.33.0，第十七轮部署构建和第十七轮离线发行包构建的安装日志也都记录 pnpm v10.33.0，与此一致。

离线内网部署使用单独的发行包，包含构建产物、迁移、运行时和 Node.js，见 [离线内网部署说明](offline-intranet-install.md)。
