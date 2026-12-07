// 由解析后的主题生成 CSS 变量。
// - themeVars(t, mode)：某一模式的全部变量（对象），用于局部套用（预设卡片、示例文档预览）。
// - buildCss(t)：整站样式表。`:root` 放浅色，深色按 prefers-color-scheme 与 <html data-theme> 切换：
//     data-theme="light" 强制浅色，data-theme="dark" 强制深色，没有该属性时跟随系统。
import { alpha, mix } from './color.ts';
import type { ColorMode, Density, Palette, Radius, ResolvedTheme, Typography } from './types.ts';

export const FONT_SANS =
  "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Source Han Sans SC', 'HarmonyOS Sans SC', 'Segoe UI', Roboto, sans-serif";
export const FONT_SERIF =
  "'Songti SC', 'STSong', 'Noto Serif CJK SC', 'Source Han Serif SC', 'Noto Serif SC', 'SimSun', Georgia, serif";
export const FONT_ROUNDED = `ui-rounded, 'SF Pro Rounded', ${FONT_SANS}`;
export const FONT_MONO = "ui-monospace, 'SF Mono', Menlo, Consolas, 'Noto Sans Mono CJK SC', monospace";

const RADIUS: Record<Radius, [number, number, number, number, string]> = {
  //          标签 按钮/输入 卡片/代码 对话框/登录卡  按钮
  sharp: [2, 4, 6, 8, '4px'],
  default: [4, 6, 8, 10, '6px'],
  round: [8, 10, 14, 18, '999px'],
};

const DENSITY: Record<Density, { row: number; ctl: number; ui: number; pad: number }> = {
  compact: { row: 28, ctl: 28, ui: 13, pad: 12 },
  comfortable: { row: 32, ctl: 32, ui: 14, pad: 16 },
};

function typeVars(ty: Typography): Record<string, string> {
  const s = ty.reading_size;
  return {
    '--font-ui': ty.ui_font === 'system-serif' ? FONT_SERIF : ty.ui_font === 'rounded' ? FONT_ROUNDED : FONT_SANS,
    '--font-read': ty.reading_font === 'serif' ? FONT_SERIF : ty.ui_font === 'rounded' ? FONT_ROUNDED : FONT_SANS,
    '--mono': FONT_MONO,
    '--read-size': `${s}px`,
    '--read-lh': String(ty.reading_line_height),
    '--read-width': `${ty.reading_width}px`,
    '--read-h1': `${Math.round(s * 1.87)}px`,
    '--read-h2': `${Math.round(s * 1.3)}px`,
    '--read-h3': `${Math.round(s * 1.12)}px`,
    '--read-weight-h': ty.reading_font === 'serif' ? '700' : '600',
  };
}

/** 与模式无关的变量：字体、字号、圆角、密度。 */
export function baseVars(t: ResolvedTheme): Record<string, string> {
  const [rs, rm, rl, rx, rb] = RADIUS[t.radius];
  const d = DENSITY[t.density];
  return {
    ...typeVars(t.typography),
    '--fs-xs': '12px',
    '--fs-s': `${d.ui - 1}px`,
    '--fs-m': `${d.ui}px`,
    '--fs-l': '17px',
    '--fs-xl': '22px',
    '--lh-ui': '1.45',
    '--r-s': `${rs}px`,
    '--r-m': `${rm}px`,
    '--r-l': `${rl}px`,
    '--r-xl': `${rx}px`,
    '--r-btn': rb,
    '--row': `${d.row}px`,
    '--ctl': `${d.ctl}px`,
    '--pad': `${d.pad}px`,
    // 圆润风格：主内容区浮在侧栏底色上（画布 + 卡片两层），其余风格靠 1px 细线分区
    '--shell-inset': t.radius === 'round' ? '8px' : '0px',
    '--shell-radius': t.radius === 'round' ? `${rx}px` : '0px',
    '--shell-shadow': t.radius === 'round' ? 'var(--shadow-pane)' : 'none',
    '--shell-line': t.radius === 'round' ? 'transparent' : 'var(--line)',
    '--fast': '120ms',
    '--ease': 'cubic-bezier(.2, 0, 0, 1)',
  };
}

const kebab = (k: string) => '--' + k.replace(/_/g, '-');

/** 某一模式的颜色变量，含由调色板派生的半透明值。 */
export function colorVars(p: Palette, mode: ColorMode): Record<string, string> {
  const dark = mode === 'dark';
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(p)) out[kebab(k)] = v;
  return {
    ...out,
    '--ok-soft': mix(p.bg, p.ok, dark ? 0.16 : 0.1),
    '--warn-soft': mix(p.bg, p.warn, dark ? 0.16 : 0.1),
    '--grid': alpha(p.text, dark ? 0.045 : 0.055),
    '--ring': `0 0 0 1px ${p.focus}, 0 0 0 4px ${alpha(p.focus, dark ? 0.22 : 0.16)}`,
    '--ring-danger': `0 0 0 1px ${p.danger}, 0 0 0 4px ${alpha(p.danger, dark ? 0.2 : 0.14)}`,
    '--glow': alpha(p.focus, dark ? 0.22 : 0.16),
    '--shadow-pop': dark
      ? '0 8px 24px rgba(0, 0, 0, .45), 0 0 0 1px rgba(255, 255, 255, .06)'
      : `0 8px 24px ${alpha(p.text, 0.12)}, 0 0 0 1px ${alpha(p.text, 0.06)}`,
    '--shadow-card': dark
      ? '0 0 0 1px rgba(255, 255, 255, .02), 0 16px 40px -12px rgba(0, 0, 0, .6)'
      : `0 1px 2px ${alpha(p.text, 0.04)}, 0 12px 32px -12px ${alpha(p.text, 0.12)}`,
    '--shadow-pane': dark ? '0 0 0 1px rgba(255, 255, 255, .05)' : `0 1px 2px ${alpha(p.text, 0.05)}, 0 2px 8px ${alpha(p.text, 0.04)}`,
    '--scrim': dark ? 'rgba(0, 0, 0, .6)' : alpha(p.text, 0.32),
    '--skeleton': mix(p.bg, p.text, dark ? 0.08 : 0.06),
    '--on-accent-soft': alpha(p.on_accent, 0.16),
    'color-scheme': mode,
  };
}

/** 一个模式下的全部变量（局部套用用）。 */
export function themeVars(t: ResolvedTheme, mode: ColorMode): Record<string, string> {
  return { ...baseVars(t), ...colorVars(t.colors[mode], mode) };
}

const block = (sel: string, vars: Record<string, string>) =>
  `${sel} {\n${Object.entries(vars)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join('\n')}\n}`;

export interface CssOptions {
  /** 根选择器，默认 `:root`。运行时覆盖用 `:root:root` 提高优先级，与样式表顺序无关。 */
  root?: string;
}

export function buildCss(t: ResolvedTheme, opts: CssOptions = {}): string {
  const root = opts.root ?? ':root';
  const dark = colorVars(t.colors.dark, 'dark');
  return [
    `/* 主题变量（基于预设 ${t.base}），由 packages/theme 生成 */`,
    block(root, { ...baseVars(t), ...colorVars(t.colors.light, 'light') }),
    `@media (prefers-color-scheme: dark) {\n${block(`${root}:not([data-theme='light'])`, dark).replace(/^/gm, '  ')}\n}`,
    block(`${root}[data-theme='dark']`, dark),
    '',
  ].join('\n');
}
