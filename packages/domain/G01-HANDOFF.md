# G01 跨组交接文档（Form Engine & Simulation Engine）

- **所属通道**：G01（`catalog/g01`）
- **冻结基线**：`185327e92c7908452b94952fd769dd78a0e362cf`（`catalog/g00-a`）
- **写入范围**：仅 `packages/domain/`（100% 严格遵守 `plan/lanes.json`）

## 1. 下游各组可直接调用的核心导出函数与类型

所有能力统一从 `packages/domain/src/index.ts`（`@a2aform/domain`）导出，并与 `@a2aform/contracts` 中的 `catalog.ts` 类型保持编译期结构 1:1 兼容（已在 `versioning-lifecycles.test.ts` 中通过静态类型赋值校验）。

### 供 G02（身份、授权与租户隔离）与 G06（MCP / A2A / 同链接办理）
- `evaluateSameLinkBoundary(target, request)`：按 `web` / `mcp` / `a2a` 通道统一判定同一 HTTPS 链接上的允许动作；强制索引与模拟不可正式提交（TH-005 / EX-15）、AI 不可签核/确认/代发投稿/升级模拟、撤销 `AgentDelegationGrant` 立即生效。
- `validateResourceBoundaryIsolation(resource)` / `assertResourceBoundaryIsolation(resource)` / `assertResourceBoundary(resource, expectedKind)`：8 类资源边界硬校验。
- `deriveCapabilitiesFromLicense(boundaryKind, license, options)` / `inheritLicenseForFork(parent, requested)` / `canAuthorAccessInstanceSubmissions(template, instance)`：权限与许可单调继承、作者零收件特权。
- `SimulationEngine`（`startSession`、`explainRequirements`、`applySyntheticMaterial`、`updateSyntheticValues`、`checkSession`、`clearSession`、`attemptFormalSubmission`、`attemptUpgradeToFormalApplication`、`getSideEffectAudit`）：供 Web/MCP/A2A 共享的确定性双助手模拟演练服务，保证 `formalSideEffectsCount === 0`。

### 供 G03（目录服务、D1 与幂等持久化）与 G07（分发包、离线同步与撤回）
- `createImmutableTemplateVersion(input)` / `computeTemplateDigest(definition)` / `verifyTemplateVersionIntegrity(version)` / `assertTemplateVersionIntegrity(version)`：不可变模板版本 SHA-256 摘要生成与防静默篡改校验。
- `verifyDistributionPackage(manifest, options)`：分发包签名、密钥轮换受信链、摘要、前序 `previousVersion`、主版本与 `minimumClientVersion` 兼容性、大小与条数上限、禁含凭据/脚本检查（EX-06）。
- `revokeTemplateVersion(version, reason, nowIso, options)` / `checkOfflineCatalogStaleness(lastSyncedAt, nowIso, maxFreshHours)` / `assertSourceUsable(source, nowIso)`：撤回 Tombstone、离线陈旧提示与来源过期阻断（TH-011 / EX-14）。
- `createContributionRecord`、`reviseContributionRecord`、`withdrawContributionRecord`、`applyContributionReviewDecision`、`isContributionPubliclyVisible`：社区投稿 10 态机、异人审核、旧 revision 冲突拒绝、未发布零可见与扫描门禁（EX-10 / EX-11）。
- 保留全部既有 AF 导出：`decide`、`evaluatePrecheck`、`CaseFlow`、`DomainCaseService`、`RELOCATION_FORM_V3`、`InMemoryCaseRepository` 等。

### 供 G04（模板中心与四语填写端）与 G05（可视化表单设计器、投稿与企业工作台）
- `evaluateForm(definition, rawValues, options)` / `stripHiddenFields(definition, rawValues)`：全 31 类字段 + 26 算子统一验证、隐藏字段完全剥离、保留已填有效数据、返回全部四语 `UnifiedValidationIssue`。
- `analyzeFormDefinition(definition, locale)` / `assertValidFormDefinition(definition)`：设计器实时依赖图分析、循环条件阻断并标出闭环字段路径（TH-006）、无效引用/类型冲突/ReDoS 正则与脚本注入检查。
- `checkTranslationCompleteness(definition, targetLocales)` / `resolveLocalizedText(text, locale, fallback)` / `localizeValidationIssues(issues, locale)`：四语翻译完备性门禁（TH-012）与回退语言标识。
- `diffTemplateVersions(fromVersion, toVersion)` / `diffFormDefinitions(...)`：8 类变更维度差异分析与 `breaking: true/false` 判定。
- `cloneTemplateToLocalFork`、`updateLocalForkDefinition`、`previewLocalForkUpgrade`、`applyLocalForkUpgradeDecision`、`instantiateOfficialInstance`、`upgradeOfficialInstanceVersion`：本地分叉隔离、升级预览/放弃/采纳、机构实例版本钉定与管理员确认升级（TH-007 / TH-010 / EX-07）。
- `buildContributionOutboundPreview(rawPayload, targetOrigin)`：投稿出站白名单脱敏预览（EX-08），自动剔除租户/凭据/答案/默认值并强制 `officialIntakeAuthorized: false`。
- `applyFormalDraftPatch` / `confirmAndBuildFormalSubmission`：正式申请补件范围限制、隐藏字段不出站、人类可信网页确认门禁。
- `BUILTIN_SIMULATION_SCENARIOS` / `listSimulationScenarios()` / `getSimulationScenario(id)`：全部 13 个完整声明式模拟场景。

## 2. 给 G00-B 的公共契约与测试挂载建议（未越界修改 `packages/contracts/` 或 `tools/`）

G01 在零修改 `packages/contracts/` 和 `tools/` 的前提下完成了全部功能与契约兼容。建议 G00-B 在集成分支做以下小幅增量：

1. **在 `tools/run-lane-tests.mjs` 的 `"G01 domain"` 列表补充注册新增 5 个测试文件**（目前 `node --test packages/domain/src/__tests__/*.test.ts` 与 `pnpm --filter @a2aform/domain test` 均已自动执行全部 11 个测试文件、79 条用例）：
   - `packages/domain/src/__tests__/field-engine.test.ts`
   - `packages/domain/src/__tests__/rule-engine.test.ts`
   - `packages/domain/src/__tests__/simulation-engine.test.ts`
   - `packages/domain/src/__tests__/versioning-lifecycles.test.ts`
   - `packages/domain/src/__tests__/th-ex-acceptance.test.ts`
2. **可选公共契约字段增补（非阻塞，现有契约已 100% 兼容）**：
   - `FormFieldSpec` 可选增补字段级声明属性：`min?`、`max?`、`minLength?`、`maxLength?`、`pattern?`、`acceptedMediaTypes?`、`maxBytes?`、`stepIndex?`、`nameOrder?`、`dynamicBranches?`（当前 G01 已以纯可选属性向下兼容扩展，任何冻结 `FormFieldSpec` 可直接传入）。
   - `FormSource` 可选增补 `expiresAt?: string` 以支持 TH-011 来源过期判断。
   - `FormInstanceSpec` 可选增补 `frozenForNewIntake?: boolean` 以支持 EX-14 风险撤回冻结新开办。
   - `StandardErrorCode` / `ERROR_STATUS_MAP` 可选增补：`BOUNDARY_VIOLATION (403)`、`SOURCE_EXPIRED (410)`、`CYCLIC_RULE_DEPENDENCY (422)`、`INVALID_RULE_DEFINITION (422)`、`RULE_EVALUATION_LIMIT_EXCEEDED (422)`、`MISSING_TRANSLATIONS (422)`。
3. **跨包依赖声明**：如需其他包通过 `@a2aform/domain` 包名直接引入（而非相对路径 `../../../packages/domain/src/index.ts`），可由 G00-B 在对应 `package.json` 添加 `"@a2aform/domain": "workspace:*"` 并更新 `pnpm-lock.yaml`。

## 3. 验收覆盖映射

- **AF 回归（全部 44 条原单测 100% PASS）**：AF-014、AF-015、AF-017、AF-018、AF-019、AF-020、AF-023、AF-025、AF-026、AF-027、AF-028、AF-029、AF-030、AF-033、AF-038、AF-040。
- **TH 领域正反例（100% PASS）**：TH-002（13 场景全通）、TH-003（双助手仅追问未解决项与清空零残留）、TH-004（零正式副作用）、TH-005（4 项公共事务免责与拒正式提交）、TH-006（多类型循环条件检测阻断发布）、TH-007（复制入职改为现场领用隐藏地址不出站）、TH-008（未发布/私有可见性隔离）、TH-010（实例版本钉定与管理员确认升级仅影响新单）、TH-011（撤稿停新复制保历史回执+过期来源不可用）、TH-012（四语关键译文缺译门禁）。
- **EX 领域正反例（100% PASS）**：EX-06（签名/密钥轮换链/摘要/前序/兼容版本/超限/禁含物校验）、EX-07（分叉定制隐藏字段与升级预览/放弃/采纳保分叉）、EX-08（投稿出站白名单脱敏预览）、EX-10（待审不可见/禁自审/退修原号新 revision/拒旧决定/拒撤不上架）、EX-14（撤回 Tombstone 停新克隆保旧回执分叉与离线陈旧检测）、EX-15（Web/MCP/A2A 同链接能力边界、AI 禁签核投稿升级、撤销授权即时生效）。
