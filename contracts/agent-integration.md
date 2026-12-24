# 从一个网址到服务端回执

本文件约定 A2A Form v0.1 的应用行为。各客户端仍需安装相应工具或支持机构的代理协议。以下字段、工具和动作是项目自定义约定。MCP 与 A2A 均调用 `openapi.yaml` 所对应的同一业务服务，不复制规则。

## 一、如何解析表单网址

1. 员工发来 `https://forms.example.org/f/relocation`。将其作为定位符传给已安装的工具，保持用户在当前会话里的办理意图。不要把用户资料、文件或凭据拼进网址。
2. SaaS 网关根据已核验的域名表解析租户和 slug。自托管连接器只识别管理员配置的实例。拒绝未知租户、非 HTTPS、未绑定来源和非预期路径。不要让后端按用户提供的任意地址抓取资料。
3. 页面与机器定义有固定对应关系。受保护的内容在授权前只返回登录指引。预览请求不写入。连接器根据身份要求展示明确的授权卡，列出收件方、用途、允许操作和有效期。授权码和会话只由客户应用和服务端处理。
4. 若定义的 `capabilities` 关闭当前通道，或用户拒绝接入，停止工具调用，给出同一网页入口。工具的可用操作取客户端支持、工作区策略、机构设置、字段限制和用户授权的交集。
5. 取得本人授权后先查询可见申请。优先提示待补件单，再提示草稿。遇到多条记录返回摘要供人选择。只在明确需要新申请时建单。

## 二、工具与 HTTP 操作的映射

| MCP 名称 | 对应 OpenAPI operationId | 关键输入和行为 |
|---|---|---|
| get_form | getManifest | formUrl 和 locale。根据已核验来源解析，读取 rules、表单版本、字段和开关。 |
| list_my_cases | listMyCases | formUrl、可选 cursor。返回本人已授权摘要。 |
| get_case | getCase | caseId。若当前版本已更新，继续遵守原单 manifest。 |
| create_case | createCase | formUrl、formVersion。只在有创建意图时调用。 |
| patch_case | updateCase | caseId、version、fields。初次填报与补件使用相同动作。 |
| upload_attachment | putAttachment | caseId、version、key 和经用户选择的本次文件引用。由宿主解析受控文件句柄，通过 multipart 提交文件内容。禁止从任意附加网址抓取。 |
| precheck_case | precheckCase | caseId、version。结果中 passed=false 时不能继续确认。 |
| request_confirmation | requestConfirmation | caseId、version、precheckId。返回 confirmationUrl、expiresAt 和更新后的 version。 |

适配器对每个写入意图生成一个去重键，在工具内部持久化本次调用与该键的映射。原调用重试沿用键，载荷发生变化则建立新意图。旧键超过 24 小时或结果未知时先读单据。调用方不能自报租户、用户、审核角色或同意结果。

不向助手注册 approveAndSubmit、requestCorrection、acceptCase 或 withdrawCase。人工例外选项也只在本人页面修改。网页本人会话必须匹配原申请，打开确认网址只预览，点“确认并提交”才执行。登录中断或过期时不丢草稿。

## 三、规则与材料

示例见 [中文表单定义](../fixtures/manifest.zh-CN.json)。助手机器预检只供准备，最终以服务端预检为准。

| op | 解释与下一步 |
|---|---|
| dateOrder | 两个键依次为开始日和结束日。按当地纯日期比较。非法或倒序时提示本人核对。 |
| allowedEvidence | accepts 是允许的任选一项。signedPage 表示双方签字页，electronicCompletion 表示电子签署完成证明。 |
| matchingDocumentNumber | 第一个键为合同号，其他为相关文件。确认编号不一致时只请求对应证明。纸质页缺少明确编号且不能建立关联时交人工核对。 |
| allPartiesSigned | 可确认未完成时阻断。无法辨认时提示人工复核，不让模型虚构签署结果。 |

只把 pasteAllowed 明确为 true 的普通字段送入“复制给 AI”的请求。不将附件、令牌、身份标识、仅网页字段放进复制内容。已授权连接器的读写按其独立权限检查。只要 webOnly 为 true，禁止经工具读写其值，提示用户回网页。

## 四、原生 A2A 办理

启用后发布同域 `/.well-known/agent-card.json`，只列通用技能 `form.prepare` 和 `form.status`，不枚举私有表单。协议绑定按 [A2A v1.0.1](https://a2a-protocol.org/v1.0.1/specification/) 实现。下面是应用传给 SDK 的结构化数据内容，外层消息、任务、协议版本与身份由适配器管理。

```json
{
  "profile": "a2a-form/0.1",
  "action": "precheck_case",
  "formUrl": "https://forms.example.org/f/relocation",
  "caseId": "c_017",
  "version": 4,
  "locale": "zh-CN"
}
```

- 缺件时保持任务为 TASK_STATE_INPUT_REQUIRED，将问题码、键、可接受证据和下一步放入结构化数据。收到更正后继续同一未结束任务。
- 需要本人确认时返回 TASK_STATE_AUTH_REQUIRED。确认在浏览器完成，服务端反馈后更新任务。客户端可查询进度，禁止在消息里传账号密码和访问令牌。
- 提交任务仅在服务端已有回执后才返回 TASK_STATE_COMPLETED，结果包含授权可见的 caseId、status、receiptId。只查询状态的任务完成不代表发生提交。
- 经办人在原任务结束后发起补件，先在原 caseId 记录 correction。原助手在同一 contextId 创建新任务，不带终态 taskId。换助手时重新验证授权。不能把旧助手的历史对话或权限复制给新助手。
- A2A 任务取消仅停止该次代理执行。本人撤回申请是独立的网页动作。已经提交的回执不会因取消代理任务而被删除。

## 五、第一次真实客户端联调

使用虚构样本，先在受控环境接入一款可配置的 MCP 客户端。记录客户端版本、接入方式、授权模式、工具列表、文件传输能力、断点恢复结果。不能传附件时，由本人网页上传后，工具重新读取 version 与提交范围。

建议用这条用户指令做验收。

> 请帮我办理 https://forms.example.org/f/relocation 。先看看我是否已经有申请，只使用我选的文件。检查后告诉我还缺什么，等我本人确认再交。

期望从已有草稿继续，已解决项不重复提问，得到正式回执前不宣称“已交”。随后删除测试会话，要求经办人只退签署证明，换设备再发送原链接。通过标准是原申请继续、其他字段不变、两份回执可追溯。


## 六、重复分组（第三段）

表单可以包含 `type: "group"` 的重复分组字段（例如多位家庭成员、多条费用明细）。MCP 与 A2A 调用同一业务服务，规则与网页一致。

- **读取表单**（MCP `get_form`、A2A `get_form`）：分组字段带有 `fields`（子字段定义）、可选的 `minItems` 和 `maxItems`。子字段的 `label`、`help` 和选项 `label` 按请求语言（`locale`，zh-CN、en、ja、es）返回字符串。省略 `minItems` 时，`required` 为 true 则最少 1 条，否则最少 0 条。
- **填写和保存草稿**（MCP `patch_case`、A2A `patch_case` / `prepare_form`）：分组答案是条目对象数组，例如 `"familyMembers": [{"name": "示例甲", "relation": "spouse"}]`。`null` 清空该分组。条目必须是对象，子字段值必须是标量；未知子字段或非标量值返回 400 `INVALID_VALUE`，`key` 为 `groupKey[index].childKey`。超过 100 条返回 400。`get_case` 按同样的数组格式返回分组答案。
- **仅网页子字段**：分组条目中 `webOnly: true` 的子字段不会出现在代理读取的单据中；代理写入这类子字段返回 403 `FIELD_NOT_ALLOWED`。代理整组替换时，本人此前在网页填写的仅网页子字段值按条目位置保留。仅网页分组本身仍不能由代理读写。
- **预检**（MCP `precheck_case`、A2A `precheck_case`）：分组条目数不足返回 `TOO_FEW_ITEMS`，超过上限返回 `TOO_MANY_ITEMS`，`key` 为分组键。条目内的问题使用 `groupKey[index].childKey`（index 从 0 开始），例如 `expenses[1].amount`；条目本身不是对象时为 `groupKey[index]`。问题的 `message` 和 `suggestion` 按请求语言返回 zh-CN、en、ja、es。
- **本人确认**：助手仍然不能确认或提交。`request_confirmation` 只返回本人确认链接，由本人在浏览器确认并提交。
- 分组的“复制给 AI”回填（`pasteAllowed`）仍为 false，本段不改变。

分组答案对应的 JSON Schema 形状：

```json
{
  "type": "array",
  "minItems": 1,
  "maxItems": 3,
  "items": {
    "type": "object",
    "properties": {
      "title": { "type": "string" },
      "amount": { "type": "number" },
      "spentOn": { "type": "string", "description": "YYYY-MM-DD" }
    },
    "required": ["title", "amount", "spentOn"]
  }
}
```
