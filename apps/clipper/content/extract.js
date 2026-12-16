// 单页收藏的页面端：读取字段、提取正文（Readability + turndown）、转存图片字节、显示结果提示。
// 由 service worker 在用户点击工具栏、右键菜单或快捷键之后用 chrome.scripting 注入（activeTab），不常驻页面。
(function () {
  'use strict';
  const NC = NoteClipper;
  const { t } = NoteClipperI18n; // 语言由 service worker 注入后用 NoteClipperI18n.use() 对齐
  const MAX_IMAGES = 20;
  const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

  function abs(u) {
    try {
      return new URL(u, location.href).toString();
    } catch {
      return null;
    }
  }

  function jsonLd() {
    const out = {};
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const v = JSON.parse(s.textContent);
        for (const o of [].concat(v, v && v['@graph'] ? v['@graph'] : [])) {
          if (!o || typeof o !== 'object') continue;
          out.published = out.published || o.datePublished;
          const a = Array.isArray(o.author) ? o.author[0] : o.author;
          out.author = out.author || (a && (a.name || (typeof a === 'string' ? a : undefined)));
        }
      } catch {
        /* 页面里的 JSON-LD 不合法时忽略 */
      }
    }
    return out;
  }

  function generic() {
    const { dom } = NC;
    const ld = jsonLd();
    const isArticle = (dom.meta(document, 'og:type') || '').includes('article');
    let readerable = false;
    try {
      readerable = typeof isProbablyReaderable === 'function' ? isProbablyReaderable(document) : !!document.querySelector('article');
    } catch {
      readerable = false;
    }
    return {
      title: dom.meta(document, 'og:title', 'twitter:title') || document.title,
      author: dom.meta(document, 'author', 'article:author') || ld.author,
      published_at: NC.toIso(dom.meta(document, 'article:published_time', 'datePublished') || ld.published),
      image: abs(dom.meta(document, 'og:image', 'twitter:image') || ''),
      description: dom.meta(document, 'og:description', 'description', 'twitter:description'),
      site: dom.meta(document, 'og:site_name') || location.hostname,
      kind: isArticle || readerable || document.querySelector('article') ? 'article' : 'page',
    };
  }

  function spec() {
    const adapter = NC.forUrl(location.href);
    let s = {};
    try {
      s = (adapter && adapter.clip && adapter.clip.extract(document, location)) || {};
    } catch (e) {
      s = { warning: t('error.adapter', { error: e.message }) };
    }
    return { adapter, s };
  }

  function clean(v, n) {
    if (v == null) return undefined;
    const t = String(v).replace(/\s+/g, ' ').trim();
    return t ? t.slice(0, n) : undefined;
  }

  /** 收藏表单需要的字段。 */
  function inspect() {
    const { adapter, s } = spec();
    const g = generic();
    const kind = s.kind || g.kind;
    const url = s.url || NC.canonicalUrl(location.href);
    // 通用网页没有指定正文容器：按 article / main 估算图片数（保存时以 Readability 实际提取的为准）
    const images = imageList(s.contentRoot ? s : { ...s, contentRoot: document.querySelector('article, main, [role="main"]') }).length;
    const selection = (window.getSelection && String(window.getSelection())).trim().slice(0, 5000);
    let image = s.image ? abs(s.image) : g.image;
    if (image && !/^https?:/.test(image)) image = undefined;
    return {
      url,
      page_url: location.href,
      title: clean(s.title || g.title, 500) || location.hostname,
      author: clean(s.author || g.author, 200),
      published_at: s.published_at || g.published_at,
      image: image || undefined,
      description: clean(s.description || g.description, 2000),
      site: clean(s.site || g.site, 100),
      app: (adapter && adapter.app !== 'web' && adapter.app) || NC.detectApp(url),
      adapter_id: adapter ? adapter.id : 'web',
      adapter_name: adapter ? adapter.name : t('site.web'),
      kind,
      save_body_default: kind === 'article',
      images_capable: !!(adapter && adapter.capabilities && adapter.capabilities.images),
      image_count: images,
      selection,
      warning: s.warning,
    };
  }

  function imageList(s) {
    const set = new Set();
    for (const u of s.images || []) {
      const a = abs(u);
      if (a && /^https?:/.test(a)) set.add(a);
    }
    if (s.contentRoot) {
      for (const img of s.contentRoot.querySelectorAll('img')) {
        const a = abs(img.getAttribute('data-src') || img.getAttribute('data-original') || img.getAttribute('src') || '');
        if (a && /^https?:/.test(a)) set.add(a);
      }
    }
    return Array.from(set);
  }

  function turndown() {
    const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*' });
    if (typeof turndownPluginGfm !== 'undefined') td.use(turndownPluginGfm.gfm);
    td.remove(['script', 'style', 'noscript', 'iframe', 'form', 'button', 'svg', 'canvas']);
    td.addRule('img', {
      filter: 'img',
      replacement(_c, node) {
        const src = abs(node.getAttribute('data-src') || node.getAttribute('data-original') || node.getAttribute('src') || '');
        if (!src || !/^https?:/.test(src)) return '';
        const alt = (node.getAttribute('alt') || '').replace(/[\[\]\n]/g, ' ').trim();
        return `![${alt}](${src})`;
      },
    });
    return td;
  }

  /** 提取正文 Markdown；图片保留原链接（转存时再替换）。 */
  function body() {
    const { s } = spec();
    let root = s.contentRoot ? s.contentRoot.cloneNode(true) : null;
    let title;
    if (!root) {
      try {
        const art = new Readability(document.cloneNode(true), { charThreshold: 200 }).parse();
        if (art && art.content) {
          root = document.createElement('div');
          root.innerHTML = art.content;
          title = art.title;
        }
      } catch {
        root = null;
      }
    }
    let md = root ? turndown().turndown(root).trim() : '';
    md = md.replace(/\n{3,}/g, '\n\n');
    // 图文页的图片可能不在正文容器里（如小红书的轮播图）：附在末尾
    const extra = (s.images || []).map(abs).filter((u) => u && /^https?:/.test(u) && !md.includes(u));
    if (extra.length) md += (md ? '\n\n' : '') + extra.map((u) => `![](${u})`).join('\n\n');
    // 要转存的图片：以实际转换的正文容器为准，再加上附在末尾的图文页图片
    const inBody = root ? imageList({ contentRoot: root }) : [];
    return { markdown: md, title, images: Array.from(new Set(inBody.concat(extra))) };
  }

  function toB64(buf) {
    const bytes = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  async function viaFetch(url) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);
    try {
      const r = await fetch(url, { credentials: 'include', referrer: location.href, signal: ctrl.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const buf = await r.arrayBuffer();
      if (buf.byteLength > MAX_IMAGE_BYTES) throw new Error(t('error.imageTooLarge'));
      return { b64: toB64(buf), mime: r.headers.get('content-type') || '' };
    } finally {
      clearTimeout(t);
    }
  }

  async function viaCanvas(url) {
    const img = Array.from(document.images).find((i) => i.currentSrc === url || i.src === url);
    if (!img || !img.complete || !img.naturalWidth) throw new Error(t('error.imageNotLoaded'));
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    const data = c.toDataURL('image/png'); // 跨域且无 CORS 时这里会抛错
    return { b64: data.slice(data.indexOf(',') + 1), mime: 'image/png' };
  }

  /** 读取图片字节：先用页面身份 fetch（带 Referer 与登录态），不行再从页面上已加载的图片画到 canvas。 */
  async function fetchImages(urls) {
    const out = [];
    for (const url of urls.slice(0, MAX_IMAGES)) {
      try {
        out.push({ url, ok: true, ...(await viaFetch(url)) });
      } catch (e1) {
        try {
          out.push({ url, ok: true, ...(await viaCanvas(url)) });
        } catch (e2) {
          out.push({ url, ok: false, error: [e1.message, e2.message].join(t('common.semi')) });
        }
      }
    }
    return out;
  }

  function toast(text, kind) {
    const id = 'note-clipper-toast';
    document.getElementById(id)?.remove();
    const host = document.createElement('div');
    host.id = id;
    host.style.cssText = 'position:fixed;z-index:2147483647;right:20px;bottom:20px;';
    const root = host.attachShadow({ mode: 'open' });
    const color = kind === 'error' ? '#c4372c' : '#0b7363';
    root.innerHTML = `<div role="status" style="font:14px/1.5 -apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;
      background:#fff;color:#17191c;border:1px solid #e5e7ea;border-left:4px solid ${color};border-radius:8px;
      padding:10px 14px;box-shadow:0 4px 16px rgba(0,0,0,.12);max-width:320px;"></div>`;
    root.firstElementChild.textContent = text;
    document.documentElement.appendChild(host);
    setTimeout(() => host.remove(), kind === 'error' ? 8000 : 3500);
  }

  globalThis.NoteClipperExtract = { inspect, body, fetchImages, toast };
})();
