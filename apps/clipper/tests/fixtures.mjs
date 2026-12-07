// 端到端测试用的样例数据：贴近真实结构的接口 JSON 与页面 HTML（字段名依据 README「数据来源」里列出的开源项目）。
// 全部是虚构内容，不含任何真实账号数据。

export const XHS_SELF = '5f0000000000000000000001';
export const xhsId = (n) => n.toString(16).padStart(24, '0');

// 收藏：25 条，分 3 页（10、10、5）。第 1、2 条的标题与旧导入清单相同，用来验证对上旧数据
export const XHS_NOTES = Array.from({ length: 25 }, (_, i) => {
  const n = i + 1;
  const title = n === 1 ? '手推 KV Cache｜大模型的省钱神器' : n === 2 ? '云南七日游' : `收藏笔记 ${n}`;
  return {
    note_id: xhsId(0xa000 + n),
    xsec_token: `XT${n}=`,
    type: n % 5 === 0 ? 'video' : 'normal',
    display_title: title,
    cover: { url_default: `http://sns-webpic-qc.xhscdn.com/202612/cover${n}.jpg`, info_list: [] },
    user: { user_id: xhsId(0xb000 + n), nickname: `作者${n}`, avatar: 'https://sns-avatar-qc.xhscdn.com/a.jpg' },
    interact_info: { liked_count: String(n * 10) },
  };
});

export const XHS_BOARDS = [
  { id: 'b0000000000000000000000a', name: '大模型', total: 3, desc: '', privacy: 0, images: [] },
  { id: 'b0000000000000000000000b', name: '旅游', total: 2, desc: '', privacy: 0, images: [] },
];
export const XHS_BOARD_NOTES = {
  b0000000000000000000000a: [XHS_NOTES[0], XHS_NOTES[2], XHS_NOTES[3]],
  b0000000000000000000000b: [XHS_NOTES[1], XHS_NOTES[3]],
};

export const XHS_LEGACY_MD = `# 小红书收藏分类清单

## 大模型

- 手推 KV Cache｜大模型的省钱神器 <!--16-->

## 旅游

- 云南七日游 <!--200-->
- 网页版看不到的一条 <!--201-->
`;

export function xhsPage(kind) {
  // 与真实页面相同的骨架：侧栏「我」的链接、收藏卡片 section.note-item、分页接口在 edith 子域名上
  return `<!doctype html><html><head><meta charset="utf-8"><title>小红书 - 你的生活指南</title>
<style>body{margin:0;font-family:sans-serif}.side-bar{position:fixed;left:0;top:0;width:120px}.feeds{margin-left:140px}
section.note-item{height:320px;border:1px solid #eee;margin:8px;display:inline-block;width:220px;vertical-align:top}
.reds-tab-item{display:inline-block;padding:6px 12px;cursor:pointer}</style>
<script>window.__INITIAL_STATE__={user:{userInfo:{_value:{user_id:${JSON.stringify(XHS_SELF)},nickname:'我自己'}}}};</script></head>
<body><div class="side-bar"><ul><li class="user"><a href="/user/profile/${XHS_SELF}">我</a></li></ul></div>
<div class="feeds"><div class="tabs"><span class="reds-tab-item">笔记</span><span class="reds-tab-item">收藏</span><span class="reds-tab-item">专辑</span></div>
<div id="list"></div><div id="boards"></div></div>
<script>
const KIND=${JSON.stringify(kind)};
const API='https://edith.xiaohongshu.com';
let cursor='', more=true, loading=false;
function card(n){const s=document.createElement('section');s.className='note-item';
 s.innerHTML='<a href="/explore/'+n.note_id+'" style="display:none"></a><a class="cover mask" href="/user/profile/'+n.user.user_id+'/'+n.note_id+'?xsec_token='+encodeURIComponent(n.xsec_token)+'&xsec_source=pc_collect"><img src="'+n.cover.url_default.replace('http:','https:')+'"></a><div class="footer"><a class="title"><span></span></a><a class="author"><span class="name"></span></a></div>';
 s.querySelector('.title span').textContent=n.display_title; s.querySelector('.name').textContent=n.user.nickname; return s;}
async function load(){ if(loading||!more) return; loading=true;
 const url = KIND.startsWith('board:') ? API+'/api/sns/web/v1/board/note?board_id='+KIND.slice(6)+'&num=30&cursor='+cursor
   : API+'/api/sns/web/v2/note/collect/page?num=10&cursor='+cursor+'&user_id=${XHS_SELF}&image_formats=jpg,webp,avif';
 const r = await fetch(url,{credentials:'include'}); const j = await r.json();
 for(const n of j.data.notes) document.getElementById('list').appendChild(card(n));
 cursor=j.data.cursor; more=j.data.has_more; loading=false; }
async function boards(){ const x=new XMLHttpRequest(); x.open('GET',API+'/api/sns/web/v1/board/user?user_id=${XHS_SELF}&num=15&page=1');
 x.withCredentials=true; x.onload=()=>{ for(const b of JSON.parse(x.responseText).data.boards){const a=document.createElement('a');a.href='/board/'+b.id;a.innerHTML='<div class="title"></div>';a.querySelector('.title').textContent=b.name;document.getElementById('boards').appendChild(a);} }; x.send(); }
if(KIND==='fav-note'||KIND.startsWith('board:')){ load(); addEventListener('scroll',()=>{ if(innerHeight+scrollY>=document.body.scrollHeight-400) load(); }); }
if(KIND==='fav-board') boards();
</script></body></html>`;
}

export function xhsApi(url) {
  const u = new URL(url);
  if (u.pathname.endsWith('/note/collect/page')) {
    const start = u.searchParams.get('cursor') ? Number(u.searchParams.get('cursor')) : 0;
    const notes = XHS_NOTES.slice(start, start + 10);
    const next = start + notes.length;
    return { code: 0, success: true, msg: '成功', data: { notes, cursor: String(next), has_more: next < XHS_NOTES.length } };
  }
  if (u.pathname.endsWith('/board/user')) return { code: 0, success: true, data: { boards: XHS_BOARDS, board_count: XHS_BOARDS.length } };
  if (u.pathname.endsWith('/board/note')) {
    const notes = XHS_BOARD_NOTES[u.searchParams.get('board_id')] || [];
    return { code: 0, success: true, data: { notes, cursor: '', has_more: false } };
  }
  return { code: -1, success: false, msg: 'unknown' };
}

// ---------- B 站 ----------

export const BILI_FOLDERS = [
  { id: 1001, fid: 10, mid: 42, attr: 0, title: '默认收藏夹', fav_state: 0, media_count: 23 },
  { id: 2002, fid: 20, mid: 42, attr: 1, title: '学习', fav_state: 0, media_count: 3 },
];
const bv = (n) => 'BV1' + String(n).padStart(9, '0');
function media(n, extra = {}) {
  return {
    id: 100000 + n, type: 2, title: `B站视频 ${n}`, cover: `http://i0.hdslb.com/bfs/archive/c${n}.jpg`, intro: `简介 ${n}`,
    page: 1, duration: 60 + n, upper: { mid: 900 + n, name: `UP主${n}`, face: '' }, attr: 0, link: `bilibili://video/${100000 + n}`,
    ctime: 1700000000, pubtime: 1700000000, fav_time: 1764000000 + n, bvid: bv(n), bv_id: bv(n), cnt_info: { collect: 1, play: 2, danmaku: 0 }, ...extra,
  };
}
export const BILI_MEDIA = {
  1001: Array.from({ length: 22 }, (_, i) => media(i + 1)).concat([media(99, { attr: 9, title: '已失效视频' })]),
  2002: [media(1), media(30), { ...media(31), type: 12, id: 777, title: '一段音频' }],
};
export function biliApi(url) {
  const u = new URL(url);
  if (u.pathname === '/x/web-interface/nav') return { code: 0, message: '0', data: { isLogin: true, mid: 42, uname: '测试用户', wbi_img: {} } };
  if (u.pathname === '/x/v3/fav/folder/created/list-all') return { code: 0, message: '0', data: { count: BILI_FOLDERS.length, list: BILI_FOLDERS } };
  if (u.pathname === '/x/v3/fav/resource/list') {
    const all = BILI_MEDIA[u.searchParams.get('media_id')] || [];
    const pn = Number(u.searchParams.get('pn'));
    const ps = Number(u.searchParams.get('ps'));
    const medias = all.slice((pn - 1) * ps, pn * ps);
    return { code: 0, message: '0', data: { info: { id: Number(u.searchParams.get('media_id')) }, medias, has_more: pn * ps < all.length } };
  }
  return { code: -404, message: '啥都木有' };
}

// ---------- 知乎 ----------

export function zhihuApi(url) {
  const u = new URL(url);
  const off = Number(u.searchParams.get('offset') || 0);
  if (u.pathname === '/api/v4/me') return { id: 'u1', url_token: 'tester', name: '测试者' };
  if (u.pathname === '/api/v4/people/tester/collections') {
    return { data: [{ id: 501, title: '好回答', description: '' }, { id: 502, title: '技术文章', description: '' }], paging: { is_end: true, totals: 2 } };
  }
  if (u.pathname === '/api/v4/collections/501/items') {
    const data = Array.from({ length: 22 }, (_, i) => ({
      created: '2026-11-0' + ((i % 9) + 1) + 'T08:00:00+08:00',
      content: { type: 'answer', id: 8000 + i, url: `https://api.zhihu.com/answers/${8000 + i}`, question: { id: 300 + i, title: `知乎问题 ${i}` }, author: { name: `答主${i}`, url_token: `a${i}` }, excerpt: `<b>摘要</b> ${i}` },
    })).slice(off, off + 20);
    return { data, paging: { is_end: off + 20 >= 22, totals: 22 } };
  }
  if (u.pathname === '/api/v4/collections/502/items') {
    return {
      data: [
        { created: 1764000000, content: { type: 'article', id: 9001, title: '一篇专栏', author: { name: '专栏作者' }, excerpt: '专栏摘要' } },
        { created: 1764000001, content: { type: 'pin', id: 9002, excerpt: '一条想法', author: { name: '想法作者' } } },
        { created: 1764000002, content: { type: 'answer', id: 8000, question: { id: 300, title: '知乎问题 0' }, author: { name: '答主0' } } },
      ],
      paging: { is_end: true, totals: 3 },
    };
  }
  return { error: { code: 404, message: 'not found' } };
}

// ---------- 抖音 ----------

const aweme = (n) => ({
  aweme_id: String(7300000000000000000n + BigInt(n)),
  desc: `抖音收藏 ${n} #话题`,
  create_time: 1700000000,
  aweme_type: n === 3 ? 68 : 0,
  author: { uid: String(5000 + n), sec_uid: `MS4w${n}`, nickname: `抖音作者${n}` },
  video: { duration: 15000 + n * 1000, cover: { url_list: [`https://p3-pc-sign.douyinpic.com/cover${n}.jpeg`] } },
});
export const DY_ALL = Array.from({ length: 14 }, (_, i) => aweme(i + 1));
export const DY_FOLDERS = [
  { collects_id: 7111, collects_id_str: '7111', collects_name: '做饭', total_number: 2 },
  { collects_id: 7222, collects_id_str: '7222', collects_name: '健身', total_number: 1 },
];
export const DY_FOLDER_ITEMS = { 7111: [DY_ALL[0], DY_ALL[1]], 7222: [DY_ALL[4]] };

export function douyinApi(url, body) {
  const u = new URL(url);
  if (u.pathname.startsWith('/aweme/v1/web/aweme/listcollection')) {
    const cursor = Number(new URLSearchParams(body || '').get('cursor') || 0);
    const list = DY_ALL.slice(cursor, cursor + 10);
    return { status_code: 0, aweme_list: list, cursor: cursor + list.length, has_more: cursor + list.length < DY_ALL.length ? 1 : 0 };
  }
  if (u.pathname.startsWith('/aweme/v1/web/collects/video/list')) {
    return { status_code: 0, aweme_list: DY_FOLDER_ITEMS[u.searchParams.get('collects_id')] || [], cursor: 0, has_more: 0 };
  }
  if (u.pathname.startsWith('/aweme/v1/web/collects/list')) return { status_code: 0, collects_list: DY_FOLDERS, cursor: 0, has_more: false, total_number: 2 };
  return { status_code: 8 };
}

export function douyinPage() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>我的收藏 - 抖音</title>
<style>.item{height:300px;border:1px solid #eee;margin:6px}.folder{padding:8px;border:1px solid #ccc;margin:4px;cursor:pointer}</style></head>
<body><div><span class="tab-item" id="t-all">收藏</span> <span class="tab-item" id="t-folders">收藏夹</span></div>
<div id="list"></div><div id="folders"></div>
<script>
let cursor=0, more=1, loading=false;
async function load(){ if(loading||!more) return; loading=true;
  const r=await fetch('/aweme/v1/web/aweme/listcollection/?aid=6383&a_bogus=FAKE',{method:'POST',credentials:'include',headers:{'content-type':'application/x-www-form-urlencoded'},body:'count=10&cursor='+cursor});
  const j=await r.json(); for(const a of j.aweme_list){const d=document.createElement('div');d.className='item';d.textContent=a.desc;document.getElementById('list').appendChild(d);}
  cursor=j.cursor; more=j.has_more; loading=false; }
load(); addEventListener('scroll',()=>{ if(innerHeight+scrollY>=document.body.scrollHeight-400) load(); });
document.getElementById('t-folders').onclick=async()=>{ const j=await (await fetch('/aweme/v1/web/collects/list/?cursor=0&count=10&a_bogus=FAKE')).json();
  const box=document.getElementById('folders'); box.innerHTML='';
  for(const f of j.collects_list){ const d=document.createElement('div'); d.className='folder'; d.textContent=f.collects_name;
    d.onclick=async()=>{ await fetch('/aweme/v1/web/collects/video/list/?collects_id='+f.collects_id_str+'&cursor=0&count=10&a_bogus=FAKE'); };
    box.appendChild(d);} };
</script></body></html>`;
}

// ---------- 单页收藏 ----------

export const BLOG_URL = 'https://blog.example.com/posts/hello-world?utm_source=rss&utm_medium=feed';
export function blogPage() {
  const para = '这是一段足够长的正文，用来让 Readability 认出文章主体。'.repeat(8);
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>你好，世界 | 某人的博客</title>
<meta property="og:title" content="你好，世界"><meta property="og:type" content="article"><meta property="og:site_name" content="某人的博客">
<meta name="author" content="博主甲"><meta property="article:published_time" content="2026-11-20T09:30:00+08:00">
<meta property="og:image" content="/img/cover.png"><meta name="description" content="一篇示例文章"></head>
<body><header><nav><a href="/">首页</a> <a href="/about">关于</a></nav></header>
<article><h1>你好，世界</h1><p>${para}</p><h2>第二节</h2><p>${para}</p><p><img src="/img/one.png" alt="插图一"></p>
<pre><code>fn main() { println!("hi"); }</code></pre><ul><li>列表一</li><li>列表二</li></ul><p>${para}</p>
<p>外部链接：<a href="https://other.example.org/page?utm_source=x">另一页</a></p></article>
<footer>页脚版权信息</footer></body></html>`;
}

export const WX_URL = 'https://mp.weixin.qq.com/s?__biz=MzA5MTc4ODA2Mg==&mid=2650000001&idx=1&sn=abcdef0123&chksm=8b1234&scene=21#wechat_redirect';
export function wechatPage() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>公众号文章标题</title>
<meta property="og:title" content="公众号文章标题"><meta property="og:image" content="https://mmbiz.qpic.cn/mmbiz_jpg/cover/0?wx_fmt=jpeg"></head>
<body><div id="img-content"><h1 class="rich_media_title" id="activity-name">  公众号文章标题  </h1>
<div id="meta_content"><span id="js_name">示例公众号</span><em id="publish_time">2026年11月30日 10:00</em></div>
<div class="rich_media_content" id="js_content" style="visibility: hidden;"><p>第一段正文。</p>
<p><img data-src="https://mmbiz.qpic.cn/mmbiz_png/abc/640?wx_fmt=png" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></p><p>第二段正文。</p></div></div>
<script>var ct = "1764468000"; var nickname = "示例公众号";</script></body></html>`;
}

export const DY_VIDEO_URL = 'https://www.douyin.com/video/7300000000000000099?previous_page=app_code_link';
export function douyinVideoPage() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>一条抖音视频 #做饭 - 抖音</title>
<meta property="og:image" content="https://p3-pc-sign.douyinpic.com/poster.jpeg"><meta name="description" content="视频描述"></head>
<body><div data-e2e="detail-video-info"><h1>一条抖音视频 #做饭</h1><div data-e2e="video-author-name">某位作者</div></div></body></html>`;
}

export const BILI_VIDEO_URL = 'https://www.bilibili.com/video/BV1xx411c7mD/?spm_id_from=333.1007&vd_source=abc';
export function biliVideoPage() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>一个视频_哔哩哔哩_bilibili</title>
<meta property="og:image" content="//i0.hdslb.com/bfs/archive/x.jpg"><meta name="author" content="某UP主"><meta name="description" content="视频简介"></head>
<body><h1 class="video-title">一个视频</h1><a class="up-name">某UP主</a><span class="desc-info-text">视频简介全文</span></body></html>`;
}

export const ZHIHU_ANSWER_URL = 'https://www.zhihu.com/question/12345/answer/67890';
export function zhihuAnswerPage() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>如何评价某事？ - 知乎</title></head>
<body><h1 class="QuestionHeader-title">如何评价某事？</h1>
<div class="Card AnswerCard"><div class="ContentItem AnswerItem"><div class="AuthorInfo"><meta itemprop="name" content="答主乙"><span class="AuthorInfo-name">答主乙</span></div>
<meta itemprop="dateCreated" content="2026-10-01T12:00:00.000Z">
<div class="RichContent-inner"><div class="RichText"><p>回答第一段。</p><p>回答第二段，<b>加粗</b>。</p></div></div></div></div></body></html>`;
}

export const YT_URL = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&si=track';
export function youtubePage() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>示例视频 - YouTube</title><meta property="og:title" content="示例视频">
<meta itemprop="datePublished" content="2026-01-02"></head><body><h1 class="ytd-watch-metadata">示例视频</h1>
<div id="owner"><div id="channel-name"><a href="/@x">示例频道</a></div></div></body></html>`;
}

export const WEIBO_URL = 'https://weibo.com/1234567890/PaBcDeFgH';
export function weiboPage() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>微博正文 - 微博</title></head><body>
<div class="head_name_24eEB">微博用户丙</div><a class="head-info_time_6sFQg" title="2026-11-11 11:11">11-11</a>
<div class="detail_wbtext_4CRf9">今天看到一句话，记下来。\n第二行。</div>
<div class="picture_inlineNum3_3P7k1"><img src="https://wx1.sinaimg.cn/orj360/abc.jpg"></div></body></html>`;
}
