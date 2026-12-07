// 主题模板的类型。字段与 docs/API.md「主题模板（v1）」一一对应。

export const BASES = ['crisp', 'paper', 'soft'] as const;
export const COLOR_MODES = ['light', 'dark'] as const;
/** 模板允许覆盖的颜色键（白名单，顺序即规范化输出顺序）。 */
export const COLOR_KEYS = [
  'accent', 'accent_ink', 'on_accent', 'bg', 'panel', 'surface', 'line', 'text', 'text_2', 'text_3', 'selected', 'mark',
] as const;
export const UI_FONTS = ['system-sans', 'system-serif', 'rounded'] as const;
export const READING_FONTS = ['sans', 'serif'] as const;
export const RADII = ['sharp', 'default', 'round'] as const;
export const DENSITIES = ['compact', 'comfortable'] as const;
export const TYPOGRAPHY_KEYS = ['ui_font', 'reading_font', 'reading_size', 'reading_line_height', 'reading_width'] as const;

export type Base = (typeof BASES)[number];
export type ColorMode = (typeof COLOR_MODES)[number];
export type ColorKey = (typeof COLOR_KEYS)[number];
export type UiFont = (typeof UI_FONTS)[number];
export type ReadingFont = (typeof READING_FONTS)[number];
export type Radius = (typeof RADII)[number];
export type Density = (typeof DENSITIES)[number];

export type ColorSet = Partial<Record<ColorKey, string>>;

export interface Typography {
  ui_font: UiFont;
  reading_font: ReadingFont;
  reading_size: number;
  reading_line_height: number;
  reading_width: number;
}

/** 站点模板、个人模板：服务端存储和传输的格式。 */
export interface Theme {
  schema: 1;
  id: string;
  name: string;
  base: Base;
  colors?: Partial<Record<ColorMode, ColorSet>>;
  typography?: Partial<Typography>;
  shape?: { radius?: Radius };
  density?: Density;
}

/**
 * 仅内置预设可用的扩展变量（模板白名单之外的细节色）。站点和个人模板里出现 `tokens` 会被拒绝。
 * 上层模板改了 accent 或 bg/text 时，相关扩展变量会丢弃并重新推导，见 resolve.ts。
 */
export const TOKEN_KEYS = [
  'surface_2', 'hover', 'line_strong', 'accent_hover', 'accent_soft', 'focus',
  'ok', 'warn', 'danger', 'danger_soft', 'code_bg', 'code_num',
] as const;
export type TokenKey = (typeof TOKEN_KEYS)[number];

export interface Preset extends Theme {
  base: Base;
  colors: Record<ColorMode, Required<ColorSet>>;
  typography: Typography;
  shape: { radius: Radius };
  density: Density;
  tokens: Record<ColorMode, Partial<Record<TokenKey, string>>>;
}

/** 解析后的完整调色板：所有 CSS 颜色变量。 */
export interface Palette {
  bg: string;
  panel: string;
  surface: string;
  surface_2: string;
  hover: string;
  selected: string;
  line: string;
  line_strong: string;
  text: string;
  text_2: string;
  text_3: string;
  accent: string;
  accent_hover: string;
  accent_soft: string;
  accent_ink: string;
  on_accent: string;
  focus: string;
  ok: string;
  warn: string;
  danger: string;
  danger_soft: string;
  mark: string;
  code_bg: string;
  code_num: string;
}

export interface ResolvedTheme {
  id: string;
  name: string;
  base: Base;
  colors: Record<ColorMode, Palette>;
  typography: Typography;
  radius: Radius;
  density: Density;
}
