#!/usr/bin/env bash
# 本机执行的部署脚本。
# 用法：deploy/deploy.sh ["ssh 命令前缀"]    默认前缀为 "s jd"
#   例：deploy/deploy.sh "ssh root@1.2.3.4"
# 远端需要 docker；以非 root 用户登录时设置 REMOTE_SUDO=sudo。
#
# 步骤：
#   1. 若 apps/web 有 package.json，本地构建 Web；
#   2. 打包 apps/server（不含 node_modules、.data）、apps/web/dist 和 deploy/backup.sh；
#   3. 上传到 /opt/note/releases/<时间戳>；
#   4. 在服务器上用 node:24-alpine 容器执行 npm ci --omit=dev；
#   5. 切换 /opt/note/current 符号链接，重建 note-server 容器；
#   6. 健康检查失败则回滚到上一个 release；
#   7. 只保留最近 5 个 release。
set -euo pipefail

SSH_PREFIX="${1:-s jd}"
read -r -a SSH_CMD <<<"$SSH_PREFIX"
SUDO="${REMOTE_SUDO:-}"
KEEP="${NOTE_KEEP_RELEASES:-5}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TS="$(date +%Y%m%d-%H%M%S)"
RELEASE="/opt/note/releases/$TS"

log() { printf '\033[1;34m[deploy]\033[0m %s\n' "$*"; }
remote() { "${SSH_CMD[@]}" "$@"; }

# ---------- 1. 本地构建 Web ----------
if [[ -f "$ROOT/apps/web/package.json" ]]; then
  log "构建 Web（apps/web）"
  (
    cd "$ROOT/apps/web"
    if [[ ! -d node_modules ]]; then npm ci; fi
    npm run build
  )
  [[ -f "$ROOT/apps/web/dist/index.html" ]] || { echo "Web 构建后没有 dist/index.html" >&2; exit 1; }
else
  log "apps/web 没有 package.json，跳过 Web 构建"
fi

# ---------- 2. 打包 ----------
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
log "打包到临时目录 $STAGE"
mkdir -p "$STAGE/server" "$STAGE/web" "$STAGE/deploy"
rsync -a \
  --exclude node_modules --exclude .data --exclude .DS_Store --exclude '*.log' \
  "$ROOT/apps/server/" "$STAGE/server/"
[[ -f "$STAGE/server/package-lock.json" ]] || { echo "缺少 apps/server/package-lock.json" >&2; exit 1; }
if [[ -d "$ROOT/apps/web/dist" ]]; then
  rsync -a --exclude .DS_Store "$ROOT/apps/web/dist" "$STAGE/web/"
fi
cp "$ROOT/deploy/backup.sh" "$STAGE/deploy/backup.sh"
chmod +x "$STAGE/deploy/backup.sh"

# ---------- 3. 上传 ----------
log "上传到 $RELEASE"
COPYFILE_DISABLE=1 tar -czf - -C "$STAGE" . | remote "$SUDO mkdir -p '$RELEASE' && $SUDO tar -xzf - -C '$RELEASE'"

# ---------- 4~7. 远端安装、切换、检查、回滚、清理 ----------
log "远端安装依赖并切换版本"
remote "$SUDO bash -s -- '$RELEASE' '$KEEP'" <<'REMOTE'
set -euo pipefail
RELEASE="$1"
KEEP="$2"
BASE=/opt/note
CURRENT="$BASE/current"
NAME=note-server
IMAGE=node:24-alpine
HEALTH_URL=http://127.0.0.1:18940/note/api/v1/health

say() { printf '[remote] %s\n' "$*"; }

[[ -f /etc/note/note.env ]] || { echo "缺少 /etc/note/note.env，请先按 deploy/README.md 完成首次部署准备" >&2; exit 1; }
mkdir -p /var/lib/note/backups

say "安装生产依赖（$IMAGE npm ci --omit=dev）"
docker run --rm -v "$RELEASE/server:/w" -w /w "$IMAGE" \
  npm ci --omit=dev --no-audit --no-fund --loglevel=error

PREV=""
# 首次部署时 current 不存在；GNU readlink -f 对不存在的路径也会返回路径本身，所以先判断是否为符号链接
if [[ -L "$CURRENT" ]]; then PREV="$(readlink -f "$CURRENT")"; fi
[[ "$PREV" == "$RELEASE" ]] && PREV=""

switch_to() {
  ln -sfn "$1" "$CURRENT.tmp"
  mv -Tf "$CURRENT.tmp" "$CURRENT"
}

# docker 在创建容器时解析 current 符号链接，所以每次切换都必须重建容器
start_container() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker run -d --name "$NAME" --restart unless-stopped \
    -p 127.0.0.1:18940:18940 \
    -v "$CURRENT":/app:ro \
    -v /var/lib/note:/data \
    --env-file /etc/note/note.env \
    -e HOST=0.0.0.0 -e PORT=18940 -e NOTE_DATA_DIR=/data -e WEB_DIST=/app/web/dist \
    -w /app/server \
    "$IMAGE" node src/main.ts >/dev/null
}

healthy() {
  for _ in $(seq 1 20); do
    if command -v curl >/dev/null 2>&1; then
      curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null 2>&1 && return 0
    else
      wget -q -T 3 -O /dev/null "$HEALTH_URL" >/dev/null 2>&1 && return 0
    fi
    sleep 1
  done
  return 1
}

say "切换到 $RELEASE"
switch_to "$RELEASE"
start_container

if healthy; then
  say "健康检查通过：$(curl -fsS "$HEALTH_URL" 2>/dev/null || true)"
else
  echo "[remote] 健康检查失败，容器日志：" >&2
  docker logs --tail 50 "$NAME" >&2 || true
  if [[ -n "$PREV" && -d "$PREV" ]]; then
    echo "[remote] 回滚到 $PREV" >&2
    switch_to "$PREV"
    start_container
    if healthy; then echo "[remote] 回滚成功" >&2; else echo "[remote] 回滚后仍不健康，请人工检查" >&2; fi
  else
    echo "[remote] 没有可回滚的上一个版本" >&2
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
