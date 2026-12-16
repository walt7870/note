import { NoteRow } from '../components/NoteRow';
import { NoteView } from '../components/NoteView';
import { Hash } from 'lucide-react';
import { EmptyState, ListState, PaneHeader, Split } from '../components/Split';
import { enc, navigate, type Route } from '../lib/router';
import { useNoteList } from '../lib/useNoteList';
import { t } from '../i18n';

export function TagPage({ route }: { route: Route }) {
  const tag = route.parts[1] ?? '';
  const openId = route.parts[2];
  const list = useNoteList({ tag: [tag] });
  const base = `/tag/${enc(tag)}`;
  return (
    <Split
      hasDetail={!!openId}
      list={
        <>
          <PaneHeader title={<span className="tag-heading">#{tag}</span>} sub={list.items ? t('tag.count', { n: `${list.items.length}${list.next ? '+' : ''}`, count: list.next ? list.items.length + 1 : list.items.length }) : undefined} />
          <div className="list-scroll">
            {!list.items || list.items.length === 0 ? (
              <ListState error={list.error} onRetry={list.reload} loading={!list.items && !list.error} empty={<EmptyState icon={<Hash size={26} />} title={t('tag.empty.title')} desc={t('tag.empty.desc')} />} />
            ) : (
              <ul className="note-list">
                {list.items.map((n) => (
                  <NoteRow key={n.id} note={n} to={`${base}/${n.id}`} active={n.id === openId} />
                ))}
              </ul>
            )}
            {list.next && (
              <button className="btn load-more" disabled={list.loadingMore} onClick={() => void list.loadMore()}>
                {list.loadingMore ? t('common.loading') : t('list.loadMore')}
              </button>
            )}
          </div>
        </>
      }
      empty={<EmptyState compact icon={<Hash size={24} />} title={t('list.selectNote')} />}
      detail={openId && <NoteView id={openId} onBack={() => navigate(base)} backLabel={`#${tag}`} />}
    />
  );
}
