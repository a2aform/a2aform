# 交付清单核对（第二十三轮更新）

核对日期：2026-12-25。第二十三轮更新：预发布环境 https://a2aform.com 于 2026-12-25 05:42（北京时间）部署 `integration/round23` 的 `d0d4423`（PR #56，集成 PR #54 重复分组第四段与 PR #55 重复分组第五段；Worker 版本 `02c314f8`），回滚目标是第二十二轮的 `66084285`。此前第二十二轮 04:38 部署 `7927560`（Worker 版本 `66084285`），第二十一轮 2026-12-24 23:54 部署 `485b681`（Worker 版本 `3a546ae0`），第二十轮 2026-12-24 22:45 部署 `2524588`（Worker 版本 `b19380d4`）。重复分组第一段至第五段均已完成并部署。以下为本轮更新前的第十九轮说明。

第十九轮更新对象：`integration/round19` 的 `cb5a095`（PR #41，把 PR #39 合并到 `integration/round18` 的 `8888af4` 之上，并加入两处后续修复）；`8888af4`（PR #40）是第十八轮集成，基于 `integration/round17` 的 `61008da`。预发布环境 https://a2aform.com 于 19:03（北京时间）部署 `cb5a095`（第十九轮，Worker 版本 `142790d7`），此前第十八轮 18:39 部署的是 `8888af4`（Worker 版本 `13532ec7`），此前第十七轮 15:41 部署的是 `61008da`（Worker 版本 `ddf960cc`），此前第十六轮 13:57 部署的是 `1f29aae`（Worker 版本 `336873b0`）。

状态含义：

- **present**：交付项已有，内容与当前版本一致。
- **partial**：有对应材料，但内容过时、不完整，或只能在仓库外找到。
- **missing**：仓库中没有。

“现在可补”指不需要 R2、另一个 Cloudflare 账号或真实助手客户端就能补齐。验收状态以 [qa/results/acceptance-results.csv](../../qa/results/acceptance-results.csv) 为准，本页不改变任何验收状态。

仓库中没有单独列出 20 项的交付清单。下表按任务给出的 17 项列出，另外 3 项取自 [GROK.md](../../GROK.md)“发布前交付可复现制品、迁移清单、四语演示、迁移回滚演练和脱敏证据索引”中尚未覆盖的三项：可复现制品、迁移清单、脱敏证据索引。

| # | 交付项 | 状态 | 位置 | 缺口 | 现在可补 |
|---|---|---|---|---|---|
| 1 | 代码提交号 | partial | [发布记录](release-record.md)（本轮新增）；此前只散见 PROGRESS.md、TEST-REPORT.md | 没有一处列出各分支、PR 和部署版本的提交号 | 是，已补 |
| 2 | HTTPS 地址 | partial | [发布记录](release-record.md)（本轮新增） | 公开仓库此前没有写明预发布地址 https://a2aform.com | 是，已补 |
| 3 | 用户端和管理端入口 | partial | README“交付索引”只列本地地址；[发布记录](release-record.md) | 没有列出线上入口路径 | 是，已补 |
| 4 | 示例表单 | present | `fixtures/manifest.{zh-CN,en,ja,es}.json`；`packages/forms/src/samples.ts`（供应商入驻、政务事项、费用报销样例）；线上 `/f/relocation` | 无 | — |
| 5 | 测试账号访问 | partial | [发布记录](release-record.md)“测试账号” | 公开仓库没有说明预发布演示登录的用法；访问码不能写入公开仓库 | 部分：说明登录方式和虚构测试身份，访问码另行提供 |
| 6 | API 文档 | present | [api.md](api.md)、`contracts/openapi.yaml`（45 个操作） | 无 | — |
| 7 | MCP 与 A2A 名片 | present | [mcp-a2a.md](mcp-a2a.md)；线上 `POST /mcp`、`GET /.well-known/agent-card.json` | 无 | — |
| 8 | 客户端指南 | partial | `integrations/README.md`、`integrations/{workbuddy,chatgpt,muse}/`、`integrations/discovery/README.md`、[docs/engineering/clients.md](../engineering/clients.md) | 无：第十七轮补上了独立 A2A 客户端此后在本地 Worker 和预发布环境的复测情况。`integrations/README.md` 的兼容状态表已更新，自有 MCP 测试端写明“此后已在本地 Worker 和预发布环境复测”，并记录了 MCP Inspector 2.20.0 在本地和预发布环境通过标准 OAuth 完成授权（开发工具，不计入第三方品牌兼容）。此前本栏写“仍把自有 MCP/A2A 测试端写成‘待接真实 Worker 复测’”，已过时。第三方品牌客户端（WorkBuddy、ChatGPT、Muse）仍为 NOT_RUN | — |
| 9 | 四语演示 | partial | `evidence`（仓库外）；TEST-REPORT.md 零散记录 | 公开仓库没有四语演示的步骤和结果索引 | 是，已补[演示与证据索引](demo-evidence.md) |
| 10 | 测试报告 | present | [TEST-REPORT.md](../../TEST-REPORT.md) | 无：已补到第二十三轮（`d0d4423`：`pnpm verify` 通过，182/182 个 lane 测试；全量 Playwright 392 通过、0 项真实失败、32 个 NOT_RUN 占位）。此前第十九轮：`8888af4` 全量 Playwright 348 通过、32 个占位失败；`cb5a095` 352 通过、32 个占位失败。已删除正文中间一个重复的旧一级标题 | — |
| 11 | 56 条用例结果 | present | `qa/results/acceptance-results.csv`；`python3 qa/results/summarize.py` 输出 49 PASS、7 NOT_RUN | 无（7 条未运行见已知问题） | — |
| 12 | 已知问题 | present | [known-issues.md](known-issues.md) | 无：已更新到第二十三轮 `d0d4423`，包括第二十轮至第二十三轮的集成和预发布部署、重复分组五段的完成情况，以及 PR #54 修复的三个遗留问题；PostgreSQL 和 RustFS/S3 后端仍未实现，预发布 R2 仍不可用 | — |
| 13 | 自建手册 | partial | [cloudflare.md](cloudflare.md)、[self-host-operations.md](self-host-operations.md) | cloudflare.md 开头原来仍写“仓库没有生产 Worker、正式迁移”，已改为列出仓库中的正式迁移；第十七轮把迁移范围从 `0001`–`0005` 更正为 `0001`–`0006`。客户自有账号独立交付（AF-043）仍需另一个 Cloudflare 账号验证。离线内网部署见 [offline-intranet-install.md](offline-intranet-install.md)（第十六轮新增） | 文档部分可以，已更新开头说明；AF-043 不能 |
| 14 | SaaS 运维与回滚手册 | partial | [saas-operations.md](saas-operations.md)、[rollback-drill.md](rollback-drill.md)、[environment-separation.md](environment-separation.md) | 无：回滚手册已记录第十轮在预发布环境的演练结果。此前本栏写“回滚手册没有记录第十轮在预发布环境的演练结果”，已过时 | — |
| 15 | 费用估算 | present | [cost-estimate.md](cost-estimate.md) | 无：第十三轮已按 2026-12-23 核对的 Cloudflare 官方价格页补上单价、来源链接和两个场景的月费用及计算过程；D1 每次请求写入行数和每次请求 CPU 时间仍是假设值 | 已补 |
| 16 | 发布记录 | missing → partial | [release-record.md](release-record.md)（本轮新增） | 公开仓库此前没有发布记录；完整记录（资源 ID、恢复点）保存在仓库外的受控位置 | 是，已补公开摘要 |
| 17 | 演示证据 | partial | `scripts/local/run-demo-evidence.mjs`；截图和日志在仓库外 `evidence/` | 公开仓库没有证据索引 | 是，已补[演示与证据索引](demo-evidence.md) |
| 18 | 可复现制品 | partial | `pnpm build`、`pnpm verify` 中的构建检查 | 公开仓库没有记录制品哈希；各版本制品包和 sha256 在仓库外 | 是，已在发布记录中写明构建命令和当前构建哈希 |
| 19 | 迁移清单 | partial | `migrations/d1/README.md` | 没有列出 `0003_runtime_persistence.sql` | 是，已补 |
| 20 | 脱敏证据索引 | missing → partial | [demo-evidence.md](demo-evidence.md)（本轮新增） | 此前没有索引 | 是，已补索引；证据文件本身仍在仓库外 |

## 另外两项检查

### 通用表单中的租赁字段残留

通用规则的服务端判定已经按表单定义取字段（`packages/domain/src/rules.ts`、`packages/adapters/d1/src/default-precheck.ts`、`packages/forms/src/runtime.ts`）。仍有以下与 `leasePages`、`signedProof`、`leaseNo` 相关的残留：

| 位置 | 现象 | 影响 | 处理 |
|---|---|---|---|
| `apps/web/src/staff/StaffConsoleApp.tsx` 经办详情“Request Single-Item Correction” | 退补项复选框固定为安家补贴的 9 个字段 | 其他表单的经办人在界面上选不到本表单的字段 | 本轮已改为列出该案件提交快照中的字段和附件键；快照没有任何键时才回退到原来的列表 |
| `packages/forms/src/publish.ts` 预览样例 | 非 `signedProof` 的附件样例文件名都是 `lease-ZL-2846.pdf` | 只影响预览显示 | 本轮已改为 `{字段键}-sample.pdf`，`leasePages` 保持原名 |
| `apps/web/src/staff/StaffConsoleApp.tsx` `loadCaseDetail` | 详情没有 `slug` 时默认 `"relocation"`，`formVersion` 默认 3 | 目前界面不显示这两个值 | 未改 |
| `apps/web/src/applicant/views/CaseEditorView.tsx`、`CorrectionView.tsx` | `signedProof` 的替换按钮使用“更换证明”文案，快捷操作只打开 `signedProof` 的文件选择 | 只影响文案和快捷跳转 | 未改 |
| `apps/web/src/applicant/views/*.tsx` | `leaseNo` 使用等宽字体 | 只影响样式 | 未改 |
| `apps/worker/src/wiring.ts` `LEASE_NO_MISMATCH` 提示 | 用 `leasePages`、`signedProof`、`leaseNo` 拼出两个编号 | 只在安家补贴规则产生该错误码时触发 | 未改，属于兼容行为 |
| `packages/adapters/extract/extractors.ts`、`consistency.ts` | 按 `leasePages`、`signedProof` 生成候选字段 | 这两个模块没有接入 Worker 运行路径 | 未改 |
| `apps/web/src/applicant/client.ts` `FixtureApplicantClient` | 离线夹具客户端按安家补贴字段预检 | 只用于离线夹具，线上页面使用 HTTP 客户端 | 未改 |

### 管理端能否新建和编辑表单

第十二轮核对时，部署后的 `/admin/forms` 只能列出表单，新建和编辑只能通过管理接口完成。PR #19（`feature/admin-form-editor`，合并提交 `74a8128`）在管理端单页应用中加入了表单管理界面，第十二轮 11:36 部署到预发布环境：

- `/admin/forms`：列出当前登录者可管理的表单，可以新建表单（空白、安家补贴模板，或供应商准入、政务服务、费用报销示例模板）。修正了列表把接口返回的数组当成对象读取、一直显示为空的问题。
- `/admin/forms/:slug`：编辑草案的基本信息（四语标题、用途等）、字段、校验规则和人工复核设置；保存使用草案版本号做乐观锁；可以预览已保存的草案。
- 发布前显示发布前检查结果；发布时可以选择开启 MCP/A2A；发布后可以暂停或恢复网页新申请，并单独开关 MCP/A2A。已发布版本只读显示。
- 界面文字有四种语言。

预发布验证（第十二轮，`ed_hr`）：列表显示“新建表单”和模板选项；从费用报销样例新建草案 `zz-r12-staging-test-draft`（POST 201），预览返回 200；申请人 `u_linxia` 打开该草案的编辑页时提示没有权限。预发布环境上还没有从表单编辑界面发布过表单。本地在 `31974ed` 上检查过从编辑界面发布：没有填写审核人和复核专员时发布返回 422 `PUBLISH_CHECK_FAILED`（`SPECIALIST_REQUIRED`）；填好后发布成功，申请人打开该表单可以看到字段。

PR #20（`feature/admin-editor-layout`，合并提交 `8eacb77`）把已保存的字段卡片和规则卡片默认折叠为一行摘要，增加“全部展开”“全部收起”（四种语言），新加的卡片默认展开。本地费用报销草案折叠后页面高 4,927 像素，全部展开后 10,152 像素。已随 `31974ed` 在第十三轮部署到预发布：安家补贴编辑页折叠后 7 个字段、4 条规则都收起，点击摘要可展开，Enter、空格可以切换。

PR #21（`docs/cost-acceptance-r13`，合并提交 `6a02e84`）补上了费用估算的金额，见上表第 15 项。

### 申请人打开不存在或未发布的表单

第十二轮在预发布环境发现：申请人或匿名访问不存在的 `/f/no-such-form-xyz`，或未发布草案的 `/f/zz-r12-staging-test-draft` 时，manifest 返回 404 `NOT_FOUND`，但页面一直停在“正在加载…”。PR #22（`fix/applicant-form-not-found`，合并提交 `31974ed`）改为显示“找不到表单或表单不可用”（四种语言，不存在和未发布使用同一提示，与接口一致），其他加载错误显示加载失败，并提供返回首页的链接。第十三轮部署后，在预发布环境用四种语言检查这两个地址，均显示该提示，不再停在加载中。

### R2 文件存储

R2 仍不可用。第十四轮至第二十三轮部署后 `/readyz` 仍返回 503，`files` 检查为缺失；上传附件返回 503 `FILE_STORAGE_UNAVAILABLE`（四种语言），草稿保留。

### 页面语言与登录页语言

- 第十三轮发现：用 `?lang=` 切换语言时页面文字会翻译，但 `<html lang>` 仍是 `zh-CN`。原因是应用外层的语言设置不读取 `?lang=`，会把内层已设好的语言改回中文。PR #24（`fix/html-lang`，`4bc6727`，合并提交 `016ffb5`）让外层语言设置优先采用受支持的 `?lang=`，`?lang=` 也作用于原来忽略它的首页、经办页和管理页。第十四轮（`016ffb5`）部署后，预发布环境上首页、申请表、找不到表单页、我的申请、经办收件箱、管理列表和编辑页在 `?lang=` 指定四种语言时，加载后的 `<html lang>` 都与之一致，用语言选择切换和刷新后也保持一致，71 项通过、0 项失败。当时 Worker 直接返回的 HTML 仍写着 `<html lang="zh-CN">`，要等页面加载后才改正。
- PR #25（`fix/server-html-lang`，`6041d11`，合并提交 `2139805`）让 Worker 在 URL 带受支持的 `?lang=` 时，把该语言写入返回的单页应用 HTML 的 `<html lang>`；没有受支持的 `?lang=` 时保持 zh-CN，因为保存的语言偏好只在浏览器中可知。静态资源、API 和 MCP 路由不受影响。
- 第十四轮还发现演示登录页只有英文。PR #26（`feature/signin-lang`，`405f409`，合并提交 `e989ce4`）让 `/auth/login` 把当前界面语言以 `ui_locales` 传给身份源。预发布演示身份源（不在公开仓库中）同时更新，按 `ui_locales`、`lang` 或 `Accept-Language` 显示四种语言。
- 第十五轮（`e989ce4`）部署后，预发布环境上直接取回的 HTML 在上述七类页面、四种 `?lang=` 下都带对应的 `<html lang>`；从申请页以四种语言发起登录时，演示登录页和输错访问码的页面都显示对应语言，正确输入后返回时应用也是该语言。服务器语言和登录语言检查 73 项通过、0 项失败；加载后的 `<html lang>` 检查仍为 71 项通过、0 项失败。申请数检查前后都是 25 条。

### 第十六轮：离线本地账号与客户域名校验

PR #30（`integration/round16`，`1f29aae`）把以下三项合到 `e989ce4` 之上：

- PR #27（`docs/delivery-refresh-r15`，`47f43cf`）：第十五轮交付文档更新。
- PR #28（`feature/customer-domain-verify`，`1a5f5bb`）：非本地环境通过 DNS-over-HTTPS 做真实 TXT 校验（需配置 `CUSTOM_DOMAIN_DNS_RESOLVER`，查询出错时不放行），默认对客户域名发起真实 HTTPS 请求确认证书可信，可选的 Cloudflare for SaaS 自定义主机名接入（只用模拟请求测过），已验证生效的客户域名上的 OIDC 登录，管理页 `/admin/domains`（四种语言）。另外修复了 `/auth/session` 在未验证、已解绑或未知主机上返回用户标识和 CSRF 令牌的问题。
- PR #29（`feature/offline-local-accounts`，`d3da101`）：自托管离线部署的本地用户名/密码账号、显式开启的内网普通 HTTP 模式、离线发行包和安装说明 [offline-intranet-install.md](offline-intranet-install.md)；新增迁移 `0006_local_accounts.sql`。

集成时 #29 在 `apps/worker/src/round4.ts`、`apps/worker/src/wiring.ts` 和 `tools/run-lane-tests.mjs` 上与 #28 冲突，解决后两个功能的行为都保留。本地在 `1f29aae` 上：`pnpm verify` 通过；全量 Playwright 320 通过、32 失败，32 个都是占位测试；离线发行包的断网演练和客户域名演练都通过。

第十六轮 13:57 部署到预发布环境（Worker 版本 `336873b0`）。部署前备份了数据库，并执行了迁移 `0006_local_accounts.sql`，它只新增空的 `local_accounts`、`local_login_throttle` 表及索引，原有数据没有变化。部署后：

- `/auth/local-account/login` 的 GET 和 POST 都返回 404，`/auth/login` 仍跳转到机构演示登录，没有本地用户名/密码表单。预发布配置没有设置 `LOCAL_ACCOUNTS` 或 `DEPLOYMENT_MODE`。
- `/admin/domains`：管理员 `ed_hr` 可以打开，列出 `a2aform.com`（已生效），标题有四种语言；申请人 `u_linxia` 打开时提示没有权限，接口返回 403。预发布上没有创建任何自定义域名绑定。预发布没有配置 `CUSTOM_DOMAIN_DNS_RESOLVER`，因此真实 DNS 校验在预发布上仍未配置。
- 已登录的会话在未绑定机构的主机上请求 `/auth/session` 时只返回 `authenticated:false`。
- 第十五轮的检查仍然通过：加载后的 `<html lang>` 71 项通过、0 项失败；服务器返回的 HTML 语言和登录页语言 73 项通过、0 项失败。新增的本地账号、域名页面和会话主机检查 24 项通过、0 项失败。
- 申请数由 25 条变为 26 条：复制来的上传检查脚本运行时没有设置复用已有草稿的参数，新建了一条 `u_linxia` 的安家补贴草稿 `c_166c02bcef4a4f7f`。该草稿保留，没有删除数据。
- `/readyz` 仍为 503，R2 仍不可用。

AF-032 和 AF-053 都要求人工验收，目前的证据来自本地运行，因此仍为 NOT_RUN。见[已知问题](known-issues.md)。

### 第十七轮：通用表单审计修复与经办控制台四语

PR #35（`integration/round17`，`61008da`）把以下四项合到 `1f29aae` 之上，没有冲突：

- PR #32（`test/generic-forms-audit-r17`，`520c40d`）：在本地用管理端编辑界面新建并发布安家补贴、供应商入驻、政务事项、费用报销和自建的设备借用表单，逐个走完填写、保存、预检、确认、提交、补件、第二次回执和审核通过，并检查四种语言。修复了以下问题：
  - 直接打开或刷新非安家补贴案件的确认链接 `/confirm/:id` 时显示成安家补贴表单，提交后跳到 `/f/relocation`。
  - 内置预检提示（MISSING、INVALID_DATE、INVALID_RANGE、REPLACEMENT_REQUIRED）只有英文；编辑器默认的 REQUIRED_WHEN 规则显示通用规则提示。
  - 非安家补贴表单的补件页写“只重新提交签署证明”，已通过状态写“补贴待审批”。
  - 补件页把下拉、勾选和数字字段显示为普通文本框；确认页和状态页显示下拉选项的原始值和布尔值 `true`。
  - MCP `get_form` 不按语言返回；管理端表单列表在所有语言下都显示中文的安家补贴标题。
- PR #33（`feature/staff-console-i18n`，`292e960`）：经办控制台（`/staff`、`/staff/inbox`、`/staff/cases/:id`）原来只有英文，现在支持 zh-CN、en、ja、es，跟随语言选择和 `?lang=`，在控制台内跳转时保留 `?lang=`。经办接口额外返回该案件所用表单版本的字段、附件和选项标签，界面显示本地化标签、选项文字和是/否。另外修正了收件箱状态列为空、案件详情不显示补件请求的问题。管理端表单列表中种子表单 `relocation-webonly` 的标题改为按语言显示（读取时映射，不改存储的数据）。
- PR #34（`fix/staff-console-gaps-r17`，`cbc1302`）：
  - 经办人不填补件理由时，系统保存的是英文默认句。现在读取案件时按查看者的语言显示，已经存下的默认理由也会这样显示；经办人自己写的理由保持原样。限制：经办人写的理由如果和默认句或它的三种译文一字不差，也会被翻译显示。
  - 种子表单 `/f/relocation-webonly` 的申请页、manifest 和 MCP `get_form` 原来在所有语言下都是中文，现在四种语言都与 `/f/relocation` 一致（读取时在内存中补上翻译，不改存储的数据）。
  - 经办收件箱的“申请人”一栏原来为空，现在显示申请人的主体 ID（例如 `u_linxia`）。系统没有保存申请人的显示名。
- PR #31（`docs/delivery-refresh-r16`，`d7280cc`）：第十六轮交付文档更新。

本地在 `61008da` 上：`pnpm verify` 通过；全量 Playwright 332 通过、32 失败，32 个都是占位测试；AF-032 离线发行包断网演练 14 项检查全部通过，AF-053 客户域名演练 44 步通过，没有发现问题。PR #35 的两项 CI 都通过，未合并。

第十七轮 15:41 部署到预发布环境（Worker 版本 `ddf960cc`）。部署前备份了数据库；本轮没有数据库迁移。部署后：

- 第十六轮的全部检查再次通过：演示登录、上传返回 503、找不到表单页、管理端列表和折叠编辑页、加载后的 `<html lang>`（71 项通过、0 项失败）、服务器返回的 HTML 语言和登录页语言（73 项通过、0 项失败）、本地账号未启用、`/admin/domains` 和未知主机上的 `/auth/session`（24 项通过、0 项失败）。
- 经办控制台和收件箱在四种语言下显示本地化的标题、列名、状态和操作；收件箱“申请人”一栏显示 `u_linxia`；案件详情的字段标签、回执和按钮也已本地化。`/f/relocation` 的 manifest、申请页和 MCP `get_form` 四种语言正确。
- 以下三项在预发布上无法验证，因为所需的表单或案件不在预发布上：`relocation-webonly` 和供应商入驻、政务事项、费用报销三个样例表单没有发布到预发布（manifest 返回 404）；预发布上唯一的补件是经办人自己写的理由，没有保存默认补件理由的案件。检查时没有为了验证而发布表单或发起补件。这三项在本地测试中通过。
- 申请数检查前后都是 26 条，没有新建案件。
- `/readyz` 仍为 503，R2 仍不可用。

第十七轮部署后发现日文经办收件箱的列太窄，表头和状态文字几乎逐字换行。

### 第十八轮：剩余缺口审计、低优先级缺口修复与交付文档

PR #40（`integration/round18`，`8888af4`）把以下内容合到 `61008da` 之上，没有冲突：

- PR #38（`fix/low-gaps-r18`，`77d351e`，合并提交 `fd72865`），其中包含 PR #36（`audit/remaining-gaps-r18`，`a0b4bec`）。PR #36 在本地审计了六个表单，修复了三处：非安家补贴案件的确认页偶尔因为默认安家补贴表单的响应较晚返回而显示成安家补贴表单；重新打开已通过的非安家补贴案件的确认链接时仍显示“补贴待审批”；经办和后台页面较窄，日文收件箱表头换行。
- PR #38 修复了 PR #36 记录但未修复的四个低优先级问题：提交后重新打开确认链接时轮次多算一轮，页面同时提示确认链接已过期（现在显示该链接对应提交的轮次，已使用、已失效或已过期的链接显示本地化提示）；390 像素宽时西班牙文收件箱横向溢出（经办控制台顶部按钮改为可换行）；管理端编辑器显示旧规则的内部名称（改为本地化的规则名称和规则代码）；空白模板的通道关闭提示只有英文（MCP/A2A 通道关闭提示改为四种语言）。
- PR #37（`docs/delivery-refresh-r17`，`72909c1`，合并提交 `5373cb9`）：第十七轮交付文档更新。
- 集成时发现 `pnpm verify` 中新的 Worker 测试偶发失败：两次确认在同一秒创建时，更正后的确认显示为第 1 轮。原因是轮次按 `created_at`（精确到秒）统计更早的确认，同一秒时按随机的确认 ID 决定先后。`d77fe0a` 改为按案件版本统计提交次数，并加了回归测试。没有数据库迁移。

本地在 `8888af4` 上：修复后 `pnpm verify` 6 次全部通过；全量 Playwright 348 通过、32 失败，32 个都是占位测试。PR #40 的两项 CI 都通过，未合并。

第十八轮 18:38:52–18:39:01（北京时间）部署到预发布环境（Worker 版本 `13532ec7`），回滚目标是第十七轮的 `ddf960cc`。部署前备份了数据库；本轮没有数据库迁移。部署后：

- 以前各轮的检查再次通过：加载后的 `<html lang>` 71 项通过、0 项失败；服务器返回的 HTML 语言和登录页语言 73 项通过、0 项失败；本地账号、域名和会话主机 24 项通过、0 项失败。
- 第十七轮检查 24 项通过、8 项失败，8 项失败都是 `relocation-webonly` 返回 404，该表单没有发布到预发布，与第十七轮相同。
- 新增的第十八轮检查 88 项通过、0 项失败：经办和后台页面使用工作区宽度（12 项）；收件箱表头在 1280、1024、768 像素宽和四种语言下保持一行（12 项）；390 像素宽时经办控制台四种语言都不横向溢出（12 项）；管理端编辑器显示本地化的内置规则和规则代码（8 项）；重新打开已使用的确认链接时显示该链接对应提交的轮次和本地化的已使用提示，没有确认按钮（44 项，只读取，没有确认）。
- 本地化的 MCP/A2A 通道关闭提示在预发布上无法验证，因为已发布的表单都开启了 MCP 和 A2A；非安家补贴表单的确认页表单和已通过措辞也无法验证，因为预发布上只有安家补贴案件。这两项在本地测试中通过。
- 申请数由 26 条变为 27 条：上传检查运行时没有设置复用已有草稿的参数，新建了一条 `u_linxia` 的安家补贴草稿 `c_6b0064e774dd4d08`。该草稿保留，没有删除数据。
- `/readyz` 仍为 503，R2 仍不可用。

### 第十九轮：多行文本字段与两处后续修复

PR #41（`integration/round19`，`cb5a095`）在 `8888af4` 之上：

- 合并 PR #39（`feature/textarea-field-r18`，`1119c1e`，合并提交 `c83ae64`），没有冲突。新增 `textarea` 多行文本字段：字段定义、OpenAPI 和校验支持该类型；申请人填写页和补件页显示多行输入框；确认页、状态和回执页、经办案件详情保留换行；管理端编辑器可以选择“多行文本 / Multi-line text / 複数行テキスト / Texto multilínea”；MCP/A2A 的 `get_form` 返回 `type: "textarea"`。
- `c0514e1` 两处后续修复：本地演示用的经办审核页（`apps/web/src/staff/review-views.ts`）保留多行值的换行，转义方式不变；对已使用或已失效的确认链接再次确认时，接口返回的 409 `CONFIRMATION_INVALIDATED` 提示按 `Accept-Language` 显示 zh-CN、en、ja 或 es（没有该请求头时为 zh-CN），状态码、错误码和响应结构不变。`4d8220e` 修正了新测试中导致 lint 失败的正则。

本地在 `cb5a095` 上：`pnpm verify` 通过；全量 Playwright 352 通过、32 失败，32 个都是占位测试，没有真实失败。PR #41 的两项 CI 都通过，未合并。

第十九轮 19:02:51–19:03:05（北京时间）部署到预发布环境（Worker 版本 `142790d7`），回滚目标是第十八轮的 `13532ec7`。部署前备份了数据库；本轮没有数据库迁移。刚部署后的第一次 HTTP/MCP 检查和登录检查仍读到旧版本，保留为传播期间的首次运行，19:18 重跑通过。部署后：

- 加载后的 `<html lang>` 71 项通过、0 项失败；服务器返回的 HTML 语言和登录页语言 73 项通过、0 项失败；本地账号、域名和会话主机 24 项通过、0 项失败。
- 第十八轮检查 88 项通过、0 项失败。第十七轮检查仍是 24 项通过、8 项失败，8 项都是 `relocation-webonly` 返回 404（该表单没有发布到预发布）。
- 新增的第十九轮检查 12 项通过、0 项失败：对已使用的确认链接 `cf_90f0a9e1fa754106` 再次确认，返回 409 `CONFIRMATION_INVALIDATED`，提示在 `Accept-Language` 为 zh-CN、en、ja、es 以及没有该请求头时都正确；之后案件版本、ACCEPTED 状态、两份回执和链接的已使用状态都没有变化。
- 多行文本字段在预发布上无法验证：已发布的表单都没有多行文本字段，新增需要发布新表单。本地演示用的经办审核页不由预发布 Worker 提供。
- 上传检查复用了已有草稿 `c_b39f9699a34b4f94`，返回 503 `FILE_STORAGE_UNAVAILABLE`，没有新建案件。申请数保持 27 条。
- `/readyz` 仍为 503，R2 仍不可用。


### 第二十轮：收件箱申请人姓名、安家补贴措辞、初始 `<html lang>` 与重复分组第一段

PR #47（`integration/round20`，`2524588`）把 PR #42（第十九轮交付文档）、#43（经办收件箱显示申请人姓名）、#44（按表单 slug 判断安家补贴措辞）、#45（不带 `?lang=` 时的初始 `<html lang>`）和 #46（重复分组第一段）合到 `cb5a095` 之上。本地在 `2524588` 上：`pnpm verify` 通过；全量 Playwright 三次运行分别为 375 通过 / 33 失败、375 / 33、376 / 32，前两次各多出的一项失败是偶发且此前已存在的问题，第三次没有真实失败。PR #47 的两项 CI 都通过，未合并。

第二十轮 2026-12-24 22:44:58–22:45:12（北京时间）部署到预发布环境（Worker 版本 `b19380d4`），回滚目标是第十九轮的 `142790d7`，没有数据库迁移。部署后：加载后的 `<html lang>` 71 项通过、0 项失败；服务器返回的 HTML 语言和登录页语言 73 项通过、0 项失败；本地账号、域名和会话主机 24 项通过、0 项失败；第十八轮检查 88 项通过、0 项失败；第十九轮检查 12 项通过、0 项失败；第十七轮检查 24 项通过、8 项失败（`relocation-webonly` 未发布到预发布）。新增检查：初始 `<html lang>` 规则 186 项通过、0 项失败；收件箱申请人姓名 8 项通过、0 项失败（显示“林夏”，旁边是 `u_linxia`）；安家补贴措辞 12 项通过、0 项失败。重复分组，以及复用安家补贴模板的自定义表单的通用措辞，在预发布上无法验证。第一次登录检查中 zh-CN 和 es 首页文字为空，23:00:51 重跑时四个首页都正常显示。申请数前后都是 27 条。

### 第二十一轮：重复分组第二段与稳定性修复

PR #50（`integration/round21`，`485b681`）把 PR #48（重复分组第二段：管理端编辑器支持分组字段，经办审核页逐条显示）和 PR #49（管理端新建表单稳定性、重复 slug 返回 409 `FORM_EXISTS`、端到端测试等待）合到 `2524588` 之上。本地在 `485b681` 上：`pnpm verify` 通过；全量 Playwright 第一次 379 通过、33 失败（1 项真实失败：webkit 补件流程测试预检后 `field-renterName` 为空；32 项占位），该测试重复 40 次全部通过；第二次 380 通过、32 失败，32 项都是占位测试。PR #50 的两项 CI 都通过，未合并。

第二十一轮 2026-12-24 23:54:12–23:54:22（北京时间）部署到预发布环境（Worker 版本 `3a546ae0`），回滚目标是第二十轮的 `b19380d4`，没有数据库迁移。部署后以前各轮的检查结果与第二十轮相同（第二十轮检查 206 项通过、0 项失败）。新增的第二十一轮检查：管理端表单列表布局 12 项通过、0 项失败；重复 slug 返回 409 `FORM_EXISTS` 5 项通过、0 项失败（只能检查依次提交的重复）。重复分组第二段在预发布上无法验证。申请数由 27 条变为 28 条：上传检查没有复用已有草稿，新建了一条 `u_linxia` 的安家补贴草稿 `c_666e0d5b5a5a47f4`，已保留。

### 第二十二轮：重复分组第三段与端到端测试填入回读

PR #53（`integration/round22`，`7927560`）把 PR #51（重复分组第三段：MCP 和 A2A 接口）和 PR #52（端到端测试的文本填入改为填入后回读，处理 WebKit 上偶发的填入丢失，只改测试）合到 `485b681` 之上，没有冲突。本地在 `7927560` 上：`pnpm verify` 通过；全量 Playwright 384 通过、32 失败，32 项都是占位测试，没有真实失败。PR #53 的两项 CI 都通过，未合并。

第二十二轮 2026-12-25 04:38:04–04:38:10（北京时间）部署到预发布环境（Worker 版本 `66084285`），回滚目标是第二十一轮的 `3a546ae0`，没有数据库迁移。部署后以前各轮的检查结果与第二十一轮相同（第二十一轮检查 17 项通过、0 项失败）。只读的 MCP `tools/list` 显示 `patch_case` 接受条目对象数组形式的分组答案；通过 MCP/A2A 读取、填写分组和逐条预检在预发布上无法验证。上传检查复用已有草稿 `c_b39f9699a34b4f94`；申请数前后都是 28 条。

### 第二十三轮：重复分组第四段与第五段

PR #56（`integration/round23`，`d0d4423`）把 PR #54（重复分组第四段：补件可针对整个分组、某一条或某一条的某个子字段）和 PR #55（重复分组第五段：分组内附件）合到 `7927560` 之上，并衔接了分组内附件子字段的按条补件。PR #54 同时修复了三个遗留问题：旧版服务端渲染经办页把分组答案显示成 `[object Object]`；管理端预览对分组只显示占位内容；旧格式草稿可能丢失非默认语言的子字段标签。至此重复分组第一段至第五段全部完成；分组的“复制给 AI”回填仍未开启。本地在 `d0d4423` 上：`pnpm verify` 通过（182/182 个 lane 测试）；全量 Playwright 392 通过、0 项真实失败，另有 32 项预期的 NOT_RUN 占位。PR #56 的两项 CI 都通过，未合并。

第二十三轮 2026-12-25 05:42（北京时间）部署到预发布环境（Worker 版本 `02c314f8`），回滚目标是第二十二轮的 `66084285`，没有数据库迁移。部署后：加载后的 `<html lang>` 71 项通过、0 项失败；服务器返回的 HTML 语言和登录页语言 73 项通过、0 项失败；本地账号、域名和会话主机 24 项通过、0 项失败；第十八轮检查 88 项通过、0 项失败；第十九轮检查 12 项通过、0 项失败；第二十轮检查 206 项通过、0 项失败；第二十一轮检查 17 项通过、0 项失败；第十七轮检查仍是 24 项通过、8 项失败。上传检查复用已有草稿 `c_b39f9699a34b4f94`，返回 503，没有新建案件；申请数前后都是 28 条。第四段和第五段在预发布上无法端到端验证：已发布的表单都没有分组字段，预发布也没有 R2。`/readyz` 仍为 503，R2 仍不可用。

### 运行后端：PostgreSQL 与 RustFS/S3

目前开源版的运行后端是 Cloudflare Workers，数据库为 D1（SQLite），附件存储为 R2；离线内网发行包也用随包提供的 wrangler 和 workerd 在本机运行，数据保存在本地，同样使用 D1 和 R2 的本地运行方式。仓库中还没有 PostgreSQL 数据库适配，也没有 RustFS 或 S3 兼容的附件存储适配，因此还不能用 Docker Compose 把应用、PostgreSQL 和 RustFS 一起启动。迁移文件只在 `migrations/d1/` 下。
