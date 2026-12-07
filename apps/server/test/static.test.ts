import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeEnv } from './helpers.ts';

test('静态文件：重定向、index 不缓存、assets 长缓存、未知接口返回 JSON 404、防目录穿越', async () => {
  const env = makeEnv();
  const dist = path.join(env.dataDir, 'dist');
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>note</title>');
  fs.writeFileSync(path.join(dist, 'assets', 'app-abc123.js'), 'console.log(1)');
  fs.writeFileSync(path.join(env.dataDir, 'secret.txt'), 'secret');
  env.config.webDist = dist;
  try {
    const get = (p: string) => env.app.fetch(new Request('http://localhost' + p));
    const r0 = await get('/note');
    assert.equal(r0.status, 301);
    assert.equal(r0.headers.get('location'), '/note/');
    const r1 = await get('/note/');
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('cache-control'), 'no-cache');
    assert.match(await r1.text(), /<title>note/);
    const r2 = await get('/note/assets/app-abc123.js');
    assert.equal(r2.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.match(r2.headers.get('content-type')!, /javascript/);
    const spa = await get('/note/inbox');
    assert.equal(spa.status, 200);
    assert.equal((await get('/note/missing.png')).status, 404);
    assert.equal((await get('/note/..%2fsecret.txt')).status, 404);
    assert.equal((await get('/note/%2e%2e/secret.txt')).status, 404);
    const api404 = await get('/note/api/v1/nope');
    assert.equal(api404.status, 404);
    assert.deepEqual(await api404.json(), { error: { code: 'not_found', message: '接口不存在' } });
    assert.equal((await get('/other')).status, 404);
  } finally {
    await env.cleanup();
  }
});
