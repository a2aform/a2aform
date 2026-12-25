# `@a2aform/domain` — Universal Form Engine, Declarative Rule Engine & Simulation Engine (G01)

纯 TypeScript、零运行时外部依赖的 A2A Form 核心领域层，兼容 Node 24、Cloudflare Workers（`--platform=neutral`）及浏览器端，供 G02（身份授权）、G03（D1 目录与持久化）、G04（模板中心与填写端）、G05（可视化设计器与审核台）、G06（MCP / A2A 协议）、G07（分发包与离线同步）与 G08（独立验收）统一复用。

## 模块结构

| 文件 | 职责 |
|---|---|
| `src/types.ts`、`src/rules.ts`、`src/decide.ts`、`src/flow.ts`、`src/ports.ts`、`src/service.ts`、`src/in-memory-repository.ts`、`src/forms/relocation.ts` | 100% 保留原有 AF 办件领域模型、预检引擎、状态机与安家补贴回归能力，并扩展 `DomainErrorCode` |
| `src/sha256.ts` | 零依赖纯同步 FIPS 180-4 SHA-256 与规范键排序 JSON 摘要（`computeContentDigest`），用于不可变模板版本与分发包校验 |
| `src/catalog-models.ts` | 通用领域模型（与 `@a2aform/contracts` 1:1 对齐）、8 类资源边界严格隔离校验、许可单调继承、分发包完整性/密钥轮换校验（EX-06）、同一链接多通道能力边界校验（EX-15 / TH-005） |
| `src/i18n-messages.ts` | 中/英/日/西四语友好错误原因与修正建议生成器，及正式发布前的关键译文完备性门禁（TH-012） |
| `src/field-engine.ts` | 覆盖全部 31 类字段（29 类通用目录字段 + 兼容 `number`、`attachment`）的类型化校验、空值语义、规范化、定点整数多币种金额运算（JPY=0 / USD=2 / CNY=2 / KWD=3）、防 ReDoS 安全正则 |
| `src/rule-engine.ts` | 26 种声明式规则与条件算子（严禁 `eval`/`new Function`/脚本）、依赖图构建与循环依赖阻断（TH-006）、无效引用与类型一致性检查、抗 DoS 步数/深度限制、拓扑计算字段、隐藏字段完全剥离（TH-007 / EX-07） |
| `src/simulation-scenarios.ts` | 内置全部 13 个完整声明式模拟场景（含 `us-ds160`、`us-1040`、`cn-civil-loan`、`asset-interest-disclosure` 等），共用同一 `FormDefinitionSpec` 与规则引擎，全部具备四语标签与公共事务非官方免责声明 |
| `src/simulation-engine.ts` | 确定性零副作用模拟填报引擎（支持 `self_practice` 与 `dual_agent` 双助手协同），仅追问未解决项、保留已填项、清空不留痕（TH-003）、阻断正式提交/升级与真实凭据渗入（TH-004 / TH-005） |
| `src/versioning-and-lifecycles.ts` | 8 类变更维度版本差异分析器（`diffTemplateVersions`）、不可变模板版本、本地派生与升级预览/放弃/采纳、机构实例版本钉定与管理员确认升级（TH-010）、撤回 Tombstone 与离线陈旧检测（TH-011 / EX-14），以及模板/正式申请/投稿审核/模拟练习四大状态机 |

## 快速运行与验证

```bash
# 运行全部领域单元测试与 TH/EX/AF 验收套件
node --test packages/domain/src/__tests__/*.test.ts

# 运行可执行的端到端领域演示（双助手模拟、13 场景、循环阻断、本地派生与版本差异）
node packages/domain/examples/demo.ts

# 工作区全量检查
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm verify
```

## 快速调用示例

```ts
import {
  SimulationEngine,
  assertValidFormDefinition,
  evaluateForm,
  getSimulationScenario,
} from "@a2aform/domain";

// 1. 静态校验表单定义（阻断循环依赖、非法字段引用、ReDoS 正则与脚本注入）
const scenario = getSimulationScenario("asset-interest-disclosure")!;
assertValidFormDefinition(scenario.definition);

// 2. 确定性求值与四语统一问题反馈（隐藏字段自动剥离，不阻断提交）
const evaluation = evaluateForm(scenario.definition, scenario.correctedPayload, {
  locale: "zh-CN",
});
console.log(evaluation.passed, evaluation.sanitizedOutput);

// 3. 启动双助手零副作用模拟演练
const sim = new SimulationEngine();
const session = sim.startSession({
  scenarioId: "onboarding",
  mode: "dual_agent",
  locale: "zh-CN",
});
sim.updateSyntheticValues(session.sessionId, {
  employeeName: "林夏",
  startDate: "2026-07-01",
  workMode: "remote",
  workEmail: "lin.xia@example.org",
  contactPhone: "+86 138 0013 8000",
  familyMembers: [{ memberName: "林远", relationship: "parent" }],
});
const turn = sim.checkSession(session.sessionId);
console.log(turn.unresolvedFieldPaths, turn.applicantAssistantGuidance);
sim.clearSession(session.sessionId);
```
