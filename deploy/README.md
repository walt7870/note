# 部署说明

服务部署在 `s jd` 登录的服务器上（Ubuntu 22.04 x86_64，内存小），运行 Rust 版 `note-server`（`apps/server`），由 systemd 管理：

- 程序：`/opt/note/releases/<时间戳>/{bin/note-server,web/dist,deploy}`，`/opt/note/current` 指向当前版本；
- 数据：`/var/lib/note`（数据库 `note.db`、附件 `attachments/`、下载目录 `downloads/`、备份 `backups/`、签名密钥），属主 `note:note`，权限 700；
- 服务：`note.service`，以系统用户 `note` 运行，只监听 `127.0.0.1:18940`，日志进 journald；
- 入口：openresty 在 `www.niuwancheng.cn` 下反代 `/note/`。

二进制在本机用 `cargo zigbuild` 交叉编译为 musl 静态链接，**不在服务器上编译**，服务器也不需要 Node、Rust 或 docker。

| 文件 | 用途 |
|---|---|
| `deploy.sh` | 本机执行：构建 Web、交叉编译、打包上传、首次迁移、安装 systemd 单元、切换版本、健康检查、失败回滚、保留 5 个版本 |
| `note.service` | systemd 单元，`deploy.sh` 自动安装到 `/etc/systemd/system/note.service` |
| `note.systemd.env` | 随 release 发布，固定 `HOST=127.0.0.1`、`PORT=18940`、`NOTE_DATA_DIR=/var/lib/note`、`WEB_DIST`，覆盖 `note.env` 里的同名项 |
| `note.env.example` | 服务器 `/etc/note/note.env` 的模板（密码哈希、BASE_PATH、CORS、分类服务密钥） |
| `set-password.sh` | 本机执行：本地哈希密码，写入远端 `note.env` 并重启服务 |
| `backup.sh` | 每日备份，随 release 上传到 `/opt/note/current/deploy/backup.sh` |
| `note-backup.cron` | 放到服务器 `/etc/cron.d/note-backup` |
| `openresty-location.conf` | 放到服务器 `/etc/note/openresty-location.conf` |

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

`note.env` 里的 `HOST=0.0.0.0`、`NOTE_DATA_DIR=/data` 不用改：`note.service` 在它之后读取 `note.systemd.env`，覆盖为 `127.0.0.1` 和 `/var/lib/note`。想保持整洁可以手工删掉这两行。密码哈希、签名密钥、令牌都沿用，已登录的客户端不受影响。

迁移前建议先手工备份一次：`s jd 'cp -a /var/lib/note/note.db /root/note-before-rust.db'`（此时旧容器仍在运行，WAL 模式下复制可能缺最近几秒的写入；要求严格时用旧容器的 `docker exec note-server node src/admin.ts backup /data/backups/pre-rust.db`）。

旧 release（`server/` 目录、没有 `bin/note-server`）不会作为回滚目标；它们会按「保留 5 个」规则逐步清理。

## 首次部署（全新服务器）

以下命令在服务器上以 root 执行（`s jd` 登录后，登录 shell 是 zsh，下面的命令在 zsh 里同样可用）。

1. 建目录：

   ```bash
   mkdir -p /opt/note/releases /etc/note
   chmod 700 /etc/note
   ```

   `/var/lib/note` 由 `deploy.sh`（以及 systemd 的 `StateDirectory=note`）创建并设为 `note:note`。

2. 写 `/etc/note/note.env`（参考 `note.env.example`），权限 600。密码用本机脚本写入（见第 5 步），不必手工粘贴。

3. 放 openresty 配置并在主配置里 include：

   ```bash
   # 本机：把配置传上去
   s jd 'cat > /etc/note/openresty-location.conf' < deploy/openresty-location.conf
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
   deploy/deploy.sh                     # 默认用 "s jd"
   deploy/deploy.sh "ssh root@host"     # 其他 ssh 前缀
   REMOTE_SUDO=sudo deploy/deploy.sh    # 远端不是 root 时
   ```

   检查：`curl -s https://www.niuwancheng.cn/note/api/v1/health` 应返回 `{"ok":true,...}`。

5. 设置 Web 登录密码（本机执行；密码在本机输入并用 `note-server password hash` 哈希，服务器只收到哈希，写入 `note.env` 后自动 `systemctl restart note`，并核对进程实际读到的哈希）：

   ```bash
   deploy/set-password.sh
   ```

   本机没有编译好的 `apps/server/target/release/note-server` 时会用 `cargo run --release` 现编。

6. 创建长期令牌（只显示一次，用本机 `note login` 写入 `~/.config/note/config.json`）。管理命令必须以 `note` 用户运行，并指定数据目录：

   ```bash
   s jd 'runuser -u note -- env NOTE_DATA_DIR=/var/lib/note /opt/note/current/bin/note-server token create --name agent-read --scopes read,usage'
   s jd 'runuser -u note -- env NOTE_DATA_DIR=/var/lib/note /opt/note/current/bin/note-server token list'
   s jd 'runuser -u note -- env NOTE_DATA_DIR=/var/lib/note /opt/note/current/bin/note-server token revoke <id>'
   ```

   不要以 root 直接运行 `note-server` 打开数据库：会产生 root 属主的 `note.db-wal`/`note.db-shm`，服务随后写入失败（下次部署会自动改回属主，或手工 `chown -R note:note /var/lib/note`）。

7. 装备份 cron：

   ```bash
   s jd 'cat > /etc/cron.d/note-backup && chmod 644 /etc/cron.d/note-backup' < deploy/note-backup.cron
   # 立即试跑一次
   s jd /opt/note/current/deploy/backup.sh
   ```

8. （可选）导入小红书收藏清单：

   ```bash
   s jd 'cat > /var/lib/note/xiaohongshu-favorites.md && chown note:note /var/lib/note/xiaohongshu-favorites.md' < ../xiaohongshu-favorites.md
   s jd 'runuser -u note -- env NOTE_DATA_DIR=/var/lib/note /opt/note/current/bin/note-server import-xhs /var/lib/note/xiaohongshu-favorites.md'
   ```

   可重复执行，已导入的条目会跳过。

## openresty 检查与重载

服务器实际运行的是 `/opt/nginx-upstream/1.31.9/sbin/nginx`，由 systemd 的 `openresty.service`（覆盖配置）启动。不要用 `openresty -t`、`nginx -s reload`。

```bash
# 检查配置
B=/opt/nginx-upstream/1.31.9/sbin/nginx; P=/usr/local/openresty/nginx; $B -p $P/ -c $P/conf/nginx.conf -e $P/logs/error.log -g "pid $P/logs/nginx.pid;" -t
# 检查通过后重载
systemctl reload openresty
```

改主配置 `/usr/local/openresty/nginx/conf/nginx.conf` 前先备份为 `nginx.conf.bak-note-<时间>`（见首次部署第 3 步）。只改 `/etc/note/openresty-location.conf` 时同样先检查再重载。

## 客户端下载目录

`https://www.niuwancheng.cn/note/download/` 公开访问，文件放在服务器 `/var/lib/note/downloads/`（不在 release 里，重新部署不会冲掉），由 note-server 直接提供，已被现有 `/note/` 反代覆盖，不用改 openresty。

```bash
# 上传安装包与发布页（文件名带版本号的安装包会被长缓存，不要覆盖同名文件）
s jd 'cat > /var/lib/note/downloads/note-1.2.0.apk' < note-1.2.0.apk
s jd 'cat > /var/lib/note/downloads/manifest.json' < manifest.json
s jd 'cat > /var/lib/note/downloads/index.html' < index.html
s jd 'chown -R note:note /var/lib/note/downloads'
```

`manifest.json` 里给每个文件写 `display_name`，下载时作为中文文件名：`{"files":[{"file":"note-1.2.0.apk","display_name":"笔记 1.2.0.apk"}]}`。缓存、MIME、断点续传等规则见 `docs/API.md`「实现补充（Rust 服务端）」。

## 日常

- 发布：`deploy/deploy.sh`。健康检查（20 秒内 `/note/api/v1/health`）失败会自动切回上一个 release（连同其单元文件）并重启服务。
- 手动回滚：`ln -sfn /opt/note/releases/<旧版本> /opt/note/current && systemctl restart note`。
- 状态与日志：`systemctl status note`、`journalctl -u note -n 100 --no-pager`；调试时在 `note.env` 设 `NOTE_LOG=debug` 后重启。
- 改 `note.env` 后：`systemctl restart note`。
- 备份恢复：`gunzip -c /var/lib/note/backups/note-<时间>.db.gz > /tmp/note.db`，`systemctl stop note`，替换 `/var/lib/note/note.db`（同时删掉旧的 `note.db-wal`、`note.db-shm`），`chown note:note /var/lib/note/note.db`，`systemctl start note`。
- 附件：`/var/lib/note/attachments/` 按内容哈希存放、只增不改，建议另行 `rsync -a` 到其他机器；数据库备份不含附件。
- 分类服务（默认不启用）：在 `/var/lib/note/classifier.json` 写配置（格式见 `docs/API.md`，`chown note:note`），密钥写进 `/etc/note/note.env`，然后 `systemctl restart note`。
- 内存：服务常驻约 10–20 MB；单元设了 `MemoryMax=256M`。

## 加固说明

`note.service` 以专用用户 `note` 运行（不用 `DynamicUser`，因为 cron 备份和管理命令要以同一 uid 访问数据库），并启用 `NoNewPrivileges`、`ProtectSystem=strict`（只有 `/var/lib/note` 可写）、`ProtectHome`、`PrivateTmp`、`PrivateDevices`、空的 `CapabilityBoundingSet`、系统调用过滤等。来源补全和分类服务需要访问外网，所以没有限制网络；SSRF 由程序自身防护（DNS 解析后拒绝内网、回环、链路本地等地址，逐跳校验重定向）。
