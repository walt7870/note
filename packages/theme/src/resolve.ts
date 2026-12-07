// 三层叠加（预设 ← 站点 ← 个人）与派生色推导。
//
// 叠加规则：
// 1. 生效的预设 = 个人模板的 base，没有个人模板时用站点模板的 base，都没有时用 crisp。
// 2. 站点模板只在它的 base 与生效预设相同时叠加。个人选了另一个预设，等于不用站点的外观
//    （否则站点给 crisp 调的底色会盖到 paper 上）。
// 3. 某层改了某模式的 accent 而没给 accent_ink / on_accent / selected 时，这几项和预设里手调的
//    accent_hover / accent_soft / focus 一并丢弃，按新 accent 重新推导；改了 bg 或 text 时，
//    hover / surface_2 / code_bg / line_strong 重新推导；改了 line 时 line_strong 重新推导。
// 4. 某层只给了 light.accent 没给 dark.accent 时，深色强调色由浅色强调色推导。
import { adjustForContrast, contrast, fromHsl, mix, toHsl } from './color.ts';
import { PRESETS } from './presets.ts';
import {
  COLOR_MODES, type Base, type ColorMode, type ColorSet, type Palette, type Preset, type ResolvedTheme, type Theme,
} from './types.ts';

type Acc = Record<ColorMode, Partial<Palette>>;

const ACCENT_DEPENDENTS: (keyof Palette)[] = ['accent_ink', 'on_accent', 'selected', 'accent_hover', 'accent_soft', 'focus'];
const SURFACE_DEPENDENTS: (keyof Palette)[] = ['hover', 'surface_2', 'code_bg', 'line_strong'];

/** 由浅色强调色推导深色模式下的强调色：保持色相，降低饱和，提高亮度直到在深色底上足够醒目。 */
export function deriveDarkAccent(lightAccent: string, darkBg: string): string {
  const hsl = toHsl(lightAccent);
  const s = Math.min(hsl.s, 0.6);
  for (let l = Math.max(hsl.l, 0.45); l <= 0.86; l += 0.01) {
    const c = fromHsl({ h: hsl.h, s, l });
    if (contrast(c, darkBg) >= 7) return c;
  }
  return fromHsl({ h: hsl.h, s, l: 0.86 });
}

function presetAcc(p: Preset): Acc {
  const acc = {} as Acc;
  for (const mode of COLOR_MODES) acc[mode] = { ...p.tokens[mode], ...p.colors[mode] } as Partial<Palette>;
  return acc;
}

function applyColors(acc: Acc, colors: Theme['colors']) {
  if (!colors) return;
  for (const mode of COLOR_MODES) {
    const given: ColorSet = colors[mode] ?? {};
    const cur = acc[mode];
    if (given.accent) for (const k of ACCENT_DEPENDENTS) if (!(k in given)) delete cur[k];
    if (given.bg || given.text) {
      for (const k of SURFACE_DEPENDENTS) delete cur[k];
      // crisp 一类预设里 surface 与 bg 相同：只改 bg 时 surface 跟着走
      if (given.bg && !given.surface && cur.surface === cur.bg) cur.surface = given.bg;
    }
    if (given.line) delete cur.line_strong;
    Object.assign(cur, given);
  }
  if (colors.light?.accent && !colors.dark?.accent) {
    for (const k of ACCENT_DEPENDENTS) delete acc.dark[k];
    acc.dark.accent = deriveDarkAccent(colors.light.accent, acc.dark.bg!);
  }
}

/** 补齐所有没有显式给出的派生色。 */
function finish(p: Partial<Palette>, mode: ColorMode): Palette {
  const dark = mode === 'dark';
  const bg = p.bg!;
  const text = p.text!;
  const accent = p.accent!;
  const ink = dark ? '#ffffff' : '#000000';
  const hover = p.hover ?? mix(bg, text, dark ? 0.09 : 0.075);
  const surface_2 = p.surface_2 ?? mix(bg, text, dark ? 0.06 : 0.055);
  const line_strong = p.line_strong ?? mix(p.line!, text, dark ? 0.1 : 0.12);
  const accent_soft = p.accent_soft ?? mix(bg, accent, dark ? 0.2 : 0.11);
  const selected = p.selected ?? accent_soft;
  const accent_hover = p.accent_hover ?? mix(accent, ink, 0.15);
  const accent_ink = p.accent_ink ?? adjustForContrast(accent, dark ? '#ffffff' : '#000000', [bg, p.panel!, selected], 4.5);
  const on_accent =
    p.on_accent ??
    (contrast('#ffffff', accent) >= 4.5 ? '#ffffff' : adjustForContrast(mix(accent, '#000000', 0.7), '#000000', [accent], 4.5));
  const focus = p.focus ?? (contrast(accent, bg) >= 3 ? accent : accent_ink);
  const warn = p.warn ?? (dark ? '#e0b25a' : '#8a5a00');
  const danger = p.danger ?? (dark ? '#f07a6e' : '#c4372c');
  return {
    bg,
    panel: p.panel!,
    surface: p.surface ?? bg,
    surface_2,
    hover,
    selected,
    line: p.line!,
    line_strong,
    text,
    text_2: p.text_2!,
    text_3: p.text_3!,
    accent,
    accent_hover,
    accent_soft,
    accent_ink,
    on_accent,
    focus,
    ok: p.ok ?? (dark ? '#4cc38a' : '#18794e'),
    warn,
    danger,
    danger_soft: p.danger_soft ?? mix(bg, danger, dark ? 0.18 : 0.1),
    mark: p.mark!,
    code_bg: p.code_bg ?? mix(bg, text, dark ? 0.04 : 0.045),
    code_num: p.code_num ?? warn,
  };
}

export interface Layers {
  site?: Theme | null;
  personal?: Theme | null;
}

/** 本次生效的预设 id。 */
export function effectiveBase({ site, personal }: Layers): Base {
  return personal?.base ?? site?.base ?? 'crisp';
}

/** 站点模板是否参与叠加。 */
export function siteApplies({ site, personal }: Layers): boolean {
  return !!site && site.base === effectiveBase({ site, personal });
}

export function resolveTheme(layers: Layers = {}): ResolvedTheme {
  const base = effectiveBase(layers);
  const preset = PRESETS[base];
  const acc = presetAcc(preset);
  const typography = { ...preset.typography };
  let radius = preset.shape.radius;
  let density = preset.density;
  let id: string = preset.id;
  let name = preset.name;
  const stack = [siteApplies(layers) ? layers.site : null, layers.personal].filter((t): t is Theme => !!t);
  for (const t of stack) {
    applyColors(acc, t.colors);
    Object.assign(typography, t.typography ?? {});
    radius = t.shape?.radius ?? radius;
    density = t.density ?? density;
    id = t.id;
    name = t.name;
  }
  return {
    id,
    name,
    base,
    colors: { light: finish(acc.light, 'light'), dark: finish(acc.dark, 'dark') },
    typography,
    radius,
    density,
  };
}

/**
 * 把「完整外观」压缩成相对某个预设的最小模板：只保留与预设不同的字段。
 * 外观设置页保存个人偏好、设为站点默认、导出时使用。
 */
export function diffFromPreset(full: Omit<Theme, 'schema'> & { schema?: 1 }, base: Base = full.base): Theme {
  const p = PRESETS[base];
  const out: Theme = { schema: 1, id: full.id, name: full.name, base };
  const colors: Theme['colors'] = {};
  for (const mode of COLOR_MODES) {
    const given = full.colors?.[mode] ?? {};
    const m: ColorSet = {};
    for (const [k, v] of Object.entries(given) as [keyof ColorSet, string][]) {
      if (v && v.toLowerCase() !== p.colors[mode][k]) m[k] = v.toLowerCase();
    }
    if (Object.keys(m).length) colors[mode] = m;
  }
  if (Object.keys(colors).length) out.colors = colors;
  const ty: Theme['typography'] = {};
  for (const [k, v] of Object.entries(full.typography ?? {}) as [keyof Preset['typography'], never][]) {
    if (v !== undefined && v !== p.typography[k]) ty[k] = v;
  }
  if (Object.keys(ty).length) out.typography = ty;
  if (full.shape?.radius && full.shape.radius !== p.shape.radius) out.shape = { radius: full.shape.radius };
  if (full.density && full.density !== p.density) out.density = full.density;
  return out;
}
