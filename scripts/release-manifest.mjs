#!/usr/bin/env node
// 由 scripts/release-clients.sh 调用：根据本次构建结果和「上一次发布的 manifest」生成新的 manifest.json。
// 输入全部来自环境变量（见 release-clients.sh），输出写到 $OUT_MANIFEST。
//
// previous 规则：
//   - 上次发布的版本 ≠ 本次版本：上次的 current 变成 previous（去掉它自己的 previous）。
//   - 上次发布的版本 = 本次版本（重复执行）：沿用上次的 previous 和 released_at，不把自己当成上一版。
//   - previous 里的安装包必须在 $AVAILABLE_FILES（本地或远端实际存在的文件，空格分隔）里，否则去掉对应条目。
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const env = (k, required = true) => {
  const v = process.env[k];
  if (required && !v) throw new Error(`缺少环境变量 ${k}`);
  return v ?? '';
};

const release = JSON.parse(readFileSync(env('RELEASE_JSON'), 'utf8'));
const last = existsSync(env('LAST_MANIFEST', false) || '/nonexistent') ? JSON.parse(readFileSync(env('LAST_MANIFEST'), 'utf8')) : null;
const available = new Set(env('AVAILABLE_FILES', false).split(/\s+/).filter(Boolean));

function nowShanghai() {
  // 2026-12-06T18:40:00+08:00
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 19) + '+08:00';
}

const apk = {
  file: env('APK_FILE'),
  display_name: `笔记-${release.version}.apk`,
  bytes: Number(env('APK_BYTES')),
  sha256: env('APK_SHA256'),
  version_code: Number(env('APK_VERSION_CODE')),
  min_sdk: Number(env('APK_MIN_SDK')),
  min_android: env('APK_MIN_ANDROID'),
  cert_sha256: env('APK_CERT_SHA256'),
};
const windows = process.env.WIN_FILE
  ? {
      file: env('WIN_FILE'),
      display_name: `笔记-${release.version}-Windows-x64-安装程序.exe`,
      bytes: Number(env('WIN_BYTES')),
      sha256: env('WIN_SHA256'),
      min_os: 'Windows 10/11 64 位',
      // 未签名时 Windows SmartScreen 会拦截，发布页据此显示说明
      signed: process.env.WIN_SIGNED === '1',
      requires: ['WebView2'],
    }
  : undefined;

function keepPkg(pkg) {
  return pkg && pkg.file && available.has(pkg.file) ? pkg : undefined;
}
function asPrevious(m) {
  if (!m || !m.version) return undefined;
  const p = { version: m.version, released_at: m.released_at, notes: m.notes ?? [], apk: keepPkg(m.apk), windows: keepPkg(m.windows) };
  return p.apk || p.windows ? p : undefined;
}

let previous;
let releasedAt = nowShanghai();
if (last && last.version === release.version) {
  previous = last.previous ? asPrevious(last.previous) : undefined;
  // 内容没变（重复执行、只改说明）时保留原发布时间
  const sameApk = last.apk?.sha256 === apk.sha256;
  const sameWin = (last.windows?.sha256 ?? null) === (windows?.sha256 ?? null);
  if (sameApk && sameWin && last.released_at) releasedAt = last.released_at;
} else {
  previous = asPrevious(last);
}

const manifest = {
  schema: 1,
  name: '笔记',
  version: release.version,
  released_at: releasedAt,
  notes: release.notes ?? [],
  web_url: 'https://www.niuwancheng.cn/note/',
  apk,
  ...(windows ? { windows } : {}),
  ...(previous ? { previous } : {}),
};
// 扁平文件表：服务端（apps/server/src/downloads.rs）按数组里的 file 字段查 display_name，
// 生成 Content-Disposition 的中文文件名；也方便脚本核对。包含当前和上一版本的全部安装包。
manifest.files = [apk, windows, previous?.apk, previous?.windows]
  .filter(Boolean)
  .map((p) => ({ file: p.file, display_name: p.display_name, bytes: p.bytes, sha256: p.sha256 }));
writeFileSync(env('OUT_MANIFEST'), JSON.stringify(manifest, null, 2) + '\n');

// 给 shell 用：需要保留的安装包文件名（current + previous），每行一个
const keep = [apk.file, windows?.file, previous?.apk?.file, previous?.windows?.file].filter(Boolean);
console.log(keep.join('\n'));
