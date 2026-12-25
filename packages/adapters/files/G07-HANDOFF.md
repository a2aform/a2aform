# G07 全球模板分发、离线同步、文件隔离与异步通知交接文档

- **任务编号**：G07
- **分支**：`catalog/g07`
- **冻结基线 SHA**：`185327e92c7908452b94952fd769dd78a0e362cf`
- **严格写入边界**：
  1. `packages/adapters/files/`
  2. `packages/adapters/notify/`
  3. `packages/adapters/extract/`（保持既有 100% 导出与 AF 回归不变）
  4. `apps/worker/src/jobs/`
  5. `apps/worker/src/distribution/`
- **证据类型**：`mock` / `local-worker`（全部使用标准 Web Crypto 动态测试密钥、内存/SQLite 替身、本地 Worker 路由与模拟邮件收件箱；未触发任何真实外发邮件或付费云资源）。

---

## 一、标准模板分发协议与 Web Crypto 签名体系

### 1. 标准包目录与清单格式（`apps/worker/src/distribution/package-format.ts`）

- 协议版本：`formatVersion = "a2aform.package.v1"`，`schemaVersion = "1.0.0"`。
- 8 类标准分发包（与 `@a2aform/contracts` `PACKAGE_KINDS` 完全一致）：
  - `public_index`（公开索引包，仅元数据与原站来源，绝不打包未许可原件）
  - `single_template`（单模板包）
  - `jurisdiction_pack`（地区包）
  - `category_pack`（主题分类包）
  - `locale_pack`（语言包）
  - `full_catalog`（全量包）
  - `delta_pack`（增量包，强制校验 `previousVersion` 连续性）
  - `revocation_list`（签名撤回清单）
- 包内 8 项必备结构：`manifest.json`、`templates/`、`schemas/`、`locales/`、`assets/`、`licenses/`、`checksums/`、`revocations/`。
- **强制许可门禁**：仅当 `license.templateReuseAllowed || license.redistributeOriginalAllowed`、`license.reusePolicy !== "index_only"` 且 `license.officialIntakeAuthorized === false` 时才允许打入 `templates/` 与 `assets/`；仅有索引权（`index_only`）的原件在下载 API 强制返回 `403 LICENSE_RESTRICTED`，绝不打包再分发。
- **版本不可变**：已发布的 `(templateId, version)` 内容不可变，企图覆盖不同定义返回 `409 VERSION_CONFLICT`。

### 2. Web Crypto 签名与密钥轮换链（`apps/worker/src/distribution/crypto.ts`）

- 严格采用标准 Web Crypto (`crypto.subtle`) **Ed25519** 或 **ECDSA P-256 + SHA-256**，零自创加密算法。
- 清单按递归排序键名做确定性规范 JSON 序列化（`canonicalJson`），签名覆盖除 `signature` 外的全部清单字段。
- 密钥轮换采用 `KeyRotationCertificate`（由受信根或已验签上级密钥签发），验证器沿信任链回溯至非吊销受信根；拒绝自签名、断链、篡改证书、过期与已吊销密钥（`422 SIGNATURE_INVALID`）。

---

## 二、流式/分片续传下载、14 步离线原子安装与增量同步

### 1. 下载与 HTTP Range / ETag 304（`service.ts`、`router.ts`、`r2.ts`）

- `ObjectStore` 新增可选 `getRange` / `getStream`，`R2ObjectStore` 直接透传 Cloudflare R2 原生 `{ range: { offset, length } }`，避免超大包在 Worker 内存中全量缓冲。
- 匿名公开下载无需云账号；下载同步过程严禁上传本地私有模板、本地派生副本或业务办件数据。
- 支持 `ETag` / `If-None-Match` -> `304 Not Modified`、`Accept-Ranges: bytes`、`Range` -> `206 Partial Content`、`If-Range` 一致性保护及越界 `416 Range Not Satisfiable`。
- 全量/增量同步清单使用稳定目录版本 ETag（`"catalog-v<seq>-<keyId>"`），已同步到最新版本的重复轮询直接命中 `304`。

### 2. 14 步离线包验证与原子切换安装器（`installer.ts`）

按严格顺序执行全部 14 步，任意一步失败立即回滚并清理暂存区，100% 保证活跃模板库完好无损：

1. `READ_MANIFEST`（读取清单）
2. `VERIFY_SOURCE`（校验 HTTPS 来源与发布者）
3. `VERIFY_FORMAT_AND_CLIENT_VERSION`（校验 `a2aform.package.v1`、schema 主版本、`clientVersion >= minimumClientVersion` 及增量 `previousVersion`）
4. `VERIFY_TRUST_ROOT_AND_SIGNATURE`（校验信任根、轮换链与 Web Crypto 签名）
5. `VERIFY_CONTENT_LENGTH`（校验字节长度与最大包上限）
6. `VERIFY_SHA256_DIGEST`（常数时间校验整包 SHA-256 摘要）
7. `VERIFY_STRUCTURE_AND_PATH_SAFETY`（校验 8 项必备结构、逐文件 `checksums/sha256sums.json`、严拒 `..`/绝对路径/可执行文件/脚本/私有键）
8. `VERIFY_FILE_TYPES_AND_LIMITS`（校验允许扩展名/MIME 与单文件/总条目上限）
9. `VERIFY_LICENSES`（校验每个模板的许可与 `officialIntakeAuthorized === false`）
10. `VERIFY_REVOCATION_AND_EXPIRY`（校验过期时间与撤回清单，拒绝安装已撤回版本）
11. `GENERATE_PREVIEW_SUMMARY`（生成预览差异摘要，`dryRun: true` 在此返回）
12. `WRITE_STAGING`（写入隔离暂存区）
13. `ATOMIC_SWAP`（原子切换活跃目录指针，同时保护本地派生、锁定实例、历史办件，并处理冻结告警）
14. `RETURN_RESULT`（返回结构化安装结果与分步审计）

### 3. 增量同步、本地派生保护与撤回传播（`local-store.ts`、`sync-client.ts`）

- 维护本地版本、远程目录版本、游标（`cur_v<N>`）、最后同步时间与陈旧状态（`isStale()`）。
- 游标过期服务端返回 `410 CURSOR_EXPIRED`，客户端自动回退拉取 `full_catalog` 全量快照恢复安装。
- 严格区分五类本地状态：上游公共模板、已安装不可变原版、**用户本地派生副本（`localForks`，同步绝不自动覆盖，支持 `previewForkUpgradeDiff` 升级预览）**、已发布机构实例（锁定版本）、历史申请（锁定定义快照，更新或撤回后旧回执仍完整可复现）。
- 离线模式（`deploymentMode: "offline"`）硬阻断所有出站同步请求，本地浏览、模拟演练、克隆编辑、发布与提交零出站请求。
- 撤回传播生成 `RevocationTombstone`、清缓存并删除已撤回单模板包对象、立刻 `410 RESOURCE_REVOKED` 阻断新下载与新复制、冻结受风险影响的机构新开办并向管理员发出告警，同时保留历史回执与已有分叉；离线端记录最后同步时间并在超过阈值后明确提示 `stale: true`。

---

## 三、六类文件存储边界、投稿私有隔离与受控 HTTPS 来源检查

### 1. 六类存储边界（`packages/adapters/files/storage-zones.ts`）

| 分类 | 物理前缀 | 访问控制与边界 |
|---|---|---|
| 1. 公开允许分发的模板附件 | `public/templates/...`、`public/packages/...` | 匿名可读；仅发布系统/运维在通过许可与审核门禁后写入 |
| 2. 未审核投稿隔离文件 | `quarantine/contributions/...` | 严格私有；仅平台审核人/扫描器/发布系统可读，禁止匿名读取 |
| 3. 企业正式申请材料 | `tenants/...` / `t/...` | 严格租户 + 案件 + 字段（含重复组条目 `items[1].receiptFile`）绑定；模板作者与平台审核人无权读取 |
| 4. 模拟练习资源 | `ephemeral/simulations/...` | 仅存于 `SimulationEphemeralStore` 临时内存，**零正式落盘**（TH-004） |
| 5. 临时/暂存文件 | `temp/staging/...` | 仅系统内部读写，受 TTL 清理 |
| 6. 运营备份 | `ops/backups/...` | 仅运维管理员可访问 |

### 2. 投稿文件私有隔离区（`packages/adapters/files/contribution-quarantine.ts`）

- 支持有许可的空白 **PDF**、**Word (`.docx`)** 与 **声明式 JSON**。
- 严格依次执行：许可校验（403）→ 流式限长（413）→ 魔数 MIME 嗅探（拒 MZ/ELF/Mach-O/Shebang/伪装类型，415）→ 写入私有隔离区（未配 R2 且禁内存降级时显式返回 **503 `FILE_STORAGE_UNAVAILABLE`**）→ 结构安全检查（拒 PDF JS/Launch/EmbeddedFile/XFA、DOCX `vbaProject.bin`/宏/ActiveX/zip-slip 目录穿越、JSON 脚本与私有键）→ PII 启发式检测（拦截身份证号、SSN、Luhn 支付卡、实填电话/非占位邮箱/护照号/银行卡）→ 安全扫描器（**不可用或超时显式阻塞待审 `BLOCKED_PENDING_REVIEW` 503，绝不降级自动公开**）。
- 仅当 `CLEAN_PENDING_REVIEW` 且独立审核人（`reviewerId !== contributorId`）按匹配 `revision` 批准后，才由 `promoteQuarantinedContribution` 复制到公开模板分区。

### 3. 正式业务附件重复组条目绑定（`upload.ts`、`access.ts`、`sharing.ts`）

- `parseAttachmentFieldKey` 同时支持顶层键（`signedProof`）与重复字段组具体条目键（`items[1].receiptFile`），校验失败保留其他正确附件不受影响；`describeAttachments` 与代理读取授权完整保留 `webOnly` 隔离。

### 4. 受控 HTTPS 来源检查器（`packages/adapters/files/source-url-checker.ts`）

- 仅允许 `https:` 且禁止内嵌凭据、非标准端口。
- 全面 SSRF 防护（含原始 Hostname、DNS 解析钩子 `resolveHostIps` 以及每一跳重定向目标）：拒绝 `localhost`、`*.localhost`、`*.local`、`*.internal`、`127.0.0.0/8`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16`、八进制/十六进制/整型 IP、`::1`、`fc00::/7`（含 `fd00:ec2::254`）、`fe80::/10`、`::ffff:0:0/96` IPv4 映射地址与云元数据地址。
- 重定向次数 `<= 3`、超时中断、流式响应上限。
- 遇到 `401/403/407/429`、登录页跳转、`cf-mitigated: challenge` 或 CAPTCHA 页面时统一标记 `PENDING_MANUAL_VERIFICATION`，绝不尝试绕过或抓取；`404/410` 标记 `EXPIRED_OR_NOT_FOUND`。

---

## 四、Cloudflare Queues 11 类幂等作业与四语无敏感通知

### 1. 11 类异步作业与死信队列（`apps/worker/src/jobs/job-queue.ts`）

- 完整覆盖全部 11 类作业：`PACKAGE_BUILD`、`CATALOG_IMPORT`、`INCREMENTAL_SYNC`、`FILE_INSPECT`、`CONTRIBUTION_SCREEN`、`NOTIFICATION_SEND`、`REVIEW_NOTIFY`、`CATALOG_UPDATE`、`REVOCATION_PROPAGATE`、`CACHE_INVALIDATE`、`TEMP_FILE_CLEANUP`。
- 统一信封含 `jobId`、`eventId`、`type`、`version`、`tenantId`、`createdAt`、`attemptCount`、`idempotencyKey`、`maxRetries`、`payload`。
- 按 `(tenantId, type, idempotencyKey)` 与 `jobId` 强去重，重复投递直接 `ALREADY_COMPLETED` 零副作用；失败按指数退避重试并记录 `failures[]`，耗尽后进入 `DEAD` 与 DLQ 记录，支持带操作人审计的人工重放（`replayDeadAsyncJob`）。

### 2. 四语无敏感正文通知与站内通知中心（`packages/adapters/notify/`）

- 模板覆盖全部 10 类新旧通知场景（共 12 个模板键，含既有 `CORRECTION_REMINDER`、`REVIEW_ASSIGNED`）：
  `CASE_SUBMITTED`、`NEEDS_INFO`、`CASE_ACCEPTED`、`CONTRIBUTION_RECEIVED`、`CONTRIBUTION_CHANGES_REQUESTED`、`CONTRIBUTION_APPROVED`、`CONTRIBUTION_REJECTED`、`TEMPLATE_PUBLISHED`、`TEMPLATE_UPDATED`、`TEMPLATE_REVOKED`。
- `zh-CN` / `en` / `ja` / `es` 四语完备，`assertNoSensitiveNotificationContent` 强制阻断证件号、SSN、查询令牌及未替换占位符，仅携带安全 HTTPS 业务入口。
- `MemoryInAppNotificationStore` 按 `(tenantId, eventId)` 幂等落库，邮件服务未配置（`DisabledMailProvider`）或发送失败时，站内通知独立可查且状态准确追踪。

---

## 五、G00-B 接线说明

### 1. 挂载分发子路由（`apps/worker/src/distribution/index.ts`）

```ts
import { createDistributionRouter } from "./distribution/index.ts";

// 在 WorkerDeps 中挂载：
const deps: WorkerDeps = {
  // ...既有 identityRoutes, casesRoutes, staffRoutes, agentRoutes
  distributionRoutes: createDistributionRouter({
    // 生产托管环境省略 service 时，自动检测 env.FILES -> R2ObjectStore；
    // 无 FILES 且非 local/test 环境时自动回落 UnavailableObjectStore 返回 503 FILE_STORAGE_UNAVAILABLE。
    service,
    localStore,
    trustRoot,
    syncClient,
  }),
  jobs,
};
```

> `apps/worker/src/router.ts` 已预留 `deps.distributionRoutes` 路由入口：命中 `/api/v1/distribution/*`、`/api/v1/catalog/manifest`、`/api/v1/catalog/{id}/versions/{version}/download` 时直接由 G07 处理，其余 `/api/v1/catalog*` 请求返回 `null` 顺延交给 G03/G05。

### 2. 挂载统一异步作业与队列端口（`apps/worker/src/jobs/index.ts`）

- 使用 `createG07JobsPort({ asyncJobs, onLegacyNotifyBatch, onScheduledSweep })` 实现 `@a2aform/contracts` 的 `JobsPort`，自动按消息体区分 11 类 `AsyncJobEnvelope` 与既有 outbox 通知消息，并按队列名（含 `dlq`/`dead`）分派死信队列。

---

## 六、三环境 15 步闭环、10 项故障测试与未实测云服务边界

### 自动化测试清单

- `apps/worker/src/distribution/three-env-e2e.test.ts`：
  - **SaaS + Self-hosted A + Self-hosted B 15 步全流程闭环**（PASS）
  - **10 类故障注入**：断网 Range 续传、损坏包回滚、无效签名拒绝、不兼容客户端/前序版本拒绝、重复同步 304 幂等、过期游标 410 全量恢复、扫描器不可用 503 阻塞、R2 不可用 503 拒绝、队列重复消费与 DLQ 人工重放、模拟邮件失败/未配置降级站内可查（10/10 PASS）
- `apps/worker/src/distribution/distribution-protocol.test.ts`：Ed25519 + ECDSA P-256 签名与多跳密钥轮换、8 种包与 8 目录结构、许可门禁、不可变版本、14 步路径穿越/脚本/超限/过期/暂存故障回滚、Worker 路由集成与无 R2 503（PASS）
- `packages/adapters/files/quarantine-and-zones.test.ts`：六类存储边界、模拟零正式写入（TH-004）、重复组条目附件绑定、R2/Memory Range 与流式读取、投稿私有隔离区（PDF/DOCX/JSON/PII/宏/扫描故障/R2 503）及受控 HTTPS 来源检查器（PASS）
- `packages/adapters/notify/notify.test.ts` & `apps/worker/src/jobs/async-jobs.test.ts`：12 类四语无敏感模板、站内通知幂等与降级、11 类异步队列作业与 DLQ（PASS）
- 既有全部回归：`files.test.ts`、`sharing.test.ts`、`extract.test.ts`、`jobs.test.ts`（100% PASS）

### 真实云服务未实测项（待 G08-C 获准环境复验）

- 真实 Cloudflare R2 托管桶的高并发 Range 流式吞吐与跨区域延迟（本次使用结构兼容的 `R2ObjectStore` 适配与模拟 R2 绑定验证）
- 真实 Cloudflare Queues / DLQ 生产投递与 Cron Trigger 定时调度（本次使用 `MessageBatchLike` 合同与内存/SQLite 替身验证）
- 真实外部防病毒扫描网关（如 ClamAV HTTP 网关）与真实获准外部邮件服务商（本次严禁外发，全程使用 `LocalHeuristicScanner`、`UnavailableScanner`、`MockMailInbox`、`DisabledMailProvider`）
- 远端 GitHub `origin/catalog/g07` 推送（按 `SKILL.md` 规范，待负责人登录 `myrust-go` 凭据后执行推送）
