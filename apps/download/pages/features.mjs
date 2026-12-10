// 产品介绍页：{BASE}/site/features/
import { URLS, ic, shot, windowFrame, phoneFrame } from '../lib.mjs';

const tick = (html) => `<li>${ic('check', 16)}<span>${html}</span></li>`;

export function featuresPage() {
  return {
    title: '产品介绍',
    description: '笔记的全部功能：多平台收藏、浏览器扩展同步收藏夹、收件箱整理、知识库与文档、全文搜索、外观主题、API 与 agent 接入。',
    path: URLS.features,
    active: 'features',
    body: `
<div class="wrap">
<header class="page-h">
  <span class="eyebrow">产品介绍</span>
  <h1>一个只属于你的收藏与知识库</h1>
  <p class="lead">笔记解决三件事：把各个平台上的好内容<b>存下来</b>，把它们<b>整理</b>成有结构的知识库，在需要时<b>找回来</b>。</p>
  <nav class="chips" aria-label="本页目录">
    <a href="#capture">收藏</a><a href="#clipper">浏览器扩展</a><a href="#organize">整理</a><a href="#write">写作与阅读</a><a href="#search">搜索</a><a href="#more">更多</a>
  </nav>
</header>
</div>

<section class="sec" id="capture" aria-labelledby="h-capture">
  <div class="wrap">
    <div class="feature">
      <div class="feature-text">
        <span class="eyebrow">${ic('share', 16)}收藏</span>
        <h3 id="h-capture">在哪看到，就在哪存下</h3>
        <p>不用切换 App、不用复制粘贴。每条收藏都会自动补上标题、作者、封面和发布时间，并保留原文链接。</p>
        <ul class="ticks">
          ${tick('<b>手机：</b>任意 App 里点「分享 → 存到笔记」，文字、链接、图片都可以；PDF、Word、压缩包等文件存进「文件」')}
          ${tick('<b>电脑：</b>浏览器扩展一键收藏当前网页、选中的文字、链接或图片')}
          ${tick('<b>随手记：</b>速记页写一句就走，没网时先存在本机，联网后自动上传')}
          ${tick('<b>粘贴链接：</b>网页版收件箱里点「粘贴链接」，或在知识库里「添加链接」')}
          ${tick('同一篇内容重复收藏会提示，不会存出两份；公众号文章的各种链接形式也能认出是同一篇')}
        </ul>
      </div>
      <div class="feature-media">${phoneFrame(shot('m-inbox', '手机收件箱：新收藏按来源分组', { w: 780, h: 1688 }))}</div>
    </div>
  </div>
</section>

<section class="sec sec-alt" id="clipper" aria-labelledby="h-clipper">
  <div class="wrap">
    <div class="sec-h">
      <span class="eyebrow">${ic('puzzle', 16)}浏览器扩展「笔记剪藏」</span>
      <h2 id="h-clipper">把各平台的收藏夹整体搬进来</h2>
      <p>你在小红书、B 站、知乎、抖音上点过的收藏，扩展用你自己浏览器里的登录状态读出来，一次同步进笔记。之后再同步只会带进新增的条目。</p>
    </div>
    <div class="grid4 tight">
      <div class="point"><h3>小红书</h3><p>收藏和专辑。专辑对应成目录，标题、作者、封面、原文链接齐全。</p></div>
      <div class="point"><h3>B 站</h3><p>所有收藏夹，逐个分页读取，收藏夹对应成目录。</p></div>
      <div class="point"><h3>知乎</h3><p>收藏夹里的回答和文章，按收藏夹分目录。</p></div>
      <div class="point"><h3>抖音</h3><p>收藏的视频与收藏夹，按收藏夹分目录。</p></div>
    </div>
    <div class="grid3" style="margin-top:16px">
      <div class="point"><span class="badge-ic">${ic('shield', 20)}</span><h3>你的登录信息不离开浏览器</h3><p>扩展只在你的浏览器里读取平台数据，再用你的个人令牌发到笔记。笔记服务器从不接触任何平台的 Cookie。</p></div>
      <div class="point"><span class="badge-ic">${ic('keyboard', 20)}</span><h3>随手收藏任意网页</h3><p>工具栏按钮或 <kbd>Alt+Shift+S</kbd>；右键菜单收藏链接、选中文字和图片；可以保存正文、截取可见区域。</p></div>
      <div class="point"><span class="badge-ic">${ic('folder', 20)}</span><h3>收到哪里由你定</h3><p>收藏时直接选知识库和目录，填标签和备注；不选就先进收件箱。</p></div>
    </div>
    <p class="cta-note"><a class="link-arrow" href="${URLS.download}#install-extension">安装浏览器扩展${ic('arrow', 16)}</a></p>
  </div>
</section>

<section class="sec" id="organize" aria-labelledby="h-org">
  <div class="wrap">
    <div class="feature flip">
      <div class="feature-text">
        <span class="eyebrow">${ic('inbox', 16)}整理</span>
        <h3 id="h-org">收件箱清零，知识库成形</h3>
        <p>所有新内容先进收件箱。过一遍：有用的归进知识库，暂时用不上的归档，不会和已经整理好的内容混在一起。</p>
        <ul class="ticks">
          ${tick('按来源分组：微信、小红书、B 站、知乎、抖音、网页一目了然')}
          ${tick('<b>批量操作：</b>勾选多条一起归入、加标签或归档')}
          ${tick('<b>知识库与目录：</b>像文件夹一样分层，拖动调整顺序')}
          ${tick('<b>标签：</b>跨知识库聚合同一主题')}
          ${tick('<b>文件：</b>上传或从链接转存任意文件，图片、PDF、音视频可在线预览；手机上可「发送到…」微信等应用')}
        </ul>
      </div>
      <div class="feature-media">${windowFrame(shot('desk-space', '知识库「技术笔记」：目录树与文档列表', { w: 1600, h: 1000 }), '知识库')}</div>
    </div>
  </div>
</section>

<section class="sec sec-alt" id="write" aria-labelledby="h-write">
  <div class="wrap">
    <div class="feature">
      <div class="feature-text">
        <span class="eyebrow">${ic('pen', 16)}写作与阅读</span>
        <h3 id="h-write">把素材写成自己的文档</h3>
        <p>所见即所得的编辑器，支持标题、列表、任务、引用、代码块、表格和图片。阅读区采用纸感排版，长文也读得舒服。</p>
        <ul class="ticks">
          ${tick('文档自动生成本页目录，长文快速跳转')}
          ${tick('正文以通用的 Markdown 格式保存，不被私有格式锁住')}
          ${tick('收藏来的内容保留来源卡片，可以补充或修改原文链接')}
        </ul>
      </div>
      <div class="feature-media">${windowFrame(shot('desk-doc', '文档编辑器：标题、表格、任务列表与右侧本页目录', { w: 1600, h: 1000 }), '文档')}</div>
    </div>
  </div>
</section>

<section class="sec" id="search" aria-labelledby="h-search">
  <div class="wrap">
    <div class="feature flip">
      <div class="feature-text">
        <span class="eyebrow">${ic('search', 16)}搜索</span>
        <h3 id="h-search">记得一个词，就能找回来</h3>
        <p>标题、正文和来源一起检索，中文按词切分，匹配处高亮。电脑上按 <kbd>⌘K</kbd> 或 <kbd>Ctrl+K</kbd> 随时搜索。</p>
      </div>
      <div class="feature-media">${windowFrame(shot('desk-search', '搜索「推理」的结果列表，匹配处高亮', { w: 1600, h: 1000 }), '搜索')}</div>
    </div>
  </div>
</section>

<section class="sec sec-alt" id="more" aria-labelledby="h-more">
  <div class="wrap">
    <div class="sec-h"><span class="eyebrow">更多</span><h2 id="h-more">细节也照顾到了</h2></div>
    <div class="grid3">
      <div class="point"><span class="badge-ic">${ic('palette', 20)}</span><h3>外观可调</h3><p>浅色、深色或跟随系统；内置三套主题，可以调强调色、字体、版心宽度、圆角和密度。</p></div>
      <div class="point"><span class="badge-ic">${ic('wifiOff', 20)}</span><h3>离线速记</h3><p>手机和电脑客户端没网时也能记，内容先存在本机，联网后自动上传，速记页能看到还有几条待同步。</p></div>
      <div class="point"><span class="badge-ic">${ic('shield', 20)}</span><h3>账号与数据隔离</h3><p>邮箱登录，邀请注册，邮箱验证与找回密码。每个人的内容互相隔离，只有自己看得到。</p></div>
      <div class="point"><span class="badge-ic">${ic('key', 20)}</span><h3>API 令牌</h3><p>在设置里创建个人令牌，分读取、写入等权限，可随时吊销。浏览器扩展和命令行都用它。</p></div>
      <div class="point"><span class="badge-ic">${ic('terminal', 20)}</span><h3>接入 AI 助手</h3><p>提供命令行工具和 MCP 接口，让 Claude Code、Codex 等 AI 助手检索你的知识库、引用素材。</p></div>
      <div class="point"><span class="badge-ic">${ic('server', 20)}</span><h3>自己的服务器</h3><p>服务端是一个 Rust 程序加一个 SQLite 数据库，每日自动备份。数据不经过第三方。</p></div>
    </div>
  </div>
</section>

<section class="band" aria-labelledby="h-go">
  <div class="wrap">
    <h2 id="h-go">现在开始</h2>
    <p>下载客户端，或直接在浏览器里打开工作台。</p>
    <div class="cta">
      <a class="btn btn-primary btn-lg" href="${URLS.download}">${ic('download')}<span>下载</span></a>
      <a class="btn btn-lg" href="${URLS.app}"><span>进入工作台</span>${ic('arrow')}</a>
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
