import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { startMockServer } from './mock-server.js';
import { createServer, sensitiveUploadPath } from '../src/mcp.js';
import { NoteClient, looksLikeId } from '../src/client.js';
import { run, tmpHome, cleanEnv, NOTE_BIN } from './helpers.js';

let mock;
before(async () => (mock = await startMockServer()));
after(() => mock.close());

async function connect({ token = 'tok-read-usage-0001', env = {} } = {}) {
  const home = tmpHome();
  const server = createServer({ env: { HOME: home, ...env }, client: new NoteClient({ baseUrl: mock.baseUrl, token }) });
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), client.connect(ct)]);
  return { client, home };
}
const text = (r) => r.content.map((c) => c.text).join('\n');
const call = (c, name, args) => c.callTool({ name, arguments: args });

test('文件只读工具默认注册，写工具只在 NOTE_MCP_WRITE=1 时注册', async () => {
  const { client } = await connect();
  const names = (await client.listTools()).tools.map((t) => t.name);
  for (const n of ['list_files', 'get_file', 'download_file']) assert.ok(names.includes(n), n);
  for (const n of ['upload_file', 'import_file_url', 'create_folder']) assert.ok(!names.includes(n), n);
  const w = await connect({ token: 'tok-write-all-0003', env: { NOTE_MCP_WRITE: '1' } });
  const wn = (await w.client.listTools()).tools.map((t) => t.name);
  for (const n of ['upload_file', 'import_file_url', 'create_folder']) assert.ok(wn.includes(n), n);
});

test('list_files：根目录、按路径、搜索', async () => {
  const { client } = await connect();
  const root = text(await call(client, 'list_files', {}));
  assert.match(root, /📁 资料\/ {2}\[01JX0000000000000000000D01\]/);
  assert.match(root, /报告\.pdf/);
  const sub = text(await call(client, 'list_files', { folder: '资料' }));
  assert.match(sub, /^\/资料 /);
  assert.match(sub, /说明\.txt/);
  assert.equal(mock.requests.findLast((r) => r.path === '/files').query.get('path'), '资料');
  const missing = await call(client, 'list_files', { folder: '不存在' });
  assert.equal(missing.isError, true);
  assert.match(text(await call(client, 'list_files', { query: '报告' })), /报告\.pdf/);
});

test('get_file：文本带内容，二进制只给链接', async () => {
  const { client } = await connect();
  const t = text(await call(client, 'get_file', { id: '01JX0000000000000000000F01' }));
  assert.match(t, /位置：\/资料/);
  assert.match(t, /下载链接（7 天内有效，不要公开）：http:\/\/127\.0\.0\.1:\d+\/note\/api\/v1\/files\//);
  assert.match(t, /这是说明文件的内容/);
  const b = text(await call(client, 'get_file', { id: '01JX0000000000000000000F02' }));
  assert.match(b, /不是文本文件/);
  assert.doesNotMatch(b, /--- 内容 ---/);
});

test('download_file：默认保存到 ~/.cache/note/export/files/，拒绝 git 仓库与白名单外', async () => {
  const { client, home } = await connect();
  const r = text(await call(client, 'download_file', { id: '01JX0000000000000000000F02' }));
  const saved = path.join(home, '.cache/note/export/files/报告.pdf');
  assert.match(r, /已保存/);
  assert.equal(fs.readFileSync(saved, 'utf8'), '%PDF-1.7\n');
  const outside = await call(client, 'download_file', { id: '01JX0000000000000000000F02', dest: path.join(home, 'Desktop/x.pdf') });
  assert.equal(outside.isError, true);
  assert.match(text(outside), /只能写到/);
  const repo = path.join(home, 'repo');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  const w = await connect({ env: { NOTE_EXPORT_DIRS: home } });
  const inGit = await call(w.client, 'download_file', { id: '01JX0000000000000000000F02', dest: path.join(repo, 'r.pdf') });
  assert.equal(inGit.isError, true);
  assert.match(text(inGit), /git 仓库/);
});

test('upload_file / import_file_url / create_folder', async () => {
  const { client, home } = await connect({ token: 'tok-write-all-0003', env: { NOTE_MCP_WRITE: '1' } });
  const local = path.join(home, '会议纪要.txt');
  fs.writeFileSync(local, '上传的内容');
  const up = text(await call(client, 'upload_file', { path: local, folder: '新目录/子目录' }));
  assert.match(up, /已上传：会议纪要\.txt/);
  const req = mock.requests.findLast((r) => r.path === '/files/upload');
  assert.equal(req.query.get('folder'), '新目录/子目录');
  assert.equal(req.query.get('name'), '会议纪要.txt');
  const sub = text(await call(client, 'list_files', { folder: '新目录/子目录' }));
  assert.match(sub, /会议纪要\.txt/);

  fs.mkdirSync(path.join(home, '.ssh'));
  fs.writeFileSync(path.join(home, '.ssh/id_ed25519'), 'secret');
  const deny = await call(client, 'upload_file', { path: path.join(home, '.ssh/id_ed25519') });
  assert.equal(deny.isError, true);
  assert.match(text(deny), /敏感文件/);
  assert.equal(sensitiveUploadPath('/work/app/.env.production', { HOME: home }), true);
  assert.equal((await call(client, 'upload_file', { path: 'relative.txt' })).isError, true);

  const im = text(await call(client, 'import_file_url', { url: 'https://example.com/d/数据.csv', wait_seconds: 5 }));
  assert.match(im, /已转存：数据\.csv/);
  const bad = await call(client, 'import_file_url', { url: 'https://example.com/fail.zip', wait_seconds: 5 });
  assert.equal(bad.isError, true);
  assert.match(text(bad), /转存失败：对方返回 HTTP 404/);

  assert.match(text(await call(client, 'create_folder', { name: '合同', parent: '新目录' })), /已新建：📁 合同\//);
});

test('写工具在只读令牌下给出 scope 提示', async () => {
  const { client, home } = await connect({ env: { NOTE_MCP_WRITE: '1' } });
  const local = path.join(home, 'a.txt');
  fs.writeFileSync(local, 'x');
  const r = await call(client, 'upload_file', { path: local });
  assert.equal(r.isError, true);
  assert.match(text(r), /write/);
});

test('looksLikeId 只认 26 位 ULID', () => {
  assert.equal(looksLikeId('01JX0000000000000000000D01'), true);
  assert.equal(looksLikeId('资料/合同'), false);
  assert.equal(looksLikeId('ILOU0000000000000000000000'), false);
});

test('CLI：note files ls / put / cat / get / mv / rm', async () => {
  const home = tmpHome();
  const env = cleanEnv({ HOME: home, NOTE_BASE_URL: mock.baseUrl, NOTE_TOKEN: 'tok-write-all-0003' });
  const note = (args) => run(NOTE_BIN, args, { env, cwd: home });
  const ls = await note(['files', 'ls']);
  assert.equal(ls.code, 0, ls.stderr);
  assert.match(ls.stdout, /📁 资料\//);
  fs.writeFileSync(path.join(home, 'cli.txt'), 'CLI 上传');
  const put = await note(['files', 'put', 'cli.txt', '--to', '资料', '--json']);
  assert.equal(put.code, 0, put.stderr);
  const [f] = JSON.parse(put.stdout);
  assert.equal(f.name, 'cli.txt');
  assert.equal((await note(['files', 'cat', f.id])).stdout, 'CLI 上传');
  const out = path.join(home, 'dl');
  fs.mkdirSync(out);
  const get = await note(['files', 'get', f.id, '--out', 'dl']);
  assert.equal(get.code, 0, get.stderr);
  assert.equal(fs.readFileSync(path.join(out, 'cli.txt'), 'utf8'), 'CLI 上传');
  const mv = await note(['files', 'mv', f.id, '--root', '--name', '改名.txt']);
  assert.match(mv.stdout, /已更新：改名\.txt/);
  assert.equal((await note(['files', 'rm', f.id])).code, 0);
  const bad = await note(['files', 'nope']);
  assert.equal(bad.code, 2);
});
