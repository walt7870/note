import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCss, checkContrast, contrast, contrastErrors, contrastWarnings, deriveDarkAccent, diffFromPreset, effectiveBase, mix, parseTheme,
  PRESETS, PRESET_ORDER, resolveTheme, themeVars, utf8Bytes, validatePreset, validateTheme, type Theme,
} from '../src/index.ts';

const minimal = (): Record<string, unknown> => ({ schema: 1, id: 'my-brand', name: '我的品牌', base: 'crisp' });
const withField = (k: string, v: unknown) => ({ ...minimal(), [k]: v });
const errOf = (v: unknown) => {
  const r = validateTheme(v);
  assert.equal(r.ok, false, '应拒绝：' + JSON.stringify(v));
  return r.ok ? [] : r.errors;
};
const okOf = (v: unknown) => {
  const r = validateTheme(v);
  assert.ok(r.ok, '应通过：' + (r.ok ? '' : r.errors.map((e) => e.message).join('；')));
  return r.ok ? r.value : (null as never);
};

// ---------- 校验（与 apps/server/src/theme.rs 的单测对齐） ----------

test('完整示例原样通过，最小模板通过', () => {
  const full = {
    schema: 1, id: 'my-brand', name: '我的品牌', base: 'crisp',
    colors: { light: { accent: '#0b7363', bg: '#ffffff', panel: '#f7f8f9', text: '#17191c' }, dark: { accent: '#3cc0a5' } },
    typography: { ui_font: 'system-sans', reading_font: 'sans', reading_size: 16, reading_line_height: 1.8, reading_width: 680 },
    shape: { radius: 'default' },
    density: 'comfortable',
  };
  assert.deepEqual(okOf(full), full);
  assert.deepEqual(okOf(minimal()), minimal());
});

test('规范化：键顺序、颜色小写、空对象省略、name 去首尾空白', () => {
  const out = okOf({
    density: 'compact',
    colors: { dark: { mark: '#ABCDEF', accent: '#00FF00' }, light: {} },
    base: 'paper', name: '  品牌  ', typography: {}, id: 'a', schema: 1.0, shape: {},
  });
  assert.equal(
    JSON.stringify(out),
    '{"schema":1,"id":"a","name":"品牌","base":"paper","colors":{"dark":{"accent":"#00ff00","mark":"#abcdef"}},"density":"compact"}',
  );
});

test('必填字段与 schema', () => {
  for (const k of ['schema', 'id', 'name', 'base']) {
    const v = minimal();
    delete v[k];
    assert.ok(errOf(v).some((e) => e.path === k && e.message.includes('缺少字段 ' + k)));
  }
  for (const bad of [2, '1', 1.5]) assert.equal(errOf(withField('schema', bad))[0].path, 'schema');
});

test('id 规则', () => {
  for (const good of ['a', '0', 'my-brand', 'a-', 'a'.repeat(40), '9-x-y']) okOf(withField('id', good));
  for (const bad of ['', '-a', 'A', 'my_brand', 'my brand', 'é', 'a'.repeat(41), 'a\n', 1]) {
    assert.equal(errOf(withField('id', bad))[0].path, 'id', String(bad));
  }
});

test('name 按 Unicode 字符计数，拒绝控制字符', () => {
  okOf(withField('name', '字'.repeat(40)));
  okOf(withField('name', '😀'.repeat(40)));
  for (const bad of ['😀'.repeat(41), '', '   ', 'a\u0007b', null]) assert.equal(errOf(withField('name', bad))[0].path, 'name');
});

test('base 枚举', () => {
  for (const b of PRESET_ORDER) okOf(withField('base', b));
  for (const bad of ['dark', 'Crisp']) assert.equal(errOf(withField('base', bad))[0].path, 'base');
});

test('未知字段报告完整路径，预设专用的 tokens 不允许出现在模板里', () => {
  assert.equal(errOf(withField('extra', 1))[0].path, 'extra');
  assert.match(errOf(withField('extra', 1))[0].message, /未知字段 extra/);
  assert.equal(errOf(withField('colors', { sepia: {} }))[0].path, 'colors.sepia');
  assert.equal(errOf(withField('colors', { light: { accent2: '#000000' } }))[0].path, 'colors.light.accent2');
  assert.equal(errOf(withField('typography', { font: 'x' }))[0].path, 'typography.font');
  assert.equal(errOf(withField('shape', { radius: 'round', x: 1 }))[0].path, 'shape.x');
  assert.equal(errOf(withField('tokens', { light: {} }))[0].path, 'tokens');
  assert.equal(errOf(JSON.parse('{"schema":1,"id":"a","name":"a","base":"crisp","__proto__":{}}'))[0].path, '__proto__');
});

test('颜色只接受 #rrggbb', () => {
  for (const bad of ['#fff', '#ffffffff', 'ffffff', '#gggggg', 'red', 'rgb(0,0,0)', ' #ffffff', '#ffffff;', 0xffffff, null]) {
    assert.equal(errOf(withField('colors', { dark: { accent: bad } }))[0].path, 'colors.dark.accent', String(bad));
  }
  assert.match(errOf(withField('colors', []))[0].message, /colors 必须是对象/);
  assert.match(errOf(withField('colors', { light: 'x' }))[0].message, /colors.light 必须是对象/);
});

test('排版范围与整数要求；可选字段传 null 拒绝', () => {
  const t = (k: string, v: unknown) => withField('typography', { [k]: v });
  okOf(t('ui_font', 'rounded'));
  okOf(t('reading_font', 'serif'));
  for (const good of [14, 20]) okOf(t('reading_size', good));
  for (const bad of [13, 21, 16.5, '16', null]) assert.equal(errOf(t('reading_size', bad))[0].path, 'typography.reading_size');
  for (const good of [1.5, 2.0, 1.75]) okOf(t('reading_line_height', good));
  for (const bad of [1.49, 2.01, '1.8']) assert.equal(errOf(t('reading_line_height', bad))[0].path, 'typography.reading_line_height');
  for (const good of [560, 860]) okOf(t('reading_width', good));
  for (const bad of [559, 861, 600.5]) assert.equal(errOf(t('reading_width', bad))[0].path, 'typography.reading_width');
  for (const k of ['colors', 'typography', 'shape', 'density']) assert.equal(errOf(withField(k, null))[0].path, k);
});

test('一次返回多处错误', () => {
  const errs = errOf({ schema: 1, id: 'A', name: '', base: 'x', density: 'cozy' });
  assert.deepEqual(errs.map((e) => e.path), ['id', 'name', 'base', 'density']);
});

test('原始文本：16 KB 按 UTF-8 字节计算，允许 BOM', () => {
  const base = JSON.stringify(minimal());
  const pad = (n: number) => base + ' '.repeat(n - utf8Bytes(base));
  assert.ok(parseTheme(pad(16 * 1024)).ok);
  const big = parseTheme(pad(16 * 1024 + 1));
  assert.ok(!big.ok && big.errors[0].message.includes('16 KB'));
  // 中文按 3 字节算：6000 个汉字约 18 KB
  assert.ok(!parseTheme(JSON.stringify({ ...minimal(), x: '字'.repeat(6000) })).ok);
  assert.ok(parseTheme('﻿' + base).ok);
  assert.ok(!parseTheme('{bad').ok);
});

// ---------- 预设 ----------

test('三个预设都符合预设格式', () => {
  for (const b of PRESET_ORDER) assert.ok(validatePreset(PRESETS[b]).ok, b);
});

test('crisp 输出与样稿 a-crisp/tokens.md 的颜色表逐值相等', () => {
  const t = resolveTheme();
  const light = themeVars(t, 'light');
  const dark = themeVars(t, 'dark');
  const table: [string, string, string][] = [
    ['--bg', '#ffffff', '#16181b'], ['--panel', '#f7f8f9', '#1b1d21'], ['--surface-2', '#f0f1f3', '#23262b'],
    ['--hover', '#eceef0', '#272a30'], ['--selected', '#e4f2ef', '#173630'], ['--line', '#e5e7ea', '#2b2f35'],
    ['--line-strong', '#d0d4d9', '#3a3f46'], ['--text', '#17191c', '#e8eaed'], ['--text-2', '#484d55', '#b0b5bd'],
    ['--text-3', '#626872', '#9298a1'], ['--accent', '#0b7363', '#3cc0a5'], ['--accent-ink', '#085a4d', '#6fd8c1'],
    ['--accent-hover', '#095f52', '#5ad0b7'], ['--accent-soft', '#e4f2ef', '#173630'], ['--on-accent', '#ffffff', '#04241d'],
    ['--ok', '#18794e', '#4cc38a'], ['--warn', '#8a5a00', '#e0b25a'], ['--danger', '#c4372c', '#f07a6e'],
    ['--mark', '#fff1a8', '#5a4a12'], ['--danger-soft', '#fdecea', '#3a1f1c'], ['--code-bg', '#f3f4f6', '#202328'],
  ];
  for (const [k, l, d] of table) {
    assert.equal(light[k], l, `浅色 ${k}`);
    assert.equal(dark[k], d, `深色 ${k}`);
  }
  assert.equal(t.typography.reading_width, 680);
  assert.equal(t.typography.reading_line_height, 1.8);
});

test('三个预设浅深两套都通过对比度检查', () => {
  for (const b of PRESET_ORDER) {
    const t = resolveTheme({ personal: { schema: 1, id: b, name: b, base: b } });
    assert.deepEqual(contrastErrors(t).map((c) => `${c.mode} ${c.label} ${c.ratio}`), [], b);
  }
  // soft 的琥珀按钮必须配深色字
  const soft = resolveTheme({ personal: { schema: 1, id: 's', name: 's', base: 'soft' } });
  assert.ok(contrast(soft.colors.light.on_accent, '#000000') < contrast(soft.colors.light.on_accent, '#ffffff'), 'soft 按钮字应为深色');
});

// ---------- 叠加与派生 ----------

const site: Theme = { schema: 1, id: 'acme', name: 'Acme', base: 'crisp', colors: { light: { accent: '#c2410c' } }, density: 'compact' };

test('生效预设：个人 base > 站点 base > crisp', () => {
  assert.equal(effectiveBase({}), 'crisp');
  assert.equal(effectiveBase({ site: { ...site, base: 'paper' } }), 'paper');
  assert.equal(effectiveBase({ site, personal: { schema: 1, id: 'me', name: '我', base: 'soft' } }), 'soft');
});

test('站点模板叠加在同 base 的预设上，个人模板再覆盖', () => {
  const t = resolveTheme({ site });
  assert.equal(t.colors.light.accent, '#c2410c');
  assert.equal(t.density, 'compact');
  assert.equal(t.name, 'Acme');
  const me = resolveTheme({ site, personal: { schema: 1, id: 'me', name: '我的偏好', base: 'crisp', density: 'comfortable' } });
  assert.equal(me.colors.light.accent, '#c2410c', '个人没改的字段沿用站点');
  assert.equal(me.density, 'comfortable');
});

test('个人选了另一个预设时不叠加站点模板', () => {
  const t = resolveTheme({ site, personal: { schema: 1, id: 'me', name: '我', base: 'paper' } });
  assert.equal(t.base, 'paper');
  assert.equal(t.colors.light.accent, PRESETS.paper.colors.light.accent);
  assert.equal(t.density, 'comfortable');
});

test('只改 accent：预设里手调的 ink / on_accent / soft / hover 按新色重算，并满足对比度', () => {
  const t = resolveTheme({ site });
  const p = t.colors.light;
  assert.notEqual(p.accent_ink, PRESETS.crisp.colors.light.accent_ink);
  assert.notEqual(p.accent_soft, PRESETS.crisp.tokens.light.accent_soft);
  assert.equal(p.selected, p.accent_soft);
  assert.ok(contrast(p.on_accent, p.accent) >= 4.5);
  assert.ok(contrast(p.accent_ink, p.bg) >= 4.5);
  assert.ok(contrast(p.accent_ink, p.selected) >= 4.5);
  // 深色由浅色推导：同色系、在深色底上足够亮
  assert.notEqual(t.colors.dark.accent, PRESETS.crisp.colors.dark.accent);
  assert.ok(contrast(t.colors.dark.accent, t.colors.dark.bg) >= 7);
  assert.deepEqual(contrastErrors(t), []);
});

test('浅色琥珀强调色自动配深色按钮字', () => {
  const t = resolveTheme({ personal: { schema: 1, id: 'me', name: '我', base: 'crisp', colors: { light: { accent: '#f2b13c' } } } });
  assert.notEqual(t.colors.light.on_accent, '#ffffff');
  assert.ok(contrast(t.colors.light.on_accent, t.colors.light.accent) >= 4.5);
  // 琥珀与白底不到 3:1：只提示，不阻止保存；焦点环改用强调文字色
  const pair = checkContrast(t).filter((c) => c.mode === 'light' && c.fg === 'accent' && c.bg === 'bg');
  assert.equal(pair.find((c) => c.level === 'error')!.pass, true);
  const warn = pair.find((c) => c.level === 'warn')!;
  assert.equal(warn.pass, false);
  assert.equal(warn.level, 'warn');
  assert.equal(t.colors.light.focus, t.colors.light.accent_ink);
});

test('强调色几乎与背景相同时阻止保存，且不再重复提示', () => {
  const t = resolveTheme({ personal: { schema: 1, id: 'me', name: '我', base: 'crisp', colors: { light: { accent: '#eeeeee' } } } });
  const errs = contrastErrors(t);
  assert.ok(errs.some((c) => c.mode === 'light' && c.fg === 'accent' && c.bg === 'bg'));
  assert.ok(!contrastWarnings(checkContrast(t)).some((c) => c.mode === 'light' && c.fg === 'accent'));
});

test('值为 undefined 的键视为没写（与 JSON 序列化一致）', () => {
  const v = okOf({ ...minimal(), shape: undefined, density: undefined, typography: { reading_size: 16, reading_font: undefined } });
  assert.deepEqual(v, { ...minimal(), typography: { reading_size: 16 } });
});

test('改 bg 时 hover / code_bg 重算，surface 跟随 bg', () => {
  const t = resolveTheme({ personal: { schema: 1, id: 'me', name: '我', base: 'crisp', colors: { light: { bg: '#fffdf5' } } } });
  assert.equal(t.colors.light.surface, '#fffdf5');
  assert.equal(t.colors.light.hover, mix('#fffdf5', '#17191c', 0.075));
  assert.equal(t.colors.dark.bg, '#16181b', '没给深色时深色不变');
});

test('显式给出低对比的文字色会被检查出来', () => {
  const t = resolveTheme({ personal: { schema: 1, id: 'me', name: '我', base: 'crisp', colors: { light: { text_3: '#aaaaaa' }, dark: { on_accent: '#3cc0a5' } } } });
  const errs = contrastErrors(t);
  assert.ok(errs.some((e) => e.mode === 'light' && e.fg === 'text_3'));
  assert.ok(errs.some((e) => e.mode === 'dark' && e.fg === 'on_accent'));
});

test('deriveDarkAccent 保持色相', () => {
  const d = deriveDarkAccent('#0b7363', '#16181b');
  assert.ok(contrast(d, '#16181b') >= 7);
  assert.match(d, /^#[0-9a-f]{6}$/);
});

test('diffFromPreset 只保留与预设不同的字段，结果可通过校验', () => {
  const p = PRESETS.crisp;
  const d = diffFromPreset({ id: 'me', name: '我', base: 'crisp', colors: { light: { ...p.colors.light, accent: '#C2410C' } }, typography: { ...p.typography, reading_size: 17 }, shape: p.shape, density: p.density });
  assert.deepEqual(d, { schema: 1, id: 'me', name: '我', base: 'crisp', colors: { light: { accent: '#c2410c' } }, typography: { reading_size: 17 } });
  okOf(d);
});

// ---------- CSS ----------

test('CSS：浅色在 :root，深色跟随系统且可被 data-theme 强制', () => {
  const css = buildCss(resolveTheme());
  assert.match(css, /^:root \{[^}]*--bg: #ffffff;/m);
  assert.match(css, /@media \(prefers-color-scheme: dark\) \{\n {2}:root:not\(\[data-theme='light'\]\) \{[^}]*--bg: #16181b;/);
  assert.match(css, /:root\[data-theme='dark'\] \{[^}]*--bg: #16181b;/);
  assert.match(css, /color-scheme: dark;/);
  const strong = buildCss(resolveTheme(), { root: ':root:root' });
  assert.match(strong, /^:root:root \{/m);
  // 不允许把模板名字写进样式表
  const named = buildCss(resolveTheme({ personal: { schema: 1, id: 'x', name: '*/ </style><script>', base: 'crisp' } }));
  assert.ok(!named.includes('</style>'));
});

test('themeVars：圆角、密度、版心随模板变化', () => {
  const v = themeVars(resolveTheme({ personal: { schema: 1, id: 'x', name: 'x', base: 'crisp', shape: { radius: 'round' }, density: 'compact', typography: { reading_width: 760, reading_font: 'serif' } } }), 'light');
  assert.equal(v['--r-btn'], '999px');
  assert.equal(v['--row'], '28px');
  assert.equal(v['--read-width'], '760px');
  assert.match(v['--font-read'], /Songti SC/);
});
