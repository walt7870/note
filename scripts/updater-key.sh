#!/usr/bin/env bash
# Windows 客户端自动更新的签名密钥（Tauri updater，minisign 格式）：首次运行生成，之后只检查，绝不覆盖。
#
#   ~/.config/note/updater/          目录权限 700
#     updater.key                    私钥（已用口令加密，权限 600）
#     updater.key.pub                公钥（写进 apps/desktop/src-tauri/tauri.conf.json 的 plugins.updater.pubkey）
#     password                       私钥口令（权限 600）
#
# 已安装的客户端只接受用这把私钥签过的更新包。私钥或口令丢了，所有已安装的客户端都收不到自动更新，
# 只能手动下载新版本覆盖安装。所以生成后务必和安卓签名密钥一起备份到仓库外的安全位置（密码管理器 / 加密盘）。
#
# 用法：scripts/updater-key.sh          生成（如不存在）并打印公钥
#       scripts/updater-key.sh --check  只检查，不存在就报错
# 目录可用 NOTE_UPDATER_KEY_DIR 覆盖。口令和私钥内容不会打印。
set -euo pipefail
DIR="${NOTE_UPDATER_KEY_DIR:-$HOME/.config/note/updater}"
KEY="$DIR/updater.key"
PW="$DIR/password"

if [[ -f "$KEY" && -f "$KEY.pub" && -f "$PW" ]]; then
  echo "更新签名密钥已存在：$DIR"
  echo "公钥：$(cat "$KEY.pub")"
  exit 0
fi
if [[ "${1:-}" == "--check" ]]; then
  echo "没有找到更新签名密钥（$DIR），先运行 scripts/updater-key.sh 生成" >&2
  exit 1
fi
if [[ -e "$KEY" || -e "$KEY.pub" || -e "$PW" ]]; then
  echo "$DIR 里只有部分密钥文件，拒绝覆盖，请人工检查" >&2
  exit 1
fi
mkdir -p "$DIR"
chmod 700 "$DIR"
umask 077
openssl rand -base64 33 | tr -d '\n' >"$PW"
cargo tauri signer generate --ci -w "$KEY" -p "$(cat "$PW")" >/dev/null
chmod 600 "$KEY" "$PW"
chmod 644 "$KEY.pub"
echo "已生成更新签名密钥：$DIR（请立即备份整个目录）"
echo "公钥：$(cat "$KEY.pub")"
