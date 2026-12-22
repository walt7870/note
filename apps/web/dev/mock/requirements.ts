// 模拟「需求」与「团队」接口（docs/API.md「需求」「团队」）。规则与服务端一致：
// - 作者可读写，接收方只读；读不到一律 404。
// - 分享给团队：作者与读者当前都是团队成员才可见；分享给个人：两人当前同在某个团队才可见。
// - 附件存在作者的「文件」里（parent_id 为 req:<id>），不出现在「文件」列表。
// 预置：管理员「林舟」与普通用户「周小满」同在「产品组」（林舟是所有者），另有几位只在 mock 里存在的同事。
// 调试邀请码：PRODUCT123（产品组）、DESIGN2026（设计评审，周小满是所有者）。
import { addReqFile, deleteReqFiles, isTextMime, reqFileText, reqFiles, setReqUploadCheck } from './files.ts';
import { mockUserById } from './accounts.ts';

type Send = (status: number, body?: unknown) => void;
type Fail = (status: number, code: string, message: string) => void;

interface Team {
  id: string;
  name: string;
  invite_code: string;
  created_at: string;
  updated_at: string;
  members: { user: string; role: 'owner' | 'member'; joined_at: string }[];
}
interface Req {
  id: string;
  user: string;
  title: string;
  body: string;
  status: string;
  priority: string;
  version: number;
  created_at: string;
  updated_at: string;
  shares: { type: 'team' | 'user'; id: string }[];
}

const STATUSES = ['draft', 'open', 'doing', 'done', 'closed'];
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const iso = (minutesAgo = 0) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
let seq = 0;
const newId = (p: string) => `${p}${Date.now().toString(36).toUpperCase()}${(++seq).toString(36).toUpperCase().padStart(3, '0')}`;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 10 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');

/** 只在 mock 里存在的同事（没有登录账号）。 */
const EXTRA: Record<string, { name: string; email: string }> = {
  U_CHEN: { name: '陈一鸣', email: 'chen@note.test' },
  U_SU: { name: '苏晴', email: 'su@note.test' },
};
function person(id: string) {
  const u = mockUserById(id);
  if (u) return { name: u.display_name || u.email.split('@')[0], email: u.email, active: u.status === 'active' };
  const x = EXTRA[id];
  return x ? { ...x, active: true } : { name: id, email: '', active: false };
}

let teams: Team[] = [];
let reqs: Req[] = [];

export function resetRequirements() {
  teams = [
    {
      id: 'T_PRODUCT', name: '产品组', invite_code: 'PRODUCT123', created_at: iso(20000), updated_at: iso(20000),
      members: [
        { user: 'U_ADMIN', role: 'owner', joined_at: iso(20000) },
        { user: 'U_MEMBER', role: 'member', joined_at: iso(15000) },
        { user: 'U_CHEN', role: 'member', joined_at: iso(12000) },
      ],
    },
    {
      id: 'T_DESIGN', name: '设计评审', invite_code: 'DESIGN2026', created_at: iso(9000), updated_at: iso(9000),
      members: [
        { user: 'U_MEMBER', role: 'owner', joined_at: iso(9000) },
        { user: 'U_ADMIN', role: 'member', joined_at: iso(8000) },
        { user: 'U_SU', role: 'member', joined_at: iso(7000) },
      ],
    },
  ];
  const r = (o: Partial<Req> & Pick<Req, 'id' | 'user' | 'title'>, minutesAgo: number): Req => ({
    body: '', status: 'open', priority: 'normal', version: 1, created_at: iso(minutesAgo + 600), updated_at: iso(minutesAgo), shares: [], ...o,
  });
  reqs = [
    r({
      id: 'R_EXPORT', user: 'U_ADMIN', title: '笔记批量导出为 PDF 和 Word', status: 'doing', priority: 'high', version: 3,
      body: '## 背景\n\n周报和对外分享时，需要把一组笔记整理成一份文档发出去，现在只能逐篇复制。\n\n## 期望\n\n- 在知识库里多选笔记，一次导出为 **PDF** 或 **Word**\n- 保留标题层级、图片和代码块\n- 导出前可以调整顺序\n\n## 验收\n\n1. 选 20 篇以内的笔记能在 10 秒内导出\n2. 中文排版不乱码',
      shares: [{ type: 'team', id: 'T_PRODUCT' }],
    }, 45),
    r({
      id: 'R_SEARCH', user: 'U_ADMIN', title: '搜索支持按来源和时间筛选', status: 'open', priority: 'normal',
      body: '搜索结果太多时，希望能按「来自小红书 / B 站」和「最近一周」缩小范围。',
      shares: [{ type: 'user', id: 'U_MEMBER' }],
    }, 300),
    r({ id: 'R_DRAFT', user: 'U_ADMIN', title: '手机上速记支持语音输入', status: 'draft', priority: 'low', body: '还在想：系统输入法已经有语音，是否还需要单独做？' }, 1400),
    r({
      id: 'R_ONBOARD', user: 'U_MEMBER', title: '新同事入职的资料清单模板', status: 'open', priority: 'urgent',
      body: '希望在团队里有一份固定的入职资料清单，新人加入后照着看。附件是现在零散的几份文档。\n\n- 账号开通\n- 常用工具\n- 周会安排',
      shares: [{ type: 'team', id: 'T_PRODUCT' }],
    }, 120),
    r({
      id: 'R_DARK', user: 'U_MEMBER', title: '深色模式下代码块对比度不够', status: 'done', priority: 'normal',
      body: '深色主题里代码块的注释颜色太暗，投屏时看不清。',
      shares: [{ type: 'team', id: 'T_DESIGN' }],
    }, 5000),
    r({
      id: 'R_SU', user: 'U_SU', title: '图片标注：在截图上画框和写字', status: 'open', priority: 'high',
      body: '反馈问题时经常要截图标注，希望能直接在笔记里的图片上画框、加箭头和文字。',
      shares: [{ type: 'team', id: 'T_DESIGN' }],
    }, 800),
  ];
  addReqFile('U_ADMIN', 'R_EXPORT', '导出样式参考.md', Buffer.from('# 导出样式参考\n\n- 页边距 2cm\n- 正文 11pt\n- 标题用加粗黑体\n'), 60);
  addReqFile('U_ADMIN', 'R_EXPORT', '竞品导出效果对比.pdf', Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(420_000, 32)]), 50);
  addReqFile('U_MEMBER', 'R_ONBOARD', '入职清单（旧版）.docx', Buffer.concat([Buffer.from('PK'), Buffer.alloc(88_000, 32)]), 130);
}
resetRequirements();

const memberOf = (team: Team, user: string) => team.members.find((m) => m.user === user);
const myTeams = (user: string) => teams.filter((t) => memberOf(t, user));
const shareATeam = (a: string, b: string) => teams.some((t) => memberOf(t, a) && memberOf(t, b));

function visible(r: Req, user: string) {
  if (r.user === user) return true;
  return r.shares.some((s) =>
    s.type === 'team'
      ? (() => {
          const t = teams.find((x) => x.id === s.id);
          return !!t && !!memberOf(t, user) && !!memberOf(t, r.user);
        })()
      : s.id === user && shareATeam(r.user, user),
  );
}

function teamJson(t: Team, user: string) {
  const role = memberOf(t, user)!.role;
  return { id: t.id, name: t.name, role, member_count: t.members.length, created_at: t.created_at, updated_at: t.updated_at, ...(role === 'owner' ? { invite_code: t.invite_code } : {}) };
}
function teamDetail(t: Team, user: string) {
  const members = [...t.members]
    .sort((a, b) => (a.role === b.role ? a.joined_at.localeCompare(b.joined_at) : a.role === 'owner' ? -1 : 1))
    .map((m) => ({ id: m.user, ...person(m.user), role: m.role, joined_at: m.joined_at }));
  return { ...teamJson(t, user), members };
}

function excerpt(md: string) {
  return md.replace(/[#*_>`-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
}
function base(r: Req, user: string) {
  return { id: r.id, title: r.title, status: r.status, priority: r.priority, version: r.version, owner: { id: r.user, name: person(r.user).name }, mine: r.user === user, created_at: r.created_at, updated_at: r.updated_at };
}
function summary(r: Req, user: string) {
  const s = { ...base(r, user), excerpt: excerpt(r.body), attachment_count: reqFiles(r.user, r.id).length };
  if (r.user !== user) return s;
  return { ...s, shared: { teams: r.shares.filter((x) => x.type === 'team').length, users: r.shares.filter((x) => x.type === 'user').length, links: 0 } };
}
function detail(r: Req, user: string) {
  const d: Record<string, unknown> = { ...base(r, user), body: r.body, attachments: reqFiles(r.user, r.id) };
  if (r.user === user) {
    d.shares = {
      teams: r.shares.filter((s) => s.type === 'team').flatMap((s) => {
        const t = teams.find((x) => x.id === s.id);
        return t ? [{ id: t.id, name: t.name, active: !!memberOf(t, user) }] : [];
      }),
      users: r.shares.filter((s) => s.type === 'user').map((s) => ({ id: s.id, name: person(s.id).name, active: shareATeam(user, s.id) })),
    };
  } else {
    d.via = {
      teams: r.shares.filter((s) => s.type === 'team').flatMap((s) => {
        const t = teams.find((x) => x.id === s.id);
        return t && memberOf(t, user) && memberOf(t, r.user) ? [{ id: t.id, name: t.name }] : [];
      }),
      direct: r.shares.some((s) => s.type === 'user' && s.id === user),
    };
  }
  return d;
}

setReqUploadCheck((user, reqId) => {
  const r = reqs.find((x) => x.id === reqId);
  if (!r || !visible(r, user)) return { status: 404, code: 'not_found', message: '需求不存在' };
  if (r.user !== user) return { status: 403, code: 'forbidden', message: '只有作者可以修改这条需求' };
  if (reqFiles(user, reqId).length >= 50) return { status: 400, code: 'bad_request', message: '每条需求最多 50 个附件' };
  r.updated_at = iso();
  return null;
});

/** 返回 true 表示已处理。 */
export function handleRequirements(path: string, url: URL, method: string, body: Record<string, unknown>, user: string, send: Send, fail: Fail): boolean {
  if (!path.startsWith('/requirements') && !path.startsWith('/teams') && !path.startsWith('/shares')) return false;
  const nf = (m = '需求不存在') => (fail(404, 'not_found', m), true);
  // 通用分享接口：模拟环境只覆盖需求的团队/成员分享，公开链接、密钥箱、笔记和文件分享请连真实服务端联调
  if (path === '/shares/targets' && method === 'GET') path = '/requirements/share-targets';
  const sm = path.match(/^\/shares\/req\/([^/]+)$/);
  if (sm) {
    const r = reqs.find((x) => x.id === sm[1]);
    if (!r || r.user !== user) return nf();
    if (method === 'PUT') {
      const ids = (k: string) => [...new Set(Array.isArray(body[k]) ? (body[k] as unknown[]).map(String) : [])];
      const ts = ids('teams');
      const us = ids('users');
      if (ts.some((id) => !myTeams(user).some((t) => t.id === id))) return fail(400, 'bad_request', '只能分享给自己所在的团队'), true;
      if (us.some((id) => id === user || !shareATeam(user, id))) return fail(400, 'bad_request', '只能分享给同一团队的成员'), true;
      r.shares = [...ts.map((id) => ({ type: 'team' as const, id })), ...us.map((id) => ({ type: 'user' as const, id }))];
    } else if (method !== 'GET') return false;
    return (
      send(200, {
        teams: r.shares.filter((x) => x.type === 'team').map((x) => ({ id: x.id, name: teams.find((t) => t.id === x.id)?.name ?? x.id, active: true })),
        users: r.shares.filter((x) => x.type === 'user').map((x) => ({ id: x.id, name: person(x.id).name, active: shareATeam(user, x.id) })),
        links: [],
        public_url_configured: false,
      }),
      true
    );
  }
  if (path.startsWith('/shares')) return fail(501, 'not_mocked', '模拟环境没有这个接口，请连真实服务端'), true;

  // ---- 团队 ----
  if (path === '/teams' && method === 'GET') return send(200, { items: myTeams(user).sort((a, b) => a.name.localeCompare(b.name, 'zh')).map((t) => teamJson(t, user)) }), true;
  if (path === '/teams' && method === 'POST') {
    const name = String(body.name ?? '').trim();
    if (!name) return fail(400, 'bad_request', '团队名称不能为空'), true;
    if (name.length > 40) return fail(400, 'bad_request', 'name 过长（最多 40 字符）'), true;
    const t: Team = { id: newId('T'), name, invite_code: newCode(), created_at: iso(), updated_at: iso(), members: [{ user, role: 'owner', joined_at: iso() }] };
    teams.push(t);
    return send(201, teamDetail(t, user)), true;
  }
  if (path === '/teams/join' && method === 'POST') {
    const code = String(body.code ?? '').replace(/[\s-]/g, '').toUpperCase();
    if (!code) return fail(400, 'bad_request', '请输入邀请码'), true;
    const t = teams.find((x) => x.invite_code === code);
    if (!t) return fail(404, 'invalid_code', '邀请码无效，请向团队所有者确认'), true;
    if (!memberOf(t, user)) t.members.push({ user, role: 'member', joined_at: iso() });
    return send(200, teamDetail(t, user)), true;
  }
  let m = path.match(/^\/teams\/([^/]+)(\/invite-code|\/members\/([^/]+))?$/);
  if (m) {
    const t = teams.find((x) => x.id === m![1]);
    const me = t && memberOf(t, user);
    if (!t || !me) return nf('团队不存在');
    const ownerOnly = () => (me.role !== 'owner' ? (fail(403, 'forbidden', '只有团队所有者可以这样做'), false) : true);
    if (!m[2]) {
      if (method === 'GET') return send(200, teamDetail(t, user)), true;
      if (method === 'PATCH') {
        if (!ownerOnly()) return true;
        const name = String(body.name ?? '').trim();
        if (!name) return fail(400, 'bad_request', '团队名称不能为空'), true;
        Object.assign(t, { name, updated_at: iso() });
        return send(200, teamDetail(t, user)), true;
      }
      if (method === 'DELETE') {
        if (!ownerOnly()) return true;
        teams = teams.filter((x) => x.id !== t.id);
        reqs.forEach((r) => (r.shares = r.shares.filter((s) => !(s.type === 'team' && s.id === t.id))));
        return send(204), true;
      }
    }
    if (m[2] === '/invite-code' && method === 'POST') {
      if (!ownerOnly()) return true;
      Object.assign(t, { invite_code: newCode(), updated_at: iso() });
      return send(200, teamDetail(t, user)), true;
    }
    if (m[3] && method === 'DELETE') {
      const target = m[3];
      if (target === user) {
        if (me.role === 'owner') return fail(400, 'bad_request', '所有者不能退出团队；不再需要这个团队时可以解散它'), true;
      } else {
        if (!ownerOnly()) return true;
        if (!memberOf(t, target)) return nf('成员不存在');
      }
      t.members = t.members.filter((x) => x.user !== target);
      return send(204), true;
    }
    return false;
  }

  // ---- 需求 ----
  if (path === '/requirements/share-targets' && method === 'GET') {
    const people = new Map<string, { id: string; name: string; email: string }>();
    for (const t of myTeams(user)) for (const x of t.members) if (x.user !== user && person(x.user).active) people.set(x.user, { id: x.user, name: person(x.user).name, email: person(x.user).email });
    return send(200, { teams: myTeams(user).map((t) => ({ id: t.id, name: t.name })), users: [...people.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh')) }), true;
  }
  if (path === '/requirements' && method === 'GET') {
    const q = url.searchParams;
    const scope = q.get('scope') ?? 'all';
    let items = reqs.filter((r) => visible(r, user));
    if (scope === 'mine') items = items.filter((r) => r.user === user);
    if (scope === 'shared') items = items.filter((r) => r.user !== user);
    const team = q.get('team_id');
    if (team) {
      const t = teams.find((x) => x.id === team);
      if (!t || !memberOf(t, user)) return nf('团队不存在');
      items = items.filter((r) => r.shares.some((s) => s.type === 'team' && s.id === team) && memberOf(t, r.user));
    }
    if (q.get('status')) items = items.filter((r) => r.status === q.get('status'));
    const term = q.get('q')?.trim().toLowerCase();
    if (term) items = items.filter((r) => (r.title + r.body).toLowerCase().includes(term));
    items.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return send(200, { items: items.map((r) => summary(r, user)), next_offset: null }), true;
  }
  if (path === '/requirements' && method === 'POST') {
    const title = String(body.title ?? '').trim();
    if (!title) return fail(400, 'bad_request', '需求标题不能为空'), true;
    const r: Req = {
      id: newId('R'), user, title: title.slice(0, 200), body: String(body.body ?? ''), status: STATUSES.includes(String(body.status)) ? String(body.status) : 'draft',
      priority: PRIORITIES.includes(String(body.priority)) ? String(body.priority) : 'normal', version: 1, created_at: iso(), updated_at: iso(), shares: [],
    };
    reqs.push(r);
    return send(201, detail(r, user)), true;
  }
  m = path.match(/^\/requirements\/([^/]+)(\/shares|\/attachments\/([^/]+)(\/text)?)?$/);
  if (!m) return false;
  const r = reqs.find((x) => x.id === m![1]);
  if (!r || !visible(r, user)) return nf();
  const own = () => (r.user !== user ? (fail(403, 'forbidden', '只有作者可以修改这条需求'), false) : true);
  if (!m[2]) {
    if (method === 'GET') return send(200, detail(r, user)), true;
    if (method === 'PATCH') {
      if (!own()) return true;
      if (typeof body.version === 'number' && body.version !== r.version) {
        return send(409, { error: { code: 'version_conflict', message: '版本冲突：需求已在其他地方修改' }, current: detail(r, user) }), true;
      }
      if ('title' in body && !String(body.title ?? '').trim()) return fail(400, 'bad_request', '需求标题不能为空'), true;
      if ('status' in body && !STATUSES.includes(String(body.status))) return fail(400, 'bad_request', `status 必须是 ${STATUSES.join(' / ')} 之一`), true;
      if ('priority' in body && !PRIORITIES.includes(String(body.priority))) return fail(400, 'bad_request', `priority 必须是 ${PRIORITIES.join(' / ')} 之一`), true;
      if (String(body.title ?? '').includes('fail-save')) return fail(500, 'internal', '服务器内部错误'), true;
      for (const k of ['title', 'body', 'status', 'priority'] as const) if (typeof body[k] === 'string') r[k] = k === 'title' ? String(body[k]).trim() : String(body[k]);
      r.version += 1;
      r.updated_at = iso();
      return send(200, detail(r, user)), true;
    }
    if (method === 'DELETE') {
      if (!own()) return true;
      deleteReqFiles(user, r.id);
      reqs = reqs.filter((x) => x.id !== r.id);
      return send(204), true;
    }
    return false;
  }
  if (m[2] === '/shares' && method === 'PUT') {
    if (!own()) return true;
    const ids = (k: string) => [...new Set(Array.isArray(body[k]) ? (body[k] as unknown[]).map(String) : [])];
    const ts = ids('teams');
    const us = ids('users');
    if (ts.some((id) => !myTeams(user).some((t) => t.id === id))) return fail(400, 'bad_request', '只能分享给自己所在的团队'), true;
    if (us.some((id) => id === user || !shareATeam(user, id))) return fail(400, 'bad_request', '只能分享给同一团队的成员'), true;
    r.shares = [...ts.map((id) => ({ type: 'team' as const, id })), ...us.map((id) => ({ type: 'user' as const, id }))];
    return send(200, detail(r, user)), true;
  }
  if (m[3]) {
    const f = reqFileText(r.user, r.id, m[3]);
    if (!f) return nf('附件不存在');
    if (m[4] && method === 'GET') {
      if (!isTextMime(f.mime ?? '')) return fail(415, 'not_text', `这个文件不是文本（${f.mime}），请下载后查看`), true;
      const max = Math.min(Number(url.searchParams.get('max') ?? 200000), 1024 * 1024);
      return send(200, { id: f.id, name: f.name, mime: f.mime, size: f.size, text: (f.data ?? Buffer.alloc(0)).subarray(0, max).toString('utf8'), truncated: f.size > max }), true;
    }
    if (!m[4] && method === 'DELETE') {
      if (!own()) return true;
      deleteReqFiles(user, r.id, f.id);
      r.updated_at = iso();
      return send(204), true;
    }
  }
  return false;
}
