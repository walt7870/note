// 工具栏弹窗：收藏当前页（标题、位置、标签、备注、正文、图片、截图）与站点同步列表。
/* global I18n, t, send, syncSummary, syncSites, conflictLine, el */
'use strict';

const $ = (id) => document.getElementById(id);
let tabId = null;
let info = null;
let settings = null;
const MAX_IMAGES = 20; // 与 lib/clip.js 一致：单次最多转存的图片数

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
    box.append(el('a', { href: link, target: '_blank', rel: 'noopener', text: t('popup.openNote') }));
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
  sel.replaceChildren(el('option', { value: '', text: t('popup.rootFolder') }));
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
  $('site-chip').textContent = info.adapter_id === 'web' ? info.site || t('popup.webpage') : info.adapter_name;
  $('author-line').textContent = [info.author, info.published_at ? I18n.fmtDate(info.published_at) : ''].filter(Boolean).join(' · ');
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
    $('image-count').textContent = info.image_count > MAX_IMAGES ? t('popup.imageCountMax', { count: MAX_IMAGES, max: MAX_IMAGES }) : t('popup.imageCount', { count: info.image_count });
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
  btn.textContent = t($('save-images').checked ? 'popup.savingImages' : 'popup.saving');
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
  btn.textContent = t('popup.save');
  if (!r.ok) return showResult('error', t('popup.saveFailed', { error: String(r.error || '').replace(/[。.]$/, '') }));
  let text = t(r.created ? 'popup.saved' : 'popup.duplicate');
  if (r.images && (r.images.saved || r.images.failed)) {
    const parts = [t('popup.img.saved', { count: r.images.saved })];
    if (r.images.failed) parts.push(t('popup.img.failed', { count: r.images.failed }));
    if (r.images.skipped) parts.push(t('popup.img.skipped', { count: r.images.skipped }));
    text = t('popup.result', { status: text, images: t('popup.img.report', { list: I18n.list(parts) }) });
  }
  showResult(r.images && r.images.failed ? 'warn' : 'ok', text, r.note_url);
}

async function onShot() {
  const btn = $('shot');
  btn.disabled = true;
  btn.textContent = t('popup.shooting');
  const r = await send('clip.screenshot', { tabId, remark: $('remark').value });
  btn.disabled = false;
  btn.textContent = t('popup.shot');
  if (!r.ok) return showResult('error', t('popup.shotFailed', { error: r.error }));
  showResult('ok', t('popup.shotSaved'), r.note_url);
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
    const status = run ? run.text || t('sync.running') : cfg.enabled ? syncSummary(last) : t('popup.site.disabled');
    const actions = el('div', { class: 'site-actions' });
    if (!cfg.enabled) {
      actions.append(el('button', { class: 'btn btn-small', type: 'button', text: t('popup.site.enable'), onclick: () => chrome.runtime.openOptionsPage() }));
    } else {
      const auto = el('input', { type: 'checkbox', checked: !!cfg.auto });
      auto.addEventListener('change', async () => {
        auto.disabled = true;
        await send('site.set', { id: a.id, auto: auto.checked });
        auto.disabled = false;
      });
      actions.append(el('label', { class: 'switch' }, auto, t(a.sync.navigates ? 'sync.autoIncremental' : 'sync.auto')));
      if (run) {
        actions.append(el('button', { class: 'btn btn-small', type: 'button', text: t('common.stop'), onclick: (e) => { e.target.disabled = true; send('sync.stop', { id: a.id }); } }));
      } else {
        actions.append(el('button', { class: 'btn btn-small btn-primary', type: 'button', text: t('sync.now'), onclick: async (e) => { e.target.disabled = true; const r = await send('sync.run', { id: a.id }); if (!r.ok) e.target.disabled = false; } }));
      }
    }
    const li = el('li', { class: 'site' },
      el('div', { class: 'site-head' }, el('span', { class: 'site-name', text: a.name }), el('span', { class: 'muted small', text: t('popup.site.space', { space: a.sync.space }) })),
      el('div', { class: 'site-status' }, dot, status),
      actions);
    const notes = last && cfg.enabled && !run ? [].concat(last.warnings || [], (last.conflicts || []).filter((c) => c.reason !== 'no_legacy_match').slice(0, 5).map(conflictLine)) : [];
    if (notes.length) li.append(el('ul', { class: 'site-detail' }, ...notes.map((n) => el('li', { text: n }))));
    if (last && last.space_url && !run && cfg.enabled) li.querySelector('.site-status').append(' ', el('a', { href: last.space_url, target: '_blank', rel: 'noopener', text: t('common.view') }));
    ul.append(li);
  }
}

chrome.storage.onChanged.addListener((changes) => {
  if ((changes.running || changes.lastSync || changes.sites) && !$('panel-sync').hidden) renderSites();
});

async function init() {
  await I18n.init();
  I18n.applyDom(document);
  // 在设置页切换语言后，打开着的弹窗整页按新语言重来（表单还没提交，重新读取页面即可）
  I18n.onChange(() => location.reload());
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
    await I18n.init();
    box.textContent = t('popup.update.available', { latest, current });
    box.append(el('a', { href: DOWNLOAD_PAGE, target: '_blank', rel: 'noopener', text: t('popup.update.download') }));
    box.append(el('span', { class: 'muted small', text: t('popup.update.howto') }));
    box.hidden = false;
  } catch {
    /* 断网或发布页不可用：不打扰 */
  }
}

init();
void checkExtensionUpdate();
