// 认证：scrypt 密码校验、令牌（数据库只存 SHA-256）、登录限速。
import { scrypt as scryptCb, randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import type { DB } from './db.ts';
import { nowIso } from './db.ts';
import { ulid } from './ulid.ts';
import type { Scope } from './types.ts';
import { SCOPES, isOneOf } from './types.ts';

function scrypt(password: string, salt: Buffer, keylen: number, opts: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, { ...opts, maxmem: 256 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

/** 生成可放进 NOTE_PASSWORD_HASH 的字符串：scrypt$N$r$p$盐$哈希（base64url）。 */
export async function hashPassword(password: string): Promise<string> {
  const N = 32768;
  const r = 8;
  const p = 1;
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64, { N, r, p });
  return ['scrypt', N, r, p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = parts.slice(1, 4).map(Number);
  if (![N, r, p].every((x) => Number.isInteger(x) && x > 0)) return false;
  const salt = Buffer.from(parts[4], 'base64url');
  const expected = Buffer.from(parts[5], 'base64url');
  if (!expected.length) return false;
  const key = await scrypt(password, salt, expected.length, { N, r, p });
  return timingSafeEqual(key, expected);
}

export function sha256Hex(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

export function parseScopes(raw: string): Scope[] {
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of list) if (!isOneOf(SCOPES, s)) throw new Error(`未知 scope：${s}（可选 ${SCOPES.join(',')}）`);
  return [...new Set(list)] as Scope[];
}

/** admin 视为拥有全部权限；其余 scope 需显式授予。 */
export function hasScope(scopes: Scope[], need: Scope): boolean {
  return scopes.includes(need) || scopes.includes('admin');
}

export interface TokenRecord {
  id: string;
  name: string;
  scopes: Scope[];
  kind: 'session' | 'api';
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
}

interface TokenRow extends Omit<TokenRecord, 'scopes'> {
  scopes: string;
}

function rowToRecord(r: TokenRow): TokenRecord {
  return { ...r, scopes: r.scopes.split(',').filter(Boolean) as Scope[] };
}

export function createToken(
  db: DB,
  input: { name: string; scopes: Scope[]; kind: 'session' | 'api'; ttlDays?: number },
): { id: string; token: string; scopes: Scope[]; expires_at: string | null } {
  const id = ulid();
  const token = 'note_' + randomBytes(32).toString('base64url');
  const expires = input.ttlDays ? new Date(Date.now() + input.ttlDays * 86400_000).toISOString() : null;
  db.prepare(
    'INSERT INTO tokens (id, name, token_hash, scopes, kind, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(id, input.name, sha256Hex(token), input.scopes.join(','), input.kind, nowIso(), expires);
  return { id, token, scopes: input.scopes, expires_at: expires };
}

export function verifyToken(db: DB, token: string): TokenRecord | null {
  if (!token) return null;
  const row = db.prepare('SELECT * FROM tokens WHERE token_hash = ?').get(sha256Hex(token)) as TokenRow | undefined;
  if (!row || row.revoked_at) return null;
  if (row.expires_at && Date.parse(row.expires_at) < Date.now()) return null;
  // 每分钟最多记录一次最近使用时间，减少写入
  const now = Date.now();
  if (!row.last_used_at || now - Date.parse(row.last_used_at) > 60_000) {
    db.prepare('UPDATE tokens SET last_used_at = ? WHERE id = ?').run(new Date(now).toISOString(), row.id);
  }
  return rowToRecord(row);
}

export function listTokens(db: DB): TokenRecord[] {
  return (
    db
      .prepare('SELECT id, name, scopes, kind, created_at, expires_at, last_used_at, revoked_at FROM tokens ORDER BY created_at')
      .all() as unknown as TokenRow[]
  ).map(rowToRecord);
}

export function revokeToken(db: DB, id: string): boolean {
  const r = db.prepare('UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(nowIso(), id);
  return Number(r.changes) > 0;
}

/** 按键（IP）限速：窗口内失败次数达到上限后拒绝。不使用定时器，访问时顺带清理。 */
export class RateLimiter {
  limit: number;
  windowMs: number;
  hits = new Map<string, number[]>();

  constructor(limit = 10, windowMs = 10 * 60_000) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  private recent(key: string, now: number): number[] {
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length) this.hits.set(key, list);
    else this.hits.delete(key);
    return list;
  }

  /** 返回距离可再次尝试的秒数；0 表示允许。 */
  retryAfter(key: string, now = Date.now()): number {
    const list = this.recent(key, now);
    if (list.length < this.limit) return 0;
    return Math.ceil((list[0] + this.windowMs - now) / 1000);
  }

  record(key: string, now = Date.now()): void {
    const list = this.recent(key, now);
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) {
      for (const k of this.hits.keys()) {
        this.recent(k, now);
        if (this.hits.size <= 5_000) break;
      }
    }
  }
}
