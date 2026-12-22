# 通用网页降级与合规回填指南

当个人 AI 助手不支持 MCP / A2A、工作区禁用自定义连接器、或机构关闭 `capabilities.mcp` / `capabilities.a2a` 时，A2A Form 保证普通 HTTPS 网页可独立完成全部 23 步办理流程。

## 1. 降级原则

1. **同一入口**：始终回到原始 HTTPS 表单链接（`https://{verified-tenant-host}/f/{slug}`），不向第三方外站发送任何字段、文件或凭证。
2. **不丢草稿**：助手中断、关闭聊天或更换设备后，申请人用本人账号在网页登录即可恢复同一 `caseId`。
3. **只回填允许项**：仅当 manifest 字段满足以下全部条件时，才允许出现在通用回填摘要中：
   - `pasteAllowed === true`
   - `webOnly === false`
   - `type !== "attachment"`
4. **严禁放入回填内容**：
   - 任何附件文件或临时下载链接
   - 任何 `webOnly: true` 字段（例如 `identityCheck`）
   - 任何访问令牌、Cookie、会话 ID、内部 `principalId` 或账号密码

## 2. 示例（安家补贴模板 `relocation` v3）

在 `fixtures/manifest.zh-CN.json` 中：
- 允许通用回填字段：`leaseStart`（起租日）、`leaseEnd`（到期日）
- 禁止通用回填字段：`renterName`、`address`、`leaseNo`（`pasteAllowed: false`）以及所有附件（`leasePages`、`signedProof`）

## 3. 网页接续步骤

1. 打开 `https://{verified-tenant-host}/f/relocation` 并完成机构登录。
2. 在“我的申请”中选择已有 `NEEDS_INFO` 或 `DRAFT` 申请（避免重复新建）。
3. 补齐剩余字段与附件，点击预检并在确认页由本人点击“确认并提交”。
