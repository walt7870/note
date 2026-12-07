// 中文友好的分词：中日韩连续字符切成重叠二元组，拉丁词转小写。
// 索引与查询使用同一个 tokenize 函数，写入 FTS5 的是空格分隔的词元文本，
// FTS5 本身用 unicode61 分词器按空格切开即可。

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const WORD = /[\p{L}\p{N}\p{M}]+/gu;
const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]+/gu;

export interface Token {
  text: string;
  cjk: boolean;
}

/**
 * 把文本切成「片段」：每个片段要么是一段连续的中日韩字符，要么是一个拉丁/数字词。
 * 已做 NFKC 规范化（全角转半角）和小写化。
 */
export function segments(input: string): Token[] {
  const text = input.normalize('NFKC').toLowerCase();
  const out: Token[] = [];
  for (const m of text.matchAll(WORD)) {
    const word = m[0];
    let last = 0;
    for (const r of word.matchAll(CJK_RUN)) {
      const idx = r.index ?? 0;
      if (idx > last) out.push({ text: word.slice(last, idx), cjk: false });
      out.push({ text: r[0], cjk: true });
      last = idx + r[0].length;
    }
    if (last < word.length) out.push({ text: word.slice(last), cjk: false });
  }
  return out.filter((t) => t.text.length > 0);
}

/**
 * 分词。
 * - mode='index'：中日韩连续字符输出全部重叠二元组，并额外输出每个单字（便于单字查询命中）；
 * - mode='query'：长度 ≥2 的中日韩片段只输出二元组（精确），单字片段输出单字。
 * 拉丁词在两种模式下都原样输出（已小写）。
 */
export function tokenize(input: string, mode: 'index' | 'query' = 'index'): Token[] {
  const out: Token[] = [];
  for (const seg of segments(input)) {
    if (!seg.cjk) {
      out.push(seg);
      continue;
    }
    const chars = Array.from(seg.text);
    if (chars.length === 1) {
      out.push({ text: chars[0], cjk: true });
      continue;
    }
    for (let i = 0; i < chars.length - 1; i++) out.push({ text: chars[i] + chars[i + 1], cjk: true });
    if (mode === 'index') for (const c of chars) out.push({ text: c, cjk: true });
  }
  return out;
}

/** 生成写入 FTS 的空格分隔文本。 */
export function toIndexText(input: string): string {
  return tokenize(input, 'index')
    .map((t) => t.text)
    .join(' ');
}

/**
 * 把用户查询转成 FTS5 MATCH 表达式：每个词元加引号，用 AND 连接；
 * 拉丁词做前缀匹配（"cach" 能命中 cache）。查询无有效词元时返回 null。
 */
export function toFtsQuery(q: string): string | null {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const t of tokenize(q, 'query')) {
    const key = (t.cjk ? 'c:' : 'l:') + t.text;
    if (seen.has(key)) continue;
    seen.add(key);
    const quoted = '"' + t.text.replace(/"/g, '""') + '"';
    parts.push(t.cjk ? quoted : quoted + '*');
  }
  return parts.length ? parts.join(' AND ') : null;
}

/** 高亮用的词：查询里的原始片段，以及中日韩片段的二元组（片段整体未出现时也能标出局部）。 */
export function highlightTerms(q: string): string[] {
  const terms = new Set<string>();
  for (const seg of segments(q)) {
    terms.add(seg.text);
    if (seg.cjk) {
      const chars = Array.from(seg.text);
      for (let i = 0; i < chars.length - 1; i++) terms.add(chars[i] + chars[i + 1]);
    }
  }
  // 长词优先，便于合并区间时保留更完整的匹配
  return [...terms].sort((a, b) => b.length - a.length);
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function findRanges(text: string, terms: string[]): [number, number][] {
  const lower = text.toLowerCase();
  // toLowerCase 改变长度时（极少见）退回原文匹配，避免偏移错位
  const hay = lower.length === text.length ? lower : text;
  const ranges: [number, number][] = [];
  for (const term of terms) {
    if (!term) continue;
    let from = 0;
    while (true) {
      const idx = hay.indexOf(term, from);
      if (idx < 0) break;
      ranges.push([idx, idx + term.length]);
      from = idx + term.length;
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

/**
 * 在原文中定位查询词并生成带 <mark> 的片段（其余文本已做 HTML 转义）。
 * 依次尝试 candidates 中的文本，取第一个有命中的；都没命中时返回第一个非空文本的开头。
 */
export function makeSnippet(q: string, candidates: string[], width = 100): string {
  const terms = highlightTerms(q);
  // 选命中词最全的候选文本（按命中词总长度计），并列时取靠前的
  let best: { text: string; ranges: [number, number][]; score: number } | null = null;
  for (const text of candidates) {
    if (!text) continue;
    const ranges = findRanges(text, terms);
    if (!ranges.length) continue;
    const lower = text.toLowerCase();
    let score = 0;
    for (const t of terms) if (lower.includes(t)) score += t.length;
    if (!best || score > best.score) best = { text, ranges, score };
  }
  if (best) {
    const { text, ranges } = best;
    const lead = 30;
    let start = Math.max(0, ranges[0][0] - lead);
    const end = Math.min(text.length, start + width);
    if (end - start < width) start = Math.max(0, end - width);
    let out = start > 0 ? '…' : '';
    let pos = start;
    for (const [a, b] of ranges) {
      if (b <= start) continue;
      if (a >= end) break;
      const s = Math.max(a, start);
      const e = Math.min(b, end);
      out += escapeHtml(text.slice(pos, s)) + '<mark>' + escapeHtml(text.slice(s, e)) + '</mark>';
      pos = e;
    }
    out += escapeHtml(text.slice(pos, end));
    if (end < text.length) out += '…';
    return out;
  }
  const first = candidates.find((t) => t);
  if (!first) return '';
  return escapeHtml(first.slice(0, width)) + (first.length > width ? '…' : '');
}

export function isCjkChar(c: string): boolean {
  return CJK.test(c);
}
