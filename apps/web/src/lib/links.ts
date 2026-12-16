// 手动添加链接收藏：速记页「存为链接收藏」、知识库与目录的「添加链接」共用。
// 走 POST /share（服务端按域名识别来源、标题标为系统生成，补全后会回填标题和封面），
// 需要时再 PATCH 标签、POST move 归入知识库。分步执行，失败时带上已创建的笔记，重试只补没做完的步骤；
// 同一个 client_id 重复提交不会重复创建。
import { api, ApiError } from '../api/client';
import type { Note } from '../api/types';
import { deviceName } from './bridge';

const LINK = /https?:\/\/[^\s<>"'，。）]+/; // i18n-ok 与服务端一致：中文标点结束链接

/** 文本里的第一个 http(s) 链接（与服务端 /share 的提取规则一致）。 */
export function findLink(text: string): string | null {
  const m = text.match(LINK)?.[0];
  if (!m) return null;
  try {
    const u = new URL(m);
    return u.protocol === 'http:' || u.protocol === 'https:' ? m : null;
  } catch {
    return null;
  }
}

export type LinkStage = 'create' | 'tags' | 'move';
export class LinkSaveError extends Error {
  constructor(
    public stage: LinkStage,
    public created: Note | null,
    public reason: unknown,
  ) {
    super(stage);
  }
}

export interface SaveLinkInput {
  text: string;
  client_id: string;
  tags?: string[];
  loc?: { space_id: string; parent_id: string | null };
}

/** 保存链接收藏。`prev` 是上次已创建的笔记（重试时传入）。 */
export async function saveLink(input: SaveLinkInput, prev: Note | null = null): Promise<Note> {
  let note = prev;
  if (!note) {
    try {
      note = await api.share({ text: input.text.trim(), device: deviceName(), client_id: input.client_id });
    } catch (e) {
      throw new LinkSaveError('create', null, e);
    }
  }
  const missing = (input.tags ?? []).filter((t) => !note!.tags.includes(t));
  if (missing.length) {
    const patch = (cur: Note) => api.patchNote(cur.id, { tags: [...new Set([...cur.tags, ...missing])], version: cur.version });
    try {
      try {
        note = await patch(note);
      } catch (e) {
        // 补全任务可能已让版本号加一：取最新版本再试一次
        if (!(e instanceof ApiError && e.status === 409)) throw e;
        note = await patch((e.body as { current?: Note })?.current ?? (await api.getNote(note.id)));
      }
    } catch (e) {
      throw new LinkSaveError('tags', note, e);
    }
  }
  if (input.loc && (note.space_id !== input.loc.space_id || note.parent_id !== input.loc.parent_id)) {
    try {
      note = await api.moveNote(note.id, input.loc);
    } catch (e) {
      throw new LinkSaveError('move', note, e);
    }
  }
  return note;
}
