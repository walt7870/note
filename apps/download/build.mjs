#!/usr/bin/env node
// 用 manifest.json 生成发布页 index.html（数据直接写进 HTML，无 JS 也能下载）。
// 用法：node apps/download/build.mjs <manifest.json> <输出 index.html>
//
// 样式来自主题包 packages/theme 的 crisp 预设：主题 CSS 变量整段内联进页面，
// 页面保持单文件、无外部请求。优先用主题源码现场生成（Node ≥ 22.18 可直接运行 .ts），
// 不行时读 packages/theme/dist/theme-crisp.css（在 packages/theme 里 npm run build 生成）。
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { renderMain } from './render.mjs';

const [manifestPath, outPath] = process.argv.slice(2);
if (!manifestPath || !outPath) {
  console.error('用法：node apps/download/build.mjs <manifest.json> <输出 index.html>');
  process.exit(2);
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
    throw new Error(
      `无法生成主题 CSS（${e.message}）。请用 Node ≥ 22.18，或先执行 (cd packages/theme && npm run build) 生成 dist/theme-crisp.css`,
    );
  }
}

// 安卓卡片上的二维码（内容为本页地址），生成时画成内联 SVG，页面不需要 JS 也不请求外部服务。
// apps/download 没有自己的依赖，借用 apps/web 的 qrcode-generator（发布脚本会先在 apps/web 执行 npm ci）。
const PAGE_URL = 'https://www.niuwancheng.cn/note/download/';
function qrSvg(text) {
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
  const quiet = 4; // QR 规范要求的静区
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
  // 二维码固定白底黑码（不跟随主题），深色模式下也能扫；这是页面里唯一的颜色字面量
  return (
    `<svg class="qr" viewBox="0 0 ${s} ${s}" width="132" height="132" shape-rendering="crispEdges" role="img" aria-label="本页地址的二维码：${text}">` +
    `<rect width="${s}" height="${s}" fill="#ffffff"/><path d="${d}" fill="#000000"/></svg>`
  );
}
const qr = qrSvg(PAGE_URL);

const css = await themeCss();
const escAttr = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const hex = (s) => {
  if (!/^#[0-9a-f]{6}$/i.test(s || '')) throw new Error(`crisp.json 颜色格式不对：${s}`);
  return s;
};
const accent = hex(preset.colors.light.accent);
const onAccent = hex(preset.colors.light.on_accent);
const favicon =
  'data:image/svg+xml,' +
  encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' rx='14' fill='${accent}'/>` +
      `<rect x='18' y='14' width='28' height='36' rx='3' fill='${onAccent}'/></svg>`,
  );

const template = readFileSync(fileURLToPath(new URL('./template.html', import.meta.url)), 'utf8');
const fill = {
  '{{THEME_CSS}}': css.trim(),
  '{{THEME_COLOR_LIGHT}}': hex(preset.colors.light.bg),
  '{{THEME_COLOR_DARK}}': hex(preset.colors.dark.bg),
  '{{FAVICON}}': escAttr(favicon),
  '{{MAIN}}': renderMain(m, qr),
  '{{RELEASED_AT}}': escAttr(m.released_at),
  // 内联同一个渲染函数（toString 只含 function 本身，不含 export）
  '{{RENDER_FN}}': renderMain.toString(),
};

// 页面与渲染函数里用到的每个 var(--x) 都必须由主题 CSS 或页面自己的 :root 定义，否则会静默失效
const defined = new Set([...(css + template).matchAll(/(--[a-z0-9-]+)\s*:/g)].map((x) => x[1]));
const used = new Set([...(template + renderMain.toString()).matchAll(/var\((--[a-z0-9-]+)/g)].map((x) => x[1]));
const missing = [...used].filter((v) => !defined.has(v));
if (missing.length) throw new Error(`未定义的 CSS 变量：${missing.join(' ')}`);

let html = template;
for (const [k, v] of Object.entries(fill)) {
  if (!html.includes(k)) throw new Error(`template.html 缺少占位符 ${k}`);
  html = html.split(k).join(v);
}
if (/<\/script/i.test(renderMain.toString())) throw new Error('渲染函数里出现了 </script，会截断内联脚本');
if (/<\/style/i.test(css)) throw new Error('主题 CSS 里出现了 </style');
if (/(?:src|href)=["']?(?:https?:)?\/\/(?!github\.com\/walt7870\/note\/releases|www\.niuwancheng\.cn\/note\/)/i.test(html)) {
  throw new Error('页面里出现了未预期的外部资源地址');
}
writeFileSync(outPath, html);
console.log(`已生成 ${outPath}（版本 ${m.version}）`);
