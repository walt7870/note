// 语言包与界面语言的检查（不需要浏览器）：node --test apps/clipper/tests/
// - 中英键集合一致、占位符一致；_locales 与 manifest 的 __MSG_x__ 对得上；
// - 代码与 HTML 里用到的键都在中文包里；
// - 语言包以外（注释与标了 i18n-ok 的行除外）没有写死的中文；
// - 语言选择：显式选择 > 浏览器界面语言 > 中文；缺键回退中文；英文复数。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/** 在独立的全局环境里加载语言包与 core.js；extra 是额外的全局变量（如 chrome、navigator 的替身）。 */
function load(extra = {}) {
  const ctx = vm.createContext({ Intl, Date, Number, Object, String, Array, Promise, isNaN, ...extra });
  ctx.globalThis = ctx;
  for (const f of ['lib/i18n/zh.js', 'lib/i18n/en.js', 'lib/i18n/core.js']) vm.runInContext(read(f), ctx, { filename: f });
  return ctx;
}

const { zh, en } = load().NoteClipperI18nPacks;
const base = (k) => k.replace(/_one$/, '');
const holes = (s) => new Set(Array.from(s.matchAll(/\{(\w+)\}/g), (m) => m[1]));

function walk(dir, out = []) {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
// 扩展自己的代码（不含第三方 vendor、测试、语言包本身）
const CODE = ['background.js', ...['lib', 'content', 'ui', 'adapters'].flatMap((d) => walk(d))].filter((p) => /\.(js|html)$/.test(p) && !p.startsWith(path.join('lib', 'i18n', 'zh.js')) && !p.startsWith(path.join('lib', 'i18n', 'en.js')));

test('中英键集合一致（英文另有 _one 复数形式）', () => {
  const zk = Object.keys(zh);
  const ek = Object.keys(en);
  assert.deepEqual(zk.filter((k) => k.endsWith('_one')), [], '中文包不写 _one');
  const enBase = new Set(ek.map(base));
  assert.deepEqual(zk.filter((k) => !enBase.has(k)), [], '英文包缺键');
  assert.deepEqual(ek.filter((k) => !(base(k) in zh)), [], '英文包多出中文包没有的键');
  assert.deepEqual(ek.filter((k) => k.endsWith('_one') && !(base(k) in en)), [], '_one 必须有对应的基础键');
});

test('占位符一致，文案都不为空', () => {
  for (const [k, v] of Object.entries(zh)) {
    assert.equal(typeof v, 'string', k);
    assert.ok(v.length, `中文 ${k} 为空`);
    assert.deepEqual([...holes(en[k])].sort(), [...holes(v)].sort(), `占位符不一致：${k}`);
  }
  for (const [k, v] of Object.entries(en)) {
    assert.ok(v.length, `英文 ${k} 为空`);
    if (k.endsWith('_one')) for (const h of holes(v)) assert.ok(holes(zh[base(k)]).has(h), `${k} 多出占位符 {${h}}`);
  }
});

test('_locales 与 manifest 对得上', () => {
  const m = JSON.parse(read('manifest.json'));
  assert.equal(m.default_locale, 'zh_CN');
  const zl = JSON.parse(read('_locales/zh_CN/messages.json'));
  const el = JSON.parse(read('_locales/en/messages.json'));
  assert.deepEqual(Object.keys(el).sort(), Object.keys(zl).sort());
  const used = Array.from(JSON.stringify(m).matchAll(/__MSG_(\w+)__/g), (x) => x[1]);
  assert.ok(used.includes('extName') && used.includes('extDescription'));
  for (const k of used) {
    assert.ok(zl[k] && zl[k].message, `zh_CN 缺 ${k}`);
    assert.ok(el[k] && el[k].message, `en 缺 ${k}`);
  }
  assert.equal(el.extName.message, 'Note Clipper');
  assert.equal(zl.extName.message, zh['app.name']);
  assert.equal(el.actionTitle.message, en['action.title']);
  assert.equal(zl.actionTitle.message, zh['action.title']);
  for (const loc of [zl, el]) assert.ok(loc.extDescription.message.length <= 132, '扩展描述最多 132 个字符');
  // 打包要带上 _locales，否则带 default_locale 的扩展加载不了
  assert.match(read('pack.sh'), /for d in [^;]*\b_locales\b/);
});

test('代码与 HTML 里用到的键都在中文包里', () => {
  const missing = [];
  const NS = /^(app|lang|common|time|site|popup|options|action|menu|toast|note|error|sync|panel)\.[\w.]*\w$/;
  for (const f of CODE.filter((x) => x !== path.join('lib', 'i18n', 'core.js'))) {
    const src = read(f);
    // t('x.y')、t(cond ? 'a.b' : 'c.d', …)、MENUS 的 key: 'x.y'（消息类型 sync.run 之类不是文案键，不在这里查）
    const exprs = [...Array.from(src.matchAll(/\bt\(([^,)]*)/g), (m) => m[1]), ...Array.from(src.matchAll(/\bkey: ('[^']*')/g), (m) => m[1])];
    for (const e of exprs) for (const m of e.matchAll(/'([a-z][\w.]*)'/g)) if (NS.test(m[1]) && !(m[1] in zh)) missing.push(`${f}: ${m[1]}`);
    for (const m of src.matchAll(/data-i18n(?:-rich)?="([^"]+)"/g)) if (!(m[1] in zh)) missing.push(`${f}: ${m[1]}`);
    for (const m of src.matchAll(/data-i18n-attr="([^"]+)"/g)) {
      for (const pair of m[1].split(';')) {
        const k = pair.slice(pair.indexOf(':') + 1).trim();
        if (!(k in zh)) missing.push(`${f}: ${k}`);
      }
    }
  }
  assert.deepEqual(missing, []);
  // 拼出来的键
  for (const k of ['read', 'created', 'updated', 'matched', 'unchanged', 'ambiguous', 'unmatched', 'failed']) assert.ok(`panel.row.${k}` in zh, k);
  for (const r of ['ambiguous_title', 'no_legacy_match']) assert.ok(`sync.conflict.${r}` in zh, r);
});

test('每个适配器都有显示名 site.<id>，并随语言切换', () => {
  const ctx = load({ chrome: undefined, navigator: { languages: ['en-US'] } });
  vm.runInContext(read('lib/registry.js'), ctx, { filename: 'lib/registry.js' });
  for (const f of walk('adapters')) vm.runInContext(read(f), ctx, { filename: f });
  const list = ctx.NoteClipper.list();
  assert.ok(list.length >= 12);
  for (const a of list) assert.ok(`site.${a.id}` in zh, `缺 site.${a.id}`);
  assert.equal(ctx.NoteClipper.get('xhs').name, 'Xiaohongshu');
  ctx.NoteClipperI18n.use('zh');
  assert.equal(ctx.NoteClipper.get('xhs').name, '小红书');
  assert.equal(ctx.NoteClipper.get('bilibili').name, 'B 站');
});

test('HTML 里富文本的占位符与 data-slot 一一对应', () => {
  for (const f of ['ui/popup.html', 'ui/options.html']) {
    const src = read(f);
    for (const m of src.matchAll(/<(\w+)[^>]*data-i18n-rich="([^"]+)"[^>]*>([\s\S]*?)<\/\1>/g)) {
      const slots = new Set(Array.from(m[3].matchAll(/data-slot="(\w+)"/g), (x) => x[1]));
      for (const l of ['zh', 'en']) {
        const packs = { zh, en };
        assert.deepEqual([...holes(packs[l][m[2]])].sort(), [...slots].sort(), `${f} ${m[2]}（${l}）`);
      }
    }
  }
});

test('语言包以外没有写死的中文（注释、标了 i18n-ok 的行除外）', () => {
  const CJK = /[㐀-鿿]/;
  const found = [];
  for (const f of CODE) {
    let src = read(f);
    if (f.endsWith('.html')) src = src.replace(/<!--[\s\S]*?-->/g, '');
    else src = src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
    src.split('\n').forEach((line, i) => {
      if (line.includes('i18n-ok')) return;
      const code = f.endsWith('.js') ? line.replace(/(^|\s)\/\/.*$/, '') : line;
      if (CJK.test(code)) found.push(`${f}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(found, []);
});

test('语言选择：显式选择 > 浏览器界面语言 > 中文', async () => {
  const fakeChrome = (ui, stored) => {
    const data = stored ? { uiLang: stored } : {};
    const listeners = [];
    return {
      i18n: { getUILanguage: () => ui },
      storage: {
        local: {
          get: async (k) => (k in data ? { [k]: data[k] } : {}),
          set: async (o) => {
            for (const [k, v] of Object.entries(o)) {
              const old = data[k];
              data[k] = v;
              for (const fn of listeners) fn({ [k]: { oldValue: old, newValue: v } }, 'local');
            }
          },
          remove: async (k) => {
            const old = data[k];
            delete data[k];
            for (const fn of listeners) fn({ [k]: { oldValue: old } }, 'local');
          },
        },
        onChanged: { addListener: (fn) => listeners.push(fn) },
      },
    };
  };
  // 浏览器界面语言
  let ctx = load({ chrome: fakeChrome('en-US'), navigator: { languages: ['zh-CN'] } });
  assert.equal(await ctx.NoteClipperI18n.init(), 'en');
  // 界面语言不支持时看 navigator.languages
  ctx = load({ chrome: fakeChrome('fr'), navigator: { languages: ['fr-FR', 'en-GB', 'zh-CN'] } });
  assert.equal(await ctx.NoteClipperI18n.init(), 'en');
  // 都不支持：中文
  ctx = load({ chrome: fakeChrome('ja'), navigator: { languages: ['ja-JP'] } });
  assert.equal(await ctx.NoteClipperI18n.init(), 'zh');
  // 显式选择优先，并且可以改回跟随浏览器
  ctx = load({ chrome: fakeChrome('en-US', 'zh'), navigator: { languages: ['en-US'] } });
  const I = ctx.NoteClipperI18n;
  assert.equal(await I.init(), 'zh');
  assert.equal(I.preference, 'zh');
  const seen = [];
  I.onChange((l) => seen.push(l));
  await I.setPreference(null);
  assert.equal(I.lang, 'en');
  assert.equal(I.preference, null);
  await I.setPreference('zh');
  assert.equal(I.lang, 'zh');
  assert.deepEqual(seen, ['en', 'zh']);
  assert.equal(I.acceptLanguage(), 'zh-CN');
  I.use('en');
  assert.equal(I.acceptLanguage(), 'en');
});

test('查找：缺键回退中文，占位与英文复数、数字格式', () => {
  const ctx = load({ navigator: { languages: ['en-US'] } });
  const I = ctx.NoteClipperI18n;
  I.use('en');
  ctx.NoteClipperI18nPacks.zh['test.onlyZh'] = '只有中文';
  assert.equal(I.t('test.onlyZh'), '只有中文');
  assert.equal(I.t('no.such.key'), 'no.such.key');
  assert.equal(I.t('popup.img.saved', { count: 1 }), '1 image saved');
  assert.equal(I.t('popup.img.saved', { count: 3 }), '3 images saved');
  assert.equal(I.t('sync.summary.read', { count: 1200 }), '1,200 read');
  assert.equal(I.list(['a', 'b']), 'a, b');
  assert.equal(I.usable('中文说明'), false);
  assert.equal(I.usable('English message'), true);
  I.use('zh');
  assert.equal(I.t('popup.img.saved', { count: 1 }), '图片转存 1 张');
  assert.equal(I.list(['a', 'b']), 'a，b');
  assert.equal(I.usable('中文说明'), true);
  assert.equal(I.t('time.justNow'), '刚刚');
  assert.equal(I.timeAgo(new Date(Date.now() - 5 * 60 * 1000).toISOString()), '5 分钟前');
  assert.ok(I.fmtDate('2026-11-20T01:30:00Z').includes('2026'));
});
