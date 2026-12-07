import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { APP_LABELS, KIND_LABELS, type App, type Kind } from '../api/types';
import { NoteRow } from '../components/NoteRow';
import { NoteView } from '../components/NoteView';
import { ListState, PaneHeader, Split } from '../components/Split';
import { useData } from '../lib/data';
import { navigate, type Route } from '../lib/router';
import { useNoteList } from '../lib/useNoteList';

export function SearchPage({ route }: { route: Route }) {
  const q = route.query.get('q') ?? '';
  const kind = route.query.get('kind') ?? '';
  const app = route.query.get('app') ?? '';
  const tagsSel = route.query.getAll('tag');
  const openId = route.parts[1];
  const { tags } = useData();
  const [text, setText] = useState(q);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => setText(q), [q]);
  useEffect(() => {
    if (!openId) inputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const qs = (over: Record<string, string | string[] | undefined>, id?: string) => {
    const p = new URLSearchParams();
    const v = { q, kind, app, tag: tagsSel, ...over };
    if (v.q) p.set('q', v.q as string);
    if (v.kind) p.set('kind', v.kind as string);
    if (v.app) p.set('app', v.app as string);
    ((v.tag as string[]) ?? []).forEach((t) => p.append('tag', t));
    const s = p.toString();
    return `/search${id ? '/' + id : ''}${s ? '?' + s : ''}`;
  };
  const setParam = (over: Record<string, string | string[] | undefined>) => navigate(qs(over), true);

  // 输入停顿 300ms 后搜索
  useEffect(() => {
    if (text === q) return;
    const t = window.setTimeout(() => setParam({ q: text.trim() }), 300);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  const active = !!(q || kind || app || tagsSel.length);
  const query = useMemo(
    () => (active ? { q: q || undefined, kind: kind || undefined, app: app || undefined, tag: tagsSel.length ? tagsSel : undefined } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [q, kind, app, tagsSel.join('\u0000'), active],
  );
  const list = useNoteList(query);
  const hasFilter = !!(kind || app || tagsSel.length);

  const listPane = (
    <>
      <PaneHeader title="搜索" />
      <form
        className="search-form"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setParam({ q: text.trim() });
        }}
      >
        <div className="search-box">
          <Search size={18} aria-hidden className="search-icon" />
          <input
            ref={inputRef}
            className="input search-input"
            type="search"
            enterKeyHint="search"
            placeholder="搜索标题和正文"
            aria-label="搜索关键词"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          {text && (
            <button type="button" className="icon-btn search-clear" aria-label="清空关键词" onClick={() => setText('')}>
              <X size={16} />
            </button>
          )}
        </div>
        <div className="filter-row">
          <label className="filter">
            <span className="sr-only">类型</span>
            <select className="input input-small" value={kind} onChange={(e) => setParam({ kind: e.target.value })}>
              <option value="">全部类型</option>
              {(Object.keys(KIND_LABELS) as Kind[])
                .filter((k) => k !== 'folder')
                .map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABELS[k]}
                  </option>
                ))}
            </select>
          </label>
          <label className="filter">
            <span className="sr-only">来源</span>
            <select className="input input-small" value={app} onChange={(e) => setParam({ app: e.target.value })}>
              <option value="">全部来源</option>
              {(Object.keys(APP_LABELS) as App[]).map((a) => (
                <option key={a} value={a}>
                  {APP_LABELS[a]}
                </option>
              ))}
            </select>
          </label>
          <label className="filter">
            <span className="sr-only">标签</span>
            <select
              className="input input-small"
              value=""
              onChange={(e) => e.target.value && setParam({ tag: [...tagsSel, e.target.value] })}
            >
              <option value="">{tagsSel.length ? '再加一个标签' : '按标签'}</option>
              {(tags ?? [])
                .filter((t) => !tagsSel.includes(t.name))
                .map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name}（{t.count}）
                  </option>
                ))}
            </select>
          </label>
        </div>
        {(tagsSel.length > 0 || hasFilter) && (
          <div className="tag-row">
            {tagsSel.map((t) => (
              <span key={t} className="tag tag-removable">
                <span className="tag-text">{t}</span>
                <button type="button" className="tag-x" aria-label={`移除标签筛选 ${t}`} onClick={() => setParam({ tag: tagsSel.filter((x) => x !== t) })}>
                  <X size={12} />
                </button>
              </span>
            ))}
            {hasFilter && (
              <button type="button" className="btn btn-text btn-small" onClick={() => setParam({ kind: '', app: '', tag: [] })}>
                清除筛选
              </button>
            )}
          </div>
        )}
      </form>
      <div className="list-scroll">
        {!active ? (
          <div className="list-state">
            <p className="muted">输入关键词，或选择类型、来源、标签筛选。</p>
          </div>
        ) : !list.items || list.items.length === 0 ? (
          <ListState
            error={list.error}
            onRetry={list.reload}
            loading={!list.items && !list.error}
            empty={
              <>
                <p className="state-title">没有找到{q ? `「${q}」相关的` : '符合条件的'}内容</p>
                {hasFilter && (
                  <button className="btn btn-small" onClick={() => setParam({ kind: '', app: '', tag: [] })}>
                    清除筛选再试
                  </button>
                )}
              </>
            }
          />
        ) : (
          <>
            <p className="result-count muted">{list.items.length}{list.next ? '+' : ''} 条结果</p>
            <ul className="note-list">
              {list.items.map((n) => (
                <NoteRow key={n.id} note={n} to={qs({}, n.id)} active={n.id === openId} showSnippet />
              ))}
            </ul>
          </>
        )}
        {list.next && active && (
          <button className="btn load-more" disabled={list.loadingMore} onClick={() => void list.loadMore()}>
            {list.loadingMore ? '正在加载…' : '加载更多'}
          </button>
        )}
      </div>
    </>
  );

  return (
    <Split
      hasDetail={!!openId}
      list={listPane}
      empty={<p className="muted">选择一条结果查看</p>}
      detail={openId && <NoteView id={openId} onBack={() => navigate(qs({}))} backLabel="搜索结果" />}
    />
  );
}
