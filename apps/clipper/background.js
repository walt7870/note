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

// 语言包与语言选择要先于其他脚本加载（适配器、收藏、同步都会用到文案）
self.NoteClipperFiles.i18n = ['lib/i18n/zh.js', 'lib/i18n/en.js', 'lib/i18n/core.js'];

importScripts(...self.NoteClipperFiles.i18n, 'lib/registry.js', ...self.NoteClipperFiles.adapters, 'lib/api.js', 'lib/clip.js', 'lib/sync.js', 'lib/update.js');

const { getSettings, patchSettings, api, normalizeServer, ApiError } = self.NoteClipperApi;
const Clip = self.NoteClipperClip;
const Sync = self.NoteClipperSync;
const I18n = self.NoteClipperI18n;
const { t } = I18n;
// 显式选择的界面语言存在 storage.local：读到之前不生成任何文案
const i18nReady = I18n.init();

// ---------- 右键菜单 ----------

const MENUS = [
  { id: 'clip-page', key: 'menu.clipPage', contexts: ['page'] },
  { id: 'clip-link', key: 'menu.clipLink', contexts: ['link'] },
  { id: 'clip-selection', key: 'menu.clipSelection', contexts: ['selection'] },
  { id: 'clip-image', key: 'menu.clipImage', contexts: ['image'] },
];

/** 按当前界面语言（重新）创建右键菜单，并更新工具栏按钮的提示（manifest 里的只跟随浏览器语言）。 */
async function applyLanguage() {
  await i18nReady;
  chrome.contextMenus.removeAll(() => {
    for (const m of MENUS) chrome.contextMenus.create({ id: m.id, title: t(m.key), contexts: m.contexts, documentUrlPatterns: ['http://*/*', 'https://*/*'] });
  });
  await chrome.action.setTitle({ title: t('action.title') }).catch(() => {});
}

// 在设置页切换语言后，菜单与提示立即跟着换
I18n.onChange(() => {
  applyLanguage();
});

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
  await i18nReady;
  try {
    let r;
    if (info.menuItemId === 'clip-link') r = await Clip.clipLink(info.linkUrl, info.selectionText);
    else if (info.menuItemId === 'clip-image') r = await Clip.clipImage(tabId, info.srcUrl, info.pageUrl || tab.url);
    else if (info.menuItemId === 'clip-selection') r = await Clip.clipPage(tabId, { selection: info.selectionText || '', save_body: false });
    else r = await Clip.clipPage(tabId, {});
    const failed = r.images && r.images.failed;
    const text = !r.created ? t('toast.duplicate') : failed ? t('toast.clippedImagesFailed', { count: failed }) : t('toast.clipped');
    await badge(true, tabId);
    if (tabId != null) await Clip.toast(tabId, text, 'ok');
    return r;
  } catch (e) {
    await badge(false, tabId);
    if (tabId != null) await Clip.toast(tabId, t('toast.failed', { error: e.message }), 'error');
    return { ok: false, error: e.message };
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  handleMenu(info, tab);
});

// ---------- 安装与启动 ----------

chrome.runtime.onInstalled.addListener(async (details) => {
  await applyLanguage();
  await Sync.reconcile();
  if (details.reason === 'install') chrome.runtime.openOptionsPage();
});

chrome.runtime.onStartup.addListener(() => {
  applyLanguage();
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

// 只记录弹窗里真正新建成功的位置。重复收藏不会移动已有笔记，也不改偏好。
async function rememberDestination(result, form = {}) {
  if (result.created) {
    const lastDestination = form.space_id ? { space_id: form.space_id, parent_id: form.parent_id || null } : null;
    await patchSettings({ lastDestination }).catch(() => {});
  }
  return result;
}

// 扩展自己页面（弹窗、设置页）可用的操作
const PAGE_HANDLERS = {
  'update.check': (m) => self.NoteClipperUpdate.check(m.force === true),
  async 'settings.get'() {
    const s = await getSettings();
    // 令牌不回传给界面，只告诉是否已设置
    return { ok: true, settings: { ...s, token: undefined, hasToken: !!s.token } };
  },
  async 'settings.save'(m) {
    const patch = {};
    if (m.serverUrl !== undefined) {
      const u = normalizeServer(m.serverUrl);
      if (!u) return { ok: false, error: t('error.invalidServer') };
      patch.serverUrl = u;
    }
    if (typeof m.token === 'string' && m.token.trim()) patch.token = m.token.trim();
    const current = await getSettings();
    if ((patch.serverUrl && patch.serverUrl !== current.serverUrl) || (patch.token && patch.token !== current.token)) {
      patch.lastDestination = null;
    }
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
  async 'spaces.create'(m) {
    const { data } = await api('/spaces', { json: { name: m.name } });
    return { ok: true, space: data };
  },
  async 'folders.create'(m) {
    const { data } = await api('/notes', { json: {
      kind: 'folder', title: m.name, status: 'filed', space_id: m.space_id, parent_id: m.parent_id,
    } });
    return { ok: true, folder: { id: data.id, title: data.title } };
  },
  async 'spaces.tree'(m) {
    const { data } = await api(`/spaces/${encodeURIComponent(m.id)}/tree`);
    return { ok: true, tree: data };
  },
  async 'clip.inspect'(m) {
    return { ok: true, info: await Clip.inspect(m.tabId) };
  },
  async 'clip.page'(m) {
    return rememberDestination(await Clip.clipPage(m.tabId, m.form), m.form);
  },
  async 'clip.screenshot'(m) {
    return rememberDestination(await Clip.clipScreenshot(m.tabId, m.remark, m.form), m.form);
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
  i18nReady
    .then(() => handler(msg, sender))
    .then(sendResponse, (e) => sendResponse(err(e)));
  return true;
});

// 测试与以后的定时任务（服务端下发、扩展领取执行）用的入口，见 README「定时同步的接口边界」
self.NoteClipperSW = { runSync: Sync.runSync, stopSync: Sync.stopSync, handleMenu, clip: Clip, reconcile: Sync.reconcile };
