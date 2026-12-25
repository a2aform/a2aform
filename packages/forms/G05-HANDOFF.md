# G05 交接说明 · 可视化表单设计器、投稿工作流与企业工作台

- **任务编号**：G05
- **开发分支**：`catalog/g05`（基于冻结基线 `185327e92c7908452b94952fd769dd78a0e362cf`）
- **写入边界（100% 符合 `plan/lanes.json`）**：
  - `packages/forms/`
  - `apps/worker/src/staff/`
  - `apps/web/src/staff/`

---

## 一、已交付的核心生产级能力

### 1. 可视化表单设计器与 31 类字段组件库（`packages/forms/src/builder-model.ts` + `apps/web/src/staff/builder/`）
- **31 类字段组件**（完全对齐 `@a2aform/contracts` 的 `EXTENDED_FIELD_TYPES`，超过 24 类要求）：
  - 基础输入：`text`, `textarea`, `number`, `integer`, `decimal`, `money`, `percentage`, `date`, `time`, `dateRange`
  - 联系与身份：`personName`, `address`, `country`, `phone`, `email`, `identifier`, `identityDocument`
  - 选择与开关：`radio`, `multiselect`, `select`, `boolean`
  - 文件与声明：`file`, `attachment`, `image`, `declaration`
  - 结构与高级：`group`（重复字段组，支持可视化子字段增删改与 `minItems`/`maxItems`）, `composite`, `step`, `calculated`（声明式 `sum`/`count`/`concat`）, `readonly`, `dynamic`
- **稳定键保护**：`updateFieldDisplayLabel` 仅修改多语显示名称，绝不改写内部稳定字段键（`key`）。
- **无代码完整建表**：桌面端左组件库 / 中画布 / 右属性栏 / 顶操作栏，移动端（`<960px` 至 `320px`）自动切换层级式 Tab 编辑；提供高级结构化 JSON 只读与合规模板导入视图。
- **撤销/重做与自动保存**：`createBuilderHistory` / `pushBuilderHistory` / `undoBuilderHistory` / `redoBuilderHistory`（最大深度 100）+ 本地自动保存提示 + 敏感级别（10 级）与 `aiAssistAllowed` 开关 + 与既有 `FormDraft` 无损双向转换（`builderDocToFormDraft` / `formDraftToBuilderDoc`）。

### 2. 可视化规则引擎、循环/冲突检测与零副作用试填（`packages/forms/src/rule-engine.ts`）
- 图形化支持 `AND` (`allOf`) / `OR` (`anyOf`) / `NOT` (`not`) 组合条件、字段比较、数值范围、日期先后、条件显隐（如“现场领取隐藏邮寄地址且不必填”）、条件必填（如“企业类型要求营业执照”）及重复组显隐（如“有家属显示家庭成员组”）。
- **循环与冲突检测器（`detectRuleCyclesAndConflicts`，TH-006）**：覆盖显隐规则、条件必填规则、校验规则、附件条件及计算字段依赖图；DFS 三色环检测精确标出循环字段链路（如 `fieldA → fieldB → fieldC → fieldA`），输出四语修复提示，**立即阻止发布并 100% 保留其余编辑成果**；同时拦截逻辑矛盾（如 `AND(status=="open", status=="closed")`）、未知引用、仅网页敏感字段泄露和不安全正则。
- **零副作用试填与双助手模拟（`runZeroSideEffectTrial`）**：桌面/手机（375px）双尺寸四语预览、虚构资料试填、隐藏字段自动剔除（`stripHiddenFields`，不进入提交结果，TH-007 / EX-07）、AI 双助手反馈与一键清空练习数据，硬性保证 `formalSideEffectsCount: 0`、零正式申请写入、零外发。

### 3. 四语翻译审计、模板派生升级与正式收件发布（`packages/forms/src/i18n-audit.ts` + `packages/forms/src/template-lifecycle.ts`）
- **四语翻译矩阵（`auditBuilderTranslations`，TH-012 / AF-054）**：逐语核验 `zh-CN`/`en`/`ja`/`es` 全部槽位，分类标出 `translated`、`missing_critical`（阻断该语言正式发布）、`fallback`（标注回退语言）与 `pending_review`。
- **模板生命周期与服务端许可门禁（`checkTemplateActionAllowed`）**：覆盖 `DRAFT`/`TRIAL`/`PENDING_REVIEW`/`PUBLISHED`/`SUSPENDED`/`REVOKED`/`ARCHIVED` 与 5 种可见性范围；**公共事务 `practice_only` 与 `index_only` 模板硬性禁止发布为正式收件链接（`403 PRACTICE_ONLY_OFFICIAL_INTAKE_FORBIDDEN`），前端篡改 `officialIntakeAuthorized: true` 无法绕过**。
- **本地派生与安全升级（`forkTemplateLocally`、`diffBuilderVersions`、`previewUpstreamUpgrade`、`applyUpstreamUpgradePreservingLocal`，TH-007 / TH-010 / EX-07）**：复制生成独立本地 ID、继承上游许可并保留署名；上游发布新版时展示字段/规则/附件/不兼容差异，支持暂不升级或在保留本地定制修改的前提下采纳升级；既有正式实例与在办案件保持锁定旧版（仅新申请启用新版）。
- **正式收件发布与撤稿（TH-011）**：生成规范 HTTPS 链接与本地 SVG 二维码（复用 `qrSvg`），支持暂停/恢复/关闭收件；作者撤稿后立即停止新复制与下载（`410 RESOURCE_REVOKED`），历史回执与既有分叉不受影响。

### 4. 出站白名单脱敏投稿与独立内容审核工作台（`packages/forms/src/contribution-sanitizer.ts` + `apps/worker/src/staff/workspace-service.ts` + `ContributionsPage.tsx` + `ReviewsPage.tsx`）
- **8 种投稿类型**：`source_url`, `blank_template`, `blank_file`, `new_version`, `translation`, `correction`, `simulation_scenario`, `guide`。
- **强制出站白名单脱敏器（`sanitizeContributionOutbound`，EX-08 / EX-11）**：仅显式提取公开字段，强制剔除并记录 `strippedPrivateKeys`（个人答案、`defaultValue`、企业内部配置、真实业务附件、`applicantId`/`caseId`、收件人、员工数据、凭据/Token/本地密钥、内部地址/私有回调等）；拦截 PII、密钥、内网主机（SSRF）、非 HTTPS 链接、缺失许可与可执行/宏/PDF-JS 文件；取消预览零请求发送；需明确勾选 `confirmedOutbound: true` 才可提交（返回 `202` 与独立 `COMMUNITY_CONTRIBUTION_RECEIPT`，与正式办件回执严格区分）。
- **10 种投稿状态与异人审核（EX-09 / EX-10 / EX-11 / EX-12）**：完整覆盖 `DRAFT`..`DELISTED`，幂等键防重放（同键同体同回执，异体 `409 IDEMPOTENCY_CONFLICT`），退修后按原投稿号重提递增 `revision`（过时审核决定返回 `409 REVISION_CONFLICT`）。
- **9 个审核队列与硬性门禁**：支持 `pending`、`needs_info`、`license_check`、`duplicate`、`sensitive_risk`、`approved`、`rejected`、`delisted`、`reports`；**硬性禁止投稿人自审（`403 SELF_REVIEW_FORBIDDEN`）**；**空白文件走私有隔离区扫描，非 `CLEAN`（含 `PENDING`/`REJECTED`/`UNAVAILABLE`）严禁公开上架（`503 SCANNER_UNAVAILABLE` / `422 SCAN_NOT_CLEAN`）**，通过或拒稿/撤回后自动清理隔离区文件。

### 5. 企业收件经办工作台增强（`StaffConsoleApp.tsx` + `apps/worker/src/staff/router.ts`）
- 100% 保留既有 `StaffConsoleApp`、`AdminFormsList`、`AdminFormEditor`、`AdminDomains` 导出与所有既有 `data-testid` 选择器。
- 新增按案件号/申请人/表单搜索、状态与表单筛选、CSV/JSON 导出（`/api/v1/staff/inbox/export`）及顶部快速跳转设计器/投稿/审核台入口。
- 案件详情页与 API **显式区分“材料收齐（`ACCEPTED` / `MATERIALS_COMPLETE_APPROVAL_PENDING`）”与“业务最终批准”**，并严格执行单项退补作用域限制（`422 CORRECTION_SCOPE_VIOLATION` 阻止篡改未退回的已通过内容）。

---

## 二、交给 G00-B 的路由与服务接线接口

### 1. 前端路由挂载（`apps/web/src/staff/index.ts`）
G00-B 在 `apps/web/src/main.tsx` 或 `AppRouter` 中直接展开挂载：
```ts
import { G05StaffMounts } from "./staff/index.ts";
// <AppRouter mounts={{ ...G04CatalogMounts, ...G05StaffMounts }} />
```
`G05StaffMounts: Partial<WebRouteMounts>` 导出以下 7 个页面组件：
- `BuilderPage`（`/builder`、`/builder/:slug`）
- `ContributionsPage`（`/contributions`、`/contributions/:contributionId`）
- `ReviewsPage`（`/reviews`、`/reviews/:reviewId`）
- `StaffInboxPage`（`/staff`、`/staff/inbox`）
- `StaffCasePage`（`/staff/cases/:caseId`）
- `AdminFormsPage`（`/admin/forms`）
- `AdminFormEditPage`（`/admin/forms/:slug`）

同时保留原具名导出：`StaffConsoleApp`, `AdminFormsList`, `AdminFormEditor`, `AdminDomains`。

### 2. Worker 路由扩展（`apps/worker/src/staff/router.ts` & `workspace-service.ts`）
- `createStaffRouter(deps)` 向后 100% 兼容（新增可选参数 `workspace?: TemplateWorkspaceService`、`moderation?: ContributionModerationService`，未传时自动初始化内存实例）。
- 已有 `apps/worker/src/router.ts` 已将 `/api/v1/admin/*`、`/api/v1/staff/*`、`/api/v1/contributions*`、`/api/v1/reviews/*` 分发至 `deps.staffRoutes`，G00-B 可按需注入持久化版本的 `TemplateWorkspaceService` / `ContributionModerationService`（对接 G03 D1 与 G07 R2/扫描器）。
- 新增 G05 HTTP 端点：
  - `GET/POST /api/v1/admin/templates`
  - `GET/PATCH /api/v1/admin/templates/:id`
  - `POST /api/v1/admin/templates/:id/trial`（零副作用试填）
  - `POST /api/v1/admin/templates/:id/fork`（独立本地复制）
  - `POST /api/v1/admin/templates/:id/publish-version`（冻结版本）
  - `GET /api/v1/admin/templates/:id/diff`、`POST /api/v1/admin/templates/:id/upgrade`（上游差异与安全升级）
  - `POST /api/v1/admin/templates/:id/publish-instance`（正式收件发布，阻断 `practice_only`）
  - `POST /api/v1/admin/templates/:id/revoke`（作者撤稿）
  - `POST /api/v1/contributions/preview`（出站白名单预览，零副作用）
  - `GET/POST /api/v1/contributions`、`GET /api/v1/contributions/:id`、`POST /api/v1/contributions/:id/revisions`、`POST /api/v1/contributions/:id/withdraw`
  - `GET /api/v1/reviews?bucket=...`、`GET /api/v1/reviews/:id`、`POST /api/v1/reviews/:id/decisions`、`POST /api/v1/reviews/:id/reports`
  - `GET /api/v1/staff/inbox/export?format=csv|json`

---

## 三、待 G04 / G00-B 合入 `fixtures/locales/{zh-CN,en,ja,es}.json` 的四语词条清单

> G05 严格遵守目录边界未触碰 `fixtures/locales/`。以下 133 个键已内置于 `apps/web/src/staff/g05-i18n.ts`（122 个 UI 键）与 `apps/worker/src/staff/messages.ts`（新增 11 个错误码键），四语键名及 `{placeholder}` 占位符已通过自动化单元测试核验 100% 一致：

- **UI 词条（122 键，来源：`apps/web/src/staff/g05-i18n.ts`）**：
  - 导航（4）：`g05.nav.builder`, `g05.nav.contributions`, `g05.nav.reviews`, `g05.nav.inbox`
  - 设计器顶部与模板（16）：`g05.builder.title`, `g05.builder.newBlank`, `g05.builder.fromOnboarding`, `g05.builder.fromRelocation`, `g05.builder.fromPractice`, `g05.builder.forkLocal`, `g05.builder.importJson`, `g05.builder.undo`, `g05.builder.redo`, `g05.builder.autosaved` (`{time}`), `g05.builder.unsaved`, `g05.builder.saveDraft`, `g05.builder.previewTrial`, `g05.builder.publishIntake`, `g05.builder.contribute`, `g05.builder.diffUpgrade`
  - 组件库与画布（13）：`g05.builder.palette` (`{count}`), `g05.builder.cat.basic`, `g05.builder.cat.contact_identity`, `g05.builder.cat.choices`, `g05.builder.cat.files_declarations`, `g05.builder.cat.structure_advanced`, `g05.builder.canvas`, `g05.builder.addSection`, `g05.builder.emptyCanvas`, `g05.builder.tab.props`, `g05.builder.tab.rules`, `g05.builder.tab.i18n`, `g05.builder.tab.json`
  - 属性与字段操作（13）：`g05.builder.stableKey`, `g05.builder.displayLabel`, `g05.builder.helpText`, `g05.builder.placeholder`, `g05.builder.required`, `g05.builder.readOnly`, `g05.builder.webOnly`, `g05.builder.aiAssist`, `g05.builder.sensitivity`, `g05.builder.moveUp`, `g05.builder.moveDown`, `g05.builder.duplicate`, `g05.builder.delete`
  - 规则、循环与四语审计（13）：`g05.builder.rules.visibility`, `g05.builder.rules.requirement`, `g05.builder.rules.addVis`, `g05.builder.rules.addReq`, `g05.builder.rules.combinator`, `g05.builder.rules.presetOnsite`, `g05.builder.rules.presetEnterprise`, `g05.builder.rules.presetFamily`, `g05.builder.cycleAlert`, `g05.builder.i18n.translated`, `g05.builder.i18n.missing`, `g05.builder.i18n.fallback`, `g05.builder.i18n.pending`
  - 试填、发布与版本差异（22）：`g05.builder.trial.banner`, `g05.builder.trial.desktop`, `g05.builder.trial.mobile`, `g05.builder.trial.runAi`, `g05.builder.trial.clear`, `g05.builder.trial.payload`, `g05.builder.publish.practiceBlocked`, `g05.builder.publish.recipientOrg`, `g05.builder.publish.intakeNotice`, `g05.builder.publish.audience`, `g05.builder.publish.auth`, `g05.builder.publish.allowAnon`, `g05.builder.publish.allowCorr`, `g05.builder.publish.retention`, `g05.builder.publish.reviewer`, `g05.builder.publish.specialist`, `g05.builder.publish.confirmBtn`, `g05.builder.publish.pause`, `g05.builder.publish.resume`, `g05.builder.publish.close`, `g05.builder.diff.defer`, `g05.builder.diff.adopt`
  - 投稿工作流（19）：`g05.contrib.title`, `g05.contrib.subtitle`, `g05.contrib.kind`, `g05.contrib.kind.source_url`, `g05.contrib.kind.blank_template`, `g05.contrib.kind.blank_file`, `g05.contrib.kind.new_version`, `g05.contrib.kind.translation`, `g05.contrib.kind.correction`, `g05.contrib.kind.simulation_scenario`, `g05.contrib.kind.guide`, `g05.contrib.previewBtn`, `g05.contrib.cancelBtn`, `g05.contrib.confirmCheck`, `g05.contrib.submitBtn`, `g05.contrib.receiptBadge`, `g05.contrib.resubmit`, `g05.contrib.withdraw`, `g05.contrib.strippedTitle`
  - 内容审核台（17）：`g05.review.title`, `g05.review.q.pending`, `g05.review.q.needs_info`, `g05.review.q.license_check`, `g05.review.q.duplicate`, `g05.review.q.sensitive_risk`, `g05.review.q.approved`, `g05.review.q.rejected`, `g05.review.q.delisted`, `g05.review.q.reports`, `g05.review.selfBlocked`, `g05.review.scanBlocked`, `g05.review.approve`, `g05.review.requestChanges`, `g05.review.reject`, `g05.review.delist`, `g05.review.reasonLabel`
  - 企业收件经办台（5）：`g05.staff.searchPlaceholder`, `g05.staff.exportCsv`, `g05.staff.exportJson`, `g05.staff.materialsVsApproval`, `g05.staff.correctionScopeNote`
- **服务端错误词条（11 键，来源：`apps/worker/src/staff/messages.ts`）**：
  - `error.SELF_REVIEW_FORBIDDEN`, `error.UNSAFE_OUTBOUND_CONTENT`, `error.OUTBOUND_CONFIRMATION_REQUIRED`, `error.SCANNER_UNAVAILABLE`, `error.SCAN_NOT_CLEAN`, `error.LICENSE_RESTRICTED`, `error.PRACTICE_ONLY_OFFICIAL_INTAKE_FORBIDDEN`, `error.CYCLE_DETECTED`, `error.TRANSLATION_MISSING_CRITICAL`, `error.RESOURCE_REVOKED`, `error.CORRECTION_SCOPE_VIOLATION`

---

## 四、本地验证命令与证据边界

```bash
node --test packages/forms/src/*.test.ts apps/worker/src/staff/*.test.ts apps/web/src/staff/*.test.ts
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm verify
```

- **证据类型**：`mock`（内存模板/投稿/审核/经办仓储）+ `local-worker`（HTTP 路由器进程内全链路验证与原 Worker 联调测试）+ `ssr-smoke`（React 19 `renderToStaticMarkup` 真实组件渲染校验）。
- **未执行项**：真实浏览器 Playwright E2E（待 G00-B 挂载 `G05StaffMounts` 进 `AppRouter` 后由 G08-B 独立执行）、真实 D1/R2 持久化绑定（待 G03/G07 合并后在 G00-B 接线）、远端 `git push`（待负责人登录 `myrust-go` 凭据后推送）。
