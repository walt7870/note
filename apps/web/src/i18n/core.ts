// 语言选择与文案查找的纯逻辑（不依赖 DOM，node --test 直接测）。
// 全平台约定：显式选择（cookie nwc_lang / 客户端本地设置）> 浏览器语言 > 中文。

export const LANGS = ['zh', 'en'] as const;
export type Lang = (typeof LANGS)[number];
export const DEFAULT_LANG: Lang = 'zh';

/** 界面语言对应的 BCP 47 标签：<html lang>、Intl 格式化、Accept-Language 都用它。 */
export const LOCALE: Record<Lang, string> = { zh: 'zh-CN', en: 'en' };

export function asLang(v: unknown): Lang | null {
  return typeof v === 'string' && (LANGS as readonly string[]).includes(v) ? (v as Lang) : null;
}

/** 从 document.cookie 里取 nwc_lang。 */
export function langFromCookie(cookie: string): Lang | null {
  for (const part of cookie.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === 'nwc_lang') return asLang(decodeURIComponent(part.slice(i + 1).trim()));
  }
  return null;
}

/** 按浏览器语言偏好顺序取第一个支持的语言；没有支持的返回 null。 */
export function langFromNavigator(languages: readonly string[]): Lang | null {
  for (const raw of languages) {
    const l = raw.toLowerCase();
    if (l === 'zh' || l.startsWith('zh-')) return 'zh';
    if (l === 'en' || l.startsWith('en-')) return 'en';
  }
  return null;
}

export function detectLang(explicit: Array<string | null | undefined>, languages: readonly string[]): Lang {
  for (const e of explicit) {
    const l = asLang(e);
    if (l) return l;
  }
  return langFromNavigator(languages) ?? DEFAULT_LANG;
}

/** 写 cookie 用的字符串；只有在 niuwancheng.cn 下才带 Domain（本机、客户端里带了会被浏览器丢弃）。 */
export function langCookie(lang: Lang, hostname: string, secure: boolean): string {
  const domain = hostname === 'niuwancheng.cn' || hostname.endsWith('.niuwancheng.cn') ? '; Domain=.niuwancheng.cn' : '';
  return `nwc_lang=${lang}${domain}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? '; Secure' : ''}`;
}

export type Params = Record<string, string | number>;
export type Pack = Record<string, string>;

/**
 * 查找文案：当前语言 → 中文 → 键本身。`{name}` 占位替换。
 * 复数：params 里有数字 count 且当前语言的复数类别是 one 时，优先用 `<key>_one`（只有英文需要写）。
 */
export function translate(lang: Lang, packs: Record<Lang, Pack>, key: string, params?: Params): string {
  const pack = packs[lang];
  let msg: string | undefined;
  if (params && typeof params.count === 'number') {
    const cat = new Intl.PluralRules(LOCALE[lang]).select(params.count);
    if (cat === 'one') msg = pack[`${key}_one`];
  }
  msg ??= pack[key] ?? packs[DEFAULT_LANG][key] ?? key;
  if (!params) return msg;
  return msg.replace(/\{(\w+)\}/g, (m, name: string) => (name in params ? String(params[name]) : m));
}
