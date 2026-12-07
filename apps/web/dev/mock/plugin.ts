// 开发专用的模拟接口：按 docs/API.md 返回数据，只在 `vite`（serve）时挂载，不进入生产构建。
// 数据在内存中，重启 dev 服务即恢复种子数据。密码：note
// 额外的调试入口（不属于 API.md）：
//   POST /api/v1/__mock/classify?on=1|0   切换分类服务（默认关闭，返回 501）
//   POST /api/v1/__mock/bump/:id          模拟别处修改笔记（version+1），用于测试 409 冲突
//   POST /api/v1/__mock/reset             恢复种子数据
import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { seed, type MockDb, type MockNote } from './seed.ts';
import type { App, Note, NoteSummary, TreeNode } from '../../src/api/types.ts';

const TOKEN = 'mock-token';
const PASSWORD = 'note';

let db: MockDb = seed();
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
  void source; void attachments; void usages;
  return { ...rest, excerpt: plain(body_md).slice(0, 160) };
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
  const text = plain(n.title + ' ' + n.body_md);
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
  if (path === '/auth/login' && method === 'POST') {
    const { password } = json();
    if (password !== PASSWORD) return fail(res, 401, 'bad_password', 'invalid password');
    return send(res, 200, { token: TOKEN, scopes: 'read,usage,write' });
  }
  if (path === '/__mock/reset') { db = seed(); return send(res, 200, { ok: true }); }
  if (path === '/__mock/classify') { classifyOn = url.searchParams.get('on') === '1'; return send(res, 200, { classifyOn }); }

  const auth = req.headers.authorization;
  if (path.startsWith('/attachments/') && method === 'GET' && url.searchParams.get('sig')) {
    const a = db.files.get(path.split('/')[2]);
    if (!a) return fail(res, 404, 'not_found', 'not found');
    res.setHeader('Content-Type', a.mime);
    return res.end(a.data);
  }
  if (auth !== `Bearer ${TOKEN}`) return fail(res, 401, 'unauthorized', 'unauthorized');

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
    if (kind) items = items.filter((n) => n.kind === kind);
    if (tags.length) items = items.filter((n) => tags.every((t) => n.tags.includes(t)));
    if (space) items = items.filter((n) => (space === 'none' ? n.space_id === null : n.space_id === space));
    if (parent) items = items.filter((n) => n.parent_id === parent);
    if (app) items = items.filter((n) => n.source_app === app);
    if (q) {
      const lq = q.toLowerCase();
      items = items.filter((n) => (n.title + ' ' + n.body_md).toLowerCase().includes(lq));
    } else {
      items = [...items].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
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
      for (const k of ['title', 'body_md', 'tags', 'status', 'visibility', 'kind'] as const) {
        if (b[k] !== undefined) (n as unknown as Record<string, unknown>)[k] = b[k];
      }
      touch(n);
      return send(res, 200, n);
    }
    if (method === 'DELETE') {
      if (url.searchParams.get('purge') === '1') db.notes = db.notes.filter((x) => x.id !== n.id);
      else { n.status = 'trash'; touch(n); }
      return send(res, 200, { ok: true });
    }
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
    if (file.size > 10 * 1024 * 1024) return fail(res, 413, 'too_large', 'too large');
    const id = ulid();
    const data = Buffer.from(await file.arrayBuffer());
    db.files.set(id, { mime: file.type, data });
    const att = { id, url: `attachments/${id}?sig=mock`, mime: file.type, name: (file as File).name ?? 'image', size: file.size };
    const noteId = fd.get('note_id');
    if (typeof noteId === 'string') db.notes.find((n) => n.id === noteId)?.attachments.push(att);
    return send(res, 201, att);
  }

  return fail(res, 404, 'not_found', 'no such route');
}

export function mockApi(): Plugin {
  return {
    name: 'note-mock-api',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/api/v1', (req, res) => {
        handle(req, res).catch((e) => {
          console.error('[mock]', e);
          fail(res, 500, 'internal', 'internal error');
        });
      });
    },
  };
}
