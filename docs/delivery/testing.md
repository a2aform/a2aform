# 检查、验收和发布证据

## 现在可运行的基线

从仓库根目录安装 [Python 依赖](../../qa/requirements.txt)，执行 `python -B tools/verify.py`。任何子命令失败即返回非零。依赖安装后各项在本地完成，无需公共账号或模型。单独排错可以分别运行下列命令。

| 命令 | 验证及边界 |
|---|---|
| `python qa/check_contract.py` | OpenAPI 3.1、样例、四语字段与规则、条件显隐及循环、23 步请求响应、56 条用例结构。附件是虚构文件名 |
| `python -m unittest discover -s reference -v` | Python 状态机、确认失效、重复提交、签署未知、缺件例外和专员处理。无真实身份与数据库 |
| `python reference/replay.py` | `c_017` 从发起到 `v12 ACCEPTED`，两份回执，复核首次与补件。GET 只对照示例 |
| `python tools/check-d1.py` | SQLite 内存库验证候选表、分配、外键、版本、提交与失败回滚。仍须单独验证 D1 Worker API |
| `python tools/dispatch.py check` | 不同组写入范围没有重叠，验收编号存在，G08 持有完整用例表 |
| `python -B tools/verify.py` | 组合以上检查，额外验证词典无重复键、占位符、六态与本地文档链接 |

## 工程实现须补的命令

以下为 G00 与 G08 需要实现的接口。脚本缺失或空实现都视为失败。CI 无发布权限。拉取请求仅使用合成数据，安装和构建不得挂载云密钥。

| 阶段 | 命令 | 差错定位 |
|---|---|---|
| 安装与静态检查 | `pnpm install --frozen-lockfile`、`pnpm verify` | 格式、lint、类型、生成类型无差异、单元、契约、四语和本地 Worker 集成。Python 基线依赖提前安装 |
| 生产构建 | `pnpm build` | 输出 dist/public/index.html、dist/worker/index.js，检查路由、包体、源码映射与敏感配置。Worker 导出三个入口 |
| 端到端 | `pnpm test:e2e` | Playwright 启动隔离实例，初始化测试租户与材料，跑 Chromium、WebKit、移动视口。失败轨迹只留合成数据 |
| 只读在线巡检 | `APP_ORIGIN=https://forms.example.org pnpm smoke` | 限操作者指定的已核准域名。检查 healthz、readyz、静态文件、未知 API、发现路径和关闭开关。不建单、不发信 |
| 试点负载 | `pnpm test:load` | 默认只跑本地，对获准隔离环境执行 AF-056。20 个并发会话持续 15 分钟，记录样本数、失败率、P50/P95/P99 与积压曲线 |

## 先验用户流程，再验失败恢复

1. 准备两个租户相同 slug，甲乙两名员工、本机构两名经办与另一机构一名经办、一名编辑、专员及两款测试助手。分别保存组织登录和匿名会话。使用合成 PDF、JPEG、PNG 和限额边界文件。模拟扫描失败与模型不可用，禁止使用真实合同。
2. 正常与错件流程以[交互记录](../../fixtures/case-trace.json)为基线。特别检查 `ZL-1730` 不匹配 `ZL-2846`、签署未完成、签署不清、缺件例外四种结果。切换语言不改变字段或补件范围。每种语言至少做一次首次申请和补交。屏幕阅读、键盘、窄屏长译文和断线恢复单列。
3. 以真实请求覆盖本人确认、同键重试、不同键并发、确认过期、改稿、当前授权撤销、已结束任务续办。核对工作副本、快照、回执、审计和 outbox 数量。失败不得部分写入。每次只重放同一个意图。
4. 经办视图只看已分配正式快照。检查转派前后读原件、旧版本附件、补件中编辑和专员接手。租户、身份、角色、授权字段、频道与版本分别改变一个条件，逐条记录允许或拒绝。
5. 本地模拟 R2 写成功后 D1 失败、邮件结果不明、重复队列、DLQ 与 Cron 恢复。隔离 Cloudflare 环境复验绑定、迁移和回退。外发仅限批准的测试收件人。恢复演练按两次提交核对对象和历史。不能从本地 SQL 通过推断云端一致性。
6. 真实 MCP 客户端、A2A 客户端和无连接器网页各跑一次。关闭外部模型和托管服务，用客户账号独立部署复验。托管试点用同一 SHA 再验。见[联调记录要求](../engineering/clients.md)。

## 证据与决定

按 [acceptance.csv](../../qa/acceptance.csv) 建立执行副本。每个用例每个环境一行。保留原条件、步骤和期望，另加下列列。公共仓库只存虚构样例和可公开的结果，运营证据留在受控位置。

```csv
case,coreSha,environment,locale,client,kind,runAtUtc,owner,actual,status,evidence,issue
AF-001,UNSET,local,zh-CN,browser,local-worker,,G08,,NOT_RUN,,
```

结果使用 PASS、FAIL、NOT_RUN、BLOCKED。只有输入、执行过程、观测值和证据完整才可判 PASS。不同层的测试不相互替代。首发 54 条 P0 必须全通过，P1 的 AF-032 和 AF-053 保留明确状态。禁止通过减少样本、跳过路径或禁用断言放行。

性能目标为普通查询 P95 小于 500 ms，保存和无模型预检 P95 小于 1 秒，队列无持续积压。单列文件、模型和邮件提醒延迟。任何跨租户读取、代确认、重复回执、旧附件丢失或无法恢复均阻止真实收件。上线后触发则暂停受影响操作，保留安全查询，按最后良好版本和数据恢复点处理。
