# G00-A 冻结契约与跨组交接说明

本文档由 **G00-A** 在 `catalog/g00-a` 分支冻结，作为 **G01–G08** 并行开发和 **G00-B / G08-B** 整合验收的唯一公共契约说明。

## 1. 写入边界与分工（`plan/lanes.json`）

执行 `python3 tools/dispatch.py check` 与 `python3 tools/dispatch.py brief Gxx` 可核验全部 9 条通道，无任何路径前缀重叠：

| 组别 | 分支 | 允许写入路径 | 模块文档放置位置（严禁写 `docs/`） |
|---|---|---|---|
| G00 | `catalog/g00-a` / `catalog/g00-b` | 根目录与锁文件、[packages/contracts/](../../packages/contracts/)、[contracts/openapi.yaml](../../contracts/openapi.yaml)、[apps/worker/src/router.ts](../../apps/worker/src/router.ts)、[apps/worker/src/wiring.ts](../../apps/worker/src/wiring.ts)、[apps/web/src/router.tsx](../../apps/web/src/router.tsx)、[apps/web/src/lib/](../../apps/web/src/lib/)、`docs/`、[plan/lanes.json](../../plan/lanes.json)、`qa/*-acceptance.csv` | `docs/` |
| G01 | `catalog/g01` | `packages/domain/` | `packages/domain/README.md`、`packages/domain/G01-HANDOFF.md` |
| G02 | `catalog/g02` | `packages/adapters/identity/`、`apps/worker/src/identity/`、`apps/web/src/identity/` | `packages/adapters/identity/README.md`、`packages/adapters/identity/G02-HANDOFF.md` |
| G03 | `catalog/g03` | `packages/adapters/d1/`、`apps/worker/src/cases/`、`apps/worker/src/catalog/`、`migrations/d1/` | `packages/adapters/d1/README.md`、`packages/adapters/d1/G03-HANDOFF.md` |
| G04 | `catalog/g04` | `apps/web/src/applicant/`、`apps/web/src/catalog/`、`apps/web/src/ui/`、`apps/web/src/i18n/`、`fixtures/locales/` | `apps/web/src/catalog/G04-HANDOFF.md` |
| G05 | `catalog/g05` | `apps/web/src/staff/`、`apps/worker/src/staff/`、`packages/forms/` | `packages/forms/G05-HANDOFF.md` |
| G06 | `catalog/g06` | `packages/adapters/mcp/`、`packages/adapters/a2a/`、`apps/worker/src/agents/`、`integrations/` | `integrations/G06-HANDOFF.md` |
| G07 | `catalog/g07` | `packages/adapters/files/`、`packages/adapters/notify/`、`packages/adapters/extract/`、`apps/worker/src/jobs/`、`apps/worker/src/distribution/` | `packages/adapters/files/G07-HANDOFF.md` |
| G08 | `catalog/g08` | `tests/`、`qa/results/`、`scripts/smoke/` | `tests/README.md`、`qa/results/G08-HANDOFF.md` |

## 2. 冻结公共类型与接口（`@a2aform/contracts`）

所有跨组共享契约统一从 [packages/contracts/src/index.ts](../../packages/contracts/src/index.ts)（含新增 [packages/contracts/src/catalog.ts](../../packages/contracts/src/catalog.ts)）导出：

- **八类资源边界**：`RESOURCE_BOUNDARY_KINDS`（公开资源索引、可复用模板、不可变模板版本、机构正式实例、本地派生副本、正式申请、模拟练习、社区投稿），任何模块不得混用身份、权限或生命周期。
- **字段与规则契约**：`EXTENDED_FIELD_TYPES`（涵盖全部 29+ 种可组合字段）、`DECLARATIVE_RULE_OPS`（26 种声明式规则算子，严禁 `eval`/`new Function`/模板脚本）、`UnifiedValidationIssue` 与 `VALIDATION_SEVERITIES`。
- **模拟演练契约**：`SIMULATION_SCENARIO_IDS`（13 个场景，含 `asset-interest-disclosure`）、`SimulationScenario`、`SimulationSession`、`SimulationResult`（`formalSideEffectsCount: 0`）。
- **版本与生命周期契约**：`TEMPLATE_LIFECYCLE_STATUSES`、`CONTRIBUTION_STATUSES`、`CASE_STATUSES`、`VersionDiffReport`、`LocalForkMetadata`、`TemplateLicense`（`officialIntakeAuthorized` 默认且在公开投稿中恒为 `false`）。
- **身份与授权契约**：`EXTENDED_ROLES`（13 角色）、`CATALOG_PERMISSIONS`（25 项资源级权限）、`A2AIdDescriptor`、`AgentDelegationGrant`、`SENSITIVE_FIELD_CATEGORIES`。
- **公共交换 API v1 与测试替身**：[contracts/openapi.yaml](../../contracts/openapi.yaml) 已冻结 `/api/v1/catalog*`、`/api/v1/contributions*`、`/api/v1/reviews/{id}/decisions` 共 9 个交换操作；`createCatalogFixtureFakeClient()` 提供零外部依赖的确定性契约替身。

## 3. G00-B 路由挂载约定

- **Worker 侧**：
  - G03 在 `apps/worker/src/catalog/` 导出 `SubRouter`（处理 `/api/v1/catalog`、`/api/v1/catalog/{id}` 及投稿/审核持久化路由）。
  - G05 在 `apps/worker/src/staff/` 扩展模板编辑器、投稿出站检查、审核队列与经办接口。
  - G07 在 `apps/worker/src/distribution/` 导出 `SubRouter`（处理 `/api/v1/catalog/manifest`、`/api/v1/catalog/{id}/versions/{version}/download`、`/api/v1/distribution/*` 分发包、分片续传与离线导入接口）。
- **Web 侧**：
  - [apps/web/src/lib/routes.ts](../../apps/web/src/lib/routes.ts) 已预置 `WebRouteMounts`（`HomePage`、`CatalogPage`、`CatalogItemPage`、`SimulatePage`、`WorkspacePage`、`DownloadsPage`、`BuilderPage`、`ContributionsPage`、`ReviewsPage`）。
  - G04 在 `apps/web/src/catalog/index.ts` 导出 `G04CatalogMounts: Partial<WebRouteMounts>`，注意修改 `fixtures/locales/{zh-CN,en,ja,es}.json` 时四个文件的键名集合与 `{placeholder}` 参数必须 100% 一致（由 `tools/verify.py` 强制校验）。
  - G05 在 `apps/web/src/staff/index.ts` 导出 `G05StaffMounts: Partial<WebRouteMounts>`。
- **验收侧**：
  - [qa/acceptance.csv](../../qa/acceptance.csv) 保持 56 条 AF 用例不变；新增独立 [qa/th-acceptance.csv](../../qa/th-acceptance.csv)（12 条 TH 用例）和 [qa/ex-acceptance.csv](../../qa/ex-acceptance.csv)（18 条 EX 用例）。G08 在 `tests/` 和 `qa/results/` 建立独立结果记录，不向 `qa/results/acceptance-results.csv` 塞入非 AF 编号。
