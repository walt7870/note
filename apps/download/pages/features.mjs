// 产品介绍页：{BASE}/site/features/（英文 {BASE}/site/en/features/）
import { ic, shot, windowFrame, phoneFrame } from '../lib.mjs';

export function featuresPage(m, L) {
  const { t, U } = L;
  const ticks = (key) => t.list(key).map((x) => `<li>${ic('check', 16)}<span>${x}</span></li>`).join('\n          ');
  const point = (icon, key) => `<div class="point">${icon ? `<span class="badge-ic">${ic(icon, 20)}</span>` : ''}<h3>${t(key + '.h')}</h3><p>${t(key + '.p')}</p></div>`;
  const chips = ['capture', 'clipper', 'organize', 'write', 'search', 'more'].map((k) => `<a href="#${k}">${t('feat.chip.' + k)}</a>`).join('');
  return {
    title: t('feat.title'),
    description: t('feat.description'),
    key: 'features',
    active: 'features',
    body: `
<div class="wrap">
<header class="page-h wide">
  <div class="page-h-t"><span class="eyebrow">${t('feat.eyebrow')}</span>
  <h1>${t('feat.h1')}</h1></div>
  <div class="page-h-d"><p class="lead">${t('feat.lead')}</p>
  <nav class="chips" aria-label="${t('feat.toc')}">
    ${chips}
  </nav></div>
</header>
</div>

<section class="sec" id="capture" aria-labelledby="h-capture">
  <div class="wrap">
    <div class="feature">
      <div class="feature-text">
        <span class="eyebrow">${ic('share', 16)}${t('feat.capture.eyebrow')}</span>
        <h3 id="h-capture">${t('feat.capture.h3')}</h3>
        <p>${t('feat.capture.p')}</p>
        <ul class="ticks">
          ${ticks('feat.capture.ticks')}
        </ul>
      </div>
      <div class="feature-media">${phoneFrame(shot(L, 'm-inbox', t('feat.capture.alt'), { w: 780, h: 1688 }))}</div>
    </div>
  </div>
</section>

<section class="sec sec-alt" id="clipper" aria-labelledby="h-clipper">
  <div class="wrap split">
    <div class="sec-h">
      <span class="eyebrow">${ic('puzzle', 16)}${t('feat.clipper.eyebrow')}</span>
      <h2 id="h-clipper">${t('feat.clipper.h2')}</h2>
      <p>${t('feat.clipper.p')}</p>
      <p class="sec-more"><a class="link-arrow" href="${U.download}#install-extension">${t('feat.clipper.install')}${ic('arrow', 16)}</a></p>
    </div>
    <div>
    <div class="rows rows-2 rows-plain">
      ${point('', 'feat.clipper.xhs')}
      ${point('', 'feat.clipper.bili')}
      ${point('', 'feat.clipper.zhihu')}
      ${point('', 'feat.clipper.douyin')}
    </div>
    <div class="rows">
      ${point('shield', 'feat.clipper.privacy')}
      ${point('keyboard', 'feat.clipper.any')}
      ${point('folder', 'feat.clipper.where')}
    </div>
    </div>
  </div>
</section>

<section class="sec" id="organize" aria-labelledby="h-org">
  <div class="wrap">
    <div class="feature flip">
      <div class="feature-text">
        <span class="eyebrow">${ic('inbox', 16)}${t('feat.org.eyebrow')}</span>
        <h3 id="h-org">${t('feat.org.h3')}</h3>
        <p>${t('feat.org.p')}</p>
        <ul class="ticks">
          ${ticks('feat.org.ticks')}
        </ul>
      </div>
      <div class="feature-media">${windowFrame(shot(L, 'desk-space', t('feat.org.alt'), { w: 1600, h: 1000 }), t('feat.org.window'))}</div>
    </div>
  </div>
</section>

<section class="sec sec-alt" id="write" aria-labelledby="h-write">
  <div class="wrap">
    <div class="feature">
      <div class="feature-text">
        <span class="eyebrow">${ic('pen', 16)}${t('feat.write.eyebrow')}</span>
        <h3 id="h-write">${t('feat.write.h3')}</h3>
        <p>${t('feat.write.p')}</p>
        <ul class="ticks">
          ${ticks('feat.write.ticks')}
        </ul>
      </div>
      <div class="feature-media">${windowFrame(shot(L, 'desk-doc', t('feat.write.alt'), { w: 1600, h: 1000 }), t('feat.write.window'))}</div>
    </div>
  </div>
</section>

<section class="sec" id="search" aria-labelledby="h-search">
  <div class="wrap">
    <div class="feature flip">
      <div class="feature-text">
        <span class="eyebrow">${ic('search', 16)}${t('feat.search.eyebrow')}</span>
        <h3 id="h-search">${t('feat.search.h3')}</h3>
        <p>${t('feat.search.p')}</p>
      </div>
      <div class="feature-media">${windowFrame(shot(L, 'desk-search', t('feat.search.alt'), { w: 1600, h: 1000 }), t('feat.search.window'))}</div>
    </div>
  </div>
</section>

<section class="sec sec-alt" id="more" aria-labelledby="h-more">
  <div class="wrap split">
    <div class="sec-h"><span class="eyebrow">${t('feat.more.eyebrow')}</span><h2 id="h-more">${t('feat.more.h2')}</h2></div>
    <div class="rows rows-2">
      ${point('palette', 'feat.more.look')}
      ${point('wifiOff', 'feat.more.offline')}
      ${point('shield', 'feat.more.account')}
      ${point('key', 'feat.more.token')}
      ${point('terminal', 'feat.more.ai')}
      ${point('server', 'feat.more.server')}
    </div>
  </div>
</section>

<section class="closing" aria-labelledby="h-go">
  <div class="wrap closing-in">
    <div><h2 id="h-go">${t('feat.go.h2')}</h2>
    <p>${t('feat.go.p')}</p></div>
    <div class="cta">
      <a class="btn btn-primary btn-lg" href="${U.download}">${ic('download')}<span>${t('feat.go.download')}</span></a>
      <a class="btn btn-lg" href="${U.app}"><span>${t('nav.openApp')}</span>${ic('arrow')}</a>
    </div>
  </div>
</section>
`,
  };
}

export const FEATURES_CSS = String.raw`
.chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 24px; }
.chips a { display: inline-flex; align-items: center; height: 34px; padding: 0 14px; border: 1px solid var(--line); border-radius: 999px; color: var(--text-2); text-decoration: none; font-size: var(--fs-m); transition: border-color var(--fast) var(--ease), color var(--fast) var(--ease); }
.chips a:hover { border-color: var(--line-strong); color: var(--text); }
`;
