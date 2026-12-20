// 人类可读输出（CLI 与 MCP 共用）。
import { plainSnippet } from './markdown.js';

/** @param {string} iso */
export function shortTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** @param {string} s @param {number} n */
export function truncate(s, n) {
  const chars = [...String(s || '')];
  return chars.length > n ? chars.slice(0, n).join('') + '…' : chars.join('');
}

const KIND = { memo: '速记', clip: '收藏', doc: '文档', folder: '目录' };
const STATUS = { inbox: '收件箱', filed: '已归类', archived: '已归档', trash: '回收站' };

/**
 * @param {import('./client.js').NoteSummary} n
 * @param {{ spaceNames?: Map<string,string>, snippetLen?: number }} [opts]
 */
export function formatSummary(n, opts = {}) {
  const meta = [KIND[n.kind] ?? n.kind, STATUS[n.status] ?? n.status];
  if (n.space_id && opts.spaceNames?.get(n.space_id)) meta.push(`知识库:${opts.spaceNames.get(n.space_id)}`);
  if (n.source_app) meta.push(`来源:${n.source_app}`);
  meta.push(shortTime(n.updated_at));
  const lines = [`- ${n.title || '（无标题）'}  [${n.id}]`, `  ${meta.join(' · ')}${n.tags?.length ? ' · #' + n.tags.join(' #') : ''}`];
  const text = n.snippet ? plainSnippet(n.snippet) : n.excerpt;
  if (text) lines.push(`  ${truncate(text.replace(/\s+/g, ' '), opts.snippetLen ?? 120)}`);
  return lines.join('\n');
}

/** @param {import('./client.js').TreeNode[]} nodes */
export function formatTree(nodes, depth = 0) {
  const out = [];
  for (const n of nodes) {
    out.push(`${'  '.repeat(depth)}${n.kind === 'folder' ? '▸' : '-'} ${n.title || '（无标题）'}  [${n.id}]`);
    if (n.children?.length) out.push(formatTree(n.children, depth + 1));
  }
  return out.join('\n');
}

/** @param {import('./client.js').Space[]} spaces */
export function formatSpaces(spaces) {
  if (!spaces.length) return '（还没有知识库）';
  return spaces
    .map((s) => `- ${s.icon ? s.icon + ' ' : ''}${s.name}  [${s.id}]  ${s.note_count} 篇${s.description ? ' · ' + truncate(s.description, 60) : ''}`)
    .join('\n');
}

/**
 * 笔记元信息（不含正文）。
 * @param {import('./client.js').Note} n
 * @param {{ spaceName?: string|null }} [opts]
 */
export function formatNoteHeader(n, opts = {}) {
  const lines = [`# ${n.title || '（无标题）'}`, ''];
  lines.push(`- id：${n.id}`);
  lines.push(`- 类型：${KIND[n.kind] ?? n.kind} · 状态：${STATUS[n.status] ?? n.status} · 可见性：${n.visibility}`);
  if (n.space_id) lines.push(`- 知识库：${opts.spaceName ? `${opts.spaceName}（${n.space_id}）` : n.space_id}`);
  if (n.tags?.length) lines.push(`- 标签：${n.tags.join('、')}`);
  const src = n.source;
  if (src || n.source_url) {
    const parts = [src?.app ?? n.source_app, src?.url ?? n.source_url].filter(Boolean);
    if (src?.meta?.title) parts.push(`「${src.meta.title}」`);
    if (src?.meta?.author) parts.push(`作者 ${src.meta.author}`);
    if (src?.enrich_status && src.enrich_status !== 'done' && src.enrich_status !== 'none') parts.push(`补全:${src.enrich_status}`);
    lines.push(`- 来源：${parts.join(' ')}`);
  }
  lines.push(`- 创建：${shortTime(n.created_at)} · 更新：${shortTime(n.updated_at)} · 版本 ${n.version}`);
  if (n.attachments?.length) {
    lines.push(`- 附件（${n.attachments.length}）：`);
    for (const a of n.attachments) lines.push(`  - ${a.name}（${a.mime}）${a.url}`);
  }
  for (const [label, links] of [['引用素材', n.materials], ['已汇总到', n.used_in]]) {
    if (!links?.length) continue;
    lines.push(`- ${label}（${links.length}）：`);
    for (const link of links) lines.push(`  - ${link.title} [${link.id}] · 采用素材版本 ${link.material_version}${link.outdated ? ' · 素材有更新' : ''}`);
  }
  if (n.usages?.length) {
    lines.push(`- 已被使用（${n.usages.length}）：`);
    for (const u of n.usages) lines.push(`  - ${u.project} · ${u.ref} · ${u.by} · ${shortTime(u.at)}`);
  }
  return lines.join('\n');
}

/** @param {number} n */
export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

/** 一行文件摘要：`名称  [id]  类型 · 大小 · 状态`。 @param {import('./client.js').FileItem} f */
export function formatFile(f) {
  if (f.kind === 'folder') return `📁 ${f.name}/  [${f.id}]`;
  const bits = [f.mime || '未知类型', formatBytes(f.size ?? 0)];
  if (f.status === 'importing') {
    const p = f.progress;
    bits.push(`转存中${p && p.received ? `（${formatBytes(p.received)}${p.total ? ` / ${formatBytes(p.total)}` : ''}）` : ''}`);
  } else if (f.status === 'failed') bits.push(`转存失败：${f.error ?? '未知原因'}`);
  if (f.source_url) bits.push(`来源 ${f.source_url}`);
  bits.push(`更新于 ${f.updated_at.slice(0, 10)}`);
  return `${f.name}  [${f.id}]  ${bits.join(' · ')}`;
}
