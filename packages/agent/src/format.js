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

export const REQ_STATUS = { draft: '草稿', open: '待处理', doing: '进行中', done: '已完成', closed: '已关闭' };
export const REQ_PRIORITY = { low: '低', normal: '普通', high: '高', urgent: '紧急' };

/** 一条需求的列表摘要。 @param {import('./client.js').RequirementSummary} r */
export function formatRequirementSummary(r) {
  const meta = [REQ_STATUS[r.status] ?? r.status, `优先级:${REQ_PRIORITY[r.priority] ?? r.priority}`, r.mine ? '我写的' : `作者:${r.owner.name}`];
  if (r.attachment_count) meta.push(`附件 ${r.attachment_count}`);
  if (r.mine && r.shared && (r.shared.teams || r.shared.users)) {
    const parts = [];
    if (r.shared.teams) parts.push(`${r.shared.teams} 个团队`);
    if (r.shared.users) parts.push(`${r.shared.users} 人`);
    meta.push(`已分享给 ${parts.join('、')}`);
  }
  meta.push(`更新 ${shortTime(r.updated_at)}`);
  const lines = [`- ${r.title}  [${r.id}]`, `  ${meta.join(' · ')}`];
  if (r.excerpt) lines.push(`  ${truncate(r.excerpt.replace(/\s+/g, ' '), 120)}`);
  return lines.join('\n');
}

/** 需求元信息（不含正文）。 @param {import('./client.js').Requirement} r */
export function formatRequirementHeader(r) {
  const lines = [`# ${r.title}`, ''];
  lines.push(`- id：${r.id}`);
  lines.push(`- 状态：${REQ_STATUS[r.status] ?? r.status} · 优先级：${REQ_PRIORITY[r.priority] ?? r.priority}`);
  lines.push(`- 作者：${r.mine ? `${r.owner.name}（我）` : r.owner.name}`);
  if (r.mine && r.shares) {
    const t = r.shares.teams.map((x) => `团队「${x.name}」${x.active ? '' : '（已退出，暂不可见）'}`);
    const u = r.shares.users.map((x) => `${x.name}${x.active ? '' : '（已不在同一团队，暂不可见）'}`);
    lines.push(`- 分享给：${[...t, ...u].join('、') || '未分享（只有自己能看到）'}`);
  } else if (r.via) {
    const parts = r.via.teams.map((x) => `团队「${x.name}」`);
    if (r.via.direct) parts.push('直接分享给我');
    lines.push(`- 可见原因：${parts.join('、')}`);
  }
  lines.push(`- 创建：${shortTime(r.created_at)} · 更新：${shortTime(r.updated_at)} · 版本 ${r.version}`);
  if (r.attachments?.length) {
    lines.push(`- 附件（${r.attachments.length}）：`);
    for (const a of r.attachments) lines.push(`  - ${a.name}  [${a.id}]  ${a.mime || '未知类型'} · ${formatBytes(a.size ?? 0)}${a.text ? ' · 文本' : ''}`);
  }
  return lines.join('\n');
}

export const VAULT_KIND = { login: '登录', api_key: 'API 密钥', other: '其他' };
export const SHARE_TYPE = { req: '需求', vault: '密钥', note: '笔记', file: '文件' };

/** 一条密钥箱条目的列表摘要（只有元信息，从不含明文）。 @param {import('./client.js').VaultItem} v */
export function formatVaultSummary(v) {
  const meta = [VAULT_KIND[v.kind] ?? v.kind, v.mine ? '我的' : `来自:${v.owner.name}`];
  if (v.username) meta.push(`用户名:${v.username}`);
  if (v.url) meta.push(v.url);
  meta.push(v.has_secret ? '已存密码' : '未存密码');
  if (v.has_notes) meta.push('有备注');
  if (v.mine && v.shared && (v.shared.teams || v.shared.users || v.shared.links)) {
    const parts = [];
    if (v.shared.teams) parts.push(`${v.shared.teams} 个团队`);
    if (v.shared.users) parts.push(`${v.shared.users} 人`);
    if (v.shared.links) parts.push(`${v.shared.links} 个链接`);
    meta.push(`已分享给 ${parts.join('、')}`);
  }
  meta.push(`更新 ${shortTime(v.updated_at)}`);
  return [`- ${v.title}  [${v.id}]`, `  ${meta.join(' · ')}`].join('\n');
}

/** 密钥箱条目元信息（不含明文）。 @param {import('./client.js').VaultDetail} v */
export function formatVaultHeader(v) {
  const lines = [`# ${v.title}`, ''];
  lines.push(`- id：${v.id}`);
  lines.push(`- 类型：${VAULT_KIND[v.kind] ?? v.kind}`);
  if (v.url) lines.push(`- 网址：${v.url}`);
  if (v.username) lines.push(`- 用户名：${v.username}`);
  lines.push(`- 密码：${v.has_secret ? '已保存（明文需单独读取）' : '未保存'} · 备注：${v.has_notes ? '有（随明文一起读取）' : '无'}`);
  lines.push(`- 所有者：${v.mine ? `${v.owner.name}（我）` : v.owner.name}`);
  if (v.mine && v.shares) {
    const t = v.shares.teams.map((x) => `团队「${x.name}」${x.active ? '' : '（已退出，暂不可见）'}`);
    const u = v.shares.users.map((x) => `${x.name}${x.active ? '' : '（已不在同一团队，暂不可见）'}`);
    lines.push(`- 分享给：${[...t, ...u].join('、') || '未分享（只有自己能看到）'}`);
  } else if (v.via) {
    const parts = v.via.teams.map((x) => `团队「${x.name}」`);
    if (v.via.direct) parts.push('直接分享给我');
    lines.push(`- 可见原因：${parts.join('、')}`);
  }
  lines.push(`- 创建：${shortTime(v.created_at)} · 更新：${shortTime(v.updated_at)} · 版本 ${v.version}`);
  return lines.join('\n');
}

/** 一条「分享给我的」内容。 @param {import('./client.js').SharedItem} s */
export function formatSharedItem(s) {
  return `- [${SHARE_TYPE[s.type] ?? s.type}] ${s.title || '（无标题）'}  [${s.id}]  来自:${s.owner.name} · 更新 ${shortTime(s.updated_at)}`;
}

/** 只读查看时的「可见原因」。 @param {{ mine?: boolean, owner?: {name:string}, via?: {teams:{name:string}[], direct:boolean} }} v */
export function formatVia(v) {
  if (v.mine) return '自己的内容';
  const parts = (v.via?.teams ?? []).map((x) => `团队「${x.name}」`);
  if (v.via?.direct) parts.push('直接分享给我');
  return parts.join('、') || '分享给我';
}
