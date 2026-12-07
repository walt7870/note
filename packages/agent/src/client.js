// note 服务 REST 接口客户端（契约见 docs/API.md）。
import { loadConfig, normalizeBaseUrl } from './config.js';

/**
 * @typedef {'memo'|'clip'|'doc'|'folder'} Kind
 * @typedef {{ id: string, kind: Kind, title: string, excerpt: string, status: string, visibility: string, tags: string[],
 *   space_id: string|null, parent_id: string|null, sort_order: number, source_app: string|null, source_url: string|null,
 *   created_at: string, updated_at: string, version: number, snippet?: string }} NoteSummary
 * @typedef {NoteSummary & { body_md: string, source: any, attachments: {id:string,url:string,mime:string,name:string,size:number}[],
 *   usages: {project:string,ref:string,by:string,at:string}[] }} Note
 * @typedef {{ id: string, name: string, description: string, icon: string|null, sort_order: number, note_count: number, created_at: string, updated_at: string }} Space
 * @typedef {{ id: string, title: string, kind: Kind, children: TreeNode[] }} TreeNode
 */

/** 各路径所需 scope，用于 403 提示。 */
function requiredScope(method, path) {
  if (path.endsWith('/usage') && method === 'POST') return 'usage';
  if (path.startsWith('/classifier') || path.startsWith('/admin')) return 'admin';
  if (method === 'GET') return 'read';
  return 'write';
}

export class NoteApiError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, code?: string, detail?: any }} [info]
   */
  constructor(message, info = {}) {
    super(message);
    this.name = 'NoteApiError';
    this.status = info.status ?? 0;
    this.code = info.code ?? 'error';
    this.detail = info.detail;
  }
}

/**
 * 把 HTTP 错误翻译成中文提示。
 * @param {number} status
 * @param {any} body
 * @param {{ method: string, path: string, baseUrl: string }} ctx
 */
export function describeHttpError(status, body, ctx) {
  const serverMsg = body && typeof body === 'object' && body.error && body.error.message ? String(body.error.message) : '';
  const tail = serverMsg ? `（服务端说明：${serverMsg}）` : '';
  switch (status) {
    case 400:
      return `请求参数有误${tail}`;
    case 401:
      return `未认证或令牌无效/已过期/已吊销（账号被停用时令牌也会失效）。请在网页「设置 → API 令牌」新建令牌后运行 \`note login\`，或检查环境变量 NOTE_TOKEN${tail}`;
    case 403:
      return `令牌权限不足：此操作需要 \`${requiredScope(ctx.method, ctx.path)}\` scope。请在网页「设置 → API 令牌」新建带该 scope 的令牌，再运行 \`note login\`${tail}`;
    case 404:
      return `未找到：${ctx.path}${tail}`;
    case 409:
      if (ctx.path.startsWith('/spaces/')) return `冲突：知识库不为空，不能删除${tail}`;
      return `冲突：笔记已被其他端修改（版本号不符）。请先重新读取最新版本再修改${tail}`;
    case 413:
      return `内容过大，被服务端拒绝${tail}`;
    case 501:
      return `服务端未实现或未启用该功能（例如分类服务未配置）${tail}`;
    case 502:
    case 503:
    case 504:
      return `服务暂不可用（HTTP ${status}），可能是服务端未启动或网关故障：${ctx.baseUrl}`;
    default:
      return `请求失败（HTTP ${status}）${tail}`;
  }
}

export class NoteClient {
  /**
   * @param {{ baseUrl?: string, token?: string|null, fetch?: typeof fetch, timeoutMs?: number, userAgent?: string }} [opts]
   */
  constructor(opts = {}) {
    this.baseUrl = normalizeBaseUrl(opts.baseUrl ?? loadConfig().base_url);
    this.token = opts.token ?? null;
    this.fetch = opts.fetch ?? globalThis.fetch;
    this.timeoutMs = opts.timeoutMs ?? 20000;
    this.userAgent = opts.userAgent ?? 'note-agent/0.1';
  }

  /** 从环境变量和配置文件创建。 */
  static fromEnv(env = process.env, extra = {}) {
    const cfg = loadConfig(env);
    return new NoteClient({ baseUrl: cfg.base_url, token: cfg.token, ...extra });
  }

  /**
   * @param {string} method
   * @param {string} path 以 / 开头，相对 base_url（base_url 自带 /note/api/v1 前缀，所以这里用字符串拼接）
   * @param {{ query?: Record<string, any>, body?: any, auth?: boolean }} [opts]
   */
  async request(method, path, opts = {}) {
    let url = this.baseUrl + path;
    if (opts.query) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(opts.query)) {
        if (v === undefined || v === null || v === '') continue;
        if (Array.isArray(v)) for (const item of v) qs.append(k, String(item));
        else qs.append(k, String(v));
      }
      const s = qs.toString();
      if (s) url += (url.includes('?') ? '&' : '?') + s;
    }
    /** @type {Record<string,string>} */
    const headers = { accept: 'application/json', 'user-agent': this.userAgent };
    if (opts.auth !== false) {
      if (!this.token) {
        throw new NoteApiError('尚未配置令牌。请运行 `note login`，或设置环境变量 NOTE_TOKEN', { status: 401, code: 'no_token' });
      }
      headers.authorization = `Bearer ${this.token}`;
    }
    let payload;
    if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(opts.body);
    }
    let res;
    try {
      res = await this.fetch(url, { method, headers, body: payload, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (err) {
      const e = /** @type {any} */ (err);
      const reason = e?.name === 'TimeoutError' ? `超时（${this.timeoutMs} ms）` : (e?.cause?.code || e?.cause?.errors?.[0]?.code || e?.cause?.message || e?.message || String(e));
      throw new NoteApiError(`无法连接笔记服务 ${this.baseUrl}：${reason}。请检查网络、NOTE_BASE_URL 或配置文件中的 base_url`, { code: 'network' });
    }
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!res.ok) {
      const msg = describeHttpError(res.status, data, { method, path, baseUrl: this.baseUrl });
      throw new NoteApiError(msg, { status: res.status, code: data?.error?.code ?? `http_${res.status}`, detail: data });
    }
    if (text && data === null) {
      throw new NoteApiError(`服务端返回的不是 JSON（HTTP ${res.status}），请确认 base_url 指向接口前缀 /note/api/v1：${this.baseUrl}`, { status: res.status, code: 'bad_response' });
    }
    return data;
  }

  health() {
    return this.request('GET', '/health', { auth: false });
  }

  /** 当前令牌所属的用户（需要 read）。 @returns {Promise<{id:string,email:string,display_name:string,role:string,created_at:string}>} */
  me() {
    return this.request('GET', '/me');
  }

  /**
   * @param {{ q?: string, kind?: string, status?: string, tag?: string|string[], space_id?: string, parent_id?: string, app?: string, since?: string, limit?: number, cursor?: string }} [params]
   * @returns {Promise<{ items: NoteSummary[], next_cursor: string|null }>}
   */
  listNotes(params = {}) {
    return this.request('GET', '/notes', { query: params });
  }

  /** @param {string} id @returns {Promise<Note>} */
  getNote(id) {
    return this.request('GET', `/notes/${encodeURIComponent(id)}`);
  }

  /** @param {Record<string, any>} body @returns {Promise<Note>} */
  createNote(body) {
    return this.request('POST', '/notes', { body });
  }

  /**
   * @param {string} id
   * @param {{ project: string, ref: string, by?: string }} usage
   */
  recordUsage(id, usage) {
    return this.request('POST', `/notes/${encodeURIComponent(id)}/usage`, {
      body: { project: usage.project, ref: usage.ref, by: usage.by || 'note-agent' },
    });
  }

  /** @returns {Promise<Space[]>} */
  listSpaces() {
    return this.request('GET', '/spaces');
  }

  /** @param {string} spaceId @returns {Promise<TreeNode[]>} */
  getTree(spaceId) {
    return this.request('GET', `/spaces/${encodeURIComponent(spaceId)}/tree`);
  }

  /** @returns {Promise<{name:string,count:number}[]>} */
  listTags() {
    return this.request('GET', '/tags');
  }

  /**
   * 把知识库名称或 id 解析为 id；`none` 原样返回（表示未归入知识库）。
   * @param {string} nameOrId
   */
  async resolveSpaceId(nameOrId) {
    if (!nameOrId || nameOrId === 'none') return nameOrId;
    const spaces = await this.listSpaces();
    const byId = spaces.find((s) => s.id === nameOrId);
    if (byId) return byId.id;
    const exact = spaces.filter((s) => s.name === nameOrId);
    if (exact.length === 1) return exact[0].id;
    const lower = nameOrId.toLowerCase();
    const fuzzy = spaces.filter((s) => s.name.toLowerCase().includes(lower));
    if (fuzzy.length === 1) return fuzzy[0].id;
    if (fuzzy.length > 1) {
      throw new NoteApiError(`知识库「${nameOrId}」匹配到多个：${fuzzy.map((s) => `${s.name}（${s.id}）`).join('、')}，请写全名或 id`, { code: 'ambiguous_space' });
    }
    throw new NoteApiError(`没有找到知识库「${nameOrId}」。可用 \`note spaces\` / list_spaces 查看`, { status: 404, code: 'space_not_found' });
  }
}

/**
 * 把相对时间（7d、24h、30m、2w）或日期转成 ISO 字符串；无法识别时原样返回。
 * @param {string|undefined} since
 * @param {Date} [now]
 */
export function parseSince(since, now = new Date()) {
  if (!since) return undefined;
  const m = /^(\d+)\s*([mhdw])$/i.exec(since.trim());
  if (m) {
    const n = Number(m[1]);
    const unit = { m: 60e3, h: 3600e3, d: 86400e3, w: 7 * 86400e3 }[/** @type {'m'|'h'|'d'|'w'} */ (m[2].toLowerCase())];
    return new Date(now.getTime() - n * unit).toISOString();
  }
  const t = Date.parse(since);
  if (!Number.isNaN(t)) return new Date(t).toISOString();
  throw new NoteApiError(`无法识别的时间：${since}。可写 7d、24h、2w 或 ISO 日期`, { code: 'bad_since' });
}
