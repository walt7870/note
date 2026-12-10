// 官网首页：{BASE}/site/
import { URLS, esc, ic, shot, windowFrame, phoneFrame } from '../lib.mjs';
import { platformCards } from './download.mjs';

export function homePage(m) {
  const ext = m.extension ? `<a class="pill" href="${URLS.changelog}"><span>${esc(m.version)} 新增浏览器扩展「笔记剪藏」</span><b>更新日志</b></a>` : '';
  return {
    title: '笔记',
    description: '笔记：把小红书、B 站、知乎、抖音、公众号和任意网页上的收藏，一键存进自己的知识库。支持 Android、Windows、Chrome 扩展和网页版。',
    path: URLS.home,
    active: 'home',
    body: `
<section class="hero">
  <div class="wrap">
    <div class="hero-in">
      ${ext}
      <h1>收藏来自各个平台，<br><em>整理只在一个地方</em></h1>
      <p class="lead">小红书、B 站、知乎、抖音、公众号和任意网页上看到的好内容，一键存进笔记；在收件箱里过一遍，归进知识库，需要时一搜就有。</p>
      <div class="cta">
        <a class="btn btn-primary btn-lg" href="${URLS.download}">${ic('download')}<span>免费下载</span></a>
        <a class="btn btn-lg" href="${URLS.app}"><span>进入工作台</span>${ic('arrow')}</a>
      </div>
      <p class="cta-note">Android、Windows、Chrome / Edge 扩展，以及不用安装的网页版</p>
      <p class="invite">${ic('key', 15)}<span>目前邀请注册：向管理员要一个邀请链接，<a href="${URLS.guide}#start">怎么注册</a></span></p>
    </div>
    <div class="hero-stage">
      ${windowFrame(shot('desk-doc', '笔记的电脑端：左侧是收件箱、速记、知识库和标签，右侧是正在阅读的文档「长上下文推理的显存账」', { w: 1600, h: 1000, eager: true }), 'www.niuwancheng.cn/note')}
      ${phoneFrame(shot('m-inbox', '笔记的手机端收件箱，按来源分组显示收藏', { w: 780, h: 1688 }))}
    </div>
  </div>
</section>

<section class="sources" aria-labelledby="h-src">
  <div class="wrap">
    <p id="h-src">支持从这些地方收藏</p>
    <ul class="src-list">
      <li>小红书</li><li>B 站</li><li>知乎</li><li>抖音</li><li>微信公众号</li><li>微博</li>
      <li>YouTube</li><li>GitHub</li><li>掘金</li><li>少数派</li><li>个人博客</li><li>任意网页</li>
    </ul>
  </div>
</section>

<section class="sec" aria-labelledby="h-why">
  <div class="wrap">
    <div class="sec-h center">
      <span class="eyebrow">为什么用笔记</span>
      <h2 id="h-why">存得进来，找得回去</h2>
      <p>收藏散落在七八个 App 里，过几天就想不起在哪。笔记把它们收到一处，留下原文链接，并且始终属于你自己。</p>
    </div>
    <div class="grid3">
      <div class="point"><span class="badge-ic">${ic('share', 20)}</span><h3>一步存下</h3><p>手机上从任意 App 点「分享 → 存到笔记」；电脑上点扩展按钮或按 <kbd>Alt+Shift+S</kbd>。标题、作者、封面自动补全。</p></div>
      <div class="point"><span class="badge-ic">${ic('refresh', 20)}</span><h3>收藏夹整体同步</h3><p>小红书、B 站、知乎、抖音上已有的收藏，用浏览器扩展一键同步进来，专辑和收藏夹对应成目录，以后只同步新增的。</p></div>
      <div class="point"><span class="badge-ic">${ic('search', 20)}</span><h3>整理与全文搜索</h3><p>新内容先进收件箱，批量归入知识库和目录、打标签。标题、正文、来源都能搜，中文分词检索。</p></div>
    </div>
  </div>
</section>

<section class="sec sec-alt" aria-labelledby="h-tour">
  <div class="wrap">
    <div class="sec-h">
      <span class="eyebrow">产品一览</span>
      <h2 id="h-tour">从收藏到成文，一个工作台</h2>
    </div>
    <div class="feature">
      <div class="feature-text">
        <span class="eyebrow">${ic('inbox', 16)}收件箱</span>
        <h3>先收进来，再慢慢整理</h3>
        <p>所有新收藏按来源分组排在收件箱里。看一眼就能决定：归入哪个知识库、打什么标签，或者直接归档。</p>
        <ul class="ticks">
          <li>${ic('check', 16)}<span>勾选多条，<b>批量归入、加标签或归档</b></span></li>
          <li>${ic('check', 16)}<span>原文链接、作者、发布时间都留着，随时回到出处</span></li>
        </ul>
        <a class="link-arrow more" href="${URLS.features}">看全部功能${ic('arrow', 16)}</a>
      </div>
      <div class="feature-media">${windowFrame(shot('desk-inbox', '收件箱：新收藏按微信、小红书、B 站、知乎、抖音分组', { w: 1600, h: 1000 }), '收件箱')}</div>
    </div>
    <div class="feature flip">
      <div class="feature-text">
        <span class="eyebrow">${ic('pen', 16)}随时随地</span>
        <h3>手机上随手记，电脑上接着写</h3>
        <p>想法来了就打开速记写一句，没网也能记，联网后自动上传。到了电脑上，在知识库里把素材整理成完整的文档。</p>
        <ul class="ticks">
          <li>${ic('check', 16)}<span>安卓分享菜单里直接「存到笔记」，文字、链接、图片、文件都行</span></li>
          <li>${ic('check', 16)}<span>Windows 上任何时候按 <kbd>Ctrl+Alt+N</kbd> 打开速记</span></li>
        </ul>
      </div>
      <div class="feature-media">${phoneFrame(shot('m-memo', '手机上的速记页', { w: 780, h: 1688 }))}</div>
    </div>
  </div>
</section>

<section class="sec" id="download" aria-labelledby="h-dl">
  <div class="wrap">
    <div class="sec-h center">
      <span class="eyebrow">下载</span>
      <h2 id="h-dl">在你常用的设备上开始</h2>
      <p>同一个账号，各端看到的是同一份内容。</p>
    </div>
    <div class="grid4">${platformCards(m, { compact: true })}</div>
    <p class="cta-note" style="text-align:center;margin-top:24px"><a class="link-arrow" href="${URLS.download}">查看安装步骤、校验值和历史版本${ic('arrow', 16)}</a></p>
  </div>
</section>

<section class="band" aria-labelledby="h-go">
  <div class="wrap">
    <h2 id="h-go">已经有账号了？</h2>
    <p>在浏览器里直接打开工作台，用邮箱和密码登录。</p>
    <div class="cta">
      <a class="btn btn-primary btn-lg" href="${URLS.app}"><span>进入工作台</span>${ic('arrow')}</a>
      <a class="btn btn-lg" href="${URLS.guide}">${ic('book')}<span>使用指南</span></a>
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
