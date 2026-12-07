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
          throw new Error('网络请求失败：请检查网络，或稍后再试');
        }
        if (r.status === 401 || r.status === 403) throw new Error(`站点拒绝访问（${r.status}）：请确认已登录`);
        if (!r.ok) throw new Error(`站点接口返回 ${r.status}`);
        try {
          return await r.json();
        } catch {
          throw new Error('站点接口返回的不是 JSON，可能改版或触发了验证');
        }
      },
      navigate(url, extra) {
        return { ...(extra || {}), navigate: url };
      },
    };
  }

  async function collect(job) {
    if (running) return { ok: false, error: '这个页面上已有同步在进行' };
    running = true;
    stopFlag = false;
    const warnings = [];
    const ctx = makeCtx(job, warnings);
    panel.open();
    panel.progress(job.state && job.state.phase ? '继续读取…' : '开始读取收藏…', null);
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
        <div class="card" hidden role="region" aria-label="同步到笔记">
          <div class="head"><span class="title">同步到笔记 · ${adapter.name}</span><button class="x" type="button" aria-label="收起">×</button></div>
          <div class="status" aria-live="polite"></div>
          <div class="body"></div>
          <div class="row"><button class="stop" type="button">停止</button></div>
        </div>
        <button class="fab" type="button">同步到笔记</button></div>`;
      (document.body || document.documentElement).appendChild(host);
      root.querySelector('.fab').addEventListener('click', () => {
        open();
        progress('正在准备…', null);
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
        const s = document.createElement('div');
        s.innerHTML = '已读取 <span class="count"></span> 条';
        s.querySelector('.count').textContent = String(count);
        b.appendChild(s);
      }
    }
    function stopping() {
      el('.status').textContent = '正在停止，已读到的条目仍会保存…';
      el('.stop').disabled = true;
    }
    function fail(text) {
      open();
      el('.status').textContent = '';
      el('.body').innerHTML = '<div class="err"></div>';
      el('.err').textContent = text;
      el('.stop').hidden = true;
      el('.fab').hidden = false;
      el('.fab').textContent = '重新同步';
    }
    function done(r) {
      open();
      el('.stop').hidden = true;
      el('.fab').hidden = false;
      el('.fab').textContent = '再次同步';
      if (!r || r.ok === false) return fail((r && r.error) || '同步失败');
      el('.status').textContent = r.stopped ? '已停止，已读到的条目已保存' : '同步完成';
      const amb = (r.conflicts || []).filter((c) => c.reason !== 'no_legacy_match');
      const unmatched = (r.conflicts || []).filter((c) => c.reason === 'no_legacy_match');
      const b = el('.body');
      b.innerHTML = '<div class="grid"></div>';
      const g = b.querySelector('.grid');
      const rows = [
        ['读取', r.read],
        ['新增', r.created],
        ['更新', r.updated],
        ['对上旧数据', r.matched_legacy],
        ['无变化', r.unchanged],
        ['标题重复，未对上', amb.length],
        ['没有对应的旧数据', unmatched.length],
        ['失败', (r.errors || []).length],
      ];
      for (const [k, v] of rows) {
        if (v == null || (v === 0 && !['读取', '新增', '更新'].includes(k))) continue;
        const a = document.createElement('span');
        a.textContent = k;
        const c = document.createElement('span');
        c.textContent = String(v);
        g.append(a, c);
      }
      // 「标题重复」需要用户处理，逐条列出；「没有对应的旧数据」是正常情况（新收藏），只列前几条
      const notes = [].concat(
        r.warnings || [],
        amb.slice(0, 20).map((c) => `「${c.title}」：${c.message}`),
        unmatched.slice(0, 3).map((c) => `「${c.title}」：${c.message}`),
        unmatched.length > 3 ? [`另有 ${unmatched.length - 3} 条新收藏同样没有对应的旧数据，已按新条目建`] : [],
        (r.errors || []).slice(0, 20).map((e) => e.message),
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
        a.textContent = '在笔记中查看';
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
    return { open, progress, stopping, done, fail, showFab };
  })();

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
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onReady, { once: true });
  else onReady();
})();
