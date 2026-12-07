// 文本工具：Markdown 转纯文本、摘要、标题推导、标签规范化。

/** 粗略把 Markdown 转成纯文本，用于摘要、检索片段与标题推导。 */
export function markdownToPlain(md: string): string {
  return md
    .replace(/```[^\n]*\n?/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, '')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_]/g, '$1$2');
}

export function collapseSpaces(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** 正文前 160 字纯文本。 */
export function makeExcerpt(md: string, max = 160): string {
  const plain = collapseSpaces(markdownToPlain(md));
  return Array.from(plain).slice(0, max).join('');
}

/** 取正文首个非空行作为标题，最多 60 字。 */
export function deriveTitle(md: string, max = 60): string {
  for (const line of md.split('\n')) {
    const plain = collapseSpaces(markdownToPlain(line));
    if (plain) return Array.from(plain).slice(0, max).join('');
  }
  return '';
}

export function truncate(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join('') : s;
}

/** 标签：去首尾空白、去重、去空，单个最长 64 字，最多 50 个。 */
export function normalizeTags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  for (const t of input) {
    if (typeof t !== 'string') continue;
    const v = truncate(t.trim(), 64);
    if (v && !out.includes(v)) out.push(v);
    if (out.length >= 50) break;
  }
  return out;
}
