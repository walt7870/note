// 下载引导页：{BASE}/download/（客户端「检查更新」、设置页和二维码都指向这里，地址不能改）
import { URLS, esc, ic, size, day, safeFile, copyBtn } from '../lib.mjs';
import { platformScript } from './home.mjs';

function extBrowsers(e) {
  const min = /^\d+$/.test(String(e.min_chrome || '')) ? ` ${e.min_chrome} 及以上` : '';
  return `Chrome 或 Edge${min}`;
}

/**
 * 四张平台卡片（首页和下载页共用）。compact：首页用，按钮跳到下载页对应步骤以外，不显示文件细节。
 * 链接都写绝对路径：首页在 /site/，安装包在 /download/。
 */
export function platformCards(m, { compact = false } = {}) {
  const dl = URLS.download;
  const cards = [];
  const btn = (pkg, label) =>
    `<a class="btn btn-primary btn-block" href="${dl}${esc(safeFile(pkg.file))}" download="${esc(pkg.display_name || pkg.file)}">${ic('download')}<span>${label}</span><span class="meta">${esc(size(pkg.bytes))}</span></a>`;
  const sub = (anchor) => `<p class="plat-sub"><a href="${dl}#${anchor}">安装步骤</a></p>`;
  if (m.apk && safeFile(m.apk.file)) {
    cards.push(`<article class="plat" data-platform="android"${compact ? '' : ' id="android"'}>
  <div class="plat-h"><span class="badge-ic">${ic('smartphone', 20)}</span><h3>Android</h3><span class="plat-tag">推荐</span></div>
  <p class="plat-desc">手机和平板通用。从任意 App 分享到笔记，随手速记，离线也能记。</p>
  <p class="plat-meta">Android ${esc(m.apk.min_android || '8.0')} 及以上 · 版本 ${esc(m.version)}</p>
  ${btn(m.apk, '下载安装包')}${sub('install-android')}
</article>`);
  }
  if (m.windows && safeFile(m.windows.file)) {
    const w = m.windows;
    cards.push(`<article class="plat" data-platform="windows"${compact ? '' : ' id="windows"'}>
  <div class="plat-h"><span class="badge-ic">${ic('monitor', 20)}</span><h3>Windows</h3><span class="plat-tag">推荐</span></div>
  <p class="plat-desc">独立窗口与系统托盘，<kbd>Ctrl+Alt+N</kbd> 随时打开速记。</p>
  <p class="plat-meta">${esc(w.min_os || 'Windows 10/11 64 位')}</p>
  ${btn(w, '下载安装程序')}${sub('install-windows')}
</article>`);
  }
  if (m.extension && safeFile(m.extension.file)) {
    const e = m.extension;
    cards.push(`<article class="plat" data-platform="extension"${compact ? '' : ' id="extension"'}>
  <div class="plat-h"><span class="badge-ic">${ic('puzzle', 20)}</span><h3>浏览器扩展</h3><span class="plat-tag">推荐</span></div>
  <p class="plat-desc">「笔记剪藏」：收藏网页、选中文字和图片，同步小红书、B 站、知乎、抖音收藏。</p>
  <p class="plat-meta">电脑版 ${esc(extBrowsers(e))}</p>
  ${btn(e, '下载扩展')}${sub('install-extension')}
</article>`);
  }
  cards.push(`<article class="plat" data-platform="web"${compact ? '' : ' id="web"'}>
  <div class="plat-h"><span class="badge-ic">${ic('globe', 20)}</span><h3>网页版</h3><span class="plat-tag">推荐</span></div>
  <p class="plat-desc">不用安装，打开就用。iPhone、iPad 和 Mac 请用网页版，可以添加到主屏幕。</p>
  <p class="plat-meta">新版 Chrome、Edge、Safari</p>
  <a class="btn btn-block" href="${URLS.app}">${ic('ext')}<span>打开网页版</span></a>${sub('install-web')}
</article>`);
  return cards.join('\n');
}

function panel(id, title, icon, body, active) {
  return `<section class="tab-panel" id="install-${id}" role="tabpanel" aria-labelledby="tab-${id}"${active ? '' : ''}>
  <h3 class="tab-title">${ic(icon, 18)}${title}</h3>
  ${body}
</section>`;
}

export function downloadPage(m, qr) {
  const v = esc(m.version);
  const tokenStep = `在笔记网页版打开<b>设置 → API 令牌</b>，新建一个令牌，勾选<b>读取</b>和<b>写入</b>，复制下来（只显示一次）。`;
  const androidBody = `<div class="install">
  <ol class="steps">
    <li>在手机浏览器里打开本页，点 <b>Android</b> 卡片上的「下载安装包」。在微信、QQ 里打开时下载不了，请先点右上角「…」选「在浏览器中打开」。</li>
    <li>下载完成后，在通知栏或「文件」里点开安装包。如果提示<b>禁止安装未知应用</b>，按提示允许浏览器安装，再返回继续。</li>
    <li>打开笔记，用邮箱和密码登录（还没有账号？向管理员要一个邀请链接）。</li>
    <li>以后在任意 App 里点<b>分享</b>，选<b>存到笔记</b>，内容就进了收件箱。</li>
  </ol>
  ${qr ? `<aside class="qr"><div class="qr-img">${qr}</div><p><b>用手机扫码</b><br>打开本页下载</p></aside>` : ''}
</div>
<p class="note">${ic('alert', 16)}<span>鸿蒙 NEXT 不能安装 APK，请用网页版。手机上已有测试版、提示「签名不一致」时，见下方<a href="#faq-sign">常见问题</a>。</span></p>`;
  const winBody = `<ol class="steps">
  <li>点 <b>Windows</b> 卡片上的「下载安装程序」，运行下载的 <code>.exe</code>。</li>
  ${m.windows?.signed === false ? '<li>安装程序没有做代码签名，会出现<b>Windows 已保护你的电脑</b>：点「更多信息」，再点「仍要运行」。</li>' : ''}
  <li>按提示完成安装，打开笔记，用邮箱和密码登录。</li>
  <li>关闭窗口时笔记会留在系统托盘；任何时候按 <kbd>Ctrl+Alt+N</kbd> 打开速记。</li>
</ol>`;
  const extBody = `<ol class="steps">
  <li>下载扩展压缩包并<b>解压</b>，把得到的 <code>note-clipper</code> 文件夹放在长期保留的位置（浏览器每次启动都从这里加载，别放在会被清理的「下载」里）。</li>
  <li>Chrome 地址栏打开 <code>chrome://extensions</code>，Edge 打开 <code>edge://extensions</code>，打开右上角的<b>开发者模式</b>，并一直保持打开。</li>
  <li>点<b>加载已解压的扩展程序</b>，选择 <code>note-clipper</code> 文件夹（直接包含 <code>manifest.json</code> 的那一层）。</li>
  <li>${tokenStep}</li>
  <li>扩展会自动打开设置页：服务地址填 <code>${esc(m.web_url || 'https://www.niuwancheng.cn/note/')}</code>，粘贴令牌，点<b>保存</b>再点<b>测试连接</b>，显示你的邮箱即成功。</li>
  <li>在网页上点工具栏的扩展按钮或按 <kbd>Alt+Shift+S</kbd> 收藏；同步平台收藏见<a href="${URLS.guide}#sync">使用指南</a>。</li>
</ol>
<p class="note">${ic('refresh', 16)}<span><b>升级：</b>下载新版解压，覆盖原来的 <code>note-clipper</code> 文件夹，到扩展页点这个扩展的「重新加载」。设置都会保留。不要先点「移除」，那样会清掉设置。</span></p>`;
  const webBody = `<ol class="steps">
  <li>用浏览器打开 <a href="${URLS.app}"><code>www.niuwancheng.cn/note</code></a>，用邮箱和密码登录。</li>
  <li>iPhone、iPad：在 Safari 里点<b>分享 → 添加到主屏幕</b>，以后像 App 一样从桌面打开。</li>
  <li>Mac：可以用 Chrome 或 Edge 装上浏览器扩展，收藏网页更方便。</li>
</ol>`;

  const tabs = [];
  const panels = [];
  const add = (id, label, icon, title, body) => {
    tabs.push(`<button type="button" role="tab" id="tab-${id}" aria-controls="install-${id}" data-tab="${id}">${ic(icon, 16)}<span>${label}</span></button>`);
    panels.push(panel(id, title, icon, body));
  };
  if (m.apk) add('android', 'Android', 'smartphone', '在 Android 手机或平板上安装', androidBody);
  if (m.windows) add('windows', 'Windows', 'monitor', '在 Windows 电脑上安装', winBody);
  if (m.extension) add('extension', '浏览器扩展', 'puzzle', '在 Chrome 或 Edge 里安装「笔记剪藏」', extBody);
  add('web', '网页版', 'globe', '使用网页版', webBody);

  // 校验表：当前版本全部文件
  const files = [
    m.apk && ['Android 安装包', m.apk],
    m.windows && ['Windows 安装程序', m.windows],
    m.extension && ['浏览器扩展', m.extension],
  ].filter(Boolean);
  const sums = files
    .map(([label, f]) => `<tr><th scope="row">${label}<span>${esc(f.file)} · ${esc(size(f.bytes))}</span></th><td><div class="hash"><code>${esc(f.sha256)}</code>${copyBtn(f.sha256, label + '的 SHA-256')}</div></td></tr>`)
    .join('');
  const cert = m.apk?.cert_sha256
    ? `<tr><th scope="row">Android 签名证书<span>所有正式版相同</span></th><td><div class="hash"><code>${esc(m.apk.cert_sha256)}</code>${copyBtn(m.apk.cert_sha256, '签名证书指纹')}</div></td></tr>`
    : '';
  const pastCount = Array.isArray(m.history) ? m.history.length : m.previous ? 1 : 0;

  return {
    title: '下载',
    description: '下载笔记：Android 手机和平板、Windows 电脑、Chrome 和 Edge 浏览器扩展「笔记剪藏」，或在浏览器中直接使用网页版。',
    path: URLS.download,
    active: 'download',
    body: `
<div class="wrap">
<p class="inapp" id="inapp" role="status" hidden>${ic('alert', 18)}<span>当前在微信、QQ、飞书等应用内打开，<b>无法下载安装包</b>。请点右上角「…」，选择「在浏览器中打开」后再下载。</span></p>
<header class="page-h">
  <span class="eyebrow">下载</span>
  <h1>下载笔记</h1>
  <p class="lead">最新版本 <b class="num">${v}</b>${m.released_at ? `，${esc(day(m.released_at))} 发布` : ''}。同一个账号在各端通用。<a href="${URLS.changelog}">看看更新了什么</a></p>
  <p class="invite">${ic('key', 15)}<span>目前邀请注册：向管理员要一个邀请链接，<a href="${URLS.guide}#start">怎么注册</a></span></p>
</header>
<div class="grid4">${platformCards(m)}</div>
</div>

<section class="sec" id="install" aria-labelledby="h-install">
  <div class="wrap">
    <div class="sec-h"><span class="eyebrow">安装步骤</span><h2 id="h-install">三分钟装好</h2></div>
    <div class="tabs" role="tablist" aria-label="选择平台">${tabs.join('')}</div>
    <div class="tab-panels">${panels.join('')}</div>
  </div>
</section>



<section class="sec" id="faq" aria-labelledby="h-faq">
  <div class="wrap">
    <div class="sec-h"><span class="eyebrow">常见问题</span><h2 id="h-faq">安装遇到问题</h2></div>
    <div class="faq">
${FAQ()}
    </div>
  </div>
</section>
<section class="sec" id="verify" aria-labelledby="h-verify">
  <div class="wrap">
    <details class="verify">
      <summary><span class="eyebrow">${ic('shield', 16)}文件校验</span><h2 id="h-verify">核对 SHA-256，确认文件没被改过</h2></summary>
      <p class="verify-how">把文件的 SHA-256 与下表对比，完全一致即可。Windows 在 PowerShell 运行 <code>Get-FileHash 文件名</code>，macOS / Linux 运行 <code>shasum -a 256 文件名</code>。</p>
      <div class="table-wrap"><table class="sums"><tbody>${sums}${cert}</tbody></table></div>
    </details>
    <p class="cta-note"><a class="link-arrow" href="${URLS.changelog}">${ic('history', 16)}历史版本${pastCount ? `（${pastCount} 个）` : ''}：每一版的安装包和扩展都可以下载${ic('arrow', 16)}</a></p>
  </div>
</section>`,
    script: platformScript + TAB_SCRIPT,
  };
}

const FAQ = () => `
<details><summary>怎么注册账号</summary><div class="a"><p>笔记目前凭邀请注册：向管理员要一个邀请链接，打开后填写邮箱和密码（至少 6 个字符），再到邮箱里点验证链接。忘记密码可以在登录页点「忘记密码」通过邮件重置。</p></div></details>
<details><summary>在微信、QQ 里点下载没反应</summary><div class="a"><p>微信、QQ、飞书、钉钉、微博的内置浏览器不能下载安装包。点右上角「…」，选择「在浏览器中打开」，再在浏览器里下载。</p></div></details>
<details><summary>Android 提示「未知来源」「禁止安装」或「有风险」</summary><div class="a"><p>笔记没有上架应用商店，从网页下载的安装包都会触发这个提示。确认安装包是从本页下载的，按提示允许浏览器「安装未知应用」，再点安装。</p><p>华为、小米、OPPO、vivo 等手机还可能提示「纯净模式」或「安全检测」，选择「继续安装」或「仍然安装」即可。</p></div></details>
<details id="faq-sign"><summary>Android 提示「签名不一致」或「应用未安装」</summary><div class="a"><p>手机上已有的笔记来自另一份签名（例如测试版），系统不允许直接覆盖，只能先卸载再安装。</p><p><strong>卸载会清掉手机里还没上传的速记。</strong>卸载前先联网打开笔记，确认「速记」页没有「待同步」的条目。已保存到服务器的内容不受影响，重新登录即可看到。</p><p>本页发布的正式版都用同一份签名，之后可以直接覆盖安装。签名证书指纹见上方「文件校验」。</p></div></details>
<details><summary>Windows 提示「Windows 已保护你的电脑」</summary><div class="a"><p>没有代码签名的安装程序会被 SmartScreen 拦一下。确认文件是从本页下载的、SHA-256 一致，点窗口里的「更多信息」，再点「仍要运行」。</p></div></details>
<details><summary>Windows 提示缺少 WebView2</summary><div class="a"><p>Windows 10 和 11 一般已自带 Microsoft Edge WebView2 运行时。如果提示缺少，安装程序会尝试联网安装；没有网络时，可在微软官网搜索「WebView2 运行时」下载安装后重试。</p></div></details>
<details><summary>浏览器扩展提示「无法加载」或「清单文件缺失」</summary><div class="a"><p>多数是选错了文件夹：要先把压缩包<strong>解压</strong>，再选解压出的 <code>note-clipper</code> 文件夹，也就是直接包含 <code>manifest.json</code> 的那一层；不能选压缩包本身，也不能选它外面那层文件夹。</p><p>提示版本过低时，把 Chrome 或 Edge 更新到最新。已经装好的扩展突然报错，通常是文件夹被移动或删除了：放回原处后点「重新加载」。</p></div></details>
<details><summary>浏览器提示「停用开发者模式扩展」</summary><div class="a"><p>手动加载的扩展需要开发者模式。Chrome 偶尔会弹出这个提示，选择保留即可；关掉开发者模式会让扩展在下次启动时停用。</p></div></details>
<details><summary>新版本有问题，怎么装回旧版</summary><div class="a"><p>每一版的安装包和扩展都在<a href="${URLS.changelog}">更新日志</a>里。Android 不允许直接装低版本，要先卸载新版（卸载前确认速记都已同步）；浏览器扩展用旧版解压覆盖原文件夹后点「重新加载」；Windows 直接运行旧版安装程序。</p></div></details>
<details><summary>iPhone、iPad 和 Mac 怎么用</summary><div class="a"><p>暂时没有安装包，请在浏览器中打开网页版使用。在 Safari 里可以「添加到主屏幕」。Mac 上可以装 Chrome 或 Edge 的浏览器扩展。</p></div></details>
`;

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
.install { display: grid; grid-template-columns: 1fr auto; gap: 40px; align-items: start; }
.qr { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 16px; border: 1px solid var(--line); border-radius: var(--r-xl); background: var(--surface); text-align: center; color: var(--text-3); font-size: var(--fs-s); line-height: 1.5; }
.qr b { color: var(--text); }
.qr-img { line-height: 0; }
.qr svg { width: 132px; height: 132px; border-radius: var(--r-m); }
@media (max-width: 799px) { .install { grid-template-columns: 1fr; } .qr { display: none; } }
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
