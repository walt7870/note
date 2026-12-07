// 笔记剪藏：service worker。只做调度：所有监听器在顶层同步注册（service worker 随时可能被停掉再唤起）。
'use strict';

// 适配器文件清单：service worker 用 importScripts 加载，收藏时同样注入页面。新增适配器在这里加一行。
self.NoteClipperFiles = {
  adapters: [
    'adapters/web.js',
    'adapters/wechat.js',
    'adapters/xhs.js',
    'adapters/bilibili.js',
    'adapters/douyin.js',
    'adapters/zhihu.js',
    'adapters/weibo.js',
    'adapters/youtube.js',
    'adapters/github.js',
    'adapters/juejin.js',
    'adapters/csdn.js',
    'adapters/sspai.js',
  ],
  adapterFile(id) {
    return `adapters/${id}.js`;
  },
};

importScripts('lib/registry.js', ...self.NoteClipperFiles.adapters, 'lib/api.js', 'lib/clip.js', 'lib/sync.js');

const { getSettings, patchSettings, api, normalizeServer, ApiError } = self.NoteClipperApi;
const Clip = self.NoteClipperClip;
const Sync = self.NoteClipperSync;

// ---------- 右键菜单 ----------

const MENUS = [
  { id: 'clip-page', title: '收藏此页到笔记', contexts: ['page'] },
  { id: 'clip-link', title: '收藏此链接到笔记', contexts: ['link'] },
  { id: 'clip-selection', title: '收藏选中文字到笔记', contexts: ['selection'] },
  { id: 'clip-image', title: '收藏此图片到笔记', contexts: ['image'] },
];

function createMenus() {
  chrome.contextMenus.removeAll(() => {
    for (const m of MENUS) chrome.contextMenus.create({ ...m, documentUrlPatterns: ['http://*/*', 'https://*/*'] });
  });
}

async function badge(ok, tabId) {
  try {
    await chrome.action.setBadgeBackgroundColor({ color: ok ? '#0b7363' : '#c4372c', tabId });
    await chrome.action.setBadgeText({ text: ok ? '✓' : '!', tabId });
    setTimeout(() => chrome.action.setBadgeText({ text: '', tabId }).catch(() => {}), 4000);
  } catch {
    /* 标签页已关闭 */
  }
}

/** 右键菜单与测试共用的入口。 */
async function handleMenu(info, tab) {
  const tabId = tab && tab.id;
  try {
    let r;
    if (info.menuItemId === 'clip-link') r = await Clip.clipLink(info.linkUrl, info.selectionText);
    else if (info.menuItemId === 'clip-image') r = await Clip.clipImage(tabId, info.srcUrl, info.pageUrl || tab.url);
    else if (info.menuItemId === 'clip-selection') r = await Clip.clipPage(tabId, { selection: info.selectionText || '', save_body: false });
    else r = await Clip.clipPage(tabId, {});
    let text = r.created ? '已收藏到笔记' : '已经收藏过，没有重复添加';
    if (r.images && r.images.failed) text += `；${r.images.failed} 张图片没能转存，已保留原链接`;
    await badge(true, tabId);
    if (tabId != null) await Clip.toast(tabId, text, 'ok');
    return r;
  } catch (e) {
    await badge(false, tabId);
    if (tabId != null) await Clip.toast(tabId, `收藏失败：${e.message}`, 'error');
    return { ok: false, error: e.message };
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  handleMenu(info, tab);
});

// ---------- 安装与启动 ----------

chrome.runtime.onInstalled.addListener(async (details) => {
  createMenus();
  await Sync.reconcile();
  if (details.reason === 'install') chrome.runtime.openOptionsPage();
});

chrome.runtime.onStartup.addListener(() => {
  Sync.reconcile();
});

// 用户在浏览器扩展管理页收回站点权限时，停用对应站点
chrome.permissions.onRemoved.addListener(() => {
  Sync.reconcile();
});

// ---------- 消息 ----------

const fromExtensionPage = (sender) => !!sender.url && sender.url.startsWith(chrome.runtime.getURL(''));

function err(e) {
  return { ok: false, error: e instanceof ApiError || (e && e.message) ? e.message : String(e), code: e && e.code };
}

// 扩展自己页面（弹窗、设置页）可用的操作
const PAGE_HANDLERS = {
  async 'settings.get'() {
    const s = await getSettings();
    // 令牌不回传给界面，只告诉是否已设置
    return { ok: true, settings: { ...s, token: undefined, hasToken: !!s.token } };
  },
  async 'settings.save'(m) {
    const patch = {};
    if (m.serverUrl !== undefined) {
      const u = normalizeServer(m.serverUrl);
      if (!u) return { ok: false, error: '服务地址无效：需要以 http:// 或 https:// 开头' };
      patch.serverUrl = u;
    }
    if (typeof m.token === 'string' && m.token.trim()) patch.token = m.token.trim();
    await patchSettings(patch);
    return { ok: true };
  },
  async 'settings.test'(m) {
    const s = await getSettings();
    const probe = { ...s };
    if (m.serverUrl) probe.serverUrl = m.serverUrl;
    if (m.token) probe.token = m.token.trim();
    const { data } = await api('/me', { settings: probe });
    return { ok: true, me: { email: data.email, display_name: data.display_name } };
  },
  async 'site.set'(m) {
    const s = await getSettings();
    const sites = { ...(s.sites || {}) };
    sites[m.id] = { ...(sites[m.id] || {}), ...(m.enabled !== undefined ? { enabled: !!m.enabled } : {}), ...(m.auto !== undefined ? { auto: !!m.auto } : {}) };
    await patchSettings({ sites });
    if (m.enabled === true) await Sync.registerSite(m.id);
    if (m.enabled === false) await Sync.unregisterSite(m.id);
    return { ok: true };
  },
  async 'spaces.list'() {
    const { data } = await api('/spaces');
    return { ok: true, spaces: data };
  },
  async 'spaces.tree'(m) {
    const { data } = await api(`/spaces/${encodeURIComponent(m.id)}/tree`);
    return { ok: true, tree: data };
  },
  async 'clip.inspect'(m) {
    return { ok: true, info: await Clip.inspect(m.tabId) };
  },
  async 'clip.page'(m) {
    return Clip.clipPage(m.tabId, m.form || {});
  },
  async 'clip.screenshot'(m) {
    return Clip.clipScreenshot(m.tabId, m.remark);
  },
  async 'sync.run'(m) {
    // 不等同步结束：结果写进 lastSync，界面监听存储变化
    Sync.runSync(m.id, { trigger: 'manual', mode: m.mode || 'full' });
    return { ok: true };
  },
  async 'sync.stop'(m) {
    return Sync.stopSync(m.id);
  },
};

// 站点页面里的页面端（content/agent.js）可用的操作：只限自己站点
const TAB_HANDLERS = {
  async 'agent.ready'(m, sender) {
    Sync.maybeAuto(m.adapterId, sender.tab.id);
    return { ok: true };
  },
  async 'sync.progress'(m) {
    const { running = {} } = await chrome.storage.session.get('running');
    if (running[m.adapterId]) {
      running[m.adapterId] = { ...running[m.adapterId], text: String(m.text || '').slice(0, 200), count: m.count ?? null };
      await chrome.storage.session.set({ running });
    }
    return { ok: true };
  },
  async 'sync.start'(m, sender) {
    Sync.runSync(m.adapterId, { trigger: 'manual', mode: 'full', tabId: sender.tab.id });
    return { ok: true };
  },
  async 'sync.stop'(m) {
    return Sync.stopSync(m.adapterId);
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || sender.id !== chrome.runtime.id) return false;
  let handler;
  if (fromExtensionPage(sender)) handler = PAGE_HANDLERS[msg.type];
  else if (sender.tab && TAB_HANDLERS[msg.type]) {
    // 页面端只能操作与自己所在网站对应的适配器
    const a = self.NoteClipper.get(msg.adapterId);
    const host = self.NoteClipper.hostOf(sender.tab.url || '');
    if (a && a.sync && (a.hosts || []).some((d) => self.NoteClipper.hostMatches(host, d))) handler = TAB_HANDLERS[msg.type];
  }
  if (!handler) return false;
  Promise.resolve()
    .then(() => handler(msg, sender))
    .then(sendResponse, (e) => sendResponse(err(e)));
  return true;
});

// 测试与以后的定时任务（服务端下发、扩展领取执行）用的入口，见 README「定时同步的接口边界」
self.NoteClipperSW = { runSync: Sync.runSync, stopSync: Sync.stopSync, handleMenu, clip: Clip, reconcile: Sync.reconcile };
