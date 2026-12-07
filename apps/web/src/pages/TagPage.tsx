import { NoteRow } from '../components/NoteRow';
import { NoteView } from '../components/NoteView';
import { Hash } from 'lucide-react';
import { EmptyState, ListState, PaneHeader, Split } from '../components/Split';
import { enc, navigate, type Route } from '../lib/router';
import { useNoteList } from '../lib/useNoteList';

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
          <PaneHeader title={<span className="tag-heading">#{tag}</span>} sub={list.items ? `${list.items.length}${list.next ? '+' : ''} 条` : undefined} />
          <div className="list-scroll">
            {!list.items || list.items.length === 0 ? (
              <ListState error={list.error} onRetry={list.reload} loading={!list.items && !list.error} empty={<EmptyState icon={<Hash size={26} />} title="没有带这个标签的笔记" desc="标签可能已从所有笔记上移除。" />} />
            ) : (
              <ul className="note-list">
                {list.items.map((n) => (
                  <NoteRow key={n.id} note={n} to={`${base}/${n.id}`} active={n.id === openId} />
                ))}
              </ul>
            )}
            {list.next && (
              <button className="btn load-more" disabled={list.loadingMore} onClick={() => void list.loadMore()}>
                {list.loadingMore ? '正在加载…' : '加载更多'}
              </button>
            )}
          </div>
        </>
      }
      empty={<EmptyState compact icon={<Hash size={24} />} title="选择一条笔记查看" />}
      detail={openId && <NoteView id={openId} onBack={() => navigate(base)} backLabel={`#${tag}`} />}
    />
  );
}
