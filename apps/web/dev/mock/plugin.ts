// 开发专用的模拟接口：按 docs/API.md 返回数据，只在 `vite`（serve）时挂载，不进入生产构建。
// 数据在内存中，重启 dev 服务即恢复种子数据。账号见 accounts.ts（多用户与账号 v1）。
// 简化：笔记、知识库等业务数据在 mock 里不按用户隔离（所有账号看到同一份种子数据）；个人主题按用户存。
// 额外的调试入口（不属于 API.md）：
//   POST /api/v1/__mock/classify?on=1|0   切换分类服务（默认关闭，返回 501）
//   POST /api/v1/__mock/bump/:id          模拟别处修改笔记（version+1），用于测试 409 冲突
//   POST /api/v1/__mock/reset             恢复种子数据（含清空站点与个人主题）
//   PUT  /api/v1/notes/:id/source          【待服务端实现】填写或修改来源链接，约定见下方实现处的注释
//   GET  /download/manifest.json           发布页清单，由环境变量 NOTE_MOCK_MANIFEST 选择：
//                                          不设：读仓库根 dist-release/manifest.json（本机发布过才有），没有时 404；
//                                          sample：内置样例（含 apk、windows、extension、previous）；
//                                          legacy：同一样例去掉 extension，模拟扩展纳入发布前的旧 manifest；
//                                          none：404，「设置 → 客户端」显示读取失败的退回状态
// 主题接口按 API.md「主题模板（v1）」实现，校验用 packages/theme 的 validateTheme（规则与服务端一致）。
import { existsSync, readFileSync } from 'node:fs';
import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { seed as defaultSeed, showcaseSeed, type MockDb, type MockNote } from './seed.ts';

// NOTE_MOCK_SEED=showcase：官网截图用的展示数据
const seed = process.env.NOTE_MOCK_SEED === 'showcase' ? showcaseSeed : defaultSeed;
import { handleFileDownload, handleFiles, resetFiles } from './files.ts';
import { handleRequirements, resetRequirements } from './requirements.ts';
import { handleAuthed, handlePublic, prefsByUser, resetAccounts, sessionOf, setStorageCounter, storageOf } from './accounts.ts';
import { MAX_THEME_BYTES, validateTheme } from '../../../../packages/theme/src/index.ts';
import type { App, Attachment, Note, NoteSummary, TreeNode } from '../../src/api/types.ts';

// 发布页 manifest 样例，结构与 scripts/release-manifest.mjs 生成的一致（数值为虚构的样例）
const SAMPLE_HASH = (c: string) => c.repeat(64);
const sampleExtension = {
  file: 'note-clipper-0.2.0.zip',
  display_name: '笔记剪藏-0.2.0-浏览器扩展.zip',
  bytes: 112640,
  sha256: SAMPLE_HASH('e'),
  browsers: ['chrome', 'edge'],
  min_chrome: '116',
};
const sampleManifest = {
  schema: 1,
  name: '笔记',
  version: '0.2.0',
  released_at: '2026-12-07T15:33:59+08:00',
  notes: ['全新界面：清爽工具风格，阅读区采用纸感排版，浅色与深色', '浏览器扩展「笔记剪藏」纳入发布页'],
  web_url: 'https://www.niuwancheng.cn/note/',
  apk: {
    file: 'note-0.2.0.apk', display_name: '笔记-0.2.0.apk', bytes: 1238799, sha256: SAMPLE_HASH('a'),
    version_code: 2, min_sdk: 26, min_android: '8.0', cert_sha256: '43:C5:BD:4F',
  },
  windows: {
    file: 'note-0.2.0-x64-setup-unsigned.exe', display_name: '笔记-0.2.0-Windows-x64-安装程序.exe', bytes: 1606990,
    sha256: SAMPLE_HASH('b'), min_os: 'Windows 10/11 64 位', signed: false, requires: ['WebView2'],
  },
  extension: sampleExtension,
  previous: {
    version: '0.1.0', released_at: '2026-12-07T13:25:15+08:00', notes: ['首个版本'],
    apk: { file: 'note-0.1.0.apk', display_name: '笔记-0.1.0.apk', bytes: 1162059, sha256: SAMPLE_HASH('c'), version_code: 1, min_sdk: 26, min_android: '8.0' },
  },
  files: [] as { file: string; display_name: string; bytes: number; sha256: string }[],
};
sampleManifest.files = [sampleManifest.apk, sampleManifest.windows, sampleExtension, sampleManifest.previous.apk].map(
  ({ file, display_name, bytes, sha256 }) => ({ file, display_name, bytes, sha256 }),
);
function legacyManifest() {
  const { extension: _drop, ...rest } = sampleManifest;
  return { ...rest, files: rest.files.filter((f) => !f.file.endsWith('.zip')) };
}

let siteTheme: { value: unknown; at: string | null } = { value: null, at: null };

let db: MockDb = seed();
// mock 里笔记不分用户：每个账号看到的已用量都是全部附件之和（按 id 去重）
setStorageCounter(() => {
  const seen = new Map<string, number>();
  db.notes.forEach((n) => n.attachments.forEach((a) => seen.set(a.id, a.size ?? 0)));
  return { used_bytes: [...seen.values()].reduce((x, y) => x + y, 0), count: seen.size };
});
let classifyOn = false;
let ulidCounter = 0;

function ulid(): string {
  ulidCounter += 1;
  return (Date.now().toString(36) + ulidCounter.toString(36).padStart(4, '0') + Math.random().toString(36).slice(2, 8)).toUpperCase();
}

const now = () => new Date().toISOString();

function plain(md: string) {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`|\-[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function summary(n: Note): NoteSummary {
  const { body_md, source, attachments, usages, ...rest } = n;
  void source; void usages;
  const images = attachments
    .filter((a) => (a.state ?? 'ready') === 'ready')
    .slice(0, 3)
    .map((a) => ({ id: a.id, thumb_url: a.thumb_url || a.url, width: a.width ?? null, height: a.height ?? null }));
  return { ...rest, excerpt: plain(body_md).slice(0, 160), images, image_count: attachments.length };
}

/** 从 PNG/JPEG/GIF 文件头读出宽高（读不出返回 null）。 */
function imageSize(b: Buffer): { width: number; height: number } | null {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length > 10 && b.toString('ascii', 0, 3) === 'GIF') return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length && b[i] === 0xff) {
      const marker = b[i + 1];
      const len = b.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
      i += 2 + len;
    }
  }
  return null;
}

function send(res: ServerResponse, status: number, body?: unknown) {
  res.statusCode = status;
  if (body === undefined) return res.end();
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

const fail = (res: ServerResponse, status: number, code: string, message: string, extra: object = {}) =>
  send(res, status, { error: { code, message }, ...extra });

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

function detectApp(url: string | null): App {
  if (!url) return 'manual';
  const h = new URL(url).hostname;
  if (h.endsWith('mp.weixin.qq.com')) return 'wechat';
  if (h.endsWith('xhslink.com') || h.endsWith('xiaohongshu.com')) return 'xhs';
  if (h.endsWith('b23.tv') || h.endsWith('bilibili.com')) return 'bilibili';
  if (h.endsWith('zhihu.com')) return 'zhihu';
  if (h.endsWith('douyin.com')) return 'douyin';
  if (h.endsWith('weibo.com') || h.endsWith('weibo.cn')) return 'weibo';
  return 'web';
}

function buildTree(spaceId: string, parentId: string | null): TreeNode[] {
  return db.notes
    .filter((n) => n.space_id === spaceId && n.parent_id === parentId && n.status !== 'trash')
    .sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at))
    .map((n) => ({ id: n.id, title: n.title, kind: n.kind, children: buildTree(spaceId, n.id) }));
}

function snippetOf(n: Note, q: string) {
  // 模拟 FTS5 snippet()：不转义正文，只在命中处插入 <mark>，Web 端必须自行净化。
  // 正文常以同名标题开头，只在正文里找；正文没命中再用标题，避免摘要里标题重复一遍。
  const body = plain(n.body_md);
  const text = body.toLowerCase().includes(q.toLowerCase()) ? body : plain(n.title + ' ' + n.body_md);
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  const start = Math.max(0, i - 30);
  const part = text.slice(start, start + 120);
  return (start > 0 ? '…' : '') + part.split(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig')).join(`<mark>${q}</mark>`) + '…';
}

function newNote(input: Partial<Note> & { kind: Note['kind'] }): MockNote {
  const body = input.body_md ?? '';
  const title = (input.title && input.title.trim()) || plain(body.split('\n')[0] ?? '').slice(0, 60) || '无标题';
  const t = now();
  return {
    id: ulid(),
    kind: input.kind,
    title,
    excerpt: '',
    status: input.status ?? 'inbox',
    visibility: input.visibility ?? 'private',
    tags: input.tags ?? [],
    space_id: input.space_id ?? null,
    parent_id: input.parent_id ?? null,
    sort_order: input.sort_order ?? Date.now(),
    source_app: input.source?.app ?? null,
    source_url: input.source?.url ?? null,
    created_at: t,
    updated_at: t,
    recent_at: t,
    version: 1,
    body_md: body,
    source: input.source ?? null,
    attachments: [],
    usages: [],
  };
}

function touch(n: Note) {
  n.version += 1;
  n.updated_at = now();
}

function scheduleEnrich(n: Note) {
  if (!n.source || !n.source.url) return;
  n.source.enrich_status = 'pending';
  setTimeout(() => {
    const cur = db.notes.find((x) => x.id === n.id);
    if (!cur?.source) return;
    if (cur.source.url?.includes('fail')) {
      cur.source.enrich_status = 'failed';
    } else {
      cur.source.enrich_status = 'done';
      cur.source.meta = {
        title: '（已补全）' + (cur.source.meta?.title ?? cur.title),
        description: '这是模拟补全得到的摘要，用于检查来源卡片的排版。',
        site: new URL(cur.source.url!).hostname,
      };
    }
    // 真实服务端补全完成后会更新笔记，这里同样递增版本，便于测试冲突处理。
    touch(cur);
  }, 2500);
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://mock');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method ?? 'GET';
  const raw = await readBody(req);
  const json = () => (raw.length ? JSON.parse(raw.toString('utf8')) : {});
  await new Promise((r) => setTimeout(r, 120));

  if (path === '/health') return send(res, 200, { ok: true, version: 'mock' });
  const body = (() => {
    try {
      const v = json();
      return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  })();
  const sendTo = (status: number, b?: unknown) => send(res, status, b);
  const failTo = (status: number, code: string, message: string) => fail(res, status, code, message);
  if (handlePublic(path, method, body, sendTo, failTo)) return;
  if (path === '/__mock/reset') {
    db = seed();
    siteTheme = { value: null, at: null };
    resetAccounts();
    resetFiles();
    resetRequirements();
    return send(res, 200, { ok: true });
  }
  if (path === '/theme' && method === 'GET') return send(res, 200, { site: siteTheme.value, updated_at: siteTheme.at });
  if (path === '/__mock/classify') { classifyOn = url.searchParams.get('on') === '1'; return send(res, 200, { classifyOn }); }

  const auth = req.headers.authorization;
  if (path.startsWith('/attachments/') && method === 'GET' && url.searchParams.get('sig')) {
    const a = db.files.get(path.split('/')[2]);
    if (!a) return fail(res, 404, 'not_found', 'not found');
    res.setHeader('Content-Type', a.mime);
    return res.end(a.data);
  }
  if (method === 'GET' && handleFileDownload(path, url, res)) return;
  const me = sessionOf(auth);
  if (!me) return fail(res, 401, 'unauthorized', 'unauthorized');
  const admin = me.scopes.includes('admin');
  if (handleAuthed(path, method, body, me, sendTo, failTo)) return;
  if (handleFiles(req, path, url, method, raw, body, me.user.id, sendTo, failTo)) return;
  if (handleRequirements(path, url, method, body, me.user.id, sendTo, failTo)) return;

  // ---- 主题模板 ----
  const parseThemeBody = (allowNull: boolean): { ok: true; value: unknown } | { ok: false } => {
    if (raw.length > MAX_THEME_BYTES) {
      fail(res, 413, 'payload_too_large', '主题模板不能超过 16 KB');
      return { ok: false };
    }
    let v: unknown;
    try {
      v = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
    } catch {
      fail(res, 400, 'invalid_theme', '请求体不是合法的 JSON');
      return { ok: false };
    }
    if (v === null && allowNull) return { ok: true, value: null };
    const r = validateTheme(v);
    if (!r.ok) {
      fail(res, 400, 'invalid_theme', r.errors[0].message);
      return { ok: false };
    }
    return { ok: true, value: r.value };
  };
  if (path === '/theme/site' && (method === 'PUT' || method === 'DELETE')) {
    if (!admin) return fail(res, 403, 'forbidden', 'admin scope required');
    if (method === 'DELETE') {
      siteTheme = { value: null, at: now() };
      return send(res, 204);
    }
    const r = parseThemeBody(false);
    if (!r.ok) return;
    siteTheme = { value: r.value, at: now() };
    return send(res, 200, r.value);
  }
  if (path === '/prefs' && method === 'GET') {
    const p = prefsByUser.get(me.user.id) ?? { value: null, at: null };
    return send(res, 200, { theme: p.value, updated_at: p.at });
  }
  if (path === '/prefs/theme' && method === 'PUT') {
    const r = parseThemeBody(true);
    if (!r.ok) return;
    prefsByUser.set(me.user.id, { value: r.value, at: now() });
    return send(res, 200, r.value);
  }

  let m: RegExpMatchArray | null;

  if ((m = path.match(/^\/__mock\/bump\/(.+)$/))) {
    const n = db.notes.find((x) => x.id === m![1]);
    if (!n) return fail(res, 404, 'not_found', 'not found');
    n.body_md += '\n\n（这一段是在另一台设备上追加的。）';
    touch(n);
    return send(res, 200, n);
  }

  if (path === '/notes' && method === 'GET') {
    const q = url.searchParams.get('q')?.trim();
    const kind = url.searchParams.get('kind');
    const status = url.searchParams.get('status');
    const tags = url.searchParams.getAll('tag');
    const space = url.searchParams.get('space_id');
    const parent = url.searchParams.get('parent_id');
    const app = url.searchParams.get('app');
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 30) || 30, 100);
    const offset = Number(url.searchParams.get('cursor') ?? 0) || 0;
    let items = db.notes.filter((n) => (status ? n.status === status : n.status !== 'trash'));
    if (kind) items = items.filter((n) => kind.split(',').includes(n.kind));
    if (tags.length) items = items.filter((n) => tags.every((t) => n.tags.includes(t)));
    if (space) items = items.filter((n) => (space === 'none' ? n.space_id === null : n.space_id === space));
    if (parent) items = items.filter((n) => n.parent_id === parent);
    if (app) items = items.filter((n) => n.source_app === app);
    if (q) {
      const lq = q.toLowerCase();
      items = items.filter((n) => (n.title + ' ' + n.body_md).toLowerCase().includes(lq));
    } else {
      const recent = url.searchParams.get('sort') === 'recent';
      const at = (n: Note) => recent ? n.recent_at ?? n.created_at : n.updated_at;
      items.sort((a, b) => at(b).localeCompare(at(a)) || b.id.localeCompare(a.id));
    }
    const page = items.slice(offset, offset + limit);
    return send(res, 200, {
      items: page.map((n) => (q ? { ...summary(n), snippet: snippetOf(n, q) } : summary(n))),
      next_cursor: offset + limit < items.length ? String(offset + limit) : null,
    });
  }

  if (path === '/notes' && method === 'POST') {
    const b = json();
    if (b.client_id) {
      const existing = db.notes.find((n) => n.client_id === b.client_id);
      if (existing) return send(res, 200, existing);
    }
    if (!b.kind) return fail(res, 400, 'bad_request', 'kind required');
    const n = newNote({ ...b, source: b.source ? { enrich_status: 'none', ...b.source } : null });
    n.client_id = b.client_id;
    db.notes.push(n);
    return send(res, 201, n);
  }

  if ((m = path.match(/^\/notes\/([^/]+)$/))) {
    const n = db.notes.find((x) => x.id === m![1]);
    if (!n || (method !== 'DELETE' && false)) return fail(res, 404, 'not_found', 'not found');
    if (method === 'GET') return send(res, 200, n);
    if (method === 'PATCH') {
      const b = json();
      if (typeof b.version !== 'number') return fail(res, 400, 'bad_request', 'version required');
      if (b.version !== n.version) return fail(res, 409, 'version_conflict', 'version conflict', { current: n });
      const { title, body_md, kind } = n;
      for (const k of ['title', 'body_md', 'tags', 'status', 'visibility', 'kind'] as const) {
        if (b[k] !== undefined) (n as unknown as Record<string, unknown>)[k] = b[k];
      }
      touch(n);
      if (n.kind === 'clip' && kind !== 'clip') n.recent_at = n.created_at;
      else if (n.kind !== 'clip' && (title !== n.title || body_md !== n.body_md || kind === 'clip')) n.recent_at = n.updated_at;
      return send(res, 200, n);
    }
    if (method === 'DELETE') {
      if (url.searchParams.get('purge') === '1') db.notes = db.notes.filter((x) => x.id !== n.id);
      else { n.status = 'trash'; touch(n); }
      return send(res, 200, { ok: true });
    }
  }

  // 【待服务端实现】PUT /notes/:id/source  {url} → 200 Note
  // - url：去掉首尾空白，只接受 http(s)，≤ 4096 字符，否则 400 invalid_url
  // - 同时覆盖 original_url 和 url（补全优先抓 original_url）；app 按 /share 的域名表重新识别（含原来是 import 的条目）
  // - 清掉旧 meta，enrich_status 置 pending 并调度补全（不论 app）；没有来源的笔记新建一条来源
  // - version + 1、updated_at 更新；不要求带 version（同 /enrich、/move），客户端按「服务器只改了来源」合并
  if ((m = path.match(/^\/notes\/([^/]+)\/source$/)) && method === 'PUT') {
    const n = db.notes.find((x) => x.id === m![1]);
    if (!n || n.status === 'trash') return fail(res, 404, 'not_found', 'not found');
    const raw = typeof json().url === 'string' ? (json().url as string).trim() : '';
    let ok = false;
    try {
      ok = raw.length <= 4096 && /^https?:$/.test(new URL(raw).protocol);
    } catch {
      ok = false;
    }
    if (!ok) return fail(res, 400, 'invalid_url', 'url 必须是 http(s) 链接');
    const app = detectApp(raw);
    n.source = { app, url: raw, original_url: raw, raw_payload: n.source?.raw_payload ?? null, meta: null, enrich_status: 'pending', device: n.source?.device ?? null };
    n.source_app = app;
    n.source_url = raw;
    touch(n);
    scheduleEnrich(n);
    return send(res, 200, n);
  }

  if ((m = path.match(/^\/notes\/([^/]+)\/(move|usage|enrich|classify)$/)) && method === 'POST') {
    const n = db.notes.find((x) => x.id === m![1]);
    if (!n) return fail(res, 404, 'not_found', 'not found');
    const action = m[2];
    if (action === 'move') {
      const b = json();
      let p = b.parent_id as string | null;
      while (p) {
        if (p === n.id) return fail(res, 400, 'cycle', 'cannot move into itself');
        p = db.notes.find((x) => x.id === p)?.parent_id ?? null;
      }
      n.space_id = b.space_id;
      n.parent_id = b.parent_id;
      if (typeof b.sort_order === 'number') n.sort_order = b.sort_order;
      if (b.space_id && n.status === 'inbox') n.status = 'filed';
      touch(n);
      return send(res, 200, n);
    }
    if (action === 'usage') {
      n.usages.push({ ...json(), at: now() });
      return send(res, 201, { ok: true });
    }
    if (action === 'enrich') {
      if (!n.source?.url) return fail(res, 400, 'no_url', 'no url');
      scheduleEnrich(n);
      return send(res, 202, { ok: true });
    }
    if (action === 'classify') {
      if (!classifyOn) return fail(res, 501, 'classifier_not_configured', 'classifier not configured');
      const space = db.spaces[0];
      return send(res, 200, {
        suggestions: [
          { space_id: space?.id, tags: ['topic:llm', '待读'], title: n.title.replace(/^（.*?）/, ''), reason: `内容与「${space?.name}」中已有文档相近。` },
          { tags: ['灵感'], reason: '短文本，像一条临时想法。' },
        ],
      });
    }
  }

  if (path === '/spaces' && method === 'GET') {
    return send(res, 200, db.spaces.map((s) => ({ ...s, note_count: db.notes.filter((n) => n.space_id === s.id && n.status !== 'trash' && n.kind !== 'folder').length })).sort((a, b) => a.sort_order - b.sort_order));
  }
  if (path === '/spaces' && method === 'POST') {
    const b = json();
    if (!b.name?.trim()) return fail(res, 400, 'bad_request', 'name required');
    const t = now();
    const s = { id: ulid(), name: b.name.trim(), description: b.description ?? '', icon: b.icon ?? null, sort_order: db.spaces.length, note_count: 0, created_at: t, updated_at: t };
    db.spaces.push(s);
    return send(res, 201, s);
  }
  if ((m = path.match(/^\/spaces\/([^/]+)\/images$/)) && method === 'GET') {
    if (!db.spaces.some((x) => x.id === m![1])) return fail(res, 404, 'not_found', 'not found');
    const all = db.notes
      .filter((n) => n.space_id === m![1] && n.status !== 'trash')
      .flatMap((n) => n.attachments.filter((a) => (a.state ?? 'ready') === 'ready').map((a) => ({ ...a, note_id: n.id, note_title: n.title, created_at: n.updated_at })))
      .reverse();
    const off = Number(url.searchParams.get('cursor') ?? 0);
    const lim = Number(url.searchParams.get('limit') ?? 60);
    return send(res, 200, { items: all.slice(off, off + lim), next_cursor: off + lim < all.length ? String(off + lim) : null });
  }
  if ((m = path.match(/^\/spaces\/([^/]+)(\/tree)?$/))) {
    const s = db.spaces.find((x) => x.id === m![1]);
    if (!s) return fail(res, 404, 'not_found', 'not found');
    if (m[2] && method === 'GET') return send(res, 200, buildTree(s.id, null));
    if (method === 'PATCH') { Object.assign(s, json(), { updated_at: now() }); return send(res, 200, s); }
    if (method === 'DELETE') {
      if (db.notes.some((n) => n.space_id === s.id && n.status !== 'trash')) return fail(res, 409, 'space_not_empty', 'space not empty');
      db.spaces = db.spaces.filter((x) => x.id !== s.id);
      return send(res, 200, { ok: true });
    }
  }

  if (path === '/tags' && method === 'GET') {
    const counts = new Map<string, number>();
    db.notes.filter((n) => n.status !== 'trash').forEach((n) => n.tags.forEach((t) => counts.set(t, (counts.get(t) ?? 0) + 1)));
    return send(res, 200, [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count));
  }

  if (path === '/share' && method === 'POST') {
    const b = json();
    if (b.client_id) {
      const existing = db.notes.find((n) => n.client_id === b.client_id);
      if (existing) return send(res, 200, existing);
    }
    const text: string = b.text ?? '';
    const link = b.url ?? text.match(/https?:\/\/[^\s<>"'，。）]+/)?.[0] ?? null;
    const app = b.app ?? detectApp(link);
    const title = b.subject || text.replace(link ?? '', '').trim().split('\n')[0]?.slice(0, 60) || link || '分享';
    const n = newNote({
      kind: link ? 'clip' : 'memo',
      title,
      body_md: text,
      source: { app, url: link, original_url: link, raw_payload: text, enrich_status: 'none', device: b.device ?? null, meta: null },
    });
    n.client_id = b.client_id;
    db.notes.push(n);
    scheduleEnrich(n);
    return send(res, 201, n);
  }

  if (path === '/attachments' && method === 'POST') {
    const fd = await new Request('http://mock/', { method: 'POST', headers: { 'content-type': req.headers['content-type'] ?? '' }, body: new Uint8Array(raw) }).formData();
    const file = fd.get('file');
    if (!(file instanceof Blob)) return fail(res, 400, 'bad_request', 'file required');
    if (!file.type.startsWith('image/')) return fail(res, 400, 'not_image', 'only images');
    if (file.size > 20 * 1024 * 1024) return fail(res, 413, 'payload_too_large', '单张图片最大 20 MB');
    const noteId = fd.get('note_id');
    const owner = typeof noteId === 'string' ? db.notes.find((n) => n.id === noteId) : undefined;
    if (owner && owner.attachments.length >= 50) return fail(res, 409, 'too_many_attachments', '每条笔记最多 50 张图片');
    const st = storageOf(me.user.id);
    if (st.used_bytes + file.size > st.quota_bytes) return fail(res, 413, 'quota_exceeded', '图片空间已用完。删除不用的图片，或联系管理员扩容');
    const id = ulid();
    const data = Buffer.from(await file.arrayBuffer());
    db.files.set(id, { mime: file.type, data });
    // HEIC 在 mock 里当作「服务器无法转换」：只保存原图
    const heic = /heic|heif/i.test(file.type) || /\.hei[cf]$/i.test((file as File).name ?? '');
    const dims = heic ? null : imageSize(data);
    const url = `attachments/${id}?sig=mock`;
    const att: Attachment = {
      id, url, mime: file.type, name: (file as File).name ?? 'image', size: file.size,
      width: dims?.width ?? null, height: dims?.height ?? null,
      state: heic ? 'original_only' : 'ready',
      thumb_url: heic ? null : `${url}&v=thumb`,
      preview_url: heic ? null : url,
      original_mime: file.type,
    };
    owner?.attachments.push(att);
    return send(res, 201, att);
  }

  return fail(res, 404, 'not_found', 'no such route');
}

export function mockApi(): Plugin {
  return {
    name: 'note-mock-api',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/download/manifest.json', (_req, res) => {
        const mode = process.env.NOTE_MOCK_MANIFEST ?? '';
        if (mode === 'none') return fail(res, 404, 'not_found', 'NOTE_MOCK_MANIFEST=none');
        if (mode === 'sample' || mode === 'legacy') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
          return res.end(JSON.stringify(mode === 'sample' ? sampleManifest : legacyManifest()));
        }
        const file = new URL('../../../../dist-release/manifest.json', import.meta.url);
        if (!existsSync(file)) return fail(res, 404, 'not_found', 'dist-release/manifest.json 不存在');
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(readFileSync(file));
      });
      server.middlewares.use('/api/v1', (req, res) => {
        handle(req, res).catch((e) => {
          console.error('[mock]', e);
          fail(res, 500, 'internal', 'internal error');
        });
      });
    },
  };
}
