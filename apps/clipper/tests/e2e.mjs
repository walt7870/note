// 端到端测试：Playwright 加载已解压的扩展（Chromium，新版 headless），对本地临时 note-server 走完整流程。
// 站点域名全部用 context.route 指向样例页（tests/fixtures.mjs），不访问任何真实站点。
//
// 用法（在装有 playwright 的目录里运行，或设置 PLAYWRIGHT_DIR 指向含 node_modules/playwright 的目录）：
//   PLAYWRIGHT_DIR=/path/to/dir node apps/clipper/tests/e2e.mjs [--shots <截图目录>] [--headed]
//
// 测试用副本会在 manifest 里额外授予样例域名与本地服务的主机权限：真实的权限弹窗、工具栏点击、
// 右键菜单和快捷键无法由 Playwright 触发，这些入口改为直接调用它们共用的函数（见 README「测试」）。
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as F from './fixtures.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const EXT_SRC = path.resolve(here, '..');
const REPO = path.resolve(EXT_SRC, '../..');
const SERVER_BIN = path.join(REPO, 'apps/server/target/debug/note-server');
const PORT = 18978;
const SERVER = `http://127.0.0.1:${PORT}/note/`;
const args = process.argv.slice(2);
const SHOTS = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
const HEADED = args.includes('--headed');

const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || process.cwd(), 'noop.js'));
const { chromium } = require('playwright');

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a3d1b3b30000000049454e44ae426082', 'hex');

let passed = 0;
const failures = [];
function check(cond, what, detail) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${what}`);
  } else {
    failures.push(what);
    console.log(`  ✗ ${what}${detail !== undefined ? `：${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 600)}` : ''}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 60000, every = 300) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await sleep(every);
  }
  return last;
}

// ---------- 本地服务 ----------

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-e2e-'));
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(dataDir);
const env = { ...process.env, NOTE_DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', BASE_PATH: '/note', NOTE_LOG: 'warn' };
function cli(cmd, input = '') {
  const r = spawnSync(SERVER_BIN, cmd, { env, input, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`note-server ${cmd.join(' ')} 失败：${r.stderr}`);
  return r.stdout;
}
cli(['user', 'create', '--email', 'e2e@example.com', '--name', '测试'], 'e2e-password-123\n');
const TOKEN = cli(['token', 'create', '--user', 'e2e@example.com', '--name', 'clipper', '--scopes', 'read,usage,write']).trim().split('\n').pop().trim();
fs.writeFileSync(path.join(tmp, 'legacy.md'), F.XHS_LEGACY_MD);
cli(['import-xhs', path.join(tmp, 'legacy.md'), '--user', 'e2e@example.com']);
if (await fetch(`${SERVER}api/v1/health`).then(() => true).catch(() => false)) {
  throw new Error(`端口 ${PORT} 已被占用（可能是上一次测试的服务还没退出），请稍后再试`);
}
const server = spawn(SERVER_BIN, [], { env, stdio: ['ignore', 'inherit', 'inherit'] });
const serverExited = new Promise((r) => server.once('exit', r));
await until(async () => fetch(`${SERVER}api/v1/health`).then((r) => r.ok).catch(() => false), 15000);

async function napi(p, opts = {}) {
  const r = await fetch(`${SERVER}api/v1${p}`, { ...opts, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  return { status: r.status, data: await r.json().catch(() => null) };
}
async function allNotes() {
  const out = [];
  let cursor = '';
  for (;;) {
    const { data } = await napi(`/notes?limit=100&status=inbox,filed,archived,trash${cursor ? '&cursor=' + cursor : ''}`);
    out.push(...data.items);
    if (!data.next_cursor) return out;
    cursor = data.next_cursor;
  }
}
async function spaceByName(name) {
  const { data } = await napi('/spaces');
  return data.find((s) => s.name === name);
}

// ---------- 测试用扩展副本 ----------

const ext = path.join(tmp, 'ext');
fs.cpSync(EXT_SRC, ext, { recursive: true, filter: (p) => !p.includes(`${path.sep}tests`) && !p.includes(`${path.sep}dist`) });
const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
manifest.host_permissions = [
  'http://127.0.0.1/*',
  'https://www.xiaohongshu.com/*',
  'https://*.bilibili.com/*',
  'https://www.zhihu.com/*',
  'https://zhuanlan.zhihu.com/*',
  'https://www.douyin.com/*',
  'https://blog.example.com/*',
  'https://mp.weixin.qq.com/*',
  'https://www.youtube.com/*',
  'https://weibo.com/*',
  '<all_urls>',
];
fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest, null, 2));

// 正式版 Chrome（NOTE_E2E_CHROME=<可执行文件>）不认 --load-extension：改用 CDP Extensions.loadUnpacked，
// 需要 --enable-unsafe-extension-debugging，并去掉 Playwright 默认的 --disable-extensions。
const CHROME = process.env.NOTE_E2E_CHROME;
const ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
  ...(CHROME ? { executablePath: CHROME, ignoreDefaultArgs: ['--disable-extensions'] } : { channel: 'chromium' }),
  headless: !HEADED,
  viewport: { width: 1280, height: 860 },
  // 扩展新开的标签页，第一次导航可能早于 Playwright 的路由拦截：断开一切外网（域名解析到不存在，并走一个不可达的代理，
  // 本机回环地址不受影响），保证测试绝不访问真实站点。被路由的请求不出浏览器，照常由样例页响应；
  // 第一次导航失败后，同步执行器会自动刷新标签页，这时已在路由拦截之下。
  args: [
    ...(CHROME ? ['--enable-unsafe-extension-debugging'] : [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`]),
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--proxy-server=http://127.0.0.1:9',
  ],
});
let sw;
if (CHROME) {
  const cdp = await ctx.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: ext });
  // 通过 CDP 装入的扩展，后台 service worker 要等扩展页打开后才出现在 context 里
  const wake = await ctx.newPage();
  await wake.goto(`chrome-extension://${id}/ui/options.html`);
  sw = ctx.serviceWorkers().find((w) => w.url().includes(id)) || (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
  await wake.close();
} else {
  sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
}
const EXT_ID = new URL(sw.url()).host;
const extUrl = (p) => `chrome-extension://${EXT_ID}/${p}`;
const swEval = (fn, arg) => sw.evaluate(fn, arg);

// ---------- 站点路由 ----------

const html = (body) => ({ status: 200, contentType: 'text/html; charset=utf-8', body });
const json = (obj, origin) => ({
  status: 200,
  contentType: 'application/json; charset=utf-8',
  headers: origin ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true' } : {},
  body: JSON.stringify(obj),
});
const counters = {};
const count = (k) => (counters[k] = (counters[k] || 0) + 1);

await ctx.route('https://www.xiaohongshu.com/**', (route) => {
  const u = new URL(route.request().url());
  if (u.pathname.startsWith('/user/profile/')) {
    const kind = u.searchParams.get('tab') !== 'fav' ? 'profile' : u.searchParams.get('subTab') === 'board' ? 'fav-board' : 'fav-note';
    return route.fulfill(html(F.xhsPage(kind)));
  }
  if (u.pathname.startsWith('/board/')) return route.fulfill(html(F.xhsPage('board:' + u.pathname.split('/')[2])));
  return route.fulfill(html(F.xhsPage('home')));
});
await ctx.route('https://edith.xiaohongshu.com/**', (route) => {
  if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': 'https://www.xiaohongshu.com', 'Access-Control-Allow-Credentials': 'true' } });
  count('xhs:' + new URL(route.request().url()).pathname);
  return route.fulfill(json(F.xhsApi(route.request().url()), 'https://www.xiaohongshu.com'));
});
await ctx.route(/https:\/\/[^/]*xhscdn\.com\/.*/, (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
await ctx.route('https://www.bilibili.com/**', (route) => {
  const u = route.request().url();
  if (u.includes('/video/')) return route.fulfill(html(F.biliVideoPage()));
  return route.fulfill(html('<!doctype html><html><head><meta charset="utf-8"><title>哔哩哔哩</title></head><body><h1>首页</h1></body></html>'));
});
await ctx.route('https://api.bilibili.com/**', (route) => {
  count('bili:' + new URL(route.request().url()).pathname);
  return route.fulfill(json(F.biliApi(route.request().url()), 'https://www.bilibili.com'));
});
await ctx.route('https://www.zhihu.com/**', (route) => {
  const u = new URL(route.request().url());
  if (u.pathname.startsWith('/api/v4/')) return route.fulfill(json(F.zhihuApi(u.toString())));
  if (u.pathname.startsWith('/question/')) return route.fulfill(html(F.zhihuAnswerPage()));
  return route.fulfill(html('<!doctype html><html><head><meta charset="utf-8"><title>知乎</title></head><body>首页</body></html>'));
});
await ctx.route('https://www.douyin.com/**', (route) => {
  const r = route.request();
  const u = new URL(r.url());
  if (u.pathname.startsWith('/aweme/')) {
    count('dy:' + u.pathname);
    return route.fulfill(json(F.douyinApi(r.url(), r.postData())));
  }
  if (u.pathname.startsWith('/video/')) return route.fulfill(html(F.douyinVideoPage()));
  return route.fulfill(html(F.douyinPage()));
});
await ctx.route('https://blog.example.com/**', (route) => {
  const u = new URL(route.request().url());
  if (u.pathname.startsWith('/img/')) return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
  return route.fulfill(html(F.blogPage()));
});
await ctx.route('https://mp.weixin.qq.com/**', (route) => route.fulfill(html(F.wechatPage())));
// 微信图床拒绝外站引用（防盗链）：转存会失败，应保留原链接并如实说明
await ctx.route('https://mmbiz.qpic.cn/**', (route) => route.fulfill({ status: 403, contentType: 'text/plain', body: 'forbidden' }));
await ctx.route('https://www.youtube.com/**', (route) => route.fulfill(html(F.youtubePage())));
await ctx.route('https://weibo.com/**', (route) => route.fulfill(html(F.weiboPage())));
await ctx.route('https://wx1.sinaimg.cn/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));

async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function popupFor(tabPage, panel) {
  const tabId = await swEval(async (u) => (await chrome.tabs.query({ url: u.split('#')[0] }))[0]?.id, tabPage.url());
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 380, height: 640 });
  await p.goto(extUrl(`ui/popup.html?tabId=${tabId}${panel ? '&panel=' + panel : ''}`));
  return { p, tabId };
}

try {
  // 下面的断言按中文界面写：先显式选中文（测试用的 Chromium 界面语言可能是英文）。最后一段再切到英文检查。
  await swEval(() => chrome.storage.local.set({ uiLang: 'zh' }));

  // ================= 设置 =================
  console.log('设置页：填写服务地址与令牌、测试连接、启用站点');
  const opt = await ctx.newPage();
  await opt.goto(extUrl('ui/options.html'));
  await opt.waitForFunction(() => document.querySelector('#token').placeholder !== '');
  await opt.fill('#server', SERVER);
  await opt.fill('#token', 'wrong-token');
  await opt.click('#test');
  await opt.waitForSelector('#server-result:not([hidden])');
  check((await opt.textContent('#server-result')).includes('令牌无效'), '错误令牌：测试连接给出可操作的提示', await opt.textContent('#server-result'));
  await opt.fill('#token', TOKEN);
  await opt.click('#save-server');
  await opt.waitForFunction(() => document.querySelector('#server-result').textContent.includes('已保存'));
  check((await opt.getAttribute('#token', 'placeholder')).includes('已保存') && (await opt.inputValue('#token')) === '', '保存后令牌不回显');
  await opt.click('#test');
  await opt.waitForFunction(() => /连接成功|失败/.test(document.querySelector('#server-result').textContent));
  check((await opt.textContent('#server-result')).includes('e2e@example.com'), '测试连接调用 /me 成功', await opt.textContent('#server-result'));
  const stored = await swEval(async () => (await chrome.storage.local.get('token')).token);
  check(stored === TOKEN, '令牌存进 chrome.storage.local');
  for (const name of ['小红书', 'B 站', '抖音', '知乎']) {
    await opt.locator('.site', { hasText: name }).locator('input[type=checkbox]').first().check();
  }
  await until(async () => (await swEval(async () => (await chrome.scripting.getRegisteredContentScripts()).length)) >= 6, 10000);
  const regs = await swEval(async () => (await chrome.scripting.getRegisteredContentScripts()).map((s) => `${s.id}:${s.world || 'ISOLATED'}`));
  check(regs.includes('hook-xhs:MAIN') && regs.includes('agent-xhs:ISOLATED') && regs.includes('agent-bilibili:ISOLATED') && !regs.includes('hook-bilibili:MAIN'), '启用站点后按需注册页面脚本（小红书、抖音带 MAIN world 截获）', regs);
  await shot(opt, '01-options');

  // ================= 通用收藏 + 正文提取 =================
  console.log('随手收藏：博客文章（弹窗，保存正文与图片）');
  const blog = await ctx.newPage();
  await blog.goto(F.BLOG_URL);
  let { p: pop } = await popupFor(blog);
  await pop.waitForSelector('#clip-form:not([hidden])');
  check((await pop.inputValue('#title')) === '你好，世界', '弹窗读到标题', await pop.inputValue('#title'));
  check(await pop.isChecked('#save-body'), '文章页默认勾选保存正文');
  check(!(await pop.textContent('#url-line')).includes('utm_source'), '链接去掉跟踪参数', await pop.textContent('#url-line'));
  await pop.fill('#tags', '稍后读 #设计, 稍后读');
  await pop.fill('#remark', '值得再读一遍');
  await pop.check('#save-images');
  await pop.waitForSelector('#new-space:enabled');
  check(await pop.isChecked('#to-inbox') && await pop.locator('#space option').count() === 2, '只有小红书收藏时默认稍后整理');
  await shot(pop, '02-popup-clip');
  await pop.click('#new-space');
  await pop.fill('#location-name', '设计参考');
  await pop.press('#location-name', 'Enter');
  await pop.waitForSelector('#new-folder:enabled');
  await pop.click('#new-folder');
  await pop.fill('#location-name', '排版');
  await pop.click('#create');
  await pop.waitForFunction(() => document.querySelector('#folder').value !== '');
  const destination = { space_id: await pop.inputValue('#space'), parent_id: await pop.inputValue('#folder') };
  check((await spaceByName('设计参考')).id === destination.space_id, '剪藏弹窗新建知识库并选中');
  await shot(pop, '02b-popup-folder');
  await pop.click('#save');
  await pop.waitForSelector('#clip-result:not([hidden])', { timeout: 30000 });
  const blogResult = await pop.textContent('#clip-result');
  check(blogResult.includes('已收藏') && blogResult.includes('图片转存 1 张'), '收藏成功并转存图片', blogResult);
  await shot(pop, '03-popup-saved');
  let notes = await allNotes();
  const blogNote = notes.find((n) => n.title === '你好，世界');
  const bn = blogNote && (await napi(`/notes/${blogNote.id}`)).data;
  check(bn.status === 'filed' && bn.space_id === destination.space_id && bn.parent_id === destination.parent_id &&
    blogResult.includes('设计参考 / 排版'), '直接保存到新目录，提示与服务端一致');
  check(bn && bn.tags.join(',') === '稍后读,设计', '标签', bn && bn.tags);
  check(bn && bn.body_md.startsWith('值得再读一遍') && bn.body_md.includes('## 第二节') && bn.body_md.includes('```') && /-\s+列表一/.test(bn.body_md), '正文转成 Markdown（含备注、标题、代码块、列表）', bn && bn.body_md.slice(0, 400));
  check(bn && !bn.body_md.includes('页脚版权') && !bn.body_md.includes('关于'), 'Readability 去掉导航与页脚');
  check(bn && bn.attachments.length === 1 && bn.body_md.includes('/note/api/v1/attachments/') && !bn.body_md.includes('/img/one.png'), '图片存成附件并替换正文链接', bn && bn.attachments);
  check(bn && bn.source.app === 'web' && bn.source.meta.author === '博主甲' && bn.source.meta.published_at === '2026-11-20T01:30:00.000Z' && bn.source.meta.provided_by === 'clipper', '来源 meta：作者、发布时间', bn && bn.source);
  await pop.reload();
  await pop.waitForFunction((id) => document.querySelector('#folder').value === id, destination.parent_id);
  check(await pop.isChecked('#to-space') && await pop.inputValue('#space') === destination.space_id, '下次剪藏恢复上次成功的位置');
  await pop.click('label:has(#to-inbox)');
  // 重复收藏
  await pop.click('#save');
  await pop.waitForFunction(() => document.querySelector('#clip-result').textContent.includes('已经收藏过'), null, { timeout: 20000 });
  check((await swEval(async () => (await chrome.storage.local.get('lastDestination')).lastDestination)).parent_id === destination.parent_id, '重复收藏不改变上次使用位置');
  await swEval((space_id) => chrome.storage.local.set({ lastDestination: { space_id, parent_id: 'removed' } }), destination.space_id);
  await pop.reload();
  await pop.waitForSelector('#destination-error:not([hidden])');
  check(await pop.isDisabled('#save'), '记住的目录已删除时不会悄悄存到根目录');
  await pop.click('label:has(#to-inbox)');
  check(await pop.isEnabled('#save') && (await pop.getAttribute('#open-recent', 'href')) === SERVER + '#/recent?view=clips', '可改存收件箱，也可直接打开最近收藏');
  await swEval(() => chrome.storage.local.set({ lastDestination: null }));
  await pop.close();
  const blog2 = await ctx.newPage();
  await blog2.goto(F.BLOG_URL.replace('utm_medium=feed', 'utm_medium=email') + '#comments');
  const again = await swEval(async (u) => {
    const [t] = await chrome.tabs.query({ url: u });
    return self.NoteClipperSW.clip.clipPage(t.id, {});
  }, F.BLOG_URL.replace('utm_medium=feed', 'utm_medium=email'));
  check(again.ok && again.created === false && again.note.id === blogNote.id, '跟踪参数不同的同一页面：去重', again);
  await blog2.close();

  console.log('右键菜单：选中文字、链接、图片；截图；快捷键');
  const blogTab = await swEval(async (u) => (await chrome.tabs.query({ url: u }))[0], F.BLOG_URL);
  const sel = await swEval(([tab, u]) => self.NoteClipperSW.handleMenu({ menuItemId: 'clip-selection', selectionText: '一句选中的话', pageUrl: u }, tab), [blogTab, F.BLOG_URL]);
  const selNote = sel.ok && (await napi(`/notes/${sel.note.id}`)).data;
  check(selNote && selNote.body_md === '> 一句选中的话' && selNote.source.url.startsWith('https://blog.example.com/posts/hello-world'), '右键收藏选中文字', selNote && selNote.body_md);
  const sel2 = await swEval(([tab, u]) => self.NoteClipperSW.handleMenu({ menuItemId: 'clip-selection', selectionText: '一句选中的话', pageUrl: u }, tab), [blogTab, F.BLOG_URL]);
  check(sel2.ok && !sel2.created && sel2.note.id === sel.note.id, '同一段选中文字重复收藏：去重');
  const link = await swEval((tab) => self.NoteClipperSW.handleMenu({ menuItemId: 'clip-link', linkUrl: 'https://other.example.org/page?utm_source=x', pageUrl: tab.url }, tab), blogTab);
  const linkNote = link.ok && (await napi(`/notes/${link.note.id}`)).data;
  check(linkNote && linkNote.source.url === 'https://other.example.org/page?utm_source=x' && linkNote.kind === 'clip', '右键收藏链接', link);
  const img = await swEval((tab) => self.NoteClipperSW.handleMenu({ menuItemId: 'clip-image', srcUrl: 'https://blog.example.com/img/one.png', pageUrl: tab.url }, tab), blogTab);
  const imgNote = img.ok && (await napi(`/notes/${img.note.id}`)).data;
  check(imgNote && imgNote.attachments.length === 1 && imgNote.body_md.includes('/note/api/v1/attachments/') && imgNote.body_md.includes('原图：https://blog.example.com/img/one.png') && imgNote.source.meta.image === 'https://blog.example.com/img/one.png', '右键收藏图片：存成附件，记录原页面与原图链接', imgNote && imgNote.body_md);
  await blog.bringToFront();
  const shotR = await swEval((tab) => self.NoteClipperSW.clip.clipScreenshot(tab.id, '截图备注', tab.destination), { ...blogTab, destination });
  const shotNote = shotR.ok && (await napi(`/notes/${shotR.note.id}`)).data;
  check(shotNote && shotNote.parent_id === destination.parent_id && shotNote.attachments.length === 1 && shotNote.attachments[0].mime === 'image/png' && shotNote.body_md.startsWith('截图备注'), '截取可见区域存成附件笔记', shotR);
  const cmds = await swEval(async () => (await chrome.commands.getAll()).map((c) => `${c.name}=${c.shortcut}`));
  check(cmds.some((c) => c.startsWith('_execute_action=') && /Alt\+Shift\+S|⌥⇧S/.test(c)), '快捷键 Alt+Shift+S 已绑定到打开收藏弹窗', cmds);
  const menus = await swEval(() => new Promise((r) => chrome.contextMenus.removeAll ? r(true) : r(false)));
  check(menus, '右键菜单 API 可用');
  await swEval(() => chrome.runtime.onInstalled.hasListeners());

  // ================= 微信公众号 =================
  console.log('微信公众号：文章页带正文收藏、链接规范化、与分享去重');
  const wx = await ctx.newPage();
  await wx.goto(F.WX_URL);
  ({ p: pop } = await popupFor(wx));
  await pop.waitForSelector('#clip-form:not([hidden])');
  check((await pop.inputValue('#title')) === '公众号文章标题', '公众号标题取 #activity-name');
  check((await pop.textContent('#url-line')) === 'https://mp.weixin.qq.com/s?__biz=MzA5MTc4ODA2Mg%3D%3D&mid=2650000001&idx=1&sn=abcdef0123', '公众号链接只保留 __biz、mid、idx、sn', await pop.textContent('#url-line'));
  check(!(await pop.isHidden('#save-images-wrap')), '图文页提供「保存图片」开关');
  check(!(await pop.isChecked('#save-images')), '保存图片默认关闭');
  await pop.check('#save-images');
  await pop.click('#save');
  await pop.waitForSelector('#clip-result:not([hidden])', { timeout: 30000 });
  const wxResult = await pop.textContent('#clip-result');
  await shot(pop, '04-popup-wechat');
  const wxNote = (await allNotes()).find((n) => n.title === '公众号文章标题');
  const wn = wxNote && (await napi(`/notes/${wxNote.id}`)).data;
  check(wn && wn.source.app === 'wechat' && wn.source.meta.author === '示例公众号' && wn.source.meta.published_at === '2025-11-30T02:00:00.000Z', '公众号名与发布时间', wn && wn.source.meta);
  check(wn && wn.body_md.includes('第一段正文') && wn.body_md.includes('https://mmbiz.qpic.cn/mmbiz_png/abc/640?wx_fmt=png'), 'data-src 转成真实图片链接', wn && wn.body_md);
  check(wxResult.includes('没能转存') && wn.attachments.length === 0, '图床拒绝跨域时：如实提示，保留原链接', wxResult);
  const share = await napi('/share', { method: 'POST', body: JSON.stringify({ text: `转发 ${F.WX_URL.replace('chksm=8b1234', 'chksm=zzz&sessionid=1')}` }) });
  check(share.status === 200 && share.data.id === wn.id, '安卓分享同一篇（跟踪参数不同）：返回已有笔记', share.status);
  await pop.close();

  // ================= 其他单页适配器 =================
  console.log('其他站点的单页收藏字段');
  for (const [url, expect] of [
    [F.DY_VIDEO_URL, { url: 'https://www.douyin.com/video/7300000000000000099', title: '一条抖音视频 #做饭', author: '某位作者', app: 'douyin', body: false }],
    [F.BILI_VIDEO_URL, { url: 'https://www.bilibili.com/video/BV1xx411c7mD', title: '一个视频', author: '某UP主', app: 'bilibili', body: false }],
    [F.ZHIHU_ANSWER_URL, { url: F.ZHIHU_ANSWER_URL, title: '如何评价某事？', author: '答主乙', app: 'zhihu', body: true }],
    [F.YT_URL, { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: '示例视频', author: '示例频道', app: 'youtube', body: false }],
    [F.WEIBO_URL, { title: '今天看到一句话，记下来。', author: '微博用户丙', app: 'weibo', body: false }],
  ]) {
    const pg = await ctx.newPage();
    await pg.goto(url);
    const info = await swEval(async (u) => {
      const [t] = await chrome.tabs.query({ url: u.split('#')[0] });
      return self.NoteClipperSW.clip.inspect(t.id);
    }, url);
    const okFields = Object.entries(expect).every(([k, v]) => (k === 'body' ? info.save_body_default === v : k === 'title' ? String(info.title).startsWith(v) : info[k] === v));
    check(okFields, `${expect.app}：${expect.title}`, info);
    await pg.close();
  }
  const dyPage = await ctx.newPage();
  await dyPage.goto(F.DY_VIDEO_URL);
  const dyClip = await swEval(async (u) => {
    const [t] = await chrome.tabs.query({ url: u });
    return self.NoteClipperSW.clip.clipPage(t.id, {});
  }, F.DY_VIDEO_URL);
  const dyN = dyClip.ok && (await napi(`/notes/${dyClip.note.id}`)).data;
  check(dyN && dyN.source.url === 'https://www.douyin.com/video/7300000000000000099' && dyN.source.meta.image === 'https://p3-pc-sign.douyinpic.com/poster.jpeg' && dyN.body_md === '', '抖音视频页：存视频链接、作者、封面，默认不存正文', dyN && dyN.source);
  await dyPage.close();

  // ================= 小红书同步 =================
  console.log('小红书：悬浮按钮 → 滚动读取收藏 → 逐个读取专辑 → 分批写入');
  const xhs = await ctx.newPage();
  await xhs.goto(`https://www.xiaohongshu.com/user/profile/${F.XHS_SELF}`);
  const fab = xhs.locator('#note-clipper-sync >> button.fab');
  await fab.waitFor({ timeout: 15000 });
  check(true, '个人页出现「同步到笔记」悬浮按钮');
  await fab.click();
  await xhs.waitForFunction(() => {
    const h = document.querySelector('#note-clipper-sync');
    return h && h.shadowRoot && /同步完成|失败|已停止/.test(h.shadowRoot.querySelector('.status').textContent + h.shadowRoot.querySelector('.body').textContent);
  }, null, { timeout: 120000 });
  await shot(xhs, '05-xhs-synced');
  const xr = await swEval(async () => (await chrome.storage.local.get('lastSync')).lastSync.xhs);
  check(xr.ok && xr.read === 25 && xr.created === 23 && xr.matched_legacy === 2, '读到 25 条：新建 23 条，对上旧数据 2 条', xr);
  check(counters['xhs:/api/sns/web/v2/note/collect/page'] === 3 && counters['xhs:/api/sns/web/v1/board/note'] === 2, '分页（3 页）与专辑（2 个）都来自截获的页面请求', counters);
  const xs = await spaceByName('小红书收藏');
  const tree = (await napi(`/spaces/${xs.id}/tree`)).data;
  const folders = Object.fromEntries(tree.map((f) => [f.title, f.children.map((c) => c.title)]));
  check(folders['大模型'] && folders['大模型'].includes('收藏笔记 3') && folders['旅游'] && folders['未分组'] && folders['未分组'].includes('收藏笔记 25'), '专辑对应目录，不在专辑里的进「未分组」', folders);
  notes = await allNotes();
  const kv = notes.find((n) => n.title === '手推 KV Cache｜大模型的省钱神器');
  const kvN = (await napi(`/notes/${kv.id}`)).data;
  check(kvN.source.url.includes(`/explore/${F.xhsId(0xa001)}?xsec_token=XT1%3D`) && kvN.source.meta.image.startsWith('https://sns-webpic-qc.xhscdn.com/') && kvN.source.raw_payload === null && !kvN.body_md.includes('待补'), '旧数据补上链接、封面（https）与作者，正文换成新模板', kvN);
  const n4 = notes.find((n) => n.title === '收藏笔记 4');
  const n4N = (await napi(`/notes/${n4.id}`)).data;
  check(n4N.tags.includes('xhs:旅游'), '属于多个专辑：其余专辑写成标签', n4N.tags);
  check(notes.filter((n) => n.title === '云南七日游').length === 1, '对上的旧数据没有重复建条目');

  console.log('小红书：增量同步（自动触发路径，无界面）');
  const before = counters['xhs:/api/sns/web/v2/note/collect/page'];
  const inc = await swEval(() => self.NoteClipperSW.runSync('xhs', { trigger: 'auto', mode: 'incremental', background: true }));
  check(inc.ok && inc.created === 0 && inc.unchanged === inc.read && inc.read <= 10, '增量：遇到已同步条目即停（只读第一页），全部无变化', inc);
  check(counters['xhs:/api/sns/web/v2/note/collect/page'] - before === 1, '增量只请求了一页', counters);

  // ================= B 站同步 =================
  console.log('B 站：弹窗「立即同步」→ 收藏夹接口分页 → 写入');
  ({ p: pop } = await popupFor(xhs, 'sync'));
  await pop.waitForSelector('.site');
  await pop.locator('.site', { hasText: 'B 站' }).locator('button', { hasText: '立即同步' }).click();
  const br = await until(async () => {
    const r = await swEval(async () => (await chrome.storage.local.get('lastSync')).lastSync.bilibili);
    return r && r.at ? r : null;
  }, 90000);
  await shot(pop, '06-popup-sync');
  check(br && br.ok && br.created === 24 && br.read === 24, 'B 站：24 条（跳过 1 条失效），含音频', br);
  check(br && (br.warnings || []).some((w) => w.includes('跳过 1 条')), '失效条目给出提示', br && br.warnings);
  const bs = await spaceByName('B站收藏');
  const btree = (await napi(`/spaces/${bs.id}/tree`)).data;
  check(btree.map((f) => f.title).join(',') === '默认收藏夹,学习', '收藏夹对应目录', btree.map((f) => f.title));
  const b1 = (await allNotes()).find((n) => n.title === 'B站视频 1');
  const b1N = (await napi(`/notes/${b1.id}`)).data;
  check(b1N.source.url === 'https://www.bilibili.com/video/BV1000000001' && b1N.source.meta.duration === 61 && b1N.body_md.includes('- UP 主：UP主1') && b1N.tags.includes('bilibili:学习'), 'BV 链接、时长、UP 主、简介、多收藏夹标签', b1N);
  check(counters['bili:/x/v3/fav/resource/list'] === 3, '逐页请求（ps=20），有间隔', counters);
  await pop.close();

  // ================= 知乎同步 =================
  console.log('知乎：无界面执行（以后定时任务走同一个函数）');
  const zr = await swEval(() => self.NoteClipperSW.runSync('zhihu', { trigger: 'schedule', mode: 'full', background: true }));
  check(zr.ok && zr.read === 24 && zr.created === 24, '知乎：两页回答 + 文章 + 想法，共 24 条', zr);
  const zs = await spaceByName('知乎收藏');
  const za = (await allNotes()).find((n) => n.title === '知乎问题 0');
  const zaN = (await napi(`/notes/${za.id}`)).data;
  check(zaN.source.url === 'https://www.zhihu.com/question/300/answer/8000' && zaN.tags.includes('zhihu:技术文章') && zaN.space_id === zs.id, '回答链接、多收藏夹标签', zaN);
  check(!(await swEval(async () => (await chrome.tabs.query({ url: 'https://www.zhihu.com/*' })).length)), '后台打开的标签页用完即关');

  // ================= 抖音同步 =================
  console.log('抖音：截获页面请求 + 滚动 + 收藏夹');
  const dy = await ctx.newPage();
  await dy.goto('https://www.douyin.com/user/self?showTab=favorite_collection');
  const dfab = dy.locator('#note-clipper-sync >> button.fab');
  await dfab.waitFor({ timeout: 15000 });
  await dfab.click();
  await dy.waitForFunction(() => {
    const h = document.querySelector('#note-clipper-sync');
    return h && /同步完成|失败/.test(h.shadowRoot.querySelector('.status').textContent + h.shadowRoot.querySelector('.body').textContent);
  }, null, { timeout: 120000 });
  await shot(dy, '07-douyin-synced');
  const dr = await swEval(async () => (await chrome.storage.local.get('lastSync')).lastSync.douyin);
  check(dr.ok && dr.read === 14 && dr.created === 14, '抖音：14 条全部收藏', dr);
  const ds = await spaceByName('抖音收藏');
  const dtree = (await napi(`/spaces/${ds.id}/tree`)).data;
  const dfold = Object.fromEntries(dtree.map((f) => [f.title, f.children.length]));
  check(dfold['做饭'] === 2 && dfold['健身'] === 1 && dfold['未分组'] === 11, '收藏夹对应目录', dfold);
  const dnote = (await allNotes()).find((n) => n.title === '抖音收藏 3 #话题');
  check(dnote && dnote.source_url === 'https://www.douyin.com/note/7300000000000000003', '图文作品用 /note/<id> 链接', dnote);

  // ================= 停止与失败 =================
  console.log('异常：停止、未登录');
  const stopRun = swEval(() => self.NoteClipperSW.runSync('xhs', { trigger: 'manual', mode: 'full' }));
  await sleep(2500);
  await swEval(() => self.NoteClipperSW.stopSync('xhs'));
  const stopped = await stopRun;
  check(stopped.ok && stopped.stopped, '同步可随时停止，已读到的照常保存', stopped);
  await ctx.unroute('https://api.bilibili.com/**');
  await ctx.route('https://api.bilibili.com/**', (route) => route.fulfill(json({ code: -101, message: '账号未登录' }, 'https://www.bilibili.com')));
  const nolog = await swEval(() => self.NoteClipperSW.runSync('bilibili', { trigger: 'manual', background: true }));
  check(!nolog.ok && nolog.error.includes('未登录'), 'B 站未登录：明确提示', nolog);

  // ================= 界面语言 =================
  console.log('界面语言：设置页切到 English，弹窗、菜单提示、同步与错误说明跟着换');
  await opt.bringToFront();
  await opt.selectOption('#lang', 'en');
  await opt.waitForFunction(() => document.documentElement.lang === 'en');
  check((await opt.textContent('h1')) === 'Note Clipper settings' && (await opt.title()) === 'Note Clipper settings', '设置页切到英文（标题、<html lang>）', await opt.textContent('h1'));
  check((await opt.textContent('#sites')).includes('Xiaohongshu') && (await opt.textContent('#sites')).includes('Bilibili'), '站点名跟着换', await opt.textContent('#sites'));
  check((await swEval(() => chrome.storage.local.get('uiLang'))).uiLang === 'en', '显式选择存进 chrome.storage.local');
  check((await until(async () => (await swEval(() => chrome.action.getTitle({}))) === 'Clip to Note (Alt+Shift+S)' || null, 5000)) === true, '工具栏按钮提示跟着换', await swEval(() => chrome.action.getTitle({})));
  await opt.fill('#token', 'wrong-token');
  await opt.click('#test');
  await opt.waitForFunction(() => /Connection failed|Connected/.test(document.querySelector('#server-result').textContent));
  check((await opt.textContent('#server-result')).includes('invalid or expired'), '错误说明是英文（按状态码映射）', await opt.textContent('#server-result'));
  const enBlog = await ctx.newPage();
  await enBlog.goto(F.BLOG_URL);
  const { p: enPop } = await popupFor(enBlog);
  await enPop.waitForSelector('#clip-form:not([hidden])');
  check((await enPop.getAttribute('html', 'lang')) === 'en' && (await enPop.textContent('#save')) === 'Clip' && (await enPop.textContent('#tab-sync')) === 'Site sync', '弹窗跟着换成英文', await enPop.textContent('#save'));
  await enPop.click('#save');
  await enPop.waitForFunction(() => document.querySelector('#clip-result').textContent.includes('already clipped'), null, { timeout: 20000 });
  check(true, '弹窗结果提示是英文');
  await shot(enPop, '20-popup-en');
  await enPop.close();
  const nologEn = await swEval(() => self.NoteClipperSW.runSync('bilibili', { trigger: 'manual', background: true }));
  check(!nologEn.ok && nologEn.error.includes('not signed in to Bilibili'), '同步错误（站点规则里的提示）是英文', nologEn);
  await opt.selectOption('#lang', '');
  check((await swEval(() => chrome.storage.local.get('uiLang'))).uiLang === undefined, '改回「跟随浏览器」会清掉显式选择');
} catch (e) {
  failures.push(`异常：${e.stack || e}`);
  console.error(e);
} finally {
  await ctx.close().catch(() => {});
  server.kill('SIGTERM');
  await Promise.race([serverExited, sleep(5000)]);
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n通过 ${passed} 项，失败 ${failures.length} 项`);
for (const f of failures) console.log(`  - ${f}`);
process.exit(failures.length ? 1 : 0);
