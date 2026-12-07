import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractFirstUrl, detectApp, deriveShareTitle } from '../src/share.ts';
import { parseHtmlMeta, fetchMeta, bilibiliVideoId } from '../src/enrich.ts';
import type { SafeResponse } from '../src/netguard.ts';
import { makeEnv } from './helpers.ts';

test('从分享文本提取第一个链接', () => {
  assert.equal(
    extractFirstUrl('【手推 KV Cache-哔哩哔哩】 https://b23.tv/AbCdEf1 还有 https://example.com'),
    'https://b23.tv/AbCdEf1',
  );
  assert.equal(
    extractFirstUrl('51 标题 http://xhslink.com/a/Xyz123，复制本条信息，打开【小红书】App查看精彩内容！'),
    'http://xhslink.com/a/Xyz123',
  );
  assert.equal(extractFirstUrl('看这个：https://example.com/a?b=1.'), 'https://example.com/a?b=1');
  assert.equal(extractFirstUrl('（https://zhuanlan.zhihu.com/p/123）'), 'https://zhuanlan.zhihu.com/p/123');
  assert.equal(extractFirstUrl('没有链接'), null);
});

test('按域名识别来源 app', () => {
  const cases: [string | null, string][] = [
    ['https://mp.weixin.qq.com/s/abc', 'wechat'],
    ['http://xhslink.com/a/x', 'xhs'],
    ['https://www.xiaohongshu.com/explore/1', 'xhs'],
    ['https://b23.tv/x', 'bilibili'],
    ['https://www.bilibili.com/video/BV1', 'bilibili'],
    ['https://m.bilibili.com/video/BV1', 'bilibili'],
    ['https://www.zhihu.com/question/1', 'zhihu'],
    ['https://zhuanlan.zhihu.com/p/1', 'zhihu'],
    ['https://v.douyin.com/x', 'douyin'],
    ['https://weibo.com/1/2', 'weibo'],
    ['https://m.weibo.cn/1', 'weibo'],
    ['https://notbilibili.com/x', 'web'],
    ['https://example.com', 'web'],
    [null, 'manual'],
  ];
  for (const [url, app] of cases) assert.equal(detectApp(url), app, String(url));
});

test('分享标题推导', () => {
  assert.equal(
    deriveShareTitle('', '51 一小时手搓现代 GPT 😆 abcdEFGH12 😆 http://xhslink.com/a/x，复制本条信息，打开【小红书】App查看精彩内容！', 'http://xhslink.com/a/x'),
    '51 一小时手搓现代 GPT',
  );
  assert.equal(deriveShareTitle('主题', 'https://a.com', 'https://a.com/'), '主题');
  assert.equal(deriveShareTitle('', 'https://a.com/p/1', 'https://a.com/p/1'), 'a.com/p/1');
});

test('POST /share：链接、app 识别、收件箱、原文保存、client_id 幂等、异步补全', async () => {
  const pages: Record<string, SafeResponse> = {
    'https://b23.tv/AbCdEf1': {
      url: 'https://www.bilibili.com/video/BV1GJ411x7h7',
      status: 200,
      contentType: 'text/html',
      body: Buffer.from('<html><head><meta property="og:title" content="OG 标题"></head></html>'),
      truncated: false,
    },
    'https://api.bilibili.com/x/web-interface/view?bvid=BV1GJ411x7h7': {
      url: 'https://api.bilibili.com/x/web-interface/view?bvid=BV1GJ411x7h7',
      status: 200,
      contentType: 'application/json',
      body: Buffer.from(JSON.stringify({ code: 0, data: { title: '手推 KV Cache', desc: '简介', pic: 'http://i0.hdslb.com/a.jpg', owner: { name: 'UP主甲' } } })),
      truncated: false,
    },
  };
  const env = makeEnv({}, {
    fetchPage: async (url) => {
      const p = pages[url];
      if (!p) throw new Error('无此页面 ' + url);
      return p;
    },
  });
  try {
    const text = '【手推KV Cache-哔哩哔哩】 https://b23.tv/AbCdEf1';
    const r = await env.req('POST', '/share', { json: { text, device: 'pixel', client_id: 'share-1' } });
    assert.equal(r.status, 201);
    assert.equal(r.data.kind, 'clip');
    assert.equal(r.data.status, 'inbox');
    assert.equal(r.data.source.app, 'bilibili');
    assert.equal(r.data.source.original_url, 'https://b23.tv/AbCdEf1');
    assert.equal(r.data.source.raw_payload, text);
    assert.equal(r.data.source.device, 'pixel');
    assert.equal(r.data.source.enrich_status, 'pending');
    assert.equal(r.data.title, '手推KV Cache-哔哩哔哩');

    const again = await env.req('POST', '/share', { json: { text, client_id: 'share-1' } });
    assert.equal(again.status, 200);
    assert.equal(again.data.id, r.data.id);

    await env.enricher.idle();
    const n = (await env.req('GET', `/notes/${r.data.id}`)).data;
    assert.equal(n.source.enrich_status, 'done');
    assert.equal(n.source.url, 'https://www.bilibili.com/video/BV1GJ411x7h7');
    assert.equal(n.source.meta.title, '手推 KV Cache');
    assert.equal(n.source.meta.author, 'UP主甲');
    assert.equal(n.source.meta.image, 'https://i0.hdslb.com/a.jpg');
    assert.equal(n.title, '手推 KV Cache', '系统推导的标题被补全结果替换');
    // 补全后的作者可检索
    assert.equal((await env.req('GET', '/notes?q=' + encodeURIComponent('UP主甲'))).data.items.length, 1);

    // 无链接：memo + manual
    const memo = await env.req('POST', '/share', { json: { text: '记一下：周五交报告' } });
    assert.equal(memo.status, 201);
    assert.equal(memo.data.kind, 'memo');
    assert.equal(memo.data.source.app, 'manual');
    assert.equal(memo.data.source.enrich_status, 'none');
    assert.equal(memo.data.body_md, '记一下：周五交报告');

    // 补全失败不影响笔记
    const bad = await env.req('POST', '/share', { json: { text: '看看 https://unknown.example/x' } });
    assert.equal(bad.status, 201);
    assert.equal(bad.data.source.app, 'web');
    await env.enricher.idle();
    const badNote = (await env.req('GET', `/notes/${bad.data.id}`)).data;
    assert.equal(badNote.source.enrich_status, 'failed');
    assert.equal(badNote.title, '看看');
    // 补全失败的分享，编辑正文不应覆盖分享标题
    const edited = await env.req('PATCH', `/notes/${bad.data.id}`, { json: { version: badNote.version, body_md: '我的批注' } });
    assert.equal(edited.data.title, '看看');

    // 重新补全返回 202
    assert.equal((await env.req('POST', `/notes/${bad.data.id}/enrich`)).status, 202);
    assert.equal((await env.req('POST', `/notes/${memo.data.id}/enrich`)).status, 400);
    assert.equal((await env.req('POST', '/share', { json: {} })).status, 400);
  } finally {
    await env.cleanup();
  }
});

test('解析 Open Graph / title / description', async () => {
  const html = `<html><head><meta charset="utf-8"><title>页面 &amp; 标题</title>
    <meta name="description" content="描述文字">
    <meta content="/cover.png" property="og:image">
    <meta property="og:site_name" content='站点'>
    <meta name="author" content="作者">
  </head></html>`;
  assert.deepEqual(parseHtmlMeta(html, 'https://example.com/a/b'), {
    title: '页面 & 标题',
    description: '描述文字',
    image: 'https://example.com/cover.png',
    author: '作者',
    site: '站点',
  });
  assert.deepEqual(bilibiliVideoId('https://www.bilibili.com/video/BV1GJ411x7h7/?p=1'), { bvid: 'BV1GJ411x7h7' });
  assert.equal(bilibiliVideoId('https://example.com/video/BV1GJ411x7h7'), null);

  // B 站接口失败时退回 OG
  const r = await fetchMeta('https://b23.tv/x', async (url) => {
    if (url.startsWith('https://api.bilibili.com')) throw new Error('接口失败');
    return {
      url: 'https://www.bilibili.com/video/BV1GJ411x7h7',
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: Buffer.from('<meta property="og:title" content="OG 回退标题">'),
      truncated: false,
    };
  });
  assert.equal(r.meta.title, 'OG 回退标题');
});
