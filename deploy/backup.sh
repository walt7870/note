#!/usr/bin/env bash
# 每日备份（在服务器上由 cron 以 root 执行）：以 note 用户运行 note-server backup（VACUUM INTO 在线备份，
# 与运行中的服务并发安全），压缩后保存在 /var/lib/note/backups/，删除 14 天前的备份。
# 附件按 SHA-256 存放在 /var/lib/note/attachments/，内容不变，建议另行 rsync 到其他机器。
#
# 必须以 note 用户执行 note-server：root 打开数据库会留下 root 属主的 -wal/-shm 文件，导致服务写入失败。
set -euo pipefail

BIN="${NOTE_BIN:-/opt/note/current/bin/note-server}"
DATA_DIR="${NOTE_HOST_DATA_DIR:-/var/lib/note}"
RUN_AS="${NOTE_USER:-note}"
KEEP_DAYS="${NOTE_BACKUP_KEEP_DAYS:-14}"
BACKUP_DIR="$DATA_DIR/backups"
TS="$(date +%Y%m%d-%H%M%S)"
NAME="note-$TS.db"

run_note() {
  if [[ "$(id -un)" == "$RUN_AS" ]]; then
    env NOTE_DATA_DIR="$DATA_DIR" "$@"
  else
    runuser -u "$RUN_AS" -- env NOTE_DATA_DIR="$DATA_DIR" "$@"
  fi
}

[[ -x "$BIN" ]] || { echo "找不到 $BIN" >&2; exit 1; }
run_note mkdir -p "$BACKUP_DIR"
run_note "$BIN" backup "$BACKUP_DIR/$NAME"
run_note gzip -9 "$BACKUP_DIR/$NAME"
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'note-*.db.gz' -mtime +"$KEEP_DAYS" -delete
echo "$(date -Is) 备份完成：$BACKUP_DIR/$NAME.gz"
