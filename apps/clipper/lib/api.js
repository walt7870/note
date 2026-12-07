// service worker：设置存取与笔记服务接口。所有对笔记服务的请求都从这里发出（扩展有该地址的主机权限，不受 CORS 限制）。
/* global NoteClipper */
(function (g) {
  'use strict';

  const DEFAULT_SERVER = 'https://www.niuwancheng.cn/note/';
  const DEFAULTS = {
    serverUrl: DEFAULT_SERVER,
    token: '',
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

  function friendly(status, body) {
    const code = body && body.error && body.error.code;
    const msg = body && body.error && body.error.message;
    if (status === 401) return '令牌无效或已过期：请在笔记网页「设置 → API 令牌」新建一个，再到扩展设置里更新';
    if (status === 403) return '令牌权限不够：创建令牌时需要同时勾选 read 和 write';
    if (status === 404 && code === 'not_found' && /接口/.test(msg || '')) return '笔记服务版本太旧，不支持这个功能：请先升级服务端';
    if (status === 413) return '内容太大，服务端拒收';
    if (status === 429) return '请求太频繁，请稍后再试';
    if (status >= 500) return '笔记服务出错了，请稍后再试';
    return msg || `请求失败（${status}）`;
  }

  /**
   * 调用笔记服务：返回 {status, data}。
   * opts.json 发 JSON；opts.form 发 multipart；opts.settings 可覆盖地址与令牌（「测试连接」用）。
   */
  async function api(path, opts = {}) {
    const s = opts.settings || (await getSettings());
    if (!s.token) throw new ApiError(0, 'no_token', '还没有填写令牌：打开扩展设置，填写笔记服务地址和个人令牌');
    const server = normalizeServer(s.serverUrl);
    if (!server) throw new ApiError(0, 'bad_server', '笔记服务地址无效：请在扩展设置里检查');
    const headers = { Authorization: `Bearer ${s.token}` };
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
      throw new ApiError(0, 'network', '连不上笔记服务：请检查服务地址、网络，或是否已在设置里授权访问该地址');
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
