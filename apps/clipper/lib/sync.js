// service worker：站点收藏同步的执行器。
//
// runSync(adapterId, opts) 是唯一入口：手动（悬浮按钮、弹窗「立即同步」）、打开站点时的自动增量同步，
// 以及以后服务端下发的定时任务，都调用它。它不依赖任何界面：
//   1. 找到或在后台打开一个站点标签页，等页面端（content/agent.js）就绪；
//   2. 让页面端执行适配器的 sync.collect(ctx)，按需跳转页面（如逐个打开专辑），直到读完；
//   3. 把条目按 200 条一批 POST /import/collection，汇总结果；
//   4. 记下结果、已同步的 id（增量用），返回结构化结果 {ok, created, updated, matched_legacy, unchanged, conflicts, errors, ...}。
/* global NoteClipper, NoteClipperApi, NoteClipperFiles, NoteClipperI18n */
(function (g) {
  'use strict';
  const { api, getSettings, patchSettings, webUrl, normalizeServer } = NoteClipperApi;
  const NC = NoteClipper;
  const { t } = NoteClipperI18n;

  const BATCH = 200;
  const DEFAULT_LIMIT = 1000;
  const AUTO_INTERVAL_MS = 6 * 3600 * 1000; // 自动同步最短间隔
  const ALBUM_INTERVAL_MS = 24 * 3600 * 1000; // 自动同步时专辑每天最多全量读一次
  const MAX_KNOWN = 20000;
  const jobs = new Map(); // adapterId → 运行中的任务
  // worker 每次（重新）启动时内存里没有任务：storage.session 里残留的「运行中」标记都是上一次被中断的，清掉，
  // 否则弹窗会一直显示「同步中」。只在 service worker 里做（弹窗、设置页也会加载本文件以外的脚本，不加载本文件）。
  if (typeof ServiceWorkerGlobalScope !== 'undefined' && self instanceof ServiceWorkerGlobalScope) {
    chrome.storage.session.remove('running').catch(() => {});
  }

  function now() {
    return Date.now();
  }

  async function setRunning(adapterId, info) {
    const { running = {} } = await chrome.storage.session.get('running');
    if (info) running[adapterId] = info;
    else delete running[adapterId];
    await chrome.storage.session.set({ running });
  }

  async function hasPermissions(adapter) {
    return chrome.permissions.contains({ origins: adapter.permissions || [] });
  }

  // ---------- 页面端就绪与通信 ----------

  async function ping(tabId) {
    try {
      return await chrome.tabs.sendMessage(tabId, { type: 'agent.ping' });
    } catch {
      return null;
    }
  }

  /** 等标签页里出现一个新的页面端实例（与 notInstance 不同），超时抛错。 */
  async function waitAgent(tabId, notInstance, timeoutMs = 30000) {
    const start = now();
    const until = start + timeoutMs;
    let reloaded = false;
    while (now() < until) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab) throw new Error(t('sync.err.tabClosed'));
      if (tab.status === 'complete') {
        const r = await ping(tabId);
        if (r && r.ok && r.instance !== notInstance && r.ready) return r;
        // 页面在启用同步之前就打开了，没有页面端：刷新一次
        if (!r && !reloaded && now() - start > 5000) {
          reloaded = true;
          await chrome.tabs.reload(tabId);
        }
      }
      await NC.sleep(400);
    }
    throw new Error(t('sync.err.noAgent'));
  }

  function mergeAlbums(acc, albums) {
    for (const [name, ids] of Object.entries(albums || {})) {
      const list = acc.get(name) || [];
      for (const id of ids) if (!list.includes(id)) list.push(id);
      acc.set(name, list);
    }
  }

  async function findTab(adapter) {
    const tabs = await chrome.tabs.query({ url: adapter.sync.tabMatch });
    return tabs.find((t) => !t.discarded) || null;
  }

  /**
   * 执行一次同步。
   * opts: {trigger: 'manual'|'auto'|'schedule', mode: 'full'|'incremental', tabId?, limit?, background?}
   * 返回结构化结果（见文件头）；失败时 {ok:false, error}。同一站点同一时间只跑一个任务。
   */
  async function runSync(adapterId, opts = {}) {
    const adapter = NC.get(adapterId);
    if (!adapter || !adapter.sync) return { ok: false, error: t('sync.err.unsupported') };
    if (jobs.has(adapterId)) return { ok: false, error: t('sync.err.busy') };
    const trigger = opts.trigger || 'manual';
    const mode = opts.mode || (trigger === 'manual' ? 'full' : 'incremental');
    const job = { adapterId, stop: false, tabId: null };
    jobs.set(adapterId, job);
    const startedAt = now();
    const settings = await getSettings();
    const status = async (text, count) => {
      await setRunning(adapterId, { text, count: count ?? null, startedAt, trigger });
      if (job.tabId != null) chrome.tabs.sendMessage(job.tabId, { type: 'sync.status', text, count }).catch(() => {});
    };
    let ownTab = false;
    let out;
    try {
      if (!settings.token) throw new Error(t('error.noToken'));
      if (!(await hasPermissions(adapter))) throw new Error(t('sync.err.noPermission', { site: adapter.name }));
      const readAlbums = mode === 'full' || now() - ((settings.albumsReadAt || {})[adapterId] || 0) > ALBUM_INTERVAL_MS;
      const knownIds = mode === 'incremental' ? (settings.knownIds || {})[adapterId] || [] : [];

      // 1. 标签页
      let tabId = opts.tabId;
      if (tabId == null) {
        const t = await findTab(adapter);
        if (t && !opts.background) tabId = t.id;
      }
      if (tabId == null) {
        const t = await chrome.tabs.create({ url: adapter.sync.startUrl, active: !opts.background && trigger === 'manual' });
        tabId = t.id;
        ownTab = true;
      }
      job.tabId = tabId;
      await status(t('sync.status.opening'));

      // 2. 读取
      const items = new Map();
      const albums = new Map();
      let albumsComplete = false;
      const warnings = [];
      let state = {};
      let instance = null;
      let stopped = false;
      for (let step = 0; step < 200; step++) {
        const agent = await waitAgent(tabId, instance);
        instance = agent.instance;
        const r = await chrome.tabs.sendMessage(tabId, {
          type: 'sync.collect',
          job: { mode, incremental: mode === 'incremental', trigger, limit: opts.limit || DEFAULT_LIMIT, readAlbums, knownIds, state },
        });
        if (!r) throw new Error(t('sync.err.noResult'));
        for (const w of r.warnings || []) if (!warnings.includes(w)) warnings.push(w);
        for (const it of r.items || []) if (it && it.item_id && !items.has(it.item_id)) items.set(it.item_id, it);
        mergeAlbums(albums, r.albums);
        stopped = stopped || !!r.stopped || job.stop;
        if (!r.ok) {
          if (!items.size) throw new Error(r.error);
          warnings.push(t('sync.warn.interrupted', { error: r.error, count: items.size }));
          break;
        }
        state = r.state || {};
        if (r.albumsComplete) albumsComplete = true;
        if (!r.navigate || stopped) break;
        await chrome.tabs.update(tabId, { url: r.navigate });
        await NC.sleep(300);
      }
      if (!items.size) {
        out = { ok: true, read: 0, created: 0, updated: 0, matched_legacy: 0, unchanged: 0, conflicts: [], errors: [], warnings, stopped };
      } else {
        // 3. 专辑：读全了才给「不在任何专辑」的条目写空列表；没读或没读全时不带，服务端不改动已有目录
        const list = Array.from(items.values()).map((it) => {
          const names = [];
          for (const [name, ids] of albums) if (ids.includes(it.item_id)) names.push(name);
          const item = { ...it };
          if (names.length) item.albums = names;
          else if (albumsComplete) item.albums = [];
          else delete item.albums;
          return item;
        });
        const total = { ok: true, read: list.length, created: 0, updated: 0, matched_legacy: 0, unchanged: 0, conflicts: [], errors: [], warnings, stopped, space_id: null, legacy_remaining: 0 };
        for (let i = 0; i < list.length; i += BATCH) {
          await status(t('sync.status.saving', { done: Math.min(i + BATCH, list.length), total: list.length }), list.length);
          const { data } = await api('/import/collection', { json: { app: adapter.app, items: list.slice(i, i + BATCH) } });
          for (const k of ['created', 'updated', 'matched_legacy', 'unchanged']) total[k] += data[k] || 0;
          total.conflicts.push(...(data.conflicts || []));
          total.errors.push(...(data.errors || []));
          total.space_id = data.space_id || total.space_id;
          total.legacy_remaining = data.legacy_remaining || 0;
        }
        out = total;
        // 4. 记下已同步的 id
        const failed = new Set(total.errors.map((e) => e.item_id).filter(Boolean));
        const fresh = await getSettings();
        const known = new Set((fresh.knownIds || {})[adapterId] || []);
        for (const it of list) if (!failed.has(it.item_id)) known.add(it.item_id);
        const patch = { knownIds: { ...(fresh.knownIds || {}), [adapterId]: Array.from(known).slice(-MAX_KNOWN) } };
        if (albumsComplete) patch.albumsReadAt = { ...(fresh.albumsReadAt || {}), [adapterId]: now() };
        await patchSettings(patch);
      }
      if (out.ok) out.space_url = webUrl(normalizeServer(settings.serverUrl), out.space_id ? `space/${out.space_id}` : "inbox");
    } catch (e) {
      out = { ok: false, error: e && e.message ? e.message : String(e) };
    } finally {
      jobs.delete(adapterId);
      await setRunning(adapterId, null);
    }
    out.at = new Date().toISOString();
    out.trigger = trigger;
    out.mode = mode;
    const fresh = await getSettings();
    await patchSettings({ lastSync: { ...(fresh.lastSync || {}), [adapterId]: summarize(out) } });
    if (job.tabId != null) {
      chrome.tabs.sendMessage(job.tabId, { type: 'sync.done', result: out }).catch(() => {});
      if (ownTab && trigger !== 'manual') chrome.tabs.remove(job.tabId).catch(() => {});
    }
    return out;
  }

  /** 存进设置的摘要（冲突与错误只留前 50 条）。 */
  function summarize(r) {
    const sorted = (r.conflicts || []).slice().sort((a, b) => (a.reason === 'no_legacy_match') - (b.reason === 'no_legacy_match'));
    return { ...r, conflicts: sorted.slice(0, 50), errors: (r.errors || []).slice(0, 50), conflict_count: (r.conflicts || []).filter((c) => c.reason !== 'no_legacy_match').length, unmatched_count: (r.conflicts || []).filter((c) => c.reason === 'no_legacy_match').length, error_count: (r.errors || []).length };
  }

  async function stopSync(adapterId) {
    const job = jobs.get(adapterId);
    if (!job) return { ok: false, error: t('sync.err.notRunning') };
    job.stop = true;
    if (job.tabId != null) await chrome.tabs.sendMessage(job.tabId, { type: 'sync.stop' }).catch(() => {});
    return { ok: true };
  }

  /** 打开站点页面时的自动增量同步（站点已启用且打开了自动同步，距上次超过间隔）。 */
  async function maybeAuto(adapterId, tabId) {
    const adapter = NC.get(adapterId);
    if (!adapter || !adapter.sync || jobs.has(adapterId)) return;
    const s = await getSettings();
    const site = (s.sites || {})[adapterId] || {};
    if (!site.enabled || !site.auto || !s.token) return;
    const last = (s.lastSync || {})[adapterId];
    if (last && now() - Date.parse(last.at) < AUTO_INTERVAL_MS) return;
    // 需要跳转页面的站点在后台另开标签页，不打断用户正在看的页面；只读接口的站点直接在当前页执行
    const opts = adapter.sync.navigates ? { trigger: 'auto', mode: 'incremental', background: true } : { trigger: 'auto', mode: 'incremental', tabId };
    runSync(adapterId, opts);
  }

  // ---------- 站点启用：注册页面端脚本 ----------

  function scriptIds(id) {
    return [`hook-${id}`, `agent-${id}`];
  }

  async function registerSite(adapterId) {
    const adapter = NC.get(adapterId);
    if (!adapter || !adapter.sync) return;
    await unregisterSite(adapterId);
    const matches = adapter.permissions;
    const scripts = [
      {
        id: `agent-${adapterId}`,
        matches,
        js: [...NoteClipperFiles.i18n, 'lib/registry.js', NoteClipperFiles.adapterFile(adapterId), 'content/agent.js'],
        runAt: 'document_start',
        persistAcrossSessions: true,
      },
    ];
    if (adapter.sync.hook) {
      scripts.unshift({ id: `hook-${adapterId}`, matches, js: ['content/hook.js'], runAt: 'document_start', world: 'MAIN', persistAcrossSessions: true });
    }
    await chrome.scripting.registerContentScripts(scripts);
  }

  async function unregisterSite(adapterId) {
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: scriptIds(adapterId) });
    if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: existing.map((s) => s.id) });
  }

  /** 启动与安装时对齐：已启用且仍有权限的站点注册脚本，权限被收回的站点停用。 */
  async function reconcile() {
    const s = await getSettings();
    const sites = { ...(s.sites || {}) };
    for (const a of NC.list().filter((x) => x.sync)) {
      const cfg = sites[a.id] || {};
      if (cfg.enabled && (await hasPermissions(a))) await registerSite(a.id);
      else {
        await unregisterSite(a.id);
        if (cfg.enabled) sites[a.id] = { ...cfg, enabled: false };
      }
    }
    await patchSettings({ sites });
  }

  g.NoteClipperSync = { runSync, stopSync, maybeAuto, registerSite, unregisterSite, reconcile, hasPermissions };
})(self);
