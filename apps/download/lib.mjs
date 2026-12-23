// 官网与下载页共用：地址、语言、转义、图标、页面骨架（顶栏、页脚）、样式。
// 颜色、字体、圆角全部取自主题包 packages/theme 的 crisp 预设（build.mjs 把主题 CSS 内联进每个页面），这里只写尺寸和布局。
// 文案全部在 i18n/zh.mjs、i18n/en.mjs，页面代码只用键（见 i18n/index.mjs）。
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LOCALE, fmtDay, fmtSize, makeT } from './i18n/index.mjs';

// 站点地址。官网在 {BASE}/site/，下载页在 {BASE}/download/（客户端和二维码都指向它，不能改）。
// 英文版：官网 {BASE}/site/en/，下载页 {BASE}/download/en/（服务端只对 /download 本身补斜杠，
// /download/en 不带斜杠会 404，所以链接一律带结尾斜杠）。安装包和截图两种语言共用同一份。
export const ORIGIN = 'https://www.niuwancheng.cn';
export const BASE = '/note';
const SHARED = {
  // 安装包所在目录（两种语言共用）
  pkg: `${BASE}/download/`,
  // 进入工作台：带 #/login。未登录时 /note/ 会跳回官网；已登录时 #/login 自动转到收件箱或速记。
  // 工作台语言由 cookie nwc_lang / 浏览器语言决定，两种语言共用同一个地址
  app: `${BASE}/#/login`,
  login: `${BASE}/#/login`,
  assets: `${BASE}/site/assets/`,
};
const URLS_BY_LANG = {
  zh: {
    home: `${BASE}/site/`,
    features: `${BASE}/site/features/`,
    guide: `${BASE}/site/guide/`,
    changelog: `${BASE}/site/changelog/`,
    download: `${BASE}/download/`,
    ...SHARED,
  },
  en: {
    home: `${BASE}/site/en/`,
    features: `${BASE}/site/en/features/`,
    guide: `${BASE}/site/en/guide/`,
    changelog: `${BASE}/site/en/changelog/`,
    download: `${BASE}/download/en/`,
    ...SHARED,
  },
};
/** 中文版地址（兼容旧引用） */
export const URLS = URLS_BY_LANG.zh;
export function urlsFor(lang) {
  return URLS_BY_LANG[lang] || URLS;
}
// 源代码仓库：留空时页面不显示「源代码」入口。
export const REPO_URL = 'https://github.com/walt7870/note';

/**
 * 页面上下文：语言、翻译函数、该语言的地址、日期与大小格式化。
 * 每个页面函数都收到它，例如 homePage(m, L)。
 */
export function context(lang) {
  const t = makeT(lang);
  return {
    lang,
    other: lang === 'zh' ? 'en' : 'zh',
    locale: LOCALE[lang],
    t,
    U: urlsFor(lang),
    day: (iso) => fmtDay(iso, lang),
    size: (b) => fmtSize(b, lang),
    /** manifest 里写死的中文说明（例如 min_os「Windows 10/11 64 位」）：中文页照用；英文页含中文时换成语言文件里的说法 */
    local: (value, key) => (value && (lang === 'zh' || !/[㐀-鿿]/.test(value)) ? value : t(key)),
  };
}

export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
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
  languages: '<path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/>',
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
};
export function ic(name, s = 18, cls = 'ic') {
  if (!ICONS[name]) throw new Error(`未知图标 ${name}`);
  return `<svg class="${cls}" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}


// 截图目录（build.mjs 复制到 site/assets/）。英文页优先用英文界面截图 <name>-en-<light|dark>.jpg，
// 没有时回退中文截图 <name>-<light|dark>.jpg；页面里只会引用真实存在的文件。
const ASSET_DIR = fileURLToPath(new URL('./assets/', import.meta.url));
export function shotFile(name, scheme, lang) {
  const en = `${name}-en-${scheme}.jpg`;
  return lang === 'en' && existsSync(ASSET_DIR + en) ? en : `${name}-${scheme}.jpg`;
}

/** 浅色 / 深色两张截图，跟随系统配色；alt 必填 */
export function shot(L, name, alt, { w, h, eager = false, cls = '' } = {}) {
  const a = URLS.assets;
  return (
    `<picture class="shot ${cls}"><source srcset="${a}${shotFile(name, 'dark', L.lang)}" media="(prefers-color-scheme: dark)">` +
    `<img src="${a}${shotFile(name, 'light', L.lang)}" alt="${esc(alt)}" width="${w}" height="${h}" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async"></picture>`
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

export function copyBtn(L, value, what) {
  return (
    `<button type="button" class="copy" data-copy="${esc(value)}" aria-label="${esc(L.t('copy.aria', { what }))}">` +
    ic('copy', 15) + `<span class="copy-t">${L.t('copy.label')}</span></button>`
  );
}

/**
 * 「中文 / English」切换：链到同一页的另一种语言版本。没有脚本时就是普通链接；
 * 有脚本时点击写 cookie nwc_lang（BASE_SCRIPT）并带上当前的 ?query 和 #hash。
 * 宽屏显示两项（当前语言带 aria-current），窄屏只显示另一种语言。
 */
function langSwitch(L, key) {
  const items = [['zh', 'lang.zh'], ['en', 'lang.en']].map(([l, k]) => {
    const cur = l === L.lang;
    return `<a href="${urlsFor(l)[key] || urlsFor(l).home}" lang="${LOCALE[l]}" hreflang="${LOCALE[l]}" data-lang="${l}"${cur ? ' aria-current="true"' : ''}>${L.t(k)}</a>`;
  });
  return `<nav class="lang" aria-label="${esc(L.t('lang.label'))}">${ic('languages', 16, 'ic lang-ic')}${items.join('')}</nav>`;
}

function header(L, active, key) {
  const { t, U } = L;
  const nav = [
    ['features', t('nav.features'), U.features],
    ['download', t('nav.download'), U.download],
    ['guide', t('nav.guide'), U.guide],
    ['changelog', t('nav.changelog'), U.changelog],
  ];
  const links = nav.map(
    ([k, label, href]) => `<a href="${href}"${k === active ? ' aria-current="page"' : ''}>${label}</a>`,
  ).join('');
  return `<header class="top"><div class="top-in">
  <a class="brand" href="${U.home}" aria-label="${esc(t('nav.homeLabel'))}"><span class="logo" aria-hidden="true">${t('site.logo')}</span><span>${t('site.name')}</span></a>
  <nav class="nav" aria-label="${esc(t('nav.main'))}">${links}</nav>
  <div class="top-act">
    ${langSwitch(L, key)}
    ${REPO_URL ? `<a class="nav-icon" href="${esc(REPO_URL)}" rel="noopener noreferrer" aria-label="${esc(t('nav.source'))}">${ic('code')}</a>` : ''}
    <a class="btn btn-sm" href="${U.app}">${t('nav.openApp')}</a>
    <details class="menu"><summary aria-label="${esc(t('nav.menu'))}">${ic('menu', 20, 'ic menu-open')}${ic('x', 20, 'ic menu-close')}</summary>
      <nav class="menu-pop" aria-label="${esc(t('nav.main'))}">${links}</nav>
    </details>
  </div>
</div></header>`;
}

function footer(L, m) {
  const { t, U } = L;
  const ver = m?.version
    ? `<p class="foot-ver">${t('foot.version', { version: `<a href="${U.changelog}">${esc(m.version)}</a>` })}${m.released_at ? ` · ${esc(L.day(m.released_at))}` : ''}</p>`
    : '';
  const repo = (label) => (REPO_URL ? `<a href="${esc(REPO_URL)}" rel="noopener noreferrer">${label}</a>` : '');
  return `<footer class="foot"><div class="wrap foot-in">
  <div class="foot-brand">
    <a class="brand" href="${U.home}"><span class="logo" aria-hidden="true">${t('site.logo')}</span><span>${t('site.name')}</span></a>
    <p>${t('foot.tagline')}</p>
    ${ver}
  </div>
  <nav class="foot-col" aria-label="${esc(t('foot.product'))}"><h2>${t('foot.product')}</h2><a href="${U.features}">${t('foot.features')}</a><a href="${U.features}#clipper">${t('foot.clipper')}</a><a href="${U.app}">${t('nav.openApp')}</a></nav>
  <nav class="foot-col" aria-label="${esc(t('foot.download'))}"><h2>${t('foot.download')}</h2><a href="${U.download}#android">Android</a><a href="${U.download}#windows">Windows</a><a href="${U.download}#extension">${t('foot.extension')}</a><a href="${U.download}#web">${t('foot.web')}</a></nav>
  <nav class="foot-col" aria-label="${esc(t('foot.help'))}"><h2>${t('foot.help')}</h2><a href="${U.guide}">${t('foot.guide')}</a><a href="${U.download}#faq">${t('foot.faq')}</a><a href="${U.changelog}">${t('foot.changelog')}</a>${repo(t('nav.source'))}</nav>
</div><div class="wrap foot-note">${REPO_URL ? t('foot.license', { link: `<a href="${esc(REPO_URL)}/blob/main/LICENSE" rel="noopener noreferrer">AGPL-3.0</a>` }) : ''}${t('foot.noTracking')}</div></footer>`;
}

// 所有页面共用的脚本：复制按钮、菜单在点链接后收起、语言切换写 cookie。各页面可追加自己的脚本。
const baseScript = (t) => `(function(){
  var d=document.documentElement; d.classList.add('js');
  var T=${JSON.stringify({ copy: t('copy.label'), done: t('copy.done'), sel: t('copy.selected') })};
  function label(b,t){var e=b.querySelector('.copy-t'); if(e) e.textContent=t;}
  document.addEventListener('click',function(e){
    var t=e.target&&e.target.closest?e.target:null; if(!t) return;
    var b=t.closest('.copy');
    if(b){
      var v=b.getAttribute('data-copy');
      var ok=function(){b.classList.add('done');label(b,T.done);setTimeout(function(){b.classList.remove('done');label(b,T.copy);},1600);};
      var sel=function(){var c=b.parentNode.querySelector('code'); if(!c) return; var r=document.createRange(); r.selectNodeContents(c); var s=getSelection(); s.removeAllRanges(); s.addRange(r); label(b,T.sel);};
      if(navigator.clipboard&&window.isSecureContext) navigator.clipboard.writeText(v).then(ok,sel); else sel();
      return;
    }
    // 语言切换：记住显式选择（全站共用 cookie nwc_lang，niuwancheng.cn 及子域共享），跳到同一页的另一语言版本并保留 ?query 和 #hash
    var a=t.closest('a[data-lang]');
    if(a){
      var h=location.hostname, dm=h==='niuwancheng.cn'||/\\.niuwancheng\\.cn$/.test(h)?'; Domain=.niuwancheng.cn':'';
      document.cookie='nwc_lang='+a.getAttribute('data-lang')+dm+'; Path=/; Max-Age=31536000; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'');
      if(e.button===0&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey){e.preventDefault(); location.href=a.pathname+location.search+location.hash;}
      return;
    }
    var m=document.querySelector('.menu[open]');
    if(m&&(t.closest('.menu-pop a')||!t.closest('.menu'))) m.removeAttribute('open');
  });
  document.addEventListener('keydown',function(e){ if(e.key==='Escape'){var m=document.querySelector('.menu[open]'); if(m){m.removeAttribute('open'); m.querySelector('summary').focus();}}});
})();`;

/**
 * 头部极小的跳转脚本（在样式和正文之前执行，避免先闪一下另一种语言）。规则：显式选择 > 浏览器语言 > 中文。
 * - 有 cookie nwc_lang 且与本页语言不同：跳到对应语言页（两种语言页都这样，cookie 一致所以不会来回跳）。
 * - 没有 cookie：只有中文页按 navigator.languages 里第一个 zh/en 判断，是 en 就跳英文页；
 *   英文页不自动跳回中文（访客可能就是从英文链接来的），没有支持的语言时留在中文页。
 * - 搜索引擎爬虫不跳，各自按 hreflang 收录两种语言。
 */
function headScript(lang, alt) {
  return `(function(){try{var h=${JSON.stringify(lang)},c=/(?:^|;\\s*)nwc_lang=(zh|en)(?:;|$)/.exec(document.cookie),w=c&&c[1];` +
    `if(!w&&h==='zh'&&!/bot|crawl|spider|slurp/i.test(navigator.userAgent)){var a=navigator.languages||[navigator.language||''];` +
    `for(var i=0;i<a.length;i++){var l=String(a[i]).toLowerCase();if(/^zh(-|$)/.test(l))break;if(/^en(-|$)/.test(l)){w='en';break;}}}` +
    `if(w&&w!==h)location.replace(${JSON.stringify(alt)}+location.search+location.hash);}catch(e){}})();`;
}

/**
 * 整页 HTML。
 * @param {{L:object, key:string, title:string|null, description:string, active?:string, body:string, script?:string, css:string, favicon:string, themeLight:string, themeDark:string, manifest?:object}} o
 *   key：页面在 urlsFor() 里的名字（home、features、guide、changelog、download），用于 canonical、hreflang 和语言切换；
 *   title 为 null 时是首页标题。
 */
export function page(o) {
  const { L } = o;
  const { t } = L;
  const full = o.title == null ? t('site.titleHome') : t('site.titleSuffix', { title: o.title });
  const self = urlsFor(L.lang)[o.key];
  const alt = urlsFor(L.other)[o.key];
  const zhUrl = urlsFor('zh')[o.key];
  const enUrl = urlsFor('en')[o.key];
  return `<!doctype html>
<html lang="${L.locale}">
<head>
<meta charset="utf-8">
<script>${headScript(L.lang, alt)}</script>
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="${o.themeLight}" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="${o.themeDark}" media="(prefers-color-scheme: dark)">
<meta name="referrer" content="no-referrer">
<meta name="description" content="${esc(o.description)}">
<meta property="og:title" content="${esc(full)}">
<meta property="og:description" content="${esc(o.description)}">
<meta property="og:image" content="${ORIGIN}${URLS.assets}${shotFile('desk-doc', 'light', L.lang)}">
<meta property="og:locale" content="${L.lang === 'en' ? 'en_US' : 'zh_CN'}">
<link rel="canonical" href="${ORIGIN}${self}">
<link rel="alternate" hreflang="zh-CN" href="${ORIGIN}${zhUrl}">
<link rel="alternate" hreflang="en" href="${ORIGIN}${enUrl}">
<link rel="alternate" hreflang="x-default" href="${ORIGIN}${zhUrl}">
<title>${esc(full)}</title>
<link rel="icon" href="${o.favicon}">
<style>
${o.css}
</style>
</head>
<body>
<a class="skip" href="#main">${t('site.skip')}</a>
${header(L, o.active, o.key)}
<main id="main">
${o.body}
</main>
${footer(L, o.manifest)}
<script>
${baseScript(t)}
${o.script || ''}
</script>
</body>
</html>
`;
}

// ---------- 样式 ----------
// 只用主题变量；新增的尺寸变量在 :root 里定义。build.mjs 会检查每个 var(--x) 都有定义。
export const SITE_CSS = String.raw`
:root { --page: 1200px; --tap: 44px; --top-h: 60px; --sec: 112px; --h1: 52px; --h2: 36px; --gut: 64px; }
@media (max-width: 1099px) { :root { --h1: 44px; --gut: 40px; } }
@media (max-width: 899px) { :root { --sec: 64px; --h1: 34px; --h2: 26px; --gut: 28px; } }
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
/* 语言切换：宽屏「中文 | English」两项，窄屏只显示另一种语言 */
.lang { display: flex; align-items: center; gap: 2px; padding: 2px; border-radius: var(--r-m); }
.lang-ic { color: var(--text-3); margin: 0 4px 0 2px; }
.lang a { display: inline-flex; align-items: center; min-height: 32px; padding: 0 8px; border-radius: var(--r-s); color: var(--text-2); text-decoration: none; font-size: var(--fs-s); white-space: nowrap; }
.lang a:hover { color: var(--text); background: var(--hover); }
.lang a[aria-current] { color: var(--text); font-weight: 600; background: var(--surface-2); }
@media (max-width: 559px) {
  .lang-ic, .lang a[aria-current] { display: none; }
  .lang a { min-height: var(--tap); }
  .top-act .nav-icon { display: none; }
}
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
.sec-h h2 { margin-top: 10px; font-size: var(--h2); }
.sec-h p { margin-top: 14px; color: var(--text-2); font-size: 16px; line-height: 1.7; }
.sec-h code, .note code { font-size: .9em; padding: 1px 5px; border-radius: var(--r-s); background: var(--code-bg); color: var(--text); }
.lead { color: var(--text-2); font-size: 17px; line-height: 1.7; text-wrap: pretty; }
.sec-more { margin-top: 24px !important; }

/* 分栏：左栏标题（宽屏随滚动停留），右栏内容；全站共用同一条对齐线 */
.split { display: grid; grid-template-columns: minmax(0, 4fr) minmax(0, 8fr); gap: 32px var(--gut); align-items: start; }
.split > .sec-h { margin: 0; position: sticky; top: calc(var(--top-h) + 40px); }
@media (max-width: 899px) { .split { grid-template-columns: 1fr; } .split > .sec-h { position: static; } }

/* 首屏：左文右图，一屏一幅构图；截图向右出血 */
.hero { min-height: min(calc(100svh - var(--top-h) - 86px), 860px); display: flex; align-items: center; padding: 56px 0; overflow-x: clip; }
.hero-grid { width: 100%; display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: var(--gut); align-items: center; }
.pill {
  display: inline-flex; align-items: center; gap: 8px; padding: 4px 6px 4px 12px; border: 1px solid var(--line); border-radius: 999px;
  background: var(--surface); color: var(--text-2); font-size: var(--fs-s); text-decoration: none; transition: border-color var(--fast) var(--ease);
}
.pill:hover { border-color: var(--line-strong); color: var(--text); }
.pill b { padding: 2px 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent-ink); font-weight: 600; font-size: var(--fs-xs); }
.hero h1 { margin-top: 24px; font-size: min(var(--h1), 48px); line-height: 1.16; }
:lang(zh) .hero h1 { word-break: keep-all; line-break: strict; }
.hero h1 em { font-style: normal; color: var(--accent-ink); }
.hero .lead { margin-top: 20px; max-width: 520px; font-size: 18px; }
.cta { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 36px; }
.cta-note { margin-top: 16px; color: var(--text-3); font-size: var(--fs-s); }
.invite { display: inline-flex; align-items: center; gap: 6px; margin-top: 10px; color: var(--text-2); font-size: var(--fs-s); }
.invite .ic { color: var(--accent); }
.hero-stage { position: relative; padding-bottom: 40px; }
.hero-stage .window { width: calc(100% + 160px); max-width: none; }
.hero-stage .phone { position: absolute; left: -16px; bottom: 0; width: 176px; }
@media (max-width: 899px) {
  .hero { min-height: 0; padding: 40px 0 8px; }
  .hero-grid { grid-template-columns: 1fr; gap: 40px; }
  .hero .lead { font-size: 16px; }
  .hero-stage { padding-bottom: 0; }
  .hero-stage .window { display: none; }
  .hero-stage .phone { position: static; width: min(280px, 78vw); }
}

.window { margin: 0 auto; max-width: 1080px; }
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

/* 来源条：首屏底边的一行，左对齐 */
.sources-in { display: flex; align-items: center; gap: 12px 28px; padding-top: 28px; padding-bottom: 28px; border-top: 1px solid var(--line); }
.sources p { flex: none; color: var(--text-3); font-size: var(--fs-s); }
.src-list { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px 22px; }
.src-list li { color: var(--text-2); font-size: var(--fs-m); line-height: 28px; }
@media (max-width: 899px) { .sources-in { flex-direction: column; align-items: flex-start; } }

/* 平台卡网格 */
.grid4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; }
.grid4.grid-2 { grid-template-columns: repeat(2, 1fr); }
@media (max-width: 999px) { .grid4 { grid-template-columns: repeat(2, 1fr); } }
@media (max-width: 559px) { .grid4, .grid4.grid-2 { grid-template-columns: 1fr; } }

/* 要点：不用卡片，用细线分隔的条目；图标在左，标题与说明在右 */
.rows { display: grid; }
.rows-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 40px; }
.rows + .rows { margin-top: 32px; }
.point { display: grid; grid-template-columns: 40px minmax(0, 1fr); column-gap: 18px; padding: 24px 0; border-top: 1px solid var(--line); }
.point > :not(.badge-ic) { grid-column: 2; }
.point h3 { font-size: var(--fs-l); }
.point p { margin-top: 6px; color: var(--text-2); line-height: 1.7; }
.rows-plain .point { grid-template-columns: minmax(0, 1fr); padding: 20px 0; }
.rows-plain .point > * { grid-column: 1; }
.badge-ic { grid-row: span 2; display: grid; place-items: center; width: 40px; height: 40px; border-radius: 10px; background: var(--accent-soft); color: var(--accent-ink); }
@media (max-width: 699px) { .rows-2 { grid-template-columns: 1fr; } }

/* 图文交替 */
.feature { display: grid; grid-template-columns: minmax(0, 4fr) minmax(0, 8fr); gap: 56px; align-items: center; }
.feature.narrow-media { grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); }
.feature + .feature { margin-top: 128px; }
.feature.flip { grid-template-columns: minmax(0, 8fr) minmax(0, 4fr); }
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
  .feature, .feature.flip { grid-template-columns: 1fr; gap: 32px; }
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

/* 结尾：一行靠左的引导，按钮在右，不做色带 */
.closing { border-top: 1px solid var(--line); }
.closing-in { display: flex; align-items: center; justify-content: space-between; gap: 24px 48px; flex-wrap: wrap; padding-top: 64px; padding-bottom: 64px; }
.closing h2 { font-size: var(--h2); }
.closing p { margin-top: 10px; color: var(--text-2); font-size: 16px; }
.closing .cta { margin-top: 0; }

/* 页脚 */
.foot { border-top: 1px solid var(--line); background: var(--panel); padding: 56px 0 calc(32px + env(safe-area-inset-bottom)); color: var(--text-2); }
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

/* 页头（内页）：左栏大标题，右栏说明，与正文分栏对齐 */
.page-h { display: grid; grid-template-columns: minmax(0, 4fr) minmax(0, 8fr); gap: 20px var(--gut); align-items: end; padding: 88px 0 56px; margin-bottom: 56px; border-bottom: 1px solid var(--line); }
.page-h.wide { align-items: start; }
.page-h.wide .page-h-t { grid-column: 1 / -1; }
.page-h.wide .page-h-d { grid-column: 2; }
.page-h h1 { margin-top: 12px; font-size: var(--h1); line-height: 1.15; }
.page-h .lead { max-width: 680px; }
@media (max-width: 899px) { .page-h { grid-template-columns: 1fr; padding: 40px 0 28px; margin-bottom: 32px; } .page-h-d { grid-column: 1; } }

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
