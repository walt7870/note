import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, toFtsQuery, toIndexText, makeSnippet } from '../src/tokenize.ts';
import { makeEnv } from './helpers.ts';

test('中日韩字符切成重叠二元组，单字保留，拉丁词转小写', () => {
  assert.deepEqual(
    tokenize('大模型 KV Cache', 'query').map((t) => t.text),
    ['大模', '模型', 'kv', 'cache'],
  );
  assert.equal(toIndexText('缓存'), '缓存 缓 存');
  assert.deepEqual(
    tokenize('我', 'query').map((t) => t.text),
    ['我'],
  );
  // 全角字母规范化
  assert.deepEqual(
    tokenize('ＫＶ缓存', 'query').map((t) => t.text),
    ['kv', '缓存'],
  );
});

test('查询表达式：加引号、AND 连接、拉丁词前缀匹配；无有效词元返回 null', () => {
  assert.equal(toFtsQuery('KV 缓存'), '"kv"* AND "缓存"');
  assert.equal(toFtsQuery('"OR NOT'), '"or"* AND "not"*');
  assert.equal(toFtsQuery('!!! ？？'), null);
});

test('片段高亮：原文定位、HTML 转义', () => {
  const s = makeSnippet('kv cache', ['介绍 <b>KV Cache</b> 的原理']);
  assert.equal(s, '介绍 &lt;b&gt;<mark>KV</mark> <mark>Cache</mark>&lt;/b&gt; 的原理');
  const s2 = makeSnippet('模型缓存', ['大模型的缓存机制']);
  assert.match(s2, /<mark>模型<\/mark>/);
  assert.match(s2, /<mark>缓存<\/mark>/);
});

test('检索命中：模型、KV Cache、缓存、单字、拉丁前缀', async () => {
  const env = makeEnv();
  try {
    const a = await env.req('POST', '/notes', {
      json: { kind: 'memo', title: '手推 KV Cache', body_md: '大模型推理时用缓存保存注意力的键值。' },
    });
    const b = await env.req('POST', '/notes', { json: { kind: 'memo', body_md: '今天学了扩散模型和 flow matching' } });
    await env.req('POST', '/notes', { json: { kind: 'memo', body_md: '买菜：西红柿、鸡蛋' } });
    assert.equal(a.status, 201);
    const search = async (q: string) => (await env.req('GET', `/notes?q=${encodeURIComponent(q)}`)).data.items as any[];

    const r1 = await search('模型');
    assert.deepEqual(new Set(r1.map((x) => x.id)), new Set([a.data.id, b.data.id]));
    assert.ok(r1.every((x) => x.snippet.includes('<mark>模型</mark>')));

    const r2 = await search('KV Cache');
    assert.deepEqual(r2.map((x) => x.id), [a.data.id]);

    const r3 = await search('缓存');
    assert.deepEqual(r3.map((x) => x.id), [a.data.id]);
    assert.match(r3[0].snippet, /<mark>缓存<\/mark>/);

    assert.equal((await search('菜')).length, 1);
    assert.equal((await search('match')).length, 1);
    assert.equal((await search('flow matc')).length, 1);
    assert.equal((await search('不存在的词')).length, 0);
    assert.equal((await search('!!!')).length, 0);

    // 修改后索引同步
    await env.req('PATCH', `/notes/${b.data.id}`, { json: { version: b.data.version, body_md: '改成别的内容' } });
    assert.deepEqual((await search('模型')).map((x) => x.id), [a.data.id]);

    // 标签也进入检索
    await env.req('POST', '/notes', { json: { kind: 'memo', body_md: '无关正文', tags: ['topic:kv-cache'] } });
    assert.equal((await search('kv')).length, 2);
  } finally {
    await env.cleanup();
  }
});
