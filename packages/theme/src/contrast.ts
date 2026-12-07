// 对比度检查：浅深两套都检查。文字类组合低于 4.5:1 为错误（禁止保存），
// 强调色作为按钮底色与背景低于 3:1 只提示（按钮上有文字，WCAG 1.4.11 不强制）；
// 但低于 1.5:1 时按钮和选中态几乎与背景融为一体，按错误处理。
import { contrast } from './color.ts';
import { COLOR_MODES, type ColorMode, type Palette, type ResolvedTheme } from './types.ts';

export interface ContrastCheck {
  mode: ColorMode;
  label: string;
  fg: keyof Palette;
  bg: keyof Palette;
  fgColor: string;
  bgColor: string;
  ratio: number;
  min: number;
  level: 'error' | 'warn';
  pass: boolean;
}

const PAIRS: { label: string; fg: keyof Palette; bg: keyof Palette; min: number; level: 'error' | 'warn' }[] = [
  { label: '正文 / 主背景', fg: 'text', bg: 'bg', min: 4.5, level: 'error' },
  { label: '正文 / 侧栏', fg: 'text', bg: 'panel', min: 4.5, level: 'error' },
  { label: '正文 / 卡片与浮层', fg: 'text', bg: 'surface', min: 4.5, level: 'error' },
  { label: '次级文字 / 主背景', fg: 'text_2', bg: 'bg', min: 4.5, level: 'error' },
  { label: '次级文字 / 侧栏', fg: 'text_2', bg: 'panel', min: 4.5, level: 'error' },
  { label: '辅助文字 / 主背景', fg: 'text_3', bg: 'bg', min: 4.5, level: 'error' },
  { label: '辅助文字 / 侧栏', fg: 'text_3', bg: 'panel', min: 4.5, level: 'error' },
  { label: '按钮文字 / 强调色', fg: 'on_accent', bg: 'accent', min: 4.5, level: 'error' },
  { label: '强调文字 / 主背景', fg: 'accent_ink', bg: 'bg', min: 4.5, level: 'error' },
  { label: '强调文字 / 选中底', fg: 'accent_ink', bg: 'selected', min: 4.5, level: 'error' },
  { label: '正文 / 高亮底', fg: 'text', bg: 'mark', min: 4.5, level: 'error' },
  { label: '标签文字 / 标签底色', fg: 'accent_ink', bg: 'accent_soft', min: 4.5, level: 'error' },
  { label: '错误文字 / 错误底色', fg: 'danger', bg: 'danger_soft', min: 4.5, level: 'error' },
  { label: '焦点环 / 主背景', fg: 'focus', bg: 'bg', min: 3, level: 'warn' },
  { label: '强调色按钮 / 主背景', fg: 'accent', bg: 'bg', min: 1.5, level: 'error' },
  { label: '强调色按钮 / 主背景', fg: 'accent', bg: 'bg', min: 3, level: 'warn' },
];

export function checkContrast(t: ResolvedTheme): ContrastCheck[] {
  const out: ContrastCheck[] = [];
  for (const mode of COLOR_MODES) {
    const p = t.colors[mode];
    for (const pair of PAIRS) {
      const ratio = contrast(p[pair.fg], p[pair.bg]);
      out.push({
        mode,
        ...pair,
        fgColor: p[pair.fg],
        bgColor: p[pair.bg],
        ratio: Math.round(ratio * 100) / 100,
        pass: ratio >= pair.min,
      });
    }
  }
  return out;
}

/** 不达标的错误项（有任何一项就不能保存）。 */
/** 同一组合已有错误时不再重复提示。 */
export function contrastWarnings(checks: ContrastCheck[]): ContrastCheck[] {
  const failed = new Set(checks.filter((c) => !c.pass && c.level === 'error').map((c) => `${c.mode}:${c.fg}:${c.bg}`));
  return checks.filter((c) => !c.pass && c.level === 'warn' && !failed.has(`${c.mode}:${c.fg}:${c.bg}`));
}

export function contrastErrors(t: ResolvedTheme): ContrastCheck[] {
  return checkContrast(t).filter((c) => !c.pass && c.level === 'error');
}

export const MODE_LABEL: Record<ColorMode, string> = { light: '浅色', dark: '深色' };

/** 给用户看的一句解释。 */
export function explain(c: ContrastCheck): string {
  return `${MODE_LABEL[c.mode]}：${c.label} 对比度 ${c.ratio.toFixed(2)}:1，低于 ${c.min}:1`;
}
