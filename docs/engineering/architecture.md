# Cloudflare 首版架构

本文是工程提案，尚未部署。试点先证明一件事。员工把普通 HTTPS 表单链接发给自己的助手后，能在本人确认下完成首次提交。经办人要求补件时，员工换设备或换助手仍能找到原单，只替换指定材料。

以 [OpenAPI 合约](../../contracts/openapi.yaml) 确定应用接口，以 [验收清单](../../qa/acceptance.csv) 确认用户可见行为。下文的部署目录、绑定与数据库调用供实现和评审使用。[数据模型](data-model.md) 说明事务约束和本地验证范围。

## 一次构建，按实例配置

TypeScript 模块化单体先用一个 Worker 实现 HTTP、计划任务与消息消费。React 通过 Workers Static Assets 提供。SaaS 与开源自建实例使用同一提交、同一构建产物和同一迁移序列。自建机构使用自己的 Cloudflare 账户和资源，可只创建一个租户，也必须执行全部隔离检查。自建不需要 A2A Form 官方账号。完全离线或只能使用内网资源的机构需另行实现运行时适配。

| 建议目录 | 职责 |
| --- | --- |
| `apps/web` | React 办理页、本人确认页、审核台、发布界面、四语资源 |
| `apps/worker` | 组合请求路由、身份、租户、领域命令和后台入口 |
| `packages/domain` | 表单规则、授权策略、状态机、补件范围和回执，不导入 Cloudflare SDK |
| `packages/contracts` | 从仓库根目录的合约生成类型，校验输入及代理输出 |
| `packages/adapters` | D1、R2、队列、邮件、OIDC、OAuth、MCP、A2A 及可选识别服务 |
| `migrations/d1` | 只放通过评审的正式迁移。草案保留在 `design/d1` |
| `dist/public`、`dist/worker/index.js` | 构建生成的前端静态资源与 Worker 入口 |

| 运行时入口 | 绑定与约束 |
| --- | --- |
| `fetch` | `ASSETS` 读取静态文件，`DB` 访问一个 D1 数据库，`FILES` 访问私有 R2 |
| `scheduled` | Cron 到期扫描 `DB` 中的 outbox、确认、幂等记录及孤立文件，用 `NOTIFY_QUEUE` 投递最小消息 |
| `queue` | 从通知队列消费，查 `DB` 后按租户策略调用邮件适配器。为消费者配置独立死信队列 |

预览、测试和生产分配不同资源与密钥。邮件、扫描器、身份源和模型由实例配置。无模型时仍可手填、运行确定性预检和人工核对。缺少必要的身份或文件安全服务时暂停相应受限动作，不降低核验标准。

## 从一个链接到一份回执

1. 浏览器和助手都从 `https://forms.example.org/f/relocation` 开始。建议设置 [Worker 优先路由](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/) 的 `assets.run_worker_first = true`。先验证请求主机和租户，再由 Worker 处理动态路径。仅资源路径或已识别的页面外壳调用 `env.ASSETS.fetch(request)`。未知 API 返回结构化错误，不能被前端路由回退成 HTTP 200。
2. 公开页面通过 `link rel="alternate" type="application/json"` 指向同源 `/api/v1/forms/relocation/manifest`。私有表先要求登录。只接受已验证主机和本应用路径，禁止连接器把用户网址作为任意后端抓取目标。页面预览、GET 和列单不创建案件。
3. 用户第一次选择助手时，根据平台支持引导连接、登录和授权。已经接入的助手先列本人申请，多单由本人选择。仅在员工明确要求新办时新建。续办时取原案锁定的表单版本，保留已提交材料和可改字段清单。
4. 助手把获准字段写入工作副本，逐个上传允许的附件。服务端以锁定规则预检，HTTP 200 搭配 `passed=false` 表示存在待处理问题。返回稳定字段键、规则码及修复建议。姓名、日期和合同号不得随界面语言改变。
5. 通过预检后生成 10 分钟有效的本人确认入口。打开链接只展示收件方、用途、附件及本轮差异。用户在同源页面核对并明确确认。Worker 在 D1 内原子提交，返回回执。助手重新读取状态，回执缺失时先查原单。
6. 经办人只查看正式快照。补件限定原案内明确列出的字段。替换材料后重新预检和确认，产生新回执。收齐材料进入 `ACCEPTED`，补贴审批结果由后续业务系统管理。

### 身份和入口

- **租户。** 规范化 Host 后查唯一、已验证且启用的主机映射。验证租户开关、表单开关及登录主体。不要相信客户端上传的租户、角色或所有者标识。禁用域名时立即停止解析，撤销对应访问能力并处理旧链接。按域名区分表单缓存，私有响应使用 `Cache-Control: private, no-store`。
- **本人。** 经机构 [OIDC](https://openid.net/specs/openid-connect-core-1_0.html#ClaimStability) 登录，在租户内以签发方和主体映射账号。由服务端建立独立的安全会话，验证写请求来源和 CSRF 令牌。匿名低风险表单使用隔离会话，普通链接无法跨设备恢复匿名身份。
- **助手。** 远程 `/mcp` 使用 [Streamable HTTP](https://modelcontextprotocol.io/specification/latest/basic/transports) 和 [MCP 授权](https://modelcontextprotocol.io/specification/latest/basic/authorization)。授权码与 PKCE 由适配器或受支持的身份服务处理。逐请求检查受众、主体、客户端、授权期限、撤销、表单、字段、用途和操作。经办人另验角色与所分配案件。提交、撤回与经办操作不向代理公开。
- **无连接器。** 网页只允许对 `pasteAllowed=true` 的普通字段生成填写请求。粘回数据先在本地检查版本和类型，展示差异并由本人选择保存。文件、控制指令、未知字段和 `webOnly` 值一律拒绝。邮件和聊天中不传会话、访问令牌或可直接提交的授权。

### 两种代理适配器共享同一组命令

| 远程 MCP 工具 | 业务能力 |
| --- | --- |
| `get_form` | 读取可公开或已授权的表单定义 |
| `list_my_cases`、`get_case` | 查本人原单、补件范围和历史回执 |
| `create_case`、`patch_case` | 新建或按版本局部保存。仅允许委托的字段 |
| `upload_attachment` | 已授权且客户端支持才开放，其他情况由本人回网页处理 |
| `precheck_case`、`request_confirmation` | 预检和请求本人确认。权限止于生成确认入口 |

开启 A2A 后，按 [A2A v1.0.1](https://a2a-protocol.org/v1.0.1/specification/) 通过 `/.well-known/agent-card.json` 声明可用服务，不列出私有表。首版计划采用 JSON-RPC 的消息发送与任务轮询，并实现该绑定要求的必要行为。结构化 DataPart 映射到同一业务命令。缺项返回 `TASK_STATE_INPUT_REQUIRED`，需登录或本人确认返回 `TASK_STATE_AUTH_REQUIRED`。本轮取得回执才结束收件任务。补件沿用 caseId，由同一助手在原 contextId 新建 taskId。更换助手需重新授权。协议任务状态与业务单据状态分别保存。

所有出口使用相同字段过滤器，涵盖候选值、文件名、错误消息、事件和工具日志。附件文本仅作数据。AI 无权调整证据要求或替用户承诺。默认界面、表单文案、错误和邮件随版本携带 zh-CN、en、ja、es，按本人选择、偏好、请求语言、表单默认语言依次匹配并设置 Content-Language。

## 上传、存储与清理

每个字段暂收一个不超过 10 MiB 的 PDF、JPEG 或 PNG。Worker 流式限制实际字节数，按受控类型校验内容，写入 `FILES` 的新随机对象键。隔离对象禁止预览和下载。扫描完成前不替换旧附件。试点上传请求只在扫描通过且 D1 绑定成功后返回成功。扫描超时返回可重试失败，保留原稿，后台清理隔离对象。若改为异步上传，需先扩展契约约定待处理结果和恢复入口。

[R2 的强一致读写](https://developers.cloudflare.com/r2/reference/consistency/)不提供跨 D1 与 R2 的原子事务。先存文件再绑定，绑定失败时按对象键对账。替换必须使用新键。下载通过 Worker 再验租户、案件与快照权限，私有桶不设公开访问。删除前验证工作副本与历次正式件都不引用对象，标记清理中再删 R2，最后清理元数据。扫描失败对象建议 24 小时内清理，草稿闲置 30 天提醒，正式件按机构留存政策处理。

## 通知不影响正式收件

1. 同一提交批次写入唯一 outbox 事件。只有事务成功才向用户返回回执。发送邮件失败不撤销申请。
2. 使用 [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/) 每 5 分钟扫描到期任务。限量领取 outbox 事件，设置租约并发送 `{tenantId,eventId}`。成功后以租约号条件更新为 QUEUED。队列消费可能比回写更早，消费者可领取 LEASED 或 QUEUED，旧生产者不得覆盖更新。
3. [Queues 默认至少投递一次](https://developers.cloudflare.com/queues/reference/delivery-guarantees/)。消费者验证事件及当前收件对象，用条件更新独占 SENDING。已成功事件直接确认，处理中的重复投递延迟重试。调用邮件服务时复用事件标识作为去重键。供应商不支持去重时，进程在发信后、落库前退出仍可能导致重复邮件。
4. 确定未送达的短暂故障释放发送租约，按消息重试。若上游邮件服务的结果不明，暂停自动重发，先按事件编号核对发送结果。超时的 SENDING 租约也需先对账。已送达则登记 SENT，只有确认未送达才重试。
5. 配置[死信队列](https://developers.cloudflare.com/queues/configuration/dead-letter-queues/)及积压告警，首版不配置第二个消费者。重试耗尽后，由运营人员核对死信、D1 事件和上游发送记录。对确认失败的事件标记 DEAD，排障后按原事件 ID 人工重放并记录操作人和结果。邮件只含机构、非敏感状态及登录入口。发送前检查提醒是否已因补件、撤回或转专员失效。

## 开发顺序和上线门槛

先跑通网页建单、附件、预检、确认、补件与回执，再接入通知及代理。按验收清单复测跨租户、四语、禁用模型、确认重放和断线恢复。在隔离的预览资源实测 D1 批次回滚、R2 清理、队列重复投递与死信处理。线上先监控预检通过后仍因材料退回的比例、同单回访次数、最老待投递事件和 D1 延迟。只记录匿名统计与关联编号，禁止采集正文、附件、认证材料或完整对话。
