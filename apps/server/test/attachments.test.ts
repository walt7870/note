import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { detectImageMime, attachmentPath } from '../src/attachments.ts';
import { makeEnv } from './helpers.ts';

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a3d1b3b30000000049454e44ae426082',
  'hex',
);

function upload(env: ReturnType<typeof makeEnv>, data: Uint8Array, name: string, type: string, extra: Record<string, string> = {}, token?: string) {
  const fd = new FormData();
  fd.append('file', new Blob([new Uint8Array(data)], { type }), name);
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  return env.req('POST', '/attachments', { body: fd, token });
}

test('魔数识别图片类型', () => {
  assert.equal(detectImageMime(PNG), 'image/png');
  assert.equal(detectImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), 'image/jpeg');
  assert.equal(detectImageMime(Buffer.from('GIF89a......')), 'image/gif');
  assert.equal(detectImageMime(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(detectImageMime(Buffer.from('\0\0\0\x18ftypheic\0\0\0\0')), 'image/heic');
  assert.equal(detectImageMime(Buffer.from('\0\0\0\x18ftypavif\0\0\0\0')), 'image/avif');
  assert.equal(detectImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  assert.equal(detectImageMime(Buffer.from('%PDF-1.7')), null);
  assert.equal(detectImageMime(Buffer.from('\0\0\0\x18ftypmp42\0\0\0\0')), null);
});

test('上传：只收图片、按内容判断类型、去重、签名访问、大小上限', async () => {
  const env = makeEnv();
  try {
    const note = (await env.req('POST', '/notes', { json: { kind: 'memo', body_md: '带图' } })).data;
    // 客户端声称是 jpeg，实际是 png：以魔数为准
    const a = await upload(env, PNG, 'shot.jpg', 'image/jpeg', { note_id: note.id });
    assert.equal(a.status, 201);
    assert.equal(a.data.mime, 'image/png');
    assert.equal(a.data.size, PNG.length);
    assert.equal(a.data.name, 'shot.jpg');
    assert.match(a.data.url, /^\/note\/api\/v1\/attachments\/\w+\?exp=\d+&sig=[\w-]+$/);

    // 同一笔记同一内容：返回已有记录
    const again = await upload(env, PNG, 'other.png', 'image/png', { note_id: note.id });
    assert.equal(again.data.id, a.data.id);
    // 不同笔记：新记录，文件只存一份
    const loose = await upload(env, PNG, 'x.png', 'image/png');
    assert.notEqual(loose.data.id, a.data.id);
    const rows = env.db.prepare('SELECT DISTINCT sha256 FROM attachments').all() as { sha256: string }[];
    assert.equal(rows.length, 1);
    assert.ok(fs.existsSync(attachmentPath(env.dataDir, rows[0].sha256)));

    // 伪装成图片的文本被拒绝
    const fake = await upload(env, Buffer.from('<script>alert(1)</script>'), 'evil.png', 'image/png');
    assert.equal(fake.status, 400);
    assert.equal(fake.data.error.code, 'unsupported_type');
    assert.equal((await upload(env, PNG, 'x.png', 'image/png', { note_id: 'NOPE' })).status, 404);
    assert.equal((await upload(env, PNG, 'x.png', 'image/png', {}, env.token(['read']))).status, 403);

    // 超过 10 MB
    const big = Buffer.alloc(10 * 1024 * 1024 + 1);
    PNG.copy(big);
    assert.equal((await upload(env, big, 'big.png', 'image/png')).status, 413);

    // 笔记里带附件
    const got = (await env.req('GET', `/notes/${note.id}`)).data;
    assert.equal(got.attachments.length, 1);

    // 签名访问无需令牌；签名错误或缺失时需要令牌
    const signed = await env.app.fetch(new Request('http://localhost' + a.data.url));
    assert.equal(signed.status, 200);
    assert.equal(signed.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await signed.arrayBuffer()), PNG);
    const tampered = a.data.url.replace(/sig=[\w-]+/, 'sig=AAAA');
    assert.equal((await env.app.fetch(new Request('http://localhost' + tampered))).status, 401);
    assert.equal((await env.req('GET', `/attachments/${a.data.id}`)).status, 200);
    assert.equal((await env.req('GET', `/attachments/${a.data.id}`, { token: null })).status, 401);

    // 彻底删除笔记：仍被引用的文件保留
    await env.req('DELETE', `/notes/${note.id}?purge=1`);
    assert.ok(fs.existsSync(attachmentPath(env.dataDir, rows[0].sha256)));
  } finally {
    await env.cleanup();
  }
});
