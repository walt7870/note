// 使用指南：{BASE}/site/guide/（英文 {BASE}/site/en/guide/）
import { esc, ic } from '../lib.mjs';

// [锚点 id（两种语言相同）, 语言文件里的标题键]
const SECTIONS = [
  ['start', 'guide.sec.start'],
  ['capture-phone', 'guide.sec.capturePhone'],
  ['capture-web', 'guide.sec.captureWeb'],
  ['sync', 'guide.sec.sync'],
  ['organize', 'guide.sec.organize'],
  ['write', 'guide.sec.write'],
  ['search', 'guide.sec.search'],
  ['memo', 'guide.sec.memo'],
  ['files', 'guide.sec.files'],
  ['settings', 'guide.sec.settings'],
  ['tokens', 'guide.sec.tokens'],
  ['privacy', 'guide.sec.privacy'],
];

export function guidePage(m, L) {
  const { t, U } = L;
  const server = esc(m.web_url || 'https://www.niuwancheng.cn/note/');
  const toc = SECTIONS.map(([id, k]) => `<a href="#${id}">${t(k)}</a>`).join('');
  const h2 = (id) => `<h2 id="${id}">${t(SECTIONS.find((x) => x[0] === id)[1])}</h2>`;
  const items = (key, vars) => t.list(key, vars).map((x) => `  <li>${x}</li>`).join('\n');
  const steps = (key, vars) => `<ol class="steps">\n${items(key, vars)}\n</ol>`;
  const list = (key, vars) => `<ul class="list">\n${items(key, vars)}\n</ul>`;
  const v = { app: U.app, download: U.download, server };
  return {
    title: t('guide.title'),
    description: t('guide.description'),
    key: 'guide',
    active: 'guide',
    body: `
<div class="wrap">
<header class="page-h wide">
  <div class="page-h-t"><span class="eyebrow">${t('guide.eyebrow')}</span>
  <h1>${t('guide.h1')}</h1></div>
  <div class="page-h-d"><p class="lead">${t('guide.lead', v)}</p></div>
</header>
<div class="doc">
<nav class="doc-toc" aria-label="${esc(t('guide.toc'))}"><p>${t('guide.toc')}</p>${toc}</nav>
<article class="prose">

${h2('start')}
${steps('guide.start.steps')}
<p class="note">${ic('globe', 16)}<span>${t('guide.start.note', v)}</span></p>

${h2('capture-phone')}
<p>${t('guide.phone.intro')}</p>
${steps('guide.phone.steps')}
${t.list('guide.phone.p').map((x) => `<p>${x}</p>`).join('\n')}

${h2('capture-web')}
<p>${t('guide.web.intro', v)}</p>
${list('guide.web.list')}
<p>${t('guide.web.p')}</p>

${h2('sync')}
<p>${t('guide.sync.intro')}</p>
${steps('guide.sync.steps')}
<p class="note">${ic('shield', 16)}<span>${t('guide.sync.note')}</span></p>
<p>${t('guide.sync.p')}</p>

${h2('organize')}
<p>${t('guide.org.intro')}</p>
${list('guide.org.list')}

${h2('write')}
<p>${t('guide.write.intro')}</p>
${list('guide.write.list')}

${h2('search')}
<p>${t('guide.search.p')}</p>

${h2('memo')}
<p>${t('guide.memo.intro')}</p>
${list('guide.memo.list')}

${h2('files')}
<p>${t('guide.files.intro')}</p>
${list('guide.files.list')}

${h2('settings')}
${list('guide.settings.list')}

${h2('tokens')}
<p>${t('guide.tokens.intro')}</p>
${steps('guide.tokens.steps')}

${h2('privacy')}
${list('guide.privacy.list')}

<p class="note">${ic('alert', 16)}<span>${t('guide.faqNote', v)}</span></p>
</article>
</div>
</div>`,
    script: TOC_SCRIPT,
  };
}

// 目录随滚动高亮当前章节
const TOC_SCRIPT = `(function(){
  var links=[].slice.call(document.querySelectorAll('.doc-toc a')); if(!links.length||!('IntersectionObserver' in window)) return;
  var map={}; links.forEach(function(a){map[a.getAttribute('href').slice(1)]=a;});
  var heads=links.map(function(a){return document.getElementById(a.getAttribute('href').slice(1));}).filter(Boolean);
  var cur=null;
  function set(id){ if(cur===id) return; cur=id; links.forEach(function(a){ if(a===map[id]) a.setAttribute('aria-current','true'); else a.removeAttribute('aria-current'); }); }
  var io=new IntersectionObserver(function(){
    var top=null; for(var i=0;i<heads.length;i++){ if(heads[i].getBoundingClientRect().top<140) top=heads[i].id; }
    set(top||heads[0].id);
  },{rootMargin:'-80px 0px -60% 0px',threshold:[0,1]});
  heads.forEach(function(h){io.observe(h);});
})();`;

export const GUIDE_CSS = String.raw`
.doc { display: grid; grid-template-columns: minmax(0, 4fr) minmax(0, 8fr); gap: var(--gut); padding-bottom: var(--sec); }
.doc-toc { position: sticky; top: calc(var(--top-h) + 24px); align-self: start; display: flex; flex-direction: column; gap: 2px; max-height: calc(100vh - var(--top-h) - 48px); overflow: auto; }
.doc-toc p { margin-bottom: 8px; color: var(--text-3); font-size: var(--fs-s); font-weight: 600; }
.doc-toc a { padding: 6px 12px; border-left: 2px solid var(--line); color: var(--text-2); text-decoration: none; font-size: var(--fs-m); transition: color var(--fast) var(--ease), border-color var(--fast) var(--ease); }
.doc-toc a:hover { color: var(--text); }
.doc-toc a[aria-current] { color: var(--accent-ink); border-left-color: var(--accent); font-weight: 600; }
.prose { max-width: 720px; font-size: 15px; line-height: 1.8; color: var(--text-2); }
.prose h2 { margin: 56px 0 16px; padding-top: 8px; font-size: 24px; color: var(--text); }
.prose h2:first-child { margin-top: 0; }
.prose p { margin: 12px 0; }
.prose .steps, .prose .list { margin: 16px 0; }
.prose b { color: var(--text); font-weight: 600; }
.list { padding-left: 1.2em; }
.list li { margin: 8px 0; }
.list li::marker { color: var(--text-3); }
@media (max-width: 899px) {
  .doc { grid-template-columns: 1fr; gap: 8px; }
  .doc-toc { position: static; max-height: none; flex-direction: row; flex-wrap: wrap; gap: 6px; padding-bottom: 16px; border-bottom: 1px solid var(--line); }
  .doc-toc p { width: 100%; margin: 0; }
  .doc-toc a { border: 1px solid var(--line); border-radius: 999px; padding: 4px 12px; font-size: var(--fs-s); }
  .doc-toc a[aria-current] { border-color: var(--accent); }
}
`;
