// 下载引导页：{BASE}/download/（客户端「检查更新」、设置页和二维码都指向这里，地址不能改）；英文 {BASE}/download/en/
import { esc, ic, safeFile, copyBtn } from '../lib.mjs';
import { platformScript } from './home.mjs';

function extBrowsers(L, e) {
  return /^\d+$/.test(String(e.min_chrome || '')) ? L.t('plat.ext.browsersMin', { min: e.min_chrome }) : L.t('plat.ext.browsers');
}

/**
 * 四张平台卡片（首页和下载页共用）。compact：首页用，按钮跳到下载页对应步骤以外，不显示文件细节。
 * 链接都写绝对路径：首页在 /site/，安装包在 /download/（两种语言共用）。
 */
export function platformCards(m, L, { compact = false, qr = '' } = {}) {
  const { t, U } = L;
  const cards = [];
  // download 属性：中文页用中文文件名；英文页用 ASCII 文件名（服务端的 Content-Disposition 仍可能给中文名）
  const btn = (pkg, label) =>
    `<a class="btn btn-primary btn-block" href="${U.pkg}${esc(safeFile(pkg.file))}" download="${esc(L.lang === 'zh' ? pkg.display_name || pkg.file : pkg.file)}">${ic('download')}<span>${label}</span><span class="meta">${esc(L.size(pkg.bytes))}</span></a>`;
  const sub = (anchor) => `<p class="plat-sub"><a href="${U.download}#${anchor}">${t('plat.installSteps')}</a></p>`;
  const tag = `<span class="plat-tag">${t('plat.recommended')}</span>`;
  if (m.apk && safeFile(m.apk.file)) {
    const android = `
  <div class="plat-h"><span class="badge-ic">${ic('smartphone', 20)}</span><h3>Android</h3>${tag}</div>
  <p class="plat-desc">${t('plat.android.desc')}</p>
  <p class="plat-meta">${t('plat.android.meta', { min: esc(m.apk.min_android || '8.0'), version: esc(m.version) })}</p>
  ${btn(m.apk, t('plat.android.btn'))}${sub('install-android')}`;
    const content = qr ? `<div class="apk-info">${android}</div>
  <figure class="apk-qr">${qr}<figcaption>${t('dl.android.qr')}</figcaption></figure>` : android;
    cards.push(`<article class="plat${qr ? ' with-qr' : ''}" data-platform="android"${compact ? '' : ' id="android"'}>${content}</article>`);
  }
  if (m.windows && safeFile(m.windows.file)) {
    const w = m.windows;
    cards.push(`<article class="plat" data-platform="windows"${compact ? '' : ' id="windows"'}>
  <div class="plat-h"><span class="badge-ic">${ic('monitor', 20)}</span><h3>Windows</h3>${tag}</div>
  <p class="plat-desc">${t('plat.windows.desc')}</p>
  <p class="plat-meta">${esc(L.local(w.min_os, 'plat.windows.minOs'))}</p>
  ${btn(w, t('plat.windows.btn'))}${sub('install-windows')}
</article>`);
  }
  if (m.extension && safeFile(m.extension.file)) {
    const e = m.extension;
    cards.push(`<article class="plat" data-platform="extension"${compact ? '' : ' id="extension"'}>
  <div class="plat-h"><span class="badge-ic">${ic('puzzle', 20)}</span><h3>${t('plat.ext.title')}</h3>${tag}</div>
  <p class="plat-desc">${t('plat.ext.desc')}</p>
  <p class="plat-meta">${t('plat.ext.meta', { browsers: esc(extBrowsers(L, e)) })}${e.version ? ' · v' + esc(e.version) : ''}</p>
  ${btn(e, t('plat.ext.btn'))}${sub('install-extension')}
</article>`);
  }
  cards.push(`<article class="plat" data-platform="web"${compact ? '' : ' id="web"'}>
  <div class="plat-h"><span class="badge-ic">${ic('globe', 20)}</span><h3>${t('plat.web.title')}</h3>${tag}</div>
  <p class="plat-desc">${t('plat.web.desc')}</p>
  <p class="plat-meta">${t('plat.web.meta')}</p>
  <a class="btn btn-block" href="${U.app}">${ic('ext')}<span>${t('plat.web.btn')}</span></a>${sub('install-web')}
</article>`);
  return cards.join('\n');
}

function panel(id, title, icon, body) {
  return `<section class="tab-panel" id="install-${id}" role="tabpanel" aria-labelledby="tab-${id}">
  <h3 class="tab-title">${ic(icon, 18)}${title}</h3>
  ${body}
</section>`;
}

const lis = (items, indent = '    ') => items.map((x) => `${indent}<li>${x}</li>`).join('\n');

export function downloadPage(m, qr, L) {
  const { t, U } = L;
  const v = esc(m.version);
  const androidBody = `<ol class="steps">
${lis(t.list('dl.android.steps'))}
</ol>
<p class="note">${ic('alert', 16)}<span>${t('dl.android.note')}</span></p>`;
  const winBody = `<ol class="steps">
  <li>${t('dl.win.download')}</li>
  ${m.windows?.signed === false ? `<li>${t('dl.win.unsigned')}</li>` : ''}
${lis(t.list('dl.win.steps'), '  ')}
</ol>`;
  const extBody = `<ol class="steps">
${lis(t.list('dl.ext.steps', { server: esc(m.web_url || 'https://www.niuwancheng.cn/note/'), guide: U.guide }), '  ')}
</ol>
<p class="note">${ic('refresh', 16)}<span>${t('dl.ext.upgrade')}</span></p>`;
  const webBody = `<ol class="steps">
${lis(t.list('dl.web.steps', { app: U.app }), '  ')}
</ol>`;

  const tabs = [];
  const panels = [];
  const add = (id, label, icon, title, body) => {
    tabs.push(`<button type="button" role="tab" id="tab-${id}" aria-controls="install-${id}" data-tab="${id}">${ic(icon, 16)}<span>${label}</span></button>`);
    panels.push(panel(id, title, icon, body));
  };
  if (m.apk) add('android', 'Android', 'smartphone', t('dl.panel.android'), androidBody);
  if (m.windows) add('windows', 'Windows', 'monitor', t('dl.panel.windows'), winBody);
  if (m.extension) add('extension', t('dl.tab.extension'), 'puzzle', t('dl.panel.extension'), extBody);
  add('web', t('dl.tab.web'), 'globe', t('dl.panel.web'), webBody);

  // 校验表：当前版本全部文件
  const files = [
    m.apk && [t('dl.sum.apk'), m.apk],
    m.windows && [t('dl.sum.win'), m.windows],
    m.extension && [t('dl.sum.ext'), m.extension],
  ].filter(Boolean);
  const sums = files
    .map(([label, f]) => `<tr><th scope="row">${label}<span>${esc(f.file)} · ${esc(L.size(f.bytes))}</span></th><td><div class="hash"><code>${esc(f.sha256)}</code>${copyBtn(L, f.sha256, t('dl.sum.shaOf', { label }))}</div></td></tr>`)
    .join('');
  const cert = m.apk?.cert_sha256
    ? `<tr><th scope="row">${t('dl.sum.cert')}<span>${t('dl.sum.certNote')}</span></th><td><div class="hash"><code>${esc(m.apk.cert_sha256)}</code>${copyBtn(L, m.apk.cert_sha256, t('dl.sum.certCopy'))}</div></td></tr>`
    : '';
  const pastCount = Array.isArray(m.history) ? m.history.length : m.previous ? 1 : 0;
  const released = m.released_at ? t('common.released', { date: esc(L.day(m.released_at)) }) : '';

  return {
    title: t('dl.title'),
    description: t('dl.description'),
    key: 'download',
    active: 'download',
    body: `
<div class="wrap">
<p class="inapp" id="inapp" role="status" hidden>${ic('alert', 18)}<span>${t('dl.inapp')}</span></p>
<header class="page-h">
  <div class="page-h-t"><span class="eyebrow">${t('dl.eyebrow')}</span>
  <h1>${t('dl.h1')}</h1></div>
  <div class="page-h-d"><p class="lead">${t('dl.lead', { version: `<b class="num">${v}</b>`, released, changelog: U.changelog })}</p>
  <p class="invite">${ic('key', 15)}<span>${t('common.invite', { guide: U.guide })}</span></p></div>
</header>
<div class="grid4 downloads">${platformCards(m, L, { qr })}</div>
</div>

<section class="sec" id="install" aria-labelledby="h-install">
  <div class="wrap split">
    <div class="sec-h"><span class="eyebrow">${t('dl.install.eyebrow')}</span><h2 id="h-install">${t('dl.install.h2')}</h2></div>
    <div><div class="tabs" role="tablist" aria-label="${esc(t('dl.install.tabs'))}">${tabs.join('')}</div>
    <div class="tab-panels">${panels.join('')}</div></div>
  </div>
</section>



<section class="sec" id="faq" aria-labelledby="h-faq">
  <div class="wrap split">
    <div class="sec-h"><span class="eyebrow">${t('dl.faq.eyebrow')}</span><h2 id="h-faq">${t('dl.faq.h2')}</h2></div>
    <div class="faq">
${FAQ(L)}
    </div>
  </div>
</section>
<section class="sec" id="verify" aria-labelledby="h-verify">
  <div class="wrap">
    <details class="verify">
      <summary><span class="eyebrow">${ic('shield', 16)}${t('dl.verify.eyebrow')}</span><h2 id="h-verify">${t('dl.verify.h2')}</h2></summary>
      <p class="verify-how">${t('dl.verify.how')}</p>
      <div class="table-wrap"><table class="sums"><tbody>${sums}${cert}</tbody></table></div>
    </details>
    <p class="cta-note"><a class="link-arrow" href="${U.changelog}">${ic('history', 16)}${t('dl.history', { count: pastCount ? t('dl.historyCount', { n: pastCount }) : '' })}${ic('arrow', 16)}</a></p>
  </div>
</section>`,
    script: platformScript + TAB_SCRIPT,
  };
}

// 常见问题：[语言文件里的键前缀, details 的 id]。id 两种语言相同（页面里有 #faq-sign 链接）
const FAQS = [
  ['register'], ['inapp'], ['unknown'], ['sign', 'faq-sign'], ['smartscreen'], ['webview'], ['extload'], ['devmode'], ['rollback'], ['apple'],
];
const FAQ = (L) => '\n' + FAQS.map(([k, id]) =>
  `<details${id ? ` id="${id}"` : ''}><summary>${L.t(`faq.${k}.q`)}</summary><div class="a">${L.t.list(`faq.${k}.a`, { changelog: L.U.changelog }).map((p) => `<p>${p}</p>`).join('')}</div></details>`,
).join('\n') + '\n';

// 安装步骤的标签切换：默认选当前平台；地址带 #install-xxx 或从卡片的「安装步骤」进来时切到对应标签。
// 没有脚本时全部步骤依次显示。
const TAB_SCRIPT = `(function(){
  var list=document.querySelector('.tabs'); if(!list) return;
  var btns=[].slice.call(list.querySelectorAll('[role=tab]'));
  var wrap=document.querySelector('.tab-panels'); wrap.classList.add('is-tabs');
  function show(id,focus){
    var ok=false;
    btns.forEach(function(b){var on=b.getAttribute('data-tab')===id; if(on) ok=true; b.setAttribute('aria-selected',on?'true':'false'); b.tabIndex=on?0:-1; if(on&&focus) b.focus();
      document.getElementById('install-'+b.getAttribute('data-tab')).hidden=!on;});
    return ok;
  }
  btns.forEach(function(b,i){
    b.addEventListener('click',function(){show(b.getAttribute('data-tab')); history.replaceState(null,'','#install-'+b.getAttribute('data-tab'));});
    b.addEventListener('keydown',function(e){var d=e.key==='ArrowRight'?1:e.key==='ArrowLeft'?-1:0; if(!d) return; e.preventDefault(); var n=btns[(i+d+btns.length)%btns.length]; show(n.getAttribute('data-tab'),true);});
  });
  function fromHash(){var m=/^#install-([a-z]+)$/.exec(location.hash); if(m&&show(m[1])){document.getElementById('install').scrollIntoView(); return true;} return false;}
  if(!fromHash()){var r=(window.__plat||{}).rec; if(!r||!show(r)) show(btns[0].getAttribute('data-tab'));}
  window.addEventListener('hashchange',fromHash);
})();`;

export const DOWNLOAD_CSS = String.raw`
.inapp { display: flex; gap: 10px; align-items: flex-start; margin: 20px 0 0; padding: 12px 14px; border-radius: var(--r-l); background: var(--warn-soft); color: var(--text); line-height: 1.6; }
.inapp .ic { color: var(--warn); margin-top: 2px; }
.inapp[hidden] { display: none; }
.tabs { gap: 4px; padding: 4px; margin-bottom: 28px; width: fit-content; max-width: 100%; border-radius: var(--r-l); background: var(--surface-2); }

.js .tabs { display: flex; }
.tabs { display: none; }
@media (max-width: 639px) { .js .tabs[role=tablist] { display: grid; grid-template-columns: 1fr 1fr; width: 100%; } .tabs [role=tab] { justify-content: center; padding: 0 8px; } }
.tabs [role=tab] {
  display: inline-flex; align-items: center; gap: 8px; min-height: 40px; padding: 0 16px; border: 0; border-radius: var(--r-m);
  background: transparent; color: var(--text-2); font: inherit; font-weight: 550; white-space: nowrap; cursor: pointer;
  transition: background-color var(--fast) var(--ease), color var(--fast) var(--ease), box-shadow var(--fast) var(--ease);
}
.tabs [role=tab]:hover { color: var(--text); }
.tabs [role=tab][aria-selected=true] { background: var(--surface); color: var(--text); box-shadow: var(--shadow-pane); }
.tab-panel + .tab-panel { margin-top: 48px; }
.is-tabs .tab-panel + .tab-panel { margin-top: 0; }
.tab-panel { max-width: 860px; }
.tab-title { display: flex; align-items: center; gap: 10px; margin-bottom: 20px; font-size: var(--fs-l); }
.is-tabs .tab-title { display: none; }
.downloads { grid-auto-flow: dense; }
.plat.with-qr { grid-column: span 2; flex-direction: row; align-items: center; gap: 24px; }
.apk-info { display: flex; flex-direction: column; flex: 1; align-self: stretch; min-width: 0; }
.apk-qr { margin: 0; padding-left: 24px; border-left: 1px solid var(--line); text-align: center; font-size: var(--fs-s); font-weight: 550; }
.apk-qr svg { display: block; margin: 0 auto 8px; border-radius: var(--r-m); }
@media (min-width: 1000px) {
  .downloads:has(.plat:nth-child(4)) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .downloads:has(.plat:nth-child(4)) .with-qr { grid-column: auto; }
}
@media (max-width: 559px) {
  .plat.with-qr { grid-column: auto; flex-direction: column; gap: 16px; }
  .apk-qr { width: 100%; padding: 12px 0 0; border-left: 0; border-top: 1px solid var(--line); }
}
.table-wrap { overflow-x: auto; border: 1px solid var(--line); border-radius: var(--r-xl); background: var(--surface); }
.sums { width: 100%; border-collapse: collapse; }
.sums th, .sums td { padding: 14px 18px; text-align: left; vertical-align: top; border-top: 1px solid var(--line); }
.sums tr:first-child th, .sums tr:first-child td { border-top: 0; }
.sums th { width: 30%; min-width: 180px; font-weight: 600; }
.sums th span { display: block; margin-top: 2px; color: var(--text-3); font-weight: 400; font-size: var(--fs-s); font-family: var(--mono); overflow-wrap: anywhere; }
.hash { display: flex; align-items: flex-start; gap: 8px; }
.hash code { flex: 1; min-width: 0; font-size: var(--fs-s); line-height: 1.6; color: var(--text-2); word-break: break-all; user-select: all; -webkit-user-select: all; }
@media (max-width: 639px) { .sums th, .sums td { display: block; width: auto; } .sums td { border-top: 0; padding-top: 0; } }
#verify { padding-top: 0; border-top: 0; }
#verify .cta-note { margin-top: 20px; }
.verify { border: 1px solid var(--line); border-radius: var(--r-xl); padding: 0 20px; background: var(--surface); }
.verify summary { list-style: none; cursor: pointer; display: flex; flex-direction: column; gap: 4px; padding: 18px 0; }
.verify summary::-webkit-details-marker { display: none; }
.verify summary h2 { font-size: var(--fs-l); }
.verify summary:hover h2 { color: var(--accent-ink); }
.verify[open] { padding-bottom: 20px; }
.verify-how { margin-bottom: 16px; color: var(--text-2); line-height: 1.7; }
.verify-how code { font-size: .9em; padding: 1px 5px; border-radius: var(--r-s); background: var(--code-bg); }
`;
