// 测试用模拟服务：实现 docs/API.md 中 agent 用到的子集，挂在 /note/api/v1 前缀下。
import http from 'node:http';

export const TOKENS = {
  'tok-read-usage-0001': ['read', 'usage'],
  'tok-read-only-0002': ['read'],
  'tok-write-all-0003': ['read', 'usage', 'write'],
};

/** 令牌即用户：每个令牌属于一个账号（GET /me 返回）。 */
export const TOKEN_USERS = {
  'tok-read-usage-0001': { id: 'U1', email: 'me@example.com', display_name: '我', role: 'admin', created_at: '2026-12-01T00:00:00.000Z' },
  'tok-read-only-0002': { id: 'U1', email: 'me@example.com', display_name: '我', role: 'admin', created_at: '2026-12-01T00:00:00.000Z' },
  'tok-write-all-0003': { id: 'U2', email: 'other@example.com', display_name: '', role: 'member', created_at: '2026-12-01T00:00:00.000Z' },
};

function now() {
  return new Date().toISOString();
}

export function seed() {
  const t = '2026-12-01T08:00:00.000Z';
  const base = (o) => ({
    kind: 'clip', excerpt: '', status: 'filed', visibility: 'private', tags: [], space_id: null, parent_id: null, sort_order: 0,
    source_app: null, source_url: null, created_at: t, updated_at: t, version: 1, body_md: '', source: null, attachments: [], usages: [], ...o,
  });
  const longBody = '长文开头。' + '这是一段很长的正文😀。'.repeat(2000) + '结尾标记END';
  return {
    spaces: [
      { id: 'SPACE1', name: '技术素材', description: 'AI 与工程', icon: null, sort_order: 0, note_count: 2, created_at: t, updated_at: t },
      { id: 'SPACE2', name: '生活', description: '', icon: null, sort_order: 1, note_count: 0, created_at: t, updated_at: t },
    ],
    notes: [
      base({ id: 'N1', title: 'KV Cache 原理', body_md: '# KV Cache 原理\n\nKV Cache 缓存注意力的键值。', excerpt: 'KV Cache 缓存注意力的键值。', tags: ['topic:kv-cache'], space_id: 'SPACE1', source_app: 'xhs', source_url: 'https://xhslink.com/a', source: { app: 'xhs', url: 'https://xhslink.com/a', enrich_status: 'done', meta: { title: '小红书 KV' } } }),
      base({ id: 'N2', kind: 'doc', title: '超长文档', body_md: longBody, excerpt: '长文开头。', space_id: 'SPACE1', updated_at: '2026-12-02T08:00:00.000Z' }),
      base({ id: 'N3', kind: 'memo', title: '收件箱里的速记', body_md: '想到一个选题', excerpt: '想到一个选题', status: 'inbox', tags: ['series:demo'], updated_at: '2026-12-03T08:00:00.000Z' }),
    ],
    tree: { SPACE1: [{ id: 'F1', title: '目录A', kind: 'folder', children: [{ id: 'N1', title: 'KV Cache 原理', kind: 'clip', children: [] }] }, { id: 'N2', title: '超长文档', kind: 'doc', children: [] }], SPACE2: [] },
  };
}

/**
 * @param {{ prefix?: string }} [opts]
 */
export async function startMockServer(opts = {}) {
  const prefix = opts.prefix ?? '/note/api/v1';
  const db = seed();
  /** @type {{method:string, path:string, query:URLSearchParams, body:any, auth:string|undefined}[]} */
  const requests = [];
  let counter = 100;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : undefined;
    const send = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const error = (status, code, message) => send(status, { error: { code, message } });
    if (!url.pathname.startsWith(prefix)) return error(404, 'not_found', 'prefix');
    const path = url.pathname.slice(prefix.length);
    requests.push({ method: req.method, path, query: url.searchParams, body, auth: req.headers.authorization });

    if (path === '/health') return send(200, { ok: true, version: 'mock-1' });
    if (path === '/boom') {
      res.writeHead(502, { 'content-type': 'text/html' });
      return res.end('<html>bad gateway</html>');
    }
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    const scopes = m ? TOKENS[m[1]] : undefined;
    if (!scopes) return error(401, 'unauthorized', 'invalid token');
    const need = (s) => {
      if (!scopes.includes(s)) {
        error(403, 'forbidden', `scope ${s} required`);
        return false;
      }
      return true;
    };
    const summary = ({ body_md, source, attachments, usages, ...rest }) => rest;
    if (req.method === 'GET' && path === '/me') {
      if (!need('read')) return;
      return send(200, TOKEN_USERS[m[1]]);
    }
    let mm;
    if (req.method === 'GET' && path === '/notes') {
      if (!need('read')) return;
      const q = url.searchParams;
      let items = db.notes.filter((n) => n.status !== 'trash');
      if (q.get('status')) items = items.filter((n) => n.status === q.get('status'));
      if (q.get('kind')) items = items.filter((n) => n.kind === q.get('kind'));
      for (const t of q.getAll('tag')) items = items.filter((n) => n.tags.includes(t));
      if (q.get('space_id')) items = items.filter((n) => (q.get('space_id') === 'none' ? !n.space_id : n.space_id === q.get('space_id')));
      if (q.get('since')) items = items.filter((n) => n.updated_at >= q.get('since'));
      const term = q.get('q');
      let out;
      if (term) {
        items = items.filter((n) => (n.title + n.body_md).includes(term));
        out = items.map((n) => ({ ...summary(n), snippet: `…<mark>${term}</mark> 命中…` }));
      } else {
        out = items.sort((a, b) => b.updated_at.localeCompare(a.updated_at)).map(summary);
      }
      const limit = Math.min(Number(q.get('limit') || 30), 100);
      return send(200, { items: out.slice(0, limit), next_cursor: out.length > limit ? 'c1' : null });
    }
    if (req.method === 'POST' && path === '/notes') {
      if (!need('write')) return;
      const id = `N${counter++}`;
      const note = { ...seed().notes[2], id, kind: body.kind, title: body.title || String(body.body_md).split('\n')[0].slice(0, 60), body_md: body.body_md, tags: body.tags || [], status: body.status || 'inbox', source_app: body.source?.app ?? null, source: body.source ? { ...body.source, enrich_status: 'none' } : null, created_at: now(), updated_at: now() };
      db.notes.push(note);
      return send(201, note);
    }
    if ((mm = /^\/notes\/([^/]+)$/.exec(path)) && req.method === 'GET') {
      if (!need('read')) return;
      const n = db.notes.find((x) => x.id === decodeURIComponent(mm[1]));
      return n ? send(200, n) : error(404, 'not_found', 'note not found');
    }
    if ((mm = /^\/notes\/([^/]+)\/usage$/.exec(path)) && req.method === 'POST') {
      if (!need('usage')) return;
      const n = db.notes.find((x) => x.id === mm[1]);
      if (!n) return error(404, 'not_found', 'note not found');
      const u = { project: body.project, ref: body.ref, by: body.by, at: now() };
      n.usages.push(u);
      return send(201, u);
    }
    if ((mm = /^\/notes\/([^/]+)\/classify$/.exec(path)) && req.method === 'POST') return error(501, 'not_configured', 'classifier not configured');
    if ((mm = /^\/notes\/([^/]+)$/.exec(path)) && req.method === 'PATCH') return error(409, 'conflict', 'version mismatch');
    if (req.method === 'GET' && path === '/spaces') {
      if (!need('read')) return;
      return send(200, db.spaces);
    }
    if ((mm = /^\/spaces\/([^/]+)\/tree$/.exec(path)) && req.method === 'GET') {
      if (!need('read')) return;
      const t = db.tree[mm[1]];
      return t ? send(200, t) : error(404, 'not_found', 'space not found');
    }
    if (req.method === 'GET' && path === '/tags') {
      if (!need('read')) return;
      const counts = new Map();
      for (const n of db.notes) for (const t of n.tags) counts.set(t, (counts.get(t) || 0) + 1);
      return send(200, [...counts].map(([name, count]) => ({ name, count })));
    }
    return error(404, 'not_found', 'no route');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = /** @type {any} */ (server.address()).port;
  return {
    baseUrl: `http://127.0.0.1:${port}${prefix}`,
    db,
    requests,
    close: () => new Promise((r) => server.close(r)),
  };
}
