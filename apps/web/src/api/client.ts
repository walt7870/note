import { clearToken, getBaseUrl, getToken } from '../lib/settings';
import type { Theme } from '@note/theme';
import type {
  AdminUser, ApiTokenInfo, AuthConfig, Invite, LoginResult, SiteSettings, TokenScope, User,
  Attachment, GalleryImage, Storage, FileItem, FileList, FileText, FilesUsage, NodeStatus, FileView, StorageOverview, ClassifySuggestion, NewNote, Note, NoteList, NoteSummary, SharePayload, Space, TagCount, TreeNode,
  ReqPriority, ReqStatus, Requirement, RequirementSummary, ShareTargets, Team, TeamDetail,
  MyShareItem, PublicOpen, PublicPeek, SharedFile, SharedNote, SharedWithMeItem, ShareInfo, ShareLink, ShareResType,
  VaultAccess, VaultItem, VaultKind, VaultPlain,
} from './types';

import { lang, locale, t, type Key } from '../i18n/index.ts';

const STATUSES = new Set([400, 401, 403, 404, 409, 413, 429, 501, 502]);

const hasCjk = (s: string) => /[\u3400-\u9fff]/.test(s);

/** 请求头里的界面语言：服务端据此返回中文或英文的错误说明。 */
export const ACCEPT_LANGUAGE = lang === 'en' ? 'en' : `${locale},zh;q=0.9`;

/** 按错误码给出用户可读的说明，优先于服务端原文（原文可能带内部配置名）。 */
function codeText(code: string | undefined): string {
  if (!code) return '';
  const key = `error.code.${code}` as Key;
  const s = t(key);
  return s === key ? '' : s;
}

/** 服务端原文能否直接给用户看：语言与界面一致，且不像内部配置名。 */
function usableServerMessage(msg: string): boolean {
  if (!msg || /[A-Z_]{6,}/.test(msg)) return false;
  // 英文原文里引号内可能是用户数据（如文件夹名），不算语言不一致
  return lang === 'zh' ? hasCjk(msg) : !hasCjk(msg.replace(/"[^"]*"|“[^”]*”/g, ''));
}

/** 把失败响应转成 ApiError（fetch 与 XHR 共用）。 */
export function apiErrorFrom(status: number, data: unknown): ApiError {
  const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
  const serverMsg = err?.message ?? '';
  const fallback = STATUSES.has(status) ? t(`error.status.${status}` as Key) : status >= 500 ? t('error.unavailable') : t('error.requestFailed');
  const msg = codeText(err?.code) || (usableServerMessage(serverMsg) ? serverMsg : '') || fallback;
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
    super(t('error.network'));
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
  const headers: Record<string, string> = { Accept: 'application/json', 'Accept-Language': ACCEPT_LANGUAGE };
  const token = getToken();
  if (opts.auth !== false && token) headers.Authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (opts.body instanceof FormData) body = opts.body;
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  let res: Response;
  let text: string;
  try {
    res = await fetch(buildUrl(path, opts.query, opts.baseUrl), {
      method: opts.method ?? 'GET',
      headers,
      body,
      keepalive: opts.keepalive,
      signal: opts.signal,
    });
    text = await res.text();
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new NetworkError();
  }
  // 登录跳转或服务器地址填错时，可能收到 HTTP 200 的 HTML 页面。
  if (res.ok && res.headers.get('content-type')?.includes('text/html')) {
    throw apiErrorFrom(502, null);
  }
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
  scope?: 'pending' | 'referenced' | 'materials' | 'knowledge';
  sort?: 'recent';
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
  login: async (baseUrl: string, email: string, password: string) => {
    const result = await pub<LoginResult>('POST', '/auth/login', { email, password }, baseUrl);
    if (!result?.token || !result.scopes) throw apiErrorFrom(502, null);
    return result;
  },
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
  storageOverview: () => get<StorageOverview>('/admin/storage'),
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
  listFiles: (q: { file?: string; parent_id?: string | null; q?: string; view?: FileView; offset?: number }) => get<FileList>('/files', q),
  storageNodes: () => get<{ items: NodeStatus[] }>('/files/nodes'),
  relocate: (id: string, body: { node: string; copy: boolean; request_id: string }) =>
    send<FileItem>('POST', '/files/' + encodeURIComponent(id) + '/relocate', body),
  filesUsage: () => get<FilesUsage>('/files/usage'),
  getFile: (id: string) => get<FileItem>(`/files/${encodeURIComponent(id)}`),
  createFolder: (name: string, parent_id: string | null) => send<FileItem>('POST', '/files/folders', { name, parent_id }),
  importFile: (body: { url: string; node?: string; parent_id?: string | null; name?: string }) => send<FileItem>('POST', '/files/import', body),
  patchFile: (id: string, body: { name?: string; parent_id?: string | null }) => send<FileItem>('PATCH', `/files/${encodeURIComponent(id)}`, body),
  deleteFile: (id: string) => send<unknown>('DELETE', `/files/${encodeURIComponent(id)}`),
  fileText: (id: string, max = 200_000) => get<FileText>(`/files/${encodeURIComponent(id)}/text`, { max }),
  // ---- 需求与团队 ----
  listRequirements: (q: { scope?: 'mine' | 'shared' | 'all'; team_id?: string; status?: string; q?: string; limit?: number; offset?: number }) =>
    get<{ items: RequirementSummary[]; next_offset: number | null }>('/requirements', q),
  getRequirement: (id: string) => get<Requirement>(`/requirements/${encodeURIComponent(id)}`),
  createRequirement: (body: { title: string; body?: string; status?: ReqStatus; priority?: ReqPriority }) => send<Requirement>('POST', '/requirements', body),
  patchRequirement: (id: string, body: { title?: string; body?: string; status?: ReqStatus; priority?: ReqPriority; version?: number }, keepalive = false) =>
    request<Requirement>(`/requirements/${encodeURIComponent(id)}`, { method: 'PATCH', body, keepalive }).then((r) => r.data),
  deleteRequirement: (id: string) => send<unknown>('DELETE', `/requirements/${encodeURIComponent(id)}`),
  putRequirementShares: (id: string, body: { teams: string[]; users: string[] }) => send<Requirement>('PUT', `/requirements/${encodeURIComponent(id)}/shares`, body),
  shareTargets: () => get<ShareTargets>('/shares/targets'),
  deleteRequirementAttachment: (id: string, fid: string) => send<unknown>('DELETE', `/requirements/${encodeURIComponent(id)}/attachments/${encodeURIComponent(fid)}`),
  requirementAttachmentText: (id: string, fid: string, max = 200_000) =>
    get<FileText>(`/requirements/${encodeURIComponent(id)}/attachments/${encodeURIComponent(fid)}/text`, { max }),
  // ---- 通用分享 ----
  getShares: (type: ShareResType, id: string) => get<ShareInfo>(`/shares/${type}/${encodeURIComponent(id)}`),
  putShares: (type: ShareResType, id: string, body: { teams: string[]; users: string[] }) =>
    send<ShareInfo>('PUT', `/shares/${type}/${encodeURIComponent(id)}`, body),
  createShareLink: (type: ShareResType, id: string, body: { expires_in_hours?: number | null; code?: string; max_views?: number | null }) =>
    send<ShareLink>('POST', `/shares/${type}/${encodeURIComponent(id)}/links`, body),
  revokeShareLink: (linkId: string) => send<unknown>('DELETE', `/shares/links/${encodeURIComponent(linkId)}`),
  myShares: () => get<{ items: MyShareItem[] }>('/shares/mine'),
  sharedWithMe: (type?: ShareResType) => get<{ items: SharedWithMeItem[] }>('/shares/with-me', { type }),
  sharedNote: (id: string) => get<SharedNote>(`/shares/view/note/${encodeURIComponent(id)}`),
  sharedFile: (id: string) => get<SharedFile>(`/shares/view/file/${encodeURIComponent(id)}`),
  // 公网链接：不带登录令牌（401 表示要访问码，不能当成登录失效）
  publicPeek: (token: string) => request<PublicPeek>('/public/share/peek', { method: 'POST', body: { token }, auth: false }).then((r) => r.data),
  publicOpen: (token: string, code?: string) =>
    request<PublicOpen>('/public/share/open', { method: 'POST', body: { token, code: code || undefined }, auth: false }).then((r) => r.data),

  // ---- 密钥箱 ----
  listVault: (q: { scope?: 'mine' | 'shared' | 'all'; kind?: VaultKind | ''; q?: string }) => get<{ items: VaultItem[] }>('/vault', q),
  getVaultItem: (id: string) => get<VaultItem>(`/vault/${encodeURIComponent(id)}`),
  createVaultItem: (body: { kind?: VaultKind; title: string; url?: string; username?: string; secret?: string; notes?: string }) =>
    send<VaultItem>('POST', '/vault', body),
  patchVaultItem: (id: string, body: { kind?: VaultKind; title?: string; url?: string; username?: string; secret?: string | null; notes?: string | null; version?: number }) =>
    send<VaultItem>('PATCH', `/vault/${encodeURIComponent(id)}`, body),
  deleteVaultItem: (id: string) => send<unknown>('DELETE', `/vault/${encodeURIComponent(id)}`),
  revealVaultItem: (id: string) => send<VaultPlain>('POST', `/vault/${encodeURIComponent(id)}/reveal`),
  vaultAccessLog: (id: string) => get<{ items: VaultAccess[] }>(`/vault/${encodeURIComponent(id)}/access-log`),

  listTeams: () => get<{ items: Team[] }>('/teams'),
  getTeam: (id: string) => get<TeamDetail>(`/teams/${encodeURIComponent(id)}`),
  createTeam: (name: string) => send<TeamDetail>('POST', '/teams', { name }),
  renameTeam: (id: string, name: string) => send<TeamDetail>('PATCH', `/teams/${encodeURIComponent(id)}`, { name }),
  deleteTeam: (id: string) => send<unknown>('DELETE', `/teams/${encodeURIComponent(id)}`),
  resetTeamCode: (id: string) => send<TeamDetail>('POST', `/teams/${encodeURIComponent(id)}/invite-code`),
  joinTeam: (code: string) => send<TeamDetail>('POST', '/teams/join', { code }),
  removeTeamMember: (id: string, uid: string) => send<unknown>('DELETE', `/teams/${encodeURIComponent(id)}/members/${encodeURIComponent(uid)}`),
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
  return t('error.generic');
}

export type { NoteSummary };
