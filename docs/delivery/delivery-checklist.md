# 交付清单核对（第十二轮）

核对日期：2026-12-23。核对对象：`integration/round9` 的 `db4c459`（合并 PR #17 之后）。预发布环境 https://a2aform.com 当时运行 `6aedf2c`。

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
| 10 | 测试报告 | partial | [TEST-REPORT.md](../../TEST-REPORT.md) | 最新一节停在第九轮 `cf4df1c`（264 通过） | 是，已补后续轮次结果 |
| 11 | 56 条用例结果 | present | `qa/results/acceptance-results.csv`；`python3 qa/results/summarize.py` 输出 49 PASS、7 NOT_RUN | 无（7 条未运行见已知问题） | — |
| 12 | 已知问题 | partial | [known-issues.md](known-issues.md) | 内容停在第七轮：仍写预发布运行第六轮；AF-034、AF-050 的说明早于第十轮预发布演练；没有列出上传缺陷修复、CI 偶发失败、管理端只能列表、通用表单中的租赁字段残留 | 是，已更新 |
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

部署后的 `/admin/forms` 和 `/admin/forms/:slug` 由 `apps/web/src/staff/StaffConsoleApp.tsx` 渲染，**只能列出表单**（slug、是否发布、MCP、A2A、版本），没有新建、编辑、预览、发布、暂停或通道开关。`/admin/forms/:slug` 显示的也是同一张列表。

可以新建和编辑表单的服务端页面 `apps/web/src/staff/app.ts` 与 `admin-views.ts`（路径 `/staff/forms`）只在 G05 的开发服务器 `apps/worker/src/staff/dev-server.ts` 中使用，没有接入部署的 Worker；线上 `/staff/forms` 返回的是单页应用外壳。

管理接口本身具备完整能力：`POST /api/v1/admin/forms`、`PATCH /api/v1/admin/forms/{slug}`、预览、发布、暂停、恢复、通道开关（`contracts/openapi.yaml`）。端到端测试中的样例表单就是通过这些接口创建和发布的。因此目前管理员要通过接口新建和编辑表单。本轮只记录这一点，没有实现界面。
