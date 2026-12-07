// 弹窗与设置页共用：与 service worker 通信、时间与结果文案。
/* exported send, timeAgo, syncSummary, syncSites, el */
'use strict';

async function send(type, payload = {}) {
  try {
    const r = await chrome.runtime.sendMessage({ type, ...payload });
    return r || { ok: false, error: '扩展后台没有响应，请重新打开' };
  } catch (e) {
    return { ok: false, error: '扩展后台没有响应，请重新打开' };
  }
}

function timeAgo(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 上次同步结果的一行摘要。 */
function syncSummary(r) {
  if (!r) return '还没有同步过';
  const when = timeAgo(r.at) + (r.trigger === 'auto' ? '（自动）' : '');
  if (!r.ok) return `${when}同步失败：${r.error}`;
  const parts = [`读取 ${r.read || 0} 条`, `新增 ${r.created || 0}`, `更新 ${r.updated || 0}`];
  if (r.matched_legacy) parts.push(`对上旧数据 ${r.matched_legacy}`);
  if (r.conflict_count) parts.push(`标题重复未对上 ${r.conflict_count}`);
  if (r.error_count) parts.push(`失败 ${r.error_count}`);
  return `${when}${r.stopped ? '已停止，' : ''}${parts.join('，')}`;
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
