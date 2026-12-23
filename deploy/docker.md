# 用容器部署

除了 [`deploy/README.md`](README.md) 里的 systemd 部署，也可以用容器运行笔记服务。仓库根目录的 [`Dockerfile`](../Dockerfile) 一次构建出 Web 界面和服务端，[`compose.yaml`](../compose.yaml) 把数据放在宿主机的映射目录里。两种方式的数据目录格式完全相同，可以互相迁移。

English: [docker.en.md](docker.en.md)

## 快速开始

需要 Docker 24 以上和 Compose v2。

```bash
git clone https://github.com/walt7870/note.git && cd note
mkdir -p data
sudo chown 10001:10001 data        # Linux：容器内以 uid/gid 10001 运行，需要能写数据目录；macOS / Windows 的 Docker Desktop 可省略
docker compose up -d --build
curl -fsS http://127.0.0.1:18940/api/v1/health
```

浏览器打开 `http://127.0.0.1:18940/`。首次构建要下载 Node 与 Rust 依赖并编译，约 5–15 分钟，之后改代码重建会复用依赖缓存。

## 创建第一个管理员

密码从终端读取两次，不回显，不出现在命令行参数和日志里：

```bash
docker compose exec -it note note-server user create --email you@example.com --admin
```

其他账号管理命令同样在容器里执行，例如：

```bash
docker compose exec note note-server invite create --max-uses 5 --days 7   # 生成邀请码
docker compose exec note note-server settings set registration invite      # 注册方式：invite | open | closed
docker compose exec note note-server help                                  # 全部命令
```

## 数据目录

`./data`（可用 `.env` 里的 `NOTE_DATA` 改到别处）映射为容器里的 `/data`，服务的全部状态都在这里：

| 内容 | 说明 |
|---|---|
| `note.db` 及 `-wal`、`-shm` | 数据库（SQLite，WAL 模式） |
| `attachments/`、`files/` | 图片与「文件」（用 S3 时新文件不在这里） |
| `vault-key` | 密钥箱加密密钥，首次启动自动生成。**丢失后密钥箱无法解密**，请单独离线备份，不要和数据库备份放在一起 |
| `signing-secret` 等 | 签名密钥，首次启动自动生成 |
| `backups/` | 用下面的命令手工备份时的推荐位置 |

镜像以非 root 用户运行，根文件系统只读，只有 `/data` 和 `/tmp` 可写。

## 配置

全部可选。复制 [`docker.env.example`](docker.env.example) 为仓库根目录的 `.env`（已被 git 忽略），按需填写公开地址、发信、S3 等，然后 `docker compose up -d` 生效。完整配置项见 [`note.env.example`](note.env.example)。

- 密码类配置（发信密码、S3 私密密钥）放在数据目录里的单独文件，例如 `/data/smtp-pass`，权限 600、属主 10001。
- 部署在子路径（如 `https://example.com/note/`）时设 `BASE_PATH=/note`，健康检查会自动跟随。
- `HOST`、`PORT`、`NOTE_DATA_DIR`、`WEB_DIST` 由镜像固定，不要在 `.env` 里改。

## 反向代理

compose 默认只监听 `127.0.0.1:18940`，由 nginx、Caddy 等终结 HTTPS。nginx 示例：

```nginx
location / {
    proxy_pass http://127.0.0.1:18940;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 20m;
}
# 「文件」上传单独放大，与 NOTE_FILES_MAX_MB 保持一致
location /api/v1/files/upload {
    proxy_pass http://127.0.0.1:18940;
    proxy_request_buffering off;
    client_max_body_size 1024m;
}
```

子路径部署可参考 [`openresty-location.conf`](openresty-location.conf)。

## 「文件」使用 S3 兼容存储

默认存在数据目录里。改用 MinIO、RustFS 等 S3 兼容存储时，在 `.env` 里填 `NOTE_FILES_BACKEND=s3` 及 `NOTE_S3_*`（见 `docker.env.example`），先检查再重启：

```bash
docker compose run --rm note files check-s3
docker compose up -d
```

存储和笔记服务在同一台机器、桶不对外开放时，设 `NOTE_S3_DOWNLOAD=proxy`，由服务转发下载。切换只影响新文件，已有文件仍从原位置读取。

## 备份

```bash
docker compose exec note note-server backup /data/backups/note-$(date +%F).db   # 在线备份数据库，不停服务
```

数据库备份不含图片和文件本身，需要时另外 `rsync -a data/` 到别处（`vault-key` 单独保存）。

## 升级与回退

```bash
docker compose exec note note-server backup /data/backups/pre-upgrade-$(date +%F-%H%M).db
git pull
docker compose up -d --build
```

启动时自动迁移数据库结构。回退到旧版本时要把升级前的数据库备份一起恢复：新版本可能已经改过表结构，旧版本读不了。

## 从 systemd 部署迁移

1. `systemctl stop note`，在线备份或直接复制 `/var/lib/note` 的全部内容到新的数据目录；
2. `chown -R 10001:10001 <数据目录>`；
3. 把 `/etc/note/note.env` 里需要的项（公开地址、发信、S3 等）搬到 `.env`，密码文件放进数据目录并改路径；
4. `docker compose up -d`，确认健康检查通过、能登录、密钥箱能显示原文后，再停用旧服务。
