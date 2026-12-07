#!/usr/bin/env bash
# 构建 macOS .app，仅用于在本机做功能冒烟（窗口、托盘、快捷键、单实例），不作为发布产物。
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
version="$("$here/scripts/version.sh")"
[[ -f "$here/../web/dist/index.html" ]] || { echo "缺少 apps/web/dist，请先构建 apps/web" >&2; exit 1; }
cd "$here"
cargo tauri build --bundles app --config "{\"version\":\"$version\"}"
ls -d "$here/src-tauri/target/release/bundle/macos/"*.app
