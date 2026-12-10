import { clearToken, getBaseUrl, getToken } from '../lib/settings';
import type { Theme } from '@note/theme';
import type {
  AdminUser, ApiTokenInfo, AuthConfig, Invite, LoginResult, SiteSettings, TokenScope, User,
  Attachment, GalleryImage, Storage, FileItem, FileList, FileText, FilesUsage, ClassifySuggestion, NewNote, Note, NoteList, NoteSummary, SharePayload, Space, TagCount, TreeNode,
} from './types';

const STATUS_TEXT: Record<number, string> = {
  400: '提交的内容有误，请检查后重试',
  401: '登录已过期，请重新登录',
  403: '当前登录没有执行此操作的权限',
  404: '内容不存在或已被删除',
  409: '内容已在别处被修改',
  413: '文件太大，单张图片最大 20 MB',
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
  invalid_credentials: '邮箱或密码不正确',
  email_not_verified: '邮箱还没有验证，请先点开验证邮件里的链接',
  account_disabled: '这个账号已被管理员停用',
  invalid_invite: '邀请码无效、已用完或已过期',
  registration_closed: '本站暂不开放注册',
  invalid_email: '邮箱格式不正确',
  invalid_token: '链接无效或已经使用过',
  token_expired: '链接已过期',
  wrong_password: '当前密码不正确',
  rate_limited: '尝试次数太多，请稍后再试',
  last_admin: '至少要保留一个管理员',
  cannot_disable_self: '不能停用自己的账号',
  mail_disabled: '本站没有配置邮件服务，暂时无法找回密码，请联系管理员',
  invalid_scope: '权限范围不正确，只能从读取、登记使用、写入中选择',
  too_many_tokens: '令牌太多了（最多 50 个），请先吊销不用的',
  invalid_password: '密码不符合规则：6–128 个字符',
  payload_too_large: '文件太大，单张图片最大 20 MB',
  too_many_attachments: '这条笔记的图片已经到上限（50 张）',
  unsupported_type: '只能上传图片（JPEG、PNG、GIF、WebP、AVIF、HEIC、BMP）',
  too_many_transfers: '同时进行的上传和转存太多，请等前面的完成',
  blocked_url: '这个地址不允许转存（内网或保留地址）',
  insufficient_storage: '服务器磁盘空间不足，暂时不能接收文件，请联系管理员',
  storage_failed: '文件存储暂时不可用，请稍后重试',
  not_ready: '文件还没有准备好',
  length_required: '上传失败：无法确定文件大小，请重试',
};

const hasCjk = (s: string) => /[㐀-鿿]/.test(s);

/** 把失败响应转成 ApiError（fetch 与 XHR 共用）。 */
export function apiErrorFrom(status: number, data: unknown): ApiError {
  const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
  const serverMsg = err?.message ?? '';
  const fallback = STATUS_TEXT[status] ?? (status >= 500 ? '服务暂时不可用，请稍后重试' : '请求失败，请重试');
  const msg = (err?.code && CODE_TEXT[err.code]) || (hasCjk(serverMsg) && !/[A-Z_]{6,}/.test(serverMsg) ? serverMsg : '') || fallback;
  return new ApiError(status, err?.code ?? String(status), msg, data);
}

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
    if (res.status === 401 && opts.auth !== false) {
      clearToken();
      onUnauthorized();
    }
    throw apiErrorFrom(res.status, data);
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

const pub = async <T>(method: string, path: string, body?: unknown, baseUrl?: string) =>
  (await request<T>(path, { method, body, baseUrl, auth: false })).data;

export const api = {
  // ---- 账号（公开） ----
  authConfig: (baseUrl?: string) => pub<AuthConfig>('GET', '/auth/config', undefined, baseUrl),
  login: (baseUrl: string, email: string, password: string) => pub<LoginResult>('POST', '/auth/login', { email, password }, baseUrl),
  register: (body: { email: string; password: string; invite_code?: string; display_name?: string }, baseUrl?: string) =>
    pub<{ status: string }>('POST', '/auth/register', body, baseUrl),
  verifyEmail: (token: string) => pub<unknown>('POST', '/auth/verify-email', { token }),
  resendVerification: (email: string, baseUrl?: string) => pub<unknown>('POST', '/auth/resend-verification', { email }, baseUrl),
  forgotPassword: (email: string, baseUrl?: string) => pub<unknown>('POST', '/auth/forgot-password', { email }, baseUrl),
  resetPassword: (token: string, password: string) => pub<unknown>('POST', '/auth/reset-password', { token, password }),
  // ---- 当前用户 ----
  me: () => get<User>('/me'),
  patchMe: (body: { display_name: string }) => send<User>('PATCH', '/me', body),
  changePassword: (current_password: string, new_password: string) => send<unknown>('POST', '/me/password', { current_password, new_password }),
  logout: () => send<unknown>('POST', '/auth/logout'),
  listTokens: () => get<ApiTokenInfo[]>('/me/tokens'),
  createToken: (name: string, scopes: TokenScope[]) => send<ApiTokenInfo & { token: string }>('POST', '/me/tokens', { name, scopes }),
  revokeToken: (id: string) => send<unknown>('DELETE', `/me/tokens/${encodeURIComponent(id)}`),
  // ---- 管理员 ----
  listInvites: () => get<Invite[]>('/admin/invites'),
  createInvite: (body: { max_uses?: number; expires_in_days?: number; note?: string }) => send<Invite>('POST', '/admin/invites', body),
  revokeInvite: (id: string) => send<unknown>('DELETE', `/admin/invites/${encodeURIComponent(id)}`),
  listUsers: () => get<AdminUser[]>('/admin/users'),
  myStorage: () => get<Storage>('/me/storage'),
  patchUser: (id: string, body: { status?: 'active' | 'disabled'; role?: 'admin' | 'member'; email_verified?: boolean; storage_quota_mb?: number | null; files_quota_mb?: number | null }) =>
    send<AdminUser>('PATCH', `/admin/users/${encodeURIComponent(id)}`, body),
  siteSettings: () => get<SiteSettings>('/admin/settings'),
  putSiteSettings: (body: Partial<SiteSettings>) => send<SiteSettings>('PUT', '/admin/settings', body),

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
  /** 填写或修改来源链接，服务端随后异步补全。接口约定见 dev/mock/plugin.ts（服务端待实现）。 */
  setSource: (id: string, url: string) => send<Note>('PUT', `/notes/${encodeURIComponent(id)}/source`, { url }),
  classify: (id: string) => send<{ suggestions: ClassifySuggestion[] }>('POST', `/notes/${encodeURIComponent(id)}/classify`),

  listSpaces: () => get<Space[]>('/spaces'),
  createSpace: (body: { name: string; description?: string }) => send<Space>('POST', '/spaces', body),
  patchSpace: (id: string, body: { name?: string; description?: string; sort_order?: number }) =>
    send<Space>('PATCH', `/spaces/${encodeURIComponent(id)}`, body),
  deleteSpace: (id: string) => send<unknown>('DELETE', `/spaces/${encodeURIComponent(id)}`),
  tree: (id: string) => get<TreeNode[]>(`/spaces/${encodeURIComponent(id)}/tree`),
  spaceImages: (id: string, cursor?: string | null) =>
    get<{ items: GalleryImage[]; next_cursor: string | null }>(`/spaces/${encodeURIComponent(id)}/images`, { cursor, limit: 60 }),

  tags: () => get<TagCount[]>('/tags'),

  // 主题模板：GET /theme 公开，登录页也会请求；失败由调用方静默回退，不触发登出。
  siteTheme: (baseUrl?: string) =>
    request<{ site: Theme | null; updated_at: string | null }>('/theme', { auth: false, baseUrl }).then((r) => r.data),
  putSiteTheme: (t: Theme) => send<Theme>('PUT', '/theme/site', t),
  deleteSiteTheme: () => send<unknown>('DELETE', '/theme/site'),
  prefs: () => get<{ theme: Theme | null; updated_at: string | null }>('/prefs'),
  putPrefsTheme: (t: Theme | null) => send<Theme | null>('PUT', '/prefs/theme', t),
  share: (body: SharePayload) => send<Note>('POST', '/share', body),
  // ---- 文件 ----
  listFiles: (q: { parent_id?: string | null; q?: string }) => get<FileList>('/files', q),
  filesUsage: () => get<FilesUsage>('/files/usage'),
  getFile: (id: string) => get<FileItem>(`/files/${encodeURIComponent(id)}`),
  createFolder: (name: string, parent_id: string | null) => send<FileItem>('POST', '/files/folders', { name, parent_id }),
  importFile: (body: { url: string; parent_id?: string | null; name?: string }) => send<FileItem>('POST', '/files/import', body),
  patchFile: (id: string, body: { name?: string; parent_id?: string | null }) => send<FileItem>('PATCH', `/files/${encodeURIComponent(id)}`, body),
  deleteFile: (id: string) => send<unknown>('DELETE', `/files/${encodeURIComponent(id)}`),
  fileText: (id: string, max = 200_000) => get<FileText>(`/files/${encodeURIComponent(id)}/text`, { max }),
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

/** 401 时清掉登录状态（XHR 上传用）。 */
export function handleUnauthorized() {
  clearToken();
  onUnauthorized();
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError || e instanceof NetworkError) return e.message;
  return '操作失败，请重试';
}

export type { NoteSummary };
