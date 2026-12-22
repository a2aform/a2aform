# 第一轮集成约定

下列约定用于分工，现有 [OpenAPI](../../contracts/openapi.yaml) 描述首批 14 个办理操作。后文标为“待增补”的管理、基础设施接口要由 G00 和责任组先补合约、样例和测试，才进入正式路由。不得假设现有文件已经实现它们。

## 一个租户内识别一个人

首版将 A2A ID 解释为机构内稳定的随机主体编号 `principal_id`。对外展示申请号和回执，登录由机构认可的身份源完成。`tenant_id + issuer + sub` 经服务端映射到主体。账号合并、更换身份源需经机构核实并留痕，不能按邮箱、姓名、助手 ID 或相同外部编号自动合并。多个人使用同一助手账号也必须分别授权。

- `GET /auth/login` 开始机构 OIDC 登录，固定注册 `/auth/callback`。使用成熟库校验 state、nonce、PKCE、签发方、受众和时效。登录后轮换仅本站的 `__Host-a2aform` 会话，Secure、HttpOnly、Path=/、SameSite=Lax。退出、撤权、失效账号和租户停用须令会话失效。改写请求同源且验证 `X-CSRF-Token`。
- 委托工具使用受信授权服务，面向具体资源的访问令牌不转交第三方。服务器校验 form.read、case.read、case.write、attachment.write、case.check 和 confirmation.request 的最小组合，实际字段和案件权限另取交集。写附件要求 case.write 与 attachment.write。禁止将上游登录令牌作为代理令牌。`POST /api/v1/me/grants/{id}/revoke` 仅本人网页可用，撤销后下个动作即时拒绝。
- 匿名仅限明确开启的低风险表，分配独立、可失效的浏览器主体。安家补贴模板要求组织登录。面向政务、实名、监护或法定代理等业务必须另配机构身份要求和人工渠道。

## 服务如何对接

G00 在 `packages/contracts` 固定生成类型和端口。入口按 `fetch / scheduled / queue` 装配依赖。网络包裹层统一 requestId、Locale、错误与缓存。对业务代码注入可替换的时钟、随机标识生成器、存储与消息端口，避免用系统时间耦合测试。

| 生产方 → 使用方 | 最小接口约定 | 交接样例 |
|---|---|---|
| G02 → 所有路由 | `resolvePrincipal(request, requiredAction)` 返回由服务端创建的租户、主体、通道、授权范围、客户端、语言和 requestId。公共 GET 可无用户。 | A 和 B 同 slug、同名员工、错审批人、撤权 |
| G01 → G03/G05 | `decide(state, command, policy, now)` 产出新版本、问题码、不可变快照意图和事件意图。`precheck` 不递增业务版本。 | [23 步](../../fixtures/case-trace.json)加撤回、过期、并发、例外 |
| G03 → G00/G04/G05/G06 | `caseService.execute(context, command, idempotencyKey)` 与授权只读投影。服务先授权再查重，最后查预期版本，D1 批处理内一次提交。 | 旧版本报 409，失败无孤立回执，重试返回初次成功结果 |
| G07 → G03 | `prepareUpload(context, field, stream)` 返回受检材料引用、摘要、媒体类型和长度。G03 条件绑定失败须可清理。 | 上传拒绝后原件仍可见，两个不同原件不复用对象键 |
| G07 → G00 | `consume(batch)`、`sweep(now)` 处理最小事件和补偿。消息只传租户和事件索引，不带邮件正文。 | 重复消费、失败死信、投递不明待对账 |
| G04 → G05 | 表单控件、材料卡、问题摘要、状态、差异表、确认组件、语言选择器，输入均为已过滤视图。 | 320px 长标签与键盘流程 |
| G06 → G00 | `handleMcp`、`handleA2A`、`agentCard` 共用 caseService。能力关闭先拒绝，再处理业务。 | 8 项工具、2 个技能、同一单新任务 |

## 待增补的路由与要求

下列相对路径全部在本实例下。所有新增写接口要求幂等键，改已有对象要给出预期修订号。使用与原接口一致的错误结构，列表游标只在同一用户及过滤条件内有效。管理接口全部只接受受信网页会话。

| 方法和路径 | 请求与返回 | 必做检查 |
|---|---|---|
| `POST /api/v1/admin/forms`、`PATCH /api/v1/admin/forms/{slug}` | 名称、用途、期限、语言、字段、条件、规则、办理组与通道 → draftRevision、issues | 机构权限、编辑角色、保留字段、版本冲突 |
| `POST /api/v1/admin/forms/{slug}/preview`、`/publish`、`/pause` | 指定 draftRevision，预览返回四语示例，发布返回规范 URL 与 formVersion，暂停阻止新建 | 预览无真实案件或邮件。发布验证登录、字段、语言、代理及域名，旧单不改版 |
| `GET /api/v1/staff/inbox` | cursor、slug、状态、时段 → 已指派案件摘要、nextCursor | 同机构另一经办人无权。禁发最新草稿、原件和任意用户搜索结果 |
| `GET /api/v1/staff/cases/{caseId}/submissions/{receiptId}` | 本轮快照、材料索引、变更、待办与历史回执索引 | 核对当前分配、有效角色、租户和真实回执，补件中也只看正式版 |
| `GET /api/v1/cases/{caseId}/submissions/{receiptId}/files/{key}` | 受控流式读取，安全文件名、no-store、nosniff | 限本人或受派经办网页，逐次核验 submission_files。隔离或过期拒绝读取，不暴露 R2 地址 |
| `POST /api/v1/staff/cases/{caseId}/assign` | reviewerId、version、reason → 当前分配与新版本 | 限有分派权限的管理者，必须是该表有效经办。原经办即时失权，保留审计 |
| `POST /api/v1/staff/cases/{caseId}/resolve-exception` | version、补件编号、核实说明 → 已关闭的例外记录 | 限已接手的专员，保留 SUBMITTED，仍需通过已有 /review 收齐 |
| `GET /healthz`、`GET /readyz` | 前者仅存活，后者按配置与只读依赖检查返回 200 或 503 | 禁止回显账号、租户、URL 参数、单据或错误堆栈 |

第一次提交在写快照的事务内指派该表已配置的有效经办人。发布前必须设置可用的默认经办人与专员。失效时阻止不完整提交并允许用户保留原稿，管理员修复后重试。再次无法提供同一证明并由本人确认后，补件转 ESCALATED，同批转派专员，暂停催件和普通收齐。例外解决后才恢复常规审核。普通退补和收齐继续使用现有 corrections、review 接口，不拆第二套流程。

## 发布和运行时的规则

`visibleWhen` 只支持引用一个普通字段并与常量严格相等。按依赖排序求值，拒绝无效键、类型不一致、循环及向代理暴露仅网页条件。被隐藏的字段不必填，不提供给代理，不进入正式快照。切换前提示用户影响，不默默丢弃历史提交。附件规则取字段限制与服务上限的较严者，PDF、JPEG、PNG，每项一个文件，最多 10 MiB。示例见 [manifest](../../fixtures/manifest.zh-CN.json)。

`fetch` 先验证 Host 和应用路径。授权发现、OIDC 回调、API、`/mcp`、`/.well-known/agent-card.json`、`/a2a` 在静态资源之前。协议错误保持对应协议响应。未知 API 404，错误方法 405。静态指纹资源允许长期缓存，私有返回 no-store。访问记录限路由模板、结果类别、业务码、耗时、部署版本和随机 requestId。审计与指标分别存取，禁止全文日志。受控功能默认关闭，只有配置、自检和授权都通过才对外暴露。

G03 在正式迁移前还需明确会话撤销存储、编辑草稿、机构管理员权限、默认分派策略、保留清理任务及索引。身份服务托管的授权记录由其自身持有。当前 SQL 只用于评审，禁止直接改名上线。
