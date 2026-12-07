#!/usr/bin/env bash
# 输出桌面端版本号：优先读仓库根 release.json 的 "version" 字段，不存在时用 tauri.conf.json 里的默认值。
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
root="$(cd "$here/../.." && pwd)"
if [[ -f "$root/release.json" ]]; then
  v="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version)' "$root/release.json")"
else
  v="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version)' "$here/src-tauri/tauri.conf.json")"
fi
# Windows 文件版本只接受 x.y.z 或 x.y.z.w 数字段；预发布后缀（-beta.1）NSIS/MSI 不接受
if ! [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "版本号 '$v' 不是 x.y.z 形式，Windows 安装包不接受" >&2
  exit 1
fi
echo "$v"
