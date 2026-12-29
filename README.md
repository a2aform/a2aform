# A2A Form

一条表单链接，让申请人和自己的 AI 看懂同一份要求。助手先检查材料，申请人核对后提交。经办人只退有问题的一项，补件沿用原单。

从[填表助手](docs/product/help-first.md)开始。打开首页说一件要办的事、粘贴退件通知，或在本机选择 PDF。手机和电脑都可以逐项填写、检查、下载副本。

**手动派工**　[执行 Skill](docs/skills/a2aform-catalog/SKILL.md) · [逐项任务卡](docs/skills/a2aform-catalog/references/tasks.md) 涵盖全球表单目录、开源下载、投稿和独立验收。这些文件描述待实现和待验收的工作。每个独立会话只接负责人指定的一张卡。

**当前版本已包含可运行的 Web 应用和 Cloudflare Worker。** 仓库包含 React 网页（申请人、经办人和管理员界面，支持简体中文、English、日本語、Español）、TypeScript Worker（REST API、MCP 与 A2A 端点）、D1 迁移、OpenAPI、四语样例和验收工具。本地可以用 `wrangler dev --local` 启动。MVP 验收尚未完成：部分用例需要预发布环境或真实助手客户端，见[已知问题](docs/delivery/known-issues.md)和[验收执行记录](qa/results/acceptance-results.csv)。第三方品牌助手连接器尚未实测。开发分工见 [Grok 开工单](GROK.md)。

A2A Form is an open-source application for form intake, user-confirmed submission and targeted corrections, with a React web app and a TypeScript Cloudflare Worker that can be run locally. The repository also includes the specification, contracts and test kit. The application targets Cloudflare Workers. [Apache-2.0](LICENSE).

## 用一次补件检验设计

> 请帮我办理 https://forms.example.org/f/relocation 。先找我的原申请，只使用我选中的资料。告诉我还缺什么，等我核对后再交。

示例域名仅作说明。试点中，员工申请安家补贴时误传了其他租约的证明。服务端指出相冲突的编号，保留其余材料。本人提交后，人事要求换一张清晰的签署证明。再次发送最初的网址，登录后只改证明。最终应看到一张申请、两份回执，状态为材料已收齐。

![助手、机构与申请人之间的办理时序](figures/sequence.png)

网页可以独立办理。支持工具的助手在授权后通过 MCP 或 A2A 接入。缺少连接器时，用户可复制指定字段并导入建议。正式提交始终由本人确认。

## 本地运行应用

建议使用 Node.js 24 和 pnpm 10.33.0。

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm exec wrangler d1 migrations apply DB --local --config deploy/wrangler.example.jsonc
pnpm exec wrangler dev --local --config deploy/wrangler.example.jsonc --port 8787
```

然后打开 http://127.0.0.1:8787/ 。`/healthz` 和 `/readyz` 返回运行状态。示例配置只用于本地开发；部署到自己的 Cloudflare 账号见[自建手册](docs/delivery/cloudflare.md)。登录需要配置 OIDC 身份源。

端到端测试：

```bash
A2AFORM_BASE_URL=http://127.0.0.1:8787 pnpm test:e2e
```

## 检查设计基线

在仓库根目录使用 Python 3.12。第一行流程重放仅依赖标准库，完整检查需先安装校验依赖。

```bash
python3 -B reference/replay.py
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r qa/requirements.txt
python -B tools/verify.py
python tools/dispatch.py list
python tools/dispatch.py brief G06
```

检查覆盖 12 个路径和 14 个操作、23 步请求响应、4 份表单定义、4 份语言词典、参考逻辑与候选数据库测试。它也检查 56 条验收记录和分工完整性。产品运行结果需要单独取证。

## 交付索引

| 要解决的问题 | 入口 |
|---|---|
| 为什么做、先给谁用、如何判断有用 | [产品目标、范围与指标](docs/product/requirements.md) |
| 每页怎么表现、错误怎么修、如何翻译 | [设计规范](docs/product/design-system.md) · [多语言](docs/product/i18n.md) · [词典](fixtures/locales/) |
| 员工、经办人、管理员怎么操作 | [操作手册](docs/product/manual.md) |
| 如何接入自己的助手 | [代理约定](contracts/agent-integration.md) · [客户端实测步骤](docs/engineering/clients.md) |
| 怎样分离应用和部署 | [系统架构](docs/engineering/architecture.md) · [服务接口与集成](docs/engineering/integration.md) |
| 怎样避免重复提交和数据串单 | [数据模型](docs/engineering/data-model.md) · [候选 SQL](design/d1/001-proposed.sql) |
| 机器接口如何联调 | [OpenAPI 3.1](contracts/openapi.yaml) · [中文表单](fixtures/manifest.zh-CN.json) · [全流程夹具](fixtures/case-trace.json) |
| 怎么在自己的账号部署 | [Cloudflare 自建手册](docs/delivery/cloudflare.md) · [配置模板](deploy/wrangler.example.jsonc) · [自托管运维与回滚](docs/delivery/self-host-operations.md) · [SaaS 运维说明](docs/delivery/saas-operations.md) |
| 接口与助手协议 | [API 文档](docs/delivery/api.md) · [MCP 与 A2A](docs/delivery/mcp-a2a.md) · [助手发现规则](integrations/discovery/README.md) |
| 发布、恢复、费用与已知问题 | [预发布与生产分离](docs/delivery/environment-separation.md) · [回滚演练](docs/delivery/rollback-drill.md) · [费用估算](docs/delivery/cost-estimate.md) · [已知问题](docs/delivery/known-issues.md) |
| 交付项核对、发布记录与演示证据 | [交付清单核对](docs/delivery/delivery-checklist.md) · [发布记录](docs/delivery/release-record.md) · [演示与证据索引](docs/delivery/demo-evidence.md) |
| 何时可发布，如何核验 | [里程碑](docs/delivery/plan.md) · [测试策略](docs/delivery/testing.md) · [验收矩阵](qa/acceptance.csv) |
| 多个 Bot 怎么协作 | [执行指令](GROK.md) · [协作约束](AGENTS.md) · [任务清单](plan/lanes.json) |

开源实例与托管服务使用同一份公开代码和迁移。首版自建目标是机构自己的 Cloudflare 账号。完全断网部署和外部客户域名自助接入安排在后续版本。
