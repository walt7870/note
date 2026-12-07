import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseXhsMarkdown, importXhs, SPACE_NAME } from '../src/import-xhs.ts';
import { makeEnv } from './helpers.ts';

const SAMPLE = `# 小红书收藏分类清单

说明文字，- 不是列表 <!--999-->

## 大模型

- 手推 KV Cache｜大模型的省钱神器 <!--16-->
- 最生动直观的大模型KV Cache介绍 <!--81-->

## 旅游

- 云南七日游 <!--200-->
`;

test('解析清单格式', () => {
  const albums = parseXhsMarkdown(SAMPLE);
  assert.deepEqual(
    albums.map((a) => [a.name, a.items.map((i) => i.id)]),
    [
      ['大模型', ['16', '81']],
      ['旅游', ['200']],
    ],
  );
  assert.equal(albums[0].items[0].title, '手推 KV Cache｜大模型的省钱神器');
});

test('导入幂等：重复执行不重复创建；结果可检索、在树中', async () => {
  const env = makeEnv();
  try {
    const r1 = importXhs(env.store, SAMPLE);
    assert.equal(r1.space_created, true);
    assert.equal(r1.folders_created, 2);
    assert.equal(r1.notes_created, 3);
    const r2 = importXhs(env.store, SAMPLE + '\n- 新增一条 <!--201-->\n');
    assert.equal(r2.space_created, false);
    assert.equal(r2.space_id, r1.space_id);
    assert.equal(r2.folders_created, 0);
    assert.equal(r2.notes_created, 1);
    assert.equal(r2.notes_skipped, 3);

    const spaces = (await env.req('GET', '/spaces')).data;
    assert.equal(spaces.filter((s: any) => s.name === SPACE_NAME).length, 1);
    const tree = (await env.req('GET', `/spaces/${r1.space_id}/tree`)).data;
    assert.deepEqual(tree.map((n: any) => [n.title, n.kind, n.children.length]), [
      ['大模型', 'folder', 2],
      ['旅游', 'folder', 2],
    ]);
    const hits = (await env.req('GET', '/notes?q=' + encodeURIComponent('KV Cache'))).data.items;
    assert.equal(hits.length, 2);
    const n = (await env.req('GET', `/notes/${hits[0].id}`)).data;
    assert.equal(n.kind, 'clip');
    assert.equal(n.status, 'filed');
    assert.equal(n.source.app, 'xhs');
    assert.deepEqual(n.tags, ['xhs:大模型']);
    assert.match(n.body_md, /来自小红书收藏清单，原链接待补/);
  } finally {
    await env.cleanup();
  }
});

const REAL = '/Users/waltniu/project/tools/xiaohongshu-favorites.md';
test('真实清单：14 个专辑 300 条，二次导入 0 条新建', { skip: !fs.existsSync(REAL) }, async () => {
  const env = makeEnv();
  try {
    const md = fs.readFileSync(REAL, 'utf8');
    const r1 = importXhs(env.store, md);
    assert.equal(r1.folders_created, 14);
    assert.equal(r1.notes_created, 300);
    const r2 = importXhs(env.store, md);
    assert.equal(r2.notes_created, 0);
    assert.equal(r2.folders_created, 0);
    const hits = (await env.req('GET', '/notes?q=' + encodeURIComponent('KV Cache'))).data.items;
    assert.ok(hits.length >= 2);
    assert.ok(hits.every((h: any) => h.tags.includes('xhs:大模型')));
  } finally {
    await env.cleanup();
  }
});
