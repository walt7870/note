import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, RateLimiter, revokeToken, createToken, parseScopes } from '../src/auth.ts';
import { makeEnv } from './helpers.ts';

test('scope 校验：无令牌 401、权限不足 403、admin 拥有全部权限', async () => {
  const env = makeEnv();
  try {
    const read = env.token(['read']);
    const usage = env.token(['read', 'usage']);
    const admin = env.token(['admin']);
    assert.equal((await env.req('GET', '/health', { token: null })).status, 200);
    assert.equal((await env.req('GET', '/notes', { token: null })).status, 401);
    assert.equal((await env.req('GET', '/notes', { token: 'note_wrong' })).status, 401);
    assert.equal((await env.req('GET', '/notes', { token: read })).status, 200);
    const w = await env.req('POST', '/notes', { token: read, json: { kind: 'memo', body_md: 'x' } });
    assert.equal(w.status, 403);
    assert.equal(w.data.error.code, 'forbidden');
    const n = (await env.req('POST', '/notes', { json: { kind: 'memo', body_md: 'x' } })).data;
    assert.equal((await env.req('POST', `/notes/${n.id}/usage`, { token: read, json: { project: 'p' } })).status, 403);
    assert.equal((await env.req('POST', `/notes/${n.id}/usage`, { token: usage, json: { project: 'p' } })).status, 201);
    assert.equal((await env.req('PATCH', `/notes/${n.id}`, { token: usage, json: { version: 1, title: 'x' } })).status, 403);
    assert.equal((await env.req('POST', '/share', { token: usage, json: { text: 'x' } })).status, 403);
    assert.equal((await env.req('GET', '/classifier/providers')).status, 403, '会话级令牌不能访问管理接口');
    assert.equal((await env.req('GET', '/classifier/providers', { token: admin })).status, 200);
    assert.equal((await env.req('GET', '/notes', { token: admin })).status, 200);

    // 吊销后失效
    const t = createToken(env.db, { name: 'tmp', scopes: ['read'], kind: 'api' });
    assert.equal((await env.req('GET', '/notes', { token: t.token })).status, 200);
    assert.ok(revokeToken(env.db, t.id));
    assert.equal((await env.req('GET', '/notes', { token: t.token })).status, 401);

    // 数据库里只存哈希
    const row = env.db.prepare('SELECT token_hash FROM tokens WHERE id = ?').get(t.id) as { token_hash: string };
    assert.notEqual(row.token_hash, t.token);
    assert.match(row.token_hash, /^[0-9a-f]{64}$/);
    assert.throws(() => parseScopes('read,root'));
  } finally {
    await env.cleanup();
  }
});

test('密码 scrypt 哈希与校验', async () => {
  const h = await hashPassword('正确的密码');
  assert.match(h, /^scrypt\$\d+\$\d+\$\d+\$[\w-]+\$[\w-]+$/);
  assert.equal(await verifyPassword('正确的密码', h), true);
  assert.equal(await verifyPassword('错误', h), false);
  assert.equal(await verifyPassword('x', 'garbage'), false);
});

test('登录：成功返回会话令牌，失败 401，按 IP 限速 429', async () => {
  const hash = await hashPassword('pw');
  const env = makeEnv({ passwordHash: hash }, { loginLimiter: new RateLimiter(3, 60_000) });
  try {
    const ok = await env.req('POST', '/auth/login', { token: null, json: { password: 'pw' } });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.data.scopes, ['read', 'usage', 'write']);
    assert.equal((await env.req('GET', '/notes', { token: ok.data.token })).status, 200);

    const ipA = { 'x-real-ip': '203.0.113.9' };
    for (let i = 0; i < 3; i++) {
      assert.equal((await env.req('POST', '/auth/login', { token: null, headers: ipA, json: { password: 'bad' } })).status, 401);
    }
    const limited = await env.req('POST', '/auth/login', { token: null, headers: ipA, json: { password: 'pw' } });
    assert.equal(limited.status, 429);
    const limitedCors = await env.req('POST', '/auth/login', { token: null, headers: { ...ipA, origin: 'http://localhost' }, json: { password: 'pw' } });
    assert.equal(limitedCors.headers.get('access-control-allow-origin'), 'http://localhost');
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
    // 其他 IP 不受影响
    const ipB = { 'x-real-ip': '198.51.100.7' };
    assert.equal((await env.req('POST', '/auth/login', { token: null, headers: ipB, json: { password: 'pw' } })).status, 200);
  } finally {
    await env.cleanup();
  }
  const noPw = makeEnv();
  try {
    assert.equal((await noPw.req('POST', '/auth/login', { token: null, json: { password: 'x' } })).status, 501);
  } finally {
    await noPw.cleanup();
  }
});

test('限速器窗口过后恢复', () => {
  const l = new RateLimiter(2, 1000);
  l.record('a', 0);
  l.record('a', 10);
  assert.ok(l.retryAfter('a', 20) > 0);
  assert.equal(l.retryAfter('a', 1500), 0);
});

test('CORS：允许列表内的来源', async () => {
  const env = makeEnv();
  try {
    const pre = await env.req('OPTIONS', '/notes', { token: null, headers: { origin: 'capacitor://localhost', 'access-control-request-method': 'POST' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), 'capacitor://localhost');
    const r = await env.req('GET', '/health', { headers: { origin: 'http://localhost:5173' } });
    assert.equal(r.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    // 错误响应也要带 CORS 头，客户端才能读到 401 / 409 的响应体
    const o = { origin: 'capacitor://localhost' };
    assert.equal((await env.req('GET', '/notes', { token: null, headers: o })).headers.get('access-control-allow-origin'), o.origin);
    const n = (await env.req('POST', '/notes', { json: { kind: 'memo', body_md: 'x' } })).data;
    const c409 = await env.req('PATCH', `/notes/${n.id}`, { headers: o, json: { version: 99, title: 'y' } });
    assert.equal(c409.status, 409);
    assert.equal(c409.headers.get('access-control-allow-origin'), o.origin);
    const evil = await env.req('GET', '/health', { headers: { origin: 'https://evil.example' } });
    assert.equal(evil.headers.get('access-control-allow-origin'), null);
  } finally {
    await env.cleanup();
  }
});
