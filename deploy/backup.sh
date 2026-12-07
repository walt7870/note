#!/usr/bin/env bash
# 每日备份（在服务器上由 cron 执行）：在 note-server 容器里用 VACUUM INTO 做在线备份，
# 压缩后保存在 /var/lib/note/backups/，删除 14 天前的备份。
# 附件按 SHA-256 存放在 /var/lib/note/attachments/，内容不变，建议另行 rsync 到其他机器。
set -euo pipefail

CONTAINER="${NOTE_CONTAINER:-note-server}"
HOST_DATA_DIR="${NOTE_HOST_DATA_DIR:-/var/lib/note}"
KEEP_DAYS="${NOTE_BACKUP_KEEP_DAYS:-14}"
BACKUP_DIR="$HOST_DATA_DIR/backups"
TS="$(date +%Y%m%d-%H%M%S)"
NAME="note-$TS.db"

mkdir -p "$BACKUP_DIR"
docker exec "$CONTAINER" node src/admin.ts backup "/data/backups/$NAME"
gzip -9 "$BACKUP_DIR/$NAME"
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'note-*.db.gz' -mtime +"$KEEP_DAYS" -delete
echo "$(date -Is) 备份完成：$BACKUP_DIR/$NAME.gz"
