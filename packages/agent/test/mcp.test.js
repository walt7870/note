import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startMockServer } from './mock-server.js';
import { createServer, sliceBody } from '../src/mcp.js';
import { NoteClient } from '../src/client.js';
import { tmpHome, cleanEnv, MCP_BIN } from './helpers.js';

let mock;
before(async () => (mock = await startMockServer()));
after(() => mock.close());

async function connect({ token = 'tok-read-usage-0001', env = {} } = {}) {
  const home = tmpHome();
  const fullEnv = { HOME: home, ...env };
  const server = createServer({ env: fullEnv, client: new NoteClient({ baseUrl: mock.baseUrl, token }) });
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), client.connect(ct)]);
  return { client, server, home };
}

const text = (r) => r.content.map((c) => c.text).join('\n');

test('工具列表：默认不含 create_memo；NOTE_MCP_WRITE=1 时注册；schema 非空', async () => {
  const { client } = await connect();
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, ['download_file', 'download_requirement_attachment', 'export_markdown', 'get_file', 'get_note', 'get_requirement', 'get_shared_file', 'get_shared_note', 'get_vault_item', 'list_files', 'list_inbox', 'list_recent', 'list_requirements', 'list_shared_with_me', 'list_spaces', 'list_tags', 'list_teams', 'list_tree', 'list_vault', 'record_usage', 'reveal_secret', 'search_notes']);
  const search = tools.find((t) => t.name === 'search_notes');
  assert.ok(Object.keys(search.inputSchema.properties).includes('query'));
  assert.ok(tools.find((t) => t.name === 'get_note').inputSchema.properties.offset);
  assert.equal(search.annotations.readOnlyHint, true);
  for (const t of tools) assert.match(t.description, /[一-龥]/);

  const w = await connect({ env: { NOTE_MCP_WRITE: '1' } });
  assert.ok((await w.client.listTools()).tools.some((t) => t.name === 'create_memo'));
});

test('instructions 写明私人素材与 record_usage 约定', async () => {
  const { client } = await connect();
  const ins = client.getInstructions();
  assert.match(ins, /私人素材/);
  assert.match(ins, /只提炼观点/);
  assert.match(ins, /record_usage/);
  assert.match(ins, /"blog" 或 "creation"/);
});

test('search_notes / list_* 返回精简文本', async () => {
  const { client } = await connect();
  const r = await client.callTool({ name: 'search_notes', arguments: { query: 'KV', space: '技术素材', limit: 5 } });
  assert.ok(!r.isError, text(r));
  assert.match(text(r), /KV Cache 原理 {2}\[N1\]/);
  assert.doesNotMatch(text(r), /<mark>/);
  assert.match(text(await client.callTool({ name: 'list_inbox', arguments: {} })), /收件箱里的速记/);
  assert.match(text(await client.callTool({ name: 'list_recent', arguments: { since: '2026-12-02' } })), /超长文档/);
  assert.match(text(await client.callTool({ name: 'list_spaces', arguments: {} })), /技术素材/);
  assert.match(text(await client.callTool({ name: 'list_tree', arguments: { space: 'SPACE1' } })), /目录A/);
  assert.match(text(await client.callTool({ name: 'list_tags', arguments: { prefix: 'series:' } })), /^series:demo \(1\)$/);
});

test('get_note 分页：截断提示给出下一页 offset，按码点计数不切断 emoji', async () => {
  const { client } = await connect();
  const first = text(await client.callTool({ name: 'get_note', arguments: { id: 'N2', limit: 1000 } }));
  assert.match(first, /- id：N2/);
  const m = /get_note\(id="N2", offset=(\d+)\)/.exec(first);
  assert.ok(m, first.slice(-200));
  assert.equal(Number(m[1]), 1000);
  const total = [...mock.db.notes.find((n) => n.id === 'N2').body_md].length;
  const last = text(await client.callTool({ name: 'get_note', arguments: { id: 'N2', offset: total - 20, limit: 1000 } }));
  assert.match(last, /结尾标记END/);
  assert.doesNotMatch(last, /继续读取/);
  assert.doesNotMatch(last, /�/);
  const s = sliceBody('a😀b', 1, 1);
  assert.equal(s.text, '😀');
  assert.equal(s.total, 3);
});

test('record_usage 默认用客户端名作为 by；403 时返回中文错误', async () => {
  const { client } = await connect();
  const r = await client.callTool({ name: 'record_usage', arguments: { id: 'N1', project: 'creation', ref: 'demo-series' } });
  assert.ok(!r.isError, text(r));
  assert.deepEqual(mock.requests.at(-1).body, { project: 'creation', ref: 'demo-series', by: 'test-agent' });
  const ro = await connect({ token: 'tok-read-only-0002' });
  const denied = await ro.client.callTool({ name: 'record_usage', arguments: { id: 'N1', project: 'blog', ref: 'x' } });
  assert.equal(denied.isError, true);
  assert.match(text(denied), /`usage` scope/);
});

test('create_memo（写开关打开）在服务端仍按 scope 拦截', async () => {
  const w = await connect({ env: { NOTE_MCP_WRITE: '1' } });
  const denied = await w.client.callTool({ name: 'create_memo', arguments: { text: '记一下' } });
  assert.equal(denied.isError, true);
  assert.match(text(denied), /`write` scope/);
  const w2 = await connect({ token: 'tok-write-all-0003', env: { NOTE_MCP_WRITE: '1' } });
  const r = await w2.client.callTool({ name: 'create_memo', arguments: { text: '记一下', tags: ['x'] } });
  assert.ok(!r.isError, text(r));
  assert.equal(mock.requests.at(-1).body.source.app, 'agent');
});

test('export_markdown：默认目录可写，git 仓库与白名单外被拒绝', async () => {
  const { client, home } = await connect();
  const ok = await client.callTool({ name: 'export_markdown', arguments: { id: 'N1' } });
  assert.ok(!ok.isError, text(ok));
  const file = path.join(home, '.cache', 'note', 'export', 'KV-Cache-原理-N1.md');
  assert.match(fs.readFileSync(file, 'utf8'), /^---\nid: "N1"/);

  const blog = path.join(home, 'project', 'blog');
  fs.mkdirSync(path.join(blog, '.git'), { recursive: true });
  const r1 = await client.callTool({ name: 'export_markdown', arguments: { id: 'N1', dest: path.join(blog, 'docs', 'x.md') } });
  assert.equal(r1.isError, true);
  assert.match(text(r1), /拒绝导出/);
  assert.ok(!fs.existsSync(path.join(blog, 'docs')));

  const r2 = await client.callTool({ name: 'export_markdown', arguments: { id: 'N1', dest: path.join(home, 'Desktop', 'x.md') } });
  assert.equal(r2.isError, true);
});

test('resource 模板 note://{id}', async () => {
  const { client } = await connect();
  const { resourceTemplates } = await client.listResourceTemplates();
  assert.equal(resourceTemplates[0].uriTemplate, 'note://{id}');
  const { resources } = await client.listResources();
  assert.ok(resources.some((r) => r.uri === 'note://N1'));
  const res = await client.readResource({ uri: 'note://N1' });
  assert.equal(res.contents[0].mimeType, 'text/markdown');
  assert.match(res.contents[0].text, /KV Cache 缓存注意力的键值/);
});

test('通过 stdio 启动 bin/note-mcp.js 并调用工具（stdout 只有协议帧）', async () => {
  const home = tmpHome();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [MCP_BIN],
    env: cleanEnv({ HOME: home, NOTE_BASE_URL: mock.baseUrl, NOTE_TOKEN: 'tok-read-usage-0001' }),
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (d) => (stderr += d));
  const client = new Client({ name: 'stdio-test', version: '1.0.0' });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    assert.ok(tools.length >= 9);
    const r = await client.callTool({ name: 'search_notes', arguments: { query: 'KV' } });
    assert.match(text(r), /\[N1\]/);
    assert.ok(!text(r).includes('tok-read-usage-0001'));
  } finally {
    await client.close();
  }
  assert.match(stderr, /note-mcp .* 已启动/);
});

test('知识整理支持分页、读版本、创建目录与增补引用，默认不暴露写工具', async () => {
  const requests = [];
  const link = { id: 'M1', title: '笔记', version: 2, material_version: 1, outdated: true };
  const api = {
    listSpaces: async () => [],
    listNotes: async (p) => {
      requests.push(p);
      return { items: [{ id: 'M1', title: '笔记', kind: 'memo', status: 'inbox' }], next_cursor: 'NEXT' };
    },
    getNote: async () => ({ id: 'D1', title: '文档', body_md: '测试', materials: [link] }),
    createSpace: async (p) => ({ ...p, id: 'S1' }),
    createNote: async (p) => { requests.push(p); return { ...p, id: 'F1' }; },
    saveKnowledge: async (p) => { requests.push(p); return { ...p, id: 'D1', version: 2 }; },
  };
  const server = createServer({ env: { NOTE_MCP_WRITE: '1' }, client: api });
  const client = new Client({ name: 'knowledge-test', version: '1' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), client.connect(ct)]);
  const call = (name, args) => client.callTool({ name, arguments: args });
  try {
    assert.match(text(await call('search_notes', { scope: 'pending', cursor: 'FIRST' })), /cursor=NEXT/);
    assert.equal(requests.at(-1).scope, 'pending');
    assert.equal(requests.at(-1).cursor, 'FIRST');
    assert.match(text(await call('get_note', { id: 'D1' })), /素材有更新/);
    assert.match(text(await call('create_space', { name: '技术' })), /S1/);
    assert.match(text(await call('create_knowledge_folder', { space_id: 'S1', title: '性能' })), /F1/);
    assert.equal(requests.at(-1).kind, 'folder');
    const p = { id: 'D1', title: '测试', body_md: '摘要', materials: [{ id: 'M1', version: 2 }] };
    assert.equal((await call('save_knowledge', p)).isError, true);
    assert.match(text(await call('save_knowledge', { ...p, version: 1 })), /引用 1 条/);
    assert.deepEqual(requests.at(-1), { ...p, version: 1 });
  } finally { await client.close(); }
});
