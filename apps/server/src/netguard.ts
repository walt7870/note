// 防 SSRF 的抓取：解析 DNS 后只允许公网地址，连接时固定使用已校验的地址（防 DNS 重绑定），
// 手动跟随重定向，每一跳都重新检查。限时 8 秒，响应最多读取 1 MB。
import net from 'node:net';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import type { Readable } from 'node:stream';

const BLOCKED = new net.BlockList();
// IPv4 保留与内网地址
for (const [addr, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // 运营商级 NAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // 链路本地（含云元数据地址）
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4], // 组播
  ['240.0.0.0', 4], // 保留与广播
] as const) {
  BLOCKED.addSubnet(addr, prefix, 'ipv4');
}
// IPv6：只放行全球单播 2000::/3，并排除其中的特殊段
const V6_GLOBAL = new net.BlockList();
V6_GLOBAL.addSubnet('2000::', 3, 'ipv6');
const V6_BLOCKED = new net.BlockList();
for (const [addr, prefix] of [
  ['2001::', 32], // Teredo
  ['2001:db8::', 32], // 文档示例
  ['2002::', 16], // 6to4（内嵌 IPv4，无法可靠判断）
  ['2001:10::', 28],
  ['2001:20::', 28],
] as const) {
  V6_BLOCKED.addSubnet(addr, prefix, 'ipv6');
}

/** 判断地址是否为可访问的公网地址。IPv4 映射的 IPv6（::ffff:a.b.c.d）按 IPv4 判断。 */
export function isPublicAddress(ip: string): boolean {
  let addr = ip.trim();
  if (addr.startsWith('[') && addr.endsWith(']')) addr = addr.slice(1, -1);
  const zone = addr.indexOf('%');
  if (zone >= 0) return false; // 带作用域的地址都是链路本地
  const family = net.isIP(addr);
  if (family === 4) return !BLOCKED.check(addr, 'ipv4');
  if (family === 6) {
    const mapped = addr.toLowerCase().match(/^(?:0{0,4}:){0,4}:?(?:0{0,4}:)?ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPublicAddress(mapped[1]);
    // 十六进制写法的 IPv4 映射地址，例如 ::ffff:7f00:1
    const hexMapped = addr.toLowerCase().match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMapped) {
      const hi = parseInt(hexMapped[1], 16);
      const lo = parseInt(hexMapped[2], 16);
      return isPublicAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return V6_GLOBAL.check(addr, 'ipv6') && !V6_BLOCKED.check(addr, 'ipv6');
  }
  return false;
}

export type Resolver = (hostname: string) => Promise<{ address: string; family: number }[]>;

export const defaultResolver: Resolver = (hostname) => dns.promises.lookup(hostname, { all: true, verbatim: true });

export class BlockedError extends Error {}

export interface SafeFetchOptions {
  resolve?: Resolver;
  /** 地址放行判断，默认 isPublicAddress；仅测试中替换。 */
  allowAddress?: (ip: string) => boolean;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
}

export interface SafeResponse {
  url: string; // 跟随重定向后的最终地址
  status: number;
  contentType: string;
  body: Buffer;
  truncated: boolean;
}

export const USER_AGENT = 'Mozilla/5.0 (compatible; note-enrich/0.1; personal bookmark preview)';

/** 校验地址：协议、主机名、IP 字面量。返回解析后的 URL。 */
export function checkUrl(raw: string, allowAddress: (ip: string) => boolean = isPublicAddress): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new BlockedError('链接格式无效');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new BlockedError(`不支持的协议 ${u.protocol}`);
  if (u.username || u.password) throw new BlockedError('链接不能包含用户名或密码');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw new BlockedError('缺少主机名');
  if (net.isIP(host) && !allowAddress(host)) throw new BlockedError(`禁止访问内网或保留地址 ${host}`);
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host) && !net.isIP(host)) {
    throw new BlockedError(`禁止访问内部主机名 ${host}`);
  }
  return u;
}

function makeLookup(resolve: Resolver, allowAddress: (ip: string) => boolean): net.LookupFunction {
  return ((hostname: string, options: dns.LookupOptions, callback: (...args: unknown[]) => void) => {
    resolve(hostname)
      .then((addrs) => {
        if (!addrs.length) throw new BlockedError(`无法解析 ${hostname}`);
        const bad = addrs.find((a) => !allowAddress(a.address));
        if (bad) throw new BlockedError(`${hostname} 解析到内网或保留地址 ${bad.address}`);
        let list = addrs;
        if (options?.family === 4 || options?.family === 6) list = addrs.filter((a) => a.family === options.family);
        if (!list.length) throw new BlockedError(`${hostname} 没有可用地址`);
        if (options?.all) callback(null, list);
        else callback(null, list[0].address, list[0].family);
      })
      .catch((err) => callback(err));
  }) as unknown as net.LookupFunction;
}

function requestOnce(
  u: URL,
  lookup: net.LookupFunction,
  headers: Record<string, string>,
  signal: AbortSignal,
  maxBytes: number,
): Promise<{ status: number; location: string | null; contentType: string; body: Buffer; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(
      u,
      {
        method: 'GET',
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5', 'Accept-Encoding': 'gzip, deflate, br', ...headers },
        lookup,
        agent: false,
        signal,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = typeof res.headers.location === 'string' ? res.headers.location : null;
        const contentType = String(res.headers['content-type'] ?? '');
        if (status >= 300 && status < 400 && location) {
          res.resume();
          resolve({ status, location, contentType, body: Buffer.alloc(0), truncated: false });
          return;
        }
        let stream: Readable = res;
        const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
        if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(zlib.createGunzip());
        else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
        else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
        const chunks: Buffer[] = [];
        let size = 0;
        let done = false;
        const finish = (truncated: boolean) => {
          if (done) return;
          done = true;
          resolve({ status, location: null, contentType, body: Buffer.concat(chunks).subarray(0, maxBytes), truncated });
        };
        stream.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
          size += chunk.length;
          if (size >= maxBytes) {
            finish(true);
            req.destroy();
          }
        });
        stream.on('end', () => finish(false));
        stream.on('error', (err) => (done ? undefined : reject(err)));
      },
    );
    req.on('error', (err) => reject(err));
    req.end();
  });
}

export async function safeFetch(rawUrl: string, opts: SafeFetchOptions = {}): Promise<SafeResponse> {
  const allow = opts.allowAddress ?? isPublicAddress;
  const lookup = makeLookup(opts.resolve ?? defaultResolver, allow);
  const maxBytes = opts.maxBytes ?? 1024 * 1024;
  const maxRedirects = opts.maxRedirects ?? 5;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('请求超时')), opts.timeoutMs ?? 8000);
  try {
    let current = checkUrl(rawUrl, allow);
    for (let hop = 0; ; hop++) {
      const r = await requestOnce(current, lookup, opts.headers ?? {}, controller.signal, maxBytes);
      if (r.location) {
        if (hop >= maxRedirects) throw new Error(`重定向超过 ${maxRedirects} 次`);
        current = checkUrl(new URL(r.location, current).toString(), allow);
        continue;
      }
      return { url: current.toString(), status: r.status, contentType: r.contentType, body: r.body, truncated: r.truncated };
    }
  } catch (err) {
    if (controller.signal.aborted) throw new Error('请求超时');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
