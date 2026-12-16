// 界面语言与文案查找。service worker（importScripts）、弹窗与设置页、站点页面脚本、收藏时注入的脚本都会加载，
// 所以只用这几处都有的 API；chrome.* 都先判断是否存在。语言包在 lib/i18n/zh.js、en.js（必须先于本文件加载）。
//
// 语言选择：显式选择（chrome.storage.local 的 uiLang）> 浏览器界面语言（chrome.i18n.getUILanguage、navigator.languages）> 中文。
// 文案查找：当前语言 → 中文 → 键本身；`{name}` 占位替换；英文复数用 `<key>_one`（count === 1 时）。
(function (g) {
  'use strict';
  if (g.NoteClipperI18n) return; // 收藏时会重复注入：保留已有实例

  const LANGS = ['zh', 'en'];
  const LOCALE = { zh: 'zh-CN', en: 'en' };
  const STORAGE_KEY = 'uiLang';
  const CJK = /[\u3400-\u9fff]/;

  function asLang(v) {
    return LANGS.includes(v) ? v : null;
  }

  function fromTag(tag) {
    const l = String(tag || '').toLowerCase();
    if (l === 'zh' || l.startsWith('zh-') || l.startsWith('zh_')) return 'zh';
    if (l === 'en' || l.startsWith('en-') || l.startsWith('en_')) return 'en';
    return null;
  }

  /** 浏览器语言：先看浏览器界面语言，再按 navigator.languages 的顺序取第一个支持的；都不支持时用中文。 */
  function browserLang() {
    const tags = [];
    try {
      if (g.chrome && chrome.i18n && chrome.i18n.getUILanguage) tags.push(chrome.i18n.getUILanguage());
    } catch {
      /* 没有 chrome.i18n 的环境 */
    }
    try {
      if (g.navigator) tags.push(...(navigator.languages || []), navigator.language);
    } catch {
      /* 忽略 */
    }
    for (const t of tags) {
      const l = fromTag(t);
      if (l) return l;
    }
    return 'zh';
  }

  let pref = null; // 显式选择：'zh' | 'en' | null（跟随浏览器）
  let lang = browserLang();
  let ready = null;
  const listeners = [];

  function apply(next) {
    const l = asLang(next) || 'zh';
    if (l === lang) return;
    lang = l;
    for (const fn of listeners.slice()) {
      try {
        fn(lang);
      } catch {
        /* 某个监听出错不影响其他 */
      }
    }
  }

  function hasStorage() {
    return !!(g.chrome && chrome.storage && chrome.storage.local);
  }

  /** 读显式选择并监听它的变化。重复调用返回同一个 Promise。 */
  function init() {
    if (ready) return ready;
    ready = (async () => {
      if (!hasStorage()) return lang;
      try {
        const v = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY];
        pref = asLang(v);
      } catch {
        pref = null;
      }
      apply(pref || browserLang());
      try {
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area !== 'local' || !changes[STORAGE_KEY]) return;
          pref = asLang(changes[STORAGE_KEY].newValue);
          apply(pref || browserLang());
        });
      } catch {
        /* 忽略 */
      }
      return lang;
    })();
    return ready;
  }

  /** 保存显式选择；传 null 或空表示跟随浏览器。 */
  async function setPreference(l) {
    const v = asLang(l);
    pref = v;
    if (hasStorage()) {
      if (v) await chrome.storage.local.set({ [STORAGE_KEY]: v });
      else await chrome.storage.local.remove(STORAGE_KEY);
    }
    apply(v || browserLang());
  }

  /** 直接指定当前语言（不写存储）：service worker 注入页面脚本后用它对齐语言。 */
  function use(l) {
    apply(asLang(l) || lang);
  }

  function onChange(fn) {
    listeners.push(fn);
  }

  function lookup(l, key) {
    const p = (g.NoteClipperI18nPacks || {})[l];
    return p && Object.prototype.hasOwnProperty.call(p, key) ? p[key] : undefined;
  }

  function has(key) {
    return lookup('zh', key) !== undefined || lookup(lang, key) !== undefined;
  }

  function fmtNumber(n) {
    const x = Number(n);
    return Number.isFinite(x) ? new Intl.NumberFormat(LOCALE[lang]).format(x) : String(n);
  }

  function t(key, params) {
    let s;
    if (params && params.count === 1) s = lookup(lang, key + '_one');
    if (s === undefined) s = lookup(lang, key);
    if (s === undefined) s = lookup('zh', key);
    if (s === undefined) return key;
    if (!params) return s;
    return s.replace(/\{(\w+)\}/g, (m, k) => {
      const v = params[k];
      if (v == null) return m;
      return typeof v === 'number' ? fmtNumber(v) : String(v);
    });
  }

  function toDate(v) {
    const d = v instanceof Date ? v : new Date(v);
    return isNaN(d) ? null : d;
  }

  function fmtDate(v) {
    const d = toDate(v);
    return d ? new Intl.DateTimeFormat(LOCALE[lang], { dateStyle: 'medium' }).format(d) : '';
  }

  function fmtDateTime(v) {
    const d = toDate(v);
    return d ? new Intl.DateTimeFormat(LOCALE[lang], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d) : '';
  }

  /** 相对时间：一分钟内「刚刚」，一天内「N 分钟/小时前」，更早显示日期和时间。 */
  function timeAgo(v) {
    const d = toDate(v);
    if (!d) return '';
    const s = Math.round((Date.now() - d.getTime()) / 1000);
    if (s < 60) return t('time.justNow');
    if (s < 3600) return t('time.minutesAgo', { count: Math.floor(s / 60) });
    if (s < 86400) return t('time.hoursAgo', { count: Math.floor(s / 3600) });
    return fmtDateTime(d);
  }

  /** 并列短语：中文用「，」，英文用 ", "。 */
  function list(parts) {
    return parts.filter(Boolean).join(t('common.sep'));
  }

  /** 服务端返回的说明能否直接展示：语言与界面一致（服务端按 Accept-Language 返回，旧版服务端只返回中文）。 */
  function usable(msg) {
    if (!msg || typeof msg !== 'string') return false;
    return lang === 'zh' ? true : !CJK.test(msg);
  }

  function acceptLanguage() {
    return lang === 'en' ? 'en' : 'zh-CN';
  }

  // ---------- 扩展页面（弹窗、设置页）用的 DOM 翻译 ----------

  /**
   * - data-i18n="key"：textContent
   * - data-i18n-attr="placeholder:key;title:key;aria-label:key"
   * - data-i18n-rich="key"：文案里的 {slot} 换成子元素 [data-slot="slot"]（元素本身保留，可再嵌套 data-i18n），
   *   一句话不拆开拼接，也不用 innerHTML。
   * 同时让 <html lang> 跟随当前语言。
   */
  function applyDom(root) {
    const doc = root && root.ownerDocument ? root.ownerDocument : root || g.document;
    const scope = root || doc;
    if (!scope || !scope.querySelectorAll) return;
    for (const el of scope.querySelectorAll('[data-i18n]')) el.textContent = t(el.getAttribute('data-i18n'));
    for (const el of scope.querySelectorAll('[data-i18n-attr]')) {
      for (const pair of el.getAttribute('data-i18n-attr').split(';')) {
        const i = pair.indexOf(':');
        if (i > 0) el.setAttribute(pair.slice(0, i).trim(), t(pair.slice(i + 1).trim()));
      }
    }
    for (const el of scope.querySelectorAll('[data-i18n-rich]')) {
      const slots = {};
      for (const c of Array.from(el.children)) if (c.dataset && c.dataset.slot) slots[c.dataset.slot] = c;
      const text = t(el.getAttribute('data-i18n-rich'));
      const nodes = [];
      let last = 0;
      text.replace(/\{(\w+)\}/g, (m, k, at) => {
        if (at > last) nodes.push(doc.createTextNode(text.slice(last, at)));
        nodes.push(slots[k] || doc.createTextNode(m));
        last = at + m.length;
        return m;
      });
      if (last < text.length) nodes.push(doc.createTextNode(text.slice(last)));
      el.replaceChildren(...nodes);
    }
    if (doc && doc.documentElement) doc.documentElement.lang = LOCALE[lang];
  }

  g.NoteClipperI18n = {
    LANGS,
    STORAGE_KEY,
    get lang() {
      return lang;
    },
    get preference() {
      return pref;
    },
    get locale() {
      return LOCALE[lang];
    },
    init,
    setPreference,
    use,
    onChange,
    browserLang,
    fromTag,
    t,
    has,
    fmtNumber,
    fmtDate,
    fmtDateTime,
    timeAgo,
    list,
    usable,
    acceptLanguage,
    applyDom,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
