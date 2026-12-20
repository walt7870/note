// 弹窗与设置页共用：与 service worker 通信、界面语言、时间与结果文案。
/* global NoteClipperI18n */
/* exported send, t, timeAgo, syncSummary, syncSites, conflictLine, el */
'use strict';

const I18n = NoteClipperI18n;
const t = I18n.t;

async function send(type, payload = {}) {
  try {
    const r = await chrome.runtime.sendMessage({ type, ...payload });
    return r || { ok: false, error: t('common.noResponse') };
  } catch (e) {
    return { ok: false, error: t('common.noResponse') };
  }
}

function timeAgo(iso) {
  return I18n.timeAgo(iso);
}

/** 上次同步结果的一行摘要。 */
function syncSummary(r) {
  if (!r) return t('sync.summary.never');
  const when = t(r.trigger === 'auto' ? 'sync.summary.whenAuto' : 'sync.summary.when', { time: timeAgo(r.at) });
  if (!r.ok) return t('sync.summary.failed', { when, error: r.error });
  const parts = [t('sync.summary.read', { count: r.read || 0 }), t('sync.summary.created', { count: r.created || 0 }), t('sync.summary.updated', { count: r.updated || 0 })];
  if (r.matched_legacy) parts.push(t('sync.summary.matched', { count: r.matched_legacy }));
  if (r.conflict_count) parts.push(t('sync.summary.conflicts', { count: r.conflict_count }));
  if (r.error_count) parts.push(t('sync.summary.errors', { count: r.error_count }));
  return t(r.stopped ? 'sync.summary.lineStopped' : 'sync.summary.line', { when, parts: I18n.list(parts) });
}

/** 同步结果里的一条冲突：服务端说明与界面语言不一致时（旧版服务端只回中文）按 reason 换成语言包里的说法。 */
function conflictLine(c) {
  const key = 'sync.conflict.' + c.reason;
  const message = I18n.usable(c.message) ? c.message : I18n.has(key) ? t(key) : c.reason;
  return t('sync.conflictLine', { title: c.title, message });
}

function syncSites() {
  return NoteClipper.list().filter((a) => a.capabilities && a.capabilities.sync);
}

/** 简单的元素工厂：el('div', {class: 'x', text: '...'}, child...) */
function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'text') e.textContent = v;
    else if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c != null) e.append(c);
  return e;
}

// 先按浏览器语言填好文字，读到设置里的显式选择后若不同再刷新一次
I18n.applyDom(document);

async function showUpdate(box, manual = false, settingsPage = false) {
  const r = await send('update.check', { force: manual });
  if (!settingsPage && !r.available) return;
  const current = chrome.runtime.getManifest().version;
  box.hidden = false;
  box.textContent = r.available ? t('popup.update.available', { latest: r.latest, current })
    : t(r.ok ? 'update.latest' : 'update.failed', { current });
  if (r.available) {
    box.append(' ', el('a', { href: r.href, target: '_blank', rel: 'noopener noreferrer', text: t('popup.update.download') }));
    box.append(el('div', { class: 'muted small', text: t('popup.update.howto') }));
  }
}
