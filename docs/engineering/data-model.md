# D1 数据模型与提交一致性

[候选 SQL](../../design/d1/001-proposed.sql) 供评审和本地验证。首版每个部署实例使用一个 D1 库，以租户列隔离。本文配合[运行架构](architecture.md)、[接口合约](../../contracts/openapi.yaml)及[验收清单](../../qa/acceptance.csv)使用。正式迁移前应补齐身份提供方、会话、授权服务、配置审计和组织留存政策的实现决策。

## 本地检查

从仓库根目录运行以下命令。只使用 Python 3 标准库及支持 JSON 函数的 SQLite，创建内存数据库，不连接 Cloudflare。

```sh
python3 tools/check-d1.py
```

[测试代码](../../tools/check-d1.py)验证外键与唯一性、跨单引用、代理与申请人匹配、附件状态、预检绑定、确认失效、并发冲突、批次回滚、旧快照保留、通知租约竞争、经办范围和专员接手。测试显式开启 SQLite 外键。[D1 外键](https://developers.cloudflare.com/d1/sql-api/foreign-keys/)默认生效。上线前还需用隔离的 D1 数据库和真实 Worker 绑定重跑关键用例，验证远程批次、并发、限额、对象存储和消息投递。

## 21 张候选表与 1 个经办视图

| 数据域 | 表 | 关键约束 |
| --- | --- | --- |
| 机构和主机 | tenants、tenant_hosts | 规范化主机名全局唯一。仅 ACTIVE、已验证、机构启用时可路由。 |
| 用户与身份 | principals、identity_links | 本地身份主键按租户隔离。外部身份按租户、issuer、subject 映射，允许本人绑定多个身份。 |
| 表单与人员 | forms、form_versions、form_roles | slug 在租户内唯一。仅保存已发布版本，发布升版，旧案锁定原版本。角色限制在对应表单。 |
| 代理 | agent_grants、agent_tasks | 授权与案件同时约束申请人和表单。客户端、字段范围、访问期限和撤销状态由服务层验证。 |
| 工作副本 | cases | 复合主键为 tenant_id 与 case_id。version 每次修改加一，字段原值与来源分开存放。 |
| 附件 | uploads、case_files | 一个字段当前绑定一个 READY 对象，按租户、案件、字段、附件和状态建立复合外键。 |
| 校验与确认 | prechecks、confirmations | 预检固定版本与快照指纹。确认必须关联通过的同案预检。同案最多一个 OPEN 确认。 |
| 正式件 | submissions、submission_files | 快照与回执共用一行。每个确认、每个案件版本各至多生成一份回执。附件独立引用，后续替换不改历史。 |
| 案件分配 | case_assignments | 每单最多一名当前经办人。关联同租户、同表单 REVIEWER 角色与正式版本。撤销角色时同步删除分配。 |
| 补件 | corrections | 绑定上一次正式提交的案件和版本。同单最多一条 OPEN 或 ESCALATED 记录。 |
| 重试与通知 | idempotency、audit_events、outbox | 幂等按机构、主体、客户端、方法、路径、键隔离。通知按机构、案件、版本、类型和受众去重。 |

D1 不提供 PostgreSQL 的行级安全策略。外键能拦住错误关联，但不能拦住遗漏条件的读取。仓储函数必须接受服务端已验证的 TenantContext。列表、更新、附件、关联查询和后台任务都要带 tenant_id，案件子对象另带 case_id。仅按单号查询再在前端过滤属于发布阻断问题。全局域名解析与后台到期扫描只拿路由或最小任务标识，随后重新进入租户上下文。

自建实例也禁止省略租户维度。对申请人再校验 applicant_id，经办人必须具备表单角色及案件处理权限。经办视图只能读取已提交快照和已送达的附件。操作身份来自会话、已验证的授予记录或系统任务专用主体。所有 SQL 使用绑定参数。

## 经办范围与附件读取

按[经办接口](integration.md)的约定，发布前配置有效的默认经办人与专员。首次正式提交时，按收件组配置选择一名有效经办人，同批写入 case_assignments。如果必需的分配失效，整批失败并告警，保留原稿，管理员修复后重试。转派只替换当前分配并记录审计。停用账号立即阻断读取，撤销角色级联移除分配。重授角色后仍须重新派单。专员转派时还要在同一批次更新补件接手人。

视图 reviewer_submissions 按案件和正式版本返回摘要。每次读取都须另带当前租户、本人经办 ID，收件箱每案取最新已提交版本。历史对比按正式版本读取快照，期间本人编辑的内容、修改次数和确认进度不对经办人开放。经办写操作按案件当前 version 校验，并在写入时重查分配、角色、账号、机构和补件状态，避免旧页面在转派后误操作。

以下为经办读取某轮原件的仓储查询。绑定值依次为租户、经办人、案件、正式版本和附件编号。未命中时不返回对象信息。命中后由 Worker 读取私有 R2 对象，不向浏览器暴露 object_key。申请人另走本人授权检查。

```sql
SELECT u.object_key, u.media_type, u.filename
FROM reviewer_submissions s
JOIN submission_files f ON f.tenant_id=s.tenant_id AND f.case_id=s.case_id AND f.version=s.version
JOIN uploads u ON u.tenant_id=f.tenant_id AND u.case_id=f.case_id
  AND u.field_key=f.field_key AND u.attachment_id=f.attachment_id AND u.state='READY'
WHERE s.tenant_id=?1 AND s.reviewer_id=?2 AND s.case_id=?3 AND s.version=?4 AND f.attachment_id=?5
```

## 版本、证据和状态

- **发布版本。** definition_json 保存字段、规则、证据选择、默认语种、四语文案、用途和接收方。只在发布时插入，按同表最大版本提供新申请。表单关闭后阻止新建，历史记录依授权策略查询。已发布版本、正式快照、历史附件与审计只开放追加接口。草案没有阻止特权 SQL 直接更新历史的触发器，须限制数据库管理权限并为受控清理单设操作。
- **工作版本。** DRAFT 从 1 开始。保存字段、替换附件、开补件单、请求确认、正式提交、确认到期和撤回均增加版本。读取与预检不增加版本。日期保存为 YYYY-MM-DD，事件用 UTC 秒，接口输出带时区的时间。服务端校验 JSON 对象结构及键名，SQLite 的 json_valid 只校验语法。
- **预检与签署。** snapshot_ref 是对固定版本、收件方、用途、字段、附件 ID 和人工复核选择所作的稳定内容标识。通过的预检可以有已披露的人工复核警告。仅当允许例外且缺少 signedProof 时，本人可选择 alternativeUnavailable，不能消除已确认的编号冲突、签署不全或安全检查失败。
- **确认。** 针对版本 n 的成功预检创建确认，保存 previous_status 与快照标识，案件转 AWAITING_CONFIRMATION，版本 n+1。本人浏览器确认需重新核验目标机构、申请人、授权、状态、版本、材料和期限。修改后旧确认置 INVALIDATED，超时置 EXPIRED，案件返回 DRAFT 或 NEEDS_INFO 并加版。请求路径也要检查超时，不能等待定时清理。
- **提交与补件。** 本人确认后转 SUBMITTED，版本 n+2。经办人可转 ACCEPTED 或指定字段进入 NEEDS_INFO。补件请求必须按原案可改键集合逐一验证。正常补交时核对指定证据已替换，同批将本轮补件从 OPEN 改为 CLOSED，记录 closed_at 和 RESUBMITTED。缺件例外按下文处理。
- **撤回。** 本人可从四个非终态撤回到 WITHDRAWN。撤回同时关闭仍在 OPEN 或 ESCALATED 的补件，记录 WITHDRAWN 和时间，停止待办与催件。保留已送达凭证、专员信息及审计。ACCEPTED 与 WITHDRAWN 禁止继续编辑。

版本 3 的安家补贴样例从建单到首次回执依次到达申请版本 1 至 7。版本 8 要求补件，9 只换 signedProof，10 重新确认，11 获得第二份回执，12 收齐。首次提交的文件仍通过 submission_files 指向原对象。

### 缺件例外如何转交专员

1. 首次例外随本人确认送达，保留人工复核警告。若经办明确要求补签署证明，清除上次选择，记录补件 OPEN。只有本人可重新选择无法提供。
2. 允许例外且其他阻断项均解决后，本人再次确认。生成新回执并保持案件 SUBMITTED，同批把补件转 ESCALATED，记录 specialist_id 和 escalated_at，按已配置的有效专员转派。原经办人立即失去权限。提醒任务只处理 OPEN 补件，已排队提醒在投递前重查。专员与备份人选应在开启例外前配置，临时无有效人选时保留原单和材料，提示联系机构并告警，不报告虚假交接。
3. ESCALATED 期间禁止重复开补件单或直接收齐。只有当前受派且身份匹配的专员可提交核对结论。按当前案件版本和活动补件编号校验，一次写入 resolution_note、closed_at、SPECIALIST_RESOLVED，补件转 CLOSED，案件版本加一并记审计。案件仍为 SUBMITTED，不增加回执。此后经办人再走 /review 确认收齐。此时写操作要求的案件版本可能高于最近正式附件的提交版本。

## 一次本人确认的原子写入

[D1 SQL 事务说明](https://developers.cloudflare.com/d1/sql-api/sql-statements/)与 [D1Database.batch](https://developers.cloudflare.com/d1/worker-api/d1-database/)规定批内语句顺序执行，任一失败则整个批次回滚。Worker 只调用一次 `await env.DB.batch(statements)`，不发送 BEGIN、COMMIT 或跨请求维持事务。先在批次之外做好网络 I/O 和输入验证，再在写入条件中核验可变的授权、状态和版本。

1. 先鉴权，再查幂等记录。命中且请求指纹相同时，重建首次成功结果并按当前权限裁剪。同键异参返回 409 IDEMPOTENCY_CONFLICT。保留窗口为 24 小时，按创建时间检查，过期记录在写入批内按条件清除。首次结果需要保留足以重建当时响应的最少数据，不能用后来的草稿冒充原响应。
2. 为本次写入尝试生成全新 command_id。以租户、案件、确认号、状态、快照、有效期和版本为条件，将 OPEN 改为 CONSUMED 并记下该编号。再按同一编号、本人、案件和预期版本更新 cases，令 last_command_id 等于本次编号。
3. **UPDATE 影响零行仍可能是成功的 SQL。** 把必需的收件行写成 INSERT VALUES，其中非空 case_id 的值由下列标量子查询提供。若未命中新写入的版本和命令，子查询返回 NULL，NOT NULL 失败令整个批次回滚。先提交批次再检查 meta.changes 无法撤销已提交的其他操作。

```sql
SELECT case_id FROM cases
 WHERE tenant_id = ?1 AND case_id = ?2 AND version = ?3
   AND status = 'SUBMITTED' AND last_command_id = ?4
```

4. 同批写正式快照、提交附件引用、回执、案件分配、本轮补件关闭或转专员记录、幂等结果、审计和 outbox。对其他必须命中的更新使用同样的断言，例如转专员时要求同时存在本轮 ESCALATED 记录与一致的新分配。普通批量修改也须让关键条件未命中转为整批失败。禁止用 INSERT OR IGNORE 吞掉关键冲突。
5. 竞争失败后在主库重新鉴权并先查幂等记录，判定是已成功重试、过期、确认失效还是版本冲突。过期返回 410 CONFIRMATION_EXPIRED，内容变更返回 409 CONFIRMATION_INVALIDATED，旧版本返回 409 VERSION_CONFLICT。无法识别的数据库故障按故障处理并记录请求编号。断线重试必须沿用原幂等键。

## 托管边界与迁移门槛

[每个 D1 数据库按序处理查询](https://developers.cloudflare.com/d1/platform/limits/)。试点使用主库读写，不在副本上做授权、预检提交或幂等竞争判断。后续若引入[读副本与会话](https://developers.cloudflare.com/d1/best-practices/read-replication/)，需评估跨请求书签和过期授权。测试索引覆盖、最慢写批次、每租户峰值与队列堆积，达到实测瓶颈再按租户分库。禁止让一个案件依赖多个 D1 库的原子提交。

[D1 JSON](https://developers.cloudflare.com/d1/sql-api/query-json/) 使用文本存储。限制表单定义、字段值、预检问题和幂等响应的总字节数，避免触及行大小上限。原件和大块识别结果存私有 R2，数据库只引用对象。备份演练同时核对 [D1 恢复点](https://developers.cloudflare.com/d1/reference/time-travel/)、R2 原件与外部邮件记录。恢复后先暂停投递并对账，再恢复通知，避免历史任务重复发送。

评审通过后，先在隔离环境验证空库建表、升级、外键、回执回放、恢复和失败补偿，再将批准版本放入 `migrations/d1`，明确配置[迁移目录](https://developers.cloudflare.com/d1/reference/migrations/)。正式迁移按新增文件推进，禁止修改已应用的脚本。
