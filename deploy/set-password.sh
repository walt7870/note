#!/usr/bin/env bash
# 设置或修改 Web 登录密码。密码只在本机输入并用 Rust 版 note-server 哈希，服务器只收到哈希。
# 写入服务器 /etc/note/note.env 后 systemctl restart note。
# 用法：deploy/set-password.sh ["ssh 命令前缀"]   默认 "s jd"
# 远端以非 root 用户登录时设置 REMOTE_SUDO=sudo。
set -euo pipefail
SSH_PREFIX="${1:-s jd}"
read -r -a SSH_CMD <<<"$SSH_PREFIX"
SUDO="${REMOTE_SUDO:-}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER_DIR="$ROOT/apps/server"

# 本机可运行的 note-server：优先用已编译的本机产物，否则 cargo run
hash_password() {
  local bin
  for bin in "$SERVER_DIR/target/release/note-server" "$SERVER_DIR/target/debug/note-server"; do
    if [[ -x "$bin" ]] && "$bin" version >/dev/null 2>&1; then
      "$bin" password hash
      return
    fi
  done
  cargo run --quiet --release --manifest-path "$SERVER_DIR/Cargo.toml" -- password hash
}

read -rs -p "新密码：" PW1; echo
read -rs -p "再输一次：" PW2; echo
[[ "$PW1" == "$PW2" ]] || { echo "两次输入不一致" >&2; exit 1; }
[[ ${#PW1} -ge 10 ]] || { echo "密码至少 10 位" >&2; exit 1; }
HASH="$(printf '%s' "$PW1" | hash_password | tail -n1)"
unset PW1 PW2
[[ "$HASH" == scrypt\$* ]] || { echo "生成哈希失败" >&2; exit 1; }

# 哈希经标准输入传过去，不出现在命令行参数里。远端登录 shell 是 zsh，这里显式交给 bash 执行。
printf '%s\n' "$HASH" | "${SSH_CMD[@]}" "$SUDO bash -c '"'
set -euo pipefail
read -r H
F=/etc/note/note.env
mkdir -p /etc/note
touch "$F"; chmod 600 "$F"
grep -v "^NOTE_PASSWORD_HASH=" "$F" > "$F.tmp" || true
printf "NOTE_PASSWORD_HASH=%s\n" "$H" >> "$F.tmp"
chmod 600 "$F.tmp"
mv "$F.tmp" "$F"
if systemctl cat note >/dev/null 2>&1; then
  systemctl restart note
  sleep 1
  PID=$(systemctl show -p MainPID --value note)
  GOT=$(tr "\0" "\n" < /proc/$PID/environ 2>/dev/null | grep -m1 "^NOTE_PASSWORD_HASH=" | cut -d= -f2- || true)
  if [ "$GOT" = "$H" ]; then echo "已更新密码并重启 note 服务"; else echo "警告：服务进程里的密码哈希与写入值不一致，请检查 journalctl -u note" >&2; exit 1; fi
else
  echo "已写入密码，note 服务尚未安装（先运行 deploy/deploy.sh）"
fi
'"'"
