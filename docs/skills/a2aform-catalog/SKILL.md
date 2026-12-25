---
name: a2aform-catalog
description: 手动分派 A2A Form 公共产品的一个开发任务。用于全球表单发现、从 SaaS 下载及离线同步、模板创建与投稿、审核、模拟填报、A2A、MCP 和回归测试。仅处理指定任务，不调度其他会话或执行托管发布。
---

# A2A Form 公共产品开发

只有收到具体任务编号才实施。项目负责人手动把每张卡发给独立会话，一个工作目录只有一个写入者。可以同时运行多张满足依赖的卡。收到整套文档但没有编号时只展示 [任务表](references/tasks.md) 和依赖，不要自选所有任务。

## 每次开工

1. 只处理 `a2aform/a2aform`。读取当前工作基线的 `AGENTS.md`、`GROK.md`、`README.md`、`plan/lanes.json` 和对应实现。已有 Web、Worker、四语、登录、编辑器、重复字段、单项退补和 AI 接口必须保留。旧文档里“首次创建工程”和“安家补贴首屏”的描述已由本轮目标更新。旧验收仍然有效。
2. 读 [任务表](references/tasks.md) 中分到的行、[产品和接口](references/product.md)、[测试要求](references/verification.md) 中涉及的部分。执行 `python3 tools/dispatch.py check` 和 `python3 tools/dispatch.py brief Gxx`，Gxx 取卡号前三位。旧 brief 给出路径边界和原 AF 回归，本轮增量以任务表为准。只改允许路径。缺共享契约或新增路径先交给 G00，独立部分先写测试。
3. 在独立克隆或独立工作树中，从指定基线建本人任务分支。先核对远端、工作树状态、SHA 及依赖。已有任务分支先核对并续作。禁止覆盖他人修改、强推、直接改 main 或删除已有分支。只读取得指令的分支不是产品开发分支。
4. 用户指定的运行配置为 `Gemini Neon exhigh`。查执行端实际模型、别名及推理档位。无法核实时明确标为未核实，缺少指定模型时只做准备并报告，不擅自切换供应商。不要虚构 CLI 参数、并行数或子进程。由负责人手动下达下一张卡。
5. 对行为变更先复现失败，交付实际代码、迁移或测试并运行验证。未授权时只用本地环境、模拟账号和合成附件。禁止外发、正式办件、读取运营材料或在公共 CI 加入部署权限。

## 提交与交接

只在用户授权的仓库与分支提交。提交和推送前核对 `gh api user --jq .login` 是用户指定账号，核对 `git var GIT_AUTHOR_IDENT`、`git var GIT_COMMITTER_IDENT`、远端和实际推送身份。使用仓库级身份，保护其他项目设置。若身份不符，暂停远端写入并继续可完成的本地检查。

用 `git status --short`、`git diff --check`、`git diff --cached --check` 核对改动，只暂存本人文件。每个结果提供任务编号、基线 SHA、提交 SHA、分支、改动文件、关联 AF/TH/EX 编号、命令与结果、验证环境、阻塞和交给下一组的接口。每条结果用 PASS、FAIL、BLOCKED、NOT_RUN 之一。提交后停在本卡的交接点，禁止自动接单、合并到 main 或发布。
