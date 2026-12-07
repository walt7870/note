// 附件：只收图片（按文件头魔数判断），单个最大 10 MB，按 SHA-256 去重存放在 数据目录/attachments/。
// 访问地址带短期签名（HMAC-SHA256），便于 <img> 直接引用。
import fs from 'node:fs';
import path from 'node:path';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { DB } from './db.ts';
import { nowIso } from './db.ts';
import { ulid } from './ulid.ts';
import { truncate } from './text.ts';

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
/** 签名有效期（秒）。Note 每次读取都会重新签发。 */
export const SIGNATURE_TTL_SECONDS = 7 * 24 * 3600;

/** 按魔数识别图片类型；不是支持的图片返回 null。不接受 SVG（可内嵌脚本）。 */
export function detectImageMime(buf: Uint8Array): string | null {
  const b = buf;
  const ascii = (start: number, len: number) => Buffer.from(b.subarray(start, start + len)).toString('latin1');
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 3) === 'PNG' && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a)
    return 'image/png';
  if (b.length >= 6 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) return 'image/gif';
  if (b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'image/webp';
  if (b.length >= 12 && ascii(4, 4) === 'ftyp') {
    const brand = ascii(8, 4);
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].includes(brand)) return 'image/heic';
  }
  if (b.length >= 2 && ascii(0, 2) === 'BM') return 'image/bmp';
  return null;
}

export function attachmentDir(dataDir: string): string {
  return path.join(dataDir, 'attachments');
}

export function attachmentPath(dataDir: string, sha256: string): string {
  return path.join(attachmentDir(dataDir), sha256.slice(0, 2), sha256);
}

export interface AttachmentRow {
  id: string;
  note_id: string | null;
  sha256: string;
  mime: string;
  name: string;
  size: number;
  created_at: string;
}

export function sanitizeName(name: string | undefined, mime: string): string {
  const base = (name ?? '').replace(/[\\/\u0000-\u001f"<>|:*?]/g, '_').trim();
  const fallback = 'image.' + mime.split('/')[1];
  return truncate(base || fallback, 200);
}

/**
 * 保存附件。调用前应已校验大小与魔数。
 * 同一内容挂在同一笔记（或都未挂）时直接返回已有记录；文件按哈希只存一份。
 */
export function saveAttachment(
  db: DB,
  dataDir: string,
  input: { data: Uint8Array; mime: string; name: string; note_id: string | null },
): AttachmentRow {
  const sha = createHash('sha256').update(input.data).digest('hex');
  const existing = db
    .prepare('SELECT * FROM attachments WHERE sha256 = ? AND note_id IS ? LIMIT 1')
    .get(sha, input.note_id) as AttachmentRow | undefined;
  const file = attachmentPath(dataDir, sha);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, input.data);
    fs.renameSync(tmp, file);
  }
  if (existing) return existing;
  const row: AttachmentRow = {
    id: ulid(),
    note_id: input.note_id,
    sha256: sha,
    mime: input.mime,
    name: input.name,
    size: input.data.byteLength,
    created_at: nowIso(),
  };
  db.prepare('INSERT INTO attachments (id, note_id, sha256, mime, name, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    row.id,
    row.note_id,
    row.sha256,
    row.mime,
    row.name,
    row.size,
    row.created_at,
  );
  return row;
}

export function getAttachment(db: DB, id: string): AttachmentRow | undefined {
  return db.prepare('SELECT * FROM attachments WHERE id = ?').get(id) as AttachmentRow | undefined;
}

/** 删除不再被任何记录引用的文件。 */
export function removeFiles(dataDir: string, shas: string[]): void {
  for (const sha of shas) fs.rmSync(attachmentPath(dataDir, sha), { force: true });
}

function hmac(secret: string, id: string, exp: number): string {
  return createHmac('sha256', secret).update(`${id}.${exp}`).digest('base64url');
}

export function signAttachment(secret: string, id: string, now = Date.now()): { exp: number; sig: string } {
  // 有效期按小时取整，同一小时内签出的地址相同，便于浏览器缓存
  const exp = Math.ceil((now / 1000 + SIGNATURE_TTL_SECONDS) / 3600) * 3600;
  return { exp, sig: hmac(secret, id, exp) };
}

export function verifyAttachmentSig(secret: string, id: string, exp: string | undefined, sig: string | undefined, now = Date.now()): boolean {
  if (!exp || !sig) return false;
  const e = Number(exp);
  if (!Number.isInteger(e) || e * 1000 < now) return false;
  const expected = Buffer.from(hmac(secret, id, e));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
