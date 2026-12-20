#!/usr/bin/env bash
# 打包「笔记剪藏」扩展：apps/clipper/dist/note-clipper-<版本>.zip
# - 版本取仓库根目录 release.json 的 version，写进打包副本的 manifest.json；
# - zip 里是一个文件夹 note-clipper/（解压后整个文件夹拿去「加载已解压的扩展程序」）；
# - 去掉测试、打包脚本与系统文件；文件时间固定、按名称排序，同一份源码打出的 zip 字节相同。
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
version="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$root/release.json")"
# 独立发布的插件可领先整套客户端一个补丁版本，完整发布升级后仍跟随 release.json。
version="$(python3 - "$version" "$here/manifest.json" <<'PYVERSION'
import sys,json
print(max(sys.argv[1],json.load(open(sys.argv[2]))["version"],key=lambda v:tuple(map(int,v.split(".")))))
PYVERSION
)"
if [[ ! "$version" =~ ^[0-9]+(\.[0-9]+){0,3}$ ]]; then
  echo "release.json 的 version 不是浏览器扩展能用的格式（1–4 段数字）：$version" >&2
  exit 1
fi
out="$here/dist"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
pkg="$stage/note-clipper"
mkdir -p "$pkg" "$out"
for f in manifest.json background.js README.md; do cp "$here/$f" "$pkg/"; done
for d in _locales lib adapters content ui vendor icons; do cp -R "$here/$d" "$pkg/"; done
find "$pkg" -name '.DS_Store' -delete
python3 - "$pkg/manifest.json" "$version" <<'PY'
import json, sys
p, v = sys.argv[1], sys.argv[2]
m = json.load(open(p, encoding="utf-8"))
m["version"] = v
open(p, "w", encoding="utf-8").write(json.dumps(m, ensure_ascii=False, indent=2) + "\n")
PY
# 不能带进安装包的东西：密钥文件
if grep -rIlE -- '-----BEGIN (RSA )?PRIVATE KEY-----|note_[A-Za-z0-9_-]{30,}' "$pkg" >/dev/null; then
  echo "打包内容里发现疑似密钥或令牌，已停止" >&2
  exit 1
fi
zip_path="$out/note-clipper-$version.zip"
rm -f "$zip_path"
find "$pkg" -exec touch -t 202001010000 {} +
(cd "$stage" && find note-clipper -type f | LC_ALL=C sort | zip -qX -D "$zip_path" -@)
echo "已生成 ${zip_path}（版本 ${version}）"
shasum -a 256 "$zip_path"
