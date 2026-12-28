#!/usr/bin/env node
// 用 manifest.json 生成官网与下载页（数据直接写进 HTML，不依赖脚本也能浏览和下载）。
// 用法：node apps/download/build.mjs <manifest.json> <输出目录>
//
// 输出目录对应服务器上的下载目录（$NOTE_DATA_DIR/downloads/）：
//   index.html                下载页      {BASE}/download/
//   site/index.html           官网首页    {BASE}/site/
//   site/features/index.html  产品介绍
//   site/guide/index.html     使用指南
//   site/changelog/index.html 更新日志
//   site/assets/*             截图（apps/download/assets，capture-shots.mjs 生成；两种语言共用）
//   en/index.html             英文下载页  {BASE}/download/en/
//   site/en/…                 英文官网    {BASE}/site/en/（features/、guide/、changelog/ 同上）
//
// 文案在 i18n/zh.mjs、i18n/en.mjs；构建前检查两份语言文件的键集合一致，不一致即失败。
//
// 样式来自主题包 packages/theme 的 crisp 预设：主题 CSS 变量整段内联进每个页面，页面没有外部请求（截图除外，同站）。
// 优先用主题源码现场生成（Node ≥ 22.18 可直接运行 .ts），不行时读 packages/theme/dist/theme-crisp.css。
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { context, page, SITE_CSS, ORIGIN, safeFile } from './lib.mjs';
import { checkPacks, LANGS } from './i18n/index.mjs';
import { homePage } from './pages/home.mjs';
import { downloadPage, DOWNLOAD_CSS } from './pages/download.mjs';
import { featuresPage, FEATURES_CSS } from './pages/features.mjs';
import { guidePage, GUIDE_CSS } from './pages/guide.mjs';
import { changelogPage, CHANGELOG_CSS } from './pages/changelog.mjs';

const [manifestPath, outDir] = process.argv.slice(2);
if (!manifestPath || !outDir) {
  console.error('用法：node apps/download/build.mjs <manifest.json> <输出目录>');
  process.exit(2);
}
const problems = checkPacks();
if (problems.length) {
  console.error(`语言文件不一致（apps/download/i18n/zh.mjs 与 en.mjs）：\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
const m = JSON.parse(readFileSync(manifestPath, 'utf8'));
if (!m.version) throw new Error('manifest 缺少 version');

const themeDir = new URL('../../packages/theme/', import.meta.url);
const preset = JSON.parse(readFileSync(new URL('presets/crisp.json', themeDir), 'utf8'));

async function themeCss() {
  try {
    const t = await import(new URL('src/index.ts', themeDir).href);
    const theme = t.resolveTheme({ site: null, personal: null });
    if (theme.base !== 'crisp') throw new Error(`默认预设不是 crisp：${theme.base}`);
    return t.buildCss(theme);
  } catch (e) {
    const dist = new URL('dist/theme-crisp.css', themeDir);
    if (existsSync(dist)) return readFileSync(dist, 'utf8');
    throw new Error(`无法生成主题 CSS（${e.message}）。请用 Node ≥ 22.18，或先执行 (cd packages/theme && npm run build)`);
  }
}

// 下载页「用手机扫码」的二维码（与 Android 按钮共用本版 APK），生成时画成内联 SVG。
// apps/download 没有自己的依赖，借用 apps/web 的 qrcode-generator（发布脚本会先在 apps/web 执行 npm ci）。
function qrSvg(text, label) {
  let qrcode;
  try {
    qrcode = createRequire(new URL('../web/package.json', import.meta.url))('qrcode-generator');
  } catch (e) {
    throw new Error(`找不到 qrcode-generator（${e.message}）。请先执行 (cd apps/web && npm ci)`);
  }
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  const quiet = 4;
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!q.isDark(r, c)) continue;
      let len = 1;
      while (c + len < n && q.isDark(r, c + len)) len++;
      d += `M${c + quiet} ${r + quiet}h${len}v1h-${len}z`;
      c += len - 1;
    }
  }
  const s = n + quiet * 2;
  // 二维码固定白底黑码（不跟随主题），深色模式下也能扫
  return `<svg viewBox="0 0 ${s} ${s}" width="164" height="164" shape-rendering="crispEdges" role="img" aria-label="${label}"><rect width="${s}" height="${s}" fill="#ffffff"/><path d="${d}" fill="#000000"/></svg>`;
}

const hex = (s) => {
  if (!/^#[0-9a-f]{6}$/i.test(s || '')) throw new Error(`crisp.json 颜色格式不对：${s}`);
  return s;
};
const accent = hex(preset.colors.light.accent);
const onAccent = hex(preset.colors.light.on_accent);
const favicon = ('data:image/svg+xml,' + encodeURIComponent(
  `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' rx='14' fill='${accent}'/>` +
    `<rect x='18' y='14' width='28' height='36' rx='3' fill='${onAccent}'/></svg>`,
)).replace(/"/g, '%22');

const theme = (await themeCss()).trim();
if (/<\/style/i.test(theme)) throw new Error('主题 CSS 里出现了 </style');
const common = { favicon, themeLight: hex(preset.colors.light.bg), themeDark: hex(preset.colors.dark.bg), manifest: m };

// 每种语言一套：中文在原地址，英文在 en/ 与 site/en/。两种语言使用同一个安装包
const pages = [];
for (const lang of LANGS) {
  const L = context(lang);
  const apk = safeFile(m.apk?.file);
  const qr = apk ? qrSvg(ORIGIN + L.U.pkg + apk, L.t('qr.aria')) : '';
  const dl = lang === 'zh' ? '' : `${lang}/`;
  const site = lang === 'zh' ? 'site/' : `site/${lang}/`;
  pages.push(
    [`${dl}index.html`, downloadPage(m, qr, L), DOWNLOAD_CSS, L],
    [`${site}index.html`, homePage(m, L), DOWNLOAD_CSS, L],
    [`${site}features/index.html`, featuresPage(m, L), FEATURES_CSS, L],
    [`${site}guide/index.html`, guidePage(m, L), GUIDE_CSS, L],
    [`${site}changelog/index.html`, changelogPage(m, L), CHANGELOG_CSS, L],
  );
}

// 每个页面用到的 var(--x) 都必须由主题 CSS 或页面样式定义，否则会静默失效
const definedIn = (css) => new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((x) => x[1]));

rmSync(join(outDir, 'site'), { recursive: true, force: true });
for (const lang of LANGS) if (lang !== 'zh') rmSync(join(outDir, lang), { recursive: true, force: true });
for (const [rel, p, extraCss, L] of pages) {
  const css = `${theme}\n${SITE_CSS}\n${extraCss}`;
  const html = page({ ...common, ...p, css, L });
  const defined = definedIn(css);
  const missing = [...new Set([...html.matchAll(/var\((--[a-z0-9-]+)/g)].map((x) => x[1]))].filter((v) => !defined.has(v));
  if (missing.length) throw new Error(`${rel}：未定义的 CSS 变量 ${missing.join(' ')}`);
  // 两段内联脚本：<head> 里的语言跳转（极小）和 <body> 末尾的页面脚本
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  const headEnd = html.indexOf('</head>');
  if (scripts.length !== 2 || scripts[0].index > headEnd || scripts[1].index < headEnd) throw new Error(`${rel}：应只有两段内联脚本（头部语言跳转、页面末尾）`);
  if (scripts[0][1].length > 600) throw new Error(`${rel}：头部语言跳转脚本过长（${scripts[0][1].length} 字节）`);
  if (!html.startsWith(`<!doctype html>\n<html lang="${L.locale}">`)) throw new Error(`${rel}：<html lang> 应为 ${L.locale}`);
  // 只允许本站和仓库地址；外部图片、脚本、样式一律拒绝
  const ext = [...html.matchAll(/(?:src|href|srcset)=["']?((?:https?:)?\/\/[^"'\s>]+)/gi)]
    .map((x) => x[1])
    .filter((u) => !/^https:\/\/(www\.niuwancheng\.cn\/note\/|github\.com\/walt7870\/note)/.test(u));
  if (ext.length) throw new Error(`${rel}：出现了未预期的外部地址 ${ext.join(' ')}`);
  const file = join(outDir, rel);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, html);
}

// 截图：浅色、深色各一套
const assets = fileURLToPath(new URL('./assets/', import.meta.url));
mkdirSync(join(outDir, 'site/assets'), { recursive: true });
for (const f of readdirSync(assets)) {
  if (/^[a-z0-9-]+\.(jpg|png|webp|svg)$/.test(f)) cpSync(join(assets, f), join(outDir, 'site/assets', f));
}
// 页面引用的每张截图都必须存在（英文页优先引用 *-en-*.jpg，lib.mjs 的 shotFile 只在文件存在时才引用，否则回退中文截图）
const used = new Set();
for (const [rel] of pages) {
  for (const x of readFileSync(join(outDir, rel), 'utf8').matchAll(/\/note\/site\/assets\/([a-z0-9.-]+)/g)) used.add(x[1]);
}
const lost = [...used].filter((f) => !existsSync(join(outDir, 'site/assets', f)));
if (lost.length) throw new Error(`缺少截图：${lost.join(' ')}（运行 apps/download/capture-shots.mjs 生成）`);

console.log(`已生成 ${outDir}：${LANGS.join('、')} 各一套下载页与官网 ${pages.length / LANGS.length - 1} 页（版本 ${m.version}）`);
