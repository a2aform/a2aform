# P1 验收演练：AF-032 完全离线部署、AF-053 客户外部域名自助接入

分支 test/p1-offline-domain，基于 origin/integration/round6（86a0a10）。只在本地运行，没有部署，也没有改动 Cloudflare 资源。验收记录 qa/results/acceptance-results.csv 没有修改。所有数据都是虚构样本。

## AF-032 完全离线部署（后续发行）

运行方式：

    unshare -rn bash -c 'ip link set lo up; ip addr add 10.77.0.1/24 dev lo; \
      node scripts/acceptance/af032-offline-drill-local.mjs --out-dir <dir> --port 8796'

网络命名空间里只有 lo（127.0.0.1 和内网地址 10.77.0.1），没有路由。访问 example.com 失败（无法解析），访问 1.1.1.1 失败（无法连接）。运行时是 wrangler dev --local（workerd），D1 和 R2 使用 --persist-to 指定的本地目录，APP_ENV=local。

结果（evidence/p1/af032/af032-offline-drill.json）：
- 在 Chromium 里打开 /f/relocation，手动填写 ZL-2846，上传 ZL-1730 的错误证明，预检提示 LEASE_NO_MISMATCH，换成 ZL-2846 后提交，生成第一份回执 rcpt_d683bd491e2b48a3（版本 7），状态 SUBMITTED。
- 经办人要求只补 signedProof，申请人在站内看到 NEEDS_INFO 和补件原因，补交清晰证明后再次提交，生成第二份回执 rcpt_3112819445bc4529（版本 11）。经办人确认收齐，申请人在站内看到 ACCEPTED。
- 停止并重启 Worker 后，界面上仍是同一个 caseId c_d31c406dae1c4c66，状态 ACCEPTED，两份回执编号不变。两份回执下的 4 个附件文件都返回 200，重启前后 sha256 完全相同，并与本地 R2 blob 的 sha256 一致。
- 会话：演练脚本在重启后重新登录了一次，因为读取重启前 cookie 的时机不对。另做了一次探测（af032-session-restart-probe.txt）：重启前登录拿到的 cookie，在重启后仍返回 200，并能列出这张 ACCEPTED 案件，说明会话也保存在本地 D1 中。
- 网络记录：浏览器共发出 181 个请求，全部发往 127.0.0.1:8796，没有 WebSocket。每 0.5 秒采样一次 ss，共 183 个不同的套接字，全部是本地 TCP，没有非本地对端。构建后的前端资源里没有外部字体、CDN 或第三方地址。Worker 代码里没有对外 fetch。

阻碍完全离线内网部署的产品缺口：
1. 没有本地账号。唯一不依赖云端的登录是 POST /auth/local-login，它不做任何身份验证，只要给出 principalId 就能登录，而且只在 APP_ENV=local 并且请求来自回环地址时可用。通过内网主机名访问时返回 404。网页上的登录按钮跳转到 /auth/login，本地返回 503 OIDC_NOT_CONFIGURED。
2. 通过带非默认端口的内网主机名或 IP 访问时，Host 无法识别。例如 Host 为 forms.intranet.test:8796 或 10.77.0.1:8796 时，manifest 返回 401，/auth/login 返回 404 UNKNOWN_HOST。原因是 normalizeHostname 只去掉 :443，带其他端口的 Host 一律判为无效。只有回环地址允许带端口。用 80 端口或不带端口的主机名可以正常访问（APP_ENV=local 时）。
3. APP_ENV 不是 local 时，非回环主机的 HTTP 请求一律返回 308。用 APP_ENV=selfhosted 测试，Host 为 forms.intranet.test 时 /f/relocation、manifest 和 /auth/login 都返回 308。wrangler dev 返回的 Location 是 http://...，会形成循环跳转；线上 a2aform.com 返回的是 https。另外，非 local 环境下域名校验器是 UnconfiguredDnsTxtVerifier。因此内网如果用普通 HTTP 部署，必须设 APP_ENV=local，而这会同时打开测试接口和模拟 DNS。
4. 运行时是 wrangler dev，属于开发服务器，仓库里没有面向离线内网的发行包或安装方式。用例名称也注明是“后续发行”。

建议：AF-032 保持 NOT_RUN。业务流程、本地 D1/R2 重启后的持久化和无外发流量这三点，在回环地址加本地测试登录的条件下已经得到证明，可以作为本地参考证据。但前置条件要求“配置本地账号”，并且要在内网打开表单，这两点目前做不到，所以上述结果不能算产品 PASS。

## AF-053 客户外部域名自助接入

运行方式：

    node scripts/acceptance/af053-customer-domain-drill-local.mjs --out <file> --port 8797

自定义主机通过 node:http 设置 Host 头来访问。DNS TXT 和证书就绪状态使用本地模拟（/local/test/dns）。用例原文只写了“模拟证书待签发”，没有像 AF-037 那样写明可以模拟 DNS。验证层是 staging 加 manual，私有仓库文档把客户自有域名列为单独的后续试点，需要 Cloudflare for SaaS 自定义主机名。

结果（evidence/p1/af053/af053-customer-domain-drill.json）：
- 申请绑定后状态为 PENDING，并返回 TXT 记录。没有 TXT 时验证返回 409 TXT_RECORD_MISSING，TXT 不匹配时返回 409 TXT_RECORD_MISMATCH，TXT 正确但证书未就绪时返回 409 HTTPS_NOT_READY，两者都满足后返回 200 ACTIVE。
- 在 PENDING、所有权验证失败、证书待签发、DISABLED 这几种状态下，通过自定义主机读取 manifest、匿名读取案件、用原会话读取案件和案件列表、用代理令牌读取案件、读取回执附件，全部返回 401，没有泄露任何申请数据。只有 /f/relocation 返回 200，内容是不含数据的前端页面外壳。
- 租户匹配：机构乙的管理员读取机构甲的绑定返回 404；在绑定处于 PENDING 或 ACTIVE 时尝试占用该主机名，返回 409 HOST_ALREADY_BOUND；尝试验证返回 409。申请人申请绑定返回 403。
- 激活后，原主机的会话 cookie 和代理 Bearer 令牌在同一机构的自定义主机上都能读取案件。会话没有绑定主机，能否跨域取决于浏览器是否发送 cookie。
- 解绑：产品没有解绑接口。DELETE /api/v1/admin/domains/{hostname} 和 PATCH 同一路径都返回 404 Unknown domain route，POST .../unbind 和 .../disable 返回 404。数据库里有 DISABLED 状态，但没有任何接口会写入它。
- 直接在 D1 中把主机设为 DISABLED 后，自定义主机上的原会话和代理令牌都返回 401，原主机仍能访问该案件。所以主机一旦停用，旧授权在该域名上就不能继续使用。但停用时不会撤销会话或授权，这一点没有经过产品流程验证。
- 重新加入：原机构重新申请后会得到新的 TXT 令牌。用旧令牌验证返回 409 TXT_RECORD_MISMATCH，用新令牌验证后恢复 ACTIVE。把主机设为 DISABLED 后，机构乙可以申请并验证这个主机名，接管后机构甲的会话和代理令牌在该主机上都返回 401，读不到机构甲的数据。
- 缺陷：机构管理员对自己已经 ACTIVE 的主机名再次提交绑定申请（包括大写形式 FORMS.CUSTOMER-P1.EXAMPLE），会返回 201，并把状态改回 PENDING、换成新令牌。结果是这个自定义域名立即停止服务，直到重新验证并更新 DNS 为止。原因是 requestDomainBinding 对同一机构已有的记录也会直接覆盖。

其他缺口：
- 非 local 环境下没有真实的 DNS TXT 解析和证书状态查询，默认校验器一律拒绝，返回 503 SERVICE_UNCONFIGURED。
- 没有实现 Cloudflare for SaaS 自定义主机名的接入流程，也没有管理界面。
- 客户域名下的登录、OIDC 回调和会话来源没有实现。在自定义主机上调用 /auth/local-login 返回 404。

建议：AF-053 保持 NOT_RUN。所有权验证、证书待签发、激活前不共享数据、租户匹配，以及 DISABLED 后旧授权失效，这些在本地模拟状态下的表现符合预期。但产品没有解绑功能，没有真实的 DNS 和证书校验，也没有客户自有域名的托管接入。另外还发现再次申请会停用已生效域名的缺陷。本地模拟的结果只能作为参考证据。


## 修复跟进（P1 第二轮，本地）

本节记录对上一轮发现的三个问题的修复和复测。仍然只在本地运行，没有部署；qa/results/acceptance-results.csv 没有修改。证据目录：evidence/p1/fix2/（仓库外）。

改动：
- 重复申请缺陷（AF-053）：同一机构再次申请自己已经 ACTIVE 的主机名（包括大写写法）时，现在幂等返回 200，状态保持 ACTIVE，验证令牌不变。其他机构申请仍返回 409 HOST_ALREADY_BOUND。
- 解绑（AF-053）：新增 DELETE /api/v1/admin/domains/{hostname}。权限与其他域名管理接口相同：必须是浏览器会话，并且是本机构的 TENANT_ADMIN、FORM_ADMIN 或 EDITOR。解绑后状态为 DISABLED，清除验证令牌、verifiedAt 和 httpsEnabled，并写入 config_audit_events（action DOMAIN_UNBOUND，不含令牌）。重复解绑幂等返回 200。解绑后直接验证返回 409 VERIFICATION_TOKEN_MISSING。重新接入需要再次申请，得到新的 TXT 令牌，旧令牌验证返回 409 TXT_RECORD_MISMATCH。其他机构的管理员解绑返回 404。OpenAPI 增加了该操作和重复申请的 200 响应；qa/check_contract.py 的操作数断言从 38 改为 39。
- 内网 Host 端口（AF-032）：normalizeHostname 现在去掉任意数字端口（1 到 65535），不再只去掉 :443。非数字端口、超出范围的端口和 IPv6 字面量仍然无效。

回归测试：packages/adapters/identity/test/identity.test.ts 新增 3 个用例，apps/worker/src/p1-domain-host.test.ts 新增 3 个本地 Worker 用例（已加入 tools/run-lane-tests.mjs）。在修复前的代码上，这 6 个用例全部失败；修复后全部通过。

复测结果：
- AF-053 演练（端口 8897，DNS 和证书为本地模拟）：再次申请自己的 ACTIVE 主机名（含大写）返回 200 ACTIVE，之后自定义主机上的 manifest、原会话和代理令牌读取案件都返回 200。解绑权限：申请人 403，机构乙管理员 404，代理令牌 403，匿名 401，尝试后状态仍为 ACTIVE。通过 API 解绑（大写写法）返回 200 DISABLED。解绑后自定义主机上的 manifest、原会话、代理令牌和回执附件都返回 401，原主机仍返回 200。重新接入得到新令牌；旧令牌 409 TXT_RECORD_MISMATCH，新令牌 200 ACTIVE。机构甲通过 API 解绑后，机构乙可以申请并验证该主机名，之后机构甲的会话和代理令牌在该主机上都返回 401。
- AF-032 演练（unshare -rn，端口 8896）：ZL-2846 流程完成到 ACCEPTED，重启后 caseId、两份回执和附件 sha256 不变。浏览器 185 个请求全部发往 127.0.0.1:8896。Host 为 forms.intranet.test:8896 和 10.77.0.1:8896 时，/f/relocation 和 manifest 都返回 200，/auth/login 返回 503 OIDC_NOT_CONFIGURED（主机已识别，但没有配置登录）。此前这两项分别是 401 和 404 UNKNOWN_HOST。通过内网主机访问时，POST /auth/local-login 仍返回 404，因为本地测试登录只允许回环地址。
- pnpm verify：全部通过。
- 全量 Playwright，四个项目，127.0.0.1:8795，设置了 A2AFORM_WORKER_LOG 和 E2E_BASE_URL：244 通过，32 失败。这 32 个失败都是 8 个尚未自动化用例的占位测试在 4 个项目上的结果，真正的失败为 0。

仍然存在的缺口：
- AF-032：没有本地账号；非 local 环境下非回环主机的 HTTP 请求返回 308（HTTPS 跳转策略未改动）；只有 wrangler dev，没有离线发行包。
- AF-053：非 local 环境没有真实的 DNS TXT 和证书校验；没有 Cloudflare for SaaS 客户主机名接入；客户域名下的登录未实现；没有管理界面。另外，会话不绑定主机，同一机构的另一个已生效自定义主机仍可使用原主机会话（与上一轮相同）。

建议：AF-032 和 AF-053 都继续保持 NOT_RUN。


## 第十六轮跟进：AF-053 可在代码中完成的产品缺口（feature/customer-domain-verify）

本节基于 origin/integration/round9（e989ce4）。仍然只在本地运行，没有部署，也没有调用任何 Cloudflare 账号；qa/results/acceptance-results.csv 没有修改。所有域名和数据都是虚构样本。

改动：
- 真实 DNS TXT 校验（非 local 环境）：新增 DNS-over-HTTPS JSON 解析器（packages/adapters/identity/src/domain-verification.ts）。通过 CUSTOM_DOMAIN_DNS_RESOLVER 配置：cloudflare（cloudflare-dns.com）、google（dns.google）或一个 https:// 的 DoH JSON 地址。只统计查询名称本身的 TXT 记录，支持多段引号拼接；NXDOMAIN 和无记录视为“没有 TXT”。HTTP 错误、SERVFAIL、截断（TC）、非 JSON、超时和网络错误一律失败关闭，返回 503 SERVICE_UNAVAILABLE，绑定保持 PENDING。未配置时仍使用 UnconfiguredDnsTxtVerifier，返回 503 SERVICE_UNCONFIGURED。APP_ENV=local 继续使用模拟 DNS。
- 证书就绪校验：默认对 https://<自定义域名>/ 发起真实 HTTPS 请求，redirect 为 manual。TLS 握手必须成功且证书被运行时信任，主机返回任意 HTTP 状态都算就绪；握手或连接失败视为未就绪。IP 字面量和 .localhost 不探测。配置 CUSTOM_DOMAIN_HTTPS_CHECK=cloudflare-saas 时，改为读取 Cloudflare for SaaS 自定义主机名状态，只有主机名和 ssl 状态都为 active 才算就绪；缺少 SaaS 凭据时整体视为未配置。
- Cloudflare for SaaS 自定义主机名客户端（可选）：配置 CF_SAAS_ZONE_ID 和 CF_SAAS_API_TOKEN 后启用，local 环境不使用。申请绑定时确保自定义主机名存在（不存在则创建，DV 证书，默认 http 验证）；校验前对 PENDING 绑定再次确保存在；解绑后删除该自定义主机名。创建和删除都是幂等的。失败时返回 503，绑定状态不被错误地激活。只用模拟 fetch 做了单元测试，没有真实账号。
- 客户域名上的登录：/auth/login 和 /auth/callback 仍然先通过 resolveTenantByHost 确认请求主机是已验证的 ACTIVE 主机，未验证、PENDING、DISABLED 或未知主机返回 404，不设置任何 cookie。登录发生在配置的 redirect_uri 所属主机时，redirect_uri 保持不变；发生在同一机构的其他已生效自定义主机时，redirect_uri 改为该主机的 /auth/callback，回调换取令牌时使用同一个 redirect_uri。状态 cookie 和会话 cookie 仍为 __Host- 前缀、Path=/、Secure、HttpOnly、不带 Domain，因此只属于发起登录的主机。机构需要在身份提供方登记 https://<自定义域名>/auth/callback。
- 管理界面：新增 /admin/domains（从 /admin/forms 进入），提供申请绑定、显示待配置的 TXT 名称和值、状态（待验证、已生效、已解绑）、HTTPS 就绪和生效时间、校验（显示 TXT 缺失、TXT 不匹配、证书未就绪的原因）、带确认的解绑、对已解绑域名重新接入。当前访问的主机和回环主机不显示解绑按钮。界面提供 zh-CN、en、ja、es 四种语言。
- /auth/session：此前该接口不检查主机，在未验证、已解绑或其他机构的主机上，只要带上会话 cookie，就返回 200 和 authenticated=true、principalId 以及 CSRF 令牌。现在它先解析主机，主机不是已验证的 ACTIVE 主机，或会话属于其他机构时，返回 authenticated=false，不含 CSRF 令牌。

会话是否绑定主机的判断：AF-053 的预期结果是“仅验证和证书均成功且租户匹配时放行，未完成不分享任何申请数据，解绑后原授权不能跨域继续”。它要求的是：域名未完成验证或已解绑时，旧会话和代理授权在该域名上不能继续使用。这一点由每个请求都按主机状态解析租户来保证：解绑后自定义主机上的原会话、代理令牌、manifest 和附件都返回 401，原主机不受影响；被其他机构接管后，原机构的会话和令牌在该主机上也返回 401。预期结果没有要求同一机构的两个都已生效的主机之间隔离会话。浏览器中的 __Host- cookie 本身只发给设置它的主机，演练中“原会话在自定义主机上可用”是用 node:http 手工带上 cookie 得到的。如果把会话绑定到签发主机，用户在自定义域名上通过 OIDC 登录得到的会话不受影响，但会改变现有行为，而且不能增加解绑后的保护。因此本轮不把会话绑定到主机，只修复了 /auth/session 在未验证主机上泄露会话信息的问题。

验证（本地，证据在仓库外 evidence/af053-r16/）：
- 单元和 Worker 测试：packages/adapters/identity/test/domain-verification.test.ts 14 个用例（DoH 解析、失败关闭、HTTPS 探测、SaaS 客户端模拟 fetch、配置选择、redirect_uri 选择）；apps/worker/src/af053-customer-domain.test.ts 6 个用例（staging 环境下经 DoH 和 HTTPS 探测完成 TXT 缺失、不匹配、证书未就绪、生效；DoH 失败返回 503；local 环境不访问网络；SaaS 注册、证书状态和解绑删除；通过回环 OIDC 提供方在 ACTIVE 自定义主机上完成登录和回调，PENDING 和解绑后的主机拒绝登录和回调；/auth/session 主机检查）。
- 真实只读网络检查（real-dns-check.json）：用 Cloudflare 和 Google 的 DoH 查询 cloudflare.com 和 google.com 的公开 TXT 记录，分别返回 30 条和 14 条；不存在的名称返回 0 条。HTTPS 探测：cloudflare.com 和 a2aform.com 就绪；expired、wrong.host、self-signed.badssl.com 和不存在的域名未就绪。1 毫秒超时失败关闭。
- Playwright 新增 tests/e2e/specs/admin-domains.spec.ts：管理员在界面上申请、校验（TXT 缺失、证书待签发、生效）、解绑、重新接入，四种语言标题正确；申请人打开页面看不到域名列表。

仍未满足 AF-053 的部分：
- 没有客户的其他 DNS 区域，也没有启用 Cloudflare for SaaS 的托管产品；真实客户域名上的 TXT 发布、证书签发和 HTTPS 访问没有在预发布或 staging 环境验证。
- 客户域名上的 OIDC 登录只通过本地回环提供方验证；真实身份提供方需要登记自定义域名的回调地址，尚未实测。
- 验证层要求 staging 加 manual，本地结果只能作为 local-worker 证据。

建议：AF-053 继续保持 NOT_RUN。
