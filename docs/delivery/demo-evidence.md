# 演示与证据索引

本页说明如何复现演示，并索引各轮保存的证据。证据文件（截图、日志、JSON 报告）保存在仓库外的受控位置，不提交到公开仓库。所有演示只用虚构机构和虚构资料。验收状态以 [qa/results/acceptance-results.csv](../../qa/results/acceptance-results.csv) 为准。

证据类型沿用 [AGENTS.md](../../AGENTS.md)：`local-worker`（本地 `wrangler dev`）、`staging`（https://a2aform.com）、`client`（客户端）、`reference`、`mock`、`manual`。

## 复现本地演示

按 README“本地运行应用”启动本地 Worker 并写入本地种子，然后：

```bash
E2E_AUTH_DIR=/tmp/a2aform-e2e-auth A2AFORM_BASE_URL=http://127.0.0.1:8787 node scripts/local/generate-e2e-auth.mjs
EVIDENCE_DIR=/tmp/a2aform-demo A2AFORM_BASE_URL=http://127.0.0.1:8787 node scripts/local/run-demo-evidence.mjs
```

脚本依次演示三条路径，并保存截图和 `round2-demo-report.json`：

1. 网页：申请人打开 `/f/relocation`，上传编号不一致的签署证明，预检指出冲突；更正后本人确认提交；经办人只退回签署证明；申请人从原链接补交；最终一张申请、两份回执，状态 ACCEPTED。
2. MCP：通过 MCP 工具建单、填写、上传、预检并取得本人确认链接，本人在浏览器确认，补件后得到第二份回执。
3. A2A：通过 A2A 任务完成同样的流程。

MCP 或 A2A 演示没有以 ACCEPTED 和两份回执结束时，脚本以非零状态退出。

## 四语演示

- 首页、表单、经办和管理界面支持 zh-CN、en、ja、es。语言通过页面上的语言选择、`?lang=` 或 `Accept-Language` 切换。第十五轮起，Worker 返回的 HTML 在带受支持的 `?lang=` 时直接带对应的 `<html lang>`，预发布演示登录页也会跟随界面语言。
- 本地：`tests/e2e/specs/homepage.spec.ts` 在四种语言下检查首页；样例表单定义见 `fixtures/manifest.{zh-CN,en,ja,es}.json`。
- 预发布：首页四种语言均返回 200，页面语言与所选语言一致（`staging` 证据，第十一轮 10:21 之后）。
- MCP 授权页：MCP Inspector 2.20.0 在本地以四种语言完成授权；选择拒绝时返回 `access_denied`（`client`，开发工具，不是助手）。

## 证据索引

| 内容 | 证据类型 | 版本 | 结果 |
|---|---|---|---|
| 网页、MCP、A2A 三条演示路径 | local-worker | `cc36933` | 三条路径各自保持同一个 caseId，最终 ACCEPTED，各有两份回执。第九轮早先的一次运行中，演示脚本自身读错字段、发出的 A2A 消息格式不对，修复脚本后通过 |
| 通用样例表单（供应商入驻网页、政务事项 MCP、费用报销 A2A） | local-worker | `cf4df1c` | 四个 Playwright 项目全部通过 |
| 预发布首页四语、HTTP 跳转 HTTPS、匿名访问被拒 | staging | `6aedf2c` | 通过 |
| 预发布演示登录：`u_linxia` 进入“我的申请”，`r_hr1` 进入经办工作台，错误访问码被拒，重复回调返回 400 | staging | `6aedf2c` | 通过 |
| MCP Inspector 在预发布完成标准 OAuth 授权并调用 `list_my_cases` | staging + client（开发工具） | `e5ec41e`、`6aedf2c` | 通过；只给普通链接 `/f/relocation` 时，`6aedf2c` 也能列出工具并完成授权（需要 `--transport http`） |
| 预发布上传附件 | staging | `6aedf2c` | 返回 503 `FILE_STORAGE_UNAVAILABLE`，附件记录数不变，草稿保留。没有 R2，附件无法保存 |
| AF-050 回滚演练 | staging（部分）+ local-worker | `e5ec41e` | 申请和回执记录一致；附件恢复无法验证。仍为 NOT_RUN |
| AF-034 同版本对比 | local-worker + staging | `e5ec41e` | 9 个场景中 8 个一致，第 9 个只是代理名片显示名称不同。自托管一侧是本地运行。仍为 NOT_RUN |
| 全量 Playwright，四个项目 | local-worker | `db4c459` | 288 通过，32 失败；32 个都是 8 个占位用例 × 4 个项目 |
| 管理端表单编辑界面：列表、新建草案、编辑、预览、四语界面 | local-worker | PR #19 `d45260a` | 通过 |
| 预发布管理端表单编辑界面：`ed_hr` 看到列表、“新建表单”和模板；从费用报销样例新建草案 `zz-r12-staging-test-draft`（201）并预览（200）；`u_linxia` 无权打开编辑页 | staging | `74a8128`（第十二轮，Worker `c5db7a4b`） | 通过。预发布上没有从编辑界面发布过表单 |
| 申请人打开不存在的表单或未发布草案 | staging | `74a8128`（第十二轮） | 页面一直停在“正在加载…”，manifest 返回 404。已由 PR #22 修复 |
| 表单编辑界面折叠布局 | local-worker | PR #20 `8cb8fb8` | 已保存的字段和规则卡片默认折叠；本地费用报销草案折叠后 4,927 像素，全部展开后 10,152 像素 |
| 全量 Playwright，四个项目 | local-worker | `74a8128` | 296 通过，32 失败；32 个都是 8 个占位用例 × 4 个项目 |
| 预发布管理端折叠布局：安家补贴编辑页 7 个字段、4 条规则默认收起，点击摘要展开，Enter、空格切换，“全部展开” | staging | `31974ed`（第十三轮，Worker `cc953b51`） | 通过，无页面错误 |
| 申请人打开不存在的表单或未发布草案，四种语言 | staging | `31974ed`（第十三轮） | 显示“找不到表单或表单不可用”和返回首页链接，不再停在加载中 |
| 预发布演示登录、首页四语、HTTP 跳转 HTTPS | staging | `31974ed`（第十三轮） | 通过 |
| 预发布上传附件 | staging | `31974ed`（第十三轮） | 返回 503 `FILE_STORAGE_UNAVAILABLE`（四种语言），草稿保留。R2 仍不可用 |
| 从编辑界面发布表单后申请人打开 | local-worker | `31974ed` | 未填审核人和复核专员时发布返回 422 `PUBLISH_CHECK_FAILED`；填好后发布成功，申请人四种语言下可以看到表单字段 |
| AF-034 同版本对比（第十三轮复查） | local-worker（生产模式配置，HTTPS，OIDC 登录）+ staging | `31974ed` | 9 个场景全部一致，包括附件上传两侧都返回 503。自托管一侧仍是本机 `wrangler dev`，不是部署好的自托管实例。仍为 NOT_RUN |
| 全量 Playwright，四个项目 | local-worker | `016ffb5` | 308 通过，32 失败；32 个都是 8 个占位用例 × 4 个项目 |
| 预发布 `<html lang>` 跟随 `?lang=`（加载后）：首页、申请表、找不到表单页、我的申请、经办收件箱、管理列表和编辑页，四种语言；语言选择切换和刷新 | staging | `016ffb5`（第十四轮，Worker `0fe4a673`） | 71 通过，0 失败。Worker 返回的原始 HTML 仍为 `zh-CN` |
| 预发布演示登录、找不到表单提示、管理端折叠布局、上传附件 | staging | `016ffb5`（第十四轮） | 与第十三轮结果相同；上传返回 503，草稿保留 |
| 全量 Playwright，四个项目 | local-worker | `e989ce4` | 312 通过，32 失败；32 个都是 8 个占位用例 × 4 个项目 |
| Worker 返回的 HTML `<html lang>` 取 `?lang=`；`/auth/login` 向身份源传 `ui_locales`；演示登录页四种语言，输错访问码后保持语言 | staging | `e989ce4`（第十五轮，Worker `c928d0c2`） | 73 通过，0 失败。不带 `?lang=` 或 `?lang=fr` 时原始 HTML 为 zh-CN |
| 预发布加载后的 `<html lang>` 复查 | staging | `e989ce4`（第十五轮） | 71 通过，0 失败 |
| 预发布演示登录、首页四语、找不到表单提示、管理端折叠布局、上传附件 | staging | `e989ce4`（第十五轮） | 通过；`/readyz` 503（没有 R2），上传返回 503；申请数前后都是 25 条 |
| AF-032 离线发行包断网演练：从发行包安装，本地账号密码登录，ZL-2846 补件至 ACCEPTED，重启后复查 | local-worker（断网网络命名空间，发行包内的运行时） | `d3da101`（PR #29），集成后在 `1f29aae` 重跑 | 全部检查通过；浏览器请求全部发往内网主机，没有非本地连接。没有在真实内网机器上安装。仍为 NOT_RUN |
| AF-053 客户域名本地演练 | local-worker（DNS 和证书为模拟） | `1a5f5bb`（PR #28），集成后在 `1f29aae` 重跑 | 44 步通过，没有发现问题。仍为 NOT_RUN |
| 客户域名真实 DNS 和 HTTPS 只读检查（公开域名） | local | `1a5f5bb`（PR #28） | 公开 TXT 记录可查，不存在的名称返回 0 条；证书过期、主机名不符、自签名和不存在的域名判定为未就绪 |
| 管理页 `/admin/domains`：申请、校验、解绑、重新接入，四种语言；申请人看不到域名列表 | local-worker | `1a5f5bb`（PR #28） | 通过 |
| 全量 Playwright，四个项目 | local-worker | `1f29aae`（第十六轮集成） | 320 通过，32 失败；32 个都是 8 个占位用例 × 4 个项目 |
| 预发布本地账号未启用：`/auth/local-account/login` GET、POST 返回 404；`/auth/login` 跳转机构演示登录 | staging | `1f29aae`（第十六轮，Worker `336873b0`） | 通过 |
| 预发布 `/admin/domains`：`ed_hr` 打开并列出 `a2aform.com`，标题四种语言；`u_linxia` 提示无权限，接口 403；匿名 401 | staging | `1f29aae`（第十六轮） | 通过。没有创建自定义域名绑定 |
| 预发布 `/auth/session` 在未绑定机构的主机上只返回 `authenticated:false` | staging | `1f29aae`（第十六轮） | 通过 |
| 预发布第十五轮检查复查：加载后的 `<html lang>`；服务器 HTML 语言和登录页语言 | staging | `1f29aae`（第十六轮） | 71 通过、0 失败；73 通过、0 失败 |
| 预发布演示登录、找不到表单提示、管理端折叠布局、上传附件、HTTP 跳转 HTTPS | staging | `1f29aae`（第十六轮） | 与第十五轮结果相同；`/readyz` 503（没有 R2），上传返回 503。申请数 25 → 26，多出上传检查新建的草稿 `c_166c02bcef4a4f7f` |
| 通用多表单审计：安家补贴、供应商入驻、政务事项、费用报销和自建的设备借用表单，从编辑发布到补件、审核通过，四种语言；MCP `get_form` 四种语言 | local-worker | PR #32 `520c40d` | 修复前发现 9 处问题，修复后通过；全量 Playwright 324 通过，32 个占位失败 |
| 经办控制台四语：收件箱、案件详情、补件、通过、回执、附件、错误提示；管理端列表中 `relocation-webonly` 标题 | local-worker | PR #33 `292e960` | 四个项目通过；全量 Playwright 328 通过，32 个占位失败 |
| 默认补件理由按查看者语言显示；`/f/relocation-webonly` 申请页、manifest 和 MCP `get_form` 四种语言；收件箱申请人栏 | local-worker | PR #34 `cbc1302` | 四个项目通过；全量 Playwright 332 通过，32 个占位失败 |
| 全量 Playwright，四个项目 | local-worker | `61008da`（第十七轮集成） | 332 通过，32 失败；32 个都是 8 个占位用例 × 4 个项目 |
| AF-032 离线发行包断网演练；AF-053 客户域名本地演练 | local-worker | `61008da`（第十七轮集成） | 14 项检查全部通过；44 步通过，没有发现问题。两项仍为 NOT_RUN |
| 预发布第十六轮检查复查：演示登录、上传、找不到表单页、管理端、`<html lang>`、服务器 HTML 语言和登录页语言、本地账号、`/admin/domains`、`/auth/session` | staging | `61008da`（第十七轮，Worker `ddf960cc`） | 全部通过；加载后的 `<html lang>` 71 通过、0 失败；服务器语言和登录页语言 73 通过、0 失败；本地账号、域名和会话主机 24 通过、0 失败 |
| 预发布经办控制台和收件箱四种语言；收件箱申请人栏；经办案件详情 | staging | `61008da`（第十七轮） | 通过，四种语言已本地化；申请人栏显示 `u_linxia` |
| 预发布 `/f/relocation-webonly`、三个样例表单、默认补件理由 | staging | `61008da`（第十七轮） | 无法验证：这些表单没有发布到预发布，预发布上没有保存默认补件理由的案件。申请数前后都是 26 条；`/readyz` 503（没有 R2） |
| 第十八轮剩余缺口审计：确认页偶发表单错误、已通过确认页措辞、经办收件箱布局 | local-worker | PR #36 `a0b4bec` | 三处已在本地修复；全量 Playwright 336 通过，32 个占位失败 |
| 第十八轮低优先级缺口：重新打开的确认链接轮次和已关闭提示、390 像素宽西班牙文经办控制台、编辑器规则名称、通道关闭提示四语 | local-worker | PR #38 `77d351e` | 已修复；集成后的全量结果见下一行 |
| 多行文本字段：编辑器添加字段和四语标签、申请人填写多行值（含 `<b>`、`<script>` 按文字显示）、保存、重载、预检、确认、回执、补件、经办审核 | local-worker | PR #39 `1119c1e` | 通过；全量 Playwright 352 通过，32 个占位失败 |
| 全量 Playwright，四个项目 | local-worker | `8888af4`（第十八轮集成） | 348 通过，32 失败；32 个都是 8 个占位用例 × 4 个项目。修复轮次排序前的几次运行在机器负载较高时有超时 |
| 预发布第十六、十七轮检查复查：`<html lang>`、服务器 HTML 语言和登录页语言、本地账号、域名和会话主机、演示登录、上传、找不到表单页、管理端 | staging | `8888af4`（第十八轮，Worker `13532ec7`） | 全部通过；71 通过、0 失败；73 通过、0 失败；24 通过、0 失败。第十七轮检查 24 通过、8 失败，8 项都是 `relocation-webonly` 404（未发布到预发布） |
| 预发布第十八轮检查：工作区宽度、收件箱表头一行、390 像素宽经办控制台、编辑器规则名称、重新打开的确认链接轮次和已使用提示，四种语言 | staging | `8888af4`（第十八轮） | 88 通过，0 失败。通道关闭提示和非安家补贴确认页无法在预发布验证。申请数 26 → 27，多出上传检查新建的草稿 `c_6b0064e774dd4d08`；`/readyz` 503（没有 R2） |
| 全量 Playwright，四个项目 | local-worker | `cb5a095`（第十九轮集成） | 352 通过，32 失败；32 个都是 8 个占位用例 × 4 个项目 |
| 预发布以前各轮检查复查：`<html lang>`、服务器 HTML 语言和登录页语言、本地账号、域名和会话主机、演示登录、上传、找不到表单页、管理端、第十八轮检查 | staging | `cb5a095`（第十九轮，Worker `142790d7`） | 71 通过、0 失败；73 通过、0 失败；24 通过、0 失败；第十八轮检查 88 通过、0 失败；第十七轮检查 24 通过、8 失败（`relocation-webonly` 未发布到预发布）。刚部署后的首次检查读到旧版本，19:18 重跑通过 |
| 预发布对已使用的确认链接再次确认，409 提示四种语言和没有 `Accept-Language` 时 | staging | `cb5a095`（第十九轮） | 12 通过，0 失败；案件和链接状态不变 |
| 预发布多行文本字段 | staging | `cb5a095`（第十九轮） | 无法验证：已发布的表单都没有多行文本字段。申请数前后都是 27 条；上传返回 503，`/readyz` 503（没有 R2） |

## 尚未取得的证据

- 真实助手客户端（如获准的 WorkBuddy 或 ChatGPT 自定义 MCP 工作区）的首次安装、授权和续办（AF-051），以及从外站地址出发的发现检查（AF-003）。
- 附件内容的保存与恢复：需要 R2。
- 客户自有 Cloudflare 账号上的独立部署（AF-043）。
- 真实内网机器上的离线安装和本地账号登录（AF-032），以及真实客户域名上的 TXT 校验、证书签发和登录（AF-053）。
