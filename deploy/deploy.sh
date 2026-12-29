#!/usr/bin/env bash
# 本机执行的部署脚本（Rust 版 note-server + systemd）。
# 用法：deploy/deploy.sh ["ssh 命令前缀"]    默认取 NOTE_SSH（可写在 deploy/local.env）
#   例：deploy/deploy.sh "ssh <user>@<部署主机>"
# 远端以非 root 用户登录时设置 REMOTE_SUDO=sudo。不在服务器上编译。
#
# 步骤：
#   1. 若 apps/web 有 package.json，本地构建 Web（NOTE_SKIP_WEB_BUILD=1 时沿用现有 dist）；
#   2. 本地交叉编译 cargo zigbuild --release --target x86_64-unknown-linux-musl，检查产物是 x86-64 静态 ELF；
#   3. 打包 bin/note-server、web/dist、deploy/{backup.sh,restore-drill.py,note.service,note.systemd.env,README.md}；
#   4. 上传到 /opt/note/releases/<时间戳>；
#   5. 远端：首次迁移（建 note 用户、停旧 docker 容器、数据目录改属主）、安装/更新 systemd 单元；
#   6. 切换前：检查发信密码文件 note 用户能否读到（读不到时新版拒绝启动）；用当前版本做一次在线备份
#      /var/lib/note/backups/pre-deploy-<时间戳>.db（新版可能升级数据库结构，旧版打不开新结构）；
#   7. 切换 /opt/note/current，systemctl restart note，健康检查；失败回滚到上一个 release：
#      先直接用上一个版本启动，仍不健康（例如数据库已被新版升级）再把数据库恢复为切换前的备份后启动
#      （首次迁移失败时停掉 note 服务、重新启动旧 docker 容器；成功后才删除旧容器）；
#   8. 检查是否已有管理员、是否还留着已废弃的 NOTE_PASSWORD_HASH；
#   9. 只保留最近 5 个 release。
set -euo pipefail

# 本机部署配置：deploy/local.env（已被 .gitignore 忽略，参考 deploy/local.env.example），命令行环境变量优先
LOCAL_ENV="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/local.env"
if [[ -f "$LOCAL_ENV" ]]; then source "$LOCAL_ENV"; fi
SSH_PREFIX="${1:-${NOTE_SSH:-}}"
[[ -n "$SSH_PREFIX" ]] || { echo "未指定 ssh 前缀：传参数，或设置 NOTE_SSH（可写在 deploy/local.env）" >&2; exit 2; }
read -r -a SSH_CMD <<<"$SSH_PREFIX"
SUDO="${REMOTE_SUDO:-}"
KEEP="${NOTE_KEEP_RELEASES:-5}"
TARGET=x86_64-unknown-linux-musl

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER_DIR="$ROOT/apps/server"
BIN="$SERVER_DIR/target/$TARGET/release/note-server"
TS="$(date +%Y%m%d-%H%M%S)"
RELEASE="/opt/note/releases/$TS"

log() { printf '\033[1;34m[deploy]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[deploy]\033[0m %s\n' "$*" >&2; exit 1; }
remote() { "${SSH_CMD[@]}" "$@"; }

# ---------- 1. 本地构建 Web ----------
if [[ "${NOTE_SKIP_WEB_BUILD:-}" == 1 ]]; then
  # Web 正在改动时只发布服务端：沿用现有 apps/web/dist，不重新构建
  [[ -f "$ROOT/apps/web/dist/index.html" ]] || die "NOTE_SKIP_WEB_BUILD=1 但 apps/web/dist/index.html 不存在"
  log "跳过 Web 构建，沿用现有 apps/web/dist"
elif [[ -f "$ROOT/apps/web/package.json" ]]; then
  log "构建 Web（apps/web）"
  (
    cd "$ROOT/apps/web"
    if [[ ! -d node_modules ]]; then npm ci; fi
    npm run build
  )
  [[ -f "$ROOT/apps/web/dist/index.html" ]] || die "Web 构建后没有 dist/index.html"
else
  log "apps/web 没有 package.json，跳过 Web 构建"
fi

# ---------- 2. 交叉编译服务端 ----------
command -v cargo-zigbuild >/dev/null 2>&1 || die "缺少 cargo-zigbuild：cargo install cargo-zigbuild（另需 zig）"
log "交叉编译 note-server（${TARGET}）"
(cd "$SERVER_DIR" && cargo zigbuild --release --target "$TARGET")
[[ -x "$BIN" ]] || die "没有找到编译产物 $BIN"
INFO="$(file -b "$BIN")"
log "产物：$INFO"
[[ "$INFO" == *ELF*x86-64* ]] || die "产物不是 x86-64 ELF"
[[ "$INFO" == *"statically linked"* || "$INFO" == *"static-pie linked"* ]] || die "产物不是静态链接"
log "大小：$(du -h "$BIN" | cut -f1)"

# ---------- 3. 打包 ----------
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
chmod 755 "$STAGE"
log "打包到临时目录 $STAGE"
mkdir -p "$STAGE/bin" "$STAGE/web" "$STAGE/deploy"
install -m 755 "$BIN" "$STAGE/bin/note-server"
if [[ -d "$ROOT/apps/web/dist" ]]; then
  rsync -a --exclude .DS_Store "$ROOT/apps/web/dist" "$STAGE/web/"
  # 安卓壳的界面热更新包：dist 打成 zip，连同 bundle.json 放进 dist/app-update/，随这次发布一起原子切换
  # （壳只接受比自己更新、校验和一致、min_shell_api 不超过自己的包；见 AppUpdatePlugin.java）
  INFO_JSON="$STAGE/web/dist/build-info.json"
  [[ -f "$INFO_JSON" ]] || die "dist 里没有 build-info.json，无法生成界面热更新包"
  BID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["id"])' "$INFO_JSON")"
  [[ "$BID" =~ ^[0-9]{10,16}-[0-9a-z]{4,40}$ ]] || die "build-info.json 里的 id 不合规：$BID"
  mkdir -p "$STAGE/web/dist/app-update"
  ZIP="$STAGE/web/dist/app-update/bundle-$BID.zip"
  (cd "$STAGE/web/dist" && zip -qrX "$ZIP" . -x 'app-update/*')
  python3 - "$INFO_JSON" "$ZIP" > "$STAGE/web/dist/app-update/bundle.json" <<'PYEOF'
import hashlib, json, os, sys
info = json.load(open(sys.argv[1]))
z = sys.argv[2]
print(json.dumps({
    "id": info["id"], "built_at": info["built_at"], "version": info.get("version"),
    "min_shell_api": info.get("min_shell_api", 1),
    "file": os.path.basename(z), "size": os.path.getsize(z),
    "sha256": hashlib.sha256(open(z, "rb").read()).hexdigest(),
}, ensure_ascii=False))
PYEOF
  # 独立签名，旧 Android 客户端仍按原有 SHA-256 下载。自部署没有私钥时只提供原有更新。
  if [[ -f "${NOTE_UI_SIGNING_KEY:-$HOME/.config/note/ui-signing/private.pem}" ]]; then
    node "$ROOT/scripts/sign-ui.mjs" desktop "$ZIP" > "$ZIP.sig"
  fi
  log "界面热更新包：bundle-$BID.zip（$(du -h "$ZIP" | cut -f1)）"
else
  log "没有 apps/web/dist，本次只发布接口"
fi
install -m 755 "$ROOT/deploy/backup.sh" "$STAGE/deploy/backup.sh"
install -m 755 "$ROOT/deploy/restore-drill.py" "$STAGE/deploy/restore-drill.py"
install -m 644 "$ROOT/deploy/note.service" "$ROOT/deploy/note.systemd.env" "$ROOT/deploy/README.md" "$STAGE/deploy/"

# ---------- 4. 上传 ----------
# 远端登录 shell 是 zsh：这里只用最简单的命令，复杂逻辑都交给下面的 bash -s
log "上传到 $RELEASE"
COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata -czf - -C "$STAGE" . \
  | remote "$SUDO mkdir -p '$RELEASE' && $SUDO tar --no-same-owner -xzf - -C '$RELEASE' && $SUDO chmod 755 '$RELEASE'"

# ---------- 5~7. 远端迁移、安装、切换、检查、回滚、清理 ----------
log "远端切换版本"
remote "$SUDO bash -s -- '$RELEASE' '$KEEP'" <<'REMOTE'
set -euo pipefail
RELEASE="$1"
KEEP="$2"
BASE=/opt/note
CURRENT="$BASE/current"
DATA=/var/lib/note
UNIT=/etc/systemd/system/note.service
HEALTH_URL=http://127.0.0.1:18940/note/api/v1/health

say() { printf '[remote] %s\n' "$*"; }

[[ -f /etc/note/note.env ]] || { echo "缺少 /etc/note/note.env，请先按 deploy/README.md 完成首次部署准备" >&2; exit 1; }
[[ -x "$RELEASE/bin/note-server" ]] || { echo "$RELEASE/bin/note-server 不存在" >&2; exit 1; }
"$RELEASE/bin/note-server" version >/dev/null || { echo "新二进制无法在本机运行" >&2; exit 1; }

# 专用系统用户（不用 DynamicUser：cron 备份和管理命令要以同一 uid 运行）
if ! id -u note >/dev/null 2>&1; then
  say "创建系统用户 note"
  useradd --system --user-group --home-dir "$DATA" --no-create-home --shell /usr/sbin/nologin note
fi

# 以服务用户确认能执行新二进制（/opt/note 权限不对时在切换前就失败）
runuser -u note -- "$RELEASE/bin/note-server" version >/dev/null \
  || { echo "note 用户无法执行 $RELEASE/bin/note-server，请检查 /opt/note 的目录权限" >&2; exit 1; }

env_value() { grep -m1 "^$1=" /etc/note/note.env 2>/dev/null | cut -d= -f2- | tr -d "\"'" || true; }

# 启用了发信时，note 用户必须能读到密码文件，否则新版拒绝启动
SMTP_HOST="$(env_value NOTE_SMTP_HOST)"
SMTP_PASS_FILE="$(env_value NOTE_SMTP_PASS_FILE)"
if [[ -n "$SMTP_HOST" && -n "$SMTP_PASS_FILE" ]]; then
  if runuser -u note -- test -r "$SMTP_PASS_FILE"; then
    say "发信：${SMTP_HOST}，密码文件 note 用户可读"
  else
    echo "[remote] note 用户读不到 NOTE_SMTP_PASS_FILE=${SMTP_PASS_FILE}（新版会拒绝启动）。" >&2
    echo "[remote] 处理：chown root:note $SMTP_PASS_FILE && chmod 640 ${SMTP_PASS_FILE}；所在目录也要允许 note 进入（如 chown root:note /etc/note && chmod 750 /etc/note）。未切换版本。" >&2
    exit 1
  fi
elif [[ -n "$SMTP_HOST" && -n "$(env_value NOTE_SMTP_USER)" ]]; then
  echo "[remote] 设置了 NOTE_SMTP_USER 但没有 NOTE_SMTP_PASS_FILE（新版会拒绝启动）。未切换版本。" >&2
  exit 1
elif [[ -n "$SMTP_HOST" ]]; then
  say "发信：${SMTP_HOST}（未设置 NOTE_SMTP_USER，不登录发信）"
else
  say "发信：未配置 NOTE_SMTP_HOST，不发信（新用户由管理员手动验证）"
fi

# 从 docker 版迁移：先停掉占用 18940 的旧容器（只 stop，健康检查通过后才删除，失败时可以重新启动它）
DOCKER_OLD=0
if command -v docker >/dev/null 2>&1 && docker inspect note-server >/dev/null 2>&1; then
  say "停止旧的 docker 容器 note-server"
  docker stop note-server >/dev/null
  DOCKER_OLD=1
fi

mkdir -p "$DATA/backups" "$DATA/downloads"
# docker 时代以 root 写入的文件改归 note；之后的新文件都由 note 创建，这一步很快
if [[ -n "$(find "$DATA" \( ! -user note -o ! -group note \) -print -quit)" ]]; then
  say "数据目录属主改为 note:note"
  chown -R note:note "$DATA"
fi
chmod 700 "$DATA"

# 安装或更新 systemd 单元
UNIT_CHANGED=0
if ! cmp -s "$RELEASE/deploy/note.service" "$UNIT"; then
  say "安装 $UNIT"
  install -m 644 "$RELEASE/deploy/note.service" "$UNIT"
  UNIT_CHANGED=1
fi
[[ $UNIT_CHANGED -eq 1 ]] && systemctl daemon-reload
systemctl is-enabled --quiet note 2>/dev/null || systemctl enable note >/dev/null 2>&1

OLD_LINK=""
if [[ -L "$CURRENT" ]]; then OLD_LINK="$(readlink -f "$CURRENT")"; fi
PREV=""
# 首次部署时 current 不存在；GNU readlink -f 对不存在的路径也会返回路径本身，所以先判断是否为符号链接
if [[ -L "$CURRENT" ]]; then PREV="$(readlink -f "$CURRENT")"; fi
[[ "$PREV" == "$RELEASE" ]] && PREV=""
# 旧的 docker 版 release 没有 bin/note-server，不能作为回滚目标
if [[ -n "$PREV" && ! -x "$PREV/bin/note-server" ]]; then PREV=""; fi

switch_to() {
  ln -sfn "$1" "$CURRENT.tmp"
  mv -Tf "$CURRENT.tmp" "$CURRENT"
}

healthy() {
  for _ in $(seq 1 20); do
    curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

run_note() { runuser -u note -- env NOTE_DATA_DIR="$DATA" "$@"; }

# 多用户版：登录改为邮箱 + 密码。检查是否已有可用的管理员、是否还留着已废弃的密码哈希
check_accounts() {
  if [[ -n "$(env_value NOTE_PASSWORD_HASH)" ]]; then
    say "提示：note.env 里的 NOTE_PASSWORD_HASH 已废弃，不再用于登录；确认能用邮箱登录后删除这一行"
  fi
  local help
  help="$("$RELEASE/bin/note-server" help 2>/dev/null || true)"
  [[ "$help" == *"user create"* ]] || return 0
  local admins
  admins="$(run_note "$CURRENT/bin/note-server" user list 2>/dev/null | awk -F'\t' '$3 == "admin" && $4 == "active" { print $2 }' | paste -sd, - || true)"
  if [[ -n "$admins" ]]; then
    say "管理员：$admins"
  else
    echo "[remote] 注意：还没有管理员账号，网页无法登录。在本机终端运行 deploy/set-password.sh <邮箱> 创建（旧数据会归到他名下）" >&2
  fi
}

# 切换前在线备份：新版可能升级数据库结构，旧版本打不开升级后的数据库，回滚时要用这份备份
PRE_BACKUP=""
if [[ -n "$PREV" && -f "$DATA/note.db" ]]; then
  PRE_BACKUP="$DATA/backups/pre-deploy-$(basename "$RELEASE").db"
  if run_note "$PREV/bin/note-server" backup "$PRE_BACKUP" >/dev/null; then
    say "切换前备份：$PRE_BACKUP"
  else
    echo "[remote] 切换前备份失败，未切换版本" >&2
    exit 1
  fi
fi

# 把数据库恢复为切换前的备份（失败的数据库文件改名保留，便于排查）
restore_pre_backup() {
  [[ -n "$PRE_BACKUP" && -f "$PRE_BACKUP" ]] || return 1
  systemctl stop note || true
  local keep="$DATA/note.db.failed-$(basename "$RELEASE")"
  echo "[remote] 恢复切换前的数据库备份；新版的数据库文件保留为 $keep" >&2
  mv -f "$DATA/note.db" "$keep"
  for ext in -wal -shm; do [[ -f "$DATA/note.db$ext" ]] && mv -f "$DATA/note.db$ext" "$keep$ext"; done
  install -m 600 -o note -g note "$PRE_BACKUP" "$DATA/note.db"
}

say "切换到 $RELEASE"
switch_to "$RELEASE"
# 启动失败也交给下面的健康检查和回滚处理，不能让 set -e 直接退出
systemctl restart note || true

if healthy; then
  say "健康检查通过：$(curl -fsS "$HEALTH_URL" 2>/dev/null || true)"
  check_accounts
  if [[ $DOCKER_OLD -eq 1 ]]; then
    say "删除旧的 docker 容器 note-server（镜像保留）"
    docker rm -f note-server >/dev/null || true
  fi
else
  echo "[remote] 健康检查失败，最近日志：" >&2
  journalctl -u note -n 50 --no-pager >&2 || true
  if [[ -n "$PREV" && -d "$PREV" ]]; then
    echo "[remote] 回滚到 $PREV" >&2
    switch_to "$PREV"
    # 回滚时单元文件也用上一个版本的（若有）
    if [[ -f "$PREV/deploy/note.service" ]] && ! cmp -s "$PREV/deploy/note.service" "$UNIT"; then
      install -m 644 "$PREV/deploy/note.service" "$UNIT"
      systemctl daemon-reload
    fi
    systemctl restart note || true
    if healthy; then
      echo "[remote] 回滚成功" >&2
    elif restore_pre_backup; then
      systemctl restart note || true
      if healthy; then echo "[remote] 已恢复切换前的数据库并回滚成功" >&2; else echo "[remote] 恢复备份后仍不健康，请人工检查：journalctl -u note" >&2; fi
    else
      echo "[remote] 回滚后仍不健康，请人工检查：journalctl -u note" >&2
    fi
  elif [[ $DOCKER_OLD -eq 1 ]]; then
    echo "[remote] 首次迁移失败：停止 note 服务，重新启动旧的 docker 容器" >&2
    systemctl stop note || true
    [[ -n "$OLD_LINK" && -d "$OLD_LINK" ]] && switch_to "$OLD_LINK"
    # 旧容器的数据文件已改归 note 用户，容器内以 root 运行，仍可读写
    docker start note-server >/dev/null
    if healthy; then echo "[remote] 旧容器已恢复" >&2; else echo "[remote] 旧容器也不健康，请人工检查：docker logs note-server" >&2; fi
  else
    echo "[remote] 没有可回滚的上一个版本，停止 note 服务" >&2
    systemctl stop note || true
  fi
  exit 1
fi

# 切换前备份只保留最近 3 份（每日备份由 backup.sh 管理）
ls -1t "$DATA"/backups/pre-deploy-*.db 2>/dev/null | tail -n +4 | while IFS= read -r f; do rm -f -- "$f"; done

say "清理旧版本（保留最近 $KEEP 个）"
NOW_TARGET="$(readlink -f "$CURRENT")"
count=0
for dir in $(ls -1dt "$BASE"/releases/*/ 2>/dev/null); do
  dir="${dir%/}"
  count=$((count + 1))
  [[ $count -le $KEEP ]] && continue
  [[ "$dir" == "$NOW_TARGET" || "$dir" == "$PREV" ]] && continue
  say "删除 $dir"
  rm -rf -- "$dir"
done
say "完成"
REMOTE

log "部署完成：https://www.niuwancheng.cn/note/"
