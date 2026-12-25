# 用户可复制提示词范例（四语 · 首次办理 / 模拟演练 / 单项补件 / 无工具降级）

普通用户只需将机构的 HTTPS 链接配合下方提示词发给自己的 AI 助手即可发起流程。所有提示词均严格遵守以下底线：
- **绝不在聊天中粘贴 Token、Cookie、密码或 `webOnly` 字段。**
- **模拟器永远不触发真实提交或上传正式材料。**
- **最终正式提交始终由本人在浏览器打开 `confirmationUrl` 核对后亲自点击。**

---

## 1. 首次办理正式机构表单

### 中文（zh-CN）
```text
请帮我办理 https://forms.example.org/f/relocation 。先用链接发现确认表单能力和我是否已有待补件或草稿，只使用我选择的本地材料。检查后只告诉我缺失或冲突的项目，保留已正确的资料，最后生成本人浏览器确认链接交给我亲自核对提交；在查到正式回执前不要说已提交。
```

### English (en)
```text
Please help me with https://forms.example.org/f/relocation. First discover the form capabilities and check whether I already have a pending correction or draft. Use only the local files I select. After precheck, ask me only about missing or conflicting items while keeping valid data intact, then generate a browser confirmation URL so I can review and submit myself. Do not claim it is submitted until an official receipt is returned.
```

### 日本語 (ja)
```text
https://forms.example.org/f/relocation の手続きを手伝ってください。まずフォームの能力と既存の差し戻し・下書きの有無を確認し、私が選んだローカルファイルのみを使用してください。事前チェック後は不足・矛盾点のみを質問し、最後に本人確認URLを提示してください。公式の受領証が確認できるまで提出済みと言わないでください。
```

### Español (es)
```text
Ayúdame con https://forms.example.org/f/relocation. Primero descubre las capacidades del formulario y comprueba si ya tengo una subsanación pendiente o un borrador. Usa solo los archivos locales que elija. Tras la verificación previa, pregúntame únicamente por lo que falta o tiene conflicto y dame la URL de confirmación en el navegador para revisar y enviar personalmente.
```

---

## 2. 公共事务与模板双助手模拟练习（DS-160 / IRS 1040 / 民间借贷 / 财产与利益申报）

### 中文（zh-CN）
```text
请帮我以模拟演练模式练习 https://forms.example.org/simulate/us-ds160 。仅使用虚构测试资料，核对日期与材料冲突时不要替我猜测答案；练习结束后帮我清空全部练习答案，绝不要尝试创建正式申请或正式提交。
```

### English (en)
```text
Please walk me through a practice simulation for https://forms.example.org/simulate/us-ds160 using fictional test data only. Flag any conflicts or missing items without guessing values, clear all practice answers when we finish, and never attempt to create or submit an official application.
```

---

## 3. 关闭聊天后重发同一原始链接：单项补件续办（含重复组子项）

### 中文（zh-CN）
```text
请帮我继续办理 https://forms.example.org/f/onboarding-official 的待补件申请。请先重新发现我的原申请和退回清单（例如 employmentHistory[1].proof），逐项解释退回原因，保留我已通过的其余字段和工作经历条目，只更新被退回的项目，复检通过后生成二次本人确认链接交给我审核提交。
```

### English (en)
```text
Please help me resume my pending correction at https://forms.example.org/f/onboarding-official. Re-discover my existing case and returned paths (such as employmentHistory[1].proof), explain each issue, keep all previously valid fields and entries untouched, update only the returned items, validate, and give me a second browser confirmation URL for resubmission.
```

---

## 4. 无工具 / 禁用连接器客户端：网页降级整理提示词

### 中文（zh-CN）
```text
你当前没有直连表单工具。请不要要求我提供任何访问令牌、Cookie 或身份证件原件，仅帮我把以下普通非敏感草稿文字按表单要求整理成清单，稍后我将自行打开原网页 https://forms.example.org/f/relocation 核对填写并亲自提交。
```
