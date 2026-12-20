// Update metadata only. The unpacked extension never downloads or executes remote code.
(function (g) {
  'use strict';
  const base = 'https://www.niuwancheng.cn/note/download/';
  const cacheKey = 'clipperRelease';
  const current = chrome.runtime.getManifest().version;
  const alarm = 'clipper-release';
  const interval = 6 * 3600 * 1000;
  let pending;

  function newer(a, b) {
    const x = a.split('.').map(Number);
    const y = b.split('.').map(Number);
    for (let i = 0; i < 4; i++) {
      if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    }
    return false;
  }

  function release(m) {
    const latest = m?.extension?.version ?? m?.version;
    if (typeof latest !== 'string' || !/^\d+(?:\.\d+){1,3}$/.test(latest) ||
        latest.split('.').some(n => Number(n) > 65535) ||
        m.extension?.file !== 'note-clipper-' + latest + '.zip') throw Error('invalid release');
    return { version: latest, file: m.extension.file };
  }

  async function read(force) {
    const cached = (await chrome.storage.local.get(cacheKey))[cacheKey];
    let item;
    if (!force && cached && Date.now() >= cached.at && Date.now() - cached.at < interval) {
      item = release({ extension: cached });
    } else {
      const res = await fetch(base + 'manifest.json', {
        credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw Error('update unavailable');
      item = release(await res.json());
      await chrome.storage.local.set({ [cacheKey]: { ...item, at: Date.now() } });
    }
    const available = newer(item.version, current);
    await chrome.action.setBadgeText({ text: available ? '↑' : '' });
    return { ok: true, available, current, latest: item.version, href: base + item.file };
  }

  function check(force = false) {
    if (!pending) pending = read(force).catch(() => ({ ok: false, current })).finally(() => { pending = null; });
    return pending;
  }

  async function schedule() {
    if (!(await chrome.alarms.get(alarm))) await chrome.alarms.create(alarm, { periodInMinutes: 360 });
    await check();
  }
  chrome.alarms.onAlarm.addListener(a => { if (a.name === alarm) void check(true); });
  chrome.runtime.onInstalled.addListener(() => void schedule());
  chrome.runtime.onStartup.addListener(() => void schedule());
  g.NoteClipperUpdate = { check, newer, release };
})(globalThis);
