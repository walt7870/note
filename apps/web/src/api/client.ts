import { clearToken, getBaseUrl, getToken } from '../lib/settings';
import type {
  Attachment, ClassifySuggestion, NewNote, Note, NoteList, NoteSummary, SharePayload, Space, TagCount, TreeNode,
} from './types';

const STATUS_TEXT: Record<number, string> = {
  400: '提交的内容有误，请检查后重试',
  401: '登录已过期，请重新登录',
  403: '当前登录没有执行此操作的权限',
  404: '内容不存在或已被删除',
  409: '内容已在别处被修改',
  413: '文件太大，单个图片最大 10 MB',
  429: '操作太频繁，请稍后再试',
  501: '服务端未开启此功能',
  502: '上游服务暂时不可用，请稍后重试',
};

// 按错误码给出用户可读的说明，优先于服务端原文（原文可能带内部配置名）。
const CODE_TEXT: Record<string, string> = {
  login_disabled: '服务端还没有设置登录密码，暂时无法登录',
  move_cycle: '不能移动到它自己或它的子目录里',
  classifier_not_configured: '未配置分类服务',
  classifier_failed: '分类服务暂时不可用，请稍后重试',
  invalid_password: '密码不正确',
  payload_too_large: '文件太大，单个图片最大 10 MB',
  unsupported_type: '只能上传图片（JPEG、PNG、GIF、WebP、AVIF、HEIC、BMP）',
};

const hasCjk = (s: string) => /[㐀-鿿]/.test(s);

export class ApiError extends Error {
  status: number;
  code: string;
  body: unknown;
  constructor(status: number, code: string, message: string, body: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

/** 请求没有到达服务端（断网、地址错误、跨域被拒）。 */
export class NetworkError extends Error {
  constructor() {
    super('无法连接服务器，请检查网络或服务器地址');
  }
}

type Unauthorized = () => void;
let onUnauthorized: Unauthorized = () => {};
export function setUnauthorizedHandler(fn: Unauthorized) {
  onUnauthorized = fn;
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  query?: Record<string, string | number | string[] | undefined | null>;
  baseUrl?: string;
  auth?: boolean;
  keepalive?: boolean;
  signal?: AbortSignal;
}

export function buildUrl(path: string, query?: RequestOptions['query'], baseUrl = getBaseUrl()) {
  const url = new URL(baseUrl.replace(/\/+$/, '') + path);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === '') continue;
      if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, x));
      else url.searchParams.set(k, String(v));
    }
  }
  return url.href;
}

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<{ data: T; status: number }> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const token = getToken();
  if (opts.auth !== false && token) headers.Authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (opts.body instanceof FormData) body = opts.body;
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await fetch(buildUrl(path, opts.query, opts.baseUrl), {
      method: opts.method ?? 'GET',
      headers,
      body,
      keepalive: opts.keepalive,
      signal: opts.signal,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new NetworkError();
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    const serverMsg = err?.message ?? '';
    const fallback = STATUS_TEXT[res.status] ?? (res.status >= 500 ? '服务暂时不可用，请稍后重试' : '请求失败，请重试');
    const msg = (err?.code && CODE_TEXT[err.code]) || (hasCjk(serverMsg) && !/[A-Z_]{6,}/.test(serverMsg) ? serverMsg : '') || fallback;
    if (res.status === 401 && opts.auth !== false) {
      clearToken();
      onUnauthorized();
    }
    throw new ApiError(res.status, err?.code ?? String(res.status), msg, data);
  }
  return { data: data as T, status: res.status };
}

const get = async <T>(path: string, query?: RequestOptions['query']) => (await request<T>(path, { query })).data;
const send = async <T>(method: string, path: string, body?: unknown) => (await request<T>(path, { method, body })).data;

export interface ListQuery {
  q?: string;
  kind?: string;
  status?: string;
  tag?: string[];
  space_id?: string;
  parent_id?: string;
  app?: string;
  since?: string;
  limit?: number;
  cursor?: string | null;
}

export const api = {
  login: (baseUrl: string, password: string) =>
    request<{ token: string; scopes: string }>('/auth/login', { method: 'POST', body: { password }, baseUrl, auth: false }).then((r) => r.data),
  health: (baseUrl: string) => request<{ ok: boolean; version: string }>('/health', { baseUrl, auth: false }).then((r) => r.data),

  listNotes: (q: ListQuery) => get<NoteList>('/notes', q as RequestOptions['query']),
  getNote: (id: string) => get<Note>(`/notes/${encodeURIComponent(id)}`),
  createNote: (n: NewNote) => request<Note>('/notes', { method: 'POST', body: n }),
  patchNote: (id: string, patch: Partial<Pick<Note, 'title' | 'body_md' | 'tags' | 'status' | 'visibility' | 'kind'>> & { version: number }, keepalive = false) =>
    request<Note>(`/notes/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch, keepalive }).then((r) => r.data),
  deleteNote: (id: string, purge = false) => send<unknown>('DELETE', `/notes/${encodeURIComponent(id)}${purge ? '?purge=1' : ''}`),
  moveNote: (id: string, body: { space_id: string | null; parent_id: string | null; sort_order?: number }) =>
    send<Note>('POST', `/notes/${encodeURIComponent(id)}/move`, body),
  enrich: (id: string) => send<unknown>('POST', `/notes/${encodeURIComponent(id)}/enrich`),
  classify: (id: string) => send<{ suggestions: ClassifySuggestion[] }>('POST', `/notes/${encodeURIComponent(id)}/classify`),

  listSpaces: () => get<Space[]>('/spaces'),
  createSpace: (body: { name: string; description?: string }) => send<Space>('POST', '/spaces', body),
  patchSpace: (id: string, body: { name?: string; description?: string; sort_order?: number }) =>
    send<Space>('PATCH', `/spaces/${encodeURIComponent(id)}`, body),
  deleteSpace: (id: string) => send<unknown>('DELETE', `/spaces/${encodeURIComponent(id)}`),
  tree: (id: string) => get<TreeNode[]>(`/spaces/${encodeURIComponent(id)}/tree`),

  tags: () => get<TagCount[]>('/tags'),
  share: (body: SharePayload) => send<Note>('POST', '/share', body),
  upload: (file: Blob, name: string, noteId?: string) => {
    const fd = new FormData();
    fd.append('file', file, name);
    if (noteId) fd.append('note_id', noteId);
    return send<Attachment>('POST', '/attachments', fd);
  },
};

/** 附件 url 可能是相对路径，按接口地址解析成绝对地址。 */
export function resolveAssetUrl(url: string): string {
  if (/^(https?:|data:|blob:)/i.test(url)) return url;
  const base = getBaseUrl();
  return new URL(url, base.endsWith('/') ? base : base + '/').href;
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError || e instanceof NetworkError) return e.message;
  return '操作失败，请重试';
}

export type { NoteSummary };
