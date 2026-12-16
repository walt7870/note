// 官网与下载页的多语言：每种语言一份语言文件（zh.mjs、en.mjs），页面代码只用键。
//
// - 值是可信的 HTML 片段（语言文件在仓库里），可以带 <b>、<kbd>、<code>、<a href="{guide}"> 等；
//   `{name}` 占位由调用方传入，传入的动态值由调用方负责转义。
// - 值可以是字符串，也可以是字符串数组（列表、步骤），两种语言的类型与数组长度必须一致。
// - 英文缺键时回退中文；中文缺键直接报错（页面代码写错了键）。
// - build.mjs 构建前调用 checkPacks()：中英键集合、类型、数组长度、占位符不一致即失败。
import zh from './zh.mjs';
import en, { releaseNotes as enReleaseNotes } from './en.mjs';

export const LANGS = ['zh', 'en'];
export const DEFAULT_LANG = 'zh';
/** <html lang>、hreflang、Intl 格式化用的 BCP 47 标签 */
export const LOCALE = { zh: 'zh-CN', en: 'en' };
const PACKS = { zh, en };

function fill(s, vars) {
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

/** 取当前语言的翻译函数：t(key, vars) 取字符串，t.list(key, vars) 取数组 */
export function makeT(lang) {
  const pack = PACKS[lang] || zh;
  const raw = (key) => {
    const v = pack[key] ?? zh[key];
    if (v == null) throw new Error(`缺少文案键 ${key}`);
    return v;
  };
  const t = (key, vars) => {
    const v = raw(key);
    if (typeof v !== 'string') throw new Error(`文案键 ${key} 是列表，请用 t.list`);
    return fill(v, vars);
  };
  t.list = (key, vars) => {
    const v = raw(key);
    if (!Array.isArray(v)) throw new Error(`文案键 ${key} 不是列表`);
    return v.map((s) => fill(s, vars));
  };
  /** 键是否存在（按版本号可选的文案用） */
  t.has = (key) => (pack[key] ?? zh[key]) != null;
  return t;
}

const holders = (v) => [...new Set([].concat(v).flatMap((s) => [...s.matchAll(/\{(\w+)\}/g)].map((x) => x[1])))].sort().join(',');

/** 中英语言文件一致性检查，返回问题列表（空数组表示一致） */
export function checkPacks() {
  const problems = [];
  const zk = new Set(Object.keys(zh));
  const ek = new Set(Object.keys(en));
  for (const k of zk) if (!ek.has(k)) problems.push(`en 缺少 ${k}`);
  for (const k of ek) if (!zk.has(k)) problems.push(`en 多出 ${k}（zh 没有）`);
  for (const k of zk) {
    if (!ek.has(k)) continue;
    const a = zh[k];
    const b = en[k];
    const ta = Array.isArray(a) ? 'list' : typeof a;
    const tb = Array.isArray(b) ? 'list' : typeof b;
    if (ta !== tb) problems.push(`${k}：类型不同（zh ${ta}，en ${tb}）`);
    else if (ta === 'list' && a.length !== b.length) problems.push(`${k}：列表长度不同（zh ${a.length}，en ${b.length}）`);
    else if (ta !== 'string' && ta !== 'list') problems.push(`${k}：值必须是字符串或字符串数组`);
    else if (holders(a) !== holders(b)) problems.push(`${k}：占位符不同（zh {${holders(a)}}，en {${holders(b)}}）`);
  }
  for (const [ver, notes] of Object.entries(enReleaseNotes)) {
    if (!/^\d+\.\d+\.\d+$/.test(ver) || !Array.isArray(notes) || !notes.every((s) => typeof s === 'string' && s)) {
      problems.push(`en.mjs releaseNotes['${ver}'] 格式不对`);
    }
  }
  return problems;
}

/**
 * 某个版本在当前语言下的更新说明。
 * 中文：manifest 的 notes。英文：manifest 的 notes_en → en.mjs 按版本号维护的 releaseNotes → 中文 notes。
 * 返回 { notes, lang }，lang 是实际使用的语言（回退中文时页面给列表标 lang="zh-CN"）。
 */
export function releaseNotesFor(r, lang) {
  const zhNotes = Array.isArray(r.notes) ? r.notes : [];
  if (lang === 'en') {
    if (Array.isArray(r.notes_en) && r.notes_en.length) return { notes: r.notes_en, lang: 'en' };
    if (Array.isArray(enReleaseNotes[r.version])) return { notes: enReleaseNotes[r.version], lang: 'en' };
  }
  return { notes: zhNotes, lang: 'zh' };
}

/** 发布日期：中文 2026-12-10（与以前一致）；英文 Dec 10, 2026。按 ISO 字符串里的日期（北京时间）显示，不受构建机时区影响 */
export function fmtDay(iso, lang) {
  const d = iso ? String(iso).slice(0, 10) : '';
  if (lang !== 'en' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  const [y, mo, da] = d.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, mo - 1, da)));
}

/** 文件大小：KB / MB，数字按语言格式化（中英目前都是 1.1 MB） */
export function fmtSize(b, lang) {
  if (!b) return '';
  const loc = LOCALE[lang] || LOCALE.zh;
  if (b < 1048576) return new Intl.NumberFormat(loc, { maximumFractionDigits: 0, useGrouping: false }).format(Math.max(1, Math.round(b / 1024))) + ' KB';
  return new Intl.NumberFormat(loc, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false }).format(b / 1048576) + ' MB';
}

export function fmtNum(n, lang) {
  return new Intl.NumberFormat(LOCALE[lang] || LOCALE.zh).format(n);
}
