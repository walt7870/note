// HTTP 应用：路由、认证、CORS、错误处理、静态文件。
import { Hono } from 'hono';
import type { Context, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { DB } from './db.ts';
import type { Config } from './config.ts';
import { Store } from './store.ts';
import type { SourceInput } from './store.ts';
import { ApiError, badRequest, notFound } from './errors.ts';
import { RateLimiter, createToken, hasScope, verifyPassword, verifyToken } from './auth.ts';
import type { TokenRecord } from './auth.ts';
import { Enricher } from './enrich.ts';
import type { PageFetcher } from './enrich.ts';
import { safeFetch, isPublicAddress } from './netguard.ts';
import { deriveShareTitle, detectApp, extractFirstUrl } from './share.ts';
import {
  MAX_ATTACHMENT_BYTES,
  attachmentPath,
  detectImageMime,
  getAttachment,
  removeFiles,
  sanitizeName,
  saveAttachment,
  signAttachment,
  verifyAttachmentSig,
} from './attachments.ts';
import { ClassifierError, createClassifier, describeProviders, loadClassifierConfig, pickProvider } from './classifier.ts';
import { serveWeb } from './static.ts';
import { normalizeTags, truncate } from './text.ts';
import fs from 'node:fs';
import { APPS, KINDS, STATUSES, VISIBILITIES, isOneOf } from './types.ts';
import type { App, Kind, Scope, Status, Visibility } from './types.ts';

type Env = { Variables: { auth: TokenRecord }; Bindings: { incoming?: { socket?: { remoteAddress?: string } } } };

export interface AppDeps {
  db: DB;
  config: Config;
  /** 来源补全使用的抓取函数，测试中替换。 */
  fetchPage?: PageFetcher;
  /** 分类服务使用的 fetch，测试中替换。 */
  classifierFetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  loginLimiter?: RateLimiter;
}

export const SESSION_SCOPES: Scope[] = ['read', 'usage', 'write'];
export const SESSION_TTL_DAYS = 90;

// ---------- 输入校验小工具 ----------

type Obj = Record<string, unknown>;

async function readJson(c: Context): Promise<Obj> {
  let data: unknown;
  try {
    data = await c.req.json();
  } catch {
    throw badRequest('请求体必须是 JSON 对象');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw badRequest('请求体必须是 JSON 对象');
  return data as Obj;
}

function optStr(o: Obj, key: string, max: number): string | undefined {
  const v = o[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw badRequest(`${key} 必须是字符串`);
  if (v.length > max) throw badRequest(`${key} 过长（最多 ${max} 字符）`);
  return v;
}

function optNullableId(o: Obj, key: string): string | null | undefined {
  const v = o[key];
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > 64) throw badRequest(`${key} 无效`);
  return v;
}

function optEnum<T extends string>(o: Obj, key: string, list: readonly T[]): T | undefined {
  const v = o[key];
  if (v === undefined || v === null) return undefined;
  if (!isOneOf(list, v)) throw badRequest(`${key} 必须是 ${list.join(' / ')} 之一`);
  return v;
}

function optNumber(o: Obj, key: string): number | undefined {
  const v = o[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw badRequest(`${key} 必须是数字`);
  return v;
}

function optTags(o: Obj): string[] | undefined {
  const v = o.tags;
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.some((t) => typeof t !== 'string')) throw badRequest('tags 必须是字符串数组');
  return normalizeTags(v);
}

function isHttpUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** 取客户端 IP：直连对端是本机或内网（即经过反向代理）时才信任 X-Real-IP / X-Forwarded-For。 */
export function clientIp(c: Context<Env>): string {
  const remote = c.env?.incoming?.socket?.remoteAddress ?? '';
  const trusted = !remote || !isPublicAddress(remote);
  if (trusted) {
    const real = c.req.header('x-real-ip')?.trim();
    if (real) return real;
    const xff = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
    if (xff) return xff;
  }
  return remote || 'unknown';
}

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

export function createApp(deps: AppDeps) {
  const { db, config } = deps;
  const env = deps.env ?? process.env;
  const base = config.basePath;
  const apiPrefix = `${base}/api/v1`;

  const store = new Store(db, {
    attachmentUrl: (id) => {
      const { exp, sig } = signAttachment(config.signingSecret, id);
      return `${apiPrefix}/attachments/${id}?exp=${exp}&sig=${sig}`;
    },
  });
  const enricher = new Enricher(store, deps.fetchPage ?? safeFetch);
  const limiter = deps.loginLimiter ?? new RateLimiter(10, 10 * 60_000);

  const app = new Hono<Env>();

  const onError = (err: Error, c: Context<Env>) => {
    if (err instanceof ApiError) {
      return c.json({ ...errorBody(err.code, err.message), ...(err.extra ?? {}) }, err.status as 400);
    }
    console.error('[note-server] 未处理的错误', err);
    return c.json(errorBody('internal', '服务器内部错误'), 500);
  };
  app.onError(onError);

  // ---------- CORS ----------
  const allowed = new Set(config.corsOrigins);
  app.use(`${apiPrefix}/*`, async (c, next) => {
    const origin = c.req.header('origin');
    const ok = origin && allowed.has(origin);
    if (c.req.method === 'OPTIONS') {
      if (!ok) return c.body(null, 204);
      return c.body(null, 204, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin',
      });
    }
    await next();
    if (ok) {
      c.res.headers.set('Access-Control-Allow-Origin', origin);
      c.res.headers.append('Vary', 'Origin');
    }
  });

  // ---------- 认证 ----------
  const authenticate = (c: Context<Env>, need: Scope): TokenRecord => {
    const h = c.req.header('authorization') ?? '';
    const m = h.match(/^Bearer\s+(\S+)$/i);
    const rec = m ? verifyToken(db, m[1]) : null;
    if (!rec) throw new ApiError(401, 'unauthorized', '缺少或无效的访问令牌');
    if (!hasScope(rec.scopes, need)) throw new ApiError(403, 'forbidden', `该令牌没有 ${need} 权限`);
    return rec;
  };
  const auth =
    (need: Scope): MiddlewareHandler<Env> =>
    async (c, next) => {
      c.set('auth', authenticate(c, need));
      await next();
    };

  const api = new Hono<Env>();
  api.onError(onError);
  api.use(
    '*',
    bodyLimit({
      maxSize: MAX_ATTACHMENT_BYTES + 256 * 1024,
      onError: () => {
        throw new ApiError(413, 'payload_too_large', '请求体过大');
      },
    }),
  );

  api.get('/health', (c) => c.json({ ok: true, version: config.version }));

  api.post('/auth/login', async (c) => {
    const ip = clientIp(c);
    const wait = limiter.retryAfter(ip);
    if (wait > 0) {
      c.header('Retry-After', String(wait));
      return c.json(errorBody('rate_limited', `尝试次数过多，请 ${Math.ceil(wait / 60)} 分钟后再试`), 429);
    }
    const body = await readJson(c);
    const password = optStr(body, 'password', 1024) ?? '';
    if (!config.passwordHash) throw new ApiError(501, 'login_disabled', '服务端未配置登录密码（NOTE_PASSWORD_HASH）');
    const ok = password !== '' && (await verifyPassword(password, config.passwordHash).catch(() => false));
    if (!ok) {
      limiter.record(ip);
      throw new ApiError(401, 'invalid_password', '密码错误');
    }
    const t = createToken(db, { name: `web 登录 ${ip}`, scopes: SESSION_SCOPES, kind: 'session', ttlDays: SESSION_TTL_DAYS });
    return c.json({ token: t.token, scopes: t.scopes, expires_at: t.expires_at });
  });

  // ---------- 笔记 ----------

  api.get('/notes', auth('read'), (c) => {
    const q = c.req.query();
    const list = (v: string | undefined) =>
      v
        ? v
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;
    const limitRaw = q.limit;
    const limit = limitRaw === undefined ? 30 : Number(limitRaw);
    if (!Number.isFinite(limit)) throw badRequest('limit 必须是数字');
    const result = store.listNotes({
      q: q.q,
      kind: list(q.kind),
      status: list(q.status),
      tags: (c.req.queries('tag') ?? []).filter(Boolean),
      space_id: q.space_id || undefined,
      parent_id: q.parent_id || undefined,
      app: q.app || undefined,
      since: q.since || undefined,
      limit,
      cursor: q.cursor || undefined,
    });
    return c.json(result);
  });

  function parseSourceInput(v: unknown): SourceInput | null {
    if (v === undefined || v === null) return null;
    if (typeof v !== 'object' || Array.isArray(v)) throw badRequest('source 必须是对象');
    const o = v as Obj;
    const app = optEnum(o, 'app', APPS);
    if (!app) throw badRequest('source.app 必填');
    const url = optStr(o, 'url', 4096)?.trim() || null;
    if (url && !isHttpUrl(url)) throw badRequest('source.url 必须是 http(s) 链接');
    return {
      app,
      url,
      original_url: url,
      raw_payload: optStr(o, 'raw_payload', 100_000) ?? null,
      device: optStr(o, 'device', 200) ?? null,
      enrich_status: url && app !== 'import' ? 'pending' : 'none',
    };
  }

  api.post('/notes', auth('write'), async (c) => {
    const body = await readJson(c);
    const kind = optEnum(body, 'kind', KINDS);
    if (!kind) throw badRequest('kind 必填');
    const { note, created } = store.createNote({
      kind,
      title: optStr(body, 'title', 1000),
      body_md: optStr(body, 'body_md', 2_000_000),
      tags: optTags(body),
      status: optEnum(body, 'status', STATUSES),
      visibility: optEnum(body, 'visibility', VISIBILITIES),
      space_id: optNullableId(body, 'space_id'),
      parent_id: optNullableId(body, 'parent_id'),
      sort_order: optNumber(body, 'sort_order'),
      source: parseSourceInput(body.source),
      client_id: optStr(body, 'client_id', 200) || null,
    });
    if (created && note.source?.enrich_status === 'pending') enricher.schedule(note.id);
    return c.json(note, created ? 201 : 200);
  });

  api.get('/notes/:id', auth('read'), (c) => c.json(store.mustGetNote(c.req.param('id'))));

  api.patch('/notes/:id', auth('write'), async (c) => {
    const body = await readJson(c);
    const version = body.version;
    if (typeof version !== 'number' || !Number.isInteger(version)) throw badRequest('version 必填且为整数', 'version_required');
    const note = store.patchNote(c.req.param('id'), {
      version,
      title: optStr(body, 'title', 1000),
      body_md: optStr(body, 'body_md', 2_000_000),
      tags: optTags(body),
      status: optEnum(body, 'status', STATUSES) as Status | undefined,
      visibility: optEnum(body, 'visibility', VISIBILITIES) as Visibility | undefined,
      kind: optEnum(body, 'kind', KINDS) as Kind | undefined,
    });
    return c.json(note);
  });

  api.delete('/notes/:id', auth('write'), (c) => {
    const id = c.req.param('id');
    const purge = c.req.query('purge');
    if (purge === '1' || purge === 'true') {
      removeFiles(config.dataDir, store.purgeNote(id));
      return c.body(null, 204);
    }
    return c.json(store.trashNote(id));
  });

  api.post('/notes/:id/move', auth('write'), async (c) => {
    const body = await readJson(c);
    if (!('space_id' in body)) throw badRequest('space_id 必填（可为 null）');
    const note = store.moveNote(c.req.param('id'), {
      space_id: optNullableId(body, 'space_id') ?? null,
      parent_id: optNullableId(body, 'parent_id') ?? null,
      sort_order: optNumber(body, 'sort_order'),
    });
    return c.json(note);
  });

  api.post('/notes/:id/usage', auth('usage'), async (c) => {
    const body = await readJson(c);
    const project = optStr(body, 'project', 200)?.trim();
    if (!project) throw badRequest('project 必填');
    const u = store.addUsage(c.req.param('id'), {
      project,
      ref: optStr(body, 'ref', 1000)?.trim() ?? '',
      by: optStr(body, 'by', 200)?.trim() || c.get('auth').name,
    });
    return c.json(u, 201);
  });

  api.post('/notes/:id/enrich', auth('write'), (c) => {
    const id = c.req.param('id');
    store.mustGetNote(id);
    const s = store.getSourceRow(id);
    if (!s || !(s.original_url || s.url)) throw badRequest('该笔记没有可补全的来源链接', 'no_source_url');
    store.setEnrichStatus(id, 'pending');
    enricher.schedule(id);
    return c.json({ id, enrich_status: 'pending' }, 202);
  });

  api.post('/notes/:id/classify', auth('write'), async (c) => {
    const note = store.mustGetNote(c.req.param('id'));
    let wanted: string | undefined;
    if (c.req.header('content-type')?.includes('json')) {
      const raw = await c.req.text();
      if (raw.trim()) {
        let body: Obj;
        try {
          body = JSON.parse(raw) as Obj;
        } catch {
          throw badRequest('请求体必须是 JSON 对象');
        }
        wanted = optStr(body, 'provider', 100);
      }
    }
    let cfg;
    try {
      cfg = loadClassifierConfig(config.dataDir);
    } catch (err) {
      throw new ApiError(501, 'classifier_misconfigured', `分类服务配置有误：${(err as Error).message}`);
    }
    const provider = pickProvider(cfg, wanted);
    if (!provider) {
      if (wanted && cfg) throw notFound(`未找到分类服务 ${wanted}`);
      throw new ApiError(501, 'classifier_not_configured', '未配置分类服务');
    }
    let classifier;
    try {
      classifier = createClassifier(provider, { fetch: deps.classifierFetch, env });
    } catch (err) {
      throw new ApiError(501, 'classifier_not_configured', (err as Error).message);
    }
    try {
      const suggestions = await classifier.classify({
        note,
        spaces: store.listSpaces().map((s) => ({ id: s.id, name: s.name, description: s.description })),
        tags: store.listTags().map((t) => t.name),
      });
      return c.json({ provider: provider.id, suggestions });
    } catch (err) {
      if (err instanceof ClassifierError || (err as Error)?.name === 'TimeoutError') {
        throw new ApiError(502, 'classifier_failed', truncate((err as Error).message, 300));
      }
      throw err;
    }
  });

  // ---------- 知识库与标签 ----------

  api.get('/spaces', auth('read'), (c) => c.json(store.listSpaces()));

  api.post('/spaces', auth('write'), async (c) => {
    const body = await readJson(c);
    const name = optStr(body, 'name', 100)?.trim();
    if (!name) throw badRequest('name 必填');
    const space = store.createSpace({
      name,
      description: optStr(body, 'description', 2000) ?? '',
      icon: optStr(body, 'icon', 100) ?? null,
    });
    return c.json(space, 201);
  });

  api.patch('/spaces/:id', auth('write'), async (c) => {
    const body = await readJson(c);
    const name = optStr(body, 'name', 100)?.trim();
    if (name === '') throw badRequest('name 不能为空');
    const space = store.updateSpace(c.req.param('id'), {
      name,
      description: optStr(body, 'description', 2000),
      icon: 'icon' in body ? (optStr(body, 'icon', 100) ?? null) : undefined,
      sort_order: optNumber(body, 'sort_order'),
    });
    return c.json(space);
  });

  api.delete('/spaces/:id', auth('write'), (c) => {
    store.deleteSpace(c.req.param('id'));
    return c.body(null, 204);
  });

  api.get('/spaces/:id/tree', auth('read'), (c) => c.json(store.tree(c.req.param('id'))));

  api.get('/tags', auth('read'), (c) => c.json(store.listTags()));

  // ---------- 分享接收 ----------

  api.post('/share', auth('write'), async (c) => {
    const body = await readJson(c);
    const text = optStr(body, 'text', 100_000) ?? '';
    const subject = optStr(body, 'subject', 2000) ?? '';
    const urlField = optStr(body, 'url', 4096)?.trim() || null;
    const device = optStr(body, 'device', 200) ?? null;
    const clientId = optStr(body, 'client_id', 200) || null;
    const explicitApp = optEnum(body, 'app', APPS) as App | undefined;
    if (!text.trim() && !subject.trim() && !urlField) throw badRequest('text、subject、url 至少提供一项');
    if (clientId) {
      const existing = store.findByClientId(clientId);
      if (existing) return c.json(existing, 200);
    }
    const link = (urlField && isHttpUrl(urlField) ? new URL(urlField).toString() : null) ?? extractFirstUrl(text) ?? extractFirstUrl(subject);
    const app: App = explicitApp ?? detectApp(link);
    const raw = text || subject || urlField || '';
    const isClip = Boolean(link);
    const { note, created } = store.createNote({
      kind: isClip ? 'clip' : 'memo',
      title: isClip ? deriveShareTitle(subject, text, link) : subject.trim() || undefined,
      title_auto: true,
      body_md: isClip ? '' : text || subject,
      status: 'inbox',
      source: {
        app,
        url: link,
        original_url: link,
        raw_payload: raw,
        device,
        enrich_status: link ? 'pending' : 'none',
      },
      client_id: clientId,
    });
    if (created && link) enricher.schedule(note.id);
    return c.json(note, created ? 201 : 200);
  });

  // ---------- 附件 ----------

  api.post('/attachments', auth('write'), async (c) => {
    let form: Record<string, unknown>;
    try {
      form = await c.req.parseBody();
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw badRequest('请求必须是 multipart/form-data');
    }
    const file = form.file;
    if (!(file instanceof File)) throw badRequest('缺少文件字段 file');
    if (file.size > MAX_ATTACHMENT_BYTES) throw new ApiError(413, 'payload_too_large', '单个附件最大 10 MB');
    if (file.size === 0) throw badRequest('文件为空');
    const data = new Uint8Array(await file.arrayBuffer());
    const mime = detectImageMime(data);
    if (!mime) throw new ApiError(400, 'unsupported_type', '只接受图片（JPEG、PNG、GIF、WebP、AVIF、HEIC、BMP）');
    const noteId = typeof form.note_id === 'string' && form.note_id ? form.note_id : null;
    if (noteId) store.mustGetNote(noteId);
    const row = saveAttachment(db, config.dataDir, { data, mime, name: sanitizeName(file.name, mime), note_id: noteId });
    return c.json(
      { id: row.id, url: store.opts.attachmentUrl(row.id), mime: row.mime, name: row.name, size: row.size },
      201,
    );
  });

  api.get('/attachments/:id', (c) => {
    const id = c.req.param('id');
    // 有效签名可直接访问；否则需要 read 令牌
    if (!verifyAttachmentSig(config.signingSecret, id, c.req.query('exp'), c.req.query('sig'))) authenticate(c, 'read');
    const row = getAttachment(db, id);
    if (!row) throw notFound('附件不存在');
    const file = attachmentPath(config.dataDir, row.sha256);
    if (!fs.existsSync(file)) throw notFound('附件文件缺失');
    return new Response(fs.readFileSync(file), {
      headers: {
        'Content-Type': row.mime,
        'Content-Length': String(row.size),
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(row.name)}`,
        'Content-Security-Policy': "default-src 'none'",
      },
    });
  });

  // ---------- 管理 ----------

  api.get('/classifier/providers', auth('admin'), (c) => {
    let cfg;
    try {
      cfg = loadClassifierConfig(config.dataDir);
    } catch (err) {
      throw new ApiError(501, 'classifier_misconfigured', `分类服务配置有误：${(err as Error).message}`);
    }
    return c.json(describeProviders(cfg, env));
  });

  api.all('*', () => {
    throw notFound('接口不存在');
  });

  app.route(apiPrefix, api);

  // ---------- Web 静态文件 ----------
  if (base) app.get(base, (c) => c.redirect(`${base}/${new URL(c.req.url).search}`, 301));
  app.on(['GET', 'HEAD'], `${base}/*`, (c) => {
    const pathname = new URL(c.req.url).pathname;
    if (pathname === `${base}/api` || pathname.startsWith(`${base}/api/`)) throw notFound('接口不存在');
    const res = serveWeb(config.webDist, pathname.slice(base.length) || '/', c.req.method);
    if (!res) return c.text('Not Found', 404);
    return res;
  });
  app.notFound((c) => {
    const pathname = new URL(c.req.url).pathname;
    if (pathname.startsWith(`${base}/api`)) return c.json(errorBody('not_found', '接口不存在'), 404);
    return c.text('Not Found', 404);
  });

  return { app, store, enricher };
}
