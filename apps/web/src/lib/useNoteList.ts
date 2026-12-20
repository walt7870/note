import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage, type ListQuery } from '../api/client';
import type { NoteSummary } from '../api/types';
import { onNoteUpdated, useData } from './data';

/** 列表加载：首屏、加载更多、出错重试；笔记集合变化时静默刷新，单条更新时原地替换。 */
export function useNoteList(query: ListQuery | null) {
  const key = query ? JSON.stringify(query) : '';
  const [items, setItems] = useState<NoteSummary[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const { rev } = useData();
  const seq = useRef(0);
  const shown = useRef<NoteSummary[] | null>(null);
  shown.current = items;
  // 目录节点只在文档树里出现，列表里过滤掉（服务端未指定 kind 时也可能返回目录）。
  const visible = (xs: NoteSummary[]) => (query?.kind === 'folder' ? xs : xs.filter((x) => x.kind !== 'folder'));

  const load = useCallback(
    async (quiet: boolean) => {
      if (!query) return;
      const my = ++seq.current;
      if (!quiet) {
        setItems(null);
        setNext(null);
        setError(null);
      }
      try {
        const r = await api.listNotes({ limit: 50, ...query });
        if (my !== seq.current) return;
        setItems(visible(r.items));
        setNext(r.next_cursor);
        setError(null);
      } catch (e) {
        if (my !== seq.current) return;
        // 静默刷新可能顶替了首屏加载（数据版本变化时）：此时还没有内容可显示，也要给出错误和重试
        if (!quiet || shown.current === null) setError(errorMessage(e));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );

  useEffect(() => {
    void load(false);
  }, [load]);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev]);

  useEffect(() => onNoteUpdated((n) => {
    setItems((list) => {
      if (!list) return list;
      if (query?.sort === 'recent') {
        const rest = list.filter((x) => x.id !== n.id);
        if (n.status === 'trash' || (query.status && n.status !== query.status) ||
            (query.app && query.app !== n.source_app) || (query.kind && !query.kind.split(',').includes(n.kind))) return rest;
        // 深链接可能打开较早、尚未翻到的笔记。编辑后应立即进入首屏。
        const at = n.recent_at ?? n.updated_at;
        const index = rest.findIndex((x) => {
          const other = x.recent_at ?? x.updated_at;
          return other < at || (other === at && x.id < n.id);
        });
        if (index < 0 && rest.length === list.length && next) return list;
        rest.splice(index < 0 ? rest.length : index, 0, n);
        return rest;
      }
      return list.map((x) => (x.id === n.id ? { ...x, ...n, snippet: x.snippet, excerpt: x.excerpt } : x));
    });
  }), [query?.sort, query?.kind, query?.status, query?.app, next]);

  const loadMore = async () => {
    if (!query || !next || loadingMore) return;
    const my = seq.current;
    setLoadingMore(true);
    setError(null);
    try {
      const r = await api.listNotes({ limit: 50, ...query, cursor: next });
      if (my !== seq.current) return;
      setItems((list) => [...(list ?? []), ...visible(r.items).filter((x) => !list?.some((y) => y.id === x.id))]);
      setNext(r.next_cursor);
    } catch (e) {
      if (my === seq.current) setError(errorMessage(e));
    } finally {
      setLoadingMore(false);
    }
  };

  return { items, setItems, next, error, loadMore, loadingMore, reload: () => load(false) };
}
