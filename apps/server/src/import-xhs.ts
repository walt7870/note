// 导入小红书收藏清单（Markdown）：`## 专辑名` 下的 `- 标题 <!--编号-->` 列表。
// 创建知识库「小红书收藏」，每个专辑一个目录节点，每条收藏一个 clip 笔记挂在对应目录下。
// 以编号作幂等键（client_id = xhs:<编号>），可重复执行；已存在的条目跳过，不覆盖手工修改。
// 用法：NOTE_DATA_DIR=... node src/import-xhs.ts <md路径>
import fs from 'node:fs';
import path from 'node:path';
import type { DB } from './db.ts';
import { openDb, tx } from './db.ts';
import { Store } from './store.ts';

export const SPACE_NAME = '小红书收藏';

export interface XhsAlbum {
  name: string;
  items: { id: string; title: string; line: string }[];
}

export function parseXhsMarkdown(md: string): XhsAlbum[] {
  const albums: XhsAlbum[] = [];
  let current: XhsAlbum | null = null;
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) {
      current = { name: h[1], items: [] };
      albums.push(current);
      continue;
    }
    if (!current) continue;
    const m = line.match(/^-\s+(.*?)\s*<!--\s*(\d+)\s*-->\s*$/);
    if (m) current.items.push({ id: m[2], title: m[1].trim(), line });
  }
  return albums.filter((a) => a.items.length);
}

export interface ImportResult {
  space_id: string;
  space_created: boolean;
  folders_created: number;
  notes_created: number;
  notes_skipped: number;
}

export function importXhs(store: Store, md: string): ImportResult {
  const albums = parseXhsMarkdown(md);
  return tx(store.db, () => {
    let space = store.findSpaceByName(SPACE_NAME);
    const spaceCreated = !space;
    if (!space) space = store.createSpace({ name: SPACE_NAME, description: '从小红书收藏清单导入，按专辑分目录', icon: null });
    const result: ImportResult = { space_id: space.id, space_created: spaceCreated, folders_created: 0, notes_created: 0, notes_skipped: 0 };
    albums.forEach((album, ai) => {
      const folder = store.createNote({
        kind: 'folder',
        title: album.name,
        status: 'filed',
        space_id: space.id,
        parent_id: null,
        sort_order: ai + 1,
        client_id: `xhs-album:${album.name}`,
      });
      if (folder.created) result.folders_created++;
      album.items.forEach((item, ii) => {
        const r = store.createNote({
          kind: 'clip',
          title: item.title,
          body_md: `来自小红书收藏清单，原链接待补。\n\n- 专辑：${album.name}\n- 清单编号：${item.id}`,
          tags: [`xhs:${album.name}`],
          status: 'filed',
          space_id: space.id,
          parent_id: folder.note.id,
          sort_order: ii + 1,
          source: { app: 'xhs', url: null, raw_payload: item.line, enrich_status: 'none' },
          client_id: `xhs:${item.id}`,
        });
        if (r.created) result.notes_created++;
        else result.notes_skipped++;
      });
    });
    return result;
  });
}

if (import.meta.main) {
  const file = process.argv[2];
  if (!file) {
    console.error('用法：node src/import-xhs.ts <md路径>');
    process.exit(2);
  }
  const md = fs.readFileSync(file, 'utf8');
  const dataDir = path.resolve(process.env.NOTE_DATA_DIR || './.data');
  const db: DB = openDb(path.join(dataDir, 'note.db'));
  try {
    const r = importXhs(new Store(db, { attachmentUrl: (id) => id }), md);
    console.log(
      `知识库「${SPACE_NAME}」${r.space_created ? '已创建' : '已存在'}（${r.space_id}）；新建目录 ${r.folders_created} 个，新建笔记 ${r.notes_created} 条，跳过已存在 ${r.notes_skipped} 条`,
    );
  } finally {
    db.close();
  }
}
