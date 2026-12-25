# G04 交付交接文档：全球模板中心、四语产品体验与填写端

本分支为 **`catalog/g04`**，基于冻结基线 `FROZEN_SHA = 185327e92c7908452b94952fd769dd78a0e362cf`（`catalog/g00-a`）。所有改动严格限制在 `plan/lanes.json` 授权给 G04 的五个目录内：

- `apps/web/src/catalog/`
- `apps/web/src/applicant/`
- `apps/web/src/ui/`
- `apps/web/src/i18n/`
- `fixtures/locales/`

未修改根 `package.json`、未引入任何新增 npm 依赖、未触碰 `apps/web/src/router.tsx`、`apps/web/src/lib/`、`docs/` 或其他组路径。

---

## 1. 供 G00-B 接入 `AppRouter` 的挂载点（`G04CatalogMounts`）

`apps/web/src/catalog/index.ts` 已导出符合 `apps/web/src/lib/routes.ts` 契约的 `G04CatalogMounts: Partial<WebRouteMounts>`：

```tsx
import { AppRouter } from "./router.tsx";
import { G04CatalogMounts } from "./catalog/index.ts";
// import { G05StaffMounts } from "./staff/index.ts";

<AppRouter mounts={{ ...G04CatalogMounts /* , ...G05StaffMounts */ }} />
```

### 包含的六个挂载页面

| 挂载键 (`WebRouteMounts`) | 对应路由 | G04 实现组件 | 说明 |
|---|---|---|---|
| `HomePage` | `/` | `CatalogHomePage` | 聚焦自然意图与表号搜索的全球表单首页、快捷场景、地区/分类导航、13 案例演练入口、精选模板、保留 `/f/relocation` 入口、投稿入口 |
| `CatalogPage` | `/catalog`、`/templates` | `GlobalCatalogPage` | 全球模板中心：NFKC 与表号/多语别名归一化、搜索建议、可清除搜索历史、多维筛选、网格/列表切换、同主题分组不合并权利、Cursor 分页、空态新建与提交来源 |
| `CatalogItemPage` | `/catalog/:resourceId`、`/templates/:resourceId` | `CatalogDetailPage` | 详情页：原文名与界面/原表语言分离、6 项许可权利矩阵、下载前透明声明、索引拒绝下载说明、材料清单/步骤/常见错误、版本差异、相关资源、纠错/译文入口、按 `allowedActions` 渲染按钮 |
| `SimulatePage` | `/simulate/:slug` | `DualAgentSimulatePage` | 13 案例统一切换、Mode A（手填）/ Mode B（AI 辅助）/ Mode C（双助手模拟）、零正式副作用保证、涉签/税/法/披露非官方免责声明、严禁展示正式提交按钮、一键清空零残留 |
| `WorkspacePage` | `/workspace`、`/workspace/:section` | `UserWorkspacePage` | 11 分区个人工作台（办件与投稿严格分列，分别使用 `StatusBadge` 与 `ContributionStatusBadge`） |
| `DownloadsPage` | `/downloads` | `OfflineDownloadsPage` | 在线/镜像/离线断网模式、免账号单表/国家/分类/全量签名包下载、离线包原子校验导入与损坏回退、本地派生版本差异与保留本地修改的选择性升级、离线本地试填 |

### 关键集成注意事项（G00-B）

1. **双 I18n Context 自动桥接**：`CatalogI18nBridge` 自动侦测并适配 `apps/web/src/lib/i18n.tsx`（由 `main.tsx` 挂载）与 `apps/web/src/i18n/context.tsx`（供 `apps/web/src/ui/` 与 `ApplicantApp` 使用）。在 `AppRouter` 顶部切换四语时，所有 G04 页面不会卸载，保留当前搜索条件、步骤与已填写数据。
2. **宽屏布局兼容**：`apps/web/src/ui/components.css` 已通过 `.a2a-main.a2a-main-narrow:has(.a2a-wide-page)` 自动将 G04 页面扩展至 `--workspace-max (1160px)`，同时不影响原有 `/f/relocation` 窄栏表单体验。建议 G00-B 在 `router.tsx` 中将 `home / catalog / catalogItem / simulate / workspace / downloads` 纳入宽布局判断列表以兼容不支持 `:has()` 的极老旧内核。
3. **原有 `/f/relocation` 流程 100% 保留**：`ApplicantApp`、`FormEntryView`、`CaseEditorView`、`ConfirmationView`、`CorrectionView`、`CaseStatusView`、`MyCasesView` 与全部现有 `data-testid` 及 AF 测试行为完全保持兼容。
4. **Vitest 配置文件扩展建议（G00-B）**：由于 G04 不修改根 `vitest.config.ts`，当前已通过 `apps/web/src/applicant/__tests__/g04-catalog-suite.test.ts` 桥接执行 `apps/web/src/catalog/__tests__/*.test.ts`。G00-B 可在 `vitest.config.ts` 中直接补充 `"apps/web/src/catalog/**/*.test.ts"`。

---

## 2. 供 G05 复用的共享组件、渲染器与四语词条扩展规范

### 共享 UI 组件（`apps/web/src/ui/`）

- `Badge`：通用“图标 + 文案”语义徽标（`neutral | info | attention | success | danger`，绝不以颜色作为唯一状态信号）。
- `ContributionStatusBadge`：专用于公开目录投稿审核状态（10 态，虚线边框与独立 `data-contribution-status` 属性），确保与办件状态 `StatusBadge`（6 态）严格分离。
- 新增通用样式类：`.a2a-tabs`、`.a2a-tab`、`.a2a-chip`、`.a2a-progress-track`、`.a2a-progress-fill`。

### 通用表单渲染与 AI 辅助（`apps/web/src/applicant/`）

- `GenericFormRenderer` + `declarative-rules.ts`：基于 `@a2aform/contracts` 的 `FormDefinitionSpec` 驱动渲染与纯声明式规则求值（无 `eval` / `new Function`），支持多步骤、重复分组、条件显隐（隐藏字段自动从校验与输出中剥离）、结构化错误（哪里错 + 为什么 + 如何修 + 其他已填内容保留）与 ARIA 关联。
- `AiAssistPanel`：Mode B AI 辅助面板（复制链接、复制排除 `webOnly` 字段的结构化提示词、解析 JSON 建议、5 类来源标识徽标、禁止默认勾选覆盖项、逐项编辑与采纳）。

### 四语词典扩展规范（`fixtures/locales/` & `apps/web/src/i18n/`）

1. 当前四份词典（`zh-CN.json`、`en.json`、`ja.json`、`es.json`）均包含 **863 个键**，键值、占位符集合、无重复键、无空串已通过 `tools/verify.py` 及 `validateLocaleDictionaries()` 严格校验。
2. 供 G05 复用的新增工具（均从 `apps/web/src/i18n` 导出）：
   - `resolveLocalizedText(value, locale, fallbackLocale)`：解析 `LocalizedText` 并显式返回 `isFallback` 与 `resolvedLocale`，用于 TH-012 缺译提示。
   - `checkTranslationCompleteness(items, enabledLocales)`：输出 `missingLocales` 与 `publishBlockedLocales`，用于阻止关键译文缺失的语言版本正式发布（TH-012）。
   - `getLanguageDisplayName(langCode, uiLocale)`：独立展示原表语言名称，与界面语言清晰分离。
   - `validateLocaleDictionaries()`：校验四语词典键与 `{placeholder}` 100% 一致。
3. **G05 新增词条约定**：请按域前缀命名（如 `builder.*`、`review.*`、`moderation.*`），必须四文件同步提供完整自然翻译，避免拼接句子片段，占位符仅使用 `{camelCase}` 并在提交前通过 `.venv/bin/python -B tools/verify.py`。

---

## 3. 依赖边界与 Mock / Fallback 说明

- **目录与投稿 HTTP 接口**：`CatalogClient` 优先请求 `/api/v1/catalog`、`/api/v1/catalog/{id}` 和 `/api/v1/contributions`。在 G03 / G07 尚未合并或后端返回 404/不可达时，自动优雅回退到明确标识的合成目录夹具（`dataSource: "synthetic_fallback"`），绝不白屏，并在页面顶部以状态提示明确说明当前为本地合成数据。
- **离线断网模式**：选择离线模式后，`CatalogClient` 在客户端强制阻断全部 `fetch()` 调用（`outboundRequestCount === 0`），仅使用本地已安装模板与导入的 `a2aform.package.v1` 离线包。
- **模拟演练引擎**：全部 13 个案例在客户端通过统一声明式引擎确定性运行（`formalSideEffectsCount: 0`），不写入任何后端正式办件、文件或通知队列。
