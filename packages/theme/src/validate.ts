// 模板校验与规范化，规则与服务端 apps/server/src/theme.rs 一致：
// 白名单字段、类型与范围、颜色统一小写、键顺序固定、空的可选对象省略。错误带字段路径。
import {
  BASES, COLOR_KEYS, COLOR_MODES, DENSITIES, RADII, READING_FONTS, TOKEN_KEYS, TYPOGRAPHY_KEYS, UI_FONTS,
  type Preset, type Theme,
} from './types.ts';

export const MAX_THEME_BYTES = 16 * 1024;

export interface ThemeError {
  /** 字段路径，如 `colors.light.accent`；整体问题为空字符串。 */
  path: string;
  message: string;
}

export type ValidateResult<T = Theme> = { ok: true; value: T } | { ok: false; errors: ThemeError[] };

const TOP_KEYS = ['schema', 'id', 'name', 'base', 'colors', 'typography', 'shape', 'density'];
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;

function typeName(v: unknown): string {
  if (v === null) return 'null';
  if (v === undefined) return '未定义';
  if (Array.isArray(v)) return '数组';
  switch (typeof v) {
    case 'boolean':
      return '布尔值';
    case 'number':
      return '数字';
    case 'string':
      return '字符串';
    default:
      return '对象';
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

class Ctx {
  errors: ThemeError[] = [];
  err(path: string, message: string) {
    this.errors.push({ path, message });
  }
  /** 取对象并检查未知字段；不是对象时记错误并返回 null。 */
  obj(v: unknown, path: string, allowed: readonly string[]): Record<string, unknown> | null {
    const label = path || '模板';
    if (!isObj(v)) {
      this.err(path, `${label} 必须是对象（实际为${typeName(v)}）`);
      return null;
    }
    for (const k of Object.keys(v)) {
      if (!allowed.includes(k)) {
        const full = path ? `${path}.${k}` : k;
        this.err(full, `未知字段 ${full}（允许的字段：${allowed.join(', ')}）`);
      }
    }
    return v;
  }
  enumOf<T extends string>(v: unknown, path: string, list: readonly T[]): T | undefined {
    if (typeof v === 'string' && (list as readonly string[]).includes(v)) return v as T;
    this.err(path, `${path} 必须是 ${list.join(' / ')} 之一`);
    return undefined;
  }
  intRange(v: unknown, path: string, min: number, max: number): number | undefined {
    if (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max) return v;
    this.err(path, `${path} 必须是 ${min}–${max} 之间的整数`);
    return undefined;
  }
  numRange(v: unknown, path: string, min: number, max: number): number | undefined {
    if (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max) return v;
    this.err(path, `${path} 必须是 ${min}–${max} 之间的数字`);
    return undefined;
  }
  color(v: unknown, path: string): string | undefined {
    if (typeof v === 'string' && COLOR_RE.test(v)) return v.toLowerCase();
    this.err(path, `${path} 必须是 #rrggbb 格式的颜色`);
    return undefined;
  }
}

function validateInto(v: unknown, c: Ctx, allowTokens: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const o = c.obj(v, '', allowTokens ? [...TOP_KEYS, 'tokens'] : TOP_KEYS);
  if (!o) return out;

  if (!('schema' in o)) c.err('schema', '缺少字段 schema');
  else if (o.schema === 1) out.schema = 1;
  else c.err('schema', 'schema 必须为 1');

  if (!('id' in o)) c.err('id', '缺少字段 id');
  else if (typeof o.id === 'string' && ID_RE.test(o.id)) out.id = o.id;
  else c.err('id', 'id 只能由小写字母、数字、连字符组成，以字母或数字开头，1–40 字符');

  if (!('name' in o)) c.err('name', '缺少字段 name');
  else if (typeof o.name !== 'string') c.err('name', 'name 必须是字符串');
  else {
    const name = o.name.trim();
    const n = [...name].length;
    if (n === 0 || n > 40) c.err('name', 'name 必须为 1–40 个字符（不含首尾空白）');
    else if (CONTROL_RE.test(name)) c.err('name', 'name 不能包含控制字符');
    else out.name = name;
  }

  if (!('base' in o)) c.err('base', '缺少字段 base');
  else {
    const b = c.enumOf(o.base, 'base', BASES);
    if (b) out.base = b;
  }

  if ('colors' in o) {
    const co = c.obj(o.colors, 'colors', COLOR_MODES);
    if (co) {
      const colors: Record<string, Record<string, string>> = {};
      for (const mode of COLOR_MODES) {
        if (!(mode in co)) continue;
        const path = `colors.${mode}`;
        const mo = c.obj(co[mode], path, COLOR_KEYS);
        if (!mo) continue;
        const m: Record<string, string> = {};
        for (const key of COLOR_KEYS) {
          if (!(key in mo)) continue;
          const col = c.color(mo[key], `${path}.${key}`);
          if (col) m[key] = col;
        }
        if (Object.keys(m).length) colors[mode] = m;
      }
      if (Object.keys(colors).length) out.colors = colors;
    }
  }

  if ('typography' in o) {
    const to = c.obj(o.typography, 'typography', TYPOGRAPHY_KEYS);
    if (to) {
      const ty: Record<string, unknown> = {};
      if ('ui_font' in to) ty.ui_font = c.enumOf(to.ui_font, 'typography.ui_font', UI_FONTS);
      if ('reading_font' in to) ty.reading_font = c.enumOf(to.reading_font, 'typography.reading_font', READING_FONTS);
      if ('reading_size' in to) ty.reading_size = c.intRange(to.reading_size, 'typography.reading_size', 14, 20);
      if ('reading_line_height' in to) ty.reading_line_height = c.numRange(to.reading_line_height, 'typography.reading_line_height', 1.5, 2.0);
      if ('reading_width' in to) ty.reading_width = c.intRange(to.reading_width, 'typography.reading_width', 560, 860);
      for (const k of Object.keys(ty)) if (ty[k] === undefined) delete ty[k];
      if (Object.keys(ty).length) out.typography = ty;
    }
  }

  if ('shape' in o) {
    const so = c.obj(o.shape, 'shape', ['radius']);
    if (so && 'radius' in so) {
      const r = c.enumOf(so.radius, 'shape.radius', RADII);
      if (r) out.shape = { radius: r };
    }
  }

  if ('density' in o) {
    const d = c.enumOf(o.density, 'density', DENSITIES);
    if (d) out.density = d;
  }

  if (allowTokens && 'tokens' in o) {
    const tk = c.obj(o.tokens, 'tokens', COLOR_MODES);
    if (tk) {
      const tokens: Record<string, Record<string, string>> = {};
      for (const mode of COLOR_MODES) {
        const mo = c.obj(tk[mode] ?? {}, `tokens.${mode}`, TOKEN_KEYS);
        const m: Record<string, string> = {};
        for (const key of TOKEN_KEYS) {
          if (mo && key in mo) {
            const col = c.color(mo[key], `tokens.${mode}.${key}`);
            if (col) m[key] = col;
          }
        }
        tokens[mode] = m;
      }
      out.tokens = tokens;
    }
  }
  return out;
}

/** 校验站点或个人模板（已解析的 JSON 值）。通过时返回规范化后的新对象。 */
/** 值为 undefined 的键按「没写」处理：与 JSON.stringify 后发给服务端的内容一致。 */
function dropUndefined(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(dropUndefined);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, dropUndefined(x)]));
  return v;
}

export function validateTheme(v: unknown): ValidateResult<Theme> {
  const c = new Ctx();
  const out = validateInto(dropUndefined(v), c, false);
  return c.errors.length ? { ok: false, errors: c.errors } : { ok: true, value: out as unknown as Theme };
}

/** 校验原始 JSON 文本：先查大小（按 UTF-8 字节），再解析，再校验。允许开头的 BOM。 */
export function parseTheme(text: string): ValidateResult<Theme> {
  if (utf8Bytes(text) > MAX_THEME_BYTES) return { ok: false, errors: [{ path: '', message: `主题模板不能超过 ${MAX_THEME_BYTES / 1024} KB` }] };
  let v: unknown;
  try {
    v = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    return { ok: false, errors: [{ path: '', message: '请求体不是合法的 JSON' }] };
  }
  return validateTheme(v);
}

/** 内置预设：同样的规则，另外允许 `tokens`，并要求颜色与排版字段齐全。 */
export function validatePreset(v: unknown): ValidateResult<Preset> {
  const c = new Ctx();
  const out = validateInto(v, c, true) as Partial<Preset>;
  if (!c.errors.length) {
    for (const mode of COLOR_MODES) {
      for (const key of COLOR_KEYS) if (!out.colors?.[mode]?.[key]) c.err(`colors.${mode}.${key}`, `预设缺少 colors.${mode}.${key}`);
    }
    for (const key of TYPOGRAPHY_KEYS) if (out.typography?.[key] === undefined) c.err(`typography.${key}`, `预设缺少 typography.${key}`);
    if (!out.shape?.radius) c.err('shape.radius', '预设缺少 shape.radius');
    if (!out.density) c.err('density', '预设缺少 density');
    if (out.base !== out.id) c.err('base', '预设的 base 必须等于自己的 id');
  }
  return c.errors.length ? { ok: false, errors: c.errors } : { ok: true, value: out as Preset };
}

export function utf8Bytes(s: string): number {
  return new TextEncoder().encode(s).length;
}

/** 规范化后的 JSON 文本（发给服务端或导出）。 */
export function serializeTheme(t: Theme): string {
  return JSON.stringify(t, null, 2);
}
