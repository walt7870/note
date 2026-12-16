// 站点同步的页面端（ISOLATED world，document_start，只注册在已启用同步的站点上）。
// - 收下 content/hook.js 截获的接口响应；
// - 按 service worker 的指令执行适配器的 sync.collect(ctx)，把进度和结果交回；
// - 在适配器指定的页面上显示「同步到笔记」悬浮按钮和进度面板。
// 同步本身由 service worker 驱动（见 lib/sync.js），这里不直接访问笔记服务。
(function () {
  'use strict';
  if (globalThis.__noteClipperAgent) return;
  globalThis.__noteClipperAgent = true;

  const NC = NoteClipper;
  const I18n = NoteClipperI18n;
  const { t } = I18n;
  I18n.init(); // 读设置页里的显式语言选择，读到前先用浏览器语言
  const adapter = NC.list().find((a) => a.sync && (a.hosts || []).some((d) => NC.hostMatches(location.hostname, d)));
  if (!adapter) return;
  const TAG = '__noteClipper';
  const instance = Math.random().toString(36).slice(2);
  const captured = [];
  let seq = 0;
  let stopFlag = false;
  let running = false;
  const pendingDumps = new Map();

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || typeof e.data !== 'object') return;
    const d = e.data;
    if (d[TAG] === 'resp' && typeof d.url === 'string') {
      let path = '';
      try {
        path = new URL(d.url, location.href).pathname;
      } catch {
        return;
      }
      captured.push({ seq: ++seq, url: d.url, path, status: d.status, data: d.data, at: Date.now() });
      if (captured.length > 400) captured.splice(0, captured.length - 400);
    } else if (d[TAG] === 'dumpResult' && pendingDumps.has(d.id)) {
      pendingDumps.get(d.id)(d.value);
      pendingDumps.delete(d.id);
    }
  });

  function send(msg) {
    try {
      return chrome.runtime.sendMessage(msg).catch(() => undefined);
    } catch {
      // 扩展被重新加载后，旧页面里的脚本已失效
      return Promise.resolve(undefined);
    }
  }

  // ---------- 同步执行环境 ----------

  function makeCtx(job, warnings) {
    return {
      job: { ...job, knownIds: new Set(job.knownIds || []) },
      state: job.state || {},
      captured(re) {
        return captured.filter((c) => re.test(c.path));
      },
      seq() {
        return seq;
      },
      async global(path) {
        const id = Math.random().toString(36).slice(2);
        return new Promise((resolve) => {
          pendingDumps.set(id, resolve);
          window.postMessage({ [TAG]: 'dump', id, path }, location.origin);
          setTimeout(() => {
            if (pendingDumps.has(id)) {
              pendingDumps.delete(id);
              resolve(undefined);
            }
          }, 1500);
        });
      },
      progress(text, count) {
        panel.progress(text, count);
        send({ type: 'sync.progress', adapterId: adapter.id, text, count });
      },
      warn(text) {
        if (!warnings.includes(text)) warnings.push(text);
      },
      stopped() {
        return stopFlag;
      },
      sleep: NC.sleep,
      jitter: () => NC.jitter(800, 2000),
      scrollToBottom() {
        window.scrollTo(0, document.documentElement.scrollHeight);
        // 有些站点在内部容器里滚动：同时滚动页面上最高的可滚动容器
        let best = null;
        for (const el of document.querySelectorAll('div, main, section')) {
          if (el.scrollHeight > el.clientHeight + 200 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) {
            if (!best || el.scrollHeight > best.scrollHeight) best = el;
          }
        }
        if (best) best.scrollTop = best.scrollHeight;
      },
      clickText(selector, text, exact) {
        const els = Array.from(document.querySelectorAll(selector)).filter((el) => {
          const t = (el.textContent || '').trim();
          return exact ? t === text : t.includes(text) && t.length <= text.length + 12;
        });
        const el = els.find((x) => x.offsetParent !== null) || els[0];
        if (!el) return false;
        el.click();
        return true;
      },
      async fetchJson(url) {
        let r;
        try {
          r = await fetch(url, { credentials: 'include' });
        } catch {
          throw new Error(t('sync.err.network'));
        }
        if (r.status === 401 || r.status === 403) throw new Error(t('sync.err.siteDenied', { status: String(r.status) }));
        if (!r.ok) throw new Error(t('sync.err.siteStatus', { status: String(r.status) }));
        try {
          return await r.json();
        } catch {
          throw new Error(t('sync.err.notJson'));
        }
      },
      navigate(url, extra) {
        return { ...(extra || {}), navigate: url };
      },
    };
  }

  async function collect(job) {
    if (running) return { ok: false, error: t('sync.err.pageBusy') };
    running = true;
    stopFlag = false;
    const warnings = [];
    const ctx = makeCtx(job, warnings);
    panel.open();
    panel.progress(t(job.state && job.state.phase ? 'panel.continue' : 'panel.start'), null);
    try {
      const r = (await adapter.sync.collect(ctx)) || {};
      return { ok: true, ...r, state: ctx.state, warnings, stopped: stopFlag };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e), state: ctx.state, warnings, stopped: stopFlag };
    } finally {
      running = false;
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || !msg || typeof msg !== 'object') return false;
    switch (msg.type) {
      case 'agent.ping':
        sendResponse({ ok: true, instance, href: location.href, adapterId: adapter.id, ready: document.readyState !== 'loading' });
        return false;
      case 'sync.collect':
        collect(msg.job).then(sendResponse);
        return true;
      case 'sync.stop':
        stopFlag = true;
        panel.stopping();
        sendResponse({ ok: true });
        return false;
      case 'sync.status':
        panel.open();
        panel.progress(msg.text, msg.count ?? null);
        sendResponse({ ok: true });
        return false;
      case 'sync.done':
        panel.done(msg.result);
        sendResponse({ ok: true });
        return false;
      default:
        return false;
    }
  });

  // ---------- 悬浮按钮与进度面板（Shadow DOM，样式与页面隔离） ----------

  const panel = (() => {
    let host = null;
    let root = null;
    const CSS = `
      :host { all: initial; }
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif; }
      .wrap { position: fixed; right: 20px; bottom: 24px; z-index: 2147483646; display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
      button { font-size: 13px; line-height: 20px; border-radius: 8px; padding: 6px 12px; cursor: pointer; border: 1px solid #d0d4d9; background: #fff; color: #17191c; }
      button:focus-visible { outline: 2px solid #0b7363; outline-offset: 2px; }
      .fab { background: #0b7363; border-color: #0b7363; color: #fff; font-weight: 600; box-shadow: 0 4px 14px rgba(0,0,0,.18); padding: 8px 14px; }
      .fab:hover { background: #095f52; }
      .card { width: 300px; background: #fff; color: #17191c; border: 1px solid #e5e7ea; border-radius: 10px; box-shadow: 0 8px 28px rgba(0,0,0,.16); padding: 14px; font-size: 13px; line-height: 1.55; }
      .head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
      .title { font-weight: 600; font-size: 14px; }
      .x { border: none; background: transparent; padding: 2px 6px; color: #626872; font-size: 16px; }
      .status { color: #484d55; min-height: 20px; overflow-wrap: anywhere; }
      .count { font-variant-numeric: tabular-nums; color: #0b7363; font-weight: 600; }
      .row { display: flex; gap: 8px; margin-top: 10px; }
      .grid { display: grid; grid-template-columns: 1fr auto; gap: 2px 12px; margin-top: 6px; font-variant-numeric: tabular-nums; }
      .warn { color: #8a5a00; margin-top: 8px; }
      .err { color: #c4372c; margin-top: 4px; overflow-wrap: anywhere; }
      ul { margin: 6px 0 0; padding-left: 18px; max-height: 120px; overflow: auto; }
      a { color: #0b7363; }
      @media (prefers-color-scheme: dark) {
        .card, button { background: #1b1d21; color: #e8eaed; border-color: #2b2f35; }
        .status { color: #b0b5bd; } .count, a { color: #3cc0a5; }
        .fab { background: #3cc0a5; border-color: #3cc0a5; color: #04241d; }
      }
    `;
    function ensure() {
      if (host && host.isConnected) return;
      host = document.createElement('div');
      host.id = 'note-clipper-sync';
      root = host.attachShadow({ mode: 'open' });
      root.innerHTML = `<style>${CSS}</style><div class="wrap">
        <div class="card" hidden role="region">
          <div class="head"><span class="title"></span><button class="x" type="button">×</button></div>
          <div class="status" aria-live="polite"></div>
          <div class="body"></div>
          <div class="row"><button class="stop" type="button"></button></div>
        </div>
        <button class="fab" type="button"></button></div>`;
      relabel();
      (document.body || document.documentElement).appendChild(host);
      root.querySelector('.fab').addEventListener('click', () => {
        open();
        progress(t('panel.preparing'), null);
        send({ type: 'sync.start', adapterId: adapter.id }).then((r) => {
          if (r && r.ok === false) fail(r.error);
        });
      });
      root.querySelector('.x').addEventListener('click', () => {
        root.querySelector('.card').hidden = true;
      });
      root.querySelector('.stop').addEventListener('click', () => {
        send({ type: 'sync.stop', adapterId: adapter.id });
        stopping();
      });
    }
    let fabKey = 'panel.fab';
    /** 固定文字按当前语言填写（创建时与切换语言后）。进度、结果文字由下一次更新带来。 */
    function relabel() {
      if (!root) return;
      root.querySelector('.card').setAttribute('aria-label', t('panel.region'));
      root.querySelector('.title').textContent = t('panel.title', { site: adapter.name });
      root.querySelector('.x').setAttribute('aria-label', t('panel.collapse'));
      root.querySelector('.stop').textContent = t('common.stop');
      root.querySelector('.fab').textContent = t(fabKey);
    }
    function setFab(key) {
      fabKey = key;
      root.querySelector('.fab').textContent = t(key);
    }
    function el(sel) {
      ensure();
      return root.querySelector(sel);
    }
    function open() {
      el('.card').hidden = false;
      el('.fab').hidden = true;
      el('.stop').hidden = false;
      el('.stop').disabled = false;
    }
    function progress(text, count) {
      open();
      el('.status').textContent = text || '';
      const b = el('.body');
      b.textContent = '';
      if (count != null) {
        // 「已读取 {count} 条」：数字单独加粗，文案整句来自语言包
        const s = document.createElement('div');
        const [before, after = ''] = t('panel.readCount').split('{count}');
        const c = document.createElement('span');
        c.className = 'count';
        c.textContent = I18n.fmtNumber(count);
        s.append(before, c, after);
        b.appendChild(s);
      }
    }
    function stopping() {
      el('.status').textContent = t('panel.stopping');
      el('.stop').disabled = true;
    }
    function fail(text) {
      open();
      el('.status').textContent = '';
      el('.body').innerHTML = '<div class="err"></div>';
      el('.err').textContent = text;
      el('.stop').hidden = true;
      el('.fab').hidden = false;
      setFab('panel.retry');
    }
    function done(r) {
      open();
      el('.stop').hidden = true;
      el('.fab').hidden = false;
      setFab('panel.again');
      if (!r || r.ok === false) return fail((r && r.error) || t('panel.failed'));
      el('.status').textContent = t(r.stopped ? 'panel.stopped' : 'panel.done');
      const amb = (r.conflicts || []).filter((c) => c.reason !== 'no_legacy_match');
      const unmatched = (r.conflicts || []).filter((c) => c.reason === 'no_legacy_match');
      const b = el('.body');
      b.innerHTML = '<div class="grid"></div>';
      const g = b.querySelector('.grid');
      // [行, 数量, 为 0 时也显示]
      const rows = [
        ['read', r.read, true],
        ['created', r.created, true],
        ['updated', r.updated, true],
        ['matched', r.matched_legacy],
        ['unchanged', r.unchanged],
        ['ambiguous', amb.length],
        ['unmatched', unmatched.length],
        ['failed', (r.errors || []).length],
      ];
      for (const [k, v, always] of rows) {
        if (v == null || (v === 0 && !always)) continue;
        const a = document.createElement('span');
        a.textContent = t('panel.row.' + k);
        const c = document.createElement('span');
        c.textContent = I18n.fmtNumber(v);
        g.append(a, c);
      }
      // 「标题重复」需要用户处理，逐条列出；「没有对应的旧数据」是正常情况（新收藏），只列前几条
      const notes = [].concat(
        r.warnings || [],
        amb.slice(0, 20).map(conflictLine),
        unmatched.slice(0, 3).map(conflictLine),
        unmatched.length > 3 ? [t('panel.moreUnmatched', { count: unmatched.length - 3 })] : [],
        (r.errors || []).slice(0, 20).map(itemError),
      );
      if (notes.length) {
        const ul = document.createElement('ul');
        ul.className = 'warn';
        for (const n of notes) {
          const li = document.createElement('li');
          li.textContent = n;
          ul.appendChild(li);
        }
        b.appendChild(ul);
      }
      if (r.space_url) {
        const a = document.createElement('a');
        a.href = r.space_url;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = t('panel.view');
        const p = document.createElement('div');
        p.style.marginTop = '8px';
        p.appendChild(a);
        b.appendChild(p);
      }
    }
    function showFab(show) {
      if (!show && !host) return;
      ensure();
      const card = root.querySelector('.card');
      root.querySelector('.fab').hidden = !show && card.hidden ? true : !card.hidden;
      if (!show && card.hidden) host.style.display = 'none';
      else host.style.display = '';
    }
    return { open, progress, stopping, done, fail, showFab, relabel };
  })();

  /** 服务端给的冲突说明：语言与界面不一致时（旧版服务端只回中文）按 reason 换成语言包里的说法。 */
  function conflictLine(c) {
    const key = 'sync.conflict.' + c.reason;
    const message = I18n.usable(c.message) ? c.message : I18n.has(key) ? t(key) : c.reason;
    return t('sync.conflictLine', { title: c.title, message });
  }

  function itemError(e) {
    return I18n.usable(e.message) ? e.message : t('sync.itemError', { code: e.code || '' });
  }

  I18n.onChange(() => panel.relabel());

  // 单页应用切换路由时，按适配器规则显示或隐藏悬浮按钮
  let lastHref = '';
  function checkButton() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    try {
      panel.showFab(!!adapter.sync.buttonOn(location));
    } catch {
      /* 忽略 */
    }
  }

  function onReady() {
    checkButton();
    setInterval(checkButton, 1000);
    send({ type: 'agent.ready', adapterId: adapter.id, instance, href: location.href });
  }
  // 先读到界面语言（设置页里的显式选择）再显示按钮
  const start = () => I18n.init().then(onReady, onReady);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
