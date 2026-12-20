// 设置页：界面语言、服务地址与令牌（令牌不回显）、测试连接、站点启用（按站点申请权限）与自动同步、上次同步结果。
/* global I18n, t, send, syncSummary, syncSites, el */
'use strict';

const $ = (id) => document.getElementById(id);
let settings = {};

function normalize(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    if (!/^https?:$/.test(u.protocol)) return null;
    u.hash = '';
    u.search = '';
    if (!u.pathname.endsWith('/')) u.pathname += '/';
    return u.toString();
  } catch {
    return null;
  }
}

function originPattern(server) {
  const u = new URL(server);
  return `${u.protocol}//${u.hostname}/*`;
}

function notice(kind, text) {
  const box = $('server-result');
  box.hidden = false;
  box.className = `notice ${kind}`;
  box.textContent = text;
}

/** 申请访问服务地址的权限（必须在点击里同步发起，不能先 await 别的操作）。 */
function requestServerPermission(server) {
  return chrome.permissions.request({ origins: [originPattern(server)] }).catch(() => false);
}

// 用户在设置读回来之前已经开始输入时，不要用读回的值盖掉他填的内容
const edited = { server: false, token: false };
$('server').addEventListener('input', () => (edited.server = true));
$('token').addEventListener('input', () => (edited.token = true));

async function load(afterSave) {
  const r = await send('settings.get');
  settings = r.settings || {};
  if (afterSave) edited.server = edited.token = false;
  if (!edited.server) $('server').value = settings.serverUrl || 'https://www.niuwancheng.cn/note/';
  if (!edited.token) $('token').value = '';
  $('token').placeholder = t(settings.hasToken ? 'options.token.saved' : 'options.token.paste');
  renderSites();
}

async function onSave(e) {
  e.preventDefault();
  const server = normalize($('server').value);
  $('server-error').hidden = !!server;
  if (!server) {
    $('server-error').textContent = t('options.server.invalid');
    return;
  }
  const token = $('token').value.trim();
  if (!token && !settings.hasToken) {
    notice('error', t('options.token.missing'));
    return;
  }
  const granted = await requestServerPermission(server);
  if (!granted) {
    notice('error', t('options.perm.denied'));
    return;
  }
  $('save-server').disabled = true;
  const r = await send('settings.save', { serverUrl: server, token });
  $('save-server').disabled = false;
  if (!r.ok) return notice('error', r.error);
  await load(true);
  notice('ok', t('options.saved'));
}

async function onTest() {
  const server = normalize($('server').value);
  if (!server) {
    $('server-error').hidden = false;
    $('server-error').textContent = t('options.server.invalid');
    return;
  }
  const granted = await requestServerPermission(server);
  if (!granted) return notice('error', t('options.perm.deniedTest'));
  $('test').disabled = true;
  $('test').textContent = t('options.testing');
  const r = await send('settings.test', { serverUrl: server, token: $('token').value.trim() || undefined });
  $('test').disabled = false;
  $('test').textContent = t('options.test');
  if (!r.ok) return notice('error', t('options.testFailed', { error: r.error }));
  notice('ok', t('options.testOk', { who: r.me.display_name ? t('options.who', { name: r.me.display_name, email: r.me.email }) : r.me.email }));
}

async function renderSites() {
  const { running = {} } = await chrome.storage.session.get('running');
  const ul = $('sites');
  ul.replaceChildren();
  for (const a of syncSites()) {
    const cfg = (settings.sites || {})[a.id] || {};
    const enable = el('input', { type: 'checkbox', checked: !!cfg.enabled, 'aria-label': t('options.site.enableLabel', { site: a.name }) });
    enable.addEventListener('change', () => onToggleSite(a, enable));
    const auto = el('input', { type: 'checkbox', checked: !!cfg.auto, disabled: !cfg.enabled });
    auto.addEventListener('change', async () => {
      auto.disabled = true;
      await send('site.set', { id: a.id, auto: auto.checked });
      settings = (await send('settings.get')).settings;
      auto.disabled = false;
    });
    const run = running[a.id];
    ul.append(
      el('li', { class: 'site' },
        el('span', { class: 'site-name', text: a.name }),
        el('div', { class: 'site-ctrl' },
          el('label', { class: 'switch' }, enable, t('options.site.enable')),
          el('label', { class: 'switch' }, auto, t('sync.auto'))),
        el('span', { class: 'site-desc', text: t('options.site.desc', { hosts: a.permissions.map((p) => p.replace(/\/\*$/, '').replace('https://', '')).join(t('common.enumSep')) }) }),
        el('span', { class: 'site-status', text: run ? run.text || t('sync.running') : cfg.enabled ? syncSummary((settings.lastSync || {})[a.id]) : t('options.site.off') })),
    );
  }
}

function onToggleSite(a, box) {
  if (box.checked) {
    // 权限申请必须在用户点击里同步发起
    chrome.permissions.request({ origins: a.permissions }).then(async (ok) => {
      if (!ok) {
        box.checked = false;
        return;
      }
      await send('site.set', { id: a.id, enabled: true });
      settings = (await send('settings.get')).settings;
      renderSites();
    });
  } else {
    send('site.set', { id: a.id, enabled: false, auto: false }).then(async () => {
      // 停用后收回该站点的访问权限（各站点的权限互不重叠）
      await chrome.permissions.remove({ origins: a.permissions }).catch(() => false);
      settings = (await send('settings.get')).settings;
      renderSites();
    });
  }
}

chrome.storage.onChanged.addListener(async (changes) => {
  if (changes.running || changes.lastSync || changes.sites) {
    settings = (await send('settings.get')).settings;
    renderSites();
  }
});

// ---------- 界面语言：显式选择存在 storage.local（uiLang），弹窗、右键菜单、站点页面上的面板都跟着换 ----------

async function checkUpdate(force) {
  const btn = $('check-update');
  btn.disabled = true;
  $('update-status').textContent = t('update.checking');
  try { await showUpdate($('update-status'), force, true); }
  finally { btn.disabled = false; }
}
$('check-update').onclick = () => checkUpdate(true);

function renderLang() {
  void checkUpdate(false);
  I18n.applyDom(document);
  $('lang').value = I18n.preference || '';
  // 已显示的结果提示是旧语言，收起；按钮、占位、站点列表按新语言重画
  $('server-result').hidden = true;
  $('server-error').hidden = true;
  $('token').placeholder = t(settings.hasToken ? 'options.token.saved' : 'options.token.paste');
  renderSites();
}

$('lang').addEventListener('change', () => I18n.setPreference($('lang').value || null));
I18n.onChange(renderLang);

$('server-form').addEventListener('submit', onSave);
$('test').addEventListener('click', onTest);
I18n.init().then(() => {
  I18n.applyDom(document);
  $('lang').value = I18n.preference || '';
  load();
  void checkUpdate(false);
});
