// 官网首页：{BASE}/site/（英文 {BASE}/site/en/）
import { esc, ic, shot, windowFrame, phoneFrame } from '../lib.mjs';
import { platformCards } from './download.mjs';

export function homePage(m, L) {
  const { t, U } = L;
  const ext = `<a class="pill" href="${U.changelog}"><span>${t(t.has(`home.pill.${m.version}`) ? `home.pill.${m.version}` : 'home.pillNew', { version: esc(m.version) })}</span><b>${t('home.pillLink')}</b></a>`;
  const ticks = (key) => t.list(key).map((x) => `<li>${ic('check', 16)}<span>${x}</span></li>`).join('\n          ');
  const src = t.list('home.sourceList');
  return {
    title: null,
    description: t('home.description'),
    key: 'home',
    active: 'home',
    body: `
<section class="hero">
  <div class="wrap hero-grid">
    <div class="hero-in">
      ${ext}
      <h1>${t('home.h1')}</h1>
      <p class="lead">${t('home.lead')}</p>
      <div class="cta">
        <a class="btn btn-primary btn-lg" href="${U.download}">${ic('download')}<span>${t('home.ctaDownload')}</span></a>
        <a class="btn btn-lg" href="${U.app}"><span>${t('nav.openApp')}</span>${ic('arrow')}</a>
      </div>
      <p class="cta-note">${t('home.ctaNote')}</p>
      <p class="invite">${ic('key', 15)}<span>${t('common.invite', { guide: U.guide })}</span></p>
    </div>
    <div class="hero-stage">
      ${windowFrame(shot(L, 'desk-doc', t('home.altDesk'), { w: 1600, h: 1000, eager: true }), 'www.niuwancheng.cn/note')}
      ${phoneFrame(shot(L, 'm-inbox', t('home.altPhone'), { w: 780, h: 1688 }))}
    </div>
  </div>
</section>

<section class="sources" aria-labelledby="h-src">
  <div class="wrap"><div class="sources-in">
    <p id="h-src">${t('home.sources')}</p>
    <ul class="src-list">
      ${src.slice(0, 6).map((x) => `<li>${x}</li>`).join('')}
      ${src.slice(6).map((x) => `<li>${x}</li>`).join('')}
    </ul>
  </div></div>
</section>

<section class="sec" aria-labelledby="h-why">
  <div class="wrap split">
    <div class="sec-h">
      <span class="eyebrow">${t('home.why.eyebrow')}</span>
      <h2 id="h-why">${t('home.why.h2')}</h2>
      <p>${t('home.why.p')}</p>
    </div>
    <div class="rows">
      <div class="point"><span class="badge-ic">${ic('share', 20)}</span><h3>${t('home.why.save.h')}</h3><p>${t('home.why.save.p')}</p></div>
      <div class="point"><span class="badge-ic">${ic('refresh', 20)}</span><h3>${t('home.why.sync.h')}</h3><p>${t('home.why.sync.p')}</p></div>
      <div class="point"><span class="badge-ic">${ic('search', 20)}</span><h3>${t('home.why.search.h')}</h3><p>${t('home.why.search.p')}</p></div>
    </div>
  </div>
</section>

<section class="sec sec-alt" aria-labelledby="h-tour">
  <div class="wrap">
    <div class="sec-h">
      <span class="eyebrow">${t('home.tour.eyebrow')}</span>
      <h2 id="h-tour">${t('home.tour.h2')}</h2>
    </div>
    <div class="feature">
      <div class="feature-text">
        <span class="eyebrow">${ic('inbox', 16)}${t('home.inbox.eyebrow')}</span>
        <h3>${t('home.inbox.h3')}</h3>
        <p>${t('home.inbox.p')}</p>
        <ul class="ticks">
          ${ticks('home.inbox.ticks')}
        </ul>
        <a class="link-arrow more" href="${U.features}">${t('home.inbox.more')}${ic('arrow', 16)}</a>
      </div>
      <div class="feature-media">${windowFrame(shot(L, 'desk-inbox', t('home.inbox.alt'), { w: 1600, h: 1000 }), t('home.inbox.window'))}</div>
    </div>
    <div class="feature flip">
      <div class="feature-text">
        <span class="eyebrow">${ic('pen', 16)}${t('home.memo.eyebrow')}</span>
        <h3>${t('home.memo.h3')}</h3>
        <p>${t('home.memo.p')}</p>
        <ul class="ticks">
          ${ticks('home.memo.ticks')}
        </ul>
      </div>
      <div class="feature-media">${phoneFrame(shot(L, 'm-memo', t('home.memo.alt'), { w: 780, h: 1688 }))}</div>
    </div>
  </div>
</section>

<section class="sec" id="download" aria-labelledby="h-dl">
  <div class="wrap split">
    <div class="sec-h">
      <span class="eyebrow">${t('home.dl.eyebrow')}</span>
      <h2 id="h-dl">${t('home.dl.h2')}</h2>
      <p>${t('home.dl.p')}</p>
      <p class="sec-more"><a class="link-arrow" href="${U.download}">${t('home.dl.more')}${ic('arrow', 16)}</a></p>
    </div>
    <div class="grid4 grid-2">${platformCards(m, L, { compact: true })}</div>
  </div>
</section>

<section class="closing" aria-labelledby="h-go">
  <div class="wrap closing-in">
    <div><h2 id="h-go">${t('home.go.h2')}</h2>
    <p>${t('home.go.p')}</p></div>
    <div class="cta">
      <a class="btn btn-primary btn-lg" href="${U.app}"><span>${t('nav.openApp')}</span>${ic('arrow')}</a>
      <a class="btn btn-lg" href="${U.guide}">${ic('book')}<span>${t('nav.guide')}</span></a>
    </div>
  </div>
</section>
`,
    script: platformScript,
  };
}

// 识别当前设备，高亮对应平台卡片（首页和下载页共用）
export const platformScript = `(function(){
  var ua=navigator.userAgent;
  var inApp=/MicroMessenger|\\bQQ\\/|Lark|Feishu|DingTalk|Weibo|AlipayClient|aweme|NewsArticle/i.test(ua);
  var p=/Android/i.test(ua)&&!/OpenHarmony/i.test(ua)?'android':/Windows NT/i.test(ua)?'windows':/iPhone|iPad|Macintosh|OpenHarmony/i.test(ua)?'web':'';
  var extOk=!inApp&&/(?:Chrome|Chromium|Edg)\\/\\d/.test(ua)&&!/Android|Mobile|iPhone|iPad|OpenHarmony|OPR\\//i.test(ua);
  window.__plat={p:p,extOk:extOk,inApp:inApp};
  function mark(k){var c=document.querySelectorAll('.plat[data-platform="'+k+'"]'); for(var i=0;i<c.length;i++) c[i].classList.add('is-match');}
  // 每位访客只推荐一个：安卓 → Android；Windows → Windows；其他电脑上的 Chrome / Edge → 浏览器扩展；其余 → 网页版
  var rec=p==='android'||p==='windows'?p:extOk?'extension':p?'web':'';
  if(rec) mark(rec);
  window.__plat.rec=rec;
  // 推荐的卡片挪到最前（各自保持原顺序）
  var grids=document.querySelectorAll('.grid4');
  for(var g=0;g<grids.length;g++){var hit=grids[g].querySelectorAll('.plat.is-match'); for(var j=hit.length-1;j>=0;j--) grids[g].insertBefore(hit[j],grids[g].firstChild);}
  var w=document.getElementById('inapp'); if(w&&inApp) w.hidden=false;
})();`;
