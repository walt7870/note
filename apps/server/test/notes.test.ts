import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv } from './helpers.ts';

test('笔记 CRUD、版本冲突 409、回收站与彻底删除', async () => {
  const env = makeEnv();
  try {
    const c = await env.req('POST', '/notes', { json: { kind: 'memo', body_md: '# 第一行标题\n正文内容', tags: ['a', 'b', 'a'] } });
    assert.equal(c.status, 201);
    const n = c.data;
    assert.equal(n.title, '第一行标题');
    assert.equal(n.status, 'inbox');
    assert.equal(n.visibility, 'private');
    assert.deepEqual(n.tags, ['a', 'b']);
    assert.equal(n.version, 1);
    assert.equal(n.excerpt, '第一行标题 正文内容');
    assert.deepEqual(n.attachments, []);
    assert.deepEqual(n.usages, []);
    assert.match(n.id, /^[0-9A-HJKMNP-TV-Z]{26}$/);

    const g = await env.req('GET', `/notes/${n.id}`);
    assert.equal(g.status, 200);
    assert.equal(g.data.body_md, '# 第一行标题\n正文内容');

    const p = await env.req('PATCH', `/notes/${n.id}`, { json: { version: 1, title: '新标题', status: 'archived', tags: ['c'] } });
    assert.equal(p.status, 200);
    assert.equal(p.data.version, 2);
    assert.equal(p.data.title, '新标题');
    assert.deepEqual(p.data.tags, ['c']);

    const stale = await env.req('PATCH', `/notes/${n.id}`, { json: { version: 1, title: '旧版本的修改' } });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.error.code, 'version_conflict');
    assert.equal(stale.data.current.version, 2);
    assert.equal(stale.data.current.title, '新标题');

    assert.equal((await env.req('PATCH', `/notes/${n.id}`, { json: { title: 'x' } })).status, 400);
    assert.equal((await env.req('PATCH', `/notes/${n.id}`, { json: { version: 2, status: 'bad' } })).status, 400);
    assert.equal((await env.req('GET', '/notes/NOPE')).status, 404);
    assert.equal((await env.req('POST', '/notes', { json: { kind: 'nope' } })).status, 400);
    assert.equal((await env.req('POST', '/notes', { body: 'not json', headers: { 'content-type': 'application/json' } })).status, 400);

    const d = await env.req('DELETE', `/notes/${n.id}`);
    assert.equal(d.status, 200);
    assert.equal(d.data.status, 'trash');
    const list = await env.req('GET', '/notes');
    assert.equal(list.data.items.length, 0, '默认列表排除回收站');
    assert.equal((await env.req('GET', '/notes?status=trash')).data.items.length, 1);

    assert.equal((await env.req('DELETE', `/notes/${n.id}?purge=1`)).status, 204);
    assert.equal((await env.req('GET', `/notes/${n.id}`)).status, 404);
  } finally {
    await env.cleanup();
  }
});

test('client_id 幂等：重复提交返回已有笔记 200', async () => {
  const env = makeEnv();
  try {
    const body = { kind: 'memo', body_md: '离线速记', client_id: 'device-1:abc' };
    const a = await env.req('POST', '/notes', { json: body });
    const b = await env.req('POST', '/notes', { json: { ...body, body_md: '内容不同也返回原笔记' } });
    assert.equal(a.status, 201);
    assert.equal(b.status, 200);
    assert.equal(a.data.id, b.data.id);
    assert.equal(b.data.body_md, '离线速记');
    assert.equal((await env.req('GET', '/notes')).data.items.length, 1);
  } finally {
    await env.cleanup();
  }
});

test('列表过滤：标签交集、space_id=none、kind、app、since、分页', async () => {
  const env = makeEnv();
  try {
    const sp = (await env.req('POST', '/spaces', { json: { name: '技术' } })).data;
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await env.req('POST', '/notes', {
        json: {
          kind: i % 2 ? 'clip' : 'memo',
          body_md: `第 ${i} 条`,
          tags: i < 3 ? ['x', ...(i < 2 ? ['y'] : [])] : [],
          space_id: i === 4 ? sp.id : undefined,
          source: i === 1 ? { app: 'bilibili', url: 'https://www.bilibili.com/video/BV1xx411c7mD' } : undefined,
        },
      });
      ids.push(r.data.id);
    }
    const q = async (qs: string) => (await env.req('GET', `/notes?${qs}`)).data;
    assert.equal((await q('tag=x')).items.length, 3);
    assert.equal((await q('tag=x&tag=y')).items.length, 2);
    assert.equal((await q('space_id=none')).items.length, 4);
    assert.equal((await q(`space_id=${sp.id}`)).items.length, 1);
    assert.equal((await q(`space_id=${sp.id}`)).items[0].status, 'inbox', '新建时 status 默认 inbox');
    assert.equal((await q('kind=clip')).items.length, 2);
    assert.equal((await q('app=bilibili')).items[0].source_app, 'bilibili');
    assert.equal((await q('since=2000-01-01T00:00:00Z')).items.length, 5);
    assert.equal((await q('since=2999-01-01T00:00:00Z')).items.length, 0);
    assert.equal((await env.req('GET', '/notes?since=bad')).status, 400);

    // 按 updated_at 倒序分页
    const p1 = await q('limit=2');
    assert.equal(p1.items.length, 2);
    assert.ok(p1.next_cursor);
    const p2 = await q(`limit=2&cursor=${p1.next_cursor}`);
    const p3 = await q(`limit=2&cursor=${p2.next_cursor}`);
    assert.equal(p3.next_cursor, null);
    const all = [...p1.items, ...p2.items, ...p3.items].map((x: any) => x.id);
    assert.deepEqual(all, [...ids].reverse());
    // 有 q 时分页
    const s1 = await q('q=第&limit=3');
    assert.equal(s1.items.length, 3);
    const s2 = await q(`q=第&limit=3&cursor=${s1.next_cursor}`);
    assert.equal(s2.items.length, 2);
    assert.equal(s2.next_cursor, null);
  } finally {
    await env.cleanup();
  }
});

test('知识库、文档树、移动防成环、删除非空知识库 409、使用登记、标签统计', async () => {
  const env = makeEnv();
  try {
    const sp = await env.req('POST', '/spaces', { json: { name: '读书', description: '读书笔记', icon: '📚' } });
    assert.equal(sp.status, 201);
    const spaceId = sp.data.id;
    const folderA = (await env.req('POST', '/notes', { json: { kind: 'folder', title: 'A', space_id: spaceId } })).data;
    const folderB = (await env.req('POST', '/notes', { json: { kind: 'folder', title: 'B', space_id: spaceId, parent_id: folderA.id } })).data;
    const memo = (await env.req('POST', '/notes', { json: { kind: 'memo', body_md: '收件箱里的一条', tags: ['t1'] } })).data;
    assert.equal(memo.status, 'inbox');

    // 移动到 B 下，状态自动变为 filed
    const m = await env.req('POST', `/notes/${memo.id}/move`, { json: { space_id: spaceId, parent_id: folderB.id } });
    assert.equal(m.status, 200);
    assert.equal(m.data.status, 'filed');
    assert.equal(m.data.parent_id, folderB.id);
    assert.equal(m.data.version, memo.version + 1);

    // 成环：A 移到自己或子孙下
    const cyc1 = await env.req('POST', `/notes/${folderA.id}/move`, { json: { space_id: spaceId, parent_id: folderB.id } });
    assert.equal(cyc1.status, 400);
    assert.equal(cyc1.data.error.code, 'move_cycle');
    const cyc2 = await env.req('POST', `/notes/${folderA.id}/move`, { json: { space_id: spaceId, parent_id: folderA.id } });
    assert.equal(cyc2.status, 400);
    // 父节点不在该知识库
    const other = (await env.req('POST', '/spaces', { json: { name: '其他' } })).data;
    assert.equal((await env.req('POST', `/notes/${memo.id}/move`, { json: { space_id: other.id, parent_id: folderA.id } })).status, 400);
    assert.equal((await env.req('POST', `/notes/${memo.id}/move`, { json: { parent_id: null } })).status, 400);

    // 列表包含目录节点，可按 parent_id 列出子节点
    assert.deepEqual((await env.req('GET', `/notes?parent_id=${folderA.id}`)).data.items.map((x: any) => x.id), [folderB.id]);
    assert.equal(folderA.status, 'filed', '目录默认 filed');
    assert.equal((await env.req('GET', '/notes?status=inbox')).data.items.length, 0);

    // 树
    const tree = (await env.req('GET', `/spaces/${spaceId}/tree`)).data;
    assert.deepEqual(tree, [
      { id: folderA.id, title: 'A', kind: 'folder', children: [{ id: folderB.id, title: 'B', kind: 'folder', children: [{ id: memo.id, title: '收件箱里的一条', kind: 'memo', children: [] }] }] },
    ]);

    // 整棵子树移到另一个知识库，子孙跟随
    await env.req('POST', `/notes/${folderA.id}/move`, { json: { space_id: other.id, parent_id: null } });
    assert.equal((await env.req('GET', `/notes/${memo.id}`)).data.space_id, other.id);
    assert.equal((await env.req('GET', `/spaces/${spaceId}/tree`)).data.length, 0);

    // 知识库列表与计数（不计目录）
    const spaces = (await env.req('GET', '/spaces')).data;
    assert.equal(spaces.find((s: any) => s.id === other.id).note_count, 1);
    assert.equal(spaces.find((s: any) => s.id === spaceId).icon, '📚');

    // 删除非空知识库 409，空的可删
    assert.equal((await env.req('DELETE', `/spaces/${other.id}`)).status, 409);
    assert.equal((await env.req('DELETE', `/spaces/${spaceId}`)).status, 204);
    assert.equal((await env.req('GET', `/spaces/${spaceId}/tree`)).status, 404);
    const patched = await env.req('PATCH', `/spaces/${other.id}`, { json: { name: '改名', sort_order: 5 } });
    assert.equal(patched.data.name, '改名');
    assert.equal(patched.data.sort_order, 5);

    // 使用登记
    const u = await env.req('POST', `/notes/${memo.id}/usage`, { json: { project: 'blog', ref: 'posts/kv.md', by: 'claude' } });
    assert.equal(u.status, 201);
    const got = (await env.req('GET', `/notes/${memo.id}`)).data;
    assert.equal(got.usages.length, 1);
    assert.equal(got.usages[0].project, 'blog');

    // 标签统计
    assert.deepEqual((await env.req('GET', '/tags')).data, [{ name: 't1', count: 1 }]);
  } finally {
    await env.cleanup();
  }
});
