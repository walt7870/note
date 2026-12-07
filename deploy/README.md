# 部署说明

服务部署在 `s jd` 登录的服务器上，沿用该机已有做法：

- 代码：`/opt/note/releases/<时间戳>/{server,web/dist,deploy}`，`/opt/note/current` 指向当前版本，只读挂载到容器 `/app`；
- 数据：`/var/lib/note`（数据库 `note.db`、附件 `attachments/`、备份 `backups/`、签名密钥），挂载到容器 `/data`；
- 容器：`node:24-alpine`，名为 `note-server`，`--restart unless-stopped`，只监听 `127.0.0.1:18940`；
- 入口：openresty 在 `www.niuwancheng.cn` 下反代 `/note/`。

| 文件 | 用途 |
|---|---|
| `deploy.sh` | 本机执行：构建 Web、打包、上传、装依赖、切换版本、健康检查、失败回滚、保留 5 个版本 |
| `openresty-location.conf` | 放到服务器 `/etc/note/openresty-location.conf` |
| `note.env.example` | 服务器 `/etc/note/note.env` 的模板 |
| `backup.sh` | 每日备份，随 release 上传到 `/opt/note/current/deploy/backup.sh` |
| `note-backup.cron` | 放到服务器 `/etc/cron.d/note-backup` |

## 首次部署

以下命令在服务器上以 root 执行（`s jd` 登录后）。

1. 建目录：

   ```bash
   mkdir -p /opt/note/releases /var/lib/note/backups /etc/note
   chmod 700 /var/lib/note /etc/note
   ```

2. 生成密码哈希（在本机仓库里执行，密码从标准输入读入，不进 shell 历史）：

   ```bash
   cd apps/server
   read -rs PW && printf '%s' "$PW" | node src/admin.ts password hash; unset PW
   ```

3. 在服务器上写 `/etc/note/note.env`（参考 `note.env.example`），把上一步输出整行填到 `NOTE_PASSWORD_HASH=` 后面：

   ```bash
   vi /etc/note/note.env
   chmod 600 /etc/note/note.env
   ```

   `HOST=0.0.0.0`、`NOTE_DATA_DIR=/data` 必须保留（`deploy.sh` 启动容器时也会用 `-e` 强制设置这几项）。注意哈希里有 `$`，env 文件里不要加引号，docker 的 `--env-file` 不做变量展开。

4. 放 openresty 配置并在主配置里 include：

   ```bash
   # 本机：把配置传上去
   s jd 'cat > /etc/note/openresty-location.conf' < deploy/openresty-location.conf
   ```

   在 openresty 主配置中 `server_name www.niuwancheng.cn` 的 server 块里（与 `/dsh/` 的 location 并列）加一行：

   ```nginx
   include /etc/note/openresty-location.conf;
   ```

   然后检查并重载（按服务器实际命令，二选一）：

   ```bash
   openresty -t && openresty -s reload
   # 或 nginx -t && nginx -s reload
   ```

5. 本机执行部署：

   ```bash
   deploy/deploy.sh            # 默认用 "s jd"
   deploy/deploy.sh "ssh root@host"   # 其他 ssh 前缀
   REMOTE_SUDO=sudo deploy/deploy.sh  # 远端不是 root 时
   ```

   检查：`curl -s https://www.niuwancheng.cn/note/api/v1/health` 应返回 `{"ok":true,...}`。

6. 创建长期令牌（只显示一次，用本机 `note login` 写入 `~/.config/note/config.json`，权限 600）：

   ```bash
   docker exec note-server node src/admin.ts token create --name agent-read --scopes read,usage
   docker exec note-server node src/admin.ts token list
   docker exec note-server node src/admin.ts token revoke <id>
   ```

7. 装备份 cron：

   ```bash
   s jd 'cat > /etc/cron.d/note-backup && chmod 644 /etc/cron.d/note-backup' < deploy/note-backup.cron
   # 立即试跑一次
   s jd /opt/note/current/deploy/backup.sh
   ```

8. （可选）导入小红书收藏清单：

   ```bash
   s jd 'cat > /var/lib/note/xiaohongshu-favorites.md' < ../xiaohongshu-favorites.md
   s jd docker exec note-server node src/import-xhs.ts /data/xiaohongshu-favorites.md
   ```

   可重复执行，已导入的条目会跳过。

## 日常

- 发布：`deploy/deploy.sh`。健康检查（20 秒内 `/note/api/v1/health`）失败会自动切回上一个 release 并重建容器。
- 手动回滚：`ln -sfn /opt/note/releases/<旧版本> /opt/note/current`，然后删除并按 `deploy.sh` 中同样的 `docker run` 参数重建容器（docker 在创建容器时解析符号链接，只改链接不会生效）。
- 日志：`docker logs --tail 100 note-server`。
- 备份恢复：`gunzip -c /var/lib/note/backups/note-<时间>.db.gz > /tmp/note.db`，停容器，替换 `/var/lib/note/note.db`（同时删掉旧的 `note.db-wal`、`note.db-shm`），再启动容器。
- 附件：`/var/lib/note/attachments/` 按内容哈希存放、只增不改，建议另行 `rsync -a` 到其他机器；数据库备份不含附件。
- 分类服务（默认不启用）：在 `/var/lib/note/classifier.json` 写配置（格式见 `docs/API.md`），密钥写进 `/etc/note/note.env`，然后重新部署或重建容器。
