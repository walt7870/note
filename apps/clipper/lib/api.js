// service worker：设置存取与笔记服务接口。所有对笔记服务的请求都从这里发出（扩展有该地址的主机权限，不受 CORS 限制）。
/* global NoteClipperI18n */
(function (g) {
  'use strict';

  const DEFAULT_SERVER = 'https://www.niuwancheng.cn/note/';
  const DEFAULTS = {
    serverUrl: DEFAULT_SERVER,
    token: '',
    lastDestination: null,
    sites: {}, // {[adapterId]: {enabled, auto}}
    lastSync: {}, // {[adapterId]: 结果摘要}
    knownIds: {}, // {[adapterId]: [item_id]}，增量同步用
    albumsReadAt: {}, // {[adapterId]: 毫秒时间戳}
  };

  async function getSettings() {
    const s = await chrome.storage.local.get(Object.keys(DEFAULTS));
    return { ...DEFAULTS, ...s };
  }

  async function patchSettings(patch) {
    await chrome.storage.local.set(patch);
  }

  /** 把用户填的地址整理成以 / 结尾的服务根地址；不合法返回 null。 */
  function normalizeServer(raw) {
    try {
      const u = new URL(String(raw || '').trim());
      if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
      u.hash = '';
      u.search = '';
      if (!u.pathname.endsWith('/')) u.pathname += '/';
      return u.toString();
    } catch {
      return null;
    }
  }

  /** 服务地址对应的主机权限匹配串（匹配串不含端口，任意端口都匹配）。 */
  function originPattern(serverUrl) {
    const u = new URL(serverUrl);
    return `${u.protocol}//${u.hostname}/*`;
  }

  function apiBase(serverUrl) {
    return new URL('api/v1/', serverUrl).toString();
  }

  /** 网页端地址：`<服务地址>#/note/<id>`、`#/space/<id>`。 */
  function webUrl(serverUrl, hash) {
    return serverUrl + '#/' + hash;
  }

  class ApiError extends Error {
    constructor(status, code, message) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }

  /**
   * 失败响应 → 给用户看的说明。顺序：令牌问题（扩展里最常见、要告诉用户怎么做）→ 按错误码映射 →
   * 旧版服务端缺接口 → 语言与界面一致的服务端原文 → 按状态码的通用说明。
   */
  function friendly(status, body) {
    const { t, has, usable } = NoteClipperI18n;
    const code = body && body.error && body.error.code;
    const msg = body && body.error && body.error.message;
    if (status === 401) return t('error.status.401');
    if (status === 403) return t('error.status.403');
    if (code && has('error.code.' + code)) return t('error.code.' + code);
    // 旧版服务端没有这个接口时回「接口不存在」（英文版服务端回 endpoint 一类的说法）
    if (status === 404 && code === 'not_found' && /接口|endpoint|route/i.test(msg || '')) return t('error.oldServer'); // i18n-ok
    if (status === 413) return t('error.status.413');
    if (status === 429) return t('error.status.429');
    if (status >= 500) return t('error.status.5xx');
    return usable(msg) ? msg : t('error.requestFailed', { status });
  }

  /**
   * 调用笔记服务：返回 {status, data}。
   * opts.json 发 JSON；opts.form 发 multipart；opts.settings 可覆盖地址与令牌（「测试连接」用）。
   */
  async function api(path, opts = {}) {
    const s = opts.settings || (await getSettings());
    if (!s.token) throw new ApiError(0, 'no_token', NoteClipperI18n.t('error.noToken'));
    const server = normalizeServer(s.serverUrl);
    if (!server) throw new ApiError(0, 'bad_server', NoteClipperI18n.t('error.badServer'));
    // 服务端按 Accept-Language 返回中文或英文的错误说明
    const headers = { Authorization: `Bearer ${s.token}`, 'Accept-Language': NoteClipperI18n.acceptLanguage() };
    let body;
    if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    } else if (opts.form) {
      body = opts.form;
    }
    let res;
    try {
      res = await fetch(apiBase(server) + path.replace(/^\//, ''), { method: opts.method || (body ? 'POST' : 'GET'), headers, body, credentials: 'omit' });
    } catch {
      throw new ApiError(0, 'network', NoteClipperI18n.t('error.network'));
    }
    let data = null;
    const text = await res.text();
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) throw new ApiError(res.status, (data && data.error && data.error.code) || 'http_' + res.status, friendly(res.status, data));
    return { status: res.status, data };
  }

  g.NoteClipperApi = { DEFAULT_SERVER, getSettings, patchSettings, normalizeServer, originPattern, apiBase, webUrl, api, ApiError };
})(self);
