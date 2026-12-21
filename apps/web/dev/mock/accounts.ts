// 模拟「多用户与账号（v1）」接口（docs/API.md 末尾）。只在 dev 服务中使用。
// 预置账号（密码都满足「至少 6 个字符」的规则）：
//   admin@note.test   / admin-pass-2026    管理员「林舟」
//   member@note.test  / member-pass-2026   普通用户「周小满」
//   new@note.test     / new-pass-2026      未验证邮箱（登录返回 403 email_not_verified）
//   old@note.test     / old-pass-2026      已停用
// 固定会话令牌，方便脚本直接进入：mock-token（管理员）、mock-token-writer（普通用户）。
// 固定链接令牌：#/verify?token=demo-verify（验证 new@）、#/reset?token=demo-reset（重置 member@）；
//   expired-verify / expired-reset 返回「已过期」。
// 调试入口（不属于 API.md）：GET /__mock/mail 查看「已发送」的邮件和链接。
// 约定里没写死、由 mock 先行假定的地方（需服务端确认）：
//   验证与重置令牌过期返回 400 token_expired，无效返回 400 invalid_token；密码不合规返回 400 invalid_password；
//   注册关闭返回 403 registration_closed；停用账号登录返回 403 account_disabled；
//   PATCH /admin/users/:id 额外接受 {email_verified: true}（未配置邮件时由管理员手动标记已验证）。
import { filesStorageOf, setFilesQuota } from './files.ts';

export interface MockUser {
  id: string;
  email: string;
  password: string;
  display_name: string;
  role: 'admin' | 'member';
  status: 'active' | 'disabled';
  email_verified_at: string | null;
  created_at: string;
  last_login_at: string | null;
}
interface Session {
  userId: string;
  scopes: string;
  expires_at: string;
}
interface ApiToken {
  id: string;
  user_id: string;
  name: string;
  scopes: string[];
  created_at: string;
  last_used_at: string | null;
  value: string;
}
interface Invite {
  id: string;
  code: string;
  invite_url: string;
  max_uses: number;
  used_count: number;
  status?: 'active' | 'used_up' | 'expired' | 'revoked';
  note: string | null;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  used_by: { email: string; at: string }[];
}
interface LinkToken {
  userId: string;
  kind: 'verify' | 'reset';
  expires: number;
  used: boolean;
}

const DAY = 86400000;
const iso = (t: number) => new Date(t).toISOString();
const now = () => new Date().toISOString();
const PUBLIC_URL = 'http://127.0.0.1:5173/';
let counter = 0;
const id = (p: string) => `${p}_${Date.now().toString(36)}${(++counter).toString(36)}`.toUpperCase();
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const code12 = () => Array.from({ length: 12 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
const tokenValue = () => 'nt_' + Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');

let users: MockUser[] = [];
let sessions = new Map<string, Session>();
let apiTokens: ApiToken[] = [];
let invites: Invite[] = [];
let links = new Map<string, LinkToken>();
let settings = { registration: 'invite' as 'invite' | 'open' | 'closed', site_name: '笔记' };
let mails: { to: string; subject: string; link: string | null; at: string }[] = [];
let failures = new Map<string, number>();
export let prefsByUser = new Map<string, { value: unknown; at: string | null }>();

export function resetAccounts() {
  const t = Date.now();
  users = [
    { id: 'U_ADMIN', email: 'admin@note.test', password: 'admin-pass-2026', display_name: '林舟', role: 'admin', status: 'active', email_verified_at: iso(t - 90 * DAY), created_at: iso(t - 90 * DAY), last_login_at: iso(t - 3600000) },
    { id: 'U_MEMBER', email: 'member@note.test', password: 'member-pass-2026', display_name: '周小满', role: 'member', status: 'active', email_verified_at: iso(t - 30 * DAY), created_at: iso(t - 30 * DAY), last_login_at: iso(t - 2 * DAY) },
    { id: 'U_NEW', email: 'new@note.test', password: 'new-pass-2026', display_name: '', role: 'member', status: 'active', email_verified_at: null, created_at: iso(t - 3600000), last_login_at: null },
    { id: 'U_OLD', email: 'old@note.test', password: 'old-pass-2026', display_name: '老同事', role: 'member', status: 'disabled', email_verified_at: iso(t - 200 * DAY), created_at: iso(t - 200 * DAY), last_login_at: iso(t - 60 * DAY) },
  ];
  sessions = new Map([
    ['mock-token', { userId: 'U_ADMIN', scopes: 'read,usage,write,admin', expires_at: iso(t + 30 * DAY) }],
    ['mock-token-writer', { userId: 'U_MEMBER', scopes: 'read,usage,write', expires_at: iso(t + 30 * DAY) }],
  ]);
  apiTokens = [
    { id: 'T_CLI', user_id: 'U_ADMIN', name: '笔记 CLI（MacBook）', scopes: ['read', 'usage', 'write'], created_at: iso(t - 20 * DAY), last_used_at: iso(t - 7200000), value: tokenValue() },
    { id: 'T_MCP', user_id: 'U_ADMIN', name: 'Claude MCP 只读', scopes: ['read'], created_at: iso(t - 5 * DAY), last_used_at: null, value: tokenValue() },
  ];
  const inv = (code: string, max: number, uses: number, created: number, expires: number, note: string | null, used: string[] = [], revoked = false): Invite => ({
    id: id('INV'), code, invite_url: `${PUBLIC_URL}#/register?invite=${code}`, max_uses: max, used_count: uses, note, created_at: iso(created), expires_at: iso(expires),
    revoked_at: revoked ? iso(created + DAY) : null, used_by: used.map((email, i) => ({ email, at: iso(created + (i + 1) * 3600000) })),
  });
  invites = [
    inv('K7MX3QPRT9WD', 5, 2, t - 2 * DAY, t + 5 * DAY, '组里同学', ['member@note.test']),
    inv('H4NC8VZ2LBQE', 1, 0, t - DAY, t + 6 * DAY, null),
    inv('P2RT6YWAXM3S', 1, 1, t - 20 * DAY, t - 13 * DAY, '已用完', ['new@note.test']),
    inv('Z9QW4ENBGT7K', 3, 0, t - 10 * DAY, t + 20 * DAY, '作废示例', [], true),
  ];
  links = new Map([
    ['demo-verify', { userId: 'U_NEW', kind: 'verify', expires: t + DAY, used: false }],
    ['demo-reset', { userId: 'U_MEMBER', kind: 'reset', expires: t + 1800000, used: false }],
    ['expired-verify', { userId: 'U_NEW', kind: 'verify', expires: t - 1000, used: false }],
    ['expired-reset', { userId: 'U_MEMBER', kind: 'reset', expires: t - 1000, used: false }],
  ]);
  settings = { registration: 'invite', site_name: '笔记' };
  mails = [];
  failures = new Map();
  prefsByUser = new Map();
}
resetAccounts();

/** 需求与团队模拟用：按 id 取账号（名字、邮箱）。 */
export function mockUserById(id: string): MockUser | undefined {
  return users.find((u) => u.id === id);
}

export function sessionOf(auth: string | undefined): { user: MockUser; scopes: string[]; token: string } | null {
  const tok = auth?.replace(/^Bearer /, '') ?? '';
  const s = sessions.get(tok);
  if (s) {
    const user = users.find((u) => u.id === s.userId);
    if (!user || user.status !== 'active') return null;
    return { user, scopes: s.scopes.split(','), token: tok };
  }
  const t = apiTokens.find((x) => x.value === tok);
  if (t) {
    const user = users.find((u) => u.id === t.user_id);
    if (!user || user.status !== 'active') return null;
    t.last_used_at = now();
    return { user, scopes: t.scopes, token: tok };
  }
  return null;
}

const publicUser = (u: MockUser) => ({ id: u.id, email: u.email, display_name: u.display_name, role: u.role, created_at: u.created_at });
// 图片空间：管理员单独设置的上限（字节）；已用量由 plugin 注入（按该用户笔记里的附件统计）
const DEFAULT_QUOTA = 2048 * 1024 * 1024;
const quotas = new Map<string, number>();
let usedOf: (uid: string) => { used_bytes: number; count: number } = () => ({ used_bytes: 0, count: 0 });
export function setStorageCounter(fn: typeof usedOf) {
  usedOf = fn;
}
export const storageOf = (uid: string) => ({ ...usedOf(uid), quota_bytes: quotas.get(uid) ?? DEFAULT_QUOTA, custom: quotas.has(uid) });
const adminUser = (u: MockUser) => ({ ...publicUser(u), status: u.status, email_verified: !!u.email_verified_at, email_verified_at: u.email_verified_at, last_login_at: u.last_login_at, storage: storageOf(u.id), files_storage: filesStorageOf(u.id) });

function passwordProblem(pw: unknown, email: string): string | null {
  if (typeof pw !== 'string' || [...pw].length < 6) return '密码至少 6 个字符';
  if ([...pw].length > 128) return '密码最多 128 个字符';
  void email;
  return null;
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function mail(to: string, subject: string, link: string | null) {
  mails.unshift({ to, subject, link, at: now() });
  console.log(`[mock 邮件] ${to}：${subject}${link ? ' ' + link : ''}`);
}
function newLink(userId: string, kind: 'verify' | 'reset') {
  const t = 'tk' + Math.random().toString(36).slice(2, 12);
  links.set(t, { userId, kind, expires: Date.now() + (kind === 'verify' ? DAY : 1800000), used: false });
  return `${PUBLIC_URL}#/${kind}?token=${t}`;
}
function useLink(token: unknown, kind: 'verify' | 'reset'): { ok: true; user: MockUser; l: LinkToken } | { ok: false; code: string; message: string } {
  const l = typeof token === 'string' ? links.get(token) : undefined;
  if (!l || l.kind !== kind || l.used) return { ok: false, code: 'invalid_token', message: '链接无效或已使用' };
  if (l.expires < Date.now()) return { ok: false, code: 'token_expired', message: '链接已过期' };
  const user = users.find((u) => u.id === l.userId);
  if (!user) return { ok: false, code: 'invalid_token', message: '链接无效' };
  return { ok: true, user, l };
}

type Send = (status: number, body?: unknown) => void;
type Fail = (status: number, code: string, message: string) => void;

/** 公开接口。处理了返回 true。 */
export function handlePublic(path: string, method: string, body: Record<string, unknown>, send: Send, fail: Fail): boolean {
  if (path === '/__mock/mail' && method === 'GET') return send(200, mails), true;
  if (path === '/auth/config' && method === 'GET') return send(200, { registration: settings.registration, site_name: settings.site_name, mail_enabled: true }), true;

  if (path === '/auth/login' && method === 'POST') {
    const email = String(body.email ?? '').trim().toLowerCase();
    const n = failures.get(email) ?? 0;
    if (n >= 8) return fail(429, 'rate_limited', 'too many attempts'), true;
    const u = users.find((x) => x.email === email);
    if (!u || u.password !== body.password) {
      failures.set(email, n + 1);
      return fail(401, 'invalid_credentials', 'invalid email or password'), true;
    }
    if (u.status === 'disabled') return fail(403, 'account_disabled', 'account disabled'), true;
    if (!u.email_verified_at) return fail(403, 'email_not_verified', 'email not verified'), true;
    failures.delete(email);
    const token = 'sess_' + Math.random().toString(36).slice(2);
    const scopes = u.role === 'admin' ? 'read,usage,write,admin' : 'read,usage,write';
    const expires_at = iso(Date.now() + 30 * DAY);
    sessions.set(token, { userId: u.id, scopes, expires_at });
    u.last_login_at = now();
    return send(200, { token, scopes, expires_at, user: publicUser(u) }), true;
  }

  if (path === '/auth/register' && method === 'POST') {
    if (settings.registration === 'closed') return fail(403, 'registration_closed', 'registration closed'), true;
    const email = String(body.email ?? '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return fail(400, 'invalid_email', '邮箱格式不正确'), true;
    const problem = passwordProblem(body.password, email);
    if (problem) return fail(400, 'invalid_password', problem), true;
    let inv: Invite | undefined;
    if (settings.registration === 'invite' || body.invite_code) {
      const c = String(body.invite_code ?? '').trim().toUpperCase();
      inv = invites.find((i) => i.code === c);
      if (!inv || inv.revoked_at || inv.used_count >= inv.max_uses || Date.parse(inv.expires_at) < Date.now()) {
        if (settings.registration === 'invite') return fail(400, 'invalid_invite', 'invalid invite'), true;
        inv = undefined;
      }
    }
    const exists = users.find((u) => u.email === email);
    if (exists) {
      mail(email, '有人尝试用你的邮箱注册笔记', null);
      return send(201, { status: 'verification_sent' }), true;
    }
    const u: MockUser = { id: id('U'), email, password: String(body.password), display_name: String(body.display_name ?? '').trim().slice(0, 40), role: 'member', status: 'active', email_verified_at: null, created_at: now(), last_login_at: null };
    users.push(u);
    if (inv) {
      inv.used_count += 1;
      inv.used_by.push({ email, at: now() });
    }
    mail(email, '验证你的邮箱', newLink(u.id, 'verify'));
    return send(201, { status: 'verification_sent' }), true;
  }

  if (path === '/auth/verify-email' && method === 'POST') {
    const r = useLink(body.token, 'verify');
    if (!r.ok) return fail(400, r.code, r.message), true;
    r.l.used = true;
    r.user.email_verified_at ??= now();
    return send(200, { ok: true, email: r.user.email }), true;
  }
  if (path === '/auth/resend-verification' && method === 'POST') {
    const u = users.find((x) => x.email === String(body.email ?? '').trim().toLowerCase());
    if (u && !u.email_verified_at) mail(u.email, '验证你的邮箱', newLink(u.id, 'verify'));
    return send(200, { ok: true }), true;
  }
  if (path === '/auth/forgot-password' && method === 'POST') {
    const u = users.find((x) => x.email === String(body.email ?? '').trim().toLowerCase());
    if (u && u.status === 'active') mail(u.email, '重置笔记密码', newLink(u.id, 'reset'));
    return send(200, { ok: true }), true;
  }
  if (path === '/auth/reset-password' && method === 'POST') {
    const r = useLink(body.token, 'reset');
    if (!r.ok) return fail(400, r.code, r.message), true;
    const problem = passwordProblem(body.password, r.user.email);
    if (problem) return fail(400, 'invalid_password', problem), true;
    r.l.used = true;
    r.user.password = String(body.password);
    r.user.email_verified_at ??= now();
    for (const [k, s] of sessions) if (s.userId === r.user.id && !k.startsWith('mock-token')) sessions.delete(k);
    return send(200, { ok: true }), true;
  }
  return false;
}

/** 需要登录的账号接口。 */
export function handleAuthed(
  path: string,
  method: string,
  body: Record<string, unknown>,
  me: { user: MockUser; scopes: string[]; token: string },
  send: Send,
  fail: Fail,
): boolean {
  const need = (scope: string) => {
    if (me.scopes.includes(scope)) return true;
    fail(403, 'forbidden', `${scope} scope required`);
    return false;
  };
  let m: RegExpMatchArray | null;
  if (path === '/auth/logout' && method === 'POST') {
    if (!me.token.startsWith('mock-token')) sessions.delete(me.token);
    return send(204), true;
  }
  if (path === '/me' && method === 'GET') return send(200, publicUser(me.user)), true;
  if (path === '/me/storage' && method === 'GET') return send(200, storageOf(me.user.id)), true;
  if (path === '/me' && method === 'PATCH') {
    if (!need('write')) return true;
    const name = String(body.display_name ?? '').trim();
    if ([...name].length > 40) return fail(400, 'invalid_display_name', '昵称最多 40 个字符'), true;
    me.user.display_name = name;
    return send(200, publicUser(me.user)), true;
  }
  if (path === '/me/password' && method === 'POST') {
    if (!need('write')) return true;
    if (body.current_password !== me.user.password) return fail(403, 'wrong_password', '当前密码不正确'), true;
    const problem = passwordProblem(body.new_password, me.user.email);
    if (problem) return fail(400, 'invalid_password', problem), true;
    me.user.password = String(body.new_password);
    for (const [k, s] of sessions) if (s.userId === me.user.id && k !== me.token && !k.startsWith('mock-token')) sessions.delete(k);
    return send(200, { ok: true }), true;
  }
  if (path === '/me/tokens' && method === 'GET') {
    if (!need('write')) return true;
    return send(200, apiTokens.filter((t) => t.user_id === me.user.id).map(({ value, user_id, ...t }) => (void value, void user_id, t))), true;
  }
  if (path === '/me/tokens' && method === 'POST') {
    if (!need('write')) return true;
    const name = String(body.name ?? '').trim();
    const scopes = Array.isArray(body.scopes) ? body.scopes.map(String) : String(body.scopes ?? '').split(',').filter(Boolean);
    if (!name || [...name].length > 60) return fail(400, 'invalid_name', '名称为 1–60 个字符'), true;
    if (!scopes.length || scopes.some((s) => !['read', 'usage', 'write'].includes(s))) return fail(400, 'invalid_scope', '权限只能是 read、usage、write'), true;
    const t: ApiToken = { id: id('T'), user_id: me.user.id, name, scopes, created_at: now(), last_used_at: null, value: tokenValue() };
    apiTokens.unshift(t);
    const { user_id, ...out } = t;
    void user_id;
    return send(201, { ...out, token: t.value }), true;
  }
  if ((m = path.match(/^\/me\/tokens\/([^/]+)$/)) && method === 'DELETE') {
    if (!need('write')) return true;
    const i = apiTokens.findIndex((t) => t.id === m![1] && t.user_id === me.user.id);
    if (i < 0) return fail(404, 'not_found', 'not found'), true;
    apiTokens.splice(i, 1);
    return send(204), true;
  }

  if (!path.startsWith('/admin/')) return false;
  if (!need('admin')) return true;
  if (path === '/admin/invites' && method === 'GET')
    return send(200, invites.map((i) => ({ ...i, status: i.revoked_at ? 'revoked' : i.used_count >= i.max_uses ? 'used_up' : Date.parse(i.expires_at) < Date.now() ? 'expired' : 'active' }))), true;
  if (path === '/admin/invites' && method === 'POST') {
    const max = body.max_uses === undefined ? 1 : Number(body.max_uses);
    const days = body.expires_in_days === undefined ? 7 : Number(body.expires_in_days);
    if (!Number.isInteger(max) || max < 1 || max > 100) return fail(400, 'invalid_max_uses', '使用次数为 1–100'), true;
    if (!Number.isInteger(days) || days < 1 || days > 90) return fail(400, 'invalid_expires', '有效期为 1–90 天'), true;
    const code = code12();
    const inv: Invite = { id: id('INV'), code, invite_url: `${PUBLIC_URL}#/register?invite=${code}`, max_uses: max, used_count: 0, note: body.note ? String(body.note).slice(0, 60) : null, created_at: now(), expires_at: iso(Date.now() + days * DAY), revoked_at: null, used_by: [] };
    invites.unshift(inv);
    return send(201, inv), true;
  }
  if ((m = path.match(/^\/admin\/invites\/([^/]+)$/)) && method === 'DELETE') {
    const inv = invites.find((i) => i.id === m![1]);
    if (!inv) return fail(404, 'not_found', 'not found'), true;
    inv.revoked_at ??= now();
    return send(204), true;
  }
  if (path === '/admin/users' && method === 'GET') return send(200, users.map(adminUser)), true;
  if ((m = path.match(/^\/admin\/users\/([^/]+)$/)) && method === 'PATCH') {
    const u = users.find((x) => x.id === m![1]);
    if (!u) return fail(404, 'not_found', 'not found'), true;
    const admins = users.filter((x) => x.role === 'admin' && x.status === 'active');
    if (body.status === 'disabled' && u.id === me.user.id) return fail(400, 'cannot_disable_self', '不能停用自己'), true;
    const losesAdmin = (body.role === 'member' || body.status === 'disabled') && u.role === 'admin' && u.status === 'active';
    if (losesAdmin && admins.length <= 1) return fail(409, 'last_admin', '至少要保留一个管理员'), true;
    if (body.status === 'active' || body.status === 'disabled') u.status = body.status;
    if (body.role === 'admin' || body.role === 'member') u.role = body.role;
    if (body.email_verified === true) u.email_verified_at ??= now();
    if (body.storage_quota_mb === null) quotas.delete(u.id);
    else if (body.storage_quota_mb !== undefined) {
      const n = Number(body.storage_quota_mb);
      if (!Number.isInteger(n) || n < 1 || n > 1048576) return fail(400, 'bad_request', 'storage_quota_mb 必须是 1 到 1048576 之间的整数，或 null'), true;
      quotas.set(u.id, n * 1024 * 1024);
    }
    if (body.files_quota_mb === null) setFilesQuota(u.id, null);
    else if (body.files_quota_mb !== undefined) {
      const n = Number(body.files_quota_mb);
      if (!Number.isInteger(n) || n < 1 || n > 16777216) return fail(400, 'bad_request', 'files_quota_mb 必须是 1 到 16777216 之间的整数，或 null'), true;
      setFilesQuota(u.id, n);
    }
    if (u.status === 'disabled') for (const [k, s] of sessions) if (s.userId === u.id && !k.startsWith('mock-token')) sessions.delete(k);
    return send(200, adminUser(u)), true;
  }
  if (path === '/admin/settings' && method === 'GET') return send(200, settings), true;
  if (path === '/admin/settings' && method === 'PUT') {
    const reg = body.registration;
    if (reg !== undefined && reg !== 'invite' && reg !== 'open' && reg !== 'closed') return fail(400, 'invalid_registration', 'registration'), true;
    const name = body.site_name === undefined ? settings.site_name : String(body.site_name).trim();
    if (!name || [...name].length > 40) return fail(400, 'invalid_site_name', '站点名称为 1–40 个字符'), true;
    settings = { registration: (reg as typeof settings.registration) ?? settings.registration, site_name: name };
    return send(200, settings), true;
  }
  return false;
}
