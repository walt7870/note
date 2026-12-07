#!/usr/bin/env bash
# 本机执行的部署脚本（Rust 版 note-server + systemd）。
# 用法：deploy/deploy.sh ["ssh 命令前缀"]    默认前缀为 "s jd"
#   例：deploy/deploy.sh "ssh root@1.2.3.4"
# 远端以非 root 用户登录时设置 REMOTE_SUDO=sudo。不在服务器上编译。
#
# 步骤：
#   1. 若 apps/web 有 package.json，本地构建 Web（NOTE_SKIP_WEB_BUILD=1 时沿用现有 dist）；
#   2. 本地交叉编译 cargo zigbuild --release --target x86_64-unknown-linux-musl，检查产物是 x86-64 静态 ELF；
#   3. 打包 bin/note-server、web/dist、deploy/{backup.sh,note.service,note.systemd.env,README.md}；
#   4. 上传到 /opt/note/releases/<时间戳>；
#   5. 远端：首次迁移（建 note 用户、停旧 docker 容器、数据目录改属主）、安装/更新 systemd 单元；
#   6. 切换 /opt/note/current，systemctl restart note，健康检查；失败回滚到上一个 release
#      （首次迁移失败时停掉 note 服务、重新启动旧 docker 容器；成功后才删除旧容器）；
#   7. 只保留最近 5 个 release。
set -euo pipefail

SSH_PREFIX="${1:-s jd}"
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
else
  log "没有 apps/web/dist，本次只发布接口"
fi
install -m 755 "$ROOT/deploy/backup.sh" "$STAGE/deploy/backup.sh"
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

# 确认 systemd 读到的密码哈希与 note.env 一致（防止 $ 被展开等意外）
check_password_env() {
  local pid want got
  want="$(grep -m1 '^NOTE_PASSWORD_HASH=' /etc/note/note.env | cut -d= -f2- | tr -d "\"'" || true)"
  [[ -z "$want" ]] && { say "提示：note.env 未设置 NOTE_PASSWORD_HASH，Web 登录不可用"; return 0; }
  pid="$(systemctl show -p MainPID --value note)"
  got="$(tr '\0' '\n' < "/proc/$pid/environ" 2>/dev/null | grep -m1 '^NOTE_PASSWORD_HASH=' | cut -d= -f2- || true)"
  if [[ "$got" == "$want" ]]; then say "密码哈希已正确加载"; else echo "[remote] 警告：进程里的 NOTE_PASSWORD_HASH 与 note.env 不一致，请检查引号或转义" >&2; fi
}

say "切换到 $RELEASE"
switch_to "$RELEASE"
# 启动失败也交给下面的健康检查和回滚处理，不能让 set -e 直接退出
systemctl restart note || true

if healthy; then
  say "健康检查通过：$(curl -fsS "$HEALTH_URL" 2>/dev/null || true)"
  check_password_env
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
    if healthy; then echo "[remote] 回滚成功" >&2; else echo "[remote] 回滚后仍不健康，请人工检查：journalctl -u note" >&2; fi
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
