#!/usr/bin/env bash
# 每日备份（在服务器上由 cron 以 root 执行）：以 note 用户运行 note-server backup（VACUUM INTO 在线备份，
# 与运行中的服务并发安全），压缩后保存在 /var/lib/note/backups/，删除 14 天前的备份。
# 仅生成数据库快照。附件、所有文件后端、配置和密钥的配套备份与恢复演练见 README。
#
# 必须以 note 用户执行 note-server：root 打开数据库会留下 root 属主的 -wal/-shm 文件，导致服务写入失败。
set -euo pipefail
umask 077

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

# Publish only non-sensitive status. Write as the service user, including on failure.
report() {
  local result=$?
  trap - EXIT
  if [[ -d "$BACKUP_DIR" ]]; then
    local passed=false
    if [[ "$result" == 0 ]]; then passed=true; fi
    run_note bash -ec '
      umask 077
      tmp=$(mktemp "$1/.snapshot.XXXXXXXX")
      printf "{\"passed\":%s,\"at\":%s}\\n" "$2" "$(date +%s)" > "$tmp"
      mv -f "$tmp" "$1/snapshot.json"
    ' report "$BACKUP_DIR" "$passed"
  fi
  exit "$result"
}
trap report EXIT
[[ -x "$BIN" ]] || { echo "找不到 $BIN" >&2; exit 1; }
[[ -s "$DATA_DIR/note.db" ]] || { echo "数据库缺失或为空，已停止备份" >&2; exit 1; }
[[ "$KEEP_DAYS" =~ ^[0-9]+$ ]] || { echo "保留天数无效" >&2; exit 1; }
run_note mkdir -p "$BACKUP_DIR"
[[ ! -e "$BACKUP_DIR/$NAME.gz" ]] || { echo "同名备份已存在" >&2; exit 1; }
run_note "$BIN" backup "$BACKUP_DIR/$NAME"
run_note gzip -9 "$BACKUP_DIR/$NAME"
run_note gzip -t "$BACKUP_DIR/$NAME.gz"
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'note-*.db.gz' -mtime +"$KEEP_DAYS" -delete
echo "$(date '+%Y-%m-%dT%H:%M:%S%z') 数据库快照完成 $BACKUP_DIR/$NAME.gz"
echo "范围仅含 SQLite。图片附件、本地及对象存储文件、配置、签名密钥、密钥箱密钥需分别备份。"
