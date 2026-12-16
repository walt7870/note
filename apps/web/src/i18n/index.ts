// 界面文案与本地化格式。用法：t('common.save')、t('files.count', { count: 3 })。
// 语言在页面加载时确定一次；切换语言会写入选择并重新加载页面（模块级常量、已渲染的文案都随之更新）。
// 文案只写在语言包里（zh.ts 为准，en.ts 键集合与之一致；新增语言加一份文件并登记到 PACKS 与 core.ts 的 LANGS）。
import { Capacitor } from '@capacitor/core';
import { DEFAULT_LANG, LOCALE, detectLang, langCookie, langFromCookie, translate, type Lang, type Pack, type Params } from './core.ts';
import zh, { type Key } from './zh.ts';
import en from './en.ts';

export type { Lang, Key };
export { LANGS } from './core.ts';

const PACKS: Record<Lang, Pack> = { zh, en };
const KEY_LANG = 'note.lang';

/** 客户端（安卓壳、Windows 壳）里没有站点 cookie，只用本地设置。 */
export function isShell(): boolean {
  try {
    return Capacitor.isNativePlatform() || location.hostname === 'tauri.localhost' || '__TAURI_INTERNALS__' in window;
  } catch {
    return false;
  }
}

function readStored(): string | null {
  try {
    return localStorage.getItem(KEY_LANG);
  } catch {
    return null;
  }
}

function initialLang(): Lang {
  if (typeof window === 'undefined') return DEFAULT_LANG;
  const cookie = isShell() ? null : langFromCookie(document.cookie);
  return detectLang([cookie, readStored()], navigator.languages?.length ? navigator.languages : [navigator.language]);
}

export const lang: Lang = initialLang();
export const locale = LOCALE[lang];
/** 用户是否显式选过语言（没选过时跟随浏览器）。 */
export const langIsExplicit = typeof window !== 'undefined' && (!!(isShell() ? null : langFromCookie(document.cookie)) || !!readStored());

if (typeof document !== 'undefined') document.documentElement.lang = locale;

// Windows 壳：托盘菜单与窗口标题跟随界面语言（旧版壳没有这个命令，忽略失败）
try {
  const ti = (globalThis as { __TAURI_INTERNALS__?: { invoke: (cmd: string, args?: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__;
  ti?.invoke('set_ui_lang', { lang }).catch(() => {});
} catch {
  /* 非 Tauri 环境 */
}

export function t(key: Key, params?: Params): string {
  return translate(lang, PACKS, key, params);
}

/** 切换语言：网页写全站共用的 nwc_lang cookie（并记在本地），客户端只记在本地；然后重新加载。 */
export function setLang(next: Lang) {
  try {
    localStorage.setItem(KEY_LANG, next);
  } catch {
    /* 隐私模式等：只靠 cookie */
  }
  if (!isShell()) document.cookie = langCookie(next, location.hostname, location.protocol === 'https:');
  if (next !== lang) location.reload();
}

// ---- 格式化 ----
const pad = (n: number) => String(n).padStart(2, '0');

export function fmtNumber(n: number, opts?: Intl.NumberFormatOptions): string {
  return n.toLocaleString(locale, opts);
}

/** 文件大小：B / KB / MB / GB，数字按语言分组。 */
export function fmtBytes(n: number): string {
  if (n < 1024) return `${fmtNumber(n)} B`;
  if (n < 1024 * 1024) return `${fmtNumber(Math.round(n / 1024))} KB`;
  if (n < 1024 * 1024 * 1024) return `${fmtNumber(n / 1024 / 1024, { maximumFractionDigits: 1 })} MB`;
  return `${fmtNumber(n / 1024 / 1024 / 1024, { maximumFractionDigits: 2 })} GB`;
}

/** 日期：中文「2026年12月15日」，英文「Dec 15, 2026」；sameYear 时省略年份。 */
export function fmtDate(d: Date | string, opts: { year?: boolean } = {}): string {
  const date = typeof d === 'string' ? new Date(d) : d;
  return date.toLocaleDateString(locale, { year: opts.year === false ? undefined : 'numeric', month: lang === 'en' ? 'short' : 'long', day: 'numeric' });
}

/** 日期 + 时间，用于提示、详情。 */
export function fmtDateTime(d: Date | string): string {
  const date = typeof d === 'string' ? new Date(d) : d;
  return date.toLocaleString(locale, { year: 'numeric', month: lang === 'en' ? 'short' : 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** 列表里的相对时间：刚刚 / N 分钟前 / 今天 HH:mm / 昨天 HH:mm / 月日 / 年月日。 */
export function relTime(iso: string): string {
  const d = new Date(iso);
  const diff = (Date.now() - d.getTime()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (diff < 60) return t('time.justNow');
  if (diff < 3600) return rtf.format(-Math.floor(diff / 60), 'minute');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return t('time.todayAt', { time: hm });
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return t('time.yesterdayAt', { time: hm });
  return fmtDate(d, { year: d.getFullYear() !== today.getFullYear() });
}

/** 精确时间（机器可读格式，各语言一致）：2026-12-15 10:30。 */
export function fullTime(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 按语言连接列表：中文「A、B 和 C」，英文「A, B, and C」。 */
export function fmtList(items: string[]): string {
  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(items);
}
