# 部署说明

服务部署在一台 Linux 服务器上（Ubuntu 22.04 x86_64，内存小），运行 Rust 版 `note-server`（`apps/server`），由 systemd 管理：

- 程序：`/opt/note/releases/<时间戳>/{bin/note-server,web/dist,deploy}`，`/opt/note/current` 指向当前版本；
- 数据：`/var/lib/note`（数据库 `note.db`、附件 `attachments/`、下载目录 `downloads/`、备份 `backups/`、签名密钥），属主 `note:note`，权限 700；
- 服务：`note.service`，以系统用户 `note` 运行，只监听 `127.0.0.1:18940`，日志进 journald；
- 入口：openresty 在 `www.niuwancheng.cn` 下反代 `/note/`。

下文的 `$NOTE_SSH` 指登录服务器的 ssh 命令前缀（例如 `ssh <user>@<部署主机>`）。把它写进 `deploy/local.env`（已被 `.gitignore` 忽略，参考 `deploy/local.env.example`），部署脚本会自动读取；在终端里手工执行下文命令前先 `source deploy/local.env`。

二进制在本机用 `cargo zigbuild` 交叉编译为 musl 静态链接，**不在服务器上编译**，服务器也不需要 Node、Rust 或 docker。

| 文件 | 用途 |
|---|---|
| `deploy.sh` | 本机执行：构建 Web、交叉编译、打包上传、首次迁移、安装 systemd 单元、切换前备份、切换版本、健康检查、失败回滚（必要时恢复切换前的数据库）、保留 5 个版本 |
| `note.service` | systemd 单元，`deploy.sh` 自动安装到 `/etc/systemd/system/note.service` |
| `note.systemd.env` | 随 release 发布，固定 `HOST=127.0.0.1`、`PORT=18940`、`NOTE_DATA_DIR=/var/lib/note`、`WEB_DIST`，覆盖 `note.env` 里的同名项 |
| `note.env.example` | 服务器 `/etc/note/note.env` 的模板（BASE_PATH、公开地址、发信、CORS、分类服务密钥） |
| `set-password.sh` | 本机终端执行：创建或重置管理员（邮箱 + 密码，密码只经标准输入传到远端）；第一个管理员认领单人版的全部数据 |
| `restore-drill.py` | 封存离线备份集并演练恢复，见「备份恢复与离线演练」 |
| `backup.sh` | 每日数据库备份，随服务版本交付 |
| `note-backup.cron` | 放到服务器 `/etc/cron.d/note-backup` |
| `openresty-location.conf` | 放到服务器 `/etc/note/openresty-location.conf` |
| `openresty-sso.conf.example` | 统一账号登录（可选）：独立子域名的 server 块示例 |

## 本机准备

```bash
brew install zig
cargo install cargo-zigbuild
rustup target add x86_64-unknown-linux-musl
```

`deploy.sh` 会检查产物是 x86-64 静态 ELF（约 11 MB）。

## 从 docker 版迁移（服务器上已有 Node 版容器时）

服务器上原来是 `node:24-alpine` 容器 `note-server`，数据在 `/var/lib/note`（容器内 `/data`），`/etc/note/note.env` 里有 `HOST=0.0.0.0`、`NOTE_DATA_DIR=/data`。数据库格式两版完全相同，直接沿用。

迁移不需要手工操作，第一次运行 `deploy/deploy.sh` 时远端脚本会自动：

1. 创建系统用户 `note`（`useradd --system`，无登录 shell）；
2. `docker stop note-server` 停掉旧容器，释放 18940 端口；新服务健康检查通过后才 `docker rm` 删除容器（不删镜像，不动数据）。健康检查失败时停掉 note 服务、重新启动旧容器；
3. `chown -R note:note /var/lib/note`（docker 时代的文件属主是 root）；
4. 安装 `note.service`，`daemon-reload`、`enable`，`systemctl restart note`。

`note.env` 里的 `HOST=0.0.0.0`、`NOTE_DATA_DIR=/data` 不用改：`note.service` 在它之后读取 `note.systemd.env`，覆盖为 `127.0.0.1` 和 `/var/lib/note`。想保持整洁可以手工删掉这两行。签名密钥、令牌都沿用（升级到多用户版后另见下一节）。

迁移前建议先手工备份一次：`$NOTE_SSH 'cp -a /var/lib/note/note.db /root/note-before-rust.db'`（此时旧容器仍在运行，WAL 模式下复制可能缺最近几秒的写入；要求严格时用旧容器的 `docker exec note-server node src/admin.ts backup /data/backups/pre-rust.db`）。

旧 release（`server/` 目录、没有 `bin/note-server`）不会作为回滚目标；它们会按「保留 5 个」规则逐步清理。

## 升级到多用户版（单人版 → 邮箱 + 密码）

多用户版把数据库结构升级到 v3：笔记、知识库、标签、附件、使用登记、令牌、个人模板都加上 `user_id`。升级时现有数据全部**无主**，旧令牌暂时失效，`NOTE_PASSWORD_HASH` 不再用于登录；创建第一个管理员时，无主数据和令牌全部归到他名下，旧令牌随即恢复（scope 不变）。

旧版本的二进制打不开 v3 数据库，所以 `deploy.sh` 在切换前会用当前版本做一次在线备份 `/var/lib/note/backups/pre-deploy-<时间戳>.db`；新版健康检查失败时先直接回滚，仍不健康再恢复这份备份。

步骤（按顺序）：

1. （建议）先手工备份：`$NOTE_SSH /opt/note/current/deploy/backup.sh`。
2. 更新 `/etc/note/note.env`（参考 `note.env.example`）：
   - 加 `NOTE_PUBLIC_URL=https://www.niuwancheng.cn/note/`（邮件里的链接以它开头）；
   - 发信（可选，下一步再配也行）：见下面「发信配置」；
   - `NOTE_PASSWORD_HASH` 先留着也无妨（只会在日志里提示已废弃），确认能用邮箱登录后删除。
3. 本机部署：`deploy/deploy.sh`。日志里会提示「还没有管理员账号」。此时网页登录不可用，旧的 agent 令牌返回 401。
4. 在**本机终端窗口**（不要用 Claude Code 的 `!` 前缀或管道，脚本会拒绝）创建管理员：

   ```bash
   deploy/set-password.sh you@example.com
   ```

   密码输两次、不回显，经 ssh 标准输入交给远端 `note-server user create --email ... --admin`，不出现在任何命令行参数或日志里。输出里有一行「已把单人版遗留的数据归到 you@example.com 名下：知识库 1 个，笔记与目录 314 条，……令牌 1 个……」，核对数量与升级前一致。
5. 用该邮箱登录网页；`note status` 应显示「当前用户：you@example.com」，旧的 agent 令牌恢复可用。
6. 在网页的管理页面或命令行 `note-server invite create` 生成邀请码，发给同事注册。

同一个脚本以后用于**重置**管理员密码（账号已存在时改为 `user set-password`，并吊销该账号所有已登录的网页会话；API 令牌不受影响）。

### 发信配置（PMail）

服务器上已有 PMail，监听 `127.0.0.1` 的 587（STARTTLS）与 465（TLS），发件账号 `noreply@niuwancheng.cn`。

1. 密码写进单独的文件（只有一行），让 `note` 用户可读（`note.env` 本身仍是 600 root）：

   ```bash
   install -m 640 -o root -g note /dev/null /etc/note/smtp-pass
   vi /etc/note/smtp-pass                       # 写入 noreply 邮箱的密码，不要放进 note.env
   chown root:note /etc/note && chmod 750 /etc/note
   ```

2. `note.env` 里打开 `NOTE_SMTP_*` 几行（`HOST=127.0.0.1`、`PORT=587` + `TLS=starttls` 或 `PORT=465` + `TLS=tls`、`USER`、`FROM`、`PASS_FILE=/etc/note/smtp-pass`）。用 IP 连接时证书按 `NOTE_SMTP_TLS_NAME` 校验，填 PMail 证书上的域名；证书确实无法匹配时才设 `NOTE_SMTP_TLS_INSECURE=1`（只限本机回环）。
3. `systemctl restart note`，`journalctl -u note -n 20` 里应有「邮件：SMTP 127.0.0.1:587（STARTTLS），发件人 …」。用网页「忘记密码」给自己发一封试试；发送失败只写日志（`journalctl -u note | grep 发送邮件`），不影响接口返回。

密码文件读不到时新版拒绝启动；`deploy.sh` 在切换前检查 `note` 用户能否读到它，读不到就不切换。不配发信也能用：新注册的用户由管理员 `note-server user verify <邮箱>`（或网页管理页）手动标记验证，找回密码由管理员 `user set-password` 代为重置。

调试时可设 `NOTE_MAIL_LOG=1`：邮件只打印到日志，不真正发送。

### 账号管理命令

都要以 `note` 用户运行并指定数据目录（下面记为 `NS`）：

```bash
NS='runuser -u note -- env NOTE_DATA_DIR=/var/lib/note /opt/note/current/bin/note-server'
$NOTE_SSH "$NS user list"                                     # id、邮箱、角色、状态、是否验证、最近登录
$NOTE_SSH "$NS user set-role <邮箱> admin|member"
$NOTE_SSH "$NS user disable <邮箱>"                          # 立即吊销其全部会话，令牌立即失效
$NOTE_SSH "$NS user enable <邮箱>"
$NOTE_SSH "$NS user verify <邮箱>"                           # 未配发信时手动验证
$NOTE_SSH "$NS invite create --max-uses 5 --days 7"          # 打印邀请码与注册链接
$NOTE_SSH "$NS invite list"; $NOTE_SSH "$NS invite revoke <id>"
$NOTE_SSH "$NS settings set registration invite|open|closed"
$NOTE_SSH "$NS settings set site-name 笔记"
```

创建用户、重置密码需要输入密码，用 `deploy/set-password.sh`（管理员），或在服务器终端里交互运行 `$NS user create --email <邮箱>` / `$NS user set-password <邮箱>`（会提示输入两次）；不要把密码写在命令行里。

## 首次部署（全新服务器）

以下命令在服务器上以 root 执行（登录服务器后，登录 shell 是 zsh，下面的命令在 zsh 里同样可用）。

1. 建目录：

   ```bash
   mkdir -p /opt/note/releases /etc/note
   chmod 700 /etc/note
   ```

   `/var/lib/note` 由 `deploy.sh`（以及 systemd 的 `StateDirectory=note`）创建并设为 `note:note`。

2. 写 `/etc/note/note.env`（参考 `note.env.example`），权限 600。发信见上面「发信配置」。

   密钥箱的加密密钥不用手工生成：服务第一次启动时，在数据目录下生成 `/var/lib/note/vault-key`（属主 note、权限 600），日志里会写「已生成密钥箱密钥」。每日备份只备份数据库、不含这个文件，**部署后要把它单独离线备份一次，丢了已保存的密码就解不开**（不要打印、贴进聊天或仓库）。库里已有加密数据而密钥文件缺失或不匹配时，服务拒绝启动，不会用新密钥覆盖；迁移服务器时连同这个文件一起搬。

   公开分享链接的前缀用 `NOTE_SHARE_URL`（不设时用 `NOTE_PUBLIC_URL`），必须是**不需要登录就能打开**的网页地址。

   安装 HEIC/AVIF 转换器（可选，iPhone 照片需要）：`apt install libheif-examples`。服务启动时自动查找 `/usr/bin/heif-convert`，日志里会写「图片：HEIC/AVIF 转换器 …」。

3. 放 openresty 配置并在主配置里 include：

   ```bash
   # 本机：把配置传上去
   $NOTE_SSH 'cat > /etc/note/openresty-location.conf' < deploy/openresty-location.conf
   ```

   改主配置前先备份，然后在 `server_name www.niuwancheng.cn` 的 server 块里（与 `/dsh/` 的 location 并列）加一行：

   ```bash
   P=/usr/local/openresty/nginx
   cp -a $P/conf/nginx.conf $P/conf/nginx.conf.bak-note-$(date +%Y%m%d-%H%M%S)
   vi $P/conf/nginx.conf
   ```

   ```nginx
   include /etc/note/openresty-location.conf;
   ```

   然后按下面「openresty 检查与重载」检查并重载。

4. 本机执行部署：

   ```bash
   deploy/deploy.sh                          # ssh 前缀取 NOTE_SSH（deploy/local.env）
   deploy/deploy.sh "ssh <user>@<部署主机>"   # 临时指定其他 ssh 前缀
   REMOTE_SUDO=sudo deploy/deploy.sh    # 远端不是 root 时
   ```

   检查：`curl -s https://www.niuwancheng.cn/note/api/v1/health` 应返回 `{"ok":true,...}`。

5. 创建管理员（本机**终端窗口**执行；邮箱、密码在本机输入，经 ssh 标准输入交给远端 `note-server user create --admin`，不出现在命令行参数和日志里）：

   ```bash
   deploy/set-password.sh you@example.com
   ```

6. 创建长期令牌：登录网页，在「设置 → API 令牌」新建（只显示一次），用本机 `note login` 写入 `~/.config/note/config.json`。也可以在服务器上为指定用户签发。管理命令必须以 `note` 用户运行，并指定数据目录：

   ```bash
   $NOTE_SSH 'runuser -u note -- env NOTE_DATA_DIR=/var/lib/note /opt/note/current/bin/note-server token create --user you@example.com --name agent-read --scopes read,usage'
   $NOTE_SSH 'runuser -u note -- env NOTE_DATA_DIR=/var/lib/note /opt/note/current/bin/note-server token list'
   $NOTE_SSH 'runuser -u note -- env NOTE_DATA_DIR=/var/lib/note /opt/note/current/bin/note-server token revoke <id>'
   ```

   不要以 root 直接运行 `note-server` 打开数据库：会产生 root 属主的 `note.db-wal`/`note.db-shm`，服务随后写入失败（下次部署会自动改回属主，或手工 `chown -R note:note /var/lib/note`）。

7. 装备份 cron：

   ```bash
   $NOTE_SSH 'cat > /etc/cron.d/note-backup && chmod 644 /etc/cron.d/note-backup' < deploy/note-backup.cron
   # 立即试跑一次
   $NOTE_SSH /opt/note/current/deploy/backup.sh
   ```

8. （可选）导入小红书收藏清单：

   ```bash
   $NOTE_SSH 'cat > /var/lib/note/xiaohongshu-favorites.md && chown note:note /var/lib/note/xiaohongshu-favorites.md' < ../xiaohongshu-favorites.md
   $NOTE_SSH 'runuser -u note -- env NOTE_DATA_DIR=/var/lib/note /opt/note/current/bin/note-server import-xhs /var/lib/note/xiaohongshu-favorites.md --user you@example.com'
   ```

   导入到指定用户名下；可重复执行，已导入的条目会跳过。

## 升级到带密钥箱和通用分享的版本（2026-12-22）

已有服务器按「日常」部署即可，另外注意：

- `note.env` 加 `NOTE_SHARE_URL=https://www.niuwancheng.cn/note/`（`note.niuwancheng.cn` 整域走统一登录，外人打不开）。
- 首次启动自动生成 `/var/lib/note/vault-key`，部署后离线备份一次。
- 数据库迁移会把旧的 `requirement_shares` 合并进新表 `shares` 后删除旧表。回退到旧版本时要同时恢复部署前的数据库备份。

## openresty 检查与重载

如果服务器通过 systemd 覆盖配置让 `openresty.service` 运行另一份 nginx 二进制，检查配置时要用实际运行的那份（可查 `/proc/$(systemctl show -p MainPID --value openresty)/exe`），不要用 `openresty -t`、`nginx -s reload`。

```bash
# 检查配置
B=<实际运行的 nginx 二进制>; P=/usr/local/openresty/nginx; $B -p $P/ -c $P/conf/nginx.conf -e $P/logs/error.log -g "pid $P/logs/nginx.pid;" -t
# 检查通过后重载
systemctl reload openresty
```

改主配置 `/usr/local/openresty/nginx/conf/nginx.conf` 前先备份为 `nginx.conf.bak-note-<时间>`（见首次部署第 3 步）。只改 `/etc/note/openresty-location.conf` 时同样先检查再重载。

## 统一账号登录（可选，ai-native-id linked 模式）

给网页登录页加一个「使用统一账号登录」入口。原有邮箱口令登录、会话令牌、API 令牌（MCP、命令行、移动端）完全不变。

原理：独立子域名（例如 `note.niuwancheng.cn`；旧的 `note-sso.niuwancheng.cn` 只做 301）上的 openresty 对 `/note/api/v1/auth/sso` 用 `auth_request` 强制登录，并注入 `X-Auth-User` / `X-Auth-Tenant` / `X-Auth-Role` / `X-Auth-Name` 再反代给 note-server。服务只在这一个路由、且连接来自回环地址（本机反代）时读取这些头，按 `(tenant, user)` 查 `sso_identities` 映射到已有账号，签发与邮箱登录相同的 session 令牌，再 303 跳到 `next`（只允许 `/note/` 开头的站内路径，其余回 `/note/`）。令牌经一个 2 分钟有效的 `note_sso` cookie 交给网页（网页启动时取走并删除），所以不会出现在 URL 里。**不自动建号**：没有映射的统一账号得到 403 提示。

运维步骤：

1. 在统一子域名上按 `openresty-sso.conf.example` 配 server 块（证书、`auth_request` 校验地址按身份服务实际部署改），并确认 `/etc/note/openresty-location.conf` 已更新为本版（它会置空四个 `X-Auth-*` 头，并在主站上拒绝 `/note/api/v1/auth/sso`），按上面「openresty 检查与重载」检查并重载。
2. `/etc/note/note.env` 加 `NOTE_SSO_URL=https://<统一子域名>/note/api/v1/auth/sso?next=%2Fnote%2F`，`systemctl restart note`。不设置则登录页没有这个按钮（接口仍在，但没有映射、也不会被主站访问到）。
3. 关联账号（服务器上以 `note` 用户执行，邮箱必须是已有账号）：

   ```bash
   set -a; . /etc/note/note.env; set +a
   runuser -u note -- /opt/note/current/bin/note-server sso-link <tenant> <ext_user> <邮箱>
   runuser -u note -- /opt/note/current/bin/note-server sso-unlink <tenant> <ext_user>
   ```

   重复执行 `sso-link` 是改绑；停用账号（`user disable`）后统一登录同样返回 403。
4. 安全前提：note-server 只监听 `127.0.0.1`；任何能以本机回环地址访问 18940 端口的进程都能伪造身份头，所以不要在该机器上给不受信任的程序开放本地访问，也不要把 `/note/api/v1/auth/sso` 经任何不置空 `X-Auth-*` 的反代暴露出去。

## 个人 Flow 消息（可选）

默认关闭。先完成统一账号绑定，再在 Note 服务端配置以下环境变量。

| 变量 | 取值 |
| --- | --- |
| `NOTE_FLOW_IM_ORIGIN` | 个人 Flow 的 HTTPS 源，仅协议、域名和可选端口 |
| `NOTE_FLOW_IM_CALLBACK_ORIGIN` | 用户浏览器访问 Note 的 HTTPS 源，服务端自动追加站点路径与 `/api/v1/messages/callback` |
| `NOTE_FLOW_IM_TENANT` | Note 中已绑定的个人统一登录租户键 |
| `NOTE_FLOW_IM_SOCKET` | 可选，个人 Flow 站内投递服务的 Unix 套接字。启用后，主服务需允许发送，本机服务还需通过同一成员授权核验并声明仅站内投递能力。发送失败时不转发到其他渠道 |
| `NOTE_FLOW_IM_ACCOUNTS` | 可选，外部用户 ID 到 Flow 成员 ID 的 JSON 字典。设置后仅允许字典中的账号。省略时两个 ID 必须相同 |

在个人 Flow 的 `FLOW_OAUTH_WEB_HOSTS` 中加入 Note 回调主机名。用户在「消息」里通过 OAuth 和 PKCE 授权 Flow，Note 核对成员身份后仅开放消息接口。每个登录会话独立授权，令牌保存在单个服务进程内，重启或连续 12 小时无消息接口请求后需重新连接。多实例部署需将回调和该会话的请求路由到同一进程。

启用发送要求个人 Flow 的 `message_send` 支持布尔参数 `inbox_only` 并保证只写站内会话。缺少该能力时只能查看和标记已读。附件使用短期签名地址，存储服务需允许网页与移动端来源的跨域 PUT 和 GET。首次验收可用「发给自己」核对会话、附件、转存和断开授权。

## 安卓界面热更新包

`deploy.sh` 每次都会把 Web 构建打成 `web/dist/app-update/bundle-<id>.zip` 和 `bundle.json`，随发布目录一起原子切换，线上地址 `/note/app-update/bundle.json`（不缓存）。安卓壳 0.4.0 起据此在后台更新界面，坏包会自动回滚。所以**部署 Web 就等于给所有安卓客户端推送界面**，部署前先在浏览器里确认能正常打开。

## 客户端下载目录

`https://www.niuwancheng.cn/note/download/` 公开访问，文件放在服务器 `/var/lib/note/downloads/`（不在 release 里，重新部署不会冲掉），由 note-server 直接提供，已被现有 `/note/` 反代覆盖，不用改 openresty。

```bash
# 上传安装包与发布页（文件名带版本号的安装包会被长缓存，不要覆盖同名文件）
$NOTE_SSH 'cat > /var/lib/note/downloads/note-1.2.0.apk' < note-1.2.0.apk
$NOTE_SSH 'cat > /var/lib/note/downloads/manifest.json' < manifest.json
$NOTE_SSH 'cat > /var/lib/note/downloads/index.html' < index.html
$NOTE_SSH 'chown -R note:note /var/lib/note/downloads'
```

`manifest.json` 里给每个文件写 `display_name`，下载时作为中文文件名：`{"files":[{"file":"note-1.2.0.apk","display_name":"笔记 1.2.0.apk"}]}`。缓存、MIME、断点续传等规则见 `docs/API.md`「实现补充（Rust 服务端）」。

## 日常

- 发布：`deploy/deploy.sh`。切换前做一次在线备份 `backups/pre-deploy-<时间戳>.db`（保留最近 3 份）；健康检查（20 秒内 `/note/api/v1/health`）失败会自动切回上一个 release（连同其单元文件）并重启服务，仍不健康时把数据库恢复为切换前的备份（失败的数据库改名为 `note.db.failed-<时间戳>` 保留）。
- 手动回滚：`ln -sfn /opt/note/releases/<旧版本> /opt/note/current && systemctl restart note`。跨越数据库结构升级（如多用户版 → 单人版）时，旧版本会拒绝打开新结构的数据库，需要先按下面「备份恢复」换回 `pre-deploy-*.db`（升级后的新数据会丢失）。
- 忘记管理员密码：本机终端运行 `deploy/set-password.sh <邮箱>`。
- 状态与日志：`systemctl status note`、`journalctl -u note -n 100 --no-pager`；调试时在 `note.env` 设 `NOTE_LOG=debug` 后重启。
- 改 `note.env` 后：`systemctl restart note`。
- 备份恢复见下方「备份恢复与离线演练」。调整单文件上限时，保持上传接口与反向代理请求体上限一致。
- 图片处理：上传后由 `note-server media-process` 子进程处理，处理中的临时文件在 `/var/lib/note/tmp/media-*`（启动时清理）。升级前上传的图片在启动后由后台补处理，日志里有「补处理图片：完成 N 张」。
- 分类服务（默认不启用）：在 `/var/lib/note/classifier.json` 写配置（格式见 `docs/API.md`，`chown note:note`），密钥写进 `/etc/note/note.env`，然后 `systemctl restart note`。
- 内存：服务常驻约 10–20 MB；图片处理子进程同一时间一个，最多约 260 MB。单元设了 `MemoryMax=640M`。

## 备份恢复与离线演练

`backup.sh` 以服务用户运行 `note-server backup`，通过 SQLite 的 `VACUUM INTO` 拍摄一致快照，再用 gzip 压缩和自检。默认清理超过 14 天的同类数据库备份。它只覆盖数据库。部署前的数据库快照同样只有数据库。直接复制运行中的主库可能漏掉 WAL 中的提交。

### 准备一个恢复点

用独立的离线目录保存同一恢复点的材料。写入期间若会删除或移动文件，应在快照窗口暂停相关写入，或保留对象版本和磁盘快照，直到清单校验通过。数据库中的引用决定需要保留哪些对象。删除旧对象版本前，确认所有仍保留的恢复点都能读到对应版本。

| 材料 | 备份集内的相对布局与恢复方式 |
|---|---|
| 数据库 | 将选中的每日压缩包复制为 `note.db.gz`。恢复前先解压至新的数据目录，沿用服务用户及私有权限。 |
| 图片附件 | 同步完整 `attachments/`，含显示图、原图、缩略图和预览图，保留摘要前两位子目录及摘要文件名。 |
| 本地文件 | 按原结构保存 `files/<object_key>`。恢复时连同目录复制回数据目录。临时上传目录可重建。 |
| 对象存储及私有节点 | 分别导出每个后端的对象内容至 `objects/<backend>/<object_key>`。默认对象后端名为 `s3`，私有节点用配置中的标识。导出时剥离桶和配置前缀。实际恢复时按原后端映射将对象写回相应桶和前缀，保持对象键不变。仅有数据库记录无法恢复内容。 |
| 服务配置 | 准备 `config/note.env` 及实际使用的节点配置、分类配置、服务单元及覆盖项、网关配置和外部秘密文件的受保护副本。保留原相对布局和还原映射。恢复时核实引用路径、属主与权限。演练只校验配置文件完整性，配置内容不会被执行。 |
| 业务签名密钥 | 在独立保管的密钥目录中准备 `signing-secret`。若通过 `NOTE_SIGNING_SECRET` 覆盖，需保存当时实际生效的值并按原优先级还原，否则旧签名链接失效。 |
| 密钥箱与分享加密密钥 | 在同一独立密钥目录保存 `vault-key`，来源为 `NOTE_VAULT_KEY_FILE` 指定的文件或数据目录的默认文件。首次启动前恢复原文件，权限 600。服务启动时会核对库中已有的密钥校验值。 |
| 程序及发布资源 | 保留匹配的程序、网页、下载目录和独立发布签名材料。发布资源另行还原，应用数据演练不校验客户端安装包。 |

数据库、配置和密钥均含敏感信息。备份集和密钥分开加密保管，限制读取权限。配置中若内嵌密钥，按密钥材料保护。使用离线副本中的普通文件，展开符号链接后再封存。将配置文件清单与实际部署逐项对照，封存工具只能检测封存时已提供的额外配置。

### 存储页的备份状态

管理员在「存储」和「存储管理」查看最近一次数据库快照与整套恢复演练。每日任务在数据目录的 `backups/snapshot.json` 原子更新执行时间和成败，超过 36 小时的成功记录会提示超时。整套离线演练使用 `check` 时可加 `--report "$REPORT"`，指定一个新文件。报告仅含时间、成败和成功时的抽样数量、位置数、迁移版本。无论演练成败，确认报告属于本实例后，由运维将其以服务用户可读权限原子替换到数据目录的 `backups/restore-check.json`。未提供、损坏或不可读时显示暂无报告。原始清单、密钥和日志留在备份环境。

### 封存和演练

准备带 SQLite FTS5 的 Python 3.9+ 和可在演练机器运行的目标版本 `note-server`。以下变量分别指向离线备份集、独立密钥目录和目标程序。两步都会使用全新的临时目录，预留足够空间容纳解压的数据库、图片与全部文件内容。

```bash
python3 deploy/restore-drill.py seal "$NOTE_BUNDLE" --keys "$NOTE_KEYS"
python3 deploy/restore-drill.py check "$NOTE_BUNDLE" --keys "$NOTE_KEYS" --bin "$NOTE_BIN"
```

1. 在备份制成时运行一次 `seal`。程序检查数据库与全部已完成文件、图片及派生图的内容，写入私有 `manifest.json`，拒绝覆盖已有清单。清单包含数据库版本、笔记数（排除文件夹，含回收站）、附件数、已完成文件数，以及数据库、配置和密钥的摘要。把清单和该次备份一同保管，另存可信副本。
2. 在隔离机器上运行 `check`。程序只读备份集，拒绝缺件、摘要或数量不符、外键异常和过旧的目标程序。支持具备文件表的 v6 及以上快照。使用目标二进制初始化独立空库，取得预期迁移版本，再启动恢复副本。启动前后执行 `quick_check`、外键和记录数检查。
3. 服务只监听系统分配的回环地址。演练副本禁用积压的外链抓取、图片补处理和对象清理，清除旧令牌，将各位置的文件映射到独立的本地副本。通过实际 HTTP 接口抽验附件及各后端文件的 SHA-256，默认各取最多 3 条，可用 `--samples` 调整。全量内容校验与下载抽验分别执行。演练范围不含线上桶连通性、外部授权、发信和网关。
4. 成功退出码为 0。失败时保留备份集，报告失败环节并返回非零。程序退出时停止自己的服务并清除本次临时目录。合成数据回归可运行 `python3 deploy/test-restore-drill.py "$NOTE_BIN"`。

### 实际恢复顺序

先保留故障现场及回退副本，再停止写入和服务。在全新目录还原数据库、附件、本地文件和密钥，单独恢复对象存储及节点配置，核实旧对象版本与数据库引用匹配。禁止混入旧库的 WAL 或 SHM。使用恢复点原始数据库，演练中的本地映射只用于验证。按原布局还原配置和程序，确认属主、访问权限及密钥引用，再启动服务并复核健康状态、笔记数、下载及分享链接。验证通过后开放写入。

## 加固说明

`note.service` 以专用用户 `note` 运行（不用 `DynamicUser`，因为 cron 备份和管理命令要以同一 uid 访问数据库），并启用 `NoNewPrivileges`、`ProtectSystem=strict`（只有 `/var/lib/note` 可写）、`ProtectHome`、`PrivateTmp`、`PrivateDevices`、空的 `CapabilityBoundingSet`、系统调用过滤等。来源补全和分类服务需要访问外网，所以没有限制网络；SSRF 由程序自身防护（DNS 解析后拒绝内网、回环、链路本地等地址，逐跳校验重定向）。
