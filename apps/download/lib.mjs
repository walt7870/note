// 官网与下载页共用：地址、转义、图标、页面骨架（顶栏、页脚）、样式。
// 颜色、字体、圆角全部取自主题包 packages/theme 的 crisp 预设（build.mjs 把主题 CSS 内联进每个页面），这里只写尺寸和布局。

// 站点地址。官网在 {BASE}/site/，下载页在 {BASE}/download/（客户端和二维码都指向它，不能改）。
export const ORIGIN = 'https://www.niuwancheng.cn';
export const BASE = '/note';
export const URLS = {
  home: `${BASE}/site/`,
  features: `${BASE}/site/features/`,
  guide: `${BASE}/site/guide/`,
  changelog: `${BASE}/site/changelog/`,
  download: `${BASE}/download/`,
  // 进入工作台：带 #/login。未登录时 /note/ 会跳回官网；已登录时 #/login 自动转到收件箱或速记
  app: `${BASE}/#/login`,
  login: `${BASE}/#/login`,
  assets: `${BASE}/site/assets/`,
};
// 源代码仓库：留空时页面不显示「源代码」入口。
export const REPO_URL = 'https://github.com/walt7870/note';

export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
export function size(b) {
  if (!b) return '';
  return b < 1048576 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1048576).toFixed(1) + ' MB';
}
export function day(iso) {
  return iso ? String(iso).slice(0, 10) : '';
}
/** 只允许同目录下的普通文件名，防止 manifest 被篡改后指向别处 */
export function safeFile(f) {
  return /^[A-Za-z0-9._-]+$/.test(f || '') ? f : '';
}

// Lucide 图标（ISC 许可），与 Web 端 lucide-react 同一套，内联避免外部请求
const ICONS = {
  download: '<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  smartphone: '<rect x="6" y="2" width="12" height="20" rx="2" ry="2"/><path d="M12 18h.01"/>',
  monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  puzzle: '<path d="M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z"/>',
  arrow: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  ext: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" x2="15.42" y1="13.51" y2="17.49"/><line x1="15.41" x2="8.59" y1="6.51" y2="10.49"/>',
  pen: '<path d="M12 20h9"/><path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z"/>',
  book: '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  key: '<path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"/><path d="m21 2-9.6 9.6"/><circle cx="7.5" cy="15.5" r="5.5"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  palette: '<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/>',
  terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/>',
  wifiOff: '<path d="M12 20h.01"/><path d="M8.5 16.429a5 5 0 0 1 7 0"/><path d="M5 12.859a10 10 0 0 1 5.17-2.69"/><path d="M19 12.859a10 10 0 0 0-2.007-1.523"/><path d="M2 8.82a15 15 0 0 1 4.177-2.643"/><path d="M22 8.82a15 15 0 0 0-11.288-3.764"/><path d="m2 2 20 20"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  keyboard: '<path d="M10 8h.01"/><path d="M12 12h.01"/><path d="M14 8h.01"/><path d="M16 12h.01"/><path d="M18 8h.01"/><path d="M6 8h.01"/><path d="M7 16h10"/><path d="M8 12h.01"/><rect width="20" height="16" x="2" y="4" rx="2"/>',
  menu: '<line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="18" y2="18"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  tag: '<path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/>',
  server: '<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
};
export function ic(name, s = 18, cls = 'ic') {
  if (!ICONS[name]) throw new Error(`未知图标 ${name}`);
  return `<svg class="${cls}" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}

/** 浅色 / 深色两张截图，跟随系统配色；alt 必填 */
export function shot(name, alt, { w, h, eager = false, cls = '' } = {}) {
  const a = URLS.assets;
  return (
    `<picture class="shot ${cls}"><source srcset="${a}${name}-dark.jpg" media="(prefers-color-scheme: dark)">` +
    `<img src="${a}${name}-light.jpg" alt="${esc(alt)}" width="${w}" height="${h}" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async"></picture>`
  );
}

/** 带标题栏的电脑窗口框，里面放截图 */
export function windowFrame(inner, label) {
  return `<figure class="window"><div class="window-bar" aria-hidden="true"><i></i><i></i><i></i><span>${esc(label)}</span></div>${inner}</figure>`;
}
/** 手机外框 */
export function phoneFrame(inner) {
  return `<figure class="phone">${inner}</figure>`;
}

export function copyBtn(value, what) {
  return (
    `<button type="button" class="copy" data-copy="${esc(value)}" aria-label="复制${esc(what)}">` +
    ic('copy', 15) + `<span class="copy-t">复制</span></button>`
  );
}

const NAV = [
  ['features', '产品', URLS.features],
  ['download', '下载', URLS.download],
  ['guide', '使用指南', URLS.guide],
  ['changelog', '更新日志', URLS.changelog],
];

function header(active) {
  const links = NAV.map(
    ([k, label, href]) => `<a href="${href}"${k === active ? ' aria-current="page"' : ''}>${label}</a>`,
  ).join('');
  return `<header class="top"><div class="top-in">
  <a class="brand" href="${URLS.home}" aria-label="笔记官网首页"><span class="logo" aria-hidden="true">笔</span><span>笔记</span></a>
  <nav class="nav" aria-label="主导航">${links}</nav>
  <div class="top-act">
    ${REPO_URL ? `<a class="nav-icon" href="${esc(REPO_URL)}" rel="noopener noreferrer" aria-label="源代码">${ic('code')}</a>` : ''}
    <a class="btn btn-sm" href="${URLS.app}">进入工作台</a>
    <details class="menu"><summary aria-label="打开菜单">${ic('menu', 20, 'ic menu-open')}${ic('x', 20, 'ic menu-close')}</summary>
      <nav class="menu-pop" aria-label="主导航">${links}</nav>
    </details>
  </div>
</div></header>`;
}

function footer(m) {
  return `<footer class="foot"><div class="wrap foot-in">
  <div class="foot-brand">
    <a class="brand" href="${URLS.home}"><span class="logo" aria-hidden="true">笔</span><span>笔记</span></a>
    <p>把散落在各个平台的收藏，整理成自己的知识库。</p>
    ${m?.version ? `<p class="foot-ver">当前版本 <a href="${URLS.changelog}">${esc(m.version)}</a>${m.released_at ? ` · ${esc(day(m.released_at))}` : ''}</p>` : ''}
  </div>
  <nav class="foot-col" aria-label="产品"><h2>产品</h2><a href="${URLS.features}">功能介绍</a><a href="${URLS.features}#clipper">浏览器扩展</a><a href="${URLS.app}">进入工作台</a></nav>
  <nav class="foot-col" aria-label="下载"><h2>下载</h2><a href="${URLS.download}#android">Android</a><a href="${URLS.download}#windows">Windows</a><a href="${URLS.download}#extension">Chrome / Edge 扩展</a><a href="${URLS.download}#web">网页版</a></nav>
  <nav class="foot-col" aria-label="帮助"><h2>帮助</h2><a href="${URLS.guide}">使用指南</a><a href="${URLS.download}#faq">安装问题</a><a href="${URLS.changelog}">更新日志</a>${REPO_URL ? `<a href="${esc(REPO_URL)}" rel="noopener noreferrer">源代码</a>` : ''}</nav>
</div><div class="wrap foot-note">${REPO_URL ? `以 <a href="${esc(REPO_URL)}/blob/main/LICENSE" rel="noopener noreferrer">AGPL-3.0</a> 协议开源。` : ""}本站不使用统计、广告和第三方资源。</div></footer>`;
}

// 所有页面共用的脚本：复制按钮、菜单在点链接后收起。各页面可追加自己的脚本。
const BASE_SCRIPT = `(function(){
  var d=document.documentElement; d.classList.add('js');
  function label(b,t){var e=b.querySelector('.copy-t'); if(e) e.textContent=t;}
  document.addEventListener('click',function(e){
    var t=e.target&&e.target.closest?e.target:null; if(!t) return;
    var b=t.closest('.copy');
    if(b){
      var v=b.getAttribute('data-copy');
      var ok=function(){b.classList.add('done');label(b,'已复制');setTimeout(function(){b.classList.remove('done');label(b,'复制');},1600);};
      var sel=function(){var c=b.parentNode.querySelector('code'); if(!c) return; var r=document.createRange(); r.selectNodeContents(c); var s=getSelection(); s.removeAllRanges(); s.addRange(r); label(b,'已选中，请按 Ctrl+C');};
      if(navigator.clipboard&&window.isSecureContext) navigator.clipboard.writeText(v).then(ok,sel); else sel();
      return;
    }
    var m=document.querySelector('.menu[open]');
    if(m&&(t.closest('.menu-pop a')||!t.closest('.menu'))) m.removeAttribute('open');
  });
  document.addEventListener('keydown',function(e){ if(e.key==='Escape'){var m=document.querySelector('.menu[open]'); if(m){m.removeAttribute('open'); m.querySelector('summary').focus();}}});
})();`;

/**
 * 整页 HTML。
 * @param {{title:string, description:string, path:string, active?:string, body:string, script?:string, css:string, favicon:string, themeLight:string, themeDark:string, manifest?:object}} o
 */
export function page(o) {
  const full = o.title === '笔记' ? '笔记 · 全平台收藏与知识整理' : `${o.title} · 笔记`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="${o.themeLight}" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="${o.themeDark}" media="(prefers-color-scheme: dark)">
<meta name="referrer" content="no-referrer">
<meta name="description" content="${esc(o.description)}">
<meta property="og:title" content="${esc(full)}">
<meta property="og:description" content="${esc(o.description)}">
<meta property="og:image" content="${ORIGIN}${URLS.assets}desk-doc-light.jpg">
<link rel="canonical" href="${ORIGIN}${o.path}">
<title>${esc(full)}</title>
<link rel="icon" href="${o.favicon}">
<style>
${o.css}
</style>
</head>
<body>
<a class="skip" href="#main">跳到正文</a>
${header(o.active)}
<main id="main">
${o.body}
</main>
${footer(o.manifest)}
<script>
${BASE_SCRIPT}
${o.script || ''}
</script>
</body>
</html>
`;
}

// ---------- 样式 ----------
// 只用主题变量；新增的尺寸变量在 :root 里定义。build.mjs 会检查每个 var(--x) 都有定义。
export const SITE_CSS = String.raw`
:root { --page: 1160px; --tap: 44px; --top-h: 60px; --sec: 96px; --h1: 48px; --h2: 34px; }
@media (max-width: 899px) { :root { --sec: 64px; --h1: 34px; --h2: 26px; } }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; scroll-padding-top: calc(var(--top-h) + 16px); }
@media (prefers-reduced-motion: no-preference) { html { scroll-behavior: smooth; } }
body { margin: 0; background: var(--bg); color: var(--text); font: var(--fs-m)/var(--lh-ui) var(--font-ui); -webkit-font-smoothing: antialiased; }
a { color: var(--accent-ink); text-underline-offset: 3px; }
img { max-width: 100%; display: block; }
h1, h2, h3 { margin: 0; font-weight: 650; line-height: 1.25; letter-spacing: 0; text-wrap: balance; }
p { margin: 0; }
code, kbd { font-family: var(--mono); }
kbd { white-space: nowrap;
  display: inline-block; min-width: 22px; padding: 1px 6px; border: 1px solid var(--line-strong); border-bottom-width: 2px;
  border-radius: var(--r-s); background: var(--surface); color: var(--text); font-size: var(--fs-xs); line-height: 18px; text-align: center;
}
:focus { outline: none; }
:focus-visible { outline: none; box-shadow: var(--ring); border-radius: var(--r-s); }
.ic { flex: none; display: block; }
.num { font-variant-numeric: tabular-nums; }
.vh { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.skip { position: absolute; left: 12px; top: -48px; z-index: 50; padding: 8px 12px; background: var(--accent); color: var(--on-accent); border-radius: var(--r-m); }
.skip:focus { top: 12px; }
.wrap { max-width: var(--page); margin: 0 auto; padding-left: max(20px, env(safe-area-inset-left)); padding-right: max(20px, env(safe-area-inset-right)); }

/* 顶栏 */
.top { position: sticky; top: 0; z-index: 20; padding-top: env(safe-area-inset-top); background: var(--bg); border-bottom: 1px solid var(--line); }
@supports (backdrop-filter: blur(1px)) {
  .top { background: color-mix(in srgb, var(--bg) 82%, transparent); backdrop-filter: saturate(1.4) blur(14px); -webkit-backdrop-filter: saturate(1.4) blur(14px); }
}
.top-in { max-width: var(--page); margin: 0 auto; height: var(--top-h); display: flex; align-items: center; gap: 28px; padding: 0 max(20px, env(safe-area-inset-right)) 0 max(20px, env(safe-area-inset-left)); }
.brand { display: inline-flex; align-items: center; gap: 10px; color: var(--text); text-decoration: none; font-weight: 650; font-size: var(--fs-l); }
.logo { width: 28px; height: 28px; border-radius: 7px; display: grid; place-items: center; background: var(--accent); color: var(--on-accent); font-size: var(--fs-s); font-weight: 650; }
.nav { display: flex; gap: 4px; }
.nav a { position: relative; padding: 8px 12px; border-radius: var(--r-m); color: var(--text-2); text-decoration: none; font-size: var(--fs-m); transition: color var(--fast) var(--ease), background-color var(--fast) var(--ease); }
.nav a:hover { color: var(--text); background: var(--hover); }
.nav a[aria-current] { color: var(--text); font-weight: 600; }
.nav a[aria-current]::after { content: ''; position: absolute; left: 12px; right: 12px; bottom: -11px; height: 2px; border-radius: 2px; background: var(--accent); }
.top-act { margin-left: auto; display: flex; align-items: center; gap: 8px; }
.nav-icon { display: grid; place-items: center; width: 36px; height: 36px; border-radius: var(--r-m); color: var(--text-2); }
.nav-icon:hover { background: var(--hover); color: var(--text); }
.menu { display: none; position: relative; }
.menu summary { list-style: none; display: grid; place-items: center; width: var(--tap); height: var(--tap); border-radius: var(--r-m); cursor: pointer; color: var(--text); }
.menu summary::-webkit-details-marker { display: none; }
.menu summary:hover { background: var(--hover); }
.menu .menu-close, .menu[open] .menu-open { display: none; }
.menu[open] .menu-close { display: block; }
.menu-pop { position: absolute; right: 0; top: calc(100% + 8px); min-width: 200px; padding: 6px; display: grid; background: var(--surface); border-radius: var(--r-xl); box-shadow: var(--shadow-pop); }
.menu-pop a { padding: 0 12px; min-height: var(--tap); display: flex; align-items: center; border-radius: var(--r-m); color: var(--text); text-decoration: none; font-size: var(--fs-m); }
.menu-pop a:hover, .menu-pop a[aria-current] { background: var(--hover); }
@media (max-width: 799px) {
  .nav { display: none; }
  .menu { display: block; }
  .top-in { gap: 12px; }
}

/* 按钮 */
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 40px; padding: 0 16px;
  border-radius: var(--r-btn); border: 1px solid var(--line-strong); background: var(--surface); color: var(--text);
  font: inherit; font-weight: 550; text-decoration: none; white-space: nowrap; cursor: pointer;
  transition: background-color var(--fast) var(--ease), border-color var(--fast) var(--ease), transform var(--fast) var(--ease), box-shadow var(--fast) var(--ease);
}
.btn:hover { background: var(--hover); }
.btn:active { transform: translateY(1px); }
.btn-primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
.btn-primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
.btn-ghost { border-color: transparent; background: transparent; }
.btn-lg { min-height: 48px; padding: 0 22px; font-size: 15px; border-radius: var(--r-l); }
.btn-block { width: 100%; }
.btn-sm { min-height: 36px; padding: 0 14px; font-size: var(--fs-m); }
.btn .meta { font-weight: 400; opacity: .78; font-size: var(--fs-s); }
.link-arrow { display: inline-flex; align-items: center; gap: 6px; font-weight: 550; text-decoration: none; }
.link-arrow .ic { transition: transform var(--fast) var(--ease); }
.link-arrow:hover .ic { transform: translateX(3px); }

/* 通用区块 */
.sec { padding: var(--sec) 0; }
.sec + .sec { border-top: 1px solid var(--line); }
.sec-alt { background: var(--panel); }
.eyebrow { display: inline-flex; align-items: center; gap: 8px; color: var(--accent-ink); font-size: var(--fs-s); font-weight: 600; }
.sec-h { max-width: 680px; margin-bottom: 40px; }
.sec-h.center { margin-left: auto; margin-right: auto; text-align: center; }
.sec-h h2 { margin-top: 10px; font-size: var(--h2); }
.sec-h p { margin-top: 14px; color: var(--text-2); font-size: 16px; line-height: 1.7; }
.sec-h code, .note code { font-size: .9em; padding: 1px 5px; border-radius: var(--r-s); background: var(--code-bg); color: var(--text); }
.lead { color: var(--text-2); font-size: 17px; line-height: 1.7; text-wrap: pretty; }

/* 首屏 */
.hero { padding: 80px 0 40px; overflow-x: clip; }
.hero-in { text-align: center; max-width: 820px; margin: 0 auto; }
.pill {
  display: inline-flex; align-items: center; gap: 8px; padding: 4px 6px 4px 12px; border: 1px solid var(--line); border-radius: 999px;
  background: var(--surface); color: var(--text-2); font-size: var(--fs-s); text-decoration: none; transition: border-color var(--fast) var(--ease);
}
.pill:hover { border-color: var(--line-strong); color: var(--text); }
.pill b { padding: 2px 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent-ink); font-weight: 600; font-size: var(--fs-xs); }
.hero h1 { margin-top: 22px; font-size: var(--h1); line-height: 1.18; }
.hero h1 em { font-style: normal; color: var(--accent-ink); }
.hero .lead { margin: 18px auto 0; max-width: 600px; font-size: 18px; }
.cta { display: flex; flex-wrap: wrap; gap: 12px; justify-content: center; margin-top: 32px; }
.cta-note { margin-top: 14px; color: var(--text-3); font-size: var(--fs-s); }
.invite { display: inline-flex; align-items: center; gap: 6px; margin-top: 10px; color: var(--text-2); font-size: var(--fs-s); }
.invite .ic { color: var(--accent); }
.hero-stage { position: relative; margin-top: 56px; }
.hero-stage::before {
  content: ''; position: absolute; inset: 12% -10% -20%; z-index: -1;
  background: radial-gradient(60% 55% at 50% 40%, var(--glow), transparent 70%);
}
.hero-stage .window { margin: 0 auto; max-width: 1080px; }
.hero-stage .phone { position: absolute; right: max(0px, calc(50% - 560px)); bottom: -40px; width: 220px; }
@media (max-width: 899px) {
  .hero { padding-top: 48px; }
  .hero .lead { font-size: 16px; }
  .hero-stage { margin-top: 40px; }
  .hero-stage .window { display: none; }
  .hero-stage .phone { position: static; width: min(280px, 78vw); margin: 0 auto; }
}

.window { margin: 0; border-radius: 12px; overflow: hidden; background: var(--surface); box-shadow: var(--shadow-card), 0 0 0 1px var(--line); }
.window-bar { display: flex; align-items: center; gap: 6px; height: 34px; padding: 0 12px; background: var(--panel); border-bottom: 1px solid var(--line); }
.window-bar i { width: 10px; height: 10px; border-radius: 50%; background: var(--line-strong); }
.window-bar span { flex: 1; margin-right: 46px; text-align: center; color: var(--text-3); font-size: var(--fs-xs); font-family: var(--mono); }
.shot img { width: 100%; height: auto; }
.phone { margin: 0; padding: 8px; border-radius: 30px; background: var(--text); box-shadow: var(--shadow-card); }
.phone .shot img { border-radius: 23px; }
@media (prefers-color-scheme: dark) { .phone { background: var(--panel); box-shadow: var(--shadow-card), 0 0 0 1px var(--line-strong); } }

/* 来源条 */
.sources { padding: 56px 0 0; text-align: center; }
.sources p { color: var(--text-3); font-size: var(--fs-s); }
.src-list { list-style: none; margin: 16px 0 0; padding: 0; display: flex; flex-wrap: wrap; justify-content: center; gap: 8px 10px; }
.src-list li { display: inline-flex; align-items: center; gap: 8px; height: 36px; padding: 0 14px; border: 1px solid var(--line); border-radius: 999px; background: var(--surface); color: var(--text); font-size: var(--fs-m); }

/* 三栏要点 */
.grid3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; }
.grid4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; }
@media (max-width: 999px) { .grid4 { grid-template-columns: repeat(2, 1fr); } }
@media (max-width: 899px) { .grid3 { grid-template-columns: 1fr; } }
@media (max-width: 559px) { .grid4 { grid-template-columns: 1fr; } .grid4.tight { grid-template-columns: 1fr 1fr; gap: 10px; } .grid4.tight .point { padding: 16px; } }
.point { padding: 24px; border: 1px solid var(--line); border-radius: var(--r-xl); background: var(--surface); }
.point h3 { margin-top: 16px; font-size: var(--fs-l); }
.point p { margin-top: 8px; color: var(--text-2); line-height: 1.7; }
.badge-ic { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 10px; background: var(--accent-soft); color: var(--accent-ink); }

/* 图文交替 */
.feature { display: grid; grid-template-columns: minmax(0, 4fr) minmax(0, 8fr); gap: 56px; align-items: center; }
.feature.narrow-media { grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); }
.feature + .feature { margin-top: 96px; }
.feature.flip > .feature-text { order: 2; }
.feature-text h3 { margin-top: 10px; font-size: 26px; }
.feature-text > p { margin-top: 14px; color: var(--text-2); font-size: 16px; line-height: 1.75; }
.ticks { list-style: none; margin: 20px 0 0; padding: 0; display: grid; gap: 10px; }
.ticks li { display: flex; gap: 10px; color: var(--text-2); line-height: 1.6; }
.ticks .ic { margin-top: 3px; color: var(--accent); }
.ticks b { color: var(--text); font-weight: 600; }
.feature-media { position: relative; }
.feature-media .phone { width: 260px; margin: 0 auto; }
.feature .more { margin-top: 24px; }
@media (max-width: 899px) {
  .feature { grid-template-columns: 1fr; gap: 32px; }
  .feature.flip > .feature-text { order: 0; }
  .feature + .feature { margin-top: 72px; }
}

/* 平台卡 */
.plat { display: flex; flex-direction: column; padding: 22px; border: 1px solid var(--line); border-radius: var(--r-xl); background: var(--surface); transition: border-color var(--fast) var(--ease), box-shadow var(--fast) var(--ease); }
.plat:hover { border-color: var(--line-strong); }
.plat.is-match { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
.plat-h { display: flex; align-items: center; gap: 12px; }
.plat-h h3 { font-size: var(--fs-l); }
.plat-tag { display: none; margin-left: auto; padding: 2px 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent-ink); font-size: var(--fs-xs); font-weight: 600; white-space: nowrap; }
.plat.is-match .plat-tag { display: inline-block; }
.plat-desc { margin-top: 12px; color: var(--text-2); line-height: 1.65; flex: 1; }
.plat-meta { margin-top: 14px; color: var(--text-3); font-size: var(--fs-s); }
.plat-meta .warn { color: var(--warn); }
.plat .btn { margin-top: 16px; }
.plat-sub { margin-top: 10px; text-align: center; font-size: var(--fs-s); }
.plat-sub a { color: var(--text-2); }

/* 结尾号召 */
.band { padding: 72px 0; background: var(--accent-soft); text-align: center; }
.band h2 { font-size: var(--h2); }
.band p { margin-top: 12px; color: var(--text-2); font-size: 16px; }

/* 页脚 */
.foot { border-top: 1px solid var(--line); padding: 56px 0 calc(32px + env(safe-area-inset-bottom)); color: var(--text-2); }
.foot-in { display: grid; grid-template-columns: 2fr 1fr 1fr 1fr; gap: 32px; }
.foot-brand p { margin-top: 12px; max-width: 320px; line-height: 1.7; }
.foot-ver { color: var(--text-3); font-size: var(--fs-s); }
.foot-col { display: flex; flex-direction: column; gap: 4px; }
.foot-col h2 { margin-bottom: 6px; font-size: var(--fs-s); color: var(--text); }
.foot-col a { color: var(--text-2); text-decoration: none; padding: 4px 0; }
.foot-col a:hover { color: var(--text); text-decoration: underline; }
.foot-note { margin-top: 40px; color: var(--text-3); font-size: var(--fs-xs); }
.foot-note a { color: inherit; }
.foot-note a:hover { color: var(--text); }
@media (max-width: 799px) { .foot-in { grid-template-columns: 1fr 1fr; } .foot-brand { grid-column: 1 / -1; } }

/* 页头（内页） */
.page-h { padding: 64px 0 40px; }
.page-h h1 { margin-top: 10px; font-size: 40px; }
.page-h .lead { margin-top: 14px; max-width: 680px; }
@media (max-width: 899px) { .page-h { padding: 40px 0 28px; } .page-h h1 { font-size: 30px; } }

/* 步骤 */
.steps { list-style: none; counter-reset: s; margin: 0; padding: 0; display: grid; gap: 0; }
.steps > li { counter-increment: s; position: relative; padding: 0 0 22px 44px; line-height: 1.7; color: var(--text-2); }
.steps > li::before {
  content: counter(s); position: absolute; left: 0; top: 0; width: 28px; height: 28px; border-radius: 50%;
  display: grid; place-items: center; background: var(--accent-soft); color: var(--accent-ink); font-weight: 650; font-size: var(--fs-s); font-variant-numeric: tabular-nums;
}
.steps > li::after { content: ''; position: absolute; left: 13.5px; top: 34px; bottom: 6px; width: 1px; background: var(--line); }
.steps > li:last-child { padding-bottom: 0; }
.steps > li:last-child::after { display: none; }
.steps b { color: var(--text); font-weight: 600; }
.steps code, .prose code, .faq code { font-size: .92em; padding: 1px 5px; border-radius: var(--r-s); background: var(--code-bg); color: var(--text); overflow-wrap: anywhere; }
.note { display: flex; gap: 10px; margin-top: 18px; padding: 12px 14px; border-radius: var(--r-l); background: var(--panel); color: var(--text-2); line-height: 1.65; font-size: var(--fs-m); }
.note .ic { margin-top: 2px; color: var(--text-3); }
.note.warn { background: var(--warn-soft); }
.note.warn .ic { color: var(--warn); }

/* 复制与校验 */
.copy {
  display: none; align-items: center; gap: 4px; height: 28px; padding: 0 8px; border: 0; border-radius: var(--r-m);
  background: transparent; color: var(--text-2); font: inherit; font-size: var(--fs-xs); cursor: pointer;
}
.js .copy { display: inline-flex; }
.copy:hover { background: var(--hover); color: var(--text); }
.copy.done { color: var(--accent-ink); }

/* 常见问题 */
.faq { max-width: 820px; }
.faq details { border-bottom: 1px solid var(--line); }
.faq details:first-of-type { border-top: 1px solid var(--line); }
.faq summary { list-style: none; cursor: pointer; display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 56px; padding: 12px 0; font-weight: 550; font-size: 15px; color: var(--text); }
.faq summary::-webkit-details-marker { display: none; }
.faq summary::after { content: '+'; flex: none; width: 24px; text-align: center; color: var(--text-3); font-size: 20px; font-weight: 400; transition: transform var(--fast) var(--ease); }
.faq details[open] summary::after { transform: rotate(45deg); }
.faq summary:hover { color: var(--accent-ink); }
.faq .a { padding: 0 40px 18px 0; color: var(--text-2); line-height: 1.75; }
.faq .a p + p { margin-top: 8px; }
.faq strong { color: var(--text); }

@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
`;
