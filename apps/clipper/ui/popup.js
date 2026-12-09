// 工具栏弹窗：收藏当前页（标题、位置、标签、备注、正文、图片、截图）与站点同步列表。
/* global send, timeAgo, syncSummary, syncSites, el */
'use strict';

const $ = (id) => document.getElementById(id);
let tabId = null;
let info = null;
let settings = null;

function selectTab(which) {
  for (const t of ['clip', 'sync']) {
    $(`tab-${t}`).setAttribute('aria-selected', String(t === which));
    $(`panel-${t}`).hidden = t !== which;
  }
  if (which === 'sync') renderSites();
}

function showResult(kind, text, link) {
  const box = $('clip-result');
  box.hidden = false;
  box.className = `notice ${kind}`;
  box.textContent = text;
  if (link) {
    box.append(' ');
    box.append(el('a', { href: link, target: '_blank', rel: 'noopener', text: '打开笔记' }));
  }
}

function parseTags(s) {
  return Array.from(new Set(String(s || '').split(/[\s,，、]+/).map((t) => t.replace(/^#/, '').trim()).filter(Boolean)));
}

async function loadSpaces() {
  const r = await send('spaces.list');
  if (!r.ok) return; // 读不到知识库时只能存进收件箱，不阻塞收藏
  for (const sp of r.spaces) $('space').append(el('option', { value: sp.id, text: sp.name }));
}

async function loadFolders(spaceId) {
  const sel = $('folder');
  sel.replaceChildren(el('option', { value: '', text: '知识库根目录' }));
  $('folder-field').hidden = !spaceId;
  if (!spaceId) return;
  const r = await send('spaces.tree', { id: spaceId });
  if (!r.ok) return;
  const walk = (nodes, depth) => {
    for (const n of nodes) {
      if (n.kind !== 'folder') continue;
      sel.append(el('option', { value: n.id, text: `${'　'.repeat(depth)}${n.title}` }));
      walk(n.children || [], depth + 1);
    }
  };
  walk(r.tree, 0);
}

async function initClip() {
  const r = await send('clip.inspect', { tabId });
  $('clip-loading').hidden = true;
  if (!r.ok) {
    const box = $('clip-unavailable');
    box.hidden = false;
    box.textContent = r.error;
    return;
  }
  info = r.info;
  $('clip-form').hidden = false;
  $('site-chip').textContent = info.adapter_name === '通用网页' ? info.site || '网页' : info.adapter_name;
  $('author-line').textContent = [info.author, info.published_at ? new Date(info.published_at).toLocaleDateString('zh-CN') : ''].filter(Boolean).join(' · ');
  $('title').value = info.title || '';
  $('url-line').textContent = info.url;
  $('url-line').title = info.url;
  if (info.selection) {
    $('selection-box').hidden = false;
    $('selection-text').textContent = info.selection;
  }
  // 文章页默认保存正文，视频页默认不保存
  $('save-body').checked = !!info.save_body_default;
  if (info.images_capable && info.image_count > 0) {
    $('save-images-wrap').hidden = false;
    $('image-count').textContent = `（${Math.min(info.image_count, 20)} 张${info.image_count > 20 ? '，最多 20' : ''}）`;
  }
  if (info.warning) showResult('warn', info.warning);
  $('title').focus();
  loadSpaces();
}

async function onSave(e) {
  e.preventDefault();
  const btn = $('save');
  btn.disabled = true;
  $('shot').disabled = true;
  btn.textContent = $('save-images').checked ? '正在收藏并转存图片…' : '正在收藏…';
  $('clip-result').hidden = true;
  const form = {
    title: $('title').value.trim(),
    remark: $('remark').value,
    tags: parseTags($('tags').value),
    space_id: $('space').value || undefined,
    parent_id: $('folder').value || undefined,
    save_body: $('save-body').checked,
    save_images: $('save-images').checked,
    selection: info.selection || '',
  };
  const r = await send('clip.page', { tabId, form });
  btn.disabled = false;
  $('shot').disabled = false;
  btn.textContent = '收藏';
  if (!r.ok) return showResult('error', `收藏失败：${r.error}。填写的内容还在，可以重试。`);
  let text = r.created ? '已收藏。' : '这一页已经收藏过，没有重复添加。';
  if (r.images && (r.images.saved || r.images.failed)) {
    text += `图片转存 ${r.images.saved} 张`;
    if (r.images.failed) text += `，${r.images.failed} 张没能转存（已保留原链接）`;
    if (r.images.skipped) text += `，另有 ${r.images.skipped} 张超出单次上限`;
    text += '。';
  }
  showResult(r.images && r.images.failed ? 'warn' : 'ok', text, r.note_url);
}

async function onShot() {
  const btn = $('shot');
  btn.disabled = true;
  btn.textContent = '正在截图…';
  const r = await send('clip.screenshot', { tabId, remark: $('remark').value });
  btn.disabled = false;
  btn.textContent = '截取可见区域';
  if (!r.ok) return showResult('error', `截图失败：${r.error}`);
  showResult('ok', '截图已保存为笔记。', r.note_url);
}

// ---------- 站点同步 ----------

async function renderSites() {
  const [{ settings: s }, { running = {} }] = await Promise.all([send('settings.get'), chrome.storage.session.get('running')]);
  settings = s;
  const ul = $('sites');
  ul.replaceChildren();
  for (const a of syncSites()) {
    const cfg = (s.sites || {})[a.id] || {};
    const run = running[a.id];
    const last = (s.lastSync || {})[a.id];
    const dot = el('span', { class: `status-dot ${run ? 'running' : last ? (last.ok ? 'ok' : 'error') : ''}`, 'aria-hidden': 'true' });
    const status = run ? `${run.text || '同步中…'}` : cfg.enabled ? syncSummary(last) : '未启用：需要先授权访问该网站';
    const actions = el('div', { class: 'site-actions' });
    if (!cfg.enabled) {
      actions.append(el('button', { class: 'btn btn-small', type: 'button', text: '去设置里启用', onclick: () => chrome.runtime.openOptionsPage() }));
    } else {
      const auto = el('input', { type: 'checkbox', checked: !!cfg.auto });
      auto.addEventListener('change', async () => {
        auto.disabled = true;
        await send('site.set', { id: a.id, auto: auto.checked });
        auto.disabled = false;
      });
      actions.append(el('label', { class: 'switch' }, auto, a.sync.navigates ? '打开网站时自动增量同步' : '打开网站时自动同步'));
      if (run) {
        actions.append(el('button', { class: 'btn btn-small', type: 'button', text: '停止', onclick: (e) => { e.target.disabled = true; send('sync.stop', { id: a.id }); } }));
      } else {
        actions.append(el('button', { class: 'btn btn-small btn-primary', type: 'button', text: '立即同步', onclick: async (e) => { e.target.disabled = true; const r = await send('sync.run', { id: a.id }); if (!r.ok) e.target.disabled = false; } }));
      }
    }
    const li = el('li', { class: 'site' },
      el('div', { class: 'site-head' }, el('span', { class: 'site-name', text: a.name }), el('span', { class: 'muted small', text: `知识库「${a.sync.space}」` })),
      el('div', { class: 'site-status' }, dot, status),
      actions);
    const notes = last && cfg.enabled && !run ? [].concat(last.warnings || [], (last.conflicts || []).filter((c) => c.reason !== 'no_legacy_match').slice(0, 5).map((c) => `「${c.title}」：${c.message}`)) : [];
    if (notes.length) li.append(el('ul', { class: 'site-detail' }, ...notes.map((n) => el('li', { text: n }))));
    if (last && last.space_url && !run && cfg.enabled) li.querySelector('.site-status').append(' ', el('a', { href: last.space_url, target: '_blank', rel: 'noopener', text: '查看' }));
    ul.append(li);
  }
}

chrome.storage.onChanged.addListener((changes) => {
  if ((changes.running || changes.lastSync || changes.sites) && !$('panel-sync').hidden) renderSites();
});

async function init() {
  $('open-options').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('go-setup').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('tab-clip').addEventListener('click', () => selectTab('clip'));
  $('tab-sync').addEventListener('click', () => selectTab('sync'));
  $('clip-form').addEventListener('submit', onSave);
  $('shot').addEventListener('click', onShot);
  $('space').addEventListener('change', () => loadFolders($('space').value));

  const q = new URLSearchParams(location.search);
  if (q.get('tabId')) tabId = Number(q.get('tabId'));
  else {
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = t && t.id;
  }
  const r = await send('settings.get');
  settings = r.settings || {};
  if (!settings.hasToken) {
    $('setup').hidden = false;
    document.querySelector('.tabs').hidden = true;
    return;
  }
  selectTab(q.get('panel') === 'sync' ? 'sync' : 'clip');
  initClip();
}

// ---- 新版本提示：扩展不在应用商店，浏览器不会自动更新，这里读发布页 manifest.json 提醒（最多 6 小时查一次） ----
const DOWNLOAD_PAGE = 'https://www.niuwancheng.cn/note/download/';
const UPDATE_KEY = 'updateCheck';

function newer(a, b) {
  const p = (v) => String(v).split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
  const x = p(a);
  const y = p(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}

async function checkExtensionUpdate() {
  try {
    const current = chrome.runtime.getManifest().version;
    const cache = (await chrome.storage.local.get(UPDATE_KEY))[UPDATE_KEY] || {};
    let latest = cache.latest;
    if (!latest || Date.now() - (cache.at || 0) > 6 * 3600 * 1000) {
      const res = await fetch(`${DOWNLOAD_PAGE}manifest.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const m = await res.json();
      // 发布页里有扩展包时才提示
      latest = m && m.extension && m.extension.file && typeof m.version === 'string' ? m.version : null;
      await chrome.storage.local.set({ [UPDATE_KEY]: { latest, at: Date.now() } });
    }
    if (!latest || !newer(latest, current)) return;
    const box = $('ext-update');
    box.textContent = `笔记剪藏 ${latest} 可以更新了（当前 ${current}）。`;
    box.append(el('a', { href: DOWNLOAD_PAGE, target: '_blank', rel: 'noopener', text: '下载新版' }));
    box.append(el('span', { class: 'muted small', text: '解压覆盖原来的文件夹，再在扩展管理页点「重新加载」即可，设置和登录都会保留。' }));
    box.hidden = false;
  } catch {
    /* 断网或发布页不可用：不打扰 */
  }
}

init();
void checkExtensionUpdate();
