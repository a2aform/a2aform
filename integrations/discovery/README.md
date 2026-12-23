# 助手发现规则（参考客户端）

普通表单链接是长期入口。助手拿到链接后，按下面的规则找到机器可读定义（manifest）。`assistant-client.ts` 是这些规则的参考实现，AF-003 验收脚本用它执行。

## 规则

1. 只接受 HTTPS 链接。本地验收时，调用方显式设置 `allowInsecureLoopback` 才接受回环地址上的 HTTP。
2. 用 `redirect: "manual"` 请求链接本身。如果它跳转到另一个来源，停止发现。
3. 从响应头 `Link: <...>; rel="alternate"; type="application/json"` 或页面里的 `<link rel="alternate" type="application/json" href="...">` 读取 manifest 地址。
4. manifest 必须与链接同源，路径必须是 `/api/v1/forms/{slug}/manifest`。跨源 manifest 一律不请求。
5. 用 `redirect: "manual"` 请求 manifest。如果它跳转到另一个来源，停止发现，不跟随跳转。
6. 只有定义被信任之后，助手才调用业务接口，而且只调用被信任来源上的接口。凭证只发给被信任来源。
7. 发现被拒绝时，结果里的 `returnTo` 是用户最初给出的链接，用户可以回到原网页。

发现被拒绝时，申请字段、附件和凭证都不会发给任何来源。

## MCP 与 A2A 入口

表单页的 `Link` 头和 `<link>` 还列出同源 `/mcp`（`rel="mcp"`）和 `/.well-known/agent-card.json`（`rel="agent-card"`）；manifest 的 `endpoints` 给出同样的相对路径。通用 MCP 客户端如果直接向普通链接 POST Streamable HTTP 请求，该链接由与 `/mcp` 相同的 MCP 处理器处理。以上地址都在链接自身的来源上，第 4–6 条的同源规则同样适用。

## 运行 AF-003 验收

```bash
node scripts/acceptance/af003-cross-origin-discovery.mjs --worker http://127.0.0.1:8787 --out /tmp/af003.json
```

脚本启动两个本地来源：表单来源（把同源内容代理到本地 Worker）和另一个来源（记录收到的全部请求）。然后分别从下面几种地址启动参考客户端：

- manifest 指向另一个来源的表单页
- 会跳转到另一个来源的同源地址
- 同源 manifest 地址会跳转到另一个来源的表单页
- 对照组：未修改的真实表单页，应当被信任

每次拒绝后，脚本都会让客户端尝试发送申请字段和附件。浏览器部分会先打开原网页，再打开测试地址，然后返回，并记录浏览器发出的每个请求。

## 范围

参考客户端实现的是公开文档中的发现规则。它不是第三方品牌助手。WorkBuddy、ChatGPT 等真实客户端的行为需要单独实测，见 [客户端兼容状态](../README.md)。
