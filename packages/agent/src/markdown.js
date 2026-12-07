// 笔记 → Markdown（带 front matter）。字符串一律用 JSON 引号写入，保证是合法 YAML。

/** @param {any} v */
const q = (v) => JSON.stringify(v ?? '');

/**
 * @param {import('./client.js').Note} note
 * @param {{ spaceName?: string|null, exportedAt?: string }} [extra]
 */
export function noteToMarkdown(note, extra = {}) {
  const lines = ['---'];
  lines.push(`id: ${q(note.id)}`);
  lines.push(`title: ${q(note.title)}`);
  lines.push(`kind: ${q(note.kind)}`);
  lines.push(`status: ${q(note.status)}`);
  lines.push(`visibility: ${q(note.visibility)}`);
  lines.push(`tags: [${(note.tags || []).map(q).join(', ')}]`);
  if (note.space_id) lines.push(`space_id: ${q(note.space_id)}`);
  if (extra.spaceName) lines.push(`space: ${q(extra.spaceName)}`);
  const src = note.source;
  const app = src?.app ?? note.source_app;
  const url = src?.url ?? note.source_url;
  if (app || url) {
    lines.push('source:');
    if (app) lines.push(`  app: ${q(app)}`);
    if (url) lines.push(`  url: ${q(url)}`);
    if (src?.meta?.title) lines.push(`  title: ${q(src.meta.title)}`);
    if (src?.meta?.author) lines.push(`  author: ${q(src.meta.author)}`);
  }
  lines.push(`created_at: ${q(note.created_at)}`);
  lines.push(`updated_at: ${q(note.updated_at)}`);
  lines.push(`version: ${Number(note.version) || 0}`);
  if (note.usages?.length) {
    lines.push('usages:');
    for (const u of note.usages) lines.push(`  - { project: ${q(u.project)}, ref: ${q(u.ref)}, by: ${q(u.by)}, at: ${q(u.at)} }`);
  }
  lines.push(`exported_at: ${q(extra.exportedAt ?? new Date().toISOString())}`);
  lines.push('note_private: true  # 私人素材：引用到公开仓库时只提炼观点并改写，不照搬原文');
  lines.push('---', '');
  const body = note.body_md || '';
  if (body && !/^#\s/.test(body.trimStart())) lines.push(`# ${note.title}`, '');
  else if (!body) lines.push(`# ${note.title}`, '');
  lines.push(body);
  if (note.attachments?.length) {
    lines.push('', '## 附件', '');
    for (const a of note.attachments) lines.push(`- [${a.name}](${a.url})（${a.mime}，${a.size} 字节，链接带短期签名）`);
  }
  return lines.join('\n').replace(/\n*$/, '\n');
}

/**
 * 由标题生成文件名片段。
 * @param {string} title
 */
export function slugify(title) {
  const s = String(title || '')
    .normalize('NFKC')
    .replace(/[\\/:*?"<>|#^\[\]\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return [...s].slice(0, 40).join('') || 'note';
}

/** 去掉 snippet 中的 <mark> 标记，改用「」包裹命中词。 */
export function plainSnippet(s) {
  return String(s || '')
    .replace(/<mark>/g, '「')
    .replace(/<\/mark>/g, '」')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
