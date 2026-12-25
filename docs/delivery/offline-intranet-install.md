# 离线内网部署：发行包与本地账号（AF-032）

本文说明如何把 A2A Form 安装到一台没有互联网的内网机器上，并使用本地账号登录。所有示例数据都是虚构的。

## 1. 运行模式

离线内网部署使用三个显式配置，全部写在发行包的 `wrangler.offline.json` 中：

| 变量 | 离线发行包的值 | 作用 |
|---|---|---|
| `APP_ENV` | `selfhosted` | 自托管部署。与 `APP_ENV=local` 不同，它不会打开本地测试接口（`/local/test/*`）、不校验密码的 `/auth/local-login`、模拟 DNS 或邮件桩。 |
| `DEPLOYMENT_MODE` | `offline` | 仅当 `APP_ENV=selfhosted` 时生效：允许通过内网主机名或 IP 以普通 HTTP 访问，不再 308 跳转到 HTTPS。 |
| `LOCAL_ACCOUNTS` | `true` | 仅当 `APP_ENV=selfhosted` 时生效：启用本地用户名/密码登录。 |

托管环境（`APP_ENV=staging` 或 `production`）即使误设了 `DEPLOYMENT_MODE` 或 `LOCAL_ACCOUNTS`，也仍然执行 HTTPS 跳转，`/auth/login` 仍然走 OIDC，本地账号接口返回 404。

安全提示：普通 HTTP 不加密传输内容，只适用于受信任的内网。如果内网有 HTTPS 入口，可以不设 `DEPLOYMENT_MODE=offline`，本地账号仍可使用。

## 2. 制作发行包（在联网的构建机上）

    pnpm install --frozen-lockfile
    node scripts/offline/build-offline-release.mjs --out-dir dist/offline --hostname forms.intranet.example --port 8787

生成 `dist/offline/a2aform-offline-<提交前 7 位>/` 和同名 `.tar.gz` 及 `.sha256`。发行包内容：

- `app/worker/`、`app/public/`：构建后的 Worker 和前端静态资源
- `migrations/d1/`：全部 D1 迁移（包括本地账号表 `0006_local_accounts.sql`）
- `seed/demo-seed.sql`：虚构演示机构（青屿科技）的种子数据
- `runtime/node_modules/`：wrangler 与 workerd 及其依赖，目标机器不需要安装任何依赖
- `runtime/node/bin/node`：构建机上的 Node.js 可执行文件（`--no-node` 可不打包，此时目标机器需自备 Node.js 22 或更高版本）
- `install.sh`、`start.sh`、`stop.sh`、`status.sh`、`local-accounts.mjs`
- `wrangler.offline.json`、`RELEASE.json`（核心提交、Worker sha256、平台）

发行包与构建平台绑定（例如 linux-x64），因为其中包含 workerd 的平台二进制文件。请在与目标机器相同系统和架构的机器上构建。

通过 U 盘或其他离线介质把 `.tar.gz` 和 `.sha256` 复制到内网机器，并核对校验和：

    sha256sum -c a2aform-offline-<提交>.tar.gz.sha256

## 3. 在内网机器上安装

    tar -xzf a2aform-offline-<提交>.tar.gz
    cd a2aform-offline-<提交>
    ./install.sh --demo-seed --host forms.intranet.example --host 10.77.0.1

`install.sh` 创建 `data/` 目录，应用迁移，写入演示机构，并把内网主机名或 IP 登记为该机构的有效主机。数据（D1 与 R2）都保存在 `data/` 中，请把它纳入备份。

演示种子只用于试用和验收。正式使用时应由管理员建立自己的机构、成员和表单，本文不展开。

## 4. 创建本地账号

本地账号映射到已有的成员（principal），权限与该成员完全相同。密码至少 12 个字符，只保存 PBKDF2-SHA256（600,000 次迭代）哈希。密码从标准输入读取，不写入命令行参数。

    printf '%s' 'correct horse battery' | node local-accounts.mjs create --tenant t_qingyu --username linxia --principal u_linxia
    printf '%s' 'another long password' | node local-accounts.mjs create --tenant t_qingyu --username hr1 --principal r_hr1

使用系统 Node 时把 `node` 换成 `runtime/node/bin/node`。其他命令：

    node local-accounts.mjs list --tenant t_qingyu
    printf '%s' 'new long password' | node local-accounts.mjs set-password --tenant t_qingyu --username linxia
    node local-accounts.mjs disable --tenant t_qingyu --username linxia   # 同时撤销该成员的现有会话
    node local-accounts.mjs enable  --tenant t_qingyu --username linxia
    node local-accounts.mjs unlock  --tenant t_qingyu --username linxia
    node local-accounts.mjs host --tenant t_qingyu --hostname forms.intranet.example

加上 `--sql` 只输出 SQL，不执行。管理账号时请先停止服务，或确认 wrangler 可以同时访问同一个本地数据库目录。

## 5. 启动、停止与重启

    ./start.sh --host 0.0.0.0 --port 8787
    ./status.sh
    ./stop.sh

重启就是 `./stop.sh && ./start.sh`。数据保存在 `data/`，重启后申请、回执、附件和会话都保留。

## 6. 登录

内网用户打开 `http://forms.intranet.example:8787/f/relocation`，点击登录后进入本地登录页 `/auth/login`。登录页支持 zh-CN、en、ja、es 四种语言（`?lang=` 或浏览器语言）。登录成功后使用现有的服务端会话；在普通 HTTP 下，会话通过不带 `Secure` 属性的 `a2aform_local_session` cookie 保存。

防暴力破解：同一账号连续失败 5 次后锁定 15 分钟；同一客户端地址在 15 分钟内失败 30 次后，该地址的登录被暂停 15 分钟。跨站提交的登录表单会被拒绝。

## 7. 已知限制

- 运行时仍是 wrangler 的本地开发服务器（workerd `--local`），只是随发行包一起提供并固定版本；它不是 systemd 服务，也不会开机自启。
- 普通 HTTP 下 cookie 不加密，依赖内网本身的隔离。
- 本地账号没有自助修改密码和找回密码，需由管理员用 `set-password` 重置。
- 发行包内置 Node.js 与 workerd 的平台二进制文件，只能在相同平台上运行。
