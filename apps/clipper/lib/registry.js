// 站点适配器注册表与共用工具。service worker（importScripts）和注入页面的脚本都会加载本文件，
// 因此只用两边都有的 API（不碰 document、chrome.*）。
(function (g) {
  'use strict';
  if (g.NoteClipper && g.NoteClipper.__ready) return;

  const adapters = [];

  /**
   * 适配器定义（字段说明见 README「新增适配器」）：
   * {
   *   id, name, app,                 // app 为服务端 source.app 的取值
   *   hosts: ['xiaohongshu.com'],    // 匹配的域名（含子域名）
   *   permissions: ['https://www.xiaohongshu.com/*'], // 启用站点同步时申请的 optional_host_permissions
   *   capabilities: { clip: true, extract: 'article' | 'video' | 'post' | false, images: bool, sync: bool },
   *   clip: { extract(doc, loc) },   // 单页收藏的字段映射（在页面里运行）
   *   sync: { space, startUrl, buttonOn(loc), navigates, hook, collect(ctx) }, // 收藏同步（在页面里运行）
   * }
   */
  function register(def) {
    if (!def || !def.id) throw new Error('adapter id is required');
    // 显示名按界面语言取语言包里的 site.<id>；语言包里没有时用适配器自己写的 name
    const fallback = def.name;
    Object.defineProperty(def, 'name', {
      configurable: true,
      enumerable: true,
      get() {
        const I = g.NoteClipperI18n;
        return I && I.has('site.' + def.id) ? I.t('site.' + def.id) : fallback;
      },
    });
    const i = adapters.findIndex((a) => a.id === def.id);
    if (i >= 0) adapters[i] = def;
    else adapters.push(def);
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch {
      return '';
    }
  }

  function hostMatches(host, domain) {
    return host === domain || host.endsWith('.' + domain);
  }

  /** 按链接找适配器；没有专用适配器的返回通用网页适配器（id = web）。 */
  function forUrl(url) {
    const host = hostOf(url);
    const hit = adapters.find((a) => a.id !== 'web' && (a.hosts || []).some((d) => hostMatches(host, d)));
    return hit || adapters.find((a) => a.id === 'web') || null;
  }

  function get(id) {
    return adapters.find((a) => a.id === id) || null;
  }

  function list() {
    return adapters.slice();
  }

  // 与服务端 share.rs 的 DOMAIN_APPS 一致：按域名识别来源 app
  const DOMAIN_APPS = [
    ['mp.weixin.qq.com', 'wechat'],
    ['xhslink.com', 'xhs'],
    ['xiaohongshu.com', 'xhs'],
    ['b23.tv', 'bilibili'],
    ['bilibili.com', 'bilibili'],
    ['zhihu.com', 'zhihu'],
    ['douyin.com', 'douyin'],
    ['iesdouyin.com', 'douyin'],
    ['weibo.com', 'weibo'],
    ['weibo.cn', 'weibo'],
    ['youtube.com', 'youtube'],
    ['youtu.be', 'youtube'],
    ['github.com', 'github'],
    ['juejin.cn', 'juejin'],
    ['csdn.net', 'csdn'],
    ['sspai.com', 'sspai'],
  ];

  function detectApp(url) {
    if (!url) return 'manual';
    const host = hostOf(url);
    if (!host) return 'web';
    for (const [d, app] of DOMAIN_APPS) if (hostMatches(host, d)) return app;
    return 'web';
  }

  const TRACKING = /^(utm_[a-z_]+|spm(_id_from)?|from_?source|fbclid|gclid|yclid|mc_[a-z]+|share_(source|medium|from|token|plat|session_id|tag)|vd_source|is_story_h5|unique_k|share_id|timestamp|refer_flag|scm|ref_?src|xsec_source)$/i;

  /**
   * 规范化链接，用于收藏去重：去掉片段与常见跟踪参数，微信文章只保留 __biz、mid、idx、sn（与服务端 canonical_url 相同），
   * 抖音、B 站、小红书作品页收敛到作品 id。
   */
  function canonicalUrl(url) {
    let u;
    try {
      u = new URL(url);
    } catch {
      return url;
    }
    if (!/^https?:$/.test(u.protocol)) return url;
    u.hash = '';
    const host = u.hostname.toLowerCase();
    if (host === 'mp.weixin.qq.com') {
      if (u.pathname === '/s' || u.pathname === '/mp/appmsg/show') {
        const p = u.searchParams;
        const biz = p.get('__biz');
        const mid = p.get('mid') || p.get('appmsgid');
        const idx = p.get('idx') || p.get('itemidx');
        const sn = p.get('sn') || p.get('sign');
        if (biz && mid && idx && sn) {
          const q = new URLSearchParams();
          q.set('__biz', biz);
          q.set('mid', mid);
          q.set('idx', idx);
          q.set('sn', sn);
          return 'https://mp.weixin.qq.com/s?' + q.toString();
        }
        return u.toString();
      }
      const m = u.pathname.match(/^\/s\/([^/]+)$/);
      if (m) return 'https://mp.weixin.qq.com/s/' + m[1];
    }
    if (hostMatches(host, 'douyin.com')) {
      const m = u.pathname.match(/^\/(video|note)\/(\d+)/);
      const modal = u.searchParams.get('modal_id');
      if (m) return `https://www.douyin.com/${m[1]}/${m[2]}`;
      if (modal && /^\d+$/.test(modal)) return `https://www.douyin.com/video/${modal}`;
    }
    if (hostMatches(host, 'bilibili.com')) {
      const m = u.pathname.match(/^\/video\/(BV[0-9A-Za-z]{10}|av\d+)/);
      if (m) {
        const pg = u.searchParams.get('p');
        return `https://www.bilibili.com/video/${m[1]}${pg && pg !== '1' ? '?p=' + pg : ''}`;
      }
    }
    if (host === 'www.xiaohongshu.com') {
      const m = u.pathname.match(/^\/(?:explore|discovery\/item)\/([0-9a-zA-Z]+)/) ||
        u.pathname.match(/^\/user\/profile\/[0-9a-zA-Z]+\/([0-9a-zA-Z]{24})$/);
      if (m) return `https://www.xiaohongshu.com/explore/${m[1]}`;
    }
    for (const k of Array.from(u.searchParams.keys())) if (TRACKING.test(k)) u.searchParams.delete(k);
    return u.toString();
  }

  async function sha256Hex(text) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  /** 随手收藏的幂等键：规范化链接的哈希（同一页面重复收藏不会建重复条目）。 */
  async function clipClientId(kind, key) {
    return `clip:${kind}:${(await sha256Hex(key)).slice(0, 32)}`;
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  /** 节制的随机间隔（默认 0.8–2 秒），用于滚动和逐页请求，避免触发风控。 */
  function jitter(min = 800, max = 2000) {
    return sleep(min + Math.random() * (max - min));
  }

  /** 把 http 图片地址改成 https（站点接口常返回 http 或 // 开头的地址）。 */
  function httpsUrl(u) {
    if (!u || typeof u !== 'string') return null;
    if (u.startsWith('//')) return 'https:' + u;
    if (u.startsWith('http://')) return 'https://' + u.slice(7);
    return u.startsWith('https://') ? u : null;
  }

  function pick(obj, ...keys) {
    for (const k of keys) {
      const v = k.split('.').reduce((o, p) => (o == null ? undefined : o[p]), obj);
      if (v !== undefined && v !== null && v !== '') return v;
    }
    return undefined;
  }

  function truncate(s, n) {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  function toIso(v) {
    if (v == null || v === '') return undefined;
    if (typeof v === 'number') {
      const ms = v < 1e12 ? v * 1000 : v;
      const d = new Date(ms);
      return isNaN(d) ? undefined : d.toISOString();
    }
    const d = new Date(v);
    return isNaN(d) ? undefined : d.toISOString();
  }

  // 页面字段读取小工具（只在页面里调用；参数里传 doc，本文件本身不依赖 document）
  const dom = {
    /** 第一个命中选择器的元素 */
    el(doc, sels) {
      for (const s of [].concat(sels)) {
        try {
          const e = doc.querySelector(s);
          if (e) return e;
        } catch {
          /* 选择器不合法时跳过 */
        }
      }
      return null;
    },
    text(doc, sels) {
      for (const s of [].concat(sels)) {
        let e = null;
        try {
          e = doc.querySelector(s);
        } catch {
          e = null;
        }
        const t = e && (e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim();
        if (t) return t;
      }
      return undefined;
    },
    attr(doc, sels, name) {
      for (const s of [].concat(sels)) {
        let e = null;
        try {
          e = doc.querySelector(s);
        } catch {
          e = null;
        }
        const v = e && e.getAttribute(name);
        if (v && v.trim()) return v.trim();
      }
      return undefined;
    },
    meta(doc, ...names) {
      for (const n of names) {
        const e = doc.querySelector(`meta[property="${n}"], meta[name="${n}"], meta[itemprop="${n}"]`);
        const v = e && e.getAttribute('content');
        if (v && v.trim()) return v.trim();
      }
      return undefined;
    },
  };

  g.NoteClipper = {
    __ready: true,
    dom,
    register,
    forUrl,
    get,
    list,
    detectApp,
    canonicalUrl,
    sha256Hex,
    clipClientId,
    hostOf,
    hostMatches,
    sleep,
    jitter,
    httpsUrl,
    pick,
    truncate,
    toIso,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
