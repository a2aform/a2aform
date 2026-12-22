# A2A Form Test & Acceptance Report

Last updated: 2026-12-22 (UTC+8)

## Baseline & Engineering Checks

| Suite | Repo / Commit | Command | Result | Evidence Kind | Notes |
| --- | --- | --- | --- | --- | --- |
| Public spec & contract baseline | `a2aform/a2aform` (`8174903` + `bot/g00`) | `python -B tools/verify.py` | PASS | `reference` | 4 locales x 100 keys, 9 lanes, 56 cases, OpenAPI + 23-step replay, 18 reference flow tests, 12 D1 candidate tests |
| Private SaaS config tests | `a2aform/saas` (`ce425ab`) | `node --test tests/*.test.mjs` | PASS (9/9) | `reference` | `render-config` blocked because `coreSha` is empty |
| Workspace frozen install | `bot/g00` | `pnpm install --frozen-lockfile` | PASS | `mock` | `pnpm@10.33.0`, `wrangler@4.176.0` |
| Lint | `bot/g00` | `pnpm lint` | PASS | `mock` | ESLint 0 errors, 0 warnings |
| Typecheck | `bot/g00` | `pnpm typecheck` | PASS | `mock` | `@a2aform/contracts`, `@a2aform/worker`, `@a2aform/web` |
| Unit tests | `bot/g00` | `pnpm test` | PASS (7/7) | `mock` | i18n, error envelope, fixture fake client, worker router |
| Production build | `bot/g00` | `pnpm build` | PASS | `mock` | Built `dist/public/index.html` and `dist/worker/index.js` exporting `fetch/queue/scheduled` |
| E2E suite | `bot/g00` | `pnpm test:e2e` | FAIL (expected stub) | `mock` | Fails loudly with `NOT_IMPLEMENTED` (owned by G08) |
| Load test | `bot/g00` | `pnpm test:load` | FAIL (expected stub) | `mock` | Fails loudly with `NOT_IMPLEMENTED` (owned by G08) |
| Smoke test | `bot/g00` | `pnpm smoke` | FAIL (expected stub) | `mock` | Fails loudly with `NOT_IMPLEMENTED` (owned by G08) |

## Product Acceptance Matrix (56 Cases: 54 P0, 2 P1)

Source: [qa/acceptance.csv](qa/acceptance.csv). All 56 product acceptance cases are `NOT_RUN` until product lanes (G01–G08) are integrated and executed against a running instance.

- **PASS**: 0
- **FAIL**: 0
- **BLOCKED**: 0
- **NOT_RUN**: 56 (54 P0, 2 P1)

| Case | Priority | Scenario | Verification Layer | Product Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| AF-001 | P0 | 同一链接供人和助手发现表单 | 网页 / 发现 | NOT_RUN | - |
| AF-002 | P0 | 私有表不泄露结构 | 网页 / 权限 | NOT_RUN | - |
| AF-003 | P0 | 外站 manifest 不接收资料 | 客户端 / 发现 | NOT_RUN | - |
| AF-004 | P0 | 四种语言使用同一套数据 | 国际化 / 接口 | NOT_RUN | - |
| AF-005 | P0 | 四语错误提示与变量 | 国际化 / 网页 | NOT_RUN | - |
| AF-006 | P0 | 关闭模型后仍可办结 | 网页 / 端到端 | NOT_RUN | - |
| AF-007 | P0 | 通用回填只生成可编辑草稿 | 通用回填 / 网页 | NOT_RUN | - |
| AF-008 | P0 | 回填错误不会覆盖有效内容 | 通用回填 / 校验 | NOT_RUN | - |
| AF-009 | P0 | MCP 最小办理流程 | MCP / 端到端 | NOT_RUN | - |
| AF-010 | P0 | A2A 同一任务补充输入 | A2A / 端到端 | NOT_RUN | - |
| AF-011 | P0 | 连接器只能访问获授权的表单 | 连接器 / 授权 | NOT_RUN | - |
| AF-012 | P0 | 仅网页字段不能经助手读写 | 跨渠道 / 权限 | NOT_RUN | - |
| AF-013 | P0 | 申请人与经办人可见范围 | 权限 / 数据隔离 | NOT_RUN | - |
| AF-014 | P0 | 新建、保存与并发编辑 | 接口 / 并发 | NOT_RUN | - |
| AF-015 | P0 | 重复创建和幂等键冲突 | 接口 / 幂等 | NOT_RUN | - |
| AF-016 | P0 | 附件上传失败可单独重试 | 附件 / 网页 | NOT_RUN | - |
| AF-017 | P0 | 缺少签字页时保留其余内容 | 规则 / 接口 | NOT_RUN | - |
| AF-018 | P0 | 不同合同或未完成签署不可通过 | 规则 / 预检 | NOT_RUN | - |
| AF-019 | P0 | 纸质与电子证明任选其一 | 规则 / 预检 | NOT_RUN | - |
| AF-020 | P0 | 签署情况难判断时可转人工 | 网页 / 经办 | NOT_RUN | - |
| AF-021 | P0 | 发起确认与实际提交分离 | 确认 / 浏览器 | NOT_RUN | - |
| AF-022 | P0 | 仅本人网页登录可最终确认 | 确认 / 权限 | NOT_RUN | - |
| AF-023 | P0 | 过期确认不得提交 | 确认 / 时效 | NOT_RUN | - |
| AF-024 | P0 | 助手中断后网页接续 | 跨渠道 / 恢复 | NOT_RUN | - |
| AF-025 | P0 | 确认只提交一次 | 确认 / 幂等 | NOT_RUN | - |
| AF-026 | P0 | 经办人仅要求补一项 | 经办 / 补件 | NOT_RUN | - |
| AF-027 | P0 | 补件不能改动未指定字段 | 补件 / 接口 | NOT_RUN | - |
| AF-028 | P0 | 补件再次由本人确认 | 补件 / 端到端 | NOT_RUN | - |
| AF-029 | P0 | 材料收齐与补贴批准分开 | 经办 / 国际化 | NOT_RUN | - |
| AF-030 | P0 | 撤回后旧操作不生效 | 状态机 / 并发 | NOT_RUN | - |
| AF-031 | P0 | 邮件通知失败不回滚收件 | 邮件 / 异常 | NOT_RUN | - |
| AF-032 | P1 | 完全离线部署（后续发行） | 私有化 / 部署 | NOT_RUN | - |
| AF-033 | P0 | 旧单锁定规则版本 | 规则 / 版本 | NOT_RUN | - |
| AF-034 | P0 | 开源版和 SaaS 同码同测 | 发布 / 回归 | NOT_RUN | - |
| AF-035 | P0 | 长文本与移动端辅助操作 | 可访问性 / 网页 | NOT_RUN | - |
| AF-036 | P0 | 人工复核纠正提取错误 | 提取 / 复核 | NOT_RUN | - |
| AF-037 | P0 | 受控 Zone 自定义域名验证后绑定机构 | 部署 / 域名 | NOT_RUN | - |
| AF-038 | P0 | 待确认时修改内容使旧确认失效 | 确认 / 版本 | NOT_RUN | - |
| AF-039 | P0 | A2A 已结束任务后的补件 | A2A / 补件 | NOT_RUN | - |
| AF-040 | P0 | 无法取得证明的人工例外 | 网页 / 规则 | NOT_RUN | - |
| AF-041 | P0 | 发布前检查及关闭入口 | 发布 / 授权 | NOT_RUN | - |
| AF-042 | P0 | 低风险匿名会话隔离 | 网页 / 会话 | NOT_RUN | - |
| AF-043 | P0 | 客户自有 Cloudflare 账号独立交付 | 部署 / 独立性 | NOT_RUN | - |
| AF-044 | P0 | 多租户共享存储隔离 | D1 / R2 / 租户 | NOT_RUN | - |
| AF-045 | P0 | 确认提交原子性 | D1 / 一致性 | NOT_RUN | - |
| AF-046 | P0 | 队列重复投递和死信 | Queues / 通知 | NOT_RUN | - |
| AF-047 | P0 | 文件隔离和孤儿清理 | R2 / 生命周期 | NOT_RUN | - |
| AF-048 | P0 | 预发布与生产分离 | 发布 / 配置 | NOT_RUN | - |
| AF-049 | P0 | 入口路由不被静态资源接管 | Worker / 路由 | NOT_RUN | - |
| AF-050 | P0 | 回滚演练与单据恢复 | 发布 / 恢复 | NOT_RUN | - |
| AF-051 | P0 | 真实助手首次安装和续办 | 真实客户端 / 试点 | NOT_RUN | - |
| AF-052 | P0 | 应用内权限与敏感日志 | 隐私 / 运维 | NOT_RUN | - |
| AF-053 | P1 | 客户外部域名自助接入 | 域名 / 客户托管 | NOT_RUN | - |
| AF-054 | P0 | 表单发布预览与暂停 | 发布 / 表单 | NOT_RUN | - |
| AF-055 | P0 | 证据页和授权清单一致 | 授权 / 文件 | NOT_RUN | - |
| AF-056 | P0 | 持续负载与提醒时延 | 性能 / 试点 | NOT_RUN | - |
