#!/usr/bin/env bash
# 在 macOS / Linux 上交叉编译 Windows x64 NSIS 安装包（Tauri 官方「Build Windows apps on Linux and macOS」方式）。
# 前置：brew install nsis llvm；rustup target add x86_64-pc-windows-msvc；
#       cargo install --locked tauri-cli --version ^2.13；cargo install --locked cargo-xwin
# 产物（未签名）：apps/desktop/dist/note-setup-<version>-x64-unsigned.exe、同名 .sha256、run.json
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
root="$(cd "$here/../.." && pwd)"
web_dist="$here/../web/dist"
conf="$here/src-tauri/tauri.conf.json"
version="$("$here/scripts/version.sh")"
target=x86_64-pc-windows-msvc

# 应用标识决定 WebView2 用户数据目录 %LOCALAPPDATA%\<identifier>（登录令牌、离线速记队列都在里面），永远不能改
identifier="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).identifier)' "$conf")"
if [[ "$identifier" != "cn.niuwancheng.note" ]]; then
  echo "tauri.conf.json 的 identifier 被改成了 '$identifier'。它决定用户数据目录，改了升级后会丢登录和离线速记，必须保持 cn.niuwancheng.note" >&2
  exit 1
fi

if [[ ! -f "$web_dist/index.html" ]]; then
  echo "缺少 apps/web/dist，请先在 apps/web 执行 npm run build" >&2
  exit 1
fi

# Homebrew 的 llvm 是 keg-only，需要手动放进 PATH（提供 clang-cl、lld-link、llvm-rc、llvm-lib）
for p in /opt/homebrew/opt/llvm/bin /usr/local/opt/llvm/bin; do
  [[ -d "$p" ]] && export PATH="$p:$PATH"
done
# Windows SDK / CRT 缓存放在仓库外，多次构建共用（首次下载约 1 GB）
export XWIN_CACHE_DIR="${XWIN_CACHE_DIR:-$HOME/.cache/cargo-xwin}"

# 自动更新签名：私钥和口令在仓库外（scripts/updater-key.sh 生成），只通过环境变量交给 tauri，不打印
key_dir="${NOTE_UPDATER_KEY_DIR:-$HOME/.config/note/updater}"
if [[ ! -f "$key_dir/updater.key" || ! -f "$key_dir/password" ]]; then
  echo "缺少更新签名密钥（$key_dir），先运行 scripts/updater-key.sh" >&2
  exit 1
fi
TAURI_SIGNING_PRIVATE_KEY="$(cat "$key_dir/updater.key")"
TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$(cat "$key_dir/password")"
export TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD

echo "构建 笔记 ${version}（${target}），Web 资源：${web_dist}"
started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
cd "$here"
cargo tauri build \
  --runner cargo-xwin \
  --target "$target" \
  --bundles nsis \
  --config "{\"version\":\"$version\"}"

bundle_dir="$here/src-tauri/target/$target/release/bundle/nsis"
src="$(ls -t "$bundle_dir"/*_"$version"_x64-setup.exe | head -1)"
mkdir -p "$here/dist"
# 目前没有代码签名：文件名带 -unsigned，避免被当成正式签名版发出去。接入签名后去掉后缀（见 README「代码签名」）
name="note-setup-$version-x64-unsigned.exe"
out="$here/dist/$name"
rm -f "$here/dist/note-setup-$version-x64.exe" "$here/dist/note-setup-$version-x64.exe.sha256" "$here/dist/note-setup-$version-x64.exe.sig"
cp "$src" "$out"
# 自动更新用的签名（对安装包字节签名，与文件名无关）；没有就说明签名环节出了问题，不能发布
[[ -s "$src.sig" ]] || { echo "没有生成更新签名 $src.sig" >&2; exit 1; }
cp "$src.sig" "$out.sig"
sha="$(shasum -a 256 "$out" | awk '{print $1}')"
echo "$sha  $name" > "$out.sha256"

# 打包记录
git_commit="$(git -C "$root" rev-parse HEAD 2>/dev/null || echo unknown)"
if git -C "$root" rev-parse HEAD >/dev/null 2>&1; then
  if [[ -n "$(git -C "$root" status --porcelain 2>/dev/null)" ]]; then git_dirty=true; else git_dirty=false; fi
else
  git_dirty=null
fi
web_index_sha="$(shasum -a 256 "$web_dist/index.html" | awk '{print $1}')"
web_assets="$(cd "$web_dist" && ls assets | tr '\n' ' ')"
RUN_JSON="$here/dist/run.json" \
VERSION="$version" NAME="$name" SHA="$sha" SIZE="$(stat -f %z "$out" 2>/dev/null || stat -c %s "$out")" \
GIT_COMMIT="$git_commit" GIT_DIRTY="$git_dirty" STARTED="$started" FINISHED="$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
IDENTIFIER="$identifier" TARGET="$target" WEB_INDEX_SHA="$web_index_sha" WEB_ASSETS="$web_assets" \
RUSTC="$(rustc --version)" CARGO="$(cargo --version)" TAURI_CLI="$(cargo tauri --version)" \
XWIN="$(cargo xwin --version 2>/dev/null | head -1)" NSIS="$(makensis -VERSION 2>/dev/null)" \
CLANG="$(clang --version | head -1)" NODE="$(node --version)" HOST="$(uname -sm)" \
TAURI_CRATE="$(grep -A1 '^name = "tauri"$' "$here/src-tauri/Cargo.lock" | sed -n 's/^version = "\(.*\)"/\1/p')" \
node -e '
const e = process.env;
const run = {
  product: "笔记",
  identifier: e.IDENTIFIER,
  version: e.VERSION,
  target: e.TARGET,
  signed: false,
  artifact: { file: e.NAME, bytes: Number(e.SIZE), sha256: e.SHA },
  git: { commit: e.GIT_COMMIT, dirty: e.GIT_DIRTY === "null" ? null : e.GIT_DIRTY === "true" },
  web: { index_html_sha256: e.WEB_INDEX_SHA, assets: e.WEB_ASSETS.trim().split(/\s+/) },
  nsis: { install_mode: "currentUser", compression: "lzma (solid)", webview2: "downloadBootstrapper" },
  tools: { host: e.HOST, rustc: e.RUSTC, cargo: e.CARGO, tauri_crate: e.TAURI_CRATE, tauri_cli: e.TAURI_CLI,
           cargo_xwin: e.XWIN, makensis: e.NSIS, clang: e.CLANG, node: e.NODE },
  started_at: e.STARTED,
  finished_at: e.FINISHED,
};
require("fs").writeFileSync(e.RUN_JSON, JSON.stringify(run, null, 2) + "\n");
'
cat "$out.sha256"
ls -lh "$out" "$here/dist/run.json"
