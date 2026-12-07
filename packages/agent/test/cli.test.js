import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startMockServer } from './mock-server.js';
import { run, runExe, tmpHome, cleanEnv, NOTE_BIN } from './helpers.js';

const TOKEN = 'tok-read-usage-0001';
let mock;
let home;
let env;
before(async () => {
  mock = await startMockServer();
  home = tmpHome();
  env = cleanEnv({ HOME: home, NOTE_BASE_URL: mock.baseUrl, NOTE_TOKEN: TOKEN });
});
after(() => mock.close());

const note = (args, opts = {}) => run(NOTE_BIN, args, { env, ...opts });

test('search：人类可读与 --json', async () => {
  const r = await note(['search', 'KV', '--space', '技术素材', '--limit', '5']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /KV Cache 原理 {2}\[N1\]/);
  assert.match(r.stdout, /知识库:技术素材/);
  assert.match(r.stdout, /「KV」/);
  assert.equal(mock.requests.findLast((x) => x.path === '/notes').query.get('space_id'), 'SPACE1');
  const j = await note(['search', 'KV', '--json', '--tag', 'topic:kv-cache']);
  const data = JSON.parse(j.stdout);
  assert.equal(data.items[0].id, 'N1');
  assert.equal(data.next_cursor, null);
});

test('get：默认 / --json / --md', async () => {
  const r = await note(['get', 'N1']);
  assert.match(r.stdout, /# KV Cache 原理/);
  assert.match(r.stdout, /来源：xhs https:\/\/xhslink.com\/a/);
  assert.equal(JSON.parse((await note(['get', 'N1', '--json'])).stdout).id, 'N1');
  const md = (await note(['get', 'N1', '--md'])).stdout;
  assert.match(md, /^---\nid: "N1"\ntitle: "KV Cache 原理"/);
  assert.match(md, /tags: \["topic:kv-cache"\]/);
  assert.match(md, /space: "技术素材"/);
});

test('inbox / recent / spaces / tree / tags', async () => {
  assert.match((await note(['inbox'])).stdout, /收件箱里的速记/);
  assert.equal(mock.requests.at(-1).query.get('status'), 'inbox');
  const rec = await note(['recent', '--since', '2026-12-02']);
  assert.match(rec.stdout, /收件箱里的速记/);
  assert.doesNotMatch(rec.stdout, /KV Cache/);
  assert.match((await note(['spaces'])).stdout, /技术素材 {2}\[SPACE1\] {2}2 篇/);
  const tree = await note(['tree', '技术素材']);
  assert.match(tree.stdout, /▸ 目录A {2}\[F1\]\n {2}- KV Cache 原理 {2}\[N1\]/);
  assert.match((await note(['tags'])).stdout, /topic:kv-cache\t1/);
  assert.ok(Array.isArray(JSON.parse((await note(['tags', '--json'])).stdout)));
});

test('usage 登记', async () => {
  const r = await note(['usage', 'N1', '--project', 'blog', '--ref', 'docs/ai/kv.md']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(mock.requests.at(-1).body, { project: 'blog', ref: 'docs/ai/kv.md', by: 'note-cli' });
  const bad = await note(['usage', 'N1', '--project', 'blog']);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /--project 和 --ref/);
});

test('add：无 write scope 时给出 403 提示；有 write 时建 memo 进收件箱', async () => {
  const denied = await note(['add', '临时想法']);
  assert.equal(denied.code, 1);
  assert.match(denied.stderr, /权限不足.*`write` scope/);
  const r = await run(NOTE_BIN, ['add', '临时想法', '--tag', 'a', '--tag', 'b', '--title', '标题X', '--json'], { env: { ...env, NOTE_TOKEN: 'tok-write-all-0003' } });
  assert.equal(r.code, 0, r.stderr);
  const body = mock.requests.at(-1).body;
  assert.equal(body.kind, 'memo');
  assert.equal(body.status, 'inbox');
  assert.deepEqual(body.tags, ['a', 'b']);
  assert.equal(body.title, '标题X');
  assert.ok(body.client_id);
  assert.equal(JSON.parse(r.stdout).kind, 'memo');
});

test('401 提示运行 note login；未知命令与缺参数返回 2', async () => {
  const r = await run(NOTE_BIN, ['spaces'], { env: { ...env, NOTE_TOKEN: 'tok-wrong-abcdef' } });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /note login/);
  assert.ok(!r.stderr.includes('tok-wrong-abcdef'));
  assert.equal((await note(['nope'])).code, 2);
  assert.equal((await note(['get'])).code, 2);
  assert.equal((await note(['search', 'x', '--bogus'])).code, 2);
});

test('login：从管道读令牌，写入 600/700 配置；status 只显示前 4 位', async () => {
  const h = tmpHome();
  const e = cleanEnv({ HOME: h });
  const r = await run(NOTE_BIN, ['login', '--base-url', mock.baseUrl], { env: e, input: `${TOKEN}\n` });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN));
  const cfgPath = path.join(h, '.config', 'note', 'config.json');
  assert.equal(fs.statSync(cfgPath).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(cfgPath)).mode & 0o777, 0o700);
  assert.deepEqual(JSON.parse(fs.readFileSync(cfgPath, 'utf8')), { base_url: mock.baseUrl, token: TOKEN });

  const s = await run(NOTE_BIN, ['status'], { env: e });
  assert.equal(s.code, 0, s.stderr);
  assert.match(s.stdout, /令牌：tok-\*{8}（来自配置文件）/);
  assert.match(s.stdout, /服务端：正常/);
  assert.match(s.stdout, /认证：令牌有效/);
  assert.match(s.stdout, /当前用户：me@example\.com/);
  assert.match(r.stdout, /用户 me@example\.com/);
  const sj = await run(NOTE_BIN, ['status', '--json'], { env: e });
  assert.equal(JSON.parse(sj.stdout).token, 'tok-********');
  assert.equal(JSON.parse(sj.stdout).user, 'me@example.com');
  for (const out of [s, sj]) assert.ok(!(out.stdout + out.stderr).includes(TOKEN));

  // 环境变量优先
  const s2 = await run(NOTE_BIN, ['status', '--json'], { env: { ...e, NOTE_TOKEN: 'tok-write-all-0003' } });
  assert.equal(JSON.parse(s2.stdout).token_source, 'env');
  assert.equal(JSON.parse(s2.stdout).user, 'other@example.com', '令牌即用户');

  // 权限被放宽时 status 给出警告；login 重写时恢复 600
  fs.chmodSync(cfgPath, 0o644);
  assert.match((await run(NOTE_BIN, ['status'], { env: e })).stdout, /警告：配置文件权限为 644/);
  await run(NOTE_BIN, ['login', '--base-url', mock.baseUrl], { env: e, input: `${TOKEN}\n` });
  assert.equal(fs.statSync(cfgPath).mode & 0o777, 0o600);
});

test('login：令牌被拒绝时不保存；拒绝把令牌放在命令行参数里', async () => {
  const h = tmpHome();
  const e = cleanEnv({ HOME: h });
  const r = await run(NOTE_BIN, ['login', '--base-url', mock.baseUrl], { env: e, input: 'tok-invalid-xyz\n' });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /未保存/);
  assert.ok(!fs.existsSync(path.join(h, '.config', 'note', 'config.json')));
  const r2 = await run(NOTE_BIN, ['login', 'tok-in-argv'], { env: e });
  assert.equal(r2.code, 2);
});

test('各命令输出都不含完整令牌', async () => {
  const cmds = [['status'], ['status', '--json'], ['search', 'KV', '--json'], ['get', 'N1', '--json'], ['spaces', '--json'], ['add', 'x'], ['get', 'NOPE']];
  for (const c of cmds) {
    const r = await note(c);
    assert.ok(!(r.stdout + r.stderr).includes(TOKEN), `命令 ${c.join(' ')} 泄露了令牌`);
  }
});

test('export：写 Markdown + front matter；拒绝 git 仓库内路径', async () => {
  const out = path.join(home, 'exports');
  const r = await note(['export', 'N1', '--out', out + '/']);
  assert.equal(r.code, 0, r.stderr);
  const file = fs.readdirSync(out)[0];
  assert.match(file, /KV-Cache-原理-N1\.md$/);
  const md = fs.readFileSync(path.join(out, file), 'utf8');
  assert.match(md, /^---\n/);
  assert.match(md, /note_private: true/);
  assert.match(md, /KV Cache 缓存注意力的键值/);

  const repo = path.join(home, 'repo');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  const bad = await note(['export', 'N1', '--out', path.join(repo, 'docs', 'a.md')]);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /git 仓库/);
  assert.ok(!fs.existsSync(path.join(repo, 'docs')));
});

test('通过软链执行 bin（模拟 npm link / npm i -g）', async () => {
  const dir = tmpHome();
  const link = path.join(dir, 'note');
  fs.symlinkSync(NOTE_BIN, link);
  const r = await runExe(link, ['spaces'], { env });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /技术素材/);
});
