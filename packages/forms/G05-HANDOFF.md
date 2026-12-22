# G05 交接说明（表单发布与经办台）

分支 `bot/g05`。写入范围：`packages/forms/`、`apps/worker/src/staff/`、`apps/web/src/staff/`。

## 本地验证（Node 24，无需安装依赖）

    node --test packages/forms/src/*.test.ts apps/worker/src/staff/*.test.ts apps/web/src/staff/*.test.ts
    node apps/worker/src/staff/dev-server.ts     # http://127.0.0.1:8787/staff/inbox?as=rev_a （演示身份：rev_a rev_b spec_1 manager_1 editor_1）

## 已实现
- 模板（安家补贴，四语与 fixtures/manifest.*.json 完全一致；空白表）、字段/规则/条件配置校验（重复键、循环条件、未知引用、类型、仅网页条件泄露）。
- 四语关键译文检查、发布自检（域名验证、HTTPS、租户路由、登录、代理授权与自检、默认经办人与专员）。
- 预览（纯函数，四语 × 正常/缺件/例外），发布生成不可变 formVersion，暂停/恢复，MCP/A2A 开关，规范链接与二维码（自带 QR 编码器，已经 zxing-cpp 解码核对）。
- 审核工作台：仅当前受派、同机构、网页会话的有效 REVIEWER 可见已正式提交的快照；待办筛选与分页；历史轮次与差异；受限原件读取；指定项补件（锁定版本字段白名单 + 原因）；确认收齐（与补贴审批分开）；转派；专员处置升级例外。
- 服务端渲染后台页面，四语，动态文本全部转义。

## 需要其他组接入
- G02：`StaffPrincipal`（tenantId、principalId、channel、csrfValid）须由服务端会话产生；机构管理员/可建表权限 `canCreateForms`；发布环境 `PublishEnvironment`（域名、OAuth、自检）。
- G03：实现 `StaffStore`（条件更新、幂等、审计、outbox）；申请人补交后写入第二轮快照；首交时分配默认经办人；升级时转派专员。存储 forms 草案（draftRevision）需要新表，由 G03 建迁移。
- G07：实现 `SubmissionFileReader`。
- G04：页面外壳与组件可替换 `html.ts` 的 page()；公共词典从 fixtures/locales 读取。
- G00：在 Worker 入口挂载 `createStaffRouter`，静态资源提供 staff 页面；管理接口尚未写入 contracts/openapi.yaml（integration.md 标为待增补）。

## 证据边界
全部为 mock（内存替身）与 local 进程内 HTTP，未接入 D1、R2、真实身份或部署。
