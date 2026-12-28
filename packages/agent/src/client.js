// note 服务 REST 接口客户端（契约见 docs/API.md）。
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { loadConfig, normalizeBaseUrl } from './config.js';

/**
 * @typedef {'memo'|'clip'|'doc'|'folder'} Kind
 * @typedef {{ id: string, kind: Kind, title: string, excerpt: string, status: string, visibility: string, tags: string[],
 *   space_id: string|null, parent_id: string|null, sort_order: number, source_app: string|null, source_url: string|null,
 *   created_at: string, updated_at: string, version: number, snippet?: string }} NoteSummary
 * @typedef {{id:string,title:string,version:number,material_version:number,outdated:boolean}} KnowledgeLink
 * @typedef {NoteSummary & { materials?: KnowledgeLink[], used_in?: KnowledgeLink[], body_md: string, source: any, attachments: {id:string,url:string,mime:string,name:string,size:number}[],
 *   usages: {project:string,ref:string,by:string,at:string}[] }} Note
 * @typedef {{ id: string, name: string, description: string, icon: string|null, sort_order: number, note_count: number, created_at: string, updated_at: string }} Space
 * @typedef {{ id: string, title: string, kind: Kind, children: TreeNode[] }} TreeNode
 * @typedef {{ id: string, kind: 'folder'|'file', name: string, parent_id: string|null, created_at: string, updated_at: string,
 *   size?: number, mime?: string|null, status?: 'ready'|'importing'|'failed', backend?: string|null, node?: string|null, node_name?: string|null, source_url?: string|null, error?: string,
 *   progress?: { received: number, total: number|null }, download_url?: string, inline_url?: string, preview?: string|null, text?: boolean,
 *   path?: {id:string,name:string}[] }} FileItem
 * @typedef {{ used_bytes: number, count: number, quota_bytes: number, custom: boolean, max_file_bytes: number, backend: string, destinations?: {id:string,name?:string}[] }} FilesUsage
 * @typedef {{ id: string, title: string, status: string, priority: string, version: number, owner: {id:string,name:string}, mine: boolean,
 *   excerpt: string, attachment_count: number, shared?: {teams:number,users:number}, created_at: string, updated_at: string }} RequirementSummary
 * @typedef {RequirementSummary & { body: string, attachments: FileItem[], shares?: {teams:{id:string,name:string,active:boolean}[], users:{id:string,name:string,active:boolean}[]},
 *   via?: {teams:{id:string,name:string}[], direct:boolean} }} Requirement
 * @typedef {{ id: string, name: string, role: 'owner'|'member', member_count: number, invite_code?: string, created_at: string, updated_at: string }} Team
 * @typedef {'login'|'api_key'|'other'} VaultKind
 * @typedef {{ id: string, kind: VaultKind, title: string, url: string|null, username: string|null, has_secret: boolean, has_notes: boolean, version: number,
 *   owner: {id:string,name:string}, mine: boolean, shared?: {teams:number,users:number,links:number}, created_at: string, updated_at: string }} VaultItem
 * @typedef {VaultItem & { shares?: {teams:{id:string,name:string,active:boolean}[], users:{id:string,name:string,active:boolean}[]},
 *   via?: {teams:{id:string,name:string}[], direct:boolean} }} VaultDetail
 * @typedef {'req'|'vault'|'note'|'file'} ShareType
 * @typedef {{ type: ShareType, id: string, title: string, updated_at: string, owner: {id:string,name:string} }} SharedItem
 * @typedef {{ id: string, token: string, url: string|null, has_code: boolean, expires_at: string|null, max_views: number|null, view_count: number, state: string, created_at: string }} ShareLink
 * @typedef {{ teams: {id:string,name:string,active:boolean}[], users: {id:string,name:string,active:boolean}[], links: ShareLink[], public_url_configured: boolean }} ShareSettings
 */

/** 各路径所需 scope，用于 403 提示。 */
function requiredScope(method, path) {
  if (isRevealPath(path)) return 'secrets';
  if (path.endsWith('/usage') && method === 'POST') return 'usage';
  if (path.startsWith('/classifier') || path.startsWith('/admin')) return 'admin';
  if (method === 'GET') return 'read';
  return 'write';
}

/** 取密钥明文的接口。 @param {string} path */
function isRevealPath(path) {
  return /^\/vault\/[^/]+\/reveal$/.test(path);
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
      if (isRevealPath(ctx.path)) {
        return `这个令牌没有读取密钥明文的权限：需要用户在网页「设置 → API 令牌」给令牌单独勾选 \`secrets\` 权限（默认令牌没有，admin 也不包含）。不要重试，也不要尝试别的途径取明文${tail}`;
      }
      return `令牌权限不足：此操作需要 \`${requiredScope(ctx.method, ctx.path)}\` scope。请在网页「设置 → API 令牌」新建带该 scope 的令牌，再运行 \`note login\`${tail}`;
    case 404:
      return `未找到：${ctx.path}${tail}`;
    case 409:
      if (ctx.path.startsWith('/files')) return `冲突：文件还没准备好或名称冲突${tail}`;
      if (ctx.path.startsWith('/spaces/')) return `冲突：知识库不为空，不能删除${tail}`;
      if (ctx.path.startsWith('/vault/')) return `冲突：密钥条目已被其他端修改（版本号不符）。请先重新读取最新版本再修改${tail}`;
      return `冲突：笔记已被其他端修改（版本号不符）。请先重新读取最新版本再修改${tail}`;
    case 413:
      return `内容过大，被服务端拒绝${tail}`;
    case 415:
      return `文件不是文本，不能直接读取内容，请下载后查看${tail}`;
    case 429:
      return `操作太频繁或同时进行的传输太多，请稍后再试${tail}`;
    case 507:
      return `服务器磁盘空间不足${tail}`;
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
   * @param {{ query?: Record<string, any>, body?: any, auth?: boolean, raw?: { stream: ReadableStream, length: number, type?: string }, timeoutMs?: number|null }} [opts]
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
    /** @type {any} */
    let payload;
    if (opts.raw) {
      headers['content-type'] = opts.raw.type || 'application/octet-stream';
      headers['content-length'] = String(opts.raw.length);
      payload = opts.raw.stream;
    } else if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(opts.body);
    }
    const timeoutMs = opts.timeoutMs === undefined ? this.timeoutMs : opts.timeoutMs;
    let res;
    try {
      /** @type {any} */
      const init = { method, headers, body: payload };
      if (timeoutMs) init.signal = AbortSignal.timeout(timeoutMs);
      if (opts.raw) init.duplex = 'half';
      res = await this.fetch(url, init);
    } catch (err) {
      const e = /** @type {any} */ (err);
      const reason = e?.name === 'TimeoutError' ? `超时（${timeoutMs} ms）` : (e?.cause?.code || e?.cause?.errors?.[0]?.code || e?.cause?.message || e?.message || String(e));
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
   * @param {{ q?: string, scope?: string, kind?: string, status?: string, tag?: string|string[], space_id?: string, parent_id?: string, app?: string, since?: string, limit?: number, cursor?: string }} [params]
   * @returns {Promise<{ items: NoteSummary[], next_cursor: string|null }>}
   */
  listNotes(params = {}) {
    return this.request('GET', '/notes', { query: params });
  }

  /** @param {Record<string,any>} body @returns {Promise<Note>} */
  saveKnowledge(body) {
    return this.request('POST', '/knowledge', { body });
  }

  /** @param {Record<string,any>} body @returns {Promise<Space>} */
  createSpace(body) {
    return this.request('POST', '/spaces', { body });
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

  // ---------- 文件 ----------

  /**
   * 列出文件夹内容。folder 为文件夹 id 或「资料/合同」这样的路径；省略为根目录。q 为按名称搜索（全部文件夹）。
   * @param {{ folder?: string, q?: string }} [params]
   * @returns {Promise<{ folder: string|null, path: {id:string,name:string}[], items: FileItem[], usage: FilesUsage }>}
   */
  listFiles(params = {}) {
    const query = {};
    if (params.q) query.q = params.q;
    else if (params.folder) Object.assign(query, looksLikeId(params.folder) ? { parent_id: params.folder } : { path: params.folder });
    return this.request('GET', '/files', { query });
  }

  /** @param {string} id @returns {Promise<FileItem>} */
  getFile(id) {
    return this.request('GET', `/files/${encodeURIComponent(id)}`);
  }

  /** @param {string} id @param {number} [max] @returns {Promise<{id:string,name:string,mime:string,size:number,text:string,truncated:boolean}>} */
  fileText(id, max) {
    return this.request('GET', `/files/${encodeURIComponent(id)}/text`, { query: { max } });
  }

  /** @returns {Promise<FilesUsage>} */
  filesUsage() {
    return this.request('GET', '/files/usage');
  }

  /** @param {string} name @param {string} [folder] 父文件夹 id 或路径 */
  async createFolder(name, folder) {
    const parent_id = folder ? await this.resolveFolderId(folder, true) : null;
    return this.request('POST', '/files/folders', { body: { name, parent_id } });
  }

  /**
   * 上传本地文件（流式，不整体读进内存）。
   * @param {string} localPath
   * @param {{ name?: string, folder?: string, node?: string }} [opts] folder 为文件夹 id 或路径（不存在时创建）
   * @returns {Promise<FileItem>}
   */
  uploadFile(localPath, opts = {}) {
    const st = fs.statSync(localPath);
    if (!st.isFile()) throw new NoteApiError(`不是普通文件：${localPath}`, { code: 'not_file' });
    const name = opts.name || localPath.split(/[\\/]/).pop() || 'file';
    const query = { name, node: opts.node };
    if (opts.folder) Object.assign(query, looksLikeId(opts.folder) ? { parent_id: opts.folder } : { folder: opts.folder });
    const stream = /** @type {ReadableStream} */ (Readable.toWeb(fs.createReadStream(localPath)));
    // 大文件按 1 MB/s 估算超时，至少 2 分钟
    const timeoutMs = Math.max(120_000, Math.ceil(st.size / 1_000_000) * 1000);
    return this.request('POST', '/files/upload', { query, raw: { stream, length: st.size }, timeoutMs });
  }

  /**
   * 让服务器从链接转存文件（后台进行，返回 importing 状态的记录）。
   * @param {string} url @param {{ name?: string, folder?: string, node?: string }} [opts]
   * @returns {Promise<FileItem>}
   */
  importFile(url, opts = {}) {
    const body = { url, name: opts.name || undefined, node: opts.node };
    if (opts.folder) Object.assign(body, looksLikeId(opts.folder) ? { parent_id: opts.folder } : { folder: opts.folder });
    return this.request('POST', '/files/import', { body });
  }

  /** @param {string} id @param {{ name?: string, parent_id?: string|null }} body */
  patchFile(id, body) {
    return this.request('PATCH', `/files/${encodeURIComponent(id)}`, { body });
  }

  /** @param {string} id */
  deleteFile(id) {
    return this.request('DELETE', `/files/${encodeURIComponent(id)}`);
  }

  // ---------- 需求与团队 ----------

  /**
   * 列出可见的需求：scope=mine 我的、shared 别人分享给我的（含团队）、all 全部；team_id 只看分享到某个团队的。
   * @param {{ scope?: 'mine'|'shared'|'all', team_id?: string, status?: string, q?: string, limit?: number, offset?: number }} [params]
   * @returns {Promise<{ items: RequirementSummary[], next_offset: number|null }>}
   */
  listRequirements(params = {}) {
    return this.request('GET', '/requirements', { query: params });
  }

  /** @param {string} id @returns {Promise<Requirement>} */
  getRequirement(id) {
    return this.request('GET', `/requirements/${encodeURIComponent(id)}`);
  }

  /** @param {{ title: string, body?: string, status?: string, priority?: string }} body @returns {Promise<Requirement>} */
  createRequirement(body) {
    return this.request('POST', '/requirements', { body });
  }

  /** @param {string} id @param {{ title?: string, body?: string, status?: string, priority?: string, version?: number }} body @returns {Promise<Requirement>} */
  patchRequirement(id, body) {
    return this.request('PATCH', `/requirements/${encodeURIComponent(id)}`, { body });
  }

  /** 需求附件的文本内容（读者也可读）。 @param {string} id @param {string} fid @param {number} [max] */
  requirementAttachmentText(id, fid, max) {
    return this.request('GET', `/requirements/${encodeURIComponent(id)}/attachments/${encodeURIComponent(fid)}/text`, { query: { max } });
  }

  /**
   * 给自己的需求上传附件（流式）。
   * @param {string} reqId @param {string} localPath @param {{ name?: string }} [opts]
   * @returns {Promise<FileItem>}
   */
  uploadRequirementAttachment(reqId, localPath, opts = {}) {
    const st = fs.statSync(localPath);
    if (!st.isFile()) throw new NoteApiError(`不是普通文件：${localPath}`, { code: 'not_file' });
    const name = opts.name || localPath.split(/[\\/]/).pop() || 'file';
    const stream = /** @type {ReadableStream} */ (Readable.toWeb(fs.createReadStream(localPath)));
    const timeoutMs = Math.max(120_000, Math.ceil(st.size / 1_000_000) * 1000);
    return this.request('POST', '/files/upload', { query: { name, req_id: reqId }, raw: { stream, length: st.size }, timeoutMs });
  }

  /** @returns {Promise<{ items: Team[] }>} */
  listTeams() {
    return this.request('GET', '/teams');
  }

  /** 团队 id 或名称 → id（名称不区分大小写，必须唯一）。 @param {string} nameOrId */
  async resolveTeamId(nameOrId) {
    const { items } = await this.listTeams();
    const byId = items.find((t) => t.id === nameOrId);
    if (byId) return byId.id;
    const hits = items.filter((t) => t.name.toLowerCase() === nameOrId.toLowerCase());
    if (hits.length === 1) return hits[0].id;
    if (hits.length > 1) throw new NoteApiError(`有多个团队叫「${nameOrId}」，请改用团队 id`, { code: 'ambiguous_team' });
    throw new NoteApiError(`找不到团队「${nameOrId}」（只能查看自己所在的团队）`, { code: 'team_not_found' });
  }

  // ---------- 密钥箱 ----------

  /**
   * 列出密钥箱条目（只有元信息，不含明文）：scope=mine 我的、shared 别人分享给我的、all 全部。
   * @param {{ scope?: 'mine'|'shared'|'all', kind?: VaultKind, q?: string }} [params]
   * @returns {Promise<{ items: VaultItem[] }>}
   */
  listVault(params = {}) {
    return this.request('GET', '/vault', { query: params });
  }

  /** 条目元信息（不含明文）。 @param {string} id @returns {Promise<VaultDetail>} */
  getVaultItem(id) {
    return this.request('GET', `/vault/${encodeURIComponent(id)}`);
  }

  /**
   * 新建条目（需要 write）。secret、notes 由服务端加密保存。
   * @param {{ kind?: VaultKind, title: string, url?: string, username?: string, secret?: string, notes?: string }} body
   * @returns {Promise<VaultDetail>}
   */
  createVaultItem(body) {
    return this.request('POST', '/vault', { body });
  }

  /**
   * 修改条目（需要 write）。secret/notes 缺省不改，null 或空串清空；带 version 时版本不符返回 409。
   * @param {string} id
   * @param {{ kind?: VaultKind, title?: string, url?: string|null, username?: string|null, secret?: string|null, notes?: string|null, version?: number }} body
   * @returns {Promise<VaultDetail>}
   */
  patchVaultItem(id, body) {
    return this.request('PATCH', `/vault/${encodeURIComponent(id)}`, { body });
  }

  /** @param {string} id */
  deleteVaultItem(id) {
    return this.request('DELETE', `/vault/${encodeURIComponent(id)}`);
  }

  /**
   * 取明文。令牌必须单独带 `secrets` scope（admin 不算），否则 403；每次调用都会记入访问日志。
   * @param {string} id @returns {Promise<{ secret: string|null, notes: string|null }>}
   */
  revealVaultItem(id) {
    return this.request('POST', `/vault/${encodeURIComponent(id)}/reveal`);
  }

  /** 访问日志（仅所有者）。 @param {string} id @returns {Promise<{ items: {via:'web'|'token'|'public', at:string, viewer:{id:string,name:string}|null}[] }>} */
  vaultAccessLog(id) {
    return this.request('GET', `/vault/${encodeURIComponent(id)}/access-log`);
  }

  // ---------- 通用分享 ----------

  /** 别人分享给我的内容。 @param {{ type?: ShareType }} [params] @returns {Promise<{ items: SharedItem[] }>} */
  sharedWithMe(params = {}) {
    return this.request('GET', '/shares/with-me', { query: params });
  }

  /**
   * 只读查看分享给我的笔记或文件（需求、密钥箱用各自的接口）。
   * @param {'note'|'file'} type @param {string} id
   */
  viewShared(type, id) {
    return this.request('GET', `/shares/view/${encodeURIComponent(type)}/${encodeURIComponent(id)}`);
  }

  /** 自己某个资源的分享设置。 @param {ShareType} type @param {string} id @returns {Promise<ShareSettings>} */
  getShares(type, id) {
    return this.request('GET', `/shares/${encodeURIComponent(type)}/${encodeURIComponent(id)}`);
  }

  /** 整体替换分享对象（需要 write）。 @param {ShareType} type @param {string} id @param {{ teams: string[], users: string[] }} body @returns {Promise<ShareSettings>} */
  putShares(type, id, body) {
    return this.request('PUT', `/shares/${encodeURIComponent(type)}/${encodeURIComponent(id)}`, { body });
  }

  /**
   * 新建公开链接（需要 write；密钥箱条目必须带有效期）。
   * @param {ShareType} type @param {string} id @param {{ expires_in_hours?: number, code?: string, max_views?: number }} [body]
   * @returns {Promise<ShareLink>}
   */
  createShareLink(type, id, body = {}) {
    return this.request('POST', `/shares/${encodeURIComponent(type)}/${encodeURIComponent(id)}/links`, { body });
  }

  /** 撤销公开链接。 @param {string} linkId */
  revokeShareLink(linkId) {
    return this.request('DELETE', `/shares/links/${encodeURIComponent(linkId)}`);
  }

  /** 可分享的对象（所在团队与同团队成员）。 @returns {Promise<{ teams: {id:string,name:string}[], users: {id:string,name:string}[] }>} */
  shareTargets() {
    return this.request('GET', '/shares/targets');
  }

  /** 我分享出去的内容。 @returns {Promise<{ items: {type:ShareType,id:string,title:string,teams:any[],users:any[],links:ShareLink[]}[] }>} */
  myShares() {
    return this.request('GET', '/shares/mine');
  }

  /**
   * 通过签名下载地址读取文本文件开头（不需要令牌；分享来的文件没有 /text 接口时用）。
   * @param {FileItem} file @param {number} maxBytes
   * @returns {Promise<{ text: string, truncated: boolean }>}
   */
  async downloadText(file, maxBytes) {
    if (!file.download_url) throw new NoteApiError(`文件「${file.name}」没有下载地址`, { code: 'not_ready' });
    let res;
    try {
      res = await this.fetch(this.absoluteUrl(file.download_url), { headers: { 'user-agent': this.userAgent }, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (e) {
      throw new NoteApiError(`读取失败：${/** @type {any} */ (e)?.message ?? e}`, { code: 'network' });
    }
    if (!res.ok || !res.body) throw new NoteApiError(`读取失败（HTTP ${res.status}）`, { status: res.status, code: `http_${res.status}` });
    const chunks = [];
    let got = 0;
    let truncated = false;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      if (got > maxBytes) {
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
    }
    const buf = Buffer.concat(chunks).subarray(0, maxBytes);
    // 截断处可能切在多字节字符中间，去掉末尾的替换符
    let text = new TextDecoder('utf-8').decode(buf);
    if (truncated) text = text.replace(/\uFFFD+$/, '');
    return { text, truncated };
  }

  /** 下载地址（相对地址补全为绝对地址）。签名地址 7 天内有效，不需要令牌。 @param {string} rel */
  absoluteUrl(rel) {
    return new URL(rel, this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`).href;
  }

  /**
   * 把文件下载到本地路径（流式写入，先写临时文件再改名）。
   * @param {FileItem} file @param {string} target
   */
  async downloadTo(file, target) {
    if (file.status !== 'ready' || !file.download_url) {
      throw new NoteApiError(`文件「${file.name}」还没准备好（${file.status === 'importing' ? '转存中' : file.status === 'failed' ? '转存失败' : file.status}）`, { code: 'not_ready' });
    }
    let res;
    try {
      res = await this.fetch(this.absoluteUrl(file.download_url), { headers: { 'user-agent': this.userAgent } });
    } catch (e) {
      throw new NoteApiError(`下载失败：${/** @type {any} */ (e)?.message ?? e}`, { code: 'network' });
    }
    if (!res.ok || !res.body) throw new NoteApiError(`下载失败（HTTP ${res.status}）`, { status: res.status, code: `http_${res.status}` });
    fs.mkdirSync(target.replace(/[\\/][^\\/]*$/, '') || '.', { recursive: true, mode: 0o700 });
    const tmp = `${target}.part-${process.pid}`;
    try {
      await pipeline(Readable.fromWeb(/** @type {any} */ (res.body)), fs.createWriteStream(tmp, { mode: 0o600 }));
      fs.renameSync(tmp, target);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw new NoteApiError(`保存失败：${/** @type {any} */ (e)?.message ?? e}`, { code: 'write_failed' });
    }
    return { path: target, bytes: fs.statSync(target).size };
  }

  /**
   * 文件夹 id 或路径 → id（路径按名称逐级查找）。
   * @param {string} folder @param {boolean} [mustExist]
   */
  async resolveFolderId(folder, mustExist = true) {
    if (looksLikeId(folder)) return folder;
    const r = await this.listFiles({ folder });
    if (!r.folder && mustExist) throw new NoteApiError(`没有找到文件夹「${folder}」`, { status: 404, code: 'folder_not_found' });
    return r.folder;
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

/** 服务端 id 是 26 位 ULID；其他字符串按路径处理。 @param {string} s */
export function looksLikeId(s) {
  return /^[0-9A-HJKMNP-TV-Z]{26}$/i.test(s);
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
