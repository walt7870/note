import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectLang, langCookie, langFromCookie, langFromNavigator, translate } from '../src/i18n/core.ts';
import zh from '../src/i18n/zh.ts';
import en from '../src/i18n/en.ts';

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test('中英语言包键集合一致（英文可多出 _one 复数形式）', () => {
  const zhKeys = new Set(Object.keys(zh));
  const enKeys = Object.keys(en);
  const missing = [...zhKeys].filter((k) => !(k in en));
  const extra = enKeys.filter((k) => !zhKeys.has(k) && !(k.endsWith('_one') && zhKeys.has(k.slice(0, -4))));
  assert.deepEqual(missing, [], '英文缺少这些键');
  assert.deepEqual(extra, [], '英文多出这些键');
});

test('中英文案占位符一致、不为空', () => {
  const enPack = en as Record<string, string>;
  for (const [k, v] of Object.entries(zh as Record<string, string>)) {
    assert.ok(v.trim(), `zh ${k} 为空`);
    assert.ok(enPack[k]?.trim(), `en ${k} 为空`);
    const zp = placeholders(v);
    assert.deepEqual(placeholders(enPack[k]), zp, `占位符不一致：${k}`);
    if (enPack[`${k}_one`] !== undefined) {
      for (const p of placeholders(enPack[`${k}_one`])) assert.ok(zp.includes(p) || p === 'count', `${k}_one 多出占位符 ${p}`);
    }
  }
});

test('英文包里不留中文（语言名「中文」除外）', () => {
  for (const [k, v] of Object.entries(en as Record<string, string>)) {
    if (k === 'lang.zh') continue;
    assert.ok(!/[㐀-鿿]/.test(v), `en ${k} 含中文：${v}`);
  }
});

test('语言选择：显式 > 浏览器 > 中文', () => {
  assert.equal(detectLang(['en', 'zh'], ['zh-CN']), 'en');
  assert.equal(detectLang([null, 'zh'], ['en-US']), 'zh');
  assert.equal(detectLang([null, 'fr'], ['en-GB', 'zh']), 'en');
  assert.equal(detectLang([], ['fr-FR', 'zh-TW', 'en']), 'zh');
  assert.equal(detectLang([], ['fr-FR', 'de']), 'zh');
  assert.equal(langFromNavigator(['EN']), 'en');
  assert.equal(langFromCookie('a=1; nwc_lang=en; b=2'), 'en');
  assert.equal(langFromCookie('nwc_lang=fr'), null);
  assert.equal(langFromCookie('x_nwc_lang=en'), null);
});

test('cookie 只在 niuwancheng.cn 下带 Domain', () => {
  const c = langCookie('en', 'note.niuwancheng.cn', true);
  assert.match(c, /^nwc_lang=en; Domain=\.niuwancheng\.cn; Path=\/; Max-Age=31536000; SameSite=Lax; Secure$/);
  assert.equal(langCookie('zh', 'localhost', false), 'nwc_lang=zh; Path=/; Max-Age=31536000; SameSite=Lax');
  assert.ok(!langCookie('zh', 'evilniuwancheng.cn', true).includes('Domain'));
});

test('查找：缺键回退中文、占位替换、英文单复数', () => {
  const packs = { zh: { a: '共 {count} 条', b: '仅中文' }, en: { a: '{count} items', a_one: '{count} item' } };
  assert.equal(translate('en', packs, 'a', { count: 1 }), '1 item');
  assert.equal(translate('en', packs, 'a', { count: 2 }), '2 items');
  assert.equal(translate('zh', packs, 'a', { count: 1 }), '共 1 条');
  assert.equal(translate('en', packs, 'b'), '仅中文');
  assert.equal(translate('en', packs, 'missing'), 'missing');
  assert.equal(translate('en', packs, 'a', { other: 1 }), '{count} items');
});
