// 设置页：服务地址与令牌（令牌不回显）、测试连接、站点启用（按站点申请权限）与自动同步、上次同步结果。
/* global send, syncSummary, syncSites, el */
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
  $('token').placeholder = settings.hasToken ? '已保存（留空则不修改）' : '粘贴新建的令牌';
  renderSites();
}

async function onSave(e) {
  e.preventDefault();
  const server = normalize($('server').value);
  $('server-error').hidden = !!server;
  if (!server) {
    $('server-error').textContent = '请填写以 http:// 或 https:// 开头的地址';
    return;
  }
  const token = $('token').value.trim();
  if (!token && !settings.hasToken) {
    notice('error', '请填写个人 API 令牌');
    return;
  }
  const granted = await requestServerPermission(server);
  if (!granted) {
    notice('error', '没有获得访问该地址的权限，扩展连不上笔记服务。请再点一次「保存」并选择允许。');
    return;
  }
  $('save-server').disabled = true;
  const r = await send('settings.save', { serverUrl: server, token });
  $('save-server').disabled = false;
  if (!r.ok) return notice('error', r.error);
  await load(true);
  notice('ok', '已保存。可以点「测试连接」确认令牌可用。');
}

async function onTest() {
  const server = normalize($('server').value);
  if (!server) {
    $('server-error').hidden = false;
    $('server-error').textContent = '请填写以 http:// 或 https:// 开头的地址';
    return;
  }
  const granted = await requestServerPermission(server);
  if (!granted) return notice('error', '没有获得访问该地址的权限，无法测试。');
  $('test').disabled = true;
  $('test').textContent = '正在连接…';
  const r = await send('settings.test', { serverUrl: server, token: $('token').value.trim() || undefined });
  $('test').disabled = false;
  $('test').textContent = '测试连接';
  if (!r.ok) return notice('error', `连接失败：${r.error}`);
  notice('ok', `连接成功：${r.me.display_name ? r.me.display_name + '（' + r.me.email + '）' : r.me.email}`);
}

async function renderSites() {
  const { running = {} } = await chrome.storage.session.get('running');
  const ul = $('sites');
  ul.replaceChildren();
  for (const a of syncSites()) {
    const cfg = (settings.sites || {})[a.id] || {};
    const enable = el('input', { type: 'checkbox', checked: !!cfg.enabled, 'aria-label': `启用${a.name}同步` });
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
          el('label', { class: 'switch' }, enable, '启用'),
          el('label', { class: 'switch' }, auto, '打开网站时自动同步')),
        el('span', { class: 'site-desc', text: `同步到知识库「${a.sync.space}」，需要访问 ${a.permissions.map((p) => p.replace(/\/\*$/, '').replace('https://', '')).join('、')}` }),
        el('span', { class: 'site-status', text: run ? run.text || '同步中…' : cfg.enabled ? syncSummary((settings.lastSync || {})[a.id]) : '未启用' })),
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

$('server-form').addEventListener('submit', onSave);
$('test').addEventListener('click', onTest);
load();
