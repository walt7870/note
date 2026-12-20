import { useEffect, useMemo, useRef, useState } from 'react';
import { FileSearch, Search, X } from 'lucide-react';
import { APP_LABELS, KIND_LABELS, type App, type Kind } from '../api/types';
import { NoteRow } from '../components/NoteRow';
import { NoteView } from '../components/NoteView';
import { EmptyState, ListState, PaneHeader, Split } from '../components/Split';
import { useData } from '../lib/data';
import { navigate, type Route } from '../lib/router';
import { useNoteList } from '../lib/useNoteList';
import { t } from '../i18n';

export function SearchPage({ route }: { route: Route }) {
  const q = route.query.get('q') ?? '';
  const kind = route.query.get('kind') ?? '';
  const app = route.query.get('app') ?? '';
  const tagsSel = route.query.getAll('tag');
  const openId = route.parts[1];
  const { tags, spaces } = useData();
  const space = route.query.get('space_id') ?? '';
  const rawScope = route.query.get('scope');
  const scope = rawScope === 'knowledge' || rawScope === 'materials' || rawScope === 'pending' ? rawScope : '';
  const [text, setText] = useState(q);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => setText(q), [q]);
  useEffect(() => {
    if (!openId) inputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const qs = (over: Record<string, string | string[] | undefined>, id?: string) => {
    const p = new URLSearchParams();
    const v = { q, kind, app, scope, space_id: space, tag: tagsSel, ...over };
    if (v.q) p.set('q', v.q as string);
    if (v.scope) p.set('scope', v.scope as string);
    if (v.space_id) p.set('space_id', v.space_id as string);
    if (v.kind) p.set('kind', v.kind as string);
    if (v.app) p.set('app', v.app as string);
    ((v.tag as string[]) ?? []).forEach((tg) => p.append('tag', tg));
    const s = p.toString();
    return `/search${id ? '/' + id : ''}${s ? '?' + s : ''}`;
  };
  const setParam = (over: Record<string, string | string[] | undefined>) => navigate(qs(over), true);

  // 输入停顿 300ms 后搜索
  useEffect(() => {
    if (text === q) return;
    const timer = window.setTimeout(() => setParam({ q: text.trim() }), 300);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, route]);

  const active = !!(q || space || scope || kind || app || tagsSel.length);
  const query = useMemo<Parameters<typeof useNoteList>[0]>(
    () => (active ? { scope: scope || undefined, space_id: space || undefined, q: q || undefined, kind: kind || 'memo,clip,doc', app: app || undefined, tag: tagsSel.length ? tagsSel : undefined } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [q, space, scope, kind, app, tagsSel.join('\u0000'), active],
  );
  const list = useNoteList(query);
  const hasFilter = !!(space || scope || kind || app || tagsSel.length);

  const listPane = (
    <>
      <PaneHeader title={t('common.search')} />
      <form
        className="search-form"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setParam({ q: text.trim() });
        }}
      >
        <div className="search-box">
          <Search size={17} aria-hidden className="search-icon" />
          <input
            id="search-input"
            ref={inputRef}
            className="input input-lg search-input"
            type="search"
            enterKeyHint="search"
            placeholder={t('search.placeholder')}
            aria-label={t('search.inputAria')}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          {text && (
            <button type="button" className="icon-btn icon-btn-sm search-clear" aria-label={t('search.clear')} onClick={() => setText('')}>
              <X size={16} />
            </button>
          )}
        </div>
        <div className="knowledge-filters">
          <select className="input input-sm" aria-label={t('knowledge.scope')} value={scope}
            onChange={(e) => setParam({ scope: e.target.value, kind: '', app: '' })}>
            <option value="">{t('knowledge.all')}</option>
            <option value="knowledge">{t('knowledge.docs')}</option>
            <option value="materials">{t('knowledge.raw')}</option>
            <option value="pending">{t('knowledge.pending')}</option>
          </select>
          <select className="input input-sm" aria-label={t('space.picker.space')} value={space}
            onChange={(e) => setParam({ space_id: e.target.value })}>
            <option value="">{t('knowledge.spaces')}</option>
            {space && !spaces?.some((s) => s.id === space) && <option value={space}>{t('space.fallbackName')}</option>}
            {spaces?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <div className="filter-row">
          <label className="select-wrap">
            <span className="sr-only">{t('search.kind')}</span>
            <select className="input input-sm" value={scope === 'knowledge' ? 'doc' : kind} disabled={scope === 'knowledge'} onChange={(e) => setParam({ kind: e.target.value })}>
              <option value="">{t('search.allKinds')}</option>
              {(Object.keys(KIND_LABELS) as Kind[])
                .filter((k) => k !== 'folder')
                .map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABELS[k]}
                  </option>
                ))}
            </select>
          </label>
          <label className="select-wrap">
            <span className="sr-only">{t('search.source')}</span>
            <select className="input input-sm" value={app} onChange={(e) => setParam({ app: e.target.value })}>
              <option value="">{t('search.allSources')}</option>
              {(Object.keys(APP_LABELS) as App[]).map((a) => (
                <option key={a} value={a}>
                  {APP_LABELS[a]}
                </option>
              ))}
            </select>
          </label>
          <label className="select-wrap">
            <span className="sr-only">{t('search.tag')}</span>
            <select
              className="input input-sm"
              value=""
              onChange={(e) => e.target.value && setParam({ tag: [...tagsSel, e.target.value] })}
            >
              <option value="">{tagsSel.length ? t('search.addTag') : t('search.byTag')}</option>
              {(tags ?? [])
                .filter((tg) => !tagsSel.includes(tg.name))
                .map((tg) => (
                  <option key={tg.name} value={tg.name}>
                    {t('search.tagOption', { name: tg.name, count: tg.count })}
                  </option>
                ))}
            </select>
          </label>
        </div>
        {(tagsSel.length > 0 || hasFilter) && (
          <div className="tag-row">
            {tagsSel.map((tg) => (
              <span key={tg} className="chip chip-accent chip-removable">
                <span className="chip-text">{tg}</span>
                <button type="button" className="chip-x" aria-label={t('search.removeTag', { tag: tg })} onClick={() => setParam({ tag: tagsSel.filter((x) => x !== tg) })}>
                  <X size={12} />
                </button>
              </span>
            ))}
            {hasFilter && (
              <button type="button" className="btn btn-text btn-small" onClick={() => setParam({ scope: '', space_id: '', kind: '', app: '', tag: [] })}>
                {t('search.clearFilters')}
              </button>
            )}
          </div>
        )}
      </form>
      <div className="list-scroll">
        {!active ? (
          <EmptyState icon={<Search size={26} />} title={t('search.intro.title')} desc={t('search.intro.desc')} />
        ) : !list.items || list.items.length === 0 ? (
          <ListState
            error={list.error}
            onRetry={list.reload}
            loading={!list.items && !list.error}
            empty={
              <EmptyState icon={<FileSearch size={26} />} title={q ? t('search.none.query', { q }) : t('search.none.filter')} desc={hasFilter ? t('search.none.descFilter') : t('search.none.descQuery')}>
                {hasFilter && (
                  <button className="btn" onClick={() => setParam({ scope: '', space_id: '', kind: '', app: '', tag: [] })}>
                    {t('search.none.clearFilters')}
                  </button>
                )}
              </EmptyState>
            }
          />
        ) : (
          <>
            <p className="result-count">{t('search.resultCount', { n: `${list.items.length}${list.next ? '+' : ''}`, count: list.next ? list.items.length + 1 : list.items.length })}</p>
            <ul className="note-list">
              {list.items.map((n) => (
                <NoteRow key={n.id} note={n} spaceName={spaces?.find((s) => s.id === n.space_id)?.name} to={qs({}, n.id)} active={n.id === openId} showSnippet />
              ))}
            </ul>
          </>
        )}
        {list.next && active && (
          <button className="btn load-more" disabled={list.loadingMore} onClick={() => void list.loadMore()}>
            {list.loadingMore ? t('common.loading') : t('list.loadMore')}
          </button>
        )}
      </div>
    </>
  );

  return (
    <Split
      hasDetail={!!openId}
      list={listPane}
      empty={<EmptyState compact icon={<Search size={24} />} title={t('search.selectResult')} />}
      detail={openId && <NoteView id={openId} onBack={() => navigate(qs({}))} backLabel={t('search.backLabel')} />}
    />
  );
}
