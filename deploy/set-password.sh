#!/usr/bin/env bash
# 创建或重置管理员账号（多用户版）。本机执行：
#   - 邮箱、密码在本机终端输入（密码不回显、输两次）；
#   - 两者经 ssh 的标准输入传到服务器，再经管道（bash 内建 printf）交给
#     `note-server user set-password <邮箱>`（账号已存在）或 `note-server user create --email <邮箱> --admin`（不存在）；
#   - 密码不出现在任何命令行参数、进程列表、shell 历史或日志里。
# 第一个管理员会自动认领单人版遗留的全部笔记、知识库与令牌，脚本会打印认领数量。
#
# 用法：deploy/set-password.sh [邮箱] ["ssh 命令前缀"]   ssh 前缀默认取 NOTE_SSH（可写在 deploy/local.env）
# 远端以非 root 用户登录时设置 REMOTE_SUDO=sudo。
set -euo pipefail

ok() { printf '\033[1;32m[成功]\033[0m %s\n' "$*"; }
step() { printf '\033[1;34m[%s]\033[0m %s\n' "$1" "$2"; }
fail() { printf '\033[1;31m[失败]\033[0m %s\n' "$*" >&2; exit 1; }

# 必须在交互式终端里运行：否则 read -s 读不到输入（例如 Claude Code 的 ! 前缀、管道、cron）
if [[ ! -t 0 ]]; then
  printf '\033[1;31m[失败]\033[0m %s\n' "请在终端窗口里运行，不要用 ! 或管道（密码需要在终端里输入、不回显）。未做任何修改。" >&2
  exit 2
fi

EMAIL="${1:-}"
# 本机部署配置：deploy/local.env（已被 .gitignore 忽略，参考 deploy/local.env.example），命令行环境变量优先
LOCAL_ENV="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/local.env"
if [[ -f "$LOCAL_ENV" ]]; then source "$LOCAL_ENV"; fi
SSH_PREFIX="${2:-${NOTE_SSH:-}}"
[[ -n "$SSH_PREFIX" ]] || fail "未指定 ssh 前缀：传第二个参数，或设置 NOTE_SSH（可写在 deploy/local.env）"
read -r -a SSH_CMD <<<"$SSH_PREFIX"
SUDO="${REMOTE_SUDO:-}"

# ---------- 1. 本机输入与校验 ----------
step "1/3" "输入管理员邮箱与密码"
if [[ -z "$EMAIL" ]]; then
  read -r -p "管理员邮箱：" EMAIL
fi
EMAIL="$(printf '%s' "$EMAIL" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
[[ "$EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || fail "邮箱格式不正确：$EMAIL"
read -rs -p "密码（至少 6 个字符，输入不回显）：" PW1; echo
read -rs -p "再输一次：" PW2; echo
[[ -n "$PW1" ]] || fail "没有读到密码。未做任何修改。"
[[ "$PW1" == "$PW2" ]] || fail "两次输入不一致。未做任何修改。"
[[ ${#PW1} -ge 6 ]] || fail "密码至少 6 个字符。未做任何修改。"
[[ ${#PW1} -le 128 ]] || fail "密码最多 128 个字符。未做任何修改。"
[[ "$PW1" != *$'\n'* ]] || fail "密码不能包含换行。未做任何修改。"
unset PW2
ok "输入校验通过：$EMAIL"

# ---------- 2. 远端创建或重置 ----------
# 远端脚本以 base64 传入命令行（只含字母数字，不受远端 zsh 引号规则影响）；
# 邮箱和密码走标准输入的前两行。
REMOTE_SCRIPT=$(cat <<'REMOTE'
set -euo pipefail
IFS= read -r EMAIL
IFS= read -r PW
BIN=/opt/note/current/bin/note-server
DATA=/var/lib/note
say() { printf '[远端] %s\n' "$*"; }
[[ -x "$BIN" ]] || { echo "[远端] 找不到 ${BIN}，请先运行 deploy/deploy.sh 部署多用户版" >&2; exit 1; }
id -u note >/dev/null 2>&1 || { echo "[远端] 系统用户 note 不存在，请先运行 deploy/deploy.sh" >&2; exit 1; }
# 必须以 note 用户运行：root 打开数据库会留下 root 属主的 -wal/-shm 文件
run() { runuser -u note -- env NOTE_DATA_DIR="$DATA" "$BIN" "$@"; }
# 先存下帮助文本再匹配：直接管道给 grep -q 会因 SIGPIPE 在 pipefail 下偶发失败
HELP=$("$BIN" help 2>/dev/null || true)
[[ "$HELP" == *"user create"* ]] || { echo "[远端] 当前版本的 note-server 还不支持多用户，请先部署新版" >&2; exit 1; }

set +e
OUT=$(printf '%s' "$PW" | run user set-password "$EMAIL" 2>&1); CODE=$?
set -e
if [[ $CODE -eq 0 ]]; then
  say "账号已存在，已重置密码：$OUT"
elif [[ $CODE -eq 3 ]]; then
  set +e
  OUT=$(printf '%s' "$PW" | run user create --email "$EMAIL" --admin 2>&1); CODE=$?
  set -e
  [[ $CODE -eq 0 ]] || { echo "[远端] 创建管理员失败：$OUT" >&2; exit 1; }
  while IFS= read -r line; do say "$line"; done <<<"$OUT"
else
  echo "[远端] 重置密码失败：$OUT" >&2
  exit 1
fi
unset PW

LINE=$(run user list | awk -F'\t' -v e="$EMAIL" '$2 == e')
[[ -n "$LINE" ]] || { echo "[远端] 写入后没有在用户列表里找到 $EMAIL" >&2; exit 1; }
ROLE=$(printf '%s' "$LINE" | cut -f3)
STATUS=$(printf '%s' "$LINE" | cut -f4)
say "账号：$EMAIL  角色 $ROLE  状态 $STATUS"
WARN=0
if [[ "$ROLE" != admin ]]; then
  echo "[远端] 注意：$EMAIL 不是管理员。需要时运行：runuser -u note -- env NOTE_DATA_DIR=$DATA $BIN user set-role $EMAIL admin" >&2
  WARN=4
fi
if [[ "$STATUS" != active ]]; then
  echo "[远端] 注意：$EMAIL 已被停用，无法登录。需要时运行：runuser -u note -- env NOTE_DATA_DIR=$DATA $BIN user enable $EMAIL" >&2
  WARN=4
fi
if grep -q '^NOTE_PASSWORD_HASH=' /etc/note/note.env 2>/dev/null; then
  say "提示：/etc/note/note.env 里的 NOTE_PASSWORD_HASH 已废弃（不再用于登录），可以删除这一行"
fi
exit $WARN
REMOTE
)
B64=$(printf '%s' "$REMOTE_SCRIPT" | base64 | tr -d '\n')

step "2/3" "连接服务器（${SSH_PREFIX}），创建或重置 $EMAIL"
set +e
printf '%s\n%s\n' "$EMAIL" "$PW1" | "${SSH_CMD[@]}" "$SUDO bash -c \"\$(echo $B64 | base64 -d)\""
CODE=$?
set -e
unset PW1
# 远端退出码：0 成功；4 密码已写入但账号不是管理员或已停用；255 ssh 连接失败；其他为失败
case $CODE in
  0) ok "服务器上已写入账号 ${EMAIL}" ;;
  4) printf '\033[1;33m[注意]\033[0m %s\n' "密码已写入，但账号状态需要处理（见上方 [远端] 信息）。" ;;
  255) fail "无法连接服务器（ssh 返回 255）。账号未变更。" ;;
  *) fail "服务器上的操作没有完成（退出码 ${CODE}，见上方 [远端] 信息）。请按提示检查后重试。" ;;
esac

# ---------- 3. 结果 ----------
step "3/3" "完成"
ok "请用邮箱 $EMAIL 和刚才输入的密码登录：https://www.niuwancheng.cn/note/"
echo "已登录的网页会话在重置密码时已全部失效，需要重新登录；API 令牌不受影响。"
