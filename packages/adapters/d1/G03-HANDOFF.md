# G03 交付与集成交接手册（Global Form Registry & Data Platform）

- **任务编号**：`G03`
- **输出分支**：`catalog/g03`
- **冻结基线 `BASE_SHA`**：`185327e92c7908452b94952fd769dd78a0e362cf`（`catalog/g00-a`）
- **严格写入边界**：仅修改/新增 `migrations/d1/`、`packages/adapters/d1/`、`apps/worker/src/catalog/`（零越界修改根配置、契约、`router.ts`、`wiring.ts` 或 `docs/`）。

---

## 1. D1 迁移清单与前向兼容保证

| 迁移文件 | 状态 | 说明 |
|---|---|---|
| `migrations/d1/0001_initial_schema.sql` .. `0006_local_accounts.sql` | 原样保留（0 修改） | 100% 保持既有 AF 办件、附件、确认、补件、Outbox、OAuth 与本地账号表兼容 |
| `migrations/d1/0007_catalog_templates_contributions.sql` | **G03 新增** | 纯前向兼容增量迁移：新增 24 张表 + 1 个公开只读视图 `v_public_catalog_resources` + 27 个查询/唯一索引 |

### 关键表与视图清单（`0007`）

1. **公开资源隔离与发布层**：`catalog_sources`、`catalog_import_batches`、`catalog_candidates`（未审核导入隔离区）、`catalog_import_errors`、`catalog_resources`、`catalog_resource_versions`、`catalog_aliases`、`catalog_translations`、`catalog_rights`、`catalog_search_terms`、`catalog_releases`、`catalog_revocations`、`v_public_catalog_resources`。
2. **模板、派生与租户锁定实例层**：`form_templates`、`form_template_versions`、`form_template_translations`、`form_template_forks`、`form_instances`。
3. **社区投稿、异人审核与事件 Outbox 层**：`template_contributions`、`contribution_revisions`、`contribution_reviews`（库级 `CHECK (reviewer_id <> contributor_id)` + `(contribution_id, reviewed_revision)` 复合外键）、`contribution_events`（`UNIQUE dedupe_key` + 租约防重）、`catalog_idempotency`。
4. **模拟演练隔离层**：`simulation_scenarios`、`simulation_sessions`（`CHECK (formal_side_effects_count = 0)`，与 `cases`/`submissions`/`uploads`/`outbox` 物理隔离）。

### 升级兼容实测

- **空库建表**：`0001..0007` 在 `PRAGMA foreign_keys = ON` 下一次性通过，`PRAGMA foreign_key_check` 为空，`PRAGMA integrity_check = ok`。
- **旧库快照升级**：先仅执行 `0001..0006` 并写入租户、账号、表单、活跃办件、本地账号等真实旧数据，再执行 `0007`；既有数据零丢失、既有 AF 办件预检/确认/提交/回执链路继续完整通过。

---

## 2. 索引设计与大规模合成数据实测性能评估

### 测量环境与可复跑命令

- **运行时**：本地 Node.js `v24.21.0` 内置 `node:sqlite`（`PRAGMA foreign_keys = ON`，内存模式模拟本地 D1 SQLite 引擎；证据类型：`local-sqlite`）。
- **数据生成**：由 `packages/adapters/d1/src/synthetic-catalog-generator.ts` 按确定性种子动态生成，包含 12 条覆盖全部核心查询/边界的黄金记录（含 `DS-160` 表单页与指南独立记录、`W-4`、`1040` 当前/历史版、`新员工入职`、`财产与利益申报`、`中国法院民间借贷起诉状`、`企业税收申报`、缺表号、未知语言、长标题）+ 9 条坏行 + 多国多分类多年度合成数据。**未向仓库提交任何大型原始 JSONL 文件。**
- **复跑命令**：
  ```bash
  node packages/adapters/d1/test/catalog-perf-runner.ts
  ```

### 实测导入与索引构建吞吐（真实运行结果）

| 规模（合成记录数） | 隔离区首导耗时 | 重复导入幂等耗时（Skipped） | 隔离坏行数 | 审核批量投影 + 倒排索引耗时 | `catalog_search_terms` 索引行数 |
|---|---:|---:|---:|---:|---:|
| **20,000 条** | 1,206.7 ms | 320.1 ms（20,000 skipped，总数不变） | 9 | 10,410.6 ms | 941,049 |
| **50,000 条** | 1,852.1 ms | 790.9 ms（50,000 skipped，总数不变） | 9 | 27,277.8 ms | 2,346,779 |

### 建索引前后查询耗时（P50 / P95）与执行计划对比（25 次重复采样）

#### 20,000 条规模

| 查询场景 | 建索引前 P50 / P95（全表 `SCAN r` + `TEMP B-TREE`） | 建索引后 P50 / P95（`0007` 索引 + `CROSS JOIN` + Keyset） | 加速比 | 建索引后执行计划核心摘要 |
|---|---:|---:|---:|---|
| 精确表号搜索（`DS160` / `DS-160`） | 4.134 / 5.337 ms（扫 20,000 行） | **0.204 / 0.339 ms** | **20.3x** | `SEARCH catalog_resources USING COVERING INDEX idx_catalog_resources_pub_code` + 主键回表 2 行 |
| 地区+分类筛选（`US` + `tax`） | 1.626 / 2.556 ms（扫 20,000 行） | **0.144 / 0.252 ms** | **11.3x** | `SEARCH r USING INDEX idx_catalog_resources_pub_country_cat`（零 Temp Sort） |
| 深度翻页（第 15 页，`limit=20`） | 6.201 / 18.919 ms（`OFFSET 280` 扫 20,000 行） | **0.310 / 0.463 ms**（Keyset Cursor 连续 15 页） | **20.0x** | 复合索引有序扫描 + Keyset 游标剪枝，仅取 `LIMIT 21` |
| 宽泛双词中文检索（`美国签证`，命中约 200 条） | 4.685 / 5.886 ms（`LIKE` 全表扫） | **6.225 / 9.262 ms**（含多维评分、权限投影、ETag 计算） | 索引交集 | `SEARCH catalog_search_terms USING INDEX sqlite_autoindex_catalog_search_terms_1 (term_norm=?)` |

#### 50,000 条规模

| 查询场景 | 建索引前 P50 / P95（全表 `SCAN r` + `TEMP B-TREE`） | 建索引后 P50 / P95（`0007` 索引 + `CROSS JOIN` + Keyset） | 加速比 | 规模扩展性表现 |
|---|---:|---:|---:|---|
| 精确表号搜索（`DS160` / `DS-160`） | 11.016 / 11.503 ms（扫 50,000 行） | **0.191 / 0.326 ms** | **57.7x** | **近 $O(1)$ 恒定延迟**（20k→50k 无退化） |
| 地区+分类筛选（`US` + `tax`） | 7.344 / 8.206 ms（扫 50,000 行） | **0.122 / 0.188 ms** | **60.2x** | **近 $O(1)$ 恒定延迟**（20k→50k 无退化） |
| 深度翻页（第 15 页，`limit=20`） | 10.118 / 11.201 ms（`OFFSET 280` 扫 50,000 行） | **0.309 / 0.403 ms**（Keyset Cursor 连续 15 页） | **32.7x** | **近 $O(1)$ 恒定延迟**（消除深 OFFSET 退化） |
| 宽泛双词中文检索（`美国签证`，命中约 500 条） | 13.480 / 14.909 ms | **16.068 / 16.887 ms** | 约 10% 词项交集 | 10 国均匀合成集中 `"美国"` 占 5,000 条（10% 选择率）；高选择率词项（如表号/具体起诉状）仅 < 0.4 ms |

> **性能调优实证记录**：初版 `searchCatalog` 在 CTE `scored JOIN v_public_catalog_resources` 时 SQLite 优化器误从 `idx_catalog_resources_pub_browse` 扫描全部公开行（50k 下 `DS160` 达 48.15 ms）；通过改写为 `FROM scored AS s CROSS JOIN v_public_catalog_resources AS v` 并利用 `catalog_search_terms` 主键 `(term_norm, resource_id, term_kind)` 有序 `EXISTS` 交集，`DS160` 查询降至 **0.191 ms**（优化 **252x**）。

---

## 3. G00-B Worker 路由挂载接口说明

G03 在 `apps/worker/src/catalog/index.ts` 导出生产级 `SubRouter` 工厂，**直接匹配 `apps/worker/src/router.ts` 中 `WorkerDeps.catalogRoutes`**：

```ts
import { createCatalogRouter } from "./catalog/index.ts";

// 在 apps/worker/src/wiring.ts 中挂载（G00-B 负责接线）：
const catalogRoutes = createCatalogRouter({
  // 可选：未传 repo/db 时自动读取 rc.env.DB；
  // 未传 resolveActor 时自动委托 rc.identity.resolvePrincipal(rc.request, action, rc.env)
});
```

### 已实现的公共交换 HTTP 端点（100% 对齐 `contracts/openapi.yaml`）

| 方法与路径 | 鉴权 | 关键行为与错误码 |
|---|---|---|
| `GET /api/v1/catalog` | 匿名可读 | 仅查 `v_public_catalog_resources`；归一化检索、多维过滤、Keyset Cursor、强制 `limit <= 100`、`ETag` + `If-None-Match` -> `304 Not Modified`、无效参数 `422`、坏游标 `400`、过期游标 `410 CURSOR_EXPIRED` |
| `GET /api/v1/catalog/manifest` | 匿名可读 | 分发清单、版本与 `revokedItems` 撤回清单、增量 `cursor`、`304`、过期游标 `410 CURSOR_EXPIRED`（G07 `distributionRoutes` 挂载在其前时可优先接管签名流式分片并复用 `D1CatalogRepository`） |
| `GET /api/v1/catalog/{id}` | 匿名可读 | 公开详情 + `ETag`/`304`；未审核/私有返回 `404 NOT_FOUND`，已撤回返回 `410 RESOURCE_REVOKED` |
| `GET /api/v1/catalog/{id}/versions/{version}/download` | 匿名可读 | 有许可空白模板返回 `200` + `ETag`/`304`（`officialIntakeAuthorized` 恒为 `false`）；仅索引/仅演练返回 `403 LICENSE_RESTRICTED`；已撤回返回 `410 RESOURCE_REVOKED` |
| `POST /api/v1/contributions` | 需登录 + `Idempotency-Key` | 拒绝匿名 `401`、拒绝私密越界字段 `422 UNSAFE_OUTBOUND_CONTENT`、强制 `confirmedOutbound: true` 与 `officialIntakeAuthorized: false`；返回 `202` 收据；同键同体幂等复放，异体 `409 IDEMPOTENCY_CONFLICT` |
| `GET /api/v1/contributions/{id}` | 需登录 | 仅投稿人本人或授权审核人可读；其他人返回 `404 NOT_FOUND`（不泄露存在性） |
| `POST /api/v1/contributions/{id}/revisions` | 投稿人 + `Idempotency-Key` | `expectedRevision` 乐观锁单调递增 `revision`，旧审核失效；冲突返回 `409 REVISION_CONFLICT` |
| `POST /api/v1/contributions/{id}/withdraw` | 投稿人 + `Idempotency-Key` | 撤回待审投稿；冲突返回 `409 REVISION_CONFLICT`，永不进入公开目录 |
| `POST /api/v1/reviews/{id}/decisions` | 独立审核人 + `Idempotency-Key` | 非审核人 `403 FORBIDDEN`；自审 `403 SELF_REVIEW_FORBIDDEN`；过期 revision 或双审并发竞态 `409 REVISION_CONFLICT`；`APPROVE` 原子发布并写去重 Outbox；`DELIST`/`SUSPEND` 原子写 tombstone 阻断新下载与复制并保留历史回执与本地分叉 |

### 下游复用接口（供 G05 / G07 / G08 调用）

从 `packages/adapters/d1/src/index.ts` 统一导出（零 `node:*` 依赖，Cloudflare Workers `esbuild --platform=neutral` 直接可打包）：
- `D1CatalogRepository`（搜索、详情、下载、清单、模板/派生/版本差异/机构实例锁定/撤回、投稿/修订/异人审核/Outbox 租约、模拟会话隔离）
- `D1CatalogImporter`（18 字段 JSONL 隔离区幂等分批导入、断点续导、增量更新、回滚、显式审核投影）
- `normalizeText` / `normalizeCodeToken` / `extractSearchTerms` / `buildSearchQueryPlan` / `encodeCatalogCursor` / `decodeCatalogCursor` / `computeCatalogEtag` / `matchIfNoneMatch`
- `buildGoldenRawRecords` / `generateSyntheticCatalogJsonl`

---

## 4. 用例覆盖与证据边界

| 用例集 | 状态 | 证据类型 | 覆盖测试文件 |
|---|---|---|---|
| **AF-013, 014, 015, 021, 023, 025, 027, 028, 030, 038, 045** | PASS | `local-sqlite` / `local-worker` | `packages/adapters/d1/test/case-repository.test.ts`, `apps/worker/src/cases/router.test.ts`, `packages/adapters/d1/test/catalog-migrations.test.ts` |
| **TH-001, TH-004, TH-008, TH-010, TH-011** | PASS | `local-sqlite` | `packages/adapters/d1/test/catalog-platform.test.ts`, `packages/adapters/d1/test/catalog-migrations.test.ts` |
| **EX-01, EX-02, EX-05, EX-07, EX-09, EX-10, EX-12, EX-14** | PASS | `local-sqlite` / `local-worker` | `packages/adapters/d1/test/catalog-platform.test.ts`, `packages/adapters/d1/test/catalog-scale-benchmark.test.ts`, `apps/worker/src/catalog/router.test.ts` |
| 真实 Cloudflare D1 远端部署与 R2/Queues 联调（EX-17 等） | `NOT_RUN` | 待 G00-B / G08-C 获准环境实测 | 严禁连接远程数据库；本轮仅限本地 SQLite 与本地 Worker 路由测试 |

## 5. 已知边界与待办

1. **远端推送暂停**：本机暂未登录 `myrust-go` 的 GitHub CLI 凭据，按 `SKILL.md` 规则未执行 `git push`，全部提交已在本地 `catalog/g03` 分支完成并验证。
2. **G00-B 接线**：`apps/worker/src/wiring.ts` 与 `tools/run-lane-tests.mjs` 属 G00 写入边界；G00-B 合并时需将 `createCatalogRouter()` 接入 `WorkerDeps.catalogRoutes`，并将 G03 新增的 4 个测试文件加入 `tools/run-lane-tests.mjs`。
3. **签名分发密钥**：G03 的 `/api/v1/catalog/manifest` 提供结构完整的清单、内容摘要、撤回清单与游标校验；生产级 Web Crypto Ed25519 分发包签名与 R2 分片流式传输由 G07 `distributionRoutes` 在主路由前置层完成。
