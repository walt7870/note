#!/usr/bin/env bash
# 设置或修改 Web 登录密码。密码只在本机输入并哈希，服务器只收到哈希。
# 用法：deploy/set-password.sh ["ssh 命令前缀"]   默认 "s jd"
set -euo pipefail
SSH_PREFIX="${1:-s jd}"
read -r -a SSH_CMD <<<"$SSH_PREFIX"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

read -rs -p "新密码：" PW1; echo
read -rs -p "再输一次：" PW2; echo
[[ "$PW1" == "$PW2" ]] || { echo "两次输入不一致" >&2; exit 1; }
[[ ${#PW1} -ge 10 ]] || { echo "密码至少 10 位" >&2; exit 1; }
HASH="$(printf '%s' "$PW1" | (cd "$ROOT/apps/server" && node src/admin.ts password hash) | tail -n1)"
unset PW1 PW2
[[ "$HASH" == scrypt\$* ]] || { echo "生成哈希失败" >&2; exit 1; }

# 哈希经标准输入传过去，不出现在命令行参数里
printf '%s\n' "$HASH" | "${SSH_CMD[@]}" 'bash -c '"'"'
set -euo pipefail
read -r H
F=/etc/note/note.env
touch "$F"; chmod 600 "$F"
grep -v "^NOTE_PASSWORD_HASH=" "$F" > "$F.tmp" || true
printf "NOTE_PASSWORD_HASH=%s\n" "$H" >> "$F.tmp"
mv "$F.tmp" "$F"
if docker inspect note-server >/dev/null 2>&1; then
  # env-file 只在创建容器时读取，需要重建
  docker rm -f note-server >/dev/null
  docker run -d --name note-server --restart unless-stopped \
    -p 127.0.0.1:18940:18940 -v /opt/note/current:/app:ro -v /var/lib/note:/data \
    --env-file "$F" -e HOST=0.0.0.0 -e PORT=18940 -e NOTE_DATA_DIR=/data -e WEB_DIST=/app/web/dist \
    -w /app/server node:24-alpine node src/main.ts >/dev/null
  echo "已更新密码并重建容器"
else
  echo "已写入密码，容器尚未部署"
fi
'"'"
