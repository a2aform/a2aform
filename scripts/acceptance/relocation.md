# AF-001 / AF-009 / AF-022 / AF-026 / AF-028 / AF-029 · 链接到补件验收

使用 Node.js 24.2 或更新的 24.x 版本。脚本仅接受一个普通 HTTPS 表单链接。它是独立的 MCP 协议客户端，按预设的合成材料执行固定场景。申请人和经办人通过各自的 WEB 客户端完成授权、确认与审核。此结果不代表外部大模型或品牌客户端已完成接入。

## 先做本地检查

在已安装工作区依赖的仓库根目录执行以下命令。测试把 HTTP 请求交给本地 Worker 生产路由，使用内存 SQLite、临时合成会话和内存文件，不访问外网或发信。

```sh
node --test scripts/acceptance/relocation.test.mjs
pnpm exec eslint scripts/acceptance
```

本地测试核对阻断条件、授权回调和错误时撤销授权。正常流程核查一案、两份回执、四次附件上传、六条待通知记录和零个有效测试令牌。

## 远程执行条件

- 仅使用经授权的隔离验收表单、测试用户和受控收件箱。此操作将创建客户端注册、申请、附件、回执、审核记录和通知，数据按机构保留策略保存。每次运行都会新建一件申请。
- 目标链接必须为预先指定来源下的 `/f/relocation`，无查询参数和片段。表单 ID 必须为 `form_relocation`，发布内容沿用 `fixtures/manifest.zh-CN.json` 的五个字段、两个附件和编号一致性规则。**中文标题须明确包含“验收”**。保留 `auth=organization` 并启用 WEB 和 MCP。建议设为私有表单，仅允许指定测试申请人访问。
- 配置 D1、持久文件存储、经办角色和路由，确认默认经办人是此次测试的审核人。邮件需要独立配置发件服务、任务处理和受控地址。
- 以两个专用测试账号分别正常登录，分别保存 Playwright storageState JSON 至仓库外的私有目录，文件权限 0600。脚本只使用与指定 HTTPS 主机匹配且未过期的 `__Host-a2aform` 会话。两个账号须位于同一租户且彼此不同。妥善保管测试会话，完成后退出登录并删除临时文件。
- 通过动态注册使用 `http://127.0.0.1:8765/acceptance/callback`。客户端本地读取授权响应中的重定向地址，校验回调、state、iss 后使用 PKCE S256 交换令牌。无需启动回调服务。任何重定向都不会被自动跟随。

```sh
A2AFORM_ACCEPTANCE_ORIGIN=https://forms.example.org \
A2AFORM_ACCEPTANCE_WRITE=synthetic-relocation \
A2AFORM_APPLICANT_STATE=/private/example/applicant.json \
A2AFORM_REVIEWER_STATE=/private/example/reviewer.json \
A2AFORM_ACCEPTANCE_PAUSE_SECONDS=75 \
node scripts/acceptance/relocation.mjs https://forms.example.org/f/relocation
```

## 证据与边界

1. 从普通链接响应头发现同源 manifest 和 MCP。通过申请人会话校验表单及授权范围，直接向普通表单链接发送 MCP 请求。核对令牌有效期与工具清单。
2. 用合成资料创建草稿并填写，生成带文本层的 PDF。错号证明须触发 `LEASE_NO_MISMATCH`，替换后预检通过。助手只能发起确认请求。
3. 独立的 WEB 测试客户端核对申请人、确认页、字段、附件和版本后执行明确的测试确认。经办人读取回执，仅退回签署证明。助手从原链接找到同一个案，保留租约和已填字段，替换证明，复检，再由 WEB 测试客户端确认。
4. 经办人核对补件历史并收齐。脚本核对同一案件的两份不同回执，在成功或业务失败时撤销本次授权。若进程被强制终止，需在测试账号的授权管理页核对残留授权。动态客户端注册按服务端闲置清理策略回收。
5. 标准输出仅含阶段、时间、轮次、期限、计数和截短的案件与回执摘要。以退出码 0 和 `WORKFLOW_PASSED` 判断业务流程通过。非零退出时先检查最后一个成功阶段，避免重复提交。
6. `A2AFORM_ACCEPTANCE_PAUSE_SECONDS` 可设 0 至 300，默认 0。脚本在两次 `SUBMITTED`、`NEEDS_INFO` 和 `ACCEPTED` 后各等待一次。**等待不证明邮件已送达**。分别核对受控收件箱和通知记录。两次提交应各通知申请人、经办人，退回和收齐应各通知申请人。仅有出站队列记录或服务商接收凭证时，应单独注明尚未核实收件箱。

## 机构试点上线

1. 给现有 D1 按序应用迁移，包含 0008。将域名绑定到启用的机构，配置有效的申请人、经办人、表单角色和分派策略。不要安装本地演示身份或授予通用访问权限。
2. 默认沿用 OIDC。没有企业身份源时可在 HTTPS 下显式启用 `INVITE_LOGIN=true`。用 `node scripts/release/issue-invite.mjs --tenant <tenant> --principal <principal> --out <private-absolute-prefix> --ttl 1800` 为已核实的成员签发。仅向对应库写入 .sql，将 .code 单独安全交给本人。每次登录需一枚未过期的新码。禁止放入表单链接、AI 对话或版本库。登录入口是 /auth/login。
3. 在 Worker 中显式配置 `EMAIL_PROVIDER=cloudflare`、`EMAIL_FROM` 和绑定名 `EMAIL` 的 send_email，限制已验证的发件地址。或单独启用 resend 并将 RESEND_API_KEY 作为秘密配置。可用 EMAIL_ALLOWED_RECIPIENTS 限制试点收件人。确认租户 policy_json 的 notificationEmails 按主体 ID 映射核实过的地址，publicOrigin 使用已验证的本站 HTTPS 来源。配置 NOTIFY_QUEUE 的生产者、消费者、死信队列与定时扫描。切勿把个人地址或令牌放进表单定义。
4. 把普通 /f/ 链接发给支持远程 MCP 与 OAuth 的助手。用浏览器在机构域名授权本次表单。检查助手给出的预检结果，再从原站确认。退回后查阅同一申请，仅补指定材料。经办收齐只表示材料完整。仅能读取网页的助手可解释要求，不能承诺自动提交。
