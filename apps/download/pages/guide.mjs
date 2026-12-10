// 使用指南：{BASE}/site/guide/
import { URLS, esc, ic } from '../lib.mjs';

const SECTIONS = [
  ['start', '开始使用'],
  ['capture-phone', '在手机上收藏'],
  ['capture-web', '在电脑上收藏'],
  ['sync', '同步平台收藏夹'],
  ['organize', '整理收件箱'],
  ['write', '知识库与文档'],
  ['search', '搜索'],
  ['memo', '速记'],
  ['files', '文件'],
  ['settings', '外观与账号'],
  ['tokens', 'API 令牌与 AI 助手'],
  ['privacy', '数据与隐私'],
];

export function guidePage(m) {
  const server = esc(m.web_url || 'https://www.niuwancheng.cn/note/');
  const toc = SECTIONS.map(([id, t]) => `<a href="#${id}">${t}</a>`).join('');
  return {
    title: '使用指南',
    description: '笔记使用指南：注册登录、手机分享收藏、浏览器扩展收藏与同步小红书 B 站知乎抖音收藏夹、整理收件箱、知识库、搜索、速记和 API 令牌。',
    path: URLS.guide,
    active: 'guide',
    body: `
<div class="wrap">
<header class="page-h">
  <span class="eyebrow">使用指南</span>
  <h1>从第一次登录到用顺手</h1>
  <p class="lead">按顺序读一遍大约五分钟。还没装客户端？先去<a href="${URLS.download}">下载页</a>。</p>
</header>
<div class="doc">
<nav class="doc-toc" aria-label="本页目录"><p>本页目录</p>${toc}</nav>
<article class="prose">

<h2 id="start">开始使用</h2>
<ol class="steps">
  <li><b>拿到邀请链接。</b>笔记目前凭邀请注册，向管理员要一个邀请链接（或 12 位邀请码）。</li>
  <li><b>注册。</b>打开邀请链接，填写邮箱和密码（6–128 个字符）。</li>
  <li><b>验证邮箱。</b>到邮箱里点验证链接。没收到时看看垃圾邮件；登录页也会提示，可以重新发送验证邮件。</li>
  <li><b>登录。</b>网页版、Android、Windows 都用同一个邮箱和密码，内容自动同步。忘记密码时在登录页点「忘记密码」。</li>
</ol>
<p class="note">${ic('globe', 16)}<span>工作台地址：<a href="${URLS.app}"><code>${server}</code></a>。在官网任意页面右上角点「进入工作台」也能到。</span></p>

<h2 id="capture-phone">在手机上收藏</h2>
<p>安装 Android 客户端后，笔记会出现在系统分享菜单里，名字是「存到笔记」。</p>
<ol class="steps">
  <li>在小红书、B 站、微信、浏览器等任意 App 里点<b>分享</b>，选<b>存到笔记</b>。没看到的话，在分享菜单里点「更多」找一下，可以把它固定到前面。</li>
  <li>笔记会打开「保存分享」页，显示识别出的链接、文字或图片，逐条确认后保存。</li>
  <li>保存后的内容在<b>收件箱</b>里，标题、作者、封面会在几秒内自动补全。</li>
</ol>
<p>支持分享文字、链接、单张或多张图片。小红书、抖音那种「复制这段话打开 App」的分享文字也能认出里面的链接。</p>
<p>Android 0.5.0 起也能收文件：在微信等 App 里打开 PDF、Word、压缩包，点<b>分享</b>或<b>用其他应用打开</b>，选<b>存到笔记</b>，选好文件夹后存进<a href="#files">文件</a>。单个文件最大 1 GB。</p>

<h2 id="capture-web">在电脑上收藏</h2>
<p>电脑上推荐装浏览器扩展「笔记剪藏」（安装步骤见<a href="${URLS.download}#install-extension">下载页</a>）。装好后：</p>
<ul class="list">
  <li><b>收藏当前网页：</b>点工具栏的扩展图标，或按 <kbd>Alt+Shift+S</kbd>。弹窗里可以改标题、选知识库和目录、填标签和备注。</li>
  <li><b>保存正文：</b>文章页默认勾选，会把正文转成 Markdown 存下来，原网页删了也还在。</li>
  <li><b>右键菜单：</b>在页面、链接、选中的文字或图片上右键，选「收藏……到笔记」。</li>
  <li><b>截图：</b>弹窗里的「截取可见区域」把当前屏幕存成图片附件。</li>
</ul>
<p>不想装扩展时，在网页版收件箱点<b>粘贴链接</b>，或在知识库、目录里点<b>添加链接</b>。</p>

<h2 id="sync">同步平台收藏夹</h2>
<p>浏览器扩展可以把你在小红书、B 站、知乎、抖音上的收藏整体同步进笔记。每个平台一个知识库（例如「小红书收藏」），专辑或收藏夹对应成目录。</p>
<ol class="steps">
  <li>在扩展设置页的<b>站点同步</b>里启用要同步的网站，浏览器会请求访问该网站的权限，点允许。</li>
  <li>在同一个浏览器里登录这个网站，打开你的<b>收藏</b>页面。</li>
  <li>点页面右下角的<b>同步到笔记</b>（或在扩展弹窗里点「立即同步」）。同步时页面会自动滚动翻页，请保持标签页打开，直到显示完成。</li>
  <li>第一次会同步全部收藏，以后只带进新增的。也可以打开「打开网站时自动同步」，每 6 小时最多一次。</li>
</ol>
<p class="note">${ic('shield', 16)}<span>平台的登录信息只在你的浏览器里使用，笔记服务器不接触任何平台的 Cookie。平台偶尔会要求验证或限制访问频率，遇到时稍后再试即可。</span></p>
<p>某条收藏缺原文链接，或者链接不对，打开它，在来源卡片上点<b>补充原链接</b>或<b>编辑原链接</b>。你手动改过的链接，之后同步不会覆盖。</p>

<h2 id="organize">整理收件箱</h2>
<p>所有新内容都先进<b>收件箱</b>，按来源分组。建议每隔几天清一次：</p>
<ul class="list">
  <li><b>归入知识库：</b>打开一条，点「移动」选知识库和目录。</li>
  <li><b>批量处理：</b>点列表上方的多选按钮，勾选多条后一起归入、加标签或归档。</li>
  <li><b>归档：</b>看过、暂时用不上的放进归档，不会出现在收件箱，搜索仍然找得到。</li>
</ul>

<h2 id="write">知识库与文档</h2>
<p>知识库是一组相关内容的集合，里面可以建目录和文档，像文件夹一样分层；拖动可以调整顺序和层级。</p>
<ul class="list">
  <li>编辑器支持标题、加粗、列表、任务、引用、代码块、表格和图片，粘贴或拖入图片会自动上传。</li>
  <li>文档右侧自动生成本页目录，点击跳转。</li>
  <li>标签跨知识库聚合同一主题，左侧栏可以按标签浏览。</li>
</ul>

<h2 id="search">搜索</h2>
<p>点左侧<b>搜索</b>，或在电脑上按 <kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd>。标题、正文和来源一起检索，中文按词切分，结果里高亮匹配的词。</p>

<h2 id="memo">速记</h2>
<p>有想法时打开<b>速记</b>，写一句就保存，之后在收件箱里整理。</p>
<ul class="list">
  <li><b>Windows：</b>任何时候按 <kbd>Ctrl+Alt+N</kbd> 直接打开速记。关闭窗口时笔记留在系统托盘，从托盘图标可以重新打开或退出。</li>
  <li><b>Android：</b>打开笔记默认就在速记页。</li>
  <li><b>离线：</b>客户端没网时速记先存在本机，速记页显示「待同步」条数，联网后自动上传。卸载客户端前请确认没有待同步的条目。</li>
</ul>

<h2 id="files">文件</h2>
<p>侧栏（手机上在「知识库」页）点<b>文件</b>，按文件夹存放任意类型的文件。</p>
<ul class="list">
  <li><b>上传：</b>点「上传」选择本机文件，电脑上也可以直接拖进页面；能看到真实的上传进度。</li>
  <li><b>从链接转存：</b>粘贴一个下载链接，服务器在后台把文件存过来，不占用你的流量。</li>
  <li><b>预览与下载：</b>图片、PDF、音视频和文本可以直接打开看；「复制下载链接」得到 7 天内有效的链接，拿到链接的人都能下载。</li>
  <li><b>发给别人（Android 0.5.0 起）：</b>文件菜单里点「发送到…」，下载到手机后选择微信、QQ、邮件等应用，直接把文件发出去。</li>
</ul>

<h2 id="settings">外观与账号</h2>
<ul class="list">
  <li><b>外观：</b>设置 → 外观，选浅色、深色或跟随系统，切换主题，调整强调色、字体、版心宽度、圆角和密度。</li>
  <li><b>账号：</b>设置 → 账号，修改昵称和密码。修改密码后，其他设备上的登录会退出，本机保持登录。</li>
  <li><b>客户端：</b>设置 → 客户端，查看各端下载和当前版本。</li>
</ul>

<h2 id="tokens">API 令牌与 AI 助手</h2>
<p>浏览器扩展、命令行工具 <code>note</code> 和 MCP 接口都用个人 API 令牌访问你的笔记。</p>
<ol class="steps">
  <li>设置 → API 令牌 → 新建，起个能认出用途的名字（例如「公司电脑的扩展」）。</li>
  <li>按需要勾选权限：<b>读取</b>（搜索、查看）、<b>写入</b>（新建、修改）。浏览器扩展需要读取和写入。</li>
  <li>令牌只显示一次，复制后妥善保存。不再使用或怀疑泄露时，在同一页面吊销。</li>
</ol>

<h2 id="privacy">数据与隐私</h2>
<ul class="list">
  <li>内容存在笔记自己的服务器上，每天自动备份，不经过第三方服务。</li>
  <li>每个账号的内容互相隔离，管理员也只管理账号，不在界面里查看他人内容。</li>
  <li>浏览器扩展只在你启用的网站上运行；平台登录信息不离开你的浏览器。</li>
  <li>官网和下载页不使用统计、广告和第三方资源。</li>
</ul>

<p class="note">${ic('alert', 16)}<span>安装遇到问题，先看<a href="${URLS.download}#faq">下载页的常见问题</a>。</span></p>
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
.doc { display: grid; grid-template-columns: 220px minmax(0, 1fr); gap: 56px; padding-bottom: var(--sec); }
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
