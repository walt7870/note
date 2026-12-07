import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMockServer } from './mock-server.js';
import { NoteClient, NoteApiError, parseSince, describeHttpError } from '../src/client.js';

let mock;
before(async () => (mock = await startMockServer()));
after(() => mock.close());

const client = (token = 'tok-read-usage-0001') => new NoteClient({ baseUrl: mock.baseUrl + '/', token });

test('保留 base_url 中的 /note/api/v1 前缀，带 Bearer 令牌，重复 tag 参数', async () => {
  mock.requests.length = 0;
  const data = await client().listNotes({ q: 'KV', tag: ['topic:kv-cache', 'x'], limit: 5, kind: undefined });
  assert.equal(data.items.length, 0); // 交集为空
  const r = mock.requests.at(-1);
  assert.equal(r.path, '/notes');
  assert.deepEqual(r.query.getAll('tag'), ['topic:kv-cache', 'x']);
  assert.equal(r.query.get('q'), 'KV');
  assert.equal(r.query.has('kind'), false);
  assert.equal(r.auth, 'Bearer tok-read-usage-0001');
});

test('读取笔记、知识库、文档树、标签', async () => {
  const c = client();
  assert.equal((await c.getNote('N1')).title, 'KV Cache 原理');
  assert.equal((await c.listSpaces()).length, 2);
  assert.equal((await c.getTree('SPACE1'))[0].kind, 'folder');
  assert.ok((await c.listTags()).some((t) => t.name === 'topic:kv-cache'));
  assert.equal(await c.resolveSpaceId('技术素材'), 'SPACE1');
  assert.equal(await c.resolveSpaceId('SPACE2'), 'SPACE2');
  assert.equal(await c.resolveSpaceId('none'), 'none');
  await assert.rejects(c.resolveSpaceId('不存在'), /没有找到知识库/);
});

test('record_usage 默认 by，并发送 project/ref', async () => {
  await client().recordUsage('N1', { project: 'blog', ref: 'docs/ai/kv.md' });
  const r = mock.requests.at(-1);
  assert.equal(r.path, '/notes/N1/usage');
  assert.deepEqual(r.body, { project: 'blog', ref: 'docs/ai/kv.md', by: 'note-agent' });
});

test('401 / 403 / 404 / 非 JSON / 连接失败 给出中文提示且不含令牌', async () => {
  const bad = client('tok-bad-secret-9999');
  await assert.rejects(bad.listSpaces(), (e) => e instanceof NoteApiError && e.status === 401 && /note login/.test(e.message) && !e.message.includes('tok-bad-secret'));
  await assert.rejects(client('tok-read-only-0002').recordUsage('N1', { project: 'blog', ref: 'x' }), (e) => e.status === 403 && /`usage` scope/.test(e.message));
  await assert.rejects(client().createNote({ kind: 'memo', body_md: 'x' }), (e) => e.status === 403 && /`write` scope/.test(e.message) && /设置 → API 令牌/.test(e.message));
  await assert.rejects(client().getNote('NOPE'), (e) => e.status === 404);
  await assert.rejects(client().request('GET', '/boom'), (e) => e.status === 502 && /服务暂不可用/.test(e.message));
  const dead = new NoteClient({ baseUrl: 'http://127.0.0.1:9/note/api/v1', token: 'tok-secret-zzz', timeoutMs: 2000 });
  await assert.rejects(dead.listSpaces(), (e) => e.code === 'network' && /无法连接/.test(e.message) && !e.message.includes('tok-secret'));
  await assert.rejects(new NoteClient({ baseUrl: mock.baseUrl, token: null }).listSpaces(), /note login/);
});

test('409 与 501 的提示', () => {
  assert.match(describeHttpError(409, { error: { code: 'conflict', message: 'v' } }, { method: 'PATCH', path: '/notes/N1', baseUrl: '' }), /版本号不符/);
  assert.match(describeHttpError(409, null, { method: 'DELETE', path: '/spaces/S', baseUrl: '' }), /知识库不为空/);
  assert.match(describeHttpError(501, null, { method: 'POST', path: '/notes/N1/classify', baseUrl: '' }), /未实现或未启用/);
});

test('409 / 501 经由真实请求', async () => {
  const c = client('tok-write-all-0003');
  await assert.rejects(c.request('PATCH', '/notes/N1', { body: { version: 0 } }), (e) => e.status === 409 && /冲突/.test(e.message));
  await assert.rejects(c.request('POST', '/notes/N1/classify', { body: {} }), (e) => e.status === 501);
});

test('parseSince', () => {
  const now = new Date('2026-12-06T00:00:00Z');
  assert.equal(parseSince('7d', now), '2026-11-29T00:00:00.000Z');
  assert.equal(parseSince('24h', now), '2026-12-05T00:00:00.000Z');
  assert.equal(parseSince('2026-11-01', now), '2026-11-01T00:00:00.000Z');
  assert.equal(parseSince(undefined), undefined);
  assert.throws(() => parseSince('昨天'), /无法识别/);
});

test('me：令牌即用户', async () => {
  assert.equal((await client().me()).email, 'me@example.com');
  assert.equal((await client('tok-write-all-0003').me()).email, 'other@example.com');
});
