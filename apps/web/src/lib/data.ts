// 侧栏共享数据：知识库与标签列表，修改后各页面调用 refresh。
import { useSyncExternalStore } from 'react';
import { api, errorMessage } from '../api/client';
import type { Space, TagCount } from '../api/types';

interface State {
  spaces: Space[] | null;
  tags: TagCount[] | null;
  /** 收件箱待整理条数（最多统计 100，超过显示 99+）。 */
  inbox: { count: number; more: boolean } | null;
  error: string | null;
  /** 每次笔记有结构性变化（新建、移动、删除）时递增，列表据此刷新。 */
  rev: number;
}
let state: State = { spaces: null, tags: null, inbox: null, error: null, rev: 0 };
const listeners = new Set<() => void>();
const set = (p: Partial<State>) => {
  state = { ...state, ...p };
  listeners.forEach((l) => l());
};

export async function refreshSpaces() {
  try {
    set({ spaces: await api.listSpaces(), error: null });
  } catch (e) {
    set({ error: errorMessage(e) });
  }
}
export async function refreshTags() {
  try {
    set({ tags: await api.tags() });
  } catch {
    /* 标签加载失败不阻断主流程 */
  }
}
export async function refreshInbox() {
  try {
    const r = await api.listNotes({ scope: 'pending', status: 'inbox', limit: 100 });
    const items = r.items.filter((n) => n.kind !== 'folder');
    set({ inbox: { count: items.length, more: !!r.next_cursor } });
  } catch {
    /* 计数失败不阻断主流程 */
  }
}
export function refreshAll() {
  void refreshSpaces();
  void refreshTags();
  void refreshInbox();
}
/** 通知所有列表：笔记集合变了。 */
export function bumpNotes() {
  set({ rev: state.rev + 1 });
  void refreshSpaces();
  void refreshTags();
  void refreshInbox();
}

export function useData(): State {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
}

// 单条笔记更新事件：列表据此原地更新标题等字段，不必整表刷新。
type NoteListener = (n: import('../api/types').NoteSummary) => void;
const noteListeners = new Set<NoteListener>();
export function emitNoteUpdated(n: import('../api/types').NoteSummary) {
  noteListeners.forEach((l) => l(n));
}
export function onNoteUpdated(fn: NoteListener) {
  noteListeners.add(fn);
  return () => {
    noteListeners.delete(fn);
  };
}
