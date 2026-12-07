// 数据访问层：笔记、知识库、标签、来源、使用登记与全文索引。
// 所有写操作在事务内完成，并同步维护 notes_fts。
import type { DB } from './db.ts';
import { tx, nowIso } from './db.ts';
import { ulid } from './ulid.ts';
import { badRequest, notFound, conflict } from './errors.ts';
import { toIndexText, toFtsQuery, makeSnippet } from './tokenize.ts';
import { makeExcerpt, deriveTitle, normalizeTags, truncate, markdownToPlain, collapseSpaces } from './text.ts';
import type {
  App,
  AttachmentInfo,
  EnrichStatus,
  Kind,
  Note,
  NoteSummary,
  Source,
  SourceMeta,
  Space,
  Status,
  TreeNode,
  Usage,
  Visibility,
} from './types.ts';
import { APPS, KINDS, STATUSES, VISIBILITIES, isOneOf } from './types.ts';

interface NoteRow {
  seq: number;
  id: string;
  kind: Kind;
  title: string;
  title_auto: number;
  body_md: string;
  excerpt: string;
  status: Status;
  visibility: Visibility;
  space_id: string | null;
  parent_id: string | null;
  sort_order: number;
  client_id: string | null;
  created_at: string;
  updated_at: string;
  version: number;
  source_app?: App | null;
  source_url?: string | null;
}

interface SourceRow {
  note_id: string;
  app: App;
  url: string | null;
  original_url: string | null;
  raw_payload: string | null;
  meta: string | null;
  enrich_status: EnrichStatus;
  enrich_error: string | null;
  device: string | null;
}

export interface SourceInput {
  app: App;
  url?: string | null;
  original_url?: string | null;
  raw_payload?: string | null;
  device?: string | null;
  meta?: SourceMeta | null;
  enrich_status?: EnrichStatus;
}

export interface CreateNoteInput {
  kind: Kind;
  title?: string;
  /** 为 true 时即使给了 title 也视为系统推导（来源补全成功后可覆盖）。 */
  title_auto?: boolean;
  body_md?: string;
  tags?: string[];
  status?: Status;
  visibility?: Visibility;
  space_id?: string | null;
  parent_id?: string | null;
  sort_order?: number;
  source?: SourceInput | null;
  client_id?: string | null;
}

export interface ListParams {
  q?: string;
  kind?: string[];
  status?: string[];
  tags?: string[];
  space_id?: string; // 'none' 表示未归入知识库
  parent_id?: string; // 'none' 表示顶层
  app?: string;
  since?: string;
  limit?: number;
  cursor?: string;
}

export interface StoreOptions {
  /** 为附件生成带签名的访问地址。 */
  attachmentUrl: (id: string) => string;
}

const SUMMARY_COLS = `n.seq, n.id, n.kind, n.title, n.title_auto, n.body_md, n.excerpt, n.status, n.visibility,
  n.space_id, n.parent_id, n.sort_order, n.client_id, n.created_at, n.updated_at, n.version,
  s.app AS source_app, s.url AS source_url`;

function encodeCursor(v: unknown): string {
  return Buffer.from(JSON.stringify(v)).toString('base64url');
}

function decodeCursor(c: string): unknown {
  try {
    return JSON.parse(Buffer.from(c, 'base64url').toString('utf8'));
  } catch {
    throw badRequest('cursor 无效');
  }
}

function parseMeta(raw: string | null): SourceMeta | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SourceMeta;
  } catch {
    return null;
  }
}

export function validateIso(v: string, field: string): string {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw badRequest(`${field} 不是有效时间`);
  return d.toISOString();
}

export class Store {
  db: DB;
  opts: StoreOptions;

  constructor(db: DB, opts: StoreOptions) {
    this.db = db;
    this.opts = opts;
  }

  // ---------- 读取 ----------

  private row(id: string): NoteRow | undefined {
    return this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as NoteRow | undefined;
  }

  private tagsFor(ids: string[]): Map<string, string[]> {
    const map = new Map<string, string[]>();
    if (!ids.length) return map;
    const rows = this.db
      .prepare(`SELECT note_id, tag FROM note_tags WHERE note_id IN (${ids.map(() => '?').join(',')}) ORDER BY rowid`)
      .all(...ids) as { note_id: string; tag: string }[];
    for (const r of rows) {
      const list = map.get(r.note_id) ?? [];
      list.push(r.tag);
      map.set(r.note_id, list);
    }
    return map;
  }

  private toSummary(r: NoteRow, tags: string[]): NoteSummary {
    return {
      id: r.id,
      kind: r.kind,
      title: r.title,
      excerpt: r.excerpt,
      status: r.status,
      visibility: r.visibility,
      tags,
      space_id: r.space_id,
      parent_id: r.parent_id,
      sort_order: r.sort_order,
      source_app: r.source_app ?? null,
      source_url: r.source_url ?? null,
      created_at: r.created_at,
      updated_at: r.updated_at,
      version: r.version,
    };
  }

  getSourceRow(id: string): SourceRow | undefined {
    return this.db.prepare('SELECT * FROM sources WHERE note_id = ?').get(id) as SourceRow | undefined;
  }

  getNote(id: string): Note | null {
    const r = this.db
      .prepare(`SELECT ${SUMMARY_COLS} FROM notes n LEFT JOIN sources s ON s.note_id = n.id WHERE n.id = ?`)
      .get(id) as NoteRow | undefined;
    if (!r) return null;
    const tags = this.tagsFor([id]).get(id) ?? [];
    const s = this.getSourceRow(id);
    const source: Source | null = s
      ? {
          app: s.app,
          url: s.url,
          original_url: s.original_url,
          raw_payload: s.raw_payload,
          meta: parseMeta(s.meta),
          enrich_status: s.enrich_status,
          device: s.device,
        }
      : null;
    const attachments = (
      this.db
        .prepare('SELECT id, mime, name, size FROM attachments WHERE note_id = ? ORDER BY created_at, id')
        .all(id) as { id: string; mime: string; name: string; size: number }[]
    ).map((a): AttachmentInfo => ({ id: a.id, url: this.opts.attachmentUrl(a.id), mime: a.mime, name: a.name, size: a.size }));
    const usages = (
      this.db.prepare('SELECT project, ref, by_name, at FROM usages WHERE note_id = ? ORDER BY at, id').all(id) as {
        project: string;
        ref: string;
        by_name: string;
        at: string;
      }[]
    ).map((u): Usage => ({ project: u.project, ref: u.ref, by: u.by_name, at: u.at }));
    return { ...this.toSummary(r, tags), body_md: r.body_md, source, attachments, usages };
  }

  mustGetNote(id: string): Note {
    const n = this.getNote(id);
    if (!n) throw notFound('笔记不存在');
    return n;
  }

  findByClientId(clientId: string): Note | null {
    const r = this.db.prepare('SELECT id FROM notes WHERE client_id = ?').get(clientId) as { id: string } | undefined;
    return r ? this.getNote(r.id) : null;
  }

  listNotes(p: ListParams): { items: NoteSummary[]; next_cursor: string | null } {
    const limit = Math.min(100, Math.max(1, Math.floor(p.limit ?? 30)));
    const where: string[] = [];
    const args: (string | number)[] = [];

    if (p.kind?.length) {
      for (const k of p.kind) if (!isOneOf(KINDS, k)) throw badRequest(`kind 无效：${k}`);
      where.push(`n.kind IN (${p.kind.map(() => '?').join(',')})`);
      args.push(...p.kind);
    }
    if (p.status?.length) {
      for (const s of p.status) if (!isOneOf(STATUSES, s)) throw badRequest(`status 无效：${s}`);
      where.push(`n.status IN (${p.status.map(() => '?').join(',')})`);
      args.push(...p.status);
    } else {
      where.push(`n.status != 'trash'`);
    }
    for (const t of p.tags ?? []) {
      where.push('EXISTS (SELECT 1 FROM note_tags t WHERE t.note_id = n.id AND t.tag = ?)');
      args.push(t);
    }
    if (p.space_id) {
      if (p.space_id === 'none') where.push('n.space_id IS NULL');
      else {
        where.push('n.space_id = ?');
        args.push(p.space_id);
      }
    }
    if (p.parent_id) {
      if (p.parent_id === 'none') where.push('n.parent_id IS NULL');
      else {
        where.push('n.parent_id = ?');
        args.push(p.parent_id);
      }
    }
    if (p.app) {
      if (!isOneOf(APPS, p.app)) throw badRequest(`app 无效：${p.app}`);
      where.push('s.app = ?');
      args.push(p.app);
    }
    if (p.since) {
      where.push('n.updated_at >= ?');
      args.push(validateIso(p.since, 'since'));
    }

    const q = p.q?.trim();
    if (q) {
      const match = toFtsQuery(q);
      if (!match) return { items: [], next_cursor: null };
      let offset = 0;
      if (p.cursor) {
        const c = decodeCursor(p.cursor) as { o?: unknown };
        if (typeof c?.o !== 'number' || c.o < 0) throw badRequest('cursor 无效');
        offset = Math.floor(c.o);
      }
      const sql = `SELECT ${SUMMARY_COLS}, bm25(notes_fts, 8.0, 1.0, 3.0) AS rank
        FROM notes_fts JOIN notes n ON n.seq = notes_fts.rowid
        LEFT JOIN sources s ON s.note_id = n.id
        WHERE notes_fts MATCH ? ${where.length ? 'AND ' + where.join(' AND ') : ''}
        ORDER BY rank, n.updated_at DESC, n.id DESC
        LIMIT ? OFFSET ?`;
      const rows = this.db.prepare(sql).all(match, ...args, limit + 1, offset) as unknown as (NoteRow & { rank: number })[];
      const page = rows.slice(0, limit);
      const tags = this.tagsFor(page.map((r) => r.id));
      const metas = this.metaFor(page.map((r) => r.id));
      const items = page.map((r) => {
        const m = metas.get(r.id);
        const body = collapseSpaces(markdownToPlain(r.body_md));
        return {
          ...this.toSummary(r, tags.get(r.id) ?? []),
          snippet: makeSnippet(q, [body, r.title, m?.description ?? '', m?.title ?? '', (tags.get(r.id) ?? []).join(' ')]),
        };
      });
      return { items, next_cursor: rows.length > limit ? encodeCursor({ o: offset + limit }) : null };
    }

    if (p.cursor) {
      const c = decodeCursor(p.cursor) as unknown[];
      if (!Array.isArray(c) || typeof c[0] !== 'string' || typeof c[1] !== 'string') throw badRequest('cursor 无效');
      where.push('(n.updated_at < ? OR (n.updated_at = ? AND n.id < ?))');
      args.push(c[0], c[0], c[1]);
    }
    const sql = `SELECT ${SUMMARY_COLS} FROM notes n LEFT JOIN sources s ON s.note_id = n.id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY n.updated_at DESC, n.id DESC LIMIT ?`;
    const rows = this.db.prepare(sql).all(...args, limit + 1) as unknown as NoteRow[];
    const page = rows.slice(0, limit);
    const tags = this.tagsFor(page.map((r) => r.id));
    const last = page[page.length - 1];
    return {
      items: page.map((r) => this.toSummary(r, tags.get(r.id) ?? [])),
      next_cursor: rows.length > limit && last ? encodeCursor([last.updated_at, last.id]) : null,
    };
  }

  private metaFor(ids: string[]): Map<string, SourceMeta> {
    const map = new Map<string, SourceMeta>();
    if (!ids.length) return map;
    const rows = this.db
      .prepare(`SELECT note_id, meta FROM sources WHERE note_id IN (${ids.map(() => '?').join(',')})`)
      .all(...ids) as { note_id: string; meta: string | null }[];
    for (const r of rows) {
      const m = parseMeta(r.meta);
      if (m) map.set(r.note_id, m);
    }
    return map;
  }

  // ---------- 全文索引 ----------

  reindex(id: string): void {
    const r = this.row(id);
    if (!r) return;
    const tags = this.tagsFor([id]).get(id) ?? [];
    const s = this.getSourceRow(id);
    const m = parseMeta(s?.meta ?? null);
    const extra = [tags.join(' '), m?.title, m?.description, m?.author, m?.site].filter(Boolean).join(' ');
    this.db.prepare('DELETE FROM notes_fts WHERE rowid = ?').run(r.seq);
    this.db
      .prepare('INSERT INTO notes_fts (rowid, title, body, extra) VALUES (?, ?, ?, ?)')
      .run(r.seq, toIndexText(r.title), toIndexText(markdownToPlain(r.body_md)), toIndexText(extra));
  }

  rebuildIndex(): number {
    return tx(this.db, () => {
      this.db.exec('DELETE FROM notes_fts');
      const ids = this.db.prepare('SELECT id FROM notes').all() as { id: string }[];
      for (const { id } of ids) this.reindex(id);
      return ids.length;
    });
  }

  // ---------- 写入 ----------

  private setTags(id: string, tags: string[]): void {
    this.db.prepare('DELETE FROM note_tags WHERE note_id = ?').run(id);
    const ins = this.db.prepare('INSERT OR IGNORE INTO note_tags (note_id, tag) VALUES (?, ?)');
    for (const t of tags) ins.run(id, t);
  }

  private nextSortOrder(spaceId: string | null, parentId: string | null): number {
    const r = this.db
      .prepare('SELECT MAX(sort_order) AS m FROM notes WHERE space_id IS ? AND parent_id IS ?')
      .get(spaceId, parentId) as { m: number | null };
    return (r.m ?? 0) + 1;
  }

  private checkPlacement(spaceId: string | null, parentId: string | null): void {
    if (spaceId && !this.getSpaceRow(spaceId)) throw badRequest('space_id 对应的知识库不存在', 'invalid_space');
    if (parentId) {
      const parent = this.row(parentId);
      if (!parent) throw badRequest('parent_id 对应的节点不存在', 'invalid_parent');
      if (!spaceId) throw badRequest('指定 parent_id 时必须同时指定 space_id', 'invalid_parent');
      if (parent.space_id !== spaceId) throw badRequest('父节点不在该知识库中', 'invalid_parent');
    }
  }

  /** 新建笔记。client_id 已存在时返回已有笔记（created=false）。 */
  createNote(input: CreateNoteInput): { note: Note; created: boolean } {
    return tx(this.db, () => {
      if (input.client_id) {
        const existing = this.findByClientId(input.client_id);
        if (existing) return { note: existing, created: false };
      }
      const now = nowIso();
      const id = ulid();
      const body = input.body_md ?? '';
      let title = truncate((input.title ?? '').trim(), 200);
      let titleAuto = input.title_auto ? 1 : 0;
      if (!title) {
        title = deriveTitle(body);
        titleAuto = 1;
        if (!title && input.kind === 'folder') title = '未命名目录';
      }
      let spaceId = input.space_id ?? null;
      const parentId = input.parent_id ?? null;
      if (parentId && !spaceId) spaceId = this.row(parentId)?.space_id ?? null;
      this.checkPlacement(spaceId, parentId);
      // 默认 inbox（按 API.md）；目录节点不是内容，默认 filed，不会出现在收件箱
      const status: Status = input.status ?? (input.kind === 'folder' ? 'filed' : 'inbox');
      const sortOrder = input.sort_order ?? this.nextSortOrder(spaceId, parentId);
      this.db
        .prepare(
          `INSERT INTO notes (id, kind, title, title_auto, body_md, excerpt, status, visibility, space_id, parent_id,
            sort_order, client_id, created_at, updated_at, version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .run(
          id,
          input.kind,
          title,
          titleAuto,
          body,
          makeExcerpt(body),
          status,
          input.visibility ?? 'private',
          spaceId,
          parentId,
          sortOrder,
          input.client_id ?? null,
          now,
          now,
        );
      this.setTags(id, input.tags ?? []);
      if (input.source) {
        const s = input.source;
        this.db
          .prepare(
            `INSERT INTO sources (note_id, app, url, original_url, raw_payload, meta, enrich_status, device)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            s.app,
            s.url ?? null,
            s.original_url ?? null,
            s.raw_payload ?? null,
            s.meta ? JSON.stringify(s.meta) : null,
            s.enrich_status ?? 'none',
            s.device ?? null,
          );
      }
      this.reindex(id);
      return { note: this.mustGetNote(id), created: true };
    });
  }

  patchNote(
    id: string,
    patch: { version: number; title?: string; body_md?: string; tags?: string[]; status?: Status; visibility?: Visibility; kind?: Kind },
  ): Note {
    return tx(this.db, () => {
      const r = this.row(id);
      if (!r) throw notFound('笔记不存在');
      if (r.version !== patch.version) {
        throw conflict('版本冲突：笔记已被其他端修改', { current: this.mustGetNote(id) }, 'version_conflict');
      }
      const body = patch.body_md ?? r.body_md;
      let title = r.title;
      let titleAuto = r.title_auto;
      if (patch.title !== undefined) {
        title = truncate(patch.title.trim(), 200);
        titleAuto = 0;
        if (!title) {
          title = deriveTitle(body);
          titleAuto = 1;
        }
      } else if (r.title_auto && patch.body_md !== undefined && r.title === deriveTitle(r.body_md)) {
        // 标题确实是从旧正文首行推导的，正文变了就跟着更新（分享、补全得到的标题不受影响）
        const derived = deriveTitle(body);
        if (derived) title = derived;
      }
      this.db
        .prepare(
          `UPDATE notes SET title = ?, title_auto = ?, body_md = ?, excerpt = ?, status = ?, visibility = ?, kind = ?,
             updated_at = ?, version = version + 1 WHERE id = ?`,
        )
        .run(
          title,
          titleAuto,
          body,
          makeExcerpt(body),
          patch.status ?? r.status,
          patch.visibility ?? r.visibility,
          patch.kind ?? r.kind,
          nowIso(),
          id,
        );
      if (patch.tags) this.setTags(id, patch.tags);
      this.reindex(id);
      return this.mustGetNote(id);
    });
  }

  trashNote(id: string): Note {
    return tx(this.db, () => {
      if (!this.row(id)) throw notFound('笔记不存在');
      this.db
        .prepare(`UPDATE notes SET status = 'trash', updated_at = ?, version = version + 1 WHERE id = ?`)
        .run(nowIso(), id);
      return this.mustGetNote(id);
    });
  }

  /** 彻底删除。子节点挂到被删节点的父节点下。返回不再被引用的附件 sha256，供调用方清理文件。 */
  purgeNote(id: string): string[] {
    return tx(this.db, () => {
      const r = this.row(id);
      if (!r) throw notFound('笔记不存在');
      const now = nowIso();
      this.db
        .prepare('UPDATE notes SET parent_id = ?, updated_at = ?, version = version + 1 WHERE parent_id = ?')
        .run(r.parent_id, now, id);
      const shas = (this.db.prepare('SELECT DISTINCT sha256 FROM attachments WHERE note_id = ?').all(id) as { sha256: string }[]).map(
        (x) => x.sha256,
      );
      this.db.prepare('DELETE FROM attachments WHERE note_id = ?').run(id);
      this.db.prepare('DELETE FROM notes_fts WHERE rowid = ?').run(r.seq);
      this.db.prepare('DELETE FROM notes WHERE id = ?').run(id);
      return shas.filter((sha) => !this.db.prepare('SELECT 1 FROM attachments WHERE sha256 = ? LIMIT 1').get(sha));
    });
  }

  moveNote(id: string, input: { space_id: string | null; parent_id: string | null; sort_order?: number }): Note {
    return tx(this.db, () => {
      const r = this.row(id);
      if (!r) throw notFound('笔记不存在');
      const spaceId = input.space_id;
      const parentId = input.parent_id;
      this.checkPlacement(spaceId, parentId);
      if (parentId) {
        // 防成环：从新父节点向上走，不能遇到自己
        let cur: string | null = parentId;
        const seen = new Set<string>();
        while (cur) {
          if (cur === id) throw badRequest('不能移动到自身或其子节点下', 'move_cycle');
          if (seen.has(cur)) break;
          seen.add(cur);
          cur = (this.db.prepare('SELECT parent_id FROM notes WHERE id = ?').get(cur) as { parent_id: string | null } | undefined)
            ?.parent_id ?? null;
        }
      }
      const now = nowIso();
      const sortOrder = input.sort_order ?? this.nextSortOrder(spaceId, parentId);
      const status = spaceId && r.status === 'inbox' ? 'filed' : r.status;
      this.db
        .prepare(
          'UPDATE notes SET space_id = ?, parent_id = ?, sort_order = ?, status = ?, updated_at = ?, version = version + 1 WHERE id = ?',
        )
        .run(spaceId, parentId, sortOrder, status, now, id);
      if (spaceId !== r.space_id) {
        // 子孙节点随之进入新知识库
        this.db
          .prepare(
            `WITH RECURSIVE d(id) AS (SELECT id FROM notes WHERE parent_id = ? UNION SELECT n.id FROM notes n JOIN d ON n.parent_id = d.id)
             UPDATE notes SET space_id = ?, updated_at = ?, version = version + 1 WHERE id IN (SELECT id FROM d)`,
          )
          .run(id, spaceId, now);
      }
      return this.mustGetNote(id);
    });
  }

  addUsage(id: string, u: { project: string; ref: string; by: string }): Usage {
    return tx(this.db, () => {
      if (!this.row(id)) throw notFound('笔记不存在');
      const at = nowIso();
      this.db
        .prepare('INSERT INTO usages (id, note_id, project, ref, by_name, at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(ulid(), id, u.project, u.ref, u.by, at);
      return { project: u.project, ref: u.ref, by: u.by, at };
    });
  }

  /** 来源补全的状态与结果写回。title 仅在标题为系统推导时覆盖。 */
  setEnrichStatus(id: string, status: EnrichStatus, error?: string): void {
    this.db.prepare('UPDATE sources SET enrich_status = ?, enrich_error = ? WHERE note_id = ?').run(status, error ?? null, id);
  }

  applyEnrichResult(id: string, result: { url: string | null; meta: SourceMeta }): void {
    tx(this.db, () => {
      const r = this.row(id);
      if (!r) return;
      const s = this.getSourceRow(id);
      if (!s) return;
      const meta = { ...(parseMeta(s.meta) ?? {}), ...result.meta };
      this.db
        .prepare(`UPDATE sources SET url = COALESCE(?, url), meta = ?, enrich_status = 'done', enrich_error = NULL WHERE note_id = ?`)
        .run(result.url, JSON.stringify(meta), id);
      const newTitle = r.title_auto && meta.title ? truncate(meta.title.trim(), 200) : r.title;
      this.db
        .prepare('UPDATE notes SET title = ?, title_auto = ?, updated_at = ?, version = version + 1 WHERE id = ?')
        .run(newTitle, newTitle !== r.title ? 0 : r.title_auto, nowIso(), id);
      this.reindex(id);
    });
  }

  pendingEnrichIds(): string[] {
    return (this.db.prepare(`SELECT note_id FROM sources WHERE enrich_status = 'pending'`).all() as { note_id: string }[]).map(
      (r) => r.note_id,
    );
  }

  // ---------- 知识库 ----------

  private getSpaceRow(id: string) {
    return this.db.prepare('SELECT * FROM spaces WHERE id = ?').get(id) as Omit<Space, 'note_count'> | undefined;
  }

  listSpaces(): Space[] {
    return this.db
      .prepare(
        `SELECT sp.*, (SELECT COUNT(*) FROM notes n WHERE n.space_id = sp.id AND n.status != 'trash' AND n.kind != 'folder') AS note_count
         FROM spaces sp ORDER BY sp.sort_order, sp.created_at`,
      )
      .all() as unknown as Space[];
  }

  getSpace(id: string): Space {
    const s = this.listSpaces().find((x) => x.id === id);
    if (!s) throw notFound('知识库不存在');
    return s;
  }

  findSpaceByName(name: string): Space | null {
    return this.listSpaces().find((s) => s.name === name) ?? null;
  }

  createSpace(input: { name: string; description?: string; icon?: string | null }): Space {
    const now = nowIso();
    const id = ulid();
    const r = this.db.prepare('SELECT MAX(sort_order) AS m FROM spaces').get() as { m: number | null };
    this.db
      .prepare('INSERT INTO spaces (id, name, description, icon, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, input.name, input.description ?? '', input.icon ?? null, (r.m ?? 0) + 1, now, now);
    return this.getSpace(id);
  }

  updateSpace(id: string, input: { name?: string; description?: string; icon?: string | null; sort_order?: number }): Space {
    const s = this.getSpaceRow(id);
    if (!s) throw notFound('知识库不存在');
    this.db
      .prepare('UPDATE spaces SET name = ?, description = ?, icon = ?, sort_order = ?, updated_at = ? WHERE id = ?')
      .run(
        input.name ?? s.name,
        input.description ?? s.description,
        input.icon !== undefined ? input.icon : s.icon,
        input.sort_order ?? s.sort_order,
        nowIso(),
        id,
      );
    return this.getSpace(id);
  }

  /** 只能删除空知识库（不含回收站以外的任何节点）；回收站里的笔记会被移出该知识库。 */
  deleteSpace(id: string): void {
    tx(this.db, () => {
      if (!this.getSpaceRow(id)) throw notFound('知识库不存在');
      const c = this.db.prepare(`SELECT COUNT(*) AS c FROM notes WHERE space_id = ? AND status != 'trash'`).get(id) as { c: number };
      if (c.c > 0) throw conflict(`知识库不为空（还有 ${c.c} 个节点）`, undefined, 'space_not_empty');
      this.db
        .prepare('UPDATE notes SET space_id = NULL, parent_id = NULL, updated_at = ?, version = version + 1 WHERE space_id = ?')
        .run(nowIso(), id);
      this.db.prepare('DELETE FROM spaces WHERE id = ?').run(id);
    });
  }

  tree(spaceId: string): TreeNode[] {
    if (!this.getSpaceRow(spaceId)) throw notFound('知识库不存在');
    const rows = this.db
      .prepare(
        `SELECT id, title, kind, parent_id FROM notes WHERE space_id = ? AND status != 'trash' ORDER BY sort_order, created_at, id`,
      )
      .all(spaceId) as { id: string; title: string; kind: Kind; parent_id: string | null }[];
    const nodes = new Map<string, TreeNode>();
    for (const r of rows) nodes.set(r.id, { id: r.id, title: r.title, kind: r.kind, children: [] });
    const roots: TreeNode[] = [];
    for (const r of rows) {
      const node = nodes.get(r.id)!;
      const parent = r.parent_id ? nodes.get(r.parent_id) : undefined;
      // 父节点在回收站或不存在时，提升到顶层显示
      if (parent) parent.children.push(node);
      else roots.push(node);
    }
    return roots;
  }

  listTags(): { name: string; count: number }[] {
    return this.db
      .prepare(
        `SELECT t.tag AS name, COUNT(*) AS count FROM note_tags t JOIN notes n ON n.id = t.note_id
         WHERE n.status != 'trash' GROUP BY t.tag ORDER BY count DESC, name`,
      )
      .all() as { name: string; count: number }[];
  }
}

export { normalizeTags, VISIBILITIES, STATUSES, KINDS, APPS };
