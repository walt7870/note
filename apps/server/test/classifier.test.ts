import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createClassifier, parseSuggestions } from '../src/classifier.ts';
import type { ProviderConfig } from '../src/classifier.ts';
import { makeEnv } from './helpers.ts';

const ANSWER = JSON.stringify({ suggestions: [{ space_id: 'S1', tags: ['topic:kv-cache'], title: '建议标题', reason: '讲 KV Cache' }] });

function mockFetch(calls: { url: string; init: RequestInit }[], respond: (url: string) => unknown): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(respond(String(url))), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

const input = {
  note: {
    id: 'N', kind: 'clip', title: '手推 KV Cache', excerpt: '', status: 'inbox', visibility: 'private', tags: [], space_id: null,
    parent_id: null, sort_order: 0, source_app: 'bilibili', source_url: null, created_at: '', updated_at: '', version: 1,
    body_md: '正文', source: null, attachments: [], usages: [],
  } as any,
  spaces: [{ id: 'S1', name: '技术', description: '' }],
  tags: ['topic:llm'],
};

test('四类 provider 的请求格式与响应解析（模拟 fetch）', async () => {
  const env = { KEY: 'sk-test' };
  const cases: [ProviderConfig, string, (init: RequestInit) => void, unknown][] = [
    [
      { id: 'o', type: 'openai', api_key_env: 'KEY', model: 'gpt-x' },
      'https://api.openai.com/v1/chat/completions',
      (init) => {
        assert.equal((init.headers as any).Authorization, 'Bearer sk-test');
        const b = JSON.parse(String(init.body));
        assert.equal(b.model, 'gpt-x');
        assert.deepEqual(b.response_format, { type: 'json_object' });
        assert.equal(b.messages[0].role, 'system');
      },
      { choices: [{ message: { content: ANSWER } }] },
    ],
    [
      { id: 'r', type: 'openai-compatible', base_url: 'https://relay.example/v1/', api_key_env: 'KEY', model: 'm' },
      'https://relay.example/v1/chat/completions',
      (init) => assert.equal(JSON.parse(String(init.body)).response_format, undefined),
      { choices: [{ message: { content: '```json\n' + ANSWER + '\n```' } }] },
    ],
    [
      { id: 'a', type: 'anthropic', api_key_env: 'KEY', model: 'claude-x' },
      'https://api.anthropic.com/v1/messages',
      (init) => {
        assert.equal((init.headers as any)['x-api-key'], 'sk-test');
        assert.equal((init.headers as any)['anthropic-version'], '2023-06-01');
        const b = JSON.parse(String(init.body));
        assert.equal(typeof b.system, 'string');
        assert.equal(b.messages[0].role, 'user');
        assert.ok(b.max_tokens > 0);
      },
      { content: [{ type: 'text', text: ANSWER }] },
    ],
    [
      { id: 'g', type: 'gemini', api_key_env: 'KEY', model: 'gemini-x' },
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-x:generateContent',
      (init) => {
        assert.equal((init.headers as any)['x-goog-api-key'], 'sk-test');
        assert.equal(JSON.parse(String(init.body)).generationConfig.responseMimeType, 'application/json');
      },
      { candidates: [{ content: { parts: [{ text: ANSWER }] } }] },
    ],
  ];
  for (const [cfg, url, check, resp] of cases) {
    const calls: { url: string; init: RequestInit }[] = [];
    const c = createClassifier(cfg, { fetch: mockFetch(calls, () => resp), env });
    const s = await c.classify(input);
    assert.equal(calls[0].url, url, cfg.type);
    check(calls[0].init);
    assert.deepEqual(s, [{ space_id: 'S1', tags: ['topic:kv-cache'], title: '建议标题', reason: '讲 KV Cache' }], cfg.type);
  }
  assert.throws(() => createClassifier({ id: 'x', type: 'openai', api_key_env: 'MISSING', model: 'm' }, { env }));
});

test('建议解析：未知知识库 id 被丢弃，非 JSON 报错', () => {
  const s = parseSuggestions('前言 {"suggestions":[{"space_id":"NOPE","tags":["a",1],"reason":"r"}]} 结尾', new Set(['S1']));
  assert.deepEqual(s, [{ tags: ['a'], reason: 'r' }]);
  assert.throws(() => parseSuggestions('不是 JSON', new Set()));
});

test('/classify：未配置 501；配置后返回建议；/classifier/providers 不返回密钥', async () => {
  const env = makeEnv({}, {
    env: { RELAY_KEY: 'secret-value' },
    classifierFetch: mockFetch([], () => ({ choices: [{ message: { content: JSON.stringify({ suggestions: [{ tags: ['x'], reason: 'r' }] }) } }] })),
  });
  try {
    const n = (await env.req('POST', '/notes', { json: { kind: 'memo', body_md: '内容' } })).data;
    const r = await env.req('POST', `/notes/${n.id}/classify`);
    assert.equal(r.status, 501);
    assert.equal(r.data.error.code, 'classifier_not_configured');

    fs.writeFileSync(
      path.join(env.dataDir, 'classifier.json'),
      JSON.stringify({ default: 'relay', providers: [{ id: 'relay', type: 'openai-compatible', base_url: 'https://relay.example/v1', api_key_env: 'RELAY_KEY', model: 'm' }] }),
    );
    const ok = await env.req('POST', `/notes/${n.id}/classify`);
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.data.suggestions, [{ tags: ['x'], reason: 'r' }]);

    const p = await env.req('GET', '/classifier/providers', { token: env.token(['admin']) });
    assert.equal(p.data.default, 'relay');
    assert.equal(p.data.providers[0].key_present, true);
    assert.ok(!JSON.stringify(p.data).includes('secret-value'));
  } finally {
    await env.cleanup();
  }
});
