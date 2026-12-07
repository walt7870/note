// 运行在页面主环境（MAIN world，document_start）：包装 fetch 与 XMLHttpRequest，
// 把站点网页自己发出的、路径命中下表的接口响应（JSON）复制一份，用 postMessage 交给扩展的页面脚本（content/agent.js）。
// 不修改请求、不发起新请求、不读写 Cookie；只在已启用同步的站点上注册。
(function () {
  'use strict';
  if (window.__noteClipperHooked) return;
  Object.defineProperty(window, '__noteClipperHooked', { value: true });

  // 各站点需要截获的接口路径（新增需要截获的适配器时在这里加一行，见 README「新增适配器」）
  const PATTERNS = {
    'www.xiaohongshu.com': [
      /\/api\/sns\/web\/v2\/note\/collect\/page/,
      /\/api\/sns\/web\/v1\/board\/user/,
      /\/api\/sns\/web\/v1\/board\/note/,
    ],
    'www.douyin.com': [
      /\/aweme\/v1\/web\/aweme\/listcollection/,
      /\/aweme\/v1\/web\/collects\/list/,
      /\/aweme\/v1\/web\/collects\/video\/list/,
    ],
  };
  const list = PATTERNS[location.hostname] || [];
  if (!list.length) return;
  const TAG = '__noteClipper';

  function matches(url) {
    try {
      const p = new URL(url, location.href).pathname;
      return list.some((re) => re.test(p));
    } catch {
      return false;
    }
  }

  function emit(url, status, data) {
    try {
      window.postMessage({ [TAG]: 'resp', url: String(url), status, data }, location.origin);
    } catch {
      /* 数据无法结构化克隆时放弃这一条 */
    }
  }

  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    const p = origFetch.apply(this, arguments);
    try {
      const url = typeof input === 'string' ? input : input && input.url;
      if (url && matches(url)) {
        p.then((res) => {
          res
            .clone()
            .json()
            .then((data) => emit(url, res.status, data))
            .catch(() => {});
        }).catch(() => {});
      }
    } catch {
      /* 不影响页面自身请求 */
    }
    return p;
  };

  const XO = XMLHttpRequest.prototype.open;
  const XS = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      this.__ncUrl = url;
    } catch {
      /* 忽略 */
    }
    return XO.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    try {
      if (this.__ncUrl && matches(this.__ncUrl)) {
        this.addEventListener('load', () => {
          try {
            let data = this.response;
            if (this.responseType === '' || this.responseType === 'text') data = JSON.parse(this.responseText);
            if (data && typeof data === 'object') emit(this.__ncUrl, this.status, data);
          } catch {
            /* 非 JSON 响应忽略 */
          }
        });
      }
    } catch {
      /* 忽略 */
    }
    return XS.apply(this, arguments);
  };

  // 读取页面全局状态（如小红书的 __INITIAL_STATE__ 里的当前用户），去掉循环引用后交回
  function safe(v, depth, seen) {
    if (v == null || typeof v !== 'object') return typeof v === 'function' ? undefined : v;
    if (depth > 6 || seen.has(v)) return undefined;
    seen.add(v);
    if ('_value' in v && !('user_id' in v)) return safe(v._value, depth + 1, seen); // Vue ref
    if (Array.isArray(v)) return v.slice(0, 200).map((x) => safe(x, depth + 1, seen));
    const o = {};
    for (const k of Object.keys(v).slice(0, 200)) {
      try {
        o[k] = safe(v[k], depth + 1, seen);
      } catch {
        /* getter 抛错时跳过 */
      }
    }
    return o;
  }
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || d[TAG] !== 'dump' || typeof d.path !== 'string') return;
    let v;
    try {
      v = d.path.split('.').reduce((o, k) => {
        if (o == null) return undefined;
        const x = o[k];
        return x && typeof x === 'object' && '_value' in x && !(k in {}) ? x._value ?? x : x;
      }, window);
      v = safe(v, 0, new WeakSet());
    } catch {
      v = undefined;
    }
    window.postMessage({ [TAG]: 'dumpResult', id: d.id, value: v }, location.origin);
  });
})();
