// 来源补全：展开短链、读取 Open Graph / title / description；B 站用公开接口取标题和 UP 主。
// 异步执行，失败只把 enrich_status 标为 failed，不影响笔记本身。不做任何绕过登录或风控的抓取。
import type { Store } from './store.ts';
import type { SourceMeta } from './types.ts';
import { safeFetch } from './netguard.ts';
import type { SafeFetchOptions, SafeResponse } from './netguard.ts';
import { collapseSpaces, truncate } from './text.ts';

export type PageFetcher = (url: string, opts?: SafeFetchOptions) => Promise<SafeResponse>;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try {
        return String.fromCodePoint(code);
      } catch {
        return m;
      }
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function parseAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

function clean(v: string | undefined, max: number): string | undefined {
  if (!v) return undefined;
  const s = collapseSpaces(v);
  return s ? truncate(s, max) : undefined;
}

/** 从 HTML 中读取标题、描述、封面、作者、站点名。 */
export function parseHtmlMeta(html: string, pageUrl: string): SourceMeta {
  const meta: Record<string, string> = {};
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = parseAttrs(m[0]);
    const key = (a.property ?? a.name ?? a.itemprop ?? '').toLowerCase();
    if (key && a.content !== undefined && !(key in meta)) meta[key] = a.content;
  }
  const titleTag = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  let image: string | undefined = meta['og:image'] ?? meta['twitter:image'] ?? meta['image'];
  if (image) {
    try {
      image = new URL(image, pageUrl).toString();
    } catch {
      image = undefined;
    }
  }
  let site: string | undefined = meta['og:site_name'];
  if (!site) {
    try {
      site = new URL(pageUrl).hostname;
    } catch {
      // 忽略
    }
  }
  const out: SourceMeta = {
    title: clean(meta['og:title'] ?? meta['twitter:title'] ?? (titleTag ? decodeEntities(titleTag) : undefined), 200),
    description: clean(meta['og:description'] ?? meta['description'] ?? meta['twitter:description'], 500),
    image: image && /^https?:/i.test(image) ? image : undefined,
    author: clean(meta['author'] ?? meta['article:author'] ?? meta['og:article:author'], 100),
    site: clean(site, 100),
  };
  for (const k of Object.keys(out) as (keyof SourceMeta)[]) if (out[k] === undefined) delete out[k];
  return out;
}

function charsetOf(contentType: string, body: Buffer): string {
  const fromHeader = contentType.match(/charset=["']?([\w-]+)/i)?.[1];
  if (fromHeader) return fromHeader;
  const head = body.subarray(0, 2048).toString('latin1');
  return head.match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1] ?? 'utf-8';
}

export function decodeBody(r: SafeResponse): string {
  try {
    return new TextDecoder(charsetOf(r.contentType, r.body)).decode(r.body);
  } catch {
    return new TextDecoder('utf-8').decode(r.body);
  }
}

/** 从 B 站视频地址里取 BV 号或 av 号。 */
export function bilibiliVideoId(url: string): { bvid?: string; aid?: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!/(^|\.)bilibili\.com$/i.test(u.hostname)) return null;
  const bv = u.pathname.match(/\/video\/(BV[0-9A-Za-z]{10})/);
  if (bv) return { bvid: bv[1] };
  const av = u.pathname.match(/\/video\/av(\d+)/i);
  if (av) return { aid: av[1] };
  return null;
}

async function bilibiliMeta(id: { bvid?: string; aid?: string }, fetcher: PageFetcher): Promise<SourceMeta | null> {
  const q = id.bvid ? `bvid=${id.bvid}` : `aid=${id.aid}`;
  try {
    const r = await fetcher(`https://api.bilibili.com/x/web-interface/view?${q}`, { headers: { Accept: 'application/json' } });
    const data = JSON.parse(decodeBody(r)) as {
      code?: number;
      data?: { title?: string; desc?: string; pic?: string; owner?: { name?: string } };
    };
    if (data.code !== 0 || !data.data?.title) return null;
    const out: SourceMeta = { title: clean(data.data.title, 200), site: '哔哩哔哩' };
    const desc = clean(data.data.desc, 500);
    if (desc && desc !== '-') out.description = desc;
    if (data.data.owner?.name) out.author = clean(data.data.owner.name, 100);
    if (data.data.pic) out.image = data.data.pic.replace(/^http:/, 'https:');
    return out;
  } catch {
    return null;
  }
}

/** 抓取并解析一条链接。返回最终地址与元数据。 */
export async function fetchMeta(url: string, fetcher: PageFetcher = safeFetch): Promise<{ url: string; meta: SourceMeta }> {
  const page = await fetcher(url);
  if (page.status >= 400) throw new Error(`HTTP ${page.status}`);
  const finalUrl = page.url;
  const vid = bilibiliVideoId(finalUrl);
  if (vid) {
    const bm = await bilibiliMeta(vid, fetcher);
    if (bm) return { url: finalUrl, meta: bm };
  }
  const isHtml = /html|xml/i.test(page.contentType) || page.body.subarray(0, 512).toString('latin1').includes('<');
  const meta = isHtml ? parseHtmlMeta(decodeBody(page), finalUrl) : {};
  return { url: finalUrl, meta };
}

/** 进程内补全队列：并发 2，同一笔记不重复排队。 */
export class Enricher {
  store: Store;
  fetcher: PageFetcher;
  concurrency: number;
  queue: string[] = [];
  queued = new Set<string>();
  running = 0;
  idleWaiters: (() => void)[] = [];

  constructor(store: Store, fetcher: PageFetcher = safeFetch, concurrency = 2) {
    this.store = store;
    this.fetcher = fetcher;
    this.concurrency = concurrency;
  }

  schedule(id: string): void {
    if (this.queued.has(id)) return;
    this.queued.add(id);
    this.queue.push(id);
    this.pump();
  }

  /** 启动时把上次未完成的补全重新排队。 */
  resumePending(): void {
    for (const id of this.store.pendingEnrichIds()) this.schedule(id);
  }

  /** 等待队列清空（测试用）。 */
  idle(): Promise<void> {
    if (!this.running && !this.queue.length) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }

  private pump(): void {
    while (this.running < this.concurrency && this.queue.length) {
      const id = this.queue.shift()!;
      this.running++;
      this.run(id)
        .catch(() => undefined)
        .finally(() => {
          this.running--;
          this.queued.delete(id);
          this.pump();
          if (!this.running && !this.queue.length) {
            const w = this.idleWaiters.splice(0);
            for (const f of w) f();
          }
        });
    }
  }

  async run(id: string): Promise<void> {
    const s = this.store.getSourceRow(id);
    if (!s) return;
    const target = s.original_url || s.url;
    if (!target) {
      this.store.setEnrichStatus(id, 'none');
      return;
    }
    this.store.setEnrichStatus(id, 'pending');
    try {
      const r = await fetchMeta(target, this.fetcher);
      this.store.applyEnrichResult(id, r);
    } catch (err) {
      this.store.setEnrichStatus(id, 'failed', truncate(String((err as Error)?.message ?? err), 300));
    }
  }
}
