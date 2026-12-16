#!/usr/bin/env bash
# 客户端发布：构建 Web → 同步安卓壳 → 签名 APK → （可选）Windows 安装包 → 浏览器扩展 → 校验 → 生成发布页 → （可选）上传。
#
# 用法：scripts/release-clients.sh [--upload] [--skip-build] [--build-windows] [--github]
#   --upload         上传到服务器公开目录并原子切换（默认只生成本地 dist-release/）
#   --skip-build     不重新构建，直接用上次构建出的 APK 和扩展 zip（仍会完整校验）；用于只重新上传
#   --github         上传后在 GitHub 建同版本 release（标签 v<version>，附安装包、扩展 zip 与 SHA256SUMS；需 --upload 与 gh 登录）
#   --build-windows  先调用 apps/desktop/scripts/build-windows.sh 交叉编译 Windows 安装包
#                    （默认不调用，只纳入已存在的产物；需要 NSIS、llvm、cargo-xwin，见该脚本）
#
# 版本来源：仓库根 release.json（version、android_version_code、notes；可选 notes_en，英文页用，须与 notes 逐条对应）。
# 产物：dist-release/
#   note-<version>.apk                    当前版本安卓安装包
#   note-<version>-x64-setup[-unsigned].exe  当前版本 Windows 安装包（有产物时；未签名带 -unsigned）
#   note-clipper-<version>.zip            当前版本浏览器扩展「笔记剪藏」（apps/clipper/pack.sh 打包；有产物时）
#   历史版本的安装包与扩展 zip             全部保留，发布页「历史版本」可下载、可回退
#   manifest.json / index.html            发布页数据与下载页
#   en/                                   英文下载页（en/index.html），服务端在 {BASE}/download/en/ 提供
#   site/                                 官网（首页、产品介绍、使用指南、更新日志、截图；英文版在 site/en/），服务端在 {BASE}/site/ 提供
#
# 环境变量：
#   NOTE_SSH               远端命令前缀，如 "ssh <user>@<部署主机>"，可写在 deploy/local.env（测试时可用 "bash -c" 模拟本机）
#   NOTE_DOWNLOAD_DIR      远端公开目录，默认 /var/lib/note/downloads
#   REMOTE_SUDO            远端以非 root 登录时设为 sudo
#   NOTE_WINDOWS_INSTALLER 指定 Windows 安装包路径（否则在 apps/desktop 的 Tauri 产物里找）
#   ANDROID_HOME           Android SDK，默认 ~/Library/Android/sdk
set -euo pipefail

UPLOAD=0
SKIP_BUILD=0
BUILD_WIN=0
GITHUB=0
for a in "$@"; do
  case "$a" in
    --upload) UPLOAD=1 ;;
    --skip-build) SKIP_BUILD=1 ;;
    --build-windows) BUILD_WIN=1 ;;
    --github) GITHUB=1 ;;
    -h|--help) awk 'NR>1 && /^#/{sub(/^# ?/,"");print;next} NR>1{exit}' "$0"; exit 0 ;;
    *) echo "未知参数：$a" >&2; exit 2 ;;
  esac
done

if [[ $GITHUB -eq 1 && $UPLOAD -eq 0 ]]; then echo "--github 需要同时加 --upload，保证网站与 GitHub 发布一致" >&2; exit 2; fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$ROOT/dist-release"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/note-release.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
# 本机部署配置：deploy/local.env（已被 .gitignore 忽略，参考 deploy/local.env.example），命令行环境变量优先
if [[ -f "$ROOT/deploy/local.env" ]]; then source "$ROOT/deploy/local.env"; fi
read -r -a SSH_CMD <<<"${NOTE_SSH:-}"
if [[ $UPLOAD -eq 1 && -z "${NOTE_SSH:-}" ]]; then echo "--upload 需要 NOTE_SSH（ssh 命令前缀，可写在 deploy/local.env）" >&2; exit 2; fi
REMOTE_DIR="${NOTE_DOWNLOAD_DIR:-/var/lib/note/downloads}"
SUDO="${REMOTE_SUDO:-}"
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
PUBLIC_URL="https://www.niuwancheng.cn/note/download/"

log() { printf '\033[1;34m[release]\033[0m %s\n' "$*" >&2; }
warn() { printf '\033[1;33m[release]\033[0m %s\n' "$*" >&2; }
die() { printf '\033[1;31m[release]\033[0m %s\n' "$*" >&2; exit 1; }
remote() { "${SSH_CMD[@]}" "$@"; }
sha256() { shasum -a 256 "$1" | awk '{print $1}'; }
fsize() { stat -f %z "$1" 2>/dev/null || stat -c %s "$1"; }
norm_fp() { tr -d ':[:space:]' | tr 'A-F' 'a-f'; }

for c in jq node npm keytool shasum; do command -v "$c" >/dev/null || die "缺少命令：$c"; done

# ---------- 1. 版本 ----------
RELEASE_JSON="$ROOT/release.json"
VERSION="$(jq -er '.version' "$RELEASE_JSON")" || die "release.json 缺少 version"
CODE="$(jq -er '.android_version_code' "$RELEASE_JSON")" || die "release.json 缺少 android_version_code"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "version 必须是 x.y.z：$VERSION"
[[ "$CODE" =~ ^[0-9]+$ && "$CODE" -ge 1 ]] || die "android_version_code 必须是正整数：$CODE"
jq -e '.notes | type == "array" and length > 0' "$RELEASE_JSON" >/dev/null || die "release.json 的 notes 不能为空"
jq -e '(.notes_en == null) or ((.notes_en | type == "array") and (.notes_en | length) == (.notes | length))' "$RELEASE_JSON" >/dev/null \
  || die "release.json 的 notes_en 要与 notes 逐条对应（条数相同）；没有英文说明时删掉 notes_en，英文页会显示中文"
log "版本 ${VERSION}（versionCode ${CODE}）"

APK_NAME="note-$VERSION.apk"
WIN_NAME="note-$VERSION-x64-setup.exe"
EXT_NAME="note-clipper-$VERSION.zip"

# ---------- 2. 上一次发布的 manifest（决定历史版本，并防止版本号倒退） ----------
LAST="$WORK/last-manifest.json"
AVAILABLE=""
if [[ $UPLOAD -eq 1 ]]; then
  log "读取远端 $REMOTE_DIR/manifest.json"
  remote "cat '$REMOTE_DIR/manifest.json' 2>/dev/null || true" >"$LAST"
  AVAILABLE="$(remote "cd '$REMOTE_DIR' 2>/dev/null && ls -1 || true" | tr '\n' ' ')"
elif [[ -f "$OUT/manifest.json" ]]; then
  cp "$OUT/manifest.json" "$LAST"
  AVAILABLE="$(cd "$OUT" && ls -1 | tr '\n' ' ')"
fi
[[ -s "$LAST" ]] || rm -f "$LAST"
if [[ -f "$LAST" ]]; then
  jq -e . "$LAST" >/dev/null || die "上次的 manifest.json 不是合法 JSON：$LAST"
  LAST_VERSION="$(jq -r '.version // ""' "$LAST")"
  LAST_CODE="$(jq -r '.apk.version_code // 0' "$LAST")"
  log "上次发布：${LAST_VERSION:-无}（versionCode ${LAST_CODE}）"
  if [[ "$LAST_VERSION" != "$VERSION" && "$CODE" -le "$LAST_CODE" ]]; then
    die "android_version_code $CODE 不大于已发布的 ${LAST_CODE}。安卓不允许低版本覆盖安装，请在 release.json 里调大。"
  fi
else
  log "没有找到上次发布的 manifest，按首次发布处理"
fi

# ---------- 3~5. 构建 ----------
GRADLE_DIR="$ROOT/apps/mobile/android"
APK_BUILT="$GRADLE_DIR/app/build/outputs/apk/release/app-release.apk"
APK_UNSIGNED="$GRADLE_DIR/app/build/outputs/apk/release/app-release-unsigned.apk"

log "检查签名密钥"
CERT_FP="$("$ROOT/scripts/android-keystore.sh")"

if [[ $SKIP_BUILD -eq 0 ]]; then
  log "构建 Web（apps/web）"
  ( cd "$ROOT/apps/web" && { [[ -d node_modules ]] || npm ci; } && npm run build )
  [[ -f "$ROOT/apps/web/dist/index.html" ]] || die "Web 构建后没有 dist/index.html"

  log "同步到安卓工程（cap sync android）"
  ( cd "$ROOT/apps/mobile" && { [[ -d node_modules ]] || npm ci; } && npx cap sync android )

  log "构建签名 release APK"
  rm -f "$APK_BUILT" "$APK_UNSIGNED"
  ( cd "$GRADLE_DIR" && ./gradlew --quiet assembleRelease )
fi
[[ -f "$APK_UNSIGNED" && ! -f "$APK_BUILT" ]] && die "Gradle 产出的是未签名 APK：签名配置没有生效（检查 ~/.config/note/android/keystore.properties）"
[[ -f "$APK_BUILT" ]] || die "找不到 $APK_BUILT"

# ---------- 6. 校验 APK ----------
BT="$SDK/build-tools/$(ls "$SDK/build-tools" | sort -V | tail -1)"
[[ -x "$BT/apksigner" && -x "$BT/aapt2" ]] || die "找不到 apksigner / aapt2：$BT"
log "apksigner verify"
"$BT/apksigner" verify --print-certs "$APK_BUILT" >"$WORK/certs.txt" || die "APK 签名校验失败"
# 只有 v2+ 签名时前缀是「V2 Signer:」，有 v1 时是「Signer #1」；只接受恰好一个签名者
APK_CERT="$(sed -n 's/^.*[Ss]igner[^:]*: certificate SHA-256 digest: //p' "$WORK/certs.txt" | head -1)"
[[ -n "$APK_CERT" ]] || die "读不到 APK 证书指纹"
[[ "$(grep -c 'certificate SHA-256 digest' "$WORK/certs.txt" | tr -d ' ')" -eq 1 ]] || die "APK 签名者数量不是 1"
[[ "$(printf '%s' "$APK_CERT" | norm_fp)" == "$(printf '%s' "$CERT_FP" | norm_fp)" ]] \
  || die "APK 证书指纹与 ~/.config/note/android/release.jks 不一致（可能用了 debug 签名）"
grep -qi 'CN=Android Debug' "$WORK/certs.txt" && die "APK 用的是 debug 证书"

"$BT/aapt2" dump badging "$APK_BUILT" >"$WORK/badging.txt"
B_NAME="$(sed -n "s/.*versionName='\([^']*\)'.*/\1/p" "$WORK/badging.txt" | head -1)"
B_CODE="$(sed -n "s/.*versionCode='\([^']*\)'.*/\1/p" "$WORK/badging.txt" | head -1)"
B_MIN="$(sed -n "s/^minSdkVersion:'\([0-9]*\)'.*/\1/p" "$WORK/badging.txt" | head -1)"
[[ "$B_NAME" == "$VERSION" && "$B_CODE" == "$CODE" ]] \
  || die "APK 内版本 $B_NAME/$B_CODE 与 release.json $VERSION/$CODE 不一致（--skip-build 时请先完整构建一次）"
case "$B_MIN" in
  21) MIN_ANDROID=5.0 ;; 22) MIN_ANDROID=5.1 ;; 23) MIN_ANDROID=6.0 ;; 24) MIN_ANDROID=7.0 ;; 25) MIN_ANDROID=7.1 ;;
  26) MIN_ANDROID=8.0 ;; 27) MIN_ANDROID=8.1 ;; 28) MIN_ANDROID=9 ;; 29) MIN_ANDROID=10 ;; 30) MIN_ANDROID=11 ;;
  31) MIN_ANDROID=12 ;; 32) MIN_ANDROID=12L ;; 33) MIN_ANDROID=13 ;; 34) MIN_ANDROID=14 ;; 35) MIN_ANDROID=15 ;;
  *) die "未知 minSdkVersion：$B_MIN" ;;
esac
log "APK 校验通过：${B_NAME}（${B_CODE}），minSdk ${B_MIN}（Android $MIN_ANDROID+），证书 $APK_CERT"

# 签名连续性：本机密钥必须与上次发布的证书一致。换了机器又没恢复备份时，keystore 脚本会生成新密钥，
# 用它发布的包无法覆盖安装已有用户的应用，这里直接拦下
if [[ -f "$LAST" ]]; then
  LAST_CERT="$(jq -r '.apk.cert_sha256 // ""' "$LAST")"
  if [[ -n "$LAST_CERT" && "$(printf '%s' "$LAST_CERT" | norm_fp)" != "$(printf '%s' "$CERT_FP" | norm_fp)" ]]; then
    die "签名证书与上次发布的不一致（上次 ${LAST_CERT}，本机 ${CERT_FP}）。请从备份恢复 ~/.config/note/android/，不要用新密钥发布。"
  fi
fi

# ---------- 7. Windows 安装包（可选） ----------
if [[ $BUILD_WIN -eq 1 && $SKIP_BUILD -eq 0 ]]; then
  [[ -x "$ROOT/apps/desktop/scripts/build-windows.sh" ]] || die "找不到 apps/desktop/scripts/build-windows.sh"
  log "构建 Windows 安装包（apps/desktop/scripts/build-windows.sh）"
  "$ROOT/apps/desktop/scripts/build-windows.sh"
fi
WIN_SRC="${NOTE_WINDOWS_INSTALLER:-}"
WIN_SIGNED=0
if [[ -z "$WIN_SRC" && -d "$ROOT/apps/desktop" ]]; then
  # 只认 apps/desktop/scripts/build-windows.sh 的产物（它写 run.json 并按签名状态命名）：
  # 已签名 note-setup-<版本>-x64.exe 优先，其次未签名 note-setup-<版本>-x64-unsigned.exe。
  # 不再回退到 Tauri 原始 NSIS 产物，免得把未签名包当成正式版发出去。
  if [[ -f "$ROOT/apps/desktop/dist/note-setup-${VERSION}-x64.exe" ]]; then
    WIN_SRC="$ROOT/apps/desktop/dist/note-setup-${VERSION}-x64.exe"; WIN_SIGNED=1
  elif [[ -f "$ROOT/apps/desktop/dist/note-setup-${VERSION}-x64-unsigned.exe" ]]; then
    WIN_SRC="$ROOT/apps/desktop/dist/note-setup-${VERSION}-x64-unsigned.exe"
  fi
elif [[ -n "$WIN_SRC" && "$WIN_SRC" != *-unsigned.exe ]]; then
  WIN_SIGNED=1
fi
if [[ "$WIN_SIGNED" == 0 ]]; then WIN_NAME="note-$VERSION-x64-setup-unsigned.exe"; fi
if [[ -n "$WIN_SRC" ]]; then
  [[ -f "$WIN_SRC" ]] || die "NOTE_WINDOWS_INSTALLER 指向的文件不存在：$WIN_SRC"
  case "$WIN_SRC" in *"$VERSION"*) ;; *) die "Windows 安装包文件名里没有版本号 ${VERSION}，可能是旧产物：$WIN_SRC" ;; esac
  log "纳入 Windows 安装包：$WIN_SRC"
else
  warn "没有找到 $VERSION 的 Windows 安装包（apps/desktop/dist/note-setup-${VERSION}-x64.exe，可先运行 apps/desktop/scripts/build-windows.sh），本次只发布安卓；发布页不显示 Windows 下载"
fi

# ---------- 7b. 浏览器扩展「笔记剪藏」 ----------
EXT_SRC="$ROOT/apps/clipper/dist/$EXT_NAME"
if [[ $SKIP_BUILD -eq 0 ]]; then
  log "打包浏览器扩展（apps/clipper/pack.sh）"
  "$ROOT/apps/clipper/pack.sh" >&2 || die "浏览器扩展打包失败"
fi
if [[ -f "$EXT_SRC" ]]; then
  command -v unzip >/dev/null || die "缺少命令：unzip"
  unzip -tqq "$EXT_SRC" >/dev/null || die "扩展 zip 已损坏：$EXT_SRC"
  # zip 里必须是一个 note-clipper/ 文件夹，manifest 版本与 release.json 一致，并带固定扩展 ID 的 key
  EXT_MANIFEST="$(unzip -p "$EXT_SRC" note-clipper/manifest.json 2>/dev/null)" || die "扩展 zip 里没有 note-clipper/manifest.json"
  E_VER="$(printf '%s' "$EXT_MANIFEST" | jq -r '.version // ""')"
  [[ "$E_VER" == "$VERSION" ]] || die "扩展 zip 内版本 ${E_VER:-无} 与 release.json $VERSION 不一致（--skip-build 时请先运行 apps/clipper/pack.sh）"
  [[ "$(printf '%s' "$EXT_MANIFEST" | jq -r '.manifest_version')" == 3 ]] || die "扩展 manifest_version 不是 3"
  printf '%s' "$EXT_MANIFEST" | jq -e '.key | type == "string" and length > 0' >/dev/null \
    || die "扩展 manifest 缺少 key：扩展 ID 会随目录变化，升级后设置会丢失"
  EXT_MIN_CHROME="$(printf '%s' "$EXT_MANIFEST" | jq -r '.minimum_chrome_version // ""')"
  log "扩展校验通过：${EXT_NAME}（版本 ${E_VER}${EXT_MIN_CHROME:+，Chrome ${EXT_MIN_CHROME}+}）"
else
  EXT_SRC=""
  warn "没有找到 apps/clipper/dist/$EXT_NAME（可先运行 apps/clipper/pack.sh），本次不发布浏览器扩展；发布页不显示扩展卡片，「设置 → 客户端」的扩展卡片只给「打开下载页」"
fi

# ---------- 8. 生成 dist-release/ ----------
mkdir -p "$OUT"
cp -f "$APK_BUILT" "$WORK/$APK_NAME"
[[ -n "$WIN_SRC" ]] && cp -f "$WIN_SRC" "$WORK/$WIN_NAME"
[[ -n "$EXT_SRC" ]] && cp -f "$EXT_SRC" "$WORK/$EXT_NAME"
APK_SHA="$(sha256 "$WORK/$APK_NAME")"

if [[ -f "$LAST" && "$(jq -r '.version' "$LAST")" == "$VERSION" ]]; then
  OLD_SHA="$(jq -r '.apk.sha256 // ""' "$LAST")"
  if [[ -n "$OLD_SHA" && "$OLD_SHA" != "$APK_SHA" ]]; then
    if [[ $UPLOAD -eq 1 ]]; then
      die "版本 $VERSION 已发布过且安装包内容不同。同一个版本号不能换包（用户无法覆盖安装），请在 release.json 升版本。"
    fi
    warn "本地已有 $VERSION 的不同构建，将覆盖本地产物（未上传，不影响用户）"
  fi
  if [[ -n "$EXT_SRC" ]]; then
    OLD_EXT_SHA="$(jq -r '.extension.sha256 // ""' "$LAST")"
    if [[ -n "$OLD_EXT_SHA" && "$OLD_EXT_SHA" != "$(sha256 "$WORK/$EXT_NAME")" ]]; then
      if [[ $UPLOAD -eq 1 ]]; then
        die "版本 $VERSION 的浏览器扩展已发布过且内容不同（apps/clipper 有改动）。同一个版本号不能换包，请在 release.json 升版本。"
      fi
      warn "本地已有 $VERSION 的不同扩展 zip，将覆盖本地产物（未上传，不影响用户）"
    fi
  fi
fi

export RELEASE_JSON OUT_MANIFEST="$WORK/manifest.json" LAST_MANIFEST="$LAST" AVAILABLE_FILES="$AVAILABLE"
APK_BYTES="$(fsize "$WORK/$APK_NAME")"
export APK_FILE="$APK_NAME" APK_BYTES APK_SHA256="$APK_SHA" APK_VERSION_CODE="$B_CODE" \
  APK_MIN_SDK="$B_MIN" APK_MIN_ANDROID="$MIN_ANDROID" APK_CERT_SHA256="$CERT_FP"
if [[ -n "$WIN_SRC" ]]; then
  WIN_BYTES="$(fsize "$WORK/$WIN_NAME")"
  WIN_SHA256="$(sha256 "$WORK/$WIN_NAME")"
  export WIN_FILE="$WIN_NAME" WIN_BYTES WIN_SHA256 WIN_SIGNED
else
  unset WIN_FILE WIN_BYTES WIN_SHA256 || true
fi
if [[ -n "$EXT_SRC" ]]; then
  EXT_BYTES="$(fsize "$WORK/$EXT_NAME")"
  EXT_SHA256="$(sha256 "$WORK/$EXT_NAME")"
  export EXT_FILE="$EXT_NAME" EXT_BYTES EXT_SHA256 EXT_MIN_CHROME
else
  unset EXT_FILE EXT_BYTES EXT_SHA256 EXT_MIN_CHROME || true
fi
KEEP="$(node "$ROOT/scripts/release-manifest.mjs")"
node "$ROOT/apps/download/build.mjs" "$WORK/manifest.json" "$WORK/page" >/dev/null
mv "$WORK/page/index.html" "$WORK/index.html"
[[ -s "$WORK/page/en/index.html" && -s "$WORK/page/site/en/index.html" ]] || die "生成器没有输出英文页（en/index.html、site/en/index.html）"

# latest.json：Windows 客户端自动更新读取（tauri-plugin-updater）。签名由 build-windows.sh 用仓库外的私钥生成，
# 对安装包字节签名；客户端下载后用内置公钥校验，签名不对不会安装
rm -f "$OUT/latest.json"
if [[ -n "$WIN_SRC" ]]; then
  if [[ -s "$WIN_SRC.sig" ]]; then
    jq -n \
      --arg v "$VERSION" \
      --arg notes "$(jq -r '(.notes // []) | join("\n")' "$RELEASE_JSON")" \
      --arg date "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
      --arg sig "$(cat "$WIN_SRC.sig")" \
      --arg url "${PUBLIC_URL}${WIN_NAME}" \
      '{version: $v, notes: $notes, pub_date: $date, platforms: {"windows-x86_64": {signature: $sig, url: $url}}}' >"$WORK/latest.json"
    log "生成 latest.json（Windows 自动更新）"
  else
    warn "Windows 安装包没有更新签名（$WIN_SRC.sig），本次不生成 latest.json，已安装的客户端不会自动更新"
  fi
fi

# SHA256SUMS：本次新安装包，供远端校验
SUM_FILES="$APK_NAME"
[[ -n "$WIN_SRC" ]] && SUM_FILES="$SUM_FILES $WIN_NAME"
[[ -n "$EXT_SRC" ]] && SUM_FILES="$SUM_FILES $EXT_NAME"
# shellcheck disable=SC2086  # 文件名不含空格
( cd "$WORK" && shasum -a 256 $SUM_FILES >SHA256SUMS )

# 本地产物：先放安装包，最后替换 manifest 和页面；删掉不再引用的旧安装包
mv -f "$WORK/$APK_NAME" "$OUT/$APK_NAME"
[[ -n "$WIN_SRC" ]] && mv -f "$WORK/$WIN_NAME" "$OUT/$WIN_NAME"
[[ -n "$EXT_SRC" ]] && mv -f "$WORK/$EXT_NAME" "$OUT/$EXT_NAME"
cp -f "$WORK/SHA256SUMS" "$OUT/SHA256SUMS"
mv -f "$WORK/manifest.json" "$OUT/manifest.json"
mv -f "$WORK/index.html" "$OUT/index.html"
[[ -f "$WORK/latest.json" ]] && mv -f "$WORK/latest.json" "$OUT/latest.json"
rm -rf "$OUT/site" && mv "$WORK/page/site" "$OUT/site"
rm -rf "$OUT/en" && mv "$WORK/page/en" "$OUT/en"
for f in "$OUT"/note-*.apk "$OUT"/note-*-setup*.exe "$OUT"/note-clipper-*.zip; do
  [[ -e "$f" ]] || continue
  b="$(basename "$f")"
  if ! printf '%s\n' "$KEEP" | grep -qxF "$b"; then
    log "删除本地旧安装包 $b"
    rm -f "$f"
  fi
done
log "本地产物：$OUT"
( cd "$OUT" && ls -l | sed 1d >&2 )

# ---------- 9. 上传（可选） ----------
if [[ $UPLOAD -eq 0 ]]; then
  log "完成（未上传）。预览：cd dist-release && python3 -m http.server；上传：scripts/release-clients.sh --upload --skip-build"
  exit 0
fi

TS="$(date +%Y%m%d-%H%M%S)"
STAGE="$REMOTE_DIR/.staging-$TS"
UPLOAD_FILES="$APK_NAME manifest.json index.html site en SHA256SUMS"
[[ -f "$OUT/latest.json" ]] && UPLOAD_FILES="$UPLOAD_FILES latest.json"
[[ -n "$WIN_SRC" ]] && UPLOAD_FILES="$WIN_NAME $UPLOAD_FILES"
[[ -n "$EXT_SRC" ]] && UPLOAD_FILES="$EXT_NAME $UPLOAD_FILES"
log "上传到 $STAGE"
# shellcheck disable=SC2086
COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata -czf - -C "$OUT" $UPLOAD_FILES \
  | remote "$SUDO mkdir -p '$STAGE' && $SUDO tar -xzf - -C '$STAGE'"

log "远端校验并切换"
KEEP_SP="$(printf '%s' "$KEEP" | tr '\n' ' ')"   # 文件名只含 [A-Za-z0-9._-]，可安全放进单引号
remote "$SUDO bash -s -- '$REMOTE_DIR' '$STAGE' '$KEEP_SP'" <<'REMOTE' || die "远端切换失败：安装包放入前出错时线上保持原样；staging 已清理"
set -euo pipefail
DIR="$1"; STAGE="$2"; KEEP="$3"
trap 'rm -rf -- "$STAGE"' EXIT
say() { printf '[remote] %s\n' "$*"; }
sum() { if command -v sha256sum >/dev/null; then sha256sum "$1" | awk '{print $1}'; else shasum -a 256 "$1" | awk '{print $1}'; fi; }

cd "$STAGE"
while read -r want name; do
  [[ -n "$name" ]] || continue
  name="${name#\*}"
  got="$(sum "$name")"
  [[ "$got" == "$want" ]] || { echo "[remote] $name 校验失败：$got ≠ $want" >&2; exit 1; }
  say "校验通过 $name"
done <SHA256SUMS
for f in manifest.json index.html site/index.html en/index.html site/en/index.html; do
  [[ -s "$f" ]] || { echo "[remote] 缺少 $f" >&2; exit 1; }
done

chmod 755 "$DIR"
# 服务以 note 用户运行（deploy/README.md）；以 root 执行时把文件交给 note
OWNER=""
if [[ "$(id -u)" == 0 ]] && id note >/dev/null 2>&1; then OWNER=note:note; fi
[[ -n "$OWNER" ]] && chown -R "$OWNER" "$DIR" ./*
# 1) 先放安装包（同一文件系统内 mv 是原子重命名）。已存在同名文件时必须内容一致
while read -r want name; do
  [[ -n "$name" ]] || continue
  name="${name#\*}"
  if [[ -e "$DIR/$name" ]]; then
    [[ "$(sum "$DIR/$name")" == "$want" ]] || { echo "[remote] 线上已有不同内容的 ${name}，拒绝覆盖" >&2; exit 1; }
    say "已存在且一致 $name"
  else
    chmod 644 "$name"
    mv -f "$name" "$DIR/$name"
    say "放入 $name"
  fi
done <SHA256SUMS
# 2) 引用的上一版本安装包必须在线上
for f in $KEEP; do
  [[ -e "$DIR/$f" ]] || { echo "[remote] manifest 引用的 $f 不在线上" >&2; exit 1; }
done
# 页面目录整目录替换：先把新目录放到旁边，再两次重命名（以 . 开头的目录服务端不提供）。
# site/ 是官网（含英文 site/en/），en/ 是英文下载页
swap_dir() {
  local d="$1"
  find "$d" -type d -exec chmod 755 {} + && find "$d" -type f -exec chmod 644 {} +
  rm -rf -- "$DIR/.$d-new" "$DIR/.$d-old"
  mv "$d" "$DIR/.$d-new"
  if [[ -d "$DIR/$d" ]]; then mv "$DIR/$d" "$DIR/.$d-old"; fi
  mv "$DIR/.$d-new" "$DIR/$d"
  rm -rf -- "$DIR/.$d-old"
}
# 3) 最后替换数据与页面。英文下载页先换：新的中文页会把英文浏览器跳到 en/，en/ 要先就位
swap_dir en
say "已切换英文下载页 en/"
chmod 644 manifest.json index.html
mv -f manifest.json "$DIR/manifest.json"
mv -f index.html "$DIR/index.html"
say "已切换 manifest.json 与 index.html"
# Windows 自动更新信息：安装包已经就位后再切换
if [[ -f latest.json ]]; then
  chmod 644 latest.json
  mv -f latest.json "$DIR/latest.json"
  say "已切换 latest.json"
fi
swap_dir site
say "已切换官网 site/"
# 4) 删除 manifest 不再引用的安装包与扩展 zip（当前与全部历史版本都保留）
for f in "$DIR"/note-*.apk "$DIR"/note-*-setup*.exe "$DIR"/note-clipper-*.zip; do
  [[ -e "$f" ]] || continue
  b="$(basename "$f")"
  keep=0
  for k in $KEEP; do [[ "$k" == "$b" ]] && keep=1; done
  if [[ $keep -eq 0 ]]; then rm -f -- "$f"; say "删除旧安装包 $b"; fi
done
rm -f -- "$DIR/SHA256SUMS"
# 清理以前失败留下的 staging（超过 1 天）
find "$DIR" -maxdepth 1 -name '.staging-*' -type d -mtime +0 -exec rm -rf {} + 2>/dev/null || true
say "完成"
REMOTE

log "已发布 $VERSION"
if command -v curl >/dev/null; then
  ONLINE="$(curl -fsS --max-time 10 "${PUBLIC_URL}manifest.json" 2>/dev/null | jq -r '.version // empty' 2>/dev/null || true)"
  if [[ "$ONLINE" == "$VERSION" ]]; then
    log "线上 ${PUBLIC_URL}manifest.json 已是 $VERSION"
  else
    warn "线上 ${PUBLIC_URL}manifest.json 读到的版本是「${ONLINE:-读取失败}」，请检查服务端下载目录路由"
  fi
fi

# ---------- GitHub release（可选） ----------
if [[ "$GITHUB" == 1 ]]; then
  command -v gh >/dev/null || die "缺少 gh"
  TAG="v$VERSION"
  [[ -z "$(git -C "$ROOT" status --porcelain -- release.json apps/server apps/mobile apps/desktop apps/download apps/clipper scripts)" ]] \
    || die "发布相关目录有未提交的改动，先提交再建 GitHub release"
  if ! git -C "$ROOT" rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
    git -C "$ROOT" tag -a "$TAG" -m "$VERSION"
  fi
  git -C "$ROOT" push -q origin "$TAG"
  NOTES="$WORK/github-notes.md"
  {
    echo "## 更新内容"
    jq -r '.notes[] | "- " + .' "$RELEASE_JSON"
    echo
    echo "## 下载"
    echo "- 网站发布页：$PUBLIC_URL"
    echo "- 电脑也可以直接在浏览器使用：https://www.niuwancheng.cn/note/"
    echo
    echo "校验值见 \`SHA256SUMS\`。安卓签名证书 SHA-256：\`$(jq -r '.apk.cert_sha256 // empty' "$OUT/manifest.json")\`"
    if ls "$OUT"/note-"$VERSION"-*-unsigned.exe >/dev/null 2>&1; then
      echo
      echo "Windows 安装包没有代码签名，首次运行会出现 SmartScreen 提示，点「更多信息 → 仍要运行」。"
    fi
    if [[ -f "$OUT/note-clipper-$VERSION.zip" ]]; then
      echo
      echo "浏览器扩展「笔记剪藏」（\`note-clipper-$VERSION.zip\`，Chrome / Edge）：解压后在 \`chrome://extensions\` 或 \`edge://extensions\` 开启开发者模式，点「加载已解压的扩展程序」选 \`note-clipper\` 文件夹。升级时解压覆盖原文件夹，再点「重新加载」，设置会保留。"
    fi
  } > "$NOTES"
  ASSETS=("$OUT/note-$VERSION.apk" "$OUT/SHA256SUMS")
  for f in "$OUT"/note-"$VERSION"-*setup*.exe; do [[ -e "$f" ]] && ASSETS+=("$f"); done
  [[ -f "$OUT/note-clipper-$VERSION.zip" ]] && ASSETS+=("$OUT/note-clipper-$VERSION.zip")
  if gh release view "$TAG" --repo walt7870/note >/dev/null 2>&1; then
    log "GitHub release $TAG 已存在，覆盖上传附件"
    gh release upload "$TAG" --repo walt7870/note --clobber "${ASSETS[@]}"
  else
    gh release create "$TAG" --repo walt7870/note --title "笔记 $VERSION" --notes-file "$NOTES" "${ASSETS[@]}"
  fi
  log "GitHub release：https://github.com/walt7870/note/releases/tag/$TAG"
fi
