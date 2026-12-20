import { Clock3, RefreshCw } from 'lucide-react';
import { NoteRow } from '../components/NoteRow';
import { NoteView } from '../components/NoteView';
import { EmptyState, ListState, PaneHeader, Split } from '../components/Split';
import { t } from '../i18n';
import { navigate, type Route } from '../lib/router';
import { useNoteList } from '../lib/useNoteList';

const filters = [
  { id: 'all', kind: 'memo,doc,clip', label: 'recent.all', empty: 'recent.empty' },
  { id: 'writing', kind: 'memo,doc', label: 'recent.writing', empty: 'recent.emptyWriting' },
  { id: 'clips', kind: 'clip', label: 'recent.clips', empty: 'recent.emptyClips' },
] as const;

const suffix = (id: string) => id === 'all' ? '' : `?view=${id}`;

export function RecentPage({ route }: { route: Route }) {
  const filter = filters.find((f) => f.id === route.query.get('view')) ?? filters[0];
  const openId = route.parts[1];
  const list = useNoteList({ sort: 'recent', kind: filter.kind });
  const loading = !list.items && !list.error;
  return (
    <Split
      hasDetail={!!openId}
      list={
        <>
          <PaneHeader title={t('nav.recent')}>
            <button className="icon-btn" title={t('recent.refresh')} aria-label={t('recent.refresh')}
              disabled={loading || list.loadingMore} onClick={list.reload}>
              <RefreshCw size={16} aria-hidden />
            </button>
          </PaneHeader>
          <div className="pane-tools">
            <div className="segmented recent-filter" role="group" aria-label={t('recent.filter')}>
              {filters.map((f) => (
                <button key={f.id} className={filter === f ? 'is-on' : ''} aria-pressed={filter === f}
                  onClick={() => navigate(`/recent${suffix(f.id)}`)}>
                  {t(f.label)}
                </button>
              ))}
            </div>
          </div>
          <div className="list-scroll" key={filter.id}>
            {!list.items?.length ? (
              <ListState loading={loading} error={list.error} onRetry={list.reload} empty={
                <EmptyState icon={<Clock3 size={26} />} title={t(filter.empty)}>
                  <a className="btn" href="#/memo">{t(filter.id === 'clips' ? 'recent.save' : 'recent.write')}</a>
                </EmptyState>
              } />
            ) : (
              <ul className="note-list">
                {list.items.map((n) => (
                  <NoteRow key={n.id} note={n} time={n.recent_at} active={n.id === openId}
                    to={`/recent/${n.id}${suffix(filter.id)}`} />
                ))}
              </ul>
            )}
            {list.next && (list.error ? (
              <ListState error={list.error} onRetry={list.loadMore} />
            ) : (
              <button className="btn load-more" disabled={list.loadingMore} onClick={list.loadMore}>
                {list.loadingMore ? t('common.loading') : t('list.loadMore')}
              </button>
            ))}
          </div>
        </>
      }
      empty={<EmptyState compact icon={<Clock3 size={24} />} title={t('list.selectNote')} />}
      detail={openId && <NoteView id={openId} onBack={() => navigate(`/recent${suffix(filter.id)}`)} backLabel={t('nav.recent')} />}
    />
  );
}
