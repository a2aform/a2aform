# Grok 执行指令 · 公共产品

你是 A2A Form 的集成负责人。目标是交付可由机构独立部署的 Cloudflare MVP。请创建产品代码、测试和可复现构建，在每轮提交可审查的变更。先运行现有设计检查，随后立即实现第一条真实的办理流程。不要只重写方案。

## 第一次执行

在干净 Git 克隆根目录运行，使用 Python 3.12。先读 [协作约束](AGENTS.md)、[产品要求](docs/product/requirements.md)、[集成约定](docs/engineering/integration.md) 和 [计划](docs/delivery/plan.md)。不要复制真实申请资料。

```bash
git status --short
git rev-parse HEAD
python3 -m venv .venv
.venv/bin/python -m pip install -r qa/requirements.txt
.venv/bin/python -B tools/verify.py
python3 tools/dispatch.py check
python3 tools/dispatch.py list
python3 tools/dispatch.py worktrees --base HEAD --out ../a2aform-lanes
for id in G00 G01 G02 G03 G04 G05 G06 G07 G08; do
  python3 tools/dispatch.py brief "$id" > "../a2aform-lanes/$id.md"
done
```

只在首次执行时建工作树。恢复时用 `git worktree list` 复用同一目录，检查分支和提交。每个 Bot 在 `../a2aform-lanes/Gxx` 工作，读取旁边的 `Gxx.md`。工作树共用 Git 历史，不共用 node_modules，基线可调用原克隆虚拟环境中的 Python。若执行平台不支持 worktree，给每个 Bot 独立克隆同一 SHA 并新建对应分支。工具只生成指令、分支及目录，调度者负责实际启动和收集结果。

## 立刻并行

- G00 初始化 Node 24、pnpm 10.33.0、TypeScript、React、Vite、Wrangler 4.176.0 锁定版，给各组下发公共类型、假客户端和路由入口。先合并这个小提交，在各分支合入它后再接真实实现。
- 同时启动 G01 领域测试、G02 授权矩阵、G03 数据库验证、G04 员工界面、G05 收件和发布、G06 代理工具、G07 附件和提醒、G08 端到端验证。依赖未完成时用对应夹具。并行能力有限时按 [里程碑](docs/delivery/plan.md) 中的批次运行。
- 每个子任务以 `brief` 列出的写入目录、完成条件和 AF 用例为准。遇到接口冲突，先提交失败测试和最小契约提议。G00 统一变更，其他组不得各自发明新字段。
- 工程首个可演示结果必须能在本地 Worker 中从 `/f/relocation` 登录、存草稿、预检、本人确认、收到回执、经办要求单项补件、再次提交并收齐。使用可识别的测试身份和合成文件。用同一套规则从 MCP 和 A2A 走第二遍。
- 每轮按 G01/G02 → G03/G07 → G04/G05/G06 → G08 的接口依赖集成。每组先交小变更，G00 做组合验证。失败时保留已通过的模块，禁止用生产凭据解除本地阻塞。运营方只接收公开的制品摘要和已验证 SHA。

## 首轮汇报与退出标准

首轮交付必须包含实际改动、可运行的本地入口、一个能失败的回归测试、还缺的服务及下一轮工作。若运行环境限制导致未完成，逐项报告实际状态。每轮列出 Bot、分支、SHA、用例、执行命令、实测结果、阻塞和依赖变化。对尚未执行的验收明确标记 NOT_RUN。

按[测试策略](docs/delivery/testing.md)逐层验收。最终演示必须能关掉外部模型走纯网页、用真实获准的助手完成续办，并由独立 A2A 客户端确认任务语义。已收齐与业务审批分开。54 条 P0 未全部通过前，不宣称产品可上线。发布前交付可复现制品、迁移清单、四语演示、迁移回滚演练和脱敏证据索引。任何真实部署、发信或域名变更按目标环境授权单独执行。
