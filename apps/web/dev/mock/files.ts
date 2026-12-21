// 模拟「文件」接口（docs/API.md「文件」）。数据在内存里，按用户分开；行为按服务端实现简化：
// - 上传：请求体就是文件内容；按扩展名和文件头判断类型；单个上限 1 GB、每人 5 GB；
// - 转存：链接里含 fail 的 3 秒后失败，含 slow 的约 12 秒完成，其余约 4 秒完成，期间返回递增的进度；
// - 下载：签名地址 sig=mock，按 inline=1 决定 inline / attachment。
import type { IncomingMessage, ServerResponse } from 'node:http';

type Send = (status: number, body?: unknown) => void;
type Fail = (status: number, code: string, message: string) => void;

interface MockFile {
  id: string;
  user: string;
  kind: 'folder' | 'file';
  name: string;
  parent_id: string | null;
  created_at: string;
  updated_at: string;
  size: number;
  mime: string | null;
  status: 'ready' | 'importing' | 'failed';
  source_url: string | null;
  error?: string;
  data?: Buffer;
  progress?: { received: number; total: number | null };
}

const MAX_FILE = 1024 * 1024 * 1024;
const QUOTA = 5 * 1024 * 1024 * 1024;
let files = new Map<string, MockFile>();
let seq = 0;
const id = () => `F${Date.now().toString(36).toUpperCase()}${(++seq).toString(36).toUpperCase().padStart(4, '0')}`;
const iso = (minutesAgo = 0) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

function guessMime(name: string, head: Buffer): string {
  if (head.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  if (head[0] === 0x89 && head.subarray(1, 4).toString() === 'PNG') return 'image/png';
  if (head[0] === 0xff && head[1] === 0xd8) return 'image/jpeg';
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', html: 'text/html', svg: 'image/svg+xml',
    zip: 'application/zip', pdf: 'application/pdf', mp4: 'video/mp4', mp3: 'audio/mpeg', png: 'image/png', jpg: 'image/jpeg',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  };
  return map[ext] ?? (head.includes(0) ? 'application/octet-stream' : 'text/plain');
}

function previewOf(mime: string | null): [string, string] | null {
  const m = (mime ?? '').toLowerCase();
  if (/^image\/(jpeg|png|gif|webp|avif|bmp)$/.test(m)) return ['image', m];
  if (m === 'application/pdf') return ['pdf', m];
  if (/^audio\//.test(m)) return ['audio', m];
  if (/^video\/(mp4|webm)$/.test(m)) return ['video', m];
  if (isText(m)) return ['text', 'text/plain; charset=utf-8'];
  return null;
}
const isText = (m: string) => m.startsWith('text/') || ['application/json', 'application/yaml', 'application/xml', 'image/svg+xml'].includes(m);

function view(f: MockFile) {
  const v: Record<string, unknown> = { id: f.id, kind: f.kind, name: f.name, parent_id: f.parent_id, created_at: f.created_at, updated_at: f.updated_at };
  if (f.kind === 'file') {
    Object.assign(v, { size: f.size, mime: f.mime, status: f.status, backend: 'local', source_url: f.source_url });
    if (f.error) v.error = f.error;
    if (f.status === 'importing' && f.progress) v.progress = f.progress;
    if (f.status === 'ready') {
      const base = `files/${f.id}/download?exp=9999999999&sig=mock`;
      const p = previewOf(f.mime);
      Object.assign(v, { download_url: base, preview: p?.[0] ?? null, text: isText(f.mime ?? '') });
      if (p) v.inline_url = `${base}&inline=1`;
    }
  }
  return v;
}

const children = (user: string, parent: string | null) =>
  [...files.values()]
    .filter((f) => f.user === user && f.parent_id === parent)
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, 'zh') : a.kind === 'folder' ? -1 : 1));

function crumbsOf(user: string, id: string | null) {
  const out: { id: string; name: string }[] = [];
  let cur = id;
  while (cur) {
    const f = files.get(cur);
    if (!f || f.user !== user) break;
    out.unshift({ id: f.id, name: f.name });
    cur = f.parent_id;
  }
  return out;
}

function uniqueName(user: string, parent: string | null, name: string, except?: string) {
  const taken = (n: string) => [...files.values()].some((f) => f.user === user && f.parent_id === parent && f.name === n && f.id !== except);
  if (!taken(name)) return name;
  const i = name.lastIndexOf('.');
  const [stem, ext] = i > 0 && name.length - i <= 10 ? [name.slice(0, i), name.slice(i)] : [name, ''];
  for (let n = 2; ; n++) if (!taken(`${stem} (${n})${ext}`)) return `${stem} (${n})${ext}`;
}

const quotas = new Map<string, number>();
/** 管理员设置的单独上限（MB），null 表示恢复默认。 */
export function setFilesQuota(user: string, mb: number | null) {
  if (mb === null) quotas.delete(user);
  else quotas.set(user, mb * 1024 * 1024);
}

function usage(user: string) {
  const mine = [...files.values()].filter((f) => f.user === user && f.kind === 'file');
  const quota = quotas.get(user);
  return { used_bytes: mine.reduce((s, f) => s + f.size, 0), count: mine.length, quota_bytes: quota ?? QUOTA, custom: quota !== undefined, max_file_bytes: MAX_FILE, backend: 'local' };
}

/** 管理后台用户列表里的文件空间。 */
export function filesStorageOf(user: string) {
  const { used_bytes, count, quota_bytes, custom } = usage(user);
  return { used_bytes, count, quota_bytes, custom };
}

function add(user: string, f: Partial<MockFile> & Pick<MockFile, 'kind' | 'name'>): MockFile {
  const t = iso();
  const row: MockFile = { id: id(), user, parent_id: null, created_at: t, updated_at: t, size: 0, mime: null, status: 'ready', source_url: null, ...f };
  files.set(row.id, row);
  return row;
}

function fileWith(user: string, name: string, data: Buffer, parent: string | null, minutesAgo: number, source_url: string | null = null) {
  const t = iso(minutesAgo);
  return add(user, { kind: 'file', name, data, size: data.length, mime: guessMime(name, data), parent_id: parent, source_url, created_at: t, updated_at: t });
}

const seeded = new Set<string>();
/** 每个用户第一次访问时放一组演示文件（内容是虚构的）。 */
function seedFor(user: string) {
  if (seeded.has(user)) return;
  seeded.add(user);
  const docs = add(user, { kind: 'folder', name: '资料', created_at: iso(4000), updated_at: iso(60) });
  const contracts = add(user, { kind: 'folder', name: '合同与发票', parent_id: docs.id, created_at: iso(3000), updated_at: iso(300) });
  add(user, { kind: 'folder', name: '截图', created_at: iso(2000), updated_at: iso(800) });
  const pad = (s: string, n: number) => Buffer.concat([Buffer.from(s), Buffer.alloc(Math.max(0, n - s.length), 32)]);
  fileWith(user, '2026 年度阅读清单.md', Buffer.from('# 2026 年度阅读清单\n\n- 《设计数据密集型应用》\n- 《人月神话》\n- 《重构》第二版\n\n读完一本在这里打勾。\n'), docs.id, 90);
  fileWith(user, '产品需求说明 v3.pdf', pad('%PDF-1.7\n% 演示用的空白文档\n', 1_843_200), docs.id, 240, 'https://example.com/files/prd-v3.pdf');
  fileWith(user, '用户访谈记录.docx', pad('PK演示文档', 286_720), docs.id, 1500);
  fileWith(user, '季度预算.xlsx', pad('PK演示表格', 96_256), contracts.id, 300);
  fileWith(user, '服务协议（盖章版）.pdf', pad('%PDF-1.7\n', 734_003), contracts.id, 2900);
  fileWith(user, 'meeting-notes-2026-12-03.txt', Buffer.from('12 月 3 日周会\n\n1. 文件管理功能评审\n2. 安卓分享入口\n3. 下周发布计划\n'), null, 30);
  fileWith(user, '数据导出-全部收藏.json', Buffer.from(JSON.stringify({ exported_at: '2026-12-01', items: [{ title: '示例', url: 'https://example.com' }] }, null, 2)), null, 600);
  fileWith(user, '项目素材包.zip', pad('PK', 12_582_912), null, 4300, 'https://example.com/assets/project-kit.zip');
  add(user, { kind: 'file', name: 'presentation-final.pptx', status: 'failed', source_url: 'https://example.com/private/presentation-final.pptx', error: '对方返回 HTTP 403', created_at: iso(20), updated_at: iso(19) });
}

// ---- 需求附件：parent_id 为 `req:<需求 id>`，不出现在「文件」列表和搜索里（与服务端一致） ----
type ReqCheck = (user: string, reqId: string) => { status: number; code: string; message: string } | null;
let reqCheck: ReqCheck = () => ({ status: 404, code: 'not_found', message: '需求不存在' });
export function setReqUploadCheck(fn: ReqCheck) {
  reqCheck = fn;
}
/** 需求附件（带签名下载地址）。 */
export function reqFiles(owner: string, reqId: string) {
  return [...files.values()]
    .filter((f) => f.user === owner && f.parent_id === `req:${reqId}`)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((f) => {
      const { parent_id: _p, backend: _b, ...rest } = view(f) as Record<string, unknown>;
      return rest;
    });
}
export function reqFileText(owner: string, reqId: string, fid: string) {
  const f = files.get(fid);
  return f && f.user === owner && f.parent_id === `req:${reqId}` ? f : undefined;
}
export function deleteReqFiles(owner: string, reqId: string, fid?: string) {
  for (const f of [...files.values()]) if (f.user === owner && f.parent_id === `req:${reqId}` && (!fid || f.id === fid)) files.delete(f.id);
}
export function addReqFile(owner: string, reqId: string, name: string, data: Buffer, minutesAgo = 0) {
  return fileWith(owner, name, data, `req:${reqId}`, minutesAgo);
}
export { isText as isTextMime };

export function resetFiles() {
  files = new Map();
  seeded.clear();
  quotas.clear();
}

function startImport(f: MockFile, url: string) {
  const fail = url.includes('fail');
  const total = fail ? null : url.includes('slow') ? 48 * 1024 * 1024 : 3 * 1024 * 1024;
  const steps = url.includes('slow') ? 12 : 4;
  let n = 0;
  const timer = setInterval(() => {
    n += 1;
    const cur = files.get(f.id);
    if (!cur || cur.status !== 'importing') return clearInterval(timer);
    if (fail && n >= 3) {
      clearInterval(timer);
      Object.assign(cur, { status: 'failed', error: '对方返回 HTTP 404', progress: undefined, updated_at: iso() });
      return;
    }
    if (total && n < steps) {
      cur.progress = { received: Math.round((total * n) / steps), total };
      return;
    }
    if (total) {
      clearInterval(timer);
      const data = Buffer.alloc(total, 0);
      data.write('%PDF-1.7\n');
      Object.assign(cur, { status: 'ready', data, size: total, mime: guessMime(cur.name, data), progress: undefined, updated_at: iso() });
    }
  }, 1000);
}

/** 签名下载（不需要令牌）。返回 true 表示已处理。 */
export function handleFileDownload(path: string, url: URL, res: ServerResponse): boolean {
  const m = path.match(/^\/files\/([^/]+)\/download$/);
  if (!m || url.searchParams.get('sig') !== 'mock') return false;
  const f = files.get(m[1]);
  if (!f || f.kind !== 'file' || !f.data) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 'not_found', message: '文件不存在' } }));
    return true;
  }
  const p = previewOf(f.mime);
  const inline = url.searchParams.get('inline') === '1' && p;
  const type = inline ? p![1] : /html|svg|javascript|xml/.test(f.mime ?? '') ? 'application/octet-stream' : (f.mime ?? 'application/octet-stream');
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': String(f.data.length),
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox",
  });
  res.end(f.data);
  return true;
}

/** 需要登录的文件接口。返回 true 表示已处理。 */
export function handleFiles(
  req: IncomingMessage,
  path: string,
  url: URL,
  method: string,
  raw: Buffer,
  body: Record<string, unknown>,
  user: string,
  send: Send,
  fail: Fail,
): boolean {
  if (!path.startsWith('/files')) return false;
  seedFor(user);
  const mine = (fid: string) => {
    const f = files.get(fid);
    return f && f.user === user ? f : undefined;
  };
  const folderOk = (fid: unknown): fid is string | null => fid === null || fid === undefined || fid === '' || mine(String(fid))?.kind === 'folder';
  const norm = (v: unknown) => (v === undefined || v === '' ? null : (v as string | null));

  if (path === '/files' && method === 'GET') {
    const q = url.searchParams.get('q')?.trim();
    const parent = url.searchParams.get('parent_id') || null;
    if (parent && mine(parent)?.kind !== 'folder') return fail(404, 'not_found', '文件夹不存在'), true;
    const items = q
      ? [...files.values()].filter((f) => f.user === user && !f.parent_id?.startsWith('req:') && f.name.toLowerCase().includes(q.toLowerCase()))
      : children(user, parent);
    return send(200, { folder: q ? null : parent, path: q ? [] : crumbsOf(user, parent), items: items.map(view), usage: usage(user) }), true;
  }
  if (path === '/files/usage' && method === 'GET') return send(200, usage(user)), true;
  if (path === '/files/folders' && method === 'POST') {
    const name = String(body.name ?? '').trim();
    if (!name) return fail(400, 'bad_request', 'name 不能为空'), true;
    const parent = norm(body.parent_id);
    if (!folderOk(parent)) return fail(404, 'not_found', '文件夹不存在'), true;
    return send(201, view(add(user, { kind: 'folder', name: uniqueName(user, parent, name.replace(/[\\/]/g, '_')), parent_id: parent }))), true;
  }
  if (path === '/files/upload' && method === 'POST') {
    const name = url.searchParams.get('name')?.trim();
    if (!name) return fail(400, 'bad_request', '缺少文件名（?name=）'), true;
    const reqId = url.searchParams.get('req_id') || null;
    if (reqId) {
      const bad = reqCheck(user, reqId);
      if (bad) return fail(bad.status, bad.code, bad.message), true;
    }
    const parent = reqId ? `req:${reqId}` : url.searchParams.get('parent_id') || null;
    if (!reqId && !folderOk(parent)) return fail(404, 'not_found', '文件夹不存在'), true;
    if (raw.length > MAX_FILE) return fail(413, 'file_too_large', '单个文件最大 1.0 GB'), true;
    const u = usage(user);
    if (u.used_bytes + raw.length > u.quota_bytes) return fail(413, 'quota_exceeded', '文件空间不够。删除不用的文件，或联系管理员扩容'), true;
    if (name.includes('fail-upload')) return fail(502, 'storage_failed', '保存到文件存储失败，请稍后重试'), true;
    const clean = name.replace(/[\\/]/g, '_');
    const f = add(user, { kind: 'file', name: uniqueName(user, parent, clean), parent_id: parent, data: raw, size: raw.length, mime: guessMime(clean, raw) });
    void req;
    return send(201, view(f)), true;
  }
  if (path === '/files/import' && method === 'POST') {
    const link = String(body.url ?? '').trim();
    if (!/^https?:\/\//i.test(link)) return fail(400, 'bad_request', 'url 不是有效的链接'), true;
    if (/^https?:\/\/(127\.|10\.|192\.168\.|localhost)/i.test(link)) return fail(400, 'blocked_url', '不能转存这个地址'), true;
    const parent = norm(body.parent_id);
    if (!folderOk(parent)) return fail(404, 'not_found', '文件夹不存在'), true;
    let name = String(body.name ?? '').trim();
    if (!name) name = decodeURIComponent(new URL(link).pathname.split('/').pop() || '') || new URL(link).hostname;
    const f = add(user, { kind: 'file', name: uniqueName(user, parent, name), parent_id: parent, status: 'importing', source_url: link, progress: { received: 0, total: null } });
    startImport(f, link);
    return send(202, view(f)), true;
  }
  let m = path.match(/^\/files\/([^/]+)\/text$/);
  if (m && method === 'GET') {
    const f = mine(m[1]);
    if (!f) return fail(404, 'not_found', '文件不存在'), true;
    if (!isText(f.mime ?? '')) return fail(415, 'not_text', '这个文件不是文本，请下载后查看'), true;
    const max = Math.min(Number(url.searchParams.get('max') ?? 200000), 1024 * 1024);
    const text = (f.data ?? Buffer.alloc(0)).subarray(0, max).toString('utf8');
    return send(200, { id: f.id, name: f.name, mime: f.mime, size: f.size, text, truncated: f.size > max }), true;
  }
  m = path.match(/^\/files\/([^/]+)$/);
  if (m) {
    const f = mine(m[1]);
    if (!f) return fail(404, 'not_found', '文件不存在'), true;
    if (method === 'GET') return send(200, { ...view(f), path: crumbsOf(user, f.parent_id) }), true;
    if (method === 'PATCH') {
      let parent = f.parent_id;
      if ('parent_id' in body) {
        parent = norm(body.parent_id);
        if (!folderOk(parent)) return fail(400, 'bad_request', '目标不是文件夹'), true;
        if (f.kind === 'folder' && parent && crumbsOf(user, parent).some((p) => p.id === f.id)) return fail(400, 'bad_request', '不能把文件夹移到它自己里面'), true;
      }
      const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().replace(/[\\/]/g, '_') : f.name;
      Object.assign(f, { parent_id: parent, name: uniqueName(user, parent, name, f.id), updated_at: iso() });
      return send(200, view(f)), true;
    }
    if (method === 'DELETE') {
      const drop = (x: MockFile) => {
        for (const c of [...files.values()].filter((c) => c.parent_id === x.id)) drop(c);
        files.delete(x.id);
      };
      drop(f);
      return send(204), true;
    }
  }
  return false;
}
