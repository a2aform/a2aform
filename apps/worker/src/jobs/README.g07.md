# G07 附件、提取与通知：接线说明

本目录与 `packages/adapters/{files,extract,notify}` 由 G07 维护。证据类型：`mock`（内存/SQLite 替身、邮件桩）。尚未在本地 Worker、R2、Queues 或 staging 实测。

## 本地检查

```bash
bash apps/worker/src/jobs/run-g07-tests.sh
```

## 模块

| 路径 | 内容 |
|---|---|
| `packages/adapters/files` | 私有对象存储端口与 R2 适配、流式大小限制、魔数类型检查、安全检查接口、上传流水线、受权读取、孤儿清理、AF-055 共享描述 |
| `packages/adapters/extract` | PDF 文本层确定性提取、OCR/模型 HTTP 适配、关闭模型的空实现、候选核对与更正账本、材料一致性判定 |
| `packages/adapters/notify` | 四语邮件模板、邮件供应商接口（桩、关闭、HTTP），明确失败与投递不明分开 |
| `apps/worker/src/jobs` | outbox 消费契约、Cron 投递、队列消费、对账、死信与人工重放、scheduled 组合入口 |

## 其他组需要接入的接口

- **G03（D1）**：实现 `UploadMetadataStore`（`packages/adapters/files/ports.ts`）。`bindIfReady` 必须原子完成：核验同案同字段 READY、替换 `case_files`、`version+1` 且匹配 expectedVersion。实现 `FileAccessFacts`（`access.ts`），经办人查询使用 `reviewer_submissions`。实现 `OutboxStore`（可直接复用 `SqlOutboxStore` + D1 执行器）。
- **G03 需要决定的结构缺口**：候选 `outbox` 没有记录“投递不明/待对账”、抑制原因、死信原因与人工重放操作人的列，也没有 `queued_at`。目前这些写入 G07 的 `DeliveryJournal` 端口。建议新增 outbox 投递日志表，或增加 `delivery_state`、`last_outcome` 列。另外 `uploads` 没有 `sha256` 列；G07 在记录中计算并保存 `sha256Hex`，用于证明原件未被改写（AF-036）。
- **G00（Worker 入口）**：`queue()` 按队列名分派：通知队列调用 `handleNotifyBatch`，死信队列调用 `handleDeadLetterBatch`；`scheduled()` 调用 `runScheduledJobs`。`FILES` 绑定用 `R2ObjectStore` 包装，`NOTIFY_QUEUE` 满足 `QueueProducer`。附件下载路由调用 `readAttachment`，把返回的 `headers` 原样写出。
- **G01（领域）**：预检的附件事实用 `toDomainFileFact` 转换；`checkMaterialConsistency` 是对照 `reference/flow.py` 的参考判定，正式预检以 G01 为准。事实优先级：经办人更正 > 本人更正 > 提取 > 本人声明 > 未知。
- **G02（授权）**：`VerifiedReader` 必须由服务端会话或授权记录构造，不能来自请求体。代理读取还要检查 `grantActive` 与 `allowedFields`。
- **G04/G05（界面）**：上传失败码 `FILE_TOO_LARGE`(413)、`UNSUPPORTED_MEDIA_TYPE`/`MEDIA_TYPE_MISMATCH`(415)、`FILE_EMPTY`/`FILE_REJECTED`(422)、`SCAN_UNAVAILABLE`/`STORAGE_UNAVAILABLE`(503)、`VERSION_CONFLICT`(409)，对应词典键 `file.tooLarge`、`file.unsupported`。提取候选带 `source.page` 与 `source.excerpt`，供“查看原文”。
- **G06（代理）**：代理可见附件用 `describeAttachments(..., "AGENT_RESPONSE", "MCP"|"A2A")`，会剔除 webOnly 材料。
- **S01（运营）**：需要私有 R2 桶（不开放公共访问）、通知队列与死信队列、每 5 分钟 Cron、可选扫描服务与邮件服务密钥。本分支没有创建任何资源。

## 已知边界

- 本地启发式扫描只检查 EICAR 测试串、PDF 脚本/启动动作/嵌入文件、图片尾部附加数据，不是杀毒引擎。没有配置扫描服务时文件保持隔离，不放行。
- PDF 文本层提取只处理未压缩与 FlateDecode 流，不处理自定义字体编码（CID 字体可能取不到文字），取不到时返回 NO_TEXT，转人工或 OCR。
- 图片没有 OCR 时不产生候选，用户可在网页声明材料事实，确定性检查照常执行。
- 邮件供应商不支持按事件号查询时，`lookup` 返回 UNKNOWN，事件持续等待对账，由运营处理。
