#!/usr/bin/env node
// 由 scripts/release-clients.sh 调用：根据本次构建结果和「上一次发布的 manifest」生成新的 manifest.json。
// 输入全部来自环境变量（见 release-clients.sh），输出写到 $OUT_MANIFEST。
//
// history：全部旧版本（新到旧，不含本次），发布页「历史版本」逐版列出安装包与扩展 zip。
//   由上次的 history（旧 manifest 没有时用它的 previous）加上上次的 current 组成；
//   previous 保留为 history[0]，兼容旧页面与客户端。
//
// 规则：
//   - 上次发布的版本 ≠ 本次版本：上次的 current 排到 history 最前（去掉它自己的 previous/history）。
//   - 上次发布的版本 = 本次版本（重复执行）：沿用上次的 history 和 released_at，不把自己当成旧版本。
//   - history 里的安装包必须在 $AVAILABLE_FILES（本地或远端实际存在的文件，空格分隔）里，否则去掉对应条目；
//     某个版本一个文件都不剩时整版去掉。
//   - 旧 manifest 没有 extension 字段时照常处理：那一版就没有扩展。
//
// notes_en（可选）：release.json 里与 notes 逐条对应的英文更新说明，写进当前版本；英文官网和更新日志用它。
//   history/previous 里已有的 notes_en 照样保留；没有的旧版本由 apps/download/i18n/en.mjs 的 releaseNotes 补上。
//
// released_at：同一版本重复执行时，APK、Windows 包、扩展 zip 三者的 SHA-256 都没变才保留原发布时间；
// 任何一个变了（例如本地新打了扩展包）都算重新发布，用当前时间。
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const env = (k, required = true) => {
  const v = process.env[k];
  if (required && !v) throw new Error(`缺少环境变量 ${k}`);
  return v ?? '';
};

const release = JSON.parse(readFileSync(env('RELEASE_JSON'), 'utf8'));
const last = existsSync(env('LAST_MANIFEST', false) || '/nonexistent') ? JSON.parse(readFileSync(env('LAST_MANIFEST'), 'utf8')) : null;
// 英文更新说明：可选，有就必须和 notes 逐条对应
const notesEn = release.notes_en;
if (notesEn !== undefined) {
  if (!Array.isArray(notesEn) || !notesEn.every((s) => typeof s === 'string' && s.trim())) throw new Error('release.json 的 notes_en 必须是非空字符串数组');
  if (notesEn.length !== (release.notes ?? []).length) throw new Error(`release.json 的 notes_en 有 ${notesEn.length} 条，notes 有 ${(release.notes ?? []).length} 条，需要逐条对应`);
}
const hasEn = (n) => Array.isArray(n) && n.length > 0;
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
// 浏览器扩展「笔记剪藏」：Chrome / Edge 加载已解压的扩展（apps/clipper/pack.sh 打包）
const extension = process.env.EXT_FILE
  ? {
      version: release.version,
      file: env('EXT_FILE'),
      display_name: `笔记剪藏-${release.version}-浏览器扩展.zip`,
      bytes: Number(env('EXT_BYTES')),
      sha256: env('EXT_SHA256'),
      browsers: ['chrome', 'edge'],
      // apps/clipper/manifest.json 的 minimum_chrome_version；没有就不写
      ...(/^\d+$/.test(process.env.EXT_MIN_CHROME || '') ? { min_chrome: process.env.EXT_MIN_CHROME } : {}),
    }
  : undefined;

function keepPkg(pkg) {
  return pkg && pkg.file && available.has(pkg.file) ? pkg : undefined;
}
function asPrevious(m) {
  if (!m || !m.version) return undefined;
  const p = {
    version: m.version, released_at: m.released_at, notes: m.notes ?? [],
    ...(hasEn(m.notes_en) ? { notes_en: m.notes_en } : {}),
    apk: keepPkg(m.apk), windows: keepPkg(m.windows), extension: keepPkg(m.extension),
  };
  if (!p.extension) delete p.extension;
  return p.apk || p.windows || p.extension ? p : undefined;
}

// 上次 manifest 里的旧版本列表：新格式用 history，旧格式只有 previous
function pastOf(m) {
  if (!m) return [];
  if (Array.isArray(m.history)) return m.history;
  return m.previous ? [m.previous] : [];
}

let history;
let releasedAt = nowShanghai();
if (last && last.version === release.version) {
  history = pastOf(last);
  // 内容没变（重复执行、只改说明）时保留原发布时间
  const sameApk = last.apk?.sha256 === apk.sha256;
  const sameWin = (last.windows?.sha256 ?? null) === (windows?.sha256 ?? null);
  const sameExt = (last.extension?.sha256 ?? null) === (extension?.sha256 ?? null);
  if (sameApk && sameWin && sameExt && last.released_at) releasedAt = last.released_at;
} else {
  history = last ? [last, ...pastOf(last)] : [];
}
// 去掉与本次同版本的条目、重复版本和文件已不存在的条目
const seen = new Set([release.version]);
history = history
  .map(asPrevious)
  .filter((p) => p && !seen.has(p.version) && seen.add(p.version));
const previous = history[0];

const manifest = {
  schema: 1,
  name: '笔记',
  version: release.version,
  released_at: releasedAt,
  notes: release.notes ?? [],
  ...(hasEn(notesEn) ? { notes_en: notesEn } : {}),
  web_url: 'https://www.niuwancheng.cn/note/',
  apk,
  ...(windows ? { windows } : {}),
  ...(extension ? { extension } : {}),
  ...(previous ? { previous } : {}),
  ...(history.length ? { history } : {}),
};
// 扁平文件表：服务端（apps/server/src/downloads.rs）按数组里的 file 字段查 display_name，
// 生成 Content-Disposition 的中文文件名；也方便脚本核对。包含当前和全部旧版本的安装包与扩展 zip。
const all = [apk, windows, extension, ...history.flatMap((p) => [p.apk, p.windows, p.extension])].filter(Boolean);
manifest.files = all
  .map((p) => ({ file: p.file, display_name: p.display_name, bytes: p.bytes, sha256: p.sha256 }));
writeFileSync(env('OUT_MANIFEST'), JSON.stringify(manifest, null, 2) + '\n');

// 给 shell 用：需要保留的安装包文件名（当前与全部旧版本），每行一个
console.log(all.map((p) => p.file).join('\n'));
