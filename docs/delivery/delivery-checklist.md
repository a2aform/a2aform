# 交付清单核对（第十五轮更新）

核对日期：2026-12-23。本轮更新对象：`integration/round9` 的 `e989ce4`（合并 PR #23 至 #26 之后）。预发布环境 https://a2aform.com 于 13:02（北京时间）部署 `e989ce4`（第十五轮，Worker 版本 `c928d0c2`），此前第十四轮 12:24 部署的是 `016ffb5`（Worker 版本 `0fe4a673`），第十三轮 11:59 部署的是 `31974ed`（Worker 版本 `cc953b51`）。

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
| 8 | 客户端指南 | partial | `integrations/README.md`、`integrations/{workbuddy,chatgpt,muse}/`、`integrations/discovery/README.md`、[docs/engineering/clients.md](../engineering/clients.md) | 兼容状态表仍把自有 MCP/A2A 测试端写成“待接真实 Worker 复测”，且没有 MCP Inspector 通过标准 OAuth 完成授权的记录 | 是，已更新状态表 |
| 9 | 四语演示 | partial | `evidence`（仓库外）；TEST-REPORT.md 零散记录 | 公开仓库没有四语演示的步骤和结果索引 | 是，已补[演示与证据索引](demo-evidence.md) |
| 10 | 测试报告 | present | [TEST-REPORT.md](../../TEST-REPORT.md) | 无：已补到第十五轮（`016ffb5` 全量 Playwright 308 通过、32 个占位失败；`e989ce4` 312 通过、32 个占位失败） | — |
| 11 | 56 条用例结果 | present | `qa/results/acceptance-results.csv`；`python3 qa/results/summarize.py` 输出 49 PASS、7 NOT_RUN | 无（7 条未运行见已知问题） | — |
| 12 | 已知问题 | present | [known-issues.md](known-issues.md) | 无：第十五轮已更新到 `e989ce4`，包括 `<html lang>` 跟随语言、登录页语言、R2 仍不可用和第十三轮 AF-034 复查 | — |
| 13 | 自建手册 | partial | [cloudflare.md](cloudflare.md)、[self-host-operations.md](self-host-operations.md) | cloudflare.md 开头仍写“仓库没有生产 Worker、正式迁移”；客户自有账号独立交付（AF-043）仍需另一个 Cloudflare 账号验证 | 文档部分可以，已更新开头说明；AF-043 不能 |
| 14 | SaaS 运维与回滚手册 | partial | [saas-operations.md](saas-operations.md)、[rollback-drill.md](rollback-drill.md)、[environment-separation.md](environment-separation.md) | 回滚手册没有记录第十轮在预发布环境的演练结果 | 是，已补演练结果摘要 |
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

R2 仍不可用。第十四轮和第十五轮部署后 `/readyz` 仍返回 503，`files` 检查为缺失；上传附件返回 503 `FILE_STORAGE_UNAVAILABLE`（四种语言），草稿保留。

### 页面语言与登录页语言

- 第十三轮发现：用 `?lang=` 切换语言时页面文字会翻译，但 `<html lang>` 仍是 `zh-CN`。原因是应用外层的语言设置不读取 `?lang=`，会把内层已设好的语言改回中文。PR #24（`fix/html-lang`，`4bc6727`，合并提交 `016ffb5`）让外层语言设置优先采用受支持的 `?lang=`，`?lang=` 也作用于原来忽略它的首页、经办页和管理页。第十四轮（`016ffb5`）部署后，预发布环境上首页、申请表、找不到表单页、我的申请、经办收件箱、管理列表和编辑页在 `?lang=` 指定四种语言时，加载后的 `<html lang>` 都与之一致，用语言选择切换和刷新后也保持一致，71 项通过、0 项失败。当时 Worker 直接返回的 HTML 仍写着 `<html lang="zh-CN">`，要等页面加载后才改正。
- PR #25（`fix/server-html-lang`，`6041d11`，合并提交 `2139805`）让 Worker 在 URL 带受支持的 `?lang=` 时，把该语言写入返回的单页应用 HTML 的 `<html lang>`；没有受支持的 `?lang=` 时保持 zh-CN，因为保存的语言偏好只在浏览器中可知。静态资源、API 和 MCP 路由不受影响。
- 第十四轮还发现演示登录页只有英文。PR #26（`feature/signin-lang`，`405f409`，合并提交 `e989ce4`）让 `/auth/login` 把当前界面语言以 `ui_locales` 传给身份源。预发布演示身份源（不在公开仓库中）同时更新，按 `ui_locales`、`lang` 或 `Accept-Language` 显示四种语言。
- 第十五轮（`e989ce4`）部署后，预发布环境上直接取回的 HTML 在上述七类页面、四种 `?lang=` 下都带对应的 `<html lang>`；从申请页以四种语言发起登录时，演示登录页和输错访问码的页面都显示对应语言，正确输入后返回时应用也是该语言。服务器语言和登录语言检查 73 项通过、0 项失败；加载后的 `<html lang>` 检查仍为 71 项通过、0 项失败。申请数检查前后都是 25 条。
